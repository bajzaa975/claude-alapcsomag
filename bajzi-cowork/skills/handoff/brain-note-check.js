'use strict';
// Prints `BRAIN-NOTE: none since last handoff` when this session wrote no Brain note since the
// existing handoff file was last written. Always exits 0: a handoff must never be blocked by it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

try {
  const sid = process.env.CLAUDE_CODE_SESSION_ID;
  if (!sid) process.exit(0);
  const db = process.env.BRAIN_DB || path.join(os.homedir(), 'brain', 'brain.db');
  const lines = fs.readFileSync(path.join(path.dirname(db), 'notes.jsonl'), 'utf8').split('\n');
  let since = 0;
  try { since = fs.statSync(process.argv[2]).mtimeMs; } catch { /* no handoff yet */ }
  const found = lines.some(l => {
    try {
      const n = JSON.parse(l);
      return n.session_id === sid && n.by !== 'hook' && Date.parse(n.ts) >= since;
    } catch { return false; }
  });
  if (!found) console.log('BRAIN-NOTE: none since last handoff');
} catch { /* silent */ }
