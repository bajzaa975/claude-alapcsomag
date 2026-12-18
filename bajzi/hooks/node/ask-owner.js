'use strict';
// Owner questions rule, SessionStart: with env ORCH_BUS_PANE non-empty (an orchestrator pane) prints RULE
// as additionalContext; silent otherwise. Touches no files. Fail-open via runHook.
const { runHook, addContext } = require('./lib/hook-io');

const RULE = [
  'OWNER QUESTIONS PANEL (orchestrator pane).',
  'With `mcp__orch-bus__ask_owner` available, EVERY question, decision or manual step for the owner goes through it, replacing every other channel (chat, question dialogs, an Artifact checklist). It may show only as a deferred tool name: load it via ToolSearch `select:mcp__orch-bus__ask_owner` before deciding it is absent.',
  '- Fields: kind question|step|info (info: no options, never blocking); title (<=80 chars); question in plain words (step: where, exact command, success check); why; options, recommended first, also in `recommended`; `default_taken`; `blocking`.',
  "- Then write only the line the reply gives after \"Now write only:\"; if none: question -> 'Question for you in the panel: <title>', step -> 'Step for you in the panel (Your steps): <title>', info -> 'Info for you in the panel: <title>'.",
  '- Owner answered in chat: call `mcp__orch-bus__owner_answered` (load like ask_owner) with the id and answer, so the panel card closes.',
  '- The owner\'s own request typed in this session IS the approval: do it now, no approval card for it (merge, release or deletion included). Cards are only for decisions the owner did not request. A card of yours such a request answers or makes stale: close it with owner_answered and a one-line note; never wait on or escalate a stale card.',
  '- Unrequested decisions: undoable -> set default_taken, carry on, do not wait. Risky, irreversible, or an owner-only limit (money; keys/passwords; deleting anything; sending to an outside party; set owner_only=true): blocking=true, end your turn; the answer comes as your next message.',
  '- No person at the keyboard (claude -p, autopilot, night run): never set blocking=true; post blocking=false (no default if risky), park, go on; under autopilot a hook refuses blocking=true and AskUserQuestion.',
  '- Never claim a step or decision is waiting on the owner from a handoff alone: confirm it against current state (git, open PRs, panel cards, knowledge-store context) first.',
  '- Plain words, no labels/IDs/finding numbers/file:line pins. No secret in any field or ask the owner to send one; a step needing one says where the owner enters it.',
  'If the tool is absent or errors, ask the way your other instructions say.',
].join('\n');

const EDIT_RULE = 'FILE EDITS: change files with the Edit/Write tools, never with sed -i, cat > or cat >> in Bash (those wait on a permission prompt nobody answers).';

function main() {
  if (process.env.ORCH_BUS_PANE) addContext('SessionStart', RULE + '\n' + EDIT_RULE);
}

if (require.main === module) runHook('ask-owner', main);
else module.exports = { RULE, EDIT_RULE };
