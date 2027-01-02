'use strict';
// nr-stale-inputs: night-run planning never renders from stale inputs.
// launch.sh is rendered on every plan from templates/launch.sh.tmpl (RUN_SH = the current plugin's run.sh),
// BASE is refreshed from a fresh origin fetch before anything is read from it, a merged dependency forces a
// re-render, and REQUIRED_CHECK says which name the night matches. Phrase assertions, no whole-file snapshot.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DIR = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(DIR, ...p), 'utf8').replace(/\r\n/g, '\n');
const LAUNCH = read('templates', 'launch.sh.tmpl');
const SKILL = read('SKILL.md');
const CONFIG = read('templates', 'config.env.tmpl');
const RULES = read('templates', 'NIGHT-RULES.md.tmpl');
const flat = (s) => s.replace(/\s+/g, ' ');
const has = (hay, phrase) => assert.ok(hay.includes(phrase), `missing: ${phrase}`);
const phase = (from, to) => {
  const a = SKILL.indexOf(from), b = SKILL.indexOf(to);
  assert.ok(a >= 0 && b > a, `${from} .. ${to} present in order`);
  return SKILL.slice(a, b);
};
const CMD = 'gh run list -R <owner>/<repo> --limit 3 --json workflowName,name';

test('launch.sh.tmpl: flock refusal, backup abort, detached start with the two placeholders', () => {
  has(LAUNCH, 'set -u');
  has(LAUNCH, 'cd "$BASE" || ');
  has(LAUNCH, 'exec 9>>"$ND/run.flock"');
  has(LAUNCH, 'if ! flock -n 9; then echo "A runner is ALREADY running (run.lock: $(cat "$ND/run.lock"');
  has(LAUNCH, '$DEST.pre-night-$(date +%F-%H%M%S)');
  has(LAUNCH, 'BACKUP FAILED — nothing was overwritten');
  has(LAUNCH, 'exec 8>>"$ND/settings.flock"');
  has(LAUNCH, 'flock 8');
  has(LAUNCH, 'cp "$ND/settings.local.json" "$tmp"');
  has(LAUNCH, 'mv -fT "$tmp" "$DEST"');
  has(LAUNCH, 'export CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=3600000');
  has(LAUNCH, 'setsid nohup bash "{{RUN_SH}}" --config "$ND/config.env" --deadline "{{DEADLINE}}" --date "{{RUN_DATE}}"');
  has(LAUNCH, '>> "$ND/logs/console.log" 2>&1 </dev/null &');
  has(LAUNCH, 'tail -4 "$ND/logs/runner.log"');
});

test('launch.sh.tmpl: the flock check comes before the settings install, which comes before the start', () => {
  const at = (s) => { const i = LAUNCH.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at('flock -n 9') < at('flock 8') && at('flock 8') < at('BACKUP FAILED') && at('BACKUP FAILED') < at('cp "$ND/settings.local.json"')
    && at('cp "$ND/settings.local.json"') < at('mv -fT "$tmp" "$DEST"') && at('mv -fT "$tmp" "$DEST"') < at('setsid nohup'));
});

test('launch.sh.tmpl: no hard-coded plugin cache version path, no other absolute run.sh', () => {
  assert.ok(!/\/bajzi\/1\./.test(LAUNCH), 'literal /bajzi/1.x cache path');
  assert.ok(!/plugins\/cache/.test(LAUNCH), 'literal plugin cache path');
  const code = LAUNCH.split('\n').filter((l) => !l.startsWith('#')).join('\n');
  const runs = code.match(/[^\s"']*run\.sh/g) || [];
  assert.ok(runs.every((r) => r === '{{RUN_SH}}' || r === 'run.sh'), `unexpected run.sh paths: ${runs}`);
});

const render = (over = {}) => {
  const v = { PROJECT: 'proj', BASE: '/tmp/b', NIGHT_DIR: '/tmp/n', RUN_SH: '/plug/skills/night-run/run.sh', DEADLINE: '04:30', RUN_DATE: '2026-10-04', ...over };
  return Object.entries(v).reduce((s, [k, x]) => s.split(`{{${k}}}`).join(x), LAUNCH);
};

test('launch.sh.tmpl rendered with dummy values: no placeholder left and `bash -n` is clean', (t) => {
  const out = render();
  assert.deepStrictEqual(out.match(/{{[A-Za-z_0-9]+}}/g), null);
  has(out, 'setsid nohup bash "/plug/skills/night-run/run.sh" --config "$ND/config.env" --deadline "04:30" --date "2026-10-04"');
  const r = spawnSync('bash', ['-n'], { input: out, encoding: 'utf8' });   // stdin, so Git Bash and WSL bash both read it
  if (r.error) return t.skip(`no bash: ${r.error.code}`);
  assert.strictEqual(r.status, 0, `bash -n: ${r.stderr}`);
});

const renderer = read('render', 'main.py');
test('SKILL.md PHASE C: launch.sh is rendered on every plan, RUN_SH resolved from the current plugin root', () => {
  const c = flat(phase('## PHASE C', '## PHASE D'));
  has(c, '`launch.sh`, rendered from `templates/launch.sh.tmpl` into `<NIGHT_DIR>/launch.sh` on EVERY plan, overwriting an old one');
  has(c, 'RUN_SH="${CLAUDE_PLUGIN_ROOT%/}/skills/night-run/run.sh"');
  has(c, 'never typed from memory, never copied from an earlier launch.sh and never the path of another plugin version');
  has(c, '[ -f "$got" ] || echo "LAUNCH.SH RUN_SH MISSING: $got"');
  has(c, '[ "$got" = "$RUN_SH" ] || echo "LAUNCH.SH RUN_SH STALE: ');
  has(c, 'bash -n "$L"');
  has(c, 'the same check runs again at the gate');
});

test('SKILL.md PHASE A: fresh fetch, clean tracked tree, then a NEW night/base branch, all before any BASE file is rendered', () => {
  const a = phase('## PHASE A', '## PHASE B');
  has(flat(a), 'in THIS phase (an earlier fetch, from another session or an earlier phase, does not count)');
  has(a, '/usr/bin/git -C "<BASE>" fetch origin <BASE_BRANCH>');
  has(a, '/usr/bin/git -C "<BASE>" status --porcelain --untracked-files=no');
  has(flat(a), 'BLOCKER `BASE tracked tree is dirty');
  has(a, 'checkout --no-track -b "night/base-$STAMP" "origin/<BASE_BRANCH>"');
  has(a, 'STAMP=$(date +%Y-%m-%d-%H%M)');
  has(a, '"<NIGHT_DIR>/render-base.sha"');
  // the existing BASE rules stay
  has(flat(a), '`BASE` is an absolute FILESYSTEM PATH');
  has(flat(a), 'is never a deployed tree or a `REPO` coordinate');
  const fetch = SKILL.indexOf('fetch origin <BASE_BRANCH>');
  const branch = SKILL.indexOf('checkout --no-track -b "night/base-$STAMP"');
  const status = SKILL.indexOf('status --porcelain --untracked-files=no');
  const nightRules = SKILL.indexOf('`{{NIGHT_RULES}}` is the full body');
  const rulesCheck = SKILL.indexOf('`render/nr_rules.py`');
  const main = renderer.slice(renderer.indexOf('def main():'));
  assert.ok(main.indexOf('fresh_base(c)') >= 0 && main.indexOf('render_prompts(') > main.indexOf('fresh_base(c)') &&
    main.indexOf('render_settings(') > main.indexOf('render_prompts('));
  has(renderer, "src = src.replace('{{NIGHT_RULES}}', rules.decode())");
  has(renderer, "HERE / 'check.py'");
  assert.ok(fetch >= 0 && status > fetch && branch > status, 'fetch, then the clean check, then the branch');
  assert.ok(nightRules > branch && rulesCheck > branch, 'the NIGHT_RULES render and the rules check come after the branch');
});

test('SKILL.md PHASE C: a merge during planning forces fetch, fast-forward and a full re-render', () => {
  const c = flat(phase('## PHASE C', '## PHASE D'));
  has(c, 'a plan never outlives the base it was rendered from');
  has(c, 'MERGED while you are planning');
  has(c, 'Run `render.sh` again');
  has(renderer, "run(*git, 'merge', '--ff-only', sha)");
  has(renderer, "run(*git, 'fetch', 'origin'");
  has(c, 'starts with `night/base-`');
  has(c, 'RE-RENDER everything that read BASE or the plugin: `BRIEF.md`');
  has(c, '`launch.sh` (with the check above)');
});

test('SKILL.md PHASE D: the gate prints the rendered SHA and refuses on a newer origin', () => {
  const d = flat(phase('## PHASE D', '## PHASE E'));
  has(d, 'Rendered from origin/<BASE_BRANCH> @ <SHA>');
  has(d, 'ls-remote origin "refs/heads/<BASE_BRANCH>"');
  has(d, 'the gate REFUSES (`STALE RENDER: rendered <SHA>, origin now <SHA2>`)');
  has(d, 'launch.sh` was rendered in this plan');
});

test('SKILL.md PHASE E: the launch block is `bash <NIGHT_DIR>/launch.sh` from the session own Bash tool', () => {
  const e = flat(phase('## PHASE E', '## PHASE F'));
  has(e, '```bash bash <NIGHT_DIR>/launch.sh ```');
  has(e, 'a sandboxed `split` session (`BAJZI_SANDBOX=1`)');
  has(e, 'do not run `launch.sh`: go straight to the fallback');
  has(e, '**Where:** the runner host — your Bash tool in this session (fallback above: a plain bash terminal)');
  has(e, 'never work around a refusal');
  assert.ok(!flat(SKILL).includes('You never launch the runner'), 'old owner-launches rule is gone');
  assert.ok(!e.includes('setsid nohup bash <absolute path of run.sh>'), 'the inline launch line is gone');
});

const SESSION_VARS = ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_BRIDGE_SESSION_ID', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'BAJZI_SESSION_LEVEL'];

test('launch.sh: the runner and everything it spawns get no provider env from the launching session', (t) => {
  const os = require('node:os');
  const fwd = (x) => x.split(path.sep).join('/');
  const nd = fwd(fs.mkdtempSync(path.join(os.tmpdir(), 'nr-launch-')));
  const fake = `${nd}/run.sh`;
  fs.writeFileSync(fake, `env > "${nd}/env.out"\n`);
  fs.writeFileSync(`${nd}/settings.local.json`, '{}');
  fs.writeFileSync(`${nd}/config.env`, 'CLAUDE_BIN=bash\n');
  const out = render({ BASE: nd, NIGHT_DIR: nd, RUN_SH: fake });
  const env = { ...process.env, CLAUDECODE: '1', ANTHROPIC_BASE_URL: 'x', ANTHROPIC_AUTH_TOKEN: 'y', CC_WORKER_MODE: '1', BAJZI_SPLIT: '1', BAJZI_SANDBOX: '1', ...Object.fromEntries(SESSION_VARS.map((k) => [k, 'z'])), CLAUDE_CODE_OWNER_X: 'keep' };
  const r = spawnSync('bash', [], { input: out, encoding: 'utf8', env, timeout: 30000 });
  if (r.error || /flock|setsid/.test(r.stderr || '') && /not found/.test(r.stderr || '')) return t.skip('no bash/flock/setsid');
  assert.ok(fs.existsSync(`${nd}/env.out`), `runner did not run: ${r.stdout}${r.stderr}`);
  const got = fs.readFileSync(`${nd}/env.out`, 'utf8');
  assert.ok(!new RegExp(`^(CLAUDECODE|ANTHROPIC_\\w+|CC_WORKER_MODE|BAJZI_SPLIT|BAJZI_SANDBOX|${SESSION_VARS.join('|')})=`, 'm').test(got), got);
  assert.ok(/^CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=/m.test(got), 'launch.sh own export survives');
  assert.ok(/^CLAUDE_CODE_OWNER_X=keep/m.test(got), 'owner-set CLAUDE_CODE_* survives');
});

test('launch.sh: CLAUDE_BIN must resolve in the launch PATH, else exit 1 and no runner', (t) => {
  const dirs = [];
  const os = require('node:os');
  const fwd = (x) => x.split(path.sep).join('/');
  const run = (bin) => {
    const nd = fwd(fs.mkdtempSync(path.join(os.tmpdir(), 'nr-bin-')));
    dirs.push(nd);
    fs.writeFileSync(`${nd}/run.sh`, `echo ran > "${nd}/ran"\n`);
    fs.writeFileSync(`${nd}/settings.local.json`, '{}');
    fs.writeFileSync(`${nd}/config.env`, `CLAUDE_BIN="${bin.replace('@ND@', nd)}"\n`);
    const r = spawnSync('bash', [], { input: render({ BASE: nd, NIGHT_DIR: nd, RUN_SH: `${nd}/run.sh` }), encoding: 'utf8', timeout: 30000 });
    return { r, nd };
  };
  t.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
  const miss = run('@ND@/no-such-claude');
  assert.strictEqual(miss.r.status, 1, miss.r.stdout + miss.r.stderr);
  has(miss.r.stdout, `CLAUDE_BIN not found in the launch PATH: ${miss.nd}/no-such-claude (PATH=`);
  assert.ok(!fs.existsSync(`${miss.nd}/ran`), 'no runner started');
  const okr = run('bash');
  assert.ok(!okr.r.stdout.includes('CLAUDE_BIN not found'), okr.r.stdout + okr.r.stderr);
  assert.ok(okr.r.stdout.includes('launched'), okr.r.stdout);
});

const pat = (s) => (s.match(/ANTHROPIC_\*\|[^)\s]*\)/) || [])[0];
test('launch.sh.tmpl and supervise.sh scrub the identical case pattern', () => {
  const sup = read('supervise.sh');
  assert.ok(pat(LAUNCH) && pat(LAUNCH).includes('CLAUDE_CODE_SESSION_ID'), 'launch pattern found');
  // a split session (cc-router.js) sets BAJZI_SPLIT with CC_WORKER_MODE, and BAJZI_SANDBOX when its sandbox started
  for (const v of ['|BAJZI_SPLIT|', '|BAJZI_SANDBOX)']) has(pat(LAUNCH), v);
  assert.strictEqual(pat(LAUNCH), pat(sup));
});

test('precedence: SKILL.md exempts PHASE E from "the spec wins"', () => {
  has(flat(SKILL), 'PHASE E too (the skill launches the runner itself on the owner\'s go), where this file wins');
});

test('package spec: PHASE E is no longer "a plain bash terminal outside Claude Code"', () => {
  const pk = read('..', '..', '..', 'docs', 'bajzi-package-spec.md');
  assert.ok(!pk.includes('plain bash terminal outside Claude Code'));
});

test('REQUIRED_CHECK: PHASE A checks the configured value against the workflow run names', () => {
  const a = flat(phase('## PHASE A', '## PHASE B'));
  has(a, 'the NAME OF THE WORKFLOW RUN as `gh run list` shows it');
  has(a, 'branch-protection check or job name');
  has(a, '--json workflowName,name --jq \'.[].workflowName\'');
  has(a, 'grep -qxF -- "$REQUIRED_CHECK"');
  has(a, "BLOCKER: REQUIRED_CHECK '$REQUIRED_CHECK' is not a workflow run name; gh shows: ");
});

test('config.env.tmpl and NIGHT-RULES.md.tmpl say which REQUIRED_CHECK name the night needs', () => {
  const c = CONFIG.slice(CONFIG.indexOf('# The NAME of the CI check'), CONFIG.indexOf('REQUIRED_CHECK="<name'));
  has(c, CMD);
  has(c, "NOT the branch-protection check/job");
  has(c, 'workflow file');
  const sec5 = RULES.slice(RULES.indexOf('## 5. CI facts'), RULES.indexOf('## 6.'));
  has(sec5, '`gh run list` shows it');
  has(sec5, 'NOT the branch-protection');
  has(flat(sec5), CMD);
});

test('PHASE A: no local-BASE_BRANCH behind check; REQUIRED_CHECK snippet loads config.env itself', () => {
  const a = flat(phase('## PHASE A', '## PHASE B'));
  assert.ok(!a.includes('rev-list --left-right --count <BASE_BRANCH>...origin/<BASE_BRANCH>'), 'stale behind-check');
  const snip = SKILL.slice(SKILL.indexOf('gh run list -R "<REPO>" --event pull_request --limit 10 --json workflowName,name'));
  assert.ok(snip.indexOf('. ~/night-runs/<project>/config.env') >= 0
    && snip.indexOf('. ~/night-runs/<project>/config.env') < snip.indexOf('grep -qxF -- "$REQUIRED_CHECK"'), 'config.env loaded in the snippet');
});

test('PHASE A deletes earlier night/base-* branches in the step that creates the new one', () => {
  const a = flat(phase('## PHASE A', '## PHASE B'));
  has(a, "for-each-ref --format='%(refname:short)' 'refs/heads/night/base-*'");
  has(a, 'branch -D "$b"');
  assert.ok(a.indexOf('checkout --no-track -b "night/base-$STAMP"') < a.indexOf('branch -D "$b"'));
});

test("launch.sh pins the run's own --date: SKILL.md PHASE C renders {{RUN_DATE}} into it", () => {
  const c = flat(phase('## PHASE C', '## PHASE D'));
  const launch = read('render', 'launch.py');
  has(launch, "('DEADLINE', deadline), ('RUN_DATE', run_date)");
  has(launch, 'tmpl, out, run_sh, project, base, night, deadline, run_date = sys.argv[1:9]');
  has(c, '--deadline "<DEADLINE>" --date "<RUN_DATE>"');
  has(read('render', 'main.py'), "c['BASE'], night, c['DEADLINE'], c['RUN_DATE']");
});

test('WATCHER-BRIEF LAUNCH_LINE is the runner-only command, not launch.sh', () => {
  const s = read('render', 'main.py');
  has(s, "line = (HERE / 'relaunch.txt').read_text()");
  has(s, 'LAUNCH_LINE=line');
  const line = read('render', 'relaunch.txt').trim();
  for (const p of ['CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=3600000', 'setsid nohup bash', '--config', '--deadline', '--date "<RUN_DATE>"',
    '</dev/null', '>> "<NIGHT_DIR>/logs/console.log" 2>&1']) has(line, p);
  assert.ok(line.endsWith(' &'), 'detaches with trailing &');
  assert.ok(!line.includes('launch.sh'), 'launch.sh in the line');
  // a tick is a Claude session too: the relaunched runner must not inherit its identity
  has(line, `for v in $(compgen -e); do case "$v" in ${pat(LAUNCH)} unset "$v";; esac; done; CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=`);
});

test('SUPERVISE-PROMPT relaunches with the same runner-only LAUNCH_LINE as WATCHER-BRIEF, never launch.sh', () => {
  const sup = read('templates', 'SUPERVISE-PROMPT.md.tmpl');
  const watch = read('templates', 'WATCHER-BRIEF.md.tmpl');
  const c = flat(phase('## PHASE C', '## PHASE D'));
  const bullet = c.split('- `SUPERVISE-PROMPT.md`, rendered from')[1].split('- `BRIEF.md`, rendered from')[0];
  has(bullet, "`{{LAUNCH_LINE}}` = the same runner-only command as WATCHER-BRIEF.md's `{{LAUNCH_LINE}}`");
  const relaunch = flat(sup).split('- **Relaunch**')[1].split('ONLY when ALL hold')[0];
  has(relaunch, '`{{LAUNCH_LINE}}`');
  assert.ok(!sup.includes('bash {{NIGHT_DIR}}/launch.sh'), 'supervisor relaunch through launch.sh');
  // Rendered with the one LAUNCH_LINE value PHASE C defines, both prompts carry the identical line.
  const line = read('render', 'relaunch.txt').trim();
  const r = (t) => t.split('{{LAUNCH_LINE}}').join(line);
  has(flat(r(sup)).split('- **Relaunch**')[1].split('ONLY when ALL hold')[0], line);
  has(r(watch), line);
});

// ---------- nr-glm-night: nights at L2/L3 run on GLM ----------
const BRIEF = read('templates', 'BRIEF.md.tmpl');

test('PHASE C config.env render at L2/L3: CLAUDE_BIN glm, MODEL opus, triage and supervisor off', () => {
  const c = flat(phase('## PHASE C', '## PHASE D'));
  has(c, 'At L2/L3 (`glm`/`tight`, the level PHASE A step 8 resolved)');
  has(c, '`CLAUDE_BIN="glm"`');
  has(c, '`MODEL="opus"`');
  has(c, 'cc-router maps the opus alias to glm_orchestrator_model');
  has(c, '`WATCH_TRIAGE="0"`');
  has(c, '`SUPERVISE="0"`');
  has(c, '# off: triage and supervisor run on Claude only (supervise.sh scrubs the router env), a GLM night runs without them');
});

test('PHASE C BRIEF render: three delegation variants', () => {
  const c = flat(phase('## PHASE C', '## PHASE D'));
  has(c, '`{{DELEGATION_TABLE}}` and `{{DELEGATION_MODELS}}`');
  has(c, 'GLM variant at L2/L3, Quality variant at L1, Claude-tier variant at L0');
});

test('PHASE D gate at L2/L3: two BLOCKER greps and the 06:00 UTC deadline check', () => {
  const d = flat(phase('## PHASE D', '## PHASE E'));
  has(d, "`grep -c 'glm -p' <NIGHT_DIR>/BRIEF.md`");
  has(d, "`grep -qx 'CLAUDE_BIN=\"glm\"' <NIGHT_DIR>/config.env`");
  has(d, 'BLOCKER');
  has(d, 'exit 75');
  has(d, 'the deadline in UTC and in local time');
});

test('BRIEF.md.tmpl: GLM variant names glm -p, L0 variant keeps Haiku/Sonnet, body uses the placeholders', () => {
  const head = BRIEF.slice(0, BRIEF.indexOf('\n-->'));
  const g = flat(head.split('DELEGATION VARIANT L2/L3')[1].split('DELEGATION VARIANT L1 ')[0]);
  const l = flat(head.split('DELEGATION VARIANT L0 ')[1]);
  has(g, 'glm -p --model haiku');
  has(g, '| implement a slice, TDD | `glm -p`');
  has(g, '{{BASE}}/runtime/review-queue/<id>.md');
  has(g, 'nothing is merged unattended');
  assert.ok(!/Haiku|Sonnet/.test(g), 'GLM variant names no Claude tier');
  has(l, '| locate code, explore layout | Haiku');
  has(l, '| write a document > 100 lines | Sonnet');
  has(l, 'and documents over 100 lines; `{{MODEL}}` only for a judgment call');
  const body = BRIEF.slice(BRIEF.indexOf('\n-->'));
  assert.strictEqual(body.split('{{DELEGATION_TABLE}}').length, 2);
  assert.strictEqual(body.split('{{DELEGATION_MODELS}}').length, 3); // Quality and default policy passages
  assert.ok(!/\| Haiku /.test(body), 'no hard-coded Haiku row left in the body');
});

test('config.env.tmpl documents CLAUDE_BIN next to MODEL', () => {
  const i = CONFIG.indexOf('MODEL="<reviewer allow-list entry [0]>"');
  const near = flat(CONFIG.slice(i, i + 900));
  has(near, '# CLAUDE_BIN="claude"');
  has(near, 'glm at L2/L3, rendered by PHASE C');
});

// ---- nr-glm-night round 1 ----
const variant = (name, level) => {   // the documented rule: lines strictly between the two fence lines, joined by \n, no trailing newline
  const head = BRIEF.slice(0, BRIEF.indexOf('\n-->'));
  const part = level === 'glm' ? head.split('DELEGATION VARIANT L2/L3')[1].split('DELEGATION VARIANT L1 ')[0] : head.split('DELEGATION VARIANT L0 ')[1];
  const lines = part.split('\n');
  const at = lines.findIndex((l) => l.trim() === `${name}:`);
  assert.ok(at >= 0, name);
  const o = at + 1, c = lines.findIndex((l, i) => i > o && /^\s*```\s*$/.test(l));
  assert.ok(/^\s*```\s*$/.test(lines[o]) && c > o, 'fenced');
  return lines.slice(o + 1, c).join('\n');
};
const GLM_TABLE = variant('DELEGATION_TABLE', 'glm');
const GLM_MODELS = variant('DELEGATION_MODELS', 'glm');

test('PHASE C sets the four config.env keys at EVERY level: replace an uncommented line or append, idempotent', () => {
  const c = flat(phase('## PHASE C', '## PHASE D'));
  has(c, 'setting four keys at EVERY level');
  has(c, 'replace its uncommented line when there is one, or append one when there is none');
  has(c, 'never a second line for a key, so a re-render is idempotent');
  has(c, 'Write the `# off:` line and the two `# was-` lines once');
  has(c, '`CLAUDE_BIN="claude"` and `MODEL="<reviewer allow-list entry [0]>"`');
  has(c, 'ONLY when the `# off:` marker line is present');
  has(c, 'delete the `WATCH_TRIAGE="0"` / `SUPERVISE="0"` lines and the `# off:` line');
  has(c, "put back each `# was-` line that is not `none` as the owner's own line");
  has(c, "saving the owner's previous lines BEFORE overwriting them");
  has(c, "# was-WATCH_TRIAGE: <the owner's uncommented WATCH_TRIAGE line, or none>");
  assert.ok(!c.includes('At L0/L1 config.env is left exactly as it is'));
});

test('PHASE D at L0/L1 refuses a config.env that still holds CLAUDE_BIN="glm"', () => {
  const d = flat(phase('## PHASE D', '## PHASE E'));
  has(d, 'At L0/L1 only');
  has(d, 'At L1 only');
  has(d, `grep -Fq 'gpt -p' <NIGHT_DIR>/BRIEF.md`);
  has(d, `grep -qx 'MODEL="fable"'`);
  has(d, `grep -qx 'STORY_EFFORT="medium"'`);
  has(d, "BLOCKER when `grep -qx 'CLAUDE_BIN=\"glm\"' <NIGHT_DIR>/config.env` succeeds");
});

test('GLM variant overrides section 7 too; L2/L3 settings deny gh pr merge and the gate checks it', () => {
  has(flat(GLM_TABLE), 'overrides sections 4, 5 and 7');
  const c = flat(phase('## PHASE C', '## PHASE D'));
  has(c, '"Bash(gh pr merge:*)", "Bash(*gh pr merge*)"');
  has(c, 'strip every `gh pr merge` allow rule');
  const d = flat(phase('## PHASE D', '## PHASE E'));
  has(d, '`Bash(*gh pr merge*)` is in `permissions.deny` of `<NIGHT_DIR>/settings.local.json`');
  has(d, 'no `gh pr merge` rule is left in `permissions.allow`');
});

test('GLM variant: absolute queue file under BASE with the rq header and status line; PHASE F lists open items', () => {
  const g = flat(GLM_TABLE);
  has(g, '{{BASE}}/runtime/review-queue/<id>.md');
  has(g, 'never inside `{{NIGHT_DIR}}/wt/<id>/`');
  for (const h of ['# Review queue: <id>', 'status: open', 'branch:', 'sprint: <id>', 'files:', '## Evidence']) has(g, h);
  assert.ok(!g.includes('$SAVER_QUEUE_FILE'));
  const f = flat(SKILL.slice(SKILL.indexOf('## PHASE F')));
  has(f, "grep -lE '^status:[ \\t]*(open|pending)' <BASE>/runtime/review-queue/*.md");
  has(f, 'no ledger line');
});

test('GLM variant: the story ends with a RESULT line that is valid under the section 9 grammar', () => {
  const body = BRIEF.slice(BRIEF.indexOf('\n-->'));
  const gram = body.replaceAll('{{GPT_REASON}}', '').match(/^ {3}RESULT <id> <([a-z|]+)> PR#<n or -> review=<([a-z|]+)> rounds=<n> reason=<([a-z|-]+)>$/m);
  assert.ok(gram, 'grammar line');
  const [states, reviews, reasons] = gram.slice(1).map((x) => x.split('|'));
  const m = flat(GLM_TABLE).match(/RESULT <id> (\S+) PR#<n or -> review=([a-z]+) rounds=0 reason=([a-z-]+)/);
  assert.ok(m, 'GLM RESULT line');
  const [, st, rv, rs] = m;
  assert.ok(states.includes(st) && reviews.includes(rv) && (reasons.includes(rs) || rs === '-'), 'tokens in grammar');
  assert.ok(!(['merged', 'open'].includes(st) && rv === 'parked'), 'no contradiction');
  assert.ok(!(st === 'parked' && rs === '-'), 'parked carries a real reason');
  assert.ok(!/BUILT/.test(GLM_TABLE), 'no BUILT token');
});

test('PHASE D at L2/L3: launch-to-deadline interval must not overlap a weekday 06:00-10:00 UTC window', () => {
  const d = flat(phase('## PHASE D', '## PHASE E'));
  has(d, 'launch-to-deadline interval overlaps a weekday 06:00-10:00 UTC window');
  has(d, 'including inside a multi-day run');
  const blk = phase('## PHASE D', '## PHASE E').match(/```bash\n\s*(L=\$\(date -u[\s\S]*?)```/);
  assert.ok(blk, 'peak check script');
  const run = (L, D) => spawnSync('bash', ['-c', blk[1].replace(/^L=.*$/m, `L=${L}; D=${D}`)], { encoding: 'utf8' });
  const t = (s) => Date.parse(s) / 1000;
  const r0 = run(t('2026-10-06T00:00:00Z'), t('2026-10-06T05:00:00Z'));
  if (r0.error) return;
  assert.strictEqual(r0.stdout, '', 'night before the window: clean');
  assert.strictEqual(run(t('2026-10-09T22:00:00Z'), t('2026-10-12T06:00:00Z')).stdout, '', 'weekend is off peak');
  assert.match(run(t('2026-10-09T22:00:00Z'), t('2026-10-12T06:01:00Z')).stdout, /BLOCKER/, 'Monday peak');
  assert.match(run(t('2026-10-06T22:00:00Z'), t('2026-10-07T07:00:00Z')).stdout, /BLOCKER/);
  assert.match(run(t('2026-10-06T22:00:00Z'), t('2026-10-08T05:00:00Z')).stdout, /BLOCKER/);   // multi-day crossing a window
  assert.match(run(t('2026-10-06T08:00:00Z'), t('2026-10-06T12:00:00Z')).stdout, /BLOCKER/);   // launch inside the window
  assert.strictEqual(run(t('2026-10-06T10:00:00Z'), t('2026-10-07T05:59:00Z')).stdout, '');
});

test('GLM variant: a re-run resets an existing queue file status to open and rewrites branch and files', () => {
  const g = flat(GLM_TABLE);
  has(g, 'When it already exists (an earlier night), first reset its `status:` line to `status: open` and rewrite its `branch:` and `files:` lines for this run, then APPEND');
});

test('peak check parses the deadline as LOCAL time: TZ-independent result', () => {
  const blk = phase('## PHASE D', '## PHASE E').match(/```bash\n\s*(L=\$\(date -u[\s\S]*?)```/);
  assert.ok(blk, 'peak check script');
  const t = (s) => Date.parse(s) / 1000;
  const run = (L, dl) => spawnSync('bash', ['-c', blk[1].replace('L=$(date -u +%s)', `L=${L}`).replace('<deadline>', dl)], { encoding: 'utf8', env: { ...process.env, TZ: 'JST-9' } });
  const r0 = run(t('2026-10-06T00:00:00Z'), '2026-10-06 14:00');   // 05:00Z: before the window
  if (r0.error) return;
  assert.strictEqual(r0.stdout, '', 'local 14:00 JST = 05:00Z is clean');
  assert.match(run(t('2026-10-06T00:00:00Z'), '2026-10-06 16:00').stdout, /BLOCKER/);   // 07:00Z
  const d = flat(phase('## PHASE D', '## PHASE E'));
  has(d, 'append the local offset (`date +%z`, e.g. `2026-10-07 04:30 +0900`) to `<deadline>`');
});

test('L0 night brief spells out the mechanical retry ladder without relying on day-run rules', () => {
  const models = flat(variant('DELEGATION_MODELS', 'l0'));
  assert.doesNotMatch(models, /day-run ladder/i);
  assert.match(models, /Sonnet low -> Sonnet medium after failure .* -> orchestrator -> park/);
});

test('L0 variant extracted by the documented rule reproduces the Claude-tier text around both placeholders', () => {
  has(flat(phase('## PHASE C', '## PHASE D')), "the lines strictly between the two fence lines, joined with a single newline, no trailing newline, and the closing fence's indent is not part of it");
  const body = BRIEF.slice(BRIEF.indexOf('\n-->'))
    .replace(/<!-- QUALITY -->[\s\S]*?<!-- OTHERWISE -->\n/g, '').replaceAll('<!-- END QUALITY -->\n', '')
    .replace('{{DELEGATION_TABLE}}', variant('DELEGATION_TABLE', 'l0'))
    .replace('{{DELEGATION_MODELS}}', variant('DELEGATION_MODELS', 'l0'));
  has(body, [
    '| work                          | model        | must return                                |',
    '|-------------------------------|--------------|--------------------------------------------|',
    '| locate code, explore layout   | Haiku        | paths plus <= 10 lines, no file contents   |',
    '| implement a slice, TDD        | Sonnet       | files changed, test counts, <= 15 lines    |',
    '| run a test suite              | Haiku        | pass/fail counts, failing test names only  |',
    '| review a diff                 | general-purpose per 4.1 | the section 4 verdict, <= 20 lines |',
    '| fix review findings           | Sonnet       | what changed, <= 10 lines                  |',
    '| write a document > 100 lines  | Sonnet       | the path plus <= 5 lines                   |',
    '',
    'Every dispatch prompt you write ends with an explicit line budget'].join('\n'));
  has(body, [
    "- **Every other sub-agent's model is your choice**, per the table in section 2:",
    '  Sonnet for implementation, TDD (`bajzi:implementer` where a slice exists),',
    '  fixes (section 4.2) and documents over 100 lines; `{{MODEL}}` only for a judgment call',
    '  the story hinges on; Haiku for exploration, single-fact lookups, log grepping,',
    '  and running or summarising tests. Spend',
    '  model capability where judgment is needed and not elsewhere.'].join('\n'));
  const s7 = body.slice(body.indexOf('## 7. Model policy'), body.indexOf('## 8. Queue'));
  assert.strictEqual(s7.split("Every other sub-agent's model is your choice").length, 2, 'lead-in bullet once');
  assert.strictEqual(s7.split('Spend').length, 2, '"Spend model capability" once');
});

test('GLM DELEGATION_MODELS names glm -p for implementation and fixes, not the orchestrator model', () => {
  const m = flat(GLM_MODELS);
  has(m, '`glm -p` for implementation, TDD, fixes');
  assert.ok(!m.includes('{{MODEL}}'));
});

test('BRIEF head comment admits the live tokens in the variant blocks', () => {
  const head = flat(BRIEF.slice(0, BRIEF.indexOf('\n-->')));
  has(head, 'except the variant blocks below, which hold live tokens');
});

test('BRIEF PR body requires Door and Blast radius; PHASE F lists one-way first, missing = unknown', () => {
  const i5 = BRIEF.indexOf('5. **One PR per story');
  const b = flat(BRIEF.slice(i5, BRIEF.indexOf('\n---', i5)));
  has(b, '`Door: one-way`');
  has(b, '`Door: two-way`');
  has(b, '`Blast radius:');
  const f = flat(SKILL.slice(SKILL.indexOf('## PHASE F')));
  has(f, 'List `Door: one-way` PRs first');
  has(f, 'listed as `Door: unknown` and treated like one-way');
  const ro = SKILL.indexOf('**Review order by reversibility.**');
  const para = flat(SKILL.slice(ro, SKILL.indexOf('\n**', ro + 5)));
  has(para, "quote each PR's `Door:` and `Blast radius:` lines");
  has(para, 'never guess the value');
});

test('BRIEF.md.tmpl 5.1: red CI runs ci-tail.sh, one fixer, park with the tail; placeholder rendered', () => {
  const b = flat(read('templates', 'BRIEF.md.tmpl'));
  has(b, '{{CI_TAIL_SH}}');
  has(b, 'conclusion: failure');
  has(b, 'Read ONLY that file');
  has(b, 'Dispatch ONE fixer');
  has(b, 'A SECOND failure parks the story');
  has(b, '`CI failure tail:` heading');
  has(flat(SKILL), '`{{CI_TAIL_SH}}`');
  assert.ok(fs.existsSync(path.join(DIR, 'ci-tail.sh')), 'ci-tail.sh exists');
  has(b, 'whose `headSha` equals the pushed HEAD');
  has(b, '--json databaseId,status,conclusion,headSha,event');
  has(b, 'CI_TAIL_SH absolute path');
  const st = read('templates', 'settings.local.json.tmpl');
  assert.ok(st.includes('Bash(bash \\"<CI_TAIL_SH>\\" \\"<NIGHT_DIR>\\" *)'), 'allow names the exact rendered ci-tail path');
  assert.ok(!st.includes('*ci-tail'), 'no wildcard before the ci-tail script path');
  has(SKILL, '<CI_TAIL_SH>');
});

test('BRIEF merge step: base check then standalone exact merge; run.sh prompt repeats it; the template keeps no -C merge and no wt allow', () => {
  const b = flat(BRIEF.slice(BRIEF.indexOf('### 5.2 Before merging'), BRIEF.indexOf('### 5.3')));
  has(b, "`gh pr view <n> --json baseRefName,state -q '.baseRefName+\" \"+.state'` must print exactly `{{BASE_BRANCH}} OPEN`");
  has(b, "`{{BASE_BRANCH}} MERGED` means this PR is already squash-merged");
  has(b, 'A print of `CLOSED` or of another base (the PR was closed or retargeted) went wrong and needs a look: end the story `blocked` with `review=pass`, `reason=merge-forbidden`, and name the printed value in the report');
  has(b, 'A gh error or empty output: leave the PR open and report `open`, `reason=merge-forbidden` with what it printed');
  has(b, '`/usr/bin/git -C "{{NIGHT_DIR}}/wt/<id>" merge origin/{{BASE_BRANCH}}`');
  has(b, 'its OWN Bash call, exactly `gh pr merge <n> --squash` run from the story worktree');
  has(b, 'never chained with `;`, `&&` or `|`, never with `--repo`/`-R`, `--admin`, `--auto` or `--delete-branch`');
  has(b, 'anything else is refused and the story ends merge-forbidden');
  const run = fs.readFileSync(path.join(DIR, 'run.sh'), 'utf8');
  has(run, 'as its own Bash call with exactly the shape gh pr merge <n> --squash (no chaining, no --repo/-R/--admin/--auto/--delete-branch) right after a separate gh pr view base check that must print $BASE_BRANCH OPEN');
  const gate = run.split('\n').find((l) => l.includes('apply the merge gate exactly as written')) || '';
  assert.ok(gate.includes('otherwise leave the PR open and report reason=merge-forbidden'), 'a failed base check ends open (gh error/empty) or blocked (CLOSED or another base) like BRIEF 5.2, never PARK');
  assert.ok(!gate.includes('PARK'), 'the gate prompt line never parks');
  const s9 = flat(BRIEF.slice(BRIEF.indexOf('| `merge-forbidden`'), BRIEF.indexOf('| `tests`')));
  has(s9, 'or the merge was refused after the base check printed `{{BASE_BRANCH}} OPEN`');
  has(s9, 'A base check that printed `CLOSED` or another base (the PR was closed or retargeted) is NOT a success: the state is `blocked`');
  assert.ok(s9.indexOf('SUCCESS, not a failure') < s9.indexOf('is NOT a success'), 'success wording precedes and is scoped to the forbidden/refused cases');
  has(run, 'or the merge was refused after the base check printed $BASE_BRANCH OPEN');
  has(run, 'a CLOSED print or another base = the PR was closed or retargeted, end blocked (review=pass) with this reason');
  has(gate, 'a CLOSED print or another base = the PR went wrong, end blocked with reason=merge-forbidden');
  const st = read('templates', 'settings.local.json.tmpl');
  const cmerge = st.match(/Bash\((\/usr\/bin\/git -C [^)]* merge origin\/<BASE_BRANCH>)\)/g) || [];
  assert.strictEqual(cmerge.length, 0, `no -C merge allow in the template (the post-render step writes them exact per queue id): ${cmerge}`);
  const allows = JSON.parse(st).permissions.allow;
  assert.ok(!allows.some((r) => r.includes('/wt/')), 'the template has no wt allow at all, wildcard or not');
  assert.ok(!allows.some((r) => r.includes('wt/*')), 'no allow contains wt/*');
  has(st, 'Bash(/usr/bin/git merge origin/<BASE_BRANCH>)');
  has(st, 'Bash(*gh pr merge*--auto*)');
  has(st, 'Bash(*git -C \\"<NIGHT_DIR>/wt/*\\" * merge origin/<BASE_BRANCH>)');
  has(st, 'Bash(*git -C <NIGHT_DIR>/wt/* * merge origin/<BASE_BRANCH>)');
  has(st, 'Bash(*git -C \\"<NIGHT_DIR>/wt/* *\\" merge origin/<BASE_BRANCH>)');
});

// ---- story-worktree allows are exact per queued id (nr_rules.py + the PHASE C post-render step, extracted) ----
const os = require('node:os');
const NRLIB = read('render', 'nr_rules.py');
const POST = read('render', 'post.py');
const CHECK = read('render', 'check.py');
const BR = ['main', 'feat', 'night'];                                        // BASE_BRANCH, BRANCH_NAMESPACE, BRANCH_PREFIX
const AUTH = '-c user.name="$GIT_AUTHOR_NAME" -c user.email="$GIT_AUTHOR_EMAIL" commit *';
const VERBS = ['fetch origin', 'status --porcelain', 'add -A', 'diff origin/main...HEAD', AUTH, 'push -u origin HEAD', 'push origin HEAD',
  'push -u origin feat/night-*', 'push origin feat/night-*', 'merge origin/main'];   // written by hand, not read from nr_rules.py
const bashRx = (r) => { const m = r.match(/^Bash\((.*)\)$/s); if (!m) return null;   // anchored, every '*' is '.*', ':*' = ' *', the rest literal
  const b = m[1].endsWith(':*') ? m[1].slice(0, -2) + ' *' : m[1];
  return new RegExp('^' + b.split('*').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 's'); };
const matches = (rules, c) => rules.some((r) => (bashRx(r) || /^$/).test(c));
const wtEnv = (t, queue, tag) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `nr-wt-${tag}-`));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const night = path.join(d, 'night-runs', 'app'), base = path.join(d, 'app-night');
  fs.mkdirSync(night, { recursive: true });
  fs.writeFileSync(path.join(night, 'queue.txt'), queue);
  fs.writeFileSync(path.join(night, 'addon-allow.txt'), '');
  fs.writeFileSync(path.join(d, 'nr_rules.py'), NRLIB);
  const sub = { '<CI_TAIL_SH>': '/opt/x/ci-tail.sh', '<BASE_DIR>': base, '<NIGHT_DIR>': night, '<BASE_BRANCH>': 'main', '<BRANCH_PREFIX>': 'night', '<BRANCH_NAMESPACE>': 'feat', '<project>': 'app' };
  const j = JSON.parse(read('templates', 'settings.local.json.tmpl'));
  for (const k of ['allow', 'deny']) j.permissions[k] = j.permissions[k].map((r) => Object.entries(sub).reduce((s, [a, b]) => s.split(a).join(b), r)).filter((r) => !/<[A-Za-z]/.test(r));
  const f = path.join(d, 'settings.local.json');
  fs.writeFileSync(f, JSON.stringify(j));
  const py = (script, args) => spawnSync('python3', ['-', ...args], { input: script, cwd: d, encoding: 'utf8', env: { ...process.env, HOME: d } });
  return { d, night, base, f, py, post: () => py(POST, [f, night, path.join(d, 'NIGHT-RULES.md'), ...BR, path.join(night, 'addon-allow.txt')]),
    check: () => py(CHECK, [f, base, night, path.join(d, 'NIGHT-RULES.md'), ...BR]), allow: () => JSON.parse(fs.readFileSync(f, 'utf8')).permissions.allow };
};

test('night-wt-exact: one exact allow set per queue id, idempotent, no wt wildcard, the check agrees', (t) => {
  const e = wtEnv(t, '# queue\n\nS1|one|-|note a|b\n  S10 |ten|-|n\nS1|dup|-|n\n', 'ok');
  const r1 = e.post();
  assert.strictEqual(r1.status, 0, r1.stderr + r1.stdout);
  const out1 = fs.readFileSync(e.f, 'utf8');
  const allow = e.allow();
  assert.ok(!allow.some((r) => r.includes('/wt/*')), 'no allow contains /wt/*');
  for (const id of ['S1', 'S10']) for (const v of VERBS) for (const p of [`"${e.night}/wt/${id}"`, `${e.night}/wt/${id}`])
    assert.ok(allow.includes(`Bash(/usr/bin/git -C ${p} ${v})`), `${id} ${p} ${v}`);
  assert.strictEqual(allow.filter((r) => r.includes(e.night + '/wt/')).length, 2 * VERBS.length * 2, 'exactly the 10 verbs x 2 quotings x 2 ids');
  for (const gone of ['worktree add', 'worktree list', 'ls-remote', 'cherry']) assert.ok(!allow.some((r) => r.includes('/wt/') && r.includes(gone)), `no wt ${gone}`);
  assert.ok(allow.some((r) => r.includes(`-C "${e.base}" worktree add *`)), 'BASE_DIR forms stay');
  assert.strictEqual(e.post().status, 0);
  assert.strictEqual(fs.readFileSync(e.f, 'utf8'), out1, 'a second post-render run is byte-identical');
  const c = e.check();
  assert.strictEqual(c.status, 0, c.stdout + c.stderr);
  assert.strictEqual(c.stdout, '', 'the rules check is silent on a good render');
  const N = e.night, git = '/usr/bin/git';
  assert.ok(!matches(allow, `${git} -C ${N}/wt/S1\t--exec-path=/x merge origin/main`), 'tab-injected option rejected');
  assert.ok(!matches(allow, `${git} -C ${N}/wt/S1 --exec-path=/x merge origin/main`), 'space-injected option rejected');
  assert.ok(!matches(allow, `${git} -C ${N}/wt/S1/../../x merge origin/main`), 'traversal rejected');
  assert.ok(!matches(allow, `${git} -C ${N}/wt/S2 merge origin/main`), 'an id outside the queue is rejected');
  for (const q of [`"${N}/wt/S1"`, `${N}/wt/S10`]) assert.ok(matches(allow, `${git} -C ${q} merge origin/main`), `brief merge ${q}`);
  const brief = (p) => `${git} -C ${p} -c user.name="$GIT_AUTHOR_NAME" -c user.email="$GIT_AUTHOR_EMAIL" commit -m "WIP: x [night S1]"`;
  const inj = (p) => `${git} -C ${p} -c user.name=a -c core.sshCommand=x -c user.email=b commit -m x`;
  for (const p of [`"${N}/wt/S1"`, `${N}/wt/S1`, `"${e.base}"`, e.base]) {
    assert.ok(matches(allow, brief(p)), `brief commit ${p}`);
    assert.ok(!matches(allow, inj(p)), `injected commit ${p}`);
  }
  assert.ok(matches(allow, `${git} -c user.name="$GIT_AUTHOR_NAME" -c user.email="$GIT_AUTHOR_EMAIL" commit -m x`), 'cwd-form brief commit');
  assert.ok(!matches(allow, `${git} -c user.name=a -c core.sshCommand=x -c user.email=b commit -m x`), 'cwd-form injected commit rejected');
  // the tails are exact (directive A): an option after a verb matches no allow any more, the brief's forms still do
  for (const p of [`"${N}/wt/S1"`, `${N}/wt/S1`]) {
    for (const c of [`${git} -C ${p} fetch origin`, `${git} -C ${p} status --porcelain`, `${git} -C ${p} add -A`, `${git} -C ${p} diff origin/main...HEAD`])
      assert.ok(matches(allow, c), `brief exact form: ${c}`);
  }
  for (const c of [`${git} -C "${N}/wt/S1" diff --output=/tmp/x HEAD`, `${git} -C ${N}/wt/S1 diff --output=/tmp/x HEAD`,
                   `${git} -C "${N}/wt/S1" fetch --upload-pack=x /tmp/r`, `${git} -C ${N}/wt/S1 fetch --upload-pack=x /tmp/r`])
    assert.ok(!matches(allow, c), `option after the verb is no longer auto-approved: ${c}`);
  // only S1 queued: a wt/S10 command is not covered (S1's rules do not leak onto a longer id)
  const s = wtEnv(t, 'S1|one|-|n\n', 'one');
  assert.strictEqual(s.post().status, 0);
  assert.ok(matches(s.allow(), `${git} -C ${s.night}/wt/S1 merge origin/main`));
  assert.ok(!matches(s.allow(), `${git} -C ${s.night}/wt/S10 merge origin/main`));
  assert.ok(!matches(s.allow(), `${git} -C "${s.night}/wt/S10" status --short`));
  // the rules check: a wildcard allow and a lacking id
  const j = JSON.parse(fs.readFileSync(e.f, 'utf8'));
  j.permissions.allow.push(`Bash(${git} -C ${N}/wt/* status*)`);
  const gone = `Bash(${git} -C "${N}/wt/S10" diff origin/main...HEAD)`;
  assert.ok(j.permissions.allow.includes(gone));
  j.permissions.allow = j.permissions.allow.filter((r) => r !== gone);
  fs.writeFileSync(e.f, JSON.stringify(j));
  const bad = e.check();
  assert.strictEqual(bad.status, 1);
  assert.ok(bad.stdout.includes(`WT WILDCARD ALLOW: Bash(${git} -C ${N}/wt/* status*)`), bad.stdout);
  assert.ok(/^MISSING STORY RULE: S10 /m.test(bad.stdout) && !/^MISSING STORY RULE: S1 /m.test(bad.stdout), bad.stdout);
  const again = e.post();   // re-running the step heals both
  assert.strictEqual(again.status, 0);
  assert.strictEqual(fs.readFileSync(e.f, 'utf8'), out1, 're-render restores the exact set');
});

test('night-wt-exact: run.sh prompt_for names the brief commit form the exact allows pin', (t) => {
  const lib = path.join(__dirname, 'lib.sh');
  const run = path.join(DIR, 'run.sh');
  const tmp = fs.mkdtempSync(path.join(process.env.NR_SCRATCH || os.tmpdir(), 'nr-prompt-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const sh = (p) => p.split(path.sep).join('/');
  const nd = path.join(tmp, 'n');
  const script = `. '${sh(lib)}'; nr_make_night '${sh(nd)}'; printf 'S1|slug|-|note\n' >'${sh(nd)}/queue.txt'; ` +
    `nr_config '${sh(nd)}/config.env' '${sh(nd)}' '${sh(nd)}' '${sh(nd)}/no-claude'; ` +
    `cd '${sh(tmp)}' && bash '${sh(run)}' --config '${sh(nd)}/config.env' --dry-run 2>&1`;
  const out = spawnSync('bash', ['-c', script], { encoding: 'utf8' }).stdout;
  assert.match(out, /git -c user\.name="\$GIT_AUTHOR_NAME" -c user\.email="\$GIT_AUTHOR_EMAIL" commit/,
    `the prompt's commit sentence must name the brief's exact form: ${out.split('\n').find((l) => l.includes('pin it with')) || 'no commit line'}`);
});

test('night-wt-exact: a queue id outside run.sh\'s rule fails the render, never skipped or rendered', (t) => {
  for (const id of ['-x', 'a b', '.hid', 'a/b']) {
    const e = wtEnv(t, `S1|one|-|n\n${id}|two|-|n\n`, 'bad');
    const r = e.post();
    assert.notStrictEqual(r.status, 0, `id ${JSON.stringify(id)} must fail`);
    assert.ok(/QUEUE ID INVALID/.test(r.stderr + r.stdout), r.stderr);
    assert.ok(!e.allow().some((x) => x.includes('/wt/')), 'nothing was rendered for a failed render');
  }
});
