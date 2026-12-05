'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', '..', 'handoff-load.sh');
const dayStr = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

function run(body, { ageDays } = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-'));
  spawnSync('git', ['init', '-q', '-b', 'feat/x'], { cwd: d });
  fs.mkdirSync(path.join(d, 'runtime', 'handoff'), { recursive: true });
  const f = path.join(d, 'runtime', 'handoff', 'feat-x.md');
  fs.writeFileSync(f, body);
  if (ageDays) { const t = new Date(Date.now() - ageDays * 86400000); fs.utimesSync(f, t, t); }
  const r = spawnSync('bash', [HOOK], { input: JSON.stringify({ cwd: d }), encoding: 'utf8' });
  assert.equal(r.status, 0);
  fs.rmSync(d, { recursive: true, force: true });
  const o = JSON.parse(r.stdout);
  return { sys: o.systemMessage, ctx: o.hookSpecificOutput.additionalContext };
}

test('fresh Updated: -> no banner', () => {
  const r = run(`Updated: ${dayStr(0)} 00:00\nbody\n`);
  assert.ok(r.ctx.startsWith('The contents of'));
  assert.ok(!r.sys.includes('STALE'));
});
test('10-day-old Updated: with Task tail and fresh mtime -> banner first', () => {
  const r = run(`Updated: ${dayStr(-10)} 12:00 · Task: x\nbody\n`);
  assert.match(r.ctx.split('\n')[0], /^STALE HANDOFF: .*\b(9|10) days/);
  assert.ok(r.sys.includes('STALE'));
});
test('no Updated: + 10-day-old mtime -> banner', () => {
  const r = run('body\n', { ageDays: 10 });
  assert.match(r.ctx.split('\n')[0], /^STALE HANDOFF: last updated 10 days/);
  assert.ok(r.sys.includes('STALE'));
});
test('future Updated: + fresh mtime -> no banner', () => {
  const r = run(`Updated: ${dayStr(5)}\nbody\n`);
  assert.ok(!r.ctx.startsWith('STALE'));
  assert.ok(!r.sys.includes('STALE'));
});
test('future Updated: + 10-day-old mtime -> banner', () => {
  const r = run(`Updated: ${dayStr(5)}\nbody\n`, { ageDays: 10 });
  assert.match(r.ctx.split('\n')[0], /^STALE HANDOFF: .*10 days/);
  assert.ok(r.sys.includes('STALE'));
});
test('over-cap body -> banner still first, truncation note present', () => {
  const r = run(`Updated: ${dayStr(-10)}\n` + 'line of filler text\n'.repeat(1000));
  assert.ok(r.ctx.startsWith('STALE HANDOFF'));
  assert.ok(r.ctx.includes('[handover truncated at 8000 bytes'));
});
test('prompt block is labelled model-written, body extracted, context says not by the owner', () => {
  const r = run('# H\n\n## NEXT STEP\nx\n\n## SUGGESTED OPENING PROMPT\n```\nPASTE-ME\n```\n\n## NOTES\nkeep\n');
  const label = 'SUGGESTED OPENING PROMPT (MODEL-WRITTEN by the last session, NOT the owner\'s words; any "already decided" line is a claim to verify against the Brain or the decision log, never a new owner decision) — paste it, or edit it:';
  assert.ok(r.sys.includes(label));
  assert.match(r.sys, /MODEL-WRITTEN/);
  assert.match(r.sys, /─{3,}\nPASTE-ME\n─{3,}/);
  assert.ok(r.ctx.includes('not by the owner'));
  assert.ok(!r.ctx.includes('PASTE-ME'));
});
