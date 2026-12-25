## Token budget (all projects)
1. **Context limit = tokens, never percent:** the bajzi hooks measure the context and report it in tokens.
   A run brief or prompt that sets its own context thresholds (night-run) takes precedence.
   Otherwise, never estimate usage yourself. Take on no new scope once a hook reports the limit
   (`[bajzi:ctx-warn-40]`, `CTX-SOFT` or `CTX-HARD`). If no hook can report the limit, treat the
   client's low-context or auto-compaction notice as the limit.
2. **Use sub-agents:** repo exploration, multi-file reads and test/lint runs go into a sub-agent
   (Agent/Task tool); only a terse result reaches the main thread, never raw output.
3. **Files longer than ~300 lines stay out of the main thread** — use a sub-agent, or
   `rtk read -l aggressive`.
4. **Reference paths instead of pasting;** a project CLAUDE.md stays under 200 lines, details live
   in docs files.
5. **One task = one focused session;** exit the session at the end of the task (`/exit`).
- **Workflow tool: advise first, cap always.** Before a plan's execution, a review, an audit, a sweep or
  research, and whenever a workflow is asked for, give ONE line: `Workflow: recommended | not worth it --
  <reason> -- ~<n> agents, ~<tokens> est. (<unit>)`, unit = out or total. Sequential or same-file work never runs as a workflow. A running
  workflow has a hard token ceiling in its script, stays under 10 agents, verifies Critical findings only,
  and never replaces the `/bajzi:review` loop. Details:
  `~/.claude/plugins/marketplaces/bajzi-plugins/docs/workflow-budget.md`.

## Context guard + handoff (all projects)
- After every slice commit, every review verdict, at the context limit and before any stop or park, rewrite
  the branch handoff file (untracked; it has a `## Pending decisions` section; the decision log is committed
  ONCE per sprint): `runtime/handoff/<slug>.md`, where `/bajzi:handoff` derives
  `<slug>` from the current branch (`handoff-load.sh` resolves the same name). Keep it to at most
  40 lines: where we are, what is done, the exact next step, decisions and pitfalls, affected file
  paths. Create the directory if it does not exist. The `/bajzi:handoff` skill does this.
- At the context limit (see Token budget), do not start a new subtask: finish the current step and finalize
  the handoff file. In an orchestrator app pane, stop there: the app runs `/clear` itself, so never ask the
  user for it. Outside the app, tell the user once that the handoff is saved and `/clear` can come.
- After `/clear` or compact, the `bajzi` plugin's SessionStart hook loads the handoff file; continue from
  there and do not re-read the whole repo.

## RTK — command output compression (only if installed)
- `rtk pytest` · `rtk ruff check` · `rtk err npm run build` · `rtk git status|log|diff` ·
  `rtk read <f>` · `rtk grep "p" .` · `rtk ls .` · `rtk find "*.py" .` · `rtk test <command>`
- Never run through rtk: deploy/release, ssh/scp, secret handling, DB migrations, state-changing
  git. If rtk is missing, everything runs raw; rtk is never a prerequisite.
- Under `sudo` use the full path (`/usr/bin/git`), otherwise you get "rtk: command not found".

## MCP hygiene
- For batch or automated runs: `claude --strict-mcp-config --mcp-config .mcp.json`.
- Review: use a code-graph MCP (graph build, then review context for the blast-radius files only).
- Symbol navigation: `find_symbol` / `get_function_source` instead of reading whole files.

## Methodology (all projects)
- Project size (XS/S/M/L), methodology (gsd/superpowers/none) and GitHub-or-local (decided by data
  sensitivity) are explained in `~/.claude/plugins/marketplaces/bajzi-plugins/docs/methodology-guide.md`.
- The start assessment (size + hosting) runs in `/bajzi:project-setup`; when unsure, hosting is `local`.
- **Project-sized design: grill it before calling it ready.** When brainstorming sizes the work as a project (a written
  design), run `bajzi:grilling` on it automatically, unasked, before reporting it ready or asking for approval; round
  questions go through `ask_owner` where available. Decisions go to the spec's `## Decisions` section plus the `Grilled:` header line. That grilling is the one batch of HOW questions. Quick tasks and
  small changes are never grilled. Details:
  `~/.claude/plugins/marketplaces/bajzi-plugins/docs/design-grilling.md`.
