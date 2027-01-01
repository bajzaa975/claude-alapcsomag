'use strict';
// Per-subagent effort values, effort on every routing line, pacing sentence placement.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const B = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(B, ...p), 'utf8');
const PACING = 'Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.';

test('agents carry the documented effort', () => {
  const want = { reviewer: 'high', implementer: 'medium', 'implementer-risk': 'high', fixer: 'medium' };
  for (const [a, e] of Object.entries(want)) {
    const fm = read('agents', `${a}.md`).split('---')[1];
    assert.match(fm, new RegExp(`^effort: ${e}$`, 'm'), a);
  }
});

test('every DAY-RUN-RULES routing line names an effort', () => {
  const t = read('skills', 'mode', 'DAY-RUN-RULES.md');
  const rows = t.split('ROUTING TABLE')[1].split('ESCALATION LADDER')[0].split('\n').filter(l => l.startsWith('- '));
  assert.ok(rows.length >= 8);
  for (const r of rows) {
    if (/^- design\/planning/.test(r)) continue; // ORCH main thread, no dispatch
    assert.match(r, /\b(low|medium|high|xhigh)\b/, r);
  }
  assert.match(t, /whole-branch review -> fresh REVIEWER.*medium.*high/);
  assert.match(t, /`effort` parameter/);
});

test('pacing sentence in work briefs, not in review briefs', () => {
  const rules = read('skills', 'mode', 'DAY-RUN-RULES.md');
  const norm = s => s.replace(/\s+/g, ' ');
  assert.ok(norm(rules).includes(PACING));
  assert.ok(read('skills', 'mode', 'templates', 'dispatch-explore.md').includes(PACING));
  const d = read('skills', 'lib', 'dispatch.md');
  const fixer = d.split('## Fixer brief')[1];
  assert.ok(fixer.includes(PACING));
  assert.strictEqual(d.split(PACING).length, 2, 'only the fixer brief carries it in dispatch.md');
  assert.ok(!d.split('## Fixer brief')[0].includes(PACING));
  for (const f of fs.readdirSync(path.join(B, 'skills'))) {
    if (!/review|debug/.test(f)) continue;
    const dir = path.join(B, 'skills', f);
    for (const x of fs.readdirSync(dir, { recursive: true })) {
      const p = path.join(dir, x);
      if (fs.statSync(p).isFile() && /\.md$/.test(p)) assert.ok(!fs.readFileSync(p, 'utf8').includes(PACING), p);
    }
  }
});

test('implement and fix briefs end with the pacing sentence; dispatch.md implement row names it', () => {
  for (const t of ['dispatch-implement.md', 'dispatch-fix.md']) {
    assert.ok(read('skills', 'mode', 'templates', t).trimEnd().endsWith(PACING), t);
  }
  const row = read('skills', 'lib', 'dispatch.md').split('\n').find(l => l.startsWith('| implement |'));
  assert.match(row, /pacing sentence/);
});

test('review brief sources do not carry the pacing sentence', () => {
  assert.ok(!read('skills', 'mode', 'templates', 'dispatch-review.md').includes(PACING));
  assert.ok(!read('lib', 'findings-cli.js').includes(PACING)); // the FC brief generator's template text
});

test('fix row: implementer model, medium, high for a risk-bearing slice', () => {
  const row = read('skills', 'mode', 'DAY-RUN-RULES.md').split('\n').find(l => l.startsWith('- fix review findings'));
  assert.match(row, /medium/);
  assert.match(row, /high.*risk|risk.*high/);
});

test('dispatch.md dispatch step names the effort parameter and level-specific review', () => {
  const step = read('skills', 'lib', 'dispatch.md').split('2. **Dispatch**')[1].split('3. **Log**')[0];
  assert.match(step, /`effort`/);
  assert.match(step, /at L0 use a fresh Claude reviewer/);
  assert.match(step, /fix medium, high for a risk-bearing slice/);
  assert.doesNotMatch(step, /fix medium, risk slice high/);
});

test('spec agent contract names the optional effort key', () => {
  const s = fs.readFileSync(path.join(B, '..', 'docs', 'bajzi-package-spec.md'), 'utf8');
  const sec = s.split('### 6.12')[1].split('| Agent |')[0];
  assert.match(sec, /`effort`/);
  assert.doesNotMatch(sec, /no frontmatter\s+key outside `name`\/`description`\/`model`\/`tools`\)/);
});

test('DAY-RUN-RULES and dispatch.md name FC effort and medium for Tier 2/3 reviews', () => {
  for (const f of [['skills', 'mode', 'DAY-RUN-RULES.md'], ['skills', 'lib', 'dispatch.md']]) {
    const t = read(...f);
    assert.match(t, /FC effort/, f.join('/'));
    assert.match(t, /Tier 2\/3[^.]*medium/, f.join('/'));
  }
});

test('dispatch.md and the fix skill route the fixer effort through FC effort <id> fix and the CAVEAT check', () => {
  assert.match(read('skills', 'lib', 'dispatch.md'), /`FC effort "<slice-id>" fix`/);
  const fix = read('skills', 'fix', 'SKILL.md').replace(/\s+/g, ' ');
  assert.match(fix, /FC effort "<slice-id>" fix/);
  assert.match(fix, /FC report-check/);
  assert.match(fix, /FC decisions/);
  assert.match(fix, /FC directive/);
  assert.match(fix, /fixer report had no CAVEAT line/);
  assert.match(fix, /Round 2 still runs/);
});

test('review SKILL step 2 names FC effort per round; implement SKILL has step 2a FC preflight', () => {
  const step = read('skills', 'review', 'SKILL.md').split(/^2\. /m)[1].split(/^3\. /m)[0];
  assert.match(step, /FC effort "<slice-id>" <round>/);
  assert.match(read('skills', 'implement', 'SKILL.md'), /^2a\. `FC preflight/m);
});

test('L0 night reviewer agent: night BRIEF, spec Invariant 3 and both READMEs name the same one', () => {
  const brief = read('skills', 'night-run', 'templates', 'BRIEF.md.tmpl');
  const otherwise = brief.split('<!-- OTHERWISE -->')[1].split('<!-- END QUALITY -->')[0];
  const agent = (otherwise.match(/\| reviewer\s*\|\s*Agent `([^`]+)`/) || [])[1];
  assert.equal(agent, 'general-purpose');
  const norm = s => s.replace(/\s+/g, ' ');
  const spec = fs.readFileSync(path.join(B, '..', 'docs', 'bajzi-package-spec.md'), 'utf8');
  const inv3 = norm(spec.split('3. Every diff and whole-branch review')[1].split('At L2/L3 review by writer family')[0]);
  assert.ok(inv3.includes('night run') && inv3.includes('`' + agent + '`'), 'Invariant 3 names the L0 night reviewer agent');
  for (const p of [['..', 'README.md'], ['..', 'bajzi', 'README.md']]) {
    const t = norm(read(...p));
    const i = t.indexOf('`bajzi:reviewer` Agent each round');
    assert.ok(i >= 0, `${p.join('/')}: L0 round rule present`);
    const around = t.slice(i, i + 400);
    assert.ok(around.includes('night run') && around.includes('`' + agent + '`'), `${p.join('/')}: night exception names the same agent`);
  }
});
