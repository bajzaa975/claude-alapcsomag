'use strict';
// critic-gate: the superpowers execution skills in an M/L repo need a ready critic file for the plan.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { NODE_DIR, tmpDir, runScript } = require('./helpers');
const G = require('../critic-gate');

const SDD = 'superpowers:subagent-driven-development';
function repo(size, ready) {
  const d = tmpDir('bajzi-cg-');
  if (size) { fs.mkdirSync(path.join(d, '.claude')); fs.writeFileSync(path.join(d, '.claude', 'project-profile.json'), JSON.stringify({ size })); }
  if (ready) {
    fs.mkdirSync(path.join(d, 'runtime', 'critic'), { recursive: true });
    fs.writeFileSync(path.join(d, 'runtime', 'critic', 'pl.md'), '# Critic · pl\n\n## Triage\nskipped: hotfix\n');
  }
  return d;
}
const inp = (cwd, skill, args) => ({ tool_name: 'Skill', cwd, tool_input: { skill, args } });

test('critic-gate: M repo, execution skill, no plan path -> deny', () => {
  const r = G.check(inp(repo('M'), SDD, 'go ahead'));
  assert.strictEqual(r.kind, 'deny');
  assert.strictEqual(r.rule, 'critic-gate');
  assert.strictEqual(G.check(inp(repo('L'), 'superpowers:executing-plans', undefined)).kind, 'deny');
});
test('critic-gate: plan path, critic not ready -> deny naming /bajzi:critic; ready -> null', () => {
  for (const p of ['docs/superpowers/plans/pl.md', 'runtime/plans/pl.md']) {
    const r = G.check(inp(repo('M'), SDD, `execute ${p} now`));
    assert.strictEqual(r.kind, 'deny');
    assert.match(r.reason, /\/bajzi:critic pl\b/);
    assert.strictEqual(G.check(inp(repo('M', true), SDD, p)), null);
  }
});
test('critic-gate: the project is CLAUDE_PROJECT_DIR, not a cd\'d-into subfolder', () => {
  const d = repo('M');
  const sub = path.join(d, 'src');
  fs.mkdirSync(sub);
  const old = process.env.CLAUDE_PROJECT_DIR;
  process.env.CLAUDE_PROJECT_DIR = d;
  try {
    assert.strictEqual(G.check(inp(sub, SDD, 'go')).kind, 'deny');
    process.env.CLAUDE_PROJECT_DIR = repo('S');
    assert.strictEqual(G.check(inp(sub, SDD, 'go')), null);
  } finally { if (old === undefined) delete process.env.CLAUDE_PROJECT_DIR; else process.env.CLAUDE_PROJECT_DIR = old; }
});
test('critic-gate: S repo, no profile, other skills and tools -> null', () => {
  assert.strictEqual(G.check(inp(repo('S'), SDD, 'x')), null);
  assert.strictEqual(G.check(inp(repo(), SDD, 'x')), null);
  assert.strictEqual(G.check(inp(repo('M'), 'superpowers:brainstorming', 'x')), null);
  assert.strictEqual(G.check({ tool_name: 'Bash', cwd: repo('M'), tool_input: { command: 'ls' } }), null);
  assert.strictEqual(G.check(null), null);
});
test('pre-tool: denies via the combined entry; a throw in critic-gate is logged and allowed', () => {
  const d = repo('M');
  const input = JSON.stringify({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Skill', cwd: d, tool_input: { skill: SDD, args: '' } });
  const r = runScript(path.join(NODE_DIR, 'pre-tool.js'), input);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, /\[bajzi:critic-gate\]/);
  // broken copy
  const dir = tmpDir('bajzi-cgb-');
  fs.mkdirSync(path.join(dir, 'lib'));
  for (const sub of ['', 'lib']) for (const f of fs.readdirSync(path.join(NODE_DIR, sub))) if (f.endsWith('.js')) fs.copyFileSync(path.join(NODE_DIR, sub, f), path.join(dir, sub, f));
  fs.writeFileSync(path.join(dir, 'critic-gate.js'), "throw new Error('broken critic-gate');\n");
  const b = runScript(path.join(dir, 'pre-tool.js'), input);
  assert.strictEqual(b.code, 0);
  assert.strictEqual(b.stdout, '');
  assert.match(fs.readFileSync(path.join(b.home, '.claude', 'bajzi', 'hook-errors.log'), 'utf8'), /critic-gate/);
});
test('critic-gate: a harm plan is denied in an S repo (docs/superpowers path too), ready with a matching Fable verdict, denied again after an edit', () => {
  const C = require('../../../lib/critic');
  const d = repo('S');
  fs.mkdirSync(path.join(d, 'docs', 'superpowers', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(d, 'docs', 'superpowers', 'plans', 'pl.md'), '# plan\nharm: deploy\n');
  fs.mkdirSync(path.join(d, 'runtime', 'critic'), { recursive: true });
  fs.writeFileSync(path.join(d, 'runtime', 'critic', 'pl.md'), '# Critic · pl\n\n## Triage\nauto: true\n');
  const args = 'docs/superpowers/plans/pl.md';
  const r = G.check(inp(d, SDD, args));
  assert.strictEqual(r.kind, 'deny');
  assert.match(r.reason, /harm: deploy/);
  const v = () => fs.writeFileSync(path.join(d, 'runtime', 'critic', 'pl.verdict-r1.md'), `# Verdict · pl\nmodel: fable\nround: 1\nplan-sha256: ${C.planHash(d, 'pl')}\nverdict: approve\n`);
  v();
  assert.strictEqual(G.check(inp(d, SDD, args)), null);
  fs.appendFileSync(path.join(d, 'docs', 'superpowers', 'plans', 'pl.md'), 'edit\n');
  assert.match(G.check(inp(d, SDD, args)).reason, /plan-sha256 mismatch/);
  // a non-harm plan in an S repo still passes, and an S repo without a plan path still passes
  fs.writeFileSync(path.join(d, 'docs', 'superpowers', 'plans', 'pl.md'), '# plan\nharm: none\n');
  assert.strictEqual(G.check(inp(d, SDD, args)), null);
  assert.strictEqual(G.check(inp(d, SDD, 'go')), null);
});

test('critic-gate: S/no-profile repo, path-less start: deny only while a harm plan has no current approve', () => {
  const C = require('../../../lib/critic');
  for (const size of ['S', undefined]) {
    const d = repo(size);
    fs.mkdirSync(path.join(d, 'docs', 'superpowers', 'plans'), { recursive: true });
    fs.writeFileSync(path.join(d, 'docs', 'superpowers', 'plans', 'pl.md'), '# plan\nharm: deploy\n');
    const r = G.check(inp(d, 'superpowers:executing-plans', 'go'));
    assert.strictEqual(r.kind, 'deny');
    assert.match(r.reason, /plan pl\b/);
    assert.match(r.reason, /plan path/);
    assert.strictEqual(G.check(inp(d, SDD, undefined)).kind, 'deny');
    fs.mkdirSync(path.join(d, 'runtime', 'critic'), { recursive: true });
    fs.writeFileSync(path.join(d, 'runtime', 'critic', 'pl.md'), '# Critic · pl\n\n## Triage\nauto: true\n');
    fs.writeFileSync(path.join(d, 'runtime', 'critic', 'pl.verdict-r1.md'), `# Verdict · pl\nmodel: fable\nround: 1\nplan-sha256: ${C.planHash(d, 'pl')}\nverdict: approve\n`);
    assert.strictEqual(G.check(inp(d, SDD, 'go')), null);
    fs.writeFileSync(path.join(d, 'docs', 'superpowers', 'plans', 'pl.md'), '# plan\nharm: none\n');
    assert.strictEqual(G.check(inp(d, SDD, 'go')), null);
  }
});
test('critic-gate: S repo, pending harm plan old + non-harm plan new, args "go" -> deny asks for the path of the plan being executed', () => {
  const d = repo('S');
  fs.mkdirSync(path.join(d, 'runtime', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(d, 'runtime', 'plans', 'old.md'), '# plan\nharm: deploy\n');
  fs.writeFileSync(path.join(d, 'runtime', 'plans', 'new.md'), '# plan\nharm: none\n');
  let r = G.check(inp(d, SDD, 'go'));
  assert.strictEqual(r.kind, 'deny');
  assert.match(r.reason, /^[^.]*pass the plan path of the plan being executed/);
  assert.match(r.reason, /\/bajzi:critic old(?! --verdict)/);
  assert.match(r.reason, /never delete it/);
  fs.mkdirSync(path.join(d, 'runtime', 'critic'), { recursive: true });
  fs.writeFileSync(path.join(d, 'runtime', 'critic', 'old.md'), '# Critic · old\n\n## Triage\nauto: true\n');
  r = G.check(inp(d, SDD, 'go'));
  assert.match(r.reason, /\/bajzi:critic old --verdict/);
});
test('critic-gate: harm plan refusal names the harm reason with no critic file, and only --verdict once triaged', () => {
  const d = repo('S');
  fs.mkdirSync(path.join(d, 'runtime', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(d, 'runtime', 'plans', 'pl.md'), '# plan\nharm: deploy\n');
  const r = G.check(inp(d, SDD, 'runtime/plans/pl.md'));
  assert.match(r.reason, /harm plan \(harm: deploy\): no runtime\/critic\/pl\.md/);
  assert.match(r.reason, /\/bajzi:critic pl first/);
  fs.mkdirSync(path.join(d, 'runtime', 'critic'), { recursive: true });
  fs.writeFileSync(path.join(d, 'runtime', 'critic', 'pl.md'), '# Critic · pl\n\n## Triage\nauto: true\n');
  const t = G.check(inp(d, SDD, 'runtime/plans/pl.md'));
  assert.match(t.reason, /\/bajzi:critic pl --verdict/);
  assert.doesNotMatch(t.reason, /\/bajzi:critic pl first/);
});
