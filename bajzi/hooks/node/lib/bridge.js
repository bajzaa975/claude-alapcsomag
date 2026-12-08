'use strict';
// The status line -> context guard bridge: <tmpdir>/bajzi-ctx-<session_id>.json = {used_pct, used_tokens?, ts}.
// session_id becomes part of a file name, so it must match SAFE_ID; anything else = no bridge
// at all (never written, never read). Writes are atomic: tmp file in the same dir + rename. The tmp
// name is random and opened with 'wx' (O_CREAT|O_EXCL), so a pre-planted file or symlink at that
// path is never followed or overwritten -- the write just fails open.
// No age limit: same-session tokens only grow, so the last value is a lower bound however old. Only
// a compaction shrinks them: clearBridge() then deletes the bridge and writes the compact time to
// <tmpdir>/bajzi-ctx-<session_id>.compact, and a bridge at or before that time reads as unknown.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const FUTURE_TOLERANCE_MS = 5000;

function safeId(id) {
  return typeof id === 'string' && SAFE_ID.test(id);
}

function bridgePath(sessionId, dir = os.tmpdir()) {
  return safeId(sessionId) ? path.join(dir, `bajzi-ctx-${sessionId}.json`) : null;
}

function compactPath(sessionId, dir = os.tmpdir()) {
  return safeId(sessionId) ? path.join(dir, `bajzi-ctx-${sessionId}.compact`) : null;
}

function warnPath(sessionId, dir = os.tmpdir()) {
  return safeId(sessionId) ? path.join(dir, `bajzi-ctx-${sessionId}-warned.json`) : null;
}

const tokOk = v => Number.isInteger(v) && v >= 0;

// text to p through a random 'wx' tmp file in the same dir + rename; false on any failure.
function writeAtomic(p, text) {
  const tmp = `${p}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let created = false;
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx' });
    created = true;
    fs.renameSync(tmp, p);
    return true;
  } catch {
    if (created) { try { fs.unlinkSync(tmp); } catch { /* nothing to clean up */ } }
    return false;
  }
}

function writeBridge(sessionId, usedPct, nowMs = Date.now(), dir = os.tmpdir(), usedTokens) {
  const p = bridgePath(sessionId, dir);
  if (!p || typeof usedPct !== 'number' || !Number.isFinite(usedPct)) return false;
  return writeAtomic(p, JSON.stringify({ used_pct: usedPct, ...(tokOk(usedTokens) ? { used_tokens: usedTokens } : {}), ts: nowMs }));
}

// After a compaction: forget this session's bridge. True when the bridge is gone and the marker is
// written. A failure only costs an over-block (the old high value stays), never a throw.
function clearBridge(sessionId, nowMs = Date.now(), dir = os.tmpdir()) {
  const p = bridgePath(sessionId, dir);
  if (!p) return false;
  let ok = true;
  try { fs.unlinkSync(p); } catch (e) { if (e.code !== 'ENOENT') ok = false; }
  return writeAtomic(compactPath(sessionId, dir), String(Math.trunc(nowMs))) && ok;
}

// The compact time (ms) of this session, or null: no marker, an unreadable one, a non-finite number,
// or one more than FUTURE_TOLERANCE_MS ahead (a wrong clock must not hide every bridge value).
function compactTime(sessionId, nowMs, dir) {
  let m;
  try { m = Number(fs.readFileSync(compactPath(sessionId, dir), 'utf8').trim()); } catch { return null; }
  return Number.isFinite(m) && m <= nowMs + FUTURE_TOLERANCE_MS ? m : null;
}

// {used_pct, used_tokens} (used_tokens undefined when absent or not a non-negative integer), or null
// = unknown: corrupt, future-dated, unsafe id, or written before the session's last compaction.
function readBridgeInfo(sessionId, nowMs = Date.now(), dir = os.tmpdir()) {
  const p = bridgePath(sessionId, dir);
  if (!p) return null;
  let j;
  try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
  if (!j || typeof j.used_pct !== 'number' || !Number.isFinite(j.used_pct) || typeof j.ts !== 'number') return null;
  if (nowMs - j.ts < -FUTURE_TOLERANCE_MS) return null;
  const m = compactTime(sessionId, nowMs, dir);
  if (m !== null && j.ts <= m) return null;
  return { used_pct: j.used_pct, used_tokens: tokOk(j.used_tokens) ? j.used_tokens : undefined };
}

function readBridge(sessionId, nowMs, dir) {
  const i = readBridgeInfo(sessionId, nowMs, dir);
  return i ? i.used_pct : null;
}

module.exports = { safeId, bridgePath, warnPath, writeBridge, clearBridge, readBridge, readBridgeInfo };
