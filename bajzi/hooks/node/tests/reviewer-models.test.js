'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { tmpDir } = require('./helpers');
const { load, configPath, offListServed } = require('../lib/reviewer-models');

const LIB = path.join(__dirname, '..', 'lib', 'reviewer-models.js');

function home(content) {
  const h = tmpDir('bajzi-rm-');
  if (content !== undefined) {
    fs.mkdirSync(path.dirname(configPath(h)), { recursive: true });
    fs.writeFileSync(configPath(h), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return h;
}

test('a mixed list loads as deduplicated family aliases in first-seen order', () => {
  const r = load(home({ reviewer_models: [
    'claude-opus-5-5', 'fable', 'opus', 'claude-3-5-sonnet-20241022', 'claude-fable-5-1', 'haiku', 'claude-opus-5-6',
  ] }));
  assert.deepStrictEqual(r, { ok: true, ids: ['opus', 'fable', 'sonnet', 'haiku'] });
});

test('saved ids with [1m] resolve to plain aliases in both name forms', () => {
  const r = load(home({ reviewer_models: ['claude-opus-5-5[1m]', 'claude-3-5-sonnet-20241022[1m]', 'opus'] }));
  assert.deepStrictEqual(r, { ok: true, ids: ['opus', 'sonnet'] });
});

test('a UTF-8 BOM is tolerated', () => {
  assert.strictEqual(load(home('﻿{"reviewer_models":["claude-opus-5-5"]}')).ok, true);
});

test('a GLM id anywhere voids the WHOLE list (not filtered)', () => {
  const r = load(home({ reviewer_models: ['claude-opus-5-5', 'glm-5.3'] }));
  assert.strictEqual(r.ok, false);
  assert.match(r.why, /glm-5\.3/);
});

for (const [name, content, re] of [
  ['missing file', undefined, /missing/],
  ['malformed JSON', '{"reviewer_models": ["claude-opus-5-5"', /not valid JSON/],
  ['missing key', { other: 1 }, /missing or empty/],
  ['empty list', { reviewer_models: [] }, /missing or empty/],
  ['not a list', { reviewer_models: 'claude-opus-5-5' }, /missing or empty/],
  ['top level is an array', ['claude-opus-5-5'], /missing or empty/],
  ['non-string entry', { reviewer_models: ['claude-opus-5-5', 5] }, /not a claude- model id/],
  ['null entry', { reviewer_models: [null] }, /not a claude- model id/],
  ['unknown family', { reviewer_models: ['opus', 'claude-foo-1'] }, /claude-foo-1/],
  ['suffixed alias', { reviewer_models: ['opus[1m]'] }, /opus\[1m\]/],
  ['unsupported alias', { reviewer_models: ['opusplan'] }, /opusplan/],
  ['foreign id', { reviewer_models: ['glm-opus'] }, /glm-opus/],
  ['bare prefix', { reviewer_models: ['claude-'] }, /not a claude- model id/],
  ['trailing newline', { reviewer_models: ['claude-opus-5\n'] }, /not a claude- model id/],
  ['argument-injection shape', { reviewer_models: ['claude-opus-5 --dangerously-skip-permissions'] }, /not a claude- model id/],
]) {
  test(`invalid: ${name}`, () => {
    const r = load(home(content));
    assert.strictEqual(r.ok, false);
    assert.match(r.why, re);
  });
}

test('CLI: prints the list comma-joined, exit 0; invalid prints why, exit 1; BAJZI_HOME redirects', () => {
  const ok = spawnSync(process.execPath, [LIB], { env: { BAJZI_HOME: home({ reviewer_models: ['claude-opus-5-5', 'claude-sonnet-5-5'] }) }, encoding: 'utf8' });
  assert.strictEqual(ok.status, 0);
  assert.strictEqual(ok.stdout, 'opus, sonnet\n');
  const bad = spawnSync(process.execPath, [LIB], { env: { BAJZI_HOME: home({ reviewer_models: ['glm-5.3'] }) }, encoding: 'utf8' });
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stdout, /glm-5\.3/);
  const first = spawnSync(process.execPath, [LIB, '--first'], { env: { BAJZI_HOME: home({ reviewer_models: ['claude-opus-5-5', 'claude-sonnet-5-5'] }) }, encoding: 'utf8' });
  assert.strictEqual(first.stdout, 'opus\n');
});

// Invariant 3: the live reviewer instructions name the reviewer allow-list, never a version-named
// model -- else a reviewer swap in config.json contradicts the text the session obeys.
test('live rules/prompt files name no version-named model (reviewer prose goes through the allow-list)', () => {
  const root = path.join(__dirname, '..', '..', '..');
  const files = [
    'skills/night-run/templates/BRIEF.md.tmpl', 'skills/night-run/templates/config.env.tmpl',
    'skills/night-run/run.sh', 'skills/night-run/SKILL.md', 'skills/mode/SKILL.md',
    'skills/mode/DAY-RUN-RULES.md', 'skills/mode/SAVER-L1.md', 'skills/mode/SAVER-RULES.md',
    'skills/mode/SAVER-L3.md', 'skills/mode/GLM-SESSION.md', 'skills/mode/GPT-SESSION.md', 'skills/mode/GLM-WORKER.md', 'skills/mode/templates/dispatch-review.md',
  ];
  const re = /\b(?:opus|fable|sonnet|haiku)[ -]?\d|claude-(?:opus|fable|sonnet|haiku)/gi;
  const hits = [];
  for (const f of files) {
    fs.readFileSync(path.join(root, f), 'utf8').split('\n').forEach((l, i) => {
      for (const m of l.matchAll(re)) hits.push(`${f}:${i + 1} ${m[0]}`);
    });
  }
  assert.deepStrictEqual(hits, []);
});

// F5: the review dispatch template's model line names the reviewer dispatch.md resolves (the
// external Kimi reviewer, else the Agent reviewer on sonnet), never allow-list entry [0] (the
// main-session launch default, which no reviewer takes).
test('dispatch-review.md names the dispatch.md reviewer, never allow-list [0]', () => {
  const f = path.join(__dirname, '..', '..', '..', 'skills', 'mode', 'templates', 'dispatch-review.md');
  const first = fs.readFileSync(f, 'utf8').split(/\r?\n/)[0];
  assert.match(first, /^model: REVIEWER \(/);
  assert.match(first, /per dispatch\.md `## External reviewer`: the external Kimi reviewer, every tier at L2-L3; at L1 Opus; else at L0\/L2 the Agent reviewer bajzi:reviewer on sonnet, effort high/);
  assert.match(first, /bajzi:reviewer on sonnet, effort high/);
  assert.doesNotMatch(first, /allow-list/);
  assert.doesNotMatch(first.replace('at L1 Opus', ''), /\b(?:opus|fable|haiku)\b/i);
});

test('offListServed matches families, not versions, substrings or sanitised lookalikes', () => {
  const h = home({ reviewer_models: ['claude-opus-5-5', 'sonnet'] });
  const off = resolvedModel => offListServed({ tool_response: { resolvedModel } }, h);
  assert.deepStrictEqual(off('claude-opus-5-6'), []);
  assert.deepStrictEqual(off('claude-3-5-sonnet-20241022'), []);
  assert.deepStrictEqual(off('glm-opus'), ['glm-opus']);
  assert.deepStrictEqual(off('claude-other-opus-5'), ['claude-other-opus-5']);
  assert.deepStrictEqual(off('!claude-opus-5'), ['claude-opus-5']);
});

test('offListServed: sub-agent transcript models, <synthetic> skipped, resolvedModel fallback, bad shapes', () => {
  const h = home({ reviewer_models: ['claude-opus-5-5'] });
  const tx = tmpDir('bajzi-tx-');
  fs.mkdirSync(path.join(tx, 's', 'subagents'), { recursive: true });
  const lines = [{ type: 'user', message: { model: 'glm-x' } }, { type: 'assistant', message: { model: 'claude-opus-5-5' } },
    { type: 'assistant', message: { model: '<synthetic>' } }, { type: 'assistant', message: { model: 'GLM-5.3' } }];
  fs.writeFileSync(path.join(tx, 's', 'subagents', 'agent-a1.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\nnot json\n');
  const pay = (agentId, resolvedModel) => ({ transcript_path: path.join(tx, 's.jsonl'), tool_response: { agentId, resolvedModel } });
  assert.deepStrictEqual(offListServed(pay('a1', 'claude-opus-5-5'), h), ['glm-5.3']);
  assert.deepStrictEqual(offListServed(pay('none', 'claude-sonnet-5'), h), ['claude-sonnet-5']);
  assert.deepStrictEqual(offListServed(pay('../s/subagents/agent-a1', 'claude-opus-5-5'), h), []);
  assert.deepStrictEqual(offListServed({ tool_response: null }, h), []);
  assert.deepStrictEqual(offListServed(null, h), []);
  assert.deepStrictEqual(offListServed(pay('a1', ''), home({ reviewer_models: ['glm-5.3'] })), ['claude-opus-5-5', 'glm-5.3']);
});

// mode.sh 12t2 on Windows: Git Bash converts POSIX paths in argv/env for a native node, never inside the
// JSON payload on stdin, so transcript_path arrived as /tmp/... and node read <drive>:\tmp\... (ENOENT); the
// resolvedModel fallback (on the list) then hid the off-list served model.
const cyg = process.platform === 'win32' && spawnSync('cygpath', ['-u', os.tmpdir()], { encoding: 'utf8' }).status === 0;
test('offListServed: a Git Bash (MSYS) transcript_path on Windows is read; no cygpath -> resolvedModel', { skip: !cyg && 'win32 + cygpath only' }, () => {
  const h = home({ reviewer_models: ['claude-opus-5-5'] });
  const tx = tmpDir('bajzi-tx-');
  fs.mkdirSync(path.join(tx, 's', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(tx, 's', 'subagents', 'agent-a2.jsonl'), JSON.stringify({ type: 'assistant', message: { model: 'glm-5.3' } }) + '\n');
  const msys = spawnSync('cygpath', ['-u', path.join(tx, 's.jsonl')], { encoding: 'utf8' }).stdout.trim();
  assert.match(msys, /^\//);
  const pay = { transcript_path: msys, tool_response: { agentId: 'a2', resolvedModel: 'claude-opus-5-5' } };
  assert.deepStrictEqual(offListServed(pay, h), ['glm-5.3']);
  const saved = process.env.PATH;
  process.env.PATH = '';
  try { assert.deepStrictEqual(offListServed(pay, h), []); } finally { process.env.PATH = saved; }
});
