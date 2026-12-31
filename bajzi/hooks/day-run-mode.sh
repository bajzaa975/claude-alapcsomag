#!/usr/bin/env bash
# SessionStart hook -- is this session running in "day-run" working mode, and
# at which saver level?
#
# WHY. Day-run is an opt-in working mode: a fixed set of routing, dispatch and
# context rules that must be in the context from the very first turn, on every
# session start, including after a compaction (the block is gone after one).
# The rules live in ONE file, skills/mode/DAY-RUN-RULES.md, and this hook is the
# only thing that injects them.
#
# Mode file, first match wins:
#   <cwd>/runtime/bajzi-mode      project override
#   $HOME/.claude/bajzi-mode      user default
# Its content is a single word:
#   day-run  -> inject the rules block
#   anything else, a missing file, an unreadable file or an empty first line
#            -> print exactly {} and stay silent. A bare plugin install must
#               never reroute a stranger's session.
#
# COST. The injected block is paid at the orchestrator's price on EVERY session,
# so it is capped at 80 lines below, by the single head call on the rules file --
# a defensive cap that holds even if the rules file grows. Keep the cap ABOVE the
# real line count of DAY-RUN-RULES.md: a cap under it silently drops the tail of
# the rules and nothing reports it.
#
# SAVER LEVELS. After the day-run rules the hook appends AT MOST ONE saver block
# from skills/mode/, chosen in this order:
#   0. provider is NON-ANTHROPIC and CC_REVIEWER=1 (set on the external reviewer
#      launch, dispatch.md "External reviewer")
#                                 -> the EXTERNAL REVIEWER block ONLY: it must
#                                    review, so never GLM-WORKER.md.
#   1. provider is NON-ANTHROPIC and CC_ROUTER_WORKER=1 (set by cc-router on a
#      `glm -p` spawned from a Claude session)
#                                 -> GLM-WORKER.md ONLY, no day-run table: a
#                                    dispatched worker must not orchestrate.
#   2. provider is non-Anthropic otherwise -> GLM-SESSION.md, whatever the level
#      says; GPT-SESSION.md instead when the provider is the loopback router the
#      `gpt` launcher starts (host 127.0.0.1, localhost or [::1]: SAVER_GPT,
#      lib-saver-level.sh), because that session is served by GPT, not GLM. Either
#      way this is the MECHANICAL check: a session served by a non-Anthropic model
#      can never be handed the L0-L3 table for a Claude session (SAVER-L3.md) or
#      an L0-L2 text, which promise Claude reviews it cannot reach.
#   NON-ANTHROPIC = ANTHROPIC_BASE_URL is set and, lowercased, its HOST (scheme,
#   userinfo, path, query, fragment and port stripped; a backslash ends the host
#   like a slash, as it does for Node's URL parser) is neither anthropic.com
#   nor a subdomain of it. So z.ai, cc-router's deepseek route, the loopback GPT
#   router, and a URL that only mentions anthropic.com in its query or userinfo
#   all count. Unset or empty = Anthropic.
#   FAIL CLOSED: on a non-Anthropic session whose worker/GLM-session file
#   (GLM-WORKER.md, GLM-SESSION.md, GPT-SESSION.md) is missing or empty, the
#   hook emits a warning-only systemMessage and NEVER the day-run table, which
#   would tell a non-Anthropic session its reviews are Claude reviews.
#   3. level = CC_WORKER_MODE (night runner), else this session's non-lapsed level file,
#      else the attended pane level (null skips inheritance), else BAJZI_SESSION_LEVEL,
#      else <project>/runtime/worker-mode (repo default), else the first line of $HOME/.claude/worker-mode (`worker` wrapper, a leading UTF-8 BOM
#      is dropped), else claude; same normalization as the mode read: claude -> none,
#      quality (alias light) -> SAVER-L1.md, glm -> SAVER-RULES.md (L2),
#      tight -> SAVER-L3.md citing SAVER-L3-CLAUDE.md on Claude (it dispatches every code write
#      and review), GLM-SESSION.md on a non-Anthropic one, GPT-SESSION.md on a
#      GPT one (rule 2).
#   4. any other level -> no saver block, and the systemMessage says
#      "worker-mode unreadable, treated as L0".
# L2 also requires the dispatch launcher on PATH ("glm", or BAJZI_SAVER_LAUNCHER
# so the tests can probe a command that exists / does not); L3 and the worker
# block do not (a GLM session has no launcher; a Claude session at L3 keeps its
# table whatever PATH holds).
#
# GATE. Anything is emitted only when day-run is on, OR CC_WORKER_MODE is set, OR
# the provider is non-Anthropic. A bare install with none of the three prints {}.
# The hook reads NOTHING besides the mode and worker-mode files (project and home),
# ORCH_CTX_LIMITS_FILE when CLAUDE_CODE_SESSION_ATTENDED=1,
# this session's level file <status dir>/<session_id>.level (BAJZI_STATUS_DIR /
# BAJZI_HOME pick the dir; the id is the payload's session_id, lib-saver-level.sh),
# the rules files above, those three env vars, CC_REVIEWER, BAJZI_SESSION_LEVEL, BAJZI_SANDBOX + uname -s (the
# Linux `split` hint and the split scratch line on an L2/L3 Claude session), ORCH_AMY_PROJECT (the DESIGN line) and -- under the day-run table on an
# Anthropic session -- the reviewer allow-list, $HOME/.claude/bajzi/config.json.
#
# SHARED RESOLVER: the gate, the provider check, the mode-file read and the level
# resolution live in hooks/lib-saver-level.sh (saver_resolve), which
# routing-counter.sh sources too. Its mode-file read must stay BYTE-IDENTICAL to
# the read in skills/mode/SKILL.md (see the lib's KEEP IN SYNC note).
#
# DEPENDENCY-FREE: bash, sed, awk, tr, head; node (already required by the other
# bajzi hooks) only for the reviewer allow-list, whose absence yields the stated
# fallback. It must never fail: every path exits 0 with valid JSON on stdout.

set -uo pipefail

input=$(cat 2>/dev/null || true)
cwd=$(printf '%s' "$input" | sed -n 's/.*"cwd"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)
[ -z "$cwd" ] && cwd="${CLAUDE_PROJECT_DIR:-$PWD}"

# Env first, so a test run can point at a fake plugin root.
root="${CLAUDE_PLUGIN_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

json_escape() {
    tr '\t' ' ' \
        | tr -d '\000-\010\013\014\016-\037' \
        | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' \
        | awk '{ printf "%s\\n", $0 }'
}

emit() { # $1 = systemMessage (may be empty), $2 = additionalContext
    local m c
    m=$(printf '%s' "$1" | json_escape)
    c=$(printf '%s' "$2" | json_escape)
    printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}' "$m" "$c"
}

# Gate, provider and level come from the shared resolver (also used by
# routing-counter.sh), found next to this file -- NOT via CLAUDE_PLUGIN_ROOT, which
# the tests point at a fake root. Missing lib = stay silent, never fail.
lib="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib-saver-level.sh"
# shellcheck source=lib-saver-level.sh
if ! . "$lib" 2>/dev/null || ! sid=$(saver_session_id "$input") || ! saver_resolve "$cwd" "$sid"; then
    printf '{}'
    exit 0
fi
# Prompt refresh reuses this renderer with the resolved snapshot. Its caller owns the marker.
record_told() {
    local dir tmp word="$SAVER_LEVEL"
    dir="${BAJZI_STATUS_DIR:-${BAJZI_HOME:-${HOME:-}}/.claude/bajzi/sessions}"
    case "$word" in quality|glm|tight) ;; *) word=claude ;; esac
    mkdir -p -- "$dir" || return
    tmp=$(mktemp "$dir/$sid.told.XXXXXXXX") || return
    printf '%s %s\n' "$word" "$SAVER_GATE_OPEN" > "$tmp" && mv -f -- "$tmp" "$dir/$sid.told" || rm -f -- "$tmp"
}
if [ "${1:-}" = --render-only ]; then
    SAVER_LEVEL="$2"
elif saver_safe_id "$sid"; then
    record_told 2>/dev/null || true
fi
nonanth="$SAVER_NON_ANTHROPIC"
host="$SAVER_HOST"
gpt="$SAVER_GPT"
f="$SAVER_DAYRUN_FILE"
dayrun="$SAVER_DAYRUN"

# Gate: day-run on, a level forced by the runner, or a non-Anthropic provider (a
# glm-started session is L3 whatever the mode files say). None of the three -> silent.
if [ "$SAVER_GATE_OPEN" = "no" ]; then
    printf '{}'
    exit 0
fi

mdir="$root/skills/mode"

# An external reviewer launch (dispatch.md "External reviewer" sets CC_REVIEWER=1) is a worker
# that must review: it gets its own block, never GLM-WORKER.md ("do not review").
if [ "$nonanth" = "yes" ] && [ "${CC_REVIEWER:-}" = "1" ]; then
    emit "External reviewer (dispatched headless reviewer)." "EXTERNAL REVIEWER. You were dispatched by another session as a headless reviewer. Review exactly what the prompt asks and return the findings file it specifies, with the header's reviewer: line naming your own provider (not opus). Do not orchestrate, do not dispatch sub-agents, do not write status or queue files, do not commit."
    exit 0
fi

# A dispatched worker on a non-Anthropic provider gets the worker block and nothing
# else -- and, fail-closed, never the day-run table when that block is missing.
if [ "$nonanth" = "yes" ] && [ "${CC_ROUTER_WORKER:-}" = "1" ]; then
    wb=""
    [ -f "$mdir/GLM-WORKER.md" ] && wb=$(head -20 "$mdir/GLM-WORKER.md" 2>/dev/null)
    if [ -n "$wb" ]; then
        emit "GLM worker (dispatched headless worker)." "$wb"
    else
        emit "GLM worker: GLM-WORKER.md is missing or empty; no rules injected (day-run rules withheld on a non-Anthropic provider)." ""
    fi
    exit 0
fi

level="$SAVER_LEVEL"   # env, else worker-mode file, else claude; tight when non-Anthropic
warn=""
case "$level" in
    claude | quality | light | glm | tight) ;;
    *) warn=" worker-mode unreadable ('${level:0:20}'), treated as L0."; level="claude" ;;
esac

block=""
[ "$dayrun" = "yes" ] && [ -f "$mdir/DAY-RUN-RULES.md" ] && block=$(head -80 "$mdir/DAY-RUN-RULES.md" 2>/dev/null)

# REVIEWER MODELS (spec Invariant 3): the reviewer allow-list of the served-model check, validated by
# hooks/node/lib/reviewer-models.js (the one bajzi validator; BAJZI_HOME defaults to this hook's HOME so
# the tests' fake home holds). Only on an Anthropic session -- a GLM one runs the review in the session on
# the external path and queues it only when $SAVER_QUEUE_FILE is set (GLM-SESSION.md).
# No review is launched on entry [0]: it is the MAIN-SESSION launch default (night-run MODEL, the
# supervisor tick, the day-run Fable-depletion restart); reviews go to the external reviewer
# (dispatch.md "External reviewer"), provider outages at L2 use the project reviewer. Per saver level: the REVIEWER line below.
# DESIGN: ORCH_AMY_PROJECT (the orchestrator app sets it at pane launch) picks the DESIGN line under the table.
# Invalid or unreadable list, or no node -> a stated warning plus a /bajzi:setup warning.
if [ -n "$block" ] && [ "$nonanth" = "no" ]; then
    if rv=$(BAJZI_HOME="${BAJZI_HOME:-$HOME}" node "$(dirname "$lib")/node/lib/reviewer-models.js" 2>/dev/null) && [ -n "$rv" ]; then
        block="$block
REVIEWER MODELS (allow-list of the served-model check; entry [0] is the main-session launch default, never a reviewer): $rv"
    else
        block="$block
REVIEWER MODELS: the reviewer allow-list is invalid (${rv:-node unavailable}); every Claude review is counted off-list until /bajzi:setup fixes it."
        warn="$warn reviewer allow-list invalid, run /bajzi:setup."
    fi
    # both states: the review itself is routed the same way, by saver level, so the line never contradicts the saver
    # L2/L3 first choices by writer family (not fallbacks): GPT -> G54 xhigh, GLM flash -> GPT sol medium,
    # G54 or explicit GLM Tier 1 -> GPT astra high. L2 can use the project reviewer.
    # L1 uses Opus; L0 uses the reviewer switch (no fallback card).
    case "$level" in
        quality | light) rline="bajzi:reviewer Agent with model opus, effort medium (Tier 2/3) or high (Tier 1/unknown); no fallback" ;;
        glm) rline="by writer family: GPT -> G54 xhigh; GLM flash -> GPT sol medium; G54 or explicit GLM Tier 1 -> GPT astra high; dispatch.md External reviewer; provider off: project Claude reviewer per SAVER-USE.md without a card" ;;
        tight) rline="by writer family: GPT -> G54 xhigh; GLM flash -> GPT sol medium; G54 or explicit GLM Tier 1 -> GPT astra high; dispatch.md External reviewer; no Claude reviewer at L3" ;;
        *) rline="per the reviewer switch (dispatch.md External reviewer): GPT or GLM externally; never the provider that wrote the code. For a writer match, explicit Tier 1 under glm, any other switch or a failed launch, use the bajzi:reviewer Agent with model sonnet, effort high (no fallback card)" ;;
    esac
    block="$block
REVIEWER = $rline."
    # DESIGN (the design row of the table): ORCH_AMY_PROJECT, set by the orchestrator app at pane launch, says whether
    # this is an Amy project. Only "1" is one; "0", unset or any other value keeps the Opus design sub-agent.
    if [ "${ORCH_AMY_PROJECT:-}" = "1" ]; then
        block="$block
DESIGN: Amy project -- never design on your own initiative and never dispatch Opus for it; build the plan Amy hands over; a gap in it = park + report. Exception: the owner directs design in this session himself."
    else
        block="$block
DESIGN: a critical design decision may go to an Opus sub-agent at effort high."
    fi
fi

launcher="${BAJZI_SAVER_LAUNCHER:-}"
[ -z "$launcher" ] && launcher="glm"
saver_file=""
name=""
case "$level" in
    quality | light) saver_file="SAVER-L1.md"; name="L1 (quality)" ;;
    glm) command -v "$launcher" >/dev/null 2>&1 && { saver_file="SAVER-RULES.md"; name="L2 (glm)"; } ;;
    tight)
        name="L3 (tight)"
        if [ "$gpt" = "yes" ]; then saver_file="GPT-SESSION.md"
        elif [ "$nonanth" = "yes" ]; then saver_file="GLM-SESSION.md"
        else
            # Inject the L3 wrapper, not a second copy of the table it cites.
            saver_file="SAVER-L3.md"
            [ -s "$mdir/SAVER-L3-CLAUDE.md" ] || warn="$warn SAVER-L3-CLAUDE.md missing; reinstall the bajzi plugin."
        fi ;;
esac
saver_block=""
[ -n "$saver_file" ] && [ -f "$mdir/$saver_file" ] && saver_block=$(head -40 "$mdir/$saver_file" 2>/dev/null)
# The saver md files name the worker deny-list as {{WORKER_SETTINGS}}; render the absolute path (no token survives).
saver_block="${saver_block//'{{WORKER_SETTINGS}}'/$root/lib/worker-deny.settings.json}"
if [ "$nonanth" = "no" ] && { [ "$level" = "glm" ] || [ "$level" = "tight" ]; }; then
    # Level/provider mismatch: the saver guard blocks code writing on a Claude session at L2/L3
    # (the session GLM-only coders wants: Opus at L2, Sonnet at L3, GLM writes through glm -p),
    # whether or not a saver block was injected (the L2 block needs the launcher on PATH).
    mm="L$([ "$level" = "glm" ] && echo 2 || echo 3) but this session runs on Claude: the saver guard blocks code writing here. GLM writes the code: glm -p."
    [ -n "$saver_block" ] && saver_block="$mm
$saver_block"
    warn="$warn $mm"
    # Sandboxed split session: the saver guard keeps the Edit tools out of tmp. Model context only, never the warn.
    [ -n "$saver_block" ] && [ "${BAJZI_SANDBOX:-}" = "1" ] && saver_block="$saver_block
Split session: write scratch/temp files with the Bash tool; Write/Edit reach only <project>/runtime/ and ~/.claude/projects/*/memory/ here."
    # Linux: the strict tier (Claude Code's OS sandbox) exists only in a session started with `split`,
    # which sets BAJZI_SANDBOX=1. BAJZI_UNAME: test seam for uname -s.
    # BAJZI_SPLIT=1 without BAJZI_SANDBOX: already a split session, the sandbox did not start: never "restart with split".
    if [ "${BAJZI_UNAME:-$(uname -s 2>/dev/null)}" = "Linux" ] && [ "${BAJZI_SANDBOX:-}" != "1" ]; then
        if [ "${BAJZI_SPLIT:-}" = "1" ]; then
            warn="$warn this split session has no OS sandbox: bubblewrap or socat is missing, or bwrap cannot create a namespace (on Ubuntu add an AppArmor profile for /usr/bin/bwrap); guard tier only."
        else
            warn="$warn strict tier needs the split launcher: restart this session with: split"
        fi
    fi
fi
if [ -n "$saver_block" ]; then
    override=$(node "$(dirname "$lib")/node/lib/provider-use.js" "$level" "${CLAUDE_PROJECT_DIR:-$cwd}" "$mdir" 2>/dev/null || true)
    if [ -n "$override" ]; then
        # Do not advertise a disabled GLM writer in the title or mismatch warning.
        if [[ "$override" == *"GLM off"* ]]; then
            warn="${warn//'GLM writes the code: glm -p.'/'Follow SAVER-USE.md.'}"
            saver_block="${saver_block//'GLM writes the code: glm -p.'/'Follow SAVER-USE.md.'}"
        fi
        override="${override//'{{WORKER_SETTINGS}}'/$root/lib/worker-deny.settings.json}"
        saver_block="$saver_block
$override"
    fi
    if [ -n "$block" ]; then
        block="$block

$saver_block"
    else
        block="$saver_block"
    fi
fi

# FAIL CLOSED: a non-Anthropic session without its session text (GLM-SESSION.md, GPT-SESSION.md)
# gets a warning only -- never the day-run table on its own, which says every review is Opus.
if [ "$nonanth" = "yes" ] && [ -z "$saver_block" ]; then
    emit "saver L3 rules missing ($mdir/$saver_file absent or empty) on a non-Anthropic provider; day-run rules withheld. Reinstall the bajzi plugin." ""
    exit 0
fi

if [ -z "$block" ]; then
    if [ -n "$warn" ]; then
        if [ "$dayrun" = "yes" ]; then emit "day-run mode active ($f).$warn" ""
        elif [ -n "${mm:-}" ]; then emit "saver level mismatch:$warn worker --level 0 to turn saver off." ""
        else emit "saver off:$warn" ""; fi
        exit 0
    fi
    printf '{}'
    exit 0
fi
if [ "$dayrun" = "no" ]; then
    # No day-run mode file behind us: the level came from CC_WORKER_MODE or the
    # provider check. Do NOT claim "day-run mode active" -- no day-run table is in context.
    src="CC_WORKER_MODE"
    [ "$nonanth" = "yes" ] && src="a non-Anthropic provider ($host)"
    emit "saver $name (set by $src).$warn worker --level 0 to turn saver off." "$block"
elif [ -n "$saver_block" ]; then
    [ "$nonanth" = "yes" ] && name="$name, forced by a non-Anthropic provider ($host)"
    emit "day-run mode active ($f), saver $name.$warn /bajzi:mode normal to turn day-run off; worker --level 0 to turn saver off." "$block"
else
    emit "day-run mode active ($f).$warn /bajzi:mode normal to turn it off." "$block"
fi
