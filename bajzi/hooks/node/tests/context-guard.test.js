'use strict';
const { test } = require('node:test');
const PERF = process.env.BAJZI_PERF === '1' ? {} : { skip: 'latency budget: set BAJZI_PERF=1' };
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { NODE_DIR, tmpDir, runScript, p95, probeCopy } = require('./helpers');
const { writeBridge } = require('../lib/bridge');
const { decide } = require('../context-guard');

const SCRIPT = path.join(NODE_DIR, 'context-guard.js');
const pre = (tool_name, tool_input, extra = {}) => Object.assign({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name, tool_input }, extra);
const post = tool_name => ({ session_id: 's1', hook_event_name: 'PostToolUse', tool_name, tool_input: {} });

const HARD = { ORCH_CTX_HARD_TOKENS: '200000' };

// The bridge holds `pct` and 234k tokens (above the 200k hard limit); env defaults to the hard limit set.
function at(pct, input, ageSec = 0, env = HARD, tokens = 234000) {
  const dir = tmpDir('bajzi-cg-');
  const now = Date.now();
  writeBridge('s1', pct, now - ageSec * 1000, dir, tokens);
  return decide(input, { nowMs: now, dir, env });
}

// Rule A: every CTX-HARD refusal names the absolute handoff target (group 1) and the one brain note template (group 2).
const LINE_RE = (t, h) => new RegExp(`^CTX-HARD ${t}/${h}: context hard limit\\. Only the handoff can be written now: write (/\\S.*?|[A-Za-z]:/.*?) \\(run /bajzi:handoff\\); if a decision is unrecorded, run one plain brain note ('<one line, no single quote>') first; then stop\\. If the owner must act, one mcp__orch-bus__ask_owner card works \\(load it with ToolSearch query select:mcp__orch-bus__ask_owner\\)\\. The app clears this session and continues you from the handoff\\.\\n?$`);
const ALLOW = { kind: 'allow' };

function denied(d, label, tokens = 234000, hard = 200000) {
  assert.deepStrictEqual({ ...d, reason: undefined }, { kind: 'deny', rule: 'ctx-block-50', exit2: true, reason: undefined }, label);
  assert.match(d.reason, LINE_RE(tokens, hard), label);
}
const targetOf = d => LINE_RE(234000, 200000).exec(d.reason)[1];

const CWD = '/home/u/repo';
const atCwd = (tool, ti, extra = {}) => at(55, pre(tool, ti, { cwd: CWD, ...extra }));

test('below_hard_allows', () => {
  const dir = tmpDir('bajzi-cg-');
  writeBridge('s1', 40, Date.now(), dir, 199999);
  for (const input of [pre('Agent', {}), pre('Bash', { command: 'rm -rf x' }), pre('Write', { file_path: 'src/a.js' })]) {
    assert.deepStrictEqual(decide(input, { nowMs: Date.now(), dir, env: HARD }), ALLOW, input.tool_name);
  }
  assert.deepStrictEqual(at(59, pre('Agent', {}), 0, HARD, 199999), ALLOW);
  denied(at(59, pre('Agent', {}), 0, HARD, 200000), 'boundary', 200000);
});

test('env_missing_allows', () => {
  assert.deepStrictEqual(at(99, pre('Agent', {}), 0, {}), ALLOW);
  assert.deepStrictEqual(at(99, pre('Bash', { command: 'npm test' }), 0, { ORCH_CTX_LIMIT_TOKENS: '100' }), ALLOW);   // the soft limit never blocks
  for (const bad of ['', '0', '-5', 'abc', '1.5', '2e5', ' 200000', '200000x']) {
    assert.deepStrictEqual(at(99, pre('Agent', {}), 0, { ORCH_CTX_HARD_TOKENS: bad }), ALLOW, JSON.stringify(bad));
  }
  const dir = tmpDir('bajzi-cg-');                          // bridge without used_tokens
  writeBridge('s1', 99, Date.now(), dir);
  assert.deepStrictEqual(decide(pre('Agent', {}), { nowMs: Date.now(), dir, env: HARD }), ALLOW);
});

test('hard_denies_bash_exit2_exact_text', () => {
  denied(atCwd('Bash', { command: 'npm test' }), 'decide');
  const r = spawnGuard(JSON.stringify(pre('Bash', { command: 'npm test' })), 60);
  assert.strictEqual(r.code, 2);
  assert.strictEqual(r.stdout, '');
  assert.match(r.stderr, LINE_RE(234000, 200000));
  const w = spawnGuard(JSON.stringify(pre('Bash', { command: 'npm test' })), 60, path.join(NODE_DIR, 'pre-tool.js'));   // through the dispatcher
  assert.strictEqual(w.code, 2);
  assert.strictEqual(w.stdout, '');
  assert.match(w.stderr, LINE_RE(234000, 200000));
});

test('hard_allows_handoff_write', () => {
  for (const [tool, p] of [
    ['Write', 'runtime/handoff/x.md'], ['Write', './runtime/handoff/feat-y.md'], ['Write', `${CWD}/runtime/handoff/x.md`],
    ['Edit', 'runtime/HANDOFF.md'], ['MultiEdit', `${CWD}/runtime/HANDOFF.md`],
  ]) {
    assert.deepStrictEqual(atCwd(tool, { file_path: p }), ALLOW, `${tool} ${p}`);
  }
  assert.deepStrictEqual(at(55, pre('Write', { file_path: 'D:\\repo\\runtime\\handoff\\x.md' }, { cwd: 'D:\\repo' })), ALLOW, 'windows cwd');
  const r = spawnGuard(JSON.stringify(pre('Write', { file_path: 'runtime/handoff/x.md' }, { cwd: CWD })), 60);
  assert.deepStrictEqual([r.code, r.stdout, r.stderr], [0, '', ''], 'silent allow');
});

test('hard_denies_other_write', () => {
  for (const [tool, p] of [
    ['Write', 'src/app.py'], ['Edit', '/etc/passwd'], ['Write', 'runtime/handoff/../../src/app.py'], ['Write', 'runtime/handoffs/x.md'],
    ['Write', 'runtime/handoff/x.txt'], ['Write', 'runtime/handoff/sub/x.md'], ['Write', 'runtime/handoff/'], ['Write', ''], ['Write', 'src/runtime-handoff.md'],
    ['Write', '/other/repo/runtime/handoff/x.md'], ['Write', `${CWD}/../u2/runtime/handoff/x.md`], ['Write', '/srv/extra/state.md'],
    ['Write', 'runtime/handoff/../../x.md'], ['Write', 'runtime/handoff/X.md'], ['Write', `runtime/handoff/${'a'.repeat(61)}.md`], ['NotebookEdit', 'runtime/handoff/x.md'],
  ]) {
    denied(atCwd(tool, { file_path: p }), `${tool} ${p}`);
  }
});

test('agent_id (sub-agent call) is always allowed at the hard limit', () => {
  for (const [tool, ti] of [['Bash', { command: 'rm -rf x' }], ['Write', { file_path: 'src/a.js' }], ['Agent', {}], ['mcp__s__x', {}]]) {
    assert.deepStrictEqual(at(55, pre(tool, ti, { agent_id: 'a1b2' })), ALLOW, tool);
  }
  denied(at(55, pre('Agent', {}, { agent_id: '' })), 'empty agent_id is the main session');
});

test('hard: Read, Grep, Glob (any path) and the handoff skill stay allowed; other skills are denied', () => {
  for (const [tool, ti] of [['TaskOutput', { block: false }], ['Read', { file_path: '/etc/hosts' }], ['Read', { file_path: 'src/app.py' }], ['Grep', { pattern: 'x', path: '/' }], ['Glob', { pattern: '**/*' }]]) {
    assert.deepStrictEqual(atCwd(tool, ti), ALLOW, tool);
  }
  for (const ti of [{ skill: 'bajzi:handoff' }, { skill: 'handoff' }, { skill: '/bajzi:handoff' }, { skill: 'bajzi:handoff', args: 'x' }]) {
    assert.deepStrictEqual(atCwd('Skill', ti), ALLOW, JSON.stringify(ti));
  }
  for (const c of ['/bajzi:handoff', '/handoff', '/bajzi:handoff --quiet']) assert.deepStrictEqual(atCwd('SlashCommand', { command: c }), ALLOW, c);
  for (const ti of [{ skill: 'bajzi:mode' }, { skill: 'bajzi:handoffx' }, { skill: 'other:handoff' }, {}]) denied(atCwd('Skill', ti), JSON.stringify(ti));
  denied(atCwd('SlashCommand', { command: '/bajzi:mode' }), 'other slash command');
  denied(atCwd('SlashCommand', { command: '/handoffx' }), 'look-alike slash command');
});

test('hard: Bash allows only git symbolic-ref --quiet --short HEAD and one plain brain command; git status|diff|log|rev-parse and date are refused', () => {
  for (const cmd of ['git symbolic-ref --quiet --short HEAD', '  git symbolic-ref --quiet --short HEAD ']) {
    assert.deepStrictEqual(atCwd('Bash', { command: cmd }), ALLOW, cmd);
  }
  for (const cmd of ['git status', 'git status -s -b', 'git diff --stat', 'git diff --stat HEAD~1 src/a.js', 'git log', 'git log --oneline -5',
    'git rev-parse', 'git rev-parse --abbrev-ref HEAD', 'date', 'date -u +%s', '  git status  ', 'git status | cat', 'git status; rm -rf x', 'git status && rm -rf x', 'git status || id', 'git log > out.txt', 'git log < in',
    'git status `id`', 'git status $(id)', 'git status\nrm -rf x', 'git status\r\nid', 'git status &', 'git log 2>/dev/null',
    'git diff', 'git diff HEAD', 'git diff --stat --output=x', 'git diff --stat -p', 'git log --output=x.log', 'git diff --stat --ext-diff',
    'date -us 2030-01-01', 'date --se=2030-01-01', 'date 010100002020', 'git log --output$A=x.log', 'git log ${A:---output=x.log}',
    'git log --out=x.log', 'git log --out\\put=x.log', 'git log --out""put=x.log', 'git log --out{put,}=x.log', 'date -d x', 'date +%s -s x',
    'git symbolic-ref --quiet --short HEAD | tr a b', 'git symbolic-ref --quiet --short HEAD 2>/dev/null', 'git symbolic-ref --quiet --short HEAD main', 'git symbolic-ref --short HEAD',
    'git commit -m x', 'git stash', 'git branch x', 'git mv a b', 'git symbolic-ref HEAD', 'git -C /x status', 'git',
    'date -s 2020-01-01', 'date --set=x', 'rm -rf x', 'npm test', 'mkdir -p runtime/handoff', 'mv a b',
    'env git status', '/usr/bin/git status', 'datex', '', 'brain forget x', 'brain digest x | sh', 'brain note "$(id)"', 'brain digest; id']) {
    denied(atCwd('Bash', { command: cmd }), JSON.stringify(cmd));
  }
  denied(atCwd('PowerShell', { command: 'git status' }), 'PowerShell');
});

const ASK = 'mcp__orch-bus__ask_owner';
const ANSWERED = 'mcp__orch-bus__owner_answered';

test('hard: owner tools and their deferred schemas are allowed only in the foreground', () => {
  for (const tool of [ASK, ANSWERED]) {
    assert.deepStrictEqual(atCwd(tool, {}), ALLOW, tool);
    denied(atCwd(tool, { run_in_background: true }), tool);
  }
  for (const query of [`select:${ASK}`, `select:${ANSWERED}`, `select:${ASK},${ANSWERED}`, `  select:${ANSWERED} \t, ${ASK}  `]) {
    assert.deepStrictEqual(atCwd('ToolSearch', { query }), ALLOW, query);
    denied(atCwd('ToolSearch', { query, run_in_background: true }), query);
  }
});

test('hard: other MCP tools and mixed owner selections are denied', () => {
  for (const tool of [`${ASK}_x`, `x${ASK}`, 'mcp__orch-bus__ASK_OWNER', 'mcp__other__ask_owner',
    'mcp__orch-bus__send_message', 'mcp__orch-bus__read_inbox', 'mcp__orch-bus__ack']) {
    denied(atCwd(tool, {}), tool);
    for (const query of [`select:${tool}`, `select:${ASK},${tool}`, `select:${tool}, ${ANSWERED}`]) {
      denied(atCwd('ToolSearch', { query }), query);
    }
  }
});

test('hard: ToolSearch requires an exact owner selection', () => {
  denied(atCwd('ToolSearch', {}), 'missing query');
  for (const query of [null, 1, [`select:${ASK}`], '', 'ask owner', ASK, 'select:', `SELECT:${ASK}`, `select: ${ASK}`,
    `select:${ASK},`, `select:,${ASK}`, `select:${ASK},${ASK}`, `select:${ASK},${ANSWERED},${ASK}`, `select:${ASK} extra`]) {
    denied(atCwd('ToolSearch', { query }), JSON.stringify(query));
  }
});

test('hard: every other tool is denied (Agent, Task, other MCP, web)', () => {
  for (const t of ['Agent', 'Task', 'WebFetch', 'WebSearch', 'mcp__token-savior__find_symbol', 'SomeFutureTool']) {
    denied(atCwd(t, { prompt: 'x', url: 'https://x.test' }), t);
  }
});

test('the hard block exists only on PreToolUse: UserPromptSubmit and other events never deny, and hooks.json does not wire the guard there', () => {
  assert.deepStrictEqual(at(99, { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '/bajzi:mode' }), ALLOW);
  const h = JSON.parse(fs.readFileSync(path.join(NODE_DIR, '..', 'hooks.json'), 'utf8')).hooks;
  assert.ok(!JSON.stringify(h.UserPromptSubmit).match(/context-guard|pre-tool|post-tool/));
});

const RF = 'do the work\nRESULT_FILE: runtime/results/a.md';
const soft = (tool, ti, env, extra = {}) => at(55, pre(tool, ti, { cwd: CWD, ...extra }), 0, env);

test('hard_denies_agent_and_blocking_taskoutput', () => {
  for (const [tool, ti] of [['Agent', { prompt: 'x' }], ['Agent', { prompt: RF, run_in_background: true }], ['Task', { prompt: 'x' }],
    ['Workflow', { script: RF }], ['TaskOutput', { block: true }], ['TaskOutput', {}], ['Bash', { command: 'git status', run_in_background: true }],
    ['Bash', { command: 'npm test', run_in_background: true }]]) {
    denied(atCwd(tool, ti), `${tool} ${JSON.stringify(ti)}`);
  }
  // hard wins over soft; the hard line is used
  denied(soft('Agent', { prompt: 'x' }, { ORCH_CTX_HARD_TOKENS: '200000', ORCH_CTX_LIMIT_TOKENS: '100000' }), 'hard over soft');
});

test('hard_allows_nonblocking_taskoutput', () => {
  assert.deepStrictEqual(atCwd('TaskOutput', { block: false }), ALLOW);
  assert.deepStrictEqual(atCwd('TaskOutput', { task_id: 't1', block: false }), ALLOW);
});

// G1/G3 (Fable 8228c1a7). App pane = ORCH_CTX_LIMIT_TOKENS is a positive integer.
const APP = { ORCH_CTX_LIMIT_TOKENS: '200000' };
const SOFT_RE = /^CTX-SOFT: context is at the soft limit \((\d+)\/(\d+)\) and every Agent or Workflow launch in this pane runs in the background, so its result would land after the handoff; do not launch, finish the step inline or write the handoff with this work as the next step\.$/;
const BG_LINE = 'BG-RESULT-FILE: this launch runs in the background; add a line "RESULT_FILE: runtime/results/<name>.md" (name: a-z 0-9 . _ - only) to its prompt, where the sub-agent writes its full result, then launch again.';
const NOFIELD = { prompt: 'x' };
const launch = (tool, ti, env, tokens) => at(55, pre(tool, ti), 0, env, tokens);
function isSoft(d, label, tokens = 234000, lim = 200000) {
  assert.strictEqual(d.kind, 'deny', label);
  assert.strictEqual(d.rule, 'ctx-soft', label);
  assert.ok(d.exit2, label);
  assert.match(d.reason, SOFT_RE, label);
  assert.ok(d.reason.includes(`(${tokens}/${lim})`), label);
}
function isBg(d, label) {
  assert.deepStrictEqual(d, { kind: 'deny', rule: 'bg-result-file', exit2: true, reason: BG_LINE }, label);
}

test('g1g3_test1: app pane at soft, Agent with no field, false, true -> CTX-SOFT each', () => {
  for (const f of [{}, { run_in_background: false }, { run_in_background: true }]) isSoft(launch('Agent', { ...NOFIELD, ...f }, APP), JSON.stringify(f));
  isSoft(launch('Task', NOFIELD, APP), 'Task');
  const r = spawnGuard(JSON.stringify(pre('Agent', NOFIELD)), 60, SCRIPT, APP);   // exit 2, one stderr line
  assert.strictEqual(r.code, 2);
  assert.strictEqual(r.stdout, '');
  assert.match(r.stderr, /^CTX-SOFT: [^\n]*\n$/);
});
test('g1g3_test2: app pane at soft, Agent with RESULT_FILE -> still CTX-SOFT', () => {
  isSoft(launch('Agent', { prompt: RF }, APP), 'RF');
});
test('g1g3_test3: app pane at soft, Workflow -> CTX-SOFT', () => {
  isSoft(launch('Workflow', { script: RF }, APP), 'Workflow');
});
test('g1g3_test4: app pane below soft, Agent without the line -> BG-RESULT-FILE (field or not); with the line -> allow', () => {
  for (const f of [{}, { run_in_background: false }, { run_in_background: true }]) {
    isBg(launch('Agent', { ...NOFIELD, ...f }, APP, 199999), JSON.stringify(f));
    assert.deepStrictEqual(launch('Agent', { prompt: RF, ...f }, APP, 199999), ALLOW, `RF ${JSON.stringify(f)}`);
  }
});
test('g1g3_test5: app pane, tokens unknown, Agent without the line -> BG-RESULT-FILE, never CTX-SOFT', () => {
  const dir = tmpDir('bajzi-cg-');   // no bridge
  isBg(decide(pre('Agent', NOFIELD), { nowMs: Date.now(), dir, env: APP }), 'no bridge');
  writeBridge('s1', 99, Date.now(), dir);   // bridge without used_tokens
  isBg(decide(pre('Agent', NOFIELD), { nowMs: Date.now(), dir, env: APP }), 'no tokens');
  assert.deepStrictEqual(decide(pre('Agent', { prompt: RF }), { nowMs: Date.now(), dir, env: APP }), ALLOW);
});
test('g1g3_test6: no env, Agent without field and line -> allow at any token count', () => {
  for (const tokens of [0, 1000, 234000, 5000000]) assert.deepStrictEqual(launch('Agent', NOFIELD, {}, tokens), ALLOW, String(tokens));
  assert.deepStrictEqual(launch('Agent', { ...NOFIELD, run_in_background: false }, {}), ALLOW);
});
test('g1g3_test7: no env, Agent run_in_background true -> BG-RESULT-FILE without the line, allow with it', () => {
  isBg(launch('Agent', { ...NOFIELD, run_in_background: true }, {}), 'no line');
  assert.deepStrictEqual(launch('Agent', { prompt: RF, run_in_background: true }, {}), ALLOW);
  for (const bad of ['  RESULT_FILE: runtime/results/a.md', 'RESULT_FILE: /x/y.md', 'RESULT_FILE: ../x.md', 'RESULT_FILE: runtime/results/../x.md',
    'RESULT_FILE: /abs/runtime/results/a.md', 'RESULT_FILE: runtime/results/sub/a.md', 'RESULT_FILE: runtime/results/a.txt', 'RESULT_FILE: runtime/results/A.md',
    'RESULT_FILE: runtime/results/a.md extra', 'RESULT_FILE: C:/x/runtime/results/a.md']) {
    isBg(launch('Agent', { prompt: `do it\n${bad}`, run_in_background: true }, {}), bad);
  }
  assert.deepStrictEqual(launch('Agent', { prompt: 'a\r\nRESULT_FILE: runtime/results/a-b_c.1.md\r\nb', run_in_background: true }, {}), ALLOW, 'crlf');
  isBg(launch('Agent', { prompt: 'RESULT_FILE:', run_in_background: true }, {}), 'no path');
  isBg(launch('Agent', { prompt: 'see RESULT_FILE: x', run_in_background: true }, {}), 'not at line start');
});
test('g1g3_test8: no env, Workflow without the line -> BG-RESULT-FILE', () => {
  isBg(launch('Workflow', { script: 'x' }, {}), 'script');
  isBg(launch('Workflow', { args: { a: 1 } }, {}), 'args');
  isBg(launch('Workflow', {}, {}), 'empty');
  assert.deepStrictEqual(launch('Workflow', { script: RF }, {}), ALLOW);
  assert.deepStrictEqual(decide(pre('Workflow', { script: 'x' }, { agent_id: 'a1' }), { nowMs: Date.now(), dir: tmpDir('bajzi-cg-'), env: {} }), ALLOW, 'sub-agent');
});
test('routing full (Q6): a web-fetch launch is exempt from the RESULT_FILE rule (app pane, or run_in_background true), never from CTX-SOFT', () => {
  const web = extra => ({ prompt: 'read https://example.com/a for me', subagent_type: 'web-fetch', model: 'haiku', ...extra });
  assert.deepStrictEqual(launch('Agent', web({}), APP, 199999), ALLOW, 'app pane, no line');
  assert.deepStrictEqual(launch('Task', web({ run_in_background: true }), APP, 199999), ALLOW, 'Task, app pane');
  assert.deepStrictEqual(launch('Agent', web({ run_in_background: true }), {}, 234000), ALLOW, 'no env, run_in_background true');
  assert.deepStrictEqual(launch('Agent', web({ run_in_background: false }), {}, 234000), ALLOW);
  isSoft(launch('Agent', web({}), APP), 'soft still wins');
  // the exemption is the subagent_type alone: any other launch still needs the line
  for (const [tool, ti] of [['Agent', { ...web({}), subagent_type: 'Explore', run_in_background: true }], ['Agent', { ...web({ run_in_background: true }), subagent_type: undefined }],
    ['Agent', { ...web({ run_in_background: true }), subagent_type: 'Web-Fetch' }], ['Agent', { ...web({ run_in_background: true }), subagent_type: 'web-fetcher' }],
    ['Workflow', { script: web({}).prompt }]]) {
    isBg(launch(tool, ti, {}), `${tool} ${JSON.stringify(ti.subagent_type)}`);
  }
});

test('g1g3_test9: ORCH_CTX_LIMIT_TOKENS "abc", "0" or empty counts as unset', () => {
  for (const v of ['abc', '0', '', '-1', '1.5', ' 100']) {
    const env = { ORCH_CTX_LIMIT_TOKENS: v };
    assert.deepStrictEqual(launch('Agent', NOFIELD, env), ALLOW, JSON.stringify(v));
    isBg(launch('Agent', { ...NOFIELD, run_in_background: true }, env), JSON.stringify(v));
  }
});
test('g1g3_test10: app pane at soft, Bash or Read -> allow', () => {
  for (const [tool, ti] of [['Bash', { command: 'npm test' }], ['Bash', { command: 'npm test', run_in_background: true }], ['Read', { file_path: 'a.js' }], ['Write', { file_path: 'a.js' }]]) {
    assert.deepStrictEqual(launch(tool, ti, APP), ALLOW, tool);
  }
});
test('g1g3_test11: each deny text is one line starting with its code', () => {
  const bg = launch('Agent', NOFIELD, APP, 199999);
  const sf = launch('Agent', NOFIELD, APP);
  assert.ok(/^BG-RESULT-FILE: [^\n]*$/.test(bg.reason));
  assert.ok(/^CTX-SOFT: [^\n]*$/.test(sf.reason));
  assert.ok(/^CTX-HARD \d+\/\d+: [^\n]*$/.test(atCwd('Bash', { command: 'npm test' }).reason));
});
test('g1g3: hard wins over soft (T3 / G2 line); soft wins over the RESULT_FILE rule', () => {
  denied(soft('Agent', NOFIELD, { ORCH_CTX_HARD_TOKENS: '200000', ORCH_CTX_LIMIT_TOKENS: '100000' }), 'hard over soft');
  isSoft(launch('Agent', NOFIELD, { ORCH_CTX_HARD_TOKENS: '300000', ORCH_CTX_LIMIT_TOKENS: '100000' }, 234000), 'soft', 234000, 100000);
});

test('subagent_call_at_parent_hard_allowed', () => {
  for (const [tool, ti] of [['Agent', { prompt: 'x' }], ['Workflow', { script: 'x' }], ['TaskOutput', { block: true }], ['Bash', { command: 'npm test', run_in_background: true }]]) {
    assert.deepStrictEqual(atCwd(tool, ti, { agent_id: 'sub-1' }), ALLOW, tool);
  }
});

test('brain_note_allowed_at_hard', () => {
  for (const cmd of ['brain digest', 'brain digest --since 2d', 'brain find handoff', '/usr/local/bin/brain find x', './brain digest 2>/dev/null',
    'brain note "Handoff: fix (guard); tokens, limits"', "brain note 'ctx guard (a; b), c | d && e $x `y`'",
    'brain note decision:ctx-guard.tokens=200k "multi word, with (parens); and semicolons"', '  brain digest  ']) {
    assert.deepStrictEqual(atCwd('Bash', { command: cmd }), ALLOW, cmd);
  }
  for (const cmd of ['brain note "x"; rm -rf ~', 'brain note "$(id)"', 'brain digest x | sh', "brain note 'a' && curl y", 'brain note "a`id`"', 'brain note "$HOME"',
    'brain digest > out', 'brain digest\nrm -rf x', 'brain digest x 2>/dev/null; id', 'brain forget x', 'brain', 'xbrain digest', 'env brain digest', 'brain note x 2>&1']) {
    denied(atCwd('Bash', { command: cmd }), JSON.stringify(cmd));
  }
  denied(atCwd('PowerShell', { command: 'brain digest' }), 'PowerShell');
  assert.deepStrictEqual(atCwd('Bash', { command: 'brain digest', run_in_background: true }).kind, 'deny', 'background brain');
});

test('unknown context = allow: no bridge, corrupt, future-dated, unsafe id (age alone never makes a bridge unknown)', () => {
  const dir = tmpDir('bajzi-cg-');
  assert.deepStrictEqual(decide(pre('Agent', {}), { nowMs: Date.now(), dir }), { kind: 'allow' });
  fs.writeFileSync(path.join(dir, 'bajzi-ctx-s1.json'), 'garbage');
  assert.deepStrictEqual(decide(pre('Agent', {}), { nowMs: Date.now(), dir }), { kind: 'allow' });
  fs.writeFileSync(path.join(dir, 'bajzi-ctx-s1.json'), JSON.stringify({ used_pct: 90, used_tokens: 234000, ts: Date.now() + 6000 }));
  assert.deepStrictEqual(decide(pre('Agent', {}), { nowMs: Date.now(), dir }), { kind: 'allow' });
  assert.deepStrictEqual(decide(Object.assign(pre('Agent', {}), { session_id: '../s1' }), { nowMs: Date.now(), dir }), { kind: 'allow' });
});

// ---- the bridge has no age limit (only compaction forgets a value): an idle session at hard is still denied
const LS = pre('Bash', { command: 'ls' }, { cwd: CWD });
const ENV = { ORCH_CTX_HARD_TOKENS: '170000' };
// SessionStart with source `compact` for s1 at time T, through the real hook module (status dir sd, bridge dir dir).
const compact = (dir, sd, T) => require('../session-signal.js').handle({ session_id: 's1', hook_event_name: 'SessionStart', source: 'compact' }, {}, T, sd, dir);

test('stale_bridge_above_hard_still_denies', () => {
  const dir = tmpDir('bajzi-cg-');
  const now = Date.now();
  writeBridge('s1', 60, now - 600_000, dir, 200000);
  denied(decide(LS, { nowMs: now, dir, env: ENV }), 'decide', 200000, 170000);
  const r = runScript(SCRIPT, JSON.stringify(LS), { TMPDIR: dir, ORCH_CTX_LIMIT_TOKENS: undefined, ...ENV });
  assert.deepStrictEqual([r.code, r.stdout], [2, '']);
  assert.match(r.stderr, LINE_RE(200000, 170000));
});

test('compact_clears_bridge', () => {
  const dir = tmpDir('bajzi-cg-');
  const now = Date.now();
  writeBridge('s1', 60, now - 600_000, dir, 200000);
  compact(dir, tmpDir('bajzi-sd-'), now);
  assert.ok(!fs.existsSync(path.join(dir, 'bajzi-ctx-s1.json')));
  assert.deepStrictEqual(decide(LS, { nowMs: now + 1, dir, env: ENV }), ALLOW);
});

test('compact_clears_bridge_even_when_status_dir_unwritable', () => {
  const dir = tmpDir('bajzi-cg-');
  const file = path.join(tmpDir('bajzi-sd-'), 'file');
  const now = Date.now();
  fs.writeFileSync(file, 'x');
  writeBridge('s1', 60, now - 600_000, dir, 200000);
  // prune/put come after the delete: a status dir that cannot be written, and one whose prune throws, change nothing.
  assert.doesNotThrow(() => compact(dir, path.join(file, 'sub'), now));
  const ss = require('../lib/session-status');
  const prune = ss.prune;
  ss.prune = () => { throw new Error('status dir gone'); };
  try { writeBridge('s1', 60, now - 600_000, dir, 200000); compact(dir, file, now + 1); } catch { /* runHook logs it and exits 0 */ } finally { ss.prune = prune; }
  assert.ok(!fs.existsSync(path.join(dir, 'bajzi-ctx-s1.json')));
  assert.deepStrictEqual(decide(LS, { nowMs: now + 2, dir, env: ENV }), ALLOW);
});

test('compact_then_late_statusline_write_does_not_block_first_tool_call', () => {
  // A status-line render that began before the compact ends after it and stores its old high value (ts = its start).
  const dir = tmpDir('bajzi-cg-');
  const T = Date.now();
  compact(dir, tmpDir('bajzi-sd-'), T);
  writeBridge('s1', 60, T - 1500, dir, 200000);
  assert.deepStrictEqual(decide(LS, { nowMs: T + 1000, dir, env: ENV }), ALLOW);
  writeBridge('s1', 60, T, dir, 200000);                              // at the marker = before the compact
  assert.deepStrictEqual(decide(LS, { nowMs: T + 1000, dir, env: ENV }), ALLOW);
});

test('post_compact_fresh_bridge_above_hard_still_denies', () => {
  const dir = tmpDir('bajzi-cg-');
  const T = Date.now();
  compact(dir, tmpDir('bajzi-sd-'), T);
  writeBridge('s1', 60, T + 1, dir, 200000);
  denied(decide(LS, { nowMs: T + 2000, dir, env: ENV }), 'first render after the compact', 200000, 170000);
  const w = decide(post('Read'), { nowMs: T + 2000, dir, env: {} });
  assert.strictEqual(w.kind, 'context');                               // the warning reads the same fresh value
  assert.match(w.text, /Context is at 200k tokens/);
});

test('hard_brain_note_template_from_ctx_hard_text_is_allowed', () => {
  const line = atCwd('Bash', { command: 'npm test' }).reason;
  const tpl = LINE_RE(234000, 200000).exec(line)[2];
  const fill = 'ctx guard: `readBridgeInfo` keeps the old value; $x "y" \\ stay inside the quotes';
  const cmd = `brain note ${tpl.replace('<one line, no single quote>', fill)}`;
  assert.ok(cmd.includes('`'), 'the fill carries a backtick');
  assert.deepStrictEqual(atCwd('Bash', { command: cmd }), ALLOW, cmd);
  // The rule behind the single quotes still holds inside double quotes.
  for (const cmd of ['brain note "a`id`"', 'brain note "$HOME"', 'brain note "a\\b"', 'brain note "say \\"hi\\""']) {
    denied(atCwd('Bash', { command: cmd }), JSON.stringify(cmd));
  }
});

test('doc: the handoff skill at-hard step names the CTX-HARD brain note template, one bare brain note, no check script', () => {
  const tpl = LINE_RE(234000, 200000).exec(atCwd('Bash', { command: 'npm test' }).reason)[2];
  const sec = hardSection('bajzi');
  assert.ok(sec.includes(`brain note ${tpl}`), 'the skill quotes the guard template');
  const cmds = [...sec.matchAll(/```bash\n([\s\S]*?)```/g)].map(m => m[1].trim());
  assert.ok(cmds.includes(`brain note ${tpl}`), 'one bare brain note in its own code block');
  assert.doesNotMatch(sec, /brain-note-check|node </, 'the check script is refused at hard');
  assert.deepStrictEqual(hardAt(repo('main'), 'Bash', { command: `brain note ${tpl.replace('<one line, no single quote>', 'kept `bridge.js` age-free')}` }), ALLOW);
});

test('PostToolUse with ORCH_CTX_LIMIT_TOKENS warns by tokens (not percent), states the tokens, keeps the tag and the debounce', () => {
  const now = Date.now();
  const run = (pct, tokens, env, n = 1) => {
    const dir = tmpDir('bajzi-cg-');
    writeBridge('s1', pct, now, dir, tokens);
    const out = [];
    for (let i = 0; i < n; i++) out.push(decide(post('Read'), { nowMs: now, dir, env }));
    return out;
  };
  const LIM = { ORCH_CTX_LIMIT_TOKENS: '200000' };
  const w = run(59, 234000, LIM)[0];
  assert.strictEqual(w.kind, 'context');
  assert.match(w.text, /^\[bajzi:ctx-warn-40\] Context is at 234k tokens/);
  assert.match(w.text, /no new scope/);
  assert.match(w.text, /\/bajzi:handoff/);
  assert.deepStrictEqual(run(59, 199999, LIM)[0], { kind: 'allow' });           // 59% but under the token limit
  assert.strictEqual(run(10, 200000, LIM)[0].kind, 'context');                  // exactly the limit
  assert.deepStrictEqual(run(59, undefined, LIM)[0], { kind: 'allow' });        // limit set, tokens unknown
  assert.deepStrictEqual(run(59, 234000, { ORCH_CTX_LIMIT_TOKENS: 'x' })[0].kind, 'context');   // invalid = the 200k default
  assert.deepStrictEqual(run(39, 150000, { ORCH_CTX_LIMIT_TOKENS: '0' })[0], { kind: 'allow' });
  assert.deepStrictEqual(run(59, 234000, LIM, 7).map(d => d.kind), ['context', 'allow', 'allow', 'allow', 'allow', 'context', 'allow']);
  assert.doesNotMatch(w.text, /\/clear|50%/);
});

test('PostToolUse at 234k tokens warns on call 1 and call 6 (once per 5 calls)', () => {
  const dir = tmpDir('bajzi-cg-');
  const now = Date.now();
  writeBridge('s1', 45, now, dir, 234000);
  const kinds = [];
  for (let i = 0; i < 7; i++) kinds.push(decide(post('Read'), { nowMs: now, dir, env: {} }).kind);
  assert.deepStrictEqual(kinds, ['context', 'allow', 'allow', 'allow', 'allow', 'context', 'allow']);
  const first = (() => { fs.rmSync(path.join(dir, 'bajzi-ctx-s1-warned.json')); return decide(post('Read'), { nowMs: now, dir, env: {} }); })();
  assert.match(first.text, /^\[bajzi:ctx-warn-40\] Context is at 234k tokens \(warn at 200k\)/);
  assert.match(first.text, /no new scope/);
});

test('no env: the warning keys on used_tokens (200k default), never on the percentage; no tokens = no warning', () => {
  const now = Date.now();
  const go = (pct, tokens, input) => { const dir = tmpDir('bajzi-cg-'); writeBridge('s1', pct, now, dir, tokens); return decide(input, { nowMs: now, dir, env: {} }); };
  assert.deepStrictEqual(go(59, 234355, pre('Bash', { command: 'npm test' })), { kind: 'allow' });
  const w = go(59, 234355, post('Read'));
  assert.strictEqual(w.kind, 'context');
  assert.match(w.text, /^\[bajzi:ctx-warn-40\] Context is at 234k tokens \(warn at 200k\)/);
  assert.doesNotMatch(w.text, /\/clear|\b(?:the user|the owner|ask)\b/i);
  assert.strictEqual(go(45, 200000, post('Read')).kind, 'context');
  assert.deepStrictEqual(go(45, 150000, post('Read')), { kind: 'allow' });
  assert.deepStrictEqual(go(90, undefined, post('Read')), { kind: 'allow' });
});

test('PostToolUse below the token limit never warns and writes no state', () => {
  const dir = tmpDir('bajzi-cg-');
  writeBridge('s1', 39, Date.now(), dir, 150000);
  assert.deepStrictEqual(decide(post('Read'), { nowMs: Date.now(), dir, env: {} }), { kind: 'allow' });
  assert.ok(!fs.existsSync(path.join(dir, 'bajzi-ctx-s1-warned.json')));
});

test('unknown hook_event_name = allow', () => {
  assert.deepStrictEqual(at(90, { session_id: 's1', hook_event_name: 'Stop' }), { kind: 'allow' });
});

function spawnGuard(stdin, pct, script = SCRIPT, env = HARD) {
  const tmp = tmpDir('bajzi-cgt-');
  if (pct !== undefined) writeBridge('s1', pct, Date.now(), tmp, 234000);
  return runScript(script, stdin, { TMPDIR: tmp, ORCH_CTX_LIMIT_TOKENS: undefined, ...env });
}

test('RF2: context guard survives bad stdin', () => {
  for (const stdin of ['', 'not json', '[]', '{"hook_event_name":"PreToolUse","tool_name":"Agent"}',
    '{"session_id":"s1","tool_name":"Agent"}']) {
    const r = spawnGuard(stdin, 90);
    assert.strictEqual(r.code, 0, stdin);
    assert.strictEqual(r.stdout, '', stdin);
    assert.strictEqual(r.stderr, '', stdin);
  }
  const bom = spawnGuard('\ufeff' + JSON.stringify(pre('Agent', {})), 90);
  assert.strictEqual(bom.code, 2);
  assert.match(bom.stderr, LINE_RE(234000, 200000));
});

// ---- ORCH_CTX_LIMITS_FILE: the app rewrites the limits of a running session (lib/hook-io.js ctxLimits)
// One bridge dir per test; every rewrite of the limits file changes its size (the cache keys on mtime + size).
function limitsFixture(t, tokens) {
  const clean = d => t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const dir = tmpDir('bajzi-cglf-');
  const file = path.join(dir, 'limits.json');
  clean(dir);
  const now = Date.now();
  writeBridge('s1', 50, now, dir, tokens);
  return { file, put: s => fs.writeFileSync(file, s), setTokens: n => writeBridge('s1', 50, now, dir, n),
    unWarn: () => fs.rmSync(path.join(dir, 'bajzi-ctx-s1-warned.json'), { force: true }),   // the warning is once per 5 calls
    drop: () => fs.rmSync(file, { force: true }),
    go: (input, env) => decide(input, { nowMs: now, dir, env }) };
}
const withFile = (file, env = {}) => ({ ...env, ORCH_CTX_LIMITS_FILE: file });

test('limits file: file soft overrides env soft; the PostToolUse warning fires at the file value and the pane is at soft', t => {
  const { file, put, go } = limitsFixture(t, 160000);
  const env = () => withFile(file, { ORCH_CTX_LIMIT_TOKENS: '200000' });
  assert.deepStrictEqual(go(post('Read'), env()), ALLOW, 'no file yet: env soft 200000');
  isBg(go(pre('Agent', NOFIELD), env()), 'no file yet: env soft 200000, under the limit');
  put('{"soft":150000}');
  const w = go(post('Read'), env());
  assert.strictEqual(w.kind, 'context');
  assert.match(w.text, /Context is at 160k tokens \(warn at 150k\)/);
  isSoft(go(pre('Agent', NOFIELD), env()), 'file soft', 160000, 150000);
  put('{"soft":190000}');
  assert.deepStrictEqual(go(post('Read'), env()), ALLOW, 'file soft raised: no warning at 160k');
});

test('limits file: file hard blocks at the new value with no restart', t => {
  const { file, put, go } = limitsFixture(t, 150000);
  put('{"hard":200000}');
  assert.deepStrictEqual(go(LS, withFile(file)), ALLOW, 'under the file hard');
  put('{"hard":99999}');
  denied(go(LS, withFile(file)), 'file hard lowered', 150000, 99999);
  const dir = path.dirname(file);
  const r = runScript(SCRIPT, JSON.stringify(LS), { TMPDIR: dir, ORCH_CTX_LIMIT_TOKENS: undefined, ORCH_CTX_HARD_TOKENS: undefined, ORCH_CTX_LIMITS_FILE: file });
  assert.deepStrictEqual([r.code, r.stdout], [2, '']);
  assert.match(r.stderr, LINE_RE(150000, 99999));
  put('{"hard":250000}');
  assert.deepStrictEqual(go(LS, withFile(file)), ALLOW, 'file hard raised over env');
  assert.deepStrictEqual(go(LS, withFile(file, { ORCH_CTX_HARD_TOKENS: '100000' })), ALLOW, 'file hard overrides env hard in both directions');
});

test('limits file: each field overrides alone; the other field keeps its env value', t => {
  const { file, put, go } = limitsFixture(t, 234000);
  put('{"soft":150000}');
  denied(go(LS, withFile(file, { ORCH_CTX_HARD_TOKENS: '200000' })), 'file soft only: env hard kept');
  isSoft(go(pre('Agent', NOFIELD), withFile(file, { ORCH_CTX_HARD_TOKENS: '300000' })), 'file soft only', 234000, 150000);
  put('{"hard":100000}');
  assert.deepStrictEqual(go(post('Read'), withFile(file, { ORCH_CTX_LIMIT_TOKENS: '250000' })), ALLOW, 'file hard only: env soft kept (250k)');
  put('{"soft":100000,"hard":"x","extra":[1]}');
  isSoft(go(pre('Agent', NOFIELD), withFile(file, { ORCH_CTX_HARD_TOKENS: '300000' })), 'valid soft next to an invalid hard', 234000, 100000);
});

test('limits file: bad JSON, a missing or relative file, an invalid field = the env values, and never a deny on their own', t => {
  const { file, put, drop, go, setTokens, unWarn } = limitsFixture(t, 150000);   // 150k: under the 200k default warning
  const bad = ['{oops', '', '[]', '"abc"', 'null', '5', '{"soft":"x"}', '{"soft":0}', '{"soft":1.5}', '{"soft":-5}', '{"soft":null}',
    '{"soft":true}', '{"soft":9007199254740992}', '{"soft":1e400}', '{"hard":"5"}', '{"soft":{"n":1}}'];
  const ENV = { ORCH_CTX_LIMIT_TOKENS: '200000', ORCH_CTX_HARD_TOKENS: '200000' };
  const check = (label, env) => {
    assert.deepStrictEqual(go(pre('Agent', NOFIELD), env), ALLOW, `${label}: no env, Agent`);
    assert.deepStrictEqual(go(pre('Bash', { command: 'ls' }), env), ALLOW, `${label}: no env, Bash`);
    assert.deepStrictEqual(go(post('Read'), env), ALLOW, `${label}: no env, no warning`);
    setTokens(150000);
    assert.deepStrictEqual(go(pre('Agent', NOFIELD), env), ALLOW, `${label}: no env, Agent`);
    assert.deepStrictEqual(go(pre('Bash', { command: 'ls' }), env), ALLOW, `${label}: no env, Bash`);
    assert.deepStrictEqual(go(post('Read'), env), ALLOW, `${label}: no env, no warning`);
    setTokens(234000);
    unWarn();
    const kept = { ...ENV, ...env };
    denied(go(LS, kept), `${label}: env values kept`);
    assert.match(go(post('Read'), kept).text, /warn at 200k/, `${label}: env soft kept`);
  };
  const cases = [...bad.map(text => [JSON.stringify(text), withFile(file), () => put(text)]),
    ['relative path', { ORCH_CTX_LIMITS_FILE: path.basename(file) }, () => put('{"soft":100000,"hard":50000}')],
    ['empty path', { ORCH_CTX_LIMITS_FILE: '' }, () => {}],
    ['missing file', withFile(file), () => drop()],
    ['a directory', withFile(path.dirname(file)), () => {}]];
  for (const [label, env, arrange] of cases) { arrange(); check(label, env); }
});

test('end to end: exit-2 block, exempt = no output, warn envelope', () => {
  const d = spawnGuard(JSON.stringify(pre('Agent', { prompt: 'x' })), 60);
  assert.deepStrictEqual([d.code, d.stdout], [2, '']);
  const ok = spawnGuard(JSON.stringify(pre('Skill', { skill: 'bajzi:handoff' })), 60);
  assert.strictEqual(ok.code, 0);
  assert.strictEqual(ok.stdout, '');
  const w = JSON.parse(spawnGuard(JSON.stringify(post('Read')), 42).stdout);
  assert.strictEqual(w.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(w.hookSpecificOutput.additionalContext, /^\[bajzi:ctx-warn-40\]/);
});

test('hooks.json wires the guard (via pre-tool.js / post-tool.js) on PreToolUse and PostToolUse for every tool', () => {
  const h = JSON.parse(fs.readFileSync(path.join(NODE_DIR, '..', 'hooks.json'), 'utf8')).hooks;
  for (const [ev, script] of [['PreToolUse', 'pre-tool.js'], ['PostToolUse', 'post-tool.js']]) {
    const e = h[ev].find(x => x.hooks.some(k => k.command === `node "\${CLAUDE_PLUGIN_ROOT}/hooks/node/${script}"`));
    assert.ok(e, ev);
    assert.strictEqual(e.matcher, '.*');
    assert.strictEqual(e.hooks[0].timeout, ev === 'PreToolUse' ? 10 : 5);
  }
  assert.ok(!JSON.stringify(h).includes('context-guard.js'), 'context-guard.js must not also be wired directly');
  assert.strictEqual(h.PostToolUse[0].matcher, 'Agent|Task');   // mode.sh case 12s pins this
  // Both combined scripts run the context check on every tool.
  const dir = probeCopy();
  for (const tool of ['Agent', 'Task', 'Read', 'Write', 'Edit', 'Bash', 'PowerShell', 'Grep', 'Glob', 'Skill',
    'WebFetch', 'WebSearch', 'mcp__srv__get', 'SomeFutureTool']) {
    for (const [ev, script] of [['PreToolUse', 'pre-tool.js'], ['PostToolUse', 'post-tool.js']]) {
      const r = runScript(path.join(dir, script), JSON.stringify({ session_id: 's1', hook_event_name: ev, tool_name: tool, tool_input: {} }));
      assert.match(r.stdout, /probe:context-guard/, `${ev} ${tool}`);
    }
  }
  // The real check is live through the real combined scripts.
  const d = spawnGuard(JSON.stringify(pre('Agent', { prompt: 'x' })), 55, path.join(NODE_DIR, 'pre-tool.js'));
  assert.deepStrictEqual([d.code, d.stdout], [2, '']);
  assert.match(d.stderr, LINE_RE(234000, 200000));
  const w = JSON.parse(spawnGuard(JSON.stringify(post('Write')), 42, path.join(NODE_DIR, 'post-tool.js')).stdout);
  assert.match(w.hookSpecificOutput.additionalContext, /^\[bajzi:ctx-warn-40\]/);
});

// Best of 3 batches: `node --test` runs the test FILES in parallel, and a batch that overlaps the
// status line's own p95 test measures CPU contention, not the guard.
test('p95 of 20 runs < 100 ms (exempt path and deny path), best of 3 batches', PERF, () => {
  const tmp = tmpDir('bajzi-cgt-');
  for (const input of [pre('Write', { file_path: 'runtime/handoff/x.md' }), pre('Agent', { prompt: 'x' })]) {
    const stdin = JSON.stringify(input);
    const batches = [];
    for (let b = 0; b < 3 && !(batches.length && Math.min(...batches) < 100); b++) {
      writeBridge('s1', 55, Date.now(), tmp, 234000);
      const ms = [];
      for (let i = 0; i < 20; i++) ms.push(runScript(SCRIPT, stdin, { TMPDIR: tmp, ...HARD }).ms);
      batches.push(p95(ms));
    }
    assert.ok(Math.min(...batches) < 100, `${input.tool_name} p95 per batch ${batches.map(x => x.toFixed(1)).join(' / ')} ms`);
  }
});

// ---- Fable 5160f767 decision 3: a sub-agent writes its result file while the parent is at hard
test('F3: sub-agent Write to runtime/results at hard is allowed, the main session is refused; round paths differ', () => {
  assert.deepStrictEqual(atCwd('Write', { file_path: 'runtime/results/s1-fix-r1.md' }, { agent_id: 'a1' }), ALLOW);
  denied(atCwd('Write', { file_path: 'runtime/results/s1-fix-r1.md' }), 'main session');
  denied(atCwd('Write', { file_path: `${CWD}/runtime/results/s1-fix-r1.md` }), 'main session absolute');
  assert.deepStrictEqual(launch('Agent', { prompt: 'x\nRESULT_FILE: runtime/results/s1-review-r1.md' }, APP, 199999), ALLOW);
  isBg(launch('Agent', { prompt: 'x\nRESULT_FILE: runtime/results/s1-review-r1.md extra' }, APP, 199999), 'trailing text');
  assert.ok(BG_LINE.includes('runtime/results/<name>.md'));
});

// ---- Fable 5160f767 decisions 1, 2, 4: handoff target, anchor roots, extra write path
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'ignore' });
function repo(branch) {   // a real git work tree; branch null = detached HEAD
  const d = fs.realpathSync(tmpDir('bajzi-cgr-')).replace(/\\/g, '/');
  sh(d, 'init', '-q');
  if (branch === null) fs.writeFileSync(path.join(d, '.git', 'HEAD'), `${'a'.repeat(40)}\n`);
  else sh(d, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`);
  return d;
}
const mk = (...p) => { fs.mkdirSync(path.join(...p), { recursive: true }); return path.join(...p).replace(/\\/g, '/'); };
const hardAt = (cwd, tool, ti, env = {}) => at(55, pre(tool, ti, { cwd }), 0, { ...HARD, ...env });

test('F2: every CTX-HARD refusal names the absolute handoff target; the slug follows the slug rule', () => {
  const cases = [[null, 'default'], ['Feature/Foo_Bar', 'feature-foo_bar'], ['main', 'main'],
    [`${'a'.repeat(59)}-${'b'.repeat(10)}`, 'a'.repeat(59)], ['fix/\u00f1x.y', 'fix-x.y']];
  for (const [branch, slug] of cases) {
    const d = repo(branch);
    assert.strictEqual(targetOf(hardAt(d, 'Bash', { command: 'npm test' })), `${d}/runtime/handoff/${slug}.md`, String(branch));
  }
  const plain = fs.realpathSync(tmpDir('bajzi-cgn-')).replace(/\\/g, '/');   // not a repo: cwd, default
  assert.strictEqual(targetOf(hardAt(plain, 'Agent', { prompt: 'x' })), `${plain}/runtime/handoff/default.md`);
  const d = repo('main');
  const proj = '/proj/root';
  assert.strictEqual(targetOf(hardAt(d, 'Agent', {}, { CLAUDE_PROJECT_DIR: proj })), `${proj}/runtime/handoff/main.md`, 'CLAUDE_PROJECT_DIR first');
  assert.strictEqual(targetOf(hardAt(mk(d, 'web', 'src'), 'Agent', {})), `${d}/runtime/handoff/main.md`, 'git root from a subfolder');
});

// The "At the context hard limit" section of a handoff skill (bajzi, or its cowork build).
const hardSection = file => /^## At the context hard limit\n([\s\S]*?)(?=^## )/m.exec(fs.readFileSync(path.join(NODE_DIR, '..', '..', '..', file, 'skills', 'handoff', 'SKILL.md'), 'utf8'))[1];

test('F2: Bash at hard allows exactly the symbolic-ref command; the handoff skill hard branch uses only allowed calls', () => {
  const d = repo('main');
  assert.deepStrictEqual(hardAt(d, 'Bash', { command: 'git symbolic-ref --quiet --short HEAD' }), ALLOW);
  denied(hardAt(d, 'Bash', { command: 'git status' }), 'git status refused at hard');
  for (const [file, cowork] of [['bajzi', false], ['bajzi-cowork', true]]) {
    const sec = hardSection(file);
    assert.match(sec, /CTX-HARD/);
    assert.match(sec, /no mkdir|No mkdir/);
    const cmds = [...sec.matchAll(/```bash\n([\s\S]*?)```/g)].map(m => m[1].trim());
    assert.ok(cmds.length <= 2, `${file}: at most two Bash blocks`);
    for (const c of cmds) assert.deepStrictEqual(hardAt(d, 'Bash', { command: c }), ALLOW, `${file}: ${c}`);
    assert.ok(cowork || cmds.length === 2, `${file}: the slug command and the brain note`);
  }
});

test('F1: handoff write allowed from a repo subfolder, a worktree, CLAUDE_PROJECT_DIR; refused above the nearest .git', () => {
  const r = repo('main');
  const sub = mk(r, 'web', 'src');
  for (const f of [`${r}/runtime/handoff/x.md`, `${r}/runtime/HANDOFF.md`, `${sub}/runtime/handoff/x.md`, 'runtime/handoff/x.md', '../../runtime/handoff/x.md']) {
    assert.deepStrictEqual(hardAt(sub, 'Write', { file_path: f }), ALLOW, f);
  }
  const wt = fs.realpathSync(tmpDir('bajzi-cgw-')).replace(/\\/g, '/');   // worktree: .git is a file
  fs.writeFileSync(path.join(wt, '.git'), 'gitdir: /somewhere/else\n');
  assert.deepStrictEqual(hardAt(mk(wt, 'pkg'), 'Edit', { file_path: `${wt}/runtime/handoff/feat-y.md` }), ALLOW, 'worktree file');
  for (const f of [`${r}/runtime/handoff/sub/x.md`, `${r}/runtime/handoff/x.txt`, `${r}/runtime/handoff/../../x.md`, 'runtime/handoff/../../x.md', `${r}/runtime/handoff/.md`,
    `${r}/runtime/handoff/`, `${r}/src/runtime/handoff/../x.md`, `${r}/runtime/handoffx/x.md`, `${path.dirname(r)}/runtime/handoff/x.md`]) {
    denied(hardAt(sub, 'Write', { file_path: f }), f);
  }
  const inner = mk(r, 'inner', 'src');
  fs.mkdirSync(path.join(r, 'inner', '.git'));
  denied(hardAt(inner, 'Write', { file_path: `${r}/runtime/handoff/x.md` }), 'repo above the nearest .git');
  assert.deepStrictEqual(hardAt(inner, 'Write', { file_path: `${r}/inner/runtime/handoff/x.md` }), ALLOW, 'nearest .git root');
  assert.deepStrictEqual(hardAt(inner, 'Write', { file_path: `${r}/runtime/handoff/x.md` }, { CLAUDE_PROJECT_DIR: r }), ALLOW, 'CLAUDE_PROJECT_DIR');
  denied(hardAt(inner, 'Write', { file_path: `${r}/runtime/handoff/x.md` }, { CLAUDE_PROJECT_DIR: 'relative/dir' }), 'relative CLAUDE_PROJECT_DIR ignored');
});

test('F4: ORCH_CTX_EXTRA_WRITE_PATH allows exactly one path; unset or malformed is ignored', () => {
  const X = '/srv/extra/state.md';
  const w = (file, v) => hardAt(CWD, 'Write', { file_path: file }, v === undefined ? {} : { ORCH_CTX_EXTRA_WRITE_PATH: v });
  denied(w(X), 'unset');
  assert.deepStrictEqual(w(X, X), ALLOW);
  assert.deepStrictEqual(hardAt(CWD, 'Edit', { file_path: X }, { ORCH_CTX_EXTRA_WRITE_PATH: X }), ALLOW, 'Edit');
  denied(w('/srv/extra/other.md', X), 'sibling');
  denied(w('/srv/extra/state.md.bak', X), 'suffix');
  denied(w('/srv/extra/../extra/x.md', X), 'dotdot');
  for (const bad of ['', 'state.md', './state.md', '/srv/extra/*.md', '/srv/../etc/passwd', '/srv/extra/', '/srv/extra\\', 'x:']) {
    denied(w(bad || X, bad), JSON.stringify(bad));
  }
  const WIN = 'E:/extra/state.md';
  assert.deepStrictEqual(w('E:\\extra\\state.md', WIN), ALLOW, 'windows backslashes');
  assert.deepStrictEqual(w('e:/Extra/State.md', WIN), ALLOW, 'windows case-insensitive');
  denied(w('/srv/extra/state.md', WIN), 'other form');
});

test('calibrate_brief_result_line_passes_context_guard_app_pane', () => {
  const d = tmpDir('bajzi-calib-');
  fs.mkdirSync(path.join(d, 'runtime/findings'), { recursive: true });
  fs.writeFileSync(path.join(d, 'runtime/findings/debt.blind.md'), '# Blind re-rate\n');
  // The real FC brief calibrate output, verbatim, as an app-pane Agent prompt.
  const brief = execFileSync('node', [path.join(NODE_DIR, '..', '..', 'lib', 'findings-cli.js'), 'brief', 'calibrate'], { cwd: d, encoding: 'utf8' });
  const prompt = fs.readFileSync(path.join(d, brief.trim()), 'utf8');
  assert.match(prompt, /^RESULT_FILE: runtime\/results\/debt-calibrate-[a-z0-9._-]+\.md$/m, 'per-run line, lowercase name');
  assert.deepStrictEqual(decide(pre('Agent', { prompt, run_in_background: true }), { nowMs: Date.now(), dir: tmpDir('bajzi-cg-'), env: APP }), ALLOW);
});
