'use strict';
// PreToolUse handoff guard (pre-tool.js CHECKS row, Write/Edit/MultiEdit). A runtime/handoff/<x>.md file has one owner,
// recorded in the sidecar runtime/handoff/.owners/<x>.md.json = {session_id, pane_id, ts}. Another session's write is
// denied while the owner's status record (<statusDir>/<session_id>.event.json) is live; the same session id, or the
// same non-empty ORCH_PANE_ID (a /clear changes the id, not the pane), always passes and takes the sidecar over.
// The file name stays runtime/handoff/<slug>.md (the loader and the orchestrator read it). Fails open on any error.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readInput, deny, runHook } = require('./lib/hook-io');

const RULE = 'handoff-guard';
const TARGET = /(?:^|\/)runtime\/handoff\/[^/]+\.md$/i;
const MAX_AGE_S = 24 * 3600;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

function claim(side, rec) {
  try {
    fs.mkdirSync(path.dirname(side), { recursive: true });
    const tmp = `${side}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec), { flag: 'wx' });
    fs.renameSync(tmp, side);
  } catch { /* an unwritable sidecar never blocks the write */ }
}

function check(input, env = process.env) {
  if (!input || typeof input !== 'object' || !/^(?:Write|Edit|MultiEdit)$/.test(input.tool_name)) return null;
  const fp = input.tool_input && input.tool_input.file_path;
  if (typeof fp !== 'string' || !fp) return null;
  const file = path.resolve(typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd(), fp);
  if (!TARGET.test(file.replace(/\\/g, '/'))) return null;
  const sid = typeof input.session_id === 'string' ? input.session_id : '';
  const pane = typeof env.ORCH_PANE_ID === 'string' ? env.ORCH_PANE_ID : '';
  if (!sid && !pane) return null;                                       // cannot tell itself from a peer
  const { statusDir, SAFE_ID } = require('./lib/session-status');
  const side = path.join(path.dirname(file), '.owners', `${path.basename(file)}.json`);
  const mine = { session_id: sid, pane_id: pane, ts: Math.floor(Date.now() / 1000) };
  const o = readJson(side);
  const oid = o && typeof o.session_id === 'string' ? o.session_id : '';
  if (!oid || oid === sid || (pane && o.pane_id === pane) || !SAFE_ID.test(oid)) { claim(side, mine); return null; }
  const rec = readJson(path.join(statusDir(env), `${oid}.event.json`));
  // shortcut: a status record without a numeric ts counts as live (as in live-sessions.js), a hand-edited one needs a manual delete.
  const dead = !rec || rec.state === 'closed' || (typeof rec.ts === 'number' && Date.now() / 1000 - rec.ts > MAX_AGE_S);
  if (dead) { claim(side, mine); return null; }
  return {
    kind: 'deny', rule: RULE,
    reason: `handoff-guard: ${file} belongs to live session ${oid} (pane ${rec.pane_id || o.pane_id || '-'}, cwd ${rec.cwd || '-'}). `
      + 'Do not write it; ask the owner. There is no alternative file: the SessionStart loader would never find it.',
  };
}

function main() {
  runHook(RULE, () => {
    const d = check(readInput());
    if (d) deny(d.reason, d.rule);
  });
}

if (require.main === module) main();

module.exports = { check };
