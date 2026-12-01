#!/usr/bin/env bash
# Store a per-project Z.ai key: bash set-zai-project-key.sh <name>
# The key is typed with hidden input and goes only to ~/.claude/zai-keys/<name>.key
# (dir 0700, file 0600, atomic rename). It is never echoed, logged or passed as an argument.
# Exit 2 = bad name or key (nothing written), 1 = write failure.
LC_ALL=C; export LC_ALL
umask 077
name=${1-}
# name: [A-Za-z0-9._-]{1,40}, not starting with '.', not key-shaped, not the reserved word shared (same rule as cc-router zaiName)
if [ $# -ne 1 ] || ! [[ $name =~ ^[A-Za-z0-9_-][A-Za-z0-9._-]{0,39}$ ]] || [[ $name =~ [A-Za-z0-9]{20,}\.[A-Za-z0-9]{10,} ]] || [ "$name" = shared ]; then
  echo "set-zai-project-key: usage: set-zai-project-key.sh <name>  (name: letters, digits, . _ -, 1-40 characters, not starting with a dot, not key-shaped, not a reserved word)" >&2
  exit 2
fi
if [ -t 0 ]; then printf 'Z.ai key for %s (input hidden): ' "$name" >&2; fi
IFS= read -rs key
[ -t 0 ] && echo >&2
key=${key#"${key%%[![:space:]]*}"}
key=${key%"${key##*[![:space:]]}"}
# no {20,256} bound: BSD regex (macOS, Git Bash) caps repetition at 255 and would reject every key
if [ "${#key}" -lt 20 ] || [ "${#key}" -gt 256 ] || ! [[ $key =~ ^[\!-\~]+$ ]]; then
  key=
  echo "set-zai-project-key: key must be printable ASCII without spaces, 20-256 characters; nothing written" >&2
  exit 2
fi
dir="$HOME/.claude/zai-keys"
tmp=
cleanup() { [ -n "$tmp" ] && rm -f "$tmp"; }
trap cleanup EXIT
fail() { echo "set-zai-project-key: failed at step: $1" >&2; exit 1; }
mkdir -p "$dir" || fail "create directory"
chmod 700 "$dir" || fail "chmod directory"
tmp=$(mktemp "$dir/.$name.XXXXXX") || fail "create temp file"
chmod 600 "$tmp" || fail "chmod temp file"
printf '%s' "$key" > "$tmp" || fail "write temp file"
key=
mv -f "$tmp" "$dir/$name.key" || fail "rename"
tmp=
echo "stored key for $name"
echo "next: in that project folder, run 'worker --status'; it shows 'found (key: $name)'."
echo "undo: delete ~/.claude/zai-keys/$name.key and the shared key resumes."
