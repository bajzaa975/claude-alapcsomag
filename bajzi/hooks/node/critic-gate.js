'use strict';
// PreToolUse critic gate for the Skill tool: in an M/L repo (.claude/project-profile.json size) the two superpowers
// execution skills need the plan path in their args and a ready critic file (runtime/critic/<stem>.md, triaged or
// `skipped: <reason>`). Plan path: docs/superpowers/plans/<stem>.md or runtime/plans/<stem>.md. A harm plan is gated in
// every repo size and also needs a Fable verdict; in S/XS/no profile a start without a plan path is denied only while a
// harm plan has no current approve. Other skills and other tools pass. Fs only; a throw is logged and allowed by pre-tool's runChecks.
const SKILLS = /^superpowers:(?:subagent-driven-development|executing-plans)$/;
const PLAN = /(?:docs\/superpowers\/plans|runtime\/plans)\/([a-z0-9][a-z0-9-]{0,63})\.md/;
const RULE = 'critic-gate';

function check(input) {
  if (!input || input.tool_name !== 'Skill') return null;
  const ti = input.tool_input;
  if (!ti || typeof ti.skill !== 'string' || !SKILLS.test(ti.skill)) return null;
  const C = require('../../lib/critic');
  // The project root, not the hook cwd (which follows a cd into a subfolder), as saver-level.js does.
  const cwd = String(process.env.CLAUDE_PROJECT_DIR || '') || (typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd());
  const size = C.projectSize(cwd);
  const ml = size === 'M' || size === 'L';
  const m = String(ti.args || '').replace(/\\/g, '/').match(PLAN);
  if (!ml && !(m && C.harmOf(cwd, m[1]).harm)) { // a harm plan is gated in every repo size
    if (m) return null;
    const p = C.pendingHarm(cwd);
    if (!p) return null;
    const next = C.criticReady(cwd, p.stem).verdict ? `/bajzi:critic ${p.stem} --verdict` : `/bajzi:critic ${p.stem}`;
    return { kind: 'deny', rule: RULE, reason: `${ti.skill}: pass the plan path of the plan being executed (docs/superpowers/plans/<stem>.md or runtime/plans/<stem>.md) in the args. Harm plan ${p.stem} (${p.why}) has no current Fable approve: run ${next} for it, or set that plan aside (move or archive it, never delete it).` };
  }
  if (!m) return { kind: 'deny', rule: RULE, reason: `${ti.skill} in an ${size} repo needs the plan path (docs/superpowers/plans/<stem>.md or runtime/plans/<stem>.md) in its args, so the plan critic can be checked.` };
  const r = C.criticReady(cwd, m[1]);
  if (r.ok) return null;
  return { kind: 'deny', rule: RULE, reason: `critic not ready for ${m[1]}: ${r.why}.${r.verdict ? '' : ` Run /bajzi:critic ${m[1]} first.`}` };
}

module.exports = { check };
