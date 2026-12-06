'use strict';
// The status line -> context guard bridge: <tmpdir>/bajzi-ctx-<session_id>.json = {used_pct, used_tokens?, ts}.
// session_id becomes part of a file name, so it must match SAFE_ID; anything else = no bridge
// at all (never written, never read). Writes are atomic: tmp file in the same dir + rename. The tmp
// name is random and opened with 'wx' (O_CREAT|O_EXCL), so a pre-planted file or symlink at that
// path is never followed or overwritten -- the write just fails open.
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

function warnPath(sessionId, dir = os.tmpdir()) {
  return safeId(sessionId) ? path.join(dir, `bajzi-ctx-${sessionId}-warned.json`) : null;
}

const tokOk = v => Number.isInteger(v) && v >= 0;

function writeBridge(sessionId, usedPct, nowMs = Date.now(), dir = os.tmpdir(), usedTokens) {
  const p = bridgePath(sessionId, dir);
  if (!p || typeof usedPct !== 'number' || !Number.isFinite(usedPct)) return false;
  const tmp = `${p}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let created = false;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ used_pct: usedPct, ...(tokOk(usedTokens) ? { used_tokens: usedTokens } : {}), ts: nowMs }), { flag: 'wx' });
    created = true;
    fs.renameSync(tmp, p);
    return true;
  } catch {
    if (created) { try { fs.unlinkSync(tmp); } catch { /* nothing to clean up */ } }
    return false;
  }
}

// {used_pct, used_tokens} (used_tokens undefined when absent or not a non-negative integer), or null.
function readBridgeInfo(sessionId, nowMs = Date.now(), staleSec = 60, dir = os.tmpdir()) {
  const p = bridgePath(sessionId, dir);
  if (!p) return null;
  let j;
  try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
  if (!j || typeof j.used_pct !== 'number' || !Number.isFinite(j.used_pct) || typeof j.ts !== 'number') return null;
  const age = nowMs - j.ts;
  if (age > staleSec * 1000 || age < -FUTURE_TOLERANCE_MS) return null;
  return { used_pct: j.used_pct, used_tokens: tokOk(j.used_tokens) ? j.used_tokens : undefined };
}

function readBridge(sessionId, nowMs, staleSec, dir) {
  const i = readBridgeInfo(sessionId, nowMs, staleSec, dir);
  return i ? i.used_pct : null;
}

module.exports = { safeId, bridgePath, warnPath, writeBridge, readBridge, readBridgeInfo };
