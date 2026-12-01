'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'findings-cli.js');
const sh = (d, ...a) => { const r = spawnSync('git', a, { cwd: d, encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); return r.stdout; };
const w = (d, f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
const win = process.platform === 'win32';

// Fixture: repo on feat (base main), one slice p-t1 (files: a.js), a fully green pack. `plan` = extra plan lines, `pack` = overrides.
function repo({ plan = '', pack = {}, remote = true, other = false } = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-mr-'));
  sh(d, 'init', '-q', '-b', 'main');
  sh(d, 'config', 'user.email', 't@t'); sh(d, 'config', 'user.name', 't');
  w(d, 'README.md', 'x\n'); w(d, '.gitignore', 'runtime/\n.claude/\n');
  sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'base');
  if (other) { sh(d, 'branch', 'other'); }
  sh(d, 'checkout', '-q', '-b', 'feat');
  w(d, 'runtime/slices/p-t1.md', 'tier: 2\nfiles: a.js\ntest: node --test a.test.js\nacceptance: it works\n');
  w(d, 'runtime/plans/p.md', `# Plan · p\nstandard: plan-v1\nharm: none\nFour limits: money no · keys no · deletion no · outside party no\n${plan}`);
  w(d, 'a.js', '1\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'impl');
  if (remote) { const b = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-mr-bare-')); sh(b, 'init', '-q', '--bare'); sh(d, 'remote', 'add', 'origin', b); sh(d, 'push', '-q', 'origin', 'main', 'feat'); if (other) sh(d, 'push', '-q', 'origin', 'other'); }
  const tip = sh(d, 'rev-parse', 'HEAD').trim();
  const o = { tip, ci: 'none', findings: 'runtime/findings/p-r1.md · CLEAN', result: 'pass', ...pack };
  w(d, 'runtime/evidence/p.md', `# Evidence · p\ntip: ${o.tip}\nbase: main\nCI: ${o.ci}\nfindings: ${o.findings}\n\n| slice | acceptance | test | result |\n| --- | --- | --- | --- |\n| p-t1 | it works | t | ${o.result} |\n\ndiff: within the slices' files:\n`);
  return d;
}
// gh stub: logs every call to calls.txt; any write subcommand would show up there.
function env() {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-gh-'));
  w(bin, 'gh', `#!/bin/sh\necho "$@" >> "${bin}/calls.txt"\nexit 9\n`); fs.chmodSync(path.join(bin, 'gh'), 0o755);
  return { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` }, calls: () => (fs.existsSync(path.join(bin, 'calls.txt')) ? fs.readFileSync(path.join(bin, 'calls.txt'), 'utf8') : '') };
}
const mr = (d, e) => spawnSync('node', [CLI, 'merge-ready', 'p'], { cwd: d, encoding: 'utf8', env: e.env });

test('all green: yes, exit 0, interfaces none, no gh call', { skip: win }, () => {
  const d = repo(); const e = env(); const r = mr(d, e);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^merge-ready: yes\ninterfaces: none\n$/);
  assert.strictEqual(e.calls(), '');
});

test('each failing condition is named, exit 2', { skip: win }, () => {
  const e = env();
  const cases = [
    [{ pack: { ci: 'failing' } }, /CI is not green: failing/],
    [{ pack: { findings: 'runtime/findings/p-r1.md · NEEDS_FIX' } }, /not CLEAN/],
    [{ pack: { result: 'fail' } }, /acceptance not all pass \(p-t1\)/],
    [{ plan: 'Interfaces: broken line\n' }, /malformed Interfaces line/],
    [{ pack: { tip: 'deadbeef' } }, /^merge-ready: no \(stale evidence\)/],
  ];
  for (const [o, re] of cases) { const r = mr(repo(o), e); assert.strictEqual(r.status, 2); assert.match(r.stdout, re); assert.match(r.stdout, /^merge-ready: no/); }
  const d = repo(); sh(d, 'config', 'user.name', 't'); w(d, 'b.js', '1\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'more');
  const tip = sh(d, 'rev-parse', 'HEAD').trim(); const pk = fs.readFileSync(path.join(d, 'runtime/evidence/p.md'), 'utf8').replace(/^tip: .*$/m, `tip: ${tip}`);
  w(d, 'runtime/evidence/p.md', pk);
  assert.match(mr(d, e).stdout, /diff outside the slices' files: b\.js/);
  const l = repo(); w(l, 'runtime/plans/p.md', fs.readFileSync(path.join(l, 'runtime/plans/p.md'), 'utf8').replace('deletion no', 'deletion yes'));
  assert.match(mr(l, e).stdout, /four-limits item marked yes: deletion/);
  const j = repo({ pack: {} }); w(j, 'runtime/plans/p.md', fs.readFileSync(path.join(j, 'runtime/plans/p.md'), 'utf8').replace('harm: none', 'harm: money')); w(j, '.claude/project-profile.json', '{"joint":true}');
  assert.match(mr(j, e).stdout, /cross-review missing/);
  w(j, 'runtime/findings/p-cross.md', 'x\n'); assert.strictEqual(mr(j, e).status, 0);
  assert.strictEqual(e.calls(), '');
});

test('interface point: passes on both sides -> yes; other side failing, absent, behind or no remote -> no; worktree removed', { skip: win }, () => {
  const e = env();
  const d = repo({ other: true, plan: 'Interfaces: api: test -f README.md @ other\n' });
  let r = mr(d, e); assert.strictEqual(r.status, 0, r.stdout); assert.match(r.stdout, /interface api: passed on both sides/);
  assert.doesNotMatch(sh(d, 'worktree', 'list'), /bajzi-mr-\w+.*other/);
  assert.strictEqual(sh(d, 'worktree', 'list').trim().split('\n').length, 1);
  // test that only exists on this branch -> fails on the other side
  const f = repo({ other: true, plan: 'Interfaces: api: test -f a.js @ other\n' });
  r = mr(f, e); assert.strictEqual(r.status, 2); assert.match(r.stdout, /test failed on other/);
  r = mr(repo({ other: true, plan: 'Interfaces: api: true @ nowhere\n' }), e); assert.match(r.stdout, /unverified \(nowhere is not available locally\)/);
  r = mr(repo({ other: true, remote: false, plan: 'Interfaces: api: true @ other\n' }), e); assert.match(r.stdout, /unverified \(no remote/);
  // local branch behind the remote
  const b = repo({ other: true, plan: 'Interfaces: api: true @ other\n' });
  sh(b, 'checkout', '-q', 'other'); w(b, 'o.txt', '1\n'); sh(b, 'add', '-A'); sh(b, 'commit', '-qm', 'o'); sh(b, 'push', '-q', 'origin', 'other'); sh(b, 'reset', '-q', '--hard', 'HEAD~1'); sh(b, 'checkout', '-q', 'feat');
  r = mr(b, e); assert.strictEqual(r.status, 2); assert.match(r.stdout, /unverified \(local other is behind origin\)/);
  assert.strictEqual(e.calls(), '');
});
