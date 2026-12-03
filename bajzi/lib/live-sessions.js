'use strict';
// Which Claude sessions are live in a checkout, from the status records session-signal.js writes
// (<statusDir>/<session_id>.event.json). Used by the night watcher before it restores or removes
// anything: a live session there means the changes may be its own work.
// CLI: node live-sessions.js <checkout> [--exclude <sid>]... [--exclude-file <path>]... [--max-age-h N]
// prints `<sid> <state> <entrypoint> <pane_id|-> <cwd>` per live session; exit 0 none live, 1 some
// live, 2 error (callers treat 2 as live). pid liveness is never used: the recorded ppid is a transient shell.
const fs = require('node:fs');
const path = require('node:path');
const { statusDir } = require('../hooks/node/lib/session-status');

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (root, p) => { const r = path.relative(root, p); return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)); };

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
  const dir = statusDir(env);
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.event.json')) continue;
    let r;
    try { r = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { continue; }
    if (!r || typeof r !== 'object' || typeof r.cwd !== 'string' || !r.cwd) continue;
    const sid = typeof r.session_id === 'string' && r.session_id ? r.session_id : n.slice(0, -'.event.json'.length);
    if (skip.has(sid) || skip.has(n.slice(0, -'.event.json'.length))) continue;
    if (r.state === 'closed') continue;
    // shortcut: a record without a numeric ts counts as live (fail closed), a hand-edited one needs a manual delete.
    if (typeof r.ts === 'number' && now - r.ts > maxAge) continue;
    if (!inside(root, real(r.cwd))) continue;
    out.push({ session_id: sid, state: r.state, entrypoint: r.entrypoint || '', pane_id: r.pane_id || '', cwd: real(r.cwd) });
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
  for (const s of live) console.log([s.session_id, s.state, s.entrypoint || '-', s.pane_id || '-', s.cwd].join(' '));
  return live.length ? 1 : 0;
}

module.exports = { liveSessions };
if (require.main === module) {
  let code = 2;
  try { code = main(process.argv.slice(2)); } catch (e) { console.error(`live-sessions: ${e.message}`); }
  process.exitCode = code;
}
