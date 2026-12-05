'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

for (const skill of ['implement', 'fix']) {
  test(`${skill} SKILL.md commits by path and refuses a peer's staged files`, () => {
    const t = fs.readFileSync(path.join(__dirname, '..', '..', 'skills', skill, 'SKILL.md'), 'utf8');
    assert.match(t, /git diff --cached --name-only/);
    assert.match(t, /a peer has staged files: <paths>/);
    assert.match(t, /never unstage, stash or reset/);
    assert.match(t, /git commit -m "[^"]*" -- </);
    for (const l of t.split('\n').filter((l) => /git commit -m "<slice-id>: /.test(l))) {
      assert.match(l, /" -- </, l);
    }
  });
}
