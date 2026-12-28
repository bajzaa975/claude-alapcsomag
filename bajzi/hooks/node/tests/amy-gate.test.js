'use strict';
// amy-gate: a round-3 fix on an Amy stamp proven by the bus server. The gate spawns amy-fetch.js
// synchronously, so the fake bus runs here and the gate runs in a child process (async spawn).
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFile, spawnSync } = require('node:child_process');
const { NODE_DIR, tmpDir } = require('./helpers');

const ID = 'a'.repeat(32);
const ID2 = 'b'.repeat(32);
const TOKEN = 'tok-secret-123';
let next = { status: 200, json: { id: ID, from: 'amy', to: 'p', subject: 'bajzi-authorize round3 s1', body: 'go', ts: 1, authority: 'amy' } };
const seen = [];
const registered = new Map(); // project root -> bus project id the fake bus knows
let rootNext = null; // override for the project-root endpoint: { status, raw, hang }
const server = http.createServer((req, res) => {
  seen.push({ url: req.url, pane: req.headers['x-bus-pane'], token: req.headers['x-bus-token'], origin: req.headers.origin });
  if (req.url.startsWith('/api/bus/agent/project-root')) {
    if (rootNext && rootNext.hang) return;
    res.writeHead(rootNext ? rootNext.status : 200, { 'content-type': 'application/json' });
    return res.end(rootNext && rootNext.raw !== undefined ? rootNext.raw : JSON.stringify((() => { const k = new URL(req.url, 'http://x').searchParams.get('path'); return registered.has(k) ? { registered: true, project: registered.get(k) } : { registered: false }; })()));
  }
  if (next.hang) return;
  res.writeHead(next.status, { 'content-type': 'application/json' });
  res.end(next.raw !== undefined ? next.raw : JSON.stringify(next.json || {}));
});
const listening = new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections(); server.close(); });

const RUNNER = `const g=require(${JSON.stringify(path.join(NODE_DIR, 'amy-gate.js'))});
process.stdout.write(JSON.stringify(g.check(JSON.parse(process.argv[1]))));`;
const fcCmd = (file, id = ID) => `node "/p/lib/findings-cli.js" copy fixer ${file} --amy ${id}`;

function repo({ files = 'src/a.js', finding = 'a plain defect', status = 'open', git = true } = {}) {
  const d = tmpDir('amy-gate-');
  if (git) spawnSync('git', ['init', '-q', d]);
  fs.mkdirSync(path.join(d, 'runtime/findings'), { recursive: true });
  fs.mkdirSync(path.join(d, 'runtime/slices'), { recursive: true });
  fs.writeFileSync(path.join(d, 'runtime/slices/s1.md'), `# Slice · s1\ntier: 1\nfiles: ${files}\nacceptance: x\ntest: none\n`);
  fs.writeFileSync(path.join(d, 'runtime/findings/s1-r2.md'),
    `# Findings · s1 · round 2\nrange: abc..def\nreviewer: opus\nverdict: ${status === 'open' ? 'FINDINGS 1' : 'CLEAN'}\nfiles_reviewed: 1\n\n` +
    `## F1 · major · src/a.js:1\nfinding: ${finding}\nif_unfixed: bad\nwhy_severity: rubric major\ntest: none\nstatus: ${status}\n`);
  return d;
}

async function gate(command, { cwd, env = {}, input } = {}) {
  await listening;
  const base = { ...process.env, CLAUDE_PROJECT_DIR: undefined, ORCH_BUS_URL: `http://127.0.0.1:${server.address().port}`, ORCH_BUS_PANE: 'pane-1', ORCH_BUS_TOKEN: TOKEN };
  const e = { ...base, ...env };
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  const arg = JSON.stringify(input || { tool_name: 'Bash', tool_input: { command }, cwd });
  const t0 = Date.now();
  return new Promise((resolve) => execFile(process.execPath, ['-e', RUNNER, arg], { env: e, timeout: 15000 }, (err, stdout, stderr) => {
    resolve({ res: stdout ? JSON.parse(stdout) : null, ms: Date.now() - t0, err, stderr });
  }));
}
const stamp = (over = {}) => { next = { status: 200, json: { id: ID, from: 'amy', to: 'p', subject: 'bajzi-authorize round3 s1', body: 'BODYTEXT', ts: 1, authority: 'amy', ...over } }; };
const denied = (r, re) => { assert.strictEqual(r.res.kind, 'deny'); assert.strictEqual(r.res.rule, 'amy-gate'); assert.match(r.res.reason, re); assert.ok(!r.res.reason.includes(TOKEN)); assert.ok(!r.res.reason.includes('BODYTEXT')); };

test('allow: valid stamp, right subject, clean slice; the bus gets pane + token and no Origin', async () => {
  stamp(); seen.length = 0;
  const d = repo();
  const r = await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: d });
  assert.strictEqual(r.res, null);
  assert.strictEqual(seen[0].url, `/api/bus/agent/message/${ID}`);
  assert.strictEqual(seen[0].pane, 'pane-1');
  assert.strictEqual(seen[0].token, TOKEN);
  assert.strictEqual(seen[0].origin, undefined);
  assert.ok(!r.stderr.includes(TOKEN));
});

test('copy of the r2 outside runtime/findings (plain or symlinked folder) -> deny, before the bus', async () => {
  stamp(); seen.length = 0;
  const d = repo();
  fs.mkdirSync(path.join(d, 'runtime/tmp'));
  fs.copyFileSync(path.join(d, 'runtime/findings/s1-r2.md'), path.join(d, 'runtime/tmp/s1-r2.md'));
  denied(await gate(fcCmd('runtime/tmp/s1-r2.md'), { cwd: d }), /runtime\/findings folder/);
  fs.symlinkSync(path.join(d, 'runtime/tmp'), path.join(d, 'runtime/findings/link'));
  denied(await gate(fcCmd('runtime/findings/link/s1-r2.md'), { cwd: d }), /runtime\/findings folder/);
  fs.mkdirSync(path.join(d, 'sub/runtime/findings'), { recursive: true });
  fs.copyFileSync(path.join(d, 'runtime/findings/s1-r2.md'), path.join(d, 'sub/runtime/findings/s1-r2.md'));
  denied(await gate(fcCmd('sub/runtime/findings/s1-r2.md'), { cwd: d, env: { CLAUDE_PROJECT_DIR: d } }), /runtime\/findings folder/);
  fs.mkdirSync(path.join(d, 'runtime/out'));
  fs.symlinkSync(path.join(d, 'runtime/findings/s1-r2.md'), path.join(d, 'runtime/out/s1-r2.md'));
  denied(await gate(fcCmd('runtime/out/s1-r2.md'), { cwd: d }), /runtime\/findings folder/);
  assert.strictEqual(seen.length, 0);
});

test('allow: subfolder cwd with ../ path into the project runtime/findings', async () => {
  stamp();
  const d = repo();
  fs.mkdirSync(path.join(d, 'sub'));
  const r = await gate(fcCmd('../runtime/findings/s1-r2.md'), { cwd: path.join(d, 'sub'), env: { CLAUDE_PROJECT_DIR: d } });
  assert.strictEqual(r.res, null);
});

test('allow: quoted path', async () => {
  stamp();
  const r = await gate(fcCmd('"runtime/findings/s1-r2.md"'), { cwd: repo() });
  assert.strictEqual(r.res, null);
});

test('command without --amy -> null, no bus call', async () => {
  seen.length = 0;
  const r = await gate('node "/p/lib/findings-cli.js" copy fixer runtime/findings/s1-r1.md', { cwd: repo() });
  assert.strictEqual(r.res, null);
  assert.strictEqual(seen.length, 0);
});

test('no authority field -> deny', async () => {
  stamp({ authority: undefined });
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo() }), /owner's call/);
});

test('authority other than amy -> deny', async () => {
  stamp({ authority: 'owner' });
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo() }), /owner's call/);
});

test('wrong subject -> deny', async () => {
  stamp({ subject: 'bajzi-authorize round3 s1 please' });
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo() }), /owner's call/);
});

test('subject for another slice -> deny', async () => {
  stamp({ subject: 'bajzi-authorize round3 s2' });
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo() }), /owner's call/);
});

for (const status of [404, 409, 401, 403]) {
  test(`bus status ${status} -> deny`, async () => {
    next = { status, json: { error: 'x' } };
    denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo() }), /owner's call/);
  });
}

test('unparsable JSON -> deny', async () => {
  next = { status: 200, raw: 'not json{' };
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo() }), /unreadable/);
});

test('bus never answers -> deny within ~5 s', async () => {
  next = { hang: true };
  const r = await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo() });
  denied(r, /owner's call/);
  assert.ok(r.ms < 6500, `took ${r.ms} ms`);
});

test('missing env -> deny', async () => {
  stamp();
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo(), env: { ORCH_BUS_TOKEN: undefined } }), /owner's call/);
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo(), env: { ORCH_BUS_URL: undefined } }), /owner's call/);
});

test('replay: id already in the ledger -> deny, no bus call', async () => {
  stamp(); seen.length = 0;
  const d = repo();
  fs.writeFileSync(path.join(d, 'runtime/findings/amy-round3.log'), `2026-01-01T00:00:00Z\ts1\t${ID}\n`);
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: d }), /already used/);
  assert.strictEqual(seen.length, 0);
  stamp({ id: ID2 });
  denied(await gate(fcCmd('runtime/findings/s1-r2.md', ID2), { cwd: d }), /already had its Amy round 3/);
  fs.writeFileSync(path.join(d, 'runtime/findings/amy-round3.log'), `2026-01-01T00:00:00Z\ts9\t${ID}\n`);
  assert.strictEqual((await gate(fcCmd('runtime/findings/s1-r2.md', ID2), { cwd: d })).res, null);
});

test('cwd = a subdirectory: absolute findings path, slice files names .env -> owner only', async () => {
  stamp();
  const d = repo({ files: 'src/a.js, config/.env' });
  fs.mkdirSync(path.join(d, 'sub'));
  const abs = path.join(d, 'runtime/findings/s1-r2.md');
  denied(await gate(fcCmd(abs), { cwd: path.join(d, 'sub'), env: { CLAUDE_PROJECT_DIR: d } }), /^owner only:/);
});

test('cwd = a subdirectory: the ledger at the project root still denies a replay', async () => {
  stamp(); seen.length = 0;
  const d = repo();
  fs.mkdirSync(path.join(d, 'sub'));
  fs.writeFileSync(path.join(d, 'runtime/findings/amy-round3.log'), `2026-01-01T00:00:00Z\ts1\t${ID}\n`);
  denied(await gate(fcCmd('../runtime/findings/s1-r2.md'), { cwd: path.join(d, 'sub'), env: { CLAUDE_PROJECT_DIR: d } }), /already used/);
  assert.strictEqual(seen.length, 0);
});

test('commands that only mention --amy -> null', async () => {
  seen.length = 0;
  const d = repo();
  for (const c of ['grep -rn -- --amy bajzi/', 'git commit -m "document --amy"']) assert.strictEqual((await gate(c, { cwd: d })).res, null);
  assert.strictEqual(seen.length, 0);
});

test('chained or redirected command -> deny', async () => {
  stamp();
  const d = repo();
  const base = fcCmd('runtime/findings/s1-r2.md');
  for (const c of [`${base} && echo hi`, `${base}; id`, `${base} | cat`, `${base} || true`, `${base} $(id)`, `${base} \`id\``, `${base}\nid`, `${base} > x`, `cat < x ${base}`, `echo ${base}`]) {
    denied(await gate(c, { cwd: d }), /owner's call/);
  }
});

test('non-r2 path -> deny', async () => {
  stamp();
  const d = repo();
  for (const f of ['runtime/findings/s1-r1.md', 'runtime/findings/s1-r3.md', 'runtime/findings/s1-r2.fixer.md', 'runtime/findings/s1.md']) {
    denied(await gate(fcCmd(f), { cwd: d }), /owner's call/);
  }
});

test('secret file in the slice files: -> owner only', async () => {
  stamp();
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo({ files: 'src/a.js, config/.env' }) }), /^owner only:/);
});

test('missing slice file skips the files: part', async () => {
  stamp();
  const d = repo();
  fs.rmSync(path.join(d, 'runtime/slices/s1.md'));
  assert.strictEqual((await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: d })).res, null);
});

test('owner-only limits: deploy no longer blocks; money / outside party / deletion do, naming the limit', async () => {
  stamp();
  const run = (finding, status) => gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo({ finding, status }) });
  assert.strictEqual((await run('deploy.sh will Deploy and release to prod')).res, null);
  assert.strictEqual((await run('rm -rf the cache', 'resolved')).res, null);
  denied(await run('it runs RM -RF on x'), /^owner only: .*deletion/);
  denied(await run('then force-push main'), /^owner only: .*deletion/);
  denied(await run('git clean -fd the tree'), /^owner only: .*deletion/);
  denied(await run('the invoice total is wrong'), /^owner only: .*money/);
  denied(await run('calls a webhook'), /^owner only: .*outside party/);
});

test('owner-only limits: webhook in a redact/mask/filter context passes; every send mention still denies', async () => {
  stamp();
  const run = (finding) => gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo({ finding }) });
  for (const t of ['the log filter must redact API keys and webhook URLs', 'mask the webhook URL in error output', 'scrub webhook secrets from the dump',
    'Mask the webhook URL in logs.', 'The hook must redact webhook secrets.', 'remember to scrub webhook tokens'])
    assert.strictEqual((await run(t)).res, null, t);
  for (const t of ['posts to the webhook on failure', 'the webhook gets the payload', 'the webhook receives the data', 'data is sent to the webhook', 'fires the webhook',
    'redact the key, then post to the webhook', 'redact the key and post to the webhook URL', 'redact webhook URLs and fires the webhook',
    'the Stripe webhook URL receives the payload', 'the Stripe webhook secret is compared with plain equality', 'the masked webhook URL still receives the full payload',
    'the hidden webhook URL receives the payload', 'the log filter webhook URL receives the payload',
    'the spam filter webhook URL receives the payload', 'the data filter webhook URL receives the payload', 'the secrets filter webhook URL receives the payload'])
    denied(await run(t), /^owner only: .*outside party/);
});

// ---- sibling repo anchor, subject binds the repo, fail-closed list ----
const HOME_RUN = (d) => ({ cwd: d, env: { CLAUDE_PROJECT_DIR: d } });
const pid = (d) => `proj-${path.basename(d)}`;
const sub4 = (d) => `bajzi-authorize round3 s1 ${pid(d)}`;
const sibling = () => { const h = repo(); const s = repo(); registered.set(fs.realpathSync(s), pid(s)); return { h, s }; };
const sib = (h, s, file = 'runtime/findings/s1-r2.md') => gate(fcCmd(path.join(s, file)), { cwd: h, env: { CLAUDE_PROJECT_DIR: h } });

test('sibling repo registered + 4-word subject -> allow; asks the bus about the repo path', async () => {
  const { h, s } = sibling(); stamp({ subject: sub4(s) }); seen.length = 0;
  assert.strictEqual((await sib(h, s)).res, null);
  assert.ok(seen.some((x) => x.url === `/api/bus/agent/project-root?path=${encodeURIComponent(fs.realpathSync(s))}` && x.token === TOKEN));
});

test('sibling repo + 3-word subject -> deny', async () => {
  const { h, s } = sibling(); stamp();
  denied(await sib(h, s), /owner's call/);
});

test('sibling repo not registered -> deny', async () => {
  const h = repo(); const s = repo(); stamp({ subject: sub4(s) });
  denied(await sib(h, s), /not a registered project/);
});

for (const [name, over] of [['404', { status: 404, raw: '{}' }], ['500', { status: 500, raw: '{}' }], ['bad JSON', { status: 200, raw: 'nope{' }], ['registered not true', { status: 200, raw: '{"registered":"true"}' }], ['timeout', { hang: true }]]) {
  test(`sibling repo, project-root ${name} -> deny`, async () => {
    const { h, s } = sibling(); stamp({ subject: sub4(s) }); rootNext = over;
    try { denied(await sib(h, s), /not a registered project/); } finally { rootNext = null; }
  });
}

test('home repo: 3-word allows without a bus lookup; 4-word needs the right project id from the bus', async () => {
  const d = repo(); registered.set(fs.realpathSync(d), pid(d)); seen.length = 0;
  const run = () => gate(fcCmd('runtime/findings/s1-r2.md'), HOME_RUN(d));
  stamp(); assert.strictEqual((await run()).res, null);
  assert.ok(!seen.some((x) => x.url.includes('project-root')));
  stamp({ subject: sub4(d) }); assert.strictEqual((await run()).res, null);
  stamp({ subject: 'bajzi-authorize round3 s1 other-proj' }); denied(await run(), /another project/);
  stamp({ subject: `bajzi-authorize round3 s1 ${path.basename(d)}` }); denied(await run(), /another project/); // folder name is not the id
  const u = repo(); stamp({ subject: sub4(u) }); // home 4-word, not registered
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), HOME_RUN(u)), /not a registered project/);
});

test('two registered repos with the same folder name: the id minted for one is denied in the other', async () => {
  const mk = (n) => { const par = tmpDir('amy-par-'); const d = path.join(par, 'proj'); fs.renameSync(repo(), d); registered.set(fs.realpathSync(d), `id-${n}`); return d; };
  const h = repo(); const a = mk('a'); const b = mk('b');
  stamp({ subject: 'bajzi-authorize round3 s1 id-a' });
  assert.strictEqual((await sib(h, a)).res, null);
  fs.writeFileSync(path.join(a, 'runtime/findings/amy-round3.log'), `2026-01-01T00:00:00Z\ts1\t${ID}\n`);
  denied(await sib(h, b), /another project/);
  stamp({ subject: 'bajzi-authorize round3 s1 id-b' });
  assert.strictEqual((await sib(h, b)).res, null);
});

test('replay: a sibling-subject id used at home -> denied by subject; same id twice in one repo -> denied', async () => {
  const { h, s } = sibling(); stamp({ subject: sub4(s) });
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), HOME_RUN(h)), /owner's call/);
  fs.writeFileSync(path.join(s, 'runtime/findings/amy-round3.log'), `2026-01-01T00:00:00Z\ts1\t${ID}\n`);
  denied(await sib(h, s), /already used/);
});

test('typed folder != real folder (symlinked folder) -> deny', async () => {
  const d = repo(); stamp();
  fs.renameSync(path.join(d, 'runtime/findings'), path.join(d, 'runtime/real'));
  fs.symlinkSync(path.join(d, 'runtime/real'), path.join(d, 'runtime/findings'));
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), HOME_RUN(d)), /runtime\/findings folder/);
});

test('findings folder not <toplevel>/runtime/findings -> deny', async () => {
  const d = repo(); stamp();
  fs.mkdirSync(path.join(d, 'x/runtime/findings'), { recursive: true });
  fs.copyFileSync(path.join(d, 'runtime/findings/s1-r2.md'), path.join(d, 'x/runtime/findings/s1-r2.md'));
  denied(await gate(fcCmd('x/runtime/findings/s1-r2.md'), HOME_RUN(d)), /runtime\/findings folder/);
});

test('not a git repo / git missing -> deny', async () => {
  stamp();
  const d = repo({ git: false });
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), HOME_RUN(d)), /not in a git repo/);
  const g = repo();
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: g, env: { CLAUDE_PROJECT_DIR: g, PATH: '/nonexistent' } }), /not in a git repo/);
});

test('amy-fetch root: relative or empty path -> exit 1, token never printed', () => {
  const env = { ...process.env, ORCH_BUS_URL: 'http://127.0.0.1:1', ORCH_BUS_PANE: 'p', ORCH_BUS_TOKEN: TOKEN };
  for (const a of [['root', 'rel/path'], ['root', ''], ['root']]) {
    const r = spawnSync(process.execPath, [path.join(NODE_DIR, 'amy-fetch.js'), ...a], { env, encoding: 'utf8' });
    assert.strictEqual(r.status, 1);
    assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
  }
});

test('a throw inside the check -> deny (fail closed)', async () => {
  stamp();
  const r = await gate('', { input: { tool_name: 'Bash', tool_input: { command: fcCmd('runtime/findings/s1-r2.md') }, cwd: { not: 'a path' } } });
  denied(r, /amy-gate error/);
});

test('pre-tool.js runs amy-gate on Bash and denies a bad --amy call', async () => {
  const d = repo();
  const r = await new Promise((resolve) => {
    const p = execFile(process.execPath, [path.join(NODE_DIR, 'pre-tool.js')], { cwd: d, env: { ...process.env, HOME: d, USERPROFILE: d } }, (e, stdout) => resolve(stdout));
    p.stdin.end(JSON.stringify({ session_id: 's', tool_name: 'Bash', tool_input: { command: `${fcCmd('runtime/findings/s1-r2.md')} ; id` }, cwd: d }));
  });
  assert.match(JSON.parse(r).hookSpecificOutput.permissionDecisionReason, /^\[bajzi:amy-gate\]/);
});

// ---- worktree of a registered project: the bus knows only the main checkout ----
const GIT = ['-c', 'user.email=t@t', '-c', 'user.name=t'];
function worktree(main = repo()) {
  spawnSync('git', ['-C', main, ...GIT, 'commit', '-q', '--allow-empty', '-m', 'i']);
  const w = path.join(tmpDir('amy-wt-'), 'wt');
  assert.strictEqual(spawnSync('git', ['-C', main, 'worktree', 'add', '-q', w, '-b', `b${path.basename(w)}${Math.random().toString(36).slice(2)}`]).status, 0);
  fs.mkdirSync(path.join(w, 'runtime/findings'), { recursive: true });
  fs.mkdirSync(path.join(w, 'runtime/slices'), { recursive: true });
  for (const f of ['runtime/findings/s1-r2.md', 'runtime/slices/s1.md']) fs.copyFileSync(path.join(main, f), path.join(w, f));
  return w;
}
const wtRun = (home, w) => gate(fcCmd(path.join(w, 'runtime/findings/s1-r2.md')), { cwd: home, env: { CLAUDE_PROJECT_DIR: home } });

test('worktree of a registered repo + 4-word subject -> allow; the bus is asked about the MAIN path', async () => {
  const m = repo(); registered.set(fs.realpathSync(m), pid(m)); const w = worktree(m);
  stamp({ subject: sub4(m) }); seen.length = 0;
  assert.strictEqual((await wtRun(w, w)).res, null);
  assert.ok(seen.some((x) => x.url === `/api/bus/agent/project-root?path=${encodeURIComponent(fs.realpathSync(m))}`));
  assert.ok(!seen.some((x) => x.url.includes(encodeURIComponent(fs.realpathSync(w)))));
});

test('worktree of an unregistered repo + 4-word subject -> deny', async () => {
  const m = repo(); const w = worktree(m); stamp({ subject: sub4(m) });
  denied(await wtRun(w, w), /not a registered project/);
});

test('worktree + 4-word subject with another project id -> deny', async () => {
  const m = repo(); registered.set(fs.realpathSync(m), pid(m)); const w = worktree(m);
  stamp({ subject: 'bajzi-authorize round3 s1 other-proj' });
  denied(await wtRun(w, w), /another project/);
});

test('3-word subject: home = main repo, findings in its worktree -> allow, no bus lookup', async () => {
  const m = repo(); const w = worktree(m); stamp(); seen.length = 0;
  assert.strictEqual((await wtRun(m, w)).res, null);
  assert.ok(!seen.some((x) => x.url.includes('project-root')));
});

test('3-word subject: home = a worktree, findings in the main repo -> allow', async () => {
  const m = repo(); const w = worktree(m); stamp();
  assert.strictEqual((await wtRun(w, m)).res, null);
});

test('3-word subject: home = an unrelated repo, findings in a worktree of another repo -> deny', async () => {
  const h = repo(); const w = worktree(); stamp();
  denied(await wtRun(h, w), /owner's call/);
});

test('worktree ledger denies a replay in the same worktree, and the id stays used in the main checkout', async () => {
  const m = repo(); registered.set(fs.realpathSync(m), pid(m)); const w = worktree(m);
  stamp({ subject: sub4(m) });
  fs.writeFileSync(path.join(w, 'runtime/findings/amy-round3.log'), `2026-01-01T00:00:00Z\ts1\t${ID}\n`);
  denied(await wtRun(w, w), /already used/);
  denied(await wtRun(m, m), /already used/); // single use across all worktrees of the project
});

test('an id used in the main checkout is denied in a fresh worktree (3-word and 4-word subject)', async () => {
  const m = repo(); registered.set(fs.realpathSync(m), pid(m));
  fs.writeFileSync(path.join(m, 'runtime/findings/amy-round3.log'), `2026-01-01T00:00:00Z\ts1\t${ID}\n`);
  const w = worktree(m);
  stamp(); denied(await wtRun(m, w), /already used/);
  stamp({ subject: sub4(m) }); denied(await wtRun(m, w), /already used/);
});

test('a slice used in one worktree is denied under a new id in another worktree', async () => {
  const m = repo(); const w1 = worktree(m); const w2 = worktree(m); stamp();
  fs.writeFileSync(path.join(w1, 'runtime/findings/amy-round3.log'), `2026-01-01T00:00:00Z\ts1\tother\n`);
  denied(await wtRun(m, w2), /slice already had/);
});


// Owner cards use the same pane-scoped fetch and findings anchor as messages.
const ownerCmd = (file = 'runtime/findings/s1-r2.md') => fcCmd(file).replace('--amy', '--owner');
const roundMarker = 'bajzi-authorize round3 s1';
const twinMarker = 'bajzi-authorize twin s1';
function card(marker = roundMarker, over = {}) {
  return optionCard(`Allow (${marker})`, over);
}
function optionCard(text, over = {}) {
  const title = 'One more round?';
  const c = { id: ID, kind: 'question', status: 'answered', default_taken: false, title, recommended: 'A',
    options: [{ letter: 'A', text: 'Stop' }, { letter: 'B', text }], answered_via: 'drawer',
    answer: `Owner's answer to "${title}": B) ${text}`, ...over };
  next = { status: 200, json: { cards: [c] } };
  return c;
}

test('owner: drawer and telegram allow the exact marked answer, including owner-only findings', async () => {
  const d = repo({ finding: 'invoice payment', files: 'config/.env' });
  for (const answered_via of ['drawer', 'telegram']) {
    card(roundMarker, { answered_via }); seen.length = 0;
    const r = await gate(ownerCmd(), HOME_RUN(d));
    assert.ifError(r.err);
    assert.strictEqual(r.res, null);
    assert.deepStrictEqual(seen, [{ url: '/api/bus/agent/cards', pane: 'pane-1', token: TOKEN, origin: undefined }]);
  }
});

test('owner: the FC close option works only when not recommended', async () => {
  const cwd = repo();
  const base = path.join(cwd, 'runtime/findings/s1-r');
  fs.writeFileSync(`${base}1.md`, fs.readFileSync(`${base}2.md`, 'utf8').replace('round 2', 'round 1').replace('status: open\n', ''));
  fs.writeFileSync(`${base}1.report.md`, 'FIX s1 DONE 0/1\nF1 OUT_OF_SLICE');
  const r = spawnSync(process.execPath, [path.join(NODE_DIR, '../../lib/findings-cli.js'), 'close', 's1'], { cwd, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const option = r.stdout.match(/^owner card option \(do not recommend it\): (.+)$/m);
  assert.ok(option, r.stdout);
  const c = optionCard(option[1]);
  const allowed = await gate(ownerCmd(), HOME_RUN(cwd));
  assert.ifError(allowed.err);
  assert.strictEqual(allowed.res, null);
  c.recommended = 'B';
  denied(await gate(ownerCmd(), HOME_RUN(cwd)), /must not be recommended/);
});

for (const skill of ['review', 'fix']) {
  test(`owner: ${skill} ready option requires a direct, non-defaulted, non-recommended choice`, async () => {
    const md = fs.readFileSync(path.join(NODE_DIR, '../../skills', skill, 'SKILL.md'), 'utf8');
    const [, option] = md.match(/`([^`\n]+\(bajzi-authorize round3 <slice>\))`/);
    const text = option.replace('<slice>', 's1');
    const home = HOME_RUN(repo());
    optionCard(text);
    const allowed = await gate(ownerCmd(), home);
    assert.ifError(allowed.err);
    assert.strictEqual(allowed.res, null);
    for (const over of [{ default_taken: true }, { status: 'open', answer: undefined }]) {
      optionCard(text, over);
      denied(await gate(ownerCmd(), home), /no direct owner answer/);
    }
    optionCard(text, { recommended: 'B' });
    denied(await gate(ownerCmd(), home), /new card.*bajzi-authorize round3 s1.*must not be recommended/i);
  });
}

test('owner: denies a card whose marker option is the recommended one', async () => {
  card(roundMarker, { recommended: 'B', answered_via: 'telegram' });
  denied(await gate(ownerCmd(), HOME_RUN(repo())), /recommended/);
});

test('owner: marker for slice s1-t2 does not unlock s1', async () => {
  const home = HOME_RUN(repo());
  for (const marker of [`${roundMarker}-t2`, `x-${roundMarker}`, `${roundMarker}a`, twinMarker, 'unmarked']) {
    card(marker);
    denied(await gate(ownerCmd(), home), /marker.*bajzi-authorize round3 s1/);
  }
  for (const second of [roundMarker, twinMarker]) {
    card().options[0].text = second;
    denied(await gate(ownerCmd(), home), /marker.*bajzi-authorize round3 s1/);
  }
});

test('owner: denies an answer with text after the option', async () => {
  card().answer += '\nBODYTEXT';
  denied(await gate(ownerCmd(), HOME_RUN(repo())), /the owner added a note; read it and ask again/);
});

test("owner: denies a findings repo that is not the session's own main checkout", async () => {
  const { h, s } = sibling(); card(); seen.length = 0;
  denied(await gate(ownerCmd(path.join(s, 'runtime/findings/s1-r2.md')), HOME_RUN(h)), /own main checkout/);
  assert.strictEqual(seen.length, 0);
});

test('owner: quote-split flag is still gated', async () => {
  const home = HOME_RUN(repo()); seen.length = 0;
  for (const flag of ['--ow""ner', "--am''y", '--ow\\ner']) {
    denied(await gate(ownerCmd().replace('--owner', flag), home), /plain/);
  }
  assert.strictEqual(seen.length, 0);
});

test('owner: oversize cards reply denies with a reason naming the size', async () => {
  card(roundMarker, { body: 'x'.repeat(256 * 1024) });
  denied(await gate(ownerCmd(), HOME_RUN(repo())), /256 KiB/);
});

test('owner: requires a direct, non-defaulted answer and exact option, letter and title', async () => {
  const home = HOME_RUN(repo());
  for (const over of [{ status: 'open' }, { status: 'defaulted' }, { default_taken: true },
    ...['session', 'amy', 'accept_all', undefined].map((answered_via) => ({ answered_via })),
    { answer: undefined }, { title: 'Another question' }, { options: null },
    { answer: `Owner's answer to "One more round?": A) Stop` },
    { answer: `Owner's answer to "One more round?": A) Allow (${roundMarker})` }]) {
    card(roundMarker, over);
    denied(await gate(ownerCmd(), home), /owner/);
  }
  card(roundMarker, { id: ID2 });
  denied(await gate(ownerCmd(), home), /not among this pane's recent cards/);
  next = { status: 200, raw: '{' };
  denied(await gate(ownerCmd(), home), /unreadable/);
  next = { status: 403 };
  denied(await gate(ownerCmd(), home), /did not confirm/);
});

test('owner: r1 needs twin, r2 needs round3 and the document must match the filename', async () => {
  const d = repo(); const home = HOME_RUN(d);
  const r1 = 'runtime/findings/s1-r1.md'; const r2 = 'runtime/findings/s1-r2.md';
  const text = fs.readFileSync(path.join(d, r2), 'utf8');
  fs.writeFileSync(path.join(d, r1), text);
  card(twinMarker);
  denied(await gate(ownerCmd(r1), home), /round-1/);
  const first = text.replace('round 2', 'round 1').replace(/^status: .*\n/m, '');
  fs.writeFileSync(path.join(d, r1), first);
  const allowed = await gate(ownerCmd(r1), home);
  assert.ifError(allowed.err);
  assert.strictEqual(allowed.res, null);
  card();
  denied(await gate(ownerCmd(r1), home), /marker.*bajzi-authorize twin s1/);
  fs.writeFileSync(path.join(d, r2), first);
  denied(await gate(ownerCmd(), home), /round-2/);
});

test('owner: a fresh round 3 card passes after owner-twin on the same slice, but Amy is denied', async () => {
  const d = repo(); const home = HOME_RUN(d);
  fs.writeFileSync(path.join(d, 'runtime/findings/amy-round3.log'), `date\ts1\t${ID2}\towner-twin\n`);
  // The override comes only from a button the owner pushed: a defaulted or non-direct card unlocks nothing.
  for (const over of [{ status: 'defaulted' }, { default_taken: true }, { answered_via: 'amy' }, { answered_via: 'session' }]) {
    card(roundMarker, over);
    denied(await gate(ownerCmd(), home), /no direct owner answer/);
  }
  card();
  assert.strictEqual((await gate(ownerCmd(), home)).res, null);
  stamp();
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), home), /already had its extra round/);
});

test('worktrees share used ids, but prior slice rows of every kind stop only Amy', async () => {
  const m = repo(); const w = worktree(m); const home = HOME_RUN(m);
  const file = path.join(w, 'runtime/findings/s1-r2.md');
  const log = path.join(m, 'runtime/findings/amy-round3.log');
  card();
  assert.strictEqual((await gate(ownerCmd(file), home)).res, null);
  fs.writeFileSync(log, `date\ts2\t${ID}\towner-round3\n`);
  denied(await gate(ownerCmd(file), home), /already used/);
  for (const kind of ['', '\tamy', '\towner-round3', '\towner-twin']) {
    fs.writeFileSync(log, `date\ts1\t${ID2}${kind}\n`);
    card();
    assert.strictEqual((await gate(ownerCmd(file), home)).res, null);
    stamp();
    denied(await gate(fcCmd(file), home), /already had/);
  }
});
