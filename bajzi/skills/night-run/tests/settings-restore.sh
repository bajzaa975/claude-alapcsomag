#!/usr/bin/env bash
# tests/settings-restore.sh — launch.sh.tmpl step 1 (install the night allowlist + record it) and run.sh
# restore_night_settings (undo it in the last act). Both are cut out of the real files and run in a temp checkout.
#   bash tests/settings-restore.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
S=$(mktemp -d "${TMPDIR:-/tmp}/settings-restore.XXXXXX") || exit 1
trap 'rm -rf "$S"' EXIT
FAILED=0
ok(){ printf 'PASS  %s\n' "$*"; }
bad(){ printf 'FAIL  %s\n' "$*"; FAILED=1; }
t(){ if [ "$1" -eq 0 ]; then ok "$2"; else bad "$2"; fi; }

sed -n '/^# Step 1:/,/^# Step 2:/p' "$HERE/../templates/launch.sh.tmpl" | sed '$d' >"$S/install.sh"
sed -n '/^restore_night_settings(){/,/^}/p' "$HERE/../run.sh" >"$S/restore.fn"
[ -s "$S/install.sh" ] && grep -q 'settings-restore' "$S/install.sh"; t $? "launch.sh step 1 records settings-restore"
[ -s "$S/restore.fn" ]; t $? "run.sh defines restore_night_settings"

# fresh <name> [pre-existing content]: a temp ND + BASE; echoes nothing, sets ND BASE DEST
fresh(){
  ND=$S/$1/nd; BASE=$S/$1/base; DEST=$BASE/.claude/settings.local.json
  mkdir -p "$ND/logs" "$BASE/.claude"; : >"$ND/logs/runner.log"
  printf 'NIGHT\n' >"$ND/settings.local.json"
  [ $# -ge 2 ] && printf '%s' "$2" >"$DEST"
  return 0
}
install(){ ND=$ND BASE=$BASE bash -c 'set -u; ND=$ND; BASE=$BASE; '"$(cat "$S/install.sh")" >/dev/null 2>&1; }
restore(){ ( NIGHT_DIR=$ND; LOGS=$ND/logs; log(){ printf '%s\n' "$*" >>"$LOGS/runner.log"; }; . "$S/restore.fn"; restore_night_settings ); }

# 1. pre-existing file: restored byte-for-byte, record removed, backup consumed
fresh a 'ORIGINAL'
install; cmp -s "$DEST" "$ND/settings.local.json"; t $? "a: night copy installed"
[ "$(sed -n 2p "$ND/settings-restore")" = "$DEST" ] && [ -f "$(sed -n 1p "$ND/settings-restore")" ]; t $? "a: record = backup path + DEST"
restore; [ "$(cat "$DEST")" = ORIGINAL ]; t $? "a: original restored"
[ ! -e "$ND/settings-restore" ] && ! ls "$DEST".pre-night-* >/dev/null 2>&1; t $? "a: record removed, backup consumed"
restore; [ "$(cat "$DEST")" = ORIGINAL ]; t $? "a: second call is a no-op"

# 2. no pre-existing file: record says none, DEST removed
fresh b
install; [ "$(sed -n 1p "$ND/settings-restore")" = none ]; t $? "b: record says none"
restore; [ ! -e "$DEST" ] && [ ! -e "$ND/settings-restore" ]; t $? "b: DEST removed, record removed"
restore; [ ! -e "$DEST" ]; t $? "b: second call is a no-op"

# 3. DEST changed during the night: untouched, backup kept, logged
fresh c 'ORIGINAL'
install; printf 'EDITED' >"$DEST"; bak=$(sed -n 1p "$ND/settings-restore")
restore; [ "$(cat "$DEST")" = EDITED ] && [ "$(cat "$bak")" = ORIGINAL ]; t $? "c: changed DEST and backup untouched"
grep -q 'changed during the night' "$ND/logs/runner.log"; t $? "c: logged"

# 4. relaunch (launch.sh again while the night copy is installed) keeps the ORIGINAL record
fresh d 'ORIGINAL'
install; install
restore; [ "$(cat "$DEST")" = ORIGINAL ]; t $? "d: relaunch does not lose the original"

# 4b. a run that never finished (no restore), the night copy re-rendered, launch again: the ORIGINAL is still restored
fresh g 'ORIGINAL'
install; printf 'NIGHT2\n' >"$ND/settings.local.json"; install
cmp -s "$DEST" "$ND/settings.local.json"; t $? "g: new night copy installed"
restore; [ "$(cat "$DEST")" = ORIGINAL ]; t $? "g: re-render after an unfinished run keeps the original"

# 5. no record: nothing happens, never fails
fresh e 'KEEP'
restore; rc=$?; [ "$rc" -eq 0 ] && [ "$(cat "$DEST")" = KEEP ]; t $? "e: no record = no-op, rc 0"

# 6. backup missing at restore time: DEST kept, logged, rc 0
fresh f 'ORIGINAL'
install; rm -f "$(sed -n 1p "$ND/settings-restore")"
restore; rc=$?; [ "$rc" -eq 0 ] && cmp -s "$DEST" "$ND/settings.local.json"; t $? "f: missing backup leaves DEST, rc 0"

[ "$FAILED" -eq 0 ] && echo "settings-restore: all passed"
exit "$FAILED"
