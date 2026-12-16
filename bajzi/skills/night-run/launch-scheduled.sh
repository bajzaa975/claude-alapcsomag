#!/usr/bin/env bash
# Blocking launch for an already rendered night. The scheduler owns this process.
set -u
refuse(){ printf 'launch-scheduled.sh: %s\n' "$1" >&2; exit 4; }
usage(){ refuse 'expected --night-dir PATH --deadline "YYYY-MM-DD HH:MM" --date YYYY-MM-DD'; }
[[ -n ${HOME:-} ]] || refuse 'HOME is required'
ND='' deadline='' run_date=''
while (( $# )); do
  (( $# >= 2 )) && [[ -n $2 ]] || usage
  case $1 in
    --night-dir) [[ -z $ND ]] || usage; ND=$2;;
    --deadline) [[ -z $deadline ]] || usage; deadline=$2;;
    --date) [[ -z $run_date ]] || usage; run_date=$2;;
    *) usage;;
  esac
  shift 2
done
day='[0-9]{4}-[0-9]{2}-[0-9]{2}'
[[ $deadline =~ ^$day\ [0-9]{2}:[0-9]{2}$ ]] && date -d "$deadline" >/dev/null 2>&1 || usage
[[ $run_date =~ ^$day$ ]] && date -d "$run_date" >/dev/null 2>&1 || usage
[[ $ND == /* && -f $ND/config.env && -r $ND/config.env ]] || refuse 'need an absolute night directory with readable config.env'
# Source once in isolation. Keep an inherited CLAUDE_BIN, but require the two paths from config.
config=$(
  unset BASE NIGHT_DIR
  # shellcheck source=/dev/null
  . "$ND/config.env" >/dev/null 2>&1 || exit 1
  printf '%s\n%s\n%s\n%s\n' "${BASE:-}" "${NIGHT_DIR:-}" "${CLAUDE_BIN+set}" "${CLAUDE_BIN:-claude}"
) || refuse 'cannot load config.env'
mapfile -t fields <<<"$config"
[[ ${#fields[@]} == 4 && ${fields[0]} == /* && -d ${fields[0]} && ${fields[1]} -ef $ND ]] || refuse 'invalid BASE or NIGHT_DIR mismatch'
BASE=${fields[0]}
[[ -f $ND/settings.local.json && -r $ND/settings.local.json ]] || refuse 'missing or unreadable settings.local.json'
if [[ -z ${fields[2]} ]] && ! command -v claude >/dev/null 2>&1; then
  export PATH="$HOME/.local/bin:$PATH"
fi
command -v -- "${fields[3]}" >/dev/null 2>&1 || refuse 'CLAUDE_BIN not found in launch PATH'
skill=$(cd "$(dirname "$0")" && pwd) || refuse 'cannot locate plugin'
for file in run.sh settings-fence.sh; do
  [[ -f $skill/$file && -r $skill/$file ]] || refuse "missing $file"
done
cd "$BASE" 2>/dev/null || refuse 'cannot enter BASE'
flock -n "$ND/run.flock" true 2>/dev/null || { printf 'launch-scheduled.sh: runner lock unavailable\n' >&2; exit 3; }

NIGHT_DIR=$ND
LOGS=$NIGHT_DIR/logs
log(){ printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" >>"$LOGS/runner.log"; }
# shellcheck source=/dev/null
. "$skill/settings-fence.sh" 2>/dev/null || refuse 'cannot load settings-fence.sh'

# Keep the probe lock through restore: never remove a live runner's fence.
cleanup() (
  exec 9>>"$ND/run.flock" && flock -w 5 9 || exit 0
  exec 8>>"$ND/settings.flock" && flock 8 || exit 1
  restore_night_settings
)
finish(){
  trap '' TERM INT HUP
  cleanup || { printf 'launch-scheduled.sh: settings cleanup failed\n' >&2; exit 1; }
  exit "$1"
}
stop(){
  # Bash can dispatch a trap between starting the child and assigning $!.
  if (( starting )); then pending=$1; return; fi
  trap '' TERM INT HUP
  # The scheduler may already have sent TERM to the entire cgroup.
  if [[ -n $pid ]]; then
    sleep 1
    if kill -0 "$pid" 2>/dev/null; then kill -TERM "$pid" 2>/dev/null || :; fi
    while kill -0 "$pid" 2>/dev/null; do wait "$pid" || :; done
  fi
  finish "$1"
}
pid='' starting=0 pending=0
trap 'stop 143' TERM HUP
trap 'stop 130' INT
mkdir -p "$LOGS" 2>/dev/null || refuse 'cannot prepare the logs directory'
install_night_settings 2>/dev/null || {
  rc=$?
  if (( rc == 4 )); then refuse 'settings not installed: lock, backup or settings directory failed'; fi
  printf 'launch-scheduled.sh: settings install failed\n' >&2
  finish 1
}

export CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=3600000
for v in $(compgen -e); do
  case "$v" in ANTHROPIC_*|CC_ROUTER_*|CC_WORKER_MODE|CLAUDE_CODE_SUBAGENT_MODEL|CLAUDECODE|CLAUDE_CODE_SESSION_ID|CLAUDE_CODE_BRIDGE_SESSION_ID|CLAUDE_CODE_MESSAGING_SOCKET|CLAUDE_CODE_MESSAGING_TOKEN|CLAUDE_CODE_CHILD_SESSION|CLAUDE_CODE_SESSION_ATTENDED|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_EXECPATH|CLAUDE_PID|CLAUDE_EFFORT|BAJZI_SESSION_LEVEL|BAJZI_SPLIT|BAJZI_SANDBOX) unset "$v";; esac
done
export NIGHT_FENCE_REQUIRED=1
starting=1
setsid bash "$skill/run.sh" --config "$ND/config.env" --deadline "$deadline" --date "$run_date" </dev/null >>"$LOGS/console.log" 2>&1 &
pid=$!
starting=0
if (( pending )); then stop "$pending"; fi
wait "$pid"
finish "$?"
