#!/usr/bin/env bash
# tests/watch.sh — night-watch.sh scenarios, no run.sh, no claude, no model.
#
# Every scenario builds its OWN throwaway NIGHT_DIR, config.env and queue under
# one scratch tree, runs `night-watch.sh --once`, and greps the single status
# line. The only processes it starts are its own `flock` holders and its own
# run.sh STUB — nothing else is ever signalled.
#
# This file does NOT source tests/lib.sh: it needs no fake claude, no git base
# and no night runner at all. It shares only the scratch CONVENTION with the
# other three — everything it creates lives under $NR_SCRATCH.
#
#   bash tests/watch.sh        # PASS/FAIL per scenario, non-zero on any FAIL
#   NR_SCRATCH=/some/dir bash tests/watch.sh

set -u

HERE=$(cd "$(dirname "$0")" && pwd)
WATCH=$HERE/../night-watch.sh
[ -x "$WATCH" ] || { echo "FAIL: $WATCH is not executable"; exit 1; }

NR_SCRATCH=${NR_SCRATCH:-${TMPDIR:-/tmp}/night-run-tests}
mkdir -p "$NR_SCRATCH" || exit 1
export ORCH_NTFY_TOPIC= ORCH_NTFY_TOPIC_FILE="$NR_SCRATCH/no-such-ntfy-topic" ORCH_NOTIFY_NO_TOAST=1   # tests never reach ntfy.sh or show a toast
WT=$(mktemp -d "$NR_SCRATCH/watch.XXXXXX") || exit 1
FAILED=0
# Scenarios that probe runner liveness need flock; without it they SKIP, not FAIL.
if command -v flock >/dev/null 2>&1; then HAVE_FLOCK=1; else HAVE_FLOCK=0; fi
HOLDERS=""

# ---------------------------------------------------------------- helpers ---
mkdir -p "$WT/bin"

# A stub run.sh: it records the argv it was restarted with and exits at once.
mkdir -p "$WT/skill"
cat >"$WT/skill/run.sh" <<EOS
#!/usr/bin/env bash
printf 'RAN %s\n' "\$*" >>"$WT/stub.calls"
EOS
chmod +x "$WT/skill/run.sh"

ok(){   printf 'PASS  %s\n' "$*"; }
bad(){  printf 'FAIL  %s\n' "$*"; FAILED=1; }
check(){ # name expected-substring actual
  case "$3" in *"$2"*) ok "$1";; *) bad "$1 — expected '$2' in: $3";; esac
}

mkenv(){ # name [floor] -> echoes the NIGHT_DIR
  local name=$1 floor=${2:-1} nd=$WT/$1
  mkdir -p "$nd/base" "$nd/logs" "$nd/story"
  cat >"$nd/config.env" <<EOS
PROJECT="watchtest-$name"
NIGHT_DIR="$nd"
BASE="$nd/base"
DISK_FLOOR_GB="$floor"
WATCH_INTERVAL="900"
WATCH_MAX_RESTARTS="2"
EOS
  printf 's1|slug-one|-|criteria\ns2|slug-two|-|criteria\n# a comment\n\n' >"$nd/queue.txt"
  printf 's1 0 2026-09-18T01:00:00Z\n' >"$nd/state-2026-09-18.txt"
  ln -sf "state-2026-09-18.txt" "$nd/state.txt"
  printf '%s\n' \
    "pgid=1" \
    "started_epoch=$(date +%s)" \
    "deadline_epoch=$(( $(date +%s) + 36000 ))" \
    "run_date=2026-09-18" \
    "base=$nd/base" \
    "night_dir=$nd" \
    "skill_dir=$WT/skill" \
    "config=$nd/config.env" \
    "mode=${MODE:-queue}" >"$nd/run.meta"
  # run.args is the COMPLETE argv the runner was started with: argv[0] FIRST.
  # The watcher re-execs it verbatim, so the stub must receive exactly the
  # original arguments — never its own path as $1.
  printf '%s\n' "$WT/skill/run.sh" "--config" "$nd/config.env" "--deadline" "04:30" >"$nd/run.args"
  : >"$nd/run.flock"
  printf '%s\n' "$nd"
}

hold(){ # NIGHT_DIR — take the runner's flock in the background, like run.sh does
  local nd=$1
  rm -f "$nd/holder.ready"
  # The holder EXECs into its sleep, so $! stays the pid that owns fd 9 and one
  # kill both releases the lock and leaves nothing behind. `flock -c "...; sleep"`
  # forked the sleep off instead: killing $! released the lock but left a stray
  # sleep running for two minutes, holding this script's stdout open with it.
  bash -c '
     exec 9<>"$1/run.flock" || exit 1
     flock -w 10 9 || exit 1
     touch "$1/holder.ready"
     exec sleep 120' _ "$nd" </dev/null >/dev/null 2>&1 &
  HOLDERS="$HOLDERS $!"
  local i=0
  while [ ! -f "$nd/holder.ready" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done
}

# The watcher's own exit status propagates, so callers do:
#   OUT=$(run_watch "$ND"); RC=$?
run_watch(){ # NIGHT_DIR [extra args...] -> stdout
  local nd=$1; shift
  PATH="$WT/bin:$PATH" "$WATCH" --config "$nd/config.env" --once "$@" 2>&1
}
RC=0

if [ "$HAVE_FLOCK" = 1 ]; then
# ------------------------------------------------------------ 1. healthy ----
ND=$(mkenv healthy); hold "$ND"; touch "$ND/heartbeat"
OUT=$(run_watch "$ND"); RC=$?
check "1 healthy: OK + runner alive" " OK runner=alive" "$OUT"

# ------------------------------------------------------------ 2. stalled ----
ND=$(mkenv stalled); hold "$ND"
touch -d "@$(( $(date +%s) - 300 ))" "$ND/heartbeat"
OUT=$(run_watch "$ND"); RC=$?
check "2 stale heartbeat: STALLED" " STALLED runner=alive" "$OUT"

# ------------------------------------------------- 3+4. restart, then DEAD --
ND=$(mkenv restart); touch "$ND/heartbeat"; : >"$WT/stub.calls"
OUT=$(run_watch "$ND"); RC=$?
check "3 dead runner: RESTART 1/2" "RESTART 1/2" "$OUT"
# --once is a whole PROCESS: its in-memory budget dies with it, so the next
# invocation may only carry on from the FILE — and does, because the file is
# newer than started_epoch. This is the one case watch.restarts is read in.
N=$(head -1 "$ND/watch.restarts" 2>/dev/null)
if [ "$N" = 1 ]; then ok "3 watch.restarts holds the crash hint 1"; else bad "3 expected watch.restarts=1, got '$N'"; fi
i=0; while [ ! -s "$WT/stub.calls" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
CALLS=$(cat "$WT/stub.calls" 2>/dev/null)
check "3 stub ran with the run.args argv" "RAN --config $ND/config.env --deadline 04:30" "$CALLS"
OUT=$(run_watch "$ND"); RC=$?
check "4 second --once process resumes from the hint: RESTART 2/2" "RESTART 2/2" "$OUT"
check "4 …and says where the count came from" "restart budget resumed from" "$OUT"
i=0; while [ "$(/usr/bin/grep -c '^RAN ' "$WT/stub.calls")" -lt 2 ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
OUT=$(run_watch "$ND"); RC=$?
check "4 third tick: DEAD, budget spent" " DEAD runner=dead" "$OUT"
sleep 0.5
N=$(/usr/bin/grep -c '^RAN ' "$WT/stub.calls")
if [ "$N" = 2 ]; then ok "4 exactly 2 restarts, no third"; else bad "4 expected 2 stub calls, got $N"; fi

# ------------------------------------------------------------- 5. quota -----
# quota-until is the EXACT moment launches may resume — run.sh has ALREADY
# added QUOTA_MARGIN_SEC to the announced reset before writing it. So a big
# QUOTA_MARGIN_SEC in config.env must change nothing here: the watcher compares
# quota-until with now and adds no second margin.
ND=$(mkenv quota); touch "$ND/heartbeat"; : >"$WT/stub.calls"
printf 'QUOTA_MARGIN_SEC="600"\n' >>"$ND/config.env"
printf '%s\n' "$(( $(date +%s) + 3600 ))" >"$ND/quota-until"
OUT=$(run_watch "$ND"); RC=$?
check "5 quota wait: QUOTA-WAIT" " QUOTA-WAIT runner=dead" "$OUT"
sleep 0.3
if [ -s "$WT/stub.calls" ]; then bad "5 a restart happened during a quota wait"; else ok "5 no restart during a quota wait"; fi
# 60 s PAST the reset, with a 600 s margin in config.env: the wait is over.
printf '%s\n' "$(( $(date +%s) - 60 ))" >"$ND/quota-until"
OUT=$(run_watch "$ND"); RC=$?
check "5 past quota-until: no second margin" " quota=none" "$OUT"
case "$OUT" in *QUOTA-WAIT*) bad "5 QUOTA_MARGIN_SEC was added a second time";; *) ok "5 QUOTA_MARGIN_SEC is not applied twice";; esac

# ------------------------------------------- 20. TICK FIXED and relaunch -----
# Tier 0 (night-watch.sh) never parses `TICK FIXED`: a relaunch is decided only
# by runner liveness + the restart budget (scenarios 3+4). The fix-budget rules
# (one FIXED per fingerprint, fewer than 2 per run window) live in the tier-1
# brief's prose, not in tier-0 code.
SHA_A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
SHA_B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
# 20c: a tick that ended `TICK FIXED fp=.. commit=..` and a dead runner -> relaunched.
ND=$(mkenv fixed1); touch "$ND/heartbeat"; : >"$WT/stub.calls"
printf 'TICK FIXED fp=abc123 commit=%s\n' "$SHA_A" >"$ND/triage.log"
printf '01:10 FIXED abc123 %s harness\n' "$SHA_A" >>"$ND/state.txt"
OUT=$(run_watch "$ND"); RC=$?
check "20c TICK FIXED + dead runner: RESTART 1/2" "RESTART 1/2" "$OUT"
i=0; while [ ! -s "$WT/stub.calls" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
check "20c stub re-executed with the run.args argv" "RAN --config $ND/config.env --deadline 04:30" "$(cat "$WT/stub.calls" 2>/dev/null)"
# 20d: a SECOND `TICK FIXED` with the SAME fingerprint in the window -> must NOT relaunch.
# EXPECTED FAIL: tier 0 does not read FIXED lines (finding, separate risk slice).
ND=$(mkenv fixed2); touch "$ND/heartbeat"; : >"$WT/stub.calls"
printf 'TICK FIXED fp=abc123 commit=%s\nTICK FIXED fp=abc123 commit=%s\n' "$SHA_A" "$SHA_B" >"$ND/triage.log"
printf '01:10 FIXED abc123 %s harness\n01:20 FIXED abc123 %s harness\n' "$SHA_A" "$SHA_B" >>"$ND/state.txt"
OUT=$(run_watch "$ND"); RC=$?
sleep 1
if [ -s "$WT/stub.calls" ]; then printf 'XFAIL  20d same-fp second TICK FIXED still relaunches (tier 0 ignores FIXED; prose-only rule)\n'
else ok "20d same-fp second TICK FIXED: no relaunch (XPASS: tier 0 now enforces it, drop the XFAIL)"; fi

else echo "SKIP (no flock): scenarios 1-5, 20c, 20d"; fi
# -------------------------------------------------------------- 6. disk -----
ND=$(mkenv disk 999999); touch "$ND/heartbeat"
OUT=$(run_watch "$ND"); RC=$?
check "6 floor breached: DISK-LOW" " DISK-LOW " "$OUT"
if [ -f "$ND/STOP" ]; then
  ok "6 STOP created with a reason: $(head -1 "$ND/STOP" | cut -c1-40)..."
else
  bad "6 STOP was not created"
fi

# ---------------------------------------------------------- 7. finished -----
ND=$(mkenv finished); touch "$ND/heartbeat"
printf '%s\n' "$(date +%s)" >"$ND/finished"
OUT=$(run_watch "$ND"); RC=$?
check "7 finished marker: FINISHED" " FINISHED " "$OUT"
if [ "$RC" = 0 ]; then ok "7 exit 0 on FINISHED"; else bad "7 expected exit 0, got $RC"; fi

if [ "$HAVE_FLOCK" = 1 ]; then
# ------------------------------------------------------------ 8. notify -----
ND=$(mkenv notify); hold "$ND"; touch "$ND/heartbeat"
cat >"$WT/notify.sh" <<EOS
#!/usr/bin/env bash
printf '%s\n' "\$1" >>"$WT/notify.log"
EOS
chmod +x "$WT/notify.sh"
printf 'WATCH_NOTIFY_CMD="%s"\n' "$WT/notify.sh" >>"$ND/config.env"
: >"$WT/notify.log"
run_watch "$ND" >/dev/null
touch "$ND/heartbeat"
run_watch "$ND" >/dev/null
N=$(wc -l <"$WT/notify.log")
if [ "$N" = 1 ]; then ok "8 two identical OK ticks notify once"; else bad "8 expected 1 notify line, got $N: $(cat "$WT/notify.log")"; fi
touch -d "@$(( $(date +%s) - 300 ))" "$ND/heartbeat"
run_watch "$ND" >/dev/null
N=$(wc -l <"$WT/notify.log")
if [ "$N" = 2 ]; then ok "8 a status change notifies again"; else bad "8 expected 2 notify lines, got $N: $(cat "$WT/notify.log")"; fi

else echo "SKIP (no flock): scenario 8"; fi
# ----------------------------------------------------------- 9. mode gate ---
# BELT AND BRACES, and unreachable in a normal night: only a queue run publishes
# run.meta at all, so a real one always says mode=queue. The gate exists for the
# two cases that are not a normal night — a watcher started by hand next to a
# --report or --smoke run, and a run.meta left by an OLDER runner that did
# publish one for those modes. Either way it must leave at once, because
# restarting from run.args would re-run a report nobody asked for.
: >"$WT/stub.calls"
ND=$(MODE=report mkenv modereport); touch "$ND/heartbeat"
OUT=$(run_watch "$ND"); RC=$?
check "9 mode=report: watcher declines" "mode=report (not queue)" "$OUT"
if [ "$RC" = 0 ]; then ok "9 exit 0 on a non-queue mode"; else bad "9 expected exit 0, got $RC"; fi
sleep 0.3
if [ -s "$WT/stub.calls" ]; then bad "9 a report run was restarted"; else ok "9 no restart for a report run"; fi
case "$OUT" in *" runner="*) bad "9 the mode gate ticked instead of exiting";; *) ok "9 the mode gate exits before the first tick";; esac

if [ "$HAVE_FLOCK" = 1 ]; then
# ------------------------------------------ 10. a SECOND night in the same dir ---
# NIGHT_DIR is the project's PERMANENT directory: last night's finished, STOP and
# watch.restarts are still lying in it when tonight's runner starts. Everything
# older than run.meta's started_epoch must be treated as absent, or the watcher
# prints FINISHED two seconds after being spawned and the runner is unwatched all
# night — and yesterday's spent restart budget disarms tonight's first restart.
: >"$WT/stub.calls"
ND=$(mkenv second-night)
touch "$ND/heartbeat"
YDAY=$(( $(date +%s) - 86400 ))
printf '%s\n' "$YDAY"   >"$ND/finished";       touch -d "@$YDAY" "$ND/finished"
printf '2\n'            >"$ND/watch.restarts"; touch -d "@$YDAY" "$ND/watch.restarts"
printf 'yesterday\n'    >"$ND/STOP";           touch -d "@$YDAY" "$ND/STOP"
OUT=$(run_watch "$ND"); RC=$?
check "10 stale finished+STOP+restarts: RESTART 1/2" "RESTART 1/2" "$OUT"
check "10 the stale marker is logged" "ignoring stale finished from" "$OUT"
case "$OUT" in *FINISHED*) bad "10 yesterday's finished ended tonight's watch";; *) ok "10 no FINISHED from yesterday's marker";; esac
case "$OUT" in *STOPPED*) bad "10 yesterday's STOP stopped tonight's watch";; *) ok "10 no STOPPED from yesterday's marker";; esac
i=0; while [ ! -s "$WT/stub.calls" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
N=$(head -1 "$ND/watch.restarts" 2>/dev/null)
if [ "$N" = 1 ]; then ok "10 watch.restarts overwritten with 1"; else bad "10 expected watch.restarts=1, got '$N'"; fi

# ------------------------------- 11. tonight's OWN finished still ends the watch ---
touch "$ND/finished"        # mtime now => newer than started_epoch
OUT=$(run_watch "$ND"); RC=$?
check "11 fresh finished: FINISHED" " FINISHED " "$OUT"
if [ "$RC" = 0 ]; then ok "11 exit 0 on a fresh finished"; else bad "11 expected exit 0, got $RC"; fi

else echo "SKIP (no flock): scenarios 10-11"; fi
# --------------------------------- 12. tonight's OWN STOP still stops the watch ---
ND=$(mkenv fresh-stop); touch "$ND/heartbeat"; : >"$WT/stub.calls"
printf 'kill switch\n' >"$ND/STOP"
OUT=$(run_watch "$ND"); RC=$?
check "12 fresh STOP + dead runner: STOPPED" " STOPPED " "$OUT"
sleep 0.3
if [ -s "$WT/stub.calls" ]; then bad "12 a stopped run was restarted"; else ok "12 no restart after a fresh STOP"; fi

if [ "$HAVE_FLOCK" = 1 ]; then
# ------------------------------------------- 13. an undatable run = fail closed ---
# No run.meta (or no sane started_epoch) means the watcher cannot tell tonight's
# markers from an older night's. It says UNKNOWN and restarts NOTHING.
ND=$(mkenv nometa); touch "$ND/heartbeat"; : >"$WT/stub.calls"
rm -f "$ND/run.meta"
OUT=$(run_watch "$ND"); RC=$?
check "13 no run.meta: UNKNOWN" " UNKNOWN " "$OUT"
sleep 0.3
if [ -s "$WT/stub.calls" ]; then bad "13 restarted a run it cannot date"; else ok "13 no restart without run.meta"; fi
# An ISO timestamp in started_epoch squeezed through tr -dc digits becomes a huge
# number that would make EVERY marker look stale for ever: it is not an epoch.
printf 'mode=queue\nstarted_epoch=2026-09-18T01:00:00Z\n' >"$ND/run.meta"
OUT=$(run_watch "$ND"); RC=$?
check "13 unusable started_epoch: UNKNOWN" " UNKNOWN " "$OUT"
else echo "SKIP (no flock): scenario 13"; fi

# ------------------------------------ 19. real curl against a local ntfy-like server ---
# no stub, no flock: runs on Windows Git Bash too (a /dev/fd -K config does not there)
cat >"$WT/srv.js" <<'EOJ'
const http = require('http'), fs = require('fs');
const s = http.createServer((q, r) => { let b = ''; q.on('data', d => b += d); q.on('end', () => {
  fs.writeFileSync(process.argv[2], JSON.stringify({ m: q.method, p: q.url, t: q.headers.title, b })); r.end('ok'); }); });
s.listen(0, '127.0.0.1', () => fs.writeFileSync(process.argv[3], String(s.address().port)));
EOJ
node "$WT/srv.js" "$WT/srv.req" "$WT/srv.port" & SRV=$!
for _ in $(seq 50); do [ -s "$WT/srv.port" ] && break; sleep 0.1; done
mkdir -p "$WT/tmp19"
TMPDIR="$WT/tmp19" ORCH_NTFY_TOPIC=topic19 ORCH_NTFY_SERVER="http://127.0.0.1:$(cat "$WT/srv.port")" ORCH_NOTIFY_NO_TOAST=1 bash "$HERE/../notify.sh" "body19" "Title19"; RC=$?
kill "$SRV" 2>/dev/null
if [ "$RC" = 0 ]; then ok "19.1 real curl push: exit 0"; else bad "19.1 notify.sh exit $RC"; fi
R19=$(cat "$WT/srv.req" 2>/dev/null)
check "19.2 POST /<topic>" '"m":"POST","p":"/topic19"' "$R19"
check "19.3 Title header" '"t":"Title19"' "$R19"
check "19.4 body" '"b":"body19"' "$R19"
if [ -z "$(ls -A "$WT/tmp19")" ]; then ok "19.5 no temp config left behind"; else bad "19.5 temp config left: $(ls "$WT/tmp19")"; fi

if [ "$HAVE_FLOCK" = 1 ]; then
# ------------------------------------------ 14. DEFERRED-* is never counted done ---
# run.sh adds tokens over time (DEFERRED-needs, -quota, -quota-weekly, -alive):
# the counting is PREFIX based, so a new one needs no change here.
ND=$(mkenv deferred-alive); hold "$ND"; touch "$ND/heartbeat"
printf '%s\n' \
  "s1 DEFERRED-alive 2026-09-18T01:00:00Z previous session still alive" \
  "s2 0 2026-09-18T02:00:00Z" >"$ND/state-2026-09-18.txt"
OUT=$(run_watch "$ND")
check "14 DEFERRED-alive counts as not done" " queue=1/2 deferred=1" "$OUT"

# --------------------------- 15. single-instance guard + a TERM that lands fast ---
# The guard must look at WHAT the pid is, not at a substring: a process merely
# NAMED night-watch.sh, watching some other run, once blocked every new watcher.
ND=$(mkenv guard); hold "$ND"; touch "$ND/heartbeat"
( exec -a night-watch.sh sleep 300 ) &
DECOY=$!
printf '%s\n' "$DECOY" >"$ND/watch.pid"
OUT=$(run_watch "$ND"); RC=$?
check "15 a same-named process on another run does not block" " OK runner=alive" "$OUT"
case "$OUT" in *"already watching"*) bad "15 the decoy blocked a real watcher";; *) ok "15 the decoy is treated as a stale pid";; esac
kill "$DECOY" 2>/dev/null; wait "$DECOY" 2>/dev/null

# A REAL second watcher on the SAME config must decline, quietly, with exit 0.
rm -f "$ND/watch.pid"
PATH="$WT/bin:$PATH" "$WATCH" --config "$ND/config.env" --interval 120 >"$WT/guard.log" 2>&1 &
W1=$!
# Wait for W1's OWN pid in the file — any leftover would make this a race.
i=0; while [ "$(head -1 "$ND/watch.pid" 2>/dev/null)" != "$W1" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done
OUT=$(run_watch "$ND"); RC=$?
check "15 a real second watcher on the same config declines" "already watching" "$OUT"
if [ "$RC" = 0 ]; then ok "15 exit 0 when another watcher owns the dir"; else bad "15 expected exit 0, got $RC"; fi

# The TERM trap must not wait out the current 60 s sleep slice.
T0=$(date +%s)
kill -TERM "$W1" 2>/dev/null
i=0; while kill -0 "$W1" 2>/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done
wait "$W1" 2>/dev/null
ELAPSED=$(( $(date +%s) - T0 ))
if kill -0 "$W1" 2>/dev/null; then bad "15 the watcher ignored TERM"
elif [ "$ELAPSED" -le 3 ]; then ok "15 TERM stops the watcher in ${ELAPSED}s (sleep is interruptible)"
else bad "15 TERM took ${ELAPSED}s — the sleep slice is not interruptible"; fi
if [ -f "$ND/watch.pid" ]; then bad "15 watch.pid survived the TERM"; else ok "15 watch.pid removed on TERM"; fi

# ------------------ 16. the budget survives the runner the watcher restarts ---
# A LIVE watcher against a runner that behaves like the real one: the restarted
# run.sh DELETES watch.restarts at queue start and republishes run.meta with a
# fresh started_epoch, seconds after the spawn. Re-reading the file per tick
# therefore counted 0 again after every restart — WATCH_MAX_RESTARTS was never
# reached and the restarts were unbounded. The count is the WATCHER'S OWN, so
# exactly two restarts happen and the third tick says DEAD.
ND=$(mkenv budget); touch "$ND/heartbeat"
: >"$WT/stub2.calls"
cat >"$WT/skill/run-clear.sh" <<EOS
#!/usr/bin/env bash
printf 'RAN %s\n' "\$*" >>"$WT/stub2.calls"
rm -f "$ND/watch.restarts"
now=\$(date +%s)
{ printf 'pgid=1\n'
  printf 'started_epoch=%s\n' "\$now"
  printf 'deadline_epoch=%s\n' "\$(( now + 36000 ))"
  printf 'run_date=2026-09-18\nbase=$ND/base\nnight_dir=$ND\nskill_dir=$WT/skill\nconfig=$ND/config.env\nmode=queue\n'
} >"$ND/run.meta"
EOS
chmod +x "$WT/skill/run-clear.sh"
printf '%s\n' "$WT/skill/run-clear.sh" "--config" "$ND/config.env" >"$ND/run.args"
PATH="$WT/bin:$PATH" "$WATCH" --config "$ND/config.env" --interval 2 >"$WT/budget.log" 2>&1 &
W2=$!
i=0; while ! /usr/bin/grep -q " DEAD runner=dead" "$WT/budget.log" 2>/dev/null && [ $i -lt 200 ]; do sleep 0.1; i=$((i+1)); done
kill -TERM "$W2" 2>/dev/null; wait "$W2" 2>/dev/null
BUD=$(cat "$WT/budget.log")
check "16 live watcher: RESTART 1/2" "RESTART 1/2" "$BUD"
check "16 live watcher: RESTART 2/2" "RESTART 2/2" "$BUD"
check "16 then the budget is spent: DEAD" " DEAD runner=dead" "$BUD"
N=$(/usr/bin/grep -c "^RAN " "$WT/stub2.calls")
if [ "$N" = 2 ]; then ok "16 exactly 2 restarts although the runner cleared watch.restarts"
else bad "16 expected 2 restarts, got $N (the budget reset after a restart)"; fi

# -------------- 17. a STOP dropped just before a RESTART still stops the run ---
# The restarted runner writes a NEW started_epoch, so a STOP the owner placed in
# the seconds before that restart is OLDER than it — and run.sh honours it (it
# only tests for the file) while the watcher, dating everything against
# started_epoch alone, called it yesterday's and kept restarting the night. STOP
# is therefore dated against the EARLIER of started_epoch and the watcher's own
# start. (The runner's own half of this is tests/lock-race.sh (vi): a pre-placed
# STOP survives the start of the run and stops the night before the first story.)
ND=$(mkenv stop-after-restart); touch "$ND/heartbeat"
printf 'WATCH_MAX_RESTARTS="0"\n' >>"$ND/config.env"   # no restarts: this is about STOP
T0=$(date +%s)
PATH="$WT/bin:$PATH" "$WATCH" --config "$ND/config.env" --interval 2 >"$WT/stopafter.log" 2>&1 &
W3=$!
i=0; while ! /usr/bin/grep -q " DEAD runner=dead" "$WT/stopafter.log" 2>/dev/null && [ $i -lt 200 ]; do sleep 0.1; i=$((i+1)); done
sleep 6                                    # so that now-5 is after this watcher started
NOWS=$(date +%s)
sed -i "s/^started_epoch=.*/started_epoch=$NOWS/" "$ND/run.meta"   # the restarted runner
printf 'owner stop\n' >"$ND/STOP"; touch -d "@$(( NOWS - 5 ))" "$ND/STOP"
SM=$(stat -c %Y "$ND/STOP")
if [ "$SM" -lt "$NOWS" ] && [ "$SM" -ge "$T0" ]; then
  ok "17 precondition: STOP is older than started_epoch and newer than the watcher's start"
else
  bad "17 precondition failed: STOP=$SM started_epoch=$NOWS watcher_start=$T0"
fi
i=0; while kill -0 "$W3" 2>/dev/null && [ $i -lt 200 ]; do sleep 0.1; i=$((i+1)); done
if kill -0 "$W3" 2>/dev/null; then
  bad "17 the watcher ignored a STOP older than started_epoch"
  kill -TERM "$W3" 2>/dev/null; wait "$W3" 2>/dev/null
else
  wait "$W3"; RC=$?
  SA=$(cat "$WT/stopafter.log")
  check "17 STOP across a restart: STOPPED" " STOPPED " "$SA"
  if [ "$RC" = 0 ]; then ok "17 exit 0 on STOPPED"; else bad "17 expected exit 0, got $RC"; fi
  case "$SA" in *"ignoring stale STOP"*) bad "17 the STOP was treated as an earlier night's";; *) ok "17 the STOP was not called stale";; esac
fi

# --------------------------- 18. default notifier (WATCH_NOTIFY_CMD unset) via notify.sh ---
cat >"$WT/bin/curl" <<EOS
#!/usr/bin/env bash
{ printf 'ARGS %s\n' "\$*"
  while [ \$# -gt 0 ]; do [ "\$1" = -K ] && { printf 'CFG '; cat "\$2"; }; shift; done
  cat; printf '\n'; } >>"$WT/curl.log"
exit \$(cat "$WT/curl.rc" 2>/dev/null || echo 0)
EOS
chmod +x "$WT/bin/curl"
printf 'secret-topic-xyz\n' >"$WT/topic"
ncalls(){ /usr/bin/grep -c '^ARGS ' "$WT/curl.log" 2>/dev/null || true; }
ND=$(mkenv dn1); hold "$ND"; touch "$ND/heartbeat"
printf 'ORCH_NTFY_TOPIC_FILE="%s"\n' "$WT/topic" >>"$ND/config.env"
: >"$WT/curl.log"; echo 0 >"$WT/curl.rc"
run_watch "$ND" >/dev/null; touch "$ND/heartbeat"; run_watch "$ND" >/dev/null
N=$(ncalls); CL=$(cat "$WT/curl.log")
if [ "$N" = 1 ]; then ok "18.1 status change + identical tick: exactly one curl call"; else bad "18.1 expected 1 curl call, got $N"; fi
check "18.1 URL ends in the topic" "https://ntfy.sh/secret-topic-xyz" "$CL"
case "$(/usr/bin/grep '^ARGS ' "$WT/curl.log")" in *secret-topic-xyz*) bad "18.1 topic is in curl's argv";; *) ok "18.1 topic not in curl's argv (config file)";; esac
check "18.1 Title header" "Title: night-run watchtest-dn1" "$CL"
check "18.1 body has the status" "OK" "$(tail -1 "$WT/curl.log")"
# 2. no topic
ND=$(mkenv dn2); hold "$ND"; touch "$ND/heartbeat"; : >"$WT/curl.log"
OUT=$(run_watch "$ND")
if [ "$(ncalls)" = 0 ]; then ok "18.2 no topic: zero curl calls"; else bad "18.2 curl called without a topic"; fi
case "$OUT" in *WARNING*) bad "18.2 WARNING without a topic";; *) ok "18.2 no WARNING without a topic";; esac
# 3. curl fails
ND=$(mkenv dn3); hold "$ND"; touch "$ND/heartbeat"
printf 'ORCH_NTFY_TOPIC_FILE="%s"\n' "$WT/topic" >>"$ND/config.env"; echo 22 >"$WT/curl.rc"
OUT=$(run_watch "$ND"); RC=$?
if [ "$RC" = 0 ]; then ok "18.3 curl failure: normal exit"; else bad "18.3 exit $RC"; fi
check "18.3 status line still printed" " OK runner=alive" "$OUT"
N=$(printf '%s\n' "$OUT" | /usr/bin/grep -c 'WARNING: default notifier failed')
if [ "$N" = 1 ]; then ok "18.3 exactly one WARNING"; else bad "18.3 expected 1 WARNING, got $N"; fi
case "$OUT" in *secret-topic-xyz*) bad "18.3 the topic leaked into the watcher output";; *) ok "18.3 topic not in the output";; esac
# 4. explicit WATCH_NOTIFY_CMD wins
ND=$(mkenv dn4); hold "$ND"; touch "$ND/heartbeat"; echo 0 >"$WT/curl.rc"; : >"$WT/curl.log"; : >"$WT/notify.log"
printf 'ORCH_NTFY_TOPIC_FILE="%s"\nWATCH_NOTIFY_CMD="%s"\n' "$WT/topic" "$WT/notify.sh" >>"$ND/config.env"
run_watch "$ND" >/dev/null
if [ "$(ncalls)" = 0 ] && [ -s "$WT/notify.log" ]; then ok "18.4 explicit WATCH_NOTIFY_CMD wins, curl untouched"; else bad "18.4 curl=$(ncalls) cmd=$(wc -l <"$WT/notify.log")"; fi
# 5. per-item notify (live watcher)
ND=$(mkenv dn5); hold "$ND"; touch "$ND/heartbeat"
printf 'ORCH_NTFY_TOPIC_FILE="%s"\n' "$WT/topic" >>"$ND/config.env"; : >"$WT/curl.log"
PATH="$WT/bin:$PATH" "$WATCH" --config "$ND/config.env" --interval 1 >"$WT/dn5.log" 2>&1 &
W5=$!
sleep 3; touch "$ND/heartbeat"
printf 's2 MERGED 2026-09-18T02:00:00Z hidden-reason-text\ns3 DEFERRED-quota 2026-09-18T02:01:00Z resets=x\n' >>"$ND/state.txt"
sleep 4; touch "$ND/heartbeat"
kill -TERM "$W5" 2>/dev/null; wait "$W5" 2>/dev/null
CL=$(cat "$WT/curl.log")
N=$(printf '%s\n' "$CL" | /usr/bin/grep -c 's2 MERGED')
if [ "$N" = 1 ]; then ok "18.5 new terminal row: one notify '<id> <token>'"; else bad "18.5 expected 1 's2 MERGED', got $N"; fi
case "$CL" in *hidden-reason-text*) bad "18.5 the reason leaked";; *) ok "18.5 reason text not sent";; esac
case "$CL" in *"s1 0"*) bad "18.5 pre-start row announced";; *) ok "18.5 rows before start not announced";; esac
case "$CL" in *s3*) bad "18.5 non-terminal DEFERRED row announced";; *) ok "18.5 DEFERRED-* row not announced";; esac

# 6. delete one row + append one between two ticks (supervisor re-queue): the new row is announced
ND=$(mkenv dn6); hold "$ND"; touch "$ND/heartbeat"
printf 'ORCH_NTFY_TOPIC_FILE="%s"\n' "$WT/topic" >>"$ND/config.env"; : >"$WT/curl.log"
PATH="$WT/bin:$PATH" "$WATCH" --config "$ND/config.env" --interval 1 >"$WT/dn6.log" 2>&1 &
W6=$!
sleep 3; touch "$ND/heartbeat"
printf 's9 MERGED 2026-09-18T03:00:00Z\n' >"$ND/state-2026-09-18.txt"
sleep 4; touch "$ND/heartbeat"
kill -TERM "$W6" 2>/dev/null; wait "$W6" 2>/dev/null
N=$(/usr/bin/grep -c 's9 MERGED' "$WT/curl.log")
if [ "$N" = 1 ]; then ok "18.6 delete + append in one interval: new row announced once"; else bad "18.6 expected 1 's9 MERGED', got $N"; fi
# 7. UNKNOWN and DISK-LOW messages carry no absolute path
ND=$(mkenv dn7); touch "$ND/heartbeat"; rm -f "$ND/run.meta"; : >"$WT/curl.log"
printf 'ORCH_NTFY_TOPIC_FILE="%s"\n' "$WT/topic" >>"$ND/config.env"
run_watch "$ND" >/dev/null
CL=$(cat "$WT/curl.log")
check "18.7 UNKNOWN notified" "UNKNOWN" "$CL"
case "$CL" in *"$ND"*) bad "18.7 UNKNOWN body has the NIGHT_DIR path";; *) ok "18.7 UNKNOWN body has no path";; esac
ND=$(mkenv dn8); touch "$ND/heartbeat"; : >"$WT/curl.log"
printf 'ORCH_NTFY_TOPIC_FILE="%s"\n' "$WT/topic" >>"$ND/config.env"
printf '#!/bin/sh\nexit 1\n' >"$WT/bin/df"; chmod +x "$WT/bin/df"
run_watch "$ND" >/dev/null
rm -f "$WT/bin/df"
CL=$(cat "$WT/curl.log")
check "18.8 DISK-LOW notified" "DISK-LOW" "$CL"
case "$CL" in *"$ND"*) bad "18.8 DISK-LOW body has the NIGHT_DIR/BASE path";; *) ok "18.8 DISK-LOW body has no path";; esac
# 10. same id + token re-queued (row deleted, appended again with a new timestamp) in one interval: announced
ND=$(mkenv dn10); hold "$ND"; touch "$ND/heartbeat"
printf 'ORCH_NTFY_TOPIC_FILE="%s"\n' "$WT/topic" >>"$ND/config.env"; : >"$WT/curl.log"
printf 's2 1 2026-09-18T01:00:00Z\n' >>"$ND/state.txt"
PATH="$WT/bin:$PATH" "$WATCH" --config "$ND/config.env" --interval 1 >"$WT/dn10.log" 2>&1 &
W10=$!
sleep 3; touch "$ND/heartbeat"
/usr/bin/grep -v '^s2 ' "$ND/state.txt" >"$ND/state.new"; printf 's2 1 2026-09-18T04:00:00Z\n' >>"$ND/state.new"; mv "$ND/state.new" "$ND/state.txt"
sleep 4; touch "$ND/heartbeat"
kill -TERM "$W10" 2>/dev/null; wait "$W10" 2>/dev/null
N=$(/usr/bin/grep -c 's2 1' "$WT/curl.log")
if [ "$N" = 1 ]; then ok "18.10 same id+token re-queued in one interval: announced once"; else bad "18.10 expected 1 's2 1', got $N"; fi
# 11. WATCH_NOTIFY_CMD="" == unset (default notifier); WATCH_NOTIFY_CMD=true is the off switch
ND=$(mkenv dn11); hold "$ND"; touch "$ND/heartbeat"; : >"$WT/curl.log"
printf 'ORCH_NTFY_TOPIC_FILE="%s"\nWATCH_NOTIFY_CMD=""\n' "$WT/topic" >>"$ND/config.env"
run_watch "$ND" >/dev/null
if [ "$(ncalls)" = 1 ]; then ok "18.11 empty WATCH_NOTIFY_CMD uses the default notifier"; else bad "18.11 expected 1 curl call, got $(ncalls)"; fi
ND=$(mkenv dn12); hold "$ND"; touch "$ND/heartbeat"; : >"$WT/curl.log"
printf 'ORCH_NTFY_TOPIC_FILE="%s"\nWATCH_NOTIFY_CMD="true"\n' "$WT/topic" >>"$ND/config.env"
run_watch "$ND" >/dev/null
if [ "$(ncalls)" = 0 ]; then ok "18.12 WATCH_NOTIFY_CMD=true switches notifications off"; else bad "18.12 curl called ($(ncalls))"; fi

else echo "SKIP (no flock): scenarios 14-18 except 18.9, 18.13-18.16"; fi
# 9. toast: powershell.exe alone is enough (no pwsh); needs no flock
mkdir -p "$WT/psbin"; printf '#!/bin/sh\necho called >>"%s/ps.log"\n' "$WT" >"$WT/psbin/powershell.exe"; chmod +x "$WT/psbin/powershell.exe"
# Keep host PowerShell off PATH; exec uname in place so Git Bash can find its DLLs.
printf '#!/bin/sh\nexec "%s" "$@"\n' "$(command -v uname)" >"$WT/psbin/uname"; chmod +x "$WT/psbin/uname"
: >"$WT/ps.log"
ORCH_NTFY_TOPIC_FILE=/nonexistent OS=Windows_NT ORCH_NOTIFY_NO_TOAST=0 PATH="$WT/psbin" "$BASH" "$HERE/../notify.sh" hi >/dev/null 2>&1; sleep 1
if [ -s "$WT/ps.log" ]; then ok "18.9 toast via powershell.exe"; else bad "18.9 powershell.exe not called"; fi
# 13-16. Linux toast via notify-send (fake uname => Linux; OS empty)
mkdir -p "$WT/lbin" "$WT/nobin"; printf '#!/bin/sh\necho Linux\n' >"$WT/lbin/uname"
printf '#!/bin/sh\nprintf "%%s|" "$@" >>"%s/ns.log"\n' "$WT" >"$WT/lbin/notify-send"; chmod +x "$WT/lbin/uname" "$WT/lbin/notify-send"
lnotify() { ORCH_NTFY_TOPIC_FILE=/nonexistent OS= ORCH_NOTIFY_NO_TOAST="$1" PATH="$2" "$BASH" "$HERE/../notify.sh" hi T 2>&1; }
: >"$WT/ns.log"; lnotify 0 "$WT/lbin" >/dev/null; sleep 1
if [ "$(cat "$WT/ns.log")" = "--|T|hi|" ]; then ok "18.13 notify-send toast on Linux"; else bad "18.13 notify-send args: $(cat "$WT/ns.log")"; fi
O=$(lnotify 0 "$WT/nobin"); R=$?
if [ -z "$O" ] && [ "$R" = 0 ]; then ok "18.14 no notify-send: silent exit 0"; else bad "18.14 out='$O' rc=$R"; fi
: >"$WT/ns.log"; lnotify 1 "$WT/lbin" >/dev/null; sleep 1
if [ ! -s "$WT/ns.log" ]; then ok "18.15 ORCH_NOTIFY_NO_TOAST=1: notify-send not called"; else bad "18.15 notify-send called"; fi
: >"$WT/ns.log"; ORCH_NTFY_TOPIC_FILE=/nonexistent OS=Windows_NT ORCH_NOTIFY_NO_TOAST=0 PATH="$WT/psbin:$WT/lbin:/usr/bin:/bin" bash "$HERE/../notify.sh" hi >/dev/null 2>&1; sleep 1
if [ ! -s "$WT/ns.log" ]; then ok "18.16 Windows: notify-send not called"; else bad "18.16 notify-send called on Windows"; fi
# ------------------------------------------------------------- teardown -----
for p in $HOLDERS; do kill "$p" 2>/dev/null; done
sleep 0.5
for p in $HOLDERS; do kill -9 "$p" 2>/dev/null; done
sleep 0.3
for p in $HOLDERS; do
  if kill -0 "$p" 2>/dev/null; then bad "teardown: flock holder $p survived"; fi
done
LEFT=$(/usr/bin/pgrep -f "$WT" 2>/dev/null | /usr/bin/grep -v "^$$\$")
if [ -n "$LEFT" ]; then
  bad "teardown: processes left behind under $WT: $(printf '%s' "$LEFT" | tr '\n' ' ')"
else
  ok "teardown: no processes left under the scratch tree"
fi
rm -rf "$WT"

if [ $FAILED -eq 0 ]; then echo "ALL PASS"; else echo "SOME FAILED"; fi
exit $FAILED
