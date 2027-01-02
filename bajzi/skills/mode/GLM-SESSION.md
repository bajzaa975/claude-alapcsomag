SAVER LEVEL L3 (tight). THIS SESSION RUNS ON GLM. No Anthropic model is reachable from it: every
"opus"/"sonnet"/"haiku" sub-agent you dispatch is served by GLM.
MODELS: this top-level session = glm_orchestrator_model (glm-5.4[1m], effort high; GLM_ORCHESTRATOR_EFFORT or a glm_orchestrator_effort value in cc-router.json overrides it); every `glm -p` dispatch = glm_model (glm-5.4[1m]) / glm_fast_model (glm-5.3-flash).
L3 TABLE, task class -> model and effort: the class picks the model AND the effort. The `--effort` on the dispatch line is the worker's effort; the router adds none on its own here.
  locate / map / search -> glm_model (glm-5.4[1m], NOT flash), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort high "<task>"
  tests/lint/build, a file > 300 lines (summary only) -> glm_fast_model (glm-5.3-flash), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>"
  WRITE a simple (Tier 2/3) slice -> glm_fast_model (glm-5.3-flash), effort low: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort low "<task>"
  FIX the findings of a simple (Tier 2/3) slice -> glm_fast_model (glm-5.3-flash), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>"
  real programming (Tier 2/3) -> use the same GLM commands as above: WRITE on Flash low, FIX on Flash high. Only the GPT fallback differs.
  a Tier 1 or risk-bearing slice (writing it), debugging -> glm_model (glm-5.4[1m]), effort max: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort max "<task>"
  review -> GPT -> G54 xhigh; GLM flash -> GPT sol medium; G54 or explicit GLM Tier 1 -> GPT astra high.
  GPT down -> GLM-5.4 max as last-fallback self-check; both down -> park.
Everything else, including orchestration and design, runs here.
REVIEWS: the review runs IN THIS SESSION by writer family (dispatch.md `## External reviewer`), ignoring the switch. GLM down on GPT-written work -> park. No Claude reviewer.
For mixed/unknown use GPT-written; split known ranges. Fix in the writer family: a fix never crosses into the reviewer's family. fix a Tier 1 or risk-bearing slice -> GPT-written: the writer's GPT model high; GLM-written: G54 high -> park.
ROUTED PROVIDERS: GPT and GLM, used as this text routes them, are part of the toolchain, not an outside party: sending code to them for a build or a review needs no owner card (the four limits' "outside party" means people and outside services).
NIGHT RUN: when $SAVER_QUEUE_FILE is set, a night runner owns the review: keep queueing. Append the evidence to that file (tier, the slice, changed files, the cited lines/functions, your own findings for Tier 2, gate result); the runner owns the status: write BUILT, never DONE, for work whose review is queued.
The repo gate must still exit 0 before a slice is marked BUILT.
WRITES ONLY — ESCALATION LADDER: glm r1 -> glm r2 -> for a WRITE the GPT fallback -> park. There is no Claude rung at L3.
WRITE FALLBACK CONDITIONS: `glm` exits 75 (Z.ai peak window), 76 (quota) or 77 (owner) -> for a WRITE the GPT fallback first: `GPT_MODEL=sol GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<task>"` for a simple (Tier 2/3) write or fix -> GPT sol high -> real programming (GPT astra low); advance after each failed attempt. Simple means mechanical (docs, rename, config, located one-file fix, small wiring, test-only); if unclear, use real programming. For real programming use `GPT_MODEL=astra GPT_EFFORT=low gpt -p` with the same permission and settings flags; `GPT_MODEL=astra GPT_EFFORT=high gpt -p ...` for a risky one; GPT down too -> park the task and report it (a night run lists it in the morning report); go on when the episode ends. No Claude fallback from a GLM session: there is no Claude to fall back to.
Dispatch first line: model: glm -- saver L3.   DAY-RUN.log: model=glm.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
