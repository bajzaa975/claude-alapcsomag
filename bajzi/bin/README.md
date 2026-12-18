# bin/ — the cc-router shim

`cc-router.js` is a per-process model router for Claude Code: no proxy, no daemon, no
global settings. Thin launchers next to it (`worker`, `glm`, `kimi`, `gpt`, `ccr`, `split`) set `CC_ROUTER_ENTRY`
and run this file. `worker ...` follows the saver switch. Interactive (a main session): `claude` (L0) = plain Claude subscription; `quality` (L1, alias `light`) = `claude --model fable --effort medium` with `CC_WORKER_MODE=quality`; `gpt -p` writes (Sol low for simple changes, Astra low then medium after failure for regular work, Astra high for Tier 1 or critical work), Haiku reads and runs checks, and Opus reviews; no GLM; `glm` (L2) = a Claude main session (`claude --model opus --effort medium`, `CC_WORKER_MODE=glm`), so workers write through `glm -p` / `gpt -p`; `tight` (L3) = the GPT session (GPT astra, effort medium; `GPT_MODEL`/`GPT_EFFORT` win), and `worker --claude` picks the Claude main instead (`claude --model sonnet --effort high`, `CC_WORKER_MODE=tight`; accepted as a no-op at other levels). The caller's own `--model`/`--effort` always win. `worker -p ...` (print) at L2/L3 still runs the whole child on GLM. Amy project (`ORCH_AMY_PROJECT=1`): an interactive `worker` launches `claude --model sonnet --effort high` at L0-L2 (the caller's own `--model`/`--effort` win; `0` or unset keeps the per-level launch), and the GPT session at L3. `glm ...` is always GLM; `kimi ...` is always Kimi (never chosen by a level); `gpt ...` is always GPT through the local ccr-gpt router (also the default interactive `worker` launch at L3); `ccr code ...` keeps the
old claude-code-router launcher working (`--model deepseek-*` goes to DeepSeek, everything
else to GLM); `split ...` starts an L2 split session on the Claude subscription (Claude
orchestrates, GLM writes: `CC_WORKER_MODE=glm`, `BAJZI_SPLIT=1`), on Linux with bubblewrap +
socat inside Claude Code's OS sandbox (a `--settings` file under `~/.claude/bajzi/sandbox/`,
`BAJZI_SANDBOX=1`). In GLM mode the Claude aliases are remapped so callers never change their
arguments. Five keys in `cc-router.json`: `glm_orchestrator_model` (default `glm-5.4[1m]`), `glm_orchestrator_effort` (default `high` while the level is L3 (`tight`), else `medium`; env `GLM_ORCHESTRATOR_EFFORT` or a value in the file wins; passed as `--effort` on a top-level launch unless the arguments already carry one; `worker --status` marks the L3 default),
`glm_effort` (default `medium`, env `GLM_EFFORT`, `worker --set-effort`; passed as `--effort` on a nested launch served by `glm_model` only, never for the `haiku` alias, `glm_fast_model` or another explicit id, and never when the arguments already carry one), `glm_model` (default `glm-5.4[1m]`) and `glm_fast_model` (default `glm-5.3-flash`); an explicit value in the file wins.
Per-dispatch effort: a `--effort <v>` on the command line passes to the launched session unchanged (GLM, Kimi, GPT and DeepSeek alike, the flash rung included), so the saver-level dispatch lines set the worker's effort themselves (`SAVER-L1.md`, `SAVER-RULES.md`, `GLM-SESSION.md`). The router adds none to a `kimi` launch.
- Top-level launch (not from inside Claude Code): main session and `--model sonnet|opus` -> `glm_orchestrator_model`; sub-agents -> `glm_model`; `haiku` -> `glm_fast_model`.
- Nested launch (`CLAUDECODE` set, e.g. a `glm -p` worker): main session, `sonnet|opus` and sub-agents -> `glm_model`; `haiku` -> `glm_fast_model`.

`--set-*` writes only its own key; unset keys follow the code defaults. A `cc-router.json`
written by an older `--set-model`/`--set-fast-model` pins every key (`glm_model: "glm-5.3"`,
`glm_fast_model: "glm-4.7"`); if `worker --status` shows `glm-5.3` as glm model or `glm-4.7` as
glm fast model, delete that key from the file to get the default.

Admin commands (run via `worker`): `--level 0|1|2|3 [--global]` (0 claude, 1 quality, alias light, 2 glm,
3 tight), `--set claude|quality|light|glm|tight [--global]`, `--fallback-ok`, `--status`, `--set-orchestrator-model <id>`, `--set-orchestrator-effort low|medium|high|xhigh|max`,
`--set-model <id>`, `--set-fast-model <id>`, `--log [n]`, `--usage [since] [--until <t>] [--json]` (the GLM share of the weighted tokens; a measurement only, no target share), `--routing-report [--since|--all-projects|--out <file>]`, `--routing-selftest`. Anything else
is passed to Claude Code unchanged. State lives under `~/.claude`: `worker-mode` (the machine
default level word), `cc-router.json` (models), `cc-router.log`, `bajzi/glm-limit.json` (the GLM
5-hour limit a print launch hit), `bajzi/fallback-ok.json` (the owner's fallback approval),
`bajzi/logs/kimi-errors.log` (every failed Kimi launch). `--status` shows what `worker` starts at
the level (at L2: `worker launch   claude --model opus --effort medium   (interactive; worker -p runs on GLM)`; at L3: `worker launch   gpt session (GPT astra, medium; GPT_MODEL / GPT_EFFORT win; worker --claude = claude --model sonnet --effort high)   (interactive; worker -p runs on GLM)`).

**Exit codes**: the child's own, else 64 usage error, 73 a level or `split` sandbox settings write
failed, 75 peak-window refusal, 76 the GLM 5-hour limit, 78 missing API key (or deny list), 127
cannot start the `claude` binary.

## Claude fallback (`worker --fallback-ok`)

At L2 a session on Claude does not write code itself: GLM and GPT write. When GLM is unavailable (the Z.ai
peak window, or the 5-hour limit) the GPT and reading-Haiku rungs run with no card; nothing falls back to Claude on its
own: a Claude writer or reviewer step parks the task and the session posts
ONE fallback card per episode; after the owner approves, run `worker --fallback-ok`. It writes `~/.claude/bajzi/fallback-ok.json`
`{"until":"<ISO UTC>","reason":"peak|glm-limit","set":"<ISO UTC>"}` and prints the until time. `until` is
the end of the episode: inside the peak window its end (10:00 UTC of that day), else the `reset_at`
of `glm-limit.json` when it lies in the future. Outside both it exits 64 (`no GLM peak or limit
episode now; nothing to approve`). While the marker is valid the saver guard lets the Claude fallback
writers (`bajzi:implementer`, `bajzi:implementer-risk`, `bajzi:fixer`) pass at L2 only: model haiku
or sonnet on the dispatch. At L1, and at L3 on a Claude main, the marker opens nothing: those levels
have no Claude writer fallback. Quality parks with one info card per episode when GPT is down
or at its limit; the L3 Claude-main table parks when both GLM and GPT are unavailable. The shim itself refuses nothing here: who may run
it is the level texts' call. The saver guard does not block the command.

## GLM 5-hour limit (exit 76)

A print launch (`-p`/`--print`) on GLM (`glm`, `worker` at L2/L3) passes the child's stdout and
stderr through unchanged while reading them. When they carry Z.ai's limit line
(`[1308][Usage limit reached for 5 hour. Your limit will reset at <time>]`), the shim writes
`~/.claude/bajzi/glm-limit.json` `{"reset_at":"<ISO UTC>","seen":"<ISO UTC>"}` (the time is read as
UTC+8; one sample so far), prints one stderr line (`[glm] GLM 5-hour limit until <ISO UTC> -- at saver level L2 post
the fallback card for a Claude writer or reviewer step (worker --fallback-ok after approval)`) and exits 76. See the L3 Claude-main table for GLM fallbacks;
Quality does not launch GLM workers. An interactive launch keeps
stdio inherit and is not read.

A failed `kimi` launch (non-zero exit) appends a block with its exit code and the last 40 output
lines to `~/.claude/bajzi/logs/kimi-errors.log`; the exit code and the output are unchanged.

The level is per session when set from inside a session. `--level`/`--set` run from a Claude
Code session's Bash/PowerShell tool (`CLAUDE_CODE_SESSION_ID` set) write only
`~/.claude/bajzi/sessions/<session id>.level` (`BAJZI_STATUS_DIR` overrides the dir), so other
running sessions keep their level. To change the machine default, add `--global`, or run the
command from a plain shell; sessions that set their own level keep it. Resolution, for launches
and `--status`: `CC_WORKER_MODE` > the session file > `BAJZI_SESSION_LEVEL` (inherited by a launched child, never opens the saver gate) > `worker-mode` > `claude`; `--status` names
the source.

## Kimi and the reviewer switch

`kimi ...` needs `KIMI_API_KEY` (environment variable or a line in `~/.claude/cc-router.env`; missing exits 78).
Base URL: env `KIMI_BASE_URL`, else `cc-router.json` `kimi_base_url`, else `https://api.kimi.ai/coding/`. Model:
env `KIMI_MODEL`, else `kimi_model`, else `kimi-k3`; it also fills every Claude alias and the sub-agent model.
The Z.ai peak refusal never applies. `worker --set-kimi-model <id>` writes `kimi_model`.
`worker --reviewer opus|kimi|glm|gpt [--global]` stores the review provider: inside a Claude session in
`<status dir>/<session id>.reviewer`, else (or with `--global`) in `cc-router.json` `reviewer`; with no value it
prints the resolved one (session file, else `cc-router.json`, else `opus`). `worker --status` shows it. Under `kimi`
every /bajzi:review round, Tier 1 included, goes to Kimi at L0 and at L2; under `glm` or `opus` an explicit Tier 1 slice stays on the `reviewer` agent (sonnet, effort high). At L1 `bajzi:reviewer` on Opus reviews both rounds at `medium` for Tier 2/3 or `high` for Tier 1 or unknown tier, regardless of the switch and without fallback. At L3 the level decides: the default GPT main reviews on Kimi in the session (`GPT-SESSION.md`; a Kimi limit -> `glm_model` at effort `xhigh`), a manual Claude main (`worker --claude`) runs the L3 Claude-main review row (`SAVER-L3-CLAUDE.md`, formerly the L1 table), a GLM session reviews on Kimi in the session, `--effort high`, `max` for Tier 1. The Sonnet fallback card exists at L2 only: L1 uses only its Opus reviewer and L3 has no Claude reviewer.

## gpt

`gpt ...` always runs the child on GPT through the local ccr-gpt router (no router service is started by the shim).
Key: `GPT_ROUTER_KEY` (environment variable or a line in `~/.claude/cc-router.env`), else the `APIKEY` field of the
router's own config (`GPT_ROUTER_CONFIG`, else `~/.config/ccr-gpt/config.json`); missing exits 78. The key is never printed.
Base URL: env `GPT_BASE_URL`, else `cc-router.json` `gpt_base_url`, else `http://127.0.0.1:3456`. Model: env `GPT_MODEL`,
else `gpt_model`, else `sol`; `sol` and `astra` are aliases of `codex,gpt-6.2-sol` and `codex,gpt-6.3-astra`, any other value
is used as given; the caller's `--model sol|astra` is mapped the same way. The model fills every alias (haiku too), the sub-agent model and (without `--model`) `ANTHROPIC_MODEL`.
Effort: env `GPT_EFFORT`, else `gpt_effort`, else `high`; `low`, `medium` or `high`, anything else exits 64. An interactive `worker` launch at L3 defaults to `astra` at effort `medium` instead of `sol` at `high` (never exported, so nested `gpt -p` workers keep `sol`/`high`). It is passed to
the child as `--effort` and becomes the GPT reasoning effort; a `--effort` of the caller's own is left as it is. Which model and
effort each role takes is in the GPT roles tables of the package spec. The Z.ai peak refusal never applies. The output is not
tapped (no limit detection, no error log).
GPT builder briefs say: do the work yourself, never start helper agents. `gpt -p` sets `CC_GPT_BUILDER=1` and the saver guard refuses its Agent/Task calls.

## Permission guard

A session the shim starts on GLM, Kimi, GPT or DeepSeek (`glm`, `kimi`, `gpt`, `ccr code`, interactive `worker` at L3, `worker -p` at L2/L3; not `split`, not a Claude main session started by interactive `worker` at L0-L2 or `worker --claude` at L3) never runs in
`auto` mode (its classifier only exists on Anthropic's servers, so every tool call would prompt) and never in
`bypassPermissions` without the deny list `lib/worker-deny.settings.json`. `auto` (flag or `permissions.defaultMode`
in `--settings`, project or user settings) and bare bypass become `--permission-mode bypassPermissions --settings
<deny list>`; another `--settings` is merged with the deny list into `~/.claude/bajzi/sandbox/glm-<hash>.json`.
`--channels` keeps channel plugins on (deny list still applied). A missing deny list exits 78; other modes pass
through unchanged. The launch log shows `perm=...`.

## install.sh

`bash bajzi/bin/install.sh` runs the shim's tests first (`node --test
bajzi/bin/tests/cc-router.test.js`) and, only when they pass, copies `cc-router.js` and the twelve
launchers in `launchers/` (`worker`, `glm`, `kimi`, `gpt`, `ccr`, `split` + `.cmd` twins) into `~/.local/bin`. An
identical destination is left untouched; a different one is kept as `<name>.bak` first. The
launchers are tracked byte-for-byte (`.gitattributes`: `-text`), so edit them here, not in
`~/.local/bin`. `tests/install.test.js` exercises the installer against a decoy `HOME`.

## set-zai-project-key

`bash bajzi/bin/set-zai-project-key.sh <name>` (Windows: `powershell -File bajzi\bin\set-zai-project-key.ps1 <name>`)
stores a per-project Z.ai key in `~/.claude/zai-keys/<name>.key`. Run it in your own terminal and type
the key at the hidden prompt: it is never echoed, logged or passed as an argument. A name outside
`[A-Za-z0-9._-]{1,40}` (not starting with `.`, not key-shaped, not `shared`) or a key that is not printable ASCII
without spaces, 20-256 characters exits 2 with nothing written. The write is atomic (bash: dir 0700,
file 0600; PowerShell: current user only, verified). Re-running replaces the key (bash); the PowerShell script refuses to overwrite: it exits 2 before prompting when the key file exists, so to change a stored key delete the file, then run it again. Then `worker --status`
in that project folder shows `found (key: <name>)`; to undo, delete the key file and the shared key
resumes. Tests: `tests/set-zai-project-key.test.js`.

## Environment variables

- `CC_WORKER_MODE` — force the worker mode for THIS shell, overriding the session level file
  and `~/.claude/worker-mode` (one of `claude|quality|light|glm|tight`; anything else exits 64).
- `CLAUDE_CODE_SESSION_ID` — exported by Claude Code to its tool processes; selects the
  session level file. An id outside `^[A-Za-z0-9_-]{1,128}$` counts as no session.
- `GLM_ORCHESTRATOR_MODEL`, `GLM_MODEL`, `GLM_FAST_MODEL` — force the matching model for this
  shell over `cc-router.json`; `worker --status` marks a forced value.
- `ORCH_AMY_PROJECT` — `1` in an Amy project (the orchestrator app sets it at pane launch): an
  interactive `worker` starts the main session on Sonnet at effort high at L0-L2 (at L3 the GPT session). `0`, unset
  or any other value keeps the per-level launch.
- `CC_GLM_PEAK_OK=1` — bypass the GLM peak-window refusal. Without it, a GLM-bound launch
  inside the Z.ai peak window (06:00-10:00 UTC = 14:00-18:00 UTC+8, 3x quota) is refused
  with exit 75 and one line is appended to the peak log. At saver level L2 a Claude writer or reviewer step parks the task behind the fallback card, and after the owner approves it runs `worker --fallback-ok` (see above); the GPT and reading-Haiku rungs run with no card. At L3 on a Claude main, the GPT fallbacks run without approval; with both GLM and GPT down the task parks with one info card per episode (`SAVER-L3-CLAUDE.md`). L1 has no GLM peak rule. At L0 the task runs on Claude.
- `CC_ROUTER_WORKER=1` — set by the shim on every Claude process it spawns from inside a
  Claude session, so the bajzi hooks can tell a spawned `glm -p` worker session from the
  interactive one (the GLM-WORKER block instead of a saver level).
- `CC_ROUTER_NOW` — freeze the clock for tests: the peak-window check reads this instead
  of the real time (any value `new Date()` accepts; a garbage value falls back to now).
- `CC_PEAK_LOG` — where peak refusals are appended (default
  `~/.claude/glm-peak-refusals.log`); the routing-violation counter reads the same file.
- `CC_CLAUDE_PREFIX_ARGS` — JSON array of args inserted before the real claude arguments.
  Test seam; inert when unset, and bad JSON or a non-array is ignored.
