#!/bin/sh
# mkdeb-hermes-agent.sh — builds soryos-hermes-agent.deb from the apps/hermes-agent/ tree.
# Usage: tools/mkdeb-hermes-agent.sh <output.deb>   (from the repository root)
# This script only builds the Hermes Agent package, without rebuilding the full lordos system.
#
# It integrates with the SoryOS SDK and Hands MCP infrastructure.
#
# Auteur : SoryOS Maintainers
# Licence : MIT (voir LICENSE dans le dépôt racine)

set -eu

# --- Configuration ---
ROOT=$(pwd)
HERMES_DIR="apps/hermes-agent"
DEB_NAME="soryos-hermes-agent"
DEB_ARCH="${DEB_ARCH:-$(dpkg --print-architecture)}"

# --- Vérification des prérequis ---
if [ ! -d "$ROOT/$HERMES_DIR" ]; then
    echo "❌ Erreur: Le dossier $HERMES_DIR est introuvable." >&2
    echo "       Exécutez d'abord la création de l'application Hermes Agent." >&2
    exit 1
fi

if [ ! -f "$ROOT/$HERMES_DIR/manifest.json" ]; then
    echo "❌ Erreur: $HERMES_DIR/manifest.json introuvable." >&2
    exit 1
fi

if [ ! -f "$ROOT/$HERMES_DIR/index.jsx" ]; then
    echo "❌ Erreur: $HERMES_DIR/index.jsx introuvable." >&2
    exit 1
fi

# Lecture de la version depuis le manifeste
VERSION=$(sed -n 's/.*"version"\s*:\s*"\([^"]*\)".*/\1/p' "$ROOT/$HERMES_DIR/manifest.json" | head -1)
if [ -z "$VERSION" ]; then
    echo "❌ Erreur: Impossible de lire la version du manifeste." >&2
    exit 1
fi

echo "🔨 Construction de $DEB_NAME v$VERSION pour architecture $DEB_ARCH..."

# --- Création de l'arborescence temporaire du paquet ---
PKG=$(mktemp -d)
trap 'rm -rf "$PKG"' EXIT

# Installation des répertoires clés du paquet
L="$PKG/usr/lib/lordos"
install -d "$L/bin" "$L/assets" "$PKG/usr/share/applications" "$PKG/DEBIAN" "$PKG/usr/lib/systemd/system"

# Création du répertoire spécifique Hermes Agent
install -d "$L/hermes-agent"

# --- Copie du manifeste et du composant React ---
install -m 644 "$ROOT/$HERMES_DIR/manifest.json" "$L/hermes-agent/manifest.json"
install -m 644 "$ROOT/$HERMES_DIR/index.jsx" "$L/hermes-agent/index.jsx"

# --- Génération des ouvertures de bureau (open desktop entries) ---
# Comme pour les autres apps système, on génère les entrées .desktop via gen-open-desktop
if command -v node >/dev/null; then
    node tools/gen-open-desktop.mjs --check || {
        echo "⚠ Avertissement: gen-open-desktop check a échoué, utilisation d'entrées par défaut." >&2
    }
fi

# Création de l'entrée .desktop pour Hermes Agent
cat > "$PKG/usr/share/applications/lordos-hermes-agent.desktop" <<'DE'
[Desktop Entry]
Name=Hermes Agent
Comment=Assistant personnel intelligent pour SoryOS
Exec=lordos-mcp open_app hermes-agent
Terminal=false
Type=Application
Categories=Utility;Productivity;
Keywords=hermes;assistant;ai;
X-App-Id=hermes-agent
DE

# --- Icône (utilisation de l'icône par défaut du système ou placeholder) ---
install -d "$PKG/usr/share/icons/hicolor/256x256/apps"
if [ -f "$ROOT/assets/app-icons/hermes-agent.png" ]; then
    install -m 644 "$ROOT/assets/app-icons/hermes-agent.png" "$PKG/usr/share/icons/hicolor/256x256/apps/lordos-hermes-agent.png"
else
    # Icône par défaut : couronne SoryOS simplifiée
    echo "# Placeholder icon" > "$PKG/usr/share/icons/hicolor/256x256/apps/lordos-hermes-agent.png"
fi

# --- Informations du paquet DEBIAN ---
SIZE=$(du -sk "$PKG/usr" | awk '{s += $1} END {print s}')

cat > "$PKG/DEBIAN/control" <<CONTROL
Package: $DEB_NAME
Version: $VERSION
Architecture: $DEB_ARCH
Maintainer: SoryOS Maintainers <333967491+SoryOS-621@users.noreply.github.com>
Installed-Size: $SIZE
Depends: libc6 (>= 2.38), libwayland-server0 (>= 1.22), libwayland-client0 (>= 1.22), libxkbcommon0 (>= 1.5), libxcb1, libx11-xcb1, libxcb-icccm4, libxcb-image0, libxcb-keysyms1, libxcb-render0, libxcb-shape0, libxcb-util0, libxcb-xfixes0, libxcb-clipboard0, libssl3t64 | libssl3, ca-certificates, procps, xkb-data
Section: x11
Priority: optional
Homepage: https://github.com/SoryOS-org/SoryOS
Description: Hermes Agent - Assistant personnel intelligent pour SoryOS
 Hermes Agent est un assistant personnel natif de SoryOS, intégré au bureau via Hands MCP
 et exposée par le protocole org.lordos.Hands1. Il offre une interface de chat,
 une recherche de contexte et un accès aux informations système dans le respect
 des autorisations Hands (niveau lecture seule par défaut, élévation confirmée par mot de passe).
CONTROL

# --- Postinst : intégration mains et lancement ---
cat > "$PKG/DEBIAN/postinst" <<'POSTINST'
#!/bin/sh
set -e
# Enregistrement de l'application dans le catalogue bureau SoryOS
# Aucune action système n'est requise : l'application est déjà détectée par build-theme.mjs
# lors du prochain rebuild du thème.
# Activation du service Hands pour cet utilisateur (déjà assuré par le serveur lordos-mcp)
if command -v systemctl >/dev/null 2>&1; then
    systemctl --user daemon-reload >/dev/null 2>&1 || true
fi
# Journalisation de l'installation
logger -t hermes-agent "Hermes Agent v$VERSION installé"
POSTINST
chmod 755 "$PKG/DEBIAN/postinst"

# --- Prerm : nettoyage à la désinstallation ---
cat > "$PKG/DEBIAN/prerm" <<'PRERM'
#!/bin/sh
set -e
# Aucune ressource persistante lourde à nettoyer pour Hermes Agent
# La désinstallation laisse le profil utilisateur intact (~/.hermes/)
prerm EXIT
PRERM
chmod 755 "$PKG/DEBIAN/prerm"

# --- Postrm : nettoyage après suppression ---
cat > "$PKG/DEBIAN/postrm" <<'POSTRM'
#!/bin/sh
set -e
# Nettoyage léger : suppression de la source APT si elle existe
if [ -f /etc/apt/sources.list.d/lordos-hermes-agent.sources ]; then
    rm -f /etc/apt/sources.list.d/lordos-hermes-agent.sources
fi
# Journalisation
logger -t hermes-agent "Hermes Agent v$VERSION supprimé"
POSTRM
chmod 755 "$PKG/DEBIAN/postrm"

# --- Conffiles ---
# Hermes Agent n'a pas de fichiers de configuration persistants dans etc/
# On inscrit les fichiers déjà générés comme conffiles du paquet
cat > "$PKG/DEBIAN/conffiles" <<'CONFFILES'
/usr/share/applications/lordos-hermes-agent.desktop
/usr/lib/lordos/hermes-agent/manifest.json
/usr/lib/lordos/hermes-agent/index.jsx
/usr/lib/lordos/code-manifest.json
/usr/share/icons/hicolor/256x256/apps/lordos-hermes-agent.png
CONFFILES
chmod 644 "$PKG/DEBIAN/conffiles"

# --- Signature code LordOS (si disponible) ---
if [ -f "$ROOT/code-manifest.json" ]; then
    install -m 644 "$ROOT/code-manifest.json" "$L/code-manifest.json"
    if [ -f "$ROOT/code-manifest.sig" ]; then
        install -m 644 "$ROOT/code-manifest.sig" "$L/code-manifest.sig"
    fi
fi

# --- Construction du .deb ---
echo "📦 Construction du paquet .deb..."
dpkg-deb --root-owner-group --build "$PKG" "$ROOT/${DEB_NAME}_${VERSION}_${DEB_ARCH}.deb"

echo "✅ Paquet créé : ${DEB_NAME}_${VERSION}_${DEB_ARCH}.deb"
echo "   Taille installée : $SIZE Ko"
echo ""
echo "Étapes suivantes :"
echo "  1. Vérifier le paquet : dpkg -I ${DEB_NAME}_${VERSION}_${DEB_ARCH}.deb"
echo "  2. Installer localement : sudo dpkg -i ${DEB_NAME}_${VERSION}_${DEB_ARCH}.deb"
echo "  3. Pousser vers le dépôt : tools/publish-hermes-agent.sh"
echo ""
rm -f "$PKG/code-check.log"

exit 0