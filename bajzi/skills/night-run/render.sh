#!/usr/bin/env bash
# Shared PHASE C entry point. The caller supplies the queue and policy judgment.
set -eu
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
exec python3 -B "$here/render/main.py" "$@"
