import json, os, sys
from nr_rules import BLANKET, addon_rules, docker, mirror, queue_ids, repo_relative, wt_rules
f, night, md = sys.argv[1], sys.argv[2].rstrip("/"), sys.argv[3]
s = json.load(open(f, encoding="utf-8"))
p = s["permissions"]
for r in list(p["deny"]):
    rr = repo_relative(r)
    if rr and mirror(rr[0], night, rr[1]) not in p["deny"]:
        p["deny"].append(mirror(rr[0], night, rr[1]))
p["allow"] = [r for r in p["allow"] if night + "/wt/" not in r and "docker" not in r]   # strip every story-worktree allow and every earlier docker choice ...
p["deny"] = [r for r in p["deny"] if not r.startswith("Bash(*docker")]
dk = docker(md)                                                    # ... then add the current one
p["allow"] += dk[1] if dk else []
p["allow"] += wt_rules(night, queue_ids(night + "/queue.txt"), *sys.argv[4:7], local=sys.argv[8:9] == ["1"])   # ... then ONE exact set per queued id, after the docker step so an id or path naming docker survives it
p["deny"] += dk[2] if dk else list(BLANKET)
add = sys.argv[7] if len(sys.argv) > 7 else ""                    # the add-on allow rules go in LAST,
for r in addon_rules(add) if add and os.path.exists(add) else []:
    if r not in p["allow"]:                                        # after the docker step, so it never strips them
        p["allow"].append(r)
# Re-union the judgment after docker normalization: never silently drop a deny.
if len(sys.argv) > 9:
    for r in json.load(open(sys.argv[9], encoding="utf-8")):
        if r not in p["deny"]:
            p["deny"].append(r)
json.dump(s, open(f, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
print("docker:", "allowed, prefix " + dk[0] if dk else "denied", "| deny", len(p["deny"]), "| allow", len(p["allow"]))
