'use strict';
// PreToolUse saver guard: a session at L2/L3 that runs on Claude may not write code itself; writing is GLM's job
// (`glm -p`). Active only with the saver gate open (CC_WORKER_MODE set, or day-run on: the same
// rule as lib-saver-level.sh:saver_resolve) and an Anthropic provider: the write rules need
// level >= 2, the Agent rule (no Claude writer sub-agent) level >= 1. "Runs on Claude" is the provider (the host of
// ANTHROPIC_BASE_URL), never a model name: the main session is blocked whatever model it has (Opus at L2, Sonnet at L3),
// and the main thread is the hook input without agent_id/agent_type. One exception at L2 and L3, the card-gated
// fallback: while ~/.claude/bajzi/fallback-ok.json has `until` in the future (the owner approved a GLM peak or limit
// episode: worker --fallback-ok), the Claude fallback writers (FALLBACK_WRITERS) pass with model haiku or sonnet stated
// on the dispatch (sonnet only at L3), and such a sub-agent's own Edit/Write passes. Edit/Write
// outside runtime/, ~/.claude/ and tmpdir, a writing sub-agent, and an obvious Bash/PowerShell file
// write are denied; a shell target and the destination of a cp/mv may lie under <project>/runtime/ (review briefs,
// test output). The shell scan is skipped with BAJZI_SANDBOX=1: a Linux `split` session, where the OS sandbox
// judges shell writes. `worker --level/--set` is denied always (the user types `! worker --level N`); `worker
// --fallback-ok` is no level change and passes. L0 is the all-Claude override. Idle (non-Anthropic provider, closed
// gate, level < 2 for the write rules, < 1 for the Agent rule) the guard still refuses a write to a worker-mode file.
// Inside the Z.ai peak window a block stays a block; its log line says cause=peak. Every deny appends a line to
// <project>/runtime/routing-violations.log (project = CLAUDE_PROJECT_DIR, else cwd). Stdlib only; fails open.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readInput, deny, runHook } = require('./lib/hook-io');
const { resolveLevel, hostOf } = require('./lib/saver-level');
const { peakStatus } = require('./lib/peak');

const RULE = 'saver-guard';
const EDIT_TOOLS = /^(?:Edit|Write|MultiEdit|NotebookEdit)$/;
const BUILTIN_AGENTS = new Set(['Explore', 'Plan', 'claude-code-guide']);   // case-sensitive
const BAJZI_AGENTS = new Set(['bajzi:reviewer', 'bajzi:plan-critic']);   // case-insensitive; read-only at every saver level
// The Claude fallback writers, card-gated: during a GLM peak or limit episode the owner approves them (worker --fallback-ok
// writes ~/.claude/bajzi/fallback-ok.json) and they pass at L2 and L3 until the episode ends (fallbackOpen). Model haiku or
// sonnet stated on the dispatch at L2 (an id of theirs too), sonnet only at L3: no model or opus is refused. Without a valid
// marker they are refused like every other writer, at every level. The same names, read from `agent_type`, let that
// sub-agent's own Edit/Write through (inside the project only): a writer that may be dispatched may write.
const FALLBACK_WRITERS = /(?:^|:)(?:implementer|implementer-risk|fixer)$/i;
const FALLBACK_MODEL = /^(?:claude-)?(?:haiku|sonnet)(?:-\d.*)?(?:\[1m\])?$/i;   // haiku, sonnet, an id of theirs, the [1m] suffix; nothing else
const L3_FALLBACK_MODEL = /^(?:claude-)?sonnet(?:-\d.*)?(?:\[1m\])?$/i;
const WS = /[ \t\n\v\f\r]/g;
const WORKER_LEVEL = /(?:^|[\s;&|(`'"/\\])(?:worker(?:\.cmd)?|cc-router(?:\.js)?)(?=[\s;&|)`'"]|$)[^;&|\n]*?(?<![\w-])(?:--?)?(?:level|set)(?![-\w])/i;
const SEP = String.raw`(?:^|[\s;&|(])`;   // a command word starts the text or follows a space/separator
// a shell/eval wrapper whose quoted argument is then run as a command
const WRAP_ARG = new RegExp(String.raw`${SEP}(?:eval|(?:ba|z|da|k)?sh|pwsh|powershell|cmd)(?:\.exe)?(?:\s+[-/]\w+)*\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')`, 'gi');
const INPLACE = new RegExp(String.raw`${SEP}(sed|perl)(?=\s)([^;&|\n]*)`, 'g');
const SED_I = /^(?:-[a-zA-Z]*i|--in-place)/;
const PERL_I = /^-[0-9lanpsStTuUwWXcCfF]*i/;   // flags without an argument, then i: -Mstrict is not -i
const SED_SCRIPT_OPT = /^(?:-[a-zA-Z]*e|--expression|-f|--file)$/;
const PERL_SCRIPT_OPT = /^-[a-zA-Z]*[eE]$/;
const DESTRUCT = new RegExp(String.raw`${SEP}(?:rm|mv|cp|ln|truncate|Remove-Item|Move-Item|Copy-Item|Rename-Item|Clear-Content|del|erase|ri|mi|move|cpi|copy|rni|ren|clc)(?=\s)([^;&|\n]*)`, 'gi');
const REDIRECT = /(?<![-=])>>?\|?[ \t]*(&[\d-]|[^\s;&|<>()]+)?/g;
const TEE = /(?:^|[;&|(])\s*tee((?:[ \t]+[^\s;&|<>()]+)*)/g;
const PS_WRITE = new RegExp(String.raw`${SEP}(Set-Content|Add-Content|Out-File|New-Item)(?=\s|$)([^;|\n]*)`, 'gi');
const PS_PATH_OPT = /^-(?:Path|LiteralPath|FilePath)$/i;
const HEREDOC = /(?<!<)<<-?(?!<)[ \t]*(['"]?)([A-Za-z_]\w*)\1[^\n]*[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g;   // terminated only: an unterminated <<WORD strips nothing
const CODE_DIRS = new Set(['skills', 'agents', 'commands', 'hooks']);   // a .md here is plugin code (prompts, hooks), never a note
const SINKS =/^(?:\/dev\/null|&[\d-]|\$null)$/i;

const blockedReason = n => `saver-guard: this session is at L${n} but runs on Claude. Writing code is GLM's job here: run it as glm -p with the brief on stdin (Bash run_in_background). Risk slices (Tier 1) and debugging: glm -p on glm_model (glm-5.4). GLM peak or limit: the owner approves on a card, then run worker --fallback-ok, and the Claude fallback writers pass until the episode ends: bajzi:implementer, bajzi:implementer-risk or bajzi:fixer with model haiku or sonnet stated on the dispatch (at L3 sonnet only; never without a model, never opus). Shell writes reach <project>/runtime/ (review briefs, test output). A design doc or spec you author yourself: write it under runtime/ (allowed), then have glm -p copy it byte-for-byte to its place (cp, then cmp). Notes in .md files (not under skills/agents/commands/hooks, not SKILL.md) and files the owner lists in ~/.claude/bajzi/saver-data-paths are allowed. Owner override: type ! worker --level 0 in the prompt.`;
// The same deny at L1, where only the Agent rule is live (a main-thread code write passes, no fallback writer ever does): the L2/L3 text would
// send the session through a card approval that still ends in this deny. GLM down: the task parks behind the owner's card, then the main session does it itself.
const L1_AGENT_REASON = 'saver-guard: this session is at L1 (light), where a Claude writer sub-agent is refused, in the Z.ai peak window as outside it: code goes to glm -p with the brief on stdin (Bash run_in_background; a Tier 1 slice and debugging on glm_model, glm-5.4). When GLM is down (exit 75, the peak window, or 76, the 5-hour limit) the task parks and ONE owner card is posted per episode; after the owner approves, the main session does the task itself in its own thread, never a writer agent. Owner override: type ! worker --level 0 in the prompt.';
const GPT_BUILDER_REASON = 'saver-guard: a headless GPT builder runs alone: do the work yourself in this session, never start a sub-agent (Agent/Task).';
// The fallback marker (worker --fallback-ok writes {until, reason, set}): open only while it exists with `until` in the future.
function fallbackOpen(home, nowMs) {
  try { const u = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'bajzi', 'fallback-ok.json'), 'utf8')).until; return typeof u === 'string' && Date.parse(u) > nowMs; } catch { return false; }
}
const PROTECTED_REASON = 'saver-guard: this file controls the saver guard or the saver level; only the owner may change it (type it as a ! command in the prompt, which bypasses hooks).';
const SPLIT_REASON = 'saver-guard: in a split session write scratch files with the shell; the Edit tools write only <project>/runtime/ and ~/.claude/projects/*/memory/ outside the project, and never <project>/.git or <project>/.githooks; any other file (hooks, git config, settings) is changed by the owner only (type it as a ! command in the prompt).';
const HOME_VAR = /^(?:~|\$\{HOME\}|\$HOME|\$env:(?:HOME|USERPROFILE))(?=$|[/\\])/i;
const TMP_VAR = /^(?:\$\{(?:TMPDIR|TEMP|TMP)\}|\$(?:TMPDIR|TEMP|TMP)|\$env:(?:TMPDIR|TEMP|TMP))(?=$|[/\\])/i;
const UNRESOLVED_REASON = 'saver-guard: cannot resolve the real path of this file (dangling or looping symlink, or no access); refusing the write.';
const LEVEL_REASON = 'saver-guard: only the owner may change the saver level. Ask the owner to type ! worker --level <n> in the prompt (it bypasses hooks), or /bajzi:level <n>.';

// The real path of `a` the POSIX way: the components of the RAW path left to right, so a link is followed
// before a later `..` (`<tmp>/lh/../x` with lh -> <home>/.config is <home>/x). win32 and path.resolve collapse
// `..` by text first, so callers judge `forms()` (all three), never this one alone. The part that does not
// exist yet stays as a tail (a `..` there collapses). A dangling or looping symlink or any other realpath
// error throws.
const SEG = process.platform === 'win32' ? /[\\/]+/ : /\/+/;
function realPath(a) {
  if (!path.isAbsolute(a)) a = path.resolve(a);
  const root = path.parse(a).root;
  let cur = fs.realpathSync(root);
  const tail = [];
  for (const seg of a.slice(root.length).split(SEG)) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (tail.length) tail.pop(); else cur = path.dirname(cur);
    } else if (tail.length) {
      tail.push(seg);
    } else {
      const next = path.join(cur, seg);
      try {
        cur = fs.realpathSync(next);
      } catch (e) {
        if (e.code !== 'ENOENT' || fs.lstatSync(next, { throwIfNoEntry: false })) throw e;
        tail.push(seg);
      }
    }
  }
  return path.join(cur, ...tail);
}
// Path key as writer-guard.js: `/` separators, no trailing slash, lower-case on win32.
const norm = r => {
  const s = r.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? s.toLowerCase() : s;
};
// The key of the real path, so a symlink cannot hide its target and a symlinked allowed dir still matches (an unresolvable path keeps its lexical form).
function key(p) {
  let r = path.resolve(p);
  try { r = realPath(p); } catch { /* keep the lexical path */ }
  return norm(r);
}
// The key of the literal path: normalised (`..` collapsed), no link followed.
const lex = p => norm(path.resolve(p));
// The three forms of an absolute target: lexical (text-collapsed, no link), text-collapsed then real, link-first real.
// ponytail: three realpath calls per Edit/Write; cache them if the hook ever gets hot.
const forms = a => [lex(a), key(path.resolve(a)), key(a)];
// Both names of a dir (literal and real), so a linked dir matches by either.
const names = d => [lex(d), key(d)];

// The day-run mode file read of lib-saver-level.sh: the first existing of <project>/runtime/bajzi-mode,
// <home>/.claude/bajzi-mode alone decides; head -1, every whitespace removed, ASCII lower-case.
function dayRunOn(proj, home) {
  for (const f of [path.join(proj, 'runtime', 'bajzi-mode'), path.join(home, '.claude', 'bajzi-mode')]) {
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    if (!st.isFile()) continue;
    try {
      const line = fs.readFileSync(f, 'latin1').split('\n')[0];
      return line.replace(WS, '').replace(/[A-Z]/g, c => c.toLowerCase()) === 'day-run';
    } catch {
      return false;
    }
  }
  return false;
}

// A heredoc body is data (a glm brief, a commit message), not shell: keep only its header line,
// which still carries the command's own redirect (`cat <<EOF > src/x.js`).
const stripHeredoc = cmd => cmd.replace(HEREDOC, m => m.split('\n')[0]);
// Quoted text goes inert: its metacharacters go, its whitespace becomes `_` (so `-m "a -> b"`
// holds no redirect, while a quoted redirect target still resolves to a path).
const inert = cmd => cmd.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, q => q.slice(1, -1).replace(/[<>|;&]/g, '').replace(/\s/g, '_'));

// The name a link is created at, never its source: `ln SRC NAME` -> NAME; `ln SRC` -> basename(SRC); `ln SRC... DIR` -> DIR and
// DIR/basename(each SRC); `-t DIR` -> DIR/basename(each SRC). An unclear form counts every operand (fail closed).
function lnNames(text) {
  const toks = text.trim().split(/\s+/).filter(Boolean);
  const ops = [];
  let dir;
  for (let i = 0; i < toks.length; i++) {
    if (toks[i] === '--') { ops.push(...toks.slice(i + 1)); break; }   // every token after -- is an operand
    const m = /^(?:--target-directory(?:=(\S*))?|-[a-zA-Z]*t(\S*))$/.exec(toks[i]);
    if (m) { dir = m[1] || m[2] || toks[++i] || ''; continue; }
    if (!toks[i].startsWith('-')) ops.push(toks[i]);
  }
  if (dir !== undefined) return dir ? ops.map(o => path.join(dir, path.basename(o))) : ops;
  if (ops.length < 2) return ops.map(path.basename);
  const d = ops.pop();
  return [d, ...ops.map(o => path.join(d, path.basename(o)))];
}

// ponytail: a token heuristic over the command text, not a sandbox. A creative write (python -c,
// git apply, an unknown cmdlet alias) still passes; rm/mv/cp/ln/truncate and the PowerShell forms count only against a protected file. A real shell parser if Claude starts routing
// around it. Returns 0 (no write), 1 (a write outside the allowed dirs) or 2 (a protected file).
// This runs BEFORE the command, so a link the command itself plants does not exist yet: a write target that is the name a link gets
// at in the same command (`lnNames`) is a hit (the real path check cannot see it yet), and so is a target whose real path does not
// resolve (`unresolved(t)`, a dangling link: its literal name is all there is to judge). `same(a, b)` compares two spellings of one target.
// The destination of cp/mv: the -t/--target-directory value, else the last operand; null when unclear.
function copyDest(text) {
  const ops = [], toks = text.trim().split(/\s+/).filter(Boolean);
  let dir;
  for (let i = 0; i < toks.length; i++) {
    const m = /^(?:-t|--target-directory)(?:=(.*))?$/.exec(toks[i]);
    if (m) { dir = m[1] || toks[++i] || ''; continue; }
    if (toks[i] === '--') { ops.push(...toks.slice(i + 1)); break; }
    if (!toks[i].startsWith('-')) ops.push(toks[i]);
  }
  return dir !== undefined ? dir || null : ops.length >= 2 ? ops[ops.length - 1] : null;
}

// A link planted by an EARLIER command, or by anything but `ln` (cp -s, python), is not seen.
// `copy` (the saver guard): the destination of a cp/mv that is the command word of its segment is judged like a
// redirect target, by the allowed dirs and the unresolved-path rule only (so a copy or move into <project>/runtime/
// passes and one that leaves it with `..` or a link does not). Control files keep their rule as copy/move arguments.
function shellWrites(cmd, allowed, protectedPath, unresolved = () => false, same = (a, b) => a === b, copy = false) {
  const s = inert(stripHeredoc(cmd));
  let hit = 0;
  const links = [];   // the name each ln in this command creates its link at
  const target = t => {
    if (SINKS.test(t)) return;
    if (protectedPath(t)) hit = 2;
    else if (hit < 1 && (!allowed(t) || unresolved(t) || links.some(l => same(t, l)))) hit = 1;
  };
  for (const m of s.matchAll(DESTRUCT)) {   // before any target is judged: sed -i and perl -i included must see every link name
    const args = m[1].split(/[\s,]+/).filter(a => a && !a.startsWith('-'));
    if (args.some(a => protectedPath(a, true) || protectedPath(a, 'list'))) hit = 2;   // a worker-mode file or the data-file list as ANY argument (not bajzi-mode: /bajzi:mode mv -f writes it)
    if (/^[^A-Za-z]*ln(?=\s)/i.test(m[0])) links.push(...lnNames(m[1]));
    if (copy && /^[^A-Za-z]*[cm][pv](?=\s)/i.test(m[0]) && !/[^\s;&|(`]$/.test(s.slice(0, m.index).trimEnd())) {   // not `git mv`, `docker cp`: the first word of the segment
      const d = copyDest(m[1]);
      if (hit < 1 && d && (!allowed(d) || unresolved(d))) hit = 1;
    }
  }
  for (const m of s.matchAll(INPLACE)) {
    const sed = m[1] === 'sed';
    const args = m[2].split(/\s+/).filter(Boolean);
    if (!args.some(a => (sed ? SED_I : PERL_I).test(a))) continue;
    const files = [];
    let script = false;   // sed/perl take the script from the first operand unless -e/-f gave it
    for (let i = 0; i < args.length; i++) {
      if ((sed ? SED_SCRIPT_OPT : PERL_SCRIPT_OPT).test(args[i])) { script = true; i++; continue; }
      if (!args[i].startsWith('-')) files.push(args[i]);
    }
    if (!script) files.shift();
    if (!files.length) hit = Math.max(hit, 1);   // stdin or unclear: deny
    files.forEach(target);
  }
  for (const m of s.matchAll(REDIRECT)) if (m[1]) target(m[1]);
  for (const m of s.matchAll(TEE)) m[1].trim().split(/\s+/).forEach(t => { if (t && !t.startsWith('-')) target(t); });
  for (const m of s.matchAll(PS_WRITE)) {
    const args = m[2].trim().split(/\s+/).filter(Boolean);
    if (/^New-Item$/i.test(m[1]) && /(?:^|\s)-(?:ItemType|Type)\s+Directory(?:\s|$)/i.test(m[2])) continue;
    const named = args.findIndex(a => PS_PATH_OPT.test(a));
    const t = named >= 0 ? args[named + 1] : args[0];
    if (!t || t.startsWith('-')) hit = Math.max(hit, 1);   // no clear target: deny
    else target(t);
  }
  return hit;
}

function logLine(proj, now, word, cause, tool) {
  try {
    const dir = path.join(proj, 'runtime');
    fs.mkdirSync(dir, { recursive: true });
    const ts = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    fs.appendFileSync(path.join(dir, 'routing-violations.log'), `${ts}\tlevel=${word}\tcause=${cause}\ttool=${tool}\n`);
  } catch {
    // fail open: the log is a counter, never a reason to change the decision
  }
}

// null (allow) or {kind:'deny', rule, reason}. Any internal error is null (fail open).
function check(input, { env = process.env, home = os.homedir(), now = new Date(), tmpdir = os.tmpdir(), posixTmp = process.platform === 'win32' ? '' : '/tmp' } = {}) {
  try {
    if (!input || typeof input !== 'object') return null;
    const tool = input.tool_name;
    const ti = input.tool_input;
    const cwd = input.cwd;
    if (typeof tool !== 'string' || !ti || typeof ti !== 'object' || typeof cwd !== 'string' || !cwd) return null;
    const isEdit = EDIT_TOOLS.test(tool);
    const isAgent = tool === 'Agent' || tool === 'Task';
    const isShell = tool === 'Bash' || tool === 'PowerShell';
    if (!isEdit && !isAgent && !isShell) return null;

    const host = hostOf(env.ANTHROPIC_BASE_URL);
    const proj = String(env.CLAUDE_PROJECT_DIR || '') || cwd;
    const gate = String(env.CC_WORKER_MODE || '').replace(WS, '') !== '' || dayRunOn(proj, home);
    const { level, word } = resolveLevel({ env, home, sessionId: input.session_id, cwd: proj });
    // Idle (non-Anthropic provider, gate closed, level < 2): refuses a write to a worker-mode file (a `claude` planted there while the guard sleeps
    // would outrank the owner's later `worker --level N --global`) and, failing closed, an Edit to a device-prefixed or unresolvable target and a
    // shell write to a device-prefixed target or to an unresolvable target that is not a remove/move/copy/link argument.
    // The Agent rule is the only one active at L1 (main-thread edits stay allowed there): Claude keeps the main agent
    // and Haiku search only, so a Claude writer sub-agent is refused from level 1 up.
    const off = (host !== null && host !== 'anthropic.com' && !host.endsWith('.anthropic.com')) || !gate;
    const idle = off || level < 2;
    const blocked = (reason, cause = 'blocked') => {   // a headless GPT builder is refused below, before the Edit/shell paths use it
      logLine(proj, now, word, cause, tool);
      return { kind: 'deny', rule: RULE, reason };
    };
    // A headless GPT builder (gpt -p, set by the router) runs alone: every level, gate open or closed, any provider.
    if (isAgent && String(env.CC_GPT_BUILDER || '').replace(WS, '') === '1') return blocked(GPT_BUILDER_REASON, 'blocked');
    if ((off || level < 1) && isAgent) return null;
    // Card-gated fallback at L2/L3: the owner's marker is valid, so the three writer agents pass (haiku or sonnet at L2, sonnet only at L3).
    const open = level >= 2 && fallbackOpen(home, now.getTime());
    const fallbackModel = level === 3 ? L3_FALLBACK_MODEL : FALLBACK_MODEL;
    const fallbackDispatch = open && isAgent
      && FALLBACK_WRITERS.test(typeof ti.subagent_type === 'string' ? ti.subagent_type : '') && typeof ti.model === 'string' && fallbackModel.test(ti.model.trim());
    // The same, read from agent_type: the sub-agent's own Edit/Write (rule 1 allows it inside the project only).
    const fallbackAgent = open && FALLBACK_WRITERS.test(typeof input.agent_type === 'string' ? input.agent_type : '');

    // BAJZI_SANDBOX=1 (a Linux `split` session): the Edit tools are the only unsandboxed write path, so they get the narrow list.
    // Anything wider (~/.claude/hooks, ~/.gitconfig) lets a Write turn the excluded `git commit` into an unsandboxed hook run.
    const sandbox = env.BAJZI_SANDBOX === '1';
    // ponytail: in a split session the Edit tools write only runtime/ and memory, places the sandboxed shell cannot write, so no link can be
    // planted and no check-then-write race exists. The tmpdir is NOT in that list (the sandboxed shell writes it). The Windows tier (no sandbox)
    // keeps tmpdir allowed: an accepted limit there.
    const dirs = sandbox ? [path.join(proj, 'runtime')] : [path.join(proj, 'runtime'), path.join(home, '.claude'), tmpdir];
    const memory = String(env.CLAUDE_CONFIG_DIR || '') ? path.join(env.CLAUDE_CONFIG_DIR, 'projects') : path.join(home, '.claude', 'projects');
    // Absolute but NOT collapsed: realPath resolves the raw components (a link before a later `..`), as the OS does.
    const abs = p => {
      let q = p;
      for (const [re, dir] of [[HOME_VAR, home], [TMP_VAR, tmpdir]]) q = q.replace(re, () => dir);
      if (process.platform === 'win32') q = q.replace(/^\/tmp(?=$|\/)/, () => tmpdir).replace(/^\/([a-zA-Z])(?=$|\/)/, '$1:');   // Git-Bash /tmp and /c/Users; on POSIX /tmp is itself
      return path.isAbsolute(q) ? q : `${cwd}/${q}`;
    };
    // The most specific root wins: the longest prefix among the project and the allowed dirs (a tie goes to the project, listed first), so
    // inside the project only runtime/ is allowed, while memory/~/.claude/tmpdir stay allowed when they lie inside a $HOME or ~/.claude project.
    // Every form of the target must be allowed (dirs match by either name).
    const allowedK = k => {
      let best = -1;
      let ok = false;
      for (const [d, yes] of [[proj, false], ...dirs.map(d => [d, true])]) {
        for (const n of names(d)) if (k.startsWith(`${n}/`) && n.length > best) { best = n.length; ok = yes; }
      }
      return ok;
    };
    // Data files: a .md note (not under skills/agents/commands/hooks, not SKILL.md) or a file listed in <home>/.claude/bajzi/saver-data-paths.
    // Judged per form like the dirs: every form must pass, so a link or a `..` cannot carry a code file through. The list is read on demand in
    // its own try/catch (any error = no entries, the write stays denied); an entry matches by its literal path only (a link there fails the real forms).
    // Each form passes on its own, as a note or as a listed file.
    // A directory segment counts by the name win32 resolves it to: trailing dots/spaces and a `:stream` suffix are not part of it.
    const seg = s => s.replace(/:[^/]*$/, '').replace(/[. ]+$/, '');
    const mdOk = k => {
      const b = path.posix.basename(k).toLowerCase();
      return b.endsWith('.md') && b !== 'skill.md' && !b.includes(':') && !path.posix.dirname(k).toLowerCase().split('/').some(s => CODE_DIRS.has(seg(s)));
    };
    let listed = null;
    const listOk = k => {
      if (!listed) {
        try {
          listed = new Set(fs.readFileSync(path.join(home, '.claude', 'bajzi', 'saver-data-paths'), 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))
            .map(l => (l.startsWith('~/') ? path.join(home, l.slice(2)) : l)).filter(l => path.isAbsolute(l)).map(lex));
        } catch { listed = new Set(); }
      }
      return listed.has(k);
    };
    const dataOk = k => mdOk(k) || listOk(k);
    const allowed = p => { const f = forms(abs(p)); return f.every(allowedK) || f.every(dataOk); };
    // Split session: the lexical form under the LITERAL runtime/ or memory dir, every real form under that dir's real name, and no form in a
    // shell-writable root (a link there can be re-pointed between check and write).
    const memOk = r => /^[^/]+\/memory\/./.test(r);
    const inDir = (k, n, mem) => k.startsWith(`${n}/`) && (!mem || memOk(k.slice(n.length + 1)));
    const inProj = k => names(proj).some(n => k.startsWith(`${n}/`));
    const inGit = fm => [path.join(proj, '.git'), path.join(proj, '.githooks')].some(d => fm.some(k => names(d).some(n => k === n || k.startsWith(`${n}/`))));
    const shellWritable = k => [tmpdir, posixTmp].filter(Boolean).some(r => names(r).some(n => k === n || k.startsWith(`${n}/`)));   // no project exception: the dirs between the root and the project stay shell-writable
    const splitAllowed = a => {
      const [l, ...real] = forms(a);
      return !forms(a).some(shellWritable) && [[path.join(proj, 'runtime'), false], [memory, true]].some(([d, mem]) => inDir(l, lex(d), mem) && real.every(k => inDir(k, key(d), mem)));
    };
    // Files that switch the hooks off or lower the level: denied even inside the allowed dirs. Matched on the literal path AND the
    // real path (either = protected), so a link in the canonical place, or a linked dir above it, does not hide the name.
    const claude = path.join(home, '.claude');
    const sets = [lex, key].map(f => ({
      f,
      wfiles: [path.join(proj, 'runtime', 'worker-mode'), path.join(cwd, 'runtime', 'worker-mode'), env.CC_WORKER_MODE_FILE || '', path.join(claude, 'worker-mode')].filter(Boolean).map(f),
      list: [path.join(claude, 'bajzi', 'saver-data-paths')].map(f),
      files: [path.join(proj, 'runtime', 'bajzi-mode'), path.join(cwd, 'runtime', 'bajzi-mode'), path.join(proj, 'runtime', 'worker-mode'), path.join(cwd, 'runtime', 'worker-mode'), env.CC_WORKER_MODE_FILE || '',
        ...['bajzi-mode', 'worker-mode', 'cc-router.json'].map(n => path.join(claude, n)), path.join(claude, 'bajzi', 'saver-data-paths')].filter(Boolean).map(f),
      levelDirs: [path.join(env.BAJZI_HOME || home, '.claude', 'bajzi', 'sessions'), path.join(claude, 'bajzi', 'sessions'), env.BAJZI_STATUS_DIR || ''].filter(Boolean).map(f),
      settingsDirs: [claude, path.join(proj, '.claude')].map(f),
      plugins: f(path.join(claude, 'plugins')),
    }));
    const protectedPath = (p, onlyWorker = false) => {
      let fs3 = forms(abs(p));
      if (process.platform === 'win32') {   // name variants the OS resolves to the same file: trailing dots/spaces, `:stream`, 8.3 short names (only adds forms, so only adds denies)
        const r = path.resolve(abs(p));
        const v = r.slice(0, 2) + r.slice(2).replace(/:[^\\/]*/g, '').replace(/[. ]+(?=[\\/]|$)/g, '');
        let d = v;
        const tail = [];
        let nat = v;
        for (;;) {
          try { nat = path.join(fs.realpathSync.native(d), ...tail); break; } catch { /* up one level */ }
          const up = path.dirname(d);
          if (up === d) break;
          tail.unshift(path.basename(d));
          d = up;
        }
        fs3 = [...fs3, ...forms(v), norm(nat)];
      }
      return sets.some(s => fs3.some(k => {
        if (onlyWorker === 'list') return s.list.includes(k);   // the data-file list as a remove/move/copy/link argument (active state only)
        if (onlyWorker) return s.wfiles.includes(k);
        const dir = path.dirname(k);
        const base = path.basename(k);
        return s.files.includes(k) || k.startsWith(`${s.plugins}/`) ||
          (s.levelDirs.includes(dir) && base.endsWith('.level')) || (s.settingsDirs.includes(dir) && /^settings.*\.json$/.test(base));
      }));
    };
    // The real path of `p` does not resolve (a dangling or looping link, no access).
    const unresolved = p => {
      try { realPath(abs(p)); realPath(path.resolve(abs(p))); return false; } catch { return true; }
    };
    const rawDevice = p => process.platform === 'win32' && /^[\\/]{2}[?.][\\/]/.test(p);

    let write = false;
    if (isEdit) {
      const raw = tool === 'NotebookEdit' ? ti.notebook_path : ti.file_path;
      if (typeof raw !== 'string' || !raw) return null;
      if (rawDevice(raw)) return blocked(UNRESOLVED_REASON);   // raw \\?\ and \\.\ paths skip the Win32 name rules
      try { realPath(abs(raw)); realPath(path.resolve(abs(raw))); } catch { return blocked(UNRESOLVED_REASON); }   // fail closed for this check only
      // ponytail: while idle this also denies device-prefixed and unresolvable targets of ANY file (normal work never writes through those); narrow it if that ever bites.
      if (idle) return protectedPath(raw, true) ? blocked(PROTECTED_REASON) : null;
      if (protectedPath(raw)) return blocked(PROTECTED_REASON);   // never relaxes, not even in peak
      // Outside the project, a tmpdir nested inside it (the shell writes it), and the project's .git/.githooks (the excluded `git commit` runs hooks and git config unsandboxed): no agent or peak relaxation.
      const fm = forms(abs(raw));
      // A fallback writer edits INSIDE the project only: every form of the target under <project>, none under its .git/.githooks.
      // Outside the project, shell writes and the protected files stay denied for it.
      const writer = fallbackAgent && fm.every(inProj) && !inGit(fm);
      if (sandbox) {
        const ok = splitAllowed(abs(raw));
        // Same deny either way; the log tells a harmless scratch file (every form in a shell-writable root, none in the project) from a code write.
        if ((!ok && !fm.every(inProj)) || fm.some(shellWritable) || inGit(fm)) return blocked(SPLIT_REASON, fm.every(shellWritable) && !fm.some(inProj) ? 'scratch' : 'blocked');
        write = !ok && !writer;
      } else write = !allowed(raw) && !writer;
    } else if (isAgent) {
      const t = typeof ti.subagent_type === 'string' ? ti.subagent_type : '';
      write = !(BUILTIN_AGENTS.has(t) || BAJZI_AGENTS.has(t.toLowerCase()) || fallbackDispatch);
    } else {
      if (typeof ti.command !== 'string') return null;
      const cmd = ti.command.replace(/\\\r?\n/g, ' ');   // bash joins a backslash-newline
      // Quoted and heredoc text is data, unless a shell/eval wrapper may run it.
      // Second argument `destruct`: true only for an rm/mv/cp/ln/... argument, which removes or replaces a link instead of writing through it, so an unresolvable (dangling) path is no hit there.
      if (idle) return env.BAJZI_SANDBOX !== '1' && shellWrites(cmd, () => true, (p, destruct) => protectedPath(p, true) || rawDevice(p) || (!destruct && unresolved(p))) === 2 ? blocked(PROTECTED_REASON) : null;
      const bare = stripHeredoc(cmd);
      if (WORKER_LEVEL.test(inert(bare)) || [...bare.matchAll(WRAP_ARG)].some(m => WORKER_LEVEL.test(m[1] ?? m[2]))) return blocked(LEVEL_REASON);   // never relaxes, not even in peak
      if (env.BAJZI_SANDBOX === '1') return null;   // Linux `split` session: the OS sandbox judges shell writes, no heuristic false denies
      // A shell write target that does not resolve is denied like an Edit target (fail closed); two spellings of one target compare equal
      // (fully normalised: ./x, x, a/../x and the absolute form are one target).
      const w = shellWrites(cmd, allowed, protectedPath, unresolved, (a, b) => lex(abs(a)) === lex(abs(b)), true);
      if (w === 2) return blocked(PROTECTED_REASON);
      write = w === 1;
    }
    if (!write) return null;
    // Inside the Z.ai peak window the block stays a block; only the log word tells the peak-time denies apart.
    // At L1 only the Agent rule reaches this line, so the deny carries the L1 text.
    return blocked(level === 1 ? L1_AGENT_REASON : blockedReason(level), peakStatus(now.getTime()).inPeak ? 'peak' : 'blocked');
  } catch {
    return null;
  }
}

function main() {
  runHook('saver-guard', () => {
    const d = check(readInput());
    if (d) deny(d.reason, d.rule);
  });
}

if (require.main === module) main();

module.exports = { check, shellWrites, inert, stripHeredoc, HOME_VAR };
