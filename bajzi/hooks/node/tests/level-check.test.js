'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { check } = require('../saver-guard');
const { handle } = require('../level');
const { render } = require('../statusline');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'level-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = path.join(home, 'my project');
  const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
  const log = path.join(cwd, 'runtime/routing-violations.log');
  const router = path.join(home, '.claude/cc-router.log');
  const tx = path.join(home, 's1.jsonl');
  const env = { CC_WORKER_MODE: 'quality' };
  const input = { cwd, session_id: 's1', transcript_path: tx, prompt: '/bajzi:level check' };
  put(log, '');
  const bash = (command, extra) => check({ ...input, tool_name: 'Bash', tool_input: { command }, ...extra }, { env, home });
  return { home, cwd, put, log, router, tx, env, input, bash, report: opts => handle(input, env, home, opts) };
}

test('headless Claude is refused only at command positions, including in helpers', t => {
  const { bash, env, log } = fixture(t);
  for (const command of ['claude -p x', 'cd sub && X=y env A=b timeout 20s nohup /bin/claude.exe --model opus --print x',
    'bash -lc "claude --verbose -p x"', '"C:\\Program Files\\claude.cmd" -p', 'claude -p --resume abc --model opus',
    'echo x | claude --print', 'claude -p <<EOF\nx\nEOF']) {
    assert.match(bash(command)?.reason || '', /gpt -p/, command);
    assert.equal(bash(command, { agent_id: 'a' })?.kind, 'deny');
  }
  assert.match(fs.readFileSync(log, 'utf8'), /rule=r2-claude-p/);
  for (const command of ['claude --version', 'claude plugin list', 'claude mcp add x -- claude -p', 'claude --help',
    'grep "claude -p" docs', 'git commit -m "bash -c \'claude -p\'"', 'echo claude -p', 'glm -p', 'gpt -p',
    'cat <<EOF\nclaude -p\nEOF', 'claude -p --resume abc-123']) assert.equal(bash(command), null, command);
  for (const mode of ['glm', 'tight']) { env.CC_WORKER_MODE = mode; assert.equal(bash('claude -p')?.kind, 'deny'); }
  env.CC_WORKER_MODE = 'claude';
  assert.equal(bash('claude -p'), null);
});

test('inline write destinations reuse the guard policy; unresolved writes alone warn', t => {
  const { bash, log, put, home, cwd, env } = fixture(t);
  put(path.join(home, '.claude/bajzi/saver-data-paths'), path.join(cwd, 'data.csv'));
  for (const command of ["python3 -c \"open('src/a',mode='r+')\"", "py -c \"p='x';open(p,'a')\"",
    "python - <<'PY'\nfrom pathlib import Path\np=Path('a.js')\np.write_bytes(b'')\nPY",
    "python <<PY\nfor p in ['runtime/a', 'a.py']:\n Path(p).write_text('x')\nPY",
    "python -c \"Path('a').open('x')\"", "python -c \"shutil.copy2('in','out')\"", "python -c \"os.replace('a','b')\"",
    "node --eval \"const p='a';fs.promises.writeFile(p,'x')\"", "node -e \"fs.appendFileSync('a','x')\"",
    "node <<EOF\nfs.copyFileSync('in', 'out')\nEOF", "node -e \"fs.rename('a','b')\"", "node -e \"fs.createWriteStream('x')\"",
    "ruby -e \"File.write('a','x')\"", "perl -e 'open(my $fh, \">\", \"a\")'", "python -c \"open('runtime/worker-mode','w')\"",
    "printf '%s' \"open('src/a','w')\" | python -", "node <<< \"fs.writeFileSync('a','x')\""]) {
    assert.equal(bash(command)?.kind, 'deny', command);
    assert.match(fs.readFileSync(log, 'utf8').trim().split('\n').pop(), /rule=r2-inline/);
  }
  put(log, '');
  for (const command of ["python -c \"p='notes.md';open(p,'w')\"", "node -e \"fs.writeFileSync('runtime/a','x')\"",
    `python -c "open('${os.tmpdir()}/x','w')"`, "python -c \"open('data.csv','w')\"", "python -c \"open('x').read()\"",
    "python -c \"Path('x').open('r')\"", "node -e \"fs.readFileSync('a')\"", "python <<PY\n# open('code','w')\nprint(\"open('code','w')\")\nPY",
    "cat <<EOF\nopen('x','w')\nEOF", "git commit -m \"node -e 'fs.writeFileSync(a,b)'\""]) assert.equal(bash(command), null, command);
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /rule=/);
  assert.equal(bash('python -c "open(make_path(),\'w\')"'), null);
  assert.match(fs.readFileSync(log, 'utf8'), /cause=warn.*rule=r2-inline/);
  env.ANTHROPIC_BASE_URL = 'https://other.invalid';
  assert.equal(bash("python -c \"open('a','w')\""), null);
  assert.equal(bash('claude -p'), null);
});

test('simple shell directories and scratch variables do not turn notes into code', t => {
  const { bash } = fixture(t);
  for (const command of ["cd runtime; python -c \"open('a','w')\"", "cd runtime; cat > pending/a <<'E'\n<h1>Brief</h1>",
    "for f in runtime/a runtime/b; do printf x >> $f; done", "D=runtime; cat > $D/a <<'E'\nx\nE", "python - <<'PY'\np='notes.md'\nopen(p,'w').write('a > b')"]) assert.equal(bash(command), null, command);
  for (const command of ["cd runtime; python -c \"open('../src/a','w')\"", "cd runtime; cat > worker-mode <<'E'\nx\nE",
    "for f in runtime/a src/b; do printf x >> $f; done", "D=runtime; echo x > $D/worker-mode", "cd runtime && echo x > ../src/a"]) assert.equal(bash(command)?.kind, 'deny', command);
});

test('megabyte inline input is bounded', { timeout: 3000 }, t => {
  const { bash } = fixture(t);
  assert.equal(bash(`python <<PY\n#${'x'.repeat(1024 * 1024)}\nopen('src/a','w')\nPY`)?.kind, 'deny');
});

test('status and check agree on L0, closed gate, active and foreign host', t => {
  const { home, cwd, put, env, report } = fixture(t);
  delete env.CC_WORKER_MODE;
  const line = () => render({ cwd }, { env, home, color: true });
  assert.match(line(), /\x1b\[33mL0 \(NO GUARD\)\x1b\[0m/);
  assert.match(report(), /OFF.*level 0.*\/bajzi:level 1[\s\S]*NOT ENFORCED$/);
  put(path.join(cwd, 'runtime/worker-mode'), 'quality');
  assert.match(line(), /L1 \(GUARD OFF\)/);
  assert.match(report(), /L1.*repo.*OFF.*gate closed/);
  put(path.join(cwd, 'runtime/bajzi-mode'), 'day-run');
  assert.match(line(), /L1 \(Qual\.\)/);
  assert.match(report(), /ACTIVE/);
  put(path.join(home, '.claude/bajzi/glm-share.json'), JSON.stringify({ ts: Date.now(), pct: 1 }));
  env.ANTHROPIC_BASE_URL = 'https://other.invalid';
  assert.doesNotMatch(line(), /GUARD/);
  assert.match(report(), /OFF.*non-Anthropic/);
});

const stamp = '2025-01-01T00:00:00Z';
const records = (...uses) => uses.flatMap(([id, name, input, refused]) => [
  { type: 'assistant', timestamp: stamp, message: { content: [{ type: 'tool_use', id, name, input }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: !!refused, content: 'SECRET' }] } },
]).map(x => JSON.stringify(x)).join('\n') + '\n';

test('session evidence: count launches not exits, only successful work, including helper edits', t => {
  const { put, log, router, tx, cwd, report, home } = fixture(t);
  const row = `${stamp} entry=gpt provider=gpt asked=- model=m headless parent=s1 cwd=${cwd}`;
  put(router, [row, row + ' exit=3 dur_ms=2', row.replace('s1', 's11'), row.replace('provider=gpt', 'provider=glm')].join('\n'));
  put(log, `${stamp}\tlevel=glm\tcause=warn\trule=r2-inline\tsid=s1\n${stamp}\tlevel=glm\tcause=blocked\trule=r2-edit\tsid=s1\n${stamp}\tlevel=glm\tcause=blocked\trule=SECRET\tsid=s2`);
  put(tx, records(['1', 'Agent', { subagent_type: 'Explore', model: 'haiku', prompt: 'SECRET' }], ['2', 'Write', { file_path: 'x.js' }, true],
    ['3', 'Edit', { file_path: 'a.md' }], ['4', 'Task', { subagent_type: 'general-purpose' }, true]));
  const sub = path.join(home, 's1/subagents/agent-1.jsonl');
  put(sub, records(['5', 'Write', { file_path: 'runtime/a' }]));
  const text = report();
  for (const re of [/\/clear/, /GPT: 1.*1 non-zero/, /GLM: 1.*0 non-zero/, /Explore.*haiku/, /edits: 0/, /r2-edit: 1/, /r2-inline: 1/, /OK$/]) assert.match(text, re);
  assert.doesNotMatch(text, /SECRET|general-purpose/);
  put(sub, records(['6', 'NotebookEdit', { notebook_path: 'a.ipynb' }]));
  assert.match(report(), /edits: 1[\s\S]*LOOK$/);
  put(sub, records(['7', 'Edit', { file_path: 'notes.md' }]));
  put(tx, records(['8', 'Task', { subagent_type: 'bajzi:implementer', model: 'sonnet' }]));
  assert.match(report(), /implementer.*sonnet[\s\S]*LOOK$/);
});

test('check uses served model when known and never echoes arbitrary log fields', t => {
  const { put, log, tx, router, home, report } = fixture(t);
  const rows = records(['agent', 'Agent', { subagent_type: 'Plan' }]).trim().split('\n').map(l => JSON.parse(l));
  rows[1].toolUseResult = { agentId: 'aa' };
  put(tx, rows.map(r => JSON.stringify(r)).join('\n'));
  put(router, '');
  put(log, `${stamp} cause=warn rule=PRIVATE sid=s1`);
  assert.match(report(), /edits: unknown[\s\S]*LOOK$/);
  put(path.join(home, 's1/subagents/agent-aa.jsonl'), JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-5' } }));
  assert.match(report(), /Plan.*haiku/);
  assert.doesNotMatch(report(), /PRIVATE/);
});

test('missing, partial and legacy evidence cannot pass as complete', t => {
  const { put, log, router, tx, cwd, report } = fixture(t);
  fs.unlinkSync(log);
  assert.match(report(), /GPT: unknown[\s\S]*GLM: unknown[\s\S]*edits: unknown[\s\S]*unknown[\s\S]*LOOK$/);
  assert.equal(fs.existsSync(log), false);
  put(log, ''); put(tx, records(['1', 'Edit', { file_path: 'a.md' }]));
  const row = `${stamp} entry=glm provider=glm headless cwd=${cwd}`;
  put(router, [row.replace('2025', '2020'), row + '-other'].join('\n'));
  assert.match(report(), /OK$/);
  put(router, row);
  assert.match(report(), /missing parent[\s\S]*LOOK$/);
  assert.match(report({ budgetMs: 0 }), /partial[\s\S]*LOOK$/);
});
