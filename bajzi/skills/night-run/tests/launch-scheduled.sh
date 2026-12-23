#!/usr/bin/env bash
# Real runner for the watcher guard and finish; isolated stand-ins for launch and signal timing.
set -euo pipefail
skill=$(cd "$(dirname "$0")/.." && pwd)
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
export HOME=$t ORCH_NTFY_TOPIC='' ORCH_NTFY_TOPIC_FILE=$t/missing ORCH_NOTIFY_NO_TOAST=1
export PATH=$t/bin:/usr/bin:/bin
unset CLAUDE_BIN NIGHT_FENCE_REQUIRED
mkdir -p "$t/bin" "$t/plugin"
printf '#!/bin/bash\n: >"$HOME/called"\n' >"$t/bin/claude"
chmod +x "$t/bin/claude"
deadline=$(date -d '+2 hours' '+%F %H:%M')
night=$(date +%F)
ok(){ printf 'ok %s\n' "$1"; }
expect(){
  local want=$1 rc=0; shift
  "$@" </dev/null >"$t/out" 2>"$t/err" || rc=$?
  if [[ $rc != "$want" ]]; then
    printf 'expected %s, got %s: %s\n' "$want" "$rc" "$(<"$t/err")" >&2
    return 1
  fi
}
fresh(){
  nd="$t/$1/night dir" base="$t/$1/base dir"
  dest=$base/.claude/settings.local.json
  mkdir -p "$nd" "$base"
  printf 'night\n' >"$nd/settings.local.json"
  printf 'BASE=%q\nNIGHT_DIR=%q\n' "$base" "$nd" >"$nd/config.env"
  cat >>"$nd/config.env" <<'CONFIG'
PROJECT=sample
REPO=sample
LOCAL_ONLY=1
BASE_BRANCH=main
BRANCH_PREFIX=sample
MODEL=sonnet
PER_STORY_TIMEOUT=60
DISK_FLOOR_GB=0
GIT_USER_NAME=Fixture
GIT_USER_EMAIL=test@example.invalid
WATCH_INTERVAL=0
SUPERVISE=0
CONFIG
  : >"$nd/BRIEF.md"; : >"$nd/queue.txt"
  args=(--night-dir "$nd" --date "$night" --deadline "$deadline")
}
original(){ mkdir -p "$base/.claude"; printf original >"$dest"; }
restored(){ [[ $(<"$dest") == original && ! -e $nd/settings-restore && ! -e $nd/settings-installed ]]; }

# Start with a real, installed fence. An empty queue still publishes the exact watcher argv.
fresh g; original
mv "$dest" "$dest.bak"
printf '%s\n%s\n' "$dest.bak" "$dest" >"$nd/settings-restore"
cp "$nd/settings.local.json" "$dest"; cp "$dest" "$nd/settings-installed"
expect 0 env NIGHT_FENCE_REQUIRED=1 setsid bash "$skill/run.sh" --config "$nd/config.env" --date "$night" --deadline "$deadline"
restored
mapfile -t argv <"$nd/run.args"
rm -f "$t/called"
printf 'S1|first|-|check\n' >"$nd/queue.txt"
# An unguarded replay would reach a busy lock (3), not the required pre-lock refusal (2).
exec 9>>"$nd/run.flock"; flock -n 9
fail=0
for marker in missing different absent; do
  if [[ $marker == absent ]]; then rm "$dest"; fi
  if [[ $marker == different ]]; then cp "$nd/settings.local.json" "$nd/settings-installed"; fi
  if expect 2 env NIGHT_FENCE_REQUIRED=1 setsid "${argv[@]}" && [[ $(wc -l <"$t/err") == 1 && ! -e $t/called ]]; then
    ok "g: refused replay ($marker marker) after real finish"
  else fail=1; fi
done
exec 9>&-
fresh h; original
cp "$skill"/{run.sh,model-aliases.sh} "$t/plugin/"
if expect 2 bash "$t/plugin/run.sh" --config "$nd/config.env" && [[ $(wc -l <"$t/err") == 1 && ! -e $nd/logs && ! -e $nd/run.flock && ! -e $nd/state.txt ]]; then
  ok 'h: missing settings helper refused before state'
else fail=1; fi
(( fail == 0 ))

cp "$skill"/{settings-fence.sh,launch-scheduled.sh} "$t/plugin/"
launch=$t/plugin/launch-scheduled.sh
cat >"$t/plugin/run.sh" <<'RUN'
#!/usr/bin/env bash
set -eu
[[ $1 == --config && $3 == --deadline && $5 == --date && $# == 6 ]]
. "$2"
[[ $PWD == "$BASE" && $NIGHT_FENCE_REQUIRED == 1 && $CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS == 3600000 ]]
[[ -z ${CLAUDECODE+x} && -z ${BAJZI_SPLIT+x} && ! -t 0 && ! -t 1 && ! -t 2 ]]
[[ $(readlink /proc/self/fd/0) == /dev/null ]]
cd "$NIGHT_DIR"
exec 9>>run.flock; flock -n 9 || exit 3
cmp settings-installed "$BASE/.claude/settings.local.json"
cp settings-installed seen
printf '%s\n%s\n' "$4" "$6" >dates
"${CLAUDE_BIN:-claude}"
case ${MODE:-0} in
  stop)
    trap 'printf "S1 INTERRUPTED\n" >>state; exit 143' TERM
    trap 'touch hup; exit 129' HUP
    printf '%s\n' "$$" >ready
    for ((i=0;i<200;i++)); do sleep 0.05; done
    exit 99;;
  handoff)
    # Let the test process take over the lock before this runner exits.
    exec 9>&-
    printf 'handoff\n' >ready
    for ((i=0;i<200;i++)); do [[ ! -e taken ]] || exit 3; sleep 0.025; done
    exit 99;;
  delay)
    # The helper inherits the runner's locked fd 9 beyond the runner's exit.
    (sleep 1; touch released) &
    exit 3;;
  *) exit "${MODE:-0}";;
esac
RUN
refusal(){
  expect 4 bash "$launch" "${args[@]}"
  [[ $(wc -l <"$t/err") == 1 && ! -e $nd/settings-restore ]]
}
fresh a
rm "$nd/settings.local.json"; refusal
[[ ! -e $base/.claude ]]
original; touch "$nd/settings.local.json"; chmod 000 "$nd/settings.local.json"
# Root bypasses file modes; a dangling link is unreadable even with that capability.
if [[ -r $nd/settings.local.json ]]; then rm "$nd/settings.local.json"; ln -s missing "$nd/settings.local.json"; fi
refusal; restored
ok 'a: missing/unreadable permissions refuse without creating or changing BASE settings'

fresh b; original
# Compare the actual scheduled fence with the standalone launcher's Step 1.
sed -n '/^# Step 1:/,/^# Step 2:/p' "$skill/templates/launch.sh.tmpl" >"$t/step"
BASE=$base ND=$nd bash -u "$t/step" >/dev/null
cp "$dest" "$t/template"
expect 0 env CLAUDECODE=1 BAJZI_SPLIT=1 setsid bash "$launch" "${args[@]}"
cmp "$t/template" "$nd/seen"; restored
printf '%s\n%s\n' "$deadline" "$night" | cmp - "$nd/dates"
ok 'b/f: same installed bytes, pinned dates, scrubbed environment and no TTY'

# A private session, and only the two known child pids, even for the group HUP case.
ready(){
  for ((i=0;i<200;i++)); do
    if [[ -s $1 ]]; then return; fi
    sleep 0.025
  done
  printf 'timeout waiting for %s\n' "$1" >&2; return 1
}
for scenario in c c3 c4; do
  fresh "$scenario"; original
  MODE=stop setsid bash "$launch" "${args[@]}" </dev/null >"$t/out" 2>"$t/err" & wrapper=$!
  ready "$nd/ready"; runner=$(<"$nd/ready")
  [[ $(ps -o ppid= -p "$runner" | tr -d ' ') == "$wrapper" ]]
  case $scenario in
    c) kill -TERM "$wrapper";;
    c3)
      # Deliver HUP by pid to every fixture member of the wrapper's process group.
      group=$(ps -o pgid= -p "$wrapper")
      if [[ $(ps -o pgid= -p "$runner") == "$group" ]]; then kill -HUP "$runner"; fi
      kill -HUP "$wrapper";;
    c4) kill -TERM "$wrapper" "$runner";;
  esac
  rc=0; wait "$wrapper" || rc=$?
  [[ $rc == 143 && ! -e $nd/hup && $(<"$nd/state") == 'S1 INTERRUPTED' ]]
  restored
  ok "$scenario: one interruption and restore"
done

# Hold the installer just after the atomic rename, while it still has settings.flock.
cat >"$t/bin/mv" <<'MV'
#!/bin/bash
/bin/mv "$@" || exit 1
if [[ ${!#} == "$TARGET" ]]; then
  printf 'installed\n' >"$HOME/installing"
  sleep 0.4
fi
MV
chmod +x "$t/bin/mv"
fresh c2; original
TARGET=$dest bash "$launch" "${args[@]}" </dev/null >"$t/out" 2>"$t/err" & wrapper=$!
ready "$t/installing"; kill -TERM "$wrapper"
rc=0; wait "$wrapper" || rc=$?
[[ $rc == 143 && ! -e $nd/seen && ! -s $t/err ]]; restored
rm "$t/bin/mv"
ok 'c2: TERM during install restores without launching'

for code in 0 2 3 130 137 143; do
  fresh "d-$code"; original
  expect "$code" env MODE=$code bash "$launch" "${args[@]}"
  restored
done
fresh busy; original
exec 9>>"$nd/run.flock"; flock -n 9
expect 3 bash "$launch" "${args[@]}"
exec 9>&-
restored; [[ ! -e $nd/settings.flock && ! -e $nd/seen ]]
ok 'd/d2: runner status including 3 with free lock; busy precheck changes nothing'

fresh e; original
mkdir -p "$t/.local/bin"; cp "$t/bin/claude" "$t/.local/bin/"
rm -f "$t/called"
expect 0 env -i HOME="$t" PATH=/usr/bin:/bin bash "$launch" "${args[@]}"
[[ -e $t/called ]]; restored
CLAUDE_BIN=missing-binary refusal
printf 'CLAUDE_BIN=missing-binary\n' >>"$nd/config.env"; refusal
ok 'e: minimal PATH fallback only for unset binary'

fresh i
for bad in 23:00 invalid '2025-02-30 23:00'; do args[5]=$bad; refusal; done
[[ ! -e $base/.claude ]]
ok 'i: bare, malformed and impossible deadlines refused'

fresh j; original
expect 3 env MODE=delay bash "$launch" "${args[@]}"
[[ -f $nd/released ]]; restored
ok 'j: end probe waits for a short-lived holder'

fresh handoff; original
MODE=handoff bash "$launch" "${args[@]}" </dev/null >"$t/out" 2>"$t/err" & wrapper=$!
ready "$nd/ready"
exec 9>>"$nd/run.flock"; flock -n 9; touch "$nd/taken"
rc=0; wait "$wrapper" || rc=$?
[[ $rc == 3 && -s $nd/settings-restore ]]; cmp "$dest" "$nd/settings-installed"
exec 9>&-
expect 0 bash "$launch" "${args[@]}"; restored
ok 'busy end probe leaves the fence in place until the next launch finishes'

fresh k
expect 4 env -u HOME bash "$launch" "${args[@]}"
[[ $(wc -l <"$t/err") == 1 ]]
printf 'NIGHT_DIR=%q\n' "$base" >>"$nd/config.env"; refusal
[[ ! -e $base/.claude ]]
ok 'k: missing HOME and mismatched NIGHT_DIR refuse before install'

# A refusal before the install leaves nothing under BASE, on a full disk included: the settings
# directory is not created while the night directory cannot take the logs or the settings lock.
fresh l; : >"$nd/logs"; refusal; [[ ! -e $base/.claude ]]
fresh l2; mkdir "$nd/settings.flock"; refusal; [[ ! -e $base/.claude ]]
ok 'l/l2: uncreatable logs or unopenable settings lock refuse before creating BASE settings'


# Backup failures refuse before overwrite. A failed atomic replacement on a
# re-render must still allow cleanup to recognize the previously installed fence.
fresh backup; original
printf '#!/bin/bash\nexit 1\n' >"$t/bin/cp"; chmod +x "$t/bin/cp"
refusal; restored
# A copy that fails half-way must not leave its partial backup under BASE either.
printf '#!/bin/bash\necho partial >>"${!#}"; exit 1\n' >"$t/bin/cp"
refusal; restored; [[ $(ls -A "$base/.claude") == settings.local.json ]]
rm "$t/bin/cp"
fresh rerender; original
BASE=$base ND=$nd bash -u "$t/step" >/dev/null
printf 'replacement\n' >"$nd/settings.local.json"
cat >"$t/bin/mv" <<'MV'
#!/bin/bash
if [[ $1 == -fT && ${!#} == "$TARGET" ]]; then exit 1; fi
exec /bin/mv "$@"
MV
chmod +x "$t/bin/mv"
expect 1 env TARGET="$dest" bash "$launch" "${args[@]}"
restored
ok 'backup refusal and failed re-render retain the original'
