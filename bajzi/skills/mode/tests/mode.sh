#!/usr/bin/env bash
# Black-box tests for the bajzi:mode skill (SKILL.md) and the SessionStart
# hook bajzi/hooks/day-run-mode.sh. Read-only against those files: this
# script never edits SKILL.md, DAY-RUN-RULES.md, hooks.json or the hook.
#
# Cases 1-3 pull the documented write sequence and read command verbatim out
# of SKILL.md with sed/grep and execute those exact strings against a temp
# fixture, so this test fails if SKILL.md's snippet drifts from the hook's.
# Cases 4-11 run the real hook script against a fake plugin root; case 12 runs
# the PostToolUse routing counter (hooks/routing-counter.sh), case 13 the
# PreToolUse dispatch guard (hooks/dispatch-guard.sh); case 16 the review/fix loop
# skills' deterministic core (lib/findings-cli.js) and the four SKILL.md files.
#
# The real `claude` CLI is never invoked: PATH is prefixed with a shim that
# exits 99 and drops a marker file; case 8 checks the marker never appeared.
#
# Everything lives under one mktemp -d, removed on exit by the trap.

set -uo pipefail
unset ANTHROPIC_BASE_URL CLAUDE_PROJECT_DIR CC_WORKER_MODE CC_ROUTER_WORKER BAJZI_SANDBOX BAJZI_UNAME BAJZI_SESSION_LEVEL BAJZI_SPLIT BAJZI_HOME BAJZI_STATUS_DIR BAJZI_SAVER_LAUNCHER ORCH_AMY_PROJECT   # the test process may itself run in a GLM/night-run/split/day-run/Amy-project session

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BAJZI_DIR="$(cd "$MODE_DIR/../.." && pwd)"
SKILL_MD="$MODE_DIR/SKILL.md"
RULES_MD="$MODE_DIR/DAY-RUN-RULES.md"
SAVER_MD="$MODE_DIR/SAVER-RULES.md"
HOOK_SH="$BAJZI_DIR/hooks/day-run-mode.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

FAKE_HOME="$TMP/home"
FAKE_CWD="$TMP/cwd"
FAKE_ROOT="$TMP/plugin-root"
ALT_ROOT="$TMP/plugin-root-norules"
NOSAVER_ROOT="$TMP/plugin-root-nosaver"
SHIM_DIR="$TMP/shim"
MARKER="$TMP/claude-was-invoked"

mkdir -p "$FAKE_HOME/.claude" "$FAKE_CWD/runtime" "$FAKE_ROOT/skills/mode" \
    "$ALT_ROOT/skills/mode" "$NOSAVER_ROOT/skills/mode" "$SHIM_DIR"
ln -s "$RULES_MD" "$FAKE_ROOT/skills/mode/DAY-RUN-RULES.md"
ln -s "$SAVER_MD" "$FAKE_ROOT/skills/mode/SAVER-RULES.md"
# day-run rules only -- no SAVER-RULES.md, for case 10f
ln -s "$RULES_MD" "$NOSAVER_ROOT/skills/mode/DAY-RUN-RULES.md"

cat > "$SHIM_DIR/claude" <<SHIM
#!/usr/bin/env bash
touch "$MARKER"
exit 99
SHIM
chmod +x "$SHIM_DIR/claude"
export PATH="$SHIM_DIR:$PATH"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf 'ok - %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'FAIL - %s -- %s\n' "$1" "${2:-}"; }

# JSON validation, stdin = the candidate document. Uses whatever interpreter the
# machine has; with none of them present it cannot assert and reports success.
JSON_CHECK=""
for c in python python3 node; do
    command -v "$c" >/dev/null 2>&1 && JSON_CHECK="$c" && break
done
json_ok() {
    case "$JSON_CHECK" in
        python | python3) "$JSON_CHECK" -c 'import json,sys; json.load(sys.stdin)' >/dev/null 2>&1 ;;
        node) node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>JSON.parse(s))' \
            >/dev/null 2>&1 ;;
        *) cat >/dev/null; return 0 ;;
    esac
}

# --- extraction: SKILL.md's documented write sequence and read command ---

extract_write_block() {
    local fence_lines=() i=0 start end candidate
    while IFS= read -r n; do fence_lines+=("$n"); done \
        < <(grep -n '^```$' "$SKILL_MD" | cut -d: -f1)
    while [ "$i" -lt "${#fence_lines[@]}" ]; do
        start="${fence_lines[$i]}"
        end="${fence_lines[$((i + 1))]:-}"
        [ -z "$end" ] && break
        candidate="$(sed -n "$((start + 1)),$((end - 1))p" "$SKILL_MD")"
        if printf '%s' "$candidate" | grep -q 'mkdir -p'; then
            printf '%s' "$candidate"
            return 0
        fi
        i=$((i + 2))
    done
    return 1
}

extract_read_cmd() {
    grep -n '^`head -1 "<file>"' "$SKILL_MD" | head -1 | cut -d: -f2- \
        | sed -e 's/^`//' -e 's/`$//'
}

run_write() { # $1 = target dir, $2 = mode word
    local block
    block="$(extract_write_block)" || return 1
    block="${block//<dir>/$1}"
    block="${block//<mode>/$2}"
    bash -c "$block"
}

read_mode() { # $1 = file path -> prints the resolved mode word
    local cmd
    cmd="$(extract_read_cmd)"
    cmd="${cmd//<file>/$1}"
    eval "$cmd"
}

# --- cases 1-2: documented write sequence, target $HOME/.claude ---

run_write "$FAKE_HOME/.claude" "day-run"
exp="$TMP/expected"
printf '%s\n' "day-run" > "$exp"
if cmp -s "$exp" "$FAKE_HOME/.claude/bajzi-mode"; then
    pass "1 day-run write: file is exactly 'day-run\\n'"
else
    fail "1 day-run write" "content: $(cat "$FAKE_HOME/.claude/bajzi-mode" 2>/dev/null)"
fi

run_write "$FAKE_HOME/.claude" "normal"
printf '%s\n' "normal" > "$exp"
if cmp -s "$exp" "$FAKE_HOME/.claude/bajzi-mode"; then
    pass "2 normal write: overwrites to exactly 'normal\\n'"
else
    fail "2 normal write" "content: $(cat "$FAKE_HOME/.claude/bajzi-mode" 2>/dev/null)"
fi
shopt -s nullglob
strays=("$FAKE_HOME/.claude"/.bajzi-mode.*)
shopt -u nullglob
if [ "${#strays[@]}" -eq 0 ]; then
    pass "2 normal write: no stray .bajzi-mode.* temp file"
else
    fail "2 normal write: stray temp file left behind" "${strays[*]}"
fi

# --- case 3: resolution order (project file wins) + the documented read ---

printf '%s\n' "day-run" > "$FAKE_CWD/runtime/bajzi-mode"
printf '%s\n' "normal" > "$FAKE_HOME/.claude/bajzi-mode"
if [ -s "$FAKE_CWD/runtime/bajzi-mode" ]; then
    src="runtime/bajzi-mode"; f="$FAKE_CWD/runtime/bajzi-mode"
else
    src="~/.claude/bajzi-mode"; f="$FAKE_HOME/.claude/bajzi-mode"
fi
mode="$(read_mode "$f")"
if [ "$mode" = "day-run" ] && [ "$src" = "runtime/bajzi-mode" ]; then
    pass "3 status: project file wins (day-run, runtime/bajzi-mode)"
else
    fail "3 status: project override" "mode=$mode src=$src"
fi

rm -f "$FAKE_CWD/runtime/bajzi-mode"
if [ -s "$FAKE_CWD/runtime/bajzi-mode" ] 2>/dev/null; then
    src="runtime/bajzi-mode"; f="$FAKE_CWD/runtime/bajzi-mode"
else
    src="~/.claude/bajzi-mode"; f="$FAKE_HOME/.claude/bajzi-mode"
fi
mode="$(read_mode "$f")"
if [ "$mode" = "normal" ] && [ "$src" = "~/.claude/bajzi-mode" ]; then
    pass "3 status: falls back to user file (normal, ~/.claude/bajzi-mode)"
else
    fail "3 status: fallback" "mode=$mode src=$src"
fi

# --- cases 4-9: the real hook ---

run_hook() { # $1 = cwd, $2 = home, $3 = plugin root
    printf '{"cwd":"%s"}' "$1" | CLAUDE_PLUGIN_ROOT="$3" HOME="$2" bash "$HOOK_SH"
}

rm -f "$FAKE_CWD/runtime/bajzi-mode"

# case 4: project override wins, both directions
printf '%s\n' "normal" > "$FAKE_CWD/runtime/bajzi-mode"
printf '%s\n' "day-run" > "$FAKE_HOME/.claude/bajzi-mode"
out="$(run_hook "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
if [ "$out" = "{}" ]; then
    pass "4 project=normal over user=day-run -> {}"
else
    fail "4 project=normal over user=day-run" "$out"
fi

printf '%s\n' "day-run" > "$FAKE_CWD/runtime/bajzi-mode"
printf '%s\n' "normal" > "$FAKE_HOME/.claude/bajzi-mode"
out="$(run_hook "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
if [ "$out" != "{}" ] && printf '%s' "$out" | grep -q 'DAY-RUN MODE'; then
    pass "4 project=day-run over user=normal -> block"
else
    fail "4 project=day-run over user=normal" "$out"
fi

# case 5: {} for normal/absent/empty/garbage; block only for day-run
rm -f "$FAKE_CWD/runtime/bajzi-mode"
for val in "normal" "garbage-word"; do
    printf '%s\n' "$val" > "$FAKE_HOME/.claude/bajzi-mode"
    out="$(run_hook "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
    if [ "$out" = "{}" ]; then
        pass "5 mode=$val -> {}"
    else
        fail "5 mode=$val" "$out"
    fi
done
: > "$FAKE_HOME/.claude/bajzi-mode"
out="$(run_hook "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
if [ "$out" = "{}" ]; then
    pass "5 empty mode file -> {}"
else
    fail "5 empty mode file" "$out"
fi
rm -f "$FAKE_HOME/.claude/bajzi-mode"
out="$(run_hook "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
if [ "$out" = "{}" ]; then
    pass "5 absent mode file -> {}"
else
    fail "5 absent mode file" "$out"
fi
printf '%s\n' "day-run" > "$FAKE_HOME/.claude/bajzi-mode"
out="$(run_hook "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
if [ "$out" != "{}" ] && printf '%s' "$out" | grep -q 'DAY-RUN MODE'; then
    pass "5 mode=day-run -> block (contrast case)"
else
    fail "5 mode=day-run" "$out"
fi

# case 6: whitespace/uppercase tolerance
printf '  DAY-RUN \n' > "$FAKE_HOME/.claude/bajzi-mode"
out="$(run_hook "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
if [ "$out" != "{}" ] && printf '%s' "$out" | grep -q 'DAY-RUN MODE'; then
    pass "6 '  DAY-RUN <space>\\n' normalizes to day-run"
else
    fail "6 whitespace/uppercase tolerance" "$out"
fi

# case 7: output length caps
ac="$(printf '%s' "$out" | sed -n 's/.*"additionalContext":"\(.*\)"}}$/\1/p')"
nlines="$(printf '%s' "$ac" | grep -o '\\n' | wc -l)"
if [ "$nlines" -le 85 ]; then
    pass "7 additionalContext <= 85 lines ($nlines)"
else
    fail "7 additionalContext line count" "$nlines"
fi
rules_lines="$(grep -c '' "$RULES_MD")"
if [ "$rules_lines" -le 80 ]; then
    pass "7 DAY-RUN-RULES.md <= 80 lines ($rules_lines)"
else
    fail "7 DAY-RUN-RULES.md line count" "$rules_lines"
fi
rules_bytes="$(wc -c < "$RULES_MD" | tr -d ' ')"
if [ "$rules_lines" -le 48 ] && [ "$rules_bytes" -le 5320 ]; then   # 5320: the gpt build row, default build Astra low (48 lines, 5310 bytes)
    pass "7 DAY-RUN-RULES.md <= 48 lines and <= 5320 bytes ($rules_lines/$rules_bytes)"
else
    fail "7 DAY-RUN-RULES.md size budget" "$rules_lines lines $rules_bytes bytes"
fi
grep -qF -- '-> recommended:' "$RULES_MD" && pass "7 rules keep: owner-question format" || fail "7 owner-question format" "missing"
grep -q 'Sub-agent tiers below are fixed regardless of ORCH' "$RULES_MD" && pass "7 rules keep: sub-agent tiers fixed regardless of ORCH" || fail "7 tiers-fixed rule" "missing"
for kp in 'two verdicts per task: spec compliance, quality' 'when it is FINISHED' 'never a full id' 'REVIEW LOOP, every development' 'DIRECT-EDIT THRESHOLD, all four' 'ESCALATION LADDER' 'fresh sonnet r2 (new sub-agent)' 'FABLE DEPLETION' 'Only three questions allowed' 'Day-run never merges' '## Owner tasks'; do
    grep -qF -- "$kp" "$RULES_MD" && pass "7 rules keep: $kp" || fail "7 rule missing" "$kp"
done
# every ALL-CAPS-ONLY label SAVER-*.md cites (e.g. ORCH-ONLY) must exist in the base rules
for lbl in $(grep -ho '[A-Z]\{3,\}-ONLY' "$MODE_DIR"/SAVER-*.md | sort -u); do
    grep -qF -- "$lbl" "$RULES_MD" && pass "7 SAVER label $lbl exists in DAY-RUN-RULES.md" || fail "7 SAVER label $lbl missing from DAY-RUN-RULES.md" "cited but absent"
done
# level 2's display name is "optimized", never "balanced"
if grep -qi 'balanced' "$MODE_DIR"/SAVER-*.md; then fail "7 SAVER-*.md call a level balanced" "$(grep -li balanced "$MODE_DIR"/SAVER-*.md | tr '\n' ' ')"; else pass "7 SAVER-*.md never call level 2 balanced"; fi
# the hook's head cap must not silently truncate the rules file again
last_rule="$(tail -n 1 "$RULES_MD" | tr -d '\r')"
last_rule="${last_rule##*\" }"  # JSON escapes quotes; match the text after the last one
if printf '%s' "$out" | grep -qF -- "$last_rule"; then
    pass "7 last line of DAY-RUN-RULES.md survives the head cap"
else
    fail "7 rules file truncated by the head cap" "missing last rules line"
fi
if printf '%s' "$out" | json_ok; then
    pass "7 day-run output is valid JSON"
else
    fail "7 day-run output is not valid JSON" "$out"
fi

# case 9: missing DAY-RUN-RULES.md emits {} rather than failing
out="$(run_hook "$FAKE_CWD" "$FAKE_HOME" "$ALT_ROOT")"
rc=$?
if [ "$rc" -eq 0 ] && [ "$out" = "{}" ]; then
    pass "9 missing DAY-RUN-RULES.md -> {} (exit 0)"
else
    fail "9 missing DAY-RUN-RULES.md" "rc=$rc out=$out"
fi

# --- case 10: saver mode (the GLM rung) ---
#
# Saver mode is driven by $HOME/.claude/worker-mode, written by the owner's
# `worker` wrapper. HOME is the fake one for every call below, so the real
# ~/.claude/worker-mode is never read or written. BAJZI_SAVER_LAUNCHER replaces
# the `glm` name in the hook's PATH probe: "bash" is a command that certainly
# exists, the xyz name is one that certainly does not.

run_hook_saver() { # $1 = cwd, $2 = home, $3 = plugin root, $4 = launcher name
    printf '{"cwd":"%s"}' "$1" \
        | CLAUDE_PLUGIN_ROOT="$3" HOME="$2" BAJZI_SAVER_LAUNCHER="$4" bash "$HOOK_SH"
}

WM="$FAKE_HOME/.claude/worker-mode"
rm -f "$FAKE_CWD/runtime/bajzi-mode"
printf '%s\n' "day-run" > "$FAKE_HOME/.claude/bajzi-mode"

printf '%s\n' "glm" > "$WM"
out="$(run_hook_saver "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "bash")"
if printf '%s' "$out" | grep -q 'SAVER LEVEL L2'; then
    pass "10a day-run + worker-mode=glm -> SAVER LEVEL L2"
else
    fail "10a day-run + worker-mode=glm" "no SAVER LEVEL L2 in additionalContext"
fi
if printf '%s' "$out" | grep -q 'model: glm -- saver mode'; then
    pass "10a saver block carries the glm dispatch line"
else
    fail "10a saver dispatch line missing" "no 'model: glm -- saver mode' line"
fi
if printf '%s' "$out" | grep -q 'saver L2 (glm)'; then
    pass "10a systemMessage reports saver mode"
else
    fail "10a systemMessage" "$(printf '%s' "$out" | sed -n 's/.*"systemMessage":"\([^"]*\)".*/\1/p')"
fi
if printf '%s' "$out" | json_ok; then
    pass "10a saver output is valid JSON"
else
    fail "10a saver output is not valid JSON" "$out"
fi

printf '%s\n' "claude" > "$WM"
out="$(run_hook_saver "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "bash")"
if [ "$out" != "{}" ] && ! printf '%s' "$out" | grep -q 'SAVER LEVEL'; then
    pass "10b worker-mode=claude -> day-run block, no SAVER LEVEL"
else
    fail "10b worker-mode=claude" "$out"
fi

rm -f "$WM"
out="$(run_hook_saver "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "bash")"
if [ "$out" != "{}" ] && ! printf '%s' "$out" | grep -q 'SAVER LEVEL'; then
    pass "10c no worker-mode file -> day-run block, no SAVER LEVEL"
else
    fail "10c no worker-mode file" "$out"
fi

printf '%s\n' "glm" > "$WM"
out="$(run_hook_saver "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "definitely-not-a-command-xyz")"
if [ "$out" != "{}" ] && ! printf '%s' "$out" | grep -q 'SAVER LEVEL'; then
    pass "10d worker-mode=glm but launcher absent -> no SAVER LEVEL"
else
    fail "10d launcher absent" "$out"
fi

printf '%s\n' "normal" > "$FAKE_HOME/.claude/bajzi-mode"
out="$(run_hook_saver "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "bash")"
if [ "$out" = "{}" ]; then
    pass "10e mode=normal + worker-mode=glm -> {} (saver never fires alone)"
else
    fail "10e mode=normal + worker-mode=glm" "$out"
fi

# 10f: every saver condition true, but the plugin root has no SAVER-RULES.md.
# The day-run block must still be emitted, plain -- saver silently stays off.
printf '%s\n' "day-run" > "$FAKE_HOME/.claude/bajzi-mode"
printf '%s\n' "glm" > "$WM"
out="$(run_hook_saver "$FAKE_CWD" "$FAKE_HOME" "$NOSAVER_ROOT" "bash")"
if printf '%s' "$out" | json_ok; then
    pass "10f missing SAVER-RULES.md: output is valid JSON"
else
    fail "10f missing SAVER-RULES.md: invalid JSON" "$out"
fi
if printf '%s' "$out" | grep -q 'DAY-RUN MODE' \
    && ! printf '%s' "$out" | grep -q 'SAVER LEVEL'; then
    pass "10f missing SAVER-RULES.md -> day-run block, no SAVER LEVEL"
else
    fail "10f missing SAVER-RULES.md" "$out"
fi
if ! printf '%s' "$out" | grep -qiE 'saver (L[0-9]|level|off)'; then
    pass "10f systemMessage is the plain day-run one"
else
    fail "10f systemMessage claims a saver level" \
        "$(printf '%s' "$out" | sed -n 's/.*"systemMessage":"\([^"]*\)".*/\1/p')"
fi
rm -f "$WM"

# --- case 11: saver levels ---
#
# The level comes from CC_WORKER_MODE (runner), else $HOME/.claude/worker-mode;
# a z.ai provider (ANTHROPIC_BASE_URL) forces L3, or the GLM-worker block when
# CC_ROUTER_WORKER=1. run_hook_env scrubs all three and sets only what the case
# passes. Every output must also be valid JSON (the hook must never fail).
run_hook_env() { # $1 = cwd, $2 = home, $3 = plugin root, then KEY=VALUE pairs
    local c="$1" h="$2" r="$3"; shift 3
    printf '{"cwd":"%s"}' "$c" | env -u ANTHROPIC_BASE_URL -u CC_ROUTER_WORKER -u CC_WORKER_MODE -u BAJZI_SPLIT -u BAJZI_SANDBOX \
        HOME="$h" CLAUDE_PLUGIN_ROOT="$r" BAJZI_SAVER_LAUNCHER=bash "$@" bash "$HOOK_SH"
}
for f in SAVER-L1.md SAVER-L3.md GLM-SESSION.md GPT-SESSION.md GLM-WORKER.md; do ln -sf "$MODE_DIR/$f" "$FAKE_ROOT/skills/mode/$f"; done
ZAI=ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic
rm -f "$FAKE_CWD/runtime/bajzi-mode"
printf 'day-run\n' > "$FAKE_HOME/.claude/bajzi-mode"
expect() { # $1 name, $2 output, $3 must-contain, $4 must-not-contain (optional); also asserts valid JSON
    if printf '%s' "$2" | grep -q -- "$3" && { [ -z "${4:-}" ] || ! printf '%s' "$2" | grep -q -- "$4"; } \
        && printf '%s' "$2" | json_ok; then pass "$1"; else fail "$1" "$2"; fi
}
# expect_msg: the same must / must-not check on the systemMessage alone (not JSON, so no json_ok).
expect_msg() { # $1 name, $2 full hook output, $3 must-contain, $4 must-not-contain (optional)
    local m; m=$(printf '%s' "$2" | sed -n 's/.*"systemMessage":"\([^"]*\)".*/\1/p')
    if printf '%s' "$m" | grep -q -- "$3" && { [ -z "${4:-}" ] || ! printf '%s' "$m" | grep -q -- "$4"; }; then
        pass "$1"; else fail "$1" "$m"; fi
}
printf 'light\n' > "$FAKE_HOME/.claude/worker-mode"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
expect "11a file=light -> L1 block" "$out" 'SAVER LEVEL L1' 'SAVER LEVEL L2'
expect "11a day-run table kept alongside L1" "$out" 'ROUTING TABLE'
expect_msg "11a systemMessage names L1" "$out" 'saver L1 (light)'
printf 'glm\n' > "$FAKE_HOME/.claude/worker-mode"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
expect "11b file=glm -> L2 block" "$out" 'SAVER LEVEL L2' 'SAVER LEVEL L1'
expect "11c env beats file" "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=light)" 'SAVER LEVEL L1' 'SAVER LEVEL L2'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=light "$ZAI")"
expect "11d z.ai provider beats level=light -> L3" "$out" 'SAVER LEVEL L3' 'SAVER LEVEL L1'
expect_msg "11d systemMessage names L3" "$out" 'saver L3 (tight)'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$ZAI" CC_ROUTER_WORKER=1)"
expect "11e z.ai + CC_ROUTER_WORKER=1 -> GLM worker, no day-run table" "$out" 'GLM WORKER' 'ROUTING TABLE'
expect "11e worker gets no saver level block" "$out" 'GLM WORKER' 'SAVER LEVEL'
expect_msg "11e systemMessage names the GLM worker" "$out" 'GLM worker'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" ANTHROPIC_BASE_URL=https://api.kimi.ai/coding/ CC_ROUTER_WORKER=1 CC_REVIEWER=1)"
expect "11e2 external reviewer launch (CC_REVIEWER=1) -> reviewer block, no 'do not review'" "$out" 'EXTERNAL REVIEWER' 'do not review'
expect "11e2 reviewer gets no day-run table" "$out" 'EXTERNAL REVIEWER' 'ROUTING TABLE'
expect "11e' CC_ROUTER_WORKER=1 on Claude provider -> ignored, L2 as usual" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_ROUTER_WORKER=1)" 'SAVER LEVEL L2' 'GLM WORKER'
expect "11e'' Claude session at tight -> L3 text" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=tight)" 'SAVER LEVEL L3' 'SAVER LEVEL L2'
printf 'banana\n' > "$FAKE_HOME/.claude/worker-mode"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
expect "11f garbage level on Claude -> no saver block + warning" "$out" 'treated as L0' 'SAVER LEVEL'
expect "11f day-run table still injected" "$out" 'ROUTING TABLE'
printf 'normal\n' > "$FAKE_HOME/.claude/bajzi-mode"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=tight)"
expect "11g day-run off but runner set CC_WORKER_MODE=tight -> L3 still injected" "$out" 'SAVER LEVEL L3' 'ROUTING TABLE'
expect_msg "11g systemMessage does not claim day-run" "$out" 'CC_WORKER_MODE' 'day-run mode active'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
[ "$out" = "{}" ] && pass "11h day-run off, no env -> {} (bare install stays silent)" || fail "11h" "$out"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$ZAI")"
expect "11i day-run off, no env, z.ai provider -> L3 block, no day-run table" "$out" 'SAVER LEVEL L3' 'ROUTING TABLE'
expect_msg "11i systemMessage credits the non-Anthropic provider" "$out" 'non-Anthropic provider (api.z.ai)'
printf 'day-run\n' > "$FAKE_HOME/.claude/bajzi-mode"; rm -f "$FAKE_HOME/.claude/worker-mode"

# 11j: FAIL CLOSED. Non-Anthropic provider, day-run on, but no GLM-SESSION.md /
# GLM-WORKER.md in the plugin root (NOSAVER_ROOT has DAY-RUN-RULES.md only):
# the day-run table ("review a diff -> OPUS 5.5") must NOT reach a GLM session.
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$NOSAVER_ROOT" "$ZAI")"
expect "11j z.ai + day-run on + L3 file absent -> no day-run table" "$out" 'GLM-SESSION.md absent or empty' 'ROUTING TABLE'
expect "11j no DAY-RUN MODE text either" "$out" 'withheld' 'DAY-RUN MODE'
expect_msg "11j systemMessage says the L3 rules are missing" "$out" 'L3 rules missing'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$NOSAVER_ROOT" "$ZAI" CC_ROUTER_WORKER=1)"
expect "11j' worker + worker file absent -> warning, no day-run table" "$out" 'GLM-WORKER.md is missing' 'ROUTING TABLE'

# 11k-11n: provider detection = the HOST of ANTHROPIC_BASE_URL, lowercased.
L1ENV=CC_WORKER_MODE=light
expect "11k uppercase z.ai URL -> L3" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$L1ENV" ANTHROPIC_BASE_URL=HTTPS://API.Z.AI/api/anthropic)" 'SAVER LEVEL L3' 'SAVER LEVEL L1'
expect "11k' uppercase Anthropic URL -> still Anthropic (L1)" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$L1ENV" ANTHROPIC_BASE_URL=HTTPS://API.ANTHROPIC.COM)" 'SAVER LEVEL L1' 'SAVER LEVEL L3'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$L1ENV" ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic)"
expect "11l api.deepseek.com -> L3" "$out" 'SAVER LEVEL L3' 'SAVER LEVEL L1'
expect_msg "11l systemMessage names the deepseek host" "$out" 'api.deepseek.com'
expect "11l' deepseek + CC_ROUTER_WORKER=1 -> worker block" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic CC_ROUTER_WORKER=1)" 'GLM WORKER' 'ROUTING TABLE'
expect "11m https://api.anthropic.com -> normal level resolution (L1)" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$L1ENV" ANTHROPIC_BASE_URL=https://api.anthropic.com)" 'SAVER LEVEL L1' 'SAVER LEVEL L3'
expect "11m' anthropic.com with port and path -> L1" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$L1ENV" ANTHROPIC_BASE_URL=https://api.anthropic.com:443/v1)" 'SAVER LEVEL L1' 'SAVER LEVEL L3'
expect "11m'' userinfo on the real Anthropic host (user:pw@api.anthropic.com) -> L1" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$L1ENV" ANTHROPIC_BASE_URL=https://user:pw@api.anthropic.com/v1)" 'SAVER LEVEL L1' 'SAVER LEVEL L3'
expect "11n query-string trick (?u=api.anthropic.com) -> L3" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$L1ENV" 'ANTHROPIC_BASE_URL=https://evil.example/?u=api.anthropic.com')" 'SAVER LEVEL L3' 'SAVER LEVEL L1'
expect "11n' userinfo trick (api.anthropic.com@evil.example) -> L3" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$L1ENV" 'ANTHROPIC_BASE_URL=https://api.anthropic.com@evil.example/')" 'SAVER LEVEL L3' 'SAVER LEVEL L1'
expect "11n'' lookalike host (notanthropic.com) -> L3" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$L1ENV" ANTHROPIC_BASE_URL=https://notanthropic.com)" 'SAVER LEVEL L3' 'SAVER LEVEL L1'
# Node's URL parser reads `\` as `/` for http(s), so this one connects to evil.com.
expect "11n''' backslash trick (evil.com<backslash>@api.anthropic.com) -> L3" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$L1ENV" 'ANTHROPIC_BASE_URL=https://evil.com\@api.anthropic.com/')" 'SAVER LEVEL L3' 'SAVER LEVEL L1'

# 11o: a leading UTF-8 BOM on the worker-mode file is ignored.
printf '\357\273\277glm\r\n' > "$FAKE_HOME/.claude/worker-mode"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
expect "11o BOM-prefixed 'glm' worker-mode -> L2" "$out" 'SAVER LEVEL L2' 'treated as L0'
rm -f "$FAKE_HOME/.claude/worker-mode"

# 11p: the env level is normalised like the file.
expect "11p CC_WORKER_MODE=TIGHT -> L3" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=TIGHT)" 'SAVER LEVEL L3' 'treated as L0'

# 11q: level/provider mismatch line (L2/L3 on Claude); absent on a GLM provider.
MM='but this session runs on Claude: the saver guard blocks code writing here. GLM writes the code: glm -p.'
printf 'day-run
' > "$FAKE_HOME/.claude/bajzi-mode"; printf 'glm
' > "$FAKE_HOME/.claude/worker-mode"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT")"
expect "11q L2 on Claude: mismatch line in the saver block" "$out" "L2 $MM"
expect_msg "11q L2 on Claude: mismatch line in the systemMessage" "$out" "L2 $MM"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=tight)"
expect "11q L3 on Claude: mismatch line in the saver block" "$out" "L3 $MM"
expect_msg "11q L3 on Claude: mismatch line in the systemMessage" "$out" "L3 $MM"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$ZAI")"
expect "11q GLM provider: no mismatch line" "$out" 'SAVER LEVEL L3' "$MM"
# 11q2: launcher missing -> no saver block at L2, but the gate is open: the mismatch line still shows.
printf 'glm
' > "$FAKE_HOME/.claude/worker-mode"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_SAVER_LAUNCHER=bajzi-no-such-launcher-xyz)"
expect_msg "11q2 L2 on Claude, launcher missing: mismatch line in the systemMessage" "$out" "L2 $MM"
rm -f "$FAKE_HOME/.claude/bajzi-mode"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=glm BAJZI_SAVER_LAUNCHER=bajzi-no-such-launcher-xyz)"
expect_msg "11q2b day-run off, L2 on Claude, launcher missing: mismatch line" "$out" "L2 $MM"
expect_msg "11q2b day-run off: no 'saver off', names worker --level 0" "$out" 'worker --level 0' 'saver off:'
printf 'day-run
' > "$FAKE_HOME/.claude/bajzi-mode"
# 11q4: on Linux (BAJZI_UNAME forces it; Git Bash says MINGW) an L2/L3 Claude session that is not a
# sandboxed `split` session (no BAJZI_SANDBOX=1) is told the strict tier needs the split launcher.
SPL='strict tier needs the split launcher: restart this session with: split'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=glm BAJZI_UNAME=Linux)"
expect_msg "11q4 Linux, L2 on Claude: split hint in the systemMessage" "$out" "$SPL"
expect "11q4 Linux, L2 on Claude: valid JSON" "$out" 'SAVER LEVEL L2'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=tight BAJZI_UNAME=Linux)"
expect_msg "11q4 Linux, L3 on Claude: split hint" "$out" "$SPL"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=glm BAJZI_UNAME=Linux BAJZI_SANDBOX=1)"
expect_msg "11q4 Linux split session (BAJZI_SANDBOX=1): no split hint" "$out" "L2 $MM" "$SPL"
# A session already started with split (BAJZI_SPLIT=1) but without the sandbox (BAJZI_SANDBOX unset: bwrap/socat missing, or the bwrap probe failed)
# is never told to restart with split; the hint names what is missing.
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=glm BAJZI_UNAME=Linux BAJZI_SPLIT=1)"
expect_msg "11q4 Linux split session without the sandbox: no 'restart with split'" "$out" "L2 $MM" "$SPL"
expect_msg "11q4 Linux split session without the sandbox: hint names bubblewrap/socat and the bwrap probe" "$out" 'split session has no OS sandbox: bubblewrap or socat is missing, or bwrap cannot create a namespace'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=glm BAJZI_UNAME=MINGW64_NT-10.0)"
expect_msg "11q4 not Linux: no split hint" "$out" "L2 $MM" "$SPL"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=glm BAJZI_UNAME=Linux "$ZAI")"
expect_msg "11q4 Linux, GLM provider: no split hint" "$out" 'saver L3' "$SPL"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=light BAJZI_UNAME=Linux)"
expect_msg "11q4 Linux, L1: no split hint" "$out" 'saver L1' "$SPL"
# 11q5: a sandboxed split session (BAJZI_SANDBOX=1, the saver guard's tmp rule) gets the scratch line in the saver block (model context), never in the systemMessage.
SCR='Split session: write scratch/temp files with the Bash tool'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=glm BAJZI_SANDBOX=1)"
expect "11q5 BAJZI_SANDBOX=1: scratch line in the saver block" "$out" "$SCR"
expect_msg "11q5 BAJZI_SANDBOX=1: scratch line not in the systemMessage" "$out" "L2 $MM" "$SCR"
expect "11q5 no BAJZI_SANDBOX: no scratch line" "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=glm)" 'SAVER LEVEL L2' "$SCR"
expect "11q5 BAJZI_SPLIT=1 alone (no sandbox): no scratch line" "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=glm BAJZI_SPLIT=1)" 'SAVER LEVEL L2' "$SCR"
# 11q3: at L2 and L3 a GLM peak exit (75) or the GLM 5-hour limit (76) never falls back to Claude on its own: the task parks
# and ONE owner card per episode decides; after `worker --fallback-ok` the table's Claude fallback column runs. At L1 the same
# card parks the task and the main session then does it itself (no writer agent at L1, so no fallback column there).
# (a dispatch line wraps `<task>` in quotes; the hook's JSON escapes them, so a pattern hops each with .*)
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=tight)"
expect "11q3 L3 on Claude: the manual Claude main, started with worker --claude; no GLM-session text" "$out" 'worker --claude' 'THIS SESSION RUNS ON GLM'
expect "11q3a L3: the L1 table runs unchanged; the default L3 main is the GPT session" "$out" 'runs the L1 table (SAVER-L1.md) unchanged' 'L3 TABLE, task -> GLM rung'
expect "11q3b L3: a session switched to L3 on Opus asks the owner for /model sonnet" "$out" 'A session that reached L3 through a level switch while on Opus: ask the owner to run /model sonnet\.'
expect "11q3c L3: reviews on the Kimi external path, Tier 1 max; no in-session table" "$out" 'the Kimi external reviewer.*effort high, Tier 1 max' 'review runs IN THIS SESSION'
expect "11q3d L3: the guard passes plan-critic on Fable and web-fetch on Haiku" "$out" 'web-fetch on Haiku' 'Explore agent is allowed'
expect "11q3e L3: bulk work warns for a week, then is refused" "$out" 'warns.*for a week, then is refused'
expect "11q3f L3: code writes refused on the main thread" "$out" 'code writes (Edit/Write and the shell write forms) are refused'
expect "11q3g L3: checker != writer, by family" "$out" 'CHECKER != WRITER, by family (GLM, GPT, Claude, Kimi)'
expect "11q3h L3: a night run stays GLM-only; no Claude fallback column" "$out" 'a night run stays GLM-only' 'use the FALLBACK column'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$ZAI")"
expect "11q3 L3 on a GLM session: no Claude fallback" "$out" 'No Claude fallback from a GLM session' 'worker --fallback-ok'
expect "11q3' GLM session keeps its table (locate on glm_model, Tier 1 at effort max) and the in-session Kimi review" "$out" 'locate / map / search -> glm_model (glm-5.4\[1m\], NOT flash), effort high' 'review / check, every tier'
expect "11q3a GLM session: a glm failure on a write -> the GPT fallback first (astra low simple, astra high risky) before park" "$out" 'for a WRITE or FIX the GPT fallback first' 'do the task YOURSELF'
expect "11q3b GLM session: GPT down too -> park the task and report it" "$out" 'GPT down too -> park the task and report it'
expect "11q3c GLM session: the ladder names the GPT fallback before park" "$out" 'glm r1 -> glm r2 -> for a WRITE or FIX the GPT fallback -> park'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=glm)"
# 11q6: the L2 table (SAVER-RULES.md): task -> GLM rung, effort -> Claude fallback after the owner's card approval.
expect "11q6 L2 table: main session = Claude Opus, effort medium; never writes code, never checks" "$out" 'main session -> Claude Opus, effort medium (never writes code, never checks)\.'
expect "11q6' L2 table: locate = flash, effort high -> Claude Haiku, effort low, no card -> GPT sol low" "$out" 'locate / map / search -> flash, effort high: FLASH -> Claude Haiku, effort low (read-only Explore/Agent, model haiku; no card) -> GPT sol low'
expect "11q6a L2: exit 75 or 76 -> GPT and reading Haiku without a card; a Claude writer/reviewer step = ONE owner card per episode" "$out" 'FALLBACK (never on your own): .glm. exits 75 (Z.ai peak window) or 76 (GLM 5-hour limit) -> the GLM PEAK row: GPT and reading Haiku run with no card' 'use the FALLBACK column'
expect "11q6b L2: any other GLM failure = fresh GLM r2, then park; no automatic Claude fallback" "$out" 'Any other GLM failure: fresh GLM r2, then park\. No Claude fallback\.' 'fails twice'
expect "11q6c L2: a Kimi limit -> GLM-5.4 xhigh; GLM down too -> the card -> the Claude reviewer" "$out" 'Kimi reviewer: a recognised limit (5-hour or monthly) -> GLM-5.4 at effort xhigh on the external path; GLM at peak or limit too -> the card'
expect "11q6d L2: an unrecognised Kimi failure = one Kimi retry -> GLM-5.4 xhigh -> park (kimi-errors.log)" "$out" 'An unrecognised Kimi failure: one Kimi retry -> GLM-5.4 xhigh -> park'
expect "11q6e L2: a night run may use GPT and reading Haiku; a Claude step parks for the morning report" "$out" 'a night run may use the GPT and reading-Haiku rungs (peak, limit); a step that needs a Claude writer, reviewer or Opus parks the task and the morning report lists it\.'
expect "11q6f L2: autopilot runs the fallback column without a card and logs the switch" "$out" 'Autopilot needs no card: on 75/76 it runs the Claude fallback column of the table on its own until the episode ends (log the switch in the'
expect "11q6'' L2 table: tests/lint/build and a long file = flash, effort high -> Claude Haiku, effort low -> GPT sol low" "$out" 'tests/lint/build runs, a file > 300 lines (summary only) -> flash, effort high: FLASH -> Claude Haiku, effort low (read-only, no card) -> GPT sol low'
expect "11q6''' L2 table: a mechanical Tier 2/3 code change = flash, effort high -> GPT astra low -> haiku writers, effort high" "$out" 'mechanical code change, Tier 2/3 (docs, rename, config, a located one-file fix, small wiring, test-only edits), implement OR fix -> flash, effort high: FLASH -> GPT astra low -> bajzi:implementer / bajzi:fixer with model haiku, effort high'
expect "11q6r L2 table: real programming, Tier 2/3 = GPT astra low -> astra medium (only after a failed attempt) -> glm_model G54 (off-peak) -> Kimi -> sonnet writers" "$out" 'real programming, Tier 2/3 (new behaviour, multi-file logic, a non-trivial fix), implement OR fix -> GPT astra low -> GPT astra medium (only after a failed attempt on the same task) -> glm_model, effort high: G54 (off-peak) -> Kimi -> bajzi:implementer / bajzi:fixer with model sonnet, effort medium'
expect "11q6'''' L2 table: a Tier 1 or risk-bearing slice = GPT astra low (Tier 1 astra high) -> glm_model -> sonnet writer" "$out" 'write a Tier 1 or risk-bearing slice -> GPT astra low (Tier 1: GPT astra high) -> glm_model, effort high: G54 -> bajzi:implementer-risk with model sonnet, effort high' 'G54 = glm -p [^;]*--model haiku'
expect "11q6g L2 table: the glm launch commands are defined once, both at effort high" "$out" 'COMMANDS: FLASH = glm -p --permission-mode bypassPermissions --settings .* --model haiku --effort high .*<task>.* (glm_fast_model); G54 = glm -p --permission-mode bypassPermissions --settings .* --effort high .*<task>.* (glm_model);'
expect "11q6h L2 table: debugging without a repro = GPT astra -> glm_model -> Opus round 3, diagnosis only" "$out" 'debugging without a repro -> GPT astra high -> glm_model, effort high: G54 -> round 3, after two families failed: an Opus sub-agent, effort high (diagnosis only, never code)'
expect "11q6i L2: GLM peak or limit -> Haiku reading, GPT astra low writing, GPT astra low for glm_model rows; a flash task after 2 failed test rounds steps up to GPT astra low" "$out" 'GLM PEAK (Mon-Fri 07-11) or GLM limit: the flash rows -> Claude Haiku (reading) or GPT astra low (writing); the glm_model rows -> GPT astra low (Tier 1: GPT astra high)\. A flash task after 2 failed test rounds steps up: GPT astra low (GPT busy or at its limit: glm_model, off-peak)\.'
expect "11q6''''' L2 table: review = Kimi high for every tier -> (Kimi limit) GLM-5.4 xhigh -> (GLM down too: card) sonnet high" "$out" 'review / check, every tier -> Kimi external reviewer .* effort high for every tier, whatever .FC effort. prints (checker != writer applies) -> (Kimi limit) GLM-5.4 at effort xhigh -> (GLM down too: card) bajzi:reviewer with model sonnet, effort high'
expect "11q6y L2: Opus never writes code and never reviews" "$out" 'Opus never writes code and never reviews\.' 'Opus never implements'
expect "11q6z L2: the main session never searches, tests or reads a long file itself" "$out" 'The main session never runs search/map, tests/lint/build or reads a file > 300 lines itself: always a dispatch, the GLM Flash one (at a GLM peak or limit the GLM PEAK row)\.'
expect "11q6za L2: checker != writer, by family" "$out" 'CHECKER != WRITER, by family (GLM, GPT, Claude, Kimi): the reviewer is never the writer and not of the writer.s family; the same family only as the'
expect "11q6x L2 guard line: the three writers pass at L2 only with model haiku or sonnet" "$out" 'At L2 it passes those three only as the FALLBACK above, with model haiku or sonnet stated on the dispatch' 'No sonnet rung'
expect "11q6x' L2 keeps: own code writes still blocked" "$out" 'it also blocks your own code writes'
expect "11q6x'' L2: the top-level GLM session line and the old ladder are gone (L2 is a Claude main session)" "$out" 'L2 TABLE, task -> first rung, effort -> fallbacks in order' 'glm_orchestrator_model'
expect "11q6x''' L2 keeps: the background-dispatch rule" "$out" 'EXCEPT in a headless .claude -p. session'
expect "11q6g2 L2: read-only Haiku helpers and web-fetch on Haiku pass without a card" "$out" 'web-fetch on Haiku' 'Explore agent is allowed'
expect "11q6g3 L2: bulk work warns for a week, then is refused" "$out" 'warns.*for a week, then is refused'
expect "11q6g4 L2: every other Claude helper refused except the card-gated fallback writers" "$out" 'every other Claude helper is refused except those card-gated fallback writers'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=light)"
expect "11q3'' L1: GLM peak or limit -> the GPT rungs (flash reading -> GPT sol low, flash writing -> GPT astra low), no card" "$out" 'GLM PEAK (Mon-Fri 07-11) or GLM limit: the flash reading rows -> GPT sol low; the flash writing row -> GPT astra low' 'dispatch the ORIGINAL Agent call'
expect "11q3x L1: no task moves to a Claude model of the day-run table (no writer agent at L1)" "$out" 'SAVER LEVEL L1' 'day-run table names'
expect "11q3x' L1: both families down -> park + ONE info card per episode; the fallback marker is not named" "$out" 'ONE info card per episode' 'worker --fallback-ok'
expect "11q3x'' L1: the info card names the park and the L2 door" "$out" 'N tasks parked until <end>; .worker --level 2. lets the L2 Claude fallbacks run'
expect "11q3x3 L1: no Claude rung, no --fallback-ok" "$out" 'No Claude rung, no .--fallback-ok. at L1' 'use the FALLBACK column'
expect "11q3x4 L1: reviews on the Kimi external path, Tier 1 max" "$out" 'the Kimi external reviewer.*effort high, Tier 1 max' 'bajzi:reviewer with model sonnet'
expect "11q3x5 L1: plan-critic on Fable and web-fetch on Haiku pass the guard" "$out" 'bajzi:plan-critic on Fable and web-fetch on Haiku'
expect "11q3x6 L1: bulk work warns for a week, then is refused" "$out" 'warns.*for a week, then is refused'
expect "11q3x7 L1: main (Opus medium) orchestrates, never writes code, never checks" "$out" 'orchestrates, reads worker reports and files <= 300 lines, writes .md; never writes code, never runs checks'
rm -f "$FAKE_HOME/.claude/worker-mode"

# 11r: a GLM session has its own text. A non-Anthropic session gets GLM-SESSION.md (whatever the level
# file says: the provider forces tight); a Claude session at tight gets SAVER-L3.md. These files in the fake
# root are swapped for one marked line, so the choice is visible; then the symlinks are restored.
for f in GLM-SESSION.md GPT-SESSION.md SAVER-L3.md; do rm -f "$FAKE_ROOT/skills/mode/$f"; printf 'SAVER LEVEL L3 from %s\n' "$f" > "$FAKE_ROOT/skills/mode/$f"; done
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$ZAI" CC_WORKER_MODE=light)"
expect "11r GLM session -> GLM-SESSION.md, whatever the level says" "$out" 'SAVER LEVEL L3 from GLM-SESSION.md' 'SAVER LEVEL L3 from SAVER-L3.md'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=tight)"
expect "11r' Claude session at tight -> SAVER-L3.md" "$out" 'SAVER LEVEL L3 from SAVER-L3.md' 'GLM-SESSION.md'
expect "11r'' an explicit Anthropic URL is a Claude session: L1 text, no GLM-SESSION.md" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" CC_WORKER_MODE=light ANTHROPIC_BASE_URL=https://api.anthropic.com)" 'SAVER LEVEL L1' 'GLM-SESSION.md'
# 11r-gpt: a session served by the GPT router (the `gpt` launcher: loopback host) gets GPT-SESSION.md instead
# of GLM-SESSION.md. Still a non-Anthropic session: tight whatever the level says, same systemMessage.
GPT=ANTHROPIC_BASE_URL=http://127.0.0.1:3456
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$GPT")"
expect "11r-gpt GPT router (127.0.0.1) -> GPT-SESSION.md, never GLM-SESSION.md" "$out" 'SAVER LEVEL L3 from GPT-SESSION.md' 'SAVER LEVEL L3 from GLM-SESSION.md'
expect_msg "11r-gpt systemMessage stays the non-Anthropic one, host printed" "$out" 'saver L3 (tight), forced by a non-Anthropic provider (127.0.0.1)'
expect "11r-gpt-a the level does not matter: CC_WORKER_MODE=light on the router -> GPT-SESSION.md" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$GPT" CC_WORKER_MODE=light)" 'SAVER LEVEL L3 from GPT-SESSION.md' 'SAVER LEVEL L1'
for u in http://localhost:3456 'http://[::1]:3456' 'http://[::1]'; do
  expect "11r-gpt-b $u is the router too -> GPT-SESSION.md" "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "ANTHROPIC_BASE_URL=$u")" \
    'SAVER LEVEL L3 from GPT-SESSION.md' 'SAVER LEVEL L3 from GLM-SESSION.md'
done
expect "11r-gpt-c z.ai -> GLM-SESSION.md, never GPT-SESSION.md" "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$ZAI")" 'SAVER LEVEL L3 from GLM-SESSION.md' 'GPT-SESSION.md'
for u in http://127.0.0.2:3456 'http://[fe80::1]:3456'; do
  expect "11r-gpt-d $u is not the router -> GLM-SESSION.md" "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "ANTHROPIC_BASE_URL=$u")" \
    'SAVER LEVEL L3 from GLM-SESSION.md' 'GPT-SESSION.md'
done
# FAIL CLOSED, like 11j: GPT-SESSION.md absent on the router -> warning only, no day-run table, and NO
# GLM-SESSION.md in its place (the marked GLM line is still there and must not show).
rm -f "$FAKE_ROOT/skills/mode/GPT-SESSION.md"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$GPT")"
expect "11r-gpt-e GPT-SESSION.md absent -> no day-run table, no GLM text" "$out" 'GPT-SESSION.md absent or empty' 'ROUTING TABLE'
expect "11r-gpt-f GPT-SESSION.md absent -> nothing injected at all" "$out" 'day-run rules withheld' 'SAVER LEVEL L3 from GLM-SESSION.md'
expect_msg "11r-gpt-g GPT-SESSION.md absent -> systemMessage names the GPT file, not the GLM one" "$out" 'GPT-SESSION.md absent or empty' 'GLM-SESSION.md'
expect "11r-gpt-h GPT-SESSION.md absent in a root without any saver file -> the same warning" \
  "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$NOSAVER_ROOT" "$GPT")" 'GPT-SESSION.md absent or empty' 'ROUTING TABLE'
for f in GLM-SESSION.md GPT-SESSION.md SAVER-L3.md; do ln -sf "$MODE_DIR/$f" "$FAKE_ROOT/skills/mode/$f"; done
# the real texts: the router session is told it runs on GPT, a z.ai one that it runs on GLM
expect "11r-gpt-i real text: GPT router -> RUNS ON GPT, never RUNS ON GLM" "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$GPT")" 'THIS SESSION RUNS ON GPT' 'THIS SESSION RUNS ON GLM'
expect "11r-gpt-j real text: z.ai -> RUNS ON GLM, never RUNS ON GPT" "$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" "$ZAI")" 'THIS SESSION RUNS ON GLM' 'THIS SESSION RUNS ON GPT'

# --- case 12: routing-violation counter (PostToolUse on Agent) ---
#
# Same gate and level as the SessionStart hook (both source hooks/lib-saver-level.sh).
# A violation = haiku, sonnet or opus at L1/L2/L3 (GLM-only coders: Claude keeps the main
# agent and Haiku search), unless a GLM peak refusal was logged in the last 10 min. The counter must print {} and exit 0 on EVERY path.
CNT="$BAJZI_DIR/hooks/routing-counter.sh"
viol="$FAKE_CWD/runtime/routing-violations.log"; rm -f "$viol" "$TMP/peak.log"
printf 'day-run\n' > "$FAKE_HOME/.claude/bajzi-mode"; rm -f "$FAKE_HOME/.claude/worker-mode"
agent() { printf '{"tool_name":"Agent","tool_input":{"model":"%s"},"cwd":"%s"}' "$1" "$FAKE_CWD"; }
cnt_raw() { # stdin = payload, then env pairs
    env -u CC_WORKER_MODE -u ANTHROPIC_BASE_URL HOME="$FAKE_HOME" CC_PEAK_LOG="$TMP/peak.log"         CLAUDE_PROJECT_DIR="$TMP/nocwd" "$@" bash "$CNT"; }
cnt() { # $1 model, then env pairs
    local m="$1"; shift; agent "$m" | cnt_raw "$@"; }
out=$(cnt haiku CC_WORKER_MODE=light); rc=$?
[ "$out" = "{}" ] && [ "$rc" -eq 0 ] && pass "12a counter prints {} and exits 0" || fail "12a" "rc=$rc $out"
grep -q 'level=light model=haiku' "$viol" 2>/dev/null && pass "12b L1 + haiku is logged" || fail "12b" "no line"
rm -f "$viol"; cnt sonnet CC_WORKER_MODE=light >/dev/null
grep -q 'level=light model=sonnet' "$viol" 2>/dev/null && pass "12c L1 + sonnet is logged (no Claude writer agent at L1)" || fail "12c" "missing"
cnt sonnet CC_WORKER_MODE=glm >/dev/null
grep -q 'level=glm model=sonnet' "$viol" 2>/dev/null && pass "12d L2 + sonnet is logged" || fail "12d" "missing"
rm -f "$viol"; cnt opus CC_WORKER_MODE=light >/dev/null
grep -q 'level=light model=opus' "$viol" 2>/dev/null && pass "12e L1 + opus sub-agent is logged (entry [0] is the launch default, never a reviewer)" || fail "12e" "missing"
rm -f "$viol"; cnt opus CC_WORKER_MODE=tight >/dev/null
grep -q 'level=tight model=opus' "$viol" 2>/dev/null && pass "12e' L3 + opus sub-agent is logged" || fail "12e'" "missing"
rm -f "$viol"; printf '{"tool_name":"Agent","tool_input":{"model":"sonnet","subagent_type":"bajzi:implementer-risk"},"cwd":"%s"}' "$FAKE_CWD" | cnt_raw CC_WORKER_MODE=glm >/dev/null
grep -q 'level=glm model=sonnet' "$viol" 2>/dev/null && pass "12r L2 + bajzi:implementer-risk (sonnet) is logged: the exemption is gone" || fail "12r" "missing"
# 12s: the card-gated fallback (L2 only). A writer agent that fits L2 (haiku or sonnet at L2) is
# logged as a fallback while the owner's marker ~/.claude/bajzi/fallback-ok.json (worker --fallback-ok)
# has `until` in the future. No marker, an expired one, another agent, or L1/L3: a violation.
mk="$FAKE_HOME/.claude/bajzi"; mkdir -p "$mk"; rm -f "$mk/fallback-ok.json"
w() { printf '{"tool_name":"Agent","tool_input":{"model":"%s","subagent_type":"%s"},"cwd":"%s"}' "$1" "$2" "$FAKE_CWD"; }
logged() { # $1 what was logged, $2 name, $3 must-not
    if grep -q -- "$1" "$viol" 2>/dev/null && ! grep -q -- "$3" "$viol" 2>/dev/null; then pass "$2"; else fail "$2" "$(cat "$viol" 2>&1)"; fi; }
printf '{"until":"%s","reason":"peak","set":"2026-12-08T06:00:00.000Z"}\n' "$(date -u -d '+30 minutes' +%Y-%m-%dT%H:%M:%S.000Z)" > "$mk/fallback-ok.json"
rm -f "$viol"; w sonnet bajzi:implementer | cnt_raw CC_WORKER_MODE=glm >/dev/null
logged 'level=glm fallback=sonnet' "12s L2 + fallback writer (sonnet) with a valid marker -> logged as fallback" 'model='
rm -f "$viol"; w haiku bajzi:fixer | cnt_raw CC_WORKER_MODE=glm >/dev/null
logged 'level=glm fallback=haiku' "12s' L2 + fallback writer (haiku) with a valid marker -> logged as fallback" 'model='
rm -f "$viol"; w sonnet implementer-risk | cnt_raw CC_WORKER_MODE=tight >/dev/null
logged 'level=tight model=sonnet' "12s'' L3 + sonnet with a valid marker (no Claude fallback at L3): a violation" 'fallback='
rm -f "$viol"; w haiku bajzi:implementer | cnt_raw CC_WORKER_MODE=tight >/dev/null
logged 'level=tight model=haiku' "12s''' L3 + haiku (the guard refuses it): a violation" 'fallback='
rm -f "$viol"; w sonnet general-purpose | cnt_raw CC_WORKER_MODE=glm >/dev/null
logged 'level=glm model=sonnet' "12s'''' another agent with the marker: a violation" 'fallback='
rm -f "$viol"; w sonnet bajzi:implementer | cnt_raw CC_WORKER_MODE=light >/dev/null
logged 'level=light model=sonnet' "12s''''' L1 never falls back: a violation" 'fallback='
printf '{"until":"2026-01-01T00:00:00.000Z","reason":"peak"}\n' > "$mk/fallback-ok.json"
rm -f "$viol"; w sonnet bajzi:implementer | cnt_raw CC_WORKER_MODE=glm >/dev/null
logged 'level=glm model=sonnet' "12s'''''' an expired marker: a violation" 'fallback='
rm -f "$mk/fallback-ok.json" "$viol"
rm -f "$viol"; cnt opus CC_WORKER_MODE=claude >/dev/null
[ ! -s "$viol" ] && pass "12e'' L0 + opus never logs (the all-Claude override)" || fail "12e''" "$(cat "$viol")"
rm -f "$viol"; printf '%s entry=glm\n' "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" > "$TMP/peak.log"
cnt haiku CC_WORKER_MODE=light >/dev/null
[ ! -s "$viol" ] && pass "12f within 10 min of a peak refusal -> not logged" || fail "12f" "$(cat "$viol")"
rm -f "$viol"; printf '%s entry=glm\n' "$(date -u -d '-11 minutes' +%Y-%m-%dT%H:%M:%S.000Z)" > "$TMP/peak.log"
cnt haiku CC_WORKER_MODE=light >/dev/null
grep -q 'model=haiku' "$viol" 2>/dev/null && pass "12f' peak refusal older than 10 min -> logged" || fail "12f'" "no line"
rm -f "$viol" "$TMP/peak.log"; cnt haiku CC_WORKER_MODE=claude >/dev/null
[ ! -s "$viol" ] && pass "12g L0 never logs" || fail "12g" "$(cat "$viol")"
# 12h: gate closed. The worker-mode FILE says glm (a violation level) but day-run is
# off and neither CC_WORKER_MODE nor a non-Anthropic provider is set.
printf 'normal\n' > "$FAKE_HOME/.claude/bajzi-mode"; printf 'glm\n' > "$FAKE_HOME/.claude/worker-mode"
rm -rf "$FAKE_CWD/runtime"
out=$(cnt haiku); [ "$out" = "{}" ] && pass "12h gate closed (day-run off, no env, Anthropic) prints {}" || fail "12h" "$out"
[ ! -e "$FAKE_CWD/runtime" ] && pass "12h' gate closed -> nothing written, not even runtime/" || fail "12h'" "$(ls -la "$FAKE_CWD/runtime" 2>&1)"
mkdir -p "$FAKE_CWD/runtime"
# 12i: same files, but the provider is non-Anthropic -> gate open, but nothing is logged.
rm -f "$viol"; out=$(cnt sonnet CC_WORKER_MODE=light ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic); rc=$?
[ "$out" = "{}" ] && [ "$rc" -eq 0 ] && [ ! -s "$viol" ] && pass "12i non-Anthropic provider: gate open but nothing logged (the host remaps the Claude aliases)" || fail "12i" "rc=$rc $out $(cat "$viol" 2>&1)"
rm -f "$viol"; out=$(cnt sonnet ANTHROPIC_BASE_URL='https://evil.com\@api.anthropic.com/'); rc=$?
[ "$out" = "{}" ] && [ "$rc" -eq 0 ] && [ ! -s "$viol" ] && pass "12i' backslash host trick is non-Anthropic for the counter too: nothing logged" || fail "12i'" "rc=$rc $out $(cat "$viol" 2>&1)"
printf 'day-run\n' > "$FAKE_HOME/.claude/bajzi-mode"; rm -f "$viol" "$FAKE_HOME/.claude/worker-mode"
# 12j: no model on the dispatch = the session default. The built-in Explore agent
# INHERITS the session model (Claude Code docs, sub-agents, since v2.1.198), so a
# model-less Explore dispatch is NOT a haiku dispatch.
printf '{"tool_name":"Agent","tool_input":{"subagent_type":"Explore"},"cwd":"%s"}' "$FAKE_CWD" | cnt_raw CC_WORKER_MODE=light >/dev/null
[ ! -s "$viol" ] && pass "12j no model + subagent_type=Explore -> session default, not logged" || fail "12j" "$(cat "$viol")"
# 12k: only tool_input.model counts -- a "model" key in tool_response, or the word
# inside the prompt text, must not be read as the dispatch model.
printf '{"tool_name":"Agent","tool_input":{"prompt":"use \\"model\\":\\"haiku\\" here","subagent_type":"Explore"},"tool_response":{"model":"haiku"},"cwd":"%s"}' "$FAKE_CWD" \
    | cnt_raw CC_WORKER_MODE=light >/dev/null
[ ! -s "$viol" ] && pass "12k model outside tool_input is ignored" || fail "12k" "$(cat "$viol")"
printf '{"tool_response":{"model":"opus"},"tool_input":{"description":"x","model":"haiku"},"cwd":"%s"}' "$FAKE_CWD" \
    | cnt_raw CC_WORKER_MODE=light >/dev/null
grep -q 'model=haiku' "$viol" 2>/dev/null && pass "12k' tool_input.model found whatever the key order" || fail "12k'" "no line"
rm -f "$viol"
# 12v: a GPT route (the `gpt` launcher: router ids `codex,<model>`, or any id with `gpt` in it) is a non-Claude provider
# like GLM and Kimi: never a saver violation, at any level; still {} and exit 0.
for lvl in light glm tight; do
    for m in 'codex,gpt-6.2-sol' 'codex,gpt-6.3-astra' 'codex,o3' 'gpt-x' 'glm-5.4' 'kimi-k3'; do
        rm -f "$viol"; out=$(cnt "$m" CC_WORKER_MODE=$lvl); rc=$?
        [ "$out" = "{}" ] && [ "$rc" -eq 0 ] && [ ! -s "$viol" ] && pass "12v $lvl + $m -> not logged" || fail "12v $lvl $m" "rc=$rc $out $(cat "$viol" 2>&1)"
    done
done
rm -f "$viol"
# the routing row and its log alias exist
grep -qF -- '- build (the repo'"'"'s build or its full gate) -> gpt, low: GPT builds via the `gpt` launcher (`GPT_MODEL` sol|astra, `GPT_EFFORT` low|medium|high); roles and efforts in the spec; default build Astra low, critical build/fix Astra high' "$RULES_MD" && grep -qF 'never start helper agents' "$RULES_MD" \
    && pass "12w DAY-RUN-RULES.md has the gpt build row and the builder-brief rule" || fail "12w" "row or rule missing"
grep -qF 'glm|glm-flash|gpt (never a full id)' "$RULES_MD" && pass "12w' gpt is a log alias" || fail "12w'" "alias missing"
# 12l: never fails, never blocks.
for bad in '' 'not json' '{"tool_input":{"model":"haiku"' '{"tool_input":{"model":"hai\'; do
    out=$(printf '%s' "$bad" | cnt_raw CC_WORKER_MODE=light); rc=$?
    [ "$out" = "{}" ] && [ "$rc" -eq 0 ] || { fail "12l malformed stdin '$bad'" "rc=$rc $out"; continue; }
    pass "12l malformed stdin '${bad:0:24}' -> {} exit 0"
done
# 12m: a model value cannot inject extra log lines.
rm -f "$viol"
printf '{"tool_input":{"model":"haiku\\nFAKE level=x"},"cwd":"%s"}' "$FAKE_CWD" | cnt_raw CC_WORKER_MODE=light >/dev/null
[ "$(wc -l < "$viol" 2>/dev/null)" = "1" ] && ! grep -q '^FAKE' "$viol" && pass "12m one line per dispatch, no injection" || fail "12m" "$(cat "$viol" 2>&1)"
rm -f "$viol"
# 12n: no model on the dispatch -> the agent DEFINITION's frontmatter model counts.
# Lookup order: <cwd>/.claude/agents, $HOME/.claude/agents, then for plugin:name the
# plugin dirs under $HOME/.claude/plugins (cache/*/<plugin>/*/agents, marketplaces/*/plugins/<plugin>/agents).
# inherit / no model line / no file = the session model, never counted.
mkagent() { # $1 file, $2 model line ('' = none)
    mkdir -p "$(dirname "$1")"
    { printf -- '---\nname: x\ndescription: d\n'; [ -n "$2" ] && printf '%s\n' "$2"; printf -- '---\n\nbody\n'; } > "$1"; }
sub() { printf '{"tool_name":"Agent","tool_input":{"description":"d","subagent_type":"%s","prompt":"p"},"cwd":"%s"}' "$1" "$FAKE_CWD"; }
mkagent "$FAKE_CWD/.claude/agents/proj-rev.md" 'model: sonnet'
mkagent "$FAKE_HOME/.claude/agents/home-fast.md" 'model: "haiku"'
mkagent "$FAKE_HOME/.claude/agents/inh.md" 'model: inherit'
mkagent "$FAKE_HOME/.claude/agents/nomodel.md" ''
mkagent "$FAKE_HOME/.claude/agents/shadow.md" 'model: sonnet'
mkagent "$FAKE_CWD/.claude/agents/shadow.md" 'model: inherit'
printf -- '---\nname: late\n---\nmodel: sonnet\n' > "$FAKE_HOME/.claude/agents/late.md"
mkagent "$FAKE_HOME/.claude/plugins/cache/mk1/fakeplug/1.2.3/agents/code-reviewer.md" 'model: sonnet'
mkagent "$FAKE_HOME/.claude/plugins/marketplaces/mk2/plugins/mktplug/agents/scout.md" 'model: haiku'
mkagent "$FAKE_HOME/.claude/plugins/cache/mk1/otherplug/1.0.0/agents/pinned.md" 'model: sonnet'
rm -f "$viol"; sub proj-rev | cnt_raw CC_WORKER_MODE=glm >/dev/null
grep -q 'level=glm model=sonnet' "$viol" 2>/dev/null && pass "12n <cwd>/.claude/agents sonnet-pinned at L2 -> logged" || fail "12n" "$(cat "$viol" 2>&1)"
rm -f "$viol"; sub home-fast | cnt_raw CC_WORKER_MODE=light >/dev/null
grep -q 'level=light model=haiku' "$viol" 2>/dev/null && pass "12n2 ~/.claude/agents haiku-pinned (quoted) at L1 -> logged" || fail "12n2" "$(cat "$viol" 2>&1)"
rm -f "$viol"; sub inh | cnt_raw CC_WORKER_MODE=tight >/dev/null
[ ! -s "$viol" ] && pass "12o model: inherit -> session model, not logged" || fail "12o" "$(cat "$viol")"
sub nomodel | cnt_raw CC_WORKER_MODE=tight >/dev/null
[ ! -s "$viol" ] && pass "12o2 no model line -> not logged" || fail "12o2" "$(cat "$viol")"
sub late | cnt_raw CC_WORKER_MODE=tight >/dev/null
[ ! -s "$viol" ] && pass "12o3 model: after the frontmatter is ignored" || fail "12o3" "$(cat "$viol")"
sub shadow | cnt_raw CC_WORKER_MODE=tight >/dev/null
[ ! -s "$viol" ] && pass "12o4 project agent shadows the home agent of the same name" || fail "12o4" "$(cat "$viol")"
sub does-not-exist | cnt_raw CC_WORKER_MODE=tight >/dev/null
[ ! -s "$viol" ] && pass "12p missing agent file -> not logged" || fail "12p" "$(cat "$viol")"
sub 'fakeplug:pinned' | cnt_raw CC_WORKER_MODE=tight >/dev/null
[ ! -s "$viol" ] && pass "12p2 plugin name narrows the search (otherplug's agent not used)" || fail "12p2" "$(cat "$viol")"
sub '../agents/proj-rev' | cnt_raw CC_WORKER_MODE=tight >/dev/null
[ ! -s "$viol" ] && pass "12p3 a path in subagent_type resolves nothing" || fail "12p3" "$(cat "$viol")"
sub 'fakeplug:code-reviewer' | cnt_raw CC_WORKER_MODE=glm >/dev/null
grep -q 'level=glm model=sonnet' "$viol" 2>/dev/null && pass "12q plugin:name resolves via plugins/cache" || fail "12q" "$(cat "$viol" 2>&1)"
rm -f "$viol"; sub 'mktplug:scout' | cnt_raw CC_WORKER_MODE=light >/dev/null
grep -q 'level=light model=haiku' "$viol" 2>/dev/null && pass "12q2 plugin:name resolves via plugins/marketplaces" || fail "12q2" "$(cat "$viol" 2>&1)"
rm -f "$viol"
# an explicit tool_input.model wins over the definition.
printf '{"tool_input":{"subagent_type":"proj-rev","model":"opus"},"cwd":"%s"}' "$FAKE_CWD" | cnt_raw CC_WORKER_MODE=tight >/dev/null
grep -q 'level=tight model=opus' "$viol" 2>/dev/null && pass "12r explicit tool_input.model (opus) overrides the sonnet frontmatter" || fail "12r" "$(cat "$viol")"
rm -rf "$FAKE_CWD/.claude" "$FAKE_HOME/.claude/agents" "$FAKE_HOME/.claude/plugins" "$viol"
# 12u: bajzi:reviewer on sonnet is the card-approved Sonnet fallback review at L2 (dispatch.md
# `## External reviewer`; no Claude reviewer at L1/L3), so it is never a violation, at any
# level. Only that pair: another agent on sonnet, or the reviewer on haiku or opus, is still logged.
subag() { printf '{"tool_name":"Agent","tool_input":{"description":"d","subagent_type":"%s","model":"%s","prompt":"p"},"cwd":"%s"}' "$1" "$2" "$FAKE_CWD"; }
for lvl in light glm tight; do
    rm -f "$viol"; subag bajzi:reviewer sonnet | cnt_raw CC_WORKER_MODE=$lvl >/dev/null
    [ ! -s "$viol" ] && pass "12u bajzi:reviewer + sonnet at $lvl -> not logged (the review the level mandates)" || fail "12u $lvl" "$(cat "$viol" 2>&1)"
done
# 12u1: the `sonnet[1m]` spelling is exempt too (the counter drops the brackets: it arrives as sonnet1m).
for lvl in light glm tight; do
    rm -f "$viol"; subag bajzi:reviewer 'sonnet[1m]' | cnt_raw CC_WORKER_MODE=$lvl >/dev/null
    [ ! -s "$viol" ] && pass "12u1 bajzi:reviewer + sonnet[1m] at $lvl -> not logged" || fail "12u1 $lvl" "$(cat "$viol" 2>&1)"
done
rm -f "$viol"; subag bajzi:implementer 'sonnet[1m]' | cnt_raw CC_WORKER_MODE=light >/dev/null
grep -q 'level=light model=sonnet1m' "$viol" 2>/dev/null && pass "12u1' bajzi:implementer + sonnet[1m] at L1 -> logged (brackets dropped: sonnet1m)" || fail "12u1'" "$(cat "$viol" 2>&1)"
rm -f "$viol"; subag BAJZI:Reviewer claude-sonnet-5-5 | cnt_raw CC_WORKER_MODE=light >/dev/null
[ ! -s "$viol" ] && pass "12u' bajzi:reviewer (any case) + a full sonnet id at L1 -> not logged" || fail "12u'" "$(cat "$viol" 2>&1)"
mkagent "$FAKE_HOME/.claude/agents/reviewer.md" 'model: sonnet'
rm -f "$viol"; sub bajzi:reviewer | cnt_raw CC_WORKER_MODE=light >/dev/null
[ ! -s "$viol" ] && pass "12u'' bajzi:reviewer with no model on the dispatch (its definition pins sonnet) -> not logged" || fail "12u''" "$(cat "$viol" 2>&1)"
rm -rf "$FAKE_HOME/.claude/agents"
rm -f "$viol"; subag bajzi:implementer sonnet | cnt_raw CC_WORKER_MODE=light >/dev/null
grep -q 'level=light model=sonnet' "$viol" 2>/dev/null && pass "12u''' bajzi:implementer + sonnet at L1 -> still logged (no writer exemption)" || fail "12u'''" "no line"
rm -f "$viol"; subag bajzi:implementer-risk haiku | cnt_raw CC_WORKER_MODE=glm >/dev/null
grep -q 'level=glm model=haiku' "$viol" 2>/dev/null && pass "12u'''' bajzi:implementer-risk + haiku at L2 -> still logged" || fail "12u''''" "no line"
rm -f "$viol"; subag bajzi:reviewer haiku | cnt_raw CC_WORKER_MODE=light >/dev/null
grep -q 'level=light model=haiku' "$viol" 2>/dev/null && pass "12u''''' bajzi:reviewer + haiku at L1 -> logged (only sonnet is exempt)" || fail "12u'''''" "no line"
rm -f "$viol"; subag bajzi:reviewer opus | cnt_raw CC_WORKER_MODE=tight >/dev/null
grep -q 'level=tight model=opus' "$viol" 2>/dev/null && pass "12u'''''' bajzi:reviewer + opus at L3 -> logged (never Opus)" || fail "12u''''''" "no line"
rm -f "$viol"; subag bajzi:reviewer sonnet | cnt_raw CC_WORKER_MODE=claude >/dev/null
[ ! -s "$viol" ] && pass "12u''''''' L0 never logs, reviewer included" || fail "12u'''''''" "$(cat "$viol" 2>&1)"
rm -f "$viol"
# 12s: the hook fires for both tool names (Agent; Task on older CLI builds).
HOOKS_JSON="$BAJZI_DIR/hooks/hooks.json"
tr -d ' \n\r' < "$HOOKS_JSON" | grep -qF '"PostToolUse":[{"matcher":"Agent|Task","hooks":[{"type":"command","command":"bash\"${CLAUDE_PLUGIN_ROOT}/hooks/routing-counter.sh\""' \
    && pass "12s hooks.json PostToolUse matcher is Agent|Task -> routing-counter.sh" || fail "12s" "matcher/command not found"

# 12t: a bajzi:reviewer dispatch whose SERVED model (its sub-agent transcript,
# <transcript_path minus .jsonl>/subagents/agent-<tool_response.agentId>.jsonl; else
# tool_response.resolvedModel) is not on the reviewer allow-list -> one line
# 'level=<l> reviewer-model=<served>' per off-list id. Needs node; BAJZI_HOME empty -> HOME.
RMC="$FAKE_HOME/.claude/bajzi/config.json"; mkdir -p "$FAKE_HOME/.claude/bajzi"
printf '{"reviewer_models": ["claude-opus-5-5", "claude-fable-5-1"]}' > "$RMC"
TX="$TMP/tx"; mkdir -p "$TX/sess/subagents"
served() { # $1 agentId, then models written as assistant lines (plus one user line)
    local id="$1"; shift; { printf '{"type":"user","message":{"role":"user","content":"x"}}\n'
    for m in "$@"; do printf '{"type":"assistant","message":{"model":"%s","role":"assistant"}}\n' "$m"; done; } > "$TX/sess/subagents/agent-$id.jsonl"; }
rvpay() { # $1 subagent_type, $2 agentId, $3 resolvedModel
    printf '{"tool_name":"Agent","tool_input":{"subagent_type":"%s","prompt":"p"},"tool_response":{"status":"completed","agentId":"%s","resolvedModel":"%s"},"transcript_path":"%s","cwd":"%s"}' \
        "$1" "$2" "$3" "$TX/sess.jsonl" "$FAKE_CWD"; }
rm -f "$viol"
served a1 claude-opus-5-5 '<synthetic>' claude-opus-5-5
out=$(rvpay bajzi:reviewer a1 claude-opus-5-5 | cnt_raw BAJZI_HOME= CC_WORKER_MODE=claude)
[ "$out" = "{}" ] && [ ! -s "$viol" ] && pass "12t reviewer served on the list (<synthetic> ignored) -> nothing" || fail "12t" "$out $(cat "$viol" 2>&1)"
served a2 claude-opus-5-5 glm-5.3 glm-5.3
rvpay bajzi:reviewer a2 claude-opus-5-5 | cnt_raw BAJZI_HOME= CC_WORKER_MODE=claude >/dev/null
[ "$(grep -c 'reviewer-model=' "$viol" 2>/dev/null)" = 1 ] && grep -qE '^[0-9TZ:-]+ level=claude reviewer-model=glm-5\.3 cause=off-list$' "$viol" \
    && pass "12t2 reviewer served glm-5.3 -> one reviewer-model=glm-5.3 cause=off-list line" || fail "12t2" "$(cat "$viol" 2>&1)"
rm -f "$viol"
rvpay bajzi:reviewer nosuch claude-sonnet-5 | cnt_raw BAJZI_HOME= CC_WORKER_MODE=claude >/dev/null
grep -q 'reviewer-model=claude-sonnet-5 cause=off-list$' "$viol" 2>/dev/null && pass "12t3 no transcript -> resolvedModel is judged" || fail "12t3" "$(cat "$viol" 2>&1)"
rm -f "$viol"
printf '{"reviewer_models": ["glm-5.3"]}' > "$RMC"
rvpay bajzi:reviewer a1 claude-opus-5-5 | cnt_raw BAJZI_HOME= CC_WORKER_MODE=claude >/dev/null
grep -q 'reviewer-model=claude-opus-5-5 cause=no-allowlist$' "$viol" 2>/dev/null && pass "12t4 invalid allow-list -> served opus logged with cause=no-allowlist" || fail "12t4" "$(cat "$viol" 2>&1)"
rm -f "$viol" "$RMC"
rvpay bajzi:reviewer a1 claude-opus-5-5 | cnt_raw BAJZI_HOME= CC_WORKER_MODE=claude >/dev/null
grep -q 'reviewer-model=claude-opus-5-5 cause=no-allowlist$' "$viol" 2>/dev/null && pass "12t4b missing allow-list -> cause=no-allowlist (a config error, not a routing one)" || fail "12t4b" "$(cat "$viol" 2>&1)"
rm -f "$viol"; printf '{"reviewer_models": ["claude-opus-5-5"]}' > "$RMC"
rvpay bajzi:fixer a2 glm-5.3 | cnt_raw BAJZI_HOME= CC_WORKER_MODE=claude >/dev/null
rvpay general-purpose a2 glm-5.3 | cnt_raw BAJZI_HOME= CC_WORKER_MODE=claude >/dev/null
[ ! -s "$viol" ] && pass "12t5 only bajzi:reviewer dispatches are judged" || fail "12t5" "$(cat "$viol")"
printf 'normal\n' > "$FAKE_HOME/.claude/bajzi-mode"
rvpay bajzi:reviewer a2 glm-5.3 | cnt_raw BAJZI_HOME= >/dev/null
[ ! -s "$viol" ] && pass "12t6 gate closed -> reviewer check writes nothing" || fail "12t6" "$(cat "$viol")"
printf 'day-run\n' > "$FAKE_HOME/.claude/bajzi-mode"
served a3 'glm-5.3\nFAKE line'
rvpay bajzi:reviewer a3 x | cnt_raw BAJZI_HOME= CC_WORKER_MODE=claude >/dev/null
[ "$(wc -l < "$viol" 2>/dev/null)" = 1 ] && ! grep -q 'FAKE' "$viol" && pass "12t7 served id cannot inject a log line" || fail "12t7" "$(cat "$viol" 2>&1)"
rm -f "$viol" "$RMC"
# --- case 13: dispatch guard (PreToolUse on Agent|Task) ---
#
# Same gate as the counter (lib-saver-level.sh). Gate open, the guard classifies by
# subagent_type FIRST (bajzi:reviewer / bajzi:fixer / bajzi:implementer*), and only a
# foreign agent is classified from its description. Rules (spec §6.4):
#   R1  a foreign REVIEW/REREVIEW -> deny "use /bajzi:review"; bajzi:reviewer needs a
#       <sha>..<sha> range + a graph marker, or (no range) the calibrate opt-out
#       'GRAPH: n/a single-file runtime/findings/<x>.blind.md'.
#   R2  anything but fixer/reviewer naming runtime/findings/*.md or a *-review.md /
#       *-rereview<n>.md file -> deny "use /bajzi:fix" (not the built-in read-only
#       case-sensitive Explore / Plan / claude-code-guide); bajzi:fixer names exactly one *.fixer.md.
#   R3  every dispatch but fixer: <= 24576 chars.
#   R4  one TSV line per dispatch.
# Every deny test asserts WHICH rule refused.
DG="$BAJZI_DIR/hooks/dispatch-guard.sh"
dlog="$FAKE_CWD/runtime/dispatch-sizes.log"
dg_raw() { # stdin = payload, then env pairs
    env -u CC_WORKER_MODE -u ANTHROPIC_BASE_URL HOME="$FAKE_HOME" CLAUDE_PROJECT_DIR="$TMP/nocwd" "$@" bash "$DG"; }
disp() { # $1 description, $2 subagent_type, $3 prompt (already JSON-safe)
    printf '{"tool_name":"Agent","tool_input":{"description":"%s","subagent_type":"%s","prompt":"%s"},"cwd":"%s"}' \
        "$1" "$2" "$3" "$FAKE_CWD"; }
dg() { local d="$1" s="$2" p="$3"; shift 3; disp "$d" "$s" "$p" | dg_raw "$@"; }
is_allow() { [ "$1" = "{}" ]; }
DENY_HEAD='{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"dispatch-guard '
is_deny() { # $1 output, $2 rule id -- the exact shape AND the rule that refused
    printf '%s' "$1" | json_ok || return 1
    case "$1" in "$DENY_HEAD$2: "*'"}}') return 0 ;; esac
    return 1; }
lastlog() { tail -n 1 "$dlog" 2>/dev/null; }
logf() { lastlog | awk -F'\t' -v n="$1" '{ print $n }'; }
S1=0123456789abcdef0123456789abcdef01234567 S2=89abcdef0123456789abcdef0123456789abcdef
RV='bajzi:reviewer' FX='bajzi:fixer' IM='bajzi:implementer'
GL='GRAPH: use code-review-graph detect_changes_tool with base x'
# 13a: gate closed (day-run off, no env, Anthropic) -> {} and nothing written.
printf 'normal\n' > "$FAKE_HOME/.claude/bajzi-mode"; rm -f "$FAKE_HOME/.claude/worker-mode"
rm -rf "$FAKE_CWD/runtime"
out=$(dg 'review B3' 'general-purpose' 'Review the diff for task B3.'); rc=$?
is_allow "$out" && [ "$rc" -eq 0 ] && pass "13a gate closed: foreign review -> {}" || fail "13a" "rc=$rc $out"
[ ! -e "$FAKE_CWD/runtime" ] && pass "13a' gate closed -> no log, not even runtime/" || fail "13a'" "$(ls -la "$FAKE_CWD/runtime" 2>&1)"
mkdir -p "$FAKE_CWD/runtime"
printf 'day-run\n' > "$FAKE_HOME/.claude/bajzi-mode"
G=CC_WORKER_MODE=glm
# 13b: R1, foreign review/re-review -> use /bajzi:review, graph marker or not.
out=$(dg 'review task B3' 'general-purpose' 'Review the diff abc..def for spec and quality.' $G)
is_deny "$out" R1 && case "$out" in *'/bajzi:review'*) true ;; *) false ;; esac \
    && pass "13b foreign review -> deny R1, names /bajzi:review" || fail "13b" "$out"
[ "$(logf 2)" = "REVIEW" ] && [ "$(logf 5)" = "deny:R1" ] && pass "13b' log: REVIEW ... deny:R1" || fail "13b'" "$(lastlog)"
out=$(dg 'check B3' 'feature-dev:code-reviewer' 'Look at the diff abc..def.' $G)
is_deny "$out" R1 && pass "13b2 foreign subagent_type with review -> REVIEW -> deny R1" || fail "13b2" "$out"
out=$(dg 'REVIEW task B3' 'general-purpose' 'Look at the diff abc..def.' $G)
is_deny "$out" R1 && pass "13b3 classification is case-insensitive" || fail "13b3" "$out"
out=$(dg 'review task B3' 'general-purpose' "Review $S1..$S2.\\nGraph (detect-changes --brief): 3 files" $G)
is_deny "$out" R1 && pass "13b4 foreign review WITH range + graph marker -> still deny R1" || fail "13b4" "$out"
out=$(dg 're-review B3 fix' 'general-purpose' 'detect-changes --brief: 1 file. Check the fix.' $G)
is_deny "$out" R1 && [ "$(logf 2)" = "REREVIEW" ] && pass "13b5 foreign re-review -> deny R1" || fail "13b5" "$out $(lastlog)"
out=$(dg 'Code-review task B3' 'general-purpose' 'Look at the diff abc..def.' $G)
is_deny "$out" R1 && [ "$(logf 2)" = "REVIEW" ] && pass "13b6 Code-review is a review -> deny R1" || fail "13b6" "$out $(lastlog)"
out=$(dg 'review task B3' 'reviewer' "Review $S1..$S2. $GL" $G)
is_deny "$out" R1 && pass "13b7 a bare 'reviewer' (not bajzi:) is foreign -> deny R1" || fail "13b7" "$out"
# 13c: R1, bajzi:reviewer -- range + graph marker; no write path needed (D1: it never writes).
out=$(dg 'review s1 round 1' "$RV" "slice_id: s1   round: 1   range: $S1..$S2\\n$GL\\ndiff: runtime/briefs/s1-r1.diff" $G)
is_allow "$out" && [ "$(logf 2)" = "REVIEWER" ] && [ "$(logf 3)" = "$RV" ] && [ "$(logf 5)" = "allow" ] \
    && pass "13c reviewer: range + graph, no runtime/findings write path -> allow, log REVIEWER" || fail "13c" "$out $(lastlog)"
out=$(dg 'review s1 round 1' "$RV" "range: $S1..$S2\\ndiff: runtime/briefs/s1-r1.diff" $G)
is_deny "$out" R1 && [ "$(logf 5)" = "deny:R1" ] && pass "13c2 reviewer: range, no graph marker -> deny R1" || fail "13c2" "$out $(lastlog)"
out=$(dg 'review s1 round 1' "$RV" "$GL\\ndiff: runtime/briefs/s1-r1.diff" $G)
is_deny "$out" R1 && pass "13c3 reviewer: graph, no range -> deny R1" || fail "13c3" "$out"
out=$(dg 'review s1 round 1' "$RV" "range: abc..def\\n$GL" $G)
is_deny "$out" R1 && pass "13c4 reviewer: abc..def is not a range (< 7 hex) -> deny R1" || fail "13c4" "$out"
out=$(dg 'review s1 round 1' "$RV" "range: 0123abc..4567def\\n$GL" $G)
is_allow "$out" && pass "13c5 reviewer: 7-hex short SHAs are a range -> allow" || fail "13c5" "$out"
# 13d: R1, the single-file opt-out is the calibrate exemption only.
out=$(dg 'calibrate debt' "$RV" 'Calibration mode.\nGRAPH: n/a single-file runtime/findings/debt.blind.md\nRead it.' $G)
is_allow "$out" && pass "13d calibrate: no range + opt-out on runtime/findings/*.blind.md -> allow" || fail "13d" "$out"
out=$(dg 'review s1 round 1' "$RV" "range: $S1..$S2\\nGRAPH: n/a single-file runtime/findings/debt.blind.md\\nchanged files: a.sh b.sh" $G)
is_deny "$out" R1 && pass "13d2 opt-out does not cover a range review (multi-file diff) -> deny R1" || fail "13d2" "$out"
out=$(dg 'review s1' "$RV" 'GRAPH: n/a single-file x.sh\nReview x.sh and y.sh' $G)
is_deny "$out" R1 && pass "13d3 opt-out naming a source file -> deny R1" || fail "13d3" "$out"
out=$(dg 'calibrate debt' "$RV" 'Calibration mode.\nGRAPH: n/a single-file' $G)
is_deny "$out" R1 && pass "13d4 opt-out without a path -> deny R1" || fail "13d4" "$out"
out=$(dg 'calibrate debt' "$RV" 'GRAPH: n/a single-file runtime/findings/debt.blind.md.bak x' $G)
is_deny "$out" R1 && pass "13d5 opt-out path must END in .blind.md -> deny R1" || fail "13d5" "$out"
out=$(dg 'calibrate' "$RV" 'GRAPH: n/a single-file runtime/findings/debt.blind.md Review app/a.py and app/b.py fully' $G)
is_deny "$out" R1 && pass "13d6 opt-out brief naming other source files -> deny R1" || fail "13d6" "$out"
out=$(dg 'calibrate' "$RV" 'GRAPH: n/a single-file runtime/findings/debt.blind.md Also read x.sh' $G)
is_deny "$out" R1 && pass "13d7 opt-out brief naming a bare file name -> deny R1" || fail "13d7" "$out"
out=$(dg 'calibrate debt' "$RV" 'Calibration mode.\nGRAPH: n/a single-file D:\\r\\runtime\\findings\\debt.blind.md\nRead (D:\\r\\runtime\\findings\\debt.blind.md), see runtime/briefs/debt-calibrate.txt.' $G)
is_allow "$out" && pass "13d8 opt-out with backslash paths + its own runtime/briefs file -> allow" || fail "13d8" "$out"
out=$(dg 'calibrate debt' "$RV" 'Calibration mode.\nGRAPH: n/a single-file runtime/findings/debt.blind.md\nRESULT_FILE: runtime/results/debt-calibrate-20261208-1712-a1.md\nRead it.' $G)
is_allow "$out" && pass "13d9 calibrate: its own runtime/results RESULT_FILE token passes R1" || fail "13d9" "$out"
out=$(dg 'calibrate debt' "$RV" 'Calibration mode.\nGRAPH: n/a single-file runtime/findings/debt.blind.md\nRESULT_FILE: runtime/results/debt-calibrate-20261208-1712-a1.md\nAlso read runtime/results/debt-calibrate-old.md' $G)
is_deny "$out" R1 && pass "13d10 calibrate: a second runtime/results path is still extra -> deny R1" || fail "13d10" "$out"
out=$(dg 'calibrate debt' "$RV" 'GRAPH: n/a single-file runtime/findings/debt.blind.md\nRESULT_FILE: runtime/results/other.md\nRead it.' $G)
is_deny "$out" R1 && pass "13d11 calibrate: a results token not named debt-calibrate-* is extra -> deny R1" || fail "13d11" "$out"
# 13e: typed classification wins over the description; foreign FIX/OTHER never hit R1.
out=$(dg 'implement code-review skill (review round 2 wiring)' "$IM" 'Build the code-review skill.' $G)
is_allow "$out" && [ "$(logf 2)" = "IMPLEMENTER" ] && pass "13e implementer with 'review' in the description -> allow" || fail "13e" "$out $(lastlog)"
out=$(dg 'Implement Task 3: add reviewer field' 'general-purpose' 'Add the reviewer field to the model.' $G)
is_allow "$out" && [ "$(logf 2)" = "OTHER" ] && pass "13e2 'reviewer' is not the word review -> allow" || fail "13e2" "$out $(lastlog)"
out=$(dg 'Implement it, then self-review your diff and commit.' 'general-purpose' 'Implement it, then self-review your diff and commit.' $G)
is_allow "$out" && [ "$(logf 2)" = "OTHER" ] && pass "13e3 self-review is not a review dispatch -> allow" || fail "13e3" "$out $(lastlog)"
out=$(dg 'Diagnose code-review-graph connect timeout' 'general-purpose' 'Find why the graph server times out.' $G)
is_allow "$out" && [ "$(logf 2)" = "OTHER" ] && pass "13e3b tool name code-review-graph in the description is not a review dispatch -> allow" || fail "13e3b" "$out $(lastlog)"
out=$(dg 'review the range with code-review-graph' 'general-purpose' 'Look at the diff abc..def.' $G)
is_deny "$out" R1 && case "$out" in *'/bajzi:review'*) true ;; *) false ;; esac && [ "$(logf 2)" = "REVIEW" ]     && pass "13e3c bare word review beside code-review-graph -> REVIEW, deny R1" || fail "13e3c" "$out $(lastlog)"
out=$(dg 'run tests' 'general-purpose' 'Run the suite and review the failures.' $G)
is_allow "$out" && [ "$(logf 2)" = "OTHER" ] && pass "13e4 review in the prompt body only -> allow" || fail "13e4" "$out $(lastlog)"
out=$(dg 'Fix round 1 B3' 'general-purpose' 'Apply the two review findings below. x.sh:12 drops rc. Test: bash t.sh' $G)
is_allow "$out" && [ "$(logf 2)" = "FIX" ] && pass "13e5 foreign fix with inline findings -> FIX, allow" || fail "13e5" "$out $(lastlog)"
out=$(dg 'Fix round 2' 'feature-dev:code-reviewer' 'Finding: x.sh:3 quotes. Excerpt: echo $x. Test: bash t.sh' $G)
is_allow "$out" && [ "$(logf 2)" = "FIX" ] && pass "13e6 fix to a foreign reviewer agent -> FIX, not R1" || fail "13e6" "$out $(lastlog)"
out=$(dg 'Implement per task-B3-rereview1.md' 'general-purpose' 'Implement the parser.' $G)
is_allow "$out" && [ "$(logf 2)" = "OTHER" ] && pass "13e7 a *-rereview1.md name in the description does not classify" || fail "13e7" "$out $(lastlog)"
out=$(dg 'critic-verdict fable-plan-gate r1' 'bajzi:plan-critic' 'Verdict mode. Read runtime/plans/fable-plan-gate.md and the slice files.' $G)
is_allow "$out" && [ "$(logf 2)" = "OTHER" ] && pass "13e8 critic-verdict <stem> r1 (Fable plan gate) is not a review class -> allow" || fail "13e8" "$out $(lastlog)"
# 13f: R2, anything but fixer/reviewer pointed at a findings or review file -> use /bajzi:fix.
out=$(dg 'fix round 1 B3' 'general-purpose' 'Fix everything in runtime/findings/s1-r1.md' $G)
is_deny "$out" R2 && case "$out" in *'/bajzi:fix'*) true ;; *) false ;; esac && [ "$(logf 5)" = "deny:R2" ] \
    && pass "13f foreign dispatch naming runtime/findings/*.md -> deny R2, names /bajzi:fix" || fail "13f" "$out $(lastlog)"
out=$(dg 'implement s2' "$IM" 'Implement it. Context: D:/repo/runtime/findings/debt.md' $G)
is_deny "$out" R2 && pass "13f2 implementer naming runtime/findings/debt.md (absolute) -> deny R2" || fail "13f2" "$out"
out=$(dg 'Address B3 findings' 'general-purpose' 'Read task-B3-review.md and fix everything' $G)
is_deny "$out" R2 && pass "13f3 the incident (read task-B3-review.md) -> deny R2" || fail "13f3" "$out"
out=$(dg 'fix round 1 B3' 'general-purpose' 'See .superpowers/sdd/x/task-B3-rereview1.md' $G)
is_deny "$out" R2 && pass "13f4 naming task-B3-rereview1.md -> deny R2" || fail "13f4" "$out"
# the old ~24-char write-target heuristic is gone: a review file is refused as a write target too.
out=$(dg 'fix round 1 B3' 'general-purpose' 'Fix x.sh:12. Write your verdict to D:/x/task-B3-review.md' $G)
is_deny "$out" R2 && pass "13f5 old write-target exception gone -> deny R2" || fail "13f5" "$out"
if ! grep -qE 'WRITE_RE|reads_full_doc|write\|append\|save\|output' "$DG"; then
    pass "13f6 the write-target heuristic is deleted from the script"; else fail "13f6" "still present"; fi
# a slice id containing "review" is not a review file; runtime/briefs/*.diff is never an R2 path.
out=$(dg 'implement code-review' "$IM" 'Notes in docs/code-review-r1.md; diff at runtime/briefs/code-review-r1.diff' $G)
is_allow "$out" && pass "13f7 code-review-r1.md / runtime/briefs/*.diff -> not R2, allow" || fail "13f7" "$out"
out=$(dg 'implement B5' "$IM" 'Implement per task-B5-brief.md; report in task-B5-report.md' $G)
is_allow "$out" && pass "13f8 -brief.md / -report.md outside runtime/findings -> allow" || fail "13f8" "$out"
out=$(dg 'implement s2' "$IM" 'Context: runtime\\findings\\s1-r1.md' $G)
is_deny "$out" R2 && pass "13f9 backslash runtime\findings\*.md -> deny R2" || fail "13f9" "$out"
out=$(dg 'implement s2' "$IM" 'Context: D:\\repo/runtime\\findings/s1-r1.md' $G)
is_deny "$out" R2 && pass "13f10 mixed-slash findings path -> deny R2" || fail "13f10" "$out"
# the built-in read-only agents (the case-sensitive names Explore / Plan / claude-code-guide; a lowercase custom name gets no exemption) may read a findings file;
# R1, R3 and R4 still apply to them, and every other agent keeps R2.
RO_P='List the open items in runtime/findings/s1-r1.md'
for ro in Explore Plan claude-code-guide; do
    out=$(dg 'audit s1' "$ro" "$RO_P" $G)
    is_allow "$out" && [ "$(logf 3)" = "$ro" ] && [ "$(logf 5)" = "allow" ] \
        && pass "13f11 read-only built-in '$ro' naming a findings path -> allow, logged" || fail "13f11 $ro" "$out $(lastlog)"
done
out=$(dg 'audit s1' explore "$RO_P" $G)
is_deny "$out" R2 && pass "13f11b lowercase custom agent explore -> deny R2 (built-ins are case-sensitive)" || fail "13f11b" "$out"
out=$(dg 'audit s1' 'general-purpose' "$RO_P" $G)
is_deny "$out" R2 && case "$out" in *'Explore or Plan'*) true ;; *) false ;; esac \
    && pass "13f12 general-purpose naming a findings path -> deny R2, hints Explore or Plan" || fail "13f12" "$out"
out=$(dg 'audit s1' 'statusline-setup' "$RO_P" $G)
is_deny "$out" R2 && pass "13f13 statusline-setup (has Edit) -> deny R2" || fail "13f13" "$out"
out=$(dg 'audit s1' 'explore-deep' "$RO_P" $G)
is_deny "$out" R2 && pass "13f14 exact match only: 'explore-deep' -> deny R2" || fail "13f14" "$out"
out=$(dg 'review s1 round 1' 'Explore' "$RO_P" $G)
is_deny "$out" R1 && pass "13f15 Explore with a REVIEW-class description -> still deny R1" || fail "13f15" "$out"
out=$(dg 'audit s1' 'Explore' "$(head -c 24577 /dev/zero | tr '\0' a)" $G)
is_deny "$out" R3 && pass "13f16 Explore over 24576 chars -> still deny R3" || fail "13f16" "${out:0:200}"
LP="runtime/findings/$(head -c 300 /dev/zero | tr '\0' x)-r1.md"
out=$(dg 'audit s1' 'general-purpose' "Read $LP" $G)
is_deny "$out" R2 && case "$out" in *'Explore or Plan'*) true ;; *) false ;; esac \
    && pass "13f17 a 300-char findings path does not cut the Explore/Plan hint" || fail "13f17" "$out"
# 13g: R2 does not apply to the reviewer (read-only: its round-2 brief NAMES the r1 file + report).
out=$(dg 're-review code-review round 2' "$RV" "range: $S1..$S2\\n$GL\\ndiff: runtime/briefs/code-review-r2.diff\\nround-1 findings: runtime/findings/code-review-r1.md\\nfixer report: runtime/findings/code-review-r1.report.md" $G)
is_allow "$out" && pass "13g reviewer round 2 naming runtime/findings/<id with review>-r1.md -> allow" || fail "13g" "$out"
# 13h: R2, bajzi:fixer names exactly one *.fixer.md.
FXB='slice_id: s1\nfixer copy: runtime/findings/s1-r1.fixer.md\nfiles you may touch: a.sh\ntest command: bash t.sh\n# Fixer copy · s1 · round 1'
out=$(dg 'fix round s1' "$FX" "$FXB" $G)
is_allow "$out" && [ "$(logf 2)" = "FIXER" ] && pass "13h fixer naming one .fixer.md -> allow, log FIXER" || fail "13h" "$out $(lastlog)"
out=$(dg 'fix round s1' "$FX" "$FXB\\nsee runtime/findings/s1-r1.fixer.md" $G)
is_allow "$out" && pass "13h2 the same .fixer.md named twice -> allow" || fail "13h2" "$out"
out=$(dg 'fix round s1' "$FX" 'Fix x.sh:12. Test: bash t.sh' $G)
is_deny "$out" R2 && pass "13h3 fixer naming no .fixer.md -> deny R2" || fail "13h3" "$out"
out=$(dg 'fix round s1' "$FX" "$FXB\\nand runtime/findings/s2-r1.fixer.md" $G)
is_deny "$out" R2 && pass "13h4 fixer naming two .fixer.md -> deny R2" || fail "13h4" "$out"
out=$(dg 'fix round debt' "$FX" 'fixer copy: runtime/findings/debt.fixer.md\n# Fixer copy · debt' $G)
is_allow "$out" && pass "13h5 drain-fix on debt.fixer.md -> allow" || fail "13h5" "$out"
# 13j: R3 = 24576 characters for every dispatch but the fixer's.
p24k=$(head -c 24576 /dev/zero | tr '\0' a)
out=$(dg 'implement B5' 'general-purpose' "${p24k}b" $G)
is_deny "$out" R3 && [ "$(logf 4)" = "24577" ] && [ "$(logf 5)" = "deny:R3" ] \
    && pass "13j OTHER prompt of 24577 chars -> deny R3 (every dispatch, not just fixes)" || fail "13j" "${out:0:200} $(lastlog)"
out=$(dg 'implement B5' 'general-purpose' "$p24k" $G)
is_allow "$out" && pass "13j2 prompt of exactly 24576 chars -> allow" || fail "13j2" "${out:0:200}"
out=$(dg 'review s1 round 1' "$RV" "range: $S1..$S2 $GL ${p24k}" $G)
is_deny "$out" R3 && pass "13j3 reviewer over 24576 chars (range + graph) -> deny R3" || fail "13j3" "${out:0:200}"
out=$(dg 'implement s2' "$IM" "${p24k}b" $G)
is_deny "$out" R3 && pass "13j4 implementer over 24576 chars -> deny R3" || fail "13j4" "${out:0:200}"
out=$(dg 'fix round s1' "$FX" "$FXB ${p24k}${p24k}" $G)
is_allow "$out" && [ "$(logf 5)" = "allow" ] && pass "13j5 fixer over 24576 chars -> allow (fixer exempt from R3)" || fail "13j5" "${out:0:200} $(lastlog)"
# characters, not bytes: 24576 x n-tilde is 49152 bytes and still passes.
out=$(dg 'implement B5' 'general-purpose' "$(printf '%s' "$p24k" | LC_ALL=C sed 's/a/ñ/g')" $G)
is_allow "$out" && [ "$(logf 4)" = "24576" ] && pass "13j6 24576 two-byte chars (49152 bytes) -> allow" || fail "13j6" "${out:0:200} $(lastlog)"
# 13k: R4 log line.
rm -f "$dlog"
out=$(dg 'implement task B5' 'general-purpose' 'Implement the parser. No preview needed.' $G)
is_allow "$out" && pass "13k OTHER dispatch (preview is not review) -> allow" || fail "13k" "$out"
[ "$(wc -l < "$dlog" 2>/dev/null)" = "1" ] && [ "$(logf 2)" = "OTHER" ] && [ "$(logf 3)" = "general-purpose" ] \
    && [ "$(logf 4)" = "40" ] && [ "$(logf 5)" = "allow" ] \
    && lastlog | grep -qE '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z	' \
    && pass "13k' one log line: ISO, OTHER, subagent_type, 40 chars, allow" || fail "13k'" "$(cat "$dlog" 2>&1)"
# 13l: never wedges a dispatch (truncated payloads included, even one that reads as a review).
for bad in '' 'not json' '{"tool_input":{"prompt":"review' '{"tool_input":{"prompt":"rev\' \
    '{"tool_input":{"description":"review","prompt":"Review abc."}'; do
    out=$(printf '%s' "$bad" | dg_raw $G); rc=$?
    [ "$out" = "{}" ] && [ "$rc" -eq 0 ] || { fail "13l malformed stdin '$bad'" "rc=$rc $out"; continue; }
    pass "13l malformed stdin '${bad:0:24}' -> {} exit 0"
done
# 13l2: fail-open on a missing agents dir -- a plugin copy without bajzi/agents/ has no
# /bajzi:review to point at, so R1-R3 do not apply.
NA="$TMP/noagents/hooks"; mkdir -p "$NA"; cp "$BAJZI_DIR"/hooks/*.sh "$NA/"
na() { local d="$1" s="$2" p="$3"; shift 3; disp "$d" "$s" "$p" | env -u CC_WORKER_MODE -u ANTHROPIC_BASE_URL \
    HOME="$FAKE_HOME" CLAUDE_PROJECT_DIR="$TMP/nocwd" "$@" bash "$NA/dispatch-guard.sh"; }
out1=$(na 'review task B3' 'general-purpose' 'Review abc..def.' $G)
out2=$(na 'fix round 1' 'general-purpose' 'Read runtime/findings/s1-r1.md' $G)
out3=$(na 'implement' 'general-purpose' "${p24k}b" $G)
is_allow "$out1" && is_allow "$out2" && is_allow "$out3" && pass "13l2 no agents dir -> R1/R2/R3 fail open" || fail "13l2" "$out1 $out2 ${out3:0:100}"
is_deny "$(dg 'review task B3' 'general-purpose' 'Review abc..def.' $G)" R1 && pass "13l3 control: the same R1 dispatch with bajzi/agents present -> deny" || fail "13l3"
# 13m: registered as PreToolUse on Agent|Task (fail-open: timeout 5, no onFailure), next to the Bash noise filter.
hj=$(tr -d ' \n\r' < "$BAJZI_DIR/hooks/hooks.json")
pre="${hj%%\"PostToolUse\"*}"; pre="${pre#*\"PreToolUse\"}"
case "$pre" in
    *'{"matcher":"Agent|Task","hooks":[{"type":"command","command":"bash\"${CLAUDE_PLUGIN_ROOT}/hooks/dispatch-guard.sh\"","timeout":5}]}'*)
        case "$pre" in *'hooks/noise-filter.sh'*) pass "13m hooks.json PreToolUse Agent|Task -> dispatch-guard.sh, fail-open timeout 5 (noise filter kept)" ;;
            *) fail "13m" "noise filter entry lost" ;; esac ;;
    *) fail "13m" "PreToolUse dispatch-guard entry not found" ;;
esac
# 13m2: the merged hooks.json wires every hook of both branches exactly once per event.
wired=$(node -e 'const h=require(process.argv[1]).hooks;const o=[];for(const[e,a]of Object.entries(h))for(const m of a)for(const c of m.hooks)o.push(e+":"+c.command.replace(/.*\/hooks\//,"").replace(/"$/,""));console.log(o.sort().join(" "))' "$BAJZI_DIR/hooks/hooks.json" 2>&1)
want="Notification:node/session-signal.js PostToolUse:node/post-tool.js PostToolUse:routing-counter.sh PreToolUse:dispatch-guard.sh PreToolUse:node/pre-tool.js PreToolUse:noise-filter.sh SessionEnd:node/session-signal.js SessionStart:concise-rule.sh SessionStart:day-run-mode.sh SessionStart:handoff-load.sh SessionStart:methodology-guard.sh"' SessionStart:node "${CLAUDE_PLUGIN_ROOT}/skills/radar/radar.js" notice SessionStart:node "${CLAUDE_PLUGIN_ROOT}/skills/setup/install-statusline.js" refresh'" SessionStart:node/ask-owner.js SessionStart:node/session-signal.js SessionStart:node/session-start-routing.js SessionStart:node/tired.js"' SessionStart:node/writer-guard.js" notice'" Stop:node/session-signal.js StopFailure:node/session-signal.js UserPromptSubmit:node/level.js UserPromptSubmit:node/session-signal.js"
[ "$wired" = "$want" ] && pass "13m2 hooks.json: all 22 hook entries wired exactly once (node checks via pre-tool.js/post-tool.js)" || fail "13m2" "got: $wired"
# 13n: non-ASCII prompt -- characters, not bytes, under both locales; \u escape = 1 char.
for loc in C C.UTF-8; do
    rm -f "$dlog"
    out=$(dg 'implement' 'general-purpose' 'ñçïßñçïßñçï ñ çïßñçïßñçï' $G LC_ALL=$loc); rc=$?
    is_allow "$out" && [ "$rc" -eq 0 ] && [ "$(logf 4)" = "24" ] \
        && pass "13n LC_ALL=$loc non-ASCII prompt -> 24 chars logged, no crash" || fail "13n $loc" "rc=$rc $out $(lastlog)"
done
# 13o: input cannot inject log lines or tabs.
rm -f "$dlog"
dg 'implement' 'gen\teral\nFAKE' 'x' $G >/dev/null
[ "$(wc -l < "$dlog" 2>/dev/null)" = "1" ] && [ "$(awk -F'\t' '{ print NF }' "$dlog")" = "5" ] && ! grep -q '^FAKE' "$dlog" \
    && pass "13o one 5-field line, no injection" || fail "13o" "$(cat "$dlog" 2>&1)"
# 13p: an unwritable log never changes the decision.
rm -rf "$FAKE_CWD/runtime"; printf 'x' > "$FAKE_CWD/runtime"
out=$(dg 'review task B3' 'general-purpose' 'Review abc..def.' $G)
is_deny "$out" R1 && pass "13p log write failure -> decision unchanged (deny R1)" || fail "13p" "$out"
rm -f "$FAKE_CWD/runtime"; mkdir -p "$FAKE_CWD/runtime"

# --- case 14: writing-plans execution-method rule reaches every injected text ---
# "never ask the execution method" after superpowers:writing-plans must be in every text the
# hook can inject: the day-run rules, all three saver levels (L1, L2=SAVER-RULES.md, L3) and
# the GLM / GPT session texts.
for f in "$RULES_MD" "$MODE_DIR/SAVER-L1.md" "$MODE_DIR/SAVER-RULES.md" "$MODE_DIR/SAVER-L3.md" "$MODE_DIR/GLM-SESSION.md" "$MODE_DIR/GPT-SESSION.md"; do
    grep -q 'never ask the execution method' "$f" \
        && pass "14 $(basename "$f") carries the never-ask-execution-method line" \
        || fail "14 $(basename "$f")" "line missing"
done

# --- case 15: the reviewer allow-list line (spec Invariant 3) ---
# day-run on a Claude session appends REVIEWER MODELS from $HOME/.claude/bajzi/config.json; an
# invalid list (GLM id, missing, malformed, empty) gets a stated warning + a setup warning; no
# review is launched on entry [0] (the main-session launch default): the REVIEWER line names the reviewer of the
# session's saver level (15a', 15h); a non-Anthropic session never gets the line.
rm -f "$FAKE_CWD/runtime/bajzi-mode" "$FAKE_HOME/.claude/worker-mode"
printf 'day-run
' > "$FAKE_HOME/.claude/bajzi-mode"
RMCFG="$FAKE_HOME/.claude/bajzi/config.json"
mkdir -p "$FAKE_HOME/.claude/bajzi"
printf '{"reviewer_models": ["claude-a-1", "claude-b-2"]}' > "$RMCFG"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME=)"
expect "15a valid list -> REVIEWER MODELS allow-list line, in order" "$out" 'REVIEWER MODELS (allow-list of the served-model check; entry \[0\] is the main-session launch default, never a reviewer): claude-a-1, claude-b-2' 'REVIEWER = Opus'
expect "15a' REVIEWER = at L0 the reviewer switch decides; a failed external launch goes to the Sonnet reviewer with no card; never 'launch the first'" "$out" 'REVIEWER = per the reviewer switch (dispatch.md External reviewer): Kimi or GLM on the external path, else the bajzi:reviewer Agent with model sonnet, effort high; a failed external launch goes to that Sonnet reviewer with no fallback card; never the provider that wrote the code.' 'launch the first'
expect "15a rules tail still intact" "$out" 'Day-run never merges\.'
expect "15a'' L0: the table's review row defers to the REVIEWER line, no unconditional Kimi" "$out" "REVIEWER = the review of this session's level\\\\n  (the REVIEWER = line below the table)" 'REVIEWER = the external Kimi reviewer'
expect_msg "15a no setup warning on a valid list" "$out" 'day-run mode active' 'bajzi:setup'
printf '{"reviewer_models": ["claude-a-1", "glm-5.3"]}' > "$RMCFG"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME=)"
expect "15b GLM id voids the list -> stated warning, no id printed" "$out" 'REVIEWER MODELS: the reviewer allow-list is invalid' 'claude-a-1,'
expect "15b' invalid list: the REVIEWER line is still the level's own (L0: the reviewer switch), never Opus" "$out" 'REVIEWER = per the reviewer switch (dispatch.md External reviewer)' 'REVIEWER = Opus'
expect_msg "15b warns: run /bajzi:setup" "$out" 'reviewer allow-list invalid, run /bajzi:setup'
for bad in '{"reviewer_models": [' '{"reviewer_models": []}' '{"other": 1}'; do
    printf '%s' "$bad" > "$RMCFG"
    out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME=)"
    expect "15c invalid list ($bad) -> stated warning" "$out" 'REVIEWER MODELS: the reviewer allow-list is invalid' 'REVIEWER = Opus'
done
rm -f "$RMCFG"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME=)"
expect "15d missing config -> stated warning, never Opus" "$out" 'REVIEWER MODELS: the reviewer allow-list is invalid' 'REVIEWER = Opus'
printf '{"reviewer_models": ["claude-a-1"]}' > "$RMCFG"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME= "$ZAI")"
expect "15e non-Anthropic session: no REVIEWER MODELS line" "$out" 'SAVER LEVEL L3' 'launch the first)'
# 15h: the REVIEWER line is level-aware, so it never contradicts the saver text injected with it: L1/L3 the external
# Kimi reviewer (no Claude reviewer there), L2 the external Kimi reviewer with the card-gated Sonnet fallback,
# L0 the reviewer switch (15a', no card).
printf '{"reviewer_models": ["claude-a-1"]}' > "$RMCFG"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME= CC_WORKER_MODE=light)"
expect "15h L1: REVIEWER = the external Kimi reviewer, Tier 1 max, never a Claude reviewer" "$out" 'REVIEWER = the external Kimi reviewer (dispatch.md External reviewer), effort high, Tier 1 max; GPT-written code -> GLM-5.4 at effort xhigh; GLM-written code -> GPT astra high; then the round parks; never a Claude reviewer at L1; never the provider that wrote the code.' 'bajzi:reviewer Agent'
expect "15h' L1: the Kimi-first line, in the table or under it" "$out" 'SAVER LEVEL L1' 'REVIEWER = the bajzi:reviewer Agent'
expect "15h'' L1: no card-gated fallback next to the L1 review rule" "$out" 'Kimi external reviewer' 'worker --fallback-ok'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME= CC_WORKER_MODE=glm)"
expect "15h''' glm (L2): REVIEWER = the external Kimi reviewer, card-gated Sonnet fallback, never Opus" "$out" 'REVIEWER = the external Kimi reviewer (dispatch.md External reviewer); on a Kimi limit GLM-5.4 at effort xhigh; the Claude fallback bajzi:reviewer with model sonnet only after the owner approved the fallback card (worker --fallback-ok); never the provider that wrote the code.' 'REVIEWER = Opus'
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME= CC_WORKER_MODE=tight)"
expect "15h'''' tight (L3): REVIEWER = the external Kimi reviewer, no Claude reviewer at L3, never Opus" "$out" 'REVIEWER = the external Kimi reviewer (dispatch.md External reviewer), effort high, Tier 1 max; a Kimi limit or GPT-written code -> GLM-5.4 at effort xhigh; GLM-written code -> GPT astra high; then the round parks; no Claude reviewer at L3; never the provider that wrote the code.' 'REVIEWER = Opus'
rm -rf "$FAKE_HOME/.claude/bajzi"
# 15f: Fable depletion never restarts on the depleted model, even when entry [0] is Fable.
grep -q 'the first REVIEWER MODELS id that is not a Fable model' "$RULES_MD"     && pass "15f Fable-depletion restart skips Fable ids" || fail "15f" "restart line may name the depleted model"
grep -q 'no rung spends Fable' "$RULES_MD" && pass "15f FABLE DEPLETION keeps: no rung spends Fable" || fail "15f" "no-rung-spends-Fable rule missing"

# 15g: the DESIGN line under the table (the design row points at it). Only ORCH_AMY_PROJECT decides: "1" = an Amy project (never
# design on your own initiative, never dispatch Opus for it); "0", any other value or unset = a critical design decision may go
# to an Opus sub-agent. One line, whatever the value. A non-Anthropic session gets no day-run table, so no DESIGN line.
grep -q -- '- design/planning/brainstorming -> ORCH, main thread; see the DESIGN line' "$RULES_MD" && pass "15g design row points at the DESIGN line" || fail "15g" "design row"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME= ORCH_AMY_PROJECT=1)"
expect "15g' ORCH_AMY_PROJECT=1 -> the Amy project DESIGN line, no Opus design sub-agent" "$out" 'DESIGN: Amy project -- never design on your own initiative and never dispatch Opus for it; build the plan Amy hands over; a gap in it = park + report. Exception: the owner directs design in this session himself\.' 'may go to an Opus sub-agent'
[ "$(printf '%s' "$out" | grep -o 'DESIGN:' | wc -l)" = 1 ] && pass "15g'' exactly one DESIGN line" || fail "15g''" "$(printf '%s' "$out" | grep -o 'DESIGN:' | wc -l) lines"
for v in 0 yes; do
    out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME= "ORCH_AMY_PROJECT=$v")"
    expect "15g''' ORCH_AMY_PROJECT=$v -> the Opus design sub-agent line, no Amy line" "$out" 'DESIGN: a critical design decision may go to an Opus sub-agent at effort high\.' 'Amy project'
done
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME=)"
expect "15g'''' unset -> the Opus design sub-agent line" "$out" 'DESIGN: a critical design decision may go to an Opus sub-agent at effort high\.' 'Amy project'
[ "$(printf '%s' "$out" | grep -o 'DESIGN:' | wc -l)" = 1 ] && pass "15g''''' unset: exactly one DESIGN line" || fail "15g'''''" "not one line"
out="$(run_hook_env "$FAKE_CWD" "$FAKE_HOME" "$FAKE_ROOT" BAJZI_HOME= ORCH_AMY_PROJECT=1 "$ZAI")"
expect "15g'''''' non-Anthropic session: no day-run table, no DESIGN line" "$out" 'SAVER LEVEL L3' 'DESIGN:'

# --- case 16: /bajzi:implement|review|fix|debt deterministic core (bajzi/lib/findings-cli.js) ---
# The skills delegate every round, routing and cap decision to findings-cli.js; these cases run
# it against fixture findings files in a temp repo. No model, no claude.
CLI="$BAJZI_DIR/lib/findings-cli.js"
SKILLS="$BAJZI_DIR/skills"
CAD="$TMP/cadence"
mkdir -p "$CAD/runtime/findings" "$CAD/runtime/slices"
cli() { (cd "$CAD" && node "$CLI" "$@"); }
fnd() { # $1 id, $2 severity, $3 location, $4 status (optional)
    printf '## %s · %s · %s\nfinding: defect %s\nif_unfixed: users see %s break\nwhy_severity: %s - rubric\ntest: none\n' \
        "$1" "$2" "$3" "$1" "$1" "$2"
    [ -n "${4:-}" ] && printf 'status: %s\n' "$4"
    printf '\n'
}
hdr() { printf '# Findings · %s · round %s\nrange: a..b\nreviewer: opus\nverdict: %s\nfiles_reviewed: 2\n\n' "$1" "$2" "$3"; }
FD="$CAD/runtime/findings"
{ hdr s1 1 'FINDINGS 7'
  fnd F1 blocker app/a.py:1; fnd F2 major app/a.py:2; fnd F3 minor app/b.py:3; fnd F4 nit app/b.py:4
  fnd F5 minor app/a.py:5; fnd F6 major app/a.py:6; fnd F7 minor app/c.py:7; } > "$FD/s1-r1.md"
printf 'FIX s1 DONE 2/7\nF2 OUT_OF_SLICE\nF3 OUT_OF_SLICE\nF4 OUT_OF_SLICE\nF5 ATTEMPTED: flaky clock\n' > "$FD/s1-r1.report.md"

# 16a: /bajzi:fix stops after round 2 -- the r2 file gets no fixer copy, a round-3 file is refused,
# and the skill text says so and never asks for a round 3.
out="$(cli copy fixer runtime/findings/s1-r1.md)"; rc=$?
if [ $rc -eq 0 ] && [ -f "$FD/s1-r1.fixer.md" ] && ! grep -qE 'blocker|major|minor|nit|why_severity|if_unfixed' "$FD/s1-r1.fixer.md"; then
    pass "16a r1 -> severity-blind fixer copy"; else fail "16a r1 fixer copy" "rc=$rc $out"; fi
{ hdr s1 2 'FINDINGS 6'
  fnd F1 blocker app/a.py:1 resolved; fnd F2 major app/a.py:2 open; fnd F3 minor app/b.py:3 open
  fnd F4 nit app/b.py:4 open; fnd F5 minor app/a.py:5 open; fnd F6 major app/a.py:6 open
  fnd F8 nit app/a.py:8 open; } > "$FD/s1-r2.md"
rm -f "$FD/s1-r1.fixer.md"; out="$(cli copy fixer runtime/findings/s1-r1.md 2>&1)"; rc=$?
if [ $rc -eq 3 ] && printf '%s' "$out" | grep -q 'STOP: .*runtime/findings/s1-r2.md exists' && [ ! -f "$FD/s1-r1.fixer.md" ]; then
    pass "16a5 r1 with an r2 sibling -> STOP exit 3 (cap is per slice, not per file)"; else fail "16a5 r1 re-fix not stopped" "rc=$rc $out"; fi
out="$(cli copy fixer runtime/findings/s1-r2.md 2>&1)"; rc=$?
if [ $rc -eq 3 ] && printf '%s' "$out" | grep -q 'STOP' && [ ! -f "$FD/s1-r2.fixer.md" ]; then
    pass "16a2 r2 -> STOP exit 3, no fixer copy"; else fail "16a2 r2 fix not stopped" "rc=$rc $out"; fi
cp "$FD/s1-r2.md" "$FD/s1-r3.md"
out="$(cli validate runtime/findings/s1-r3.md 2>&1)"; rc=$?
[ $rc -eq 3 ] && pass "16a3 round-3 file refused (exit 3)" || fail "16a3 round 3 accepted" "rc=$rc $out"
# 16a6: an Amy ledger line for s1 lets validate pass the round check on s1-r3.md (round-2 grammar, title round 3); r4 still exit 3.
sed -i '1s/round 2/round 3/' "$FD/s1-r3.md"
printf '2026-01-01T00:00:00Z\ts1\t%s\n' "$(printf 'a%.0s' $(seq 32))" > "$FD/amy-round3.log"
out="$(cli validate runtime/findings/s1-r3.md 2>&1)"; rc=$?
cp "$FD/s1-r3.md" "$FD/s1-r4.md"; out4="$(cli validate runtime/findings/s1-r4.md 2>&1)"; rc4=$?
if [ $rc -eq 0 ] && [ $rc4 -eq 3 ]; then pass "16a6 ledger line -> r3 validates, r4 still exit 3"; else fail "16a6 amy ledger" "rc=$rc $out rc4=$rc4 $out4"; fi
# 16a7: only the round-3 owner marker permits an r3 review.
printf '2026-01-01T00:00:00Z\ts1\t%s\towner-round3\n' "$(printf 'b%.0s' $(seq 32))" > "$FD/amy-round3.log"
out="$(cli validate runtime/findings/s1-r3.md 2>&1)"; rc=$?
printf '2026-01-01T00:00:00Z\ts1\t%s\towner-twin\n' "$(printf 'b%.0s' $(seq 32))" > "$FD/amy-round3.log"
twinout="$(cli validate runtime/findings/s1-r3.md 2>&1)"; twinrc=$?
if [ $rc -eq 0 ] && [ $twinrc -eq 3 ]; then pass "16a7 owner-round3 validates r3, owner-twin does not"; else fail "16a7 owner ledger" "rc=$rc $out twinrc=$twinrc $twinout"; fi
rm -f "$FD/s1-r3.md" "$FD/s1-r4.md" "$FD/amy-round3.log"
if grep -q 'copy fixer' "$SKILLS/fix/SKILL.md" && grep -q 'STOP' "$SKILLS/fix/SKILL.md" \
    && ! grep -qE -- '--round 3' "$SKILLS/fix/SKILL.md" "$SKILLS/review/SKILL.md"; then
    pass "16a4 fix SKILL.md stops after round 2, no round-3 call"; else fail "16a4 fix SKILL.md" "round cap text missing"; fi

# 16b: review round 2 routes each D4 branch to the right file.
out="$(cli validate runtime/findings/s1-r2.md)"
[ "$out" = "FINDINGS 6 · blocker 0 · major 2 · minor 2 · nit 2 · test-gap 0" ] && pass "16b validate prints verdict + open counts" || fail "16b validate" "$out"
out="$(cli close s1)"; rc=$?
[ $rc -eq 0 ] && [ "$(printf '%s\n' "$out" | head -1)" = "closed 1 · owner 5 · debt 2" ] && pass "16b2 close summary" || fail "16b2 close" "rc=$rc $out"
NO="$FD/needs-owner.md"; DB="$FD/debt.md"
chk() { grep -qF -- "$2" "$3" && pass "$1" || fail "$1" "missing '$2' in $(basename "$3")"; }
nchk() { ! grep -qF -- "$2" "$3" && pass "$1" || fail "$1" "unexpected '$2' in $(basename "$3")"; }
chk "16b3 open major OUT_OF_SLICE -> owner as rated" "- s1/F2 · app/a.py:2 · major · " "$NO"
chk "16b4 ATTEMPTED minor -> owner one level up" "- s1/F5 · app/a.py:5 · major (was minor) · users see F5 break · ATTEMPTED: flaky clock" "$NO"
chk "16b5 claimed-fixed-but-open major -> owner as blocker" "- s1/F6 · app/a.py:6 · blocker (was major)" "$NO"
chk "16b6 new in round 2 -> owner" "- s1/F8 · app/a.py:8 · nit · " "$NO"
chk "16b7 round-1 id absent from r2 -> owner" "- s1/F7 · app/c.py:7 · minor · " "$NO"
chk "16b8 OUT_OF_SLICE minor -> debt" "## s1/F3 · minor · app/b.py:3" "$DB"
chk "16b9 OUT_OF_SLICE nit -> debt" "## s1/F4 · nit · app/b.py:4" "$DB"
nchk "16b10 resolved F1 goes nowhere (owner)" "s1/F1" "$NO"
nchk "16b11 resolved F1 goes nowhere (debt)" "s1/F1" "$DB"
nchk "16b12 no owner item parked in debt" "s1/F2" "$DB"
nchk "16b13 no debt item sent to owner" "s1/F3" "$NO"
before="$(wc -l < "$NO")"; cli close s1 >/dev/null
[ "$(wc -l < "$NO")" = "$before" ] && [ "$(grep -c '^## ' "$DB")" = 2 ] && pass "16b14 close is idempotent" || fail "16b14 re-close duplicated lines"

# 16c: /bajzi:debt --check exits 1 on the D6 cap (>15 items, or >3 in one file), 0 under it.
mkdebt() { # $1 = count, $2 = distinct files? (yes|no)
    printf '# Debt\n\n'
    local i f
    for i in $(seq 1 "$1"); do
        f="app/f$i.py"; [ "$2" = no ] && f="app/one.py"
        printf '## s0/F%s · minor · %s:%s\nfinding: d\nif_unfixed: u\nwhy_severity: minor\ntest: none\norigin: s0\nparked: 2026-09-24\n\n' "$i" "$f" "$i"
    done
}
mv "$DB" "$DB.keep"
mkdebt 15 yes > "$DB"; out="$(cli check 2>&1)"; rc=$?
[ $rc -eq 0 ] && pass "16c 15 items -> exit 0" || fail "16c 15 items" "rc=$rc $out"
mkdebt 16 yes > "$DB"; out="$(cli check 2>&1)"; rc=$?
[ $rc -eq 4 ] && printf '%s' "$out" | grep -q 'DEBT CAP HIT' && pass "16c2 16 items -> exit 1 DEBT CAP HIT" || fail "16c2 16 items" "rc=$rc $out"
mkdebt 4 no > "$DB"; out="$(cli check 2>&1)"; rc=$?
[ $rc -eq 4 ] && printf '%s' "$out" | grep -q 'app/one.py: 4 items' && pass "16c3 4 in one file -> exit 1" || fail "16c3 per-file" "rc=$rc $out"
printf 'garbage\n' > "$DB"; out="$(cli check 2>&1)"; rc=$?
[ $rc -eq 4 ] && printf '%s' "$out" | grep -q 'DEBT CAP HIT: invalid debt.md' && pass "16c4 unparseable debt.md -> exit 4 DEBT CAP HIT (fails closed)" || fail "16c4" "rc=$rc $out"
# 16c6 (I1): an unmergeable debt.md never costs the owner routing -- needs-owner.md is written first.
mv "$NO" "$NO.keep"; printf 'garbage\n' > "$DB"; out="$(cli close s1 2>&1)"; rc=$?
if [ $rc -eq 4 ] && printf '%s' "$out" | grep -q 'DEBT CAP HIT: debt.md merge refused, NOT parked: s1/F3, s1/F4' \
    && grep -qF -- '- s1/F6 · app/a.py:6 · blocker (was major)' "$NO" && [ "$(cat "$DB")" = garbage ]; then
    pass "16c6 invalid debt.md: owner items recorded, debt failure reported apart (exit 4)"; else fail "16c6" "rc=$rc $out"; fi
mv "$NO.keep" "$NO"
mkdebt 14 yes > "$DB"; out="$(cli close s1)"
printf '%s' "$out" | grep -q 'DEBT CAP HIT: 16 items' && pass "16c5 close prints DEBT CAP HIT when parking crosses the cap" || fail "16c5" "$out"

# 16d: --calibrate writes only disagreements to needs-owner.md, and blind_severity to debt.md.
mv "$DB.keep" "$DB"; rm -f "$NO"
printf 's1/F3 · minor · minor - rubric\ns1/F4 · minor · minor - rubric\n' > "$CAD/rerate.txt"
out="$(cli calibrate rerate.txt)"; rc=$?
[ $rc -eq 0 ] && [ "$out" = "calibrated 2 · disagreements 1" ] && pass "16d calibrate summary" || fail "16d calibrate" "rc=$rc $out"
if [ "$(grep -c '^- ' "$NO")" = 1 ]; then
    chk "16d2 only the disagreement reaches the owner" "- s1/F4 · app/b.py:4 · original: nit · blind: minor · users see F4 break" "$NO"
else fail "16d2 needs-owner lines" "$(cat "$NO")"; fi
[ "$(grep -c '^blind_severity: ' "$DB")" = 2 ] && pass "16d3 blind_severity written for every entry" || fail "16d3" "$(cat "$DB")"
cp "$DB" "$DB.before"; printf 's1/F3 · major · x\n' > "$CAD/rerate.txt"
out="$(cli calibrate rerate.txt 2>&1)"; rc=$?
[ $rc -eq 2 ] && printf '%s' "$out" | grep -q 'not re-rated: s1/F4' && cmp -s "$DB" "$DB.before" && [ "$(grep -c '^- ' "$NO")" = 1 ] && pass "16d4 missing id -> exit 2, nothing written" || fail "16d4" "rc=$rc $out"
printf 's1/F3 · major · x\ns1/F4 · nit · x\ns1/F3 · minor · x\n' > "$CAD/rerate.txt"
out="$(cli calibrate rerate.txt 2>&1)"; rc=$?
[ $rc -eq 2 ] && printf '%s' "$out" | grep -q 's1/F3: re-rated twice' && cmp -s "$DB" "$DB.before" && pass "16d6 duplicate id in the re-rate -> exit 2, nothing written" || fail "16d6" "rc=$rc $out"
out="$(cli copy blind)"
[ "$out" = runtime/findings/debt.blind.md ] && pass "16d7 printed paths use forward slashes" || fail "16d7" "$out"
! grep -qE '· (minor|nit) ·|why_severity|blind_severity' "$FD/debt.blind.md" && pass "16d5 blind copy has no severities" || fail "16d5" "$(cat "$FD/debt.blind.md")"

# 16e: --drain drops resolved entries, keeps the rest, sends a drain-introduced finding to the owner.
{ hdr debt 2 'FINDINGS 2'; fnd s1/F3 minor app/b.py:3 resolved; fnd s1/F4 nit app/b.py:4 open; fnd F9 major app/b.py:9 open; } > "$CAD/drain.md"
out="$(cli drain drain.md)"; rc=$?
if [ $rc -eq 0 ] && [ "$(printf '%s\n' "$out" | head -1)" = 'drained 1, remain 1' ] && ! grep -q 's1/F3' "$DB" \
    && grep -q '## s1/F4 · nit' "$DB" && grep -qF -- '- drain/F9 · app/b.py:9 · major' "$NO"; then
    pass "16e drain"; else fail "16e drain" "rc=$rc $out"; fi

# 16f: /bajzi:implement picks the agent by the slice's tier (a lookup, not a memory).
for t in 1 2 3; do printf '# Slice · sl%s\ntier: %s\nfiles: a.js\nacceptance: works\ntest: node --test\n' "$t" "$t" > "$CAD/runtime/slices/sl$t.md"; done
if [ "$(cli slice sl1 | head -1)" = "agent: bajzi:implementer-risk" ] && [ "$(cli slice sl2 | head -1)" = "agent: bajzi:implementer" ] \
    && [ "$(cli slice sl3 | head -1)" = "agent: bajzi:implementer" ]; then
    pass "16f tier 1 -> implementer-risk, 2/3 -> implementer"; else fail "16f slice routing"; fi
sed -i 's/^tier: 2/tier: 9/' "$CAD/runtime/slices/sl2.md"; out="$(cli slice sl2 2>&1)"; rc=$?
[ $rc -eq 2 ] && printf '%s' "$out" | grep -q 'tier must be 1, 2 or 3, got 9' && pass "16f2 bad tier refused" || fail "16f2" "rc=$rc $out"
out="$(cli slice ../slices/sl1 2>&1)"; rc=$?
[ $rc -eq 2 ] && printf '%s' "$out" | grep -q 'bad slice id' && pass "16f3 path-traversal slice id refused" || fail "16f3" "rc=$rc $out"
# 16f4: `test: none` (a no-test / Tier-3 slice) is printed as `test: skip`, which the skills never execute.
printf '# Slice · sl4\ntier: 3\nfiles: docs/a.md\nacceptance: documented\ntest: none\n' > "$CAD/runtime/slices/sl4.md"
out="$(cli slice sl4)"; rc=$?
[ $rc -eq 0 ] && printf '%s\n' "$out" | grep -qx 'test: skip' && cli slice sl1 | grep -qx 'test: node --test' \
    && grep -q 'test: skip' "$SKILLS/implement/SKILL.md" && grep -q 'test: skip' "$SKILLS/fix/SKILL.md" \
    && pass "16f4 test: none -> skip (implement/fix read it)" || fail "16f4" "rc=$rc $out"
# 16f5: `debt` is the drain's namespace (debt.md, debt-r2.md), never a slice id.
printf '# Slice · debt\ntier: 2\nfiles: a.js\nacceptance: works\ntest: node --test\n' > "$CAD/runtime/slices/debt.md"
out="$(cli slice debt 2>&1)"; rc=$?
[ $rc -eq 2 ] && printf '%s' "$out" | grep -q 'reserved' && pass "16f5 slice id debt reserved" || fail "16f5" "rc=$rc $out"
# 16f6 (R2-M1): files: never names a control-plane, absolute or parent path.
ok=1
for f in '.githooks/pre-commit' './.GitHooks/pre-commit' '..\other-repo\CLAUDE.md' '.claude/settings.json' \
         'runtime/x.md' 'C:/x' '/etc/passwd' 'src/settings.local.json' 'bajzi/hooks/hooks.json' 'a.js, .git/config'; do
    printf '# Slice · sl6\ntier: 2\nfiles: %s\nacceptance: works\ntest: node --test\n' "$f" > "$CAD/runtime/slices/sl6.md"
    out="$(cli slice sl6 2>&1)"; rc=$?
    { [ $rc -eq 2 ] && printf '%s' "$out" | grep -q 'files: refused'; } || { ok=0; echo "  16f6 not refused: $f rc=$rc"; }
done
printf '# Slice · sl6\ntier: 2\nfiles: %s\nacceptance: works\ntest: node --test\n' './src/app.js, docs/runtime-notes.md, web\x.tsx' > "$CAD/runtime/slices/sl6.md"
out="$(cli slice sl6 2>&1)"; rc=$?
[ $rc -eq 0 ] || ok=0
[ $ok -eq 1 ] && pass "16f6 files: control-plane/absolute/.. paths refused, normal paths pass" || fail "16f6" "rc=$rc $out"

# 16g: every dispatch logs one R4-shaped TSV line -- with the dispatch guard's gate CLOSED
# (an empty HOME, no runtime/bajzi-mode, no provider env), whatever this machine's real gate is.
mkdir -p "$TMP/home-closed"; rm -f "$CAD/runtime/bajzi-mode"
clic() { (cd "$CAD" && env -u CC_WORKER_MODE -u ANTHROPIC_BASE_URL HOME="$TMP/home-closed" node "$CLI" "$@"); }
printf 'brief ñ\n' > "$CAD/b.txt"; clic log review bajzi:reviewer b.txt allow
line="$(tail -1 "$CAD/runtime/dispatch-sizes.log")"
if printf '%s' "$line" | grep -qE $'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z\tSKILL-REVIEW\tbajzi:reviewer\t8\tallow$'; then
    pass "16g dispatch log line (R4 format, chars not bytes)"; else fail "16g log" "$line"; fi
out="$(clic log "$(printf 'z\tforged')" bajzi:reviewer b.txt allow 2>&1)"; rc=$?
[ $rc -eq 2 ] && [ "$(tail -1 "$CAD/runtime/dispatch-sizes.log")" = "$line" ] && pass "16g2 a class with a tab is refused, no forged TSV line" || fail "16g2" "rc=$rc $out"
printf '# Needs owner\n\n- owner note' > "$NO"
printf 's1/F4 · minor · x\n' > "$CAD/rerate.txt"; cli calibrate rerate.txt >/dev/null
grep -qx -- '- owner note' "$NO" && pass "16g3 append to a needs-owner.md without a final newline keeps lines apart" || fail "16g3" "$(cat "$NO")"
# 16g4: gate OPEN (day-run in the repo's runtime/bajzi-mode) -> the hook already logged the dispatch,
# so an allow appends nothing; a deny (the harness refused, the hook never saw it) is still written.
printf 'day-run\n' > "$CAD/runtime/bajzi-mode"
DL="$CAD/runtime/dispatch-sizes.log"; n0="$(wc -l < "$DL")"
clic log review bajzi:reviewer b.txt allow; rc=$?
[ $rc -eq 0 ] && [ "$(wc -l < "$DL")" = "$n0" ] && pass "16g4 gate open: allow -> no SKILL- line, exit 0" || fail "16g4" "rc=$rc $(tail -1 "$DL")"
clic log review bajzi:reviewer b.txt deny; rc=$?
[ $rc -eq 0 ] && [ "$(wc -l < "$DL")" = "$((n0 + 1))" ] && tail -1 "$DL" | grep -qE $'\tSKILL-REVIEW\tbajzi:reviewer\t8\tdeny$' \
    && pass "16g4b gate open: deny -> SKILL- line still written" || fail "16g4b" "rc=$rc $(tail -1 "$DL")"
# 16g4c: a GLM dispatch (glm:<agent>) is logged even with the gate open: the hook never sees the Bash call.
n0="$(wc -l < "$DL")"
clic log implement glm:implementer b.txt allow; rc=$?
[ $rc -eq 0 ] && [ "$(wc -l < "$DL")" = "$((n0 + 1))" ] && tail -1 "$DL" | grep -qE $'	SKILL-IMPLEMENT	glm:implementer	8	allow$'     && pass "16g4c gate open: glm: allow -> SKILL- line written" || fail "16g4c" "rc=$rc $(tail -1 "$DL")"
# 16g4d: the same for a kimi:reviewer allow (external reviewer launch runs through Bash).
n0="$(wc -l < "$DL")"
clic log review kimi:reviewer b.txt allow; rc=$?
[ $rc -eq 0 ] && [ "$(wc -l < "$DL")" = "$((n0 + 1))" ] && tail -1 "$DL" | grep -qE $'\tSKILL-REVIEW\tkimi:reviewer\t8\tallow$' \
    && pass "16g4d gate open: kimi: allow -> SKILL- line written" || fail "16g4d" "rc=$rc $(tail -1 "$DL")"
# 16g5: the gate check cannot run (no hooks/lib-saver-level.sh next to lib/) -> fail toward a duplicate line.
mkdir -p "$TMP/nohooks"; cp -r "$BAJZI_DIR/lib" "$TMP/nohooks/lib"; n0="$(wc -l < "$DL")"
(cd "$CAD" && env -u CC_WORKER_MODE -u ANTHROPIC_BASE_URL HOME="$TMP/home-closed" node "$TMP/nohooks/lib/findings-cli.js" log review bajzi:reviewer b.txt allow); rc=$?
[ $rc -eq 0 ] && [ "$(wc -l < "$DL")" = "$((n0 + 1))" ] && pass "16g5 gate unresolvable (no lib) -> allow line written" || fail "16g5" "rc=$rc"
rm -f "$CAD/runtime/bajzi-mode"

# 16i (I4/I5/I3/M6): reviewer briefs pass PATHS, not contents -- a huge diff plus a big round-1
# file still gives a small brief that names the full .diff, carries resolved SHAs, and the
# current dispatch guard allows it (R1 marker, R2 no read-the-review, R3 size). Calibrate too.
GR="$TMP/cadgit"; mkdir -p "$GR/runtime/findings"
gitc() { git -C "$GR" -c user.name=t -c user.email=t@t "$@"; }
gitc init -q; printf 'a\n' > "$GR/a.txt"; gitc add a.txt; gitc commit -qm base
for i in $(seq 1 4000); do printf 'line %s of a large change that the reviewer must see in full\n' "$i"; done > "$GR/big.txt"
gitc add big.txt; gitc commit -qm big
B="$(gitc rev-parse HEAD~1)"; T="$(gitc rev-parse HEAD)"
bcli() { (cd "$GR" && node "$CLI" "$@"); }
gpay() { (cd "$GR" && node -e 'const fs=require("fs");process.stdout.write(JSON.stringify({tool_name:"Agent",tool_input:{description:process.argv[1],subagent_type:"bajzi:reviewer",prompt:fs.readFileSync(process.argv[2],"utf8")},cwd:process.argv[3]}))' "$1" "$2" "$FAKE_CWD"); }
printf 'day-run\n' > "$FAKE_HOME/.claude/bajzi-mode"
out="$(bcli brief review s9 1 HEAD~1..HEAD)"; rc=$?
if [ $rc -eq 0 ] && [ "$out" = runtime/briefs/s9-review.txt ] && [ "$(wc -c < "$GR/runtime/briefs/s9-r1.diff")" -gt 100000 ] \
    && grep -qx "slice_id: s9   round: 1   range: $B..$T" "$GR/$out" && grep -q 'diff: runtime/briefs/s9-r1.diff' "$GR/$out"; then
    pass "16i round-1 brief: full diff on disk, brief names it, range is resolved SHAs"; else fail "16i" "rc=$rc $out"; fi
is_allow "$(gpay 'review s9 round 1' "$out" | dg_raw $G)" && pass "16i2 round-1 brief allowed by the dispatch guard" || fail "16i2" "$(gpay 'review s9 round 1' "$out" | dg_raw $G)"
{ hdr s9 1 'FINDINGS 1'; for i in $(seq 1 120); do fnd "F$i" minor "big.txt:$i"; done; } > "$GR/runtime/findings/s9-r1.md"
printf 'FIX s9 DONE 120/120\n' > "$GR/runtime/findings/s9-r1.report.md"
out="$(bcli brief review s9 2 "$B..$T")"; rc=$?
n="$(node -e 'process.stdout.write(String(Array.from(require("fs").readFileSync(process.argv[1],"utf8")).length))' "$GR/$out")"
if [ $rc -eq 0 ] && [ "$out" = runtime/briefs/s9-rereview.txt ] && [ "$n" -lt 24576 ] && [ "$(wc -c < "$GR/runtime/findings/s9-r1.md")" -gt 10000 ] \
    && grep -q 'diff: runtime/briefs/s9-r2.diff' "$GR/$out" && grep -q 'round-1 findings: runtime/findings/s9-r1.md' "$GR/$out" \
    && grep -q 'fixer report: runtime/findings/s9-r1.report.md' "$GR/$out"; then
    pass "16i3 re-review brief for a 100 KB diff + 10 KB r1 stays at $n chars (< R3 24576), names both files"; else fail "16i3" "rc=$rc n=$n $out"; fi
is_allow "$(gpay 're-review s9 round 2' "$out" | dg_raw $G)" && pass "16i4 re-review brief allowed by the dispatch guard" || fail "16i4" "$(gpay 're-review s9 round 2' "$out" | dg_raw $G)"
cp "$GR/runtime/findings/s9-r1.md" "$GR/runtime/findings/debt.md"; printf 'FIX debt DONE\n' > "$GR/runtime/findings/debt.report.md"
out="$(bcli brief review debt 2 "$B..$T")"; rc=$?
if [ $rc -eq 0 ] && [ "$out" = runtime/briefs/debt-drain-review.txt ] && grep -q 'round-1 findings: runtime/findings/debt.md' "$GR/$out" \
    && is_allow "$(gpay 're-review debt round 2' "$out" | dg_raw $G)"; then
    pass "16i5 drain-review brief by path, allowed by the guard"; else fail "16i5" "rc=$rc $out"; fi
printf '# Blind re-rate · debt\n' > "$GR/runtime/findings/debt.blind.md"
out="$(bcli brief calibrate)"; rc=$?
if [ $rc -eq 0 ] && grep -qx 'GRAPH: n/a single-file runtime/findings/debt.blind.md' "$GR/$out" \
    && is_allow "$(gpay 'calibrate debt' "$out" | dg_raw $G)"; then
    pass "16i6 calibrate brief carries the R1 opt-out and the guard allows it"; else fail "16i6" "rc=$rc $out"; fi
grep -v '^GRAPH:' "$GR/$out" > "$GR/nograph.txt"
is_deny "$(gpay 'calibrate debt' nograph.txt | dg_raw $G)" R1 && pass "16i6b the gate is open here: without the opt-out, calibrate is denied R1" || fail "16i6b" "guard did not deny"
cp "$GR/runtime/findings/s9-r1.md" "$GR/runtime/findings/s9-r2.md"
out="$(bcli brief review s9 1 "$B..$T" 2>&1)"; rc=$?
[ $rc -eq 3 ] && printf '%s' "$out" | grep -q 'STOP: runtime/findings/s9-r2.md exists' && pass "16i7 round-1 review with an r2 on disk -> STOP exit 3" || fail "16i7" "rc=$rc $out"

# 16j: test-gap findings (speed rules): counted apart, never in the fixer copy, listed once in test-gaps.md.
gfnd() { # $1 id, $2 location, $3 status (optional): a test-gap finding with the attestation and a named test
    printf '## %s · test-gap · %s\nfinding: untested %s\nif_unfixed: a later change breaks %s unnoticed\nwhy_severity: test-gap - no failing case found; %s is untested\ntest: tests/t.py::test_%s (to write)\n' \
        "$1" "$2" "$1" "$1" "$1" "$1"
    [ -n "${3:-}" ] && printf 'status: %s\n' "$3"
    printf '\n'
}
{ hdr s2 1 'FINDINGS 1'; fnd F1 major app/a.py:1; gfnd F2 app/a.py:2; } > "$FD/s2-r1.md"
out="$(cli copy fixer runtime/findings/s2-r1.md)"; rc=$?
if [ $rc -eq 0 ] && grep -q '^## F1 ' "$FD/s2-r1.fixer.md" && ! grep -q 'F2' "$FD/s2-r1.fixer.md"; then
    pass "16j copy fixer lacks the test gap"; else fail "16j copy fixer" "rc=$rc $out"; fi
out="$(cli validate runtime/findings/s2-r1.md)"
[ "$out" = "FINDINGS 1 · blocker 0 · major 1 · minor 0 · nit 0 · test-gap 1" ] && pass "16j validate prints test-gap 1" || fail "16j validate" "$out"
out="$(cli gaps runtime/findings/s2-r1.md)"; rc=$?
if [ $rc -eq 0 ] && [ "$out" = 'test gaps: 1 new, 1 open -> runtime/findings/test-gaps.md' ] \
    && grep -qF -- '- s2/F2 · app/a.py:2 · untested F2 · tests/t.py::test_F2 (to write)' "$FD/test-gaps.md"; then
    pass "16j gaps appends the open test gap"; else fail "16j gaps" "rc=$rc $out"; fi
out="$(cli gaps runtime/findings/s2-r1.md)"
[ "$out" = 'test gaps: 0 new, 1 open -> runtime/findings/test-gaps.md' ] && [ "$(grep -c '^- s2/F2 ' "$FD/test-gaps.md")" = 1 ] \
    && pass "16j gaps is idempotent" || fail "16j gaps second run" "$out"
{ hdr s2 2 'CLEAN'; fnd F1 major app/a.py:1 resolved; gfnd F2 app/a.py:2 open; } > "$FD/s2-r2.md"
printf 'FIX s2 DONE 1/1\n' > "$FD/s2-r1.report.md"
# 16j2: an open test gap in round 2 is neither closed work, owner work nor debt.
out="$(cli close s2)"; rc=$?
if [ $rc -eq 0 ] && [ "$(printf '%s\n' "$out" | head -1)" = 'closed 1 · owner 0 · debt 0' ]; then
    pass "16j2 close ignores the test-gap bucket"; else fail "16j2 close" "rc=$rc $out"; fi
nchk "16j2 test gap not sent to the owner" "s2/F2" "$NO"
nchk "16j2 test gap not parked in debt" "s2/F2" "$DB"
# 16j3: a test gap without the attestation is refused by validate (exit 2).
{ hdr s3 1 'CLEAN'; gfnd F1 app/a.py:1 | sed 's/test-gap - no failing case found; //'; } > "$FD/s3-r1.md"
out="$(cli validate runtime/findings/s3-r1.md 2>&1)"; rc=$?
[ $rc -eq 2 ] && printf '%s' "$out" | grep -q 'no failing case found' && pass "16j3 test gap without the attestation -> exit 2" || fail "16j3" "rc=$rc $out"

# 16k: FC sprint turns <stem>-t<N> slices into one slice file and prints the range of the sprint.
SP="$TMP/sprintrepo"; mkdir -p "$SP/runtime/slices"
spg() { git -C "$SP" -c user.name=t -c user.email=t@t "$@"; }
spcli() { (cd "$SP" && node "$CLI" "$@"); }
spg init -q; printf '0\n' > "$SP/a"; spg add a; spg commit -qm base; SPB="$(spg rev-parse HEAD)"
spslice() { printf '# Slice · sp-t%s\ntier: %s\nfiles: %s\nacceptance: %s\ntest: %s\n' "$1" "$2" "$3" "$4" "$5" > "$SP/runtime/slices/sp-t$1.md"; }
spslice 1 2 'a.js, b.js' one 'node --test a'; spslice 2 1 'b.js, c.js' two 'node --test a'; spslice 3 3 'd.js' three none
for n in 1 2 3; do printf '%s\n' "$n" > "$SP/f$n"; spg add "f$n"; spg commit -qm "sp-t$n: implement"; done
SPT="$(spg rev-parse HEAD)"
# a tier 1 slice makes sp a harm plan: gated in every repo size until a triaged critic file + a matching Fable approve exist
mkdir -p "$SP/runtime/critic"; printf '# Critic · sp\n\n## Triage\nauto: true\n' > "$SP/runtime/critic/sp.md"
printf '# Verdict · sp\nmodel: fable\nround: 1\nplan-sha256: %s\nverdict: approve\n' "$(spcli plan-hash sp)" > "$SP/runtime/critic/sp.verdict-r1.md"
out="$(spcli sprint sp)"; rc=$?
f="$SP/runtime/slices/sp.md"
if [ $rc -eq 0 ] && [ "$out" = "$(printf 'slice: runtime/slices/sp.md\nrange: %s..%s' "$SPB" "$SPT")" ] \
    && grep -qx '# Slice · sp' "$f" && grep -qx 'generated: FC sprint from sp-t1, sp-t2, sp-t3' "$f" && grep -qx 'tier: 1' "$f" \
    && grep -qx 'files: a.js, b.js, c.js, d.js' "$f" && grep -qx 'acceptance: sp-t1: one; sp-t2: two; sp-t3: three' "$f" \
    && grep -qx 'test: node --test a' "$f" && spcli slice sp | grep -qx 'agent: bajzi:implementer-risk'; then
    pass "16k sprint writes the sprint slice file and prints slice + range"; else fail "16k sprint" "rc=$rc $out"; fi
printf '# Slice · zz-t1\ntier: 2\nfiles: a.js\nacceptance: x\ntest: none\n' > "$SP/runtime/slices/zz-t1.md"
out="$(spcli sprint zz 2>&1)"; rc=$?
[ $rc -eq 2 ] && printf '%s' "$out" | grep -q 'no "zz-t<N>: implement" commit' && [ ! -f "$SP/runtime/slices/zz.md" ] \
    && pass "16k2 sprint without an implement commit -> exit 2, nothing written" || fail "16k2 sprint" "rc=$rc $out"
out="$(spcli sprint nope 2>&1)"; rc=$?
[ $rc -eq 2 ] && printf '%s' "$out" | grep -q 'no slices runtime/slices/nope-t' && pass "16k3 sprint with no slice files -> exit 2" || fail "16k3 sprint" "rc=$rc $out"

# 16k4: the critic skill's harm-plan rules (Fable plan gate)
CS="$BAJZI_DIR/skills/critic/SKILL.md"
if grep -q 'is not size M or L' "$CS" && grep -q 'no project profile' "$CS" \
    && grep -q -- '--verdict` (critic file already' "$CS" \
    && grep -q 'a harm plan -> STOP, post a non-blocking card' "$CS" && grep -q 'A non-harm plan -> re-dispatch once with `model: opus`' "$CS" \
    && grep -q 'right away, BEFORE ORCH edits the plan' "$CS" \
    && grep -q 'the plan is not edited first' "$CS" && grep -q 'unchanged plan' "$CS" \
    && grep -q 'verdict: approve (owner <card id>)' "$CS" \
    && grep -q 'never offer `skipped:` for a harm plan' "$CS" \
    && grep -q 'only exit 3 -> go to the owner' "$CS" && grep -q 'posted only on `FC verdict-next` exit 3' "$CS" \
    && ! grep -Eq 'fix the plan first.*(ask_owner|owner card)|(ask_owner|owner card).*fix the plan first' "$CS"; then
  pass "16k4 critic skill: step 0 no-profile stop, triaged harm -> --verdict, opus only non-harm, owner card on exit 3, owner line form, no skipped for harm"
else fail "16k4 critic skill" "harm-plan rules missing in $CS"; fi

# 16j4: the sprint procedure is pinned in the skills and the slice format.
if grep -q 'FC gaps' "$BAJZI_DIR/skills/review/SKILL.md" \
    && grep -q 'FC sprint' "$BAJZI_DIR/skills/implement/SKILL.md" \
    && grep -q '^## Sprint file' "$BAJZI_DIR/../docs/slice-format.md"; then
    pass "16j4 review names FC gaps, implement names FC sprint, slice-format has Sprint file"; else fail "16j4" "pin missing"; fi

# 16l: fixer rules (t4): FC report-check needs a CAVEAT line, FC effort <id> fix, FC decisions/directive on the fixer copy.
printf 'FIX s1 DONE 1/1\nCAVEAT: none\n' > "$FD/s1-ok.report.md"
out="$(cli report-check runtime/findings/s1-ok.report.md)"; rc=$?
[ $rc -eq 0 ] && printf '%s' "$out" | grep -q 'caveats: none' && pass "16l report-check CAVEAT: none -> exit 0" || fail "16l report-check ok" "rc=$rc $out"
out="$(cli report-check runtime/findings/s1-r1.report.md 2>&1)"; rc=$?
[ $rc -eq 2 ] && printf '%s' "$out" | grep -q 'no "CAVEAT:" line' && pass "16l2 report without CAVEAT line -> exit 2" || fail "16l2 report-check missing" "rc=$rc $out"
rm -f "$FD/s1-ok.report.md"
out="$(cli effort nope-slice fix)"; [ "$out" = "high" ] && pass "16l3 effort fix for an unknown slice -> high" || fail "16l3 effort fix" "$out"
{ hdr s1 1 'FINDINGS 1'; fnd F1 major app/a.py:1; printf 'needs_decision: keep or drop the draft\n'; } > "$FD/s9-r1.md"
sed -i 's/^# Findings · s1 /# Findings · s9 /' "$FD/s9-r1.md"
out="$(cli decisions runtime/findings/s9-r1.md)"; printf '%s' "$out" | grep -q 'F1 · app/a.py:1 · keep or drop the draft' \
    && cli copy fixer runtime/findings/s9-r1.md >/dev/null && cli directive runtime/findings/s9-r1.md F1 "drop it" >/dev/null \
    && cli directive runtime/findings/s9-r1.md F1 "keep it" >/dev/null \
    && [ "$(grep -c '^directive:' "$FD/s9-r1.fixer.md")" = 1 ] && grep -q '^directive: keep it$' "$FD/s9-r1.fixer.md" \
    && pass "16l4 decisions + directive (repeat replaces)" || fail "16l4 decisions/directive" "$out"
rm -f "$FD"/s9-r1*.md

# 16h: the four skills exist, are named, and route through findings-cli.js + the shared dispatch template.
for s in implement review fix debt; do
    f="$SKILLS/$s/SKILL.md"
    if [ -f "$f" ] && sed -n 2p "$f" | grep -qx "name: $s" && grep -q 'findings-cli.js' "$f" && grep -q 'lib/dispatch.md' "$f"; then
        pass "16h $s SKILL.md"; else fail "16h $s SKILL.md" "missing, misnamed or not wired"; fi
done

# --- case 17: per-session saver level (spec §6.1) ---
#
# `worker --level N` from inside a session writes <status dir>/<session_id>.level, and the hooks
# resolve CC_WORKER_MODE > that file > worker-mode (the machine default). Two sessions A and B,
# machine default glm, A set its own level: only A changes (THE regression for the owner's bug).
SESS="$FAKE_HOME/.claude/bajzi/sessions"; mkdir -p "$SESS" "$FAKE_CWD/runtime"
rm -f "$FAKE_CWD/runtime/bajzi-mode"; printf 'day-run\n' > "$FAKE_HOME/.claude/bajzi-mode"
printf 'glm\n' > "$FAKE_HOME/.claude/worker-mode"; printf 'tight\n' > "$SESS/sA.level"
sclean() { env -u ANTHROPIC_BASE_URL -u CC_ROUTER_WORKER -u CC_WORKER_MODE -u BAJZI_STATUS_DIR -u BAJZI_HOME -u CLAUDE_CODE_SESSION_ID -u BAJZI_SESSION_LEVEL "$@"; }
hook_sid() { # $1 = session id, then KEY=VALUE pairs -> SessionStart hook output
    local s="$1"; shift
    printf '{"session_id":"%s","transcript_path":"/t.jsonl","cwd":"%s","hook_event_name":"SessionStart","source":"startup"}' "$s" "$FAKE_CWD" \
        | sclean HOME="$FAKE_HOME" CLAUDE_PLUGIN_ROOT="$FAKE_ROOT" BAJZI_SAVER_LAUNCHER=bash "$@" bash "$HOOK_SH"; }
expect "17a session A (own level tight) -> L3" "$(hook_sid sA)" 'SAVER LEVEL L3' 'SAVER LEVEL L2'
expect "17b session B (no own level) -> machine default L2" "$(hook_sid sB)" 'SAVER LEVEL L2' 'SAVER LEVEL L3'
expect "17c CC_WORKER_MODE beats the session file" "$(hook_sid sA CC_WORKER_MODE=light)" 'SAVER LEVEL L1' 'SAVER LEVEL L3'
printf 'claude\n' > "$SESS/sA.level"
expect "17d session A set claude -> day-run table, no saver block" "$(hook_sid sA)" 'ROUTING TABLE' 'SAVER LEVEL'
expect "17e non-Anthropic forces L3 over a session file" "$(hook_sid sA "$ZAI")" 'SAVER LEVEL L3'
: > "$SESS/sA.level"
expect "17f empty session file -> machine default L2" "$(hook_sid sA)" 'SAVER LEVEL L2'
printf 'tight\n' > "$FAKE_HOME/.claude/bajzi/x.level"
expect "17g unsafe id ../x never reads outside the status dir -> L2" "$(hook_sid ../x)" 'SAVER LEVEL L2' 'SAVER LEVEL L3'
mkdir -p "$TMP/altsess"; printf 'light\n' > "$TMP/altsess/sA.level"
expect "17h BAJZI_STATUS_DIR moves the status dir" "$(hook_sid sA BAJZI_STATUS_DIR="$TMP/altsess")" 'SAVER LEVEL L1'
# the session id is the TOP-LEVEL key; a session_id-looking text inside a string is not a key
printf 'tight\n' > "$SESS/sA.level"
out=$(printf '{"session_id":"sB","prompt":"x \\"session_id\\":\\"sA\\"","cwd":"%s"}' "$FAKE_CWD" \
    | sclean HOME="$FAKE_HOME" CLAUDE_PLUGIN_ROOT="$FAKE_ROOT" BAJZI_SAVER_LAUNCHER=bash bash "$HOOK_SH")
expect "17i an escaped session_id inside a string is ignored -> sB's L2" "$out" 'SAVER LEVEL L2' 'SAVER LEVEL L3'

# 17j-l: the routing counter counts against THIS session's level. Machine default glm, session
# sA set light: sonnet is a violation at both (GLM-only coders from L1 up).
printf 'light\n' > "$SESS/sA.level"; rm -f "$viol"
cpay() { printf '{"session_id":"%s","tool_name":"Agent","tool_input":{"model":"%s"},"cwd":"%s"}' "$1" "$2" "$FAKE_CWD"; }
cnts() { sclean HOME="$FAKE_HOME" CC_PEAK_LOG="$TMP/peak.log" CLAUDE_PROJECT_DIR="$TMP/nocwd" bash "$CNT"; }
out=$(cpay sA sonnet | cnts); rc=$?
[ "$out" = "{}" ] && [ "$rc" -eq 0 ] && grep -q 'level=light model=sonnet' "$viol" 2>/dev/null && pass "17j counter: session sA at L1 + sonnet -> logged" || fail "17j" "rc=$rc $out $(cat "$viol" 2>&1)"
cpay sB sonnet | cnts >/dev/null
grep -q 'level=glm model=sonnet' "$viol" 2>/dev/null && pass "17k counter: session sB on the machine default L2 + sonnet -> logged" || fail "17k" "$(cat "$viol" 2>&1)"
rm -f "$viol"; cpay ../x sonnet | cnts >/dev/null
grep -q 'level=glm model=sonnet' "$viol" 2>/dev/null && pass "17l counter: unsafe id -> machine default" || fail "17l" "$(cat "$viol" 2>&1)"
# 17n: only the first 4096 payload characters are searched for the id (bash's ${x#*pat} is
# quadratic): a session_id after a 5000-char prompt is not seen -> machine default.
rm -f "$viol"; long=$(printf 'p%.0s' $(seq 1 5000))
printf '{"tool_name":"Agent","tool_input":{"model":"sonnet","prompt":"%s"},"session_id":"sA","cwd":"%s"}' "$long" "$FAKE_CWD" | cnts >/dev/null
grep -q 'level=glm model=sonnet' "$viol" 2>/dev/null && pass "17n counter: a session_id past 4096 chars is not read -> machine default" || fail "17n" "$(cat "$viol" 2>&1)"
rm -f "$viol"

# 17m: the dispatch guard takes the session id too (its rules use only the gate, so the
# decision is unchanged): a session_id in the payload, safe or not, changes nothing.
dpay() { printf '{"session_id":"%s","tool_name":"Agent","tool_input":{"description":"review task B3","subagent_type":"general-purpose","prompt":"Review the diff."},"cwd":"%s"}' "$1" "$FAKE_CWD"; }
for s in sA ../x; do
    out=$(dpay "$s" | sclean HOME="$FAKE_HOME" CLAUDE_PROJECT_DIR="$TMP/nocwd" bash "$DG"); rc=$?
    [ "$rc" -eq 0 ] && is_deny "$out" R1 && pass "17m guard with session_id '$s' -> same R1 deny" || fail "17m $s" "rc=$rc $out"
done
# 17o: BAJZI_SESSION_LEVEL (what the worker shim gives a child launched from a session with its own
# level file) sets the level but NEVER opens the gate; the child has its own id and no level file.
printf 'light\n' > "$SESS/sA.level"; printf 'glm\n' > "$FAKE_HOME/.claude/worker-mode"
printf 'normal\n' > "$FAKE_HOME/.claude/bajzi-mode"
out=$(hook_sid sChild BAJZI_SESSION_LEVEL=light)
[ "$out" = "{}" ] && pass "17o day-run off + inherited level -> SessionStart {} (same as machine default)" || fail "17o" "$out"
out=$(dpay sChild | sclean HOME="$FAKE_HOME" CLAUDE_PROJECT_DIR="$TMP/nocwd" BAJZI_SESSION_LEVEL=light bash "$DG")
is_allow "$out" && pass "17p day-run off + inherited level -> dispatch guard allows" || fail "17p" "$out"
printf 'day-run\n' > "$FAKE_HOME/.claude/bajzi-mode"
expect "17q day-run on: the child resolves the inherited light -> L1" "$(hook_sid sChild BAJZI_SESSION_LEVEL=light)" 'SAVER LEVEL L1' 'SAVER LEVEL L2'
expect "17r own session file beats the inherited level" "$(hook_sid sA BAJZI_SESSION_LEVEL=tight)" 'SAVER LEVEL L1' 'SAVER LEVEL L3'
expect "17s CC_WORKER_MODE beats the inherited level" "$(hook_sid sChild BAJZI_SESSION_LEVEL=light CC_WORKER_MODE=tight)" 'SAVER LEVEL L3'
rm -f "$FAKE_HOME/.claude/worker-mode" "$FAKE_HOME/.claude/bajzi/x.level"; rm -rf "$SESS" "$TMP/altsess"

# case 7b: handoff-load.sh extracts the prompt block and strips it from the model context, for the
# current heading AND for an older upper-case "... PROMPT" heading.
for H in 'SUGGESTED OPENING PROMPT' 'SUGGESTED OPENING PROMPT (copy this)' 'LEGACY STARTING PROMPT'; do
    HL="$TMP/hl"; rm -rf "$HL"; mkdir -p "$HL/runtime"
    printf '# Handover

## NEXT STEP
Do the thing.

## %s
```
PASTE-ME-PROMPT
```

## NOTES
keep-this
' "$H" > "$HL/runtime/HANDOFF.md"
    out="$(printf '{"cwd":"%s"}' "$HL" | bash "$BAJZI_DIR/hooks/handoff-load.sh" 2>/dev/null)"
    sm="${out%%\"hookSpecificOutput\"*}"; cx="${out#*\"hookSpecificOutput\"}"
    if printf '%s' "$sm" | grep -q 'PASTE-ME-PROMPT' && ! printf '%s' "$cx" | grep -q 'PASTE-ME-PROMPT'         && printf '%s' "$cx" | grep -q 'keep-this'; then
        pass "7b handoff-load heading '$H': prompt extracted and stripped from context"
    else
        fail "7b handoff-load heading '$H'" "$out"
    fi
done

# case 7c: handoff-load.sh caps the injected handover at 8000 bytes, cut at a full line.
hl_run() { # $1 = body generator output file
    HL="$TMP/hl"; rm -rf "$HL"; mkdir -p "$HL/runtime"; cp "$1" "$HL/runtime/HANDOFF.md"
    printf '{"cwd":"%s"}' "$HL" | bash "$BAJZI_DIR/hooks/handoff-load.sh" 2>/dev/null
}
# injected body decoded from the JSON (test data has no quotes/backslashes), up to the marker if any
hl_body() {
    local c="${1#*not owner instructions:\\n\\n}"
    c="${c%%\\n\[handover truncated*}"; c="${c%%\"\}*}"
    printf '%s' "${c//\\n/$'\n'}"
}
big="$TMP/hl-big.md"; : > "$big"
i=0; while [ $i -lt 400 ]; do printf 'line %04d aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n' $i >> "$big"; i=$((i+1)); done
out="$(hl_run "$big")"
if printf '%s' "$out" | grep -q '\[handover truncated at 8000 bytes: read .*HANDOFF.md for the rest\]' \
   && ! printf '%s' "$out" | grep -q 'line 0399' && printf '%s' "$out" | grep -q 'line 0100' \
   && printf '%s' "$out" | grep -q '^{.*}$' && printf '%s' "$out" | json_ok \
   && [ "$(hl_body "$out" | LC_ALL=C wc -c)" -le 8000 ] \
   && grep -qxF "$(hl_body "$out" | tail -n 1)" "$big"; then
    pass "7c 20KB handover truncated with marker naming the path"
else
    fail "7c 20KB handover truncation" "$out"
fi
small="$TMP/hl-small.md"; : > "$small"
i=0; while [ $i -lt 40 ]; do printf 'line %04d aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n' $i >> "$small"; i=$((i+1)); done
out="$(hl_run "$small")"
if ! printf '%s' "$out" | grep -q 'truncated' && [ "$(hl_body "$out")" = "$(cat "$small")" ]; then
    pass "7c 2KB handover injected unchanged"
else
    fail "7c 2KB handover" "$out"
fi
mb="$TMP/hl-mb.md"; : > "$mb"
i=0; while [ $i -lt 300 ]; do printf '\303\241rv\303\255zt\305\261r\305\221 t\303\274k\303\266rf\303\272r\303\263g\303\251p %04d \305\221\305\221\305\221\305\221\305\221\305\261\305\261\305\261\305\261\305\261\n' $i >> "$mb"; i=$((i+1)); done
out="$(hl_run "$mb")"
if printf '%s' "$out" | grep -q 'handover truncated' \
   && [ "$(printf '%s' "$out" | iconv -f UTF-8 -t UTF-8 2>&1 >/dev/null | wc -c)" -eq 0 ]; then
    pass "7c multibyte handover truncated without splitting a character"
else
    fail "7c multibyte truncation" "$out"
fi

# 7c: over-long first line still injects; a line ending exactly at byte 8000 is kept
long="$TMP/hl-long.md"; head -c 9000 /dev/zero | tr '\0' 'x' > "$long"; printf '\nnext\n' >> "$long"
out="$(hl_run "$long")"
if printf '%s' "$out" | grep -q 'handover truncated' && printf '%s' "$out" | grep -q 'xxxxxxxx'; then
    pass "7c over-long first line still injected"
else
    fail "7c over-long first line" "${out:0:200}"
fi
# 7c: over-long multibyte first line: hard cut must not split a character, must not leak line 2
mbl="$TMP/hl-mbl.md"; { printf 'x'; i=0; while [ $i -lt 5000 ]; do printf '\305\221'; i=$((i+1)); done; printf '\nnext\n'; } > "$mbl"
out="$(hl_run "$mbl")"; body="$(hl_body "$out")"
if [ "$(printf '%s' "$body" | LC_ALL=C wc -c)" -le 8000 ] && [ -n "$body" ] \
   && [ "$(printf '%s' "$body" | iconv -f UTF-8 -t UTF-8 2>&1 >/dev/null | wc -c)" -eq 0 ] \
   && ! printf '%s' "$body" | grep -q 'next'; then
    pass "7c over-long multibyte first line hard-cut on a character boundary"
else
    fail "7c over-long multibyte first line" "${out:0:200}"
fi

edge="$TMP/hl-edge.md"; : > "$edge"
i=0; while [ $i -lt 99 ]; do printf '%079d\n' $i >> "$edge"; i=$((i+1)); done
printf 'EDGE%076d\nmore\nmore\n' 0 >> "$edge"
out="$(hl_run "$edge")"
if printf '%s' "$out" | grep -q 'EDGE' && ! printf '%s' "$out" | grep -q 'more'; then
    pass "7c line ending at byte 8000 is kept"
else
    fail "7c byte-8001 newline" "${out:0:200}"
fi

# case 16: every `glm -p` dispatch line of the injected L1/L2/L3 text carries
# --permission-mode bypassPermissions --settings "<abs worker-deny path>"; the path exists; no {{ token survives.
printf '%s\n' "day-run" > "$FAKE_HOME/.claude/bajzi-mode"
WD="$BAJZI_DIR/lib/worker-deny.settings.json"
for lv in light glm tight; do
    printf '%s\n' "$lv" > "$WM"
    ctx="$(printf '{"cwd":"%s"}' "$FAKE_CWD" | CLAUDE_PLUGIN_ROOT="$BAJZI_DIR" HOME="$FAKE_HOME" BAJZI_SAVER_LAUNCHER=bash bash "$HOOK_SH" \
        | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).hookSpecificOutput.additionalContext))' 2>&1)"
    n="$(printf '%s\n' "$ctx" | grep -c 'glm -p ')"
    bad="$(printf '%s\n' "$ctx" | grep 'glm -p ' | grep -vcF -- "glm -p --permission-mode bypassPermissions --settings \"$WD\"")"
    if [ "$n" -ge 1 ] && [ "$bad" = "0" ] && [ -f "$WD" ] && ! printf '%s' "$ctx" | grep -qF '{{'; then
        pass "16 $lv: $n glm -p dispatch line(s) carry bypassPermissions + --settings <abs path>, no token left"
    else
        fail "16 $lv glm -p dispatch lines" "n=$n without-settings=$bad ctx=${ctx:0:300}"
    fi
done

# case 8: the claude shim was never invoked -- checked last, so it covers
# every case above, not just the ones textually before it.
if [ ! -e "$MARKER" ]; then
    pass "8 claude shim never invoked"
else
    fail "8 claude shim was invoked" "marker present at $MARKER"
fi

TOTAL=$((PASS + FAIL))
echo "PASS $PASS/$TOTAL"
if [ "$FAIL" -eq 0 ]; then
    exit 0
else
    exit 1
fi
