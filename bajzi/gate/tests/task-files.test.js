'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkTaskFiles } = require('../pre-commit.js');

const BR = 'dev/12-login-form';
function dir(task) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-tf-'));
  if (task !== undefined) fs.writeFileSync(path.join(d, 'bajzi-task-files.json'), typeof task === 'string' ? task : JSON.stringify(task));
  return d;
}
const T = (files, branch = BR) => ({ v: 1, branch, task_id: '12', issue: 'u', files });
const M = p => ({ status: 'M', path: p });

test('no task file -> ok, skipped', () => {
  assert.deepStrictEqual(checkTaskFiles({ gitDir: dir(), branch: BR, staged: [M('x')] }), { ok: true, skipped: 'no-task-file', offending: [] });
});
test('invalid json -> ok, skipped', () => {
  assert.strictEqual(checkTaskFiles({ gitDir: dir('{nope'), branch: BR, staged: [M('x')] }).skipped, 'invalid');
  assert.strictEqual(checkTaskFiles({ gitDir: dir({ v: 1, branch: BR, files: 'x' }), branch: BR, staged: [M('x')] }).skipped, 'invalid');
});
test('branch mismatch -> ok, skipped', () => {
  const r = checkTaskFiles({ gitDir: dir(T(['src/**'])), branch: 'other', staged: [M('README.md')] });
  assert.deepStrictEqual([r.ok, r.skipped], [true, 'branch-mismatch']);
});
test('all staged under globs -> ok', () => {
  const r = checkTaskFiles({ gitDir: dir(T(['src/login/**', 'tests/login/**'])), branch: BR, staged: [M('src/login/a.js'), { status: 'A', path: 'tests/login/deep/b.js' }] });
  assert.deepStrictEqual([r.ok, r.offending], [true, []]);
});
test('unlisted modify -> refused', () => {
  const r = checkTaskFiles({ gitDir: dir(T(['src/**'])), branch: BR, staged: [M('src/a.js'), M('README.md')] });
  assert.deepStrictEqual([r.ok, r.offending], [false, ['README.md']]);
});
test('rename listed -> unlisted refused, names the new path; unlisted -> listed refused too', () => {
  const g = dir(T(['src/**']));
  assert.deepStrictEqual(checkTaskFiles({ gitDir: g, branch: BR, staged: [{ status: 'R100', oldPath: 'src/a.js', path: 'lib/a.js' }] }).offending, ['lib/a.js']);
  assert.deepStrictEqual(checkTaskFiles({ gitDir: g, branch: BR, staged: [{ status: 'R100', oldPath: 'lib/a.js', path: 'src/a.js' }] }).offending, ['lib/a.js']);
});
test('delete of unlisted file refused', () => {
  const r = checkTaskFiles({ gitDir: dir(T(['src/**'])), branch: BR, staged: [{ status: 'D', path: 'README.md' }] });
  assert.deepStrictEqual([r.ok, r.offending], [false, ['README.md']]);
});
test('dot dir glob and spaces match', () => {
  const r = checkTaskFiles({ gitDir: dir(T(['.github/**', 'docs/**'])), branch: BR, staged: [M('.github/workflows/ci.yml'), M('docs/a b.md'), M('docs/日.md')] });
  assert.strictEqual(r.ok, true);
});
test('dot files inside a listed folder or ** count as listed', () => {
  assert.strictEqual(checkTaskFiles({ gitDir: dir(T(['src/**'])), branch: BR, staged: [M('src/.eslintrc.json')] }).ok, true);
  assert.strictEqual(checkTaskFiles({ gitDir: dir(T(['**'])), branch: BR, staged: [M('.gitignore')] }).ok, true);
});
test('missing task_id or issue -> ok, skipped invalid', () => {
  for (const k of ['task_id', 'issue']) {
    const t = T(['src/**']); delete t[k];
    const r = checkTaskFiles({ gitDir: dir(t), branch: BR, staged: [M('README.md')] });
    assert.deepStrictEqual([r.ok, r.skipped], [true, 'invalid']);
  }
  const e = T(['src/**']); e.issue = '';
  assert.strictEqual(checkTaskFiles({ gitDir: dir(e), branch: BR, staged: [M('README.md')] }).skipped, 'invalid');
});
test('dot opening a brace alternative counts as listed', () => {
  assert.strictEqual(checkTaskFiles({ gitDir: dir(T(['{.github,docs}/**'])), branch: BR, staged: [M('.github/workflows/ci.yml')] }).ok, true);
  assert.strictEqual(checkTaskFiles({ gitDir: dir(T(['src/{.eslintrc,package.json}'])), branch: BR, staged: [M('src/.eslintrc')] }).ok, true);
});
