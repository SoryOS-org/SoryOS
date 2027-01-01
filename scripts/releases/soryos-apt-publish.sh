#!/usr/bin/env bash
# Build the seven SoryOS Debian packages and publish them through SoryOS APT.
set -Eeuo pipefail

readonly SORYOS_REPO="SoryOS-org/SoryOS"
readonly APT_REPO="SoryOS-org/soryos-apt"
readonly PAGES_REPO="SoryOS-org/soryos-apt-pages"
readonly PACKAGES_WORKFLOW="packages-build.yml"
readonly WEB_WORKFLOW="lordos-web-build.yml"
readonly PAGES_WORKFLOW="publish-pages.yml"
readonly GATEWAY_WORKFLOW="deploy-gateway.yml"
readonly GATEWAY_URL="https://soryos-apt-gateway.soryos621.workers.dev"
readonly PAGES_URL="https://soryos-org.github.io/soryos-apt-pages"
readonly CORE_PACKAGES=(lordos lordos-hwdata lordos-themes lordos-rclone lordos-machines lordos-databases)

packages_run=""
resume_release=""
release_tag=""
mirror_tag=""
timeout_seconds=5400
dry_run=false
assume_yes=false
tmp_dir=""

usage() {
  cat <<'USAGE'
Usage: scripts/releases/soryos-apt-publish.sh [options]

Build and publish the seven SoryOS packages (six core packages plus lordos-web):
  SoryOS GitHub Actions -> immutable SoryOS APT release -> signed Pages index -> Worker

Hermes Agent is intentionally excluded; it has its own release script.

Options:
  --build-run ID     Alias for --packages-run
  --packages-run ID   Reuse an existing successful packages-build.yml run
  --release-tag TAG   Use a new immutable SoryOS soryos-local-* tag
  --resume-release TAG Skip builds and republish Pages/Worker for an existing release
  --mirror-tag TAG    LordOS mirror release used by Pages (default: latest)
  --timeout SECONDS   Timeout for each GitHub Actions run (default: 5400)
  --dry-run           Validate access and print the plan; publish nothing
  --yes               Skip interactive confirmation
  -h, --help          Show this help
USAGE
}

die() { printf 'Erreur: %s\n' "$*" >&2; exit 1; }

while (($#)); do
  case "$1" in
    --build-run) (($# >= 2)) || die "--build-run attend un ID"; packages_run="$2"; shift 2 ;;
    --packages-run) (($# >= 2)) || die "--packages-run attend un ID"; packages_run="$2"; shift 2 ;;
    --resume-release) (($# >= 2)) || die "--resume-release attend un tag"; resume_release="$2"; shift 2 ;;
    --release-tag) (($# >= 2)) || die "--release-tag attend un tag"; release_tag="$2"; shift 2 ;;
    --mirror-tag) (($# >= 2)) || die "--mirror-tag attend un tag"; mirror_tag="$2"; shift 2 ;;
    --timeout) (($# >= 2)) || die "--timeout attend un nombre de secondes"; timeout_seconds="$2"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    --yes) assume_yes=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "option inconnue: $1" ;;
  esac
done

[[ "$timeout_seconds" =~ ^[1-9][0-9]*$ ]] || die "--timeout doit être un entier positif"
[[ -z "$release_tag" || "$release_tag" =~ ^soryos-local-[0-9]+(\.[0-9]+)+-[0-9]+$ ]] || die "tag APT invalide (attendu soryos-local-VERSION-N)"
[[ -z "$resume_release" || "$resume_release" =~ ^soryos-local-[0-9]+(\.[0-9]+)+-[0-9]+$ ]] || die "tag de reprise invalide"
[[ -z "$resume_release" || ( -z "$packages_run" && -z "$release_tag" ) ]] \
  || die "--resume-release est incompatible avec --build-run, --packages-run et --release-tag"
[[ -z "$mirror_tag" || "$mirror_tag" =~ ^apt-mirror-[A-Za-z0-9._-]+$ ]] || die "tag miroir invalide"
[[ -z "$packages_run" || "$packages_run" =~ ^[0-9]+$ ]] || die "ID de run packages invalide"

cleanup() {
  local status=$?
  [[ -z "$tmp_dir" ]] || rm -rf -- "$tmp_dir"
  exit "$status"
}
trap cleanup EXIT

require_tools() {
  local command
  for command in gh jq dpkg-deb sha256sum curl gpgv xz awk; do
    command -v "$command" >/dev/null 2>&1 || die "outil requis absent: $command"
  done
}

gh_read_retry() {
  local attempt error_file output_file error_text
  error_file="$tmp_dir/gh-read-error.log"
  output_file="$tmp_dir/gh-read-output.log"
  for attempt in 1 2 3 4 5 6 7 8; do
    if gh "$@" >"$output_file" 2>"$error_file"; then
      cat "$output_file"
      rm -f "$error_file" "$output_file"
      return 0
    fi
    error_text="$(cat "$error_file")"
    if ! grep -Eqi 'TLS handshake timeout|context deadline exceeded|connection reset|error connecting to api\.github\.com|temporary failure|could not resolve|network is unreachable|dial tcp|unexpected EOF|timed out|HTTP 429|HTTP 50[234]|rate limit' <<< "$error_text" \
      || ((attempt == 8)); then
      printf '%s\n' "$error_text" >&2
      rm -f "$error_file" "$output_file"
      return 1
    fi
    printf 'GitHub API temporairement indisponible; nouvel essai dans %ss (%s/8).\n' \
      "$((attempt * 2))" "$attempt" >&2
    sleep $((attempt * 2))
  done
}

latest_mirror_tag() {
  gh_read_retry release list --repo "$APT_REPO" --limit 200 \
    --json tagName,isDraft,isPrerelease,publishedAt \
    --jq '[.[] | select((.isDraft|not) and (.isPrerelease|not) and (.tagName|startswith("apt-mirror-")))] | sort_by(.publishedAt, .tagName) | .[-1].tagName // empty'
}

next_release_tag() {
  local version="$1" n=1 candidate releases
  releases="$(gh_read_retry release list --repo "$APT_REPO" --limit 200 --json tagName)"
  while :; do
    candidate="soryos-local-${version}-${n}"
    if ! jq -e --arg tag "$candidate" 'any(.[]; .tagName == $tag)' <<< "$releases" >/dev/null; then
      printf '%s' "$candidate"
      return
    fi
    n=$((n + 1))
  done
}

dispatch_workflow() {
  local repo="$1" workflow="$2"; shift 2
  local before run_id attempt
  before="$(gh_read_retry run list --repo "$repo" --workflow "$workflow" --limit 1 \
    --json databaseId --jq '.[0].databaseId // 0')"
  [[ "$before" =~ ^[0-9]+$ ]] || before=0
  gh workflow run "$workflow" --repo "$repo" --ref main "$@" >/dev/null
  for ((attempt = 0; attempt < 30; attempt++)); do
    run_id="$(gh_read_retry run list --repo "$repo" --workflow "$workflow" --limit 30 \
      --json databaseId,event --jq "[.[] | select(.databaseId > $before and .event == \"workflow_dispatch\")] | sort_by(.databaseId) | .[-1].databaseId // empty")"
    [[ -n "$run_id" ]] && break
    sleep 2
  done
  [[ -n "${run_id:-}" ]] || die "dispatch effectué, run introuvable: $repo/$workflow"
  printf '%s' "$run_id"
}

wait_for_run() {
  local repo="$1" run_id="$2" label="$3" started now elapsed snapshot status conclusion url
  local jobs jobs_tsv job_name job_status job_conclusion step_number step_name step_status step_conclusion
  local job_state step_state job_key step_key
  declare -A shown_jobs=() shown_steps=()
  started="$(date +%s)"
  printf '\nSuivi détaillé du CI : %s (run #%s)\n' "$label" "$run_id"
  printf 'Jobs et étapes seront affichés dès que GitHub Actions signale leur changement d’état.\n'
  while :; do
    snapshot="$(gh_read_retry run view "$run_id" --repo "$repo" --json status,conclusion,url)"
    status="$(jq -r '.status' <<< "$snapshot")"
    conclusion="$(jq -r '.conclusion // ""' <<< "$snapshot")"
    url="$(jq -r '.url // ""' <<< "$snapshot")"
    jobs="$(gh_read_retry api "repos/$repo/actions/runs/$run_id/jobs?per_page=100")"
    jobs_tsv="$(jq -r '
      .jobs[] as $job |
      if (($job.steps // []) | length) > 0 then
        $job.steps[] | [$job.name, $job.status, ($job.conclusion // "-"),
          (.number | tostring), .name, .status, (.conclusion // "-")] | @tsv
      else
        [$job.name, $job.status, ($job.conclusion // "-"), "-", "-", "-", "-"] | @tsv
      end
    ' <<< "$jobs")"
    while IFS=$'\t' read -r job_name job_status job_conclusion step_number step_name step_status step_conclusion; do
      [[ -n "$job_name" ]] || continue
      job_state="$job_status:$job_conclusion"
      if [[ "${shown_jobs[$job_name]:-}" != "$job_state" ]]; then
        shown_jobs[$job_name]="$job_state"
        printf '\n  [%s] job — %s' "$job_status" "$job_name"
        [[ "$job_conclusion" == "-" ]] || printf ' (%s)' "$job_conclusion"
        printf '\n'
      fi
      [[ "$step_number" != "-" && ( "$step_status" == in_progress || "$step_status" == completed ) ]] || continue
      step_key="$job_name#$step_number"
      step_state="$step_status:$step_conclusion"
      if [[ "${shown_steps[$step_key]:-}" != "$step_state" ]]; then
        shown_steps[$step_key]="$step_state"
        printf '    [%s] %s' "$step_status" "$step_name"
        [[ "$step_conclusion" == "-" ]] || printf ' (%s)' "$step_conclusion"
        printf '\n'
      fi
    done <<< "$jobs_tsv"
    if [[ "$status" == completed ]]; then
      [[ "$conclusion" == success ]] || die "$label en échec: $url"
      printf '%s terminé avec succès : %s\n' "$label" "$url"
      return
    fi
    now="$(date +%s)"
    elapsed=$((now - started))
    ((elapsed <= timeout_seconds)) || die "timeout de ${timeout_seconds}s pour $label (run #$run_id)"
    printf '  CI en cours · %s · run #%s · %ss\n' "$status" "$run_id" "$elapsed"
    sleep 3
  done
}

validate_package_set() {
  local dir="$1" file package arch key
  local -a files=("$dir"/*.deb)
  ((${#files[@]} == 7)) || die "sept .deb attendus dans $dir; trouvé ${#files[@]}"
  declare -A seen=()
  for file in "${files[@]}"; do
    package="$(dpkg-deb -f "$file" Package)"
    arch="$(dpkg-deb -f "$file" Architecture)"
    case "$package" in
      lordos|lordos-hwdata|lordos-themes|lordos-rclone|lordos-machines|lordos-databases|lordos-web) ;;
      *) die "paquet inattendu (Hermes est exclu): $package" ;;
    esac
    case "$arch" in amd64|all) ;; *) die "architecture inattendue pour $package: $arch" ;; esac
    key="$package:$arch"
    [[ -z "${seen[$key]:-}" ]] || die "paquet/architecture dupliqué: $key"
    seen[$key]=1
  done
  for package in "${CORE_PACKAGES[@]}" lordos-web; do
    local found=0
    for key in "${!seen[@]}"; do [[ "$key" == "$package:"* ]] && found=1; done
    ((found)) || die "paquet requis absent: $package"
  done
}

validate_current_soryos_checkout() {
  local local_head remote_head dirty
  dirty="$(git status --porcelain)"
  [[ -z "$dirty" ]] || die "le checkout SoryOS contient des changements locaux; le build GitHub ne peut pas les inclure"
  local_head="$(git rev-parse HEAD)"
  remote_head="$(gh_read_retry api "repos/$SORYOS_REPO/commits/main" --jq '.sha')"
  [[ "$local_head" == "$remote_head" ]] \
    || die "le checkout local ($local_head) n'est pas le main GitHub actuel ($remote_head); pousser/synchroniser avant le build"
}

validate_packages_run() {
  local run_id="$1" run workflow_id workflow_path remote_head
  run="$(gh_read_retry api "repos/$SORYOS_REPO/actions/runs/$run_id")"
  [[ "$(jq -r '.status' <<< "$run")" == completed \
     && "$(jq -r '.conclusion' <<< "$run")" == success ]] \
    || die "le run SoryOS $run_id n'est pas terminé avec succès"
  [[ "$(jq -r '.event' <<< "$run")" == workflow_dispatch \
     && "$(jq -r '.head_branch' <<< "$run")" == main ]] \
    || die "le run SoryOS $run_id doit être un workflow_dispatch sur main"
  workflow_id="$(jq -r '.workflow_id' <<< "$run")"
  workflow_path="$(gh_read_retry api "repos/$SORYOS_REPO/actions/workflows/$workflow_id" --jq '.path')"
  [[ "$workflow_path" == ".github/workflows/$PACKAGES_WORKFLOW" ]] \
    || die "le run $run_id ne vient pas de $PACKAGES_WORKFLOW"
  remote_head="$(gh_read_retry api "repos/$SORYOS_REPO/commits/main" --jq '.sha')"
  [[ "$(jq -r '.head_sha' <<< "$run")" == "$remote_head" ]] \
    || die "le run SoryOS $run_id est obsolète; il faut reconstruire le main actuel ($remote_head)"
}

verify_public_index() {
  local keyring="$tmp_dir/soryos-keyring.gpg" inrelease="$tmp_dir/InRelease"
  local packages="$tmp_dir/Packages.xz" package version arch stanza
  curl --fail --location --silent --show-error \
    "https://raw.githubusercontent.com/SoryOS-org/soryos-apt/main/keys/soryos-archive-keyring.gpg" --output "$keyring"
  curl --fail --location --silent --show-error "$PAGES_URL/dists/soryos-stable/InRelease" --output "$inrelease"
  gpgv --keyring "$keyring" "$inrelease" >/dev/null
  curl --fail --location --silent --show-error \
    "$GATEWAY_URL/dists/soryos-stable/main/binary-amd64/Packages.xz" --output "$packages"
  for deb in "$tmp_dir"/packages/*.deb; do
    package="$(dpkg-deb -f "$deb" Package)"
    version="$(dpkg-deb -f "$deb" Version)"
    arch="$(dpkg-deb -f "$deb" Architecture)"
    stanza="$(xz -dc "$packages" | awk -v p="$package" -v v="$version" -v a="$arch" '
      BEGIN { RS = ""; FS = "\n" }
      {
        pkg = ver = arch = filename = ""
        for (i = 1; i <= NF; i++) {
          if ($i ~ /^Package: /) pkg = substr($i, 10)
          else if ($i ~ /^Version: /) ver = substr($i, 10)
          else if ($i ~ /^Architecture: /) arch = substr($i, 15)
          else if ($i ~ /^Filename: /) filename = substr($i, 11)
        }
        if (pkg == p && ver == v && (arch == a || arch == "all")) print filename
      }
    ' | head -n 1)"
    [[ "$stanza" == pool/main/* ]] || die "$package $version ($arch) absent de l'index APT signé"
    curl --fail --location --silent --show-error --head --max-time 60 "$GATEWAY_URL/$stanza" >/dev/null \
      || die "le Worker ne sert pas $stanza"
  done
}

main() {
  require_tools
  mkdir -p "${TMPDIR:-/tmp/opencode}"
  tmp_dir="$(mktemp -d "${TMPDIR:-/tmp/opencode}/soryos-apt.XXXXXXXX")"
  mkdir -p "$tmp_dir/packages"
  local version selected_mirror web_source_tag package_source_tag apt_tag
  version="$(jq -r '.version' package.json)"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] || die "version SoryOS invalide: $version"
  selected_mirror="${mirror_tag:-$(latest_mirror_tag)}"
  [[ "$selected_mirror" =~ ^apt-mirror-[A-Za-z0-9._-]+$ ]] || die "aucun release apt-mirror publié"
  apt_tag="${resume_release:-${release_tag:-$(next_release_tag "$version")}}"
  [[ -n "$resume_release" ]] || validate_current_soryos_checkout
  gh_read_retry api user >/dev/null
  gh_read_retry workflow view "$PACKAGES_WORKFLOW" --repo "$SORYOS_REPO" >/dev/null
  gh_read_retry workflow view "$WEB_WORKFLOW" --repo "$SORYOS_REPO" >/dev/null
  gh_read_retry workflow view "$PAGES_WORKFLOW" --repo "$PAGES_REPO" >/dev/null
  gh_read_retry workflow view "$GATEWAY_WORKFLOW" --repo "$APT_REPO" >/dev/null

  printf '\nPublication SoryOS APT\n'
  printf '  Paquets : six paquets cœur + lordos-web (sans Hermes Agent)\n'
  printf '  Release APT : %s\n  Miroir Pages : %s\n' "$apt_tag" "$selected_mirror"
  if [[ "$dry_run" == true ]]; then
    printf 'Mode dry-run : aucun build ni publication déclenché.\n'
    return
  fi
  if [[ "$assume_yes" != true ]]; then
    [[ -t 0 ]] || die "confirmation interactive requise; relance avec --yes"
    local answer
    read -r -p "Lancer les deux builds et publier ces sept paquets ? (oui/non) " answer
    [[ "${answer,,}" =~ ^(oui|o|yes|y)$ ]] || die "annulé"
  fi

  if [[ -n "$resume_release" ]]; then
    local release_info is_draft core_source web_source file asset_name remote_dir remote_file expected_sha actual_sha upload_attempt
    release_info="$(gh_read_retry release view "$apt_tag" --repo "$APT_REPO" --json isDraft,body,assets)"
    is_draft="$(jq -r '.isDraft' <<< "$release_info")"
    if [[ "$is_draft" == true ]]; then
      core_source="$(jq -r '.body | capture("Source core release: (?<tag>[^\\n]+)").tag' <<< "$release_info")"
      web_source="$(jq -r '.body | capture("Source lordos-web release: (?<tag>[^\\n]+)").tag' <<< "$release_info")"
      [[ "$core_source" =~ ^soryos-pkgs-[A-Za-z0-9._-]+$ ]] || die "release source cœur invalide dans le brouillon"
      [[ "$web_source" =~ ^soryos-web-[A-Za-z0-9._-]+$ ]] || die "release source lordos-web invalide dans le brouillon"
      mkdir -p "$tmp_dir/core" "$tmp_dir/web"
      gh_read_retry release download "$core_source" --repo "$SORYOS_REPO" --pattern '*.deb' --dir "$tmp_dir/core" --skip-existing
      gh_read_retry release download "$web_source" --repo "$SORYOS_REPO" --pattern 'lordos-web_*.deb' --dir "$tmp_dir/web" --skip-existing
      cp "$tmp_dir"/core/*.deb "$tmp_dir/packages/"
      cp "$tmp_dir"/web/*.deb "$tmp_dir/packages/"
      validate_package_set "$tmp_dir/packages"
      while IFS= read -r asset_name; do
        case "$asset_name" in
          lordos_*.deb|lordos-hwdata_*.deb|lordos-themes_*.deb|lordos-rclone_*.deb|lordos-machines_*.deb|lordos-databases_*.deb|lordos-web_*.deb) ;;
          *) die "asset inattendu dans le brouillon APT: $asset_name" ;;
        esac
      done < <(jq -r '.assets[].name' <<< "$release_info")
      for file in "$tmp_dir"/packages/*.deb; do
        asset_name="$(basename "$file")"
        expected_sha="$(sha256sum "$file" | awk '{print $1}')"
        if jq -e --arg name "$asset_name" 'any(.assets[]; .name == $name)' <<< "$release_info" >/dev/null; then
          remote_dir="$tmp_dir/remote-$asset_name"
          mkdir -p "$remote_dir"
          gh_read_retry release download "$apt_tag" --repo "$APT_REPO" --pattern "$asset_name" --dir "$remote_dir" --skip-existing
          remote_file="$remote_dir/$asset_name"
          actual_sha="$(sha256sum "$remote_file" | awk '{print $1}')"
          [[ "$actual_sha" == "$expected_sha" ]] || die "SHA distant incorrect pour $asset_name; brouillon conservé"
        else
          for ((upload_attempt = 1; upload_attempt <= 5; upload_attempt++)); do
            if gh release upload "$apt_tag" --repo "$APT_REPO" "$file"; then
              break
            fi
            release_info="$(gh_read_retry release view "$apt_tag" --repo "$APT_REPO" --json isDraft,body,assets)"
            if jq -e --arg name "$asset_name" 'any(.assets[]; .name == $name)' <<< "$release_info" >/dev/null; then
              break
            fi
            ((upload_attempt < 5)) || die "échec de l'upload de $asset_name; brouillon conservé"
            printf 'Upload GitHub interrompu; nouvelle tentative pour %s (%s/5).\n' "$asset_name" "$upload_attempt" >&2
            sleep $((upload_attempt * 3))
          done
        fi
      done
      gh_read_retry release view "$apt_tag" --repo "$APT_REPO" --json assets --jq '.assets | length' | grep -qx 7 \
        || die "le brouillon $apt_tag ne contient pas exactement sept paquets"
      gh release edit "$apt_tag" --repo "$APT_REPO" --draft=false
    else
      gh_read_retry release download "$apt_tag" --repo "$APT_REPO" --pattern '*.deb' --dir "$tmp_dir/packages" --skip-existing
      validate_package_set "$tmp_dir/packages"
    fi
  else
    if [[ -n "$packages_run" ]]; then
      wait_for_run "$SORYOS_REPO" "$packages_run" "Build des six paquets cœur"
      validate_packages_run "$packages_run"
    else
      packages_run="$(dispatch_workflow "$SORYOS_REPO" "$PACKAGES_WORKFLOW" -f package_scope=all)"
      wait_for_run "$SORYOS_REPO" "$packages_run" "Build des six paquets cœur"
      validate_packages_run "$packages_run"
    fi
    local package_attempt
    package_attempt="$(gh_read_retry api "repos/$SORYOS_REPO/actions/runs/$packages_run" --jq '.run_attempt')"
    package_source_tag="soryos-pkgs-${packages_run}-${package_attempt}"
    gh_read_retry release download "$package_source_tag" --repo "$SORYOS_REPO" --pattern '*.deb' --dir "$tmp_dir/packages" --skip-existing

    web_source_tag="soryos-web-${version}-${packages_run}-${package_attempt}"
    local web_build_run
    web_build_run="$(dispatch_workflow "$SORYOS_REPO" "$WEB_WORKFLOW" -f "release_tag=$web_source_tag")"
    wait_for_run "$SORYOS_REPO" "$web_build_run" "Build lordos-web"
    gh_read_retry release download "$web_source_tag" --repo "$SORYOS_REPO" --pattern 'lordos-web_*.deb' --dir "$tmp_dir/packages" --skip-existing
    validate_package_set "$tmp_dir/packages"

    if gh_read_retry release view "$apt_tag" --repo "$APT_REPO" >/dev/null 2>&1; then
      die "la release $apt_tag existe déjà; choisis un tag inédit"
    fi
    local notes_file file package deb_version arch sha
    notes_file="$tmp_dir/release-notes.md"
    {
      printf 'Seven SoryOS Debian packages, built by GitHub Actions.\n\n'
      printf 'Source core release: %s\nSource lordos-web release: %s\n\n' "$package_source_tag" "$web_source_tag"
      for file in "$tmp_dir"/packages/*.deb; do
        package="$(dpkg-deb -f "$file" Package)"
        deb_version="$(dpkg-deb -f "$file" Version)"
        arch="$(dpkg-deb -f "$file" Architecture)"
        sha="$(sha256sum "$file" | awk '{print $1}')"
        printf '%s %s %s SHA-256: %s\n' "$package" "$deb_version" "$arch" "$sha"
      done
    } > "$notes_file"
    gh release create "$apt_tag" "$tmp_dir"/packages/*.deb --repo "$APT_REPO" --draft \
      --title "SoryOS packages $apt_tag" --notes-file "$notes_file"
    gh_read_retry release view "$apt_tag" --repo "$APT_REPO" --json assets --jq '.assets | length' | grep -qx 7 \
      || die "les sept assets n'ont pas été uploadés; le brouillon $apt_tag est conservé"
    gh release edit "$apt_tag" --repo "$APT_REPO" --draft=false
  fi

  local pages_run worker_run
  pages_run="$(dispatch_workflow "$PAGES_REPO" "$PAGES_WORKFLOW" \
    -f "release_tag=$selected_mirror" -f "package_release_tag=$apt_tag")"
  wait_for_run "$PAGES_REPO" "$pages_run" "Pages + index APT signé"
  worker_run="$(dispatch_workflow "$APT_REPO" "$GATEWAY_WORKFLOW")"
  wait_for_run "$APT_REPO" "$worker_run" "Worker Cloudflare"
  verify_public_index
  printf '\nPublication terminée : %s\nAPT : %s/dists/soryos-stable/\n' "$apt_tag" "$GATEWAY_URL"
  printf 'Builds : https://github.com/%s/actions/runs/%s ; https://github.com/%s/actions/workflows/%s\n' \
    "$SORYOS_REPO" "$packages_run" "$SORYOS_REPO" "$WEB_WORKFLOW"
}

main "$@"
