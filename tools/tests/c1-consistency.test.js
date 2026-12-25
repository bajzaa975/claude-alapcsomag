'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const rd = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');

test('respec-cards: no owner-language default for question text or labels', () => {
  assert.doesNotMatch(rd('bajzi/skills/respec-cards/SKILL.md'), /in the owner's language/);
});

test('night-run: story prompt and brief share context thresholds', () => {
  const run = rd('bajzi/skills/night-run/run.sh');
  const brief = rd('bajzi/skills/night-run/templates/BRIEF.md.tmpl');
  assert.match(run, /at 40% of it stop taking new scope, at 50% finalize/);
  assert.match(brief, /at roughly 40%\*\*: stop taking new scope/);
  assert.match(brief, /at roughly 50%\*\*, or at the FINALIZE/);
});

for (const plugin of ['bajzi', 'bajzi-cowork']) {
  test(`${plugin}: plain handoff mentions /clear only outside the app`, () => {
    const plain = rd(`${plugin}/skills/handoff/SKILL.md`).split('**Plain mode')[1].split('\n\n')[0];
    assert.match(plain, /in an orchestrator app pane, say only that the HANDOFF is done\./i);
    assert.match(plain, /only outside the app[^.]*`\/clear`/i);
  });

  test(`${plugin}: autopilot saves progress and stops even without hook reports`, () => {
    const rule = rd(`${plugin}/skills/autopilot/SKILL.md`).split('**CONTEXT DISCIPLINE:**')[1].split('**CLOSING REPORT:**')[0];
    assert.match(rule, /no hook can report the limit[^.]*low-context or auto-compaction notice counts as the limit/i);
    assert.match(rule, /handoff[^.]*after every item/i);
    assert.match(rule, /at the limit[^.]*do NOT start a new\s+item/i);
  });
}

test('shared context rule defers to run thresholds and covers missing hook reports', () => {
  const rule = rd('shared/CLAUDE.md').split('2. **Use sub-agents')[0];
  assert.match(rule, /run brief or prompt[^.]*own context thresholds[^.]*takes precedence/i);
  assert.match(rule, /no hook can report the limit[^.]*low-context or auto-compaction notice/i);
});

for (const [file, start] of [
  ['README.md', '- **Context guard**'],
  ['bajzi/README.md', '- **Context guard**'],
  ['docs/dev-process.md', '- context-guard:'],
  ['docs/bajzi-package-spec.md', '| `/bajzi:handoff` (`bajzi/skills/handoff/SKILL.md`)'],
]) {
  test(`${file}: hard-limit summary includes owner cards and their lookup`, () => {
    const summary = rd(file).split(start)[1].split(/\n(?:\s*- |\|)/)[0];
    assert.match(summary, /ask_owner.*owner_answered.*ToolSearch.*select:/s);
  });
}
