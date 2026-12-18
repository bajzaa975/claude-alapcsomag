#!/usr/bin/env bash
# Exercise the real runner with a fake story CLI. No provider or remote calls.
set -eu
. "$(dirname "$0")/lib.sh"
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
nr_make_base "$t/base"
cat >"$t/claude" <<'FAKE'
#!/usr/bin/env bash
set -eu
: "${CALLS:?}"
prompt=$2
shift 2
printf '%s\n' "$*" >>"$CALLS"
[[ ${BAJZI_NIGHT_STORY:-} == 1 ]] || exit 0
case "$prompt" in
  *'Story: Q1 '*) id=Q1 ;;
  *'Story: Q2 '*) id=Q2 ;;
  *) exit 2 ;;
esac
printf '%s\n' "$id" >>"$CALLS.ids"
if [[ $* == *'--effort medium'* ]]; then
  [[ $prompt == *'gpt -p'* && $prompt == *'gpt|merge-forbidden'* ]] || exit 2
fi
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
  nr_queue "$nd" Q1 Q2
  nr_config "$nd/cfg" "$nd" "$t/base" "$t/claude" 'QUOTA_MAX_WAITS=0' "$@"
  export CALLS=$nd/calls
  setsid -w bash "$NR_RUN" --config "$nd/cfg" >"$nd/out" 2>&1
}
run default
[[ $(wc -l <"$CALLS.ids") == 2 ]] && ! grep -q -- '--effort' "$CALLS" || exit 1
ok 'L0 has no effort override'
for limit in session model; do
  LIMIT=$limit run "$limit" MODEL=fable STORY_EFFORT=medium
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
