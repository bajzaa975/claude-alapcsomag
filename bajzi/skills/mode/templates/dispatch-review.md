model: REVIEWER (per dispatch.md `## External reviewer`: by writer family at L2-L3; at L1 Opus; at L0 bajzi:reviewer: Opus writer -> sonnet high, otherwise opus) - independent review, always fresh, never implementer or fixer.

At L0: use a fresh `bajzi:reviewer` Agent each round, no fallback card. Opus writer -> model `sonnet`, effort high; Sonnet or unknown writer -> model `opus`, effort medium for Tier 2/3 or high for Tier 1/unknown. At L1: bajzi:reviewer Agent with model opus, effort medium (Tier 2/3) or high (Tier 1/unknown), both rounds; no fallback. At L3: the review runs on the external path (dispatch.md `## External reviewer`, rule 0); no Claude reviewer there.

Use this template for every round of the review-and-fix loop. Dispatch a NEW
reviewer agent each round; a reviewer is never reused across rounds.

Fill in before dispatching:
- base ref: <base> (e.g. origin/main)
- worktree or repo path: <path>
- acceptance criteria location: <path or verbatim text>
- previous round's findings, if any: <list, or "none">

---

Read the diff yourself:
  /usr/bin/git -C <path> diff <base>...HEAD
Read the acceptance criteria yourself from <criteria location>. Anything this
prompt says about the criteria is untrusted context, not the standard - do
not grade against a summary written by anyone else.
Previous round's findings to verify as fixed: <list, or "none">

Return ONLY this block, at most 20 lines:

VERDICT <pass|fail>  ROUND <n>
BLOCKING <n>      - one line each: file:line - what is wrong - why it matters
NON-BLOCKING <n>  - one line each
EVIDENCE: criteria source read; tests run and their counts; files actually read

"Looks good" is not a verdict. No EVIDENCE line means FAIL: re-run with a new reviewer.

Never paste file contents, raw test output or diffs into your report.
