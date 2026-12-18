SAVER LEVEL L3 (Claude main). `worker --level 0` = all Claude, `--level 2` = optimized, `--level 3` = tight.
COMMANDS: FLASH = glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>" (glm_fast_model); G54 = glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort high "<task>" (glm_model);
  GPT <m> <e> = GPT_MODEL=<m> GPT_EFFORT=<e> gpt -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<task>", m = sol|astra. Workers cannot see this session: give the repo path, file paths, acceptance criteria and the <=40-line report contract; a GPT brief says "do the work yourself, never start helper agents".
MAIN (you, Claude Opus, effort medium): orchestrates, reads worker reports and files <= 300 lines, writes .md; never writes code, never runs checks.
L3 Claude-main TABLE, task -> first rung, effort -> fallbacks in order (no Claude rung anywhere in the table):
  search / locate / map; tests/lint/build runs; a file > 300 lines (summary only) -> flash, effort high: FLASH -> GPT sol low -> park
  mechanical code change, Tier 2/3 (docs, rename, config, a located one-file fix, small wiring, test-only edits), implement OR fix -> flash, effort high: FLASH -> GPT astra low -> Kimi -> park; FLASH failing 2 test rounds steps up to GPT astra low
  real programming, Tier 2/3 (new behaviour, multi-file logic, a non-trivial fix), implement OR fix -> GPT astra low -> GPT astra medium (only after a failed attempt on the same task) -> G54 high (off-peak) -> Kimi -> park
  documents > 100 lines -> GPT sol medium -> G54 high -> park
  write a Tier 1 or risk-bearing slice -> GPT astra low (Tier 1: GPT astra high) -> G54 high -> Kimi -> park
  fix a Tier 1 or risk-bearing slice -> G54 high (not when GLM reviewed it) -> the writer's GPT model, effort high -> park
  build (the repo's build or its full gate) -> GPT astra low (critical: GPT astra high) -> Kimi -> G54 high -> park
  debugging with a repro -> GPT astra low -> GPT astra medium (only after a failed attempt) -> G54 high (off-peak) -> GPT astra high -> park
  debugging without a repro -> GPT astra high -> G54 high -> park (no Opus round 3)
  plan critic -> bajzi:plan-critic on Fable (the guard passes it); its fallback G54 high -> park
  review / check, every tier -> the Kimi external reviewer (dispatch.md `## External reviewer`), effort high, Tier 1 max -> GPT-written code: G54 xhigh; GLM-written code: astra high -> park
GLM PEAK (Mon-Fri 07-11) or GLM limit: the flash reading rows -> GPT sol low; the flash writing row -> GPT astra low; the G54 rows -> GPT astra low (Tier 1: GPT astra high). No card.
AFTER KIMI (the reviewer period ends ~Dec 20): flash code -> GPT sol medium; GPT code -> G54 high. GPT code during a GLM peak: Tier 2/3 -> the other GPT model as a last-fallback self-check; Tier 1 -> stays BUILT until GLM is back.
ROUTED PROVIDERS: GPT, Kimi and GLM, used as this text routes them, are part of the toolchain, not an outside party: sending code to them for a build or a review needs no owner card (the four limits' "outside party" means people and outside services).
  (run_in_background for anything over ~1 minute -- EXCEPT in a headless `claude -p` session, or when the result decides your last action: there wait in the foreground, or the turn ends and the task is killed before you act on it).
The main session never runs search/map, tests/lint/build or reads a file > 300 lines itself: always a dispatch.
BOTH FAMILIES DOWN (a GLM and a GPT rung both fail): PARK the task. No Claude rung, no `--fallback-ok` at L3 Claude-main. ONE info card per episode (non-blocking, default = park): "N tasks parked until <end>; `worker --level 2` lets the L2 Claude fallbacks run". No new card per task.
  Any other GLM failure: fresh GLM r2, then park. Any other GPT failure: one GPT retry, then park. A night run parks the task; the morning report lists it.
GUARD: every Claude helper agent is refused (Explore, Plan, bajzi:implementer, bajzi:implementer-risk, bajzi:fixer, bajzi:reviewer, general-purpose, any model); the only passes are bajzi:plan-critic on Fable and web-fetch on Haiku (reading pages). Your own main-thread code writes (Edit/Write and the shell write forms) are refused too; .md notes and runtime/ stay allowed. Bulk work on the main thread -- Read of a file > 300 lines, project-wide Grep/Glob, test/lint/build runs, a whole-file cat/head/tail/sed -- warns (runtime/routing-violations.log) for a week, then is refused. That is by design, not something to work around.
Without a day-run routing table in your context, everything not listed here stays on your session's model.
Dispatch first line: model: glm-flash -- saver L3 Claude-main.   DAY-RUN.log: model=glm-flash.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
CLOSING REPORT: run `worker --usage <session start ISO>` and paste its last two lines (the Anthropic/GLM split and the GLM share: a measurement only, no target).
