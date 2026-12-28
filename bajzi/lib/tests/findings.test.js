'use strict';
// Findings-file format, parser and close policy (D4-D6).
const { test } = require('node:test');
const assert = require('node:assert');
const F = require('../findings.js');

const R1 = `# Findings · s42 · round 1
range: abc1234..def5678
reviewer: opus            # frontmatter alias
verdict: FINDINGS 2       # or CLEAN
files_reviewed: 6

## F1 · blocker · app/billing/retry.py:41
finding: a timed-out payment call is retried without an idempotency key
if_unfixed: a customer whose payment times out can be charged twice
why_severity: wrong behaviour with data/money effect
test: tests/test_retry.py::test_timeout_is_idempotent (to write)

## F2 · minor · app/core/needs_you.py:88
finding: retry loop duplicated from retry.py
if_unfixed: two copies drift; a later fix lands in one of them
why_severity: no behaviour change, maintainability
test: none
`;

const CLEAN = `# Findings · s42 · round 1
range: abc1234..def5678
reviewer: opus
verdict: CLEAN
files_reviewed: 3
`;

// Round-2 file builder: rows = [id, severity, status, location?]
function r2(rows) {
  const open = rows.filter((r) => r[2] !== 'resolved' && r[1] !== 'test-gap').length;
  let s = `# Findings · s42 · round 2\nrange: abc1234..0123abc\nreviewer: opus\n` +
    `verdict: ${open ? `FINDINGS ${open}` : 'CLEAN'}\nfiles_reviewed: 2\n`;
  for (const [id, sev, status, loc] of rows) {
    const gap = sev === 'test-gap';
    s += `\n## ${id} · ${sev} · ${loc || `app/${id}.py:1`}\nfinding: defect ${id}\n` +
      `if_unfixed: users see ${id}\nwhy_severity: ${gap ? `test-gap - no failing case found; ${id} untested` : `rubric ${sev}`}\n` +
      `test: ${gap ? `tests/t.py::test_${id} (to write)` : 'none'}\nstatus: ${status}\n`;
  }
  return s;
}

// Round-1 file with the same rows (status dropped; every finding counts).
function r1(rows) {
  return r2(rows.map(([id, sev, , loc]) => [id, sev, 'open', loc])).replace('round 2', 'round 1')
    .replace(/^status: .*\n/gm, '');
}
// applyClosePolicy with a round 1 holding exactly the round-2 ids (none new, none missing).
const close = (rows, report) => F.applyClosePolicy(r2(rows), report, r1(rows));

// ---------- parse / validate ----------

test('valid round-1 file parses: header, findings, trailing comments stripped', () => {
  const v = F.validate(R1);
  assert.deepStrictEqual(v.errors, []);
  assert.strictEqual(v.ok, true);
  const d = v.doc;
  assert.strictEqual(d.slice, 's42');
  assert.strictEqual(d.round, 1);
  assert.strictEqual(d.header.reviewer, 'opus');
  assert.strictEqual(d.header.verdict, 'FINDINGS 2');
  assert.strictEqual(d.findings.length, 2);
  assert.deepStrictEqual(
    [d.findings[0].id, d.findings[0].severity, d.findings[0].location, d.findings[0].file],
    ['F1', 'blocker', 'app/billing/retry.py:41', 'app/billing/retry.py']);
  assert.strictEqual(d.findings[1].if_unfixed, 'two copies drift; a later fix lands in one of them');
});

test('CLEAN file with zero findings validates', () => {
  assert.strictEqual(F.validate(CLEAN).ok, true);
});

test('parse accepts CRLF line endings', () => {
  assert.strictEqual(F.validate(R1.replace(/\n/g, '\r\n')).ok, true);
});

for (const field of ['finding', 'if_unfixed', 'why_severity', 'test']) {
  test(`finding missing "${field}" is rejected and the error names it`, () => {
    const text = R1.replace(new RegExp(`^${field}: .*\\n`, 'm'), ''); // drops it from F1 only
    const v = F.validate(text);
    assert.strictEqual(v.ok, false);
    assert.ok(v.errors.some((e) => e === `F1: missing field: ${field}`), v.errors.join(' | '));
  });
}

for (const field of ['range', 'reviewer', 'verdict', 'files_reviewed']) {
  test(`header missing "${field}" is rejected and the error names it`, () => {
    const v = F.validate(R1.replace(new RegExp(`^${field}: .*\\n`, 'm'), ''));
    assert.strictEqual(v.ok, false);
    assert.ok(v.errors.includes(`header: missing field: ${field}`), v.errors.join(' | '));
  });
}

test('missing title line is rejected', () => {
  const v = F.validate(R1.replace(/^# Findings.*\n/, ''));
  assert.strictEqual(v.ok, false);
  assert.ok(v.errors.some((e) => e.startsWith('title:')), v.errors.join(' | '));
});

test('finding heading missing severity or location is rejected', () => {
  const v = F.validate(R1.replace('## F2 · minor · app/core/needs_you.py:88', '## F2 · app/core/needs_you.py:88'));
  assert.strictEqual(v.ok, false);
  assert.ok(v.errors.some((e) => e.startsWith('F2: heading')), v.errors.join(' | '));
});

test('unknown severity is rejected', () => {
  const v = F.validate(R1.replace('· minor ·', '· low ·'));
  assert.ok(v.errors.includes('F2: bad severity: low'), v.errors.join(' | '));
});

test('empty field value counts as missing', () => {
  const v = F.validate(R1.replace(/^if_unfixed: .*$/m, 'if_unfixed:   '));
  assert.ok(v.errors.includes('F1: missing field: if_unfixed'), v.errors.join(' | '));
});

test('verdict count must match the number of findings', () => {
  const v = F.validate(R1.replace('FINDINGS 2', 'FINDINGS 3'));
  assert.ok(v.errors.some((e) => e.startsWith('header: verdict')), v.errors.join(' | '));
  const c = F.validate(R1.replace('FINDINGS 2', 'CLEAN'));
  assert.ok(c.errors.some((e) => e.startsWith('header: verdict')), c.errors.join(' | '));
});

test('duplicate finding id is rejected', () => {
  const v = F.validate(R1.replace('## F2 ·', '## F1 ·'));
  assert.ok(v.errors.includes('F1: duplicate id'), v.errors.join(' | '));
});

test('24 KB cap: a file over 24576 bytes is rejected, one at the cap is not size-rejected', () => {
  const pad = (n) => R1.replace('test: none', `test: ${'x'.repeat(n)}`);
  const base = Buffer.byteLength(R1.replace('test: none', 'test: '), 'utf8');
  const at = pad(F.MAX_BYTES - base);
  assert.strictEqual(Buffer.byteLength(at, 'utf8'), F.MAX_BYTES);
  assert.ok(!F.validate(at).errors.some((e) => e.startsWith('size:')));
  const over = pad(F.MAX_BYTES - base + 1);
  assert.ok(F.validate(over).errors.some((e) => e.startsWith('size:')));
  assert.strictEqual(F.MAX_BYTES, 24 * 1024);
});

test('40-finding cap: 41 findings rejected, 40 accepted', () => {
  const many = (n) => {
    const rows = Array.from({ length: n }, (_, i) => [`F${i + 1}`, 'nit', 'x']);
    return r2(rows).replace('round 2', 'round 1').replace(/^status: .*\n/gm, '')
      .replace(/verdict: .*/, `verdict: FINDINGS ${n}`);
  };
  assert.deepStrictEqual(F.validate(many(40)).errors, []);
  assert.ok(F.validate(many(41)).errors.some((e) => e.startsWith('count:')));
});

// ---------- round 2 status ----------

test('round 2: status resolved/open parses', () => {
  const v = F.validate(r2([['F1', 'blocker', 'resolved'], ['F2', 'minor', 'open']]));
  assert.deepStrictEqual(v.errors, []);
  assert.deepStrictEqual(v.doc.findings.map((f) => f.status), ['resolved', 'open']);
});

test('round 2: missing status is rejected and named', () => {
  const v = F.validate(r2([['F1', 'blocker', 'resolved'], ['F2', 'minor', 'open']]).replace('status: open\n', ''));
  assert.ok(v.errors.includes('F2: missing field: status'), v.errors.join(' | '));
});

test('round 2: status other than resolved|open is rejected', () => {
  const v = F.validate(r2([['F1', 'major', 'fixed']]));
  assert.ok(v.errors.includes('F1: bad status: fixed'), v.errors.join(' | '));
});

test('round 2: verdict counts only open findings (all resolved = CLEAN)', () => {
  assert.deepStrictEqual(F.validate(r2([['F1', 'major', 'resolved']])).errors, []);
});

// ---------- stripForFixer / stripSeverity ----------

test('stripForFixer keeps ids/locations/findings/tests, drops severity, why_severity, if_unfixed', () => {
  const out = F.stripForFixer(R1);
  for (const s of ['## F1 · app/billing/retry.py:41', '## F2 · app/core/needs_you.py:88',
    'finding: retry loop duplicated from retry.py', 'test: tests/test_retry.py::test_timeout_is_idempotent (to write)']) {
    assert.ok(out.includes(s), `missing: ${s}`);
  }
  for (const s of ['blocker', 'minor', 'why_severity', 'if_unfixed', 'verdict', 'charged twice']) {
    assert.ok(!out.includes(s), `leaked: ${s}`);
  }
});

test('stripSeverity keeps the consequence, drops severity, why_severity and blind_severity', () => {
  const debt = F.mergeToDebt('', F.parse(R1).findings, { origin: 's42', parked: '2026-09-24' })
    .replace('parked: 2026-09-24', 'parked: 2026-09-24\nblind_severity: major');
  const out = F.stripSeverity(debt);
  assert.ok(out.includes('## s42/F1 · app/billing/retry.py:41'));
  assert.ok(out.includes('if_unfixed: a customer whose payment times out can be charged twice'));
  for (const s of ['blocker', 'minor', 'why_severity', 'blind_severity', 'major']) {
    assert.ok(!out.includes(s), `leaked: ${s}`);
  }
});

test('strip functions refuse an invalid file', () => {
  const bad = R1.replace(/^if_unfixed: .*\n/m, '');
  assert.throws(() => F.stripForFixer(bad), /if_unfixed/);
  assert.throws(() => F.stripSeverity(bad), /if_unfixed/);
});

// ---------- close policy (D4) ----------

const byId = (arr) => arr.map((x) => x.id).sort();

test('D4: resolved finding of any severity closes (goes nowhere)', () => {
  const r = close([['F1', 'blocker', 'resolved'], ['F2', 'nit', 'resolved']], 'FIX s42 DONE 2/2');
  assert.deepStrictEqual(byId(r.resolved), ['F1', 'F2']);
  assert.deepStrictEqual([r.owner, r.debt], [[], []]);
});

test('D4: open blocker OUT_OF_SLICE -> owner, severity unchanged', () => {
  const r = close([['F1', 'blocker', 'open']], 'FIX s42 DONE 0/1\nF1 OUT_OF_SLICE');
  assert.deepStrictEqual(r.owner.map((x) => [x.id, x.severity, x.original_severity]), [['F1', 'blocker', 'blocker']]);
  assert.deepStrictEqual(r.debt, []);
});

test('D4: open major OUT_OF_SLICE -> owner, severity unchanged', () => {
  const r = close([['F1', 'major', 'open']], 'FIX s42 DONE 0/1\nF1 OUT_OF_SLICE');
  assert.deepStrictEqual(r.owner.map((x) => [x.id, x.severity]), [['F1', 'major']]);
});

test('D4: open minor OUT_OF_SLICE -> debt', () => {
  const r = close([['F1', 'minor', 'open']], 'FIX s42 DONE 0/1\nF1 OUT_OF_SLICE');
  assert.deepStrictEqual([byId(r.debt), r.owner], [['F1'], []]);
});

test('D4: open nit OUT_OF_SLICE -> debt', () => {
  const r = close([['F1', 'nit', 'open']], 'FIX s42 DONE 0/1\nF1 OUT_OF_SLICE');
  assert.deepStrictEqual([byId(r.debt), r.owner], [['F1'], []]);
});

for (const [from, to] of [['nit', 'minor'], ['minor', 'major'], ['major', 'blocker'], ['blocker', 'blocker']]) {
  test(`D4: open ${from} ATTEMPTED -> escalated to ${to} -> owner, with the reason`, () => {
    const r = close([['F1', from, 'open']], 'FIX s42 DONE 0/1\nF1 ATTEMPTED: needs a schema change');
    assert.deepStrictEqual(r.debt, []);
    assert.strictEqual(r.owner.length, 1);
    const o = r.owner[0];
    assert.deepStrictEqual([o.severity, o.original_severity], [to, from]);
    assert.strictEqual(o.if_unfixed, 'users see F1');
    assert.match(o.reason, /needs a schema change/);
  });
}

test('D4: open with no fixer mark (fixer claimed fixed) counts as attempted -> escalated -> owner', () => {
  const r = close([['F1', 'minor', 'open']], 'FIX s42 DONE 1/1');
  assert.deepStrictEqual(r.owner.map((x) => [x.id, x.severity]), [['F1', 'major']]);
  assert.deepStrictEqual(r.debt, []);
});

test('D4: new round-2 finding was introduced by the fix (in-slice) -> owner as rated, never debt', () => {
  const round2 = r2([['F1', 'blocker', 'resolved'], ['F2', 'minor', 'open'], ['F3', 'minor', 'open'], ['F4', 'major', 'open'], ['F5', 'nit', 'open']]);
  const round1 = r1([['F1', 'blocker'], ['F2', 'minor']]);
  const r = F.applyClosePolicy(round2, 'FIX s42 DONE 1/2\nF3 OUT_OF_SLICE', round1);
  assert.deepStrictEqual(r.debt, []);
  assert.deepStrictEqual(r.owner.map((x) => [x.id, x.severity, x.original_severity]).sort(),
    [['F2', 'major', 'minor'], ['F3', 'minor', 'minor'], ['F4', 'major', 'major'], ['F5', 'nit', 'nit']]);
  assert.match(r.owner.find((x) => x.id === 'F3').reason, /new in round 2/);
});

test('D4: a round-1 id missing from round 2 is unaccounted -> owner (probe: blocker + CLEAN round 2)', () => {
  const round1 = r1([['F1', 'blocker'], ['F2', 'nit']]);
  const r = F.applyClosePolicy(r2([['F2', 'nit', 'resolved']]), 'FIX s42 DONE 2/2', round1);
  assert.deepStrictEqual(r.owner.map((x) => [x.id, x.severity]), [['F1', 'blocker']]);
  assert.strictEqual(r.owner[0].if_unfixed, 'users see F1');
  assert.match(r.owner[0].reason, /missing from round 2/);
  const clean = F.applyClosePolicy(r2([]), 'FIX s42 DONE 2/2', round1);
  assert.deepStrictEqual(byId(clean.owner), ['F1', 'F2']);
});

test('applyClosePolicy requires the round-1 file of the same slice', () => {
  const two = r2([['F1', 'nit', 'open']]);
  assert.throws(() => F.applyClosePolicy(two, 'FIX s42 DONE 0/1'), /round1/);
  assert.throws(() => F.applyClosePolicy(two, '', two), /round1/);
  assert.throws(() => F.applyClosePolicy(two, '', r1([['F1', 'nit']]).replace('s42', 's43')), /round1/);
});

test('D4: fixer report accepts ids listed with leading bullets/spaces', () => {
  const r = close([['F1', 'nit', 'open']], 'FIX s42 DONE 0/1\n  - F1 OUT_OF_SLICE');
  assert.deepStrictEqual(byId(r.debt), ['F1']);
});

test('applyClosePolicy refuses a round-1 file and an invalid file', () => {
  assert.throws(() => F.applyClosePolicy(R1, 'FIX s42 DONE 2/2', R1), /round 2/);
  assert.throws(() => F.applyClosePolicy(r2([['F1', 'nit', 'open']]).replace(/^test: .*\n/m, ''), '', r1([['F1', 'nit']])),
    /F1: missing field: test/);
});

// ---------- debt: mergeToDebt / debtCapHit (D6) ----------

function debtItems(files) { // files = list of file paths, one debt item each
  return files.map((file, i) => ({
    id: `F${i + 1}`, severity: 'minor', location: `${file}:${i + 1}`, file,
    finding: `f${i}`, if_unfixed: `u${i}`, why_severity: 'maint', test: 'none',
  }));
}

test('mergeToDebt creates a valid debt.md with origin + parked and prefixed ids', () => {
  const text = F.mergeToDebt('', F.parse(R1).findings, { origin: 's42', parked: '2026-09-24' });
  const v = F.validate(text);
  assert.deepStrictEqual(v.errors, []);
  assert.strictEqual(v.doc.kind, 'debt');
  assert.deepStrictEqual(v.doc.findings.map((f) => [f.id, f.origin, f.parked]),
    [['s42/F1', 's42', '2026-09-24'], ['s42/F2', 's42', '2026-09-24']]);
});

test('mergeToDebt appends to an existing debt.md and is idempotent per id', () => {
  const a = F.mergeToDebt('', debtItems(['a.py']), { origin: 's1', parked: '2026-09-01' });
  const b = F.mergeToDebt(a, debtItems(['b.py']), { origin: 's2', parked: '2026-09-02' });
  const c = F.mergeToDebt(b, debtItems(['b.py']), { origin: 's2', parked: '2026-09-03' });
  assert.strictEqual(c, b);
  assert.deepStrictEqual(F.parse(c).findings.map((f) => f.id), ['s1/F1', 's2/F1']);
});

test('debt entry missing origin or parked is rejected and named', () => {
  const text = F.mergeToDebt('', debtItems(['a.py']), { origin: 's1', parked: '2026-09-01' });
  assert.ok(F.validate(text.replace(/^origin: .*\n/m, '')).errors.includes('s1/F1: missing field: origin'));
  assert.ok(F.validate(text.replace(/^parked: .*\n/m, '')).errors.includes('s1/F1: missing field: parked'));
});

test('debt cap: 15 items across files is not a hit, 16 is', () => {
  const files = (n) => Array.from({ length: n }, (_, i) => `f${i}.py`);
  const at = F.mergeToDebt('', debtItems(files(15)), { origin: 's', parked: 'd' });
  const over = F.mergeToDebt('', debtItems(files(16)), { origin: 's', parked: 'd' });
  assert.deepStrictEqual(F.debtCapHit(at), { hit: false, total: 15, reasons: [] });
  const h = F.debtCapHit(over);
  assert.strictEqual(h.hit, true);
  assert.match(h.reasons.join(), /16 items > 15/);
});

test('debt cap: 3 items in one file is not a hit, 4 is (file = location without :line)', () => {
  const at = F.mergeToDebt('', debtItems(['x.py', 'x.py', 'x.py', 'y.py']), { origin: 's', parked: 'd' });
  assert.strictEqual(F.debtCapHit(at).hit, false);
  const over = F.mergeToDebt('', debtItems(['x.py', 'x.py', 'x.py', 'x.py']), { origin: 's', parked: 'd' });
  const h = F.debtCapHit(over);
  assert.strictEqual(h.hit, true);
  assert.match(h.reasons.join(), /x\.py: 4 items > 3/);
});

test('debt cap: empty or missing debt.md is not a hit', () => {
  assert.strictEqual(F.debtCapHit('').hit, false);
  assert.strictEqual(F.debtCapHit(undefined).hit, false);
});

test('debt cap fails closed on an unparseable debt.md', () => {
  const h = F.debtCapHit('# Debt\n\n## s1/F1 · minor · a.py:1\nfinding: x\n');
  assert.strictEqual(h.hit, true);
  assert.match(h.reasons.join(), /invalid debt\.md/);
});

test('mergeToDebt validates its arguments first and names the missing one', () => {
  const items = debtItems(['a.py']);
  assert.throws(() => F.mergeToDebt('', items, { parked: 'd' }), /mergeToDebt: missing argument: origin/);
  assert.throws(() => F.mergeToDebt('', items, { origin: 's1' }), /mergeToDebt: missing argument: parked/);
  assert.throws(() => F.mergeToDebt('', items), /mergeToDebt: missing argument: origin/);
  assert.throws(() => F.mergeToDebt('', undefined, { origin: 's', parked: 'd' }), /mergeToDebt: missing argument: findings/);
  const noConsequence = items.map((f) => ({ ...f, if_unfixed: '' }));
  assert.throws(() => F.mergeToDebt('', noConsequence, { origin: 's', parked: 'd' }), /s\/F1: missing field: if_unfixed/);
  assert.throws(() => F.mergeToDebt(R1, items, { origin: 's', parked: 'd' }), /not a debt file/);
});

test('mergeToDebt refuses to write a debt.md over 24 KB; the existing file stays readable', () => {
  const big = debtItems(['a.py']).map((f) => ({ ...f, finding: 'x'.repeat(F.MAX_BYTES / 2) }));
  const a = F.mergeToDebt('', big, { origin: 's1', parked: 'd' });
  assert.throws(() => F.mergeToDebt(a, big, { origin: 's2', parked: 'd' }), /DEBT CAP HIT: debt\.md would be \d+ bytes > 24576/);
  assert.strictEqual(F.validate(a).ok, true);
  assert.strictEqual(F.debtCapHit(a).hit, false);
});

test('brief review: slice line only when the slice file exists and slice is not debt; GRAPH stays', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { execFileSync } = require('child_process');
  const cli = path.join(__dirname, '..', 'findings-cli.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: d, encoding: 'utf8' });
  g('init', '-q'); fs.writeFileSync(path.join(d, 'a'), '1'); g('add', '.'); g('commit', '-qm', 'a');
  fs.writeFileSync(path.join(d, 'a'), '2'); g('commit', '-qam', 'b');
  const brief = (s) => fs.readFileSync(path.join(d, execFileSync('node', [cli, 'brief', 'review', s, '1', 'HEAD~1..HEAD'], { cwd: d, encoding: 'utf8' }).trim()), 'utf8');
  assert.doesNotMatch(brief('s1'), /^slice:/m);
  fs.mkdirSync(path.join(d, 'runtime/slices'), { recursive: true });
  for (const s of ['s1', 'debt']) fs.writeFileSync(path.join(d, `runtime/slices/${s}.md`), 'x');
  const b = brief('s1');
  assert.match(b, /^slice: runtime\/slices\/s1\.md -- Read it; check every acceptance item against the diff\.$/m);
  assert.match(b, /^GRAPH: /m);
  const dbt = brief('debt');
  assert.doesNotMatch(dbt, /^slice:/m);
  assert.match(dbt, /^GRAPH: /m);
  fs.rmSync(d, { recursive: true, force: true });
});

test('brief review: known line lists existing debt/owner files; round 1, not debt', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { execFileSync } = require('child_process');
  const cli = path.join(__dirname, '..', 'findings-cli.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'known-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: d, encoding: 'utf8' });
  g('init', '-q'); fs.writeFileSync(path.join(d, 'a'), '1'); g('add', '.'); g('commit', '-qm', 'a');
  fs.writeFileSync(path.join(d, 'a'), '2'); g('commit', '-qam', 'b');
  const brief = (s, r = '1') => fs.readFileSync(path.join(d, execFileSync('node', [cli, 'brief', 'review', s, r, 'HEAD~1..HEAD'], { cwd: d, encoding: 'utf8' }).trim()), 'utf8');
  assert.doesNotMatch(brief('s1'), /^known:/m);
  const dir = path.join(d, 'runtime/findings');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'debt.md'), 'x');
  let b = brief('s1');
  assert.match(b, /^known: \S*debt\.md -- Read them; do not re-raise a recorded minor\/nit at the same path\.$/m);
  assert.doesNotMatch(b, /needs-owner/); assert.match(b, /^GRAPH: /m);
  fs.writeFileSync(path.join(dir, 'needs-owner.md'), 'x');
  assert.match(brief('s1'), /^known: \S*debt\.md, \S*needs-owner\.md/m);
  fs.rmSync(path.join(dir, 'debt.md'));
  assert.match(brief('s1'), /^known: \S*needs-owner\.md -- /m);
  fs.writeFileSync(path.join(dir, 'debt.md'), 'x');
  assert.doesNotMatch(brief('debt'), /^known:/m);
  fs.writeFileSync(path.join(dir, 's1-r1.md'), 'x'); fs.writeFileSync(path.join(dir, 's1-r1.report.md'), 'x');
  assert.doesNotMatch(brief('s1', '2'), /^known:/m);
  fs.rmSync(d, { recursive: true, force: true });
});

test('brief review: round 2 fix diff (ancestor, rewritten, equal, round 1, debt)', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { execFileSync } = require('child_process');
  const cli = path.join(__dirname, '..', 'findings-cli.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fixdiff-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: d, encoding: 'utf8' }).trim();
  const w = (f, c) => fs.writeFileSync(path.join(d, f), c);
  g('init', '-q'); w('a', '1\n'); g('add', '.'); g('commit', '-qm', 'a');
  const base = g('rev-parse', 'HEAD');
  w('a', '2\n'); g('commit', '-qam', 'b'); const r1 = g('rev-parse', 'HEAD');
  const dir = path.join(d, 'runtime/findings'); fs.mkdirSync(dir, { recursive: true });
  for (const s of ['s1', 'debt']) {
    w(`runtime/findings/${s === 'debt' ? 'debt' : 's1-r1'}.md`, s === 'debt' ? 'x' : `# Findings\nrange: ${base}..${r1}\n`);
    w(`runtime/findings/${s === 'debt' ? 'debt' : 's1-r1'}.report.md`, 'x');
  }
  const brief = (s, r, range) => fs.readFileSync(path.join(d, execFileSync('node', [cli, 'brief', 'review', s, r, range], { cwd: d, encoding: 'utf8' }).trim()), 'utf8');
  assert.doesNotMatch(brief('s1', '1', `${base}..${r1}`), /fix diff/);
  assert.match(brief('s1', '2', `${base}..${r1}`), /^fix diff: n\/a$/m); // equal tips
  w('a', '2\n3\n'); g('commit', '-qam', 'c'); const tip = g('rev-parse', 'HEAD');
  const b = brief('s1', '2', `${base}..${tip}`);
  const fp = path.join(d, 'runtime/briefs/s1-r2.fix.diff');
  const n = fs.readFileSync(fp, 'utf8').split('\n').length;
  assert.match(b, new RegExp(`^fix diff: \\S*s1-r2\\.fix\\.diff -- the fixer's changes only \\(${n} lines\\)\\. Read it first;`, 'm'));
  assert.match(b, /^diff: /m);
  assert.doesNotMatch(fs.readFileSync(fp, 'utf8'), /^-1$/m);
  g('checkout', '-q', '-b', 'alt', base); w('a', 'z\n'); g('commit', '-qam', 'alt');
  assert.match(brief('s1', '2', `${base}..HEAD`), /^fix diff: n\/a$/m); // r1 tip not an ancestor
  assert.match(brief('debt', '2', `${base}..HEAD`), /^fix diff: n\/a$/m);
  w('runtime/findings/s1-r1.md', `# Findings\nrange: ${base}..${'0'.repeat(40)}\n`); // unknown commit
  assert.match(brief('s1', '2', `${base}..HEAD`), /^fix diff: n\/a$/m);
  w('runtime/findings/s1-r1.md', '# Findings\n'); // no range line
  assert.match(brief('s1', '2', `${base}..HEAD`), /^fix diff: n\/a$/m);
  w('runtime/findings/s1-r1.md', `# Findings\nrange: ${base}..${r1}\n`);
  assert.doesNotMatch(b, /Read all of it/); // fix diff present: no conflicting full-diff instruction
  fs.rmSync(d, { recursive: true, force: true });
});

test('brief review: review-policy is read at the base commit; policy-changed when the diff touches it', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { execFileSync } = require('child_process');
  const cli = path.join(__dirname, '..', 'findings-cli.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: d, encoding: 'utf8' });
  const brief = (range) => {
    const p = execFileSync('node', [cli, 'brief', 'review', 's1', '1', range], { cwd: d, encoding: 'utf8' }).trim();
    return fs.readFileSync(path.join(d, p), 'utf8');
  };
  g('init', '-q'); fs.writeFileSync(path.join(d, 'a'), '1'); g('add', '.'); g('commit', '-qm', 'c0');
  fs.writeFileSync(path.join(d, 'a'), '2'); g('commit', '-qam', 'c1');
  // no policy anywhere: brief unchanged
  let b = brief('HEAD~1..HEAD');
  assert.doesNotMatch(b, /^policy/m); assert.match(b, /^GRAPH: /m);
  assert.ok(!fs.existsSync(path.join(d, 'runtime/briefs/s1-r1.policy.md')));
  // tip-only policy: no policy line, but policy-changed
  fs.mkdirSync(path.join(d, 'docs'));
  fs.writeFileSync(path.join(d, 'docs/review-policy.md'), 'TIP');
  g('add', '.'); g('commit', '-qm', 'c2');
  b = brief('HEAD~1..HEAD');
  assert.doesNotMatch(b, /^policy: /m); assert.match(b, /^policy-changed: yes$/m);
  // base has policy, tip changed it: base content wins
  fs.writeFileSync(path.join(d, 'docs/review-policy.md'), 'CHANGED'); g('commit', '-qam', 'c3');
  b = brief('HEAD~1..HEAD');
  assert.match(b, /^policy: runtime\/briefs\/s1-r1\.policy\.md -- Read it; do not flag what it lists as accepted\.$/m);
  assert.match(b, /^policy-changed: yes$/m); assert.match(b, /^GRAPH: /m);
  assert.strictEqual(fs.readFileSync(path.join(d, 'runtime/briefs/s1-r1.policy.md'), 'utf8'), 'TIP');
  // base has policy, diff does not touch it
  fs.writeFileSync(path.join(d, 'a'), '3'); g('commit', '-qam', 'c4');
  b = brief('HEAD~1..HEAD');
  assert.match(b, /^policy: /m); assert.doesNotMatch(b, /policy-changed/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('brief review: always-read listing, missing paths skipped, caps warn, base-vs-tip', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { execFileSync } = require('child_process');
  const cli = path.join(__dirname, '..', 'findings-cli.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'policy2-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: d, encoding: 'utf8' });
  const brief = () => {
    const p = execFileSync('node', [cli, 'brief', 'review', 's1', '1', 'HEAD~1..HEAD'], { cwd: d, encoding: 'utf8' }).trim();
    return fs.readFileSync(path.join(d, p), 'utf8');
  };
  fs.mkdirSync(path.join(d, 'docs'));
  for (const f of ['a', 'b', 'c', 'd', 'e', 'f']) fs.writeFileSync(path.join(d, f), f);
  const checks = Array.from({ length: 12 }, (_, i) => `- chk${i}: must hold` +
    (i === 3 ? '\n  - keep3 sub' : '') + (i === 10 ? '\n  wrapped10 continuation\n  - sub10 bullet' : '')).join('\n');
  fs.writeFileSync(path.join(d, 'docs/review-policy.md'),
    `## Checks\n${checks}\n\n## Always read\n- a\n- \`missing\`\n- b\n- c\n- d\n- e\n- f\n`);
  g('init', '-q'); g('add', '.'); g('commit', '-qm', 'c0');
  // tip tries to add a path and drop the policy contents: base wins
  fs.writeFileSync(path.join(d, 'docs/review-policy.md'), '## Always read\n- f\n'); g('commit', '-qam', 'c1');
  const b = brief();
  assert.match(b, /^always read: a, b, c, d$/m); // first 5 entries = a, missing, b, c, d; missing skipped
  assert.match(b, /^policy-warning: 12 checks entries \(cap 10\), extra entries ignored; 7 always read entries \(cap 5\), extra entries ignored$/m);
  assert.match(b, /^policy-changed: yes$/m);
  const pol = fs.readFileSync(path.join(d, 'runtime/briefs/s1-r1.policy.md'), 'utf8');
  assert.match(pol, /chk9:/); assert.match(pol, /keep3 sub/); assert.doesNotMatch(pol, /chk10:|wrapped10|sub10|chk11:/);
  assert.doesNotMatch(pol, /^- (f|`missing`)$/m);
  fs.rmSync(d, { recursive: true, force: true });
});

test('dispatch.md "The brief holds:" names every line prefix brief review emits', () => {
  const fs = require('fs'); const path = require('path');
  const root = path.join(__dirname, '..', '..');
  const src = fs.readFileSync(path.join(root, 'lib', 'findings-cli.js'), 'utf8');
  const block = src.slice(src.indexOf('const lines = [', src.indexOf("kind === 'review'")), src.indexOf('text = `${lines.join'));
  const emitted = [...new Set([...block.matchAll(/[`']([A-Za-z][\w -]*?):[ `'$]/g)].map((m) => m[1]))].sort();
  const names = {
    'slice_id': '`slice_id/round/range` line', 'GRAPH': 'code-review-graph marker line', 'diff': 'the diff path',
    'slice': '`slice:` line', 'critic': '`critic:` line', 'policy': '`policy:` line', 'always read': '`always read:`', 'policy-warning': '`policy-warning:`',
    'policy-changed': '`policy-changed: yes`', 'known': '`known:` line', 'round-1 findings': 'round-1 file',
    'fixer report': 'fixer report paths', 'fix diff': '`fix diff:` line', 'changed files': 'changed-file list', 'RESULT_FILE': '`RESULT_FILE:` line',
  };
  assert.deepStrictEqual(emitted, Object.keys(names).sort());
  const d = fs.readFileSync(path.join(root, 'skills', 'lib', 'dispatch.md'), 'utf8').replace(/\s+/g, ' ');
  const s = d.slice(d.indexOf('The brief holds:'), d.indexOf('So it stays small'));
  for (const [k, phrase] of Object.entries(names)) assert.ok(s.includes(phrase), `${k}: ${phrase}`);
});

test('FC slice: fifth acceptance line verbatim after the unchanged four; fixer template line + debt exception', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { execFileSync } = require('child_process');
  const cli = path.join(__dirname, '..', 'findings-cli.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-'));
  fs.mkdirSync(path.join(d, 'runtime/slices'), { recursive: true });
  try {
  const acc = 'tests first and seen RED; a major mutation check';
  fs.writeFileSync(path.join(d, 'runtime/slices/s1.md'), `# Slice · s1\ntier: 2\nfiles: a.js\nacceptance: ${acc}\ntest: node --test a\n`);
  const out = execFileSync('node', [cli, 'slice', 's1'], { cwd: d, encoding: 'utf8' }).trimEnd().split('\n');
  assert.deepStrictEqual(out, ['agent: bajzi:implementer', 'tier: 2', 'files: a.js', 'test: node --test a', `acceptance: ${acc}`]);
  const disp = fs.readFileSync(path.join(__dirname, '..', '..', 'skills', 'lib', 'dispatch.md'), 'utf8');
  assert.match(disp, /<the \.fixer\.md file, verbatim>\nslice acceptance: <acceptance: from FC slice; omit this line for debt>\nTime matters/);
  assert.match(disp, /debt drain leaves it out/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'skills', 'fix', 'SKILL.md'), 'utf8'), /`files:`, `test:` and `acceptance:`/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// ---------- test-gap severity (speed rules) ----------

const GAP_R1 = r1([['F1', 'major'], ['F2', 'test-gap']]);

test('test-gap severity validates in a findings file and is refused in a debt file', () => {
  assert.strictEqual(F.TEST_GAP, 'test-gap');
  assert.ok(!F.SEVERITIES.includes('test-gap'));
  assert.deepStrictEqual(F.validate(GAP_R1).errors, []);
  const debt = '# Debt\n\n## s42/F2 · test-gap · app/F2.py:1\nfinding: f\nif_unfixed: u\n' +
    'why_severity: test-gap - no failing case found; x\ntest: tests/t.py::t (to write)\norigin: s42\nparked: 2026-01-01\n';
  const v = F.validate(debt);
  assert.ok(v.errors.includes('s42/F2: a test gap never parks in debt.md'), v.errors.join(' | '));
  assert.strictEqual(F.debtCapHit(debt).hit, true);
});

test('test-gap requires the attestation why_severity and a named test', () => {
  const noAtt = GAP_R1.replace('test-gap - no failing case found; F2 untested', 'rubric test-gap');
  const v = F.validate(noAtt);
  assert.ok(v.errors.some((e) => e.startsWith('F2: test-gap why_severity must start "test-gap - no failing case found"')), v.errors.join(' | '));
  const none = GAP_R1.replace('tests/t.py::test_F2 (to write)', 'None');
  assert.ok(F.validate(none).errors.includes('F2: test-gap must name the test to write (test: none is not a test gap)'));
});

test('verdict excludes test gaps: FINDINGS n counts only other findings; only test gaps = CLEAN', () => {
  assert.ok(GAP_R1.includes('verdict: FINDINGS 1'));
  assert.deepStrictEqual(F.validate(GAP_R1).errors, []);
  assert.ok(F.validate(GAP_R1.replace('FINDINGS 1', 'FINDINGS 2')).errors.some((e) => e.startsWith('header: verdict')));
  const only = r1([['F2', 'test-gap']]);
  assert.ok(only.includes('verdict: CLEAN'));
  assert.deepStrictEqual(F.validate(only).errors, []);
  assert.ok(F.validate(only.replace('CLEAN', 'FINDINGS 1')).errors.some((e) => e.startsWith('header: verdict')));
});

test('round 2: an open test gap does not count in the verdict', () => {
  const t = r2([['F1', 'major', 'resolved'], ['F2', 'test-gap', 'open']]);
  assert.ok(t.includes('verdict: CLEAN'));
  assert.deepStrictEqual(F.validate(t).errors, []);
});

test('stripForFixer drops test-gap findings; only test gaps -> empty fixer copy', () => {
  const out = F.stripForFixer(GAP_R1);
  assert.ok(out.includes('## F1 ·') && !out.includes('F2') && !out.includes('test_F2'));
  const empty = F.stripForFixer(r1([['F2', 'test-gap']]));
  assert.ok(!empty.includes('## '));
});

test('D4: open test-gap in round 2 -> testGaps, never owner or debt, whatever the fixer report says', () => {
  for (const report of ['FIX s42 DONE 1/2', 'FIX s42 DONE 0/2\nF2 OUT_OF_SLICE', 'FIX s42 DONE 0/2\nF2 ATTEMPTED: x']) {
    const r = close([['F1', 'major', 'resolved'], ['F2', 'test-gap', 'open']], report);
    assert.deepStrictEqual([byId(r.testGaps), r.owner, r.debt, byId(r.resolved)], [['F2'], [], [], ['F1']]);
  }
});

test('D4: a round-1 test gap absent from round 2 is not unaccounted', () => {
  const r = F.applyClosePolicy(r2([['F1', 'major', 'resolved']]), 'FIX s42 DONE 1/1', GAP_R1);
  assert.deepStrictEqual([r.owner, r.debt, r.testGaps], [[], [], []]);
  assert.deepStrictEqual(byId(r.resolved), ['F1']);
});

test('D4: a test gap new in round 2 -> testGaps, not owner', () => {
  const r = F.applyClosePolicy(r2([['F1', 'major', 'resolved'], ['F3', 'test-gap', 'open']]), 'FIX s42 DONE 1/1', r1([['F1', 'major']]));
  assert.deepStrictEqual([byId(r.testGaps), r.owner], [['F3'], []]);
});

test('mergeToDebt refuses a test-gap item', () => {
  const item = { ...F.parse(GAP_R1).findings[1], origin: 's42', parked: 'd' };
  assert.throws(() => F.mergeToDebt('', [item], { origin: 's42', parked: '2026-01-01' }), /test gap never parks in debt/);
});

// ---------- FC sprint / FC gaps ----------

function cliRepo(prefix) {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { execFileSync, spawnSync } = require('child_process');
  const cli = path.join(__dirname, '..', 'findings-cli.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: d, encoding: 'utf8' }).trim();
  const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); };
  const run = (...a) => spawnSync('node', [cli, ...a], { cwd: d, encoding: 'utf8' });
  return { fs, path, d, g, w, run, rm: () => fs.rmSync(d, { recursive: true, force: true }) };
}
const sliceDoc = (id, tier, files, acc, test) => `# Slice · ${id}\ntier: ${tier}\nfiles: ${files}\nacceptance: ${acc}\ntest: ${test}\n`;
// A tier 1 slice makes its plan a harm plan (gated in every repo size): a triaged critic file + a matching Fable approve.
const approve = (t, stem) => {
  t.w(`runtime/critic/${stem}.md`, `# Critic · ${stem}\n\n## Triage\nauto: true\n`);
  t.w(`runtime/critic/${stem}.verdict-r1.md`, `# Verdict · ${stem}\nmodel: fable\nround: 1\nplan-sha256: ${t.run('plan-hash', stem).stdout.trim()}\nverdict: approve\n`);
};

test('FC sprint: writes <stem>.md (lowest tier, union files, joined acceptance, distinct tests) and prints the range from the oldest implement commit', () => {
  const t = cliRepo('sprint-');
  try {
    t.g('init', '-q'); t.w('a', '0'); t.g('add', '.'); t.g('commit', '-qm', 'base');
    const base = t.g('rev-parse', 'HEAD');
    t.w('runtime/slices/sp-t10.md', sliceDoc('sp-t10', 3, 'x.js', 'ten', 'none'));
    t.w('runtime/slices/sp-t2.md', sliceDoc('sp-t2', 2, 'b.js, c.js', 'two', 'node --test b'));
    t.w('runtime/slices/sp-t1.md', sliceDoc('sp-t1', 1, 'a.js, b.js', 'one', 'node --test a'));
    t.w('runtime/slices/sp-t3.md', sliceDoc('sp-t3', 2, 'd.js', 'three', 'node --test b'));
    t.w('runtime/slices/spx-t1.md', sliceDoc('spx-t1', 1, 'zzz', 'other', 'zzz'));
    for (const n of [1, 2]) { t.w(`f${n}`, 'x'); t.g('add', `f${n}`); t.g('commit', '-qm', `sp-t${n}: implement`); }
    t.w('f3', 'x'); t.g('add', 'f3'); t.g('commit', '-qm', 'sp-t3: fix r1 findings');
    const tip = t.g('rev-parse', 'HEAD');
    approve(t, 'sp');
    const r = t.run('sprint', 'sp');
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(r.stdout.trim().split('\n'), ['slice: runtime/slices/sp.md', `range: ${base}..${tip}`]);
    const out = t.fs.readFileSync(t.path.join(t.d, 'runtime/slices/sp.md'), 'utf8');
    assert.strictEqual(out, '# Slice · sp\ngenerated: FC sprint from sp-t1, sp-t2, sp-t3, sp-t10\ntier: 1\n' +
      'files: a.js, b.js, c.js, d.js, x.js\nacceptance: sp-t1: one; sp-t2: two; sp-t3: three; sp-t10: ten\n' +
      'test: ( node --test a ) && ( node --test b )\n');
    const s = t.run('slice', 'sp'); // the generated file parses with the existing slice command
    assert.strictEqual(s.status, 0, s.stderr);
    assert.match(s.stdout, /^agent: bajzi:implementer-risk\ntier: 1\n/);
  } finally { t.rm(); }
});

test('FC sprint: no <stem>-t*.md or no implement commit -> exit 2, nothing written', () => {
  const t = cliRepo('sprint2-');
  try {
    t.g('init', '-q'); t.w('a', '0'); t.g('add', '.'); t.g('commit', '-qm', 'base');
    let r = t.run('sprint', 'sp');
    assert.strictEqual(r.status, 2); assert.match(r.stderr, /no slices runtime\/slices\/sp-t\*\.md/);
    t.w('runtime/slices/sp-t1.md', sliceDoc('sp-t1', 2, 'a.js', 'one', 'none'));
    r = t.run('sprint', 'sp');
    assert.strictEqual(r.status, 2); assert.match(r.stderr, /no "sp-t<N>: implement" commit; nothing to review/);
    assert.ok(!t.fs.existsSync(t.path.join(t.d, 'runtime/slices/sp.md')));
    assert.strictEqual(t.run('sprint', 'Bad Id').status, 2);
  } finally { t.rm(); }
});

test('FC gaps: appends open test gaps once per id and prints the count', () => {
  const t = cliRepo('gaps-');
  try {
    t.w('runtime/findings/s42-r1.md', GAP_R1);
    let r = t.run('gaps', 'runtime/findings/s42-r1.md');
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout.trim(), 'test gaps: 1 new, 1 open -> runtime/findings/test-gaps.md');
    const p = t.path.join(t.d, 'runtime/findings/test-gaps.md');
    const txt = t.fs.readFileSync(p, 'utf8');
    assert.strictEqual(txt, '# Test gaps\n\n- s42/F2 · app/F2.py:1 · defect F2 · tests/t.py::test_F2 (to write)\n');
    r = t.run('gaps', 'runtime/findings/s42-r1.md');
    assert.strictEqual(r.stdout.trim(), 'test gaps: 0 new, 1 open -> runtime/findings/test-gaps.md');
    assert.strictEqual(t.fs.readFileSync(p, 'utf8'), txt);
    t.w('runtime/findings/s43-r1.md', r1([['F1', 'major']]).replace('s42', 's43'));
    assert.strictEqual(t.run('gaps', 'runtime/findings/s43-r1.md').stdout.trim(), 'test gaps: none');
    assert.strictEqual(t.run('gaps').status, 2);
    // validate prints the test-gap count; copy fixer says CLEAN when only gaps remain
    assert.strictEqual(t.run('validate', 'runtime/findings/s42-r1.md').stdout.trim(), 'FINDINGS 1 · blocker 0 · major 1 · minor 0 · nit 0 · test-gap 1');
    t.w('runtime/findings/s44-r1.md', r1([['F2', 'test-gap']]).replace('s42', 's44'));
    assert.strictEqual(t.run('copy', 'fixer', 'runtime/findings/s44-r1.md').stdout.trim(), 'CLEAN: nothing to fix');
  } finally { t.rm(); }
});

test('FC drain: a fresh open test gap goes to test-gaps.md as debt/<id>, never to the owner', () => {
  const t = cliRepo('drain-');
  try {
    const debt = F.mergeToDebt('', [{ id: 'F1', severity: 'minor', location: 'a.py:1', file: 'a.py', finding: 'f', if_unfixed: 'u', why_severity: 'm', test: 'none' }], { origin: 's1', parked: '2026-01-01' });
    t.w('runtime/findings/debt.md', debt);
    const rev = r2([['s1/F1', 'minor', 'resolved'], ['F9', 'major', 'open'], ['F10', 'test-gap', 'open']]).replace('s42', 'debt');
    t.w('runtime/findings/debt-r2.md', rev);
    const r = t.run('drain', 'runtime/findings/debt-r2.md');
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /^new -> needs-owner: F9$/m);
    const owner = t.fs.readFileSync(t.path.join(t.d, 'runtime/findings/needs-owner.md'), 'utf8');
    assert.ok(owner.includes('- drain/F9 · ') && !owner.includes('F10'));
    const gaps = t.fs.readFileSync(t.path.join(t.d, 'runtime/findings/test-gaps.md'), 'utf8');
    assert.ok(gaps.includes('- debt/F10 · app/F10.py:1 · defect F10 · '), gaps);
  } finally { t.rm(); }
});

function sprintTestLine(t, tests) {
  t.g('init', '-q'); t.w('a', '0'); t.g('add', '.'); t.g('commit', '-qm', 'base');
  tests.forEach((x, i) => t.w(`runtime/slices/sq-t${i + 1}.md`, sliceDoc(`sq-t${i + 1}`, 2, `f${i}.js`, 'x', x)));
  t.w('f', 'x'); t.g('add', 'f'); t.g('commit', '-qm', 'sq-t1: implement');
  const r = t.run('sprint', 'sq');
  assert.strictEqual(r.status, 0, r.stderr);
  return t.fs.readFileSync(t.path.join(t.d, 'runtime/slices/sq.md'), 'utf8').match(/^test: (.*)$/m)[1];
}

test('FC sprint: a slice test with ; or || cannot mask another slice failing', () => {
  const t = cliRepo('sprint3-');
  try {
    const line = sprintTestLine(t, ['false', 'true; true']);
    assert.notStrictEqual(require('child_process').spawnSync('bash', ['-c', line], { cwd: t.d }).status, 0, line);
  } finally { t.rm(); }
});

test('FC sprint: a cd in one slice test does not move the next slice test', () => {
  const t = cliRepo('sprint4-');
  try {
    t.fs.mkdirSync(t.path.join(t.d, 'sub'));
    const line = sprintTestLine(t, ['cd sub && true', 'pwd > where.txt']);
    const r = require('child_process').spawnSync('bash', ['-c', line], { cwd: t.d });
    assert.strictEqual(r.status, 0, line);
    assert.ok(t.fs.existsSync(t.path.join(t.d, 'where.txt')), 'second test ran in the repo root');
  } finally { t.rm(); }
});

test('FC sprint: a slice own order survives; env and cd stay isolated; identical tests are written once', () => {
  const run = (line, t, env) => require('child_process').spawnSync('bash', ['-c', line], { cwd: t.d, env: { ...process.env, ...env } });
  let t = cliRepo('sprint5-');
  try {
    const line = sprintTestLine(t, ['x', 'prep && x']);
    assert.strictEqual(line, '( x ) && ( prep && x )');
  } finally { t.rm(); }
  t = cliRepo('sprint6-');
  try {
    t.w('env.sh', 'export LEAK=1\n');
    const line = sprintTestLine(t, ['. ./env.sh && true', 'test -z "$LEAK"']);
    assert.strictEqual(run(line, t).status, 0, line);
  } finally { t.rm(); }
  t = cliRepo('sprint7-');
  try {
    t.fs.mkdirSync(t.path.join(t.d, 'sub')); t.w('marker', 'x');
    const line = sprintTestLine(t, ['cd sub && true', 'test -f marker']);
    assert.strictEqual(run(line, t).status, 0, line);
  } finally { t.rm(); }
  t = cliRepo('sprint8-');
  try {
    assert.strictEqual(sprintTestLine(t, ['node --test a', 'node --test a']), 'node --test a');
  } finally { t.rm(); }
  t = cliRepo('sprint9-');
  try {
    assert.strictEqual(sprintTestLine(t, ['skip', 'node --test a']), 'node --test a');
  } finally { t.rm(); }
});

test('FC drain: two drains with the same fresh test-gap id both keep their gap', () => {
  const t = cliRepo('drain2-');
  try {
    const debt = F.mergeToDebt('', [{ id: 'F1', severity: 'minor', location: 'a.py:1', file: 'a.py', finding: 'f', if_unfixed: 'u', why_severity: 'm', test: 'none' }], { origin: 's1', parked: '2026-01-01' });
    for (const [n, loc] of [[1, 'app/one.py:1'], [2, 'app/two.py:2']]) {
      t.w('runtime/findings/debt.md', debt);
      t.w('runtime/findings/debt-r2.md', r2([['s1/F1', 'minor', 'resolved'], ['F1', 'test-gap', 'open']]).replace('s42', 'debt').replace('app/F1.py:1', loc));
      const r = t.run('drain', 'runtime/findings/debt-r2.md');
      assert.strictEqual(r.status, 0, r.stderr);
    }
    const gaps = t.fs.readFileSync(t.path.join(t.d, 'runtime/findings/test-gaps.md'), 'utf8');
    assert.ok(gaps.includes('app/one.py:1') && gaps.includes('app/two.py:2'), gaps);
  } finally { t.rm(); }
});

// ---------- FC effort / FC preflight ----------

test('FC effort: Tier 2/3 -> medium both rounds; Tier 1, unknown or malformed -> xhigh r1, high r2; bad round or id -> exit 2', () => {
  const t = cliRepo('effort-');
  try {
    const eff = (id, r) => { const x = t.run('effort', id, r); assert.strictEqual(x.status, 0, x.stderr); return x.stdout; };
    const both = (id) => `${eff(id, '1')}|${eff(id, '2')}`;
    t.w('runtime/slices/a1.md', sliceDoc('a1', 1, 'x', 'y', 'z'));
    t.w('runtime/slices/a2.md', sliceDoc('a2', 2, 'x', 'y', 'z'));
    t.w('runtime/slices/a3.md', sliceDoc('a3', 3, 'x', 'y', 'z'));
    t.w('runtime/slices/bad.md', 'garbage\ntier: x\n');
    t.w('runtime/slices/mix.md', 'tier: 2\ntier: 1\n');
    t.w('runtime/slices/none.md', '# Slice · none\nfiles: x\n');
    assert.strictEqual(both('a1'), 'xhigh\n|high\n');
    assert.strictEqual(both('a2'), 'medium\n|medium\n');
    assert.strictEqual(both('a3'), 'medium\n|medium\n');
    assert.strictEqual(both('missing'), 'xhigh\n|high\n');
    assert.strictEqual(both('bad'), 'xhigh\n|high\n');
    assert.strictEqual(both('mix'), 'xhigh\n|high\n');
    assert.strictEqual(both('none'), 'xhigh\n|high\n');
    assert.strictEqual(both('debt'), 'xhigh\n|high\n');
    t.g('init', '-q'); t.w('a', '0'); t.g('add', '.'); t.g('commit', '-qm', 'base');
    for (const n of [1, 2]) { t.w(`f${n}`, 'x'); t.g('add', `f${n}`); t.g('commit', '-qm', `sp-t${n}: implement`); }
    t.w('runtime/slices/sp-t1.md', sliceDoc('sp-t1', 1, 'a', 'one', 'none'));
    t.w('runtime/slices/sp-t2.md', sliceDoc('sp-t2', 2, 'b', 'two', 'none'));
    approve(t, 'sp');
    assert.strictEqual(t.run('sprint', 'sp').status, 0);
    assert.strictEqual(both('sp'), 'xhigh\n|high\n');
    assert.strictEqual(t.run('effort', 'a1', '3').status, 2);
    assert.strictEqual(t.run('effort', 'a1').status, 2);
    assert.strictEqual(t.run('effort', 'Bad Id', '1').status, 2);
    assert.strictEqual(t.run('effort').status, 2);
  } finally { t.rm(); }
});

test('FC preflight: lists tracked files outside files: that hold a changed literal; report only, exit 0', () => {
  const t = cliRepo('preflight-');
  try {
    const pf = () => { const x = t.run('preflight', 'rn'); assert.strictEqual(x.status, 0, x.stderr); return x.stdout.trim().split('\n'); };
    t.w('runtime/slices/rn.md', sliceDoc('rn', 1, 'app.py, ./tests\\test_app.py', 'rename', 'none').replace('test: none', 'changes: english, reading, english\ntest: none'));
    t.w('app.py', 'KINDS = ["english", "reading"]\n');
    t.w('tests/test_app.py', 'english\n');
    t.w('tests/test_english.py', 'assert kind == "english"\n');
    t.w('tests/test_reading.py', 'assert kind == "reading"\n');
    t.w('tests/test_other.py', 'englishness = 1\n');
    t.g('init', '-q'); t.g('add', 'app.py', 'tests'); t.g('commit', '-qm', 'base');
    t.w('untracked.py', 'english\n');
    assert.deepStrictEqual(pf(), [
      'preflight: 2 file(s) outside files: reference changed literals (report only: widen files: or proceed)',
      'tests/test_english.py: english',
      'tests/test_reading.py: reading',
    ]);
    t.w('runtime/slices/rn.md', sliceDoc('rn', 1, 'app.py, tests/test_app.py, tests/test_english.py, tests/test_reading.py', 'r', 'none').replace('test: none', 'changes: english, reading\ntest: none'));
    assert.deepStrictEqual(pf(), ['preflight: clean (2 literal(s), no reference outside files:)']);
    t.w('runtime/slices/rn.md', sliceDoc('rn', 1, 'app.py', 'r', 'none').replace('test: none', 'changes: english, reading\ntest: none'));
    assert.match(pf()[0], /^preflight: 3 file\(s\)/);
    assert.ok(pf().includes('tests/test_app.py: english'));
    t.w('runtime/slices/rn.md', sliceDoc('rn', 1, 'app.py', 'r', 'none'));
    assert.deepStrictEqual(pf(), ['preflight: no changes: field, nothing checked']);
    t.w('runtime/slices/rn.md', sliceDoc('rn', 1, 'app.py', 'r', 'none').replace('test: none', 'changes: english, reading\ntest: none'));
    assert.strictEqual(t.run('slice', 'rn').stdout.trimEnd(), 'agent: bajzi:implementer-risk\ntier: 1\nfiles: app.py\ntest: skip\nacceptance: r');
    t.w('runtime/slices/rn.md', sliceDoc('rn', 1, 'app.py', 'r', 'none'));
    t.w('tests/test_none.py', 'none\n'); t.g('add', 'tests/test_none.py'); t.g('commit', '-qm', 'none');
    for (const v of ['none', ' NONE ']) {
      t.w('runtime/slices/rn.md', sliceDoc('rn', 1, 'app.py', 'r', 'none').replace('test: none', `changes: ${v}\ntest: none`));
      assert.deepStrictEqual(pf(), ['preflight: no changes: field, nothing checked']);
    }
    t.w('runtime/slices/rn.md', sliceDoc('rn', 1, 'app.py', 'r', 'none').replace('test: none', 'changes: none, english\ntest: none'));
    assert.deepStrictEqual(pf().slice(1).sort(), ['tests/test_app.py: english', 'tests/test_english.py: english']);
    t.w('runtime/slices/rn.md', sliceDoc('rn', 1, 'app.py', 'r', 'none').replace('test: none', 'changes: nomatchanywhere\ntest: none'));
    assert.deepStrictEqual(pf(), ['preflight: clean (1 literal(s), no reference outside files:)']);
    assert.strictEqual(t.run('preflight', 'missing').status, 2);
    assert.strictEqual(t.run('preflight', 'Bad Id').status, 2);
  } finally { t.rm(); }
});

test('FC preflight: no git repo -> git grep failed line, exit 0', () => {
  const t = cliRepo('preflight-norepo-');
  try {
    t.w('runtime/slices/rn.md', sliceDoc('rn', 1, 'app.py', 'r', 'none').replace('test: none', 'changes: english\ntest: none'));
    const x = t.run('preflight', 'rn');
    assert.strictEqual(x.status, 0, x.stderr);
    assert.strictEqual(x.stdout.trim(), 'preflight: git grep failed, nothing checked');
  } finally { t.rm(); }
});

// ---------- lifecycle field ----------

test('FC preflight: lifecycle: field warning on M/L repos only (tier 1/2); readSlice parses lifecycle lines', () => {
  const t = cliRepo('lifecycle-');
  try {
    const pf = () => { const x = t.run('preflight', 'lc'); assert.strictEqual(x.status, 0, x.stderr); return x.stdout.trim().split('\n'); };
    const warn = 'preflight: no lifecycle: field (M/L slice)';
    t.w('runtime/slices/lc.md', sliceDoc('lc', 2, 'a.js', 'x', 'none'));
    t.w('.claude/project-profile.json', '﻿{\r\n"size": "M"\r\n}\r\n');
    assert.deepStrictEqual(pf(), [warn, 'preflight: no changes: field, nothing checked']);
    t.w('.claude/project-profile.json', '{"size":"S"}');
    assert.deepStrictEqual(pf(), ['preflight: no changes: field, nothing checked']);
    t.fs.rmSync(t.path.join(t.d, '.claude/project-profile.json'));
    assert.deepStrictEqual(pf(), ['preflight: no changes: field, nothing checked']);
    t.w('.claude/project-profile.json', '{"size":"L"}');
    t.w('runtime/slices/lc.md', sliceDoc('lc', 2, 'a.js', 'x', 'none').replace('test: none', 'lifecycle: none\ntest: none'));
    assert.deepStrictEqual(pf(), ['preflight: no changes: field, nothing checked']);
    t.w('runtime/slices/lc.md', sliceDoc('lc', 3, 'a.js', 'x', 'none'));
    assert.deepStrictEqual(pf(), ['preflight: no changes: field, nothing checked']);
    // readSlice via the CLI module export
    const code = `const c=require(${JSON.stringify(t.path.join(__dirname, '..', 'findings-cli.js'))});` +
      `const r=['two','none','absent'].map((n)=>c.readSlice('lc-'+n).lifecycle);console.log(JSON.stringify(r));`;
    t.w('runtime/slices/lc-two.md', sliceDoc('lc-two', 2, 'a.js', 'x', 'none').replace('test: none', 'lifecycle: a @ db: restart=kept\n  lifecycle:  b @ file: restart=lost  \ntest: none'));
    t.w('runtime/slices/lc-none.md', sliceDoc('lc-none', 2, 'a.js', 'x', 'none').replace('test: none', 'lifecycle: none\ntest: none'));
    t.w('runtime/slices/lc-absent.md', sliceDoc('lc-absent', 2, 'a.js', 'x', 'none'));
    const o = require('child_process').spawnSync('node', ['-e', code], { cwd: t.d, encoding: 'utf8' });
    assert.strictEqual(o.status, 0, o.stderr);
    assert.deepStrictEqual(JSON.parse(o.stdout), [['a @ db: restart=kept', 'b @ file: restart=lost'], [], null]);
  } finally { t.rm(); }
});

// ---------- critic gate (exit 5) ----------

test('FC slice/sprint: M/L plan slice without a ready critic file -> exit 5 naming /bajzi:critic <stem>; ready, non-plan id, S repo -> ok', () => {
  const t = cliRepo('cgate-');
  try {
    t.g('init', '-q'); t.w('a', '0'); t.g('add', '.'); t.g('commit', '-qm', 'base');
    t.w('runtime/slices/gp-t1.md', sliceDoc('gp-t1', 2, 'a.js', 'x', 'none'));
    t.w('runtime/slices/plain.md', sliceDoc('plain', 2, 'a.js', 'x', 'none'));
    t.g('commit', '--allow-empty', '-qm', 'gp-t1: implement');
    t.w('.claude/project-profile.json', '{"size":"M"}');
    for (const args of [['slice', 'gp-t1'], ['sprint', 'gp']]) {
      const r = t.run(...args);
      assert.strictEqual(r.status, 5, args.join(' ') + r.stderr);
      assert.match(r.stderr, /\/bajzi:critic gp\b/);
    }
    assert.strictEqual(t.run('slice', 'plain').status, 0);
    t.w('runtime/critic/gp.md', '# Critic · gp\n\n## Triage\nskipped: hotfix\n');
    assert.strictEqual(t.run('slice', 'gp-t1').status, 0);
    assert.strictEqual(t.run('sprint', 'gp').status, 0);
    t.fs.rmSync(t.path.join(t.d, 'runtime/critic/gp.md'));
    t.w('.claude/project-profile.json', '{"size":"S"}');
    assert.strictEqual(t.run('slice', 'gp-t1').status, 0);
    assert.strictEqual(t.run('sprint', 'gp').status, 0);
  } finally { t.rm(); }
});

for (const [tier, agent] of [[2, 'implementer'], [1, 'implementer-risk']]) {
  test(`FC slice: round-1 findings skip the M repo plan check for tier ${tier}, but not for FC sprint`, () => {
    const t = cliRepo('cgate-');
    try {
      t.w('.claude/project-profile.json', '{"size":"M"}');
      t.w('runtime/slices/gp-t1.md', sliceDoc('gp-t1', tier, 'a.js', 'x', 'none'));
      assert.strictEqual(t.run('slice', 'gp-t1').status, 5);
      t.w('runtime/findings/gp-t1-r1.md', R1.replace('s42', 'gp-t1'));
      const r = t.run('slice', 'gp-t1');
      assert.strictEqual(r.status, 0, r.stderr);
      assert.strictEqual(r.stdout, `agent: bajzi:${agent}\ntier: ${tier}\nfiles: a.js\ntest: skip\nacceptance: x\n`);
      assert.strictEqual(t.run('sprint', 'gp').status, 5);
    } finally { t.rm(); }
  });
}

test('FC slice: an empty, malformed or other slice\'s <id>-r1.md skips nothing: a harm plan still exits 5', () => {
  const t = cliRepo('cgate-');
  try {
    t.w('.claude/project-profile.json', '{"size":"S"}');
    t.w('runtime/slices/hp-t1.md', sliceDoc('hp-t1', 1, 'a.js', 'x', 'none'));
    const stale = ['', 'x', R1.replace('s42', 'other'), R1.replace('round 1', 'round 2'), R1.replace(/^range: .*\n/m, '')];
    for (const text of stale) {
      t.w('runtime/findings/hp-t1-r1.md', text);
      const r = t.run('slice', 'hp-t1');
      assert.strictEqual(r.status, 5, `${JSON.stringify(text.slice(0, 30))}\n${r.stdout}`);
      assert.match(r.stderr, /tier 1 slice hp-t1/);
    }
    t.w('runtime/findings/hp-t1-r1.md', R1.replace('s42', 'hp-t1')); // a valid round-1 file of this slice skips the gate
    const ok = t.run('slice', 'hp-t1');
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^agent: bajzi:implementer-risk\ntier: 1\n/);
  } finally { t.rm(); }
});

// ---------- t4: class / needs_decision / critic fields, fixer rules ----------

const withFields = (extra) => R1.replace(/(## F1 .*\n(?:.*\n){3}test: .*\n)/, `$1${extra}\n`);

test('validate accepts class lifecycle|other, needs_decision and critic; rejects a bad class', () => {
  assert.deepStrictEqual(F.validate(withFields('class: lifecycle\nneeds_decision: keep the draft or drop it\ncritic: S2')).errors, []);
  assert.deepStrictEqual(F.validate(withFields('class: other')).errors, []);
  assert.match(F.validate(withFields('class: logic')).errors.join(';'), /F1: bad class: logic/);
  assert.match(F.validate(withFields('class:')).errors.join(';'), /F1: bad class/);
  assert.match(F.validate(withFields('critic: later')).errors.join(';'), /F1: bad critic: later/);
  assert.match(F.validate(withFields('needs_decision:')).errors.join(';'), /F1: empty needs_decision/);
});

test('stripForFixer keeps needs_decision and directive, strips class, critic and severity', () => {
  const out = F.stripForFixer(withFields('class: lifecycle\nneeds_decision: keep the draft or drop it\ncritic: S2\ndirective: drop it'));
  assert.ok(out.includes('needs_decision: keep the draft or drop it'));
  assert.ok(out.includes('directive: drop it'));
  for (const s of ['class:', 'critic:', 'lifecycle', 'blocker', 'why_severity', 'if_unfixed']) assert.ok(!out.includes(s), `leaked: ${s}`);
});

test('FC effort <id> fix: Tier 1, unknown or missing -> high; Tier 2/3 -> medium; round check unchanged', () => {
  const t = cliRepo('efffix-');
  try {
    const fix = (id) => { const x = t.run('effort', id, 'fix'); assert.strictEqual(x.status, 0, x.stderr); return x.stdout; };
    t.w('runtime/slices/a1.md', sliceDoc('a1', 1, 'x', 'y', 'z'));
    t.w('runtime/slices/a2.md', sliceDoc('a2', 2, 'x', 'y', 'z'));
    t.w('runtime/slices/mix.md', 'tier: 2\ntier: 1\n');
    assert.strictEqual(fix('a1'), 'high\n');
    assert.strictEqual(fix('a2'), 'medium\n');
    assert.strictEqual(fix('mix'), 'high\n');
    assert.strictEqual(fix('missing'), 'high\n');
    assert.strictEqual(t.run('effort', 'a1', '3').status, 2);
  } finally { t.rm(); }
});

test('FC report-check: CAVEAT lines printed; none ok; no CAVEAT line or missing file -> exit 2', () => {
  const t = cliRepo('repchk-');
  try {
    t.w('r/none.md', 'FIX s DONE 1/1\nCAVEAT: none\n');
    t.w('r/text.md', 'FIX s DONE 1/1\nCAVEAT: retry path in b.js not covered\nCAVEAT: none needed here\n');
    t.w('r/missing.md', 'FIX s DONE 1/1\nF2 ATTEMPTED: x\n');
    t.w('r/empty.md', 'FIX s DONE 1/1\nCAVEAT:\n');
    let x = t.run('report-check', 'r/none.md');
    assert.strictEqual(x.status, 0, x.stderr); assert.match(x.stdout, /caveats: none/);
    x = t.run('report-check', 'r/text.md');
    assert.strictEqual(x.status, 0, x.stderr);
    assert.match(x.stdout, /caveats: 2/); assert.match(x.stdout, /CAVEAT: retry path in b\.js not covered/);
    for (const f of ['r/missing.md', 'r/empty.md', 'r/absent.md']) assert.strictEqual(t.run('report-check', f).status, 2, f);
    assert.strictEqual(t.run('report-check').status, 2);
  } finally { t.rm(); }
});

test('FC decisions lists needs_decision findings; FC directive writes/replaces directive: in the fixer copy', () => {
  const t = cliRepo('decis-');
  try {
    const f = 'runtime/findings/s42-r1.md';
    t.w(f, withFields('needs_decision: keep the draft or drop it'));
    let x = t.run('decisions', f);
    assert.strictEqual(x.status, 0, x.stderr);
    assert.match(x.stdout, /^F1 · app\/billing\/retry\.py:41 · keep the draft or drop it$/m);
    assert.ok(!/F2/.test(x.stdout));
    t.w('runtime/findings/none-r1.md', R1.replace('s42', 'none'));
    assert.match(t.run('decisions', 'runtime/findings/none-r1.md').stdout, /decisions: none/);
    assert.strictEqual(t.run('directive', f, 'F1', 'drop it').status, 2, 'no fixer copy yet');
    assert.strictEqual(t.run('copy', 'fixer', f).status, 0);
    const copy = () => t.fs.readFileSync(t.path.join(t.d, 'runtime/findings/s42-r1.fixer.md'), 'utf8');
    assert.strictEqual(t.run('directive', f, 'F1', 'drop it').status, 0);
    assert.strictEqual(t.run('directive', f, 'F1', 'keep it\nand log').status, 0);
    const c = copy();
    assert.strictEqual(c.split('directive:').length, 2, 'replaced, not appended');
    assert.match(c, /^directive: keep it and log$/m);
    assert.match(c.split('## F2')[0], /directive: keep it and log/);
    assert.ok(!c.split('## F2')[1].includes('directive'));
    assert.strictEqual(t.run('directive', f, 'F9', 'x').status, 2);
    assert.strictEqual(t.run('directive', f, 'F1', '  ').status, 2);
  } finally { t.rm(); }
});

// ---------- review-round fixes ----------

test('FC report-check accepts a CAVEAT line behind a list marker or bold', () => {
  const t = cliRepo('repchk2-');
  try {
    for (const [n, line] of [['dash', '- CAVEAT: none'], ['star', '* CAVEAT: none'], ['bold', '**CAVEAT:** none']]) {
      t.w(`r/${n}.md`, `FIX s DONE 1/1\n${line}\n`);
      const x = t.run('report-check', `r/${n}.md`);
      assert.strictEqual(x.status, 0, n + x.stderr); assert.match(x.stdout, /caveats: none/);
    }
  } finally { t.rm(); }
});

test('FC critic-slices refuses before any dispatch when the plan has no slice files', () => {
  const t = cliRepo('cslices-');
  try {
    let x = t.run('critic-slices', 'pl');
    assert.strictEqual(x.status, 2);
    assert.match(x.stderr, /cut the slices first/);
    t.w('runtime/slices/pl-t1.md', 'x');
    x = t.run('critic-slices', 'pl');
    assert.strictEqual(x.status, 0, x.stderr);
  } finally { t.rm(); }
  const skill = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'skills', 'critic', 'SKILL.md'), 'utf8');
  assert.ok(skill.indexOf('critic-slices') > 0 && skill.indexOf('critic-slices') < skill.indexOf('subagent_type'));
});

test('sprint close: the review brief points at the critic file; reviewer tags critic: S<n>; the review skill runs FC ledger', () => {
  const t = cliRepo('bcritic-');
  try {
    t.g('init', '-q'); t.w('a', '1'); t.g('add', '.'); t.g('commit', '-qm', 'a'); t.w('a', '2'); t.g('commit', '-qam', 'b');
    const brief = (s) => t.fs.readFileSync(t.path.join(t.d, t.run('brief', 'review', s, '1', 'HEAD~1..HEAD').stdout.trim()), 'utf8');
    assert.doesNotMatch(brief('pl'), /^critic:/m);
    t.w('runtime/critic/pl.md', '# Critic\n\n## Triage\nskipped: x\n');
    for (const s of ['pl', 'pl-t1']) assert.match(brief(s), /^critic: runtime\/critic\/pl\.md -- .*critic: S<n>/m, s);
    assert.doesNotMatch(brief('debt'), /^critic:/m);
  } finally { t.rm(); }
  const root = require('path').join(__dirname, '..', '..');
  const rd = (p) => require('fs').readFileSync(require('path').join(root, p), 'utf8');
  assert.match(rd('agents/reviewer.md'), /critic: S<n>/);
  assert.match(rd('skills/review/SKILL.md'), /FC ledger "<stem>"/);
});

// ---------- debt.md: lines outside blocks are refused, never dropped ----------

const LEGACY_DEBT = '# Debt\n\n- [2026-11-24] x r2 F6 (minor) a.py:1: text\n';

test('legacy bullet in debt.md: mergeToDebt throws, debtCapHit fails closed', () => {
  assert.throws(() => F.mergeToDebt(LEGACY_DEBT, [], { origin: 's1', parked: '2026-11-26' }), /line 3/);
  const cap = F.debtCapHit(LEGACY_DEBT);
  assert.strictEqual(cap.hit, true);
  assert.match(cap.reasons[0], /outside a debt block/);
});

const ownerOption = 'owner card option (do not recommend it): One more repair round for this slice (bajzi-authorize round3 s42)\n';
for (const [name, severity, mark, option, { missing, r3 } = {}] of [
  ['open major', 'major', 'OUT_OF_SLICE', ownerOption],
  ['escalated minor', 'minor', 'ATTEMPTED: still fails', ownerOption],
  ['escalated nit', 'nit', 'ATTEMPTED: still fails', ''],
  ['missing from r2', 'blocker', 'OUT_OF_SLICE', '', { missing: true }],
  ['r3 exists', 'major', 'OUT_OF_SLICE', '', { r3: true }],
]) {
  test(`FC close owner option: ${name}`, (t) => {
    const repo = cliRepo('close-');
    t.after(repo.rm);
    const rows = [['F1', severity, 'open']];
    // A round-1 finding can itself say open; only round-2 membership counts.
    repo.w('runtime/findings/s42-r1.md', missing ? r1(rows) + 'status: open\n' : r1(rows));
    repo.w('runtime/findings/s42-r2.md', r2(missing ? [] : rows));
    repo.w('runtime/findings/s42-r1.report.md', `FIX s42 DONE 0/1\nF1 ${mark}`);
    if (r3) repo.w('runtime/findings/s42-r3.md', '');
    const res = repo.run('close', 's42');
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(res.stdout, `closed 0 · owner 1 · debt 0\n${option}`);
  });
}

test('findings-cli close: debt.md with a legacy bullet -> exit 4, debt.md untouched', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { spawnSync } = require('child_process');
  const cli = path.join(__dirname, '..', 'findings-cli.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'legacydebt-'));
  const rows = [['F1', 'minor', 'open'], ['F2', 'major', 'open']];
  fs.mkdirSync(path.join(d, 'runtime/findings'), { recursive: true });
  const w = (n, t) => fs.writeFileSync(path.join(d, 'runtime/findings', n), t);
  w('s42-r1.md', r1(rows)); w('s42-r2.md', r2(rows));
  w('s42-r1.report.md', 'FIX s42 DONE 0/2\nF1 OUT_OF_SLICE\nF2 OUT_OF_SLICE');
  w('debt.md', LEGACY_DEBT);
  const run = (...a) => spawnSync('node', [cli, ...a], { cwd: d, encoding: 'utf8' });
  const res = run('close', 's42');
  assert.strictEqual(res.status, 4, res.stderr);
  assert.strictEqual(res.stdout, `closed 0 · owner 1 · debt 1\n${ownerOption}`);
  assert.strictEqual(fs.readFileSync(path.join(d, 'runtime/findings/debt.md'), 'utf8'), LEGACY_DEBT);
  assert.strictEqual(run('check').status, 4);
  fs.rmSync(d, { recursive: true, force: true });
});

const DBLOCK = '## s1/F1 · minor · a.py:1\nfinding: x\norigin: s1\nparked: 2026-11-26\n';
const BUL = '- [2026-11-24] legacy bullet\n';
for (const [pos, text] of [
  ['after a block, blank line', `# Debt\n\n${DBLOCK}\n${BUL}`],
  ['after a block, no blank line', `# Debt\n\n${DBLOCK}${BUL}`],
  ['between blocks', `# Debt\n\n${DBLOCK}\n${BUL}\n${DBLOCK.replace(/F1/, 'F2')}`],
]) {
  test(`legacy bullet in debt.md ${pos}: refused through close`, () => {
    assert.strictEqual(F.validate(text).ok, false);
    assert.throws(() => F.mergeToDebt(text, [], { origin: 's1', parked: '2026-11-26' }), /outside a debt block/);
    assert.strictEqual(F.debtCapHit(text).hit, true);
    const fs = require('fs'); const os = require('os'); const path = require('path');
    const { spawnSync } = require('child_process');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'legacydebt2-'));
    const rows = [['F1', 'minor', 'open']];
    fs.mkdirSync(path.join(d, 'runtime/findings'), { recursive: true });
    const w = (n, t) => fs.writeFileSync(path.join(d, 'runtime/findings', n), t);
    w('s42-r1.md', r1(rows)); w('s42-r2.md', r2(rows));
    w('s42-r1.report.md', 'FIX s42 DONE 0/1\nF1 OUT_OF_SLICE');
    w('debt.md', text);
    const res = spawnSync('node', [path.join(__dirname, '..', 'findings-cli.js'), 'close', 's42'], { cwd: d, encoding: 'utf8' });
    assert.strictEqual(res.status, 4, res.stderr);
    assert.strictEqual(fs.readFileSync(path.join(d, 'runtime/findings/debt.md'), 'utf8'), text);
    fs.rmSync(d, { recursive: true, force: true });
  });
}

// ---------- FC copy fixer --amy / validate round 3 (Amy authorisation) ----------

const AMY = 'c'.repeat(32);
function amyRepo(rows = [['F1', 'major', 'open'], ['F2', 'minor', 'resolved']]) {
  const t = cliRepo('amy-');
  t.w('runtime/findings/s42-r2.md', r2(rows));
  t.log = () => (t.fs.existsSync(t.path.join(t.d, 'runtime/findings/amy-round3.log')) ? t.fs.readFileSync(t.path.join(t.d, 'runtime/findings/amy-round3.log'), 'utf8') : '');
  return t;
}

test('FC copy fixer --amy: writes the fixer copy and one ledger line', () => {
  const t = amyRepo();
  try {
    const r = t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', AMY);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout.trim(), 'runtime/findings/s42-r2.fixer.md');
    assert.ok(!/blocker|major|minor|why_severity/.test(t.fs.readFileSync(t.path.join(t.d, 'runtime/findings/s42-r2.fixer.md'), 'utf8')));
    assert.match(t.log(), new RegExp(`^\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z\\ts42\\t${AMY}\\tamy\\n$`));
  } finally { t.rm(); }
});

test('FC copy fixer --amy: the same id again, or an existing -r3.md, -> exit 3', () => {
  const t = amyRepo();
  try {
    assert.strictEqual(t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', AMY).status, 0);
    const again = t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', AMY);
    assert.strictEqual(again.status, 3);
    assert.match(again.stderr, /already used/);
    t.w('runtime/findings/s42-r3.md', 'x');
    const r3 = t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', 'd'.repeat(32));
    assert.strictEqual(r3.status, 3);
    assert.match(r3.stderr, /s42-r3\.md exists/);
    assert.strictEqual(t.log().split('\n').filter(Boolean).length, 1);
  } finally { t.rm(); }
});

test('FC copy fixer --amy: a second message id for the same slice -> exit 3', () => {
  const t = amyRepo();
  try {
    assert.strictEqual(t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', AMY).status, 0);
    const r = t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', 'd'.repeat(32));
    assert.strictEqual(r.status, 3);
    assert.match(r.stderr, /already had its Amy round 3/);
    assert.strictEqual(t.log().split('\n').filter(Boolean).length, 1);
  } finally { t.rm(); }
});

test('FC copy fixer --amy: the copy names only open findings; all resolved -> CLEAN, no ledger line', () => {
  const t = amyRepo([['F1', 'major', 'open'], ['F2', 'major', 'resolved']]);
  try {
    assert.strictEqual(t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', AMY).status, 0);
    const copy = t.fs.readFileSync(t.path.join(t.d, 'runtime/findings/s42-r2.fixer.md'), 'utf8');
    assert.match(copy, /## F1 /);
    assert.ok(!/F2/.test(copy));
  } finally { t.rm(); }
  const u = amyRepo([['F1', 'major', 'resolved']]);
  try {
    const r = u.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', AMY);
    assert.strictEqual(r.status, 0);
    assert.match(r.stdout, /^CLEAN/);
    assert.strictEqual(u.log(), '');
  } finally { u.rm(); }
});

test('FC copy fixer --amy: bad id format -> exit 2, nothing written', () => {
  const t = amyRepo();
  try {
    for (const id of ['abc', 'C'.repeat(32), 'c'.repeat(31), 'g'.repeat(32), undefined]) {
      const r = id === undefined ? t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy') : t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', id);
      assert.strictEqual(r.status, 2, String(id));
    }
    assert.strictEqual(t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--other', AMY).status, 2);
    assert.strictEqual(t.log(), '');
    assert.ok(!t.fs.existsSync(t.path.join(t.d, 'runtime/findings/s42-r2.fixer.md')));
  } finally { t.rm(); }
});

test('FC copy fixer --amy: a round-1 file, an r3 file -> exit 3; without --amy a round-2 file is still STOP', () => {
  const t = amyRepo();
  try {
    t.w('runtime/findings/s42-r1.md', r1([['F1', 'major', 'open']]));
    assert.strictEqual(t.run('copy', 'fixer', 'runtime/findings/s42-r1.md', '--amy', AMY).status, 3);
    t.w('runtime/findings/s42-r3.md', r2([['F1', 'major', 'open']]).replace('round 2', 'round 3'));
    assert.strictEqual(t.run('copy', 'fixer', 'runtime/findings/s42-r3.md', '--amy', AMY).status, 3);
    assert.strictEqual(t.run('copy', 'fixer', 'runtime/findings/s42-r2.md').status, 3);
    assert.strictEqual(t.log(), '');
  } finally { t.rm(); }
});

test('FC copy fixer --amy: nothing but resolved/test-gap -> CLEAN, no ledger line', () => {
  const t = amyRepo([['G1', 'test-gap', 'open']]);
  try {
    const r = t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', AMY);
    assert.strictEqual(r.status, 0);
    assert.match(r.stdout, /^CLEAN/);
    assert.strictEqual(t.log(), '');
  } finally { t.rm(); }
});

test('FC copy fixer --amy: ledger follows the findings file folder, not cwd; CLAUDE_PROJECT_DIR unset', () => {
  const t = amyRepo();
  try {
    t.w('sub/.keep', '');
    const run = (cwd, ...a) => require('child_process').spawnSync('node', [t.path.join(__dirname, '..', 'findings-cli.js'), ...a], { cwd, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: '' } });
    const sub = t.path.join(t.d, 'sub');
    const r = run(sub, 'copy', 'fixer', '../runtime/findings/s42-r2.md', '--amy', AMY);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(t.log(), new RegExp(`\\ts42\\t${AMY}\\tamy\\n$`));
    assert.ok(!t.fs.existsSync(t.path.join(sub, 'runtime')));
    const again = run(t.d, 'copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', 'd'.repeat(32));
    assert.strictEqual(again.status, 3);
    assert.strictEqual(run(t.d, 'copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', AMY).status, 3);
    t.w('runtime/findings/s42-r3.md', r2([['F1', 'major', 'open']]).replace('round 2', 'round 3'));
    assert.strictEqual(run(sub, 'validate', '../runtime/findings/s42-r3.md').status, 0);
  } finally { t.rm(); }
});

test('FC validate: -r3.md needs a ledger line for its slice; -r4.md is always exit 3', () => {
  const t = amyRepo();
  try {
    const r3 = r2([['F1', 'major', 'open']]).replace('round 2', 'round 3');
    t.w('runtime/findings/s42-r3.md', r3);
    assert.strictEqual(t.run('validate', 'runtime/findings/s42-r3.md').status, 3);
    t.w('runtime/findings/amy-round3.log', `2026-01-01T00:00:00Z\tother\t${AMY}\n`);
    assert.strictEqual(t.run('validate', 'runtime/findings/s42-r3.md').status, 3);
    t.w('runtime/findings/amy-round3.log', `2026-01-01T00:00:00Z\ts42\t${AMY}\n`);
    const ok = t.run('validate', 'runtime/findings/s42-r3.md');
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^FINDINGS 1 /);
    t.w('runtime/findings/s42-r4.md', r3.replace('round 3', 'round 4'));
    assert.strictEqual(t.run('validate', 'runtime/findings/s42-r4.md').status, 3);
    // a r3-named file whose title says another round is still a name error, not a pass
    t.w('runtime/findings/s42-r3.md', r2([['F1', 'major', 'open']]));
    assert.strictEqual(t.run('validate', 'runtime/findings/s42-r3.md').status, 2);
  } finally { t.rm(); }
});

test('FC slice/sprint: a harm plan (tier 1 slice) in an S repo -> exit 5 with the reason; a matching Fable approve opens it; an edit closes it', () => {
  const t = cliRepo('hgate-');
  try {
    t.g('init', '-q'); t.w('a', '0'); t.g('add', '.'); t.g('commit', '-qm', 'base');
    t.w('runtime/slices/hp-t1.md', sliceDoc('hp-t1', 1, 'a.js', 'x', 'none'));
    t.g('commit', '--allow-empty', '-qm', 'hp-t1: implement');
    t.w('.claude/project-profile.json', '{"size":"S"}');
    for (const args of [['slice', 'hp-t1'], ['sprint', 'hp']]) {
      const r = t.run(...args);
      assert.strictEqual(r.status, 5, r.stderr);
      assert.match(r.stderr, /no runtime\/critic\/hp\.md/);
      assert.match(r.stderr, /tier 1 slice hp-t1/);
    }
    t.w('runtime/critic/hp.md', '# Critic · hp\n\n## Triage\nauto: true\n');
    const r = t.run('slice', 'hp-t1');
    assert.strictEqual(r.status, 5);
    assert.match(r.stderr, /tier 1 slice hp-t1/);
    assert.match(r.stderr, /no runtime\/critic\/hp\.verdict/);
    assert.match(r.stderr, /\(run \/bajzi:critic hp --verdict\)\s*$/);
    assert.doesNotMatch(r.stderr, /\(run \/bajzi:critic hp\)/);
    const hash = t.run('plan-hash', 'hp').stdout.trim();
    t.w('runtime/critic/hp.verdict-r1.md', `# Verdict · hp\nmodel: fable\nround: 1\nplan-sha256: ${hash}\nverdict: approve\n`);
    assert.strictEqual(t.run('slice', 'hp-t1').status, 0);
    assert.strictEqual(t.run('sprint', 'hp').status, 0);
    t.w('runtime/slices/hp-t1.md', sliceDoc('hp-t1', 1, 'a.js', 'x edited', 'none'));
    assert.match(t.run('slice', 'hp-t1').stderr, /plan-sha256 mismatch/);
  } finally { t.rm(); }
});

// ---------- the round cap across slice ids (cappedTwin) ----------

function twinRepo() {
  const t = cliRepo('twin-');
  t.g('init', '-q', '-b', 'main');
  const c = (n) => { t.w('f', `${n}\n`); t.g('add', 'f'); t.g('commit', '-qm', `c${n}`); return t.g('rev-parse', 'HEAD'); };
  t.c0 = c(0); t.c1 = c(1); t.c2 = c(2);
  const withRange = (txt, range) => txt.replace(/^range: .*$/m, `range: ${range}`);
  t.cap = (id, range) => t.w(`runtime/findings/${id}-r2.md`, withRange(r2([['F1', 'major', 'open']]), range));
  t.r1 = (id, range) => t.w(`runtime/findings/${id}-r1.md`, withRange(r1([['F1', 'major', 'open']]), range).replace('s42', id));
  return t;
}
const fixerCopy = (t, id) => t.run('copy', 'fixer', `runtime/findings/${id}-r1.md`);

test('FC copy fixer: round 2 STOP points to r2 even when called on r1', () => {
  const t = cliRepo('round-stop-');
  try {
    t.w('runtime/findings/s42-r1.md', R1);
    t.w('runtime/findings/s42-r2.md', r2([['F1', 'major', 'open']]));
    for (const round of [2, 1]) {
      const r = t.run('copy', 'fixer', `runtime/findings/s42-r${round}.md`);
      assert.strictEqual(r.status, 3);
      assert.match(r.stderr, /bajzi-authorize round3 s42/);
      assert.match(r.stderr, /copy fixer "?runtime\/findings\/s42-r2\.md"? --owner <card id>/);
      assert.doesNotMatch(r.stderr, /bajzi-authorize twin|s42-r1\.md/);
    }
  } finally { t.rm(); }
});

function stoppedWithoutRetry(r, reason) {
  assert.strictEqual(r.status, 3, r.stderr);
  assert.match(r.stderr, reason);
  assert.doesNotMatch(r.stderr, /bajzi-authorize|--owner/);
}

for (const round of [2, 1]) {
  test(`FC copy fixer: no owner retry on r${round} when r3 exists`, () => {
    const t = amyRepo();
    try {
      t.w('runtime/findings/s42-r1.md', R1);
      t.w(thirdFile, thirdText);
      stoppedWithoutRetry(t.run('copy', 'fixer', `runtime/findings/s42-r${round}.md`), /round 3 was already run/);
    } finally { t.rm(); }
  });
}

test('FC copy fixer: no owner retry for a capped twin when its own r3 exists', () => {
  const t = twinRepo();
  try {
    t.cap('y', `${t.c0}..${t.c2}`); t.r1('x', `${t.c0}..${t.c2}`);
    t.w('runtime/findings/x-r3.md', thirdText.replace('s42', 'x'));
    stoppedWithoutRetry(fixerCopy(t, 'x'), /round 3 was already run/);
  } finally { t.rm(); }
});

test('FC copy fixer: no owner retry for an invalid slice id or a missing or mismatched r2 target', () => {
  const t = cliRepo('round-target-');
  try {
    const file = 'runtime/findings/s42-r2.md';
    const second = r2([['F1', 'major', 'open']]);
    t.w('runtime/findings/alias.md', second);
    stoppedWithoutRetry(t.run('copy', 'fixer', 'runtime/findings/alias.md'), /s42-r2\.md/);
    t.w(file, second.replace('s42', 'other'));
    t.w('runtime/findings/s42-r1.md', R1);
    stoppedWithoutRetry(fixerCopy(t, 's42'), /s42-r2\.md/);
    t.w(file, second.replace('s42', 'BAD'));
    stoppedWithoutRetry(t.run('copy', 'fixer', file), /slice id/);
  } finally { t.rm(); }
});

test('FC copy fixer: no owner retry for a misnamed capped twin', () => {
  const t = twinRepo();
  try {
    t.cap('y', `${t.c0}..${t.c2}`); t.r1('x', `${t.c0}..${t.c2}`);
    t.fs.renameSync(t.path.join(t.d, 'runtime/findings/x-r1.md'), t.path.join(t.d, 'runtime/findings/alias-r1.md'));
    stoppedWithoutRetry(fixerCopy(t, 'alias'), /x-r1\.md/);
  } finally { t.rm(); }
});

test('FC copy fixer: a new slice id re-covering a capped slice range on the same line -> exit 3 naming it', () => {
  const t = twinRepo();
  try {
    t.cap('y', `${t.c0}..${t.c2}`); t.r1('x', `${t.c0}..${t.c2}`);
    const r = fixerCopy(t, 'x');
    assert.strictEqual(r.status, 3, r.stderr);
    assert.match(r.stderr, /re-covers y's range/);
    assert.match(r.stderr, /bajzi-authorize twin x/);
    assert.match(r.stderr, /copy fixer "?runtime\/findings\/x-r1\.md"? --owner <card id>/);
    assert.ok(!t.fs.existsSync(t.path.join(t.d, 'runtime/findings/x-r1.fixer.md')));
  } finally { t.rm(); }
});

test('FC copy fixer: a strict prefix of the capped range (shares its first commit) -> exit 3 naming it', () => {
  const t = twinRepo();
  try {
    t.cap('y', `${t.c0}..${t.c2}`); t.r1('x', `${t.c0}..${t.c1}`);
    const r = fixerCopy(t, 'x');
    assert.strictEqual(r.status, 3, r.stderr);
    assert.match(r.stderr, /re-covers y's range/);
  } finally { t.rm(); }
});

test('FC copy fixer: a range starting exactly at the capped tip, or a parallel branch, or a stale sha passes', () => {
  const t = twinRepo();
  try {
    t.cap('y', `${t.c0}..${t.c1}`); t.r1('x', `${t.c1}..${t.c2}`);
    assert.strictEqual(fixerCopy(t, 'x').status, 0);
    t.g('checkout', '-q', '-b', 'side', t.c0); t.w('g', '1\n'); t.g('add', 'g'); t.g('commit', '-qm', 's'); const side = t.g('rev-parse', 'HEAD');
    t.g('checkout', '-q', 'main');
    t.cap('p', `${t.c0}..${side}`); t.r1('x2', `${t.c0}..${t.c2}`); t.fs.rmSync(t.path.join(t.d, 'runtime/findings/y-r2.md'));
    assert.strictEqual(fixerCopy(t, 'x2').status, 0);
    t.cap('z', `${t.c0}..${'e'.repeat(40)}`); t.r1('x3', `${t.c0}..${t.c2}`);
    assert.strictEqual(fixerCopy(t, 'x3').status, 0);
  } finally { t.rm(); }
});

test('FC copy fixer: a range wholly before the capped slice, or a capped slice merged after the tip, passes', () => {
  const t = twinRepo();
  try {
    t.cap('y', `${t.c1}..${t.c2}`); t.r1('x', `${t.c0}..${t.c1}`);
    assert.strictEqual(fixerCopy(t, 'x').status, 0);
    t.g('checkout', '-q', '-b', 'side', t.c0); t.w('g', '1\n'); t.g('add', 'g'); t.g('commit', '-qm', 's'); const side = t.g('rev-parse', 'HEAD');
    t.g('checkout', '-q', 'main'); t.g('merge', '-q', '--no-ff', '-m', 'm', 'side');
    t.cap('p', `${t.c0}..${side}`); t.r1('x2', `${t.c0}..${t.c1}`); t.fs.rmSync(t.path.join(t.d, 'runtime/findings/y-r2.md'));
    assert.strictEqual(fixerCopy(t, 'x2').status, 0);
  } finally { t.rm(); }
});

test('FC copy fixer --amy: a twin of a slice with an Amy ledger row -> exit 3', () => {
  const t = twinRepo();
  try {
    t.cap('y', `${t.c0}..${t.c2}`);
    t.w('runtime/findings/x-r2.md', r2([['F1', 'major', 'open']]).replace(/^range: .*$/m, `range: ${t.c0}..${t.c2}`).replace('s42', 'x'));
    t.w('runtime/findings/amy-round3.log', `2026-12-03T00:00:00.000Z\ty\t${'a'.repeat(32)}\n`);
    const r = t.run('copy', 'fixer', 'runtime/findings/x-r2.md', '--amy', AMY);
    assert.strictEqual(r.status, 3, r.stderr);
    assert.match(r.stderr, /re-covers y's range/);
    assert.ok(!t.fs.existsSync(t.path.join(t.d, 'runtime/findings/x-r2.fixer.md')));
  } finally { t.rm(); }
});

test('brief: every diff-review brief carries one RESULT_FILE line (class and round in the path) that the context guard accepts; dispatch.md gives implement/fix the same line', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { execFileSync } = require('child_process');
  const { decide } = require('../../hooks/node/context-guard');
  const cli = path.join(__dirname, '..', 'findings-cli.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-rf-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: d, encoding: 'utf8' });
  g('init', '-q'); fs.writeFileSync(path.join(d, 'a'), '1'); g('add', '.'); g('commit', '-qm', 'a');
  fs.writeFileSync(path.join(d, 'a'), '2'); g('commit', '-qam', 'b');
  const run = (...a) => fs.readFileSync(path.join(d, execFileSync('node', [cli, ...a], { cwd: d, encoding: 'utf8' }).trim()), 'utf8');
  const passes = (prompt) => decide({ hook_event_name: 'PreToolUse', tool_name: 'Agent', session_id: 'x', tool_input: { prompt } },
    { nowMs: Date.now(), dir: d, env: { ORCH_CTX_LIMIT_TOKENS: '200000' } }).kind === 'allow';
  const r1 = run('brief', 'review', 's1', '1', 'HEAD~1..HEAD');
  assert.strictEqual(r1.match(/^RESULT_FILE: .*$/gm).length, 1);
  assert.match(r1, /^RESULT_FILE: runtime\/results\/s1-review-r1\.md$/m);
  assert.ok(passes(r1), 'review round 1');
  fs.mkdirSync(path.join(d, 'runtime/findings'), { recursive: true });
  fs.writeFileSync(path.join(d, 'runtime/findings/s1-r1.md'), '# Findings · s1 · round 1\nrange: a..b\n');
  fs.writeFileSync(path.join(d, 'runtime/findings/s1-r1.report.md'), 'x');
  const r2 = run('brief', 'review', 's1', '2', 'HEAD~1..HEAD');
  assert.match(r2, /^RESULT_FILE: runtime\/results\/s1-rereview-r2\.md$/m);
  assert.ok(passes(r2), 'review round 2');
  const dispatch = fs.readFileSync(path.join(__dirname, '..', '..', 'skills', 'lib', 'dispatch.md'), 'utf8');
  const tpl = /`(RESULT_FILE: runtime\/results\/<slice>-<class>-r<round>\.md)`/.exec(dispatch);
  assert.ok(tpl, 'dispatch.md names the template line');
  for (const cls of ['implement', 'fix']) {
    assert.ok(passes(`slice text\n${tpl[1].replace('<slice>', 's1').replace('<class>', cls).replace('<round>', '1')}\nTime matters here.`), cls);
  }
  fs.rmSync(d, { recursive: true, force: true });
});

test('brief calibrate: one per-run lowercase RESULT_FILE line the guard accepts; two briefs in the same second get different result files', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { execFileSync } = require('child_process');
  const { decide } = require('../../hooks/node/context-guard');
  const cli = path.join(__dirname, '..', 'findings-cli.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-cal-'));
  fs.mkdirSync(path.join(d, 'runtime/findings'), { recursive: true });
  fs.writeFileSync(path.join(d, 'runtime/findings/debt.blind.md'), '# Blind re-rate · debt\n');
  const run = () => fs.readFileSync(path.join(d, execFileSync('node', [cli, 'brief', 'calibrate'], { cwd: d, encoding: 'utf8' }).trim()), 'utf8');
  const nameOf = (t) => /^RESULT_FILE: runtime\/results\/(debt-calibrate-[a-z0-9._-]+\.md)$/m.exec(t)[1];
  const b1 = run();
  assert.strictEqual(b1.match(/^RESULT_FILE: .*$/gm).length, 1, 'exactly one RESULT_FILE line');
  assert.match(nameOf(b1), /^debt-calibrate-\d{8}-\d{6}-[a-z0-9]{6}\.md$/, 'compact lowercase stamp + per-call suffix, no T/Z/colon');
  assert.notStrictEqual(nameOf(b1), nameOf(run()), 'identical clock second still differs: the random per-call suffix decides');
  assert.strictEqual(decide({ hook_event_name: 'PreToolUse', tool_name: 'Agent', session_id: 'x',
    tool_input: { prompt: b1, run_in_background: true } },
  { nowMs: Date.now(), dir: d, env: { ORCH_CTX_LIMIT_TOKENS: '200000' } }).kind, 'allow', 'the real calibrate brief passes the app-pane guard');
  fs.rmSync(d, { recursive: true, force: true });
});

test('debt_skill_and_dispatch_table_name_no_debt_rerate_txt: the reply goes to the brief\'s RESULT_FILE only', () => {
  const fs = require('fs'); const path = require('path');
  const skill = fs.readFileSync(path.join(__dirname, '..', '..', 'skills', 'debt', 'SKILL.md'), 'utf8');
  const dispatch = fs.readFileSync(path.join(__dirname, '..', '..', 'skills', 'lib', 'dispatch.md'), 'utf8');
  assert.ok(!skill.includes('debt.rerate.txt'), 'debt/SKILL.md has no debt.rerate.txt');
  assert.ok(!dispatch.includes('debt.rerate.txt'), 'dispatch.md has no debt.rerate.txt');
  const step3 = /3\. `FC calibrate ([^`]+)`/.exec(skill);
  assert.ok(step3 && /RESULT_FILE/i.test(step3[1]), 'debt step 3 re-rates the brief\'s RESULT_FILE path');
  assert.match(dispatch, /\| calibrate \| reviewer \| `calibrate debt` \| `FC brief calibrate` \| the brief's `RESULT_FILE:` path \(`runtime\/results\/debt-calibrate-/);
});


// Owner and Amy authorisations share single-use ids; only Amy is capped per slice.
const OWNER_ID = 'e'.repeat(32);
const ownerCopy = (t, name, ...args) => t.run('copy', 'fixer', `runtime/findings/${name}.md`, '--owner', OWNER_ID, ...args);
const ledgerFile = 'runtime/findings/amy-round3.log';
const thirdFile = 'runtime/findings/s42-r3.md';
const thirdText = r2([['F1', 'major', 'open']]).replace('round 2', 'round 3');

test('copy --owner r2 writes only open findings and one owner-round3 row, excluding Amy and replays', () => {
  const t = amyRepo();
  try {
    const r = ownerCopy(t, 's42-r2');
    assert.strictEqual(r.status, 0, r.stderr);
    const copy = t.fs.readFileSync(t.path.join(t.d, r.stdout.trim()), 'utf8');
    assert.match(copy, /## F1 /);
    assert.doesNotMatch(copy, /F2|major|why_severity/);
    const row = t.log();
    assert.match(row, new RegExp(`^\\S+\\ts42\\t${OWNER_ID}\\towner-round3\\n$`));
    assert.strictEqual(t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', AMY).status, 3);
    t.w('runtime/findings/other-r2.md', r2([['F1', 'major', 'open']]).replace('s42', 'other'));
    assert.strictEqual(ownerCopy(t, 'other-r2').status, 3);
    assert.strictEqual(t.log(), row);
    t.w(thirdFile, thirdText);
    assert.strictEqual(t.run('validate', thirdFile).status, 0);
  } finally { t.rm(); }
});

test('copy --owner: CLEAN, invalid ids, conflicting flags and existing r3 never spend a card', () => {
  const t = amyRepo([['F1', 'major', 'resolved']]);
  try {
    const file = 'runtime/findings/s42-r2.md';
    for (const args of [['--owner'], ['--owner', 'x'], ['--owner', OWNER_ID.toUpperCase()],
      ['--owner', OWNER_ID, '--amy', AMY], ['--amy', AMY, '--owner', OWNER_ID]]) {
      assert.strictEqual(t.run('copy', 'fixer', file, ...args).status, 2);
    }
    assert.match(ownerCopy(t, 's42-r2').stdout, /^CLEAN/);
    t.w(thirdFile, thirdText);
    assert.strictEqual(ownerCopy(t, 's42-r2').status, 3);
    assert.strictEqual(ownerCopy(t, 's42-r3').status, 3);
    assert.strictEqual(t.log(), '');
  } finally { t.rm(); }
});

test('validate X-r3.md with only an owner-twin row exits 3', () => {
  const t = amyRepo();
  try {
    t.w(thirdFile, thirdText);
    t.w(ledgerFile, `date\ts42\t${OWNER_ID}\towner-twin\n`);
    assert.strictEqual(t.run('validate', thirdFile).status, 3);
  } finally { t.rm(); }
});

test('round 3 after owner-twin on the same slice needs a fresh owner card and no existing r3', () => {
  const t = amyRepo();
  try {
    const file = 'runtime/findings/s42-r2.md';
    const prior = `date\ts42\t${'b'.repeat(32)}\towner-twin\n`;
    t.w(ledgerFile, prior);
    const amy = t.run('copy', 'fixer', file, '--amy', AMY);
    assert.strictEqual(amy.status, 3);
    assert.match(amy.stderr, /already had its extra round/);
    const replay = t.run('copy', 'fixer', file, '--owner', 'b'.repeat(32));
    assert.strictEqual(replay.status, 3);
    assert.match(replay.stderr, /already used/);
    t.w(thirdFile, thirdText);
    const past = ownerCopy(t, 's42-r2');
    assert.strictEqual(past.status, 3);
    assert.match(past.stderr, /round 3 was already run/);
    assert.strictEqual(t.log(), prior);
    t.fs.unlinkSync(t.path.join(t.d, thirdFile));
    const owner = ownerCopy(t, 's42-r2');
    assert.strictEqual(owner.status, 0, owner.stderr);
    assert.match(t.log(), new RegExp(`^${prior}\\S+\\ts42\\t${OWNER_ID}\\towner-round3\\n$`));
  } finally { t.rm(); }
});

test('mixed 3/4-column ledger: 3-column row counts as amy', () => {
  const t = amyRepo();
  try {
    t.w(ledgerFile, `date\tother\t${'b'.repeat(32)}\towner-twin\ndate\ts42\t${AMY}\n`);
    t.w(thirdFile, thirdText);
    assert.strictEqual(t.run('validate', thirdFile).status, 0);
    t.fs.unlinkSync(t.path.join(t.d, thirdFile));
    assert.strictEqual(ownerCopy(t, 's42-r2').status, 0);
    t.w(thirdFile, thirdText);
    t.w(ledgerFile, `date\ts42\t${AMY}\tamy\n`);
    assert.strictEqual(t.run('validate', thirdFile).status, 0);
  } finally { t.rm(); }
});

test('copy --owner on r1 with an existing r2 exits 3 and writes no ledger row', () => {
  const t = twinRepo();
  try {
    const range = `${t.c0}..${t.c2}`;
    t.r1('x', range); t.cap('y', range); t.cap('x', range);
    const r = ownerCopy(t, 'x-r1');
    assert.strictEqual(r.status, 3);
    assert.match(r.stderr, /x-r2.md exists/);
    assert.ok(!t.fs.existsSync(t.path.join(t.d, ledgerFile)));
  } finally { t.rm(); }
});

test('plain copy of X-r1.md passes the twin STOP once X has an owner-twin row', () => {
  const t = twinRepo();
  try {
    const range = `${t.c0}..${t.c2}`;
    t.r1('x', range);
    const unneeded = ownerCopy(t, 'x-r1');
    assert.strictEqual(unneeded.status, 3);
    assert.match(unneeded.stderr, /--owner not needed/);
    assert.ok(!t.fs.existsSync(t.path.join(t.d, ledgerFile)));
    t.cap('y', range);
    assert.strictEqual(fixerCopy(t, 'x').status, 3);
    const r = ownerCopy(t, 'x-r1');
    assert.strictEqual(r.status, 0, r.stderr);
    const log = () => t.fs.readFileSync(t.path.join(t.d, ledgerFile), 'utf8');
    const row = log();
    assert.match(row, new RegExp(`^\\S+\\tx\\t${OWNER_ID}\\towner-twin\\n$`));
    const file = t.path.join(t.d, r.stdout.trim());
    const copy = t.fs.readFileSync(file, 'utf8');
    t.fs.unlinkSync(file);
    assert.strictEqual(fixerCopy(t, 'x').status, 0);
    assert.strictEqual(t.fs.readFileSync(file, 'utf8'), copy);
    assert.strictEqual(ownerCopy(t, 'x-r1').status, 3);
    assert.strictEqual(log(), row);
    t.cap('x', range);
    assert.strictEqual(fixerCopy(t, 'x').status, 3);
  } finally { t.rm(); }
});

for (const kind of ['amy', 'owner-twin', 'owner-round3']) {
  test(`round 3 twin check: an ${kind} row stops Amy but an owner card overrides it`, () => {
    const t = twinRepo();
    try {
      const range = `${t.c0}..${t.c2}`;
      t.cap('y', range); t.cap('s42', range);
      const prior = `date\ty\t${AMY}\t${kind}\n`;
      t.w(ledgerFile, prior);
      const amy = t.run('copy', 'fixer', 'runtime/findings/s42-r2.md', '--amy', OWNER_ID);
      assert.strictEqual(amy.status, 3);
      assert.match(amy.stderr, /y already had its extra round/);
      const owner = ownerCopy(t, 's42-r2');
      assert.strictEqual(owner.status, 0, owner.stderr);
      assert.match(t.fs.readFileSync(t.path.join(t.d, owner.stdout.trim()), 'utf8'), /## F1 /);
      const log = t.fs.readFileSync(t.path.join(t.d, ledgerFile), 'utf8');
      assert.match(log, new RegExp(`^${prior}\\S+\\ts42\\t${OWNER_ID}\\towner-round3\\n$`));
    } finally { t.rm(); }
  });
}
