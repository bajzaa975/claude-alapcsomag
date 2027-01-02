model: glm-flash - implementing a Tier 2/3 slice with TDD, via glm -p (mechanical: docs, rename, config, a located one-file fix, small wiring, test-only edits). Where the L3 Claude-main or the L2 table applies (L2 and L3 on a Claude main), a real-programming (Tier 2/3) slice (new behaviour, multi-file logic, a non-trivial fix) goes to GPT astra low first: `GPT_MODEL=astra GPT_EFFORT=low gpt -p --permission-mode bypassPermissions --settings "<deny file>" "<task>"` (dispatch.md step 3: the same brief file on stdin), and an unclear slice counts as real programming. A Tier 1 or risk-bearing slice (locks, concurrency, quotas, auth, money, migrations, destructive scripts; file count alone is not risk) -> glm (glm_model): a failing test per changed branch. No Claude writer at a saver level (L1-L3): the saver guard refuses bajzi:implementer and bajzi:implementer-risk; L0 only (`worker --level 0`): sonnet.

At L0 override the model line above: Sonnet only, never GPT or GLM. Mechanical Tier 2/3: Sonnet low -> Sonnet medium after failure, then the day-run ladder.
At L1 override the model line above: mechanical Tier 2/3: GPT sol low -> GPT sol high -> real programming (GPT astra low); otherwise use astra low for real programming, astra high for Tier 1 or risk (`SAVER-L1.md`). GPT off: follow L1, only GLM in `SAVER-USE.md`. On a Claude main at L3: the L3 Claude-main table's write rung (`SAVER-L3-CLAUDE.md`) via `glm -p` / `gpt -p`; the Claude implementer runs only at L0.
Mechanical Tier 2/3 at L2/L3 (Claude or GPT main): Flash high -> after 2 failed test rounds GPT sol high -> real programming (GPT astra low). Flash off, peak or limit: GPT sol low -> GPT sol high -> real programming (GPT astra low). If unclear, use real programming. For fixes the writer-family rule overrides these steps unless a provider override applies.

Use this template to dispatch the implementer for one slice.

Brief must carry, verbatim, never paraphrased:
- owned files: <list> (disjoint from every other slice in flight)
- acceptance criteria: <verbatim from the source doc>
- test command: <exact command to run>

---

Implement <slice description> in <owned files> only. Write the failing test
first, then make it pass.

Meet exactly the acceptance criteria above - do not narrow, widen or
reinterpret them. Run: <test command>

Return, at most 15 lines:
- files changed
- test counts (pass/fail)

Never paste file contents, raw test output or diffs into your report.
Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.
