import json, os, re, sys
from nr_rules import BLANKET, addon_rules, docker, mirror, queue_ids, repo_relative, wt_rules
perms = json.load(open(sys.argv[1]))["permissions"]
base, night = sys.argv[2].rstrip("/"), sys.argv[3].rstrip("/")   # config.env BASE / NIGHT_DIR, absolute
rules = perms.get("allow", []) + perms.get("deny", []) + perms.get("ask", [])
bad = [r for r in rules if re.search(r"<[A-Za-z]", r)]
for r in bad:
    print("UNRENDERED RULE:", r)
try:   # PHASE A step 9 always writes it, possibly empty
    addon = addon_rules(sys.argv[8] if len(sys.argv) > 8 else night + "/addon-allow.txt")
except OSError:
    addon = None
    print("ADDON ALLOW FILE MISSING:", night + "/addon-allow.txt")
gone = [r for r in addon or [] if r not in perms.get("allow", [])]
for r in gone:
    print("ADDON ALLOW MISSING:", r)
def too_wide(r):  # only the listed whole-tool shapes ("Add-on skills"); it cannot judge a rule's width in general
    if r.startswith("mcp__"):   # mcp__srv or mcp__srv__* is the whole server, mcp__srv__tool one tool
        t = r.split("__", 2)[2:]
        return not t or not t[0].strip("*")
    m = re.fullmatch(r"[^(]*\((.*)\)", r, re.S)
    a = m[1].strip() if m else ""   # a bare tool name, an empty or a '*'-led argument, or one anchor + only '*' and '/'
    return a.startswith("*") or not re.sub(r"^(?://|/|~/|~|\./|\.)", "", a).strip("*/")
wide = [r for r in addon or [] if r not in bad and too_wide(r)]
for r in wide:
    print("ADDON ALLOW TOO WIDE:", r)
def rx(g):  # gitignore-style: ** crosses '/'; *, ? and [a-z] / [!a-z] do not
    def tok(x):
        if len(x) > 2 and x[0] == "[":
            neg = x[1] in "!^"
            return "[" + ("^/" if neg else "") + x[1 + neg:-1].replace("\\", "\\\\") + "]"
        return {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]"}.get(x) or re.escape(x)
    return re.compile("".join(tok(x) for x in re.findall(r"\*\*/|\*\*|[*?]|\[[!^]?[^\]/]+\]|[^*?]", g)) + r"\Z")
def path(g):  # '~/' = $HOME, '//' = absolute root, else BASE-relative ('./x' = 'x'); no inner '/' = any depth
    g = g.rstrip("/") or g
    if g.startswith("~/"):
        return os.path.expanduser(g)
    if g.startswith("//"):
        return g[1:]
    g = g[2:] if g.startswith("./") else g
    return base + ("/" if "/" in g else "/**/") + g.lstrip("/")
def up(p):  # the probe and every directory above it: a deny on a directory covers everything beneath it
    while p:
        yield p
        p = p.rpartition("/")[0]
probes = [base + "/runtime/" + f for f in ("AUTOPILOT-REPORT.md", "DECISIONS.md", "handoff/night-S1.md",
                                           "handoff/night-latest.md")] + [night + "/wt/S1/file", night + "/wt/S1/src/index.ts"]
hits = [r for r in perms.get("deny", [])
        if (m := re.fullmatch(r"(?:Edit|Write)\((.*)\)", r))
        and any(rx(path(m[1])).match(a) for p in probes for a in up(p))]
for r in hits:
    print("DENY COVERS RUN TREE:", r)
deny, allow = perms.get("deny", []), perms.get("allow", [])
def denied(kind, p):  # a <kind> deny covers the path p or a directory above it
    return any((m := re.fullmatch(kind + r"\((.*)\)", r)) and any(rx(path(m[1])).match(a) for a in up(p)) for r in deny)
wt = []   # every repo-relative Edit/Read deny needs its story-worktree mirror, and a wildcard-free one must deny there
for r in deny:
    rr = repo_relative(r)
    if not rr:
        continue
    kind, g = rr
    if mirror(kind, night, g) not in deny:
        wt.append(r)
        print("MISSING WT MIRROR:", r)
    g = g.rstrip("/")
    if not re.search(r"[*?[]", g):   # a slash-less one matches at any depth, so a nested path is probed too
        for q in [night + "/wt/S1/" + g] + ([] if "/" in g else [night + "/wt/S1/apps/x/" + g]):
            if not denied(kind, q):
                wt.append(r)
                print("WT PATH NOT DENIED: %s -> %s" % (r, q))
wild = [r for r in allow if "/wt/*" in r]   # a '*' in the worktree path position crosses '/', spaces and tabs
for r in wild:
    print("WT WILDCARD ALLOW:", r)
story = []   # every queued story id needs all of its exact allows (the same helper the post-render step writes them with)
for i in queue_ids(night + "/queue.txt"):
    miss = [r for r in wt_rules(night, [i], *sys.argv[5:8], local=sys.argv[9:10] == ["1"]) if r not in allow]
    if miss:
        story.append(i)
        print("MISSING STORY RULE: %s (%d rules, first: %s)" % (i, len(miss), miss[0]))
def bash_denied(c):  # a Bash(...) deny matches command c: anchored, every '*' crosses spaces, ':*' = ' *', the rest literal
    for r in deny:
        if m := re.fullmatch(r"Bash\((.*)\)", r):
            b = m[1][:-2] + " *" if m[1].endswith(":*") else m[1]
            if re.fullmatch(".*".join(map(re.escape, b.split("*"))), c, re.S):
                return True
    return False
if sys.argv[9:10] == ["1"]:
    for i in queue_ids(night + "/queue.txt"):
        for verb in ("merge " + sys.argv[5], "merge --abort"):
            command = "/usr/bin/git -C %s/wt/%s %s" % (night, i, verb)
            if bash_denied(command):
                print("LOCAL MERGE DENIED:", command)
                story.append(i)
dk = docker(sys.argv[4] if len(sys.argv) > 4 else "")
unparsed = dk[4] if dk else []
for u in unparsed:
    print("NEVER-STOP NAME UNPARSEABLE:", u)
if dk:
    dock = ["docker allowed in section 7, blanket deny still rendered: " + r for r in deny if r in BLANKET]
    dock += ["docker allowed in section 7, rule missing: " + r for r in dk[1] + dk[2] if r not in allow + deny]
    dock += ["docker allowed in section 7, never-stop name not denied: " + c for n in dk[3]
             for c in ("docker rm -f night-x " + n, "docker restart %s-a %s" % (dk[0], n)) if not bash_denied(c)]
else:
    dock = ["docker denied in section 7, docker allow rendered: " + r for r in allow if r.startswith("Bash(docker ")]
    dock += ["docker denied in section 7, blanket deny missing: " + r for r in BLANKET if r not in deny]
    dock += ["docker denied in section 7, deny left from allowed: " + r for r in deny
             if r.startswith("Bash(*docker") and r not in BLANKET]
for d in dock:
    print("DOCKER RULE MISMATCH:", d)
sys.exit(1 if bad or addon is None or gone or wide or hits or wt or wild or story or dock or unparsed else 0)
