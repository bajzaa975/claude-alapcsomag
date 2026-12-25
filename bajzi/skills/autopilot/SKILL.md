---
name: autopilot
description: Unattended work session with a decision log and closing report. Use on "autopilot", "I'm not at the machine", "do it all without asking", "work through the list on your own".
---

# AUTOPILOT MODE

AUTOPILOT MODE ON. The scope and any extra instructions arrive in the argument (e.g.
"SPRINT-12..15" or "the next 3 items on the list"). If no scope is given, ask once in a
single sentence — after that you ask nothing more.

The user is not at the machine; from now on you work unsupervised.

**First step:** run `node <this skill's dir>/autopilot-state.js on` from the repo root. It writes the
session's autopilot marker. Run it again after a /clear or a resume while autopilot is still meant to be on.

Rules:

1. **Do NOT ask, do not wait for approval.** Decide every question that comes up yourself based on
   the project documentation, the code's conventions and common sense — picking the least risky
   option that is easiest to reverse later. Under autopilot a hook refuses blocking owner questions
   (`blocking=true`, AskUserQuestion): take the default and log it in the decision log.
2. **DECISION LOG:** at the start of the session run `node <this skill's dir>/decision-log.js` once (from the repo
   root). Write each substantive (non-trivial) decision when it is made into the handoff's `## Pending decisions` (untracked, no commit). Build ONE entry per sprint from that section and commit it
   at the sprint's end, to the path it printed (`runtime/DECISIONS.md` normally; the entry is
   only written, never committed, when the printed path is `runtime/handoff/autopilot-decisions.md`, which stays untracked), in this form (the five lines
   repeat per decision inside the one entry). Commit it earlier only when the run stops before the sprint ends
   (context, PARKED, BLOCKED). Why: while an external orchestrator's night run holds the
   repo (`runtime/nightrun/.lock`), a session that is not the run's own (the run exports `BAJZI_NIGHT_RUN=1` to
   its own sessions) must not dirty a tracked file. If the helper cannot run (no node): use
   `runtime/DECISIONS.md` only if `runtime/nightrun/.lock` does not exist, else
   `runtime/handoff/autopilot-decisions.md`.

   ```markdown
   ## [date time] <sprint> -- decisions
   - Decision: <what you decided>
   - Alternatives: <what else was in play>
   - Why: <justification in 1-2 sentences>
   - Risk: low / medium / high
   - Affected: <files / sprint / module>
   ```

3. **FORBIDDEN ZONE — you may NOT decide these even in autopilot:** deploy/release/publish, force-push,
   rewriting git history, permanently deleting a branch/file, handling secrets/credentials in any way,
   modifying CI config (.github/), DB migration on live data, MAJOR version bump of a dependency,
   changing the task's original goal/scope. If you run into one of these: record it in
   the sprint's decision-log entry marked **BLOCKED** (written to `## Pending decisions` at once), and continue with the next task. When an owner answer would
   unpark it, the entry gets one line per blocked item `<n>. <question> -> recommended: <answer> (<why, <= 1 sentence>)`.
4. **STUCK RULE:** at most 3 fix attempts per error; after that the item is **PARKED**
   (state + what you tried into the decision log), and you move on. A parked item does not stop
   the whole run.
5. **CONTEXT DISCIPLINE:** per task/sprint, sub-agents do the heavy work; you rewrite the
   branch handoff file (`runtime/handoff/<branch-slug>.md`, see the handoff skill) after every slice commit,
   every review verdict, at the context limit and before any stop or park. Use the limit reported by
   the bajzi hooks. If no hook can report the limit (Cowork, missing hooks or no context figure),
   the client's low-context or auto-compaction notice counts as the limit. In those sessions, update
   the handoff after every item so progress survives a cut-off.
   At the limit, do NOT start a new item — close out the current one, write the closing report and stop
   (listing the remaining items under "NOT STARTED").
6. **CLOSING REPORT:** on EVERY end of the run (also aborted, errored, stopped or parked, before the stop) write `runtime/AUTOPILOT-REPORT.md`: completed items
   (with test status), a summary of the decisions made on the user's behalf (referencing the decision log path),
   PARKED and BLOCKED items, the test gaps recorded in `runtime/findings/test-gaps.md` (listed for the owner,
   never fixed in the run), each sprint's closing lines when its review step printed them (the six time lines and the Tier 1 majors), and a "LET'S REVIEW THIS TOGETHER" list in priority order, numbered in the same
   `<n>. <question> -> recommended: <answer> (<why>)` format, all in ONE round: the owner's `yes`
   accepts every recommendation, `yes except <n>: <answer>` overrides single rows.
   Give a terse extract of the same in the chat.
   - If `~/.claude/worker-mode` is `glm` and `worker` is on PATH, run `worker --usage
     <session start ISO>` and include its last two lines (the Anthropic/GLM split and the GLM
     share: a measurement only, no target) under a "Token usage (GLM vs
     Anthropic)" heading; skip silently if the command is missing.
   - After writing the report run `node <this skill's dir>/autopilot-state.js off`.
7. **ROUND 3 (follow-up slice):** this is autopilot's own, owner-pre-authorised step, not a workaround.
   After a round-2 close that sent blocker/major findings to `runtime/findings/needs-owner.md`, open
   ONE follow-up slice `<slice-id>-f` (slice header per the slice rules; its acceptance is those
   findings' text copied into the slice file, never a `runtime/findings/` path) and run it through
   the implement and review skills like any slice. A slice id that already ends in `-f` never
   spawns another: those findings stay for the owner. When the `-f` slice ends CLEAN, append
   ` -- resolved by <slice-id>-f` to the matching `needs-owner.md` lines. Log it as "decided by
   Claude, owner can revert" in the decision log and the closing report.

**Turning it off:** if the user writes at any point "autopilot off" — you run `node <this skill's dir>/autopilot-state.js off`, immediately return to normal
(question-asking) mode, and briefly summarize where you are.
