'use strict';
// PreToolUse kill guard for Bash and PowerShell. Denies by-name process kills (taskkill /IM|/FI,
// pkill, killall, Stop-Process -Name, Get-Process <name> | Stop-Process / .Kill(), kill fed by
// pgrep/pidof, wmic process delete, Win32_Process Terminate), also inside bash -c / cmd /c /
// powershell -Command. Kills by PID pass. Pattern guard, not a shell parser: variable/command
// indirection and encoded commands pass. No off switch. Fails open.
const { readInput, deny, runHook } = require('./lib/hook-io');
// Libs other than hook-io load inside runHook (F4): a partial install still fails open.
let rules;
let scan;
function loadLibs() { rules = require('./lib/secret-rules'); scan = require('./lib/shell-scan'); }
const param = (...a) => scan.param(...a);
const substitutions = (...a) => scan.substitutions(...a);
const head = (...a) => scan.head(...a);
const nestedInner = (...a) => scan.nestedInner(...a);

// A word a pipeline feeds into: `$` (a split `$(...)`), `$_`, `$_.Id`, `$PSItem.Id`.
const PIPE_VAR = /^\$(?:_|psitem)?(?:\.|$)/i;
// A word holding a command substitution (a double-quoted one stays one word).
const SUBST = /\$\(|`/;
// kill flags whose value is a signal, not a target.
const SIGNAL_FLAGS = new Set(['-s', '-n', '--signal']);
const PS_KILLERS = new Set(['stop-process', 'spps', 'kill']);
const GET_PROCESS = new Set(['get-process', 'gps', 'ps']);
const WMI = new Set(['get-ciminstance', 'gcim', 'get-wmiobject', 'gwmi', 'invoke-cimmethod', 'icim', 'invoke-wmimethod']);
const MAX_DEPTH = 4;

// A kill/Stop-Process segment that names no PID of its own, i.e. takes its targets from a pipe
// (`$_`, `$_.Id`, an empty `-Id (...)`) or a `$(...)`/backtick substitution.
function fedKill(c) {
  if (c.xargs) return c.name === 'kill';
  if (!PS_KILLERS.has(c.name)) return false;
  return !c.args.some((a, k) => !a.startsWith('-') && !PIPE_VAR.test(a) && !SUBST.test(a) &&
    !(c.name === 'kill' && SIGNAL_FLAGS.has(c.args[k - 1])));
}

// A short label of the matched shape, or null.
function killByName(cmd, ps, depth = 0) {
  if (typeof cmd !== 'string' || !cmd.trim() || depth > MAX_DEPTH) return null;
  const segs = rules.segments(cmd).concat(...substitutions(cmd, ps).map(rules.segments));
  const cs = segs.map(head).filter(Boolean);
  let source = false;
  let sink = false;
  let wmiProc = false;
  let terminate = false;
  for (const c of cs) {
    const { name: n, args } = c;
    if (n === 'taskkill' && args.some(a => /^(\/\/?|-)(im|fi)(:|$)/i.test(a))) return 'taskkill by image name or filter';
    if (n === 'pkill' || n === 'killall') return n;
    if (n === 'kill') {
      const k = args.findIndex(a => param(a, 'name', 1) || param(a, 'processname', 2));
      if (k >= 0 && !/^\d+$/.test(args[k + 1] || '')) return 'kill -Name';
    } else if (PS_KILLERS.has(n) && args.some(a => param(a, 'name', 1) || param(a, 'processname', 2))) {
      return 'Stop-Process -Name';
    }
    if (n === 'wmic' && args.some(a => a.toLowerCase() === 'process') &&
      args.some(a => /^(delete|terminate)$/i.test(a))) return 'wmic process delete/terminate';
    if (GET_PROCESS.has(n) && !args.some(a => param(a, 'id', 2))) source = true;
    if (n === 'pgrep' || n === 'pidof') source = true;
    if (fedKill(c) || /\.kill$/i.test(n)) sink = true;
    if (WMI.has(n) && args.some(a => /win32_process/i.test(a))) wmiProc = true;
    if (/^(invoke-cimmethod|icim|invoke-wmimethod)$/.test(n) && args.some(a => /^terminate$/i.test(a))) terminate = true;
    if (/\.terminate$/i.test(n)) terminate = true;
    const inner = nestedInner(c);
    const hit = inner && killByName(inner, !/^(bash|sh|zsh|dash)$/.test(n), depth + 1);
    if (hit) return hit;
  }
  if (source && sink) return 'a process list selected by name piped into a kill';
  if (wmiProc && terminate) return 'Win32_Process Terminate';
  return null;
}

function decide(input) {
  if (!input || typeof input !== 'object' || !/^(?:Bash|PowerShell)$/.test(input.tool_name)) return null;
  const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : null;
  return ti ? killByName(ti.command, input.tool_name === 'PowerShell') : null;
}

function reasonFor(shape, tool) {
  return `kill-guard: ${tool} would kill processes by name (${shape}). Stop only processes you started, by the PID you got when you started them (taskkill /PID <pid> /F /T, Stop-Process -Id <pid>, kill <pid>). A by-name kill also hits other sessions, MCP servers and running night runs. If one is truly needed, ask the owner to run it. Note: this is a pattern guard, not a shell parser.`;
}

// The whole check, as main() and pre-tool.js run it: null or {kind:'deny', rule, reason}. May
// throw: callers fail open.
function check(input) {
  loadLibs();
  const shape = decide(input);
  return shape ? { kind: 'deny', rule: 'kill-guard', reason: reasonFor(shape, input.tool_name) } : null;
}

function main() {
  runHook('kill-guard', () => {
    const d = check(readInput());
    if (d) deny(d.reason, d.rule);
  });
}

if (require.main === module) main(); else loadLibs();

module.exports = { check, decide, reasonFor, head, nestedInner };
