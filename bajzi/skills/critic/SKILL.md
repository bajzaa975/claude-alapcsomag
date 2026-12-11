---
name: critic
description: Run the plan critic on a final plan. Use on "/bajzi:critic <plan-stem>", or before executing an M/L plan.
---

# /bajzi:critic <plan-stem>

`FC` = `node "${CLAUDE_PLUGIN_ROOT}/lib/findings-cli.js"` (run from the repo root); dispatch steps: `${CLAUDE_PLUGIN_ROOT}/skills/lib/dispatch.md`.
Plan = `runtime/plans/<stem>.md` or `docs/superpowers/plans/<stem>.md`; slices = `runtime/slices/<stem>-t<N>.md`. At L1, or a Claude main at L3: the plan critic runs as `bajzi:plan-critic` on Fable only - the guard passes that one dispatch; every other Claude helper is refused there.

0. `FC plan-check "<stem>"` first: exit 2 -> print the missing fields, stop (a plan without `standard: plan-v1` prints
   "legacy plan" and passes; the template is `${CLAUDE_PLUGIN_ROOT}/templates/plan.md`). Then `FC harm "<stem>"` -> `harm: <why>` marks a harm plan (a `tier: 1` slice or a `harm:` tag); the Fable verdict gate below applies to it in every repo size.
   `--verdict` runs only step 7 (it skips this step's "already triaged" stop and needs a triaged critic file). Otherwise:
   `FC critic-ready "<stem>"` exit 0 -> print "already triaged", stop. Harm plan whose refusal names `--verdict` (critic file already
   triaged, verdict missing, stale or changes) -> print it, point to `/bajzi:critic <stem> --verdict`, stop (never re-dispatch the critic).
   `harm: none` and the repo is not size M or L (S, XS or no project profile) -> print "critic not needed", stop
   (only a harm plan goes on outside an M/L repo; never widen the critic to other small-repo plans).
1. `FC critic-slices "<stem>"` exit 2 -> print "cut the slices first", stop (before any dispatch). `FC critic-model` -> `<model>` (exit 2 = invalid `plan_critic_model`: print it, stop).
2. Record the current UTC time (`date -u +%Y-%m-%dT%H:%M:%SZ`) as `<start>` before the first dispatch. Brief (`runtime/briefs/<stem>-critic.txt`): the plan path, the slice paths, the stem. Dispatch per dispatch.md with
   `subagent_type: bajzi:plan-critic`, `model: <model>`, `effort: medium`, description `critic <stem>`.
   The dispatch fails on the Fable session or usage limit: a harm plan -> STOP, post a non-blocking card ("Fable plan review waits
   for the limit reset"), park the plan; opus never stands in. A non-harm plan -> re-dispatch once with `model: opus`, set the header line
   to `model: opus (fable limit)` and keep the FIRST `<start>`; never stop for the limit.
3. Save the final message to `runtime/critic/<stem>.md`, with the header line `started: <start>` added after `model:` (a rerun overwrites it and drops any triage). `FC critic-check "<stem>"`
   exit 2 -> print the errors and re-dispatch once; still failing -> STOP and report.
4. Triage. Zero scenarios -> write `## Triage` with `auto: true`.
   - Attended: ONE `ask_owner` card listing every scenario (accept/reject each; default accept high, reject the rest).
   - Unattended: no card; write `auto: true`, accept the high scenarios, reject the rest, and list the auto-triaged plan
     and its accepted scenarios in the run report.
   Append `## Triage` to the file: `S1: accept` ... one line per scenario (plus `auto: true` when automatic). For a non-harm plan the owner may
   instead give a reason: write `skipped: <reason>` and nothing else (never offer `skipped:` for a harm plan; the gate refuses it).
5. For each accepted scenario append to its slice's `acceptance:` one concrete, testable item ending `(critic S<n>)`
   (the scenario's test as the check, one clause).
6. Non-harm plan: `FC critic-ready "<stem>"` must exit 0; print the accepted ids, stop. A harm plan cannot be `skipped:`
   (the gate refuses it); go to step 7.
7. Fable verdict (harm plan only; it needs the finished triage and step 5). `FC verdict-next "<stem>"` -> `<n>`, or:
   `approved: ...` -> print it, stop; exit 2 "fix the plan first" -> print it, stop; only exit 3 -> go to the owner (below).
   `<hash>` = `FC plan-hash "<stem>"`. Dispatch per dispatch.md with `subagent_type: bajzi:plan-critic`, `model: fable`
   (`claude-fable-5-2`), `effort: medium`, description `critic-verdict <stem> r<n>`, brief `runtime/briefs/<stem>-verdict.txt`:
   "verdict mode", the plan path, the slice paths, the critic file path and `runtime/critic/<stem>.md` triage. Save the final
   message to `runtime/critic/<stem>.verdict-r<n>.md`, replacing its header with these lines (keep the findings after them):
   `# Verdict · <stem>`, `model: fable`, `round: <n>`, `plan-sha256: <hash>`, `verdict: approve|changes`.
   - `approve` -> `FC critic-ready "<stem>"` must exit 0; print it.
   - `changes` -> call `FC verdict-next "<stem>"` right away, BEFORE ORCH edits the plan. Exit 3 (two `changes` in a row) ->
     post ONE `ask_owner` card with the plan and the Fable findings now (the plan is not edited first); only the owner's
     answer opens the gate: set the `verdict:` line of the highest round file to `verdict: approve (owner <card id>)` on the
     unchanged plan (the hash must still match). If the owner's answer asks for plan edits, or the plan or a slice is edited after the second `changes`,
     `FC verdict-next` gives the next Fable round n+1 (no cap), exit 3 only after two more consecutive `changes`; the owner card is posted only on `FC verdict-next` exit 3. Otherwise (r1 `changes`) ORCH fixes the plan (and slices), then `FC verdict-next` gives the next round (an approve
     whose plan changed afterwards goes back to Fable, no round cap).
   - The Fable session or usage limit on a harm plan: STOP, post a non-blocking card ("Fable plan review waits for the limit
     reset"), park the plan. No opus fallback, no other model stands in; the gate stays closed.
   - The plan's approval card may be posted only after the verdict file exists.
