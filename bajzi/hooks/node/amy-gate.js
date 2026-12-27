'use strict';
// PreToolUse Bash/PowerShell: one plain findings-cli copy fixer call, proven by the workspace bus.
// --owner: an exact, non-recommended answer on this pane's card, in the session's own repo only.
// --amy: a single `findings-cli.js copy fixer <slice>-r2.md --amy <32 hex>` call
// whose message the server vouches for (`authority: "amy"` for THIS pane, read now), whose subject is exactly
// `bajzi-authorize round3 <slice> <project-id>` (the bus must say R's main checkout P is that registered project; the 3-word form only when P is the session's own main checkout),
// whose id and slice are in no <worktree>/runtime/findings/amy-round3.log of P, and which hits no owner-only exception.
// The findings repo R is the git toplevel of the findings folder: a checkout or worktree of the session's own repo, or of another repo the bus
// confirms as a registered project (`amy-fetch.js root <P>`). FAILS CLOSED: unlike the other pre-tool checks a throw here is a deny.
// ponytail: the guarantee is only that a stamp cannot be minted or faked (server-computed authority, the
// hook's env is the claude process's, single-use ids). The session can still bypass FC by hand-writing a
// fixer file, or by an obfuscated command this regex misses (pre-existing ceiling, not closed here).
// ponytail: accepted risk (owner decision): while the bus is down, anything answering on the bus address is
// trusted, so the session could listen there itself; the reply is not signed. Same ceiling class as a
// hand-written fixer file. Add response signing only if that ever bites.
// ponytail: the owner-only screen (money / outside party / deletion, plus secret files) is a keyword heuristic; a classifier if it misfires.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/; // findings-cli.js ID_RE
const CMD_RE = /^\s*(?:node|"[^"]*node"|'[^']*node'|\S*node)\s+("[^"]*"|'[^']*'|\S+)\s+copy\s+fixer\s+("[^"]+"|'[^']+'|[^\s"']+)\s+--(amy|owner)\s+([0-9a-f]{32})\s*$/;
const CHAIN_RE = /[;&|<>`\n\r]|\$\(/;
const LIMITS = [ // the owner-only limits (keys/tokens/passwords is the slice files: screen)
  ['money', /\b(payment|billing|invoice|refund|charge card)\b/i],
  ['an outside party', /\b(send mail|e-?mail to|webhook|sms to|post to (slack|teams))\b/i],
  ['deletion', /\b(rm -rf|delete branch|drop table|drop database|truncate table|force-push|push --force|reset --hard|git clean -f\w*|delete (the )?(repo|data|artifact|database))\b/i],
];
// A webhook mention is exempt only inside "<redact|mask|filter|scrub|strip|hide> [filler words] webhook url/secret/token(s)";
// the trigger is a whole verb (not "Stripe", "masked", or a noun after "the/log"); the gap is an allow-list of filler words, so any other word (a send verb, a comma, "to") keeps the span from matching (fail closed).
const REDACT_WEBHOOK = /(?<=(?:^|[.!?:;\n]|(?:^|\n)[ \t]*[-*•])\s*|\b(?:must|should|to|also)\s+)\b(?:redact|mask|filter|scrub|strip|hide)(?:s|ing)?\s+(?:(?:the|a|an|any|all|every|and|or|in|from|of|api|keys?|secrets?|tokens?|passwords?|credentials?)\s+)*webhook\s+(?:urls?|secrets?|tokens?)\b/gi;
// ponytail: a hand-made .git file can point a folder at a registered repo's common dir; same ceiling class as a hand-written fixer file.
// The bus knows only a project's main checkout, so a worktree resolves to the parent of its `.git` common dir.
function mainRoot(dir) {
  const c = spawnSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: 4000, encoding: 'utf8' });
  const cd = c.stdout ? c.stdout.trim() : '';
  return !c.error && c.status === 0 && path.basename(cd) === '.git' ? fs.realpathSync(path.dirname(cd)) : fs.realpathSync(dir);
}
const unquote = (s) => s.replace(/^(["'])(.*)\1$/, '$2');
const FAIL = "round 3 stays the owner's call";
const no = (why) => ({ kind: 'deny', rule: 'amy-gate', reason: `${FAIL} (${why})` });

function parseCommand(cmd) {
  if (CHAIN_RE.test(cmd)) return { why: 'the command must be one plain findings-cli call' };
  const m = CMD_RE.exec(cmd);
  if (!m || !/(^|[\\/])findings-cli\.js$/.test(unquote(m[1]))) return { why: 'not a plain findings-cli copy fixer authorisation call' };
  const file = unquote(m[2]);
  const owner = m[3] === 'owner';
  const b = path.posix.basename(file.replace(/\\/g, '/')).match(/^(.+)-r([12])\.md$/);
  if (!b || !ID_RE.test(b[1]) || (!owner && b[2] !== '2')) return { why: 'wrong findings filename or round' };
  return { file, slice: b[1], round: Number(b[2]), owner, id: m[4] };
}

function checkCard(cards, p) {
  const matches = Array.isArray(cards) ? cards.filter((c) => c && c.id === p.id) : [];
  if (matches.length !== 1) return no("card not among this pane's recent cards (only the asking pane, answered within 24 h, 20 newest)");
  const [card] = matches;
  if (card.status !== 'answered' || card.default_taken || !['drawer', 'telegram'].includes(card.answered_via)) return no('no direct owner answer');
  const { title, options, answer } = card;
  if (typeof title !== 'string' || !title || typeof answer !== 'string' || !Array.isArray(options) ||
      !options.every((o) => o && typeof o.text === 'string' && typeof o.letter === 'string' && /^[A-Z]$/.test(o.letter)) ||
      new Set(options.map((o) => o.letter)).size !== options.length) return no('missing or malformed owner card fields');
  // ID_RE permits only lowercase letters, digits and hyphens; escape the hyphens explicitly.
  const marker = new RegExp(`(?<![a-z0-9-])bajzi-authorize (round3|twin) ${p.slice.replace(/-/g, '\\x2d')}(?![a-z0-9-])`, 'g');
  const marked = options.flatMap((o) => Array.from(o.text.matchAll(marker), (m) => ({ option: o, kind: m[1] })));
  const kind = p.round === 2 ? 'round3' : 'twin';
  const retry = `send a new card: put the marker "bajzi-authorize ${kind} ${p.slice}" in the text of exactly one option; it must not be recommended`;
  if (marked.length !== 1 || marked[0].kind !== kind) return no(retry);
  const { letter, text } = marked[0].option;
  // Telegram bulk acceptance can also be recorded as a telegram answer.
  if (card.recommended === letter) return no(retry);
  const expected = `Owner's answer to "${title}": ${letter}) ${text}`;
  if (answer === expected) return null;
  return no(answer.startsWith(expected) ? 'the owner added a note; read it and ask again' : 'the owner did not choose the marked option');
}

function body(input) {
  const cmd = String((input.tool_input || {}).command || '');
  // Detect quote-split flags but parse only the original plain command. This does not expand $VAR.
  const trigger = cmd.replace(/["'\\]/g, '');
  if (!/--(?:amy|owner)/.test(trigger) || !trigger.includes('findings-cli') || !/copy\s+fixer/.test(trigger)) return null;
  const p = parseCommand(cmd);
  if (p.why) return no(p.why);
  const cwd = path.resolve(String(input.cwd || process.cwd()));
  // home repo: CLAUDE_PROJECT_DIR else cwd (as critic-gate); the ledger below lives in the findings repo R, not here
  const home = fs.realpathSync(path.resolve(String(process.env.CLAUDE_PROJECT_DIR || '') || cwd));

  // Findings repo R = git toplevel of the file's real folder, which must be exactly <R>/runtime/findings. FC keeps its
  // ledger in the folder as typed, so that folder must resolve to the same one. realpath throws on a missing path -> deny.
  const abs = path.resolve(cwd, p.file);
  const real = fs.realpathSync(path.dirname(abs));
  if (path.dirname(fs.realpathSync(abs)) !== real) return no('the findings file must be in the project runtime/findings folder');
  const g = spawnSync('git', ['-C', real, 'rev-parse', '--show-toplevel'], { timeout: 4000, encoding: 'utf8' });
  if (g.error || g.status !== 0 || !g.stdout.trim()) return no('the findings folder is not in a git repo');
  const R = fs.realpathSync(g.stdout.trim());
  const fdir = path.join(R, 'runtime', 'findings');
  if (real !== fdir) return no('the findings file must be in the project runtime/findings folder');
  const P = mainRoot(R); // bus lookup and 3-word comparison use the main checkout; folder and slice file stay on R
  const Hm = mainRoot(home);
  if (p.owner && P !== Hm) return no("the findings repo is not the session's own main checkout");
  // one id/slice is single use across every worktree of P: read each worktree's ledger (git error -> R and P only)
  const wl = spawnSync('git', ['-C', P, 'worktree', 'list', '--porcelain'], { timeout: 4000, encoding: 'utf8' });
  const roots = new Set([R, P]);
  if (!wl.error && wl.status === 0) for (const l of wl.stdout.split(/\r?\n/)) if (l.startsWith('worktree ')) roots.add(l.slice(9));
  const rows = [];
  for (const d of roots) {
    const f = path.join(d, 'runtime', 'findings', 'amy-round3.log');
    if (fs.existsSync(f)) rows.push(...fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.split('\t')));
  }
  if (rows.some((r) => r[2] === p.id)) return no('this authorisation was already used');
  // An owner card overrides the per-slice cap; ids stay single use.
  if (!p.owner) {
    const prior = rows.find((r) => r[1] === p.slice);
    if (prior) return no(!prior[3] || prior[3] === 'amy' ? 'this slice already had its Amy round 3' : 'this slice already had its extra round');
  }

  const r = spawnSync(process.execPath, [path.join(__dirname, 'amy-fetch.js'), p.owner ? 'cards' : p.id], { timeout: 4000, env: process.env, encoding: 'utf8' });
  if (r.error || r.status !== 0) {
    if (p.owner && r.stderr?.trim() === 'amy-fetch: cards reply exceeds 256 KiB') return no('cards reply exceeds 256 KiB');
    return no(p.owner ? 'the bus did not confirm the card' : 'the bus did not confirm the message');
  }
  let msg;
  try { msg = JSON.parse(r.stdout); } catch { return no('the bus answer was unreadable'); }
  const doc = require('../../lib/findings').parse(fs.readFileSync(abs, 'utf8'));
  if (doc.kind !== 'findings' || doc.round !== p.round || doc.slice !== p.slice) return no(`the findings file is not the round-${p.round} file of this slice`);
  if (p.owner) return checkCard(msg?.cards, p);

  if (!msg || msg.authority !== 'amy') return no('the message carries no Amy authority');
  const w = String(msg.subject).split(' ');
  if (w[0] !== 'bajzi-authorize' || w[1] !== 'round3' || w[2] !== p.slice || w.length < 3 || w.length > 4 || (w.length === 3 && P !== Hm)) return no('the message is not an authorisation for this slice');
  if (w.length === 4) { // the 4th word is the bus project id of R's main checkout, confirmed by the bus (not the folder name: two repos can share one)
    const rr = spawnSync(process.execPath, [path.join(__dirname, 'amy-fetch.js'), 'root', P], { timeout: 4000, env: process.env, encoding: 'utf8' });
    let reg = null;
    if (!rr.error && rr.status === 0) { try { reg = JSON.parse(rr.stdout); } catch { /* denied below */ } }
    if (!reg || reg.registered !== true) return no('the findings repo is not a registered project');
    if (typeof reg.project !== 'string' || !reg.project || reg.project !== w[3]) return no('the message is for another project');
  }

  // Owner-only exceptions: a stamp is not enough.
  const rules = require('./lib/secret-rules');
  const extra = rules.loadExtraPatterns(require('./secret-guard').pluginRoot());
  const sf = path.join(R, 'runtime', 'slices', `${p.slice}.md`);
  if (fs.existsSync(sf)) {
    const fm = /^files:[ \t]*(.*)$/m.exec(fs.readFileSync(sf, 'utf8'));
    for (const f of fm ? fm[1].split(',').map((x) => x.trim()).filter(Boolean) : []) {
      if (rules.matchProtected(f, extra)) return { kind: 'deny', rule: 'amy-gate', reason: 'owner only: the slice touches a secret or key file' };
    }
  }
  const open = doc.findings.filter((f) => f.status !== 'resolved');
  const txt = open.map((f) => Object.values(f).filter((v) => typeof v === 'string').join('\n')).join('\n').replace(REDACT_WEBHOOK, ' ');
  const hit = LIMITS.find(([, re]) => re.test(txt));
  if (hit) return { kind: 'deny', rule: 'amy-gate', reason: `owner only: an open finding touches ${hit[0]}` };
  return null;
}

function check(input) {
  try { return body(input || {}); } catch { return no('amy-gate error'); }
}

module.exports = { check };
