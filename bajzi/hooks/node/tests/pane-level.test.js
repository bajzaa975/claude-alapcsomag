'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { NODE_DIR, tmpDir, runScript } = require('./helpers');
const { enforcement, dropLapsed } = require('../lib/saver-level');
const { check } = require('../saver-guard');

function fixture() {
  const home = tmpDir('live-');
  const cwd = path.join(home, 'project');
  const file = path.join(home, 'limits.json');
  const env = { HOME: home, BAJZI_STATUS_DIR: home, CLAUDE_CODE_SESSION_ATTENDED: '1',
    CLAUDE_CODE_ENTRYPOINT: 'cli', ORCH_CTX_LIMITS_FILE: file, BAJZI_SESSION_LEVEL: 'glm', NO_COLOR: '1' };
  fs.mkdirSync(path.join(cwd, 'runtime'), { recursive: true });
  const run = (script, session_id, extra = {}) => {
    const r = runScript(path.join(NODE_DIR, script), JSON.stringify({ cwd, session_id, ...extra }), env, { cwd });
    assert.equal(r.code, 0, script);
    assert.equal(r.stderr, '', script);
    return r.stdout;
  };
  const record = sid => JSON.parse(fs.readFileSync(path.join(home, sid + '.line.json'), 'utf8')).bajzi_level;
  return { home, cwd, env, file, run, record };
}

test('live level reaches enforcement, guard, rendered line and session record before and after a new id', () => {
  const { home, cwd, env, file, run, record } = fixture();
  fs.writeFileSync(file, '{"level":"glm"}');
  assert.equal(enforcement({ home, cwd, env }).gate, false);
  fs.writeFileSync(path.join(cwd, 'runtime', 'bajzi-mode'), 'day-run');
  for (const [sid, level] of [['a', 2], ['a', 0], ['b', 0]]) {
    if (!level) fs.writeFileSync(file, '{"level":"claude"}');
    const state = enforcement({ home, cwd, env, sessionId: sid });
    assert.equal(state.src, 'pane');
    assert.equal(state.level, level);
    const decision = check({ cwd, session_id: sid, tool_name: 'Edit', tool_input: { file_path: 'x.js' } },
      { home, env, tmpdir: path.join(home, 'tmp'), posixTmp: '' });
    assert.equal(decision?.kind, level ? 'deny' : undefined);
    assert.match(run('statusline.js', sid), new RegExp(`L${level}\\b`));
    assert.equal(record(sid), `L${level}`);
  }
  env.ANTHROPIC_BASE_URL = 'https://example.org';
  assert.equal(enforcement({ home, cwd, env }).level, 3);
});

test('missing or unusable pane input is silent and leaves inherited resolution intact', () => {
  const { home, cwd, env, file, run, record } = fixture();
  for (const body of [null, '{}', '{"level":"claude",', '{"level":"other"}', '{"level":0}', '{"level":{}}',
    '{"level":"claude"}'.padEnd(4097), 'directory', 'relative']) {
    env.ORCH_CTX_LIMITS_FILE = body === 'directory' ? home : body === 'relative' ? 'limits.json' : file;
    if (body === 'relative') fs.writeFileSync(path.join(cwd, 'limits.json'), '{"level":"claude"}');
    else if (body) fs.writeFileSync(file, body);
    assert.match(run('statusline.js', 'a'), /L2/);
    assert.equal(record('a'), 'L2');
    assert.match(run('level.js', 'a', { prompt: '/bajzi:level' }), /L2 .*from inherited/);
    assert.match(run('level.js', 'a', { prompt: '/bajzi:level check' }), /L2 from inherited/);
    run('pre-tool.js', 'a', { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: 'x.js' } });
  }
});

test('cleanup re-checks a concurrently replaced record immediately before removal', t => {
  const { home, env, file } = fixture();
  const override = path.join(home, 'a.level');
  fs.writeFileSync(file, '{"level":"tight"}');
  fs.writeFileSync(override, 'claude\npane=glm\n');
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (p, ...args) => {
    const result = read(p, ...args);
    if (p === override) fs.writeFileSync(p, 'quality\npane=tight\n');
    return result;
  });
  dropLapsed({ env, home, sessionId: 'a' });
  assert.equal(read(override, 'utf8'), 'quality\npane=tight\n');
});
