#!/usr/bin/env bash
# Real refs and shipped renderer, no network, no model calls.
set -euo pipefail
skill=$(cd "$(dirname "$0")/.." && pwd)
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
export HOME=$t BAJZI_HOME=$t TZ=UTC BAJZI_SESSION_LEVEL=claude
unset ORCH_CTX_LIMITS_FILE CLAUDE_CODE_SESSION_ATTENDED
unset CC_WORKER_MODE ANTHROPIC_BASE_URL
mkdir -p "$HOME/.claude/bajzi"
printf '{"reviewer_models":["claude-haiku-4-5"]}\n' >"$HOME/.claude/bajzi/config.json"
count=0
ok(){ printf 'ok %s\n' "$1"; ((++count)); }
fixture(){
  BASE=$t/base$1 NIGHT_DIR=$t/night$1
  inputs=$NIGHT_DIR/render-inputs
  mkdir -p "$inputs" "$BASE/docs"
  git init -q -b main "$BASE"
  cp "$skill/templates/NIGHT-RULES.md.tmpl" "$BASE/docs/NIGHT-RULES.md"
  git -C "$BASE" add docs
  git -C "$BASE" -c user.name=Fixture -c user.email=test@example.invalid commit -qm initial
  if [[ $1 == 0 ]]; then
    git clone -q --bare "$BASE" "$t/origin"
    git -C "$BASE" remote add origin "$t/origin"
  fi
  cat >"$NIGHT_DIR/config.env" <<EOF
BASE="$BASE"
NIGHT_DIR="$NIGHT_DIR"
PROJECT=sample
LOCAL_ONLY=$1
REPO=org/sample
BASE_BRANCH=main
BRANCH_PREFIX=sample
REQUIRED_CHECK=CI
GIT_USER_NAME=Fixture
GIT_USER_EMAIL=test@example.invalid
MODEL=old
PER_STORY_TIMEOUT=3600
DISK_FLOOR_GB=2
WATCH_TRIAGE=1
EOF
  printf 'S1|first|-|emit a|b\nS2|next|-|test two\n' >"$NIGHT_DIR/queue.txt"
  judgment=$inputs/settings-judgment.json
  sha=$(sha256sum "$BASE/docs/NIGHT-RULES.md"); sha=${sha%% *}
  printf '{"nightrules_sha256":"%s","deny":["Edit(protected/**)","Read(private/**)"],"allow":["Bash(mytool --no-docker *)"]}\n' "$sha" >"$judgment"
  BRIEF=$NIGHT_DIR/BRIEF.md settings=$NIGHT_DIR/settings.local.json
  args=(--config "$NIGHT_DIR/config.env" --date 2026-01-02 --deadline "$(date -d '+72 hours' '+%F %H:%M')")
}
render(){ bash "$skill/render.sh" "${args[@]}"; }
refuse(){   # exit code, ONE `render.sh: ` stderr line, every published file byte-identical
  local rc=0
  sha256sum "$NIGHT_DIR"/{BRIEF.md,config.env,launch.sh,WATCHER-BRIEF.md,SUPERVISE-PROMPT.md,settings.local.json,supervise.settings.json,render-base.sha,allow-rendered.txt} >"$t/before"
  render >"$t/out" 2>"$t/err" || rc=$?
  [[ $rc == "$1" && $(wc -l <"$t/err") == 1 ]]
  grep -q '^render.sh: ' "$t/err"
  if [[ $rc == 3 ]]; then grep -q '/bajzi:night-run interactively' "$t/err"; fi
  sha256sum -c "$t/before" >/dev/null
}
floor(){ python3 - "$settings" "$skill/render/baseline-deny.json" <<'PY'
import json, sys
s, floor = [json.load(open(f)) for f in sys.argv[1:]]
assert floor and set(floor) <= set(s['permissions']['deny'])
PY
}
fixture 0
render
[[ $(git -C "$BASE" branch --show-current) == night/base-* && $(<"$NIGHT_DIR/render-base.sha") == "$(git -C "$BASE" rev-parse origin/main)" ]]
python3 - "$NIGHT_DIR" <<'PY'
import json, re, sys
from pathlib import Path
n = Path(sys.argv[1])
b = (n/'BRIEF.md').read_text()
assert set(re.findall(r'{{(.*?)}}', b)) == set('STORY_DEADLINE_EPOCH STORY_FINALIZE_EPOCH CI_WAIT_MINUTES GIT_USER_NAME GIT_USER_EMAIL'.split())
assert '| S1 | M | - | emit a\\|b |' in b and '| S2 |' in b and '(no add-on rules)' in b
p = json.loads((n/'settings.local.json').read_text())['permissions']
j = json.loads((n/'render-inputs/settings-judgment.json').read_text())
assert all(set(j[k]) <= set(p[k]) for k in ('allow','deny'))
assert not any(' fetch . ' in r for r in p['allow'])
for f in ['launch.sh','WATCHER-BRIEF.md','SUPERVISE-PROMPT.md','supervise.settings.json']:
    text = (n/f).read_text()
    assert text and '{{' not in text, f
watch = (n/'WATCHER-BRIEF.md').read_text()
assert '@NIGHT_EVENT@' in watch and '@NIGHT_FACTS@' in watch
line = next(l for l in watch.splitlines() if 'setsid nohup bash' in l).split('`')[1]
assert line in (n/'SUPERVISE-PROMPT.md').read_text() and '--date "2026-01-02"' in line
PY
ok 'a: remote render, shared relaunch, escaped criteria and judgment rules'
# Exercise the actual tick substitution, including compatibility with older briefs.
tick=$(sed -n "s/.*-v fa=\"\\\$facts\" '\(.*\)'); then/\1/p" "$skill/night-watch.sh")
[[ -n $tick ]]
[[ $(printf '%s\n' '@NIGHT_EVENT@ @NIGHT_FACTS@' '{{EVENT}} {{FACTS}}' | awk -v ev=row -v fa=state "$tick") == $'row state\nrow state' ]]
ok 'watcher substitutes tick data in both brief formats'
printf 'dirty\n' >>"$BASE/docs/NIGHT-RULES.md"
refuse 1
grep -q 'tracked tree is dirty' "$t/err"
ok 'dirty tracked tree refuses before publication'
fixture 1
render
grep -q 'LOCAL-ONLY night' "$BRIEF"
grep -Fq "git -C $BASE fetch . feat/sample-*:main" "$settings"
grep -Fq "git -C $NIGHT_DIR/wt/S1 merge main)" "$settings"
grep -Fq "git -C $NIGHT_DIR/wt/S1 merge --abort)" "$settings"
ok 'b: no remote, local variant and scoped catch-up'
. "$skill/model-aliases.sh"
eval "$(sed -n '/^sed_repl(){/p; /^render_brief(){/,/^}/p' "$skill/run.sh")"
CI_WAIT_MINUTES=45 GIT_USER_NAME=Fixture GIT_USER_EMAIL=test@example.invalid
set +o pipefail  # run.sh uses grep -o to collect leftovers; no match is success
render_brief S1 1800000000 1799999900
set -o pipefail
[[ -s $BRIEF_PATH ]] && ! grep -q '{{' "$BRIEF_PATH" || exit 1
ok 'g: run.sh accepts the rendered brief'
floor
ok 'i: judgment cannot drop the baseline'
mv "$judgment" "$t/valid"
render
floor
ok 'h: unchanged section 3 needs no judgment file'
printf '# collected by PHASE A step 9\nBash(mytool --collected *)\n' >"$NIGHT_DIR/addon-allow.txt"
cp "$NIGHT_DIR/addon-allow.txt" "$t/collected"
cp "$t/valid" "$judgment"   # its allow list omits the collected rule
render
cmp "$t/collected" "$NIGHT_DIR/addon-allow.txt"
grep -Fq '"Bash(mytool --collected *)"' "$settings"
grep -Fq '"Bash(mytool --no-docker *)"' "$settings"
python3 -B "$skill/render/check.py" "$settings" "$BASE" "$NIGHT_DIR" "$BASE/docs/NIGHT-RULES.md" main feat sample "$NIGHT_DIR/addon-allow.txt" 1
ok 'j: a collected add-on allow the judgment omits still reaches the settings; addon-allow.txt is never rewritten'
python3 -B - "$NIGHT_DIR/allow-rendered.txt" "$settings" <<'PYTHON'
import json, pathlib, sys
rules = ['Bash(mytool --collected *)', 'Bash(mytool --no-docker *)']
assert pathlib.Path(sys.argv[1]).read_text().splitlines() == rules
assert set(rules).issubset(json.loads(pathlib.Path(sys.argv[2]).read_text())['permissions']['allow'])
PYTHON
rm "$NIGHT_DIR/addon-allow.txt" "$judgment"
ok 'm: approval lists collected then judgment-only rules, both present in permissions.allow'
exec 9>>"$NIGHT_DIR/run.flock"; flock -n 9
printf '4242\n' >"$NIGHT_DIR/run.lock"
refuse 1
grep -q '^render.sh: RUNNER ALIVE (run.lock says pgid 4242): .*live night runner' "$t/err"
exec 9>&-
ok 'k: a held run.flock refuses with RUNNER ALIVE and leaves every earlier file untouched'
s=$(date +%S); [[ $s -lt 55 ]] || sleep $((60 - s))   # both renders must land in one minute
render
name=$(git -C "$BASE" branch --show-current)
[[ $name == night/base-* ]]
git -C "$BASE" checkout -q -b elsewhere
refuse 1
grep -q "^render.sh: fatal: a branch named '$name' already exists" "$t/err"
[[ $(git -C "$BASE" branch --show-current) == elsewhere ]]
git -C "$BASE" checkout -q "$name"
ok 'l: the minute branch exists and BASE sits elsewhere: refusal, BASE left alone'
sed -i '/^## 3\./a - private/**' "$BASE/docs/NIGHT-RULES.md"
git -C "$BASE" -c user.name=Fixture -c user.email=test@example.invalid commit -qam customize
git -C "$BASE" branch -f main HEAD
refuse 3
ok 'c: missing judgment for customized rules'
cp "$t/valid" "$judgment"
refuse 3
ok 'd: stale digest'
sha=$(sha256sum "$BASE/docs/NIGHT-RULES.md"); sha=${sha%% *}
printf '{"nightrules_sha256":"%s","deny":[],"allow":[]}' "$sha" >"$judgment"
refuse 3
ok 'e: empty deny'
printf '{' >"$judgment"
refuse 3
ok 'invalid JSON'
sed -E "s/[a-f0-9]{64}/$sha/" "$t/valid" >"$judgment"
mkdir -p "$t/plugin/skills/night-run"
ln -s "$skill/../../hooks" "$t/plugin/hooks"
cp -r "$skill"/{render,render.sh,templates,run.sh,model-aliases.sh,settings-fence.sh,supset.js,ci-tail.sh} "$t/plugin/skills/night-run/"
printf '{{BOGUS}}\n' >>"$t/plugin/skills/night-run/templates/BRIEF.md.tmpl"
skill="$t/plugin/skills/night-run" refuse 1
grep -q 'BOGUS' "$t/err"
ok 'f: bogus template token leaves previous files untouched'
printf 'S3|last|-|-\n' >>"$NIGHT_DIR/queue.txt"
refuse 1
sed -i '$d' "$NIGHT_DIR/queue.txt"
ok 'missing acceptance criteria'
sed -i 's@protected/\*\*@runtime/**@' "$judgment"
refuse 1
grep -q 'DENY COVERS RUN TREE' "$t/err"
sed -i 's@runtime/\*\*@protected/**@' "$judgment"
ok 'late rules gate failure leaves both files untouched'
BAJZI_SESSION_LEVEL=glm render
BAJZI_SESSION_LEVEL=glm render
grep -qx 'CLAUDE_BIN="glm"' "$NIGHT_DIR/config.env"
grep -Fq 'Bash(*gh pr merge*)' "$settings"
grep -q 'glm -p' "$BRIEF"
for level in light quality; do
  BAJZI_SESSION_LEVEL=$level render
  grep -qx 'CLAUDE_BIN="claude"' "$NIGHT_DIR/config.env"
  grep -qx 'MODEL="fable"' "$NIGHT_DIR/config.env"
  [[ $(grep -cx 'STORY_EFFORT="medium"' "$NIGHT_DIR/config.env") == 1 ]]
  grep -Fq 'Bash(gpt *)' "$settings"
  grep -Fq 'Bash(gh pr merge * --squash)' "$settings"
  grep -Fq "gpt -p --permission-mode bypassPermissions --settings \"$(realpath "$skill/../../lib/worker-deny.settings.json")\"" "$BRIEF"
  grep -Fq 'bajzi:reviewer` with model opus, effort medium' "$BRIEF"
  grep -Fq 'high for Tier 1 or unknown' "$BRIEF"
  for phrase in 'sol low -> sol high -> real programming (astra low)' 'astra low' 'astra medium' 'astra high' 'reason=gpt' 'squash-merge'; do
    grep -Fq "$phrase" "$BRIEF"
  done
  if grep -Eq 'glm -p|Sonnet|external review|bajzi:(implementer|fixer)|<!-- QUALITY' "$BRIEF"; then exit 1; fi
  ok "$level: GPT writers, Opus review, merge allowed"
done
for level in glm tight claude; do
  BAJZI_SESSION_LEVEL=$level render
  if grep -q '^STORY_EFFORT=' "$NIGHT_DIR/config.env" || grep -Fq 'Bash(gpt *)' "$settings"; then exit 1; fi
done
if grep -Fq 'Bash(glm *)' "$settings" || grep -Eq 'glm -p|gpt -p' "$BRIEF"; then exit 1; fi
grep -Fq 'Opus writer' "$BRIEF"
CC_WORKER_MODE=claude python3 - "$BRIEF" "$skill/../../hooks/dispatch-guard.sh" "$t" <<'PY'
import json, pathlib, re, subprocess, sys
brief, guard, cwd = sys.argv[1:]
text = pathlib.Path(brief).read_text()
loop = text.split('### 4.2 The loop', 1)[1]
prompts = [loop.split('```')[1], loop.split('4. `BLOCKING > 0`')[1].split('5. `BLOCKING')[0]]
dispatches = []
for role, prompt in zip(('reviewer', 'fixer'), prompts):
    agent = re.search(r'^\| ' + role + r' +\| [^`\n]*`([^`]+)`', text, re.M)[1]
    desc = re.search(r'description: `([^`]+)`', loop.split('3. The reviewer')[0] if role == 'reviewer' else prompt)
    payload = dict(cwd=cwd, tool_name='Agent', tool_input=dict(subagent_type=agent,
                   description=desc[1] if desc else role, prompt=prompt))
    result = subprocess.check_output(['bash', guard], input=json.dumps(payload), text=True)
    dispatches.append((agent, bool(desc), json.loads(result)))
assert dispatches == [('general-purpose', True, {})] * 2, dispatches
assert 'git -C' in prompts[0] and 'VERDICT <pass|fail>' in loop and 'shell' in loop.split('3. The reviewer')[0]
assert 'model sonnet' in prompts[1] and not re.search(r'bajzi:(reviewer|fixer)', text)
assert pathlib.Path(cwd, 'runtime/dispatch-sizes.log').read_text().count('\tallow\n') == 2
PY
ok 'L0 Claude-only permissions and review by writer'
grep -qx 'WATCH_TRIAGE=1' "$NIGHT_DIR/config.env"
grep -qx 'MODEL="haiku"' "$NIGHT_DIR/config.env"
[[ $(grep -c '^WATCH_MAX_RESTARTS="6"' "$NIGHT_DIR/config.env") == 1 ]]
! grep -q '^SUPERVISE=' "$NIGHT_DIR/config.env" || exit 1
ok 'GLM re-render and Claude restoration'
printf 'render: %d passed, 0 failed\n' "$count"
