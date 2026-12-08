'use strict';
// Fable always effort medium (P-20261208-4): every agent whose model is Fable and every skill line that
// dispatches Fable states effort medium. A test fails if any Fable launch uses another effort.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..', '..');
const FABLE = /(?:^model: fable$)|(?:^model: claude-fable)/;

function frontmatter(file) {
  const t = fs.readFileSync(file, 'utf8');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(t);
  return m ? m[1].split(/\r?\n/) : [];
}

test('agents: every Fable-model agent declares effort medium', () => {
  const dir = path.join(ROOT, 'bajzi', 'agents');
  let fableAgents = 0;
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.md'))) {
    const lines = frontmatter(path.join(dir, f));
    if (!lines.some(l => FABLE.test(l))) continue;
    fableAgents++;
    assert.ok(lines.some(l => /^effort: medium$/.test(l)), `${f}: Fable agent must declare effort: medium`);
  }
  assert.ok(fableAgents > 0, 'at least one Fable-model agent exists');
});

test('skills: every Fable dispatch line with an effort says effort: medium', () => {
  const skills = path.join(ROOT, 'bajzi', 'skills');
  const FABLE_DISPATCH = /claude-fable-5-2|model: fable|bajzi:plan-critic/;
  const hit = [];
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === 'tests' || e.name === 'node_modules') continue;
        walk(p);
      } else if (e.name.endsWith('.md')) {
        fs.readFileSync(p, 'utf8').split('\n').forEach((l, i) => {
          if (FABLE_DISPATCH.test(l) && /\beffort\b/.test(l)) hit.push(`${path.relative(ROOT, p)}:${i + 1}: ${l.trim()}`);
        });
      }
    }
  };
  walk(skills);
  for (const h of hit) assert.match(h, /effort: medium/, h);
  assert.ok(hit.length > 0, 'at least one Fable dispatch line with an effort exists');
});
