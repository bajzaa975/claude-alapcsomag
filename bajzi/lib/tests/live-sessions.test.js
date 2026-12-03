'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HELPER = path.join(__dirname, '..', 'live-sessions.js');
const { liveSessions } = require(HELPER);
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
  assert.strictEqual(r.stdout, `s1 working cli - ${fs.realpathSync(f.repo)}\n`);
  assert.strictEqual(cli(f, [f.repo, '--exclude', 's1']).status, 0);
  const ex = path.join(f.root, 'sids'); fs.writeFileSync(ex, 's1\n');
  assert.strictEqual(cli(f, [f.repo, '--exclude-file', ex]).status, 0);
  assert.strictEqual(cli(f, [path.join(f.root, 'nope')]).status, 2);
  assert.strictEqual(cli(f, []).status, 2);
  assert.strictEqual(cli(f, [f.repo, '--bogus']).status, 2);
  assert.strictEqual(cli(f, [f.repo, '--exclude-file', f.root]).status, 2);   // unreadable (a directory)
});
