'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { scan, scanWindows } = require('./balance-scan');
const defaults = require('./balance-defaults.json');
const HOUR = 3600000, DAY = 24 * HOUR, MIN_CLAUDE_SPAN_MS = 6 * HOUR;
const dir = () => process.env.BAJZI_METER_DIR || path.join(os.homedir(), '.claude', 'bajzi');
const file = name => path.join(dir(), name);
function read(name, fallback) {
  try { return fs.readFileSync(file(name), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
function config() {
  const local = JSON.parse(read('balance.json', '{}'));
  const schedule = {};
  for (const [p, rule] of Object.entries(defaults.schedule)) schedule[p] = { ...rule, ...local.schedule?.[p] };
  return { ...defaults, ...local, schedule, start_readings: { ...defaults.start_readings, ...local.start_readings } };
}
const roots = cfg => [process.env.CC_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects'), ...cfg.extra_roots];
const size = t => t.input + t.output + t.cache_write;

// Do calendar arithmetic on wall-clock fields, then resolve each boundary separately in the configured zone.
function period(provider, now, cfg = config(), meterReset = null) {
  const rule = cfg.schedule[provider];
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: cfg.zone, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' });
  function wall(t) {
    const v = Object.fromEntries(fmt.formatToParts(t).map(x => [x.type, +x.value]));
    return Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second);
  }
  function instant(w) {
    let t = w;
    for (let i = 0; i < 3; i++) t += w - wall(t);
    return t;
  }
  if (meterReset > now) return { start: instant(wall(meterReset) - 7 * DAY), end: meterReset };
  const local = wall(now), d = new Date(local);
  if (rule.monthly_end) {
    const day = new Date(rule.monthly_end).getUTCDate();
    const boundary = offset => instant(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, day));
    const n = now < boundary(0) ? 0 : 1;
    return { start: boundary(n - 1), end: boundary(n) };
  }
  const [h, m] = rule.time.split(':').map(Number);
  let w = d.setUTCHours(h, m, 0, 0) + (rule.weekday - d.getUTCDay()) * DAY;
  if (w > local) w -= 7 * DAY;
  return { start: instant(w), end: instant(w + 7 * DAY) };
}
function history(now) {
  const rows = [];
  for (const line of read('meter-history.jsonl', '').split('\n')) {
    if (!line) continue;
    try {
      const s = JSON.parse(line), at = s.ts * 1000, reset = s.seven_reset * 1000;
      if (at <= now && (!reset || reset > now)) rows.push({ at, pct: s.seven_pct, reset });
    } catch { /* incomplete append */ }
  }
  return rows.sort((a, b) => a.at - b.at);
}
const readings = () => JSON.parse(read('meter-readings.json', '[]'));
function baseline(cfg, p, start) {
  const at = Date.parse(cfg.measure_start);
  return at > start ? { at, pct: cfg.start_readings[p] ?? 0 } : { at: start, pct: 0 };
}
// A job shares its validated cache snapshot across answers and reports. Standalone
// commands read the same cache, never initiating a pull or using a secondary's local totals.
async function account(cfg, now) {
  if (cfg.primary_host && cfg.primary_host === os.hostname()) return require('./balance-sync').merge({ now });
}
function missingStores(cfg, data, merged, since, until) {
  const missing = data.missing_indices.map(i => ['WSL', 'Windows'][i] || `extra_roots[${i - 1}]`);
  if (!cfg.extra_roots.length) missing.push('Windows');
  for (let t = Math.floor(since / DAY) * DAY; t < until; t += DAY) {
    const date = new Date(t).toISOString().slice(0, 10);
    if (!merged?.vmDates.has(date)) { missing.push(`VM since ${date}`); break; }
  }
  return missing;
}
// One walk of the live roots for several [since, until) windows: result i is the scan accountScan starts from.
const accountScans = (cfg, windows) => scanWindows({ roots: roots(cfg), windows: windows.map(({ since, until }) => ({ since, until, measure_start: Date.parse(cfg.measure_start) })) });
// Live roots replace the primary snapshot. Remote usage is hourly; event timestamps are exact. `scanned` is a ready
// scan of the same window (from accountScans); without it the window is scanned here. The result is this call's own:
// remote days are added into it.
async function accountScan(cfg, merged, since, until, scanned) {
  const start = Date.parse(cfg.measure_start);
  const data = scanned || await scan({ roots: roots(cfg), since, until, measure_start: start });
  for (const day of merged?.days || []) {
    if (day.host === cfg.primary_host) continue;
    for (const { hour, providers } of day.buckets) {
      const at = Date.parse(hour);
      if (at >= until || at + HOUR <= since) continue;
      for (const [p, r] of Object.entries(providers)) {
        const b = data.providers[p];
        for (const key of ['limit_events', 'refusals']) {
          b[key].push(...r[key].filter(e => Date.parse(e.ts) >= since && Date.parse(e.ts) < until));
        }
        // The first measured hour is already split at measure_start by the remote scanner.
        if (at + HOUR > start && (at >= since || since <= start)) {
          b.measured.msgs += r.measured.msgs;
          for (const key of Object.keys(b.tokens)) b.measured.tokens[key] += r.measured.tokens[key];
        }
        if (at < since) continue;
        b.msgs += r.msgs;
        for (const key of Object.keys(b.tokens)) b.tokens[key] += r.tokens[key];
        b.users.push(...r.users);
        for (const [model, n] of Object.entries(r.models)) {
          const count = Object.hasOwn(b.models, model) ? b.models[model] : 0;
          // Define an own property so a model id like __proto__ cannot change the prototype.
          Object.defineProperty(b.models, model, { value: count + n, writable: true, enumerable: true, configurable: true });
        }
      }
    }
  }
  return data;
}
async function recordReading(provider, pct, at = Date.now(), asked = at, merged) {
  const cfg = config();
  if (!Object.hasOwn(cfg.schedule, provider) || !Number.isFinite(pct) || pct < 0 || pct > 100 ||
      !Number.isFinite(at) || !Number.isFinite(asked) || asked > at) throw new Error('invalid provider, percentage or reading time');
  const reset = provider === 'claude' && history(at).filter(s => s.reset).at(-1)?.reset;
  const { start } = period(provider, at, cfg, reset);
  if (asked < start) return 'reading dropped: reset between question and answer';
  const rows = readings(), last = rows.filter(r => r.provider === provider).at(-1);
  const base = baseline(cfg, provider, start);
  if (at < base.at || last?.at >= at) throw new Error('reading predates measurement or is not newer than the last reading');
  const prev = last?.at >= base.at ? last : base;
  const delta = pct - prev.pct;
  let reference = null, missing = [];
  if (delta >= 5) {
    merged ??= await account(cfg, at);
    const data = await accountScan(cfg, merged, prev.at, at);
    missing = missingStores(cfg, data, merged, prev.at, at);
    if (!missing.length) reference = size(data.providers[provider].measured.tokens) / delta || null;
  }
  const row = { provider, at, pct, asked, reference };
  if (missing.length) row.missing = missing;
  rows.push(row);
  fs.mkdirSync(dir(), { recursive: true });
  const tmp = file(`meter-readings.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(rows, null, 2) + '\n');
  fs.renameSync(tmp, file('meter-readings.json'));
  return `${provider} ${pct}% saved: ` + (reference ? `${reference} tokens per point` :
    delta < 5 ? 'reading too small for a reference yet' : missing.length ? `no reference; missing ${missing.join(', ')}` : 'no reference yet');
}

// Least squares on elapsed milliseconds, centered to avoid cancellation at epoch scale.
function fit(samples) {
  if (!samples.length || samples.at(-1).at - samples[0].at < MIN_CLAUDE_SPAN_MS) return null;
  const mean = key => samples.reduce((sum, s) => sum + s[key], 0) / samples.length;
  const at = mean('at'), pct = mean('pct');
  let xy = 0, xx = 0;
  for (const s of samples) { xy += (s.at - at) * (s.pct - pct); xx += (s.at - at) ** 2; }
  return { at, pct, rate: Math.max(0, xy / xx) };
}
async function report({ since, until, cfg = config(), merged, scanned }) {
  const now = until == null ? Date.now() : +new Date(until);
  since = +new Date(since);
  merged ??= await account(cfg, now);
  const data = await accountScan(cfg, merged, since, now, scanned);
  const samples = history(now), rows = readings().filter(r => r.at <= now && r.at >= Date.parse(cfg.measure_start));
  for (const p of Object.keys(cfg.schedule)) {
    const block = data.providers[p], claude = p === 'claude';
    const reset = claude && samples.filter(s => s.reset).at(-1)?.reset;
    const { start, end } = period(p, now, cfg, reset);
    const base = baseline(cfg, p, start), own = rows.filter(r => r.provider === p);
    const points = samples.filter(s => s.at >= base.at && Number.isFinite(s.pct) && (!s.reset || s.reset === end));
    const last = own.filter(r => r.at >= base.at).at(-1);
    const meter = claude && points.length && (!last || points.at(-1).at >= last.at) ? points.at(-1) : last;
    const from = Math.max(since, base.at);
    const missing = missingStores(cfg, data, merged, from, now);
    const reference = own.filter(r => r.reference > 0).at(-1)?.reference;
    let line = claude ? fit(points) : null;
    if (!claude && reference && !missing.length && from < now) {
      // A short display window must not force a second, whole-period transcript walk.
      const measured = from === Math.max(since, Date.parse(cfg.measure_start)) ? block : (await accountScan(cfg, merged, from, now)).providers[p];
      const rate = size(measured.measured.tokens) / reference / (now - from);
      line = { ...(last || base), rate };
    }
    const projected = line ? line.pct + line.rate * (end - line.at) : null;
    const day = line?.rate > 0 ? Math.max(1, Math.ceil((line.at - start + (100 - line.pct) / line.rate) / DAY)) : null;
    // When the line reaches 100%, kept only when that is ahead of the reset. A week is 167 to 169 hours long, so this,
    // not the day number, says whether the allowance runs out before the reset.
    const out = line && line.rate > 0 ? line.at + (100 - line.pct) / line.rate : null;
    const ranOut = block.limit_events.some(e => e.window === 'period') || meter?.pct >= cfg.warn_at;
    block.pace = { reset: new Date(end).toISOString(), meter: meter?.pct ?? null, reference: reference ?? null,
      projected, day, runs_out_at: out !== null && out <= end ? new Date(out).toISOString() : null, ran_out: ranOut, warn: ranOut || (projected !== null && projected >= cfg.warn_at) };
    const gaps = [...new Set([...missing, ...(last?.missing || [])])];
    if (gaps.length) block.pace.missing = gaps;
  }
  return data;
}
function format(data) {
  const lines = ['providers (input/output/cache_write/cache_read)' + (data.missing_roots ? ` missing roots: ${data.missing_roots}` : '')];
  for (const [p, b] of Object.entries(data.providers)) {
    const a = b.pace, t = b.tokens;
    if (!a && !b.msgs && !b.limit_events.length && !b.refusals.length) continue;
    const parts = [`${p}: ${b.msgs} messages, ${t.input}/${t.output}/${t.cache_write}/${t.cache_read} tokens`];
    const short = b.limit_events.filter(e => e.window === '5h').length;
    if (short) parts.push(`hit its 5-hour limit ${short} times (5h)`);
    if (!a && b.limit_events.some(e => e.window === 'period')) parts.push('ran out (period)');
    if (b.limit_events.some(e => e.window === 'unknown')) parts.push('unknown limit window');
    if (a?.ran_out) parts.push('ran out (period)');
    if (a?.meter != null) parts.push(`meter ${a.meter}%`);
    if (a?.projected != null) parts.push(`pace ${a.projected.toFixed(1)}% at reset`);
    else if (a) parts.push(a.reference ? 'no projection yet' : 'no reference yet');
    if (a?.missing) parts.push(`missing ${a.missing.join(', ')}`);
    if (a?.day) parts.push(`runs out on day ${a.day}`);
    if (a?.warn) parts.push('WARNING');
    lines.push(parts.join('; '));
  }
  return lines.join('\n');
}
module.exports = { MIN_CLAUDE_SPAN_MS, config, roots, period, recordReading, accountScans, report, format };
