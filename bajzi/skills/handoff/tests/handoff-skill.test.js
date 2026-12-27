'use strict';
// The handoff skill ships unchanged in the Cowork build, which has no hooks: it must keep a manual live-peer check and
// present the PreToolUse guard as conditional on installed hooks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

for (const dir of ['bajzi', 'bajzi-cowork']) {
  const md = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', dir, 'skills', 'handoff', 'SKILL.md'), 'utf8');
  test(`${dir} handoff skill skips migration when SessionStart says to keep writing the loaded file`, () => {
    const migration = md.split('**Migration:**')[1].split('\n\n')[0].replace(/\s+/g, ' ');
    assert.match(migration, /If the SessionStart note says to keep writing the loaded file, leave `runtime\/HANDOFF\.md` where it is\. Otherwise, if it exists, MOVE it to `runtime\/handoff\/<slug>\.md`/);
    assert.doesNotMatch(migration, /do not leave both/i);
    const hard = md.split('## At the context hard limit')[1].split('\n## ')[0];
    assert.match(hard, /If the SessionStart note says to keep writing the loaded file, Write that file instead/);
  });

  test(`${dir} handoff skill keeps the manual live-peer check and a hook-conditional guard`, () => {
    assert.match(md, /Without hooks[^]*`Owner-session:`[^]*under 2 hours old/);
    assert.match(md, /Where the bajzi hooks are installed, a PreToolUse guard/);
    assert.ok(!/older than 2 hours, keep the one line/.test(md));
  });
}
