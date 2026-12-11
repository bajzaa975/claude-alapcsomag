SAVER LEVEL L3 (tight): a Claude main session on Sonnet at effort high. `worker --level 2` = optimized, `--level 0` = all Claude.
A session that reached L3 through a level switch while on Opus: ask the owner to run /model sonnet.
L3 TABLE, task -> GLM rung, effort -> Claude fallback (the last column runs only after the owner's card approval, FALLBACK below):
  main session -> Claude Sonnet, effort high (never writes code, never checks).
  locate / map / search -> glm_fast_model (flash), effort low: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort low "<task>" -> Claude Haiku, effort low (read-only Explore/Agent, model haiku)
  tests/lint/build -> glm_fast_model (flash), effort low: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort low "<task>" -> Claude Haiku, effort low
  a file > 300 lines (summary only) -> glm_fast_model (flash), effort medium: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort medium "<task>" -> Claude Haiku, effort low
  implement OR fix a simple (Tier 2/3) slice -> glm_fast_model (flash), effort medium: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort medium "<task>" -> bajzi:implementer / bajzi:fixer with model sonnet, effort medium
  a Tier 1 or risk-bearing slice (writing and fixing it), debugging, documents > 100 lines -> glm_model (glm-5.4), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort high "<task>" -> bajzi:implementer-risk / bajzi:fixer with model sonnet, effort high
  check normal (code the flash model wrote: Tier 2/3, unknown tier) -> GLM-5.4, effort high, on the external path (dispatch.md `## External reviewer`, rule 0) -> (card) bajzi:reviewer with model sonnet, effort medium
  check critical (code GLM-5.4 wrote, explicit Tier 1) -> Kimi, effort high -> (Kimi limit) GLM-5.4 at effort xhigh -> (GLM down too: card) bajzi:reviewer with model sonnet, effort high
ROUTED PROVIDERS: GPT, Kimi and GLM, used as this text routes them, are part of the toolchain, not an outside party: sending code to them for a build or a review needs no owner card (the four limits' "outside party" means people and outside services).
  (run_in_background for anything over ~1 minute -- EXCEPT in a headless `claude -p` session, or
  when the result decides your last action: there wait in the foreground, or the turn ends and the
  task is killed before you act on it).
The main session never runs search/map, tests/lint/build or reads a file > 300 lines itself: always the GLM Flash dispatch.
FALLBACK (never on your own): `glm` exits 75 (Z.ai peak window) or 76 (GLM 5-hour limit) -> park the task and post ONE owner card per
episode (non-blocking; default = no fallback, the task parks): "run the fallback column of the table until <episode end>?". The owner approves
-> run `worker --fallback-ok` -> the table's Claude fallbacks run until the episode ends. No new card per task.
  Any other GLM failure: fresh GLM r2, then park. No Claude fallback.
  Kimi reviewer: a recognised limit (5-hour or monthly) -> GLM-5.4 at effort xhigh on the external path; GLM at peak or limit too -> the card
  -> the Claude reviewer fallback of the table. An unrecognised Kimi failure: one Kimi retry -> GLM-5.4 xhigh -> park (its error text is logged
  to ~/.claude/bajzi/logs/kimi-errors.log).
  AUTOPILOT / NIGHT: a night run stays GLM-only: every fallback condition (peak, limit) parks the task and the morning report lists it.
  Autopilot needs no card: on 75/76 it runs the Claude fallback column of the table on its own until the episode ends (log the switch in the
  autopilot decision log).
CHECKER != WRITER: code Flash wrote (Tier 2/3, unknown tier) -> GLM-5.4 checks it; anything GLM-5.4 wrote (Tier 1, debugging, documents > 100
lines) -> Kimi checks it. Unknown tier counts as normal. Kimi limit on Tier 1: a GLM-5.4 xhigh self-check is enough for DONE; the
closing/release report says so in one line.
MODELS: glm_model = the GLM rung (glm-5.4), glm_fast_model = the flash rung (glm-5.3-flash). A `glm -p` line runs the model and the effort it names.
NOTE: glm-5.3-flash (flash rung) was about 10x slower than Claude Sonnet on wall time in a small sample; verify its output like any worker's. Keep GLM dispatches FOREGROUND in a
headless session, and size night budgets for that.
The worker cannot see this session: give it the repo path, file paths, acceptance criteria and the
<=40-line report contract in the prompt.
If no day-run routing table is in your context, everything not listed here stays on your session's model.
GUARD: the saver guard refuses every Claude writer agent here (bajzi:implementer, bajzi:implementer-risk, bajzi:fixer, general-purpose) and your own code writes (Edit/Write and the shell write forms); that is by design, not something to work around. It passes those three only as the FALLBACK above, with model sonnet stated on the dispatch (an id of its too; refused with no model, haiku or opus), and they edit inside the project only. You may write `.md` files yourself, a design doc or spec included, except under skills/, agents/, commands/, hooks/ or as SKILL.md; the owner may list other files in `~/.claude/bajzi/saver-data-paths`. Any other file you author (code, another format): write it under runtime/ (allowed), then have `glm -p` copy it byte-for-byte to its place (cp, then cmp).
Dispatch first line: model: glm -- saver L3.   DAY-RUN.log: model=glm.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
