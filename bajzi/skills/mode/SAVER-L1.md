SAVER LEVEL L1 (light). `worker --level 0` = all Claude, `--level 2` = optimized, `--level 3` = tight.
FLASH RUNG (glm_fast_model): locate/map, tests/lint/build/shellcheck, read a file > 300 lines (summary only), implement or fix a simple (Tier 2/3) slice.
Dispatch = Bash:  glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku "<full task text>"   (run_in_background for anything over ~1 minute -- EXCEPT in a headless `claude -p` session or when the result decides your last action: wait in the foreground, or the turn ends and the task is killed).
GLM RUNG (glm_model, glm-5.4): a Tier 1 or risk-bearing slice, the fix rounds of one, debugging.
Dispatch = Bash:  glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<full task text>"
The worker cannot see this session: give it the repo path, file paths, acceptance criteria and the
<=40-line report contract in the prompt.
If no day-run routing table is in your context, everything not listed here stays on your session's model.
UNCHANGED, on Claude: the main agent (Opus), haiku for locate/map (the Explore agent is allowed), all ORCH-ONLY work, and reviews:
every review -> bajzi:reviewer with model sonnet, effort high (not Kimi, whatever the reviewer switch says; dispatch.md `## External reviewer` rule 1).
The review effort: at L1 and L2 it is always high, whatever `FC effort` prints; L3 follows SAVER-L3.md, L0 keeps `FC effort` (review/SKILL.md step 2).
No Claude writer at L1: the saver guard refuses bajzi:implementer, bajzi:implementer-risk, bajzi:fixer, general-purpose and every other
sub-agent; run that brief as `glm -p` (dispatch.md step 3, `saver-guard:` exception). Your own Edit/Write stays allowed at L1.
FALLBACK (never on your own): `glm` exits 75 (Z.ai peak window) or 76 (GLM 5-hour limit) -> park the task and post ONE owner card per
episode (non-blocking; default = no fallback, the task parks): "do the remaining GLM tasks of this session on Claude, in this thread, until <episode end>?". The owner approves
-> do the task YOURSELF in this thread until the episode ends, never a writer agent (the saver guard refuses them at L1, before and after the card). No new card per task.
  Autopilot needs no card: on 75/76 do the task yourself and log the switch in the autopilot decision log. A night run parks the task; the morning report lists it.
Dispatch first line: model: glm-flash -- saver L1.   DAY-RUN.log: model=glm-flash.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
CLOSING REPORT: run `worker --usage <session start ISO>` and paste its last two lines.
