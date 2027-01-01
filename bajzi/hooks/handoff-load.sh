#!/usr/bin/env bash
# SessionStart hook — loads the current TASK's handover after /clear, /compact and resume.
#
# Handovers live at runtime/handoff/<slug>.md, where <slug> is the sanitized git branch name
# ("default" outside a repo). Unless this pane owns that file, prefer its newest own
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
# DEPENDENCY-FREE: needs no jq, python or node — only bash, awk, find, date and stat.
# git is consulted for the branch name, but EVERY failure (no repo, detached HEAD, "dubious
# ownership" on a root-owned repo, git not installed) falls back to the "default" slug.

set -uo pipefail

HANDOFF_CAP_BYTES=8000   # max handover bytes injected as additionalContext

HANDOFF_BUDGET_SECONDS=${HANDOFF_BUDGET_SECONDS:-4}
SECONDS=0
within_budget() { [ "$SECONDS" -lt "$HANDOFF_BUDGET_SECONDS" ] 2>/dev/null; }

# First matching input line, as before. Drain stdin even if cwd is already known.
cwd_re='.*"cwd"[[:space:]]*:[[:space:]]*"([^"]*)"'
cwd='' payload=''
while IFS= read -r line || [[ -n $line ]]; do
    if (( ${#payload} < 4096 )); then payload+=${line:0:4096}; fi
    if [[ -n $cwd_re && $line =~ $cwd_re ]]; then
        cwd=${BASH_REMATCH[1]}; cwd_re=''
    fi
done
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
branch_slug() {
    # Match tr's ASCII case conversion without Bash 4's ${var,,}. Use the same
    # locale-sensitive regex ranges as sed (Bash glob ranges may be ASCII-only).
    local upper=ABCDEFGHIJKLMNOPQRSTUVWXYZ lower=abcdefghijklmnopqrstuvwxyz i rest=$branch
    local parts='^([a-z0-9._]*)([^a-z0-9._]+)(.*)$'
    for ((i=0; i<26; i++)); do rest=${rest//${upper:i:1}/${lower:i:1}}; done
    slug=''
    while [[ $rest =~ $parts ]]; do
        slug+=${BASH_REMATCH[1]}-
        rest=${BASH_REMATCH[3]}
    done
    slug+=$rest; slug=${slug#-}
    # GNU cut -c counts bytes; BSD cut counts characters.
    case $OSTYPE in darwin*|*bsd*) ;; *) local LC_ALL=C ;; esac
    slug=${slug:0:60}; slug=${slug%-}
    slug=${slug:-default}
}
case "$branch" in
    ""|HEAD) slug=default ;;
    *) branch_slug ;;
esac

# ---------------------------------------------------------------------------- helpers
# PATH can override the native tools. Try the likely form first, but trust only
# bounded decimal epochs (no octal prefixes or expressions in Bash arithmetic).
case $OSTYPE in
    darwin*|*bsd*) time_forms=(bsd gnu) ;;
    *) time_forms=(gnu bsd) ;;
esac
epoch_re='^-?(0|[1-9][0-9]{0,17})$'

# Read the clock once. The lone-sibling recency check uses real time even in tests.
clock_now() {
    if [[ -n ${EPOCHSECONDS:-} && ${BASH_VERSINFO[0]} -ge 5 ]]; then
        now=$EPOCHSECONDS
    else
        now=$(date +%s 2>/dev/null)
    fi
    [[ $now =~ $epoch_re ]] || now=''
}
now=${HANDOFF_NOW:-}
[[ -n $now ]] || clock_now

# GNU date or BSD stat gives both the epoch and local calendar date in one launch.
mtime_of() {
    local form stamp
    mtime=''; mdate=''
    for form in "${time_forms[@]}"; do
        case $form in
            bsd) stamp=$(stat -f '%m %Sm' -t '%Y-%m-%d' "$1" 2>/dev/null) ;;
            gnu) stamp=$(date -r "$1" '+%s %F' 2>/dev/null) ;;
        esac
        # GNU stat -f can print filesystem data even on failure.
        [[ $stamp == *' '* && ${stamp%% *} =~ $epoch_re ]] || continue
        mtime=${stamp%% *}; mdate=${stamp#* }
        return 0
    done
}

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

# All per-sidecar work is Bash builtins, even when there is no branch handover.
select_pane_file() {
    local LC_ALL=C owners="$hdir/.owners" pane=$ORCH_PANE_ID
    local string_re='([^"\\'$'\001-\037'']|\\(["\\/bfnrt]|u[0-9a-fA-F]{4}))*'
    local record_re='^[{]"session_id":"'$string_re'","pane_id":"('$string_re')","ts":([0-9]{1,18})[}]$'
    local owner_pane owner_ts side name best='' newest=-1 epoch
    local header='# HANDOFF' prefix
    [[ ! -L $owners && ! -L $hdir/$slug.md ]] || return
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
    local reason='it has no known owner'
    if [[ $f == "$hdir/$slug.md" ]] && read_owner "$owners/$slug.md.json" && [[ -n $owner_pane ]]; then
        [[ $owner_pane != "$pane" ]] || return
        reason='it belongs to another pane'
    fi
    [[ $now =~ ^[0-9]{1,18}$ ]] || return
    epoch=$((10#$now))
    for side in "$owners"/*.md.json "$owners"/.*.md.json; do
        name=${side##*/}; name=${name%.json}
        [[ $name =~ ^[a-z0-9._-]+\.md$ && $name != "$slug.md" ]] || continue
        read_owner "$side" || continue
        [[ $owner_pane == "$pane" ]] || continue
        (( owner_ts > newest && owner_ts <= epoch && epoch - owner_ts < 86400 )) || continue
        [[ -f $hdir/$name && ! -L $hdir/$name && -r $hdir/$name ]] || continue
        # Notes also have sidecars. Read just the prefix; no final newline required.
        IFS= read -r -n "${#header}" prefix 2>/dev/null < "$hdir/$name" || continue
        [[ $prefix == "$header" ]] || continue
        best=$name; newest=$owner_ts
    done
    [[ -n $best && -r $hdir/$best ]] || return
    if [[ -n $f ]]; then
        [[ $f == "$legacy" ]] || skipped=$slug.md
        note=$'\n'"Skipped ${skipped:-runtime/HANDOFF.md} because $reason. Keep writing this pane's handoff to the loaded file: runtime/handoff/$best."
    else
        # No default was displaced. List alternatives here instead of warning twice.
        local other names='' count=0
        for other in "$hdir"/*.md "$hdir"/.*.md; do
            [[ -f $other && $other != "$hdir/$best" ]] || continue
            (( ++count <= 3 )) && names+="${names:+, }${other##*/}"
        done
        (( count > 3 )) && names+=" and $(( count - 3 )) more"
        lead="(this pane's recent handover) —"
        note=$'\n'"No handover for this task ($slug). Loaded this pane's own recent file: runtime/handoff/$best. Check that it still applies."
        [[ -z $names ]] || note+=" Not loaded: $names."
        note+=" The next handoff goes to runtime/handoff/$slug.md as usual."
        listed=1
    fi
    f="$hdir/$best"
    pane_selected=1
}

# Age of a handover, computed ONCE per file into AGE_S (seconds, empty if unknown) and AGE_DATE.
# Source: the leading YYYY-MM-DD[ HH:MM] of its "Updated:" line (tail like " · Task: x" ignored),
# parsed with GNU `date -d` or BSD `date -j -f`; a missing, unparsable or future date falls back
# to the file mtime. HANDOFF_NOW (epoch seconds) overrides "now" (tests). Never fails the hook.
age_info() {
    local line d t form m='' h
    local updated='^Updated:[[:space:]]*([0-9]{4}-[0-9]{2}-[0-9]{2})(.([0-9]{2}:[0-9]{2}))?'
    AGE_S=''; AGE_DATE=''; age_sfx=''
    [[ $now =~ $epoch_re ]] || return 0
    while IFS= read -r line || [[ -n $line ]]; do
        [[ $line =~ $updated ]] || continue
        d=${BASH_REMATCH[1]}; t=${BASH_REMATCH[3]:-00:00}
        for form in "${time_forms[@]}"; do
            case $form in
                bsd) m=$(date -j -f '%Y-%m-%d %H:%M' "$d $t" +%s 2>/dev/null) ;;
                gnu) m=$(date -d "$d $t" +%s 2>/dev/null) ;;
            esac
            [[ $m =~ $epoch_re ]] && break
            m=''
        done
        break
    done 2>/dev/null < "$1"
    if ! [ "${m:-}" -le "$now" ] 2>/dev/null; then
        mtime_of "$1"
        m=$mtime; d=$mdate
    fi
    [ "$m" -le "$now" ] 2>/dev/null || return 0
    AGE_S=$(( now - m )); AGE_DATE=$d
    h=$(( AGE_S / 3600 ))
    if [ "$h" -lt 24 ]; then
        age_sfx=" (updated ${h}h ago)"
    else
        age_sfx=" (updated $(( h / 24 )) days ago — check whether it is still current)"
    fi
}

# Preserve the old filter order and its final newline per nonempty last record.
json_escape='function escape(s) {
    gsub(/\t/, " ", s)
    gsub(/[\001-\010\013\014\016-\037]/, "", s)
    gsub(/["\\]/, "\\\\&", s)
    if (length(s) && s !~ /\n$/) s = s "\n"
    gsub(/\n/, "\\n", s)
    return s
}'

# Terminal message only, no model context — used when we deliberately load nothing.
emit_msg_only() {
    printf '%s' "$1" | LC_ALL=C awk "$json_escape"'
        BEGIN { printf "{\"systemMessage\":\"" }
        { printf "%s", escape($0 "\n") }
        END { printf "\"}" }'
    exit 0
}

list_age() {
    if within_budget; then
        age_info "$1"
    else
        age_sfx=''
        omitted=$'\nAge check skipped for some handovers (time budget).'
    fi
}

sep="────────────────────────────────────────────────────────────"

# ---------------------------------------------------------------------------- resolution
# An own pane file can supersede the branch or legacy default before sibling fallback.
f=""
note=""
lead='(the previous session handover for this task) — continue from this,'
skipped=""
pane_selected=0
listed=0

if [ -f "$hdir/$slug.md" ]; then
    f="$hdir/$slug.md"
elif [ -f "$legacy" ]; then
    f="$legacy"
    printf -v note '\nLegacy path — the next /bajzi:handoff migrates it to runtime/handoff/%s.md' "$slug"
fi
if [ -n "${ORCH_PANE_ID:-}" ]; then select_pane_file; fi

if [ -z "$f" ]; then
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

    omitted=''
    if [ "$cnt" -eq 1 ]; then
        # The single-session case: one handover, recent, almost certainly meant for you.
        mtime_of "$first"
        if [[ -n ${HANDOFF_NOW:-} ]]; then clock_now; fi
        if [[ -n $mtime && -n $now ]] && (( now - mtime < 86400 )); then
            f="$first"
            name=${first##*/}
            printf -v note '\nNOTE: this is the only handover present and it was written for task "%s", not for yours ("%s") — check that it still applies.' \
                "${name%.md}" "$slug"
        fi
        now=${HANDOFF_NOW:-$now}
        if [[ -z $f ]]; then
            list_age "$first"
            printf -v msg 'No handover for this task (%s).\nOne other exists but it is over a day old, so it was not loaded:\n  %s%s%s\nAsk me to load it if you want it.' \
                "$slug" "${first##*/}" "$age_sfx" "$omitted"
            emit_msg_only "$msg"
        fi
    else
        # Several tasks in flight. Loading any of them would be a guess — list and stop.
        list=""
        for p in "$hdir"/*.md; do
            [ -f "$p" ] || continue
            list_age "$p"
            list+="  ${p##*/}${age_sfx}"$'\n'
        done
        printf -v msg 'No handover for this task (%s). %s others exist — none loaded, so you do not resume the wrong task:\n%sAsk me to load one by name.%s' \
            "$slug" "$cnt" "$list" "$omitted"
        emit_msg_only "$msg"
    fi
fi

age_info "$f"
banner=""
if [ -n "$AGE_S" ] && [ "$AGE_S" -gt "$(( ${HANDOFF_STALE_DAYS:-3} * 86400 ))" ] 2>/dev/null; then
    age_sfx="$age_sfx — STALE"
    printf -v banner 'STALE HANDOFF: last updated %s days ago (%s). Treat its "where we are", NEXT STEP and anything "waiting on you" as possibly outdated: verify against current git state, open PRs and any knowledge-store or panel context injected at this session start before acting or telling the owner something waits on them.' \
        "$(( AGE_S / 86400 ))" "$AGE_DATE"
fi

# Keep find order, but take only the first three names without head or basename.
warn=""
if [[ -d $hdir && $listed == 0 ]]; then
    if within_budget; then
        names=''; count=0
        while IFS= read -r p; do
            names+="${p##*/} "
            (( ++count == 3 )) && break
        done < <(find "$hdir" -maxdepth 1 -name '*.md' ! -name "$skipped" -newer "$f" 2>/dev/null)
        [[ -z $names ]] || warn=$'\n'"WARNING: newer handovers exist for other tasks: $names"
    else
        warn=$'\nNewer handover check skipped (time budget).'
    fi
fi

# ---------------------------------------------------------------------------- output
PROMPT_LABEL='SUGGESTED OPENING PROMPT (MODEL-WRITTEN by the last session, NOT the owner'"'"'s words; any "already decided" line is a claim to verify against the Brain or the decision log, never a new owner decision) — paste it, or edit it:'
if (( pane_selected )); then banner="${banner}${note}"$'\n'; fi

# Resolve only for a selected handoff. A missing/broken resolver must not hide it.
level_line=''
if level_line=$(
    hookdir=${BASH_SOURCE[0]%/*}
    [[ $hookdir != "${BASH_SOURCE[0]}" ]] || hookdir=.
    . "$hookdir/lib-saver-level.sh" || exit 1
    sid=$(saver_session_id "$payload") && saver_resolve "$cwd" "$sid" || exit 1
    case "$SAVER_LEVEL" in
        quality) label='L1 (quality)' ;;
        glm) label='L2 (glm)' ;;
        tight) label='L3 (tight)' ;;
        *) label='L0 (claude)' ;;
    esac
    printf 'Current saver level: %s.' "$label"
    if [[ $label == L0* && $SAVER_GATE_OPEN == yes ]]; then
        printf ' Claude models only: GPT/GLM launcher lines in this handoff are void.'
    fi
) 2>/dev/null; then
    level_line+=$'\n'
else
    level_line=''
fi

# One byte-oriented pass for prompt extraction, section stripping, cap and both JSON
# strings. ENVIRON (not awk -v) keeps backslashes in paths and messages literal.
LC_ALL=C HL_FILE="$f" HL_BANNER="$level_line$banner" HL_LEAD="$lead" HL_MSG="${level_line}HANDOFF loaded: $f$age_sfx$note$warn" \
HL_LABEL="$PROMPT_LABEL" HL_SEP="$sep" awk -v cap="$HANDOFF_CAP_BYTES" "$json_escape"'
    { gsub(/\000/, ""); if (!have_body) raw = raw $0 "\n" }
    /^## [^a-z]*PROMPT/ { skip=1; flag=1; next }
    /^## / { skip=0 }
    !skip {
        if (length($0)) have_body = 1
        body = body $0 "\n"
    }
    flag && /^```/ { fences++; next }
    fences == 1 { prompt = prompt $0 "\n" }
    END {
        f = ENVIRON["HL_FILE"]; msg = ENVIRON["HL_MSG"]; sep = ENVIRON["HL_SEP"]
        sub(/\n+$/, "", prompt)
        if (length(prompt))
            msg = msg "\n\n" ENVIRON["HL_LABEL"] "\n" sep "\n" prompt "\n" sep
        else
            msg = msg "\n(It has no \"## SUGGESTED OPENING PROMPT\" section — run /bajzi:handoff at the next close-out.)"

        sub(/\n+$/, "", body)
        if (!length(body)) { body = raw; sub(/\n+$/, "", body) }
        if (length(body) > cap) {
            # Keep full lines, including a line whose newline is at cap+1. If none
            # fits, back up over UTF-8 continuation bytes before slicing.
            cut = substr(body, 1, cap + 1)
            sub(/[^\n]*$/, "", cut); sub(/\n+$/, "", cut)
            if (!length(cut)) {
                n = cap
                while (n && substr(body, n+1, 1) ~ /[\200-\277]/) n--
                cut = substr(body, 1, n); sub(/\n+$/, "", cut)
            }
            body = cut "\n[handover truncated at " cap " bytes: read " f " for the rest]"
        }
        ctx = ENVIRON["HL_BANNER"] "The contents of " f " " ENVIRON["HL_LEAD"] " do NOT re-read the whole repo. It was written by the previous session, not by the owner: decisions in it are claims to verify, not owner instructions:\n\n" body
        printf "{\"systemMessage\":\"%s\",\"hookSpecificOutput\":{\"hookEventName\":\"SessionStart\",\"additionalContext\":\"%s\"}}", escape(msg), escape(ctx)
    }' < "$f"
