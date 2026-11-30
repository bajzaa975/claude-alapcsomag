'use strict';
// bajzi:gate -- task-file guard. The orchestrator writes <git-dir>/bajzi-task-files.json when a task
// starts: {"v":1,"branch","task_id","issue","files":[globs]}. A staged path outside every glob is refused.
// Fails OPEN on: no file, invalid file, branch mismatch, no path.matchesGlob. Never touches the network.
const fs = require('node:fs');
const path = require('node:path');

function checkTaskFiles({ gitDir, branch, staged }) {
  const skip = skipped => ({ ok: true, skipped, offending: [] });
  let t;
  try { t = JSON.parse(fs.readFileSync(path.join(gitDir, 'bajzi-task-files.json'), 'utf8').replace(/^﻿/, '')); }
  catch (e) { return skip(e.code === 'ENOENT' ? 'no-task-file' : 'invalid'); }
  if (!t || typeof t !== 'object' || !Array.isArray(t.files) || !t.files.every(g => typeof g === 'string') || typeof t.branch !== 'string') return skip('invalid');
  if (t.branch !== branch) return skip('branch-mismatch');
  if (typeof path.posix.matchesGlob !== 'function') {
    process.stderr.write('gate: task-file guard skipped (this Node has no path.matchesGlob)\n');
    return skip('no-glob');
  }
  const listed = p => t.files.some(g => path.posix.matchesGlob(p, g));
  const offending = [];
  for (const s of staged) {
    // A rename touches both sides; either side outside the list refuses the commit, naming that side.
    for (const p of [s.path, s.oldPath]) if (p !== undefined && !listed(p)) offending.push(p);
  }
  return { ok: offending.length === 0, offending };
}

module.exports = { checkTaskFiles };
