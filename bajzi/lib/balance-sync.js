'use strict';
// Only locally produced days live at the top level of balance/. Nothing pulled is re-exported.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { config, roots } = require('./balance');
const { scanWindows, PROVIDERS } = require('./balance-scan');

const HOUR = 3600000, DAY = 24 * HOUR, MAX_BYTES = 1024 * 1024, MAX_FILES = 64;
const dir = () => path.join(process.env.BAJZI_METER_DIR || path.join(os.homedir(), '.claude', 'bajzi'), 'balance');
const iso = t => new Date(t).toISOString();
const dateOf = t => iso(t).slice(0, 10);
const validHost = h => typeof h === 'string' && h.length <= 120 && /^[A-Za-z0-9._-]+$/.test(h) &&
  !h.startsWith('-') && !/^\.*$/.test(h) && !/^(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+))*\.?$/i.test(h);
const stateDir = host => path.join(dir(), `.sync-${host}`);
const marker = (host, now) => path.join(stateDir(host), dateOf(now) + '.started');
const finished = (host, now) => path.join(stateDir(host), dateOf(now) + '.done');
const mkdir = d => fs.mkdirSync(d, { recursive: true, mode: 0o700 });
function atomic(file, data) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

// Project scanner output and untrusted input onto the same closed set of fields.
function check(ok) { if (!ok) throw new Error('invalid summary'); }
function count(n) { check(Number.isSafeInteger(n) && n >= 0); return n; }
function usage(row) {
  const t = row.tokens;
  return { msgs: count(row.msgs), tokens: { input: count(t.input), output: count(t.output),
    cache_read: count(t.cache_read), cache_write: count(t.cache_write) } };
}
const id = s => typeof s === 'string' && (/^[\w.,:@+\[\]-]{1,256}$/.test(s) || s === '(none)');
function project(s) {
  check(typeof s === 'string' && s.length > 0 && s.length <= 255 && !/[\\/\x00-\x1f\x7f]/.test(s));
  return s;
}
const kinds = ['sub-agent', 'night-run', 'amy', 'interactive-main', 'headless-main', 'unknown'];
function block(p, b, hour) {
  check(b.models && typeof b.models === 'object' && !Array.isArray(b.models));
  const models = Object.entries(b.models).map(([m, n]) => [id(m) ? m : '(none)', count(n)]);
  const users = b.users.map(u => {
    const kind = u.kind === 'watcher' ? 'headless-main' : u.kind; // cached older summaries
    check(kinds.includes(kind));
    return { kind, agent_type: id(u.agent_type) ? u.agent_type : null, project: project(u.project), ...usage(u) };
  });
  function event(e) {
    const t = Date.parse(e.ts);
    check(iso(t) === e.ts && t >= hour && t < hour + HOUR && e.provider === p);
    return { ts: e.ts, provider: p, project: project(e.project) };
  }
  const limit_events = b.limit_events.map(e => {
    check(['5h', 'period', 'unknown'].includes(e.window) && (e.reset_at === null || iso(e.reset_at) === e.reset_at));
    return { ...event(e), window: e.window, reset_at: e.reset_at, warn: e.window !== '5h' };
  });
  const refusals = b.refusals.map(e => {
    check(['plan', 'rate'].includes(e.reason));
    return { ...event(e), reason: e.reason };
  });
  return { ...usage(b), measured: usage(b.measured), models: Object.fromEntries(models), users, limit_events, refusals };
}

// The day file of [start, end) from its hours' scan results, one per UTC hour from `start`: a bucket per nonempty hour,
// so a reset or reading can split a day at hour granularity.
function dayFile(host, start, end, missing, datas) {
  const buckets = [];
  datas.forEach((data, k) => {
    const hour = start + k * HOUR, providers = {};
    for (const p of PROVIDERS) {
      const b = data.providers[p];
      if (b.msgs || b.limit_events.length || b.refusals.length) providers[p] = block(p, b, hour);
    }
    if (Object.keys(providers).length) buckets.push({ hour: iso(hour), providers });
  });
  return { host, date: dateOf(start), final: end === start + DAY, missing, buckets };
}

// [a, b) cut into UTC hours; the last one may be shorter.
const hours = (a, b) => Array.from({ length: Math.ceil((b - a) / HOUR) }, (_, k) => ({ since: a + k * HOUR, until: Math.min(b, a + (k + 1) * HOUR) }));

// A job still running this long ends the whole process with a failure, so that no job holds the run lock or a day
// claim up to the hour after which another run takes them over. The reads are async: a timer that keeps nothing
// alive is enough, and a job that ends clears it. BAJZI_BALANCE_LIMIT_MS overrides the limit (tests).
const LIMIT_MS = Number(process.env.BAJZI_BALANCE_LIMIT_MS) > 0 ? Number(process.env.BAJZI_BALANCE_LIMIT_MS) : 20 * 60 * 1000;
const timeLimit = () => { const timer = setTimeout(() => process.exit(1), LIMIT_MS); timer.unref(); return () => clearTimeout(timer); };

// Exclusive claim of `lock`, a small file that holds the claim time. A claim less than an hour old is left alone: its
// process may still be running. An older one (that process died) is taken over: it is first moved aside under a name
// of this process, so that of two takers only one gets it, and put back untouched when it turns out to be a new claim
// that replaced the stale one in between. Returns the claim, the text written into the lock, with which `release` lets
// go of it; false when another job holds the lock.
function takeLock(lock) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const claim = String(Date.now());
    try { fs.writeFileSync(lock, claim, { flag: 'wx' }); return claim; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    try {
      const claim = fs.statSync(lock);
      if (attempt || Date.now() - claim.mtimeMs < HOUR) return false;
      const aside = `${lock}.${process.pid}.stale`;
      fs.renameSync(lock, aside);
      const moved = fs.statSync(aside), replaced = moved.ino !== claim.ino || moved.mtimeMs !== claim.mtimeMs;
      if (replaced) fs.renameSync(aside, lock); else fs.unlinkSync(aside);
      if (replaced) return false;
    } catch (err) { if (err.code !== 'ENOENT') throw err; }   // released in between: one more try
  }
  return false;
}
// Lets go of a claim, and only of that one: a lock that another job took over meanwhile holds another text and stays.
function release(lock, claim) {
  try { if (fs.readFileSync(lock, 'utf8') === claim) fs.unlinkSync(lock); } catch { /* already gone */ }
}

// A local day file that says it is final. One that cannot be read is not finished: it is written again.
function isFinal(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8'))?.final === true; } catch { return false; }
}

function parse(file, today) {
  const stat = fs.lstatSync(file);
  check(stat.isFile()); // in particular, never follow a link out of the landing directory
  if (stat.size > MAX_BYTES) throw new Error('size cap');
  const { host, date, final, missing, buckets } = JSON.parse(fs.readFileSync(file, 'utf8'));
  check(validHost(host) && typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) && dateOf(date) === date && date <= today);
  check(typeof final === 'boolean' && Array.isArray(buckets) && buckets.length <= 24);
  let prev = -1;
  const clean = buckets.map(({ hour, providers }) => {
    const t = Date.parse(hour);
    check(iso(t) === hour && dateOf(t) === date && t % HOUR === 0 && t > prev);
    prev = t;
    check(Object.keys(providers).length > 0);
    return { hour, providers: Object.fromEntries(Object.entries(providers).map(([p, b]) => {
      check(PROVIDERS.includes(p));
      return [p, block(p, b, t)];
    })) };
  });
  return { host, date, final, missing: missing.map(count), buckets: clean };
}

function files(folder, label, today, issues, accept) {
  if (!fs.existsSync(folder)) return;
  const names = fs.readdirSync(folder).sort().reverse(); // prefer recent daily files at the cap
  if (names.length > MAX_FILES) issues.push(`${label}: count cap, skipped ${names.length - MAX_FILES} files`);
  for (const name of names.slice(0, MAX_FILES)) {
    let day;
    try {
      check(name.endsWith('.json'));
      day = parse(path.join(folder, name), today);
    } catch (e) {
      issues.push(`${label}: skipped file (${e.message === 'size cap' ? 'size cap' : 'invalid summary'})`);
      continue;
    }
    accept(day);
  }
}

async function pull(alias, cache, exec, receive) {
  mkdir(cache);
  const target = fs.mkdtempSync(path.join(cache, '.incoming-'));
  try {
    const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', `${alias}:.claude/bajzi/balance/*.json`, target];
    await new Promise((resolve, reject) => exec('scp', args,
      { timeout: 60000, killSignal: 'SIGKILL', windowsHide: true, shell: false }, err => err ? reject(err) : resolve()));
    receive(target);
  } finally { fs.rmSync(target, { recursive: true, force: true }); }
}

// Read accepted history first, so even an offline alias retains its host claim. Fresh
// results replace one (inner host, UTC date) at a time; a failed transfer publishes nothing.
async function collect(host, today, cfg, exec) {
  const state = stateDir(host), status = path.join(state, 'status.json');
  let prior = {};
  try { prior = JSON.parse(fs.readFileSync(status, 'utf8')); } catch { /* first run */ }
  const issues = exec ? [] : prior.issues || [], missing = new Map(), days = new Map(), owners = new Map();
  const miss = (label, since = today) => missing.set(label, Object.hasOwn(prior.missing || {}, label) ? prior.missing[label] : since);
  const primary = host === cfg.primary_host;
  const put = day => days.set(`${day.host.toLowerCase()}:${day.date}`, day);
  if (fs.existsSync(dir())) for (const name of fs.readdirSync(dir())) {
    if (!name.startsWith(`${host}-`) || !name.endsWith('.json')) continue;
    try {
      const day = parse(path.join(dir(), name), today);
      check(day.host === host);
      put(day);
    } catch { issues.push(`${host}: skipped invalid local summary`); }
  }
  const local = days.get(`${host.toLowerCase()}:${today}`);
  if (!local || local.missing.includes(0)) miss(primary ? 'WSL' : host);
  if (primary && (!local || !cfg.extra_roots.length || local.missing.includes(1))) miss('Windows');
  for (const i of local?.missing || []) if (i > 1) miss(`extra_roots[${i - 1}]`);
  const aliases = primary && Array.isArray(cfg.pull_hosts) ? cfg.pull_hosts : [];
  if (primary && !Array.isArray(cfg.pull_hosts)) issues.push('skipped invalid pull_hosts list');
  if (primary && !validHost(aliases[0])) miss('VM');
  const sources = new Map();
  for (const alias of aliases) {
    if (!validHost(alias)) { issues.push('skipped invalid SSH alias'); miss('invalid alias'); continue; }
    const cache = path.join(state, Buffer.from(alias).toString('hex'));
    function accept(day, fresh) {
      const key = day.host.toLowerCase();
      if (key === host.toLowerCase()) { issues.push(`${alias}: skipped local host`); return; }
      if (owners.has(key) && owners.get(key) !== alias) { issues.push(`${alias}: skipped host claimed by another alias`); return; }
      owners.set(key, alias);
      if (fresh) atomic(path.join(cache, `${key}-${day.date}.json`), day);
      put(day);
      return true;
    }
    files(cache, alias, today, issues, day => accept(day, false));
    sources.set(alias, { cache, accept });
  }
  for (const [alias, { cache, accept }] of sources) {
    let latest = '';
    if (exec) {
      try {
        await pull(alias, cache, exec, target => files(target, alias, today, issues, day => {
          if (accept(day, true) && !day.missing.includes(0) && day.date > latest) latest = day.date;
        }));
      } catch { issues.push(`${alias}: pull failed`); }
    } else {
      for (const day of days.values()) {
        if (owners.get(day.host.toLowerCase()) === alias && !day.missing.includes(0) && day.date > latest) latest = day.date;
      }
    }
    if (latest !== today || (!exec && Object.hasOwn(prior.missing || {}, alias))) miss(alias, latest ? dateOf(Date.parse(latest) + DAY) : today);
  }
  if (exec) atomic(status, { date: today, issues, missing: Object.fromEntries(missing) });
  for (const [label, since] of missing) issues.push(`no data from ${label} since ${since}`);
  // Coverage is by configured source, not inner hostname. An optional pull cannot fill a VM gap.
  const vmDates = new Set();
  for (const day of days.values()) {
    if (owners.has(day.host.toLowerCase()) && owners.get(day.host.toLowerCase()) === aliases[0] &&
        !day.missing.includes(0) && (day.final || (day.date === today && !missing.has(aliases[0])))) vmDates.add(day.date);
  }
  return { vmDates, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date) || a.host.localeCompare(b.host)), issues };
}

function ready(cfg, host) {
  if (!validHost(cfg.primary_host)) { console.log('set primary_host in balance.json'); return false; }
  check(validHost(host));
  return true;
}
// A day is due until a run finished it. A claim less than an hour old is left alone: its run may still be going, or
// has died and is waited out. An older one is taken over by the next run, so no day's summary is lost.
function due(host = os.hostname(), now = Date.now()) {
  if (!ready(config(), host)) return false;
  if (fs.existsSync(finished(host, now))) return false;
  try { return Date.now() - fs.statSync(marker(host, now)).mtimeMs >= HOUR; }
  catch (e) { if (e.code !== 'ENOENT') throw e; return true; }
}
async function runDaily({ host = os.hostname(), now = Date.now(), exec = execFile } = {}) {
  const cfg = config();
  if (!ready(cfg, host)) return;
  const lock = path.join(path.dirname(dir()), 'balance-run.lock');   // the status jobs' run lock
  const claim = takeLock(lock);
  if (!claim) return;   // a status job runs: the day is left unclaimed, so it stays due
  const stop = timeLimit();
  try {
    mkdir(stateDir(host));
    if (!takeLock(marker(host, now)) || fs.existsSync(finished(host, now))) return;
    const today = dateOf(now), start = Date.parse(today), stores = roots(cfg), missing = [];
    for (const [i, root] of stores.entries()) {
      try {
        check(fs.statSync(root).isDirectory());
        fs.accessSync(root, fs.constants.R_OK | fs.constants.X_OK);
      } catch { missing.push(i); }
    }
    // Earlier local days that a run left unfinished (it died before writing them whole), at most a week back, are
    // finished in the same walk. A day without a file stays as it is.
    const open = [];
    for (let k = 7; k >= 2; k--) {
      const file = path.join(dir(), `${host}-${dateOf(start - k * DAY)}.json`);
      if (fs.existsSync(file) && !isFinal(file)) open.push({ file, start: start - k * DAY });
    }
    // One walk across ALL roots and all these days: a transcript copied between homes counts once, and is read once
    // however many hours hold its records.
    const days = [hours(start - DAY, start), hours(start, +now)];
    const datas = await scanWindows({ roots: stores, windows: [...open.map(d => hours(d.start, d.start + DAY)), ...days].flat().map((w) => ({ ...w, measure_start: cfg.measure_start })) });
    let at = 0;
    for (const d of open) {
      atomic(d.file, dayFile(host, d.start, d.start + DAY, missing, datas.slice(at, at + 24)));
      at += 24;
    }
    atomic(path.join(dir(), `${host}-${dateOf(start - DAY)}.json`), dayFile(host, start - DAY, start, missing, datas.slice(at, at + days[0].length)));
    atomic(path.join(dir(), `${host}-${today}.json`), dayFile(host, start, +now, missing, datas.slice(at + days[0].length)));
    const result = await collect(host, today, cfg, exec);
    fs.writeFileSync(finished(host, now), '', { flag: 'wx' });
    return result;
  } finally { stop(); release(lock, claim); }
}
async function merge({ host = os.hostname(), now = Date.now() } = {}) {
  const cfg = config();
  if (ready(cfg, host)) return collect(host, dateOf(now), cfg, null);
}
module.exports = { due, runDaily, merge, takeLock, release, timeLimit, dayFile, MAX_BYTES, MAX_FILES };
