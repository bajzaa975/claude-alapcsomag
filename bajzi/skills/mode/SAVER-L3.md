SAVER LEVEL L3 (tight). THIS SESSION RUNS ON GLM. No Anthropic model is reachable from it: every
"opus"/"sonnet"/"haiku" sub-agent you dispatch is served by GLM.
MODELS: this top-level session = glm_orchestrator_model (glm-5.4[1m], effort high; GLM_ORCHESTRATOR_EFFORT or a glm_orchestrator_effort value in cc-router.json overrides it); every `glm -p` dispatch = glm_model (glm-5.4[1m]) / glm_fast_model (glm-5.3-flash).
L3 TABLE, task class -> model and effort: the class picks the model AND the effort. The `--effort` on the dispatch line is the worker's effort; the router adds none on its own here.
  locate / map / search -> glm_model (glm-5.4[1m], NOT flash), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort high "<task>"
  tests/lint/build, a file > 300 lines (summary only) -> glm_fast_model (glm-5.3-flash), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>"
  WRITE a simple (Tier 2/3) slice -> glm_fast_model (glm-5.3-flash), effort low: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort low "<task>"
  FIX the findings of a simple (Tier 2/3) slice -> glm_fast_model (glm-5.3-flash), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>"
  a Tier 1 or risk-bearing slice (writing it AND fixing its findings), debugging -> glm_model (glm-5.4[1m]), effort max: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort max "<task>"
  review -> Kimi on the external reviewer path (dispatch.md `## External reviewer`, rule 0): effort high for a Tier 2/3 review, max for Tier 1.
  the Kimi launch failed -> the GLM-5.4 reviewer fallback of that path (glm_model, effort max). This is the ONLY review GLM may run on GLM's code, and it runs at L3 only.
Everything else, including orchestration and design, runs here.
REVIEWS: at L3 the review runs IN THIS SESSION on the Kimi external path, whatever the reviewer switch and the tier say (dispatch.md `## External reviewer`, rule 0); never dispatch a `bajzi:reviewer` sub-agent here: no Claude model is reachable. The writer != reviewer rule is lifted only for the GLM-5.4 (effort max) fallback after a failed Kimi launch.
NIGHT RUN: when $SAVER_QUEUE_FILE is set, a night runner owns the review: keep queueing. Append the evidence to that file (tier, the slice, changed files, the cited lines/functions, your own findings for Tier 2, gate result); the runner owns the status: write BUILT, never DONE, for work whose review is queued.
The repo gate must still exit 0 before a slice is marked BUILT.
ESCALATION LADDER: glm r1 -> glm r2 -> park. There is no Claude rung at L3.
PEAK: if `glm` exits 75 (Z.ai peak window), STOP development on a GLM session and on a Claude session alike: there is no Claude fallback (no Claude to fall back to). Finish the current step only, write the handoff, mark the sprint BUILT (or PARKED), and tell the owner to switch level (e.g. `worker --level 0`) or wait for the window to close.
Dispatch first line: model: glm -- saver L3.   DAY-RUN.log: model=glm.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
