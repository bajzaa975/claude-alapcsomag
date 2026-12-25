'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rtkConfigPath } = require('../check');
const { configPath, offListServed } = require('../../../hooks/node/lib/reviewer-models');

const CHECK = path.join(__dirname, '..', 'check.js');
const REAL_MANIFEST = path.join(__dirname, '..', 'manifest.json');
const SKILL = path.join(__dirname, '..', 'SKILL.md');

const MANIFEST = {
  marketplaces: [{ source: 'anthropics/claude-plugins-official' }, { source: 'bajzaa975/claude-alapcsomag' }],
  plugins: [{ id: 'bajzi@bajzi-plugins' }, { id: 'superpowers@claude-plugins-official' }],
  settings_merge: { theme: 'dark', permissions: { defaultMode: 'auto', deny: ['Read(.env)'] }, env: { PONYTAIL_DEFAULT_MODE: 'lite' } },
  user_mcps: { 'token-savior': {}, 'code-review-graph': {} },
  rtk: { required: false, exclude_commands: ['ssh', 'curl'] },
  bajzi_config: { path: '~/.claude/bajzi/config.json', reviewer_models: ['opus', 'sonnet'] },
  forbidden_leftovers: {
    paths: ['~/.claude/hooks/gsd-*', '~/.claude/gsd-core', '~/.claude-mem'],
    settings_substrings: ['gsd-', '.planning/'],
    deny_rules: [{ rule: 'Read(.env.*)', why: 'narrowed to the explicit env list' }],
  },
};

const PLUGIN_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', '.claude-plugin', 'plugin.json'), 'utf8')).version;

function machine() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-chk-'));
  const c = path.join(home, '.claude');
  fs.mkdirSync(path.join(c, 'plugins'), { recursive: true });
  fs.mkdirSync(path.join(c, 'bajzi'), { recursive: true });
  const w = (rel, v) => fs.writeFileSync(path.join(home, rel), typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  w('.claude/plugins/known_marketplaces.json', {
    'claude-plugins-official': { source: { source: 'github', repo: 'anthropics/claude-plugins-official' } },
    'bajzi-plugins': { source: { source: 'github', repo: 'bajzaa975/claude-alapcsomag' } },
  });
  w('.claude/plugins/installed_plugins.json', { version: 2, plugins: {
    'bajzi@bajzi-plugins': [{ scope: 'user' }],
    'superpowers@claude-plugins-official': [{ scope: 'user' }],
    'frontend-design@claude-plugins-official': [{ scope: 'project', projectPath: 'x' }],
  } });
  const statusFile = path.join(c, 'bajzi', 'statusline.js');
  fs.writeFileSync(statusFile, '// stub\n');
  fs.writeFileSync(path.join(c, 'bajzi', 'statusline.version'), PLUGIN_VERSION + '\n');
  w('.claude/settings.json', { theme: 'dark', permissions: { defaultMode: 'auto', deny: ['Read(.env)', 'Read(x)'] }, env: { PONYTAIL_DEFAULT_MODE: 'lite' },
    statusLine: { type: 'command', command: `node "${statusFile.split(path.sep).join('/')}"` } });
  w('.claude.json', { mcpServers: { 'token-savior': {}, 'code-review-graph': {} } });
  w('.claude/bajzi-mode', 'day-run\n');
  w('.claude/bajzi/config.json', { reviewer_models: ['opus', 'sonnet'] });
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'rtk'), '');
  fs.writeFileSync(path.join(bin, 'rtk.exe'), '');
  const env = { BAJZI_HOME: home, PATH: bin, APPDATA: path.join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: path.join(home, '.config') };
  const cfg = rtkConfigPath(home, env);
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  fs.writeFileSync(cfg, '[hooks]\nexclude_commands = [\n  "ssh",\n  "curl",\n]\n');
  w('.claude/bajzi/settings-local.json', {});
  const mpath = path.join(home, 'manifest.json');
  fs.writeFileSync(mpath, JSON.stringify(MANIFEST));
  env.BAJZI_MANIFEST = mpath;
  return { home, c, env, statusFile };
}

function run(m, args = []) {
  const env = Object.assign({ SystemRoot: process.env.SystemRoot || '', BAJZI_SETUP_NO_CLI: '1' }, m.env);
  const r = spawnSync(process.execPath, [CHECK, ...args], { env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

const edit = (m, rel, fn) => {
  const p = path.join(m.home, rel);
  const v = JSON.parse(fs.readFileSync(p, 'utf8'));
  fn(v);
  fs.writeFileSync(p, JSON.stringify(v));
};

test('a machine matching the manifest is clean (exit 0)', () => {
  const r = run(machine());
  assert.strictEqual(r.out, 'setup --check: clean\n');
  assert.strictEqual(r.code, 0);
});

test('plugins: missing and extra user-scope plugins drift; project-scope ones are ignored', () => {
  const m = machine();
  edit(m, '.claude/plugins/installed_plugins.json', v => {
    delete v.plugins['superpowers@claude-plugins-official'];
    v.plugins['claude-mem@thedotmack'] = [{ scope: 'user' }];
  });
  const r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT plugin-missing superpowers@claude-plugins-official$/m);
  assert.match(r.out, /^DRIFT plugin-extra claude-mem@thedotmack$/m);
  assert.doesNotMatch(r.out, /frontend-design/);
  assert.match(r.out, /setup --check: 2 drift item\(s\)\n$/);
});

test('marketplaces: missing and extra', () => {
  const m = machine();
  edit(m, '.claude/plugins/known_marketplaces.json', v => {
    delete v['bajzi-plugins'];
    v.ponytail = { source: { source: 'github', repo: 'DietrichGebert/ponytail' } };
  });
  const r = run(m);
  assert.match(r.out, /^DRIFT marketplace-missing bajzaa975\/claude-alapcsomag$/m);
  assert.match(r.out, /^DRIFT marketplace-extra ponytail$/m);
});

test('settings_merge: wrong scalar and missing array item drift', () => {
  const m = machine();
  edit(m, '.claude/settings.json', v => { v.theme = 'light'; v.permissions.deny = ['Read(x)']; });
  const r = run(m);
  assert.match(r.out, /^DRIFT setting-drift theme is "light", want "dark"$/m);
  assert.match(r.out, /^DRIFT setting-drift permissions\.deny missing "Read\(\.env\)"$/m);
});

test('advisorModel: real manifest carries it and check reports drift on it', () => {
  assert.strictEqual(JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8')).settings_merge.advisorModel, 'opus');
  const m = machine();
  fs.writeFileSync(m.env.BAJZI_MANIFEST, JSON.stringify(Object.assign({}, MANIFEST, { settings_merge: Object.assign({}, MANIFEST.settings_merge, { advisorModel: 'opus' }) })));
  const r = run(m);
  assert.match(r.out, /^DRIFT setting-drift advisorModel is undefined, want "opus"$/m);
  edit(m, '.claude/settings.json', v => { v.advisorModel = 'opus'; });
  assert.strictEqual(run(m).out, 'setup --check: clean\n');
});

test('MCP_TIMEOUT: real manifest pins it, pitfalls and pyright-lsp; check reports env drift on it', () => {
  const real = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  assert.strictEqual(real.settings_merge.env.MCP_TIMEOUT, '60000');
  const ids = real.known_pitfalls.map(e => e.id);
  assert.ok(ids.includes('uvx-mcp-cold-start-timeout'));
  assert.ok(ids.includes('plugin-update-can-add-a-mod'));
  assert.ok(real.plugins.some(p => p.id === 'pyright-lsp@claude-plugins-official'));
  const m = machine();
  const env = Object.assign({}, MANIFEST.settings_merge.env, { MCP_TIMEOUT: '60000' });
  fs.writeFileSync(m.env.BAJZI_MANIFEST, JSON.stringify(Object.assign({}, MANIFEST, { settings_merge: Object.assign({}, MANIFEST.settings_merge, { env }) })));
  assert.match(run(m).out, /^DRIFT setting-drift env\.MCP_TIMEOUT is undefined, want "60000"$/m);
  edit(m, '.claude/settings.json', v => { v.env.MCP_TIMEOUT = '60000'; });
  assert.strictEqual(run(m).out, 'setup --check: clean\n');
});

test('permissions.defaultMode: missing and different values drift', () => {
  const m = machine();
  edit(m, '.claude/settings.json', v => { delete v.permissions.defaultMode; });
  let r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT setting-drift permissions\.defaultMode is undefined, want "auto"$/m);
  edit(m, '.claude/settings.json', v => { v.permissions.defaultMode = 'acceptEdits'; });
  r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT setting-drift permissions\.defaultMode is "acceptEdits", want "auto"$/m);
});

test('status line: foreign command, missing command, missing file', () => {
  const m = machine();
  edit(m, '.claude/settings.json', v => { v.statusLine.command = 'node "C:/x/.claude/hooks/gsd-statusline.js"'; });
  assert.match(run(m).out, /^DRIFT statusline-foreign node "C:\/x\/\.claude\/hooks\/gsd-statusline\.js"$/m);
  edit(m, '.claude/settings.json', v => { delete v.statusLine; });
  assert.match(run(m).out, /^DRIFT statusline-missing /m);
  fs.rmSync(m.statusFile);
  assert.match(run(m).out, /^DRIFT statusline-file-missing ~\/\.claude\/bajzi\/statusline\.js$/m);
});

test('status line copy older than the plugin -> statusline-stale; equal or newer -> nothing', () => {
  const m = machine();
  const stampFile = path.join(m.c, 'bajzi', 'statusline.version');
  assert.doesNotMatch(run(m).out, /statusline-stale/);
  fs.writeFileSync(stampFile, '1.0.0\n');
  assert.match(run(m).out, new RegExp(`^DRIFT statusline-stale 1\\.0\\.0, plugin ${PLUGIN_VERSION.replace(/\./g, '\\.')}$`, 'm'));
  fs.writeFileSync(stampFile, '999.0.0\n');
  assert.doesNotMatch(run(m).out, /statusline-stale/);
  fs.rmSync(stampFile);
  assert.match(run(m).out, /^DRIFT statusline-stale unstamped, plugin /m);
  fs.rmSync(m.statusFile);
  const out = run(m).out;
  assert.doesNotMatch(out, /statusline-stale/);
  assert.match(out, /^DRIFT statusline-file-missing /m);
});

test('user MCPs, rtk, rtk exclude list and bajzi-mode', () => {
  const m = machine();
  edit(m, '.claude.json', v => { delete v.mcpServers['code-review-graph']; });
  fs.rmSync(path.join(m.home, 'bin', 'rtk'));
  fs.rmSync(path.join(m.home, 'bin', 'rtk.exe'));
  fs.writeFileSync(rtkConfigPath(m.home, m.env), '[hooks]\nexclude_commands = ["ssh"]\n');
  fs.rmSync(path.join(m.c, 'bajzi-mode'));
  const r = run(m);
  assert.match(r.out, /^DRIFT mcp-missing code-review-graph$/m);
  assert.match(r.out, /^DRIFT rtk-missing /m);
  assert.match(r.out, /^DRIFT rtk-exclude-missing curl$/m);
  assert.match(r.out, /^DRIFT bajzi-mode-missing /m);
  fs.rmSync(rtkConfigPath(m.home, m.env));
  assert.match(run(m).out, /^DRIFT rtk-config-missing /m);
});

test('forbidden leftovers: files, dirs and settings substrings', () => {
  const m = machine();
  fs.mkdirSync(path.join(m.c, 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(m.c, 'hooks', 'gsd-statusline.js'), '');
  fs.writeFileSync(path.join(m.c, 'hooks', 'my-own-hook.js'), '');
  fs.mkdirSync(path.join(m.c, 'gsd-core'));
  fs.mkdirSync(path.join(m.home, '.claude-mem'));
  edit(m, '.claude/settings.json', v => {
    v.hooks = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node C:/u/.claude/hooks/gsd-secret-read-guard.js' }] }] };
    v.permissions.allow = ['Read(.planning/*)'];
  });
  const r = run(m);
  assert.match(r.out, /^DRIFT leftover \.claude\/hooks\/gsd-statusline\.js$/m);
  assert.match(r.out, /^DRIFT leftover \.claude\/gsd-core$/m);
  assert.match(r.out, /^DRIFT leftover \.claude-mem$/m);
  assert.match(r.out, /^DRIFT leftover-setting gsd-$/m);
  assert.match(r.out, /^DRIFT leftover-setting \.planning\/$/m);
  assert.doesNotMatch(r.out, /my-own-hook/);
});

test('forbidden leftovers: an old broad deny rule left in settings.json permissions.deny', () => {
  const m = machine();
  edit(m, '.claude/settings.json', v => { v.permissions.deny.push('Read(.env.*)', 'Read(.env.*x)'); });
  const r = run(m);
  assert.match(r.out, /^DRIFT leftover-deny Read\(\.env\.\*\): narrowed to the explicit env list$/m);
  assert.doesNotMatch(r.out, /\.env\.\*x/);
  assert.strictEqual(r.code, 1);
});

test('unreadable settings.json is reported, not a crash', () => {
  const m = machine();
  fs.writeFileSync(path.join(m.c, 'settings.json'), '{ broken');
  const r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT unreadable settings\.json$/m);
  assert.strictEqual(r.err, '');
});

test('--json output and an unreadable manifest (exit 2)', () => {
  const m = machine();
  fs.rmSync(path.join(m.c, 'bajzi-mode'));
  const j = JSON.parse(run(m, ['--json']).out);
  assert.deepStrictEqual(j.drift, [{ id: 'bajzi-mode-missing', detail: '~/.claude/bajzi-mode' }]);
  m.env.BAJZI_MANIFEST = path.join(m.home, 'nope.json');
  assert.strictEqual(run(m).code, 2);
});

test('check.js is read-only: no file under HOME changes', () => {
  const m = machine();
  fs.rmSync(path.join(m.c, 'bajzi-mode'));
  const snap = () => {
    const out = {};
    const walk = d => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); const s = fs.statSync(p);
      if (s.isDirectory()) walk(p); else out[p] = fs.readFileSync(p, 'utf8') + '|' + s.mtimeMs; } };
    walk(m.home);
    return out;
  };
  const before = snap();
  run(m);
  run(m, ['--json']);
  assert.deepStrictEqual(snap(), before);
});

test('reviewer allow-list: invalid (missing, GLM id) and drifted from the manifest', () => {
  const m = machine();
  const cfg = path.join(m.c, 'bajzi', 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ reviewer_models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'opus'] }));
  assert.doesNotMatch(run(m).out, /reviewer-models/);
  fs.writeFileSync(cfg, JSON.stringify({ reviewer_models: ['sonnet', 'opus'] }));
  assert.match(run(m).out, /^DRIFT reviewer-models-drift have sonnet,opus, manifest opus,sonnet$/m);
  fs.writeFileSync(cfg, JSON.stringify({ reviewer_models: ['opus', 'glm-5.3'] }));
  assert.match(run(m).out, /^DRIFT reviewer-models-invalid .*glm-5\.3/m);
  fs.rmSync(cfg);
  assert.match(run(m).out, /^DRIFT reviewer-models-invalid .*missing/m);
});

test('setup step 11 writes the manifest default under BAJZI_HOME (same override as every reader)', () => {
  const m = machine();
  fs.rmSync(path.join(m.c, 'bajzi', 'config.json'));
  const mm = /node -e "([^"]+)" "\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/setup\/manifest\.json"/.exec(fs.readFileSync(SKILL, 'utf8').split('Reviewer allow-list')[1]);
  assert.ok(mm, 'step 11 command not found in SKILL.md');
  const decoy = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-decoy-'));   // os.homedir() for the child: never the real home
  const r = spawnSync(process.execPath, ['-e', mm[1], m.env.BAJZI_MANIFEST],
    { env: Object.assign({}, process.env, { BAJZI_HOME: m.home, HOME: decoy, USERPROFILE: decoy }), encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(decoy, '.claude', 'bajzi', 'config.json')), 'wrote under os.homedir(), not BAJZI_HOME');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(m.c, 'bajzi', 'config.json'), 'utf8')), { reviewer_models: ['opus', 'sonnet'] });
  assert.doesNotMatch(run(m).out, /reviewer-models/);
});

test('real manifest: reviewer allow-list default is a valid, non-empty Claude alias list at ~/.claude/bajzi/config.json', () => {
  const m = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  assert.strictEqual(m.bajzi_config.path, '~/.claude/bajzi/config.json');
  assert.ok(m.bajzi_config.reviewer_models.length > 0);
  for (const id of m.bajzi_config.reviewer_models) assert.match(id, /^(opus|sonnet|haiku|fable)$/);
});

test('real manifest (GLM-only coders T6): reviewer_models is Opus then Sonnet; --first prints Opus, the main-session launch default', t => {
  const m = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  assert.deepStrictEqual(m.bajzi_config.reviewer_models, ['opus', 'sonnet']);
  assert.match(m.bajzi_config.note, /no reviewer dispatch takes entry \[0\]/i);
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-rmt6-'));
  t.after(() => fs.rmSync(h, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(configPath(h)), { recursive: true });
  fs.writeFileSync(configPath(h), JSON.stringify({ reviewer_models: m.bajzi_config.reviewer_models }));
  const first = spawnSync(process.execPath, [path.join(__dirname, '..', '..', '..', 'hooks', 'node', 'lib', 'reviewer-models.js'), '--first'],
    { env: { BAJZI_HOME: h }, encoding: 'utf8' });
  assert.strictEqual(first.status, 0, first.stdout);
  assert.strictEqual(first.stdout, 'opus\n');
  // the Sonnet fallback is on the list, so the served-model check passes it
  assert.deepStrictEqual(offListServed({ tool_response: { resolvedModel: 'claude-sonnet-5-5' } }, h), []);
  assert.deepStrictEqual(offListServed({ tool_response: { resolvedModel: 'claude-opus-5-5' } }, h), []);   // the stated known cost
});

test('real manifest: new blocks present, GSD retired, no GSD permissions left', () => {
  const m = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  assert.strictEqual(m.gsd.default_install, false);
  assert.strictEqual(m.gsd.machine_exception, undefined);
  assert.strictEqual(m.gsd.laptop_retained_hooks, undefined);
  assert.strictEqual(m.settings_merge.permissions.defaultMode, 'auto');
  assert.ok(m.settings_merge.permissions.allow.includes('EnterWorktree'));
  const allow = m.settings_merge.permissions.allow;
  const ALLOW = [
    'ExitWorktree',
    'Read',
    'Glob',
    'Grep',
    'LS',
    'TodoWrite',
    'WebSearch',
    'WebFetch',
    'NotebookRead',
    'mcp__orch-bus',
    'mcp__code-review-graph__query_graph_tool',
    'mcp__code-review-graph__detect_changes_tool',
    'mcp__code-review-graph__get_review_context_tool',
    'mcp__code-review-graph__get_impact_radius_tool',
    'mcp__code-review-graph__semantic_search_nodes_tool',
    'mcp__code-review-graph__build_or_update_graph_tool',
    'mcp__token-savior__find_symbol',
    'mcp__token-savior__get_function_source',
    'mcp__token-savior__search_codebase',
    'Bash(cat:*)',
    'Bash(rtk read:*)',
    'Bash(head:*)',
    'Bash(tail:*)',
    'Bash(wc:*)',
    'Bash(rtk wc:*)',
    'Bash(grep:*)',
    'Bash(rtk grep:*)',
    'Bash(rg:*)',
    'Bash(rtk rg:*)',
    'Bash(ls:*)',
    'Bash(rtk ls:*)',
    'Bash(jq:*)',
    'Bash(rtk jq:*)',
    'Bash(diff:*)',
    'Bash(rtk diff:*)',
    'Bash(stat:*)',
    'Bash(rtk stat:*)',
    'Bash(file:*)',
    'Bash(which:*)',
    'Bash(ps:*)',
    'Bash(rtk ps:*)',
    'Bash(pgrep:*)',
    'Bash(df:*)',
    'Bash(rtk df:*)',
    'Bash(du:*)',
    'Bash(rtk du:*)',
    'Bash(uname:*)',
    'Bash(date:*)',
    'Bash(sed -n:*)',
    'Bash(mkdir -p:*)',
    'Bash(git status:*)',
    'Bash(rtk git status:*)',
    'Bash(git log:*)',
    'Bash(rtk git log:*)',
    'Bash(git diff:*)',
    'Bash(rtk git diff:*)',
    'Bash(git show:*)',
    'Bash(rtk git show:*)',
    'Bash(git rev-parse:*)',
    'Bash(git ls-files:*)',
    'Bash(git branch)',
    'Bash(git branch --list:*)',
    'Bash(git branch -a)',
    'Bash(git branch -vv)',
    'Bash(git branch --show-current)',
    'Bash(git fetch:*)',
    'Bash(git add:*)',
    'Bash(git commit:*)',
    'Bash(git worktree add:*)',
    'Bash(git worktree list:*)',
    'Bash(git stash list:*)',
    'Bash(git stash push:*)',
    'Bash(pytest:*)',
    'Bash(rtk pytest:*)',
    'Bash(python -m pytest:*)',
    'Bash(python3 -m pytest:*)',
    'Bash(python -m unittest:*)',
    'Bash(python3 -m unittest:*)',
    'Bash(npm test:*)',
    'Bash(npm run test:*)',
    'Bash(npm run build:*)',
    'Bash(npm run lint:*)',
    'Bash(rtk npm run test:*)',
    'Bash(rtk npm run build:*)',
    'Bash(rtk npm run lint:*)',
    'Bash(node --test:*)',
    'Bash(ruff check:*)',
    'Bash(ruff format:*)',
    'Bash(rtk ruff:*)',
    'Bash(pyright:*)',
    'Bash(tsc:*)',
    'Bash(npx tsc:*)',
    'Bash(rtk tsc:*)',
    'Bash(eslint:*)',
    'Bash(npx eslint:*)',
    'Bash(rtk lint:*)',
    'Bash(cargo test:*)',
    'Bash(cargo build:*)',
    'Bash(rtk cargo test:*)',
    'Bash(rtk cargo build:*)',
    'Bash(go test:*)',
    'Bash(go build:*)',
    'Bash(rtk go test:*)',
    'Bash(rtk go build:*)',
    'Bash(gh pr view:*)',
    'Bash(gh pr list:*)',
    'Bash(gh pr diff:*)',
    'Bash(gh pr checks:*)',
    'Bash(gh issue view:*)',
    'Bash(gh issue list:*)',
    'Bash(rtk gh pr view:*)',
    'Bash(rtk gh pr list:*)',
    'Bash(rtk gh pr diff:*)',
    'Bash(rtk gh pr checks:*)',
    'Bash(rtk gh issue view:*)',
    'Bash(rtk gh issue list:*)',
    'Bash(tmux list-sessions:*)',
    'Bash(tmux list-windows:*)',
    'Bash(tmux list-panes:*)',
    'Bash(tmux capture-pane:*)',
    'Bash(psmux list-sessions:*)',
    'Bash(psmux list-windows:*)',
    'Bash(psmux list-panes:*)',
    'Bash(psmux capture-pane:*)',
    'Bash(brain digest:*)',
    'Bash(brain find:*)',
    'Bash(brain what:*)',
    'Bash(brain predesign:*)',
    'Bash(brain note:*)',
  ];
  assert.deepStrictEqual(allow, ['EnterWorktree', ...ALLOW]);
  for (const w of ['Bash(rtk:*)', 'Bash(find:*)', 'Bash(env:*)', 'Bash(rm:*)', 'Bash(git push:*)', 'Bash(sed -i:*)', 'Bash(python -I:*)', 'Bash(python3 -I:*)', 'Bash(git checkout:*)', 'Bash(git branch:*)']) assert.ok(!allow.includes(w), w);
  assert.strictEqual(allow.length, new Set(allow).size);
  // no Bash allow prefix may cover the force/discard forms of switch/checkout
  for (const cmd of ['git switch --discard-changes x', 'git switch -f x', 'git switch -C main HEAD~1', 'git checkout -b x -f', 'git switch -c x --discard-changes', 'git checkout -f x']) {
    for (const e of allow) { const mm = /^Bash\((.*):\*\)$/.exec(e); if (mm) assert.ok(!cmd.startsWith(mm[1]), `${e} matches ${cmd}`); }
  }
  assert.deepStrictEqual(allow.filter((e) => e.startsWith('Bash(git checkout') || e.startsWith('Bash(git switch')), []);
  assert.strictEqual(typeof m.allow_note, 'string');
  // explicit env names keep the tracked .env.example readable; .env.[!e]* was measured inverted on Claude Code 2.1.288
  assert.deepStrictEqual(m.settings_merge.permissions.deny, ['Read(.env)', 'Read(.env.local)', 'Read(.env.*.local)',
    'Read(.env.production*)', 'Read(.env.development*)', 'Read(.env.test*)', 'Read(.env.staging*)', 'Read(.secrets)']);
  assert.deepStrictEqual(m.forbidden_leftovers.deny_rules.map(x => x.rule), ['Read(.env.*)', 'Edit(.env.*)']);
  assert.strictEqual(m.settings_merge.remoteControlAtStartup, true);
  assert.deepStrictEqual(m.user_mcps['code-review-graph'].args, ['code-review-graph', 'serve']);
  assert.deepStrictEqual(m.secret_patterns, ['*.pem', '*.key', 'id_rsa*', 'id_ed25519*', 'credentials.json']);
  assert.match(m.gsd.status, /^retired/);
  assert.deepStrictEqual(Object.keys(m.user_mcps).sort(), ['code-review-graph', 'token-savior']);
  assert.strictEqual(m.statusline.target, '~/.claude/bajzi/statusline.js');
  assert.ok(m.forbidden_leftovers.paths.includes('~/.claude/gsd-core'));
  assert.deepStrictEqual(m.rtk.exclude_commands, ['ssh', 'scp', 'curl', 'keyring', 'deploy', 'release', 'publish', 'migrate', 'git commit', 'git push', 'git merge', 'git rebase', 'git checkout', 'git switch', 'git worktree', 'git tag', 'git reset', 'git stash', 'git add', 'git rm', 'git mv', 'git restore', 'git clean', 'git pull', 'git fetch', 'git cherry-pick', 'git revert', 'git am', 'git apply', 'git branch', 'git gc', 'git submodule', 'git config', 'git -C', 'git -c', 'git remote', 'git init', 'git clone', 'git notes', 'git bisect', 'git update-ref', 'git sparse-checkout', 'git --git-dir', 'git --work-tree']);
  assert.ok(Array.isArray(m.secret_patterns));
  const sm = JSON.stringify(m.settings_merge);
  assert.ok(!sm.includes('gsd-core') && !sm.includes('.planning') && !sm.includes('STATE.md'), sm);
});

test('setup SKILL.md documents --check, the status line step and user MCPs', () => {
  const s = fs.readFileSync(SKILL, 'utf8');
  assert.match(s, /node "\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/setup\/check\.js"/);
  assert.match(s, /node "\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/setup\/install-statusline\.js"/);
  assert.match(s, /claude mcp add-json --scope user/);
  assert.match(s, /bajzi_config\.reviewer_models/);
  assert.doesNotMatch(s, /LEAVE the GSD hooks/);
  assert.doesNotMatch(s, /Do not touch the GSD hooks/);
});

test('real manifest lists the mods and the marketplace ships them at their own plugin.json version', () => {
  const m = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  const root = path.join(__dirname, '..', '..', '..', '..');
  const mp = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'marketplace.json'), 'utf8'));
  for (const n of ['cache-timer', 'nightrun-pane']) {
    assert.ok(m.plugins.some(p => p.id === `${n}@bajzi-plugins`), n);
    const v = JSON.parse(fs.readFileSync(path.join(root, n, '.claude-plugin', 'plugin.json'), 'utf8')).version;
    const e = mp.plugins.find(p => p.name === n);
    assert.strictEqual(e.source, `./${n}`);
    assert.strictEqual(e.version, v);
  }
});

test('mod docs state the cache-timer 60-minute assumption and the nightrun-pane layout limit', () => {
  const root = path.join(__dirname, '..', '..', '..', '..');
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
  // Only the mods' own README bullets and spec §2 row: the same words appear elsewhere in both files.
  const line = (p, re) => read(p).split('\n').filter(l => re.test(l)).join('\n');
  const row = line('docs/bajzi-package-spec.md', /^\| Mods \(cache-timer, nightrun-pane\) \|/);
  assert.ok(row, 'spec §2 Mods row');
  const ct = [read('cache-timer/.claude-plugin/plugin.json'), line('README.md', /^- \*\*`cache-timer`\*\*/), row];
  for (const t of ct) assert.match(t, /60-minute/);
  for (const t of ct) assert.match(t, /overage/);
  const np = [read('nightrun-pane/.claude-plugin/plugin.json'), line('README.md', /^- \*\*`nightrun-pane`\*\*/), row];
  for (const t of np) assert.match(t, /runtime\/nightrun/);
  for (const t of np) assert.match(t, /external orchestrator/);
});

test('setup content stays public-neutral: no plan/task ids, dev box, retained-hook exception, Hungarian triggers', () => {
  const root = path.join(__dirname, '..', '..', '..', '..');
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
  const manifest = read('bajzi/skills/setup/manifest.json');
  const why = JSON.parse(manifest).plugins.find(p => p.id === 'bajzi@bajzi-plugins').why;
  assert.match(why, /agents/);
  assert.doesNotMatch(why, /plan\)|\bT[345]\b/);
  assert.doesNotMatch(manifest, /dev box/);
  assert.doesNotMatch(read('bajzi/skills/setup/SKILL.md'), /retained-hook/);
  assert.doesNotMatch(read('bajzi/skills/which/SKILL.md'), /melyik|parancs|owner's global/);
});

test('known_pitfalls carry current guidance: no old bajzi versions, no incident narrative', () => {
  const dir = path.join(__dirname, '..', '..', '..');
  const cur = JSON.parse(fs.readFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).version;
  const pit = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8')).known_pitfalls
    .filter(e => !String(e.id || '').startsWith('gsd-'));
  const text = JSON.stringify(pit);
  for (const v of text.match(/(?<![\d.])1\.\d+\.\d+\b/g) || []) assert.strictEqual(v, cur, `old version ${v}`);
  assert.doesNotMatch(text, /found the hard way|caught during|Before 1\./);
});

test('a pinned plugin is never updated or auto-installed by setup PHASE D step 3', () => {
  const plugins = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8')).plugins;
  assert.strictEqual(plugins.find(p => p.id === 'ponytail@ponytail').pinned, '4.10.0');
  const skill = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8');
  const step3 = skill.slice(skill.indexOf("3. The manifest's `plugins` list"), skill.indexOf('NEVER RE-ENABLE'));
  assert.ok(step3.length > 100);
  assert.match(step3, /pinned/);
  assert.match(step3, /pinned at <version>, not updated/);
  assert.match(step3, /pinned, install by hand at <version>/);
  assert.match(step3, /claude plugin list/);
  assert.match(step3, /MISMATCH, roll back by hand to <version>/);
  assert.match(step3, /== `pinned`: report "pinned at <version>, not updated"/);
  assert.match(step3, /!= `pinned`: report "pinned at <version>, installed <installed>: MISMATCH/);
  const pit = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8')).known_pitfalls.find(e => e.id === 'plugin-update-can-add-a-mod');
  assert.match(pit.action, /pinned/);
});

test('spec passages quoting the DAY-RUN.log field pattern carry the finish-only rule or point to it', () => {
  const spec = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'docs', 'bajzi-package-spec.md'), 'utf8');
  let n = 0;
  for (const m of spec.matchAll(/<task-class> model=/g)) {
    n++;
    const w = spec.slice(Math.max(0, m.index - 900), m.index + 900);
    assert.ok((/when it is FINISHED/.test(w) && /never a full id/.test(w)) || /Saver-level routing table row/.test(w), `no finish-only rule near offset ${m.index}`);
  }
  assert.ok(n >= 2);
});

// ---- machine-local settings overlay, public autoMode rule, global rules ----
const OVERLAY = '.claude/bajzi/settings-local.json';
const AUTO = { autoMode: { allow: ['$defaults', '[bajzi] rule v2'] }, permissions: { allow: ['Bash(glm -p:*)'] } };
const withManifest = (m, sm) => fs.writeFileSync(m.env.BAJZI_MANIFEST, JSON.stringify(Object.assign({}, MANIFEST, { settings_merge: Object.assign({}, MANIFEST.settings_merge, sm) })));

test('overlay: missing prints exactly one note line, not drift, exit 0; --json stays pure JSON', () => {
  const m = machine();
  fs.unlinkSync(path.join(m.home, OVERLAY));
  const r = run(m);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.out, 'note: no machine-local settings overlay (~/.claude/bajzi/settings-local.json)\nsetup --check: clean\n');
  assert.deepStrictEqual(JSON.parse(run(m, ['--json']).out), { drift: [] });
});

test('overlay: present entries are merged into the wanted settings (scalars, arrays), BOM tolerated', () => {
  const m = machine();
  fs.writeFileSync(path.join(m.home, OVERLAY), '\uFEFF' + JSON.stringify({ theme: 'light', autoMode: { environment: ['$defaults', '[x] one'] } }));
  let r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT setting-drift theme is "dark", want "light"$/m);
  assert.match(r.out, /^DRIFT setting-drift autoMode\.environment missing "\$defaults"$/m);
  assert.match(r.out, /^DRIFT setting-drift autoMode\.environment missing "\[x\] one"$/m);
  assert.doesNotMatch(r.out, /^note:/m);
  edit(m, '.claude/settings.json', v => { v.theme = 'light'; v.autoMode = { environment: ['$defaults', '[x] one'] }; });
  assert.strictEqual(run(m).out, 'setup --check: clean\n');
});

test('overlay: unparseable = one DRIFT settings-overlay unreadable line, no crash', () => {
  const m = machine();
  fs.writeFileSync(path.join(m.home, OVERLAY), '{ nope');
  const r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT settings-overlay unreadable$/m);
  assert.match(r.out, /setup --check: 1 drift item\(s\)\n$/);
  assert.strictEqual(r.err, '');
});

test('overlay: stale same-tag entry in settings is reported with its first 60 chars; untagged extras are not', () => {
  const m = machine();
  fs.writeFileSync(path.join(m.home, OVERLAY), JSON.stringify({ autoMode: { allow: ['$defaults', '[owner] new rule'] } }));
  const old = '[owner] old narrowed rule ' + 'x'.repeat(80);
  edit(m, '.claude/settings.json', v => { v.autoMode = { allow: ['$defaults', '[owner] new rule', old, 'user prose'] }; });
  const r = run(m);
  assert.strictEqual(r.code, 1);
  assert.ok(r.out.split('\n').includes(`DRIFT setting-drift autoMode.allow stale ${old.slice(0, 60)}`));
  assert.doesNotMatch(r.out, /user prose/);
  assert.match(r.out, /setup --check: 1 drift item\(s\)\n$/);
});

test('public autoMode rule: manifest drift is reported; stale old [bajzi] rule too', () => {
  const m = machine();
  withManifest(m, AUTO);
  let r = run(m);
  assert.match(r.out, /^DRIFT setting-drift autoMode\.allow missing "\[bajzi\] rule v2"$/m);
  assert.match(r.out, /^DRIFT setting-drift permissions\.allow missing "Bash\(glm -p:\*\)"$/m);
  edit(m, '.claude/settings.json', v => { v.autoMode = { allow: ['$defaults', '[bajzi] rule v1', '[bajzi] rule v2'] }; v.permissions.allow = ['Bash(glm -p:*)']; });
  r = run(m);
  assert.match(r.out, /^DRIFT setting-drift autoMode\.allow stale \[bajzi\] rule v1$/m);
  edit(m, '.claude/settings.json', v => { v.autoMode.allow = ['$defaults', '[bajzi] rule v2']; });
  assert.strictEqual(run(m).out, 'setup --check: clean\n');
});

test('real manifest: public autoMode rule, no broad glm -p allow rule, nothing trips forbidden_leftovers', () => {
  const real = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  const sm = real.settings_merge;
  assert.strictEqual(sm.permissions.defaultMode, 'auto');
  assert.strictEqual(sm.autoMode.allow[0], '$defaults');
  assert.strictEqual(sm.autoMode.allow.length, 2);
  assert.match(sm.autoMode.allow[1], /^\[bajzi\] saver-mode worker: .*`glm -p`/);
  for (const w of ['gpt -p', 'kimi -p']) assert.ok(sm.autoMode.allow[1].includes('`' + w + '`'), w);
  assert.match(sm.autoMode.allow[1], /bypassPermissions` is allowed only together with `--settings`/);
  // no allow rule may pre-approve a bypassPermissions / skip-permissions glm/gpt/kimi -p run that has no --settings deny list
  const risky = ['glm', 'gpt', 'kimi'].flatMap((w) => [`${w} -p "x" --permission-mode bypassPermissions`, `${w} -p "x" --dangerously-skip-permissions`]);
  for (const e of sm.permissions.allow || []) {
    const mm = /^Bash\((.*?)(:\*|\*)?\)$/.exec(e);
    if (mm) for (const c of risky) assert.ok(!c.startsWith(mm[1].trim()) || /--settings/.test(e), `${e} approves: ${c}`);
  }
  const hay = JSON.stringify(sm.autoMode) + JSON.stringify(sm.permissions.allow || []);
  for (const s of real.forbidden_leftovers.settings_substrings) assert.ok(!hay.includes(s), s);
});

test('worker deny-list: valid, deny-only, blocks push and the env files; every bypassPermissions launch names --settings', () => {
  const BAJZI = path.join(__dirname, '..', '..', '..');
  const wd = JSON.parse(fs.readFileSync(path.join(BAJZI, 'lib', 'worker-deny.settings.json'), 'utf8'));
  assert.deepStrictEqual(Object.keys(wd).sort(), ['_comment', 'enabledPlugins', 'permissions']);
  // channel plugins off (a worker's channel server would replace the live session's poller); never any other plugin
  assert.deepStrictEqual(wd.enabledPlugins, Object.fromEntries(['telegram', 'discord', 'imessage', 'fakechat'].map((n) => [`${n}@claude-plugins-official`, false])));
  assert.deepStrictEqual(Object.keys(wd.permissions), ['deny']);
  const deny = wd.permissions.deny;
  assert.ok(deny.includes('Bash(*git push*)'));
  for (const r of ['Read(.env)', 'Read(.env.local)', 'Read(.env.*.local)', 'Read(.env.production*)', 'Read(.env.development*)', 'Read(.env.test*)', 'Read(.env.staging*)']) {
    assert.ok(deny.includes(r), r);
  }
  assert.ok(!deny.includes('Read(.env.*)'));
  for (const f of ['skills/lib/dispatch.md', 'skills/mode/SAVER-RULES.md', 'skills/mode/SAVER-L1.md', 'skills/mode/SAVER-L3.md']) {
    for (const line of fs.readFileSync(path.join(BAJZI, f), 'utf8').split('\n')) {
      if (line.includes('bypassPermissions')) assert.match(line, /bypassPermissions.*--settings/, `${f}: ${line}`);
    }
  }
  const dispatch = fs.readFileSync(path.join(BAJZI, 'skills/lib/dispatch.md'), 'utf8');
  assert.ok(/glm -p --permission-mode bypassPermissions --settings "\$\{CLAUDE_PLUGIN_ROOT\}\/lib\/worker-deny\.settings\.json" </.test(dispatch));
  // routing-full r1 F4: bin/README.md names the card-gated fallback at L2 only, like the guard and the level texts. At L1, and at
  // L3 on a Claude main, a GLM peak or limit goes to the GPT rungs, then to a park behind ONE info card: no fallback card.
  const readme = fs.readFileSync(path.join(BAJZI, 'bin', 'README.md'), 'utf8');
  const fallback = readme.split('## Claude fallback (`worker --fallback-ok`)')[1].split(/^## /m)[0];
  assert.match(fallback, /^At L2 a session on Claude does not write code itself/m);
  assert.match(fallback, /writers \(`bajzi:implementer`, `bajzi:implementer-risk`, `bajzi:fixer`\) pass at L2 only: model haiku\nor sonnet on the dispatch\. At L1, and at L3 on a Claude main, the marker opens nothing/);
  assert.doesNotMatch(fallback, /at L2 and L3|At L2\/L3|sonnet only at L3/);
  const peak = readme.split('`CC_GLM_PEAK_OK=1` — bypass')[1].split('\n- `')[0];
  assert.match(peak, /At saver level L2 a Claude writer or reviewer step parks the task behind the fallback card/);
  assert.match(peak, /At L3 on a Claude main, the GPT fallbacks run without approval/);
  assert.match(peak, /L1 has no GLM peak rule/);
  assert.doesNotMatch(peak, /L2\/L3/);
});

// Quality review takes precedence over the reviewer switch.
// Both rounds use Opus; a switch cannot open an external fallback.
test('L1 uses only the Opus Agent reviewer before switch rules', () => {
  const BAJZI = path.join(__dirname, '..', '..', '..');
  const dispatch = fs.readFileSync(path.join(BAJZI, 'skills/lib/dispatch.md'), 'utf8');
  const section = dispatch.split(/^## External reviewer$/m)[1].split(/^## /m)[0];
  const rules = [...section.matchAll(/^([1-9])\. (.*)$/gm)].map((m) => m[2]);
  assert.match(rules[0], /is L1 -> bajzi:reviewer Agent with model opus, effort medium \(Tier 2\/3\) or high \(Tier 1\/unknown\), both rounds; no fallback; never the external path/);
  const switchRule = rules.findIndex((r) => /`worker --reviewer`/.test(r));
  assert.ok(switchRule > 0, 'the switch rules must follow the L1 rule');
  // Rule 1 must not deny that switch `kimi` sends L0 reviews to Kimi (bin/README.md: "goes to Kimi at L0 and at L2").
  assert.doesNotMatch(section, /run at L2 only/);
  const l1 = fs.readFileSync(path.join(BAJZI, 'skills/mode/SAVER-L1.md'), 'utf8');
  assert.match(l1, /review -> bajzi:reviewer Agent with model opus, effort medium for an all-Tier-2\/3 slice, high for Tier 1 or unknown, both rounds; no fallback reviewer/);
  assert.doesNotMatch(l1, /bajzi:reviewer with model sonnet/);
  const template = fs.readFileSync(path.join(BAJZI, 'skills/mode/templates/dispatch-review.md'), 'utf8');
  assert.doesNotMatch(template, /allow-list \[0\]/);
  assert.match(template, /At L1: bajzi:reviewer Agent with model opus.*no fallback.*At L3: the review runs on the external path/);
  assert.match(template, /bajzi:reviewer on sonnet, effort high/);
});

const MODE = (f) => fs.readFileSync(path.join(__dirname, '..', '..', '..', 'skills/mode', f), 'utf8');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const FWD = 'glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}"';
const rowOf = (text, re) => { const l = text.split('\n').find((x) => re.test(x)); assert.ok(l, `no row matches ${re}`); return l; };
const FWD_RE = esc(FWD);
// R1: SAVER-L3.md is the manual Claude main's text. The default L3 main is the GPT session (GPT-SESSION.md), and a
// Claude main started with `worker --claude` runs the L3 Claude-main table unchanged: the same rungs and fallbacks, reviews on
// the Kimi external path, no Claude reviewer and no card. No GLM-session text is left in it.
test('R1 SAVER-L3.md: the default L3 main is the GPT session; a manual Claude main (worker --claude) runs the L3 Claude-main table unchanged, no Claude reviewer', () => {
  const l3 = MODE('SAVER-L3.md');
  assert.ok(l3.split('\n').length <= 40, `the hook injects head -40 of the file: ${l3.split('\n').length} lines`);
  const row = (re) => rowOf(l3, re);
  row(/^SAVER LEVEL L3 \(tight\)\. The DEFAULT L3 main is a GPT session: GPT-SESSION\.md is its text\. This file is for the manual Claude main, started with `worker --claude`: Claude Sonnet, effort high \(Opus via \/model\)\.$/);
  row(/^A session that reached L3 through a level switch while on Opus: ask the owner to run \/model sonnet\.$/);
  row(/^A Claude main at L3 runs the L3 Claude-main table \(SAVER-L3-CLAUDE\.md\) unchanged: the same rungs, the same fallbacks, the same park rule\./);
  row(new RegExp(`^COMMANDS: FLASH = ${FWD_RE} --model haiku --effort high "<task>" \\(glm_fast_model\\); G54 = ${FWD_RE} --effort high "<task>" \\(glm_model\\);$`));
  row(/^Reviews: the Kimi external reviewer \(dispatch\.md `## External reviewer`\), effort high, Tier 1 max; the fallbacks are the L3 Claude-main table's review row \(GPT-written code: G54 xhigh; GLM-written code: astra high\)\. No Claude reviewer at L3\.$/);
  row(/^CHECKER != WRITER, by family \(GLM, GPT, Claude, Kimi\): the reviewer is never the writer and not of the writer's family; the same family only as the last fallback\. Unknown tier counts as normal\.$/);
  row(/^NIGHT RUN: a night run stays GLM-only \(`worker -p`\): every fallback condition \(peak, limit\) parks the task and the morning report lists it\.$/);
  assert.match(l3, /GUARD: every Claude helper agent is refused except bajzi:plan-critic on Fable and web-fetch on Haiku \(reading pages\); your own code writes \(Edit\/Write and the shell write forms\) are refused/);
  assert.doesNotMatch(l3, /L3 TABLE, task -> GLM rung|Claude fallback|worker --fallback-ok|THIS SESSION RUNS ON GLM|glm_orchestrator_model|effort max|IN THIS SESSION|no Claude model is reachable/);
});

// R1g: GLM-SESSION.md (a session started with `glm`, a night story) keeps the GLM-session table; on a GLM peak or
// limit a WRITE or FIX falls back to the GPT rung first and parks when GPT is down too; there is still no Claude
// fallback from a GLM session.
test('R1g GLM-SESSION.md keeps the GLM session table, falls back to the GPT rung on a peak or limit: no Claude fallback', () => {
  const g = MODE('GLM-SESSION.md');
  assert.ok(g.split('\n').length <= 40, `the hook injects head -40 of the file: ${g.split('\n').length} lines`);
  const cmd = (model) => `${FWD} ${model ? '--model haiku ' : ''}--effort`;
  const row = (re) => rowOf(g, re);
  row(new RegExp(`^  locate / map / search -> glm_model \\(glm-5\\.4\\[1m\\], NOT flash\\), effort high: ${esc(cmd())} high "<task>"$`));
  row(new RegExp(`^  tests/lint/build, a file > 300 lines \\(summary only\\) -> glm_fast_model \\(glm-5\\.3-flash\\), effort high: ${esc(cmd('haiku'))} high "<task>"$`));
  row(new RegExp(`^  WRITE a simple \\(Tier 2/3\\) slice -> glm_fast_model \\(glm-5\\.3-flash\\), effort low: ${esc(cmd('haiku'))} low "<task>"$`));
  row(new RegExp(`^  FIX the findings of a simple \\(Tier 2/3\\) slice -> glm_fast_model \\(glm-5\\.3-flash\\), effort high: ${esc(cmd('haiku'))} high "<task>"$`));
  row(new RegExp(`^  a Tier 1 or risk-bearing slice .*debugging -> glm_model \\(glm-5\\.4\\[1m\\]\\), effort max: ${esc(cmd())} max "<task>"$`));
  assert.match(g, /top-level session = glm_orchestrator_model \(glm-5\.4\[1m\], effort high/);
  assert.match(g, /review -> Kimi on the external reviewer path[^:\n]*: effort high for a Tier 2\/3 review, max for Tier 1/);
  assert.match(g, /Kimi launch failed -> the GLM-5\.4 reviewer fallback of that path \(glm_model, effort max\)/);
  assert.match(g, /review runs IN THIS SESSION on the Kimi external path/);
  assert.match(g, /when \$SAVER_QUEUE_FILE is set, a night runner owns the review: keep queueing/);
  assert.match(g, /writer != reviewer rule is lifted only for the GLM-5\.4 \(effort max\) fallback/);
  const ladder = g.slice(g.indexOf('ESCALATION LADDER:')).split('\n')[0];
  assert.match(ladder, /ESCALATION LADDER: glm r1 -> glm r2 -> for a WRITE or FIX the GPT fallback -> park\. There is no Claude rung at L3\./);
  const park = g.slice(g.indexOf('FALLBACK CONDITIONS:')).split('\n')[0];
  assert.match(park, /`glm` exits 75 \(Z\.ai peak window\) or 76 \(GLM 5-hour limit\) -> for a WRITE or FIX the GPT fallback first/);
  assert.match(park, /GPT down too -> park the task and report it/);
  assert.match(park, /No Claude fallback from a GLM session/);
  assert.doesNotMatch(g, /worker --fallback-ok|use the FALLBACK column|STOP development|switch level/);
});

// R1h: GPT-SESSION.md (a session started with `gpt`, served by the loopback router) is the DEFAULT L3 main text and
// the GPT counterpart of GLM-SESSION.md: the builders run through `gpt -p` on sol or astra, GLM joins as the second
// writer family (the fallback rungs), and there is still no Claude fallback and no GLM-session text in it.
test('R1h GPT-SESSION.md is the default L3 main, builds through `gpt -p` on sol and astra with the GLM family as fallback: no Claude fallback, no RUNS ON GLM', () => {
  const p = MODE('GPT-SESSION.md');
  assert.ok(p.split('\n').length <= 40, `the hook injects head -40 of the file: ${p.split('\n').length} lines`);
  assert.match(p, /^SAVER LEVEL L3 \(tight\)\. THIS SESSION RUNS ON GPT \(the local router, Sol or Astra\), and this is the DEFAULT L3 main: a tight session starts here unless it was started with `worker --claude` \(then SAVER-L3\.md applies\)\./m);
  assert.match(p, /Dispatch first line: model: gpt -- saver L3\./);
  // exactly two builder command lines, each carrying its own GPT_MODEL and GPT_EFFORT
  const launch = 'gpt -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}"';
  const row = (re) => rowOf(p, re);
  row(new RegExp(`^  WRITE or FIX a simple \\(Tier 2/3\\) slice -> GPT_MODEL=astra GPT_EFFORT=low ${esc(launch)} "<task>" -> GLM flash high: FLASH -> Kimi -> park\\.$`));
  row(new RegExp(`^  a Tier 1 or risk-bearing slice, critical build/fix, debugging without a repro -> GPT_MODEL=astra GPT_EFFORT=high ${esc(launch)} "<task>" -> glm_model high: G54 -> Kimi -> park\\.$`));
  assert.deepStrictEqual([...p.matchAll(/(GPT_MODEL=(?:sol|astra) GPT_EFFORT=\w+ gpt -p [^\n]*"<task>")/g)].map((m) => m[1]),
    [`GPT_MODEL=astra GPT_EFFORT=low ${launch} "<task>"`, `GPT_MODEL=astra GPT_EFFORT=high ${launch} "<task>"`]);
  assert.match(p, /GLM COMMANDS \(the second writer family\): FLASH = /);
  row(/^  documents > 100 lines -> GPT_MODEL=sol GPT_EFFORT=medium gpt -p \.\.\. -> glm_model high: G54\.$/);
  row(/^  debugging with a repro -> glm_model high off-peak: G54 -> GPT astra high\.$/);
  row(/^  plan critic \(when astra wrote the plan\) -> glm_model high: G54 -> Kimi -> park\.$/);
  assert.match(p, /Builders = `gpt -p` with GPT_MODEL=astra, GPT_EFFORT=high for a critical or Tier 1 build\/fix, GPT_MODEL=astra, GPT_EFFORT=low for the rest\./);
  assert.match(p, /BUILDERS RUN ALONE: a `gpt -p` builder starts no helper agents \(the saver guard refuses its Agent\/Task calls\)/);
  assert.match(p, /review -> Kimi on the external reviewer path \(dispatch\.md `## External reviewer`\): effort high for a Tier 2\/3 review, max for Tier 1; never the writer -> the GLM-5\.4 reviewer fallback of that path \(glm_model, effort xhigh\); GLM at its peak too -> the round parks as BUILT until GLM is back\./);
  assert.match(p, /review runs IN THIS SESSION on the Kimi external path/);
  assert.match(p, /when \$SAVER_QUEUE_FILE is set, a night runner owns the review: keep queueing/);
  assert.match(p, /ESCALATION LADDER: gpt r1 -> gpt r2 \(Astra for a critical fix\) -> the table's GLM rung -> park\. There is no Claude rung here\./);
  assert.match(p, /GLM PEAK \(Mon-Fri 07-11\) or GLM limit hits the GLM rungs only: queue the task until 11:00 or park it; the GPT rungs are unaffected\./);
  const fall = p.slice(p.indexOf('FALLBACK CONDITIONS:')).split('\n')[0];
  assert.match(fall, /`gpt` is unreachable or at its limit -> the table's GLM rung \(FLASH for a simple slice, G54 for a risky one\); Kimi at its limit -> the GLM-5\.4 reviewer of the external path; GPT and GLM both down -> park the task and report it \(a night run lists it in the morning report\); go on when the episode ends\. No Claude fallback from a GPT session: there is no Claude to fall back to\./);
  assert.doesNotMatch(p, /RUNS ON GLM|worker --fallback-ok|use the FALLBACK column|glm_orchestrator_model|GLM is not part of this ladder/);
});

// R2 (1.65.0): the Claude fallback exists only at L2 and is card-gated there: a `glm` exit 75 or 76 first runs the
// GLM PEAK row (GPT, reading Haiku), and only a Claude writer/reviewer/Opus step parks the task behind ONE owner card
// per episode. L3 and L1 have no Claude fallback: L3 parks (reviews queue until GLM is back), L1 parks behind ONE
// info card per episode. No text sends a task to Claude on its own.
test('R2 fallback texts: only L2 falls back to Claude, only after the owner card; L3 and L1 have no Claude fallback', () => {
  // L2 (3+1 routing): a GLM peak or limit goes to GPT and reading Haiku without a card; a Claude writer, reviewer or Opus step needs the card
  const l2 = MODE('SAVER-RULES.md');
  assert.match(l2, /FALLBACK \(never on your own\): `glm` exits 75 \(Z\.ai peak window\) or 76 \(GLM 5-hour limit\) -> the GLM PEAK row: GPT and reading Haiku run with no card until the\n  episode ends\. A Claude writer or reviewer step \(Haiku or Sonnet writer, Sonnet reviewer, Opus\) parks the task and posts ONE owner card per\nepisode \(non-blocking; default = no fallback, the task parks\)/);
  assert.match(l2, /"run the fallback column of the table until <episode end>\?"\. The owner approves\n-> run `worker --fallback-ok` -> the table's Claude fallbacks run until the episode ends\. No new card per task\./);
  assert.match(l2, /Any other GLM failure: fresh GLM r2, then park\. No Claude fallback\./);
  assert.match(l2, /Kimi reviewer: a recognised limit \(5-hour or monthly\) -> GLM-5\.4 at effort xhigh on the external path; GLM at peak or limit too -> the card\n  -> the Claude reviewer fallback of the table\. An unrecognised Kimi failure: one Kimi retry -> GLM-5\.4 xhigh -> park \(its error text is logged\n  to ~\/\.claude\/bajzi\/logs\/kimi-errors\.log\)\./);
  assert.match(l2, /AUTOPILOT \/ NIGHT: a night run may use the GPT and reading-Haiku rungs \(peak, limit\); a step that needs a Claude writer, reviewer or Opus parks the task and the morning report lists it\./);
  assert.match(l2, /Autopilot needs no card: on 75\/76 it runs the Claude fallback column of the table on its own until the episode ends \(log the switch in the\n  autopilot decision log\)\./);
  assert.match(l2, /CHECKER != WRITER, by family \(GLM, GPT, Claude, Kimi\): the reviewer is never the writer and not of the writer's family; the same family only as the\nlast fallback\./);
  assert.match(l2, /The fixer is never the reviewer\./);
  assert.match(l2, /L2 TABLE, task -> first rung, effort -> fallbacks in order \(a Claude writer, reviewer or Opus step runs only after the owner's card approval, FALLBACK below\):/);
  assert.match(l2, /The main session never runs search\/map, tests\/lint\/build or reads a file > 300 lines itself: always a dispatch, the GLM Flash one \(at a GLM peak or limit the GLM PEAK row\)\./);
  assert.match(l2, /GUARD: at L1 and L3 the saver guard refuses every Claude writer agent \(bajzi:implementer, bajzi:implementer-risk, bajzi:fixer, general-purpose\); at L3 every other Claude helper agent too \(only bajzi:plan-critic on Fable and web-fetch on Haiku pass\), at L1 also bajzi:reviewer with model opus and Explore\/Plan with model haiku pass\. At L2 it passes those three only as the FALLBACK above, with model haiku or sonnet stated on the dispatch/);
  assert.match(l2, /At L2 read-only Haiku helpers \(Explore\/Plan with model haiku\) and web-fetch on Haiku pass without a card; every other Claude helper is refused except those card-gated fallback writers\./);
  assert.match(l2, /At L2\/L3 it also blocks your own code writes/);
  assert.match(l2, /Opus never writes code and never reviews\./);
  // the old automatic ladders and the GLM-session text are gone
  assert.doesNotMatch(l2, /fails twice|use the FALLBACK column|glm r2 -> Claude|STOP development|ORCH r3|No sonnet rung|no Claude fallback at L2|glm_orchestrator_model|effort max|do that task on the Claude model the day-run table names/);
  // L3: no Claude fallback and no card: the manual Claude main runs the L3 Claude-main table, reviews park on the external path
  const l3 = MODE('SAVER-L3.md');
  assert.match(l3, /A Claude main at L3 runs the L3 Claude-main table \(SAVER-L3-CLAUDE\.md\) unchanged: the same rungs, the same fallbacks, the same park rule\./);
  assert.match(l3, /Reviews: the Kimi external reviewer \(dispatch\.md `## External reviewer`\), effort high, Tier 1 max; the fallbacks are the L3 Claude-main table's review row \(GPT-written code: G54 xhigh; GLM-written code: astra high\)\. No Claude reviewer at L3\./);
  assert.match(l3, /NIGHT RUN: a night run stays GLM-only \(`worker -p`\): every fallback condition \(peak, limit\) parks the task and the morning report lists it\./);
  assert.match(l3, /never ask the execution method/);
  assert.doesNotMatch(l3, /worker --fallback-ok|Claude fallback|ONE owner card|the owner's card|fails twice|glm r2 -> Claude|STOP development|ORCH r3|glm_orchestrator_model|effort max/);
  // L3 Claude main: no Claude rung; both families down = park.
  const l1 = MODE('SAVER-L3-CLAUDE.md');
  const both = l1.slice(l1.indexOf('BOTH FAMILIES DOWN')).split('\n')[0];
  assert.match(both, /BOTH FAMILIES DOWN \(a GLM and a GPT rung both fail\): PARK the task\. No Claude rung, no `--fallback-ok` at L3 Claude-main\. ONE info card per episode \(non-blocking, default = park\): "N tasks parked until <end>; `worker --level 2` lets the L2 Claude fallbacks run"\. No new card per task\./);
  assert.match(l1, /GLM PEAK \(Mon-Fri 07-11\) or GLM limit: the flash reading rows -> GPT sol low; the flash writing row -> GPT astra low; the G54 rows -> GPT astra low \(Tier 1: GPT astra high\)\. No card\./);
  assert.match(l1, /Any other GLM failure: fresh GLM r2, then park\. Any other GPT failure: one GPT retry, then park\. A night run parks the task; the morning report lists it\./);
  // the difficulty split (1.65.3): the three L1 rows R4 pins for the L2 table, here without the Claude rungs
  const row = (re) => rowOf(l1, re);
  row(/^  mechanical code change, Tier 2\/3 \(docs, rename, config, a located one-file fix, small wiring, test-only edits\), implement OR fix -> flash, effort high: FLASH -> GPT astra low -> Kimi -> park; FLASH failing 2 test rounds steps up to GPT astra low$/);
  row(/^  real programming, Tier 2\/3 \(new behaviour, multi-file logic, a non-trivial fix\), implement OR fix -> GPT astra low -> GPT astra medium \(only after a failed attempt on the same task\) -> G54 high \(off-peak\) -> Kimi -> park$/);
  row(/^  debugging with a repro -> GPT astra low -> GPT astra medium \(only after a failed attempt\) -> G54 high \(off-peak\) -> GPT astra high -> park$/);
  assert.match(l1, /GUARD: every Claude helper agent is refused \(Explore, Plan, bajzi:implementer, bajzi:implementer-risk, bajzi:fixer, bajzi:reviewer, general-purpose, any model\); the only passes are bajzi:plan-critic on Fable and web-fetch on Haiku \(reading pages\)\./);
  assert.match(l1, /never ask the execution method/);
  assert.doesNotMatch(l1, /day-run table names|worker --fallback-ok|flash classes -> haiku|bajzi:implementer \/ bajzi:fixer with model/);
});

// The saver guard refuses every writer agent at L1 (saver-guard.test.js), in the peak window too: no rules text may send an L1
// task to a Claude writer when GLM is down, nor tell L1 to run the fallback marker.
test('R2b no rules text sends an L1 task to a Claude writer or names the fallback marker for L1', () => {
  const stale = /allows writes in the peak window|ORIGINAL Agent call|on the Claude model the day-run table names|At L0\/L1 the task runs on Claude/;
  for (const f of ['skills/lib/dispatch.md', 'skills/mode/SKILL.md', 'skills/mode/DAY-RUN-RULES.md', 'skills/mode/SAVER-RULES.md', 'skills/mode/SAVER-L3.md', 'skills/mode/GLM-SESSION.md', 'skills/mode/GPT-SESSION.md', 'bin/README.md']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', '..', '..', f), 'utf8'), stale, f);
  }
  assert.doesNotMatch(MODE('SAVER-L1.md'), /worker --fallback-ok|bajzi:implementer \/ bajzi:fixer with model/);
});

// routing-full r1 F1: dispatch.md step 3 follows SAVER-L3.md (= the L3 Claude-main table) and the saver guard. At L3 on a Claude main a
// GLM peak or limit runs the GPT rungs with no card, and GLM and GPT both down parks the task behind ONE info card. The
// fallback card and the `worker --fallback-ok` flow are L2 only: no sentence of step 3 that names L3 names them.
test('F1 dispatch.md step 3: no fallback card and no --fallback-ok flow for L3; the card-approved fallback is at L2 only', () => {
  const BAJZI = path.join(__dirname, '..', '..', '..');
  const dispatch = fs.readFileSync(path.join(BAJZI, 'skills/lib/dispatch.md'), 'utf8');
  const step3 = dispatch.split('3. **Log**')[1].split('4. **Save the final message**')[0];
  assert.match(step3, /at saver level L2 and L3 run the GLM PEAK row of the level table, no card \(L3 on a Claude main: the GPT rungs of the L3 Claude-main table/);
  assert.match(step3, /At L3 on a Claude main, a task parks only when GLM and GPT are both down: ONE info card per episode/);
  // every sentence of step 3 that names L3 stays clear of the card and of the marker
  const l3 = step3.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).filter((s) => /\bL3\b/.test(s));
  assert.ok(l3.length >= 3, `sentences naming L3: ${l3.length}`);
  for (const s of l3) assert.doesNotMatch(s, /post ONE owner card|run the fallback column of the table until|After the owner approves, run `worker --fallback-ok`|Claude fallback column of the L2 table takes/, s);
  // the "L0 only" sentence: the card-approved fallback is L2's
  assert.match(step3, /are L0 only \(`worker --level 0`\), bar the card-approved Claude fallback at L2\./);
  assert.doesNotMatch(step3, /fallback at L2 and L3|at L3 the task parks|At L3 there is no Claude fallback/);
  // the same sentence in the texts that restate the step (review/SKILL.md, the implement template) and in the shim's own answer
  for (const f of ['skills/review/SKILL.md', 'skills/mode/templates/dispatch-implement.md']) {
    const t = fs.readFileSync(path.join(BAJZI, f), 'utf8');
    assert.doesNotMatch(t, /at L2 and L3 (?:it is only|, after the owner)/, f);
  }
  assert.match(fs.readFileSync(path.join(BAJZI, 'skills/review/SKILL.md'), 'utf8'), /at L2 it is only the card-approved fallback column, elsewhere only the `worker --level 0` override/);
  assert.match(fs.readFileSync(path.join(BAJZI, 'skills/mode/templates/dispatch-implement.md'), 'utf8'), /bar one case: at L2, after the owner's fallback card \(`worker --fallback-ok`\), they are the fallback with model haiku or sonnet; L0 only/);
  const router = fs.readFileSync(path.join(BAJZI, 'bin', 'cc-router.js'), 'utf8');
  assert.match(router, /fallback approved: the Claude fallback writers pass at L2 until /);
  assert.doesNotMatch(router, /pass at L2\/L3|at saver level L2\/L3/);
});

// D1 (1.65.3): the difficulty split reaches the dispatch. dispatch.md step 3 and the implement template send a mechanical Tier 2/3 slice
// to `glm -p` on the flash model and a real-programming one to `gpt -p` on astra low, the same brief file on stdin; the L2 Claude
// fallback of a real-programming slice is the Sonnet writer at effort medium. No text routes every simple slice to the flash model.
test('D1 dispatch.md step 3 and the implement template follow the difficulty split: mechanical -> glm flash, real programming -> gpt astra low', () => {
  const BAJZI = path.join(__dirname, '..', '..', '..');
  const dispatch = fs.readFileSync(path.join(BAJZI, 'skills/lib/dispatch.md'), 'utf8');
  const step3 = dispatch.split('3. **Log**')[1].split('4. **Save the final message**')[0];
  assert.match(step3, /plus `--model haiku` for a mechanical Tier 2\/3 slice; L3: the L3 Claude-main table's rung, `SAVER-L3-CLAUDE\.md`/);
  assert.match(step3, /Rung: a mechanical \(Tier 2\/3\) slice \(docs, rename, config, a located one-file fix, small wiring, test-only edits\), implement or fix, runs with `--model haiku`/);
  assert.match(step3, /A real-programming \(Tier 2\/3\) slice \(new behaviour, multi-file logic, a non-trivial fix\), implement or fix, starts on GPT, not on `glm`/);
  assert.match(step3, /GPT_MODEL=astra GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings "\$\{CLAUDE_PLUGIN_ROOT\}\/lib\/worker-deny\.settings\.json" < runtime\/briefs\/<slice>-<class>\.glm\.txt`\n   \(the same brief file on stdin, its first line the GPT brief line\), then `FC log <class> gpt:<agent> runtime\/briefs\/<slice>-<class>\.glm\.txt allow`\./);
  assert.match(step3, /to ONE file `runtime\/briefs\/<slice>-<class>\.glm\.txt` \(a real-programming Tier 2\/3 slice, the Rung below: that file starts with the line `Do the work yourself, never start helper agents\.`\)/);
  assert.match(step3, /treat it as real programming\./);
  assert.match(step3, /`sonnet` at effort `medium` for real programming, Tier 2\/3/);
  assert.doesNotMatch(step3, /simple slice|simple \(Tier 2\/3\) slice/);
  const template = fs.readFileSync(path.join(BAJZI, 'skills/mode/templates/dispatch-implement.md'), 'utf8');
  assert.match(template, /^model: glm-flash - implementing a Tier 2\/3 slice with TDD, via glm -p \(mechanical: docs, rename, config, a located one-file fix, small wiring, test-only edits\)\. Where the L3 Claude-main or the L2 table applies \(L2 and L3 on a Claude main\), a real-programming \(Tier 2\/3\) slice .* goes to GPT astra low first: `GPT_MODEL=astra GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings "<deny file>" "<task>"`/m);
  assert.doesNotMatch(template, /simple \(Tier 2\/3\) slice/);
});

// R3: dispatch.md `## External reviewer`. Rules 0 and 1 are the L3 and L1 routes: the Kimi external path for every
// L3 uses Kimi, L1 uses Opus regardless of switch.
// the old "GLM wrote the code" refusal is the checker != writer rule; a Kimi limit goes to GLM-5.4 at effort xhigh at
// L2 (the self-check of a Tier 1 slice is L2's), and at L3 to the L3 Claude-main table's review row (GLM-5.4 xhigh for
// GPT-written code, GPT astra high for GLM-written code: never the writer's family); to the Claude reviewer only at L2,
// after the card. Rule 6 documents the GPT reviewer for after Kimi.
test('R3 dispatch.md: L1 Opus, L3 external, checker != writer, L2 card-gated fallback', () => {
  const dispatch = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'skills/lib/dispatch.md'), 'utf8');
  const section = dispatch.split(/^## External reviewer$/m)[1].split(/^## /m)[0];
  const rule0 = (section.match(/^0\. (.*)$/m) || [])[1];
  assert.ok(rule0, 'the L3 rule comes first, as rule 0');
  assert.match(rule0, /is L3 -> the check runs in this session on the external path \(rule 5's command\), for every tier and even when the switch is not `kimi`: provider `kimi`, effort `high` \(Tier 1: `max`\)\./);
  assert.match(rule0, /The fallbacks are the review row of the L3 Claude-main table \(`SAVER-L3-CLAUDE\.md`\): GPT-written code -> GLM-5\.4 at effort `xhigh`; GLM-written code -> GPT `astra` at effort `high`; then the round parks \(in a GLM peak it stays parked as BUILT until GLM is back\)\. No Claude reviewer at L3\./);
  assert.match(rule0, /A GLM session \(a non-Anthropic provider, `GLM-SESSION\.md`; no Claude model is reachable\) -> the external Kimi path with `--effort high` \(`--effort max` for a Tier 1 review, or a slice whose tier is unknown\), for every tier; never the normal Agent reviewer there\./);
  assert.match(section, /\*\*Checker != writer\*\*: the model that wrote the code never checks it\. Code the flash model wrote \(a Tier 2\/3 slice; an unknown tier counts as normal\) -> GLM-5\.4 may check it; code GLM-5\.4 wrote \(a Tier 1 slice, debugging, documents > 100 lines\) -> Kimi checks it\. One exception, at L2: a Kimi limit on a Tier 1 check - the GLM-5\.4 xhigh step is then a self-check, which is enough for DONE, and the closing\/release report says so in one line\./);
  const rules = [...section.matchAll(/^([1-9])\. (.*)$/gm)].map((m) => m[2]);
  assert.strictEqual(rules.length, 6, 'rules 1-6 follow rule 0');
  assert.match(rules[0], /is L1 -> bajzi:reviewer Agent with model opus, effort medium \(Tier 2\/3\) or high \(Tier 1\/unknown\), both rounds; no fallback; never the external path/);
  assert.match(rules[5], /Switch `gpt` \(`worker --reviewer gpt`, for after the Kimi period\) -> the same external path as rule 5 with provider `gpt` \(the same deny file and `CC_REVIEWER=1`\); effort as rule 5 names it\./);
  assert.match(rules[5], /GPT never reviews GPT-written code -- for code a GPT model wrote, the GLM-5\.4 or Kimi reviewer of the level table takes the round instead\./);
  const switchGlm = rules.find((r) => /Switch `glm` while the session level is L2 or L3/.test(r));
  assert.match(switchGlm, /\*\*checker != writer\*\* decides: the GLM reviewer \(GLM-5\.4\) takes only code the flash model wrote, at the level's review effort \(rule 5\); for code GLM-5\.4 wrote print one line saying the GLM reviewer was refused because GLM wrote the code, and at L3 rule 0 decides, the normal Agent reviewer at L2\./);
  const fallback = section.split('**Fallback** (a check is never skipped, and no check falls to Claude on its own):')[1].split('The deny file refuses')[0];
  // routing-full r1 F2: GLM-5.4 xhigh is the L2 step (and the L1/L3 step for GPT-written code); at L3 GLM-written
  // code goes to GPT astra high, never to the writer's own family
  const kimiLimit = fallback.split('\n').find((l) => l.startsWith('- **Kimi at a recognised limit**'));
  assert.match(kimiLimit, /-> at L2 run the same brief file on GLM-5\.4 \(`glm_model`\) at effort `xhigh`: `CC_REVIEWER=1 timeout 1200 glm -p --permission-mode bypassPermissions --settings "\$\{CLAUDE_PLUGIN_ROOT\}\/lib\/reviewer-deny\.settings\.json" --strict-mcp-config --effort xhigh < <the same brief>`, and print one line `external reviewer kimi at its limit \(<reason>\), GLM-5\.4 reviewed this round`\. A GLM session does the same at effort `max`\./);
  assert.doesNotMatch(kimiLimit, /at L2 and L3/);
  assert.match(kimiLimit, /At L3 \(rule 0\), the review row of the L3 Claude-main table decides \(`SAVER-L3-CLAUDE\.md`\): GPT-written code -> that GLM-5\.4 `xhigh` run; GLM-written code -> GPT `astra` at effort `high` \(the L3 Claude-main table's `GPT` command form, on the external path of rule 5: the reviewer deny file, `CC_REVIEWER=1`, the same brief on stdin\), then the round parks\.$/);
  assert.match(fallback, /- \*\*GLM at peak or limit too\*\* \(`glm` exits 75 or 76\) -> at L2 the fallback card of the level table: ONE non-blocking owner card per episode \(default = no fallback: the check parks\)\. After the owner approves and `worker --fallback-ok` was run, the Claude reviewer fallback runs until the episode ends: the bajzi:reviewer Agent with model `sonnet`, effort `high` \(never Opus\), and print one line `external reviewer <provider> failed \(<reason>\), Sonnet reviewed this round`\. Under autopilot run it without a card and log the switch in the autopilot decision log; a night run parks the check and the morning report lists it\. At L3 there is no Claude reviewer and no card: the round parks \(L3: as BUILT, the review queues until GLM is back\)\./);
  assert.match(fallback, /- \*\*An unrecognised Kimi failure\*\* .*-> one Kimi retry, then the Kimi-limit fallback above \(GLM-5\.4 at effort `xhigh`; at L3 the review row of the L3 Claude-main table; a GLM session: `max`\), then park\./);
  assert.match(fallback, /kimi-errors\.log/);
  assert.match(fallback, /- \*\*Any other GLM failure\*\* -> one fresh `glm` retry, then park\. No Claude fallback\./);
  assert.match(fallback, /- \*\*At L0\*\* -> the same round through the bajzi:reviewer Agent with model `sonnet`, effort `high` \(never Opus\), and the same `Sonnet reviewed this round` line\./);
  assert.doesNotMatch(section, /effort max < |lifted[^.\n]*L3|whatever the switch|effort `max`\) instead of Sonnet/);
  // the external launch passes the review effort (L2: high for every tier); whether Kimi honours it is said to be unverified
  assert.match(section, /`<effort>` = `high` at saver level L2 \(every tier, `SAVER-RULES\.md`\), `high` or `max` at L3 as rule 0 names it, and the `FC effort` output at L0; whether Kimi honours `--effort` is unverified/);
});

// R4 (1.63.0): the L2 text is a table: task -> GLM rung, effort -> Claude fallback after the owner's card approval. GLM first,
// every GLM line at effort high; the Claude fallback column is Haiku for the flash classes, Sonnet for the GLM classes.
test('R4 SAVER-RULES.md carries the L2 3+1 table: task -> first rung (GLM or GPT), effort -> fallbacks in order', () => {
  const l2 = MODE('SAVER-RULES.md');
  const lines = l2.split('\n');
  assert.ok(lines.length <= 40, `the hook injects head -40 of the file: ${lines.length} lines`);
  const row = (re) => rowOf(l2, re);
  // the three launch commands are defined once; GPT names sol and astra only
  row(new RegExp(`^COMMANDS: FLASH = ${FWD_RE} --model haiku --effort high "<task>" \\(glm_fast_model\\); G54 = ${FWD_RE} --effort high "<task>" \\(glm_model\\);$`));
  row(/^  GPT <m> <e> = GPT_MODEL=<m> GPT_EFFORT=<e> gpt -p --permission-mode bypassPermissions --settings "\{\{WORKER_SETTINGS\}\}" "<task>", m = sol\|astra\. .*a GPT brief says "do the work yourself, never start helper agents"\.$/);
  row(/^  main session -> Claude Opus, effort medium \(never writes code, never checks\)\.$/);
  row(/^  locate \/ map \/ search -> flash, effort high: FLASH -> Claude Haiku, effort low \(read-only Explore\/Agent, model haiku; no card\) -> GPT sol low$/);
  row(/^  tests\/lint\/build runs, a file > 300 lines \(summary only\) -> flash, effort high: FLASH -> Claude Haiku, effort low \(read-only, no card\) -> GPT sol low$/);
  row(/^  mechanical code change, Tier 2\/3 \(docs, rename, config, a located one-file fix, small wiring, test-only edits\), implement OR fix -> flash, effort high: FLASH -> GPT astra low -> bajzi:implementer \/ bajzi:fixer with model haiku, effort high$/);
  row(/^  real programming, Tier 2\/3 \(new behaviour, multi-file logic, a non-trivial fix\), implement OR fix -> GPT astra low -> GPT astra medium \(only after a failed attempt on the same task\) -> glm_model, effort high: G54 \(off-peak\) -> Kimi -> bajzi:implementer \/ bajzi:fixer with model sonnet, effort medium$/);
  row(/^  documents > 100 lines -> GPT sol medium -> glm_model, effort high: G54 -> Claude Sonnet, effort medium$/);
  row(/^  write a Tier 1 or risk-bearing slice -> GPT astra low \(Tier 1: GPT astra high\) -> glm_model, effort high: G54 -> bajzi:implementer-risk with model sonnet, effort high$/);
  row(/^  fix a Tier 1 or risk-bearing slice -> glm_model, effort high: G54 \(not when GLM reviewed it\) -> the writer's GPT model, effort high -> bajzi:fixer with model sonnet, effort high$/);
  row(/^  build \(the repo's build or its full gate\) -> GPT astra low \(critical: GPT astra high\) -> kimi -> glm_model, effort high: G54$/);
  row(/^  debugging with a repro -> GPT astra low -> GPT astra medium \(only after a failed attempt\) -> glm_model, effort high: G54 \(off-peak\) -> GPT astra high$/);
  row(/^  debugging without a repro -> GPT astra high -> glm_model, effort high: G54 -> round 3, after two families failed: an Opus sub-agent, effort high \(diagnosis only, never code\)$/);
  row(/^  review \/ check, every tier -> Kimi external reviewer \(dispatch\.md `## External reviewer`\), effort high for every tier, whatever `FC effort` prints \(checker != writer applies\) -> \(Kimi limit\) GLM-5\.4 at effort xhigh -> \(GLM down too: card\) bajzi:reviewer with model sonnet, effort high\. Whether Kimi honours `--effort` is unverified\.$/);
  row(/^  GLM PEAK \(Mon-Fri 07-11\) or GLM limit: the flash rows -> Claude Haiku \(reading\) or GPT astra low \(writing\); the glm_model rows -> GPT astra low \(Tier 1: GPT astra high\)\. A flash task after 2 failed test rounds steps up: GPT astra low \(GPT busy or at its limit: glm_model, off-peak\)\./);
  // exactly two glm launch commands, both at effort high; no other GPT model than sol and astra
  assert.strictEqual([...l2.matchAll(/glm -p --permission-mode/g)].length, 2);
  assert.doesNotMatch(l2, /--effort (?:low|medium|max|xhigh) "<task>"|\bluna\b/i);
  // the guard and the table name the same three writers and the same two models
  const guard = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'hooks/node/saver-guard.js'), 'utf8');
  assert.match(guard, /const FALLBACK_WRITERS = \/\(\?:\^\|:\)\(\?:implementer\|implementer-risk\|fixer\)\$\/i;/);
});

// astra-low-split r1 F1: the exit-75 message of cc-router.js names, per task class, the model and effort the GLM PEAK rows of
// both level tables name (the tables are the authority). R2 and R4 pin each table, cc-router.test.js pins the message, each on
// its own, so the two sides could disagree: this reads all three and compares them.
test('the exit-75 message routes Tier 1, writing and reading as the GLM PEAK rows of both level tables do', () => {
  const router = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'bin/cc-router.js'), 'utf8');
  const msg = router.slice(router.indexOf('Run the task on the gpt launcher instead'), router.indexOf('If gpt is unreachable or at its limit: use kimi'));
  assert.ok(msg.length > 0, 'the exit-75 message is not found in cc-router.js');
  const val = (text, re) => { const m = text.match(re); assert.ok(m, `no match for ${re}`); return m[1]; };
  const peak = (f) => rowOf(MODE(f), /^\s*GLM PEAK/);
  const l3 = peak('SAVER-L3-CLAUDE.md'), l2 = peak('SAVER-RULES.md');
  // Tier 1 and the writing rows -> GPT astra at the effort the message names; high for Tier 1 / critical work alone
  const tier1 = val(msg, /GPT_MODEL=astra GPT_EFFORT=(\w+) for Tier 1 or critical work only/);
  const writing = val(msg, /GPT_MODEL=astra GPT_EFFORT=(\w+) for writing, fixing and debugging/);
  assert.strictEqual([...msg.matchAll(/GPT_EFFORT=high/g)].length, 1, msg);
  for (const [p, writingRows] of [[l3, [/G54 rows -> GPT astra (\w+)/, /flash writing row -> GPT astra (\w+)/]], [l2, [/glm_model rows -> GPT astra (\w+)/, /GPT astra (\w+) \(writing\)/]]]) {
    assert.strictEqual(val(p, /\(Tier 1: GPT astra (\w+)\)/), tier1, 'Tier 1 effort');
    for (const re of writingRows) assert.strictEqual(val(p, re), writing, `writing effort: ${re}`);
  }
  // reading (search, test runs): L3 on a Claude main uses GPT sol low, L2 Claude Haiku; L1 has no GLM
  const read = l3.match(/flash reading rows -> GPT (sol|astra) (\w+)/);
  assert.ok(read && msg.includes(`L3 on a Claude main: GPT_MODEL=${read[1]} GPT_EFFORT=${read[2]}; L2: Claude ${val(l2, /flash rows -> Claude (Haiku|Sonnet) \(reading\)/)}; L1 has no GLM`), msg);
});

// R5: L1 effort depends on tier; L2 stays high regardless of what
// `FC effort` prints (it prints medium for a Tier 2/3 slice); L3 follows SAVER-L3.md, L0 keeps `FC effort`. dispatch.md rule 1
// and review/SKILL.md step 2 say the same; SAVER-L1.md pins its review row.
test('R5 review effort: L1 by tier, L2 high regardless of FC effort', () => {
  const norm = (s) => s.replace(/\s+/g, ' ');
  const dispatch = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'skills/lib/dispatch.md'), 'utf8');
  const section = dispatch.split(/^## External reviewer$/m)[1].split(/^## /m)[0];
  const rule1 = (section.match(/^1\. (.*)$/m) || [])[1];
  const l1 = MODE('SAVER-L1.md');
  const step2 = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'skills/review/SKILL.md'), 'utf8').split(/^2\. /m)[1].split(/^3\. /m)[0];
  const step2dispatch = dispatch.split('2. **Dispatch**')[1].split('3. **Log**')[0];
  const same = /at L2 it is always `?high`?[^.]*whatever `FC effort` prints/;
  for (const [name, t] of [['dispatch.md rule 1', rule1], ['review/SKILL.md step 2', step2]]) assert.match(norm(t), same, name);
  // step 2 names all four levels; FC effort decides at L0 only
  assert.match(norm(step2), /at L3 SAVER-L3\.md decides \(dispatch\.md rule 0: Kimi, `high` for a normal check, `max` for Tier 1\); at L0 `effort` = the output of `FC effort "<slice-id>" <round>`/);
  assert.match(norm(step2dispatch), /at L2 a review always runs at `high`, whatever `FC effort` prints/);
  assert.match(norm(step2dispatch), /a Claude fallback\n?\s*writer or reviewer .*runs at the table's\n?\s*effort, and only after the owner approved the fallback card \(`worker --fallback-ok`\)\./);
  assert.match(l1, /review -> bajzi:reviewer Agent with model opus, effort medium for an all-Tier-2\/3 slice, high for Tier 1 or unknown, both rounds; no fallback reviewer/);
  assert.match(MODE('SAVER-RULES.md'), /effort high for every tier, whatever `FC effort` prints/);
});

// R6: the level table in the mode skill. Its L3 glm_model column names no class the L3 text routes to the flash
// model, and its L2 row and the text under it open the Claude fallback column only after the owner's card. The L3 row
// is the 1.65.0 design (SAVER-L3.md, GPT-SESSION.md): the default main is the GPT session, a manual Claude main runs
// the L3 Claude-main table, reviews run on Kimi for every tier, and there is no Claude fallback column (routing-full r1 F3).
test('R6 mode SKILL.md level table: the L2 row names the card-gated fallback column; the L3 row names the GPT default main, Kimi for every tier and no Claude fallback column; its L3 glm_model column names no flash class', () => {
  const skill = MODE('SKILL.md');
  const row = (name) => { const r = skill.split('\n').find((l) => l.startsWith(`| **${name}`)); assert.ok(r, name); return r.split('|').map((c) => c.trim()); };
  const glmCol = row('L3 Tight')[3];
  for (const flashClass of ['Tier-2 findings', 'Tier 2/3', 'simple slice', 'tests/lint/build', 'long-file', 'summaries', 'locate']) assert.ok(!glmCol.includes(flashClass), `L3 glm_model column names a flash class: ${flashClass}`);
  const l3 = MODE('SAVER-L3.md');
  assert.match(l3, /A Claude main at L3 runs the L3 Claude-main table \(SAVER-L3-CLAUDE\.md\) unchanged: the same rungs, the same fallbacks, the same park rule\./);
  assert.match(l3, /Reviews: the Kimi external reviewer \(dispatch\.md `## External reviewer`\), effort high, Tier 1 max; the fallbacks are the L3 Claude-main table's review row \(GPT-written code: G54 xhigh; GLM-written code: astra high\)\. No Claude reviewer at L3\./);
  assert.match(row('L2 Optimized')[4], /Claude fallback column of the L2 table \(Haiku for flash classes, Sonnet for GLM classes and real programming\) only after the owner's fallback card/);
  assert.match(row('L2 Optimized')[4], /the main agent \(Opus, effort medium; never writes code, never checks\)/);
  // the L3 row: no Claude rung, the GPT default main, the manual Claude main on the L3 Claude-main table, Kimi for every tier
  const l3row = row('L3 Tight')[4];
  assert.match(l3row, /^no Claude rung: the default main is the GPT session \(GPT astra, effort medium; `GPT-SESSION\.md`\)/);
  assert.match(l3row, /a manual Claude main \(`worker --claude`: Sonnet, effort high; never writes code, never checks\) runs the L3 Claude-main table unchanged \(`SAVER-L3\.md`\)/);
  assert.match(l3row, /reviews on the Kimi external path for every tier \(effort high, Tier 1 max; a Kimi limit: GLM-5\.4 xhigh for GPT-written code, GPT astra high for GLM-written\)/);
  assert.match(l3row, /no Claude fallback column, no card$/);
  assert.doesNotMatch(l3row, /fallback card|Claude fallback column of the L3|a normal check on GLM-5\.4|a critical one on Kimi/);
  assert.match(skill, /Claude keeps the main agent at L1 \(Fable\) and L2 \(Opus\), and at L3 only a manual Claude main \(`worker --claude`, Sonnet\): the default L3 main is the GPT session\./);
  assert.match(skill, /One exception, at L2 only: after the owner approves a fallback card \(one per GLM peak or limit episode, `glm` exit 75 or 76\), `worker --fallback-ok`\nopens the L2 table's Claude fallback column until the episode ends \(`bajzi:implementer`,\n`bajzi:implementer-risk` or `bajzi:fixer` with model haiku or sonnet stated on the dispatch; Haiku for the flash classes, Sonnet for the GLM classes and real programming\)\.\nAt L1 .*ONE info card per episode.*At L1 and L3 `worker --fallback-ok` opens nothing\./);
  assert.match(skill, /At L2 the Z\.ai peak \(06:00-10:00 UTC\) moves the GLM rows to GPT and reading Haiku, and a Claude writer, reviewer or Opus step parks the task until the owner's fallback card \(above\); at L3 on a Claude main, the rungs go to their GPT fallbacks instead \(no card\)/);
  assert.match(skill, /At L3 on a Claude main, the rung's effort sits in the L3 Claude-main table's command forms \(`SAVER-L3-CLAUDE\.md`: FLASH `--effort high`, G54 `--effort high`\); a GLM session's dispatch lines carry their own `--effort` per task class \(`GLM-SESSION\.md`\)\./);
  assert.match(skill, /Nothing falls back on its own: any other GLM failure is one fresh GLM retry, then park\./);
  assert.match(skill, /checker != writer: code the flash model wrote is checked by GLM-5\.4, code GLM-5\.4 wrote by Kimi \(at L2 the one exception is a GLM-5\.4 xhigh\nself-check of a Tier 1 slice at a Kimi limit, named in one line of the closing report; at L3 that check goes to GPT astra\)/);
  assert.match(skill, /a peak exit \(75\) or the GLM 5-hour limit \(76\)\nat L2 runs the GPT and reading-Haiku rungs with no card, and parks only a Claude writer, reviewer or Opus step until the owner's fallback card opens the Claude fallback column of the L2 table \(never Opus\); at L3 on a Claude main,\nno card opens anything and the main session never writes code: the rungs go to their GPT fallbacks, and with GLM and GPT both down the task parks with one info card per episode\./);
  assert.doesNotMatch(skill, /moves the task to the Claude model/);
  assert.doesNotMatch(skill, /when `glm` exits 75 or a GLM dispatch\nfails twice|GLM-5\.4 at effort `max`|at L3 a peak exit \(75\)\nstops the work/);
  // the pre-1.65.0 L3 design is gone from the skill text
  assert.doesNotMatch(skill, /at L2 and L3|Sonnet at L3\)|`SAVER-L3\.md`: locate and tests\/lint\/build flash low/);
  // the difficulty split: the L3 rows send a mechanical slice to the flash rung and real programming to GPT astra low; the L2 fallback names the real-programming writer
  assert.match(row('L1 Quality')[4], /Fable main.*Haiku low.*model opus.*GPT writes: sol low.*astra low/);
  assert.match(row('L3 Tight')[2], /implement\/fix of a mechanical slice \(real programming -> GPT astra low\)$/);
  assert.match(skill, /Tier 2\/3 code is split by difficulty: a mechanical change \(docs, rename, config, a located one-file fix, small wiring, test-only edits\), implement or fix, -> the flash rung; real programming \(new behaviour, multi-file logic, a non-trivial fix\) -> GPT astra low first; when it is unclear, real programming\./);
  assert.doesNotMatch(skill, /implement\/fix of a simple/);
});

test('reviewer deny-list and external reviewer path: deny-only file, resolution order and fallback texts', () => {
  const BAJZI = path.join(__dirname, '..', '..', '..');
  const rd = JSON.parse(fs.readFileSync(path.join(BAJZI, 'lib', 'reviewer-deny.settings.json'), 'utf8'));
  assert.deepStrictEqual(rd, { permissions: { deny: ['Edit', 'Write', 'NotebookEdit', 'Bash', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'Read(~/.claude/cc-router.env)', 'Read(~/.claude/zai-keys/**)'] } });
  const dispatch = fs.readFileSync(path.join(BAJZI, 'skills/lib/dispatch.md'), 'utf8');
  assert.match(dispatch, /^## External reviewer$/m);
  assert.match(dispatch, /<provider> -p --permission-mode bypassPermissions --settings "\$\{CLAUDE_PLUGIN_ROOT\}\/lib\/reviewer-deny\.settings\.json" --strict-mcp-config --effort <effort> </);
  assert.match(dispatch, /CC_REVIEWER=1 timeout 1200 <provider> -p/);
  assert.match(dispatch, /In the findings header write reviewer: <provider>\./);
  assert.match(dispatch, /second invalid format, or a launch the permission layer refuses/);
  assert.match(dispatch, /bajzi:reviewer Agent with model `sonnet`, effort `high` \(never Opus\)/);
  assert.match(dispatch, /external reviewer <provider> failed \(<reason>\), Sonnet reviewed this round/);
  assert.doesNotMatch(dispatch, /Opus reviewed this round/);
  assert.match(dispatch, /GLM reviewer was refused because GLM wrote the code/);
  const review = fs.readFileSync(path.join(BAJZI, 'skills/review/SKILL.md'), 'utf8');
  assert.match(review, /External reviewer/);
  assert.match(review, /worker --reviewer/);
  assert.match(review, /on the external path run the round through the Agent reviewer/);
  assert.doesNotMatch(review, /step 3 are the same on both paths/);
  for (const f of ['hooks/day-run-mode.sh', '../docs/workflow-budget.md']) {
    assert.match(fs.readFileSync(path.join(BAJZI, f), 'utf8'), /never the provider that wrote the code/, f);
  }
  assert.match(fs.readFileSync(path.join(BAJZI, 'skills/mode/DAY-RUN-RULES.md'), 'utf8'), /never the writer/);
  // GLM-only coders: no reviewer dispatch takes allow-list entry [0] (Opus, the main-session launch default)
  assert.match(dispatch, /never Opus except at L1 and never entry \[0\] of the reviewer allow-list/);
  assert.match(dispatch, /the normal Agent reviewer \(Sonnet\)/);
  assert.doesNotMatch(dispatch, /the normal Agent reviewer \(Opus\)|which the guard\s+allows/);
  assert.match(fs.readFileSync(path.join(BAJZI, 'agents/reviewer.md'), 'utf8'), /^model: sonnet$/m);
  assert.match(fs.readFileSync(path.join(BAJZI, 'hooks/day-run-mode.sh'), 'utf8'), /never a reviewer\): \$rv/);
  assert.doesNotMatch(fs.readFileSync(path.join(BAJZI, 'hooks/day-run-mode.sh'), 'utf8'), /launch the first|REVIEWER = Opus/);
  const spec = fs.readFileSync(path.join(BAJZI, '..', 'docs/bajzi-package-spec.md'), 'utf8');
  const s612 = spec.slice(spec.indexOf('**Skills (the review/fix loop).**'), spec.indexOf('**Skills (the review/fix loop).**') + 6000);
  assert.match(s612, /external provider/);
  assert.match(s612, /reviewer switch `worker --reviewer`/);
  // L3 checks by writer family; L2 keeps the fallback card.
  assert.match(spec, /may instead run the review on an external provider[\s\S]{0,1200}the fallback chain: at L3 the L3 Claude-main review row \(GPT-written code -> `glm_model` at `xhigh`, GLM-written -> GPT `astra` at `high`, then the round parks\); at L2 a Kimi limit -> `glm_model` at effort `xhigh`, and GLM at peak or limit too -> one owner card per episode, then the bajzi:reviewer Agent on model `sonnet` at effort `high` \(never Opus\)/);
  assert.match(spec, /DESIGN line\*\* \(since 1\.63\.0\)[\s\S]{0,500}- `ORCH_AMY_PROJECT=1` \(an Amy project\): `DESIGN: Amy project -- never design on your own initiative and never/);
  assert.match(spec, /Amy project \(`ORCH_AMY_PROJECT=1`, set by the orchestrator app at pane launch;[\s\S]{0,400}an interactive `worker` at\n\s+L0-L2 starts `claude --model sonnet --effort high`/);
  assert.doesNotMatch(spec, /Opus reviewed this round|fallback to the Opus/);
  assert.match(spec, /\| `\/bajzi:review <slice> <range> \[--round 2\]` \|[^\n]*external provider the reviewer switch names/);
  assert.match(spec, /<session_id>\.reviewer` \|/);
  assert.match(spec, /`--set-kimi-model` \/ `--reviewer <opus\\\|kimi\\\|glm\\\|gpt> --global`/);
  assert.match(spec, /under switch `kimi` an explicit `tier: 1` slice file too; that slice stays on the Agent reviewer only under switch `glm` or `opus`/);
  assert.doesNotMatch(spec, /explicit Tier 1 slice always the Agent reviewer|slice file stays on the Agent reviewer\)/);
  assert.match(dispatch, /has a `tier: 1` line \(explicit Tier 1\) and the switch is not `kimi` -> the normal Agent reviewer \(Sonnet\)\. An unknown or missing tier, or any tier under switch `kimi`, follows the switch/);
  assert.doesNotMatch(dispatch, /whatever the switch/);
});

test('worker deny-list: Bash rules refuse the dangerous spellings, allow ordinary git add/commit; env reads covered through Bash; hand-offs name no denied command', () => {
  const BAJZI = path.join(__dirname, '..', '..', '..');
  const deny = JSON.parse(fs.readFileSync(path.join(BAJZI, 'lib', 'worker-deny.settings.json'), 'utf8')).permissions.deny;
  const globs = deny.map((r) => /^Bash\((.*)\)$/.exec(r)).filter(Boolean)
    .map((m) => new RegExp('^' + m[1].replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'));
  const hit = (c) => globs.some((g) => g.test(c));
  for (const c of ['git add bajzi/.claude-plugin/plugin.json', 'git add bajzi/gate/pre-push.js', 'git commit -m "docs: rebase notes"', 'git -C x commit -m wip', 'grep -rn pseudo .', 'cat .env.example']) {
    assert.ok(!hit(c), `must stay allowed: ${c}`);
  }
  for (const c of ['git push', 'git push origin x', 'git -C x push', '/usr/bin/git push', 'git reset --hard', 'git -C x rebase main', 'git -C x add push.js', 'git -C x commit -m "fix push retry"', 'gh pr merge 3', 'gh release create v1',
    'sudo ls', 'echo a && sudo ls', 'kill -9 12', 'claude plugin install x', 'cat .env', 'cat .env.production', 'cat .env.local', 'cat ./.env', 'cat .env.dev.local', 'cat ~/.ssh/config']) {
    assert.ok(hit(c), `must be denied: ${c}`);
  }
  // every Read/Edit rule of the .env family has a Bash text counterpart (probed by a sample command), .env.example stays readable
  for (const e of ['.env', '.env.local', '.env.x.local', '.env.production', '.env.development', '.env.test', '.env.staging']) assert.ok(hit(`cat ${e}`), `cat ${e}`);
  // the split-session hand-offs name no command the worker deny file refuses
  const dispatch = fs.readFileSync(path.join(BAJZI, 'skills/lib/dispatch.md'), 'utf8');
  const lines = dispatch.split('\n').filter((l) => l.includes('"<git/gh task>"'));
  assert.ok(lines.length >= 1);
  const modeMd = fs.readFileSync(path.join(BAJZI, 'skills/mode/SKILL.md'), 'utf8');
  const seg = /Hand each to GLM:(.*?)\(GLM tokens\)/.exec(modeMd);
  assert.ok(seg, 'mode/SKILL.md hand-off sentence');
  for (const l of [...lines, seg[1]]) assert.doesNotMatch(l.replace(/worker-deny\.settings\.json/g, ''), /\bpush\b|pr merge|\brelease\b/i, l);
  // every git verb the known-limits sentence hands to GLM matches no deny rule
  const lim = /with the project\s+read-only,(.*?)fail\s+when/s.exec(modeMd);
  assert.ok(lim, 'mode/SKILL.md known-limits list');
  const verbs = [...lim[1].matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/<[^>]*>/g, '').trim()).filter((t) => t && !/^(gh|every)/.test(t));
  assert.ok(verbs.length >= 4, verbs.join());
  for (const v of verbs) for (const t of v.split('/')) assert.ok(!hit(`git ${t.replace(/^git /, '')}`) && !hit(`git -C x ${t.replace(/^git /, '')}`), `handed to GLM but denied: ${t}`);
  // every glm -p launch instruction in the mode skill carries the bypass flag and --settings
  for (const l of modeMd.split('\n')) {
    if (/glm -p [-"]/.test(l)) assert.match(l, /glm -p --permission-mode bypassPermissions --settings /, l);
  }
});

const MP = '.claude/plugins/marketplaces/bajzi-plugins/shared/CLAUDE.md';
const writeRules = (m, rel, text) => { const p = path.join(m.home, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };

test('global rules: source missing = skipped silently', () => {
  const m = machine();
  assert.strictEqual(run(m).out, 'setup --check: clean\n');
});

test('global rules: each missing ## heading is drift; present headings (CRLF ok) are clean; no ~/.claude/CLAUDE.md = all missing', () => {
  const m = machine();
  writeRules(m, MP, '# t\n## One\nbody\n## Two\nbody\n### Sub\n');
  let r = run(m);
  assert.match(r.out, /^DRIFT global-rules missing "## One"$/m);
  assert.match(r.out, /^DRIFT global-rules missing "## Two"$/m);
  assert.doesNotMatch(r.out, /Sub/);
  writeRules(m, '.claude/CLAUDE.md', 'x\r\n## One\r\nmine\r\n');
  r = run(m);
  assert.doesNotMatch(r.out, /missing "## One"/);
  assert.match(r.out, /^DRIFT global-rules missing "## Two"$/m);
  writeRules(m, '.claude/CLAUDE.md', '## One\n## Two\n');
  assert.strictEqual(run(m).out, 'setup --check: clean\n');
});

test('global rules: stem match and missing-pointer', () => {
  const m = machine();
  const P = 'See `~/.claude/plugins/marketplaces/bajzi-plugins/docs/methodology-guide.md`.';
  writeRules(m, MP, `## Token budget (all projects)\n## Methodology (all projects)\n${P}\n`);
  writeRules(m, '.claude/CLAUDE.md', '## TOKEN  budget (HARD rules)\n## Methodology\nmine\n');
  let r = run(m);
  assert.doesNotMatch(r.out, /missing "/);
  assert.match(r.out, /^DRIFT global-rules missing-pointer "docs\/methodology-guide\.md"$/m);
  writeRules(m, '.claude/CLAUDE.md', `\uFEFF## Token budget\n## Methodology (x)\n${P}\n`);
  assert.strictEqual(run(m).out, 'setup --check: clean\n');
});

test('global rules: each retired phrase is drift and absent from shared/CLAUDE.md', () => {
  const m = machine();
  const retired = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8')).global_rules_retired;
  assert.ok(retired.length);
  const shared = fs.readFileSync(path.join(__dirname, '../../../../shared/CLAUDE.md'), 'utf8');
  writeRules(m, MP, shared);
  writeRules(m, 'manifest.json', JSON.stringify({ ...MANIFEST, global_rules_retired: retired }));
  writeRules(m, '.claude/CLAUDE.md', shared);
  assert.strictEqual(run(m).out, 'setup --check: clean\n');
  writeRules(m, '.claude/CLAUDE.md', shared + '\n' + retired.join('\n'));
  const lines = run(m).out.split('\n');
  for (const phrase of retired) {
    assert.ok(!shared.replace(/\s+/g, ' ').includes(phrase.replace(/\s+/g, ' ')), phrase);
    assert.ok(lines.includes(`DRIFT global-rules outdated "${phrase}"`), phrase);
  }
});

test('global rules: retired phrases ignore wrapping, not case; skip missing or invalid entries', () => {
  const m = machine();
  writeRules(m, MP, '## One\n');
  writeRules(m, '.claude/CLAUDE.md', '## One\nOld\n  rule\n');
  for (const global_rules_retired of [undefined, 'Old rule', [null, 1, '', '  ', 'old rule']]) {
    writeRules(m, 'manifest.json', JSON.stringify({ ...MANIFEST, global_rules_retired }));
    assert.strictEqual(run(m).out, 'setup --check: clean\n');
  }
  writeRules(m, 'manifest.json', JSON.stringify({ ...MANIFEST, global_rules_retired: ['Old  rule'] }));
  for (const nl of ['\n', '\r\n']) {
    writeRules(m, '.claude/CLAUDE.md', `## One\nOld${nl}  rule\n`);
    assert.match(run(m).out, /^DRIFT global-rules outdated "Old  rule"$/m);
  }
});

test('SKILL.md documents stem rule, missing-pointer and outdated rules', () => {
  const t = fs.readFileSync(SKILL, 'utf8');
  assert.match(t, /global-rules outdated/);
  assert.match(t, /stem/);
  assert.match(t, /missing-pointer/);
});

test('SKILL.md apply phase documents overlay merge and global-rules append', () => {
  const t = fs.readFileSync(SKILL, 'utf8');
  assert.match(t, /settings-local\.json/);
  assert.match(t, /\$defaults/);
  assert.match(t, /same-tag|same `\[tag\]`/);
  assert.match(t, /temp file/);
});

// addon_marketplaces (~/.claude/bajzi/config.json): listed add-on marketplaces are never "extra".
function addonMachine(list) {
  const m = machine();
  edit(m, '.claude/bajzi/config.json', v => { v.addon_marketplaces = list; });
  edit(m, '.claude/plugins/known_marketplaces.json', v => {
    v['my-addons'] = { source: { source: 'github', repo: 'someone/my-addons' } };
  });
  edit(m, '.claude/plugins/installed_plugins.json', v => { v.plugins['y@my-addons'] = [{ scope: 'user' }]; });
  return m;
}

test('addon_marketplaces: a listed marketplace and its plugin are clean', () => {
  const r = run(addonMachine(['my-addons']));
  assert.strictEqual(r.out, 'setup --check: clean\n');
  assert.strictEqual(r.code, 0);
});

test('addon_marketplaces: unlisted marketplace/plugin still drift; x@other drifts, y@listed does not', () => {
  const m = addonMachine(['my-addons']);
  edit(m, '.claude/plugins/known_marketplaces.json', v => { v.other = { source: { source: 'github', repo: 'a/other' } }; });
  edit(m, '.claude/plugins/installed_plugins.json', v => { v.plugins['x@other'] = [{ scope: 'user' }]; });
  const r = run(m);
  assert.match(r.out, /^DRIFT marketplace-extra other$/m);
  assert.match(r.out, /^DRIFT plugin-extra x@other$/m);
  assert.doesNotMatch(r.out, /my-addons|y@/);
  assert.match(r.out, /2 drift item\(s\)/);
});

test('addon_marketplaces: no list or no config.json = extras still reported, no bajzi-config line', () => {
  const m = addonMachine(['my-addons']);
  edit(m, '.claude/bajzi/config.json', v => { delete v.addon_marketplaces; });
  let r = run(m);
  assert.match(r.out, /^DRIFT marketplace-extra my-addons$/m);
  assert.match(r.out, /^DRIFT plugin-extra y@my-addons$/m);
  assert.doesNotMatch(r.out, /bajzi-config/);
  fs.rmSync(path.join(m.home, '.claude/bajzi/config.json'));
  r = run(m);
  assert.match(r.out, /^DRIFT marketplace-extra my-addons$/m);
  assert.match(r.out, /^DRIFT plugin-extra y@my-addons$/m);
  assert.doesNotMatch(r.out, /bajzi-config/);
});

test('addon_marketplaces: an invalid value is one bajzi-config drift and extras are still reported', () => {
  for (const bad of ['my-addons', 5, null, ['my-addons', '-bad'], ['ok', 3], ['a b']]) {
    const m = addonMachine(bad);
    const r = run(m);
    assert.strictEqual(r.code, 1, JSON.stringify(bad));
    assert.strictEqual(r.out.match(/^DRIFT bajzi-config addon_marketplaces invalid$/gm).length, 1, JSON.stringify(bad));
    assert.match(r.out, /^DRIFT marketplace-extra my-addons$/m);
    assert.match(r.out, /^DRIFT plugin-extra y@my-addons$/m);
  }
});

test('addon_marketplaces: an unparseable config.json gives no bajzi-config line (reviewer-models-invalid reports it)', () => {
  const m = addonMachine(['my-addons']);
  fs.writeFileSync(path.join(m.home, '.claude/bajzi/config.json'), '{nope');
  const r = run(m);
  assert.doesNotMatch(r.out, /bajzi-config/);
  assert.match(r.out, /^DRIFT reviewer-models-invalid /m);
  assert.match(r.out, /^DRIFT marketplace-extra my-addons$/m);
});

test('SKILL.md: add-on gate, exact extra lines, and step 11 keeps other config keys', () => {
  const s = fs.readFileSync(SKILL, 'utf8');
  assert.match(s, /addon_marketplaces/);
  assert.match(s, /`bajzi-config`/);
  assert.match(s, /EXACTLY the `plugin-extra`/);
  assert.match(s, /\.\.\.cur/);
});

test('SKILL.md step 11 one-liner keeps the other keys of an existing config.json', () => {
  const sk = fs.readFileSync(SKILL, 'utf8');
  const script = /^ {4}node -e "(.*)" "\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/setup\/manifest\.json"$/m.exec(sk)[1];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-s11-'));
  const f = path.join(home, '.claude', 'bajzi', 'config.json');
  const go = () => spawnSync(process.execPath, ['-e', script, REAL_MANIFEST], { env: Object.assign({}, process.env, { BAJZI_HOME: home }), encoding: 'utf8' });
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ language: 'hu', addon_marketplaces: ['my-addons'] }));
  const r = go();
  assert.strictEqual(r.status, 0, r.stderr);
  const v = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.strictEqual(v.language, 'hu');
  assert.deepStrictEqual(v.addon_marketplaces, ['my-addons']);
  assert.ok(Array.isArray(v.reviewer_models) && v.reviewer_models.length);
  // unparseable file with an add-on entry: not silently lost, a copy is kept and reported
  const broken = '{"addon_marketplaces": ["my-addons"],}';
  fs.writeFileSync(f, broken);
  const r2 = go();
  assert.strictEqual(r2.status, 0, r2.stderr);
  assert.strictEqual(fs.readFileSync(f + '.bak', 'utf8'), broken);
  assert.match(r2.stderr, /config\.json\.bak/);
  assert.ok(JSON.parse(fs.readFileSync(f, 'utf8')).reviewer_models);
});

test('SKILL.md missing-pointer step inserts the whole list item', () => {
  const skill = fs.readFileSync(SKILL, 'utf8');
  assert.match(skill, /insert the whole shared list item[^]*?contains the `bajzi-plugins\/docs/);
});

// --- Claude CLI health (PATH shim `claude`) ---
function cliShim(m, { doctor, validate }) {
  const dir = path.join(m.home, 'shim');
  fs.mkdirSync(dir, { recursive: true });
  const script = `#!/bin/sh
if [ "$1" = doctor ]; then ${doctor}; exit $DOC_EXIT; fi
if [ "$1" = plugin ]; then ${validate}; exit \${VAL_EXIT:-0}; fi
`;
  fs.writeFileSync(path.join(dir, 'claude'), script, { mode: 0o755 });
  return Object.assign({}, m, { env: Object.assign({}, m.env, { PATH: dir + path.delimiter + m.env.PATH, BAJZI_SETUP_NO_CLI: '', DOC_EXIT: '0' }) });
}
const OKDOC = "echo 'No installation issues found'";
const OKVAL = "echo '{\"contents\":[{\"file\":\"a.md\",\"errors\":[],\"warnings\":[{\"message\":\"w\"}]}]}'";

test('cli health: clean doctor and validate add no drift', { skip: process.platform === 'win32' }, () => {
  const m = cliShim(machine(), { doctor: OKDOC, validate: OKVAL });
  const r = run(m);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /setup --check: clean/);
});

test('cli health: doctor issue -> DRIFT cli-doctor with the first non-empty line', { skip: process.platform === 'win32' }, () => {
  const m = cliShim(machine(), { doctor: "printf '\\n  Warning: bad install  \\nmore\\n'", validate: OKVAL });
  const r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT cli-doctor Warning: bad install$/m);
});

test('cli health: validate errors -> DRIFT component-invalid, in ~/.claude and installed paths', { skip: process.platform === 'win32' }, () => {
  const m = cliShim(machine(), { doctor: OKDOC, validate: "echo '{\"contents\":[{\"file\":\"skills/x.md\",\"errors\":[{\"message\":\"bad frontmatter\"}]}]}'" });
  const r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT component-invalid skills\/x\.md: bad frontmatter$/m);
});

test('cli health: garbage validate output -> DRIFT component-validate-failed', { skip: process.platform === 'win32' }, () => {
  const m = cliShim(machine(), { doctor: OKDOC, validate: "echo not-json" });
  const r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT component-validate-failed .*\.claude$/m);
});

test('cli health: validate output without a contents array -> DRIFT component-validate-failed', { skip: process.platform === 'win32' }, () => {
  const m = cliShim(machine(), { doctor: OKDOC, validate: "echo '{}'" });
  const r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT component-validate-failed .*\.claude$/m);
});

test('cli health: validate exits non-zero with clean JSON -> DRIFT component-validate-failed', { skip: process.platform === 'win32' }, () => {
  const m = cliShim(machine(), { doctor: OKDOC, validate: OKVAL });
  m.env.VAL_EXIT = '1';
  const r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT component-validate-failed .*\.claude$/m);
});

test('cli health: a claude.cmd shim is found on win32', { skip: process.platform !== 'win32' }, () => {
  const m = machine();
  const dir = path.join(m.home, 'shim');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'claude.cmd'), `@echo off\r\nif "%1"=="doctor" (echo No installation issues found& exit /b 0)\r\necho {"contents":[]}\r\n`);
  const r = run(Object.assign({}, m, { env: Object.assign({}, m.env, { PATH: dir + path.delimiter + m.env.PATH, BAJZI_SETUP_NO_CLI: '' }) }));
  assert.strictEqual(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /claude CLI check skipped/);
});

test('cli health: no claude on PATH -> note, no drift; BAJZI_SETUP_NO_CLI=1 skips silently', () => {
  const m = machine();
  const r = run(Object.assign({}, m, { env: Object.assign({}, m.env, { BAJZI_SETUP_NO_CLI: '' }) }));
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /^note: claude CLI check skipped \(claude not on PATH\)$/m);
  assert.doesNotMatch(run(m).out, /claude CLI check/);
});

test('cli health: claude missing from PATH -> no spawn at all', () => {
  const cp = require('node:child_process');
  const real = cp.spawnSync;
  let calls = 0;
  cp.spawnSync = () => { calls++; return { status: 0, stdout: '' }; };
  const mod = require.resolve('../check');
  delete require.cache[mod];
  try {
    const m = machine();
    const dir = path.join(m.home, 'nopath');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'unrelated'), '');
    const h = require('../check').cliHealth(m.home, { PATH: dir });
    assert.strictEqual(calls, 0);
    assert.deepStrictEqual(h, { drift: [], note: 'claude not on PATH' });
  } finally {
    cp.spawnSync = real;
    delete require.cache[mod];
  }
});

test('review SKILL.md step 7 has the /steward hint and forbids /ship', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', '..', 'review', 'SKILL.md'), 'utf8');
  assert.match(s, /Next for you: type \/steward to watch the pull request/);
  assert.match(s, /never use `\/ship`/);
});

test('setup SKILL.md step 10 pipes the MCP JSON on stdin', () => {
  const s = fs.readFileSync(SKILL, 'utf8');
  assert.match(s, /\| claude mcp add-json --scope user <name> -$/m);
  assert.doesNotMatch(s, /add-json --scope user <name> '/);
});

test('setup SKILL.md step 10 declares Claude Code 2.1.327 the minimum and updates first', () => {
  const s = fs.readFileSync(SKILL, 'utf8');
  assert.match(s, /claude --version[^]*?2\.1\.327[^]*?claude update/);
});

test('global rules: a path in a section with a missing heading gets no pointer line; a repeated path is reported once', () => {
  const m = machine();
  const P = 'See `~/.claude/plugins/marketplaces/bajzi-plugins/docs/methodology-guide.md`.';
  writeRules(m, MP, `## One\n${P}\n## Two\n${P}\n`);
  let r = run(m);
  assert.strictEqual((r.out.match(/^DRIFT global-rules missing "/gm) || []).length, 2, r.out);
  assert.doesNotMatch(r.out, /missing-pointer/);
  writeRules(m, '.claude/CLAUDE.md', '## One\n## Two\n');
  r = run(m);
  assert.strictEqual((r.out.match(/missing-pointer/g) || []).length, 1, r.out);
  assert.match(r.out, /^DRIFT global-rules missing-pointer "docs\/methodology-guide\.md"$/m);
});

test('cli health: doctor prints the OK line but exits 1 -> DRIFT cli-doctor', { skip: process.platform === 'win32' }, () => {
  const m = cliShim(machine(), { doctor: OKDOC, validate: OKVAL });
  m.env.DOC_EXIT = '1';
  const r = run(m);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^DRIFT cli-doctor /m);
});

test('cli health: validate runs once in ~/.claude and once per distinct existing installPath', { skip: process.platform === 'win32' }, () => {
  const m = cliShim(machine(), { doctor: OKDOC, validate: 'echo "$4" >> "$VAL_LOG"; ' + OKVAL });
  const ok = path.join(m.home, 'plug-ok');
  fs.mkdirSync(ok);
  m.env.VAL_LOG = path.join(m.home, '..', path.basename(m.home) + '-val.log');
  edit(m, '.claude/plugins/installed_plugins.json', v => {
    v.plugins['bajzi@bajzi-plugins'] = [{ scope: 'user', installPath: ok }];
    v.plugins['superpowers@claude-plugins-official'] = [{ scope: 'user', installPath: ok }];
    v.plugins['gone@claude-plugins-official'] = [{ scope: 'user', installPath: path.join(m.home, 'no-such-dir') }];
  });
  run(m);
  const dirs = fs.readFileSync(m.env.VAL_LOG, 'utf8').split('\n').filter(Boolean).sort();
  assert.deepStrictEqual(dirs, [m.c, ok].sort());
});

test('setup SKILL.md step 10 one-liner prints the manifest user_mcps entry JSON', () => {
  const s = fs.readFileSync(SKILL, 'utf8');
  const mm = /^ {4}node -e "([^"]+)" "\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/setup\/manifest\.json" <name> \| claude mcp add-json/m.exec(s);
  assert.ok(mm, 'step 10 command not found in SKILL.md');
  const manifest = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  const name = Object.keys(manifest.user_mcps)[0];
  const r = spawnSync(process.execPath, ['-e', mm[1], REAL_MANIFEST, name], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, JSON.stringify(manifest.user_mcps[name]));
});

test('check.js is read-only with the CLI health part on: no file under HOME changes', { skip: process.platform === 'win32' }, () => {
  const m = cliShim(machine(), { doctor: OKDOC, validate: OKVAL });
  m.env.PATH = path.join(m.home, 'shim');   // only the shim resolves: the real claude can never run
  fs.rmSync(path.join(m.c, 'bajzi-mode'));
  const snap = () => {
    const out = {};
    const walk = d => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); const s = fs.statSync(p);
      if (s.isDirectory()) walk(p); else out[p] = fs.readFileSync(p, 'utf8') + '|' + s.mtimeMs; } };
    walk(m.home);
    return out;
  };
  const before = snap();
  const r = run(m);
  assert.doesNotMatch(r.out, /claude CLI check skipped/);
  run(m, ['--json']);
  assert.deepStrictEqual(snap(), before);
});

test('rtk hook passes state-changing git through, still rewrites read-only git', t => {
  if (spawnSync('rtk', ['--version']).status !== 0) return t.skip('rtk not on PATH');
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-rtk-'));
  fs.mkdirSync(path.join(xdg, 'rtk'));
  const list = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8')).rtk.exclude_commands.map(c => JSON.stringify(c)).join(', ');
  fs.writeFileSync(path.join(xdg, 'rtk', 'config.toml'), `[hooks]\nexclude_commands = [${list}]\n`);
  const hook = command => spawnSync('rtk', ['hook', 'claude'], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    env: Object.assign({}, process.env, { XDG_CONFIG_HOME: xdg, APPDATA: xdg }), encoding: 'utf8',
  }).stdout || '';
  for (const c of ['git commit -m x', 'git add . && git commit -m y', 'git -C /x commit -m y', 'git -c user.name=a commit', 'cd /x && git push', 'git remote set-url origin x', 'git init', 'git clone x', 'git notes add -m x', 'git --git-dir .git commit -m x', 'git --work-tree /x commit -m x']) {
    assert.ok(!hook(c).includes('updatedInput'), c);
  }
  assert.ok(hook('git status').includes('"rtk git status"'));
});

test('real manifest settings_merge has no _note keys at any depth', () => {
  const bad = [];
  const walk = (o, p) => { for (const [k, v] of Object.entries(o)) { if (k.endsWith('_note')) bad.push(p + k); if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, p + k + '.'); } };
  walk(JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8')).settings_merge, '');
  assert.deepStrictEqual(bad, []);
});
