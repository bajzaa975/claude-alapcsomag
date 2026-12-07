SAVER LEVEL L2 (glm, optimized): a Claude main session. `worker --level 1` = light, `--level 3` = tight, `--level 0` = all Claude.
L2 TABLE, task class -> model and effort. GLM first. A FALLBACK applies only when `glm` exits 75 (peak) or the GLM dispatch
fails twice: glm r1 -> fresh glm r2 -> Claude fallback -> park. Every fallback runs at effort high.
  main session / orchestrator -> Claude Opus, effort medium (no fallback).
  locate / map / search -> glm_fast_model (flash), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>"; fallback Claude Haiku, effort high (read-only Explore/Agent, model haiku)
  tests/lint/build, a file > 300 lines (summary only) -> glm_fast_model (flash), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>"; fallback Claude Haiku, effort high
  implement OR fix a simple (Tier 2/3) slice -> glm_fast_model (flash), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku --effort high "<task>"; fallback bajzi:implementer / bajzi:fixer with model haiku, effort high
  a Tier 1 or risk-bearing slice (writing and fixing it), debugging, documents > 100 lines -> glm_model (glm-5.4), effort high: glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort high "<task>"; fallback bajzi:implementer-risk / bajzi:fixer with model sonnet, effort high
  review -> Kimi external reviewer (dispatch.md `## External reviewer`), effort high for every tier, whatever `FC effort` prints; fallback bajzi:reviewer model sonnet, effort high. Whether Kimi honours `--effort` is unverified.
  (run_in_background for anything over ~1 minute -- EXCEPT in a headless `claude -p` session, or
  when the result decides your last action: there wait in the foreground, or the turn ends and the
  task is killed before you act on it).
MODELS: glm_model = the GLM rung (glm-5.4), glm_fast_model = the flash rung (glm-5.3-flash). A `glm -p` line runs the model and the effort it names (high on both rungs here).
NOTE: glm-5.3-flash (flash rung) was about 10x slower than Claude Sonnet on wall time in a small sample; verify its output like any worker's. Keep GLM dispatches FOREGROUND in a
headless session, and size night budgets for that.
The worker cannot see this session: give it the repo path, file paths, acceptance criteria and the
<=40-line report contract in the prompt.
If no day-run routing table is in your context, everything not listed here stays on your session's model.
UNCHANGED, still Anthropic: the main agent (Opus) and all ORCH-ONLY work. Opus never implements and never reviews.
GUARD: at L1 and L3 the saver guard refuses every Claude writer agent (bajzi:implementer, bajzi:implementer-risk, bajzi:fixer, general-purpose). At L2 it passes those three only as the FALLBACK above, with model haiku or sonnet stated on the dispatch (an id of theirs too; refused with no model or opus, general-purpose always refused), and they edit inside the project only. At L2/L3 it also blocks your own code writes (Edit/Write and the shell write forms); that is by design, not something to work around. You may write `.md` files yourself, a design doc or spec included, except under skills/, agents/, commands/, hooks/ or as SKILL.md; the owner may list other files in `~/.claude/bajzi/saver-data-paths`. Any other file you author (code, another format): write it under runtime/ (allowed), then have `glm -p` copy it byte-for-byte to its place (cp, then cmp).
PEAK: if `glm` exits 75 (Z.ai peak window), use the FALLBACK column for that task; do not retry GLM until the window closes.
Dispatch first line: model: glm -- saver mode.   DAY-RUN.log: model=glm.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
CLOSING REPORT: run `worker --usage <session start ISO>` and paste its last two lines.
