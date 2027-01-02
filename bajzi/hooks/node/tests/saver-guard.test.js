'use strict';
// saver-guard.js: a session on an Anthropic provider follows its saver table because the guard refuses what it forbids.
// Refusals 1 and 2 are live from L1 up. L1 adds the explicit Opus reviewer and Haiku Explore/Plan
// to the Fable critic and Haiku web-fetch permitted at L3 on Claude. Neither level allows Claude writers.
// L2 keeps the read-only helpers (Explore/Plan and web-fetch on Haiku, bajzi:reviewer, bajzi:plan-critic).
// Even a valid legacy approval cannot open Claude writers.
// Every check() call gets an injected env, home, tmpdir and clock: never process.env (the worker
// shim exports BAJZI_SESSION_LEVEL) and never the real time. The status dir the heartbeat writes to comes from that
// injected home too, so no test touches the real one.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir } = require('./helpers');
const { check } = require('../saver-guard');

const NOON = new Date('2026-10-06T12:00:00Z');   // outside the 06:00-10:00 UTC peak
const PEAK = new Date('2026-10-06T07:00:00Z');
const GLM_URL = 'https://api.z.ai/api/anthropic';
// The owner's fallback marker (worker --fallback-ok writes it under <home>/.claude/bajzi/): by default valid at NOON and at PEAK.
const FALLBACK = c => path.join(c.home, '.claude', 'bajzi', 'fallback-ok.json');
const marker = (c, until = '2026-10-06T13:00:00.000Z', reason = 'peak') => put(FALLBACK(c), JSON.stringify({ until, reason, set: '2026-10-06T06:30:00.000Z' }));
const EXPIRED = '2026-10-06T11:00:00.000Z';

// Separate dirs: a cwd under the injected tmpdir would make every write "allowed".
function ctx(env = {}, now = NOON, runtime = true) {
  const cwd = tmpDir('bajzi-sgc-');
  const home = tmpDir('bajzi-sgh-');
  const tmp = tmpDir('bajzi-sgt-');
  if (runtime) fs.mkdirSync(path.join(cwd, 'runtime'));   // the guard never creates runtime/ (its log lives there): a project that has it
  return { cwd, home, tmp, opts: { env, home, now, tmpdir: tmp, posixTmp: '' } };   // posixTmp '': tests live under the real /tmp on Linux; the F1 test turns it on
}
const call = (c, tool_name, tool_input, extra = {}) =>
  check(Object.assign({ session_id: 's1', hook_event_name: 'PreToolUse', cwd: c.cwd, tool_name, tool_input }, extra), c.opts);
const edit = (c, file, extra) => call(c, 'Edit', { file_path: file, old_string: 'a', new_string: 'b' }, extra);
const bash = (c, command, tool = 'Bash') => call(c, tool, { command });
const agent = (c, subagent_type, tool = 'Agent') => call(c, tool, subagent_type === undefined ? { prompt: 'x' } : { prompt: 'x', subagent_type });
const isDeny = (d, msg) => assert.ok(d && d.kind === 'deny' && d.rule === 'saver-guard', `${msg}: ${JSON.stringify(d)}`);
const rawLog = c => { try { return fs.readFileSync(path.join(c.cwd, 'runtime', 'routing-violations.log'), 'utf8'); } catch { return ''; } };
// The guard's lines without the one heartbeat line each session writes first (the heartbeat has its own tests).
const logOf = c => rawLog(c).replace(/^[^\n]*\tcause=heartbeat[^\n]*\n/gm, '');
const ISO = '2026-10-06T12:00:00Z';
const line = (level, tool, rule, tail = '', cause = 'blocked') => `${ISO}\tlevel=${level}\tcause=${cause}\ttool=${tool}\trule=${rule}\tsid=s1${tail}\n`;
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test('gate closed: a level file alone never activates the guard', () => {
  const c = ctx({});
  put(path.join(c.home, '.claude', 'worker-mode'), 'tight\n');
  assert.strictEqual(edit(c, 'src/x.js'), null);
  assert.strictEqual(call(Object.assign({}, c, { opts: Object.assign({}, c.opts, { env: { CC_WORKER_MODE: ' \t' } }) }), 'Edit', { file_path: 'src/x.js' }), null);
});

test('gate: day-run in <home>/.claude/bajzi-mode opens it; an existing <cwd>/runtime/bajzi-mode alone decides', () => {
  const c = ctx({});
  put(path.join(c.home, '.claude', 'worker-mode'), 'glm\n');
  put(path.join(c.home, '.claude', 'bajzi-mode'), ' Day-Run \r\n');
  isDeny(edit(c, 'src/x.js'), 'home day-run');
  put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'off\n');
  assert.strictEqual(edit(c, 'src/x.js'), null);
  put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'day-run\n');
  fs.rmSync(path.join(c.home, '.claude', 'bajzi-mode'));
  isDeny(edit(c, 'src/x.js'), 'cwd day-run');
});

test('L0: null', () => {
  for (const lvl of ['claude', 'nonsense']) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    assert.strictEqual(edit(c, 'src/x.js'), null, lvl);
    assert.strictEqual(agent(c, 'general-purpose'), null, lvl);
    assert.strictEqual(bash(c, 'sed -i s/a/b/ x.js'), null, lvl);
  }
});

const SAVER_LEVELS = [['quality', 1], ['glm', 2], ['tight', 3]];
const withModel = (c, t, model, tool = 'Agent') => call(c, tool, { prompt: 'x', subagent_type: t, model, effort: 'high' });

const HAIKU = ['haiku', 'claude-haiku-4-5', 'HAIKU'];
const NOT_HAIKU = [undefined, '', 'opus', 'sonnet', 'claude-opus-5-5', 'haikux', 'haiku,opus'];
const FABLE = ['fable', 'claude-fable-5-2', 'FABLE'];
const NOT_FABLE = [undefined, '', 'opus', 'sonnet', 'haiku', 'claude-sonnet-5-5', 'fablex', 'claude-opus-5-2'];
// An allowed dispatch is counted too: cause=allow, the type and model asked for.
const re = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');   // a literal inside a RegExp
const allowLine = (lvl, tool, t, model) => new RegExp(`\\tlevel=${lvl}\\tcause=allow\\ttool=${tool}\\trule=r1-agent\\tsid=s1\\tagent=${re(t)}${model ? `\\tmodel=${re(model)}` : ''}\\n$`);

// Q6: web-fetch only reads pages, so it passes on Haiku at every saver level.
test('routing full T1 (Q6): web-fetch passes on Haiku at L1, L2 and L3; without a model, or on any other one, it is refused', () => {
  for (const [lvl, n] of SAVER_LEVELS) for (const tool of ['Agent', 'Task']) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    for (const model of HAIKU) {
      assert.strictEqual(withModel(c, 'web-fetch', model, tool), null, `${lvl} ${tool} web-fetch ${model}`);
      assert.match(logOf(c), allowLine(lvl, tool, 'web-fetch', model.trim()), `${lvl} ${tool} web-fetch ${model}`);
    }
    for (const model of NOT_HAIKU) {
      isDeny(model === undefined ? agent(c, 'web-fetch', tool) : withModel(c, 'web-fetch', model, tool), `${lvl} ${tool} web-fetch "${model}"`);
    }
  }
});

// Q1: Haiku may read whenever the table says so, outside the busy hours too.
test('routing full T2 (Q1): at L2 Explore/Plan pass on Haiku (peak window or not), bajzi:reviewer and bajzi:plan-critic follow project rules; Explore/Plan without Haiku, claude-code-guide and other types are refused', () => {
  for (const now of [NOON, PEAK]) {
    const c = ctx({ CC_WORKER_MODE: 'glm' }, now);
    let passes = 0, denies = 0;
    for (const tool of ['Agent', 'Task']) {
      for (const t of ['Explore', 'Plan']) {
        for (const model of HAIKU) { assert.strictEqual(withModel(c, t, model, tool), null, `${tool} ${t} ${model}`); passes++; }
        for (const model of NOT_HAIKU) { isDeny(model === undefined ? agent(c, t, tool) : withModel(c, t, model, tool), `${tool} ${t} "${model}"`); denies++; }
      }
      for (const t of ['bajzi:reviewer', 'BAJZI:Reviewer', 'bajzi:plan-critic']) for (const model of ['sonnet', 'opus', 'fable', undefined]) {
        const result = model === undefined ? agent(c,t,tool) : withModel(c,t,model,tool);
        if (now === PEAK && (t === 'bajzi:plan-critic' ? model === 'opus' : model !== 'sonnet')) {
          isDeny(result, `${tool} ${t} ${model}`); denies++;
        } else { assert.strictEqual(result, null, `${tool} ${t} ${model}`); passes++; }
      }
      for (const t of ['claude-code-guide', 'general-purpose', 'explore', 'PLAN', 'statusline-setup']) { isDeny(agent(c, t, tool), `${tool} ${t}`); denies++; }
    }
    const lines = logOf(c).split('\n').filter(Boolean);
    assert.strictEqual(lines.length, passes + denies, 'each pass writes one allow line, each deny one blocked line');
    assert.strictEqual(lines.filter(l => l.includes('\tcause=allow\t')).length, passes, 'one allow line per pass');
    assert.ok(lines.filter(l => l.includes('\tcause=allow\t')).every(l => /^2026-\d\d-\d\dT[\d:]+Z\tlevel=glm\tcause=allow\ttool=(Agent|Task)\trule=r1-agent\tsid=s1\tagent=\S+(\tmodel=\S+)?/.test(l)), logOf(c));
  }
});

for (const lvl of ['quality', 'light']) test(`L1 ${lvl}: only Opus review, Fable critic and Haiku readers pass, even with a fallback marker`, () => {
  const c = ctx({ CC_WORKER_MODE: lvl });
  marker(c);
  for (const tool of ['Agent', 'Task']) {
    assert.strictEqual(withModel(c, 'bajzi:reviewer', 'opus', tool), null);
    assert.match(logOf(c), allowLine('quality', tool, 'bajzi:reviewer', 'opus'));
    for (const model of [undefined, '', 'sonnet', 'haiku', 'fable', 'opus-fast', 'claude-opus-5-5']) {
      const d = model === undefined ? agent(c, 'bajzi:reviewer', tool) : withModel(c, 'bajzi:reviewer', model, tool);
      isDeny(d, `${tool} reviewer ${model}`);
      assert.match(d.reason, /at L1 the reviewer runs with model opus/);
    }
    for (const model of FABLE) assert.strictEqual(withModel(c, 'bajzi:plan-critic', model, tool), null);
    for (const model of NOT_FABLE) isDeny(withModel(c, 'bajzi:plan-critic', model, tool), `critic ${model}`);
    for (const t of ['Explore', 'Plan', 'web-fetch']) {
      for (const model of HAIKU) assert.strictEqual(withModel(c, t, model, tool), null);
      for (const model of NOT_HAIKU) isDeny(withModel(c, t, model, tool), `${t} ${model}`);
    }
    for (const t of [...WRITERS, 'general-purpose', 'claude-code-guide', undefined]) {
      for (const model of ['haiku', 'sonnet', 'opus', 'fable']) {
        const d = withModel(c, t, model, tool);
        isDeny(d, `${tool} ${t} ${model}`);
        assert.match(d.reason, /GPT_MODEL=sol.*GPT_MODEL=astra.*gpt -p .*--settings "/);
        assert.match(d.reason, /GPT sol low -> GPT sol high -> real programming/);
        assert.match(d.reason, /GPT off: use L1, only GLM/); assert.doesNotMatch(d.reason, /fallback-ok/);
      }
    }
  }
  isDeny(edit(c, 'src/x.js'), `${lvl} main-thread Edit`);
});

// Refusal 1 on a Claude main at L3 (web-fetch tested separately).
test('routing full R1 (Q5): at L3 on Claude every Agent/Task call is refused, any type, any model, except bajzi:plan-critic on Fable; the marker changes nothing', () => {
  const TYPES = ['Explore', 'Plan', 'claude-code-guide', 'bajzi:reviewer', 'bajzi:plan-critic', 'general-purpose', 'statusline-setup', undefined, '', ...WRITERS];
  const lvl = 'tight', n = 3;
  for (const tool of ['Agent', 'Task']) {
    const c = ctx({ CC_WORKER_MODE: lvl }); marker(c);
    for (const from of [{}, { agent_id: 'a1', agent_type: 'bajzi:plan-critic' }]) {
      for (const t of TYPES) for (const model of t === 'bajzi:plan-critic' ? NOT_FABLE : [...NOT_FABLE, 'fable', 'claude-fable-5-2']) {
        const d = model === undefined ? agent(c, t, tool) : withModel(c, t, model, tool);
        isDeny(d, `${lvl} ${tool} ${JSON.stringify([t, model])}`);
        assert.match(d.reason, new RegExp(`^saver-guard: this session is at L${n} \\(${lvl}\\) but runs on Claude: this is `));
      }
      for (const model of FABLE) {
        assert.strictEqual(call(c, tool, { prompt: 'x', subagent_type: 'bajzi:plan-critic', model }, from), null, `${lvl} ${tool} plan-critic ${model} from ${JSON.stringify(from)}`);
      }
    }
    const lines = logOf(c).split('\n').filter(Boolean);
    assert.ok(lines.every(l => new RegExp(`\tlevel=${lvl}\tcause=(allow|blocked)\ttool=${tool}\trule=r1-agent\tsid=s1(\tagent=[^\t\n]*)?`).test(l)), logOf(c));   // no type stated: no agent key
    assert.ok(lines.some(l => l.includes('\tagent=bajzi:implementer\tmodel=sonnet')), 'the log names the type and model asked for');
  }
});

// The deny text names the class and prints the ready forms of its table row; {{WORKER_SETTINGS}} is the package deny list when the guard finds it.
// The reviewer names the cross-family external path and the plan critic its Fable exemption + G54 fallback; neither prints the FLASH/GPT sol low forms.
test('routing full R1: the deny names the class of helper and prints the ready forms of its table row', () => {
  const forms = /FLASH: glm -p --permission-mode bypassPermissions --settings "(.+?)" --model haiku --effort high "<task>"\. GPT: GPT_MODEL=sol GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings "\1" "<task>"\./;
  const classes = [['Explore', 'a Claude search helper'], ['Plan', 'a Claude planning helper'], ['claude-code-guide', 'a Claude guide helper'],
    ['web-fetch', 'a web-fetch on anything but Haiku'], ['bajzi:fixer', 'a Claude writer sub-agent'], ['general-purpose', 'a Claude sub-agent']];
  const lvl = 'tight';
  for (const [t, cls] of classes) {
    const reason = agent(ctx({ CC_WORKER_MODE: lvl }), t).reason;
    assert.ok(reason.includes(`this is ${cls}`), `${lvl} ${t}: ${reason}`);
    const m = forms.exec(reason);
    assert.ok(m, `${lvl} ${t}: the worker forms`);
    assert.ok(m[1] === '{{WORKER_SETTINGS}}' || fs.existsSync(m[1]), `settings path ${m[1]}`);
    assert.doesNotMatch(reason, /fallback writers pass/, 'the level promises no card-gated fallback');
  }
  const root = tmpDir('bajzi-sgplug-');   // an installed plugin: its deny list is named, by its own path
  put(path.join(root, 'lib', 'worker-deny.settings.json'), '{}');
  const reason = agent(ctx({ CC_WORKER_MODE: 'tight', CLAUDE_PLUGIN_ROOT: root }), 'Explore').reason;
  assert.match(reason, new RegExp(`--settings "${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/lib/worker-deny\\.settings\\.json" --model haiku`));
  const g54 = /G54: glm -p --permission-mode bypassPermissions --settings "(.+?)" --effort high "<task>"\./;
  const r = agent(ctx({ CC_WORKER_MODE: lvl }), 'bajzi:reviewer').reason;
  assert.ok(r.includes('this is a Claude reviewer'), `${lvl} reviewer: ${r}`);
  assert.match(r, /Reviews by writer family.*GPT -> G54 xhigh.*GPT sol medium.*GPT astra high/, `${lvl} reviewer: ${r}`);
  assert.doesNotMatch(r, /FLASH|GPT_MODEL=sol/, `${lvl} reviewer: no FLASH or GPT sol low form`);
  const p = agent(ctx({ CC_WORKER_MODE: lvl }), 'bajzi:plan-critic').reason;
  assert.ok(p.includes('a plan critic: only bajzi:plan-critic with model fable passes here (Fable, at L1 and L3; the harm-plan verdict needs Fable)'), `${lvl} plan-critic: ${p}`);
  const m = g54.exec(p);
  assert.ok(m && p.includes('Its fallback G54 high -> park: G54: glm -p'), `${lvl} plan-critic: ${p}`);
  assert.ok(m[1] === '{{WORKER_SETTINGS}}' || fs.existsSync(m[1]), `settings path ${m[1]}`);
  assert.doesNotMatch(p, /FLASH|GPT_MODEL=sol/, `${lvl} plan-critic: no FLASH or GPT sol low form`);
});

const WRITERS = ['bajzi:implementer', 'bajzi:implementer-risk', 'implementer-risk', 'BAJZI:Implementer-Risk', 'bajzi:fixer'];
const NOT_FALLBACK_MODELS = [undefined, '', 'opus', 'claude-opus-5-5', 'haikux', 'sonnet-fast', 'fable', 'haiku,opus'];
// Every writer deny opens with its level.
const AT_LEVEL = n => new RegExp(`saver-guard: this session is at L${n} (?:\\(${['', 'quality', 'glm', 'tight'][n]}\\) )?but runs on Claude`);   // L1/L3 name the level word, the L2 text does not

test('Saver T3: without the fallback marker general-purpose is refused at L1, L2 and L3, and the three writer agents with no model, on opus or in any other form', () => {
  for (const [lvl, n] of SAVER_LEVELS) {
    for (const env of [{ CC_WORKER_MODE: lvl }, { CC_WORKER_MODE: lvl, ANTHROPIC_BASE_URL: 'https://api.anthropic.com/' }]) {
      const c = ctx(env);
      for (const tool of ['Agent', 'Task']) {
        for (const model of ['haiku', 'sonnet', 'opus', undefined]) {
          const d = model === undefined ? agent(c, 'general-purpose', tool) : withModel(c, 'general-purpose', model, tool);
          isDeny(d, `${lvl} ${tool} general-purpose ${model}`);
          assert.match(d.reason, AT_LEVEL(n));
        }
        for (const t of WRITERS) {
          for (const model of [...NOT_FALLBACK_MODELS, 'haiku', 'sonnet']) {
            const d = withModel(c, t, model, tool);
            isDeny(d, `${lvl} ${tool} ${t} "${model}"`);
            assert.match(d.reason, AT_LEVEL(n));
            // L2 carries the card-gated fallback; L3 promises none
            if (n === 2) assert.match(d.reason, /Provider off: use SAVER-USE.md; never a Claude writer/);
            else assert.doesNotMatch(d.reason, /fallback writers pass/);
          }
        }
      }
    }
  }
});

// At L1 and L3 no marker opens a writer agent, so the text promises no card-gated fallback. L2 keeps its own.
test('the writer-agent deny at L1 and L3 carries the level rule, with a valid marker and in the peak window too; L2 keeps the card-gated text', () => {
  const l2 = ctx({ CC_WORKER_MODE: 'glm' });
  for (const now of [NOON, PEAK]) {
    const l3 = ctx({ CC_WORKER_MODE: 'tight' }, now);
    for (const [lvl, n] of [['quality', 1], ['tight', 3]]) {
      const c = ctx({ CC_WORKER_MODE: lvl }, now), marked = ctx({ CC_WORKER_MODE: lvl }, now);
      marker(marked);
      for (const tool of ['Agent', 'Task']) {
        for (const t of [...WRITERS, 'general-purpose']) {
          const d = withModel(c, t, 'sonnet', tool);
          isDeny(d, `${lvl} ${tool} ${t}`);
          if (n === 1) {
            assert.match(d.reason, /SAVER-L1.md.*GPT_MODEL=sol.*GPT_MODEL=astra.*park the task and post ONE info card/);
            assert.match(d.reason, /GPT off: use L1, only GLM/); assert.doesNotMatch(d.reason, /fallback-ok/);
          } else {
            assert.match(d.reason, new RegExp(`^saver-guard: this session is at L${n} \\(${lvl}\\) but runs on Claude: this is a Claude (writer sub-agent|sub-agent), refused here whatever its model, in the Z\\.ai peak window as outside it`));
            // a writer's work is a code write, which refusal 2 denies on the main thread at L1 and L3 too: its text offers the headless worker alone
            if (t !== 'general-purpose') { assert.match(d.reason, /as outside it\. Hand it to a headless worker: FLASH: /); assert.doesNotMatch(d.reason, /own thread/); }
            assert.match(d.reason, /FLASH: glm -p --permission-mode bypassPermissions --settings "/);
            assert.match(d.reason, /GPT: GPT_MODEL=sol GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings "/);
            assert.match(d.reason, /2 failed test rounds.*GPT sol high -> real programming.*Flash unavailable: GPT sol low -> GPT sol high/);
            assert.match(d.reason, /GLM and GPT both down: the task parks and ONE info card is posted per episode; never a Claude helper, and worker --fallback-ok opens nothing here/);
          }
          assert.doesNotMatch(d.reason, /fallback writers pass|never a reason to stop or to ask the owner/);
          assert.strictEqual(withModel(marked, t, 'sonnet', tool).reason, d.reason, `the marker changes nothing at ${lvl}, the text included`);
          if (n === 3) assert.strictEqual(withModel(l3, t, 'sonnet', tool).reason, d.reason);
          const r = withModel(l2, t, 'sonnet', tool).reason;
          assert.match(r, /never a reason to stop or to ask the owner.*gpt -p first: GPT_MODEL=astra GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings ".*Provider off: use SAVER-USE.md; never a Claude writer/);
          assert.notStrictEqual(r, d.reason, 'glm keeps its own text');
        }
      }
    }
  }
});

// Card-gated fallback: the owner approved a GLM peak or limit episode (the marker). The writer agents pass with model haiku or sonnet
// stated on the dispatch (an id of theirs, the [1m] suffix, any case) at L2 alone.
test('T6: a legacy marker cannot authorize a writer agent at any saver level', () => {
  const MODELS = ['haiku', 'sonnet', 'claude-haiku-4-5', 'claude-sonnet-5-5', 'claude-sonnet-4-5-20250929', 'sonnet[1m]', 'HAIKU', ' Sonnet '];
  for (const tool of ['Agent', 'Task']) {
    for (const t of WRITERS) {
      for (const model of MODELS) {
        const l2 = ctx({ CC_WORKER_MODE: 'glm' }); marker(l2);
        isDeny(withModel(l2,t,model,tool), `L2 ${tool} ${t} ${model}`);
        assert.match(logOf(l2), /level=glm\tcause=blocked.*rule=r1-agent/);
        const l3 = ctx({ CC_WORKER_MODE: 'tight' }); marker(l3);
        isDeny(withModel(l3, t, model, tool), `L3 ${tool} ${t} ${model}: the level has no fallback writer, marker or not`);
        assert.match(logOf(l3), new RegExp(`\tlevel=tight\tcause=blocked\ttool=${tool}\trule=r1-agent\tsid=s1\tagent=${re(t)}\tmodel=${re(model.trim())}\\n$`));
        isDeny(withModel(ctx({ CC_WORKER_MODE: 'light' }), t, model, tool), `L1 ${tool} ${t} ${model}`);
        const lit = ctx({ CC_WORKER_MODE: 'light' }); marker(lit);
        isDeny(withModel(lit, t, model, tool), `L1 ${tool} ${t} ${model}: the marker changes nothing at L1`);
        for (const lvl of ['glm', 'tight']) {
          isDeny(withModel(ctx({ CC_WORKER_MODE: lvl }), t, model, tool), `${lvl} ${tool} ${t} ${model}: no marker`);
          const old = ctx({ CC_WORKER_MODE: lvl }); marker(old, EXPIRED);
          isDeny(withModel(old, t, model, tool), `${lvl} ${tool} ${t} ${model}: expired marker`);
        }
      }
    }
    // with the marker: opus and no model are still refused, and so is everything that is not a writer agent of the table
    for (const lvl of ['glm', 'tight']) {
      const c = ctx({ CC_WORKER_MODE: lvl }); marker(c);
      for (const t of WRITERS) for (const model of NOT_FALLBACK_MODELS) isDeny(withModel(c, t, model, tool), `${lvl} ${tool} ${t} "${model}"`);
      for (const [t, model] of [['general-purpose', 'haiku'], ['general-purpose', 'sonnet'], ['implementer-risky', 'haiku'], ['bajzi:implementer-risk-x', 'sonnet']]) {
        isDeny(withModel(c, t, model, tool), `${lvl} ${tool} ${t} ${model}`);
      }
    }
    assert.strictEqual(withModel(ctx({ CC_WORKER_MODE: 'claude' }), 'general-purpose', 'opus', tool), null, 'L0: edits pass');
  }
});

test('T7: a legacy marker cannot authorize edits anywhere, including inside the project', () => {
  for (const extra of [{ BAJZI_SANDBOX: '1' }, {}]) {
    const lvl = 'glm';
    const tag = `${lvl} ${JSON.stringify(extra)}`;
    const c = ctx(Object.assign({ CC_WORKER_MODE: lvl }, extra)); marker(c);
    const w = (f, e) => call(c, 'Write', { file_path: f, content: 'x' }, e);
    for (const t of WRITERS) {
      isDeny(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: t }), `${tag} ${t} edit`);
      isDeny(w(path.join(c.cwd, 'lib', 'y.js'), { agent_id: 'a1', agent_type: t }), `${tag} ${t} Write`);
    }
    assert.match(logOf(c), /cause=blocked/);
    for (const t of ['bajzi:reviewer', 'bajzi:plan-critic', 'Explore', 'general-purpose', 'implementer-risky', 'bajzi:implementer-risk-x']) {
      isDeny(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: t }), `${tag} ${t} edit`);
    }
    // outside the project: no relaxation, not for the fallback writer (in a split session the tmpdir and the rest of ~/.claude too)
    const outside = [path.join(c.home, '.gitconfig'), '../outside/x.js'];
    if (extra.BAJZI_SANDBOX) outside.push(path.join(c.tmp, 'x'), path.join(c.home, '.claude', 'CLAUDE.md'));
    for (const f of outside) isDeny(edit(c, f, { agent_id: 'a1', agent_type: 'bajzi:fixer' }), `${tag} fixer ${f}`);
    for (const f of ['.git/hooks/pre-commit', '.git/config', '.githooks/pre-commit', 'runtime/worker-mode', '.claude/settings.local.json']) {
      isDeny(edit(c, f, { agent_id: 'a1', agent_type: 'bajzi:implementer' }), `${tag} implementer ${f}`);
    }
    // a shell write by the fallback writer is still judged like any other (in a split session the OS sandbox judges shell writes)
    if (!extra.BAJZI_SANDBOX) {
      isDeny(call(c, 'Bash', { command: 'echo x > src/x.js' }, { agent_id: 'a1', agent_type: 'bajzi:implementer' }), `${tag} implementer shell write`);
      assert.strictEqual(call(c, 'Bash', { command: 'cat > runtime/briefs/x.txt <<EOF\nx\nEOF' }, { agent_id: 'a1', agent_type: 'bajzi:implementer' }), null, `${tag} implementer brief write`);
    }
  }
  // at L3 the marker opens nothing: a writer sub-agent edits no more than any other, a note stays allowed
  for (const extra of [{ BAJZI_SANDBOX: '1' }, {}]) {
    const c = ctx(Object.assign({ CC_WORKER_MODE: 'tight' }, extra)); marker(c);
    for (const t of WRITERS) isDeny(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: t }), `tight, marker ${t} edit`);
    assert.strictEqual(edit(c, 'runtime/x.md', { agent_id: 'a1', agent_type: 'bajzi:fixer' }), null, 'tight, marker: a note');
  }
  // no marker, or an expired one: at L2/L3 no sub-agent agent_type edits
  for (const lvl of ['glm', 'tight']) for (const t of [...WRITERS, 'general-purpose', 'implementer-risky', 'bajzi:implementer-risk-x']) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    isDeny(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: t }), `${lvl} ${t} edit`);
    marker(c, EXPIRED);
    isDeny(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: t }), `${lvl} ${t} edit, expired marker`);
  }
});

test('card-gated fallback: a marker that is unreadable, not JSON, or has no parseable until date opens nothing', () => {
  for (const lvl of ['glm', 'tight']) for (const text of ['{', '', '{"until":"not a time"}', '{"until":42}', '{"reason":"peak"}']) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    put(FALLBACK(c), text);
    isDeny(withModel(c, 'bajzi:implementer', 'sonnet'), `${lvl} marker ${JSON.stringify(text)}`);
    isDeny(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: 'bajzi:fixer' }), `${lvl} marker ${JSON.stringify(text)}, edit`);
  }
});

test('card-gated fallback: `worker --fallback-ok` is no level change: the guard lets it run at L2 and L3, in the peak window too', () => {
  for (const lvl of ['glm', 'tight']) for (const now of [NOON, PEAK]) for (const tool of ['Bash', 'PowerShell']) {
    const c = ctx({ CC_WORKER_MODE: lvl }, now);
    for (const cmd of ['worker --fallback-ok', 'bash -c "worker --fallback-ok"', '~/.local/bin/worker.cmd --fallback-ok']) {
      assert.strictEqual(bash(c, cmd, tool), null, `${lvl} ${tool} ${cmd}`);
    }
    assert.match(bash(c, 'worker --fallback-ok --level 0', tool).reason, /only the owner may change the saver level/);
  }
});

test('GLM-only coders T4: at L0 Claude writes are allowed (the all-Claude override)', () => {
  for (const gate of [{ CC_WORKER_MODE: 'claude' }, {}]) {
    const c = ctx(gate);
    if (!gate.CC_WORKER_MODE) { put(path.join(c.home, '.claude', 'worker-mode'), 'claude\n'); put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'day-run\n'); }
    for (const tool of ['Agent', 'Task']) {
      for (const t of ['Explore', 'bajzi:reviewer', 'bajzi:implementer', 'bajzi:implementer-risk', 'bajzi:fixer', 'general-purpose']) {
        assert.strictEqual(withModel(c, t, 'sonnet', tool), null, `${tool} ${t}`);
      }
    }
    assert.strictEqual(edit(c, 'src/x.js'), null, 'main-thread Edit');
    assert.strictEqual(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: 'bajzi:implementer-risk' }), null, 'risk agent Edit');
    assert.strictEqual(bash(c, 'sed -i s/a/b/ x.js'), null, 'shell write');
    assert.strictEqual(logOf(c), '');
  }
});

// Refusal 2 is live at L1 too: the main thread writes no code, notes and the data places pass exactly as at L2/L3.
test('Saver T5: at L1, as at L2, a main-thread code write is refused (Edit, Write, shell), with the level text; at L0 it passes', () => {
  for (const [lvl, n] of SAVER_LEVELS) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    const writes = [edit(c, 'src/x.js'), call(c, 'Write', { file_path: path.join(c.cwd, 'src', 'x.js'), content: 'x' }), call(c, 'MultiEdit', { file_path: 'a.js', edits: [] }),
      bash(c, 'echo x > src/x.js'), bash(c, "sed -i 's/a/b/' src/x.js", 'PowerShell')];
    writes.forEach((d, i) => {
      isDeny(d, `${lvl} write ${i}`);
      if (n === 1) {
        assert.match(d.reason, /SAVER-L1.md.*GPT_MODEL=astra.*gpt -p .*--settings "/);
        assert.match(d.reason, /GPT off: use L1, only GLM/); assert.doesNotMatch(d.reason, /fallback-ok/);
      } else if (n !== 2) {
        assert.match(d.reason, new RegExp(`^saver-guard: this session is at L${n} \\(${lvl}\\) but runs on Claude, so it writes no code itself: code goes to a headless worker\\. FLASH: glm -p `));
        assert.match(d.reason, /GPT: GPT_MODEL=sol GPT_EFFORT=low gpt -p /);
        assert.doesNotMatch(d.reason, /fallback writers pass/, 'the level promises no card-gated fallback');
      }
    });
    // allowed exactly as at L2/L3: a .md note, <project>/runtime/, ~/.claude, the tmpdir, a listed data file; a .md under a code dir is not a note
    put(path.join(c.home, '.claude', 'bajzi', 'saver-data-paths'), '~/data/list.txt\n');
    put(path.join(c.cwd, 'skills', 'x', 'SKILL.md'), '');
    for (const [ok, f] of [[true, 'runtime/x.md'], [true, 'runtime/sub/x.js'], [true, 'notes.md'], [true, path.join(c.home, '.claude', 'x.js')], [true, path.join(c.tmp, 'x.js')],
      [true, path.join(c.home, 'data', 'list.txt')], [false, 'skills/x/a.md'], [false, 'SKILL.md'], [false, 'data/other.txt']]) {
      const d = edit(c, f);
      if (ok) assert.strictEqual(d, null, `${lvl} ${f}`); else isDeny(d, `${lvl} ${f}`);
    }
    for (const [ok, cmd] of [[true, 'echo hi > runtime/a.txt'], [true, 'echo hi > ~/.claude/x'], [true, `echo hi > ${c.tmp}/a`], [true, 'cat notes.md'], [false, 'echo hi > src/a.txt']]) {
      const d = bash(c, cmd);
      if (ok) assert.strictEqual(d, null, `${lvl} ${cmd}`); else isDeny(d, `${lvl} ${cmd}`);
    }
    const rules = logOf(c).split('\n').filter(Boolean).map(l => /rule=(\S+)/.exec(l)[1]);
    assert.deepStrictEqual(rules.slice(0, 3), ['r2-edit', 'r2-edit', 'r2-edit']);
    assert.deepStrictEqual(rules.slice(3, 5), ['r2-shell', 'r2-shell']);
    assert.ok(rules.every(r => ['r2-edit', 'r2-shell'].includes(r)), rules.join(','));
    assert.ok(!/cause=allow/.test(logOf(c)), 'no dispatch here, so no allow line');
  }
  assert.strictEqual(edit(ctx({ CC_WORKER_MODE: 'claude' }), 'src/x.js'), null, 'L0: edits pass');
  // Even the Fable critic can only write notes, not code.
  const from = { agent_id: 'a1', agent_type: 'bajzi:plan-critic' };
  isDeny(edit(ctx({ CC_WORKER_MODE: 'light' }), 'src/x.js', from), 'the plan critic writes no code');
  assert.strictEqual(edit(ctx({ CC_WORKER_MODE: 'light' }), 'runtime/notes.md', from), null);
});

test('headless GPT builder (CC_GPT_BUILDER=1): an Agent call is denied on an idle non-Anthropic session, also as Task; without it the call passes; Read is not touched', () => {
  const URL = 'http://127.0.0.1:3456', on = { CC_GPT_BUILDER: '1', ANTHROPIC_BASE_URL: URL };
  const d = agent(ctx(on), 'general-purpose');
  isDeny(d, 'builder'); assert.match(d.reason, /headless GPT builder runs alone/);
  isDeny(agent(ctx(on), 'general-purpose', 'Task'), 'Task');   // the same deny through the Task name
  for (const env of [{}, on, { CC_GPT_BUILDER: '1' }]) assert.strictEqual(call(ctx(env), 'Read', { file_path: 'src/x.js' }), null, 'Read ' + JSON.stringify(env));
  assert.strictEqual(agent(ctx({ ANTHROPIC_BASE_URL: URL }), 'general-purpose'), null, 'no CC_GPT_BUILDER: idle, allow');
});

// GPT session parity: a session served by the loopback router (the `gpt` launcher, ANTHROPIC_BASE_URL
// http://127.0.0.1:3456) is a non-Anthropic provider like z.ai, and the guard treats the two alike: besides the
// CC_GPT_BUILDER rule above it has no GPT branch (GPT differs from GLM only in its session text, GPT-SESSION.md).
const GPT_URL = 'http://127.0.0.1:3456';
const codeWrites = c => [edit(c, 'src/x.js'), call(c, 'Write', { file_path: path.join(c.cwd, 'src', 'x.js'), content: 'x' }),
  bash(c, 'echo x > src/x.js'), bash(c, 'sed -i s/a/b/ src/x.js')];

test('GPT session parity: at light, glm and tight the guard is off for code writes on the loopback router, the z.ai verdicts (on Claude, glm and tight deny)', () => {
  for (const lvl of ['light', 'glm', 'tight']) {
    const gpt = ctx({ CC_WORKER_MODE: lvl, ANTHROPIC_BASE_URL: GPT_URL }), zai = ctx({ CC_WORKER_MODE: lvl, ANTHROPIC_BASE_URL: GLM_URL });
    assert.deepStrictEqual(codeWrites(gpt), [null, null, null, null], `${lvl} on the GPT router`);
    assert.deepStrictEqual(codeWrites(gpt), codeWrites(zai), `${lvl}: the z.ai verdicts`);
    assert.strictEqual(logOf(gpt) + logOf(zai), '');
    // the contrast that makes this a test: the same session on Claude is refused at L1, L2 and L3 (refusal 2)
    codeWrites(ctx({ CC_WORKER_MODE: lvl })).forEach((d, i) => isDeny(d, `${lvl} on Claude, write ${i}`));
  }
});

test('GPT session parity: a writer agent is not refused on the loopback router (the writer-agent refusal needs an Anthropic provider): the z.ai verdict at every level, as Agent and Task', () => {
  for (const [lvl] of SAVER_LEVELS) for (const tool of ['Agent', 'Task']) for (const t of [...WRITERS, 'general-purpose']) for (const model of ['sonnet', undefined]) {
    const tag = `${lvl} ${tool} ${t} ${model}`;
    const dispatch = url => withModel(ctx({ CC_WORKER_MODE: lvl, ANTHROPIC_BASE_URL: url }), t, model, tool);
    assert.strictEqual(dispatch(GPT_URL), null, `${tag} on the GPT router`);
    assert.deepStrictEqual(dispatch(GPT_URL), dispatch(GLM_URL), `${tag}: the z.ai verdict`);
    isDeny(withModel(ctx({ CC_WORKER_MODE: lvl }), t, model, tool), `${tag} on Claude`);   // the contrast
  }
});

test('GPT session parity: a write to a worker-mode file is refused on the loopback router exactly as on z.ai while the guard is idle (day-run on or off, CC_WORKER_MODE tight or unset)', () => {
  const run = (env, dayRun) => {
    const c = ctx(env);
    if (dayRun) put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'day-run\n');
    const v = [edit(c, 'runtime/worker-mode'), edit(c, '~/.claude/worker-mode'), bash(c, 'echo claude > runtime/worker-mode'), bash(c, 'echo claude > ~/.claude/worker-mode'),
      bash(c, 'sed -i s/claude/tight/ ~/.claude/worker-mode'), edit(c, 'src/x.js'), edit(c, 'runtime/bajzi-mode'), bash(c, 'echo x > src/x.js')];
    v.slice(0, 5).forEach((d, i) => { isDeny(d, `worker-mode write ${i} ${JSON.stringify([env, dayRun])}`); assert.match(d.reason, /this file controls the saver guard or the saver level/); });
    assert.deepStrictEqual(v.slice(5), [null, null, null], `ordinary writes pass ${JSON.stringify([env, dayRun])}`);
    return v;
  };
  for (const gate of [{}, { CC_WORKER_MODE: 'tight' }]) for (const dayRun of [false, true]) {
    assert.deepStrictEqual(run(Object.assign({ ANTHROPIC_BASE_URL: GPT_URL }, gate), dayRun), run(Object.assign({ ANTHROPIC_BASE_URL: GLM_URL }, gate), dayRun), `${JSON.stringify(gate)} day-run ${dayRun}`);
  }
});

test('GLM-only coders: at L1 the Agent rule needs the open gate and an Anthropic provider', () => {
  const closed = ctx({});
  put(path.join(closed.home, '.claude', 'worker-mode'), 'light\n');
  assert.strictEqual(agent(closed, 'general-purpose'), null, 'gate closed');
  const zai = ctx({ CC_WORKER_MODE: 'light', ANTHROPIC_BASE_URL: GLM_URL });
  assert.strictEqual(agent(zai, 'general-purpose'), null, 'GLM provider');
  const peak = ctx({ CC_WORKER_MODE: 'light' }, PEAK);
  isDeny(agent(peak, 'general-purpose'), 'L1 peak window: the block stays, only the log word differs');
  assert.match(logOf(peak), /\tlevel=quality\tcause=peak\ttool=Agent\trule=r1-agent\tsid=s1\tagent=general-purpose\n$/);
});

// The non-Anthropic idleness is kept on purpose: a GPT or GLM main session and its sub-agents (read-only helpers included) rely on it, gate open or closed.
test('non-Anthropic host: the guard stays idle at every level for a main thread and a sub-agent alike (GPT/GLM main sessions and their helpers depend on it)', () => {
  for (const url of [GPT_URL, GLM_URL]) for (const [lvl] of SAVER_LEVELS) {
    const c = ctx({ CC_WORKER_MODE: lvl, ANTHROPIC_BASE_URL: url });
    const tag = `${url} ${lvl}`;
    for (const t of ['Explore', 'web-fetch', 'bajzi:plan-critic', 'bajzi:reviewer', 'general-purpose', undefined]) {
      for (const model of ['haiku', 'opus', undefined]) assert.strictEqual(withModel(c, t, model), null, `${tag} ${t} ${model}`);
    }
    for (const d of [edit(c, 'src/x.js'), bash(c, 'echo x > src/x.js'), edit(c, 'src/x.js', { agent_id: 'a1', agent_type: 'general-purpose' })]) assert.strictEqual(d, null, tag);
    assert.strictEqual(logOf(c), '', 'idle: nothing but the heartbeat');
    assert.match(rawLog(c), /\thost=other\t/, tag);
  }
  const day = ctx({ ANTHROPIC_BASE_URL: GPT_URL });   // gate open by day-run, level forced tight: still idle
  put(path.join(day.cwd, 'runtime', 'bajzi-mode'), 'day-run\n');
  assert.strictEqual(agent(day, 'general-purpose'), null);
  assert.strictEqual(edit(day, 'src/x.js'), null);
});

test('L2 and L3 on Anthropic: file-edit tools deny outside runtime/, ~/.claude/ and tmpdir', () => {
  for (const [lvl, n] of [['glm', 2], ['tight', 3]]) {
    for (const env of [{ CC_WORKER_MODE: lvl }, { CC_WORKER_MODE: lvl, ANTHROPIC_BASE_URL: 'https://api.anthropic.com/' }]) {
      const c = ctx(env);
      const d = edit(c, 'src/x.js');
      isDeny(d, lvl);
      if (n === 2) {
        assert.match(d.reason, /^saver-guard: this session is at L2 but runs on Claude\. The main session stays on Claude and writes no code/);
        assert.match(d.reason, /gpt -p first/);
        assert.match(d.reason, /gpt -p --permission-mode bypassPermissions --settings "[^"]+worker-deny\.settings\.json"/);
        assert.match(d.reason, /FLASH: glm -p --permission-mode bypassPermissions --settings "[^"]+" --model haiku --effort high/);
        assert.match(d.reason, /Real programming that failed on astra low: retry once with GPT_EFFORT=medium; GPT still failing: glm -p on glm_model \(glm-5\.4\)/);
        assert.match(d.reason, /2 failed test rounds.*GPT sol high -> real programming.*Flash unavailable: GPT sol low -> GPT sol high/);
        assert.match(d.reason, /Owner override: type ! worker --level 0 in the prompt\.$/);
      } else assert.match(d.reason, /^saver-guard: this session is at L3 \(tight\) but runs on Claude, so it writes no code itself: code goes to a headless worker\. FLASH: glm -p /);   // L3 on Claude: the L1 table text
      isDeny(call(c, 'Write', { file_path: path.join(c.cwd, 'a.js'), content: 'x' }), 'Write');
      isDeny(call(c, 'MultiEdit', { file_path: 'a.js', edits: [] }), 'MultiEdit');
      isDeny(call(c, 'NotebookEdit', { notebook_path: 'n.ipynb' }), 'NotebookEdit');
      isDeny(edit(c, 'runtime'), 'the runtime dir itself is not under it');
      isDeny(edit(c, '../x/runtime/a.js'), 'another runtime/');
      assert.strictEqual(edit(c, 'runtime/x.md'), null);
      assert.strictEqual(edit(c, path.join(c.cwd, 'runtime', 'sub', 'x.md')), null);
      assert.strictEqual(edit(c, path.join(c.home, '.claude', 'x')), null);
      assert.strictEqual(edit(c, path.join(c.tmp, 'x.js')), null);
      assert.strictEqual(call(c, 'NotebookEdit', { notebook_path: 'runtime/n.ipynb' }), null);
    }
  }
});

test('without the fallback marker no sub-agent agent_type may edit at L3 (or at L2 outside the three fallback writers)', () => {
  const c = ctx({ CC_WORKER_MODE: 'tight' });
  for (const t of ['bajzi:implementer-risk', 'implementer-risk', 'BAJZI:Implementer-Risk', 'bajzi:implementer', 'bajzi:fixer', 'general-purpose', 'implementer-risky', 'bajzi:implementer-risk-x']) {
    isDeny(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: t }), `tight ${t}`);
  }
  const l2 = ctx({ CC_WORKER_MODE: 'glm' });
  for (const t of ['general-purpose', 'implementer-risky', 'bajzi:implementer-risk-x', 'my-implementer-risk', 'fixers']) isDeny(edit(l2, 'src/x.js', { agent_id: 'a1', agent_type: t }), `glm ${t}`);
});

test('a GLM provider is never touched', () => {
  const c = ctx({ CC_WORKER_MODE: 'tight', ANTHROPIC_BASE_URL: GLM_URL });
  assert.strictEqual(edit(c, 'src/x.js'), null);
  assert.strictEqual(agent(c, 'general-purpose'), null);
  assert.strictEqual(bash(c, 'worker --level 0'), null);
  assert.strictEqual(bash(c, 'sed -i s/a/b/ x.js'), null);
  const day = ctx({ ANTHROPIC_BASE_URL: GLM_URL });   // gate open via day-run, level forced tight: still GLM
  put(path.join(day.cwd, 'runtime', 'bajzi-mode'), 'day-run\n');
  assert.strictEqual(edit(day, 'src/x.js'), null);
  assert.strictEqual(logOf(c) + logOf(day), '');
});

test('Agent/Task at L2: only the read-only agents pass; at L3 all of them without a model are refused', () => {
  for (const [lvl, pass] of [['glm', true], ['tight', false]]) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    for (const tool of ['Agent', 'Task']) {
      for (const t of ['bajzi:implementer', 'bajzi:implementer-risk', 'implementer-risk', 'bajzi:fixer', 'general-purpose', 'claude', 'statusline-setup', 'my-agent', 'explore', 'PLAN', 'Explore', 'Plan', 'claude-code-guide', undefined, '']) {
        isDeny(agent(c, t, tool), `${lvl} ${tool} ${t}`);
      }
      for (const t of ['bajzi:reviewer', 'BAJZI:Reviewer', 'bajzi:plan-critic']) {
        const d = agent(c, t, tool);
        if (pass) { assert.strictEqual(d, null, `${lvl} ${tool} ${t}`); assert.match(logOf(c), allowLine(lvl, tool, t), `${lvl} ${tool} ${t}: logged cause=allow, no model stated`); } else isDeny(d, `${lvl} ${tool} ${t}`);
      }
    }
  }
});

test('Bash: worker --level/--set is denied, also in the peak window', () => {
  for (const now of [NOON, PEAK]) {
    const c = ctx({ CC_WORKER_MODE: 'glm' }, now);
    for (const cmd of ['worker --level 0', 'worker --set claude', '~/.local/bin/worker.cmd --level=1', 'cd x && worker --global --level 3']) {
      const d = bash(c, cmd);
      isDeny(d, cmd);
      assert.match(d.reason, /only the owner may change the saver level/);
      assert.match(d.reason, /! worker --level <n>/);
      isDeny(bash(c, cmd, 'PowerShell'), `PowerShell ${cmd}`);
    }
    assert.ok(!/cause=peak/.test(logOf(c)));
  }
});

test('Bash: reads, git commit, glm and worker status/usage pass', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  for (const cmd of ['worker --status', 'worker --usage', 'cat ~/.claude/worker-mode', 'ls 2>/dev/null',
    'git commit -m x', 'git commit -m "a -> b"', "node -e 'x => x > 1'", 'glm -p < runtime/briefs/b.md', 'git diff --stat',
    'echo hi > runtime/a.txt', 'echo hi >> ./runtime/a.txt', `echo hi > ${c.tmp}/a`, 'echo hi > ~/.claude/x', 'cmd >&2', 'echo x | tee runtime/log.txt',
    'cat x | tee /dev/null', 'grep -rn tee src', 'sed -n 1,5p x.js',
    "glm -p <<'EOF'\nmake count >= 1 hold; it's GLM's job\nEOF", "git commit -F - <<'EOF'\nfix: a > b\nEOF",
    'glm -p <<-EOF\n\tx | tee out.txt\n\tEOF\necho done']) {
    assert.strictEqual(bash(c, cmd), null, cmd);
  }
});

test('Bash: obvious file writes outside the allowed dirs are denied', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  for (const cmd of ['sed -i s/a/b/ x.js', "sed -E -i.bak 's/a/b/' x.js", 'perl -pi -e s/a/b/ x.js', 'echo hi > src/a.txt',
    'echo hi >>a.txt', 'cat <<EOF > src/x.js', 'ls 2> err.txt', 'echo x &> out.txt', 'echo x | tee out.txt', 'echo x | tee -a runtime/ok out.txt',
    'echo hi > "src/a b.js"', "cat <<'EOF' > src/x.js\nx\nEOF", 'glm -p <<EOF\nx\nEOF\necho y > src/a.txt']) {
    isDeny(bash(c, cmd), cmd);
  }
});

test('PowerShell: Set-Content/Add-Content/Out-File/New-Item File outside the allowed dirs are denied', () => {
  const c = ctx({ CC_WORKER_MODE: 'tight' });
  for (const cmd of ['Set-Content x.js 1', 'Add-Content -Value 1 -Path src/x.js', '"x" | Out-File src/a.txt', 'New-Item -ItemType File src/a.js',
    'new-item src/a.js -itemtype file', 'Set-Content -Value 1 x.js', 'echo 1 > x.js']) {
    isDeny(bash(c, cmd, 'PowerShell'), cmd);
  }
  for (const cmd of ['Get-Content x.js', 'Set-Content runtime/x.md 1', 'Add-Content -Path runtime/a.txt -Value 1', '"x" | Out-File -FilePath runtime/a.txt',
    'New-Item -ItemType Directory foo', 'echo 1 > $null', 'echo 1 2>$NULL', 'Out-File ~/.claude/x']) {
    assert.strictEqual(bash(c, cmd, 'PowerShell'), null, cmd);
  }
});

test('every deny appends one cause=blocked line', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  isDeny(edit(c, 'src/x.js'), 'edit');
  isDeny(agent(c, 'general-purpose'), 'agent');
  isDeny(bash(c, 'worker --level 0'), 'worker');
  // the fields that were always there come first, then the new keys: rule, sid, and for a dispatch agent and model
  assert.strictEqual(logOf(c), `${line('glm', 'Edit', 'r2-edit')}${line('glm', 'Agent', 'r1-agent', '\tagent=general-purpose')}${line('glm', 'Bash', 'level')}`);
});

// The log keys of the full routing version: rule names the line's rule, agent and model the dispatch, sid the session; never a command, never a path.
test('log keys: every rule id, agent/model/sid where known, a tool_input string cannot forge a line, and no command text or file path is logged', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  isDeny(call(c, 'Edit', { file_path: 'src/x.js' }, { session_id: 'S-9.x\t1' }), 'a session id');
  assert.match(logOf(c), /\tsid=S-9\.x_1\n$/, 'the session id as given, its whitespace gone');
  const forged = call(c, 'Agent', { prompt: 'x', subagent_type: 'Explore\tmodel=haiku cause=allow', model: 'opus\nlevel=claude' });
  isDeny(forged, 'a forged type and model');
  const last = logOf(c).split('\n').filter(Boolean).pop();
  assert.match(last, /\tagent=Explore_model=haiku_cause=allow\tmodel=opus_level=claude$/, last);
  isDeny(bash(c, 'echo secret-command-text > src/x.js "private/path/file.js"'), 'a shell write');
  assert.match(logOf(c), /\tcause=blocked\ttool=Bash\trule=r2-shell\tsid=[^\t\n]*\n$/);
  assert.doesNotMatch(logOf(c), /secret-command-text|private\/path|src\/x\.js|x\.js/, 'no command text, no file path');
  // the rule ids
  const d = ctx({ CC_WORKER_MODE: 'tight' });
  isDeny(edit(d, 'runtime/worker-mode'), 'protected'); isDeny(bash(d, 'worker --level 0'), 'level');
  isDeny(edit(d, 'src/x.js', { agent_id: 'a1', agent_type: 'bajzi:implementer' }), 'r2 edit from a sub-agent');
  isDeny(bash(d, 'echo x > src/a.js'), 'shell');
  assert.strictEqual(logOf(d), `${line('tight', 'Edit', 'protected')}${line('tight', 'Bash', 'level')}${line('tight', 'Edit', 'r2-edit', '\tagent=bajzi:implementer')}${line('tight', 'Bash', 'r2-shell')}`);
  for (const [name, env, fn, rule] of [
    ['gpt-builder', { CC_GPT_BUILDER: '1', ANTHROPIC_BASE_URL: GLM_URL }, e => agent(e, 'general-purpose', 'Task'), `${line('tight', 'Task', 'gpt-builder', '\tagent=general-purpose')}`],
    ['split', { CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }, e => edit(e, path.join(e.home, '.gitconfig')), `${line('glm', 'Edit', 'split')}`],
    ['unresolved', { CC_WORKER_MODE: 'glm' }, e => edit(e, path.join(e.tmp, 'dangling-link')), `${line('glm', 'Edit', 'unresolved')}`],
    ['protected while idle', { CC_WORKER_MODE: 'claude' }, e => edit(e, 'runtime/worker-mode'), `${line('claude', 'Edit', 'protected')}`],
  ]) {
    const e = ctx(env);
    if (name === 'unresolved') fs.symlinkSync(path.join(e.tmp, 'nowhere-target'), path.join(e.tmp, 'dangling-link'));
    isDeny(fn(e), name);
    assert.strictEqual(logOf(e), rule, name);
  }
});

// fail open, counted: an internal error is still an allow, and the log says which tool threw and the start of the message.
test('log: an internal error fails open and logs cause=error with the tool and the first 80 characters of the message, a path cut out', () => {
  const boom = text => new Proxy({}, { get: (o, k) => { if (k === 'file_path') throw new Error(text); return o[k]; }, ownKeys: () => [], has: () => false });
  for (const [text, msg] of [
    ['cannot read /home/u/private/project/x.js here', 'cannot_read_<path>_here'],
    ['x'.repeat(200), 'x'.repeat(80)],
    ["ENOENT: no such file or directory, stat '/a/b/c'\nnext line", "ENOENT:_no_such_file_or_directory,_stat_'<path>'_next_line"],
  ]) {
    const c = ctx({ CC_WORKER_MODE: 'glm' });
    const bad = { hook_event_name: 'PreToolUse', session_id: 's1', cwd: c.cwd, tool_name: 'Edit', get tool_input() { return boom(text); } };
    assert.strictEqual(check(bad, c.opts), null, 'the decision stays fail-open');
    const l = logOf(c);
    assert.match(l, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\tlevel=glm\tcause=error\ttool=Edit\tsid=s1\tmsg=[^\n]*\n$/);
    assert.ok(l.endsWith(`\tmsg=${msg}\n`), JSON.stringify(l));
    assert.ok(!/private\/project|\/a\/b\/c/.test(l), 'no path in the log');
  }
});

// The heartbeat: one line per session on the guard's first call, at L0 and with the gate closed too.
test('heartbeat: once per session, on the first guarded call, even at L0 or with the gate closed; src, gate, host, version, sid', () => {
  const statusDir = home => path.join(home, '.claude', 'bajzi', 'sessions');
  const version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', '.claude-plugin', 'plugin.json'), 'utf8')).version;
  const beat = c => rawLog(c).match(/^[^\n]*\tcause=heartbeat\n/m);
  for (const [name, env, setup, word, src, gate, host] of [
    ['L1', { CC_WORKER_MODE: 'light' }, () => {}, 'quality', 'env', 'open', 'anthropic'],
    ['L0', { CC_WORKER_MODE: 'claude' }, () => {}, 'claude', 'env', 'open', 'anthropic'],
    ['gate closed, level 0', {}, c => put(path.join(c.home, '.claude', 'worker-mode'), 'claude\n'), 'claude', 'machine', 'closed', 'anthropic'],
    ['gate closed at L2 from the session file', {}, c => put(path.join(statusDir(c.home), 's1.level'), 'glm\n'), 'glm', 'session', 'closed', 'anthropic'],
    ['gate open by day-run', {}, c => put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'day-run\n'), 'claude', 'none', 'open', 'anthropic'],
    ['GPT host, gate closed', { CC_GPT_BUILDER: '1', ANTHROPIC_BASE_URL: GPT_URL }, () => {}, 'tight', 'none', 'closed', 'other'],
    ['GLM host, gate closed', { ANTHROPIC_BASE_URL: GLM_URL }, () => {}, 'tight', 'none', 'closed', 'other'],
    ['explicit Anthropic host', { CC_WORKER_MODE: 'glm', ANTHROPIC_BASE_URL: 'https://api.anthropic.com/' }, () => {}, 'glm', 'env', 'open', 'anthropic'],
  ]) {
    const c = ctx(env);
    setup(c);
    edit(c, 'src/x.js'); bash(c, 'ls'); agent(c, 'general-purpose'); edit(c, 'src/y.js');
    const beats = rawLog(c).split('\n').filter(l => l.includes('\tcause=heartbeat\t'));
    assert.strictEqual(beats.length, 1, `${name}: one line for four calls`);
    assert.strictEqual(beats[0], `2026-10-06T12:00:00Z\tlevel=${word}\tcause=heartbeat\tsrc=${src}\tgate=${gate}\thost=${host}\tversion=${version}\tsid=s1`, name);
    assert.ok(fs.existsSync(path.join(statusDir(c.home), 's1.hb')), `${name}: the marker`);
    assert.ok(logOf(c).indexOf('cause=heartbeat') === -1, 'the other lines stay as they are');
  }
  // a second session in the same project gets its own line; an id that is not a SAFE_ID gets none
  const c = ctx({ CC_WORKER_MODE: 'light' });
  edit(c, 'src/x.js');
  call(c, 'Edit', { file_path: 'src/x.js', old_string: 'a', new_string: 'b' }, { session_id: 's2' });
  call(c, 'Edit', { file_path: 'src/x.js', old_string: 'a', new_string: 'b' }, { session_id: '../s3' });
  call(c, 'Edit', { file_path: 'src/x.js', old_string: 'a', new_string: 'b' }, { session_id: undefined });
  assert.deepStrictEqual(rawLog(c).split('\n').filter(l => l.includes('\tcause=heartbeat\t')).map(l => l.slice(-6)), ['sid=s1', 'sid=s2']);
  // the status dir is the one session-status.js resolves (BAJZI_STATUS_DIR, else BAJZI_HOME/.claude/bajzi/sessions)
  const dir = tmpDir('bajzi-sghb-');
  const moved = ctx({ CC_WORKER_MODE: 'light', BAJZI_STATUS_DIR: dir });
  edit(moved, 'src/x.js');
  assert.ok(fs.existsSync(path.join(dir, 's1.hb')), 'BAJZI_STATUS_DIR');
  const other = tmpDir('bajzi-sghb-');
  const h = ctx({ CC_WORKER_MODE: 'light', BAJZI_HOME: other });
  edit(h, 'src/x.js');
  assert.ok(fs.existsSync(path.join(other, '.claude', 'bajzi', 'sessions', 's1.hb')) && !fs.existsSync(path.join(h.home, '.claude', 'bajzi', 'sessions', 's1.hb')), 'BAJZI_HOME: the marker goes under BAJZI_HOME');
  // a failure never changes a decision: an unwritable status dir loses the heartbeat and nothing else
  const dead = ctx({ CC_WORKER_MODE: 'glm' });
  put(path.join(dead.home, '.claude'), 'a file, so the status dir cannot be made');
  isDeny(edit(dead, 'src/x.js'), 'the deny survives');
  assert.strictEqual(logOf(dead), line('glm', 'Edit', 'r2-edit'), 'no heartbeat line, the deny line intact');
});

// --- refusal 3 (bulk work): the main thread of a Claude session at L1-L3. Warn mode = allow + one cause=warn line; the switch file makes it a deny.
// A project with big.js (400 lines, 12 KB), thin.js (400 lines, under 8 KB: skipped) and a sub-folder.
function bulkProject(c) {
  fs.mkdirSync(path.join(c.cwd, 'sub'));
  put(path.join(c.cwd, 'big.js'), `${'x'.repeat(30)}\n`.repeat(400));
  put(path.join(c.cwd, 'thin.js'), 'x\n'.repeat(400));
  const f = n => path.join(c.cwd, n);
  return {
    f,
    hits: [
      ['a', 'Read', { file_path: f('big.js') }], ['a', 'Read', { file_path: f('big.js'), limit: 400 }], ['a', 'Read', { file_path: 'big.js' }],
      ['b', 'Grep', { pattern: 'x' }], ['b', 'Grep', { pattern: 'x', path: '.' }], ['b', 'Grep', { pattern: 'x', path: `${c.cwd}/` }], ['b', 'Glob', { pattern: '**/*.js' }],
      ['c', 'Bash', { command: 'npm test', word: 'npm' }], ['c', 'Bash', { command: 'cd sub && FOO=1 npm run build', word: 'npm' }], ['c', 'Bash', { command: 'pnpm run lint', word: 'pnpm' }],
      ['c', 'Bash', { command: 'yarn build', word: 'yarn' }], ['c', 'Bash', { command: 'node --test bajzi/hooks/node/tests/x.test.js', word: 'node' }],
      ['c', 'Bash', { command: '/usr/bin/pytest -q', word: 'pytest' }], ['c', 'Bash', { command: 'ruff check .', word: 'ruff' }], ['c', 'Bash', { command: 'eslint src', word: 'eslint' }],
      ['c', 'Bash', { command: 'tsc --noEmit', word: 'tsc' }], ['c', 'Bash', { command: 'make', word: 'make' }], ['c', 'Bash', { command: 'cargo build', word: 'cargo' }],
      ['c', 'Bash', { command: 'go test ./...', word: 'go' }], ['c', 'Bash', { command: 'shellcheck x.sh', word: 'shellcheck' }], ['c', 'Bash', { command: 'bash bajzi/hooks/node/tests/run.sh', word: 'bash' }],
      ['c', 'PowerShell', { command: 'npm test', word: 'npm' }],
      ['d', 'Bash', { command: 'cat big.js' }], ['d', 'Bash', { command: 'less big.js' }], ['d', 'Bash', { command: 'more big.js' }], ['d', 'Bash', { command: 'echo x; cat big.js' }],
      ['d', 'Bash', { command: 'head -n 400 big.js' }], ['d', 'Bash', { command: 'head -400 big.js' }], ['d', 'Bash', { command: 'tail -n 999 big.js' }],
      ['d', 'Bash', { command: 'sed -n 1,400p big.js' }], ['d', 'Bash', { command: "sed -ne '100,$p' big.js" }], ['d', 'Bash', { command: 'sed -n 350,800p big.js' }],
    ],
    pass: [
      ['Read', { file_path: f('big.js'), limit: 200 }], ['Read', { file_path: f('big.js'), limit: 300 }], ['Read', { file_path: f('thin.js') }],
      ['Read', { file_path: f('missing.js') }], ['Read', { file_path: f('img.png'), limit: undefined }],
      ['Grep', { pattern: 'x', path: 'sub' }], ['Grep', { pattern: 'x', path: './sub/' }], ['Glob', { pattern: '*.js', path: 'sub' }],
      ['Bash', { command: 'git commit -m x && bash tests/x.sh' }], ['Bash', { command: 'git log | cat big.js' }],
      ['Bash', { command: 'glm -p "summarise $(cat big.js)"' }], ['Bash', { command: 'gpt -p "run the tests"' }], ['Bash', { command: 'CC_REVIEWER=1 gpt -p "review"' }],
      ['Bash', { command: 'worker -p "fix it" < runtime/briefs/b.md' }],
      ['Bash', { command: 'echo npm test' }], ['Bash', { command: 'npm install' }], ['Bash', { command: 'node x.js' }], ['Bash', { command: 'claude x' }],
      ['Bash', { command: 'head big.js' }], ['Bash', { command: 'tail big.js' }], ['Bash', { command: 'head -n 300 big.js' }], ['Bash', { command: 'head -n 40 big.js' }],
      ['Bash', { command: 'head -n 400 thin.js' }], ['Bash', { command: 'sed -n 1,300p big.js' }], ['Bash', { command: 'sed -n 10,290p big.js' }], ['Bash', { command: 'sed 1,400d big.js' }],
      ['Bash', { command: 'cat thin.js' }], ['Bash', { command: 'cat missing.js' }], ['Bash', { command: 'cat <<EOF\nnpm test\ncat big.js\nEOF' }],
    ],
  };
}
const warnLine = (lvl, tool, line, word) => `${ISO}\tlevel=${lvl}\tcause=warn\ttool=${tool}\trule=r3-bulk\tsid=s1\tline=${line}${word ? `\tword=${word}` : ''}\n`;
const SWITCH = c => path.join(c.home, '.claude', 'bajzi', 'saver-refusal3');

test('routing full R3 (Q4): a Read over 300 lines, a Grep/Glob over the whole project, a runner and a whole-file shell read warn at L1, L2 and L3 on the main thread', () => {
  for (const [lvl] of SAVER_LEVELS) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    const p = bulkProject(c);
    assert.strictEqual(logOf(c), '', 'nothing yet');
    for (const [line, tool, ti] of p.hits) {
      assert.strictEqual(call(c, tool, ti), null, `${lvl} ${tool} ${JSON.stringify(ti)}`);   // warn mode: allowed
    }
    assert.strictEqual(logOf(c), p.hits.map(([line, tool, ti]) => warnLine(lvl, tool, line, ti.word)).join(''));
    assert.doesNotMatch(logOf(c), /big\.js|npm test|thin/, 'no command text, no file path');
  }
});

test('routing full R3: what never warns: Read with limit 200, a search in one folder, glm -p / gpt -p / worker / git lines, head/tail without -n', () => {
  for (const [lvl] of SAVER_LEVELS) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    const p = bulkProject(c);
    put(path.join(c.cwd, 'img.png'), Buffer.alloc(9000, 10));   // an image: its bytes are no line count
    for (const [tool, ti] of p.pass) assert.strictEqual(call(c, tool, ti), null, `${lvl} ${tool} ${JSON.stringify(ti)}`);
    assert.strictEqual(logOf(c), '', `${lvl}: no line at all`);
  }
});

test('routing full R3: a sub-agent (agent_id), a non-Anthropic host, a closed gate and L0 are not flagged', () => {
  for (const [lvl] of SAVER_LEVELS) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    for (const [line, tool, ti] of bulkProject(c).hits) {
      assert.strictEqual(call(c, tool, ti, { agent_id: 'a1', agent_type: 'Explore' }), null, `sub-agent ${tool}`);
    }
    assert.strictEqual(logOf(c), '', `${lvl}: a sub-agent's calls leave no line`);
    for (const url of [GPT_URL, GLM_URL]) {
      const o = ctx({ CC_WORKER_MODE: lvl, ANTHROPIC_BASE_URL: url });
      for (const [line, tool, ti] of bulkProject(o).hits) assert.strictEqual(call(o, tool, ti), null, `${url} ${tool}`);
      assert.strictEqual(logOf(o), '', `${url} ${lvl}: idle, no line`);
    }
  }
  for (const [name, env, setup] of [['gate closed', {}, c => put(path.join(c.home, '.claude', 'worker-mode'), 'tight\n')], ['L0', { CC_WORKER_MODE: 'claude' }, () => {}]]) {
    const c = ctx(env);
    setup(c);
    for (const [line, tool, ti] of bulkProject(c).hits) assert.strictEqual(call(c, tool, ti), null, `${name} ${tool}`);
    assert.strictEqual(logOf(c), '', `${name}: no line`);
  }
});

test('routing full R3: the switch file ~/.claude/bajzi/saver-refusal3 with `deny` on its first line turns the warn into a deny that names the delegation route', () => {
  for (const [lvl, n] of SAVER_LEVELS) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    const p = bulkProject(c);
    put(SWITCH(c), 'deny\n');
    for (const [line, tool, ti] of p.hits) {
      const d = call(c, tool, ti);
      isDeny(d, `${lvl} ${tool}`);
      if (n === 1) {
        assert.match(d.reason, /SAVER-L1.md.*Explore, Plan or web-fetch with model haiku/);
        assert.doesNotMatch(d.reason, /glm/i);
      } else assert.match(d.reason, new RegExp(`^saver-guard: this session is at L${n} \\(${lvl}\\) but runs on Claude, so its main thread does no bulk work itself: .*goes to a headless worker\\. FLASH: glm -p .*GPT: .*gpt -p .*Owner override: type ! worker --level 0 in the prompt\\.$`), d.reason);
      assert.match(logOf(c), new RegExp(`\\tlevel=${lvl}\\tcause=blocked\\ttool=${tool}\\trule=r3-bulk\\tsid=s1\\tline=${line}${ti.word ? `\\tword=${ti.word}` : ''}\\n$`), `${lvl} ${tool} ${line}`);
    }
    assert.strictEqual(logOf(c).split('\n').filter(Boolean).length, p.hits.length, 'one blocked line per hit, nothing else');
  }
  // the deny is the r3 one; a read with limit 200 and a search in one folder still pass under it
  const d = ctx({ CC_WORKER_MODE: 'tight' });
  put(SWITCH(d), 'deny\n');
  const p = bulkProject(d);
  for (const [tool, ti] of p.pass) assert.strictEqual(call(d, tool, ti), null, `deny mode pass ${JSON.stringify(ti)}`);
  assert.strictEqual(logOf(d), '');
  // anything else on the first line, or no file, is warn mode; whitespace and case do not matter, later lines neither
  for (const [text, deny] of [['warn\n', false], ['deny later\n', false], ['', false], ['deny-ish\n', false], ['WARN\ndeny\n', false], [' DENY \r\nwarn\n', true], ['Deny', true]]) {
    const c = ctx({ CC_WORKER_MODE: 'light' });
    put(SWITCH(c), text);
    const hit = bulkProject(c).hits[0];
    const r = call(c, hit[1], hit[2]);
    if (deny) isDeny(r, JSON.stringify(text)); else assert.strictEqual(r, null, JSON.stringify(text));
  }
  // warn mode: the other rules still judge the same call, so a runner line that also writes code is denied by refusal 2
  const w = ctx({ CC_WORKER_MODE: 'glm' });
  bulkProject(w);
  isDeny(bash(w, 'npm test > src/x.js'), 'r2-shell');
  assert.strictEqual(logOf(w), `${warnLine('glm', 'Bash', 'c', 'npm')}${line('glm', 'Bash', 'r2-shell')}`);
});

test('routing full R3: the switch file is protected: Edit, Write and shell writes to it are refused at every level, idle or not', () => {
  for (const [name, env] of [['L0', { CC_WORKER_MODE: 'claude' }], ...SAVER_LEVELS.map(([lvl]) => [lvl, { CC_WORKER_MODE: lvl }]),
    ['gate closed', {}], ['GPT host', { CC_WORKER_MODE: 'tight', ANTHROPIC_BASE_URL: GPT_URL }]]) {
    const c = ctx(env);
    put(path.join(c.home, '.claude', 'worker-mode'), 'tight\n');
    const s = SWITCH(c);
    for (const d of [edit(c, s), call(c, 'Write', { file_path: s, content: 'warn' }), call(c, 'Write', { file_path: s, content: 'warn' }, { agent_id: 'a1', agent_type: 'bajzi:implementer' }),
      call(c, 'Edit', { file_path: s, old_string: 'a', new_string: 'b' }, { agent_id: 'a1', agent_type: 'general-purpose' }),
      edit(c, '~/.claude/bajzi/saver-refusal3'), bash(c, 'echo warn > ~/.claude/bajzi/saver-refusal3'), bash(c, 'echo warn >> ~/.claude/bajzi/saver-refusal3'),
      bash(c, 'sed -i s/deny/warn/ ~/.claude/bajzi/saver-refusal3'), bash(c, 'rm ~/.claude/bajzi/saver-refusal3'), bash(c, 'mv x ~/.claude/bajzi/saver-refusal3'),
      bash(c, 'cp ~/.claude/bajzi/saver-refusal3 runtime/copy.txt'), bash(c, 'echo x | tee ~/.claude/bajzi/saver-refusal3')]) {
      isDeny(d, `${name}`);
      assert.match(d.reason, /^saver-guard: this file controls the saver guard or the saver level; only the owner may change it/, name);
    }
    put(s, 'deny\n');   // as the owner typed it (a ! command runs without hooks)
    assert.strictEqual(bash(c, 'cat ~/.claude/bajzi/saver-refusal3'), null, `${name}: reading it is no write`);
  }
});

test('log: the guard never creates <project>/runtime/: without that dir the heartbeat and every deny are not logged; with it they are', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  fs.rmSync(path.join(c.cwd, 'runtime'), { recursive: true });
  isDeny(edit(c, 'src/x.js'), 'the deny holds without the log');
  assert.ok(!fs.existsSync(path.join(c.cwd, 'runtime')), 'runtime/ is not created');
  fs.mkdirSync(path.join(c.cwd, 'runtime'));
  isDeny(bash(c, 'echo x > src/y.js'), 'and with it');
  // the heartbeat marker was written on the first call, so the dir's first line is the second deny, not a heartbeat
  assert.strictEqual(logOf(c), line('glm', 'Bash', 'r2-shell'));
});

test('peak window: every block stays a block (the Edit tools, an agent dispatch, a shell write, a PowerShell write), each logged as cause=peak', () => {
  const c = ctx({ CC_WORKER_MODE: 'tight' }, PEAK);
  isDeny(edit(c, 'src/x.js'), 'peak Edit');
  assert.strictEqual(logOf(c), line('tight', 'Edit', 'r2-edit', '', 'peak').replace(ISO, '2026-10-06T07:00:00Z'));
  isDeny(agent(c, 'general-purpose'), 'peak Agent');
  isDeny(bash(c, 'sed -i s/a/b/ x.js'), 'peak Bash');
  isDeny(bash(c, 'Set-Content x.js 1', 'PowerShell'), 'peak PowerShell');
  assert.strictEqual(logOf(c).split('\n').length, 5);
  assert.match(logOf(c), /\tcause=peak\ttool=Agent\trule=r1-agent\tsid=s1\tagent=general-purpose\n[^\n]*cause=peak\ttool=Bash\trule=r2-shell\tsid=s1\n[^\n]*cause=peak\ttool=PowerShell\trule=r2-shell\tsid=s1\n$/);
  assert.strictEqual(edit(c, 'runtime/x.md'), null);   // an allowed write logs nothing
  assert.strictEqual(logOf(c).split('\n').length, 5);
});

test('fails open: a log write failure, no cwd, bad input, uncovered tools', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' }, NOON, false);
  fs.writeFileSync(path.join(c.cwd, 'runtime'), 'a file, so mkdir runtime fails');
  isDeny(edit(c, 'src/x.js'), 'deny survives the log failure');
  assert.strictEqual(check({ tool_name: 'Edit', tool_input: { file_path: '/abs/x.js' } }, c.opts), null);
  for (const bad of [null, 'x', [], {}, { tool_name: 'Edit', cwd: c.cwd }, { tool_name: 'Bash', cwd: c.cwd, tool_input: { command: 1 } }]) {
    assert.strictEqual(check(bad, c.opts), null, JSON.stringify(bad));
  }
  assert.strictEqual(call(c, 'Read', { file_path: 'src/x.js' }), null);
  assert.strictEqual(call(c, 'Skill', { skill: 'x' }), null);
});

test('F1: control files stay denied inside the allowed dirs, also in peak and for the risk agent', () => {
  for (const now of [NOON, PEAK]) {
    const c = ctx({}, now);   // gate open by day-run (no CC_WORKER_MODE), level tight from the machine file
    put(path.join(c.home, '.claude', 'worker-mode'), 'tight\n');
    put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'day-run\n');
    const h = p => path.join(c.home, '.claude', p);
    for (const f of ['runtime/bajzi-mode', path.join(c.cwd, 'runtime', 'bajzi-mode'), h('bajzi-mode'), h('worker-mode'), h('bajzi/sessions/s1.level'),
      h('cc-router.json'), h('settings.json'), h('settings.local.json'), h('plugins/x/y.js'), path.join(c.cwd, '.claude', 'settings.local.json')]) {
      isDeny(edit(c, f), `Edit ${f}`);
      isDeny(call(c, 'Write', { file_path: f, content: 'x' }, { agent_id: 'a1', agent_type: 'bajzi:implementer-risk' }), `risk Write ${f}`);
    }
    const sd = tmpDir('bajzi-sgs-');
    const c2 = Object.assign({}, c, { opts: Object.assign({}, c.opts, { env: { BAJZI_STATUS_DIR: sd } }) });
    isDeny(edit(c2, path.join(sd, 's2.level')), 'BAJZI_STATUS_DIR level file');
    for (const cmd of ['echo off > runtime/bajzi-mode', 'echo claude > ~/.claude/worker-mode', `echo claude > ${h('bajzi/sessions/s1.level')}`,
      'echo x | tee ~/.claude/settings.json', 'sed -i s/a/b/ ~/.claude/worker-mode']) {
      isDeny(bash(c, cmd), cmd);
    }
    assert.strictEqual(edit(c, 'runtime/x.md'), null);
    assert.strictEqual(edit(c, h('x')), null);
    assert.strictEqual(edit(c, h('bajzi/sessions/s1.json')), null);
    assert.strictEqual(bash(c, 'echo hi > runtime/a.txt'), null);
  }
});

test('F2/F3/F4: worker --level is judged on the command, not on quoted or heredoc text', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  for (const cmd of ['grep -rn "worker --level" docs', "glm -p <<'EOF'\nrun worker --level 0 later\nEOF", "git commit -F - <<'EOF'\nmention worker --level 0\nEOF",
    'git commit -m "worker --level 0"', 'worker --status && echo --level', 'worker --set-model x', 'worker --set-fast-model x', 'worker --set-orchestrator-model x',
    'node bajzi/bin/cc-router.js --status', 'grep -n level bajzi/bin/cc-router.js']) {
    assert.strictEqual(bash(c, cmd), null, cmd);
  }
  for (const now of [NOON, PEAK]) {
    const p = ctx({ CC_WORKER_MODE: 'glm' }, now);
    for (const cmd of ['node ~/.claude/plugins/cache/bajzi/1.0/bin/cc-router.js --level 0', 'node bin/cc-router.js --set claude', 'worker "--level" 0',
      'bash -c "worker --level 0"', 'worker --set=claude']) {
      isDeny(bash(p, cmd), cmd);
    }
  }
});

test('F5: the project root is CLAUDE_PROJECT_DIR; runtime/ and the log live there, not under cwd', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  const proj = tmpDir('bajzi-sgp-');
  fs.mkdirSync(path.join(proj, 'src'));
  fs.mkdirSync(path.join(proj, 'runtime'));   // the guard logs only into a runtime/ that exists
  const sub = { cwd: path.join(proj, 'src'), home: c.home, tmp: c.tmp, opts: { env: { CC_WORKER_MODE: 'glm', CLAUDE_PROJECT_DIR: proj }, home: c.home, now: NOON, tmpdir: c.tmp } };
  assert.strictEqual(edit(sub, path.join(proj, 'runtime', 'x.md')), null);
  assert.strictEqual(bash(sub, `echo hi > ${path.join(proj, 'runtime', 'a.txt')}`), null);
  isDeny(edit(sub, 'x.js'), 'src write');
  isDeny(edit(sub, 'runtime/x.js'), 'src/runtime is not the project runtime');
  assert.ok(!fs.existsSync(path.join(proj, 'src', 'runtime')));
  assert.match(fs.readFileSync(path.join(proj, 'runtime', 'routing-violations.log'), 'utf8'), /cause=blocked/);
});

test('F6: variable and MSYS forms of an allowed dir resolve', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  for (const cmd of ['echo x > "$HOME/.claude/a"', 'echo x > $HOME/.claude/a', 'echo x > ${HOME}/.claude/a', 'echo x > $TMPDIR/x', 'echo x > ${TMPDIR}/x']) {
    assert.strictEqual(bash(c, cmd), null, cmd);
  }
  for (const cmd of ['"x" | Out-File $env:TEMP\\a', 'Set-Content $env:TMP\\a 1', 'Out-File $env:USERPROFILE\\.claude\\a']) {
    assert.strictEqual(bash(c, cmd, 'PowerShell'), null, cmd);
  }
  for (const cmd of ['echo x > /tmpx/a', 'echo x > $HOME/src/a', 'echo x > $UNKNOWN/a']) isDeny(bash(c, cmd), cmd);
  isDeny(bash(c, 'echo x > $HOME/../a'), 'dotdot');
  if (process.platform === 'win32') {
    const d = c.tmp.replace(/\\/g, '/').replace(/^([a-zA-Z]):/, (_, l) => `/${l.toLowerCase()}`);
    assert.strictEqual(bash(c, `echo x > ${d}/a`), null, d);
    assert.strictEqual(bash(c, 'echo x > /tmp/a'), null, 'Git-Bash /tmp');
    isDeny(bash(c, 'echo x > /c/zzz-not-allowed/a'), '/c/ elsewhere');
  }
});

test('F7: sed -i / perl -i are judged by their target', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  for (const cmd of ['sed -i s/a/b/ runtime/x.md', 'perl -pi -e s/a/b/ ~/.claude/x', "sed -E -i.bak 's/a/b/' runtime/x.md", 'sed --in-place -e s/a/b/ runtime/x.md', `sed -i s/a/b/ ${c.tmp}/x`]) {
    assert.strictEqual(bash(c, cmd), null, cmd);
  }
  for (const cmd of ['sed -i s/a/b/ src/x.js', 'perl -pi -e s/a/b/ src/x.js', 'sed -i s/a/b/ runtime/x.md src/x.js', 'sed -i s/a/b/', 'sed -i -e s/a/b/ src/x.js']) {
    isDeny(bash(c, cmd), cmd);
  }
});

test('F8: perl -M/-m flags are not in-place edits', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  for (const cmd of ["perl -Mstrict -ne 'print' x.txt", 'perl -MList::Util=sum -e 1', 'perl -Mwarnings -e 1', 'perl -ne print x.txt']) {
    assert.strictEqual(bash(c, cmd), null, cmd);
  }
  isDeny(bash(c, 'perl -0777pi -e s/a/b/ x.js'), '-0777pi');
  isDeny(bash(c, 'perl -i.bak -pe s/a/b/ x.js'), '-i.bak');
});

test('F9: a redirect without a space before > is seen', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  for (const cmd of ['echo hi>src/a.js', 'echo "x">src/a.js', 'cat <<EOF>src/x.js', 'echo hi>>src/a.js', 'echo hi 2>src/e']) isDeny(bash(c, cmd), cmd);
  for (const cmd of ['echo hi>runtime/a.js', 'echo "a -> b"', 'node -e "x => x>1"', 'echo x>/dev/null', 'ls 2>&1']) assert.strictEqual(bash(c, cmd), null, cmd);
});

test('F10: a quoted mention of worker --level next to a shell word is not a level change', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  for (const cmd of ['git commit -m "docs: worker --level" && bash tests/x.sh', 'glm -p "run bash x.sh; mention worker --level"']) {
    assert.strictEqual(bash(c, cmd), null, cmd);
  }
  isDeny(bash(c, 'bash -c "worker --level 0"'), 'wrapped');
});

test('F11: an unterminated <<WORD swallows nothing', () => {
  for (const now of [NOON, PEAK]) {
    const c = ctx({ CC_WORKER_MODE: 'glm' }, now);
    isDeny(bash(c, '# <<A\nworker --level 0'), 'comment heredoc');
    isDeny(bash(c, 'echo "<<A"\necho claude > ~/.claude/worker-mode'), 'quoted heredoc');
  }
});

test('F12: level/set without dashes and backslash continuations are level changes', () => {
  for (const now of [NOON, PEAK]) {
    const c = ctx({ CC_WORKER_MODE: 'glm' }, now);
    for (const cmd of ['worker level 0', 'worker set claude', 'node bin/cc-router.js level 0', 'worker \\\n--level 0', 'worker \\\r\nlevel 0']) isDeny(bash(c, cmd), cmd);
    assert.strictEqual(bash(c, 'grep -n level bajzi/bin/cc-router.js'), null);
  }
});

test('F13: the day-run gate reads <project>/runtime/bajzi-mode, never the hook cwd', () => {
  const c = ctx({});
  const proj = tmpDir('bajzi-sgp-');
  put(path.join(proj, 'runtime', 'bajzi-mode'), 'day-run\n');
  put(path.join(c.home, '.claude', 'worker-mode'), 'tight\n');
  put(path.join(proj, 'src', 'x'), '');
  put(path.join(proj, 'runtime', 'x', 'x'), '');
  const at = cwd => ({ cwd, home: c.home, tmp: c.tmp, opts: { env: { CLAUDE_PROJECT_DIR: proj }, home: c.home, now: NOON, tmpdir: c.tmp } });
  isDeny(edit(at(path.join(proj, 'src')), 'x.js'), 'cwd = src');
  put(path.join(proj, 'runtime', 'x', 'runtime', 'bajzi-mode'), 'off\n');
  isDeny(edit(at(path.join(proj, 'runtime', 'x')), path.join(proj, 'src', 'x.js')), 'cwd = runtime/x');
});

test('F14/F15: a control file as a write target is denied, also in peak; reading one passes', () => {
  const isProtected = (d, msg) => { isDeny(d, msg); assert.match(d.reason, /this file controls the saver guard or the saver level/, msg); };
  for (const now of [NOON, PEAK]) {
    const c = ctx({}, now);
    put(path.join(c.home, '.claude', 'worker-mode'), 'tight\n');
    put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'day-run\n');
    for (const cmd of ['echo claude > ~/.claude/worker-mode', 'sed -i s/day-run/off/ runtime/bajzi-mode']) isProtected(bash(c, cmd), cmd);
    for (const cmd of ['Set-Content ~/.claude/bajzi-mode off', 'New-Item ~/.claude/worker-mode -Value claude -Force']) isProtected(bash(c, cmd, 'PowerShell'), cmd);
    isProtected(edit(c, '~/.claude/bajzi/sessions/s1.level'), 'Edit s1.level');
    for (const cmd of ['cat ~/.claude/worker-mode', 'git log -p -- runtime/bajzi-mode | head -5', 'grep day runtime/bajzi-mode && ls ~/.claude/bajzi/sessions/s1.level']) {
      assert.strictEqual(bash(c, cmd), null, cmd);
    }
  }
  const c = ctx({ CC_WORKER_MODE: 'tight' });
  for (const cmd of ['New-Item src/a.js -Value x', 'New-Item -Type File src/a.js', 'New-Item -ItemType File src/a.js']) isDeny(bash(c, cmd, 'PowerShell'), cmd);
  for (const cmd of ['New-Item -ItemType Directory foo', 'New-Item -Type Directory foo']) assert.strictEqual(bash(c, cmd, 'PowerShell'), null, cmd);
});

test('control-file look-alikes are ordinary work', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  for (const cmd of ['git add bajzi/skills/night-run/templates/settings.local.json.tmpl', 'git commit -m "parse settings.json"',
    'echo x > runtime/app-settings.json', 'git add docs/worker-mode.md', 'git add hooks/bajzi-mode.sh', 'rm src/x.level.js']) {
    assert.strictEqual(bash(c, cmd), null, cmd);
  }
});

test('plugin scripts, mode/level file reads and a message or brief naming a control file pass', () => {
  const c = ctx({ CC_WORKER_MODE: 'tight' });
  const plug = `${c.home}/.claude/plugins/cache/m/bajzi/1.0`;
  for (const cmd of [`node "${plug}/lib/findings-cli.js" list`, `bash "${plug}/skills/night-run/run.sh" --help`,
    "head -1 runtime/bajzi-mode | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]'", 'cat ~/.claude/worker-mode 2>/dev/null',
    'grep -i day runtime/bajzi-mode', 'git commit -m "worker-mode: read from project root"', "glm -p <<'EOF'\nfix the bajzi-mode reader\nEOF"]) {
    assert.strictEqual(bash(c, cmd), null, cmd);
  }
  assert.strictEqual(logOf(c), '');
});

test('windows tier accepted limits: delete/move/copy of a control file is not seen (Linux sandbox closes it)', () => {
  const c = ctx({ CC_WORKER_MODE: 'tight' });
  for (const cmd of ['rm runtime/bajzi-mode', 'rm ~/.claude/cc-router.json', 'rm ~/.claude/bajzi/sessions/s1.level',
    'rm .claude/settings.local.json', 'cp a ~/.claude/settings.json', 'echo x | cp a ~/.claude/settings.json']) {
    assert.strictEqual(bash(c, cmd), null, cmd);
  }
  for (const cmd of ['Remove-Item ~/.claude/bajzi-mode', 'Move-Item a ~/.claude/cc-router.json']) assert.strictEqual(bash(c, cmd, 'PowerShell'), null, cmd);
  assert.strictEqual(logOf(c), '');
});

test('BAJZI_SANDBOX=1 (Linux split session): the OS sandbox judges shell writes; Edit tools, control files, agents and worker --level stay guarded', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' });
  for (const cmd of ['echo hi > src/a.txt', 'sed -i s/a/b/ x.js', 'echo x | tee out.txt', 'echo claude > ~/.claude/worker-mode', 'sed -i s/day-run/off/ runtime/bajzi-mode']) {
    assert.strictEqual(bash(c, cmd), null, cmd);
  }
  for (const cmd of ['Set-Content x.js 1', 'New-Item ~/.claude/worker-mode -Value claude']) assert.strictEqual(bash(c, cmd, 'PowerShell'), null, cmd);
  assert.strictEqual(logOf(c), '');
  for (const cmd of ['worker --level 0', 'bash -c "worker --level 0"', 'node bin/cc-router.js --set claude']) {
    const d = bash(c, cmd);
    isDeny(d, cmd);
    assert.match(d.reason, /only the owner may change the saver level/);
  }
  isDeny(bash(c, 'worker --level 0', 'PowerShell'), 'PowerShell worker --level');
  isDeny(edit(c, 'src/x.js'), 'Edit src');
  const p = edit(c, '~/.claude/worker-mode');
  isDeny(p, 'Edit control file');
  assert.match(p.reason, /this file controls the saver guard or the saver level/);
  isDeny(call(c, 'Write', { file_path: 'runtime/bajzi-mode', content: 'off' }), 'Write control file');
  isDeny(agent(c, 'general-purpose'), 'writing agent');
  assert.strictEqual(agent(c, 'bajzi:reviewer'), null);
  assert.strictEqual(edit(c, 'runtime/x.md'), null);
});

test('only BAJZI_SANDBOX exactly "1" skips the shell scan', () => {
  for (const v of ['0', '', 'yes', ' 1', 'true']) {
    const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: v });
    isDeny(bash(c, 'echo hi > src/a.txt'), `BAJZI_SANDBOX=${JSON.stringify(v)}`);
    isDeny(bash(c, 'echo claude > ~/.claude/worker-mode'), `control file, BAJZI_SANDBOX=${JSON.stringify(v)}`);
  }
});

test('BAJZI_SANDBOX=1: the Edit tools write only <project>/runtime/ and ~/.claude/projects/*/memory/', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' });
  const w = f => call(c, 'Write', { file_path: f, content: 'x' });
  for (const f of [path.join(c.home, '.claude', 'bajzi', 'sandbox', 'split-abc.json'), path.join(c.home, '.claude', 'hooks', 'x.sh'), path.join(c.home, '.gitconfig'),
    path.join(c.home, '.config', 'git', 'config'), path.join(c.home, '.claude', 'projects', 'p', 'notmemory.md'), path.join(c.home, '.claude', 'projects', 'memory', 'm.md'),
    path.join(c.home, '.claude', 'projects', 'p', 'memory', '..', 'x.md'), path.join(c.cwd, 'src', 'x.js'), '~/.gitconfig']) isDeny(w(f), f);
  for (const f of [path.join(c.cwd, 'runtime', 'x.md'), 'runtime/x.md', path.join(c.home, '.claude', 'projects', 'p', 'memory', 'm.md'), '~/.claude/projects/p/memory/m.md']) {
    assert.strictEqual(w(f), null, f);
  }
  const d = edit(c, path.join(c.home, '.claude', 'hooks', 'x.sh'));
  isDeny(d, 'Edit hooks');
  for (const tool of ['MultiEdit', 'NotebookEdit']) isDeny(call(c, tool, tool === 'NotebookEdit' ? { notebook_path: path.join(c.home, '.gitconfig') } : { file_path: path.join(c.home, '.gitconfig') }), tool);
  isDeny(edit(c, path.join(c.home, '.gitconfig'), { agent_type: 'bajzi:implementer-risk' }), 'implementer-risk outside the project');
  isDeny(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: 'bajzi:implementer-risk' }), 'no marker: the writer sub-agent does not edit');
  marker(c);
  isDeny(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: 'bajzi:implementer-risk' }), 'fallback writer inside the project (T7)');
});

test('BAJZI_SANDBOX=1: CLAUDE_CONFIG_DIR moves the memory allow-list; a plain split-less session keeps the old ~/.claude rule', () => {
  const cfg = tmpDir('bajzi-sgcfg-');
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1', CLAUDE_CONFIG_DIR: cfg });
  const w = f => call(c, 'Write', { file_path: f, content: 'x' });
  assert.strictEqual(w(path.join(cfg, 'projects', 'p', 'memory', 'm.md')), null);
  isDeny(w(path.join(cfg, 'hooks', 'x.sh')), 'hooks under CLAUDE_CONFIG_DIR');
  isDeny(w(path.join(c.home, '.claude', 'projects', 'p', 'memory', 'm.md')), 'the default ~/.claude is not the config dir here');
  const plain = ctx({ CC_WORKER_MODE: 'glm' });
  assert.strictEqual(call(plain, 'Write', { file_path: path.join(plain.home, '.claude', 'hooks', 'x.sh'), content: 'x' }), null);
});

test('BAJZI_SANDBOX=1: inside the Z.ai peak window a code Write is refused too (cause=peak); only runtime/ passes', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }, PEAK);
  isDeny(call(c, 'Write', { file_path: path.join(c.home, '.gitconfig'), content: 'x' }), 'peak, ~/.gitconfig');
  isDeny(call(c, 'Write', { file_path: path.join(c.home, '.claude', 'hooks', 'x.sh'), content: 'x' }), 'peak, ~/.claude/hooks');
  isDeny(call(c, 'Write', { file_path: path.join(c.cwd, 'src', 'x.js'), content: 'x' }), 'peak, a code file inside the project');
  assert.match(logOf(c), /\tcause=peak\ttool=Write\trule=r2-edit\tsid=s1\n$/);
  assert.strictEqual(call(c, 'Write', { file_path: path.join(c.cwd, 'runtime', 'x.md'), content: 'x' }), null);
});

test('BAJZI_SANDBOX=1: <project>/.git and <project>/.githooks are denied to the Edit tools: risk agent and peak window included', () => {
  for (const now of [NOON, PEAK]) {
    const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }, now);
    for (const f of ['.git/hooks/pre-commit', '.git/config', '.githooks/pre-commit', '.git']) {
      const p = path.join(c.cwd, f);
      isDeny(call(c, 'Write', { file_path: p, content: 'x' }), `${f} ${now.toISOString()}`);
      isDeny(edit(c, p, { agent_type: 'bajzi:implementer-risk' }), `risk agent ${f} ${now.toISOString()}`);
    }
  }
  const plain = ctx({ CC_WORKER_MODE: 'glm' }, PEAK);   // no sandbox: the same block in the peak window
  isDeny(call(plain, 'Write', { file_path: path.join(plain.cwd, '.git', 'config'), content: 'x' }), 'plain session, peak, .git/config');
});

// F3: Edit/Write targets are judged by real path. A test whose OS refuses symlinks (Windows without the
// privilege) skips; a directory link is a junction on win32, which needs no privilege.
function link(t, target, file, dir = false) {
  try {
    fs.symlinkSync(target, file, dir ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file');
    return true;
  } catch (e) {
    if (!['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(e.code)) throw e;
    t.skip(`symlinks not permitted: ${e.code}`);
    return false;
  }
}

test('F3: BAJZI_SANDBOX=1: a file symlink in runtime/ does not carry a Write out of it', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' });
  const w = f => call(c, 'Write', { file_path: f, content: 'x' });
  const rt = path.join(c.cwd, 'runtime');
  put(path.join(c.home, '.gitconfig'), 'x');
  put(path.join(c.cwd, 'src', 'x.js'), 'x');
  put(path.join(rt, 'plain.js'), 'x');
  assert.strictEqual(w(path.join(rt, 'plain.js')), null);
  assert.strictEqual(w(path.join(rt, 'new.js')), null);
  if (!link(t, path.join(c.home, '.gitconfig'), path.join(rt, 'gc')) || !link(t, path.join(c.cwd, 'src', 'x.js'), path.join(rt, 'sx'))) return;
  isDeny(w(path.join(rt, 'gc')), 'link to ~/.gitconfig');
  isDeny(w(path.join(rt, 'sx')), 'link to a project source file');
  // Judged by its real path: the main thread never writes project code on Claude at L2/L3. A fallback writer (a valid marker, T7)
  // reaches a project source file, where it may write anyway, never a file outside the project.
  isDeny(edit(c, path.join(rt, 'sx'), { agent_id: 'a1', agent_type: 'bajzi:implementer-risk' }), 'no marker: the writer sub-agent does not edit');
  marker(c);
  isDeny(edit(c, path.join(rt, 'sx'), { agent_id: 'a1', agent_type: 'bajzi:implementer-risk' }), 'fallback writer, link to a project source file');
  isDeny(edit(c, path.join(rt, 'gc'), { agent_id: 'a1', agent_type: 'bajzi:implementer-risk' }), 'fallback writer, link to ~/.gitconfig');
  const l3 = ctx({ CC_WORKER_MODE: 'tight', BAJZI_SANDBOX: '1' });
  isDeny(edit(l3, path.join(rt, 'sx'), { agent_id: 'a1', agent_type: 'bajzi:implementer-risk' }), 'L3 risk agent, link to a project source file');
  isDeny(edit(l3, path.join(rt, 'gc'), { agent_id: 'a1', agent_type: 'bajzi:implementer-risk' }), 'L3 risk agent, link to ~/.gitconfig');
  assert.strictEqual(w(path.join(rt, 'plain.js')), null);
});

test('F3: BAJZI_SANDBOX=1: a symlinked directory in runtime/ does not carry a Write into the project', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }, NOON, false);
  const w = f => call(c, 'Write', { file_path: f, content: 'x' });
  const rt = path.join(c.cwd, 'runtime');
  fs.mkdirSync(path.join(c.cwd, 'src'));
  fs.mkdirSync(rt);
  fs.mkdirSync(path.join(c.home, '.claude', 'hooks'), { recursive: true });
  if (!link(t, path.join(c.cwd, 'src'), path.join(rt, 'ls'), true) || !link(t, path.join(c.home, '.claude', 'hooks'), path.join(rt, 'lh'), true)) return;
  isDeny(w(path.join(rt, 'ls', 'new.js')), 'new file under a linked project dir');
  isDeny(w(path.join(rt, 'ls', 'sub', 'new.js')), 'two missing levels under a linked project dir');
  isDeny(w(path.join(rt, 'lh', 'x.sh')), 'linked ~/.claude/hooks');
  assert.strictEqual(w(path.join(rt, 'sub', 'new.js')), null);
});

test('F3 (round 4, r5): a link before a later `..` is a deny: POSIX follows the link first, win32/path.resolve collapse `..` by text first', t => {
  for (const env of [{ CC_WORKER_MODE: 'glm' }, { CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }]) {
    const c = ctx(env);
    const host = env.BAJZI_SANDBOX ? path.join(c.cwd, 'runtime') : c.tmp;   // a dir the Edit tools may write
    fs.mkdirSync(path.join(host, 'real'), { recursive: true });
    fs.mkdirSync(path.join(c.home, '.config'), { recursive: true });
    if (!link(t, path.join(c.home, '.config'), path.join(host, 'lh'), true)) return;
    // Template strings, not path.join: path.join would collapse the `..` before the check sees it.
    // link-first host/lh/.. is <home>, text-first it is host's parent: one form is outside, so every platform denies.
    const w = f => call(c, 'Write', { file_path: f, content: 'x' });
    isDeny(w(`${host}/lh/../.gitconfig`), `${JSON.stringify(env)}: lh/../.gitconfig`);
    if (env.BAJZI_SANDBOX) isDeny(edit(c, `${host}/lh/../.gitconfig`, { agent_type: 'bajzi:implementer-risk' }), 'risk agent');   // a plain session lets it write anywhere
    // a `..` after a real dir still collapses; a relative form resolves against cwd the same way
    assert.strictEqual(w(`${host}/real/../ok.js`), null, 'real/..');
    isDeny(w(`${host}/lh/../../ok.js`), 'lh/../..');
  }
});

test('F3 (round 4): the shell-write check resolves the raw path the same way (plain session)', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  fs.mkdirSync(path.join(c.home, '.config'), { recursive: true });
  if (!link(t, path.join(c.home, '.config'), path.join(c.tmp, 'lh'), true)) return;
  isDeny(bash(c, `echo x > ${c.tmp}/lh/../.gitconfig`), 'redirect through lh/..');
  isDeny(bash(c, `echo x > ${c.tmp}/lh/ok.txt`), 'redirect into the linked dir');
});

test('F3: without BAJZI_SANDBOX a tmpdir or ~/.claude link to project code or a control file is still denied', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  put(path.join(c.cwd, 'src', 'x.js'), 'x');
  put(path.join(c.home, '.claude', 'settings.json'), '{}');
  if (!link(t, path.join(c.cwd, 'src', 'x.js'), path.join(c.tmp, 'sx')) || !link(t, path.join(c.home, '.claude', 'settings.json'), path.join(c.tmp, 'st'))
    || !link(t, path.join(c.cwd, 'src', 'x.js'), path.join(c.home, '.claude', 'sx'))) return;
  isDeny(edit(c, path.join(c.tmp, 'sx')), 'tmpdir link to src');
  isDeny(edit(c, path.join(c.home, '.claude', 'sx')), '~/.claude link to src');
  const d = edit(c, path.join(c.tmp, 'st'));
  isDeny(d, 'tmpdir link to settings.json');
  assert.match(d.reason, /this file controls the saver guard or the saver level/);
});

test('F3: a dangling or looping symlink target is a deny (a realpath error fails closed)', t => {
  for (const env of [{ CC_WORKER_MODE: 'glm' }, { CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }]) {
    const c = ctx(env);
    const host = env.BAJZI_SANDBOX ? path.join(c.cwd, 'runtime') : c.tmp;   // a dir the Edit tools may write
    fs.mkdirSync(host, { recursive: true });
    if (!link(t, path.join(c.cwd, 'src', 'gone.js'), path.join(host, 'dangling')) || !link(t, path.join(host, 'b'), path.join(host, 'a'))
      || !link(t, path.join(host, 'a'), path.join(host, 'b'))) return;
    isDeny(edit(c, path.join(host, 'dangling')), 'dangling');
    isDeny(edit(c, path.join(host, 'a')), 'loop');
    assert.strictEqual(edit(c, path.join(host, 'ok.js')), null);
  }
});

test('F3: a tmpdir that is itself a link still matches, by either name (plain session)', t => {
  const real = tmpDir('bajzi-sgr-');
  const lnk = path.join(tmpDir('bajzi-sgl-'), 'tmp');
  if (!link(t, real, lnk, true)) return;
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  c.opts.tmpdir = lnk;
  for (const f of [path.join(lnk, 'x.js'), path.join(real, 'x.js'), path.join(real, 'sub', 'x.js')]) assert.strictEqual(edit(c, f), null, f);
  isDeny(edit(c, path.join(c.cwd, 'src', 'x.js')), 'src');
});

test('F3: a runtime/ that is itself a link still matches, by either name (plain; split: the literal name, real one outside the shell-writable roots)', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm' }, NOON, false);
  const real = tmpDir('bajzi-sgr-');
  if (!link(t, real, path.join(c.cwd, 'runtime'), true)) return;
  for (const f of [path.join(c.cwd, 'runtime', 'x.md'), path.join(real, 'x.md')]) assert.strictEqual(edit(c, f), null, f);
  const sp = Object.assign({}, c, { opts: Object.assign({}, c.opts, { env: { CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' } }) });
  assert.strictEqual(edit(sp, path.join(c.cwd, 'runtime', 'x.md')), null, 'split literal name');
  isDeny(edit(c, path.join(c.cwd, 'src', 'x.js')), 'src');
});

test('a project root under the tmpdir: inside it only runtime/ is allowed, the tmp allow is for targets outside it', () => {
  for (const sandbox of [{}, { BAJZI_SANDBOX: '1' }]) {
    const c = ctx(Object.assign({ CC_WORKER_MODE: 'glm' }, sandbox));
    c.tmp = tmpDir('bajzi-sgb-');   // the injected tmpdir is the project's parent
    c.cwd = path.join(c.tmp, 'proj');
    fs.mkdirSync(c.cwd);
    c.opts.tmpdir = c.tmp;
    isDeny(call(c, 'Write', { file_path: path.join(c.cwd, 'src', 'x.js'), content: 'x' }), 'Write src');
    isDeny(edit(c, 'src/x.js'), 'Edit src');
    const wr = call(c, 'Write', { file_path: path.join(c.cwd, 'runtime', 'x.md'), content: 'x' });
    if (sandbox.BAJZI_SANDBOX) { isDeny(wr, 'Write runtime, split: the dirs between the tmpdir and the project stay shell-writable'); assert.match(wr.reason, /write scratch files with the shell; the Edit tools write only/); } else assert.strictEqual(wr, null, 'Write runtime');
    // outside the project: the tmp allow holds in a plain session only (F10: a split session's shell can write the tmpdir)
    const o = call(c, 'Write', { file_path: path.join(c.tmp, 'other', 'x'), content: 'x' });
    if (sandbox.BAJZI_SANDBOX) isDeny(o, 'outside the project, split'); else assert.strictEqual(o, null, 'outside the project');
    if (!sandbox.BAJZI_SANDBOX) {
      isDeny(bash(c, 'echo x > src/x.js'), 'shell src');
      isDeny(bash(c, `echo x > ${path.join(c.cwd, 'src', 'x.js')}`), 'shell abs src');
      assert.strictEqual(bash(c, 'echo x > runtime/x.md'), null, 'shell runtime');
      assert.strictEqual(bash(c, `echo x > ${path.join(c.tmp, 'other', 'x')}`), null, 'shell outside the project');
    }
  }
});

// F8 (round 4): the protected-name checks run on the literal (normalised) path AND the real path, so a link in the
// canonical place does not hide the name.
const isProtected = (d, msg) => { isDeny(d, msg); assert.match(d.reason, /this file controls the saver guard or the saver level/, msg); };
const protectedEverywhere = (c, file) => {   // plain call, risk agent, peak window, split session
  const w = (cc, extra) => call(cc, 'Write', { file_path: file, content: 'x' }, extra);
  isProtected(w(c), `plain ${file}`);
  isProtected(w(c, { agent_type: 'bajzi:implementer-risk' }), `risk agent ${file}`);
  const peak = Object.assign({}, c, { opts: Object.assign({}, c.opts, { now: PEAK }) });
  isProtected(w(peak), `peak ${file}`);
  const split = Object.assign({}, c, { opts: Object.assign({}, c.opts, { env: Object.assign({}, c.opts.env, { BAJZI_SANDBOX: '1' }) }) });
  isProtected(w(split), `split ${file}`);
};

// The canonical name as a link: to outside ~/.claude, to ~/.claude/profiles/x.json, a project one, a .level file. `asDir` links a directory
// (a junction on win32, so it runs there; the guard only looks at the name and the real path), else a file link (skips where the OS refuses).
function f8Links(t, asDir) {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  const claude = path.join(c.home, '.claude');
  const sess = path.join(claude, 'bajzi', 'sessions');
  const mk = f => (asDir ? fs.mkdirSync(f, { recursive: true }) : put(f, '{}'));
  const pairs = [[path.join(c.tmp, 'outside.json'), path.join(claude, 'settings.json')], [path.join(claude, 'profiles', 'x.json'), path.join(claude, 'settings.local.json')],
    [path.join(c.tmp, 'p.json'), path.join(c.cwd, '.claude', 'settings.json')], [path.join(c.tmp, 's1.level'), path.join(sess, 's1.level')]];
  fs.mkdirSync(sess, { recursive: true });
  fs.mkdirSync(path.join(c.cwd, '.claude'), { recursive: true });
  for (const [target] of pairs) mk(target);
  if (!pairs.every(([target, file]) => link(t, target, file, asDir))) return;
  for (const [, file] of pairs) protectedEverywhere(c, file);
}
test('F8: a canonical settings*.json / .level name that is itself a link (to a directory) is still protected', t => f8Links(t, true));
test('F8: a canonical settings*.json / .level file that is itself a file link is still protected', t => f8Links(t, false));

test('F8: a linked plugin dir is still protected; a linked ~/.claude is too', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  const claude = path.join(c.home, '.claude');
  fs.mkdirSync(path.join(claude, 'plugins'), { recursive: true });
  fs.mkdirSync(path.join(c.tmp, 'pl'));
  if (!link(t, path.join(c.tmp, 'pl'), path.join(claude, 'plugins', 'cache'), true)) return;
  protectedEverywhere(c, path.join(claude, 'plugins', 'cache', 'x.js'));
  protectedEverywhere(c, path.join(claude, 'plugins', 'new.js'));
  const h = ctx({ CC_WORKER_MODE: 'glm' });   // the whole ~/.claude is a link (dotfiles setup): matched by its real path too
  const real = tmpDir('bajzi-sgd-');
  if (!link(t, real, path.join(h.home, '.claude'), true)) return;
  put(path.join(real, 'settings.json'), '{}');
  protectedEverywhere(h, path.join(h.home, '.claude', 'settings.json'));
  protectedEverywhere(h, path.join(real, 'settings.json'));
});

test('F8: an ordinary file in ~/.claude stays allowed; a settings-like name elsewhere is not protected', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  assert.strictEqual(edit(c, path.join(c.home, '.claude', 'notes.json')), null);
  assert.strictEqual(edit(c, path.join(c.home, '.claude', 'sub', 'settings.json')), null);
  assert.strictEqual(edit(c, path.join(c.tmp, 'settings.json')), null);
});

// F9 (round 4): the most specific root wins, so an allowed dir inside the project root stays allowed.
test('F9: project root = home: memory, ~/.claude and the tmpdir under it stay allowed; other home files do not', () => {
  for (const sandbox of [false, true]) {
    const c = ctx(Object.assign({ CC_WORKER_MODE: 'glm' }, sandbox ? { BAJZI_SANDBOX: '1' } : {}));
    c.cwd = c.home;
    c.tmp = path.join(c.home, 'tmpd');
    fs.mkdirSync(c.tmp);
    c.opts.tmpdir = c.tmp;
    const w = f => call(c, 'Write', { file_path: f, content: 'x' });
    const tag = sandbox ? 'split' : 'plain';
    assert.strictEqual(w(path.join(c.home, '.claude', 'projects', 'p', 'memory', 'm.md')), null, `${tag} memory`);
    assert.strictEqual(w(path.join(c.home, 'runtime', 'x.md')), null, `${tag} runtime`);
    isDeny(w(path.join(c.home, 'src', 'x.js')), `${tag} src`);
    isProtected(w(path.join(c.home, '.claude', 'settings.json')), `${tag} settings`);
    if (sandbox) {
      isDeny(w(path.join(c.tmp, 'x')), 'split tmpdir');
      isDeny(edit(c, path.join(c.tmp, 'x'), { agent_type: 'bajzi:implementer-risk' }), 'split tmpdir, risk agent');
      isDeny(call(Object.assign({}, c, { opts: Object.assign({}, c.opts, { now: PEAK }) }), 'Write', { file_path: path.join(c.tmp, 'x'), content: 'x' }), 'split tmpdir, peak');
    } else {
      assert.strictEqual(w(path.join(c.home, '.claude', 'x')), null, 'plain ~/.claude');
      assert.strictEqual(w(path.join(c.tmp, 'x')), null, 'plain tmpdir');
      assert.strictEqual(bash(c, 'echo x > ~/.claude/x'), null, 'shell ~/.claude');
      assert.strictEqual(bash(c, `echo x > ${path.join(c.tmp, 'x')}`), null, 'shell tmpdir');
      assert.strictEqual(bash(c, 'echo x > runtime/x.md'), null, 'shell runtime');
      isDeny(bash(c, 'echo x > src/x.js'), 'shell src');
      isDeny(bash(c, `echo x > ${path.join(c.home, 'src', 'x.js')}`), 'shell abs src');
    }
  }
});

test('F9: project root = ~/.claude (no sandbox): only runtime/ inside it, a tie goes to the project', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  c.cwd = path.join(c.home, '.claude');
  fs.mkdirSync(c.cwd, { recursive: true });
  assert.strictEqual(edit(c, 'runtime/x.md'), null);
  isDeny(edit(c, 'hooks/x.sh'), 'a tie goes to the project');
  assert.strictEqual(edit(c, path.join(c.tmp, 'x')), null, 'tmpdir outside it');
});

// F10 (round 4): a split session's sandboxed shell can write the tmpdir, so an Edit/Write there could be raced with a link swap.
test('F10: BAJZI_SANDBOX=1: any Write/Edit under the tmpdir is denied, risk agent and peak window too; a plain session keeps it', () => {
  for (const now of [NOON, PEAK]) {
    const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }, now);
    for (const f of [path.join(c.tmp, 'x'), path.join(c.tmp, 'sub', 'x.js'), path.join(c.tmp, 'x.md')]) {
      const d = call(c, 'Write', { file_path: f, content: 'x' });
      isDeny(d, `Write ${f} ${now.toISOString()}`);
      assert.match(d.reason, /write scratch files with the shell; the Edit tools write only/);
      isDeny(edit(c, f), `Edit ${f}`);
      isDeny(edit(c, f, { agent_type: 'bajzi:implementer-risk' }), `risk agent ${f}`);
      isDeny(call(c, 'NotebookEdit', { notebook_path: f }), `NotebookEdit ${f}`);
    }
  }
  const p = ctx({ CC_WORKER_MODE: 'glm' });   // ponytail in the guard: the Windows tier (no sandbox) keeps the tmpdir allowed
  assert.strictEqual(edit(p, path.join(p.tmp, 'x')), null, 'plain session');
});

// F1 (round 5): a split session judges the raw path too: a link in the shell-writable tmpdir (or POSIX /tmp) can be re-pointed between check and write.
const SPLIT_RE = /write scratch files with the shell; the Edit tools write only/;
const splitDeny = (c, f, msg) => {
  for (const now of [NOON, PEAK]) {
    const cc = Object.assign({}, c, { opts: Object.assign({}, c.opts, { now }) });
    for (const extra of [{}, { agent_type: 'bajzi:implementer-risk' }]) {
      const d = call(cc, 'Write', { file_path: f, content: 'x' }, extra);
      isDeny(d, `${msg} ${now.toISOString()} ${JSON.stringify(extra)}`);
      assert.match(d.reason, SPLIT_RE, msg);
    }
  }
};

test('F1: BAJZI_SANDBOX=1: a raw path through a link in the tmpdir that points into runtime/ is denied', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }, NOON, false);
  fs.mkdirSync(path.join(c.cwd, 'runtime'));
  if (!link(t, path.join(c.cwd, 'runtime'), path.join(c.tmp, 'lnk'), true)) return;
  splitDeny(c, `${c.tmp}/lnk/x.md`, 'tmp link to runtime');
  assert.strictEqual(call(c, 'Write', { file_path: path.join(c.cwd, 'runtime', 'x.md'), content: 'x' }), null, 'runtime itself stays allowed');
});

test('F1: BAJZI_SANDBOX=1 on POSIX: a raw /tmp path through a link to runtime/ is denied', t => {
  if (process.platform === 'win32') return t.skip('no POSIX /tmp on win32');
  let d;
  try { d = fs.mkdtempSync('/tmp/bajzi-sgp-'); } catch { return t.skip('/tmp is not writable'); }
  try {
    const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }, NOON, false);
    c.opts.posixTmp = undefined;   // the real default (/tmp)
    fs.mkdirSync(path.join(c.cwd, 'runtime'));
    if (!link(t, path.join(c.cwd, 'runtime'), path.join(d, 'lnk'), true)) return;
    splitDeny(c, `${d}/lnk/x.md`, '/tmp link to runtime');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('F1: BAJZI_SANDBOX=1: a runtime/ that is itself a link into the tmpdir is denied (a plain session keeps it allowed)', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }, NOON, false);
  const real = path.join(c.tmp, 'rt');
  fs.mkdirSync(real);
  if (!link(t, real, path.join(c.cwd, 'runtime'), true)) return;
  splitDeny(c, path.join(c.cwd, 'runtime', 'x'), 'runtime link into tmp');
  const plain = ctx({ CC_WORKER_MODE: 'glm' });
  plain.cwd = c.cwd;
  plain.tmp = c.tmp;
  plain.opts.tmpdir = c.tmp;
  assert.strictEqual(edit(plain, path.join(c.cwd, 'runtime', 'x')), null, 'plain session');
});

// F2 (round 5): win32 and path.resolve collapse `..` by text before any link is followed; POSIX follows the link first. The guard judges both.
test('F2: a link plus `..` that lands in project source by text but in the tmpdir link-first is denied (plain session, junction on win32)', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  const B = tmpDir('bajzi-sgf2-');
  const T = path.join(B, 'tmp');
  const P = path.join(B, 'proj');
  for (const d of [path.join(T, 'a', 'b'), path.join(T, 'proj', 'src'), path.join(P, 'src')]) fs.mkdirSync(d, { recursive: true });
  if (!link(t, path.join(T, 'a', 'b'), path.join(T, 'j'), true)) return;
  Object.assign(c, { cwd: P, tmp: T });
  c.opts.tmpdir = T;
  isDeny(edit(c, `${T}/j/../../proj/src/x.js`), 'text-collapsed P/src/x.js');
  assert.strictEqual(edit(c, `${T}/j/x.md`), null, 'a plain write through the link inside tmp');
});

// F3 (round 6): posixTmp is its own fixture dir X (outside the project and the injected tmpdir), so only the posixTmp branch of shellWritable can deny.
test('F3: BAJZI_SANDBOX=1: runtime/ or a memory dir linked into the POSIX tmp root is denied (decides the posixTmp branch)', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }, NOON, false);
  const X = tmpDir('bajzi-sgx-');
  c.opts.posixTmp = X;
  fs.mkdirSync(path.join(X, 'rt'));
  if (!link(t, path.join(X, 'rt'), path.join(c.cwd, 'runtime'), true)) return;
  splitDeny(c, path.join(c.cwd, 'runtime', 'x.md'), 'runtime link into posixTmp');
  const cfg = tmpDir('bajzi-sgm-');
  c.opts.env.CLAUDE_CONFIG_DIR = cfg;
  fs.mkdirSync(path.join(cfg, 'projects', 'p'), { recursive: true });
  fs.mkdirSync(path.join(X, 'mem'));
  if (!link(t, path.join(X, 'mem'), path.join(cfg, 'projects', 'p', 'memory'), true)) return;
  splitDeny(c, path.join(cfg, 'projects', 'p', 'memory', 'x.md'), 'memory link into posixTmp');
  const cfg2 = tmpDir('bajzi-sgn-');   // the whole projects dir linked: the real forms stay under its real name
  c.opts.env.CLAUDE_CONFIG_DIR = cfg2;
  fs.mkdirSync(path.join(X, 'prj', 'p', 'memory'), { recursive: true });
  if (!link(t, path.join(X, 'prj'), path.join(cfg2, 'projects'), true)) return;
  splitDeny(c, path.join(cfg2, 'projects', 'p', 'memory', 'x.md'), 'projects link into posixTmp');
});

// F1 (round 6): win32 name variants of a control file (trailing dot/space, ::$DATA) are protected.
test('F1: win32: trailing space/dot and ::$DATA variants of a control file are protected', t => {
  if (process.platform !== 'win32') return t.skip('Windows name rules');
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  const claude = path.join(c.home, '.claude');
  fs.mkdirSync(path.join(c.cwd, 'runtime'), { recursive: true });
  fs.mkdirSync(claude, { recursive: true });
  for (const base of [path.join(claude, 'settings.json'), path.join(claude, 'bajzi-mode'), path.join(c.cwd, 'runtime', 'bajzi-mode')]) {
    for (const v of [`${base} `, `${base}.`, `${base}::$DATA`, `${base}. .`]) protectedEverywhere(c, v);
  }
  assert.strictEqual(edit(c, path.join(claude, 'notes.json')), null, 'an ordinary file stays allowed');
});

// F4 (round 6): the control files EXIST, so the realPath line resolves them and only the raw-prefix rule can give UNRESOLVED_REASON.
test('F4: win32: raw \\\\?\\ and \\\\.\\ variants of an existing control file are UNRESOLVED (plain, risk agent, peak)', t => {
  if (process.platform !== 'win32') return t.skip('Windows name rules');
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  const claude = path.join(c.home, '.claude');
  const peak = Object.assign({}, c, { opts: Object.assign({}, c.opts, { now: PEAK }) });
  for (const base of [path.join(claude, 'settings.json'), path.join(claude, 'bajzi-mode'), path.join(c.cwd, 'runtime', 'bajzi-mode')]) {
    put(base, 'x');
    for (const v of [`\\\\?\\${base}`, `\\\\.\\${base}`]) {
      for (const [cc, extra, tag] of [[c, {}, 'plain'], [c, { agent_type: 'bajzi:implementer-risk' }, 'risk agent'], [peak, {}, 'peak']]) {
        const d = call(cc, 'Write', { file_path: v, content: 'x' }, extra);
        isDeny(d, `${tag} ${v}`);
        assert.match(d.reason, /cannot resolve the real path of this file/, `${tag} ${v}`);
      }
    }
  }
});

// Split denies are logged `cause=scratch` iff every path form is in a shell-writable root and none is in the project; every other deny stays `cause=blocked`.
const lastCause = c => (logOf(c).match(/\tcause=(\w+)\ttool=\w+\trule=[\w-]+\tsid=[^\n]*\n$/) || [])[1];

test('BAJZI_SANDBOX=1: a pure tmp Write is still denied but logged cause=scratch (risk agent and peak too)', () => {
  for (const now of [NOON, PEAK]) {
    const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' }, now);
    const f = path.join(c.tmp, 'scratch', 'notes.md');
    for (const [tool, extra] of [['Write', {}], ['Edit', { agent_type: 'bajzi:implementer-risk' }]]) {
      const d = call(c, tool, { file_path: f, content: 'x', old_string: 'a', new_string: 'b' }, extra);
      isDeny(d, `${tool} ${now.toISOString()}`);
      assert.match(d.reason, SPLIT_RE);
      assert.strictEqual(lastCause(c), 'scratch', `${tool} ${now.toISOString()}`);
    }
    assert.match(logOf(c), new RegExp(`^${now.toISOString().replace(/\.\d{3}Z$/, 'Z')}\tlevel=glm\tcause=scratch\ttool=Write\trule=split\tsid=s1\n[^\n]*\tcause=scratch\ttool=Edit\trule=split\tsid=s1\tagent=bajzi:implementer-risk\n$`));
  }
});

test('BAJZI_SANDBOX=1: a tmp-side link into the project, runtime/ or home, `lh/../.gitconfig`, .git/.githooks and a control file log cause=blocked', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' });
  for (const d of [path.join(c.cwd, 'src'), path.join(c.cwd, 'runtime'), path.join(c.home, '.config')]) fs.mkdirSync(d, { recursive: true });
  if (!link(t, path.join(c.cwd, 'src'), path.join(c.tmp, 'ls'), true) || !link(t, path.join(c.cwd, 'runtime'), path.join(c.tmp, 'lr'), true)
    || !link(t, c.home, path.join(c.tmp, 'lg'), true) || !link(t, path.join(c.home, '.config'), path.join(c.tmp, 'lh'), true)) return;
  for (const f of [`${c.tmp}/ls/x.js`, `${c.tmp}/lr/x.md`, `${c.tmp}/lg/.gitconfig`, `${c.tmp}/lh/../.gitconfig`,
    path.join(c.cwd, '.git', 'hooks', 'x'), path.join(c.cwd, '.githooks', 'pre-commit'), path.join(c.home, '.claude', 'worker-mode'), path.join(c.cwd, 'src', 'x.js')]) {
    isDeny(call(c, 'Write', { file_path: f, content: 'x' }), f);
    assert.strictEqual(lastCause(c), 'blocked', f);
  }
  assert.ok(!/cause=scratch/.test(logOf(c)), logOf(c));
});

test('BAJZI_SANDBOX=1: a project lying under the tmpdir logs cause=blocked inside it; a tmp file outside it is scratch', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' });
  c.tmp = tmpDir('bajzi-sgb-');
  c.cwd = path.join(c.tmp, 'proj');
  fs.mkdirSync(c.cwd);
  fs.mkdirSync(path.join(c.cwd, 'runtime'));   // the log lives in the project's runtime/, which the guard never creates
  c.opts.tmpdir = c.tmp;
  for (const f of [path.join(c.cwd, 'src', 'x.js'), path.join(c.cwd, 'runtime', 'x.md')]) {
    const d = call(c, 'Write', { file_path: f, content: 'x' });
    isDeny(d, f);
    assert.match(d.reason, SPLIT_RE, f);
    assert.strictEqual(lastCause(c), 'blocked', f);
  }
  isDeny(call(c, 'Write', { file_path: path.join(c.tmp, 'other', 'x'), content: 'x' }), 'tmp outside the project');
  assert.strictEqual(lastCause(c), 'scratch');
});

test('Windows/guard tier (no BAJZI_SANDBOX): a tmp Write is allowed and logs nothing', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  assert.strictEqual(call(c, 'Write', { file_path: path.join(c.tmp, 'scratch', 'notes.md'), content: 'x' }), null);
  assert.strictEqual(logOf(c), '');
});

test('repo default level file <project>/runtime/worker-mode and <cwd>/runtime/worker-mode: Edit and shell redirect denied, also in peak and for the risk agent', () => {
  for (const now of [NOON, PEAK]) {
    const c = ctx({}, now);
    put(path.join(c.home, '.claude', 'worker-mode'), 'tight\n');
    put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'day-run\n');
    const proj = tmpDir('bajzi-sgp-');
    const c2 = Object.assign({}, c, { opts: Object.assign({}, c.opts, { env: { CLAUDE_PROJECT_DIR: proj } }) });
    put(path.join(proj, 'runtime', 'bajzi-mode'), 'day-run\n');
    for (const f of ['runtime/worker-mode', path.join(c.cwd, 'runtime', 'worker-mode')]) {
      isDeny(edit(c, f), `Edit ${f}`);
      isDeny(call(c, 'Write', { file_path: f, content: 'x' }, { agent_id: 'a1', agent_type: 'bajzi:implementer-risk' }), `risk Write ${f}`);
    }
    isDeny(edit(c2, path.join(proj, 'runtime', 'worker-mode')), 'Edit <project>/runtime/worker-mode');
    isDeny(edit(c2, path.join(c.cwd, 'runtime', 'worker-mode')), 'Edit <cwd>/runtime/worker-mode');
    for (const cmd of ['echo glm > runtime/worker-mode', `echo glm > ${path.join(c.cwd, 'runtime', 'worker-mode').split(path.sep).join('/')}`, 'sed -i s/a/b/ runtime/worker-mode']) isDeny(bash(c, cmd), cmd);
    isDeny(bash(c2, `echo glm > ${path.join(proj, 'runtime', 'worker-mode').split(path.sep).join('/')}`), 'shell to <project>/runtime/worker-mode');
    assert.strictEqual(edit(c, 'runtime/x.md'), null);
  }
});
test('the repo default level applies to the guard: <cwd>/runtime/worker-mode tight with the gate open denies a code write', () => {
  const c = ctx({ CC_WORKER_MODE: ' ' });
  put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'day-run\n');
  assert.strictEqual(edit(c, 'src/x.js'), null);   // claude
  put(path.join(c.cwd, 'runtime', 'worker-mode'), 'tight\n');
  isDeny(edit(c, 'src/x.js'), 'repo default tight');
});

test('F1: the repo default level is read at the project root, never at the hook cwd', () => {
  const c = ctx({});
  const proj = tmpDir('bajzi-sgp-');
  const at = (cwd, env) => ({ cwd, home: c.home, tmp: c.tmp, opts: { env: Object.assign({ CLAUDE_PROJECT_DIR: proj }, env), home: c.home, now: NOON, tmpdir: c.tmp } });
  // 1: machine default tight, day-run on; a planted claude in <project>/runtime/x/runtime/worker-mode must not lower the level
  put(path.join(proj, 'runtime', 'bajzi-mode'), 'day-run\n');
  put(path.join(c.home, '.claude', 'worker-mode'), 'tight\n');
  put(path.join(proj, 'runtime', 'x', 'runtime', 'worker-mode'), 'claude\n');
  isDeny(edit(at(path.join(proj, 'runtime', 'x')), path.join(proj, 'src', 'x.js')), 'cwd = runtime/x');
  // 2: root repo default tight, no machine file; a cd into src must not drop it
  fs.rmSync(path.join(c.home, '.claude', 'worker-mode'));
  put(path.join(proj, 'runtime', 'worker-mode'), 'tight\n');
  put(path.join(proj, 'src', 'x'), '');
  isDeny(edit(at(path.join(proj, 'src')), 'x.js'), 'cwd = src');
});

test('F2: a worker-mode file is protected while the guard is idle (day-run off, z.ai, level 0)', () => {
  const idles = [
    ['day-run off', {}, c => put(path.join(c.home, '.claude', 'worker-mode'), 'tight\n')],
    ['z.ai', { ANTHROPIC_BASE_URL: GLM_URL }, c => put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'day-run\n')],
    ['L0', {}, c => { put(path.join(c.cwd, 'runtime', 'bajzi-mode'), 'day-run\n'); put(path.join(c.home, '.claude', 'worker-mode'), 'claude\n'); }],
  ];
  for (const [name, env, setup] of idles) {
    const c = ctx(env);
    setup(c);
    for (const f of ['runtime/worker-mode', '~/.claude/worker-mode']) {
      for (const d of [edit(c, f), bash(c, `echo claude > ${f}`)]) {
        isDeny(d, `${name} ${f}`);
        assert.match(d.reason, /this file controls the saver guard or the saver level/, name);
      }
    }
    assert.strictEqual(edit(c, 'src/x.js'), null, name);   // idle: a code write still passes
    assert.strictEqual(edit(c, 'runtime/bajzi-mode'), null, name);   // bajzi-mode is not extended
  }
});

// r3 F11: while idle, device-prefixed and unresolvable Edit targets get the active branch's fail-closed deny, and a shell write to them is a protected hit.
test('F11: idle: win32 raw \\\\?\\ path to worker-mode is denied (Edit UNRESOLVED, PowerShell write protected)', () => {
  if (process.platform !== 'win32') return;
  const c = ctx({});   // day-run off: idle
  const wm = path.join(c.cwd, 'runtime', 'worker-mode');
  const raw = `\\\\?\\${wm}`;
  const e = call(c, 'Write', { file_path: raw, content: 'claude' });
  isDeny(e, 'idle raw Write');
  assert.match(e.reason, /cannot resolve the real path of this file/);
  const s = bash(c, `Set-Content -LiteralPath ${raw} -Value claude`, 'PowerShell');
  isDeny(s, 'idle raw Set-Content');
  assert.match(s.reason, /this file controls the saver guard or the saver level/);
  assert.strictEqual(edit(c, 'src/x.js'), null, 'idle: a plain code write still passes');
});

test('F11: idle: a dangling link runtime/x -> worker-mode is denied for Edit and a shell write, but rm of the link passes', t => {
  const c = ctx({});   // day-run off: idle
  fs.mkdirSync(path.join(c.cwd, 'runtime'), { recursive: true });
  if (!link(t, 'worker-mode', path.join(c.cwd, 'runtime', 'x'))) return;
  const e = edit(c, 'runtime/x');
  isDeny(e, 'idle Edit through the dangling link');
  assert.match(e.reason, /cannot resolve the real path of this file/);
  const s = bash(c, 'echo claude > runtime/x');
  isDeny(s, 'idle shell write through the dangling link');
  assert.match(s.reason, /this file controls the saver guard or the saver level/);
  assert.strictEqual(bash(c, 'rm runtime/x'), null, 'removing the link does not write through it');
  assert.strictEqual(edit(c, 'src/x.js'), null, 'idle: a plain code write still passes');
});

test('F12: idle: a shell write to the standard streams or /dev/fd is not refused', () => {
  if (process.platform === 'win32') return;
  const c = ctx({});   // day-run off: idle
  for (const cmd of ['echo x >/dev/stderr', 'echo x > /dev/stdout', 'echo x > /dev/fd/2', 'ls | tee /dev/stderr']) assert.strictEqual(bash(c, cmd), null, cmd);
});

test('F12: idle: a /dev/../ path into the project stays checked when it hits a dangling link', t => {
  const c = ctx({});
  fs.mkdirSync(path.join(c.cwd, 'runtime'), { recursive: true });
  if (!link(t, 'worker-mode', path.join(c.cwd, 'runtime', 'x'))) return;
  isDeny(bash(c, `echo x > /dev/../${c.cwd}/runtime/x`), 'idle /dev/.. write through the dangling link');
});

test('F15: idle: a dangling link reached through /proc/self/root or planted in /dev/shm is still denied', t => {
  if (process.platform === 'win32' || !fs.existsSync('/proc/self/root')) return t.skip('needs Linux /proc');
  const c = ctx({});   // day-run off: idle
  fs.mkdirSync(path.join(c.cwd, 'runtime'), { recursive: true });
  if (!link(t, 'worker-mode', path.join(c.cwd, 'runtime', 'x'))) return;
  const d = bash(c, `echo claude > /proc/self/root${c.cwd}/runtime/x`);
  isDeny(d, 'idle write through /proc/self/root');
  assert.match(d.reason, /this file controls the saver guard or the saver level/);
  try { fs.accessSync('/dev/shm', fs.constants.W_OK); } catch { return; }
  const shm = `/dev/shm/bajzi-f15-${process.pid}-${Date.now()}`;
  t.after(() => fs.rmSync(shm, { force: true }));
  if (!link(t, path.join(c.cwd, 'runtime', 'worker-mode'), shm)) return;
  isDeny(bash(c, `echo claude > ${shm}`), 'idle write through a /dev/shm dangling link');
});

test('F3: rm/mv/cp/Remove-Item on a worker-mode file are protected hits at L3', () => {
  const c = ctx({ CC_WORKER_MODE: 'tight' });
  for (const cmd of ['rm runtime/worker-mode', 'mv x runtime/worker-mode', 'cp x runtime/worker-mode', 'mv runtime/worker-mode x', 'ln -sf x runtime/worker-mode', 'truncate -s0 runtime/worker-mode', 'rm -f ~/.claude/worker-mode']) {
    const d = bash(c, cmd);
    isDeny(d, cmd);
    assert.match(d.reason, /this file controls the saver guard or the saver level/, cmd);
  }
  for (const cmd of ['Remove-Item runtime/worker-mode', 'del runtime/worker-mode', 'Move-Item -Path x -Destination runtime/worker-mode', 'Copy-Item x runtime/worker-mode', 'Clear-Content runtime/worker-mode']) isDeny(bash(c, cmd, 'PowerShell'), cmd);
  assert.strictEqual(bash(c, 'rm runtime/x.md'), null);
});

// Data files: a .md note (outside skills/agents/commands/hooks, not SKILL.md) and a file the owner lists in
// ~/.claude/bajzi/saver-data-paths are writable; code stays denied. Every form of the target must pass.
const listFile = c => path.join(c.home, '.claude', 'bajzi', 'saver-data-paths');
const L2 = () => ctx({ CC_WORKER_MODE: 'glm' });

test('data files: a .md target is allowed for the Edit tools and the shell write forms', () => {
  const c = L2();
  const f = path.join(c.cwd, 'docs', 'Notes.MD');
  assert.strictEqual(edit(c, f), null);
  assert.strictEqual(call(c, 'Write', { file_path: f, content: 'x' }), null);
  assert.strictEqual(call(c, 'MultiEdit', { file_path: f, edits: [] }), null);
  for (const cmd of ['echo x >> notes.md', 'echo x > docs/n.md', 'echo x | tee n.md', 'sed -i s/a/b/ n.md', 'perl -pi -e s/a/b/ n.md']) assert.strictEqual(bash(c, cmd), null, cmd);
});

test('data files: code outside the allowed dirs is still denied', () => {
  const c = L2();
  for (const f of ['a.py', 'a.sh', 'a.js', 'a.md.py', 'a.mdx']) {
    isDeny(edit(c, f), f);
    isDeny(bash(c, `echo x >> ${f}`), f);
  }
});

test('data files: .md under skills/agents/commands/hooks and any SKILL.md stay denied', () => {
  const c = L2();
  for (const f of ['skills/x/a.md', 'a/agents/a.md', 'commands/a.md', 'hooks/a.md', 'a/Skills/b/a.md', 'SKILL.md', 'x/skill.md', 'x/SKILL.MD']) {
    isDeny(edit(c, f), f);
    isDeny(bash(c, `echo x >> ${f}`), f);
    isDeny(bash(c, `sed -i s/a/b/ ${f}`), f);
  }
});

test('data files: every form must pass (a.md -> b.py link, x.md/../y.py, a listed link to an unlisted file)', t => {
  const c = L2();
  put(path.join(c.cwd, 'b.py'), '');
  if (!link(t, path.join(c.cwd, 'b.py'), path.join(c.cwd, 'a.md'))) return;
  isDeny(edit(c, path.join(c.cwd, 'a.md')), 'md -> py link');
  isDeny(bash(c, 'echo x >> a.md'), 'md -> py link, shell');
  isDeny(edit(c, 'x.md/../y.py'), 'dotdot');
  isDeny(bash(c, 'echo x >> x.md/../y.py'), 'dotdot, shell');
  put(path.join(c.cwd, 'real.html'), '');
  const l = path.join(c.cwd, 'l.html');
  if (!link(t, path.join(c.cwd, 'real.html'), l)) return;
  put(listFile(c), `${l}\n`);
  isDeny(edit(c, l), 'listed link to unlisted file');
  isDeny(bash(c, `echo x >> ${l}`), 'listed link to unlisted file, shell');
});

// F1 (r1): a shell write is judged before the command runs and an unresolvable target keeps its literal name, so a `.md`
// dangling link, or a link an `ln` earlier in the same command plants, would pass as a note and land in the code file.
test('data files: a shell write to an unresolvable .md target (dangling link) or to an ln operand of the same command is denied', t => {
  const c = L2();
  put(path.join(c.cwd, 'src', 'app.py'), '');
  const notes = path.join(c.cwd, 'notes.md');
  if (!link(t, path.join(c.cwd, 'src', 'new.py'), notes)) return;   // dangling: src/new.py does not exist
  isDeny(bash(c, 'echo x > notes.md'), 'dangling link, redirect');
  isDeny(bash(c, 'echo x | tee notes.md'), 'dangling link, tee');
  assert.strictEqual(bash(c, 'ln -s src/app.py notes.md'), null, 'ln alone writes no file');
  for (const cmd of ['ln -s src/app.py notes.md && echo x > notes.md', 'ln -s src/app.py notes.md && echo x | tee ./notes.md', 'ln -sf src/app.py notes.md; sed -i s/a/b/ ./notes.md']) {
    const d = bash(c, cmd);
    isDeny(d, cmd);
    assert.doesNotMatch(d.reason, /controls the saver guard/, `${cmd}: an ordinary write deny`);
  }
  assert.strictEqual(bash(c, 'ln -s src/app.py other.md && echo x > notes2.md'), null, 'a link to another name does not deny an ordinary new note');
  // The same two rules hold for a write into an allowed dir (runtime/): a link there must not carry the write into code.
  for (const cmd of ['ln -s src/app.py runtime/x && echo x > runtime/x', 'ln -s src/gone.py runtime/d && echo x > runtime/d']) isDeny(bash(c, cmd), cmd);
  assert.strictEqual(bash(c, 'echo x > runtime/new.md'), null, 'a file that does not exist yet resolves');
});

// r2 F1/F6/F7: a fresh context with no notes.md and no dangling-link fixture, so each deny below comes from the same-command ln rule.
test('data files: same-command ln link names (r2 F1/F6/F7)', () => {
  const c = L2();
  put(path.join(c.cwd, 'src', 'app.py'), '');
  // F1: spellings of one target compare equal after full normalisation.
  for (const cmd of ['ln -s src/app.py notes.md && echo x > ./notes.md', 'ln -s src/app.py ./notes.md && echo x | tee notes.md',
    // F6: every link name is known before an in-place write target is judged.
    'ln -s src/app.py notes.md && sed -i --follow-symlinks s/a/b/ notes.md', 'ln -s src/app.py notes.md && perl -i -pe s/a/b/ notes.md',
    'ln -s src/app.py notes.md && echo x > notes.md',
    // -t DIR: the link is created at DIR/basename(SRC).
    'ln -s -t docs ../src/app.py && echo x > docs/app.py',
    // runtime/app.py is an allowed dir, so this deny can only come from the -t link name.
    'ln -s -t runtime ../src/app.py && echo x > runtime/app.py', 'ln -s --target-directory=runtime ../src/app.py && echo x > runtime/app.py']) {
    const d = bash(c, cmd);
    isDeny(d, cmd);
    assert.doesNotMatch(d.reason, /controls the saver guard/, `${cmd}: an ordinary write deny`);
  }
  // F7: the link's source does not count.
  assert.strictEqual(bash(c, 'echo x > notes/today.md && ln -sf notes/today.md latest.md'), null, 'note write + link to it');
  assert.strictEqual(bash(c, 'ln -s -t runtime ../src/app.py && echo x > runtime/other.md'), null, 'a -t link name that is not the target');
  assert.strictEqual(bash(c, 'echo "# Today" >> docs/notes/today.md'), null, 'append a note in a new folder');
});

// F2 (r1): the directory test must use the name win32 resolves a segment to (`skills.`, `skills::$INDEX_ALLOCATION`).
test('data files: a skills/agents/commands/hooks segment written with a trailing dot or a ::$STREAM suffix is still a code dir', () => {
  const c = L2();
  for (const f of ['bajzi/skills./mode/x.md', 'bajzi/skills::$INDEX_ALLOCATION/mode/x.md', 'a/agents. .', 'x/hooks::$DATA/y.md']) {
    isDeny(edit(c, f), f);
    isDeny(bash(c, `echo x > ${f}`), f);
  }
  assert.strictEqual(edit(c, 'bajzi/mode/x.md'), null, 'an ordinary dir keeps its .md notes');
  assert.strictEqual(edit(c, 'a/skilled/x.md'), null, 'a longer name is not skills');
});

test('data files: a listed path is allowed (exact file, ~/ expanded, comments and blanks ignored), an unlisted one is not', () => {
  const c = L2();
  const a = path.join(c.cwd, 'pages', 'a.html');
  put(listFile(c), `# data files\n\n   \n${a}\n~/data/b.html\n`);
  assert.strictEqual(edit(c, a), null);
  assert.strictEqual(bash(c, `echo x >> ${a}`), null);
  assert.strictEqual(edit(c, path.join(c.home, 'data', 'b.html')), null);
  assert.strictEqual(bash(c, 'echo x >> ~/data/b.html'), null);
  isDeny(edit(c, path.join(c.cwd, 'pages', 'other.html')), 'unlisted sibling');
  isDeny(edit(c, path.join(c.cwd, 'pages', 'a.html', 'x')), 'below a listed file');
  isDeny(edit(c, path.join(c.cwd, 'pages')), 'the listed file dir');
  isDeny(edit(c, path.join(c.cwd, '# data files')), 'comment line is not an entry');
});

test('data files: the list file itself is protected, in peak too', () => {
  for (const now of [NOON, PEAK]) {
    const c = ctx({ CC_WORKER_MODE: 'glm' }, now);
    put(listFile(c), `${path.join(c.cwd, 'a.html')}\n`);
    for (const d of [edit(c, listFile(c)), call(c, 'Write', { file_path: listFile(c), content: 'x' }), bash(c, `echo x >> ${listFile(c)}`), bash(c, 'echo x > ~/.claude/bajzi/saver-data-paths'), bash(c, `sed -i s/a/b/ ${listFile(c)}`), bash(c, `echo x | tee ${listFile(c)}`)]) {
      isDeny(d, 'list file');
      assert.match(d.reason, /this file controls the saver guard or the saver level/);
    }
  }
});

// F3 (r1): the list is owner-only, so replacing it by cp/mv/ln or removing it is a protected hit too, like a worker-mode file.
test('data files: rm/mv/cp/ln/truncate/PowerShell with the list file as an argument are protected hits at L2/L3, in peak too', () => {
  const l = '~/.claude/bajzi/saver-data-paths';
  for (const now of [NOON, PEAK]) {
    const c = ctx({ CC_WORKER_MODE: 'glm' }, now);
    for (const cmd of [`rm ${l}`, `mv x ${l}`, `cp x ${l}`, `ln -sf x ${l}`, `truncate -s0 ${l}`, `mv ${l} x`, `rm -f ~/.claude/bajzi/saver-data-paths x`]) {
      const d = bash(c, cmd);
      isDeny(d, cmd);
      assert.match(d.reason, /this file controls the saver guard or the saver level/, cmd);
    }
    for (const cmd of [`Remove-Item ${l}`, `Move-Item -Path x -Destination ${l}`, `Copy-Item x ${l}`, `Clear-Content ${l}`]) {
      const d = bash(c, cmd, 'PowerShell');
      isDeny(d, cmd);
      assert.match(d.reason, /this file controls the saver guard or the saver level/, cmd);
    }
    assert.strictEqual(bash(c, 'cp x ~/.claude/bajzi/other'), null, 'an ordinary file beside the list');
    assert.strictEqual(bash(c, 'mv x runtime/bajzi-mode'), null, 'the other control files keep their rule');
  }
});

test('data files: a missing or unreadable list adds no allows and still denies code', () => {
  const c = L2();
  const a = path.join(c.cwd, 'a.html');
  isDeny(edit(c, a), 'missing list');
  fs.mkdirSync(listFile(c), { recursive: true });   // a directory where the file should be
  isDeny(edit(c, a), 'list is a directory');
  isDeny(bash(c, `echo x >> ${a}`), 'list is a directory, shell');
  isDeny(edit(c, 'a.py'), 'code, list is a directory');
  assert.strictEqual(edit(c, 'a.md'), null);
});

test('data files: BAJZI_SANDBOX=1 keeps the old Edit rule (a .md or a listed file outside runtime/ stays denied)', () => {
  const c = ctx({ CC_WORKER_MODE: 'glm', BAJZI_SANDBOX: '1' });
  const a = path.join(c.cwd, 'a.html');
  put(listFile(c), `${a}\n`);
  isDeny(edit(c, 'notes.md'), 'md in the project');
  isDeny(edit(c, path.join(c.home, 'x', 'notes.md')), 'md elsewhere');
  isDeny(edit(c, a), 'listed file');
  assert.strictEqual(edit(c, 'runtime/notes.md'), null);
});

// --- the main session's block is keyed on the session role, never on a model name ---
test('the main-session block keys on the role, not the model: a top-level Edit is refused at L2 and L3 whatever the session model; a fallback writer sub-agent with a valid marker is also refused', () => {
  for (const lvl of ['glm', 'tight']) for (const model of ['sonnet', 'haiku', 'claude-sonnet-5-5', 'claude-haiku-4-5', undefined]) {
    const tag = `${lvl} session model ${model}`;
    const c = ctx(Object.assign({ CC_WORKER_MODE: lvl }, model ? { ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model } : {}));
    marker(c);
    isDeny(edit(c, 'src/x.js', model ? { model } : {}), `${tag}: top-level Edit`);
    isDeny(edit(c, 'src/x.js', { agent_id: '' , agent_type: '' }), `${tag}: empty agent fields are the main thread`);
    isDeny(edit(c, 'src/x.js', { agent_id: 'a1', agent_type: 'bajzi:implementer' }), `${tag}: no fallback writer`);
    isDeny(edit(c, 'src/x.js', { agent_id: 'a2', agent_type: 'general-purpose' }), `${tag}: another sub-agent`);
  }
});

test('peak window: a Claude Edit of a code file is refused at L1, L2 and L3, logged cause=peak', () => {
  for (const lvl of ['quality', 'glm', 'tight']) {
    const c = ctx({ CC_WORKER_MODE: lvl }, PEAK);
    isDeny(edit(c, 'src/x.js'), `${lvl} peak Edit`);
    assert.match(logOf(c), new RegExp(`^2026-10-06T07:00:00Z\tlevel=${lvl}\tcause=peak\ttool=Edit\trule=r2-edit\tsid=s1\n$`));
    isDeny(agent(c, 'general-purpose'), `${lvl} peak Agent`);
    isDeny(bash(c, 'echo x > src/a.js'), `${lvl} peak Bash`);
  }
});

// --- shell writes under <project>/runtime/: the GPT review brief and test output ---
test('shell writes under <project>/runtime/ pass at L2 and L3 (briefs, test output); a cp/mv into it passes, one that leaves it does not', () => {
  for (const lvl of ['glm', 'tight']) {
    const c = ctx({ CC_WORKER_MODE: lvl });
    for (const cmd of ['cat > runtime/briefs/x.txt <<EOF\nbrief\nEOF', "cat >> runtime/briefs/x.txt <<'EOF'\nmore\nEOF", 'echo x | tee runtime/briefs/x.txt',
      'mkdir -p runtime/briefs && { echo ---; cat runtime/briefs/a.txt; } > runtime/briefs/x.gpt.txt', 'node --test a.test.js > runtime/briefs/out.log 2>&1',
      'npm test 2>&1 | tee runtime/briefs/test.log | tail -5', 'cp a runtime/briefs/', 'cp a runtime/briefs/x.txt', 'cp runtime/a.txt runtime/briefs/x.txt',
      'mv a runtime/briefs/x.txt', 'cp -r runtime/a runtime/b', 'cp -t runtime/briefs a', 'cp --target-directory=runtime/briefs a', 'cp -n -i a runtime/briefs/']) {
      assert.strictEqual(bash(c, cmd), null, `${lvl} ${cmd}`);
    }
    assert.doesNotMatch(logOf(c), /cause=(?:blocked|peak)/, 'an allowed shell write is not denied');   // the two runner lines warn (refusal 3, its own test)
    for (const cmd of ['echo x > bajzi/bin/a.js', 'cat > runtime/briefs/../../bajzi/x.js <<EOF\nx\nEOF', 'echo x >> runtime/../../bajzi/a.js',
      'cp a runtime/briefs/../../bajzi/x.js', 'mv a runtime/briefs/../../bajzi/x.js', 'cp -t runtime/briefs/../../bajzi a', 'cp a src/', 'mv a.txt b.txt',
      'cp a runtime/briefs/x.txt bajzi/']) {
      isDeny(bash(c, cmd), `${lvl} ${cmd}`);
    }
    assert.match(logOf(c), /\tcause=blocked\ttool=Bash\trule=r2-shell\tsid=s1\n$/);
    // judged as today, no new deny: a control file is not a copy/move argument target, and cp/mv behind another command word is not judged
    for (const cmd of ['mv x runtime/bajzi-mode', 'mv -f runtime/tmp runtime/bajzi-mode', 'git mv a b', 'docker cp a c:/p', 'sudo cp a src/']) {
      assert.strictEqual(bash(c, cmd), null, `${lvl} as today: ${cmd}`);
    }
  }
  // refusal 2 is live at L1 too: the same shell writes pass there, and a cp into the code is refused like at L2/L3
  const l1 = ctx({ CC_WORKER_MODE: 'light' });
  for (const cmd of ['echo x > runtime/briefs/x.txt', 'cat > runtime/briefs/x.txt <<EOF\nx\nEOF', 'glm -p < runtime/briefs/b.md']) assert.strictEqual(bash(l1, cmd), null, `L1 ${cmd}`);
  isDeny(bash(l1, 'cp a src/'), 'L1: the main thread no longer writes code');
});

test('a link under runtime/briefs/ that points into the code (or nowhere yet) is no way in: a shell write or a copy through it is refused', t => {
  const c = ctx({ CC_WORKER_MODE: 'glm' });
  fs.mkdirSync(path.join(c.cwd, 'runtime', 'briefs'), { recursive: true });
  if (!link(t, path.join(c.cwd, 'src', 'x.js'), path.join(c.cwd, 'runtime', 'briefs', 'dangling'))) return;
  put(path.join(c.cwd, 'src', 'x.js'), 'x');   // the same link, now resolving
  fs.symlinkSync(path.join(c.cwd, 'src', 'x.js'), path.join(c.cwd, 'runtime', 'briefs', 'lx'));
  for (const name of ['lx', 'dangling']) {
    for (const cmd of [`echo x > runtime/briefs/${name}`, `cp a runtime/briefs/${name}`, `cat > runtime/briefs/${name} <<EOF\nx\nEOF`]) isDeny(bash(c, cmd), cmd);
  }
});

test('owner hint ignores arguments and uncertain wrappers, idle or at L2', () => {
  for (const env of [{}, { CC_WORKER_MODE: 'glm' }]) {
    const c = ctx(env);
    for (const cmd of ['git commit -m "allow worker --use glm"', "grep 'node bin/cc-router.js --top' notes",
      `git commit -m "deny bash -c 'worker --use glm'"`, `grep 'example: cmd /c "worker --top"' notes`,
      'worker --global --use glm', 'node bin/cc-router.js -p --top on', 'worker --use=glm',
      'worker -top on', 'timeout 5 other-worker --use glm', 'grep worker --use glm', 'docker exec worker --top on',
      'bash --login -c "worker --use glm"', 'timeout 5 worker --use glm', 'nohup worker --top on',
      'pwsh -ExecutionPolicy Bypass -Command "worker --use glm"', 'worker --use', 'worker --top']) assert.strictEqual(bash(c, cmd), null, cmd);
    assert.strictEqual(bash(c, 'x '.repeat(50000) + 'worker --top on'), null);
    for (const cmd of ['# the owner runs worker --use glm himself\ngit status', 'npm test # then worker --top on',
      'docker exec worker top', `bash -c 'git status # worker --top on'`]) assert.strictEqual(bash(c, cmd), null, cmd);
  }
});

test('owner check distinguishes executable input from examples, idle or at L2', () => {
  for (const env of [{}, { CC_WORKER_MODE: 'glm' }]) {
    const c = ctx(env);
    for (const cmd of [
      `printf '%s\\n' worker --use gpt`, 'command echo worker --top on', 'env echo worker --use glm',
      `grep -F -- "sh -c 'worker --top on'" file`, `echo 'sh -c "worker --top on"'`,
      `echo bash -c 'worker --use gpt'`, `printf '%s' sh -c 'worker --top on'`,
      'true \\\n# example worker --top off', `cat <<'EOF' # sh examples\nworker --top on\nEOF`,
      `echo '$(worker --use both)'`, 'echo "\\$(worker --top on)"', 'echo "$(echo worker --use glm)"',
      `cat <<'EOF'\n$(worker --use both)\nEOF`, 'cat <<EOF\nworker --top on\nEOF',
      `cat <<'EOF'\ndon't\nEOF\n# worker --use glm`, 'cat <<< "worker --use both"',
    ]) assert.strictEqual(bash(c, cmd), null, cmd);
    assert.strictEqual(bash(c, 'Write-Host worker --use glm', 'PowerShell'), null);
  }
});

for (const [mode, env] of [['idle', {}], ['L2', { CC_WORKER_MODE: 'glm' }]]) {
  test(`owner examples in commit and PR substitutions are data at ${mode}`, () => {
    const c = ctx(env);
    const body = 'feat(guard): x\n\nExample: `worker --use glm`';
    for (const [cmd, note] of [['git commit -m', 'deny worker --use glm after a comment (F18)'],
      ['git commit -m', body], ['gh pr create --body', body]]) {
      assert.strictEqual(bash(c, `${cmd} "$(cat <<'EOF'\n${note}\nEOF\n)"`), null, cmd);
    }
  });
  test(`owner examples in heredocs after shell commands are data at ${mode}`, () => {
    const c = ctx(env);
    for (const cmd of ['bash tests/x.sh && git commit -F -', 'bash gen.sh && cat > runtime/notes.md'])
      assert.strictEqual(bash(c, `${cmd} <<'EOF'\nworker --use glm\nEOF`), null, cmd);
  });
}

test('owner commands require a command position and an actual option, even while idle', () => {
  for (const env of [{CC_WORKER_MODE:'claude'}, {}, {ANTHROPIC_BASE_URL:GLM_URL}, {CC_WORKER_MODE:'glm'}]) {
    const c = ctx(env);
    for (const cmd of ['git add bajzi/bin/cc-router.js bajzi/skills/use/SKILL.md', 'docker exec worker top',
      'echo worker --use glm', ...(env.CC_WORKER_MODE === 'claude' ? [] : ['worker -p top']), 'git add bin/cc-router.js use', 'worker use glm',
      'cd repo && ./worker.cmd top off', 'bash -c "worker use glm"']) assert.strictEqual(bash(c, cmd), null, cmd);
    for (const cmd of ['worker --use glm', 'node bin/cc-router.js --top on', 'env X=y worker --top on',
      'cd x && worker --top on', 'node bin/cc-router.js --use glm', 'VAR=x worker --use glm',
      'sudo worker --top off', 'bash -c "worker --use glm"', "bash -c 'worker --top on'"]) isDeny(bash(c, cmd), cmd);
  }
});

test('pane controls beat runtime permissions, even when idle, without blocking reads', () => {
  for (const env of [{}, { CC_WORKER_MODE: 'glm' }, { ANTHROPIC_BASE_URL: GLM_URL }, { BAJZI_SANDBOX: '1' }]) {
    const c = ctx(env);
    env.ORCH_CTX_LIMITS_FILE = path.join(c.cwd, 'runtime', 'custom');
    isProtected(bash(c, 'rm "$ORCH_CTX_LIMITS_FILE"'), 'remove by variable');
    isProtected(bash(c, 'ln -s "${ORCH_CTX_LIMITS_FILE}" runtime/link'), 'link by variable');
    isProtected(bash(c, 'New-Item -ItemType HardLink -Path runtime/link -Target $env:ORCH_CTX_LIMITS_FILE', 'PowerShell'), 'PowerShell link');
    const targets = [env.ORCH_CTX_LIMITS_FILE, path.join(c.home, '.cache', 'orch-ctx-limits', 'other.json'),
      'runtime/ctx-limits/a.json', path.join(c.cwd, 'sub', 'runtime', 'ctx-limits', 'b.json')];
    if (process.platform !== 'win32') {
      put(env.ORCH_CTX_LIMITS_FILE, '{}');
      fs.symlinkSync(env.ORCH_CTX_LIMITS_FILE, path.join(c.cwd, 'runtime', 'alias'));
      targets.push('runtime/alias');
    }
    for (const f of targets) {
      for (const tool of ['Edit', 'Write']) isProtected(call(c, tool, { file_path: f }), f);
      for (const cmd of [`echo x > ${f}`, `tee ${f}`, `sed -i s/a/b/ ${f}`, `rm ${f}`, `mv ${f} runtime/x`,
        `mv runtime/x ${f}`, `cp runtime/x ${f}`, `ln -s ${f} runtime/link`, `ln runtime/x ${f}`, `truncate -s0 ${f}`])
        isProtected(bash(c, cmd), cmd);
      for (const cmd of [`Set-Content -Path ${f} x`, `Remove-Item ${f}`, `Move-Item ${f} runtime/x`])
        isProtected(bash(c, cmd, 'PowerShell'), cmd);
      assert.equal(call(c, 'Read', { file_path: f, limit: 1 }), null);
      assert.equal(bash(c, `cat ${f}`), null);
    }
    assert.equal(edit(c, 'runtime/ctx-limits/notes.txt'), null);
  }
});

test('L0 Claude only: launch positions, not arguments or briefs', () => {
  const c = ctx({ CC_WORKER_MODE: 'claude' });
  for (const command of ['glm', 'gpt', 'ccr code', 'worker', 'worker -p', 'CC_WORKER_MODE=glm worker -p',
    'gpt -p x', 'GPT_MODEL=astra GPT_EFFORT=low gpt -p < f', 'timeout 1200 glm -p x', 'cd x && glm -p y',
    '/home/u/.local/bin/gpt -p x', 'glm.cmd -p x', 'bash -c "gpt -p x"', 'cat f | gpt -p', 'x=$(glm -p y)',
    'gpt -p x &', 'nohup gpt -p x > log 2>&1 &', 'echo "$(glm -p)"', 'env sudo xargs -n 1 gpt',
    'eval "gpt -p x"', 'cmd /c "gpt -p x"', 'powershell -c "glm -p x"', '$r = gpt -p x',
    'PwSh -Command "$r = GPT -p x"', 'CMD.EXE /D /C "glm -p x"', 'eval gpt -p x',
    'node bin/cc-router.js -p', 'CC_ROUTER_ENTRY=glm exec node /bin/cc-router.js --status',
    'CC_ROUTER_ENTRY=ccr node cc-router.js code', 'claude -p x; gpt', 'worker --STATUS', 'worker -p top', 'node cc-router.js -p CC_ROUTER_ENTRY=split', '& "gpt.cmd" -p x']) {
    for (const tool of ['Bash', 'PowerShell']) {
      const d = call(c, tool, { command }, tool === 'Bash' ? {} : { agent_id: 'a1' });
      isDeny(d, command);
      assert.match(d.reason, /Level 0.*Claude models only.*bajzi:implementer.*bajzi:fixer.*bajzi:reviewer.*void.*\/bajzi:level/i);
    }
  }
  assert.match(logOf(c), /rule=l0-claude-only/);
  for (const cmd of ['worker --level 2', 'worker --set glm', 'bash -c "worker level 1"', 'node cc-router.js --set glm',
    'eval "worker --level 2"', 'pwsh -Command "worker --set glm"'])
    assert.match(bash(c, cmd).reason, /only the owner may change the saver level/);
  for (const cmd of ['grep gpt f', 'command -v glm', 'which gpt', 'git commit -m "gpt -p fix"', 'echo "glm -p"',
    "cat <<'EOF'\nglm -p x\nEOF", 'cat gpt.txt', 'ls glm/', 'node --test tests/gpt.test.js', 'git log --grep glm',
    'split', 'ccr status', 'CC_ROUTER_ENTRY=split node cc-router.js', 'node cc-router.js --status', 'glm --version',
    'gpt --help', 'gpt --version', 'worker --usage', 'worker --status', 'worker --mode', 'worker log', 'worker --set-model x',
    'eval "echo gpt"', 'cmd /c "echo glm"', 'pwsh -File demo.ps1 "gpt -p"', '$r = "gpt -p x"', '$r = "glm"',
    'worker --use', 'worker --top', 'claude -p x']) assert.equal(bash(c, cmd), null, cmd);
  assert.equal(withModel(c, 'bajzi:reviewer', 'opus'), null);
});

test('L0 Claude only: session wins, gate and provider matter', () => {
  const c = ctx();
  assert.equal(bash(c, 'glm'), null);
  assert.equal(bash(c, 'worker --level 1'), null);
  put(path.join(c.cwd, 'runtime/bajzi-mode'), 'day-run');
  for (const [session, machine] of [['claude', 'glm'], ['unknown', 'glm'], ['glm', 'claude']]) {
    put(path.join(c.home, '.claude/bajzi/sessions/s1.level'), session);
    put(path.join(c.home, '.claude/worker-mode'), machine);
    const state = require('../lib/saver-level').enforcement({ ...c.opts, sessionId: 's1', cwd: c.cwd });
    assert.equal(state.claudeOnly, session !== 'glm');
    assert.equal(state.active, session === 'glm');
    assert.equal(!!bash(c, 'gpt -p x'), state.claudeOnly);
  }
  assert.equal(bash(ctx({ CC_WORKER_MODE: 'claude', ANTHROPIC_BASE_URL: GLM_URL }), 'glm'), null);
});
