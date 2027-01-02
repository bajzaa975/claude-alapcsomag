#!/usr/bin/env bash
# Exercise the real runner with a fake story CLI. No provider or remote calls.
set -eu
. "$(dirname "$0")/lib.sh"
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
# Start like a scrubbed night launcher, without day-run or worker-mode files.
export HOME="$t/home" SAVER_GUARD="$NR_SKILL_DIR/../../hooks/node/saver-guard.js"
mkdir -p "$HOME"
unset ORCH_CTX_LIMITS_FILE CLAUDE_CODE_SESSION_ATTENDED
unset CC_WORKER_MODE CC_WORKER_MODE_FILE CC_GPT_BUILDER BAJZI_SESSION_LEVEL CLAUDE_PROJECT_DIR ANTHROPIC_BASE_URL
# Even an attended launch with a live pane at L0 must not lower the story runner's pin.
export CLAUDE_CODE_SESSION_ATTENDED=1 ORCH_CTX_LIMITS_FILE="$t/limits.json"
printf '%s\n' '{"level":"claude"}' > "$ORCH_CTX_LIMITS_FILE"
nr_make_base "$t/base"
mkdir -p "$t/base/runtime"
cat >"$t/claude" <<'FAKE'
#!/usr/bin/env bash
set -eu
: "${CALLS:?}"
prompt=$2
shift 2
printf '%s\n' "$*" >>"$CALLS"
printf '%s\n' "${CC_WORKER_MODE:-}" >>"$CALLS.modes"
[[ ${BAJZI_NIGHT_STORY:-} == 1 ]] || exit 0
case "$prompt" in
  *'Story: Q1 '*) id=Q1 ;;
  *'Story: Q2 '*) id=Q2 ;;
  *) exit 2 ;;
esac
if [[ $* == *'--effort medium'* ]]; then
  [[ $prompt == *'gpt -p'* && $prompt == *'gpt|merge-forbidden'* ]] || exit 2
  node <<'JS'
const assert = require('node:assert/strict');
const { check } = require(process.env.SAVER_GUARD);
assert.equal(process.env.CC_WORKER_MODE, 'quality');
// The fixture checkout lives under /tmp, normally an exempt write target.
const opts = { tmpdir: process.env.HOME + '/tmp', posixTmp: '' };
for (const [tool_name, tool_input, rule] of [
  ['Agent', { subagent_type: 'bajzi:implementer', model: 'sonnet' }, 'r1-agent'],
  ['Edit', { file_path: process.cwd() + '/app.js' }, 'r2-edit'],
]) {
  const result = check({ cwd: process.cwd(), tool_name, tool_input }, opts);
  assert.equal(result?.kind, 'deny');
  assert.equal(result.rule, 'saver-guard');
  const log = require('node:fs').readFileSync('runtime/routing-violations.log', 'utf8');
  assert.ok(log.trimEnd().split('\n').at(-1).split('\t').includes(`rule=${rule}`));
}
JS
else
  [[ ${CC_WORKER_MODE:-} == claude && $prompt != *'gpt -p'* && $prompt != *'bajzi:reviewer'* &&
     $prompt == *'general-purpose'*'writer model'*'general-purpose'*'model sonnet'* ]] || exit 2
fi
printf '%s\n' "$id" >>"$CALLS.ids"
if [[ $* == *'--model fable'* || ${LIMIT:-} == repeated ]]; then
  printf "You've hit your %s limit · resets unknown\n" "$LIMIT"
  exit 1
fi
printf 'RESULT %s parked PR#- review=parked rounds=0 reason=gpt\n' "$id"
FAKE
chmod +x "$t/claude"
run(){
  local nd=$t/$1
  shift
  nr_make_night "$nd"
  if [[ $nd == "$t/large" ]]; then
    printf '%s\n' 'Reviewer `claude-opus-5-5` claude-3-5-sonnet-20241022[1m] claude-fable-5-2[1m].' "$paths" >>"$nd/BRIEF.md"
    cp "$nd/BRIEF.md" "$nd/original"
  fi
  nr_queue "$nd" Q1 Q2
  nr_config "$nd/cfg" "$nd" "$t/base" "$t/claude" 'QUOTA_MAX_WAITS=0' "$@"
  export CALLS=$nd/calls
  setsid -w bash "$NR_RUN" --config "$nd/cfg" >"$nd/out" 2>&1
}

grep -Fq 'Sonnet low -> Sonnet medium' "$NR_SKILL_DIR/templates/BRIEF.md.tmpl"
grep -Fq 'sol low -> sol high -> real programming' "$NR_SKILL_DIR/SKILL.md"
ok 'L0 and L1 spell out mechanical implementation and fix retries'

run default
[[ $(wc -l <"$CALLS.ids") == 2 ]] && ! grep -q -- '--effort' "$CALLS" || exit 1
! grep -vx claude "$CALLS.modes" || exit 1
ok 'L0 pins Claude for stories and report without effort override'
run legacy MODEL=claude-opus-5-5
[[ $(grep -cE -- '--model opus( |$)' "$CALLS") == 3 ]] # both stories and narrative
grep -q 'RUN start .* model=opus ' "$t/legacy/logs/runner.log"
ok 'a saved Claude id becomes the family alias for launches and logging'
paths='docs/claude-opus-5-5-notes.md docs/claude-opus-5-5 claude-opus-5-5.md fix-claude-opus-5-5 claude-opus-5-5-notes claude-opus-5-5[1m]x'
run large 'MODEL=claude-opus-5-5[1m]'
[[ $(grep -cE -- '--model opus( |$)' "$CALLS") == 3 ]]
ok 'a saved large-context Claude id launches on the plain family alias'
for brief in "$t/large"/BRIEF-Q{1,2}.md; do
  grep -Fxq 'Reviewer `opus` sonnet fable.' "$brief"
  grep -Fxq "$paths" "$brief"
done
cmp "$t/large/original" "$t/large/BRIEF.md"
ok 'only standalone versioned ids change in the story copies, never the saved brief'
for provider in glm-opus codex,gpt-6.2-astra; do
  run "$provider" "MODEL=$provider"
  [[ $(grep -Fc -- "--model $provider " "$CALLS") == 3 ]]
  ok "the runner passes --model $provider unchanged"
done
for limit in session model; do
  model=fable
  if [[ $limit == model ]]; then model=claude-fable-5-2; fi
  LIMIT=$limit run "$limit" MODEL=$model STORY_EFFORT=medium
  nd=$t/$limit
  [[ $(<"$CALLS.ids") == $'Q1\nQ1\nQ2' ]]
  [[ $(grep -c -- '--model fable --effort medium' "$CALLS") == 1 ]]
  [[ $(grep -c -- '--model opus --effort medium' "$CALLS") == 3 ]] # retry, Q2, narrative
  [[ $(grep -c 'MODEL-SWITCH fable->opus (resets=unknown)' "$nd/logs/runner.log") == 1 ]]
  [[ ! -e $nd/quota-until ]]
  [[ $(grep -c 'MODEL-SWITCH fable->opus' "$nd"/REPORT-*.md) == 1 ]]
  [[ $(grep -c 'parked .*reason=gpt' "$nd"/REPORT-*.md) == 2 ]]
  ok "$limit limit retries once, keeps Opus and reports the switch and GPT parks"
done
LIMIT=repeated run repeated MODEL=fable STORY_EFFORT=medium
[[ $(<"$CALLS.ids") == $'Q1\nQ1' && -e $t/repeated/quota-until ]]
grep -q 'DEFERRED-quota ' "$t/repeated"/REPORT-*.md
ok 'a second limit on Opus uses the normal quota gate'
LIMIT=weekly run weekly MODEL=fable STORY_EFFORT=medium
[[ $(<"$CALLS.ids") == Q1 && -e $t/weekly/quota-until ]]
grep -q 'DEFERRED-quota-weekly' "$t/weekly"/REPORT-*.md
if grep -q MODEL-SWITCH "$t/weekly/logs/runner.log"; then exit 1; fi
ok 'weekly cap stops Fable without switching'
printf 'quality: %d passed, 0 failed\n' "$NR_PASS"
