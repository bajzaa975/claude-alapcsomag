# night-run tests

Plain bash. No framework, no fixtures to install, nothing to clean up by hand.
Every check prints one `PASS …` / `FAIL …` line and each script exits 0 only if
every check passed.

```bash
cd bajzi/skills/night-run
bash tests/lock-race.sh        # ~90 s   (40 race trials; `bash tests/lock-race.sh 8` for a quick pass)
bash tests/quota.sh            # ~95 s
bash tests/quality.sh          # Quality story guard and Fable limits (fake CLI)
bash tests/watch.sh            # ~35 s   (night-watch.sh only: no run.sh, no claude)
bash tests/deny-run-tree.sh     # ~1 s    (SKILL.md PHASE C rules check on the rendered settings template: no claude, no git)
bash tests/launch-scheduled.sh  # ~12 s    (blocking launch, isolated signals, exit status, watcher replay and lock races)
bash tests/settings-restore.sh  # <1 s    (both installers and shared restore on scratch settings)
bash tests/render.sh            # ~3 s    (render.sh/render/*.py on scratch repos: fail-closed refusals leave published files byte-identical, add-on + judgment allow union, baseline deny floor, run.flock refusal)
bash tests/local-only.sh        # <1 s    (LOCAL_ONLY=1: merge-not-rebase catch-up, ff-only publish to the local base, dry-run state guard)
bash tests/branch-namespace.sh  # ~5 s    (BRANCH_NAMESPACE: run.sh --dry-run prompt, BRIEF/settings render, exit 2 on a bad value in run.sh and supervise.sh)
bash tests/claude-bin.sh        # ~15 s, Linux only (rc=127 within 10 s stops the queue)
bash tests/branch-lock.sh       # ~2 min, Linux only for the non-dry cases (BRANCH_LOCK_CMD: config refusals, acquire/held/error/hang, worktree cases, leftover release, heartbeat, release on every exit path)
bash tests/triage.sh           # ~45 s on Git Bash (night-watch.sh tier-1 tick vs a fake claude: argv, cwd, init-record check)
bash tests/ci-tail.sh          # ~1 s    (ci-tail.sh vs a fake gh: 80-line cap, ANSI strip, token redaction, exit codes, failing pipeline stage)
bash tests/supervise.sh        # ~4 min on Git Bash (supervise.sh 30-minute supervisor + its gate vs a fake claude, gh and flock; run.sh SUPERVISE* validation + spawn)
node --test tests/glm-preflight.test.js   # ~2 s (PHASE A steps 7-8 + their templates; no glm, worker or claude)
node --test tests/stale-inputs.test.js     # ~1 s (launch.sh.tmpl render + `bash -n`, PHASE A fresh BASE + REQUIRED_CHECK, PHASE C re-render, PHASE D SHA gate, story-worktree exact per-id allows + run.sh's prompt commit form; no git, gh or claude)
node --test tests/planning-rules.test.js   # <1 s (PHASE B ask-once restriction table, PHASE C/D deferral refusal, multi-day deadline + WATCH_MAX_RESTARTS formula, BRIEF §5 auth sentence; reads files only)
node --test tests/plan-queue.test.js        # ~2 s (approved-plan queue: PHASE B text, BRIEF 3.3, run.sh prompt_for + PLAN: criteria dry run; no git, gh or claude)
```

`glm-preflight.test.js`, `stale-inputs.test.js`, `planning-rules.test.js` and `plan-queue.test.js` are node:test, stdlib only, and also run in the main node gate through the
`bajzi/skills/*/tests/*.test.js` glob. `stale-inputs.test.js` pins the "never render from stale inputs" rules by phrase
(the fetch step precedes the NIGHT_RULES render, `launch.sh.tmpl` holds the flock refusal, the backup abort and
`setsid nohup ... </dev/null` with no hard-coded plugin-cache path, the rendered template passes `bash -n`, the
gate prints the rendered `origin/<BASE_BRANCH>` SHA, `REQUIRED_CHECK` is documented as the workflow run name,
SUPERVISE-PROMPT relaunches with the same runner-only `{{LAUNCH_LINE}}` as WATCHER-BRIEF, never `launch.sh`). It also pins the story-worktree allows as exact per queued id (the real `nr_rules.py` + post-render step on a 2-id queue, idempotent, an emulated Bash matcher accepting the brief's forms and rejecting injected options, a bad id failing the render) and run.sh's prompt naming the brief's commit form.

`triage.sh` and `supervise.sh` need no `flock`, `setsid` or `pgrep`, so they run under Git Bash on
Windows as well as on Linux.

Every test listed above is safe to run on a machine that has a real night running:

* they never execute the real `claude` — every session is a **fake claude**
  script created by `lib.sh`, driven by a plan file (`triage.sh` and `supervise.sh`
  bring their own fake claude, see below; `deny-run-tree.sh` and the node tests start no
  session at all: they run SKILL.md snippets on strings, stubs and scratch repos);
* everything the bash scripts create lives under `$NR_SCRATCH` — ONE convention for all
  of them, default `${TMPDIR:-/tmp}/night-run-tests`, override it with
  `NR_SCRATCH=/some/dir`. `watch.sh` does not source `lib.sh` (it needs no fake
  claude and no git base) but uses the same variable and the same default;
  `glm-preflight.test.js` uses its own `os.tmpdir()` `nr-glm-*` directory;
* the only processes they ever signal are ones they started themselves, found
  through the session ids the runner recorded under `<night_dir>/story/`;
* each script ends by proving no process is left behind whose command line
  mentions the scratch path.

Point them at another copy of the runner with `NR_SKILL_DIR=/path/to/skill`.

## What each file is

| file | what it is |
|---|---|
| `lib.sh` | fixtures, sourced by both tests: a git-initialised `BASE` with `.claude/settings.local.json`, a `NIGHT_DIR` with `queue.txt` + `BRIEF.md`, a `config.env` the runner accepts, the fake claude, and the stray-process sweep. `nr_config` writes `SUPERVISE="0"`, so the runner suites never spawn the supervisor |
| `lock-race.sh` | the run lock and per-story session liveness |
| `quality.sh` | fake story CLI: L0 stays unpinned; the L1 saver guard denies writer agents and code edits without day-run mode, including after Fable switches to Opus; quota gates and GPT parks appear in the report. |
| `quota.sh` | what happens when the model says "You've hit your session limit" |
| `watch.sh` | `night-watch.sh` alone: its statuses, its marker dating, its restart budget, its single-instance guard, its mode gate and the TICK FIXED relaunch cases (20c passes; 20d is an XFAIL: tier 0 ignores FIXED lines, the one-fix-per-fingerprint rule is brief prose only). Standalone — it sources nothing, fakes `run.sh` with stubs that record their argv (one of them also behaving like the real runner at queue start) |
| `triage.sh` | `night-watch.sh`'s tier-1 triage tick. Standalone, like `watch.sh`, with its OWN fake `claude` first on `PATH` (records argv, cwd, pid and stdin; prints N hook lines, a configurable stream-json init record, optionally sleeps, then a result line). Proves the tick runs in `BASE` with `-p --model --permission-mode bypassPermissions --settings <BASE>/.claude/settings.local.json --output-format stream-json --verbose`, logs the decoded result plus `TICK CONFIG OK`, and fails closed with `TICK MISCONFIGURED` (result not logged) on a wrong model (the tick is killed mid-stream), a wrong permission mode, no init record, an init with no readable model, a missing settings file or a missing `BASE` (claude never started), an unsupported `WATCH_TRIAGE_MODEL` (opusplan, `sonnet[1m]`: refused before launch), and a pid file that cannot be written (claude never started). Also: a tick that ignores TERM is dead before `tick killed` is logged; a startup crash or a post-init crash is logged as `TICK MISCONFIGURED no init record` / `TICK FAILED` naming the `.err` file and the exit code, never a plain `CONFIG OK`. Teardown signals only a pid whose `/proc` command line still names the scratch dir, then sweeps `/proc` for any process mentioning it |
| `branch-namespace.sh` | The optional `BRANCH_NAMESPACE` key (default `feat`). `run.sh --dry-run` names `feat/<prefix>-<id>-<slug>` by default and `bajzi/<prefix>-<id>-<slug>` with `BRANCH_NAMESPACE=bajzi` in all three worktree cases, with no `feat/` left; `Bad Name`, `Feat`, `-x` and a 32-character value exit 2 naming the key in `run.sh`, and `Bad Name` in `supervise.sh --check`; case 6 runs ONE fixture list through both `run.sh --dry-run` and `supervise.sh --check`, which must agree (`main`, `mainline`, `a..b`, `x.lock`, `feat.`, `Bad` refused; `feat`, `bajzi`, `mai`, `a.b_c-9` accepted); `BRIEF.md.tmpl` and `settings.local.json.tmpl`, rendered by literal replace, carry the namespace in every story-branch spelling (incl. the `gh run list --branch` CI lookup) and in exactly the 6 named-branch push allow rules (the four worktree push allows moved into the generated per-id rules), for `feat` and `bajzi`. `supervise.sh` cases s12b/s12c prove the PR gate and the CI-wait match follow the key. |
| `claude-bin.sh` | `CLAUDE_BIN` pointing at a missing binary with a 2-story queue: exactly one story is attempted, `runner.log` has `CLAUDE_BIN not found (rc=127)` and the report step still runs. |
| `branch-lock.sh` | The optional `BRANCH_LOCK_CMD` key against a stub adapter (logs its argv, answers per op from a mode file: ok, slowok, held, garbage, err, hang) and the shared fake `claude` behind a wrapper that writes `session-end` into the same log, so session and adapter calls are ordered in one file. Proves: a relative, missing or non-executable path exits 2 and a dry run calls the adapter 0 times; the default dry-run prompt carries the `worktrees.tsv` append sentence, the lock-mode one does not and says `run.sh` prepared the tree; held = `DEFERRED-locked holder=…` and no session; error and a 30 s hang = `BLOCKED-lock`; the worktree is on `<ns>/<prefix>-<id>-<slug>` before `acquire` in all three tree cases, and `acquire` carries that branch as its third argument (a tree on another branch, a plain dir or a tree whose admin dir was pruned = `BLOCKED-lock`; a detached-HEAD tree is continued in and acquired with its story branch; a branch deleted on origin is cut fresh from `origin/main`, not its stale ref); an unreachable origin = `BLOCKED-lock` naming the fetch failure, no acquire, no session, after the story's leftover id was released; a garbage holder is one printable line of <= 200 chars; the uncertain id of an errored or timed-out acquire is released; the story's own leftover id is released before the new acquire, never while its session lives and never when malformed, and a failed leftover release keeps the id (`DEFERRED-locked`, no acquire) for the next runner; >= 2 heartbeats in an 80 s story, release after the session, after its own timeout, on TERM (exit 143, INTERRUPTED) and on STOP; a release that fails after the story is retried once before the runner exits and the id stays recorded; with six recorded ids and a hanging release the heartbeat never gets older than 60 s while `finish` retries them; TERM during a slow acquire, before START, releases that id exactly once; a failing heartbeat is one WARNING. Without the key: no adapter call, no pre-created worktree. Each case uses its own bare origin + clone; the slow cases run in parallel. |
| `supervise.sh` | `supervise.sh`, the 30-minute supervisor, through the shared `tick-lib.sh`. Standalone, its OWN fake `claude` first on `PATH` (records argv, cwd, pid, env, stdin; prints hook lines, a configurable init record, optionally sleeps, then a result line) and `BAJZI_HOME` on a scratch reviewer allow-list; the parent env carries GLM provider variables on purpose. Proves, each by its exact log line: it sleeps before the first tick; a good tick runs `-p --model <allow-list [0] read at that tick, re-read when it changes between ticks> --permission-mode bypassPermissions --setting-sources user,project --settings <NIGHT_DIR>/supervise.settings.json --output-format stream-json --verbose` in BASE with the prompt on stdin and no `ANTHROPIC_*`/`CC_WORKER_MODE`/`CLAUDECODE` in its env, logs the result plus `<ISO> tick exit=0` in `logs/supervisor-ticks.log` and `SUPERVISE CONFIG OK` in `supervisor.log`; it exits on `SUPERVISE-STOP` (`supervisor stopped (SUPERVISE-STOP)`), `STOP` (`supervisor stopped (STOP present)`) and `finished` >= `started_epoch` (`supervisor exits: runner finished`), and past `deadline_epoch` + 1800 with no `finished` (`supervisor exits: past deadline_epoch+1800`), and with a deadline days away when the runner is dead for good (stub `flock` = `run.flock` unheld, `watch.status` DEAD, 2 `supervise.relaunches` lines for run.meta's `run_date`: `supervisor exits: runner dead for good`, no tick), but NOT with one relaunch left for that `run_date` (another date's line does not count), nor on a `finished` older than a `started_epoch` rewritten after the first tick, nor on a `SUPERVISE-STOP` older than `started_epoch`; each tick rewrites a stale `supervise.settings.json` (`{}`) from BASE's installed `.claude/settings.local.json` through `supset.js` (sentinel rule present, state deny absent), and a BASE file without this night's state deny is refused before launch (`SUPERVISE MISCONFIGURED supset: 0 rules in ...`, claude never started); TERM during a tick stops the supervisor and the fake claude within 3 s; a second instance exits 0 at once (`another supervise.sh is already watching`), a stale pid file is taken over (`taking it over.`); a wrong init model or `permissionMode=default` logs `SUPERVISE MISCONFIGURED`, the tick is killed and no result reaches the ticks log; an invalid allow-list, a non-Claude model (stub `node` printing `opusplan`) and a missing or unrendered prompt are refused before launch; `SUPERVISE_TICK_TIMEOUT >= SUPERVISE_INTERVAL` and non-integers exit 2 (supervise.sh and `run.sh --dry-run`, plus `SUPERVISE=2`); `run.sh`'s `spawn_supervisor`, extracted and executed with stubs, spawns nothing at `SUPERVISE=0` and at `SUPERVISE=1` spawns `supervise.sh --config` with fd 9 closed and stdin `/dev/null`; `run.sh`'s `publish_run_inputs`, extracted, carries `night_epoch` from a run.meta of the same `run_date` (its `night_epoch`, else its `started_epoch`) and starts it afresh for another date; the rendered `SUPERVISE-PROMPT.md.tmpl` has no `{{`, every placeholder (incl. `{{LAUNCH_LINE}}`) is named in SKILL.md, it never relaunches through `bash {{NIGHT_DIR}}/launch.sh`, and it carries no absolute home path, no `claude-opus-` (a pinned model id) and no `claude -p`; `run.sh`'s `--smoke` block, extracted and run with stubs and a fake claude, sends the plain git prompt when `<NIGHT_DIR>/addon-checks.txt` is absent or empty, and otherwise embeds every command of that file literally (quotes, `$HOME`, `&&`, `|` intact), after the git command, without its `#` and blank lines and without naming the file, replying `SMOKE OK` only if every one exited 0; the fix branch is named `supervise-<short>`. THE GATE (cases predating it set `SUPERVISE_FORCE_EVERY_MIN=0`): a fake `gh` on `PATH` serves `<case>/fake/gh.json` / `gh.rc` and records its argv, `flock` stubs say held (exit 75), unheld (0) or probe error (66). `supervise.sh --check` on a healthy fixture prints `HEALTHY` (exit 1) with ONE `gh pr list -R --base --state open --limit 500 --json number,headRefName,createdAt,statusCheckRollup`, writes no `supervisor.log`/`supervise.last-opus`/`supervise.pid` (also next to a live pid) and never starts claude; each trigger alone prints `TRIP <token>` (exit 0): `runner-dead` (unheld, no `run.flock`), `runner-unknown` (probe error; no flock binary where the host has none), `stalled:<min>m` (state target, `runner.log` and the current story's worktree backdated; a fresh `wt/supervise-*`, `logs/<id>.log` or heartbeat is no progress; a fresh story file is, until `END <id>`; skipped while `quota-until` is in the future; `SUPERVISE_STALL_MIN` 5 vs 120 flips the verdict; fresh git metadata in the story's own git dir — `wt/<id>/.git`'s `gitdir:`, else `BASE/.git/worktrees/<id>` — is progress; a still-running required check on the current story's PR keeps it HEALTHY at 60 min quiet, not at 100 min (> `SUPERVISE_STALL_MIN` + `CI_WAIT_MINUTES`), and another story's running check does not), `pr-green:#<n>` / `pr-red:#<n>` (FAILURE, TIMED_OUT, STARTUP_FAILURE, CANCELLED red; SUCCESS with SKIPPED/NEUTRAL jobs green; the newest entry per job wins either way round; a StatusContext named like the check ignored; a CheckRun without workflowName matched on its name; not for an earlier night's PR — an id in neither queue nor state, or a `supervise-*` created before the run — but yes for a `supervise-*` without createdAt; not for a parked `is_done` story, yes for a DEFERRED row, S1 done does not park S10, yes for `supervise-*`, not when the check finished < STALL_MIN ago or still runs, not for a non-night head), `gh-error` (non-zero, unparsable), `escalate` (after the offset, not before it, offset reset when the file is shorter; only `TICK ESCALATE` verdict lines, a result line that merely mentions the word or a summary listing `<HH:MM> ESCALATE` log lines stays HEALTHY; with no live supervisor the offset skips lines stamped before the last Opus tick or `started_epoch` — fixtures in the real write order, result text first and its stamped `TICK CONFIG OK` below it — so an ESCALATE stamped after the last Opus tick trips), `deadline:<min>m-left:<k>` (not when every story is done), `watch:STALLED` (not QUOTA-WAIT or absent), `forced:<min>m` (last-opus 3 h old; not 30 min, not older than `started_epoch`), `forced:gate-off` at `SUPERVISE_FORCE_EVERY_MIN=0` with no gh call, several trips in order; bad STALL/FORCE/DEADLINE values exit 2 in both modes and in `run.sh --dry-run`. In the loop: healthy = `OK healthy (gate: no trip, no Opus tick yet, supervisor up 0 min)` (after an Opus tick: `last Opus tick 0 min ago`), no claude, no last-opus; a trip = `GATE trip watch:STALLED`, the tick runs, last-opus written; a tick refused before launch (missing prompt; `tick_launch` unable to write its pid file) writes no last-opus; an ESCALATE present at start never trips, a new one trips once and the tick moves the offset; a restarted supervisor trips on tonight's ESCALATE stamped after the last Opus tick, also when a relaunch just rewrote `started_epoch` (last-opus carries `run_date`; an earlier run_date's last-opus does not lower the floor; with no Opus tick tonight, run.meta's `night_epoch` is the floor, not the rewritten `started_epoch`); a tick killed for a wrong init model writes no last-opus and the ESCALATE trips again; after triage.log shrinks and grows past the old offset, a new ESCALATE trips exactly once (the loop's own reset); `--check` next to a live loop uses its `supervise.gate` (an earlier night's ESCALATE stays HEALTHY, a backdated published start gives `forced:<min>m`, a last-opus older than a just-rewritten `started_epoch` but newer than the supervisor's start gives no forced trip), and `supervise.gate` is removed on exit. Signals only pids it started (`$!`), then sweeps `/proc` |
| `deny-run-tree.sh` | the SKILL.md PHASE C rules check, extracted and run on the shipped settings template rendered with a sample BASE/NIGHT_DIR: a section-3 `Edit`/`Write` deny that covers `<BASE>/runtime/` or `<NIGHT_DIR>/wt/` must print `DENY COVERS RUN TREE:` and fail; sibling, narrower and `Read` rules must pass. It also runs the PHASE C post-render step and the shared `nr_rules.py` helper heredoc (extracted the same way; neither snippet may carry its own copy of the parser) against NIGHT-RULES fixtures and proves: every repo-relative `Edit`/`Read` deny (section-3 fixtures with and without wildcards, the template's own, a `./` form) is mirrored to `//<NIGHT_DIR>/wt/*/<glob>`, a slash-less one to `.../wt/*/**/<glob>` so `wt/S1/apps/x/<name>` is denied; a removed mirror fails with `MISSING WT MIRROR:` (plus `WT PATH NOT DENIED:` for a wildcard-free one, incl. a root-only mirror of a slash-less rule); a mirror covering `wt/S1/src/index.ts` fails with `DENY COVERS RUN TREE:`; `.env.example` (BASE and `wt/S1`, root and nested) is denied by no `Read`/`Edit` rule while `.env`, `.env.local`, `.env.production`, `.env.development.local`, `.env.staging`, `.env.test` are, and no rule uses a `[!` class; section 7 `docker: allowed, container prefix <p>` renders the nine scoped allows, no blanket deny, a deny per never-stop name plus the mount/privileged/socket/prune denies, and (with a measured-semantics Bash-rule matcher) denies `docker rm -f night-x prod-db`, `-v`/`--mount`/`--privileged` runs and `prune` while `docker logs <p>-web` passes; `denied` or no line keeps the blanket denies and adds no docker rule; a disagreeing render fails with `DOCKER RULE MISMATCH:`; on one file the post step is idempotent (allowed twice = once) and reversible (allowed -> denied restores the blanket denies and the check returns 0, -> allowed again = the first file); NIGHT-RULES section 7 carries the root-equivalent / any-later-arguments / mount warning; the `glm`/`worker --usage`/`worker --status` allows are present; SKILL.md PHASE C calls `supset.js` (no heredoc copy), which writes a supervisor file equal to the rendered night settings minus exactly `Edit(~/night-runs/app/state*.txt)` (another night dir's state deny kept) and exits non-zero, writing nothing, when that rule is absent. Add-on allow rules: the template carries the `<addon-allow: ...>` line once, as the last allow and not under deny, and a render that keeps it fails with `UNRENDERED RULE: <addon-allow: ...>`; every render writes `<NIGHT_DIR>/addon-allow.txt` (empty unless a case sets one) and passes it to the post-render step; two narrow add-on rules from it pass, leave the deny list identical and are appended to the allow list; `Bash(*)`, `Edit(**)`, `Bash(* foo)`, `Bash()`, a bare `Bash`, `Edit(//**)`, `Read(//**)`, `Edit(~/**)`, `Edit(./**)`, `mcp__srv` and `mcp__srv__*` fail with `ADDON ALLOW TOO WIDE:` while `mcp__srv__tool`, `Edit(~/notes/**)` and `Bash(mytool status *)` pass; no `addon-allow.txt` fails with `ADDON ALLOW FILE MISSING: <path>`; an add-on rule naming docker (`Bash(mytool --no-docker *)`) survives the post-render step and passes the rules check under `docker: denied` and `allowed`, also when the step is re-run allowed -> denied, and a re-run without the file as its last argument (the docker step strips that rule) fails with `ADDON ALLOW MISSING:`. The story-worktree allows are exact per queue id: an injected option spelling matches no allow yet stays denied, an allow with a `wt/*` path fails with `WT WILDCARD ALLOW:`, a queue id missing one of its allows fails with `MISSING STORY RULE:` naming that id only, and a queue id outside run.sh's rule fails the post-render step with `QUEUE ID INVALID`. `HOME` is a scratch dir, so `<NIGHT_DIR>` (under `~`) and its `addon-allow.txt` stay in scratch. On Git Bash it pins python's `~` and argv to the POSIX `$HOME` form (`MSYS_NO_PATHCONV=1`, `USERPROFILE=$HOME`) and a scratch `sitecustomize.py` maps the POSIX `$HOME` prefix to its native form for `open()`, so the check can read `<NIGHT_DIR>/addon-allow.txt`. Pure strings, sources `lib.sh` only for the tally |
| `launch-scheduled.sh` | A real runner with a fake CLI checks finish and guarded watcher re-exec. A fake runner checks unattended preflight, identical settings, stop signals during install and execution, status propagation, the final lock probe, and that every refusal before the install (uncreatable logs, unopenable settings lock, failed or partial backup copy) leaves nothing under BASE. |
| `settings-restore.sh` | Compares the standalone template and shared installer byte for byte, including both records, then checks restore, edits, missing backups and relaunch after a re-render. |
| `render.sh` | the non-interactive renderer `render.sh` + `render/*.py` that PHASE C also calls, on scratch git repos: every refusal (stale or unbound judgment, held `run.flock`, missing input) exits non-zero with ONE `render.sh:` line and leaves every published file byte-identical; collected `addon-allow.txt` rules survive a judgment that omits them, are never rewritten, and come first in `allow-rendered.txt` before judgment-only rules, all present in `permissions.allow`; the baseline deny floor is unioned. |
| `local-only.sh` | `LOCAL_ONLY=1` night mode: the story branch catches up with the local base by merge (never rebase), the publish is a fast-forward-only update of the local base branch after tests pass, and a dry run ends cleanly without writing a state file. |
| `supset.test.js` | `supset.js`, run as a child with a synthetic `HOME`: removes exactly this night's `~/` or `//` state deny with every other key and rule identical, keeps another night's; zero or two matches (Edit + Write) exit non-zero with a one-line `supset:` reason and leave no output and no temp file; a stale output file is replaced whole (tmp + rename, nothing left behind); an unreadable source or no `permissions.deny` fails with one line. Pure Node |
| `glm-preflight.test.js` | SKILL.md PHASE A step 7 (user-level env denies) and step 8 (GPT preflight at L1, GLM preflight at L2/L3), plus `templates/set-zai-key.sh.tmpl` and `templates/GLM-SMOKE-PROMPT.md.tmpl`. Phrase checks on step 8 (the `saver_resolve` L1-L3 gate, the `install.sh` fix, the set-zai-key render and owner command, the `SMOKE-GLM` worktree, ONE `glm -p ... --output-format json` line with no permission flag and no env file name, the positive pass rule incl. `STEP 7: DENIED` and the `SMOKE_DUMMY` canary, the `worktree remove --force` / `branch -D` cleanup) and on the smoke prompt (every step, the docker step only as its own `{{DOCKER_STEP}}` line). EXECUTES step 8's bash blocks: the saver gate per level (claude/bogus skip, light/glm/tight run), the launcher check with stub-only PATHs, the key grep on the REAL `cc-router.js --status` output (found and MISSING, decoy HOME, PATH = node's dir so the Windows registry never answers), and the (c) setup + cleanup against a scratch origin/base repo with no leftover, a registered worktree whose dir was deleted, and an unregistered leftover dir. EXECUTES step 7's script against decoy HOMEs: a `.env.*`, `.env*` or `**/.env.**` rule gives `USER DENY BLOCKS .env.example`, a `[!e]`/`[^e]` class gives `USER DENY INVERTED`, both with the explicit list in the hit's kind and prefix (cross-checked against `setup/manifest.json` and the settings template), bad JSON is `USER SETTINGS NOT PARSED` and not fatal, clean or missing files print nothing. EXECUTES the rendered set-zai-key script with a decoy HOME (refuses to run unless bash sees the decoy), a stub `read-secret.sh` and a stub `worker`: no `read-secret.sh` exits 1 naming both places, the NIGHT_DIR fallback stores `ZAI_API_KEY=<key>` and calls `worker --status` only, the newest plugin-cache copy wins (`sort -V` on the version directory only, across marketplaces), a re-run replaces the key, other `KEY=VALUE` lines (`DEEPSEEK_API_KEY`) survive and no temp file is left; plus `bash -n` of the render and no literal key |
| `planning-rules.test.js` | the planning rules, by phrase on flattened text: SKILL.md PHASE B asks every NIGHT-RULES restriction or pending outside answer ONCE in ONE table (story, restriction, source line, recommendation) before PHASE C drafts the queue, bans fait-accompli "parked for owner" / "waiting on external answer" lists, builds advisor-gated items with the spec default as config, treats auth as ordinary night work; PHASE C defers only with the owner's recorded answer and PHASE D refuses otherwise (`UNASKED DEFERRAL:`); no `07:30` cap, the multi-day deadline is chosen at the gate in local time and UTC; `max(2, ceil(run_hours / 12))` for `WATCH_MAX_RESTARTS` in SKILL.md and `config.env.tmpl`; the weekly-quota risk sentence exactly once; the BRIEF §5 auth sentence, whose cited section numbers must be NIGHT-RULES Forbidden stories / Forbidden paths; NIGHT-RULES §2 no longer seeds an owner-decision deferral; SKILL.md names the PHASE B-D rules as the exception to "the spec wins"; `hours:` defines "one night"; launch.sh and the watcher launch line pin `--date` next to a multi-day deadline, SUPERVISE-PROMPT has no bare-`HH:MM` claim and PHASE D explains the multi-day relaunch; the PHASE D quota-risk line names the supervisor's remaining Opus ticks; PHASE D carries "no restricted candidates" |
| `addon-skills.test.js` | the ADDON_SKILLS contract: no file of the skill names an external memory or journal tool, `config.env.tmpl` declares `ADDON_SKILLS` optional, `BRIEF.md.tmpl` carries `{{ADDON_RULES}}` once (after section 6, documented in its placeholder list) and SKILL.md's "Add-on skills" section names `addon-check`, `addon-queue`, `addon-brief` and `addon-allow`. By phrase on flattened text: PHASE A's three-STOP sentence with the failing add-on check, step 9's `add-on <name> not installed` BLOCKER and its fresh `addon-checks.txt` / `addon-allow.txt`; PHASE B's add-on queues first and the `# exclusive` rule (add-on queues the only source of new stories, FOLLOW-UP PRs and parked retries kept); PHASE C's `(no add-on rules)` value, its allow-only bullet, the post-render step appending `addon-allow.txt` after its docker step, the `ADDON ALLOW TOO WIDE:` line and its shapes; the guarantee (a deny always beats an add-on allow, the check refuses only the listed shapes, PHASE D shows every add-on rule verbatim) in "Add-on skills", the PHASE C settings bullet and the rules-check message list, and no `approves a whole tool` claim anywhere in SKILL.md; PHASE D's `ADDON ALLOW FILE MISSING:` / `ADDON ALLOW MISSING:` / `ADDON ALLOW TOO WIDE:` mentions and its verbatim listing read from `addon-allow.txt`; the `End of night:` / `Supervisor:` items in SKILL.md, `run.sh`'s report prompt (item 8, the section 6a sentence, and "change nothing else" naming the `End of night:` items as its exception), `SUPERVISE-PROMPT.md.tmpl` and BRIEF section 6a |
| `plan-queue.test.js` | the approved-plan queue: PHASE B text (four sources, no backlog file, size/depends-on rule, no gate fallback line), BRIEF 3.3, `run.sh` `prompt_for` plan instruction and the `PLAN:` criteria dry run. Runs only read-only `git ls-files`; no gh or claude. |

### The fake claude

One line of `<night_dir>/fake/plan` per invocation (the last line repeats once
the plan runs out):

| plan line | what the fake does |
|---|---|
| `ok[:secs]` | sleep, print a `RESULT …` line, exit 0 |
| `limit[:secs]` | print the verbatim `You've hit your session limit · resets <h:mm><am/pm> (UTC)` with the reset `secs` ahead, exit 1 |
| `weekly[:secs]` | the same for the weekly limit |
| `hang[:secs]` | sleep, exit 0 — a session that outlives its wrapper |
| `orphan[:secs]` | exit 0 but leave a member behind in the story's session |
| `raw:<text>` | print `<text>` and exit 1 — used to pin an exact reset time and zone |
| `past:<min>` | the session-limit message with a reset `<min>` minutes in the **past**, minute-truncated like the real one |
| `limitnoise[:n]` | the session-limit message followed by `n` (default 20) more output lines, exit 1 |
| `limitok` | the session-limit message, then exit 0 — rc 0 is never a quota row |

The reset time is rounded UP to the next whole minute, because the real message
carries no seconds and a truncated one would land in the past.

Every invocation also appends its own fd table to `fake/fds.log`. That is how
the tests prove fd 9 — the run lock — never reaches a session.

## What `lock-race.sh` proves

1. **(i) 40 two-runner races.** Two runners start within milliseconds of each
   other against ONE night dir that already holds a **stale `run.lock`** (a
   pgid that no longer exists). Exactly one may launch the story; the other
   must exit 3, in every trial.
2. **(ii) a SIGKILLed runner leaves the lock free.** No trap runs, so nothing
   cleans up — and nothing has to: `flock` lives in the kernel. A new runner
   takes it in ~160 ms, and `run.flock` is still there, because it is never
   unlinked, and no `sleep` child that inherited fd 9 keeps a dead runner's
   lock alive.
3. **(iv) the story's session, not a wrapper pid.** `pgrep -s <the recorded
   sid>` lists the story's members while it runs; `wait` still returns each
   story's real exit code; a story that left a member behind is drained after
   the wait; and a story whose recorded session is STILL ALIVE is skipped
   rather than started a second time — leaving a **non-terminal
   `DEFERRED-alive sid=<sid>` row**, because nothing is ever dropped silently.
4. **(v) fd 9 in the retry loop.** A **decoy** process whose argv names
   `run.sh` and carries the same `--config` keeps the real runner spinning in
   the post-acquire retry loop while it already holds the lock. Every `sleep`
   the runner forks there is inspected: none may carry fd 9, or a SIGKILLed
   runner would leave the project locked by a sleeping child.
5. **(vi) the night files the queue run owns.** A queue run deletes yesterday's
   `finished` and `watch.restarts` when it takes the night and writes
   `finished` only at the end; a pre-placed `STOP` is the owner's and survives;
   and `--report` leaves `run.args`, `run.meta` and `finished` untouched, so a
   watcher polling a queue run that died is never told the night was a report
   run that already finished.
6. **(vii) `--date` pins the night.** A queue run APPENDS `--date <its own
   date>` to `run.args` when the owner gave none, so a watcher re-exec that
   crosses local midnight stays on the same night; a run started with
   `--date <yesterday>` reads `state-<yesterday>.txt`, SKIPs the rows already in
   it (no merged story is run twice) and reports as `REPORT-<yesterday>.md`; the
   pin is never appended twice; and an invalid `--date` — `2026-02-30`,
   `last night` — is refused with exit 2 before the run does anything.
7. **(iii) no fd leak.** Across every session the whole suite launched, not one
   fd table contains fd 9.

## What `watch.sh` proves

Most scenarios build a throwaway `NIGHT_DIR` under `$NR_SCRATCH`, run
`night-watch.sh --once` and read the single status line; the last three start a
real watcher with `--interval 2` and then stop it.

1. **healthy / stalled.** A real `flock` holder stands in for the runner: fresh
   heartbeat is `OK runner=alive`, a 300 s old one is `STALLED` (the watcher's
   `HEARTBEAT_STALL_SEC` is 180 s = three missed 60 s beats).
2. **restart, then DEAD.** With no lock holder the runner is dead, so the
   watcher re-execs `run.args` **verbatim** — `run.args` is the complete argv,
   argv[0] first, and the stub must therefore receive exactly
   `--config <cfg> --deadline 04:30`, never its own path as `$1`. Three
   SEPARATE `--once` processes: the first restarts and leaves the crash hint
   `watch.restarts=1`, the second resumes the count FROM that hint
   (`RESTART 2/2`, and it says so), the third is `DEAD`. Exactly two stub
   calls, never a third.
3. **quota.** `quota-until` in the future is `QUOTA-WAIT` and no restart.
   60 s PAST it, with `QUOTA_MARGIN_SEC="600"` in the config, is `quota=none`:
   `run.sh` already added the margin before writing the file, so the watcher
   adds nothing.
4. **disk floor.** An impossible `DISK_FLOOR_GB` gives `DISK-LOW` and creates
   `STOP` with the reason on its first line. Nothing is ever deleted.
5. **finished.** A `finished` marker gives `FINISHED` and exit 0.
6. **notify.** Two identical ticks notify once; a status change notifies again.
7. **mode gate.** `run.meta` with `mode=report` makes the watcher log and exit 0
   before its first tick. Belt and braces: only a queue run publishes `run.meta`
   at all, so this is for a hand-started watcher and for an older runner's
   leftovers.
8. **a SECOND night in the same directory.** `NIGHT_DIR` is permanent, so
   yesterday's `finished`, `STOP` and `watch.restarts` are still in it: each is
   logged once and treated as absent, the dead runner is restarted `1/2`, and
   `watch.restarts` is overwritten with `1`. Tonight's own `finished` and `STOP`
   (mtime now) still end the watch with `FINISHED` / `STOPPED`.
9. **an undatable run fails closed.** No `run.meta`, or a `started_epoch` that
   is not an epoch (an ISO string), is `UNKNOWN` and restarts nothing.
10. **`DEFERRED-*` is never counted done.** A `DEFERRED-alive` row leaves
    `queue=1/2 deferred=1`; the counting is prefix based, so a new token needs
    no change here.
11. **single-instance guard + TERM.** A process merely NAMED `night-watch.sh`
    that watches another run does not block a new watcher (the guard checks the
    argv basename AND the config/night dir); a real second watcher on the same
    config declines with exit 0; and a `TERM` stops the watcher within a second,
    because each sleep slice is a child it `wait`s on, and removes `watch.pid`.
12. **the restart budget survives the runner it restarts.** A LIVE watcher
    against a stub that behaves like the real `run.sh` at queue start — it
    deletes `watch.restarts` and republishes `run.meta` with a fresh
    `started_epoch` — still restarts exactly `WATCH_MAX_RESTARTS=2` times and
    then says `DEAD`. The budget is the watcher's own in-memory count; the file
    is only a crash hint for the next process.
13. **a `STOP` dropped just before a RESTART still stops the run.** It is older
    than the restarted runner's `started_epoch` but newer than the watcher's own
    start, so it is tonight's: `STOPPED`, exit 0, and never logged as stale.
    (`lock-race.sh` (vi) proves the runner's half — a pre-placed `STOP` survives
    the start of the run and stops the night before the first story.)
14. **teardown.** No process is left under the scratch tree.

## What `quota.sh` proves

* **(A) a session limit mid-queue.** Story 2's limit becomes a **non-terminal**
  `DEFERRED-quota` row whose reason is the parsed `resets=<ISO-8601 UTC>`;
  stories 3 and 4 are not launched until the wait is over; after the wait
  stories 2, 3 and 4 all complete; the report exists with a `## Quota` section
  and `finished` is written.
* **(B) a weekly limit.** No wait is even attempted — the run finishes in
  seconds, the rows stay `DEFERRED-quota-weekly`, the next story is never
  launched, and the deterministic report is still written.
* **(C) the narrative report session hits the limit.** `REPORT-<date>.md`
  still exists with its counts and its per-story rows, because the
  deterministic part is written BEFORE any model is involved. No second wait.
* **(D) `resets 11:05pm (Europe/Budapest)`.** Parsed to the exact epoch via
  `date -d 'TZ="…" …'`, and with a `--deadline` three minutes out the runner
  refuses the wait, says the deadline was why, and still reports.
* **(E1) a reset one minute in the past.** The message is minute-truncated, so
  a reset announced at 11:02 and read at 11:03 is the SAME reset: the runner
  waits `QUOTA_MARGIN_SEC`, not a day. (Measured before the fix:
  `QUOTA-WAIT until <tomorrow> (1442 min)`, holding `run.flock` for a day.)
* **(E2) a reset twenty minutes in the past + a small `QUOTA_MAX_WAIT_SEC`.**
  That one really is tomorrow's, and a wait that long is refused: the run
  finishes in seconds, the rows stay `DEFERRED-quota`, and the deterministic
  report lists the story the walk never reached as **`not reached`**.
* **(E3) the same reset with a large cap** resolves to the next occurrence of
  that time — a full day out — and the `--deadline` is what bars the wait.
* **(F) the message is not always the last line.** A limit message followed by
  20 more output lines is still classified `DEFERRED-quota` (the classifier
  reads the last 40 non-empty lines, not 8), and the same message with exit
  code 0 is never a quota row.
* **(G) a zone whose local day has already rolled over.** `date -d 'TZ="…" <t>'`
  resolves a bare time against the current day OF THAT ZONE, so a reset the zone
  announced minutes before ITS midnight came out almost a day ahead
  (`resets 11:56pm (Etc/GMT+12)` → **+1414 min**). The candidate is
  now computed for yesterday, today and tomorrow in the announcing zone and the
  earliest one inside `QUOTA_PAST_GRACE_SEC` wins, so the same message resolves
  to minutes ago and is treated as NOW. The fixture's zone is a POSIX offset
  spec rather than an IANA name because real zones only exist at `:00`, `:30`
  and `:45` offsets — for a quarter of every hour no IANA name is inside its own
  first 15 minutes, and this case must reproduce at any wall-clock time.
  A plain `(UTC)` reset three hours ahead is unaffected.
* **(H) the report never waits.** The walk ends for its OWN reason (here the
  owner's `STOP`) while `quota-until` is armed an hour out, with
  `QUOTA_MAX_WAIT_SEC` at its 6 h default. The run ends in a second — narrative
  skipped with the reset named in the log, deterministic report on disk with no
  `## Narrative`, `finished` written and `run.flock` free — instead of sitting on
  the project's lock for an hour with nothing running.
* **(I) the kill switch during a wait.** `STOP` dropped in the middle of a quota
  wait is seen in ~3 s (the slice is 5 s, not 60 s), the wait is aborted, and the
  run still reports and writes `finished`.
