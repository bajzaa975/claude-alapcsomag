SAVER LEVEL L3 (Claude main). `worker --level 0` = all Claude, `--level 2` = optimized, `--level 3` = tight.
COMMANDS: FLASH = glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>" (glm_fast_model); G54 = glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort high "<task>" (glm_model);
  GPT <m> <e> = GPT_MODEL=<m> GPT_EFFORT=<e> gpt -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<task>", m = sol|astra. Workers cannot see this session: give the repo path, file paths, acceptance criteria and the <=40-line report contract; a GPT brief says "do the work yourself, never start helper agents".
MAIN (you, Claude Opus, effort medium): orchestrates, reads worker reports and files <= 300 lines, writes .md; never writes code, never runs checks.
L3 Claude-main TABLE, task -> first rung, effort -> fallbacks in order (no Claude rung anywhere in the table):
  search / locate / map; tests/lint/build runs; a file > 300 lines (summary only) -> flash, effort high: FLASH -> GPT sol low -> park
  mechanical code change, Tier 2/3 (docs, rename, config, a located one-file fix, small wiring, test-only edits), implement OR fix -> flash, effort high: FLASH -> GPT sol high -> real programming (GPT astra low); step up from FLASH after 2 failed test rounds
  real programming, Tier 2/3 (new behaviour, multi-file logic, a non-trivial fix), implement OR fix -> GPT astra low -> GPT astra medium (only after a failed attempt on the same task) -> G54 high (off-peak) -> park
  If unclear, use real programming. Flash off: use the GLM PEAK writing row. A failed Sol attempt advances one step.
  documents > 100 lines -> GPT sol medium -> G54 high -> park
  write a Tier 1 or risk-bearing slice -> GPT astra low (Tier 1: GPT astra high) -> G54 high -> park
  fix a Tier 1 or risk-bearing slice -> GPT-written: the writer's GPT model high; GLM-written: G54 high -> park
  build (the repo's build or its full gate) -> GPT astra low (critical: GPT astra high) -> G54 high -> park
  debugging with a repro -> GPT astra low -> GPT astra medium (only after a failed attempt) -> G54 high (off-peak) -> GPT astra high -> park
  debugging without a repro -> GPT astra high -> G54 high -> park (no Opus round 3)
  plan critic -> bajzi:plan-critic on Fable (the guard passes it); its fallback G54 high -> park
  review / check, every tier -> GPT -> G54 xhigh; GLM flash -> GPT sol medium; G54 or explicit GLM Tier 1 -> GPT astra high.
GLM PEAK (Mon-Fri 06:00-10:00 UTC) or GLM limit: the flash reading rows -> GPT sol low; the flash writing row -> GPT sol low -> GPT sol high -> real programming (GPT astra low); the G54 rows -> GPT astra low (Tier 1: GPT astra high). No card.
REVIEW DOWN (75/76/77, limit, peak or failure after one fresh retry): GPT-written, GLM down -> Tier 2/3: other GPT model as last-fallback self-check; Tier 1 stays BUILT until GLM is back. GLM-written, GPT down -> park.
Mixed/unknown = GPT; split known ranges. Fix rules override rungs: a fix never crosses into the reviewer's family.
ROUTED PROVIDERS: GPT and GLM, used as this text routes them, are part of the toolchain, not an outside party: sending code to them for a build or a review needs no owner card (the four limits' "outside party" means people and outside services).
  (run_in_background for anything over ~1 minute -- EXCEPT in a headless `claude -p` session, or when the result decides your last action: there wait in the foreground, or the turn ends and the task is killed before you act on it).
The main session never runs search/map, tests/lint/build or reads a file > 300 lines itself: always a dispatch.
Failed tests follow the task row; the following park rules cover worker outages, not failed tests.
BOTH FAMILIES DOWN (a GLM and a GPT rung both fail): PARK the task. No Claude rung, no `--fallback-ok` at L3 Claude-main. ONE info card per episode (non-blocking, default = park): "N tasks parked until <end>; wait for a provider to return". No new card per task.
  Outside review: Any other GLM failure: fresh GLM r2, then park. Any other GPT failure: one GPT retry, then park. A night run parks the task; the morning report lists it.
GUARD: every Claude helper agent is refused (Explore, Plan, bajzi:implementer, bajzi:implementer-risk, bajzi:fixer, bajzi:reviewer, general-purpose, any model); the only passes are bajzi:plan-critic on Fable and web-fetch on Haiku (reading pages). Your own main-thread code writes (Edit/Write and the shell write forms) are refused too; .md notes and runtime/ stay allowed. Bulk work on the main thread -- Read of a file > 300 lines, project-wide Grep/Glob, test/lint/build runs, a whole-file cat/head/tail/sed -- warns (runtime/routing-violations.log) for a week, then is refused. That is by design, not something to work around.
Without a day-run routing table in your context, everything not listed here stays on your session's model.
Dispatch first line: model: glm-flash -- saver L3 Claude-main.   DAY-RUN.log: model=glm-flash.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
CLOSING REPORT: run `worker --usage <session start ISO>` and paste its last two lines (the Anthropic/GLM split and the GLM share: a measurement only, no target).
