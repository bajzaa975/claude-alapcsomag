'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { due, runDaily, merge, takeLock, release, dayFile, MAX_BYTES, MAX_FILES } = require('../balance-sync');
const { scan } = require('../balance-scan'), balance = require('../balance');

const host = 'fixture-local', alias = 'fixture-ssh', remote = 'fixture-remote';
const date = '2024-02-01', now = Date.parse(date + 'T14:30Z'), tomorrow = now + 86400000;
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const empty = (name = remote) => ({ host: name, date, final: false, missing: [], buckets: [] });
const issue = (result, pattern) => assert.match(result.issues.join('\n'), pattern);
function fixture(t, aliases = [alias]) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));
  const local = path.join(tmp, 'projects'), extra = path.join(tmp, 'extra'), dir = path.join(tmp, 'balance');
  const env = { BAJZI_METER_DIR: tmp, CC_PROJECTS_DIR: local };
  for (const [k, v] of Object.entries(env)) {
    const old = process.env[k];
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
    process.env[k] = v;
  }
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const d of [local, extra]) fs.mkdirSync(d);
  const cfg = overrides => json(path.join(tmp, 'balance.json'), { primary_host: host, pull_hosts: aliases,
    extra_roots: [extra], measure_start: date + 'T12:00Z', ...overrides });
  cfg();
  const calls = [];
  function run(send = () => {}, at = now, name = host) {
    return runDaily({ host: name, now: at, exec(cmd, args, opts, cb) {
      const target = args.at(-1);
      calls.push({ cmd, args, opts, target });
      cb(send(target, args.at(-2).split(':')[0]));
    } });
  }
  const file = path.join(dir, `${host}-${date}.json`);
  function record(root, time, n, fields = {}) {
    const cwd = path.join(tmp, 'home', 'fixture-user', 'fixture-user-work');
    const o = { type: 'assistant', cwd, requestId: `request-${n}`, timestamp: date + 'T' + time + ':00Z',
      entrypoint: 'cli', message: { model: 'glm-test', usage: { input_tokens: n }, content: [{ type: 'text', text: 'private prompt' }] }, ...fields };
    fs.appendFileSync(path.join(root, 'dash-encoded-home-fixture-user.jsonl'), JSON.stringify(o) + '\n');
    return o;
  }
  return { local, extra, cfg, run, calls, file, record };
}

test('rejects an alias starting with - before exec', async t => {
  const f = fixture(t, ['-F']);
  issue(await f.run(), /invalid SSH alias/);
  assert.equal(f.calls.length, 0);
});
test('rejects IPs, metacharacters, paths and non-string aliases', async t => {
  const f = fixture(t, ['192.0.2.1', '::1', 'a;b', '../x', '.', '..', 'a b', ['x']]);
  assert.equal((await f.run()).issues.filter(i => /invalid SSH alias/.test(i)).length, 8);
  assert.equal(f.calls.length, 0);
});
test('a malformed pull_hosts string is not iterated as single-character aliases', async t => {
  const f = fixture(t);
  f.cfg({ pull_hosts: alias });
  issue(await f.run(), /no data from VM since/);
  assert.equal(f.calls.length, 0);
});
test('-- precedes both scp operands, without a shell', async t => {
  const f = fixture(t);
  await f.run();
  const [{ cmd, args, opts }] = f.calls;
  assert.equal(cmd, 'scp');
  assert.equal(args.indexOf('--'), args.length - 3);
  assert.equal(opts.shell, false);
});
test('BatchMode, ConnectTimeout and a hard child timeout bound detached scp', async t => {
  const f = fixture(t);
  await f.run();
  const [{ args, opts }] = f.calls;
  assert.deepEqual(args.slice(0, 4), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10']);
  assert.ok(opts.timeout > 0 && opts.timeout <= 60000);
  assert.equal(opts.killSignal, 'SIGKILL');
});
test('each alias gets its own directory, even with identical file names', async t => {
  const f = fixture(t, [alias, 'optional']);
  const result = await f.run((d, a) => json(path.join(d, 'same.json'), empty('inner-' + a)));
  assert.notEqual(path.dirname(f.calls[0].target), path.dirname(f.calls[1].target));
  assert.equal(result.days.filter(day => day.host.startsWith('inner-')).length, 2);
});
test('a pulled file cannot claim the local host', async t => {
  const f = fixture(t);
  const result = await f.run(d => json(path.join(d, 'x.json'), empty(host.toUpperCase())));
  issue(result, /skipped local host/);
  assert.equal(result.days.length, 2);
});
test('a second alias cannot claim the first alias’s inner host', async t => {
  const f = fixture(t, [alias, 'optional']);
  const result = await f.run((d, a) => json(path.join(d, 'x.json'), { ...empty(), final: a !== alias }));
  issue(result, /optional: skipped host claimed/);
  assert.equal(result.days.find(day => day.host === remote).final, false);
});
test('size cap skips and reports an oversized but otherwise valid file', async t => {
  const f = fixture(t);
  const result = await f.run(d => fs.writeFileSync(path.join(d, 'x.json'), JSON.stringify(empty()) + ' '.repeat(MAX_BYTES)));
  issue(result, /size cap/);
  assert.equal(result.days.length, 2);
});
test('count cap skips and reports excess files per alias', async t => {
  const f = fixture(t);
  const result = await f.run(d => {
    for (let i = 0; i <= MAX_FILES; i++) json(path.join(d, `${i}.json`), empty(`fixture-${i}`));
  });
  issue(result, /count cap, skipped 1/);
  assert.equal(result.days.length, MAX_FILES + 2);
});
test('malformed JSON, invalid shapes, paths and non-files are skipped individually', async t => {
  const f = fixture(t);
  const result = await f.run(d => {
    fs.writeFileSync(path.join(d, 'bad.json'), '{');
    json(path.join(d, 'shape.json'), { ...empty(), buckets: [null] });
    json(path.join(d, 'host.json'), empty('../escape'));
    fs.mkdirSync(path.join(d, 'folder.json'));
    json(path.join(d, 'ok.json'), { ...empty(), prompt: 'private prompt' });
  });
  assert.equal(result.issues.filter(i => i.includes('invalid summary')).length, 4);
  assert.deepEqual(result.days.find(day => day.host === remote), empty());
});
test('the pull fetches *.json from the alias and the merge keys on the host name inside the file', async t => {
  const f = fixture(t);
  await f.run(d => json(path.join(d, 'unrelated.json'), empty()));
  assert.equal(f.calls[0].args.at(-2), alias + ':.claude/bajzi/balance/*.json');
  await f.run(d => json(path.join(d, 'renamed.json'), { ...empty(), final: true }), tomorrow);
  const result = await merge({ host, now: tomorrow });
  assert.deepEqual(result.days.filter(day => day.host === remote), [{ ...empty(), final: true }]);
});
test('whitelist keeps the cwd basename, even with a user name in the folder, not paths or text', async t => {
  const f = fixture(t, []);
  const sub = path.join(f.local, 'subagents');
  fs.mkdirSync(sub);
  json(path.join(sub, 'dash-encoded-home-fixture-user.meta.json'), { agentType: 'fixture:reader', prompt: 'private prompt' });
  const o = f.record(sub, '13:01', 6, { prompt: 'private prompt' });
  await f.run();
  const raw = fs.readFileSync(f.file, 'utf8');
  assert.ok(!raw.includes(JSON.stringify(o.cwd).slice(1, -1)));
  assert.doesNotMatch(raw, /private prompt|dash-encoded|request-|[\\/]/);
  const b = JSON.parse(raw).buckets[0].providers.glm;
  assert.equal(b.users[0].project, 'fixture-user-work');
  assert.equal(b.users[0].agent_type, 'fixture:reader');
  assert.equal(b.users[0].kind, 'sub-agent');
  assert.deepEqual(b.models, { 'glm-test': 1 });
});
test("the next run rewrites yesterday's file as final, and buckets are hourly so a mid-day reset or reading splits the tokens", async t => {
  const f = fixture(t, []);
  f.record(f.local, '11:59', 3);
  f.record(f.local, '12:00', 7);
  await f.run();
  assert.equal(read(f.file).final, false);
  f.record(f.local, '23:59', 11);
  await f.run(undefined, tomorrow);
  const { final, buckets } = read(f.file);
  assert.equal(final, true);
  assert.deepEqual(buckets.map(b => b.hour.slice(11, 16)), ['11:00', '12:00', '23:00']);
  assert.deepEqual(buckets.map(b => b.providers.glm.tokens.input), [3, 7, 11]);
  assert.deepEqual(buckets.map(b => b.providers.glm.measured.tokens.input), [0, 7, 11]);
});
test('limit events survive the whitelist serializer and the merge', async t => {
  const f = fixture(t);
  f.record(f.local, '10:00', 1, { error: 'rate_limit', isApiErrorMessage: true,
    message: { content: [{ type: 'text', text: '[1308][Usage limit reached for 5 hour. reset at 2024-02-01 20:00][private prompt]' }] } });
  await f.run(d => json(path.join(d, 'remote.json'), { ...read(f.file), host: remote }));
  const result = await merge({ host, now });
  assert.doesNotMatch(JSON.stringify(result), /private prompt/);
  const events = result.days.flatMap(day => day.buckets.flatMap(b => b.providers.glm.limit_events));
  assert.equal(events.length, 2);
  for (const e of events) assert.deepEqual(e, { ts: date + 'T10:00:00.000Z', provider: 'glm', project: 'fixture-user-work',
    window: '5h', reset_at: date + 'T12:00:00.000Z', warn: false });
});
test('WSL, Windows and VM contribute; duplicate request across local stores counts once', async t => {
  const f = fixture(t);
  f.record(f.local, '13:01', 3);
  f.record(f.extra, '13:01', 3);
  f.record(f.extra, '13:30', 5);
  const result = await f.run(d => json(path.join(d, 'remote.json'), { ...read(f.file), host: remote }));
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.days.flatMap(day => day.buckets.map(b => b.providers.glm.tokens.input)), [8, 8]);
});
test('all required stores are named even without configured aliases or extra roots', async t => {
  const f = fixture(t, []);
  f.cfg({ extra_roots: [] });
  fs.rmdirSync(f.local);
  const result = await f.run();
  for (const label of ['WSL', 'Windows', 'VM']) assert.ok(result.issues.includes(`no data from ${label} since ${date}`));
});
test('missing mount and failed pulls persist in status; an offline optional store is nonfatal', async t => {
  const f = fixture(t, [alias, 'optional']);
  fs.rmdirSync(f.extra);
  await f.run(d => { json(path.join(d, 'partial.json'), empty()); return new Error('offline'); });
  const result = await merge({ host, now });
  for (const label of ['Windows', alias, 'optional']) assert.ok(result.issues.includes(`no data from ${label} since ${date}`));
  assert.equal(result.days.length, 2);
  const next = await f.run(() => new Error('offline'), tomorrow);
  issue(next, /no data from optional since 2024-02-01/);
});
test('exclusive marker permits one job per host/day; only primary pulls', async t => {
  const f = fixture(t);
  assert.equal(due(host, now), true);
  const runs = await Promise.all([f.run(), f.run()]);
  assert.equal(runs.filter(Boolean).length, 1);
  assert.equal(due(host, now), false);
  assert.equal(due(host, tomorrow), true);
  await f.run(undefined, now, remote);
  assert.equal(due(remote, now), false);
  assert.equal(f.calls.length, 1);
});
test('one daily run opens every transcript once and writes the day files of an hour-by-hour scan', async t => {
  const f = fixture(t, []), state = path.dirname(f.file), other = path.join(state, `${host}-2024-02-02.json`);
  for (const [root, rows] of [[f.local, [['11:59', 3], ['12:00', 7], ['03:10', 2]]], [f.extra, [['13:30', 5], ['23:59', 11]]]]) {
    for (const [time, n] of rows) f.record(root, time, n);
  }
  const opened = [], eachLine = require('../usage').eachLine;
  t.mock.method(require('../usage'), 'eachLine', (file, fn) => { opened.push(file); return eachLine(file, fn); });
  await f.run(undefined, tomorrow);
  assert.equal(opened.length, 2);   // 39 hour windows over two stores would be 78
  // The same files from one scan per hour: yesterday is 2024-02-01, today runs to 14:30.
  const start = Date.parse(date), stores = [f.local, f.extra], datas = [];
  for (let hour = start; hour < tomorrow; hour += 3600000) {
    datas.push(await scan({ roots: stores, since: hour, until: Math.min(tomorrow, hour + 3600000), measure_start: balance.config().measure_start }));
  }
  assert.equal(datas.length, 39);
  assert.deepEqual(read(f.file), dayFile(host, start, start + 86400000, [], datas.slice(0, 24)));
  assert.deepEqual(read(other), dayFile(host, start + 86400000, tomorrow, [], datas.slice(24)));
  assert.deepEqual(read(f.file).buckets.map(b => b.providers.glm.tokens.input), [2, 3, 7, 5, 11]);
});
// The run lock is shared with the status jobs; the claims of a host live in its balance/.sync-<host> folder.
const runLock = f => path.join(path.dirname(path.dirname(f.file)), 'balance-run.lock');
const claims = f => path.join(path.dirname(f.file), '.sync-' + host);
test('the day is due until a run finishes it: a claim under an hour old waits, an older one is taken over', async t => {
  const f = fixture(t), state = claims(f);
  const started = path.join(state, new Date().toISOString().slice(0, 10) + '.started'), done = started.replace(/started$/, 'done');
  fs.mkdirSync(state, { recursive: true });
  assert.equal(due(host, Date.now()), true);
  fs.writeFileSync(started, '');
  assert.equal(due(host, Date.now()), false);   // its run may still be going
  fs.utimesSync(started, new Date(Date.now() - 3600000), new Date(Date.now() - 3600000));
  assert.equal(due(host, Date.now()), true);    // it died: an hour later the day is due again
  fs.writeFileSync(done, '');
  assert.equal(due(host, Date.now()), false);   // finished
  fs.unlinkSync(done);
  await f.run(undefined, Date.now());
  assert.equal(fs.existsSync(done), true);
  assert.equal(due(host, Date.now()), false);
});
test('a daily that hangs is ended by the time limit, and the day is done once its claim is stale', async t => {
  const f = fixture(t), state = claims(f);
  const script = `require(${JSON.stringify(require.resolve('../balance-sync'))}).runDaily({ host: ${JSON.stringify(host)}, now: ${now},
    exec: () => setInterval(() => {}, 1000) }).then(() => console.log('ended'), () => console.log('failed'));`;
  const began = Date.now();
  let status = 0;
  try {
    cp.execFileSync(process.execPath, ['-e', script], { env: { ...process.env, BAJZI_BALANCE_LIMIT_MS: '300' }, timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    assert.equal(e.signal, null, 'ended by the limit, not by the test timeout');
    status = e.status;
  }
  assert.equal(status, 1);
  assert.ok(Date.now() - began < 10000);
  const started = path.join(state, date + '.started');
  // Claimed, both day files written, the pull still hanging: not finished.
  assert.deepEqual(fs.readdirSync(state).filter(n => /\.started$|\.done$/.test(n)), ['2024-02-01.started']);
  assert.deepEqual(fs.readdirSync(path.dirname(f.file)).sort(), ['.sync-' + host, `${host}-2024-01-31.json`, `${host}-${date}.json`]);
  assert.equal(due(host, now), false);
  fs.utimesSync(started, 1, 1);
  assert.equal(due(host, now), true);
  fs.rmSync(runLock(f));   // a killed job leaves it; like the claim it goes stale after an hour
  await f.run();
  assert.equal(fs.existsSync(path.join(state, date + '.done')), true);
  assert.equal(due(host, now), false);
});
test('a held run lock leaves the day unclaimed, so it stays due', async t => {
  const f = fixture(t), state = claims(f);
  fs.mkdirSync(path.dirname(f.file), { recursive: true });
  fs.writeFileSync(runLock(f), String(Date.now()));
  assert.equal(await f.run(), undefined);
  assert.equal(fs.existsSync(state), false);
  assert.equal(due(host, Date.now()), true);
  assert.equal(f.calls.length, 0);
});
test('two processes claiming the same stale day: exactly one runs it', async t => {
  const f = fixture(t), state = claims(f), started = path.join(state, date + '.started'), done = path.join(state, date + '.done');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(started, '');
  const script = `require(${JSON.stringify(require.resolve('../balance-sync'))}).runDaily({ host: ${JSON.stringify(host)}, now: ${now},
    exec(c, a, o, cb) { setTimeout(cb, 400); } }).then(r => console.log(r ? 'ran' : 'skipped'));`;
  const child = () => new Promise((ok, fail) => cp.execFile(process.execPath, ['-e', script], { env: process.env, timeout: 20000 },
    (err, stdout) => (err ? fail(err) : ok(stdout.trim()))));
  for (let round = 0; round < 3; round++) {
    fs.rmSync(done, { force: true });
    fs.utimesSync(started, 1, 1);
    assert.deepEqual((await Promise.all([child(), child()])).sort(), ['ran', 'skipped']);
    assert.equal(fs.existsSync(runLock(f)), false);
    assert.equal(due(host, now), false);
  }
});
test('takeLock: a fresh claim is left alone, a stale one is taken over, a released one is free', t => {
  const lock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lock-')), 'claim');
  t.after(() => fs.rmSync(path.dirname(lock), { recursive: true, force: true }));
  const mine = takeLock(lock);
  assert.equal(typeof mine, 'string');   // its own claim, with which a job releases the lock again
  assert.equal(fs.readFileSync(lock, 'utf8'), mine);
  assert.equal(takeLock(lock), false);
  fs.utimesSync(lock, 1, 1);
  assert.ok(takeLock(lock));
  fs.unlinkSync(lock);
  assert.ok(takeLock(lock));
  assert.deepEqual(fs.readdirSync(path.dirname(lock)), ['claim']);
});
test('takeLock: a new claim that replaced the stale one just before the move is put back untouched', t => {
  const lock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lock-')), 'claim'), stat = fs.statSync;
  t.after(() => fs.rmSync(path.dirname(lock), { recursive: true, force: true }));
  fs.writeFileSync(lock, 'old claim');
  fs.utimesSync(lock, 1, 1);
  let swapped = false;
  t.mock.method(fs, 'statSync', (p, ...args) => {   // right after our first look at the stale claim, another process replaces it
    const st = stat(p, ...args);
    if (p === lock && !swapped) {
      swapped = true;
      fs.unlinkSync(lock);
      fs.writeFileSync(lock, 'newer claim', { flag: 'wx' });
    }
    return st;
  });
  assert.equal(takeLock(lock), false);
  assert.equal(swapped, true);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'newer claim');
  assert.ok(Date.now() - stat(lock).mtimeMs < 5000);
  assert.deepEqual(fs.readdirSync(path.dirname(lock)), ['claim']);
});
test('a job releases only its own run lock: a newer claim that replaced it meanwhile stays', async t => {
  const f = fixture(t), lock = runLock(f);
  await f.run(() => {   // while the daily job is in its pull, another process replaces its claim with a newer one
    fs.unlinkSync(lock);
    fs.writeFileSync(lock, 'newer claim', { flag: 'wx' });
  });
  assert.equal(fs.readFileSync(lock, 'utf8'), 'newer claim');
  assert.equal(due(host, now), false);   // the day itself was finished
});
test('a day an earlier run left unfinished is finished by a later run, up to a week back', async t => {
  const f = fixture(t, []), state = claims(f), folder = path.dirname(f.file), DAY = 86400000;
  const day = name => read(path.join(folder, `${host}-${name}.json`));
  f.record(f.local, '03:00', 2);
  await f.run();                                                              // day D: written up to 14:30, not final
  f.record(f.local, '23:59', 9);
  fs.writeFileSync(path.join(state, '2024-02-02.started'), '');                // day D+1: claimed by a run that died before writing
  const old = path.join(folder, `${host}-2024-01-25.json`);                    // older than a week: left as it is
  fs.writeFileSync(old, JSON.stringify({ host, date: '2024-01-25', final: false, missing: [], buckets: [] }));
  assert.equal(day('2024-02-01').final, false);
  await f.run(undefined, now + 2 * DAY);                                      // day D+2
  const finished = day('2024-02-01');
  assert.deepEqual([finished.final, finished.buckets.map(b => b.hour.slice(11, 16)), finished.buckets.map(b => b.providers.glm.tokens.input)], [true, ['03:00', '23:00'], [2, 9]]);
  assert.equal(day('2024-02-02').final, true);                                 // yesterday, as always
  assert.deepEqual([day('2024-02-03').final, day('2024-01-25').final, day('2024-01-31').final], [false, false, true]);
});
const hook = require.resolve('../../hooks/node/session-start-balance');
test('unset primary_host prints a refusal and does no work', t => {
  const f = fixture(t);
  f.cfg({ primary_host: '' });
  assert.match(cp.execFileSync(process.execPath, [hook], { encoding: 'utf8' }), /set primary_host/);
  assert.ok(!fs.existsSync(path.dirname(f.file)));
});
test('SessionStart detaches, ignores stdio and unrefs without waiting', t => {
  fixture(t);
  const entries = require('../../hooks/hooks.json').hooks.SessionStart;
  const commands = entries.flatMap(e => e.hooks.filter(h => h.command.includes('session-start-balance.js')));
  assert.equal(commands.length, 1);
  assert.equal(commands[0].command, 'node --require "${CLAUDE_PLUGIN_ROOT}/hooks/node/session-start-balance.js" "${CLAUDE_PLUGIN_ROOT}/hooks/node/session-start-routing.js"');
  let launch, unref = false;
  t.mock.method(os, 'hostname', () => host);
  t.mock.method(cp, 'spawn', (...args) => { launch = args; return { on() {}, unref() { unref = true; } }; });
  require(hook);
  assert.deepEqual(launch, [process.execPath, [hook, '--daily'], { detached: true, stdio: 'ignore', windowsHide: true }]);
  assert.ok(unref);
});
