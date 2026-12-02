#!/usr/bin/env bash
# Append the manifest's permissions.allow entries that ~/.claude/settings.json lacks. Owner-run: a session
# cannot edit its own permissions. Usage: apply-allowlist.sh [--dry-run]. BAJZI_HOME overrides the home dir.
# Exit 2 = settings.json is not valid JSON (nothing written).
set -u
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MANIFEST="$HERE/../skills/setup/manifest.json"
SETTINGS="${BAJZI_HOME:-$HOME}/.claude/settings.json"
exec python3 -I - "$MANIFEST" "$SETTINGS" "$DRY" <<'PY'
import json, os, sys, time, shutil
manifest, settings, dry = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
want = json.load(open(manifest, encoding="utf-8"))["settings_merge"]["permissions"]["allow"]
exists = os.path.exists(settings)
if exists:
    try:
        data = json.load(open(settings, encoding="utf-8"))
        assert isinstance(data, dict)
    except Exception:
        print("settings.json is not valid JSON, nothing written: " + settings, file=sys.stderr)
        sys.exit(2)
else:
    data = {}
perms = data.get("permissions")
if not isinstance(perms, dict):
    if "permissions" in data:
        print("settings.json permissions is not an object, nothing written", file=sys.stderr)
        sys.exit(2)
    perms = {}
allow = perms.get("allow")
if allow is None:
    allow = []
elif not isinstance(allow, list):
    print("settings.json permissions.allow is not a list, nothing written", file=sys.stderr)
    sys.exit(2)
added = [w for w in want if w not in allow]
for w in added:
    print(w)
if added and not dry:
    d = os.path.dirname(settings)
    os.makedirs(d, exist_ok=True)
    if exists:
        shutil.copy2(settings, settings + ".bak-" + time.strftime("%Y%m%d-%H%M%S"))
    perms["allow"] = allow + added
    data["permissions"] = perms
    tmp = settings + ".tmp-%d" % os.getpid()
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    json.load(open(tmp, encoding="utf-8"))
    os.replace(tmp, settings)
    json.load(open(settings, encoding="utf-8"))
print("added: %d" % len(added))
PY
