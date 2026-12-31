'use strict';
// level.js (UserPromptSubmit): owner-only `/bajzi:level`, `/bajzi:use` and `/bajzi:top`, spec §6.1.
// Attended commands stop before a model turn with an empty input box. Claude Code can keep the command
// name/args and stop text for later turns, but not the skill body. Block is also sent for older clients.
// Unattended sessions (CLAUDE_CODE_SESSION_ATTENDED=0 or an sdk entrypoint) get only a block refusal.
// Before command matching, drop this session's override if the live pane setting has changed.
// Other prompts refresh changed routing once. Fail-open via runHook.
// ponytail: an orchestrator that types into the pane counts as the owner; no way to tell them apart.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { readInput, runHook, writeAll } = require('./lib/hook-io');

const MATCH = /^\s*\/bajzi:(level|use|top)(\s|$)/;
const WORDS = ['claude', 'quality', 'glm', 'tight'];
const SCOPES = ['session', 'repo', 'global'];
const USAGE = 'Nothing changed: usage: /bajzi:level [<0-3|L0-L3|claude|quality|light|glm|tight> [session|repo|global]] | /bajzi:level check | /bajzi:level unset [session|repo|global]';
const NOSWITCH = ' The level does not switch the provider of a session that is already running: a GLM session starts with glm.';

function atomicWrite(target, text) {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let created = false;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, text, { flag: 'wx' });
    created = true;
    fs.renameSync(tmp, target);
  } catch (e) {
    if (created) { try { fs.unlinkSync(tmp); } catch { /* already gone */ } }
    throw e;
  }
}

function removeLevel(file) {
  try { fs.unlinkSync(file); return true; }
  catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

function parseLevel(t) {
  const m = /^l?([0-3])$/.exec(t);
  if (m) return WORDS[Number(m[1])];
  if (t === 'light') return 'quality';
  return WORDS.includes(t) ? t : null;
}

// The word resolveLevel reads from the file (the same readModeFile); '-' = nothing there.
function show(file, LEVELS, readModeFile) {
  const w = readModeFile(file);
  return w ? `L${Object.prototype.hasOwnProperty.call(LEVELS, w) ? LEVELS[w] : 0}` : '-';
}

function unattended(env) {
  return env.CLAUDE_CODE_SESSION_ATTENDED === '0' || String(env.CLAUDE_CODE_ENTRYPOINT || '').startsWith('sdk');
}

function handle(input, env, home, options) {
  const { paneState, resolveLevel, hostOf, readModeFile, LEVELS } = require('./lib/saver-level');
  const ss = require('./lib/session-status');
  const [cmd, ...params] = input.prompt.trim().split(/\s+/);
  if (unattended(env)) {
    return cmd + ' works only in an interactive session (the owner types it).';
  }
  if (cmd !== '/bajzi:level') {
    return require('./lib/provider-use').command(cmd.slice(7), params, home, input.cwd || env.CLAUDE_PROJECT_DIR, Date.now(), { promptReply: true });
  }
  if (params.length === 1 && params[0].toLowerCase() === 'check') {
    try { return require('./level-check').report(input, env, home, options); }
    catch { return 'Session evidence unknown (partial).\nLOOK'; }
  }
  const sid = input.session_id;
  const cwd = typeof input.cwd === 'string' ? input.cwd : '';
  const proj = String(env.CLAUDE_PROJECT_DIR || '') || cwd;   // the repo default sits at the project root, as in resolveLevel
  const dir = ss.statusDir(Object.assign({}, env, { BAJZI_HOME: env.BAJZI_HOME || home }));
  const safe = typeof sid === 'string' && ss.SAFE_ID.test(sid);
  const files = {
    session: safe ? path.join(dir, `${sid}.level`) : null,
    repo: proj ? path.join(proj, 'runtime', 'worker-mode') : null,
    global: path.join(home, '.claude', 'worker-mode'),
  };
  const pane = paneState(env);
  const eff = () => resolveLevel({ env, home, sessionId: sid, cwd });
  const host = hostOf(env.ANTHROPIC_BASE_URL);
  const provider = host !== null && host !== 'anthropic.com' && !host.endsWith('.anthropic.com');   // resolveLevel forces tight there but keeps the src of the word
  const from = (r) => provider ? 'ANTHROPIC_BASE_URL (a non-Anthropic provider)' : r.src === 'pane' ? "the app's session setting" : r.src;
  const current = (r) => `L${r.level} (${r.word}) from ${from(r)}.`;
  const tail = (scope) => {
    const r = eff();
    let s = `Done: this session is now ${current(r)}`;
    const own = { session: 'session', repo: 'repo', global: 'machine' }[scope];
    if (scope && provider) s += ` Note: ANTHROPIC_BASE_URL (a non-Anthropic provider) still wins over the ${scope} scope: the level is always L3 there.`;
    else if (scope && r.src !== own) s += ` Note: ${r.src === 'pane' ? from(r) : r.src === 'env' ? 'CC_WORKER_MODE' : r.src === 'inherited' ? 'BAJZI_SESSION_LEVEL' : `the ${r.src} level`} still wins over the ${scope} scope.`;
    return s + (r.level >= 2 ? NOSWITCH : '');
  };
  const need = (scope) => {
    if (files[scope]) return null;
    return scope === 'session' ? 'Nothing changed: this session has no safe session id.' : 'Nothing changed: no working directory in the hook input.';
  };

  const args = String(input.prompt).trim().split(/\s+/).slice(1).map(t => t.toLowerCase());
  const scopeOf = (t) => { const s = t === undefined ? 'session' : t.replace(/^--/, ''); return SCOPES.includes(s) ? s : null; };

  if (args.length === 0) {
    return [`This session: ${current(eff())}`,
      `session: ${files.session ? show(files.session, LEVELS, readModeFile) : '-'}`,
      `pane: ${!pane ? '-' : pane === 'default' ? 'default' : `L${LEVELS[pane]}`}`,
      `repo: ${files.repo ? show(files.repo, LEVELS, readModeFile) : '-'} (${files.repo || 'no project directory'})`,
      `global: ${show(files.global, LEVELS, readModeFile)} (~/.claude/worker-mode)`].join('\n');
  }
  if (args[0] === 'unset') {
    const scope = args.length <= 2 ? scopeOf(args[1]) : null;
    if (!scope) return USAGE;
    const bad = need(scope);
    if (bad) return bad;
    if (!removeLevel(files[scope])) return `Nothing changed: the ${scope} level is already unset.\nThis session: ${current(eff())}`;
    return `${tail(null)}\nRemoved the ${scope} level (${files[scope]}).`;
  }
  const word = parseLevel(args[0]);
  const scope = args.length <= 2 ? scopeOf(args[1]) : null;
  if (!word || !scope) return USAGE;
  const bad = need(scope);
  if (bad) return bad;
  atomicWrite(files[scope], word + '\n' + (scope === 'session' && pane ? `pane=${pane}\n` : ''));
  let msg = `Wrote ${word} to ${files[scope]}.`;
  if (scope === 'repo' && files.session && removeLevel(files.session)) {
    msg += ' Removed this session\'s own level file so it no longer overrides the repo default.';
  }
  return `${tail(scope)}\n${msg}`;
}

function refresh(input) {
  const sid = input.session_id;
  const ss = require('./lib/session-status');
  if (typeof sid !== 'string' || !ss.SAFE_ID.test(sid)) return;
  const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const { level, src, gate, anthropic } = require('./lib/saver-level').enforcement({ sessionId: sid, cwd });
  if (!anthropic) return;
  const word = WORDS[level];
  const file = path.join(ss.statusDir(), sid + '.told');
  const state = `${word} ${gate ? 'yes' : 'no'}\n`;
  let previous;
  try { previous = fs.readFileSync(file, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') return; }
  if (previous === state) return;
  if (previous === undefined && !level && !gate) return atomicWrite(file, state);
  let additionalContext = `The saver level changed: now L${level} (${word}), from ${src}. This replaces every earlier saver-level and routing text in this conversation.`;
  if (!level || !gate) additionalContext += ' No saver routing applies now.';
  if (gate) {
    try {
      const script = path.join(__dirname, '..', 'day-run-mode.sh');
      const result = require('node:child_process').execFileSync('bash', [script, '--render-only', word], {
        input: JSON.stringify({ session_id: sid, cwd }), encoding: 'utf8', timeout: 3500,
        killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'ignore'],
      });
      const text = JSON.parse(result).hookSpecificOutput?.additionalContext;
      if (text) additionalContext += '\n' + text;
    } catch { /* The replacement line alone supersedes stale instructions. */ }
  }
  // Never send the full table repeatedly if the marker cannot be saved.
  atomicWrite(file, state);
  writeAll(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } }));
}

if (require.main === module) runHook('level', () => {
  const input = readInput();
  if (input) require('./lib/saver-level').dropLapsed({ sessionId: input.session_id });
  if (!input || typeof input.prompt !== 'string') return;
  if (!MATCH.test(input.prompt)) {
    if (process.env.CLAUDE_CODE_SESSION_ATTENDED === '1') {
      try { refresh(input); } catch { /* fail open */ }
    }
    return;
  }
  let reason;
  try { reason = handle(input, process.env, os.homedir()); } catch (e) { reason = `Owner command failed: ${String(e.message).slice(0, 200)}`; }
  writeAll(JSON.stringify(unattended(process.env)
    ? { decision: 'block', reason }
    : { decision: 'block', reason, continue: false, stopReason: reason }));
});

module.exports = { handle, MATCH };
