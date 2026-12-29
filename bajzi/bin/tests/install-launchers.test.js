'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { refresh } = require('../install-launchers');

const version = '1.10.0';
const shells = ['worker', 'glm', 'gpt', 'ccr', 'split'];
const names = ['cc-router.js', ...shells, ...shells.map(name => `${name}.cmd`)];
const content = name => `new ${name}${name.endsWith('.cmd') ? '\r\n' : '\n'}`;
const read = file => fs.readFileSync(file, 'utf8');

function put(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-launchers-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const pluginRoot = path.join(tmp, 'plugin');
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  const manifest = path.join(pluginRoot, '.claude-plugin', 'plugin.json');
  put(manifest, JSON.stringify({ version }));
  put(path.join(pluginRoot, 'hooks/node/lib/provider-use.js'), 'provider module');
  for (const name of names) {
    put(path.join(pluginRoot, 'bin', name === 'cc-router.js' ? '' : 'launchers', name), content(name));
  }
  const dest = name => path.join(home, '.local', 'bin', name);
  return { pluginRoot, home, manifest, dest, stamp: dest('bajzi-launchers.version') };
}

test('no router: no first install, directory or stamp', t => {
  const f = fixture(t);
  assert.deepEqual(refresh(f), { refreshed: false, reason: 'not-installed' });
  assert.deepEqual(fs.readdirSync(f.home), []);
});

test('invalid or missing plugin version leaves the install alone', t => {
  const f = fixture(t);
  put(f.dest('cc-router.js'), 'old');
  put(f.manifest, JSON.stringify({ version: 'unknown' }));
  assert.deepEqual(refresh(f), { refreshed: false, reason: 'no-plugin-version' });
  fs.unlinkSync(f.manifest);
  assert.deepEqual(refresh(f), { refreshed: false, reason: 'no-plugin-version' });
  assert.equal(read(f.dest('cc-router.js')), 'old');
  assert.ok(!fs.existsSync(f.stamp));
});

test('replaces stale files byte for byte, keeps one backup generation and sets shell modes', t => {
  const f = fixture(t);
  for (const name of names) {
    put(f.dest(name), `old ${name}`);
    put(f.dest(`${name}.bak`), 'older');
  }
  assert.deepEqual(refresh(f), { refreshed: true, version });
  assert.equal(read(f.stamp), version + '\n');
  for (const name of names) {
    assert.equal(read(f.dest(name)), content(name));
    assert.equal(read(f.dest(`${name}.bak`)), `old ${name}`);
    if (shells.includes(name) && process.platform !== 'win32') {
      assert.equal(fs.statSync(f.dest(name)).mode & 0o777, 0o755);
    }
  }
});

test('identical files and stamp retain their mtimes; a missing launcher is repaired at equal version', t => {
  const f = fixture(t);
  put(f.dest('cc-router.js'), 'old');
  refresh(f);
  const paths = [...names.map(f.dest), f.stamp, f.dest('cc-router.js.bak')];
  for (const file of paths) fs.utimesSync(file, 1000000000, 1000000000);
  const mtimes = () => paths.map(file => fs.statSync(file).mtimeMs);
  const before = mtimes();
  assert.deepEqual(refresh(f), { refreshed: false, version });
  assert.deepEqual(mtimes(), before);
  fs.unlinkSync(f.dest('glm'));
  assert.deepEqual(refresh(f), { refreshed: true, version });
  assert.equal(read(f.dest('glm')), content('glm'));
  assert.ok(!fs.existsSync(f.dest('glm.bak')));
});

test('newer install is not downgraded by an older cached plugin', t => {
  const f = fixture(t);
  put(f.dest('cc-router.js'), 'newer');
  put(f.stamp, version + '\n');
  put(f.manifest, JSON.stringify({ version: '1.9.0' }));
  assert.deepEqual(refresh(f), { refreshed: false, reason: 'newer-installed' });
  assert.equal(read(f.dest('cc-router.js')), 'newer');
  assert.equal(read(f.stamp), version + '\n');
  assert.ok(!fs.existsSync(f.dest('worker')));
});

for (const stamp of ['1.9.0', 'garbage']) {
  test(`refreshes over stamp ${stamp}`, t => {
    const f = fixture(t);
    put(f.dest('cc-router.js'), 'old');
    put(f.stamp, stamp + '\n');
    assert.deepEqual(refresh(f), { refreshed: true, version });
    assert.equal(read(f.dest('cc-router.js')), content('cc-router.js'));
    assert.equal(read(f.stamp), version + '\n');
  });
}

test('backup failure skips only that destination and retries on the next refresh', t => {
  const f = fixture(t);
  put(f.dest('cc-router.js'), 'old');
  fs.mkdirSync(f.dest('cc-router.js.bak'));
  assert.deepEqual(refresh(f), { refreshed: true, version, skipped: ['cc-router.js'] });
  assert.equal(read(f.dest('cc-router.js')), 'old');
  assert.equal(read(f.dest('split.cmd')), content('split.cmd'));
  assert.equal(read(f.stamp), version + '\n');
  fs.rmdirSync(f.dest('cc-router.js.bak'));
  assert.deepEqual(refresh(f), { refreshed: true, version });
  assert.equal(read(f.dest('cc-router.js.bak')), 'old');
});

for (const broken of ['statusline', 'launchers']) {
  test(`SessionStart CLI stays silent and refreshes the other copy with broken ${broken} sources`, t => {
    const f = fixture(t);
    const cli = path.join(f.pluginRoot, 'skills', 'setup', 'install-statusline.js');
    put(cli, fs.readFileSync(require.resolve('../../skills/setup/install-statusline')));
    put(path.join(f.pluginRoot, 'bin', 'install-launchers.js'), fs.readFileSync(require.resolve('../install-launchers')));
    const status = path.join(f.home, '.claude', 'bajzi', 'statusline.js');
    put(status, 'old status');
    put(f.dest('cc-router.js'), 'old router');
    if (broken === 'launchers') {
      fs.unlinkSync(path.join(f.pluginRoot, 'bin', 'launchers', 'split.cmd'));
      put(path.join(f.pluginRoot, 'hooks', 'node', 'statusline.js'), 'new status');
      assert.equal(read(path.join(f.pluginRoot, 'hooks/node/lib/provider-use.js')), 'provider module');
    }
    const result = spawnSync(process.execPath, [cli, 'refresh'], {
      encoding: 'utf8', env: { ...process.env, BAJZI_HOME: f.home, HOME: f.home, USERPROFILE: f.home },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.equal(read(status), broken === 'statusline' ? 'old status' : 'new status');
    assert.equal(read(f.dest('cc-router.js')), broken === 'launchers' ? 'old router' : content('cc-router.js'));
  });
}

test('refresh retires only regular old router shims, not backups, foreign files or symlinks', t => {
  const f = fixture(t), shim = 'CC_ROUTER_ENTRY=kimi exec node cc-router.js';
  put(f.dest('cc-router.js'), 'old');
  for (const name of ['kimi', 'kimi.cmd', 'kimi.bak']) put(f.dest(name), shim);
  refresh(f);
  for (const name of ['kimi', 'kimi.cmd']) assert.ok(!fs.existsSync(f.dest(name)));
  assert.equal(read(f.dest('kimi.bak')), shim);
  put(f.dest('kimi'), 'CC_ROUTER_ENTRY=kimi'); put(f.dest('kimi.cmd'), 'cc-router.js');
  assert.equal(refresh(f).refreshed, false);
  assert.equal(read(f.dest('kimi')), 'CC_ROUTER_ENTRY=kimi'); assert.equal(read(f.dest('kimi.cmd')), 'cc-router.js');
  if (process.platform !== 'win32') {
    fs.unlinkSync(f.dest('kimi'));
    fs.symlinkSync(f.dest('kimi.bak'), f.dest('kimi'));
    refresh(f); assert.ok(fs.lstatSync(f.dest('kimi')).isSymbolicLink());
  }
});
