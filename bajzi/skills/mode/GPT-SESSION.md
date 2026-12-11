SAVER LEVEL L3 (tight). THIS SESSION RUNS ON GPT (the local router, Sol or Astra). No Anthropic model is reachable from it: every
"opus"/"sonnet"/"haiku" sub-agent you dispatch is served by GPT. This block is the GPT counterpart of the Claude L3 text: the same roles, the GPT launcher instead of `glm`.
MODELS: this top-level session = the model it was started with (GPT_MODEL sol|astra, effort GPT_EFFORT low|medium|high). Builders = `gpt -p` with GPT_MODEL=astra, GPT_EFFORT=high for a critical or Tier 1 build/fix, GPT_MODEL=sol for the rest.
TABLE, task class -> model and effort (the class picks the model AND the effort; a `gpt -p` line carries its own GPT_MODEL and GPT_EFFORT):
  locate / map / search, tests/lint/build, a file > 300 lines (summary only) -> a read-only sub-agent of this session (served by GPT), effort low; paths, counts and the first failing assertion only.
  WRITE or FIX a simple (Tier 2/3) slice -> GPT_MODEL=sol GPT_EFFORT=high gpt -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<task>"
  a Tier 1 or risk-bearing slice, critical build/fix, debugging -> GPT_MODEL=astra GPT_EFFORT=high gpt -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<task>"
  review -> Kimi on the external reviewer path (dispatch.md `## External reviewer`, rule 0): effort high for a Tier 2/3 review, max for Tier 1; never the writer.
  the Kimi launch failed -> the GLM-5.4 reviewer fallback of that path (glm_model, effort max), outside the GLM peak window.
Everything else, including orchestration and design, runs here.
BUILDERS RUN ALONE: a `gpt -p` builder starts no helper agents (the saver guard refuses its Agent/Task calls); the brief says "do the work yourself, never start helper agents". Give it the repo path, file paths, acceptance criteria and the <=40-line report contract: it cannot see this session.
REVIEWS: the review runs IN THIS SESSION on the Kimi external path, whatever the reviewer switch and the tier say; never dispatch a `bajzi:reviewer` sub-agent here: no Claude model is reachable.
ROUTED PROVIDERS: GPT, Kimi and GLM, used as this text routes them, are part of the toolchain, not an outside party: sending code to them for a build or a review needs no owner card (the four limits' "outside party" means people and outside services).
NIGHT RUN: when $SAVER_QUEUE_FILE is set, a night runner owns the review: keep queueing. Append the evidence to that file (tier, the slice, changed files, the cited lines/functions, your own findings for Tier 2, gate result); the runner owns the status: write BUILT, never DONE, for work whose review is queued.
The repo gate must still exit 0 before a slice is marked BUILT.
ESCALATION LADDER: gpt r1 -> gpt r2 (Astra for a critical fix) -> park. There is no Claude rung here.
FALLBACK CONDITIONS: `gpt` is unreachable or at its limit -> use `kimi` for the build; Kimi at its limit too -> park the task and report it (a night run lists it in the morning report); go on when the episode ends. No Claude fallback from a GPT session: there is no Claude to fall back to. GLM is not part of this ladder, so the Z.ai peak window does not apply.
Dispatch first line: model: gpt -- saver L3.   DAY-RUN.log: model=gpt.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
