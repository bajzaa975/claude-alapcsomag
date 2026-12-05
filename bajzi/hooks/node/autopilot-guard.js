'use strict';
// PreToolUse autopilot guard: in an orchestrator pane (ORCH_BUS_PANE set) AskUserQuestion is denied toward ask_owner when autopilot is off; while autopilot is on, AskUserQuestion and blocking ask_owner calls are denied with the autopilot reason.
// Non-blocking ask_owner and every other tool pass. Off -> allow. A throw is logged and allowed by pre-tool.
const path = require('node:path');
const RULE = 'autopilot-guard';
const REASON = 'Autopilot: no blocking owner questions. Take the default / least risky reversible choice, log it in the decision log, continue; a risky item goes to the panel with blocking=false and is parked. The owner ends autopilot by typing `autopilot off`.';
const PANE_REASON = 'Orchestrator pane: the in-pane question dialog is not shown to the owner. Ask through the owner questions panel tool (mcp__orch-bus__ask_owner; load it with ToolSearch select:mcp__orch-bus__ask_owner if it shows only as a deferred name). If that tool is absent or returns an error, ask the question as plain text in the chat instead.';
const OFF_CMD = `node ${path.resolve(__dirname, '../../skills/autopilot/autopilot-state.js')} off`;

function check(input) {
  if (!input) return null;
  const t = input.tool_name;
  const blocking = t === 'AskUserQuestion' || (typeof t === 'string' && /ask_owner$/.test(t) && !!input.tool_input && input.tool_input.blocking === true);
  if (!blocking) return null;
  if (!require('./lib/autopilot').isOn({ env: process.env, sessionId: input.session_id })) {
    // autopilot off: only a pane session's AskUserQuestion is refused (toward ask_owner)
    return t === 'AskUserQuestion' && String(process.env.ORCH_BUS_PANE || '').trim() ? { kind: 'deny', rule: 'pane-question-guard', reason: PANE_REASON } : null;
  }
  return { kind: 'deny', rule: RULE, reason: `${REASON} A stale marker is cleared with: ${OFF_CMD}` };
}

module.exports = { check };
