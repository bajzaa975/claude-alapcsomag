---
name: handoff
description: Save session state to runtime/handoff/<task>.md plus an opening prompt. Use on session close, running out of context, "handoff", "let's save where we are", "/clear is coming".
---

# HANDOFF — session handover

Write a full session handover NOW. One file PER TASK, not per project — several sessions run at
once and a single shared file means whoever closes out last silently destroys the others.

## At the context hard limit

If a `CTX-HARD ...` line is in your context, the guard now allows almost nothing, so use only this
branch (skip "Where the file goes", the directory step and the gitignore check; the app creates the
directory and ignores it):

- If the SessionStart note says to keep writing the loaded file, Write that file instead of the branch file.
- Otherwise, if CTX-HARD names `<root>/runtime/handoff/<slug>.md`, Write that path verbatim.
- Otherwise (no CTX-HARD line), run this ONE command,
  then slugify its output by the slug rule below (an empty output or a failure is `default`, never
  `git rev-parse --abbrev-ref`) and Write `runtime/handoff/<slug>.md`:

```bash
git symbolic-ref --quiet --short HEAD
```

- If a decision you made is not in the Brain yet, the one Bash call goes to this command instead of
  the slug one (the line already names the target; the guard allows it; single quotes, and no single
  quote inside the note; no flag, pipe or command added around it):

```bash
brain note '<one line, no single quote>'
```

- No mkdir, no pipe, no other Bash command. The structure and the peer check below still apply; skip
  any step that needs a refused tool. At most one Write and one Bash call (slug or brain note), then
  stop. Only if `handoff-guard` denies the named path and names this pane's own file, make one second
  Write to that file. Only if the owner must act, one `mcp__orch-bus__ask_owner` card is allowed too.

## Where the file goes

Default: `runtime/handoff/<slug>.md` (create the directory if missing). If the SessionStart note says to
keep writing the loaded file, use it instead, including for the Brain check and opening prompt.

`<slug>` is the sanitized current branch name. Derive it with EXACTLY this command — the
SessionStart hook (`hooks/handoff-load.sh`) derives it the same way, and if the two drift you will
write files the hook can never find:

```bash
b=$(git symbolic-ref --quiet --short HEAD 2>/dev/null || printf '')
if [ -z "$b" ]; then slug=default; else
  slug=$(printf '%s' "$b" | tr '[:upper:]' '[:lower:]' \
    | sed -e 's/[^a-z0-9._-]/-/g' -e 's/--*/-/g' -e 's/^-*//' -e 's/-*$//' \
    | cut -c1-60 | sed -e 's/-*$//')
  [ -z "$slug" ] && slug=default
fi
echo "$slug"
```

Not a repo, detached HEAD, git missing, or the "dubious ownership" error on a root-owned repo —
all of them give `default`. That is correct, do not try to work around it with sudo.

**Migration:** If the SessionStart note says to keep writing the loaded file, leave
`runtime/HANDOFF.md` where it is. Otherwise, if it exists, MOVE it to `runtime/handoff/<slug>.md`
as part of this write — `git mv` if it is tracked, otherwise `mv`.

Write topic notes (`runtime/handoff/<topic>.md`) BEFORE the handoff and list every note it relies on.

**Directory and gitignore (first write):** handovers are session scratch and must never be
committed. Before writing, run exactly this from the repo root. It creates the directory, and adds
the ignore rule only inside a git work tree and only when git does not already ignore the path:

```bash
mkdir -p runtime/handoff
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git check-ignore -q runtime/handoff/probe.md || printf '\nruntime/handoff/\n' >> .gitignore
fi
```

## Do not overwrite a live peer

Keep `# HANDOFF` at the start of the first line. Never overwrite a file without that header as a handoff.

Where the bajzi hooks are installed, a PreToolUse guard (`handoff-guard`) enforces this on every
Write/Edit/MultiEdit of a `runtime/handoff/*.md` file. It records the writer in
`runtime/handoff/.owners/<file>.json` (session id, pane id, time; already inside the ignored
`runtime/handoff/`, never write it yourself). Your own session, or any session in the same
orchestrator pane (the pane survives `/clear`, the session id does not), always writes. Another
session's file is overwritten without a question when that session has ended or has been silent for
24 hours. `runtime/handoff/night-latest.md` is exempt; any other `night-*.md` is exempt only for a
night-run story session (the runner sets `BAJZI_NIGHT_STORY=1` on its launch), so a session on a
night-named branch is guarded like any other.

On denial with `ORCH_PANE_ID` set, write this pane's own handoff loaded at session start, else
`runtime/handoff/<ORCH_PANE_ID>.md` if the guard names it. No owner question needed. If the branch file is
missing, unowned or another pane's, SessionStart prefers this pane's newest `# HANDOFF` file
under 24 hours old by `.owners` timestamp, ahead of the legacy file or siblings.
Without a pane or a safe alternative, STOP: show the owner the deny text and ask. Delete the sidecar
only when the owner confirms that session is dead.

Without hooks (the Cowork build ships skills only) check by hand before writing: if the target file
already exists, read its `Owner-session:` line. Same session as yours: overwrite, no question.
**Different** session AND the file is **under 2 hours old**: STOP. Show the user its `Owner-session`
and `Updated` values and ask whether to overwrite, merge, or write elsewhere; do not decide this
alone. Different session but older than 2 hours: overwrite, and say so in your closing report.

## Structure

Terse, EXACTLY this structure:

```markdown
# HANDOFF — session continuation
Updated: <today's date, time> · Task: <the session's goal in one sentence>
Owner-session: <this session's name and ref, e.g. session-96 [b69cb7]>
## Where we are
## In flight
## Done
## NEXT STEP (exactly, start with this)
## Pending decisions
## Decisions / pitfalls
## Affected files (paths)
## SUGGESTED OPENING PROMPT
```

The `## Where we are` … `## Affected files` part must be at most ~40 lines; if that conflicts with `## In flight`, In flight wins and the rest shrinks (say so in one line). `## Pending decisions` lists the decisions made since the last decision-log commit, one line each. Rewrite the file (it is untracked) after every slice commit, every review verdict, when a hook reports the context limit and before any stop or park.

**Never write a token, key, password or other secret into a handover** — name where it lives
instead (e.g. "the Z.ai key in the env file"). The handover is re-injected every session and
`runtime/` is never secret-scanned.

## In flight (background agents and workflows)

At the context hard limit hand off at once; do not wait for background agents or workflows (they
carry across `/clear`). `## In flight` holds one entry per running agent/workflow, or the single
line `In flight: none`. Entries may be terse, one line per field. Every field is required (H1):

- id, kind, launch time (UTC), one-line goal
- worktree or branch, and the paths it may write
- `RESULT_FILE` path and the done check (its first line plus one command)
- agent transcript path: the old session's `<session transcript path without .jsonl>/subagents/agent-<id>.jsonl`
- next action when done, and the relaunch prompt

**Result file (H2)** — every background launch prompt carries a `RESULT_FILE: runtime/results/<name>.md` line, and the
agent writes that file (a read-only agent returns the report instead and the receiving session saves it; at the hard limit it copies nothing, so list that agent here as pending): line 1 `DONE` or `FAILED`, then files changed, tests run with results, and
the commit hash or "uncommitted".

**Resume (H3), step 1 of the next session, per In flight entry:**
- `RESULT_FILE` says DONE: run `git status`, `git diff --stat` and the targeted tests, then collect by reading `RESULT_FILE` (if needed the old agent output/transcript file); never call TaskOutput, the CLI has none and agent notifications land in the new transcript.
- Missing: wait, polling at most every 5 min.
- Missing AND no write to the agent transcript for 20 min: lost, relaunch from the goal.
  Never relaunch earlier (two writers in one tree).

Put this as step 1 in the opening prompt's numbered steps whenever anything is in flight.

## Brain note check (before writing the file)

Before the file is overwritten, run `node <skill dir>/brain-note-check.js runtime/handoff/<actual-file>.md`
(`<skill dir>` = the folder of this SKILL.md). If it printed `BRAIN-NOTE: none since last handoff`
AND the handoff you are about to write has an entry under `## Pending decisions`, first run
`brain note "<decision>"` for 1-3 of those decisions not yet in the Brain (English, one line, no
secrets). At the context hard limit do not run the script (the guard refuses it): use the brain note
command of the at-hard branch above. If the script or `brain` is unavailable or the call is refused
(e.g. the context guard's token-limit block), skip this step silently; it must never stop the handoff.
Same in `--quiet` mode, with no extra chat output.

## The SUGGESTED OPENING PROMPT section — mandatory rules

The `## SUGGESTED OPENING PROMPT` section must contain **exactly one triple-backtick code block**,
holding a ready, pasteable prompt for the next session. The plugin's `SessionStart` hook
(`hooks/handoff-load.sh`) reads the text **out of this code block** and prints it to the user after
`/clear` — so the format is fixed, do not deviate from it.

The prompt must work as a standalone instruction, and must contain:
- what we are continuing (one sentence), and the actual handoff path for details;
- **the decisions already made, each attributed** ("the owner decided X on <date>, source: <card, message or commit>"; Amy's: "Amy decided ..."), with the note NOT to ask about them again; a decision you cannot source is written "unverified: X";
- the concrete next steps, numbered;
- the important pitfalls, if a wrong first step could cause damage;
- if the work requires sub-agents, that too.

Write it as a plain, pasteable instruction to the next session ("We are continuing the…", "Next: …"), never in the owner's voice: no "I decided", "until I say go" or other first-person owner words. The SessionStart hook prints it under a MODEL-WRITTEN label.

If the argument starts with `In flight must list` (the app's autoclear rerun), it is not a note: put each
task id it names under `## In flight` with what it does and what to do when it reports, and do not
echo the instruction into the prompt. Otherwise, if you received an argument / extra note from the
user, build it into the prompt. The flag `--quiet` is not such a note: strip it first and do not
build it into the prompt.

## After writing the file

**Plain mode (no `--quiet` argument):** also print **the suggested prompt itself** into the chat,
in a code block, so the user sees it right away and can copy it. Close with one short sentence.
In an orchestrator app pane, say only that the HANDOFF is done. Only outside the app, add that
`/clear` can come now. The chat prompt is printed ONLY in plain mode.

If `runtime/handoff/` holds files older than 30 days, mention them in one line so the user can
clear them out. Do NOT delete anything yourself.

**Quiet mode (`--quiet` argument):** for an idle-save that types the command into a pane with no `/clear`
after it. Do everything above exactly as in plain mode (same slug, same directory step, same
peer-overwrite check, same structure, and the file still holds the `## SUGGESTED OPENING PROMPT`
section with exactly one code block). Only the chat output differs: exactly ONE line, and nothing
else (no code block, no `/clear` sentence, no stale-files line):

`Handoff saved: runtime/handoff/<slug>.md`

Use the actual filename instead of `<slug>.md` for a pane handoff. Never fully silent. On denial follow the peer rule above.
If the guard let a different session's handover through (its owner had ended or been silent for 24 hours), or,
without hooks, that handover is older than 2 hours, keep the
one line and append the notice to it:
`Handoff saved: runtime/handoff/<slug>.md (replaced an older handover from <its Owner-session>)`. If nothing but the
`Updated:` line would change, you may just bump `Updated:`.

Do nothing else.

## Environment differences

- **Claude Code:** the plugin's SessionStart hook automatically loads the handover for the current
  task after `/clear`, `/compact` and `resume`, and prints the suggested prompt. Automatically
  prefilling the input field is not supported — the prompt appears in copyable form.
  Without a branch or recent own file the hook checks the legacy path, then
  loads a lone recent sibling with a warning or lists the alternatives.
- **Cowork:** if hooks are not enabled, the file is still produced; at the start of a new
  conversation the user pastes the suggested prompt, or asks Claude to read
  `runtime/handoff/<slug>.md`.
