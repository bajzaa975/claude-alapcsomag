'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { hooks } = require('../../hooks.json');
const root = path.resolve(__dirname, '../../..');

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'routing-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: cwd, USERPROFILE: cwd, BAJZI_STATUS_DIR: cwd, CLAUDE_PLUGIN_ROOT: root,
    CLAUDE_CODE_SESSION_ATTENDED: '1', ORCH_CTX_LIMITS_FILE: path.join(cwd, 'limits'), BAJZI_SAVER_LAUNCHER: 'node' };
  const mode = path.join(cwd, 'runtime', 'bajzi-mode');
  fs.mkdirSync(path.dirname(mode));
  fs.writeFileSync(mode, 'day-run');
  const pane = (level, soft = 10) => fs.writeFileSync(env.ORCH_CTX_LIMITS_FILE, JSON.stringify({ level, soft, hard: soft * 2 }));
  pane('glm');
  function run(event, name, data) {
    const hook = hooks[event].flatMap(group => group.hooks).find(h => h.command.includes('/' + name));
    const input = JSON.stringify({ session_id: 's', cwd, hook_event_name: event, ...data });
    const r = spawnSync('bash', ['-c', hook.command], { env, input, encoding: 'utf8', timeout: hook.timeout * 1000 });
    assert.equal(r.status, 0, String(r.error || r.stderr));
    assert.equal(r.stderr, '');
    return r.stdout && JSON.parse(r.stdout);
  }
  const start = (source = 'startup', session_id = 's') => run('SessionStart', 'day-run-mode.sh', { source, session_id }).hookSpecificOutput?.additionalContext;
  const prompt = (prompt = 'continue', session_id = 's') => run('UserPromptSubmit', 'level.js', { prompt, session_id });
  const text = () => prompt().hookSpecificOutput.additionalContext;
  return { start, prompt, text, pane, mode, env, cwd };
}

test('B1 pane drops to L0 once', t => {
  const f = fixture(t);
  assert.match(f.start(), /L2 but/);
  f.pane('claude');
  const text = f.text();
  assert.match(text, /^The saver level changed: now L0 \(claude\), from pane\.[\s\S]*LEVEL 0: Claude models only/);
  assert.equal(text.slice(text.indexOf('\n') + 1), f.start());
  assert.equal(f.prompt(), '');
});

test('B2 L2 reuses exact startup context', t => {
  const f = fixture(t);
  f.pane('claude'); f.start(); f.pane('glm');
  const text = f.text();
  assert.match(text, /^The saver level changed: now L2 \(glm\), from pane\./);
  assert.equal(f.prompt(), '');
  assert.equal(text.slice(text.indexOf('\n') + 1), f.start());
});

test('B3 session override waits one prompt', t => {
  const f = fixture(t);
  f.start();
  assert.equal(f.prompt('/bajzi:level 0').hookSpecificOutput, undefined);
  assert.match(f.text(), /L0 .*from session[\s\S]*LEVEL 0: Claude models only/);
  assert.equal(f.prompt(), '');
});

test('B4 unchanged, limits only, and fresh starts stay silent', t => {
  const f = fixture(t);
  f.start(); assert.equal(f.prompt(), '');
  f.pane('glm', 15); assert.equal(f.prompt(), '');
  for (const source of ['clear', 'compact', 'resume']) {
    f.start(source, source); assert.equal(f.prompt('continue', source), '');
  }
});

test('B5 skip ineligible prompts and fail open', t => {
  const f = fixture(t);
  delete f.env.CLAUDE_CODE_SESSION_ATTENDED; assert.equal(f.prompt(), '');
  f.env.CLAUDE_CODE_SESSION_ATTENDED = '0'; assert.equal(f.prompt(), '');
  f.env.CLAUDE_CODE_SESSION_ATTENDED = '1'; assert.equal(f.prompt('continue', '../bad'), '');
  f.env.ANTHROPIC_BASE_URL = 'https://example.org'; assert.equal(f.prompt(), '');
  delete f.env.ANTHROPIC_BASE_URL;
  f.env.BAJZI_STATUS_DIR = f.mode; f.start(); assert.equal(f.prompt(), '');
  f.env.BAJZI_STATUS_DIR = f.cwd;
  fs.writeFileSync(f.env.ORCH_CTX_LIMITS_FILE, '{'); f.start(); assert.equal(f.prompt(), '');
  f.pane('glm');
  fs.cpSync(path.join(root, 'hooks/node'), path.join(f.cwd, 'hooks/node'), { recursive: true });
  f.env.CLAUDE_PLUGIN_ROOT = f.cwd;
  assert.match(f.text(), /^The saver level changed: now L2 .*conversation\.$/);
  assert.equal(f.prompt(), '');
});

test('read-only status folder suppresses both refresh and render on consecutive prompts', {
  skip: process.platform === 'win32' ? 'chmod cannot make a directory read-only on Windows' : process.getuid?.() === 0
}, t => {
  const f = fixture(t);
  const dir = f.env.BAJZI_STATUS_DIR = path.join(f.cwd, 'status');
  fs.mkdirSync(dir);
  f.start();
  assert.equal(fs.readFileSync(path.join(dir, 's.told'), 'utf8'), 'glm yes\n');
  f.pane('claude');
  const calls = path.join(f.cwd, 'renders');
  fs.writeFileSync(calls, '');
  fs.writeFileSync(path.join(f.cwd, 'bash'), `#!/bin/sh
if [ "$2" = --render-only ]; then printf x >> "$HOME/renders"; fi
exec /bin/bash "$@"
`, { mode: 0o755 });
  f.env.PATH = f.cwd + path.delimiter + f.env.PATH;
  fs.chmodSync(dir, 0o555);
  try {
    assert.equal(f.prompt(), '');
    assert.equal(f.prompt(), '');
    assert.equal(fs.readFileSync(calls, 'utf8').length, 0);
  } finally { fs.chmodSync(dir, 0o755); }
});

test('B6 gate closes once and silent starts also record state', t => {
  const f = fixture(t);
  f.start(); fs.writeFileSync(f.mode, 'normal');
  assert.match(f.text(), /^The saver level changed: now L2 .*No saver routing applies now\.$/);
  assert.equal(f.prompt(), '');
  f.start('resume', 'silent'); assert.equal(f.prompt('continue', 'silent'), '');
  f.pane('claude'); assert.equal(f.prompt('continue', 'new'), '');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'new.told'), 'utf8'), 'claude no\n');
});

test('L0 Claude only: env pin without day-run', t => {
  const f = fixture(t);
  f.env.CC_WORKER_MODE = 'claude';
  fs.rmSync(path.join(f.cwd, 'runtime/bajzi-mode'), { force: true });
  assert.ok(f.start().includes('LEVEL 0: Claude models only. Never start gpt or glm; the saver guard refuses them. Launcher lines in a handoff or plan from another level are void.'));
});
