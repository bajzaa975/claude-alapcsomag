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
  bajzi_config: { path: '~/.claude/bajzi/config.json', reviewer_models: ['claude-a-1', 'claude-b-2'] },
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
  w('.claude/bajzi/config.json', { reviewer_models: ['claude-a-1', 'claude-b-2'] });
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
  fs.writeFileSync(cfg, JSON.stringify({ reviewer_models: ['claude-b-2', 'claude-a-1'] }));
  assert.match(run(m).out, /^DRIFT reviewer-models-drift have claude-b-2,claude-a-1, manifest claude-a-1,claude-b-2$/m);
  fs.writeFileSync(cfg, JSON.stringify({ reviewer_models: ['claude-a-1', 'glm-5.3'] }));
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
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(m.c, 'bajzi', 'config.json'), 'utf8')), { reviewer_models: ['claude-a-1', 'claude-b-2'] });
  assert.doesNotMatch(run(m).out, /reviewer-models/);
});

test('real manifest: reviewer allow-list default is a valid, non-empty claude- list at ~/.claude/bajzi/config.json', () => {
  const m = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  assert.strictEqual(m.bajzi_config.path, '~/.claude/bajzi/config.json');
  assert.ok(m.bajzi_config.reviewer_models.length > 0);
  for (const id of m.bajzi_config.reviewer_models) assert.match(id, /^claude-[A-Za-z0-9._-]+$/);
});

test('real manifest (GLM-only coders T6): reviewer_models is Opus then Sonnet; --first prints Opus, the main-session launch default', t => {
  const m = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  assert.deepStrictEqual(m.bajzi_config.reviewer_models, ['claude-opus-5-5', 'claude-sonnet-5-5']);
  assert.match(m.bajzi_config.note, /no reviewer dispatch takes entry \[0\]/i);
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-rmt6-'));
  t.after(() => fs.rmSync(h, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(configPath(h)), { recursive: true });
  fs.writeFileSync(configPath(h), JSON.stringify({ reviewer_models: m.bajzi_config.reviewer_models }));
  const first = spawnSync(process.execPath, [path.join(__dirname, '..', '..', '..', 'hooks', 'node', 'lib', 'reviewer-models.js'), '--first'],
    { env: { BAJZI_HOME: h }, encoding: 'utf8' });
  assert.strictEqual(first.status, 0, first.stdout);
  assert.strictEqual(first.stdout, 'claude-opus-5-5\n');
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
  // no allow rule may pre-approve a bypassPermissions / skip-permissions glm -p run that has no --settings deny list
  const risky = ['glm -p "x" --permission-mode bypassPermissions', 'glm -p "x" --dangerously-skip-permissions'];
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
});

// Since 1.63.0: at saver level L1 every review round stays on the Agent reviewer (sonnet, effort
// high), whatever the reviewer switch says, so that rule comes before the switch rules.
test('L1 reviews stay on Sonnet: dispatch.md L1 rule first, SAVER-L1.md, review template names no allow-list [0]', () => {
  const BAJZI = path.join(__dirname, '..', '..', '..');
  const dispatch = fs.readFileSync(path.join(BAJZI, 'skills/lib/dispatch.md'), 'utf8');
  const section = dispatch.split(/^## External reviewer$/m)[1].split(/^## /m)[0];
  const rules = [...section.matchAll(/^([1-9])\. (.*)$/gm)].map((m) => m[2]);
  assert.match(rules[0], /`level` line of `worker --status`\) is L1 -> the normal Agent reviewer/);
  assert.match(rules[0], /model `sonnet`, effort `high`/);
  assert.match(rules[0], /L1 reviews stay on Sonnet/);
  assert.match(rules[0], /even when the switch names Kimi or GLM, and whatever the tier is/);
  const switchRule = rules.findIndex((r) => /`worker --reviewer`/.test(r));
  assert.ok(switchRule > 0, 'the switch rules must follow the L1 rule');
  // Rule 1 must not deny that switch `kimi` sends L0 reviews to Kimi (bin/README.md: "goes to Kimi at L0 and at L2").
  assert.match(rules[0], /The Kimi and GLM reviewers never run at L1: at L3 rule 0 decides, at L2 and L0 rules 2-5\./);
  assert.doesNotMatch(section, /run at L2 only/);
  const l1 =fs.readFileSync(path.join(BAJZI, 'skills/mode/SAVER-L1.md'), 'utf8');
  assert.match(l1, /every review -> bajzi:reviewer with model sonnet, effort high \(not Kimi, whatever the reviewer switch says;/);
  assert.doesNotMatch(l1, /external Kimi reviewer/);
  const template = fs.readFileSync(path.join(BAJZI, 'skills/mode/templates/dispatch-review.md'), 'utf8');
  assert.doesNotMatch(template, /allow-list \[0\]/);
  assert.match(template, /dispatch\.md `## External reviewer`/);
  assert.match(template, /bajzi:reviewer on sonnet, effort high/);
});

const MODE = (f) => fs.readFileSync(path.join(__dirname, '..', '..', '..', 'skills/mode', f), 'utf8');
// R1: the L3 routing table names the model AND the effort of every task class (1.63.0).
test('R1 SAVER-L3.md carries the L3 routing table: model + effort per class', () => {
  const l3 = MODE('SAVER-L3.md');
  const row = (re) => assert.match(l3, re);
  const cmd = (model) => `glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" ${model ? '--model haiku ' : ''}--effort`;
  row(new RegExp(`locate / map / search -> glm_model \\(glm-5\\.4\\[1m\\], NOT flash\\), effort high: ${cmd()} high "<task>"`));
  row(new RegExp(`tests/lint/build[^\\n]*? -> glm_fast_model \\(glm-5\\.3-flash\\), effort high: ${cmd('haiku')} high "<task>"`));
  row(new RegExp(`WRITE a simple \\(Tier 2/3\\) slice -> glm_fast_model \\(glm-5\\.3-flash\\), effort low: ${cmd('haiku')} low "<task>"`));
  row(new RegExp(`FIX the findings of a simple \\(Tier 2/3\\) slice -> glm_fast_model \\(glm-5\\.3-flash\\), effort high: ${cmd('haiku')} high "<task>"`));
  row(new RegExp(`Tier 1 or risk-bearing slice[^\\n]*?debugging -> glm_model \\(glm-5\\.4\\[1m\\]\\), effort max: ${cmd()} max "<task>"`));
  assert.match(l3, /top-level session = glm_orchestrator_model \(glm-5\.4\[1m\], effort high/);
  assert.match(l3, /review -> Kimi on the external reviewer path[^:\n]*: effort high for a Tier 2\/3 review, max for Tier 1/);
  assert.match(l3, /Kimi launch failed -> the GLM-5\.4 reviewer fallback of that path \(glm_model, effort max\)/);
  assert.match(l3, /review runs IN THIS SESSION on the Kimi external path/);
  assert.match(l3, /when \$SAVER_QUEUE_FILE is set, a night runner owns the review: keep queueing/);
  assert.match(l3, /writer != reviewer rule is lifted only for the GLM-5\.4 \(effort max\) fallback/);
});

// R2: a GLM peak exit (75) stops L3; there is no Claude fallback there. At L2 the task moves to the Claude fallback column of
// the L2 table (1.63.0). L1 keeps its line.
test('R2 peak text: L3 stops with no Claude fallback; L2 uses its fallback column; L1 unchanged', () => {
  const l3 = MODE('SAVER-L3.md');
  const peak3 = l3.slice(l3.indexOf('PEAK:')).split('\n')[0];
  assert.match(peak3, /`glm` exits 75 \(Z\.ai peak window\), STOP development/);
  assert.match(peak3, /no Claude fallback/i);
  assert.match(l3, /Finish the current step only, write the handoff, mark the sprint BUILT \(or PARKED\)/);
  const l2 = MODE('SAVER-RULES.md');
  const peak2 = l2.slice(l2.indexOf('PEAK:')).split('\n')[0];
  assert.match(peak2, /PEAK: if `glm` exits 75 \(Z\.ai peak window\), use the FALLBACK column for that task; do not retry GLM until the window closes\./);
  assert.doesNotMatch(peak2, /STOP/);
  for (const f of ['SAVER-L3.md', 'SAVER-RULES.md']) assert.doesNotMatch(MODE(f), /do that task on the Claude model the day-run table names/, f);
  assert.match(MODE('SAVER-L1.md'), /PEAK: if `glm` exits 75 \(Z\.ai peak window\), do that task on the Claude model the day-run table names\n\(flash classes -> haiku, GLM classes -> sonnet\); do not retry GLM until the window closes\./);
});

// R3: at L3 the review runs in the session on the Kimi path (high for Tier 2/3, max for Tier 1);
// its fallback is GLM-5.4 at effort max there, at L3 only.
test('R3 dispatch.md: L3 Kimi review effort and the GLM-5.4 max fallback at L3 only', () => {
  const dispatch = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'skills/lib/dispatch.md'), 'utf8');
  const section = dispatch.split(/^## External reviewer$/m)[1].split(/^## /m)[0];
  const rule0 = (section.match(/^0\. (.*)$/m) || [])[1];
  assert.ok(rule0, 'the L3 rule comes first, as rule 0');
  assert.match(rule0, /level is L3 -> the external Kimi path/);
  assert.match(rule0, /`--effort high`/);
  assert.match(rule0, /`--effort max`/);
  assert.match(rule0, /for every tier and even when the switch is not `kimi`/);
  assert.match(rule0, /never the normal Agent reviewer there/);
  const rules = [...section.matchAll(/^([1-9])\. (.*)$/gm)].map((m) => m[2]);
  assert.match(rules.find((r) => /Switch `glm` while the session level is L2 or L3/.test(r)), /refused because GLM wrote the code/);
  const fallback = section.split('**Fallback**:')[1];
  assert.match(fallback, /at saver level L3 run the same brief file on GLM-5\.4 \(`glm_model`\) at effort `max`[\s\S]{0,400}--strict-mcp-config --effort max </);
  assert.match(fallback, /At every other level run the same round through the bajzi:reviewer Agent/);
  assert.match(fallback, /GLM-5\.4 reviewed this round/);
  assert.match(fallback, /model `sonnet`, effort `high` \(never Opus\)/);
  assert.match(section, /lifted[^.\n]*L3[^.\n]*fallback only/);
  // the external launch passes the review effort (L2: high for every tier); whether Kimi honours it is said to be unverified
  assert.match(section, /`<effort>` = `high` at saver level L2 \(every tier, `SAVER-RULES\.md`\) and the `FC effort` output at L0; whether Kimi honours `--effort` is unverified/);
});

// R4 (1.63.0): the L2 text is a table like L3. GLM first, every GLM line at effort high; the FALLBACK column (Claude Haiku for
// the flash classes, Sonnet for the GLM classes, the reviewer on sonnet) applies only on `glm` exit 75 or two failed GLM runs.
test('R4 SAVER-RULES.md carries the L2 table: model + effort per class, the fallback column, and when the fallback applies', () => {
  const l2 = MODE('SAVER-RULES.md');
  const lines = l2.split('\n');
  assert.ok(lines.length <= 40, `the hook injects head -40 of the file: ${lines.length} lines`);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const flash = esc('glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>"');
  const risk = esc('glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort high "<task>"');
  const row = (re) => assert.ok(lines.some((l) => re.test(l)), `no table row matches ${re}`);
  row(/^  main session \/ orchestrator -> Claude Opus, effort medium \(no fallback\)\.$/);
  row(new RegExp(`^  locate / map / search -> glm_fast_model \\(flash\\), effort high: ${flash}; fallback Claude Haiku, effort high \\(read-only Explore/Agent, model haiku\\)$`));
  row(new RegExp(`^  tests/lint/build, a file > 300 lines \\(summary only\\) -> glm_fast_model \\(flash\\), effort high: ${flash}; fallback Claude Haiku, effort high$`));
  row(new RegExp(`^  implement OR fix a simple \\(Tier 2/3\\) slice -> glm_fast_model \\(flash\\), effort high: ${flash}; fallback bajzi:implementer / bajzi:fixer with model haiku, effort high$`));
  row(new RegExp(`^  a Tier 1 or risk-bearing slice \\(writing and fixing it\\), debugging, documents > 100 lines -> glm_model \\(glm-5\\.4\\), effort high: ${risk}; fallback bajzi:implementer-risk / bajzi:fixer with model sonnet, effort high$`));
  row(/^  review -> Kimi external reviewer \(dispatch\.md `## External reviewer`\), effort high for every tier, whatever `FC effort` prints; fallback bajzi:reviewer model sonnet, effort high\. Whether Kimi honours `--effort` is unverified\.$/);
  // the four GLM lines of the table (the review row launches Kimi, not glm) run at effort high; no L2 worker line spends Opus
  const dispatchLines = lines.filter((l) => l.startsWith('  ') && l.includes('glm -p --permission-mode'));
  assert.strictEqual(dispatchLines.length, 4);
  for (const l of dispatchLines) { assert.match(l, /--effort high "<task>"; fallback /); assert.match(l, /bypassPermissions --settings/); assert.doesNotMatch(l, /--effort (?:low|medium|max)/); }
  assert.match(l2, /A FALLBACK applies only when `glm` exits 75 \(peak\) or the GLM dispatch\nfails twice: glm r1 -> fresh glm r2 -> Claude fallback -> park\. Every fallback runs at effort high\./);
  assert.match(l2, /GUARD: at L1 and L3 the saver guard refuses every Claude writer agent \(bajzi:implementer, bajzi:implementer-risk, bajzi:fixer, general-purpose\)\. At L2 it passes those three only as the FALLBACK above, with model haiku or sonnet stated on the dispatch \(an id of theirs too; refused with no model or opus, general-purpose always refused\), and they edit inside the project only\. At L2\/L3 it also blocks your own code writes/);
  assert.match(l2, /Opus never implements and never reviews\./);
  assert.doesNotMatch(l2, /ORCH r3|No sonnet rung|no Claude fallback at L2|glm_orchestrator_model|STOP development/);
  // the guard and the table name the same three writers and the same two models
  const guard = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'hooks/node/saver-guard.js'), 'utf8');
  assert.match(guard, /const FALLBACK_WRITERS = \/\(\?:\^\|:\)\(\?:implementer\|implementer-risk\|fixer\)\$\/i;/);
});

// R5: at L1 and L2 the review effort is always high (the L1 Sonnet reviewer, L2 Kimi and its Sonnet fallback), whatever `FC effort`
// prints (it prints medium for a Tier 2/3 slice); L3 follows SAVER-L3.md, L0 keeps `FC effort`. Three texts say the same.
test('R5 review effort: L1 and L2 always high, whatever FC effort prints; dispatch.md rule 1, SAVER-L1.md and review/SKILL.md agree', () => {
  const norm = (s) => s.replace(/\s+/g, ' ');
  const dispatch = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'skills/lib/dispatch.md'), 'utf8');
  const section = dispatch.split(/^## External reviewer$/m)[1].split(/^## /m)[0];
  const rule1 = (section.match(/^1\. (.*)$/m) || [])[1];
  const l1 = MODE('SAVER-L1.md');
  const step2 = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'skills/review/SKILL.md'), 'utf8').split(/^2\. /m)[1].split(/^3\. /m)[0];
  const step2dispatch = dispatch.split('2. **Dispatch**')[1].split('3. **Log**')[0];
  const same = /at L1 and L2 it is always `?high`?[^.]*whatever `FC effort` prints/;
  for (const [name, t] of [['dispatch.md rule 1', rule1], ['SAVER-L1.md', l1], ['review/SKILL.md step 2', step2]]) assert.match(norm(t), same, name);
  // step 2 names all four levels; FC effort decides at L0 only
  assert.match(norm(step2), /at L3 SAVER-L3\.md decides \(dispatch\.md rule 0: high for a Tier 2\/3 review, max for Tier 1\); at L0 `effort` = the output of `FC effort "<slice-id>" <round>`/);
  assert.match(norm(step2dispatch), /at L1 and L2 a review always runs at `high`, whatever `FC effort` prints/);
  assert.match(l1, /every review -> bajzi:reviewer with model sonnet, effort high \(not Kimi, whatever the reviewer switch says;/);
  assert.match(MODE('SAVER-RULES.md'), /effort high for every tier, whatever `FC effort` prints/);
});

// R6: the level table in the mode skill must not send a task class to glm_model at L3 that SAVER-L3.md routes to the flash model.
test('R6 mode SKILL.md L3 row: its glm_model column names no class SAVER-L3.md routes to glm_fast_model', () => {
  const skill = MODE('SKILL.md');
  const row = (name) => { const r = skill.split('\n').find((l) => l.startsWith(`| **${name}`)); assert.ok(r, name); return r.split('|').map((c) => c.trim()); };
  const glmCol = row('L3 Tight')[3];
  for (const flashClass of ['Tier-2 findings', 'Tier 2/3', 'simple slice', 'tests/lint/build', 'long-file', 'summaries']) assert.ok(!glmCol.includes(flashClass), `L3 glm_model column names a flash class: ${flashClass}`);
  const l3 = MODE('SAVER-L3.md');
  assert.match(l3, /FIX the findings of a simple \(Tier 2\/3\) slice -> glm_fast_model/);
  const l2 = row('L2 Optimized');
  assert.match(l2[4], /Claude fallback column of the L2 table \(Haiku for flash classes, Sonnet for GLM classes\)/);
  assert.match(skill, /at L3 a peak exit \(75\)\nstops the work \(no Claude fallback\), at L2 the task runs on the Claude fallback column of the L2 table/);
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
  assert.match(dispatch, /never Opus and never entry \[0\] of the reviewer allow-list/);
  assert.match(dispatch, /the normal Agent reviewer \(Sonnet\)/);
  assert.doesNotMatch(dispatch, /the normal Agent reviewer \(Opus\)|which the guard\s+allows/);
  assert.match(fs.readFileSync(path.join(BAJZI, 'agents/reviewer.md'), 'utf8'), /^model: sonnet$/m);
  assert.match(fs.readFileSync(path.join(BAJZI, 'hooks/day-run-mode.sh'), 'utf8'), /never a reviewer\): \$rv/);
  assert.doesNotMatch(fs.readFileSync(path.join(BAJZI, 'hooks/day-run-mode.sh'), 'utf8'), /launch the first|REVIEWER = Opus/);
  const spec = fs.readFileSync(path.join(BAJZI, '..', 'docs/bajzi-package-spec.md'), 'utf8');
  const s612 = spec.slice(spec.indexOf('**Skills (the review/fix loop).**'), spec.indexOf('**Skills (the review/fix loop).**') + 6000);
  assert.match(s612, /external provider/);
  assert.match(s612, /reviewer switch `worker --reviewer`/);
  assert.match(spec, /may instead run the review on an external provider[\s\S]{0,900}fallback to the bajzi:reviewer Agent on model `sonnet` at effort `high` \(never Opus\)/);
  assert.doesNotMatch(spec, /Opus reviewed this round|fallback to the Opus/);
  assert.match(spec, /\| `\/bajzi:review <slice> <range> \[--round 2\]` \|[^\n]*external provider the reviewer switch names/);
  assert.match(spec, /<session_id>\.reviewer` \|/);
  assert.match(spec, /`--set-kimi-model` \/ `--reviewer <opus\\\|kimi\\\|glm> --global`/);
  assert.match(spec, /the provider the reviewer switch names \(switch `kimi` reviews every tier; an explicit Tier 1 slice stays on the Agent reviewer only under switch `glm` or `opus`\)/);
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

test('SKILL.md documents stem rule and missing-pointer', () => {
  const t = fs.readFileSync(SKILL, 'utf8');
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
