'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { performance } = require('node:perf_hooks');
const { enforcement } = require('./lib/saver-level');
const { SAFE_ID } = require('./lib/session-status');
const { pathPolicy } = require('./saver-guard');

// Sync, like the other owner commands. Bound both a single JSON record and total scan time.
function lines(file, expired, each) {
  let fd;
  try {
    if (!file || expired() || !fs.statSync(file).isFile()) return false;
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(65536), decoder = new StringDecoder();
    let pending = '';
    while (!expired()) {
      const n = fs.readSync(fd, buf);
      if (!n) {
        if (pending) each(pending + decoder.end());
        return true;
      }
      const rows = decoder.write(buf.subarray(0, n)).split('\n');
      rows[0] = pending + rows[0];
      pending = rows.pop();
      if (pending.length > 4 * 1024 * 1024) return false;
      for (const row of rows) {
        if (expired()) return false;
        if (row) each(row);
      }
    }
  } catch { /* unreadable or damaged source */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return false;
}

const readers = /^(Explore|Plan|web-fetch|bajzi:reviewer|bajzi:plan-critic)$/i;
const ruleNames = new Set(['l0-claude-only', 'r1-agent', 'r2-edit', 'r2-shell', 'r2-claude-p', 'r2-inline', 'r3-bulk', 'protected', 'level', 'split', 'unresolved', 'gpt-builder']);
const modelName = s => typeof s === 'string' && /^(?:claude-)?(?:haiku|opus|sonnet|fable)(?:-[0-9.-]+)?(?:\[1m\])?$/i.test(s) ? s : 'unknown';
const agentName = s => readers.test(s) || /^(?:general-purpose|claude-code-guide|(?:bajzi:)?(?:implementer|implementer-risk|fixer))$/i.test(s) ? s : 'other';
const add = (m, k) => m.set(k, (m.get(k) || 0) + 1);
const groups = (m, ok) => [...m].map(([k, n]) => `${k}: ${n}`).join(', ') || (ok ? '0' : 'unknown');

function report(input, env, home, { budgetMs = 1800 } = {}) {
  const deadline = performance.now() + budgetMs;
  const expired = () => performance.now() >= deadline;
  const { session_id: sid, transcript_path: tx, cwd } = input;
  const proj = env.CLAUDE_PROJECT_DIR || cwd;
  const safe = typeof sid === 'string' && SAFE_ID.test(sid);
  const state = enforcement({ env, home, sessionId: sid, cwd });
  const source = state.anthropic ? (state.src === 'none' ? 'default' : state.src === 'pane' ? "the app's session setting" : state.src) : 'provider';
  const out = [`L${state.level} from ${source}. ${state.claudeOnly ? 'Claude only is enforced.' : `Enforcement ${state.active ? 'ACTIVE' : 'OFF: ' + state.reason}.${state.level ? '' : ' Use /bajzi:level 1.'}`}`,
    `Session ${safe ? sid : 'unknown'}; /clear starts a new count.`];
  let start = Infinity, edits = 0, workflows = 0, damaged = false;
  const agents = [], served = new Map();
  const helpers = new Map(), policies = new Map(), writers = new Set();
  function transcript(file, main, agentId) {
    const pending = new Map(), done = new Set();
    const ok = lines(file, expired, line => {
      let r;
      try { r = JSON.parse(line); } catch { damaged = true; return; }
      if (r.sessionId && r.sessionId !== sid && main) return;
      const when = Date.parse(r.timestamp);
      if (main && Number.isFinite(when)) start = Math.min(start, when);
      if (agentId && r.type === 'assistant' && modelName(r.message?.model) !== 'unknown') served.set(agentId, r.message.model);
      if (!Array.isArray(r.message?.content)) return;
      for (const b of r.message.content) {
        if (r.type === 'assistant' && b.type === 'tool_use' && !done.has(b.id) && /^(Agent|Task|Workflow|Edit|MultiEdit|Write|NotebookEdit)$/.test(b.name)) {
          pending.set(b.id, { name: b.name, args: b.input || {}, dir: r.cwd || cwd || proj });
        }
        if (r.type !== 'user' || b.type !== 'tool_result') continue;
        done.add(b.tool_use_id);
        if (!pending.has(b.tool_use_id)) continue;
        const { name, args, dir } = pending.get(b.tool_use_id);
        pending.delete(b.tool_use_id);
        if (b.is_error) continue;
        if (name === 'Workflow') {
          workflows++;
        } else if (name === 'Agent' || name === 'Task') {
          const type = agentName(args.subagent_type || 'general-purpose');
          agents.push({ type, id: r.toolUseResult?.agentId, model: args.model || r.toolUseResult?.model });
          if (!readers.test(type)) writers.add(type);
        } else {
          const p = name === 'NotebookEdit' ? args.notebook_path : args.file_path;
          if (!dir || typeof p !== 'string' || !p) { damaged = true; continue; }
          if (!policies.has(dir)) policies.set(dir, pathPolicy({ env, home, proj, cwd: dir }));
          if (policies.get(dir).outside(p)) edits++;
        }
      }
    });
    return ok && !pending.size;
  }
  const mainOK = safe && typeof tx === 'string' && transcript(tx, true);
  let subsOK = mainOK;
  const found = new Set();
  let workflowDirs = 0;
  // Only descend into the workflow layout, never follow directory links.
  function scan(dir, kind) {
    if (expired()) { subsOK = false; return; }
    let files = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (expired()) { subsOK = false; return; }
      const name = entry.name, file = path.join(dir, name);
      if (kind === 'root' && entry.isDirectory() && name === 'workflows') scan(file, 'workflows');
      if (kind === 'workflows' && entry.isDirectory() && /^wf[_-]/.test(name)) scan(file, 'workflow');
      if (kind === 'workflows' || !entry.isFile() || !name.endsWith('.jsonl')) continue;
      if (kind === 'workflow' && !name.startsWith('agent-')) continue;
      const id = name.slice(0, -6).replace(/^agent-/, '');
      if (!transcript(file, false, id)) subsOK = false;
      if (kind === 'workflow') {
        files++;
        add(helpers, `Workflow (${served.get(id) || 'unknown'})`);
      } else found.add(id);
    }
    if (kind === 'workflow' && files) workflowDirs++;
  }
  if (safe && typeof tx === 'string' && tx.endsWith('.jsonl') && !expired()) {
    try { scan(path.join(tx.slice(0, -6), 'subagents'), 'root'); }
    catch (e) { if (e.code !== 'ENOENT') subsOK = false; }
  }
  if (workflowDirs < workflows) subsOK = false;
  for (const { type, id, model } of agents) {
    if (id && !found.has(id)) subsOK = false;
    add(helpers, `${type} (${served.get(id) || modelName(model)})`);
  }
  subsOK = subsOK && !damaged && found.size >= agents.length;

  const workers = { gpt: [0, 0], glm: [0, 0], claude: [0, 0] };
  const legacy = new Map();
  const router = env.CC_ROUTER_LOG || path.join(home, '.claude', 'cc-router.log');
  function launch(line) {
    const split = line.indexOf(' cwd=');
    const fields = line.slice(0, split < 0 ? line.length : split).split(/\s+/);
    const provider = fields.find(x => /^provider=(gpt|glm|claude)$/.test(x))?.slice(9);
    if (provider === 'claude' && !fields.includes('headless')) return;
    if (!provider || fields.includes('refused')) return;
    const parent = fields.find(x => x.startsWith('parent='));
    const exit = / exit=(-?\d+)(?: dur_ms=\d+)?\s*$/.exec(line);
    if (parent === 'parent=' + sid) {
      const counts = workers[provider];
      if (!exit) counts[0]++;
      else if (Number(exit[1])) counts[1]++;
    } else if (!exit && !parent && proj && split >= 0) {
      const time = Date.parse(fields[0]);
      const rel = path.relative(proj, line.slice(split + 5).trimEnd());
      if ((start === Infinity || time >= start) && time <= Date.now() && !/^\.\.(?:[\\/]|$)/.test(rel) && !path.isAbsolute(rel)) add(legacy, provider);
    }
  }
  let routerOK = safe && lines(router, expired, launch);
  if (routerOK && fs.existsSync(router + '.1')) routerOK = lines(router + '.1', expired, launch);
  const missingEvidence = [];
  for (const [provider, [n, failures]] of Object.entries(workers)) {
    const label = provider === 'claude' ? 'Headless Claude' : provider.toUpperCase();
    const missing = legacy.get(provider);
    const known = `${n || (routerOK ? 0 : 'unknown')} started, ${failures || (routerOK ? 0 : 'unknown')} non-zero`;
    if (missing || !routerOK) missingEvidence.push(`${label} launches`);
    if (missing) {
      out.push(`${label}: unknown (${missing} launches in this project and time window without a session id)` +
        (n || failures ? `; confirmed: ${known}` : ''));
    } else out.push(`${label}: ${routerOK || n || failures ? known : 'unknown'}`);
  }
  out.push(`Claude helpers: ${groups(helpers, subsOK)}; direct code edits: ${subsOK || edits ? edits : 'unknown'}`);
  const refused = new Map(), warnings = new Map();
  let errors = 0;
  const guardOK = safe && !!proj && lines(path.join(proj, 'runtime/routing-violations.log'), expired, line => {
    const fields = line.split(/\s+/);
    if (!fields.includes('sid=' + sid)) return;
    const name = fields.find(x => x.startsWith('rule='))?.slice(5);
    const rule = ruleNames.has(name) ? name : 'other';
    if (fields.includes('cause=warn')) add(warnings, rule);
    if (fields.some(x => /^cause=(blocked|peak|scratch)$/.test(x))) add(refused, rule);
    if (fields.includes('cause=error')) errors++;
  });
  out.push(`Guard refused: ${groups(refused, guardOK)}; warnings: ${groups(warnings, guardOK)}`);
  if (errors) out.push(`Guard errors: ${errors}`);
  const timedOut = expired();
  if (!subsOK || !routerOK || !guardOK || timedOut) out.push('Counts partial: missing, unfinished or unreadable evidence, or time limit.');
  if (!subsOK) missingEvidence.push('Claude helpers and edits');
  if (!guardOK) missingEvidence.push('guard log');
  if (timedOut) missingEvidence.push('time limit reached');
  const reasons = [];
  if (state.claudeOnly) {
    if (workers.gpt[0] || workers.glm[0]) reasons.push('GPT or GLM started during this session');
  } else {
    if (writers.size) reasons.push(`Claude helpers wrote code (${[...writers].join(', ')})`);
    if (workflowDirs) reasons.push('Workflow helpers could not be verified as readers');
    if (edits) reasons.push(`${edits} direct code edit${edits === 1 ? '' : 's'}`);
    if (workers.claude.some(Boolean)) reasons.push('headless Claude used');
  }
  const scripts = (warnings.get('r2-inline') || 0) + (warnings.get('r2-claude-p') || 0);
  if (scripts) reasons.push(`${scripts} script command${scripts === 1 ? '' : 's'} could not be verified`);
  if (errors) reasons.push(`${errors} guard error${errors === 1 ? '' : 's'}`);
  if (missingEvidence.length) reasons.push(`some evidence is missing (${missingEvidence.join(', ')})`);
  out.push(!state.active && !state.claudeOnly ? `NOT ENFORCED: ${state.reason}` : reasons.length ? `LOOK: ${reasons.join('; ')}` : 'OK');
  return out.join('\n');
}
module.exports = { report };
