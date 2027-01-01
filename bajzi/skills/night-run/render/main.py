"""Non-interactive PHASE C. Publish only after all template and permission gates pass."""
import argparse
import datetime as dt
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from nr_rules import addon_rules

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
HOOKS = SKILL.parents[1] / 'hooks'
TEMPLATES = SKILL / 'templates'
PY = [sys.executable, '-B']


class JudgmentError(ValueError):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def run(*args):
    result = subprocess.run(args, capture_output=True, text=True)
    if result.returncode:
        raise ValueError(result.stderr.strip() or result.stdout.strip() or f'{args[0]} failed')
    return result.stdout.rstrip('\n')


def config(path):
    keys = 'NIGHT_DIR BASE PROJECT BASE_BRANCH BRANCH_PREFIX PER_STORY_TIMEOUT DISK_FLOOR_GB REPO REQUIRED_CHECK BRANCH_NAMESPACE LOCAL_ONLY'.split()
    data = run('bash', '-c', '''set -e
        unset "${@:2}"
        source "$1" >/dev/null
        for k in "${@:2}"; do printf '%s\\0' "${!k}"; done''', 'render', path, *keys)
    c = dict(zip(keys, data.split('\0')))
    c['LOCAL_ONLY'] = c['LOCAL_ONLY'] or '0'
    c['BRANCH_NAMESPACE'] = c['BRANCH_NAMESPACE'] or 'feat'
    if c['LOCAL_ONLY'] not in ('0', '1'):
        raise ValueError('LOCAL_ONLY must be 0 or 1')
    for key, value in c.items():
        if not value and c['LOCAL_ONLY'] == '1' and key in ('REPO', 'REQUIRED_CHECK'):
            continue
        if not value or '\n' in value or '\r' in value:
            raise ValueError(f'missing or invalid {key}')
    for key in ('BASE', 'NIGHT_DIR'):
        if not c[key].startswith('/') or c[key].endswith('/') or re.search(r'["`$\\*?]', c[key]):
            raise ValueError(f'{key} must be a literal absolute path without a trailing slash')
    if path != Path(c['NIGHT_DIR']) / 'config.env':
        raise ValueError('expected --config <NIGHT_DIR>/config.env')
    for key in ('BRANCH_PREFIX', 'BRANCH_NAMESPACE', 'BASE_BRANCH'):
        if not re.fullmatch(r'[A-Za-z0-9._/-]+', c[key]):
            raise ValueError(f'invalid {key}')
    return c


def fresh_base(c):
    git = ['/usr/bin/git', '-C', c['BASE']]
    branch = c['BASE_BRANCH']
    ref = 'refs/heads/' + branch
    run(*git, 'check-ref-format', ref)
    if c['LOCAL_ONLY'] == '0':
        ref = 'refs/remotes/origin/' + branch
        run(*git, 'fetch', 'origin', 'refs/heads/' + branch + ':' + ref)
    if run(*git, 'status', '--porcelain', '--untracked-files=no'):
        raise ValueError('BASE tracked tree is dirty')
    sha = run(*git, 'rev-parse', '--verify', ref + '^{commit}')
    name = dt.datetime.now().strftime('night/base-%Y-%m-%d-%H%M')
    # PHASE A or another render may have cut this very minute's branch already.
    if run(*git, 'branch', '--show-current') == name:
        if run(*git, 'rev-parse', 'HEAD') != sha:
            run(*git, 'merge', '--ff-only', sha)
    else:
        run(*git, 'checkout', '--no-track', '-b', name, sha)
    if run(*git, 'rev-parse', 'HEAD') != sha:
        raise ValueError('night/base does not match the fresh base')
    try:
        rules = subprocess.check_output([*git, 'show', sha + ':docs/NIGHT-RULES.md'], stderr=subprocess.PIPE)
    except subprocess.CalledProcessError as e:
        raise JudgmentError('cannot read docs/NIGHT-RULES.md on the fresh base') from e
    return sha, rules


def section3(body):
    sections = re.findall(rb'^## 3\.[^\n]*\n.*?(?=^## |\Z)', body, re.M | re.S)
    if len(sections) != 1:
        raise JudgmentError('missing or ambiguous NIGHT-RULES section 3')
    return sections[0]


def judgment(inputs, rules):
    floor = json.loads((HERE / 'baseline-deny.json').read_text())
    path = inputs / 'settings-judgment.json'
    if not os.path.lexists(path):
        if section3(rules) != section3((TEMPLATES / 'NIGHT-RULES.md.tmpl').read_bytes()):
            raise JudgmentError('custom section 3 requires settings-judgment.json')
        return floor, []
    try:
        j = json.loads(path.read_bytes())
        if not isinstance(j, dict) or j.get('nightrules_sha256') != hashlib.sha256(rules).hexdigest():
            raise JudgmentError('settings-judgment.json nightrules_sha256 mismatch')
        for k in ('deny', 'allow'):
            if not isinstance(j.get(k), list) or not all(isinstance(r, str) and r.strip() == r and r and '\n' not in r and '\r' not in r for r in j[k]):
                raise JudgmentError(f'invalid judgment {k} list')
        if not j['deny']:
            raise JudgmentError('empty judgment deny list')
    except (OSError, UnicodeError, json.JSONDecodeError) as e:
        raise JudgmentError(f'invalid settings-judgment.json: {e}') from e
    return list(dict.fromkeys(floor + j['deny'])), j['allow']


def edit_config(path, c, variant, hours):
    glm = variant == 'L2/L3'
    lines = path.read_text().splitlines()
    switches = ('WATCH_TRIAGE', 'SUPERVISE')
    off = '# off: triage and supervisor run on Claude only (supervise.sh scrubs the router env), a GLM night runs without them'

    def entries(key):
        return [s for s in lines if re.match(r'^\s*(?:export\s+)?' + key + '=', s)]

    def replace(key, line):
        old = entries(key)
        index = lines.index(old[0]) if old else len(lines)
        lines[:] = [s for s in lines if s not in old]
        if line is not None:
            lines.insert(index, line)

    c['WATCH_MAX_RESTARTS'] = str(max(2, math.ceil(hours / 12)))
    c['CLAUDE_BIN'] = 'glm' if glm else 'claude'
    # --first returns a family alias, even for an older config with full Claude ids.
    c['MODEL'] = {'L0': c['REVIEWER_MODEL'], 'L1': 'fable', 'L2/L3': 'opus'}[variant]
    replace('STORY_EFFORT', 'STORY_EFFORT="medium"' if variant == 'L1' else None)
    for key in ('WATCH_MAX_RESTARTS', 'CLAUDE_BIN', 'MODEL'):
        note = f'   # max(2, ceil(run_hours / 12)), run_hours={hours:.2f}' if key == 'WATCH_MAX_RESTARTS' else ''
        replace(key, f'{key}="{c[key]}"' + note)
    marker = next((s for s in lines if s.startswith('# off:')), None)
    if glm:
        if not marker:
            lines.append(off)
            for k in switches:
                lines.append(f'# was-{k}: ' + (entries(k) or ['none'])[-1])
        for k in switches:
            replace(k, f'{k}="0"')
    elif marker:
        lines.remove(marker)
        for k in switches:
            prefix = f'# was-{k}: '
            saved, = [s for s in lines if s.startswith(prefix)]
            lines.remove(saved)
            original = saved[len(prefix):]
            replace(k, None if original == 'none' else original)
    return '\n'.join(lines) + '\n'


def queue_table(path, local):
    rows = ['| id | size | needs | criteria |', '| --- | --- | --- | --- |']
    for line in path.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        story, slug, needs, note = (s.strip() for s in line.split('|', 3))
        if not story or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+){0,4}', slug):
            raise ValueError('invalid queue id or slug')
        if needs != '-' and not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9._-]*' if local else r'[0-9]+', needs):
            raise ValueError(f'invalid needs for {story}')
        if note in ('', '-'):
            raise ValueError(f'empty criteria for {story}')
        # queue.txt has no size field: PHASE C budgets unsized stories as M.
        rows.append('| ' + ' | '.join(v.replace('|', r'\|') for v in (story, 'M', needs, note)) + ' |')
    if len(rows) == 2:
        raise ValueError('empty queue')
    return '\n'.join(rows)


def fill(src, values, permitted=()):
    for key, value in values.items():
        src = src.replace('{{%s}}' % key, value)
    for token in re.findall(r'{{(.*?)}}', src, re.S):
        if token not in permitted:
            raise ValueError('unrendered placeholder: {{' + token + '}}')
    return src


def render_prompts(stage, c, rules, inputs, variant):
    night = c['NIGHT_DIR']
    runner = SKILL / 'run.sh'
    launch = stage / 'launch.sh'
    run(*PY, HERE / 'launch.py', TEMPLATES / 'launch.sh.tmpl', launch, runner, c['PROJECT'],
        c['BASE'], night, c['DEADLINE'], c['RUN_DATE'])
    src = fill(launch.read_text(), {})
    got = re.findall(r'^setsid nohup bash "(.*)" --config .*', src, re.M)
    if got != [str(runner)] or not runner.is_file():
        raise ValueError('launch.sh runner missing or stale')
    run('bash', '-n', launch)
    line = (HERE / 'relaunch.txt').read_text().rstrip()
    for key in ('RUN_SH', 'NIGHT_DIR', 'DEADLINE', 'RUN_DATE'):
        line = line.replace('<' + key + '>', c[key])
    common = dict(c, STATE_FILE=night + '/night-watch-state.md', LAUNCH_LINE=line)
    watcher = dict(common, RUNNER='run.sh', RUN_DIR=night, RUN_LOG=night + '/logs/runner.log',
                   TERMINAL_LINE_REGEX=r'^\S+ (merged|open|parked|blocked|DEFERRED-\S+) ',
                   PROMPT_TEMPLATE='run.sh prompt_for', LEVEL='0', ESCALATION_MODEL=c['REVIEWER_MODEL'],
                   SUMMARY_FILE=f"{night}/lessons/{c['RUN_DATE']}/night-watch-summary.md",
                   ALLOWLIST=(HERE / 'allowlist.md').read_text().rstrip(),
                   EVENT='@NIGHT_EVENT@', FACTS='@NIGHT_FACTS@')
    for name, values in [('WATCHER-BRIEF.md', watcher), ('SUPERVISE-PROMPT.md', common)]:
        (stage / name).write_text(fill((TEMPLATES / (name + '.tmpl')).read_text(), values))

    src = (TEMPLATES / 'BRIEF.md.tmpl').read_text()
    if not src.startswith('<!--\n'):
        raise ValueError('BRIEF template line 1 must be <!--')
    comment = src.split('\n-->', 1)[0]
    def block(variant, key):
        section = comment.split('  ' + variant, 1)[1]
        section = re.split(r'^  \w+ VARIANT ', section, flags=re.M)[0]
        return section.split(f'  {key}:\n  ```\n', 1)[1].split('\n  ```', 1)[0]
    quality = variant == 'L1'
    # Select the role and policy passages before inserting any project text.
    src = re.sub(r'^<!-- QUALITY -->\n(.*?)^<!-- OTHERWISE -->\n(.*?)^<!-- END QUALITY -->\n',
                 lambda m: m[1] if quality else m[2], src, flags=re.M | re.S)
    src = src.replace('{{GPT_REASON}}', 'gpt|' if quality else '')
    variant = 'DELEGATION VARIANT ' + variant + ' '
    for k in ('DELEGATION_TABLE', 'DELEGATION_MODELS'):
        src = src.replace('{{%s}}' % k, block(variant, k))
    src = src.replace('{{LOCAL_ONLY_RULES}}', block('LOCAL_ONLY VARIANT ' + c['LOCAL_ONLY'], 'LOCAL_ONLY_RULES'))
    if src.count('{{NIGHT_RULES}}') != 1:
        raise ValueError('expected exactly one {{NIGHT_RULES}}')
    addon = inputs / 'addon-rules.md'
    src = src.replace('{{NIGHT_RULES}}', rules.decode())
    src = src.replace('{{ADDON_RULES}}', addon.read_bytes().decode() if addon.exists() else '(no add-on rules)')
    src = src.replace('{{QUEUE_TABLE}}', queue_table(Path(night) / 'queue.txt', c['LOCAL_ONLY'] == '1'))
    brief = stage / 'BRIEF.md'
    brief.write_text(src)
    run('sed', '-i', '1,/^-->[[:space:]]*$/d', brief)
    remaining = ('STORY_DEADLINE_EPOCH', 'STORY_FINALIZE_EPOCH', 'CI_WAIT_MINUTES', 'GIT_USER_NAME', 'GIT_USER_EMAIL')
    keys = ('PROJECT', 'REPO', 'BASE', 'BASE_BRANCH', 'BRANCH_PREFIX', 'NIGHT_DIR', 'MODEL',
            'REQUIRED_CHECK', 'PER_STORY_TIMEOUT', 'BRANCH_NAMESPACE', 'RUN_DATE', 'REVIEWER_MODEL', 'CI_TAIL_SH')
    values = {k: c[k] for k in keys}
    if quality:
        values.update(REVIEWER_MODEL='opus', WORKER_SETTINGS=str(SKILL.parents[1] / 'lib/worker-deny.settings.json'))
    body = fill(brief.read_text(), values, remaining)
    if not body.lstrip().startswith('# ' + c['PROJECT'] + ' night run'):
        raise ValueError('BRIEF header missing after comment strip')
    brief.write_text(body)


def render_settings(stage, c, md, denies, addon, variant):
    night, base, local = c['NIGHT_DIR'], c['BASE'], c['LOCAL_ONLY']
    settings = json.loads((TEMPLATES / 'settings.local.json.tmpl').read_text())
    settings['_comment_placeholders'] = fill(settings['_comment_placeholders'], c)
    perms = settings['permissions']
    for key in ('allow', 'deny'):
        rendered = []
        for rule in perms[key]:
            if rule.startswith('<addon-allow:') or any(marker in rule for marker in (
                    '<PR number ', '<absolute path of the deployed tree', '<one Edit line ')):
                continue
            if rule.startswith('<quality-allow: '):
                if variant != 'L1':
                    continue
                rule = rule[len('<quality-allow: '):-1]
            if variant == 'L0' and rule == 'Bash(glm *)':
                continue
            if variant == 'L1' and rule in ('Bash(glm *)', 'Bash(worker --usage*)', 'Bash(worker --status*)'):
                continue
            if rule.startswith('<local-only-allow: '):
                if local != '1':
                    continue
                rule = rule[len('<local-only-allow: '):-1]
            # Scope the template's run-file denies to this directory even outside ~/night-runs.
            rule = rule.replace('~/night-runs/<project>/', '/' + night + '/')
            for name in ('BASE_BRANCH', 'BRANCH_PREFIX', 'BRANCH_NAMESPACE', 'NIGHT_DIR', 'CI_TAIL_SH'):
                rule = rule.replace('<' + name + '>', c[name])
            rendered.append(rule.replace('<BASE_DIR>', base).replace('<project>', c['PROJECT']))
        perms[key] = rendered
    perms['deny'] = list(dict.fromkeys(perms['deny'] + denies))
    out = stage / 'settings.local.json'
    out.write_text(json.dumps(settings))
    floor = stage / 'required.json'
    floor.write_text(json.dumps(denies))
    branch = [c[k] for k in ('BASE_BRANCH', 'BRANCH_NAMESPACE', 'BRANCH_PREFIX')]
    status = run(*PY, HERE / 'post.py', out, night, md, *branch, addon, local, floor)
    run(*PY, HERE / 'check.py', out, base, night, md, *branch, addon, local)
    if status.startswith('docker: denied') and re.search(r'(?m)^\s*-\s*docker:\s*`?allowed', md.read_text()):
        raise ValueError('DOCKER RULE MISMATCH: expected docker: allowed, container prefix <prefix>')
    if variant == 'L2/L3':
        run(*PY, HERE / 'glm_deny.py', out)
    if not set(denies).issubset(json.loads(out.read_text())['permissions']['deny']):
        raise ValueError('missing required deny')
    run('node', SKILL / 'supset.js', out, night, stage / 'supervise.settings.json')
    return status + '; rules rc=0; supset rc=0'


def main():
    parser = Parser(prog='render.sh', allow_abbrev=False, add_help=False)
    parser.add_argument('--config', required=True, type=Path)
    parser.add_argument('--deadline', required=True)
    parser.add_argument('--date', default=dt.date.today().isoformat())
    args = parser.parse_args()
    deadline = dt.datetime.strptime(args.deadline, '%Y-%m-%d %H:%M')
    if deadline.strftime('%Y-%m-%d %H:%M') != args.deadline or dt.date.fromisoformat(args.date).isoformat() != args.date:
        raise ValueError('expected --deadline YYYY-MM-DD HH:MM and --date YYYY-MM-DD')
    path = args.config.absolute()
    night = path.parent
    inputs = night / 'render-inputs'
    c = config(path)
    with (night / 'run.flock').open('a') as lock, tempfile.TemporaryDirectory(dir=night) as tmp:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as e:
            report = night / 'run.lock'
            pgid = report.read_text().strip() if report.is_file() else '-'
            raise ValueError(f'RUNNER ALIVE (run.lock says pgid {pgid}): {night}/run.flock is held by the live night '
                             'runner or another render; nothing was rendered, the earlier files stand') from e
        stage = Path(tmp)
        sha, rules = fresh_base(c)
        (stage / 'render-base.sha').write_text(sha + '\n')
        md = stage / 'NIGHT-RULES.md'
        md.write_bytes(rules)
        denies, allows = judgment(inputs, rules)
        # PHASE A step 9's file is the independent add-on source: read here, never written, so a
        # judgment cannot drop a collected rule. Its rules stay first, in file order.
        addon = night / 'addon-allow.txt'
        allows = list(dict.fromkeys((addon_rules(addon) if addon.exists() else []) + allows))
        rendered = stage / 'allow-rendered.txt'
        rendered.write_text(''.join(r + '\n' for r in allows))
        level = run('bash', '-c', '. "$1" && CLAUDE_PROJECT_DIR= saver_resolve "$2" && printf %s "$SAVER_LEVEL"',
                    'render', HOOKS / 'lib-saver-level.sh', c['BASE'])
        variant = {'light': 'L1', 'quality': 'L1', 'glm': 'L2/L3', 'tight': 'L2/L3'}.get(level, 'L0')
        c.update(DEADLINE=args.deadline, RUN_DATE=args.date, CI_TAIL_SH=str(SKILL / 'ci-tail.sh'),
                 RUN_SH=str(SKILL / 'run.sh'), REVIEWER_MODEL=run('node', HOOKS / 'node/lib/reviewer-models.js', '--first'))
        hours = (deadline.timestamp() - dt.datetime.now().timestamp()) / 3600
        (stage / 'config.env').write_text(edit_config(path, c, variant, hours))
        (stage / 'config.env').chmod(path.stat().st_mode & 0o777)
        render_prompts(stage, c, rules, inputs, variant)
        status = render_settings(stage, c, md, denies, rendered, variant)
        (night / 'logs').mkdir(exist_ok=True)
        files = ['config.env', 'launch.sh', 'WATCHER-BRIEF.md', 'SUPERVISE-PROMPT.md',
                 'supervise.settings.json', 'settings.local.json', 'BRIEF.md', 'render-base.sha', 'allow-rendered.txt']
        for name in files:
            if (night / name).is_dir():
                raise ValueError(f'{name} is a directory')
        for name in files:
            os.replace(stage / name, night / name)
        print(status)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        message = ' '.join(str(e).splitlines())
        if isinstance(e, JudgmentError):
            message += '; re-run /bajzi:night-run interactively'
        print('render.sh: ' + message, file=sys.stderr)
        sys.exit(3 if isinstance(e, JudgmentError) else 1)
