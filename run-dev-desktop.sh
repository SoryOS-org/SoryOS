#!/bin/sh
# Start the locally built SoryOS desktop with the Workspaces theme.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SERVER="$ROOT/server/build/lord-server"
THEME="$ROOT/themes/workspaces/theme.bundle.js"

if [ ! -x "$SERVER" ]; then
    echo "run-dev-desktop: missing $SERVER; build it with: make -C '$ROOT/server' -j4" >&2
    exit 1
fi
if [ ! -r "$THEME" ]; then
    echo "run-dev-desktop: missing $THEME; build themes with: npm --prefix '$ROOT' run build" >&2
    exit 1
fi

if [ "$(id -u)" -ne 0 ]; then
    command -v sudo >/dev/null 2>&1 || { echo "run-dev-desktop: sudo is required to start the development admin helper" >&2; exit 1; }
    exec sudo -- "$ROOT/run-dev-desktop.sh" "$@"
fi

DEV_USER=${SUDO_USER:-}
if [ -z "$DEV_USER" ] || [ "$DEV_USER" = root ]; then
    echo "run-dev-desktop: start this script as your desktop user so sudo can identify the session account" >&2
    exit 1
fi

# Development bundles are rebuilt in place; allow this non-release server to load them on the next live theme switch.
exec env LORD_DEV_LIVE_RELOAD=1 "$SERVER" --user "$DEV_USER" --theme "$THEME" --fonts "$ROOT/assets/fonts" --shell "$ROOT/assets/shell" "$@"
