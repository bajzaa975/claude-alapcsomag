'use strict';
// Step 0 search-waste: tokens a session spends before its first file edit (two-deputy C9).
const path = require('path');
const { num, eachLine, transcripts } = require('./usage');

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

async function step0File(file) {
  const turns = [];            // one entry per distinct message.id, in order
  const byId = new Map();
  let editTurn = null;         // 1-based
  await eachLine(file, l => {
    let o; try { o = JSON.parse(l); } catch { return; }
    const m = o && o.type === 'assistant' ? o.message : null;
    if (!m || typeof m.usage !== 'object' || m.usage === null) return;
    const id = typeof m.id === 'string' ? m.id : null;
    let i = id ? byId.get(id) : undefined;
    if (i === undefined) {
      const u = m.usage;
      turns.push(num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.output_tokens));
      i = turns.length - 1;
      if (id) byId.set(id, i);
    }
    if (editTurn === null && Array.isArray(m.content) && m.content.some(b => b && b.type === 'tool_use' && EDITS.has(b.name))) editTurn = i + 1;
  });
  const total = turns.reduce((a, b) => a + b, 0);
  const before = editTurn === null ? total : turns.slice(0, editTurn - 1).reduce((a, b) => a + b, 0);
  return { session: path.basename(file, '.jsonl'), tokens_before_edit: before, tokens_total: total, first_edit_turn: editTurn };
}

// ponytail: sub-agent search tokens not counted; add subagents/ scan if the main-thread number looks too low.
async function step0(dir, since) {
  const files = transcripts(dir, since).filter(f => !f.split(path.sep).includes('subagents'));
  const out = [];
  for (const f of files) out.push(await step0File(f));
  return out;
}

module.exports = { step0File, step0 };
