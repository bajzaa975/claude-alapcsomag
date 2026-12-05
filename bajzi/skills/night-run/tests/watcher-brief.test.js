'use strict';
// WATCHER-BRIEF.md.tmpl: the triage tick's duties and guardrails (duty 4 = blocking-failure fix).
// Phrase assertions on whitespace-collapsed text, never a whole-file snapshot.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const RAW = fs.readFileSync(path.join(__dirname, '..', 'templates', 'WATCHER-BRIEF.md.tmpl'), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
const TEXT = flat(RAW);
const has = (hay, phrase) => assert.ok(hay.includes(phrase), `missing: ${phrase}`);

const dutiesBlock = () => {
  const start = RAW.indexOf('## Duties');
  const end = RAW.indexOf('## Output contract');
  assert.ok(start >= 0 && end > start, 'Duties and Output contract sections present');
  return RAW.slice(start, end);
};
const duty4 = () => {
  const block = dutiesBlock();
  const start = block.search(/^4\. \*\*Fix a BLOCKING/m);
  const end = block.search(/^5\. \*\*Rule of two/m);
  assert.ok(start >= 0 && end > start, 'duty 4 sits between its heading and duty 5 Rule of two');
  return flat(block.slice(start, end));
};

test('line 5: the sprint-work ban is replaced by the duty-4 exception', () => {
  assert.ok(!TEXT.includes("you do not run the sprint's work"), 'old phrase still present');
  has(TEXT, "You do not poll, you do not wait, and you never do a sprint's story work: the only code you may change is the blocking-failure fix in duty 4.");
});

test('duties are numbered 1-6 in order', () => {
  const nums = [...dutiesBlock().matchAll(/^(\d+)\. \*\*/gm)].map((m) => Number(m[1]));
  assert.deepStrictEqual(nums, [1, 2, 3, 4, 5, 6]);
  const block = flat(dutiesBlock());
  has(block, '5. **Rule of two**');
  has(block, '6. **Queue finished**');
});

test('duty 1 has the BLOCKING class after ANOMALY', () => {
  const block = flat(dutiesBlock());
  const anomaly = block.indexOf('- ANOMALY:');
  const blocking = block.indexOf('- BLOCKING (an ANOMALY that stops the whole queue):');
  assert.ok(anomaly >= 0 && blocking > anomaly, 'BLOCKING bullet after ANOMALY');
  has(block, 'the runner aborted (`aborted: baseline RED ...`), the baseline gate is RED before any sprint ran, or a tool/PATH breakage fails every session.');
  has(block, "A runner `summary:` line after an abort is NOT 'queue finished'.");
});

test('duty 3 escalates outside the allowlist and duty 4; its never-list is unchanged', () => {
  has(TEXT, 'Anything outside the allowlist and duty 4:');
  has(TEXT, 'Never push, never touch main, never edit runner scripts, hooks, settings or git history, never kill a session younger than 45 minutes.');
});

test('duty 4 fixes only a proven environment / test-harness cause inside the project', () => {
  const d = duty4();
  has(d, '**Fix a BLOCKING failure whose cause is the environment or the test harness**');
  has(d, 'only when duty 2 proved that cause with evidence');
  has(d, 'never product code');
  has(d, 'Never edit runner scripts, hooks, settings, CI config or anything outside the project.');
});

test('duty 4 allows no skips at all', () => {
  const d = duty4();
  has(d, 'never remove or loosen an assertion, a check or a gate threshold');
  has(d, 'never skip, xfail or delete a test');
  has(d, 'If the only way to green is skipping or testing less, ESCALATE.');
  has(d, 'A harness or helper fix that makes a test RUN (e.g. finding Git Bash next to git) is still a fix.');
  assert.ok(!d.includes('Skip a test only when'), 'skip allowance removed');
});

test('duty 4 re-runs exactly the failed checks; the relaunch re-runs everything', () => {
  const d = duty4();
  has(d, 'Re-run exactly the failed checks / test ids from the gate log; all must pass.');
  has(d, 'the relaunch makes the baseline gate re-run everything');
  assert.ok(!TEXT.includes('fp=none'), 'no fp=none form anywhere');
});

test('duty 4 checks branch, live sessions and fingerprint before any edit', () => {
  const d = duty4();
  const pre = d.indexOf('FIRST, before any edit:');
  assert.ok(pre >= 0, 'precondition step present');
  for (const p of ['HEAD is not main and not detached', 'no runner or sprint session is alive (re-list the processes)',
    'an `aborted: baseline RED fp=<fp> head=<sha>` line']) {
    const i = d.indexOf(p);
    assert.ok(i >= pre, `missing precondition: ${p}`);
    assert.ok(i < d.indexOf('Fix the cause'), `precondition after the edit step: ${p}`);
  }
  has(d, 'A BLOCKING failure without that line: no commit; ESCALATE with the cause and the proposed fix as a diff in the escalation text.');
});

test('duty 4 commits only inside tier 0 relaunch budget', () => {
  const d = duty4();
  has(d, 'counting only the lines after its last `watch: started for` line (the whole file if there is none), holds no `FIXED <fp>` line for this fingerprint and fewer than 2 `FIXED` lines.');
  has(d, 'Over that two-fix budget tier 0 will not relaunch, so nothing would re-run the full gate: no commit, ESCALATE.');
  assert.ok(d.indexOf('fewer than 2 `FIXED` lines') < d.indexOf('Fix the cause'), 'budget check before the edit step');
});

test('duty 6 summary lists every watcher fix for review', () => {
  const b = flat(dutiesBlock());
  has(b, 'a `## Watcher fixes (review due)` section listing every `FIXED` line (as defined in duty 4) and `REVIEW DUE` line after the state file\'s last `watch: started for` line');
});

test('duty 4 restores the tree on every exit without a commit', () => {
  const d = duty4();
  has(d, 'Every exit of duty 4 that ends without a commit restores the changed paths (`git checkout -- <paths>`, remove this fp\'s own untracked FIXING-line paths) and verifies `git status --porcelain` is clean for them, under the live-session rule above.');
});

test('duty 4 never restores or removes under a live session', () => {
  const d = duty4();
  has(d, 'a. HEAD is not main and not detached (the main session runs on the workspace branch); no runner or sprint session is alive (re-list the processes) and the facts line says `live sessions in base: 0`. Else no edit, ESCALATE.');
  const helper = '`node <plugin root>/lib/live-sessions.js <BASE> --exclude-file <night dir>/tick-sids`';
  has(d, 'Live-session rule: before ANY restore or removal (the cut-off tick in (d) and the exit-without-commit rule below) re-run ' + helper);
  has(d, 'If any session is live (exit 1 or 2), do NOT restore or remove anything: save `git diff HEAD --binary --output=runtime/handoff/night-watch-fix-<fp>-<YYYYMMDD-HHMMSS>.patch -- <paths>` (`mkdir -p runtime/handoff` first) and ESCALATE naming the sessions and the patch');
  has(d, '"remove new files" means only paths listed on this fp\'s own `FIXING` line that are untracked, never any other untracked file');
  assert.ok(!d.includes('remove any new files') && !d.includes('remove new files)'), 'no unscoped file removal left');
  assert.strictEqual((d.match(/live-sessions\.js/g) || []).length, 1, 'helper named once, the rule is shared');
});

test('duty 4 commit rules: staged paths, no push/amend', () => {
  const d = duty4();
  has(d, 'never `git add -A` or `.`');
  has(d, 'message `night-watch fix: <cause>`');
  has(d, 'Never push, never amend, never touch history.');
});

test('duty 4 state line, tier 0 owns relaunch/summary/review', () => {
  const d = duty4();
  has(d, 'append exactly `<HH:MM> FIXED <fp> <sha> <cause>` to the state file and print the TICK FIXED line immediately, nothing in between.');
  has(d, 'Tier 0 relaunches and logs `REVIEW DUE: watcher fix commit <sha> (fp=<fp>)`. It opens no review-queue item (the ledger is runner/owner-only): the owner does, in the morning. The tick does neither.');
  has(d, 'End the tick with exactly `TICK FIXED fp=<fingerprint from the abort line> commit=<full 40-char sha>`.');
  has(d, 'Tier 0 relaunches only on it');
  has(d, 'Cause not environmental/test-harness, not proven, or the fix needs a forbidden path: no commit, `ESCALATE` with the evidence.');
});

test('duty 4 fits the tick cap and journals the edit', () => {
  has(flat(dutiesBlock()), 'in a BLOCKING tick at most 4 minutes (the tick is hard-killed at 10)');
  const d = duty4();
  has(d, "Duty 4 starts only if at least 5 of the tick's 10 minutes remain, else no edit, ESCALATE.");
  has(d, 'append `<HH:MM> FIXING <fp> <space-separated paths>` to the state file');
  assert.ok(d.indexOf('FIXING <fp> <space-separated paths>') < d.indexOf('Fix the cause'), 'FIXING step before the edit step');
  has(d, '`FIXING <fp>` line without a matching `FIXED <fp>` line');
  has(d, 'a cut-off earlier tick, so make no new fix; restore any path listed on that `FIXING` line that is still uncommitted');
  has(d, 'if HEAD has a `night-watch fix:` commit after the abort head and no `FIXED` line, name its sha');
  has(d, 'ESCALATE `interrupted watcher fix fp=<fp> [commit=<sha>]` for the owner to review in the morning');
  assert.ok(d.indexOf('interrupted watcher fix') < d.indexOf('Fix the cause'), 'recovery check before the edit step');
});

test('a BLOCKING event skips duty 3 and goes straight to duty 4', () => {
  has(flat(dutiesBlock()), 'A BLOCKING event skips duty 3 entirely (no allowlisted relaunch, no other action) and goes straight to duty 4.');
});

test('output contract lists FIXED and keeps its two closing sentences', () => {
  has(TEXT, 'Every tick ends with exactly one line on stdout: `TICK <OK|ACTION|FIXED|ESCALATE|SUMMARY> <one sentence>`; FIXED uses the exact form of duty 4.');
  has(TEXT, 'Never claim an action you did not verify (re-read the file, re-list the process).');
  has(TEXT, 'A wrong "fixed" costs the morning more than an honest "could not".');
});

test('every placeholder the renderers fill is still present', () => {
  for (const p of ['EVENT', 'FACTS', 'RUNNER', 'PROJECT', 'RUN_DIR', 'RUN_LOG', 'TERMINAL_LINE_REGEX',
    'PROMPT_TEMPLATE', 'LAUNCH_LINE', 'LEVEL', 'STATE_FILE', 'SUMMARY_FILE', 'ESCALATION_MODEL', 'ALLOWLIST']) {
    has(RAW, `{{${p}}}`);
  }
});

test('tick start time, check order and the interrupted-fix summary line', () => {
  const block = flat(dutiesBlock());
  has(block, 'Before anything else, run `date +%s` and note it as the tick start: every time limit below counts from it.');
  has(block, 'plus every `FIXING` line there without a matching `FIXED` line (an interrupted fix: name its paths and any `night-watch fix:` commit)');
  const d = duty4();
  const abort = d.indexOf('The facts hold an `aborted: baseline RED fp=<fp> head=<sha>` line.');
  const without = d.indexOf('A BLOCKING failure without that line');
  const budget = d.indexOf('fewer than 2 `FIXED` lines');
  const over = d.indexOf('Over that two-fix budget');
  const cut = d.indexOf('`FIXING <fp>` line without a matching');
  const time = d.indexOf("at least 5 of the tick's 10 minutes remain");
  assert.ok(abort >= 0 && abort < without && without < budget && budget < over && over < cut && cut < time,
    'abort line -> its no-commit sentence -> budget -> its over-budget sentence -> cut-off check -> time check');
  assert.ok(time < d.indexOf('Fix the cause'), 'every check before the edit step');
});

test('only tick-written FIXED / FIXING lines count, never tier 0 echoes (peer contract)', () => {
  const d = duty4();
  has(d, 'A FIXED / FIXING line is one a tick wrote itself: it starts with `<HH:MM> FIXED ` / `<HH:MM> FIXING `');
  has(d, '(regex `^\\d\\d:\\d\\d FIX(ED|ING) `)');
  has(d, "Lines starting with `[HH:MM:SS] watch:` are tier 0's echoes (they can contain \"TICK FIXED\") and never count.");
  assert.ok(d.indexOf('A FIXED / FIXING line is one a tick wrote itself') < d.indexOf('fewer than 2'), 'definition before the budget check');
});

test('permission-rule additions belong to the 30-minute supervisor, not the triage tick', () => {
  has(TEXT, 'Permission-rule (allowlist) additions are handled by the 30-minute supervisor (supervise.sh), not by the triage tick: log the denial and leave settings alone.');
});

test('SKILL.md ALLOWLIST block: four bullets, orphan patch (no stash), no command hits a settings deny', () => {
  const skill = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8');
  const at = skill.indexOf('`{{ALLOWLIST}}` = the four lines below verbatim');
  assert.ok(at >= 0, 'ALLOWLIST definition present');
  const open = skill.indexOf('```\n', at);
  const close = skill.indexOf('```', open + 4);
  const block = skill.slice(open + 4, close);
  const bullets = block.split(/^\s*- /m).slice(1).map(flat);
  assert.strictEqual(bullets.length, 4, 'exactly four bullets');
  const always = bullets.find((b) => b.startsWith('always:'));
  assert.ok(always, 'always bullet present');
  for (const p of ['runtime/handoff/night-watch-orphan-', 'git diff HEAD --binary', 'git apply --check -R', 'git restore'])
    has(always, p);
  assert.ok(!/git stash|stash push/.test(always), 'no stash instruction');
  const guard = always.indexOf('FIRST, list the paths in both `git diff --cached --name-only` and `git diff --name-only`');
  const mkdir = always.indexOf('`mkdir -p runtime/handoff`');
  const diff = always.indexOf('git diff HEAD --binary');
  assert.ok(guard >= 0 && guard < mkdir && mkdir < diff, 'staged-content guard -> mkdir -> diff');
  has(always, 'if any, leave the tree as it is and ESCALATE naming them');
  has(always, 'restore the tree (`git restore --source=HEAD --staged --worktree -- :/`) only when the facts line says');
  has(always, 'and only after the patch is non-empty and `git apply --check -R <patch>` passes');
  assert.strictEqual(always.split('git restore').length, 2, 'git restore named exactly once');
  has(always, 'if any step fails, leave the tree as it is and ESCALATE');
  has(always, 'log the recover command `git apply --index <patch>`');
  has(always, 'only when the facts line says `live sessions in base: 0` AND, right before restoring, `node <plugin root>/lib/live-sessions.js <BASE> --exclude-file <night dir>/tick-sids` exits 0');
  has(always, 'never restore on exit 2');
  has(always, 'save the patch as above, leave the tree as it is, and ESCALATE naming the live sessions');
  const tmpl = fs.readFileSync(path.join(__dirname, '..', 'templates', 'settings.local.json.tmpl'), 'utf8');
  const denies = [...tmpl.slice(tmpl.indexOf('"deny"')).matchAll(/"Bash\((.*?)\)"/g)].map((m) => m[1]);
  const re = (g) => new RegExp('^' + g.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  const cmds = ['git diff HEAD --binary --output=runtime/handoff/x.patch', 'git apply --check -R runtime/handoff/x.patch',
    'git restore --source=HEAD --staged --worktree -- :/', 'git apply --index runtime/handoff/x.patch', 'mkdir -p runtime/handoff',
    'git diff --cached --name-only', 'git diff --name-only', 'node /p/lib/live-sessions.js /b --exclude-file /n/tick-sids'];
  for (const c of cmds) for (const d of denies) assert.ok(!re(d).test(c), `${c} hits deny ${d}`);
});

test('always-bullet in a scratch repo: guard ESCALATEs on lossy staged content, save/restore/recover round trip', () => {
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' });
  const names = (out) => out.split('\n').filter(Boolean);
  const guard = (cwd) => { // paths in both lists = staged content the worktree no longer holds
    const unstaged = new Set(names(git(cwd, 'diff', '--name-only')));
    return names(git(cwd, 'diff', '--cached', '--name-only')).filter((p) => unstaged.has(p));
  };
  const repo = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'orphan-'));
    git(d, 'init', '-q');
    git(d, 'config', 'user.email', 't@t');
    git(d, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(d, 'a.txt'), 'a0\n');
    fs.writeFileSync(path.join(d, 'b.txt'), 'b0\n');
    git(d, 'add', '.');
    git(d, 'commit', '-qm', 'init');
    return d;
  };
  const w = (d, f, s) => fs.writeFileSync(path.join(d, f), s);
  const cases = {
    'staged then edited': [(d) => { w(d, 'a.txt', 'a1\n'); git(d, 'add', 'a.txt'); w(d, 'a.txt', 'a2\n'); }, ['a.txt']],
    'index-only change': [(d) => { w(d, 'a.txt', 'a1\n'); git(d, 'add', 'a.txt'); w(d, 'a.txt', 'a0\n'); }, ['a.txt']],
    'new file staged then deleted': [(d) => { w(d, 'n.txt', 'n\n'); git(d, 'add', 'n.txt'); fs.unlinkSync(path.join(d, 'n.txt')); }, ['n.txt']],
    'only staged': [(d) => { w(d, 'a.txt', 'a1\n'); git(d, 'add', 'a.txt'); }, []],
    'only unstaged': [(d) => { w(d, 'a.txt', 'a1\n'); }, []],
  };
  const dirs = [];
  try {
    for (const [name, [setup, want]] of Object.entries(cases)) {
      const d = repo(); dirs.push(d);
      setup(d);
      assert.deepStrictEqual(guard(d), want, name);
    }
    const d = repo(); dirs.push(d);
    w(d, 'a.txt', 'a1\n'); git(d, 'add', 'a.txt'); w(d, 'b.txt', 'b1\n');
    assert.deepStrictEqual(guard(d), [], 'safe case proceeds');
    fs.mkdirSync(path.join(d, 'runtime', 'handoff'), { recursive: true });
    const patch = 'runtime/handoff/night-watch-orphan-x.patch';
    git(d, 'diff', 'HEAD', '--binary', `--output=${patch}`);
    assert.ok(fs.statSync(path.join(d, patch)).size > 0, 'patch non-empty');
    git(d, 'apply', '--check', '-R', patch);
    git(d, 'restore', '--source=HEAD', '--staged', '--worktree', '--', ':/');
    assert.strictEqual(git(d, 'status', '--porcelain', '--untracked-files=no'), '', 'tree restored');
    git(d, 'apply', '--index', patch);
    assert.strictEqual(fs.readFileSync(path.join(d, 'a.txt'), 'utf8'), 'a1\n');
    assert.strictEqual(fs.readFileSync(path.join(d, 'b.txt'), 'utf8'), 'b1\n');
    assert.ok(names(git(d, 'diff', '--cached', '--name-only')).includes('a.txt'), 'staged change back in the index');
  } finally {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  }
});
