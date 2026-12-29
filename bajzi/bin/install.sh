#!/usr/bin/env bash
# Installs bajzi/bin/cc-router.js and the ten launchers (bajzi/bin/launchers/) into ~/.local/bin,
# after running the cc-router tests. An identical file is left untouched; a different one is kept
# as <name>.bak (one generation) before being replaced.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node --test "$here"/tests/cc-router.test.js >/dev/null || { echo "cc-router tests FAILED - not installed" >&2; exit 1; }
bin="$HOME/.local/bin"
mkdir -p "$bin"
install_one() {  # $1 = source file, $2 = destination
  if [ -f "$2" ] && cmp -s "$1" "$2"; then echo "unchanged: $2"; return; fi
  if [ -f "$2" ]; then
    cp "$2" "$2.bak" || { echo "backup of $2 FAILED - not installed" >&2; exit 1; }
    echo "backed up: $2.bak"
  fi
  # temp file in the same dir + mv: an interrupted copy never leaves a half-written file at $2
  local tmp="$2.tmp.$$"
  cp "$1" "$tmp" || { rm -f "$tmp"; echo "copy to $tmp FAILED - $2 not installed" >&2; exit 1; }
  mv -f "$tmp" "$2"
  echo "installed: $2"
}
install_one "$here/../hooks/node/lib/provider-use.js" "$bin/bajzi-provider-use.js"
install_one "$here/cc-router.js" "$bin/cc-router.js"
for f in worker glm gpt ccr split; do
  install_one "$here/launchers/$f" "$bin/$f"; chmod +x "$bin/$f"
  install_one "$here/launchers/$f.cmd" "$bin/$f.cmd"
done
# Best effort, only old package shims (as in install-launchers.js).
for old in "$bin/kimi" "$bin/kimi.cmd"; do
  if [[ -f "$old" && ! -L "$old" ]] && grep -Eq 'CC_ROUTER_ENTRY=kimi([^[:alnum:]_]|$)' "$old" && grep -Fq cc-router "$old"; then
    rm -f -- "$old" || :
  fi
done
