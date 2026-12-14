---
name: implement
description: Implement one slice from runtime/slices/<id>.md and commit it. Use on "/bajzi:implement <id>", "implement slice <id>", or a plan step that names a slice file.
---

# /bajzi:implement <slice-id>

You orchestrate; the agent writes the code. `FC` = `node "${CLAUDE_PLUGIN_ROOT}/lib/findings-cli.js"` (repo root); the dispatch steps: `${CLAUDE_PLUGIN_ROOT}/skills/lib/dispatch.md` (read it once).

1. `FC check` — exit 4 = DEBT CAP HIT: print its output and STOP. The slice does not start until
   `/bajzi:debt --drain` brings the debt under the cap (D6). Any other non-zero exit: print, STOP.
2. `FC slice "<slice-id>"` — prints `agent:`, `tier:`, `files:`, `test:`. Exit 2 = a bad slice
   file or id (`docs/slice-format.md`; `debt` is reserved): print the error, STOP. The agent is this lookup, never your choice.
2a. `FC preflight "<slice-id>"` — print its output. Listed files are a decision, not a STOP: widen `files:` in the slice file
   (then re-run step 2) or proceed. Exit 2 is already caught by step 2.
3. `base=$(git rev-parse HEAD)`; no tracked file may be modified
   (`git status --porcelain --untracked-files=no` empty), else STOP.
   Parallel pair (the plan names a provider and a consumer slice with disjoint `files:`, the interface fixed in the plan): dispatch both
   from one message; then run steps 5-7 for the provider first, then the consumer; in steps 3 and 5 a modified path inside the other
   slice's `files:` (its `FC slice` output) is not a STOP and is never added.
4. Dispatch per dispatch.md, class `implement`, brief = the slice file verbatim, nothing else.
   A guard deny -> print the reason and its rule id, STOP; except `saver-guard:` (dispatch.md step 3: run it on GLM, or on GPT astra low for a real-programming Tier 2/3 slice). You never write the code yourself.
5. `SLICE <id> BLOCKED: ...` -> print it, STOP. `SLICE <id> DONE` -> every file in its list, and every
   path in `git status --porcelain --untracked-files=no`, must be in `files:`; else STOP, commit nothing.
6. Run the `test:` command, unless it is `test: skip` (the slice says `test: none`: print
   "no test", run nothing; the gate below still runs). Red -> STOP and report. Green or skip -> run `git diff --cached --name-only`: a staged path that is not one of this slice's own paths ->
   STOP and report "a peer has staged files: <paths>"; never unstage, stash or reset them. Else `git add -- <each listed file>`
   (never `-A`), `git commit -m "<slice-id>: implement" -- <the same paths>` (path-limited, so only the slice's paths are committed). The commit runs the bajzi gate where
   installed (`.githooks/pre-commit`); refused -> STOP and report. Never `--no-verify`.
7. `tip=$(git rev-parse HEAD)`; print `range: <base>..<tip>` (both full SHAs). Next: the sprint's next slice;
   after its last slice `FC sprint "<stem>"` (writes `runtime/slices/<stem>.md`, prints the sprint range), then
   `/bajzi:review <stem> <range>`. A lone slice outside a sprint: `/bajzi:review <slice-id> <base>..<tip>`.
