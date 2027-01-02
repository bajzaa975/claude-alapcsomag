SAVER LEVEL L3 (tight). THIS SESSION RUNS ON GPT (the local router, Sol or Astra), and this is the DEFAULT L3 main: a tight session starts here unless it was started with `worker --claude` (then SAVER-L3.md applies). No Anthropic model is reachable from it: every
"opus"/"sonnet"/"haiku" sub-agent you dispatch is served by GPT. This block is the GPT counterpart of the Claude L3 text: the same roles, the GPT launcher instead of `glm`.
MODELS: this top-level session = the model it was started with (GPT_MODEL sol|astra, effort GPT_EFFORT low|medium|high). Builders = `gpt -p` with GPT_MODEL=astra, GPT_EFFORT=high for a critical or Tier 1 build/fix, GPT_MODEL=astra, GPT_EFFORT=low for other builds.
GLM COMMANDS (the second writer family): FLASH = glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>" (glm_fast_model); G54 = glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort high "<task>" (glm_model).
TABLE, task class -> model and effort -> fallback (the class picks the model AND the effort; a `gpt -p` line carries its own GPT_MODEL and GPT_EFFORT):
  locate / map / search, tests/lint/build, a file > 300 lines (summary only) -> a read-only sub-agent of this session (served by GPT), effort low; paths, counts and the first failing assertion only -> GLM flash high: FLASH -> park.
  WRITE or FIX a simple (Tier 2/3) slice -> GLM flash high: FLASH -> GPT sol high -> real programming (GPT astra low); step up from FLASH after 2 failed test rounds.
  Simple means mechanical (docs, rename, config, located one-file fix, small wiring, test-only); if unclear, use real programming. For Sol use the programming command below with GPT_MODEL=sol and GPT_EFFORT=low or high. Advance after each failed Sol attempt.
  real programming (Tier 2/3) -> GPT_MODEL=astra GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<task>" -> GLM flash high: FLASH -> park. Exception: after Sol high, never return to FLASH; park if the GPT programming attempts fail or GPT is unavailable.
  a Tier 1 or risk-bearing slice, critical build, debugging without a repro -> GPT_MODEL=astra GPT_EFFORT=high gpt -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<task>" -> glm_model high: G54 -> park.
  documents > 100 lines -> GPT_MODEL=sol GPT_EFFORT=medium gpt -p ... -> glm_model high: G54.
  debugging with a repro -> glm_model high off-peak: G54 -> GPT astra high.
  plan critic (when astra wrote the plan) -> glm_model high: G54 -> park.
  review -> GPT -> G54 xhigh; GLM flash -> GPT sol medium; G54 or explicit GLM Tier 1 -> GPT astra high.
Everything else, including orchestration and design, runs here.
BUILDERS RUN ALONE: a `gpt -p` builder starts no helper agents (the saver guard refuses its Agent/Task calls); the brief says "do the work yourself, never start helper agents". Give it the repo path, file paths, acceptance criteria and the <=40-line report contract: it cannot see this session.
REVIEWS: the review runs IN THIS SESSION by writer family (dispatch.md `## External reviewer`), ignoring the switch. GLM down -> GPT-written work stays BUILT until GLM is back. No Claude reviewer.
For mixed/unknown use GPT-written; split known ranges. Fix in the writer family: a fix never crosses into the reviewer's family. fix a Tier 1 or risk-bearing slice -> GPT-written: the writer's GPT model high; GLM-written: G54 high -> park.
ROUTED PROVIDERS: GPT and GLM, used as this text routes them, are part of the toolchain, not an outside party: sending code to them for a build or a review needs no owner card (the four limits' "outside party" means people and outside services).
NIGHT RUN: when $SAVER_QUEUE_FILE is set, a night runner owns the review: keep queueing. Append the evidence to that file (tier, the slice, changed files, the cited lines/functions, your own findings for Tier 2, gate result); the runner owns the status: write BUILT, never DONE, for work whose review is queued.
The repo gate must still exit 0 before a slice is marked BUILT.
WRITES ONLY (except the simple row) — ESCALATION LADDER: gpt r1 -> gpt r2 (Astra for a critical fix) -> the table's GLM rung -> park. There is no Claude rung here.
GLM PEAK (Mon-Fri 06:00-10:00 UTC) or GLM limit or Flash off: the flash writing row -> GPT sol low -> GPT sol high -> real programming (GPT astra low). Other GLM rungs: queue until available or park; GPT rungs are unaffected.
WRITE FALLBACK CONDITIONS: `gpt` is unreachable or off (76/77: do not retry) -> the table's GLM rung (FLASH for a simple slice, G54 for a risky one); GPT and GLM both down -> park the task and report it (a night run lists it in the morning report); go on when the episode ends. No Claude fallback from a GPT session: there is no Claude to fall back to.
Dispatch first line: model: gpt -- saver L3.   DAY-RUN.log: model=gpt.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
