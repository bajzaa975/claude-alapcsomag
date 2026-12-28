#!/usr/bin/env node
'use strict';
// The deterministic half of /bajzi:implement|review|fix|debt.
// The skills tell the model WHEN to call this; every routing, cap and round decision is made
// here, on files, so it is testable without a model (bajzi/skills/mode/tests/mode.sh case 16).
// Paths are relative to the cwd (the target repo) and printed with forward slashes. Exit codes:
// 0 ok, 1 unexpected error (a Node crash), 2 usage or invalid input, 3 STOP (round cap),
// 4 DEBT CAP HIT (the D6 cap, an unreadable debt.md, or a debt.md merge refused), 5 CRITIC MISSING
// (slice <stem>-t<N> / sprint <stem> in an M/L repo, or in any repo for a harm plan, without a ready
// runtime/critic/<stem>.md; `slice` skips that gate when runtime/findings/<id>-r1.md is a valid round-1 findings file
// of that slice).
// Slice ids and log class names must match ID_RE (they become paths and TSV fields).
//
//   slice <id>                     runtime/slices/<id>.md -> the agent to dispatch; `test: none`
//                                  prints `test: skip` (the skills run no test); id `debt` is reserved
//   evidence <stem> [--gate <log>] writes runtime/evidence/<stem>.md (PR-body pack: CI, gate counts, findings verdict, acceptance table, diff check);
//                                  exit 3 on files outside the slices' `files:`, exit 2 on a missing cross-review, CI unknown or bad input
//   merge-ready <stem>             read-only report from the evidence pack: `merge-ready: yes` (exit 0) or `no` + one reason per failed condition (exit 2); never merges or labels
//   effort <id> fix                the fixer's effort: `high` for Tier 1, unknown or missing slices, else `medium`
//   report-check <report-file>     prints the fixer report's `CAVEAT:` lines (`caveats: none` | `caveats: <n>`); exit 2 when it has none
//   decisions <findings-file>      lists the open `needs_decision:` findings (`<id> · <location> · <choice>`), or `decisions: none`
//   directive <findings-file> <Fn> "<text>"   writes (replaces) `directive: <text>` on Fn in the .fixer.md copy
//   effort <id> <1|2>              the reviewer's effort: `medium` when the slice file has tier lines that are all 2 or 3,
//                                  else `xhigh` (round 1) / `high` (round 2); never fails on a malformed slice file
//   preflight <id>                 optional `changes:` literals -> tracked files outside `files:` that still hold them
//                                  (git grep -w -F; report only, exit 0)
//   (preflight also prints `preflight: no lifecycle: field (M/L slice)` for a tier 1/2 slice without `lifecycle:` when
//    .claude/project-profile.json size is M or L)
//   ledger <stem>                  appends the sprint's metrics + cost line to runtime/ledger.jsonl (a repeat replaces it)
//   ledger escaped <stem> "<text>" appends an escaped-bug line; ledger report prints raw rows, then `savings (estimate)`
//   critic-model                   the plan critic's model alias (profile plan_critic_model, default fable; invalid -> exit 2)
//   critic-slices <stem>           exit 2 when no runtime/slices/<stem>-t<N>.md exists (cut the slices first)
//   critic-check <stem>            validates runtime/critic/<stem>.md (limits, slice ids, confidence); exit 2 lists errors
//   critic-ready <stem>            exit 0 when the critic file is valid and fully triaged (or `skipped: <reason>`), else 5;
//                                  a harm plan (tier 1 slice / harm: tag) also needs a matching Fable approve verdict, in any repo size
//   task-draft <slice-id>          runtime/slices/<id>.md -> runtime/task-drafts/<id>.md (joint-task issue body; exit 2 on file overlap, a secret or a slice without a files: line; sends nothing)
//   plan-check <stem>              plan-v1 plan: exit 2 naming each missing field; no marker = legacy, exit 0
//   harm <stem>                    `harm: <why>` when the plan is a harm plan (tier 1 slice, harm: tag), else `harm: none`
//   plan-hash <stem>               sha256 of the plan file + its slice files (the verdict's plan-sha256)
//   verdict-next <stem>            the Fable verdict round to run (n+1 after an approve whose plan changed, no cap); exit 2 "fix the plan first", exit 3 owner (two `changes` in a row, plan unchanged since the second);
//                                  `approved: ...` when the highest verdict already approves the current plan
//   validate <findings-file>       verdict + counts by severity (test gaps last); name must match slice/round
//   sprint <stem>                  runtime/slices/<stem>-t<N>.md -> runtime/slices/<stem>.md (lowest tier,
//                                  union files, joined acceptance, distinct tests); prints `slice:` and the
//                                  `range: <base>..<tip>` from the oldest `<stem>-t<N>: implement` commit
//   copy fixer <findings|debt>     writes <file>.fixer.md; a round-2 file, an r1 whose slice already has an r2, or
//                                  an r1 whose range shares a commit with a capped slice's reviewed range -> STOP (exit 3)
//   copy fixer <slice>-r2.md --amy <32 hex>   round 3 on an Amy authorisation (bus message id, checked by the
//                                  amy-gate hook): single use, appended to runtime/findings/amy-round3.log
//   copy fixer <slice>-r{1,2}.md --owner <32 hex>   owner card for a capped twin (r1) or round 3 (r2), same ledger
//                                  (`<ISO>\t<slice>\t<id>`); an r3 file, an existing -r3.md or a used id -> exit 3
//   copy blind                     writes debt.blind.md (severity-stripped, D7)
//   brief review <slice> <1|2> <base>..<tip>   writes the full diff to runtime/briefs/<slice>-r<n>.diff
//                                  and the reviewer brief (paths, not contents); prints its path;
//                                  round 1 when <slice>-r2.md exists -> STOP (exit 3)
//   brief calibrate                writes the --calibrate brief (GRAPH opt-out line, guard R1)
//   close <slice>                  D4 on r1 + r2 + r1.report.md -> needs-owner.md FIRST, then debt.md, then D6
//   gaps <findings-file>           open test-gap findings -> runtime/findings/test-gaps.md (once per id)
//   check                          D6 debt cap: exit 4 on hit
//   drain <review-file>            drops resolved debt entries, new ones -> needs-owner.md
//   calibrate <rerate-file>        writes blind_severity; only disagreements -> needs-owner.md
//   log <class> <subagent> <brief-file> <allow|deny>   one R4 TSV line to runtime/dispatch-sizes.log;
//                                  an allow writes nothing while the dispatch guard's gate is open

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const F = require('./findings');

const DIR = 'runtime/findings';
const BRIEFS = 'runtime/briefs';
const at = (name) => path.posix.join(DIR, name);
const fwd = (p) => p.replace(/\\/g, '/');
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const BRIEF_MAX = 24000; // under dispatch-guard.sh R3 (24576 chars), with margin
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
// `<ISO>\t<slice>\t<id>\t<kind>` in the findings folder. Legacy rows were all Amy authorisations.
const kindOf = (r) => r[3] || 'amy';
const ledgerOf = (file) => path.join(path.dirname(file), 'amy-round3.log');
const ledgerRows = (file) => read(ledgerOf(file)).split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'));
// The round cap also holds across slice ids: a capped slice Y (its -r2.md exists) blocks a candidate file X when the commits of Y's range
// (git rev-list Yb..Yt) and the commits of X's range (git rev-list B..T) share at least one commit. Read from files + git at check
// time, no log. A Y with a missing/unparseable range or an unresolvable sha is skipped (stale gitignored files must not block every fix).
// ponytail: a rebase/amend makes Y's shas unreachable and Y is skipped; history rewrite is already a forbidden zone.
function cappedTwin(file, doc, pred = () => true) {
  const dir = path.dirname(file);
  const ends = (t) => { const m = /^range:[ \t]*(\S+?)\.\.\.?(\S+)[ \t]*$/m.exec(t); return m ? [m[1], m[2]] : null; };
  const sha = (r) => { try { return execFileSync('git', ['rev-parse', '--verify', '--quiet', `${r}^{commit}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  const commits = (b, t) => { try { return execFileSync('git', ['rev-list', `${b}..${t}`], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch { return []; } };
  const mine = ends(read(file));
  const b = mine && sha(mine[0]);
  const xt = mine && sha(mine[1]);
  if (!b || !xt || !fs.existsSync(dir)) return null;
  const xs = new Set(commits(b, xt));
  for (const f of fs.readdirSync(dir).sort()) {
    const m = /^(.+)-r2\.md$/.exec(f);
    if (!m || m[1] === 'debt' || m[1] === doc.slice || !pred(m[1])) continue;
    const y = ends(read(path.join(dir, f)));
    const yb = y && sha(y[0]);
    const yt = y && sha(y[1]);
    if (yb && yt && commits(yb, yt).some((c) => xs.has(c))) return m[1];
  }
  return null;
}
const today = () => new Date().toISOString().slice(0, 10);

function die(code, msg) { process.stderr.write(`${msg}\n`); process.exit(code); }
function mustRead(p) { if (!fs.existsSync(p)) die(2, `missing file: ${p}`); return read(p); }
function checkId(id, what = 'slice id') {
  if (!ID_RE.test(id || '')) die(2, `bad ${what}: ${JSON.stringify(id)} (must match ${ID_RE.source})`);
}
// R2-M1: `files:` is the implementer's write scope, so it never names a control-plane path.
const FORBIDDEN_PREFIX = ['runtime/', '.githooks/', '.claude/', '.git/'];
function checkFiles(p, files) {
  for (const raw of files.split(',')) {
    const f = raw.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').toLowerCase();
    if (!f) continue;
    const base = f.split('/').pop();
    let why = '';
    if (f.startsWith('/') || /^[a-z]:/.test(f)) why = 'absolute path';
    else if (f.split('/').includes('..')) why = '".." segment';
    else if (FORBIDDEN_PREFIX.some((x) => f === x.slice(0, -1) || f.startsWith(x))) why = 'control-plane directory';
    else if (/^settings.*\.json$/.test(base) || base === 'hooks.json') why = 'settings/hooks file';
    if (why) die(2, `${p}: files: refused ${JSON.stringify(raw.trim())} (${why}); a slice may not touch it`);
  }
}
function git(args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { return die(2, `git ${args.join(' ')} failed: ${String(e.stderr || e.message).trim()}`); }
}
const sha = (rev) => git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim();
function mustParse(text, what) {
  const v = F.validate(text);
  if (!v.ok) die(2, `invalid ${what}: ${v.errors.join('; ')}`);
  return v.doc;
}

// An append-only list under runtime/findings: one line per entry; an entry whose key is already
// present is never added twice. Returns the number of lines added.
function appendUnique(name, title, lines, key = (l) => l) {
  if (!lines.length) return 0;
  const p = at(name);
  let text = read(p) || `${title}\n\n`;
  if (!text.endsWith('\n')) text += '\n';
  const have = new Set(text.split(/\r?\n/).map(key));
  let n = 0;
  for (const l of lines) {
    if (have.has(key(l))) continue;
    have.add(key(l));
    text += `${l}\n`;
    n++;
  }
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(p, text);
  return n;
}
// needs-owner.md: one line per decision; an identical line is never added twice.
const toOwner = (lines) => appendUnique('needs-owner.md', '# Needs owner', lines);
// test-gaps.md: missing or weak tests, listed for the owner, never fixed or parked. Idempotent per key: `<slice>/<id>` for gaps,
// the whole line for drain (drain ids restart each drain).
const toGaps = (slice, findings, byLine = false) => appendUnique('test-gaps.md', '# Test gaps',
  findings.map((f) => `- ${slice}/${f.id} · ${f.location} · ${f.finding} · ${f.test}`), byLine ? (l) => l : (l) => l.split(' · ')[0]);
const ownerLine = (id, f, rating, tail) => `- ${id} · ${f.location} · ${rating} · ${f.if_unfixed} · ${tail} · your call`;

function writeDebt(findings) {
  // mergeToDebt keeps each entry's own origin/parked (ids already carry "<origin>/").
  const text = F.mergeToDebt('', findings, { origin: 'debt', parked: today() });
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(at('debt.md'), text);
}

// runtime/slices/<id>.md -> {tier, files, acceptance, test, changes?}; exits 2 on a malformed file.
function readSlice(id) {
  checkId(id);
  const p = path.posix.join('runtime/slices', `${id}.md`);
  const lines = mustRead(p).split(/\r?\n/);
  if ((lines.find((l) => l.trim()) || '').trim() !== `# Slice · ${id}`) die(2, `${p}: title must be "# Slice · ${id}"`);
  const s = {};
  for (const l of lines) {
    const m = l.match(/^(tier|files|acceptance|test|changes):[ \t]*(.*)$/);
    if (m) s[m[1]] = m[2].trim();
    const lc = l.match(/^\s*lifecycle:[ \t]*(.*)$/);
    if (lc) (s.lifecycle = s.lifecycle || []).push(lc[1].trim());
  }
  if (s.lifecycle) s.lifecycle = s.lifecycle.filter((x) => x && !/^none$/i.test(x));
  for (const k of ['tier', 'files', 'acceptance', 'test']) if (!s[k]) die(2, `${p}: missing field: ${k}`);
  if (!['1', '2', '3'].includes(s.tier)) die(2, `${p}: tier must be 1, 2 or 3, got ${s.tier}`);
  checkFiles(p, s.files);
  return s;
}

// Exit 5 when an M/L repo (or any repo, for a harm plan) has no ready critic file for the plan stem; m = [_, stem] or null (not a plan slice id).
function criticGate(m) {
  if (!m) return;
  const C = require('./critic');
  const size = C.projectSize(process.cwd());
  // A non-harm plan-v1 plan skips the critic, so its field check runs here (critic S7), in every repo size.
  if (!C.harmOf(process.cwd(), m[1]).harm) { const pc = C.planCheck(process.cwd(), m[1]); if (pc.missing.length) die(2, `plan ${m[1]} is incomplete:\n${pc.missing.map((x) => `plan-check: missing field: ${x}`).join('\n')}`); }
  if (size !== 'M' && size !== 'L' && !C.harmOf(process.cwd(), m[1]).harm) return;
  const r = C.criticReady(process.cwd(), m[1]);
  if (!r.ok) die(5, `critic not ready for ${m[1]}: ${r.why}${r.verdict ? '' : ` (run /bajzi:critic ${m[1]})`}`);
}
// True only for a valid round-1 findings file of this slice (the `validate` rules). A leftover <id>-r1.md (ids are
// reused when a plan is re-cut, and runtime/ survives a branch switch) skips nothing.
const validR1 = (id) => {
  const v = F.validate(read(at(`${id}-r1.md`)));
  return v.ok && v.doc.slice === id && v.doc.round === 1;
};

const cmds = {
  slice(id) {
    if (!id) die(2, 'usage: slice <id>');
    checkId(id);
    if (id === 'debt') die(2, 'slice id "debt" is reserved for the debt drain (debt.md, debt-r2.md); rename the slice');
    // A fix round on an already reviewed slice doesn't need another plan check.
    if (!validR1(id)) criticGate(id.match(/^(.+)-t\d+$/));
    const s = readSlice(id);
    console.log(`agent: bajzi:${s.tier === '1' ? 'implementer-risk' : 'implementer'}\ntier: ${s.tier}\nfiles: ${s.files}\ntest: ${/^none$/i.test(s.test) ? 'skip' : s.test}
acceptance: ${s.acceptance}`);
  },

  async ledger(...args) {
    if (args[0] && args[0] !== 'report' && args[0] !== 'escaped') checkId(args[0], 'sprint stem');
    if (args[0] === 'escaped' && args[1]) checkId(args[1], 'sprint stem');
    try { process.stdout.write(await require('./ledger').run(process.cwd(), args)); } catch (e) { die(2, e.message); }
  },

  evidence(...args) {
    let r;
    try { r = require('./evidence').run(process.cwd(), args); } catch (e) { die(2, e.message); }
    process.stdout.write(r.out);
    if (r.code === 3) die(3, 'STOP: files outside the slices\' files: (listed in the pack)');
    if (r.code) die(r.code, 'evidence: not ready (see the pack)');
  },

  'merge-ready'(...args) {
    let r;
    try { r = require('./merge-ready').run(process.cwd(), args); } catch (e) { die(2, e.message); }
    process.stdout.write(r.out);
    if (r.code) process.exit(r.code);
  },

  effort(id, round) {
    checkId(id);
    if (!['1', '2', 'fix'].includes(round)) die(2, 'usage: effort <slice-id> <1|2|fix>');
    // Lenient on purpose (not readSlice): a missing or malformed file falls through to the Tier 1 values.
    const tiers = [];
    try {
      for (const l of read(path.posix.join('runtime/slices', `${id}.md`)).split(/\r?\n/)) { const m = l.match(/^tier:[ \t]*(\S*)/); if (m) tiers.push(m[1]); }
    } catch { /* unreadable = unknown */ }
    const low = tiers.length > 0 && tiers.every((x) => x === '2' || x === '3');
    console.log(low ? 'medium' : round === '1' ? 'xhigh' : 'high'); // fix: Tier 1/unknown high, else medium
  },

  'report-check'(file) {
    if (!file) die(2, 'usage: report-check <report-file>');
    const all = mustRead(file).split(/\r?\n/).map((l) => l.match(/^\s*(?:[-*]\s+)?(?:\*\*)?CAVEAT:(?:\*\*)?[ \t]*(.*)$/)).filter((m) => m && m[1].trim()).map((m) => m[1].trim());
    if (!all.length) die(2, `${file}: no "CAVEAT:" line (the fixer ends its report with CAVEAT: none or one CAVEAT: <text> per caveat)`);
    const real = all.filter((t) => !/^none$/i.test(t));
    console.log(real.length ? `caveats: ${real.length}\n${real.map((t) => `CAVEAT: ${t}`).join('\n')}` : 'caveats: none');
  },

  decisions(file) {
    if (!file) die(2, 'usage: decisions <findings-file>');
    const doc = mustParse(mustRead(file), file);
    const ds = doc.findings.filter((f) => f.needs_decision && f.status !== 'resolved' && f.severity !== F.TEST_GAP);
    console.log(ds.length ? ds.map((f) => `${f.id} · ${f.location} · ${f.needs_decision}`).join('\n') : 'decisions: none');
  },

  directive(file, id, text) {
    const one = String(text || '').replace(/\s+/g, ' ').trim();
    if (!file || !id || !one) die(2, 'usage: directive <findings-file> <Fn> "<text>"');
    mustParse(mustRead(file), file);
    const out = fwd(file).replace(/\.md$/, '.fixer.md');
    const lines = mustRead(out).split('\n');
    const start = lines.findIndex((l) => l.startsWith(`## ${id} · `));
    if (start < 0) die(2, `${out}: no finding ${id}`);
    let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
    if (end < 0) end = lines.length;
    const block = lines.slice(start, end).filter((l) => !/^directive:/.test(l));
    let last = block.length;
    while (last > 1 && !block[last - 1].trim()) last--;
    block.splice(last, 0, `directive: ${one}`);
    fs.writeFileSync(out, [...lines.slice(0, start), ...block, ...lines.slice(end)].join('\n'));
    console.log(out);
  },

  'critic-model'() {
    try { console.log(require('./critic').criticModel(process.cwd())); } catch (e) { die(2, e.message); }
  },

  'critic-slices'(stem) {
    checkId(stem, 'plan stem');
    if (!require('./critic').sliceIds(process.cwd(), stem).length) die(2, `no runtime/slices/${stem}-t<N>.md: cut the slices first`);
    console.log('critic-slices: ok');
  },

  'critic-check'(stem) {
    checkId(stem, 'plan stem');
    const C = require('./critic');
    const errors = C.criticCheck(mustRead(path.posix.join('runtime/critic', `${stem}.md`)), C.sliceIds(process.cwd(), stem));
    if (errors.length) die(2, errors.join('\n'));
    console.log('critic-check: ok');
  },

  'critic-ready'(stem) {
    checkId(stem, 'plan stem');
    const r = require('./critic').criticReady(process.cwd(), stem);
    if (!r.ok) die(5, `critic not ready for ${stem}: ${r.why}${r.verdict ? '' : ` (run /bajzi:critic ${stem})`}`);
    console.log(`critic-ready: ${r.why}`);
  },

  'task-draft'(id) {
    checkId(id);
    mustRead(path.posix.join('runtime/slices', `${id}.md`));
    const r = require('./task-draft').taskDraft(process.cwd(), id);
    if (!r.ok) die(2, `task-draft refused: ${r.why}`);
    console.log(`task-draft: ${fwd(path.relative(process.cwd(), r.out))}`);
    for (const t of r.todo) console.log(`TODO (owner): ${t}`);
  },
  'plan-check'(stem) {
    checkId(stem, 'plan stem');
    const r = require('./critic').planCheck(process.cwd(), stem);
    if (!r.found) die(2, `plan-check: no runtime/plans/${stem}.md or docs/superpowers/plans/${stem}.md`);
    if (r.legacy) return console.log('plan-check: legacy plan (no standard marker)');
    if (r.missing.length) die(2, r.missing.map((x) => `plan-check: missing field: ${x}`).join('\n'));
    console.log('plan-check: ok');
  },

  harm(stem) {
    checkId(stem, 'plan stem');
    const h = require('./critic').harmOf(process.cwd(), stem);
    console.log(h.harm ? h.why.replace(/^(?!harm: )/, 'harm: ') : 'harm: none');
  },

  'plan-hash'(stem) {
    checkId(stem, 'plan stem');
    console.log(require('./critic').planHash(process.cwd(), stem));
  },

  'verdict-next'(stem) {
    checkId(stem, 'plan stem');
    const r = require('./critic').verdictNext(process.cwd(), stem);
    if (r.refuse) die(r.code, r.why);
    console.log(r.approved ? `approved: verdict r${r.approved} matches the current plan` : String(r.round));
  },

  preflight(id) {
    if (!id) die(2, 'usage: preflight <slice-id>');
    const s = readSlice(id);
    if (s.lifecycle === undefined && ['1', '2'].includes(s.tier)) {
      const size = require('./critic').projectSize(process.cwd());
      if (size === 'M' || size === 'L') console.log('preflight: no lifecycle: field (M/L slice)');
    }
    const terms = [...new Set((s.changes || '').split(',').map((x) => x.trim()).filter((x) => x && !/^none$/i.test(x)))];
    if (!terms.length) return console.log('preflight: no changes: field, nothing checked');
    const norm = (f) => fwd(f.trim()).replace(/^(\.\/)+/, '');
    const own = new Set(s.files.split(',').map(norm).filter(Boolean));
    const hits = new Map();
    for (const term of terms) {
      let out = '';
      try {
        out = execFileSync('git', ['grep', '-l', '-I', '-F', '-w', '-e', term, '--'], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch (e) {
        if (e.status !== 1) return console.log('preflight: git grep failed, nothing checked'); // 1 = no match
      }
      for (const f of out.split('\n').filter(Boolean)) if (!own.has(f)) hits.set(f, [...(hits.get(f) || []), term]);
    }
    if (!hits.size) return console.log(`preflight: clean (${terms.length} literal(s), no reference outside files:)`);
    console.log(`preflight: ${hits.size} file(s) outside files: reference changed literals (report only: widen files: or proceed)`);
    for (const f of [...hits.keys()].sort()) console.log(`${f}: ${hits.get(f).join(', ')}`);
  },

  sprint(stem) {
    if (!stem) die(2, 'usage: sprint <stem>');
    checkId(stem, 'sprint stem');
    criticGate([null, stem]);
    const re = new RegExp(`^${stem}-t(\\d+)\\.md$`);
    const ids = (fs.existsSync('runtime/slices') ? fs.readdirSync('runtime/slices') : []).map((f) => f.match(re)).filter(Boolean)
      .sort((a, b) => Number(a[1]) - Number(b[1])).map((m) => m[0].slice(0, -3));
    if (!ids.length) die(2, `no slices runtime/slices/${stem}-t*.md`);
    const parts = ids.map((id) => ({ id, ...readSlice(id) }));
    const commits = git(['log', '--format=%H', '-E', `--grep=^${stem}-t[0-9]+: implement$`]).trim().split('\n').filter(Boolean);
    if (!commits.length) die(2, `no "${stem}-t<N>: implement" commit; nothing to review`);
    const base = sha(`${commits[commits.length - 1]}^`);
    const uniq = (xs) => [...new Set(xs)];
    // One combined line: whole-string duplicates dropped; 2+ commands each run in their own subshell, so a
    // cd/export/source in one cannot move or leak into the next, and no command is split or reordered.
    const raw = uniq(parts.map((x) => x.test).filter((t) => !/^(none|skip)$/i.test(t)));
    const tests = raw.length > 1 ? raw.map((x) => `( ${x} )`) : raw;
    fs.writeFileSync(path.posix.join('runtime/slices', `${stem}.md`), [
      `# Slice · ${stem}`,
      `generated: FC sprint from ${ids.join(', ')}`,
      `tier: ${Math.min(...parts.map((x) => Number(x.tier)))}`,
      `files: ${uniq(parts.flatMap((x) => x.files.split(',').map((f) => f.trim()).filter(Boolean))).join(', ')}`,
      `acceptance: ${parts.map((x) => `${x.id}: ${x.acceptance}`).join('; ')}`,
      `test: ${tests.length ? tests.join(' && ') : 'none'}`,
      '',
    ].join('\n'));
    console.log(`slice: runtime/slices/${stem}.md\nrange: ${base}..${sha('HEAD')}`);
  },

  validate(file) {
    if (!file) die(2, 'usage: validate <findings-file>');
    const m = path.basename(file).match(/^(.+)-r(\d+)\.md$/);
    if (m && Number(m[2]) > 3) die(3, `STOP: round ${m[2]} is not a skill round; there is no round ${m[2]}`);
    let text = mustRead(file);
    const r3 = m && m[2] === '3';
    if (r3) {
      if (!ledgerRows(file).some((r) => r[1] === m[1] && ['amy', 'owner-round3'].includes(kindOf(r)))) die(3, `STOP: round 3 is not a skill round; round 3 is the owner's call (owner card or Amy authorisation required)`);
      const shim = text.replace(/^(\s*# Findings · \S+ · round )3\b/, '$12'); // round-3 files use the round-2 grammar
      if (shim === text) die(2, `${file}: name must be ${m[1]}-r${m[2]}.md and its title "round 3"`);
      text = shim;
    }
    const doc = mustParse(text, file);
    if (doc.kind !== 'findings') die(2, `${file}: not a findings file`);
    if (!m || m[1] !== doc.slice || (r3 ? doc.round !== 2 : Number(m[2]) !== doc.round)) die(2, `${file}: name must be ${doc.slice}-r${doc.round}.md`);
    const open = doc.findings.filter((f) => f.status !== 'resolved');
    const counts = [...F.SEVERITIES].reverse().concat(F.TEST_GAP).map((s) => `${s} ${open.filter((f) => f.severity === s).length}`);
    console.log(`${doc.header.verdict} · ${counts.join(' · ')}`);
  },

  copy(kind, file, flag, id, ...extra) {
    if (kind === 'blind' && file === undefined) {
      fs.writeFileSync(at('debt.blind.md'), F.stripSeverity(mustRead(at('debt.md'))));
      return console.log(at('debt.blind.md'));
    }
    if (kind !== 'fixer' || !file || extra.length || (flag !== undefined && (!['--amy', '--owner'].includes(flag) || !/^[0-9a-f]{32}$/.test(id || '')))) {
      die(2, 'usage: copy fixer <findings-file> [--amy <32 hex message id> | --owner <32 hex card id>] | copy blind');
    }
    if (/-r([3-9]|\d\d+)\.md$/.test(fwd(file))) die(3, 'STOP: there is no fixer copy past round 2 (no round 4)');
    const text = mustRead(file);
    const doc = mustParse(text, file);
    const dir = path.posix.dirname(fwd(file));
    const r2 = path.posix.join(dir, `${doc.slice}-r2.md`);
    const round3 = flag && doc.round === 2;
    const r3 = path.posix.join(dir, `${doc.slice}-r3.md`);
    const alreadyRun = `${doc.slice}-r3.md exists; round 3 was already run`;
    function ownerHint(marker, target) {
      if (fs.existsSync(r3)) return alreadyRun;
      if (!ID_RE.test(doc.slice)) return 'Invalid slice id.';
      if (marker === 'twin' && path.posix.basename(target) !== `${doc.slice}-r1.md`) return `File name must be ${doc.slice}-r1.md.`;
      // A retry can point at a different file. Never let a bad target change this STOP's exit code.
      if (marker === 'round3' && (doc.round !== 2 || target !== fwd(file))) {
        const reason = `Expected a valid round-2 findings file for ${doc.slice} at ${target}.`;
        try {
          const v = F.validate(read(target));
          if (!v.ok || v.doc.kind !== 'findings' || v.doc.slice !== doc.slice || v.doc.round !== 2) return reason;
        } catch { return reason; }
      }
      const intro = marker === 'round3' ? 'Round 3 needs owner or Amy authorisation. ' : '';
      return `${intro}On a new owner card, put "bajzi-authorize ${marker} ${doc.slice}" in the text of exactly one option; do not recommend it. After the owner chooses it directly, run copy fixer "${target}" --owner <card id>.`;
    }
    // An owner twin unlock never reopens a slice that already reached round 2.
    if (!round3 && doc.kind === 'findings' && (doc.round === 2 || fs.existsSync(r2))) {
      die(3, `STOP: round 2 was the last skill round${doc.round === 2 ? '' : ` (${r2} exists)`}; close routes open findings. ${ownerHint('round3', r2)}`);
    }
    const rows = flag ? ledgerRows(file) : [];
    if (flag) {
      if (doc.kind !== 'findings' || (!round3 && !(flag === '--owner' && doc.round === 1))) die(3, `STOP: ${flag} does not apply to this file`);
      checkId(doc.slice);
      const name = `${doc.slice}-r${doc.round}.md`;
      if (path.posix.basename(fwd(file)) !== name) die(2, `${file}: name must be ${name}`);
      if (fs.existsSync(r3)) die(3, `STOP: ${alreadyRun}`);
      if (rows.some((r) => r[2] === id)) die(3, 'STOP: this authorisation was already used');
      // An owner card overrides the per-slice cap; ids stay single use.
      if (flag !== '--owner') {
        const prior = rows.find((r) => r[1] === doc.slice);
        if (prior) die(3, `STOP: ${doc.slice} already had its ${kindOf(prior) === 'amy' ? 'Amy round 3' : 'extra round'}`);
      }
    }
    const done = new Set();
    if (round3) {
      // An owner card also overrides the per-slice cap across twins; ids stay single use.
      if (flag !== '--owner') {
        const twin = cappedTwin(file, doc, (y) => rows.some((r) => r[1] === y));
        if (twin) die(3, `STOP: ${doc.slice} re-covers ${twin}'s range and ${twin} already had its extra round; a twin gets no second one`);
      }
      for (const f of doc.findings) if (f.status === 'resolved') done.add(f.id);
    } else if (doc.kind === 'findings') {
      const twin = cappedTwin(file, doc);
      if (flag && !twin) die(3, 'STOP: --owner not needed; no capped twin');
      if (twin && !flag && !ledgerRows(file).some((r) => r[1] === doc.slice && kindOf(r) === 'owner-twin')) {
        die(3, `STOP: ${doc.slice} re-covers ${twin}'s range and ${twin} had its two rounds. ${ownerHint('twin', fwd(file))}`);
      }
    }
    if (!doc.findings.some((f) => f.severity !== F.TEST_GAP && !done.has(f.id))) return console.log('CLEAN: nothing to fix');
    const out = fwd(file).replace(/\.md$/, '.fixer.md');
    const copy = F.stripForFixer(text);
    fs.writeFileSync(out, done.size ? copy.split(/^(?=## )/m).filter((b) => !done.has((/^## (\S+)/.exec(b) || [])[1])).join('') : copy);
    if (flag) {
      const unlock = flag === '--amy' ? 'amy' : round3 ? 'owner-round3' : 'owner-twin';
      fs.appendFileSync(ledgerOf(file), `${new Date().toISOString()}\t${doc.slice}\t${id}\t${unlock}\n`);
    }
    console.log(out);
  },

  brief(kind, slice, round, range) {
    let text;
    let out;
    if (kind === 'calibrate') {
      const blind = at('debt.blind.md');
      mustRead(blind);
      // dispatch-guard R1: a bajzi:reviewer brief without a range passes only with this opt-out on a .blind.md.
      // Per-run RESULT_FILE (a fixed name would hand the next session last sprint's re-rate): compact
      // lowercase stamp (the context guard's RESULT_FILE rule: a-z 0-9 . _ - only, no T/Z/colon) plus a
      // random per-call suffix, so two briefs in the same second still differ. R1 exempts exactly this
      // token in the calibrate brief, never the runtime/results tree.
      const d = new Date();
      const p = (n) => String(n).padStart(2, '0');
      const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
      const resultFile = `runtime/results/debt-calibrate-${stamp}-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}.md`;
      text = `Calibration mode.\nGRAPH: n/a single-file ${blind}\n`
        + `Read ${blind} (a # Blind re-rate copy, no severities) and re-rate every entry.\n`
        + `RESULT_FILE: ${resultFile}\n`;
      out = path.posix.join(BRIEFS, 'debt-calibrate.txt');
    } else if (kind === 'review') {
      checkId(slice);
      if (!['1', '2'].includes(round)) die(2, 'usage: brief review <slice> <1|2> <base>..<tip>');
      const ends = String(range || '').split('..');
      if (ends.length !== 2 || !ends[0] || !ends[1]) die(2, `bad range: ${range} (want <base>..<tip>)`);
      if (round === '1' && fs.existsSync(at(`${slice}-r2.md`))) {
        die(3, `STOP: ${at(`${slice}-r2.md`)} exists, so ${slice} had its two rounds; a new round is the owner's call.`);
      }
      const [base, tip] = ends.map(sha);
      const diff = git(['diff', base, tip]);
      if (!diff.trim()) die(2, `empty diff: ${base}..${tip}`);
      const diffPath = path.posix.join(BRIEFS, `${slice}-r${round}.diff`);
      fs.mkdirSync(BRIEFS, { recursive: true });
      fs.writeFileSync(diffPath, diff);
      const lines = [
        `slice_id: ${slice}   round: ${round}   range: ${base}..${tip}`,
        `GRAPH: use code-review-graph detect_changes_tool with base ${base}, then get_review_context_tool per changed symbol.`,
        `diff: ${diffPath} -- the complete git diff of the range (${diff.split('\n').length} lines). Read all of it, in chunks if long.`,
      ];
      const sliceFile = path.posix.join('runtime/slices', `${slice}.md`);
      if (slice !== 'debt' && fs.existsSync(sliceFile)) {
        lines.push(`slice: ${sliceFile} -- Read it; check every acceptance item against the diff.`);
      }
      const criticFile = path.posix.join('runtime/critic', `${slice.replace(/-t\d+$/, '')}.md`);
      if (slice !== 'debt' && fs.existsSync(criticFile)) {
        lines.push(`critic: ${criticFile} -- Read it; tag a finding that is the same failure as a scenario with critic: S<n>.`);
      }
      // review-policy: read at the BASE commit so the diff under review cannot change it.
      let policy = null;
      try {
        policy = execFileSync('git', ['show', `${base}:docs/review-policy.md`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      } catch { /* absent at base: no policy line */ }
      const warns = [];
      let always = [];
      if (policy !== null) {
        // cap: keep the first n top-level bullets of a section with their continuation lines; ok() drops an entry silently.
        const cap = (head, n, ok = () => true) => {
          const out = []; const kept = []; let inSec = false; let seen = 0; let drop = false;
          for (const l of policy.split('\n')) {
            if (/^##\s/.test(l)) { inSec = l.replace(/^##\s+/, '').trim().toLowerCase() === head; drop = false; } else if (inSec) {
              const m = /^[-*]\s+`?([^`\s]*)`?/.exec(l);
              if (m) { drop = ++seen > n || !ok(m[1]); if (!drop) kept.push(m[1]); }
              if (drop && (m || l.trim())) continue;
            }
            out.push(l);
          }
          if (seen > n) warns.push(`${seen} ${head} entries (cap ${n}), extra entries ignored`);
          policy = out.join('\n');
          return kept;
        };
        cap('checks', 10);
        always = cap('always read', 5, (p) => { try { execFileSync('git', ['cat-file', '-e', `${base}:${p}`], { stdio: 'ignore' }); return true; } catch { return false; } });
        const pp = path.posix.join(BRIEFS, `${slice}-r${round}.policy.md`);
        fs.writeFileSync(pp, policy);
        lines.push(`policy: ${pp} -- Read it; do not flag what it lists as accepted.`);
        if (always.length) lines.push(`always read: ${always.join(', ')}`);
        if (warns.length) lines.push(`policy-warning: ${warns.join('; ')}`);
      }
      if (git(['diff', '--name-only', base, tip, '--', 'docs/review-policy.md']).trim()) lines.push('policy-changed: yes');
      const known = round === '1' && slice !== 'debt' ? ['debt.md', 'needs-owner.md'].map(at).filter((p) => fs.existsSync(p)) : [];
      if (known.length) lines.push(`known: ${known.join(', ')} -- Read them; do not re-raise a recorded minor/nit at the same path.`);
      if (round === '2') {
        const prev = slice === 'debt' ? at('debt.md') : at(`${slice}-r1.md`);
        const rep = slice === 'debt' ? at('debt.report.md') : at(`${slice}-r1.report.md`);
        mustRead(prev); mustRead(rep);
        lines.push(`round-1 findings: ${prev} -- Read it.`, `fixer report: ${rep} -- Read it.`);
        // fix diff: r1 tip -> new tip, only when the r1 tip is a strict ancestor (no rewritten history).
        let fixLine = 'fix diff: n/a';
        const m = slice === 'debt' ? null : /^range:[ \t]*\S+\.\.(\S+)[ \t]*$/m.exec(read(prev));
        if (m) {
          try {
            const ok = (a) => { try { execFileSync('git', a, { stdio: 'ignore' }); return true; } catch { return false; } };
            const r1tip = execFileSync('git', ['rev-parse', '--verify', '--quiet', `${m[1]}^{commit}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
            if (r1tip && r1tip !== tip && ok(['merge-base', '--is-ancestor', r1tip, tip])) {
              const fix = git(['diff', r1tip, tip]);
              const fp = path.posix.join(BRIEFS, `${slice}-r2.fix.diff`);
              fs.writeFileSync(fp, fix);
              lines[2] = lines[2].replace(' Read all of it, in chunks if long.', ' Read it only where a round-1 location is not in the fix diff.');
              fixLine = `fix diff: ${fp} -- the fixer's changes only (${fix.split('\n').length} lines). Read it first; read the full diff only where a round-1 location is not in it.`;
            }
          } catch { /* unparsable: n/a */ }
        }
        lines.push(fixLine);
      }
      const cls = round === '1' ? 'review' : slice === 'debt' ? 'drain-review' : 'rereview';
      // The context guard needs this line in every app-pane Agent prompt; the round keeps round 2 from overwriting round 1.
      lines.push(`RESULT_FILE: runtime/results/${slice}-${cls}-r${round}.md`);
      lines.push('changed files:', git(['diff', '--name-only', base, tip]).trim());
      text = `${lines.join('\n')}\n`;
      out = path.posix.join(BRIEFS, `${slice}-${cls}.txt`);
    } else {
      die(2, 'usage: brief review <slice> <1|2> <base>..<tip> | brief calibrate');
    }
    const chars = Array.from(text).length;
    if (chars > BRIEF_MAX) die(2, `brief is ${chars} chars > ${BRIEF_MAX} (dispatch guard R3): split the slice`);
    fs.mkdirSync(BRIEFS, { recursive: true });
    fs.writeFileSync(out, text);
    console.log(out);
  },

  close(slice) {
    if (!slice) die(2, 'usage: close <slice>');
    checkId(slice);
    const r1 = mustRead(at(`${slice}-r1.md`));
    const r2 = mustRead(at(`${slice}-r2.md`));
    const report = mustRead(at(`${slice}-r1.report.md`));
    let res;
    try { res = F.applyClosePolicy(r2, report, r1); } catch (e) { die(2, e.message); }
    // Owner items first: a debt.md that cannot take the merge must never cost an owner decision.
    toOwner(res.owner.map((f) => ownerLine(`${slice}/${f.id}`, f,
      f.severity === f.original_severity ? f.severity : `${f.severity} (was ${f.original_severity})`, f.reason)));
    console.log(`closed ${res.resolved.length} · owner ${res.owner.length} · debt ${res.debt.length}`);
    const open = new Set(F.parse(r2).findings.filter((f) => f.status === 'open').map((f) => f.id));
    if (res.owner.some((f) => open.has(f.id) && (f.severity === 'blocker' || f.severity === 'major')) && !fs.existsSync(at(`${slice}-r3.md`))) {
      console.log(`owner card option (do not recommend it): One more repair round for this slice (bajzi-authorize round3 ${slice})`);
    }
    let debtText = read(at('debt.md'));
    if (res.debt.length) {
      try { debtText = F.mergeToDebt(debtText, res.debt, { origin: slice, parked: today() }); } catch (e) {
        die(4, `DEBT CAP HIT: debt.md merge refused, NOT parked: ${res.debt.map((f) => `${slice}/${f.id}`).join(', ')} -- ${e.message.replace(/^DEBT CAP HIT: /, '')}`);
      }
      fs.writeFileSync(at('debt.md'), debtText);
    }
    const cap = F.debtCapHit(debtText);
    if (cap.hit) console.log(`DEBT CAP HIT: ${cap.reasons.join('; ')}`);
  },

  gaps(file) {
    if (!file) die(2, 'usage: gaps <findings-file>');
    const doc = mustParse(mustRead(file), file);
    if (doc.kind !== 'findings') die(2, `${file}: not a findings file`);
    const gaps = doc.findings.filter((f) => f.severity === F.TEST_GAP && f.status !== 'resolved');
    if (!gaps.length) return console.log('test gaps: none');
    console.log(`test gaps: ${toGaps(doc.slice, gaps)} new, ${gaps.length} open -> ${at('test-gaps.md')}`);
  },

  check() {
    const cap = F.debtCapHit(read(at('debt.md')));
    if (cap.hit) die(4, `DEBT CAP HIT: ${cap.reasons.join('; ')}`);
    console.log(`debt ok: ${cap.total} items`);
  },

  drain(file) {
    if (!file) die(2, 'usage: drain <review-file>');
    const debt = mustParse(mustRead(at('debt.md')), 'debt.md');
    const rev = mustParse(mustRead(file), file);
    if (rev.kind !== 'findings' || rev.round !== 2) die(2, `${file}: the drain review must be a round 2 file`);
    const status = new Map(rev.findings.map((f) => [f.id, f]));
    const remain = debt.findings.filter((f) => !(status.get(f.id) && status.get(f.id).status === 'resolved'));
    const known = new Set(debt.findings.map((f) => f.id));
    const open = rev.findings.filter((f) => !known.has(f.id) && f.status === 'open');
    const fresh = open.filter((f) => f.severity !== F.TEST_GAP);
    writeDebt(remain);
    toGaps('debt', open.filter((f) => f.severity === F.TEST_GAP), true); // drain ids restart each drain: key on the whole line
    toOwner(fresh.map((f) => ownerLine(`drain/${f.id}`, f, f.severity, 'new in the drain review (introduced by the drain fix)')));
    console.log(`drained ${debt.findings.length - remain.length}, remain ${remain.length}`);
    for (const f of remain) console.log(`- ${f.id}: ${f.if_unfixed}`);
    if (fresh.length) console.log(`new -> needs-owner: ${fresh.map((f) => f.id).join(', ')}`);
  },

  calibrate(file) {
    if (!file) die(2, 'usage: calibrate <rerate-file>');
    const debt = mustParse(mustRead(at('debt.md')), 'debt.md');
    const blind = new Map();
    for (const l of mustRead(file).split(/\r?\n/)) {
      const m = l.match(/^\s*(\S+)\s+·\s+(\S+)\s+·/);
      if (!m) continue;
      if (!F.SEVERITIES.includes(m[2])) die(2, `${file}: ${m[1]}: bad severity: ${m[2]}`);
      if (blind.has(m[1])) die(2, `${file}: ${m[1]}: re-rated twice (nothing written)`);
      blind.set(m[1], m[2]);
    }
    const missing = debt.findings.filter((f) => !blind.has(f.id)).map((f) => f.id);
    if (missing.length) die(2, `${file}: not re-rated: ${missing.join(', ')} (nothing written)`);
    const lines = [];
    for (const f of debt.findings) {
      f.blind_severity = blind.get(f.id);
      if (f.blind_severity !== f.severity) lines.push(ownerLine(f.id, f, `original: ${f.severity} · blind: ${f.blind_severity}`, 'blind re-rate'));
    }
    writeDebt(debt.findings);
    toOwner(lines);
    console.log(`calibrated ${debt.findings.length} · disagreements ${lines.length}`);
  },

  log(cls, sub, brief, decision) {
    if (!cls || !sub || !brief || !/^(allow|deny)$/.test(decision || '')) die(2, 'usage: log <class> <subagent> <brief-file> <allow|deny>');
    checkId(cls, 'class');
    if (!/^[a-z0-9][a-z0-9:_-]{0,63}$/i.test(sub)) die(2, `bad subagent: ${JSON.stringify(sub)}`);
    const chars = Array.from(mustRead(brief)).length;
    // With the dispatch guard's gate open the hook already wrote its own R4 line for this dispatch,
    // so an allow here would be a duplicate. Same resolver as the hook (bash, not a Node port), on
    // the repo root (the hook's cwd). Any failure -> write (a possible duplicate line).
    // ponytail: an allowed dispatch goes unlogged when the hook failed open without logging (empty or
    // unparseable payload, missing lib = broken install) or when the session cwd and the repo root resolve
    // the gate differently (the hook then logs into the cwd's own runtime/). Accepted: the log is size/count
    // telemetry, not an audit trail; upgrade = pair the skill's line with the hook's line in the log.
    // A deny is always written here: it cannot tell a guard refusal from a harness or user refusal.
    // The skill (dispatch.md step 3) skips this call for `dispatch-guard R<n>:` refusals, which the hook logged.
    // A glm:/gpt:<agent> dispatch runs through Bash, which the hook never sees: always write it.
    if (decision === 'allow' && !/^(glm|gpt):/.test(sub)) {
      let gate = '';
      try {
        gate = execFileSync('bash', ['-c', '. "$1" && saver_resolve "$2" && printf %s "$SAVER_GATE_OPEN"', 'bash',
          fwd(path.join(__dirname, '..', 'hooks', 'lib-saver-level.sh')), fwd(process.cwd())],
        { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      } catch { gate = ''; }
      if (gate === 'yes') return;
    }
    fs.mkdirSync('runtime', { recursive: true });
    const iso = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    fs.appendFileSync('runtime/dispatch-sizes.log', `${iso}\tSKILL-${cls.toUpperCase()}\t${sub}\t${chars}\t${decision}\n`);
  },
};

if (require.main !== module) module.exports = { readSlice };
else {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmds[cmd]) die(2, `usage: findings-cli.js <${Object.keys(cmds).join('|')}> ...`);
  cmds[cmd](...args);
}
