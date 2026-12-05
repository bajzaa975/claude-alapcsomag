'use strict';
// The handoff skill ships unchanged in the Cowork build, which has no hooks: it must keep a manual live-peer check and
// present the PreToolUse guard as conditional on installed hooks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

for (const dir of ['bajzi', 'bajzi-cowork']) {
  test(`${dir} handoff skill keeps the manual live-peer check and a hook-conditional guard`, () => {
    const md = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', dir, 'skills', 'handoff', 'SKILL.md'), 'utf8');
    assert.match(md, /Without hooks[^]*`Owner-session:`[^]*under 2 hours old/);
    assert.match(md, /Where the bajzi hooks are installed, a PreToolUse guard/);
    assert.ok(!/older than 2 hours, keep the one line/.test(md));
  });
}
