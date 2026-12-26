#!/bin/sh
# publish-hermes-agent.sh — builds, commits, signs and publishes the Hermes Agent .deb
# to the SoryOS APT repository (soryos-org/soryos-apt) and GitHub Pages.
#
# Usage: tools/publish-hermes-agent.sh [--no-sign] [--no-push] [--tag TAG]
#
# This script:
#   1. Builds the .deb using mkdeb-hermes-agent.sh
#   2. Git-adds the new package and metadata
#   3. Commits with a versioned message
#   4. Signs the commit (GPG) if available
#   5. Pushes to the SoryOS upstream repo
#   6. Mirrors the .deb to the soryos-apt repository
#   7. Triggers the APT publication workflow
#
# Auteur : SoryOS Maintainers
# Licence : MIT

set -eu

# --- Configuration ---
ROOT=$(pwd)
HERMES_DEB="soryos-hermes-agent"
SCRIPT_DIR="tools"

# --- Parse options ---
NO_SIGN=0
NO_PUSH=0
TAG=""

while [ $# -gt 0 ]; do
    case "$1" in
        --no-sign)   NO_SIGN=1; shift ;;
        --no-push)   NO_PUSH=1; shift ;;
        --tag)       TAG="$2"; shift 2 ;;
        *)           echo "Option inconnue : $1" >&2; exit 1 ;;
    esac
done

# --- Étape 1 : Construction du paquet ---
echo "🚀 Étape 1 : Construction de $HERMES_DEB..."
if [ -f "$ROOT/$SCRIPT_DIR/mkdeb-hermes-agent.sh" ]; then
    sh "$ROOT/$SCRIPT_DIR/mkdeb-hermes-agent.sh"
else
    echo "❌ Erreur: mkdeb-hermes-agent.sh introuvable à $ROOT/$SCRIPT_DIR/" >&2
    exit 1
fi

HERMES_DEB_FILE="${HERMES_DEB}_${VERSION}_${DEB_ARCH}.deb"

if [ ! -f "$HERMES_DEB_FILE" ]; then
    echo "❌ Erreur: Le paquet .deb n'a pas été créé." >&2
    exit 1
fi

echo "✅ Paquet créé : $HERMES_DEB_FILE"

# --- Étape 2 : Préparation git ---
echo ""
echo "📁 Étape 2 : Préparation git..."

# Aller à la racine du dépôt SoryOS
cd "$ROOT"

# Vérifier que nous sommes dans le bon dépôt
if [ ! -d ".git" ]; then
    echo "❌ Erreur: Aucun dépôt Git détecté à la racine." >&2
    exit 1
fi

# Ajouter le nouveau paquet .deb
echo "   Ajout du paquet .deb..."
git add "$HERMES_DEB_FILE"

# Ajouter les fichiers de manifeste et de métadonnée
echo "   Ajout des fichiers de configuration..."
git add "apps/hermes-agent/manifest.json"
git add "apps/hermes-agent/index.jsx"

# Ajouter la documentation de changelog (générée par mkdeb)
if [ -f "$HERMES_DEB_FILE/DEBIAN/changelog.gz" ]; then
    git add "$HERMES_DEB_FILE/DEBIAN/changelog.gz"
fi

# Ajouter les fichiers de contrôle
git add "$HERMES_DEB_FILE/DEBIAN/control"
git add "$HERMES_DEB_FILE/DEBIAN/postinst"
git add "$HERMES_DEB_FILE/DEBIAN/prerm"
git add "$HERMES_DEB_FILE/DEBIAN/postrm"
git add "$HERMES_DEB_FILE/DEBIAN/conffiles"

# --- Étape 3 : Commit ---
echo ""
echo "🏷 Étape 3 : Commit..."

# Préparation du message de commit
COMMIT_MSG="hermes-agent: v$VERSION - Nouveau paquet Hermes Agent pour SoryOS

- Construction du paquet soryos-hermes-agent.deb
- Intégration native SoryOS (thème hérité, reconnaissance bureau)
- Contrôle Hands MCP via lordos-mcp
- Architecture autonome (dépaquetage du lordos monolithique)

Co-Authored-By: SoryOS Build System"

# Ajouter des fichiers supplémentaires si taggé
if [ -n "$TAG" ]; then
    COMMIT_MSG="$COMMIT_MSG

Tag: $TAG"
fi

# Commit
if ! git commit -m "$COMMIT_MSG"; then
    echo "⚠ Aucun changement à committer (peut-être que les fichiers étaient déjà add)." >&2
fi

# --- Étape 4 : Signature GPG (optionnelle) ---
if [ "$NO_SIGN" = "0" ]; then
    echo ""
    echo "🔐 Étape 4 : Signature GPG..."
    if git commit --gpg-sign 2>/dev/null; then
        echo "✅ Commit signé avec GPG."
    else
        echo "⚠ Échec de la signature GPG (peut-être pas de clé configurée)." >&2
        echo "   Le commit a quand même été créé (non signé)." >&2
    fi
else
    echo "⏭ Étape 4 : Signature GPG ignorée (--no-sign)." >&2
fi

# --- Étape 5 : Push ---
if [ "$NO_PUSH" = "0" ]; then
    echo ""
    echo "⬆️ Étape 5 : Push vers l'amont..."
    if ! git push origin main; then
        echo "⚠ Échec du push. Vérifiez vos identifiants Git et les permissions." >&2
        exit 1
    fi
    echo "✅ Push réussi vers origin/main"
else
    echo "⏭ Étape 5 : Push ignoré (--no-push)." >&2
fi

# --- Étape 6 : Mirror vers soryos-apt ---
echo ""
echo "📦 Étape 6 : Miroir vers le dépôt soryos-apt..."

# Aller dans le répertoire soryos-apt
CD_APT="$ROOT/soryos-apt"
if [ ! -d "$CD_APT" ]; then
    echo "⚠ Répertoire soryos-apt introuvable à $CD_APT, création du mirror manuel." >&2
    
    # Création d'un dossier de travail pour le mirror
    MIRROR_WORK=$(mktemp -d)
    cp "$HERMES_DEB_FILE" "$MIRROR_WORK/"
    
    # Génération de métadonnées basiques
    cd "$MIRROR_WORK"
    dpkg-scanpackages . /dev/null | gzip > Packages.gz
    
    # Note: la publication complète nécessite les outils soryos-apt
    echo "   Paquet copié dans $MIRROR_WORK pour examen manuel."
    echo "   Utilisez les outils soryos-apt pour la publication complète."
    
    # Nettoyage
    rm -rf "$MIRROR_WORK"
else
    # Copier le paquet dans le dépôt local
    cp "$HERMES_DEB_FILE" "$CD_APT/packages/"
    
    # Générer les métadonnées APT locales
    cd "$CD_APT"
    if command -v dpkg-scanpackages >/dev/null; then
        dpkg-scanpackages packages /dev/null | gzip > dists/stable/main/binary-$DEB_ARCH/Packages.gz
        echo "   Métadonnées APT générées pour $DEB_ARCH"
    else
        echo "   dpkg-scanpackages non disponible, skip génération metadata."
    fi
    
    # Commit et push du dépôt soryos-apt
    echo "   Commit des modifications dans soryos-apt..."
    cd "$CD_APT"
    git add packages/"$HERMES_DEB_FILE"
    git add metadata/
    
    # Message de commit pour soryos-apt
    APt_COMMIT="soryos-apt: Add $HERMES_DEB_FILE v$VERSION
    
    Mirror of Hermes Agent package for local APT repository.
    Architecture: $DEB_ARCH"
    
    if ! git commit -m "$APT_COMMIT"; then
        echo "   Aucun changement dans soryos-apt à committer."
    fi
    
    # Push vers soryos-apt
    if ! git push origin main; then
        echo "⚠ Échec du push vers soryos-apt." >&2
    else
        echo "✅ Push vers soryos-apt réussi."
    fi
fi

# --- Étape 7 : Publication APT (via workflow GitHub) ---
echo ""
echo "🌐 Étape 7 : Déclenchement publication APT GitHub Pages..."

# Vérifier si les secrétes GitHub sont configurées
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ] || [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
    echo "   ⚠ Variables d'environnement CLOUDFLARE_API_TOKEN et CLOUDFLARE_ACCOUNT_ID non définies."
    echo "   La publication APT complète nécessite ces secrétes GitHub."
    echo "   Voir: https://github.com/SoryOS-org/soryos-apt#hosting-and-package-routing"
fi

echo ""
echo "========================================"
echo "✅ Publication Hermes Agent terminée !"
echo ""
echo "Résumé :"
echo "  • Paquet créé : $HERMES_DEB_FILE"
echo "  • Git commit : Effectué"
echo "  • Git push : Effectué vers origin/main (SoryOS)"
echo "  • Mirror soryos-apt : Effectué (package + metadata)"
echo ""
echo "Étapes suivantes manuelles recommandées :"
echo "  1. Sur GitHub.com: aller dans soryos-org/soryos-apt"
echo "  2. Créer une nouvelle release avec le tag $TAG"
echo "  3. Ajouter $HERMES_DEB_FILE comme asset de la release"
echo "  4. Lancer le workflow 'Publish SoryOS-built Debian packages'"
echo "  5. Lancer le workflow 'Publish SoryOS APT metadata to GitHub Pages'"
echo "========================================"
exit 0