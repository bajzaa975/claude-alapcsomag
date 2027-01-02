'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync, execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { check } = require('../saver-guard');
const { render } = require('../statusline');
const root = path.resolve(__dirname, '../../..');
const clock = '2026-12-29T01:00:00Z';
const nowMs = Date.parse(clock);
const peak = '2026-12-29T08:00:00Z';
const limit = '[1308][Usage limit reached for 5 hour. Your limit will reset at 2026-12-29 09:04:12]';
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, '.claude/bajzi');
  const cwd = path.join(home, 'repo');
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(cwd);
  const file = n => path.join(dir, n);
  const write = (n, v) => fs.writeFileSync(file(n), v);
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, TZ: 'Europe/Budapest', CC_ROUTER_NOW: clock,
    CC_WORKER_MODE: 'glm', BAJZI_SAVER_LAUNCHER: 'node', CC_CLAUDE_BIN: process.execPath,
    CC_CLAUDE_PREFIX_ARGS: JSON.stringify([file('fake.js')]), ZAI_API_KEY: 'test', GPT_ROUTER_KEY: 'test' };
  write('fake.js', `console.log('started'); if(process.env.FAIL){console.error(process.env.FAIL);process.exitCode=1;}`);
  const run = (bin, args, extra, input) => spawnSync(bin, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', input });
  const router = path.join(root, 'bin/cc-router.js');
  const launch = (entry, args = ['-p', 'run'], extra) => run(process.execPath, [router, ...args], { CC_ROUTER_ENTRY: entry, ...extra });
  const hook = (prompt, extra, project = cwd) => JSON.parse(run(process.execPath, [path.join(root, 'hooks/node/level.js')], extra, JSON.stringify({prompt, cwd:project})).stdout);
  const session = (mode, extra) => JSON.parse(run('bash', [path.join(root, 'hooks/day-run-mode.sh')], {CC_WORKER_MODE:mode,...extra}, JSON.stringify({cwd})).stdout).hookSpecificOutput?.additionalContext || '';
  const guard = (tool_input, opts = {}, project = cwd, at = clock) => check({cwd:project,tool_name:tool_input.command?'Bash':'Agent',tool_input}, {env:{...env,...opts},home,now:new Date(at)});
  const line = (mode='glm', at=clock) => render({cwd}, {env:{...env,CC_WORKER_MODE:mode},home,nowMs:Date.parse(at)});
  return {home, cwd, dir, file, write, env, launch, hook, session, guard, line, router};
}

test('owner commands: stop and report, validate, refuse unattended and protect from model even at L0', t => {
  const {hook,launch,guard,file} = fixture(t);
  for (const cmd of ['use glm','top on']) {
    for (const extra of [{CLAUDE_CODE_SESSION_ATTENDED:'0'},{CLAUDE_CODE_ENTRYPOINT:'sdk-cli'}]) {
      const r = hook('/bajzi:'+cmd,extra); assert.deepEqual(r,{decision:'block',reason:'/bajzi:'+cmd.split(' ')[0]+' works only in an interactive session (the owner types it).'});
    }
    for (const command of ['worker --'+cmd,`bash -c "worker --${cmd}"`,`worker.cmd --${cmd}`])
      for (const mode of ['glm','claude']) assert.equal(guard({command},{CC_WORKER_MODE:mode})?.kind,'deny');
  }
  assert.ok(!fs.existsSync(file('use')));
  for (const [cmd, report] of [['use', /^Machine switch: both\./], ['top', /^Top projects on this machine.*:\n\(none\)$/]]) {
    const r = hook('/bajzi:'+cmd);
    assert.equal(r.continue,false); assert.equal(r.decision,'block'); assert.equal(r.stopReason,r.reason);
    assert.match(r.stopReason,report);
  }
  assert.ok(!fs.existsSync(file('use')) && !fs.existsSync(file('top-projects')));
  for (const word of ['glm','gpt','both']) {
    const r = hook('/bajzi:use '+word,{CLAUDECODE:'1'}); assert.equal(r.continue,false); assert.match(r.stopReason,new RegExp('^Done: machine switch is now '+word+'\\.')); assert.match(r.stopReason,/running.*finish/i);
    assert.equal(fs.readFileSync(file('use'),'utf8').trim(),word);
    assert.equal(launch('worker',['--use',word]).status,0);
  }
  assert.match(hook('/bajzi:use none').stopReason,/^Nothing changed: usage: .*bajzi:level 0/);
  assert.equal(launch('worker',['--use','bad']).status,64);
  assert.match(hook('/bajzi:top bad').stopReason,/^Nothing changed: usage:/);
});

test('top on outside a git repo uses the hook and CLI refusal prefixes', t => {
  const {hook,launch,file} = fixture(t);
  assert.match(hook('/bajzi:top on').stopReason, /^Nothing changed: run this in the project repository\./);
  const r = launch('worker',['--top','on']);
  assert.equal(r.status,64);
  assert.match(r.stderr, /^\[worker\] refused: run this in the project repository\./);
  assert.equal(fs.existsSync(file('top-projects')),false);
});

test('77 precedes peak and quota; interactive warns but runs; other provider unaffected', t => {
  const {write,launch} = fixture(t);
  for (const [off,on] of [['gpt','glm'],['glm','gpt']]) {
    write('use',`\uFEFF ${on.toUpperCase()} \r\nother`);
    const r = launch(off, ['--print'], {CC_ROUTER_NOW:peak});
    assert.equal(r.status,77); assert.equal(r.stdout,''); assert.match(r.stderr,/L2.*SAVER-USE.md.*not retry/i);
    assert.equal(launch(on).status,0);
    const manual = launch(off,[]); assert.equal(manual.status,0); assert.match(manual.stderr,/off/i);
  }
  for (const w of ['','typo']) { write('use',w); assert.equal(launch('glm').status,0); }
  assert.equal(launch('glm',undefined,{CC_ROUTER_NOW:'2027-01-02T07:00:00Z'}).status,0);
});

test('quota trip and expiry on both launchers, overlapping owner switch and two outages', t => {
  const {launch,file,hook,session} = fixture(t);
  for (const [p,FAIL] of [['glm',limit],['gpt','API Error: 429 {"type":"usage_limit_reached","resets_at":'+(nowMs/1000+252)+'}']]) {
    const r = launch(p,undefined,{FAIL}); assert.equal(r.status,76,r.stderr); assert.match(r.stderr,/until/);
    assert.ok(!fs.existsSync(file('use')));
    const again = launch(p); assert.equal(again.status,76); assert.equal(again.stdout,'');
    assert.equal(launch(p,undefined,{CC_ROUTER_NOW:'2026-12-29T01:04:12Z'}).status,0);
  }
  assert.match(hook('/bajzi:use both').stopReason,/outage.*GLM/i);
  assert.match(launch('glm').stderr,/park.*ONE info card/);
  assert.match(session('glm'),/park.*ONE info card/);
  hook('/bajzi:use gpt'); assert.equal(launch('glm').status,77);
  fs.unlinkSync(file('glm-limit.json')); assert.match(launch('gpt').stderr,/park.*ONE info card/);
});

for (const p of ['glm','gpt']) {
  const until = '2027-01-02T01:05:00Z';
  const name = p.toUpperCase();
  test(`${name}: quota expires at 30 minutes or reset; allow at most five minutes of clock skew`, t => {
    const {home,write} = fixture(t);
    const {effective} = require('../lib/provider-use');
    const off = (seen, at = nowMs, reset = until) => {
      write(p+'-limit.json',JSON.stringify({reason:'monthly',until:reset,seen}));
      return effective(home,at).off[p];
    };
    for (const seen of [undefined,null,nowMs,'bad','2026-12-29T01:00:00','2026-12-29T01:05:00.001Z'])
      assert.equal(off(seen),null);
    assert.equal(off('2026-12-29T01:05:00Z').until,until);
    assert.equal(off(clock,nowMs+1800000-1).until,until);
    assert.equal(off(clock,nowMs+1800000),null);
    assert.equal(off(clock,nowMs+60000,'2026-12-29T01:01:00Z'),null);
  });

  test(`${name}: status line, saver guard, SessionStart and router agree before and after recheck`, t => {
    const {line,guard,session,launch,write} = fixture(t);
    const reviewer = {subagent_type:'bajzi:reviewer',model:'opus'};
    const local = require('../lib/provider-use').localTime(Date.parse(until),nowMs);
    write(p+'-limit.json',JSON.stringify({reason:'monthly',until,seen:clock}));
    for (const [at,blocked] of [['2026-12-29T01:29:00Z',true],['2026-12-29T01:31:00Z',false]]) {
      const opts = {CC_ROUTER_NOW:at};
      const status = line('glm',at);
      const label = blocked ? `${name} off monthly -> ${local}` : `${name} on`;
      assert.ok(status.split(' · ').includes(label),status); // no extra width for the recheck note
      assert.equal(guard(reviewer,{},undefined,at)?.kind,blocked ? 'deny' : undefined);
      assert.equal(session('glm',opts).includes('SAVER-USE override:'),blocked);
      assert.equal(launch('worker',['--use'],opts).stdout.includes('recheck quota within 30 minutes'),blocked);
      assert.equal(launch(p,undefined,opts).status,blocked ? 76 : 0);
    }
    write('use',p === 'glm' ? 'gpt' : 'glm');
    assert.equal(launch(p,undefined,{CC_ROUTER_NOW:'2026-12-29T01:31:00Z'}).status,77);
  });
}

test('simultaneous routers leave one complete outage file and no temporary files', async t => {
  const {cwd,env,router,file,dir} = fixture(t);
  const results = await Promise.allSettled([1,2].map(() => promisify(execFile)(process.execPath,[router,'-p','run'],{cwd,env:{...env,CC_ROUTER_ENTRY:'glm',FAIL:limit}})));
  for (const r of results) assert.equal(r.reason.code,76);
  assert.equal(JSON.parse(fs.readFileSync(file('glm-limit.json'))).reason,'5h');
  assert.ok(!fs.readdirSync(dir).some(f => f.endsWith('.tmp')));
});

test('bad files fail open; no reset uses a hidden 30-minute retry; rate/plan and prose are not outages', t => {
  const {write,launch,line,file} = fixture(t);
  for (const text of ['oops','null','{}',...['oops','2099-01-01T00:00:00Z','2026-12-29T00:59:00Z'].map(until=>JSON.stringify({until,reason:'5h',seen:clock}))]) {
    write('glm-limit.json',text); assert.equal(launch('glm').status,0); assert.match(line(),/GLM on/);
  }
  for (const code of [1302,1305,1311]) assert.equal(launch('glm',undefined,{FAIL:`[${code}][weekly usage limit reached]`}).status,1);
  assert.equal(launch('gpt',undefined,{FAIL:'API Error: 429 rate limit reached for requests'}).status,1);
  assert.equal(launch('gpt',undefined,{FAIL:'Example: usage limit reached'}).status,1);
  assert.equal(launch('glm',undefined,{FAIL:'[1308][Usage limit reached]'}).status,76);
  assert.match(line(),/GLM off 5h -> \?/); assert.equal(launch('glm').status,76);
  assert.equal(launch('glm',undefined,{CC_ROUTER_NOW:'2026-12-29T01:30:00Z'}).status,0);
  fs.unlinkSync(file('glm-limit.json')); fs.mkdirSync(file('glm-limit.json')); fs.mkdirSync(file('use'));
  assert.match(line(),/GLM on/); assert.equal(launch('glm').status,0);
});

test('UTC+8 samples, rollover, Budapest winter and summer, invalid dates', () => {
  const {parseReset,localTime} = require('../lib/provider-use');
  for (const [sample,iso,local] of [['2026-12-08 06:27:05','2026-12-07T22:27:05.000Z','23:27'],['2026-12-29 09:04:12','2026-12-29T01:04:12.000Z','02:04'],['2026-07-08 06:27:05','2026-07-07T22:27:05.000Z','00:27']]) {
    const ms = parseReset('reset at '+sample); assert.equal(new Date(ms).toISOString(),iso);
    assert.equal(localTime(ms,ms,'Europe/Budapest'),local);
  }
  for (const s of ['','bad','2026-02-30 09:00:00','2026-03-01 24:00:00']) assert.ok(Number.isNaN(parseReset('reset at '+s)));
});

test('status levels, owner, weekday peak, known long and short limits and refresh', t => {
  const {line,write,launch} = fixture(t);
  assert.doesNotMatch(line('claude'),/GPT on|GLM on/); assert.match(line('quality'),/GPT on/); assert.doesNotMatch(line('quality'),/GLM on/);
  assert.match(line('tight'),/GPT on.*GLM on/);
  assert.match(line('glm',peak),/GLM off peak -> /);
  write('use','glm'); assert.match(line('quality'),/GPT off \(you\)/);
  launch('glm',undefined,{FAIL:'[1310][Weekly usage limit reached. reset at 2027-01-02 09:05:00]'});
  assert.match(line(),/GLM off 7d -> Sat \d\d:05/);
  assert.match(line('glm','2027-01-02T01:05:00Z'),/GLM on/);
});

test('level overrides only when needed; reviewer in peak and outage; writers never pass', t => {
  const {session,write,guard,launch} = fixture(t);
  const base = ['claude','quality','glm','tight'].map(l=>session(l));
  write('use','both'); assert.deepEqual(['claude','quality','glm','tight'].map(l=>session(l)),base);
  for (const [only,word] of [['GPT','gpt'],['GLM','glm']]) {
    write('use',word); assert.equal(session('claude'),base[0]);
    assert.match(session('quality'),new RegExp(`L1, only ${only}`));
    assert.match(session('glm'),new RegExp(`L2, only ${only}`));
    assert.match(session('glm'),/sonnet, effort xhigh/);
    if (word === 'gpt') assert.doesNotMatch(session('glm'),/GLM writes the code: glm -p/);
    assert.equal(session('tight').trim().split('\n').length,base[3].trim().split('\n').length+1);
    assert.equal(guard({subagent_type:'bajzi:reviewer',model:'opus'})?.kind,'deny');
    assert.equal(guard({subagent_type:'bajzi:reviewer',model:'sonnet'}),null);
    assert.equal(guard({subagent_type:'bajzi:implementer',model:'sonnet'})?.kind,'deny');
  }
  write('use','both'); assert.match(session('glm',{CC_ROUTER_NOW:peak}),/L2, only GPT/);
  assert.equal(guard({subagent_type:'bajzi:reviewer',model:'opus'},{},undefined,peak)?.kind,'deny');
  launch('glm',undefined,{FAIL:limit}); assert.match(session('glm'),/02:04/);
});

test('top list resolves main and linked worktrees and ignores bad lines', t => {
  const {home,cwd,env,write,hook,launch,guard,session,line} = fixture(t);
  const git = (...args) => execFileSync('git',args,{cwd,env,stdio:'ignore'});
  git('init','-q'); git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','init');
  const wt = path.join(home,'linked'); git('worktree','add','--detach',wt);
  write('use','gpt'); write('top-projects','wrong\n../bad\n'); assert.doesNotMatch(hook('/bajzi:top').stopReason,/wrong|bad/);
  assert.match(hook('/bajzi:top on',{CLAUDECODE:'1'},wt).stopReason,/^Done: this repo is now a top project\./);
  assert.ok(hook('/bajzi:top').stopReason.includes(cwd)); assert.match(line(),/top/i);
  assert.match(session('glm'),/opus, effort high/);
  for (const model of ['opus','sonnet']) assert.equal(guard({subagent_type:'bajzi:reviewer',model},{},wt),null);
  assert.equal(guard({subagent_type:'general-purpose',model:'opus'})?.kind,'deny');
  assert.equal(launch('worker',['--top','off']).status,0); assert.doesNotMatch(line(),/\btop\b/i);
});

test('night classifier parks provider exits even with quota-like output', t => {
  const {env,cwd,file,write} = fixture(t); write('log','hit your weekly limit');
  const runner = fs.readFileSync(path.join(root,'skills/night-run/run.sh'),'utf8');
  const classifier = runner.match(/^classify_result\(\)\{[^]*?^\}/m)[0];
  for (const rc of [75,76,77]) assert.equal(execFileSync('bash',['-c',`${classifier}\nclassify_result story ${rc} "$1"; printf %s "$CLASS_TOKEN"`,'_',file('log')],{cwd,env,encoding:'utf8'}),'BLOCKED-provider');
});

test('provider inputs are protected even outside the saver gate and in split sessions', t => {
  const {guard,file} = fixture(t);
  for (const name of ['top-projects','use','glm-limit.json','gpt-limit.json']) {
    for (const extra of [{},{CC_WORKER_MODE:'claude'},{BAJZI_SANDBOX:'1'}]) {
      assert.equal(guard({command:`printf gpt > ${file(name)}`},extra)?.kind,'deny');
    }
  }
});

test('provider messages, not example output, identify long windows and invalid resets', () => {
  const {quota} = require('../lib/provider-use');
  assert.equal(quota('glm','Example: '+limit,nowMs),null);
  assert.equal(quota('gpt','API Error: 429 monthly usage limit reached',nowMs).reason,'monthly');
  for (const date of ['2099-01-01 09:00:00','2026-02-31 01:23:45','2026-12-29 08:00:00']) {
    const o = quota('glm',`[1310][Weekly usage limit reached; reset at ${date}]`,nowMs);
    assert.equal(o.reason,'7d'); assert.equal(o.unknown,true); assert.equal(Date.parse(o.until)-nowMs,1800000);
  }
});

test('SessionStart only advertises a quota recheck when new work can use it', t => {
  const {write,session} = fixture(t);
  const note = /recheck quota within 30 minutes/;
  write('glm-limit.json',JSON.stringify({reason:'7d',until:'2027-01-02T01:05:00Z',seen:clock}));
  assert.match(session('glm'),note);
  write('use','gpt');
  assert.doesNotMatch(session('glm'),note);
  write('use','both');
  write('glm-limit.json',JSON.stringify({reason:'5h',until:'2026-12-29T09:00:00Z',seen:peak}));
  assert.doesNotMatch(session('glm',{CC_ROUTER_NOW:peak}),note);
});

for (const [day, seenTime, asked, reset, promise] of [
  ['2026-12-29', '05:50', '05:50', '11:00', false],
  ['2026-12-29', '05:20', '05:25', '11:00', true],
  ['2026-12-29', '05:25', '05:45', '11:00', true],
  ['2026-12-29', '05:50', '05:50', '05:59', true],
  ['2026-12-29', '05:50', '05:50', '06:00', false],
  ['2027-01-02', '05:50', '05:50', '11:00', true],
]) test(`GLM recheck promise: ${day} seen ${seenTime}, asked ${asked}, reset ${reset}`, t => {
  const {home,write,launch} = fixture(t);
  const {effective,canRecheck} = require('../lib/provider-use');
  const at = time => `${day}T${time}:00Z`;
  const now = Date.parse(at(asked));
  const hit = {reason:'5h',until:at(reset),seen:at(seenTime)};
  write('glm-limit.json',JSON.stringify(hit));
  const r = launch('glm',undefined,{CC_ROUTER_NOW:at(asked)});
  assert.equal(r.status,76);
  assert.equal(r.stderr.includes('recheck within 30 minutes'),promise,r.stderr);
  assert.equal(canRecheck(effective(home,now),'glm'),promise);
  assert.equal(canRecheck(effective(home,now,true),'glm'),true);
  assert.equal(canRecheck(effective(home,now,false,{gpt:hit}),'gpt'),true);
});

test('new quota report before peak uses the report time before a saved observation exists', t => {
  const {home} = fixture(t);
  const {effective,canRecheck} = require('../lib/provider-use');
  const state = effective(home,Date.parse('2026-12-29T05:50:00Z'),false,
    {glm:{reason:'5h',until:'2026-12-29T11:00:00Z'}});
  assert.equal(canRecheck(state,'glm'),false);
});

test('GLM quota refusal during peak does not promise a recheck before peak ends', t => {
  const {write,launch} = fixture(t);
  const until = '2027-01-02T01:05:00Z';
  write('glm-limit.json',JSON.stringify({reason:'7d',until,seen:'2026-12-29T05:50:00Z'}));
  const r = launch('glm',undefined,{CC_ROUTER_NOW:'2026-12-29T06:05:00Z'});
  assert.equal(r.status,76);
  assert.ok(r.stderr.includes('7d quota until '+until));
  assert.match(r.stderr,/Do not retry/);
  assert.doesNotMatch(r.stderr,/within 30 minutes/);
});

test('overlapping GLM outages display the later reset on every surface', t => {
  const {write,line,session,launch} = fixture(t);
  const until = '2027-01-02T01:05:00Z';
  write('glm-limit.json',JSON.stringify({reason:'7d',until,seen:peak}));
  const local = require('../lib/provider-use').localTime(Date.parse(until),Date.parse(peak));
  assert.ok(line('glm',peak).includes('GLM off 7d -> '+local));
  assert.match(session('glm',{CC_ROUTER_NOW:peak}),/GLM off 7d -> Sat 02:05/);
  const r = launch('glm',undefined,{CC_ROUTER_NOW:peak});
  assert.equal(r.status,76); assert.ok(r.stderr.includes('7d quota until '+until));
  const later = '2026-12-29T08:31:00Z';
  assert.match(line('glm',later),/GLM off peak/);
  assert.equal(launch('glm',undefined,{CC_ROUTER_NOW:later}).status,75);
  write('glm-limit.json',JSON.stringify({reason:'5h',until:'2026-12-29T09:00:00Z',seen:peak}));
  assert.match(line('glm',peak),/GLM off peak/);
  assert.equal(launch('glm',undefined,{CC_ROUTER_NOW:peak}).status,75);
});

test('slow git resolves top projects; failed git is reported and does not allow Opus', {skip:process.platform==='win32'}, t => {
  const {cwd,dir,file,write,guard,hook} = fixture(t);
  fs.mkdirSync(path.join(cwd,'.git'));
  const prev = process.env.PATH;
  t.after(() => { process.env.PATH = prev; });
  process.env.PATH = dir+path.delimiter+prev;
  const env = {PATH:process.env.PATH};
  write('git','#!/bin/sh\nsleep 1\npwd | sed "s|$|/.git|"\n'); fs.chmodSync(file('git'),0o755);
  write('use','glm');
  assert.ok(hook('/bajzi:top on',env).stopReason.includes(cwd));
  const reviewer = {subagent_type:'bajzi:reviewer',model:'opus'};
  assert.equal(guard(reviewer),null);
  write('git','#!/bin/sh\nexit 2\n');
  assert.match(hook('/bajzi:top off',env).stopReason,/git failed/i);
  assert.equal(guard(reviewer)?.kind,'deny');
});
