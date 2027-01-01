'use strict';
// Routing measurement report (design §3b/§3c; verdict runtime/results/routing-measurement-fable.md (b)/(c)).
// Pure node over two local logs, no LLM, no network, no command text and no paths in the output: it reads
// <project>/runtime/routing-violations.log (both writers: the guard's tab-separated lines and
// routing-counter.sh's space-separated lines) and ~/.claude/cc-router.log (one line per launch, one per
// child exit with exit= and dur_ms=), computes metrics M1-M8 and prints OK/WARN/FAIL per metric; per FAIL
// up to 3 evidence lines plus the static change row {rule, file, knob, change} the session copies onto an
// owner card. Exit 0 all OK, 1 any WARN, 2 any FAIL. M1 and M8 need the transcript walker, which
// cc-router.js does not export (its module body runs the router): both print their skip note instead.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const USAGE = 'usage: routing-report.js [--since 24h|7d|<ISO>] [--all-projects] [--out <file>]   (--selftest: canned payloads through the installed pre-tool.js)';
const L1 = new Set(['quality', 'light']);
const LIVE = new Set([...L1, 'glm', 'tight']);
const HAIKU = /^(?:claude-)?haiku(?:-\d.*)?(?:\[1m\])?$/i;   // the family shape saver-guard matches
// Fable (c): the static change row each FAIL carries onto an owner card.
const CHANGE = {
  M1: { rule: 'M1', file: 'bajzi/hooks/hooks.json + bajzi/hooks/node/pre-tool.js', knob: 'wiring', change: 'hook not wired or pre-tool crashing: run worker --routing-selftest' },
  M2: { rule: 'M2', file: 'bajzi/bin/cc-router.js', knob: 'launch env', change: 'set CC_WORKER_MODE for that level, or the session was not started via worker' },
  M3: { rule: 'M3', file: 'bajzi/hooks/node/saver-guard.js', knob: 'Tier 1 fix slice', change: 'fix the path that threw; the evidence names the tool and the first 80 chars' },
  M4: { rule: 'M4', file: 'bajzi/hooks/node/saver-guard.js', knob: 'allow list', change: 'a Claude-hosted dispatch the guard let through (the counter skips non-Anthropic hosts): allow the named agent+model pair only where the table says so, else fix the dispatch' },
  M5: { rule: 'M5', file: 'bajzi/hooks/node/saver-guard.js', knob: 'deny text', change: 'make that rule deny text actionable, or narrow the rule' },
  M6: { rule: 'M6', file: 'bajzi/hooks/node/saver-guard.js', knob: 'bulk() / pre-tool.js CHECKS row', change: 'the refusal-3 selftest case failed: the installed guard does not warn on a whole 400-line Read; check bulk() and the saver-guard row in pre-tool.js' },
  'M6+': { rule: 'M6', file: 'bajzi/hooks/node/saver-guard.js', knob: 'threshold / runner regex', change: 'warns too dense: tune the bulk() thresholds; top command words printed' },
  M7: { rule: 'M7', file: 'bajzi/skills/mode/SAVER-L1.md', knob: 'delegation', change: 'missing GPT (GLM if GPT off) at L1 or GLM/GPT at L3: check provider health (M7b) and the delegation table' },
};

// '24h' | '7d' | '12h' | any Date-parsable ISO string. Unparsable input = the 24h default.
function parseSince(raw, now) {
  if (!raw) return new Date(now.getTime() - 86400000);
  if (raw instanceof Date) return raw;
  const m = /^(\d+)(h|d)$/i.exec(String(raw).trim());
  if (m) return new Date(now.getTime() - Number(m[1]) * (m[2].toLowerCase() === 'h' ? 3600000 : 86400000));
  const d = new Date(raw);
  return isNaN(d.getTime()) ? new Date(now.getTime() - 86400000) : d;
}

// One parsed log line: {ts, raw, kv}. Both writers share the shape: an ISO stamp then key=value words;
// the guard separates them with tabs, the counter with spaces. A line without a parseable stamp or
// without key=value words is skipped (garbage never becomes a metric).
function parseLines(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const s = raw.trim();
    if (!s) continue;
    const tok = s.split(/[\t ]+/);
    const ts = new Date(tok[0]);
    if (isNaN(ts.getTime())) continue;
    const kv = {};
    let n = 0;
    for (let i = 1; i < tok.length; i++) {
      const e = tok[i].indexOf('=');
      if (e > 0) { kv[tok[i].slice(0, e)] = tok[i].slice(e + 1); n++; }
    }
    if (!n) continue;
    out.push({ ts, raw: s, kv });
  }
  return out;
}

// The whole report: {lines, worst}. lines = the printed text (one line per metric, evidence and card rows
// indented), worst = 0 all OK, 1 any WARN, 2 any FAIL. projects: roots whose runtime/routing-violations.log
// is read (a missing log is skipped); home: the .claude home (cc-router.log, session status dir). r3Probe:
// optional () => boolean, true when the refusal-3 rule is proven live (default: the selftest's warn cases
// through the installed pre-tool.js); it spawns node, so it runs only on the zero-warns path of M6.
function report({ since, projects, home, now, r3Probe } = {}) {
  now = now instanceof Date ? now : new Date();
  r3Probe = r3Probe || (() => runSelftest(SELFTEST.filter(c => c.want === 'warn')).failed === 0);
  const from = parseSince(since, now);
  const evs = [];
  for (const p of projects || []) {
    let text;
    try { text = fs.readFileSync(path.join(p, 'runtime', 'routing-violations.log'), 'utf8'); } catch { continue; }   // missing log: skipped
    for (const e of parseLines(text)) if (e.ts >= from) evs.push(e);
  }
  let rlog = [];
  try { rlog = parseLines(fs.readFileSync(path.join(home, '.claude', 'cc-router.log'), 'utf8')).filter(e => e.ts >= from); } catch { /* no launches logged yet */ }

  const lines = [`routing report since ${from.toISOString()} over ${(projects || []).length} project(s)`];
  let worst = 0;
  const row = (id, status, text, evidence, card) => {
    lines.push(`${id} ${status}  ${text}`);
    if (status === 'FAIL') {
      for (const e of (evidence || []).slice(0, 3)) lines.push('  ' + e);
      const c = card || CHANGE[id];
      if (c) lines.push(`  card: rule=${c.rule} file=${c.file} knob=${c.knob} change=${c.change}`);
      worst = 2;
    } else if (status === 'WARN') worst = Math.max(worst, 1);
  };

  const hb = evs.filter(e => e.kv.cause === 'heartbeat');

  row('M1', 'SKIP', 'M1 unavailable (the transcript walker is not exported)');

  const closed = hb.filter(e => LIVE.has(e.kv.level) && e.kv.host === 'anthropic' && e.kv.gate === 'closed');
  row('M2', closed.length ? 'FAIL' : 'OK', `closed-gate heartbeats at L1+ on Claude: n=${closed.length}`, closed.map(e => e.raw));

  const err = evs.filter(e => e.kv.cause === 'error');
  row('M3', err.length ? 'FAIL' : 'OK', `guard error lines (failed open): n=${err.length}`, err.map(e => e.raw));

  // M4: counter model= lines have no cause. At L1 the counter omits permitted pairs;
  // never forgive an unlabelled writer leak just because it used Opus or Haiku.
  const leaks = evs.filter(({ kv }) => {
    if (kv.cause || !kv.model) return false;
    if (kv.level === 'glm') return !HAIKU.test(kv.model);
    if (!L1.has(kv.level)) return kv.level === 'tight';
    if (kv.agent?.toLowerCase() === 'bajzi:reviewer' && kv.model.toLowerCase() === 'opus') return false;
    return !(['Explore', 'Plan', 'web-fetch'].includes(kv.agent) && HAIKU.test(kv.model));
  });
  row('M4', leaks.length ? 'FAIL' : 'OK', `counter violations (refusal-1 leak): n=${leaks.length}`, leaks.map(e => e.raw));

  // M5: deny loops: clusters of >=3 blocked lines of one sid+rule whose gaps stay <=10 min are one episode.
  const groups = new Map();
  for (const e of evs) {
    if (e.kv.cause !== 'blocked' || !e.kv.rule || !e.kv.sid) continue;
    const k = `${e.kv.sid}|${e.kv.rule}`;
    (groups.get(k) || groups.set(k, []).get(k)).push(e);
  }
  const episodes = [];
  for (const g of [...groups.values()].map(g => g.sort((a, b) => a.ts - b.ts))) {
    let c = [g[0]];
    for (let i = 1; i < g.length; i++) {
      if (g[i].ts - c[c.length - 1].ts <= 600000) c.push(g[i]);
      else { if (c.length >= 3) episodes.push(c); c = [g[i]]; }
    }
    if (c.length >= 3) episodes.push(c);
  }
  row('M5', episodes.length >= 3 ? 'FAIL' : episodes.length ? 'WARN' : 'OK',
    `deny-loop episodes (>=3 same sid+rule in 10 min): n=${episodes.length}`,
    episodes.map(c => c[0].raw));

  // M6: refusal-3 warns per line id, judged against the sessions that ran live (open gate, L1+, Claude
  // host): zero warns across >=3 such sessions means the rule is silently off, unless the selftest's warn
  // case still warns through the installed pre-tool.js (then zero warns = the main threads delegated);
  // >20 in one session, too dense.
  const warns = evs.filter(e => e.kv.cause === 'warn' && e.kv.rule === 'r3-bulk');
  const live = new Set(hb.filter(e => e.kv.gate === 'open' && LIVE.has(e.kv.level) && e.kv.host === 'anthropic' && e.kv.sid).map(e => e.kv.sid));
  const per = new Map();
  for (const w of warns) per.set(w.kv.sid, (per.get(w.kv.sid) || 0) + 1);
  const loud = [...per.entries()].find(([, n]) => n > 20);
  const words = {};
  for (const w of warns) { const k = w.kv.word || w.kv.line || '?'; words[k] = (words[k] || 0) + 1; }
  const top = Object.entries(words).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k}=${n}`).join(' ');
  if (!warns.length && live.size >= 3) {
    // zero warns is normal when the main threads behave: the rule is proven live only by the selftest
    let proven = false;
    try { proven = r3Probe(); } catch { /* a probe that throws proves nothing: the FAIL row, never a thrown report */ }
    if (proven) row('M6', 'OK', `refusal-3 warns=0 across ${live.size} live sessions (rule proven live by selftest)`);
    else row('M6', 'FAIL', `refusal-3 warns=0 across ${live.size} live sessions (the rule is silently off)`,
      [...live].slice(0, 3).map(sid => (hb.find(e => e.kv.sid === sid) || {}).raw).filter(Boolean), CHANGE.M6);
  }
  else if (loud) row('M6', 'WARN', `refusal-3 warns >20 in one session: sid=${loud[0]} n=${loud[1]}; top: ${top}`,
    warns.filter(w => w.kv.sid === loud[0]).map(w => w.raw), CHANGE['M6+']);
  else row('M6', 'OK', `refusal-3 warns=${warns.length} across ${live.size} live session(s)`);

  // M7: L1 needs GPT or a GLM launch made while GPT was off, even on a mixed L1/L3 day.
  const day = e => e.ts.toISOString().slice(0, 10);
  const launches = rlog.filter(e => e.kv.exit === undefined);
  const l1Days = new Set(launches.filter(({kv}) => kv.provider === 'gpt' || (kv.provider === 'glm' && kv.gpt === 'off')).map(day));
  const glmDays = new Set(launches.filter(e => e.kv.provider === 'glm').map(day));
  const required = new Map();
  for (const e of hb) {
    if (L1.has(e.kv.level) || (e.kv.level === 'tight' && !required.has(day(e)))) required.set(day(e), e);
  }
  const m7 = [...required].filter(([d, e]) => !l1Days.has(d) && (L1.has(e.kv.level) || !glmDays.has(d)));
  row('M7', m7.length ? 'FAIL' : 'OK', `days missing a launch (L1: gpt or glm with gpt off, L3: glm/gpt): n=${m7.length} of ${required.size}`,
    m7.map(([, e]) => e.raw));

  // M7b: launch exit health from the router log's exit lines (75 peak window, 76 quota, 77 owner switch).
  const exits = rlog.filter(e => e.kv.exit !== undefined).map(e => parseInt(e.kv.exit, 10) || 0);
  const badN = exits.filter(n => n !== 0).length;
  const peakN = exits.filter(n => n === 75 || n === 76 || n === 77).length;
  const share = exits.length ? Math.round((badN / exits.length) * 100) : 0;
  row('M7b', (exits.length && badN / exits.length > 0.3) || peakN >= 3 ? 'WARN' : 'OK',
    `launch exits: n=${exits.length} non-zero=${badN} (${share}%) exits75/76/77=${peakN}`);

  row('M8', 'INFO', 'Claude weighted share: run worker --usage --by-project (info only; no baseline until 7 days)');

  return { lines, worst };
}

// --- self-test (Fable (a) point 4): canned payloads as real child processes through the INSTALLED
// pre-tool.js (CLAUDE_PLUGIN_ROOT, else this script's own plugin root), each with its level's launch env
// and a temp project dir (real logs untouched). Deny = the envelope on stdout; allow = exit 0 without it;
// the warn case also checks the log line. ---
const SELFTEST = [
  { name: 'L1 Explore without a model denied', mode: 'light', want: 'deny', calls: [{ tool_name: 'Agent', tool_input: { subagent_type: 'Explore' } }] },
  { name: 'L1 web-fetch on haiku allowed', mode: 'light', want: 'allow', calls: [{ tool_name: 'Agent', tool_input: { subagent_type: 'web-fetch', model: 'haiku' } }] },
  { name: 'L1 plan-critic on fable allowed', mode: 'light', want: 'allow', calls: [{ tool_name: 'Agent', tool_input: { subagent_type: 'bajzi:plan-critic', model: 'fable' } }] },
  { name: 'L1 Explore on haiku allowed', mode: 'light', want: 'allow', calls: [{ tool_name: 'Agent', tool_input: { subagent_type: 'Explore', model: 'haiku' } }] },
  { name: 'L1 Opus reviewer allowed', mode: 'quality', want: 'allow', calls: [{ tool_name: 'Agent', tool_input: { subagent_type: 'bajzi:reviewer', model: 'opus' } }] },
  { name: 'L1 reviewer without a model denied', mode: 'quality', want: 'deny', calls: [{ tool_name: 'Agent', tool_input: { subagent_type: 'bajzi:reviewer' } }] },
  { name: 'L1 Sonnet reviewer denied', mode: 'quality', want: 'deny', calls: [{ tool_name: 'Agent', tool_input: { subagent_type: 'bajzi:reviewer', model: 'sonnet' } }] },
  { name: 'L2 Explore on haiku allowed', mode: 'glm', want: 'allow', calls: [{ tool_name: 'Agent', tool_input: { subagent_type: 'Explore', model: 'haiku' } }] },
  { name: 'L2 Explore on sonnet denied', mode: 'glm', want: 'deny', calls: [{ tool_name: 'Agent', tool_input: { subagent_type: 'Explore', model: 'sonnet' } }] },
  { name: 'L1 Edit of a .js denied', mode: 'light', want: 'deny', calls: [{ tool_name: 'Edit', tool_input: { file_path: '<proj>/app.js', old_string: 'a', new_string: 'b' } }] },
  { name: 'L1 whole Read of a 400-line file warned', mode: 'light', want: 'warn', calls: [{ tool_name: 'Read', tool_input: { file_path: '<proj>/big.js' } }] },
  { name: 'L0 external launch denied', mode: 'claude', want: 'deny', calls: [{ tool_name: 'Bash', tool_input: { command: 'gpt -p x' } }] },
  { name: 'L0 Claude helpers and edits allowed', mode: 'claude', want: 'allow', calls: [
    { tool_name: 'Agent', tool_input: { subagent_type: 'Explore' } },
    { tool_name: 'Edit', tool_input: { file_path: '<proj>/app.js', old_string: 'a', new_string: 'b' } }] },
];

function runSelftest(cases) {
  // CLAUDE_PLUGIN_ROOT wins, but only if it really holds the plugin (a dev checkout can point at the repo root): the
  // script's own plugin root is the fallback. The same shape as saver-guard's WORKER_FORMS lookup.
  const pretool = [process.env.CLAUDE_PLUGIN_ROOT, path.resolve(__dirname, '..')]   // own plugin root: one up from bin/
    .filter(Boolean).map(r => path.join(r, 'hooks', 'node', 'pre-tool.js'))
    .find(f => { try { return fs.statSync(f).isFile(); } catch { return false; } });
  const lines = [];
  if (!pretool) return { failed: 1, lines: ['FAIL selftest could not run: no pre-tool.js under CLAUDE_PLUGIN_ROOT or the plugin root'] };
  let failed = 0, proj, home;
  try {
    // inside the try: a temp dir that cannot be created is a FAIL line (so an M6 probe never throws)
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-selftest-'));
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-selftest-home-'));
    fs.mkdirSync(path.join(proj, 'runtime'));   // logLine never creates <project>/runtime/
    // lineCount() ignores files under 8 KB, so the 400 lines are padded past that threshold
    fs.writeFileSync(path.join(proj, 'big.js'), Array.from({ length: 400 }, (_, i) => `// line ${i} 0123456789abcdef\n`).join(''));
    const env = Object.assign({}, process.env, {
      HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: proj, BAJZI_STATUS_DIR: path.join(home, '.claude', 'bajzi', 'sessions'),
    });
    for (const k of ['ANTHROPIC_BASE_URL', 'BAJZI_HOME', 'BAJZI_SESSION_LEVEL', 'BAJZI_SANDBOX', 'CC_GPT_BUILDER',
      'ORCH_CTX_LIMITS_FILE', 'ORCH_CTX_LIMIT_TOKENS', 'ORCH_CTX_HARD_TOKENS']) delete env[k];
    for (const c of cases) {
      if (c.mode) env.CC_WORKER_MODE = c.mode; else delete env.CC_WORKER_MODE;
      let ok = true, note = '';
      c.calls.forEach((call, i) => {
        const ti = {};
        for (const [k, v] of Object.entries(call.tool_input)) ti[k] = typeof v === 'string' ? v.replace('<proj>', proj) : v;
        const payload = { session_id: `selftest${i + 1}`, cwd: proj, tool_name: call.tool_name, tool_input: ti };
        const r = spawnSync(process.execPath, [pretool], { input: JSON.stringify(payload), env, cwd: proj, encoding: 'utf8' });
        const denied = (r.stdout || '').includes('"permissionDecision":"deny"');
        if (c.want === 'deny' && !denied) { ok = false; note = 'was not denied' + (r.stderr ? '; stderr: ' + r.stderr.trim().slice(0, 120) : ''); }
        if (c.want !== 'deny' && denied) { ok = false; note = 'was denied: ' + String(r.stdout).slice(0, 160); }
      });
      if (ok && c.want === 'warn') {
        const log = fs.readFileSync(path.join(proj, 'runtime', 'routing-violations.log'), 'utf8');
        if (!log.split('\n').some(l => l.includes('\tcause=warn\t') && l.includes('\trule=r3-bulk\t') && /\tline=a(\t|$)/.test(l))) {
          ok = false; note = 'no cause=warn line in the temp log';
        }
      }
      lines.push(`${ok ? 'PASS' : 'FAIL'} ${c.name}${ok ? '' : `: ${note}`}`);
      if (!ok) failed++;
    }
  } catch (e) {
    lines.push(`FAIL selftest could not run: ${e && e.message}`);
    failed++;
  } finally {
    for (const d of [proj, home]) if (d) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* tmp */ } }
  }
  return { failed, lines };
}

// The CLI --selftest: every case, the lines printed, exit 0 or 2.
function selftest() {
  const { failed, lines } = runSelftest(SELFTEST);
  console.log(lines.join('\n'));
  process.exit(failed ? 2 : 0);
}

// --all-projects: the distinct cwd values of the session status records (<statusDir>/<sid>.event.json,
// session-signal.js writes cwd) plus the current cwd. A record without a usable cwd is skipped.
function discoverProjects(home) {
  const dir = process.env.BAJZI_STATUS_DIR || path.join(home, '.claude', 'bajzi', 'sessions');
  const out = new Set([process.cwd()]);
  let names;
  try { names = fs.readdirSync(dir); } catch { return [...out]; }
  for (const n of names) {
    if (!n.endsWith('.event.json')) continue;
    try {
      const cwd = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')).cwd;
      if (typeof cwd === 'string' && cwd) out.add(cwd);
    } catch { /* a half-written record: skip */ }
  }
  return [...out];
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--selftest') return selftest();
  let since = '', all = false, out = '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--since') since = args[++i] || '';
    else if (args[i] === '--all-projects') all = true;
    else if (args[i] === '--out') out = args[++i] || '';
    else { process.stderr.write(USAGE + '\n'); return process.exit(64); }
  }
  const home = process.env.BAJZI_HOME || os.homedir();
  const rep = report({ since, projects: all ? discoverProjects(home) : [process.cwd()], home, now: new Date() });
  const text = rep.lines.join('\n');
  console.log(text);
  if (out) { try { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, `${text}\n`); } catch { /* the copy is best-effort; the exit code still carries the verdict */ } }
  process.exit(rep.worst);
}

if (require.main === module) main();
module.exports = { report, parseLines, parseSince, runSelftest, SELFTEST };
