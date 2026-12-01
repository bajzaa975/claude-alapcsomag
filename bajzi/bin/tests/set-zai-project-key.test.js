'use strict';
// set-zai-project-key.sh against a fake HOME with dummy keys only; the .ps1 is pinned by text.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const SH = path.join(__dirname, '..', 'set-zai-project-key.sh');
const PS1 = fs.readFileSync(path.join(__dirname, '..', 'set-zai-project-key.ps1'), 'utf8');
const KEY = 'dummyKEY0123456789abcdef';

function run(args, input) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-zk-'));
  const r = spawnSync('bash', [SH, ...args], { input, encoding: 'utf8', env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home }) });
  const dir = path.join(home, '.claude', 'zai-keys');
  return { r, home, dir, files: fs.existsSync(dir) ? fs.readdirSync(dir) : [], cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}
const mode = (p) => fs.statSync(p).mode & 0o777;

test('valid store: content, 0600 file, 0700 dir, key absent from output, undo named', () => {
  const t = run(['proj-1'], KEY + '\n');
  try {
    assert.strictEqual(t.r.status, 0, t.r.stderr);
    const f = path.join(t.dir, 'proj-1.key');
    assert.strictEqual(fs.readFileSync(f, 'utf8'), KEY);
    assert.strictEqual(mode(f), 0o600);
    assert.strictEqual(mode(t.dir), 0o700);
    assert.deepStrictEqual(t.files, ['proj-1.key']);
    assert.ok(t.r.stdout.includes('stored key for proj-1'));
    assert.ok(t.r.stdout.includes('found (key: proj-1)'));
    assert.ok(t.r.stdout.includes('delete ~/.claude/zai-keys/proj-1.key'));
    assert.ok(!(t.r.stdout + t.r.stderr).includes(KEY));
  } finally { t.cleanup(); }
});

test('trailing whitespace and CRLF are trimmed', () => {
  const t = run(['p'], '  ' + KEY + ' \r\n');
  try { assert.strictEqual(fs.readFileSync(path.join(t.dir, 'p.key'), 'utf8'), KEY); } finally { t.cleanup(); }
});

test('invalid names exit 2 before any prompt, write nothing, never echo the argument', () => {
  const keyShaped = 'abcdefghij0123456789ab.abcdefghij12';
  for (const n of ['.hidden', '../x', 'a/b', 'a b', 'x'.repeat(41), '', keyShaped, 'shared']) {
    const t = run([n], KEY + '\n');
    try {
      assert.strictEqual(t.r.status, 2, JSON.stringify(n));
      assert.deepStrictEqual(t.files, [], JSON.stringify(n));
      assert.ok(!(t.r.stdout + t.r.stderr).includes(KEY));
      if (n) assert.ok(!(t.r.stdout + t.r.stderr).includes(n), 'argument echoed');
    } finally { t.cleanup(); }
  }
  const t = run([], KEY + '\n');
  try { assert.strictEqual(t.r.status, 2); assert.deepStrictEqual(t.files, []); } finally { t.cleanup(); }
});

test('bad keys exit 2 and write nothing: short, long, space, non-ASCII, empty', () => {
  for (const k of ['a'.repeat(19), 'a'.repeat(257), 'abcdefghij klmnopqrstu', 'abcdefghij\u00e9klmnopqrstuv', '']) {
    const t = run(['p'], k + '\n');
    try {
      assert.strictEqual(t.r.status, 2, JSON.stringify(k));
      assert.deepStrictEqual(t.files, []);
      if (k.length > 3) assert.ok(!(t.r.stdout + t.r.stderr).includes(k));
    } finally { t.cleanup(); }
  }
});

test('the bash key check has no regex repetition bound above 255 (BSD regex cap)', () => {
  assert.ok(!/\{\d+,\d+\}/.test(fs.readFileSync(SH, 'utf8').split('\n').filter((l) => /\$key =~/.test(l)).join('\n')));
});

test('boundary lengths 20 and 256 are accepted', () => {
  for (const k of ['a'.repeat(20), 'b'.repeat(256)]) {
    const t = run(['p'], k + '\n');
    try { assert.strictEqual(t.r.status, 0, t.r.stderr); } finally { t.cleanup(); }
  }
});

test('re-run replaces the key and leaves no temp file', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-zk-'));
  const env = Object.assign({}, process.env, { HOME: home });
  try {
    for (const k of [KEY, KEY.toUpperCase()]) {
      assert.strictEqual(spawnSync('bash', [SH, 'p'], { input: k + '\n', encoding: 'utf8', env }).status, 0);
    }
    const dir = path.join(home, '.claude', 'zai-keys');
    assert.deepStrictEqual(fs.readdirSync(dir), ['p.key']);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'p.key'), 'utf8'), KEY.toUpperCase());
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('existing wide directory is tightened to 0700', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bajzi-zk-'));
  const dir = path.join(home, '.claude', 'zai-keys');
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 }); fs.chmodSync(dir, 0o755);
  try {
    assert.strictEqual(spawnSync('bash', [SH, 'p'], { input: KEY + '\n', encoding: 'utf8', env: Object.assign({}, process.env, { HOME: home }) }).status, 0);
    assert.strictEqual(mode(dir), 0o700);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('bash script never passes the key to another process', () => {
  const sh = fs.readFileSync(SH, 'utf8');
  assert.match(sh, /read -rs key/);
  assert.ok(!/\$key|\$\{key/.test(sh.split('\n').filter((l) => /\b(echo|curl|ssh|env|xargs)\b/.test(l)).join('\n')));
});

test('ps1 pins: hidden input, name and key rules, ASCII write, ACL before rename, cleanup', () => {
  assert.match(PS1, /Read-Host[^\n]*-AsSecureString/);
  assert.ok(PS1.includes("'^[A-Za-z0-9_-][A-Za-z0-9._-]{0,39}\\z'"));
  assert.ok(PS1.includes('[A-Za-z0-9]{20,}\\.[A-Za-z0-9]{10,}'));
  assert.ok(PS1.includes('[\\x21-\\x7E]{20,256}'));
  assert.match(PS1, /\[IO\.File\]::WriteAllText\([^\n]*Text\.ASCIIEncoding/);
  assert.ok(!/Write-Host|Write-Output|Out-File|Set-Content|Add-Content|Tee-Object|>/.test(PS1), 'no output of or redirection for the key');
  assert.ok(!/\$key\b[^\n]*(Write-|WriteLine|\bexit\b)|(WriteLine|Write-)[^\n]*\$key\b/.test(PS1), 'key never printed');
  assert.match(PS1, /SetAccessRuleProtection\(\$true, \$false\)/);
  assert.match(PS1, /FileSystemAccessRule\(\$me, 'FullControl'/);
  const at = (s) => PS1.indexOf(s);
  const aclSet = at("Fail 'set temp file ACL'"), aclVerify = at("Fail 'verify temp file ACL'"), write = at("Fail 'write temp file'"), rename = at("Fail 'rename'");
  assert.ok(aclSet > 0 && aclSet < aclVerify && aclVerify < write && write < rename, 'ACL set and verified before write and rename');
  assert.ok(!/Move-Item/.test(PS1), 'no non-atomic Move-Item');
  assert.ok(!PS1.includes('[IO.File]::Replace'), 'no Replace: a failed Replace can lose the old key');
  const exists = at('Test-Path -LiteralPath $dest'), prompt = at('Read-Host'), refuse = at('is already stored; delete ~\\.claude\\zai-keys\\$Name.key first, then run again');
  assert.ok(exists > 0 && exists < refuse && refuse < prompt, 'existing key file refused with exit 2 before the prompt');
  assert.match(PS1, /already stored[^\n]*\n\s*exit 2/);
  const tmpLock = at("Fail 'verify temp file ACL'"), move = at('[IO.File]::Move($script:tmp, $dest)');
  assert.ok(tmpLock < move && write < move && move < at('Lock $dest (New-Object'), 'temp -> lock -> verify -> write -> Move -> re-lock');
  const relock = at('Lock $dest (New-Object Security.AccessControl.FileSecurity)'), relockFail = at("Fail 'set key file ACL'"), verifyDest = at("Fail 'verify key file ACL'");
  assert.ok(rename > 0 && rename < relock && relock < relockFail && relockFail < verifyDest, 'dest lock-down re-applied after rename, before the verify');
  assert.ok(PS1.includes("-ceq 'shared'"));
  assert.match(PS1, /Remove-Item -LiteralPath \$script:tmp/);
  assert.match(PS1, /function Fail[\s\S]*exit 1/);
  assert.ok(PS1.includes('stored key for $Name') && PS1.includes('delete ~\\.claude\\zai-keys\\$Name.key'));
  assert.ok(/[\x00-\x7F]*/.test(PS1) && !/[^\x00-\x7F]/.test(PS1), 'script itself is ASCII');
});
