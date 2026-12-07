'use strict';
// writer-guard.js: only the session started in the bajzi repo's main checkout may edit bajzi files.
// Fake repos in tmp dirs: a main checkout has a real `.git` dir, a linked worktree a `.git` file.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { NODE_DIR, tmpDir, runScript } = require('./helpers');
const { check, notice } = require('../writer-guard');

const SCRIPT = path.join(NODE_DIR, 'writer-guard.js');
const HOME = tmpDir('bajzi-wgh-');
const opts = { home: HOME, projectDir: '' };   // '' = no CLAUDE_PROJECT_DIR: the start directory is cwd

function tree(root, name = 'bajzi-plugins') {
  fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'bajzi', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name, plugins: [] }));
  return root;
}
function mainRepo(name) {
  const m = tree(path.join(tmpDir('bajzi-wgm-'), 'bajzi-plugins-dev'), name);
  fs.mkdirSync(path.join(m, '.git'));
  return m;
}
function worktree(main, n = 'wt1') {
  const w = tree(path.join(tmpDir('bajzi-wgw-'), n));
  const gd = path.join(main, '.git', 'worktrees', n);
  fs.mkdirSync(gd, { recursive: true });
  fs.writeFileSync(path.join(w, '.git'), `gitdir: ${gd.replace(/\\/g, '/')}\r\n`);
  return w;
}
const edit = (cwd, file, tool = 'Edit') => ({
  hook_event_name: 'PreToolUse', tool_name: tool, cwd,
  tool_input: tool === 'NotebookEdit' ? { notebook_path: file } : { file_path: file, content: 'x' },
});
const isDeny = d => assert.ok(d && d.kind === 'deny' && d.rule === 'bajzi-writer', JSON.stringify(d));

test('the owner edits a file in its own tree: allow, every covered tool', () => {
  const m = mainRepo();
  for (const t of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
    assert.strictEqual(check(edit(m, path.join(m, 'bajzi', 'hooks', 'x.js'), t), opts), null, t);
  }
  assert.strictEqual(check(edit(path.join(m, 'bajzi'), path.join(m, 'README.md')), opts), null);   // cwd a subdir
});

test('the owner edits its own linked worktree: allow', () => {
  const m = mainRepo();
  const w = worktree(m);
  assert.strictEqual(check(edit(m, path.join(w, 'bajzi', 'x.js')), opts), null);
});

test('a foreign session edits a repo file: deny, the reason names main(R) and the inbox', () => {
  const m = mainRepo();
  for (const t of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
    const d = check(edit(tmpDir('bajzi-wgf-'), path.join(m, 'bajzi', 'hooks', 'x.js'), t), opts);
    isDeny(d);
    assert.ok(d.reason.startsWith(`bajzi plugin changes are made only by a session started in ${m} (the bajzi repo main checkout). Send the request with SendMessage to that session, or write it to ${path.join(m, 'runtime', 'requests')}`), d.reason);
    assert.match(d.reason, /<YYYY-MM-DD>-<topic>\.md\.$/);
  }
  // A file in the foreign session's linked worktree names the MAIN checkout, not the worktree.
  const w = worktree(m);
  const d = check(edit(tmpDir('bajzi-wgf-'), path.join(w, 'bajzi', 'x.js')), opts);
  isDeny(d);
  assert.ok(d.reason.includes(`started in ${m} `), d.reason);
});

test('a session whose cwd is a linked worktree edits that worktree: deny', () => {
  const m = mainRepo();
  const w = worktree(m);
  isDeny(check(edit(w, path.join(w, 'bajzi', 'x.js')), opts));
  isDeny(check(edit(w, path.join(w, 'runtime', 'requests', 'x.md')), opts));   // the inbox is main(R)'s only
  isDeny(check(edit(w, path.join(m, 'bajzi', 'x.js')), opts));
});

test('a bajzi tree that is not a main checkout (no .git, a non-worktree .git file) has no owner: deny', () => {
  const copy = tree(path.join(tmpDir('bajzi-wgc-'), 'bajzi-copy'));
  const d = check(edit(copy, path.join(copy, 'bajzi', 'x.js')), opts);
  isDeny(d);
  assert.ok(!d.reason.includes('started in'), d.reason);   // no session can own it: do not send the user to one
  assert.ok(d.reason.includes(copy), d.reason);
  const sub = tree(path.join(tmpDir('bajzi-wgc-'), 'bajzi-sub'));
  fs.writeFileSync(path.join(sub, '.git'), 'gitdir: ../.git/modules/bajzi\n');
  isDeny(check(edit(sub, path.join(sub, 'bajzi', 'x.js')), opts));
});

test('the owner is the session START directory (projectDir), not the current cwd', () => {
  const m = mainRepo();
  const w = worktree(m);
  // Started in main(R), cwd moved into its own linked worktree: may edit that worktree.
  assert.strictEqual(check(edit(w, path.join(w, 'bajzi', 'x.js')), { home: HOME, projectDir: m }), null);
  // Started elsewhere, cwd moved into main(R): denied.
  isDeny(check(edit(m, path.join(m, 'bajzi', 'x.js')), { home: HOME, projectDir: tmpDir('bajzi-wgf-') }));
});

test('a separate-git-dir bajzi checkout (gitdir file, not a worktree): deny, no pointer to an owner session', () => {
  const sep = tree(path.join(tmpDir('bajzi-wgs-'), 'bajzi-sep'));
  fs.writeFileSync(path.join(sep, '.git'), `gitdir: ${tmpDir('bajzi-wgg-').replace(/\\/g, '/')}\n`);
  const d = check(edit(sep, path.join(sep, 'bajzi', 'x.js')), opts);
  isDeny(d);
  assert.ok(!d.reason.includes('started in'), d.reason);
});

test('a session in another bajzi main checkout is not the owner of this one: deny', () => {
  const m = mainRepo();
  const other = mainRepo();
  isDeny(check(edit(other, path.join(m, 'bajzi', 'x.js')), opts));
});

test('a foreign session writes main(R)/runtime/requests/: allow; anything else under runtime/: deny', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  assert.strictEqual(check(edit(cwd, path.join(m, 'runtime', 'requests', 'x.md')), opts), null);
  assert.strictEqual(check(edit(cwd, path.join(m, 'runtime', 'requests', 'done', 'x.md')), opts), null);
  isDeny(check(edit(cwd, path.join(m, 'runtime', 'HANDOFF.md')), opts));
  isDeny(check(edit(cwd, path.join(m, 'runtime', 'requests-x', 'a.md')), opts));
  isDeny(check(edit(cwd, path.join(m, 'runtime', 'requests', '..', '..', 'bajzi', 'x.js')), opts));   // .. escapes
});

test('installed copies (plugin cache, marketplace clone): deny, the owner included', () => {
  const m = mainRepo();
  const cache = path.join(HOME, '.claude', 'plugins', 'cache', 'bajzi-plugins', 'bajzi', '1.11.0', 'hooks', 'x.js');
  const clone = tree(path.join(HOME, '.claude', 'plugins', 'marketplaces', 'bajzi-plugins'));
  fs.mkdirSync(path.join(clone, '.git'), { recursive: true });   // the clone is itself a main checkout
  for (const cwd of [m, tmpDir('bajzi-wgf-'), clone]) {
    for (const f of [cache, path.join(clone, 'bajzi', 'x.js')]) {
      const d = check(edit(cwd, f), opts);
      isDeny(d);
      assert.strictEqual(d.reason, "Installed bajzi copies change only through a release and `claude plugin update`. Send the request to the session started in the bajzi repo main checkout.");
      assert.doesNotMatch(d.reason, /CLAUDE.md/);
    }
  }
  // A sibling whose name merely starts with bajzi-plugins is not the installed copy.
  const sib = path.join(HOME, '.claude', 'plugins', 'cache', 'bajzi-plugins-other', 'x.js');
  assert.strictEqual(check(edit(m, sib), opts), null);
});

test('a non-bajzi path, and an uncovered tool: allow', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  assert.strictEqual(check(edit(cwd, path.join(cwd, 'a.js')), opts), null);
  assert.strictEqual(check(edit(m, path.join(cwd, 'a.js')), opts), null);
  assert.strictEqual(check({ tool_name: 'Read', cwd, tool_input: { file_path: path.join(m, 'bajzi', 'x.js') } }, opts), null);
});

test('a relative file_path is resolved against cwd', () => {
  const m = mainRepo();
  const cwd = path.join(tmpDir('bajzi-wgf-'), 'a');
  fs.mkdirSync(cwd);
  const rel = path.relative(cwd, path.join(m, 'bajzi', 'x.js'));
  assert.ok(!path.isAbsolute(rel));
  isDeny(check(edit(cwd, rel), opts));
  assert.strictEqual(check(edit(m, path.join('bajzi', 'x.js')), opts), null);   // the owner, relative
});

test('a repo whose marketplace.json name is not bajzi-plugins: allow', () => {
  const m = mainRepo('someone-else');
  assert.strictEqual(check(edit(tmpDir('bajzi-wgf-'), path.join(m, 'bajzi', 'x.js')), opts), null);
});

test('a non-bajzi marketplace nested inside a bajzi tree does not hide it: the walk goes on up', () => {
  const m = mainRepo();
  const inner = tree(path.join(m, 'fixtures', 'other'), 'other-market');
  isDeny(check(edit(tmpDir('bajzi-wgf-'), path.join(inner, 'x.js')), opts));
});

test('win32 compares paths case-insensitively with either separator (injected platform)', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  const up = s => s.replace(/plugins/g, 'PLUGINS').replace(/\.claude/g, '.Claude');
  const cache = up(path.join(HOME, '.claude', 'plugins', 'cache', 'bajzi-plugins', 'x.js')).replace(/\\/g, '/');
  isDeny(check(edit(cwd, cache), { home: HOME, platform: 'win32' }));
  assert.strictEqual(check(edit(cwd, cache), { home: HOME, platform: 'linux' }), null);
  // The inbox below main(R), spelled in another case.
  const inbox = path.join(m, 'RUNTIME', 'Requests', 'x.md');
  assert.strictEqual(check(edit(cwd, inbox), { home: HOME, platform: 'win32' }), null);
  isDeny(check(edit(cwd, inbox), { home: HOME, platform: 'linux' }));
});

test('fail open: garbage, null, non-object input, a missing cwd or target, an unreadable marketplace.json', () => {
  const m = mainRepo();
  const f = path.join(m, 'bajzi', 'x.js');
  for (const bad of [null, undefined, 'x', 42, [], {}, { tool_name: 'Edit' }, { tool_name: 'Edit', tool_input: null, cwd: m },
    { tool_name: 'Edit', tool_input: 'x', cwd: m }, { tool_name: 'Edit', tool_input: { file_path: 7 }, cwd: m },
    { tool_name: 'Edit', tool_input: { file_path: '' }, cwd: m }, { tool_name: 'NotebookEdit', tool_input: { file_path: f }, cwd: m },
    { tool_name: 'Edit', tool_input: { file_path: f } }, { tool_name: 'Edit', tool_input: { file_path: f }, cwd: 5 },
    { tool_name: 'Edit', tool_input: { file_path: f }, cwd: '' }]) {
    assert.strictEqual(check(bad, opts), null, JSON.stringify(bad));
  }
  const dir = mainRepo();   // marketplace.json is a directory: unreadable
  fs.rmSync(path.join(dir, '.claude-plugin', 'marketplace.json'));
  fs.mkdirSync(path.join(dir, '.claude-plugin', 'marketplace.json'));
  assert.strictEqual(check(edit(tmpDir('bajzi-wgf-'), path.join(dir, 'bajzi', 'x.js')), opts), null);
  const junk = mainRepo();   // not JSON
  fs.writeFileSync(path.join(junk, '.claude-plugin', 'marketplace.json'), '{nope');
  assert.strictEqual(check(edit(tmpDir('bajzi-wgf-'), path.join(junk, 'bajzi', 'x.js')), opts), null);
  const nul = mainRepo();   // JSON null
  fs.writeFileSync(path.join(nul, '.claude-plugin', 'marketplace.json'), 'null');
  assert.strictEqual(check(edit(tmpDir('bajzi-wgf-'), path.join(nul, 'bajzi', 'x.js')), opts), null);
});

test('CLI: the standalone PreToolUse hook denies a foreign edit, allows the owner, survives bad stdin', () => {
  const m = mainRepo();
  const f = path.join(m, 'bajzi', 'x.js');
  const r = runScript(SCRIPT, JSON.stringify(edit(tmpDir('bajzi-wgf-'), f)));
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stderr, '');
  const o = JSON.parse(r.stdout).hookSpecificOutput;
  assert.strictEqual(o.permissionDecision, 'deny');
  assert.ok(o.permissionDecisionReason.startsWith(`[bajzi:bajzi-writer] bajzi plugin changes are made only by a session started in ${m} `));
  assert.strictEqual(runScript(SCRIPT, JSON.stringify(edit(m, f))).stdout, '');
  // CLAUDE_PROJECT_DIR (the start directory) wins over cwd in the real hook process.
  assert.strictEqual(runScript(SCRIPT, JSON.stringify(edit(tmpDir('bajzi-wgf-'), f)), { CLAUDE_PROJECT_DIR: m }).stdout, '');
  assert.strictEqual(JSON.parse(runScript(SCRIPT, JSON.stringify(edit(m, f)), { CLAUDE_PROJECT_DIR: tmpDir('bajzi-wgf-') }).stdout).hookSpecificOutput.permissionDecision, 'deny');
  for (const stdin of ['', 'not json', '[]', '{"tool_name":"Edit","tool_input":null}']) {
    const b = runScript(SCRIPT, stdin);
    assert.deepStrictEqual([b.code, b.stdout, b.stderr], [0, '', ''], stdin);
  }
});

// Bash/PowerShell: the writes a command spells out, judged like an Edit of the same path.
const sh = (cwd, command, tool = 'Bash') => ({ hook_event_name: 'PreToolUse', tool_name: tool, cwd, tool_input: { command } });
const X = (m, ...p) => path.join(m, 'bajzi', 'x.js', ...p);
// the deny equals the Edit deny of the same file
const sameAsEdit = (d, cwd, file, o = opts) => assert.strictEqual(d.reason, check(edit(cwd, file), o).reason);

test('a foreign session writes a repo file through Bash: deny, the reason is the Edit reason', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  const f = X(m);
  for (const c of [`sed -i s/a/b/ ${f}`, `echo x > ${f}`, `echo x | tee ${f}`, `rm ${f}`, `rm -rf ${m}`, `mv ${f} /tmp/`, `cp /tmp/y ${f}`,
    `cp -t ${m}/bajzi /tmp/y`, `perl -pi -e s/a/b/ ${f}`, `cat /tmp/y >> ${f}`]) {
    const d = check(sh(cwd, c), opts);
    isDeny(d);
    sameAsEdit(d, cwd, X(m));
  }
  // relative, cwd inside the tree (started elsewhere: CLAUDE_PROJECT_DIR is the start dir)
  const rel = { home: HOME, projectDir: cwd };
  const d = check(sh(m, 'sed -i s/a/b/ bajzi/x.js'), rel);
  isDeny(d);
  sameAsEdit(d, m, X(m), rel);
  // an installed copy: the HOME forms, the installed-copy reason
  const inst = path.join(HOME, '.claude', 'plugins', 'marketplaces', 'bajzi-plugins', 'x');
  for (const c of [`echo x > ~/.claude/plugins/marketplaces/bajzi-plugins/x`, `sed -i s/a/b/ $HOME/.claude/plugins/marketplaces/bajzi-plugins/x`,
    'echo x > $env:USERPROFILE/.claude/plugins/marketplaces/bajzi-plugins/x']) {
    const dd = check(sh(cwd, c, c.includes('env:') ? 'PowerShell' : 'Bash'), opts);
    isDeny(dd);
    assert.strictEqual(dd.reason, check(edit(cwd, inst), opts).reason, c);
  }
  for (const t of ['Bash', 'PowerShell']) assert.strictEqual(check(sh(cwd, `Set-Content -Path ${f} -Value x`, t), opts).reason, check(edit(cwd, f), opts).reason, t);
});

test('a cd inside the command moves the base of a relative target: deny', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  for (const c of [`cd ${m} && sed -i s/a/b/ bajzi/x.js`, `cd ${m}; echo x > x.js`, `pushd ${m}/bajzi\nsed -i s/a/b/ x.js`, `Set-Location ${m}; Set-Content x.js x`]) {
    sameAsEdit(check(sh(cwd, c, c.startsWith('Set') ? 'PowerShell' : 'Bash'), opts), cwd, X(m));
  }
});

test('a foreign session only reads a repo, or writes elsewhere: allow', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  for (const c of [`cat ${X(m)}`, `grep -r foo ${m}`, 'echo x > /tmp/y', `git -C ${m} log`, `cp ${X(m)} /tmp/y`, `cp -r ${m} /tmp/bk`, `ln -s ${m}/x /tmp/l`,
    `cd ${m} && cat x.js`, `echo x > ${path.join(m, 'runtime', 'requests', '2026-01-01-x.md')}`, `cat ${X(m)} > /tmp/y`, `cat ${X(m)} | tee /tmp/y`,
    'cd', 'cd - && echo x > x.js', `rm /tmp/y /tmp/z`,
    // a verb as a search word or operand of a read
    `grep -rn install ${m}`, `grep -rn del ${m}/bajzi`, `cd ${m} && grep -rn rm .`, `grep -rn copy ${HOME}/.claude/plugins/marketplaces/bajzi-plugins`,
    // cp -T is no destination option; PowerShell -Destination names the destination
    `Copy-Item -Destination /tmp/y -Path ${X(m)}`]) {
    assert.strictEqual(check(sh(cwd, c), opts), null, c);
  }
  // a non-string command
  assert.strictEqual(check({ tool_name: 'Bash', cwd, tool_input: { command: 7 } }, opts), null);
  assert.strictEqual(check({ tool_name: 'Bash', cwd, tool_input: { command: '' } }, opts), null);
});

test('a continuation line, cp -T and PowerShell -Destination: judged like the same write on one line', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  for (const [c, t] of [[`sed -i s/a/b/ \\\n${X(m)}`, 'Bash'], [`echo x | tee \\\n${X(m)}`, 'Bash'], [`echo x > \\\n${X(m)}`, 'Bash'],
    [`cp -T /tmp/y ${X(m)}`, 'Bash'], [`Copy-Item -Destination ${X(m)} -Path /tmp/y`, 'PowerShell'], [`sudo rm ${X(m)}`, 'Bash'], [`ls | xargs rm ${X(m)}`, 'Bash']]) {
    sameAsEdit(check(sh(cwd, c, t), opts), cwd, X(m));
  }
});

test('rm/cp behind assignments, prefix commands with operands, if/!, and find -exec: deny, the Edit reason', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  for (const c of [`sudo -u x rm ${X(m)}`, `FOO=1 rm ${X(m)}`, `env FOO=1 rm ${X(m)}`, `if rm ${X(m)}; then :; fi`, `! rm ${X(m)}`,
    `timeout 5 rm ${X(m)}`, `nice rm ${X(m)}`, `nice -n 5 rm ${X(m)}`, `ls | xargs -n 1 rm ${X(m)}`, `while rm ${X(m)}; do :; done`,
    `find /tmp -exec cp /tmp/y ${X(m)} \\;`, `find ${m}/bajzi -exec rm {} +`, `find ${m} -name x -execdir rm '{}' \\;`,
    `find -L ${m}/bajzi -exec rm {} +`, `find ${m}/bajzi -exec sed -i s/a/b/ {} +`, `find ${m}/bajzi -exec tee {} \\;`, `sudo -u x sed -i s/a/b/ ${X(m)}`,
    `echo x | sudo tee ${X(m)}`, `echo x | sudo -u y tee -a ${X(m)}`]) {
    sameAsEdit(check(sh(cwd, c), opts), cwd, X(m));
  }
});

test('reads of the tree behind the same prefixes stay allowed', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  for (const c of [`grep -rn rm ${m}`, `cat ${X(m)}`, `ls ${m}`, `cd ${m} && git status`, `git -C ${m} log`, `git -C ${m} diff`, `cd ${m} && npm install`,
    `sudo -u x cat ${X(m)}`, `FOO=1 grep rm ${m}`, `if grep -q rm ${X(m)}; then :; fi`, `timeout 5 ls ${m}`, `find ${m} -exec grep rm {} +`,
    `find ${m} -exec cp {} /tmp/bk \\;`, `find /tmp -exec rm {} +`, `xargs -n 1 grep install < /tmp/l`, `time npm install`]) {
    assert.strictEqual(check(sh(cwd, c), opts), null, c);
  }
  // a foreign session sitting inside the tree: find elsewhere stays allowed
  assert.strictEqual(check(sh(m, 'find /tmp -exec rm {} +'), { home: HOME, projectDir: cwd }), null);
});

test('the installed-copy dir itself is refused to every session (rm -rf, mv)', () => {
  const m = mainRepo();
  const dir = path.join(HOME, '.claude', 'plugins', 'cache', 'bajzi-plugins');
  for (const cwd of [tmpDir('bajzi-wgf-'), m]) {
    for (const c of ['rm -rf ~/.claude/plugins/cache/bajzi-plugins', `mv ${dir}/ /tmp/gone`]) {
      const d = check(sh(cwd, c), { home: HOME, projectDir: m });
      isDeny(d);
      assert.strictEqual(d.reason, check(edit(cwd, path.join(dir, 'x')), opts).reason, c);
    }
  }
});

test('win32 only: the Git-Bash drive form of an installed copy is refused', { skip: process.platform !== 'win32' }, () => {
  const home = HOME.replace(/^([a-zA-Z]):/, '/$1').replace(/\\/g, '/');
  const d = check(sh(tmpDir('bajzi-wgf-'), `echo x > ${home}/.claude/plugins/marketplaces/bajzi-plugins/x`), opts);
  isDeny(d);
  assert.strictEqual(d.reason, check(edit(tmpDir('bajzi-wgf-'), path.join(HOME, '.claude', 'plugins', 'marketplaces', 'bajzi-plugins', 'x')), opts).reason);
});

test('the maintainer session writes its own tree through Bash: allow', () => {
  const m = mainRepo();
  for (const cwd of [m, tmpDir('bajzi-wgf-')]) {
    assert.strictEqual(check(sh(cwd, `sed -i s/a/b/ ${X(m)}`), { home: HOME, projectDir: m }), null);
  }
  assert.strictEqual(check(sh(m, 'sed -i s/a/b/ bajzi/x.js'), opts), null);   // no CLAUDE_PROJECT_DIR: the start dir is cwd
});

test('a heredoc body is data: a commit message naming a redirect into a repo file is allowed', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  assert.strictEqual(check(sh(cwd, `git commit -F - <<'EOF'\nsee > ${X(m)} and rm ${X(m)}\nEOF`), opts), null);
});

test('fail mode: a throwing parser denies only a foreign session command naming a bajzi tree', () => {
  const m = mainRepo();
  const cwd = tmpDir('bajzi-wgf-');
  const boom = () => { throw new Error('parser exploded'); };
  const d = check(sh(cwd, `sed -i s/a/b/ ${X(m)}`), { home: HOME, projectDir: '', parse: boom });
  isDeny(d);
  assert.strictEqual(d.reason, 'writer-guard could not check this command (internal error, logged to ~/.claude/bajzi/hook-errors.log); it touches a bajzi tree, so it is refused. Use Edit/Write, or send the request to the bajzi main checkout session.');
  assert.strictEqual(check(sh(cwd, 'echo x > /tmp/y'), { home: HOME, projectDir: '', parse: boom }), null);
  isDeny(check(sh(cwd, 'rm -rf BAJZI-PLUGINS'), { home: HOME, projectDir: cwd, parse: boom }));   // case-insensitive
  const dcwd = check(sh(path.join(tmpDir('bajzi-wgf-'), 'BAJZI-PLUGINS', 'x'), 'echo x > /tmp/y'), { home: HOME, projectDir: '', parse: boom });
  isDeny(dcwd);   // the cwd names it
  assert.strictEqual(dcwd.reason, d.reason);
  assert.strictEqual(check(sh(m, `sed -i s/a/b/ ${X(m)}`), { home: HOME, projectDir: m, parse: boom }), null);
  assert.strictEqual(check(sh(tmpDir('bajzi-wgf-'), `sed -i s/a/b/ ${X(m)}`), { home: HOME, projectDir: m, parse: boom }), null);   // start dir, not cwd
  assert.match(fs.readFileSync(path.join(HOME, '.claude', 'bajzi', 'hook-errors.log'), 'utf8'), /writer-guard parser exploded/);
  // the file-edit tools keep fail-open null and log nothing for it
  assert.strictEqual(check(edit(cwd, X(m)), { home: HOME, projectDir: '', parse: boom }).kind, 'deny');
});

// notice: the SessionStart inbox count.
function runNotice(stdin, cwd) {
  const home = tmpDir('bajzi-wgnh-');
  const r = spawnSync(process.execPath, [SCRIPT, 'notice'], {
    input: stdin, cwd, encoding: 'utf8', timeout: 15000,
    env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home }),
  });
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
const inbox = (m, files) => {
  const d = path.join(m, 'runtime', 'requests');
  fs.mkdirSync(path.join(d, 'done'), { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(d, f), 'x');
  return d;
};
const MSG = n => `bajzi: ${n} pending plugin change request(s) in runtime/requests/ - handle each, then move it to runtime/requests/done/`;

test('notice: N top-level *.md requests -> the message with N, from cwd or a subdir of the main checkout', () => {
  const m = mainRepo();
  const d = inbox(m, ['2026-10-02-a.md', '2026-10-02-b.md', 'notes.txt']);
  fs.writeFileSync(path.join(d, 'done', 'old.md'), 'x');
  fs.mkdirSync(path.join(d, 'sub.md'));   // a directory does not count
  assert.deepStrictEqual(notice(m), { systemMessage: MSG(2) });
  assert.deepStrictEqual(notice(path.join(m, 'bajzi')), { systemMessage: MSG(2) });
  const r = runNotice(JSON.stringify({ hook_event_name: 'SessionStart', cwd: m }), tmpDir('bajzi-wgn-'));
  assert.deepStrictEqual([r.code, r.stderr], [0, '']);
  assert.deepStrictEqual(JSON.parse(r.stdout), { systemMessage: MSG(2) });
  // No cwd field: falls back to the process cwd.
  assert.deepStrictEqual(JSON.parse(runNotice('{"hook_event_name":"SessionStart"}', m).stdout), { systemMessage: MSG(2) });
});

test('notice: silent with only done/, no inbox, a worktree, a non-bajzi cwd, or garbage stdin', () => {
  const m = mainRepo();
  assert.strictEqual(notice(m), null);   // no inbox
  const d = inbox(m, []);
  fs.writeFileSync(path.join(d, 'done', 'old.md'), 'x');
  assert.strictEqual(notice(m), null);   // only done/
  const w = worktree(m);
  inbox(w, ['x.md']);
  assert.strictEqual(notice(w), null);   // a linked worktree is not the owner
  const other = tmpDir('bajzi-wgn-');
  assert.strictEqual(notice(other), null);
  for (const stdin of [JSON.stringify({ cwd: other }), '', 'not json', '[]', 'null']) {
    const r = runNotice(stdin, other);
    assert.deepStrictEqual([r.code, r.stdout, r.stderr], [0, '', ''], stdin);
  }
});

test('a tree with no main checkout: foreign deny names no dead end; its inbox write stays allowed', () => {
  const t = tree(path.join(tmpDir('bajzi-wgu-'), 'orphan'));
  const d = check(edit(tmpDir('bajzi-wgx-'), path.join(t, 'bajzi', 'x.js')), opts);
  isDeny(d);
  assert.ok(!/runtime[\\/]requests/.test(d.reason) && !/Edit the real/.test(d.reason), d.reason);
  assert.strictEqual(check(edit(tmpDir('bajzi-wgx-'), path.join(t, 'runtime', 'requests', '2026-10-02-x.md')), opts), null);
});
