'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const C = require('../critic');

const CLI = path.join(__dirname, '..', 'findings-cli.js');
function repo(profile, crlf) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-critic-'));
  if (profile !== undefined) {
    fs.mkdirSync(path.join(d, '.claude'));
    let t = typeof profile === 'string' ? profile : JSON.stringify(profile, null, 2);
    if (crlf) t = '﻿' + t.replace(/\n/g, '\r\n');
    fs.writeFileSync(path.join(d, '.claude', 'project-profile.json'), t);
  }
  return d;
}
const sc = (n, slice, conf = 'high') => `## S${n} · ${slice} · ${conf}\ntrigger: t${n}\nbreaks: b${n}\ntest: x${n}\n\n`;
const HEAD = '# Critic · p\nmodel: fable\n\n';
function plan(d, stem, text, slices = 2) {
  fs.mkdirSync(path.join(d, 'runtime', 'critic'), { recursive: true });
  fs.mkdirSync(path.join(d, 'runtime', 'slices'), { recursive: true });
  for (let i = 1; i <= slices; i++) fs.writeFileSync(path.join(d, 'runtime', 'slices', `${stem}-t${i}.md`), 'tier: 2\n');
  fs.writeFileSync(path.join(d, 'runtime', 'critic', `${stem}.md`), text);
}

test('projectSize: M from a BOM+CRLF profile; missing/bad -> null', () => {
  assert.strictEqual(C.projectSize(repo({ size: 'M' }, true)), 'M');
  assert.strictEqual(C.projectSize(repo()), null);
  assert.strictEqual(C.projectSize(repo('{oops')), null);
  assert.strictEqual(C.projectSize(repo({ size: 'XL' })), null);
});

test('criticModel: opus, absent = fable, invalid throws', () => {
  assert.strictEqual(C.criticModel(repo({ plan_critic_model: 'opus' })), 'opus');
  assert.strictEqual(C.criticModel(repo({ size: 'M' })), 'fable');
  assert.strictEqual(C.criticModel(repo()), 'fable');
  assert.throws(() => C.criticModel(repo({ plan_critic_model: 'claude-opus-4-1' })), /plan_critic_model/);
});

test('parseCritic: header, scenarios, triage', () => {
  const p = C.parseCritic(HEAD + sc(1, 'p-t1') + sc(2, 'p-t2', 'low') + '## Triage\nauto: true\nS1: accept\nS2: reject\n');
  assert.strictEqual(p.header.model, 'fable');
  assert.deepStrictEqual(p.scenarios.map((s) => [s.id, s.slice, s.confidence, s.trigger]), [['S1', 'p-t1', 'high', 't1'], ['S2', 'p-t2', 'low', 't2']]);
  assert.deepStrictEqual(p.triage, { auto: true, skipped: null, verdicts: { S1: 'accept', S2: 'reject' } });
  assert.strictEqual(C.parseCritic(HEAD + '## Triage\nskipped: hotfix\n').triage.skipped, 'hotfix');
});

test('criticCheck: limits, unknown slice, bad confidence', () => {
  const ids = ['p-t1', 'p-t2'];
  assert.deepStrictEqual(C.criticCheck(HEAD + sc(1, 'p-t1') + sc(2, 'p-t2'), ids), []);
  assert.match(C.criticCheck(HEAD + [1, 2, 3, 4].map((n) => sc(n, 'p-t1')).join(''), ids).join('\n'), /more than 3/);
  const eleven = Array.from({ length: 11 }, (_, i) => sc(i + 1, i % 2 ? 'p-t1' : 'p-t2')).join('');
  assert.match(C.criticCheck(HEAD + eleven, ids).join('\n'), /more than 10/);
  assert.match(C.criticCheck(HEAD + sc(1, 'p-t9'), ids).join('\n'), /unknown slice/);
  assert.match(C.criticCheck(HEAD + sc(1, 'p-t1', 'sure'), ids).join('\n'), /confidence/);
});

test('criticReady: missing, partial, empty skipped -> false; full, skipped, auto -> true', () => {
  const d = repo({ size: 'M' });
  assert.strictEqual(C.criticReady(d, 'p').ok, false);
  const body = HEAD + sc(1, 'p-t1') + sc(2, 'p-t2');
  plan(d, 'p', body);
  assert.strictEqual(C.criticReady(d, 'p').ok, false);
  plan(d, 'p', body + '## Triage\nS1: accept\n');
  assert.strictEqual(C.criticReady(d, 'p').ok, false);
  plan(d, 'p', body + '## Triage\nskipped:\n');
  assert.strictEqual(C.criticReady(d, 'p').ok, false);
  plan(d, 'p', body + '## Triage\nS1: accept\nS2: reject\n');
  assert.strictEqual(C.criticReady(d, 'p').ok, true);
  plan(d, 'p', body + '## Triage\nskipped: hotfix\n');
  assert.strictEqual(C.criticReady(d, 'p').ok, true);
  plan(d, 'p', body + '## Triage\nauto: true\nS1: accept\nS2: reject\n');
  assert.strictEqual(C.criticReady(d, 'p').ok, true);
});

test('FC critic-model / critic-check / critic-ready', () => {
  const d = repo({ size: 'M', plan_critic_model: 'opus' });
  const run = (...a) => spawnSync('node', [CLI, ...a], { cwd: d, encoding: 'utf8' });
  assert.strictEqual(run('critic-model').stdout.trim(), 'opus');
  plan(d, 'p', HEAD + sc(1, 'p-t1'));
  assert.strictEqual(run('critic-check', 'p').status, 0);
  assert.strictEqual(run('critic-ready', 'p').status, 5);
  plan(d, 'p', HEAD + sc(1, 'p-t1') + '## Triage\nS1: accept\n');
  assert.strictEqual(run('critic-ready', 'p').status, 0);
  plan(d, 'p', HEAD + sc(1, 'p-t7'));
  assert.strictEqual(run('critic-check', 'p').status, 2);
  fs.writeFileSync(path.join(d, '.claude', 'project-profile.json'), '{"plan_critic_model":"gpt"}');
  assert.strictEqual(run('critic-model').status, 2);
});

test('criticCheck: a scenario heading in any other shape is an error naming its id', () => {
  const errs = C.criticCheck(HEAD + '## S2 · p-t1 · high (stateful)\ntrigger: a\nbreaks: b\ntest: c\n', ['p-t1']);
  assert.match(errs.join('\n'), /S2: .*heading/);
});

test('started: header is exposed as an ISO string or null; an unparseable value is a criticCheck error', () => {
  const ok = C.parseCritic(HEAD + 'started: 2026-11-10T08:00:00Z\n' + sc(1, 'p-t1'));
  assert.strictEqual(ok.header.started, '2026-11-10T08:00:00Z');
  assert.strictEqual(C.parseCritic(HEAD + sc(1, 'p-t1')).header.started, null);
  assert.deepStrictEqual(C.criticCheck(HEAD + 'started: 2026-11-10T08:00:00Z\n' + sc(1, 'p-t1'), ['p-t1']), []);
  assert.match(C.criticCheck(HEAD + 'started: yesterday\n' + sc(1, 'p-t1'), ['p-t1']).join('\n'), /started:/);
});

// ---------- Fable plan gate: harm, verdict files, plan hash ----------
const wr = (d, f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
const TRIAGED = HEAD + sc(1, 'h-t1') + '## Triage\nS1: accept\n';
function harmRepo(profile = { size: 'S' }, planText = '# plan\n', tier = 2) {
  const d = repo(profile);
  wr(d, 'runtime/plans/h.md', planText);
  wr(d, 'runtime/slices/h-t1.md', `# Slice · h-t1\ntier: ${tier}\n`);
  wr(d, 'runtime/critic/h.md', TRIAGED);
  return d;
}
const verdict = (d, n, { model = 'fable', verdict: v = 'approve', hash, extra = '' } = {}) =>
  wr(d, `runtime/critic/h.verdict-r${n}.md`, `# Verdict · h\nmodel: ${model}\nround: ${n}\nplan-sha256: ${hash || C.planHash(d, 'h')}\nverdict: ${v}\n${extra}\n## Findings\nverdict: changes\n`);

test('harmOf: tier-1 slice, tags, none, missing line with/without the plan-v1 marker, unknown value fails closed', () => {
  assert.deepStrictEqual(C.harmOf(harmRepo({ size: 'S' }, '# p\n', 1), 'h').harm, true);
  assert.match(C.harmOf(harmRepo({ size: 'S' }, '# p\n', 1), 'h').why, /tier 1 slice h-t1/);
  const h = C.harmOf(harmRepo({ size: 'S' }, '# p\nharm: docs, Deploy\n'), 'h');
  assert.strictEqual(h.harm, true); assert.match(h.why, /deploy/);
  assert.strictEqual(C.harmOf(harmRepo({ size: 'S' }, '# p\nharm: none\n'), 'h').harm, false);
  assert.strictEqual(C.harmOf(harmRepo({ size: 'S' }, '# p\nstandard: plan-v1\n'), 'h').harm, true);
  assert.match(C.harmOf(harmRepo({ size: 'S' }, '# p\nstandard: plan-v1\n'), 'h').why, /no harm: line/);
  assert.strictEqual(C.harmOf(harmRepo({ size: 'S' }, '# p\nstandard: plan-v1\nharm: none\n'), 'h').harm, false);
  assert.strictEqual(C.harmOf(harmRepo({ size: 'S' }, '# p\n'), 'h').harm, false); // legacy, tier 2
  assert.strictEqual(C.harmOf(harmRepo({ size: 'S' }, '# p\nharm: whatever\n'), 'h').harm, true);
});

test('harmOf and planHash read docs/superpowers/plans/<stem>.md too', () => {
  const d = harmRepo({ size: 'S' }, '# p\n');
  fs.rmSync(path.join(d, 'runtime', 'plans'), { recursive: true });
  assert.strictEqual(C.harmOf(d, 'h').harm, false);
  wr(d, 'docs/superpowers/plans/h.md', '# p\nharm: money\n');
  assert.strictEqual(C.harmOf(d, 'h').harm, true);
  const a = C.planHash(d, 'h');
  wr(d, 'docs/superpowers/plans/h.md', '# p\nharm: money \n');
  assert.notStrictEqual(C.planHash(d, 'h'), a);
});

test('harmOf and planHash read both plan files when both exist', () => {
  const d = harmRepo({ size: 'S' }, '# p\nharm: none\n');
  assert.strictEqual(C.harmOf(d, 'h').harm, false);
  wr(d, 'docs/superpowers/plans/h.md', '# p\nharm: deploy\n');
  assert.strictEqual(C.harmOf(d, 'h').harm, true);
  const a = C.planHash(d, 'h');
  wr(d, 'docs/superpowers/plans/h.md', '# p\nharm: deploy\nedit\n');
  assert.notStrictEqual(C.planHash(d, 'h'), a);
});

test('criticReady: every early refusal of a harm plan names the harm reason; non-harm text unchanged', () => {
  const d = harmRepo({ size: 'S' }, '# p\nharm: live\n');
  fs.rmSync(path.join(d, 'runtime', 'critic', 'h.md'));
  assert.match(C.criticReady(d, 'h').why, /^harm plan \(harm: live\): no runtime\/critic\/h\.md/);
  wr(d, 'runtime/critic/h.md', HEAD + '## Triage\n');
  assert.match(C.criticReady(d, 'h').why, /harm: live/);
  wr(d, 'runtime/critic/h.md', HEAD + sc(1, 'h-t1'));
  assert.match(C.criticReady(d, 'h').why, /harm plan \(harm: live\): no ## Triage/);
  const n = harmRepo({ size: 'M' }, '# p\nharm: none\n');
  fs.rmSync(path.join(n, 'runtime', 'critic', 'h.md'));
  assert.strictEqual(C.criticReady(n, 'h').why, 'no runtime/critic/h.md');
});

test('verdictOf: "changes (owner x)" is refused, naming the expected form', () => {
  const d = harmRepo({ size: 'S' }, '# p\nharm: data\n');
  verdict(d, 1, { verdict: 'changes (owner card-7)' });
  const r = C.criticReady(d, 'h');
  assert.strictEqual(r.ok, false);
  assert.match(r.why, /verdict: approve \(owner <card id>\)/);
});

test('pendingHarm: first harm plan without a current approve, else null', () => {
  const d = harmRepo({ size: 'S' }, '# p\nharm: money\n');
  assert.strictEqual(C.pendingHarm(d).stem, 'h');
  verdict(d, 1);
  assert.strictEqual(C.pendingHarm(d), null);
});

test('criticReady: non-harm unchanged (skipped ok); harm plan refuses skipped, no verdict, changes, not fable, stale hash', () => {
  const ok = harmRepo({ size: 'M' }, '# p\nharm: none\n');
  wr(ok, 'runtime/critic/h.md', HEAD + '## Triage\nskipped: hotfix\n');
  assert.strictEqual(C.criticReady(ok, 'h').ok, true);
  const d = harmRepo({ size: 'S' }, '# p\nharm: live\n');
  assert.match(C.criticReady(d, 'h').why, /no runtime\/critic\/h.verdict/);
  assert.match(C.criticReady(d, 'h').why, /harm: live/);
  wr(d, 'runtime/critic/h.md', HEAD + '## Triage\nskipped: hotfix\n');
  assert.match(C.criticReady(d, 'h').why, /skipped: is refused/);
  wr(d, 'runtime/critic/h.md', TRIAGED);
  verdict(d, 1, { verdict: 'changes' });
  assert.match(C.criticReady(d, 'h').why, /is changes/);
  verdict(d, 1, { model: 'opus' });
  assert.match(C.criticReady(d, 'h').why, /not fable/);
  verdict(d, 1);
  assert.strictEqual(C.criticReady(d, 'h').ok, true);
  wr(d, 'runtime/plans/h.md', '# p\nharm: live\nedited\n');
  assert.match(C.criticReady(d, 'h').why, /plan-sha256 mismatch/);
  wr(d, 'runtime/plans/h.md', '# p\nharm: live\n');
  assert.strictEqual(C.criticReady(d, 'h').ok, true);
  wr(d, 'runtime/slices/h-t1.md', '# Slice · h-t1\ntier: 2\nedited\n');
  assert.match(C.criticReady(d, 'h').why, /plan-sha256 mismatch/);
  assert.strictEqual(C.verdictOf(d, 'h').verdict, 'approve'); // body "verdict:" after the first ## is not the header
});

test('criticReady: the highest round wins; an owner override line is accepted and tied to the hash', () => {
  const d = harmRepo({ size: 'S' }, '# p\nharm: data\n');
  verdict(d, 1);
  verdict(d, 2, { verdict: 'changes' });
  assert.strictEqual(C.criticReady(d, 'h').ok, false);
  verdict(d, 2, { verdict: 'approve (owner card-7)' });
  assert.strictEqual(C.criticReady(d, 'h').ok, true);
  assert.match(C.criticReady(d, 'h').why, /owner/);
  wr(d, 'runtime/plans/h.md', '# p\nharm: data\nmore\n');
  assert.strictEqual(C.criticReady(d, 'h').ok, false);
});

test('verdictNext: 1; n+1 after an approve with a changed plan (no cap); fix first; two changes -> owner', () => {
  const d = harmRepo({ size: 'S' }, '# p\nharm: auth\n');
  assert.deepStrictEqual(C.verdictNext(d, 'h'), { round: 1 });
  verdict(d, 1);
  assert.deepStrictEqual(C.verdictNext(d, 'h'), { approved: 1 });
  wr(d, 'runtime/slices/h-t1.md', '# Slice · h-t1\ntier: 2\nedited\n');
  assert.deepStrictEqual(C.verdictNext(d, 'h'), { round: 2 });
  verdict(d, 2);
  wr(d, 'runtime/slices/h-t1.md', '# Slice · h-t1\ntier: 2\nedited again\n');
  assert.deepStrictEqual(C.verdictNext(d, 'h'), { round: 3 });
  const e = harmRepo({ size: 'S' }, '# p\nharm: auth\n');
  verdict(e, 1, { verdict: 'changes' });
  assert.strictEqual(C.verdictNext(e, 'h').code, 2);
  assert.match(C.verdictNext(e, 'h').why, /fix the plan first/);
  wr(e, 'runtime/plans/h.md', '# p\nharm: auth\nfixed\n');
  assert.deepStrictEqual(C.verdictNext(e, 'h'), { round: 2 });
  verdict(e, 2, { verdict: 'changes' });
  assert.strictEqual(C.verdictNext(e, 'h').code, 3);
  assert.match(C.verdictNext(e, 'h').why, /owner/);
});

test('owner approve on the unchanged plan after r1+r2 changes opens the gate; a later plan edit closes it again (Fable round 3)', () => {
  const d = harmRepo({ size: 'S' }, '# p\nharm: auth\n');
  verdict(d, 1, { verdict: 'changes' });
  wr(d, 'runtime/plans/h.md', '# p\nharm: auth\nfixed\n');
  verdict(d, 2, { verdict: 'changes' });
  assert.strictEqual(C.verdictNext(d, 'h').code, 3); // exit 3 before any plan edit
  verdict(d, 2, { verdict: 'approve (owner c1)' });
  assert.strictEqual(C.criticReady(d, 'h').ok, true);
  wr(d, 'runtime/plans/h.md', '# p\nharm: auth\nedited after the owner\n');
  assert.strictEqual(C.criticReady(d, 'h').ok, false);
  assert.deepStrictEqual(C.verdictNext(d, 'h'), { round: 3 });
});

test('verdictNext: r1 changes, r2 changes: plan unchanged -> exit 3; plan edited after r2 -> round 3 (Fable, not owner)', () => {
  const d = harmRepo({ size: 'S' }, '# p\nharm: auth\n');
  verdict(d, 1, { verdict: 'changes' });
  wr(d, 'runtime/plans/h.md', '# p\nharm: auth\nfixed\n');
  verdict(d, 2, { verdict: 'changes' });
  assert.strictEqual(C.verdictNext(d, 'h').code, 3);
  wr(d, 'runtime/plans/h.md', '# p\nharm: auth\nowner asked edits\n');
  assert.deepStrictEqual(C.verdictNext(d, 'h'), { round: 3 });
});

test('harmOf is per plan file: runtime plan-v1 without harm line + docs harm: none -> harm (and the swapped pair)', () => {
  const d = harmRepo({ size: 'S' }, '# p\nstandard: plan-v1\n');
  fs.rmSync(path.join(d, 'runtime', 'slices', 'h-t1.md'));
  wr(d, 'docs/superpowers/plans/h.md', '# p\nharm: none\n');
  assert.strictEqual(C.harmOf(d, 'h').harm, true);
  wr(d, 'runtime/plans/h.md', '# p\nharm: none\n');
  wr(d, 'docs/superpowers/plans/h.md', '# p\nstandard: plan-v1\n');
  assert.strictEqual(C.harmOf(d, 'h').harm, true);
  wr(d, 'docs/superpowers/plans/h.md', '# p\nharm: none\n');
  assert.strictEqual(C.harmOf(d, 'h').harm, false);
});

test('FC plan-hash / verdict-next / critic-ready / slice in an S repo with a harm plan', () => {
  const d = harmRepo({ size: 'S' }, '# p\nharm: guards\n');
  const run = (...a) => spawnSync('node', [CLI, ...a], { cwd: d, encoding: 'utf8' });
  assert.strictEqual(run('harm', 'h').stdout.trim(), 'harm: guards');
  assert.strictEqual(run('plan-hash', 'h').stdout.trim(), C.planHash(d, 'h'));
  assert.strictEqual(run('verdict-next', 'h').stdout.trim(), '1');
  const s = run('slice', 'h-t1');
  assert.strictEqual(s.status, 5);
  assert.match(s.stderr, /harm: guards/);
  assert.strictEqual(run('critic-ready', 'h').status, 5);
  assert.match(run('critic-ready', 'h').stderr, /\(run \/bajzi:critic h --verdict\)\s*$/); // triaged harm plan: names only --verdict
  assert.doesNotMatch(run('critic-ready', 'h').stderr, /\(run \/bajzi:critic h\)/);
  verdict(d, 1);
  assert.strictEqual(run('critic-ready', 'h').status, 0);
  assert.match(run('verdict-next', 'h').stdout, /^approved/);
  verdict(d, 1, { verdict: 'changes' });
  assert.strictEqual(run('verdict-next', 'h').status, 2);
  verdict(d, 2, { verdict: 'changes' });
  assert.strictEqual(run('verdict-next', 'h').status, 3);
});

// ---------- plan-v1 template + FC plan-check ----------
const FULL = ['# p', 'standard: plan-v1', 'harm: none', 'Goal: g', 'Scope: s', "Acceptance (owner's words): \"a\"", 'Four limits: money no · keys no · deletion no · outside party no',
  'Tier: 2', 'Done: d', 'Review: r', 'Estimate: e', '', '## Slices', '1. h-t1'].join('\n') + '\n';
const lacking = (label) => FULL.split('\n').filter((l) => !l.startsWith(label)).join('\n');
const runIn = (d, ...a) => spawnSync('node', [CLI, ...a], { cwd: d, encoding: 'utf8' });

test('plan-check: complete plan exit 0', () => {
  const r = runIn(harmRepo({ size: 'S' }, FULL), 'plan-check', 'h');
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /plan-check: ok/);
});

test('plan-check: a filled value containing <...> text is filled; a lone placeholder value is still missing', () => {
  const filled = FULL.replace('Goal: g', 'Goal: a <-> b sync').replace('"a"', '"FC plan-check <stem> exits 0"');
  const r = runIn(harmRepo({ size: 'S' }, filled), 'plan-check', 'h');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /missing field/);
  for (const [from, to, label] of [['Goal: g', 'Goal: <one sentence>', 'Goal'], ['"a"', '"<the owner\'s own wording>"', 'Acceptance']]) {
    const m = runIn(harmRepo({ size: 'S' }, FULL.replace(from, to)), 'plan-check', 'h');
    assert.strictEqual(m.status, 2, label);
    assert.ok(m.stderr.includes(`missing field: ${label}`), m.stderr);
  }
});

test('plan-check: each missing field is named, exit 2', () => {
  for (const label of ['Goal', 'Scope', 'Acceptance', 'harm', 'Tier', 'Four limits', '## Slices', 'Done', 'Review', 'Estimate']) {
    const r = runIn(harmRepo({ size: 'S' }, lacking(label)), 'plan-check', 'h');
    assert.strictEqual(r.status, 2, label);
    assert.ok(r.stderr.includes(`missing field: ${label}`), `${label}: ${r.stderr}`);
  }
  const two = runIn(harmRepo({ size: 'S' }, lacking('Goal').replace('Done: d\n', '')), 'plan-check', 'h');
  assert.match(two.stderr, /field: Goal/);
  assert.match(two.stderr, /field: Done/);
});

test('plan-check: four limits line must name all four with yes/no', () => {
  const r = runIn(harmRepo({ size: 'S' }, FULL.replace(' · keys no · deletion no', ' · deletion <yes/no>')), 'plan-check', 'h');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /Four limits \(keys, deletion yes\/no\)/);
  assert.doesNotMatch(r.stderr, /money|outside/);
});

test('plan-check: a plan without the marker is legacy (exit 0); a missing plan exits 2', () => {
  const r = runIn(harmRepo({ size: 'S' }, '# p\nharm: none\n'), 'plan-check', 'h');
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /plan-check: legacy plan \(no standard marker\)/);
  assert.strictEqual(runIn(repo({ size: 'S' }), 'plan-check', 'zz').status, 2);
});

test('plan-check reads docs/superpowers/plans/<stem>.md too', () => {
  const d = repo({ size: 'S' });
  wr(d, 'docs/superpowers/plans/h.md', lacking('Done'));
  const r = runIn(d, 'plan-check', 'h');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /field: Done/);
});

test('the template carries the marker and every label; filled in, it passes plan-check', () => {
  const t = fs.readFileSync(path.join(__dirname, '..', '..', 'templates', 'plan.md'), 'utf8');
  assert.match(t, /^standard: plan-v1$/m);
  const d = repo({ size: 'S' });
  wr(d, 'runtime/plans/h.md', t);
  assert.ok(C.planCheck(d, 'h').missing.includes('Goal')); // placeholders are not answers
  assert.strictEqual(C.harmOf(d, 'h').harm, true); // the unfilled harm: line fails closed
  // only harm and the four limits filled: every other field is still named
  const part = t.replace(/^harm:.*$/m, 'harm: none').replace(/<yes\/no>/g, 'no');
  wr(d, 'runtime/plans/h.md', part);
  const r = runIn(d, 'plan-check', 'h');
  assert.strictEqual(r.status, 2);
  for (const f of ['Goal', 'Scope', 'Acceptance', 'Tier', 'Done', 'Review', 'Estimate']) assert.ok(r.stderr.includes(`missing field: ${f}`), f);
  assert.doesNotMatch(r.stderr, /missing field: (harm|Four limits|## Slices)/);
  // all of them filled
  const full = part.replace(/^(Goal|Scope|Acceptance[^:\n]*|Tier|Done|Review|Estimate):.*$/gm, '$1: x');
  wr(d, 'runtime/plans/h.md', full);
  assert.deepStrictEqual(C.planCheck(d, 'h').missing, []);
});

test('FC slice refuses a harm: none plan-v1 plan with a missing field (S, XS, no profile), exit 2 naming it', () => {
  for (const profile of [{ size: 'S' }, { size: 'XS' }, undefined]) {
    const d = harmRepo(profile, lacking('Done'));
    wr(d, 'runtime/slices/h-t1.md', '# Slice · h-t1\ntier: 2\nfiles: a.js\nacceptance: x\ntest: none\n');
    const r = runIn(d, 'slice', 'h-t1');
    assert.strictEqual(r.status, 2, JSON.stringify(profile));
    assert.match(r.stderr, /missing field: Done/);
    wr(d, 'runtime/plans/h.md', FULL);
    assert.strictEqual(runIn(d, 'slice', 'h-t1').status, 0);
  }
});
