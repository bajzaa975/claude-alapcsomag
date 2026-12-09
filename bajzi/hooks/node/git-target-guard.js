'use strict';
// PreToolUse git target guard (pre-tool.js CHECKS row, Bash and PowerShell). Denies a state-changing git command
// (commit, merge, reset, checkout, ...) whose TARGET worktree has another live Claude session: the target comes from
// -C (cumulative), --git-dir/--work-tree, GIT_DIR/GIT_WORK_TREE (inline, exported earlier in the command, or in the hook
// env) and a `cd` earlier in the command, not from the pane's cwd alone. Live = lib/live-sessions.js over the
// per-checkout registry. Sub-agents carry the parent's session_id, so they are never a peer. Pattern guard, not a
// shell parser. Fails open: an unresolvable target, a throw or a missing session id allows. No off switch.
const fs = require('node:fs');
const path = require('node:path');
const { readInput, deny, runHook } = require('./lib/hook-io');
// Libs other than hook-io load inside runHook/check (F4): a partial install still fails open.
let rules;
let scan;
let live;
let gitIn;
let hostIn;
function loadLibs() {
  rules = require('./lib/secret-rules'); scan = require('./lib/shell-scan'); live = require('../../lib/live-sessions');
  const registry = require('./lib/checkout-registry'); gitIn = registry.git; hostIn = registry.hostName;
}

const RULE = 'git-target-guard';
const MAX_DEPTH = 4;
const CHANGING = new Set(['commit', 'merge', 'reset', 'checkout', 'switch', 'rebase', 'restore', 'stash', 'cherry-pick', 'revert', 'pull', 'clean', 'am', 'rm', 'mv', 'apply', 'branch', 'worktree']);
const GIT_VARS = /^(GIT_DIR|GIT_WORK_TREE)=(.*)$/;
// git global options that take a separate value (the `--opt=value` forms are one word).
const VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env']);

const abs = (base, p) => path.resolve(base, p);

// Every state-changing git invocation of cmd as { sub, dir, workTree, gitDir } (absolute paths or null). `st` carries the
// cwd and GIT_* values across segments (`cd x && git ..`, `export GIT_DIR=..; git ..`); a nested `bash -c` / `$(...)` body
// starts from a copy of it.
function invocations(cmd, st, depth = 0) {
  const out = [];
  if (typeof cmd !== 'string' || !cmd.trim() || depth > MAX_DEPTH) return out;
  for (const words of rules.segments(cmd)) {
    const c = scan.head(words);
    const lead = c ? words.slice(0, words.length - c.args.length - 1) : words;
    const inline = {};
    for (const w of lead) { const m = GIT_VARS.exec(w); if (m) inline[m[1]] = m[2]; }
    if (!c) { Object.assign(st.vars, inline); continue; }             // bare `GIT_DIR=x` assignments persist
    if (c.name === 'export') { for (const a of c.args) { const m = GIT_VARS.exec(a); if (m) st.vars[m[1]] = m[2]; } continue; }
    if (c.name === 'cd' || c.name === 'pushd' || c.name === 'set-location') {
      const t = c.args.find(a => !a.startsWith('-'));
      if (t && !/[$%`~]/.test(t)) st.cwd = abs(st.cwd, t);
      continue;
    }
    if (c.name === 'git') {
      const g = gitTarget(c.args, st, { ...st.vars, ...inline });
      if (g) out.push(g);
    }
    const inner = scan.nestedInner(c);
    if (inner) out.push(...invocations(inner, { cwd: st.cwd, vars: { ...st.vars, ...inline } }, depth + 1));
  }
  for (const body of scan.substitutions(cmd, false)) out.push(...invocations(body, { cwd: st.cwd, vars: { ...st.vars } }, depth + 1));
  return out;
}

function gitTarget(args, st, vars) {
  let dir = st.cwd;
  let gitDir = vars.GIT_DIR || null;
  let workTree = vars.GIT_WORK_TREE || null;
  let i = 0;
  for (; i < args.length && args[i].startsWith('-'); i++) {
    const a = args[i];
    const val = VALUE_OPTS.has(a) ? args[++i] : null;
    if (a === '-C' && val !== undefined && val !== null) dir = abs(dir, val);
    else if (a === '--git-dir' && val) gitDir = val;
    else if (a === '--work-tree' && val) workTree = val;
    else if (a.startsWith('--git-dir=')) gitDir = a.slice(10);
    else if (a.startsWith('--work-tree=')) workTree = a.slice(12);
  }
  const sub = args[i];
  if (!CHANGING.has(sub)) return null;
  const rest = args.slice(i + 1);
  if (sub === 'stash' && /^(list|show)$/.test(rest[0] || '')) return null;
  if (/^(?:clean|rm|mv)$/.test(sub) && rest.some(a => a === '--dry-run' || /^-[a-z]*n[a-z]*$/.test(a))) return null;
  if (sub === 'apply' && rest.some(a => /^--(check|stat|numstat|summary)$/.test(a))) return null;
  // shortcut: only the forced/delete forms of `branch` are checked (-d and -m/-c/-C of an unchecked name pass), see spec 6.7b.
  if (sub === 'branch' && !rest.some(a => /^-[a-zA-Z]*[fDM][a-zA-Z]*$/.test(a) || a === '--force' || a === '--delete')) return null;
  if (sub === 'worktree') {                                     // remove/move change the worktree named by the path argument
    if (!/^(?:remove|move)$/.test(rest[0] || '')) return null;
    const p = rest.slice(1).find(a => !a.startsWith('-'));
    return p ? { sub: `worktree ${rest[0]}`, dir: abs(dir, p), gitDir: null, workTree: null } : null;
  }
  return { sub, dir, gitDir: gitDir && abs(dir, gitDir), workTree: workTree && abs(dir, workTree) };
}

// `git rev-parse --show-toplevel` of dir with the GIT_* variables dropped (checkout-registry's git()); null when it is no checkout.
const toplevel = dir => gitIn(dir, ['rev-parse', '--show-toplevel']) || null;

// The checkouts one invocation changes: the work tree (explicit, else the cwd) and, for a given git dir, the repo owning it.
function targets(g) {
  const roots = [];
  if (g.workTree) roots.push(fs.existsSync(g.workTree) ? g.workTree : null);
  else roots.push(g.dir);
  if (g.gitDir && path.basename(g.gitDir) === '.git') roots.push(path.dirname(g.gitDir));
  const tops = new Set();
  for (const r of roots) {
    if (!r) continue;
    const t = toplevel(r) || (g.workTree === r ? r : null);          // an explicit work tree is a target even without a .git
    if (t) tops.add(t);
  }
  return [...tops];
}

function reasonFor(sub, top, peers) {
  const who = peers.slice(0, 3).map(p => `${String(p.session_id).slice(0, 8)} (pane ${p.pane_id || '-'}, host ${p.host || '-'}, branch ${p.branch || '-'})`).join('; ');
  return `git-target-guard: git ${sub} would change ${top}, where another live Claude session works: ${who}${peers.length > 3 ? ` and ${peers.length - 3} more` : ''}. Its uncommitted changes and branch are its own. Use your own worktree (git worktree add) or ask the owner.`;
}

function check(input, env = process.env) {
  if (!input || typeof input !== 'object' || !/^(?:Bash|PowerShell)$/.test(input.tool_name)) return null;
  const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : null;
  if (!ti || typeof ti.command !== 'string' || !/\bgit\b/.test(ti.command)) return null;
  if (typeof input.session_id !== 'string' || !input.session_id) return null;   // cannot tell itself from a peer
  loadLibs();
  const cwd = abs(typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd(), '.');
  const vars = {};
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE']) if (env[k]) vars[k] = env[k];
  for (const g of invocations(ti.command, { cwd, vars })) {
    for (const top of targets(g)) {
      let peers = [];
      // A glm/worker child runs under the parent's id (BAJZI_LOCK_OWNER); the night's ticks are listed in BAJZI_TICK_SIDS.
      const exclude = [input.session_id, ...(typeof env.BAJZI_LOCK_OWNER === 'string' && env.BAJZI_LOCK_OWNER ? [env.BAJZI_LOCK_OWNER] : [])];
      const excludeFiles = typeof env.BAJZI_TICK_SIDS === 'string' && env.BAJZI_TICK_SIDS ? [env.BAJZI_TICK_SIDS] : [];
      try { peers = live.liveSessions(top, { exclude, excludeFiles, env }); } catch { continue; }   // unreadable: fail open
      // One pane = one live claude process: earlier sessions of the caller's own pane (ended by /clear) are not peers, unless the
      // record names another host (status records carry no host, so an empty host counts as this host): pane_id is just the
      // inherited ORCH_PANE_ID, which another host's live record may share.
      if (env.ORCH_PANE_ID) { const host = hostIn(env); peers = peers.filter(p => !(p.pane_id === env.ORCH_PANE_ID && (!p.host || p.host === host))); }
      if (peers.length) return { kind: 'deny', rule: RULE, reason: reasonFor(g.sub, top, peers) };
    }
  }
  return null;
}

function main() {
  runHook(RULE, () => {
    const d = check(readInput());
    if (d) deny(d.reason, d.rule);
  });
}

if (require.main === module) main();

module.exports = { check, invocations, reasonFor };
