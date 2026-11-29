'use strict';
// amy-gate: a round-3 fix on an Amy stamp proven by the bus server. The gate spawns amy-fetch.js
// synchronously, so the fake bus runs here and the gate runs in a child process (async spawn).
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { NODE_DIR, tmpDir } = require('./helpers');

const ID = 'a'.repeat(32);
const ID2 = 'b'.repeat(32);
const TOKEN = 'tok-secret-123';
let next = { status: 200, json: { id: ID, from: 'amy', to: 'p', subject: 'bajzi-authorize round3 s1', body: 'go', ts: 1, authority: 'amy' } };
const seen = [];
const server = http.createServer((req, res) => {
  seen.push({ url: req.url, pane: req.headers['x-bus-pane'], token: req.headers['x-bus-token'], origin: req.headers.origin });
  if (next.hang) return;
  res.writeHead(next.status, { 'content-type': 'application/json' });
  res.end(next.raw !== undefined ? next.raw : JSON.stringify(next.json || {}));
});
const listening = new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections(); server.close(); });

const RUNNER = `const g=require(${JSON.stringify(path.join(NODE_DIR, 'amy-gate.js'))});
process.stdout.write(JSON.stringify(g.check(JSON.parse(process.argv[1]))));`;
const fcCmd = (file, id = ID) => `node "/p/lib/findings-cli.js" copy fixer ${file} --amy ${id}`;

function repo({ files = 'src/a.js', finding = 'a plain defect', status = 'open' } = {}) {
  const d = tmpDir('amy-gate-');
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

test('"deploy" in an open finding -> owner only; in a resolved one -> allowed', async () => {
  stamp();
  denied(await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo({ finding: 'the script will Deploy to prod' }) }), /^owner only:/);
  assert.strictEqual((await gate(fcCmd('runtime/findings/s1-r2.md'), { cwd: repo({ finding: 'deploy to prod', status: 'resolved' }) })).res, null);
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
