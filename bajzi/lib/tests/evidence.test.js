'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const E = require('../evidence');

const CLI = path.join(__dirname, '..', 'findings-cli.js');
const sh = (d, ...a) => { const r = spawnSync('git', a, { cwd: d, encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); return r.stdout; };
const w = (d, f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
const commit = (d, msg, files) => { for (const [f, t] of Object.entries(files)) w(d, f, t); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', msg); };

// Fixture repo on branch feat with base main, one slice p-t1 (files: a.js), plan harm tags in `harm`.
function repo({ harm = 'none', profile, base } = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-ev-'));
  sh(d, 'init', '-q', '-b', 'main');
  sh(d, 'config', 'user.email', 't@t'); sh(d, 'config', 'user.name', 't');
  commit(d, 'base', { 'README.md': 'x\n', '.gitignore': 'runtime/\n.claude/\n', 'docs/bajzi-package-spec.md': 's\n' });
  sh(d, 'checkout', '-q', '-b', 'feat');
  w(d, 'runtime/slices/p-t1.md', 'tier: 2\nfiles: a.js, lib/\ntest: node --test a.test.js\nacceptance: it works | really\n');
  w(d, 'runtime/plans/p.md', `# Plan · p\nstandard: plan-v1\nharm: ${harm}\n${base ? `Base: ${base}\n` : ''}`);
  if (profile) w(d, '.claude/project-profile.json', JSON.stringify(profile));
  return d;
}
// gh stub on PATH: prints `out`, exits `code`; `missing` = no gh at all.
// `head` = the PR head commit `gh pr view` prints (default: the repo's HEAD now).
function env(d, { out = '', err = '', code = 0, missing = false, head } = {}) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-gh-'));
  if (!missing) {
    w(bin, 'out.txt', out); w(bin, 'err.txt', err); w(bin, 'head.txt', head || sh(d, 'rev-parse', 'HEAD').trim());
    w(bin, 'gh', `#!/bin/sh\nif [ "$1 $2" = "pr view" ]; then cat "${bin}/head.txt"; exit 0; fi\nif [ "$1 $2" != "pr checks" ]; then echo "write refused" >&2; exit 9; fi\ncat "${bin}/out.txt"; cat "${bin}/err.txt" >&2; exit ${code}\n`);
    fs.chmodSync(path.join(bin, 'gh'), 0o755);
    return { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  }
  // no gh at all: only git and node on PATH
  const git = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  fs.symlinkSync(git, path.join(bin, 'git')); fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  return { ...process.env, PATH: bin };
}
const NONE = { err: 'no pull requests found for branch "feat"', code: 1 };
const ev = (d, e, ...a) => spawnSync('node', [CLI, 'evidence', 'p', ...a], { cwd: d, encoding: 'utf8', env: e });
const pack = (d) => fs.readFileSync(path.join(d, 'runtime', 'evidence', 'p.md'), 'utf8');
const win = process.platform === 'win32';

test('pack render: tip, CI none, gate counts and mtime, findings verdict, acceptance table', { skip: win }, () => {
  const d = repo();
  commit(d, 'impl', { 'a.js': '1\n' });
  w(d, 'gate.log', '# tests 5\n# pass 4\n# fail 0\n# pass 3\n');
  w(d, 'runtime/findings/p-r1.md', '# Findings · p · round 1\nrange: a..b\nreviewer: opus\nverdict: CLEAN\nfiles_reviewed: 1\n');
  const r = ev(d, env(d, NONE), '--gate', 'gate.log');
  assert.strictEqual(r.status, 0, r.stderr);
  const t = pack(d);
  assert.match(t, new RegExp(`^tip: ${sh(d, 'rev-parse', 'HEAD').trim()}$`, 'm'));
  assert.match(t, /^CI: none$/m);
  assert.match(t, /^gate: pass 7 · fail 0$/m);
  assert.match(t, /^gate-log: gate\.log \(modified \d{4}-/m);
  assert.match(t, /^findings: runtime\/findings\/p-r1\.md · CLEAN$/m);
  assert.match(t, /\| p-t1 \| it works \\\| really \| node --test a\.test\.js \| pass \|/);
  assert.match(t, /^diff: within/m);
});

test('gate counts accept the spec reporter prefix and a mixed log', { skip: win }, () => {
  const d = repo();
  commit(d, 'impl', { 'a.js': '1\n' });
  w(d, 'gate.log', 'ℹ tests 10\nℹ pass 9\nℹ fail 1\n');
  assert.strictEqual(ev(d, env(d, NONE), '--gate', 'gate.log').status, 0);
  assert.match(pack(d), /^gate: pass 9 · fail 1$/m);
  w(d, 'gate.log', '# pass 3\n# fail 0\nℹ pass 4\nℹ fail 0\n');
  ev(d, env(d, NONE), '--gate', 'gate.log');
  assert.match(pack(d), /^gate: pass 7 · fail 0$/m);
});

test('no gate: gate not run, result unknown', { skip: win }, () => {
  const d = repo(); commit(d, 'impl', { 'a.js': '1\n' });
  assert.strictEqual(ev(d, env(d, NONE)).status, 0);
  assert.match(pack(d), /^gate: not run$/m);
  assert.match(pack(d), /\| unknown \|/);
});

test('a failing gate log marks the table fail', { skip: win }, () => {
  const d = repo(); commit(d, 'impl', { 'a.js': '1\n' }); w(d, 'g.log', '# pass 3\n# fail 1\n');
  ev(d, env(d, NONE), '--gate', 'g.log');
  assert.match(pack(d), /\| fail \|/);
});

test('CI: failing, pending, no checks, unknown (auth error, gh missing)', { skip: win }, () => {
  const d = repo(); commit(d, 'impl', { 'a.js': '1\n' });
  const ci = (e) => { const r = ev(d, e); return [r.status, pack(d).match(/^CI: .*$/m)[0]]; };
  assert.deepStrictEqual(ci(env(d, { out: 'build\tfail\t1m\turl\n', code: 1 })), [0, 'CI: failing']);
  assert.deepStrictEqual(ci(env(d, { out: 'build\tpending\t0\turl\n', code: 8 })), [0, 'CI: pending']);
  assert.deepStrictEqual(ci(env(d, { out: 'build\tpass\t1m\turl\n' })), [0, 'CI: passing']);
  assert.deepStrictEqual(ci(env(d, { err: "no checks reported on the 'feat' branch", code: 1 })), [0, 'CI: none']);
  assert.deepStrictEqual(ci(env(d, { err: 'HTTP 401: bad credentials', code: 1 })), [0, 'CI: unknown (not ready)']);
  assert.deepStrictEqual(ci(env(d, { missing: true })), [0, 'CI: unknown (not ready)']);
});

test('CI: all-pass checks of a PR whose head is not the local HEAD are not passing', { skip: win }, () => {
  const d = repo(); commit(d, 'impl', { 'a.js': '1\n' });
  const r = ev(d, env(d, { out: 'build\tpass\t1m\turl\n', head: 'deadbeef' }));
  assert.strictEqual(r.status, 0);
  assert.match(pack(d), /^CI: unknown \(not ready\)$/m);
});

test('CI: a repo whose remotes are not on GitHub is CI none, exit 0', { skip: win }, () => {
  const d = repo(); commit(d, 'impl', { 'a.js': '1\n' });
  for (const err of ['none of the git remotes configured for this repository point to a known GitHub host.', 'no git remotes found']) {
    assert.strictEqual(ev(d, env(d, { err, code: 1 })).status, 0);
    assert.match(pack(d), /^CI: none$/m);
  }
});

test('gate: no tests ran -> acceptance unknown; a log older than the HEAD commit -> stale, rows unknown', { skip: win }, () => {
  const d = repo(); commit(d, 'impl', { 'a.js': '1\n' });
  w(d, 'zero.log', '# tests 0\n# pass 0\n# fail 0\n');
  ev(d, env(d, NONE), '--gate', 'zero.log');
  assert.match(pack(d), /\| unknown \|/); assert.doesNotMatch(pack(d), /\| pass \|/);
  w(d, 'old.log', '# pass 3\n# fail 0\n');
  const old = new Date(Date.now() - 86400000 * 365); fs.utimesSync(path.join(d, 'old.log'), old, old);
  ev(d, env(d, NONE), '--gate', 'old.log');
  assert.match(pack(d), /^gate: stale/m); assert.match(pack(d), /\| unknown \|/); assert.doesNotMatch(pack(d), /\| pass \|/);
});

test('diff: a glob ending in ** covers the files below it', { skip: win }, () => {
  const d = repo(); w(d, 'runtime/slices/p-t1.md', 'tier: 2\nfiles: src/**\ntest: t\nacceptance: a\n');
  commit(d, 'impl', { 'src/c.js': '1\n', 'src/a/b.js': '1\n' });
  assert.strictEqual(ev(d, env(d, NONE)).status, 0);
  assert.match(pack(d), /^diff: within/m);
});

test('diff: a failing git diff (no merge base) exits 2 and never says within', { skip: win }, () => {
  const d = repo(); sh(d, 'checkout', '-q', '--orphan', 'orph'); commit(d, 'orphan', { 'a.js': '1\n' });
  const r = ev(d, env(d, NONE));
  assert.strictEqual(r.status, 2); assert.match(r.stderr, /diff failed/);
  assert.ok(!fs.existsSync(path.join(d, 'runtime', 'evidence', 'p.md')) || !/^diff: within/m.test(pack(d)));
});

test('release exemption applies only in a repo with the package spec', { skip: win }, () => {
  const d = repo(); commit(d, 'impl', { 'a.js': '1\n' }); commit(d, 'release', { 'CHANGELOG.md': 'c\n' });
  assert.strictEqual(ev(d, env(d, NONE)).status, 0);
  fs.rmSync(path.join(d, 'docs'), { recursive: true }); sh(d, 'rm', '-rq', '--cached', 'docs'); sh(d, 'commit', '-qm', 'drop');
  assert.strictEqual(ev(d, env(d, NONE)).status, 3);
});

test('findings: the highest round of any size is the latest', { skip: win }, () => {
  const d = repo(); commit(d, 'impl', { 'a.js': '1\n' });
  const h = (n, v) => `# Findings · p · round ${n}\nrange: a..b\nreviewer: opus\nverdict: ${v}\nfiles_reviewed: 1\n`;
  w(d, 'runtime/findings/p-r3.md', h(3, 'FINDINGS')); w(d, 'runtime/findings/p-r4.md', h(4, 'CLEAN'));
  ev(d, env(d, NONE));
  assert.match(pack(d), /^findings: runtime\/findings\/p-r4\.md · CLEAN$/m);
});

test('diff: files outside the slices exit 3 and are listed; globs and dirs inside', { skip: win }, () => {
  const d = repo();
  commit(d, 'impl', { 'a.js': '1\n', 'lib/x/y.js': '1\n', 'stray.txt': '1\n' });
  const r = ev(d, env(d, NONE));
  assert.strictEqual(r.status, 3);
  assert.match(pack(d), /^- stray\.txt$/m);
  assert.doesNotMatch(pack(d), /^- (a\.js|lib\/x\/y\.js)$/m);
});

test('diff base: Base: line, default main, unknown base exit 2', { skip: win }, () => {
  const d = repo({ base: 'nope' });
  assert.strictEqual(ev(d, env(d, NONE)).status, 2);
  const d2 = repo({ base: 'main' }); commit(d2, 'impl', { 'a.js': '1\n' });
  assert.strictEqual(ev(d2, env(d2, NONE)).status, 0);
});

test('release-commit exemption', { skip: win }, () => {
  const d = repo();
  commit(d, 'impl', { 'a.js': '1\n' });
  commit(d, 'release', { 'README.md': 'y\n', 'CHANGELOG.md': 'c\n', 'bajzi/.claude-plugin/plugin.json': '{}\n' });
  assert.strictEqual(ev(d, env(d, NONE)).status, 0);
  // a commit mixing an outside file with a release file: the release file counts
  commit(d, 'mixed', { 'stray.txt': '1\n', 'CHANGELOG.md': 'd\n' });
  const r = ev(d, env(d, NONE));
  assert.strictEqual(r.status, 3);
  assert.match(pack(d), /^- CHANGELOG\.md$/m);
});

test('merge from the base is covered; from another branch or an evil merge still counts', { skip: win }, () => {
  const d = repo(); commit(d, 'impl', { 'a.js': '1\n' });
  sh(d, 'checkout', '-q', 'main'); commit(d, 'base moves', { 'other.txt': '1\n' });
  sh(d, 'checkout', '-q', 'feat'); sh(d, 'merge', '-q', '--no-ff', '-m', 'merge base', 'main');
  assert.strictEqual(ev(d, env(d, NONE)).status, 0);
  // another branch
  sh(d, 'checkout', '-q', '-b', 'side', 'main~1'); commit(d, 'side', { 'side.txt': '1\n' });
  sh(d, 'checkout', '-q', 'feat'); sh(d, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
  assert.strictEqual(ev(d, env(d, NONE)).status, 3);
  assert.match(pack(d), /^- side\.txt$/m);
  // evil merge: edits an outside file itself
  const d2 = repo(); commit(d2, 'impl', { 'a.js': '1\n' });
  sh(d2, 'checkout', '-q', '-b', 'side', 'main'); commit(d2, 'side', { 'a2.js': '1\n' });
  sh(d2, 'checkout', '-q', 'feat'); sh(d2, 'merge', '-q', '--no-ff', '--no-commit', 'side');
  w(d2, 'a2.js', '2\n'); w(d2, 'evil.txt', 'e\n'); sh(d2, 'add', '-A'); sh(d2, 'commit', '-qm', 'evil merge');
  assert.strictEqual(ev(d2, env(d2, NONE)).status, 3);
  assert.match(pack(d2), /^- evil\.txt$/m);
});

test('cross-review: joint via profile or task file, with tags; solo and untagged joint need none', { skip: win }, () => {
  for (const harm of ['money', 'migration', 'auth', 'delete', 'deletion', 'bogus', '']) {
    const d = repo({ harm, profile: { joint: true } }); commit(d, 'impl', { 'a.js': '1\n' });
    assert.strictEqual(E.needsCrossReview(d, 'p'), true, harm);
    const r = ev(d, env(d, NONE));
    assert.strictEqual(r.status, 2, harm); assert.match(pack(d), /^cross-review: MISSING$/m);
    w(d, 'runtime/findings/p-cross.md', '# x\n');
    assert.strictEqual(ev(d, env(d, NONE)).status, 0); assert.match(pack(d), /^cross-review: runtime\/findings\/p-cross\.md$/m);
  }
  const t = repo({ harm: 'money' }); commit(t, 'impl', { 'a.js': '1\n' });
  assert.strictEqual(E.isJoint(t), false); assert.strictEqual(E.needsCrossReview(t, 'p'), false);
  w(t, '.git/bajzi-task-files.json', '{}');
  assert.strictEqual(E.isJoint(t), true); assert.strictEqual(E.needsCrossReview(t, 'p'), true);
  assert.strictEqual(ev(t, env(t, NONE)).status, 2);
  const u = repo({ harm: 'live', profile: { joint: true } });
  assert.strictEqual(E.needsCrossReview(u, 'p'), false);
  const n = repo({ harm: 'none', profile: { joint: true } });
  assert.strictEqual(E.needsCrossReview(n, 'p'), false);
  const s = repo({ harm: 'money', profile: { joint: false } });
  assert.strictEqual(E.needsCrossReview(s, 'p'), false);
  const legacy = repo({ profile: { joint: true } }); w(legacy, 'runtime/plans/p.md', '# Plan\n');
  assert.strictEqual(E.needsCrossReview(legacy, 'p'), false);
});

test('bad usage exits 2', () => {
  const d = repo();
  assert.strictEqual(spawnSync('node', [CLI, 'evidence'], { cwd: d }).status, 2);
  assert.strictEqual(spawnSync('node', [CLI, 'evidence', 'zz'], { cwd: d }).status, 2);
});

test('review skill step 7 runs FC evidence after the gate, with --gate', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', '..', 'skills', 'review', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(s, /only after the full gate has exited and passed, run `FC evidence "<stem>" --gate <gate-output-file>`/);
  assert.match(s, /keeping the gate's own exit status \(`set -o pipefail`/);
});
