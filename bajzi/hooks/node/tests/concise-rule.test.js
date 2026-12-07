'use strict';
// concise-rule.sh (SessionStart): the concise-talk rule as additionalContext on every source.
const test = require('node:test'); const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const HOOKS_DIR = path.join(__dirname, '..', '..');
const RULE = 'TALK CONCISELY - MANDATORY';

test('hooks.json wires concise-rule.sh on SessionStart startup|clear|compact|resume, timeout 5, no onFailure', () => {
  const e = require(path.join(HOOKS_DIR, 'hooks.json')).hooks.SessionStart.filter((x) =>
    x.hooks.some((c) => c.command === 'bash "${CLAUDE_PLUGIN_ROOT}/hooks/concise-rule.sh"'));
  assert.deepEqual(e, [{ matcher: 'startup|clear|compact|resume', hooks: [
    { type: 'command', command: 'bash "${CLAUDE_PLUGIN_ROOT}/hooks/concise-rule.sh"', timeout: 5 }] }]);
});

test('the script prints only the rule as valid SessionStart JSON and exits 0, without stdin', () => {
  const r = spawnSync('bash', [path.join(HOOKS_DIR, 'concise-rule.sh')], { encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.deepEqual(Object.keys(JSON.parse(r.stdout)), ['hookSpecificOutput']);
  const o = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(o.hookEventName, 'SessionStart');
  assert.ok(o.additionalContext.startsWith(RULE), o.additionalContext);
  assert.match(o.additionalContext, /requested reports stay complete\./);
  assert.ok(o.additionalContext.includes('Owner question cards (ask_owner) are exempt'), o.additionalContext);
});
