'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'findings-cli.js');
// Fake secrets are assembled at runtime (public repo).
const GHP = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('');
const PAT = ['github', '_pat_', 'A1b2C3d4E5f6G7h8I9j0K1'].join('');
const SK = ['s', 'k-', 'proj1234567890abcdefghij'].join('');
const AWS = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
const PEM = ['-----BEG', 'IN RSA PRIV', 'ATE KEY-----'].join('');
const PW = ['pass', 'word = "', 'hunter2', 'hunter2"'].join('');

function repo(slices) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-td-'));
  fs.mkdirSync(path.join(d, 'runtime', 'slices'), { recursive: true });
  for (const [id, body] of Object.entries(slices)) fs.writeFileSync(path.join(d, 'runtime', 'slices', `${id}.md`), `# Slice · ${id}\n${body}\n`);
  return d;
}
const slice = (files, extra = '', acc = 'it works') => `tier: 2\nfiles: ${files}\ntest: node --test a.test.js\nacceptance: ${acc}\n${extra}`;
const FULL = 'branch: feat/x\ninterfaces: api: node --test b.js @ feat/y\nmerge_after: p-t1\nreview: tier 2\ndue: 2026-12-31\n';
const run = (d, id, env = {}) => spawnSync('node', [CLI, 'task-draft', id], { cwd: d, encoding: 'utf8', env: { ...process.env, ...env } });
const draft = (d, id) => path.join(d, 'runtime', 'task-drafts', `${id}.md`);

test('full render', () => {
  const d = repo({ 'p-t1': slice('a.js, b.js', FULL), 'p-t2': slice('c.js') });
  const r = run(d, 'p-t1');
  assert.strictEqual(r.status, 0, r.stderr);
  const t = fs.readFileSync(draft(d, 'p-t1'), 'utf8');
  for (const x of ['Task id: p-t1', 'Branch: feat/x', '- a.js', '- b.js', '- api: node --test b.js @ feat/y', 'Acceptance: it works', 'Test: node --test a.test.js', 'Merge after: p-t1', 'Risk tier: 2', 'Review level: tier 2', 'Due date: 2026-12-31']) assert.ok(t.includes(x), x);
  assert.ok(!t.includes('TODO (owner)\n') || !/^\w.*: TODO/m.test(t));
  assert.ok(!r.stdout.includes('TODO (owner):'));
});

test('a slice without files: refused, exit 2 naming the files, no sendable draft; an earlier draft becomes the stub', () => {
  const d = repo({ 'p-t1': 'branch: feat/x\ntier: 2\ntest: t\nacceptance: a' });
  const r = run(d, 'p-t1');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /files/);
  assert.ok(!fs.existsSync(draft(d, 'p-t1')));
  fs.mkdirSync(path.dirname(draft(d, 'p-t1')), { recursive: true });
  fs.writeFileSync(draft(d, 'p-t1'), 'Task id: p-t1 old');
  assert.strictEqual(run(d, 'p-t1').status, 2);
  assert.ok(fs.readFileSync(draft(d, 'p-t1'), 'utf8').startsWith('REFUSED, do not send'));
});

test('a slice without tier, acceptance and test (files given): each TODO (owner), listed, no "undefined"', () => {
  const d = repo({ 'p-t1': 'branch: feat/x\nfiles: a.js' });
  const r = run(d, 'p-t1');
  assert.strictEqual(r.status, 0, r.stderr);
  const t = fs.readFileSync(draft(d, 'p-t1'), 'utf8');
  assert.ok(!t.includes('undefined'));
  for (const k of ['tier', 'acceptance', 'test']) assert.ok(r.stdout.includes(`TODO (owner): ${k}`), k);
});

test('missing fields become TODO (owner) and are listed', () => {
  const d = repo({ 'p-t1': slice('a.js') });
  const r = run(d, 'p-t1');
  assert.strictEqual(r.status, 0, r.stderr);
  const t = fs.readFileSync(draft(d, 'p-t1'), 'utf8');
  assert.ok(t.includes('Branch: TODO (owner)'));
  for (const f of ['branch', 'interfaces', 'merge_after', 'review', 'due']) assert.ok(r.stdout.includes(`TODO (owner): ${f}`), f);
});

test('overlap refused, names slice and files, writes nothing; stub replaces a stale draft', () => {
  const d = repo({ 'p-t1': slice('src/a.js, src/b.js'), 'p-t2': slice('src/b.js'), 'q-t1': slice('src/a.js') });
  let r = run(d, 'p-t1');
  assert.strictEqual(r.status, 2);
  assert.ok(r.stderr.includes('p-t2') && r.stderr.includes('src/b.js') && !r.stderr.includes('q-t1'));
  assert.ok(!fs.existsSync(draft(d, 'p-t1')));
  fs.mkdirSync(path.dirname(draft(d, 'p-t1')), { recursive: true });
  fs.writeFileSync(draft(d, 'p-t1'), 'Task id: p-t1 old');
  run(d, 'p-t1');
  assert.ok(fs.readFileSync(draft(d, 'p-t1'), 'utf8').startsWith('REFUSED, do not send'));
});

test('glob or directory entry covering another slice file is overlap', () => {
  for (const e of ['src/api/**', 'src/api/', 'src/api']) {
    const d = repo({ 'p-t1': slice(e), 'p-t2': slice('src/api/x.js') });
    assert.strictEqual(run(d, 'p-t1').status, 2, e);
    assert.strictEqual(run(d, 'p-t2').status, 2, e);
  }
  const d = repo({ 'p-t1': slice('src/api2/**'), 'p-t2': slice('src/api/x.js') });
  assert.strictEqual(run(d, 'p-t1').status, 0);
});

for (const [kind, secret] of [['aws-key-id', AWS], ['private-key-block', PEM], ['hardcoded-password', PW], ['github-token', GHP], ['github-token', PAT], ['api-key-sk', SK]]) {
  test(`secret refusal: ${kind}`, () => {
    const d = repo({ 'p-t1': slice('a.js', '', `use ${secret}`) });
    const r = run(d, 'p-t1');
    assert.strictEqual(r.status, 2);
    assert.ok(r.stderr.includes(kind));
    assert.ok(!r.stderr.includes(secret) && !r.stdout.includes(secret));
    assert.ok(!fs.existsSync(draft(d, 'p-t1')));
  });
}

test('slug with task-draft- does not trip the sk- rule', () => {
  const d = repo({ 'p-t1': slice('a.js', 'branch: feat/task-draft-abcdefghijklmnopqrstuvwx\n') });
  assert.strictEqual(run(d, 'p-t1').status, 0);
});

test('never calls gh', () => {
  const d = repo({ 'p-t1': slice('a.js', FULL) });
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-bin-'));
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ntouch "${bin}/called"\nexit 1\n`, { mode: 0o755 });
  const r = run(d, 'p-t1', { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(bin, 'called')));
});
