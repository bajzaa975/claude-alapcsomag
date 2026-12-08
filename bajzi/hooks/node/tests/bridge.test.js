'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir } = require('./helpers');
const b = require('../lib/bridge');

test('write then read round-trips used_pct', () => {
  const dir = tmpDir('bajzi-br-');
  const now = 1_800_000_000_000;
  assert.strictEqual(b.writeBridge('sess-1_A', 47, now, dir), true);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'bajzi-ctx-sess-1_A.json'), 'utf8')), { used_pct: 47, ts: now });
  assert.strictEqual(b.readBridge('sess-1_A', now + 1000, dir), 47);
});

test('a second write replaces the first (rename over an existing file)', () => {
  const dir = tmpDir('bajzi-br-');
  b.writeBridge('s', 10, 1000, dir);
  b.writeBridge('s', 20, 2000, dir);
  assert.strictEqual(b.readBridge('s', 2000, dir), 20);
  assert.deepStrictEqual(fs.readdirSync(dir), ['bajzi-ctx-s.json']);   // no .tmp left behind
});

test('no age limit: a bridge 10 min old is still read', () => {
  const dir = tmpDir('bajzi-br-');
  b.writeBridge('s', 55, 0, dir, 200000);
  assert.deepStrictEqual(b.readBridgeInfo('s', 600_000, dir), { used_pct: 55, used_tokens: 200000 });
});

test('a bridge dated more than 5 s in the future is unknown; inside the tolerance it is read', () => {
  const dir = tmpDir('bajzi-br-');
  b.writeBridge('s', 55, 10000, dir);
  assert.strictEqual(b.readBridge('s', 4000, dir), null);
  assert.strictEqual(b.readBridge('s', 5000, dir), 55);
});

// --- compaction: the context shrank, so a value written before it is no lower bound any more
const T = 1_800_000_000_000;
const marker = dir => fs.readFileSync(path.join(dir, 'bajzi-ctx-s.compact'), 'utf8');

test('clearBridge deletes the bridge and writes the compact marker; a bridge at or before the marker reads as null', () => {
  const dir = tmpDir('bajzi-br-');
  b.writeBridge('s', 55, T - 60_000, dir, 200000);
  assert.strictEqual(b.clearBridge('s', T, dir), true);
  assert.ok(!fs.existsSync(path.join(dir, 'bajzi-ctx-s.json')));
  assert.strictEqual(marker(dir), String(T));
  for (const ts of [T - 60_000, T]) { b.writeBridge('s', 55, ts, dir, 200000); assert.strictEqual(b.readBridgeInfo('s', T + 1000, dir), null, String(ts)); }
  b.writeBridge('s', 20, T + 1, dir, 60000);                       // the first render after the compact
  assert.deepStrictEqual(b.readBridgeInfo('s', T + 2000, dir), { used_pct: 20, used_tokens: 60000 });
  assert.strictEqual(b.readBridge('s', T + 2000, dir), 20);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['bajzi-ctx-s.compact', 'bajzi-ctx-s.json']);   // no .tmp left behind
});

test('a missing, corrupt or far-future marker adds no rule', () => {
  const dir = tmpDir('bajzi-br-');
  b.writeBridge('s', 55, T, dir);
  assert.deepStrictEqual(b.readBridgeInfo('s', T + 1000, dir), { used_pct: 55, used_tokens: undefined }, 'no marker');
  for (const bad of ['', 'x', 'NaN', '{}', '1e999']) {
    fs.writeFileSync(path.join(dir, 'bajzi-ctx-s.compact'), bad);
    assert.strictEqual(b.readBridge('s', T + 1000, dir), 55, JSON.stringify(bad));
  }
  fs.writeFileSync(path.join(dir, 'bajzi-ctx-s.compact'), String(T + 6000));   // more than the 5 s tolerance in the future: ignored
  assert.strictEqual(b.readBridge('s', T, dir), 55);
  fs.writeFileSync(path.join(dir, 'bajzi-ctx-s.compact'), String(T + 5000));   // inside the tolerance: it counts
  assert.strictEqual(b.readBridge('s', T, dir), null);
});

test('clearBridge: an unsafe id writes and deletes nothing; a failing delete or marker write never throws', () => {
  const root = tmpDir('bajzi-br-');
  const dir = path.join(root, 'sub');
  fs.mkdirSync(dir);
  assert.strictEqual(b.clearBridge('../x', T, dir), false);
  for (const id of ['a/b', '', null, 5, 'x'.repeat(200)]) assert.strictEqual(b.clearBridge(id, T, dir), false, String(id));
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  const file = path.join(root, 'file');
  fs.writeFileSync(file, 'x');
  assert.strictEqual(b.clearBridge('s', T, file), false);            // a bridge dir that is not a directory
  assert.strictEqual(b.clearBridge('s', T, path.join(file, 'sub')), false);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'x');
});

test('clearBridge: a pre-planted temp path or symlink at the marker is never followed', () => {
  const dir = tmpDir('bajzi-br-');
  const victim = path.join(dir, 'victim.txt');
  fs.writeFileSync(victim, 'victim');
  const planted = path.join(dir, `bajzi-ctx-s.compact.${process.pid}.abc.tmp`);
  fs.writeFileSync(planted, 'planted');
  fs.symlinkSync(victim, path.join(dir, 'bajzi-ctx-s.compact'));
  assert.strictEqual(b.clearBridge('s', T, dir), true);
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'victim');
  assert.strictEqual(fs.readFileSync(planted, 'utf8'), 'planted');
  assert.strictEqual(marker(dir), String(T));                        // the link itself was replaced, not its target
  assert.deepStrictEqual(fs.readdirSync(dir).filter(n => n.endsWith('.tmp') && !n.includes(String(process.pid))), []);
});

test('missing, corrupt or wrongly typed bridge files read as null', () => {
  const dir = tmpDir('bajzi-br-');
  assert.strictEqual(b.readBridge('nope', 0, dir), null);
  fs.writeFileSync(path.join(dir, 'bajzi-ctx-bad.json'), '{not json');
  assert.strictEqual(b.readBridge('bad', 0, dir), null);
  fs.writeFileSync(path.join(dir, 'bajzi-ctx-str.json'), '{"used_pct":"55","ts":0}');
  assert.strictEqual(b.readBridge('str', 0, dir), null);
});

test('writeBridge refuses a non-finite percentage', () => {
  const dir = tmpDir('bajzi-br-');
  assert.strictEqual(b.writeBridge('s', NaN, 0, dir), false);
  assert.strictEqual(b.writeBridge('s', '50', 0, dir), false);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('RF1: unsafe session ids never write or read outside the dir', () => {
  const root = tmpDir('bajzi-br-');
  const dir = path.join(root, 'sub');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(root, 'bajzi-ctx-x.json'), JSON.stringify({ used_pct: 99, ts: 0 }));
  for (const id of ['../x', 'a/b', 'a\\b', 'C:x', '', '.', '..', 'x'.repeat(200), null, undefined, 5, 'a b', 'ä']) {
    assert.strictEqual(b.safeId(id), false, String(id));
    assert.strictEqual(b.bridgePath(id, dir), null, String(id));
    assert.strictEqual(b.warnPath(id, dir), null, String(id));
    assert.strictEqual(b.writeBridge(id, 50, 0, dir), false, String(id));
    assert.strictEqual(b.readBridge(id, 0, dir), null, String(id));
  }
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  assert.deepStrictEqual(fs.readdirSync(root).sort(), ['bajzi-ctx-x.json', 'sub']);
});

test('M4: a pre-planted temp path is never followed or overwritten', () => {
  const dir = tmpDir('bajzi-br-');
  const planted = path.join(dir, `bajzi-ctx-s.json.${process.pid}.tmp`);
  fs.writeFileSync(planted, 'planted');
  const victim = path.join(dir, 'victim.txt');
  fs.writeFileSync(victim, 'victim');
  const link = path.join(dir, `bajzi-ctx-l.json.${process.pid}.tmp`);
  let linked = true;
  try { fs.symlinkSync(victim, link); } catch { linked = false; }   // needs privileges on Windows
  assert.strictEqual(b.writeBridge('s', 33, 1000, dir), true);
  assert.strictEqual(b.readBridge('s', 1000, dir), 33);
  assert.strictEqual(fs.readFileSync(planted, 'utf8'), 'planted');
  if (linked) {
    assert.strictEqual(b.writeBridge('l', 44, 1000, dir), true);
    assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'victim');
  }
  assert.deepStrictEqual(fs.readdirSync(dir).filter(n => n.endsWith('.tmp') && !n.includes(String(process.pid))), []);
});

test('used_tokens round-trips; missing or invalid tokens read as undefined; used_pct stays a number', () => {
  const dir = tmpDir('bajzi-br-');
  const now = 1_800_000_000_000;
  assert.strictEqual(b.writeBridge('s', 59, now, dir, 234000), true);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'bajzi-ctx-s.json'), 'utf8')), { used_pct: 59, used_tokens: 234000, ts: now });
  assert.deepStrictEqual(b.readBridgeInfo('s', now, dir), { used_pct: 59, used_tokens: 234000 });
  assert.strictEqual(b.readBridge('s', now, dir), 59);
  b.writeBridge('s', 59, now, dir);   // unknown tokens: omitted
  assert.ok(!('used_tokens' in JSON.parse(fs.readFileSync(path.join(dir, 'bajzi-ctx-s.json'), 'utf8'))));
  assert.deepStrictEqual(b.readBridgeInfo('s', now, dir), { used_pct: 59, used_tokens: undefined });
  for (const bad of [-1, 1.5, NaN, '5', null]) {
    b.writeBridge('s', 59, now, dir, bad);
    assert.strictEqual(b.readBridgeInfo('s', now, dir).used_tokens, undefined, String(bad));
  }
  fs.writeFileSync(path.join(dir, 'bajzi-ctx-t.json'), JSON.stringify({ used_pct: 5, used_tokens: '9', ts: now }));
  assert.strictEqual(b.readBridgeInfo('t', now, dir).used_tokens, undefined);
  assert.strictEqual(b.readBridgeInfo('t', now + 600001, dir).used_tokens, undefined);   // age alone never makes a bridge unknown
  assert.strictEqual(b.readBridgeInfo('nope', now, dir), null);
});
