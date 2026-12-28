'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PROVIDERS, KIND_LABEL, providerOf, classifyLimit, kindOf, scan, scanWindows } = require('../balance-scan');

// Every fixture is built in a temp dir at run time. The limit texts are the real wordings with a made-up hash and
// date. T0 is 16:00 in Beijing on a summer day: a z.ai reset time is written in Beijing time, 8 hours ahead of UTC.
const T0 = Date.parse('2026-06-10T08:00:00Z');
const MIN = 60e3;
const at = (m) => new Date(T0 + m * MIN).toISOString();
const HASH = '0f1e2d3c4b5a';
const W1 = (hours, reset) => `API Error: Request rejected (429) · [1308][Usage limit reached for ${hours} hour. Your limit will reset at ${reset}][${HASH}]`;
const W2 = "API Error: Request rejected (429) · You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends. To continue now, purchase extra usage or upgrade your plan: https://www.kimi.com/settings/subscription?tab=quota";
const W3 = `API Error: Request rejected (429) · [1302][Rate limit reached for requests][${HASH}]`;
const PLAN = `API Error: Request rejected (429) · [1311][Your current subscription plan does not yet include access to GLM-5.3-FlashX][${HASH}]`;
const tk = (input, output, cache_read, cache_write) => ({ input, output, cache_read, cache_write });
const usage = (t) => ({ input_tokens: t[0], output_tokens: t[1], cache_read_input_tokens: t[2], cache_creation_input_tokens: t[3] });
let seq = 0;

// An assistant usage record; t = input, output, cache read, cache write. `extra` overrides any top-level field.
function msg(model, mins, t, { cwd, entrypoint, content, ...extra } = {}) {
  seq++;
  return { type: 'assistant', timestamp: at(mins), cwd, entrypoint, requestId: `req_${seq}`, uuid: `u_${seq}`,
    message: { id: `msg_${seq}`, type: 'message', role: 'assistant', model, usage: usage(t), content: content || [{ type: 'text', text: 'ok' }] }, ...extra };
}
// An API-error record as the transcripts write it: synthetic model, zero usage, the text in its first text block.
function err(text, mins, { cwd, entrypoint, ...extra } = {}) {
  seq++;
  return { type: 'assistant', timestamp: at(mins), cwd, entrypoint: entrypoint || 'sdk-cli', userType: 'external', isApiErrorMessage: true, error: 'rate_limit',
    apiErrorStatus: 429, apiErrorIsTransient: false, requestId: `req_${seq}`, uuid: `e_${seq}`,
    message: { id: `msg_${seq}`, model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }], usage: usage([0, 0, 0, 0]), stop_reason: 'stop_sequence' }, ...extra };
}
const user = (mins, cwd, entrypoint) => ({ type: 'user', timestamp: at(mins), cwd, entrypoint, uuid: `user_${++seq}`, message: { role: 'user', content: 'run' } });
// A further JSONL line of the same message: Claude Code writes one line per content block, each repeating id and usage.
const again = (r) => ({ ...r, uuid: `${r.uuid}-again` });
function put(root, rel, records) {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
  return f;
}

// Two transcript stores of one box. A transcript folder is named after the session cwd with the separators turned
// into dashes, so the folder names carry a home path and a user name that the scan must not repeat.
function stores(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'balance-scan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = path.join(root, 'a'), b = path.join(root, 'b');
  const toolkit = path.join(root, 'home', 'demo-user', 'code', 'toolkit');
  const amy = path.join(root, 'orch', 'co-amy-v2-item2');
  const night = path.join(root, 'night-runs', 'demo-project');
  const F = '-home-demo-user-code-toolkit';
  const main = (model, mins, t) => msg(model, mins, t, { cwd: toolkit, entrypoint: 'cli' });
  const A = main('claude-opus-5-5', 1, [100, 10, 1000, 20]);
  const s1 = [user(-30, toolkit, 'cli'), A, again(A),                                   // one message, two content-block lines
    main('claude-sonnet-5-5', 5, [50, 5, 500, 10]), main('claude-haiku-5-5', 20, [30, 3, 300, 6]),
    main('glm-5.3-flash', 30, [1000, 100, 0, 0]), main('glm-5.4', 40, [2000, 200, 0, 0]),
    main('claude-opus-5-5', -20, [7, 7, 7, 7]), main('claude-opus-5-5', 180, [9, 9, 9, 9])]; // before since, after until
  put(a, `${F}/s1.jsonl`, s1);
  put(b, `${F}-copy/s1.jsonl`, s1);                                                      // the same session in both stores counts once
  const sub = (mins) => msg('glm-5.3-flash', mins, [500, 50, 0, 0], { cwd: toolkit, entrypoint: 'sdk-cli' });
  put(a, `${F}/s1/subagents/agent-a1.jsonl`, [user(30, toolkit, 'sdk-cli'), sub(35), sub(36), err(W1(5, '2026-06-10 17:30:00'), 50, { cwd: toolkit })]);
  put(a, `${F}/s1/subagents/agent-a1.meta.json`, [{ agentType: 'Explore', description: 'read the code', model: 'glm-5.3-flash' }]);
  put(a, `${F}/s2.jsonl`, [user(1, toolkit, 'sdk-cli'), err(W1(5, '2026-06-10 17:38:00'), 2, { cwd: toolkit })]); // refused on the first call: no model before it
  put(a, '-orch-co-amy-v2-item2/s3.jsonl', [msg('kimi-k3', 1, [400, 40, 0, 0], { cwd: amy, entrypoint: 'sdk-cli' }), err(W2, 5, { cwd: amy })]);
  put(a, `${F}/s4.jsonl`, [err(W2, 60, { cwd: toolkit })]);
  put(a, `${F}/s5.jsonl`, [err(W3, 3, { cwd: toolkit }), err(PLAN, 4, { cwd: toolkit })]);
  put(a, `${F}/s6.jsonl`, [err('API Error: Your usage limit was reached. Try again soon.', 7, { cwd: toolkit })]);
  put(a, `${F}/s7.jsonl`, [msg('glm-5.4', 1, [10, 1, 0, 0], { cwd: toolkit, entrypoint: 'sdk-cli' }),
    err('API Error: Connection error.', 2, { cwd: toolkit, error: 'unknown', apiErrorStatus: undefined }), '{not json']);
  const win = path.win32.join('C:\\Users', 'demo-user', 'code', 'toolkit');              // a record written by the other OS
  const g = (model, mins) => msg(model, mins, [10, 1, 0, 0], { cwd: win, entrypoint: 'sdk-cli' });
  put(b, '-mnt-c-Users-demo-user-code-toolkit/g1.jsonl', [g('codex,gpt-6.2-sol', 10), g('codex,gpt-6.2-sol', 11), g('gpt-6.3-astra', 12)]);
  const story = path.join(night, 'wt', 'story-1');
  const edit = [{ type: 'text', text: 'editing' }, { type: 'tool_use', id: 'toolu_1', name: 'Edit', input: { file_path: 'x' } }];
  put(b, '-night-runs-demo-project-wt-story-1/d1.jsonl', [user(0, story, 'sdk-cli'), msg('deepseek-v4-1-flash', 1, [70, 7, 0, 0], { cwd: story, entrypoint: 'sdk-cli', content: edit })]);
  const base = path.join('code', 'demo-project');
  put(b, '-code-demo-project/w1.jsonl', [user(0, base, 'sdk-cli'), msg('glm-5.3', 15, [20, 2, 0, 0], { cwd: base, entrypoint: 'sdk-cli' })]);
  const old = put(b, `${F}/old.jsonl`, [main('claude-opus-5-5', 60, [1, 1, 1, 1])]);
  const stale = new Date(T0 - 10 * 86400e3);                                            // not touched since before the window: skipped
  fs.utimesSync(old, stale, stale);
  put(b, 'notes.txt', ['not a transcript']);
  return { root, a, b, roots: [a, b] };
}
const WINDOW = { since: at(-15), until: at(120), measure_start: at(10) };

test('providerOf: every model id the launchers use maps to its own subscription', () => {
  const want = {
    claude: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'Claude-Opus-4-8'],
    glm: ['glm-5.3-flash', 'glm-5.4', 'glm-5.3'],
    gpt: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.3-astra', 'codex,gpt-6.2-sol', 'sol', 'astra'],
    kimi: ['kimi-k3', 'kimi-for-coding', 'k3.1-pro', 'k3'],
    deepseek: ['deepseek-v4-1-flash', 'deepseek-flash', 'deepseek-v4-pro'],   // its own row, not GLM
  };
  for (const [p, ids] of Object.entries(want)) for (const id of ids) assert.strictEqual(providerOf(id), p, id);
  for (const id of ['qwen-max', 'o3', 'k2', '(unknown)', '<synthetic>', '', undefined, null]) assert.strictEqual(providerOf(id), 'other', String(id));
});

test('W1 (z.ai 5 hour): window 5h, the reset time read as Beijing time, provider glm by the bracketed form', () => {
  const e = err(W1(5, '2026-06-10 17:30:00'), 0);
  const want = { window: '5h', reason: null, reset_at: '2026-06-10T09:30:00.000Z', provider: 'glm', code: '1308', warn: false };
  assert.deepStrictEqual(classifyLimit(e), want);
  assert.deepStrictEqual(classifyLimit({ ...e, isApiErrorMessage: undefined }), want);   // an older transcript marks it by error only
});

test('W2 (Kimi 5 hour): window 5h, provider kimi by the wording, no reset time to parse', () => {
  assert.deepStrictEqual(classifyLimit(err(W2, 0)), { window: '5h', reason: null, reset_at: null, provider: 'kimi', code: null, warn: false });
});

test('W3 (per-request rate) and the FlashX plan refusal are rate/plan refusals, never a window event', () => {
  assert.deepStrictEqual(classifyLimit(err(W3, 0)), { window: 'rate-or-plan', reason: 'rate', reset_at: null, provider: 'glm', code: '1302', warn: false });
  assert.deepStrictEqual(classifyLimit(err(PLAN, 0)), { window: 'rate-or-plan', reason: 'plan', reset_at: null, provider: 'glm', code: '1311', warn: false });
});

test('N != 5, or a reset more than 5 hours ahead of the event, is never a 5-hour window', () => {
  const unknown = { window: 'unknown', reason: null, reset_at: null, provider: 'glm', code: '1308', warn: true };
  assert.deepStrictEqual(classifyLimit(err(W1(24, '2026-06-11 16:00:00'), 0)), { ...unknown, reset_at: '2026-06-11T08:00:00.000Z' });
  assert.strictEqual(classifyLimit(err(W1(5, '2026-06-10 21:00:00'), 0)).window, '5h');   // exactly 5 hours ahead: still a 5-hour window
  assert.deepStrictEqual(classifyLimit(err(W1(5, '2026-06-10 21:00:01'), 0)), { ...unknown, reset_at: '2026-06-10T13:00:01.000Z' });
  assert.strictEqual(classifyLimit(err(W1(5, '2026-06-10 21:00:01'), 2)).window, '5h');   // 2 minutes later the same reset is 4 h 58 min ahead
  const kimi = "API Error: You've reached your 24-hour usage limit. Your quota will reset when the current 24-hour window ends.";
  assert.deepStrictEqual(classifyLimit(err(kimi, 0)), { ...unknown, reset_at: null, provider: 'kimi', code: null });
});

test('a period wording (z.ai code 1310, weekly, monthly) is a period window that warns', () => {
  assert.deepStrictEqual(classifyLimit(err(`API Error: Request rejected (429) · [1310][Usage limit reached for this week. Your limit will reset at 2026-06-15 20:41:00][${HASH}]`, 0)),
    { window: 'period', reason: null, reset_at: '2026-06-15T12:41:00.000Z', provider: 'glm', code: '1310', warn: true });
  assert.deepStrictEqual(classifyLimit(err("API Error: You've reached your weekly usage limit. Your quota resets every 7 days.", 0)),
    { window: 'period', reason: null, reset_at: null, provider: null, code: null, warn: true });
  assert.strictEqual(classifyLimit(err(`API Error: Request rejected (429) · [1499][Monthly quota exhausted][${HASH}]`, 0)).window, 'period');
});

test('an unknown-window usage limit raises a warning; Claude wording is Claude; a reset time that does not parse is dropped', () => {
  assert.deepStrictEqual(classifyLimit(err('API Error: Your usage limit was reached. Try again soon.', 0)),
    { window: 'unknown', reason: null, reset_at: null, provider: null, code: null, warn: true });
  assert.deepStrictEqual(classifyLimit(err(`API Error: Request rejected (429) · [1499][Insufficient balance][${HASH}]`, 0)),
    { window: 'unknown', reason: null, reset_at: null, provider: 'glm', code: '1499', warn: true });
  assert.deepStrictEqual(classifyLimit(err('Claude AI usage limit reached|your limit will reset at 3pm', 0, { error: undefined })),
    { window: 'unknown', reason: null, reset_at: null, provider: 'claude', code: null, warn: true });
  const e = classifyLimit(err(W1(5, 'later today'), 0));
  assert.deepStrictEqual([e.window, e.reset_at, e.warn], ['5h', null, false]);
});

test('a quoted refusal and an API error of another kind are no limit event', () => {
  const quote = msg('claude-opus-5-5', 0, [1, 1, 1, 1], { content: [{ type: 'text', text: `the glm run wrote: ${W1(5, '2026-06-10 17:30:00')}` }] });
  assert.strictEqual(classifyLimit(quote), null);
  const others = [
    ['API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Unknown model: x"}}', 'invalid_request'],
    ['API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 'overloaded_error'],
    ['API Error: Request timed out after 5 hours.', 'timeout'],
    ['API Error: Your input exceeds the context window limit of 200000 tokens.', 'invalid_request'],
  ];
  for (const [text, error] of others) assert.strictEqual(classifyLimit(err(text, 0, { error })), null, text);
  for (const bad of [null, undefined, {}, { type: 'assistant' }]) assert.strictEqual(classifyLimit(bad), null);
});

test('kindOf: sub-agent, night-run, amy, interactive and headless main, unknown', () => {
  const file = path.join('proj', 's1', 'x.jsonl');
  const sub = path.join('proj', 's1', 'subagents', 'agent-1.jsonl');
  const night = path.join('night-runs', 'demo', 'wt', 'story-1');
  const top = path.join('night-runs', 'demo');
  assert.strictEqual(kindOf({ file: sub, cwd: path.join('orch', 'co-amy'), entrypoint: 'cli' }), 'sub-agent');   // the path wins over the cwd
  assert.strictEqual(kindOf({ file, cwd: night, entrypoint: 'sdk-cli' }), 'night-run');
  assert.strictEqual(kindOf({ file, cwd: night, entrypoint: 'cli' }), 'night-run');
  assert.strictEqual(kindOf({ file, cwd: path.join('code', 'demo'), entrypoint: 'sdk-ts' }), 'headless-main');
  assert.strictEqual(kindOf({ file, cwd: top, entrypoint: 'sdk-cli' }), 'night-run');
  assert.strictEqual(kindOf({ file, cwd: path.join('orch', 'co-AMY-v2-item2'), entrypoint: 'sdk-cli' }), 'amy');
  assert.strictEqual(kindOf({ file, cwd: path.win32.join('C:\\Users', 'demo-user', 'code', 'co-amy'), entrypoint: 'cli' }), 'amy');
  assert.strictEqual(kindOf({ file, cwd: path.join('code', 'toolkit'), entrypoint: 'cli' }), 'interactive-main');
  assert.strictEqual(kindOf({ file, cwd: path.join('code', 'toolkit'), entrypoint: 'sdk-cli' }), 'headless-main');
  for (const entrypoint of ['cli-js', 'ide', '', undefined]) assert.strictEqual(kindOf({ file, cwd: path.join('code', 'toolkit'), entrypoint }), 'unknown', String(entrypoint));
  assert.strictEqual(kindOf({ file, cwd: undefined, entrypoint: 'cli' }), 'interactive-main');
  assert.strictEqual(KIND_LABEL, 'kind (estimate)');
});

test('scan: messages, tokens and users per provider over two stores; one record counts once', async (t) => {
  const f = stores(t);
  const res = await scan({ roots: f.roots, ...WINDOW });
  assert.deepStrictEqual(Object.keys(res.providers), PROVIDERS);
  assert.deepStrictEqual([res.since, res.until, res.measure_start, res.files, res.missing_roots], [at(-15), at(120), at(10), 12, 0]);
  // s1 holds 6 usage lines and stands in both stores; 3 messages count: the repeated content-block line, the copy in
  // the second store, the record before since and the one after until do not count. The four token sums stay separate.
  assert.deepStrictEqual(res.providers.claude, {
    msgs: 3, tokens: tk(180, 18, 1800, 36), measured: { msgs: 1, tokens: tk(30, 3, 300, 6) },
    models: { 'claude-haiku-5-5': 1, 'claude-opus-5-5': 1, 'claude-sonnet-5-5': 1 },
    users: [{ kind: 'interactive-main', agent_type: null, project: 'toolkit', msgs: 3, tokens: tk(180, 18, 1800, 36) }],
    limit_events: [], refusals: [] });
  // main session, sub-agent (agent type from meta.json), two headless main sessions; users largest first
  assert.deepStrictEqual(res.providers.glm.users, [
    { kind: 'interactive-main', agent_type: null, project: 'toolkit', msgs: 2, tokens: tk(3000, 300, 0, 0) },
    { kind: 'sub-agent', agent_type: 'Explore', project: 'toolkit', msgs: 2, tokens: tk(1000, 100, 0, 0) },
    { kind: 'headless-main', agent_type: null, project: 'demo-project', msgs: 1, tokens: tk(20, 2, 0, 0) },
    { kind: 'headless-main', agent_type: null, project: 'toolkit', msgs: 1, tokens: tk(10, 1, 0, 0) }]);
  assert.deepStrictEqual([res.providers.glm.msgs, res.providers.glm.tokens, res.providers.glm.models], [6, tk(4030, 403, 0, 0), { 'glm-5.3-flash': 3, 'glm-5.4': 2, 'glm-5.3': 1 }]);
  // a record of the other OS: the folder name of its cwd, either separator
  assert.deepStrictEqual(res.providers.gpt, {
    msgs: 3, tokens: tk(30, 3, 0, 0), measured: { msgs: 3, tokens: tk(30, 3, 0, 0) },
    models: { 'codex,gpt-6.2-sol': 2, 'gpt-6.3-astra': 1 },
    users: [{ kind: 'headless-main', agent_type: null, project: 'toolkit', msgs: 3, tokens: tk(30, 3, 0, 0) }], limit_events: [], refusals: [] });
  assert.deepStrictEqual(res.providers.kimi.users, [{ kind: 'amy', agent_type: null, project: 'co-amy-v2-item2', msgs: 1, tokens: tk(400, 40, 0, 0) }]);
  assert.deepStrictEqual(res.providers.deepseek.users, [{ kind: 'night-run', agent_type: null, project: 'story-1', msgs: 1, tokens: tk(70, 7, 0, 0) }]);
  const empty = { msgs: 0, tokens: tk(0, 0, 0, 0), measured: { msgs: 0, tokens: tk(0, 0, 0, 0) }, models: {}, users: [], limit_events: [], refusals: [] };
  assert.deepStrictEqual(res.providers.other, empty);
  assert.deepStrictEqual([res.providers.unknown.msgs, res.providers.unknown.users, res.providers.unknown.refusals], [0, [], []]);
});

test('scan: a limit event takes its provider from the last model before it, else from the wording, else it is unknown', async (t) => {
  const { providers: P } = await scan({ roots: stores(t).roots, ...WINDOW });
  const noReset = { window: '5h', reset_at: null, warn: false };
  // s2 was refused on its first call (wording), the sub-agent after two GLM messages (model)
  assert.deepStrictEqual(P.glm.limit_events, [
    { ts: at(2), provider: 'glm', window: '5h', reset_at: '2026-06-10T09:38:00.000Z', warn: false, project: 'toolkit' },
    { ts: at(50), provider: 'glm', window: '5h', reset_at: '2026-06-10T09:30:00.000Z', warn: false, project: 'toolkit' }]);
  // s3 after a Kimi message (model), s4 on its first call (wording)
  assert.deepStrictEqual(P.kimi.limit_events, [{ ts: at(5), provider: 'kimi', project: 'co-amy-v2-item2', ...noReset }, { ts: at(60), provider: 'kimi', project: 'toolkit', ...noReset }]);
  // W3 and the FlashX refusal: counted apart, never in limit_events
  assert.deepStrictEqual(P.glm.refusals, [{ ts: at(3), provider: 'glm', reason: 'rate', project: 'toolkit' }, { ts: at(4), provider: 'glm', reason: 'plan', project: 'toolkit' }]);
  // a wording never seen, with no model before it: shown under unknown, with its warning
  assert.deepStrictEqual(P.unknown.limit_events, [{ ts: at(7), provider: 'unknown', window: 'unknown', reset_at: null, warn: true, project: 'toolkit' }]);
  const warned = Object.values(P).flatMap((p) => p.limit_events).filter((e) => e.warn);
  assert.deepStrictEqual(warned, P.unknown.limit_events);
  for (const p of Object.values(P)) assert.deepStrictEqual(p.refusals.filter((r) => 'window' in r), []);
});

test('scan: the project is the folder name of the record cwd, never the transcript folder, and the output has no path', async (t) => {
  const f = stores(t);
  const out = JSON.stringify(await scan({ roots: f.roots, ...WINDOW }));
  const projects = Object.values(JSON.parse(out).providers).flatMap((p) => [...p.users.map((u) => u.project), ...p.limit_events.map((e) => e.project), ...p.refusals.map((r) => r.project)]);
  assert.deepStrictEqual([...new Set(projects)].sort(), ['co-amy-v2-item2', 'demo-project', 'story-1', 'toolkit']);
  for (const s of [f.root, os.tmpdir(), 'demo-user', '-home-', '-mnt-', 'C:']) assert.ok(!out.includes(s), s);
});

test('scan: records before since or after until are out, records before measure_start stay out of `measured`', async (t) => {
  const f = stores(t);
  const { providers: P } = await scan({ roots: f.roots, ...WINDOW });
  assert.deepStrictEqual([P.claude.msgs, P.claude.measured], [3, { msgs: 1, tokens: tk(30, 3, 300, 6) }]);     // 2 Claude messages lie before measure_start
  assert.deepStrictEqual([P.glm.msgs, P.glm.measured], [6, { msgs: 5, tokens: tk(4020, 402, 0, 0) }]);         // the limit events of the window are all listed
  assert.deepStrictEqual([P.kimi.measured.msgs, P.deepseek.measured.msgs], [0, 0]);
  assert.deepStrictEqual(P.glm.limit_events.map((e) => e.ts), [at(2), at(50)]);
  // without measure_start it is the window start; without until the window stays open; a Date, a number or a string are all times
  const open = await scan({ roots: [f.a], since: new Date(at(-15)), measure_start: T0 - 15 * MIN });
  assert.deepStrictEqual([open.until, open.measure_start, open.files, open.missing_roots], [null, at(-15), 8, 0]);
  assert.deepStrictEqual([open.providers.claude.msgs, open.providers.claude.tokens, open.providers.claude.measured], [4, tk(189, 27, 1809, 45), { msgs: 4, tokens: tk(189, 27, 1809, 45) }]);
});

test('scan: a sub-agent without meta.json and without a cwd is still a sub-agent, with no agent type and no project', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'balance-scan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  put(root, path.join('proj', 's1', 'subagents', 'agent-b2.jsonl'), [msg('glm-5.4', 1, [1, 1, 0, 0]), err(W3, 2)]);
  const { files, providers: P } = await scan({ roots: [root], since: at(0) });
  assert.deepStrictEqual([files, P.glm.msgs, P.glm.users], [1, 1, [{ kind: 'sub-agent', agent_type: null, project: '(no cwd)', msgs: 1, tokens: tk(1, 1, 0, 0) }]]);
  assert.deepStrictEqual(P.glm.refusals, [{ ts: at(2), provider: 'glm', reason: 'rate', project: '(no cwd)' }]);   // no entrypoint, no cwd, a model before the event
});

test('scan: a root that is not a readable directory is counted, a bad argument throws, no roots still gives every provider', async (t) => {
  const f = stores(t);
  const none = await scan({ roots: [], since: at(0) });
  assert.deepStrictEqual([none.files, none.missing_roots, none.until, none.measure_start, none.since], [0, 0, null, at(0), at(0)]);
  assert.deepStrictEqual(Object.keys(none.providers), PROVIDERS);
  assert.ok(Object.values(none.providers).every((p) => p.msgs === 0 && p.users.length === 0 && p.limit_events.length === 0));
  const gone = [path.join(f.root, 'not-mounted'), path.join(f.b, 'notes.txt')];   // a store that is not mounted, a file where a store should be
  const res = await scan({ roots: [...gone, ...f.roots], ...WINDOW });
  assert.deepStrictEqual([res.missing_roots, res.files, res.providers.claude.msgs], [2, 12, 3]);
  for (const bad of [{ roots: f.a }, { since: at(0) }, { roots: [], since: 'yesterday' }, { roots: [], since: at(0), until: 'soon' }, { roots: [], since: at(0), measure_start: 'x' }, {}]) {
    await assert.rejects(scan(bad), /scan: /, JSON.stringify(bad));
  }
});

test('scanWindows: one walk, every window exactly what its own scan returns', async (t) => {
  const f = stores(t);
  const late = put(f.a, '-late/s8.jsonl', [msg('glm-5.4', 45, [5, 5, 0, 0], { cwd: path.join(f.root, 'late'), entrypoint: 'sdk-cli' })]);
  fs.utimesSync(late, new Date(at(30)), new Date(at(30)));   // not older than one window's start, older than a later one's
  // One request id written twice with two timestamps, in two windows.
  const first = msg('glm-5.4', 10, [5, 5, 0, 0], { cwd: path.join(f.root, 'late-copy'), entrypoint: 'sdk-cli' });
  put(f.b, '-late-copy/s9.jsonl', [first, { ...again(first), timestamp: at(130) }]);
  const roots = [...f.roots, path.join(f.root, 'not-mounted')];
  const windows = [WINDOW, WINDOW,                                          // the same window twice
    { since: at(30), until: null, measure_start: at(30) },                   // overlapping, open
    { since: at(120), until: at(180), measure_start: null },                 // adjacent to the first
    { since: at(-60), until: at(-15), measure_start: at(-60) },              // another start, no overlap
    { since: at(40), until: at(121), measure_start: at(40) },                // starts after the late file's mtime
    { since: new Date(at(10)), until: new Date(at(11)), measure_start: T0 }, // a Date and a number are times too
    { since: at(-15), until: at(180), measure_start: at(10) }];              // holds both timestamps of the request id
  const both = await scanWindows({ roots, windows });
  assert.deepStrictEqual(both, await Promise.all(windows.map((w) => scan({ roots, ...w }))));
  const msgs = (r, project) => r.providers.glm.users.filter((u) => u.project === project).map((u) => u.msgs);
  assert.deepStrictEqual([msgs(both[0], 'late'), msgs(both[5], 'late')], [[1], []]);            // seen by its own windows only
  assert.deepStrictEqual([both[0].files, both[2].files, both[5].files], [14, 14, 13]);
  // The same request id counts once inside a window, and once more in the other window that holds its second record.
  assert.deepStrictEqual([0, 3, 7].map((i) => msgs(both[i], 'late-copy')), [[1], [1], [1]]);
  assert.deepStrictEqual(both.map((r) => [r.missing_roots, r.missing_indices]), windows.map(() => [1, [2]]));
});

test('scanWindows: every transcript is opened once for all windows; a bad argument throws', async (t) => {
  const f = stores(t), opened = [], eachLine = require('../usage').eachLine;
  t.mock.method(require('../usage'), 'eachLine', (file, fn) => { opened.push(file); return eachLine(file, fn); });
  const windows = [WINDOW, { since: at(30), until: at(125), measure_start: null }, { since: at(-15), until: at(45), measure_start: at(10) }];
  const both = await scanWindows({ roots: f.roots, windows }), one = opened.length;
  assert.deepStrictEqual(both, await Promise.all(windows.map((w) => scan({ roots: f.roots, ...w }))));
  assert.deepStrictEqual([one, new Set(opened.slice(0, one)).size, both[0].files], [12, 12, 12]);   // three separate scans: 36
  assert.equal(opened.length, 48);
  for (const bad of [{ roots: [] }, { roots: [], windows: null }, { roots: [], windows: [null] }, { roots: [], windows: [{ since: 'x' }] },
    { roots: [], windows: [{ since: at(0), until: 'soon' }] }, { roots: [], windows: [{ since: at(0), measure_start: 'x' }] }]) {
    await assert.rejects(scanWindows(bad), /scanWindows: /, JSON.stringify(bad));
  }
  await assert.rejects(scanWindows({ windows: [] }), /scanWindows: roots/);
  assert.deepStrictEqual(await scanWindows({ roots: [], windows: [] }), []);
});
