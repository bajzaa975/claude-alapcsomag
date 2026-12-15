'use strict';
// SessionStart never waits for transcript reads or scp. The child claims the day.
try {
  const sync = require('../../lib/balance-sync');
  if (process.argv[2] === '--daily') {
    sync.runDaily().catch(() => {});
  } else if (sync.due()) {
    const child = require('node:child_process').spawn(process.execPath, [__filename, '--daily'],
      { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  }
} catch { /* a missing config or failed launch must never block session start */ }
