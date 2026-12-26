#!/usr/bin/env sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "=== 1. Construction des paquets cœur SoryOS ==/home/soryos621/.cache/lordos-build-manager"
./build-manager packages

echo "=== 2. Construction du paquet soryos-hermes-agent ==="
sh tools/mkdeb-hermes-agent.sh

echo "=== 3. Rassemblement de tous les paquets .deb dans dist/debs/ ==="
mkdir -p dist/debs

# Trouver le dossier de sortie du build-manager
OUT_DIR=$(find ~/.cache/lordos-build-manager -type d -name "out" | head -n 1)
if [ -n "$OUT_DIR" ] && [ -d "$OUT_DIR" ]; then
    cp -v "$OUT_DIR"/*.deb dist/debs/
fi

if [ -f "soryos-hermes-agent_1.0.0_amd64.deb" ]; then
    cp -v soryos-hermes-agent_1.0.0_amd64.deb dist/debs/
fi

echo "=== 🎉 Tous les paquets .deb sont prêts dans dist/debs/ ==="
ls -la dist/debs/
