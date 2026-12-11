'use strict';
// Combined PreToolUse entry (hooks.json matcher .*): ONE node process runs every bajzi Node
// PreToolUse check in-process, each only on the tools its old hooks.json matcher covered.
// Every check fails open on its own: a throw (a missing lib included) is logged under the
// check's name and never hides another check's deny. Denies are joined in CHECKS order (context
// first) into one envelope; a single deny is byte-identical to the check run directly. A deny flagged
// exit2 (the context guard's CTX-HARD, CTX-SOFT and BG-RESULT-FILE) is the exception: it alone is returned.
const { readInput, deny, exitBlock, runChecks, runHook } = require('./lib/hook-io');

// [name, the old hooks.json matcher as a tool-name test, loader]. Loaders run inside runHook
// (F4): a missing check module is that check's failure only.
const CHECKS = [
  ['context-guard', () => true, () => require('./context-guard')],
  ['secret-guard', t => /^(?:Read|Grep|Glob|Bash|PowerShell)$/.test(t), () => require('./secret-guard')],
  ['kill-guard', t => /^(?:Bash|PowerShell)$/.test(t), () => require('./kill-guard')],
  ['find-root-guard', t => /^(?:Bash|PowerShell)$/.test(t), () => require('./find-root-guard')],
  ['git-target-guard', t => /^(?:Bash|PowerShell)$/.test(t), () => require('./git-target-guard')],
  ['amy-gate', t => /^(?:Bash|PowerShell)$/.test(t), () => require('./amy-gate')], // fail-closed inside (a throw = deny)
  ['writer-guard', t => /^(?:Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell)$/.test(t), () => require('./writer-guard')], // fail-closed for a foreign session's bajzi-tree command on an internal error (inside)
  ['handoff-guard', t => /^(?:Edit|Write|MultiEdit)$/.test(t), () => require('./handoff-guard')],
  ['saver-guard', t => /^(?:Edit|Write|MultiEdit|NotebookEdit|Read|Grep|Glob|Agent|Task|Bash|PowerShell)$/.test(t), () => require('./saver-guard')],
  ['critic-gate', t => t === 'Skill', () => require('./critic-gate')],
  ['autopilot-guard', t => t === 'AskUserQuestion' || /ask_owner$/.test(t), () => require('./autopilot-guard')],
  ['file-lock', t => /^(?:Edit|Write|MultiEdit|NotebookEdit)$/.test(t), () => require('./file-lock')],
];

function main() {
  runHook('pre-tool', () => {
    const input = readInput();
    // file-lock runs only when no other check refused the edit: a refused edit must not leave a lock behind.
    let denies = runChecks(CHECKS.filter(c => c[0] !== 'file-lock'), input).filter(r => r.kind === 'deny');
    if (!denies.length) denies = runChecks(CHECKS.filter(c => c[0] === 'file-lock'), input).filter(r => r.kind === 'deny');
    // A context-guard deny (CTX-HARD, CTX-SOFT, BG-RESULT-FILE: exit 2 + one stderr line) wins over every other deny: stdout is ignored on exit 2.
    const hard = denies.find(d => d.exit2);
    if (hard) return exitBlock(hard.reason);
    const [first, ...rest] = denies;
    if (first) deny([first.reason, ...rest.map(d => `[bajzi:${d.rule}] ${d.reason}`)].join('\n'), first.rule);
  });
}

if (require.main === module) main();
