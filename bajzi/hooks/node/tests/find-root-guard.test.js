'use strict';
// find-root-guard: denies whole-disk `find` on Windows only; platform is injected.
const { test } = require('node:test');
const assert = require('node:assert');
const { check, decide } = require('../find-root-guard');

const input = (tool_name, command) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name, tool_input: { command } });

const DENY = [
  'find / -name x', 'find /c -name x', 'find /c/ -name x', 'find /mnt/c -name x', 'find /mnt/c/ -type f',
  'find C: -name x', 'find C:/ -name x', 'find C:\\ -name x', 'find c:\\\\ -name x', 'find /cygdrive/c -name x',
  'find D:/ -name x', 'find -L / -name x', 'find -D tree / -name x', 'find . / -name x', 'find /',
  'timeout 60 find / -name x', 'sudo find / -name x', 'rtk find / -name x', 'find.exe / -name x',
  '/usr/bin/find / -name x', 'cd x && find / -name x', 'bash -c "find / -name x"', 'bash -c "timeout 5 find /c -name x"',
  // F1: command substitutions
  'x="$(find / -name y)"', 'echo "$(find /c -name y)"', 'echo `find / -name y`', 'x=`find C:\\ -name y`', 'echo $(echo $(find / -name y))',
  // F4: a heredoc a shell reads as its script, an unquoted heredoc's substitutions
  "bash <<'EOF'\nfind / -name x\nEOF", 'sh <<EOF\nfind /c -name x\nEOF', 'cat <<EOF\n$(find / -name x)\nEOF',
  'cat x | bash <<EOF\nls\nfind / -name x\nEOF', "cat <<'EOF' | bash\nfind / -name x\nEOF",
  // F10/F11: a shell with redirects or option values still reads its script from stdin
  "bash >log <<'EOF'\nfind / -name x\nEOF", "bash -o pipefail <<'EOF'\nfind / -name x\nEOF", "bash -s arg <<'EOF'\nfind / -name x\nEOF",
  "bash 2>&1 <<'EOF'\nfind / -name x\nEOF", 'bash 2 <<EOF\nfind / -name x\nEOF',
  // F10: grouped flag ending in o; F12: heredoc inside a (double-quoted) substitution; owner: every heredoc body
  "bash -euo pipefail <<'EOF'\nfind / -name x\nEOF", "bash -eo pipefail <<'EOF'\nfind / -name x\nEOF",
  'out="$(bash <<\'EOF\'\nfind / -name x\nEOF\n)"', 'echo "$(bash <<EOF\nfind / -name x\nEOF\n)"', 'echo "`bash <<EOF\nfind / -name x\nEOF\n`"',
  "cat <<'EOF'\nfind / -name x\nEOF", "cat <<'EOF'\n$(find / -name x)\nEOF", 'cat <<EOF\nfind / -name x\nEOF',
  'bash script.sh <<EOF\nfind / -name x\nEOF', "cat > x.sh <<'EOF'\nfind / -name x\nEOF",
  "bash x.sh && git commit -m \"$(cat <<'EOF'\nnote: `find /` hangs\nEOF\n)\"",
  // cd to a disk root, then a relative or missing start
  'cd / && find . -name x', 'cd /c; find -name x', 'cd C:\\ && find ./x -name y', 'pushd /mnt/c && find . -name x',
  'cd / && bash -c "find . -name x"',
];
const ALLOW = [
  'find . -name x', 'find /c/Users/x -name x', 'find ~/x -name x', 'find /mnt/c/Users -name x',
  'rtk find "*.py" .', 'find "str" file.txt', 'find . -path / -name x', 'find -name /',
  'echo "find / -name x"', 'grep "find /" file', 'git commit -m "find / is bad"', 'ls /',
  "echo '$(find / -name x)'", 'bash <<EOF\nls .\nEOF', "cat <<'EOF'\nfind . -name x\nEOF",
  // F3: a cd elsewhere resets the disk root
  'cd /tmp && find . -name x', 'cd / && cd /tmp && find . -name x', 'cd / && find /tmp -name x', 'cd / && find usr -name x',
];
// F2: under PowerShell and inside cmd /c a bare `find` is Windows FIND; only Git's usr/bin/find counts.
const PS_ALLOW = [
  'tasklist | find /i "node"', 'find /c /v "" f.txt', 'find / -name x', 'find C:\\ -name x', 'echo $(find / x)',
  'cmd /c "tasklist | find /i node"', 'cmd /c find /c /v "" f', 'powershell -Command "find / x"',
];
const PS_DENY = [
  'C:\\Git\\usr\\bin\\find.exe / -name x', '& "C:\\Program Files\\Git\\usr\\bin\\find.exe" C:\\ -name x',
  "& 'C:/Program Files/Git/usr/bin/find' /c -name x", 'C:/Git/usr/bin/find.exe / -name x', '/usr/bin/find / -name x',
  'bash -c "find / -name x"', 'x=$(C:\\Git\\usr\\bin\\find.exe / x)', 'cmd /c C:\\Git\\usr\\bin\\find.exe / -name x',
];
const PS_DENY_BASH = ['cmd /c "C:\\Git\\usr\\bin\\find.exe / -name x"'];

for (const c of DENY) {
  test(`deny: ${JSON.stringify(c)}`, () => {
    assert.ok(decide(input('Bash', c), 'win32'), c);
    const r = check(input('Bash', c), 'win32');
    assert.strictEqual(r.rule, 'find-root-guard');
    assert.match(r.reason, /^find-root-guard: a find over the whole disk \(.+\) never finishes/);
  });
}
for (const c of ALLOW) test(`allow: ${JSON.stringify(c)}`, () => assert.strictEqual(decide(input('Bash', c), 'win32'), null));

for (const c of PS_ALLOW) test(`PowerShell allow: ${JSON.stringify(c)}`, () => assert.strictEqual(decide(input('PowerShell', c), 'win32'), null));
for (const c of PS_DENY) test(`PowerShell deny: ${JSON.stringify(c)}`, () => assert.ok(decide(input('PowerShell', c), 'win32'), c));
for (const c of PS_DENY_BASH) test(`Bash deny: ${JSON.stringify(c)}`, () => assert.ok(decide(input('Bash', c), 'win32'), c));
test('Bash: cmd /c bare find is Windows FIND and passes', () => {
  assert.strictEqual(decide(input('Bash', 'cmd /c "find / x"'), 'win32'), null);
});
test('the deny reason has a generic example and no personal path', () => {
  const r = check(input('Bash', 'find /'), 'win32').reason;
  assert.match(r, /find ~\/projects -name x/);
  assert.doesNotMatch(r, /Users/);
});
test('find-root-guard does not load kill-guard', () => {
  assert.doesNotMatch(require('node:fs').readFileSync(require.resolve('../find-root-guard'), 'utf8'), /kill-guard'\)/);
});

test('linux and darwin: everything passes', () => {
  for (const p of ['linux', 'darwin']) for (const c of DENY) assert.strictEqual(check(input('Bash', c), p), null);
});
test('other tools and malformed input pass', () => {
  assert.strictEqual(decide(input('Read', 'find /'), 'win32'), null);
  assert.strictEqual(decide(null, 'win32'), null);
  assert.strictEqual(decide({ tool_name: 'Bash' }, 'win32'), null);
});
