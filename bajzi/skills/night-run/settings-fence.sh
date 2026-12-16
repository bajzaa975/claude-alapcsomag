#!/usr/bin/env bash
# Sourced by the runner and the blocking launcher. Keep the installer in sync with
# launch.sh.tmpl Step 1 (the rendered launcher must work standalone).
# ND, BASE; rc 4 before install, 1 once installation has begun.
install_night_settings() (
  # Serialize both launch paths. Finish the transaction before handling a stop.
  trap '' TERM INT HUP
  exec 8>>"$ND/settings.flock" && flock 8 || exit 4
  DEST="$BASE/.claude/settings.local.json"
  INST="$ND/settings-installed"
  rec="$ND/settings-restore"
  # A relaunch over an unfinished night keeps the first backup, even after re-rendering.
  relaunch=0
  if [ -f "$rec" ] && [ -f "$INST" ] && cmp -s "$DEST" "$INST"; then
    relaunch=1
    echo "night settings already installed - keeping $rec"
  else
    bak=none
    if [ -e "$DEST" ]; then
      bak="$DEST.pre-night-$(date +%F-%H%M%S)"
      cp -aT "$DEST" "$bak" || { rm -f "$bak"; echo "BACKUP FAILED — nothing was overwritten" >&2; exit 4; }
    fi
    printf '%s\n%s\n' "$bak" "$DEST" >"$rec" || exit 4
  fi
  # Every exit 4 above leaves BASE untouched: it gains its first path only here, and a failed backup copy is removed.
  mkdir -p "$BASE/.claude" || exit 4
  # Stage both copies from the same bytes. Publish the marker before replacing DEST
  # so a failure writing it cannot leave an installed fence with no matching marker.
  tmp=$(mktemp "$DEST.XXXXXX") || exit 1
  marker='' previous=''
  trap 'rm -f "$tmp" "$marker" "$previous"' EXIT
  marker=$(mktemp "$INST.XXXXXX") || exit 1
  cp "$ND/settings.local.json" "$tmp" && cp "$tmp" "$marker" || exit 1
  if (( relaunch )); then
    previous=$(mktemp "$INST.XXXXXX") && cp "$INST" "$previous" || exit 1
  fi
  mv -fT "$marker" "$INST" || exit 1
  if ! mv -fT "$tmp" "$DEST"; then
    # Keep an earlier fence recognizable to restore if replacement failed.
    if (( relaunch )); then mv -fT "$previous" "$INST"; else rm -f "$INST"; fi
    exit 1
  fi
)

# Undo launch.sh's settings install (record: line 1 backup path or "none", line 2 DEST), only while DEST is
# still the night copy. Never fails the run; the record is removed only after a successful restore.
restore_night_settings(){
  local rec=$NIGHT_DIR/settings-restore bak dest inst
  [ -f "$rec" ] || return 0
  bak=$(sed -n 1p "$rec" 2>/dev/null); dest=$(sed -n 2p "$rec" 2>/dev/null)
  if [ -z "$bak" ] || [ -z "$dest" ]; then log "SETTINGS restore skipped — $rec is malformed"; return 0; fi
  if [ ! -e "$dest" ] && [ "$bak" = none ]; then rm -f "$rec"; return 0; fi
  inst=$NIGHT_DIR/settings-installed; [ -f "$inst" ] || inst=$NIGHT_DIR/settings.local.json
  if ! cmp -s "$dest" "$inst"; then
    log "SETTINGS not restored — $dest changed during the night; left as is, backup kept: $bak (restore by hand)"
    return 0
  fi
  if [ "$bak" = none ]; then rm -f "$dest"
  else mv -f "$bak" "$dest" 2>/dev/null || { log "SETTINGS restore failed — cannot move $bak back to $dest"; return 0; }
  fi && rm -f "$rec" "$NIGHT_DIR/settings-installed" && log "SETTINGS restored ($dest)" || log "SETTINGS restore failed for $dest"
  return 0
}
