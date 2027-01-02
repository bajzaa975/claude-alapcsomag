'use strict';
// Also installed next to the standalone router. No plugin-relative dependencies.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const DAY = 86400000;
const RECHECK_MS = 30 * 60000;
const CLOCK_SKEW_MS = 5 * 60000;
const file = (home, name) => path.join(home, '.claude', 'bajzi', name);
const providers = ['gpt', 'glm'];
const words = [...providers, 'both'];
function read(target) {
  try { return fs.statSync(target).isFile() ? fs.readFileSync(target, 'utf8') : ''; } catch { return ''; }
}
function atomic(target, text) {
  const tmp = `${target}.${randomUUID()}.tmp`;
  fs.mkdirSync(path.dirname(target), {recursive:true});
  try {
    fs.writeFileSync(tmp, text, {flag:'wx', mode:0o600});
    fs.renameSync(tmp, target);
  } finally { try { fs.unlinkSync(tmp); } catch { /* moved or not created */ } }
}

// Mon-Fri 14:00-18:00 Singapore time. The entire window falls on the same UTC day.
function peakStatus(now = Date.now()) {
  let start = Math.floor(now / DAY) * DAY + 6 * 3600000;
  const end = start + 4 * 3600000;
  if (now >= end) start += DAY;
  while ([0, 6].includes(new Date(start).getUTCDay())) start += DAY;
  return now >= start ? {inPeak:true, minsToStart:null, minsToEnd:Math.ceil((end-now)/60000)}
    : {inPeak:false, minsToStart:Math.ceil((start-now)/60000), minsToEnd:null};
}

// Reject normalized dates (Feb 30, 24:00) rather than rolling them forward.
function instant(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(raw)) return NaN;
  const wall = Date.parse(raw.slice(0,19)+'Z');
  return Number.isFinite(wall) && new Date(wall).toISOString().startsWith(raw.slice(0,19)) ? Date.parse(raw) : NaN;
}
function parseReset(text, provider = 'glm') {
  if (provider === 'gpt') {
    const epoch = /\bresets?_at["']?\s*[:=]\s*["']?(\d{10}|\d{13})\b/i.exec(text);
    if (epoch) return Number(epoch[1]) * (epoch[1].length === 10 ? 1000 : 1);
  }
  const m = /\bresets?[ _]at["']?[:=]?\s*["']?(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)(Z|[+-]\d\d:\d\d)?(?![\w:+-])/i.exec(text);
  if (!m) return NaN;
  return instant(`${m[1]}T${m[2]}${m[2].length === 5 ? ':00' : ''}${m[3] || (provider === 'glm' ? '+08:00' : '')}`);
}
const sane = (until, now) => until > now && until <= now + 8 * DAY;
function quota(provider, line, now) {
  const code = /\[(\d+)\]\[/.exec(line)?.[1];
  // Z.ai numeric errors and GPT usage errors belong to different providers.
  if (code && (provider !== 'glm' || !['1308','1310'].includes(code))) return null;
  const error = /API Error:|\b429\b|"(?:type|code)"\s*:\s*"usage_limit_reached"/i.test(line);
  if (code) {
    if (!/^\s*\[13(?:08|10)\]\[/.test(line) && !error) return null;
  } else if (!error || /"(?:type|code)"\s*:\s*"usage_limit_reached"/i.test(line) && provider !== 'gpt' ||
      !/usage[ _-]limit[ _-](?:was )?(?:reached|exceeded)|(?:hit|reached|exceeded) (?:your |the )?.{0,32}(?:usage |quota )limit|(?:weekly|monthly) (?:usage )?limit/i.test(line)) return null;
  const reason = /monthly/i.test(line) ? 'monthly' : code === '1310' || /weekly|7[- ]day/i.test(line) ? '7d'
    : code === '1308' || /5[- ]hour/i.test(line) ? '5h' : 'limit';
  const reset = parseReset(line, provider);
  const unknown = !sane(reset,now);
  return {until:new Date(unknown ? now + RECHECK_MS : reset).toISOString(), reason, unknown};
}
function record(home, provider, hit, now = Date.now()) {
  atomic(file(home, provider+'-limit.json'), JSON.stringify({...hit, seen:new Date(now).toISOString()})+'\n');
}
function outage(home, provider, now) {
  try {
    const o = JSON.parse(read(file(home, provider+'-limit.json')));
    // Age only the observation, not the reset displayed to the owner. Never refresh on read.
    const seen = instant(o.seen);
    if (seen <= now + CLOCK_SKEW_MS && now < seen + RECHECK_MS &&
        sane(instant(o.until),now) && ['5h','7d','monthly','limit'].includes(o.reason) &&
        (o.unknown === undefined || typeof o.unknown === 'boolean')) return o;
  } catch { /* absent or invalid */ }
  return null;
}
function effective(home, now = Date.now(), skipPeak = false, reported = {}) {
  const word = read(file(home,'use')).split('\n',1)[0].replace(/^\uFEFF/,'').replace(/[ \t\v\f\r]/g,'').toLowerCase();
  const choice = words.includes(word) ? word : 'both';
  const outages = {glm:reported.glm || outage(home,'glm',now), gpt:reported.gpt || outage(home,'gpt',now)};
  const peak = !skipPeak && peakStatus(now).inPeak ? {reason:'peak',until:new Date(Math.floor(now/DAY)*DAY+36000000).toISOString()} : null;
  const off = {};
  for (const p of providers) off[p] = choice !== 'both' && choice !== p ? {reason:'you'} : outages[p];
  if (peak && off.glm?.reason !== 'you' && (!off.glm || instant(peak.until) >= instant(off.glm.until))) off.glm = peak;
  const only = off.gpt ? (off.glm ? 'none' : 'glm') : off.glm ? 'gpt' : 'both';
  return {choice,outages,off,peak,only,now,skipPeak};
}
function localTime(ms, now, timeZone) {
  const fmt = options => new Intl.DateTimeFormat('en-GB',{timeZone,...options});
  const day = fmt({dateStyle:'short'});
  const prefix = day.format(ms) === day.format(now) ? '' : fmt({weekday:'short'}).format(ms)+' ';
  return prefix+fmt({hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(ms);
}
function label(p, o, now) {
  const name = p.toUpperCase();
  if (!o) return name+' on';
  if (o.reason === 'you') return name+' off (you)';
  return `${name} off ${o.reason} -> ${o.unknown ? '?' : localTime(instant(o.until),now)}`;
}
function canRecheck(s, p) {
  const hit = s.outages[p];
  if (!hit || s.off[p].reason === 'you') return false;
  if (p !== 'glm' || s.skipPeak) return true;
  // An immediate router report has not yet acquired the stored record's seen field.
  const seen = hit.seen == null ? s.now : instant(hit.seen);
  const recheck = Math.min(instant(hit.until), seen + RECHECK_MS);
  return !s.peak && !peakStatus(recheck).inPeak;
}
// Keep status labels compact; explain quota expiry once in longer replies.
function quotaNote(s) {
  return providers.some(p => canRecheck(s,p)) ? ' New work can recheck quota within 30 minutes.' : '';
}
function labels(state, level = 2) {
  return providers.slice(0,level).map(p=>label(p,state.off[p],state.now));
}

// Resolve the common directory only if there are entries. No per-entry git processes.
function repo(cwd) {
  if (!cwd) return '';
  try {
    const common = execFileSync('git',['rev-parse','--path-format=absolute','--git-common-dir'],
      {cwd,encoding:'utf8',timeout:3000,killSignal:'SIGKILL',windowsHide:true,env:{...process.env,LC_ALL:'C'},stdio:['ignore','pipe','pipe']}).trimEnd();
    return path.basename(common) === '.git' ? path.dirname(fs.realpathSync.native(common)) : '';
  } catch (e) {
    if (e.status === 128 && /not a git repository/i.test(e.stderr)) return '';
    throw e;
  }
}
function projects(home) {
  const entries = read(file(home,'top-projects')).split(/\r?\n/);
  return new Set(entries.filter(s=>path.isAbsolute(s) && !/[\x00-\x1f]/.test(s) && path.normalize(s) === s));
}
function isTop(home,cwd,resolve = repo) {
  const list = projects(home);
  try { return list.size > 0 && list.has(resolve(cwd)); } catch { return false; }
}
// A foreground review can outlive the outage. Only its matching PostToolUse consumes the exemption.
function reviewExemption(home, input, start, env = process.env) {
  const {session_id:sid, tool_use_id:id} = input;
  if (!sid || !id) return false;
  const key = require('node:crypto').createHash('sha256').update(JSON.stringify([sid,id])).digest('hex');
  // Match session-status.statusDir so SessionStart can prune interrupted dispatches.
  const dir = env.BAJZI_STATUS_DIR || file(env.BAJZI_HOME || home, 'sessions');
  const target = path.join(dir, 'review-'+key);
  try {
    if (start) atomic(target, 'opus\n');
    else fs.unlinkSync(target);
    return true;
  } catch { return false; }   // measurement must never change a guard decision
}
function reviewer(home,cwd) {
  return 'bajzi:reviewer, model '+(isTop(home,cwd) ? 'opus, effort high' : 'sonnet, effort xhigh');
}
const park = 'Both unavailable: park writing; ONE info card per episode; never a Claude writer.';
function command(name,args,home,cwd,now,{ promptReply = false } = {}) {
  const v = args[0];
  // The worker CLI still uses the usage/refused prefix to set its exit code.
  const usage = text => (promptReply ? 'Nothing changed: usage: ' : 'usage: ')+text;
  const refused = text => (promptReply ? 'Nothing changed: ' : 'refused: ')+text;
  if (name === 'top') {
    if (args.length && (args.length !== 1 || !['on','off'].includes(v))) return usage('/bajzi:top [on|off]');
    const set = projects(home);
    let result = '';
    if (v) {
      let root;
      try { root = repo(cwd); } catch { return refused('git failed to resolve the project repository.'); }
      if (!root || /[\r\n]/.test(root)) return refused('run this in the project repository.');
      if (v === 'on') set.add(root); else set.delete(root);
      const target = file(home,'top-projects');
      atomic(target,Array.from(set,s=>s+'\n').join(''));
      if (promptReply) result = `Done: this repo is ${v === 'on' ? 'now' : 'no longer'} a top project.\nWrote ${target}.\n`;
    }
    return result+'Top projects on this machine (L2 Opus reviewer):\n'+([...set].join('\n') || '(none)');
  }
  if (args.length && (args.length !== 1 || !words.includes(v))) return usage('/bajzi:use [glm|gpt|both]. For both off use /bajzi:level 0.');
  if (v) atomic(file(home,'use'),v+'\n');
  const s = effective(home,now);
  const route = {both:'L1: GPT writes. L2: both providers.',none:park,
    glm:'L1 and L2: GLM writes; L1 Opus reviews.',gpt:'L1 unchanged. L2: GPT writes; Haiku reads.'}[s.only];
  const result = promptReply && v ? `Done: machine switch is now ${s.choice}.\nWrote ${v} to ${file(home,'use')}.\n` : `Machine switch: ${s.choice}. `;
  return result+`Quota outages: ${providers.map(p=>label(p,s.outages[p],s.now)).join(', ')}.${quotaNote(s)}\n`+
    `Effective: ${labels(s).join(', ')}. ${route} ${s.only !== 'both' ? 'L2 review: '+reviewer(home,cwd)+'. ' : ''}`+
    'Running tasks finish. Undo: /bajzi:use both (does not clear outages).';
}
function session(home,cwd,level,mdir,now) {
  const s = effective(home,now);
  if (s.only === 'both') return '';
  const summary = `SAVER-USE override: ${labels(s).join('; ')}.${quotaNote(s)}`;
  if (level === 'tight') return summary+' '+(s.only === 'none' ? park : '75/76/77: provider down; follow L3 fallback or park, no retry or Claude writer.');
  const review = level === 'glm' ? ` Review: ${reviewer(home,cwd)}, no card.` : '';
  if (s.only === 'none') return summary+' '+park+review;
  const title = `L${level === 'glm' ? 2 : 1}, only ${s.only.toUpperCase()}`;
  const section = read(path.join(mdir,'SAVER-USE.md')).split(/^## /m).find(x=>x.startsWith(title+'\n'));
  return summary+review+'\n'+(section?.trim() || title+': park if routing instructions are missing.');
}
if (require.main === module) {
  const [level,cwd,mdir] = process.argv.slice(2);
  const clock = Date.parse(process.env.CC_ROUTER_NOW);
  process.stdout.write(session(os.homedir(),cwd,level,mdir,Number.isFinite(clock) ? clock : Date.now()));
}
module.exports = {peakStatus, parseReset, quota, record, effective, canRecheck, labels, localTime, command, reviewer, isTop, repo, reviewExemption, park};
