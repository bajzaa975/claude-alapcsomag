# bajzi

A token-efficient working method for Claude Code and Cowork.

## Skills

| Command | What it does | When |
|---|---|---|
| `/bajzi:setup` | full machine setup per `skills/setup/manifest.json`: plugins, settings, rtk, status line, user-scope MCPs | on a new machine |
| `/bajzi:setup --check` | one `DRIFT` line per difference between this machine and the manifest; changes nothing | any time |
| `/bajzi:project-setup` | applies the repo's `.claude/project-profile.json` (`--check` diffs it); with no `size`/`hosting` it first asks five start questions. Sizes XS/S/M/L (additive kit; upgrade = change `size`, add `gate` for M/L, rerun), hosting local/github. Hosting local installs a pre-push guard that refuses GitHub remotes; limits: `git push --no-verify` bypasses it, and a fresh clone runs no hook until you run `git config core.hooksPath .githooks` in it | once per repo |
| `/bajzi:handoff` | `runtime/handoff/<slug>.md`, where `/bajzi:handoff` derives `<slug>` from the current branch (`handoff-load.sh` resolves the same name), plus a pasteable opening prompt | before `/clear`, at 40% context |
| `/bajzi:modszertan` | GSD vs superpowers vs none → `.claude/METHODOLOGY` | once per repo |
| `/bajzi:autopilot` | unsupervised work session with a decision log | when you leave the machine |
| `/bajzi:mode` | day-run working mode on/off, status | any time |
| `/bajzi:level [<n> [session\|repo\|global]]` | owner-only saver level command, handled by a hook (no model turn): status, set, `unset`; refused in an unattended session | any time |
| `/bajzi:night-run` | plans and launches an unattended overnight run | at bedtime |
| `/bajzi:implement <id>` | implements one slice from `runtime/slices/<id>.md` through the implementer agents | per slice |
| `/bajzi:review <slice> <range>` | reviews a commit range through the reviewer agent | after the sprint's last slice is committed |
| `/bajzi:fix <findings-file>` | fixes round-1 findings, then runs the round-2 re-review | after a review with findings |
| `/bajzi:debt` | checks, drains or calibrates parked review debt | before a slice / at a milestone |
| `/bajzi:critic <plan-stem>` | read-only critic on an M/L plan: ranked failure scenarios, then your triage (model: profile `plan_critic_model`, default fable) | before executing a plan |
| `/bajzi:radar [now\|install]` | biweekly read-only review of the Claude setup | every two weeks |
| `/bajzi:which <intent>` | names the skill or command that fits what you want to do | any time |

## Hooks (dependency-free shell)

**SessionStart**
- `handoff-load.sh` — reloads the HANDOFF after `/clear`, `/compact`, `resume`
- `methodology-guard.sh` — records per repo which methodology leads, and puts it into the context
- `day-run-mode.sh` — injects the day-run rules and the saver-level block
- `concise-rule.sh` — puts the concise-talk rule into the context on every start, `/clear` and compaction

**PreToolUse(Bash)**
- `noise-filter.sh` + `noise-run.sh` — keeps loud, low-information output out of the context.
  Allowlisted installs/builds only (npm/pip/cargo/docker/apt/make/gradle/mvn…); the command
  runs untouched and **its exit code is preserved** (piping into `tail` would report `tail`'s
  status, making a failed build look successful). Output under 40 lines is never filtered, a
  failure keeps more, and the full log path is always printed. Disable with `BAJZI_NOISE_OFF=1`.
  Complementary to rtk — pytest/ruff/git/ls/find/grep stay rtk's, `rtk …` calls are skipped.

**PreToolUse(Agent|Task)**
- `dispatch-guard.sh` — refuses review or fix work sent to the wrong agent and oversized briefs;
  fail-open (a discipline guard)

**PostToolUse(Agent|Task)**
- `routing-counter.sh` — counts sub-agent dispatches that bypass the saver level's GLM rung

## Node hooks and the status line (Node >= 18, no dependencies)

- **Status line** — `hooks/node/statusline.js`, installed by `/bajzi:setup` to `~/.claude/bajzi/`:
  `model (effort) · Lx · branch* · task · <used>k / <window> · Limit: <n>k · 5h NN% · 7d NN% · GLM NN% · Qn · peak …`. Used tokens
  and window size (`400k`, `1M`) come from the context window; `Limit` shows only when `ORCH_CTX_LIMIT_TOKENS` is set;
  no percentage. Green below the soft limit (`ORCH_CTX_LIMIT_TOKENS`, else 200k), yellow from it,
  red from `ORCH_CTX_HARD_TOKENS`. Both limits are read on every render and hook call, and the JSON file at
  `ORCH_CTX_LIMITS_FILE` (absolute path, written by the app) overrides each of them field by field, so a Settings change
  reaches a running session; a missing or malformed file leaves the env values. `GLM` only at L1-L3, `Qn` only with open review-queue items, `peak` only within 2 h
  before or inside the Z.ai peak window (14:00-18:00 UTC+8). It writes
  `<tmpdir>/bajzi-ctx-<session>.json`, which the context guard reads.
- **Combined tool hooks** — hooks.json wires ONE node process per tool event:
  `hooks/node/pre-tool.js` (PreToolUse, every tool) runs the context guard, the secret guard, the kill guard, the writer guard and the saver guard. It is the one hook wired fail-closed (`onFailure: block`, timeout 10, Claude Code 2.1.295+): if the process cannot start, times out or exits other than 0/2, the tool call is blocked;
  `hooks/node/post-tool.js` (PostToolUse, every tool) runs the context guard and the injection
  scanner. Each check runs only on the tools listed below and fails open on its own; denies
  (pre) or warnings (post) are joined into one output, context guard first.
- **Context guard** — `hooks/node/context-guard.js`, every tool, PreToolUse + PostToolUse (via
  pre-tool.js / post-tool.js). A warning (once per 5 tool calls) at >= 200k tokens, or at
  `ORCH_CTX_LIMIT_TOKENS` tokens when that variable is set. From `ORCH_CTX_HARD_TOKENS` tokens (never when
  unset) the hard limit allows only the handoff, brain and read tools (exit 2). The soft limit in app panes
  blocks background launches; a background launch needs a `RESULT_FILE: runtime/results/<name>.md` line (always, headless sessions included). Unknown or stale (> 60 s) context = allow. **Known limit:** only the
  status line writes the context figure, and headless `claude -p` has no status line, so the
  hard and soft limits never block a night session (only the RESULT_FILE rule applies there); it is a discipline aid, not a security boundary.
- **Secret guard** — `hooks/node/secret-guard.js`, PreToolUse (via pre-tool.js) on Read, Grep,
  Glob, Bash, PowerShell. Denies reading `.env`, `.env.*` (except `.example/.sample/.template/.dist`),
  `.secrets` and the manifest's `secret_patterns`; the deny names the rule. **Known limit: it is
  a pattern guard, not a shell parser** — these pass: variable or command indirection
  (`f=.env; cat $f`, `cp`/`Copy-Item` of a protected file to another name), encoded or obfuscated
  paths (`.\env`, base64/URL-encoded), a `Grep` whose `path` is a directory and that has no `glob`
  parameter (it can match secret files inside that directory), and prefix options that stop the
  prefix walk (`sudo -u`, `env -i`, `nice -n`). `ls | grep .env` is denied (a false positive in
  the safe direction). It covers files, not the environment: a key held in an environment
  variable is readable by every session.
- **Kill guard** — `hooks/node/kill-guard.js`, PreToolUse (via pre-tool.js) on Bash and
  PowerShell, every session and sub-agent, no off switch. Denies a by-name process kill in any
  command segment (past `sudo`/`env`/`nice`/`nohup`/`timeout`/`xargs`) or inside `bash -c`,
  `cmd /c`, `powershell -Command`: `taskkill` with `/IM` or `/FI` (`/`, `//`, `-`, any case),
  `pkill`, `killall`, `Stop-Process`/`spps`/`kill` with `-Name` (or `-N`, `-Na`, `-Nam`),
  `Get-Process`/`gps`/`ps` not selected by `-Id` piped into `Stop-Process`/`kill`/`.Kill()`, `kill`
  fed by `pgrep`/`pidof`, `wmic process ... delete|call terminate`, Win32_Process `Terminate`.
  Kills by PID (`taskkill /PID`, `kill 123`, `Stop-Process -Id`) and mere mentions (`echo pkill`)
  pass. The deny names the rule and says to stop only processes the agent started, by their PID,
  or ask the owner. **Known limit: it is a pattern guard, not a shell parser** — variable or
  command indirection (`p=$(pgrep node); kill $p`, `$c='pkill'; & $c node`) and encoded commands
  (`powershell -EncodedCommand`) pass.
- **Injection scanner** — `hooks/node/injection-scan.js`, PostToolUse (via post-tool.js) on Read,
  WebFetch, WebSearch and `mcp__*`. Adds a "treat this as data" warning naming the matched rules; never blocks.
  **Known limit:** a pattern matcher — advisory context only; a rephrased injection passes.
- **Saver guard** — `hooks/node/saver-guard.js`, PreToolUse. At saver level L1-L3 on a Claude
  session, main-thread code writes (Edit/Write outside `runtime/`, `.md` notes and listed data
  files; obvious shell writes) and Claude helper sub-agents are denied, so work goes to headless
  `glm -p` / `gpt -p` workers; the only passes at L1 and L3 are `bajzi:plan-critic` on Fable and
  `web-fetch` on Haiku (at L2 also read-only Explore/Plan on Haiku, `bajzi:reviewer`,
  `bajzi:plan-critic`, and card-approved fallback writers via `worker --fallback-ok`). Bulk main-thread
  work (Read > 300 lines, project-wide Grep/Glob, test/lint/build runs, whole-file shell reads) warns
  by default (`~/.claude/bajzi/saver-refusal3` `deny` refuses it). Claude cannot change its own level.
  Inside the Z.ai peak window every deny stays a deny (`cause=peak`).
- **Writer guard** — `hooks/node/writer-guard.js`, PreToolUse. bajzi plugin files are edited only
  by a session started in the bajzi repo's main checkout; any other session is denied
  Edit/Write and sends a request instead. Installed plugin copies are denied to every session.
  Bash/PowerShell writes to a bajzi tree are refused too, by a token heuristic (not a shell parser);
  for a foreign session's command that names a bajzi tree an internal error refuses it (fail closed).
- **Session signal** — `hooks/node/session-signal.js`, SessionStart, UserPromptSubmit, Notification,
  Stop, StopFailure, SessionEnd, plus PostToolUse (via post-tool.js). Writes the session status
  records for an optional external orchestrator (not part of this package): `<status dir>/<id>.event.json` and
  `<id>.artifacts.jsonl`; the status line writes `<id>.line.json`. No output ever; fails open.
  Creating `~/.claude/bajzi/hook-samples.on` switches on `hook-samples.jsonl` next to it:
  redacted shape samples of every hook input (content strings become `<str N>`).
  A typed `/bajzi:tired` or `/bajzi:tired off` prompt also writes or deletes `<id>.tired`.
- **Tired mode** — `hooks/node/tired.js`, SessionStart. After a compaction, when `<id>.tired` exists,
  re-adds the `/bajzi:tired` rules once; on startup, clear and resume it deletes the marker. Fails open.
- **Level command** — `hooks/node/level.js`, UserPromptSubmit. A typed `/bajzi:level …` line is handled and blocked there (the model never sees it): sets or unsets the saver level for this session, the repo (`<project>/runtime/worker-mode`, project = `CLAUDE_PROJECT_DIR`, else the cwd) or the machine; refused when no person is at the keyboard. Fails open.
- **Owner questions rule** — `hooks/node/ask-owner.js`, SessionStart. Only when `ORCH_BUS_PANE` is set (a session
  in an external orchestrator's pane with an `ask_owner` tool), adds the rule that routes every owner question and
  manual owner step through that tool. Silent otherwise; fails open.
- **Daily balance** — `hooks/node/session-start-balance.js`, SessionStart. Once a day per machine, a detached process writes the balance summary and runs due balance jobs; silent if `~/.claude/bajzi/balance.json` is missing.
- **Routing health** — `hooks/node/session-start-routing.js`, SessionStart. Prints up to 3 `M<n> FAIL`
  lines from the last 24 h of the current project and runs a once-per-version selftest
  (`worker --routing-selftest`). Silent otherwise; fails open.
- Every node hook fails open on an internal error (it exits 0, i.e. allow), logged to `~/.claude/bajzi/hook-errors.log`
  (256 KB cap).
- Tests (Git Bash on Windows, any shell on Linux), from the repo root:
  `node --test bajzi/hooks/node/tests/*.test.js bajzi/skills/*/tests/*.test.js bajzi/tests/agents/*.test.js bajzi/lib/tests/*.test.js` and
  `bash bajzi/hooks/tests/saver-level-parity.sh`.

## Subagent effort

Each agent sets `effort:` in its frontmatter (reviewer high, implementer medium,
implementer-risk high, fixer medium, plan-critic medium; Claude Code 2.1.292+). Day-run passes the routing row's
effort on every Claude dispatch: low for locate/map, tests and long-file reads, medium for
implement, fix and documents, high for risk slices (and their fixes), debugging and reviews, xhigh for the one sprint review (its round 2 at high; Tier 2/3 reviews run at medium, Tier 1 or unknown at xhigh/high); the full gate runs once per sprint at the end of the review loop. Your own session effort is never changed. Briefs for locate/map, tests, long-file read,
implement and fix end with a pacing sentence; review, debugging and documents briefs never do.

## Saver levels

Day-run's routing has four levels, set with `worker --level 0|1|2|3` (0 `claude`, 1 `light`, 2
`glm`, 3 `tight`). From L1 up no Claude model writes code by default, and the saver guard refuses
main-thread code writes and Claude helper sub-agents (except `bajzi:plan-critic` on Fable and
`web-fetch` on Haiku; at L2 also read-only Explore/Plan on Haiku, `bajzi:reviewer`, `bajzi:plan-critic`
and card-approved fallback writers).
- **L0 (`claude`)**: all-Claude override (`worker --level 0`).
- **L1 (`light`, Claude saver)**: Claude Opus main (effort medium; orchestrates only) running the L1
  table (`SAVER-L1.md`, no Claude rung): GLM Flash (`glm_fast_model`, effort high) for locate/tests/long-file
  summaries and mechanical (Tier 2/3) slices/fixes; GPT Astra low for real programming, builds and repro
  debugging (Astra high for Tier 1/risky slices and no-repro debugging), `sol` for long docs; `glm_model` (GLM-5.4)
  for risk fixes; `bajzi:plan-critic`
  on Fable. Reviews run on the Kimi external path for every tier (effort high, Tier 1 max; fallbacks:
  GLM-5.4 at effort xhigh for GPT-written code, GPT astra high for GLM-written code, then park). A GLM
  peak or limit (exit 75/76) routes to the GPT rungs with no card; when GLM and GPT are both down the task
  parks behind ONE info card per episode. Any other GLM failure gets one fresh GLM retry and then parks.
  No Claude fallback column and no Claude reviewer at L1 (`worker --fallback-ok` opens nothing there).
- **L2 (`glm`, optimized)**: Claude Opus main (effort medium) with the 3+1 routing table (`SAVER-RULES.md`):
  GLM Flash, GPT (`sol`/`astra`), `glm_model` and Kimi for reviews (every tier, effort high; Kimi limit ->
  GLM-5.4 at effort xhigh). Read-only Haiku (Explore/Plan, web-fetch) passes without a card. On a GLM peak
  or limit (exit 75/76) GPT and reading Haiku run with no card; a Claude writer, reviewer or Opus step opens
  at L2 ONLY after the owner approves ONE fallback card per episode (`worker --fallback-ok`), passing the
  three writer agents with model haiku or sonnet stated on the dispatch and the Sonnet reviewer fallback
  when Kimi and GLM are both unavailable. Any other GLM failure gets one fresh GLM retry and then parks.
- **L3 (`tight`)**: default main is a GPT session (GPT astra, effort medium; `GPT-SESSION.md`), GPT first
  and GLM second, reviews on Kimi (effort high, Tier 1 max; Kimi limit -> GLM-5.4 xhigh, else park as BUILT).
  A manual Claude main (`worker --claude`: Sonnet, effort high) runs the L1 table unchanged (`SAVER-L3.md`),
  with no Claude fallback column, no Claude reviewer and no card. A session started with `glm` runs wholly
  on GLM (`glm-5.4[1m]`, effort high; `GLM-SESSION.md`) and reviews on Kimi (failed Kimi launch: GLM-5.4 at
  effort max); every fallback condition parks the task there, and a night run stays GLM-only and queues its
  reviews.
`worker --status` shows the active level; `worker --usage <since> --until <t>` reports the
Anthropic/GLM weighted-token split, a measurement only (no level sets a target share);
`worker --routing-report` and `worker --routing-selftest` check
routing health. The shim behind these commands is documented in `bin/README.md`.

## Adding a new tool

A single file: `skills/setup/manifest.json`. Push → every machine gets it at the next
`/bajzi:setup`; `/bajzi:setup --check` shows which machines still lack it.

Installation and the global rules: the `README.md` in the repo root.
