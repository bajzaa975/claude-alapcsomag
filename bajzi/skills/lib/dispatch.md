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
   **Every brief carries one line `RESULT_FILE: runtime/results/<slice>-<class>-r<round>.md`** (the context guard refuses an app-pane Agent prompt without it; `runtime/results/` is gitignored). `FC brief` adds it to every reviewer brief (class `review`, `rereview`, `drain-review`, and `calibrate` per run: `runtime/results/debt-calibrate-<UTC stamp>-<suffix>.md`, so two calibrations never overwrite each other; dispatch-guard R1 accepts exactly that one token in a calibrate brief); add it by hand, just above the pacing sentence, to implement (round 1) and fixer briefs (class `fix` / `drain-fix`, round = the round being fixed). The round keeps round 2 from overwriting round 1.
2. **Dispatch** with the Agent tool: `subagent_type: bajzi:<agent>`, `prompt` = the brief file's
   text verbatim, `description` = the row's description below (the dispatch guard classifies on it), `effort` = the
   routing row's effort (implement and fix medium, high for a risk-bearing slice (`FC effort "<slice-id>" fix` decides the fixer's: high for Tier 1 or unknown, else medium); the sprint review (= the whole-branch review) xhigh, its round-2 re-review high; `FC effort "<slice-id>" <round>` decides it: Tier 2/3 reviews run at medium, Tier 1 or unknown at xhigh/high).
   By saver level: at L1 use the bajzi:reviewer Agent with model opus, effort medium (Tier 2/3) or high (Tier 1/unknown), both rounds; no fallback; at L2 a review always runs at `high`, whatever `FC effort` prints (at L3 `SAVER-L3.md` decides); a Claude fallback
   writer or reviewer (the fallback column of the L2 table, with model `haiku` or `sonnet` stated on the dispatch) runs at the table's
   effort, and only after the owner approved the fallback card (`worker --fallback-ok`).
3. **Log**: run `FC log` after every dispatch EXCEPT a refusal whose reason starts
   `dispatch-guard R<n>:` (the hook already logged it): `allow`, or `deny` for a harness or user
   refusal. With the dispatch guard's gate open an `allow` writes nothing (the hook's own line covers it).
   `FC log <class> bajzi:<agent> runtime/briefs/<slice>-<class>.txt allow`. It appends `<ISO-UTC>\tSKILL-<CLASS>\t<agent>\t<chars>\t<allow|deny>`
   to `runtime/dispatch-sizes.log`; the `SKILL-` prefix keeps it apart from the hook's own line.
   **Denied** (the reason starts `dispatch-guard R<n>:`) -> print the reason with its rule id and
   STOP the skill. Never retry with a trimmed or reworded brief; the owner decides.
   **Exception, `saver-guard:`**: a refusal whose reason starts `saver-guard:` is NOT a stop (L1, L2
   and L3 on a Claude session refuse every writer agent; at L2 only the card-approved fallback form passes: model `haiku` or `sonnet` at L2, stated on the dispatch). At L1 use `SAVER-L1.md` directly: GPT only for writes and fixes, no GLM or peak rule; GPT down or at limit -> park + ONE info card per episode naming `/bajzi:level 0`. Any other `gpt -p` failure (non-zero exit, empty output) -> one fresh retry on the same rung, then park. At L2/L3 run the same brief on GLM: write the agent's own
   `${CLAUDE_PLUGIN_ROOT}/agents/<agent>.md` body without its frontmatter, a line `---`, then the brief
   file verbatim, to ONE file `runtime/briefs/<slice>-<class>.glm.txt` (a real-programming Tier 2/3 slice, the Rung below: that file starts with the line `Do the work yourself, never start helper agents.`). From the repo root run
   `glm -p --permission-mode bypassPermissions --settings "${CLAUDE_PLUGIN_ROOT}/lib/worker-deny.settings.json" < runtime/briefs/<slice>-<class>.glm.txt` with the Bash tool,
   with the level's `--model` and `--effort` added (L2: `--effort high`, plus `--model haiku` for a mechanical Tier 2/3 slice; L3: the L3 Claude-main table's rung, `SAVER-L3-CLAUDE.md`),
   foreground (timeout 600000), or run_in_background when it may exceed 10 minutes. (`glm` passes its
   args straight to `claude`, `bin/cc-router.js` spawn. Measured: with `acceptEdits` a headless worker
   edits files but its compound Bash call, the slice's `test:` command, is refused; `bypassPermissions --settings <file>` ran both. User/project deny rules still apply under it. Measured 2026-11-24: a launch with `bypassPermissions` and no `--settings` is refused by the auto-mode
   classifier (the setup rule allows it only with the deny-list file), and the
   fallback worker cannot run Bash; with the file the launch is approved and its `git push` deny blocks a push. No per-command `--allowedTools`: test commands vary.) Save its stdout as the agent's final message where the table says, then
   `FC log <class> glm:<agent> runtime/briefs/<slice>-<class>.glm.txt allow`. `glm` exit 75 (Z.ai peak) or 76 (GLM 5-hour limit)
   -> at saver level L2 and L3 run the GLM PEAK row of the level table, no card (L3 on a Claude main: the GPT rungs of the L3 Claude-main table, `SAVER-L3-CLAUDE.md`; L2 `SAVER-RULES.md`: GPT and reading Haiku). At L2 only, when a Claude writer or reviewer step is due, the task parks: post ONE owner card per episode (non-blocking; default = no fallback): "run the fallback column of the table until <episode end>?". Never fall back on your own; no new card per task. After the owner approves, run `worker --fallback-ok`: until the episode ends the Claude fallback column of the L2 table takes the task, i.e. the Agent call of step 2 with the table's `model` and `effort` (`SAVER-RULES.md`: `haiku` for a mechanical (Tier 2/3) slice and its fixes, `sonnet` at effort `medium` for real programming, Tier 2/3, `sonnet` for a Tier 1 slice, the fix rounds of one and debugging, at effort `high`); the saver guard passes that form at L2 only, and only while the marker is valid. At L3 on a Claude main, a task parks only when GLM and GPT are both down: ONE info card per episode (default = park), "`worker --level 2` lets the L2 Claude fallbacks run" - never a writer agent there, no Claude fallback column, and `worker --fallback-ok` opens nothing there. Under autopilot no card is needed: at L2 run the fallback column; at L3 on a Claude main, the GPT rungs; log the switch in the autopilot decision log; a night run parks the task and the morning report lists it. Any other
   non-zero exit -> at L2-L3 one fresh `glm` retry first; a second failed `glm` run parks the task (no Claude fallback); at L0 print it and STOP. Tier 1 slices take this path too: `bajzi:implementer-risk`
   is refused like every writer agent. Rung: a mechanical (Tier 2/3) slice (docs, rename, config, a located one-file fix, small wiring, test-only edits), implement or fix, runs with `--model haiku`
   (the flash model); a Tier 1 slice and the fix rounds of one run without it (`glm_model`).
   A real-programming (Tier 2/3) slice (new behaviour, multi-file logic, a non-trivial fix), implement or fix, starts on GPT, not on `glm` (the difficulty split of the level tables): from the repo root run
   `GPT_MODEL=astra GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings "${CLAUDE_PLUGIN_ROOT}/lib/worker-deny.settings.json" < runtime/briefs/<slice>-<class>.glm.txt`
   (the same brief file on stdin, its first line the GPT brief line), then `FC log <class> gpt:<agent> runtime/briefs/<slice>-<class>.glm.txt allow`.
   Its fallbacks are the level table's row (`SAVER-L3-CLAUDE.md`, `SAVER-RULES.md`): astra `medium` - the same command with `GPT_EFFORT=medium` - only after a failed attempt on the same task, then GLM-5.4 off-peak.
   When it is unclear whether a slice is mechanical, treat it as real programming.
   `bajzi:implementer`, `bajzi:implementer-risk` and `bajzi:fixer` are L0 only (`worker --level 0`), bar the card-approved Claude fallback at L2.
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
| calibrate | reviewer | `calibrate debt` | `FC brief calibrate` | the brief's `RESULT_FILE:` path (`runtime/results/debt-calibrate-<UTC stamp>-<suffix>.md`) |

## External reviewer

Used only by `/bajzi:review` (class `review` or `rereview`), decided per round, in this order. The
"normal Agent reviewer" below is `bajzi:reviewer` with model `sonnet`: never Opus except at L1 and never entry [0] of the reviewer allow-list (the main-session launch default). Its effort is `high`. There is no Claude reviewer at L3 (rule 0 runs the external path there); at L2 it is only the card-approved Claude fallback of a check (`SAVER-RULES.md`).

**Checker != writer**: the model that wrote the code never checks it. Code the flash model wrote (a Tier 2/3 slice; an unknown tier counts as normal) -> GLM-5.4 may check it; code GLM-5.4 wrote (a Tier 1 slice, debugging, documents > 100 lines) -> Kimi checks it. One exception, at L2: a Kimi limit on a Tier 1 check - the GLM-5.4 xhigh step is then a self-check, which is enough for DONE, and the closing/release report says so in one line.

0. The session level (the `level` line of `worker --status`) is L3 -> the check runs in this session on the external path (rule 5's command), for every tier and even when the switch is not `kimi`: provider `kimi`, effort `high` (Tier 1: `max`). The fallbacks are the review row of the L3 Claude-main table (`SAVER-L3-CLAUDE.md`): GPT-written code -> GLM-5.4 at effort `xhigh`; GLM-written code -> GPT `astra` at effort `high`; then the round parks (in a GLM peak it stays parked as BUILT until GLM is back). No Claude reviewer at L3. A GLM session (a non-Anthropic provider, `GLM-SESSION.md`; no Claude model is reachable) -> the external Kimi path with `--effort high` (`--effort max` for a Tier 1 review, or a slice whose tier is unknown), for every tier; never the normal Agent reviewer there.
1. The session level (the `level` line of `worker --status`) is L1 -> bajzi:reviewer Agent with model opus, effort medium (Tier 2/3) or high (Tier 1/unknown), both rounds; no fallback; never the external path, regardless of switch. Review effort by saver level: at L2 it is always `high` (Kimi, its GLM fallback at xhigh, then the card-approved Sonnet fallback), whatever `FC effort` prints; at L3 rule 0 decides; at L0 `FC effort` decides. At L2 and L0 rules 2-5.
2. Else the slice file `runtime/slices/<slice-id>.md` exists and has a `tier: 1` line (explicit Tier 1) and the switch is not `kimi` -> the normal Agent reviewer (Sonnet). An unknown or missing tier, or any tier under switch `kimi`, follows the switch (rules 3-5).
3. Else read the switch with `worker --reviewer`: `opus`, or `worker` missing -> the normal Agent reviewer.
4. Switch `glm` while the session level is L2 or L3 -> **checker != writer** decides: the GLM reviewer (GLM-5.4) takes only code the flash model wrote, at the level's review effort (rule 5); for code GLM-5.4 wrote print one line saying the GLM reviewer was refused because GLM wrote the code, and at L3 rule 0 decides, the normal Agent reviewer at L2.
5. Switch `kimi` or `glm` -> external path: write the `${CLAUDE_PLUGIN_ROOT}/agents/reviewer.md` body without its frontmatter, a line `---`, then the brief verbatim, then a last line `In the findings header write reviewer: <provider>.`, to `runtime/briefs/<slice>-<class>.<provider>.txt`. From the repo root run
   `CC_REVIEWER=1 timeout 1200 <provider> -p --permission-mode bypassPermissions --settings "${CLAUDE_PLUGIN_ROOT}/lib/reviewer-deny.settings.json" --strict-mcp-config --effort <effort> < runtime/briefs/<slice>-<class>.<provider>.txt` with `run_in_background`. `<effort>` = `high` at saver level L2 (every tier, `SAVER-RULES.md`), `high` or `max` at L3 as rule 0 names it, and the `FC effort` output at L0; whether Kimi honours `--effort` is unverified. `CC_REVIEWER=1` tells the session hook this headless session is a reviewer, not a worker, so it is not told to skip reviewing.
   Its stdout is the reviewer's final message: save it where the table says, then `FC log <class> <provider>:reviewer runtime/briefs/<slice>-<class>.<provider>.txt allow`, then `FC validate` as in the review skill (one re-dispatch on the external path with the error lines appended).
6. Switch `gpt` (`worker --reviewer gpt`, for after the Kimi period) -> the same external path as rule 5 with provider `gpt` (the same deny file and `CC_REVIEWER=1`); effort as rule 5 names it. The family rule: GPT never reviews GPT-written code -- for code a GPT model wrote, the GLM-5.4 or Kimi reviewer of the level table takes the round instead.

**Fallback** (a check is never skipped, and no check falls to Claude on its own):
- **Kimi at a recognised limit** (5-hour or monthly) -> at L2 run the same brief file on GLM-5.4 (`glm_model`) at effort `xhigh`: `CC_REVIEWER=1 timeout 1200 glm -p --permission-mode bypassPermissions --settings "${CLAUDE_PLUGIN_ROOT}/lib/reviewer-deny.settings.json" --strict-mcp-config --effort xhigh < <the same brief>`, and print one line `external reviewer kimi at its limit (<reason>), GLM-5.4 reviewed this round`. A GLM session does the same at effort `max`. At L3 (rule 0), the review row of the L3 Claude-main table decides (`SAVER-L3-CLAUDE.md`): GPT-written code -> that GLM-5.4 `xhigh` run; GLM-written code -> GPT `astra` at effort `high` (the L3 Claude-main table's `GPT` command form, on the external path of rule 5: the reviewer deny file, `CC_REVIEWER=1`, the same brief on stdin), then the round parks.
- **GLM at peak or limit too** (`glm` exits 75 or 76) -> at L2 the fallback card of the level table: ONE non-blocking owner card per episode (default = no fallback: the check parks). After the owner approves and `worker --fallback-ok` was run, the Claude reviewer fallback runs until the episode ends: the bajzi:reviewer Agent with model `sonnet`, effort `high` (never Opus), and print one line `external reviewer <provider> failed (<reason>), Sonnet reviewed this round`. Under autopilot run it without a card and log the switch in the autopilot decision log; a night run parks the check and the morning report lists it. At L3 there is no Claude reviewer and no card: the round parks (L3: as BUILT, the review queues until GLM is back).
- **An unrecognised Kimi failure** (any other non-zero exit, 124 = timeout, 78 = missing key or deny file, empty stdout, a second invalid format, or a launch the permission layer refuses; its error text is appended to `~/.claude/bajzi/logs/kimi-errors.log`) -> one Kimi retry, then the Kimi-limit fallback above (GLM-5.4 at effort `xhigh`; at L3 the review row of the L3 Claude-main table; a GLM session: `max`), then park.
- **Any other GLM failure** -> one fresh `glm` retry, then park. No Claude fallback.
- **At L0** -> the same round through the bajzi:reviewer Agent with model `sonnet`, effort `high` (never Opus), and the same `Sonnet reviewed this round` line.

The deny file refuses every write and shell tool, web fetch, web search, Agent and Task, and reading the provider key files (`~/.claude/cc-router.env`, `~/.claude/zai-keys/**`), and `--strict-mcp-config` loads no MCP servers: the external reviewer only reads.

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
every `bajzi:reviewer` brief except this one: no range plus the opt-out on a `.blind.md`),
a per-run `RESULT_FILE:` line (`runtime/results/debt-calibrate-<UTC stamp>-<suffix>.md`; R1
accepts exactly that token in the brief), and the file to re-rate.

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
