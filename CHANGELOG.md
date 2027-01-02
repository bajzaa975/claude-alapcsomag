# Changelog

Newest first. Technical detail per component: [`docs/bajzi-package-spec.md`](docs/bajzi-package-spec.md).

## 2.0.3
- Mechanical Tier 2/3 changes and fixes start on Sonnet low at L0, Sol low at L1 or Flash high at L2/L3 on Claude or GPT. Sonnet retries at medium; Sol high precedes regular programming, including when Flash is unavailable.
- Added a routing guide by level. Quota messages no longer promise a GLM recheck inside the weekday peak.

## 2.0.2
- If GLM or GPT gets an early quota reset, new work can use it again within 30 minutes. The owner does not need to do anything.

## 2.0.1
- To speed up the git target guard, each session start now writes its own checkout registry record before removing records older than 24 hours instead of 7 days. Status files still keep 7 days of history.
- Known limits: several hundred sessions in one day can still make the guard slow on a slow drive. The first session start after the update begins cleanup, which may take several starts to finish. Readers requesting more than 24 hours of history won’t find older records in the registry after cleanup.

## 2.0.0
- Saver level 0 now uses only Claude models for builds, fixes, reviews and night runs. Sonnet reviews work written by Opus, and Opus reviews work written by Sonnet. The external reviewer setting no longer applies at level 0.
- Known limits: the saver guard refuses GPT and GLM launches at level 0 only while the gate is open (day-run is on or `CC_WORKER_MODE` is set). It cannot see a launcher inside a script file. The night-run checker is a general-purpose Claude agent that can edit files. Only its instructions tell it not to.

## 1.80.0
- Changing the saver level in an attended app pane now takes effect without restarting the session. A session override that recorded the previous pane setting expires when that setting changes. The next prompt refreshes the routing instructions once when the effective level or saver gate changes.
- Known limits: interactive `worker` sessions at L1 and L2, `worker --claude` at L3 and `split` at L2 keep their starting level. Sessions already open when you update need `/reload-plugins` or a restart.

## 1.79.2
- Fixed: the status line's GLM share refresh could leave its usage count running after the 60-second limit and start another one every minute. With a large transcript folder these piled up and slowed the machine. The whole count is now stopped at the limit, only one runs at a time, and after a failed count the next one waits 30 minutes.
- Known limits: a usage count that needs more than 60 seconds still never finishes, so the GLM share keeps its last value, or stays empty if there was none. Counts left over from an older version are not stopped by the update.

## 1.79.1
- Fixed: `/bajzi:level`, `/bajzi:use` and `/bajzi:top` ran but looked refused, and could put the typed command back into the input box. They now stop without a model turn, and the answer starts with the result (`Done: ...` or `Nothing changed: ...`).
- Known limits: Claude Code still puts its own `Operation stopped by hook:` in front of the answer. The empty input box was measured on Linux, not on Windows.

## 1.79.0
- New: `/bajzi:level check` shows whether this session is really held to its saver level: the level, whether the guard is active, how much GPT, GLM and Claude worked, and what was refused. It ends with OK, LOOK (with the reason) or NOT ENFORCED. The hook answers from the logs, not the model.
- New: The status line shows `L0 (NO GUARD)` when a session runs at level 0.
- Changed: At L1-L3 the guard also refuses headless Claude launches and code written through inline Python or Node commands when it recognises them with certainty. Other suspicious commands run, but are logged as a warning and shown as LOOK.
- Known limits: a script saved to a file and run later can still go unnoticed, and a harmless note can sometimes cause a LOOK. GPT and GLM launches made before this update show as `unknown`.

## 1.78.0
- New: `/bajzi:use glm|gpt|both` chooses which provider takes new work on this machine; without an argument it shows the switch and any outage. Running tasks finish. Only the owner can use it.
- New: When GLM or GPT reports that its quota is used up, new work goes to the other one until the reset and then switches back by itself. The GLM weekday peak hours are handled the same way.
- New: `/bajzi:top on|off` marks a repo as a top project. While a provider is off, L2 reviews run on the Claude reviewer without a card: Opus in top projects, Sonnet elsewhere.
- New: The status line shows whether GPT (L1) or GPT and GLM (L2, L3) are on, and if not, why and until when.
- Changed: The GLM peak window now applies Monday to Friday only.
- Changed: A Claude writer can no longer be approved at L2. If both providers are off, writing waits until one is back.

## 1.77.0
- The usage balance jobs now read each transcript once per run instead of once per hour and provider, so they finish much faster with the same numbers.
- A balance job stops by itself after 20 minutes, only one runs at a time on a machine, and a daily run that was cut short is repeated, so no day's summary is lost.
- The weekly usage card and the warning card are written in plain sentences. Set `card_language` to `hu` in `balance.json` for Hungarian cards; the default is English. The technical report in `routing-status.md` is unchanged.
- When a review closes with a serious finding still open, it prints a ready-to-paste owner option for one more repair round.

## 1.76.0
- SessionStart now prefers your pane's recent handoff even when the branch file is missing or its owner is unknown. The note tells you where to save the next handoff.

## 1.75.2
- Round 3 and capped-twin refusals now show the exact authorisation text and where to put it on a new owner card. The review and fix skills include a ready-to-paste option. Approval rules are unchanged.

## 1.75.1
- SessionStart loads handoffs with fewer processes, making it less likely to time out on busy machines. If time runs short, it still selects your pane’s handoff and tells you which optional checks it skipped.

## 1.75.0
- Removed Kimi from routing and launchers. L2/L3 reviews now cross GLM and GPT writer families. Upgrades retire only matching old shims; usage history remains readable.

## 1.74.0
- Fixed: When another pane owns the branch handoff, SessionStart prefers this pane's newest file under 24 hours old by sidecar timestamp whose first line starts with `# HANDOFF`. Other notes are skipped. The write guard now tells the pane where to save its own handoff.

## 1.73.0
- Changed: The global rules, guides and mode texts count context in tokens as reported by the hooks, no longer in percent. In an orchestrator app pane a session never asks the owner for `/clear`, because the app clears it. Machines get the new global rules through `/bajzi:setup`, which now reports outdated rule items (`DRIFT global-rules outdated`) and replaces only those.
- Changed: At the hard context limit a session can still post a card to the owner (`ask_owner`, `owner_answered`, and the ToolSearch lookup that loads them). Every other blocked tool stays blocked.

## 1.72.5
- Claude launches now use family aliases to follow the latest version. Existing reviewer lists and saved night-run configs resolve Claude ids on read, without a migration. Reviewer checks and setup drift compare families, not versions.
- Saved Claude ids with `[1m]` resolve to plain aliases. Story, triage and supervisor prompts now follow the selected family at run time without rewriting saved briefs or paths.
- Added Opus and Sonnet 5.6 prices alongside 5.5 for usage accounting.

## 1.72.4
- Fixed: The status line and `ctx_window` now show the effective auto-compact window instead of the model maximum. Both omit the window until it can be estimated.

## 1.72.3
- Fixed: When the old process exits late, the resumed session stays open and only the old process's file locks are released.

## 1.72.2
- Changed: A session no longer tells the owner it waits on a card it only knows from a handoff: it re-posts the card and keeps working on everything else (sessions stopped and claimed unseen cards were waiting).

## 1.72.1
- Changed: The saver guard L2 refusal text names `gpt -p` as the first worker and says a refusal is never a stop (sessions stopped and asked the owner instead of dispatching to GPT).

## 1.72.0
- Changed: The auto-mode worker rule set up by `/bajzi:setup` now also allows the GPT (`gpt -p`) and Kimi (`kimi -p`) headless workers, also from a separate working copy, under the same condition as GLM: `bypassPermissions` only with a deny-list `--settings` file. Run `/bajzi:setup` on each machine to apply it.

## 1.71.1
- Changed: a request the owner typed into a session is the approval: the session acts at once and posts no approval card for it. Cards stay for decisions the owner did not request, including the four owner-only limits; a stale own card is closed with `owner_answered`.

## 1.71.0
- Changed: L1 is now Quality (`quality`; `light` remains an alias). A Fable main at medium effort delegates reads and check runs to Haiku and writing to GPT: Sol low for simple changes, Astra low for regular work (medium after a failed attempt), and Astra high for Tier 1 or critical work. The `bajzi:reviewer` agent runs on Opus at medium for Tier 2/3 or high for Tier 1 or unknown tier, with no fallback. Quality uses no GLM, night runs use the same routing, and the status line shows `L1 (Qual.)`.
- Preserved: The former L1 routing table is now the L3 Claude-main table (`SAVER-L3-CLAUDE.md`).

## 1.70.1
- Fixed: An owner's own approval card for an extra fix round is no longer refused because the task already used an earlier extra round. Amy's limit is unchanged.

## 1.70.0
- Added: `launch-scheduled.sh` runs a rendered night in the foreground without a terminal, forwards stop requests and restores the original settings when the runner exits. A watcher cannot restart a scheduled night after its settings have been restored.

## 1.69.1
- Fixed: Fix rounds no longer repeat the plan check once a slice has a valid round-1 findings file for that slice.

## 1.69.0
- Added: A direct owner answer can unlock one extra fix round for a slice, either a third round or a round-1 copy blocked by a capped twin. Owner and Amy authorisations share the same single-use limit.

## 1.68.0
- Added: `render.sh` prepares night runs non-interactively using the same checked renderer as PHASE C, with baseline denies and rules-bound permission inputs. Add-on allow rules come from the planning step's `addon-allow.txt`, which the renderer reads and never rewrites, so a permission judgment cannot drop one. While a night run holds the run lock, the renderer refuses with `RUNNER ALIVE` and leaves the earlier files untouched. Local stories now merge the base and retest before fast-forwarding.
- Fixed: Night-run approval lists every rendered add-on allow rule and labels rules added only by the planning judgment.
- Added: `LOCAL_ONLY=1` for night runs without a GitHub remote or CI, with fast-forward-only merges after review and tests pass. Dry runs now end cleanly without a state file.

## 1.67.0
- Changed: after a plugin update, the next session automatically refreshes the installed router and launchers. You no longer need to rerun `install.sh`. Each replaced file keeps one `.bak` copy.

## 1.66.1
- Fixed: weekly routing status accepts 2–8 sentences and one closing question, explains unavailable assessments and clarifies zero measured usage. Pace lines distinguish a missing projection from a missing reference. Merged model counts remain writable.

## 1.66.0
- Added: routing balance scans usage and limit events by subscription, tracks Claude meter history and manual readings, estimates pace to reset and combines daily summaries across machines. Four-hour warning checks and a weekly status with an owner card run on the configured primary machine; answers never change routing.
- Removed: the GLM percentage target, its alarm and the status-line warning marker.

## 1.65.3
- Changed: execution roles that ran on GPT Sol high (writing a slice, the build/gate, debugging with a repro, the GLM peak/limit fallback for those rows) run on GPT Astra low; Tier 1 and critical work stays on Astra high, main sessions and task plans stay on Sol high.
- Changed: code writing is split by difficulty at L1 and L2: mechanical Tier 2/3 changes (docs, renames, config, a located one-file fix, small wiring, test-only edits) stay on GLM Flash first; real programming (new behaviour, multi-file logic, a non-trivial fix) and debugging with a repro go to GPT Astra low first, Astra medium only after a failed attempt, GLM-5.4 off-peak as the fallback. Flash after 2 failed test rounds steps up to Astra low; in the GLM peak the Flash writing row goes to Astra low; /bajzi:implement dispatch follows the split (an unclear slice counts as real programming).

## 1.65.2
- Changed: the GPT alias `astra` now maps to `codex,gpt-6.3-astra` (GPT-6.3 Astra); `sol` stays `codex,gpt-6.2-sol`.

## 1.65.1
- Fixed: the routing counter logs nothing on a non-Claude host (GLM, GPT router, Kimi): those hosts serve the Claude aliases with their own models, so the routing report's M4 no longer raises false leaks for a GPT/GLM session.
- Changed: routing report M6: zero refusal-3 warns over >= 3 live sessions runs the refusal-3 selftest case; FAIL only when it fails (or cannot run), else OK "rule proven live by selftest". The M4 and M6 card texts are corrected.

## 1.65.0
- Changed: 3+1 routing at every level. L1 (Claude saver): the main thread writes no code and Kimi reviews every tier. L2 keeps the only card-approved Claude fallback writers and reviewer. L3: the default main is a GPT session; `worker --claude` starts a Claude main on the L1 table.
- Added: saver-guard refusals: Claude helper sub-agents are refused at L1/L3 (except the plan critic on Fable and web-fetch on Haiku), main-thread code writes are refused from L1 up, and bulk main-thread work is warned or refused per the switch file.
- Added: routing measurement: `bajzi/bin/routing-report.js` (metrics, `--all-projects`, `--since`, `--selftest`), `worker --routing-report` and `worker --routing-selftest`, and a SessionStart routing health line with a once-per-version selftest.
- Changed: `cc-router.log` lines carry `exit=` and `dur_ms=`; `worker --reviewer gpt`; the context guard exempts web-fetch from the background result-file rule.

## 1.64.4
- Changed: the L2 (Optimized) table follows the 3+1 routing: GLM Flash takes search, test runs, long files and simple slices; GPT (Sol, Astra for Tier 1 or critical) writes risk-bearing slices, long documents and builds; GLM-5.4 fixes risk-bearing slices and debugs with a repro; Kimi reviews every tier.
- Changed: at L2 a GLM peak or limit moves the GLM rows to GPT and read-only Haiku without an approval card; Claude writer, reviewer and Opus steps still need the card. A night run at L2 may use those GPT and Haiku rungs.
- Changed: at L2 the checker is never of the writer's family (same family only as the last fallback), and the fixer is never the reviewer.

## 1.64.3
- Added: `GPT-SESSION.md`, the saver text for an interactive GPT session (loopback router host), with guard parity tests.
- Changed: GPT is the fallback builder while GLM is at its peak or limit; Astra high builds and fixes critical work, Sol high the rest.
- Changed: a headless `gpt -p` builder works alone: the saver guard refuses its Agent/Task calls (`CC_GPT_BUILDER`); an interactive `gpt` session may still start sub-agents.
- Changed: the saver texts say routed providers (GPT, Kimi, GLM) are part of the toolchain, not an outside party, so a routed build or review needs no approval card.
- Docs: spec §6.2 GPT role tables and critic catalogue; the day-run routing rows and the saver-level routing row match them.

## 1.64.2
- Fixed: the git-target guard no longer counts an earlier session of the caller's own pane (same pane id, this host or a record without host) as another live session; a different pane or another host still blocks.

## 1.64.1
- Changed: the `gpt` launcher maps the caller's `--model sol|astra` (also `--model=astra`) to the full router id, as `GPT_MODEL` already did; any other value is passed as given.

## 1.64.0
- Added: `gpt` launcher (with `gpt.cmd`; `install.sh` links it) that starts Claude Code through the local `ccr-gpt` router on GPT models. `GPT_MODEL` = `sol` (default, `codex,gpt-6.2-sol`), `astra` (`codex,gpt-6.2-astra`) or a full id; `GPT_EFFORT` = low|medium|high (default high, passed as `--effort`, the caller's own wins, an invalid value exits 64); the router key comes from `GPT_ROUTER_KEY` or the router config `APIKEY` (exit 78 when missing). `ANTHROPIC_*` from the parent environment is scrubbed. The spec's §6.2 gets a GPT roles table (model and effort per role); `/bajzi:mode` day-run rules and the routing counter know the GPT row. A level never selects `gpt`.

## 1.63.4
- Changed: the context guard and the status line read the soft and hard context limits from a live JSON file (`ORCH_CTX_LIMITS_FILE`, `{"soft": n, "hard": n}`, re-read on every hook call) before the spawn-time environment values, so a Settings change reaches a running session without a restart; a missing or bad file falls back to the environment and never blocks.

## 1.63.3
- Changed: context guard: stale token bridge no longer lets an idle session pass the hard limit; CTX-HARD text names the allowed brain note; debt calibrate gets a per-run RESULT_FILE (the brief names `runtime/results/debt-calibrate-<stamp>.md` and dispatch-guard R1 accepts exactly that token, so `/bajzi:debt --calibrate` works from an app pane).

## 1.63.2
- Changed: the glm wrapper's peak-window refusal no longer tells an L0/L1 session to do the task on Claude; it says to wait for the window to end or ask Amy.

## 1.63.1
- Changed: the plan critic runs on Fable at effort medium everywhere: the `plan-critic` agent's frontmatter and both critic dispatches in `/bajzi:critic` (the critic run and the harm-plan verdict run). New test `bajzi/hooks/node/tests/fable-effort.test.js` enforces it: every Fable-model agent declares `effort: medium` and every Fable dispatch line in the skills says `effort: medium`.

## 1.63.0
- Changed: GLM-only coders at the saver levels L1-L3. Claude keeps the main agent (Opus at L1 and L2, Sonnet at L3) and, at L1, haiku for search/locate; at L2 and L3 the main session never runs search/map, tests/lint/build or a long-file read itself (always the GLM Flash dispatch), and Opus never writes code and never reviews. Implement or fix a simple (Tier 2/3) slice -> `glm -p` on the flash model (`glm_fast_model`); a Tier 1 or risk-bearing slice, its fix rounds and debugging -> `glm -p` on `glm_model`. `bajzi:implementer`, `bajzi:implementer-risk` and `bajzi:fixer` are L0 only, bar the card-approved Claude fallback at L2 and L3 below. L0 (`worker --level 0`) stays the all-Claude override.
- Changed: the saver guard refuses every Claude writer sub-agent (`bajzi:implementer`, `bajzi:implementer-risk`, `bajzi:fixer`, `general-purpose`) from L1 up; the implementer-risk exemption is removed at every level (one new exception at L2 and L3: the card-approved Claude fallback below). At L1 a main-thread Edit/Write of a code file still passes; at L2/L3 it is denied as before. `Explore` and `bajzi:reviewer` pass at every level. The refusal text is the level's own: at L1 it says a writer agent is refused there and that, when GLM is down, the main session does the task after the owner's card; at L2/L3 it keeps the card-gated fallback text.
- Changed: the `reviewer` agent's default model is sonnet: it is the Claude fallback of the external Kimi reviewer. The day-run REVIEWER line and dispatch.md no longer send a review to Opus or to reviewer allow-list entry [0]. The REVIEWER line follows the saver level: at L1 it names the `bajzi:reviewer` agent on sonnet at effort high, at L2/L3 the external Kimi reviewer with the card-gated Sonnet fallback, at L0 the reviewer switch (no fallback card). The day-run table's review row defers to that line instead of naming Kimi itself.
- Changed: manifest `reviewer_models` adds `claude-sonnet-5-5`; entry [0] stays Opus because it is the main-session launch default (night-run MODEL, supervisor tick, day-run restart). Known cost: an Opus review would pass the served-model check unflagged.
- Changed: the routing counter logs a Sonnet or Opus sub-agent dispatch at L1 too (at L1-L3 for Opus) and no longer exempts `bajzi:implementer-risk`. One exemption: `bajzi:reviewer` on sonnet is never counted, because it is the review the level itself mandates (the L1 review, the Sonnet fallback review at L2/L3). The `sonnet[1m]` spelling is exempt too: the counter drops the brackets and matches it as `sonnet1m`.
- Changed: the saver guard lets an L2/L3 session on Claude write non-code data files: a `.md` note (not under a `skills`, `agents`, `commands` or `hooks` directory, not `SKILL.md`) and any file listed one absolute path per line in `~/.claude/bajzi/saver-data-paths`. Every path form (links, `..`) must qualify, so a `.md` link that exists and points to a code file is still denied; in the shell a write to a target that does not resolve (a dangling link), or that an `ln` in the same command creates, is denied too. Code stays denied and a split session is unchanged. The list file is a protected control file that only the owner edits: at L2/L3 a write to it, and an `rm`/`mv`/`cp`/`ln` naming it, are denied, in the peak window too. A missing or unreadable list adds nothing. Known limits of the shell check: `cp`/`mv` to a non-protected target passes, and a link planted by an earlier command or by another tool than `ln` is not seen.
- Changed: with the reviewer switch on `kimi`, /bajzi:review sends every round to Kimi, explicit Tier 1 slices included; Opus reviews only under switch `opus`, Tier 1 under `glm`; when the Kimi launch fails, the fallback reviewer is Sonnet at effort high, no longer Opus (at L0; at L2 and L3 only after the fallback card, and a Kimi limit first moves the check to GLM-5.4 at effort xhigh, see below).
- Changed: at saver level L1 every /bajzi:review round stays on the `reviewer` agent on sonnet at effort high, whatever the reviewer switch says; the Kimi and GLM reviewers never run at L1 (at L3 in the session, at L2 and at L0 by the switch). At L1 and L2 the review effort is always high, whatever `FC effort` prints (before, a Tier 2/3 review ran at medium); /bajzi:review step 2, dispatch.md rule 1 and the L1 text say the same. The review dispatch template names that reviewer instead of reviewer allow-list entry [0], which no reviewer takes.
- Changed: saver level L3 gets a routing table of model and effort per task class (`SAVER-L3.md`, the table of a Claude Sonnet session: `task -> GLM rung, effort -> Claude fallback`). A top-level GLM launch at L3 runs the orchestrator at effort high (L2 and the rest keep medium; `GLM_ORCHESTRATOR_EFFORT` or `glm_orchestrator_effort` overrides it); at L3 `worker` starts a Claude main session instead (below), and a session that reached L3 through a level switch while on Opus is told to ask the owner to run `/model sonnet`. On a Claude session at L3: locate/map/search and tests/lint/build run on the flash model at effort low; a file over 300 lines (summary only) and implementing or fixing a simple (Tier 2/3) slice on the flash model at effort medium; a Tier 1 or risk-bearing slice (writing and fixing it), debugging and documents over 100 lines on `glm_model` at effort high. A GLM session (`glm`, a night story) keeps its own table in `GLM-SESSION.md`: locate/map/search on `glm_model` at effort high; tests/lint/build and long-file summaries on the flash model at effort high; writing a simple (Tier 2/3) slice on the flash model at effort low, fixing its findings on the flash model at effort high; a Tier 1 or risk-bearing slice (writing and fixing) and debugging on `glm_model` at effort max. A `--effort <v>` on a `glm -p` or `kimi` command line is passed to the launched session unchanged, flash model included.
- Changed: at L3 the check runs in the session on the external path, whatever the reviewer switch says, instead of only being queued, and the checker is never the writer (CHECKER != WRITER, in the L2 and L3 texts and dispatch.md): code the flash model wrote (Tier 2/3; an unknown tier counts as normal) is checked by GLM-5.4, code GLM-5.4 wrote (a Tier 1 slice, debugging, documents over 100 lines) by Kimi. On a Claude session at L3 a normal check runs on GLM-5.4 at effort high and a critical check (code GLM-5.4 wrote, or an explicit Tier 1 slice) on Kimi at effort high. On a GLM session every check runs on the Kimi path (effort high for Tier 2/3, max for Tier 1 or an unknown tier) and a failed Kimi launch falls back to GLM-5.4 (`glm_model`) at effort max: the one case where GLM reviews GLM's code there. Under switch `glm` the GLM reviewer takes only flash-written code; its refusal line for GLM-5.4-written code stays. A night run (`$SAVER_QUEUE_FILE` set) keeps queueing its reviews. The Kimi model id is not changed by this release.
- Added: saver level L2 gets a routing table (`SAVER-RULES.md`) like L3. The main session is Claude Opus at effort medium. GLM first, every GLM line at effort high: locate/map/search, tests/lint/build, a file over 300 lines (summary only) and implementing or fixing a simple (Tier 2/3) slice run on the flash model; a Tier 1 or risk-bearing slice (writing and fixing it), debugging and documents over 100 lines run on `glm_model`. Review: the external Kimi reviewer at effort high for every tier; its launch passes `--effort <effort>` (high at L2 and at L3, the `FC effort` output at L0). Whether Kimi honours `--effort` is unverified.
- Added: the L2 and L3 tables have a Claude fallback column: at L2 Claude Haiku for the flash classes (a read-only locate agent), Sonnet for the GLM classes, and the reviewer agent on sonnet for a check, every fallback at effort high; at L3 Sonnet throughout (effort low for locate and tests/lint/build, medium for a long file, a simple slice and a normal check, high for the rest); Opus never. The column runs only after the owner's fallback card (next but one).
- Changed: the Claude fallback writers (`bajzi:implementer`, `bajzi:implementer-risk`, `bajzi:fixer`) are card-gated. While the owner's marker `~/.claude/bajzi/fallback-ok.json` is valid, the saver guard passes them at L2 with model haiku or sonnet stated on the dispatch (an id of theirs too) and at L3 with sonnet only. Without the marker, with an expired one, without a model, on opus or any other model, at L1, and for `general-purpose`, it refuses them. Such a fallback sub-agent's own Edit/Write passes inside the project only: outside the project, `.git`, `.githooks`, the protected control files and shell writes stay denied for it. The main thread's own code writes stay blocked at L2 and L3 whatever the session's model (the guard keys on the provider and on the hook input carrying no agent type, never on a model name). The guard's refusal text names the card gate.
- Added: `worker --fallback-ok`, the card gate of the Claude fallback at L2/L3. A GLM peak refusal (`glm` exit 75) or the GLM 5-hour limit (exit 76) stops the work: the task parks and the session posts ONE non-blocking fallback card per episode (default: no fallback). After the owner approves it, the session runs `worker --fallback-ok`, which writes `~/.claude/bajzi/fallback-ok.json` (`until`, `reason` peak or glm-limit, `set`) and prints the until time: the end of the peak window, else the `reset_at` of the limit file when it lies in the future; outside both it exits 64. The shim refuses no caller and the saver guard does not block the command. The routing counter logs an approved writer dispatch as `fallback=<model>` instead of a violation. Until the episode ends the table's Claude fallbacks then run, with no new card per task. No text sends a task to Claude on its own any more (before: `fails twice -> Claude` at L2, `exit 75 -> Claude`): any other GLM failure gets one fresh GLM retry, then parks. Under autopilot no card is needed: on exit 75 or 76 the session runs the fallback column on its own and logs the switch in the autopilot decision log. A night run stays GLM-only: every fallback condition parks the task and the morning report lists it. At L1 the same exit parks the task and posts the same card, and after the owner approves the main session does the task itself in its own thread, never a writer agent (the saver guard refuses it at L1 before and after the card); under autopilot the main thread does it and logs the switch.
- Added: the launcher recognises the Z.ai 5-hour limit. A GLM print launch (`glm -p`, `worker -p` at L2/L3) passes the child's stdout and stderr through unchanged while reading them; on Z.ai's `[1308]` line it writes `~/.claude/bajzi/glm-limit.json` with the reset time (read as UTC+8; one sample so far), prints one stderr line and exits 76. A failed `kimi` launch appends its exit code and the last 40 output lines to `~/.claude/bajzi/logs/kimi-errors.log`; its exit code and its output are unchanged.
- Changed: `worker` at L2/L3 starts a Claude main session instead of a GLM one: `claude --model opus --effort medium` at L2, `claude --model sonnet --effort high` at L3 (the caller's own `--model`/`--effort` win), with `CC_WORKER_MODE=<mode>` so the session's level texts resolve to that level. `worker -p` and a plain `glm` still run the whole child on GLM, so a GLM night (stories started as `glm -p`) is unchanged. `worker --status` prints a `worker launch` line. Amy project (ORCH_AMY_PROJECT=1): main session Sonnet high at every level. The orchestrator app sets the variable at pane launch (a session started outside it, e.g. on a VM, has it unset); an interactive `worker` then launches `claude --model sonnet --effort high` at L0-L3 (the caller's own `--model`/`--effort` win; `0`, unset or any other value keeps the per-level launch; a print launch is unchanged), and the `worker launch` line says so.
- Changed: a non-Anthropic session (`glm`, a night story) gets the new `GLM-SESSION.md` (the GLM-session table; every fallback condition there - peak, 5-hour limit, Kimi limit with GLM down - parks the task and is reported, and no Claude fallback exists from a GLM session) whatever the level file says; `SAVER-L3.md` goes to a Claude session at L3 only. The session-start mismatch line no longer tells a Claude session at L2/L3 to relaunch with `worker` for a GLM session (that session starts with `glm`), and neither do the `--level`/`--set` replies of the shim and of `/bajzi:level`.
- Fixed: inside the Z.ai peak window the saver guard no longer turns its write denies into allows: every block stays a block, also at L1 for a writer sub-agent (the log line says `cause=peak`).
- Changed: the destination of a `cp`/`mv` is judged like a shell redirect by the saver guard at L2/L3. A copy or move into `<project>/runtime/` passes, like a redirect, `tee` or heredoc write there (the Kimi review brief, test output); one that leaves it with `..` or through a link, and any other `cp`/`mv` destination outside the allowed dirs, is refused. `git mv`, `docker cp` and a PowerShell copy/move are not judged, and `/bajzi:mode` keeps writing its file.
- Fixed: the mode skill's level table no longer lists "Tier-2 findings" under the L3 GLM rung (`SAVER-L3.md` sends the fixes of a simple slice to the flash model), and its L1 row names the Sonnet reviewer. The session-start hook comment and dispatch.md rule 1 no longer say that a GLM session always queues its reviews or that the Kimi reviewer runs at L2 only.
- Changed: the fallback of the external Kimi reviewer is card-gated. A recognised Kimi limit (5-hour or monthly) moves the check to GLM-5.4 (`glm_model`) at effort xhigh on the external path, at L2 and L3 (effort max on a GLM session); only when GLM is at peak or limit too does the fallback card decide about the Claude reviewer (`bajzi:reviewer` on sonnet: effort high at L2, medium for a normal check and high for a critical one at L3). An unrecognised Kimi failure gets one Kimi retry, then GLM-5.4 at xhigh, then park; its error text is in `~/.claude/bajzi/logs/kimi-errors.log`. At L0 a failed Kimi launch still goes to the Sonnet reviewer at effort high. On a Tier 1 check the GLM-5.4 xhigh step is a self-check: it is enough for DONE, and the closing/release report says so in one line. The day-run REVIEWER line, dispatch.md (`## External reviewer`: rule 0 is the L3 split for a Claude session and keeps the in-session Kimi path for a GLM session; the "GLM wrote the code" refusal is the checker != writer rule), /bajzi:review step 2, /bajzi:fix, the dispatch templates, the agent descriptions, the two READMEs, `docs/dev-process.md` and the mode skill's level table say the same.
- Added: the DESIGN line under the day-run table. `day-run-mode.sh` reads `ORCH_AMY_PROJECT` (set by the orchestrator app at pane launch) and nothing else to pick it: `1` (an Amy project) -> `DESIGN: Amy project -- never design on your own initiative and never dispatch Opus for it; build the plan Amy hands over; a gap in it = park + report. Exception: the owner directs design in this session himself.`; `0`, unset or any other value -> `DESIGN: a critical design decision may go to an Opus sub-agent at effort high.` The design row of the table defers to it (`- design/planning/brainstorming -> ORCH, main thread; see the DESIGN line`).

## 1.62.1
- Fixed: /bajzi:review sends a review with an unknown tier (no slice file, the usual lone-slice case) to the `worker --reviewer` provider (Kimi/GLM); only an explicit Tier 1 slice stays on Opus. Before, every lone-slice review went to Opus and the switch was never consulted.
- Changed: the saver-guard refusal and the L2/L3 session-start text tell a Claude session how to author a design doc itself: write it under runtime/, then glm -p copies it byte-for-byte to its place.
- Changed: the talk-concisely rule exempts owner question cards: every option is explained in plain words with its consequence.

## 1.62.0
- Added: a SessionStart hook (`concise-rule.sh`, every source) gives every session a mandatory talk-concisely rule; requested reports stay complete.

## 1.61.2
- Fixed: the git target guard and the live-session readers no longer count a session whose Claude process is gone on this machine as live. Session-status and checkout-registry records now carry `claude_pid` and a machine identity (`ident`); a record from this machine whose pid no longer exists is skipped. Records without a pid, or from another machine, still count as live.

## 1.61.1
- Fixed: the installed status line copy (`~/.claude/bajzi/statusline.js`) is refreshed on every session start (startup, clear, compact, resume), not only at startup, so a plugin update reaches the status line and the context guard's token bridge without a full restart.
- Added: `setup --check` reports `DRIFT statusline-stale` when an installed status line copy's version stamp is missing or older than the plugin; nothing when no copy is installed.

## 1.61.0
- Changed: the writer guard also judges Bash and PowerShell commands that write to bajzi plugin trees (`sed -i`, redirects, `tee`, `rm`/`mv`/`cp` and the PowerShell equivalents), not only Edit and Write. Known limits: it is a token heuristic, not a shell parser, so variable indirection, `python -c` and git writes pass; an internal error refuses a foreign session's command that names a bajzi tree.
- Changed: in an orchestrator pane (`ORCH_BUS_PANE` set), AskUserQuestion is denied and the session is told to use `ask_owner`; under autopilot the autopilot rule and reason win.

## 1.60.9
- Changed: at the context hard limit the guard allows only reads (Read, Grep, Glob, a non-blocking TaskOutput), the handoff skill and its file write, the exact `git symbolic-ref --quiet --short HEAD` and one plain `brain digest|note|find`; every other call exits 2 with one CTX-HARD line that names the handoff file. In an app pane, Agent and Workflow launches are refused at the soft limit, and every background launch needs a `RESULT_FILE:` line.
- Changed: the status line shows tokens / window size and the app's Limit, no percentage.
- Changed: the handoff file has an `## In flight` section for background agents and workflows, with a resume step; an `In flight must list` argument fills that section instead of the opening prompt.

## 1.60.8
- Fixed: the context guard no longer blocks 1M-context sessions by mistake. It counts real tokens instead of Claude Code's remaining percentage, which uses a ~400k basis. It blocks only when `ORCH_CTX_HARD_TOKENS` is set and reached, and warns at `ORCH_CTX_LIMIT_TOKENS` (default 200k tokens). `brain digest|note|find` stay allowed while blocked, and the warning text no longer tells the session to run /clear.

## 1.60.7
- Fixed: session overwrite protection. A handoff file of a live session can no longer be overwritten by another session (handoff guard with ownership sidecar, per-checkout session registry, git target guard, night-run settings and live-session watcher fixes); only night-latest.md and night-run story sessions are exempt from the guard.
- Changed: the handoff's suggested opening prompt is labelled as written by the model, not the owner, and the handoff skill attributes every decision to its source.

## 1.60.6
- Added: implementer, implementer-risk and reviewer briefs require isolated tests (no live VM, system journal or /opt docs; fixtures or a temp folder).

## 1.60.5
- Fixed: the round-3 gate no longer refuses a finding as "outside party" when `webhook` appears only in a redact/mask/filter context (e.g. "redact webhook URLs"); any send mention still does.

## 1.60.3
- Fixed: the two-round review cap also holds across slice ids: a fixer copy is refused (exit 3) for a slice whose review range shares at least one commit with a capped slice's reviewed range, and the Amy round-3 copy is refused for a twin of a slice that already had its Amy round 3 (renaming a capped slice no longer buys a third round).

## 1.60.1
- Changed: the owner-question rule injected at session start is reworded shorter with every rule kept (2137 to 1763 bytes).

## 1.60.0
- Added: `/bajzi:project-setup` start-up levers: a per-repo `.claude/settings.local.json` with `disableClaudeAiConnectors: true` (opt in to connectors with the profile key `claude_ai_connectors: true`) and the superpowers plugin off when the methodology is not `superpowers`; measured 41.2k to 37.1k start-up tokens. Setup no longer sets `disableClaudeAiConnectors` at user level. The settings file is added to the repo's `.gitignore`; a WARN line appears when a user-level `disableClaudeAiConnectors: true` blocks the opt-in.

## 1.59.4
- Changed: bajzi skill descriptions shortened (purpose + trigger phrases only) to trim the start-up skill listing; no behaviour change.

## 1.59.3
- Added: owner-approved global allowlist: `settings_merge.permissions.allow` gains harmless tools, read-only commands, local git add/commit and test/build runners (rtk forms included, never a blanket `Bash(rtk:*)`), with `allow_note` giving the reasons and the excluded set; the owner applies it with `bajzi/bin/apply-allowlist.sh` or `.ps1` (backup first, appends only missing entries, `--dry-run`, invalid JSON exits 2 and writes nothing).
- Added: `ask-owner.js` emits `EDIT_RULE` after the owner-questions rule: edit files with Edit/Write, never `sed -i`, `cat >` or `cat >>` in Bash.
- Fixed: the rtk hook no longer rewrites state-changing git (`git commit`, `push`, `add`, `-C`/`-c` and the rest) to `rtk git ...`, which auto mode cannot classify and which stalled unattended panes on a permission prompt; setup adds them to the rtk `exclude_commands` and `check.js` reports missing ones. Plain read-only git (`status`, `log`, `diff`, `show`) still compresses; read-only forms behind an excluded prefix (`git -C ... status`, branch list, `git stash list`, `git worktree list`) go uncompressed.
- Fixed: setup now allows `EnterWorktree` by default (`settings_merge.permissions.allow`); auto mode prompted on it and an unattended pane waited on the prompt.

## 1.59.2
- Fixed: `amy-gate` resolves a git worktree to its main checkout for the bus project lookup and the 3-word home comparison, so a round-3 authorisation whose findings live in a worktree of a registered project is no longer refused; the findings folder check, per-worktree ledger and slice file still use the worktree.

## 1.59.0
- Added: `handoff-load.sh` flags a handover older than 3 days (`HANDOFF_STALE_DAYS`; age from its `Updated:` line, else file mtime): a `STALE HANDOFF` banner opens the model context (outside the size cap) and the terminal message says STALE. The owner-questions rule gains a line: never claim a step waits on the owner from a handoff alone.

## 1.58.0
- Added: `worker --usage ... --by-project` appends one row per transcript project folder with weighted GLM and Claude tokens, sorted by GLM; `--json` adds a `projects` array. Worktree folders are separate rows. Default output unchanged.
- Added: owner scripts `bajzi/bin/set-zai-project-key.sh` and `.ps1` store a per-project Z.ai key in `~/.claude/zai-keys/<name>.key` from hidden input (atomic write; bash dir 0700 / file 0600, PowerShell current-user-only ACL, verified). A bad or key-shaped name or a key outside printable ASCII 20-256 exits 2 with nothing written; the key and the argument are never printed. Re-run replaces the key in bash; the PowerShell script refuses to overwrite (exit 2 before the prompt), so on Windows changing a stored key = delete the file, then run it again; deleting the file resumes the shared key. The night-run `set-zai-key.sh` is unchanged.
- Added: per-project Z.ai keys. `cc-router` resolves `ZAI_API_KEY` from `~/.claude/zai-keys/<name>.key`: `BAJZI_ZAI_KEY_NAME=<name>` first, else the project name (basename of the main repo of the cwd; worktrees map to it), else the shared chain (process env, Windows `HKCU`, `cc-router.env`) unchanged. An invalid name or a missing, empty or non-printable key file falls through, never an error. The launch log gets `zai-key=<name>|shared` (plus `zai-name=missing` when an explicit name was unusable) and `worker --status` prints `found (key: <name>|shared)`; the key itself is never printed. External reviewers may not read `~/.claude/zai-keys/**`.
- Fixed: per-project Z.ai keys: the name `shared` is reserved (it labels the fallback chain; refused by the store scripts, treated as missing in the lookup); the bash key check no longer uses a repetition bound above 255 (BSD regex, macOS/Git Bash); the PowerShell store never overwrites an existing key file (a failed replace could lose the old key) and re-applies the lock-down to the key file after the move; the exit-78 message names the `zai-keys` folder.

## 1.57.0
- Fixed: the evidence pack's gate counts accept both reporter formats, TAP `# pass N` and the node default `ℹ pass N`.
- Added: `FC merge-ready <stem>` prints `merge-ready: yes` (exit 0) or `merge-ready: no` with one reason per failed condition (exit 2), from the evidence pack: CI green or none, latest review CLEAN, every acceptance row pass, diff inside the slices' files, no four-limits item marked yes, cross-review present when required, and every `Interfaces:` point's test passing on this tree and in a temporary worktree of the other branch (unavailable, behind or unfetchable other branch = unverified = not ready). A pack older than HEAD is `no (stale evidence)`; it also runs the read-only `gh pr checks` itself and refuses failing, pending or unknown CI. It is read-only: it never sets a label, merges or calls a gh write subcommand.
- Added: `FC evidence <stem> [--gate <gate-log>]` writes the PR-body evidence pack `runtime/evidence/<stem>.md`: tip SHA, CI status from read-only `gh pr checks` (`none`, `pending`, `failing`, `unknown` = not ready), gate counts and log time, the latest findings verdict, an acceptance table, and a diff check of the branch against the slices' `files:` (exit 3 on files outside; release-only commits exempt in this repo only; a failing diff exits 2). `CI: unknown` is not ready but exits 0; all-pass checks count only when the PR head equals HEAD; a gate log older than the HEAD commit or with no passing test marks every acceptance row `unknown`. In a joint repo a harm plan with money, migration, auth or delete (or an unrecognised or missing harm tag) also needs `runtime/findings/<stem>-cross.md`, else `cross-review: MISSING` (exit 2). `/bajzi:review` step 7 runs it after the full gate for plan sprints.
- Added: `FC task-draft <slice-id>` renders a slice file into a joint-task issue body (`runtime/task-drafts/<id>.md`, template `bajzi/templates/task-draft.md`); missing fields become `TODO (owner)`. It refuses (exit 2) on a slice without a `files:` line, on file overlap with another slice of the same plan (globs and directories included) or a secret in the body, and replaces a stale draft with a `REFUSED, do not send` stub. It sends nothing. `security-rules.js` gains `doc: true` rules for GitHub tokens (`ghp_`, `github_pat_`) and `sk-` API keys.
- Added: a one-page plan template (`bajzi/templates/plan.md`, marker `standard: plan-v1`) and `FC plan-check <stem>`: exit 2 names each missing field (goal, scope, acceptance, harm, tier, four-limits yes/no, slices, done, review, estimate); a field counts as missing only when its whole value is one `<...>` placeholder; a plan without the marker is legacy and passes. `/bajzi:critic` step 0 runs it first, and `FC slice`/`FC sprint` refuse a non-harm plan-v1 plan with a missing field in every repo size.

## 1.56.0
- Added: the Fable plan gate. A plan that can cause harm (a `tier: 1` slice, a `harm:` line with `live`, `deploy`, `data`, `money`, `secrets`, `delete`, `migration`, `auth` or `guards`, or a `standard: plan-v1` plan without a `harm:` line; judged per plan file) needs a Fable approve before build, in every repo size. `/bajzi:critic` adds a verdict step (`plan-critic` in verdict mode on Fable, `runtime/critic/<stem>.verdict-r<n>.md` with `plan-sha256` over the plan and its slices); `FC slice`/`FC sprint` (exit 5) and the critic-gate hook refuse a harm plan without a current approve and say why. Any edit to an approved plan or slice reopens the gate and goes back to a Fable round; only two consecutive `changes` on an unchanged plan go to the owner (`verdict: approve (owner <card id>)`). On the Fable limit a harm plan parks; opus never stands in. New `FC harm`, `FC plan-hash`, `FC verdict-next`. Non-harm plans behave as before.
- Changed: in S/XS or no-profile repos a superpowers execution skill started without a plan path is denied while the repo holds a harm plan without a current Fable approve; the refusal names that plan and the way out (name the plan file, get it approved, or set it aside by moving or archiving it, never deleting it). Known ceilings: a direct Agent dispatch of an implementer is not gated; the owner override line is trusted as written; the approval-card ordering is skill text only.

## 1.55.0
- Changed: L2 is now the "Optimized" level, shown as `L2 (Opt.)` in the status line (the `bajzi_level` field stays `L2`). Its Tier 2/3 code, fix and document writer (`glm_model`) moves from `glm-5.3-flash` to `glm-5.4[1m]`, and a new `glm_effort` key (default `medium`, env `GLM_EFFORT`, `worker --set-effort`) is passed to nested launches served by `glm_model` only; helper work on `glm_fast_model` stays `glm-5.3-flash` with no added effort. L3 sub-agents also run on `glm-5.4[1m]`. In the Z.ai peak window the writer still falls back to Sonnet. A `cc-router.json` that pins `glm_model` keeps its value.
- Changed: the GLM orchestrator (a top-level GLM session, the L3 main thread) runs on `glm-5.4[1m]` at effort `medium` by default (`glm_orchestrator_effort`, `worker --set-orchestrator-effort`).
- Added: a find-root guard. In Windows sessions a PreToolUse check denies a `find` that starts at a whole disk (`/`, `/c`, `/mnt/c`, `C:\`), including inside command substitutions and every heredoc body, because Git Bash's find never finishes there and leaks kernel handles. Windows `FIND` under PowerShell or `cmd /c` is allowed. Known limits (over-blocks): a heredoc that only writes text containing `find /` to a file (`cat > x.sh <<'EOF'`) is denied, and so are `cd / && find ./Users/x` and `(cd /); find .`.
- Changed: the Amy round-3 authorisation works for slices in a sibling repo that the workspace bus confirms as a registered project (subject `bajzi-authorize round3 <slice> <project-id>`), stays fail-closed elsewhere and cannot be replayed across repos; owner-only cards are limited to the four limits.
- Added: `/bajzi:handoff` checks whether the session wrote a Brain note since its previous handoff; if not and there are pending decisions, the session writes 1-3 Brain notes before finishing the handoff.

## 1.54.0
- Added: an Amy-authorised round 3. `findings-cli.js copy fixer <slice>-r2.md --amy <bus message id>` starts a third fix round when the `amy-gate` hook has verified the authorisation with the orchestrator app. Each id works once per slice and is logged to `runtime/findings/amy-round3.log`, and `validate` accepts the resulting `<slice>-r3.md`. Without an authorisation, round 2 is still the last skill round.
- Added: a task-file commit guard. The pre-commit gate refuses a commit that touches files outside the task's exclusive file list (`<git-dir>/bajzi-task-files.json`). It fails open when there is no task file or the file does not match the branch.
- Added: `worker --step0 [days]`, which measures how many tokens a session spends before its first edit, to decide whether a context pack is worth building.

## 1.53.0
- Added: `/bajzi:review` can route a Tier 2/3 review round to `kimi` or `glm` through the `worker --reviewer` switch (read-only `bajzi/lib/reviewer-deny.settings.json`); Tier 1, an `opus` switch, or a GLM reviewer on a GLM-written session keeps the Opus Agent reviewer, and any external failure falls back to Opus.
- Added: a `kimi` launcher (third provider next to GLM; `KIMI_API_KEY`, `KIMI_BASE_URL`/`kimi_base_url`, `KIMI_MODEL`/`kimi_model`, the same permission guard as `glm`) and `worker --reviewer opus|kimi|glm [--global]` / `--set-kimi-model <id>`; `worker --status` shows the reviewer, the Kimi model and whether the key is set.

## 1.52.0
- Changed: the GLM defaults return to `glm-5.3` (top-level session) and `glm-5.3-flash` (`glm_model`, `glm_fast_model`). Measured through Claude Code itself, `glm-5.4` took longer and wrote 2-4x the output tokens of `glm-5.3` on the same task, more than its larger plan quota makes up for; limiting thinking did not change that. A `cc-router.json` that pins `glm-5.4` keeps it until that key is deleted.

## 1.51.0
- Changed: the GLM defaults (`glm_orchestrator_model`, `glm_model`, `glm_fast_model`) move to `glm-5.4`, live-tested on the Z.ai Coding Plan: faster and cheaper than `glm-5.3` / `glm-5.3-flash`. A `cc-router.json` that pins an old id keeps it until that key is deleted.

## 1.50.0
- Fixed: `debt.md` lines outside a `## ` block (legacy bullets) are refused instead of silently dropped on the next rewrite: `findings-cli.js close` exits 4 without parking and `check` counts the file as a cap hit; rewrite such lines as blocks.

## 1.49.0
- Fixed: a session the `glm`/`worker`/`ccr` shim starts on GLM or DeepSeek no longer runs in `auto` permission mode (its classifier only exists on Anthropic's servers, so every tool call prompted and the session hung) and never runs bypassPermissions without the package deny list; `--channels` keeps channel plugins on.

## 1.48.0
- Fixed: headless GLM workers, the night GLM smoke and night-run sessions no longer load channel plugins (Telegram, Discord, iMessage, fakechat); a worker started in a project with the Telegram plugin on used to replace the live session's bot poller and leave the bot deaf.

## 1.47.0
- Changed: `/bajzi:setup` adds user-scope MCP servers with `claude mcp add-json --scope user <name> -` (JSON on stdin), so tokens never reach the command line or shell history; needs Claude Code 2.1.327+ (older: `claude update` first).
- Added: `/bajzi:setup --check` also runs `claude doctor` and `claude plugin validate --json` on `~/.claude` and every installed plugin, reporting problems as `DRIFT cli-doctor`, `component-invalid` or `component-validate-failed`; a missing CLI prints a skipped note, no drift. `BAJZI_SETUP_NO_CLI=1` skips this part.
- Added: after a CLEAN review, the closing report tells the owner to type `/steward` when the branch has an open GitHub pull request. `/ship` is not used (it reviews and fixes in one session).

## 1.46.0
- Fixed: the saver-mode GLM worker could edit files but run no command (tests, commits). The setup auto-mode rule approves `glm -p --permission-mode bypassPermissions` only with a deny-list `--settings` file, which the package never shipped. New `bajzi/lib/worker-deny.settings.json` (pushes, history rewrites, merges and releases, plugin/settings changes, sudo, process kills, secret reads incl. shell reads of env/ssh/aws/gh/credentials files); every GLM launch in the dispatch recipe, the saver rules and the mode skill now passes it. In a split session, push, stash, rebase, PR merge and release are owner steps.

## 1.45.0
- Fixed: night-run settings no longer pre-approve git commands in any path under the story worktree folder. The PHASE C post-render step generates exact allows per queued story id (quoted and bare path) from queue.txt on every run, with exact command tails (fetch origin, status --porcelain, add -A, diff origin/<base>...HEAD, commit, push, merge origin/<base>); an option slipped in before or after the verb, tab-separated ones included, no longer matches an allow. A queue id outside run.sh's id rule fails the render; the rules check reports WT WILDCARD ALLOW and MISSING STORY RULE.
- Fixed: the commit allow names the author exactly as the brief writes it ("$GIT_AUTHOR_NAME"/"$GIT_AUTHOR_EMAIL"), so an extra -c setting between them no longer matches; the run.sh story prompt uses the same form.

## 1.44.0
- Fixed: a Windows night run started its runner without the login PATH, so `claude` was not found and the whole queue failed in seconds. The holder now runs `launch.sh` in a login shell, `launch.sh` refuses to start when `CLAUDE_BIN` cannot be found, and the runner stops the queue when a story's `claude` exits 127 within 10 s
- Fixed: night story sessions merge their PR with one standalone `gh pr merge <n> --squash` call after a base check (`gh pr view <n> --json baseRefName,state` must print `<BASE_BRANCH> OPEN`; `MERGED` counts as merged; CLOSED or another base ends `blocked`). The night settings now deny `gh pr merge --auto` and any extra token between the worktree path and `merge` in the worktree base merge
- Changed: the owner-questions rule tells sessions to write the panel line the `ask_owner` reply names, with per-kind fallbacks for questions, steps and info

## 1.43.0
- Added: `/bajzi:night-run` from a native Windows pane runs the Linux engine inside WSL on the same PC, on the same project folder. `wsl-bridge.sh` (pick/check/run/launch) routes every skill step into WSL and fails closed with plain exit codes (no distro, older bajzi in WSL, gh/claude not logged in, repo not visible, launch refused or not known yet); `night-hold.ps1` keeps the PC awake and the distro alive until the runner ends
- Added: launcher answers after ` -- ` (length, mode Claude/Mix/GLM = L0/L2/L3, who starts, scope, if you need me, grill, note) are used as given and never re-asked
- Changed: when the runner cannot be launched the session says so and asks; it never runs the work in-session and calls it a night run

## 1.42.0
- Added: autopilot no longer waits for the owner. `autopilot-state.js on|off|status` keeps a marker (`<statusDir>/autopilot-<ORCH_BUS_PANE or session id>.json`, 24 h expiry; `BAJZI_NIGHT_RUN=1` also counts), and the new `autopilot-guard` PreToolUse check refuses `AskUserQuestion` and blocking `ask_owner` while it is on. Day-run is not affected
- Changed: under autopilot, findings that survive review round 2 get one follow-up slice `<slice-id>-f` instead of waiting for the owner; the closing report is written on every end of the run, then autopilot switches itself off

## 1.41.0
- Added: `/bajzi:handoff --quiet` writes the same handoff file (opening-prompt block included) but prints only one chat line, `Handoff saved: runtime/handoff/<slug>.md`, for an idle save with no `/clear` after it; plain `/bajzi:handoff` is unchanged

## 1.40.0
- Added: global rule (shared `CLAUDE.md`, Token budget): before executing a plan, a review, an audit, a sweep or research, every session gives one `Workflow: recommended | not worth it` advice line; a running workflow gets a hard token ceiling, stays under 10 agents, verifies Critical findings only and never replaces `/bajzi:review`. Details in `docs/workflow-budget.md`; `/bajzi:setup` adds the bullet to an existing `~/.claude/CLAUDE.md` once

## 1.39.0
- Added: plan critic for M/L repos: `/bajzi:critic <stem>` runs the read-only `plan-critic` agent (model from profile key `plan_critic_model`, default fable, opus fallback) and writes ranked failure scenarios plus your triage to `runtime/critic/<stem>.md`; `FC slice`/`FC sprint` exit 5 and a hook on the superpowers execution skills block plan-derived work until the triage exists (`skipped: <reason>` and unattended `auto` triage are accepted)
- Added: sprint ledger (`FC ledger`, `FC ledger escaped`, `FC ledger report`): raw per-slice and per-sprint metrics, token/cost by phase from transcripts, savings labelled an estimate against an optional `ledger_baselines` baseline
- Changed: the fixer names the invariant a finding breaks, runs at high effort on Tier 1 and reports a mandatory `CAVEAT:` line (goes to `needs-owner.md`, round 2 still runs; unattended runs never stop on it); slices carry a lifecycle line
- Added: `docs/dev-process.md`, the end-to-end development process

## 1.38.1
- Added: global rule (shared `CLAUDE.md`, Methodology): when brainstorming sizes the work as a project, the written design is grilled with `bajzi:grilling` automatically before it is called ready or sent for approval; quick tasks and small changes are not grilled. Details in `docs/design-grilling.md`; `/bajzi:setup` adds the bullet to an existing `~/.claude/CLAUDE.md` once
- Fixed: `findings-cli.js preflight` treats `changes: none` as no field instead of searching for the word "none"

## 1.38.0
- Added: `/bajzi:review` sets the reviewer's effort from the slice tier (`findings-cli.js effort`): Tier 2/3 reviews run at medium in both rounds; Tier 1 or an unknown tier keeps xhigh for round 1 and high for round 2
- Added: `findings-cli.js preflight <slice>`, run by `/bajzi:implement` before dispatch: lists tracked files outside the slice's `files:` that still reference the literals named in the new optional `changes:` slice field (report only, never blocks)

## 1.37.2
- Added: the status line copy in `~/.claude/bajzi/` refreshes itself from the running plugin at session startup, so a plugin update reaches the status line without `/bajzi:setup` (only where it is already installed; never downgrades; settings untouched)

## 1.37.1
- Fixed: the night-run runner no longer sends a branch-lock heartbeat after a story session has ended (the run heartbeat file is still touched); `branch-lock.sh` case 3.2 no longer fails depending on timing

## 1.37.0
- Added: the status line shows the reasoning effort after the model name, e.g. `Opus 5.5 (xhigh)`, when Claude Code reports one

## 1.36.0
- Added: optional `addon_marketplaces` list in `~/.claude/bajzi/config.json`; `setup --check` never reports a listed add-on marketplace or its plugins (`@<name>`) as extra, and an invalid list gives one `DRIFT bajzi-config addon_marketplaces invalid`
- Fixed: `setup --check` no longer reports false `global-rules` drift when a shared `## ` section exists under a reworded heading (headings now match by their stem); a missing docs pointer in such a section is reported as `missing-pointer` and setup inserts only that list item

## 1.35.0
- Added: a cross-session file lock: when two Claude sessions edit the same file of a git repo, the second is refused (`[bajzi:file-lock]`, naming the holder session, its directory, host and last edit) while the first is live; locks live under the repo's git common dir, end at the holder's turn end (Stop/StopFailure/SessionEnd), after 10 minutes without an edit, or when the holder's pid is dead; `glm`/`worker` headless children share their parent's locks (`BAJZI_LOCK_OWNER`)
- Added: the status line shows `◎ goal N evals Xm` after the task field while a Claude Code `/goal` is active (read incrementally from the session transcript; the field is omitted when no goal is active or the records cannot be read)

## 1.34.0
- Added: `worker --usage` ends with an ALARM line when the GLM share is under the target (default 60%, `--target N`; `--json` adds `target` and `below_target`; no usage = no alarm); the status line shows `GLM NN%!` at saver level 2 and above
- Added: the manifest's auto-mode allow list (`$defaults` plus a `[bajzi]` saver-mode worker rule); `/bajzi:setup` merges an optional machine-local overlay `~/.claude/bajzi/settings-local.json` (same shape as settings), and `setup --check` reports missing or stale entries per tag and notes when no overlay exists
- Added: `setup --check` reports missing global-rules sections; `shared/CLAUDE.md` gains `## Methodology (all projects)` pointing to the methodology guide
- Added: `docs/methodology-guide.md` (project size, methodology choice, GitHub or local decided by data sensitivity, lifecycle); `/bajzi:project-setup` question 5 names the GitHub-or-local criteria and recommends local when unsure
- Added: night-run watcher relaunch tests

## 1.33.0
- Added: `/bajzi:level` — an owner-only command (handled by a UserPromptSubmit hook) that shows or sets the saver level for this session, this repo or the machine (`/bajzi:level <0-3|claude|light|glm|tight> [session|repo|global]`, `unset [scope]`, no argument = status); refused in unattended and SDK sessions
- Added: a repo default saver level in `<project>/runtime/worker-mode` (the project is `CLAUDE_PROJECT_DIR`, else the working directory); it ranks below the session level and above the machine default `~/.claude/worker-mode`
- Changed: the saver guard protects the `worker-mode` files even while it is otherwise idle, and treats `rm`/`mv`/`cp`/`ln`/`truncate` (and the PowerShell equivalents) on them as a protected write; while idle it also refuses an Edit through a Windows device-style path or a link that points nowhere, and a shell write through either; its level-change refusal also names `/bajzi:level <n>`

## 1.32.2
- Added: the owner-questions rule tells the session to call `owner_answered` when the owner answers a panel question in chat, so the panel card closes

## 1.32.1
- Added: night-run notifications show a Linux desktop toast through `notify-send` when it is installed (off with `ORCH_NOTIFY_NO_TOAST=1`, as on Windows); the Windows toast is unchanged
- Changed: the gitleaks install hint for Linux and macOS names `pacman -S gitleaks` (Arch) next to brew and the release binary

## 1.32.0
- Fixed: MCP servers launched with `uvx` (code-review-graph, token-savior) no longer drop out of a session when uvx rebuilds its environment at launch: the manifest's `settings_merge.env` sets `MCP_TIMEOUT=60000` (Claude Code's default MCP connect timeout is 30 s), applied by `/bajzi:setup`; new pitfall `uvx-mcp-cold-start-timeout`
- Added: manifest plugin entries may carry `"pinned": "<version>"`; `/bajzi:setup` never updates a pinned plugin (it reports a MISMATCH when the installed version differs from the pin) and never auto-installs a missing one (the CLI has no version pin); ponytail is pinned at 4.10.0 (5.0+ ships a mod)
- Added: pitfall `plugin-update-can-add-a-mod`: a third-party plugin update can install a mod that rewrites or pre-approves tool calls past the bajzi guards; check it with `claude plugin validate` before updating
- Added: `pyright-lsp@claude-plugins-official` in the manifest's plugins
- Changed: DAY-RUN.log: one line per task, written when it is finished, with closed lists for task-class and model alias (never a full model id); DAY-RUN-RULES.md byte ceiling 4800 -> 5000
- Fixed: dispatch guard no longer classes an Agent dispatch as a review only because its description names the `code-review-graph` tool
- Changed: the Git for Windows manifest pitfall has the id `windows-git-for-windows`; the spec points to pitfalls by id

## 1.31.0
- Added: `ask-owner.js` SessionStart hook: in an orchestrator pane (env `ORCH_BUS_PANE` set) it injects the owner-questions rule: every owner question, decision and manual step goes through the `ask_owner` panel tool (loaded via ToolSearch when deferred), one chat line only, `default_taken` for reversible decisions, `blocking=true` only for risky ones and never headless, no secrets in any field; tool absent -> the usual channels. Silent outside orchestrator panes

## 1.30.0
- Changed: Sonnet writes every slice; `implementer-risk` (Tier 1) is Sonnet at effort high with a failing test per changed branch; Opus only reviews; debugging without a repro keeps its Opus rung
- Changed: the review unit is a sprint: one review over the sprint's whole range (round 1 xhigh, round 2 high), two rounds max, then the close
- Added: `findings-cli.js sprint <stem>` (generates `runtime/slices/<stem>.md`, each slice test in its own subshell, prints the range) and `gaps <findings-file>`; `test-gap` severity: test gaps are listed for the owner, never a fix round, never debt
- Changed: handoff file (untracked) rewritten after every slice commit, review verdict, ~40% context and before any stop or park, with a `## Pending decisions` section; the decision log is committed once per sprint
- Changed: the full gate runs once per sprint at the end of the review loop, in the background; the review skill prints a sprint closing report (six time lines, Tier 1 round-1 majors)
- Changed: pre-commit gate runs pyright/tsc only when a file each checks is staged (deletions and both sides of a rename count)
- Changed: day-run rules allow provider/consumer slice pairs in parallel once the plan fixes the interface

## 1.29.1
- Changed: night-run triage tick saves orphaned tracked WIP to `runtime/handoff/night-watch-orphan-<stamp>.patch` (proven with `git apply --check -R`, then restored; staged content the worktree no longer holds ESCALATEs untouched) instead of `git stash push`, which the night settings already denied; a stash is a ref change mid-run.

## 1.29.0
- Added: autopilot `decision-log.js` helper: prints the decision-log path, `runtime/handoff/autopilot-decisions.md` while `runtime/nightrun/.lock` exists and `BAJZI_NIGHT_RUN` is not exactly `1`, else `runtime/DECISIONS.md`; external night runners export `BAJZI_NIGHT_RUN=1` to their own sessions

## 1.28.0
- Changed: night-run SKILL.md: never use `/goal` for an overnight watch (it keeps the session busy so CronCreate checks never fire); the cron check prompt carries the follow-up work
- Added: kill guard (PreToolUse on Bash and PowerShell, every session and sub-agent): denies by-name process kills (`taskkill /IM`, `pkill`, `killall`, `Stop-Process -Name`, ...); kills by PID pass
- Fixed: status line git timeout raised to 3 s and a timed-out `git status` is no longer cached, so the next render retries git

## 1.27.0
- Added: `/bajzi:explain` (re-explain simply in the configured language; `--set-language <code>`; also in bajzi-cowork) and `/bajzi:tired [off]` (tired mode; SessionStart hook `tired.js`, `.tired` marker written by `session-signal.js`)

## 1.26.0
- Changed: fix: the fixer brief carries the slice's acceptance line (`FC slice` prints it)

## 1.25.0
- Changed: night-run: docs/BACKLOG.md is no longer read; stories come from add-on queues and approved plans

## 1.24.0
- project-setup: size L + hosting github now checks the CI rule: `--check` reports `DRIFT kit-ci .github/workflows` until a `*.yml`/`*.yaml` workflow exists; apply never writes `.github/` and prints a `TODO kit-ci` line telling the session to write a stack-fitting workflow.
- night-run: an approved plan file (Status APPROVED, an unchecked step) is the unit of work: PHASE B takes approved plans before open PRs and parked retries, `docs/BACKLOG.md` is a legacy fallback; the story note is `PLAN: <path> :: <criteria>` and the session generates slices from the plan (`docs/slice-format.md`, Plan -> slices) and ticks its checkboxes.
- Texts agree with the global-rules handoff path, English default and 40/50 context thresholds.
- project-setup: start assessment (one round, five questions) writes `size`, `hosting` (and `gate` for M/L) into the profile when missing; owner-approved size upgrade; README documents sizes, hosting and the pre-push guard limits.
- project-setup: profile keys `"size"` (XS|S|M|L) and `"hosting"` (local|github). Apply runs `git init` + `core.hooksPath .githooks` in a non-git folder, writes the per-size kit block into `.claude/CLAUDE.md`, the size's scaffold stubs and a `runtime/` ignore line, and installs `.githooks/pre-push` for hosting local. Additive: a bigger size only adds, owner files stay byte-identical. Refuses before any write on a foreign `.githooks/pre-push`, a foreign `core.hooksPath`, a nested repo or git that cannot run (not on PATH, dubious ownership); a damaged kit/instructions block (end marker lost) is never cut on a later rewrite; a CRLF `.claude/CLAUDE.md` is not kit drift. The `gate-hookspath` drift kind is now `hookspath`.
- gate: new pre-push hosting guard `bajzi/gate/pre-push.js`: refuses every push to a GitHub host (https, scp-like, ssh, ssh-config aliases via `ssh -G` run through git's own ssh command, insteadOf/pushInsteadOf rewrites) unless the committed (HEAD) `.claude/project-profile.json` says `"hosting": "github"`. Fails closed: a missing/invalid profile, an unresolvable host or an unknown transport refuses.

## 1.23.0
- skills: new interview skills `bajzi:grilling` (model-invocable; numbered question rounds, decisions written to a record file with Proof lines, `Grilled: grilling <YYYY-MM-DD> (Q1-Qn)` header), `/bajzi:grill-me` (user entry to it) and `/bajzi:respec-cards` (owner-approved spec cards; `Grilled: respec-cards <YYYY-MM-DD> (cards NN-MM)` header). grilling and grill-me are adapted from https://github.com/mattpocock/skills (MIT, (c) 2026 Matt Pocock); see `bajzi/skills/grilling/NOTICE.md`.

## 1.22.0
- hooks: new PostToolUse security-pattern reminders for Edit/Write/MultiEdit/NotebookEdit: 16 rules (shell/eval/unsafe-deserialization calls, HTML and SQL string building, AWS key ids, private-key blocks, hardcoded passwords, TLS verify off, chmod 777, `${{ github.event.* }}` in workflow `run:`) scan only the new text and add one reminder per rule per file per session. Remind-only (never blocks), no LLM call, fails open; `.md/.mdx/.txt/.rst` files skip the code rules but keep the secret rules.
- hooks: new PostToolUse read nudge: the first whole-file Read (no offset/limit) of a code file over 300 lines adds one reminder per file per session pointing at symbol lookup, `rtk read -l aggressive` or a sub-agent. Exempt: `runtime/briefs/` and non-code files. Remind-only, fails open.
- handoff: `handoff-load.sh` caps the injected handover at 8000 bytes (cut at the last full line, followed by a `[handover truncated ...: read <path> for the rest]` marker); `/bajzi:handoff` and the night BRIEF tell sessions never to write secrets into a handover.
- review: the reviewer agent carries an inline checklist (security: injection, secrets, unsafe deserialization, missing authz, SSRF, TLS, CSRF and more, with a source/sink/path requirement and a DO-NOT-flag list; silent failures; plus tests, comments and data-shape lenses). Its body limit is 140 lines (other agents stay at 60).
- review: `brief review` hands the reviewer the slice spec (`slice:` line, when `runtime/slices/<slice>.md` exists) and treats an unmet acceptance item as a major finding.
- review: optional `docs/review-policy.md` (`## Trusted inputs`, `## Accepted risks`, `## Checks`, `## Path instructions`, `## Always read`), read at the range base commit so the reviewed diff cannot change it. Accepted risks suppress only findings they name, never a blocker; a failed project check is a major finding; changing the policy inside the range is major (`policy-changed: yes`). Over the caps (10 checks, 5 always-read paths) the brief adds a `policy-warning:`.
- review: round 1 lists `debt.md` / `needs-owner.md` as `known:` so a recorded minor/nit at the same path is not re-raised (blockers and majors always are; RESOLVED entries do not count). Round 2 gets `fix diff:` (the fixer's changes only) and reads the full diff just where a round-1 location is outside it.
- ask: every owner question in autopilot (DECISIONS and report), night-run (restriction table, morning report) and day-run's three questions is `<n>. <question> -> recommended: <answer> (<why>)` in ONE round; `yes` accepts all, `yes except <n>: <answer>` overrides rows.
- night-run: new `ci-tail.sh`: on a red `pull_request` run the story reads a redacted last-80-line failure tail (ANSI stripped, token-shaped strings redacted) instead of the raw log, dispatches one fixer, and a second red run parks the story with a `CI failure tail:` section in the PR body. The night settings allow exactly that script path; the `gh run view --log` ban stays.
- night-run: story PRs carry `Door: one-way|two-way` and `Blast radius: <one line>` body lines; the morning report lists one-way PRs first and treats a missing line as `Door: unknown` (like one-way).
- night-run: the watcher writes its morning summary per night, `<NIGHT_DIR>/lessons/<RUN_DATE>/night-watch-summary.md`, instead of overwriting one file.
- radar: the context carries paths of up to 5 recent night-watch summaries (`night lessons`); the session reads them as untrusted data, reports a lesson recurring in 2+ nights and applies a retro lens (a repeatedly broken rule becomes a deterministic check, an unused rule is deleted).

## 1.21.0
- night-run: new optional `config.env` key `BRANCH_LOCK_CMD`: the absolute path of an external lock adapter that `run.sh` calls around every story (`acquire <worktree> <lock-id> <branch>`, `heartbeat <lock-id>` every >= 30 s, `release <lock-id>` on every exit path; lock-id = 8 lowercase hex chars; argv only, `timeout 30`). In lock mode `run.sh` creates the story worktree itself (after `git fetch --prune`). It releases: its own leftover lock from a killed run, before preparing the tree (a failed leftover release keeps the id and defers the story); the id of an acquire that timed out, errored or was interrupted by a signal; and, once more before it exits, an id whose release after its story failed. An existing story tree with a detached HEAD is continued in. New state tokens `DEFERRED-locked` (`holder=<text>`) and `BLOCKED-lock`. Empty (default) changes nothing; a relative, missing or non-executable path stops `run.sh` with exit 2.
- night-run: new optional `config.env` key `BRANCH_NAMESPACE` (default `feat`) sets the first segment of every story branch, `<BRANCH_NAMESPACE>/<BRANCH_PREFIX>-<id>-<slug>`, in the story prompt, the brief, the push allow rules and the supervisor's night-PR match. The default changes nothing; an invalid value stops `run.sh` and `supervise.sh` with exit 2.

## 1.20.0
- night-run: the watcher now notifies by default. With `WATCH_NOTIFY_CMD` unset, the new `notify.sh` pushes status changes and each new terminal state row (`<id> <token>`, never paths or reasons) to ntfy.sh (`ORCH_NTFY_TOPIC`, else the first non-empty line of `~/.claude/bajzi/ntfy-topic`) and, on Windows, shows a balloon toast (off with `ORCH_NOTIFY_NO_TOAST=1`). A failure is one WARNING line. Test/override server: `ORCH_NTFY_SERVER` (default `https://ntfy.sh`).

## 1.19.0
- Per-subagent effort (Claude Code 2.1.292+): `effort:` in the agent frontmatter (reviewer high, implementer medium, implementer-risk high, fixer medium). The day-run routing table names an effort per task class (final whole-branch review xhigh) and passes it as the Agent tool's `effort` parameter on Claude dispatches.
- Pacing sentence added to the locate/map, tests, long-file-read, implement and fix briefs (never review or debugging briefs).
- `/bajzi:setup` PHASE D installs a plugin with a missing marketplace in one command (`claude plugin install <id> --marketplace <source>`); `marketplace add` remains the fallback below Claude Code 2.1.292.
- Hooks: the `pre-tool.js` guard hook (hosts the secret, writer, saver and context guards; Claude Code 2.1.295+) fails closed (`onFailure: block`, timeout 10); the dispatch guard stays fail-open.

## 1.18.0
- License changed from MIT to PolyForm Noncommercial 1.0.0 (noncommercial use only).
- Public cleanup: documentation rewritten for a public reader.
- Night-run gains `ADDON_SKILLS`: optional add-on skills that supply queue sources, brief rules and permissions.
- Project-specific integrations moved out of the package.

## 1.17.0
- New skill `/bajzi:which <intent>`: names the installed skill or slash command that fits what you want to do, with the exact command and where it is installed. Read-only; reads `~/.claude/skill-catalog.json` when present.
- Day-run rules no longer mention a memory-plugin observation cap.

## 1.16.1
- Night run: after your go, the planning session launches the run itself (`launch.sh`) and reports the process group; the launch block no longer has to be pasted into a terminal. On a harness refusal it falls back to handing you the command.
- `launch.sh` strips the launching session's provider and session-identity environment before starting the runner.
- `/bajzi:setup` also installs the `humanizer` plugin (prose rewriting).

## 1.16.0
- Saver hard routing: at saver level L2/L3 the split (Claude orchestrates, GLM writes the code) is enforced by a PreToolUse saver guard instead of injected text. Edit/Write outside `runtime/`, writer agents and obvious shell writes are denied on a Claude session; Claude cannot change its own level.
- New `split` launcher (Linux): Claude main session in an OS sandbox with the level pinned to L2.
- `/bajzi:implement`, `/bajzi:fix` and `/bajzi:debt` run their brief through `glm -p` after a `saver-guard:` deny.
- Night run at L2/L3 runs on `glm` with a GLM delegation table; sprints end parked with a review-queue item.

## 1.15.2
- Night-run tests no longer leave a supervisor process behind.

## 1.15.1
- Health-gated night-run supervisor: the periodic Opus supervisor tick runs only when a zero-token shell pre-check trips (runner dead, no progress, untouched PR, escalation, deadline near). A forced tick still runs every `SUPERVISE_FORCE_EVERY_MIN` minutes; `0` turns the gate off.
- `supervise.sh --check` prints the verdict the running loop would reach.

## 1.15.0
- Night-run hardening: per-project settings template, GLM preflight at saver L1-L3, fresh `launch.sh` and base branch on every plan, a periodic supervisor session that can relaunch a dead runner.
- `/bajzi:setup` writes explicit env-file deny names to `~/.claude/settings.json` instead of `Read(.env.*)`; `--check` reports the old rule as `DRIFT leftover-deny`.
- GLM model split: top-level GLM sessions use `glm_orchestrator_model`, sub-agents and nested `glm -p` use the flash model; new `worker --set-orchestrator-model`.
- Status line shows the 5-hour and 7-day Claude plan usage.

## 1.14.1
- Per-session saver level: `worker --level` inside a session changes only that session.
- `worker --level --global` sets the machine default.

## 1.14.0
- Session status records (`<id>.event.json`, `<id>.artifacts.jsonl`, `<id>.line.json`) written for an optional external orchestrator.
- New mods `cache-timer` and `nightrun-pane` (0.1.0).

## 1.13.1
- Dispatch guard applies its second rule only to editing agents.
- One dispatch log line per dispatch.

## 1.13.0
- Night-run triage watcher may fix a blocking environment failure.
- The watcher's bash tick runs sandboxed.

## 1.12.0
- Writer guard: only a session started in the bajzi repo's main checkout changes the plugin files.
- Other sessions are denied Edit/Write and send a request instead.

## 1.11.0
- New skill `/bajzi:radar`: biweekly read-only review of the Claude setup.
- Its items are adopted or declined by you.

## 1.10.1
- The PreToolUse and PostToolUse checks (context guard, secret guard, injection scanner) run in one combined Node process per event (`pre-tool.js`, `post-tool.js`).
- Day-run rules trimmed.

## 1.10.0
- Sonnet takes the second fix round.
- Reproducible-bug debugging and non-risk work route to sonnet.

## 1.9.0
- Agents: `implementer`, `implementer-risk`, `reviewer`, `fixer`.
- Skills `implement`, `review`, `fix` and `debt`, and the findings format.
- The dispatch guard and the pre-commit gate.
