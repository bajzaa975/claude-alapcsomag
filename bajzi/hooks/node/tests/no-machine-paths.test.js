'use strict';
// The public tree holds no maintainer machine path: the guard reads its one extra write path from
// env ORCH_CTX_EXTRA_WRITE_PATH. The scan covers the drive-d AI folder (both slash forms) and any WSL path on drive d (no exception).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..', '..', '..');
// Built from pieces so this file does not contain the patterns it scans for.
const BAD = new RegExp([`D:/${'AI'}`, `D:\\\\${'AI'}`, `/mnt/${'d'}/`].join('|'), 'i');

test('no tracked file holds a maintainer machine path (drive-d AI folder, any WSL drive-d path)', () => {
  const files = execFileSync('git', ['ls-files', '-z', 'bajzi', 'bajzi-cowork', 'docs', 'README.md'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter(Boolean);
  assert.ok(files.length > 50, 'git ls-files found the tree');
  const hits = files.filter(f => fs.existsSync(path.join(ROOT, f)) && BAD.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  assert.deepStrictEqual(hits, []);
});
