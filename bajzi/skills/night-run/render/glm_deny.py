import json, sys
f = sys.argv[1]
s = json.load(open(f, encoding="utf-8"))
p = s["permissions"]
p["allow"] = [r for r in p["allow"] if "gh pr merge" not in r]
p["deny"] += [r for r in ("Bash(gh pr merge:*)", "Bash(*gh pr merge*)") if r not in p["deny"]]
json.dump(s, open(f, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
