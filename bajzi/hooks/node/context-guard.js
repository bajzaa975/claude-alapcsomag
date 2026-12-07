'use strict';
// Context guard. One script, behaviour by hook_event_name:
//   PostToolUse: additionalContext warning, at most once per 5 tool calls, when used tokens >=
//     env ORCH_CTX_LIMIT_TOKENS (a positive integer), else >= DEFAULT_WARN_TOKENS (200k); no tokens = no warning.
//   PreToolUse, main session only (a non-empty agent_id = sub-agent = always allow), used tokens >= env
//     ORCH_CTX_HARD_TOKENS (a positive integer; unset / invalid / no tokens in the bridge = never block):
//     allow only Read/Grep/Glob, TaskOutput block:false, the handoff skill, Write/Edit/MultiEdit on
//     <cwd>/runtime/handoff/*.md, <cwd>/runtime/HANDOFF.md or Amy's state file, and Bash `git status|diff --stat|
//     log|rev-parse` / `date` / ONE `brain digest|note|find` (one plain command); deny everything else
//     (every Agent, Workflow, background launch, blocking TaskOutput included) with exit 2 and ONE stderr
//     line (CTX-HARD ...).
//   PreToolUse launches: in an app pane (env ORCH_CTX_LIMIT_TOKENS a positive integer) every Agent and Workflow
//     call counts as a background launch (run_in_background ignored); outside it only Workflow and Agent with
//     run_in_background === true. Soft first: app pane, tokens known and >= the limit -> deny (CTX-SOFT). Then a
//     background launch whose prompt has no `RESULT_FILE: <path>` line -> deny (BG-RESULT-FILE), tokens or not.
//   Never wired to UserPromptSubmit: prompts and slash commands are never blocked.
// used = the bridge the status line writes; missing / unparseable / older than 60 s = unknown
// = allow. Fails open on any internal error.
const fs = require('node:fs');
const crypto = require('node:crypto');
const { readInput, exitBlock, addContext, runHook } = require('./lib/hook-io');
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
const SHELL_META = /[|;&><`\r\n]|\$\(/;
const HANDOFF_SKILLS = new Set(['bajzi:handoff', 'handoff']);
const AMY_STATE = /^(?:[dD]:\/AI\/amy\/state\.md|\/mnt\/d\/AI\/amy\/state\.md)$/i;
const OPEN_TOOLS = new Set(['Read', 'Grep', 'Glob']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit']);

const slash = p => p.trim().replace(/\\/g, '/');

// <cwd>/runtime/handoff/*.md, <cwd>/runtime/HANDOFF.md (relative or absolute under cwd) or Amy's state
// file; any '..' segment is refused. shortcut: a Windows cwd is compared case-insensitively, so a
// case-variant path is accepted there, as the file system does.
function writeAllowed(file, cwd) {
  if (typeof file !== 'string' || !file.trim()) return false;
  const f = slash(file);
  if (f.split('/').some(seg => seg === '..')) return false;
  if (AMY_STATE.test(f)) return true;
  const base = slash(cwd).replace(/\/+$/, '');
  const abs = /^(?:\/|[A-Za-z]:\/)/.test(f) ? f : `${base}/${f.replace(/^\.\//, '')}`;
  const win = /^[A-Za-z]:/.test(base);
  const pre = `${base}/`;
  if (!(win ? abs.toLowerCase().startsWith(pre.toLowerCase()) : abs.startsWith(pre))) return false;
  return /^runtime\/handoff\/[^/]+\.md$/i.test(abs.slice(pre.length)) || /^runtime\/HANDOFF\.md$/i.test(abs.slice(pre.length));
}

// Whitespace split that keeps "..." / '...' tokens whole (quotes dropped). Only ever called on a
// command already free of shell metacharacters.
function tokens(cmd) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmd)) !== null) out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

// One brain digest|note|find, or one plain read-only command: git status|log|rev-parse, git diff --stat [refs/paths], date. No file-writing
// options (git --output, --ext-diff; date -s/--set).
function bashAllowed(command) {
  const cmd = typeof command === 'string' ? command.trim() : '';
  if (BRAIN_CMD.test(cmd.replace(BRAIN_TAIL, ''))) return true;
  if (!cmd || SHELL_META.test(cmd)) return false;
  const t = tokens(cmd);
  const args = t.slice(2);
  if (t[0] === 'date') return !t.slice(1).some(a => /^(?:-s|--set)/.test(a));
  if (t[0] !== 'git') return false;
  if (args.some(a => /^--output(?:=|$)/.test(a) || a === '--ext-diff')) return false;
  if (t[1] === 'diff') return args[0] === '--stat' && args.slice(1).every(a => !a.startsWith('-'));
  return t[1] === 'status' || t[1] === 'log' || t[1] === 'rev-parse';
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

// True when this call may run above the hard token limit.
function allowedAtHard(input) {
  const tool = input.tool_name;
  const ti = tiOf(input);
  if (background(input)) return false;
  if (OPEN_TOOLS.has(tool)) return true;
  if (tool === 'TaskOutput') return ti.block === false;   // default is blocking
  if (WRITE_TOOLS.has(tool)) return writeAllowed(ti.file_path, typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd());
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

// A positive integer from an env value ('200000'), else null: unset or malformed = no limit.
function limitFrom(v) {
  return typeof v === 'string' && /^[0-9]+$/.test(v) && Number(v) > 0 ? Number(v) : null;
}

const fmtTokens = n => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

const hardLine = (tokens, hard) =>
  `CTX-HARD ${tokens}/${hard}: context hard limit. Only the handoff can be written now: run /bajzi:handoff, then stop. The app clears this session and continues you from the handoff.`;

function decide(input, { nowMs = Date.now(), dir, env = process.env } = {}) {
  if (!input || typeof input !== 'object') return { kind: 'allow' };
  const ev = input.hook_event_name;
  const block = (rule, reason) => ({ kind: 'deny', rule, exit2: true, reason });
  // Main session only: a non-empty agent_id is a sub-agent call, never denied for the parent's context.
  const sub = typeof input.agent_id === 'string' && input.agent_id !== '';
  if (ev === 'PreToolUse' && sub) return { kind: 'allow' };
  const info = readBridgeInfo(input.session_id, nowMs, 60, dir);
  const tokens = info === null ? undefined : info.used_tokens;
  if (ev === 'PreToolUse') {
    const hard = limitFrom(env.ORCH_CTX_HARD_TOKENS);
    if (hard !== null && tokens !== undefined && tokens >= hard) {
      return allowedAtHard(input) ? { kind: 'allow' } : block('ctx-block-50', hardLine(tokens, hard));
    }
    const soft = limitFrom(env.ORCH_CTX_LIMIT_TOKENS);
    if (!launchesBackground(input, soft !== null)) return { kind: 'allow' };
    if (soft !== null && tokens !== undefined && tokens >= soft) {
      return block('ctx-soft', `CTX-SOFT: context is at the soft limit (${tokens}/${soft}) and every Agent or Workflow launch in this pane runs in the background, so its result would land after the handoff; do not launch, finish the step inline or write the handoff with this work as the next step.`);
    }
    if (!/^\s*RESULT_FILE:\s*\S+/m.test(launchText(input))) {
      return block('bg-result-file', 'BG-RESULT-FILE: this launch runs in the background; add a line "RESULT_FILE: <path>" to its prompt saying where the sub-agent writes its full result, then launch again.');
    }
    return { kind: 'allow' };
  }
  if (info === null) return { kind: 'allow' };
  if (ev === 'PostToolUse') {
    const limit = limitFrom(env.ORCH_CTX_LIMIT_TOKENS) ?? DEFAULT_WARN_TOKENS;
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
