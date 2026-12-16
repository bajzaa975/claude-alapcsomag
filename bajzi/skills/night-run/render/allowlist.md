- at L0: edit the session prompt template for the NEXT stories (log the diff), relaunch the runner from
  the launch line minus finished stories, `claude -p --resume <id>` a session that exited cleanly without
  its RESULT line (one time, 10 min cap), kill a session older than 45 min that is provably stuck.
- at L2/L3: read-only plus messaging; a guard-file edit would park the sprint.
- always: when the tree has tracked changes and no story session is running, FIRST, list the paths in
  both `git diff --cached --name-only` and `git diff --name-only` (staged content the worktree no longer
  holds); if any, leave the tree as it is and ESCALATE naming them. Else run `mkdir -p
  runtime/handoff` (`--output` never creates folders), then save them with `git diff HEAD --binary
  --output=runtime/handoff/night-watch-orphan-<YYYYMMDD-HHMMSS>.patch`; restore the tree
  (`git restore --source=HEAD --staged --worktree -- :/`) only when the facts line says `live sessions in base: 0`
  AND, right before restoring, `node <plugin root>/lib/live-sessions.js <BASE> --exclude-file <night dir>/tick-sids`
  exits 0 (the facts name the plugin root and the tick sids file; never restore on exit 2), and only after
  the patch is non-empty and `git apply --check -R <patch>` passes; otherwise save the patch as above, leave the tree as it is, and ESCALATE naming the live sessions; log the recover command `git apply --index <patch>`; if any step fails,
  leave the tree as it is and ESCALATE; never stash, reset, checkout, push or touch main.
- never: runner scripts, hooks, settings, `.git/**`, review-queue ledger, a session under 45 min.
