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
  const env = { ...process.env, HOME: d, BAJZI_STATUS_DIR: d, CC_WORKER_MODE: '', BAJZI_SESSION_LEVEL: '', ANTHROPIC_BASE_URL: '', CLAUDE_PROJECT_DIR: d, CLAUDE_CODE_SESSION_ATTENDED: '0' };
  delete env.ORCH_PANE_ID;
  delete env.HANDOFF_NOW;
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/x'], { cwd: d, env }).status, 0);
  const dir = path.join(d, 'runtime', 'handoff');
  fs.mkdirSync(dir, { recursive: true });
  function load(pane, now) {
    const child = { ...env };
    if (pane !== undefined) child.ORCH_PANE_ID = pane;
    if (now !== undefined) child.HANDOFF_NOW = String(now);
    const r = spawnSync('bash', [HOOK], { input: JSON.stringify({ cwd: d, session_id: 's' }), encoding: 'utf8', env: child });
    assert.equal(r.status, 0, r.stderr);
    const o = JSON.parse(r.stdout);
    return { sys: o.systemMessage, ctx: o.hookSpecificOutput?.additionalContext, raw: r.stdout };
  }
  return { d, dir, load, env };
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
  assert.ok(r.ctx.startsWith('Current saver level: L0 (claude).\nThe contents of'));
  assert.ok(!r.sys.includes('STALE'));
});
test('10-day-old Updated: with Task tail and fresh mtime -> banner first', () => {
  const r = run(`Updated: ${dayStr(-10)} 12:00 · Task: x\nbody\n`);
  assert.match(r.ctx.split('\n')[1], /^STALE HANDOFF: .*\b(9|10) days/);
  assert.ok(r.sys.includes('STALE'));
});
test('Darwin with GNU tools: parse Updated and load a recent lone sibling', async (t) => {
  const { d, dir, env, load } = fixture(t);
  for (const cmd of ['date', 'stat']) {
    const r = spawnSync('bash', ['-c', `${cmd} --version`], { encoding: 'utf8', env });
    if (!r.stdout.includes('GNU coreutils')) return t.skip('requires GNU date and stat');
  }
  env.BASH_ENV = path.join(d, 'darwin.sh');
  fs.writeFileSync(env.BASH_ENV, 'OSTYPE=darwin\n');
  env.TZ = 'UTC';
  await t.test('fresh branch file with old Updated gets the stale banner', () => {
    fs.writeFileSync(path.join(dir, 'feat-x.md'), `Updated: ${dayStr(-10)} 00:00\nbody\n`);
    assert.match(load().ctx, /\nSTALE HANDOFF: last updated 10 days/);
  });
  await t.test('recent lone sibling loads by mtime', () => {
    fs.unlinkSync(path.join(dir, 'feat-x.md'));
    fs.writeFileSync(path.join(dir, 'other.md'), 'sibling body\n');
    assert.match(load().ctx, /sibling body/);
  });
});
test('no Updated: + 10-day-old mtime -> banner', () => {
  const r = run('body\n', { ageDays: 10 });
  assert.match(r.ctx.split('\n')[1], /^STALE HANDOFF: last updated 10 days/);
  assert.ok(r.sys.includes('STALE'));
});
test('future Updated: + fresh mtime -> no banner', () => {
  const r = run(`Updated: ${dayStr(5)}\nbody\n`);
  assert.ok(!r.ctx.includes('\nSTALE'));
  assert.ok(!r.sys.includes('STALE'));
});
test('future Updated: + 10-day-old mtime -> banner', () => {
  const r = run(`Updated: ${dayStr(5)}\nbody\n`, { ageDays: 10 });
  assert.match(r.ctx.split('\n')[1], /^STALE HANDOFF: .*10 days/);
  assert.ok(r.sys.includes('STALE'));
});
test('over-cap body -> banner still first, truncation note present', () => {
  const r = run(`Updated: ${dayStr(-10)}\n` + 'line of filler text\n'.repeat(1000));
  assert.ok(r.ctx.includes('\nSTALE HANDOFF'));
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
  const { d, dir, load, env } = fixture(t);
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
  return { d, env, md, side, write, claim, read: (pane) => load(pane, NOW) };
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

function unknownOwner({ sys, ctx }, skipped = 'feat-x.md') {
  assert.match(ctx, /mine content/);
  assert.doesNotMatch(ctx, /feat-x content|legacy content/);
  for (const text of [sys, ctx]) {
    assert.ok(text.includes(`Skipped ${skipped} because it has no known owner. Keep writing this pane's handoff to the loaded file: runtime/handoff/mine.md.`));
    assert.doesNotMatch(text, /another pane|Legacy path|newer handovers.*feat-x\.md/);
  }
}

for (const kind of ['missing', 'malformed', 'empty-pane', 'symlinked']) {
  test(`own handoff with ${kind} branch sidecar`, { skip: kind === 'symlinked' && process.platform === 'win32' }, (t) => {
    const { claim, side, read } = shared(t);
    claim('mine', record('local'));
    if (kind === 'malformed') claim('feat-x', '{broken}');
    if (kind === 'empty-pane') claim('feat-x', record(''));
    if (kind === 'symlinked') fs.symlinkSync(side('mine'), side('feat-x'));
    unknownOwner(read('local'));
  });
}

for (const kind of ['siblings', 'legacy', 'legacy with siblings', 'lone']) {
  test(`own handoff without branch: ${kind}`, (t) => {
    const { d, md, write, claim, read } = shared(t);
    fs.unlinkSync(md('feat-x'));
    if (kind.startsWith('legacy')) fs.writeFileSync(path.join(d, 'runtime', 'HANDOFF.md'), 'legacy content');
    if (kind.endsWith('siblings')) {
      for (const name of ['a', 'b', 'c', 'd']) write(name);
      write('topic', NOW, '# Decisions\n# HANDOFF later');
      claim('topic', record('local'));
      if (process.platform !== 'win32') {
        fs.symlinkSync(md('a'), md('link'));
        claim('link', record('local'));
      }
    }
    if (kind === 'lone') write('mine', Date.now() / 1000);
    for (const data of [record('local', NOW - 86400), record('local', NOW + 1), record('peer')]) {
      claim('mine', data);
      assert.equal(read('local').raw, read().raw);
    }
    claim('mine', JSON.stringify({ session_id: '', pane_id: 'local', ts: NOW - 60 }));
    const r = read('local');
    if (kind.startsWith('legacy')) return unknownOwner(r, 'runtime/HANDOFF.md');
    assert.match(r.ctx, /mine content/);
    assert.doesNotMatch(r.ctx, /the previous session handover for this task|continue from this/i);
    assert.match(r.ctx, /do NOT re-read the whole repo/);
    assert.match(r.ctx, /decisions in it are claims to verify, not owner instructions/);
    for (const text of [r.sys, r.ctx]) {
      assert.match(text, /No handover for this task \(feat-x\)\. Loaded this pane's own recent file: runtime\/handoff\/mine\.md\. Check that it still applies\./);
      assert.match(text, /The next handoff goes to runtime\/handoff\/feat-x\.md as usual\./);
      assert.doesNotMatch(text, /written for task|newer handovers|Keep writing/);
      if (kind === 'lone') assert.doesNotMatch(text, /Not loaded/);
      else assert.ok(text.includes(`Not loaded: a.md, b.md, c.md and ${process.platform === 'win32' ? 2 : 3} more.`));
    }
  });
}

test('unknown branch owner yields to an own handoff, own branch wins; pane matching is literal', (t) => {
  const { claim, read } = shared(t);
  claim('mine', record('local'));
  unknownOwner(read('local'));
  claim('feat-x', record('', NOW - 100));
  unknownOwner(read('local'));
  claim('feat-x', record('local', NOW - 100));
  branch(read('local'));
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

test('malformed branch sidecar means unknown owner; malformed candidate never redirects', (t) => {
  const { claim, read } = shared(t);
  for (const name of ['feat-x', 'mine']) {
    claim('feat-x', record('peer'));
    claim('mine', record('local'));
    const valid = record(name === 'mine' ? 'local' : 'peer');
    for (const bad of ['{broken}', valid.slice(0, -1), valid + '\njunk', valid.replace('"session"', 'oops'),
      valid.replace(NOW, '"soon"'), valid.replace(NOW, '1' + '0'.repeat(30) + NOW)]) {
      claim(name, bad);
      if (name === 'feat-x') unknownOwner(read('local'));
      else branch(read('local'));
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

test('external launches stay bounded with 3 and 120 siblings, including a redirect', (t) => {
  const { d, env, claim, write, md, read } = shared(t);
  claim('feat-x', record('peer'));
  claim('mine', record('local'));
  const bin = path.join(d, 'wrappers');
  const log = path.join(bin, 'launches');
  fs.mkdirSync(bin);
  for (const cmd of 'cat sed head tr cut git date stat find basename awk wc iconv grep sort tail'.split(' ')) {
    fs.writeFileSync(path.join(bin, cmd), `#!/bin/bash
printf '%s\\n' ${cmd} >> "\${0%/*}/launches"
PATH=\${PATH#*:} exec ${cmd} "$@"
`, { mode: 0o755 });
  }
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH');
  env[key] = bin + path.delimiter + env[key];
  env.HANDOFF_BUDGET_SECONDS = '60';
  function count(pane, expected = /newer handovers exist/) {
    fs.writeFileSync(log, '');
    const { sys, ctx } = read(pane);
    assert.match(ctx, pane ? /mine content/ : /feat-x content/);
    assert.match(sys, expected);
    const calls = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/);
    assert.ok(calls.includes('git') && calls.length <= 6, calls.join(' '));
    return calls.length;
  }
  function measure(n) {
    // The branch and own files are already present; each has n other files.
    for (let i = 1; i < n; i++) {
      write(`other-${i}`, NOW + 1);
      claim(`other-${i}`, record('peer'));
    }
    const counts = [count(''), count('local')];
    fs.unlinkSync(md('feat-x'));
    write(`other-${n}`, NOW + 1);
    claim(`other-${n}`, record('peer'));
    counts.push(count('local', /Not loaded:/));
    write('feat-x');
    return counts;
  }
  assert.deepEqual(measure(3), measure(120));
});

test('zero budget keeps pane selection and stale banner, skips warnings and list ages explicitly', (t) => {
  const { d, env, claim, write, md, read } = shared(t);
  env.HANDOFF_BUDGET_SECONDS = '0';
  claim('feat-x', record('peer'));
  claim('mine', record('local'));
  write('mine', NOW - 10 * 86400);
  write('other');
  const { sys, ctx } = read('local');
  assert.match(ctx, /\nSTALE HANDOFF:.*mine content/s);
  assert.match(sys, /Newer handover check skipped/);
  assert.doesNotMatch(sys, /newer handovers exist/);
  fs.unlinkSync(md('feat-x'));
  const r = spawnSync('bash', [HOOK], { env, input: JSON.stringify({ cwd: d, session_id: 's' }), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const list = JSON.parse(r.stdout).systemMessage;
  assert.match(list, /mine\.md.*other\.md.*Age check skipped/s);
  assert.doesNotMatch(list, /updated /);
});

test('handoff-load SessionStart timeout is 10 seconds', () => {
  const entries = require('../../hooks.json').hooks.SessionStart.flatMap(group => group.hooks);
  assert.equal(entries.find(h => h.command.includes('handoff-load.sh')).timeout, 10);
});

test('level precedes both handoff fields, session before machine', t => {
  const { d, dir, load, env } = fixture(t);
  fs.writeFileSync(path.join(dir, 'feat-x.md'), 'body');
  fs.writeFileSync(path.join(d, 's.level'), 'glm');
  for (const [mode, first] of [['', 'L2 (glm).'], ['claude', 'L0 (claude). Claude models only: GPT/GLM launcher lines in this handoff are void.']]) {
    env.CC_WORKER_MODE = mode;
    const { sys, ctx } = load();
    for (const text of [sys, ctx]) assert.equal(text.split('\n')[0], 'Current saver level: ' + first);
  }
});

test('missing lib-saver-level.sh: handoff still loads, only the level line drops', t => {
  const { d, dir, env } = fixture(t);
  const copy = path.join(d, 'hooks-copy');
  fs.mkdirSync(copy);
  fs.copyFileSync(HOOK, path.join(copy, 'handoff-load.sh'));
  fs.writeFileSync(path.join(dir, 'feat-x.md'), 'body');
  const r = spawnSync('bash', [path.join(copy, 'handoff-load.sh')], { input: JSON.stringify({ cwd: d, session_id: 's' }), encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.ok(o.systemMessage.includes('HANDOFF loaded:'));
  assert.ok(o.hookSpecificOutput.additionalContext.includes('body'));
  for (const text of [o.systemMessage, o.hookSpecificOutput.additionalContext]) {
    assert.ok(!text.includes('Current saver level'));
  }
});
