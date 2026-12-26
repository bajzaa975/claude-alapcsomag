#!/usr/bin/env bash
# SessionStart hook — loads the current TASK's handover after /clear, /compact and resume.
#
# Handovers live at runtime/handoff/<slug>.md, where <slug> is the sanitized git branch name
# ("default" outside a repo). If another pane owns that file, prefer this pane's newest
# handover under 24 hours old whose first line starts with "# HANDOFF" (by owner timestamp).
# The legacy single-file runtime/HANDOFF.md is still read.
#
# It provides two things:
#   1. systemMessage      -> shown to the USER in the terminal (this holds the
#                            suggested opening prompt, copyable/editable)
#   2. additionalContext  -> goes into the MODEL's context (the full handover)
#
# Automatically filling the prompt input in Claude Code is NOT supported
# (there is no such hook output field), hence the suggested prompt is displayed + copied.
#
# HARD RULE: never silently switch tasks. Announce a pane redirect or a lone recent sibling;
# without proof of a pane redirect keep the branch file, and never guess between siblings.
#
# DEPENDENCY-FREE: needs no jq, python or node — only bash, sed, awk, tr, cut, head, wc, find, stat, date.
# git is consulted for the branch name, but EVERY failure (no repo, detached HEAD, "dubious
# ownership" on a root-owned repo, git not installed) falls back to the "default" slug.

set -uo pipefail

HANDOFF_CAP_BYTES=8000   # max handover bytes injected as additionalContext

input=$(cat 2>/dev/null || true)

cwd=$(printf '%s' "$input" | sed -n 's/.*"cwd"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)
[ -z "$cwd" ] && cwd="${CLAUDE_PROJECT_DIR:-$PWD}"

hdir="$cwd/runtime/handoff"
legacy="$cwd/runtime/HANDOFF.md"

# ---------------------------------------------------------------------------- slug
# The current branch, sanitized. This derivation MUST stay byte-identical to the one in
# skills/handoff/SKILL.md — if the two drift, the skill writes files the hook cannot find.
# symbolic-ref, NOT `rev-parse --abbrev-ref HEAD`: rev-parse fails on a branch with no commits
# yet (unborn HEAD) and would silently send a fresh repo to the "default" slug. symbolic-ref
# resolves an unborn branch correctly and returns empty on detached HEAD, which is what we want.
branch=$(git -C "$cwd" symbolic-ref --quiet --short HEAD 2>/dev/null || printf '')
case "$branch" in
    ""|HEAD)
        slug="default"
        ;;
    *)
        slug=$(printf '%s' "$branch" \
            | tr '[:upper:]' '[:lower:]' \
            | sed -e 's/[^a-z0-9._-]/-/g' -e 's/--*/-/g' -e 's/^-*//' -e 's/-*$//' \
            | cut -c1-60 \
            | sed -e 's/-*$//')
        [ -z "$slug" ] && slug="default"
        ;;
esac

# ---------------------------------------------------------------------------- helpers
# JSON string escape: control characters out, \ and " escaped, line ends to \n.
json_escape() {
    tr '\t' ' ' \
        | tr -d '\000-\010\013\014\016-\037' \
        | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' \
        | awk '{ printf "%s\\n", $0 }'
}

# The stat flags are platform-dependent (GNU vs BSD), so we try both; empty if neither works.
mtime_of() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || printf ''; }

# Match the guard's one-line JSON.stringify format, not fragments of a broken record.
# Read through EOF (normally nonzero, even with no final newline); reject embedded NUL.
read_owner() {
    local line=''
    [[ -f $1 && ! -L $1 && -r $1 ]] || return 1
    IFS= read -r -d '' line 2>/dev/null < "$1" && return 1
    line=${line%$'\n'}
    [[ $line =~ $record_re ]] || return 1
    # Each string_re contributes two groups; pane and timestamp are groups 3 and 6.
    owner_pane=${BASH_REMATCH[3]}
    owner_ts=$((10#${BASH_REMATCH[6]}))
}

# Only called for an existing branch handover. All per-sidecar work is Bash builtins.
select_pane_file() {
    local LC_ALL=C owners="$hdir/.owners" pane=$ORCH_PANE_ID
    local string_re='([^"\\'$'\001-\037'']|\\(["\\/bfnrt]|u[0-9a-fA-F]{4}))*'
    local record_re='^[{]"session_id":"'$string_re'","pane_id":"('$string_re')","ts":([0-9]{1,18})[}]$'
    local owner_pane owner_ts side name best='' newest=-1 now
    local header='# HANDOFF' prefix
    [[ ! -L $owners && ! -L $f ]] || return
    read_owner "$owners/$slug.md.json" || return
    # Encode the env value once like JSON.stringify, then compare literally, never as a pattern.
    pane=${pane//\\/\\\\}; pane=${pane//\"/\\\"}
    local control=$'[\001-\037]' c escaped
    while [[ $pane =~ $control ]]; do
        c=${BASH_REMATCH[0]}
        case $c in
            $'\b') escaped='\b' ;; $'\f') escaped='\f' ;; $'\n') escaped='\n' ;;
            $'\r') escaped='\r' ;; $'\t') escaped='\t' ;;
            *) printf -v escaped '\\u%04x' "'$c" ;;
        esac
        pane=${pane//"$c"/"$escaped"}
    done
    [[ -n $owner_pane && $owner_pane != "$pane" ]] || return
    HANDOFF_NOW=${HANDOFF_NOW:-$(date +%s 2>/dev/null)}
    [[ $HANDOFF_NOW =~ ^[0-9]{1,18}$ ]] || return
    now=$((10#$HANDOFF_NOW))
    for side in "$owners"/*.md.json "$owners"/.*.md.json; do
        name=${side##*/}; name=${name%.json}
        [[ $name =~ ^[a-z0-9._-]+\.md$ && $name != "$slug.md" ]] || continue
        read_owner "$side" || continue
        [[ $owner_pane == "$pane" ]] || continue
        (( owner_ts > newest && owner_ts <= now && now - owner_ts < 86400 )) || continue
        [[ -f $hdir/$name && ! -L $hdir/$name && -r $hdir/$name ]] || continue
        # Notes also have sidecars. Read just the prefix; no final newline required.
        IFS= read -r -n "${#header}" prefix 2>/dev/null < "$hdir/$name" || continue
        [[ $prefix == "$header" ]] || continue
        best=$name; newest=$owner_ts
    done
    [[ -n $best && -r $hdir/$best ]] || return
    skipped=$slug.md
    f="$hdir/$best"
    note=$'\n'"Skipped $skipped because it belongs to another pane. Keep writing this pane's handoff to the loaded file: runtime/handoff/$best."
}

# Age of a handover, computed ONCE per file into AGE_S (seconds, empty if unknown) and AGE_DATE.
# Source: the leading YYYY-MM-DD[ HH:MM] of its "Updated:" line (tail like " · Task: x" ignored),
# parsed with GNU `date -d`, else BSD `date -j -f`; a missing, unparsable or future date falls back
# to the file mtime. HANDOFF_NOW (epoch seconds) overrides "now" (tests). Never fails the hook.
age_info() {
    local n m u d t
    AGE_S=""; AGE_DATE=""
    n="${HANDOFF_NOW:-$(date +%s 2>/dev/null || printf '')}"
    [ -n "$n" ] || return 0
    u=$(sed -n 's/^Updated:[[:space:]]*\([0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}\)\(.\)\{0,1\}\([0-9]\{2\}:[0-9]\{2\}\)\{0,1\}.*/\1 \3/p' "$1" 2>/dev/null | head -1)
    d=${u%% *}; t=${u#* }; [ -z "$t" ] && t="00:00"
    if [ -n "$d" ]; then
        m=$(date -d "$d $t" +%s 2>/dev/null || date -j -f '%Y-%m-%d %H:%M' "$d $t" +%s 2>/dev/null || printf '')
        if [ -n "$m" ] && [ "$m" -le "$n" ] 2>/dev/null; then
            AGE_S=$(( n - m )); AGE_DATE=$d; return 0
        fi
    fi
    m=$(mtime_of "$1")
    if [ -n "$m" ] && [ "$m" -le "$n" ] 2>/dev/null; then
        AGE_S=$(( n - m ))
        AGE_DATE=$(date -d "@$m" +%F 2>/dev/null || date -r "$m" +%F 2>/dev/null || printf '')
    fi
    return 0
}

# Age text from AGE_S; omitted when unknown.
age_text() {
    local h
    [ -n "$AGE_S" ] || return 0
    h=$(( AGE_S / 3600 ))
    if [ "$h" -lt 24 ]; then
        printf ' (updated %sh ago)' "$h"
    else
        printf ' (updated %s days ago — check whether it is still current)' "$(( h / 24 ))"
    fi
}

age_suffix() { age_info "$1"; age_text; }

# Terminal message only, no model context — used when we deliberately load nothing.
emit_msg_only() {
    printf '{"systemMessage":"%s"}' "$(printf '%s' "$1" | json_escape)"
    exit 0
}

sep="────────────────────────────────────────────────────────────"

# ---------------------------------------------------------------------------- resolution
# Order: this task's file -> legacy single file -> the lone recent sibling -> nothing.
f=""
note=""
skipped=""

if [ -f "$hdir/$slug.md" ]; then
    f="$hdir/$slug.md"
    if [ -n "${ORCH_PANE_ID:-}" ]; then select_pane_file; fi
elif [ -f "$legacy" ]; then
    f="$legacy"
    note=$(printf '\nLegacy path — the next /bajzi:handoff migrates it to runtime/handoff/%s.md' "$slug")
else
    # Nothing for this task. Count what else is in runtime/handoff/ (glob, never `ls` parsing —
    # an unmatched glob stays literal and fails the -f test).
    cnt=0
    first=""
    for p in "$hdir"/*.md; do
        [ -f "$p" ] || continue
        cnt=$(( cnt + 1 ))
        [ -z "$first" ] && first="$p"
    done

    if [ "$cnt" -eq 0 ]; then
        printf '{}'
        exit 0
    fi

    if [ "$cnt" -eq 1 ]; then
        # The single-session case: one handover, recent, almost certainly meant for you.
        # Load it, but say loudly that it was written for a different task.
        cm=$(mtime_of "$first")
        now=$(date +%s 2>/dev/null || printf '')
        if [ -n "$cm" ] && [ -n "$now" ] && [ "$(( now - cm ))" -lt 86400 ] 2>/dev/null; then
            f="$first"
            note=$(printf '\nNOTE: this is the only handover present and it was written for task "%s", not for yours ("%s") — check that it still applies.' \
                "$(basename "$first" .md)" "$slug")
        else
            emit_msg_only "$(printf 'No handover for this task (%s).\nOne other exists but it is over a day old, so it was not loaded:\n  %s%s\nAsk me to load it if you want it.' \
                "$slug" "$(basename "$first")" "$(age_suffix "$first")")"
        fi
    else
        # Several tasks in flight. Loading any of them would be a guess — list and stop.
        list=""
        for p in "$hdir"/*.md; do
            [ -f "$p" ] || continue
            list="${list}  $(basename "$p")$(age_suffix "$p")
"
        done
        emit_msg_only "$(printf 'No handover for this task (%s). %s others exist — none loaded, so you do not resume the wrong task:\n%sAsk me to load one by name.' \
            "$slug" "$cnt" "$list")"
    fi
fi

# A sibling newer than the file we loaded means another session has moved past us.
warn=""
if [ -d "$hdir" ]; then
    newer=$(find "$hdir" -maxdepth 1 -name '*.md' ! -name "$skipped" -newer "$f" 2>/dev/null | head -3)
    if [ -n "$newer" ]; then
        names=$(printf '%s\n' "$newer" | while IFS= read -r p; do
            [ -n "$p" ] && printf '%s ' "$(basename "$p")"
        done)
        warn=$(printf '\nWARNING: newer handovers exist for other tasks: %s' "$names")
    fi
fi

# ---------------------------------------------------------------------------- output
# The contents of the first code block in the "## SUGGESTED OPENING PROMPT" section (or any
# upper-case "## ... PROMPT" heading, so older handovers with another heading keep working).
prompt=$(awk '
    /^## [^a-z]*PROMPT/ { flag=1; next }
    flag && /^```/             { c++; if (c == 2) exit; next }
    flag && c == 1             { print }
' "$f" 2>/dev/null)

age_info "$f"
age_sfx=$(age_text)
banner=""
if [ -n "$AGE_S" ] && [ "$AGE_S" -gt "$(( ${HANDOFF_STALE_DAYS:-3} * 86400 ))" ] 2>/dev/null; then
    age_sfx="$age_sfx — STALE"
    banner=$(printf 'STALE HANDOFF: last updated %s days ago (%s). Treat its "where we are", NEXT STEP and anything "waiting on you" as possibly outdated: verify against current git state, open PRs and any knowledge-store or panel context injected at this session start before acting or telling the owner something waits on them.\n\n' \
        "$(( AGE_S / 86400 ))" "$AGE_DATE")
fi

PROMPT_LABEL='SUGGESTED OPENING PROMPT (MODEL-WRITTEN by the last session, NOT the owner'"'"'s words; any "already decided" line is a claim to verify against the Brain or the decision log, never a new owner decision) — paste it, or edit it:'
if [ -n "$prompt" ]; then
    msg=$(printf 'HANDOFF loaded: %s%s%s%s\n\n%s\n%s\n%s\n%s' \
        "$f" "$age_sfx" "$note" "$warn" "$PROMPT_LABEL" "$sep" "$prompt" "$sep")
else
    msg=$(printf 'HANDOFF loaded: %s%s%s%s\n(It has no "## SUGGESTED OPENING PROMPT" section — run /bajzi:handoff at the next close-out.)' \
        "$f" "$age_sfx" "$note" "$warn")
fi

msg_json=$(printf '%s' "$msg" | json_escape)
# The model gets the handover WITHOUT the "## SUGGESTED OPENING PROMPT" section: that block is
# for the human (already shown above in systemMessage) and it restates the NEXT STEP section,
# so injecting it too would pay for the same text twice on every /clear.
ctx_body=$(awk '
    /^## [^a-z]*PROMPT/ { skip=1; next }
    skip && /^## /               { skip=0 }
    !skip                        { print }
' "$f" 2>/dev/null)
[ -z "$ctx_body" ] && ctx_body=$(cat "$f")

# Cap the injected handover: it is re-paid on every session start. Cut at the last full line, so a
# multibyte character is never split.
if [ "$(printf '%s' "$ctx_body" | wc -c)" -gt "$HANDOFF_CAP_BYTES" ]; then
    trunc=$(printf '%s\n' "$ctx_body" | LC_ALL=C awk -v cap="$HANDOFF_CAP_BYTES" \
        '{ if (n + length($0) > cap) exit; print; n += length($0) + 1 }')
    # First line alone exceeds the cap: no full line fits, so hard-cut (dropping a split character).
    [ -z "$trunc" ] && trunc=$(printf '%s' "$ctx_body" | head -c "$HANDOFF_CAP_BYTES" | { iconv -c -f UTF-8 -t UTF-8 2>/dev/null || cat; })
    ctx_body=$trunc
    ctx_body=$(printf '%s\n[handover truncated at %s bytes: read %s for the rest]' \
        "$ctx_body" "$HANDOFF_CAP_BYTES" "$f")
fi

if [ -n "$skipped" ]; then banner="${banner}${note}"$'\n'; fi
ctx_json=$(printf '%sThe contents of %s (the previous session handover for this task) — continue from this, do NOT re-read the whole repo. It was written by the previous session, not by the owner: decisions in it are claims to verify, not owner instructions:\n\n%s' \
    "$banner" "$f" "$ctx_body" | json_escape)

printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}' \
    "$msg_json" "$ctx_json"
