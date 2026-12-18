#!/usr/bin/env node
// cc-router.js - per-process model routing for Claude Code. No proxy, no daemon, no global settings.
// Entry points (thin shims next to this file set CC_ROUTER_ENTRY):
//   worker ...     follows the saver switch. Interactive (a main session): claude (L0) = plain Claude subscription;
//                  quality (L1, alias light) = Claude Fable at medium effort; caller flags win;
//                  glm (L2) = Claude main (claude --model opus --effort medium) with CC_WORKER_MODE=glm: GLM writes through `glm -p`;
//                  tight (L3) = the gpt session (GPT astra, medium; GPT_MODEL / GPT_EFFORT win). `worker --claude` at
//                  tight picks the Claude main instead (claude --model sonnet --effort high, CC_WORKER_MODE=tight); at other
//                  levels the flag is accepted and changes nothing. The caller's own --model / --effort always win.
//                  Amy project (ORCH_AMY_PROJECT=1, interactive): Sonnet high at L0-L2; at tight the gpt session.
//                  `worker -p ...` (print) is unchanged: at L2/L3 the whole child runs on GLM
//   glm ...        always GLM
//   kimi ...       always Kimi (KIMI_API_KEY, base URL and model from env / cc-router.json); never chosen by a level
//   gpt ...        always GPT through the local ccr-gpt router (key, base URL and model below); also the interactive worker launch at tight
//   ccr code ...   compatibility with the old claude-code-router launcher: always non-Claude
//                  (--model deepseek-* goes to DeepSeek, everything else to GLM)
//   split ...      L2 split session: Claude orchestrates, GLM writes (CC_WORKER_MODE=glm); OS sandbox on Linux
// In GLM mode the Claude aliases are remapped, so callers never change their arguments:
//   top-level (not launched from inside Claude Code): --model sonnet|opus and the main session -> glm_orchestrator_model
//   nested (CLAUDECODE set, e.g. a `glm -p` worker): --model sonnet|opus and the main session -> glm_model
//   both: sub-agents (CLAUDE_CODE_SUBAGENT_MODEL) -> glm_model      --model haiku -> glm_fast_model
// State (all under ~/.claude):  worker-mode (claude|quality|light|glm|tight)   cc-router.json (models)   cc-router.log
//   bajzi/sessions/<session_id>.level  the level of ONE session (--level/--set from inside it)
//   bajzi/glm-limit.json  the Z.ai 5-hour limit a print launch hit ({reset_at, seen})
//   bajzi/fallback-ok.json  the owner's approval of ONE GLM peak or limit episode ({until, reason, set}), written by --fallback-ok
//   bajzi/logs/kimi-errors.log  every failed Kimi launch (exit code, last 40 output lines)
// cc-router.log: one line per launch, and one per child exit = the same fields plus exit=<code> dur_ms=<n>
//   zai-keys/<name>.key  per-project Z.ai key (BAJZI_ZAI_KEY_NAME, else the project name), else the shared ZAI_API_KEY
// Exit codes (else the child's own): 64 usage error   73 a level or settings write failed   75 Z.ai peak-window refusal
//   76 the GLM 5-hour limit (a print launch whose output carried [1308])   78 missing API key or deny list   127 cannot start claude
'use strict';
const VERSION = '1.2.0';
const { spawn, spawnSync, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { StringDecoder } = require('node:string_decoder');

const DIR = path.join(os.homedir(), '.claude');
const MODE_FILE = process.env.CC_WORKER_MODE_FILE || path.join(DIR, 'worker-mode');
const CONF_FILE = process.env.CC_ROUTER_CONFIG || path.join(DIR, 'cc-router.json');
const ENV_FILE = path.join(DIR, 'cc-router.env');       // optional KEY=VALUE lines, keep it chmod 600
const LOG_FILE = process.env.CC_ROUTER_LOG || path.join(DIR, 'cc-router.log');
const LIMIT_FILE = path.join(DIR, 'bajzi', 'glm-limit.json');         // reset_at: when the GLM 5-hour limit ends
const FALLBACK_FILE = path.join(DIR, 'bajzi', 'fallback-ok.json');    // until: when the approved Claude fallback ends
const KIMI_ERRORS = path.join(DIR, 'bajzi', 'logs', 'kimi-errors.log');
const MODES = ['claude', 'quality', 'glm', 'tight'];            // L0..L3; 'glm' stays the L2 spelling
const LEVEL_OF = { claude: 0, quality: 1, light: 1, glm: 2, tight: 3 };
const GLM_MODES = ['glm', 'tight'];                            // L2/L3: `worker -p` runs the whole session on GLM; an interactive `worker` starts a main session (see the entry table above)
const DEFAULTS = { glm_orchestrator_model: 'glm-5.4[1m]', glm_orchestrator_effort: 'medium', glm_effort: 'medium', glm_model: 'glm-5.4[1m]', glm_fast_model: 'glm-5.3-flash' };
const entry = (process.env.CC_ROUTER_ENTRY || 'worker').toLowerCase();
let args = process.argv.slice(2);
const PRINT = args.includes('-p') || args.includes('--print');   // a headless launch
const insideClaude = !!process.env.CLAUDECODE;   // nested launch; read BEFORE the env scrub below deletes it

function die(msg, code) { process.stderr.write('[' + entry + '] ' + msg + '\n'); process.exit(code); }
function readConf(raw) { let o = null; try { o = JSON.parse(fs.readFileSync(CONF_FILE, 'utf8')); } catch (_) {} if (!o || typeof o !== 'object' || Array.isArray(o)) o = {}; return raw ? o : Object.assign({}, DEFAULTS, o); }   // raw: the file only, no defaults
function writeConf(c) { fs.mkdirSync(path.dirname(CONF_FILE), { recursive: true }); fs.writeFileSync(CONF_FILE, JSON.stringify(c, null, 2) + '\n'); }
// The GLM orchestrator effort default of the level: high while the level is tight, medium everywhere else. It reaches a top-level GLM
// launch (`glm -p`, `worker -p`); the Claude main session an interactive `worker` starts at L2/L3 takes its own model and effort (the
// worker entry below). Env GLM_ORCHESTRATOR_EFFORT or a cc-router.json value wins.
const l3EffortDefault = () => resolveMode().mode === 'tight' ? 'high' : 'medium';
function models() { const c = readConf(); if (!process.env.GLM_ORCHESTRATOR_EFFORT && !readConf(true).glm_orchestrator_effort) c.glm_orchestrator_effort = l3EffortDefault(); return { orch: process.env.GLM_ORCHESTRATOR_MODEL || c.glm_orchestrator_model, effort: process.env.GLM_ORCHESTRATOR_EFFORT || c.glm_orchestrator_effort, geffort: process.env.GLM_EFFORT || c.glm_effort, big: process.env.GLM_MODEL || c.glm_model, fast: process.env.GLM_FAST_MODEL || c.glm_fast_model }; }
// kimi: model and base URL = env, else cc-router.json, else the default. Unverified until the live test.
function kimiModel() { return process.env.KIMI_MODEL || readConf(true).kimi_model || 'kimi-k3'; }
function kimiBase() { return process.env.KIMI_BASE_URL || readConf(true).kimi_base_url || 'https://api.kimi.ai/coding/'; }
// gpt: the local ccr-gpt router. Model, effort and base URL = env, else cc-router.json, else the default. `sol` and `astra` are
// aliases of the two router ids; any other model value is used as given. The effort reaches the child as `--effort` (the router
// turns it into the GPT reasoning effort) unless the caller passes its own. An interactive worker launch at tight (gptMain) is the
// L3 main session: its defaults are astra at medium instead of sol at high. They are never exported: a `gpt -p` worker started
// from inside that session keeps the sol default.
const GPT_MODELS = { sol: 'codex,gpt-6.2-sol', astra: 'codex,gpt-6.3-astra' };
const GPT_EFFORTS = ['low', 'medium', 'high'];
let gptMain = false;
function gptModel() { const m = process.env.GPT_MODEL || readConf(true).gpt_model || (gptMain ? 'astra' : 'sol'); return GPT_MODELS[m] || m; }
function gptEffort() {
  const e = process.env.GPT_EFFORT || readConf(true).gpt_effort || (gptMain ? 'medium' : 'high');
  if (!GPT_EFFORTS.includes(e)) die('GPT_EFFORT must be one of: ' + GPT_EFFORTS.join(', ') + ' (GPT_EFFORT or the gpt_effort value of ' + CONF_FILE + ')', 64);
  return e;
}
function gptBase() { return process.env.GPT_BASE_URL || readConf(true).gpt_base_url || 'http://127.0.0.1:3456'; }
const gptConfigFile = () => process.env.GPT_ROUTER_CONFIG || path.join(os.homedir(), '.config', 'ccr-gpt', 'config.json');
// 1. GPT_ROUTER_KEY through secret()  2. the APIKEY field of the router's own config. '' when absent; never printed or logged.
function gptKey() {
  const k = secret('GPT_ROUTER_KEY'); if (k) return k;
  try { const a = JSON.parse(fs.readFileSync(gptConfigFile(), 'utf8')).APIKEY; return typeof a === 'string' ? a.trim() : ''; } catch (_) { return ''; }
}
function glmMain(m) { return insideClaude ? m.big : m.orch; }   // the opus/sonnet aliases and the default main model
// Per-session level (spec §6.1): <status dir>/<session_id>.level, written by --level/--set from inside a
// Claude session (CLAUDE_CODE_SESSION_ID). KEEP IN SYNC with hooks/node/lib/session-status.js (SAFE_ID,
// statusDir): this file is installed alone into ~/.local/bin, so it cannot require that lib.
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const STATUS_DIR = process.env.BAJZI_STATUS_DIR || path.join(process.env.BAJZI_HOME || os.homedir(), '.claude', 'bajzi', 'sessions');
const SID = SAFE_ID.test(process.env.CLAUDE_CODE_SESSION_ID || '') ? process.env.CLAUDE_CODE_SESSION_ID : '';   // unsafe id = no session
const SESSION_FILE = SID ? path.join(STATUS_DIR, SID + '.level') : '';
// The hooks' read (lib-saver-level.sh): first line, one leading BOM dropped, every ASCII whitespace removed, lowercased.
function readWord(p) {
  try { return fs.readFileSync(p, 'utf8').split('\n')[0].replace(/^\uFEFF/, '').replace(/[ \t\n\v\f\r]/g, '').toLowerCase(); } catch (_) { return ''; }
}
// CC_WORKER_MODE > the session level file > BAJZI_SESSION_LEVEL (inherited from a parent session) > <cwd>/runtime/worker-mode (repo default) > worker-mode > claude. An unknown word in a file or in BAJZI_SESSION_LEVEL reads as claude.
function canonicalMode(word) { return word === 'light' || word === '1' ? 'quality' : word; }
function resolveMode() {
  const e = (process.env.CC_WORKER_MODE || '').trim().toLowerCase();
  if (e) { if (!MODES.includes(canonicalMode(e))) die('CC_WORKER_MODE must be one of: ' + MODES.concat('light').join(', '), 64); return { mode: canonicalMode(e), src: 'env CC_WORKER_MODE' }; }
  const s = canonicalMode(SESSION_FILE ? readWord(SESSION_FILE) : '');
  if (s) return { mode: MODES.includes(s) ? s : 'claude', src: 'session ' + SID };
  const i = canonicalMode((process.env.BAJZI_SESSION_LEVEL || '').replace(/[ \t\n\v\f\r]/g, '').toLowerCase());
  if (i) return { mode: MODES.includes(i) ? i : 'claude', src: 'session (inherited)' };
  // ponytail: Bash children get no CLAUDE_PROJECT_DIR, so the repo default is read at process.cwd(); after a `cd` into a subfolder with its own runtime/worker-mode this differs from the hooks' project-root read. Pass the project dir in if Claude Code ever exports it.
  const rf = path.join(process.cwd(), 'runtime', 'worker-mode');
  const r = canonicalMode(readWord(rf));
  if (r) return { mode: MODES.includes(r) ? r : 'claude', src: 'repo default ' + rf };
  const f = canonicalMode(readWord(MODE_FILE));
  if (f) return { mode: MODES.includes(f) ? f : 'claude', src: 'machine default ' + MODE_FILE };
  return { mode: 'claude', src: 'none' };
}
function readMode() { return resolveMode().mode; }
// --level/--set: the session file when inside a session, else (or with --global) worker-mode. Atomic: tmp + rename.
const NOSWITCH = ' The level does not switch the provider of a session that is already running: a GLM session starts with glm.';
function atomicWrite(target, text) {
  const tmp = target + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  let created = false;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, text, { flag: 'wx' }); created = true;
    fs.renameSync(tmp, target);
  } catch (e) {
    if (created) { try { fs.unlinkSync(tmp); } catch (_) {} }
    die('cannot write ' + target + ': ' + e.message, 73);
  }
}
function writeLevel(name) {
  const target = args.includes('--global') || !SESSION_FILE ? MODE_FILE : SESSION_FILE;
  atomicWrite(target, name + '\n');
  const n = LEVEL_OF[name];
  if (target === SESSION_FILE) console.log('worker mode = ' + name + '   level L' + n + ' for this session (' + SID + '); other sessions unchanged. Use --level N --global for the machine default.' + NOSWITCH);
  else console.log('worker mode = ' + name + '   level L' + n + ' (' + name + '), machine default (' + MODE_FILE + '); running sessions that set their own level keep it.' + NOSWITCH);
}
// Review provider (opus|kimi|glm|gpt): the session file <STATUS_DIR>/<sid>.reviewer, else conf `reviewer`, else opus.
const REVIEWERS = ['opus', 'kimi', 'glm', 'gpt'];
function resolveReviewer() {
  const s = SID ? readWord(path.join(STATUS_DIR, SID + '.reviewer')) : '';
  if (REVIEWERS.includes(s)) return { value: s, src: 'session ' + SID };
  const c = String(readConf(true).reviewer || '').toLowerCase();
  if (REVIEWERS.includes(c)) return { value: c, src: 'global ' + CONF_FILE };
  return { value: 'opus', src: 'default' };
}
function writeReviewer(v) {
  if (SID && !args.includes('--global')) {
    const target = path.join(STATUS_DIR, SID + '.reviewer');
    atomicWrite(target, v + '\n');
    console.log('reviewer = ' + v + ' for this session (' + SID + '); use --global for the machine default.');
  } else {
    const raw = readConf(true); raw.reviewer = v; writeConf(raw);
    console.log('reviewer = ' + v + ' (global, ' + CONF_FILE + ')');
  }
}
function secret(name) {   // 1. process env  2. Windows: User env in the registry (covers already-open apps)  3. ~/.claude/cc-router.env
  if (process.env[name]) return process.env[name];
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const m = out.match(/REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m); if (m) return m[1];
    } catch (_) {}
  }
  try {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*["']?(.*?)["']?\s*$/); if (m && m[1] === name && m[2]) return m[2];
    }
  } catch (_) {}
  return '';
}
// ZAI_API_KEY (plan D1-D8): 1. BAJZI_ZAI_KEY_NAME  2. the project name (main repo of cwd)  3. secret() chain. Returns {key, source, missing}; never throws, never echoes a name or key.
const ZAI_KEYS_DIR = path.join(DIR, 'zai-keys');
function zaiName(n) { return typeof n === 'string' && n !== 'shared' &&   // 'shared' labels the fallback chain, so it is reserved
    /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,39}$/.test(n) && !/[A-Za-z0-9]{20,}\.[A-Za-z0-9]{10,}/.test(n) ? n : ''; }
function zaiFile(n) {   // latin1 + ASCII-only trim: a BOM, UTF-16 or NUL byte stays in the text and fails the printable check (D7)
  if (!zaiName(n)) return '';
  try { const k = fs.readFileSync(path.join(ZAI_KEYS_DIR, n + '.key'), 'latin1').replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, ''); return /^[\x21-\x7E]{20,256}$/.test(k) ? k : ''; } catch (_) { return ''; }
}
function projectName() {
  try {
    const out = execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], cwd: process.cwd() }).trim();
    return out ? path.basename(path.dirname(path.resolve(process.cwd(), out))) : '';
  } catch (_) { return ''; }
}
function zaiKey() {
  const named = process.env.BAJZI_ZAI_KEY_NAME || '';
  let k = named ? zaiFile(named) : '';
  if (k) return { key: k, source: named, missing: false };
  const p = projectName(); k = p ? zaiFile(p) : '';
  if (k) return { key: k, source: p, missing: !!named };
  return { key: secret('ZAI_API_KEY'), source: 'shared', missing: !!named };
}
function modelArg(a) { const i = a.indexOf('--model'); if (i >= 0 && a[i + 1]) return a[i + 1]; const j = a.find(x => x.startsWith('--model=')); return j ? j.slice(8) : ''; }
function effective(provider, req) {
  if (provider === 'claude') return req || '(session default)';
  if (provider === 'deepseek') return req || 'deepseek-v4-pro';
  if (provider === 'kimi') return req || kimiModel();
  if (provider === 'gpt') return req || gptModel();
  const m = models(), r = (req || '').toLowerCase().replace(/\[.*$/, '');
  if (!r || r === 'sonnet' || r === 'opus') return glmMain(m); if (r === 'haiku') return m.fast; return req;
}
// The launch line's fields (no timestamp): logged at the launch, and again at the child's exit with exit= and dur_ms= added.
// Never a command, a prompt or a key; a log failure never changes what the launch does.
function launchFields(provider, req, extra) {
  const headless = args.includes('-p') || args.includes('--print');
  return ['entry=' + entry, 'provider=' + provider, 'asked=' + (req || '-'), 'model=' + effective(provider, req),
    headless ? 'headless' : 'interactive'].concat(extra || [], 'cwd=' + process.cwd());
}
function appendLog(fields) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    try { if (fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch (_) {}
    fs.appendFileSync(LOG_FILE, [new Date().toISOString()].concat(fields).join(' ') + '\n');
  } catch (_) {}
}
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const okModel = s => /^[A-Za-z0-9._:\[\]-]{2,64}$/.test(s || '');

// --- usage report: approximates how many tokens went to GLM/Z.ai instead of Anthropic,
// by scanning Claude Code's own local transcripts. Zero LLM calls. ---
const USAGE_HELP = 'usage: worker --usage [since] [--until <t>] [--window A..B] [--by-project] [--json]   since: 24h | 30m | 8h | 2d | today | 2026-09-21 | 2026-09-21T18:00 (default 24h)   --until <t>: exclusive upper bound; relative forms (2h) mean that long ago   --by-project: after the summary, one row per transcript project folder with weighted GLM and Claude tokens (worktree folders are separate rows); --json adds a projects array';
function parseSince(raw) {
  const now = new Date();
  if (!raw) raw = '24h';
  let m = /^(\d+)(m|h|d)$/i.exec(raw);
  if (m) {
    const n = parseInt(m[1], 10), unit = m[2].toLowerCase();
    const ms = unit === 'm' ? n * 60000 : unit === 'h' ? n * 3600000 : n * 86400000;
    return new Date(now.getTime() - ms);
  }
  if (/^today$/i.test(raw)) return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}
function fmtLocal(d) {
  const p2 = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + 'T' + p2(d.getHours()) + ':' + p2(d.getMinutes());
}
function fmtInt(n) { return Math.round(n).toLocaleString('en-US'); }
function padR(s, w) { s = String(s); return s.length >= w ? s : s + ' '.repeat(w - s.length); }
function padL(s, w) { s = String(s); return s.length >= w ? s : ' '.repeat(w - s.length) + s; }
function usageBucket(model) {
  const m = (model || '').toLowerCase();
  if (m.startsWith('claude')) return 'anthropic';
  if (m.startsWith('glm') || m.includes('deepseek')) return 'glm';
  return 'other';
}
const NAME_W = 26, MAX_ROWS = 8;   // 26 fits "claude-haiku-4-5-20251001"; 8 rows keeps the table within the 12-line budget
function fitName(s) { s = String(s); return s.length > NAME_W ? s.slice(0, NAME_W - 1) + '…' : s; }
function usageWeighted(u) { return u.input * 1 + u.cache_create * 1.25 + u.cache_read * 0.1 + u.output * 5; }
function listJsonl(dir) {
  let out = [], entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(listJsonl(p));
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}
function collectUsage(roots, since, until) {
  let files = 0;
  const dedup = new Map();
  for (const root of roots) for (const f of listJsonl(root)) {
    try { if (fs.statSync(f).mtimeMs < +since) continue; } catch { continue; }
    files++;
    let text; try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    for (const line of text.split('\n')) {
      const s = line.trim(); if (!s) continue;
      let obj; try { obj = JSON.parse(s); } catch (_) { continue; }
      if (!obj || obj.type !== 'assistant') continue;
      const msg = obj.message;
      if (!msg || typeof msg.usage !== 'object' || msg.usage === null) continue;
      if (typeof obj.timestamp !== 'string') continue;
      const t = new Date(obj.timestamp);
      if (isNaN(t.getTime()) || t < since || (until && t >= until)) continue;
      const u = msg.usage;
      const key = obj.requestId || msg.id || obj.uuid || Symbol('line');
      dedup.set(key, {
        model: msg.model || '(unknown)',
        input: Number(u.input_tokens) || 0,
        cache_create: Number(u.cache_creation_input_tokens) || 0,
        cache_read: Number(u.cache_read_input_tokens) || 0,
        output: Number(u.output_tokens) || 0,
        project: path.relative(root, f).split(path.sep)[0],
      });
    }
  }
  return { files, entries: [...dedup.values()] };
}
function usageModels(entries) {
  const models = Object.create(null);   // null prototype: a model literally named "constructor"/"__proto__" must not be dropped
  for (const e of entries) {
    const m = models[e.model] || (models[e.model] = { reqs: 0, input: 0, cache_create: 0, cache_read: 0, output: 0, weighted: 0 });
    m.reqs++; m.input += e.input; m.cache_create += e.cache_create; m.cache_read += e.cache_read; m.output += e.output;
    m.weighted += usageWeighted(e);
  }
  return models;
}
function usageBuckets(models) {
  const raw = { anthropic: 0, glm: 0, other: 0 };
  for (const name of Object.keys(models)) raw[usageBucket(name)] += models[name].weighted;
  const total = raw.anthropic + raw.glm + raw.other;
  const pct = v => total ? Math.round((v / total) * 100) : 0;
  return {
    anthropic: { weighted: raw.anthropic, share: pct(raw.anthropic) },
    glm: { weighted: raw.glm, share: pct(raw.glm) },
    other: { weighted: raw.other, share: pct(raw.other) },
  };
}
async function cmdReading([provider, pct, ...rest]) {
  const help = 'usage: worker --meter-reading <provider> <pct> [--at <ISO>] [--asked <ISO>]';
  const times = {};
  if (!pct?.trim()) throw new Error(help);
  while (rest.length) {
    const [key, value] = rest.splice(0, 2);
    if (!['--at', '--asked'].includes(key) || !value || key in times) throw new Error(help);
    times[key] = Date.parse(value);
  }
  console.log(await require('../lib/balance').recordReading(provider, Number(pct), times['--at'], times['--asked']));
}
async function cmdUsage(rest) {
  const wi = rest.indexOf('--window');
  if (wi >= 0) {
    const parts = (rest[wi + 1] || '').split('..');
    rest.splice(wi, 2);
    if (parts.length !== 2 || !parts.every(Boolean) || rest.some(x => !['--json', '--by-project'].includes(x)) ||
        !(parseSince(parts[0]) < parseSince(parts[1]))) die('expected --window A..B', 64);
    rest.push(parts[0], '--until', parts[1]);
  }
  const ui = rest.indexOf('--until');
  let until = null;
  if (ui >= 0) {
    until = parseSince(rest[ui + 1]);
    if (!rest[ui + 1] || rest[ui + 1].startsWith('--') || !until) die('--until needs a time\n' + USAGE_HELP, 64);
    rest = rest.slice(0, ui).concat(rest.slice(ui + 2));
  }
  const bad = rest.find(x => x.startsWith('--') && x !== '--json' && x !== '--by-project');
  if (bad) die('unknown option ' + bad + '\n' + USAGE_HELP, 64);
  const jsonMode = rest.includes('--json');
  const byProject = rest.includes('--by-project');
  const sinceRaw = rest.find(x => x !== '--json' && x !== '--by-project');
  const since = parseSince(sinceRaw);
  if (!since) die(USAGE_HELP, 64);
  const balance = require('../lib/balance'), cfg = balance.config();
  const data = await balance.report({ since, until, cfg });
  const { files, entries } = collectUsage(balance.roots(cfg), since, until);
  const models = usageModels(entries);
  const bk = usageBuckets(models);
  const requests = entries.length;
  let projects = null;
  if (byProject) {
    const pm = Object.create(null);
    for (const e of entries) {
      const b = usageBucket(e.model); if (b === 'other') continue;
      const p = pm[e.project] || (pm[e.project] = { project: e.project, glm: 0, claude: 0 });
      p[b === 'glm' ? 'glm' : 'claude'] += usageWeighted(e);
    }
    projects = Object.values(pm).map(p => ({ project: p.project, glm: Math.round(p.glm), claude: Math.round(p.claude) })).sort((a, b) => b.glm - a.glm);
  }
  if (jsonMode) {
    const out = { since: fmtLocal(since), since_iso: since.toISOString(), until: until ? fmtLocal(until) : null, until_iso: until ? until.toISOString() : null, files, requests, models: Object.create(null),
      buckets: { anthropic: { weighted: Math.round(bk.anthropic.weighted), share: bk.anthropic.share },
        glm: { weighted: Math.round(bk.glm.weighted), share: bk.glm.share },
        other: { weighted: Math.round(bk.other.weighted), share: bk.other.share } },
      glm_share_pct: bk.glm.share };
    for (const k of Object.keys(models)) {
      const m = models[k];
      out.models[k] = { reqs: m.reqs, input: m.input, cache_create: m.cache_create, cache_read: m.cache_read, output: m.output, weighted: Math.round(m.weighted) };
    }
    out.providers = data.providers;
    out.missing_roots = data.missing_roots;
    if (projects) out.projects = projects;
    console.log(JSON.stringify(out, null, 2));
    return true;
  }
  console.log('usage since ' + fmtLocal(since) + ' (local)' + (until ? '  until ' + fmtLocal(until) : '') + '   files=' + files + ' requests=' + requests);
  console.log(padR('model', NAME_W) + padL('reqs', 7) + padL('input', 12) + padL('cache_cr', 12) + padL('cache_rd', 12) + padL('output', 11) + padL('weighted', 13));
  const names = Object.keys(models).sort((a, b) => models[b].weighted - models[a].weighted);
  for (const name of names.slice(0, MAX_ROWS)) {
    const m = models[name];
    console.log(padR(fitName(name), NAME_W) + padL(fmtInt(m.reqs), 7) + padL(fmtInt(m.input), 12) + padL(fmtInt(m.cache_create), 12) + padL(fmtInt(m.cache_read), 12) + padL(fmtInt(m.output), 11) + padL(fmtInt(m.weighted), 13));
  }
  const hidden = names.length - MAX_ROWS;
  console.log(hidden > 0 ? '... and ' + hidden + ' more model' + (hidden === 1 ? '' : 's') : '----');   // keeps the report at <= 12 lines below the header
  console.log('anthropic  weighted=' + fmtInt(bk.anthropic.weighted) + ' (' + bk.anthropic.share + '%)   glm  weighted=' + fmtInt(bk.glm.weighted) + ' (' + bk.glm.share + '%)   other ' + fmtInt(bk.other.weighted));
  console.log(balance.format(data));
  console.log('approx. Max quota avoided by GLM: ' + bk.glm.share + '%  (weighted = in*1 + cache_create*1.25 + cache_read*0.1 + out*5)');
  if (projects) {
    console.log('by project (weighted)');
    for (const p of projects) console.log(padR(p.project.length > 40 ? '…' + p.project.slice(-39) : p.project, 40) + padL('glm=' + fmtInt(p.glm), 16) + padL('claude=' + fmtInt(p.claude), 18));   // keep the tail: the distinguishing part of a folder name is at the end
  }
  return true;
}

// --- step0: tokens a session spends before its first edit (search waste). Inlined: the file is installed alone. ---
const STEP0_EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
function step0File(file) {
  const turns = [], byId = new Map();   // one entry per distinct message.id, in order
  let editTurn = null;                  // 1-based
  const n = v => (Number.isFinite(v) ? v : 0);
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch (_) { text = ''; }
  for (const l of text.split('\n')) {
    let o; try { o = JSON.parse(l); } catch (_) { continue; }
    const m = o && o.type === 'assistant' ? o.message : null;
    if (!m || typeof m.usage !== 'object' || m.usage === null) continue;
    const id = typeof m.id === 'string' ? m.id : null;
    let i = id ? byId.get(id) : undefined;
    if (i === undefined) {
      const u = m.usage;
      turns.push(n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.output_tokens));
      i = turns.length - 1;
      if (id) byId.set(id, i);
    }
    if (editTurn === null && Array.isArray(m.content) && m.content.some(b => b && b.type === 'tool_use' && STEP0_EDITS.has(b.name))) editTurn = i + 1;
  }
  const total = turns.reduce((a, b) => a + b, 0);
  const before = editTurn === null ? total : turns.slice(0, editTurn - 1).reduce((a, b) => a + b, 0);
  return { session: path.basename(file, '.jsonl'), tokens_before_edit: before, tokens_total: total, first_edit_turn: editTurn };
}
// ponytail: sub-agent search tokens not counted; add a subagents/ scan if the main-thread number looks too low.
function step0(root, since) {
  return listJsonl(root).filter(f => !f.split(path.sep).includes('subagents'))
    .filter(f => { try { return fs.statSync(f).mtimeMs >= since; } catch (_) { return false; } }).map(step0File);
}
function cmdStep0(rest) {
  const bad = rest.find(x => x.startsWith('--') && x !== '--json');
  if (bad) die('unknown option ' + bad + '\nusage: worker --step0 [since] [--json]', 64);
  const since = parseSince(rest.find(x => x !== '--json'));
  if (!since) die('usage: worker --step0 [since] [--json]   since: same forms as --usage', 64);
  const rows = step0(process.env.CC_PROJECTS_DIR || path.join(DIR, 'projects'), since);
  if (rest.includes('--json')) { console.log(JSON.stringify(rows, null, 2)); return true; }
  const sh = r => Math.round(100 * r.tokens_before_edit / r.tokens_total);
  for (const r of rows) console.log(r.session + '  before=' + fmtInt(r.tokens_before_edit) + '  total=' + fmtInt(r.tokens_total) + '  first_edit_turn=' + (r.first_edit_turn === null ? '-' : r.first_edit_turn) + '  share=' + (r.tokens_total ? sh(r) + '%' : '-'));
  const s = rows.filter(r => r.tokens_total > 0).map(sh).sort((a, b) => a - b), k = s.length;   // zero-token sessions have no share
  const med = k ? (k % 2 ? s[(k - 1) / 2] : Math.round((s[k / 2 - 1] + s[k / 2]) / 2)) : 0;
  console.log('median before-edit share: ' + med + '% over ' + k + ' sessions');
  return true;
}

function workerAdmin() {
  const a0 = (args[0] || '').replace(/^--/, '');
  if (a0 === 'mode') { console.log(readMode()); return true; }
  const val = args.slice(1).filter(x => x !== '--global')[0];   // --global may sit before or after the value
  if (a0 === 'fallback-ok') {
    // The owner approved the Claude fallback for ONE episode, which ends at `until`: the Z.ai peak window, else the GLM
    // 5-hour limit a print launch reported. Outside both there is nothing to approve. Who may run this is the texts' call.
    const now = routerNow(), inPeak = peakOpen(now);
    let until = inPeak ? peakEnd(now) : 0, reason = inPeak ? 'peak' : '';
    if (!inPeak) {
      try { until = Date.parse(JSON.parse(fs.readFileSync(LIMIT_FILE, 'utf8')).reset_at) || 0; } catch (_) {}
      if (until > now.getTime()) reason = 'glm-limit';
    }
    if (!reason) die('no GLM peak or limit episode now; nothing to approve', 64);
    atomicWrite(FALLBACK_FILE, JSON.stringify({ until: new Date(until).toISOString(), reason, set: new Date(now.getTime()).toISOString() }) + '\n');
    console.log('fallback approved: the Claude fallback writers pass at L2 until ' + new Date(until).toISOString() + ' (' + reason + ').');
    return true;
  }
  if (a0 === 'set') {
    const m = canonicalMode((val || '').toLowerCase()); if (!MODES.includes(m)) die('usage: worker --set ' + MODES.concat('light').join('|') + ' [--global]', 64);
    writeLevel(m); return true;
  }
  if (a0 === 'level') {
    const n = val; const name = MODES[Number(n)];
    if (!/^[0-3]$/.test(n || '') || !name) die('usage: worker --level 0|1|2|3 [--global]   (0 claude, 1 quality (alias light), 2 glm, 3 tight)', 64);
    writeLevel(name); return true;
  }
  if (a0 === 'reviewer') {
    if (val === undefined) { console.log(resolveReviewer().value); return true; }
    if (!REVIEWERS.includes(val)) die('usage: worker --reviewer ' + REVIEWERS.join('|') + ' [--global]   (no value prints the current one)', 64);
    writeReviewer(val); return true;
  }
  if (a0 === 'set-kimi-model') {
    if (!okModel(args[1])) die('usage: worker --set-kimi-model <model-id>', 64);
    const raw = readConf(true); raw.kimi_model = args[1]; writeConf(raw);
    console.log('kimi_model = ' + args[1]); return true;
  }
  if (a0 === 'set-orchestrator-effort') {
    if (!EFFORTS.includes(args[1])) die('usage: worker --set-orchestrator-effort ' + EFFORTS.join('|'), 2);
    const raw = readConf(true); raw.glm_orchestrator_effort = args[1]; writeConf(raw);
    console.log('glm_orchestrator_effort = ' + args[1]); return true;
  }
  if (a0 === 'set-effort') {
    if (!EFFORTS.includes(args[1])) die('usage: worker --set-effort ' + EFFORTS.join('|'), 2);
    const raw = readConf(true); raw.glm_effort = args[1]; writeConf(raw);
    console.log('glm_effort = ' + args[1]); return true;
  }
  const KEY = { 'set-model': 'glm_model', 'set-fast-model': 'glm_fast_model', 'set-orchestrator-model': 'glm_orchestrator_model' }[a0];
  if (KEY) {
    if (!okModel(args[1])) die('usage: worker --' + a0 + ' <model-id>   e.g. worker --' + a0 + ' glm-5.4', 64);
    const raw = readConf(true); raw[KEY] = args[1]; writeConf(raw); const c = readConf();   // write only the set key; defaults stay code-side
    console.log('glm_orchestrator_model = ' + c.glm_orchestrator_model + '   glm_model = ' + c.glm_model + '   glm_fast_model = ' + c.glm_fast_model); return true;
  }
  if (a0 === 'balance-install') { require('../lib/balance-status').install(); return true; }
  if (a0 === 'balance-check' || a0 === 'balance-weekly') return require('../lib/balance-status').run(a0.slice(8));
  if (a0 === 'meter-reading') return cmdReading(args.slice(1));
  if (a0 === 'usage') return cmdUsage(args.slice(1));
  if (a0 === 'routing-report' || a0 === 'routing-selftest') {
    // Measurement (design §3b): the report, or the canned-payload self-test, as a child; stdio and exit code pass through.
    const r = spawnSync(process.execPath, [path.join(__dirname, 'routing-report.js')]
      .concat(a0 === 'routing-selftest' ? ['--selftest'] : args.slice(1)), { stdio: 'inherit' });
    process.exit(r.status === null ? 1 : r.status);
  }
  if (a0 === 'step0') return cmdStep0(args.slice(1));
  if (a0 === 'log') {
    const n = parseInt(args[1], 10) || 10;
    try { console.log(fs.readFileSync(LOG_FILE, 'utf8').trimEnd().split('\n').slice(-n).join('\n')); } catch (_) { console.log('(no launches logged yet)'); }
    return true;
  }
  if (a0 === 'status') {
    const m = models();
    const { mode: md, src } = resolveMode();
    console.log('level           L' + LEVEL_OF[md] + ' (' + md + ')   (' + src + ')');
    console.log('mode            ' + md);
    // What an interactive `worker` starts: L3 the gpt session (`--claude` picks the Claude main); L2 a Claude main session (GLM
    // writes through `glm -p`); L1 Fable medium; `worker -p` runs on GLM at L2/L3.
    const glmLevel = md === 'glm' || md === 'tight';
    const main = { glm: 'claude --model opus --effort medium', tight: 'gpt session (GPT astra, medium; GPT_MODEL / GPT_EFFORT win; worker --claude = claude --model sonnet --effort high)', quality: 'claude --model fable --effort medium' }[md];
    const launch = process.env.ORCH_AMY_PROJECT === '1' && md !== 'tight' ? 'claude --model sonnet --effort high   (interactive; Amy project: L0-L2)'
      : main ? main + (glmLevel ? '   (interactive; worker -p runs on GLM)' : '') : 'claude   (the given arguments pass through)';
    console.log('worker launch   ' + launch);
    console.log('orchestrator    ' + m.orch + (process.env.GLM_ORCHESTRATOR_MODEL ? '   (forced by GLM_ORCHESTRATOR_MODEL)' : glmLevel ? '   (a GLM session: glm, or worker -p)' : ''));
    console.log('orch. effort    ' + m.effort + (process.env.GLM_ORCHESTRATOR_EFFORT ? '   (forced by GLM_ORCHESTRATOR_EFFORT)' : readConf(true).glm_orchestrator_effort ? '' : LEVEL_OF[md] === 3 ? '   (tight-mode default)' : ''));
    console.log('glm effort      ' + m.geffort + (process.env.GLM_EFFORT ? '   (forced by GLM_EFFORT)' : ''));
    console.log('glm model       ' + m.big + (process.env.GLM_MODEL ? '   (forced by GLM_MODEL)' : ''));
    console.log('glm fast model  ' + m.fast + (process.env.GLM_FAST_MODEL ? '   (forced by GLM_FAST_MODEL)' : ''));
    const zk = zaiKey();
    console.log('ZAI_API_KEY     ' + (zk.key ? 'found (key: ' + zk.source + ')' : 'MISSING'));
    const rv = resolveReviewer();
    console.log('reviewer        ' + rv.value + ' (' + rv.src + ')');
    console.log('kimi model      ' + kimiModel() + (process.env.KIMI_MODEL ? '   (forced by KIMI_MODEL)' : ''));
    console.log('KIMI_API_KEY    ' + (secret('KIMI_API_KEY') ? 'found' : 'MISSING'));
    console.log('claude binary   ' + claudeExe());
    console.log('router          v' + VERSION + '   ' + __filename);
    console.log('files           ' + MODE_FILE + ' | ' + CONF_FILE + ' | ' + LOG_FILE + (SESSION_FILE ? ' | ' + SESSION_FILE : ''));
    return true;
  }
  if (a0 === 'router-help') {
    console.log('worker --status | --mode | --level 0|1|2|3 [--global] | --set claude|quality|light|glm|tight [--global] | --fallback-ok | --set-orchestrator-model <id> | --set-orchestrator-effort low|medium|high|xhigh|max | --set-effort low|medium|high|xhigh|max | --set-model <id> | --set-fast-model <id> | --set-kimi-model <id> | --reviewer [opus|kimi|glm|gpt] [--global] | --log [n] | --usage [since] [--until <t>] [--window A..B] [--by-project] [--json] | --balance-check | --balance-weekly | --balance-install | --meter-reading <provider> <pct> [--at <ISO>] [--asked <ISO>] | --step0 [since] [--json] | --routing-report [--since|--all-projects|--out <file>] | --routing-selftest\nworker --claude <claude args>: at tight (L3) a Claude main session instead of the gpt one; elsewhere the flag does nothing\nanything else is passed to Claude Code unchanged, e.g.  worker -p "..." --model sonnet   (--fallback-ok: approve the Claude fallback until the GLM peak window or the 5-hour limit ends; exit 64 outside both)'); return true;
  }
  return false;
}
function claudeExe() {
  if (process.env.CC_CLAUDE_BIN) return process.env.CC_CLAUDE_BIN;
  if (process.platform === 'win32') { const p = path.join(os.homedir(), '.local', 'bin', 'claude.exe'); if (fs.existsSync(p)) return p; }
  return 'claude';
}
let PREFIX = [];   // test seam: prefix args for the fake claude; inert when unset; bad JSON or a non-array is ignored
if (process.env.CC_CLAUDE_PREFIX_ARGS) { try { PREFIX = JSON.parse(process.env.CC_CLAUDE_PREFIX_ARGS); } catch (_) { PREFIX = []; } }
if (!Array.isArray(PREFIX)) PREFIX = [];
let provider, sessionMode = '', workerMode = '';   // sessionMode: the level a session file chose; the child has a new session id and would not find it
if (entry === 'ccr') {
  const sub = (args[0] || '').toLowerCase();
  if (sub === 'code') { args = args.slice(1); provider = /^deepseek/i.test(modelArg(args)) ? 'deepseek' : 'glm'; }
  else if (['start', 'stop', 'restart', 'status', 'ui', 'serve', 'web', '-v', '--version', 'version'].includes(sub)) {
    console.log('ccr shim (cc-router v' + VERSION + '): no router service is needed; "ccr code" routes per process. Nothing to ' + (sub || 'do') + '.'); process.exit(0);
  } else die('this is the cc-router shim; only "ccr code [claude args]" is supported (got: ' + (sub || 'nothing') + ')', 64);
} else if (entry === 'glm') { provider = 'glm'; }
else if (entry === 'kimi') { provider = 'kimi'; }
else if (entry === 'gpt') { provider = 'gpt'; }
else if (entry === 'split') {   // the main session stays on the Claude subscription: no level read, no peak refusal
  if (args.some(a => a === '--settings' || a.startsWith('--settings='))) die('split passes its own --settings (the OS sandbox); drop yours, or start plain claude', 64);
  provider = 'claude';
} else {
  const admin = workerAdmin();
  if (admin) {
    if (admin instanceof Promise) admin.catch(e => die(e.message, 64));
    return;   // let asynchronous transcript reads and stdout drain before exit
  }
  // `worker --claude`: at tight a Claude main session instead of the gpt one; at other levels accepted, no effect. Never reaches the child.
  const claudeFlag = args.includes('--claude');
  if (claudeFlag) args = args.filter(a => a !== '--claude');
  const rm = resolveMode();
  // L2/L3: a print launch runs on GLM as before; an interactive one is a main session. L3: the gpt session (astra, medium) unless
  // `--claude` asks for the Claude main (Sonnet high; GLM writes through `glm -p`). L2: that Claude main (Opus medium).
  // An Amy project (ORCH_AMY_PROJECT=1, set by the orchestrator app): an interactive main session is Sonnet at high at L0-L2.
  const main = GLM_MODES.includes(rm.mode) && !PRINT && (rm.mode === 'glm' || claudeFlag);
  const amy = process.env.ORCH_AMY_PROJECT === '1' && !PRINT && rm.mode !== 'tight';
  gptMain = !PRINT && rm.mode === 'tight' && !claudeFlag;
  provider = gptMain ? 'gpt' : GLM_MODES.includes(rm.mode) && !main ? 'glm' : 'claude';
  if (rm.src.startsWith('session')) sessionMode = rm.mode;
  // L2/L3 Claude main and L1: CC_WORKER_MODE opens the saver gate and pins the level for the session.
  const quality = !PRINT && rm.mode === 'quality';
  if (main || quality) workerMode = rm.mode;
  if (main || quality || amy) {
    // L1: Fable, L2: Opus at medium effort; L3 and an Amy project: Sonnet at high. The caller's own --model / --effort win.
    const [model, effort] = amy || rm.mode === 'tight' ? ['sonnet', 'high'] : [quality ? 'fable' : 'opus', 'medium'];
    if (!modelArg(args)) args = ['--model', model].concat(args);
    if (!args.some(a => a === '--effort' || a.startsWith('--effort='))) args = args.concat(['--effort', effort]);
  }
}

function peakOpen(now) { const h = now.getUTCHours(); return h >= 6 && h < 10; }   // 14:00-18:00 UTC+8, Z.ai 3x quota
function peakEnd(now) { return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 10); }   // 10:00 UTC of that day: when the window closes
// The router's clock: CC_ROUTER_NOW (test seam, ISO); a garbage value falls back to the real one, never to a disabled check.
function routerNow() { const d = process.env.CC_ROUTER_NOW ? new Date(process.env.CC_ROUTER_NOW) : new Date(); return isNaN(d.getTime()) ? new Date() : d; }
if (provider === 'glm' && process.env.CC_GLM_PEAK_OK !== '1') {
  const now = routerNow();
  if (peakOpen(now)) {
    const log = process.env.CC_PEAK_LOG || path.join(DIR, 'glm-peak-refusals.log');
    try { fs.mkdirSync(path.dirname(log), { recursive: true }); fs.appendFileSync(log, now.toISOString() + ' entry=' + entry + '\n'); } catch (_) {}
    die('GLM refused: Z.ai peak window 14:00-18:00 UTC+8 (' + fmtLocal(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 6))) +
        '-' + fmtLocal(new Date(peakEnd(now))) + ' local) costs 3x quota. ' +
        'Run the task on the gpt launcher instead (gpt -p, same brief on stdin): GPT_MODEL=astra GPT_EFFORT=high for Tier 1 or critical work only, GPT_MODEL=astra GPT_EFFORT=low for writing, fixing and debugging (including work that would have run on glm_model, GLM-5.4), and reading, search and test runs follow the GLM PEAK row of the level table (L3 on a Claude main: GPT_MODEL=sol GPT_EFFORT=low; L2: Claude Haiku; L1 has no GLM). If gpt is unreachable or at its limit: use kimi; at saver level L2 then stop here and post the fallback card, and after the owner approves run worker --fallback-ok (the Claude fallback writers pass until the window ends); at L3 on a Claude main the task parks, with ONE info card per episode (worker --fallback-ok opens nothing there); at L0 wait for the window to end, or ask Amy. Never retry on GLM inside the window. Set CC_GLM_PEAK_OK=1 to override.', 75);
  }
}

const env = Object.assign({}, process.env);
for (const k of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE_CODE_SUBAGENT_MODEL$|CLAUDECODE$|CC_ROUTER_ENTRY$|CC_ROUTER_WORKER$)/.test(k)) delete env[k];
// file-lock (spec §6.21): a headless child shares its parent session's file locks.
if (process.env.BAJZI_LOCK_OWNER || process.env.CLAUDE_CODE_SESSION_ID) env.BAJZI_LOCK_OWNER = process.env.BAJZI_LOCK_OWNER || process.env.CLAUDE_CODE_SESSION_ID;
if (provider === 'gpt') args = args.map((a, i) => a.startsWith('--model=') ? '--model=' + (GPT_MODELS[a.slice(8)] || a.slice(8)) : args[i - 1] === '--model' ? (GPT_MODELS[a] || a) : a);   // --model sol|astra = the same alias as GPT_MODEL
const asked = modelArg(args);
let zaiTok = [];   // launch-log tokens naming the GLM key source (never the key or the requested name)

if (provider === 'glm') {
  const zk = zaiKey(), key = zk.key; if (!key) die('ZAI_API_KEY not found (a key file in ' + ZAI_KEYS_DIR + ' named by the project folder or BAJZI_ZAI_KEY_NAME' + (process.env.BAJZI_ZAI_KEY_NAME ? '; BAJZI_ZAI_KEY_NAME is set but no usable key file matched' : '') + ', an environment variable, or a line in ' + ENV_FILE + ').', 78);
  zaiTok = ['zai-key=' + zk.source].concat(zk.missing ? ['zai-name=missing'] : []);
  const m = models();
  Object.assign(env, { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: key,
    ANTHROPIC_DEFAULT_OPUS_MODEL: glmMain(m), ANTHROPIC_DEFAULT_SONNET_MODEL: glmMain(m), ANTHROPIC_DEFAULT_HAIKU_MODEL: m.fast,
    CLAUDE_CODE_SUBAGENT_MODEL: m.big, API_TIMEOUT_MS: '3000000', ENABLE_TOOL_SEARCH: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1' });   // GLM ids are not in Claude Code's model catalog; silences the yellow warning
  if (!asked) env.ANTHROPIC_MODEL = glmMain(m);
  if (!args.some(a => a === '--effort' || a.startsWith('--effort=')) && (!insideClaude || effective('glm', asked) === m.big)) args = args.concat(['--effort', insideClaude ? m.geffort : m.effort]);   // top-level: orchestrator effort; nested `glm -p` worker served by glm_model: glm_effort (the flash rung / other ids get none)
} else if (provider === 'kimi') {   // the Z.ai peak refusal above is glm-only and never applies here
  const key = secret('KIMI_API_KEY'); if (!key) die('KIMI_API_KEY not found (environment variable, or a line in ' + ENV_FILE + ').', 78);
  const m = kimiModel();
  Object.assign(env, { ANTHROPIC_BASE_URL: kimiBase(), ANTHROPIC_AUTH_TOKEN: key,
    ANTHROPIC_DEFAULT_OPUS_MODEL: m, ANTHROPIC_DEFAULT_SONNET_MODEL: m, ANTHROPIC_DEFAULT_HAIKU_MODEL: m,
    CLAUDE_CODE_SUBAGENT_MODEL: m, API_TIMEOUT_MS: '3000000', ENABLE_TOOL_SEARCH: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1' });
  if (!asked) env.ANTHROPIC_MODEL = m;
} else if (provider === 'gpt') {   // as kimi: no Z.ai peak refusal, no tapped output, no error log
  const key = gptKey(); if (!key) die('GPT router key not found: GPT_ROUTER_KEY (environment variable, or a line in ' + ENV_FILE + ') or the APIKEY field of ' + gptConfigFile() + '.', 78);
  const m = gptModel();
  Object.assign(env, { ANTHROPIC_BASE_URL: gptBase(), ANTHROPIC_AUTH_TOKEN: key,
    ANTHROPIC_DEFAULT_OPUS_MODEL: m, ANTHROPIC_DEFAULT_SONNET_MODEL: m, ANTHROPIC_DEFAULT_HAIKU_MODEL: m,
    CLAUDE_CODE_SUBAGENT_MODEL: m, API_TIMEOUT_MS: '3000000', ENABLE_TOOL_SEARCH: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1' });
  if (!asked) env.ANTHROPIC_MODEL = m;
  const effort = gptEffort();   // an invalid value exits 64 whatever the caller's args
  if (!args.some(a => a === '--effort' || a.startsWith('--effort='))) args = args.concat(['--effort', effort]);
  // A headless GPT builder runs alone: saver-guard refuses its Agent/Task calls (an interactive gpt session may start sub-agents).
  if (PRINT) env.CC_GPT_BUILDER = '1';
} else if (provider === 'deepseek') {   // UNTESTED path: keeps old "ccr code --model deepseek-*" calls failing clearly or working
  const key = secret('DEEPSEEK_API_KEY'); if (!key) die('DEEPSEEK_API_KEY not found (environment variable, or a line in ' + ENV_FILE + ').', 78);
  const m = asked || 'deepseek-v4-pro';
  Object.assign(env, { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: key,
    ANTHROPIC_DEFAULT_OPUS_MODEL: m, ANTHROPIC_DEFAULT_SONNET_MODEL: m, ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-v4-flash',
    CLAUDE_CODE_SUBAGENT_MODEL: m, API_TIMEOUT_MS: '3000000', ENABLE_TOOL_SEARCH: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  if (!asked) env.ANTHROPIC_MODEL = m;
}   // provider === 'claude': plain Claude Code on the subscription; env already scrubbed of ANTHROPIC_*
if (sessionMode) env.BAJZI_SESSION_LEVEL = sessionMode;   // sets the level, never opens the saver gate
if (workerMode) env.CC_WORKER_MODE = workerMode;   // an interactive worker launch at L1/L2/L3: opens the saver gate and pins the level for the session
if (insideClaude) env.CC_ROUTER_WORKER = '1';   // B2: tells a Claude-spawned `glm -p` worker from a main session

const PLATFORM = process.env.CC_ROUTER_PLATFORM || process.platform;   // test seam: the platform the split entry sees

// --- split entry helpers ---
// Only what must write into the project: the GLM worker, the two git commands that record its work, the findings CLI. Every other git
// or gh call is GLM's job in a split session: `fetch --upload-pack=`, `push --receive-pack=`, `fetch <tmp clone> + switch -c` and
// `gh alias set --shell` each turn an excluded (unsandboxed) command into an arbitrary write or exec.
const EXCLUDED = ['glm *', 'git add *', 'git commit *'];
function onPath(name) {
  return (process.env.PATH || '').split(path.delimiter).some(d => {
    if (!d) return false;
    const p = path.join(d, name);
    try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch (_) { return false; }
  });
}
let BWRAP = ['bwrap'];   // test seam: CC_BWRAP_CMD = JSON [cmd, ...leading args] replaces bwrap; a bad value is ignored
try { const a = JSON.parse(process.env.CC_BWRAP_CMD); if (Array.isArray(a) && a.length && a.every(x => typeof x === 'string')) BWRAP = a; } catch (_) {}
// '' when bwrap can create a namespace (stock Ubuntu 23.10+ refuses unprivileged ones without an AppArmor profile), else why not.
function bwrapProbe() {
  const r = spawnSync(BWRAP[0], BWRAP.slice(1).concat(['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', 'true']),
    { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'ignore', 'pipe'] });
  if (!r.error && r.status === 0) return '';
  return ((r.stderr || '').split('\n').find(l => l.trim()) || (r.error ? r.error.message : r.signal ? 'killed by ' + r.signal : 'exit ' + r.status)).trim();
}
let rootMemo = null;   // one git lookup per launch
function projectRoot() {
  if (rootMemo !== null) return rootMemo;
  return rootMemo = projectRootGit();
}
function projectRootGit() {
  try { const r = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); if (r) return r; } catch (_) {}
  return process.cwd();
}
// The installed bajzi root: installPath of the newest `bajzi@<marketplace>` entry this session loads, from
// installed_plugins.json under CLAUDE_CONFIG_DIR (else ~/.claude): a user-scope entry, or a project/local one whose
// projectPath is this project. Absolute, no `..` segment, no `*`, and <root>/lib/findings-cli.js must exist; else ''.
// An exact path only: a wildcard before the script would also match a findings-cli.js planted under the writable /tmp.
function bajziRoot(root) {
  let best = null;
  const t = e => Date.parse(e.lastUpdated || e.installedAt) || 0;
  const norm = p => { const q = path.resolve(String(p)); return process.platform === 'win32' ? q.toLowerCase() : q; };
  const here = [root, process.cwd()].map(norm);
  const loaded = e => !e.scope || e.scope === 'user' || (typeof e.projectPath === 'string' && here.includes(norm(e.projectPath)));
  try {
    const j = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR || DIR, 'plugins', 'installed_plugins.json'), 'utf8'));
    for (const [k, list] of Object.entries((j && j.plugins) || {})) {
      if (!/^bajzi@/.test(k) || !Array.isArray(list)) continue;
      for (const e of list) if (e && typeof e.installPath === 'string' && loaded(e) && (!best || t(e) > t(best))) best = e;
    }
  } catch (_) {}
  const r = best ? best.installPath : '';
  if (!r || !path.isAbsolute(r) || r.split(/[\\/]/).includes('..') || r.includes('*')) return '';
  try { return fs.statSync(path.join(r, 'lib', 'findings-cli.js')).isFile() ? r : ''; } catch (_) { return ''; }
}
// ~/.claude/bajzi/sandbox/split-<sha1(root), 12 hex>.json, rewritten on every launch (tmp + rename, mode 600).
// The whole root is denied: denyWrite beats a narrower allowWrite, and a glob there denied nothing (measured).
function writeSandbox() {
  const root = projectRoot(), plug = bajziRoot(root);
  if (!plug) process.stderr.write('split: bajzi plugin root not found - findings CLI stays sandboxed\n');
  const conf = { sandbox: { enabled: true, allowUnsandboxedCommands: false,
    excludedCommands: EXCLUDED.flatMap(c => [c, 'rtk ' + c]).concat(plug ? ['node ' + plug + '/lib/findings-cli.js *', 'node "' + plug + '/lib/findings-cli.js" *'] : []),
    filesystem: { allowWrite: [...new Set([os.tmpdir(), '/tmp'])], denyWrite: [root] } } };
  const dir = path.join(DIR, 'bajzi', 'sandbox');
  const file = path.join(dir, 'split-' + crypto.createHash('sha1').update(root).digest('hex').slice(0, 12) + '.json');
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(conf, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    die('cannot write the sandbox settings ' + file + ': ' + e.message + ' (not starting without the sandbox)', 73);
  }
  return file;
}

// split (spec §6.2): CC_WORKER_MODE=glm opens the saver gate and pins L2 for the whole process tree. On Linux with
// bwrap + socat the Bash tool also runs in Claude Code's OS sandbox: the project root is read-only, only the
// excluded commands (glm, git add/commit/..., the findings CLI) write. BAJZI_SANDBOX=1 tells the saver guard so.
let marker = '';
if (entry === 'split') {
  delete env.BAJZI_SANDBOX;   // only this launch may claim the sandbox
  Object.assign(env, { CC_WORKER_MODE: 'glm', BAJZI_SPLIT: '1' });
  let sandbox = PLATFORM === 'linux' && onPath('bwrap') && onPath('socat');
  const why = sandbox ? bwrapProbe() : '';
  if (why) { sandbox = false; process.stderr.write('split: bwrap cannot create a namespace (' + why + ') - on Ubuntu add an AppArmor profile for /usr/bin/bwrap; guard tier only\n'); }
  else if (sandbox) { args = ['--settings', writeSandbox()].concat(args); env.BAJZI_SANDBOX = '1'; }
  else process.stderr.write('split: no OS sandbox ' + (PLATFORM === 'linux' ? '(bubblewrap/socat missing)' : 'on ' + PLATFORM) + ' - Windows-tier guard only\n');
  marker = 'split sandbox=' + (sandbox ? 'yes' : 'no');
}

// GLM/DeepSeek never run in `auto` (its classifier lives on Anthropic's servers: through Z.ai every tool call falls back to an
// approval prompt and the session hangs) and never in bypassPermissions without the package deny list (spec §6.2).
const DENY_REL = ['lib', 'worker-deny.settings.json'];
function readObj(p) { try { const o = JSON.parse(fs.readFileSync(p, 'utf8')); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch (_) { return null; } }
function settingsObj(v) { v = String(v).trim(); return v.startsWith('{') ? (() => { try { const o = JSON.parse(v); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch (_) { return null; } })() : readObj(v); }
function denyFiles(last) {   // the repo / plugin copy next to this file, else the installed plugin's (the shim itself runs from ~/.local/bin)
  const local = path.join(__dirname, '..', ...DENY_REL);
  const norm = p => { const q = path.resolve(p); return process.platform === 'win32' ? q.toLowerCase() : q; };
  const other = last !== null && !last.trim().startsWith('{') && norm(last) !== norm(local);   // the caller may name the installed copy
  if (fs.existsSync(local) && !other) return [local];
  const inst = bajziRoot(projectRoot());
  return [local, inst && path.join(inst, ...DENY_REL)].filter(p => p && fs.existsSync(p));
}
function guardPermissions() {
  let flag = '', skip = false, last = null;   // last: the value of the LAST --settings
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--permission-mode') flag = args[i + 1] || '';
    else if (a.startsWith('--permission-mode=')) flag = a.slice(18);
    else if (a === '--dangerously-skip-permissions') skip = true;
    else if (a === '--settings') last = args[i + 1] === undefined ? last : args[i + 1];
    else if (a.startsWith('--settings=')) last = a.slice(11);
  }
  let mode = skip ? 'bypassPermissions' : flag;
  if (!mode) {
    const cfg = process.env.CLAUDE_CONFIG_DIR || DIR, rootDir = projectRoot();
    const srcs = [last !== null ? settingsObj(last) : null, readObj(path.join(rootDir, '.claude', 'settings.local.json')),
      readObj(path.join(rootDir, '.claude', 'settings.json')), readObj(path.join(cfg, 'settings.json'))];
    for (const o of srcs) { const d = o && o.permissions && o.permissions.defaultMode; if (typeof d === 'string' && d) { mode = d; break; } }
  }
  if (mode !== 'auto' && mode !== 'bypassPermissions') return '';
  const denies = denyFiles(last);
  if (!denies.length) die('worker-deny.settings.json (the package deny list) not found; not starting ' + provider + ' in bypass/auto mode. Update the bajzi plugin (claude plugin update bajzi@bajzi-plugins).', 78);
  const norm = p => { const q = path.resolve(p); return process.platform === 'win32' ? q.toLowerCase() : q; };
  const isDeny = last !== null && !last.trim().startsWith('{') && denies.some(d => norm(d) === norm(last));
  const channels = args.some(a => a === '--channels' || a.startsWith('--channels='));   // the caller wants channel plugins: keep them on
  const modeFlags = args.filter(a => a === '--permission-mode' || a.startsWith('--permission-mode=')).length;
  if (isDeny && !channels && !skip && flag === 'bypassPermissions' && modeFlags === 1) return '';   // the existing worker launch: byte-identical
  const merge = channels || (last !== null && !isDeny);   // else: no --settings (add the deny file) or already the deny file (keep it)
  const keep = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--permission-mode' || (a === '--settings' && merge)) i++;
    else if (a === '--dangerously-skip-permissions' || a.startsWith('--permission-mode=') || (merge && a.startsWith('--settings='))) { /* dropped */ }
    else keep.push(a);
  }
  const head = ['--permission-mode', 'bypassPermissions'], tag = 'perm=' + (mode === 'auto' ? 'auto' : 'bypass') + '->bypass+deny';
  if (!merge) { args = head.concat(last === null ? ['--settings', denies[0]] : [], keep); return tag; }
  // measured 2026-11-25: with two --settings flags only the LAST applies, so the deny list is merged into the user's settings, never added as a second flag
  const user = last === null || isDeny ? {} : settingsObj(last), deny = readObj(denies[0]);
  if (!user) die('cannot read the --settings value (' + last.slice(0, 80) + '); not starting ' + provider + ' in bypass/auto mode', 64);
  if (!deny) die('worker-deny.settings.json is not valid JSON; not starting ' + provider + ' in bypass/auto mode. Update the bajzi plugin (claude plugin update bajzi@bajzi-plugins).', 78);
  if (channels) process.stderr.write('glm: --channels given - channel plugins stay on; deny list still applied\n');
  const merged = Object.assign({}, user);
  const perms = Object.assign({}, user.permissions);
  perms.deny = [...new Set([].concat(Array.isArray(perms.deny) ? perms.deny : [], (deny.permissions && deny.permissions.deny) || []))];
  merged.permissions = perms;
  merged.enabledPlugins = Object.assign({}, user.enabledPlugins, channels ? {} : deny.enabledPlugins);
  const text = JSON.stringify(merged, null, 2) + '\n';
  const dir = path.join(DIR, 'bajzi', 'sandbox');
  const file = path.join(dir, 'glm-' + crypto.createHash('sha1').update(text).digest('hex').slice(0, 12) + '.json');
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    die('cannot write the merged settings ' + file + ': ' + e.message + ' (not starting without the deny list)', 73);
  }
  args = head.concat('--settings', file, keep);
  return tag + '(merged)';
}
if (provider !== 'claude') marker = guardPermissions();

const logged = launchFields(provider, asked, [marker].concat(zaiTok).filter(Boolean));
appendLog(logged);
const exe = claudeExe(), startedAt = Date.now();
// One line at the child's exit: the launch's fields plus exit=<code> dur_ms=<n>. Once; a log failure never changes the exit code.
let exitLogged = false;
const logExit = code => { if (!exitLogged) { exitLogged = true; appendLog(logged.concat(['exit=' + code, 'dur_ms=' + (Date.now() - startedAt)])); } };

// --- tapped output (print launches only; an interactive session keeps stdio inherit) ---
// The child's bytes reach our stdout/stderr unchanged and on the fly, while they are read as text.
const tapped = PRINT && (provider === 'glm' || provider === 'kimi');
// GLM: the Z.ai 5-hour limit line (sample: `API Error: Request rejected (429) · [1308][Usage limit reached for 5 hour. Your limit
// will reset at 2026-12-08 06:27:05][<req id>]`, then exit 1). `held` keeps a tail, the line may be split across chunks. Without a
// readable reset time the launch still ends with 76 and no glm-limit.json.
const LIMIT_RE = /\[1308\]\[([^\]\n]*)\]/, RESET_RE = /reset at (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/;
let limitSeen = false, held = '';
// inner: the text between the second brackets (it may carry no readable reset time)
const limitHit = inner => {
  limitSeen = true;
  const t = RESET_RE.exec(inner);
  const [y, mo, d, h, mi, s] = t ? t[1].split(/[- :]/).map(Number) : [];
  const until = t ? new Date(Date.UTC(y, mo - 1, d, h - 8, mi, s)) : null;   // ponytail: Z.ai reset time read as UTC+8; confirm with a second sample
  if (until) try { fs.mkdirSync(path.dirname(LIMIT_FILE), { recursive: true }); fs.writeFileSync(LIMIT_FILE, JSON.stringify({ reset_at: until.toISOString(), seen: new Date(routerNow().getTime()).toISOString() }) + '\n'); } catch (_) {}
  process.stderr.write('[glm] GLM 5-hour limit' + (until ? ' until ' + until.toISOString() : '') + ' -- at saver level L2 post the fallback card for a Claude writer or reviewer step (worker --fallback-ok after approval); at L3 on a Claude main the task parks, with ONE info card per episode; L1 has no GLM\n');
};
// Kimi: the last 40 output lines (each capped) of a failed launch go to kimi-errors.log.
let tail = '';
const last = [];
const read = text => {
  if (provider === 'kimi') {
    tail += text;
    const lines = tail.split('\n');
    tail = lines.pop();
    for (const l of lines) { last.push(l.slice(0, 2000)); if (last.length > 40) last.shift(); }
    return;
  }
  if (limitSeen) return;
  held = (held + text).slice(-2048);
  const m = LIMIT_RE.exec(held);   // only a closed bracket: half a line carries no reset time yet
  if (m) limitHit(m[1]);
};

const child = spawn(exe, PREFIX.concat(args), { stdio: tapped ? ['inherit', 'pipe', 'pipe'] : 'inherit', env });
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { try { child.kill(s); } catch (_) {} });
child.on('error', e => { logExit(127); die('cannot start ' + exe + ': ' + e.message, 127); });
// The router ends with the child's own status (76 when the GLM limit was seen). A tapped launch is judged at `close`, after the last
// byte was read (`exit` can come before it), and ends once every byte left our streams: process.exit() would cut a pending write.
let own = null, status = null, pending = 0, closed = false;   // own: the child's own status once it ended
const flush = () => { if (status !== null && (!tapped || closed) && !pending) process.exit(status); };
const finish = () => {
  if (provider === 'glm' && !limitSeen && held.includes('[1308][')) limitHit(held.slice(held.lastIndexOf('[1308][') + 7));   // the line never closed
  if (provider === 'kimi' && own !== 0) {   // the exit code and the last 40 output lines, for whoever reads why the round fell back
    try {
      fs.mkdirSync(path.dirname(KIMI_ERRORS), { recursive: true });
      const lines = tail ? last.concat(tail) : last;
      fs.appendFileSync(KIMI_ERRORS, '\n=== ' + new Date(routerNow().getTime()).toISOString() + ' exit=' + own + ' model=' + kimiModel() + '\n' + (lines.length ? lines.join('\n') + '\n' : '(no output)\n'));
    } catch (_) {}
  }
  status = limitSeen ? 76 : own;
  logExit(status);
  flush();
};
if (tapped) for (const [src, dst] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
  const dec = new StringDecoder('utf8');
  src.on('data', buf => { read(dec.write(buf)); pending++; if (!dst.write(buf, () => { pending--; flush(); })) src.pause(); });
  src.on('end', () => { const t = dec.end(); if (t) read(t); });
  dst.on('drain', () => src.resume());
  dst.on('error', () => { pending = 0; closed = true; flush(); });   // our stream is gone (the reader left): nothing more can be flushed
}
child.on('close', () => { closed = true; finish(); });
child.on('exit', (code, sig) => { own = sig ? 1 : (code === null ? 1 : code); if (!tapped) finish(); });
