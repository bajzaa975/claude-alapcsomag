SAVER LEVEL L3 (tight). THIS SESSION RUNS ON GLM. No Anthropic model is reachable from it: every
"opus"/"sonnet"/"haiku" sub-agent you dispatch is served by GLM.
MODELS: this top-level session = glm_orchestrator_model (glm-5.4[1m], effort medium); every sub-agent and every `glm -p` dispatch = glm_model (glm-5.4[1m]) / glm_fast_model (glm-5.3-flash).
PRECEDENCE: at L3 this block OVERRIDES the day-run REVIEW LOOP and its "review, once per sprint ... -> REVIEWER" row. Queuing the review IS how that row is met at L3; no sub-agent here is an Opus review, whatever model name it was given.
FLASH RUNG: locate/map, tests/lint/build/shellcheck, long-file summaries (summary only) -> glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku "<task>".
Implement or fix a simple (Tier 2/3) slice -> the flash-rung dispatch above; a Tier 1 or risk-bearing slice, its fix rounds and debugging -> glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<task>" (glm_model).
Everything else, including orchestration, runs here.
REVIEWS: do NOT dispatch review sub-agents, and never call anything a review. For every review the
work owes (the sprint's one review over its whole range, two rounds max), APPEND the evidence to
the queue file named in $SAVER_QUEUE_FILE (or, when unset, runtime/review-queue/<sprint>.md):
tier, the slice, changed files, the cited lines/functions, your own findings for Tier-2, gate result.
The runner owns the status: never write DONE for work whose review is queued; write BUILT.
The repo gate must still exit 0 before a slice is marked BUILT.
ESCALATION LADDER: glm r1 -> glm r2 -> append the slice to the queue file with status PARKED and move on. There is no Opus rung at L3.
PEAK: if `glm` exits 75 on a Claude session (the L3 mismatch line is above), dispatch the ORIGINAL Agent call again: the peak window is the counted Claude fallback. On a session that itself runs on GLM there is no Claude to fall back to: finish the current step only, write the handoff, mark the sprint BUILT (or PARKED), and stop.
Dispatch first line: model: glm -- saver L3.   DAY-RUN.log: model=glm.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
