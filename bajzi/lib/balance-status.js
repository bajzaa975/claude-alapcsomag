'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFile, execFileSync } = require('node:child_process');
const balance = require('./balance'), sync = require('./balance-sync');
const HOUR = 3600000, DAY = 24 * HOUR, zone = 'Europe/Budapest';
const file = name => path.join(process.env.BAJZI_METER_DIR || path.join(os.homedir(), '.claude', 'bajzi'), name);
const status = () => file('routing-status.md'), stateFile = () => file('balance-state.json');
const iso = t => new Date(t).toISOString();
const size = t => t.input + t.output + t.cache_write;
function read(f, fallback = '') {
  try { return fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; return fallback; }
}
function atomic(f, text) {
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
  try { fs.renameSync(tmp, f); } finally { fs.rmSync(tmp, { force: true }); }
}
function state() { return JSON.parse(read(stateFile(), '{"warnings":{},"questions":{},"pending":{}}')); }
function week(now) {
  return balance.period('weekly', now, { zone, schedule: { weekly: { weekday: 1, time: '16:00' } } }).start;
}
function due(host = os.hostname(), now = Date.now()) {
  if (host !== balance.config().primary_host) return [];
  const s = state(), jobs = [];
  if (Object.keys(s.pending).length) console.log('Balance card spool unavailable; see routing-status.md');
  // On Monday morning do not backfill the previous week's card.
  const monday = new Intl.DateTimeFormat('en', { timeZone: zone, weekday: 'short' }).format(now) === 'Mon';
  const w = week(now);
  if ((!monday || now - w < DAY) && (s.week !== w || !fs.existsSync(status()))) jobs.push('weekly');
  if (!s.checked || now - s.checked >= 4 * HOUR) jobs.push('check');
  return jobs;
}
function takeLock(lock) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try { fs.writeFileSync(lock, String(Date.now()), { flag: 'wx' }); return true; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (attempt || Date.now() - fs.statSync(lock).mtimeMs < HOUR) return false;
        fs.unlinkSync(lock);
      } catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
  }
}
function history(now, trim) {
  const f = file('meter-history.jsonl'), rows = [];
  if (fs.existsSync(f)) {
    for (const line of read(f).split('\n')) {
      try {
        const row = JSON.parse(line);
        if (row.ts * 1000 >= now - 60 * DAY) rows.push(row);
      } catch { /* incomplete line */ }
    }
    if (trim) atomic(f, rows.map(r => JSON.stringify(r) + '\n').join(''));
  }
  return rows;
}
// Live local scans replace (never add to) the local daily snapshot. Remote
// token counters have hourly resolution; event timestamps are exact.
async function snapshot(cfg, host, now, anchor, weekly, { days, issues }) {
  const remote = days.filter(d => d.host !== host).flatMap(d => d.buckets);
  const samples = history(now, weekly), blocks = {}, ask = [], numbers = {};
  const lines = ['# Routing balance — ' + iso(now), ...issues];
  for (const p of Object.keys(cfg.schedule)) {
    const reset = p === 'claude' && samples.filter(r => r.ts * 1000 <= anchor && r.seven_reset * 1000 > anchor).at(-1)?.seven_reset * 1000;
    const { start, end } = balance.period(p, anchor, cfg, reset);
    const closed = now >= end, until = closed ? end - 1 : now;
    if (!closed && p !== 'claude') ask.push(p);
    // Only compute pace for this period, avoiding unrelated provider rescans.
    const data = await balance.report({ since: start, until, cfg: { ...cfg, schedule: { [p]: cfg.schedule[p] } } });
    const b = blocks[p] = data.providers[p], a = b.pace;
    const local = size(b.measured.tokens);
    for (const { hour, providers } of remote) {
      const r = providers[p];
      if (!r) continue;
      b.limit_events.push(...r.limit_events.filter(e => Date.parse(e.ts) >= start && Date.parse(e.ts) < until));
      if (Date.parse(hour) < start || Date.parse(hour) >= until) continue;
      for (const k in b.tokens) {
        b.tokens[k] += r.tokens[k]; b.measured.tokens[k] += r.measured.tokens[k];
      }
      b.msgs += r.msgs;
      b.users.push(...r.users);
    }
    const used = size(b.measured.tokens);
    if (p !== 'claude' && a.reference && used > local && a.projected != null) {
      const base = Math.max(start, Date.parse(cfg.measure_start));
      const last = JSON.parse(read(file('meter-readings.json'), '[]')).filter(r => r.provider === p && r.at >= base && r.at <= until).at(-1);
      const pct = last?.pct ?? (base > start ? cfg.start_readings[p] || 0 : 0);
      const rate = used / a.reference / (until - base);
      a.projected = pct + rate * (end - (last?.at ?? base));
      a.day = Math.max(1, Math.ceil(((last?.at ?? base) - start + (100 - pct) / rate) / DAY));
    }
    if (b.limit_events.some(e => e.window === 'period')) a.ran_out = true;
    a.warn = a.ran_out || a.projected >= cfg.warn_at;
    const users = new Map();
    for (const u of b.users) {
      const name = [u.project, u.kind, u.agent_type].filter(Boolean).join('/');
      users.set(name, (users.get(name) || 0) + size(u.tokens));
    }
    const top = [...users].sort((x, y) => y[1] - x[1]).slice(0, 5);
    const points = a.reference ? used / a.reference : null;
    lines.push(`\n## ${p} ${closed ? 'closed' : 'current'} ${iso(start)} → ${iso(end)}`,
      balance.format({ providers: { [p]: b }, missing_roots: data.missing_roots }),
      `Measured: ${used}; reference: ${points == null ? 'unavailable' : points.toFixed(1) + ' points'}`,
      'Pace: ' + (a.projected == null ? 'unavailable' : a.projected.toFixed(1) + '% at reset'),
      'Limits: ' + (b.limit_events.map(e => `${e.window} ${e.ts}`).join(', ') || 'none'),
      'Top 5: ' + (top.map(([name, n]) => `${name}: ${n}`).join(', ') || 'none'));
    numbers[p] = { messages: b.msgs, used, points, meter: a.meter, projected: a.projected,
      limits: b.limit_events.length, period: +a.ran_out, top: top.map(x => x[1]) };
  }
  return { text: lines.join('\n'), blocks, ask, numbers };
}
function execute(...args) {
  const task = require('node:util').promisify(execFile)(...args);
  task.child.stdin?.end();
  return task;
}
async function assess(numbers, runner) {
  const prompt = 'Assess subscription pace in 3-5 plain sentences. End with exactly one yes/no suggestion as a question on its own line.\n';
  const env = { ...process.env, BAJZI_BALANCE_SKIP: '1' };
  delete env.CLAUDECODE;
  try {
    const { stdout } = await runner('claude', ['-p', '--model', 'sonnet', '--tools', '', '--no-session-persistence', prompt + JSON.stringify(numbers)],
      { env, timeout: 90000, killSignal: 'SIGKILL', cwd: os.tmpdir() });
    const text = stdout.trim();
    const sentences = text.match(/[.!](?=\s|$)/g)?.length || 0;
    if (sentences >= 3 && sentences <= 5 && /^[^?]+\?$/.test(text)) return text;
  } catch { /* numbers are useful even when the CLI is unavailable */ }
  return 'assessment unavailable';
}
function card(id, title, question, why, ask = false) {
  return { id, kind: ask ? 'question' : 'info', title: title.slice(0, 80), question, why,
    options: ask ? [{ letter: 'A', text: 'Yes' }, { letter: 'B', text: 'No' }] : [],
    recommended: ask ? 'B' : null, blocking: false, source: { label: 'routing-balance' } };
}
function flush(cfg, s) {
  if (!cfg.card_spool_dir) return;
  for (const [id, request] of Object.entries(s.pending)) {
    try {
      atomic(path.join(cfg.card_spool_dir, id + '.json'), JSON.stringify(request));
      delete s.pending[id];
    } catch { /* retry on next job; SessionStart surfaces pending cards */ }
  }
}
async function answers(cfg, s, now) {
  if (!cfg.owner_items_path) return;
  let items;
  try { const data = JSON.parse(read(cfg.owner_items_path, '{}')); items = data.items || data; } catch { return; }
  for (const [id, q] of Object.entries(s.questions)) {
    const item = Array.isArray(items) ? items.find(i => i.id === id) : items[id];
    if (item?.status !== 'answered') continue;
    const answer = [item.answer_option, item.answer].filter(Boolean).join(' ');
    if (!answer) continue;
    const stamp = item.answered_at ?? item.answered_ts;
    const at = typeof stamp === 'number' ? (stamp < 1e12 ? stamp * 1000 : stamp) : Date.parse(stamp);
    for (const [, p, value] of answer.toLowerCase().matchAll(/\b(glm|gpt|kimi)\b\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%?/g)) {
      if (!q.ask.includes(p)) continue;
      try { console.log(await balance.recordReading(p, +value, Number.isFinite(at) ? at : now, q.asked)); }
      catch (e) { console.log(e.message); }
    }
    const choice = answer.match(/^(yes|no|a|b)\b/i)?.[1];
    if (choice) atomic(status(), read(status()) + `\n${id}: ${/^(yes|a)$/i.test(choice) ? 'Yes' : 'No'}\n`);
    delete s.questions[id];
    delete s.pending[id];
  }
}
async function run(job, { host = os.hostname(), now = Date.now(), runner = execute, catchUp = false } = {}) {
  const cfg = balance.config();
  // Reuse sync's host validation (including its unset-host diagnostic).
  if (!cfg.primary_host || host !== cfg.primary_host) {
    sync.due(host, now);
    return;
  }
  const lock = file('balance-run.lock');
  if (!takeLock(lock)) return;
  try {
    if (catchUp && !due(host, now).includes(job)) return;
    const merged = await sync.merge({ host, now });
    if (!merged) return;
    const s = state(), weekly = job === 'weekly', anchor = weekly ? week(now) : now;
    await answers(cfg, s, now);
    const report = await snapshot(cfg, host, now, anchor, weekly, merged);
    if (weekly) {
      const id = `balance-all-${anchor}-weekly`;
      const assessment = await assess(report.numbers, runner);
      const prior = read(status()).split('\n').filter(l => /^balance-all-\d+-weekly: (Yes|No)$/.test(l));
      const text = [report.text, '', assessment, ...prior, ''].join('\n');
      atomic(status(), text);
      if (s.week !== anchor) {
        const meters = report.ask.length ? `\nOptional: current meters (${report.ask.join(', ')})? asked: ${iso(now)}` : '';
        s.pending[id] = card(id, 'Weekly routing balance', text + meters, 'Record only; no automatic routing changes.', true);
        s.questions[id] = { asked: now, ask: report.ask };
      }
      s.week = anchor;
    } else {
      for (const [p, b] of Object.entries(report.blocks)) {
        const id = `balance-${p}-${Date.parse(b.pace.reset)}-warning`;
        if (!b.pace.warn || s.warnings[p] === id) continue;
        s.pending[id] = card(id, `${p} subscription warning`, balance.format({ providers: { [p]: b } }), `Reset: ${b.pace.reset}`);
        s.warnings[p] = id;
      }
      s.checked = now;
    }
    flush(cfg, s);
    if (!weekly && Object.keys(s.pending).length) atomic(status(), read(status()).split('\n<!-- check -->')[0] + '\n<!-- check -->\n' + report.text);
    atomic(stateFile(), JSON.stringify(s));
  } finally { fs.rmSync(lock, { force: true }); }
}
function install({ env = process.env, exec = execFileSync } = {}) {
  const router = path.resolve(__dirname, '../bin/cc-router.js');
  const quote = x => "'" + x.replaceAll("'", "'\\''") + "'";
  const cmd = `${quote(process.execPath)} ${quote(router)} --balance-`;
  if (!env.WSL_DISTRO_NAME && !env.WSL_INTEROP) {
    console.log(`CRON_TZ=${zone}\n0 16 * * 1 ${cmd}weekly\n0 1-23/4 * * * ${cmd}check`);
    return;
  }
  const args = [...(env.WSL_DISTRO_NAME ? ['-d', env.WSL_DISTRO_NAME] : []), '--exec', process.execPath, router]
    .map(x => '"' + x.replaceAll('"', '\\"').replaceAll("'", "''") + '"').join(' ');
  const script = ["$ErrorActionPreference='Stop'",
    "if (-not [TimeZoneInfo]::Local.HasSameRules([TimeZoneInfo]::FindSystemTimeZoneById('Central Europe Standard Time'))) { throw 'Windows clock must follow Europe/Budapest' }",
    "$weekly=New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At '16:00'",
    '$check=1,5,9,13,17,21 | ForEach-Object { New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours($_)) }',
    ...['weekly', 'check'].map(job => `Register-ScheduledTask -TaskName bajzi-balance-${job} -Action (New-ScheduledTaskAction -Execute wsl.exe -Argument '${args} --balance-${job}') -Trigger $${job} -Force`)].join('\n');
  exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'inherit' });
}
module.exports = { run, due, install, configPath: () => file('balance.json') };
