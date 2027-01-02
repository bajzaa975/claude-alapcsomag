# Provider overrides

These replace conflicting level rows for new work only. On 75 (weekday peak), 76 (quota) or 77 (owner), do not retry that provider for the same task. For new work, a quota refusal expires at reset or after 30 minutes, whichever comes first. GLM still waits out any weekday peak. No owner action is needed. Before takeover wait for the first writer to stop, inspect `git status`, then continue the partial change or reset only that worker's files. Never two writers. If neither provider can write, park with ONE info card per episode; never use a Claude writer.

## L1, only GPT
No table change. GPT writes, Haiku reads, Opus reviews.

## L1, only GLM
Every GPT write, build and debug row -> GLM-5.4 high; documents > 100 lines -> GLM flash high. Use glm -p --permission-mode bypassPermissions --settings "{{WORKER_SETTINGS}}" --effort high (add --model haiku for flash). Readers stay Haiku; bajzi:reviewer stays Opus. At GLM peak or limit wait, never a Claude writer.

## L2, only GPT
Use the GLM PEAK row all day: reading -> Claude Haiku low; mechanical Tier 2/3 writes and fixes -> GPT sol low -> GPT sol high -> real programming (GPT astra low); other writing -> GPT astra low (Tier 1: high). Use the project Claude reviewer, no card.

## L2, only GLM
Locate/map/search, tests/lint/build and repo gate, files or documents > 100 lines, mechanical Tier 2/3 changes and fixes -> FLASH.
Real programming Tier 2/3 and debugging with a repro -> FLASH first with exact acceptance criteria; after ONE failed attempt -> G54.
Tier 1 or risk-bearing slices and their fixes, debugging without a repro -> G54. Other fixes -> original writer model; after one failure -> G54.
Review by the project Claude reviewer, no card; never substitute GLM self-check. GLM peak or limit: read with Claude Haiku low, writing waits.

## L3
Only GPT: mechanical Tier 2/3 writes and fixes -> GPT sol low -> GPT sol high -> real programming (GPT astra low). Use the main session's down-provider rules for 75/76/77. Fall back or park; no Claude writer.
