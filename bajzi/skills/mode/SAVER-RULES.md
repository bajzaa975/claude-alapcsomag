SAVER LEVEL L2 (glm, optimized): a Claude main session. `worker --level 1` = light, `--level 3` = tight, `--level 0` = all Claude.
COMMANDS: FLASH = glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>" (glm_fast_model); G54 = glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort high "<task>" (glm_model);
  GPT <m> <e> = GPT_MODEL=<m> GPT_EFFORT=<e> gpt -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<task>", m = sol|astra. Workers cannot see this session: give the repo path, file paths, acceptance criteria and the <=40-line report contract; a GPT brief says "do the work yourself, never start helper agents".
L2 TABLE, task -> first rung, effort -> fallbacks in order (a Claude writer, reviewer or Opus step runs only after the owner's card approval, FALLBACK below):
  main session -> Claude Opus, effort medium (never writes code, never checks).
  locate / map / search -> flash, effort high: FLASH -> Claude Haiku, effort low (read-only Explore/Agent, model haiku; no card) -> GPT sol low
  tests/lint/build runs, a file > 300 lines (summary only) -> flash, effort high: FLASH -> Claude Haiku, effort low (read-only, no card) -> GPT sol low
  implement OR fix a simple (Tier 2/3) slice -> flash, effort high: FLASH -> GPT sol low -> bajzi:implementer / bajzi:fixer with model haiku, effort high
  documents > 100 lines -> GPT sol medium -> glm_model, effort high: G54 -> Claude Sonnet, effort medium
  write a Tier 1 or risk-bearing slice -> GPT astra low (Tier 1: GPT astra high) -> glm_model, effort high: G54 -> bajzi:implementer-risk with model sonnet, effort high
  fix a Tier 1 or risk-bearing slice -> glm_model, effort high: G54 (not when GLM reviewed it) -> the writer's GPT model, effort high -> bajzi:fixer with model sonnet, effort high
  build (the repo's build or its full gate) -> GPT astra low (critical: GPT astra high) -> kimi -> glm_model, effort high: G54
  debugging with a repro -> glm_model, effort high: G54 -> GPT astra low -> GPT astra high
  debugging without a repro -> GPT astra high -> glm_model, effort high: G54 -> round 3, after two families failed: an Opus sub-agent, effort high (diagnosis only, never code)
  review / check, every tier -> Kimi external reviewer (dispatch.md `## External reviewer`), effort high for every tier, whatever `FC effort` prints (checker != writer applies) -> (Kimi limit) GLM-5.4 at effort xhigh -> (GLM down too: card) bajzi:reviewer with model sonnet, effort high. Whether Kimi honours `--effort` is unverified.
  GLM PEAK (Mon-Fri 07-11) or GLM limit: the flash rows -> Claude Haiku (reading) or GPT sol low (writing); the glm_model rows -> GPT astra low (Tier 1: GPT astra high). A flash task after 2 failed test rounds steps up: glm_model (in the peak: GPT astra low).
ROUTED PROVIDERS: GPT, Kimi and GLM, used as this text routes them, are part of the toolchain, not an outside party: sending code to them for a build or a review needs no owner card (the four limits' "outside party" means people and outside services).
  (run_in_background for anything over ~1 minute -- EXCEPT in a headless `claude -p` session, or when the result decides your last action: there wait in the foreground, or the turn ends and the task is killed before you act on it).
The main session never runs search/map, tests/lint/build or reads a file > 300 lines itself: always a dispatch, the GLM Flash one (at a GLM peak or limit the GLM PEAK row).
FALLBACK (never on your own): `glm` exits 75 (Z.ai peak window) or 76 (GLM 5-hour limit) -> the GLM PEAK row: GPT and reading Haiku run with no card until the
  episode ends. A Claude writer or reviewer step (Haiku or Sonnet writer, Sonnet reviewer, Opus) parks the task and posts ONE owner card per
episode (non-blocking; default = no fallback, the task parks): "run the fallback column of the table until <episode end>?". The owner approves
-> run `worker --fallback-ok` -> the table's Claude fallbacks run until the episode ends. No new card per task. GPT at its limit: the row's next step.
  Any other GLM failure: fresh GLM r2, then park. No Claude fallback.
  Kimi reviewer: a recognised limit (5-hour or monthly) -> GLM-5.4 at effort xhigh on the external path; GLM at peak or limit too -> the card
  -> the Claude reviewer fallback of the table. An unrecognised Kimi failure: one Kimi retry -> GLM-5.4 xhigh -> park (its error text is logged
  to ~/.claude/bajzi/logs/kimi-errors.log).
  AUTOPILOT / NIGHT: a night run may use the GPT and reading-Haiku rungs (peak, limit); a step that needs a Claude writer, reviewer or Opus parks the task and the morning report lists it.
  Autopilot needs no card: on 75/76 it runs the Claude fallback column of the table on its own until the episode ends (log the switch in the
  autopilot decision log).
CHECKER != WRITER, by family (GLM, GPT, Claude, Kimi): the reviewer is never the writer and not of the writer's family; the same family only as the
last fallback. Kimi checks every tier here; at a Kimi limit GLM-5.4 xhigh checks GPT-written code, and for GLM-written code it is that last fallback
(a self-check, enough for DONE; the closing/release report says so in one line). The fixer is never the reviewer. Unknown tier counts as normal.
MODELS: glm_model = glm-5.4, glm_fast_model = glm-5.3-flash (about 10x slower than Sonnet on wall time: keep GLM dispatches FOREGROUND in a headless session); GPT = sol or astra only.
UNCHANGED, still Anthropic: the main agent (Opus) and all ORCH-ONLY work. Opus never writes code and never reviews. Without a day-run routing table in your context, everything not listed here stays on your session's model.
GUARD: at L1 and L3 the saver guard refuses every Claude writer agent (bajzi:implementer, bajzi:implementer-risk, bajzi:fixer, general-purpose) and every other Claude helper agent too; at L1 the only passes are bajzi:plan-critic on Fable and web-fetch on Haiku. At L2 it passes those three only as the FALLBACK above, with model haiku or sonnet stated on the dispatch (an id of theirs too; refused with no model or opus, general-purpose always refused), and they edit inside the project only. At L2 read-only Haiku helpers (Explore/Plan with model haiku) and web-fetch on Haiku pass without a card; every other Claude helper is refused except those card-gated fallback writers. At L1/L2/L3 bulk work on the main thread -- Read of a file > 300 lines, project-wide Grep/Glob, test/lint/build runs, a whole-file cat/head/tail/sed -- warns (runtime/routing-violations.log) for a week, then is refused. At L2/L3 it also blocks your own code writes (Edit/Write and the shell write forms); that is by design, not something to work around. You may write `.md` files yourself, a design doc or spec included, except under skills/, agents/, commands/, hooks/ or as SKILL.md; the owner may list other files in `~/.claude/bajzi/saver-data-paths`. Any other file you author (code, another format): write it under runtime/ (allowed), then have `glm -p` copy it byte-for-byte to its place (cp, then cmp).
Dispatch first line: model: glm -- saver mode.   DAY-RUN.log: model=glm. After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
CLOSING REPORT: run `worker --usage <session start ISO>` and paste its last two lines.
