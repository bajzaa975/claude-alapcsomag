# Slice format

The contract between `/bajzi:implement` and the `implementer`/`implementer-risk` agents.
`/bajzi:implement` parses the file with `bajzi/lib/findings-cli.js slice <id>`.

## Slice file

One file per slice: `runtime/slices/<slice-id>.md`. The id is the filename without `.md`, and must match `^[a-z0-9][a-z0-9-]{0,63}$` (`findings-cli.js` refuses any other: ids become paths and commit messages). `debt` is reserved
for the debt drain (`debt.md`, `debt-r2.md`) and refused as a slice id.

```
# Slice · cart-coupon
tier: 2
files: cart.js, cart.test.js
acceptance: applyCoupon caps the discount at 50% of the total, for any input percent
test: node --test
```

- Title: `# Slice · <slice-id>`, matching the filename.
- Fields, one per line (`key: value`); all mandatory except `changes` and `lifecycle`:
  - `tier`: `1`, `2` or `3` (see the change map in `docs/bajzi-package-spec.md` §2; Tier 1 = locks, concurrency, quotas,
    auth, money, migrations, destructive scripts; file count alone is not Tier 1).
  - `files`: comma-separated paths the agent may touch — the ownership boundary: the agent edits
    exactly these, in any directory (`docs/**` included, so a Tier-3 docs slice goes through the
    agent too), and never `runtime/**`, guard files, hooks, settings or `.githooks/**`.
    Anything else needed is a `BLOCKED`.
  - `acceptance`: what must be true when the slice is done, in plain language.
  - `changes` (optional): comma-separated literals the slice renames or removes. `findings-cli.js preflight` lists tracked files
    outside `files:` that still contain them (`git grep -w -F`; report only: widen `files:` or proceed). `none` = no field, like `test: none`.
  - `lifecycle` (optional, repeatable; one line per new piece of state, or `lifecycle: none`):
    `lifecycle: <state> @ <db|process|browser|file>: restart=<..>; eviction=<..>; switch=<..>; failed-send=<..>; repeat-send=<..>; second-block=<..>; rollover=<..>`.
    `findings-cli.js` reads each line (trimmed) as a list; `none` = empty list, no line = absent. `findings-cli.js preflight` prints
    `preflight: no lifecycle: field (M/L slice)` for a tier 1/2 slice without one when the project size (`.claude/project-profile.json`) is M or L (report only).
  - `test`: the command that proves it (`none` only for slices with nothing to test).
    `findings-cli.js slice` prints `none` as `test: skip`: /bajzi:implement and /bajzi:fix then run
    no test (the bajzi gate still runs on the commit).

## Dispatch (`/bajzi:implement`)

At L0 (`worker --level 0`) `tier: 1` dispatches `implementer-risk` (sonnet, effort high, failing test per changed branch); `tier: 2` or `3` dispatches `implementer`
(sonnet, normally medium).

Mechanical Tier 2/3 work (docs, rename, config, a located one-file fix, small wiring or test-only edits), implementation or fix:
- L0: Sonnet low -> Sonnet medium after failure, then the existing ladder.
- L1: GPT Sol low -> Sol high -> real programming (Astra low).
- L2 and L3 (Claude or GPT main): GLM Flash high -> after 2 failed test rounds GPT Sol high -> real programming (Astra low).
- Flash unavailable, at peak or at quota: GPT Sol low -> Sol high -> real programming (Astra low).

Advance after each failed Sol attempt. When unclear, choose real programming. Fixes stay in the writer's family unless provider overrides apply.

At L1 Quality the same slice text runs through `gpt -p`: Astra low for regular work (medium after failure), Astra high for Tier 1 or critical work. With GPT off, L1 uses GLM per `SAVER-USE.md`. At L2/L3 the active saver table chooses `glm -p` or `gpt -p`. The saver guard refuses Claude writers at L1-L3 (dispatch.md step 3). The skill passes only the slice spec — not surrounding context — so the
Tier-1 rule is a lookup against the file, never something the orchestrator has to remember.

## Sprint file

`findings-cli.js sprint <stem>` writes `runtime/slices/<stem>.md` from the `<stem>-t<N>.md` slices of one plan: generated, never hand-written.

```
# Slice · <stem>
generated: FC sprint from <id>, <id>
tier: <lowest tier>
files: <union of files>
acceptance: <id>: <acceptance>; <id>: <acceptance>
test: <slice commands, none/skip dropped, whole-string duplicates removed; when more than one remains each runs in its own subshell "( <cmd> )", joined " && "; or none>
```

`/bajzi:review` and `/bajzi:fix` take `<stem>` as the slice id; the command also prints the sprint `range: <base>..<tip>`.

## Plan -> slices

A session turns an approved plan file into slices by this rule (no script):

- One slice per plan task (`### Task N` heading).
- id `<plan-stem>-t<N>`, lowercase, inside the id regex; truncate the stem so the id fits 64 chars.
- `tier` 1 when the task touches locks, concurrency, quotas, auth, money, migrations or
  destructive scripts, else 2 (docs-only task: 3).
- `files` = the task's Files list (create/modify/test).
- `acceptance` = the task's expected result / goal line.
- `test` = the task's test command (`none` when it has none).
- `changes` = the identifiers or strings the task renames or removes (kinds, constants, flags, function names), when it has any; omit otherwise.
- Two tasks touching the same file run sequentially, never in parallel.
- A consumer task runs in parallel with its provider task when the plan fixes the interface it consumes (disjoint files, same tree); the provider is committed first (a pre-commit gate that checks the whole tree sees both).
- A task without a Files list is BLOCKED.
- Each closed task gets its checkbox ticked in the plan file.

## Agent report

This is the one canonical report format; the agent bodies (`bajzi/agents/implementer*.md`) and
`bajzi/tests/agents/contract-implementer.test.js` follow it. The agent's final message ENDS
with exactly one of:

```
SLICE <slice-id> DONE
<file>
<file>
```
```
SLICE <slice-id> BLOCKED: <one line>
```

`DONE` lists every file the agent changed, one bare path per line, after the status line, and
nothing follows the list. `BLOCKED` is the last line and carries no file list — the caller stops
and reports the block to the owner. Anything before the `SLICE` line (the last lines of the test
run, as evidence) is not part of the report; the caller reads from the `SLICE` line on.
