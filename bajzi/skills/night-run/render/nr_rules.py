# Shared by the PHASE C post-render step and the rules check, so the two cannot drift apart.
import re
BLANKET = ("Bash(*docker *)", "Bash(*docker-compose*)")   # the template's docker denies, kept for `docker: denied`
def repo_relative(r):  # Edit(<glob>)/Read(<glob>) not starting with ~ or / -> (kind, glob without a leading ./), else None
    m = re.fullmatch(r"(Edit|Read)\(([^~/].*)\)", r)
    return m and (m[1], m[2][2:] if m[2].startswith("./") else m[2])
def mirror(kind, night, g):  # the story-worktree mirror; a slash-less glob matches at any depth, so it keeps that via **/
    return "%s(/%s/wt/*/%s%s)" % (kind, night, "" if "/" in g.rstrip("/") else "**/", g)
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
def never_stop(line):  # section 7 "Never stop or restart" line -> (names, items with no valid name)
    names, bad = [], []
    for item in re.split(r",(?=(?:[^`]*`[^`]*`)*[^`]*$)(?![^()]*\))", line):  # no split inside a (note) or `span`
        item = item.strip()
        core = re.sub(r"\([^()]*\)", " ", item)     # a (note) is dropped first, backticks inside it included
        ticks = re.findall(r"`([^`]*)`", core)
        rest = re.sub(r"`[^`]*`", " ", core).strip(" `.,;:!?")
        if ticks:   # every backticked token is a name; outside them only separators may stand
            ws = [w for t in ticks for w in re.split(r"[\s,/]+", t) if w]
            ok = not re.sub(r"(?i)\b(?:and|or)\b|[\s/&+.,;:!?]", "", rest)
        else:       # a plain item is exactly one name, else it is unparseable rather than guessed
            ws = rest.split()
            ok = len(ws) == 1
        if not item or ok and [w.lower() for w in ws] == ["none"]:
            continue
        if ok and ws and all(NAME.fullmatch(w) for w in ws):
            names += ws
        else:
            bad.append(item)
    return names, bad
def docker(md):  # NIGHT-RULES section 7 -> (prefix, allows, denies, never-stop names, unparseable items) when allowed; else None
    try:
        sec = re.split(r"(?m)^## 7\.", open(md, encoding="utf-8").read(), maxsplit=1)[1].split("\n## ", 1)[0]
    except (OSError, IndexError):
        return None
    m = re.search(r"docker:\s*`?allowed,\s*container prefix\s+`?([A-Za-z0-9][A-Za-z0-9_.-]*)", sec)
    if not m:
        return None
    p, n = m[1], re.search(r"(?m)^\s*-\s*Never stop or restart:(.*)$", sec)
    names, bad = never_stop(n[1] if n else "")
    allow = ["Bash(docker ps*)", "Bash(docker logs %s-*)" % p, "Bash(docker exec %s-*)" % p,
             "Bash(docker restart %s-*)" % p, "Bash(docker run --rm --name night-*)", "Bash(docker rm -f night-*)",
             "Bash(docker compose -p night-* *)", "Bash(docker build *)", "Bash(docker pull *)"]
    deny = ["Bash(*docker*%s*)" % x for x in names] + [
        "Bash(*docker*-v *)", "Bash(*docker*--volume*)", "Bash(*docker*--mount*)", "Bash(*docker*--privileged*)",
        "Bash(*docker*docker.sock*)", "Bash(*docker*prune*)"]
    return p, allow, deny, names, bad
def addon_rules(path):  # <NIGHT_DIR>/addon-allow.txt -> its add-on rules: every non-blank line not starting with '#', in file order
    return [r for r in (l.strip() for l in open(path, encoding="utf-8")) if r and not r.startswith("#")]
WT_VERBS = ("fetch origin", "status --porcelain", "add -A", "diff origin/{base}...HEAD",   # the exact forms the brief and run.sh prompt issue against a story worktree
            '-c user.name="$GIT_AUTHOR_NAME" -c user.email="$GIT_AUTHOR_EMAIL" commit *',
            "push -u origin HEAD", "push origin HEAD", "push -u origin {ns}/{px}-*", "push origin {ns}/{px}-*",
            "merge origin/{base}")
def queue_ids(path):  # <NIGHT_DIR>/queue.txt -> its story ids, run.sh's parse: first '|' field trimmed, blanks and '#' lines skipped
    ids = []
    for line in open(path, encoding="utf-8"):
        i = line.rstrip("\n").split("|", 1)[0].strip()
        if not i or i.startswith("#") or i in ids:
            continue
        if not re.fullmatch(r"[A-Za-z0-9._-]+", i) or i[0] in "-.":   # run.sh's id rule: never skipped, never rendered
            raise SystemExit("QUEUE ID INVALID: %r in %s (run.sh rejects it: [A-Za-z0-9._-], not starting with '-' or '.'); fix queue.txt" % (i, path))
        ids.append(i)
    return ids
def wt_rules(night, ids, base, ns, px, local=False):  # the EXACT story-worktree allows: per id, per verb, the quoted then the bare spelling
    verbs = WT_VERBS + (("merge {base}", "merge --abort", "diff {base}...HEAD") if local else ())
    return ["Bash(/usr/bin/git -C %s %s)" % (p % (night, i), v.format(base=base, ns=ns, px=px))
            for i in ids for v in verbs for p in ('"%s/wt/%s"', "%s/wt/%s")]
