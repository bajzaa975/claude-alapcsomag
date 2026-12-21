'use strict';
// Owner questions rule, SessionStart: with env ORCH_BUS_PANE non-empty (an orchestrator pane) prints RULE
// as additionalContext; silent otherwise. Touches no files. Fail-open via runHook.
const { runHook, addContext } = require('./lib/hook-io');

const RULE = [
  'OWNER QUESTIONS PANEL.',
  'Route all owner questions, decisions and manual steps only via `mcp__orch-bus__ask_owner` (not chat, dialogs or Artifact checklist). It may show only as a deferred name: load it via ToolSearch `select:mcp__orch-bus__ask_owner` before treating it as absent.',
  '- Fields: kind question|step|info (info: no options, never blocking); title (<=80 chars); plain question (step: where, exact command, success check); why; options (recommended first), also set `recommended`; `default_taken`; `blocking`.',
  "- Write only the reply line after \"Now write only:\"; if none: question -> 'Question for you in the panel: <title>', step -> 'Step for you in the panel (Your steps): <title>', info -> 'Info for you in the panel: <title>'.",
  '- Owner answered in chat: call `mcp__orch-bus__owner_answered` (load like ask_owner) with id and answer, so the panel card closes.',
  '- The owner\'s request typed here IS the approval: do it now, no approval card for it (even merge, release or deletion). Cards are only for decisions the owner did not request. Close your answered/stale cards via owner_answered with a one-line note; never wait on or escalate stale cards.',
  '- Unrequested decisions: undoable -> set default_taken, carry on, do not wait. Risky, irreversible, or an owner-only limit (money; keys/passwords; deleting anything; sending to an outside party; set owner_only=true): blocking=true, end turn; answer next.',
  '- Unattended (claude -p, autopilot, night run): never set blocking=true; post blocking=false (no default if risky), park, go on; under autopilot a hook refuses blocking=true and AskUserQuestion.',
  '- Report waiting only with a card id from ask_owner in THIS session. Panel cards cannot be listed. Repost handoff-, note- or memory-only cards now via ask_owner (they may be unseen or gone). Use the same title; say in the question it replaces the earlier card. If you have the earlier id, close it now via owner_answered with "replaced by the new card". Attended risky reposts still block (blocking=true, end turn). Non-blocking cards never stop the session; continue independent work.',
  '- Plain words, no labels/IDs/finding numbers/file:line pins. No secret in any field or ask the owner to send one; steps say where to enter it.',
  'If absent or failing, ask the way your other instructions say.',
].join('\n');

const EDIT_RULE = 'FILE EDITS: change files with the Edit/Write tools, never with sed -i, cat > or cat >> in Bash (those wait on a permission prompt nobody answers).';

function main() {
  if (process.env.ORCH_BUS_PANE) addContext('SessionStart', RULE + '\n' + EDIT_RULE);
}

if (require.main === module) runHook('ask-owner', main);
else module.exports = { RULE, EDIT_RULE };
