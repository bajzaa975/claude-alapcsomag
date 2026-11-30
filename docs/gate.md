# bajzi pre-commit gate

Source `bajzi/gate/pre-commit.js` (Node, no dependencies). `/bajzi:project-setup` copies it
verbatim to `<repo>/.githooks/pre-commit` when the repo's `.claude/project-profile.json` has a
`gate` key. Edit the source, never the copy; `project-setup --check` reports a differing copy as
`DRIFT gate .githooks/pre-commit`.

## What runs

| Tool | Scope | Needed when | Effect |
|---|---|---|---|
| `gitleaks protect --staged --redact --no-banner` | staged diff | always (if in `tools`) | exit 1 = block; other non-zero = tool error |
| `ruff check -- <staged .py>` | staged files | a `pyproject.toml` owns the file | exit 1 = block; other non-zero = tool error |
| `eslint -- <staged .js/.jsx/.ts/.tsx>` | staged files | a `package.json` owns the file | exit 1 = block; other non-zero = tool error |
| `pyright --outputjson` | project-wide, per `pyproject.toml` dir | that dir exists | `summary.errorCount` summed; block if > baseline `pyright` |
| `tsc --noEmit --pretty false` | project-wide, per `package.json` dir that also has `tsconfig.json` | that dir exists | located `file(l,c): error TSnnnn:` lines summed; block if > baseline `tsc`; any `error TS` line without a location (a config/global error such as TS5058) = tool error |

- **Project dirs** are the repo root and its immediate subdirectories (not dot-dirs, not
  `node_modules`) holding the marker file. A staged file belongs to the deepest one containing it;
  the tool runs with that dir as cwd and dir-relative paths. A file no project owns is not linted;
  the hook names it (`gate: ruff: not linted, no pyproject.toml dir owns: ...`).
- **Tool lookup**: `<dir>/node_modules/.bin`, `<dir>/.venv/Scripts` (Windows) or `.venv/bin`, then
  `PATH`. `.cmd`/`.bat` shims run through the shell with every token quoted.
- **Absent stack** (no marker file) = skipped with one log line per tool (`gate: <tool> skipped (no
  <marker> ...)`), never a block. **Needed but missing** =
  exit 2 with the install line (`HINTS` in the source; `manifest.json` `gate_tools` carries the
  same lines, asserted by the test).
- **Ratchet skip**: pyright and tsc start only when the commit's change set holds a path that tool
  checks; otherwise the gate logs `gate: <tool> skipped (no staged file it checks)` and leaves that
  tool's baseline entry untouched. The change set is every staged path of every status (added,
  copied, modified, renamed, type-changed, deleted), both sides of a rename. Triggers, matched
  case-insensitively at any depth: pyright = `*.py`, `*.pyi`, `pyproject.toml`, `pyrightconfig.json`;
  tsc = `*.js *.jsx *.ts *.tsx *.mjs *.cjs *.mts *.cts`, `package.json`, `tsconfig*.json`; both = the
  baseline file or `.claude/project-profile.json`. The decision is per tool: one trigger runs the tool
  in every project dir, so its summed count is compared against the whole baseline count. A
  ratchet-down rewrite merges only the tools that ran. `--init` always runs the full scope.
- **Ratchet**: a count equal to the baseline passes; above blocks; below rewrites the baseline
  (other keys kept) and `git add`s it, so the improvement lands in the same commit. The rewrite
  happens only when nothing else blocked. A missing/unreadable baseline, or one without the key
  for a tool in scope, is exit 2 ("run --init").
- **Pathspec commits** (`git commit -- <paths>`) run the hook on a temporary index
  (`GIT_INDEX_FILE` is neither `.git/index` nor `.git/index.lock`). A `git add` there would commit
  the rewrite but leave the old baseline staged in the real index, so the hook skips the rewrite,
  prints `baseline rewrite deferred`, and passes; the next normal commit ratchets.
- A non-zero ratchet run with no readable count (unparsable JSON, `tsc` with no located
  `error TS` line) is a tool error, never a pass.
- **Partial staging**: a staged `.py`/`.js`/`.jsx`/`.ts`/`.tsx` file that also has unstaged changes
  is exit 2 naming the file (ruff/eslint read the working tree, so the staged content would go
  unjudged). Stage or stash the rest, then commit.
- **Output**: agents and night sessions commit through the hook, so its stderr lands in model
  context. A passing tool prints nothing of its own; each ratchet tool prints one count line
  (`gate: pyright 635 <= 635`). A blocking or failing lint/gitleaks run prints the last 40 lines of
  its output; a count-up prints the count line plus the first 40 counted errors (`file:line:
  message`). pyright's JSON and tsc's raw output are never echoed.

## Exit codes

`0` clean, `1` blocked, `2` tool error or a needed tool missing (also blocks). The task-file guard (staged paths must match the globs in `<git-dir>/bajzi-task-files.json`; it fails open without a valid file (a missing or non-string `task_id`, `issue`, `branch` or `files` is invalid), on a branch mismatch or on a detached HEAD) runs first and refuses with `1` before any tool runs. Then all tools run, the
worst result wins. Callers read the exit code only, never the console text (the RTK lesson).

## Configuration (`.claude/project-profile.json`)

```json
{ "gate": { "tools": ["gitleaks", "ruff", "eslint", "pyright", "tsc"], "baseline": ".gate-baseline.json" } }
```

`tools` narrows the set (non-empty, distinct, from the five); `baseline` is repo-relative. With no
`gate` key the hook runs all five with the default baseline. An unreadable profile is exit 2.

## Install and init (once per repo)

1. `git config core.hooksPath .githooks` (project-setup refuses without it).
2. Add `gate` to the profile, run `/bajzi:project-setup`. It refuses to overwrite a
   `.githooks/pre-commit` that is not the bajzi gate (marker `bajzi:gate`); move that one away.
3. `node .githooks/pre-commit --init` writes the baseline from today's counts. Commit it with the
   hook, staged executable: `git add --chmod=+x -- .githooks/pre-commit` (a plain Windows
   `git add` stages mode 100644, and Linux/mac checkouts then skip the hook). Once the hook is
   tracked, `/bajzi:project-setup` sets the index mode itself (`git update-index --chmod=+x`), and
   `--check` reports a 100644 entry as `DRIFT gate-mode .githooks/pre-commit`.

## Limits

- It lints the working-tree copy of each staged file, which is why a partially staged lint file
  is refused (exit 2) rather than judged.
- It is a discipline gate, not a security boundary: `git commit --no-verify`, a profile edit or a
  baseline edit bypasses it. The skills never pass `--no-verify`.
- Windows: the hook's `#!/usr/bin/env node` needs Git's `usr/bin` on the hook's PATH, which a
  normal Git for Windows install (the `cmd/` wrapper, or Git Bash) provides.

## Pre-push hosting guard

Source `bajzi/gate/pre-push.js` (Node, no dependencies, marker `bajzi:pre-push`), installed as
`.githooks/pre-push`. It refuses every push to a GitHub host unless the repo's committed
`.claude/project-profile.json` (read with `git show HEAD:...`; a working-tree edit does not count) says `"hosting": "github"` (exact, lowercase). With that value it
exits 0 at once; otherwise every candidate url must be proven non-GitHub.

- **Candidates** (all checked): the url git passed, its `git ls-remote --get-url` form
  (`url.*.insteadOf` applied), and, for a named remote, every `git remote get-url --push --all`
  url (`pushInsteadOf` applied).
- **Host**: `scheme://[user@]host[:port]/...` (`file` = local; `http`, `https`, `git` = host;
  `ssh`, `git+ssh`, `ssh+git` = ssh), scp-like `[user@]host:path` = ssh, a drive path (`X:/`, `X:\`;
  on Windows only, elsewhere it is scp-like ssh to host `X`) or other path = local. An ssh host is
  resolved with `<ssh> -G <host>` run through `sh` the way git runs it, where `<ssh>` is git's own
  ssh command: `GIT_SSH_COMMAND`, else `core.sshCommand`, else `$GIT_SSH`, else `ssh` (catches
  ssh-config aliases, including a `-F <file>` config, that point at github.com; an ssh that rejects
  `-G`, such as plink, fails closed). GitHub = `github.com` or any `*.github.com`, case-insensitive, trailing dot ignored.
- **Fails closed** (refused as "cannot verify"): no or empty url, a remote-helper url
  (`<transport>::<address>`), an unknown scheme, an empty host, `ssh -G` failing or printing no
  hostname, a failing `git ls-remote --get-url` / `git config` / `git remote get-url`, an internal error.
  A missing, uncommitted or unreadable HEAD profile counts as missing.
  A missing or invalid profile counts as not `"github"`.
- **Output** (stdout, exit 1): `bajzi pre-push: REFUSED: <url> is GitHub (<host>); ...` or
  `bajzi pre-push: REFUSED: cannot verify the host of <url> (<reason>); ...`. An allowed push
  prints nothing.
- **Limits**: `git push --no-verify` bypasses it, and a fresh clone runs no hook until
  `git config core.hooksPath .githooks` is set.
