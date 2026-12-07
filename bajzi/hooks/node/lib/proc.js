'use strict';
// Process identity helpers shared by file-lock.js and lib/live-sessions.js. A pid means something only on the machine
// (host, OS, pid namespace) that recorded it, so a record carries ident() beside its pid.
const fs = require('node:fs');
const os = require('node:os');

function ident() {
  let ns = '';
  if (process.platform === 'linux') { try { ns = fs.readlinkSync('/proc/self/ns/pid'); } catch { /* no procfs */ } }
  return `${os.hostname()}|${process.platform}|${ns}`;
}

// Only ESRCH is gone: EPERM (another user's process) is alive.
function pidGone(pid) {
  try { process.kill(pid, 0); return false; } catch (e) { return !!e && e.code === 'ESRCH'; }
}

// {claude_pid} when the hook env names the Claude process (CLAUDE_PID, inherited by every hook), else {}: a record field spread.
function claudePid(env) {
  const pid = parseInt(env && env.CLAUDE_PID, 10);
  return pid > 0 ? { claude_pid: pid } : {};
}

module.exports = { ident, pidGone, claudePid };
