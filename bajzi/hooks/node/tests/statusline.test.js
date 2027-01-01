'use strict';
const { test } = require('node:test');
const PERF = process.env.BAJZI_PERF === '1' ? {} : { skip: 'latency budget: set BAJZI_PERF=1' };
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { NODE_DIR, tmpDir, runScript, p95 } = require('./helpers');
const parts = require('../lib/status-parts');
const { render, usedPct, writeLine, windowSize } = require('../statusline');

const SCRIPT = path.join(NODE_DIR, 'statusline.js');
const NIGHT = Date.UTC(2026, 8, 23, 0, 0);          // 6 h before the peak window: no peak part
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');

function gitRepo(branch) {
  const dir = tmpDir('bajzi-repo-');
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false',
    '-c', 'init.defaultBranch=main', '-C', dir, ...a], { stdio: 'ignore' });
  g('init');
  g('checkout', '-b', branch);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g('add', 'a.txt');
  g('commit', '-m', 'init');
  return dir;
}

function fixtureRepo() {
  const dir = gitRepo('feat/x');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'changed\n');          // tracked change = dirty
  fs.mkdirSync(path.join(dir, 'runtime', 'handoff'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'runtime', 'handoff', 'feat-x.md'),
    '# HANDOFF\nUpdated: 2026-09-23 10:00 \u00b7 Task: status line port\n');
  fs.mkdirSync(path.join(dir, 'runtime', 'review-queue'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'runtime', 'review-queue', 'SPRINT-1.md'), '# Review queue: SPRINT-1\nstatus: open\n');
  fs.writeFileSync(path.join(dir, 'runtime', 'review-queue', 'SPRINT-2.md'), '# Review queue: SPRINT-2\nstatus: clean\n');
  return dir;
}

const input = (cwd, extra = {}) => Object.assign({
  session_id: 's1', model: { display_name: 'Opus 5.5' }, workspace: { current_dir: cwd },
  context_window: { remaining_percentage: 68, used_percentage: 32, context_window_size: 400000, current_usage: { input_tokens: 128000 } },
}, extra);

test('exact line for a full fixture (ANSI off)', () => {
  const cwd = fixtureRepo();
  const line = render(input(cwd), { env: {}, home: tmpDir('bajzi-h-'), nowMs: NIGHT, color: false });
  assert.strictEqual(line, 'Opus 5.5 \u00b7 L0 (NO GUARD) \u00b7 feat/x* \u00b7 status line port \u00b7 128k / 400k \u00b7 Q1');
});

test('effort level follows the model name; absent/blank/non-string/non-object or blank model -> no suffix', () => {
  const cwd = fixtureRepo();
  const go = extra => strip(render(input(cwd, extra), { env: {}, home: tmpDir('bajzi-h-'), nowMs: NIGHT, color: false }));
  assert.ok(go({ effort: { level: ' xhigh ' } }).startsWith('Opus 5.5 (xhigh) \u00b7 L0'));
  for (const e of [undefined, {}, { level: '  ' }, { level: 3 }, 'high', null]) assert.ok(go({ effort: e }).startsWith('Opus 5.5 \u00b7 L0'));
  assert.ok(go({ model: { display_name: ' ' }, effort: { level: 'max' } }).startsWith('L0'));
});

test('usedPct = round(100 - remaining_percentage), clamped; missing -> null', () => {
  assert.strictEqual(usedPct({ context_window: { remaining_percentage: 58 } }), 42);
  assert.strictEqual(usedPct({ context_window: { remaining_percentage: 49.6 } }), 50);
  assert.strictEqual(usedPct({ context_window: { remaining_percentage: -3 } }), 100);
  assert.strictEqual(usedPct({ context_window: {} }), null);
  assert.strictEqual(usedPct({}), null);
  assert.strictEqual(usedPct({ context_window: { remaining_percentage: '40' } }), null);
});

test('GLM share is shown only at L2-L3, from a fresh cache', () => {
  const home = tmpDir('bajzi-h-');
  fs.mkdirSync(path.join(home, '.claude', 'bajzi'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'bajzi', 'glm-share.json'), JSON.stringify({ ts: NIGHT - 1000, pct: 64 }));
  const cwd = tmpDir('bajzi-nr-');
  const l1 = strip(render({ workspace: { current_dir: cwd } }, { env: { CC_WORKER_MODE: 'quality' }, home, nowMs: NIGHT }));
  assert.strictEqual(l1, 'L1 (Qual.) · GPT on');
  const l2 = strip(render({ workspace: { current_dir: cwd } }, { env: { CC_WORKER_MODE: 'glm' }, home, nowMs: NIGHT }));
  assert.strictEqual(l2, 'L2 (Opt.) · GPT on · GLM on \u00b7 GLM 64%');
  const l0 = strip(render({ workspace: { current_dir: cwd } }, { env: {}, home, nowMs: NIGHT }));
  assert.strictEqual(l0, 'L0 (NO GUARD)');
});

test('GLM share: a cache refreshed from a zero-total worker run shows GLM 0% with no ! marker; the cache holds ts and pct only', async t => {
  t.mock.method(Date, 'now', () => NIGHT);
  const home = tmpDir('bajzi-h-');
  const dir = tmpDir('bajzi-w-');
  const fake = path.join(dir, 'fake-worker.js');
  fs.writeFileSync(fake, 'process.stdout.write(JSON.stringify({ glm_share_pct: 0 }))');
  await parts.refreshGlm(parts.glmCachePath(home), Object.assign({}, process.env, { BAJZI_WORKER_CMD: `"${process.execPath}" "${fake}"` }));
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(parts.glmCachePath(home), 'utf8'))).sort(), ['pct', 'ts']);   // no target flag is cached
  const cwd = tmpDir('bajzi-nr-');
  const r = () => strip(render({ workspace: { current_dir: cwd } }, { env: { CC_WORKER_MODE: 'glm' }, home, nowMs: NIGHT }));
  assert.strictEqual(r(), 'L2 (Opt.) · GPT on · GLM on \u00b7 GLM 0%');
  fs.writeFileSync(parts.glmCachePath(home), JSON.stringify({ ts: Date.now(), pct: 0, ['below' + '_target']: true }));   // written by an older version: the flag is ignored
  assert.strictEqual(r(), 'L2 (Opt.) · GPT on · GLM on \u00b7 GLM 0%');
});

test('peak part: 2 h before and inside the window only', () => {
  const home = tmpDir('bajzi-h-');
  const cwd = tmpDir('bajzi-nr-');
  const r = now => strip(render({ workspace: { current_dir: cwd } }, { env: {}, home, nowMs: now }));
  assert.strictEqual(r(Date.UTC(2026, 8, 23, 3, 59)), 'L0 (NO GUARD)');
  assert.strictEqual(r(Date.UTC(2026, 8, 23, 4, 55)), 'L0 (NO GUARD) \u00b7 peak in 1h 5m');
  assert.strictEqual(r(Date.UTC(2026, 8, 23, 7, 30)), 'L0 (NO GUARD) \u00b7 peak now, 2h 30m left');
});

test('handoffTask: newest file wins, truncated to 20 chars', () => {
  const cwd = tmpDir('bajzi-nr-');
  const dir = path.join(cwd, 'runtime', 'handoff');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'old.md'), 'Updated: x \u00b7 Task: old task\n');
  const past = new Date(Date.now() - 3600000);
  fs.utimesSync(path.join(dir, 'old.md'), past, past);
  fs.writeFileSync(path.join(dir, 'new.md'), 'Updated: x \u00b7 Task: A very long task description here\n');
  assert.strictEqual(parts.handoffTask(cwd), 'A very long task de\u2026');
  assert.strictEqual(parts.handoffTask(tmpDir('bajzi-nr-')), null);
});

test('parseGitStatus: branch, dirty, detached', () => {
  assert.deepStrictEqual(parts.parseGitStatus('# branch.oid abc\n# branch.head main\n'), { branch: 'main', dirty: false });
  assert.deepStrictEqual(parts.parseGitStatus('# branch.oid abc\n# branch.head main\n1 .M N... 100644 100644 100644 a b a.txt\n'), { branch: 'main', dirty: true });
  assert.deepStrictEqual(parts.parseGitStatus('# branch.oid 1234567890\n# branch.head (detached)\n'), { branch: '1234567', dirty: false });
  assert.strictEqual(parts.parseGitStatus(''), null);
});

test('glmShare: no cache -> null and one refresh; lock suppresses a second refresh', () => {
  const home = tmpDir('bajzi-h-');
  let calls = 0;
  const refresh = () => { calls++; };
  assert.strictEqual(parts.glmShare({ nowMs: NIGHT, home, env: {}, refresh }), null);
  assert.strictEqual(parts.glmShare({ nowMs: NIGHT + 1000, home, env: {}, refresh }), null);
  assert.strictEqual(calls, 1);
});

test('glmShare: stale cache returns the old value and refreshes; fresh cache does not refresh', () => {
  const home = tmpDir('bajzi-h-');
  const cache = path.join(home, '.claude', 'bajzi', 'glm-share.json');
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  let calls = 0;
  const refresh = () => { calls++; };
  fs.writeFileSync(cache, JSON.stringify({ ts: NIGHT - 400000, pct: 50 }));
  assert.strictEqual(parts.glmShare({ nowMs: NIGHT, home, env: {}, refresh }), 50);
  assert.strictEqual(calls, 1);
  fs.writeFileSync(cache, JSON.stringify({ ts: NIGHT - 1000, pct: 70 }));
  fs.rmSync(cache + '.lock', { force: true });
  assert.strictEqual(parts.glmShare({ nowMs: NIGHT, home, env: {}, refresh }), 70);
  assert.strictEqual(calls, 1);
});

test('refreshGlm timeout stops the worker under the shell', async t => {
  const dir = tmpDir('bajzi-w-');
  const fake = path.join(dir, 'slow worker.js');
  const pidFile = path.join(dir, 'pid');
  fs.writeFileSync(fake, `
    const fs = require('node:fs');
    fs.writeFileSync(process.argv[2], String(process.pid));
    setInterval(() => { if (!fs.existsSync(process.argv[2])) process.exit(0); }, 100);
    setTimeout(() => process.exit(1), 70000);
  `);
  t.after(() => fs.rmSync(pidFile, { force: true }));
  const env = { ...process.env, BAJZI_WORKER_CMD: `"${process.execPath}" "${fake}" "${pidFile}"` };
  const start = performance.now();
  await parts.refreshGlm(path.join(dir, 'glm-share.json'), env, 1000);
  // A surviving worker holds the pipe open until its own 70 s exit.
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 30000, `refresh took ${elapsed} ms after a 1 s timeout`);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  // Allow the OS to reap the worker after the shell exits.
  for (let i = 0; i < 50; i++) {
    try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return; throw e; }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail('worker still alive after timeout');
});

for (const pct of [null, 72]) {
  test(`refreshGlm failure backs off for 30 minutes (previous share: ${pct})`, async t => {
    const home = tmpDir('bajzi-h-');
    const cache = parts.glmCachePath(home);
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    if (pct !== null) fs.writeFileSync(cache, JSON.stringify({ ts: NIGHT - 400000, pct }));
    let calls = 0, pending;
    const refresh = () => {
      if (++calls === 1) pending = parts.refreshGlm(cache, { ...process.env, BAJZI_WORKER_CMD: 'bajzi-no-such-worker-xyz' });
    };
    t.mock.method(Date, 'now', () => NIGHT);
    const renderAt = ms => parts.glmShare({ nowMs: NIGHT + ms, home, refresh });
    assert.strictEqual(renderAt(-1000), pct);   // cooldown starts at failure, not launch
    await pending;
    assert.strictEqual(renderAt(30 * 60000 - 1), pct);
    assert.strictEqual(calls, 1);
    assert.strictEqual(renderAt(30 * 60000), pct);
    assert.strictEqual(renderAt(30 * 60000 + 1), pct);
    assert.strictEqual(calls, 2);
  });
}

test('refreshGlm caches glm_share_pct and releases the lock on success', async () => {
  const dir = tmpDir('bajzi-w-');
  const fake = path.join(dir, 'fake-worker.js');
  fs.writeFileSync(fake, 'process.stdout.write(JSON.stringify({ glm_share_pct: 71.6 }))');
  const cache = path.join(dir, 'glm-share.json');
  fs.writeFileSync(cache + '.lock', String(Date.now()));
  await parts.refreshGlm(cache, Object.assign({}, process.env, { BAJZI_WORKER_CMD: `"${process.execPath}" "${fake}"` }));
  assert.strictEqual(JSON.parse(fs.readFileSync(cache, 'utf8')).pct, 72);
  assert.strictEqual(fs.existsSync(cache + '.lock'), false);
});

test('M4: a failed refresh keeps the last good GLM value (never overwrites it with null)', async () => {
  const dir = tmpDir('bajzi-w-');
  const cache = path.join(dir, 'glm-share.json');
  fs.writeFileSync(cache, JSON.stringify({ ts: 1000, pct: 72 }));
  fs.writeFileSync(path.join(dir, 'bad-worker.js'), 'process.stdout.write("not json")');
  await parts.refreshGlm(cache, Object.assign({}, process.env, { BAJZI_WORKER_CMD: 'bajzi-no-such-worker-xyz' }));
  assert.strictEqual(JSON.parse(fs.readFileSync(cache, 'utf8')).pct, 72);
  await parts.refreshGlm(cache, Object.assign({}, process.env, { BAJZI_WORKER_CMD: `"${process.execPath}" "${path.join(dir, 'bad-worker.js')}"` }));
  assert.strictEqual(JSON.parse(fs.readFileSync(cache, 'utf8')).pct, 72);
});

test('M3: the refresh lock is taken with wx -- a just-created (still empty) lock suppresses a refresh', () => {
  const home = tmpDir('bajzi-h-');
  const cache = parts.glmCachePath(home);
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache + '.lock', '');                          // a concurrent writer mid-create
  let calls = 0;
  assert.strictEqual(parts.glmShare({ nowMs: Date.now(), home, env: {}, refresh: () => { calls++; } }), null);
  assert.strictEqual(calls, 0);
  fs.writeFileSync(cache + '.lock', String(Date.now() - 120000));  // even a crashed refresher leaves a cooldown
  parts.glmShare({ nowMs: Date.now(), home, env: {}, refresh: () => { calls++; } });
  assert.strictEqual(calls, 0);
  fs.writeFileSync(cache + '.lock', String(Date.now() - 30 * 60000));  // expired lock is taken over once
  parts.glmShare({ nowMs: Date.now(), home, env: {}, refresh: () => { calls++; } });
  parts.glmShare({ nowMs: Date.now(), home, env: {}, refresh: () => { calls++; } });
  assert.strictEqual(calls, 1);
});

test('glmShare: two renders taking over the same expired lock start only one refresh', t => {
  const home = tmpDir('bajzi-h-');
  const lock = parts.glmCachePath(home) + '.lock';
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, String(NIGHT - 30 * 60000));
  let calls = 0;
  const render = () => parts.glmShare({ home, nowMs: NIGHT, refresh: () => { calls++; } });
  const unlink = fs.unlinkSync;
  t.mock.method(fs, 'unlinkSync', file => {
    if (file === lock) render();   // another reader just before stale removal
    unlink(file);
  }, { times: 1 });
  render();
  assert.strictEqual(calls, 1);
});

test('M3: 8 concurrent status lines start at most one refresh', () => {
  const home = tmpDir('bajzi-h-');
  const hits = path.join(home, 'hits.txt');
  const script = path.join(home, 'race.js');
  fs.writeFileSync(script, `const parts = require(process.argv[3]);
const fs = require('node:fs');
const start = Number(process.argv[2]);
while (Date.now() < start) { /* align the racers */ }
parts.glmShare({ nowMs: Date.now(), home: process.argv[4], env: {}, refresh: () => fs.appendFileSync(process.argv[5], 'x') });
`);
  const { spawn } = require('node:child_process');
  const start = Date.now() + 700;
  const kids = [];
  for (let i = 0; i < 8; i++) kids.push(spawn(process.execPath, [script, String(start), path.join(NODE_DIR, 'lib', 'status-parts.js'), home, hits], { stdio: 'ignore' }));
  return Promise.all(kids.map(k => new Promise(r => k.on('exit', r)))).then(() => {
    assert.strictEqual(fs.readFileSync(hits, 'utf8').length, 1);
  });
});

test('M1: a cached git-info entry that fails the schema is ignored and recomputed', () => {
  const cwd = gitRepo('feat/x');
  const now = Date.now();
  for (const info of [
    { branch: 'evil\x1b]0;pwned\x07', dirty: false },
    { branch: 'main\r\nfake', dirty: false },
    { branch: 42, dirty: false },
    { branch: 'main', dirty: 'yes' },
    { branch: '', dirty: false },
    'main',
    [1],
  ]) {
    fs.writeFileSync(parts.gitCachePath(cwd), JSON.stringify({ ts: now, info }));
    assert.deepStrictEqual(parts.gitInfo(cwd, now), { branch: 'feat/x', dirty: false }, JSON.stringify(info));
  }
  fs.writeFileSync(parts.gitCachePath(cwd), JSON.stringify({ ts: now, info: { branch: 'cached', dirty: true } }));
  assert.deepStrictEqual(parts.gitInfo(cwd, now), { branch: 'cached', dirty: true });   // a valid entry is still used
});

test('M1: control and ESC characters are stripped from branch text', () => {
  assert.deepStrictEqual(parts.parseGitStatus('# branch.oid abc\n# branch.head ma\x1b[31min\x07\n'), { branch: 'ma[31min', dirty: false });
});

test('RF5: status line degrades to a clean single line', () => {
  const cwd = tmpDir('bajzi-nr-');                               // not a repo, no runtime/
  const stdin = JSON.stringify({ workspace: { current_dir: cwd } }); // no model, no context_window
  const r = runScript(SCRIPT, stdin, { CC_WORKER_MODE: 'glm', BAJZI_WORKER_CMD: 'bajzi-no-such-worker-xyz' }, { cwd });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stderr, '');
  assert.match(strip(r.stdout), /^L2 \(Opt\.\) · GPT on · GLM (?:on|off peak -> \d\d:\d\d)( \u00b7 peak [^\u00b7\n]+)?\n$/);
  const empty = runScript(SCRIPT, '', {}, { cwd });
  assert.strictEqual(empty.code, 0);
  assert.match(strip(empty.stdout), /^L0 \(NO GUARD\)( \u00b7 peak [^\u00b7\n]+)?\n$/);
  const garbage = runScript(SCRIPT, 'not json', {}, { cwd });
  assert.strictEqual(garbage.code, 0);
  assert.strictEqual(garbage.stderr, '');
});

test('the status line writes the bridge for a safe session id only', () => {
  const cwd = tmpDir('bajzi-nr-');
  const ok = runScript(SCRIPT, JSON.stringify({ session_id: 'sess-1', context_window: { remaining_percentage: 45 }, workspace: { current_dir: cwd } }), {}, { cwd });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ok.tmp, 'bajzi-ctx-sess-1.json'), 'utf8')).used_pct, 55);
  const bad = runScript(SCRIPT, JSON.stringify({ session_id: '../evil', context_window: { remaining_percentage: 45 }, workspace: { current_dir: cwd } }), {}, { cwd });
  assert.deepStrictEqual(fs.readdirSync(bad.tmp).filter(n => n.startsWith('bajzi-ctx-')), []);
  assert.ok(!fs.existsSync(path.join(path.dirname(bad.tmp), 'bajzi-ctx-..', 'evil.json')));
});

test('the bridge carries used_tokens = input + cache creation + cache read; no current_usage = no used_tokens', () => {
  const cwd = tmpDir('bajzi-nr-');
  const cw = { remaining_percentage: 41, context_window_size: 400000, current_usage: { input_tokens: 4000, cache_creation_input_tokens: 30000, cache_read_input_tokens: 200000, output_tokens: 9 } };
  const r = runScript(SCRIPT, JSON.stringify({ session_id: 'sess-t', context_window: cw, workspace: { current_dir: cwd } }), {}, { cwd });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(r.tmp, 'bajzi-ctx-sess-t.json'), 'utf8')).used_tokens, 234000);
  const n = runScript(SCRIPT, JSON.stringify({ session_id: 'sess-n', context_window: { remaining_percentage: 41 }, workspace: { current_dir: cwd } }), {}, { cwd });
  const j = JSON.parse(fs.readFileSync(path.join(n.tmp, 'bajzi-ctx-sess-n.json'), 'utf8'));
  assert.strictEqual(j.used_pct, 59);
  assert.ok(!('used_tokens' in j));
});

test('the bridge ts is the render\'s start time, taken before the input is read (a render that spans a compaction stays a pre-compact value)', () => {
  const cwd = tmpDir('bajzi-nr-');
  const aux = tmpDir('bajzi-sa-');
  const stamp = path.join(aux, 'stdin-read-at');
  // Preloaded into the status line: stamps the moment stdin is first read, then holds that read 200 ms.
  const preload = path.join(aux, 'hold-stdin.js');
  fs.writeFileSync(preload, `const fs = require('node:fs'); const read = fs.readFileSync;
fs.readFileSync = function (fd, ...a) {
  if (fd === 0) { fs.writeFileSync(${JSON.stringify(stamp)}, String(Date.now())); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); }
  return read.call(fs, fd, ...a);
};`);
  const r = runScript(SCRIPT, JSON.stringify({ session_id: 'sess-ts', context_window: { remaining_percentage: 45 }, workspace: { current_dir: cwd } }), { NODE_OPTIONS: `--require ${preload}` }, { cwd });
  assert.strictEqual(r.code, 0);
  const ts = JSON.parse(fs.readFileSync(path.join(r.tmp, 'bajzi-ctx-sess-ts.json'), 'utf8')).ts;
  const readAt = Number(fs.readFileSync(stamp, 'utf8'));
  assert.ok(Math.abs(ts - readAt) < 60_000, 'the same clock');
  assert.ok(ts <= readAt, `bridge ts ${ts} is later than the stdin read ${readAt}`);
});

// --- the line file <status dir>/<session_id>.line.json (the status record contract, spec §6.5) ---
const noCtxLimits = { ORCH_CTX_LIMIT_TOKENS: '', ORCH_CTX_LIMITS_FILE: '', ORCH_CTX_HARD_TOKENS: '' };
const LINE = 'Opus 5.5 \u00b7 L0 (NO GUARD) \u00b7 feat/x* \u00b7 status line port \u00b7 128k / 300k \u00b7 5h 42% \u00b7 7d 34% \u00b7 Q1';
const lineRe = line => new RegExp('^' + line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '( \u00b7 peak [^\u00b7\n]+)?\n$');
const fullInput = cwd => ({
  session_id: 's1', session_name: 'night', cwd, model: { display_name: 'Opus 5.5' },
  workspace: { current_dir: cwd, project_dir: cwd, git_worktree: 'wt-1' },
  context_window: { remaining_percentage: 58, used_percentage: 42.5, current_usage: { input_tokens: 128000 } }, cost: { total_cost_usd: 1.23 },
  rate_limits: { five_hour: { used_percentage: 42 }, seven_day: { used_percentage: 33.6 } },
});
const lineFile = (d, id = 's1') => JSON.parse(fs.readFileSync(path.join(d, `${id}.line.json`), 'utf8'));

function meterFixture() {
  const cwd = tmpDir('bajzi-meter-');
  const dir = path.join(cwd, 'meter');
  const input = fullInput(cwd);
  const env = { BAJZI_METER_DIR: dir, BAJZI_STATUS_DIR: path.join(cwd, 'status'), NO_COLOR: '1' };
  const run = () => {
    const r = runScript(SCRIPT, JSON.stringify(input), env, { cwd });
    assert.deepStrictEqual([r.code, r.stderr], [0, '']);
    return r.stdout;
  };
  const rows = () => fs.readFileSync(path.join(dir, 'meter-history.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  return { dir, input, run, rows };
}

test('meter: two sessions land after the host stamp ages five minutes', () => {
  const { dir, input, run, rows } = meterFixture();
  const now = Math.floor(Date.now() / 1000);
  input.rate_limits.five_hour.resets_at = now + 600;
  input.rate_limits.seven_day.resets_at = now + 3600;
  run();
  const host = require('node:os').hostname();
  const old = now - 301;
  fs.utimesSync(path.join(dir, `meter-history.${host}.stamp`), old, old);
  input.session_id = 's2';
  run();
  const samples = rows();
  assert.deepStrictEqual(samples.map(s => s.sid), ['s1', 's2']);
  assert.ok(samples[0].ts >= now && samples[0].ts <= Date.now() / 1000);
  assert.deepStrictEqual(samples[0], { ts: samples[0].ts, sid: 's1', host,
    five_pct: 42, seven_pct: 33.6, five_reset: now + 600, seven_reset: now + 3600 });
});

test('meter: sessions share the throttle within five minutes even without resets', () => {
  const { input, run, rows } = meterFixture();
  run();
  input.session_id = 's2';
  run();
  assert.deepStrictEqual(rows().map(s => s.sid), ['s1']);
});

test('meter: missing rate_limits creates neither history nor stamp', () => {
  const { dir, input, run } = meterFixture();
  delete input.rate_limits;
  run();
  assert.ok(!fs.existsSync(dir));
});

test('meter: seven-day reset at or before sample time does not consume the stamp', () => {
  const { dir, input, run } = meterFixture();
  input.rate_limits.seven_day.resets_at = Math.floor(Date.now() / 1000);
  run();
  assert.ok(!fs.existsSync(dir));
});

test('meter: a failed write leaves the rendered line unchanged', () => {
  const { dir, run } = meterFixture();
  const line = run();
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, '');
  assert.strictEqual(run(), line);
});

test('line file: the contract fields from a full fixture; the rendered line is byte-identical to the pinned one', () => {
  const cwd = fixtureRepo();
  const d = tmpDir('bajzi-ln-');
  const t0 = Math.floor(Date.now() / 1000);
  const r = runScript(SCRIPT, JSON.stringify(fullInput(cwd)), { ...noCtxLimits, BAJZI_STATUS_DIR: d, NO_COLOR: '1' }, { cwd });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stderr, '');
  assert.match(r.stdout, lineRe(LINE));
  const f = lineFile(d);
  assert.ok(f.ts >= t0 && f.ts <= Math.floor(Date.now() / 1000), String(f.ts));
  assert.deepStrictEqual(f, { v: 1, session_id: 's1', session_name: 'night', cwd, project_dir: cwd, git_worktree: 'wt-1',
    branch: 'feat/x', model: 'Opus 5.5', ctx_pct: 42.5, ctx_window: 300000, cost_usd: 1.23, five_hour_pct: 42, seven_day_pct: 33.6, bajzi_level: 'L0', ts: f.ts });
  assert.deepStrictEqual(fs.readdirSync(d), ['s1.line.json']);
});

test('line file: missing data = the key is omitted; GLM share and level come from the rendered facts', () => {
  const cwd = tmpDir('bajzi-nr-');                                   // not a repo: no branch
  const home = tmpDir('bajzi-h-');
  fs.mkdirSync(path.join(home, '.claude', 'bajzi'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'bajzi', 'glm-share.json'), JSON.stringify({ ts: Date.now(), pct: 64 }));
  const d = tmpDir('bajzi-ln-');
  const r = runScript(SCRIPT, JSON.stringify({ session_id: 's2', workspace: { current_dir: cwd }, context_window: { remaining_percentage: 90 } }),
    { HOME: home, BAJZI_STATUS_DIR: d, CC_WORKER_MODE: 'glm', NO_COLOR: '1' }, { cwd });
  assert.match(r.stdout, /^L2 \(Opt\.\) · GPT on · GLM (?:on|off peak -> \d\d:\d\d) \u00b7 GLM 64%( \u00b7 peak [^\u00b7\n]+)?\n$/);
  const f = lineFile(d, 's2');
  assert.deepStrictEqual(f, { v: 1, session_id: 's2', cwd, glm_share: 64, bajzi_level: 'L2', ts: f.ts });
});

test('line file: an unwritable status dir, an unsafe id or a missing lib/session-status.js still renders the same line', () => {
  const cwd = fixtureRepo();
  const stdin = JSON.stringify(fullInput(cwd));
  const file = path.join(tmpDir('bajzi-ln-'), 'file');
  fs.writeFileSync(file, 'x');
  for (const dir of [file, path.join(file, 'sub')]) {
    const r = runScript(SCRIPT, stdin, { ...noCtxLimits, BAJZI_STATUS_DIR: dir, NO_COLOR: '1' }, { cwd });
    assert.deepStrictEqual([r.code, r.stderr], [0, ''], dir);
    assert.match(r.stdout, lineRe(LINE), dir);
  }
  const d = tmpDir('bajzi-ln-');
  const bad = runScript(SCRIPT, JSON.stringify(Object.assign(fullInput(cwd), { session_id: '../evil' })), { ...noCtxLimits, BAJZI_STATUS_DIR: d, NO_COLOR: '1' }, { cwd });
  assert.match(bad.stdout, lineRe(LINE));
  assert.deepStrictEqual(fs.readdirSync(d), []);
  const copy = tmpDir('bajzi-slc-');                                 // a partial install without the new lib
  fs.mkdirSync(path.join(copy, 'lib'));
  fs.copyFileSync(SCRIPT, path.join(copy, 'statusline.js'));
  for (const f of fs.readdirSync(path.join(NODE_DIR, 'lib'))) {
    if (f.endsWith('.js') && f !== 'session-status.js') fs.copyFileSync(path.join(NODE_DIR, 'lib', f), path.join(copy, 'lib', f));
  }
  const p = runScript(path.join(copy, 'statusline.js'), stdin, { ...noCtxLimits, BAJZI_STATUS_DIR: d, NO_COLOR: '1' }, { cwd });
  assert.deepStrictEqual([p.code, p.stderr], [0, '']);
  assert.match(p.stdout, lineRe(LINE));
  assert.match(fs.readFileSync(path.join(p.home, '.claude', 'bajzi', 'hook-errors.log'), 'utf8'), / statusline Cannot find module/);
});

test('line file: rewritten only when the content changed or 30 s passed since its own ts', () => {
  const d = tmpDir('bajzi-ln-');
  const env = { BAJZI_STATUS_DIR: d };
  const p = path.join(d, 's1.line.json');
  const inp = cost => ({ session_id: 's1', workspace: { current_dir: 'D:/a' }, cost: { total_cost_usd: cost } });
  const facts = { level: 1, branch: 'main', glm: 50 };
  assert.strictEqual(writeLine(inp(1), facts, 1000000, env), true);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(p, 'utf8')),
    { v: 1, session_id: 's1', cwd: 'D:/a', branch: 'main', cost_usd: 1, glm_share: 50, bajzi_level: 'L1', ts: 1000 });
  const step = (cost, nowMs, f = facts) => { writeLine(inp(cost), f, nowMs, env); return JSON.parse(fs.readFileSync(p, 'utf8')); };
  assert.strictEqual(step(1, 1029999).ts, 1000);                     // same content, 29.999 s: skipped
  assert.deepStrictEqual([step(2, 1010000).ts, step(2, 1010000).cost_usd], [1010, 2]);   // content changed: written
  assert.strictEqual(step(2, 1039999).ts, 1010);
  assert.strictEqual(step(2, 1040000).ts, 1040);                     // 30 s since its own ts: written
  assert.strictEqual(step(2, 1041000, { level: 1, branch: 'other', glm: 50 }).branch, 'other');
  assert.strictEqual(step(2, 5000).ts, 5);                           // the clock went back: written
  assert.strictEqual(writeLine({ session_id: '../x' }, facts, 1, env), false);
  assert.strictEqual(writeLine({}, facts, 1, env), false);
  assert.deepStrictEqual(fs.readdirSync(d), ['s1.line.json']);
});

test('plan limits: 5h and 7d parts follow the bar, rounded; absent/invalid -> omitted, no throw', () => {
  const cwd = tmpDir('bajzi-nr-');
  const r = rl => strip(render({ context_window: { remaining_percentage: 58, current_usage: { input_tokens: 128000 } }, workspace: { current_dir: cwd }, rate_limits: rl },
    { env: {}, home: tmpDir('bajzi-h-'), nowMs: NIGHT, color: false }));
  assert.match(r({ five_hour: { used_percentage: 20 }, seven_day: { used_percentage: 34 } }), /128k \u00b7 5h 20% \u00b7 7d 34%/);
  assert.match(r({ seven_day: { used_percentage: 33.6 } }), /128k \u00b7 7d 34%$/);
  const only5 = r({ five_hour: { used_percentage: 20 } });
  assert.match(only5, /5h 20%/); assert.doesNotMatch(only5, /7d/);
  for (const bad of [undefined, null, 'x', { five_hour: null, seven_day: 'x' }, { five_hour: { used_percentage: 'x' }, seven_day: { used_percentage: NaN } }]) {
    const l = r(bad);
    assert.doesNotMatch(l, /5h|7d|NaN/);
  }
});

test('line file: seven_day_pct next to five_hour_pct', () => {
  const d = tmpDir('bajzi-ln-');
  writeLine(fullInput(tmpDir('bajzi-nr-')), { level: 0 }, Date.now(), { BAJZI_STATUS_DIR: d });
  const f = lineFile(d);
  assert.strictEqual(f.five_hour_pct, 42);
  assert.strictEqual(f.seven_day_pct, 33.6);
});

test('goal field sits after the task, before the bar; absent when inactive or no transcript_path', () => {
  const cwd = fixtureRepo();
  const f = path.join(tmpDir('bajzi-tr-'), 't.jsonl');
  const rec = a => JSON.stringify({ type: 'attachment', timestamp: new Date(NIGHT - 125 * 60000).toISOString(), attachment: Object.assign({ type: 'goal_status', condition: 'c' }, a) }) + '\n';
  fs.writeFileSync(f, rec({ met: false, sentinel: true }) + rec({ met: false }));
  const o = { env: {}, home: tmpDir('bajzi-h-'), nowMs: NIGHT, color: false };
  const sid = `gl-${process.pid}-${Date.now()}`;
  const line = strip(render(input(cwd, { session_id: sid, transcript_path: f }), o));
  assert.strictEqual(line, 'Opus 5.5 \u00b7 L0 (NO GUARD) \u00b7 feat/x* \u00b7 status line port \u00b7 \u25ce goal 1 eval 2h 5m \u00b7 128k / 400k \u00b7 Q1');
  assert.ok(!render(input(cwd, { session_id: sid }), o).includes('goal'));
  assert.ok(!render(input(cwd, { session_id: sid, transcript_path: '' }), o).includes('goal'));
  fs.appendFileSync(f, rec({ met: true }));
  assert.ok(!render(input(cwd, { session_id: sid, transcript_path: f }), o).includes('goal'));
});

test('p95 of 20 warm runs < 150 ms', PERF, () => {
  const cwd = fixtureRepo();
  const home = tmpDir('bajzi-h-');
  const tmp = tmpDir('bajzi-t-');
  const stdin = JSON.stringify(input(cwd));
  runScript(SCRIPT, stdin, { HOME: home, TMPDIR: tmp }, { cwd });   // warm the git cache
  const ms = [];
  for (let i = 0; i < 20; i++) ms.push(runScript(SCRIPT, stdin, { HOME: home, TMPDIR: tmp }, { cwd }).ms);
  assert.ok(p95(ms) < 150, `p95 ${p95(ms).toFixed(1)} ms`);
});

test('p95 < 150 ms with a ~20 MB transcript and an active goal near the end', PERF, () => {
  const cwd = fixtureRepo();
  const home = tmpDir('bajzi-h-');
  const tmp = tmpDir('bajzi-t-');
  const f = path.join(tmp, 'big.jsonl');
  const filler = JSON.stringify({ type: 'user', message: 'x'.repeat(1000) }) + '\n';
  const rec = a => JSON.stringify({ type: 'attachment', timestamp: new Date().toISOString(), attachment: Object.assign({ type: 'goal_status', condition: 'c' }, a) }) + '\n';
  fs.writeFileSync(f, filler.repeat(20000) + rec({ met: false, sentinel: true }) + rec({ met: false }));
  const stdin = JSON.stringify(input(cwd, { transcript_path: f }));
  for (let i = 0; i < 8; i++) runScript(SCRIPT, stdin, { HOME: home, TMPDIR: tmp }, { cwd });   // warm: git + goal cache catch-up
  const ms = [];
  for (let i = 0; i < 20; i++) {
    const r = runScript(SCRIPT, stdin, { HOME: home, TMPDIR: tmp }, { cwd });
    ms.push(r.ms);
    assert.match(r.stdout, /\u25ce goal 1 eval/, 'the goal field is rendered in every timed run');
  }
  assert.ok(p95(ms) < 150, `p95 ${p95(ms).toFixed(1)} ms`);
});

// --- per-session level: the line shows THIS session's level (<status dir>/<session_id>.level) ---
test('per-session level: machine default glm, session A set tight -> A shows L3, B shows L2', () => {
  const cwd = tmpDir('bajzi-nr-');
  const home = tmpDir('bajzi-h-');
  const dir = path.join(home, '.claude', 'bajzi', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'worker-mode'), 'glm\n');
  fs.writeFileSync(path.join(dir, 'A.level'), 'tight\n');
  const lvl = (id, env = {}) => {
    const facts = {};
    render({ session_id: id, workspace: { current_dir: cwd } }, { env, home, nowMs: NIGHT, color: false, facts });
    return facts.level;
  };
  assert.strictEqual(lvl('A'), 3);
  assert.strictEqual(lvl('B'), 2);
  assert.strictEqual(lvl('A', { CC_WORKER_MODE: 'light' }), 1);                                  // env beats the session file
  fs.writeFileSync(path.join(dir, 'B.level'), 'claude\n');
  assert.strictEqual(lvl('B', { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' }), 3);   // non-Anthropic forces tight
  assert.strictEqual(lvl('../A'), 2);                                                           // unsafe id: machine default
});
test('per-session level end to end: the script reads the session file named by the input session_id', () => {
  const cwd = tmpDir('bajzi-nr-');
  const d = tmpDir('bajzi-ln-');
  fs.writeFileSync(path.join(d, 's9.level'), 'light\n');
  const r = runScript(SCRIPT, JSON.stringify({ session_id: 's9', workspace: { current_dir: cwd } }), { BAJZI_STATUS_DIR: d, NO_COLOR: '1' }, { cwd });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^L1( |\n)/);
  assert.strictEqual(lineFile(d, 's9').bajzi_level, 'L1');
});

test('repo default: <cwd>/runtime/worker-mode changes the shown level, beats the machine file, loses to the session file', () => {
  const cwd = tmpDir('bajzi-nr-');
  const home = tmpDir('bajzi-h-');
  const dir = path.join(home, '.claude', 'bajzi', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(cwd, 'runtime'));
  fs.writeFileSync(path.join(home, '.claude', 'worker-mode'), 'glm\n');
  const lvl = id => {
    const facts = {};
    render({ session_id: id, workspace: { current_dir: cwd } }, { env: {}, home, nowMs: NIGHT, color: false, facts });
    return facts.level;
  };
  assert.strictEqual(lvl('A'), 2);
  fs.writeFileSync(path.join(cwd, 'runtime', 'worker-mode'), 'light\n');
  assert.strictEqual(lvl('A'), 1);
  fs.writeFileSync(path.join(dir, 'A.level'), 'tight\n');
  assert.strictEqual(lvl('A'), 3);
  assert.strictEqual(lvl('B'), 1);
});

test('repo default: the status line reads it at workspace.project_dir, not at the cwd subfolder', () => {
  const proj = tmpDir('bajzi-nr-');
  const sub = path.join(proj, 'sub');
  const home = tmpDir('bajzi-h-');
  fs.mkdirSync(path.join(sub, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'runtime'));
  fs.writeFileSync(path.join(proj, 'runtime', 'worker-mode'), 'tight\n');
  fs.writeFileSync(path.join(sub, 'runtime', 'worker-mode'), 'claude\n');
  const facts = {};
  render({ session_id: 'A', workspace: { current_dir: sub, project_dir: proj } }, { env: {}, home, nowMs: NIGHT, color: false, facts });
  assert.strictEqual(facts.level, 3);
});

test('GLM share: no ! marker at any share (42, 60) and any level (L2, L3); the field is the plain percentage', () => {
  const home = tmpDir('bajzi-h-');
  fs.mkdirSync(path.join(home, '.claude', 'bajzi'), { recursive: true });
  const cwd = tmpDir('bajzi-nr-');
  const r = mode => strip(render({ workspace: { current_dir: cwd } }, { env: { CC_WORKER_MODE: mode }, home, nowMs: NIGHT }));
  for (const pct of [42, 60]) {
    fs.writeFileSync(path.join(home, '.claude', 'bajzi', 'glm-share.json'), JSON.stringify({ ts: NIGHT - 1000, pct }));
    for (const mode of ['glm', 'tight']) {
      assert.ok(!r(mode).includes('!'), mode + ' ' + pct);   // no task field in this tmp cwd: a ! can only be the marker
      assert.ok(r(mode).endsWith('GLM ' + pct + '%'), mode + ' ' + pct);
    }
  }
});

test('context field: ORCH_CTX_LIMITS_FILE overrides the env limits per render; a bad, missing or relative file leaves them', t => {
  const home = tmpDir('bajzi-h-');
  const d = tmpDir('bajzi-lf-');
  t.after(() => { for (const x of [home, d]) fs.rmSync(x, { recursive: true, force: true }); });
  const file = path.join(d, 'limits.json');
  const col = (n, limitsFile = file) => render({ context_window: { used_percentage: Math.round(n / 4000), context_window_size: 400000, current_usage: { input_tokens: n } }, workspace: { current_dir: d } },
    { env: { ORCH_CTX_LIMIT_TOKENS: '130000', ORCH_CTX_LIMITS_FILE: limitsFile }, home, nowMs: NIGHT, color: true });
  const put = s => fs.writeFileSync(file, s);
  const ctx = (n, limitsFile = file) => strip(col(n, limitsFile)).match(/\d+k \/ 400k(?: · Limit: \d+k)?/)[0];
  put('{"soft":130000}');                                     // file soft = env soft
  assert.match(col(150000), /\x1b\[33m150k \/ 400k/);
  assert.strictEqual(ctx(150000), '150k / 400k · Limit: 130k');
  put('{"soft":160000}');                                     // the app raised it: same tokens, next render
  assert.match(col(150000), /\x1b\[32m150k \/ 400k/);
  assert.strictEqual(ctx(150000), '150k / 400k · Limit: 160k');
  put('{"soft":160000,"hard":155000}');                       // file hard: red from it
  assert.match(col(154999), /\x1b\[32m155k/);
  assert.match(col(155000), /\x1b\[31m155k \/ 400k/);
  put('{"soft":"x"}');                                        // invalid field = the env value
  assert.strictEqual(ctx(150000), '150k / 400k · Limit: 130k');
  assert.doesNotMatch(col(300000), /\x1b\[31m/, 'no env hard: the invalid file hard never makes it red');
  put('{oops');                                               // bad JSON
  assert.strictEqual(ctx(150000), '150k / 400k · Limit: 130k');
  fs.rmSync(file);                                            // missing file
  assert.strictEqual(ctx(150000), '150k / 400k · Limit: 130k');
  put('{"soft":90000}');                                      // a relative or empty path is never read
  assert.strictEqual(ctx(150000, 'limits.json'), '150k / 400k · Limit: 130k');
  assert.strictEqual(ctx(150000, ''), '150k / 400k · Limit: 130k');
});

test('context field: tokens / window, Limit, colour, no percentage; record keeps ctx_pct and adds ctx_window', () => {
  const cwd = fixtureRepo();
  const cu = n => ({ input_tokens: n });
  const mk = (cw, env = {}, color = false) => render({ context_window: cw, workspace: { current_dir: cwd } },
    { env, home: tmpDir('bajzi-h-'), nowMs: NIGHT, color });
  const ln = (cw, env) => strip(mk(cw, env));
  const tail = s => s.split(' \u00b7 ').slice(3).join(' \u00b7 ');   // after model, level, branch, task
  assert.strictEqual(tail(ln({ remaining_percentage: 68, used_percentage: 32, context_window_size: 400000, current_usage: cu(128000) })), '128k / 400k \u00b7 Q1');
  assert.strictEqual(tail(ln({ used_percentage: 13, context_window_size: 1000000, current_usage: cu(128400) })), '128k / 1M \u00b7 Q1');
  assert.strictEqual(tail(ln({ used_percentage: 10, context_window_size: 999700, current_usage: cu(100000) })), '100k / 1M \u00b7 Q1');
  assert.strictEqual(tail(ln({ remaining_percentage: 94, total_input_tokens: 60000, current_usage: cu(1000) })), '1k \u00b7 Q1');   // session total is not the window
  assert.strictEqual(tail(ln({ remaining_percentage: 73 })), 'Q1');   // no used tokens: omitted
  const big = { used_percentage: 32, context_window_size: 400000, current_usage: cu(128000) };
  assert.match(ln(big, { ORCH_CTX_LIMIT_TOKENS: '130000' }), /128k \/ 400k \u00b7 Limit: 130k/);
  assert.match(ln({ current_usage: cu(128000) }, { ORCH_CTX_LIMIT_TOKENS: '130000' }), /128k \u00b7 Limit: 130k/);
  for (const bad of ['abc', '0', '', '-5', '1.5']) assert.doesNotMatch(ln(big, { ORCH_CTX_LIMIT_TOKENS: bad }), /Limit/);
  assert.doesNotMatch(ln({ ...big, remaining_percentage: 68, used_percentage: 32 }, { ORCH_CTX_LIMIT_TOKENS: '130000' }), /%/);
  const col = (n, env) => mk({ context_window_size: 400000, current_usage: cu(n) }, env, true);
  assert.match(col(150000), /\x1b\[32m150k/);
  assert.match(col(199000), /\x1b\[32m/);
  assert.match(col(200000), /\x1b\[33m/);
  assert.match(col(150000, { ORCH_CTX_LIMIT_TOKENS: '130000' }), /\x1b\[33m/);
  assert.match(col(120000, { ORCH_CTX_LIMIT_TOKENS: '130000' }), /\x1b\[32m/);
  assert.match(col(300000, { ORCH_CTX_LIMIT_TOKENS: '130000' }), /\x1b\[33m/);   // no hard: never red
  assert.match(col(300000), /\x1b\[33m/);
  assert.match(col(139999, { ORCH_CTX_LIMIT_TOKENS: '130000', ORCH_CTX_HARD_TOKENS: '140000' }), /\x1b\[33m/);
  assert.match(col(140000, { ORCH_CTX_LIMIT_TOKENS: '130000', ORCH_CTX_HARD_TOKENS: '140000' }), /\x1b\[31m/);
  assert.match(col(250000, { ORCH_CTX_HARD_TOKENS: '240000' }), /\x1b\[31m/);
  assert.doesNotMatch(col(300000, { ORCH_CTX_HARD_TOKENS: 'x' }), /\x1b\[31m/);
  assert.strictEqual(windowSize({ context_window: { used_percentage: 5, total_input_tokens: 9e6 } }), null);
  assert.strictEqual(windowSize({ context_window: { used_percentage: 14, current_usage:
    { input_tokens: 1000, cache_creation_input_tokens: 4000, cache_read_input_tokens: 51000 } } }), 400000);
  assert.strictEqual(windowSize({}), null);
  const d = tmpDir('bajzi-ln-');
  writeLine({ session_id: 's9', context_window: { used_percentage: 27, current_usage: cu(108000), context_window_size: 400000 } },
    { level: 0 }, NIGHT, { BAJZI_STATUS_DIR: d });
  const f = lineFile(d, 's9');
  assert.strictEqual(f.ctx_pct, 27);
  assert.strictEqual(f.ctx_window, 400000);
});

function windowInput(tokens, pct, max = 1000000) {
  return { context_window: { context_window_size: max, used_percentage: pct,
    current_usage: tokens === undefined ? undefined : { input_tokens: tokens } } };
}

function checkWindow(input, expected, label) {
  const d = tmpDir('bajzi-window-');
  assert.strictEqual(windowSize(input), expected);
  const line = strip(render({ ...input, workspace: { current_dir: d } },
    { home: d, env: {}, nowMs: NIGHT, color: false }));
  writeLine({ ...input, session_id: 'sample' }, { level: 0 }, NIGHT, { BAJZI_STATUS_DIR: d });
  const record = lineFile(d, 'sample');
  if (expected === null) {
    assert.ok(!line.includes(' / '));
    assert.ok(!Object.hasOwn(record, 'ctx_window'));
  } else {
    assert.ok(line.includes(` / ${label}`), line);
    assert.strictEqual(record.ctx_window, expected);
  }
}

test('effective window: real rounded samples on a 1M model', () => {
  for (const [t, p] of [[168291, 42], [69257, 17], [66040, 17], [65983, 16], [304071, 76]]) {
    checkWindow(windowInput(t, p), 400000, '400k');
  }
});

test('effective window: stable at both rounding edges', () => {
  for (const size of [400000, 500000, 1000000]) {
    for (let p = 10; p <= 99; p++) {
      for (const edge of [p - 0.5, p + 0.49]) {
        assert.strictEqual(windowSize(windowInput(Math.round(size * edge / 100), p)), size);
      }
    }
  }
});

test('effective window: full and custom autocompact settings', () => {
  checkWindow(windowInput(420000, 42), 1000000, '1M');
  checkWindow(windowInput(210000, 42), 500000, '500k');
});

test('effective window: 50k, 10k and unrounded windows', () => {
  checkWindow(windowInput(225000, 50), 450000, '450k');
  checkWindow(windowInput(215000, 50), 430000, '430k');
  checkWindow(windowInput(344000, 80), 430000, '430k');
  checkWindow(windowInput(340000, 99), 343434, '343k');
});

test('effective window: capped at the model maximum', () => {
  checkWindow(windowInput(84000, 42, 200000), 200000, '200k');
  assert.strictEqual(windowSize(windowInput(120000, 40, 200000)), 200000);
});

test('effective window: insufficient usage omits denominator and record key', () => {
  for (const p of [9, undefined, null, NaN, Infinity]) checkWindow(windowInput(36000, p), null);
  for (const t of [undefined, 0]) checkWindow(windowInput(t, 42), null);
});

test('top project root lookup is cached for five seconds across renders', {skip:process.platform==='win32'}, t => {
  const home = tmpDir('bajzi-h-'), cwd = tmpDir('bajzi-cwd-');
  const dir = path.join(home,'.claude','bajzi');
  fs.mkdirSync(dir,{recursive:true}); fs.mkdirSync(path.join(cwd,'.git'));
  fs.writeFileSync(path.join(dir,'top-projects'),cwd+'\n');
  fs.writeFileSync(path.join(dir,'git'), '#!/bin/sh\n[ "$1" = rev-parse ] || exit 1\nprintf x >> count\nprintf "%s/.git\\n" "$PWD"\n', {mode:0o755});
  const prev = process.env.PATH;
  t.after(() => { process.env.PATH = prev; });
  process.env.PATH = dir+path.delimiter+prev;
  for (const dt of [0,1000,5000]) {
    assert.match(strip(render({cwd},{home,env:{CC_WORKER_MODE:'quality'},nowMs:NIGHT+dt})),/\btop\b/);
    assert.strictEqual(fs.readFileSync(path.join(cwd,'count'),'utf8'), dt < 5000 ? 'x' : 'xx');
  }
});
