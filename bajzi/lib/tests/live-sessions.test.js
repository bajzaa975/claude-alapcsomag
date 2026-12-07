'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HELPER = path.join(__dirname, '..', 'live-sessions.js');
const { liveSessions } = require(HELPER);
const { normPath, within } = require('../../hooks/node/lib/checkout-registry');
const NOW = 2000000000;

function fx() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-sessions-'));
  const status = path.join(root, 'status');
  const repo = path.join(root, 'a', 'b');
  fs.mkdirSync(status, { recursive: true });
  fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(root, 'a', 'bc'), { recursive: true });
  const rec = (sid, o) => fs.writeFileSync(path.join(status, `${sid}.event.json`),
    JSON.stringify({ session_id: sid, state: 'working', cwd: repo, pane_id: 'p1', entrypoint: 'cli', ts: NOW - 10, ...o }));
  return { root, status, repo, rec };
}
const ids = (r) => r.map((x) => x.session_id).sort();
const opts = (f, extra) => ({ env: { BAJZI_STATUS_DIR: f.status }, now: NOW * 1000, ...extra });

test('live, closed and stale records', () => {
  const f = fx();
  f.rec('live', {}); f.rec('closed', { state: 'closed' }); f.rec('stale', { ts: NOW - 25 * 3600 });
  f.rec('edge', { ts: NOW - 24 * 3600 });
  assert.deepStrictEqual(ids(liveSessions(f.repo, opts(f))), ['edge', 'live']);
  assert.deepStrictEqual(ids(liveSessions(f.repo, opts(f, { maxAgeH: 1 }))), ['live']);
});

test('cwd inside the checkout is live, path boundary is safe', () => {
  const f = fx();
  f.rec('inside', { cwd: path.join(f.repo, 'sub') });
  f.rec('sibling', { cwd: path.join(f.root, 'a', 'bc') });
  f.rec('parent', { cwd: path.join(f.root, 'a') });
  f.rec('gone', { cwd: path.join(f.repo, 'deleted-dir') });
  assert.deepStrictEqual(ids(liveSessions(f.repo, opts(f))), ['gone', 'inside']);
});

test('symlinked checkout and cwd compare by realpath', () => {
  const f = fx();
  const link = path.join(f.root, 'link');
  fs.symlinkSync(f.repo, link);
  f.rec('via-link', { cwd: link });
  assert.deepStrictEqual(ids(liveSessions(f.repo, opts(f))), ['via-link']);
  assert.deepStrictEqual(ids(liveSessions(link, opts(f))), ['via-link']);
});

test('exclude and exclude-file; unparseable records are skipped', () => {
  const f = fx();
  f.rec('a1', {}); f.rec('a2', {}); f.rec('a3', {});
  fs.writeFileSync(path.join(f.status, 'junk.event.json'), '{not json');
  const ex = path.join(f.root, 'sids');
  fs.writeFileSync(ex, 'a2\n\n');
  assert.deepStrictEqual(ids(liveSessions(f.repo, opts(f, { exclude: ['a1'], excludeFiles: [ex] }))), ['a3']);
  assert.deepStrictEqual(ids(liveSessions(f.repo, opts(f, { excludeFiles: [path.join(f.root, 'missing')] }))), ['a1', 'a2', 'a3']);
});

test('missing status dir = none live; bad checkout throws', () => {
  const f = fx();
  assert.deepStrictEqual(liveSessions(f.repo, { env: { BAJZI_STATUS_DIR: path.join(f.root, 'nope') }, now: NOW * 1000 }), []);
  assert.throws(() => liveSessions(path.join(f.root, 'nope'), opts(f)));
});

test('BAJZI_HOME picks <home>/.claude/bajzi/sessions', () => {
  const f = fx();
  const dir = path.join(f.root, 'home', '.claude', 'bajzi', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'h.event.json'), JSON.stringify({ session_id: 'h', state: 'done', cwd: f.repo, ts: NOW - 1 }));
  assert.deepStrictEqual(ids(liveSessions(f.repo, { env: { BAJZI_HOME: path.join(f.root, 'home') }, now: NOW * 1000 })), ['h']);
});

function cli(f, args) {
  // real clock: records get ts = now
  const r = spawnSync(process.execPath, [HELPER, ...args], { env: { PATH: process.env.PATH, BAJZI_STATUS_DIR: f.status }, encoding: 'utf8' });
  return r;
}

test('CLI exit codes and output line', () => {
  const f = fx();
  assert.strictEqual(cli(f, [f.repo]).status, 0);
  const t = Math.floor(Date.now() / 1000);
  f.rec('s1', { ts: t, pane_id: undefined });
  const r = cli(f, [f.repo]);
  assert.strictEqual(r.status, 1);
  assert.strictEqual(r.stdout, `s1 working cli - - - ${fs.realpathSync(f.repo)}\n`);
  assert.strictEqual(cli(f, [f.repo, '--exclude', 's1']).status, 0);
  const ex = path.join(f.root, 'sids'); fs.writeFileSync(ex, 's1\n');
  assert.strictEqual(cli(f, [f.repo, '--exclude-file', ex]).status, 0);
  assert.strictEqual(cli(f, [path.join(f.root, 'nope')]).status, 2);
  assert.strictEqual(cli(f, []).status, 2);
  assert.strictEqual(cli(f, [f.repo, '--bogus']).status, 2);
  assert.strictEqual(cli(f, [f.repo, '--exclude-file', f.root]).status, 2);   // unreadable (a directory)
});

test('normPath maps every spelling of a path to one form', () => {
  for (const p of ['/mnt/e/a', 'E:/a', 'E:\\a', 'e:\\a\\', 'E:/a/', '\\\\wsl$\\Ubuntu\\mnt\\e\\a', '//wsl.localhost/Ubuntu/mnt/e/a/']) assert.strictEqual(normPath(p), 'e:/a', p);
  assert.strictEqual(normPath('E:\\'), 'e:'); assert.strictEqual(normPath('/mnt/e'), 'e:');
  assert.strictEqual(normPath('/home/u/x/'), '/home/u/x'); assert.strictEqual(normPath('/'), '/');
  assert.strictEqual(normPath('\\\\wsl$\\Ubuntu\\home\\u'), '/home/u');
  assert.notStrictEqual(normPath('/mnt/e/a'), normPath('/mnt/e/ab'));
});

// the per-checkout registry: <git common dir>/bajzi/sessions/<sid>.json, written by panes with other homes
function regfx() {
  const f = fx();
  const dir = path.join(f.repo, '.git', 'bajzi', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const top = fs.realpathSync(f.repo);
  const reg = (sid, o) => fs.writeFileSync(path.join(dir, `${sid}.json`), JSON.stringify({ v: 1, session_id: sid, state: 'working',
    host: 'wsl:Ubuntu', toplevel: top, branch: 'feat/x', cwd: top, pane_id: 'p9', entrypoint: 'cli', ts: NOW - 10, ...o }));
  return { ...f, reg, top };
}
const emptyStatus = (f, extra) => ({ env: { BAJZI_STATUS_DIR: path.join(f.root, 'no-status') }, now: NOW * 1000, ...extra });

test('registry-only record (another home) is live, with host and branch', () => {
  const f = regfx();
  f.reg('other', {});
  const r = liveSessions(f.repo, emptyStatus(f));
  assert.deepStrictEqual(r, [{ session_id: 'other', state: 'working', entrypoint: 'cli', pane_id: 'p9', host: 'wsl:Ubuntu', branch: 'feat/x', cwd: f.top }]);
});

test('registry: toplevel forms, closed, stale, excluded, foreign toplevel', () => {
  const f = regfx();
  f.reg('slash', { toplevel: f.top + '/', cwd: '/elsewhere' });
  f.reg('closed', { state: 'closed' }); f.reg('stale', { ts: NOW - 25 * 3600 }); f.reg('ex', {});
  f.reg('foreign', { toplevel: path.join(f.root, 'a', 'bc'), cwd: path.join(f.root, 'a', 'bc') });
  f.reg('wt', { toplevel: path.join(f.root, 'a', 'wt'), cwd: path.join(f.root, 'a', 'wt') });   // another worktree of the repo
  assert.deepStrictEqual(ids(liveSessions(f.repo, emptyStatus(f, { exclude: ['ex'] }))), ['slash']);
});

test('registry and status records merge by session id, newest ts wins', () => {
  const f = regfx();
  f.rec('both-closed-newer', { ts: NOW - 50 }); f.reg('both-closed-newer', { state: 'closed', ts: NOW - 5 });
  f.rec('both-live-newer', { state: 'closed', ts: NOW - 50 }); f.reg('both-live-newer', { ts: NOW - 5 });
  f.rec('status-newer', { state: 'closed', ts: NOW - 5 }); f.reg('status-newer', { ts: NOW - 50 });
  f.rec('only-status', {});
  const r = liveSessions(f.repo, opts(f));
  assert.deepStrictEqual(ids(r), ['both-live-newer', 'only-status']);
  assert.strictEqual(r.find((x) => x.session_id === 'both-live-newer').host, 'wsl:Ubuntu');
});

test('a non-git checkout reads the status dir only; unparseable registry records are skipped', () => {
  const f = regfx();
  fs.writeFileSync(path.join(f.repo, '.git', 'bajzi', 'sessions', 'junk.json'), '{no');
  f.reg('ok', {});
  assert.deepStrictEqual(ids(liveSessions(f.repo, emptyStatus(f))), ['ok']);
  f.rec('plain', { cwd: path.join(f.root, 'a', 'bc') });
  assert.deepStrictEqual(ids(liveSessions(path.join(f.root, 'a', 'bc'), opts(f))), ['plain']);
});

test('within compares across spellings and respects the path boundary', () => {
  assert.ok(within('/mnt/e/a', 'E:\\a\\sub')); assert.ok(within('E:/a', '/mnt/e/a')); assert.ok(within('E:\\a', 'e:/a/b/c'));
  assert.ok(!within('/mnt/e/a', 'E:\\ab')); assert.ok(!within('E:/a', '/mnt/f/a/b')); assert.ok(within('/', '/x')); assert.ok(!within('/x', '/'));
});

test('a record whose cwd and toplevel are a linked worktree nested inside the checkout is not live for it', () => {
  const f = regfx();
  const nested = path.join(f.repo, 'wt-x');
  fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, '.git'), `gitdir: ${path.join(f.repo, '.git', 'worktrees', 'wt-x')}\n`);
  fs.mkdirSync(path.join(f.repo, '.git', 'worktrees', 'wt-x'), { recursive: true });
  fs.writeFileSync(path.join(f.repo, '.git', 'worktrees', 'wt-x', 'commondir'), '../..\n');
  f.reg('nested', { cwd: nested, toplevel: fs.realpathSync(nested) });
  f.rec('nested-status', { cwd: nested });                       // no toplevel: the cwd's own repo decides
  f.reg('main', {});
  assert.deepStrictEqual(ids(liveSessions(f.repo, opts(f))), ['main']);
  assert.deepStrictEqual(ids(liveSessions(nested, opts(f))), ['nested', 'nested-status']);
});

// pid liveness: a record whose Claude process is gone on THIS machine (same ident) is not live; anything else fails closed.
const { ident } = require('../../hooks/node/lib/proc');
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;   // a child that has exited and been reaped

test('same ident + dead claude_pid is not live; alive pid, foreign ident and no pid stay live', () => {
  const f = fx();
  f.rec('dead', { claude_pid: deadPid(), ident: ident() });
  f.rec('alive', { claude_pid: process.pid, ident: ident() });
  f.rec('foreign', { claude_pid: deadPid(), ident: 'otherhost|linux|pid:[1]' });
  f.rec('no-pid', { ident: ident() });
  f.rec('null-pid', { claude_pid: null, ident: ident() });
  f.rec('no-ident', { claude_pid: deadPid() });
  f.rec('bad-pid', { claude_pid: 'x', ident: ident() });
  assert.deepStrictEqual(ids(liveSessions(f.repo, opts(f))), ['alive', 'bad-pid', 'foreign', 'no-ident', 'no-pid', 'null-pid']);
});

test('the winning record decides: a newer registry record without a pid keeps a dead-pid event record live', () => {
  const f = regfx();
  f.rec('w1', { ts: NOW - 50, claude_pid: deadPid(), ident: ident() }); f.reg('w1', { ts: NOW - 5 });             // registry wins, no pid
  f.rec('w2', { ts: NOW - 5 }); f.reg('w2', { ts: NOW - 50, claude_pid: process.pid, ident: ident() });          // event wins, no pid
  f.rec('w3', { ts: NOW - 5 }); f.reg('w3', { ts: NOW - 5, claude_pid: deadPid(), ident: ident() });             // tie: registry wins, dead
  f.reg('w4', { claude_pid: deadPid(), ident: ident() });                                                         // registry-only, dead
  assert.deepStrictEqual(ids(liveSessions(f.repo, opts(f))), ['w1', 'w2']);
});
