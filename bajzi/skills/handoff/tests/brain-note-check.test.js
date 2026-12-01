'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'brain-note-check.js');
const LINE = 'BRAIN-NOTE: none since last handoff\n';
const ago = ms => new Date(Date.now() + ms).toISOString();

function run({ rows, handoff = true, sid = 'S1', env = {} }) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bnc-'));
  const hf = path.join(d, 'h.md');
  if (handoff) { fs.writeFileSync(hf, 'x'); const t = new Date(Date.now() - 60000); fs.utimesSync(hf, t, t); }
  if (rows !== undefined) fs.writeFileSync(path.join(d, 'notes.jsonl'), rows.join('\n'));
  const e = { ...process.env, BRAIN_DB: path.join(d, 'brain.db'), ...env };
  delete e.CLAUDE_CODE_SESSION_ID;
  if (sid) e.CLAUDE_CODE_SESSION_ID = sid;
  const r = spawnSync('node', [SCRIPT, hf], { env: e, encoding: 'utf8' });
  assert.strictEqual(r.status, 0);
  return r.stdout;
}
const row = o => JSON.stringify({ session_id: 'S1', by: 'agent', ts: ago(0), ...o });

test('own note after mtime -> silent', () => assert.strictEqual(run({ rows: [row()] }), ''));
test('only hook rows -> line', () => assert.strictEqual(run({ rows: [row({ by: 'hook' })] }), LINE));
test('other session -> line', () => assert.strictEqual(run({ rows: [row({ session_id: 'S2' })] }), LINE));
test('older than handoff -> line', () => assert.strictEqual(run({ rows: [row({ ts: ago(-3600000) })] }), LINE));
test('no handoff file + own note -> silent', () => assert.strictEqual(run({ rows: [row({ ts: ago(-3600000) })], handoff: false }), ''));
test('no session id -> silent', () => assert.strictEqual(run({ rows: [row()], sid: '' }), ''));
test('missing journal -> silent', () => assert.strictEqual(run({}), ''));
test('garbage lines skipped', () => assert.strictEqual(run({ rows: ['{bad', '', row()] }), ''));
test('garbage only -> line', () => assert.strictEqual(run({ rows: ['{bad'] }), LINE));
test('BRAIN_DB honoured over home default', () => {
  assert.strictEqual(run({ rows: [row()], env: { HOME: '/nonexistent' } }), '');
});

test('SKILL.md step names script and Pending decisions', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8');
  assert.match(s, /brain-note-check\.js/);
  assert.match(s, /BRAIN-NOTE/);
  assert.match(s, /brain note/);
  assert.match(s, /## Pending decisions/);
});
