'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const REPORT = path.join(__dirname, '..', 'routing-report.js');
const ROUTER = path.join(__dirname, '..', 'cc-router.js');
const FIXTURE = path.join(__dirname, 'fixtures', 'routing-violations.sample.log');
const NOW = new Date('2026-12-11T12:00:00Z');
const { report, parseLines } = require(REPORT);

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
const run = s => report({ since: '24h', projects: [s.proj], home: s.home, now: NOW });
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
  assert.strictEqual(evs[8].kv['reviewer-model'], 'kimi-k3');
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
    `${T(9)} entry=glm provider=glm asked=sonnet model=glm-5.4 headless\n`);   // M7 wants a launch on an L1/L3 day
  assert.strictEqual(run(ok).worst, 0);
});

test('M3: a cause=error line fails, none passes', () => {
  const bad = sandbox();
  write(bad, ev(9, 'error', '', 'msg=boom') + '\n');
  const rep = run(bad);
  assert.ok(rep.lines.some(l => l.startsWith('M3 FAIL')));
  const ok = sandbox();
  write(ok, hb(9, 'light', 'open') + '\n', `${T(9)} entry=glm provider=glm asked=sonnet model=glm-5.4 headless\n`);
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
  write(none, [1, 2, 3, 4].map(i => hb(9, 'light', 'open', 'anthropic', `s${i}`)).join('\n') + '\n');
  const rn = run(none);
  assert.ok(rn.lines.some(l => l.startsWith('M6 FAIL')), rn.lines.join('\n'));
  const loud = sandbox();
  write(loud, [hb(9, 'light', 'open')].concat(Array.from({ length: 25 }, () => ev(9, 'warn', 'r3-bulk', 'line=a\tword=cat'))).join('\n') + '\n',
    `${T(9)} entry=glm provider=glm asked=sonnet model=glm-5.4 headless\n`);   // keep M7 out of the verdict
  const rl = run(loud);
  assert.ok(rl.lines.some(l => l.startsWith('M6 WARN')), rl.lines.join('\n'));
  assert.ok(rl.lines.some(l => l.includes('top: cat=25')));
  assert.strictEqual(rl.worst, 1);
  const ok = sandbox();
  write(ok, [hb(9, 'light', 'open'), ev(9, 'warn', 'r3-bulk', 'line=a\tword=cat')].join('\n') + '\n',
    `${T(9)} entry=glm provider=glm asked=sonnet model=glm-5.4 headless\n`);
  assert.strictEqual(run(ok).worst, 0);
});

test('M7: an L1/L3 day without a glm/gpt launch fails; with one it passes; an L0-only day is ignored', () => {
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
  const r = cli([], s);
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
  const r = cli(['--all-projects', '--out', path.join(s.dir, 'rep.txt')], s);
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);   // proj2's error line is found
  assert.ok(r.stdout.includes('over 2 project(s)'), r.stdout);
  assert.ok(fs.readFileSync(path.join(s.dir, 'rep.txt'), 'utf8').includes('M3 FAIL'));
});

test('selftest: the canned payloads pass against the repo pre-tool.js', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-self-'));
  const r = spawnSync(process.execPath, [REPORT, '--selftest'], { encoding: 'utf8', cwd: dir });
  assert.strictEqual(r.status, 0, r.stdout + '\n' + r.stderr);
  assert.strictEqual((r.stdout.match(/^PASS /gm) || []).length, 8, r.stdout);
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
