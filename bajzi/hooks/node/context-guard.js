'use strict';
// Context guard. One script, behaviour by hook_event_name:
//   PostToolUse: additionalContext warning, at most once per 5 tool calls, when used tokens >=
//     the soft limit (ORCH_CTX_LIMIT_TOKENS, a positive integer), else >= DEFAULT_WARN_TOKENS (200k); no tokens = no warning.
//   PreToolUse, main session only (a non-empty agent_id = sub-agent = always allow), used tokens >=
//     the hard limit (ORCH_CTX_HARD_TOKENS, a positive integer; unset / invalid / no tokens in the bridge = never block):
//     allow only Read/Grep/Glob, TaskOutput block:false, the handoff skill, Write/Edit/MultiEdit on
//     <root>/runtime/handoff/<name>.md or <root>/runtime/HANDOFF.md (root = env CLAUDE_PROJECT_DIR, the nearest
//     .git ancestor of cwd, or cwd) or the one absolute path in env ORCH_CTX_EXTRA_WRITE_PATH, Bash exactly
//     `git symbolic-ref --quiet --short HEAD` / ONE `brain digest|note|find` (one plain command),
//     mcp__orch-bus__ask_owner, mcp__orch-bus__owner_answered and ToolSearch select: for one or both.
//     Deny everything else (every Agent, Workflow, background launch, blocking TaskOutput included)
//     with exit 2 and ONE stderr line (CTX-HARD ..., naming the handoff file).
//   PreToolUse launches: in an app pane (soft limit known: the file or env ORCH_CTX_LIMIT_TOKENS) every Agent and Workflow
//     call counts as a background launch (run_in_background ignored); outside it only Workflow and Agent with
//     run_in_background === true. Soft first: app pane, tokens known and >= the limit -> deny (CTX-SOFT). Then a
//     background launch whose prompt has no `RESULT_FILE: runtime/results/<name>.md` line -> deny (BG-RESULT-FILE),
//     tokens or not. A web-fetch launch is exempt from the RESULT_FILE rule: it only reads a page for the session,
//     it writes no result file (the saver guard lets it pass on Haiku alone).
//   Never wired to UserPromptSubmit: prompts and slash commands are never blocked.
//   Both limits come from ctxLimits() (lib/hook-io.js) on every call: env ORCH_CTX_LIMIT_TOKENS /
//   ORCH_CTX_HARD_TOKENS, each overridden by the same-named positive integer in the JSON file at env
//   ORCH_CTX_LIMITS_FILE (absolute path, written by the app); a missing or malformed file leaves the env values.
// used = the bridge the status line writes, whatever its age (tokens only grow); missing / unparseable /
// future-dated / written before the session's last compaction = unknown = allow. Fails open on any
// internal error.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const { readInput, exitBlock, addContext, runHook, ctxLimits } = require('./lib/hook-io');
// Libs other than hook-io load inside runHook (F4): a partial install still fails open.
let readBridgeInfo, warnPath;
function loadLibs() { ({ readBridgeInfo, warnPath } = require('./lib/bridge')); }

const DEFAULT_WARN_TOKENS = 200000;
const WARN_EVERY = 5;
// `brain digest|note|find`, each argument a plain word, a '...' string or a "..." string without $ ` \.
// Arguments are separated by blanks only (never a newline); quotes never touch a neighbour. Bash only.
const BRAIN_ARG = '(?:[A-Za-z0-9._:/@=+,-]+|\'[^\']*\'|"[^$`\\\\"]*")';
const BRAIN_CMD = new RegExp(`^(?:[A-Za-z0-9._/-]*/)?brain[ \\t]+(?:digest|note|find)(?:[ \\t]+${BRAIN_ARG})*$`);
const BRAIN_TAIL = /[ \t]+2>\/dev\/null$/;
const HANDOFF_SKILLS = new Set(['bajzi:handoff', 'handoff']);
const HANDOFF_NAME = /^[a-z0-9._-]{1,60}\.md$/;
const RESULT_LINE = /^RESULT_FILE: runtime\/results\/[a-z0-9._-]+\.md\r?$/m;
const ABS = /^(?:\/|[A-Za-z]:\/)/;
const OPEN_TOOLS = new Set(['Read', 'Grep', 'Glob']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit']);

const slash = p => p.trim().replace(/\\/g, '/');

// Absolute, slash-normalised ('..' resolved, no trailing slash) form of p; relative paths resolve against base.
// shortcut: no symlink resolution, a link inside runtime/ can point outside; upgrade with fs.realpathSync.
const norm = (p, base) => {
  const f = slash(p);
  const n = path.posix.normalize(ABS.test(f) ? f : `${base}/${f}`);
  return n.length > 1 ? n.replace(/\/+$/, '') : n;
};
const winCase = p => (/^[A-Za-z]:/.test(p) ? p.toLowerCase() : p);

// The nearest ancestor of cwd (cwd included) holding .git (a folder or a worktree file), else null.
function gitRoot(cwd) {
  let d = cwd;
  for (;;) {
    if (fs.existsSync(`${d}/.git`)) return d;
    const up = path.posix.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

const cwdOf = input => (typeof input.cwd === 'string' && input.cwd.trim() ? norm(input.cwd, '/') : slash(process.cwd()));
// Canonical handoff root: the app reads runtime/handoff/<slug>.md relative to the pane root.
const projectDir = env => (typeof env.CLAUDE_PROJECT_DIR === 'string' && ABS.test(slash(env.CLAUDE_PROJECT_DIR)) ? norm(env.CLAUDE_PROJECT_DIR, '/') : null);
const canonicalRoot = (cwd, env) => projectDir(env) || gitRoot(cwd) || cwd;

// ORCH_CTX_EXTRA_WRITE_PATH: ONE absolute path; unset, empty, relative, with '*' or '..', or ending in a slash = ignored.
function extraPath(env) {
  const v = env.ORCH_CTX_EXTRA_WRITE_PATH;
  if (typeof v !== 'string') return null;
  const f = slash(v);
  return ABS.test(f) && !f.includes('*') && !f.split('/').includes('..') && !f.endsWith('/') ? norm(f, '/') : null;
}

// Write/Edit target allowed at hard: <root>/runtime/handoff/<name>.md (name [a-z0-9._-]{1,60}, direct child),
// <root>/runtime/HANDOFF.md, or the extra path; root = CLAUDE_PROJECT_DIR, the git root of cwd, or cwd.
function writeAllowed(file, cwd, env = {}) {
  if (typeof file !== 'string' || !file.trim()) return false;
  const abs = norm(file, cwd);
  const key = winCase(abs);
  const extra = extraPath(env);
  if (extra && key === winCase(extra)) return true;
  return [projectDir(env), gitRoot(cwd), cwd].some(r => {
    if (!r) return false;
    const pre = `${winCase(r)}/runtime/`;
    if (!key.startsWith(pre)) return false;
    const rest = abs.slice(pre.length);
    return /^HANDOFF\.md$/i.test(rest) || (rest.startsWith('handoff/') && HANDOFF_NAME.test(rest.slice(8)));
  });
}

// Branch -> handoff slug, the same rule as the skill and handoff-load.sh.
function slugOf(branch) {
  const s = branch.replace(/[A-Z]/g, c => c.toLowerCase()).replace(/[^a-z0-9._-]/gu, '-').replace(/-+/g, '-').replace(/^-+/, '').replace(/-+$/, '')
    .slice(0, 60).replace(/-+$/, '');
  return s || 'default';
}

// `git symbolic-ref --quiet --short HEAD` in cwd; a non-zero exit or empty output (detached, not a repo) = default.
function handoffSlug(cwd) {
  try {
    return slugOf(execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch {
    return 'default';
  }
}

// Exactly `git symbolic-ref --quiet --short HEAD` (the handoff slug) or one plain brain digest|note|find; nothing else.
function bashAllowed(command) {
  const cmd = typeof command === 'string' ? command.trim() : '';
  return cmd === 'git symbolic-ref --quiet --short HEAD' || BRAIN_CMD.test(cmd.replace(BRAIN_TAIL, ''));
}

function skillAllowed(tool, ti) {
  if (tool === 'Skill') {
    return ['skill', 'name', 'command'].some(k => typeof ti[k] === 'string' && HANDOFF_SKILLS.has(ti[k].trim().replace(/^\//, '')));
  }
  if (tool === 'SlashCommand') return typeof ti.command === 'string' && /^\/(?:bajzi:)?handoff(?:\s|$)/.test(ti.command.trim());
  return false;
}

const tiOf = input => (input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {});
const background = input => input.tool_name === 'Workflow' || tiOf(input).run_in_background === true;

const isAgent = t => t === 'Agent' || t === 'Task';
// A launch whose result lands after the handoff. App pane: every Agent/Workflow call, run_in_background ignored.
const launchesBackground = (input, app) => input.tool_name === 'Workflow' || (isAgent(input.tool_name) && (app || tiOf(input).run_in_background === true));
function launchText(input) {
  const ti = tiOf(input);
  if (input.tool_name === 'Workflow') return typeof ti.script === 'string' ? ti.script : JSON.stringify(ti.args === undefined ? '' : ti.args);
  return typeof ti.prompt === 'string' ? ti.prompt : '';
}

const OWNER_TOOLS = new Set(['mcp__orch-bus__ask_owner', 'mcp__orch-bus__owner_answered']);
function ownerSearchAllowed(query) {
  const q = typeof query === 'string' ? query.trim() : '';
  if (!q.startsWith('select:')) return false;
  const names = q.slice('select:'.length).split(/[ \t]*,[ \t]*/);
  return names.length <= 2 && names[0] !== names[1] && names.every(name => OWNER_TOOLS.has(name));
}

// True when this call may run above the hard token limit.
function allowedAtHard(input, env) {
  const tool = input.tool_name;
  const ti = tiOf(input);
  if (background(input)) return false;
  if (OPEN_TOOLS.has(tool) || OWNER_TOOLS.has(tool)) return true;
  if (tool === 'ToolSearch') return ownerSearchAllowed(ti.query);
  if (tool === 'TaskOutput') return ti.block === false;   // default is blocking
  if (WRITE_TOOLS.has(tool)) return writeAllowed(ti.file_path, cwdOf(input), env);
  if (tool === 'Bash') return bashAllowed(ti.command);
  return skillAllowed(tool, ti);
}

function shouldWarn(sessionId, dir) {
  const p = warnPath(sessionId, dir);
  if (!p) return false;
  let calls = null;
  try {
    const s = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (s && Number.isInteger(s.calls) && s.calls >= 0) calls = s.calls;
  } catch {
    calls = null;
  }
  const warn = calls === null || calls + 1 >= WARN_EVERY;
  const next = warn ? 0 : calls + 1;
  // Random tmp name opened with 'wx' (as in bridge.js): never follows a pre-planted file or symlink.
  const tmp = `${p}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let created = false;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ calls: next }), { flag: 'wx' });
    created = true;
    fs.renameSync(tmp, p);
  } catch {
    if (created) { try { fs.unlinkSync(tmp); } catch { /* nothing to clean up */ } }
  }
  return warn;
}

const fmtTokens = n => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

// Names the absolute handoff file (canonical root + slug), so the session writes it without any Bash step.
const hardLine = (tokens, hard, input, env) => {
  const cwd = cwdOf(input);
  return `CTX-HARD ${tokens}/${hard}: context hard limit. Only the handoff can be written now: write ${canonicalRoot(cwd, env)}/runtime/handoff/${handoffSlug(cwd)}.md (run /bajzi:handoff); if a decision is unrecorded, run one plain brain note '<one line, no single quote>' first; then stop. If the owner must act, one mcp__orch-bus__ask_owner card works (load it with ToolSearch query select:mcp__orch-bus__ask_owner). The app clears this session and continues you from the handoff.`;
};

function decide(input, { nowMs = Date.now(), dir, env = process.env } = {}) {
  if (!input || typeof input !== 'object') return { kind: 'allow' };
  const ev = input.hook_event_name;
  const block = (rule, reason) => ({ kind: 'deny', rule, exit2: true, reason });
  // Main session only: a non-empty agent_id is a sub-agent call, never denied for the parent's context.
  const sub = typeof input.agent_id === 'string' && input.agent_id !== '';
  if (ev === 'PreToolUse' && sub) return { kind: 'allow' };
  const info = readBridgeInfo(input.session_id, nowMs, dir);
  const tokens = info === null ? undefined : info.used_tokens;
  const { soft, hard } = ctxLimits(env);   // read once per call: the file may have changed since the last one
  if (ev === 'PreToolUse') {
    if (hard !== null && tokens !== undefined && tokens >= hard) {
      return allowedAtHard(input, env) ? { kind: 'allow' } : block('ctx-block-50', hardLine(tokens, hard, input, env));
    }
    if (!launchesBackground(input, soft !== null)) return { kind: 'allow' };
    if (soft !== null && tokens !== undefined && tokens >= soft) {
      return block('ctx-soft', `CTX-SOFT: context is at the soft limit (${tokens}/${soft}) and every Agent or Workflow launch in this pane runs in the background, so its result would land after the handoff; do not launch, finish the step inline or write the handoff with this work as the next step.`);
    }
    // A web-fetch launch needs no RESULT_FILE line (soft first: above the soft limit it is still refused like every launch).
    if (isAgent(input.tool_name) && tiOf(input).subagent_type === 'web-fetch') return { kind: 'allow' };
    if (!RESULT_LINE.test(launchText(input))) {
      return block('bg-result-file', 'BG-RESULT-FILE: this launch runs in the background; add a line "RESULT_FILE: runtime/results/<name>.md" (name: a-z 0-9 . _ - only) to its prompt, where the sub-agent writes its full result, then launch again.');
    }
    return { kind: 'allow' };
  }
  if (info === null) return { kind: 'allow' };
  if (ev === 'PostToolUse') {
    const limit = soft ?? DEFAULT_WARN_TOKENS;
    if (tokens === undefined || tokens < limit || !shouldWarn(input.session_id, dir)) return { kind: 'allow' };
    const at = `${fmtTokens(tokens)} tokens (warn at ${fmtTokens(limit)})`;
    return {
      kind: 'context',
      text: `[bajzi:ctx-warn-40] Context is at ${at}. Finish the current slice, take on no new scope, and write the handoff (/bajzi:handoff) or compact soon.`,
    };
  }
  return { kind: 'allow' };
}

// The whole check, as main() and pre-tool.js / post-tool.js run it (may throw: callers fail open).
function check(input) {
  loadLibs();
  return decide(input);
}

function main() {
  runHook('context-guard', () => {
    const d = check(readInput());
    if (d.kind === 'deny') exitBlock(d.reason);
    else if (d.kind === 'context') addContext('PostToolUse', d.text);
  });
}

if (require.main === module) main(); else loadLibs();

module.exports = { check, decide, DEFAULT_WARN_TOKENS, WARN_EVERY };
