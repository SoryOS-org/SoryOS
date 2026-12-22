#!/usr/bin/env bash
# =============================================================================
# soryos-apt-publish.sh
# Orchestrateur de publication SoryOS -> SoryOS APT (GitHub Releases + Pages +
# verification via Cloudflare Worker).
#
# Securite :
#   - aucun secret n'est lu, copie ou affiche ;
#   - les releases publiees sont immuables et ne sont jamais ecrasees ;
#   - --dry-run ne declenche aucun workflow et ne modifie rien ;
#   - les paquets lordos-llm-qwen3-1.7b et lordos-llm-qwen3-4b ne sont jamais
#     miroites : ils restent servis par LordOS via redirection du Worker ;
#   - aucun paquet de modele IA n'est construit, telecharge ni publie : les
#     modeles s'installent a la demande depuis Reglages -> IA, jamais pendant
#     le build (./build-manager ne les construit pas non plus) ;
#   - l'ISO live n'est jamais construite : le build local lance uniquement
#     ./build-manager packages (sources, natif, bureau et six .deb coeur).
# =============================================================================
set -Eeuo pipefail

readonly SCRIPT_NAME="$(basename "$0")"
readonly SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly REPO_ROOT="$(CDPATH='' cd -- "$SCRIPT_DIR/../.." && pwd)"
readonly PROJECT_REPO="SoryOS-org/SoryOS"
readonly APT_REPO="SoryOS-org/soryos-apt"
readonly PAGES_REPO="SoryOS-org/soryos-apt-pages"
readonly DEFAULT_MIRROR_TAG="apt-mirror-2026.12.17-1"
readonly PAGES_BASE_URL="https://soryos-org.github.io/soryos-apt-pages"
readonly WORKER_BASE_URL="https://soryos-apt-gateway.soryos621.workers.dev"
readonly WF_PACKAGES="publish-soryos-packages.yml"
readonly WF_MIRROR="publish-mirror.yml"
readonly WF_PAGES="publish-pages.yml"
readonly WF_GATEWAY="deploy-gateway.yml"
readonly QWEN_PACKAGES=(lordos-llm-qwen3-1.7b lordos-llm-qwen3-4b)
readonly REQUIRED_PACKAGES=(lordos lordos-hwdata lordos-themes lordos-rclone lordos-machines lordos-databases)
# Model packages are installed on demand from Settings -> AI. They are never
# built by ./build-manager and must never appear in a source release used here.
readonly MODEL_PACKAGE_PREFIXES=(lordos-ai- lordos-llm- lordos-voice-)

# ---------------------------------------------------------------------------
# Couleurs et journalisation
# ---------------------------------------------------------------------------
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  readonly C_RESET=$'\033[0m'
  readonly C_BOLD=$'\033[1m'
  readonly C_BLUE=$'\033[1;34m'
  readonly C_GREEN=$'\033[1;32m'
  readonly C_YELLOW=$'\033[1;33m'
  readonly C_RED=$'\033[1;31m'
  readonly C_DIM=$'\033[2m'
else
  readonly C_RESET="" C_BOLD="" C_BLUE="" C_GREEN="" C_YELLOW="" C_RED="" C_DIM=""
fi

now_utc() { date -u '+%H:%M:%S UTC'; }
log_step() { printf '\n%s==> [%s] %s%s\n' "$C_BLUE" "$(now_utc)" "$*" "$C_RESET"; }
log_info() { printf '%s   - %s%s\n' "$C_DIM" "$*" "$C_RESET"; }
log_ok()   { printf '%s   OK %s%s\n' "$C_GREEN" "$*" "$C_RESET"; }
log_warn() { printf '%s   ATTENTION %s%s\n' "$C_YELLOW" "$*" "$C_RESET" >&2; }
log_err()  { printf '%s   ERREUR %s%s\n' "$C_RED" "$*" "$C_RESET" >&2; }
die()      { log_err "$*"; exit 1; }

# ---------------------------------------------------------------------------
# Variables configurables
# ---------------------------------------------------------------------------
MODE="soryos"
DRY_RUN=false
ASSUME_YES=false
DEPLOY_GATEWAY=false
SKIP_VERIFY=false
ALLOW_SAME_VERSION=false
RESUME=false
BUILD_MANAGER_ACTION=""
SKIP_BUILD_CHECK=false
SOURCE_RELEASE_TAG=""
LOCAL_RELEASE_TAG=""
MIRROR_TAG=""
TIMEOUT_SECONDS=""
POLL_INTERVAL="${POLL_INTERVAL:-10}"

RUN_ID=""
TMP_DIR=""
LOCK_DIR=""
LOCK_HELD=false
DETECTED_VERSION=""
EXISTING_SAME_VERSION_TAGS=()
PAGES_LOCAL_TAG=""
PAGES_UPSTREAM_BASE_URL=""
LOCAL_ASSET_KEY=""
LOCAL_ASSET_URL=""
WORKFLOW_SUMMARY=()
REUSE_LOCAL_RELEASE=false

# ---------------------------------------------------------------------------
# Nettoyage et verrou
# ---------------------------------------------------------------------------
cleanup() {
  local rc=$?
  trap - EXIT
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
  if [[ "$LOCK_HELD" == true && -n "$LOCK_DIR" && -d "$LOCK_DIR" ]]; then
    rm -rf "$LOCK_DIR"
  fi
  exit "$rc"
}
trap cleanup EXIT

acquire_lock() {
  LOCK_DIR="${TMPDIR:-/tmp}/soryos-apt-publish.$(id -u).lock"
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_DIR/pid"
    LOCK_HELD=true
    return 0
  fi
  local old_pid=""
  [[ -f "$LOCK_DIR/pid" ]] && old_pid="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ -n "$old_pid" ]] && kill -0 "$old_pid" 2>/dev/null; then
    die "Une autre publication est deja en cours (PID $old_pid, verrou $LOCK_DIR)."
  fi
  log_warn "Verrou obsolete detecte, suppression de $LOCK_DIR."
  rm -rf "$LOCK_DIR"
  mkdir "$LOCK_DIR"
  printf '%s\n' "$$" > "$LOCK_DIR/pid"
  LOCK_HELD=true
}

# ---------------------------------------------------------------------------
# Aide
# ---------------------------------------------------------------------------
usage() {
  cat <<EOF
${C_BOLD}$SCRIPT_NAME${C_RESET} - publication automatique vers le depot APT SoryOS

USAGE
  $SCRIPT_NAME [OPTIONS]

MODES
  --mode soryos      (defaut) publie les paquets SoryOS puis met a jour Pages
  --mode mirror      publie un nouveau miroir LordOS puis met a jour Pages
  --mode all         publie un nouveau miroir LordOS ET les paquets SoryOS

OPTIONS
  --source-release TAG   Release source dans $PROJECT_REPO (defaut: derniere soryos-pkgs-*)
  --release-tag TAG      Tag immuable de destination soryos-local-* (defaut: calcule)
  --mirror-tag TAG       Release miroir de base, ou nouveau tag en mode mirror/all
  --pages-upstream-base-url URL
                         Base https des index signes reconstruits par Pages
                         (defaut: https://lordos.org/apt/, index live). Utiliser
                         https://soryos-org.github.io/soryos-apt-pages/ pour
                         reconstruire depuis le snapshot Pages deja publie,
                         identique au miroir immuable.
  --build-manager MODE   Execute ./build-manager packages (sans ISO) avant de publier
                         (MODE: packages, ou alias run|resume)
  --skip-build-check     Ignore le controle ./build-manager packages-status et des six .deb locaux
  --deploy-gateway       Redeploie aussi le Worker Cloudflare apres publication
  --dry-run              Verifie et affiche le plan, sans aucun effet de bord
  --yes                  Ne demande pas de confirmation interactive
  --resume               Reutilise --release-tag s'il existe avec les memes SHA-256 (reprise Pages)
  --allow-same-version   Autorise une nouvelle release locale avec la meme version dpkg
  --skip-verify          Ignore les controles HTTP/GPG post-publication (deconseille)
  --timeout SECONDS      Timeout d'attente par workflow (defaut: 1800, miroir: 25200)
  -h, --help             Affiche cette aide

EXEMPLES
  $SCRIPT_NAME --dry-run
  $SCRIPT_NAME --source-release soryos-pkgs-50460195689-1 --dry-run
  $SCRIPT_NAME --build-manager packages --source-release soryos-pkgs-50460195689-1 --yes
  $SCRIPT_NAME --build-manager run --source-release soryos-pkgs-50460195689-1 --yes
  $SCRIPT_NAME --source-release soryos-pkgs-50460195689-1 --yes
  $SCRIPT_NAME --mode mirror --mirror-tag apt-mirror-2026.12.21-1 --yes --timeout 25200
  $SCRIPT_NAME --deploy-gateway --yes

PAQUETS EXCLUS DU MIROIR
  ${QWEN_PACKAGES[*]}
  Ils restent consommes depuis LordOS (redirection 302 du Worker) et ne sont
  jamais televerses dans $APT_REPO.

MODELES IA (HORS BUILD)
  Les paquets lordos-ai-*, lordos-llm-* et lordos-voice-* ne sont ni construits,
  ni telecharges, ni publies par ce script. Ils s'installent a la demande depuis
  Reglages -> IA. Le build local des paquets coeur suit exactement
  ./build-manager packages (sources, natif, bureau et six .deb coeur, sans ISO).
  Les alias --build-manager run|resume executent aussi ./build-manager packages
  et ne lancent jamais tools/iso/build.sh.

CONTROLE DU BUILD LOCAL
  En mode soryos/all, le script verifie avant publication que
  ./build-manager packages-status affiche les 4 etapes (sources, natif, bureau,
  paquets) a jour, puis que les six .deb coeur de iso/out/ existent, sont des
  paquets Debian valides et ne contiennent aucun paquet de modele IA. Les
  assets signes de la release source restent l'autorite publiee par le
  workflow GitHub. Le script ne construit ni ne publie aucune ISO live et
  n'effectue aucun telechargement de modele ni de paquet. Utiliser
  --build-manager packages pour lancer le build avant ces controles, ou
  --skip-build-check pour les ignorer volontairement.

VARIABLES D'ENVIRONNEMENT
  POLL_INTERVAL   Intervalle de polling des runs en secondes (defaut: 10)
  NO_COLOR        Desactive les couleurs si defini
  TMPDIR          Repertoire temporaire (defaut: /tmp)
EOF
}

# ---------------------------------------------------------------------------
# Arguments
# ---------------------------------------------------------------------------
parse_args() {
  while (($#)); do
    case "$1" in
      --mode)
        [[ $# -ge 2 ]] || die "--mode attend une valeur"
        MODE="$2"; shift 2 ;;
      --source-release)
        [[ $# -ge 2 ]] || die "--source-release attend une valeur"
        SOURCE_RELEASE_TAG="$2"; shift 2 ;;
      --release-tag)
        [[ $# -ge 2 ]] || die "--release-tag attend une valeur"
        LOCAL_RELEASE_TAG="$2"; shift 2 ;;
      --mirror-tag)
        [[ $# -ge 2 ]] || die "--mirror-tag attend une valeur"
        MIRROR_TAG="$2"; shift 2 ;;
      --pages-upstream-base-url)
        [[ $# -ge 2 ]] || die "--pages-upstream-base-url attend une URL https"
        PAGES_UPSTREAM_BASE_URL="$2"; shift 2 ;;
      --build-manager)
        [[ $# -ge 2 ]] || die "--build-manager attend packages, run ou resume"
        BUILD_MANAGER_ACTION="$2"; shift 2 ;;
      --skip-build-check) SKIP_BUILD_CHECK=true; shift ;;
      --timeout)
        [[ $# -ge 2 ]] || die "--timeout attend une valeur"
        TIMEOUT_SECONDS="$2"; shift 2 ;;
      --dry-run) DRY_RUN=true; shift ;;
      --yes) ASSUME_YES=true; shift ;;
      --resume) RESUME=true; shift ;;
      --deploy-gateway) DEPLOY_GATEWAY=true; shift ;;
      --skip-verify) SKIP_VERIFY=true; shift ;;
      --allow-same-version) ALLOW_SAME_VERSION=true; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "Option inconnue: $1 (utilisez --help)" ;;
    esac
  done
  case "$MODE" in
    soryos|mirror|all) ;;
    *) die "--mode doit valoir soryos, mirror ou all (recu: $MODE)" ;;
  esac
  case "$BUILD_MANAGER_ACTION" in
    ""|packages|run|resume) ;;
    *) die "--build-manager doit valoir packages, run ou resume (recu: $BUILD_MANAGER_ACTION)" ;;
  esac
  if [[ -n "$BUILD_MANAGER_ACTION" && "$MODE" == "mirror" ]]; then
    die "--build-manager n'est utilisable qu'avec --mode soryos ou --mode all"
  fi
  if [[ -n "$TIMEOUT_SECONDS" && ! "$TIMEOUT_SECONDS" =~ ^[0-9]+$ ]]; then
    die "--timeout doit etre un entier positif en secondes"
  fi
  if [[ ! "$POLL_INTERVAL" =~ ^[0-9]+$ ]] || (( POLL_INTERVAL < 1 )); then
    die "POLL_INTERVAL doit etre un entier >= 1"
  fi
  if [[ -n "$PAGES_UPSTREAM_BASE_URL" ]]; then
    [[ "$PAGES_UPSTREAM_BASE_URL" == https://* ]] \
      || die "--pages-upstream-base-url doit commencer par https://"
    [[ "$PAGES_UPSTREAM_BASE_URL" != *[[:space:]]* ]] \
      || die "--pages-upstream-base-url ne doit pas contenir d'espace"
    [[ "$PAGES_UPSTREAM_BASE_URL" == */ ]] || PAGES_UPSTREAM_BASE_URL="$PAGES_UPSTREAM_BASE_URL/"
  fi
}

# ---------------------------------------------------------------------------
# Outils et validations
# ---------------------------------------------------------------------------
require_tools() {
  local cmd
  for cmd in gh curl gpg node mktemp sha256sum stat; do
    command -v "$cmd" >/dev/null 2>&1 || die "Outil requis introuvable: $cmd"
  done
}

# ---------------------------------------------------------------------------
# Build local (./build-manager)
# ---------------------------------------------------------------------------
build_manager_cache_root() {
  local key
  [[ -n "${HOME:-}" ]] || die "HOME non defini: impossible de localiser le cache Build Manager"
  key="$(node -e '
    const crypto = require("node:crypto");
    const path = require("node:path");
    const repo = path.resolve(process.argv[1]);
    process.stdout.write(crypto.createHash("sha256").update(repo).digest("hex").slice(0, 16));
  ' "$REPO_ROOT")" || die "Impossible de calculer la cle du cache Build Manager"
  printf '%s\n' "${XDG_CACHE_HOME:-$HOME/.cache}/lordos-build-manager/$key"
}

run_build_manager() {
  local mode="$1"
  local command="packages"
  [[ -x "$REPO_ROOT/build-manager" ]] || die "build-manager introuvable ou non executable: $REPO_ROOT/build-manager"
  log_step "Build local: ./build-manager $command (paquets coeur, sans ISO)"
  if [[ "$mode" != "$command" ]]; then
    log_info "Alias --build-manager $mode: execute ./build-manager $command, jamais l'ISO."
  fi
  log_info "Aucun modele IA n'est construit ni telecharge par ./build-manager."
  log_info "Aucune ISO live n'est construite: tools/iso/build.sh n'est pas appele et aucun QEMU n'est propose."
  if ! (cd "$REPO_ROOT" && ./build-manager "$command"); then
    die "./build-manager $command a echoue. Corrigez la cause puis relancez avec --build-manager packages (ou sans --build-manager apres un build manuel)."
  fi
  log_ok "./build-manager $command termine (paquets coeur prets, sans ISO)"
}

verify_build_manager_status() {
  local status_output fresh
  [[ -x "$REPO_ROOT/build-manager" ]] || die "build-manager introuvable ou non executable: $REPO_ROOT/build-manager"
  log_step "Controle du build local: ./build-manager packages-status"
  if ! status_output="$(cd "$REPO_ROOT" && ./build-manager packages-status 2>&1)"; then
    printf '%s\n' "$status_output" >&2
    die "./build-manager packages-status a echoue"
  fi
  if [[ "$status_output" != *"(4/4 étapes terminées)"* ]]; then
    printf '%s\n' "$status_output" >&2
    die "Build local incomplet ou obsolete: ./build-manager packages-status doit indiquer 4/4 etapes terminees (sources, natif, bureau, paquets). Lancez ./build-manager packages, ou utilisez --build-manager packages."
  fi
  fresh="$(printf '%s\n' "$status_output" | grep -cE '^[1-4]/4[[:space:]].*à jour' || true)"
  if [[ "$fresh" -ne 4 ]]; then
    printf '%s\n' "$status_output" >&2
    die "Build local obsolete: ./build-manager packages-status doit afficher les 4 etapes paquets « à jour » (sources, natif, bureau, paquets; empreintes et sorties validees)."
  fi
  log_ok "Build Manager a jour: 4/4 etapes paquets valides (sources, natif, bureau, paquets)"
}

verify_local_debs() {
  local cache_root out_dir name file pkg arch expected_pkg model checked=0 problems=0
  cache_root="$(build_manager_cache_root)"
  out_dir="$cache_root/iso/out"
  [[ -d "$out_dir" ]] || die "Sortie des paquets coeur du build local introuvable: $out_dir. Lancez ./build-manager packages avant de publier."
  log_step "Verification des .deb du build local (release source $SOURCE_RELEASE_TAG)"
  log_info "Dossier des paquets coeur: $out_dir (aucune ISO construite)"
  while IFS= read -r -d '' model; do
    log_err "Paquet de modele IA interdit dans le build local: $model"
    problems=$((problems + 1))
  done < <(find "$out_dir" -maxdepth 1 -type f -name '*.deb' \( -name 'lordos-ai-*' -o -name 'lordos-llm-*' -o -name 'lordos-voice-*' \) -print0)
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    [[ "$name" == *.deb ]] || continue
    file="$out_dir/$name"
    if [[ ! -f "$file" ]]; then
      log_err "Paquet local absent pour l'asset source $name: $file"
      problems=$((problems + 1))
      continue
    fi
    if [[ ! -s "$file" ]]; then
      log_err "Paquet local vide: $file"
      problems=$((problems + 1))
      continue
    fi
    if ! pkg="$(dpkg-deb -f "$file" Package 2>/dev/null)" || [[ -z "$pkg" ]]; then
      log_err "Paquet Debian invalide ou sans champ Package: $file"
      problems=$((problems + 1))
      continue
    fi
    if ! arch="$(dpkg-deb -f "$file" Architecture 2>/dev/null)" || [[ -z "$arch" ]]; then
      log_err "Paquet Debian invalide ou sans champ Architecture: $file"
      problems=$((problems + 1))
      continue
    fi
    if is_model_package "$pkg"; then
      log_err "Paquet de modele IA interdit dans le build local: $pkg ($file)"
      problems=$((problems + 1))
      continue
    fi
    expected_pkg="${name%%_*}"
    if [[ "$pkg" != "$expected_pkg" ]]; then
      log_err "Nom de paquet inattendu pour $name: $pkg (attendu: $expected_pkg)"
      problems=$((problems + 1))
      continue
    fi
    case "$arch" in
      amd64|arm64|all) ;;
      *) log_err "Architecture inattendue pour $name: $arch"; problems=$((problems + 1)); continue ;;
    esac
    checked=$((checked + 1))
  done < "$TMP_DIR/expected-source-debs.txt"
  if (( problems > 0 )); then
    die "Le build local des paquets coeur est invalide ($problems probleme(s)). Relancez ./build-manager packages ou corrigez les paquets listes."
  fi
  if (( checked != ${#REQUIRED_PACKAGES[@]} )); then
    die "Build local incomplet: $checked paquet(s) coeur valide(s), ${#REQUIRED_PACKAGES[@]} attendus. Relancez ./build-manager packages."
  fi
  log_ok "Build local valide: $checked paquets .deb coeur (aucun modele IA); la release source signee $SOURCE_RELEASE_TAG sera publiee"
}

verify_local_build() {
  verify_build_manager_status
  verify_local_debs
}

validate_safe_tag() {
  local tag="$1" label="$2"
  [[ "$tag" =~ ^[A-Za-z0-9._-]+$ ]] || die "$label contient des caracteres non autorises: $tag"
}

is_model_package() {
  local pkg="$1" prefix
  for prefix in "${MODEL_PACKAGE_PREFIXES[@]}"; do
    [[ "$pkg" == "$prefix"* ]] && return 0
  done
  return 1
}

release_exists() {
  local repo="$1" tag="$2"
  gh release view "$tag" --repo "$repo" >/dev/null 2>&1
}

release_is_draft() {
  local repo="$1" tag="$2"
  gh release view "$tag" --repo "$repo" --json isDraft --jq '.isDraft' 2>/dev/null
}

preflight() {
  log_step "Preflight: outils, authentification GitHub et acces aux depots"
  require_tools
  gh auth status >/dev/null 2>&1 || die "gh n'est pas authentifie. Lancez: gh auth status"
  local repo
  for repo in "$PROJECT_REPO" "$APT_REPO" "$PAGES_REPO"; do
    gh api "repos/$repo" --jq '.full_name' >/dev/null 2>&1 || die "Acces GitHub impossible au depot $repo"
    log_info "Depot accessible: $repo"
  done
  if [[ "$DRY_RUN" == false ]]; then
    if [[ "$MODE" == "soryos" || "$MODE" == "all" ]]; then
      gh api "repos/$APT_REPO/contents/.github/workflows/$WF_PACKAGES?ref=main" >/dev/null 2>&1 || die "Workflow introuvable: $WF_PACKAGES"
    fi
    if [[ "$MODE" == "mirror" || "$MODE" == "all" ]]; then
      gh api "repos/$APT_REPO/contents/.github/workflows/$WF_MIRROR?ref=main" >/dev/null 2>&1 || die "Workflow introuvable: $WF_MIRROR"
    fi
    gh api "repos/$PAGES_REPO/contents/.github/workflows/$WF_PAGES?ref=main" >/dev/null 2>&1 || die "Workflow introuvable: $WF_PAGES"
    if [[ "$DEPLOY_GATEWAY" == true ]]; then
      gh api "repos/$APT_REPO/contents/.github/workflows/$WF_GATEWAY?ref=main" >/dev/null 2>&1 || die "Workflow introuvable: $WF_GATEWAY"
    fi
  fi
  log_ok "Preflight OK"
}

# ---------------------------------------------------------------------------
# Resolution des releases et tags
# ---------------------------------------------------------------------------
resolve_source_release() {
  log_step "Resolution de la release source SoryOS"
  if [[ -z "$SOURCE_RELEASE_TAG" ]]; then
    SOURCE_RELEASE_TAG="$(gh release list --repo "$PROJECT_REPO" --limit 100 \
      --json tagName,isDraft,isPrerelease,publishedAt \
      --jq '[.[] | select((.isDraft|not) and (.isPrerelease|not) and (.tagName|startswith("soryos-pkgs-")))] | sort_by(.publishedAt) | reverse | .[0].tagName // empty')"
    [[ -n "$SOURCE_RELEASE_TAG" ]] || die "Aucune release soryos-pkgs-* publiee dans $PROJECT_REPO"
    log_info "Derniere release source detectee: $SOURCE_RELEASE_TAG"
  fi
  [[ "$SOURCE_RELEASE_TAG" =~ ^soryos-pkgs-[A-Za-z0-9._-]+$ ]] || die "Tag source invalide (attendu soryos-pkgs-*): $SOURCE_RELEASE_TAG"
  validate_safe_tag "$SOURCE_RELEASE_TAG" "Le tag source"
  local draft
  draft="$(release_is_draft "$PROJECT_REPO" "$SOURCE_RELEASE_TAG")" || die "Release source introuvable: $SOURCE_RELEASE_TAG"
  [[ "$draft" == "false" ]] || die "La release source $SOURCE_RELEASE_TAG est encore un brouillon"

  gh api "repos/$PROJECT_REPO/releases/tags/$SOURCE_RELEASE_TAG" \
    --jq '.assets[] | [.name, (.digest // ""), (.size|tostring)] | @tsv' \
    > "$TMP_DIR/source-assets.tsv"
  cut -f1 "$TMP_DIR/source-assets.tsv" > "$TMP_DIR/source-assets.txt"
  [[ -s "$TMP_DIR/source-assets.txt" ]] || die "La release source $SOURCE_RELEASE_TAG ne contient aucun asset"

  local -A seen=()
  local -A present_packages=()
  local name pkg ver arch key found=false
  DETECTED_VERSION=""
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    if [[ "$name" != *.deb ]]; then
      log_info "Asset non-.deb ignore: $name"
      continue
    fi
    [[ "$name" =~ ^([^_]+)_([^_]+)_(amd64|arm64|all)\.deb$ ]] || die "Nom de paquet inattendu dans la release source: $name"
    pkg="${BASH_REMATCH[1]}"
    ver="${BASH_REMATCH[2]}"
    arch="${BASH_REMATCH[3]}"
    if is_model_package "$pkg"; then
      die "Paquet modele interdit dans la release source: $pkg ($name). Les modeles s'installent depuis Reglages -> IA, pas pendant le build (./build-manager ne les construit pas)."
    fi
    found=false
    for required in "${REQUIRED_PACKAGES[@]}"; do
      [[ "$pkg" == "$required" ]] && found=true && break
    done
    [[ "$found" == true ]] || die "Paquet non autorise dans la release source: $pkg ($name)"
    key="$pkg:$arch"
    [[ -z "${seen[$key]:-}" ]] || die "Doublon de paquet/architecture dans la release source: $key"
    seen[$key]=1
    present_packages[$pkg]=1
    if [[ "$pkg" == "lordos" ]]; then
      if [[ -n "$DETECTED_VERSION" && "$DETECTED_VERSION" != "$ver" ]]; then
        die "Versions lordos incoherentes dans la release source: $DETECTED_VERSION != $ver"
      fi
      DETECTED_VERSION="$ver"
    fi
  done < "$TMP_DIR/source-assets.txt"

  [[ -n "$DETECTED_VERSION" ]] || die "Impossible de determiner la version depuis l'asset lordos_*_*.deb"
  for required in "${REQUIRED_PACKAGES[@]}"; do
    [[ -n "${present_packages[$required]:-}" ]] || die "Paquet requis absent de la release source: $required"
  done
  grep '\.deb$' "$TMP_DIR/source-assets.txt" > "$TMP_DIR/expected-source-debs.txt"
  log_ok "Release source valide: $SOURCE_RELEASE_TAG (version $DETECTED_VERSION, ${#present_packages[@]} paquets, ${#seen[@]} artefacts)"
}

resolve_local_release_tag() {
  log_step "Resolution du tag de release APT soryos-local-*"
  gh release list --repo "$APT_REPO" --limit 200 --json tagName --jq '.[].tagName' > "$TMP_DIR/apt-release-tags.txt"
  if [[ -n "$LOCAL_RELEASE_TAG" ]]; then
    [[ "$LOCAL_RELEASE_TAG" =~ ^soryos-local-[A-Za-z0-9._-]+$ ]] || die "Tag local invalide (attendu soryos-local-*): $LOCAL_RELEASE_TAG"
    validate_safe_tag "$LOCAL_RELEASE_TAG" "Le tag local"
    if grep -qxF "$LOCAL_RELEASE_TAG" "$TMP_DIR/apt-release-tags.txt"; then
      if [[ "$RESUME" != true ]]; then
        die "La release $LOCAL_RELEASE_TAG existe deja dans $APT_REPO (les releases sont immuables; utilisez --resume pour la reutiliser apres controle)"
      fi
      local draft existing_digests expected_digests
      draft="$(release_is_draft "$APT_REPO" "$LOCAL_RELEASE_TAG")"
      [[ "$draft" == "false" ]] || die "Impossible de reprendre un brouillon $LOCAL_RELEASE_TAG via ce script (release non publiee)"
      gh api "repos/$APT_REPO/releases/tags/$LOCAL_RELEASE_TAG" \
        --jq '.assets[] | select(.name|endswith(".deb")) | [.name, (.digest // "")] | @tsv' \
        | sort > "$TMP_DIR/existing-digests.tsv"
      awk -F'\t' '$1 ~ /\.deb$/ { print $1 "\t" $2 }' "$TMP_DIR/source-assets.tsv" \
        | sort > "$TMP_DIR/source-digests.tsv"
      existing_digests="$(cat "$TMP_DIR/existing-digests.tsv")"
      expected_digests="$(cat "$TMP_DIR/source-digests.tsv")"
      if [[ "$existing_digests" != "$expected_digests" ]]; then
        log_err "Contenu de $LOCAL_RELEASE_TAG different de la source $SOURCE_RELEASE_TAG"
        diff -u <(printf '%s\n' "$expected_digests") <(printf '%s\n' "$existing_digests") >&2 || true
        die "Reprise refusee: les SHA-256 des paquets ne correspondent pas"
      fi
      REUSE_LOCAL_RELEASE=true
      log_ok "Reprise autorisee: $LOCAL_RELEASE_TAG contient exactement les SHA-256 de $SOURCE_RELEASE_TAG"
    fi
  else
    [[ "$DETECTED_VERSION" =~ ^[A-Za-z0-9._-]+$ ]] || die "Version dpkg non compatible avec un tag GitHub ($DETECTED_VERSION); fournissez --release-tag"
    local prefix="soryos-local-${DETECTED_VERSION}-"
    local max=0 tag suffix
    while IFS= read -r tag; do
      [[ -n "$tag" ]] || continue
      if [[ "$tag" == "$prefix"* ]]; then
        suffix="${tag#"$prefix"}"
        if [[ "$suffix" =~ ^[0-9]+$ ]] && (( suffix > max )); then
          max="$suffix"
        fi
      fi
    done < "$TMP_DIR/apt-release-tags.txt"
    LOCAL_RELEASE_TAG="${prefix}$((max + 1))"
    log_info "Tag calcule automatiquement: $LOCAL_RELEASE_TAG"
  fi

  EXISTING_SAME_VERSION_TAGS=()
  local tag
  while IFS= read -r tag; do
    [[ -n "$tag" ]] || continue
    if [[ "$tag" != "$LOCAL_RELEASE_TAG" && "$tag" == "soryos-local-${DETECTED_VERSION}-"* ]]; then
      EXISTING_SAME_VERSION_TAGS+=("$tag")
    fi
  done < "$TMP_DIR/apt-release-tags.txt"
  if ((${#EXISTING_SAME_VERSION_TAGS[@]} > 0)); then
    log_warn "La version dpkg $DETECTED_VERSION existe deja dans: ${EXISTING_SAME_VERSION_TAGS[*]}"
    log_warn "L'ancienne release restera intacte, mais l'index pointera vers le nouvel asset pour cette meme version."
  fi
  log_ok "Release APT cible: $LOCAL_RELEASE_TAG"
}

find_latest_local_release() {
  gh release list --repo "$APT_REPO" --limit 200 \
    --json tagName,isDraft,isPrerelease,publishedAt \
    --jq '[.[] | select((.isDraft|not) and (.isPrerelease|not) and (.tagName|startswith("soryos-local-")))] | sort_by(.publishedAt) | .[-1].tagName // empty' 2>/dev/null || true
}

next_today_mirror_tag() {
  local day tag n=1
  day="$(date -u '+%Y.%m.%d')"
  while true; do
    tag="apt-mirror-${day}-${n}"
    if ! release_exists "$APT_REPO" "$tag"; then
      printf '%s\n' "$tag"
      return 0
    fi
    n=$((n + 1))
  done
}

resolve_mirror_tag() {
  log_step "Resolution de la release miroir"
  if [[ "$MODE" == "soryos" ]]; then
    MIRROR_TAG="${MIRROR_TAG:-$DEFAULT_MIRROR_TAG}"
    [[ "$MIRROR_TAG" =~ ^apt-mirror-[A-Za-z0-9._-]+$ ]] || die "Tag miroir invalide: $MIRROR_TAG"
    validate_safe_tag "$MIRROR_TAG" "Le tag miroir"
    local draft
    draft="$(release_is_draft "$APT_REPO" "$MIRROR_TAG")" || die "Release miroir de base introuvable: $MIRROR_TAG"
    [[ "$draft" == "false" ]] || die "La release miroir de base $MIRROR_TAG est un brouillon"
    log_ok "Miroir de base existant: $MIRROR_TAG"
    return 0
  fi

  if [[ -z "$MIRROR_TAG" ]]; then
    MIRROR_TAG="$(next_today_mirror_tag)"
    log_info "Nouveau tag miroir calcule: $MIRROR_TAG"
  fi
  [[ "$MIRROR_TAG" =~ ^apt-mirror-[A-Za-z0-9._-]+$ ]] || die "Tag miroir invalide (attendu apt-mirror-*): $MIRROR_TAG"
  validate_safe_tag "$MIRROR_TAG" "Le tag miroir"
  if release_exists "$APT_REPO" "$MIRROR_TAG"; then
    local draft
    draft="$(release_is_draft "$APT_REPO" "$MIRROR_TAG")"
    if [[ "$draft" != "true" ]]; then
      die "La release miroir $MIRROR_TAG existe deja et est publiee (immuable)"
    fi
    log_warn "Un brouillon $MIRROR_TAG existe deja: le workflow va reprendre/apres verification."
  fi
  log_ok "Nouveau miroir cible: $MIRROR_TAG"
}

# ---------------------------------------------------------------------------
# Affichage du plan
# ---------------------------------------------------------------------------
show_plan() {
  local timeout_pkg timeout_pages timeout_mirror timeout_gateway
  timeout_pkg="${TIMEOUT_SECONDS:-1800}"
  timeout_pages="${TIMEOUT_SECONDS:-1800}"
  timeout_gateway="${TIMEOUT_SECONDS:-1800}"
  timeout_mirror="${TIMEOUT_SECONDS:-25200}"

  local total_steps=1
  [[ "$MODE" == "soryos" || "$MODE" == "all" ]] && total_steps=$((total_steps + 1))
  [[ "$MODE" == "mirror" || "$MODE" == "all" ]] && total_steps=$((total_steps + 1))
  [[ "$DEPLOY_GATEWAY" == true ]] && total_steps=$((total_steps + 1))
  local step=1

  printf '\n%s%s=====================================================================%s\n' "$C_BOLD" "$C_BLUE" "$C_RESET"
  printf '%s%s  PLAN DE PUBLICATION SORYOS APT%s\n' "$C_BOLD" "$C_BLUE" "$C_RESET"
  printf '%s%s=====================================================================%s\n' "$C_BOLD" "$C_BLUE" "$C_RESET"
  printf '  %-26s %s\n' "Mode" "$MODE"
  printf '  %-26s %s\n' "Dry-run" "$DRY_RUN"
  if [[ "$MODE" == "soryos" || "$MODE" == "all" ]]; then
    printf '  %-26s %s\n' "Release source SoryOS" "$SOURCE_RELEASE_TAG"
    printf '  %-26s %s\n' "Version dpkg detectee" "$DETECTED_VERSION"
    printf '  %-26s %s\n' "Nouvelle release APT" "$LOCAL_RELEASE_TAG"
    printf '  %-26s %s\n' "Reprise release existante" "$REUSE_LOCAL_RELEASE"
    if [[ -n "$BUILD_MANAGER_ACTION" ]]; then
      printf '  %-26s %s\n' "Build local avant" "./build-manager packages (sans ISO; demande: $BUILD_MANAGER_ACTION)"
    else
      printf '  %-26s %s\n' "Build local avant" "non execute (--build-manager packages pour le lancer)"
    fi
    if [[ "$SKIP_BUILD_CHECK" == true ]]; then
      printf '  %-26s %s\n' "Controle build local" "desactive (--skip-build-check)"
    else
      printf '  %-26s %s\n' "Controle build local" "packages-status 4/4 + six .deb coeur valides (aucun modele IA)"
    fi
    printf '  %-26s %s\n' "ISO live" "jamais construite ni publiee par ce script"
  fi
  printf '  %-26s %s\n' "Release miroir" "$MIRROR_TAG"
  printf '  %-26s %s\n' "Source index Pages" "${PAGES_UPSTREAM_BASE_URL:-https://lordos.org/apt/ (live)}"
  printf '  %-26s %s\n' "Paquets Qwen (LordOS)" "${QWEN_PACKAGES[*]}"
  printf '  %-26s %s\n' "Deploiement Worker" "$DEPLOY_GATEWAY"
  printf '  %-26s %s\n' "Verification post-run" "$([[ "$SKIP_VERIFY" == true ]] && echo desactivee || echo activee)"
  printf '\n%sEtapes prevues:%s\n' "$C_BOLD" "$C_RESET"

  if [[ "$MODE" == "soryos" || "$MODE" == "all" ]] && [[ "$REUSE_LOCAL_RELEASE" != true ]]; then
    printf '  [%d/%d] %s -> %s\n' "$step" "$total_steps" \
      "Publier $WF_PACKAGES ($SOURCE_RELEASE_TAG -> $LOCAL_RELEASE_TAG)" "$APT_REPO"
    step=$((step + 1))
  elif [[ "$MODE" == "soryos" || "$MODE" == "all" ]]; then
    printf '  [%d/%d] %s\n' "$step" "$total_steps" \
      "Reutiliser la release existante $LOCAL_RELEASE_TAG (SHA-256 verifies) — etape paquets sautee"
    step=$((step + 1))
  fi
  if [[ "$MODE" == "mirror" || "$MODE" == "all" ]]; then
    printf '  [%d/%d] %s\n' "$step" "$total_steps" \
      "Publier le miroir LordOS $MIRROR_TAG ($WF_MIRROR, ~13.8 Gio, plusieurs heures)"
    step=$((step + 1))
  fi
  printf '  [%d/%d] %s -> %s%s\n' "$step" "$total_steps" \
    "Mettre a jour et signer les metadonnees + deployer GitHub Pages ($WF_PAGES)" "$PAGES_REPO" \
    "${PAGES_LOCAL_TAG:+ (local=$PAGES_LOCAL_TAG)}"
  step=$((step + 1))
  if [[ "$DEPLOY_GATEWAY" == true ]]; then
    printf '  [%d/%d] %s -> %s\n' "$step" "$total_steps" \
      "Tester et deployer le Worker Cloudflare ($WF_GATEWAY)" "$APT_REPO"
  fi
  printf '\n%sNotes:%s\n' "$C_BOLD" "$C_RESET"
  printf '  - %s ne sont jamais miroites ni uploades.\n' "${QWEN_PACKAGES[*]}"
  printf '  - Le Worker redirige ces deux paquets vers %s (302).\n' "https://lordos.org/apt/"
  printf '  - Les releases GitHub sont immuables : aucun tag existant n est ecrase.\n'
  printf '  - Aucun secret/jeton n est lu ni affiche par ce script.\n'
  if ((${#EXISTING_SAME_VERSION_TAGS[@]} > 0)) && [[ "$ALLOW_SAME_VERSION" != true ]]; then
    printf '%s  - ATTENTION: version %s deja publiee dans %s ; ajoutez --allow-same-version pour autoriser.%s\n' \
      "$C_YELLOW" "$DETECTED_VERSION" "${EXISTING_SAME_VERSION_TAGS[*]}" "$C_RESET"
  fi
  printf '\n  Timeouts: paquets=%ss pages=%ss miroir=%ss gateway=%ss\n' \
    "$timeout_pkg" "$timeout_pages" "$timeout_mirror" "$timeout_gateway"
  if [[ "$DRY_RUN" == true ]]; then
    printf '\n%s[DRY-RUN] Aucun workflow declenche, aucune modification effectuee.%s\n' "$C_GREEN" "$C_RESET"
  fi
}

confirm_run() {
  [[ "$ASSUME_YES" == true ]] && return 0
  if [[ ! -t 0 ]]; then
    die "Confirmation impossible en mode non interactif; utilisez --yes"
  fi
  local answer
  printf '\nConfirmer la publication ? Tapez "oui" pour continuer: '
  read -r answer
  [[ "${answer,,}" =~ ^(oui|o|yes|y)$ ]] || die "Publication annulee par l'utilisateur."
}

# ---------------------------------------------------------------------------
# Pilotage des workflows GitHub Actions
# ---------------------------------------------------------------------------
dispatch_workflow() {
  local repo="$1" workflow="$2"; shift 2
  local before_id run_id="" i url
  before_id="$(gh run list --repo "$repo" --workflow "$workflow" --limit 1 --json databaseId --jq '.[0].databaseId // 0')"
  [[ "$before_id" =~ ^[0-9]+$ ]] || before_id=0
  log_info "Declenchement de $workflow sur $repo (ref main)..."
  gh workflow run "$workflow" --repo "$repo" --ref main "$@" >/dev/null
  for ((i = 1; i <= 45; i++)); do
    run_id="$(gh run list --repo "$repo" --workflow "$workflow" --limit 20 --json databaseId \
      --jq "[.[] | select(.databaseId > $before_id)] | sort_by(.databaseId) | .[-1].databaseId // empty")"
    [[ -n "$run_id" ]] && break
    sleep 2
  done
  [[ -n "$run_id" ]] || die "Le run $workflow n'apparait pas dans $repo (dispatch effectue mais run introuvable)"
  RUN_ID="$run_id"
  url="$(gh run view "$RUN_ID" --repo "$repo" --json url --jq '.url' 2>/dev/null || true)"
  log_ok "Run #$RUN_ID lance${url:+: $url}"
  WORKFLOW_SUMMARY+=("$workflow | run #$RUN_ID | ${url:-n/a}")
}

wait_for_run() {
  local repo="$1" run_id="$2" timeout="$3" label="$4"
  local start now elapsed status conclusion url line failed=false
  start="$(date +%s)"
  log_info "Attente de $label (run #$run_id, timeout ${timeout}s)..."
  while true; do
    line="$(gh run view "$run_id" --repo "$repo" --json status,conclusion,url --jq '[.status, (.conclusion // ""), .url] | @tsv')"
    IFS=$'\t' read -r status conclusion url <<< "$line"
    if [[ "$status" == "completed" ]]; then
      if [[ "$conclusion" == "success" ]]; then
        log_ok "$label termine avec succes: $url"
        return 0
      fi
      log_err "$label echoue (conclusion=$conclusion): $url"
      log_info "Consultez les journaux: gh run view $run_id --repo $repo --log-failed"
      failed=true
      break
    fi
    now="$(date +%s)"
    elapsed=$((now - start))
    if (( timeout > 0 && elapsed > timeout )); then
      log_err "$label toujours en cours apres ${timeout}s: $url"
      die "Timeout d'attente pour $label (run #$run_id)"
    fi
    sleep "$POLL_INTERVAL"
  done
  [[ "$failed" == false ]] || die "$label a echoue"
}

# ---------------------------------------------------------------------------
# Verification post-publication
# ---------------------------------------------------------------------------
verify_release_published() {
  local repo="$1" tag="$2" expected_file="${3:-}" label="$4"
  local draft count url name missing=0
  draft="$(release_is_draft "$repo" "$tag")" || die "Release introuvable apres publication: $repo@$tag"
  [[ "$draft" == "false" ]] || die "La release $repo@$tag est restee en brouillon"
  read -r count url < <(gh release view "$tag" --repo "$repo" --json assets,url --jq '[(.assets|length), .url] | @tsv')
  (( count > 0 )) || die "La release $repo@$tag ne contient aucun asset"
  if [[ -n "$expected_file" && -f "$expected_file" ]]; then
    gh release view "$tag" --repo "$repo" --json assets --jq '.assets[].name' | sort > "$TMP_DIR/published-assets.txt"
    sort "$expected_file" > "$TMP_DIR/expected-assets.txt"
    if ! diff -u "$TMP_DIR/expected-assets.txt" "$TMP_DIR/published-assets.txt" >/dev/null 2>&1; then
      diff -u "$TMP_DIR/expected-assets.txt" "$TMP_DIR/published-assets.txt" >&2 || true
      die "Les assets publies different des assets sources pour $tag"
    fi
  fi
  log_ok "$label publiee: $url ($count assets)"
}

verify_publication() {
  local expected_local_tag="$1" mirror_tag="$2"
  if [[ "$SKIP_VERIFY" == true ]]; then
    log_warn "Verification post-publication ignoree (--skip-verify)"
    return 0
  fi
  log_step "Verification post-publication (Pages, signature GPG, asset-map, Worker)"
  local vdir="$TMP_DIR/verify"
  local map_result=""
  mkdir -p "$vdir/gnupg"
  chmod 700 "$vdir/gnupg"

  curl -fsSL --retry 3 --connect-timeout 15 --max-time 60 \
    -o "$vdir/keyring.gpg" \
    "$PAGES_BASE_URL/keyrings/soryos-archive-keyring.gpg" \
    || die "Impossible de telecharger le keyring SoryOS depuis Pages"

  local attempt file_url
  local pages_ok=false
  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    if curl -fsSL --connect-timeout 15 --max-time 60 -H 'Cache-Control: no-cache' \
      -o "$vdir/asset-map.json" \
      "$PAGES_BASE_URL/asset-map.json?cb=$(date +%s)" 2>/dev/null; then
      if map_result="$(node - "$vdir/asset-map.json" "$expected_local_tag" "$mirror_tag" <<'NODE'
const fs = require('fs');
const [mapPath, localTag, mirrorTag] = process.argv.slice(2);
const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
const qwen = ['lordos-llm-qwen3-1.7b', 'lordos-llm-qwen3-4b'];
const assets = map.assets || {};
if (!Array.isArray(map.excludedPackages)) throw new Error('excludedPackages absent');
for (const name of qwen) {
  if (!map.excludedPackages.includes(name)) throw new Error(`paquet exclu manquant: ${name}`);
  for (const key of Object.keys(assets)) {
    if (key.split('/').some((part) => part === name || part.startsWith(`${name}_`))) {
      throw new Error(`paquet exclu present dans asset-map: ${key}`);
    }
  }
}
if (map.packageFileCount !== Object.keys(assets).length) throw new Error('packageFileCount incoherent');
for (const [key, url] of Object.entries(assets)) {
  if (!/^https:\/\/github\.com\/SoryOS-org\/soryos-apt\/releases\/download\/[^/]+\/.+/.test(url)) {
    throw new Error(`URL d asset invalide pour ${key}: ${url}`);
  }
}
if (mirrorTag && map.releaseTag !== mirrorTag) throw new Error(`releaseTag ${map.releaseTag} != ${mirrorTag}`);
if (localTag) {
  const localEntries = Object.entries(assets).filter(([, url]) => url.includes(`/releases/download/${localTag}/`));
  if (localEntries.length === 0) throw new Error(`aucune entree asset-map ne pointe vers ${localTag}`);
  process.stdout.write(`${localEntries[0][0]}\t${localEntries[0][1]}\n`);
} else {
  process.stdout.write('\n');
}
NODE
      )"; then
        pages_ok=true
        break
      fi
    fi
    sleep 6
  done
  [[ "$pages_ok" == true ]] || die "asset-map.json ne reflete pas encore la publication $expected_local_tag / $mirror_tag"
  IFS=$'\t' read -r LOCAL_ASSET_KEY LOCAL_ASSET_URL <<< "$map_result"
  log_ok "asset-map.json valide (miroir=$mirror_tag, local=${expected_local_tag:-aucun}, Qwen exclus)"
  if [[ -n "$LOCAL_ASSET_URL" ]]; then
    log_info "Exemple de paquet SoryOS indexe: $LOCAL_ASSET_KEY -> $LOCAL_ASSET_URL"
  fi

  curl -fsSL --retry 3 --connect-timeout 15 --max-time 60 \
    -o "$vdir/InRelease" "$PAGES_BASE_URL/dists/soryos-stable/InRelease?cb=$(date +%s)" \
    || die "Impossible de telecharger dists/soryos-stable/InRelease depuis Pages"
  curl -fsSL --retry 3 --connect-timeout 15 --max-time 60 \
    -o "$vdir/Release.gpg" "$PAGES_BASE_URL/dists/soryos-stable/Release.gpg?cb=$(date +%s)" \
    || die "Impossible de telecharger dists/soryos-stable/Release.gpg depuis Pages"
  curl -fsSL --retry 3 --connect-timeout 15 --max-time 60 \
    -o "$vdir/Release" "$PAGES_BASE_URL/dists/soryos-stable/Release?cb=$(date +%s)" \
    || die "Impossible de telecharger dists/soryos-stable/Release depuis Pages"

  gpg --batch --quiet --homedir "$vdir/gnupg" --no-default-keyring \
    --keyring "$vdir/keyring.gpg" --verify "$vdir/InRelease" \
    >/dev/null 2>"$vdir/gpg-inrelease.log" \
    || { cat "$vdir/gpg-inrelease.log" >&2; die "Signature GPG invalide pour soryos-stable/InRelease"; }
  gpg --batch --quiet --homedir "$vdir/gnupg" --no-default-keyring \
    --keyring "$vdir/keyring.gpg" --verify "$vdir/Release.gpg" "$vdir/Release" \
    >/dev/null 2>"$vdir/gpg-release.log" \
    || { cat "$vdir/gpg-release.log" >&2; die "Signature GPG invalide pour soryos-stable/Release"; }
  log_ok "Signatures GPG Pages valides avec le keyring SoryOS publie"

  curl -fsSL --retry 3 --connect-timeout 15 --max-time 60 \
    -o "$vdir/worker-InRelease" "$WORKER_BASE_URL/dists/soryos-stable/InRelease" \
    || die "Impossible de recuperer soryos-stable/InRelease via le Worker"
  gpg --batch --quiet --homedir "$vdir/gnupg" --no-default-keyring \
    --keyring "$vdir/keyring.gpg" --verify "$vdir/worker-InRelease" \
    >/dev/null 2>"$vdir/gpg-worker.log" \
    || { cat "$vdir/gpg-worker.log" >&2; die "Signature GPG invalide pour InRelease servi par le Worker"; }
  log_ok "InRelease servi par le Worker Cloudflare est valide"

  local code redirect qwen_path
  qwen_path="pool/main/l/${QWEN_PACKAGES[0]}/${QWEN_PACKAGES[0]}_verification_amd64.deb"
  IFS=$'\t' read -r code redirect < <(curl -sS -m 20 -o /dev/null -w '%{http_code}\t%{redirect_url}' "$WORKER_BASE_URL/$qwen_path") || true
  if [[ "$code" != "302" || "$redirect" != "https://lordos.org/apt/pool/"* ]]; then
    die "Le Worker ne redirige pas ${QWEN_PACKAGES[0]} vers LordOS (code=$code, location=$redirect)"
  fi
  log_ok "Exception Qwen verifiee: ${QWEN_PACKAGES[0]} -> LordOS (302), jamais miroite"

  if [[ -n "$LOCAL_ASSET_KEY" ]]; then
    IFS=$'\t' read -r code redirect < <(curl -sS -m 30 -o /dev/null -w '%{http_code}\t%{redirect_url}' "$WORKER_BASE_URL/$LOCAL_ASSET_KEY") || true
    if [[ "$code" != "302" || "$redirect" != "$LOCAL_ASSET_URL" ]]; then
      die "Le Worker ne redirige pas $LOCAL_ASSET_KEY vers $LOCAL_ASSET_URL (code=$code, location=$redirect)"
    fi
    log_ok "Paquet SoryOS accessible via le Worker (redirection 302 vers GitHub Release)"
  fi
}

# ---------------------------------------------------------------------------
# Execution
# ---------------------------------------------------------------------------
run_step_packages() {
  local timeout="${TIMEOUT_SECONDS:-1800}"
  log_step "Etape 1: publication des paquets SoryOS dans $APT_REPO"
  dispatch_workflow "$APT_REPO" "$WF_PACKAGES" \
    -f "source_release_tag=$SOURCE_RELEASE_TAG" \
    -f "release_tag=$LOCAL_RELEASE_TAG"
  wait_for_run "$APT_REPO" "$RUN_ID" "$timeout" "Publication des paquets SoryOS"
  verify_release_published "$APT_REPO" "$LOCAL_RELEASE_TAG" "$TMP_DIR/expected-source-debs.txt" "Release $LOCAL_RELEASE_TAG"
}

run_step_mirror() {
  local timeout="${TIMEOUT_SECONDS:-25200}"
  log_step "Etape miroir: publication du miroir LordOS $MIRROR_TAG (peut durer plusieurs heures)"
  dispatch_workflow "$APT_REPO" "$WF_MIRROR" -f "release_tag=$MIRROR_TAG"
  wait_for_run "$APT_REPO" "$RUN_ID" "$timeout" "Publication du miroir LordOS"
  verify_release_published "$APT_REPO" "$MIRROR_TAG" "" "Release miroir $MIRROR_TAG"
}

run_step_pages() {
  local timeout="${TIMEOUT_SECONDS:-1800}"
  log_step "Mise a jour des metadonnees APT signees et deploiement GitHub Pages"
  local -a args=(-f "release_tag=$MIRROR_TAG")
  if [[ -n "$PAGES_LOCAL_TAG" ]]; then
    args+=(-f "package_release_tag=$PAGES_LOCAL_TAG")
  fi
  if [[ -n "$PAGES_UPSTREAM_BASE_URL" ]]; then
    args+=(-f "upstream_base_url=$PAGES_UPSTREAM_BASE_URL")
  fi
  dispatch_workflow "$PAGES_REPO" "$WF_PAGES" "${args[@]}"
  wait_for_run "$PAGES_REPO" "$RUN_ID" "$timeout" "Deploiement Pages"
  verify_publication "$PAGES_LOCAL_TAG" "$MIRROR_TAG"
}

run_step_gateway() {
  local timeout="${TIMEOUT_SECONDS:-1800}"
  log_step "Test et deploiement du Worker Cloudflare"
  dispatch_workflow "$APT_REPO" "$WF_GATEWAY"
  wait_for_run "$APT_REPO" "$RUN_ID" "$timeout" "Deploiement du Worker Cloudflare"
}

print_summary() {
  printf '\n%s%s=====================================================================%s\n' "$C_BOLD" "$C_GREEN" "$C_RESET"
  printf '%s%s  PUBLICATION TERMINEE%s\n' "$C_BOLD" "$C_GREEN" "$C_RESET"
  printf '%s%s=====================================================================%s\n' "$C_BOLD" "$C_GREEN" "$C_RESET"
  printf '  %-26s %s\n' "Mode" "$MODE"
  if [[ -n "$LOCAL_RELEASE_TAG" ]]; then
    printf '  %-26s %s\n' "Release paquets" "https://github.com/$APT_REPO/releases/tag/$LOCAL_RELEASE_TAG"
  fi
  printf '  %-26s %s\n' "Miroir" "https://github.com/$APT_REPO/releases/tag/$MIRROR_TAG"
  printf '  %-26s %s\n' "Site/metadonnees Pages" "$PAGES_BASE_URL/"
  printf '  %-26s %s\n' "Gateway APT" "$WORKER_BASE_URL/"
  printf '  %-26s %s\n' "Paquets LordOS exclus" "${QWEN_PACKAGES[*]}"
  if ((${#WORKFLOW_SUMMARY[@]} > 0)); then
    printf '\n  Workflows:\n'
    local row
    for row in "${WORKFLOW_SUMMARY[@]}"; do
      printf '    - %s\n' "$row"
    done
  fi
  printf '\n'
}

main() {
  parse_args "$@"
  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/soryos-apt-publish.XXXXXX")"

  preflight

  if [[ "$MODE" == "soryos" || "$MODE" == "all" ]]; then
    resolve_source_release
    resolve_local_release_tag
    resolve_mirror_tag
    PAGES_LOCAL_TAG="$LOCAL_RELEASE_TAG"
  else
    resolve_mirror_tag
    PAGES_LOCAL_TAG="$(find_latest_local_release)"
    if [[ -n "$PAGES_LOCAL_TAG" ]]; then
      log_info "Derniere release soryos-local-* existante pour Pages: $PAGES_LOCAL_TAG"
    fi
  fi

  show_plan

  local has_local_packages=false
  if [[ "$MODE" == "soryos" || "$MODE" == "all" ]]; then
    has_local_packages=true
  fi

  if [[ "$DRY_RUN" == true ]]; then
    if [[ "$has_local_packages" == true ]]; then
      if [[ -n "$BUILD_MANAGER_ACTION" ]]; then
        log_info "[DRY-RUN] ./build-manager packages (sans ISO) serait execute avant le controle local et la publication."
      elif [[ "$SKIP_BUILD_CHECK" != true ]]; then
        log_step "[DRY-RUN] Controle du build local (lecture seule)"
        if ! ( verify_local_build ); then
          log_warn "[DRY-RUN] Build local non conforme: une publication reelle serait refusee tant que ./build-manager packages n'a pas ete execute (ou utilisez --skip-build-check)."
        fi
      fi
    fi
    exit 0
  fi
  if ((${#EXISTING_SAME_VERSION_TAGS[@]} > 0)) && [[ "$ALLOW_SAME_VERSION" != true ]]; then
    die "Version $DETECTED_VERSION deja publiee dans ${EXISTING_SAME_VERSION_TAGS[*]}. Relancez avec --allow-same-version si c'est volontaire."
  fi

  confirm_run
  acquire_lock

  if [[ "$has_local_packages" == true ]]; then
    if [[ -n "$BUILD_MANAGER_ACTION" ]]; then
      run_build_manager "$BUILD_MANAGER_ACTION"
    fi
    if [[ "$SKIP_BUILD_CHECK" == true ]]; then
      log_warn "Controle du build local ignore (--skip-build-check)"
    else
      verify_local_build
    fi
  fi

  if [[ "$MODE" == "soryos" || "$MODE" == "all" ]] && [[ "$REUSE_LOCAL_RELEASE" != true ]]; then
    run_step_packages
  fi
  if [[ "$MODE" == "mirror" || "$MODE" == "all" ]]; then
    run_step_mirror
  fi
  run_step_pages
  if [[ "$DEPLOY_GATEWAY" == true ]]; then
    run_step_gateway
  fi
  print_summary
}

main "$@"
