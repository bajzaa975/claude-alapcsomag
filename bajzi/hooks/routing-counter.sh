#!/usr/bin/env bash
# PostToolUse(Agent) hook -- count sub-agent dispatches that bypass the saver
# level's GLM rung. It only COUNTS: it never blocks, never fails, and always
# prints exactly {} and exits 0, whatever arrives on stdin.
#
# A VIOLATION is a dispatch whose tool_input.model is
#   haiku   at level light, glm or tight (L1-L3: flash work belongs on GLM), or
#   sonnet  at level light, glm or tight (L1-L3: code belongs on GLM), or
#   opus    at level light, glm or tight (L1-L3: Claude keeps the main agent
#           only; a review goes to the external reviewer, its Claude fallback
#           to Sonnet),
# A GLM, Kimi or GPT model id (a router id `codex,<model>` or one containing `gpt`) is a non-Claude
# provider: never a violation.
# UNLESS a GLM peak refusal (cc-router, exit 75) was logged in the last 10
# minutes: then GLM was not available and falling back to Claude is correct.
# ONE exemption: subagent_type=bajzi:reviewer with model sonnet (an id of
# theirs too) is the card-approved Sonnet fallback review at L2 (dispatch.md
# `## External reviewer`; no Claude reviewer at L1/L3) -- so it
# is never a violation, at any level. Only that pair counts as exempt: the
# reviewer on haiku, and any other agent on sonnet (the writer agents,
# bajzi:implementer-risk included), is still counted. Model names match as
# substrings, so a full id (claude-haiku-4-5) counts like the alias.
#
# NO MODEL on the dispatch = the model the AGENT DEFINITION pins. For
# tool_input.subagent_type=<name> (or <plugin>:<name>) the hook reads ONLY the
# YAML frontmatter `model:` line of the first <name>.md found in, in order:
#   <cwd>/.claude/agents/            (project agents)
#   $HOME/.claude/agents/            (user agents)
#   $HOME/.claude/plugins/cache/*/<plugin>/*/agents/          (plugin:name only)
#   $HOME/.claude/plugins/marketplaces/*/plugins/<plugin>/agents/
# Fixed-depth globs, no recursive find, so the lookup stays bounded.
# `model: inherit`, no model line, or no file found = the session's own model,
# never a violation. Built-ins (Explore, general-purpose, Plan) have no file:
# Explore INHERITS the session model (Claude Code docs, "Subagents", since
# v2.1.198), so it is not counted as haiku. KNOWN GAP: agents defined some other
# way (--agents JSON, managed settings, a plugin installed outside these dirs)
# resolve to nothing and are not counted -- an under-count, never an over-count.
#
# GATE and LEVEL come from lib-saver-level.sh, the resolver the SessionStart
# hook (day-run-mode.sh) uses, so the two agree by construction: the counter
# acts only when day-run is on, OR CC_WORKER_MODE is set, OR the provider is
# non-Anthropic (which also forces level tight). With the gate closed it
# touches nothing -- a plain install must not drop runtime/ files into every
# repo the owner opens. A non-Anthropic provider opens the gate but the counter still logs nothing
# there: that host serves the Claude aliases with its own models, so no dispatch uses Claude (the
# saver guard is idle there too).
#
# REVIEWER MODEL: a tool_input.subagent_type=bajzi:reviewer dispatch whose
# SERVED model is not on the reviewer allow-list (reviewer_models, Invariant 3)
# is a violation too, whatever the level. Served = the model ids in the
# sub-agent's own transcript (<transcript_path minus .jsonl>/subagents/
# agent-<tool_response.agentId>.jsonl), else tool_response.resolvedModel; an
# invalid list has no members. Judged by node/lib/reviewer-models.js (the one
# validator); without node nothing is counted.
#
# CARD-GATED FALLBACK: the three writer agents on haiku or sonnet are a violation like
# any other, UNLESS the owner's marker ~/.claude/bajzi/fallback-ok.json has `until`
# in the future (worker --fallback-ok writes it during a GLM peak or limit
# episode) and the model fits L2 (haiku or sonnet at L2 only; no Claude fallback at L1/L3).
# Then the line is the same with fallback=<model>: a fallback the owner approved.
#
# Writes one line per violation to <cwd>/runtime/routing-violations.log:
#   <ISO-UTC> level=<level> model=<model>
#   <ISO-UTC> level=<level> fallback=<model>   (an approved Claude fallback)
#   <ISO-UTC> level=<level> reviewer-model=<served id> cause=<off-list|no-allowlist>
#   (one per off-list id; no-allowlist = the list is missing or invalid, a config
#   error rather than a routing one)
# Peak log: $CC_PEAK_LOG, else $HOME/.claude/glm-peak-refusals.log; its last
# line starts with the refusal's ISO time (cc-router writes toISOString()).
#
# stdin is parsed by json_fields (lib-json-fields.sh, shared with
# dispatch-guard.sh), a small JSON-aware awk scanner, not a regex over the whole
# payload: only tool_input.model, tool_input.subagent_type and the TOP-LEVEL
# cwd count, so a "model" key in tool_response or in the prompt text is ignored.
# The one other field is the session_id (saver_session_id, lib-saver-level.sh: the
# first "session_id" key in the first 4096 chars), which picks this session's level.
# A missing lib reads as an empty payload: nothing counted, still {}.
#
# DEPENDENCY-FREE: bash, awk, tr, head, tail, cut, date (node only for the
# reviewer check).

set -uo pipefail

input=$(cat 2>/dev/null || true)

hookdir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fields=""
# shellcheck source=lib-json-fields.sh
if . "$hookdir/lib-json-fields.sh" 2>/dev/null; then
    fields=$(printf '%s' "$input" | json_fields model cwd subagent_type)
fi

model="" cwd="" sub=""
{ IFS= read -r model; IFS= read -r cwd; IFS= read -r sub; } <<< "$fields" || true
# Log-safe model: lowercase, a conservative charset, capped.
model=$(printf '%s' "$model" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9._-' | head -c 64)
[ -z "$cwd" ] && cwd="${CLAUDE_PROJECT_DIR:-$PWD}"

lib="$hookdir/lib-saver-level.sh"
# shellcheck source=lib-saver-level.sh
if ! . "$lib" 2>/dev/null || ! saver_resolve "$cwd" "$(saver_session_id "$input")"; then
    printf '{}'
    exit 0
fi
if [ "$SAVER_GATE_OPEN" != "yes" ]; then
    printf '{}'
    exit 0
fi
# A non-Anthropic host (GLM, GPT router, Kimi) remaps the Claude aliases to its own models: no Claude quota, nothing to count (as the saver guard's idle).
if [ "$SAVER_NON_ANTHROPIC" = "yes" ]; then
    printf '{}'
    exit 0
fi
level="$SAVER_LEVEL"

# Frontmatter `model:` of an agent file: only between the opening --- (line 1)
# and the closing ---, first 40 lines at most. Prints the raw value or nothing.
fm_model() {
    head -n 40 "$1" 2>/dev/null | tr -d '\r' | awk '
        NR == 1 { if ($0 !~ /^---[ \t]*$/) exit; next }
        /^---[ \t]*$/ { exit }
        /^model[ \t]*:/ { sub(/^model[ \t]*:[ \t]*/, ""); gsub(/["\047]/, ""); sub(/[ \t]+#.*$/, ""); sub(/[ \t]+$/, ""); print; exit }'
}
# No model on the dispatch: resolve the subagent type's definition (see header).
if [ -z "$model" ] && [ -n "$sub" ]; then
    # Names only: no path separators can reach a glob.
    sub=$(printf '%s' "$sub" | tr -cd 'A-Za-z0-9._:-' | head -c 128)
    name="${sub##*:}" plug=""
    case "$sub" in *:*) plug="${sub%:*}"; plug="${plug##*:}" ;; esac
    case "$name$plug" in *..* | .*) name="" ;; esac
    if [ -n "$name" ]; then
        h="${HOME:-/nonexistent}/.claude"
        set -- "$cwd/.claude/agents/$name.md" "$h/agents/$name.md"
        if [ -n "$plug" ]; then
            set -- "$@" "$h"/plugins/cache/*/"$plug"/*/agents/"$name.md" \
                "$h"/plugins/marketplaces/*/plugins/"$plug"/agents/"$name.md"
        fi
        for f in "$@"; do
            [ -f "$f" ] || continue
            model=$(fm_model "$f" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9._-' | head -c 64)
            break
        done
        [ "$model" = "inherit" ] && model=""
    fi
fi

# Still no model = the session default (inherit, built-ins, not found): never counted.
v="no"
case "$level:$model" in
    light:*haiku* | glm:*haiku* | tight:*haiku* | light:*sonnet* | glm:*sonnet* | tight:*sonnet*) v="yes" ;;
    light:*opus* | glm:*opus* | tight:*opus*) v="yes" ;;
esac
# A GPT route (the `gpt` launcher): a router id `codex,<model>` or any id with `gpt` in it (the log-safe pass drops the
# comma, so `codex,gpt-6.2-sol` arrives as codexgpt-6.2-sol). A non-Claude provider like GLM and Kimi: never a violation.
case "$model" in codex* | *gpt*) v="no" ;; esac
# REVIEWER EXEMPTION (see header): bajzi:reviewer on sonnet is the review the level mandates.
# `sonnet[1m]` arrives as sonnet1m: the log-safe pass above drops its brackets.
if [ "$v" = "yes" ] && [ "$(printf '%s' "$sub" | tr '[:upper:]' '[:lower:]')" = "bajzi:reviewer" ]; then
    case "$model" in sonnet | sonnet1m | claude-sonnet-*) v="no" ;; esac
fi

# CARD-GATED FALLBACK: while the owner's approval ~/.claude/bajzi/fallback-ok.json has `until` in the
# future (worker --fallback-ok writes it during a GLM peak or limit episode; the saver guard reads the
# same marker), a writer agent dispatch that fits L2 (haiku or sonnet at L2 only; no Claude fallback at L1/L3) is a
# fallback the owner approved: it is logged as fallback=<model>, not as a violation.
tag="model"
case "$(printf '%s' "$sub" | tr '[:upper:]' '[:lower:]')" in
    implementer | *:implementer | implementer-risk | *:implementer-risk | fixer | *:fixer)
        until=$(sed -n 's/.*"until"[ \t]*:[ \t]*"\([^"]*\)".*/\1/p' "${HOME:-}/.claude/bajzi/fallback-ok.json" 2>/dev/null | head -n 1)
        until_s=$(date -u -d "$until" +%s 2>/dev/null || echo 0)
        case "$until_s" in '' | *[!0-9]*) until_s=0 ;; esac
        case "$level:$model" in glm:*haiku* | glm:*sonnet*) fits=1 ;; *) fits=0 ;; esac
        if [ "$v" = "yes" ] && [ "$fits" = 1 ] && [ "$until_s" -gt "$(date -u +%s 2>/dev/null || echo 0)" ]; then tag="fallback"; fi ;;
esac

if [ "$v" = "yes" ]; then
    peak="${CC_PEAK_LOG:-${HOME:-}/.claude/glm-peak-refusals.log}"
    if [ -f "$peak" ]; then
        last=$(tail -n 1 "$peak" 2>/dev/null | tr -d '\r' | cut -c1-19)
        now=$(date -u +%s 2>/dev/null || echo 0)
        then_s=$(date -u -d "$last" +%s 2>/dev/null || echo 0)
        case "$now$then_s" in *[!0-9]*) now=0; then_s=0 ;; esac
        age=$((now - then_s))
        # A refusal in the last 10 min excuses the fallback. A garbage or future
        # stamp excuses nothing.
        [ "$then_s" -gt 0 ] && [ "$age" -ge 0 ] && [ "$age" -lt 600 ] && v="no"
    fi
fi

if [ "$v" = "yes" ]; then
    { mkdir -p "$cwd/runtime" \
        && printf '%s level=%s %s=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$level" "$tag" "$model" \
            >> "$cwd/runtime/routing-violations.log"; } 2>/dev/null || true
fi

# REVIEWER MODEL (spec Invariant 3): a bajzi:reviewer dispatch whose served model
# is not on the reviewer allow-list. The one validator decides:
# node/lib/reviewer-models.js --off-list-served reads the payload, prints each
# off-list served id (log-safe) and its cause. BAJZI_HOME defaults to this hook's
# HOME, as in day-run-mode.sh. No node, or any failure -> nothing counted.
case "$(printf '%s' "$sub" | tr '[:upper:]' '[:lower:]')" in bajzi:reviewer)
    off=$(printf '%s' "$input" | BAJZI_HOME="${BAJZI_HOME:-${HOME:-}}" \
        node "$hookdir/node/lib/reviewer-models.js" --off-list-served 2>/dev/null | head -n 8) || off=""
    if [ -n "$off" ]; then
        { mkdir -p "$cwd/runtime" && while IFS=' ' read -r m c; do
            m=$(printf '%s' "$m" | tr -cd 'a-z0-9._-' | head -c 64)
            case "$c" in off-list | no-allowlist) ;; *) c="off-list" ;; esac
            [ -n "$m" ] && printf '%s level=%s reviewer-model=%s cause=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$level" "$m" "$c"
        done <<< "$off" >> "$cwd/runtime/routing-violations.log"; } 2>/dev/null || true
    fi ;;
esac
printf '{}'
exit 0
