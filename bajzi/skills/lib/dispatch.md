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
   By saver level: at L1 use the bajzi:reviewer Agent with model opus, effort medium (Tier 2/3) or high (Tier 1/unknown), both rounds; no fallback; at L2 and L3 review by writer family (External reviewer below); a Claude fallback writer (the fallback column of the L2 table, with model `haiku` or `sonnet` stated on the dispatch) runs at the table's
   effort, and only after the owner approved the fallback card (`worker --fallback-ok`). For the L2 reviewer follow External reviewer below.
3. **Log**: run `FC log` after every dispatch EXCEPT a refusal whose reason starts
   `dispatch-guard R<n>:` (the hook already logged it): `allow`, or `deny` for a harness or user
   refusal. With the dispatch guard's gate open an `allow` writes nothing (the hook's own line covers it).
   `FC log <class> bajzi:<agent> runtime/briefs/<slice>-<class>.txt allow`. It appends `<ISO-UTC>\tSKILL-<CLASS>\t<agent>\t<chars>\t<allow|deny>`
   to `runtime/dispatch-sizes.log`; the `SKILL-` prefix keeps it apart from the hook's own line.
   **Denied** (the reason starts `dispatch-guard R<n>:`) -> print the reason with its rule id and
   STOP the skill. Never retry with a trimmed or reworded brief; the owner decides.
   **Exception, `saver-guard:`**: a refusal whose reason starts `saver-guard:` is NOT a stop (L1, L2
   and L3 on a Claude session refuse every writer agent; at L2 only the card-approved fallback form passes: model `haiku` or `sonnet` at L2, stated on the dispatch). At L1 use `SAVER-L1.md` directly: GPT only for writes and fixes, no GLM or peak rule; GPT down or at limit -> park + ONE info card per episode naming `/bajzi:level 0`. Any other `gpt -p` failure (non-zero exit, empty output) -> one fresh retry on the same rung, then park. At L2/L3 use the level table and the writer-family rule for fixes. For the GLM path: write the agent's own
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
   -> at saver level L2 and L3 run the GLM PEAK row of the level table, no card (L3 on a Claude main: the GPT rungs of the L3 Claude-main table, `SAVER-L3-CLAUDE.md`; L2 `SAVER-RULES.md`: GPT and reading Haiku). At L2 only, when a Claude writer step is due, the task parks: post ONE owner card per episode (non-blocking; default = no fallback): "run the fallback column of the table until <episode end>?". Never fall back on your own; no new card per task. After the owner approves, run `worker --fallback-ok`: until the episode ends the Claude fallback column of the L2 table takes the task, i.e. the Agent call of step 2 with the table's `model` and `effort` (`SAVER-RULES.md`: `haiku` for a mechanical (Tier 2/3) slice and its fixes, `sonnet` at effort `medium` for real programming, Tier 2/3, `sonnet` for a Tier 1 slice, the fix rounds of one and debugging, at effort `high`); the saver guard passes that form at L2 only, and only while the marker is valid. At L3 on a Claude main, a task parks only when GLM and GPT are both down: ONE info card per episode (default = park), "`worker --level 2` lets the L2 Claude fallbacks run" - never a writer agent there, no Claude fallback column, and `worker --fallback-ok` opens nothing there. For an L2 review use the L2 card rule below instead. Autopilot: run bajzi:reviewer sonnet high without a card; log the switch in the autopilot decision log. A night run parks the check. For other tasks under autopilot no card is needed: at L2 run the fallback column; at L3 on a Claude main, the GPT rungs; log the switch in the autopilot decision log; a night run parks the task and the morning report lists it. Outside review, any other
   non-zero exit -> at L2-L3 one fresh `glm` retry first; a second failed `glm` run parks the task (no Claude fallback); at L0 print it and STOP. Tier 1 slices take this path too: `bajzi:implementer-risk`
   is refused like every writer agent. For fixes the writer-family rule under External reviewer takes precedence over all rungs, including peak fallbacks. Rung: a mechanical (Tier 2/3) slice (docs, rename, config, a located one-file fix, small wiring, test-only edits), implement or fix, runs with `--model haiku`
   (the flash model); on GLM, Tier 1 and its fixes run without it (`glm_model`).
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
"normal Agent reviewer" below is `bajzi:reviewer` with model `sonnet`: never Opus except at L1 and never entry [0] of the reviewer allow-list (the main-session launch default). Its effort is `high`. There is no Claude reviewer at L3 (rule 0 runs the external path there); at L2 see the L2 card rule below (`SAVER-RULES.md`).

**Checker != writer**: at L2/L3 route by the writer, not the orchestrator or the switch. Fixes stay in the writer family: a fix never crosses into the reviewer's family. For combined implement/fix rows skip other-family writers on fixes. A Tier 1 or risk-bearing fix uses the writer's GPT model high or G54 high for GLM code, then the card-gated Sonnet high fixer at L2 or park at L3.

0. If the level (`worker --status`) is L2 or L3, review every tier on the external path in this session; ignore the switch. GPT -> G54 xhigh; GLM flash -> GPT sol medium; G54 or explicit GLM Tier 1 -> GPT astra high. Explicit Tier 1 overrides flash. Treat mixed or unknown authorship as GPT-written; when both families wrote identifiable parts send each range to the other family. Use rules 4–6.
1. The session level (the `level` line of `worker --status`) is L1 -> bajzi:reviewer Agent with model opus, effort medium (Tier 2/3) or high (Tier 1/unknown), both rounds; no fallback; never the external path, regardless of switch.
2. L0 only: read `worker --reviewer`. Missing worker or `opus` -> the normal Agent reviewer (Sonnet).
3. Switch `glm` or `gpt`: if that provider wrote the code, or the switch is `glm` for an explicit `tier: 1` slice, use the normal bajzi:reviewer Agent (sonnet high). Otherwise use the external path on that provider. For GPT use sol medium (astra high for G54 or explicit Tier 1).
4. Write the `${CLAUDE_PLUGIN_ROOT}/agents/reviewer.md` body without frontmatter, a line `---`, the brief verbatim and a last line `In the findings header write reviewer: <provider>.` to `runtime/briefs/<slice>-<class>.<provider>.txt`. Use the actual provider each time. Run from the repo root with `run_in_background`.
5. GLM-5.4 (G54, `glm_model`): `CC_REVIEWER=1 timeout 1200 glm -p --permission-mode bypassPermissions --settings "${CLAUDE_PLUGIN_ROOT}/lib/reviewer-deny.settings.json" --strict-mcp-config --effort xhigh < runtime/briefs/<slice>-<class>.glm.txt`. For the GLM-session self-check only replace `xhigh` with `max`.
6. GPT (`<m>` and `<e>` from the route: `sol`/`medium` or `astra`/`high`): `CC_REVIEWER=1 GPT_MODEL=<m> GPT_EFFORT=<e> timeout 1200 gpt -p --permission-mode bypassPermissions --settings "${CLAUDE_PLUGIN_ROOT}/lib/reviewer-deny.settings.json" --strict-mcp-config < runtime/briefs/<slice>-<class>.gpt.txt`.

For either command, save stdout verbatim where the table says, then `FC log <class> <provider>:reviewer runtime/briefs/<slice>-<class>.<provider>.txt allow`, then `FC validate` as in the review skill.

**Fallback** (never skip a check): limit or peak (including exit 75/76) means down immediately. Otherwise allow one fresh retry (append validation errors for bad format); down on repeated failure: non-zero exit, timeout, empty stdout, second invalid format, or a launch the permission layer refuses.

- **L2**: GPT-written, GLM down -> the card. GLM-written, GPT down -> GLM-5.4 xhigh self-check (enough for DONE; name it in one line of the closing report), then the card if that fails.
- **The L2 card**: Attended: ONE non-blocking owner card per episode for bajzi:reviewer Agent with model `sonnet`, effort `high` (never Opus); park unless approved. After approval run `worker --fallback-ok` only during a GLM peak or 5-hour limit; otherwise run the review without it. Autopilot: run bajzi:reviewer sonnet high without a card; log the switch in the autopilot decision log. A night run parks the check. Report `external reviewer <provider> failed (<reason>), Sonnet reviewed this round` when used.
- **L3 Claude main**: GPT-written, GLM down -> Tier 2/3 the other GPT model as last-fallback self-check (sol medium or astra high), then park; Tier 1 stays BUILT until GLM is back. GLM-written, GPT down -> park.
- **GLM session**: GLM-written, GPT down -> GLM-5.4 max as last-fallback self-check, then park. GPT-written, GLM down -> park.
- **GPT session**: GPT-written, GLM down -> park as BUILT until GLM is back. GLM-written -> rule 0, park if GPT is down.
- **L0**: failed external launch -> same round, no card, bajzi:reviewer Agent with model `sonnet`, effort `high` and the same Sonnet report line.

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
