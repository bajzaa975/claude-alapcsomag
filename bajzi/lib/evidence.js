'use strict';
// `FC evidence <stem> [--gate <gate-log>]`: the PR-body evidence pack, runtime/evidence/<stem>.md.
// Read-only gh (`gh pr checks`) only. Exit: 0 ok, 2 invalid input / cross-review MISSING / CI unknown, 3 STOP (files outside the slices).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const F = require('./findings');
const C = require('./critic');

const readText = (p) => { try { return fs.readFileSync(p, 'utf8').replace(/^﻿/, ''); } catch { return ''; } };
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 30 });
const gitOut = (cwd, args) => { const r = git(cwd, args); return r.status === 0 ? r.stdout : null; };
const fwd = (p) => p.replace(/\\/g, '/');
const MONEY_TAGS = ['money', 'migration', 'auth', 'delete'];

function isJoint(cwd) {
  try { if (JSON.parse(readText(path.join(cwd, '.claude', 'project-profile.json')) || '{}').joint === true) return true; } catch { /* unreadable = not set */ }
  const g = gitOut(cwd, ['rev-parse', '--git-dir']);
  return !!g && fs.existsSync(path.join(path.resolve(cwd, g.trim()), 'bajzi-task-files.json'));
}

// Fail closed: deletion, any unrecognised harm value, or a plan-v1 plan with no harm: line counts as a second-review plan.
function harmNeedsSecond(cwd, stem) {
  for (const f of ['runtime/plans', 'docs/superpowers/plans'].map((d) => path.join(cwd, d, `${stem}.md`)).filter((p) => fs.existsSync(p))) {
    const text = readText(f);
    const vals = [...text.matchAll(/^harm:[ \t]*(.*?)\s*$/gm)].map((m) => m[1]);
    if (!vals.length) { if (/^standard:[ \t]*plan-v1[ \t]*\r?$/m.test(text)) return true; continue; }
    const tags = vals.join(' ').toLowerCase().split(/[\s,;]+/).filter(Boolean);
    if (!tags.length || tags.some((t) => MONEY_TAGS.includes(t) || (t !== 'none' && !C.HARM_TAGS.includes(t)))) return true;
  }
  return false;
}
const needsCrossReview = (cwd, stem) => isJoint(cwd) && harmNeedsSecond(cwd, stem);

function gateCounts(text) {
  let pass = 0; let fail = 0; let seen = false;
  for (const m of text.matchAll(/^# (pass|fail) (\d+)\s*$/gm)) { seen = true; if (m[1] === 'pass') pass += +m[2]; else fail += +m[2]; }
  return seen ? { pass, fail } : null;
}

function ci(cwd) {
  const r = spawnSync('gh', ['pr', 'checks'], { cwd, encoding: 'utf8', timeout: 30000 });
  if (r.error || r.status === null) return 'unknown';
  const out = `${r.stdout}\n${r.stderr}`;
  if (r.status !== 0 && /no pull requests found|no checks reported/i.test(out)) return 'none';
  const states = r.stdout.split(/\r?\n/).filter(Boolean).map((l) => (l.split('\t')[1] || '').toLowerCase());
  if (states.some((s) => /fail|error|cancel/.test(s))) return 'failing';
  if (states.some((s) => /pend|queue|progress|waiting/.test(s))) return 'pending';
  return r.status === 0 && states.length ? 'passing' : 'unknown';
}

const entries = (s) => (s || '').split(',').map((x) => x.trim().replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean);
function matcher(e) {
  if (!/[*?]/.test(e)) { const d = e.replace(/\/+$/, ''); return (f) => f === d || f.startsWith(`${d}/`); }
  const re = new RegExp(`^${e.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '(?:.*/)?')}$`);
  return (f) => re.test(f);
}
// Release-commit exemption: names of this repo; elsewhere they do not match and the check fails closed.
const RELEASE = (f) => f === 'README.md' || f === 'CHANGELOG.md' || f === 'docs/bajzi-package-spec.md' || /(^|\/)(plugin|marketplace)\.json$/.test(f);

function outsideFiles(cwd, base, union) {
  const tests = [...union].map(matcher);
  const diff = (gitOut(cwd, ['diff', '--name-only', `${base}...HEAD`]) || '').split(/\r?\n/).filter(Boolean);
  const cand = diff.filter((f) => !tests.some((t) => t(f)));
  if (!cand.length) return [];
  // per commit of base..HEAD (a merge: --cc = only what the merge itself edits); a release-only commit never makes a file outside
  const touch = new Map();
  for (const sha of (gitOut(cwd, ['rev-list', `${base}..HEAD`]) || '').split(/\s+/).filter(Boolean)) {
    const files = (gitOut(cwd, ['diff-tree', '--cc', '--no-commit-id', '--name-only', '-r', sha]) || '').split(/\r?\n/).filter(Boolean);
    const releaseOnly = files.every(RELEASE);
    for (const f of files) touch.set(f, (touch.get(f) || false) || !releaseOnly);
  }
  return cand.filter((f) => !RELEASE(f) || touch.get(f) !== false);
}

// Slices, files union and base of a plan; shared with merge-ready (one diff check).
function load(cwd, stem) {
  const sdir = path.join(cwd, 'runtime', 'slices');
  const ids = C.sliceIds(cwd, stem).sort((a, b) => +a.split('-t').pop() - +b.split('-t').pop());
  if (!ids.length) throw new Error(`no runtime/slices/${stem}-t<N>.md`);
  const slices = ids.map((id) => {
    const t = readText(path.join(sdir, `${id}.md`));
    const f = (k) => ((t.match(new RegExp(`^${k}:[ \\t]*(.*?)\\s*$`, 'mi')) || [])[1] || '');
    return { id, files: f('files'), acceptance: f('acceptance'), test: f('test') };
  });
  const union = new Set(slices.flatMap((s) => entries(s.files)));

  let base = 'main';
  for (const p of ['runtime/plans', 'docs/superpowers/plans']) {
    const m = readText(path.join(cwd, p, `${stem}.md`)).match(/^Base:[ \t]*(\S+)/m);
    if (m) { base = m[1]; break; }
  }
  if (gitOut(cwd, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]) === null) throw new Error(`base ref not found: ${base}`);
  return { slices, union, base };
}

function run(cwd, args) {
  const [stem, ...rest] = args;
  if (!stem || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(stem)) throw new Error('usage: evidence <stem> [--gate <gate-log>]');
  let gate = null;
  if (rest.length) { if (rest[0] !== '--gate' || !rest[1] || rest.length > 2) throw new Error('usage: evidence <stem> [--gate <gate-log>]'); gate = rest[1]; }
  const { slices, union, base } = load(cwd, stem);
  const tip = (gitOut(cwd, ['rev-parse', 'HEAD']) || '').trim();

  const L = [`# Evidence · ${stem}`, `tip: ${tip}`, `base: ${base}`];
  const state = ci(cwd);
  L.push(state === 'unknown' ? 'CI: unknown (not ready)' : `CI: ${state}`);
  let counts = null;
  if (gate && fs.existsSync(gate)) {
    counts = gateCounts(readText(gate));
    L.push(`gate: ${counts ? `pass ${counts.pass} · fail ${counts.fail}` : 'no counts found'}`,
      `gate-log: ${fwd(gate)} (modified ${fs.statSync(gate).mtime.toISOString()})`);
  } else L.push('gate: not run');

  let latest = null;
  for (let n = 3; n >= 1 && !latest; n--) if (fs.existsSync(path.join(cwd, 'runtime', 'findings', `${stem}-r${n}.md`))) latest = `runtime/findings/${stem}-r${n}.md`;
  if (latest) {
    const text = readText(path.join(cwd, latest)).replace(/^(\s*# Findings · \S+ · round )3\b/, '$12');
    const v = F.validate(text);
    L.push(`findings: ${latest} · ${v.ok ? v.doc.header.verdict : 'invalid'}`);
  } else L.push('findings: none');

  const cross = `runtime/findings/${stem}-cross.md`;
  let code = 0;
  if (needsCrossReview(cwd, stem)) {
    if (fs.existsSync(path.join(cwd, cross))) L.push(`cross-review: ${cross}`);
    else { L.push('cross-review: MISSING'); code = 2; }
  } else L.push('cross-review: not required');
  if (state === 'unknown') code = 2;

  const verdict = counts ? (counts.fail === 0 ? 'pass' : 'fail') : 'unknown';
  L.push('', '| slice | acceptance | test | result |', '| --- | --- | --- | --- |',
    ...slices.map((s) => `| ${s.id} | ${s.acceptance.replace(/\|/g, '\\|')} | ${s.test.replace(/\|/g, '\\|')} | ${verdict} |`));

  const out = outsideFiles(cwd, base, union);
  L.push('', out.length ? `diff: STOP, ${out.length} file(s) outside the slices' files:` : 'diff: within the slices\' files:', ...out.map((f) => `- ${f}`));
  if (out.length) code = 3;

  fs.mkdirSync(path.join(cwd, 'runtime', 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'runtime', 'evidence', `${stem}.md`), `${L.join('\n')}\n`);
  return { out: `evidence: runtime/evidence/${stem}.md\n${L.filter((l) => /^(CI|gate|cross-review|diff):/.test(l)).join('\n')}\n`, code };
}

module.exports = { run, load, outsideFiles, isJoint, needsCrossReview };
