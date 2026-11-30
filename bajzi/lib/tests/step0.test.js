'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { step0File, step0 } = require('../step0');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'step0-'));
const asst = (id, out, tool) => JSON.stringify({ type: 'assistant', message: { id, usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 999, output_tokens: out },
  content: tool ? [{ type: 'tool_use', name: tool }] : [{ type: 'text', text: 'x' }] } });
const write = (lines) => { const d = tmp(); const f = path.join(d, 's1.jsonl'); fs.writeFileSync(f, lines.join('\n')); return f; };

test('edit at turn 3 -> sum of turns 1-2 (cache reads excluded)', async () => {
  const r = await step0File(write([asst('a', 100, 'Read'), asst('b', 200, 'Grep'), asst('c', 300, 'Edit')]));
  assert.strictEqual(r.first_edit_turn, 3);
  assert.strictEqual(r.tokens_before_edit, 115 + 215);
  assert.strictEqual(r.tokens_total, 115 + 215 + 315);
  assert.strictEqual(r.session, 's1');
});
test('no edit -> null, before == total', async () => {
  const r = await step0File(write([asst('a', 100, 'Read'), asst('b', 50)]));
  assert.strictEqual(r.first_edit_turn, null);
  assert.strictEqual(r.tokens_before_edit, r.tokens_total);
  assert.strictEqual(r.tokens_total, 115 + 65);
});
test('garbage and usage-less lines are skipped', async () => {
  const r = await step0File(write(['not json', '{"type":"assistant","message":{"id":"z"}}', '', asst('a', 100, 'Write')]));
  assert.strictEqual(r.first_edit_turn, 1);
  assert.strictEqual(r.tokens_before_edit, 0);
  assert.strictEqual(r.tokens_total, 115);
});
test('duplicate message.id counts once; tool_use on a later line of the same message', async () => {
  const r = await step0File(write([asst('a', 100), asst('b', 100), asst('b', 100, 'MultiEdit')]));
  assert.strictEqual(r.tokens_total, 230);
  assert.strictEqual(r.first_edit_turn, 2);
  assert.strictEqual(r.tokens_before_edit, 115);
});
test('step0 skips subagents transcripts', async () => {
  const d = tmp(); const p = path.join(d, 'proj');
  fs.mkdirSync(path.join(p, 'sess', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(p, 'main.jsonl'), asst('a', 1, 'Edit'));
  fs.writeFileSync(path.join(p, 'sess', 'subagents', 'sub.jsonl'), asst('b', 1, 'Edit'));
  const r = await step0(d, new Date(0));
  assert.deepStrictEqual(r.map(x => x.session), ['main']);
});
test('CLI: worker --step0 2d --json prints a JSON array', () => {
  const d = tmp(); fs.mkdirSync(path.join(d, 'projects', 'p'), { recursive: true });
  fs.writeFileSync(path.join(d, 'projects', 'p', 'x.jsonl'), [asst('a', 100, 'Read'), asst('b', 100, 'Edit')].join('\n'));
  const env = Object.assign({}, process.env, { CC_ROUTER_ENTRY: 'worker', CC_PROJECTS_DIR: path.join(d, 'projects'), CC_WORKER_MODE_FILE: path.join(d, 'wm'), CC_ROUTER_CONFIG: path.join(d, 'c.json'), CC_ROUTER_LOG: path.join(d, 'l.log'), CLAUDE_CONFIG_DIR: path.join(d, 'cfg') });
  const bin = path.join(__dirname, '..', '..', 'bin', 'cc-router.js');
  const j = spawnSync(process.execPath, [bin, '--step0', '2d', '--json'], { env, encoding: 'utf8' });
  assert.strictEqual(j.status, 0, j.stderr);
  const a = JSON.parse(j.stdout);
  assert.strictEqual(a.length, 1); assert.strictEqual(a[0].first_edit_turn, 2);
  const t = spawnSync(process.execPath, [bin, '--step0', '2d'], { env, encoding: 'utf8' });
  assert.match(t.stdout, /median before-edit share: 50% over 1 sessions/);
});
