'use strict';
// The plan critic's deterministic half: project size, critic model, critic-file parse/check, readiness.
// File format: header `key: value` lines (`started: <ISO-UTC>` = critic dispatch time), `## S<n> · <slice-id> · <high|medium|low>` scenarios (fields
// trigger / breaks / test), then `## Triage` (`auto: true`, `skipped: <reason>`, `S<n>: accept|reject`).
// Harm plans (a tier 1 slice, or a `harm:` tag in the plan) additionally need a Fable verdict file
// `runtime/critic/<stem>.verdict-r<n>.md` (header: model, round, plan-sha256, verdict) whose plan-sha256 matches the plan + slices now.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { SIZES } = require('../skills/project-setup/kit');
const MODELS = ['sonnet', 'opus', 'haiku', 'fable'];
const CONF = ['high', 'medium', 'low'];
const MAX_PER_SLICE = 3;
const MAX_TOTAL = 10;
const HARM_TAGS = ['live', 'deploy', 'data', 'money', 'secrets', 'delete', 'migration', 'auth', 'guards'];

function profile(cwd) {
  try { return JSON.parse(fs.readFileSync(path.join(cwd, '.claude', 'project-profile.json'), 'utf8').replace(/^﻿/, '')); } catch { return null; }
}
function projectSize(cwd) {
  const p = profile(cwd);
  return p && SIZES.includes(p.size) ? p.size : null;
}
function criticModel(cwd) {
  const p = profile(cwd);
  if (!p || p.plan_critic_model === undefined) return 'fable';
  if (!MODELS.includes(p.plan_critic_model)) throw new Error(`plan_critic_model must be one of ${MODELS.join('|')}: ${JSON.stringify(p.plan_critic_model)}`);
  return p.plan_critic_model;
}

function parseCritic(text) {
  const header = {};
  const scenarios = [];
  let triage = null;
  let cur = null;
  const section = { kind: 'header' };
  for (const line of String(text).split(/\r?\n/)) {
    const h = line.match(/^## (S\d+) · (\S+) · (\S+)\s*$/);
    if (h) { cur = { id: h[1], slice: h[2], confidence: h[3] }; scenarios.push(cur); section.kind = 'scenario'; continue; }
    const bad = line.match(/^## (S\d+)\b/);
    if (bad) { cur = { id: bad[1], slice: '', confidence: '', malformed: true }; scenarios.push(cur); section.kind = 'scenario'; continue; }
    if (/^## Triage\s*$/.test(line)) { triage = { auto: false, skipped: null, verdicts: {} }; section.kind = 'triage'; continue; }
    if (/^#{1,2} /.test(line) && section.kind === 'header') continue;
    const kv = line.match(/^([A-Za-z][\w-]*):[ \t]*(.*?)\s*$/);
    if (!kv) continue;
    if (section.kind === 'header') header[kv[1]] = kv[2];
    else if (section.kind === 'scenario') { if (['trigger', 'breaks', 'test'].includes(kv[1]) && !(kv[1] in cur)) cur[kv[1]] = kv[2]; }
    else if (kv[1] === 'auto') triage.auto = kv[2] === 'true';
    else if (kv[1] === 'skipped') triage.skipped = kv[2];
    else if (/^S\d+$/.test(kv[1]) && (kv[2] === 'accept' || kv[2] === 'reject')) triage.verdicts[kv[1]] = kv[2];
  }
  const st = header.started;
  const startedOk = typeof st === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(st) && Number.isFinite(Date.parse(st));
  const startedBad = typeof st === 'string' && !startedOk;
  header.started = startedOk ? st : null;
  return { header, startedBad, scenarios, triage: triage || { auto: false, skipped: null, verdicts: {} }, hasTriage: triage !== null };
}

function criticCheck(text, sliceIds) {
  const errors = [];
  const { scenarios, startedBad } = parseCritic(text);
  if (startedBad) errors.push('started: must be an ISO UTC time like 2026-11-10T08:00:00Z');
  const per = {};
  const seen = new Set();
  for (const s of scenarios) {
    if (seen.has(s.id)) errors.push(`${s.id}: duplicate scenario id`);
    seen.add(s.id);
    if (s.malformed) { errors.push(`${s.id}: heading must be "## S<n> · <slice-id> · <high|medium|low>"`); continue; }
    if (!sliceIds.includes(s.slice)) errors.push(`${s.id}: unknown slice id ${s.slice}`);
    if (!CONF.includes(s.confidence)) errors.push(`${s.id}: confidence must be high|medium|low, got ${s.confidence}`);
    for (const f of ['trigger', 'breaks', 'test']) if (!s[f]) errors.push(`${s.id}: missing ${f}:`);
    per[s.slice] = (per[s.slice] || 0) + 1;
  }
  for (const [sl, n] of Object.entries(per)) if (n > MAX_PER_SLICE) errors.push(`${sl}: more than ${MAX_PER_SLICE} scenarios (${n})`);
  if (scenarios.length > MAX_TOTAL) errors.push(`more than ${MAX_TOTAL} scenarios in the plan (${scenarios.length})`);
  return errors;
}

function sliceIds(cwd, stem) {
  const re = new RegExp(`^(${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-t\\d+)\\.md$`);
  try { return fs.readdirSync(path.join(cwd, 'runtime', 'slices')).map((f) => (f.match(re) || [])[1]).filter(Boolean); } catch { return []; }
}

// Every existing plan file of the stem (runtime/plans first): the plan that runs may be either one.
function planFiles(cwd, stem) {
  return ['runtime/plans', 'docs/superpowers/plans'].map((d) => path.join(cwd, d, `${stem}.md`)).filter((p) => fs.existsSync(p));
}
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

// {harm, why}: harmful via a tier 1 slice, a harm: tag, or (plan-v1 plans only) a missing harm: line. Unknown harm: values fail closed.
function harmOf(cwd, stem) {
  const t1 = sliceIds(cwd, stem).sort().filter((id) => /^tier:[ \t]*1[ \t]*\r?$/m.test(readText(path.join(cwd, 'runtime', 'slices', `${id}.md`))));
  if (t1.length) return { harm: true, why: `tier 1 slice ${t1.join(', ')}` };
  // Per file, never merged: one harmful plan file makes the plan harmful.
  for (const f of planFiles(cwd, stem)) {
    const r = harmOfText(readText(f));
    if (r.harm) return r;
  }
  return { harm: false, why: 'no tier 1 slice' };
}

function harmOfText(text) {
  const vals = [...text.matchAll(/^harm:[ \t]*(.*?)\s*$/gm)].map((m) => m[1]);
  if (!vals.length) return /^standard:[ \t]*plan-v1[ \t]*\r?$/m.test(text) ? { harm: true, why: 'no harm: line (plan-v1)' } : { harm: false };
  const tags = vals.join(' ').toLowerCase().split(/[\s,;]+/).filter(Boolean);
  const hit = tags.filter((x) => HARM_TAGS.includes(x));
  if (hit.length) return { harm: true, why: `harm: ${[...new Set(hit)].join(', ')}` };
  if (tags.length && tags.every((x) => x === 'none')) return { harm: false };
  return { harm: true, why: `unrecognised harm: value ${JSON.stringify(vals.join(' '))}` };
}

// plan-v1 fields: one line per field starting with its label (the template uses exactly these labels; `Acceptance` is a prefix match for `Acceptance (owner's words):`).
const PLAN_FIELDS = [
  ['Goal', /^Goal:[ \t]*\S.*/m], ['Scope', /^Scope:[ \t]*\S.*/m], ['Acceptance', /^Acceptance\b[^:\n]*:[ \t]*\S.*/m], ['harm', /^harm:[ \t]*\S.*/m],
  ['Tier', /^Tier:[ \t]*\S.*/m], ['Four limits', /^Four limits:[ \t]*\S.*/m], ['## Slices', /^## Slices\b/m],
  ['Done', /^Done:[ \t]*\S.*/m], ['Review', /^Review:[ \t]*\S.*/m], ['Estimate', /^Estimate:[ \t]*\S.*/m],
];
// Unfilled = the whole value (surrounding quotes dropped) is one `<...>` placeholder; `<stem>` or `a <-> b` inside real text is filled.
const PLACEHOLDER = /^["']?<[^\s<>][^<>\n]*>["']?\.?$/;
const FOUR_LIMITS = ['money', 'keys', 'deletion', 'outside party'];

// Missing plan-v1 fields of one plan text; [] when complete, null when it has no `standard: plan-v1` marker (legacy).
function planFieldsMissing(text) {
  if (!/^standard:[ \t]*plan-v1[ \t]*\r?$/m.test(text)) return null;
  // An unfilled template placeholder (`<one sentence: ...>`) is not an answer. Four limits has its own yes/no check; ## Slices is a heading.
  const missing = PLAN_FIELDS.filter(([n, re]) => { const m = text.match(re); return !m || (n !== 'Four limits' && n !== '## Slices' && PLACEHOLDER.test(m[0].replace(/^[^:\n]*:[ \t]*/, '').trim())); }).map(([n]) => n);
  const line = (text.match(/^Four limits:[ \t]*(.*)$/m) || [])[1];
  if (line !== undefined && line.trim()) {
    const lack = FOUR_LIMITS.filter((l) => !new RegExp(`\\b${l}[ \\t:=-]*(yes|no)\\b`, 'i').test(line));
    if (lack.length) missing.push(`Four limits (${lack.join(', ')} yes/no)`);
  }
  return missing;
}

// {found, legacy, missing}: every plan file of the stem is checked on its own; a plan without the marker is legacy and passes.
function planCheck(cwd, stem) {
  const files = planFiles(cwd, stem);
  const res = files.map((f) => planFieldsMissing(readText(f)));
  const missing = [...new Set(res.filter(Boolean).flat())];
  return { found: files.length > 0, legacy: res.every((r) => r === null), missing };
}

// sha256 over the plan file and every slice file of the plan, sorted by slice id, exact bytes.
function planHash(cwd, stem) {
  const h = crypto.createHash('sha256');
  h.update('plan\0');
  for (const pf of planFiles(cwd, stem)) { h.update(fs.readFileSync(pf)); h.update('\0'); }
  for (const id of sliceIds(cwd, stem).sort()) {
    h.update(`slice ${id}\0`); h.update(fs.readFileSync(path.join(cwd, 'runtime', 'slices', `${id}.md`))); h.update('\0');
  }
  return h.digest('hex');
}

// Highest-round verdict file: {round, file, model, hash, verdict ('approve'|'changes'), owner (card id or null)}, or null.
function verdictOf(cwd, stem, at) {
  const re = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.verdict-r(\\d+)\\.md$`);
  let rounds = [];
  try { rounds = fs.readdirSync(path.join(cwd, 'runtime', 'critic')).map((f) => Number((f.match(re) || [])[1])).filter((n) => n > 0); } catch { /* none */ }
  if (!rounds.length) return null;
  const round = at === undefined ? Math.max(...rounds) : at;
  if (!rounds.includes(round)) return null;
  const file = `runtime/critic/${stem}.verdict-r${round}.md`;
  const hdr = {};
  for (const line of readText(path.join(cwd, file)).split(/\r?\n/)) {
    if (/^## /.test(line)) break;
    const kv = line.match(/^([A-Za-z][\w-]*):[ \t]*(.*?)\s*$/);
    if (kv && !(kv[1] in hdr)) hdr[kv[1]] = kv[2];
  }
  const raw = String(hdr.verdict || '');
  const v = raw.match(/^(approve|changes)(?: \(owner (\S[^)]*)\))?$/);
  return { round, file, raw, model: hdr.model || '', hash: hdr['plan-sha256'] || '', verdict: v ? v[1] : 'changes', owner: v && v[1] === 'approve' && v[2] ? v[2].trim() : null };
}

function verdictReady(cwd, stem, h) {
  const v = verdictOf(cwd, stem);
  const hint = `/bajzi:critic ${stem} --verdict`;
  if (!v) return { ok: false, verdict: true, why: `harm plan (${h.why}) needs a Fable approve: no runtime/critic/${stem}.verdict-r<n>.md (run ${hint})` };
  if (v.verdict !== 'approve') {
    const form = /^changes\b.*\(owner\b/.test(v.raw) ? `; the owner's answer must read "verdict: approve (owner <card id>)", not "${v.raw}"` : '';
    return { ok: false, verdict: true, why: `harm plan (${h.why}): Fable verdict r${v.round} is changes (fix the plan, then ${hint})${form}` };
  }
  if (v.hash !== planHash(cwd, stem)) return { ok: false, verdict: true, why: `harm plan (${h.why}): plan or slices changed since verdict r${v.round} (plan-sha256 mismatch; re-run ${hint})` };
  if (v.owner) return { ok: true, why: `owner approved verdict r${v.round} (${v.owner})` };
  if (v.model !== 'fable') return { ok: false, verdict: true, why: `harm plan (${h.why}): verdict r${v.round} is by "${v.model}", not fable (run ${hint})` };
  return { ok: true, why: `fable approved verdict r${v.round}` };
}

function criticReady(cwd, stem) {
  const h = harmOf(cwd, stem);
  const pre = h.harm ? `harm plan (${h.why}): ` : '';
  let text;
  try { text = fs.readFileSync(path.join(cwd, 'runtime', 'critic', `${stem}.md`), 'utf8'); } catch { return { ok: false, why: `${pre}no runtime/critic/${stem}.md` }; }
  const errors = criticCheck(text, sliceIds(cwd, stem));
  if (errors.length) return { ok: false, why: pre + errors.join('; ') };
  const p = parseCritic(text);
  if (!p.hasTriage) return { ok: false, why: `${pre}no ## Triage section` };
  if (p.triage.skipped !== null) {
    if (h.harm) return { ok: false, why: `skipped: is refused for a harm plan (${h.why})` };
    return p.triage.skipped ? { ok: true, why: `skipped: ${p.triage.skipped}` } : { ok: false, why: 'skipped: has no reason' };
  }
  const open = p.scenarios.filter((s) => !p.triage.verdicts[s.id]).map((s) => s.id);
  if (open.length) return { ok: false, why: `${pre}triage missing for ${open.join(', ')}` };
  return h.harm ? verdictReady(cwd, stem, h) : { ok: true, why: 'triaged' };
}

// First harm plan (runtime/plans or docs/superpowers/plans) without a current Fable approve: {stem, why} or null.
function pendingHarm(cwd) {
  const stems = new Set();
  for (const d of ['runtime/plans', 'docs/superpowers/plans']) {
    try { for (const f of fs.readdirSync(path.join(cwd, d))) { const m = f.match(/^([a-z0-9][a-z0-9-]{0,63})\.md$/); if (m) stems.add(m[1]); } } catch { /* none */ }
  }
  for (const stem of [...stems].sort()) {
    const h = harmOf(cwd, stem);
    if (h.harm && !criticReady(cwd, stem).ok) return { stem, why: h.why };
  }
  return null;
}

// The round `/bajzi:critic <stem> --verdict` runs next: {round} or {approved} or {refuse, code, why}.
// An approve whose plan/slices changed since goes back to Fable (no cap); two consecutive `changes` go to the owner only while the plan is unchanged since the second; after an edit it is the next Fable round.
function verdictNext(cwd, stem) {
  const v = verdictOf(cwd, stem);
  if (!v) return { round: 1 };
  const same = v.hash === planHash(cwd, stem);
  if (v.verdict === 'approve') return same ? { approved: v.round } : { round: v.round + 1 };
  const prev = verdictOf(cwd, stem, v.round - 1);
  if (prev && prev.verdict === 'changes') return !same ? { round: v.round + 1 } : { refuse: true, code: 3, why: "owner: two consecutive Fable verdicts are changes; post an ask_owner card with the plan and the findings; only the owner's answer (verdict: approve (owner <card id>)) opens the gate" };
  return same ? { refuse: true, code: 2, why: `fix the plan first: verdict r${v.round} is changes and the plan and slices are unchanged` } : { round: v.round + 1 };
}

module.exports = { MODELS, HARM_TAGS, projectSize, criticModel, parseCritic, criticCheck, criticReady, sliceIds, harmOf, planCheck, PLAN_FIELDS, pendingHarm, planHash, verdictOf, verdictNext };
