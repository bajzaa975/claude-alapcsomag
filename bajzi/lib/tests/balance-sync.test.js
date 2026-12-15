'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { due, runDaily, merge, MAX_BYTES, MAX_FILES } = require('../balance-sync');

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
