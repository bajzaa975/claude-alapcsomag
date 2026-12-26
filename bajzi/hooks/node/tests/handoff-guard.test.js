'use strict';
// handoff-guard: a Write/Edit/MultiEdit of runtime/handoff/<x>.md is denied while the ownership sidecar
// (runtime/handoff/.owners/<x>.md.json) names another LIVE session. Fixtures are temp dirs; ~/.claude is never read.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir, NODE_DIR, runScript } = require('./helpers');
const { check } = require('../handoff-guard');

const ME = 'me-session';
const PEER = 'peer1234-abcd';
const now = () => Math.floor(Date.now() / 1000);

function proj() { return fs.realpathSync(tmpDir('bajzi-hg-')); }
const file = (p, name = 'feat-x.md') => path.join(p, 'runtime', 'handoff', name);
const sidecar = (p, name = 'feat-x.md') => path.join(p, 'runtime', 'handoff', '.owners', `${name}.json`);
function owner(p, o, name) {
  fs.mkdirSync(path.dirname(sidecar(p, name)), { recursive: true });
  fs.writeFileSync(sidecar(p, name), typeof o === 'string' ? o : JSON.stringify(o));
}
function status(env, sid, rec) {
  fs.writeFileSync(path.join(env.BAJZI_STATUS_DIR, `${sid}.event.json`),
    JSON.stringify({ state: 'working', cwd: '/work/peer', pane_id: 'pane-9', ts: now(), ...rec }));
}
const ENV = (x = {}) => ({ ORCH_PANE_ID: undefined, BAJZI_STATUS_DIR: tmpDir('bajzi-hg-st-'), ...x });
const inp = (p, f, sid = ME, tool_name = 'Write') => ({ session_id: sid, cwd: p, hook_event_name: 'PreToolUse', tool_name, tool_input: { file_path: f } });
const sc = (p) => JSON.parse(fs.readFileSync(sidecar(p), 'utf8'));

test('no sidecar -> allow and write the sidecar {session_id, pane_id, ts}', () => {
  const p = proj();
  assert.strictEqual(check(inp(p, file(p)), ENV({ ORCH_PANE_ID: 'pane-me' })), null);
  const s = sc(p);
  assert.strictEqual(s.session_id, ME);
  assert.strictEqual(s.pane_id, 'pane-me');
  assert.ok(Math.abs(s.ts - now()) < 5);
});

test('all three tools are checked; a relative path resolves against cwd', () => {
  for (const t of ['Write', 'Edit', 'MultiEdit']) {
    const p = proj();
    const env = ENV();
    owner(p, { session_id: PEER, pane_id: 'pane-9', ts: now() });
    status(env, PEER, {});
    assert.strictEqual(check(inp(p, 'runtime/handoff/feat-x.md', ME, t), env).kind, 'deny', t);
  }
});

test('own sidecar (same session_id) -> allow, ts refreshed', () => {
  const p = proj();
  owner(p, { session_id: ME, pane_id: '', ts: 1 });
  assert.strictEqual(check(inp(p, file(p)), ENV()), null);
  assert.ok(sc(p).ts > 1000);
});

test('same non-empty pane (session id changed by /clear) -> allow and the sidecar moves to the new session', () => {
  const p = proj();
  const env = ENV({ ORCH_PANE_ID: 'pane-bd1b' });
  owner(p, { session_id: PEER, pane_id: 'pane-bd1b', ts: now() });
  status(env, PEER, {});                                   // the old id is still "live": the pane decides
  assert.strictEqual(check(inp(p, file(p)), env), null);
  assert.strictEqual(sc(p).session_id, ME);
});

test('empty pane on both sides is not a match -> live peer denies', () => {
  const p = proj();
  const env = ENV({ ORCH_PANE_ID: '' });
  owner(p, { session_id: PEER, pane_id: '', ts: now() });
  status(env, PEER, {});
  assert.strictEqual(check(inp(p, file(p)), env).kind, 'deny');
});

test('live other session without a pane -> deny with the exact text; the sidecar is left alone', () => {
  const p = proj();
  const env = ENV();
  owner(p, { session_id: PEER, pane_id: 'pane-9', ts: now() });
  status(env, PEER, { cwd: '/work/peer', pane_id: 'pane-9' });
  const r = check(inp(p, file(p)), env);
  assert.strictEqual(r.kind, 'deny');
  assert.strictEqual(r.rule, 'handoff-guard');
  assert.strictEqual(r.reason, `handoff-guard: ${file(p)} belongs to live session ${PEER} (pane pane-9, cwd /work/peer). `
    + 'Do not write it; ask the owner. There is no alternative file: the SessionStart loader would never find it. '
    + `If that session is dead (killed, no SessionEnd), the owner may delete its sidecar ${sidecar(p)}.`);
  for (const pane of ['', 'Bad', 'a/b', '*', 'x'.repeat(61)]) {
    assert.strictEqual(check(inp(p, file(p)), { ...env, ORCH_PANE_ID: pane }).reason, r.reason);
  }
  assert.strictEqual(sc(p).session_id, PEER);
});

test('live peer deny tells a pane how to keep its own handoff', () => {
  const p = proj();
  const env = ENV({ ORCH_PANE_ID: 'local' });
  owner(p, { session_id: PEER, pane_id: 'peer', ts: now() });
  status(env, PEER, {});
  const r = check(inp(p, file(p)), env);
  assert.strictEqual(r.kind, 'deny');
  assert.match(r.reason, /existing.*local\.md/i);
  assert.match(r.reason, /loader.*\.owners/i);
  assert.doesNotMatch(r.reason, /ask the owner|no alternative/);
  assert.strictEqual(sc(p).session_id, PEER);
});

test('other session missing / closed / older than 24 h -> allow and rewrite the sidecar', () => {
  for (const rec of [null, { state: 'closed' }, { ts: now() - 25 * 3600 }]) {
    const p = proj();
    const env = ENV();
    owner(p, { session_id: PEER, pane_id: 'pane-9', ts: now() });
    if (rec) status(env, PEER, rec);
    assert.strictEqual(check(inp(p, file(p)), env), null, JSON.stringify(rec));
    assert.strictEqual(sc(p).session_id, ME);
  }
});

test('corrupt or unsafe sidecar -> allow and rewrite', () => {
  for (const o of ['{not json', JSON.stringify({ session_id: '../../etc/x' }), JSON.stringify({ pane_id: 'x' })]) {
    const p = proj();
    owner(p, o);
    assert.strictEqual(check(inp(p, file(p)), ENV()), null);
    assert.strictEqual(sc(p).session_id, ME);
  }
});

test('paths outside runtime/handoff/*.md, other tools and missing ids are ignored', () => {
  const p = proj();
  const env = ENV();
  owner(p, { session_id: PEER, pane_id: 'pane-9', ts: now() });
  status(env, PEER, {});
  for (const f of [path.join(p, 'runtime', 'other', 'feat-x.md'), path.join(p, 'runtime', 'handoff', 'a.txt'),
    path.join(p, 'runtime', 'handoff', 'sub', 'a.md'), path.join(p, 'handoff', 'a.md'), path.join(p, 'notes.md')]) {
    assert.strictEqual(check(inp(p, f), env), null, f);
  }
  assert.strictEqual(check(inp(p, file(p), ME, 'Read'), env), null);
  assert.strictEqual(check(inp(p, file(p), null), env), null);        // no session id and no pane: cannot tell, allow
  assert.strictEqual(check({ session_id: ME, tool_name: 'Write', tool_input: {} }, env), null);
  assert.strictEqual(check(null, env), null);
});

test('fail open: an unwritable sidecar dir and an unreadable status dir still allow', () => {
  const p = proj();
  fs.mkdirSync(path.join(p, 'runtime', 'handoff'), { recursive: true });
  fs.writeFileSync(path.join(p, 'runtime', 'handoff', '.owners'), 'a file where the dir should be');
  assert.strictEqual(check(inp(p, file(p)), ENV()), null);
  const q = proj();
  owner(q, { session_id: PEER, pane_id: 'pane-9', ts: now() });
  const bad = tmpDir('bajzi-hg-st-');
  fs.writeFileSync(path.join(bad, `${PEER}.event.json`), '{broken');
  assert.strictEqual(check(inp(q, file(q)), { BAJZI_STATUS_DIR: bad }), null);
});

test('wiring: pre-tool.js denies with the [bajzi:handoff-guard] envelope; the owner itself passes', () => {
  const p = proj();
  const st = tmpDir('bajzi-hg-st-');
  owner(p, { session_id: PEER, pane_id: 'pane-9', ts: now() });
  status({ BAJZI_STATUS_DIR: st }, PEER, {});
  const env = { BAJZI_STATUS_DIR: st, ORCH_PANE_ID: undefined };
  const r = runScript(path.join(NODE_DIR, 'pre-tool.js'), JSON.stringify(inp(p, file(p))), env);
  assert.strictEqual(r.code, 0);
  const o = JSON.parse(r.stdout).hookSpecificOutput;
  assert.strictEqual(o.permissionDecision, 'deny');
  assert.match(o.permissionDecisionReason, /^\[bajzi:handoff-guard\] handoff-guard: /);
  const ok = runScript(path.join(NODE_DIR, 'pre-tool.js'), JSON.stringify(inp(p, file(p), PEER)), env);
  assert.strictEqual(ok.stdout, '');
});

test('an owner with no status record here but a live registry record in the checkout git dir -> deny; a closed one -> allow', () => {
  const p = proj();
  const env = ENV();
  fs.mkdirSync(path.join(p, '.git', 'bajzi', 'sessions'), { recursive: true });
  const reg = (rec) => fs.writeFileSync(path.join(p, '.git', 'bajzi', 'sessions', `${PEER}.json`),
    JSON.stringify({ v: 1, session_id: PEER, state: 'working', cwd: p, pane_id: 'pane-w', host: 'win', ts: now(), ...rec }));
  owner(p, { session_id: PEER, pane_id: 'pane-w', ts: now() });
  reg({});
  const r = check(inp(p, file(p)), env);
  assert.strictEqual(r.kind, 'deny');
  assert.ok(r.reason.includes(sidecar(p)), 'the deny text names the sidecar path');
  reg({ state: 'closed' });
  assert.strictEqual(check(inp(p, file(p)), env), null);
});

test('night exemption: night-latest.md always; night-<id>.md only with BAJZI_NIGHT_STORY=1; other night-* names are guarded', () => {
  const p = proj();
  const run = (name, extra, expectDeny) => {
    const env = ENV(extra);
    owner(p, { session_id: PEER, pane_id: '', ts: now() }, name);
    status(env, PEER, { state: 'working', entrypoint: 'sdk-cli' });
    const r = check(inp(p, file(p, name)), env);
    if (expectDeny) assert.strictEqual(r && r.kind, 'deny', name);
    else {
      assert.strictEqual(r, null, name);
      assert.strictEqual(JSON.parse(fs.readFileSync(sidecar(p, name), 'utf8')).session_id, PEER, 'sidecar untouched');
    }
  };
  run('night-base-2026-12-04-0100.md', {}, true);
  run('night-mode.md', {}, true);
  run('night-S1.md', {}, true);
  run('night-S1.md', { BAJZI_NIGHT_STORY: '1' }, false);
  run('night-latest.md', {}, false);
});
