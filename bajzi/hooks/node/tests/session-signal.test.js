'use strict';
// session-signal.js: the hook that writes <id>.event.json / <id>.artifacts.jsonl (the status record
// contract, spec §6.5) on SessionStart, UserPromptSubmit, Notification, Stop, StopFailure, SessionEnd,
// and (from post-tool.js) PostToolUse. Fail-open: exit 0, no stdout, no stderr, never a throw.
const test = require('node:test'); const assert = require('node:assert/strict')
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path')
const { NODE_DIR, runScript } = require('./helpers')
const sig = require('../session-signal.js')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sig-'))
const SCRIPT = path.join(NODE_DIR, 'session-signal.js')

const run = (input, env = {}) => { const d = tmp(); sig.handle(input, env, 1759340000000, d); return d }
const ev = d => JSON.parse(fs.readFileSync(path.join(d, 's1.event.json')))

test('permission prompt -> needs_you with the message', () => {
  const d = run({ session_id: 's1', hook_event_name: 'Notification', notification_type: 'permission_prompt',
                  message: 'Claude needs your permission to use Bash', cwd: 'D:/x ñ' }, { ORCH_PANE_ID: 'p-3' })
  const e = ev(d)
  assert.equal(e.state, 'needs_you'); assert.equal(e.pane_id, 'p-3'); assert.equal(e.cwd, 'D:/x ñ')
})
test('idle_prompt after Stop keeps done', () => {
  const d = tmp()
  sig.handle({ session_id: 's1', hook_event_name: 'Stop' }, {}, 1, d)
  sig.handle({ session_id: 's1', hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'waiting' }, {}, 2, d)
  assert.equal(ev(d).state, 'done')
})
test('idle_prompt mid-task -> needs_you', () => {
  const d = tmp()
  sig.handle({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'go' }, {}, 1, d)
  sig.handle({ session_id: 's1', hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'waiting' }, {}, 2, d)
  assert.equal(ev(d).state, 'needs_you')
})
test('Artifact PostToolUse appends url and title', () => {
  const d = run({ session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Artifact',
                  tool_input: { title: 'M1 to-dos' }, tool_response: { text: 'Published https://claude.ai/code/artifact/abc' } })
  const line = JSON.parse(fs.readFileSync(path.join(d, 's1.artifacts.jsonl'), 'utf8').trim())
  assert.equal(line.url, 'https://claude.ai/code/artifact/abc'); assert.equal(line.title, 'M1 to-dos')
})
test('answering a permission prompt resumes working', () => {
  const d = tmp()
  sig.handle({ session_id: 's1', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Bash?' }, {}, 1, d)
  sig.handle({ session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {}, tool_response: {} }, {}, 2, d)
  assert.equal(ev(d).state, 'working')
})
test('PostToolUse on a non-Artifact tool while working writes nothing', () => {
  const d = tmp()
  sig.handle({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'go' }, {}, 1, d)
  const before = fs.readFileSync(path.join(d, 's1.event.json'), 'utf8')
  sig.handle({ session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {}, tool_response: {} }, {}, 2, d)
  assert.equal(fs.readFileSync(path.join(d, 's1.event.json'), 'utf8'), before)
})
test('unsafe session id writes nothing; malformed input never throws', () => {
  const d = run({ session_id: '../evil', hook_event_name: 'Stop' }); assert.deepEqual(fs.readdirSync(d), [])
  assert.doesNotThrow(() => sig.handle(null, {}, 1, tmp()))
})
test('SessionStart prunes files older than 7 days', () => {
  const d = tmp(); const f = path.join(d, 'old.event.json'); fs.writeFileSync(f, '{}')
  const t = (1759340000000 - 8 * 86400e3) / 1000; fs.utimesSync(f, t, t)
  sig.handle({ session_id: 's1', hook_event_name: 'SessionStart' }, {}, 1759340000000, d)
  assert.deepEqual(fs.readdirSync(d).sort(), ['s1.event.json'])
})

// --- beyond the plan's list: every table row, the record shape, the rules' edges ---

test('every row of the contract table: event, state and message (cuts at 120 / 500 characters)', () => {
  const long = 'x'.repeat(700)
  for (const [input, state, message] of [
    [{ hook_event_name: 'SessionStart', source: 'startup' }, 'appears', 'started'],
    [{ hook_event_name: 'UserPromptSubmit', prompt: 'p'.repeat(200) }, 'working', 'p'.repeat(120)],
    [{ hook_event_name: 'UserPromptSubmit', prompt: '\u{1F600}'.repeat(200) }, 'working', '\u{1F600}'.repeat(120)],
    [{ hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: long }, 'needs_you', 'x'.repeat(500)],
    [{ hook_event_name: 'Notification', notification_type: 'agent_needs_input', message: 'm' }, 'needs_you', 'm'],
    [{ hook_event_name: 'Stop' }, 'done', ''],
    [{ hook_event_name: 'StopFailure', error: 'rate_limit', error_details: '429', last_assistant_message: 'API Error: Rate limit reached' }, 'problem', 'API Error: Rate limit reached'],
    [{ hook_event_name: 'StopFailure', error: 'rate_limit', error_details: long }, 'problem', 'x'.repeat(500)],
    [{ hook_event_name: 'StopFailure', error: 'overloaded' }, 'problem', 'overloaded'],
    [{ hook_event_name: 'SessionEnd', reason: 'logout' }, 'closed', 'logout'],
  ]) {
    const e = ev(run({ session_id: 's1', ...input }))
    assert.deepEqual([e.event, e.state, e.message], [input.hook_event_name, state, message], JSON.stringify(input).slice(0, 80))
  }
})

test('a record carries exactly the contract fields: v, ppid, entrypoint, pane_id when set, ts in seconds', () => {
  const d = tmp()
  sig.handle({ session_id: 's1', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Bash?',
    cwd: 'D:/x', transcript_path: 'D:/t.jsonl', title: 'ignored' }, { ORCH_PANE_ID: 'p-3', CLAUDE_CODE_ENTRYPOINT: 'cli' }, 1759340000999, d)
  assert.deepEqual(ev(d), { v: 1, session_id: 's1', event: 'Notification', state: 'needs_you', message: 'Bash?',
    notification_type: 'permission_prompt', cwd: 'D:/x', transcript_path: 'D:/t.jsonl', ppid: process.ppid, ident: require('../lib/proc').ident(),
    pane_id: 'p-3', entrypoint: 'cli', ts: 1759340000 })
  sig.handle({ session_id: 's1', hook_event_name: 'Stop' }, {}, 1759340001000, d)
  assert.deepEqual(ev(d), { v: 1, session_id: 's1', event: 'Stop', state: 'done', message: '', cwd: '', transcript_path: '',
    ppid: process.ppid, ident: require('../lib/proc').ident(), entrypoint: '', ts: 1759340001 })
})

test('other notification types and unknown events write nothing; idle_prompt after SessionStart keeps appears', () => {
  for (const input of [{ hook_event_name: 'Notification', notification_type: 'auth_success', message: 'x' },
    { hook_event_name: 'Notification', message: 'no type' }, { hook_event_name: 'PreToolUse', tool_name: 'Bash' },
    { hook_event_name: 'PostToolUse', tool_name: 'Bash' }]) {
    assert.deepEqual(fs.readdirSync(run({ session_id: 's1', ...input })), [], JSON.stringify(input))
  }
  const d = tmp()
  sig.handle({ session_id: 's1', hook_event_name: 'SessionStart' }, {}, 1, d)
  sig.handle({ session_id: 's1', hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'waiting' }, {}, 2, d)
  assert.equal(ev(d).state, 'appears')
  sig.handle({ session_id: 's1', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Bash?' }, {}, 3, d)
  assert.equal(ev(d).state, 'needs_you')                     // the idle rule is for idle_prompt only
})

test('resume rule: the rewrite is a whole working record (event PostToolUse, message resumed); Artifact resumes too', () => {
  const d = tmp()
  sig.handle({ session_id: 's1', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Bash?' }, {}, 1000, d)
  sig.handle({ session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Artifact', tool_input: {}, tool_response: 'none', cwd: 'D:/y' }, {}, 2000, d)
  const e = ev(d)
  assert.deepEqual([e.event, e.state, e.message, e.cwd, e.ts, 'notification_type' in e], ['PostToolUse', 'working', 'resumed', 'D:/y', 2, false])
})

test('Artifact: no claude.ai URL appends nothing; title falls back to the file basename; trailing punctuation is not part of the url', () => {
  const art = (tool_input, tool_response) => run({ session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Artifact', tool_input, tool_response })
  assert.deepEqual(fs.readdirSync(art({ title: 't' }, { text: 'see https://example.com/a' })), [])
  const d = art({ file_path: path.join('D:', 'w', 'todo.html') }, 'Published at https://claude.ai/code/artifact/x-1.')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 's1.artifacts.jsonl'), 'utf8')),
    { v: 1, url: 'https://claude.ai/code/artifact/x-1', title: 'todo.html', ts: 1759340000 })
})

test('garbage input, env and dir never throw', () => {
  const file = path.join(tmp(), 'file'); fs.writeFileSync(file, 'x')
  for (const input of [undefined, 0, 'x', [], {}, { session_id: 1 }, { session_id: 's1' }, { session_id: 's1', hook_event_name: 42 },
    { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: { a: 1 } },
    { session_id: 's1', hook_event_name: 'Notification', notification_type: ['idle_prompt'], message: 7 },
    { session_id: 's1', hook_event_name: 'StopFailure', error: null, last_assistant_message: [] },
    { session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Artifact', tool_input: 'x', tool_response: null },
    { session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Artifact', tool_input: { title: 5, file_path: {} }, tool_response: 'https://claude.ai/a' },
    { session_id: 'a'.repeat(129), hook_event_name: 'Stop' }]) {
    assert.doesNotThrow(() => sig.handle(input, {}, 1, tmp()), JSON.stringify(input))
  }
  for (const dir of [undefined, null, 42, file, path.join(file, 'x')]) {
    for (const hook_event_name of ['SessionStart', 'Stop', 'PostToolUse']) {
      assert.doesNotThrow(() => sig.handle({ session_id: 's1', hook_event_name, tool_name: 'Artifact', tool_response: 'https://claude.ai/a' }, {}, 1, dir))
    }
  }
  assert.doesNotThrow(() => sig.handle({ session_id: 's1', hook_event_name: 'Stop' }, null, 1, tmp()))
  assert.doesNotThrow(() => sig.sample({ a: 1 }, null))
})

test('CLI: exit 0, empty stdout and stderr on any stdin, an unsafe id or an unwritable status dir', () => {
  const d = tmp(); const file = path.join(d, 'file'); fs.writeFileSync(file, 'x')
  for (const [stdin, dir] of [['', d], ['not json', d], ['[]', d], ['null', d], ['{"session_id":', d],
    [JSON.stringify({ session_id: '../evil', hook_event_name: 'Stop' }), d],
    [JSON.stringify({ session_id: 's1', hook_event_name: 'Stop' }), file],
    [JSON.stringify({ session_id: 's1', hook_event_name: 'SessionStart' }), path.join(file, 'sub')],
    [JSON.stringify({ session_id: 's2', hook_event_name: 'Stop' }), d]]) {
    const r = runScript(SCRIPT, stdin, { BAJZI_STATUS_DIR: dir })
    assert.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''], `${stdin} -> ${dir}`)
  }
  assert.deepEqual(fs.readdirSync(d).sort(), ['file', 's2.event.json'])
  const def = runScript(SCRIPT, JSON.stringify({ session_id: 's3', hook_event_name: 'SessionStart' }), { BAJZI_STATUS_DIR: undefined, BAJZI_HOME: undefined })
  assert.equal(JSON.parse(fs.readFileSync(path.join(def.home, '.claude', 'bajzi', 'sessions', 's3.event.json'), 'utf8')).state, 'appears')
})

test('SessionStart with source compact clears the session\'s bridge first and writes the compact marker; other sources never do', () => {
  const { writeBridge, readBridgeInfo } = require('../lib/bridge')
  const T = 1759340000000
  const input = source => ({ session_id: 's1', hook_event_name: 'SessionStart', ...(source ? { source } : {}) })
  for (const source of ['compact', 'startup', 'resume', 'clear', undefined]) {
    const sd = tmp(); const bd = tmp()
    writeBridge('s1', 60, T - 600_000, bd, 200000); writeBridge('other', 60, T - 600_000, bd, 200000)
    sig.handle(input(source), {}, T, sd, bd)
    assert.equal(fs.existsSync(path.join(bd, 'bajzi-ctx-s1.compact')), source === 'compact', String(source))
    assert.equal(ev(sd).state, 'appears')                        // the SessionStart record is unchanged
    assert.deepEqual(fs.readdirSync(bd).sort(), source === 'compact' ? ['bajzi-ctx-other.json', 'bajzi-ctx-s1.compact']
      : ['bajzi-ctx-other.json', 'bajzi-ctx-s1.json'])
    if (source === 'compact') {
      writeBridge('s1', 60, T, bd, 200000)                       // a status-line render that began before the compact
      assert.equal(readBridgeInfo('s1', T + 1000, bd), null)
    }
  }
})

test('a failing bridge delete or marker write never breaks the hook: nothing throws, exit 0, the SessionStart record is still written', () => {
  const T = 1759340000000
  const input = { session_id: 's1', hook_event_name: 'SessionStart', source: 'compact' }
  const sd = tmp(); const root = tmp(); const file = path.join(root, 'file')
  fs.writeFileSync(file, 'x')
  for (const bd of [file, path.join(file, 'sub'), null, 42]) assert.doesNotThrow(() => sig.handle(input, {}, T, sd, bd))
  assert.equal(ev(sd).state, 'appears')
  assert.equal(fs.readFileSync(file, 'utf8'), 'x')
  // The CLI uses the tmp dir as the bridge dir and an unwritable status dir.
  const r = runScript(SCRIPT, JSON.stringify(input), { BAJZI_STATUS_DIR: path.join(file, 'status') })
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''])
  assert.match(fs.readFileSync(path.join(r.tmp, 'bajzi-ctx-s1.compact'), 'utf8'), /^\d{13}$/)
  // Partial install, lib/bridge.js missing: the delete cannot run, the record is still written, exit 0.
  const dir = tmp(); fs.mkdirSync(path.join(dir, 'lib'))
  for (const f of ['session-signal.js', 'lib/hook-io.js', 'lib/session-status.js', 'lib/proc.js']) fs.copyFileSync(path.join(NODE_DIR, f), path.join(dir, f))
  const sd2 = tmp()
  const p = runScript(path.join(dir, 'session-signal.js'), JSON.stringify({ ...input, session_id: 's2' }), { BAJZI_STATUS_DIR: sd2 })
  assert.deepEqual([p.code, p.stdout, p.stderr], [0, '', ''])
  assert.equal(JSON.parse(fs.readFileSync(path.join(sd2, 's2.event.json'), 'utf8')).state, 'appears')
})

test('CLI with lib/session-status.js missing (partial install) exits 0 silently and logs', () => {
  const dir = tmp(); fs.mkdirSync(path.join(dir, 'lib'))
  fs.copyFileSync(SCRIPT, path.join(dir, 'session-signal.js'))
  fs.copyFileSync(path.join(NODE_DIR, 'lib', 'hook-io.js'), path.join(dir, 'lib', 'hook-io.js'))
  const r = runScript(path.join(dir, 'session-signal.js'), JSON.stringify({ session_id: 's1', hook_event_name: 'Stop' }))
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''])
  assert.match(fs.readFileSync(path.join(r.home, '.claude', 'bajzi', 'hook-errors.log'), 'utf8'), / session-signal Cannot find module/)
})

test('hooks.json wires session-signal.js on the six events, timeout 5, Notification on the four types, never on PostToolUse', () => {
  const h = JSON.parse(fs.readFileSync(path.join(NODE_DIR, '..', 'hooks.json'), 'utf8')).hooks
  const CMD = 'node "${CLAUDE_PLUGIN_ROOT}/hooks/node/session-signal.js"'
  const wired = Object.entries(h).flatMap(([e, a]) => a.filter(m => m.hooks.some(k => k.command === CMD)).map(m => [e, m]))
  assert.deepEqual(wired.map(([e]) => e).sort(), ['Notification', 'SessionEnd', 'SessionStart', 'Stop', 'StopFailure', 'UserPromptSubmit'])
  // UserPromptSubmit also carries level.js (the owner-only /bajzi:level), after session-signal.js
  const LVL = { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/node/level.js"', timeout: 5 }
  for (const [e, m] of wired) assert.deepEqual(m.hooks, [{ type: 'command', command: CMD, timeout: 5 }, ...(e === 'UserPromptSubmit' ? [LVL] : [])], e)
  assert.equal(wired.find(([e]) => e === 'Notification')[1].matcher, 'permission_prompt|idle_prompt|elicitation_dialog|agent_needs_input')
  for (const [e, m] of wired) if (e !== 'Notification') assert.equal(m.matcher, undefined, e)
})

// --- resume rule owner match: agent_id (sub-agent) vs no agent_id (main thread); agent_type is never a marker ---

const note = (d, extra = {}, t = 1) => sig.handle({ session_id: 's1', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Bash?', ...extra }, {}, t, d)
const tool = (d, extra = {}, t = 2) => sig.handle({ session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {}, tool_response: {}, ...extra }, {}, t, d)

test('resume: a sub-agent tool call never resumes a main-thread prompt; a main-thread one does', () => {
  const d = tmp(); note(d)
  assert.equal('agent_id' in ev(d), false)
  tool(d, { agent_id: 'a1' })
  assert.deepEqual([ev(d).state, ev(d).message], ['needs_you', 'Bash?'])
  tool(d)
  assert.deepEqual([ev(d).state, ev(d).message, 'agent_id' in ev(d)], ['working', 'resumed', false])
})

test('resume: a sub-agent prompt stores agent_id; only that sub-agent\'s tool call resumes it', () => {
  const d = tmp(); note(d, { agent_id: 'a1' })
  assert.deepEqual([ev(d).state, ev(d).agent_id], ['needs_you', 'a1'])
  tool(d); assert.equal(ev(d).state, 'needs_you')
  tool(d, { agent_id: 'a2' }); assert.equal(ev(d).state, 'needs_you')
  tool(d, { agent_id: 'a1' })
  assert.deepEqual([ev(d).state, ev(d).message, 'agent_id' in ev(d)], ['working', 'resumed', false])
})

test('resume: agent_type alone (no agent_id) and an empty / non-string agent_id count as the main thread', () => {
  const d = tmp(); note(d, { agent_type: 'reviewer', agent_id: '' })
  assert.equal('agent_id' in ev(d), false)
  tool(d, { agent_type: 'reviewer' }); assert.equal(ev(d).state, 'working')
  const d2 = tmp(); note(d2, { agent_id: 'a1' })
  tool(d2, { agent_type: 'a1' }); assert.equal(ev(d2).state, 'needs_you')
  tool(d2, { agent_id: 7 }); assert.equal(ev(d2).state, 'needs_you')
  const d3 = tmp(); note(d3, { agent_id: ['a1'] })
  assert.equal('agent_id' in ev(d3), false)
  tool(d3, { agent_id: '' }); assert.equal(ev(d3).state, 'working')
})

test('samples: <home>/.claude/bajzi/hook-samples.on -> one redacted JSON line per call (shape, never content); off -> nothing', () => {
  const home = tmp(); const b = path.join(home, '.claude', 'bajzi'); const out = path.join(b, 'hook-samples.jsonl')
  const input = { session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Bash', transcript_path: '\u00e9'.repeat(3000),
    tool_input: { command: 'export API_KEY=sk-SECRET-123', timeout: 5000, run_in_background: false },
    tool_response: { stdout: 'token ghp_SECRETTOKEN', interrupted: false, list: ['x\u{1F600}', 7, null, { k: 'hunter3' }] },
    prompt: 'my password is hunter2', model: { id: 'claude-x' }, n: 1 }
  sig.sample(input, { BAJZI_HOME: home })
  assert.equal(fs.existsSync(out), false)
  fs.mkdirSync(b, { recursive: true }); fs.writeFileSync(path.join(b, 'hook-samples.on'), '')
  sig.sample(input, { BAJZI_HOME: home })
  const raw = fs.readFileSync(out, 'utf8'); const lines = raw.split('\n')
  assert.equal(lines.length, 2); assert.equal(lines[1], '')
  for (const s of ['sk-SECRET-123', 'ghp_SECRETTOKEN', 'hunter2', 'hunter3', 'API_KEY', 'claude-x']) assert.equal(raw.includes(s), false, s)
  assert.deepEqual(JSON.parse(lines[0]), { session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Bash', transcript_path: '\u00e9'.repeat(2048),
    tool_input: { command: '<str 28>', timeout: 5000, run_in_background: false },
    tool_response: { stdout: '<str 21>', interrupted: false, list: ['<str 3>', 7, null, { k: '<str 7>' }] },
    prompt: '<str 22>', model: { id: '<str 8>' }, n: 1 })
  sig.sample(['top', 1], { BAJZI_HOME: home })
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8').split('\n')[1]), ['<str 3>', 1])
  fs.writeFileSync(out, '')
  const r = runScript(SCRIPT, JSON.stringify({ session_id: 's1', hook_event_name: 'Stop' }), { HOME: home, BAJZI_HOME: home, BAJZI_STATUS_DIR: tmp() })
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''])
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8').split('\n')[0]), { session_id: 's1', hook_event_name: 'Stop' })
})

test('resume: a sub-agent prompt left open is cleared by the main thread\'s Agent/Task tool return, not by other main-thread tools', () => {
  for (const name of ['Agent', 'Task']) {
    const d = tmp(); note(d, { agent_id: 'a1' })
    tool(d); assert.equal(ev(d).state, 'needs_you')
    tool(d, { tool_name: name })
    assert.deepEqual([ev(d).state, ev(d).message], ['working', 'resumed'])
  }
  const d = tmp(); note(d); tool(d, { tool_name: 'Agent' })
  assert.equal(ev(d).state, 'working')
})

test('idle_prompt after StopFailure keeps problem and its error text', () => {
  const d = tmp()
  sig.handle({ session_id: 's1', hook_event_name: 'StopFailure', error: 'API 529' }, {}, 1, d)
  sig.handle({ session_id: 's1', hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'waiting' }, {}, 2, d)
  assert.deepEqual([ev(d).state, ev(d).message], ['problem', 'API 529'])
})

test('tired command writes/deletes <id>.tired, case-insensitive, nothing else', () => {
  const d = tmp(); const f = path.join(d, 's1.tired')
  const p = prompt => sig.handle({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt }, {}, 1, d)
  p('  /BAJZI:Tired \n'); assert.ok(fs.existsSync(f))
  p('/bajzi:tired off'); assert.ok(!fs.existsSync(f))
  p('/bajzi:tired'); p('please /bajzi:tired off'); assert.ok(fs.existsSync(f))
  p('/bajzi:tired   OFF'); assert.ok(!fs.existsSync(f))
  p('/bajzi:tired now'); assert.ok(!fs.existsSync(f))
})
test('tired command with an unsafe id writes nothing; the hook prints nothing', () => {
  const d = tmp()
  sig.handle({ session_id: '../x', hook_event_name: 'UserPromptSubmit', prompt: '/bajzi:tired' }, {}, 1, d)
  assert.deepEqual(fs.readdirSync(d), [])
  const r = runScript(SCRIPT, JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '/bajzi:tired' }), { BAJZI_STATUS_DIR: d })
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''])
  assert.ok(fs.existsSync(path.join(d, 's1.tired')))
})
test('tired write failure stays fail-open', () => {
  const d = tmp(); fs.mkdirSync(path.join(d, 's1.tired'))
  assert.doesNotThrow(() => sig.handle({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '/bajzi:tired' }, {}, 1, d))
})
test('prune removes a stale <id>.tired', () => {
  const d = tmp(); const f = path.join(d, 'old.tired'); fs.writeFileSync(f, '')
  const old = new Date(1759340000000 - 8 * 86400e3); fs.utimesSync(f, old, old)
  sig.handle({ session_id: 's1', hook_event_name: 'SessionStart' }, {}, 1759340000000, d)
  assert.ok(!fs.existsSync(f))
})
test('F7: session-signal skips exactly the prompts level.js MATCH accepts', () => {
  const { MATCH } = require('../level.js')
  for (const p of ['/bajzi:level', ' /bajzi:level 2', '\t/bajzi:level\nunset', '/bajzi:levels', '/bajzi:leve', 'x /bajzi:level', 'hello', '']) {
    const d = tmp()
    sig.handle({ session_id: 's1', hook_event_name: 'Stop' }, {}, 1, d)
    sig.handle({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: p }, {}, 2, d)
    assert.equal(ev(d).state, MATCH.test(p) ? 'done' : 'working', JSON.stringify(p))
  }
})
test('/bajzi:level keeps the previous state (level.js blocks it, no model turn clears working); an ordinary prompt writes working', () => {
  const d = tmp()
  sig.handle({ session_id: 's1', hook_event_name: 'Stop' }, {}, 1, d)
  for (const p of ['/bajzi:level 2', '  /bajzi:level', '/bajzi:level\tunset repo']) {
    sig.handle({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: p }, {}, 2, d)
    assert.equal(ev(d).state, 'done', p)
  }
  sig.handle({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '/bajzi:levels' }, {}, 3, d)
  assert.equal(ev(d).state, 'working')
  sig.handle({ session_id: 's1', hook_event_name: 'Stop' }, {}, 4, d)
  sig.handle({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'hello' }, {}, 5, d)
  assert.equal(ev(d).state, 'working')
})

// file-lock release (spec §6.21): Stop, StopFailure and SessionEnd free this session's file locks.
test('Stop, StopFailure and SessionEnd release the session file locks; a headless child with a foreign BAJZI_LOCK_OWNER releases nothing', () => {
  const { spawnSync } = require('node:child_process')
  const fl = require('../file-lock.js')
  const repo = fs.realpathSync(tmp())
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo }).status, 0)
  const lock = id => fl.check({ session_id: id, tool_name: 'Write', cwd: repo, tool_input: { file_path: 'x.js' } }, {})
  const n = () => { const d = path.join(repo, '.git', 'bajzi', 'file-locks'); return fs.existsSync(d) ? fs.readdirSync(d).length : 0 }
  for (const ev of ['Stop', 'StopFailure', 'SessionEnd']) {
    assert.equal(lock('s1'), null); assert.equal(n(), 1)
    sig.handle({ session_id: 's1', hook_event_name: ev, cwd: repo }, { BAJZI_LOCK_OWNER: 'parent' }, 1, tmp())
    assert.equal(n(), 1, ev + ' as a child')
    sig.handle({ session_id: 's1', hook_event_name: ev, cwd: repo }, {}, 1, tmp())
    assert.equal(n(), 0, ev)
  }
})

// Per-checkout liveness registry (spec §6.5): <git common dir>/bajzi/sessions/<id>.json.
{
  const { spawnSync } = require('node:child_process')
  const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' })
  const mkrepo = () => {
    const repo = fs.realpathSync(tmp())
    assert.equal(git(repo, 'init', '-q').status, 0)
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/feat/x')
    return repo
  }
  const regDir = repo => path.join(repo, '.git', 'bajzi', 'sessions')
  const reg = (repo, id = 's1') => JSON.parse(fs.readFileSync(path.join(regDir(repo), `${id}.json`), 'utf8'))
  const fire = (repo, name, env = {}, extra = {}) =>
    sig.handle({ session_id: 's1', hook_event_name: name, cwd: repo, ...extra }, env, 1759340000000, tmp())

  const a = { CLAUDE_PID: String(process.pid + 1) }, b = { CLAUDE_PID: String(process.pid) }
  const session = () => {
    const repo = mkrepo(), d = tmp()
    const send = (name, env, extra) => sig.handle({ session_id: 's1', hook_event_name: name, cwd: repo, ...extra }, env, Date.now(), d)
    const edit = (env, file_path = 'x.js', session_id = 's1') =>
      require('../file-lock').check({ session_id, cwd: repo, tool_name: 'Write', tool_input: { file_path } }, env)
    const lock = (env = b, file = 'x.js') => {
      assert.equal(edit(env, file), null)
      const dir = path.join(repo, '.git', 'bajzi', 'file-locks')
      const held = fs.readdirSync(dir).map(f => path.join(dir, f)).find(f => JSON.parse(fs.readFileSync(f, 'utf8')).file === file)
      assert.ok(held)
      return held
    }
    return { repo, d, send, edit, lock }
  }
  test('late SessionEnd after resume preserves the live session, registry and lock', () => {
    const { repo, d, send, lock } = session()
    send('SessionStart', a)
    send('SessionStart', b, { source: 'resume' })
    const held = lock(), event = () => fs.readFileSync(path.join(d, 's1.event.json'), 'utf8')
    const before = event(), registered = reg(repo)
    send('SessionEnd', a)
    assert.equal(event(), before, 'late SessionEnd changed the event file')
    assert.equal(ev(d).state, 'appears')
    assert.deepEqual(reg(repo), registered)
    assert.ok(fs.existsSync(held))
    send('Notification', b, { notification_type: 'idle_prompt' })
    assert.equal(ev(d).state, 'appears')
  })
  test('takeover: a lock taken by the old process still protects the file for the resumed session', () => {
    const child = spawnSync(process.execPath, ['-e', ''])
    assert.equal(child.status, 0)
    const old = { CLAUDE_PID: String(child.pid) }
    const { send, edit, lock } = session()
    send('SessionStart', old)
    lock(old)
    send('SessionStart', b, { source: 'resume' })
    send('SessionEnd', old)
    assert.equal(edit(b), null)
    assert.equal(edit({}, 'x.js', 's2')?.kind, 'deny')
  })
  test('takeover: only the exiting process’s locks are released', () => {
    const { send, lock } = session()
    send('SessionStart', a)
    const old = lock(a)
    const foreign = lock(a, 'foreign.js')
    fs.writeFileSync(foreign, JSON.stringify({ ...JSON.parse(fs.readFileSync(foreign, 'utf8')), ident: 'other' }))
    send('SessionStart', b, { source: 'resume' })
    const live = lock(b, 'live.js'), unknown = lock({}, 'unknown.js')
    send('SessionEnd', a)
    assert.ok(!fs.existsSync(old))
    assert.ok(fs.existsSync(live))
    assert.ok(fs.existsSync(unknown))
    assert.ok(fs.existsSync(foreign))
  })
  test('SessionEnd before resume closes the old session, then the new one appears', () => {
    const { d, send } = session()
    send('SessionStart', a)
    send('SessionEnd', a)
    assert.equal(ev(d).state, 'closed')
    send('SessionStart', b, { source: 'resume' })
    assert.equal(ev(d).state, 'appears')
  })
  test('SessionEnd from the live pid closes the session and releases its lock', () => {
    const { d, send, lock } = session()
    send('SessionStart', b)
    const held = lock()
    send('SessionEnd', b)
    assert.equal(ev(d).state, 'closed')
    assert.ok(!fs.existsSync(held))
  })
  test('SessionEnd closes without evidence of a different live process on this host', () => {
    const child = spawnSync(process.execPath, ['-e', ''])
    assert.equal(child.status, 0)
    const { ident } = require('../lib/proc')
    const live = { ident: ident(), claude_pid: process.pid }
    for (const [label, env, record] of [
      ['no env pid', {}, live], ['no record pid', a, { ident: live.ident }],
      ['invalid record pid', a, { ...live, claude_pid: 'bad' }],
      ['other ident', a, { ...live, ident: 'other' }], ['gone', a, { ...live, claude_pid: child.pid }],
      ['missing', a, null], ['corrupt', a, '{']
    ]) {
      const d = tmp()
      if (record) fs.writeFileSync(path.join(d, 's1.event.json'), typeof record === 'string' ? record : JSON.stringify(record))
      sig.handle({ session_id: 's1', hook_event_name: 'SessionEnd' }, env, 1, d)
      assert.equal(ev(d).state, 'closed', label)
    }
  })

  test('registry record on the five events, exact format', () => {
    const repo = mkrepo()
    const env = { WSL_DISTRO_NAME: 'Ubuntu', ORCH_PANE_ID: 'p-1', CLAUDE_CODE_ENTRYPOINT: 'cli' }
    const want = { SessionStart: 'appears', UserPromptSubmit: 'working', Stop: 'done', StopFailure: 'problem', SessionEnd: 'closed' }
    for (const [name, state] of Object.entries(want)) {
      fs.rmSync(regDir(repo), { recursive: true, force: true })
      fire(repo, name, env, { prompt: 'go' })
      assert.deepEqual(reg(repo), { v: 1, session_id: 's1', state, host: 'wsl:Ubuntu', toplevel: repo, branch: 'feat/x',
        cwd: repo, pane_id: 'p-1', entrypoint: 'cli', ts: 1759340000, ident: require('../lib/proc').ident() }, name)
    }
  })
  test('event and registry records carry claude_pid (CLAUDE_PID) and ident; no claude_pid when unset or invalid', () => {
    const { ident } = require('../lib/proc')
    const repo = mkrepo()
    const d = tmp()
    sig.handle({ session_id: 's1', hook_event_name: 'Stop', cwd: repo }, { CLAUDE_PID: '4242' }, 1759340000000, d)
    assert.equal(ev(d).claude_pid, 4242); assert.equal(ev(d).ident, ident())
    assert.equal(reg(repo).claude_pid, 4242); assert.equal(reg(repo).ident, ident())
    for (const bad of [undefined, '', '0', '-3', 'abc']) {
      const d2 = tmp()
      sig.handle({ session_id: 's1', hook_event_name: 'Stop', cwd: repo }, bad === undefined ? {} : { CLAUDE_PID: bad }, 1759340000000, d2)
      assert.equal('claude_pid' in ev(d2), false, String(bad)); assert.equal(ev(d2).ident, ident())
      assert.equal('claude_pid' in reg(repo), false, String(bad)); assert.equal(reg(repo).ident, ident())
    }
  })
  test('no registry write on PostToolUse or Notification', () => {
    const repo = mkrepo()
    fire(repo, 'PostToolUse', {}, { tool_name: 'Bash', tool_input: {}, tool_response: {} })
    fire(repo, 'Notification', {}, { notification_type: 'permission_prompt', message: 'x' })
    assert.equal(fs.existsSync(path.join(repo, '.git', 'bajzi')), false)
  })
  test('host is os.hostname() without WSL_DISTRO_NAME; empty pane_id and detached branch', () => {
    const repo = mkrepo()
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), '0'.repeat(40) + '\n')
    fire(repo, 'Stop')
    const r = reg(repo)
    assert.equal(r.host, require('node:os').hostname()); assert.equal(r.branch, ''); assert.equal(r.pane_id, '')
  })
  test('cwd outside a git repo or empty: no registry write, status record unaffected', () => {
    const d = tmp()
    sig.handle({ session_id: 's1', hook_event_name: 'Stop', cwd: d }, {}, 1, d)
    assert.deepEqual(fs.readdirSync(d), ['s1.event.json'])
    sig.handle({ session_id: 's1', hook_event_name: 'Stop' }, {}, 1, d)
    assert.deepEqual(fs.readdirSync(d), ['s1.event.json'])
  })
  test('a linked worktree writes into the common git dir with its own toplevel', () => {
    const repo = mkrepo()
    assert.equal(git(repo, 'commit', '--allow-empty', '-qm', 'x').status, 0)
    const wt = path.join(fs.realpathSync(tmp()), 'wt')
    assert.equal(git(repo, 'worktree', 'add', '-q', '-b', 'other', wt).status, 0)
    fire(wt, 'UserPromptSubmit', {}, { prompt: 'go' })
    const r = reg(repo)
    assert.equal(r.toplevel, wt); assert.equal(r.branch, 'other'); assert.equal(r.state, 'working')
  })
  test('SessionStart prunes registry records after 24 h, not day-old status records or foreign files', () => {
    const repo = mkrepo(), dir = regDir(repo), status = tmp(), now = Date.now()
    fs.mkdirSync(dir, { recursive: true })
    const seed = (file, state, hours) => {
      const time = new Date(now - hours * 3600e3)
      fs.writeFileSync(file, JSON.stringify({ state, ts: Math.floor(time.getTime() / 1000) }))
      fs.utimesSync(file, time, time)
    }
    seed(path.join(dir, 'ended.json'), 'closed', 25)
    seed(path.join(dir, 'idle.json'), 'working', 25)
    seed(path.join(dir, 'fresh.json'), 'closed', 23)
    seed(path.join(dir, 'notes.txt'), 'closed', 8 * 24)
    seed(path.join(status, 'idle.event.json'), 'working', 25)
    sig.handle({ session_id: 's1', hook_event_name: 'SessionStart', cwd: repo }, {}, now, status)
    assert.deepEqual(fs.readdirSync(dir).sort(), ['fresh.json', 'notes.txt', 's1.json'])
    assert.equal(reg(repo).state, 'appears')
    assert.ok(fs.existsSync(path.join(status, 'idle.event.json')))
  })

  test('writeRecord writes before pruning and returns the write result even if pruning throws', () => {
    const { writeRecord } = require('../lib/checkout-registry')
    const repo = mkrepo()
    let atPrune
    const result = writeRecord(require('../lib/session-status'), {
      id: 's1', state: 'appears', cwd: repo, env: {}, nowMs: Date.now(),
      prune() { atPrune = reg(repo); throw new Error('cleanup failed') },
    })
    assert.equal(result, true)
    assert.equal(atPrune.state, 'appears')
    assert.deepEqual(reg(repo), atPrune)
  })
}
