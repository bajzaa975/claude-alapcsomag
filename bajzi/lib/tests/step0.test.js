'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'step0-'));
const asst = (id, out, tool) => JSON.stringify({ type: 'assistant', message: { id, usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 999, output_tokens: out },
  content: tool ? [{ type: 'tool_use', name: tool }] : [{ type: 'text', text: 'x' }] } });
const write = (lines) => { const d = tmp(); const f = path.join(d, 's1.jsonl'); fs.writeFileSync(f, lines.join('\n')); return f; };

const bin = path.join(__dirname, '..', '..', 'bin', 'cc-router.js');
const envFor = d => Object.assign({}, process.env, { CC_ROUTER_ENTRY: 'worker', CC_PROJECTS_DIR: path.join(d, 'projects'), CC_WORKER_MODE_FILE: path.join(d, 'wm'), CC_ROUTER_CONFIG: path.join(d, 'c.json'), CC_ROUTER_LOG: path.join(d, 'l.log'), CLAUDE_CONFIG_DIR: path.join(d, 'cfg') });
const run = (d, ...a) => spawnSync(process.execPath, [bin, '--step0', ...a], { env: envFor(d), encoding: 'utf8' });
const proj = (d, name, lines) => { fs.mkdirSync(path.join(d, 'projects', 'p'), { recursive: true }); fs.writeFileSync(path.join(d, 'projects', 'p', name + '.jsonl'), lines.join('\n')); };
const rowsOf = (d, name) => JSON.parse(run(d, '2d', '--json').stdout).find(r => r.session === name);

test('edit at turn 3 -> sum of turns 1-2 (cache reads excluded)', () => {
  const d = tmp(); proj(d, 's1', [asst('a', 100, 'Read'), asst('b', 200, 'Grep'), asst('c', 300, 'Edit')]);
  const r = rowsOf(d, 's1');
  assert.deepStrictEqual([r.first_edit_turn, r.tokens_before_edit, r.tokens_total], [3, 330, 645]);
});
test('no edit -> null, before == total', () => {
  const d = tmp(); proj(d, 's1', [asst('a', 100, 'Read'), asst('b', 50)]);
  const r = rowsOf(d, 's1');
  assert.deepStrictEqual([r.first_edit_turn, r.tokens_before_edit, r.tokens_total], [null, 180, 180]);
});
test('garbage and usage-less lines are skipped', () => {
  const d = tmp(); proj(d, 's1', ['not json', '{"type":"assistant","message":{"id":"z"}}', '', asst('a', 100, 'Write')]);
  const r = rowsOf(d, 's1');
  assert.deepStrictEqual([r.first_edit_turn, r.tokens_before_edit, r.tokens_total], [1, 0, 115]);
});
test('duplicate message.id counts once; tool_use on a later line of the same message', () => {
  const d = tmp(); proj(d, 's1', [asst('a', 100), asst('b', 100), asst('b', 100, 'MultiEdit')]);
  const r = rowsOf(d, 's1');
  assert.deepStrictEqual([r.tokens_total, r.first_edit_turn, r.tokens_before_edit], [230, 2, 115]);
});
test('step0 skips subagents transcripts', () => {
  const d = tmp(); const p = path.join(d, 'projects', 'proj');
  fs.mkdirSync(path.join(p, 'sess', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(p, 'main.jsonl'), asst('a', 1, 'Edit'));
  fs.writeFileSync(path.join(p, 'sess', 'subagents', 'sub.jsonl'), asst('b', 1, 'Edit'));
  assert.deepStrictEqual(JSON.parse(run(d, '2d', '--json').stdout).map(x => x.session), ['main']);
});
test('zero-token sessions are left out of the median', () => {
  const d = tmp(); proj(d, 'a', [asst('a', 100, 'Read'), asst('b', 100, 'Edit')]); proj(d, 'z', [JSON.stringify({ type: 'user' })]);
  assert.match(run(d, '2d').stdout, /median before-edit share: 50% over 1 sessions/);
});
test('installed single-file copy runs --step0', () => {
  const d = tmp(); proj(d, 'a', [asst('a', 100, 'Read'), asst('b', 100, 'Edit')]);
  const b = path.join(d, 'bin'); fs.mkdirSync(b); fs.copyFileSync(bin, path.join(b, 'cc-router.js'));
  const j = spawnSync(process.execPath, [path.join(b, 'cc-router.js'), '--step0', '2d', '--json'], { env: envFor(d), encoding: 'utf8' });
  assert.strictEqual(j.status, 0, j.stderr);
  assert.strictEqual(JSON.parse(j.stdout).length, 1);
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
