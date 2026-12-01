'use strict';
// PreToolUse find-root-guard for Bash and PowerShell, Windows only: denies a `find` whose starting
// point is a whole disk (/, /c, /mnt/c, C:\ ...). On Windows Git-Bash it never finishes and leaks
// kernel handles. Pattern guard; also inside bash -c. Fails open.
const { readInput, deny, runHook } = require('./lib/hook-io');
// Libs other than hook-io load inside runHook: a partial install still fails open. No sibling check is required.
let rules;
let scan;
function loadLibs() { rules = require('./lib/secret-rules'); scan = require('./lib/shell-scan'); }

const ROOT = /^(?:\/|\/[a-z]|\/mnt\/[a-z]|\/cygdrive\/[a-z]|[a-z]:)[\/\\]*$/i;
const BASH_LIKE = /^(?:bash|sh|zsh|dash)$/;
// Git for Windows' own find: the only `find` a PowerShell/cmd command can mean besides Windows FIND.
const GIT_FIND = /(?:^|[\/\\])usr[\/\\]bin[\/\\]find(?:\.exe)?$/i;
const CD = new Set(['cd', 'pushd', 'sl', 'set-location']);
const MAX_DEPTH = 4;

// The disk-root starting point of a `find` segment's args, or null. `cwd`: a disk root an earlier
// `cd` moved to, which a relative or missing start then means.
function rootArg(args, cwd) {
  let i = 0;
  while (i < args.length && /^-(?:[HLP]|O\d?|D)$/.test(args[i])) i += args[i] === '-D' ? 2 : 1;
  let any = false;
  for (; i < args.length && !/^[-(!]/.test(args[i]); i++) {
    any = true;
    if (ROOT.test(args[i])) return args[i];
    if (cwd && /^\.(?:[\/\\]|$)/.test(args[i])) return cwd;
  }
  return any ? null : cwd || null;
}

// A shell that takes its script from stdin: no -c, no script file. Redirects (`>log`, `2>&1`) are
// not arguments; -o/-O take a value; the first other non-option word is a script file; -s reads stdin.
function readsScript(c) {
  if (!c || !BASH_LIKE.test(c.name) || scan.nestedInner(c)) return false;
  const a = c.args;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '>' || a[i] === '<' || a[i] === '<<') { i++; continue; }
    if (/^\d+$/.test(a[i]) && /^(?:>|<)$/.test(a[i + 1] || '')) continue;
    if (/^[-+][oO]$/.test(a[i])) { i++; continue; }
    if (/^-[a-z]*s/i.test(a[i]) && a[i][1] !== '-') return true;
    if (a[i] === '--') return !a[i + 1];
    if (!/^[-+]/.test(a[i])) return false;
  }
  return true;
}

// Heredoc bodies fed to a shell as its script (`bash <<'EOF'`, `cat <<'EOF' | bash`): commands, not data.
function scriptBodies(cmd) {
  const out = [];
  for (const m of cmd.matchAll(scan.HEREDOC)) {
    const before = cmd.slice(cmd.lastIndexOf('\n', m.index) + 1, m.index);
    const tail = m[1].replace(/^<<-?[ \t]*(['"]?)\w+\1/, '');
    const piped = tail.includes('|') ? tail.slice(tail.indexOf('|') + 1) : '';
    const heads = s => rules.segments(s).map(scan.head);
    if (readsScript(heads(before).pop()) || heads(piped).some(readsScript)) out.push(m[4]);
  }
  return out;
}

// `ps`: PowerShell or cmd, where a bare `find` is Windows FIND (harmless); only Git's find path counts.
function findRoot(cmd, ps, depth = 0, cwd = null) {
  if (typeof cmd !== 'string' || !cmd.trim() || depth > MAX_DEPTH) return null;
  const segs = rules.segments(cmd.replace(scan.HEREDOC, '$1')).concat(...scan.substitutions(cmd, ps).map(rules.segments));
  for (const c of segs.map(scan.head).filter(Boolean)) {
    if (CD.has(c.name)) {
      const t = c.args.find(a => !/^-/.test(a));
      cwd = t && ROOT.test(t) ? t : null;
    }
    const hit = c.name === 'find' && (!ps || GIT_FIND.test(c.word)) ? rootArg(c.args, cwd) : null;
    if (hit) return hit;
    const inner = scan.nestedInner(c);
    const r = inner && findRoot(inner, !BASH_LIKE.test(c.name), depth + 1, cwd);
    if (r) return r;
  }
  for (const body of scriptBodies(cmd)) {
    const r = findRoot(body, false, depth + 1);
    if (r) return r;
  }
  return null;
}

function decide(input, platform = process.platform) {
  if (platform !== 'win32') return null;
  if (!input || typeof input !== 'object' || !/^(?:Bash|PowerShell)$/.test(input.tool_name)) return null;
  const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : null;
  return ti ? findRoot(ti.command, input.tool_name === 'PowerShell') : null;
}

function reasonFor(root) {
  return `find-root-guard: a find over the whole disk (${root}) never finishes on Windows Git-Bash and leaks kernel handles until the PC needs a reboot. Search a specific folder instead (e.g. find ~/projects -name x), or use Glob/Grep.`;
}

// May throw: callers fail open.
function check(input, platform = process.platform) {
  loadLibs();
  const root = decide(input, platform);
  return root ? { kind: 'deny', rule: 'find-root-guard', reason: reasonFor(root) } : null;
}

function main() {
  runHook('find-root-guard', () => {
    const d = check(readInput());
    if (d) deny(d.reason, d.rule);
  });
}

if (require.main === module) main(); else loadLibs();

module.exports = { check, decide, reasonFor };
