---
name: setup
description: Set up a machine per the manifest, or check drift. Use on a new machine, when tidying an installation ("set up this machine", "clean out the plugins", "make it like my other machine"), or with --check ("is this machine in sync", "setup --check").
---

# Machine setup per the manifest

The desired state **is in `manifest.json`, in this directory**. READ IT FIRST, and take
everything from there — not from this description, and not from your memory. If the manifest and
this file contradict each other, the manifest wins.

Work phase by phase, with a one-line status at the end of each phase. On Windows `~/.claude` is
`C:\Users\<user>\.claude`.

## `--check`: report drift, change nothing

If the user invoked `/bajzi:setup --check` (or asked only whether the machine is in sync), run
exactly this and nothing else:

```
node "${CLAUDE_PLUGIN_ROOT}/skills/setup/check.js"
```

Print its output verbatim. Exit 0 = `setup --check: clean`. Exit 1 = one `DRIFT <id> <detail>`
line per item. Exit 2 = the manifest could not be read. Fix nothing in this mode; offer a full
`/bajzi:setup` run when there is drift.

The check also runs the Claude CLI's own health (the interactive `/status` cannot run headless):
`claude doctor` (without "No installation issues found" -> `DRIFT cli-doctor <first non-empty output line, or exit <n> when empty>`)
and `claude plugin validate --json` for `~/.claude` and every installed plugin path (a component
with errors -> `DRIFT component-invalid <file>: <first error>`; unusable output ->
`DRIFT component-validate-failed <dir>`; warnings ignored). No `claude` on PATH, a spawn error or a
timeout prints `note: claude CLI check skipped (<reason>)` and is not drift. `BAJZI_SETUP_NO_CLI=1`
skips this part.

## Blocklist

**Never touch** the paths listed in the manifest's `deletion_blocklist` array, not even
when the task is "cleanup". These do not come back after deletion: logout, session
history, memory. If you are unsure about a file: do NOT delete it, put it in the report as "manual".

## PHASE A — Backup (start with this, skipping is forbidden)

```
tar -czf ~/claude-backup-$(date +%Y%m%d-%H%M).tgz -C ~ \
  --exclude='.claude/plugins/cache' --exclude='.claude/shell-snapshots' \
  --exclude='.claude/file-history' --exclude='.claude/paste-cache' .claude
```

Print the backup's path and size. On native Windows, if there is no `tar`: copy the directory
as `~/.claude-backup-<date>`, and report this.

## PHASE B — Inventory, BEFORE deleting anything

Collect and print terse: `claude plugin list`, `claude plugin marketplace list`, `claude mcp list`,
the contents of `~/.claude/{skills,commands,agents,hooks}`, the
hooks/statusLine/enabledPlugins/permissions/skillOverrides blocks of `settings.json`, and the
output of `node "${CLAUDE_PLUGIN_ROOT}/skills/setup/check.js"`.

Mark every item: **NEEDED** (present in the manifest, or a plugin/marketplace of a marketplace listed
in `addon_marketplaces`: NEEDED (add-on)) or **TO DELETE**. Mark separately the ones on
the manifest's `deliberately_skipped` list — those are not missing by accident. Every `leftover`
line of the check output is **TO MOVE** (PHASE C step 6); every `leftover-setting` line is
**TO REMOVE** (PHASE C step 4).

## PHASE C — Cleanup

**Gate for steps 1 and 2:** if the check output has a `bajzi-config` line, or a
`reviewer-models-invalid` line saying config.json is not valid JSON, the add-on list could not be
read: steps 1 and 2 uninstall and remove NOTHING; report that the add-on list could not be read
(this phase runs before PHASE D step 11, which cannot repair it in time).

1. **Foreign plugins:** `claude plugin uninstall <id>` for EXACTLY the `plugin-extra` lines of the
   check output (it already excludes add-ons), not a list you re-derive from the manifest.
   **Never delete by hand** under `~/.claude/plugins/` — `installed_plugins.json`
   would become inconsistent. Use only the CLI.
2. **Foreign marketplaces:** `claude plugin marketplace remove <name>` for EXACTLY the
   `marketplace-extra` lines of the check output.
3. **Non-plugin skills/commands/agents:** under `~/.claude/{skills,commands,agents}`
   everything is to be deleted that was not installed by a plugin. **Pay special
   attention** to the names `autopilot`, `handoff` and to `hooks/handoff-load.sh`: these
   are replaced by the `bajzi` plugin, both would load as duplicates. Before deleting, list what
   you are going to delete.
4. **settings.json:** remove the orphan hooks (pointing at non-existent scripts), the
   SessionStart entry calling `handoff-load.sh` (the plugin brings it), the `skillOverrides`
   lines pointing at a deleted plugin, and every hook command or `permissions.allow` entry that
   contains one of the manifest's `forbidden_leftovers.settings_substrings`. The status line entry is
   the exception: PHASE D step 9 replaces it. Back up first: `settings.json.bak-<date>`.
5. **Known leftovers:** based on the manifest's `known_leftovers` list. These are large,
   orphaned data directories — the list also contains the evidence of which tool they belong to.
6. **Forbidden leftovers (GSD is retired, `gsd.status`):** list every path the check reported as
   `leftover`. Only after the user confirms IN THIS CHAT, MOVE (never delete) them to
   `~/claude-backup-leftovers-<date>/`, keeping each path relative to `~`. Without that
   confirmation leave them and put them in the "manual" list.

## PHASE D — Installation

1. Check: `claude --version`, `node -v` (must be >= 18: the status line and the guards are node),
   and whether `bash` is on the PATH. **On Windows there is no bash without Git for Windows**, and
   the shell hooks silently do not run — report this.
2. The manifest's `marketplaces` list (each entry has a `name`, the id suffix after `@`, and a `source`): below Claude Code 2.1.292 register every
   missing one with `claude plugin marketplace add <source>`; on 2.1.292+ step 3's `install --marketplace` registers it.
3. The manifest's `plugins` list:
   - **entry with `pinned`:** already installed: NEVER `claude plugin update`; read the installed version from the `Version:` line of `claude plugin list` (not `claude plugin details`, which shows the marketplace's latest). Installed version == `pinned`: report "pinned at <version>, not updated". Installed version != `pinned`: report "pinned at <version>, installed <installed>: MISMATCH, roll back by hand to <version>", never "not updated".
     Not installed: do NOT install (the CLI has no version pin, an install would take the latest release); report "pinned, install by hand at <version>"
   - not yet installed (no `pinned`): `claude plugin install <id>`; marketplace missing and `claude --version` >= 2.1.292:
     `claude plugin install <id> --marketplace <source of the entry whose name equals the id's @suffix>`; below 2.1.292: `marketplace add <source>` first, then `install <id>`
   - **already installed (no `pinned`): `claude plugin update <name>`** — setup does not only install, it also
     brings things up to date. The update takes effect at the next session start.
   After each item `claude plugin details <name>` — put the token cost into the report.

   **NEVER RE-ENABLE A DELIBERATELY DISABLED PLUGIN.** If `claude plugin list`
   says a plugin is `disabled`, leave it that way, and write in the report that it stayed disabled.
   This skill does NOT use the `claude plugin enable` command. If the manifest's entry has a
   `windows` field and you are running on this platform, read it and follow it — that is where it is
   written which plugin is known to be problematic and what to do.
4. **GSD:** never install it (`gsd.default_install` is `false`, `gsd.status` says retired).
5. **Global rules:** per the manifest's `global_rules` field.
6. **settings.json merge:** the manifest's `settings_merge` object, then the optional machine-local
   overlay `~/.claude/bajzi/settings-local.json` (same shape; strip a UTF-8 BOM; unparseable = report
   it and skip the overlay). Merge both the same way: scalars and objects are set/recursed; in every
   array `"$defaults"` stays first, add each missing wanted entry, and remove a stale same-tag entry
   (an entry with the same leading `[tag]` as a wanted entry that is not itself wanted); never remove
   untagged entries. Take a timestamped backup `settings.json.bak-bajzi-<stamp>` first and write
   through a temp file in the same directory, then rename it over `settings.json`.
   Global rules (step 5): headings match by stem (drop `## `, cut at the first ` (`, lowercase, collapse
   whitespace), so an owner-customised heading counts as present. Append a whole `## ` section of the marketplace
   `shared/CLAUDE.md` only when no stem matches (`global-rules missing`). For `global-rules missing-pointer`,
   insert the whole shared list item (all its wrapped lines, from its `- ` bullet) that contains the `bajzi-plugins/docs/...` path, never a bare wrapped line, at the end of the owner's stem-matched
   section, never a second heading. For `global-rules outdated`, replace the whole list item that holds the quoted
   retired phrase (all its wrapped lines) with the current shared item on the same subject; touch nothing else, and
   never leave the old item beside the new one.
7. **rtk:** per the manifest's `rtk` block. Not required. Add the hook ONLY if
   the `check` command works. Then make sure the rtk config file (`rtk.config`, per OS) has every
   entry of `rtk.exclude_commands` in `[hooks] exclude_commands`, keeping entries already there.
   **Gate tools:** for each entry of the manifest's `gate_tools`, run its `check`; report a missing
   one with its install line (not required; a repo that needs it is blocked by its own gate).
8. **Default working mode:** if `~/.claude/bajzi-mode` does not already exist, create it with
   `day-run` — never overwrite an existing choice:
   ```
   [ -e "$HOME/.claude/bajzi-mode" ] || { mkdir -p "$HOME/.claude"; printf 'day-run\n' > "$HOME/.claude/bajzi-mode"; }
   ```
   This is what makes the plugin's day-run injection safe: machines that opt in get it, any
   other machine stays silent.
9. **Status line** (every run, it refreshes the copy):
   ```
   node "${CLAUDE_PLUGIN_ROOT}/skills/setup/install-statusline.js"
   ```
   It copies the status line to `~/.claude/bajzi/` and points `settings.json` `statusLine` at that
   copy, backing `settings.json` up as `settings.json.bak-bajzi-<stamp>` first. Never write the
   plugin cache path into settings yourself. If it prints `FAILED`, report the message and go on.
   The copy is also refreshed silently on every session start (only where it is already installed;
   never downgrades; `settings.json` untouched).
10. **User-scope MCPs:** for every entry of the manifest's `user_mcps` object that `claude mcp list`
    does not show, first run `claude --version`: Claude Code 2.1.327 is the minimum for this step, so
    when older run `claude update` before adding (no argv fallback). Add it with the entry's JSON on
    stdin (`-`), so tokens never appear in argv or shell history:
    ```
    node -e "process.stdout.write(JSON.stringify(require(process.argv[1]).user_mcps[process.argv[2]]))" "${CLAUDE_PLUGIN_ROOT}/skills/setup/manifest.json" <name> | claude mcp add-json --scope user <name> -
    ```
11. **Reviewer allow-list** (`~/.claude/bajzi/config.json`, the manifest's `bajzi_config`): when
    the check reports `reviewer-models-invalid` (a missing file included), write the manifest's
    `bajzi_config.reviewer_models` there:
    ```
    node -e "const fs=require('fs'),p=require('path'),os=require('os');const m=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));const d=p.join(process.env.BAJZI_HOME||os.homedir(),'.claude','bajzi'),f=p.join(d,'config.json');let cur={},raw=null;try{raw=fs.readFileSync(f,'utf8')}catch(e){}if(raw!==null)try{const j=JSON.parse(raw.replace(/^\uFEFF/,''));if(!j||typeof j!='object'||Array.isArray(j))throw 0;cur=j}catch(e){fs.copyFileSync(f,f+'.bak');console.error('config.json was not a JSON object; old copy kept at '+f+'.bak')}fs.mkdirSync(d,{recursive:true});fs.writeFileSync(f,JSON.stringify({...cur,reviewer_models:m.bajzi_config.reviewer_models},null,2)+'\n')" "${CLAUDE_PLUGIN_ROOT}/skills/setup/manifest.json"
    ```
    Use Claude family aliases (`opus`, `sonnet`, `haiku`, `fable`). Existing Claude ids resolve to
    aliases on read; duplicates collapse in first-seen order. No migration is needed. An unknown
    entry invalidates the whole list. `reviewer-models-drift` means the ordered families differ (the owner's local
    swap): overwrite it only when the owner says so in this chat, else report it as "manual".
    The one-liner keeps every other key of an existing config.json that parses as a JSON object
    (`language`, `addon_marketplaces`, ...). An existing file that does not parse is first copied
    to `config.json.bak` (the old add-on list stays recoverable) and the owner is told.

    **Add-ons:** the owner lists add-on marketplaces by editing the `addon_marketplaces` key of
    `~/.claude/bajzi/config.json` by hand, e.g. `"addon_marketplaces": ["my-addons"]` (names match
    `^[A-Za-z0-9][A-Za-z0-9._-]*$`). Marketplaces so listed, and their user-scope plugins, are never
    reported as `marketplace-extra` / `plugin-extra`, so PHASE C leaves them alone. An invalid value
    gives `DRIFT bajzi-config addon_marketplaces invalid` and the list is treated as empty.

## PHASE E — Verification, specifically for duplicates

- `node "${CLAUDE_PLUGIN_ROOT}/skills/setup/check.js"` prints `setup --check: clean`. Every
  remaining `DRIFT` line goes into the report with the reason it stayed.
- there must be no name that exists both under `~/.claude/{commands,skills}` AND as a
  plugin skill (check separately: autopilot, handoff)
- every `settings.json` hook command must point at an existing file
- tell them to start a new session and verify: the status line shows `L<n>` and the context bar,
  `/bajzi:handoff` exists, `/context` baseline under 20%, `/bajzi:mode status` reports the mode set
  in PHASE D step 8 (or an existing choice, left untouched)

## Closing report

Table: what was deleted · what was moved · what was installed (with token cost) · what was left to
manual work · where the backup is. If something does not fit the categories above, **do not decide
for the user** — put it in the "manual" list.
