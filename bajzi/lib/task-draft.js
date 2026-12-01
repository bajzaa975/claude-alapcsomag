'use strict';
// `FC task-draft <slice-id>`: slice file -> joint-task issue body in runtime/task-drafts/<id>.md. Writes one local file; never sends anything.
const fs = require('fs');
const path = require('path');
const { RULES } = require('../hooks/node/lib/security-rules');

const TODO = 'TODO (owner)';
const FIELD = /^(tier|files|acceptance|test|branch|merge_after|review|due):[ \t]*(.*)$/i;
const split = (s) => (s || '').split(',').map((x) => x.trim().replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean);

function parse(text) {
  const s = { interfaces: [] };
  for (const l of text.split(/\r?\n/)) {
    const m = l.match(FIELD);
    if (m) s[m[1].toLowerCase()] = m[2].trim();
    const i = l.match(/^\s*interfaces:[ \t]*(.*)$/i);
    if (i && i[1].trim() && !/^none$/i.test(i[1].trim())) s.interfaces.push(i[1].trim());
  }
  return s;
}

// An entry's covered prefix: `src/api/**`, `src/api/` and `src/api` -> `src/api`.
function prefix(e) {
  const g = e.search(/[*?[]/);
  if (g >= 0) return e.slice(0, g).replace(/[^/]*$/, '').replace(/\/$/, '');
  return e.replace(/\/+$/, ''); // a bare path may be a directory
}
function covers(a, b) { // does entry a cover entry b (or equal it)
  if (a === b) return true;
  const p = prefix(a);
  return p === '' || b === p || b.startsWith(`${p}/`);
}
function overlap(mine, theirs) {
  return mine.filter((a) => theirs.some((b) => covers(a, b) || covers(b, a)));
}

function render(template, id, s) {
  const v = (x) => x || TODO;
  const todo = [];
  const pick = (k, x) => { if (!x) todo.push(k); return v(x); };
  const vals = {
    id, tier: pick('tier', s.tier), files: pick('files', split(s.files).map((f) => `- ${f}`).join('\n')),
    acceptance: pick('acceptance', s.acceptance), test: pick('test', s.test),
    branch: pick('branch', s.branch), merge_after: pick('merge_after', s.merge_after),
    review: pick('review', s.review), due: pick('due', s.due),
    interfaces: s.interfaces.length ? s.interfaces.map((x) => `- ${x}`).join('\n') : (todo.push('interfaces'), TODO),
  };
  return { body: template.replace(/\{\{(\w+)\}\}/g, (_, k) => vals[k]), todo };
}

// Returns {ok, why?, todo?}; writes runtime/task-drafts/<id>.md only on success (a refusal replaces an earlier draft with a stub).
function taskDraft(root, id) {
  const slices = path.join(root, 'runtime', 'slices');
  const s = parse(fs.readFileSync(path.join(slices, `${id}.md`), 'utf8'));
  const out = path.join(root, 'runtime', 'task-drafts', `${id}.md`);
  const refuse = (why) => {
    if (fs.existsSync(out)) fs.writeFileSync(out, `REFUSED, do not send\n\n${why}\n`);
    return { ok: false, why };
  };
  if (!split(s.files).length) return refuse('the slice has no files: line, so its exclusive files are not stated; add it to the slice file');
  const stem = (id.match(/^(.+)-t\d+$/) || [])[1];
  if (stem) {
    const mine = split(s.files);
    for (const f of fs.readdirSync(slices).sort()) {
      const m = f.match(/^(.+)\.md$/);
      if (!m || m[1] === id || !m[1].startsWith(`${stem}-t`) || !/^\d+$/.test(m[1].slice(stem.length + 2))) continue;
      const hit = overlap(mine, split(parse(fs.readFileSync(path.join(slices, f), 'utf8')).files));
      if (hit.length) return refuse(`files overlap with slice ${m[1]}: ${hit.join(', ')}`);
    }
  }
  const template = fs.readFileSync(path.join(__dirname, '..', 'templates', 'task-draft.md'), 'utf8');
  const { body, todo } = render(template, id, s);
  const bad = RULES.filter((r) => r.doc && r.re.test(body)).map((r) => r.id);
  if (bad.length) return refuse(`body matches secret pattern: ${bad.join(', ')}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, body);
  return { ok: true, todo, out };
}

module.exports = { taskDraft, overlap, parse };
