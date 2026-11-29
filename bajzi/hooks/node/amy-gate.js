'use strict';
// PreToolUse Bash/PowerShell check: a round-3 fix may start on an Amy authorisation, proven by the
// workspace bus server. Acts ONLY on a command containing `--amy`; anything else -> null (no stamp =
// behaviour unchanged). Allows only a single `findings-cli.js copy fixer <slice>-r2.md --amy <32 hex>` call
// whose message the server vouches for (`authority: "amy"` for THIS pane, read now), whose subject is exactly
// `bajzi-authorize round3 <slice>`, whose id is not in runtime/findings/amy-round3.log, and which hits no
// owner-only exception. FAILS CLOSED: unlike the other pre-tool checks a throw here is a deny.
// ponytail: the guarantee is only that a stamp cannot be minted or faked (server-computed authority, the
// hook's env is the claude process's, single-use ids). The session can still bypass FC by hand-writing a
// fixer file, or by an obfuscated command this regex misses (pre-existing ceiling, not closed here).
// ponytail: the deploy/money/mail/delete screen is a keyword heuristic; a classifier if it misfires.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/; // findings-cli.js ID_RE
const CMD_RE = /^\s*(?:node|"[^"]*node"|'[^']*node'|\S*node)\s+("[^"]*"|'[^']*'|\S+)\s+copy\s+fixer\s+("[^"]+"|'[^']+'|[^\s"']+)\s+--amy\s+([0-9a-f]{32})\s*$/;
const CHAIN_RE = /[;&|<>`\n\r]|\$\(/;
const OWNER_ONLY_RE = /\b(deploy|release|publish|payment|billing|invoice|send mail|e-?mail to|webhook|rm -rf|delete branch|drop table|force-push)\b/i;
const unquote = (s) => s.replace(/^(["'])(.*)\1$/, '$2');
const FAIL = "round 3 stays the owner's call";
const no = (why) => ({ kind: 'deny', rule: 'amy-gate', reason: `${FAIL} (${why})` });

function parseCommand(cmd) {
  if (CHAIN_RE.test(cmd)) return { why: 'the --amy command must be one plain findings-cli call' };
  const m = CMD_RE.exec(cmd);
  if (!m || !/(^|[\\/])findings-cli\.js$/.test(unquote(m[1]))) return { why: 'not a plain findings-cli copy fixer --amy <id> call' };
  const file = unquote(m[2]);
  const b = path.posix.basename(file.replace(/\\/g, '/')).match(/^(.+)-r2\.md$/);
  if (!b || !ID_RE.test(b[1])) return { why: 'the findings file must be <slice>-r2.md' };
  return { file, slice: b[1], id: m[3] };
}

function body(input) {
  const cmd = String((input.tool_input || {}).command || '');
  if (!cmd.includes('--amy')) return null;
  const p = parseCommand(cmd);
  if (p.why) return no(p.why);
  const cwd = input.cwd || process.cwd();
  const root = path.resolve(String(cwd));

  const ledger = path.join(root, 'runtime', 'findings', 'amy-round3.log');
  if (fs.existsSync(ledger) && fs.readFileSync(ledger, 'utf8').split(/\r?\n/).some((l) => l.split('\t')[2] === p.id)) {
    return no('this authorisation was already used');
  }

  const r = spawnSync(process.execPath, [path.join(__dirname, 'amy-fetch.js'), p.id], { timeout: 4000, env: process.env, encoding: 'utf8' });
  if (r.error || r.status !== 0) return no('the bus did not confirm the message');
  let msg;
  try { msg = JSON.parse(r.stdout); } catch { return no('the bus answer was unreadable'); }
  if (!msg || msg.authority !== 'amy') return no('the message carries no Amy authority');
  if (msg.subject !== `bajzi-authorize round3 ${p.slice}`) return no('the message is not an authorisation for this slice');

  // Owner-only exceptions: a stamp is not enough.
  const rules = require('./lib/secret-rules');
  const extra = rules.loadExtraPatterns(require('./secret-guard').pluginRoot());
  const sf = path.join(root, 'runtime', 'slices', `${p.slice}.md`);
  if (fs.existsSync(sf)) {
    const fm = /^files:[ \t]*(.*)$/m.exec(fs.readFileSync(sf, 'utf8'));
    for (const f of fm ? fm[1].split(',').map((x) => x.trim()).filter(Boolean) : []) {
      if (rules.matchProtected(f, extra)) return { kind: 'deny', rule: 'amy-gate', reason: 'owner only: the slice touches a secret or key file' };
    }
  }
  const text = fs.readFileSync(path.resolve(root, p.file), 'utf8');
  const F = require('../../lib/findings');
  const doc = F.parse(text);
  if (doc.kind !== 'findings' || doc.round !== 2 || doc.slice !== p.slice) return no('the findings file is not the round-2 file of this slice');
  const open = doc.findings.filter((f) => f.status !== 'resolved');
  if (open.some((f) => OWNER_ONLY_RE.test(Object.values(f).filter((v) => typeof v === 'string').join('\n')))) {
    return { kind: 'deny', rule: 'amy-gate', reason: 'owner only: an open finding touches deploy, release, money, mail or deletion' };
  }
  return null;
}

function check(input) {
  try { return body(input || {}); } catch { return no('amy-gate error'); }
}

module.exports = { check };
