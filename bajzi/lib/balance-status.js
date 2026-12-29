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
const decisions = text => text.split('\n').filter(l => /^balance-all-\d+-weekly: (Yes|No)$/.test(l));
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
// Everything an owner card says, in both languages; `card_language` in balance.json picks one ("en" unless it is "hu").
const DISPLAY = { claude: 'Claude', gpt: 'GPT', glm: 'GLM' }, ORDER = ['claude', 'gpt', 'glm'];
const TEXT = {
  en: {
    lang: 'en', weekly: 'Weekly usage summary', yes: 'Yes, I agree (only noted)', no: 'No (only noted)',
    intro: 'This is the weekly usage summary. It only reports: nothing was changed.',
    why: 'The answer is only written down; nothing changes by itself.',
    info: 'This is information only; no answer is needed.',
    note: 'The answer is only written down: Yes or No switches nothing by itself, and answering is optional.',
    ask: 'Write in English.',
    warn: n => `${n}: the weekly allowance may run out`,
    used: (n, pct) => `${n}: ${pct} of the weekly allowance is used.`,
    unknown: n => `${n}: how much is left is not known.`,
    expected: pct => `It is expected to reach ${pct} by the reset.`,
    lasts: 'At this rate it lasts until the reset.',
    runsOut: (day, date) => `At this rate it runs out on day ${day} of the period (${date}), before the reset.`,
    wouldRunOut: 'At the measured rate it would have run out by now.',
    hits: n => `It hit the 5-hour limit ${n} ${n === 1 ? 'time' : 'times'}.`,
    ranOut: 'The weekly allowance already ran out.',
    resets: when => `It resets on ${when}.`,
    reset: when => `It reset on ${when}.`,
    top: names => `Most used by: ${names}.`,
    // `names` are computers whose store is absent, `since` the day the VM's data is missing from (or null).
    missing: (names, since) => `Data is missing from ${names ? `these computers: ${names}` : ''}${names && since ? ', and from the VM' : since ? 'the VM' : ''}${since ? ` since ${since}` : ''}. The real use may therefore be higher.`,
    extra: n => `extra store ${n}`,
    noAssessment: 'There is no short assessment of these numbers this week.',
    percentages: names => `To add exact percentages, look up on the provider's own page how much of the weekly allowance is already used (${names}), and write it in the answer like this: glm 40 gpt 90. The number is the percent of the weekly allowance already used.`,
  },
  hu: {
    lang: 'hu', weekly: 'Heti haszn\u00e1lati \u00f6sszes\u00edt\u0151', yes: 'Igen, egyet\u00e9rtek (csak feljegyzem)', no: 'Nem (csak feljegyzem)',
    intro: 'Ez a heti haszn\u00e1lati \u00f6sszes\u00edt\u0151. Csak besz\u00e1mol, semmit nem v\u00e1ltoztat.',
    why: 'A v\u00e1laszt csak feljegyezz\u00fck; mag\u00e1t\u00f3l semmi nem v\u00e1ltozik.',
    info: 'Ez csak t\u00e1j\u00e9koztat\u00e1s, v\u00e1lasz nem kell.',
    note: 'A v\u00e1laszt csak feljegyezz\u00fck: az Igen vagy Nem v\u00e1laszra mag\u00e1t\u00f3l semmi nem v\u00e1ltozik, v\u00e1laszolni nem k\u00f6telez\u0151.',
    ask: '\u00cdrj magyarul.',
    warn: n => `${n}: elfogyhat a heti keret`,
    used: (n, pct) => `${n}: a heti keret ${pct}-a fogyott el.`,
    unknown: n => `${n}: nem ismert, mennyi keret maradt.`,
    expected: pct => `Vissza\u00e1ll\u00e1skor v\u00e1rhat\u00f3an ${pct} lesz felhaszn\u00e1lva.`,
    lasts: 'Ezzel a temp\u00f3val kitart a vissza\u00e1ll\u00e1sig.',
    // Before a number the article is "az" when the number word starts with a vowel (one or five).
    runsOut: (day, date) => `Ezzel a temp\u00f3val ${day === 1 || day === 5 ? 'az' : 'a'} ${day}. napon (${date}) elfogy, a vissza\u00e1ll\u00e1s el\u0151tt.`,
    wouldRunOut: 'A m\u00e9rt temp\u00f3 alapj\u00e1n a keretnek m\u00e1r el kellett volna fogynia.',
    hits: n => `${n} alkalommal \u00e9rte el az 5 \u00f3r\u00e1s limitet.`,
    ranOut: 'A heti keret m\u00e1r elfogyott.',
    resets: when => `A keret \u00fajra teljes lesz ${when}.`,
    reset: when => `A keret ${when} lett \u00fajra teljes.`,
    top: names => `Legt\u00f6bbet haszn\u00e1l\u00f3 projektek: ${names}.`,
    missing: (names, since) => `${[names && `Hi\u00e1nyoznak az adatok ezekr\u0151l a g\u00e9pekr\u0151l: ${names}.`, since && `A VM-r\u0151l ${since} \u00f3ta hi\u00e1nyoznak az adatok.`].filter(Boolean).join(' ')} A val\u00f3s haszn\u00e1lat ez\u00e9rt magasabb lehet.`,
    extra: n => `${n}. tov\u00e1bbi t\u00e1rol\u00f3`,
    noAssessment: 'Ezen a h\u00e9ten nincs r\u00f6vid \u00e9rt\u00e9kel\u00e9s a sz\u00e1mokr\u00f3l.',
    percentages: names => `Ha pontos sz\u00e1zal\u00e9kokat is megadna, a szolg\u00e1ltat\u00f3 saj\u00e1t oldal\u00e1n n\u00e9zze meg, a heti keretb\u0151l mennyi fogyott el (${names}), \u00e9s \u00edrja a v\u00e1laszba \u00edgy: glm 40 gpt 90. A sz\u00e1m a m\u00e1r felhaszn\u00e1lt heti keret sz\u00e1zal\u00e9ka.`,
  },
};
const language = cfg => TEXT[cfg.card_language === 'hu' ? 'hu' : 'en'];

// A time for a person: the weekday and the day in the card zone, with HH:MM unless `time` is false. Never ISO.
function when(t, T, time = true) {
  const v = Object.fromEntries(new Intl.DateTimeFormat(T.lang, { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long',
    ...(time ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}) }).formatToParts(t).map(p => [p.type, p.value]));
  const day = T.lang === 'hu' ? `${v.month} ${v.day}.` : `${v.day} ${v.month}`;
  return `${v.weekday}, ${day}${time ? (T.lang === 'hu' ? `, ${v.hour}:${v.minute}-kor` : ` at ${v.hour}:${v.minute}`) : ''}`;
}
// One provider in plain words. Only what is known is said, and a rate only while the period is still running: over a
// period nothing is predicted any more. `span` is its period (start, and whether it is over) and `now` the report time.
function providerText(cfg, p, b, span, now) {
  const T = language(cfg), a = b.pace, out = [], name = DISPLAY[p] || p, events = b.limit_events;
  const pct = v => (Number.isFinite(v) ? `${Math.round(v)}%` : null);
  const used = pct(a.meter), projected = pct(a.projected), reset = Date.parse(a.reset), running = !span.closed;
  const hits = events.filter(e => e.window === '5h').length;
  // Ran out: a period limit was hit, or the percentage itself says so. `empty`: when the line reaches 100%; the report
  // gives it only when that lies at or ahead of the reset, so the day of the calendar is the run-out's own.
  const ranOut = events.some(e => e.window === 'period') || a.meter >= 100;
  const empty = running ? Date.parse(a.runs_out_at) : NaN;
  out.push(used ? T.used(name, used) : T.unknown(name));
  if (running && !ranOut && projected && !(empty < now)) out.push(T.expected(projected));
  if (running && !ranOut) {
    if (empty >= now) out.push(T.runsOut(a.day, when(empty, T, false)));
    else if (empty < now) out.push(T.wouldRunOut);   // the numbers put the run-out in the past: nothing ahead to predict
    else if (projected) out.push(T.lasts);
  }
  if (hits) out.push(T.hits(hits));
  if (ranOut) out.push(T.ranOut);
  out.push(span.closed ? T.reset(when(reset, T)) : T.resets(when(reset, T)));
  const projects = new Map();
  for (const u of b.users) projects.set(u.project, (projects.get(u.project) || 0) + size(u.tokens));
  const top = [...projects].sort((x, y) => y[1] - x[1]).slice(0, 3).map(x => x[0]);
  if (top.length) out.push(T.top(top.join(', ')));
  return out.join(' ');
}

// The weekly card: what happened per provider, what is missing, the assessment, what an answer does, how to give
// percentages. routing-status.md keeps the technical report; a card repeats none of its lines, only its percentages,
// rounded.
function weeklyCard(cfg, report, assessment) {
  const T = language(cfg), providers = Object.keys(report.blocks), order = ORDER.filter(p => providers.includes(p)).concat(providers.filter(p => !ORDER.includes(p)));
  // Every computer once. The VM's gap starts at each provider's own period, so the earliest day is the one that counts.
  const labels = [...new Set(providers.flatMap(p => report.blocks[p].pace.missing || []))];
  const since = labels.filter(l => l.startsWith('VM since ')).map(l => l.slice(9)).sort()[0];
  const computers = labels.filter(l => !l.startsWith('VM since ')).map(l => l.replace(/^extra_roots\[(\d+)\]$/, (m, i) => T.extra(+i + 1)));
  return [T.intro, '', ...order.map(p => providerText(cfg, p, report.blocks[p], report.spans[p], report.now)),
    ...(labels.length ? ['', T.missing(computers.join(', '), since ? when(Date.parse(since), T, false) : null)] : []),
    '', assessment, '', T.note, ...(report.ask.length ? ['', T.percentages(report.ask.join(', '))] : [])].join('\n');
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
async function snapshot(cfg, now, anchor, weekly, merged) {
  const samples = history(now, weekly), blocks = {}, ask = [], numbers = {}, spans = {}, providers = Object.keys(cfg.schedule);
  const lines = ['# Routing balance — ' + iso(now), ...merged.issues];
  for (const p of providers) {
    const reset = p === 'claude' && samples.filter(r => r.ts * 1000 <= anchor && r.seven_reset * 1000 > anchor).at(-1)?.seven_reset * 1000;
    const { start, end } = balance.period(p, anchor, cfg, reset), closed = now >= end;
    spans[p] = { since: start, until: closed ? end - 1 : now, closed, end };
  }
  // One walk of the transcript stores for every provider period; each report then reads its own ready scan result.
  const scans = await balance.accountScans(cfg, providers.map(p => spans[p]));
  for (const [i, p] of providers.entries()) {
    const { since: start, until, closed, end } = spans[p];
    if (!closed && p !== 'claude') ask.push(p);
    // Only compute pace for this period.
    const data = await balance.report({ since: start, until, merged, cfg: { ...cfg, schedule: { [p]: cfg.schedule[p] } }, scanned: scans[i] });
    const b = blocks[p] = data.providers[p], a = b.pace;
    const used = size(b.measured.tokens);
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
  return { text: lines.join('\n'), blocks, ask, numbers, spans, now };
}
function execute(...args) {
  const task = require('node:util').promisify(execFile)(...args);
  task.child.stdin?.end();
  return task;
}
// The assessment is written in the card language, for a reader who is not technical. It gets numeric aggregates only:
// no project names and no transcript text.
// A failed assessment keeps its technical reason for routing-status.md; a card gets a plain sentence instead.
const UNAVAILABLE = 'assessment unavailable (';
async function assess(numbers, runner, T) {
  const prompt = `${T.ask} Explain these weekly subscription usage numbers for someone who is not technical: 3-5 short sentences, ` +
    'no token counts, say what the numbers mean in practice. End with exactly one yes/no question on its own line that says ' +
    'concretely what would change and why.\n' +
    'measured counts only usage at or after the measurement start, so 0 means no measured usage in this window, not missing tracking.\n';
  const env = { ...process.env, BAJZI_BALANCE_SKIP: '1' };
  delete env.CLAUDECODE;
  try {
    const { stdout } = await runner('claude', ['-p', '--model', 'sonnet', '--tools', '', '--no-session-persistence', prompt + JSON.stringify(numbers)],
      { env, timeout: 90000, killSignal: 'SIGKILL', cwd: os.tmpdir() });
    const text = stdout.trim();
    if (!text) return UNAVAILABLE + 'empty)';
    if (!/^[^?]+\?$/.test(text)) return UNAVAILABLE + 'format: question)';
    const sentences = text.match(/[.!](?=\s|$)/g)?.length || 0;
    if (sentences < 2 || sentences > 8) return `${UNAVAILABLE}format: ${sentences} sentences)`;
    return text;
  } catch (err) {
    const reason = err?.killed || err?.signal === 'SIGKILL' ? 'timeout' : 'cli failed';
    return `${UNAVAILABLE}${reason})`;
  }
}
function card(T, id, title, question, why, ask = false) {
  return { id, kind: ask ? 'question' : 'info', title: title.slice(0, 80), question, why,
    options: ask ? [{ letter: 'A', text: T.yes }, { letter: 'B', text: T.no }] : [],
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
async function answers(cfg, s, now, merged) {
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
    for (const [, p, value] of answer.toLowerCase().matchAll(/\b(glm|gpt)\b\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%?/g)) {
      if (!q.ask.includes(p)) continue;
      try { console.log(await balance.recordReading(p, +value, Number.isFinite(at) ? at : now, q.asked, merged)); }
      catch (e) { console.log(e.message); }
    }
    // Prefer the panel letter, then accept Yes/No or Igen/Nem on either card.
    // Typed A/B must stand alone in Hungarian: a leading "a" can be the article.
    const hungarian = language(cfg) === TEXT.hu;
    const choice = /^[ab]$/i.test(item.answer_option || '') ? item.answer_option
      : answer.match(/^(yes|no|igen|nem)\b/i)?.[1] ?? answer.match(hungarian ? /^[ab]$/i : /^[ab]\b/i)?.[0];
    if (choice) atomic(status(), read(status()) + `\n${id}: ${/^(yes|a|igen)$/i.test(choice) ? 'Yes' : 'No'}\n`);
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
  const claim = sync.takeLock(lock);
  if (!claim) return;   // the daily job may hold it: this job simply waits for its next start
  const stop = sync.timeLimit(), T = language(cfg);
  try {
    if (catchUp && !due(host, now).includes(job)) return;
    const merged = await sync.merge({ host, now });
    if (!merged) return;
    const s = state(), weekly = job === 'weekly', anchor = weekly ? week(now) : now;
    await answers(cfg, s, now, merged);
    const report = await snapshot(cfg, now, anchor, weekly, merged);
    if (weekly) {
      const id = `balance-all-${anchor}-weekly`;
      const assessment = await assess(report.numbers, runner, T);
      const prior = decisions(read(status()));
      const text = [report.text, '', assessment, ...prior, ''].join('\n');
      atomic(status(), text);
      if (s.week !== anchor) {
        const said = assessment.startsWith(UNAVAILABLE) ? T.noAssessment : assessment;
        s.pending[id] = card(T, id, T.weekly, weeklyCard(cfg, report, said), T.why, true);
        s.questions[id] = { asked: now, ask: report.ask };
      }
      s.week = anchor;
    } else {
      for (const [p, b] of Object.entries(report.blocks)) {
        const id = `balance-${p}-${Date.parse(b.pace.reset)}-warning`;
        if (!b.pace.warn || s.warnings[p] === id) continue;
        s.pending[id] = card(T, id, T.warn(DISPLAY[p] || p), providerText(cfg, p, b, report.spans[p], now), T.info);
        s.warnings[p] = id;
      }
      s.checked = now;
    }
    flush(cfg, s);
    if (!weekly && (Object.keys(s.pending).length || Object.values(report.blocks).some(b => b.pace.missing))) {
      const [weeklyText, checkText = ''] = read(status()).split('\n<!-- check -->');
      atomic(status(), [weeklyText, ...decisions(checkText), '<!-- check -->', report.text].join('\n'));
    }
    atomic(stateFile(), JSON.stringify(s));
  } finally { stop(); sync.release(lock, claim); }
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
module.exports = { run, due, snapshot, providerText, install, configPath: () => file('balance.json') };
