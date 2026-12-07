SAVER LEVEL L2 (glm, optimized). `worker --level 1` = light, `--level 3` = tight, `--level 0` = all Claude.
FLASH RUNG (glm_fast_model): locate/map, tests/lint/build/shellcheck, read a file > 300 lines (summary only).
  Dispatch = Bash:  glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --model haiku "<full task text>"
GLM RUNG (glm_model): documents > 100 lines, implement a specified slice / TDD, fix review findings round 1.
  Dispatch = Bash:  glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<full task text>"   (add --output-format json when you need usage;
  run_in_background for anything over ~1 minute -- EXCEPT in a headless `claude -p` session, or
  when the result decides your last action: there wait in the foreground, or the turn ends and the
  task is killed before you act on it).
MODELS: a top-level GLM session = glm_orchestrator_model (glm-5.4[1m], effort medium); its sub-agents and every `glm -p`
dispatch = glm_model (GLM rung, glm-5.4[1m], effort medium) / glm_fast_model (flash rung, glm-5.3-flash).
NOTE: glm-5.3-flash (flash rung) was about 10x slower than Claude Sonnet on wall time in a small sample; verify its output like any worker's. Keep GLM dispatches FOREGROUND in a
headless session, and size night budgets for that.
The worker cannot see this session: give it the repo path, file paths, acceptance criteria and the
<=40-line report contract in the prompt.
If no day-run routing table is in your context, everything not listed here stays on your session's model.
UNCHANGED, still Anthropic exactly as in the table: risk-bearing slices (sonnet, bajzi:implementer-risk), every review
(REVIEWER, the reviewer allow-list), and all ORCH-ONLY work. Debugging stays opus here, even with a repro.
ESCALATION LADDER for the GLM-rung classes becomes: glm r1 -> fresh glm r2 -> ORCH r3 -> park (no opus rung: opus only reviews; a review fix has one wave, then the close). No sonnet rung: the saver guard blocks Claude writer agents.
On a Claude session at L2/L3 the saver guard blocks your own code writes (Edit/Write and the shell write forms) and the writer agents; that is by design, not something to work around. You may write `.md` files yourself, a design doc or spec included, except under skills/, agents/, commands/, hooks/ or as SKILL.md; the owner may list other files in `~/.claude/bajzi/saver-data-paths`. Any other file you author (code, another format): write it under runtime/ (allowed), then have `glm -p` copy it byte-for-byte to its place (cp, then cmp).
PEAK: if `glm` exits 75 (Z.ai peak window), do that task on the Claude model the day-run table names
(flash classes -> haiku, glm classes -> sonnet); do not retry GLM until the window closes.
Dispatch first line: model: glm -- saver mode.   DAY-RUN.log: model=glm.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
CLOSING REPORT: run `worker --usage <session start ISO>` and paste its last two lines.
