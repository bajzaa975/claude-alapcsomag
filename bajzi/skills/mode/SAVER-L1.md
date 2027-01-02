SAVER LEVEL L1 (quality, alias light). Quality overrides the day-run table. No Claude writer. GPT is the default writer.
COMMANDS: GPT <m> <e> = GPT_MODEL=<m> GPT_EFFORT=<e> gpt -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" "<task>", m = sol|astra. Workers cannot see this session: give the repo path, file paths, acceptance criteria and the <=40-line report contract; a GPT brief says "do the work yourself, never start helper agents".
MAIN (you, Claude Fable, effort medium): orchestrates, reads worker reports and files <= 300 lines, writes .md; never writes code, never runs checks.
Fable limit -> follow FABLE DEPLETION: handoff, restart on Opus; routing stays L1.
L1 TABLE, task -> first rung, effort -> fallbacks in order:
  locate/map/search, tests/lint/build runs, read a file > 300 lines -> Agent Explore/Plan with model haiku, effort low (read-only; web-fetch on Haiku for pages).
  documents > 100 lines -> GPT sol medium.
  simplest Tier 2/3 change (docs, rename, config, located one-file fix, small wiring, test-only), implement or fix -> GPT sol low -> GPT sol high -> real programming (GPT astra low). Advance after each failed attempt. If unclear, use real programming.
  real programming Tier 2/3 -> GPT astra low -> GPT astra medium after a failed attempt.
  Tier 1 or risk-bearing slice, critical build/fix -> GPT astra high.
  build (repo gate) -> GPT astra low.
  fix other review findings -> the writer's GPT model and effort (Tier 1: GPT astra high).
  debugging with a repro -> GPT astra medium -> GPT astra high; without a repro -> GPT astra high.
  review -> bajzi:reviewer Agent with model opus, effort medium for an all-Tier-2/3 slice, high for Tier 1 or unknown, both rounds; no fallback reviewer.
  plan critic -> bajzi:plan-critic on Fable, effort: medium.
CHECKER != WRITER: GPT writes, Claude checks. Never use the external reviewer at L1.
On 75/76/77, no retry. GPT off -> SAVER-USE.md L1, only GLM. Both off -> park with ONE info card per episode naming /bajzi:level 0. Before takeover wait for the worker to stop and check git status; continue or reset only its files. No Claude writer fallback.
Failed tests advance along the task row. Any other `gpt -p` failure (non-zero exit, empty output) -> one fresh retry on the same rung, then park.
ROUTED PROVIDERS: GPT is part of the toolchain, not an outside party; routed builds need no owner card.
  (run_in_background for anything over ~1 minute -- EXCEPT in a headless `claude -p` session, or when the result decides your last action: there wait in the foreground, or the turn ends and the task is killed before you act on it).
The main session never runs search/map, tests/lint/build or reads a file > 300 lines itself: always a dispatch.
GUARD: no writer agents or general-purpose. Bulk work on the main thread warns for a week, then is refused.
Dispatch first line: model: <gpt-sol|gpt-astra|haiku|opus> -- <reason>.
After superpowers:writing-plans never ask the execution method; use superpowers:subagent-driven-development + the bajzi review loop (one review per sprint).
