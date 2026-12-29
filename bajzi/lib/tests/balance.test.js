'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const B = require('../balance');
const start = Date.parse('2026-12-14T21:43Z'), hour = 3600000;
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'balance-'));
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(projects);
  const extra = path.join(dir, 'extra');
  fs.mkdirSync(extra);
  t.mock.method(os, 'hostname', () => 'primary');
  fs.writeFileSync(path.join(dir, 'balance.json'), JSON.stringify({ primary_host: 'primary', extra_roots: [extra], pull_hosts: ['source'] }));
  const cache = path.join(dir, 'balance', '.sync-primary', Buffer.from('source').toString('hex'));
  fs.mkdirSync(cache, { recursive: true });
  for (const date of ['2026-12-14', '2026-12-15', '2026-12-21']) {
    fs.writeFileSync(path.join(cache, date + '.json'), JSON.stringify({ host: 'remote', date, final: true, missing: [], buckets: [] }));
  }
  for (const [k, v] of Object.entries({ BAJZI_METER_DIR: dir, CC_PROJECTS_DIR: projects })) {
    const old = process.env[k]; process.env[k] = v;
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const append = (f, obj) => fs.appendFileSync(f, JSON.stringify(obj) + '\n');
  const log = path.join(projects, 'test.jsonl');
  return {
    sample: (at, pct, reset = Date.parse('2026-12-18T14:00Z') / 1000) => append(path.join(dir, 'meter-history.jsonl'), { ts: at / 1000, seven_pct: pct, seven_reset: reset }),
    usage(at, error = false, model = 'glm-5.4') {
      append(log, { type: 'assistant', timestamp: new Date(at).toISOString(), isApiErrorMessage: error,
        message: { model, content: [{ type: 'text', text: error ? '[1308][Usage limit reached for 5 hour.][abcdef]' : '' }],
          usage: { input_tokens: 80, output_tokens: 10, cache_creation_input_tokens: 10, cache_read_input_tokens: 999 } } });
      fs.utimesSync(log, new Date(at), new Date(at));
    },
    report: (until, since = start) => B.report({ since, until }),
  };
}
test('Budapest weekly boundaries across the March DST change', t => {
  fixture(t);
  assert.deepEqual(B.period('glm', Date.parse('2027-03-28T15:00Z')), {
    start: Date.parse('2027-03-22T19:41Z'), end: Date.parse('2027-03-29T18:41Z') });
});
test('week one: Claude fit and reset override, two uncalibrated providers, 5h is not period', async t => {
  const f = fixture(t);
  f.sample(start, 11); f.sample(start + 8 * hour, 23); f.usage(start + hour, true);
  const data = await f.report(start + 9 * hour), text = B.format(data);
  assert.equal(data.providers.claude.pace.reset, '2026-12-18T14:00:00.000Z');
  assert.match(text, /claude:.*pace .*runs out on day/);
  for (const p of ['glm', 'gpt']) assert.match(text, new RegExp(p + ':.*no reference yet'));
  assert.match(text, /glm:.*5h/); assert.doesNotMatch(text, /ran out/);
  assert.equal(data.providers.glm.pace.warn, false);
});
test('no Claude projection or warning until the samples span the minimum time; the meter >= warn_at rule still fires', async t => {
  const f = fixture(t), end = start + B.MIN_CLAUDE_SPAN_MS;
  f.sample(start, 11); f.sample(end - 2000, 89);
  const pace = async () => (await f.report(end + hour)).providers.claude.pace;
  assert.equal((await pace()).projected, null); assert.equal((await pace()).warn, false);
  f.sample(end - 1000, 90); assert.equal((await pace()).warn, true); assert.equal((await pace()).projected, null);
  f.sample(end, 91); assert.ok((await pace()).projected > 100);
});
test('four points are insufficient; five calibrate from the last reading without cache reads', async t => {
  const f = fixture(t);
  f.usage(start + hour);
  assert.match(await B.recordReading('glm', 5, start + 2 * hour), /too small/);
  f.usage(start + 3 * hour);
  await B.recordReading('glm', 10, start + 4 * hour);
  const data = await f.report(start + 4 * hour);
  assert.equal(data.providers.glm.pace.reference, 20);
  assert.match(B.format(data), /glm:.*pace .*runs out on day/);
});
test("a reading in a new period uses period start = 0% as its baseline, and last period's reference still gives a pace line", async t => {
  const f = fixture(t), next = Date.parse('2026-12-21T19:41Z');
  f.usage(start + hour); await B.recordReading('glm', 6, start + 2 * hour);
  f.usage(next + hour);
  const data = await f.report(next + 2 * hour, next);
  assert.equal(data.providers.glm.pace.projected, 420);
  assert.match(B.format(data), /glm:.*runs out on day 2/);
  await B.recordReading('glm', 10, next + 2 * hour);
  assert.equal((await f.report(next + 3 * hour)).providers.glm.pace.reference, 10);
});

test('missing stores suppress the projection but not the reference', () => {
  const glm = { msgs: 0, tokens: { input: 0, output: 0, cache_write: 0, cache_read: 0 }, limit_events: [],
    pace: { reference: 20, projected: null, missing: ['remote'] } };
  const text = B.format({ providers: { glm } });
  assert.match(text, /no projection yet/);
  assert.doesNotMatch(text, /no reference yet/);
});

test('runs_out_at is the moment the line reaches 100%, on the clock-change week too; null without a run-out ahead', async t => {
  const f = fixture(t), friday = Date.parse('2027-03-26T12:00Z'), end = Date.parse('2027-04-02T11:00Z');   // 167 hours
  // 0.16 points an hour from 75.3: the line is at 75.78 four hours in and reaches 100 about 151 hours later, day 7.
  f.sample(friday + hour, 75.3, end / 1000); f.sample(friday + 7 * hour, 76.26, end / 1000);
  const pace = (await B.report({ since: friday, until: friday + 8 * hour })).providers.claude.pace;
  const out = Date.parse(pace.runs_out_at);
  assert.deepEqual([pace.day, out > friday + 6 * 24 * hour, out < end, pace.projected > 100, pace.ran_out], [7, true, true, true, false]);
  assert.ok(Math.abs(pace.projected - (75.78 + 0.16 * (end - friday - 4 * hour) / hour)) < 0.01);
  // No GLM reference yet: no line, so nothing to run out.
  f.usage(start + hour);
  // Claude's slower line reaches 100 only after the reset.
  f.sample(start, 11); f.sample(start + 8 * hour, 12);
  const { claude, glm } = (await f.report(start + 9 * hour)).providers;
  assert.equal(glm.msgs, 1);
  assert.equal(glm.pace.runs_out_at, null);
  assert.ok(claude.pace.projected > 12 && claude.pace.projected < 100);
  assert.equal(claude.pace.runs_out_at, null);
});
test('a report given a ready scan of its window equals one that scans the window itself', async t => {
  const f = fixture(t), cfg = B.config(), scan = (w) => require('../balance-scan').scan({ roots: B.roots(cfg), ...w, measure_start: cfg.measure_start });
  f.usage(start + hour); f.usage(start + 3 * hour, true);
  const windows = await B.accountScans(cfg, [{ since: start, until: start + 4 * hour }, { since: start + 2 * hour, until: null }]);
  assert.deepEqual(windows, await Promise.all([{ since: start, until: start + 4 * hour }, { since: start + 2 * hour }].map(scan)));
  assert.deepEqual(windows.map(w => w.files), [1, 1]);
  const data = await B.report({ since: start, until: start + 4 * hour, scanned: windows[0] });
  assert.deepEqual(data.providers, (await f.report(start + 4 * hour)).providers);
});

test('historical usage still renders without a schedule, projection or warning', async t => {
  const f = fixture(t); f.usage(start + hour, false, 'kimi-k3');
  const data = await f.report(start + 2 * hour);
  assert.equal(data.providers.kimi.pace, undefined);
  assert.match(B.format(data), /^kimi: 1 messages, [\d/]+ tokens$/m);
});
