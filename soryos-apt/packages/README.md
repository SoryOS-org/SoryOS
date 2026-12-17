# Package recipes

Real package recipes are intentionally not copied here yet. The current
project's actual `.deb` producers live in `tools/iso/` and related build
directories; duplicating them before deciding package ownership would create
two sources of truth. The first prototype packages are generated temporarily
by `tests/local-repo.sh` and are never installed into SoryOS.

After the component audit and package-boundary decision, this directory can
hold maintained Debian source packages (`debian/control`, rules, changelog),
organized by logical package rather than mirroring source folders.
