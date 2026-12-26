'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const cp = require('node:child_process');
const { run, due, install } = require('../balance-status');
const balance = require('../balance'), sync = require('../balance-sync');
const host = 'fixture', now = Date.parse('2026-12-21T15:00Z'), hour = 3600000;
const hook = require.resolve('../../hooks/node/session-start-balance');
const stdout = 'Usage is low. Pace is stable. No limits seen. Keep routing unchanged?';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'balance-'));
  const f = name => path.join(dir, name), read = name => fs.readFileSync(f(name), 'utf8');
  const write = (name, obj) => fs.writeFileSync(f(name), JSON.stringify(obj));
  for (const name of ['projects', 'cards']) fs.mkdirSync(f(name));
  for (const [k, v] of Object.entries({ BAJZI_METER_DIR: dir, CC_PROJECTS_DIR: f('projects') })) {
    const old = process.env[k]; process.env[k] = v;
    t.after(() => { if (old == null) delete process.env[k]; else process.env[k] = old; });
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg = { primary_host: host, card_spool_dir: f('cards'), owner_items_path: f('items') };
  write('balance.json', cfg);
  const opts = { host, now, runner: async () => ({ stdout }) };
  const cards = () => fs.readdirSync(f('cards')).map(n => JSON.parse(read('cards/' + n)));
  return { dir, f, read, write, cfg, opts, cards };
}
test('jobs ignore other hosts and visibly refuse an unset primary', async t => {
  const { dir, write, opts } = fixture(t), out = [];
  t.mock.method(console, 'log', s => out.push(s));
  for (const job of ['weekly', 'check']) await run(job, { ...opts, host: 'other' });
  assert.deepEqual(out, []);
  write('balance.json', {});
  for (const job of ['weekly', 'check']) await run(job, opts);
  assert.deepEqual(out, Array(2).fill('set primary_host in balance.json'));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['balance.json', 'cards', 'projects']);
});
test('preload silent without config, diagnostic with invalid primary', t => {
  const { f, write } = fixture(t);
  const preload = () => cp.execFileSync(process.execPath, ['--require', hook, '-e', ''],
    { encoding: 'utf8', env: { ...process.env, BAJZI_BALANCE_SKIP: '' } });
  fs.unlinkSync(f('balance.json')); assert.equal(preload(), '');
  write('balance.json', { primary_host: '-bad' }); assert.match(preload(), /^set primary_host/);
});
test('WSL registers both wsl.exe actions with PowerShell', () => {
  let script;
  install({ env: { WSL_DISTRO_NAME: 'Test Linux' }, exec(bin, argv) {
    assert.equal(bin, 'powershell.exe'); assert.equal(argv.at(-2), '-EncodedCommand');
    script = Buffer.from(argv.at(-1), 'base64').toString('utf16le');
  } });
  assert.match(script, /Monday.*16:00/); assert.match(script, /1,5,9,13,17,21/);
  for (const job of ['check', 'weekly']) assert.match(script, new RegExp(`wsl.exe.*Test Linux.*cc-router.js.*--balance-${job}`));
});
test('weekly job takes an O_EXCL run lock and sets a skip marker for its child; a second start while it runs is a no-op', async t => {
  const { f, cards, opts, read } = fixture(t);
  let calls = 0, child;
  opts.runner = async (...argv) => {
    calls++; child = argv;
    if (calls === 1 && fs.existsSync(f('balance-run.lock'))) await run('weekly', opts);
    return { stdout };
  };
  await run('weekly', opts);
  assert.equal(calls, 1); assert.equal(child[0], 'claude');
  assert.deepEqual(child[1].slice(0, 3), ['-p', '--model', 'sonnet']);
  assert.equal(child[2].env.BAJZI_BALANCE_SKIP, '1');
  assert.equal(child[2].killSignal, 'SIGKILL'); assert.ok(child[2].timeout < hour);
  assert.doesNotMatch(child[1].at(-1), /fixture|Windows|WSL/);
  const [c] = cards(); assert.equal(c.kind, 'question'); assert.equal(c.blocking, false);
  assert.equal(c.source.label, 'routing-balance'); assert.equal(c.options.length, 2);
  assert.ok(c.question.includes(read('routing-status.md'))); assert.match(c.question, /asked:/);
  assert.match(c.question, /Keep routing unchanged\?/);
  assert.ok(!fs.existsSync(f('balance-run.lock')));
});
test('a stale run lock is taken over and the weekly job runs', async t => {
  const { f, read, opts, write } = fixture(t);
  write('balance-run.lock', 0); fs.utimesSync(f('balance-run.lock'), 1, 1);
  await run('weekly', { ...opts, runner: async () => { throw Error('timeout'); } });
  assert.match(read('routing-status.md'), /glm: 0 messages[\s\S]*assessment unavailable \(cli failed\)/);
});
test('weekly replaces history atomically and keeps only 60 days', async t => {
  const { f, read, opts } = fixture(t);
  const rows = [61, 60, 0].map(d => JSON.stringify({ ts: (now - d * 24 * hour) / 1000 }));
  fs.writeFileSync(f('meter-history.jsonl'), rows.join('\n'));
  const rename = t.mock.method(fs, 'renameSync');
  await run('weekly', opts);
  assert.equal(read('meter-history.jsonl'), rows.slice(1).join('\n') + '\n');
  assert.ok(rename.mock.calls.some(c => c.arguments[1] === f('meter-history.jsonl')));
});
test('a reading answered before the reset but processed after it is kept, with tokens counted to the answer time; a partial answer stores only the parsed providers', async t => {
  const { f, opts, cards, write, read, cfg, dir } = fixture(t);
  const log = f('projects/test.jsonl');
  fs.writeFileSync(log, [1, 3].map(h => JSON.stringify({ type: 'assistant', timestamp: new Date(now + h * hour).toISOString(),
    message: { model: 'glm-5.4', usage: { input_tokens: 100 } } })).join('\n'));
  fs.utimesSync(log, new Date(now + 3 * hour), new Date(now + 3 * hour));
  await stores({ cfg, f, write });
  await run('weekly', opts);
  const [{ id }] = cards();
  write('items', { [id]: { status: 'answered', answer_option: 'A', answer: 'glm 11%, gpt unknown, kimi 93%', answered_at: new Date(now + 2 * hour) } });
  await run('check', { ...opts, now: now + 8 * hour });
  assert.deepEqual(JSON.parse(read('meter-readings.json')), [{ provider: 'glm', at: now + 2 * hour, asked: now, pct: 11, reference: 10 }]);
  assert.match(read('routing-status.md'), /: Yes/);
  assert.deepEqual(JSON.parse(read('balance.json')), cfg);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['balance', 'balance-state.json', 'balance.json', 'cards', 'extra', 'items', 'meter-readings.json', 'projects', 'routing-status.md']);
});
test("a weekly run after the provider's reset reports the closed period and asks for no reading for that provider", async t => {
  const { opts, cards } = fixture(t);
  await run('weekly', { ...opts, now: now + 5 * hour });
  const [{ question }] = cards();
  assert.match(question, /glm closed .*2026-12-21T19:41/);
  assert.match(question, /Optional: current meters \(gpt\)/);
});
test('missing spool preserves status and surfaces a primary SessionStart line; due jobs catch up once', async t => {
  const { f, opts, read } = fixture(t);
  fs.rmdirSync(f('cards'));
  assert.deepEqual(due(host, now - hour), ['check']); assert.deepEqual(due(host, now), ['weekly', 'check']);
  await run('weekly', opts); await run('check', opts);
  assert.match(read('routing-status.md'), /Top 5/);
  assert.deepEqual(due(host, now), []); assert.deepEqual(due(host, now + 4 * hour), ['check']);
  assert.deepEqual(due('other', now), []);
  t.mock.method(os, 'hostname', () => host);
  t.mock.method(cp, 'spawn', () => ({ on() {}, unref() {} }));
  const log = t.mock.method(console, 'log', () => {});
  require(hook);
  assert.match(log.mock.calls[0].arguments[0], /spool unavailable/);
});
test('warning cards are deduped per provider and reset even after spool import', async t => {
  const { opts, cards, write, f } = fixture(t);
  write('meter-history.jsonl', { ts: now / 1000, seven_pct: 95 });
  await run('check', opts);
  const [c] = cards(); assert.equal(c.kind, 'info'); assert.match(c.id, /claude.*warning/);
  fs.unlinkSync(f(`cards/${c.id}.json`));
  await run('check', { ...opts, now: now + hour }); assert.deepEqual(cards(), []);
  write('meter-history.jsonl', { ts: (now + 7 * 24 * hour) / 1000, seven_pct: 95 });
  await run('check', { ...opts, now: now + 7 * 24 * hour }); assert.notEqual(cards()[0].id, c.id);
});

async function stores({ cfg, f, write }, input = 0) {
  fs.mkdirSync(f('extra'));
  Object.assign(cfg, { extra_roots: [f('extra')], pull_hosts: ['source', 'optional'], measure_start: new Date(now - hour).toISOString() });
  write('balance.json', cfg);
  await sync.runDaily({ host, now: now + 4 * hour, exec(cmd, args, options, done) {
    if (args.at(-2).startsWith('optional:')) return done(Error('offline'));
    const usage = { msgs: 1, tokens: { input, output: 0, cache_read: 900, cache_write: 0 } };
    const glm = { ...usage, measured: usage, users: [], models: {}, limit_events: [], refusals: [] };
    const buckets = input ? [0, 3].map(h => ({ hour: new Date(now + h * hour).toISOString(), providers: { glm } })) : [];
    fs.writeFileSync(path.join(args.at(-1), 'day.json'), JSON.stringify({ host: 'remote', date: '2026-12-21', final: false, missing: [], buckets }));
    done();
  } });
}
test('calibration and pace use both live roots and the required pull exactly once, even with an offline optional store', async t => {
  const fx = fixture(t), { f, opts, read, write, cards } = fx;
  t.mock.method(os, 'hostname', () => host);
  await stores(fx, 200);
  for (const [root, n] of [['projects', 40], ['extra', 60]]) {
    const log = `${root}/test.jsonl`;
    write(log, { type: 'assistant', timestamp: new Date(now), message: { model: 'glm-5.4', usage: { input_tokens: n } } });
    fs.utimesSync(f(log), new Date(now), new Date(now));
  }
  await run('weekly', opts);
  write('items', { [cards()[0].id]: { status: 'answered', answer: 'glm 11%', answered_at: now + hour } });
  await run('weekly', { ...opts, now: now + hour });
  assert.equal(JSON.parse(read('meter-readings.json'))[0].reference, 30);
  assert.match(read('routing-status.md'), /Measured: 300; reference: 10.0 points\nPace: 29.4% at reset/);
  const data = await balance.report({ since: now - hour, until: now + hour });
  assert.equal(data.providers.glm.pace.projected.toFixed(1), '29.4');
  await balance.recordReading('glm', 21, now + 4 * hour);
  assert.equal(JSON.parse(read('meter-readings.json'))[1].reference, 20);
});
test('the first partial measurement hour contributes to calibration and pace alike', async t => {
  const fx = fixture(t), { write, cfg, read } = fx;
  t.mock.method(os, 'hostname', () => host);
  await stores(fx, 200);
  write('balance.json', { ...cfg, measure_start: new Date(now + hour / 2) });
  await balance.recordReading('glm', 11, now + hour);
  assert.equal(JSON.parse(read('meter-readings.json'))[0].reference, 20);
  const data = await balance.report({ since: now, until: now + hour });
  assert.equal(data.providers.glm.pace.projected.toFixed(1), '84.7');
});
test('a missing Windows root keeps the answered percentage without a reference and names the store', async t => {
  const fx = fixture(t), { f, opts, read, write, cards } = fx;
  await stores(fx, 200);
  await run('weekly', opts);
  fs.rmdirSync(f('extra'));
  write('items', { [cards()[0].id]: { status: 'answered', answer: 'glm 11%', answered_at: now + hour } });
  await run('check', { ...opts, now: now + hour });
  const [row] = JSON.parse(read('meter-readings.json'));
  assert.equal(row.pct, 11); assert.equal(row.reference, null);
  assert.match(read('routing-status.md'), /Windows/);
});
test('a missing required day prevents calibration even when today has a pull', async t => {
  const fx = fixture(t), { opts, read, write, cards, cfg } = fx;
  await stores(fx, 200);
  write('balance.json', { ...cfg, measure_start: new Date(now - 24 * hour) });
  await run('weekly', opts);
  write('items', { [cards()[0].id]: { status: 'answered', answer: 'glm 11%', answered_at: now + hour } });
  await run('weekly', { ...opts, now: now + hour });
  assert.equal(JSON.parse(read('meter-readings.json'))[0].reference, null);
  assert.match(read('routing-status.md'), /(?:VM|source).*2026-12-20/);
});
test('a decision survives repeated rewrites of an existing pending check section', async t => {
  const { f, opts, write, read, cards } = fixture(t);
  await run('weekly', opts);
  const [{ id }] = cards();
  fs.rmSync(f('cards'), { recursive: true });
  write('meter-history.jsonl', { ts: now / 1000, seven_pct: 90 });
  await run('check', opts);
  assert.match(read('routing-status.md'), /<!-- check -->[\s\S]*ran out \(period\)/);
  write('items', { [id]: { status: 'answered', answer_option: 'B' } });
  for (const h of [1, 2]) await run('check', { ...opts, now: now + h * hour });
  assert.equal(read('routing-status.md').split(`${id}: No`).length, 2);
});

const six = 'One. Two. Three. Four! Five. Six.\nKeep routing unchanged?';
for (const [label, runner, expected] of [
  ['six sentences', async () => ({ stdout: six }), six],
  ['nine sentences', async () => ({ stdout: 'More. More. More. ' + six }), 'assessment unavailable (format: 9 sentences)'],
  ['misplaced question', async () => ({ stdout: 'One. Two. Keep it? More.' }), 'assessment unavailable (format: question)'],
  ['empty', async () => ({ stdout: '  ' }), 'assessment unavailable (empty)'],
  ['timeout', async () => { throw { killed: true, signal: 'SIGKILL' }; }, 'assessment unavailable (timeout)'],
  ['CLI error', async () => { throw Error('private details'); }, 'assessment unavailable (cli failed)'],
]) {
  test(`weekly assessment: ${label}`, async t => {
    const { opts, read } = fixture(t);
    await run('weekly', { ...opts, runner });
    const status = read('routing-status.md');
    assert.ok(status.includes(`\n${expected}\n`));
    assert.doesNotMatch(status, /private details/);
  });
}
