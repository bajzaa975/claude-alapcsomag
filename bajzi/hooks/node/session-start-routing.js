'use strict';
// SessionStart routing health line (design §3b): the measurement report for the last 24 h of this
// project, but only FAIL metric lines reach the session (<=3), and the self-test runs once per plugin
// version. Two markers in ~/.claude/bajzi/: selftest-<version>.ok after a PASS, and
// selftest-<version>.fail, written BEFORE the run and kept when the run fails or times out (also when
// the harness kills this hook), so a slow or broken machine retries at the next plugin version only,
// never at every session start.
// Budget: the report reads two logs (ms); the self-test child gets what is left of BUDGET_MS and is
// killed there (its temp dirs may then stay in the tmp dir). Any error is silent: a health line never
// breaks a session start.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BUDGET_MS = 4000;            // hooks.json gives this hook 5 s: the second left covers the markers, the report and the exit
const STALE_MS = BUDGET_MS + 1000; // a `running` marker older than the hooks timeout: the start that wrote it was killed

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
  const ok = path.join(bajzi, `selftest-${version}.ok`), failed = path.join(bajzi, `selftest-${version}.fail`);
  const out = [];
  const mark = (file, text) => {
    try { fs.mkdirSync(bajzi, { recursive: true }); if (text === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, text); return true; } catch { return false; }
  };
  if (!fs.existsSync(ok)) {
    let state = '', age = 0;   // '', `running` (a start still in flight), or the word it ended on
    try { state = fs.readFileSync(failed, 'utf8'); age = Date.now() - fs.statSync(failed).mtimeMs; } catch { /* no marker yet */ }
    if (state === '') {
      // The fail marker first: a hook the harness kills mid-run leaves it behind, so the next start does not run the
      // self-test again. ponytail: a ~/.claude/bajzi that cannot be written records nothing, so the bounded run (and
      // its line on a FAIL) repeat at every start there, as before; a state file elsewhere if that ever matters.
      mark(failed, 'running');
      const r = spawnSync(process.execPath, [root, '--selftest'], { encoding: 'utf8', timeout: Math.max(1, Math.floor(BUDGET_MS - process.uptime() * 1000)) });
      if (r.status === 0) { mark(ok, ''); mark(failed, null); }
      else {
        const why = r.status === null ? 'TIMED OUT' : 'FAILED';
        mark(failed, why);
        const fail = String(r.stdout || '').split('\n').find(l => l.startsWith('FAIL'));
        out.push(`routing selftest ${why} for plugin v${version}: run worker --routing-selftest${fail ? ` (${fail})` : ''}; it runs again at the next plugin version only`);
      }
    } else if (state === 'running' && age > STALE_MS) {
      // The start that wrote `running` never came back (the harness killed that hook); a younger one is still running.
      mark(failed, 'TIMED OUT');
      out.push(`routing selftest TIMED OUT for plugin v${version} at an earlier session start: run worker --routing-selftest; it runs again at the next plugin version only`);
    }
  }
  const rep = report.report({ since: '24h', projects: [process.cwd()], home: os.homedir(), now: new Date() });
  if (rep.worst === 2) out.push(...rep.lines.filter(l => /^M\d+\s+FAIL/.test(l)).slice(0, 3));
  if (out.length) console.log(out.join('\n'));
} catch { /* silent: a health line must never break a session start */ }
