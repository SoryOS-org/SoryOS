#!/usr/bin/env sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "=== Construction des paquets cœur SoryOS ==="
./build-manager packages
echo "=== Rassemblement des paquets .deb dans dist/debs/ ==="
mkdir -p dist/debs

# Trouver le dossier de sortie du build-manager
OUT_DIR=$(find ~/.cache/lordos-build-manager -type d -name "out" | head -n 1)
if [ -n "$OUT_DIR" ] && [ -d "$OUT_DIR" ]; then
    cp -v "$OUT_DIR"/*.deb dist/debs/
fi

echo "=== 🎉 Tous les paquets .deb sont prêts dans dist/debs/ ==="
ls -la dist/debs/
