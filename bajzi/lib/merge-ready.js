'use strict';
// `FC merge-ready <stem>`: read-only readiness report from the evidence pack. Exit 0 = `merge-ready: yes`, 2 = `merge-ready: no` + reasons.
// Its only gh calls are the read-only `gh pr checks` / `gh pr view` (live CI); it never sets labels, never merges. Interface points run the plan's test command on this tree and in a temporary
// worktree of the other branch (local branch only, fetched read-only first; anything unverifiable fails closed).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const E = require('./evidence');

const readText = (p) => { try { return fs.readFileSync(p, 'utf8').replace(/^﻿/, ''); } catch { return ''; } };
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60000 });
const BRANCH = /^[A-Za-z0-9][\w./-]*$/;

// Every plan file of the stem (runtime/plans first), like plan-check, harmOf and needsCrossReview.
function plans(cwd, stem) {
  return ['runtime/plans', 'docs/superpowers/plans'].map((d) => readText(path.join(cwd, d, `${stem}.md`))).filter(Boolean);
}

function checkPoint(cwd, pt) {
  const t = (s) => `${pt.name}: ${s}`;
  if (!pt.ok) return t(`malformed Interfaces line "${pt.raw}" (want <name>: <test command> @ <other-branch>)`);
  const b = pt.branch;
  if (!BRANCH.test(b)) return t(`unverified (bad branch name ${b})`);
  if (git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]).status !== 0) return t(`unverified (${b} is not available locally)`);
  const remotes = (git(cwd, ['remote']).stdout || '').split(/\s+/).filter(Boolean);
  const remote = remotes.includes('origin') ? 'origin' : remotes[0];
  if (!remote) return t(`unverified (no remote to fetch ${b} from)`);
  if (git(cwd, ['fetch', '--quiet', remote, b]).status !== 0) return t(`unverified (fetch of ${remote} ${b} failed)`);
  if (git(cwd, ['merge-base', '--is-ancestor', 'FETCH_HEAD', `refs/heads/${b}`]).status !== 0) return t(`unverified (local ${b} is behind ${remote})`);
  const exec = (dir) => spawnSync(pt.cmd, { cwd: dir, shell: true, encoding: 'utf8', timeout: 600000 }).status === 0;
  if (!exec(cwd)) return t('test failed on this branch');
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-mr-'));
  let added = false;
  try {
    added = git(cwd, ['worktree', 'add', '--detach', wt, `refs/heads/${b}`]).status === 0;
    if (!added) return t(`unverified (worktree of ${b} failed)`);
    if (!exec(wt)) return t(`test failed on ${b}`);
    return null;
  } finally {
    if (added) git(cwd, ['worktree', 'remove', '--force', wt]);
    fs.rmSync(wt, { recursive: true, force: true });
  }
}

function run(cwd, args) {
  const [stem] = args;
  if (!stem || args.length > 1 || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(stem)) throw new Error('usage: merge-ready <stem>');
  const no = (...r) => ({ out: `merge-ready: no\n${r.join('\n')}\n`, code: 2 });
  const pack = readText(path.join(cwd, 'runtime', 'evidence', `${stem}.md`));
  if (!pack) return no(`no evidence pack runtime/evidence/${stem}.md (run FC evidence ${stem})`);
  const head = (git(cwd, ['rev-parse', 'HEAD']).stdout || '').trim();
  if ((pack.match(/^tip:[ \t]*(\S+)/m) || [])[1] !== head) return { out: 'merge-ready: no (stale evidence)\n', code: 2 };
  const why = [];
  const ci = (pack.match(/^CI:[ \t]*(.*?)\s*$/m) || [])[1];
  if (ci !== 'passing' && ci !== 'none') why.push(`CI is not green: ${ci || 'missing'}`);
  const live = E.ci(cwd); // the pack may predate the PR or its checks: look again, same tip
  if (live !== 'passing' && live !== 'none') why.push(`CI (gh pr checks now) is not green: ${live}`);
  if (/^gate: stale/m.test(pack)) why.push('gate log is stale (older than the HEAD commit): re-run the gate and FC evidence (stale gate)');
  if (!/^findings: \S+ · CLEAN$/m.test(pack)) why.push(`latest sprint review is not CLEAN: ${(pack.match(/^findings:[ \t]*(.*)$/m) || [0, 'missing'])[1]}`);
  const rows = pack.split('\n').filter((l) => /^\| \S+-t\d+ \|/.test(l));
  const bad = rows.filter((l) => !/\| pass \|$/.test(l.trim()));
  if (!rows.length || bad.length) why.push(`acceptance not all pass (${rows.length ? bad.map((l) => l.split('|')[1].trim()).join(', ') : 'no rows'})`);
  try {
    const { union, base } = E.load(cwd, stem);
    const out = E.outsideFiles(cwd, base, union);
    if (out.length) why.push(`diff outside the slices' files: ${out.join(', ')}`);
  } catch (e) { why.push(`diff check failed: ${e.message}`); }
  const texts = plans(cwd, stem);
  const limits = [...new Set(texts.flatMap((t) => [...((t.match(/^Four limits:[ \t]*(.*)$/m) || [0, ''])[1]).matchAll(/(money|keys|deletion|outside party)[ \t:=-]*yes\b/gi)].map((m) => m[1].toLowerCase())))];
  if (limits.length) why.push(`four-limits item marked yes: ${limits.join(', ')} (the owner decides)`);
  if (E.needsCrossReview(cwd, stem) && !fs.existsSync(path.join(cwd, 'runtime', 'findings', `${stem}-cross.md`))) why.push(`cross-review missing: runtime/findings/${stem}-cross.md`);
  const pts = [...new Set(texts.flatMap((t) => [...t.matchAll(/^Interfaces:[ \t]*(.*?)\s*$/gm)].map((m) => m[1])))].map((raw) => {
    const x = raw.match(/^([^:@]+?):[ \t]*(.+?)[ \t]+@[ \t]*(\S+)$/);
    return x ? { ok: true, name: x[1].trim(), cmd: x[2], branch: x[3], raw } : { ok: false, name: 'interface', raw };
  });
  const lines = pts.length ? [] : ['interfaces: none'];
  for (const pt of pts) { const r = checkPoint(cwd, pt); if (r) why.push(`interface ${r}`); else lines.push(`interface ${pt.name}: passed on both sides`); }
  return why.length ? { out: `merge-ready: no\n${why.join('\n')}\n`, code: 2 } : { out: `merge-ready: yes\n${lines.join('\n')}\n`, code: 0 };
}

module.exports = { run };
