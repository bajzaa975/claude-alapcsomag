'use strict';
delete process.env.ORCH_CTX_LIMITS_FILE;
delete process.env.CLAUDE_CODE_SESSION_ATTENDED;
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const REPORT = path.join(__dirname, '..', 'routing-report.js');
const ROUTER = path.join(__dirname, '..', 'cc-router.js');
const FIXTURE = path.join(__dirname, 'fixtures', 'routing-violations.sample.txt');
const NOW = new Date('2026-12-11T12:00:00Z');
const { report, parseLines, runSelftest, SELFTEST } = require(REPORT);

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-test-'));
  const proj = path.join(dir, 'proj'), home = path.join(dir, 'home');
  fs.mkdirSync(path.join(proj, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  return { dir, proj, home };
}
function write(s, text, routerLog) {
  fs.writeFileSync(path.join(s.proj, 'runtime', 'routing-violations.log'), text);
  if (routerLog) fs.writeFileSync(path.join(s.home, '.claude', 'cc-router.log'), routerLog);
}
const run = (s, extra) => report(Object.assign({ since: '24h', projects: [s.proj], home: s.home, now: NOW }, extra));
const T = (h, m = 0) => `2026-12-11T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`;
const hb = (h, level, gate, host = 'anthropic', sid = 's1') =>
  `${T(h)}\tlevel=${level}\tcause=heartbeat\tsrc=env\tgate=${gate}\thost=${host}\tversion=1.65.0\tsid=${sid}`;
const ev = (h, cause, rule, kv = '', level = 'light', sid = 's1') =>
  `${T(h)}\tlevel=${level}\tcause=${cause}\t${rule ? `rule=${rule}\t` : ''}tool=Agent\tsid=${sid}${kv ? '\t' + kv : ''}`;
const cli = (args, s) => spawnSync(process.execPath, [REPORT, ...args], {
  encoding: 'utf8', cwd: s.proj, env: Object.assign({}, process.env, { BAJZI_HOME: s.home }),
});

test('parse: both writer formats land in one event list', () => {
  const evs = parseLines(fs.readFileSync(FIXTURE, 'utf8'));
  assert.strictEqual(evs.length, 10);
  assert.strictEqual(evs[0].kv.cause, 'heartbeat');
  assert.strictEqual(evs[0].kv.gate, 'open');
  assert.strictEqual(evs[5].kv.model, 'haiku');          // counter space format: no cause key
  assert.strictEqual(evs[5].kv.cause, undefined);
  assert.strictEqual(evs[6].kv.level, 'glm');
  assert.strictEqual(evs[7].kv.fallback, 'sonnet');
  assert.strictEqual(evs[8].kv['reviewer-model'], 'glm-5.4');
  assert.strictEqual(evs[8].kv.cause, 'off-list');
});

test('M2: a closed-gate heartbeat at L1+ fails; open, L0 and non-Anthropic ones do not', () => {
  const bad = sandbox();
  write(bad, hb(9, 'tight', 'closed') + '\n');
  const rep = run(bad);
  assert.strictEqual(rep.worst, 2);
  assert.ok(rep.lines.some(l => l.startsWith('M2 FAIL')), rep.lines.join('\n'));
  assert.ok(rep.lines.some(l => l.trim().startsWith(T(9))), rep.lines.join('\n'));   // evidence line
  const ok = sandbox();
  write(ok, [hb(9, 'light', 'open'), hb(9, 'claude', 'closed'), hb(9, 'tight', 'closed', 'z.ai.example', 's9')].join('\n') + '\n',
    `${T(9)} entry=gpt provider=gpt model=sol headless\n`);   // M7 wants a launch on an L1/L3 day
  assert.strictEqual(run(ok).worst, 0);
});

test('M3: a cause=error line fails, none passes', () => {
  const bad = sandbox();
  write(bad, ev(9, 'error', '', 'msg=boom') + '\n');
  const rep = run(bad);
  assert.ok(rep.lines.some(l => l.startsWith('M3 FAIL')));
  const ok = sandbox();
  write(ok, hb(9, 'light', 'open') + '\n', `${T(9)} entry=gpt provider=gpt model=sol headless\n`);
  assert.strictEqual(run(ok).worst, 0);
});

test('M4: counter violations fail at L1/L3 and non-haiku at L2; fallback, reviewer and haiku-at-L2 do not', () => {
  const bad = sandbox();
  write(bad, `${T(9)} level=light model=haiku\n${T(9)} level=glm model=sonnet\n`);
  const rep = run(bad);
  assert.ok(rep.lines.some(l => l.startsWith('M4 FAIL')), rep.lines.join('\n'));
  assert.ok(rep.lines.some(l => l.includes('model=sonnet')));   // evidence names the model
  const ok = sandbox();
  write(ok, [`${T(9)} level=glm model=haiku`, `${T(9)} level=light fallback=sonnet`, `${T(9)} level=light reviewer-model=x cause=off-list`, `${T(9)} level=glm model=claude-haiku-4-5`].join('\n') + '\n');
  const rok = run(ok);
  assert.ok(rok.lines.some(l => l.startsWith('M4 OK')), rok.lines.join('\n'));
  assert.strictEqual(rok.worst, 0);
});

for (const level of ['quality', 'light']) {
  test(`M4: ${level} counter exempts only allowed pairs, never a writer or Sonnet reviewer`, t => {
    const s = sandbox();
    t.after(() => fs.rmSync(s.dir, { recursive: true, force: true }));
    const counter = path.resolve(__dirname, '../../hooks/routing-counter.sh');
    const log = path.join(s.proj, 'runtime', 'routing-violations.log');
    const env = { ...process.env, HOME: s.home, BAJZI_HOME: s.home, CC_WORKER_MODE: level,
      ANTHROPIC_BASE_URL: '', CC_PEAK_LOG: path.join(s.home, 'peak.log') };
    fs.writeFileSync(env.CC_PEAK_LOG, `${new Date().toISOString()} entry=glm\n`);
    function dispatch(subagent_type, model) {
      const input = JSON.stringify({ cwd: s.proj, tool_name: 'Agent', tool_input: { subagent_type, model } });
      const r = spawnSync('bash', [counter], { cwd: s.proj, env, input, encoding: 'utf8' });
      assert.strictEqual(r.status, 0, r.stderr);
      assert.strictEqual(r.stdout, '{}');
    }
    dispatch('bajzi:reviewer', 'opus');
    dispatch('bajzi:plan-critic', 'fable');
    for (const agent of ['Explore', 'Plan', 'web-fetch']) dispatch(agent, 'haiku');
    assert.ok(!fs.existsSync(log));
    dispatch('bajzi:reviewer', 'sonnet');
    dispatch('bajzi:implementer', 'opus');
    dispatch('general-purpose', 'haiku');
    const entries = parseLines(fs.readFileSync(log, 'utf8'));
    assert.deepStrictEqual(entries.map(e => e.kv.model), ['sonnet', 'opus', 'haiku']);
    assert.ok(entries.every(e => e.kv.level === 'quality'));
    assert.ok(run(s, { now: new Date() }).lines.some(l => /^M4 FAIL .*n=3$/.test(l)));
    write(s, ['agent=bajzi:reviewer model=opus', 'agent=Explore model=haiku', 'agent=Plan model=haiku',
      'agent=web-fetch model=haiku'].map(pair => `${T(9)} level=${level} ${pair}`).join('\n'));
    assert.ok(run(s).lines.some(l => l.startsWith('M4 OK')));
  });

  test(`M7: ${level} needs GPT even on a mixed L1/L3 day`, () => {
    const s = sandbox();
    for (const days of [hb(9, level, 'open'), [hb(9, 'tight', 'open'), hb(9, level, 'open')].join('\n')]) {
      write(s, days, `${T(9)} entry=glm provider=glm headless\n`);
      assert.ok(run(s).lines.some(l => l.startsWith('M7 FAIL')));
      write(s, days, `${T(9)} entry=gpt provider=gpt headless\n`);
      assert.ok(run(s).lines.some(l => l.startsWith('M7 OK')));
    }
  });
}

test('M5: three same-sid denials in 10 min warn, three such episodes fail, two lines stay OK', () => {
  const blk = (h, m) => `${T(h, m)}\tlevel=light\tcause=blocked\trule=r2-edit\ttool=Agent\tsid=s1`;
  const warn = sandbox();
  write(warn, [[9, 0], [9, 5], [9, 9]].map(([h, m]) => blk(h, m)).join('\n') + '\n');
  const rw = run(warn);
  assert.ok(rw.lines.some(l => l.startsWith('M5 WARN')), rw.lines.join('\n'));
  assert.strictEqual(rw.worst, 1);
  const fail = sandbox();
  write(fail, [[9, 0], [9, 1], [9, 2], [9, 30], [9, 31], [9, 32], [10, 30], [10, 31], [10, 32]]
    .map(([h, m]) => blk(h, m)).join('\n') + '\n');
  assert.strictEqual(run(fail).worst, 2);
  const ok = sandbox();
  write(ok, [ev(9, 'blocked', 'r2-edit'), ev(9, 'blocked', 'r2-edit')].join('\n') + '\n');
  assert.strictEqual(run(ok).worst, 0);
});

test('M6: zero warns across >=3 live sessions fails; >20 per session warns; a lone warn is OK', () => {
  const none = sandbox();
  const liveIds = [1, 2, 3, 4].map(i => hb(9, 'light', 'open', 'anthropic', `s${i}`)).join('\n') + '\n';
  write(none, liveIds);
  const rn = run(none, { r3Probe: () => false });
  assert.ok(rn.lines.some(l => l.startsWith('M6 FAIL')), rn.lines.join('\n'));
  assert.ok(rn.lines.some(l => l.includes('rule=M6') && l.includes('saver-guard.js')), rn.lines.join('\n'));   // the corrected card row
  // the same data, the rule proven live by the selftest: zero warns only means the main threads delegated
  const rp = run(none, { r3Probe: () => true });
  const okLine = rp.lines.find(l => l.startsWith('M6 '));
  assert.ok(okLine.startsWith('M6 OK') && okLine.includes('proven live by selftest'), rp.lines.join('\n'));
  // the probe spawns node: it must not run when there are warns
  let calls = 0;
  const counting = { r3Probe: () => { calls++; return true; } };
  const loud = sandbox();
  write(loud, [hb(9, 'light', 'open')].concat(Array.from({ length: 25 }, () => ev(9, 'warn', 'r3-bulk', 'line=a\tword=cat'))).join('\n') + '\n',
    `${T(9)} entry=gpt provider=gpt model=sol headless\n`);   // keep M7 out of the verdict
  const rl = run(loud, counting);
  assert.ok(rl.lines.some(l => l.startsWith('M6 WARN')), rl.lines.join('\n'));
  assert.ok(rl.lines.some(l => l.includes('top: cat=25')));
  assert.strictEqual(rl.worst, 1);
  const ok = sandbox();
  write(ok, [hb(9, 'light', 'open'), ev(9, 'warn', 'r3-bulk', 'line=a\tword=cat')].join('\n') + '\n',
    `${T(9)} entry=gpt provider=gpt model=sol headless\n`);
  assert.strictEqual(run(ok, counting).worst, 0);
  assert.strictEqual(calls, 0, 'the probe ran outside the zero-warns branch');
});

test('runSelftest: the refusal-3 warn case passes against the repo pre-tool.js (the M6 default probe)', () => {
  const r = runSelftest(SELFTEST.filter(c => c.want === 'warn'));
  assert.strictEqual(r.lines.length, 1, r.lines.join('\n'));
  assert.strictEqual(r.failed, 0, r.lines.join('\n'));
});

test('M6: a probe that throws, or a selftest that cannot create its temp dirs, is an M6 FAIL row, not a thrown report', () => {
  const s = sandbox();   // built before the patch below: it needs the real mkdtempSync
  write(s, [1, 2, 3].map(i => hb(9, 'light', 'open', 'anthropic', `s${i}`)).join('\n') + '\n',
    `${T(9)} entry=gpt provider=gpt model=sol headless\n`);   // keep M7 out of the verdict
  const check = rep => {
    assert.strictEqual(rep.worst, 2);
    const fails = rep.lines.filter(l => /^M\w* FAIL/.test(l));
    assert.strictEqual(fails.length, 1, rep.lines.join('\n'));   // M6 is the only failing row ...
    assert.ok(fails[0].includes('across 3 live sessions'), rep.lines.join('\n'));
    assert.ok(rep.lines.some(l => l.includes('rule=M6') && l.includes('saver-guard.js')), rep.lines.join('\n'));   // ... with its card
    for (const id of ['M2 OK', 'M3 OK', 'M4 OK', 'M5 OK', 'M7 OK', 'M7b OK', 'M8 INFO'])   // the other metric lines still print
      assert.ok(rep.lines.some(l => l.startsWith(id)), `${id} missing:\n${rep.lines.join('\n')}`);
  };
  check(run(s, { r3Probe: () => { throw new Error('probe exploded'); } }));
  // the default probe: the selftest's home dir cannot be created after its project dir was
  const orig = fs.mkdtempSync;
  let made, calls = 0;
  fs.mkdtempSync = p => { if (calls++ === 0) return (made = orig(p)); throw new Error(`EACCES: permission denied, mkdtemp '${p}'`); };
  try {
    const st = runSelftest(SELFTEST.filter(c => c.want === 'warn'));
    assert.strictEqual(st.failed, 1);
    assert.match(st.lines.join('\n'), /^FAIL selftest could not run: EACCES/);
    check(run(s));
    assert.ok(!fs.existsSync(made), 'the temp project dir was left behind');
  } finally { fs.mkdtempSync = orig; }
});

test('M7: an L3 day without a glm/gpt launch fails; with one it passes; an L0-only day is ignored', () => {
  const bad = sandbox();
  write(bad, hb(9, 'tight', 'open') + '\n');
  assert.ok(run(bad).lines.some(l => l.startsWith('M7 FAIL')));
  const ok = sandbox();
  write(ok, hb(9, 'tight', 'open') + '\n', `${T(9)} entry=glm provider=glm asked=sonnet model=glm-5.4 headless\n`);
  assert.strictEqual(run(ok).worst, 0);
  const l0 = sandbox();
  write(l0, hb(9, 'claude', 'open') + '\n');
  assert.strictEqual(run(l0).worst, 0);
});

test('M7b: >30% non-zero exits or >=3 peak/limit exits warn; healthy exits stay OK', () => {
  const exitLine = (c, i) => `${T(9)} entry=glm provider=glm asked=sonnet model=m headless cwd=/x exit=${c} dur_ms=1${i}`;
  const share = sandbox();
  write(share, '', [[75, 1], [0, 2], [0, 3], [1, 4], [0, 5]].map(([c, i]) => exitLine(c, i)).join('\n') + '\n');
  const rs = run(share);
  assert.ok(rs.lines.some(l => l.startsWith('M7b WARN')), rs.lines.join('\n'));   // 2/5 = 40%
  assert.strictEqual(rs.worst, 1);
  const peak = sandbox();
  write(peak, '', [[75, 1], [76, 2], [75, 3], [0, 4], [0, 5], [0, 6], [0, 7]].map(([c, i]) => exitLine(c, i)).join('\n') + '\n');
  assert.ok(run(peak).lines.some(l => l.startsWith('M7b WARN')));
  const ok = sandbox();
  write(ok, '', [[75, 1], [0, 2], [0, 3], [0, 4], [0, 5]].map(([c, i]) => exitLine(c, i)).join('\n') + '\n');   // 1/5 = 20%, peak=1
  assert.strictEqual(run(ok).worst, 0);
});

test('fixture: the committed sample (both formats, real failures) exits 2 with evidence and card rows', () => {
  const s = sandbox();
  fs.copyFileSync(FIXTURE, path.join(s.proj, 'runtime', 'routing-violations.log'));
  // a fixed --since: the fixture lines carry fixed dates, the default 24h window would age them out
  const r = cli(['--since', '2026-12-01T00:00:00Z'], s);
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  assert.ok(/M2 FAIL/.test(r.stdout) && /M3 FAIL/.test(r.stdout) && /M4 FAIL/.test(r.stdout), r.stdout);
  assert.ok(r.stdout.includes('card: rule=M2'));
  assert.ok(r.stdout.includes('M1 SKIP  M1 unavailable'));
});

test('CLI: --since ISO bounds the window; --out writes the report; clean sandbox exits 0', () => {
  const s = sandbox();
  write(s, ev(9, 'error', '', 'msg=boom') + '\n');
  const before = cli(['--since', '2026-12-11T08:00:00Z', '--out', path.join(s.dir, 'rep.txt')], s);
  assert.strictEqual(before.status, 2, before.stdout + before.stderr);   // the error line is inside the window
  assert.ok(fs.readFileSync(path.join(s.dir, 'rep.txt'), 'utf8').includes('routing report since'));
  const after = cli(['--since', '2026-12-11T10:00:00Z'], s);
  assert.strictEqual(after.status, 0, after.stdout + after.stderr);      // the window starts after it
});

test('--all-projects reads every project named in the session status records', () => {
  const s = sandbox();
  const p2 = path.join(s.dir, 'proj2');
  fs.mkdirSync(path.join(p2, 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(p2, 'runtime', 'routing-violations.log'), ev(9, 'error', '', 'msg=boom') + '\n');
  const sd = path.join(s.home, '.claude', 'bajzi', 'sessions');
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'a.event.json'), JSON.stringify({ session_id: 'a', cwd: s.proj }));
  fs.writeFileSync(path.join(sd, 'b.event.json'), JSON.stringify({ session_id: 'b', cwd: p2 }));
  // a fixed --since: the fixture lines carry fixed dates, the default 24h window would age them out
  const r = cli(['--all-projects', '--since', '2026-12-01T00:00:00Z', '--out', path.join(s.dir, 'rep.txt')], s);
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);   // proj2's error line is found
  assert.ok(r.stdout.includes('over 2 project(s)'), r.stdout);
  assert.ok(fs.readFileSync(path.join(s.dir, 'rep.txt'), 'utf8').includes('M3 FAIL'));
});

test('selftest: the canned payloads pass against the repo pre-tool.js', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-self-'));
  const r = spawnSync(process.execPath, [REPORT, '--selftest'], { encoding: 'utf8', cwd: dir });
  assert.strictEqual(r.status, 0, r.stdout + '\n' + r.stderr);
  assert.match(r.stdout, /^PASS L0 external launch denied/m);
  assert.strictEqual((r.stdout.match(/^PASS /gm) || []).length, SELFTEST.length, r.stdout);
});

// routing-full r1 F5: the SessionStart hook runs the self-test once per plugin version and never again at every start.
// Its fail marker goes down BEFORE the run and stays when the run fails or times out (also when the harness kills the
// hook), so a slow or broken machine retries at the next plugin version only; the hook bounds the child itself and
// exits quietly. A temp plugin root holds the real report module and a stub pre-tool.js.
const HOOK = path.join(__dirname, '..', '..', 'hooks', 'node', 'session-start-routing.js');
const HOOK_TIMEOUT_MS = 1000 * require(path.join(__dirname, '..', '..', 'hooks', 'hooks.json')).hooks.SessionStart
  .flatMap((m) => m.hooks).find((h) => h.command.endsWith('/session-start-routing.js"')).timeout;
// a stub pre-tool.js: it answers after `delay` ms; a failing one denies every call (the self-test's allow cases then fail)
const stub = (deny, delay) => `process.stdin.resume(); process.stdin.on('end', () => { require('node:fs').appendFileSync(process.env.RR_STUB_COUNT, 'x\\n'); setTimeout(() => { ${deny ? `console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'stub' } })); ` : ''}process.exit(0); }, ${delay}); });`;
function hookSandbox(pretool, version = '0.0.1') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-hook-'));
  const plugin = path.join(dir, 'plugin'), home = path.join(dir, 'home'), proj = path.join(dir, 'proj');
  for (const d of ['bin', path.join('hooks', 'node'), '.claude-plugin']) fs.mkdirSync(path.join(plugin, d), { recursive: true });
  fs.mkdirSync(proj);
  fs.copyFileSync(REPORT, path.join(plugin, 'bin', 'routing-report.js'));
  fs.writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'bajzi', version }));
  fs.writeFileSync(path.join(plugin, 'hooks', 'node', 'pre-tool.js'), pretool);
  const count = path.join(dir, 'calls');
  const markers = path.join(home, '.claude', 'bajzi');
  const marker = (name) => { try { return fs.readFileSync(path.join(markers, `selftest-${version}.${name}`), 'utf8'); } catch { return null; } };
  const calls = () => { try { return fs.readFileSync(count, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
  const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home, BAJZI_HOME: home, CLAUDE_PLUGIN_ROOT: plugin, RR_STUB_COUNT: count });
  return { plugin, markers, marker, calls, env, proj };
}
// the hook as the harness runs it (own HOME, the temp project as cwd); `ms` = how long it ran
const hook = (s) => { const t = Date.now(); return Object.assign(spawnSync(process.execPath, [HOOK], { encoding: 'utf8', cwd: s.proj, env: s.env, timeout: 60000 }), { ms: Date.now() - t }); };

test('F5 hook: a slow self-test leaves no pass marker, writes the fail marker and exits quietly inside the hooks timeout; the next start skips it', () => {
  // the stub answers after 6 s: past the hook's own budget, so the hook kills the self-test itself
  const s = hookSandbox(stub(false, 6000));
  const r = hook(s);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);            // it exits by itself: never killed by the harness
  assert.strictEqual(r.stderr, '');
  assert.match(r.stdout, /^routing selftest TIMED OUT for plugin v0\.0\.1: run worker --routing-selftest; it runs again at the next plugin version only\n$/);
  assert.ok(r.ms < HOOK_TIMEOUT_MS, `the hook ran ${r.ms} ms, the hooks timeout is ${HOOK_TIMEOUT_MS} ms`);
  assert.strictEqual(s.marker('ok'), null, 'no pass marker');
  assert.strictEqual(s.marker('fail'), 'TIMED OUT');
  // the next start runs nothing and prints nothing
  const again = hook(s);
  assert.strictEqual(again.status, 0, again.stderr);
  assert.strictEqual(again.stdout + again.stderr, '');
  assert.strictEqual(s.calls(), 1);
});

test('F5 hook: a failing self-test writes the fail marker with the first FAIL line, the next start is silent, a new plugin version runs it again', () => {
  const s = hookSandbox(stub(true, 0));
  const r = hook(s);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(r.stderr, '');
  assert.match(r.stdout, /^routing selftest FAILED for plugin v0\.0\.1: run worker --routing-selftest \(FAIL L1 web-fetch on haiku allowed: was denied: .*\); it runs again at the next plugin version only\n$/);
  assert.strictEqual(s.marker('ok'), null, 'no pass marker');
  assert.strictEqual(s.marker('fail'), 'FAILED');
  assert.ok(s.calls() >= 8, `the stub answered ${s.calls()} calls`);
  assert.strictEqual(hook(s).stdout, '');
  // the marker is per plugin version: a new version runs the self-test again
  fs.writeFileSync(path.join(s.plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'bajzi', version: '0.0.2' }));
  const r2 = hook(s);
  assert.match(r2.stdout, /^routing selftest FAILED for plugin v0\.0\.2: /);
  assert.ok(s.calls() >= 16, `the stub answered ${s.calls()} calls`);
});

test('F5 hook: a start that never came back leaves its running marker; the next start reports it once and runs nothing; a young one stays silent', () => {
  const s = hookSandbox(stub(true, 0));
  const fail = path.join(s.markers, 'selftest-0.0.1.fail');
  fs.mkdirSync(s.markers, { recursive: true });
  fs.writeFileSync(fail, 'running');
  // younger than the hooks timeout: another session's start is still running the self-test
  assert.strictEqual(hook(s).stdout, '');
  assert.strictEqual(s.marker('fail'), 'running');
  assert.strictEqual(s.calls(), 0);
  // older: the harness killed that hook mid-run
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(fail, old, old);
  const r = hook(s);
  assert.match(r.stdout, /^routing selftest TIMED OUT for plugin v0\.0\.1 at an earlier session start: run worker --routing-selftest; it runs again at the next plugin version only\n$/);
  assert.strictEqual(s.marker('fail'), 'TIMED OUT');
  assert.strictEqual(s.calls(), 0, 'the self-test is not re-run');
  assert.strictEqual(hook(s).stdout, '');
});

test('F5 hook: a passing self-test writes the pass marker, leaves no fail marker and prints nothing; its budget stays under the hooks timeout', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-hook-ok-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const version = require(path.join(__dirname, '..', '..', '.claude-plugin', 'plugin.json')).version;
  const s = { proj: dir, env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, BAJZI_HOME: home, CLAUDE_PLUGIN_ROOT: path.join(__dirname, '..', '..') }) };
  const r = hook(s);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(r.stdout + r.stderr, '');
  assert.deepStrictEqual(fs.readdirSync(path.join(home, '.claude', 'bajzi')).sort(), [`selftest-${version}.ok`]);
  const budget = Number((fs.readFileSync(HOOK, 'utf8').match(/^const BUDGET_MS = (\d+);/m) || [])[1]);
  assert.ok(budget > 0 && budget + 1000 <= HOOK_TIMEOUT_MS, `BUDGET_MS ${budget} + its stale window must stay under the hooks timeout ${HOOK_TIMEOUT_MS}`);
});

test('cc-router: worker --routing-report and --routing-selftest run the script and pass the exit code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-ccr-'));
  const env = Object.assign({}, process.env, {
    CC_ROUTER_ENTRY: 'worker', CC_WORKER_MODE_FILE: path.join(dir, 'worker-mode'),
    CC_ROUTER_CONFIG: path.join(dir, 'cc-router.json'), CC_ROUTER_LOG: path.join(dir, 'cc-router.log'),
    BAJZI_HOME: dir, ZAI_API_KEY: 'test-key', CC_GLM_PEAK_OK: '1',
  });
  for (const k of ['CC_WORKER_MODE', 'CLAUDECODE', 'BAJZI_SESSION_LEVEL']) delete env[k];
  const r1 = spawnSync(process.execPath, [ROUTER, '--routing-report'], { encoding: 'utf8', cwd: dir, env });
  assert.strictEqual(r1.status, 0, r1.stderr);
  const r2 = spawnSync(process.execPath, [ROUTER, '--routing-report', '--bogus'], { encoding: 'utf8', cwd: dir, env });
  assert.strictEqual(r2.status, 64);   // the script's own usage exit passes through
  const r3 = spawnSync(process.execPath, [ROUTER, '--routing-selftest'], { encoding: 'utf8', cwd: dir, env });
  assert.strictEqual(r3.status, 0, r3.stdout + r3.stderr);
});

test('M7 accepts a GLM launch made while GPT was off, not a day with no launch', () => {
  const s = sandbox();
  write(s, hb(9, 'quality', 'open'));
  const dir = path.join(s.home, '.claude/bajzi');
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'use'), 'glm');
  const metric = () => run(s).lines.find(l => l.startsWith('M7 '));
  assert.match(metric(), /^M7 FAIL/);
  const r = spawnSync(process.execPath, [ROUTER, '-p', 'run'], {cwd:s.proj, encoding:'utf8', env:{
    HOME:s.home, USERPROFILE:s.home, PATH:process.env.PATH, CC_ROUTER_ENTRY:'glm', CC_GLM_PEAK_OK:'1', CC_WORKER_MODE:'quality',
    CC_CLAUDE_BIN:process.execPath, CC_CLAUDE_PREFIX_ARGS:JSON.stringify(['-e','process.exit(0)','--']), ZAI_API_KEY:'test',
  }});
  assert.strictEqual(r.status, 0, r.stderr);
  const log = path.join(s.home, '.claude/cc-router.log');
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace(/^\S+/gm, T(9)));
  fs.unlinkSync(path.join(dir, 'use'));   // historical evidence must survive re-enabling GPT
  assert.match(metric(), /^M7 OK/);
});

test('M7b counts three real owner refusals, never as M7 launches', () => {
  const s = sandbox();
  const dir = path.join(s.home, '.claude/bajzi');
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir,'use'), 'glm');
  write(s, hb(9, 'quality', 'open'));
  for (let i=0; i<3; i++) {
    const r = spawnSync(process.execPath, [ROUTER, '-p', 'run'], {cwd:s.proj, env:{HOME:s.home, USERPROFILE:s.home,
      PATH:process.env.PATH, CC_ROUTER_ENTRY:'gpt', CC_CLAUDE_BIN:process.execPath}});
    assert.strictEqual(r.status, 77);
  }
  const log = path.join(s.home, '.claude/cc-router.log');
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace(/^\S+/gm, T(9)));
  const lines = run(s).lines;
  assert.ok(lines.some(l => /^M7b WARN .*exits75\/76\/77=3/.test(l)), lines.join('\n'));
  assert.ok(lines.some(l => /^M7 FAIL/.test(l)));
});
