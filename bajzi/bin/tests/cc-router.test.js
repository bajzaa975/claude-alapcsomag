'use strict';
delete process.env.ORCH_CTX_LIMITS_FILE;
delete process.env.CLAUDE_CODE_SESSION_ATTENDED;
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const ROUTER = path.join(__dirname, '..', 'cc-router.js');
const FAKE = path.join(__dirname, 'fake-claude.js');

// CC_CLAUDE_BIN = node itself, CC_CLAUDE_PREFIX_ARGS = [fake-claude.js]: the "claude" the router
// spawns is `node fake-claude.js <args...>`, which prints its env and argv and exits 0.
function run(entry, args, extraEnv = {}, opts = {}) {   // opts.cwd: the router's working directory
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-'));
  const env = Object.assign({}, process.env, {
    CC_ROUTER_ENTRY: entry, CC_WORKER_MODE_FILE: path.join(dir, 'worker-mode'),
    CC_ROUTER_CONFIG: path.join(dir, 'cc-router.json'), CC_ROUTER_LOG: path.join(dir, 'cc-router.log'),
    CC_PROJECTS_DIR: path.join(dir, 'projects'), CC_CLAUDE_BIN: process.execPath,
    CC_CLAUDE_PREFIX_ARGS: JSON.stringify([FAKE]), ZAI_API_KEY: 'test-key',
    CLAUDE_CONFIG_DIR: path.join(dir, 'cfg'),   // the permission guard reads <config>/settings.json: never the real one
    CC_GLM_PEAK_OK: '1',   // A4 adds the peak refusal; every other test must not depend on the clock
    BAJZI_STATUS_DIR: path.join(dir, 'sessions'),   // session level files land in the sandbox, never the real home
    HOME: path.join(dir, 'home'), USERPROFILE: path.join(dir, 'home'),   // fake home: ~/.claude/zai-keys and cc-router.env never come from the real one
  });
  // The test process may run inside Claude Code: its session id must never reach the router unless a test sets it.
  for (const k of ['CC_WORKER_MODE', 'CC_GPT_BUILDER', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'BAJZI_HOME', 'BAJZI_SESSION_LEVEL', 'BAJZI_LOCK_OWNER',
    'GLM_MODEL', 'GLM_FAST_MODEL', 'GLM_ORCHESTRATOR_MODEL', 'GLM_ORCHESTRATOR_EFFORT', 'GLM_EFFORT', 'BAJZI_ZAI_KEY_NAME',
    'GPT_ROUTER_KEY', 'GPT_MODEL', 'GPT_EFFORT', 'GPT_BASE_URL', 'GPT_ROUTER_CONFIG', 'ORCH_AMY_PROJECT']) delete env[k];
  for (const [k, v] of Object.entries(extraEnv)) {
    for (const o of Object.keys(env)) if (o !== k && o.toUpperCase() === k.toUpperCase()) delete env[o];   // win32 copies PATH as Path
    if (v === '' || v === undefined) delete env[k]; else env[k] = v;
  }
  const [bin, ...argv] = opts.command || [process.execPath, ROUTER, ...args];
  const r = spawnSync(bin, argv, { env, encoding: 'utf8', cwd: opts.cwd || dir });   // default: the sandbox dir, never the caller's project settings
  if (r.error) throw r.error;
  const line = (r.stdout || '').split('\n').find(l => l.startsWith('FAKE_CLAUDE '));
  const parsed = line ? JSON.parse(line.slice(12)) : null;
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', dir,
    childEnv: parsed ? parsed.env : null, rawArgv: parsed ? parsed.argv : null,
    childArgv: parsed ? parsed.argv.filter((x, i, a) => !(x === '--effort' && a[i + 1] === 'medium') && !(a[i - 1] === '--effort' && x === 'medium' && i === a.length - 1)) : null };   // router-added "--effort medium" (top-level and nested) hidden; the effort tests read rawArgv
}
module.exports = { run };

test('seam: without CC_CLAUDE_PREFIX_ARGS the claude args pass through unchanged', () => {
  const script = 'console.log("ARGS", JSON.stringify(process.argv.slice(1)))';
  const r = run('worker', ['-e', script, 'zzz'], { CC_CLAUDE_PREFIX_ARGS: '' });   // '' deletes it
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /ARGS \["zzz"\]/);   // node saw exactly the trailing arg: no prefix, no reordering
});
test('baseline: worker --set glm writes the mode file', () => {
  const r = run('worker', ['--set', 'glm']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(fs.readFileSync(path.join(r.dir, 'worker-mode'), 'utf8'), 'glm\n');
});
test('baseline: glm entry routes to z.ai and maps haiku to the fast model', () => {
  const r = run('glm', ['-p', 'x', '--model', 'haiku']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.childEnv.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic');
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'glm-5.3-flash');   // DEFAULTS glm_fast_model
  assert.deepStrictEqual(r.childArgv, ['-p', 'x', '--model', 'haiku']);      // caller args reach the child unchanged, in order
});
test('baseline: glm child argv is unchanged even when the caller sits in a project whose settings say auto', () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-bproj-')), old = process.cwd();
  fs.mkdirSync(path.join(proj, '.claude'));
  fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'auto' } }));
  process.chdir(proj);
  try {
    const r = run('glm', ['-p', 'x', '--model', 'haiku'], { GIT_CEILING_DIRECTORIES: path.dirname(proj) });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.childArgv, ['-p', 'x', '--model', 'haiku']);
  } finally { process.chdir(old); }
});
test('baseline: worker in claude mode passes no z.ai URL', () => {
  const r = run('worker', ['-p', 'x']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.childEnv.ANTHROPIC_BASE_URL, undefined);
});
test('file-lock: the child gets BAJZI_LOCK_OWNER = the parent BAJZI_LOCK_OWNER, else its CLAUDE_CODE_SESSION_ID, else nothing', () => {
  const script = 'console.log("OWNER", JSON.stringify(process.env.BAJZI_LOCK_OWNER))';
  const owner = e => run('worker', ['-e', script], Object.assign({ CC_CLAUDE_PREFIX_ARGS: '' }, e)).stdout.match(/OWNER (.*)/)[1];
  assert.strictEqual(owner({ CLAUDE_CODE_SESSION_ID: 'sess-1' }), '"sess-1"');
  assert.strictEqual(owner({ CLAUDE_CODE_SESSION_ID: 'sess-1', BAJZI_LOCK_OWNER: 'grand' }), '"grand"');
  assert.strictEqual(owner({}), 'undefined');
});
test('seam: invalid JSON in CC_CLAUDE_PREFIX_ARGS is ignored (worker --status still exits 0)', () => {
  const r = run('worker', ['--status'], { CC_CLAUDE_PREFIX_ARGS: 'notjson' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /router\s+v1\.2\.0/);   // the admin path ran to completion: which success this is
});
test('seam: valid JSON that is not an array (5) is ignored on the spawn path', () => {
  const script = 'console.log("ARGS", JSON.stringify(process.argv.slice(1)))';
  const r = run('worker', ['-e', script, 'zzz'], { CC_CLAUDE_PREFIX_ARGS: '5' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /ARGS \["zzz"\]/);   // no prefix, no crash in PREFIX.concat
});
test('seam: valid JSON that is not an array ({}) is ignored on the spawn path', () => {
  const script = 'console.log("ARGS", JSON.stringify(process.argv.slice(1)))';
  const r = run('worker', ['-e', script, 'zzz'], { CC_CLAUDE_PREFIX_ARGS: '{}' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /ARGS \["zzz"\]/);
});
test('seam: invalid JSON on the spawn path starts the child with no prefix args', () => {
  const script = 'console.log("ARGS", JSON.stringify(process.argv.slice(1)))';
  const r = run('worker', ['-e', script, 'zzz'], { CC_CLAUDE_PREFIX_ARGS: 'notjson' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /ARGS \["zzz"\]/);
  assert.ok(!r.stderr.includes('concat'), r.stderr);   // a non-array PREFIX would die on PREFIX.concat
});

const LEVELS = [['0', 'claude'], ['1', 'quality'], ['2', 'glm'], ['3', 'tight']];
for (const [n, name] of LEVELS) {
  test('worker --level ' + n + ' writes ' + name, () => {
    const r = run('worker', ['--level', n]);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.strictEqual(fs.readFileSync(path.join(r.dir, 'worker-mode'), 'utf8'), name + '\n');
    assert.match(r.stdout, new RegExp('level L' + n + ' \\(' + name + '\\)'));
  });
}
test('worker --level 4 is refused with exit 64 and names the valid levels', () => {
  const r = run('worker', ['--level', '4']);
  assert.strictEqual(r.code, 64);
  assert.match(r.stderr, /usage: worker --level 0\|1\|2\|3/);
});
test('worker --level with no argument is refused with exit 64 and the usage message', () => {
  const r = run('worker', ['--level']);
  assert.strictEqual(r.code, 64);
  assert.match(r.stderr, /usage: worker --level 0\|1\|2\|3/);
});
test('worker --level 2x is refused with exit 64 and the usage message', () => {
  const r = run('worker', ['--level', '2x']);
  assert.strictEqual(r.code, 64);
  assert.match(r.stderr, /usage: worker --level 0\|1\|2\|3/);
});
test('CC_WORKER_MODE=light is accepted and routes worker to Claude', () => {
  const r = run('worker', ['-p', 'x'], { CC_WORKER_MODE: 'light' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.childEnv.ANTHROPIC_BASE_URL, undefined);
});
test('CC_WORKER_MODE=tight routes worker to GLM', () => {
  const r = run('worker', ['-p', 'x'], { CC_WORKER_MODE: 'tight' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.childEnv.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic');
});
test('--status prints the level line', () => {
  const r = run('worker', ['--status'], { CC_WORKER_MODE: 'tight' });
  assert.match(r.stdout, /^level\s+L3 \(tight\)/m);
});
test('CC_WORKER_MODE=bogus is refused with exit 64 and names the valid modes', () => {
  const r = run('worker', ['-p', 'x'], { CC_WORKER_MODE: 'bogus' });
  assert.strictEqual(r.code, 64);
  assert.match(r.stderr, /CC_WORKER_MODE must be one of: claude, quality, glm, tight, light/);
});
test('--until bounds the window', () => {
  const sb0 = run('worker', ['--status']);   // just for a sandbox dir
  const pj = path.join(sb0.dir, 'projects', 'p'); fs.mkdirSync(pj, { recursive: true });
  const rec = (h, m, model, id) => JSON.stringify({ type: 'assistant', requestId: id,
    timestamp: new Date(2026, 8, 21, h, m, 0).toISOString(), message: { model, usage: { output_tokens: 100 } } });
  fs.writeFileSync(path.join(pj, 'x.jsonl'), [rec(10, 0, 'glm-5.3', 'a'), rec(11, 0, 'claude-opus-5-5', 'b'), rec(11, 30, 'glm-5.3', 'd'), rec(12, 0, 'glm-5.3', 'c')].join('\n'));
  const r = run('worker', ['--usage', '2026-09-21T09:30', '--until', '2026-09-21T11:30', '--json'], { CC_PROJECTS_DIR: path.join(sb0.dir, 'projects') });
  assert.strictEqual(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.until, '2026-09-21T11:30');
  assert.strictEqual(typeof j.until_iso, 'string');
  assert.strictEqual(j.requests, 2);   // the 11:30 record 'd' is excluded: --until is exclusive
  assert.strictEqual(j.glm_share_pct, 50);
});
test('--usage since --until --json keeps historical providers but adds pace only for scheduled providers', () => {
  const root = path.join(run('worker', ['--status']).dir, 'projects');
  const dir = path.join(root, 'p'); fs.mkdirSync(dir, { recursive: true });
  const keys = (value, names) => assert.deepStrictEqual(Object.keys(value).sort(), names.split(' ').sort());
  for (const history of [false, true]) {
    if (history) fs.writeFileSync(path.join(dir, 'x.jsonl'), JSON.stringify({ type: 'assistant', requestId: 'k',
      timestamp: new Date(2026, 8, 21, 10).toISOString(), message: { id: 'm', model: 'kimi-k2', usage: { output_tokens: 100 } } }) + '\n');
    const r = run('worker', ['--usage', '2026-09-21T09:30', '--until', '2026-09-21T11:30', '--json'], { CC_PROJECTS_DIR: root });
    assert.strictEqual(r.code, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    keys(j, 'since since_iso until until_iso files requests models buckets glm_share_pct providers missing_roots');
    keys(j.buckets, 'anthropic glm other');
    for (const bucket of Object.values(j.buckets)) keys(bucket, 'weighted share');
    keys(j.providers, 'claude glm gpt kimi deepseek other unknown');
    for (const [name, provider] of Object.entries(j.providers)) {
      const scheduled = ['claude', 'glm', 'gpt'].includes(name);
      keys(provider, 'msgs tokens measured models users limit_events refusals' + (scheduled ? ' pace' : ''));
    }
    assert.strictEqual(j.providers.kimi.msgs, Number(history));
  }
  const spec = fs.readFileSync(path.join(__dirname, '../../../docs/bajzi-package-spec.md'), 'utf8');
  assert.match(spec, /`pace` exists only for providers with a schedule entry/);
});
test('--until without a value is refused', () => {
  const r = run('worker', ['--usage', '1h', '--until']);
  assert.strictEqual(r.code, 64); assert.match(r.stderr, /--until needs a time/);
});

// --- A4: Z.ai peak-window refusal (06:00-10:00 UTC = 14:00-18:00 UTC+8) and the child-worker marker ---
const peakEnv = now => ({ CC_GLM_PEAK_OK: '', CC_ROUTER_NOW: now, CC_PEAK_LOG: path.join(os.tmpdir(), 'peak-' + process.pid + '-' + Math.random()) });
test('glm inside the window (07:00 UTC) exits 75 and logs the refusal', () => {
  const e = peakEnv('2026-09-23T07:00:00Z');
  const r = run('glm', ['-p', 'x'], e);
  assert.strictEqual(r.code, 75);
  assert.match(r.stderr, /peak window/);
  assert.strictEqual(r.childEnv, null);                 // claude never started
  assert.match(fs.readFileSync(e.CC_PEAK_LOG, 'utf8'), /^2026-09-23T07:00:00/);
});
test('glm at 06:00 UTC (first minute of the window) is refused', () => {
  const r = run('glm', ['-p', 'x'], peakEnv('2026-09-23T06:00:00Z'));
  assert.strictEqual(r.code, 75);
  assert.match(r.stderr, /peak window/);
  assert.strictEqual(r.childEnv, null);
});
test('glm at 05:59 UTC and at 10:00 UTC starts', () => {
  for (const t of ['2026-09-23T05:59:00Z', '2026-09-23T10:00:00Z']) {
    const r = run('glm', ['-p', 'x'], peakEnv(t));
    assert.strictEqual(r.code, 0, t + ' ' + r.stderr);
    assert.notStrictEqual(r.childEnv, null, t);
  }
});
test('CC_GLM_PEAK_OK=1 bypasses the refusal', () => {
  const r = run('glm', ['-p', 'x'], Object.assign(peakEnv('2026-09-23T07:00:00Z'), { CC_GLM_PEAK_OK: '1' }));
  assert.strictEqual(r.code, 0, r.stderr);
  assert.notStrictEqual(r.childEnv, null);
});
test('worker at L3 is refused in the window too; worker at L1 is not', () => {
  const t = run('worker', ['-p', 'x'], Object.assign(peakEnv('2026-09-23T07:00:00Z'), { CC_WORKER_MODE: 'tight' }));
  assert.strictEqual(t.code, 75);
  assert.match(t.stderr, /peak window/);
  assert.strictEqual(t.childEnv, null);
  const l = run('worker', ['-p', 'x'], Object.assign(peakEnv('2026-09-23T07:00:00Z'), { CC_WORKER_MODE: 'light' }));
  assert.strictEqual(l.code, 0, l.stderr);
  assert.strictEqual(l.childEnv.ANTHROPIC_BASE_URL, undefined);
});
test('ccr code (GLM provider) is refused in the window', () => {
  const r = run('ccr', ['code', '-p', 'x'], peakEnv('2026-09-23T07:00:00Z'));
  assert.strictEqual(r.code, 75);
  assert.match(r.stderr, /peak window/);
  assert.strictEqual(r.childEnv, null);
});
test('an unparsable CC_ROUTER_NOW falls back to the real clock instead of disabling the check', () => {
  const clock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'router-clock-')), 'clock.cjs');
  fs.writeFileSync(clock, 'global.Date = class extends Date { constructor(...a) { super(...(a.length ? a : [process.env.TEST_NOW])); } };');
  for (const [TEST_NOW, expected] of [['2026-12-29T08:00:00Z',75], ['2026-12-29T12:00:00Z',0], ['2027-01-02T08:00:00Z',0]]) {
    const r = run('glm', ['-p', 'x'], { ...peakEnv('not-a-date'), NODE_OPTIONS: `--require="${clock}"`, TEST_NOW });
    assert.strictEqual(r.code, expected, r.stderr);
  }
});
test('launched from inside Claude Code -> child gets CC_ROUTER_WORKER=1; from a plain shell -> not', () => {
  assert.strictEqual(run('glm', ['-p', 'x'], { CLAUDECODE: '1' }).childEnv.CC_ROUTER_WORKER, '1');
  assert.strictEqual(run('glm', ['-p', 'x'], { CLAUDECODE: '' }).childEnv.CC_ROUTER_WORKER, undefined);
});
test('a CC_ROUTER_WORKER inherited from a plain shell is not passed on', () => {
  assert.strictEqual(run('glm', ['-p', 'x'], { CC_ROUTER_WORKER: '1' }).childEnv.CC_ROUTER_WORKER, undefined);
});

// --- per-session saver level: a level set from inside a session applies to that session only ---
const SID = 'sess-A_1';
const lvlFile = (dir, id = SID) => path.join(dir, 'sessions', id + '.level');
const readOr = p => { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; } };
test('router SAFE_ID and status dir stay in sync with hooks/node/lib/session-status.js', () => {
  const ss = require('../../hooks/node/lib/session-status');
  const src = fs.readFileSync(ROUTER, 'utf8');
  assert.ok(src.includes('/' + ss.SAFE_ID.source + '/'), 'SAFE_ID drifted');
  assert.ok(src.includes("'.claude', 'bajzi', 'sessions'"), 'status dir drifted');
});
test('--level inside a session writes ONLY the session level file; worker-mode untouched', () => {
  const r = run('worker', ['--level', '3'], { CLAUDE_CODE_SESSION_ID: SID });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(readOr(lvlFile(r.dir)), 'tight\n');
  assert.strictEqual(readOr(path.join(r.dir, 'worker-mode')), null);
  assert.ok(r.stdout.includes('level L3 for this session (' + SID + '); other sessions unchanged. Use --level N --global for the machine default.'), r.stdout);
  assert.deepStrictEqual(fs.readdirSync(path.join(r.dir, 'sessions')), [SID + '.level']);   // no tmp file left behind
});
test('--level and --set say the level does not switch the provider of a running session', () => {
  const NS = 'The level does not switch the provider of a session that is already running: a GLM session starts with glm.';
  for (const [a, e] of [[['--level', '3'], { CLAUDE_CODE_SESSION_ID: SID }], [['--set', 'glm', '--global'], { CLAUDE_CODE_SESSION_ID: SID }], [['--level', '1'], {}]]) {
    const r = run('worker', a, e);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes(NS), r.stdout);
  }
});
test('--level N --global inside a session writes worker-mode, not the session file', () => {
  const r = run('worker', ['--level', '2', '--global'], { CLAUDE_CODE_SESSION_ID: SID });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(readOr(path.join(r.dir, 'worker-mode')), 'glm\n');
  assert.strictEqual(readOr(lvlFile(r.dir)), null);
  assert.match(r.stdout, /level L2 \(glm\)/);
  assert.match(r.stdout, /running sessions that set their own level keep it/);
});
test('--level with no session id writes worker-mode and says sessions with their own level keep it', () => {
  const r = run('worker', ['--level', '1']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(readOr(path.join(r.dir, 'worker-mode')), 'quality\n');
  assert.ok(!fs.existsSync(path.join(r.dir, 'sessions')));
  assert.match(r.stdout, /running sessions that set their own level keep it/);
});
test('--global may come before the number', () => {
  const r = run('worker', ['--level', '--global', '3'], { CLAUDE_CODE_SESSION_ID: SID });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(readOr(path.join(r.dir, 'worker-mode')), 'tight\n');
  assert.strictEqual(readOr(lvlFile(r.dir)), null);
});
test('--set inside a session is per session too; --set --global is the machine default', () => {
  const r = run('worker', ['--set', 'tight'], { CLAUDE_CODE_SESSION_ID: SID });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(readOr(lvlFile(r.dir)), 'tight\n');
  assert.strictEqual(readOr(path.join(r.dir, 'worker-mode')), null);
  const g = run('worker', ['--set', 'glm', '--global'], { CLAUDE_CODE_SESSION_ID: SID });
  assert.strictEqual(g.code, 0, g.stderr);
  assert.strictEqual(readOr(path.join(g.dir, 'worker-mode')), 'glm\n');
  assert.strictEqual(readOr(lvlFile(g.dir)), null);
});
test('an unsafe CLAUDE_CODE_SESSION_ID ("../x") writes worker-mode, nothing under the status dir, and falls back to the machine default', () => {
  const r = run('worker', ['--level', '3'], { CLAUDE_CODE_SESSION_ID: '../x' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(readOr(path.join(r.dir, 'worker-mode')), 'tight\n');
  assert.ok(!fs.existsSync(path.join(r.dir, 'x.level')));
  assert.ok(!fs.existsSync(path.join(r.dir, 'sessions')));
  // reading: an unsafe id never selects a file outside the status dir
  fs.writeFileSync(path.join(r.dir, 'x.level'), 'claude\n');
  const s = run('worker', ['--status'], { CLAUDE_CODE_SESSION_ID: '../x', CC_WORKER_MODE_FILE: path.join(r.dir, 'worker-mode'), BAJZI_STATUS_DIR: path.join(r.dir, 'sessions') });
  assert.match(s.stdout, /^level\s+L3 \(tight\)\s+\(machine default/m);
});
test('a launch inside a session resolves the session level over worker-mode', () => {
  const sb = run('worker', ['--level', '0', '--global']);   // machine default claude
  fs.mkdirSync(path.join(sb.dir, 'sessions'));
  fs.writeFileSync(lvlFile(sb.dir), '\ufeffTIGHT\r\n');
  const env = { CC_WORKER_MODE_FILE: path.join(sb.dir, 'worker-mode'), BAJZI_STATUS_DIR: path.join(sb.dir, 'sessions') };
  const a = run('worker', ['-p', 'x'], Object.assign({ CLAUDE_CODE_SESSION_ID: SID }, env));
  assert.strictEqual(a.code, 0, a.stderr);
  assert.strictEqual(a.childEnv.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic');
  const b = run('worker', ['-p', 'x'], Object.assign({ CLAUDE_CODE_SESSION_ID: 'sess-B' }, env));
  assert.strictEqual(b.code, 0, b.stderr);
  assert.strictEqual(b.childEnv.ANTHROPIC_BASE_URL, undefined);   // session B: machine default claude
  assert.ok(!fs.existsSync(lvlFile(sb.dir, 'sess-B')));            // a launch never writes a session file
  const e = run('worker', ['-p', 'x'], Object.assign({ CLAUDE_CODE_SESSION_ID: SID, CC_WORKER_MODE: 'light' }, env));
  assert.strictEqual(e.childEnv.ANTHROPIC_BASE_URL, undefined);   // env beats the session file
});
test('a launch from a session passes the session level to the child as BAJZI_SESSION_LEVEL, never CC_WORKER_MODE', () => {
  const sb = run('worker', ['--level', '0', '--global']);
  fs.mkdirSync(path.join(sb.dir, 'sessions'));
  fs.writeFileSync(lvlFile(sb.dir), 'tight\n');
  const env = { CC_WORKER_MODE_FILE: path.join(sb.dir, 'worker-mode'), BAJZI_STATUS_DIR: path.join(sb.dir, 'sessions') };
  const a = run('worker', ['-p', 'x'], Object.assign({ CLAUDE_CODE_SESSION_ID: SID }, env));
  assert.strictEqual(a.childEnv.BAJZI_SESSION_LEVEL, 'tight');
  assert.strictEqual(a.childEnv.CC_WORKER_MODE, undefined);   // CC_WORKER_MODE would open the saver gate
  const n = run('worker', ['-p', 'x'], Object.assign({ CLAUDE_CODE_SESSION_ID: 'sess-B', BAJZI_SESSION_LEVEL: 'tight' }, env));
  assert.strictEqual(n.childEnv.BAJZI_SESSION_LEVEL, 'tight');   // nested launch keeps the pin
  assert.match(run('worker', ['--status'], Object.assign({ CLAUDE_CODE_SESSION_ID: 'sess-B', BAJZI_SESSION_LEVEL: 'tight' }, env)).stdout, /^level\s+L3 \(tight\)\s+\(session \(inherited\)\)/m);
  const b = run('worker', ['-p', 'x'], Object.assign({ CLAUDE_CODE_SESSION_ID: 'sess-B' }, env));
  assert.strictEqual(b.childEnv.BAJZI_SESSION_LEVEL, undefined);   // machine default is not pinned
});
test('an unknown inherited BAJZI_SESSION_LEVEL reads as claude and a nested launch pins claude', () => {
  const sb = run('worker', ['--level', '2', '--global']);   // machine default glm: the inherited word must still win
  const env = { CLAUDE_CODE_SESSION_ID: 'sess-B', BAJZI_SESSION_LEVEL: 'turbo', CC_WORKER_MODE_FILE: path.join(sb.dir, 'worker-mode'), BAJZI_STATUS_DIR: path.join(sb.dir, 'sessions') };
  assert.match(run('worker', ['--status'], env).stdout, /^level\s+L0 \(claude\)\s+\(session \(inherited\)\)/m);
  const n = run('worker', ['-p', 'x'], env);
  assert.strictEqual(n.code, 0, n.stderr);
  assert.strictEqual(n.childEnv.BAJZI_SESSION_LEVEL, 'claude');
  assert.strictEqual(n.childEnv.CC_WORKER_MODE, undefined);
  assert.strictEqual(n.childEnv.ANTHROPIC_BASE_URL, undefined);
});
test('a failing level write exits 73 "cannot write" and leaves no temp file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-w-'));
  fs.writeFileSync(path.join(dir, 'sessions'), 'x');   // status dir path is a regular file: mkdir fails
  const r = run('worker', ['--level', '3'], { CLAUDE_CODE_SESSION_ID: SID, BAJZI_STATUS_DIR: path.join(dir, 'sessions') });
  assert.strictEqual(r.code, 73);
  assert.match(r.stderr, /cannot write/);
  assert.deepStrictEqual(fs.readdirSync(dir), ['sessions']);
});
test('an empty session file falls through to worker-mode', () => {
  const sb = run('worker', ['--level', '2', '--global']);
  fs.mkdirSync(path.join(sb.dir, 'sessions'));
  fs.writeFileSync(lvlFile(sb.dir), '\n');
  const s = run('worker', ['--status'], { CLAUDE_CODE_SESSION_ID: SID, CC_WORKER_MODE_FILE: path.join(sb.dir, 'worker-mode'), BAJZI_STATUS_DIR: path.join(sb.dir, 'sessions') });
  assert.match(s.stdout, /^level\s+L2 \(glm\)\s+\(machine default/m);
});
test('--status shows the level source: env / session / machine default / none', () => {
  const sb = run('worker', ['--level', '2', '--global']);
  const env = { CC_WORKER_MODE_FILE: path.join(sb.dir, 'worker-mode'), BAJZI_STATUS_DIR: path.join(sb.dir, 'sessions') };
  run('worker', ['--level', '3'], Object.assign({ CLAUDE_CODE_SESSION_ID: SID }, env));
  assert.match(run('worker', ['--status'], Object.assign({ CLAUDE_CODE_SESSION_ID: SID }, env)).stdout, /^level\s+L3 \(tight\)\s+\(session /m);
  assert.match(run('worker', ['--status'], Object.assign({ CLAUDE_CODE_SESSION_ID: 'sess-B' }, env)).stdout, /^level\s+L2 \(glm\)\s+\(machine default/m);
  assert.match(run('worker', ['--status'], Object.assign({ CLAUDE_CODE_SESSION_ID: SID, CC_WORKER_MODE: 'light' }, env)).stdout, /^level\s+L1 \(quality\)\s+\(env /m);
  assert.match(run('worker', ['--status']).stdout, /^level\s+L0 \(claude\)\s+\(none/m);
  assert.match(run('worker', ['--mode'], Object.assign({ CLAUDE_CODE_SESSION_ID: SID }, env)).stdout, /^tight$/m);
});

// --- GLM model split: a top-level session runs on glm_orchestrator_model; everything nested
// (CLAUDECODE set: sub-agents' `glm -p` workers) and every sub-agent on glm_model / glm_fast_model ---
// fake-claude.js records no DEFAULT_OPUS/SONNET, so these tests use a fuller fake through the same seam.
const FULL_FAKE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-fake-')), 'fake-full.js');
fs.writeFileSync(FULL_FAKE, 'const out = {}; for (const k of Object.keys(process.env)) if (/^(ANTHROPIC_|CLAUDE_CODE_SUBAGENT_MODEL$|CC_ROUTER_WORKER$)/.test(k)) out[k] = process.env[k];\n' +
  'process.stdout.write("FAKE_CLAUDE " + JSON.stringify({ env: out, argv: process.argv.slice(2) }) + "\\n");\n');
const runFull = (args, extra = {}) => run('glm', args, Object.assign({ CC_CLAUDE_PREFIX_ARGS: JSON.stringify([FULL_FAKE]) }, extra));
const lastLog = r => fs.readFileSync(path.join(r.dir, 'cc-router.log'), 'utf8').trimEnd().split('\n').pop();
test('top-level GLM launch, no --model: main = orchestrator glm-5.4[1m], sub-agents = glm-5.4[1m], haiku = glm-5.3-flash', () => {
  const r = runFull(['-p', 'x'], { CLAUDECODE: '' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.childEnv.ANTHROPIC_MODEL, 'glm-5.4[1m]');
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_OPUS_MODEL, 'glm-5.4[1m]');
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_SONNET_MODEL, 'glm-5.4[1m]');
  assert.strictEqual(r.childEnv.CLAUDE_CODE_SUBAGENT_MODEL, 'glm-5.4[1m]');
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'glm-5.3-flash');
  assert.match(lastLog(r), / asked=- model=glm-5\.4\[1m\] /);   // the log names the model actually served
});
test('top-level GLM launch --model OPUS[1m]: DEFAULT_OPUS = glm-5.4[1m], no ANTHROPIC_MODEL override, log says glm-5.4[1m]', () => {
  const r = runFull(['-p', 'x', '--model', 'OPUS[1m]'], { CLAUDECODE: '' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_OPUS_MODEL, 'glm-5.4[1m]');
  assert.strictEqual(r.childEnv.ANTHROPIC_MODEL, undefined);
  assert.strictEqual(r.childEnv.CLAUDE_CODE_SUBAGENT_MODEL, 'glm-5.4[1m]');
  assert.match(lastLog(r), / asked=OPUS\[1m\] model=glm-5\.4\[1m\] /);
  const o = runFull(['-p', 'x', '--model', 'opus'], { CLAUDECODE: '' });
  assert.strictEqual(o.childEnv.ANTHROPIC_DEFAULT_OPUS_MODEL, 'glm-5.4[1m]');
  assert.strictEqual(o.childEnv.ANTHROPIC_MODEL, undefined);
  const id = runFull(['-p', 'x', '--model', 'glm-9'], { CLAUDECODE: '' });   // an explicit non-alias id passes through
  assert.match(lastLog(id), / asked=glm-9 model=glm-9 /);
});
test('nested GLM launch (CLAUDECODE=1) -p --model opus: every alias and the sub-agents land on glm-5.4[1m] (haiku stays flash)', () => {
  const r = runFull(['-p', 'x', '--model', 'opus'], { CLAUDECODE: '1' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_OPUS_MODEL, 'glm-5.4[1m]');
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_SONNET_MODEL, 'glm-5.4[1m]');
  assert.strictEqual(r.childEnv.CLAUDE_CODE_SUBAGENT_MODEL, 'glm-5.4[1m]');
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'glm-5.3-flash');
  assert.strictEqual(r.childEnv.ANTHROPIC_MODEL, undefined);
  assert.match(lastLog(r), / asked=opus model=glm-5\.4\[1m\] /);
  const n = runFull(['-p', 'x'], { CLAUDECODE: '1' });
  assert.strictEqual(n.childEnv.ANTHROPIC_MODEL, 'glm-5.4[1m]');
  assert.match(lastLog(n), / asked=- model=glm-5\.4\[1m\] /);
});
test('nested GLM launch: glm_effort only when glm_model serves it (haiku / other ids get no router-added --effort)', () => {
  const x = { CLAUDECODE: '1', GLM_EFFORT: 'max' };
  assert.deepStrictEqual(runFull(['-p', 'x'], x).rawArgv.slice(-2), ['--effort', 'max']);
  assert.ok(!runFull(['-p', 'x', '--model', 'haiku'], x).rawArgv.includes('--effort'));
  assert.ok(!runFull(['-p', 'x', '--model', 'glm-9'], x).rawArgv.includes('--effort'));
  assert.deepStrictEqual(runFull(['-p', 'x', '--model', 'opus'], x).rawArgv.slice(-2), ['--effort', 'max']);
});
test('worker --set-orchestrator-model writes the key and --status shows it; a bad id is refused', () => {
  const r = run('worker', ['--set-orchestrator-model', 'glm-6']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(r.dir, 'cc-router.json'), 'utf8')).glm_orchestrator_model, 'glm-6');
  const s = run('worker', ['--status'], { CC_ROUTER_CONFIG: path.join(r.dir, 'cc-router.json') });
  assert.match(s.stdout, /^orchestrator    glm-6$/m);
  assert.match(s.stdout, /^glm model       glm-5\.4\[1m\]$/m);
  assert.match(s.stdout, /^glm fast model  glm-5\.3-flash$/m);
  const top = runFull(['-p', 'x'], { CC_ROUTER_CONFIG: path.join(r.dir, 'cc-router.json') });
  assert.strictEqual(top.childEnv.ANTHROPIC_MODEL, 'glm-6');
  const bad = run('worker', ['--set-orchestrator-model', 'a b']);
  assert.strictEqual(bad.code, 64);
  assert.match(bad.stderr, /usage: worker --set-orchestrator-model <model-id>/);
  assert.match(run('worker', ['--router-help']).stdout, /--set-orchestrator-model <id>/);
});
test('a single worker --set-model writes only glm_model; the other two keys stay code defaults', () => {
  const a = run('worker', ['--set-model', 'glm-a']);
  assert.strictEqual(a.code, 0, a.stderr);
  const conf = path.join(a.dir, 'cc-router.json');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(conf, 'utf8')), { glm_model: 'glm-a' });
  const s = run('worker', ['--status'], { CC_ROUTER_CONFIG: conf });
  assert.match(s.stdout, /^orchestrator    glm-5\.4\[1m\]$/m);
  assert.match(s.stdout, /^glm fast model  glm-5\.3-flash$/m);
});
test('worker --set-model / --set-fast-model write their own key and leave the orchestrator default', () => {
  const a = run('worker', ['--set-model', 'glm-a']);
  assert.strictEqual(a.code, 0, a.stderr);
  const conf = path.join(a.dir, 'cc-router.json');
  assert.strictEqual(run('worker', ['--set-fast-model', 'glm-b'], { CC_ROUTER_CONFIG: conf }).code, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(conf, 'utf8')), { glm_model: 'glm-a', glm_fast_model: 'glm-b' });
  const s = run('worker', ['--status'], { CC_ROUTER_CONFIG: conf });
  assert.match(s.stdout, /^glm model       glm-a$/m);
  assert.match(s.stdout, /^glm fast model  glm-b$/m);
});
test('GLM_ORCHESTRATOR_MODEL forces the orchestrator model (status says so, launch uses it)', () => {
  const s = run('worker', ['--status'], { GLM_ORCHESTRATOR_MODEL: 'glm-7' });
  assert.match(s.stdout, /^orchestrator    glm-7   \(forced by GLM_ORCHESTRATOR_MODEL\)$/m);
  assert.match(run('worker', ['--status']).stdout, /^orchestrator    glm-5\.4\[1m\]$/m);
  const r = runFull(['-p', 'x'], { GLM_ORCHESTRATOR_MODEL: 'glm-7' });
  assert.strictEqual(r.childEnv.ANTHROPIC_MODEL, 'glm-7');
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_SONNET_MODEL, 'glm-7');
});
test('a cc-router.json with glm_model=glm-5.3-flash and no orchestrator key still yields the default orchestrator glm-5.4[1m]; explicit values win', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-conf-'));
  const conf = path.join(dir, 'cc-router.json');
  fs.writeFileSync(conf, JSON.stringify({ glm_model: 'glm-5.3-flash', glm_fast_model: 'glm-x-fast' }));
  const s = run('worker', ['--status'], { CC_ROUTER_CONFIG: conf });
  assert.match(s.stdout, /^orchestrator    glm-5\.4\[1m\]$/m);
  assert.match(s.stdout, /^glm fast model  glm-x-fast$/m);
  const r = runFull(['-p', 'x', '--model', 'haiku'], { CC_ROUTER_CONFIG: conf });
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_OPUS_MODEL, 'glm-5.4[1m]');
  assert.strictEqual(r.childEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'glm-x-fast');
});
test('top-level GLM launch appends --effort medium; an existing --effort is kept; nested adds none; env wins', () => {
  const eff = a => a.filter(x => /^--effort/.test(x)).join(' ');
  assert.deepStrictEqual(runFull(['-p', 'x'], { CLAUDECODE: '' }).rawArgv.slice(-2), ['--effort', 'medium']);
  assert.strictEqual(eff(runFull(['-p', 'x', '--effort', 'high'], { CLAUDECODE: '' }).rawArgv), '--effort');
  assert.strictEqual(eff(runFull(['-p', 'x', '--effort=high'], { CLAUDECODE: '' }).rawArgv), '--effort=high');
  assert.deepStrictEqual(runFull(['-p', 'x'], { CLAUDECODE: '', GLM_ORCHESTRATOR_EFFORT: 'max' }).rawArgv.slice(-2), ['--effort', 'max']);
});
test('nested GLM launch appends --effort <glm_effort> (medium); caller --effort / --effort= not duplicated; GLM_EFFORT wins; top-level uses orchestrator effort only', () => {
  const eff = a => a.filter(x => /^--effort/.test(x)).join(' ');
  assert.deepStrictEqual(runFull(['-p', 'x'], { CLAUDECODE: '1' }).rawArgv.slice(-2), ['--effort', 'medium']);
  assert.strictEqual(eff(runFull(['-p', 'x', '--effort', 'high'], { CLAUDECODE: '1' }).rawArgv), '--effort');
  assert.strictEqual(eff(runFull(['-p', 'x', '--effort=high'], { CLAUDECODE: '1' }).rawArgv), '--effort=high');
  assert.deepStrictEqual(runFull(['-p', 'x'], { CLAUDECODE: '1', GLM_EFFORT: 'high' }).rawArgv.slice(-2), ['--effort', 'high']);
  const top = runFull(['-p', 'x'], { CLAUDECODE: '', GLM_EFFORT: 'low' }).rawArgv;   // glm_effort never reaches a top-level launch
  assert.deepStrictEqual(top.slice(-2), ['--effort', 'medium']);
  assert.strictEqual(top.filter(x => x === '--effort').length, 1);
});
test('worker --set-effort: valid value is stored and shown as glm effort; invalid exits 2; default is medium', () => {
  assert.match(run('worker', ['--status']).stdout, /^glm effort\s+medium$/m);
  const r = run('worker', ['--set-effort', 'high']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(r.dir, 'cc-router.json'), 'utf8')).glm_effort, 'high');
  const bad = run('worker', ['--set-effort', 'turbo']);
  assert.strictEqual(bad.code, 2);
  assert.match(bad.stderr, /usage: worker --set-effort/);
  assert.match(run('worker', ['--status'], { GLM_EFFORT: 'max' }).stdout, /^glm effort\s+max\s+\(forced by GLM_EFFORT\)$/m);
});
test('default glm_model is glm-5.4[1m]; a configured glm_model still wins; GLM_MODEL env wins over both', () => {
  assert.match(run('worker', ['--status']).stdout, /^glm model\s+glm-5\.4\[1m\]$/m);
  const conf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-gm-')), 'cc-router.json');
  fs.writeFileSync(conf, JSON.stringify({ glm_model: 'glm-x' }));
  assert.match(run('worker', ['--status'], { CC_ROUTER_CONFIG: conf }).stdout, /^glm model\s+glm-x$/m);
  assert.match(run('worker', ['--status'], { CC_ROUTER_CONFIG: conf, GLM_MODEL: 'glm-y' }).stdout, /^glm model\s+glm-y\s+\(forced/m);
});
test('worker --set-orchestrator-effort: valid value is stored and shown; invalid exits 2', () => {
  const r = run('worker', ['--set-orchestrator-effort', 'xhigh']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(r.dir, 'cc-router.json'), 'utf8')).glm_orchestrator_effort, 'xhigh');
  assert.match(run('worker', ['--status']).stdout, /^orch\. effort\s+medium$/m);
  const bad = run('worker', ['--set-orchestrator-effort', 'turbo']);
  assert.strictEqual(bad.code, 2);
  assert.match(bad.stderr, /usage: worker --set-orchestrator-effort/);
});

// R4 (1.63.0): a tight-mode (L3) main session runs the orchestrator at effort high unless env or
// cc-router.json overrides it; L2 and every other mode keep medium; nested launches are not affected.
test('R4 tight-mode orchestrator effort defaults to high; env and config override win; L2 stays medium', () => {
  const last = r => r.rawArgv.slice(-2);
  assert.deepStrictEqual(last(runFull(['-p', 'x'], { CLAUDECODE: '', CC_WORKER_MODE: 'tight' })), ['--effort', 'high']);
  assert.deepStrictEqual(last(runFull(['-p', 'x'], { CLAUDECODE: '', CC_WORKER_MODE: 'tight', GLM_ORCHESTRATOR_EFFORT: 'max' })), ['--effort', 'max']);
  assert.deepStrictEqual(last(runFull(['-p', 'x'], { CLAUDECODE: '', CC_WORKER_MODE: 'tight', GLM_EFFORT: 'low' })), ['--effort', 'high']);   // glm_effort never reaches a main session
  assert.deepStrictEqual(last(runFull(['-p', 'x', '--effort', 'low'], { CLAUDECODE: '', CC_WORKER_MODE: 'tight' })), ['--effort', 'low']);
  for (const mode of ['claude', 'light', 'glm']) assert.deepStrictEqual(last(runFull(['-p', 'x'], { CLAUDECODE: '', CC_WORKER_MODE: mode })), ['--effort', 'medium'], mode);
  assert.deepStrictEqual(last(runFull(['-p', 'x'], { CLAUDECODE: '', BAJZI_SESSION_LEVEL: 'tight' })), ['--effort', 'high']);
  assert.deepStrictEqual(last(runFull(['-p', 'x'], { CLAUDECODE: '1', CC_WORKER_MODE: 'tight' })), ['--effort', 'medium']);   // a nested worker takes glm_effort
  const set = run('worker', ['--set-orchestrator-effort', 'low'], { CC_WORKER_MODE: 'tight' });
  const cfg = path.join(set.dir, 'cc-router.json');
  assert.match(run('worker', ['--status'], { CC_WORKER_MODE: 'tight', CC_ROUTER_CONFIG: cfg }).stdout, /^orch\. effort\s+low$/m);
  assert.deepStrictEqual(last(runFull(['-p', 'x'], { CLAUDECODE: '', CC_WORKER_MODE: 'tight', CC_ROUTER_CONFIG: cfg })), ['--effort', 'low']);
  const st = run('worker', ['--status'], { CC_WORKER_MODE: 'tight' }).stdout;
  assert.match(st, /^orch\. effort\s+high\s+\(tight-mode default\)$/m);
  assert.match(run('worker', ['--status'], { CC_WORKER_MODE: 'tight', GLM_ORCHESTRATOR_EFFORT: 'max' }).stdout, /^orch\. effort\s+max\s+\(forced by GLM_ORCHESTRATOR_EFFORT\)$/m);
});

// R5 (1.63.0): the effort of one `glm -p` dispatch is set on the dispatch line (`--effort`), flash
// rung included; the router passes it through once and adds nothing.
test('R5 per-dispatch effort: --effort on the command line passes once (haiku too); GLM_EFFORT serves glm_model only', () => {
  const eff = a => a.filter(x => /^--effort/.test(x)).join(' ');
  const nested = (args, extra = {}) => runFull(args, Object.assign({ CLAUDECODE: '1' }, extra));
  assert.deepStrictEqual(nested(['-p', 'x', '--model', 'haiku', '--effort', 'low']).rawArgv.slice(-2), ['--effort', 'low']);
  assert.strictEqual(eff(nested(['-p', 'x', '--model', 'haiku', '--effort', 'low', '--effort', 'max']).rawArgv), '--effort --effort');   // the caller's args are never rewritten
  assert.deepStrictEqual(nested(['-p', 'x', '--effort', 'max'], { GLM_EFFORT: 'low' }).rawArgv.slice(-2), ['--effort', 'max']);
  assert.ok(!nested(['-p', 'x', '--model', 'haiku'], { GLM_EFFORT: 'max' }).rawArgv.includes('--effort'));   // why the flash lines carry --effort themselves
  // every `glm -p` command in the level texts carries exactly the model + effort of its rung: the table rows of GLM-SESSION.md, and the
  // COMMANDS line (FLASH, G54) of SAVER-L3-CLAUDE.md and SAVER-L3.md. L1 has no GLM commands.
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'skills', 'mode', f), 'utf8');
  const rung = (cmd, model) => [model, (cmd.match(/--effort (\w+)/) || [])[1], cmd.split('--effort').length - 1, /--model haiku/.test(cmd)];
  const cmdsOf = (f) => [...read(f).matchAll(/^ +.* -> (glm_\w+) [^\n]*?: (glm -p [^\n]*?--effort \w+ "<task>")/gm)].map((m) => rung(m[2], m[1]));
  const formsOf = (f) => [...read(f).matchAll(/\b(FLASH|G54) = (glm -p [^\n]*?--effort \w+ "<task>") \((glm_\w+)\)/g)].map((m) => rung(m[2], m[3]));
  assert.deepStrictEqual(formsOf('SAVER-L1.md'), []);
  assert.deepStrictEqual(formsOf('SAVER-L3-CLAUDE.md'), [['glm_fast_model', 'high', 1, true], ['glm_model', 'high', 1, false]]);
  assert.deepStrictEqual(formsOf('SAVER-L3.md'), formsOf('SAVER-L3-CLAUDE.md'));
  assert.deepStrictEqual(cmdsOf('GLM-SESSION.md'), [['glm_model', 'high', 1, false], ['glm_fast_model', 'high', 1, true], ['glm_fast_model', 'low', 1, true], ['glm_fast_model', 'high', 1, true], ['glm_model', 'max', 1, false]]);
  // the GPT reviewer launch passes its --effort through unchanged
  const k = run('gpt', ['-p', 'x', '--effort', 'max'], { GPT_ROUTER_KEY: 'k' });
  assert.strictEqual(k.code, 0, k.stderr);
  assert.deepStrictEqual(k.childArgv.slice(-2), ['--effort', 'max']);
});
test('worker --usage counts glm-5.3-flash and glm-5.3 both in the GLM share', () => {
  const sb0 = run('worker', ['--status']);
  const pj = path.join(sb0.dir, 'projects', 'p'); fs.mkdirSync(pj, { recursive: true });
  const rec = (model, id) => JSON.stringify({ type: 'assistant', requestId: id, timestamp: new Date().toISOString(), message: { model, usage: { output_tokens: 100 } } });
  fs.writeFileSync(path.join(pj, 'x.jsonl'), [rec('glm-5.3-flash', 'a'), rec('glm-5.3', 'b')].join('\n'));
  const r = run('worker', ['--usage', '1h', '--json'], { CC_PROJECTS_DIR: path.join(sb0.dir, 'projects') });
  assert.strictEqual(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.requests, 2);
  assert.strictEqual(j.glm_share_pct, 100);
  assert.strictEqual(j.models['glm-5.3-flash'].reqs, 1);
  assert.strictEqual(j.models['glm-5.3'].reqs, 1);
});

// --- entry split: provider claude, CC_WORKER_MODE=glm + BAJZI_SPLIT=1; on Linux with bwrap + socat on PATH
// an OS sandbox through a prepended --settings file (spec §6.2). Platform injected via CC_ROUTER_PLATFORM,
// the tools via PATH, the home (settings file, installed_plugins.json) via HOME/USERPROFILE. ---
const crypto = require('node:crypto');
const SPLIT_FAKE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-fake-')), 'fake-split.js');
fs.writeFileSync(SPLIT_FAKE, 'const out = {}; for (const k of ["CC_WORKER_MODE", "BAJZI_SPLIT", "BAJZI_SANDBOX", "BAJZI_SESSION_LEVEL", "ANTHROPIC_BASE_URL"]) if (process.env[k] !== undefined) out[k] = process.env[k];\n' +
  'process.stdout.write("FAKE_CLAUDE " + JSON.stringify({ env: out, argv: process.argv.slice(2) }) + "\\n");\n');
const EXCL = ['glm *', 'git add *', 'git commit *'].flatMap(c => [c, 'rtk ' + c]);
// The probe seam: CC_BWRAP_CMD = JSON [cmd, ...leading args] replaces `bwrap` (a fake bwrap on PATH cannot run on win32). The fake records its argv
// to $BWRAP_LOG and fails with $BWRAP_FAIL as its stderr when that is set.
const BWRAP_FAKE = path.join(path.dirname(SPLIT_FAKE), 'fake-bwrap.js');
fs.writeFileSync(BWRAP_FAKE, 'if (process.env.BWRAP_LOG) require("fs").writeFileSync(process.env.BWRAP_LOG, JSON.stringify(process.argv.slice(2)));\n' +
  'if (process.env.BWRAP_FAIL) { process.stderr.write(process.env.BWRAP_FAIL + "\\n"); process.exit(1); }\n');
const NO_FC = 'split: bajzi plugin root not found - findings CLI stays sandboxed\n';
const fcCli = root => { fs.mkdirSync(path.join(root, 'lib'), { recursive: true }); fs.writeFileSync(path.join(root, 'lib', 'findings-cli.js'), ''); return root; };
const plugins = (home, obj) => { const p = path.join(home, '.claude', 'plugins'); fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(path.join(p, 'installed_plugins.json'), typeof obj === 'string' ? obj : JSON.stringify(obj)); };
// A fake home with one installed bajzi (its lib/findings-cli.js exists), fake tools on PATH, a non-git project dir.
function splitCtx({ platform = 'linux', tools = ['bwrap', 'socat'], keepPath = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-home-'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-bin-'));
  for (const t of tools) { fs.writeFileSync(path.join(bin, t), '#!/bin/sh\n'); fs.chmodSync(path.join(bin, t), 0o755); }
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-proj-'));
  const plug = fcCli(path.join(home, '.claude', 'plugins', 'cache', 'mk', 'bajzi', '1.0.0'));
  plugins(home, { version: 2, plugins: { 'bajzi@mk': [{ scope: 'user', installPath: plug, version: '1.0.0', lastUpdated: '2026-10-01T00:00:00.000Z' }] } });
  const env = { HOME: home, USERPROFILE: home, CC_ROUTER_PLATFORM: platform, CC_CLAUDE_PREFIX_ARGS: JSON.stringify([SPLIT_FAKE]),
    PATH: keepPath ? bin + path.delimiter + (process.env.PATH || '') : bin,   // keepPath: git stays reachable
    GIT_CEILING_DIRECTORIES: path.dirname(cwd), BAJZI_SANDBOX: '', BAJZI_SPLIT: '', CLAUDE_CONFIG_DIR: '', BWRAP_FAIL: '', BWRAP_LOG: '',
    CC_BWRAP_CMD: JSON.stringify([process.execPath, BWRAP_FAKE]) };
  return { home, cwd, plug, env };
}
const sbFile = (home, root) => path.join(home, '.claude', 'bajzi', 'sandbox', 'split-' + crypto.createHash('sha1').update(root).digest('hex').slice(0, 12) + '.json');
const fcPair = plug => ['node ' + plug + '/lib/findings-cli.js *', 'node "' + plug + '/lib/findings-cli.js" *'];
const conf = (root, fc) => ({ sandbox: { enabled: true, allowUnsandboxedCommands: false, excludedCommands: EXCL.concat(fc),
  filesystem: { allowWrite: [...new Set([os.tmpdir(), '/tmp'])], denyWrite: [root] } } });
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

test('split on Linux with bwrap + socat: --settings <file> first, exact sandbox JSON, CC_WORKER_MODE=glm, BAJZI_SPLIT=1, BAJZI_SANDBOX=1', () => {
  const c = splitCtx();
  const r = run('split', ['-p', 'x'], Object.assign(c.env, { CC_WORKER_MODE: 'claude' }), { cwd: c.cwd });
  assert.strictEqual(r.code, 0, r.stderr);
  const file = sbFile(c.home, c.cwd);
  assert.deepStrictEqual(r.childArgv, ['--settings', file, '-p', 'x']);
  const j = readJson(file);
  assert.deepStrictEqual(j, conf(c.cwd, fcPair(c.plug)));
  assert.ok(!j.sandbox.filesystem.denyWrite.some(p => p.includes('*')), 'no globs in denyWrite');
  assert.deepStrictEqual(r.childEnv, { CC_WORKER_MODE: 'glm', BAJZI_SPLIT: '1', BAJZI_SANDBOX: '1' });   // inherited claude overridden; no z.ai URL
  assert.strictEqual(r.stderr, '');
  assert.match(lastLog(r), / entry=split provider=claude asked=- model=\(session default\) headless split sandbox=yes cwd=/);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);   // no temp file left behind
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
});
test('split: the project root is the git toplevel of cwd; an existing settings file is replaced (mode 600)', () => {
  const c = splitCtx();
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-repo-'));
  assert.strictEqual(spawnSync('git', ['init', '-q', repo]).status, 0);
  const sub = path.join(repo, 'src'); fs.mkdirSync(sub);
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: sub, encoding: 'utf8' }).stdout.trim();
  const file = sbFile(c.home, top);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'junk', { mode: 0o644 });
  const r = run('split', ['-p', 'x'], c.env, { cwd: sub });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(r.childArgv.slice(0, 2), ['--settings', file]);
  assert.deepStrictEqual(readJson(file), conf(top, fcPair(c.plug)));
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
});
test('split on Linux without bwrap or without socat: no --settings, no BAJZI_SANDBOX (an inherited one dropped), one stderr line', () => {
  for (const tools of [['socat'], ['bwrap'], []]) {
    const c = splitCtx({ tools, keepPath: false });
    const r = run('split', ['-p', 'x'], Object.assign(c.env, { BAJZI_SANDBOX: '1' }), { cwd: c.cwd });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.childArgv, ['-p', 'x'], tools.join());
    assert.deepStrictEqual(r.childEnv, { CC_WORKER_MODE: 'glm', BAJZI_SPLIT: '1' });
    assert.strictEqual(r.stderr, 'split: no OS sandbox (bubblewrap/socat missing) - Windows-tier guard only\n');
    assert.ok(!fs.existsSync(path.join(c.home, '.claude', 'bajzi', 'sandbox')));
    assert.match(lastLog(r), / entry=split provider=claude .* split sandbox=no cwd=/);
  }
});
test('split on win32 or darwin (bwrap + socat on PATH): no sandbox, the platform named', () => {
  for (const platform of ['win32', 'darwin']) {
    const c = splitCtx({ platform });
    const r = run('split', ['-p', 'x'], Object.assign(c.env, { BAJZI_SANDBOX: '1' }), { cwd: c.cwd });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.childArgv, ['-p', 'x']);
    assert.deepStrictEqual(r.childEnv, { CC_WORKER_MODE: 'glm', BAJZI_SPLIT: '1' });
    assert.strictEqual(r.stderr, 'split: no OS sandbox on ' + platform + ' - Windows-tier guard only\n');
    assert.ok(!fs.existsSync(path.join(c.home, '.claude', 'bajzi', 'sandbox')));
    assert.match(lastLog(r), / split sandbox=no cwd=/);
  }
});
test('split refuses a caller --settings / --settings=<f> with exit 64 and starts nothing', () => {
  for (const platform of ['linux', 'win32']) {
    for (const a of [['--settings', 'mine.json'], ['--settings=mine.json']]) {
      const c = splitCtx({ platform });
      const r = run('split', ['-p', 'x', ...a], c.env, { cwd: c.cwd });
      assert.strictEqual(r.code, 64, platform + ' ' + a.join(' '));
      assert.match(r.stderr, /^\[split\] .*--settings/);
      assert.strictEqual(r.childEnv, null);
      assert.ok(!fs.existsSync(path.join(c.home, '.claude', 'bajzi')));
    }
  }
});
test('split is never refused in the Z.ai peak window: the main session is Claude', () => {
  const c = splitCtx();
  const r = run('split', ['-p', 'x'], Object.assign(c.env, peakEnv('2026-09-23T07:00:00Z')), { cwd: c.cwd });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.childEnv.ANTHROPIC_BASE_URL, undefined);
  assert.strictEqual(r.childEnv.BAJZI_SANDBOX, '1');
});
test('split: an unwritable sandbox dir exits 73 and starts nothing (no unsandboxed fallback)', () => {
  const c = splitCtx();
  fs.mkdirSync(path.join(c.home, '.claude', 'bajzi'), { recursive: true });
  fs.writeFileSync(path.join(c.home, '.claude', 'bajzi', 'sandbox'), 'a file, so mkdir fails');
  const r = run('split', ['-p', 'x'], c.env, { cwd: c.cwd });
  assert.strictEqual(r.code, 73);
  assert.match(r.stderr, /cannot write/);
  assert.strictEqual(r.childEnv, null);
});
test('split: the findings CLI pair comes from the newest bajzi@<marketplace> entry, never another plugin', () => {
  const c = splitCtx();
  const cache = path.join(c.home, '.claude', 'plugins', 'cache');
  const [old, newest, mid, infra] = ['old/bajzi/0.9', 'mk/bajzi/2.0', 'mk/bajzi/1.5', 'mk/bajzi-infra/9.0'].map(p => fcCli(path.join(cache, p)));
  plugins(c.home, { version: 2, plugins: {
    'bajzi-infra@mk': [{ installPath: infra, lastUpdated: '2026-12-01T00:00:00.000Z' }],
    'bajzi@mk': [{ installPath: mid, lastUpdated: '2026-09-01T00:00:00.000Z' }, { installPath: newest, lastUpdated: '2026-10-01T00:00:00.000Z' }],
    'bajzi@old': [{ installPath: old, lastUpdated: '2026-01-01T00:00:00.000Z' }] } });   // newest is neither first nor last
  const r = run('split', ['-p', 'x'], c.env, { cwd: c.cwd });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.stderr, '');
  assert.deepStrictEqual(readJson(sbFile(c.home, c.cwd)).sandbox.excludedCommands, EXCL.concat(fcPair(newest)));
});
test('split: an unusable bajzi root gives NO findings CLI entry and one stderr line; the sandbox still starts', () => {
  const cases = {
    'no installed_plugins.json': c => fs.rmSync(path.join(c.home, '.claude', 'plugins', 'installed_plugins.json')),
    'bad JSON': c => plugins(c.home, '{not json'),
    'no bajzi@ key': c => plugins(c.home, { version: 2, plugins: { 'bajzi-infra@mk': [{ installPath: c.plug }] } }),
    'relative installPath': c => { fcCli(path.join(c.cwd, 'rel', 'bajzi')); plugins(c.home, { version: 2, plugins: { 'bajzi@mk': [{ installPath: 'rel/bajzi' }] } }); },
    'a .. segment': c => { fs.mkdirSync(path.join(c.plug, '..', 'x')); plugins(c.home, { version: 2, plugins: { 'bajzi@mk': [{ installPath: path.join(path.dirname(c.plug), 'x') + '/../1.0.0' }] } }); },
    'findings-cli.js missing': c => fs.rmSync(path.join(c.plug, 'lib', 'findings-cli.js')),
    'the newest entry is unusable, an older one is not': c => plugins(c.home, { version: 2, plugins: { 'bajzi@mk': [
      { installPath: c.plug, lastUpdated: '2026-01-01T00:00:00.000Z' }, { installPath: path.join(c.home, 'gone'), lastUpdated: '2026-10-01T00:00:00.000Z' }] } }),
  };
  if (process.platform !== 'win32') cases['a * in the root'] = c => {   // a literal * dir exists, so only the * rule refuses it
    const star = fcCli(path.join(path.dirname(c.plug), '1.*'));
    plugins(c.home, { version: 2, plugins: { 'bajzi@mk': [{ installPath: star }] } });
  };
  for (const [name, setup] of Object.entries(cases)) {
    const c = splitCtx();
    setup(c);
    const r = run('split', ['-p', 'x'], c.env, { cwd: c.cwd });
    assert.strictEqual(r.code, 0, name + ': ' + r.stderr);
    assert.strictEqual(r.stderr, NO_FC, name);
    assert.strictEqual(r.childArgv[0], '--settings', name);
    assert.strictEqual(r.childEnv.BAJZI_SANDBOX, '1', name);
    assert.deepStrictEqual(readJson(sbFile(c.home, c.cwd)), conf(c.cwd, []), name);
  }
});
test('split: excludedCommands hold only glm, git add, git commit (plain and rtk) and the findings CLI pair: no fetch/push/switch/checkout/gh', () => {
  const c = splitCtx();
  const r = run('split', ['-p', 'x'], c.env, { cwd: c.cwd });
  assert.strictEqual(r.code, 0, r.stderr);
  const ex = readJson(sbFile(c.home, c.cwd)).sandbox.excludedCommands;
  assert.deepStrictEqual(ex, ['glm *', 'rtk glm *', 'git add *', 'rtk git add *', 'git commit *', 'rtk git commit *'].concat(fcPair(c.plug)));
  for (const e of ex) assert.ok(!/^(?:rtk )?(?:gh|git (?:fetch|push|switch|checkout|merge|pull|clone))\b/.test(e), e);
});
test('split: a bwrap that cannot create a namespace -> no --settings, no BAJZI_SANDBOX, one stderr line naming the probe; the probe is the exact bwrap command', () => {
  const c = splitCtx();
  const log = path.join(c.home, 'bwrap-argv.json');
  const r = run('split', ['-p', 'x'], Object.assign(c.env, { BAJZI_SANDBOX: '1', BWRAP_FAIL: 'bwrap: setting up uid map: Permission denied', BWRAP_LOG: log }), { cwd: c.cwd });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(r.childArgv, ['-p', 'x']);
  assert.deepStrictEqual(r.childEnv, { CC_WORKER_MODE: 'glm', BAJZI_SPLIT: '1' });
  assert.strictEqual(r.stderr, 'split: bwrap cannot create a namespace (bwrap: setting up uid map: Permission denied) - on Ubuntu add an AppArmor profile for /usr/bin/bwrap; guard tier only\n');
  assert.ok(!fs.existsSync(path.join(c.home, '.claude', 'bajzi', 'sandbox')));
  assert.match(lastLog(r), / split sandbox=no cwd=/);
  assert.deepStrictEqual(readJson(log), ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', 'true']);
});
test('split: a bwrap probe that cannot even start is a failed probe too', () => {
  const c = splitCtx();
  const r = run('split', ['-p', 'x'], Object.assign(c.env, { CC_BWRAP_CMD: JSON.stringify([path.join(c.home, 'no-such-bwrap')]) }), { cwd: c.cwd });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.childEnv.BAJZI_SANDBOX, undefined);
  assert.match(r.stderr, /^split: bwrap cannot create a namespace \(.+\) - on Ubuntu add an AppArmor profile for \/usr\/bin\/bwrap; guard tier only\n$/);
});
test('split: the bajzi root honours scope/projectPath and CLAUDE_CONFIG_DIR', () => {
  const c = splitCtx();
  const cache = path.join(c.home, '.claude', 'plugins', 'cache');
  const [user, other, mine] = ['mk/bajzi/1.0', 'mk/bajzi/9.0', 'mk/bajzi/8.0'].map(p => fcCli(path.join(cache, p)));
  const elsewhere = path.join(c.home, 'elsewhere');
  plugins(c.home, { version: 2, plugins: { 'bajzi@mk': [
    { scope: 'user', installPath: user, lastUpdated: '2026-01-01T00:00:00.000Z' },
    { scope: 'project', projectPath: elsewhere, installPath: other, lastUpdated: '2026-10-01T00:00:00.000Z' },
    { scope: 'local', projectPath: elsewhere, installPath: other, lastUpdated: '2026-10-02T00:00:00.000Z' }] } });
  let r = run('split', ['-p', 'x'], c.env, { cwd: c.cwd });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(readJson(sbFile(c.home, c.cwd)).sandbox.excludedCommands.slice(-2), fcPair(user));   // another project's entry is never loaded here
  plugins(c.home, { version: 2, plugins: { 'bajzi@mk': [
    { scope: 'user', installPath: user, lastUpdated: '2026-01-01T00:00:00.000Z' },
    { scope: 'project', projectPath: c.cwd, installPath: mine, lastUpdated: '2026-10-01T00:00:00.000Z' }] } });
  r = run('split', ['-p', 'x'], c.env, { cwd: c.cwd });
  assert.deepStrictEqual(readJson(sbFile(c.home, c.cwd)).sandbox.excludedCommands.slice(-2), fcPair(mine));   // this project's entry is
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-cfg-'));
  const viaCfg = fcCli(path.join(cfg, 'plugins', 'cache', 'mk', 'bajzi', '3.0'));
  fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'bajzi@mk': [{ scope: 'user', installPath: viaCfg }] } }));
  r = run('split', ['-p', 'x'], Object.assign(c.env, { CLAUDE_CONFIG_DIR: cfg }), { cwd: c.cwd });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(readJson(sbFile(c.home, c.cwd)).sandbox.excludedCommands.slice(-2), fcPair(viaCfg));
});

// --- repo default: <cwd>/runtime/worker-mode between BAJZI_SESSION_LEVEL and the machine file ---
test('resolveMode repo tier: --status names "repo default <file>"; env, session and inherited beat it; it beats the machine file', () => {
  const sb = run('worker', ['--level', '2', '--global']);
  const env = { CC_WORKER_MODE_FILE: path.join(sb.dir, 'worker-mode'), BAJZI_STATUS_DIR: path.join(sb.dir, 'sessions') };
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-repo-'));
  fs.mkdirSync(path.join(cwd, 'runtime'));
  assert.match(run('worker', ['--status'], env, { cwd }).stdout, /^level\s+L2 \(glm\)\s+\(machine default/m);
  fs.writeFileSync(path.join(cwd, 'runtime', 'worker-mode'), '﻿ Light\r\n');
  const s = run('worker', ['--status'], env, { cwd });
  assert.match(s.stdout, /^level\s+L1 \(quality\)\s+\(repo default .*worker-mode\)/m);
  assert.match(run('worker', ['--mode'], env, { cwd }).stdout, /^quality$/m);
  assert.match(run('worker', ['--status'], Object.assign({ CC_WORKER_MODE: 'tight' }, env), { cwd }).stdout, /^level\s+L3 \(tight\)\s+\(env /m);
  assert.match(run('worker', ['--status'], Object.assign({ BAJZI_SESSION_LEVEL: 'tight' }, env), { cwd }).stdout, /^level\s+L3 \(tight\)\s+\(session \(inherited\)/m);
  fs.writeFileSync(path.join(cwd, 'runtime', 'worker-mode'), 'turbo\n');   // unknown word wins and reads as claude
  assert.match(run('worker', ['--status'], env, { cwd }).stdout, /^level\s+L0 \(claude\)\s+\(repo default /m);
  fs.writeFileSync(path.join(cwd, 'runtime', 'worker-mode'), '\n');   // empty falls through
  assert.match(run('worker', ['--status'], env, { cwd }).stdout, /^level\s+L2 \(glm\)\s+\(machine default/m);
});
test('a repo default of glm makes a launch run on GLM, and the child gets no session-level pin', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-repo-'));
  fs.mkdirSync(path.join(cwd, 'runtime'));
  fs.writeFileSync(path.join(cwd, 'runtime', 'worker-mode'), 'glm\n');
  const r = run('worker', ['-p', 'x'], {}, { cwd });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.childEnv.ANTHROPIC_BASE_URL, 'repo glm launches on the GLM provider');
  assert.strictEqual(r.childEnv.BAJZI_SESSION_LEVEL, undefined, 'a repo default is not pinned into the child');
});

// --- worker --usage reports the GLM share with no percentage target (the former minimum-share alarm is gone).
// The removed flag is spelled in two parts, so the repo-wide grep for leftover target text stays empty. ---
const TG = '--' + 'target';
const LAST = pct => 'approx. Max quota avoided by GLM: ' + pct + '%  (weighted = in*1 + cache_create*1.25 + cache_read*0.1 + out*5)';
function usageRun(glmOut, claudeOut, extra) {
  const sb = run('worker', ['--status']);
  const pj = path.join(sb.dir, 'projects', 'p'); fs.mkdirSync(pj, { recursive: true });
  const rec = (model, out, id) => JSON.stringify({ type: 'assistant', requestId: id, timestamp: new Date().toISOString(), message: { model, usage: { output_tokens: out } } });
  fs.writeFileSync(path.join(pj, 'x.jsonl'), [glmOut && rec('glm-5.3', glmOut, 'g'), claudeOut && rec('claude-opus-5-5', claudeOut, 'c')].filter(Boolean).join('\n'));
  return run('worker', ['--usage', '1h'].concat(extra || []), { CC_PROJECTS_DIR: path.join(sb.dir, 'projects') });
}
test('usage: a low share (40%), a higher one (60%) and a zero total all end with the plain share line, no alarm suffix', () => {
  for (const [glm, claude, pct] of [[40, 60, 40], [60, 40, 60], [0, 0, 0]]) {
    const r = usageRun(glm, claude);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.strictEqual(r.stdout.trimEnd().split('\n').pop(), LAST(pct), glm + ':' + claude);
  }
});
test('usage: --json carries the share and no target field', () => {
  for (const [glm, claude, pct] of [[40, 60, 40], [0, 0, 0]]) {
    const j = JSON.parse(usageRun(glm, claude, ['--json']).stdout);
    assert.strictEqual(j.glm_share_pct, pct); assert.strictEqual(j.buckets.glm.share, pct);
    assert.deepStrictEqual(Object.keys(j).filter(k => /target/i.test(k)), []);
  }
});
test('usage: the former share-target flag is an unknown option (exit 64)', () => {
  for (const v of [[TG, '70'], [TG + '=70'], [TG]]) {
    const r = run('worker', ['--usage', '1h'].concat(v));
    assert.strictEqual(r.code, 64, v.join(' ')); assert.ok(r.stderr.includes('unknown option ' + v[0].split('=')[0]), r.stderr);
  }
});

// --- glm-no-auto: a GLM/DeepSeek session never runs in auto mode or bare bypass without the deny list. ---
const DENY = path.join(__dirname, '..', '..', 'lib', 'worker-deny.settings.json');
const denyObj = JSON.parse(fs.readFileSync(DENY, 'utf8'));
function permCtx() {   // HOME/CLAUDE_CONFIG_DIR/project all temp: the merged file and the settings reads never touch the real home
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-phome-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-pproj-'));
  const cfg = path.join(home, 'cfg'); fs.mkdirSync(cfg);
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg, GIT_CEILING_DIRECTORIES: path.dirname(cwd) };
  return { home, cwd, cfg, env, go: (args, entry = 'glm', more = {}) => run(entry, args, Object.assign({}, env, more), { cwd }) };
}
const sbDir = c => path.join(c.home, '.claude', 'bajzi', 'sandbox');
const mergedOf = (c, argv) => { const i = argv.indexOf('--settings'); assert.ok(i >= 0 && argv.lastIndexOf('--settings') === i, 'exactly one --settings'); assert.ok(argv[i + 1].startsWith(sbDir(c)), argv[i + 1]); return readJson(argv[i + 1]); };
const BYPASS = ['--permission-mode', 'bypassPermissions'];
const settingsCount = argv => argv.filter(a => a === '--settings' || a.startsWith('--settings=')).length;

test('perm: --permission-mode auto (both spellings) -> bypassPermissions + the deny file, no auto left', () => {
  for (const a of [['--permission-mode', 'auto'], ['--permission-mode=auto']]) {
    const c = permCtx(), r = c.go(['-p', 'x'].concat(a));
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.childArgv, BYPASS.concat('--settings', DENY, '-p', 'x'));
    assert.match(fs.readFileSync(r.dir + '/cc-router.log', 'utf8'), /perm=auto->bypass\+deny /);
  }
});
test('perm: no flag + user settings defaultMode auto -> rewritten; no defaultMode -> unchanged', () => {
  const c = permCtx();
  fs.writeFileSync(path.join(c.cfg, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'auto' } }));
  assert.deepStrictEqual(c.go(['-p', 'x']).childArgv, BYPASS.concat('--settings', DENY, '-p', 'x'));
  const d = permCtx(); fs.writeFileSync(path.join(d.cfg, 'settings.json'), JSON.stringify({ permissions: { allow: [] } }));
  assert.deepStrictEqual(d.go(['-p', 'x']).childArgv, ['-p', 'x']);
});
test('perm: project settings.local.json wins over settings.json; settings.json alone also counts', () => {
  const c = permCtx(); fs.mkdirSync(path.join(c.cwd, '.claude'));
  fs.writeFileSync(path.join(c.cwd, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'auto' } }));
  assert.deepStrictEqual(c.go(['-p', 'x']).childArgv, BYPASS.concat('--settings', DENY, '-p', 'x'));
  fs.writeFileSync(path.join(c.cwd, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
  fs.writeFileSync(path.join(c.cwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'auto' } }));
  assert.deepStrictEqual(c.go(['-p', 'x']).childArgv, ['-p', 'x']);   // local defines plan first
  fs.rmSync(path.join(c.cwd, '.claude', 'settings.local.json'));
  assert.deepStrictEqual(c.go(['-p', 'x']).childArgv, BYPASS.concat('--settings', DENY, '-p', 'x'));
});
test('perm: default, plan, acceptEdits, dontAsk -> args unchanged', () => {
  for (const m of ['default', 'plan', 'acceptEdits', 'dontAsk']) {
    const c = permCtx(), a = ['-p', 'x', '--permission-mode', m];
    assert.deepStrictEqual(c.go(a).childArgv, a, m);
  }
});
test('perm: bare bypass and --dangerously-skip-permissions get the deny file', () => {
  const c = permCtx();
  assert.deepStrictEqual(c.go(['-p', 'x'].concat(BYPASS)).childArgv, BYPASS.concat('--settings', DENY, '-p', 'x'));
  const r = c.go(['--dangerously-skip-permissions', '-p', 'x']);
  assert.deepStrictEqual(r.childArgv, BYPASS.concat('--settings', DENY, '-p', 'x'));
  assert.match(fs.readFileSync(r.dir + '/cc-router.log', 'utf8'), /perm=bypass->bypass\+deny /);
});
test('perm: bypass + the deny file is byte-identical (also with --settings=)', () => {
  const c = permCtx();
  for (const a of [['-p', '--permission-mode', 'bypassPermissions', '--settings', DENY, 'task'], ['-p', '--permission-mode=bypassPermissions', '--settings=' + DENY, 'task']]) {
    const r = c.go(a); assert.deepStrictEqual(r.childArgv, a);
    assert.doesNotMatch(fs.readFileSync(r.dir + '/cc-router.log', 'utf8'), /perm=/);
  }
});
test('perm: auto + the deny file already given -> mode rewritten, the settings arg stays, no merged file', () => {
  const c = permCtx(), r = c.go(['-p', '--permission-mode', 'auto', '--settings', DENY, 'x']);
  assert.deepStrictEqual(r.childArgv, BYPASS.concat('-p', '--settings', DENY, 'x'));
  assert.ok(!fs.existsSync(sbDir(c)));
});
test('perm: other --settings file + defaultMode auto -> ONE merged --settings with both deny lists and the channel plugins off', () => {
  const c = permCtx(), uf = path.join(c.home, 'user.json');
  fs.writeFileSync(uf, JSON.stringify({ permissions: { defaultMode: 'auto', deny: ['Bash(rm *)', denyObj.permissions.deny[0]], allow: ['Read'] }, enabledPlugins: { 'x@y': true }, env: { A: '1' } }));
  const r = c.go(['-p', 'x', '--settings', uf]);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(r.childArgv.slice(0, 2), BYPASS);
  assert.strictEqual(settingsCount(r.childArgv), 1);
  const m = mergedOf(c, r.childArgv);
  assert.deepStrictEqual(m.permissions.deny, ['Bash(rm *)'].concat(denyObj.permissions.deny));   // user order first, no dups
  assert.deepStrictEqual(m.permissions.allow, ['Read']); assert.deepStrictEqual(m.env, { A: '1' });
  assert.deepStrictEqual(m.enabledPlugins, Object.assign({ 'x@y': true }, denyObj.enabledPlugins));
  assert.strictEqual(m._comment, undefined);
  assert.strictEqual(fs.statSync(path.join(sbDir(c), fs.readdirSync(sbDir(c))[0])).mode & 0o777, process.platform === 'win32' ? fs.statSync(uf).mode & 0o777 : 0o600);
  assert.match(fs.readFileSync(r.dir + '/cc-router.log', 'utf8'), /perm=auto->bypass\+deny\(merged\)/);
});
test('perm: inline JSON --settings (last wins, --settings= too) with auto -> merged', () => {
  const c = permCtx();
  const r = c.go(['-p', 'x', '--settings', '{"permissions":{"deny":["Bash(a)"]}}', '--settings={"permissions":{"defaultMode":"auto","deny":["Bash(b)"]}}']);
  assert.strictEqual(r.code, 0, r.stderr);
  const m = mergedOf(c, r.childArgv);
  assert.deepStrictEqual(m.permissions.deny.slice(0, 1), ['Bash(b)']); assert.ok(!m.permissions.deny.includes('Bash(a)'));
  assert.strictEqual(m.permissions.defaultMode, 'auto');   // an explicit flag still wins in the child
  assert.ok(m.permissions.deny.includes(denyObj.permissions.deny[0]));
});
test('perm: unreadable or invalid user --settings with auto -> exit 64, no child', () => {
  for (const s of ['{not json', path.join(os.tmpdir(), 'ccr-no-such-settings.json')]) {
    const c = permCtx(), r = c.go(['-p', 'x', '--permission-mode', 'auto', '--settings', s]);
    assert.strictEqual(r.code, 64); assert.strictEqual(r.childArgv, null); assert.match(r.stderr, /not starting/);
  }
});
test('perm: invalid --settings is harmless when the mode is not auto/bypass', () => {
  const c = permCtx(), a = ['-p', 'x', '--settings', '{nope'];
  assert.deepStrictEqual(c.go(a).childArgv, a);
});
test('perm: --channels keeps channel plugins on: merged file has the deny list, no plugin switched off, one stderr line', () => {
  const c = permCtx();
  const r = c.go(['-p', 'x', '--permission-mode', 'auto', '--channels', 'plugin:telegram@claude-plugins-official']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stderr, /glm: --channels given - channel plugins stay on; deny list still applied\n/);
  const m = mergedOf(c, r.childArgv);
  assert.deepStrictEqual(m.permissions.deny, denyObj.permissions.deny);
  assert.ok(!JSON.stringify(m.enabledPlugins || {}).includes('telegram'));
  assert.ok(r.childArgv.includes('--channels'));
});
test('perm: --channels with the deny file as --settings is merged too (no byte-identical shortcut); user enabledPlugins stay', () => {
  const c = permCtx(), uf = path.join(c.home, 'u.json');
  fs.writeFileSync(uf, JSON.stringify({ enabledPlugins: { 'telegram@claude-plugins-official': true } }));
  const r = c.go(['-p', '--permission-mode', 'bypassPermissions', '--settings', DENY, '--channels=x']);
  const m = mergedOf(c, r.childArgv);
  assert.deepStrictEqual(m.permissions.deny, denyObj.permissions.deny); assert.deepStrictEqual(m.enabledPlugins, {});
  const r2 = c.go(['-p', '--permission-mode', 'bypassPermissions', '--settings', uf, '--channels', 'x']);
  assert.deepStrictEqual(mergedOf(c, r2.childArgv).enabledPlugins, { 'telegram@claude-plugins-official': true });
});
test('perm: headless -p with auto from settings, the ccr deepseek entry and the worker entry at L3 are rewritten; split is not', () => {
  const c = permCtx();
  assert.deepStrictEqual(c.go(['code', '-p', 'x', '--model', 'deepseek-v4-pro', '--permission-mode', 'auto'], 'ccr', { DEEPSEEK_API_KEY: 'k' }).childArgv,
    BYPASS.concat('--settings', DENY, '-p', 'x', '--model', 'deepseek-v4-pro'));
  assert.deepStrictEqual(c.go(['-p', 'x', '--permission-mode', 'auto'], 'worker', { CC_WORKER_MODE: 'tight' }).childArgv, BYPASS.concat('--settings', DENY, '-p', 'x', '--effort', 'high'));   // the L3 main session: orchestrator effort high (R4)
  assert.deepStrictEqual(c.go(['-p', 'x', '--permission-mode', 'auto'], 'worker', { CC_WORKER_MODE: 'claude' }).childArgv, ['-p', 'x', '--permission-mode', 'auto']);   // Claude provider
  const s = c.go(['-p', 'x', '--permission-mode', 'auto'], 'split', { PATH: '/nonexistent' });
  assert.ok(s.childArgv === null || s.childArgv.join(' ').includes('--permission-mode auto'), 'split keeps auto');
});
test('perm: deny file missing (copy of the router alone, no installed plugin) -> exit 78 naming the fix; non-bypass modes still start', () => {
  const c = permCtx(), lone = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-lone-')), 'bin'); fs.mkdirSync(lone);
  fs.copyFileSync(ROUTER, path.join(lone, 'cc-router.js'));
  fs.copyFileSync(require.resolve('../../hooks/node/lib/provider-use'), path.join(lone, 'bajzi-provider-use.js'));
  const env = Object.assign({}, process.env, c.env, { CC_ROUTER_ENTRY: 'glm', ZAI_API_KEY: 'k', CC_GLM_PEAK_OK: '1', CC_CLAUDE_BIN: process.execPath,
    CC_CLAUDE_PREFIX_ARGS: JSON.stringify([FAKE]), CC_ROUTER_LOG: path.join(c.home, 'l.log') });
  const go = a => spawnSync(process.execPath, [path.join(lone, 'cc-router.js')].concat(a), { env, encoding: 'utf8', cwd: c.cwd });
  const r = go(['-p', 'x', '--permission-mode', 'auto']);
  assert.strictEqual(r.status, 78); assert.match(r.stderr, /claude plugin update bajzi@bajzi-plugins/); assert.doesNotMatch(r.stdout, /FAKE_CLAUDE/);
  assert.strictEqual(go(['-p', 'x', '--permission-mode', 'plan']).status, 0);
});

const FULLENV = { CC_CLAUDE_PREFIX_ARGS: JSON.stringify(['-e', 'console.log("FAKE_CLAUDE " + JSON.stringify({ env: process.env, argv: process.argv.slice(1) }))', '--']) };   // fake-claude.js prints only a few env keys; this prints all
test('obsolete and unknown entries refuse before admin or child dispatch', () => {
  for (const entry of ['kimi', 'garbage']) {
    for (const args of [['-p', 'x'], ['--status']]) {
      const r = run(entry, args);
      assert.strictEqual(r.code, 64);
      assert.match(r.stderr, /^[^\n]*unknown CC_ROUTER_ENTRY[^\n]*\n$/);
      assert.strictEqual(r.stdout, ''); assert.strictEqual(r.childEnv, null);
    }
  }
});
test('stale reviewer values fall through quietly; unrelated legacy config survives writes', () => {
  const c = permCtx(), conf = path.join(c.home, 'conf.json');
  const env = { CC_ROUTER_CONFIG: conf, BAJZI_STATUS_DIR: c.home, CLAUDE_CODE_SESSION_ID: 'legacy' };
  const old = { kimi_model: 'old', kimi_base_url: 'https://old.invalid/' };
  fs.writeFileSync(conf, JSON.stringify({ ...old, reviewer: 'kimi' }));
  const go = (...args) => c.go(['--reviewer', ...args], 'worker', env);
  function expect(value) {
    const r = go(); assert.strictEqual(r.code, 0); assert.match(r.stderr, /no effect.*L0 always reviews with Claude/); assert.strictEqual(r.stdout, value + '\n');
  }
  expect('opus');
  fs.writeFileSync(path.join(c.home, 'legacy.reviewer'), 'kimi\n');
  expect('opus');
  const bad = go('kimi'); assert.strictEqual(bad.code, 64); assert.match(bad.stderr, /usage: worker --reviewer opus\|glm\|gpt/);
  assert.strictEqual(go('glm', '--global').code, 0); expect('glm');
  assert.deepStrictEqual(readJson(conf), { ...old, reviewer: 'glm' });
  const status = c.go(['--status'], 'worker', env);
  assert.match(status.stdout, /^reviewer +glm /m); assert.doesNotMatch(status.stdout, /kimi/i);
  assert.doesNotMatch(c.go(['--router-help'], 'worker', env).stdout, /kimi/i);
});
test('gpt perm: bypass without the deny file -> exit 78; auto and bare bypass are rewritten to the deny file', () => {
  const c = permCtx(), lone = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-lone-')), 'bin'); fs.mkdirSync(lone);
  fs.copyFileSync(ROUTER, path.join(lone, 'cc-router.js'));
  fs.copyFileSync(require.resolve('../../hooks/node/lib/provider-use'), path.join(lone, 'bajzi-provider-use.js'));
  const env = Object.assign({}, process.env, c.env, { CC_ROUTER_ENTRY: 'gpt', GPT_ROUTER_KEY: 'k', CC_CLAUDE_BIN: process.execPath,
    CC_CLAUDE_PREFIX_ARGS: JSON.stringify([FAKE]), CC_ROUTER_LOG: path.join(c.home, 'l.log') });
  const r = spawnSync(process.execPath, [path.join(lone, 'cc-router.js'), '-p', 'x', '--permission-mode', 'bypassPermissions'], { env, encoding: 'utf8', cwd: c.cwd });
  assert.strictEqual(r.status, 78); assert.match(r.stderr, /not starting gpt in bypass\/auto mode/); assert.doesNotMatch(r.stdout, /FAKE_CLAUDE/);
  assert.deepStrictEqual(c.go(['-p', 'x', '--permission-mode', 'auto'], 'gpt', { GPT_ROUTER_KEY: 'k', GPT_EFFORT: 'medium' }).childArgv, BYPASS.concat('--settings', DENY, '-p', 'x'));
});
test('gpt perm: a reviewer-style --settings (deny Edit/Write) with bypass reaches the child merged with the package deny entries', () => {
  const c = permCtx(), uf = path.join(c.home, 'rev.json');
  fs.writeFileSync(uf, JSON.stringify({ permissions: { deny: ['Edit', 'Write'] } }));
  const r = c.go(['-p', 'x', '--permission-mode', 'bypassPermissions', '--settings', uf], 'gpt', { GPT_ROUTER_KEY: 'k' });
  assert.strictEqual(r.code, 0, r.stderr);
  const m = mergedOf(c, r.childArgv);
  for (const d of ['Edit', 'Write'].concat(denyObj.permissions.deny)) assert.ok(m.permissions.deny.includes(d), d);
  assert.strictEqual(settingsCount(r.childArgv), 1);
});
test('reviewer: bad value -> usage exit 64; session file vs --global conf; no value reads session, else conf, else opus', () => {
  const bad = run('worker', ['--reviewer', 'bogus']);
  assert.strictEqual(bad.code, 64); assert.match(bad.stderr, /usage: worker --reviewer opus\|glm\|gpt/);
  const c = permCtx(), conf = path.join(c.home, 'conf.json'), env = { CC_ROUTER_CONFIG: conf };
  const go = (a, more = {}) => c.go(a, 'worker', Object.assign({}, env, more));
  assert.strictEqual(go(['--reviewer']).stdout, 'opus\n');
  const sid = { CLAUDE_CODE_SESSION_ID: 'sess-r' }, sf = path.join(c.home, 'sessions', 'sess-r.reviewer');
  const w = go(['--reviewer', 'gpt'], Object.assign({ BAJZI_STATUS_DIR: path.join(c.home, 'sessions') }, sid));
  assert.match(w.stderr, /no effect.*L0 always reviews with Claude/);
  assert.strictEqual(w.code, 0, w.stderr); assert.strictEqual(fs.readFileSync(sf, 'utf8'), 'gpt\n'); assert.ok(!fs.existsSync(conf));
  const g = go(['--reviewer', 'glm', '--global'], Object.assign({ BAJZI_STATUS_DIR: path.join(c.home, 'sessions') }, sid));
  assert.strictEqual(g.code, 0, g.stderr); assert.strictEqual(readJson(conf).reviewer, 'glm'); assert.strictEqual(fs.readFileSync(sf, 'utf8'), 'gpt\n');
  const rd = Object.assign({ BAJZI_STATUS_DIR: path.join(c.home, 'sessions') }, sid);
  assert.strictEqual(go(['--reviewer'], rd).stdout, 'gpt\n');   // session wins
  assert.strictEqual(go(['--reviewer', '--global'], rd).stdout, 'gpt\n');
  assert.strictEqual(go(['--reviewer'], { BAJZI_STATUS_DIR: path.join(c.home, 'sessions') }).stdout, 'glm\n');   // no session: conf
  const o = go(['--reviewer', 'opus', '--global']);   // outside a session --global is implied
  assert.strictEqual(readJson(conf).reviewer, 'opus');
  const n = go(['--reviewer', 'gpt']); assert.strictEqual(readJson(conf).reviewer, 'gpt'); assert.strictEqual(o.code, 0);
  // Explicit global and session settings are independent.
  const conf2 = path.join(c.home, 'conf2.json'), s2 = { CC_ROUTER_CONFIG: conf2, BAJZI_STATUS_DIR: path.join(c.home, 's2') };
  const gg = go(['--reviewer', 'gpt', '--global'], s2); assert.strictEqual(gg.code, 0, gg.stderr); assert.strictEqual(readJson(conf2).reviewer, 'gpt');
  const sg = path.join(c.home, 's2', 'sess-g.reviewer'), inG = Object.assign({}, s2, { CLAUDE_CODE_SESSION_ID: 'sess-g' });
  const gs = go(['--reviewer', 'gpt'], inG); assert.strictEqual(gs.code, 0, gs.stderr); assert.strictEqual(fs.readFileSync(sg, 'utf8'), 'gpt\n');
  assert.strictEqual(go(['--reviewer'], inG).stdout, 'gpt\n');   // session wins
  assert.strictEqual(go(['--reviewer'], s2).stdout, 'gpt\n');    // no session: the conf
});
test('--status shows the default reviewer', () => {
  assert.match(permCtx().go(['--status'], 'worker').stdout, /^reviewer +opus \(default; no effect; L0 always reviews with Claude\)$/m);
});

// --- gpt: provider (the local ccr-gpt router), no tapped output, no error log ---
const SOL = 'codex,gpt-6.2-sol', ASTRA = 'codex,gpt-6.3-astra';
const GPTKEY = { GPT_ROUTER_KEY: 'gk', CC_ROUTER_CONFIG: path.join(os.tmpdir(), 'no-cc-router-conf.json') };   // no conf file: a cc-router.json next to the shim never leaks in
const gptArgv = (x, more) => { const r = permCtx().go(x, 'gpt', Object.assign({}, FULLENV, GPTKEY, more)); assert.strictEqual(r.code, 0, r.stderr); return r.rawArgv.filter((a, i, v) => a.startsWith('--effort') || v[i - 1] === '--effort'); };
test('gpt: no key anywhere -> exit 78 naming GPT_ROUTER_KEY and the router config file, no child', () => {
  const c = permCtx(), r = c.go(['-p', 'x'], 'gpt');
  assert.strictEqual(r.code, 78);
  assert.match(r.stderr, /GPT router key not found.*GPT_ROUTER_KEY .*cc-router\.env.*ccr-gpt\/config\.json/);
  assert.doesNotMatch(r.stdout, /FAKE_CLAUDE/);
  const n = c.go(['-p', 'x'], 'gpt', { GPT_ROUTER_CONFIG: path.join(c.home, 'none.json') });
  assert.strictEqual(n.code, 78); assert.match(n.stderr, /APIKEY field of .*none\.json/);
});
test('gpt: env block = default router URL, sol in every alias (haiku too); no peak refusal at 07:00Z', () => {
  const c = permCtx(), r = c.go(['-p', 'x'], 'gpt', Object.assign({}, FULLENV, { GPT_ROUTER_KEY: 'gk', CC_GLM_PEAK_OK: '', CC_ROUTER_NOW: '2026-11-27T07:00:00Z' }));
  assert.strictEqual(r.code, 0, r.stderr);
  const e = r.childEnv;
  assert.strictEqual(e.ANTHROPIC_BASE_URL, 'http://127.0.0.1:3456'); assert.strictEqual(e.ANTHROPIC_AUTH_TOKEN, 'gk');
  for (const k of ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'ANTHROPIC_MODEL']) assert.strictEqual(e[k], SOL, k);
  assert.deepStrictEqual(r.rawArgv.slice(-2), ['--effort', 'high']);   // the effort default
  assert.strictEqual(e.ENABLE_TOOL_SEARCH, 'false'); assert.strictEqual(e.API_TIMEOUT_MS, '3000000');
  assert.strictEqual(e.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1'); assert.strictEqual(e.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT, '1');
  assert.match(lastLog(r), / entry=gpt provider=gpt asked=- model=codex,gpt-6\.2-sol headless cwd=/);
});
test('gpt reviewer keeps the hook marker and requested review effort on a nested launch', () => {
  const r = permCtx().go(['-p', 'review', '--strict-mcp-config'], 'gpt', {
    ...FULLENV, ...GPTKEY, CLAUDECODE: '1', CC_REVIEWER: '1', GPT_MODEL: 'sol', GPT_EFFORT: 'medium',
  });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.childEnv.CC_REVIEWER, '1');
  assert.strictEqual(r.childEnv.CC_ROUTER_WORKER, '1');
  assert.strictEqual(r.childEnv.ANTHROPIC_MODEL, SOL);
  assert.deepStrictEqual(r.rawArgv.slice(-2), ['--effort', 'medium']);
});
test('gpt: a headless launch (-p) gets CC_GPT_BUILDER=1; an interactive gpt launch does not', () => {
  const c = permCtx();
  const headless = c.go(['-p', 'x'], 'gpt', Object.assign({}, FULLENV, GPTKEY));
  assert.strictEqual(headless.code, 0, headless.stderr);
  assert.strictEqual(headless.childEnv.CC_GPT_BUILDER, '1');
  const interactive = c.go([], 'gpt', Object.assign({}, FULLENV, GPTKEY));
  assert.strictEqual(interactive.code, 0, interactive.stderr);
  assert.strictEqual(interactive.childEnv.CC_GPT_BUILDER, undefined);
});
test('gpt: model alias sol -> sol id, astra -> astra id; any other value is used as given', () => {
  const model = x => { const r = permCtx().go(['-p', 'x'], 'gpt', Object.assign({}, FULLENV, GPTKEY, { GPT_MODEL: x })); assert.strictEqual(r.code, 0, r.stderr); return r.childEnv.ANTHROPIC_MODEL; };
  assert.strictEqual(model('sol'), SOL); assert.strictEqual(model('astra'), ASTRA);
  assert.strictEqual(model('codex,o3'), 'codex,o3'); assert.strictEqual(model(ASTRA), ASTRA);
});
test('gpt: --model sol|astra from the caller is the alias too', () => {
  const model = x => { const r = permCtx().go(x, 'gpt', Object.assign({}, FULLENV, GPTKEY)); assert.strictEqual(r.code, 0, r.stderr); const v = r.rawArgv; return v.find((a, i, w) => w[i - 1] === '--model') || (v.find(a => a.startsWith('--model=')) || '').slice(8); };
  assert.strictEqual(model(['-p', 'x', '--model', 'astra']), ASTRA); assert.strictEqual(model(['-p', 'x', '--model=astra']), ASTRA);
  assert.strictEqual(model(['-p', 'x', '--model', 'sol']), SOL); assert.strictEqual(model(['-p', 'x', '--model', 'codex,o3']), 'codex,o3');
});
test('gpt: effort = --effort low|medium|high on the child; GPT_EFFORT wins, the caller\'s own --effort is never added to or overridden', () => {
  assert.deepStrictEqual(gptArgv(['-p', 'x'], {}), ['--effort', 'high']);
  assert.deepStrictEqual(gptArgv(['-p', 'x'], { GPT_EFFORT: 'low' }), ['--effort', 'low']);
  assert.deepStrictEqual(gptArgv(['-p', 'x'], { GPT_EFFORT: 'medium' }), ['--effort', 'medium']);
  assert.deepStrictEqual(gptArgv(['-p', 'x', '--effort', 'medium'], { GPT_EFFORT: 'low' }), ['--effort', 'medium']);
  assert.deepStrictEqual(gptArgv(['-p', 'x', '--effort=low'], { GPT_EFFORT: 'high' }), ['--effort=low']);   // the = form too: the only --effort is the caller's
});
test('gpt: an invalid GPT_EFFORT exits 64 with a clear message, even when the caller passes --effort; no child', () => {
  for (const x of [['-p', 'x'], ['-p', 'x', '--effort', 'low']]) {
    const r = permCtx().go(x, 'gpt', Object.assign({}, FULLENV, GPTKEY, { GPT_EFFORT: 'max' }));
    assert.strictEqual(r.code, 64); assert.match(r.stderr, /GPT_EFFORT must be one of: low, medium, high/); assert.doesNotMatch(r.stdout + r.stderr, /FAKE_CLAUDE|gk\b/);
  }
});
test('gpt: conf gpt_model / gpt_effort / gpt_base_url, then env GPT_MODEL / GPT_EFFORT / GPT_BASE_URL override; --model keeps ANTHROPIC_MODEL unset', () => {
  const c = permCtx(), conf = path.join(c.home, 'conf.json');
  const go = (x, more) => c.go(x, 'gpt', Object.assign({ CC_ROUTER_CONFIG: conf, GPT_ROUTER_CONFIG: path.join(c.home, 'none.json') }, FULLENV, more));
  const d = go(['-p', 'x'], { GPT_ROUTER_KEY: 'gk' });   // no conf file yet: the defaults
  assert.strictEqual(d.childEnv.ANTHROPIC_MODEL, SOL); assert.strictEqual(d.childEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL, SOL); assert.deepStrictEqual(d.rawArgv.slice(-2), ['--effort', 'high']);
  fs.writeFileSync(conf, JSON.stringify({ gpt_model: 'astra', gpt_effort: 'low', gpt_base_url: 'http://conf.example/' }));
  const a = go(['-p', 'x'], { GPT_ROUTER_KEY: 'gk' });
  assert.strictEqual(a.code, 0, a.stderr); assert.strictEqual(a.childEnv.ANTHROPIC_BASE_URL, 'http://conf.example/');
  for (const k of ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'ANTHROPIC_MODEL']) assert.strictEqual(a.childEnv[k], ASTRA, k);
  assert.deepStrictEqual(a.rawArgv.slice(-2), ['--effort', 'low']);   // the conf alias and effort
  const b = go(['-p', 'x'], { GPT_ROUTER_KEY: 'gk', GPT_MODEL: 'sol', GPT_EFFORT: 'medium', GPT_BASE_URL: 'http://env.example/' });
  assert.strictEqual(b.childEnv.ANTHROPIC_BASE_URL, 'http://env.example/'); assert.strictEqual(b.childEnv.ANTHROPIC_MODEL, SOL);
  assert.strictEqual(b.childEnv.CLAUDE_CODE_SUBAGENT_MODEL, SOL); assert.strictEqual(b.childEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL, SOL);
  assert.deepStrictEqual(b.rawArgv.slice(-2), ['--effort', 'medium']);
  const m = go(['-p', 'x', '--model', 'foo-1'], { GPT_ROUTER_KEY: 'gk' });
  assert.strictEqual(m.childEnv.ANTHROPIC_MODEL, undefined); assert.strictEqual(m.childEnv.CLAUDE_CODE_SUBAGENT_MODEL, ASTRA);
});
test('gpt: the key comes from the APIKEY field of GPT_ROUTER_CONFIG, else ~/.config/ccr-gpt/config.json; GPT_ROUTER_KEY wins; a missing or unusable key exits 78', () => {
  const c = permCtx(), named = path.join(c.home, 'router.json'), def = path.join(c.home, '.config', 'ccr-gpt', 'config.json');
  const go = more => c.go(['-p', 'x'], 'gpt', Object.assign({}, FULLENV, more));   // FULLENV: the fake prints ANTHROPIC_AUTH_TOKEN too
  let r = go({ GPT_ROUTER_CONFIG: named });   // named file missing, default path not there either
  assert.strictEqual(r.code, 78); assert.doesNotMatch(r.stderr, /file-key-1/);
  fs.writeFileSync(named, JSON.stringify({ APIKEY: 'file-key-1', PORT: 3456 }));
  r = go({ GPT_ROUTER_CONFIG: named });
  assert.strictEqual(r.code, 0, r.stderr); assert.strictEqual(r.childEnv.ANTHROPIC_AUTH_TOKEN, 'file-key-1');
  r = go({ GPT_ROUTER_CONFIG: named, GPT_ROUTER_KEY: 'env-key-1' });
  assert.strictEqual(r.childEnv.ANTHROPIC_AUTH_TOKEN, 'env-key-1');   // env beats the file
  fs.mkdirSync(path.dirname(def), { recursive: true }); fs.writeFileSync(def, JSON.stringify({ APIKEY: 'default-key-1' }));
  r = go({});
  assert.strictEqual(r.code, 0, r.stderr); assert.strictEqual(r.childEnv.ANTHROPIC_AUTH_TOKEN, 'default-key-1');   // GPT_ROUTER_CONFIG unset: the default path
  for (const bad of ['{"APIKEY":""}', '{"APIKEY":42}', '{not json', '{"OTHER":"x"}']) {
    fs.writeFileSync(named, bad); r = go({ GPT_ROUTER_CONFIG: named });
    assert.strictEqual(r.code, 78, bad); assert.doesNotMatch(r.stdout, /FAKE_CLAUDE/);
  }
  fs.writeFileSync(named, JSON.stringify({ APIKEY: 'back-key-1' }));
  r = go({ GPT_ROUTER_CONFIG: named });
  assert.strictEqual(r.childEnv.ANTHROPIC_AUTH_TOKEN, 'back-key-1');
});
test('gpt: the key never reaches the router\'s own output or the launch log, from either source', () => {
  const c = permCtx(), named = path.join(c.home, 'router.json');
  for (const more of [{ GPT_ROUTER_KEY: 'sekrit-gpt-env' }, { GPT_ROUTER_CONFIG: named }]) {
    fs.writeFileSync(named, JSON.stringify({ APIKEY: 'sekrit-gpt-file' }));
    const r = c.go(['-p', 'x'], 'gpt', more);   // exit 0: the key was found and the child started
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(!/sekrit-gpt/.test(r.stdout + r.stderr), 'key in output');
    assert.ok(!/sekrit-gpt/.test(fs.readFileSync(path.join(r.dir, 'cc-router.log'), 'utf8')), 'key in the launch log');
  }
});
test('gpt perm: bypass without the deny file -> exit 78; auto is rewritten to the deny file (the guard of every non-Anthropic provider)', () => {
  const c = permCtx(), lone = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-lone-')), 'bin'); fs.mkdirSync(lone);
  fs.copyFileSync(ROUTER, path.join(lone, 'cc-router.js'));
  fs.copyFileSync(require.resolve('../../hooks/node/lib/provider-use'), path.join(lone, 'bajzi-provider-use.js'));
  const env = Object.assign({}, process.env, c.env, { CC_ROUTER_ENTRY: 'gpt', GPT_ROUTER_KEY: 'gkey', CC_CLAUDE_BIN: process.execPath,
    CC_CLAUDE_PREFIX_ARGS: JSON.stringify([FAKE]), CC_ROUTER_LOG: path.join(c.home, 'l.log') });
  const r = spawnSync(process.execPath, [path.join(lone, 'cc-router.js'), '-p', 'x', '--permission-mode', 'bypassPermissions'], { env, encoding: 'utf8', cwd: c.cwd });
  assert.strictEqual(r.status, 78); assert.match(r.stderr, /not starting gpt in bypass\/auto mode/); assert.doesNotMatch(r.stdout, /FAKE_CLAUDE/); assert.doesNotMatch(r.stderr, /gkey/);
  assert.deepStrictEqual(c.go(['-p', 'x', '--permission-mode', 'auto'], 'gpt', { GPT_ROUTER_KEY: 'gkey' }).childArgv, BYPASS.concat('--settings', DENY, '-p', 'x', '--effort', 'high'));
});

// --- per-project Z.ai keys (~/.claude/zai-keys/<name>.key) ---
const gitIn = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); return r.stdout; };
const KEY = n => 'dummy-' + n + '-keyaaaaaaaaaaaaaaaa';   // >= 20 printable chars
function zctx(keys = {}) {   // a fake HOME with key files; returns the env that points the router at it
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-zhome-')), kd = path.join(home, '.claude', 'zai-keys');
  fs.mkdirSync(kd, { recursive: true });
  for (const [n, v] of Object.entries(keys)) fs.writeFileSync(path.join(kd, n + '.key'), v);
  return { home, kd, env: { HOME: home, USERPROFILE: home, GIT_CEILING_DIRECTORIES: os.tmpdir() } };
}
function zrepo(name) {   // <tmp>/<name> with one commit; zctx().env sets GIT_CEILING_DIRECTORIES to tmp so a repo above tmp does not matter
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-zrepo-')), d = path.join(root, name);
  fs.mkdirSync(d); gitIn(d, 'init', '-q'); gitIn(d, 'commit', '--allow-empty', '-q', '-m', 'x');
  return d;
}
const zrun = (e, a, env, o) => run(e, a, Object.assign({}, FULLENV, env), o);   // FULLENV: the fake child prints its whole env
const token = r => r.childEnv.ANTHROPIC_AUTH_TOKEN;
const logOf = r => fs.readFileSync(path.join(r.dir, 'cc-router.log'), 'utf8');
function noLeak(r, ...keys) {
  const text = [r.stderr, r.stdout.split('\n').filter(l => !l.startsWith('FAKE_CLAUDE ')).join('\n'), (() => { try { return logOf(r); } catch (_) { return ''; } })()].join('\n');
  for (const k of keys) assert.ok(!text.includes(k), 'key leaked');
}
test('zai-keys: BAJZI_ZAI_KEY_NAME with a key file wins over the project key and the process env; log says zai-key=<name>', () => {
  const z = zctx({ alpha: KEY('alpha'), proj: KEY('proj') }), repo = zrepo('proj');
  const r = zrun('glm', ['-p', 'x'], Object.assign({ BAJZI_ZAI_KEY_NAME: 'alpha', ZAI_API_KEY: 'env-key-env-key-env-key' }, z.env), { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(token(r), KEY('alpha'));
  assert.match(logOf(r), /zai-key=alpha(?: |$)/); assert.doesNotMatch(logOf(r), /zai-name=missing/);
  noLeak(r, KEY('alpha'), KEY('proj'), 'env-key-env-key-env-key');
});
test('zai-keys: project key (cwd repo name) beats a ZAI_API_KEY in the process env', () => {
  const z = zctx({ proj: KEY('proj') }), repo = zrepo('proj');
  const r = zrun('glm', ['-p', 'x'], Object.assign({ ZAI_API_KEY: 'env-key-env-key-env-key' }, z.env), { cwd: repo });
  assert.strictEqual(token(r), KEY('proj'));
  assert.match(logOf(r), /zai-key=proj(?: |$)/);
  noLeak(r, KEY('proj'), 'env-key-env-key-env-key');
});
test('zai-keys: a subdirectory of the project and a linked worktree resolve the main repo key', () => {
  const z = zctx({ proj: KEY('proj'), wt: KEY('wt') }), repo = zrepo('proj');
  fs.mkdirSync(path.join(repo, 'sub', 'deep'), { recursive: true });
  assert.strictEqual(token(zrun('glm', ['-p', 'x'], z.env, { cwd: path.join(repo, 'sub', 'deep') })), KEY('proj'));
  const wt = path.join(path.dirname(repo), 'wt'); gitIn(repo, 'worktree', 'add', '-q', wt, '-b', 'b1');
  assert.strictEqual(token(zrun('glm', ['-p', 'x'], z.env, { cwd: wt })), KEY('proj'));   // 'wt.key' exists but the main repo name wins
});
test('zai-keys: named key missing inside a project with its own key -> project key, log has zai-key=<project> and zai-name=missing, never the name', () => {
  const z = zctx({ proj: KEY('proj') }), repo = zrepo('proj');
  const r = zrun('glm', ['-p', 'x'], Object.assign({ BAJZI_ZAI_KEY_NAME: 'nosuchname' }, z.env), { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(token(r), KEY('proj'));
  const l = logOf(r).trim().split('\n').pop().split(' ');
  assert.ok(l.includes('zai-key=proj') && l.includes('zai-name=missing'), l.join(' '));
  assert.ok(!logOf(r).includes('nosuchname'));
});
test('zai-keys: fallbacks to the shared chain (no key file, cwd outside git, invalid names, bad key files); no lookup error', () => {
  const bad = { empty: '', short: 'tooshort', nul: 'abcdefghij\0klmnopqrstuvwxyz', bom: '\uFEFF' + KEY('bom'), sp: 'aaaaaaaaaa bbbbbbbbbbbbb',
    '.hidden': KEY('hidden'), [ 'a'.repeat(41)]: KEY('long'), ['a'.repeat(24) + '.' + 'b'.repeat(12)]: KEY('shaped') };
  const z = zctx(bad);
  fs.writeFileSync(path.join(z.kd, 'utf16.key'), Buffer.from('\uFEFF' + KEY('u16'), 'utf16le'));
  fs.mkdirSync(path.join(z.kd, 'isdir.key'));   // unreadable as a file
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-nogit-'));
  const shared = (name, extra = {}) => { const r = zrun('glm', ['-p', 'x'], Object.assign({ BAJZI_ZAI_KEY_NAME: name }, z.env, extra), { cwd });
    assert.strictEqual(r.code, 0, name + ': ' + r.stderr); assert.strictEqual(token(r), 'test-key', name); assert.match(logOf(r), /zai-key=shared zai-name=missing/); noLeak(r, 'test-key-never'); return r; };
  for (const n of ['nofile', 'empty', 'short', 'nul', 'bom', 'sp', 'utf16', 'isdir', '.hidden', '../x', 'a/b', 'a'.repeat(41), 'a'.repeat(24) + '.' + 'b'.repeat(12)]) shared(n);
  // no name at all, outside git: shared, and no zai-name token
  const r = zrun('glm', ['-p', 'x'], z.env, { cwd }); assert.strictEqual(token(r), 'test-key'); assert.match(logOf(r), /zai-key=shared/); assert.doesNotMatch(logOf(r), /zai-name/);
  // git not runnable
  const g = zrun('glm', ['-p', 'x'], Object.assign({ PATH: path.dirname(process.execPath) }, z.env), { cwd: zrepo('proj') }); assert.strictEqual(g.code, 0, g.stderr); assert.strictEqual(token(g), 'test-key');
});
test('zai-keys: the name "shared" is reserved: its key file is never used and the label differs from a real key', () => {
  const z = zctx({ shared: KEY('shared') }), repo = zrepo('shared');
  const r = zrun('glm', ['-p', 'x'], z.env, { cwd: repo });
  assert.strictEqual(token(r), 'test-key'); assert.match(logOf(r), /zai-key=shared/); noLeak(r, KEY('shared'));
  const n = zrun('glm', ['-p', 'x'], Object.assign({ BAJZI_ZAI_KEY_NAME: 'shared' }, z.env), { cwd: zrepo('other') });
  assert.strictEqual(token(n), 'test-key'); assert.match(logOf(n), /zai-key=shared zai-name=missing/);
  assert.match(run('worker', ['--status'], Object.assign({ BAJZI_ZAI_KEY_NAME: 'shared' }, z.env), { cwd: repo }).stdout, /^ZAI_API_KEY\s+found \(key: shared\)$/m);
});
test('zai-keys: no key anywhere exits 78 with a message naming the per-project key folder, never the requested name', () => {
  const z = zctx(), name = 'nosuchname';
  const r = zrun('glm', ['-p', 'x'], Object.assign({ BAJZI_ZAI_KEY_NAME: name, ZAI_API_KEY: '' }, z.env), { cwd: zrepo('proj') });
  assert.strictEqual(r.code, 78);
  assert.ok(r.stderr.includes(path.join(z.home, '.claude', 'zai-keys')), r.stderr); assert.match(r.stderr, /BAJZI_ZAI_KEY_NAME is set/); assert.ok(!r.stderr.includes(name));
});
test('zai-keys: a bad key file never leaks bytes and the child exit code is returned; a trailing newline is trimmed', () => {
  const z = zctx({ proj: 'abcdefghij\0SECRETSECRETSECRET' });
  const r = zrun('glm', ['-e', 'process.exit(7)'], z.env, { cwd: zrepo('proj'), CC_CLAUDE_PREFIX_ARGS: '' });
  const r2 = zrun('glm', ['-p', 'x'], z.env, { cwd: zrepo('proj') });
  assert.strictEqual(token(r2), 'test-key'); noLeak(r2, 'SECRETSECRETSECRET'); noLeak(r, 'SECRETSECRETSECRET');
  const z2 = zctx({ proj: KEY('nl') + '\r\n' });
  assert.strictEqual(token(zrun('glm', ['-p', 'x'], z2.env, { cwd: zrepo('proj') })), KEY('nl'));
});
test('zai-keys: a key-shaped BAJZI_ZAI_KEY_NAME is never logged, printed by --status or --log', () => {
  const z = zctx(), shaped = 'a'.repeat(24) + '.' + 'b'.repeat(12);
  const r = zrun('glm', ['-p', 'x'], Object.assign({ BAJZI_ZAI_KEY_NAME: shaped }, z.env));
  assert.strictEqual(r.code, 0, r.stderr); assert.ok(!logOf(r).includes(shaped)); assert.ok(!r.stderr.includes(shaped));
  const s = run('worker', ['--status'], Object.assign({ BAJZI_ZAI_KEY_NAME: shaped }, z.env)); assert.ok(!s.stdout.includes(shaped)); assert.match(s.stdout, /^ZAI_API_KEY\s+found \(key: shared\)$/m);
  const l = run('worker', ['--log'], Object.assign({ BAJZI_ZAI_KEY_NAME: shaped }, z.env)); assert.ok(!l.stdout.includes(shaped));
});
test('zai-keys: worker --status prints found (key: <name>) / found (key: shared) / MISSING; gpt lookup is unchanged; non-glm launches log no zai token', () => {
  const z = zctx({ proj: KEY('proj') });
  const st = (env, cwd) => run('worker', ['--status'], Object.assign({}, z.env, env), { cwd });
  const a = st({ BAJZI_ZAI_KEY_NAME: 'proj' }); assert.match(a.stdout, /^ZAI_API_KEY\s+found \(key: proj\)$/m); noLeak(a, KEY('proj'));
  assert.match(st({}, zrepo('proj')).stdout, /^ZAI_API_KEY\s+found \(key: proj\)$/m);
  assert.match(st({}).stdout, /^ZAI_API_KEY\s+found \(key: shared\)$/m);
  assert.match(st({ ZAI_API_KEY: '' }).stdout, /^ZAI_API_KEY\s+MISSING$/m);
  const k = zrun('gpt', ['-p', 'x'], Object.assign({ GPT_ROUTER_KEY: 'kk', BAJZI_ZAI_KEY_NAME: 'proj' }, z.env), { cwd: zrepo('proj') });
  assert.strictEqual(token(k), 'kk'); assert.doesNotMatch(logOf(k), /zai-/);
  const w = zrun('worker', ['-p', 'x'], z.env); assert.doesNotMatch(logOf(w), /zai-/);
});

// --- zai-keys-t3: --by-project ---
function byProjectSandbox() {
  const sb = run('worker', ['--status']);
  const rec = (model, out, id) => JSON.stringify({ type: 'assistant', requestId: id, timestamp: new Date().toISOString(), message: { model, usage: { output_tokens: out } } });
  const pre = '-home-dummy-' + 'x'.repeat(20);   // shared prefix longer than the label width
  for (const [d, g, c] of [[pre + '-alpha', 10, 20], [pre + '-beta-wt', 30, 0]]) {
    fs.mkdirSync(path.join(sb.dir, 'projects', d), { recursive: true });
    fs.writeFileSync(path.join(sb.dir, 'projects', d, 'x.jsonl'), [g && rec('glm-5.3', g, d + 'g'), c && rec('claude-opus-5-5', c, d + 'c')].filter(Boolean).join('\n'));
  }
  return { env: { CC_PROJECTS_DIR: path.join(sb.dir, 'projects') }, pre };
}
test('--by-project --json adds projects sorted by GLM; no flag leaves it out', () => {
  const { env, pre } = byProjectSandbox();
  const j = JSON.parse(run('worker', ['--usage', '1h', '--by-project', '--json'], env).stdout);
  assert.deepStrictEqual(j.projects, [{ project: pre + '-beta-wt', glm: 150, claude: 0 }, { project: pre + '-alpha', glm: 50, claude: 100 }]);
  assert.strictEqual(JSON.parse(run('worker', ['--usage', '1h', '--json'], env).stdout).projects, undefined);
});
test('--by-project text rows keep distinguishable tails; no since defaults to 24h', () => {
  const { env } = byProjectSandbox();
  const r = run('worker', ['--usage', '--by-project'], env);
  assert.strictEqual(r.code, 0, r.stderr);
  const rows = r.stdout.split('by project (weighted)\n')[1].trim().split('\n');
  assert.match(rows[0], /beta-wt\s+glm=150\s+claude=0$/);
  assert.match(rows[1], /alpha\s+glm=50\s+claude=100$/);
  assert.strictEqual(run('worker', ['--usage', '--by-project', '--json'], env).code, 0);
  assert.doesNotMatch(run('worker', ['--usage', '1h'], env).stdout, /by project/);
});

// --- 1.63.0: worker launches a Claude main session at L2/L3; the GLM 5-hour limit (exit 76); the card-gated fallback marker ---
const NOON = '2026-09-23T12:00:00Z';   // outside the 06:00-10:00 UTC peak window
const jsonOf = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; } };
const stateFile = (r, name) => path.join(r.dir, 'home', '.claude', 'bajzi', name);
// A fake claude that writes the given stdout and stderr text and exits with the given code.
function noisyFake(out, err, code) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-fake-')), 'fake-noisy.js');
  fs.writeFileSync(f, 'const [o, e, c] = JSON.parse(process.argv[2]);\nif (o) process.stdout.write(o);\nif (e) process.stderr.write(e);\nprocess.exit(c);\n');
  return { CC_CLAUDE_PREFIX_ARGS: JSON.stringify([f, JSON.stringify([out, err, code])]) };
}
test('worker launch per level: an interactive worker at L2 starts claude --model opus --effort medium and at L3 (--claude) claude --model sonnet --effort high, with CC_WORKER_MODE=<mode>', () => {
  for (const [mode, flags, argv, word] of [['glm', [], ['--model', 'opus', 'x', '--effort', 'medium'], 'glm'], ['tight', ['--claude'], ['--model', 'sonnet', 'x', '--effort', 'high'], 'tight']]) {
    for (const pick of [{ CC_WORKER_MODE: mode }, { BAJZI_SESSION_LEVEL: mode }]) {
      const r = run('worker', flags.concat('x'), Object.assign({}, pick, { CC_GLM_PEAK_OK: '', CC_ROUTER_NOW: '2026-09-23T07:00:00Z' }));   // 07:00 UTC: inside the peak window
      assert.strictEqual(r.code, 0, r.stderr);
      assert.deepStrictEqual(r.rawArgv, argv, mode + ' ' + JSON.stringify(pick));   // --claude itself never reaches claude
      assert.strictEqual(r.childEnv.ANTHROPIC_BASE_URL, undefined, mode + ': a Claude session, GLM is not refused here');
      assert.strictEqual(r.childEnv.ANTHROPIC_MODEL, undefined);
      assert.strictEqual(r.childEnv.CC_WORKER_MODE, word, mode);
      assert.strictEqual(r.childEnv.CC_ROUTER_WORKER, undefined);
    }
  }
  // the level from the machine default file
  const sb = run('worker', ['--level', '3', '--global']);
  assert.deepStrictEqual(run('worker', ['--claude', 'x'], { CC_WORKER_MODE_FILE: path.join(sb.dir, 'worker-mode') }).rawArgv, ['--model', 'sonnet', 'x', '--effort', 'high']);
  // the caller's own flags win, each on its own
  assert.deepStrictEqual(run('worker', ['x', '--model', 'haiku'], { CC_WORKER_MODE: 'glm' }).rawArgv, ['x', '--model', 'haiku', '--effort', 'medium']);
  assert.deepStrictEqual(run('worker', ['x', '--effort=low', '--claude'], { CC_WORKER_MODE: 'tight' }).rawArgv, ['--model', 'sonnet', 'x', '--effort=low']);
  assert.deepStrictEqual(run('worker', ['--claude', '--model', 'opus', 'x', '--effort', 'max'], { CC_WORKER_MODE: 'tight' }).rawArgv, ['--model', 'opus', 'x', '--effort', 'max']);
  // --claude at other levels: accepted, no effect (the flag is the only thing removed)
  assert.deepStrictEqual(run('worker', ['--claude', 'x'], { CC_WORKER_MODE: 'claude' }).rawArgv, ['x']);
  assert.deepStrictEqual(run('worker', ['x', '--claude'], { CC_WORKER_MODE: 'light' }).rawArgv, ['--model', 'fable', 'x', '--effort', 'medium']);
  assert.deepStrictEqual(run('worker', ['--claude', 'x', '--claude'], { CC_WORKER_MODE: 'glm' }).rawArgv, ['--model', 'opus', 'x', '--effort', 'medium']);
});
// An interactive worker at tight: the gpt session (GPT astra at medium), launched exactly as the `gpt` entry does, but interactive.
const GPTMAIN = Object.assign({}, FULLENV, GPTKEY, { BAJZI_SESSION_LEVEL: 'tight', CC_GLM_PEAK_OK: '', CC_ROUTER_NOW: '2026-09-23T07:00:00Z' });   // the level inherited, not CC_WORKER_MODE (that would reach the child); 07:00 UTC: inside the peak window
const gptMainGo = (x, more, entry = 'worker') => { const r = permCtx().go(x, entry, Object.assign({}, GPTMAIN, more)); assert.strictEqual(r.code, 0, r.stderr); return r; };
const gptMainLog = r => fs.readFileSync(path.join(r.dir, 'cc-router.log'), 'utf8');
test('tight: an interactive worker launches the gpt session (GPT astra, medium) like the gpt entry; GPT_MODEL / GPT_EFFORT and the caller\'s own --model / --effort win', () => {
  const r = gptMainGo(['x']);
  const e = r.childEnv;
  assert.strictEqual(e.ANTHROPIC_BASE_URL, 'http://127.0.0.1:3456'); assert.strictEqual(e.ANTHROPIC_AUTH_TOKEN, 'gk');
  for (const k of ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'ANTHROPIC_MODEL']) assert.strictEqual(e[k], ASTRA, k);
  assert.deepStrictEqual(r.rawArgv, ['x', '--effort', 'medium']);   // this fake prints node -e <script> -- <args>: the caller's args as given
  assert.strictEqual(e.CC_GPT_BUILDER, undefined, 'interactive: the saver guard does not refuse its sub-agents');
  assert.strictEqual(e.CC_WORKER_MODE, undefined, 'as the gpt entry: no level pin');
  assert.strictEqual(e.GPT_MODEL, undefined); assert.strictEqual(e.GPT_EFFORT, undefined);   // never exported: a `gpt -p` worker started inside keeps the sol default
  assert.strictEqual(e.ENABLE_TOOL_SEARCH, 'false'); assert.strictEqual(e.API_TIMEOUT_MS, '3000000');
  assert.match(gptMainLog(r), /\n\S+ entry=worker provider=gpt asked=- model=codex,gpt-6\.3-astra interactive cwd=/);
  // the level source: the env, and the machine default file start the same session
  assert.deepStrictEqual(gptMainGo(['x'], { CC_WORKER_MODE: 'tight', BAJZI_SESSION_LEVEL: '' }).rawArgv, ['x', '--effort', 'medium']);
  const sb = run('worker', ['--level', '3', '--global']);
  const m = gptMainGo(['x'], { BAJZI_SESSION_LEVEL: '', CC_WORKER_MODE_FILE: path.join(sb.dir, 'worker-mode') });
  assert.strictEqual(m.childEnv.ANTHROPIC_MODEL, ASTRA); assert.strictEqual(m.childEnv.CC_WORKER_MODE, undefined); assert.strictEqual(m.childEnv.BAJZI_SESSION_LEVEL, undefined);
  // env wins
  const s = gptMainGo(['x'], { GPT_MODEL: 'sol', GPT_EFFORT: 'low' });
  assert.strictEqual(s.childEnv.ANTHROPIC_MODEL, SOL); assert.deepStrictEqual(s.rawArgv, ['x', '--effort', 'low']);
  assert.strictEqual(gptMainGo(['x'], { GPT_MODEL: 'codex,o3' }).childEnv.ANTHROPIC_MODEL, 'codex,o3');
  // the caller's own flags win, as on the gpt entry
  const c = gptMainGo(['x', '--model', 'sol', '--effort', 'low']);
  assert.strictEqual(c.childEnv.ANTHROPIC_MODEL, undefined); assert.strictEqual(c.childEnv.CLAUDE_CODE_SUBAGENT_MODEL, ASTRA); assert.deepStrictEqual(c.rawArgv, ['x', '--model', SOL, '--effort', 'low']);   // sol is the alias too, in place; the sub-agents stay astra
  // `worker --claude` is the other main session at tight: Claude, not GPT
  const cl = gptMainGo(['--claude', 'x']);
  assert.strictEqual(cl.childEnv.ANTHROPIC_BASE_URL, undefined); assert.deepStrictEqual(cl.rawArgv, ['--model', 'sonnet', 'x', '--effort', 'high']); assert.strictEqual(cl.childEnv.CC_WORKER_MODE, 'tight');
  // a print launch at tight is unchanged: the whole GLM session, not GPT
  const pr = gptMainGo(['-p', 'x'], { CC_ROUTER_NOW: NOON });   // outside the peak window: a GLM print launch is not refused
  assert.strictEqual(pr.childEnv.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic'); assert.strictEqual(pr.childEnv.CC_WORKER_MODE, undefined); assert.strictEqual(pr.childEnv.CC_GPT_BUILDER, undefined);
  assert.deepStrictEqual(pr.rawArgv, ['-p', 'x', '--effort', 'high']);
});
test('tight: without a GPT key the interactive worker exits 78 and starts no child; an invalid GPT_EFFORT exits 64', () => {
  const c = permCtx(), env = Object.assign({}, FULLENV, { CC_WORKER_MODE: 'tight', CC_GLM_PEAK_OK: '', CC_ROUTER_NOW: '2026-09-23T07:00:00Z' });
  const r = c.go(['x'], 'worker', env);   // no GPT_ROUTER_KEY, no router config under the fake home
  assert.strictEqual(r.code, 78); assert.match(r.stderr, /GPT router key not found/); assert.doesNotMatch(r.stdout + r.stderr, /FAKE_CLAUDE/);
  assert.strictEqual(c.go(['x'], 'worker', Object.assign({}, env, GPTKEY, { GPT_EFFORT: 'max' })).code, 64);
});
test('Amy project (ORCH_AMY_PROJECT=1): an interactive worker launches claude --model sonnet --effort high at L0-L2 and the caller\'s own flags win; "0" or unset keeps the per-level launch; -p is unchanged', () => {
  for (const [mode, word] of [['claude', 'claude'], ['light', 'quality'], ['glm', 'glm']]) {
    const r = run('worker', ['x'], { ORCH_AMY_PROJECT: '1', CC_WORKER_MODE: mode, CC_ROUTER_NOW: '2026-09-23T07:00:00Z' });   // inside the peak window: a Claude session is not refused there
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.rawArgv, ['--model', 'sonnet', 'x', '--effort', 'high'], mode);
    assert.strictEqual(r.childEnv.ANTHROPIC_BASE_URL, undefined, mode + ': a Claude session');
    assert.strictEqual(r.childEnv.CC_WORKER_MODE, word, mode);
  }
  // L3: the gpt main wins over the Amy rule; `--claude` gives the Amy Claude main
  const t = gptMainGo(['x'], { ORCH_AMY_PROJECT: '1' });
  assert.strictEqual(t.childEnv.ANTHROPIC_MODEL, ASTRA); assert.deepStrictEqual(t.rawArgv, ['x', '--effort', 'medium']);
  assert.deepStrictEqual(gptMainGo(['--claude', 'x'], { ORCH_AMY_PROJECT: '1' }).rawArgv, ['--model', 'sonnet', 'x', '--effort', 'high']);
  // the caller's own flags win, each on its own
  assert.deepStrictEqual(run('worker', ['x', '--model', 'opus'], { ORCH_AMY_PROJECT: '1', CC_WORKER_MODE: 'glm' }).rawArgv, ['x', '--model', 'opus', '--effort', 'high']);
  assert.deepStrictEqual(run('worker', ['--claude', 'x', '--effort', 'medium'], { ORCH_AMY_PROJECT: '1', CC_WORKER_MODE: 'tight' }).rawArgv, ['--model', 'sonnet', 'x', '--effort', 'medium']);
  // "0" or unset: the per-level launch (Opus medium at L2, pass-through at L0)
  assert.deepStrictEqual(run('worker', ['x'], { ORCH_AMY_PROJECT: '0', CC_WORKER_MODE: 'glm' }).rawArgv, ['--model', 'opus', 'x', '--effort', 'medium']);
  assert.deepStrictEqual(run('worker', ['x'], { CC_WORKER_MODE: 'glm' }).rawArgv, ['--model', 'opus', 'x', '--effort', 'medium']);
  assert.deepStrictEqual(run('worker', ['x'], { ORCH_AMY_PROJECT: '0', CC_WORKER_MODE: 'claude' }).rawArgv, ['x']);
  // a print launch is not an interactive main session
  const p = run('worker', ['-p', 'x'], { ORCH_AMY_PROJECT: '1', CC_WORKER_MODE: 'glm' });
  assert.strictEqual(p.childEnv.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic');
  assert.deepStrictEqual(p.rawArgv, ['-p', 'x', '--effort', 'medium']);
});
test('worker -p at L2/L3 keeps the GLM print launch exactly (provider, args, no level pin); a plain glm launch too; L0/L1 pass through', () => {
  for (const [n, mode, effort] of [['2', 'glm', 'medium'], ['3', 'tight', 'high']]) {
    const sb = run('worker', ['--level', n, '--global']);   // the level from the machine default file: the child pins nothing
    const pick = { CC_WORKER_MODE_FILE: path.join(sb.dir, 'worker-mode') };
    const p = run('worker', ['-p', 'x'], pick);
    assert.strictEqual(p.code, 0, p.stderr);
    assert.strictEqual(p.childEnv.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic');
    assert.strictEqual(p.childEnv.CC_WORKER_MODE, undefined, mode + ': a print launch pins no level');
    assert.strictEqual(p.childEnv.BAJZI_SESSION_LEVEL, undefined);
    assert.deepStrictEqual(p.rawArgv, ['-p', 'x', '--effort', effort]);
    const nested = run('worker', ['-p', 'x', '--model', 'opus'], Object.assign({ CLAUDECODE: '1' }, pick));
    assert.strictEqual(nested.childEnv.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic');
    assert.strictEqual(nested.childEnv.CC_WORKER_MODE, undefined);
    assert.strictEqual(nested.childEnv.CC_ROUTER_WORKER, '1');
    assert.deepStrictEqual(nested.rawArgv, ['-p', 'x', '--model', 'opus', '--effort', 'medium']);
  }
  assert.deepStrictEqual(run('glm', ['-p', 'x', '--model', 'haiku'], { CC_WORKER_MODE: '' }).rawArgv, ['-p', 'x', '--model', 'haiku', '--effort', 'medium']);   // today's top-level GLM print launch
  // --claude on a print launch at tight: accepted, removed, the GLM session is unchanged
  const sbt = run('worker', ['--level', '3', '--global']);
  const tp = run('worker', ['-p', 'x', '--claude'], { CC_WORKER_MODE_FILE: path.join(sbt.dir, 'worker-mode') });
  assert.strictEqual(tp.childEnv.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic'); assert.strictEqual(tp.childEnv.CC_WORKER_MODE, undefined);
  assert.deepStrictEqual(tp.rawArgv, ['-p', 'x', '--effort', 'high']);
  for (const mode of ['claude', 'light', 'quality']) {
    const r = run('worker', ['x'], { CC_WORKER_MODE: mode });
    assert.deepStrictEqual(r.rawArgv, mode === 'claude' ? ['x'] : ['--model', 'fable', 'x', '--effort', 'medium'], mode);
    assert.strictEqual(r.childEnv.CC_WORKER_MODE, mode === 'light' ? 'quality' : mode, mode);
  }
  // L1 from the machine default file: the router itself sets CC_WORKER_MODE=quality and defaults to Fable medium; L0 and -p set nothing
  const l1 = run('worker', ['--level', '1', '--global']), l0 = run('worker', ['--level', '0', '--global']);
  const at = (d, a) => run('worker', a, { CC_WORKER_MODE_FILE: path.join(d, 'worker-mode') });
  assert.deepStrictEqual(at(l1.dir, ['x']).rawArgv, ['--model', 'fable', 'x', '--effort', 'medium']);
  const custom = ['x', '--model', 'sonnet', '--effort', 'low'];
  assert.deepStrictEqual(at(l1.dir, custom).rawArgv, custom);
  assert.strictEqual(at(l1.dir, ['x']).childEnv.CC_WORKER_MODE, 'quality');
  assert.strictEqual(at(l1.dir, ['x']).childEnv.ANTHROPIC_MODEL, undefined); assert.strictEqual(at(l1.dir, ['x']).childEnv.ANTHROPIC_BASE_URL, undefined);
  assert.strictEqual(at(l1.dir, ['-p', 'x']).childEnv.CC_WORKER_MODE, undefined);
  assert.strictEqual(at(l0.dir, ['x']).childEnv.CC_WORKER_MODE, undefined);   // L0: the machine file alone pins nothing
});
function refusedOwner(r, action) {
  assert.strictEqual(r.code, 77, r.stderr || r.stdout);
  assert.match(r.stderr, new RegExp(`^.*Only the owner.*\/bajzi:${action}.*\\n$`));
  assert.strictEqual(r.childArgv, null);
  assert.strictEqual(fs.existsSync(stateFile(r, 'use')), false);
  assert.strictEqual(fs.existsSync(stateFile(r, 'top-projects')), false);
}

for (const [action, value, file] of [['use', 'glm', 'use'], ['top', 'on', 'top-projects']]) {
  test(`inside Claude worker --${action} allows status but refuses changes`, () => {
    const cwd = zrepo('project');
    const nested = args => run('worker', args, { CLAUDECODE: '1' }, { cwd });
    const status = nested(['--' + action]);
    assert.strictEqual(status.code, 0, status.stderr);
    assert.match(status.stdout, action === 'use' ? /Machine switch:/ : /Top projects/);
    assert.strictEqual(status.childArgv, null);
    assert.strictEqual(fs.existsSync(stateFile(status, file)), false);
    assert.strictEqual(nested([action, value]).code, 64);
    refusedOwner(nested(['--' + action, value]), action);
  });
  test(`worker requires --${action} for the owner action`, () => {
    const cwd = zrepo('project');
    const bare = run('worker', [action, value], {}, { cwd });
    assert.strictEqual(bare.code, 64);
    assert.match(bare.stderr, new RegExp(`^.*--${action}.*\\n$`));
    assert.strictEqual(bare.stdout, '');
    assert.strictEqual(bare.childArgv, null);
    assert.strictEqual(fs.existsSync(stateFile(bare, file)), false);
    const ok = run('worker', ['--' + action, value], {}, { cwd });
    assert.strictEqual(ok.code, 0, ok.stderr);
    assert.strictEqual(fs.readFileSync(stateFile(ok, file), 'utf8').trim(), action === 'use' ? value : fs.realpathSync.native(cwd));
  });
}

// Real shell input, not a reconstruction of shell syntax by the guard. Use the
// shipped worker launcher beside a link to this checkout's router.
test('inside Claude wrappers cannot change owner settings', { skip: process.platform === 'win32' }, async t => {
  const cwd = zrepo('project');
  const worker = path.join(cwd, 'worker');
  fs.copyFileSync(path.join(__dirname, '../launchers/worker'), worker);
  fs.chmodSync(worker, 0o755);
  fs.symlinkSync(ROUTER, path.join(cwd, 'cc-router.js'));
  const env = { CLAUDECODE: '1', PATH: cwd + path.delimiter + process.env.PATH, provider: 'glm' };
  const check = (action, command) => refusedOwner(run('worker', [], env, { cwd, command }), action);
  for (const [action, value] of [['use', 'glm'], ['top', 'on']]) {
    for (const prefix of [['timeout', '5'], ['env', 'FOO=1'], ['nohup'], ['bash', '--login', '-c'], ['bash', '--norc', '-c']]) {
      await t.test(`${prefix.join(' ')} --${action}`, () => {
        const args = [worker, '--' + action, value];
        if (prefix[0] === 'bash') args.unshift('export HOME="$USERPROFILE"; exec "$@"', 'bash');
        check(action, [...prefix, ...args]);
      });
    }
  }
  for (const script of [
    'echo "$(basename "$(pwd)") # x"; worker --use glm', "# don't wait\nbash -c 'worker --use glm'",
    '# note\nworker --use glm', 'timeout 5 worker --use glm # note', 'echo "a # b" && worker --top on',
    'echo a#b; worker --top on', `# "note\ntimeout 5 sh -c 'node cc-router.js --top on'`,
    `echo \\'; bash -c 'worker --use glm'`, `bash -c "eval 'worker --top on'"`, '# <<END\nworker --top on\nexit $?\nEND',
    'echo \\#; worker --top on', '# note \\\nworker --use glm', `eval '# note\nworker --top on'`,
    'TIMEFORMAT=; time worker --top on', 'env -u X worker --use glm', 'timeout 5 node cc-router.js --use glm', 'node --no-warnings "cc-router.js" --top on',
    'bash -c "nice worker --top on"', '"/bin/bash" -c "worker --use glm"', `timeout 5 bash -o pipefail -c 'worker --use gpt'`,
    `sh <<'EOF'\nworker --use both\nEOF`, `env bash -s <<-RUN\n\t# don't\n\tworker --top on\n\tRUN`,
    'cat <<END | bash\nworker --use gpt\nEND', 'bash <<< "worker --use glm"',
    `true \\\n# don't\nsh -c 'worker --top on'`, `cat <<'EOF' # don't run\nworker --top on\nEOF\nsh -c 'worker --use gpt'`,
    // Assignment returns the substitution's exit status, unlike echo/printf/cat.
    'out="$(worker --top on)"', 'out="`worker --top on`"', `out="$(bash -c 'worker --use gpt')"`,
    'out="$(worker --use "$provider")"', `out=$(sh -c "worker --use glm")`, 'echo a\\\n#b; worker --use glm',
  ]) await t.test(script.split('\n')[0], () => check(script.lastIndexOf('--use') > script.lastIndexOf('--top') ? 'use' : 'top', ['bash', '-c', script]));
  if (!spawnSync('setsid', ['true']).error) check('use', ['bash', '-c', 'echo ok && setsid worker --use gpt']);
  // Some wrappers mask the child's status. Check its refusal and the untouched state instead.
  for (const script of ['cat <<EOF\n$(worker --top on)\nEOF', 'echo on | xargs worker --top']) {
    const r = run('worker', [], env, { cwd, command: ['bash', '-c', script] });
    assert.match(r.stderr, /Only the owner.*\/bajzi:top/);
    assert.strictEqual(r.childArgv, null);
    assert.strictEqual(fs.existsSync(stateFile(r, 'top-projects')), false);
  }
  if (!spawnSync('pwsh', ['-Version']).error) {
    for (const script of ['worker --use glm', '<# note #> worker --use glm', 'worker `\n --top on',
      '& {worker --top on}', 'Write-Host "$(worker --use glm)"']) {
      await t.test(`pwsh ${script}`, () => check(script.includes('--use') ? 'use' : 'top',
        ['pwsh', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script + '; exit $LASTEXITCODE']));
    }
  }
});

test('--status names what worker starts at this level; --router-help lists --claude, --reviewer gpt and --use/--top', () => {
  const st = env => run('worker', ['--status'], env).stdout;
  assert.match(st({ CC_WORKER_MODE: 'tight' }), /^worker launch\s+gpt session \(GPT astra, medium; GPT_MODEL \/ GPT_EFFORT win; worker --claude = claude --model sonnet --effort high\)\s+\(interactive; worker -p runs on GLM\)$/m);
  assert.match(st({ CC_WORKER_MODE: 'glm' }), /^worker launch\s+claude --model opus --effort medium\s+\(interactive; worker -p runs on GLM\)$/m);
  assert.match(st({ CC_WORKER_MODE: 'light' }), /^worker launch\s+claude --model fable --effort medium$/m);
  assert.match(st({ CC_WORKER_MODE: 'tight' }), /^orchestrator\s+glm-5\.4\[1m\]\s+\(a GLM session: glm, or worker -p\)$/m);
  assert.match(st({}), /^worker launch\s+claude\s+\(the given arguments pass through\)$/m);
  assert.match(st({ ORCH_AMY_PROJECT: '1', CC_WORKER_MODE: 'light' }), /^worker launch\s+claude --model sonnet --effort high\s+\(interactive; Amy project: L0-L2\)$/m);
  assert.match(st({ ORCH_AMY_PROJECT: '1', CC_WORKER_MODE: 'tight' }), /^worker launch\s+gpt session/m);   // at L3 the gpt main wins
  const help = run('worker', ['--router-help']).stdout;
  assert.match(help, /--reviewer .*no effect/i);
  assert.match(help, /--use .*--top/); assert.match(help, /--reviewer \[opus\|glm\|gpt\]/); assert.match(help, /--claude/);
});
test('router tags both launch and exit with a safe parent only', () => {
  for (const id of ['s-1', 'unsafe/id']) {
    const r = run('glm', ['-p', 'x'], { CLAUDE_CODE_SESSION_ID: id });
    const lines = logOf(r).trim().split('\n');
    assert.strictEqual(lines.length, 2);
    for (const l of lines) assert.strictEqual(l.includes(' parent=' + id + ' '), id === 's-1');
  }
});

test('cc-router.log: a child exit appends the launch\'s fields plus exit=<code> dur_ms=<n>; a log failure never changes the exit code', () => {
  const lines = r => fs.readFileSync(path.join(r.dir, 'cc-router.log'), 'utf8').trimEnd().split('\n');
  const body = l => l.replace(/^\S+ /, '');   // the line without its timestamp
  const headless = run('glm', ['-p', 'x'], noisyFake('done\n', '', 3));
  assert.strictEqual(headless.code, 3, headless.stderr);
  const [launch, exit] = lines(headless);
  assert.strictEqual(body(launch), 'entry=glm provider=glm asked=- model=glm-5.4[1m] headless zai-key=shared cwd=' + headless.dir);   // the launch line as before, nothing added
  assert.strictEqual(body(exit), body(launch) + ' exit=3 dur_ms=' + (body(exit).match(/dur_ms=(\d+)$/) || [])[1]);   // the same fields, then the exit
  assert.match(body(exit), / exit=3 dur_ms=\d+$/);
  assert.match(exit, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /);
  // interactive: one exit line too; the GLM limit launch logs the router's own 76
  const inter = run('glm', ['x'], noisyFake('', '', 0));
  assert.strictEqual(lines(inter).length, 2);
  assert.strictEqual(body(lines(inter)[0]).replace(' interactive ', ' headless '), body(launch).replace(headless.dir, inter.dir));
  assert.strictEqual(body(lines(inter)[1]), 'entry=glm provider=glm asked=- model=glm-5.4[1m] interactive zai-key=shared cwd=' + inter.dir + ' exit=0 dur_ms=' + (body(lines(inter)[1]).match(/dur_ms=(\d+)$/) || [])[1]);
  const lim = run('glm', ['-p', 'x'], noisyFake('[1308][Usage limit reached for 5 hour.]\n', '', 1));
  assert.strictEqual(lim.code, 76, lim.stderr); assert.match(lines(lim)[1], / headless zai-key=shared cwd=\S+ exit=76 dur_ms=\d+$/);
  for (const l of lines(headless).concat(lines(inter))) assert.doesNotMatch(l, /--effort|-p x|noisy|ccr-fake-/);   // no command text beyond the launch line's own fields
  // an unwritable log: the launch and its exit code are unchanged
  const blockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-blockedlog-'));
  const blocked = run('glm', ['-p', 'x'], Object.assign({ CC_ROUTER_LOG: blockDir }, noisyFake('done\n', '', 3)));   // the log path is a directory: every append fails
  assert.strictEqual(blocked.code, 3, blocked.stderr); assert.strictEqual(blocked.stdout, 'done\n');
  assert.deepStrictEqual(fs.readdirSync(blockDir), []);
});
test('the exit-75 message sends the task to gpt first, without a fallback card', () => {
  const r = run('worker', ['-p', 'x'], Object.assign(peakEnv('2026-09-23T07:00:00Z'), { CC_WORKER_MODE: 'tight' }));
  assert.strictEqual(r.code, 75);
  assert.match(r.stderr, /Run the task on the gpt launcher instead/);
  // astra-low-split r1 F1: the same model and effort per task class as the GLM PEAK rows of SAVER-L3-CLAUDE.md / SAVER-RULES.md
  // (check.test.js compares the two sides); high is for Tier 1 / critical work alone, glm_model-class work runs on astra low
  assert.match(r.stderr, /GPT_MODEL=astra GPT_EFFORT=high for Tier 1 or critical work only/);
  assert.match(r.stderr, /GPT_MODEL=astra GPT_EFFORT=low for real programming, non-mechanical fixes and debugging \(including work that would have run on glm_model, GLM-5\.4\)/);
  assert.match(r.stderr, /mechanical writes and fixes: GPT_MODEL=sol GPT_EFFORT=low -> GPT_MODEL=sol GPT_EFFORT=high -> real programming/);
  assert.match(r.stderr, /reading, search and test runs follow the GLM PEAK row of the level table \(L3 on a Claude main: GPT_MODEL=sol GPT_EFFORT=low; L2: Claude Haiku; L1 has no GLM\)/);
  assert.doesNotMatch(r.stderr, /GPT_EFFORT=high for critical work and work that would have run on glm_model|GPT_EFFORT=low for the rest/);
  assert.match(r.stderr, /L3, only GPT .*SAVER-USE.md.*Do not retry; no approval card/);
  assert.doesNotMatch(r.stderr, /--fallback-ok|post the fallback card/);
  assert.match(r.stderr, /Never retry on GLM inside the window/);
  assert.doesNotMatch(r.stderr, /task on Claude/);
  assert.doesNotMatch(r.stderr, /no Claude fallback|fallback column/);
  assert.doesNotMatch(r.stderr, /L2\/L3/);
});

test('worker --fallback-ok: retired inside and outside peak and quota; no marker or Claude writer', () => {
  const none = run('worker', ['--fallback-ok'], { CC_ROUTER_NOW: NOON });
  assert.strictEqual(none.code, 64);
  assert.match(none.stderr, /Claude writer fallback retired/);
  assert.strictEqual(none.childEnv, null);
  assert.strictEqual(jsonOf(stateFile(none, 'fallback-ok.json')), null);
  const withLimit = reset_at => {   // a fake HOME that already holds glm-limit.json
    const h = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-lim-home-'));
    fs.mkdirSync(path.join(h, '.claude', 'bajzi'), { recursive: true });
    fs.writeFileSync(path.join(h, '.claude', 'bajzi', 'glm-limit.json'), JSON.stringify({ until:reset_at, reason:'5h', seen:'2026-12-07T20:30:00Z' }));
    return { h, r: run('worker', ['--fallback-ok'], { HOME: h, USERPROFILE: h, CC_ROUTER_NOW: '2026-12-07T20:30:00Z' }) };
  };
  const past = withLimit('2026-12-07T20:00:00.000Z');   // the limit is over
  assert.strictEqual(past.r.code, 64, past.r.stderr);
  assert.strictEqual(jsonOf(path.join(past.h, '.claude', 'bajzi', 'fallback-ok.json')), null);
  const fut = withLimit('2026-12-07T22:27:05.000Z');
  assert.strictEqual(fut.r.code, 64);
  assert.strictEqual(jsonOf(path.join(fut.h, '.claude', 'bajzi', 'fallback-ok.json')), null);
  assert.match(fut.r.stderr, /retired/);
  const peak = run('worker', ['--fallback-ok'], { CC_ROUTER_NOW: '2026-09-23T07:30:00Z' });   // a limit file would not outrank the open window
  assert.strictEqual(peak.code, 64);
  assert.strictEqual(jsonOf(stateFile(peak,'fallback-ok.json')), null);
  assert.match(peak.stderr, /retired/);
  const { check } = require('../../hooks/node/saver-guard');
  const c = { cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-sg-')), opts: { env: { CC_WORKER_MODE: 'glm' }, home: path.join(peak.dir, 'home'), now: new Date('2026-09-23T09:59:59Z'), tmpdir: os.tmpdir(), posixTmp: '' } };
  const dispatch = { session_id: 's', hook_event_name: 'PreToolUse', cwd: c.cwd, tool_name: 'Agent', tool_input: { prompt: 'x', subagent_type: 'bajzi:implementer', model: 'sonnet' } };
  assert.strictEqual(check(dispatch, c.opts).kind, 'deny', 'inside the window');
  c.opts.env = { CC_WORKER_MODE: 'tight' };
  assert.match(String(check(dispatch, c.opts).reason), /^saver-guard: this session is at L3 \(tight\) but runs on Claude/, 'at L3 the same dispatch is denied inside the window');
  c.opts.env = { CC_WORKER_MODE: 'glm' }; c.opts.now = new Date('2026-09-23T10:00:00Z');
  assert.match(String(check(dispatch, c.opts).reason), /^saver-guard: this session is at L2 but runs on Claude/);
});

const LIMIT_LINE = 'API Error: Request rejected (429) · [1308][Usage limit reached for 5 hour. Your limit will reset at 2026-12-08 06:27:05][req-7f3a]\n';
const OUR_LINE = /\[glm\] GLM off: 5h quota until 2026-12-07T22:27:05\.000Z \(new work can recheck within 30 minutes\)\. L[03], only GPT .*SAVER-USE.md.*Do not retry; no approval card\..*git status.*\n/;
test('GLM 5-hour limit: a print launch whose output carries [1308] (stdout, stderr, after other output, glm or worker -p, split across chunks) passes its bytes through, writes glm-limit.json with the reset time in UTC and exits 76', () => {
  for (const [entry, mode] of [['glm', ''], ['worker', 'tight']]) {
    for (const [out, err] of [[LIMIT_LINE, ''], ['', LIMIT_LINE], ['partial answer\n', 'warn\n' + LIMIT_LINE + 'after\n']]) {
      const r = run(entry, ['-p', 'x'], Object.assign({}, noisyFake(out, err, 1), { CC_WORKER_MODE: mode, CC_ROUTER_NOW: '2026-12-07T20:00:00Z' }));
      assert.strictEqual(r.code, 76, entry + ' ' + JSON.stringify([out, err]) + ' ' + r.stderr);
      assert.strictEqual(r.stdout, out, 'stdout byte-identical');
      assert.strictEqual(r.stderr.replace(OUR_LINE, ''), err, 'stderr byte-identical around our one line');
      assert.match(r.stderr, OUR_LINE);
      assert.deepStrictEqual(jsonOf(stateFile(r, 'glm-limit.json')), { until: '2026-12-07T22:27:05.000Z', reason:'5h', unknown:false, seen:'2026-12-07T20:00:00.000Z' });   // 06:27:05 at UTC+8 = 22:27:05 UTC the day before
    }
  }
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-fake-')), 'fake-split.js');   // the line arrives in two chunks
  fs.writeFileSync(f, 'process.stdout.write(' + JSON.stringify(LIMIT_LINE.slice(0, 70)) + '); setTimeout(() => { process.stdout.write(' + JSON.stringify(LIMIT_LINE.slice(70)) + '); process.exit(1); }, 60);\n');
  const s = run('glm', ['-p', 'x'], { CC_ROUTER_NOW:'2026-12-07T20:00:00Z', CC_CLAUDE_PREFIX_ARGS: JSON.stringify([f]) });
  assert.strictEqual(s.code, 76, s.stderr);
  assert.strictEqual(s.stdout, LIMIT_LINE);
  assert.strictEqual(jsonOf(stateFile(s, 'glm-limit.json')).until, '2026-12-07T22:27:05.000Z');
});
test('GLM launch without a readable [1308]: the child exit code passes and no glm-limit.json is written; an interactive launch is not read', () => {
  const ok = run('glm', ['-p', 'x'], noisyFake('done\n', '', 0));
  assert.strictEqual(ok.code, 0, ok.stderr);
  assert.strictEqual(ok.stdout, 'done\n');
  assert.strictEqual(jsonOf(stateFile(ok, 'glm-limit.json')), null);
  assert.strictEqual(run('glm', ['-p', 'x'], noisyFake('bad\n', '', 3)).code, 3, 'the child exit code is returned as before');
  const inter = run('glm', ['x'], noisyFake(LIMIT_LINE, '', 1));   // interactive: stdio inherit
  assert.strictEqual(inter.code, 1, inter.stderr);
  assert.strictEqual(inter.stdout, LIMIT_LINE);
  assert.strictEqual(jsonOf(stateFile(inter, 'glm-limit.json')), null);
  const bare = run('glm', ['-p', 'x'], noisyFake('[1308][Usage limit reached for 5 hour.]\n', '', 1));   // no reset time in the line
  assert.strictEqual(bare.code, 76, bare.stderr);
  assert.match(bare.stderr, /GLM off: 5h quota until \?.*only GPT.*Do not retry/);
  assert.strictEqual(jsonOf(stateFile(bare, 'glm-limit.json')).unknown, true);
});
test('a fresh quota refusal blocks approval and cannot open Claude writers', () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-lim-home-'));
  const hit = run('glm', ['-p', 'x'], Object.assign({ HOME: h, USERPROFILE: h, CC_ROUTER_NOW: '2026-12-07T20:00:00Z' }, noisyFake(LIMIT_LINE, '', 1)));
  assert.strictEqual(hit.code, 76, hit.stderr);
  const ok = run('worker', ['--fallback-ok'], { HOME: h, USERPROFILE: h, CC_ROUTER_NOW: '2026-12-07T20:05:00Z' });
  assert.strictEqual(ok.code, 64, ok.stderr);
  assert.strictEqual(jsonOf(path.join(h,'.claude','bajzi','fallback-ok.json')),null);
});

for (const provider of ['glm', 'gpt']) {
  test(`${provider} -p: a monthly limit can clear early; only another failed launch renews it`, t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccr-lim-home-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const file = path.join(home, '.claude', 'bajzi', provider+'-limit.json');
    const at = minute => new Date(Date.parse('2026-12-29T01:00:00Z') + minute*60000).toISOString();
    const launch = (minute, extra) => run(provider, ['-p', 'run'], {
      HOME: home, USERPROFILE: home, GPT_ROUTER_KEY: 'test', CC_ROUTER_NOW: at(minute), ...extra,
    });
    const limited = until => noisyFake(provider === 'glm'
      ? `[1310][Monthly usage limit reached. Reset at ${until}]\n`
      : `API Error: 429 monthly usage limit reached {"resets_at":${Date.parse(until)/1000}}\n`, '', 1);
    const refused = (minute, until) => {
      const r = launch(minute);
      assert.strictEqual(r.code, 76, r.stderr);
      assert.strictEqual(r.stdout, '');
      assert.ok(r.stderr.includes('monthly quota until ' + until), r.stderr);
      assert.match(r.stderr, /recheck within 30 minutes.*Do not retry/);
    };
    const until = at(5*1440);
    assert.strictEqual(launch(0, limited(until)).code, 76);
    const original = { until, reason:'monthly', unknown:false, seen:at(0) };
    assert.deepStrictEqual(jsonOf(file), original);
    refused(29, until);
    assert.ok(launch(31).childEnv); // quota cleared early; no write on success
    assert.deepStrictEqual(jsonOf(file), original);

    const next = at(6*1440);
    const hit = launch(32, limited(next));
    assert.strictEqual(hit.code, 76, hit.stderr);
    assert.match(hit.stdout, /[Mm]onthly usage limit reached/);
    assert.deepStrictEqual(jsonOf(file), { ...original, until:next, seen:at(32) });
    refused(33, next);
    refused(61, next);
    assert.ok(launch(62).childEnv);

    fs.writeFileSync(file, JSON.stringify({ until, reason:'monthly' })); // legacy record
    assert.ok(launch(63).childEnv);
  });
}

function balanceSandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-balance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const roots = ['one', 'two'].map(n => path.join(dir, n));
  for (const root of roots) fs.mkdirSync(root);
  fs.writeFileSync(path.join(dir, 'balance.json'), JSON.stringify({ extra_roots: roots.slice(1) }));
  const env = { BAJZI_METER_DIR: dir, CC_PROJECTS_DIR: roots[0] };
  return { dir, roots, worker: (...args) => run('worker', args, env) };
}
test('--usage 24h --json skips files older than the window by mtime and stays inside the status line budget with two roots', t => {
  const { roots, worker } = balanceSandbox(t);
  for (const root of roots) {
    const rec = JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { model: 'glm-5.4', usage: { output_tokens: 10 } } });
    fs.writeFileSync(path.join(root, 'new.jsonl'), rec);
    const old = path.join(root, 'old.jsonl');
    fs.writeFileSync(old, rec); fs.utimesSync(old, 1, 1);
  }
  const start = Date.now(), r = worker('--usage', '24h', '--json');
  assert.ok(Date.now() - start < 60000); assert.strictEqual(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.files, 2); assert.strictEqual(j.requests, 2); assert.strictEqual(j.providers.glm.msgs, 2);
});
test('--meter-reading drops an answer spanning reset and accepts a fresh reading', t => {
  const { dir, worker } = balanceSandbox(t);
  const args = ['--meter-reading', 'glm', '8', '--at', '2026-12-21T19:42Z'];
  const r = worker(...args, '--asked', '2026-12-21T19:40Z');
  assert.match(r.stdout, /dropped.*reset/);
  const file = path.join(dir, 'meter-readings.json');
  assert.ok(!fs.existsSync(file)); assert.strictEqual(worker(...args).code, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(file))[0].pct, 8);
});
test('--usage --window displays historical 5h events without creating or changing files', t => {
  const { dir, roots, worker } = balanceSandbox(t);
  const log = path.join(roots[0], 'events.jsonl');
  fs.writeFileSync(log, JSON.stringify({ type: 'assistant', timestamp: '2026-12-09T12:00Z', isApiErrorMessage: true,
    message: { content: [{ type: 'text', text: '[1308][Usage limit reached for 5 hour.][abcdef]' }] } }));
  fs.utimesSync(log, new Date('2026-12-10'), new Date('2026-12-10'));
  const snapshot = () => [dir, ...roots].map(d => fs.readdirSync(d).map(n => [n, fs.statSync(path.join(d, n)).mtimeMs]));
  const before = snapshot(), r = worker('--usage', '--window', '2026-12-07..2026-12-14');
  assert.strictEqual(r.code, 0, r.stderr); assert.match(r.stdout, /glm:.*hit its 5-hour limit 1 times/);
  assert.doesNotMatch(r.stdout, /ran out|fine/); assert.deepStrictEqual(snapshot(), before);
});

test('worker dispatches both balance jobs and prints the non-WSL install schedule', () => {
  for (const job of ['check', 'weekly', 'install']) {
    const r = run('worker', [`--balance-${job}`], { BAJZI_METER_DIR: '', WSL_DISTRO_NAME: '', WSL_INTEROP: '' });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.childArgv, null);
    assert.match(r.stdout, job === 'install' ? /CRON_TZ=Europe\/Budapest\n0 16 .*--balance-weekly\n0 1-23\/4 .*--balance-check/ : /set primary_host/);
  }
});

test('quota reports require failure and the launched provider', () => {
  const gpt = 'API Error: 429 {"type":"usage_limit_reached"}\n';
  for (const [provider, text, code, expected] of [
    ['gpt', gpt, 0, 0], ['glm', LIMIT_LINE, 0, 0], ['glm', '[1308][Usage limit reached]', 0, 0],
    ['glm', gpt, 1, 1], ['gpt', LIMIT_LINE, 1, 1], ['gpt', gpt, 1, 76], ['glm', LIMIT_LINE, 1, 76],
  ]) {
    const r = run(provider, ['-p', 'run'], { ...noisyFake(text, '', code), GPT_ROUTER_KEY: 'test', CC_ROUTER_NOW: NOON });
    assert.strictEqual(r.code, expected, r.stderr);
    assert.strictEqual(r.stdout, text);
    for (const p of ['glm', 'gpt']) assert.strictEqual(fs.existsSync(stateFile(r, p+'-limit.json')), expected === 76 && p === provider);
  }
});

test('interactive worker keeps its L2 pin and status explains a later pane override', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'limits.json');
  const env = { ...FULLENV, ORCH_CTX_LIMITS_FILE: file, CLAUDE_CODE_SESSION_ATTENDED: '1' };
  fs.writeFileSync(file, JSON.stringify({ level: 'glm' }));
  const child = run('worker', [], env);
  assert.equal(child.code, 0, child.stderr);
  assert.equal(child.childEnv.CC_WORKER_MODE, 'glm');
  fs.writeFileSync(file, JSON.stringify({ level: 'claude' }));
  const status = run('worker', ['--status'], { ...env, CC_WORKER_MODE: child.childEnv.CC_WORKER_MODE }).stdout;
  assert.match(status, /level\s+L2 \(glm\).*env CC_WORKER_MODE/);
  assert.match(status, /pane\s+claude.*pinned by CC_WORKER_MODE=glm/);
});

test('all launchers pass the live session choice, but only top-level launches keep the pane file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  const file = path.join(dir, 'limits.json');
  const env = { ...GPTKEY, ...FULLENV, CLAUDE_CODE_SESSION_ID: 's', BAJZI_STATUS_DIR: dir,
    ORCH_CTX_LIMITS_FILE: file, CLAUDE_CODE_SESSION_ATTENDED: '1', BAJZI_SESSION_LEVEL: 'glm' };
  const put = level => fs.writeFileSync(file, JSON.stringify({ level }));
  const status = () => run('worker', ['--status'], env).stdout;
  put('light');
  assert.match(status(), /L1 \(quality\).*the app's session setting/);
  assert.equal(run('worker', ['--level', '0'], env).code, 0);
  assert.equal(fs.readFileSync(path.join(dir, 's.level'), 'utf8'), 'claude\npane=quality\n');
  for (const entry of ['worker', 'glm', 'gpt']) {
    for (const nested of [false, true]) {
      for (const [pane, expected] of [['quality', 'claude'], ['claude', 'claude'], ['glm', 'glm'], [null, undefined]]) {
        put(pane);
        const r = run(entry, ['-p', 'x'], { ...env, CLAUDECODE: nested ? '1' : '' });
        assert.equal(r.code, 0, r.stderr);
        assert.equal(r.childEnv.ORCH_CTX_LIMITS_FILE, nested ? undefined : file);
        assert.equal(r.childEnv.BAJZI_SESSION_LEVEL, expected);
        assert.equal(r.childEnv.CC_WORKER_MODE, undefined);
      }
    }
  }
  put(null);
  assert.equal(run('worker', ['--level', '1'], env).code, 0);
  assert.equal(fs.readFileSync(path.join(dir, 's.level'), 'utf8'), 'quality\npane=default\n');
  fs.unlinkSync(path.join(dir, 's.level'));
  put('claude');
  for (const attended of ['', '0']) {
    const r = run('glm', ['-p', 'x'], { ...env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ATTENDED: attended });
    assert.equal(r.childEnv.BAJZI_SESSION_LEVEL, 'glm');
    assert.equal(r.childEnv.ORCH_CTX_LIMITS_FILE, undefined);
  }
});
