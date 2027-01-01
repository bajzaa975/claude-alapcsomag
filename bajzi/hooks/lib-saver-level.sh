# shellcheck shell=bash
# Shared saver-level resolution for the bajzi hooks. SOURCE it, do not run it.
# Sourcing defines functions only: no output, no filesystem access, no variables.
#
# Used by day-run-mode.sh (SessionStart), routing-counter.sh (PostToolUse on
# Agent) and dispatch-guard.sh (PreToolUse on Agent), so the hooks agree BY
# CONSTRUCTION on the gate, the provider and the level. Change the rules here, never in a copy.
#
# saver_resolve <cwd> [<session_id>] sets:
#   SAVER_HOST          lowercased host of ANTHROPIC_BASE_URL (empty when unset)
#   SAVER_NON_ANTHROPIC yes|no -- ANTHROPIC_BASE_URL set and its HOST (scheme,
#                       path/query/fragment, userinfo and port stripped) is
#                       neither anthropic.com nor a subdomain of it. A backslash
#                       ends the authority like a slash does, because Node's URL
#                       parser (what Claude Code connects with) treats `\` as `/`
#                       for http(s): https://evil.com\@api.anthropic.com goes to
#                       evil.com, so it must NOT read as Anthropic.
#   SAVER_GPT           yes|no -- SAVER_NON_ANTHROPIC=yes AND the host, read WITH its port
#                       (so "[::1]:3456" counts; SAVER_HOST alone is "[" there), is 127.0.0.1,
#                       localhost, [::1] or ::1: a session served by the loopback router the
#                       `gpt` launcher starts (cc-router.js gptBase(), default
#                       http://127.0.0.1:3456). day-run-mode.sh hands it GPT-SESSION.md; every
#                       other non-Anthropic host gets GLM-SESSION.md. Nothing else changes: GPT
#                       stays non-Anthropic for the gate, the forced level and the guards.
#   SAVER_ENV_LEVEL     CC_WORKER_MODE, whitespace-stripped and lowercased
#   SAVER_DAYRUN_FILE   first of <cwd>/runtime/bajzi-mode, $HOME/.claude/bajzi-mode
#                       that exists (empty when neither does)
#   SAVER_DAYRUN        yes|no -- that file's first line normalizes to "day-run"
#   SAVER_GATE_OPEN     yes|no -- day-run on, OR CC_WORKER_MODE set, OR a
#                       non-Anthropic provider. The worker-mode FILE alone never
#                       opens it: a bare install must stay silent.
#   SAVER_LEVEL         order: CC_WORKER_MODE > own session file > attended pane > BAJZI_SESSION_LEVEL
#                       > <project>/runtime/worker-mode > ~/.claude/worker-mode > "claude". That is: CC_WORKER_MODE, else
#                       THIS session's level file <status dir>/<session_id>.level when
#                       the id is SAFE_ID-valid and the file's first line reads non-empty,
#                       unless its pane record lapsed; else the live pane word (null skips the inherited level),
#                       else BAJZI_SESSION_LEVEL (the level a parent session passed to a
#                       launch; it never opens the gate), else the first line of
#                       <project>/runtime/worker-mode (the repo default; project =
#                       $CLAUDE_PROJECT_DIR, else <cwd>; skipped when both are empty; it never opens the gate and survives /clear because no session
#                       id keys it), else the first line of $HOME/.claude/worker-mode (the
#                       machine default), else "claude".
#                       All the word files are read by saver_read_word (leading UTF-8 BOM dropped,
#                       whitespace incl. CR stripped, lowercased); forced to "tight" on a
#                       non-Anthropic provider (day-run-mode.sh hands such a session
#                       GPT-SESSION.md or GLM-SESSION.md, never SAVER-L3.md). NOT validated: the caller
#                       rejects unknowns.
#
# <status dir> = $BAJZI_STATUS_DIR, else ${BAJZI_HOME:-$HOME}/.claude/bajzi/sessions, and
# SAFE_ID = ^[A-Za-z0-9_-]{1,128}$ -- both exactly as hooks/node/lib/session-status.js. An
# unsafe or missing id reads no session file, so it can never name a path outside that dir.
#
# KEEP IN SYNC: the mode-file read
#   head -1 "$f" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]'
# must stay BYTE-IDENTICAL to the read in skills/mode/SKILL.md. saver_read_word (the two
# level files) is that read after dropping a leading BOM, and SKILL.md says so.
#
# DEPENDENCY-FREE: bash, tr, head. Never fails.

# saver_safe_id <id>: status 0 when <id> matches SAFE_ID. The class is spelled out, not a range,
# so the locale cannot widen it; anything non-ASCII is outside it, so ${#1} is the byte length.
saver_safe_id() {
    case "${1:-}" in
        '' | *[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-]*) return 1 ;;
    esac
    [ "${#1}" -le 128 ]
}

# saver_read_word <file>: prints the level word read from <file>; nothing when it is not a file.
saver_read_word() {
    local _raw
    [ -f "$1" ] || return 0
    _raw=$(head -1 "$1" 2>/dev/null)
    saver_normalize_word "$_raw"
}

saver_normalize_word() {
    local _raw="${1#$'\357\273\277'}"   # a leading UTF-8 BOM (Notepad, PowerShell 5 Out-File)
    printf '%s' "$_raw" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]'
}

# saver_session_id <payload>: prints the string value of the FIRST "session_id" key in a hook
# payload (Claude Code writes the top-level one first), unvalidated -- saver_resolve applies
# SAFE_ID. Pure bash. A "session_id" quoted inside a string value is escaped (\"session_id\")
# in JSON, so it never matches; json_fields (lib-json-fields.sh) reads only tool_input keys.
# Only the first 4096 characters are searched: bash's ${x#*pat} is quadratic in the length,
# and a 300 KB tool_response without the key took 87 s. No id there = no session file.
saver_session_id() {
    local _h="${1:0:4096}" _r _re='^[[:space:]]*:[[:space:]]*"([^"\\]*)"'
    _r="${_h#*\"session_id\"}"
    [ "$_r" = "$_h" ] && return 0
    [[ $_r =~ $_re ]] && printf '%s' "${BASH_REMATCH[1]}"
    return 0
}

# Match paneState in saver-level.js and cc-router.js. Preserve byte count (including
# trailing newlines and NULs) until after the size check. No JSON parser required.
saver_pane_state() {
    local LC_ALL=C file="${ORCH_CTX_LIMITS_FILE:-}" raw re='[{,]"level":(null|"([A-Za-z0-9]*)")[,}]'
    [ "${CLAUDE_CODE_SESSION_ATTENDED:-}" = 1 ] || return 0
    case "$file" in
        /*) ;;
        [A-Za-z]:[\\/]*|\\\\*) [[ ${OSTYPE:-} == msys* || ${OSTYPE:-} == cygwin* ]] || return 0 ;;
        *) return 0 ;;
    esac
    [ -f "$file" ] || return 0
    raw=$(head -c 4097 "$file" 2>/dev/null | tr '\000' '?'; printf .)
    [ "${#raw}" -le 4097 ] || return 0
    raw=${raw%.}
    raw=${raw//[[:space:]]/}
    [[ $raw == \{*\} && $raw =~ $re ]] || return 0
    case "${BASH_REMATCH[1]}" in
        null) printf default ;;
        '"light"') printf quality ;;
        '"claude"'|'"quality"'|'"glm"'|'"tight"') printf '%s' "${BASH_REMATCH[2]}" ;;
    esac
}

saver_session_word() {
    local file="$1" pane="$2" record first
    [ -f "$file" ] || return 0
    { IFS= read -r first || :; IFS= read -r record || :; } 2>/dev/null < "$file" || return 0
    record=${record%$'\r'}
    [ "$record" = pane=light ] && record=pane=quality
    case "$record" in
        pane=claude|pane=quality|pane=glm|pane=tight|pane=default)
            [ -z "$pane" ] || [ "$record" = "pane=$pane" ] || return 0 ;;
    esac
    saver_normalize_word "$first"
}

saver_resolve() { # $1 = cwd, $2 = session id (optional)
    local _cwd="${1:-}" _sid="${2:-}" _url _mode _proj _hostport
    SAVER_HOST=""
    SAVER_NON_ANTHROPIC="no"
    SAVER_GPT="no"
    _url=""
    [ -n "${ANTHROPIC_BASE_URL:-}" ] && _url=$(printf '%s' "${ANTHROPIC_BASE_URL:-}" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
    if [ -n "$_url" ]; then
        SAVER_HOST="${_url#*://}"                # scheme
        SAVER_HOST="${SAVER_HOST%%[/?#\\]*}"     # path, query, fragment; `\` = `/` to Node
        SAVER_HOST="${SAVER_HOST##*@}"           # userinfo
        _hostport="$SAVER_HOST"
        SAVER_HOST="${SAVER_HOST%%:*}"           # port
        case "$SAVER_HOST" in
            anthropic.com | *.anthropic.com) ;;
            *) SAVER_NON_ANTHROPIC="yes" ;;
        esac
        # The loopback router = a GPT session. Judged on the host WITH its port: the line above
        # turns "[::1]:3456" into "[" (as it does every bracketed IPv6 host).
        [ "$SAVER_NON_ANTHROPIC" = "yes" ] && case "$_hostport" in
            127.0.0.1 | 127.0.0.1:* | localhost | localhost:* | '[::1]' | '[::1]':* | ::1 | ::1:*) SAVER_GPT="yes" ;;
        esac
    fi
    SAVER_ENV_LEVEL=""
    [ -n "${CC_WORKER_MODE:-}" ] && SAVER_ENV_LEVEL=$(printf '%s' "${CC_WORKER_MODE:-}" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')

    SAVER_DAYRUN_FILE=""
    if [ -f "$_cwd/runtime/bajzi-mode" ]; then
        SAVER_DAYRUN_FILE="$_cwd/runtime/bajzi-mode"
    elif [ -f "${HOME:-}/.claude/bajzi-mode" ]; then
        SAVER_DAYRUN_FILE="${HOME:-}/.claude/bajzi-mode"
    fi
    SAVER_DAYRUN="no"
    if [ -n "$SAVER_DAYRUN_FILE" ]; then
        _mode=$(head -1 "$SAVER_DAYRUN_FILE" 2>/dev/null | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
        [ "$_mode" = "day-run" ] && SAVER_DAYRUN="yes"
    fi

    SAVER_GATE_OPEN="no"
    if [ "$SAVER_DAYRUN" = "yes" ] || [ -n "$SAVER_ENV_LEVEL" ] || [ "$SAVER_NON_ANTHROPIC" = "yes" ]; then
        SAVER_GATE_OPEN="yes"
    fi

    local _pane
    _pane=$(saver_pane_state)
    SAVER_LEVEL="$SAVER_ENV_LEVEL"
    if [ -z "$SAVER_LEVEL" ] && saver_safe_id "$_sid"; then
        SAVER_LEVEL=$(saver_session_word "${BAJZI_STATUS_DIR:-${BAJZI_HOME:-${HOME:-}}/.claude/bajzi/sessions}/$_sid.level" "$_pane")
    fi
    # BAJZI_SESSION_LEVEL: a level inherited from a parent session; like a level file it never opens the gate.
    [ -z "$SAVER_LEVEL" ] && [ "$_pane" != default ] && SAVER_LEVEL="$_pane"
    [ -z "$SAVER_LEVEL" ] && [ -z "$_pane" ] && [ -n "${BAJZI_SESSION_LEVEL:-}" ] && SAVER_LEVEL=$(printf '%s' "${BAJZI_SESSION_LEVEL:-}" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
    # The repo default is anchored at the project root (CLAUDE_PROJECT_DIR, else <cwd>), never at a cd'd-into subfolder.
    _proj="${CLAUDE_PROJECT_DIR:-$_cwd}"
    [ -z "$SAVER_LEVEL" ] && [ -n "$_proj" ] && SAVER_LEVEL=$(saver_read_word "$_proj/runtime/worker-mode")
    [ -z "$SAVER_LEVEL" ] && SAVER_LEVEL=$(saver_read_word "${HOME:-}/.claude/worker-mode")
    [ -z "$SAVER_LEVEL" ] && SAVER_LEVEL="claude"
    case "$SAVER_LEVEL" in light|1) SAVER_LEVEL="quality" ;; esac
    # Mechanical: a non-Anthropic session is always L3 (the level of the GLM-SESSION.md / GPT-SESSION.md text).
    [ "$SAVER_NON_ANTHROPIC" = "yes" ] && SAVER_LEVEL="tight"
    return 0
}
