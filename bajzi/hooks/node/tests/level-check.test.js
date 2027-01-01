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
    "node <<< \"fs.writeFileSync('a','x')\""]) {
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

// Ignore the per-session heartbeat; check the rule on each individual call.
function commands(t) {
  const { bash, log, put, env } = fixture(t);
  return (command, rule, mode) => {
    if (mode === 'split') Object.assign(env, { BAJZI_SANDBOX: '1', CC_WORKER_MODE: 'glm' });
    put(log, '');
    const result = bash(command);
    const rows = fs.readFileSync(log, 'utf8').split('\n').filter(l => l.includes('rule='));
    assert.equal(result?.kind, rule && !rule.startsWith('warn') ? 'deny' : undefined, command);
    assert.equal(rows.length, rule ? 1 : 0, command);
    if (rule === 'warn-claude') assert.match(rows[0], /cause=warn.*rule=r2-claude-p/);
    else if (rule === 'warn') assert.match(rows[0], /cause=warn.*rule=r2-inline/);
    else if (rule) assert.ok(rows[0].includes('rule=' + rule), rows[0]);
  };
}

test('heredoc belongs to the interpreter before redirects, pipes and conditionals', t => {
  const run = commands(t);
  for (const suffix of ['2>&1', '| tail', '&& npm test']) run(`python3 - <<'PY' ${suffix}\nopen('src/a.js','w')\nPY`, 'r2-inline');
});

test('shell targets retain literal resolution after cd and variable assignments', t => {
  const run = commands(t);
  run('cd /tmp & echo claude > runtime/worker-mode', 'protected');
  for (const cmd of ['cd /tmp; cd "$(git rev-parse --show-toplevel)"; echo x > src/a.js',
    'D=/tmp; D=$(pwd)/src; echo x > $D/a.js', 'cd runtime; cat > pending/a', 'D=runtime; echo x > $D/a',
    'cd runtime && cp a b', 'cd runtime && sed -i s/a/b/ a', 'cd runtime && tee a']) run(cmd, 'r2-shell');
});

test('same-command links and writes compare the same literal names', t => {
  const run = commands(t);
  run('cd sub && ln -s ../src/a.js n.md && echo x > n.md', 'r2-shell');
  run('D=sub; ln -s ../src/a.js $D/n.md; echo x > $D/n.md', 'r2-shell');
});

test('open modes respect keywords, receivers and Ruby writes', t => {
  const run = commands(t);
  for (const call of ["open('src/a.py', errors='replace')", "open('a', encoding='ascii')", "gzip.open('data.gz')",
    "Image.open('assets/a.png')", "Path('src/a').open(encoding='latin-1')", "io.open('a',mode='r')"]) run(`python3 -c "print(${call}.read())"`);
  for (const call of ["open('src/a.py', encoding='utf8', mode='w')", "codecs.open('src/foo.py','w')", "io.open('a','x')",
    "p='a';s=open(p,encoding='utf8').read();open(p,'w')",
    "open(mode='w',file='a')", "p=Path('a');p.open(mode='w')", "(Path('src') / 'a').open('w')"]) run(`python3 -c "${call}"`, 'r2-inline');
  for (const mode of ['w', 'a']) run(`ruby -e "File.open('lib/foo.rb','${mode}'){|f| f.puts 'x'}"`, 'r2-inline');
});

test('split inline shell scratch is writable at L2', t => {
  const run = commands(t);
  run(`python3 -c "open('${os.tmpdir()}/x','w')"`, undefined, 'split');
  run(`python3 -c "open('src/a','w')"`, 'r2-inline');
});

test('unknown inline directories and reassigned targets warn once', t => {
  const run = commands(t);
  for (const prefix of ['cd "$(mktemp -d)" &&', 'T=$(mktemp -d); cd $T;', 'cd /tmp &', 'cd runtime; cd $D;', 'D=runtime; D=src; cd $D;', 'cd runtime ||']) {
    run(`${prefix} python3 -c "open('a.txt','w');open('b','a')"`, 'warn');
    run(`${prefix} python3 -c "open('a.txt').read()"`);
  }
  run(`cd runtime && bash -c "python3 -c \\"open('a','w')\\""`, 'warn');
  run(`cd runtime; python -c "open('a','w')"`);
  run(`cd runtime; python -c "open('../src/a','w')"`, 'r2-inline');
  for (const code of ["p='src/a';p='b';open(p,'w')", "open(make_path(),'w')", "p='a';p+=suffix;open(p,'w')",
    "p='a';p, q = vals;open(p,'w')", "Path(make()).open('w')", "open('a',mode=m)", "os.chdir(d);open('a','w')", "open('$(pwd)/x','w')"]) run(`python3 -c "${code}"`, 'warn');
  run(`python - <<'PY'\np=Path('src') / 'main.py'\np.write_text('x')\nPY`, 'r2-inline');
  run(`python -c "(Path('runtime') / 'a').write_text('x')"`);
});

test('a shift or quoted marker cannot hide a later heredoc', t => {
  const run = commands(t);
  for (const prefix of ['echo $((1<<N))', 'grep -rn "<<PY" docs']) {
    run(`${prefix}\ncat > notes.md <<'E'\na > b\nE`);
    run(`${prefix}\npython - <<'PY'\nopen('src/a.js','w')\nPY`, prefix.startsWith('echo') ? 'warn' : 'r2-inline');
  }
});

test('headless positions distinguish substitutions and wrappers from quoted data', t => {
  const run = commands(t);
  for (const cmd of ['x="$(claude -p hi)"', 'echo "$(claude -p x)"', 'x=`claude -p x`', '{ claude -p x; }',
    'if true; then :; else claude -p x; fi', 'xargs claude -p', 'xargs -n1 claude -p < prompts.txt',
    'xargs -0 -P 2 -I {} claude -p {}', 'xargs --max-args 2 claude -p', 'nice claude -p x', 'sudo -u u claude -p x']) run(cmd, 'r2-claude-p');
  for (const cmd of ["echo '$(claude -p x)'", "echo '`claude -p x`'", 'grep "claude -p" docs',
    'git commit -m "fix: claude -p"', "glm -p <<'END'\n$(claude -p x)\nEND"]) run(cmd);
});

test('inline null sinks are not code writes', t => {
  const run = commands(t);
  run(`python3 -c "import sys; sys.stdout=open('/dev/null','w')"`);
  run(`node -e "fs.writeFileSync('/dev/null', x)"`);
});

test('stdin is data for named scripts, source for a bare interpreter', t => {
  const run = commands(t);
  for (const exe of ['python3 tool.py', 'node tool.js']) {
    run(`${exe} <<'E'\nopen('src/a.js','w')\nE`);
    run(`echo "fs.writeFileSync('a',x)" | ${exe}`);
  }
  run(`python3 - <<'E'\nopen('src/a.js','w')\nE`, 'r2-inline');
});

test('language-specific comments, floor division and JS regex literals', t => {
  const run = commands(t);
  run(`python3 -c "n=5//2; open('src/a.js','w')"`, 'r2-inline');
  run(`node -e "s=s.replace(/'/g,'x'); fs.writeFileSync('src/a.js',s)"`, 'r2-inline');
  run(`node -e "/* fs.writeFile('x') */ // fs.writeFile('y')"`);
  run(`node -e "let r=/fs.writeFile('a')/g"`);
  run(`ruby -e "# File.open('x','w')"`);
});

test('unverified interpreter arguments and stdin leave one warning', t => {
  const run = commands(t);
  for (const header of ['python3 - 2>&1', 'python3 2>&1']) {
    run(`${header} <<'PY'\nopen('src/a.js','w')\nPY`, 'r2-inline');
  }
  run(`python3 -X utf8 - <<'PY'\nopen('src/a.js','w')\nPY`, 'warn');
  run(`python3 -W ignore -c "open('src/a.js','w')"`, 'warn');
  run(`ruby -r json -e "File.write('lib/a.rb', x)"`, 'warn');
  run('python3 tool.py -c x');
  run(`printf '%s' "open('src/a','w')" | python -`, 'warn');
  run(`php -r "file_put_contents('app.js','x');"`, 'warn');
  run(`python -c "open('runtime/a','w')"; php -r "file_put_contents('x','y')"`, 'warn');
});

test('one missed write among allowed calls still warns once', t => {
  const run = commands(t);
  for (const call of ["open('src/a','w')", "p.open('r+')", "p.write_text('x')", "p.write_bytes(x)",
    'writeFile(a,x)', 'appendFileSync(a,x)', 'createWriteStream(a)', 'copyFile(a,b)', 'File.write(a,x)',
    'file_put_contents(a,x)', 'shutil.copy(a,b)', 'shutil.move(a,b)', 'os.rename(a,b)', 'os.replace(a,b)']) {
    run(`node -e "fs.rename('a','runtime/a')"; wrapper python -c "${call}"`, 'warn');
  }
  run(`python3 -c "open('a','w')" && echo ok &`, 'warn');
  run(`echo "$(python3 -c \"open('a','w')\")"`, 'warn');
});

test('unmodelled shell scope never decides an inline destination', t => {
  const run = commands(t);
  for (const cmd of [`(cd /tmp && python3 -c "open('a.txt','w')")`, `x=$(cd runtime && python3 -c "open('a.json','w')")`,
    `(cd /tmp); python3 -c "open('src/a.js','w')"`, `cd /tmp && python3 -m http.server 8000 & python3 -c "open('src/a.js','w')"`,
    `{ python3 -c "open('a','w')"; }`, "x=`python3 -c \"open('src/a','w')\"`", `cd $D; python3 -c "open('/src/a','w')"`,
    `out="$(python3 - <<'PY'\nopen('src/a.js','w').write('x')\nPY\n)"`, `bash -c "python3 - <<'PY'\nopen('src/a.js','w')\nPY\n"`]) run(cmd, 'warn');
});

test('missed headless positions leave one warning', t => {
  const run = commands(t);
  for (const cmd of ['x="$(claude -p "hi there")"', 'echo "$(claude -p "$PROMPT")"', `x="$(claude -p 'a (b)')"`,
    `# don't wait\nclaude -p 'x'`, 'wrapper claude --model opus --print x']) run(cmd, 'warn-claude');
});

test('regex quotes and indirect Path opens cannot hide writes', t => {
  const run = commands(t);
  for (const expr of ["a.filter(l => /'/.test(l))", "a && /'/.test(l)", "a || /'/.test(l)", "a ? /'/.test(l) : b"]) {
    run(`node -e "const r=${expr}; fs.writeFileSync('src/a.js', r.join())"`, 'warn');
  }
  for (const code of ["root=Path('.'); p=root/'src'/'a.py'; p.open('w')", "p=pathlib.Path('src/a.py'); p.open('w')",
    "Path('src').joinpath('a.py').open('w')", "open('runtime/a','w'); p.open('a')"]) run(`python3 -c "${code}"`, 'warn');
});

test('quoted examples and fully checked notes stay quiet', t => {
  const run = commands(t);
  const text = `python3 -c "open('src/a','w')"; claude -p example`;
  for (const prefix of ['grep', 'rg', 'git log --grep', 'git commit -m', 'gpt -p', 'glm -p']) run(`${prefix} "${text.replaceAll('"', '\\"')}"`);
  run(`git commit -m "$(cat <<'E'\n${text}\nE\n)"`);
  for (const exe of ['glm', 'gpt']) run(`${exe} -p <<'E'\n${text}\nE`);
  run(`cat > /tmp/notes.py <<'E'\nopen('runtime/a','w')\nE\npython3 -I /tmp/notes.py; grep ok runtime/a`);
  run(`echo "$(date)"; python3 -c "open('runtime/a','w')"`);
  run(`python3 -c "p='runtime/a';open(p,'w');open('runtime/b','a')"`);
  run(`python3 -c "p='runtime/a';open(p,'w');p='runtime/b';open(p,'a')"`);
  run(`python3 -c "p='src/a';open(p,'r');Image.open('assets/a.png');gzip.open('data.gz')"`);
});

test('commit and brief substitutions are not quoted examples', t => {
  const run = commands(t);
  run('git commit -m "$(claude -p "write a commit message")"', 'warn-claude');
  run('gpt -p "$(claude -p "summarise this")"', 'warn-claude');
  run(`git commit -m "$(python3 - <<'PY'\nopen('src/a.js','w')\nPY\n)"`, 'warn');
  run(`git commit -m "$(cat <<'E'\nclaude -p x\npython3 -c "open('src/a.js','w')"\nE\n)"`);
  run(`git commit -m "$(cat <<E\n$(claude -p x)\nE\n)"`, 'warn-claude');
  run(`glm -p <<E\n$(claude -p x)\nE`, 'warn-claude');
  run(`git commit -m "claude -p" $(date)`, 'warn-claude');
});

test('apostrophes cannot hide commands between harmless companions', t => {
  const run = commands(t);
  run(`# don't wait\nclaude -p 'x'\necho done`, 'warn-claude');
  run(`# don't wait\npython3 -c "open('src/a.js','w')"\ncat out.txt`, 'warn');
  run(String.raw`echo it\'s done; claude -p 'x'`, 'warn-claude');
});

test('nested shell quoting preserves write modes', t => {
  const run = commands(t);
  run(String.raw`python3 -c 'open('\''src/a.js'\'','\''w'\'').write("x")'`, 'warn');
  run(String.raw`bash -c "python3 -c \"open(\\\"src/a.js\\\",\\\"w\\\")\""`, 'warn');
});

test('a JS regex quote can frame a real write as a string', t => {
  const run = commands(t);
  run(`node - <<'JS'\nconsole.log("fs.writeFileSync('src/a.js', data)")\nJS`);
  for (const end of [String.raw`r.join("\n"), 'utf8');`, `r.join()); const s = 'ok'`]) {
    run(`node - <<'JS'\nconst r = a.filter(l => /'/.test(l));\nfs.writeFileSync("src/a.js", ${end}\nJS`, 'warn');
  }
});

test('conditional cd cannot verify an allowed destination', t => {
  const run = commands(t);
  for (const prefix of ['if [ -d /tmp/work ]; then\ncd /tmp/work\nfi', '[ -d /tmp/work ] && cd /tmp/work',
    'while check; do\ncd /tmp/work\ndone', 'for x in a; do\ncd /tmp/work\ndone', 'case x in x) cd /tmp/work;; esac']) {
    run(`${prefix}\npython3 -c "open('src/a.js','w')"`, 'warn');
  }
  run(`[ -d /tmp/work ] && cd /tmp/work; python3 -c "open('src/a.js','w')"`, 'warn');
  run(`cd /tmp && echo ok; python3 -c "open('a.txt','w')"`, 'warn');
  run(`cd /tmp && python3 -c "open('a.txt','w')"`);
  run(`true && echo ok; cd /tmp; python3 -c "open('a.txt','w')"`);
  run(`X=y; echo ok; cd /tmp; python3 -c "open('a.txt','w')"`);
});

test('open modes end at the matching parenthesis', t => {
  const run = commands(t);
  run(`python3 -c "print(open('notes.txt').read().replace('b','a'))"`);
  run(`python3 - <<'PY'\nd = open('a.json').read()\nkey = 'x'\nPY`);
  run(`bash -c "python3 -c \\"open(path('src/a.js'),'w')\\""`, 'warn');
});

test('search and commit companions keep examples inert unless piped to a shell', t => {
  const run = commands(t);
  run('grep -rn "claude -p" docs | head -20');
  run('git add -A && git commit -m "docs: explain claude -p"');
  run('cd sub && git log --grep "claude -p"');
  run('echo "claude -p x" | sh', 'warn-claude');
});

test('megabyte inline input is bounded', { timeout: 3000 }, t => {
  const { bash } = fixture(t);
  assert.equal(bash(`python <<PY\n#${'x'.repeat(1024 * 1024)}\nopen('src/a','w')\nPY`)?.kind, 'deny');
});

test('Claude only checks count denied launchers and flag starts, not Claude work', t => {
  const { put, router, tx, cwd, bash, env, report } = fixture(t);
  env.CC_WORKER_MODE = 'claude';
  put(tx, '');
  const launch = provider => `2026-01-01T00:00:00Z provider=${provider} headless parent=s1 cwd=${cwd}`;
  put(router, launch('claude'));
  assert.equal(bash('gpt -p x').kind, 'deny');
  assert.match(report(), /Guard refused: .*l0-claude-only/);
  assert.doesNotMatch(report(), /headless Claude used/);
  put(router, launch('gpt'));
  assert.match(report(), /LOOK: GPT or GLM started/);
});

test('status and check agree on L0, closed gate, active and foreign host', t => {
  const { home, cwd, put, env, report } = fixture(t);
  delete env.CC_WORKER_MODE;
  const line = () => render({ cwd }, { env, home, color: true });
  assert.match(line(), /\x1b\[33mL0 \(NO GUARD\)\x1b\[0m/);
  assert.match(report(), /OFF.*level 0.*\/bajzi:level 1[\s\S]*NOT ENFORCED: level 0$/);
  env.CC_WORKER_MODE = 'claude';
  assert.match(line(), /^L0(?: ·|$)/);
  assert.match(report(), /Claude only is enforced/);
  assert.doesNotMatch(report(), /NOT ENFORCED|OFF:/);
  delete env.CC_WORKER_MODE;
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

test('only assistant calls and user results count, once per id even after refusal', t => {
  const { put, log, router, tx, report } = fixture(t);
  put(log, ''); put(router, '');
  const pair = records(['e', 'Edit', { file_path: 'x.js' }]);
  const [call, result] = pair.split('\n');
  const repeat = JSON.stringify({ type: 'data-flow-records', message: JSON.parse(call).message });
  put(tx, pair + repeat + '\n' + call);
  assert.match(report(), /edits: 1[\s\S]*\nLOOK: 1 direct code edit$/);
  put(tx, pair.replace('false', 'true') + repeat + '\n' + pair);
  assert.match(report(), /edits: 0[\s\S]*\nOK$/);
  put(tx, repeat + '\n' + result);
  assert.match(report(), /edits: 0[\s\S]*\nOK$/);
  put(tx, call + '\n' + result.replace('user', 'data-flow-records'));
  assert.match(report(), /edits: unknown[\s\S]*\nLOOK: some evidence is missing \(.*\)$/);
});

test('LOOK lists all applicable reasons', t => {
  const { put, log, router, tx, cwd, report } = fixture(t);
  put(tx, records(['1', 'Edit', { file_path: 'x.js' }], ['2', 'Write', { file_path: 'y.js' }]));
  put(log, 'sid=s1 cause=error');
  put(router, `${stamp} provider=claude headless parent=s1 cwd=${cwd}\n${stamp} provider=gpt headless cwd=${cwd}`);
  assert.match(report(), /\nLOOK: 2 direct code edits; headless Claude used; 1 guard error; some evidence is missing \(GPT launches\)$/);
});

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
  for (const re of [/\/clear/, /GPT: 1.*1 non-zero/, /GLM: 1.*0 non-zero/, /Explore.*haiku/, /edits: 0/, /r2-edit: 1/, /r2-inline: 1/, /LOOK: 1 script command could not be verified$/]) assert.match(text, re);
  assert.doesNotMatch(text, /SECRET|general-purpose/);
  put(sub, records(['6', 'NotebookEdit', { notebook_path: 'a.ipynb' }]));
  assert.match(report(), /edits: 1[\s\S]*LOOK: .+$/);
  put(sub, records(['7', 'Edit', { file_path: 'notes.md' }]));
  put(tx, records(['8', 'Task', { subagent_type: 'bajzi:implementer', model: 'sonnet' }]));
  assert.match(report(), /implementer.*sonnet[\s\S]*LOOK: Claude helpers wrote code \(bajzi:implementer\); 1 script command could not be verified$/);
});

test('check uses served model when known and never echoes arbitrary log fields', t => {
  const { put, log, tx, router, home, report } = fixture(t);
  const rows = records(['agent', 'Agent', { subagent_type: 'Plan' }]).trim().split('\n').map(l => JSON.parse(l));
  rows[1].toolUseResult = { agentId: 'aa' };
  put(tx, rows.map(r => JSON.stringify(r)).join('\n'));
  put(router, '');
  put(log, `${stamp} cause=warn rule=PRIVATE sid=s1`);
  assert.match(report(), /edits: unknown[\s\S]*LOOK: .+$/);
  put(path.join(home, 's1/subagents/agent-aa.jsonl'), JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-5' } }));
  assert.match(report(), /Plan.*haiku/);
  assert.doesNotMatch(report(), /PRIVATE/);
});

test('missing, partial and legacy evidence cannot pass as complete', t => {
  const { put, log, router, tx, cwd, report } = fixture(t);
  fs.unlinkSync(log);
  assert.match(report(), /GPT: unknown[\s\S]*GLM: unknown[\s\S]*edits: unknown[\s\S]*unknown[\s\S]*LOOK: .+$/);
  assert.equal(fs.existsSync(log), false);
  put(log, ''); put(tx, records(['1', 'Edit', { file_path: 'a.md' }]));
  const row = `${stamp} entry=glm provider=glm headless cwd=${cwd}`;
  put(router, [row.replace('2025', '2020'), row + '-other'].join('\n'));
  assert.match(report(), /OK$/);
  put(router, row);
  assert.match(report(), /GLM: unknown .*without a session id[\s\S]*LOOK: .+$/);
  assert.match(report({ budgetMs: 0 }), /partial[\s\S]*LOOK: .+$/);
});


test('workflow helpers count once per transcript and contribute edits', t => {
  const { put, router, tx, home, report } = fixture(t);
  put(router, ''); put(tx, records(['1', 'Workflow', {}]));
  assert.match(report(), /helpers: unknown; direct code edits: unknown[\s\S]*LOOK: .+$/);
  const dir = path.join(home, 's1/subagents/workflows/wf_x');
  put(path.join(dir, 'agent-one.jsonl'), records(['2', 'Edit', { file_path: 'a.js' }]));
  put(path.join(dir, 'agent-two.jsonl'), records(['3', 'Write', { file_path: 'b.js' }, true]));
  assert.match(report(), /helpers: Workflow \(unknown\): 2; direct code edits: 1[\s\S]*LOOK: .+$/);
});

test('Workflow helpers without edits still need a verdict', t => {
  const { put, router, tx, home, report } = fixture(t);
  put(router, ''); put(tx, records(['1', 'Workflow', {}]));
  put(path.join(home, 's1/subagents/workflows/wf_x/agent-one.jsonl'), records(['2', 'Read', {}]));
  assert.match(report(), /edits: 0[\s\S]*\nLOOK: Workflow helpers[^\n]*$/);
});

test('only unverified script warnings change the verdict', t => {
  const { put, log, router, tx, report } = fixture(t);
  put(router, ''); put(tx, records(['1', 'Read', {}]));
  put(log, 'sid=s1 cause=warn rule=r3-bulk\nsid=s2 cause=warn rule=r2-inline');
  assert.match(report(), /\nOK$/);
  fs.appendFileSync(log, '\nsid=s1 cause=warn rule=r2-inline\nsid=s1 cause=warn rule=r2-claude-p');
  assert.match(report(), /\nLOOK: 2 script commands could not be verified$/);
});

test('provider-specific unknown counts use only unattributed starts', t => {
  const { put, router, tx, cwd, report } = fixture(t);
  put(tx, records(['1', 'Edit', { file_path: 'a.md' }]));
  const row = `${stamp} entry=gpt provider=gpt headless cwd=${cwd}`;
  put(router, [row, row, row + ' exit=1 dur_ms=2'].join('\n'));
  assert.match(report(), /GPT: unknown \(2 launches in this project and time window without a session id\)\nGLM: 0 started[\s\S]*LOOK: .+$/);
});

test('headless Claude router work gives LOOK', t => {
  const { put, router, tx, cwd, report } = fixture(t);
  put(tx, records(['1', 'Edit', { file_path: 'a.md' }]));
  const row = `${stamp} entry=worker provider=claude headless parent=s1 cwd=${cwd}`;
  put(router, row.replace('headless', 'interactive'));
  assert.match(report(), /OK$/);
  put(router, row);
  assert.match(report(), /headless Claude: 1 started[\s\S]*LOOK: .+$/i);
});
