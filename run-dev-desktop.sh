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
# C changes cannot be loaded into a running process, so restart the development server automatically when its binary
# is relinked. This keeps the developer from having to restart the desktop by hand after every server build.
server_pid=
stop_server() {
    trap - INT TERM HUP
    if [ -n "$server_pid" ]; then
        kill -TERM "$server_pid" 2>/dev/null || true
        wait "$server_pid" 2>/dev/null || true
    fi
    exit 0
}
trap stop_server INT TERM HUP

while :; do
    built_server=$(stat -c '%y:%s' "$SERVER" 2>/dev/null || true)
    built_theme=$(stat -c '%y:%s' "$THEME" 2>/dev/null || true)
    if [ -z "$built_server" ] || [ -z "$built_theme" ]; then
        echo "run-dev-desktop: waiting for the development server and theme to be built" >&2
        sleep 1
        continue
    fi

    env LORD_DEV_LIVE_RELOAD=1 "$SERVER" --user "$DEV_USER" --theme "$THEME" \
        --fonts "$ROOT/assets/fonts" --shell "$ROOT/assets/shell" "$@" &
    server_pid=$!
    restart=0

    while kill -0 "$server_pid" 2>/dev/null; do
        sleep 1
        current_server=$(stat -c '%y:%s' "$SERVER" 2>/dev/null || true)
        current_theme=$(stat -c '%y:%s' "$THEME" 2>/dev/null || true)
        if { [ -n "$current_server" ] && [ "$current_server" != "$built_server" ]; } ||
           { [ -n "$current_theme" ] && [ "$current_theme" != "$built_theme" ]; }; then
            echo "run-dev-desktop: development server or theme rebuilt; restarting the desktop" >&2
            kill -TERM "$server_pid" 2>/dev/null || true
            wait "$server_pid" 2>/dev/null || true
            server_pid=
            restart=1
            break
        fi
    done

    if [ "$restart" -eq 1 ]; then
        continue
    fi
    if wait "$server_pid"; then
        exit 0
    else
        status=$?
        exit "$status"
    fi
done
