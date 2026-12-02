'use strict';
// apply-allowlist.sh (and .ps1 when pwsh exists) against a temp BAJZI_HOME; never touches the real settings.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const BIN = path.join(__dirname, '..');
const MANIFEST = path.join(BIN, '..', 'skills', 'setup', 'manifest.json');
const WANT = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).settings_merge.permissions.allow;
const SKIP_SH = process.platform === 'win32' ? 'apply-allowlist.sh needs bash + python3; Linux/macOS/WSL only' : false;
const HAS_PWSH = spawnSync('pwsh', ['-NoProfile', '-Command', '1'], { encoding: 'utf8' }).status === 0;

function home() { return fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-al-')); }
const file = (h) => path.join(h, '.claude', 'settings.json');
const baks = (h) => (fs.existsSync(path.dirname(file(h))) ? fs.readdirSync(path.dirname(file(h))).filter((f) => f.startsWith('settings.json.bak-')) : []);
function sh(h, ...args) { return spawnSync('bash', [path.join(BIN, 'apply-allowlist.sh'), ...args], { encoding: 'utf8', env: Object.assign({}, process.env, { BAJZI_HOME: h }) }); }
function ps(h, ...args) { return spawnSync('pwsh', ['-NoProfile', '-File', path.join(BIN, 'apply-allowlist.ps1'), ...args], { encoding: 'utf8', env: Object.assign({}, process.env, { BAJZI_HOME: h }) }); }
const write = (h, text) => { fs.mkdirSync(path.dirname(file(h)), { recursive: true }); fs.writeFileSync(file(h), text); };

for (const [name, run, enabled] of [['sh', sh, !SKIP_SH], ['ps1', ps, HAS_PWSH]]) {
  test(`${name}: fresh home creates the file with all entries, rerun adds 0 and no new backup`, { skip: enabled ? false : (name === 'sh' ? SKIP_SH : 'pwsh not installed') }, () => {
    const h = home();
    try {
      const r = run(h);
      assert.strictEqual(r.status, 0, r.stderr);
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(file(h), 'utf8')), { permissions: { allow: WANT } });
      assert.ok(r.stdout.trim().endsWith(`added: ${WANT.length}`));
      assert.strictEqual(r.stdout.trim().split('\n').length, WANT.length + 1);
      const before = fs.readFileSync(file(h), 'utf8');
      const r2 = run(h);
      assert.strictEqual(r2.status, 0, r2.stderr);
      assert.strictEqual(r2.stdout.trim(), 'added: 0');
      assert.strictEqual(fs.readFileSync(file(h), 'utf8'), before);
      assert.deepStrictEqual(baks(h), []);
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
  });
}

test('existing file: other keys, deny and custom allow kept in value and order; only missing appended; backup made', { skip: SKIP_SH }, () => {
  const h = home();
  try {
    const orig = { theme: 'dark', permissions: { defaultMode: 'auto', deny: ['Read(.env)'], ask: ['Bash(x:*)'], allow: ['Custom', 'Read'] }, env: { A: '1' }, list: ['only'] };
    write(h, JSON.stringify(orig, null, 2));
    const r = sh(h);
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(fs.readFileSync(file(h), 'utf8'));
    assert.deepStrictEqual(out.permissions.allow, ['Custom', 'Read', ...WANT.filter((w) => w !== 'Read')]);
    assert.deepStrictEqual(Object.assign({}, out, { permissions: Object.assign({}, out.permissions, { allow: orig.permissions.allow }) }), orig);
    assert.ok(r.stdout.trim().endsWith(`added: ${WANT.length - 1}`));
    assert.ok(!r.stdout.split('\n').includes('Read'));
    const b = baks(h);
    assert.strictEqual(b.length, 1);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(file(h)), b[0]), 'utf8')), orig);
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('permissions without allow gets allow created, deny untouched', { skip: SKIP_SH }, () => {
  const h = home();
  try {
    write(h, '{"permissions":{"deny":["X"]}}');
    assert.strictEqual(sh(h).status, 0);
    const out = JSON.parse(fs.readFileSync(file(h), 'utf8'));
    assert.deepStrictEqual(out.permissions, { deny: ['X'], allow: WANT });
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('invalid JSON exits 2 and leaves the file unchanged, no backup', { skip: SKIP_SH }, () => {
  const h = home();
  try {
    write(h, '{ not json');
    const r = sh(h);
    assert.strictEqual(r.status, 2);
    assert.strictEqual(fs.readFileSync(file(h), 'utf8'), '{ not json');
    assert.deepStrictEqual(baks(h), []);
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('--dry-run prints the entries and writes nothing', { skip: SKIP_SH }, () => {
  const h = home();
  try {
    let r = sh(h, '--dry-run');
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(r.stdout.trim().endsWith(`added: ${WANT.length}`));
    assert.ok(!fs.existsSync(file(h)));
    write(h, '{"permissions":{"allow":["Custom"]}}');
    r = sh(h, '--dry-run');
    assert.strictEqual(fs.readFileSync(file(h), 'utf8'), '{"permissions":{"allow":["Custom"]}}');
    assert.deepStrictEqual(baks(h), []);
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('ps1: an existing entry differing only in case is not treated as present', { skip: !HAS_PWSH }, () => {
  const h = home();
  try {
    write(h, '{"permissions":{"allow":["read"]}}');
    const r = ps(h);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(r.stdout.split('\n').map((l) => l.trim()).includes('Read'));
    const out = JSON.parse(fs.readFileSync(file(h), 'utf8'));
    assert.ok(out.permissions.allow.includes('read') && out.permissions.allow.includes('Read'));
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});
