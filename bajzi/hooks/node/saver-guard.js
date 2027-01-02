'use strict';
// PreToolUse saver guard: a session that runs on Claude follows its saver level's table because the guard refuses what
// the table forbids. Active only with the saver gate open (CC_WORKER_MODE set, or day-run on: the same rule as
// lib-saver-level.sh:saver_resolve) and an Anthropic provider. "Runs on Claude" is the provider (the host of
// ANTHROPIC_BASE_URL), never a model name: the main session is blocked whatever model it has, and the main thread is
// the hook input without agent_id/agent_type. Refusal 1 (Agent/Task) and refusal 2 (Edit/Write outside runtime/,
// ~/.claude/ and tmpdir, an obvious Bash/PowerShell file write) from level 1 up:
// Refusal 3 (bulk work on the main thread only, L1-L3): a Read of a file over 300 lines without limit 300 or less, a Grep/Glob
// over the whole project, a test/lint/build runner, a whole-file read in the shell. Warn mode (the default) allows and logs
// cause=warn; <home>/.claude/bajzi/saver-refusal3 with `deny` on its first line turns it into a deny. Lines starting with glm,
// gpt, worker or git are never flagged by refusal 3. Headless Claude and inline writes: refusal 2.
// - L1 Quality: GPT writes; Claude reads on Haiku, reviews on explicit opus and critiques plans on Fable.
// - L3 on Claude: only the Fable critic and a web-fetch on Haiku. No fallback writers at L1 or L3.
// Notes in .md files and the data files the owner lists pass at every level (dataOk); a shell target and the destination
// of a cp/mv may lie under <project>/runtime/ (review briefs, test output). The shell scan is skipped with
// BAJZI_SANDBOX=1 except for provider and pane controls (also protected while idle): a Linux `split` session, where the OS sandbox judges shell writes. `worker --level/--set` is denied
// always (the user types `! worker --level N`); `worker --fallback-ok` is no level change and passes. L0 is the
// all-Claude override. Idle (non-Anthropic provider, closed gate, level 0) the guard still refuses a write to a
// worker-mode file or a pane limits file. Inside the Z.ai peak window a block stays a block; its log line says cause=peak. Every deny, every
// Agent/Task dispatch that passes at L1-L3 and one heartbeat per session append a line to
// <project>/runtime/routing-violations.log (project = CLAUDE_PROJECT_DIR, else cwd). Stdlib only; fails open.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readInput, deny, runHook } = require('./lib/hook-io');
const { enforcement } = require('./lib/saver-level');
const { peakStatus, effective, isTop, reviewExemption } = require('./lib/provider-use');

const RULE = 'saver-guard';
const EDIT_TOOLS = /^(?:Edit|Write|MultiEdit|NotebookEdit)$/;
const BAJZI_AGENTS = new Set(['bajzi:reviewer', 'bajzi:plan-critic']);   // case-insensitive; L2 only (the plan critic at L1/L3 on Fable alone)
const FALLBACK_WRITERS = /(?:^|:)(?:implementer|implementer-risk|fixer)$/i;
// A model family word, an id of theirs, the [1m] suffix; nothing else (haikux, haiku,opus: refused).
const family = f => new RegExp(`^(?:claude-)?(?:${f})(?:-\\d.*)?(?:\\[1m\\])?$`, 'i');
const HAIKU_MODEL = family('haiku');   // Explore/Plan and web-fetch: read-only, on Haiku only
const FABLE_MODEL = family('fable');   // the plan critic at L1 and at L3 on a Claude main
const WS = /[ \t\n\v\f\r]/g;
const WORKER_LEVEL = /(?:^|[\s;&|(`'"/\\])(?:worker(?:\.cmd)?|cc-router(?:\.js)?)(?=[\s;&|)`'"]|$)[^;&|\n]*?(?<![\w-])(?:--?)?(?:level|set)(?![-\w])/i;
// Early hint only. The router enforces ownership on the actual argv. Restrict
// this to plain command lines and a single literal bash -c, not shell parsing.
const OWNER_PREFIX = String.raw`(?:(?:env|sudo|[A-Za-z_]\w*=[\w./-]*)[ \t]+)*`;
const OWNER_CALL = new RegExp(String.raw`^${OWNER_PREFIX}(?:[\w./-]+/)?(?:worker(?:\.cmd)?|(?:node[ \t]+(?:[\w./-]+/)?)?cc-router\.js)[ \t]+--(?:use[ \t]+(?:glm|gpt|both)|top[ \t]+(?:on|off))$`);
function ownerCommand(cmd) {
  const wrapped = /^bash[ \t]+-c[ \t]+(["'])([\w./= \t-]+)\1$/.exec(cmd.trim());
  if (wrapped) return OWNER_CALL.test(wrapped[2].trim());
  if (/[^\w./= \t;&|-]/.test(cmd)) return false;
  return cmd.split(/&&|\|\||[;|]/).some(part => OWNER_CALL.test(part.trim()));
}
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
// Refusal 3: a test/lint/build runner as the command word (after leading env assignments and `cd <dir> &&`), and the command words never flagged.
const RUNNER = /^(npm|pnpm|yarn) (run )?(test|lint|build)|^(node --test|pytest|ruff|eslint|tsc|make|cargo (test|build)|go test|shellcheck|bash \S*tests?\/)/;
const NEVER_BULK = /^(?:glm|gpt|worker|git)$/;
const NOT_TEXT = /\.(?:pdf|png|jpe?g|gif|webp|ico|bmp|zip|gz)$/i;   // read as an image or an archive: its bytes are no line count
const BULK = { a: 'a Read of a whole file over 300 lines', b: 'a Grep/Glob over the whole project', c: 'a test, lint or build run', d: 'a whole file over 300 lines read in the shell' };

const FLASH_FORM = env => `FLASH: glm -p --permission-mode bypassPermissions --settings "${denyList(env)}" --model haiku --effort high "<task>".`;
const mechanical = 'Mechanical Tier 2/3 writes and fixes (docs, rename, config, located one-file fix, small wiring, test-only): GLM Flash high, after 2 failed test rounds -> GPT sol high -> real programming (GPT astra low). Flash unavailable: GPT sol low -> GPT sol high -> real programming (GPT astra low). If unclear, use real programming. Respect writer family for fixes and SAVER-USE.md overrides.';
// L2: the main session stays on Claude; development runs on workers. The text must say so, or a session stops and asks the owner.
const blockedReason = (n, env) => `saver-guard: this session is at L${n} but runs on Claude. The main session stays on Claude and writes no code; development runs on headless workers, so this refusal is never a reason to stop or to ask the owner: dispatch the same work now as a worker (Bash run_in_background, brief on stdin). Real programming, Tier 1 or risk slices, debugging, builds, and documents or plans over 100 lines: gpt -p first: GPT_MODEL=astra GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings "${denyList(env)}" (Tier 1 or critical: GPT_EFFORT=high; documents and plans: GPT_MODEL=sol GPT_EFFORT=medium). ${FLASH_FORM(env)} ${mechanical} Real programming that failed on astra low: retry once with GPT_EFFORT=medium; GPT still failing: glm -p on glm_model (glm-5.4). Provider off: use SAVER-USE.md; never a Claude writer. Shell writes reach <project>/runtime/ (review briefs, test output). A design doc or spec you author yourself: write it under runtime/ (allowed), then have a worker (gpt -p or glm -p) copy it byte-for-byte to its place (cp, then cmp). Notes in .md files (not under skills/agents/commands/hooks, not SKILL.md) and files the owner lists in ~/.claude/bajzi/saver-data-paths are allowed. Owner override: type ! worker --level 0 in the prompt.`;
// L1 and a Claude main at L3: the L2 text would send the session through a card approval that
// still ends in this deny. The texts name the ready worker forms of their table row; {{WORKER_SETTINGS}} is the package
// deny list when the guard can find it, the placeholder as is when it cannot.
const denyList = env => [env.CLAUDE_PLUGIN_ROOT, path.join(__dirname, '..', '..')].filter(Boolean).map(r => path.join(r, 'lib', 'worker-deny.settings.json')).find(f => fs.existsSync(f)) || '{{WORKER_SETTINGS}}';
const GPT_FORM = env => `GPT: GPT_MODEL=sol GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings "${denyList(env)}" "<task>".`;
const QUALITY_CODE = env => `Code goes to gpt -p per SAVER-L1.md (GPT_MODEL=sol for mechanical changes and fixes: GPT sol low -> GPT sol high -> real programming (GPT_MODEL=astra GPT_EFFORT=low); unclear means programming; Tier 1: GPT_EFFORT=high). ${GPT_FORM(env)} GPT off: use L1, only GLM in SAVER-USE.md; both unavailable: park the task and post ONE info card per episode; no Claude writer fallback.`;
const QUALITY_READ = 'Use Explore, Plan or web-fetch with model haiku for read-only work.';
const WORKER_FORMS = env => `${FLASH_FORM(env)} ${GPT_FORM(env)} ${mechanical}`;
const G54_FORM = env => `G54: glm -p --permission-mode bypassPermissions --settings "${denyList(env)}" --effort high "<task>".`;
const PARK = 'GLM down (exit 75, 76 or 77): GPT. GLM and GPT both down: the task parks and ONE info card is posted per episode; never a Claude helper, and worker --fallback-ok opens nothing here. Owner override: type ! worker --level 0 in the prompt.';
const tableReason = (n, word, env) => {
  const route = n === 1 ? QUALITY_CODE(env) : `code goes to a headless worker. ${WORKER_FORMS(env)}`;
  const end = n === 1 ? 'Owner override: type ! worker --level 0 in the prompt.' : PARK;
  return `saver-guard: this session is at L${n} (${word}) but runs on Claude, so it writes no code itself: ${route} Notes in .md files (not under skills/agents/commands/hooks, not SKILL.md), files the owner lists in ~/.claude/bajzi/saver-data-paths, <project>/runtime/, ~/.claude and the tmpdir are allowed. ${end}`;
};
// The deny of an Agent/Task call at L1 and at L3 on a Claude main, by the class of helper asked for.
const HELPER_CLASS = {
  'bajzi:plan-critic': 'a plan critic: only bajzi:plan-critic with model fable passes here (Fable, at L1 and L3; the harm-plan verdict needs Fable)',
  'bajzi:reviewer': 'a Claude reviewer',
  'claude-code-guide': 'a Claude guide helper',
  'explore': 'a Claude search helper', 'plan': 'a Claude planning helper',
  'web-fetch': 'a web-fetch on anything but Haiku (the same call with model haiku passes here)',
};
// A writer's work is a code write, and refusal 2 denies that on the main thread here: a writer's text sends the work to a headless worker
// alone. Each other class names its table row: the reviewer the external path, the plan critic its G54 fallback, the readers the
// own-thread way out (a read of <= 300 lines, a note) or the flash rung.
const r1Reason = (n, word, env, type) => {
  const t = typeof type === 'string' ? type : ''; const low = t.toLowerCase(); const writer = FALLBACK_WRITERS.test(t);
  if (n === 1) {
    const route = low === 'bajzi:reviewer' ? 'at L1 the reviewer runs with model opus; state it explicitly on the dispatch. No reviewer fallback.'
      : low === 'bajzi:plan-critic' ? 'dispatch bajzi:plan-critic with model fable.'
      : writer || low === 'general-purpose' ? QUALITY_CODE(env) : `${QUALITY_READ} ${QUALITY_CODE(env)}`;
    return `saver-guard: this session is at L1 (${word}) but runs on Claude: dispatch refused by SAVER-L1.md: ${route}`;
  }
  const route = low === 'bajzi:reviewer' ? 'Reviews by writer family (dispatch.md `## External reviewer`): GPT -> G54 xhigh; GLM flash -> GPT sol medium; G54 or explicit GLM Tier 1 -> GPT astra high.'
    : low === 'bajzi:plan-critic' ? `Its fallback G54 high -> park: ${G54_FORM(env)}`
    : writer ? `Hand it to a headless worker: ${WORKER_FORMS(env)}`
    : `Do it in this thread (files <= 300 lines), or ${WORKER_FORMS(env)}`;
  return `saver-guard: this session is at L${n} (${word}) but runs on Claude: this is ${writer ? 'a Claude writer sub-agent' : HELPER_CLASS[low] || 'a Claude sub-agent'}, refused here whatever its model, in the Z.ai peak window as outside it. ${route} ${PARK}`;
};
const GPT_BUILDER_REASON = 'saver-guard: a headless GPT builder runs alone: do the work yourself in this session, never start a sub-agent (Agent/Task).';
const bulkReason = (n, word, env, line) => {
  const route = n === 1 ? `is delegated per SAVER-L1.md. ${QUALITY_READ}` : `goes to a headless worker. ${WORKER_FORMS(env)}`;
  return `saver-guard: this session is at L${n} (${word}) but runs on Claude, so its main thread does no bulk work itself: ${BULK[line]} ${route} Read a long file with limit 300 or less, search with a path inside the project. Owner override: type ! worker --level 0 in the prompt.`;
};
// Refusal 3 mode from <home>/.claude/bajzi/saver-refusal3 (a protected file, the owner writes it): `deny` on the first line denies, anything else or a missing file warns.
function refusal3Deny(claude) {
  try { return fs.readFileSync(path.join(claude, 'bajzi', 'saver-refusal3'), 'latin1').split('\n')[0].replace(WS, '').toLowerCase() === 'deny'; } catch { return false; }
}
const PROTECTED_REASON = 'saver-guard: this file controls the saver guard or the saver level; only the owner may change it (type it as a ! command in the prompt, which bypasses hooks).';
const SPLIT_REASON = 'saver-guard: in a split session write scratch files with the shell; the Edit tools write only <project>/runtime/ and ~/.claude/projects/*/memory/ outside the project, and never <project>/.git or <project>/.githooks; any other file (hooks, git config, settings) is changed by the owner only (type it as a ! command in the prompt).';
const HOME_VAR = /^(?:~|\$\{HOME\}|\$HOME|\$env:(?:HOME|USERPROFILE))(?=$|[/\\])/i;
const TMP_VAR = /^(?:\$\{(?:TMPDIR|TEMP|TMP)\}|\$(?:TMPDIR|TEMP|TMP)|\$env:(?:TMPDIR|TEMP|TMP))(?=$|[/\\])/i;
const UNRESOLVED_REASON = 'saver-guard: cannot resolve the real path of this file (dangling or looping symlink, or no access); refusing the write.';
const L0_REASON = 'saver-guard: this session is at Level 0. Claude models only (owner rule). Use a Claude sub-agent: bajzi:implementer or bajzi:fixer on Sonnet, or bajzi:reviewer. Launcher lines in a handoff or plan from another level are void here. Only the owner changes the level with /bajzi:level.';
// Match cc-router.js workerAdmin's first argument, including its bare spellings.
const WORKER_ADMIN = new Set([
  'mode', 'use', 'top', 'fallback-ok', 'reviewer', 'set-orchestrator-effort', 'set-effort',
  'set-model', 'set-fast-model', 'set-orchestrator-model', 'balance-install', 'balance-check',
  'balance-weekly', 'meter-reading', 'usage', 'routing-report', 'routing-selftest', 'step0', 'log', 'status', 'router-help',
]);
function l0Command(op, args, prefix) {
  if (op === 'node' && /(?:^|[\\/])cc-router\.js$/i.test(args[0])) {
    args.shift();
    op = 'cc-router.js';
  }
  if (op === 'cc-router.js') {
    const entry = prefix.findLast(w => w.startsWith('CC_ROUTER_ENTRY='));
    op = entry ? entry.slice('CC_ROUTER_ENTRY='.length).toLowerCase() : 'worker';
  }
  if (op === 'worker') {
    const admin = (args[0] || '').replace(/^--/, '');
    if (/^(level|set)(=|$)/.test(admin)) return 'level';
    return !WORKER_ADMIN.has(admin);
  }
  if (op === 'ccr') return args[0]?.toLowerCase() === 'code';
  return (op === 'glm' || op === 'gpt') && !(args.length === 1 && ['--version', '--help', '-v', '-h'].includes(args[0]));
}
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

// A heredoc body is data (a glm brief, a commit message), not shell: keep only its header line,
// which still carries the command's own redirect (`cat <<EOF > src/x.js`).
const stripHeredoc = cmd => cmd.replace(HEREDOC, m => m.split('\n')[0]);
// Quoted text goes inert: its metacharacters go, its whitespace becomes `_` (so `-m "a -> b"`
// holds no redirect, while a quoted redirect target still resolves to a path).
const inert = cmd => cmd.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, q => q.slice(1, -1).replace(/[<>|;&]/g, '').replace(/\s/g, '_'));

// Lines of a text file, or -1 when there is nothing to count: missing, not a regular file, under 8 KB, a read error. At most 2 MB is read.
function lineCount(f) {
  try {
    const st = fs.statSync(f);
    if (!st.isFile() || st.size < 8192 || NOT_TEXT.test(f)) return -1;
    const buf = Buffer.alloc(Math.min(st.size, 2 << 20));
    const fd = fs.openSync(f, 'r');
    let n;
    try { n = fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
    let lines = 0;
    for (let i = 0; i < n; i++) if (buf[i] === 10) lines++;
    return n > 0 && n === st.size && buf[n - 1] !== 10 ? lines + 1 : lines;   // a last line without its newline is a line too
  } catch {
    return -1;
  }
}
const big = f => lineCount(f) > 300;
// A shell text without its leading env assignments and `cd <dir> &&`, its command word without a directory.
const LEAD = /^(?:[A-Za-z_]\w*=\S*\s+|cd\s+\S+\s*&&\s*)/;
function lead(text) {
  let s = text.replace(/^[({\x60]+/, '').trim();
  for (let m; (m = LEAD.exec(s));) s = s.slice(m[0].length);
  return s.replace(/^\S+/, w => w.replace(/^.*[\\/]/, ''));
}

// ponytail: a token heuristic over the command text, not a shell parser: a read behind another command word (`echo $(cat
// big.js)`, `sudo cat`, `xargs`) is not seen. A real parser if the warning week's log shows it matters. Returns {line, word?}
// (a: Read of a file over 300 lines, b: a Grep/Glob with no path or the project root, c: a runner command word, d: a whole-file
// read in the shell) or null. A file whose line count cannot be told is never a hit.
function bulk(tool, ti, roots, abs) {
  if (tool === 'Read') {
    if (typeof ti.file_path !== 'string' || (ti.limit != null && Number(ti.limit) <= 300)) return null;
    return big(abs(ti.file_path)) ? { line: 'a' } : null;
  }
  if (tool === 'Grep' || tool === 'Glob') {
    return typeof ti.path !== 'string' || !ti.path || forms(abs(ti.path)).some(k => roots.includes(k)) ? { line: 'b' } : null;
  }
  if (typeof ti.command !== 'string') return null;
  const text = inert(stripHeredoc(ti.command));
  const head = lead(text);
  const word = head.split(/\s+/)[0];
  // never flagged: a worker line, a git line
  if (NEVER_BULK.test(word)) return null;
  const run = RUNNER.exec(head);
  if (run) return { line: 'c', word: run[0].split(/\s+/)[0] };
  for (const seg of text.split(/[;&|\r\n]+/)) {
    const toks = lead(seg).split(/\s+/).filter(Boolean);
    const opnds = toks.slice(1).filter(t => !t.startsWith('-'));
    const w = toks[0];
    if (w === 'cat' || w === 'less' || w === 'more') { if (opnds.some(f => big(abs(f)))) return { line: 'd' }; } else if (w === 'head' || w === 'tail') {
      let n = 0;
      for (let i = 1; i < toks.length; i++) {
        const m = /^-(?:n)?(\d+)$/.exec(toks[i]) || (toks[i] === '-n' && /^(\d+)$/.exec(toks[i + 1] || ''));
        if (m) n = Math.max(n, Number(m[1]));
      }
      if (n > 300 && opnds.some(f => big(abs(f)))) return { line: 'd' };   // no -n: the default 10 lines, never a hit
    } else if (w === 'sed' && toks.some(t => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(t) || /^--(quiet|silent)$/.test(t))) {
      const files = [];
      let own = true;   // without -e/-f the first operand is the script, not a file
      for (let i = 1; i < toks.length; i++) {
        if (/^(?:-[a-zA-Z]*[ef]|--expression|--file)$/.test(toks[i])) { own = false; i++; continue; }
        if (!toks[i].startsWith('-')) files.push(toks[i]);
      }
      if (own) files.shift();
      const last = Math.max(0, ...files.map(f => lineCount(abs(f))));   // `$` is the last line of the file
      for (const m of toks.join(' ').matchAll(/(\d+|\$),(\d+|\$)/g)) {
        if ((m[2] === '$' ? last : Number(m[2])) - Number(m[1]) + 1 > 300) return { line: 'd' };
      }
    }
  }
  return null;
}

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

// ponytail: a token heuristic over the command text, not a sandbox. A creative write (computed paths,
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
    if (/^New-Item$/i.test(m[1]) && /(?:^|\s)-(?:ItemType|Type)\s+(?:SymbolicLink|HardLink|Junction)(?:\s|$)/i.test(m[2])) {
      if (args.some(a => !a.startsWith('-') && protectedPath(a, true))) hit = 2;
    }
    const named = args.findIndex(a => PS_PATH_OPT.test(a));
    const t = named >= 0 ? args[named + 1] : args[0];
    if (!t || t.startsWith('-')) hit = Math.max(hit, 1);   // no clear target: deny
    else target(t);
  }
  return hit;
}

// One line of <project>/runtime/routing-violations.log: the fields that were always there first (level, cause), then the
// keys of kv that have a value. A value never carries whitespace (a tool_input string cannot forge a line or a key).
function logLine(proj, now, word, cause, kv) {
  try {
    const dir = path.join(proj, 'runtime');
    if (!fs.existsSync(dir)) return;   // never creates <project>/runtime/: a project without it may not ignore it in git
    const ts = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const tail = Object.keys(kv).filter(k => kv[k] !== undefined && kv[k] !== '').map(k => `${k}=${String(kv[k]).replace(/\s+/g, '_')}`);
    fs.appendFileSync(path.join(dir, 'routing-violations.log'), `${ts}\tlevel=${word}\tcause=${cause}\t${tail.join('\t')}\n`);
  } catch {
    // fail open: the log is a counter, never a reason to change the decision
  }
}

// The measurement heartbeat: once per session, on the guard's first call, a line even at L0 or with the gate closed, so a
// session that never tripped a rule is still counted. The marker is <status dir>/<SAFE_ID session id>.hb, the dir as
// session-status.js resolves it (`home` standing in for os.homedir(), as for the level file). One existsSync per call;
// any failure is silent.
function heartbeat(env, home, proj, now, word, sid, src, gate, anthropic) {
  try {
    const ss = require('./lib/session-status');
    if (typeof sid !== 'string' || !ss.SAFE_ID.test(sid)) return;
    const f = path.join(ss.statusDir(Object.assign({}, env, { BAJZI_HOME: env.BAJZI_HOME || home })), `${sid}.hb`);
    if (fs.existsSync(f)) return;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    let version = 'unknown';
    try { version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch { /* unknown */ }
    fs.writeFileSync(f, '', { flag: 'wx' });   // the marker first: a lost heartbeat at worst, never one per call
    logLine(proj, now, word, 'heartbeat', { src, gate: gate ? 'open' : 'closed', host: anthropic ? 'anthropic' : 'other', version, sid });
  } catch {
    // silent: the measurement never changes a decision
  }
}

// Read-only: the session check uses the same path rules without running a hook or writing a heartbeat.
function pathPolicy({ env, home, proj, cwd, tmpdir = os.tmpdir(), posixTmp = process.platform === 'win32' ? '' : '/tmp' }) {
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
  const controls = ['use','top-projects','glm-limit.json','gpt-limit.json'].map(n => path.join(claude,'bajzi',n));
  const sets = [lex, key].map(f => ({
    f,
    // The refusal 3 switch is a worker-mode file too: idle (L0, a non-Anthropic host) already refuses a write to it, so no session flips deny to warn.
    paneFile: env.ORCH_CTX_LIMITS_FILE && f(abs(env.ORCH_CTX_LIMITS_FILE)),
    paneDirs: [path.join(home, '.cache', 'orch-ctx-limits'), path.join(proj, 'runtime', 'ctx-limits'), path.join(cwd, 'runtime', 'ctx-limits')].map(f),
    providerFiles: controls.map(f),
    wfiles: [...controls, path.join(proj, 'runtime', 'worker-mode'), path.join(cwd, 'runtime', 'worker-mode'), env.CC_WORKER_MODE_FILE || '', path.join(claude, 'worker-mode'), path.join(claude, 'bajzi', 'saver-refusal3')].filter(Boolean).map(f),
    list: [...controls, path.join(claude, 'bajzi', 'saver-data-paths')].map(f),
    files: [...controls, path.join(proj, 'runtime', 'bajzi-mode'), path.join(cwd, 'runtime', 'bajzi-mode'), path.join(proj, 'runtime', 'worker-mode'), path.join(cwd, 'runtime', 'worker-mode'), env.CC_WORKER_MODE_FILE || '',
      ...['bajzi-mode', 'worker-mode', 'cc-router.json'].map(n => path.join(claude, n)), path.join(claude, 'bajzi', 'saver-data-paths'), path.join(claude, 'bajzi', 'saver-refusal3')].filter(Boolean).map(f),
    levelDirs: [path.join(env.BAJZI_HOME || home, '.claude', 'bajzi', 'sessions'), path.join(claude, 'bajzi', 'sessions'), env.BAJZI_STATUS_DIR || ''].filter(Boolean).map(f),
    settingsDirs: [claude, path.join(proj, '.claude')].map(f),
    plugins: f(path.join(claude, 'plugins')),
  }));
  const protectedPath = (p, onlyWorker = false) => {
    // A destructive command can name the app file through its exported variable.
    if (env.ORCH_CTX_LIMITS_FILE && /^\$(?:ORCH_CTX_LIMITS_FILE|\{ORCH_CTX_LIMITS_FILE\}|env:ORCH_CTX_LIMITS_FILE)$/i.test(p)) return true;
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
      const dir = path.dirname(k);
      if (k === s.paneFile || (k.endsWith('.json') && (s.paneDirs.includes(dir) || dir.endsWith('/runtime/ctx-limits')))) return true;
      if (onlyWorker === 'providers') return s.providerFiles.includes(k);
      if (onlyWorker === 'list') return s.list.includes(k);   // the data-file list as a remove/move/copy/link argument (active state only)
      if (onlyWorker) return s.wfiles.includes(k);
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
  const outside = p => rawDevice(p) || unresolved(p) || protectedPath(p) ||
    (sandbox ? !splitAllowed(abs(p)) || inGit(forms(abs(p))) : !allowed(p));
  return { outside, sandbox, abs, allowed, protectedPath, unresolved, rawDevice, claude, splitAllowed, inProj, shellWritable, inGit };
}

// null (allow) or {kind:'deny', rule, reason}. Any internal error is null (fail open).
function check(input, { env = process.env, home = os.homedir(), now = new Date(), tmpdir = os.tmpdir(), posixTmp = process.platform === 'win32' ? '' : '/tmp' } = {}) {
  let seen = null;   // what the catch needs to log cause=error
  try {
    if (!input || typeof input !== 'object') return null;
    const tool = input.tool_name;
    const ti = input.tool_input;
    const cwd = input.cwd;
    if (typeof tool !== 'string' || !ti || typeof ti !== 'object' || typeof cwd !== 'string' || !cwd) return null;
    const isEdit = EDIT_TOOLS.test(tool);
    const isAgent = tool === 'Agent' || tool === 'Task';
    const isShell = tool === 'Bash' || tool === 'PowerShell';
    const isRead = tool === 'Read' || tool === 'Grep' || tool === 'Glob';
    if (!isEdit && !isAgent && !isShell && !isRead) return null;

    const proj = String(env.CLAUDE_PROJECT_DIR || '') || cwd;
    const { level, word, src, gate, anthropic, active, claudeOnly } = enforcement({ env, home, sessionId: input.session_id, cwd: proj });
    const sid = typeof input.session_id === 'string' ? input.session_id : '';
    seen = { proj, word, tool, sid };
    // Idle (non-Anthropic provider, gate closed, level 0): refuses a write to a worker-mode file (a `claude` planted there while the guard sleeps
    // would outrank the owner's later `worker --level N --global`) and, failing closed, an Edit to a device-prefixed or unresolvable target and a
    // shell write to a device-prefixed target or to an unresolvable target that is not a remove/move/copy/link argument.
    // The non-Anthropic idleness is kept on purpose: a GPT or GLM main session and its sub-agents (read-only helpers included) rely on it,
    // never being refused by these rules.
    heartbeat(env, home, proj, now, word, sid, src, gate, anthropic);
    const idle = !active;   // refusals 1 and 2 are live together from level 1 up
    const agentKv = () => ({ agent: typeof (isAgent ? ti.subagent_type : input.agent_type) === 'string' ? (isAgent ? ti.subagent_type : input.agent_type) : undefined, model: isAgent && typeof ti.model === 'string' ? ti.model.trim() : undefined });   // a dispatch: the type and model asked for; a sub-agent's own call: its type
    const blocked = (reason, rule, cause = 'blocked', more) => {   // a headless GPT builder is refused below, before the Edit/shell paths use it
      logLine(proj, now, word, cause, Object.assign({ tool, rule, sid }, more));
      return { kind: 'deny', rule: RULE, reason };
    };
    // A headless GPT builder (gpt -p, set by the router) runs alone: every level, gate open or closed, any provider.
    if (isAgent && String(env.CC_GPT_BUILDER || '').replace(WS, '') === '1') return blocked(GPT_BUILDER_REASON, 'gpt-builder', 'blocked', agentKv());
    if (idle && isAgent) return null;

    const { sandbox, abs, allowed, protectedPath, unresolved, rawDevice, claude, splitAllowed, inProj, shellWritable, inGit } =
      pathPolicy({ env, home, proj, cwd, tmpdir, posixTmp });

    // Refusal 3, the main thread only (a sub-agent's hook input carries agent_id): L1-L3 on an Anthropic host with the gate open. Warn mode logs and
    // lets the other rules judge the same call; deny mode refuses here.
    if (!idle && !input.agent_id && (isRead || isShell)) {
      const hit = bulk(tool, ti, forms(cwd), abs);
      if (hit) {
        const more = { line: hit.line, word: hit.word };
        if (refusal3Deny(claude)) return blocked(bulkReason(level, word, env, hit.line), 'r3-bulk', 'blocked', more);
        logLine(proj, now, word, 'warn', { tool, rule: 'r3-bulk', sid, ...more });
      }
    }
    if (isRead) return null;

    let write = false;
    if (isEdit) {
      const raw = tool === 'NotebookEdit' ? ti.notebook_path : ti.file_path;
      if (typeof raw !== 'string' || !raw) return null;
      if (rawDevice(raw)) return blocked(UNRESOLVED_REASON, 'unresolved');   // raw \\?\ and \\.\ paths skip the Win32 name rules
      try { realPath(abs(raw)); realPath(path.resolve(abs(raw))); } catch { return blocked(UNRESOLVED_REASON, 'unresolved'); }   // fail closed for this check only
      // ponytail: while idle this also denies device-prefixed and unresolvable targets of ANY file (normal work never writes through those); narrow it if that ever bites.
      if (idle) return protectedPath(raw, true) ? blocked(PROTECTED_REASON, 'protected') : null;
      if (protectedPath(raw)) return blocked(PROTECTED_REASON, 'protected');   // never relaxes, not even in peak
      // Outside the project, a tmpdir nested inside it (the shell writes it), and the project's .git/.githooks (the excluded `git commit` runs hooks and git config unsandboxed): no agent or peak relaxation.
      const fm = forms(abs(raw));
      if (sandbox) {
        const ok = splitAllowed(abs(raw));
        // Same deny either way; the log tells a harmless scratch file (every form in a shell-writable root, none in the project) from a code write.
        if ((!ok && !fm.every(inProj)) || fm.some(shellWritable) || inGit(fm)) return blocked(SPLIT_REASON, 'split', fm.every(shellWritable) && !fm.some(inProj) ? 'scratch' : 'blocked', agentKv());
        write = !ok;
      } else write = !allowed(raw);
    } else if (isAgent) {
      const t = typeof ti.subagent_type === 'string' ? ti.subagent_type : '';
      const model = typeof ti.model === 'string' ? ti.model.trim() : '';
      // L1 requires the explicit opus alias: the reviewer's frontmatter defaults to Sonnet.
      const type = t.toLowerCase();
      const reader = t === 'web-fetch' || ((level === 1 || level === 2) && (t === 'Explore' || t === 'Plan'));
      const restricted = level === 2 && effective(home, now.getTime()).only !== 'both';
      const reviewer = restricted && type === 'bajzi:reviewer' && (model.toLowerCase() === 'sonnet' ||
        (model.toLowerCase() === 'opus' && isTop(home, proj)));
      const passes = (reader && HAIKU_MODEL.test(model))
        || (level === 1 && type === 'bajzi:reviewer' && model.toLowerCase() === 'opus')
        || (level !== 2 && type === 'bajzi:plan-critic' && FABLE_MODEL.test(model))
        || (level === 2 && (restricted ? reviewer || (type === 'bajzi:plan-critic' && !family('opus').test(model)) : BAJZI_AGENTS.has(type)));
      if (passes) {   // an allowed dispatch is counted too: a session with allow lines and no deny is a leak only next to a deny loop, never alone
        if (reviewer && model.toLowerCase() === 'opus') reviewExemption(home, input, true, env);
        logLine(proj, now, word, 'allow', { tool, rule: 'r1-agent', sid, agent: t, model });
        return null;
      }
      write = true;
    } else {
      if (typeof ti.command !== 'string') return null;
      const cmd = ti.command.replace(/\\\r?\n/g, ' ');   // bash joins a backslash-newline
      // Quoted and heredoc text is data, unless a shell/eval wrapper may run it.
      // Second argument `destruct`: true only for an rm/mv/cp/ln/... argument, which removes or replaces a link instead of writing through it, so an unresolvable (dangling) path is no hit there.
      const bare = stripHeredoc(cmd);
      if (ownerCommand(ti.command))
        return blocked('Only the owner may change these settings via /bajzi:use or /bajzi:top.', 'level', 'blocked', agentKv());
      if (env.BAJZI_SANDBOX === '1' && shellWrites(cmd, () => true, p => protectedPath(p, 'providers')) === 2)
        return blocked(PROTECTED_REASON, 'protected', 'blocked', agentKv());
      if (claudeOnly) {
        const hit = require('./inline').findCommand(cmd, l0Command);
        if (hit === 'level') return blocked(LEVEL_REASON, 'level', 'blocked', agentKv());
        if (hit) return blocked(L0_REASON, 'l0-claude-only', 'blocked', agentKv());
      }
      if (idle) return env.BAJZI_SANDBOX !== '1' && shellWrites(cmd, () => true, (p, destruct) => protectedPath(p, true) || rawDevice(p) || (!destruct && unresolved(p))) === 2 ? blocked(PROTECTED_REASON, 'protected', 'blocked', agentKv()) : null;
      if (WORKER_LEVEL.test(inert(bare)) || [...bare.matchAll(WRAP_ARG)].some(m => WORKER_LEVEL.test(m[1] ?? m[2]))) return blocked(LEVEL_REASON, 'level', 'blocked', agentKv());   // never relaxes, not even in peak
      // Preserve the original shell decision, even if the separate inline scan fails open.
      const w = sandbox ? 0 : shellWrites(cmd, allowed, protectedPath, unresolved, (a, b) => lex(abs(a)) === lex(abs(b)), true);
      if (w === 2) return blocked(PROTECTED_REASON, 'protected', 'blocked', agentKv());
      write = w === 1;
      if (!write) {
        const inline = require('./inline').inspect(cmd, cwd, p => SINKS.test(p) ||
            (!rawDevice(p) && !protectedPath(p) && !unresolved(p) &&
              (allowed(p) || (sandbox && forms(abs(p)).every(k => shellWritable(k) && !inProj(k))))));
        if (inline?.warn) logLine(proj, now, word, 'warn', { tool, rule: inline.warn, sid });
        else if (inline) {
          const route = level === 2 ? blockedReason(level, env) : tableReason(level, word, env);
          return blocked(inline === 'r2-claude-p' ? `Headless Claude is not allowed. ${route}` : route,
            inline, peakStatus(now.getTime()).inPeak ? 'peak' : 'blocked', agentKv());
        }
      }
    }
    if (!write) return null;
    // Inside the Z.ai peak window the block stays a block; only the log word tells the peak-time denies apart.
    // No legacy marker opens a writer.
    const inPeak = peakStatus(now.getTime()).inPeak ? 'peak' : 'blocked';
    const more = agentKv();
    if (isAgent) return blocked(level === 2 ? blockedReason(level, env) : r1Reason(level, word, env, more.agent), 'r1-agent', inPeak, more);
    return blocked(level === 2 ? blockedReason(level, env) : tableReason(level, word, env), isEdit ? 'r2-edit' : 'r2-shell', inPeak, more);
  } catch (e) {
    // fail open: the decision stays null. The line names the tool and the start of the message; a path-like token is cut out (never a command, never a file).
    if (seen) logLine(seen.proj, now, seen.word, 'error', { tool: seen.tool, sid: seen.sid, msg: String(e && e.message !== undefined ? e.message : e).replace(/\/[^\s'")]*/g, '<path>').replace(/\s+/g, ' ').slice(0, 80) });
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

module.exports = { check, pathPolicy, shellWrites, inert, stripHeredoc, HOME_VAR };
