'use strict';
// SessionStart never waits for transcript reads, scp or the assessment.
try {
  const sync = require('../../lib/balance-sync'), status = require('../../lib/balance-status');
  if (!process.env.BAJZI_BALANCE_SKIP && require('node:fs').existsSync(status.configPath())) {
    if (require.main === module && process.argv[2] === '--daily') {
      (async () => {
        await sync.runDaily().catch(() => {});
        for (const job of status.due()) await status.run(job, { catchUp: true });
      })().catch(() => {});
    } else {
      const daily = sync.due(), jobs = status.due();
      if (daily || jobs.length) {
        const child = require('node:child_process').spawn(process.execPath, [__filename, '--daily'],
          { detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', () => {});
        child.unref();
      }
    }
  }
} catch { /* a missing config or failed launch must never block session start */ }
