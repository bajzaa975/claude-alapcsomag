# Dispatch template (shared by /bajzi:implement, /bajzi:review, /bajzi:fix, /bajzi:debt)

`FC` = `node "${CLAUDE_PLUGIN_ROOT}/lib/findings-cli.js"`, run from the repo root. Quote every
argument you pass to it or to git (`"<slice-id>"`); `FC` refuses slice ids and classes outside
`^[a-z0-9][a-z0-9-]{0,63}$`.

## One dispatch = four steps

1. **Write the brief** to `runtime/briefs/<slice>-<class>.txt`. Reviewer briefs (review,
   rereview, drain-review, calibrate) come from `FC brief` (below), never by hand: they pass the
   PATHS of the diff, the round-1 findings, the fixer report or `debt.md`, and the reviewer (it
   has Read) reads them in full. Implement and fixer briefs carry their content inline (Write
   tool). Both end with the pacing sentence (fixer brief below; for implement, append it after the slice file text). Never tell an agent to "read the brief/plan/review".
   **Every brief carries one line `RESULT_FILE: runtime/results/<slice>-<class>-r<round>.md`** (the context guard refuses an app-pane Agent prompt without it; `runtime/results/` is gitignored). `FC brief` adds it to reviewer briefs (class `review`, `rereview`, `drain-review`; not `calibrate`: dispatch-guard R1 allows only runtime/findings and runtime/briefs paths in that brief; run calibrate from a non-app session, in the foreground, until calibrate gains RESULT_FILE support); add it by hand, just above the pacing sentence, to implement (round 1) and fixer briefs (class `fix` / `drain-fix`, round = the round being fixed). The round keeps round 2 from overwriting round 1.
2. **Dispatch** with the Agent tool: `subagent_type: bajzi:<agent>`, `prompt` = the brief file's
   text verbatim, `description` = the row's description below (the dispatch guard classifies on it), `effort` = the
   routing row's effort (implement and fix medium, high for a risk-bearing slice (`FC effort "<slice-id>" fix` decides the fixer's: high for Tier 1 or unknown, else medium); the sprint review (= the whole-branch review) xhigh, its round-2 re-review high; `FC effort "<slice-id>" <round>` decides it: Tier 2/3 reviews run at medium, Tier 1 or unknown at xhigh/high).
   By saver level: at L1 and L2 a review always runs at `high`, whatever `FC effort` prints; at L2 a Claude fallback writer (the
   fallback column of the L2 table, with model `haiku` or `sonnet` stated on the dispatch) runs at `high`.
3. **Log**: run `FC log` after every dispatch EXCEPT a refusal whose reason starts
   `dispatch-guard R<n>:` (the hook already logged it): `allow`, or `deny` for a harness or user
   refusal. With the dispatch guard's gate open an `allow` writes nothing (the hook's own line covers it).
   `FC log <class> bajzi:<agent> runtime/briefs/<slice>-<class>.txt allow`. It appends `<ISO-UTC>\tSKILL-<CLASS>\t<agent>\t<chars>\t<allow|deny>`
   to `runtime/dispatch-sizes.log`; the `SKILL-` prefix keeps it apart from the hook's own line.
   **Denied** (the reason starts `dispatch-guard R<n>:`) -> print the reason with its rule id and
   STOP the skill. Never retry with a trimmed or reworded brief; the owner decides.
   **Exception, `saver-guard:`**: a refusal whose reason starts `saver-guard:` is NOT a stop (L1, L2
   and L3 on a Claude session refuse every writer agent; at L2 only the fallback form passes: model `haiku` or `sonnet` stated on the dispatch). Run the same brief on GLM: write the agent's own
   `${CLAUDE_PLUGIN_ROOT}/agents/<agent>.md` body without its frontmatter, a line `---`, then the brief
   file verbatim, to ONE file `runtime/briefs/<slice>-<class>.glm.txt`. From the repo root run
   `glm -p --permission-mode bypassPermissions --settings "${CLAUDE_PLUGIN_ROOT}/lib/worker-deny.settings.json" < runtime/briefs/<slice>-<class>.glm.txt` with the Bash tool,
   with the level's `--model` and `--effort` added (L2: `--effort high`, plus `--model haiku` for a simple slice; L3: per class, `SAVER-L3.md`),
   foreground (timeout 600000), or run_in_background when it may exceed 10 minutes. (`glm` passes its
   args straight to `claude`, `bin/cc-router.js` spawn. Measured: with `acceptEdits` a headless worker
   edits files but its compound Bash call, the slice's `test:` command, is refused; `bypassPermissions --settings <file>` ran both. User/project deny rules still apply under it. Measured 2026-11-24: a launch with `bypassPermissions` and no `--settings` is refused by the auto-mode
   classifier (the setup rule allows it only with the deny-list file), and the
   fallback worker cannot run Bash; with the file the launch is approved and its `git push` deny blocks a push. No per-command `--allowedTools`: test commands vary.) Save its stdout as the agent's final message where the table says, then
   `FC log <class> glm:<agent> runtime/briefs/<slice>-<class>.glm.txt allow`. `glm` exit 75 (Z.ai peak)
   -> at saver level L3 STOP: no Claude writer is reachable there, so finish the current step only, write the handoff, mark the sprint BUILT (or PARKED) and tell the owner to switch level (e.g. `worker --level 0`) or wait for the window to close. At L2 the Claude fallback of the L2 table takes the task (`SAVER-RULES.md`): dispatch the Agent call of step 2 with `model` `haiku` for a simple (Tier 2/3) slice and its fixes, `sonnet` for a Tier 1 slice, the fix rounds of one and debugging, at effort `high`; the saver guard passes that form. At L1 dispatch the ORIGINAL Agent call again: the guard allows writes in the peak window. Any other
   non-zero exit -> print it and STOP (at L2: one fresh `glm` retry first; a second failed `glm` run takes the same Claude fallback, then park). Tier 1 slices take this path too: `bajzi:implementer-risk`
   is refused like every writer agent. Rung: a simple (Tier 2/3) slice runs with `--model haiku`
   (the flash model); a Tier 1 slice and the fix rounds of one run without it (`glm_model`).
   `bajzi:implementer`, `bajzi:implementer-risk` and `bajzi:fixer` are L0 only (`worker --level 0`), bar the L2 Claude fallback above.
   **Split session** (`BAJZI_SPLIT=1`, Linux sandbox): only `glm`, `git add`, `git commit` and the `FC` calls
   write into the project. Branch creation, `git switch`/`checkout`/`merge`/`pull`/`fetch` and the other
   `gh` calls run as `glm -p --permission-mode bypassPermissions --settings "${CLAUDE_PLUGIN_ROOT}/lib/worker-deny.settings.json" "<git/gh task>"` (same brief form), never directly.
   The publishing steps (the branch push, a PR merge, a release) are an owner step: the worker deny file refuses them, so print the command for the owner to run.
4. **Save the final message** verbatim where the row says (Write tool), before reading it.
   **Result file:** writer agents (implementer, implementer-risk, fixer) write the full report to `RESULT_FILE` as their last step. Read-only agents (reviewer, plan-critic) cannot write and return the full report as their final message: below the context hard limit the session that receives it also saves it verbatim to `RESULT_FILE`; at the hard limit it copies nothing, and the handoff gets one `## In flight` line per pending or unsaved agent (slice, class, `RESULT_FILE`, agent id). The next session reads `RESULT_FILE` if it exists, else waits for the notification, else reads the agent transcript by id.

**Any `FC` exit code a skill step does not name -> print its output and the exit code, STOP.**

| class | agent | description | brief = | final message saved to |
|---|---|---|---|---|
| implement | the `agent:` from `FC slice <id>` | `implement <slice>` | the slice file, verbatim, then the pacing sentence as the last line | — (read DONE/BLOCKED) |
| review | reviewer | `review <slice> round 1` | `FC brief review <slice> 1 <base>..<tip>` | `runtime/findings/<slice>-r1.md` |
| rereview | reviewer | `re-review <slice> round 2` | `FC brief review <slice> 2 <base>..<tip>` | `runtime/findings/<slice>-r2.md` |
| fix | fixer | `fix round <slice>` | fixer brief below | `runtime/findings/<slice>-r1.report.md` |
| drain-fix | fixer | `fix round debt` | fixer brief on `debt.fixer.md` | `runtime/findings/debt.report.md` |
| drain-review | reviewer | `re-review debt round 2` | `FC brief review debt 2 <base>..<tip>` | `runtime/findings/debt-r2.md` |
| calibrate | reviewer | `calibrate debt` | `FC brief calibrate` | `runtime/findings/debt.rerate.txt` |

## External reviewer

Used only by `/bajzi:review` (class `review` or `rereview`), decided per round, in this order. The
"normal Agent reviewer" below is `bajzi:reviewer` with model `sonnet`, effort `high`: never Opus and never entry [0] of the reviewer allow-list (the main-session launch default).

0. The session level is L3 -> the external Kimi path, in this session: run rule 5's command with `--effort high` for `<effort>` (`--effort max` for a Tier 1 review, or a slice whose tier is unknown), for every tier and even when the switch is not `kimi`; never the normal Agent reviewer there (no Claude model is reachable). Its fallback is rule 5's, at L3 on GLM-5.4 (`glm_model`, effort `max`) instead of Sonnet.
1. The session level (the `level` line of `worker --status`) is L1 -> the normal Agent reviewer (`bajzi:reviewer`, model `sonnet`, effort `high`), even when the switch names Kimi or GLM, and whatever the tier is; print one line saying `L1 reviews stay on Sonnet`. Review effort by saver level: at L1 and L2 it is always `high` (L1: the Sonnet reviewer; L2: Kimi and its Sonnet fallback), whatever `FC effort` prints; at L3 rule 0 decides; at L0 `FC effort` decides. The Kimi and GLM reviewers never run at L1: at L3 rule 0 decides, at L2 and L0 rules 2-5.
2. Else the slice file `runtime/slices/<slice-id>.md` exists and has a `tier: 1` line (explicit Tier 1) and the switch is not `kimi` -> the normal Agent reviewer (Sonnet). An unknown or missing tier, or any tier under switch `kimi`, follows the switch (rules 3-5).
3. Else read the switch with `worker --reviewer`: `opus`, or `worker` missing -> the normal Agent reviewer.
4. Switch `glm` while the session level is L2 or L3 -> the normal Agent reviewer; print one line saying the GLM reviewer was refused because GLM wrote the code.
5. Switch `kimi` or `glm` -> external path: write the `${CLAUDE_PLUGIN_ROOT}/agents/reviewer.md` body without its frontmatter, a line `---`, then the brief verbatim, then a last line `In the findings header write reviewer: <provider>.`, to `runtime/briefs/<slice>-<class>.<provider>.txt`. From the repo root run
   `CC_REVIEWER=1 timeout 1200 <provider> -p --permission-mode bypassPermissions --settings "${CLAUDE_PLUGIN_ROOT}/lib/reviewer-deny.settings.json" --strict-mcp-config --effort <effort> < runtime/briefs/<slice>-<class>.<provider>.txt` with `run_in_background`. `<effort>` = `high` at saver level L2 (every tier, `SAVER-RULES.md`) and the `FC effort` output at L0; whether Kimi honours `--effort` is unverified. `CC_REVIEWER=1` tells the session hook this headless session is a reviewer, not a worker, so it is not told to skip reviewing.
   Its stdout is the reviewer's final message: save it where the table says, then `FC log <class> <provider>:reviewer runtime/briefs/<slice>-<class>.<provider>.txt allow`, then `FC validate` as in the review skill (one re-dispatch on the external path with the error lines appended).

**Fallback**: a non-zero exit (124 = timeout, 75 = GLM peak, 78 = missing key or deny file), empty stdout, a second invalid format, or a launch the permission layer refuses -> at saver level L3 run the same brief file on GLM-5.4 (`glm_model`) at effort `max`: `CC_REVIEWER=1 timeout 1200 glm -p --permission-mode bypassPermissions --settings "${CLAUDE_PLUGIN_ROOT}/lib/reviewer-deny.settings.json" --strict-mcp-config --effort max < <the same brief>`, and print one line `external reviewer <provider> failed (<reason>), GLM-5.4 reviewed this round`; this is the one case where GLM reviews GLM's code (the writer != reviewer rule is lifted for this L3 fallback only). At every other level run the same round through the bajzi:reviewer Agent with model `sonnet`, effort `high` (never Opus), and print one line `external reviewer <provider> failed (<reason>), Sonnet reviewed this round`. A review is never skipped. The deny file refuses every write and shell tool, web fetch, web search, Agent and Task, and reading the provider key files (`~/.claude/cc-router.env`, `~/.claude/zai-keys/**`), and `--strict-mcp-config` loads no MCP servers: the external reviewer only reads.

## Reviewer briefs (`FC brief`)

`FC brief review <slice> <1|2> <base>..<tip>` resolves both ends to full SHAs, writes the complete
`git diff` to `runtime/briefs/<slice>-r<round>.diff`, then writes the brief and prints its path.
The brief holds: the `slice_id/round/range` line (SHAs), the code-review-graph marker line (guard
R1), the diff path, the `slice:` line (`runtime/slices/<slice>.md`, only when that file exists and the slice is not `debt`), the `critic:` line (`runtime/critic/<stem>.md`, stem = the slice id without `-t<N>`, only when that file exists and the slice is not `debt`), the `policy:` line (`docs/review-policy.md` as of the range base, copied to `runtime/briefs/<slice>-r<round>.policy.md`, only when it exists there, with an `always read:` line for its `## Always read` paths and a `policy-warning:` line when a cap is exceeded) and `policy-changed: yes` (when the diff touches it), in round 1 for a non-`debt` slice the `known:` line (the existing ones of `debt.md` and `needs-owner.md` in the findings directory; the reviewer omits a recorded minor/nit at the same path), in round 2 the round-1 file and fixer report paths (`debt.md` /
`debt.report.md` for slice `debt`) and a `fix diff:` line (`git diff <r1 tip> <tip>` in `runtime/briefs/<slice>-r2.fix.diff`, the r1 tip read from the `range:` line of the round-1 file; `fix diff: n/a` for slice `debt`, equal tips, rewritten history or no parsable range), the `RESULT_FILE:` line (`runtime/results/<slice>-<class>-r<round>.md`), and the changed-file list. So it stays small whatever the
diff size; over 24000 chars it exits 2 (split the slice). Round 1 when `<slice>-r2.md` exists
exits 3 (STOP: the slice had its two rounds). `FC brief calibrate` writes
`runtime/briefs/debt-calibrate.txt`: `Calibration mode.`, the opt-out line
`GRAPH: n/a single-file runtime/findings/debt.blind.md` (the guard's R1 needs a range from
every `bajzi:reviewer` brief except this one: no range plus the opt-out on a `.blind.md`), and
the file to re-rate.

## Fixer brief

```
slice_id: <slice>
fixer copy: <the path `FC copy fixer` printed: runtime/findings/<slice>-r1.fixer.md or debt.fixer.md>
files you may touch: <files: from the slice>
test command: <test: from the slice; `skip` -> "none: this slice has no test, run none">
<the .fixer.md file, verbatim>
slice acceptance: <acceptance: from FC slice; omit this line for debt>
Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.
```

The `slice acceptance:` line is the slice text only (no severity); the debt drain leaves it out (`debt.fixer.md` has no slice). The guard allows exactly one distinct `*.fixer.md` in the prompt, so an acceptance text naming a `*.fixer.md` path would trip it (slices never should).
