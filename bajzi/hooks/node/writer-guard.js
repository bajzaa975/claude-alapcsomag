'use strict';
// PreToolUse writer guard for Edit, Write, MultiEdit and NotebookEdit, and for the writes a
// Bash/PowerShell command spells out: a bajzi plugin change is made only by the session started
// in the bajzi repo's main checkout. Installed copies (plugin cache, marketplace clone) are
// denied to every session; a bajzi repo tree is open only to that owner session, except
// main(R)/runtime/requests/ (the inbox, open to all). Known ceiling: without CLAUDE_PROJECT_DIR
// the owner test falls back to the current cwd, so a `cd` can move ownership. `node
// writer-guard.js notice` is the SessionStart inbox count. Fs only; the shell path loads saver-guard's
// parser on demand (inside check), so a broken saver chain never disables the file-edit tools.
// Fail mode: the file-edit tools fail open. A Bash/PowerShell command fails open too, except
// that a foreign session's command naming a bajzi tree (cmd or cwd contains `bajzi-plugins`) is
// refused on an internal error: an exception to Invariant 1, like amy-gate.
// ponytail: a token heuristic over the command text, not a shell parser. Still not caught: git
// writes (commit, checkout --, restore, reset, worktree add, also `git -C <tree>`), variable
// indirection (`$D/x`), python -c / node -e / git apply, find -delete, a verb behind a prefix command
// not in PC (e.g. `ionice`, `chroot`, `doas`) and other creative writes. A real shell
// parser if Claude starts routing around it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readInput, deny, logError, runHook, writeAll } = require('./lib/hook-io');

const COVERED = /^(?:Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell)$/;
const SHELL = /^(?:Bash|PowerShell)$/;
const RULE = 'bajzi-writer';
const MAX_UP = 40;
const INSTALLED_REASON = "Installed bajzi copies change only through a release and `claude plugin update`. Send the request to the session started in the bajzi repo main checkout.";
const INTERNAL_REASON = 'writer-guard could not check this command (internal error, logged to ~/.claude/bajzi/hook-errors.log); it touches a bajzi tree, so it is refused. Use Edit/Write, or send the request to the bajzi main checkout session.';
// a command word starts the text or follows a space/separator (saver-guard's SEP)
const SEP = String.raw`(?:^|[\s;&|(])`;
// a prefix word: an assignment, a compound keyword, or a prefix command with its options (an option may take one operand: `sudo -u x`) and numbers (`timeout 5`).
// An operand is never a digit or another prefix word, so each token parses one way (no exponential backtracking).
const KW = 'if|elif|while|until|then|do|else';
const PC = 'sudo|env|timeout|nice|xargs|time|command|exec|nohup|stdbuf';
const HEAD = String.raw`(?:[A-Za-z_]\w*=|(?:${KW}|${PC})(?!\S))`;
const PRE = String.raw`(?:[A-Za-z_]\w*=\S*|(?:${KW}|!)(?!\S)|(?:${PC})(?:[ \t]+(?:-\S+(?:[ \t]+(?!${HEAD})[^-\d\s!]\S*)?|\d\S*))*)`;
// a command start: the text, a separator, a block brace or find's -exec/-execdir/-ok/-okdir, then prefix words; a search word after `grep` is not one
const CMD = String.raw`(?:(?:^|[;&|(\n{])[ \t]*|[ \t]-(?:exec|execdir|ok|okdir)[ \t]+)(?:${PRE}[ \t]+)*`;
// find's start paths (after -H/-L/-P/-O<n>, before the first -option, `!` or `(`, default `.`) stand in for `{}` in the rest of that find
const FIND = /(^|[\s;&|(])find((?:[ \t]+-(?:[HLP]|O\d))*)((?:[ \t]+(?![-!(])[^\s;&|]+)*)([^\n;&|]*)/g;
const findSub = t => t.replace(FIND, (_, a, o, p, rest) => `${a}find${o}${p}${rest.replace(/(^|\s)\{\}(?=\s|$)/g, (__, b) => b + (p.trim() || '.'))}`);
const CD = new RegExp(String.raw`${SEP}(cd|pushd|Set-Location|sl)([^\n;&|]*)`, 'gi');
// the writer guard's own pass: every operand of a destructive verb (and of tee, whose parser pass sees no prefixes) is a target, a copy/link takes only its destination
const REMOVE = new RegExp(String.raw`${CMD}(?:rm|rmdir|unlink|truncate|shred|tee|mv|Remove-Item|ri|del|erase|Move-Item|mi|move|Rename-Item|rni|ren|Clear-Content|clc)(?=\s)([^\n;&|]*)`, 'gi');
const COPY = new RegExp(String.raw`${CMD}(?:cp|ln|install|Copy-Item|cpi|copy)(?=\s)([^\n;&|]*)`, 'gi');
const TO = /^(?:-t|--target-directory|-(?:[Dd][Ee][Ss][Tt][Ii][Nn][Aa][Tt][Ii][Oo][Nn]))$/;

// Comparison key: forward slashes, no trailing slash, lower-case on win32. Never shown to the user.
function key(p, platform) {
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? s.toLowerCase() : s;
}

function under(p, dir, platform) {
  return key(p, platform).startsWith(`${key(dir, platform)}/`);
}

function isBajziRoot(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, '.claude-plugin', 'marketplace.json'), 'utf8'));
    return !!m && m.name === 'bajzi-plugins';
  } catch {
    return false;   // missing, unreadable or not JSON: not a bajzi root, keep walking
  }
}

// The nearest ancestor of `dir` (itself included) that is a bajzi repo tree, or null.
function findTree(dir) {
  for (let i = 0; i < MAX_UP; i++) {
    if (isBajziRoot(dir)) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

// main(R), whether R is itself a main checkout, and whether main(R) can have an owner session. A `.git` file `gitdir: <main>/.git/worktrees/<n>`
// is a linked worktree of <main>; anything else that is not a `.git` dir counts as main(R) = R.
function mainOf(r) {
  const g = path.join(r, '.git');
  let st;
  try { st = fs.statSync(g); } catch { return { main: r, isMain: false, owned: false }; }
  if (st.isDirectory()) return { main: r, isMain: true, owned: true };
  const m = /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(fs.readFileSync(g, 'utf8'));
  const wt = m && /^(.+)\/\.git\/worktrees\/[^/]+$/.exec(path.resolve(r, m[1]).replace(/\\/g, '/'));
  return { main: wt ? path.resolve(wt[1]) : r, isMain: false, owned: !!wt };
}

function denied(reason) {
  return { kind: 'deny', rule: RULE, reason };
}

// The owner test, for the fail mode only: true when the session's start directory is a bajzi main
// checkout. A throw counts as "not maintainer".
function maintainer(cwd, projectDir) {
  try {
    const r0 = findTree(path.resolve(projectDir || cwd));
    return !!(r0 && mainOf(r0).isMain);
  } catch {
    return false;
  }
}

// Base directories of a command: cwd plus every `cd`/`pushd`/`Set-Location`/`sl` argument in the
// preprocessed text. `cd -`, a bare cd and an option-only form add nothing.
function baseDirs(s, cwd, ex) {
  const dirs = [cwd];
  for (const m of s.matchAll(CD)) {
    const tk = m[2].trim().split(/\s+/).filter(Boolean);
    let d = /^Set-Location$/i.test(m[1]) ? tk[tk.findIndex(a => /^-(?:Path|LiteralPath)$/i.test(a)) + 1] : tk.find(a => !a.startsWith('-'));
    if (!d || d === '-') continue;
    dirs.push(path.resolve(cwd, ex(d)));
  }
  return [...new Set(dirs)];
}

// null (allow) or the deny for the first guarded target of a shell command.
function shellDeny(cmd, cwd, ctx, parse) {
  const sg = require('./saver-guard');   // on demand: see the header
  parse = parse || sg.shellWrites;
  const joined = cmd.replace(/\\\r?\n/g, ' ');   // bash joins a backslash-newline: the parser sees the joined text too
  const s = sg.inert(sg.stripHeredoc(joined));
  // HOME-expanded; on win32 also the Git-Bash drive form /c/Users -> c:/Users
  const ex = t => {
    const q = t.replace(sg.HOME_VAR, () => ctx.home);
    return ctx.platform === 'win32' ? q.replace(/^\/([a-zA-Z])(?=$|\/)/, '$1:') : q;
  };
  const bases = baseDirs(s, cwd, ex);
  const f = findSub(s);
  const op = a => a && !a.startsWith('-') && a !== '+' && a !== '\\';   // `+` and the `\` of `\;` end a find -exec
  let first = null;
  // A raw token: HOME-expanded, judged once when absolute, against every base dir when relative.
  const guarded = t => {
    if (typeof t !== 'string' || !t) return false;
    const q = ex(t);
    let hit = false;
    for (const b of path.isAbsolute(q) ? [cwd] : bases) {
      const p = path.resolve(b, q);
      const d = classify(isBajziRoot(p) ? path.join(p, 'x') : p, cwd, ctx);   // the tree root itself (rm -rf <tree>)
      if (d) { hit = true; if (!first) first = d; }
    }
    return hit;
  };
  // saver-guard reports sed/perl -i files, redirects, tee and PowerShell writes here. Its DESTRUCT operands
  // (2nd argument true) are judged below instead: there every operand is a write, not only a protected one.
  parse(findSub(joined), () => true, (t, destruct) => !destruct && guarded(t));
  for (const m of f.matchAll(REMOVE)) for (const a of m[1].split(/[\s,]+/)) if (op(a)) guarded(a);
  for (const m of f.matchAll(COPY)) {
    const tk = m[1].trim().split(/[\s,]+/).filter(Boolean);
    const i = tk.findIndex(a => TO.test(a));
    guarded(i >= 0 ? tk[i + 1] : tk.filter(op).pop());
  }
  return first;
}

// The whole check, as main() and pre-tool.js run it: null or {kind:'deny', rule, reason}. An
// internal error is null (fail open) for the file-edit tools; for Bash/PowerShell see the header.
function check(input, { home = os.homedir(), platform = process.platform, projectDir = process.env.CLAUDE_PROJECT_DIR, parse } = {}) {
  const shell = !!(input && typeof input === 'object') && SHELL.test(input.tool_name);
  try {
    if (!input || typeof input !== 'object' || !COVERED.test(input.tool_name)) return null;
    const ti = input.tool_input;
    const cwd = input.cwd;
    if (!ti || typeof ti !== 'object' || typeof cwd !== 'string' || !cwd) return null;
    const raw = shell ? ti.command : input.tool_name === 'NotebookEdit' ? ti.notebook_path : ti.file_path;
    if (typeof raw !== 'string' || !raw) return null;
    const ctx = { home, platform, projectDir };
    return shell ? shellDeny(raw, cwd, ctx, parse) : classify(path.resolve(cwd, raw), cwd, ctx);
  } catch (err) {
    if (!shell) return null;
    logError('writer-guard', err, home);
    const cwd = String((input && input.cwd) || '');
    if (maintainer(cwd, projectDir)) return null;
    const cmd = String((input && input.tool_input && input.tool_input.command) || '');
    return `${cmd}\n${cwd}`.toLowerCase().includes('bajzi-plugins') ? denied(INTERNAL_REASON) : null;
  }
}

// The judgement of one resolved path: null, or the deny with its reason.
function classify(target, cwd, { home, platform, projectDir }) {
  for (const kind of ['cache', 'marketplaces']) {
    if (under(path.join(target, 'x'), path.join(home, '.claude', 'plugins', kind, 'bajzi-plugins'), platform)) return denied(INSTALLED_REASON);   // the dir itself too (rm -rf <dir>)
  }
  const r = findTree(path.dirname(target));
  if (!r) return null;
  const { main, owned } = mainOf(r);
  // The session's START directory (CLAUDE_PROJECT_DIR), not its current cwd, when the host sets it.
  const r0 = findTree(path.resolve(projectDir || cwd));
  if (r0 && mainOf(r0).isMain && key(r0, platform) === key(main, platform)) return null;
  const inbox = path.join(main, 'runtime', 'requests');
  if (under(target, inbox, platform)) return null;
  const to = `write it to ${path.join(inbox, '<YYYY-MM-DD>-<topic>.md')}`;
  if (!owned) return denied(`${main} is a bajzi tree with no main checkout (no .git directory, not a linked worktree), so no session can own it and nothing here is for you to change. Tell the user to open a session in the real bajzi repo main checkout.`);
  return denied(`bajzi plugin changes are made only by a session started in ${main} (the bajzi repo main checkout). Send the request with SendMessage to that session, or ${to}.`);
}

// SessionStart: {systemMessage} when `cwd` is inside a bajzi main checkout whose
// runtime/requests/ holds top-level *.md files, else null. Only reads dirs; may throw (the CLI
// runs it inside runHook).
function notice(cwd) {
  const r0 = findTree(path.resolve(cwd));
  if (!r0 || !mainOf(r0).isMain) return null;
  let n = 0;
  try {
    n = fs.readdirSync(path.join(r0, 'runtime', 'requests'), { withFileTypes: true })
      .filter(e => e.isFile() && /\.md$/i.test(e.name)).length;
  } catch {
    return null;
  }
  return n ? { systemMessage: `bajzi: ${n} pending plugin change request(s) in runtime/requests/ - handle each, then move it to runtime/requests/done/` } : null;
}

function main() {
  if (process.argv[2] === 'notice') {
    runHook('writer-guard-notice', () => {
      const i = readInput();
      const msg = notice(i && typeof i.cwd === 'string' && i.cwd ? i.cwd : process.cwd());
      if (msg) writeAll(JSON.stringify(msg));
    });
    return;
  }
  runHook('writer-guard', () => {
    const d = check(readInput());
    if (d) deny(d.reason, d.rule);
  });
}

if (require.main === module) main();

module.exports = { check, classify, notice };
