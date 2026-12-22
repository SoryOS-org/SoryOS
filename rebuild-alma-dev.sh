#!/bin/sh
# Rebuild every local desktop bundle that embeds the built-in Alma app.
# The running server can load the new code through Settings → Appearance → Theme;
# it does not need to be restarted.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$ROOT"
NODE=$(command -v node || true)
if [ -z "$NODE" ] && [ -x /opt/node-v26.13.1-linux-x64/bin/node ]; then
    NODE=/opt/node-v26.13.1-linux-x64/bin/node
fi
if [ -z "$NODE" ]; then
    echo "rebuild-alma-dev: Node.js is not on PATH" >&2
    exit 1
fi
exec "$NODE" tools/build-theme.mjs
