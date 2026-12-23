#!/usr/bin/env bash
# Real local refs, no remote, no model sessions. Source only the functions under test.
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
export LC_ALL=C TZ=UTC
mkdir -p "$NR_SCRATCH" || exit 1
scratch=$(mktemp -d "$NR_SCRATCH/local-only.XXXXXX") || exit 1
trap 'rm -rf "$scratch"' EXIT
BASE=$scratch/base NIGHT_DIR=$scratch/night
nr_make_base "$BASE" || exit 1
nr_make_night "$NIGHT_DIR"
QUEUE=$NIGHT_DIR/queue.txt BRIEF=$NIGHT_DIR/BRIEF.md CONFIG=$NIGHT_DIR/config.env
nr_config "$CONFIG" "$NIGHT_DIR" "$BASE" /bin/false LOCAL_ONLY=1 REPO=- REQUIRED_CHECK=-
. "$CONFIG"
BRANCH_NAMESPACE=feat BRANCH_LOCK_CMD='' DRY=1
nr_queue "$NIGHT_DIR" S1 S10 S2
printf 'S3|last|S1|depends on S1\n' >>"$QUEUE"

git -C "$BASE" symbolic-ref HEAD refs/heads/main || exit 1
commit(){ git -C "$1" -c user.name=Fixture -c user.email=test@example.invalid commit -qm "$2" --allow-empty; }
commit "$BASE" initial || exit 1
git -C "$BASE" checkout -qb night/base || exit 1
commit "$BASE" different-checkout || exit 1
[ -z "$(git -C "$BASE" remote)" ] || exit 1

# Record even a failed remote attempt that the runner might ignore.
export GIT_TRACE="$scratch/git.trace"
printf '#!/usr/bin/env bash\ntouch "%s/gh.called"\nexit 1\n' "$scratch" >"$NIGHT_DIR/fake/gh"
chmod +x "$NIGHT_DIR/fake/gh"
export PATH="$NIGHT_DIR/fake:$PATH"
. "$NR_SKILL_DIR/model-aliases.sh"
eval "$(sed -n '/^story_branch(){/p; /^trim(){/p; /^one_line(){/p; /^beat(){/p; /^sed_repl(){/p;
  /^lock_prepare_tree(){/,/^}/p; /^needs_satisfied(){/,/^}/p; /^render_brief(){/,/^}/p; /^prompt_for(){/,/^}/p' "$NR_RUN")"

out=$(bash "$NR_RUN" --config "$CONFIG" --dry-run 2>&1); rc=$?
[ "$rc" = 0 ] && [[ $out == *'LOCAL-ONLY night'* && $out == *'gated on story S1'* ]]
check $? 'local dry run accepts REPO=- and REQUIRED_CHECK=- and previews queue dependencies'
[[ $out == *'RUN end — no state file ('* && $out != *'No such file'* ]]
check $? 'missing dry-run state is logged without a redirection failure'
printf 'LOCAL_ONLY=2\n' >>"$CONFIG"
out=$(bash "$NR_RUN" --config "$CONFIG" --dry-run 2>&1); rc=$?
[ "$rc" = 2 ] && [[ $out == *'LOCAL_ONLY must be'* ]]
check $? 'LOCAL_ONLY=2 exits 2'

lock_prepare_tree S1 slug && [ "$(git -C "$NIGHT_DIR/wt/S1" rev-parse HEAD)" = "$(git -C "$BASE" rev-parse main)" ]
check $? 'new worktree starts at local main, not the current checkout'
br=$(story_branch S10 slug)
git -C "$BASE" branch "$br" HEAD && lock_prepare_tree S10 slug &&
  [ "$(git -C "$NIGHT_DIR/wt/S10" rev-parse HEAD)" = "$(git -C "$BASE" rev-parse HEAD)" ]
check $? 'reuse existing local story branch'
needs_satisfied -; check $? 'dash needs no dependency'
needs_satisfied S1; check $? 'exact queue id whose branch is an ancestor is satisfied'
needs_satisfied S10; [ $? = 1 ]; check $? 'non-ancestor defers'
git -C "$BASE" tag "$(story_branch S2 slug)" main || exit 1
needs_satisfied S2; [ $? = 1 ]; check $? 'missing branch defers even with a matching tag'
needs_satisfied '../S1'; [ $? = 2 ]; check $? 'invalid queue id blocks'
needs_satisfied S9; [ $? = 2 ]; check $? 'id absent from queue blocks'
[ ! -e "$scratch/gh.called" ] && ! grep -Eq 'git (fetch|push|ls-remote) |origin/' "$GIT_TRACE"
check $? 'no gh or remote Git commands or tracking refs'

prompt(){ prompt_for S1 slug criteria /night/BRIEF-S1.md 1800000000 1799999900 600; }
out=$(prompt)
[[ $out == *"/usr/bin/git -C $NIGHT_DIR/wt/S1 merge main"* && $out == *"merge --abort"*'reason=merge-forbidden'*'re-run the tests'* && $out != *rebase* &&
   $out == *"/usr/bin/git -C $BASE fetch . feat/nrt-S1-slug:main"* && $out == *'merge-base --is-ancestor feat/nrt-S1-slug main'* && $out != *'gh pr'* && $out != *'origin/'* ]]
check $? 'local prompt specifies the fast-forward and verification without remote commands'
# SHA-256 of the original GitHub prompt, including its final newline, at fixed times in UTC.
digest=$(PROJECT=fixture REPO=org/project REQUIRED_CHECK=CI BRANCH_PREFIX=test NIGHT_DIR=/night BASE=/base CI_WAIT_MINUTES=45 GIT_USER_NAME=Test GIT_USER_EMAIL=test@example.invalid LOCAL_ONLY=0 prompt | sha256sum)
[ "${digest%% *}" = 2bf574803bed3c274e3846c85a416907853ed894bfcabff15a949ab82585d84a ]
check $? 'GitHub prompt remains byte-identical'

render_brief S1 1800000000 1799999900 && [ -s "$BRIEF_PATH" ] && ! grep -q '{{' "$BRIEF_PATH"
check $? 'all five runner placeholders render successfully'
printf '{{QUEUE_TABLE}}\n' >>"$BRIEF"
! render_brief S1 1800000000 1799999900 && [[ $RENDER_ERR == *'{{QUEUE_TABLE}}'* && -z $BRIEF_PATH ]]
check $? 'half-rendered brief is refused with the leftover placeholder named'
nr_summary local-only
