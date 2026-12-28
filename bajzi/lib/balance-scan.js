'use strict';
// Keep kimi model and limit recognition and the output key for historical usage only.
// Routing-balance scanner core: what each subscription (Claude, GLM, GPT, Kimi, Deepseek) was used for, read from
// Claude Code's own transcripts. scan({ roots, since, until, measure_start }) walks every transcript under the roots
// (recursive, sub-agents included, one record counted once across roots) and returns, per provider, the messages and
// the tokens as four separate sums (nothing is weighted or totalled across providers), the users (session kind, agent
// type, project folder name) and the limit events. scanWindows({ roots, windows }) answers several windows from one
// walk and one read per file, each exactly what its own scan returns. Reading only: no LLM call, nothing written, no
// path in the output.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const U = require('./usage');

const PROVIDERS = ['claude', 'glm', 'gpt', 'kimi', 'deepseek', 'other', 'unknown'];   // output order; unknown = a limit event with no provider evidence
const SYNTHETIC = '<synthetic>';
const KIND_LABEL = 'kind (estimate)';   // the column title wherever a kind is shown: read off the transcript, never a hook fact
const KEYS = ['input', 'output', 'cache_read', 'cache_write'];
const HOUR = 3600e3;
const tokens = () => ({ input: 0, output: 0, cache_read: 0, cache_write: 0 });
const tok = (u) => ({ input: U.num(u.input_tokens), output: U.num(u.output_tokens), cache_read: U.num(u.cache_read_input_tokens), cache_write: U.num(u.cache_creation_input_tokens) });
const add = (a, t) => { for (const k of KEYS) a[k] += t[k]; };
const size = (t) => t.input + t.output + t.cache_write;   // ranks the users inside one provider; cache reads excluded
const iso = (t) => new Date(t).toISOString();
// A time as a Date, a millisecond number or a string (ISO); NaN when it is none of these.
const ms = (v) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v));
function isDir(d) {
  try {
    fs.accessSync(d, fs.constants.R_OK | fs.constants.X_OK);
    return fs.statSync(d).isDirectory();
  } catch { return false; }
}
const mtime = async (p) => { try { return (await fsp.stat(p)).mtimeMs; } catch { return null; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// Model id -> the subscription that pays for it. One map for every consumer; deepseek is its own row here (worker
// --usage still counts it in its GLM bucket).
function providerOf(model) {
  const m = String(model || '').toLowerCase();
  if (m.startsWith('claude')) return 'claude';
  if (m.startsWith('glm')) return 'glm';
  if (m.startsWith('deepseek')) return 'deepseek';
  if (m.startsWith('kimi') || m.startsWith('k3')) return 'kimi';
  if (m.startsWith('gpt') || m.startsWith('codex,') || m === 'sol' || m === 'astra') return 'gpt';
  return 'other';
}

// The text of an API-error record: the first text block of its message.
const errorText = (m) => (((Array.isArray(m && m.content) ? m.content : []).find((c) => c && c.type === 'text') || {}).text || '');

// One transcript record -> its limit event, or null when the record is neither a limit nor a refusal. Only an API-error
// assistant record is looked at (isApiErrorMessage, or error rate_limit as the record marks it), so a message that
// merely quotes a refusal is never an event. Fields:
//   window    '5h' | 'period' | 'unknown' for a usage-window limit; 'rate-or-plan' for a per-request rate or a
//             plan-access refusal: counted apart, never a window event
//   reason    'rate' | 'plan' for a refusal, else null
//   reset_at  UTC (ISO); a z.ai reset time is written in Beijing time (UTC+8); null when the wording has none
//   provider  what the wording alone says: glm = the bracketed z.ai form [code][text][hash], kimi = "You've reached
//             your N-hour usage limit" (or the name Kimi), claude = "Claude AI usage limit" (no real event seen
//             yet), else null
//   code      the bracketed z.ai code, else null
//   warn      true unless the window is 5h: a period limit, and a limit whose window is unknown, must stay visible
function classifyLimit(o) {
  if (!o || !(o.isApiErrorMessage === true || o.error === 'rate_limit')) return null;
  const text = errorText(o.message);
  const z = /\[(\d+)\]\[([^\]]*)\]/.exec(text);   // z.ai: [code][text][hash]
  const msg = z ? z[2] : text;
  const base = { reset_at: null, provider: z ? 'glm' : /you(?:'|’)?ve reached your \d+-hour usage limit|\bkimi\b/i.test(text) ? 'kimi' : /claude ai usage limit/i.test(text) ? 'claude' : null, code: z ? z[1] : null };
  const plan = /does not yet include access to/i.test(msg);
  if (plan || /rate limit reached for requests/i.test(msg)) return { ...base, window: 'rate-or-plan', reason: plan ? 'plan' : 'rate', warn: false };
  if (o.error !== 'rate_limit' && !/usage[ _-]?limit|quota/i.test(text)) return null;   // another API error: no usage-limit word anywhere
  const r = z && /reset at (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2})?)/i.exec(msg);
  const reset = r ? Date.parse(`${r[1]}T${r[2]}${r[2].length === 5 ? ':00' : ''}+08:00`) : NaN;
  const hours = /\b(\d+(?:\.\d+)?)\s*-?\s*hours?\b/i.exec(msg);
  let window = 'unknown';
  if ((z && z[1] === '1310') || /weekly|monthly/i.test(msg)) window = 'period';
  else if (hours && Number(hours[1]) === 5 && !(reset - Date.parse(o.timestamp) > 5 * HOUR)) window = '5h';
  return { ...base, window, reason: null, reset_at: Number.isFinite(reset) ? iso(reset) : null, warn: window !== '5h' };
}

// Session kind from what the transcript itself shows: an estimate, the launchers' env markers never reach it.
//   file        the transcript path; under a `subagents` directory = a sub-agent
//   cwd         the session's cwd; entrypoint = its first record that has one
function kindOf({ file, cwd, entrypoint }) {
  if (path.basename(path.dirname(file)) === 'subagents') return 'sub-agent';
  const c = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '') + '/';
  const headless = /^sdk-/.test(entrypoint || '');
  if (/(^|\/)(night-runs|wt)\//.test(c)) return 'night-run';
  if (/amy/i.test(c.split('/').filter(Boolean).pop() || '')) return 'amy';
  if (entrypoint === 'cli') return 'interactive-main';
  return headless ? 'headless-main' : 'unknown';
}

// Folder name of a record's cwd, either OS spelling. Never the dash-encoded transcript folder, which carries the
// whole path.
function projectOf(cwd) {
  const parts = String(cwd || '').split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '(no cwd)';
}

// Every *.jsonl under dir (a symlinked directory is not followed) whose mtime is not older than since, in path
// order, each with its mtime. The directory reads and the stats run in parallel: on a store mounted from the other
// OS one call costs milliseconds, and even a one-day window has to look at every file of the store.
async function transcripts(dir, since) {
  const out = [];
  const walk = async (d) => {
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }   // unreadable directory: skipped
    await Promise.all(entries.map(async (e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        const m = await mtime(p);
        if ((m ?? -Infinity) >= since) out.push({ file: p, mtime: m });
      }
    }));
  };
  await walk(dir);
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

const empty = () => ({ msgs: 0, tokens: tokens(), measured: { msgs: 0, tokens: tokens() }, models: new Map(), users: new Map(), file: new Map(), limit_events: [], refusals: [] });
const finish = (res) => {
  for (const P of Object.values(res.providers)) {
    P.models = Object.fromEntries([...P.models].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
    delete P.file;
    P.users = [...P.users.values()].sort((a, b) => size(b.tokens) - size(a.tokens) || b.msgs - a.msgs);
    for (const list of [P.limit_events, P.refusals]) list.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  }
  return res;
};

function addEvent(res, ev, lastModel, o, ts) {
  const provider = lastModel ? providerOf(lastModel) : ev.provider || 'unknown';   // the model before the event, else the wording, else unknown
  const base = { ts: iso(ts), provider };
  if (ev.window === 'rate-or-plan') res.providers[provider].refusals.push({ ...base, reason: ev.reason, project: projectOf(o.cwd) });
  else res.providers[provider].limit_events.push({ ...base, window: ev.window, reset_at: ev.reset_at, warn: ev.warn, project: projectOf(o.cwd) });
}

// One transcript for every window in `open` (indexes into wins, seen and res): usage, limit events and the signals of
// its session kind, in file order. The file is read once; entrypoint, cwd and the last model are its state, shared by
// the windows; each window keeps its own seen set, users and file maps.
async function scanFile(file, wins, open, seen, res, span) {
  let entrypoint, cwd, lastModel = null;
  try {
    await U.eachLine(file, (l) => {
      let o; try { o = JSON.parse(l); } catch { return; }
      if (!o || typeof o !== 'object') return;
      if (!entrypoint && typeof o.entrypoint === 'string') entrypoint = o.entrypoint;
      if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
      const m = o.type === 'assistant' ? o.message : null;
      if (!m || typeof m !== 'object') return;
      if (typeof m.model === 'string' && m.model && m.model !== SYNTHETIC && !o.isApiErrorMessage) lastModel = m.model;
      const ts = Date.parse(o.timestamp);
      if (!(ts >= span.oldest && ts < span.newest)) return;   // in no window; an unparsable timestamp is out of every window
      const key = o.requestId || m.id || o.uuid, hits = [];
      for (const k of open) {
        const w = wins[k];
        if (!(ts >= w.since) || (w.until !== null && !(ts < w.until))) continue;
        if (key) { if (seen[k].has(key)) continue; seen[k].add(key); }
        hits.push(k);
      }
      if (!hits.length) return;
      const ev = classifyLimit(o);
      for (const k of hits) {
        const w = wins[k];
        if (ev) { addEvent(res[k], ev, lastModel, o, ts); continue; }
        if (o.isApiErrorMessage || m.model === SYNTHETIC || !m.usage || typeof m.usage !== 'object') continue;   // an API error is no usage record
        const P = res[k].providers[providerOf(m.model)];
        const project = projectOf(o.cwd);
        const row = P.file.get(project) || P.file.set(project, { msgs: 0, tokens: tokens() }).get(project);
        const t = tok(m.usage);
        const model = m.model || '(none)';
        row.msgs++; add(row.tokens, t);
        P.msgs++; add(P.tokens, t);
        P.models.set(model, (P.models.get(model) || 0) + 1);
        if (ts >= w.start) { P.measured.msgs++; add(P.measured.tokens, t); }
      }
    });
  } catch { /* unreadable or vanished transcript: skipped */ }
  // Group usage by session kind.
  const kind = kindOf({ file, cwd, entrypoint });
  const agentType = kind === 'sub-agent' ? (readJson(file.replace(/\.jsonl$/, '.meta.json')) || {}).agentType : null;
  const agent_type = typeof agentType === 'string' && agentType ? agentType : null;
  for (const k of open) {
    for (const P of Object.values(res[k].providers)) {
      for (const [project, r] of P.file) {
        const key = JSON.stringify([kind, agent_type, project]);
        const u = P.users.get(key) || P.users.set(key, { kind, agent_type, project, msgs: 0, tokens: tokens() }).get(key);
        u.msgs += r.msgs; add(u.tokens, r.tokens);
      }
      P.file.clear();
    }
  }
}

// One window with its times as millisecond numbers; until null = open, measure_start null = the window start.
function windowOf(w, name) {
  const win = { since: ms(w && w.since), until: w && w.until != null ? ms(w.until) : null, start: NaN };
  const measured = w && w.measure_start != null;
  if (measured) win.start = ms(w.measure_start);
  if (!Number.isFinite(win.since) || (win.until !== null && !Number.isFinite(win.until)) || (measured && !Number.isFinite(win.start))) {
    throw new Error(`${name}: since, until and measure_start must be times (Date, milliseconds or an ISO string)`);
  }
  return { ...win, start: measured ? win.start : win.since };
}

// Reads the transcript stores `roots` (the default one first, the config's extra roots after it) ONCE, from the oldest
// `since`, and returns one result per validated window, in their order. Result i is what a walk for window i alone
// returns: { since, until, measure_start, files, missing_roots, missing_indices, providers }. Each window sees a file
// whose mtime is at or after its own `since` (the `files` count too) and keeps its own seen set, so one record counts
// once inside a window and once in each window that holds it: nothing is deduplicated across windows. Records before
// measure_start are outside `measured`, the only token block pace and reference may read; limit events are not cut by
// it. Times in, times out: ISO-UTC, `until` null for an open window.
async function walk(roots, wins) {
  const res = wins.map((win) => ({ since: iso(win.since), until: win.until === null ? null : iso(win.until), measure_start: iso(win.start), files: 0, missing_roots: 0, missing_indices: [],
    providers: Object.fromEntries(PROVIDERS.map((p) => [p, empty()])) }));
  const seen = wins.map(() => new Set()), span = { oldest: Math.min(...wins.map((w) => w.since)), newest: Math.max(...wins.map((w) => w.until ?? Infinity)) };
  for (const [i, root] of roots.entries()) {
    if (!isDir(root)) { for (const r of res) { r.missing_indices.push(i); r.missing_roots++; } continue; }   // a store that is not mounted is seen, never silently empty
    for (const f of await transcripts(root, span.oldest)) {
      const open = [];
      wins.forEach((w, k) => { if (f.mtime >= w.since) { res[k].files++; open.push(k); } });   // as if this window walked alone
      if (open.length) await scanFile(f.file, wins, open, seen, res, span);
    }
  }
  return res.map(finish);
}
const noRoots = (name) => new Error(`${name}: roots must be an array of directories`);   // missing roots never read as "no transcripts"

// Several windows ({ since, until, measure_start }) of the same roots, from one walk and one read per file.
async function scanWindows({ roots, windows } = {}) {
  if (!Array.isArray(roots)) throw noRoots('scanWindows');
  if (!Array.isArray(windows)) throw new Error('scanWindows: windows must be an array of { since, until, measure_start }');
  return walk(roots, windows.map((w) => windowOf(w, 'scanWindows')));
}

// The window [since, until) and its measured block.
async function scan({ roots, since, until = null, measure_start = null } = {}) {
  if (!Array.isArray(roots)) throw noRoots('scan');
  return (await walk(roots, [windowOf({ since, until, measure_start }, 'scan')]))[0];
}

module.exports = { PROVIDERS, KIND_LABEL, providerOf, classifyLimit, kindOf, scan, scanWindows };
