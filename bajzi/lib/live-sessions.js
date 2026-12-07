'use strict';
// Which Claude sessions are live in a checkout, from the per-checkout registry (<git common dir>/bajzi/sessions/<sid>.json)
// and the status records (<statusDir>/<session_id>.event.json) session-signal.js writes. Used by the night watcher before it restores or removes
// anything: a live session there means the changes may be its own work.
// CLI: node live-sessions.js <checkout> [--exclude <sid>]... [--exclude-file <path>]... [--max-age-h N]
// prints `<sid> <state> <entrypoint> <pane_id|-> <host|-> <branch|-> <cwd>` per live session; exit 0 none live, 1 some
// live, 2 error (callers treat 2 as live). A session whose Claude process is gone on THIS machine is not live: its winning
// record carries claude_pid (the CLAUDE_PID of the hook env, not the transient ppid) and an ident equal to ours, and that
// pid is gone (ESRCH only; EPERM = alive). A record without claude_pid, or from another host/OS/pid namespace, stays live.
const fs = require('node:fs');
const path = require('node:path');
const { statusDir } = require('../hooks/node/lib/session-status');
const { normPath, within, registryDir, repoOf } = require('../hooks/node/lib/checkout-registry');
const { ident, pidGone } = require('../hooks/node/lib/proc');

// realpath when the path exists here (symlinks), else the path as written (a foreign-OS spelling); always normPath'd.
const real = (p) => { try { return normPath(fs.realpathSync(p)); } catch { return normPath(path.isAbsolute(p) || /^[A-Za-z]:|^\\\\/.test(p) ? p : path.resolve(p)); } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
// The *.<suffix> JSON records of a dir as [fileSid, record]; a missing dir = none.
function records(dir, suffix) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const out = [];
  for (const n of names) {
    if (!n.endsWith(suffix)) continue;
    const r = readJson(path.join(dir, n));
    if (r && typeof r === 'object' && typeof r.cwd === 'string' && r.cwd) out.push([n.slice(0, -suffix.length), r]);
  }
  return out;
}

// The repo root holding dir when dir exists here, else null (a foreign-OS spelling).
function localTop(dir) {
  try { if (!fs.existsSync(dir)) return null; const r = repoOf(path.join(dir, 'x')); return r ? real(r.root) : null; } catch { return null; }
}

function readExcluded(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }   // a missing file = no tick launched yet
}

function liveSessions(checkout, opts = {}) {
  const root = fs.realpathSync(checkout);                      // throws when unreadable: callers treat it as live
  const env = opts.env || process.env;
  const maxAge = (opts.maxAgeH == null ? 24 : opts.maxAgeH) * 3600;
  const now = (opts.now == null ? Date.now() : opts.now) / 1000;
  const skip = new Set([...(opts.exclude || [])]);
  for (const f of opts.excludeFiles || []) for (const s of readExcluded(f)) skip.add(s);
  const repo = repoOf(path.join(root, 'x'));
  const top = repo ? real(repo.root) : null;
  // Both sources, one record per session id (newest ts wins, the registry on a tie), then the live rule on the winner.
  const best = new Map();
  const take = (fileSid, r) => {
    const sid = typeof r.session_id === 'string' && r.session_id ? r.session_id : fileSid;
    const ts = typeof r.ts === 'number' ? r.ts : -Infinity;
    const cur = best.get(sid);
    if (!cur || ts >= cur.ts) best.set(sid, { sid, fileSid, ts, r });
  };
  for (const [n, r] of records(statusDir(env), '.event.json')) take(n, r);
  if (repo) for (const [n, r] of records(registryDir(repo), '.json')) take(n, r);
  const out = [];
  const me = ident();
  for (const { sid, fileSid, r } of best.values()) {
    if (skip.has(sid) || skip.has(fileSid)) continue;
    if (r.state === 'closed') continue;
    // shortcut: a record without a numeric ts counts as live (fail closed), a hand-edited one needs a manual delete.
    if (typeof r.ts === 'number' && now - r.ts > maxAge) continue;
    if (r.ident === me && Number.isInteger(r.claude_pid) && r.claude_pid > 0 && pidGone(r.claude_pid)) continue;
    const cwd = real(r.cwd);
    // The session's own checkout decides when known: a linked worktree nested inside the checkout is another checkout.
    const own = typeof r.toplevel === 'string' && r.toplevel ? real(r.toplevel) : localTop(r.cwd);
    if (top && own ? own !== top : !within(real(root), cwd)) continue;
    out.push({ session_id: sid, state: r.state, entrypoint: r.entrypoint || '', pane_id: r.pane_id || '', host: r.host || '', branch: r.branch || '', cwd });
  }
  return out;
}

function main(argv) {
  const o = { exclude: [], excludeFiles: [] };
  let checkout = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--exclude' || a === '--exclude-file' || a === '--max-age-h') {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      if (a === '--exclude') o.exclude.push(v);
      else if (a === '--exclude-file') o.excludeFiles.push(v);
      else { o.maxAgeH = Number(v); if (!Number.isFinite(o.maxAgeH) || o.maxAgeH < 0) throw new Error('bad --max-age-h'); }
    } else if (a.startsWith('--') || checkout !== null) throw new Error(`unexpected argument ${a}`);
    else checkout = a;
  }
  if (checkout === null) throw new Error('usage: live-sessions.js <checkout> [--exclude <sid>]... [--exclude-file <path>]... [--max-age-h N]');
  const live = liveSessions(checkout, o);
  for (const s of live) console.log([s.session_id, s.state, s.entrypoint || '-', s.pane_id || '-', s.host || '-', s.branch || '-', s.cwd].join(' '));
  return live.length ? 1 : 0;
}

module.exports = { liveSessions };
if (require.main === module) {
  let code = 2;
  try { code = main(process.argv.slice(2)); } catch (e) { console.error(`live-sessions: ${e.message}`); }
  process.exitCode = code;
}
