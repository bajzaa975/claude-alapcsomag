'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const cp = require('node:child_process');
const { run, due, snapshot, providerText, install } = require('../balance-status');
const balance = require('../balance'), sync = require('../balance-sync');
const host = 'fixture', now = Date.parse('2026-12-21T15:00Z'), hour = 3600000;
const hook = require.resolve('../../hooks/node/session-start-balance');
const stdout = 'Usage is low. Pace is stable. No limits seen. Keep routing unchanged?';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'balance-'));
  const f = name => path.join(dir, name), read = name => fs.readFileSync(f(name), 'utf8');
  const write = (name, obj) => fs.writeFileSync(f(name), JSON.stringify(obj));
  for (const name of ['projects', 'cards']) fs.mkdirSync(f(name));
  for (const [k, v] of Object.entries({ BAJZI_METER_DIR: dir, CC_PROJECTS_DIR: f('projects') })) {
    const old = process.env[k]; process.env[k] = v;
    t.after(() => { if (old == null) delete process.env[k]; else process.env[k] = old; });
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg = { primary_host: host, card_spool_dir: f('cards'), owner_items_path: f('items') };
  write('balance.json', cfg);
  const opts = { host, now, runner: async () => ({ stdout }) };
  const cards = () => fs.readdirSync(f('cards')).map(n => JSON.parse(read('cards/' + n)));
  return { dir, f, read, write, cfg, opts, cards };
}
test('jobs ignore other hosts and visibly refuse an unset primary', async t => {
  const { dir, write, opts } = fixture(t), out = [];
  t.mock.method(console, 'log', s => out.push(s));
  for (const job of ['weekly', 'check']) await run(job, { ...opts, host: 'other' });
  assert.deepEqual(out, []);
  write('balance.json', {});
  for (const job of ['weekly', 'check']) await run(job, opts);
  assert.deepEqual(out, Array(2).fill('set primary_host in balance.json'));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['balance.json', 'cards', 'projects']);
});
test('preload silent without config, diagnostic with invalid primary', t => {
  const { f, write } = fixture(t);
  const preload = () => cp.execFileSync(process.execPath, ['--require', hook, '-e', ''],
    { encoding: 'utf8', env: { ...process.env, BAJZI_BALANCE_SKIP: '' } });
  fs.unlinkSync(f('balance.json')); assert.equal(preload(), '');
  write('balance.json', { primary_host: '-bad' }); assert.match(preload(), /^set primary_host/);
});
test('WSL registers both wsl.exe actions with PowerShell', () => {
  let script;
  install({ env: { WSL_DISTRO_NAME: 'Test Linux' }, exec(bin, argv) {
    assert.equal(bin, 'powershell.exe'); assert.equal(argv.at(-2), '-EncodedCommand');
    script = Buffer.from(argv.at(-1), 'base64').toString('utf16le');
  } });
  assert.match(script, /Monday.*16:00/); assert.match(script, /1,5,9,13,17,21/);
  for (const job of ['check', 'weekly']) assert.match(script, new RegExp(`wsl.exe.*Test Linux.*cc-router.js.*--balance-${job}`));
});
test('weekly job takes an O_EXCL run lock and sets a skip marker for its child; a second start while it runs is a no-op', async t => {
  const { f, cards, opts, read } = fixture(t);
  let calls = 0, child;
  opts.runner = async (...argv) => {
    calls++; child = argv;
    if (calls === 1 && fs.existsSync(f('balance-run.lock'))) await run('weekly', opts);
    return { stdout };
  };
  await run('weekly', opts);
  assert.equal(calls, 1); assert.equal(child[0], 'claude');
  assert.deepEqual(child[1].slice(0, 3), ['-p', '--model', 'sonnet']);
  assert.equal(child[2].env.BAJZI_BALANCE_SKIP, '1');
  assert.equal(child[2].killSignal, 'SIGKILL'); assert.ok(child[2].timeout < hour);
  assert.doesNotMatch(child[1].at(-1), /fixture|Windows|WSL/);
  const [c] = cards(); assert.equal(c.kind, 'question'); assert.equal(c.blocking, false);
  assert.equal(c.source.label, 'routing-balance'); assert.equal(c.options.length, 2);
  assert.deepEqual(c.options.map(o => o.letter), ['A', 'B']); assert.equal(c.recommended, 'B');
  assert.equal(c.title, 'Weekly usage summary');
  assert.ok(c.question.includes(stdout));   // the assessment, in the card language
  assert.doesNotMatch(c.question, /messages|tokens|Measured|Pace:|Limits:|Top 5|asked:/);   // the technical report stays in routing-status.md
  assert.match(read('routing-status.md'), /Top 5/);
  assert.match(c.question, /Keep routing unchanged\?/);
  assert.ok(!fs.existsSync(f('balance-run.lock')));
});
test('a stale run lock is taken over and the weekly job runs', async t => {
  const { f, read, opts, write } = fixture(t);
  write('balance-run.lock', 0); fs.utimesSync(f('balance-run.lock'), 1, 1);
  await run('weekly', { ...opts, runner: async () => { throw Error('timeout'); } });
  assert.match(read('routing-status.md'), /glm: 0 messages[\s\S]*assessment unavailable \(cli failed\)/);
});
test('weekly replaces history atomically and keeps only 60 days', async t => {
  const { f, read, opts } = fixture(t);
  const rows = [61, 60, 0].map(d => JSON.stringify({ ts: (now - d * 24 * hour) / 1000 }));
  fs.writeFileSync(f('meter-history.jsonl'), rows.join('\n'));
  const rename = t.mock.method(fs, 'renameSync');
  await run('weekly', opts);
  assert.equal(read('meter-history.jsonl'), rows.slice(1).join('\n') + '\n');
  assert.ok(rename.mock.calls.some(c => c.arguments[1] === f('meter-history.jsonl')));
});
test('a reading answered before the reset but processed after it is kept, with tokens counted to the answer time; a partial answer stores only the parsed providers', async t => {
  const { f, opts, cards, write, read, cfg, dir } = fixture(t);
  const log = f('projects/test.jsonl');
  fs.writeFileSync(log, [1, 3].map(h => JSON.stringify({ type: 'assistant', timestamp: new Date(now + h * hour).toISOString(),
    message: { model: 'glm-5.4', usage: { input_tokens: 100 } } })).join('\n'));
  fs.utimesSync(log, new Date(now + 3 * hour), new Date(now + 3 * hour));
  await stores({ cfg, f, write });
  await run('weekly', opts);
  const [{ id }] = cards();
  write('items', { [id]: { status: 'answered', answer_option: 'A', answer: 'glm 11%, gpt unknown, kimi 93%', answered_at: new Date(now + 2 * hour) } });
  await run('check', { ...opts, now: now + 8 * hour });
  assert.deepEqual(JSON.parse(read('meter-readings.json')), [{ provider: 'glm', at: now + 2 * hour, asked: now, pct: 11, reference: 10 }]);
  assert.match(read('routing-status.md'), /: Yes/);
  assert.deepEqual(JSON.parse(read('balance.json')), cfg);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['balance', 'balance-state.json', 'balance.json', 'cards', 'extra', 'items', 'meter-readings.json', 'projects', 'routing-status.md']);
});
test("a weekly run after the provider's reset reports the closed period and asks for no reading for that provider", async t => {
  const { opts, cards, read } = fixture(t);
  await run('weekly', { ...opts, now: now + 5 * hour });
  const [{ question }] = cards();
  assert.match(read('routing-status.md'), /glm closed .*2026-12-21T19:41/);   // the technical report names the closed period
  assert.match(question, /It reset on Monday, 21 December at 20:41\./);        // the card says it in words
  assert.match(question, /\(gpt\)/);                                           // and wants no percentage for glm
});
test('missing spool preserves status and surfaces a primary SessionStart line; due jobs catch up once', async t => {
  const { f, opts, read } = fixture(t);
  fs.rmdirSync(f('cards'));
  assert.deepEqual(due(host, now - hour), ['check']); assert.deepEqual(due(host, now), ['weekly', 'check']);
  await run('weekly', opts); await run('check', opts);
  assert.match(read('routing-status.md'), /Top 5/);
  assert.deepEqual(due(host, now), []); assert.deepEqual(due(host, now + 4 * hour), ['check']);
  assert.deepEqual(due('other', now), []);
  t.mock.method(os, 'hostname', () => host);
  t.mock.method(cp, 'spawn', () => ({ on() {}, unref() {} }));
  const log = t.mock.method(console, 'log', () => {});
  require(hook);
  assert.match(log.mock.calls[0].arguments[0], /spool unavailable/);
});
test('warning cards are deduped per provider and reset even after spool import', async t => {
  const { opts, cards, write, f } = fixture(t);
  write('meter-history.jsonl', { ts: now / 1000, seven_pct: 95 });
  await run('check', opts);
  const [c] = cards(); assert.equal(c.kind, 'info'); assert.match(c.id, /claude.*warning/);
  assert.equal(c.title, 'Claude: the weekly allowance may run out');
  assert.equal(c.question, 'Claude: 95% of the weekly allowance is used. It resets on Friday, 25 December at 13:00.');
  assert.equal(c.why, 'This is information only; no answer is needed.');
  fs.unlinkSync(f(`cards/${c.id}.json`));
  await run('check', { ...opts, now: now + hour }); assert.deepEqual(cards(), []);
  write('meter-history.jsonl', { ts: (now + 7 * 24 * hour) / 1000, seven_pct: 95 });
  await run('check', { ...opts, now: now + 7 * 24 * hour }); assert.notEqual(cards()[0].id, c.id);
});

// A GLM message, or with `text` a GLM limit event, `mins` around the weekly run, in one project folder.
const record = (base, mins, project, n, text) => ({ type: 'assistant', timestamp: new Date(base + mins * 60000).toISOString(),
  cwd: 'fixture-home/' + project, entrypoint: 'cli', ...(text ? { isApiErrorMessage: true, error: 'rate_limit' } : {}),
  message: text ? { model: '<synthetic>', content: [{ type: 'text', text }] } : { model: 'glm-5.4', usage: { input_tokens: n } } });
const FIVE = '[1308][Usage limit reached for 5 hour. Your limit will reset at 2026-12-21 22:00:00][abcdef]';
const WEEK = '[1310][Usage limit reached for this week. Your limit will reset at 2026-12-21 20:41:00][abcdef]';

test('snapshot: one walk for every provider, each block equal to a report that scans on its own', async t => {
  const fx = fixture(t), { f } = fx;
  t.mock.method(os, 'hostname', () => host);
  await stores(fx, 200);
  const cfg = balance.config();   // as run() reads it: the defaults under the local settings
  fs.writeFileSync(f('projects/week.jsonl'), [-150, -90, -30].map(m => JSON.stringify(record(now, m, 'demo', 500, m === -30 ? FIVE : undefined))).join('\n'));
  fs.writeFileSync(f('meter-history.jsonl'), [-9, -1].map(h => JSON.stringify({ ts: (now + h * hour) / 1000, seven_pct: 30 + h + 9 })).join('\n'));
  const merged = await sync.merge({ host, now }), opened = [], eachLine = require('../usage').eachLine;
  t.mock.method(require('../usage'), 'eachLine', (file, fn) => { opened.push(file); return eachLine(file, fn); });
  const one = await snapshot(cfg, now, now, false, merged);
  assert.equal(opened.length, 1);   // a scan per provider would read the transcript three times
  assert.deepEqual(Object.keys(one.blocks).sort(), ['claude', 'glm', 'gpt']);
  for (const [p, b] of Object.entries(one.blocks)) {
    const { since, until } = one.spans[p];
    assert.deepEqual(b, (await balance.report({ since, until, merged, cfg: { ...cfg, schedule: { [p]: cfg.schedule[p] } } })).providers[p]);
  }
  assert.equal(one.blocks.glm.limit_events[0].window, '5h');
  assert.deepEqual(one.blocks.glm.users.map(u => u.project), ['demo']);
});

test('a status job that hangs is ended by the time limit', t => {
  fixture(t);
  const script = `require(${JSON.stringify(require.resolve('../balance-status'))}).run('weekly', { host: ${JSON.stringify(host)},
    runner: () => new Promise(() => setInterval(() => {}, 1000)) }).then(() => console.log('ended'), () => console.log('failed'));`;
  let status = 0;
  try {
    cp.execFileSync(process.execPath, ['-e', script], { env: { ...process.env, BAJZI_BALANCE_LIMIT_MS: '300' }, timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { assert.equal(e.signal, null, 'ended by the limit, not by the test timeout'); status = e.status; }
  assert.equal(status, 1);
});

async function stores({ cfg, f, write }, input = 0) {
  fs.mkdirSync(f('extra'));
  Object.assign(cfg, { extra_roots: [f('extra')], pull_hosts: ['source', 'optional'], measure_start: new Date(now - hour).toISOString() });
  write('balance.json', cfg);
  await sync.runDaily({ host, now: now + 4 * hour, exec(cmd, args, options, done) {
    if (args.at(-2).startsWith('optional:')) return done(Error('offline'));
    const usage = { msgs: 1, tokens: { input, output: 0, cache_read: 900, cache_write: 0 } };
    const glm = { ...usage, measured: usage, users: [], models: {}, limit_events: [], refusals: [] };
    const buckets = input ? [0, 3].map(h => ({ hour: new Date(now + h * hour).toISOString(), providers: { glm } })) : [];
    fs.writeFileSync(path.join(args.at(-1), 'day.json'), JSON.stringify({ host: 'remote', date: '2026-12-21', final: false, missing: [], buckets }));
    done();
  } });
}
test('calibration and pace use both live roots and the required pull exactly once, even with an offline optional store', async t => {
  const fx = fixture(t), { f, opts, read, write, cards } = fx;
  t.mock.method(os, 'hostname', () => host);
  await stores(fx, 200);
  for (const [root, n] of [['projects', 40], ['extra', 60]]) {
    const log = `${root}/test.jsonl`;
    write(log, { type: 'assistant', timestamp: new Date(now), message: { model: 'glm-5.4', usage: { input_tokens: n } } });
    fs.utimesSync(f(log), new Date(now), new Date(now));
  }
  await run('weekly', opts);
  write('items', { [cards()[0].id]: { status: 'answered', answer: 'glm 11%', answered_at: now + hour } });
  await run('weekly', { ...opts, now: now + hour });
  assert.equal(JSON.parse(read('meter-readings.json'))[0].reference, 30);
  assert.match(read('routing-status.md'), /Measured: 300; reference: 10.0 points\nPace: 29.4% at reset/);
  const data = await balance.report({ since: now - hour, until: now + hour });
  assert.equal(data.providers.glm.pace.projected.toFixed(1), '29.4');
  await balance.recordReading('glm', 21, now + 4 * hour);
  assert.equal(JSON.parse(read('meter-readings.json'))[1].reference, 20);
});
test('the first partial measurement hour contributes to calibration and pace alike', async t => {
  const fx = fixture(t), { write, cfg, read } = fx;
  t.mock.method(os, 'hostname', () => host);
  await stores(fx, 200);
  write('balance.json', { ...cfg, measure_start: new Date(now + hour / 2) });
  await balance.recordReading('glm', 11, now + hour);
  assert.equal(JSON.parse(read('meter-readings.json'))[0].reference, 20);
  const data = await balance.report({ since: now, until: now + hour });
  assert.equal(data.providers.glm.pace.projected.toFixed(1), '84.7');
});
test('a missing Windows root keeps the answered percentage without a reference and names the store', async t => {
  const fx = fixture(t), { f, opts, read, write, cards } = fx;
  await stores(fx, 200);
  await run('weekly', opts);
  fs.rmdirSync(f('extra'));
  write('items', { [cards()[0].id]: { status: 'answered', answer: 'glm 11%', answered_at: now + hour } });
  await run('check', { ...opts, now: now + hour });
  const [row] = JSON.parse(read('meter-readings.json'));
  assert.equal(row.pct, 11); assert.equal(row.reference, null);
  assert.match(read('routing-status.md'), /Windows/);
});
test('a missing required day prevents calibration even when today has a pull', async t => {
  const fx = fixture(t), { opts, read, write, cards, cfg } = fx;
  await stores(fx, 200);
  write('balance.json', { ...cfg, measure_start: new Date(now - 24 * hour) });
  await run('weekly', opts);
  write('items', { [cards()[0].id]: { status: 'answered', answer: 'glm 11%', answered_at: now + hour } });
  await run('weekly', { ...opts, now: now + hour });
  assert.equal(JSON.parse(read('meter-readings.json'))[0].reference, null);
  assert.match(read('routing-status.md'), /(?:VM|source).*2026-12-20/);
});
test('a decision survives repeated rewrites of an existing pending check section', async t => {
  const { f, opts, write, read, cards } = fixture(t);
  await run('weekly', opts);
  const [{ id }] = cards();
  fs.rmSync(f('cards'), { recursive: true });
  write('meter-history.jsonl', { ts: now / 1000, seven_pct: 90 });
  await run('check', opts);
  assert.match(read('routing-status.md'), /<!-- check -->[\s\S]*ran out \(period\)/);
  write('items', { [id]: { status: 'answered', answer_option: 'B' } });
  for (const h of [1, 2]) await run('check', { ...opts, now: now + h * hour });
  assert.equal(read('routing-status.md').split(`${id}: No`).length, 2);
});

const FORBIDDEN = /meter|pace|reference|headless-main|projection|\bnull\b|\bNaN\b|\bundefined\b|\d{4}-\d\d-\d\dT/i;   // the report's words never reach a card
test('a provider paragraph says only what is known, in both languages', t => {
  const since = Date.parse('2026-12-18T12:00Z'), span = { since, closed: false };
  const block = (pace = {}, events = [], users = []) => ({ pace: { reset: '2026-12-25T12:00:00.000Z', meter: null, projected: null, day: null, ...pace }, limit_events: events, users });
  const users = ['alpha', 'beta', 'gamma', 'delta'].map((project, k) => ({ project, tokens: { input: 40 - 10 * k, output: 0, cache_write: 0 } }));
  const limits = [{ window: '5h' }, { window: '5h' }, { window: 'period' }];
  const said = {
    en: [
      ['claude', block(), 'Claude: how much is left is not known. It resets on Friday, 25 December at 13:00.'],
      ['claude', block({ meter: 31.4, projected: 44.49, day: 24 }), 'Claude: 31% of the weekly allowance is used. It is expected to reach 44% by the reset. At this rate it lasts until the reset. It resets on Friday, 25 December at 13:00.'],
      ['glm', block({ meter: 60, projected: 150.2, day: 3 }), 'GLM: 60% of the weekly allowance is used. It is expected to reach 150% by the reset. At this rate it runs out on day 3 of the period (Sunday, 20 December), before the reset. It resets on Friday, 25 December at 13:00.'],
      ['gpt', block({ meter: 90 }, limits, users), 'GPT: 90% of the weekly allowance is used. It hit the 5-hour limit 2 times. The weekly allowance already ran out. It resets on Friday, 25 December at 13:00. Most used by: alpha, beta, gamma.'],
      ['gpt', block({ projected: 120, day: 2 }, [{ window: 'period' }]), 'GPT: how much is left is not known. It is expected to reach 120% by the reset. The weekly allowance already ran out. It resets on Friday, 25 December at 13:00.'],
    ],
    hu: [
      ['claude', block(), 'Claude: nem ismert, mennyi keret maradt. A keret újra teljes lesz péntek, december 25., 13:00-kor.'],
      ['claude', block({ meter: 31.4, projected: 44.49, day: 24 }), 'Claude: a heti keret 31%-a fogyott el. Visszaálláskor várhatóan 44% lesz. Ezzel a tempóval kitart a visszaállásig. A keret újra teljes lesz péntek, december 25., 13:00-kor.'],
      ['glm', block({ meter: 60, projected: 150.2, day: 3 }), 'GLM: a heti keret 60%-a fogyott el. Visszaálláskor várhatóan 150% lesz. Ezzel a tempóval a 3. napon (vasárnap, december 20.) elfogy, a visszaállás előtt. A keret újra teljes lesz péntek, december 25., 13:00-kor.'],
      ['gpt', block({ meter: 90 }, limits, users), 'GPT: a heti keret 90%-a fogyott el. 2 alkalommal érte el az 5 órás limitet. A heti keret már elfogyott. A keret újra teljes lesz péntek, december 25., 13:00-kor. Legtöbbet használt projektek: alpha, beta, gamma.'],
      ['gpt', block({ projected: 120, day: 2 }, [{ window: 'period' }]), 'GPT: nem ismert, mennyi keret maradt. Visszaálláskor várhatóan 120% lesz. A heti keret már elfogyott. A keret újra teljes lesz péntek, december 25., 13:00-kor.'],
    ],
  };
  for (const language of ['en', 'hu']) for (const [p, b, text] of said[language]) {
    const out = providerText({ card_language: language }, p, b, span);
    assert.equal(out, text, `${language} ${p}`);
    assert.doesNotMatch(out, FORBIDDEN, `${language} ${p}`);
  }
  // A period that is over has a past reset; a provider without a display name keeps its key; any other language is English.
  assert.equal(providerText({ card_language: 'en' }, 'glm', block(), { since, closed: true }), 'GLM: how much is left is not known. It reset on Friday, 25 December at 13:00.');
  assert.equal(providerText({ card_language: 'fr' }, 'kimi', block(), span), 'kimi: how much is left is not known. It resets on Friday, 25 December at 13:00.');
});

const ASSESSMENT = 'Usage is low. Nothing ran out. Keep routing unchanged?';
// A week with something to say: Claude's percentage known and slow, a GLM reading known and then heavy use, GPT
// unknown, a 5-hour limit hit, a week that ran out and two projects. Ends with the week's card written a second time.
async function week(t, language) {
  const fx = fixture(t), { f, opts, write, cards } = fx, log = f('projects/week.jsonl');
  t.mock.method(os, 'hostname', () => host);
  await stores(fx, 200);
  write('balance.json', { ...balance.config(), card_language: language, measure_start: new Date(now - 12 * hour).toISOString() });
  const save = rows => fs.writeFileSync(log, rows.map(r => JSON.stringify(r)).join('\n'));
  const used = [-120, -60, -30].map((m, k) => record(now, m, ['alpha', 'beta', 'alpha'][k], 400 - 100 * k));
  const hits = [record(now, -20, 'alpha', 0, FIVE), record(now, -10, 'alpha', 0, WEEK)];
  save([...used, ...hits]);
  fs.writeFileSync(f('meter-history.jsonl'), [[-8, 30], [-1, 31]].map(([h, pct]) => JSON.stringify({ ts: (now + h * hour) / 1000, seven_pct: pct })).join('\n'));
  opts.runner = async (...argv) => { opts.prompt = argv[1].at(-1); return { stdout: ASSESSMENT }; };
  await run('weekly', opts);                                   // the first card of the week: no reading yet
  write('items', { [cards()[0].id]: { status: 'answered', answer: 'glm 40', answered_at: now + hour } });
  await run('weekly', { ...opts, now: now + hour });           // stores the reading
  save([...used, ...hits, record(now, 90, 'alpha', 30000)]);
  write('balance-state.json', { warnings: {}, questions: {}, pending: {} });
  await run('weekly', { ...opts, now: now + 2 * hour });
  return fx;
}
test('cards a person understands, in the card language; answers given on them still parse', async t => {
  const said = {
    en: {
      title: 'Weekly usage summary', options: ['Yes, I agree (only noted)', 'No (only noted)'], why: 'The answer is only written down; nothing changes by itself.',
      intro: 'This is the weekly usage summary. It only reports: nothing was changed.',
      claude: 'Claude: 31% of the weekly allowance is used. It is expected to reach 44% by the reset. At this rate it lasts until the reset. It resets on Friday, 25 December at 13:00.',
      gpt: 'GPT: how much is left is not known. It resets on Monday, 21 December at 22:40.',
      gptLater: 'GPT: 90% of the weekly allowance is used. It resets on Monday, 21 December at 22:40.',   // after the answered reading
      glm: ['GLM: 40% of the weekly allowance is used. It is expected to reach 330% by the reset. It hit the 5-hour limit 1 time. The weekly allowance already ran out. It resets on Monday, 21 December at 20:41.',
            'GLM: 40% of the weekly allowance is used. It hit the 5-hour limit 1 time. The weekly allowance already ran out. It resets on Monday, 21 December at 20:41.'],
      top: 'Most used by: alpha, beta.', missing: 'Data is missing from these computers: Windows, VM (Monday, 21 December). The real use may therefore be higher.',
      note: 'The answer is only written down: Yes or No switches nothing by itself, and answering is optional.',
      hint: "To add exact percentages, look up on the provider's own page how much of the weekly allowance is already used (glm, gpt), and write it in the answer like this: glm 40 gpt 90. The number is the percent of the weekly allowance already used.",
      warn: 'GLM: the weekly allowance may run out', info: 'This is information only; no answer is needed.',
    },
    hu: {
      title: 'Heti használati összesítő', options: ['Igen, egyetértek (csak feljegyzem)', 'Nem (csak feljegyzem)'], why: 'A választ csak feljegyezzük; magától semmi nem változik.',
      intro: 'Ez a heti használati összesítő. Csak beszámol, semmit nem változtat.',
      claude: 'Claude: a heti keret 31%-a fogyott el. Visszaálláskor várhatóan 44% lesz. Ezzel a tempóval kitart a visszaállásig. A keret újra teljes lesz péntek, december 25., 13:00-kor.',
      gpt: 'GPT: nem ismert, mennyi keret maradt. A keret újra teljes lesz hétfő, december 21., 22:40-kor.',
      gptLater: 'GPT: a heti keret 90%-a fogyott el. A keret újra teljes lesz hétfő, december 21., 22:40-kor.',
      glm: ['GLM: a heti keret 40%-a fogyott el. Visszaálláskor várhatóan 330% lesz. 1 alkalommal érte el az 5 órás limitet. A heti keret már elfogyott. A keret újra teljes lesz hétfő, december 21., 20:41-kor.',
            'GLM: a heti keret 40%-a fogyott el. 1 alkalommal érte el az 5 órás limitet. A heti keret már elfogyott. A keret újra teljes lesz hétfő, december 21., 20:41-kor.'],
      top: 'Legtöbbet használt projektek: alpha, beta.', missing: 'Hiányzik az adat ezekről a gépekről: Windows, VM (hétfő, december 21.). A valós használat ezért magasabb lehet.',
      note: 'A választ csak feljegyezzük: az Igen vagy Nem magától semmit nem kapcsol át, válaszolni nem kötelező.',
      hint: 'Ha pontos százalékokat is megadna, a szolgáltató saját oldalán nézze meg, a heti keret mennyi fogyott el (glm, gpt), és írja a válaszba így: glm 40 gpt 90. A szám a már felhasznált heti keret százaléka.',
      warn: 'GLM: elfogyhat a heti keret', info: 'Ez csak tájékoztatás, válasz nem kell.',
    },
  };
  const words = c => [c.title, c.question, c.why, ...c.options.map(o => o.text)].join('\n');
  for (const [language, T] of [['en', said.en], ['hu', said.hu], ['fr', said.en]]) {   // any other value is English
    const { f, opts, write, read, cards } = await week(t, language), label = `${language}: `;
    const c = cards()[0], parts = c.question.split('\n\n'), status = read('routing-status.md');
    assert.equal(c.title, T.title, label); assert.equal(c.why, T.why, label); assert.equal(c.kind, 'question');
    assert.deepEqual(c.options.map(o => [o.letter, o.text]), [['A', T.options[0]], ['B', T.options[1]]], label);
    assert.deepEqual([c.recommended, c.blocking, c.source.label], ['B', false, 'routing-balance']);
    // In this order: what it is, Claude, GPT, GLM, the assessment, what an answer does, how to give percentages.
    assert.deepEqual(parts.map((p, i) => (i === 1 ? p.split('\n') : p)), [T.intro, [T.claude, T.gpt, T.glm[0] + ' ' + T.top], ASSESSMENT, T.note, T.hint], label);
    assert.doesNotMatch(words(c), FORBIDDEN, label);
    for (const [p, text] of [['glm', T.glm[0]], ['claude', T.claude]]) {   // the percentages are the technical report's own
      const pace = Math.round(status.match(new RegExp(`## ${p}[\\s\\S]*?Pace: ([\\d.]+)%`))[1]);
      assert.ok(text.includes(`${pace}%`), `${label}${p} ${pace}%`);
    }
    assert.match(opts.prompt, language === 'hu' ? /Írj magyarul\./ : /Write in English\./, label + 'assessment language');
    // An answer on the new card: the option text of the card language, percentages in the documented form.
    write('items', { [c.id]: { status: 'answered', answer: `${T.options[0]} glm 40 gpt 90` } });
    await run('check', { ...opts, now: now + 3 * hour });
    assert.ok(read('routing-status.md').includes(`\n${c.id}: Yes\n`), label + 'decision');
    assert.ok(JSON.parse(read('meter-readings.json')).some(r => r.provider === 'gpt' && r.pct === 90), label + 'reading');
    const warning = cards().find(x => x.id !== c.id);
    assert.deepEqual([warning.kind, warning.title, warning.why], ['info', T.warn, T.info], label + 'warning');
    assert.ok(warning.question.endsWith(T.top) && !FORBIDDEN.test(words(warning)), label + 'warning body');
    // A computer's data missing (the Windows store, today's VM day): said in words, and nothing is projected for GLM then.
    fs.rmdirSync(f('extra'));
    fs.rmSync(path.join(f('balance'), '.sync-' + host, Buffer.from('source').toString('hex')), { recursive: true, force: true });
    write('balance-state.json', { warnings: {}, questions: {}, pending: {} });
    await run('weekly', { ...opts, now: now + 4 * hour });
    const again = cards().find(x => x.id === c.id).question.split('\n\n');
    assert.deepEqual(again.slice(0, 3), [T.intro, [T.claude, T.gptLater, T.glm[1] + ' ' + T.top].join('\n'), T.missing], label + 'missing');
  }
});

const six = 'One. Two. Three. Four! Five. Six.\nKeep routing unchanged?';
for (const [label, runner, expected] of [
  ['six sentences', async () => ({ stdout: six }), six],
  ['nine sentences', async () => ({ stdout: 'More. More. More. ' + six }), 'assessment unavailable (format: 9 sentences)'],
  ['misplaced question', async () => ({ stdout: 'One. Two. Keep it? More.' }), 'assessment unavailable (format: question)'],
  ['empty', async () => ({ stdout: '  ' }), 'assessment unavailable (empty)'],
  ['timeout', async () => { throw { killed: true, signal: 'SIGKILL' }; }, 'assessment unavailable (timeout)'],
  ['CLI error', async () => { throw Error('private details'); }, 'assessment unavailable (cli failed)'],
]) {
  test(`weekly assessment: ${label}`, async t => {
    const { opts, read } = fixture(t);
    await run('weekly', { ...opts, runner });
    const status = read('routing-status.md');
    assert.ok(status.includes(`\n${expected}\n`));
    assert.doesNotMatch(status, /private details/);
  });
}
