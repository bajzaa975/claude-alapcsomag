'use strict';
// SessionStart routing health line (design §3b): the measurement report for the last 24 h of this
// project, but only FAIL metric lines reach the session (<=3), and the self-test runs once per plugin
// version (marker ~/.claude/bajzi/selftest-<version>.ok, written only on PASS; a FAIL prints one line).
// Budget: the report reads two logs (ms); the self-test's one-time child runs are bounded by the hooks
// timeout. Any error is silent: a health line never breaks a session start.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

try {
  // The root that really holds the plugin: CLAUDE_PLUGIN_ROOT wins only if it has bin/routing-report.js (a dev
  // checkout can point at the repo root); the script's own plugin root is the fallback.
  const pkg = root => path.join(root, 'bin', 'routing-report.js');
  const root = [process.env.CLAUDE_PLUGIN_ROOT, path.resolve(__dirname, '..', '..')]
    .filter(Boolean).map(r => pkg(r)).find(f => { try { return fs.statSync(f).isFile(); } catch { return false; } });
  const report = require(root);
  const plugDir = path.resolve(root, '..', '..');
  let version = 'unknown';
  try { version = JSON.parse(fs.readFileSync(path.join(plugDir, '.claude-plugin', 'plugin.json'), 'utf8')).version || version; } catch { /* keep unknown */ }
  const bajzi = path.join(os.homedir(), '.claude', 'bajzi');
  const marker = path.join(bajzi, `selftest-${version}.ok`);
  const out = [];
  if (!fs.existsSync(marker)) {
    const r = spawnSync(process.execPath, [root, '--selftest'], { encoding: 'utf8' });
    if (r.status === 0) {
      try { fs.mkdirSync(bajzi, { recursive: true }); fs.writeFileSync(marker, ''); } catch { /* retried next start */ }
    } else {
      const fail = String(r.stdout || '').split('\n').find(l => l.startsWith('FAIL'));
      out.push(`routing selftest FAILED for plugin v${version}: run worker --routing-selftest${fail ? ` (${fail})` : ''}`);
    }
  }
  const rep = report.report({ since: '24h', projects: [process.cwd()], home: os.homedir(), now: new Date() });
  if (rep.worst === 2) out.push(...rep.lines.filter(l => /^M\d+\s+FAIL/.test(l)).slice(0, 3));
  if (out.length) console.log(out.join('\n'));
} catch { /* silent: a health line must never break a session start */ }
