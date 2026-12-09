'use strict';
// Shared stdin/stdout plumbing for the bajzi node hooks.
// Every hook FAILS OPEN: any internal error = exit 0 with no stdout (= allow), plus one line
// in ~/.claude/bajzi/hook-errors.log (capped at LOG_CAP). Never prints a stack trace.
// At most ONE JSON object is written per process: a second emit is ignored.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LOG_CAP = 256 * 1024;
let emitted = false;
let blockExit = 0;

function parseInput(raw) {
  if (typeof raw !== 'string') return null;
  const s = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).trim();
  if (!s) return null;
  try {
    const v = JSON.parse(s);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function readInput() {
  try {
    return parseInput(fs.readFileSync(0, 'utf8'));
  } catch {
    return null;
  }
}

// Writes the whole buffer to stdout, looping on short writes. A write failure (EPIPE when the
// reader went away, EAGAIN on a non-blocking pipe, ...) is swallowed: fail open even outside runHook.
function writeAll(text) {
  try {
    const buf = Buffer.from(text, 'utf8');
    let off = 0;
    let stalls = 0;
    while (off < buf.length) {
      const n = fs.writeSync(1, buf, off, buf.length - off);
      if (n > 0) { off += n; stalls = 0; } else if (++stalls > 100) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function write(obj) {
  if (emitted) return;
  emitted = true;
  writeAll(JSON.stringify(obj));
}

function allow() {
  // No output and exit 0 = allow. Kept as a function so call sites read as a decision.
}

function denyPayload(reason, rule) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `[bajzi:${rule}] ${reason}`,
    },
  };
}

function contextPayload(event, text) {
  return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
}

// Hard block (exit 2): ONE stderr line, no stdout JSON. Claude Code shows stderr to the model and
// blocks the tool call. Only for a decision made on purpose; every failure path still exits 0.
function exitBlock(line) {
  if (emitted) return;
  emitted = true;
  blockExit = 2;
  try { fs.writeSync(2, `${line}\n`); } catch { /* nothing more to do: exit code 2 alone still blocks */ }
}

function deny(reason, rule) { write(denyPayload(reason, rule)); }
function addContext(event, text) { write(contextPayload(event, text)); }

function logError(name, err, home = os.homedir()) {
  try {
    const dir = path.join(home, '.claude', 'bajzi');
    const file = path.join(dir, 'hook-errors.log');
    fs.mkdirSync(dir, { recursive: true });
    const msg = String((err && err.message) || err).replace(/[\r\n]+/g, ' ').slice(0, 300);
    const line = `${new Date().toISOString()} ${name} ${msg}\n`;
    let size = 0;
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size + Buffer.byteLength(line) > LOG_CAP) {
      const buf = fs.readFileSync(file);
      let keep = buf.subarray(Math.max(0, buf.length - LOG_CAP / 2));
      const nl = keep.indexOf(0x0a);
      keep = nl >= 0 ? keep.subarray(nl + 1) : Buffer.alloc(0);
      fs.writeFileSync(file, Buffer.concat([keep, Buffer.from(line)]));
    } else {
      fs.appendFileSync(file, line);
    }
  } catch {
    // The error log must never break a hook.
  }
}

// The combined tool-hook entries (pre-tool.js, post-tool.js): results of every check whose
// matcher covers the tool, in `checks` order ([name, covers(tool), load] rows). Each check fails
// open on its own: a throw (a missing module included) is logged under its name, the rest still run.
function runChecks(checks, input) {
  const tool = input && typeof input.tool_name === 'string' ? input.tool_name : '';
  const results = [];
  for (const [name, covers, load] of checks) {
    if (!covers(tool)) continue;
    try {
      const r = load().check(input);
      if (r) results.push(r);
    } catch (err) {
      logError(name, err);
    }
  }
  return results;
}

let handlersInstalled = false;

// fn MUST be synchronous: runHook awaits nothing and sets exitCode as soon as fn returns.
// As a safety net it also installs process-level uncaughtException / unhandledRejection handlers,
// so a stray async failure (a rejected promise, a throw in a timer) still exits 0 with no
// stdout/stderr and one log line -- but whatever that async work meant to emit is lost.
function runHook(name, fn) {
  if (!handlersInstalled) {
    handlersInstalled = true;
    const bail = err => {
      logError(name, err);
      process.exit(0);
    };
    process.on('uncaughtException', bail);
    process.on('unhandledRejection', bail);
  }
  try {
    fn();
  } catch (err) {
    logError(name, err);
  }
  process.exitCode = blockExit;
}

// A positive integer from an env value ('200000'), else null: unset or malformed = no limit.
// Shared by context-guard.js (the rule) and statusline.js (the display).
function limitFrom(v) {
  return typeof v === 'string' && /^[0-9]+$/.test(v) && Number(v) > 0 ? Number(v) : null;
}

// The soft (warn) and hard (block) limits of one hook call: the env values, each overridden by the
// field of the same name in the JSON file {"soft": n, "hard": n} at env ORCH_CTX_LIMITS_FILE (an
// absolute path; the app writes it, so a Settings change reaches a running session without a restart).
// A field counts only as a positive safe integer number. No file, a relative path, anything unreadable
// or malformed = both fields stay at the env values (fail-open, no log line). Cached by mtime + size,
// so two rewrites inside one mtime tick need a different file size to be seen.
// ponytail: one cache entry per path, first 8 paths; a hook is a fresh process per call, the cache is for tests.
const limitsCache = new Map();
const LIMIT_FILES_MAX = 8;
function ctxLimits(env) {
  const fromEnv = { soft: limitFrom(env.ORCH_CTX_LIMIT_TOKENS), hard: limitFrom(env.ORCH_CTX_HARD_TOKENS) };
  const file = env.ORCH_CTX_LIMITS_FILE;
  if (typeof file !== 'string' || !file || !path.isAbsolute(file)) return fromEnv;
  try {
    const st = fs.statSync(file);
    let c = limitsCache.get(file);
    if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size) {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      const ok = n => (Number.isSafeInteger(n) && n > 0 ? n : null);
      c = { mtimeMs: st.mtimeMs, size: st.size, soft: ok(v && v.soft), hard: ok(v && v.hard) };
      if (limitsCache.size >= LIMIT_FILES_MAX) limitsCache.clear();
      limitsCache.set(file, c);
    }
    return { soft: c.soft ?? fromEnv.soft, hard: c.hard ?? fromEnv.hard };
  } catch {
    return fromEnv;
  }
}

module.exports = {
  ctxLimits, limitFrom, parseInput, readInput, allow, deny, exitBlock, addContext, denyPayload, contextPayload, logError, runChecks, runHook, writeAll, LOG_CAP,
};
