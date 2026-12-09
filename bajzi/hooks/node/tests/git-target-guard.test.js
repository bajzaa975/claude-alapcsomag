'use strict';
// git-target-guard: a state-changing git command is denied when its TARGET worktree (cwd, -C, --git-dir/--work-tree,
// GIT_DIR/GIT_WORK_TREE, a `cd` earlier in the command) has another live session in the per-checkout registry.
// Every fixture is a temp git repo plus temp registry/status dirs; the live VM and ~/.claude are never read.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir, NODE_DIR, runScript } = require('./helpers');
const { check } = require('../git-target-guard');

const ME = 'me-session';
const PEER = 'peer1234-abcd';

function repo() {
  const d = fs.realpathSync(tmpDir('bajzi-ggt-'));
  const r = spawnSync('git', ['init', '-q', d], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return d;
}
function register(dir, sid, extra = {}) {
  const reg = path.join(dir, '.git', 'bajzi', 'sessions');
  fs.mkdirSync(reg, { recursive: true });
  fs.writeFileSync(path.join(reg, `${sid}.json`), JSON.stringify({
    v: 1, session_id: sid, state: 'working', host: 'hostx', toplevel: dir, branch: 'feat/x', cwd: dir,
    pane_id: 'pane-7', entrypoint: 'cli', ts: Math.floor(Date.now() / 1000), ...extra,
  }));
}
const ENV = () => ({ BAJZI_STATUS_DIR: tmpDir('bajzi-ggt-st-') });
const inp = (command, cwd, sid = ME, tool_name = 'Bash') => ({ session_id: sid, cwd, hook_event_name: 'PreToolUse', tool_name, tool_input: { command } });
const run = (command, cwd, env = ENV(), sid = ME) => check(inp(command, cwd, sid), env);

test('plain commit in an own checkout with no peer -> allow', () => {
  const a = repo();
  assert.strictEqual(run('git commit -m x', a), null);
});

test('commit with a live peer in the same checkout -> deny, naming peer, pane, host, branch and the target', () => {
  const a = repo();
  register(a, PEER);
  const r = run('git add -A && git commit -m x', a);
  assert.strictEqual(r.kind, 'deny');
  assert.strictEqual(r.rule, 'git-target-guard');
  for (const s of ['peer1234', 'pane-7', 'hostx', 'feat/x', a, 'own worktree', 'owner']) assert.ok(r.reason.includes(s), s);
});

test('earlier sessions of the caller\'s own pane (ended by /clear) are not peers; a different pane, or the same pane id on another host, still denies', () => {
  const { hostName } = require('../lib/checkout-registry');
  const a = repo();
  const mine = { ...ENV(), ORCH_PANE_ID: 'pane-me' };
  const here = hostName(mine);
  register(a, PEER, { host: here });
  register(a, 'oldsame1', { pane_id: 'pane-me', host: here });
  const me = run('git commit -m x', a, mine);
  assert.strictEqual(me.kind, 'deny');
  assert.ok(me.reason.includes('peer1234'), 'peer1234');
  assert.ok(!me.reason.includes('oldsame1'), 'oldsame1');
  const seven = run('git commit -m x', a, { ...ENV(), ORCH_PANE_ID: 'pane-7' });
  assert.strictEqual(seven.kind, 'deny');
  assert.ok(!seven.reason.includes('peer1234'), 'peer1234');
  assert.ok(seven.reason.includes('oldsame1'), 'oldsame1');
  fs.unlinkSync(path.join(a, '.git', 'bajzi', 'sessions', `${PEER}.json`));
  assert.strictEqual(run('git commit -m x', a, mine), null);
  // pane_id is only the inherited ORCH_PANE_ID: the same string on another host's record is a peer. A record without a host
  // (a status record newer than the session's registry record) counts as this host's and is filtered like oldsame1.
  for (const [sid, host, peer] of [['faraway1', 'otherhost', true], ['nohost1', '', false]]) {
    register(a, sid, { pane_id: 'pane-me', host });
    const r = run('git commit -m x', a, mine);
    assert.strictEqual(r && r.kind, peer ? 'deny' : null, sid);
    assert.strictEqual(!!(r && r.reason.includes(sid)), peer, sid);
    assert.ok(!(r && r.reason.includes('oldsame1')), 'oldsame1');
    fs.unlinkSync(path.join(a, '.git', 'bajzi', 'sessions', `${sid}.json`));
  }
  // The host is checkout-registry's hostName(env): under WSL it is spelled wsl:<distro>, which the bare hostname is not.
  const wsl = { ...mine, WSL_DISTRO_NAME: 'Ubuntu' };
  register(a, 'wslsame1', { pane_id: 'pane-me', host: 'wsl:Ubuntu' });
  assert.ok(run('git commit -m x', a, mine).reason.includes('wslsame1'), 'wslsame1');
  assert.ok(!run('git commit -m x', a, wsl).reason.includes('wslsame1'), 'wslsame1');
  fs.unlinkSync(path.join(a, '.git', 'bajzi', 'sessions', 'wslsame1.json'));
  assert.strictEqual(run('git commit -m x', a, { ...ENV(), ORCH_PANE_ID: '' }).kind, 'deny');   // empty: filters nothing
  assert.strictEqual(run('git commit -m x', a).kind, 'deny');
});

test('git -C <peerdir> merge --ff-only from another cwd -> deny; -C is cumulative', () => {
  const mine = repo();
  const peer = repo();
  register(peer, PEER);
  assert.strictEqual(run(`git -C ${peer} merge --ff-only topic`, mine).kind, 'deny');
  fs.mkdirSync(path.join(peer, 'sub'));
  assert.strictEqual(run(`git -C ${peer} -C sub merge x`, mine).kind, 'deny');
  assert.strictEqual(run(`git -C ${path.dirname(peer)} -C ${path.basename(peer)} merge x`, mine).kind, 'deny');
  assert.strictEqual(run('git -C . commit -m x', mine), null);
});

test('GIT_DIR/GIT_WORK_TREE inline, exported earlier, as options and in the hook env -> deny', () => {
  const mine = repo();
  const peer = repo();
  register(peer, PEER);
  const gd = path.join(peer, '.git');
  assert.strictEqual(run(`GIT_DIR=${gd} GIT_WORK_TREE=${peer} git commit -m x`, mine).kind, 'deny');
  assert.strictEqual(run(`export GIT_DIR=${gd}; export GIT_WORK_TREE=${peer}; git commit -m x`, mine).kind, 'deny');
  assert.strictEqual(run(`GIT_DIR=${gd}\nGIT_WORK_TREE=${peer}\ngit commit -m x`, mine).kind, 'deny');
  assert.strictEqual(run(`git --git-dir=${gd} --work-tree=${peer} commit -m x`, mine).kind, 'deny');
  assert.strictEqual(run(`git --git-dir ${gd} --work-tree ${peer} commit -m x`, mine).kind, 'deny');
  assert.strictEqual(run(`GIT_DIR=${gd} git commit -m x`, mine).kind, 'deny');   // the repo owning the git dir
  const env = { ...ENV(), GIT_DIR: gd, GIT_WORK_TREE: peer };
  assert.strictEqual(check(inp('git commit -m x', mine), env).kind, 'deny');
  // relative work tree against the cwd
  assert.strictEqual(run(`GIT_DIR=${gd} GIT_WORK_TREE=../${path.basename(peer)} git commit -m x`, mine).kind, 'deny');
});

test('a cd earlier in the command moves the target; a pipe/sub-shell body is scanned too', () => {
  const mine = repo();
  const peer = repo();
  register(peer, PEER);
  assert.strictEqual(run(`cd ${peer} && git commit -m x`, mine).kind, 'deny');
  assert.strictEqual(run(`bash -c "git -C ${peer} reset --hard"`, mine).kind, 'deny');
  assert.strictEqual(run(`echo $(git -C ${peer} stash)`, mine).kind, 'deny');
});

test('every state-changing subcommand is denied; other words and mentions are not git invocations', () => {
  const a = repo();
  register(a, PEER);
  for (const s of ['commit', 'merge', 'reset', 'checkout', 'switch', 'rebase', 'restore', 'stash', 'cherry-pick', 'revert', 'pull', 'clean', 'am']) {
    assert.strictEqual(run(`git ${s}`, a).kind, 'deny', s);
    assert.strictEqual(run(`git -c user.name=x --no-pager ${s} -q`, a).kind, 'deny', s);
  }
  assert.strictEqual(run('sudo git commit -m x', a).kind, 'deny');
  assert.strictEqual(run('echo git commit', a), null);
  assert.strictEqual(run('gitk commit', a), null);
});

test('read-only git with a live peer -> allow', () => {
  const a = repo();
  register(a, PEER);
  for (const c of ['git status', 'git diff HEAD', 'git log --oneline', 'git show HEAD', 'git fetch origin', 'git rev-parse HEAD',
    'git branch --list', 'git worktree list', 'git stash list', 'git stash show', 'git clean -n', 'git clean --dry-run -d', 'git add -A',
    'git branch', 'git -C . status']) {
    assert.strictEqual(run(c, a), null, c);
  }
});

test('closed, stale and own-session records are not peers; a missing session id allows', () => {
  const a = repo();
  register(a, 'closed1', { state: 'closed' });
  register(a, 'stale1', { ts: Math.floor(Date.now() / 1000) - 3 * 86400 });
  assert.strictEqual(run('git commit -m x', a), null);
  register(a, ME);
  assert.strictEqual(run('git commit -m x', a), null);                    // same session id (sub-agents carry it)
  register(a, PEER);
  assert.strictEqual(check(inp('git commit -m x', a, null), ENV()), null);   // cannot exclude itself: fail open
});

test('resolver failure (no such dir, not a repo) and other tools -> allow', () => {
  const a = repo();
  register(a, PEER);
  assert.strictEqual(run('git -C /nonexistent/zzz commit -m x', a), null);
  assert.strictEqual(run('git commit -m x', path.join(a, 'missing')), null);
  assert.strictEqual(run('git commit -m x', fs.realpathSync(tmpDir('bajzi-ggt-norepo-'))), null);
  assert.strictEqual(check(inp('git commit -m x', a, ME, 'Edit'), ENV()), null);
  assert.strictEqual(check(null, ENV()), null);
});

test('wiring: pre-tool.js denies with the [bajzi:git-target-guard] envelope; fails open on a bad input', () => {
  const a = repo();
  register(a, PEER);
  const st = tmpDir('bajzi-ggt-st-');
  const r = runScript(path.join(NODE_DIR, 'pre-tool.js'), JSON.stringify(inp('git commit -m x', a)),
    { BAJZI_STATUS_DIR: st, GIT_DIR: undefined, GIT_WORK_TREE: undefined });
  assert.strictEqual(r.code, 0);
  const o = JSON.parse(r.stdout).hookSpecificOutput;
  assert.strictEqual(o.permissionDecision, 'deny');
  assert.match(o.permissionDecisionReason, /^\[bajzi:git-target-guard\] git-target-guard: /);
  const ok = runScript(path.join(NODE_DIR, 'pre-tool.js'), JSON.stringify(inp('git commit -m x', a, PEER)),
    { BAJZI_STATUS_DIR: st, GIT_DIR: undefined, GIT_WORK_TREE: undefined });
  assert.strictEqual(ok.stdout, '');
});

test('a different id whose BAJZI_LOCK_OWNER is the live parent in the same checkout is no peer (glm/worker child)', () => {
  const a = repo();
  register(a, PEER);
  const env = { ...ENV(), BAJZI_LOCK_OWNER: PEER };
  assert.strictEqual(check(inp('git switch x', a, 'child-session'), env), null);
  assert.strictEqual(check(inp('git switch x', a, 'child-session'), ENV()).kind, 'deny');
});

test('a sibling id listed in the file BAJZI_TICK_SIDS names does not deny a tick commit', () => {
  const a = repo();
  register(a, PEER);
  const sids = path.join(tmpDir('bajzi-ggt-sids-'), 'tick-sids');
  fs.writeFileSync(sids, `${PEER}\n`);
  assert.strictEqual(check(inp('git commit -m x', a), { ...ENV(), BAJZI_TICK_SIDS: sids }), null);
  assert.strictEqual(check(inp('git commit -m x', a), { ...ENV(), BAJZI_TICK_SIDS: path.join(path.dirname(sids), 'none') }).kind, 'deny');
});

test('a peer in a linked worktree nested inside the checkout does not block the main checkout', () => {
  const a = repo();
  const c = spawnSync('git', ['-C', a, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'i'], { encoding: 'utf8' });
  assert.strictEqual(c.status, 0, c.stderr);
  const wt = path.join(a, 'wt-x');
  assert.strictEqual(spawnSync('git', ['-C', a, 'worktree', 'add', '-q', wt, '-b', 'wt-x'], { encoding: 'utf8' }).status, 0);
  register(a, PEER, { cwd: wt, toplevel: wt });
  assert.strictEqual(run('git commit -m x', a), null);
  assert.strictEqual(run('git commit -m x', wt).kind, 'deny');
});

test('a peer whose Claude process is alive here denies; one whose process is gone (same ident) allows', () => {
  const { ident } = require('../lib/proc');
  const dead = spawnSync(process.execPath, ['-e', '']).pid;   // exited and reaped
  const a = repo();
  register(a, PEER, { claude_pid: process.pid, ident: ident() });
  assert.strictEqual(run('git merge --ff-only topic', a).kind, 'deny');
  const b = repo();
  register(b, PEER, { claude_pid: dead, ident: ident() });
  assert.strictEqual(run('git merge --ff-only topic', b), null);
  const c = repo();
  register(c, PEER, { claude_pid: dead, ident: 'otherhost|linux|pid:[1]' });   // another machine: fail closed
  assert.strictEqual(run('git merge --ff-only topic', c).kind, 'deny');
});

test('rm, mv, apply, forced branch changes and worktree remove/move against a live peer -> deny; dry runs and checks pass', () => {
  const mine = repo();
  const peer = repo();
  register(peer, PEER);
  for (const c of [`git -C ${peer} rm -f x`, `git -C ${peer} mv a b`, `git -C ${peer} apply -R p`, `git -C ${peer} branch -f x HEAD`,
    `git -C ${peer} branch -D x`, `git -C ${peer} branch -M y`, `git -C ${peer} branch --force x`, `git -C ${peer} branch --delete x`]) {
    assert.strictEqual(run(c, mine).kind, 'deny', c);
  }
  for (const c of [`git -C ${peer} rm -n x`, `git -C ${peer} apply --check p`, `git -C ${peer} apply --stat p`, `git -C ${peer} branch`,
    `git -C ${peer} branch -d x`]) {
    assert.strictEqual(run(c, mine), null, c);
  }
  assert.strictEqual(run(`git worktree remove --force ${peer}`, mine).kind, 'deny');
  assert.strictEqual(run(`git worktree move ${peer} ${peer}-2`, mine).kind, 'deny');
  assert.strictEqual(run(`git worktree list`, mine), null);
  assert.strictEqual(run(`git worktree remove ${mine}-nothere`, mine), null);
});
