model: glm-flash - one fix wave per sprint after review round 1, via glm -p for a mechanical fix; where the L3 Claude-main or the L2 table applies (dispatch.md step 3), a real-programming fix (a non-trivial fix) via `gpt -p` on astra low; L2/L3 Tier 1 or risk-bearing fixes by writer family: GPT-written: the writer's GPT model high; GLM-written: G54 high; never the reviewer. L0 only (`worker --level 0`): sonnet (bajzi:fixer). What round 2 leaves open goes to the close (owner/debt), never to another fixer.

At L0 override the model line above: Sonnet only, never GPT or GLM. Mechanical Tier 2/3: Sonnet low -> Sonnet medium after failure, then the day-run ladder.
At L1 override the model line above: mechanical Tier 2/3: GPT sol low -> GPT sol high -> real programming (GPT astra low); otherwise use the GPT writer’s model and effort (Tier 1 or critical: astra high) (`SAVER-L1.md`). GPT off: follow L1, only GLM in `SAVER-USE.md`. On a Claude main at L3: the L3 Claude-main table's fix rung (`SAVER-L3-CLAUDE.md`) via `glm -p` / `gpt -p`; the Claude fixer runs only at L0.
Mechanical Tier 2/3 at L2/L3 (Claude or GPT main): Flash high -> after 2 failed test rounds GPT sol high -> real programming (GPT astra low). Flash off, peak or limit: GPT sol low -> GPT sol high -> real programming (GPT astra low). If unclear, use real programming. For fixes the writer-family rule overrides these steps unless a provider override applies.

Use this template to dispatch a fixer after a review round returns
BLOCKING > 0.

Fill in before dispatching:
- findings: <verbatim BLOCKING list from the reviewer's verdict block>
- owned files: <list, same as the implementer's>

---

Fix exactly the findings below in <owned files>. Do not touch anything else.

Findings:
<verbatim BLOCKING list>

Forbidden routes to green - using any of these fails the fix outright:
- deleting or skipping a failing test (.skip, .only, xfail-style markers)
- excluding a test, file or directory via runner configuration
- loosening an assertion, widening a type, adding an ignore comment
- catching and swallowing an error
- lowering any threshold (coverage, lint, perf budget, timeout, retry count)

If a finding is genuinely wrong, say so with reasoning and change nothing -
the orchestrator decides, not you.

Return, at most 10 lines: what changed, file by file.

Never paste file contents, raw test output or diffs into your report.
Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.
