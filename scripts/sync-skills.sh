#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 18+ is required to run scripts/sync-skills.mjs" >&2
  exit 1
fi

exec node "$SCRIPT_DIR/sync-skills.mjs" "$@"
