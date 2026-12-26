'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', '..', 'handoff-load.sh');
const dayStr = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

function fixture(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-'));
  if (t) t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.ORCH_PANE_ID;
  delete env.HANDOFF_NOW;
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/x'], { cwd: d, env }).status, 0);
  const dir = path.join(d, 'runtime', 'handoff');
  fs.mkdirSync(dir, { recursive: true });
  function load(pane, now) {
    const child = { ...env };
    if (pane !== undefined) child.ORCH_PANE_ID = pane;
    if (now !== undefined) child.HANDOFF_NOW = String(now);
    const r = spawnSync('bash', [HOOK], { input: JSON.stringify({ cwd: d }), encoding: 'utf8', env: child });
    assert.equal(r.status, 0, r.stderr);
    const o = JSON.parse(r.stdout);
    return { sys: o.systemMessage, ctx: o.hookSpecificOutput.additionalContext, raw: r.stdout };
  }
  return { d, dir, load };
}

function run(body, { ageDays } = {}) {
  const { d, dir, load } = fixture();
  const f = path.join(dir, 'feat-x.md');
  fs.writeFileSync(f, body);
  if (ageDays) { const t = new Date(Date.now() - ageDays * 86400000); fs.utimesSync(f, t, t); }
  try { return load(); } finally { fs.rmSync(d, { recursive: true, force: true }); }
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

const NOW = 1800000000;
const record = (pane, ts = NOW) => JSON.stringify({ session_id: 'session', pane_id: pane, ts });
function shared(t) {
  const { dir, load } = fixture(t);
  const owners = path.join(dir, '.owners');
  const md = (name) => path.join(dir, `${name}.md`);
  const side = (name) => path.join(owners, `${name}.md.json`);
  function write(name, mtime = NOW, body = `# HANDOFF — ${name}\n${name} content`) {
    fs.writeFileSync(md(name), body);
    fs.utimesSync(md(name), mtime, mtime);
  }
  function claim(name, data) {
    fs.mkdirSync(owners, { recursive: true });
    fs.writeFileSync(side(name), data);
  }
  write('feat-x');
  write('mine', NOW - 60);
  return { md, side, write, claim, read: (pane) => load(pane, NOW) };
}
function branch(r) {
  assert.match(r.sys, /HANDOFF loaded: .*feat-x\.md/);
  assert.match(r.ctx, /feat-x content/);
  assert.doesNotMatch(r.ctx, /another pane/);
}

test('redirect tells both readers what was skipped and where to keep writing; no warning for skipped branch', (t) => {
  const { claim, read } = shared(t);
  claim('feat-x', record('peer'));
  claim('mine', record('local', NOW - 86399) + '\n');
  const r = read('local');
  assert.match(r.ctx, /mine content/);
  assert.doesNotMatch(r.ctx, /feat-x content/);
  for (const text of [r.sys, r.ctx]) {
    assert.match(text, /skipped .*feat-x\.md.*another pane/i);
    assert.match(text, /keep writing .*mine\.md/i);
    assert.doesNotMatch(text, /newer handovers/);
  }
});

test('old, exactly one day old, future and missing own handoffs fall back to the branch', (t) => {
  const { claim, read } = shared(t);
  claim('feat-x', record('peer'));
  claim('missing', record('local'));
  for (const age of [20 * 86400, 86400, -1]) {
    claim('mine', record('local', NOW - age));
    branch(read('local'));
  }
});

test('no branch owner, empty owner or own branch beats newer topic notes; pane matching is literal', (t) => {
  const { claim, read } = shared(t);
  claim('mine', record('local'));
  branch(read('local'));
  for (const pane of ['', 'local']) {
    claim('feat-x', record(pane, NOW - 100));
    branch(read('local'));
  }
  claim('feat-x', record('peer'));
  branch(read('*'));
});

test('literal escaped pane ids match even for a dot-prefixed handoff', (t) => {
  const { claim, write, read } = shared(t);
  const pane = 'my*"\\pane\t';
  claim('feat-x', record('peer'));
  write('.private');
  claim('.private', record(pane));
  assert.match(read(pane).ctx, /\.private content/);
  claim('feat-x', record(pane));
  branch(read(pane));
});

test('newest own ts wins over mtime, including at age zero and without a final newline', (t) => {
  const { claim, write, read } = shared(t);
  claim('feat-x', record('peer', 1));
  claim('mine', record('local'));
  write('topic');
  claim('topic', record('local', NOW - 1));
  const r = read('local');
  assert.match(r.ctx, /mine content/);
  assert.match(r.sys, /newer handovers.*topic\.md/);
  assert.doesNotMatch(r.sys, /newer handovers.*feat-x\.md/);
});

test('a newer own note cannot displace an older handoff or become the write target', (t) => {
  const { claim, write, read } = shared(t);
  claim('feat-x', record('peer'));
  claim('mine', record('local', NOW - 60));
  write('decisions', NOW, '# Decisions\n# HANDOFF mentioned later\n');
  claim('decisions', record('local'));
  const r = read('local');
  assert.match(r.ctx, /mine content/);
  for (const text of [r.sys, r.ctx]) {
    assert.match(text, /keep writing .*mine\.md/i);
    assert.doesNotMatch(text, /keep writing .*decisions\.md/i);
  }
});

test('only an own note or empty file gives the same branch output as no pane', (t) => {
  const { claim, write, read } = shared(t);
  claim('feat-x', record('peer'));
  claim('mine', record('local'));
  for (const body of ['# Topic notes\n', '']) {
    write('mine', NOW, body);
    const r = read('local');
    branch(r);
    assert.equal(r.raw, read().raw);
  }
});

test('a handoff header without a terminating newline qualifies', (t) => {
  const { claim, write, read } = shared(t);
  claim('feat-x', record('peer'));
  write('mine', NOW, '# HANDOFF');
  claim('mine', record('local'));
  assert.match(read('local').ctx, /keep writing .*mine\.md/i);
});

test('empty and unset pane output is byte-identical with or without sidecars', (t) => {
  const { claim, read } = shared(t);
  const expected = read().raw;
  claim('feat-x', record('peer'));
  claim('mine', record('local'));
  assert.equal(read('').raw, expected);
  assert.equal(read().raw, expected);
});

test('malformed branch or candidate sidecar never redirects', (t) => {
  const { claim, read } = shared(t);
  for (const name of ['feat-x', 'mine']) {
    claim('feat-x', record('peer'));
    claim('mine', record('local'));
    const valid = record(name === 'mine' ? 'local' : 'peer');
    for (const bad of ['{broken}', valid.slice(0, -1), valid + '\njunk', valid.replace('"session"', 'oops'),
      valid.replace(NOW, '"soon"'), valid.replace(NOW, '1' + '0'.repeat(30) + NOW)]) {
      claim(name, bad);
      branch(read('local'));
    }
  }
});

test('unsafe names and symlinks do not qualify', (t) => {
  const { claim, md, side, write, read } = shared(t);
  claim('feat-x', record('peer'));
  for (const name of ['Upper', 'a space']) {
    write(name);
    claim(name, record('local'));
  }
  branch(read('local'));
  if (process.platform === 'win32') return; // file symlinks can require elevated privileges
  fs.symlinkSync(md('mine'), md('link'));
  claim('link', record('local'));
  fs.symlinkSync(side('link'), side('mine'));
  branch(read('local'));
});

test('redirect instructions survive the body cap', (t) => {
  const { claim, write, read } = shared(t);
  claim('feat-x', record('peer'));
  write('mine', NOW, '# HANDOFF\n' + 'body\n'.repeat(2000));
  claim('mine', record('local'));
  const { ctx } = read('local');
  assert.match(ctx, /truncated at 8000/);
  assert.match(ctx, /skipped .*feat-x\.md.*another pane/i);
  assert.match(ctx, /keep writing .*mine\.md/i);
});
