'use strict';
// ask-owner.js (SessionStart): ORCH_BUS_PANE non-empty -> the owner-questions rule as context; else nothing.
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');
const { NODE_DIR, runScript } = require('./helpers');
const { RULE, EDIT_RULE } = require(path.join(NODE_DIR, 'ask-owner.js'));
const SCRIPT = path.join(NODE_DIR, 'ask-owner.js');
const run = (pane) => runScript(SCRIPT, '{}', { ORCH_BUS_PANE: pane }); // undefined deletes it from the child env
test('pane set -> RULE as SessionStart context with the key phrases', () => {
  const r = run('p-1');
  assert.equal(r.code, 0);
  const o = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(o.hookEventName, 'SessionStart');
  assert.equal(o.additionalContext, RULE + '\n' + EDIT_RULE);
  for (const s of ['mcp__orch-bus__ask_owner', 'select:mcp__orch-bus__ask_owner', 'Question for you in the panel: <title>',
    'set default_taken, carry on, do not wait', 'blocking=true', 'claude -p', 'never set blocking=true',
    'secret', 'or ask the owner to send one', 'a hook refuses blocking=true and AskUserQuestion', 'Artifact checklist', 'ask the way your other instructions say', 'mcp__orch-bus__owner_answered', 'so the panel card closes',
    'after "Now write only:"', "question -> 'Question for you in the panel: <title>'", "step -> 'Step for you in the panel (Your steps): <title>'", "info -> 'Info for you in the panel: <title>'"]) assert.ok(RULE.includes(s), s);
  assert.match(RULE, /only as a deferred name: load it via ToolSearch `select:mcp__orch-bus__ask_owner` before treating it as absent/);
  assert.match(RULE, /Report waiting only with a card id from ask_owner in THIS session/);
  assert.match(RULE, /Repost handoff-, note- or memory-only cards now via ask_owner/);
  assert.match(RULE, /If you have the earlier id, close it now via owner_answered with "replaced by the new card"/);
  assert.match(RULE, /Attended risky reposts still block \(blocking=true, end turn\)\. Non-blocking cards never stop the session/);
});
test('pane unset or empty -> nothing', () => {
  for (const p of [undefined, '']) { const r = run(p); assert.deepEqual([r.code, r.stdout], [0, ''], String(p)); }
});
test('RULE is at most 2300 bytes', () => assert.ok(Buffer.byteLength(RULE) <= 2300, String(Buffer.byteLength(RULE))));
test('EDIT_RULE: emitted right after RULE with the pane set, absent without, under 300 bytes', () => {
  assert.ok(Buffer.byteLength(EDIT_RULE) < 300);
  assert.ok(EDIT_RULE.startsWith('FILE EDITS:') && EDIT_RULE.includes('never with sed -i, cat > or cat >> in Bash'));
  assert.ok(JSON.parse(run('p-1').stdout).hookSpecificOutput.additionalContext.endsWith(RULE + '\n' + EDIT_RULE));
  assert.ok(!run(undefined).stdout.includes('FILE EDITS'));
});
test('hooks.json registers it once on SessionStart with the full matcher', () => {
  const h = JSON.parse(fs.readFileSync(path.join(NODE_DIR, '..', 'hooks.json'), 'utf8'));
  const e = h.hooks.SessionStart.filter((x) => x.hooks.some((c) => c.command.endsWith('hooks/node/ask-owner.js"')));
  assert.equal(e.length, 1);
  assert.equal(e[0].matcher, 'startup|clear|compact|resume');
});
test('RULE: owner request is the approval', () => {
  assert.ok(RULE.includes('IS the approval: do it now, no approval card for it'));
  assert.ok(RULE.includes('Cards are only for decisions the owner did not request'));
});
