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
// gh stub: logs every call to calls.txt; only the read-only `pr checks` / `pr view` answer, anything else exits 9. Default: no PR.
function env({ out = '', err = 'no pull requests found for branch "feat"', code = 1, head } = {}) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-gh-'));
  w(bin, 'out.txt', out); w(bin, 'err.txt', err);
  w(bin, 'gh', `#!/bin/sh\necho "$@" >> "${bin}/calls.txt"\nif [ "$1 $2" = "pr view" ]; then ${head ? `echo ${head}` : 'git rev-parse HEAD'}; exit 0; fi\nif [ "$1 $2" = "pr checks" ]; then cat "${bin}/out.txt"; cat "${bin}/err.txt" >&2; exit ${code}; fi\nexit 9\n`); fs.chmodSync(path.join(bin, 'gh'), 0o755);
  const all = () => (fs.existsSync(path.join(bin, 'calls.txt')) ? fs.readFileSync(path.join(bin, 'calls.txt'), 'utf8') : '');
  return { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` }, calls: () => all().split('\n').filter((l) => l && !/^pr (checks|view)\b/.test(l)).join('\n') };
}
const mr = (d, e) => spawnSync('node', [CLI, 'merge-ready', 'p'], { cwd: d, encoding: 'utf8', env: e.env });

test('all green: yes, exit 0, interfaces none, no gh write call', { skip: win }, () => {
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

test('four limits: `money: yes`, `money=yes` and `money-yes` are yes too', { skip: win }, () => {
  const e = env();
  for (const sep of [': ', '=', '-']) {
    const d = repo(); w(d, 'runtime/plans/p.md', fs.readFileSync(path.join(d, 'runtime/plans/p.md'), 'utf8').replace('money no', `money${sep}yes`));
    assert.match(mr(d, e).stdout, /four-limits item marked yes: money/, sep);
  }
});

test('plan files are read together: a yes in docs/superpowers/plans counts although runtime/plans exists', { skip: win }, () => {
  const d = repo(); w(d, 'docs/superpowers/plans/p.md', '# Plan\nFour limits: money no · keys no · deletion yes · outside party no\n');
  const r = mr(d, env());
  assert.strictEqual(r.status, 2); assert.match(r.stdout, /four-limits item marked yes: deletion/);
});

test('CI none in the pack but a failing, pending or unknown PR check now -> no; a PR head that is not HEAD -> no', { skip: win }, () => {
  const cases = [[{ out: 'build\tfail\t1m\turl\n', err: '' }, /not green: failing/], [{ out: 'build\tpending\t0\turl\n', err: '', code: 8 }, /not green: pending/],
    [{ err: 'HTTP 401: bad credentials' }, /not green: unknown/], [{ out: 'build\tpass\t1m\turl\n', err: '', code: 0, head: 'deadbeef' }, /not green: unknown/]];
  for (const [o, re] of cases) { const r = mr(repo(), env(o)); assert.strictEqual(r.status, 2); assert.match(r.stdout, re); }
  const ok = mr(repo(), env({ out: 'build\tpass\t1m\turl\n', err: '', code: 0 })); assert.strictEqual(ok.status, 0, ok.stdout);
});

test('a gate log older than the HEAD commit: the pack is stale-gate and merge-ready says no', { skip: win }, () => {
  const d = repo(); const e = env();
  w(d, 'g.log', '# pass 3\n# fail 0\n'); const old = new Date(Date.now() - 86400000 * 365); fs.utimesSync(path.join(d, 'g.log'), old, old);
  w(d, 'runtime/findings/p-r1.md', '# Findings · p · round 1\nrange: a..b\nreviewer: opus\nverdict: CLEAN\nfiles_reviewed: 1\n');
  assert.strictEqual(spawnSync('node', [CLI, 'evidence', 'p', '--gate', 'g.log'], { cwd: d, encoding: 'utf8', env: e.env }).status, 0);
  const r = mr(d, e); assert.strictEqual(r.status, 2); assert.match(r.stdout, /stale gate/);
});
