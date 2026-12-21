'use strict';
// Owner questions rule, SessionStart: with env ORCH_BUS_PANE non-empty (an orchestrator pane) prints RULE
// as additionalContext; silent otherwise. Touches no files. Fail-open via runHook.
const { runHook, addContext } = require('./lib/hook-io');

const RULE = [
  'OWNER QUESTIONS PANEL (orchestrator pane).',
  'Use only `mcp__orch-bus__ask_owner` for ALL owner questions, decisions and manual steps (not chat, dialogs or Artifact checklist). Check availability via ToolSearch `select:mcp__orch-bus__ask_owner`.',
  '- Fields: kind question|step|info (info: no options, never blocking); title (<=80 chars); question in plain words (step: where, exact command, success check); why; options, recommended first, also in `recommended`; `default_taken`; `blocking`.',
  "- Write only the reply line after \"Now write only:\"; if none: question -> 'Question for you in the panel: <title>', step -> 'Step for you in the panel (Your steps): <title>', info -> 'Info for you in the panel: <title>'.",
  '- Owner answered in chat: call `mcp__orch-bus__owner_answered` (load like ask_owner) with the id and answer, so the panel card closes.',
  '- The owner\'s own request typed in this session IS the approval: do it now, no approval card for it (merge, release or deletion included). Cards are only for decisions the owner did not request. Close your answered or stale cards via owner_answered with a one-line note; never wait on or escalate stale cards.',
  '- Unrequested decisions: undoable -> set default_taken, carry on, do not wait. Risky, irreversible, or an owner-only limit (money; keys/passwords; deleting anything; sending to an outside party; set owner_only=true): blocking=true, end turn; answer comes next.',
  '- Unattended (claude -p, autopilot, night run): never set blocking=true; post blocking=false (no default if risky), park, go on; under autopilot a hook refuses blocking=true and AskUserQuestion.',
  '- Never tell the owner something waits on them unless you posted its card in THIS session (you hold the id the ask_owner reply gave). A card known only from a handoff, a note or memory may be unseen or gone, and you cannot list panel cards: post it again now with ask_owner (same title, the question says it replaces the earlier one), then go on with all work that does not need its answer. An unanswered card never stops the whole session.',
  '- Plain words, no labels/IDs/finding numbers/file:line pins. No secret in any field or ask the owner to send one; a step needing one says where the owner enters it.',
  'If the tool is absent or errors, ask the way your other instructions say.',
].join('\n');

const EDIT_RULE = 'FILE EDITS: change files with the Edit/Write tools, never with sed -i, cat > or cat >> in Bash (those wait on a permission prompt nobody answers).';

function main() {
  if (process.env.ORCH_BUS_PANE) addContext('SessionStart', RULE + '\n' + EDIT_RULE);
}

if (require.main === module) runHook('ask-owner', main);
else module.exports = { RULE, EDIT_RULE };
