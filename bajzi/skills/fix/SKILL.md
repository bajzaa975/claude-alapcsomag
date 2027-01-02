---
name: fix
description: Fix a round-1 findings file, run the gate, commit, then round-2 re-review. Use on "/bajzi:fix <findings-file>", "fix the findings", or a round-1 review that returned findings.
---

# /bajzi:fix <runtime/findings/<slice-id>-r1.md>

Use the `bajzi:fixer` brief for every fix; you never fix the findings yourself. `FC` = `node "${CLAUDE_PLUGIN_ROOT}/lib/findings-cli.js"` (run from the repo root); the dispatch steps: `${CLAUDE_PLUGIN_ROOT}/skills/lib/dispatch.md`. On a Claude session at a saver level (L2-L3) `bajzi:fixer` is refused by the saver guard: keep the brief in the writer family (dispatch.md step 3, `saver-guard:` exception). Tier 1 or risk-bearing fixes by writer family: GPT-written: the writer's GPT model high; GLM-written: G54 high. For Tier 2/3 use the matching mechanical or real-programming rung. At L1 for other fixes use the writer’s GPT model and effort (Tier 1 or critical: astra high). At L1/L2 a provider off overrides fixes per SAVER-USE.md; never a Claude fixer. On a Claude main at L3: the L3 Claude-main table's fix rung (`SAVER-L3-CLAUDE.md`) via `glm -p` / `gpt -p` - there is no Claude fixer there.

0. `FC decisions <findings-file>` lists the findings with `needs_decision:`. None -> go on. Attended: ONE `ask_owner` batch (one
   question per finding, the choice from the line); keep the answers. Unattended (no person at the keyboard): take the
   lowest-risk reversible choice yourself, never stop, and list each finding with the choice in the run report.
1. `FC copy fixer <findings-file>` — writes `<slice-id>-r1.fixer.md` (no severity, D4).
   Exit 3 = STOP: a round-2 file, or the slice already has its `-r2.md` (two rounds done); print
   the message, do nothing else. `CLEAN: nothing to fix` -> done. Then, per step-0 decision,
   `FC directive <findings-file> <Fn> "<one line>"` (a repeat for the same Fn replaces the line); no owner answer -> the
   unattended default.
2. `FC slice "<slice-id>"` for `files:`, `test:` and `acceptance:` (skips the plan check once the slice has a valid round-1 findings file for that slice); `FC effort "<slice-id>" fix` for the base effort (high or medium). Mechanical Tier 2/3 fixes override that base: L0 Sonnet low -> Sonnet medium after failure, then the day-run ladder; L1 GPT sol low -> GPT sol high -> real programming (GPT astra low); L2/L3 (Claude or GPT main) Flash high -> after 2 failed test rounds GPT sol high -> real programming (GPT astra low). Flash off, peak or limit: GPT sol low -> GPT sol high -> real programming (GPT astra low). Keep the writer family unless provider overrides apply. If unclear, use real programming. Remember `base` = the left side of the r1
   file's `range:` line (a full SHA).
3. Dispatch per dispatch.md, class `fix`, brief = the fixer brief on the `.fixer.md` file. A guard
   deny -> print the reason and its rule id, STOP; except `saver-guard:` (dispatch.md step 3: at L0 use only the Claude agent; at L1-L3 use the routed writer; never fix the findings yourself). Save the final message to
   `runtime/findings/<slice-id>-r1.report.md`.
3a. `FC report-check runtime/findings/<slice-id>-r1.report.md`. Exit 2 (no `CAVEAT:` line) -> re-dispatch once and save
   again; still exit 2 -> append `CAVEAT: fixer report had no CAVEAT line` to the report and go on. Never stops the run.
   A non-none caveat -> append `- <slice-id> · fixer caveat · <text> · your call` to `runtime/findings/needs-owner.md`
   and, attended, raise one non-blocking `ask_owner` card (default: continue to round 2); unattended, no card: put
   the caveat in the run report. Round 2 still runs either way.
4. Run the `test:` command, unless it is `test: skip` (print "no test", run nothing; the gate in
   step 5 still runs). Red -> STOP and report; no commit, no round 2.
5. A path in `git status --porcelain --untracked-files=no` outside `files:` (ignore `runtime/**`,
   which the skills write) -> STOP and report; untracked files do not block, as in
   /bajzi:implement. Run `git diff --cached --name-only`: a staged path that is not one of this fix's own paths -> STOP and report
   "a peer has staged files: <paths>"; never unstage, stash or reset them. Else `git add -- <each changed tracked file, and each files: path the fixer
   created>` (never `-A`), `git commit -m "<slice-id>: fix r1 findings" -- <the same paths>` (path-limited). Where /bajzi:project-setup installed the bajzi
   gate (`.githooks/pre-commit`), the commit runs it on the staged files; a refused commit (non-zero
   exit) -> STOP and report, no round 2. Never `--no-verify`.
6. `tip=$(git rev-parse HEAD)`, then run `/bajzi:review <slice-id> <base>..<tip> --round 2`.
7. STOP. Round 2 is the last round this skill runs; whatever is still open is routed by the
   round-2 close (owner or debt). A round 3 is the owner's call, started by hand, or an Amy authorisation message for this slice (`FC copy fixer <slice>-r2.md --amy <message-id>`, once per slice, subject `bajzi-authorize round3 <slice> <project-id>`, the bus project id of the findings repo; the 3-word form only in the session's own repo), or an owner card with this non-recommended option: `One more repair round for this slice (bajzi-authorize round3 <slice>)` (`FC copy fixer <slice>-r2.md --owner <id>`). For a round-1 copy stopped only by a capped twin, use `bajzi-authorize twin <slice>` and `FC copy fixer <slice>-r1.md --owner <id>`. The asking pane must run it in its own repo after a direct panel or phone answer choosing the sole marked, non-recommended option without a note. Owner cards are single-use, with no per-slice cap. No round 4. Decisions on leftover open findings go to Amy as a normal `ask_owner` question (Amy routes to Fable), with `owner_only=true` only for the four limits (money; keys/tokens/passwords; deleting anything incl. destructive commands; sending to an outside party); never ask Amy for the round-3 authorisation yourself.
   Under autopilot the autopilot skill's follow-up-slice rule applies instead.

Any other `FC` or git exit code a step above does not name -> print its output and the exit code, STOP.
