'use strict';
// Node port of the LEVEL part of hooks/lib-saver-level.sh (saver_resolve). KEEP IN SYNC:
// hooks/tests/saver-level-cases.json is run against BOTH implementations
// (hooks/node/tests/saver-level.test.js and hooks/tests/saver-level-parity.sh).
// Byte-level mirror of the bash: tr -d '[:space:]' removes 0x20 and 0x09-0x0D; tr upper->lower
// is ASCII-only; head -1 = up to the first LF; one leading UTF-8 BOM is dropped from the file.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LEVELS = Object.freeze({ claude: 0, quality: 1, light: 1, 1: 1, glm: 2, tight: 3 });
const WS = /[ \t\n\v\f\r]/g;

function lowerAscii(s) {
  return s.replace(/[A-Z]/g, c => c.toLowerCase());
}

// ${_url#*://}  ${h%%[/?#\\]*}  ${h##*@}  ${h%%:*}  -- in that order.
function hostOf(rawUrl) {
  const url = lowerAscii(String(rawUrl === undefined || rawUrl === null ? '' : rawUrl).replace(WS, ''));
  if (!url) return null;
  let h = url;
  const i = h.indexOf('://');
  if (i >= 0) h = h.slice(i + 3);
  const j = h.search(/[/?#\\]/);
  if (j >= 0) h = h.slice(0, j);
  const k = h.lastIndexOf('@');
  if (k >= 0) h = h.slice(k + 1);
  const p = h.indexOf(':');
  if (p >= 0) h = h.slice(0, p);
  return h;
}

// Keep byte-for-byte semantics with lib-saver-level.sh and the standalone cc-router.js.
// '' = absent, 'default' = explicit null (skip the inherited level), otherwise a canonical word.
function paneState(env) {
  const file = env.ORCH_CTX_LIMITS_FILE;
  if (env.CLAUDE_CODE_SESSION_ATTENDED !== '1' || typeof file !== 'string' || !path.isAbsolute(file)) return '';
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 4096) return '';
    const raw = fs.readFileSync(file, 'latin1');
    if (raw.length > 4096) return '';
    const text = raw.replace(/[ \t\n\v\f\r]/g, '');
    if (!text.startsWith('{') || !text.endsWith('}')) return '';
    const m = /[{,]"level":(null|"([A-Za-z0-9]*)")[,}]/.exec(text);
    if (!m) return '';
    if (m[1] === 'null') return 'default';
    if (m[2] === 'light') return 'quality';
    return ['claude', 'quality', 'glm', 'tight'].includes(m[2]) ? m[2] : '';
  } catch { return ''; }
}

function lapsed(record, pane) {
  const m = /^pane=(claude|quality|light|glm|tight|default)\r?$/.exec(record);
  return !!(pane && m && (m[1] === 'light' ? 'quality' : m[1]) !== pane);
}

function readModeFile(p, pane = '') {
  try {
    if (!fs.statSync(p).isFile()) return '';
    const [line, record] = fs.readFileSync(p, 'latin1').split('\n', 2);
    if (pane && lapsed(record, pane)) return '';
    return lowerAscii(line.replace(/^\xef\xbb\xbf/, '').replace(WS, ''));
  } catch { return ''; }
}

// Lazy and fail-open: a partial install without lib/session-status.js reads no session file (spec F4).
function sessionFile(env, home, sessionId) {
  let ss;
  try { ss = require('./session-status'); } catch { return ''; }
  if (typeof sessionId !== 'string' || !ss.SAFE_ID.test(sessionId)) return '';
  const dir = ss.statusDir(Object.assign({}, env, { BAJZI_HOME: env.BAJZI_HOME || home }));
  return path.join(dir, sessionId + '.level');
}

// Cleanup belongs only to prompt submission and status rendering, never resolution.
function dropLapsed({ env = process.env, home = os.homedir(), sessionId } = {}) {
  try {
    const file = sessionFile(env, home, sessionId);
    if (!file || !fs.statSync(file).isFile()) return;
    const stale = () => {
      const pane = paneState(env);
      return pane && lapsed(fs.readFileSync(file, 'latin1').split('\n', 2)[1], pane);
    };
    if (stale() && stale()) fs.unlinkSync(file);   // re-check both files in case of an intervening owner write
  } catch { /* missing, replaced or inaccessible */ }
}

// CC_WORKER_MODE > <status dir>/<sessionId>.level (a SAFE_ID id only) > attended pane > BAJZI_SESSION_LEVEL > <project>/runtime/worker-mode (repo default; project = CLAUDE_PROJECT_DIR, else cwd; neither = skipped)
// > <home>/.claude/worker-mode > claude. The status dir is session-status.js's, with `home` standing in for os.homedir() when BAJZI_HOME is unset.
// src: env|session|pane|inherited|repo|machine|none -- where the word came from (a non-Anthropic provider still forces tight, src unchanged).
function resolveLevel({ env = process.env, home = os.homedir(), sessionId, cwd } = {}) {
  const host = hostOf(env.ANTHROPIC_BASE_URL);
  const nonAnthropic = host !== null && !(host === 'anthropic.com' || host.endsWith('.anthropic.com'));
  let src = 'env';
  let word = lowerAscii(String(env.CC_WORKER_MODE || '').replace(WS, ''));
  const pane = word ? '' : paneState(env);
  if (!word) { src = 'session'; word = readModeFile(sessionFile(env, home, sessionId), pane); }
  if (!word && pane && pane !== 'default') { src = 'pane'; word = pane; }
  if (!word && !pane) { src = 'inherited'; word = lowerAscii(String(env.BAJZI_SESSION_LEVEL || '').replace(WS, '')); }
  const proj = String(env.CLAUDE_PROJECT_DIR || '') || cwd;   // the repo default is anchored at the project root, never at a cd'd-into subfolder
  if (!word && typeof proj === 'string' && proj) { src = 'repo'; word = readModeFile(path.join(proj, 'runtime', 'worker-mode')); }
  if (!word) { src = 'machine'; word = readModeFile(path.join(home, '.claude', 'worker-mode')); }
  if (!word) { src = 'none'; word = 'claude'; }
  if (word === 'light' || word === '1') word = 'quality';
  if (nonAnthropic) word = 'tight';
  const level = Object.prototype.hasOwnProperty.call(LEVELS, word) ? LEVELS[word] : 0;
  return { level, word, src };
}

// The day-run mode file read of lib-saver-level.sh: the first existing of <project>/runtime/bajzi-mode,
// <home>/.claude/bajzi-mode alone decides; head -1, every whitespace removed, ASCII lower-case.
function dayRunOn(proj, home) {
  for (const f of [proj && path.join(proj, 'runtime', 'bajzi-mode'), path.join(home, '.claude', 'bajzi-mode')].filter(Boolean)) {
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    if (!st.isFile()) continue;
    try {
      const line = fs.readFileSync(f, 'latin1').split('\n')[0];
      return line.replace(WS, '').replace(/[A-Z]/g, c => c.toLowerCase()) === 'day-run';
    } catch {
      return false;
    }
  }
  return false;
}

// A level file sets the level, not the gate. Keep the heartbeat facts even when idle.
function enforcement({ env = process.env, home = os.homedir(), sessionId, cwd } = {}) {
  const r = resolveLevel({ env, home, sessionId, cwd });
  const host = hostOf(env.ANTHROPIC_BASE_URL);
  const anthropic = host === null || host === 'anthropic.com' || host.endsWith('.anthropic.com');
  const gate = String(env.CC_WORKER_MODE || '').replace(WS, '') !== '' || dayRunOn(env.CLAUDE_PROJECT_DIR || cwd, home);
  const reason = !anthropic ? 'non-Anthropic host' : !r.level ? 'level 0' : !gate ? 'gate closed' : '';
  return { ...r, anthropic, gate, claudeOnly: anthropic && r.level === 0 && gate, active: !reason, reason };
}

module.exports = { paneState, dropLapsed, enforcement, resolveLevel, hostOf, readModeFile, LEVELS };
