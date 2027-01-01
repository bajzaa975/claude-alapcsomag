'use strict';
// Per-checkout session registry (spec §6.5): <git common dir>/bajzi/sessions/<session_id>.json, shared by every
// worktree and by every pane on the checkout whatever its home dir (Windows and WSL panes see the same file).
// Written by session-signal.js, read by lib/live-sessions.js and external tools. Nothing here throws.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { repoOf } = require('../file-lock');
const { ident, claudePid } = require('./proc');

const GIT_MS = 2000;
const TMP_OR_JSON = /^[A-Za-z0-9_-]{1,128}\.json(?:\.\d+\.[0-9a-f]+\.tmp)?$/;

// One spelling for a path across OSes: `/mnt/e/a`, `E:/a`, `E:\a` and `\\wsl$\<distro>\mnt\e\a` -> `e:/a`;
// other paths keep their form with forward slashes, no trailing slash.
function normPath(p) {
  let s = String(p).replace(/\\/g, '/').replace(/^\/\/wsl(?:\$|\.localhost)\/[^/]+(?=\/|$)/i, '');
  const drv = /^([A-Za-z]):(?:\/(.*))?$/.exec(s) || /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(s);
  if (drv) return `${drv[1].toLowerCase()}:${path.posix.normalize(`/${drv[2] || ''}`).replace(/\/+$/, '')}`;
  s = path.posix.normalize(s || '/');
  return s.length > 1 ? s.replace(/\/+$/, '') : s;
}

// Is path p the root or inside it, by normPath spelling (path-boundary safe).
const within = (root, p) => { const r = normPath(root), q = normPath(p); return q === r || q.startsWith(r.endsWith('/') ? r : `${r}/`); };

const registryDir = repo => path.join(repo.common, 'bajzi', 'sessions');
const hostName = env => (env && env.WSL_DISTRO_NAME ? `wsl:${env.WSL_DISTRO_NAME}` : os.hostname());

function git(cwd, args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_') && /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)$/.test(k)) delete env[k];
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout: GIT_MS, windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : '';
}

// Writes the session's record into its checkout's registry; false when cwd is no git checkout or the write failed.
function writeRecord(ss, { id, state, cwd, env, nowMs, prune }) {
  try {
    if (!cwd) return false;
    const repo = repoOf(path.join(cwd, 'x'));
    if (!repo) return false;
    const dir = registryDir(repo);
    const toplevel = git(cwd, ['rev-parse', '--show-toplevel']) || repo.root;
    const written = ss.writeJson(dir, `${id}.json`, {
      v: 1, session_id: id, state, host: hostName(env), toplevel, branch: git(cwd, ['branch', '--show-current']),
      cwd, pane_id: env.ORCH_PANE_ID || '', entrypoint: env.CLAUDE_CODE_ENTRYPOINT || '', ts: Math.floor(nowMs / 1000),
      ...claudePid(env), ident: ident(),
    });
    // Publish first: a slow cleanup can outlast the SessionStart hook.
    try { if (prune) prune(dir, nowMs); } catch { /* the next SessionStart retries */ }
    return written;
  } catch { return false; }
}

// Deletes record files (and tmp files a killed writer left) whose mtime is older than maxAgeMs; returns how many.
function pruneDir(dir, maxAgeMs, nowMs) {
  let n = 0;
  let names;
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    if (!TMP_OR_JSON.test(name)) continue;
    try {
      const p = path.join(dir, name);
      const st = fs.lstatSync(p);
      if (st.isFile() && nowMs - st.mtimeMs > maxAgeMs) { fs.unlinkSync(p); n++; }
    } catch { /* vanished: the next SessionStart retries */ }
  }
  return n;
}

module.exports = { normPath, within, registryDir, hostName, git, writeRecord, pruneDir, repoOf };
