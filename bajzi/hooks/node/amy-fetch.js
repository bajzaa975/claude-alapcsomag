#!/usr/bin/env node
'use strict';
// CLI: `node amy-fetch.js <message-id>` -- one GET of a workspace-bus message, for amy-gate.js.
// Env: ORCH_BUS_URL, ORCH_BUS_PANE, ORCH_BUS_TOKEN. 200 -> the raw body on stdout, exit 0. Anything else
// (status, network error, missing env, bad id, 3 s timeout) -> one reason line on stderr, exit 1.
// The token is only ever sent as a header: never printed or logged.
const http = require('node:http');
const https = require('node:https');

const fail = (why) => { process.stderr.write(`amy-fetch: ${why}\n`); process.exit(1); };

function main() {
  const id = process.argv[2] || '';
  const { ORCH_BUS_URL: base, ORCH_BUS_PANE: pane, ORCH_BUS_TOKEN: token } = process.env;
  if (!/^[0-9a-f]{32}$/.test(id)) fail('bad message id');
  if (!base || !pane || !token) fail('bus env missing');
  let url;
  try { url = new URL(`${base.replace(/\/+$/, '')}/api/bus/agent/message/${id}`); } catch { fail('bad bus url'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail('bad bus url');
  setTimeout(() => fail('timeout'), 3000).unref();
  const req = (url.protocol === 'https:' ? https : http).get(url, { headers: { 'X-Bus-Pane': pane, 'X-Bus-Token': token } }, (res) => {
    const parts = [];
    let size = 0;
    res.on('data', (c) => { size += c.length; if (size > 262144) fail('body too large'); parts.push(c); });
    res.on('end', () => {
      if (res.statusCode !== 200) fail(`status ${res.statusCode}`);
      process.stdout.write(Buffer.concat(parts), () => process.exit(0));
    });
    res.on('error', () => fail('read error'));
  });
  req.on('error', () => fail('network error'));
}

main();
