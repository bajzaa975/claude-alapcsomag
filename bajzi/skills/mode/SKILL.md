---
name: mode
description: Switch between day-run and normal working mode, or report the active one. Use on "mode", "day-run", "normal mode", "which mode am I in", or a request to turn day-run on or off.
---

# MODE - day-run vs normal

Day-run is an autonomous, model-routed working mode: the orchestrator model (ORCH) plans and
dispatches, sub-agents run at the cheapest model tier a task allows, and results come back as
short reports. Normal mode is plain, unrouted work. This skill switches between the two and
reports which one is active.

## Argument grammar

`day-run | normal | status`, optional `--project`. No argument means `status`. Any other
argument: print `day-run | normal | status [--project]` and stop - do nothing else.

## Where the mode lives

- `--project` given -> `<repo>` is the output of `/usr/bin/git rev-parse --show-toplevel`; if that
  fails (not inside a repo), refuse `--project` with a one-line message and stop. Otherwise
  write/read `<repo>/runtime/bajzi-mode`.
- `--project` not given -> write/read `$HOME/.claude/bajzi-mode`.
- Resolution order when reading the EFFECTIVE mode (for `status`, and mirrored by the hook): the
  project file wins. Check `runtime/bajzi-mode` first; only if it is absent or empty, fall back
  to `$HOME/.claude/bajzi-mode`.
- The hook reads the project override from the SESSION'S cwd (`<cwd>/runtime/bajzi-mode`), so an
  override written with `--project` only applies once the session starts at that repo's root.

## Reading a mode file

Read exactly like this. This read must stay byte-identical to the read in
`bajzi/hooks/lib-saver-level.sh` (sourced by the hooks) - if the two drift apart, the skill and the hook will disagree
about which mode is currently active:

`head -1 "<file>" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]'`

Anything other than exactly `day-run` (a missing file, an empty file, or a garbage word) counts
as normal / not set.

## Writing a mode file

Atomic write, exactly as follows. The temp file lives in the SAME directory as the target, so
`mv` is a rename, never a partial write visible to a reader:

```
mkdir -p <dir>
t="<dir>/.bajzi-mode.$$"
printf '%s\n' <mode> > "$t" && mv -f "$t" "<dir>/bajzi-mode"
```

## Behavior per argument

- `day-run`: write `day-run` to the resolved target file (see "Where the mode lives" above).
  Then apply it to THIS session: read
  `${CLAUDE_PLUGIN_ROOT}/skills/mode/DAY-RUN-RULES.md` (it is capped at 80 lines - never read a
  bigger file in its place) and restate its rules as the active rules for the rest of this
  session. If a saver level is in force (see "Saver levels" below), also apply its text on
  top. Resolve the level exactly as the SessionStart hook does (`bajzi/hooks/lib-saver-level.sh`,
  `day-run-mode.sh` level block): level = `$CC_WORKER_MODE` if set, else THIS session's level
  file `<status dir>/$CLAUDE_CODE_SESSION_ID.level` if the id matches `^[A-Za-z0-9_-]{1,128}$` and
  the file's first line reads non-empty (`<status dir>` = `$BAJZI_STATUS_DIR`, else
  `${BAJZI_HOME:-$HOME}/.claude/bajzi/sessions`), unless lapsed below, else the live pane level, else `$BAJZI_SESSION_LEVEL` (inherited from a parent session; never opens the gate), else the content of `<project>/runtime/worker-mode` (the repo default; `<project>` = `$CLAUDE_PROJECT_DIR`, else the cwd; skipped when absent or empty; never opens the gate), else the content of `$HOME/.claude/worker-mode` (the machine
  default), else `claude`. Read word files like a mode file above, after dropping a leading UTF-8 BOM.
  Only when `$CLAUDE_CODE_SESSION_ATTENDED` is exactly `1`, read `$ORCH_CTX_LIMITS_FILE` live:
  absolute path, regular file, at most 4096 bytes. Remove ASCII whitespace, require outer `{` and `}`,
  then take the first match of `[{,]"level":(null|"([A-Za-z0-9]*)")[,}]`, not a JSON parse. Accept
  exactly `claude`, `quality`, `light` (= `quality`), `glm`, `tight`; literal `null` means `default`
  and skips only `$BAJZI_SESSION_LEVEL`. Anything else is absent; fail silently. This never opens the gate.
  Ignore a session override only if line two records `pane=<word>` or `pane=default` and the present
  pane state differs (compare `light` as `quality`). No record or absent pane: keep the override.
  Leave removal of lapsed overrides to the prompt and status hooks.
  If `ANTHROPIC_BASE_URL` is set and its host is not
  `*.anthropic.com`, the level is `tight` whatever the file says. Then read ONE file from
  `${CLAUDE_PLUGIN_ROOT}/skills/mode/`: `quality` (alias `light`) -> `SAVER-L1.md`, `glm` -> `SAVER-RULES.md` (the
  L2 text), `tight` -> `SAVER-L3.md` with `SAVER-L3-CLAUDE.md` (its table overrides the day-run review rows; a GLM session gets `GLM-SESSION.md`, a GPT session gets `GPT-SESSION.md`);
  `claude` or a missing file -> no saver text. Fail closed like the hook: at `tight`, if
  `SAVER-L3.md` is missing, say so and apply NO day-run review rows as if they were met.
- `normal`: write `normal` to the resolved target file. State plainly that the day-run rules no
  longer apply in this session.
- `status`: print exactly four short lines, no file dumps:
  1. effective mode (`day-run` or `normal`; a missing or unreadable file reports as "not set -
     the plugin behaves as normal; run /bajzi:mode day-run to enable"),
  2. which file it came from (`runtime/bajzi-mode`, `~/.claude/bajzi-mode`, or "none"),
  3. whether a project override is in force (a `runtime/bajzi-mode` present and different from
     the user-level file - yes/no),
  4. the saver level, resolved exactly as the `day-run` switch above resolves it
     (`$CC_WORKER_MODE` if set, else this session's non-lapsed level file, else the pane as above, else `$BAJZI_SESSION_LEVEL`, else
     `<project>/runtime/worker-mode` (repo default), else `$HOME/.claude/worker-mode`, read the same way as above;
     a non-Anthropic `ANTHROPIC_BASE_URL` forces tight): `quality` (alias `light`), `glm` and `tight` print
     `saver: L1 (quality)` / `saver: L2 (glm)` / `saver: L3 (tight)`. For `claude`, a missing level or
     an unknown word, print `saver: L0 (Claude only)` with the gate open (GPT and GLM launches are
     refused), `saver: L0 (NO GUARD)` with it closed; append ` - this session` when the session file set it,
     ` - repo default` when `<project>/runtime/worker-mode` did, ` - machine default` when `~/.claude/worker-mode` did. Never write either file from this skill.

## Saver levels (GLM rungs under day-run)

Saver mode adds cheaper GLM rungs UNDER the day-run routing table: the task classes a level
lists are dispatched to a headless GLM worker via `glm -p --permission-mode bypassPermissions --settings "<absolute lib/worker-deny.settings.json>" "<task>"` instead of the Agent
tool, so they cost no Anthropic quota. Task classes, ordered by risk (how far a mistake
travels before something catches it): 1 search/locate, 2 tests/lint/build, 3 long-file
summaries, 4 first-round fixes, 5 implementing.

| Level | GLM flash rung (`glm_fast_model`) | GLM rung (`glm_model`) | Stays on Claude |
|---|---|---|---|
| **L0 Claude** | - | - | Claude only, including builds, fixes, reviews and nights. With the gate open the guard refuses GPT/GLM launches. |
| **L1 Quality** | - | - | Fable main, effort medium (never writes code or runs checks); Haiku low for reads and checks, Fable plan critic; bajzi:reviewer Agent with model opus, effort medium (Tier 2/3) or high (Tier 1/unknown), both rounds; no fallback. GPT writes: sol low -> sol high -> real programming (astra low) for mechanical changes and fixes, sol medium for long documents, astra low for real programming, high for risk or Tier 1. |
| **L2 Optimized** (shown `L2 (Opt.)`) | locate, checks, long files, mechanical changes and fixes | Tier 1 / risk-bearing write fallback, debugging + documents > 100 lines; Tier 1 or risk-bearing fixes by writer family: GPT-written: the writer's GPT model high; GLM-written: G54 high | the main agent (Opus, effort medium; never writes code, never checks); reviews by writer family; with a provider off use the project Claude reviewer, no Claude writer |
| **L3 Tight** | locate, tests/lint/build, long-file summaries, implement/fix of a mechanical slice (real programming -> GPT astra low) | a Tier 1 / risk-bearing slice, debugging, documents > 100 lines | no Claude rung: the default main is the GPT session (GPT astra, effort medium; `GPT-SESSION.md`); a manual Claude main (`worker --claude`: Sonnet, effort high; never writes code, never checks) runs the L3 Claude-main table unchanged (`SAVER-L3.md`); reviews by writer family; no Claude fallback column, no card |

On the L3 Claude-main table and the L2 table (`SAVER-L3-CLAUDE.md`, `SAVER-RULES.md`) Tier 2/3 code is split by difficulty: a mechanical change (docs, rename, config, a located one-file fix, small wiring, test-only edits), implement or fix, -> the flash rung; real programming (new behaviour, multi-file logic, a non-trivial fix) -> GPT astra low first; when it is unclear, real programming.
Mechanical Tier 2/3, implement or fix: L0 Sonnet low -> Sonnet medium after failure, then the day-run ladder. L2 and L3 (Claude or GPT main): Flash high -> after 2 failed test rounds GPT sol high -> real programming (GPT astra low). Flash off, peak or limit: GPT sol low -> GPT sol high -> real programming. Keep fixes in the writer family, subject to provider overrides.

Claude keeps the main agent at L1 (Fable) and L2 (Opus), and at L3 only a manual Claude main (`worker --claude`, Sonnet): the default L3 main is the GPT session. No Claude model writes code at L1-L3 by default: the saver guard
refuses Claude writers and general-purpose; the plan critic on Fable and web-fetch on Haiku pass (at L1/L2 also Explore/Plan on Haiku,
at L1 bajzi:reviewer on Opus, at L2 bajzi:reviewer and bajzi:plan-critic), and refuses the main thread’s own code writes from L1 up too (the main session never runs
search/map, tests/lint/build or a long-file read itself at L1-L3 either: Haiku at L1, GLM Flash at L2/L3).
Owner-only `/bajzi:use [glm|gpt|both]` and `/bajzi:top [on|off]` (shell: `worker --use` and `worker --top`) are machine-wide. See SAVER-USE.md for L1/L2 overrides.
When either provider is off, L2 uses bajzi:reviewer without a card: Opus high on top projects, Sonnet xhigh otherwise. Never a Claude writer. Both off: park with one info card per episode. A Fable limit follows FABLE DEPLETION.
Outside review: any other GLM failure is one fresh GLM retry, then park. L0 (`worker --level 0`) is the all-Claude override.

GLM models (`~/.claude/cc-router.json`): a top-level GLM session (started with `glm`, or `worker -p`) runs on
`glm_orchestrator_model` (default `glm-5.4[1m]`, effort `high` at L3, `medium` at L2; env `GLM_ORCHESTRATOR_EFFORT` or `glm_orchestrator_effort` overrides it); its sub-agents and every `glm -p` dispatch, GLM rung and
flash rung alike, run on `glm_model` (default `glm-5.4[1m]`, default effort `medium`, `glm_effort`) / `glm_fast_model` (default `glm-5.3-flash`).
At L3 on a Claude main, the rung's effort sits in the L3 Claude-main table's command forms (`SAVER-L3-CLAUDE.md`: FLASH `--effort high`, G54 `--effort high`); a GLM session's dispatch lines carry their own `--effort` per task class (`GLM-SESSION.md`).
At L2 every GLM writer dispatch line carries `--effort high`, on the flash rung or on `glm_model` (`SAVER-RULES.md`, the L2 table).

Fixed rules, all levels: a risk-bearing slice is implemented on GLM only from `glm_model` up, never
on the flash rung. At L2/L3, checker != writer: GPT -> G54 xhigh; GLM flash -> GPT sol medium; G54 or explicit GLM Tier 1 -> GPT astra high.
Use dispatch.md `## External reviewer` for mixed ranges and last-fallback self-checks; fixes stay in the writer family. The GLM
peak-window ban applies Mon-Fri 06:00-10:00 UTC; exit 75 (peak), 76 (quota), 77 (owner) means down. Never retry. At L3 use the main session's fallback or park.

- `worker --level N` sets the level (0=claude, 1=quality, alias light, 2=glm, 3=tight). Typed by the owner
  as `! worker --level N` in the prompt it sets THIS session's level only - other running sessions keep
  theirs (the saver guard denies Claude's own Bash/PowerShell call at L0-L3 with the gate open); `worker --level N --global`, or the same command from a plain shell, sets the machine
  default (`~/.claude/worker-mode`), which every session without its own level follows.
  `worker --status` prints the level and where it came from (env / session / repo default /
  machine default / none), the GLM models and the state files; `worker --usage <since> --until <t>`
  reports the Anthropic/GLM weighted-token split since a time (a measurement only: no level sets a
  target share). Those commands come from the
  owner's `worker` wrapper (`bin/cc-router.js`), not from this plugin - this skill only
  READS the level files and never writes them. Day-run on/off stays machine-wide.
- Only the owner changes the level, by typing `! worker --level <n>` in the prompt (the saver guard
  denies Claude's own `worker --level/--set` calls at L0-L3 with the gate open). The level does not switch the provider of
  a running session: a GLM session starts with `glm` (or `worker -p` at L2/L3), and a GPT session with `gpt` (or interactive `worker` at L3).
- An L2 split session (Claude orchestrates, GLM writes the code) starts with `split`. On Linux
  (bubblewrap + socat installed) it is OS-enforced: Bash runs in Claude Code's sandbox with the
  project read-only; only the excluded commands (`glm`, `git add`, `git commit`, the findings CLI)
  write there. The Edit/Write tools reach only `runtime/` and `~/.claude/projects/*/memory/` (scratch files: write them with the shell; a refused pure tmp Write is logged `cause=scratch`, not a code-write deny).
  Elsewhere the saver-guard tier applies. A `split` session's level is fixed at L2; to work on
  Claude only, start plain `claude` at L0. Known limits of the sandboxed tier: with the project
  read-only, `git switch`/`checkout <branch>`, branch creation, `merge`, `pull`, `fetch`,
  `worktree add`, every `gh` call and builds/tests that write into the project fail
  when Claude runs them itself. Hand each to GLM: `glm -p --permission-mode bypassPermissions --settings "<absolute lib/worker-deny.settings.json>" "<git/gh task>"` (GLM tokens); every verb that deny file refuses (`push`, `stash`, `rebase`, `reset --hard`, `clean -f`/`-x`, `branch -d`/`-D`, `filter-branch`, `update-ref`, `worktree remove`/`prune`, a PR merge, a release) stays an owner step.
- The hook injects saver text when day-run is on OR `$CC_WORKER_MODE` names a level
  (a runner-forced level) OR the provider is non-Anthropic; in plain normal mode with none of
  those it emits `{}` and saver mode has no effect at all. A non-Anthropic provider forces L3
  whatever the file says.
- The level's rules text (`SAVER-L1.md`, `SAVER-RULES.md` as the L2 text, `SAVER-L3.md`) is
  injected only if the text exists, and L2 only when the launcher (`$BAJZI_SAVER_LAUNCHER`,
  default `glm`) is on PATH, so a machine without the wrapper never gets told to call a command
  it does not have; the L3 text needs no launcher.

## Pointers

Day-run dispatches sub-agents using the four templates in
`skills/mode/templates/dispatch-{explore,implement,review,fix}.md`, and appends one line per
task, when it is FINISHED (never on dispatch), to `runtime/DAY-RUN.log` in the format
`<ISO time> <task-class> model=<alias> rounds=<n> result=<pass|fail|park|direct>`
(task-class: locate|tests|read|implement|implement-risk|fix|review|rereview|debug|design|build;
alias: haiku|sonnet|opus|fable|glm|glm-flash|gpt, never a full id). Before the first
append in a session, run `mkdir -p runtime`.

## Standing constraints (this skill, always)

- Git: only `/usr/bin/git`, one git command per Bash call, ever.
- This skill never runs `git merge` or `git push`, and never merges anything into anything.
- `kill` is banned - never run it, from this skill or from anything it dispatches.
- This skill never runs `claude` as a subprocess - no sub-invocations of the CLI, ever.
- Never read a file over 300 lines as part of this skill's own work (the mode files are one
  line each; the rules files it reads on a day-run switch are capped at 80 and 40 lines
  respectively).
- English only, ASCII only, in everything this skill writes or prints.
