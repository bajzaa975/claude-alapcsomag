'use strict';
// At render start drop a lapsed session override, then resolve the attended pane live.
// Claude Code statusLine command. Installed by /bajzi:setup to ~/.claude/bajzi/statusline.js
// (+ lib/). Line: model (effort) · Lx · branch* · task · ◎ goal N evals Xm · <used>k / <effective window> · Limit: <n>k · 5h NN% · 7d NN% · GLM NN% · Qn · peak ...
// Missing data = that field is omitted; never an error text. Side effects: writes the ctx
// bridge <tmpdir>/bajzi-ctx-<session_id>.json ({used_pct, used_tokens, ts}) that hooks/node/context-guard.js reads, and AFTER the
// line is out, <status dir>/<session_id>.line.json for an external orchestrator (spec §6.5, writeLine).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readInput, runHook, writeAll, ctxLimits } = require('./lib/hook-io');
// Libs other than hook-io load inside runHook (F4): a partial install still fails open.
let dropLapsed, enforcement, writeBridge, peakStatus, parts;
function loadLibs() {
  ({ dropLapsed, enforcement } = require('./lib/saver-level'));
  ({ writeBridge } = require('./lib/bridge'));
  ({ peakStatus } = require('./lib/peak'));
  parts = require('./lib/status-parts');
}

const SEP = ' \u00b7 ';
const C = { green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', reset: '\x1b[0m' };
const LINE_EVERY_S = 30;

function usedPct(input) {
  const cw = input && typeof input.context_window === 'object' && input.context_window ? input.context_window : null;
  const rem = cw ? cw.remaining_percentage : undefined;
  if (typeof rem !== 'number' || !Number.isFinite(rem)) return null;
  return Math.min(100, Math.max(0, Math.round(100 - rem)));
}

// Tokens in the context: current_usage input + cache creation + cache read; null without current_usage.
function usedTokens(input) {
  const cw = input && typeof input.context_window === 'object' && input.context_window ? input.context_window : null;
  const u = cw && cw.current_usage && typeof cw.current_usage === 'object' ? cw.current_usage : null;
  if (!u) return null;
  return Math.max(0, Math.round(['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']
    .reduce((a, k) => a + (typeof u[k] === 'number' && Number.isFinite(u[k]) ? u[k] : 0), 0)));
}

const pos = v => typeof v === 'number' && Number.isFinite(v) && v > 0;

// Infer the auto-compact window; context_window_size is only the model ceiling.
function windowSize(input) {
  const tokens = usedTokens(input);
  const cw = input?.context_window;
  const pct = cw?.used_percentage;
  if (!pos(tokens) || !Number.isFinite(pct) || pct < 10) return null;
  const max = pos(cw.context_window_size) ? cw.context_window_size : Infinity;
  const estimate = tokens * 100 / pct;
  // Cross-multiply so exact half-percent boundaries remain inclusive.
  const fits = size => size * (pct - 0.5) <= tokens * 100 && tokens * 100 <= size * (pct + 0.5);
  if (fits(max)) return max;
  for (const step of [100000, 50000, 10000]) {
    const size = Math.round(estimate / step) * step;
    if (fits(size)) return Math.min(size, max);
  }
  return Math.min(Math.round(estimate), max);
}

function fmtWindow(n) {
  const k = Math.round(n / 1000);
  return k >= 1000 ? `${Math.round(k / 100) / 10}M` : `${k}k`;
}

const wholeK = n => Math.round(n / 1000) + 'k';

// "<used>k / <effective window>[ · Limit: <n>k]", green < soft, yellow >= soft, red >= hard (hard only when set).
function ctxField(tokens, win, env, color) {
  const { soft: lim, hard } = ctxLimits(env);
  const text = wholeK(tokens) + (win ? ' / ' + fmtWindow(win) : '') + (lim ? SEP + 'Limit: ' + wholeK(lim) : '');
  if (!color) return text;
  const c = hard && tokens >= hard ? C.red : tokens >= (lim || 200000) ? C.yellow : C.green;
  return c + text + C.reset;
}

function fmtMins(m) {
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return h > 0 ? `${h}h ${mm}m` : `${mm}m`;
}

function peakPart(nowMs) {
  const p = peakStatus(nowMs);
  if (p.inPeak) return `peak now, ${fmtMins(p.minsToEnd)} left`;
  if (p.minsToStart !== null && p.minsToStart <= 120) return `peak in ${fmtMins(p.minsToStart)}`;
  return null;
}

function cwdOf(input) {
  const ws = input && typeof input.workspace === 'object' && input.workspace ? input.workspace : {};
  if (typeof ws.current_dir === 'string' && ws.current_dir) return ws.current_dir;
  if (input && typeof input.cwd === 'string' && input.cwd) return input.cwd;
  return process.cwd();
}

function render(input, opts = {}) {
  const inp = input && typeof input === 'object' ? input : {};
  const env = opts.env || process.env;
  const home = opts.home || os.homedir();
  dropLapsed({ env, home, sessionId: inp.session_id });
  const nowMs = opts.nowMs === undefined ? Date.now() : opts.nowMs;
  const color = opts.color === undefined ? !env.NO_COLOR : opts.color;
  const cwd = cwdOf(inp);
  const out = [];
  const model = inp.model && typeof inp.model.display_name === 'string' ? inp.model.display_name.trim() : '';
  const effort = (strOr(obj(inp.effort).level) || '').trim();
  if (model) out.push(effort ? `${model} (${effort})` : model);
  const { level, active, claudeOnly, anthropic } = enforcement({ env, home, sessionId: inp.session_id, cwd: strOr(obj(inp.workspace).project_dir) || cwd });   // the repo default sits at the project root; this session's level, spec §6.1
  if (anthropic && !active && !claudeOnly) {
    const warning = level ? `L${level} (GUARD OFF)` : 'L0 (NO GUARD)';
    out.push(color ? C.yellow + warning + C.reset : warning);
  } else out.push(level === 1 ? 'L1 (Qual.)' : level === 2 ? 'L2 (Opt.)' : 'L' + level);
  if (level) {
    const use = require('./lib/provider-use');
    const state = use.effective(home, nowMs);
    out.push(...use.labels(state, level));
    if (use.isTop(home, strOr(obj(inp.workspace).project_dir) || cwd, dir => parts.cachedRoot(dir, nowMs))) out.push('top');
  }
  const git = parts.gitInfo(cwd, nowMs);
  if (git) out.push(git.branch + (git.dirty ? '*' : ''));
  const task = parts.handoffTask(cwd);
  if (task) out.push(task);
  const goal = parts.goalStatus({ transcriptPath: inp.transcript_path, sessionId: inp.session_id, nowMs });
  if (goal) out.push(`\u25ce goal ${goal.evals} eval${goal.evals === 1 ? '' : 's'} ${fmtMins(goal.setAt === null ? 0 : Math.max(0, Math.floor((nowMs - goal.setAt) / 60000)))}`);
  const tokens = usedTokens(inp);
  if (tokens !== null) out.push(ctxField(tokens, windowSize(inp), env, color));
  const lim = obj(inp.rate_limits);
  const h5 = numOr(obj(lim.five_hour).used_percentage);
  if (h5 !== undefined) out.push(`5h ${Math.round(h5)}%`);
  const d7 = numOr(obj(lim.seven_day).used_percentage);
  if (d7 !== undefined) out.push(`7d ${Math.round(d7)}%`);
  let g = null;
  if (level >= 2) {
    g = parts.glmShare({ nowMs, home, env });
    if (g !== null) out.push(`GLM ${g}%`);   // share only at L2–L3: no target, no marker
  }
  const q = parts.openQueueCount(cwd);
  if (q > 0) out.push('Q' + q);
  const pk = peakPart(nowMs);
  if (pk) out.push(pk);
  if (opts.facts) Object.assign(opts.facts, { level, branch: git ? git.branch : undefined, glm: g === null ? undefined : g });
  return out.join(SEP);
}

const obj = v => (v && typeof v === 'object' ? v : {});
const strOr = v => (typeof v === 'string' && v ? v : undefined);
const numOr = v => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const METER_INTERVAL_MS = 5 * 60 * 1000;

function appendMeter(input, nowMs, env = process.env) {
  try {
    const limits = obj(input.rate_limits);
    const five = obj(limits.five_hour);
    const seven = obj(limits.seven_day);
    const fivePct = numOr(five.used_percentage);
    const sevenPct = numOr(seven.used_percentage);
    if (fivePct === undefined && sevenPct === undefined) return;
    const ts = Math.floor(nowMs / 1000);
    const sevenReset = numOr(seven.resets_at);
    if (seven.resets_at != null && !(sevenReset > ts)) return;

    const host = os.hostname();
    const dir = env.BAJZI_METER_DIR || path.join(os.homedir(), '.claude', 'bajzi');
    const stamp = path.join(dir, `meter-history.${host}.stamp`);
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.writeFileSync(stamp, '', { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST' || nowMs - fs.statSync(stamp).mtimeMs < METER_INTERVAL_MS) return;
      fs.unlinkSync(stamp);
      fs.writeFileSync(stamp, '', { flag: 'wx' });
    }
    const sample = {
      ts, sid: strOr(input.session_id) ?? null, host,
      five_pct: fivePct ?? null, seven_pct: sevenPct ?? null,
      five_reset: numOr(five.resets_at) ?? null, seven_reset: sevenReset ?? null,
    };
    fs.appendFileSync(path.join(dir, 'meter-history.jsonl'), JSON.stringify(sample) + '\n');
  } catch { /* best effort, including losing the stamp race */ }
}

// <status dir>/<session_id>.line.json (the status record contract, spec §6.5). Missing data = the
// key is omitted. Written only when the content changed or LINE_EVERY_S passed since the file's own
// ts (or the clock went back). `facts` = what render() computed: {level, branch, glm}.
function writeLine(input, facts, nowMs, env = process.env) {
  const ss = require('./lib/session-status');
  const inp = obj(input);
  if (typeof inp.session_id !== 'string' || !ss.SAFE_ID.test(inp.session_id)) return false;
  const ws = obj(inp.workspace);
  const model = obj(inp.model).display_name;
  const rec = {
    v: 1, session_id: inp.session_id, session_name: strOr(inp.session_name), cwd: cwdOf(inp),
    project_dir: strOr(ws.project_dir), git_worktree: strOr(ws.git_worktree), branch: facts.branch,
    model: typeof model === 'string' ? strOr(model.trim()) : undefined,
    ctx_pct: numOr(obj(inp.context_window).used_percentage), ctx_window: windowSize(inp) || undefined, cost_usd: numOr(obj(inp.cost).total_cost_usd),
    five_hour_pct: numOr(obj(obj(inp.rate_limits).five_hour).used_percentage),
    seven_day_pct: numOr(obj(obj(inp.rate_limits).seven_day).used_percentage),
    glm_share: facts.glm, bajzi_level: 'L' + facts.level,
  };
  const dir = ss.statusDir(env);
  const name = `${inp.session_id}.line.json`;
  const ts = Math.floor(nowMs / 1000);
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { prev = null; }
  if (prev && typeof prev.ts === 'number' && ts >= prev.ts && ts - prev.ts < LINE_EVERY_S
    && JSON.stringify(Object.assign({}, rec, { ts: prev.ts })) === JSON.stringify(prev)) return false;
  return ss.writeJson(dir, name, Object.assign({}, rec, { ts }));
}

function main() {
  runHook('statusline', () => {
    loadLibs();
    // The bridge ts is this render's start: a render that began before a compaction must end up as a
    // pre-compact value (lib/bridge.js clearBridge), never as a fresh high one written after it.
    const started = Date.now();
    const input = readInput() || {};
    const used = usedPct(input);
    if (used !== null) writeBridge(input.session_id, used, started, undefined, usedTokens(input) ?? undefined);
    const facts = {};
    writeAll(render(input, { facts }) + '\n');
    // After the line is out: a missing lib or a failed write never costs the status line.
    const nowMs = Date.now();
    appendMeter(input, nowMs);
    writeLine(input, facts, nowMs);
  });
}

if (require.main === module) main(); else loadLibs();

module.exports = { render, usedPct, writeLine, usedTokens, windowSize };
