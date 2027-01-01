#!/usr/bin/env bash
# Publish a GitHub-built Hermes Desktop .deb into the SoryOS APT suite.
# The package is built only by SoryOS-org/soryos-hermes-agent Actions; this
# script downloads that run's artifact, verifies it, and publishes it through
# SoryOS-org/soryos-apt -> soryos-apt-pages -> the SoryOS APT gateway.
set -Eeuo pipefail

readonly SORYOS_REPO="SoryOS-org/SoryOS"
readonly HERMES_REPO="SoryOS-org/soryos-hermes-agent"
readonly APT_REPO="SoryOS-org/soryos-apt"
readonly PAGES_REPO="SoryOS-org/soryos-apt-pages"
readonly HERMES_WORKFLOW="hermes-desktop-deb.yml"
readonly PAGES_WORKFLOW="publish-pages.yml"
readonly GATEWAY_WORKFLOW="deploy-gateway.yml"
readonly GATEWAY_URL="https://soryos-apt-gateway.soryos621.workers.dev"
readonly PAGES_URL="https://soryos-org.github.io/soryos-apt-pages"

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
build_run=""
release_tag=""
mirror_tag=""
timeout_seconds=5400
dry_run=false
assume_yes=false
tmp_dir=""

usage() {
  cat <<'USAGE'
Usage: scripts/releases/hermes-apt-publish.sh --build-run ID [options]

The build run must be a successful, current-main run of
SoryOS-org/soryos-hermes-agent/.github/workflows/hermes-desktop-deb.yml.
The .deb is never built locally. The script downloads the GitHub Actions
artifact, verifies it, creates an immutable package release in SoryOS-org/
soryos-apt, then updates signed Pages metadata and the APT gateway.

Options:
  --build-run ID      GitHub Actions run in SoryOS-org/soryos-hermes-agent
  --release-tag TAG   New immutable Hermes-only APT release (default: next numeric tag)
  --mirror-tag TAG    APT mirror release used by Pages (default: latest)
  --timeout SECONDS   Timeout per GitHub Actions run (default: 5400)
  --dry-run           Validate the current GitHub artifact and print the plan
  --yes               Skip interactive confirmation
  -h, --help          Show this help
USAGE
}

die() { printf 'Erreur: %s\n' "$*" >&2; exit 1; }

while (($#)); do
  case "$1" in
    --build-run) (($# >= 2)) || die "--build-run attend un ID"; build_run="$2"; shift 2 ;;
    --release-tag) (($# >= 2)) || die "--release-tag attend un tag"; release_tag="$2"; shift 2 ;;
    --mirror-tag) (($# >= 2)) || die "--mirror-tag attend un tag"; mirror_tag="$2"; shift 2 ;;
    --timeout) (($# >= 2)) || die "--timeout attend un nombre de secondes"; timeout_seconds="$2"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    --yes) assume_yes=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "option inconnue: $1" ;;
  esac
done

[[ "$build_run" =~ ^[0-9]+$ ]] || die "--build-run est obligatoire et doit être numérique"
[[ "$timeout_seconds" =~ ^[1-9][0-9]*$ ]] || die "--timeout doit être un entier positif"
[[ -z "$release_tag" || "$release_tag" =~ ^soryos-hermes-local-[0-9]+(\.[0-9]+)+-[0-9]+$ ]] \
  || die "tag APT invalide (attendu: soryos-hermes-local-VERSION-N)"
[[ -z "$mirror_tag" || "$mirror_tag" =~ ^apt-mirror-[A-Za-z0-9._-]+$ ]] || die "tag miroir invalide"

cleanup() {
  local status=$?
  [[ -z "$tmp_dir" ]] || rm -rf -- "$tmp_dir"
  exit "$status"
}
trap cleanup EXIT

require_tools() {
  local command
  for command in gh jq dpkg-deb dpkg sha256sum curl gpgv xz awk git grep date sleep; do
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
    printf 'GitHub API temporairement indisponible; nouvel essai (%s/8).\n' "$attempt" >&2
    sleep $((attempt * 2))
  done
}

validate_soryos_checkout() {
  local dirty local_head remote_head
  dirty="$(git -C "$ROOT" status --porcelain)"
  [[ -z "$dirty" ]] || die "le checkout SoryOS n'est pas propre; les changements locaux ne sont pas dans GitHub"
  local_head="$(git -C "$ROOT" rev-parse HEAD)"
  remote_head="$(gh_read_retry api "repos/$SORYOS_REPO/commits/main" --jq '.sha')"
  [[ "$local_head" == "$remote_head" ]] \
    || die "SoryOS local ($local_head) n'est pas le main GitHub ($remote_head); pousser/synchroniser avant la publication"
}

latest_mirror_tag() {
  gh_read_retry release list --repo "$APT_REPO" --limit 200 \
    --json tagName,isDraft,isPrerelease,publishedAt \
    --jq '[.[] | select((.isDraft|not) and (.isPrerelease|not) and (.tagName|startswith("apt-mirror-")))] | sort_by(.publishedAt, .tagName) | .[-1].tagName // empty'
}

next_release_tag() {
  local version="$1" releases latest latest_version latest_number candidate n
  releases="$(gh_read_retry release list --repo "$APT_REPO" --limit 200 \
    --json tagName,isDraft,isPrerelease,publishedAt)"
  latest="$(jq -r '[.[] | select(.tagName|test("^soryos-hermes-local-[0-9]+(\\.[0-9]+)+-[0-9]+$"))] | sort_by(.publishedAt, .tagName) | .[-1].tagName // empty' <<< "$releases")"
  if [[ "$latest" =~ ^soryos-hermes-local-([0-9]+(\.[0-9]+)+)-([0-9]+)$ ]]; then
    latest_version="${BASH_REMATCH[1]}"
    latest_number="${BASH_REMATCH[3]}"
  else
    latest_version=""
    latest_number=0
  fi
  [[ "$version" =~ ^[0-9]+(\.[0-9]+)+$ ]] || die "version Hermes invalide: $version"
  if [[ "$latest_version" == "$version" ]]; then
    n=$((latest_number + 1))
  else
    n=1
  fi
  while :; do
    candidate="soryos-hermes-local-$version-$n"
    if ! jq -e --arg tag "$candidate" 'any(.[]; .tagName == $tag)' <<< "$releases" >/dev/null; then
      break
    fi
    n=$((n + 1))
  done
  printf '%s' "$candidate"
}

validate_build_run() {
  local run workflow_id workflow_path remote_head artifacts artifact_name
  run="$(gh_read_retry api "repos/$HERMES_REPO/actions/runs/$build_run")"
  [[ "$(jq -r '.status' <<< "$run")" == completed \
     && "$(jq -r '.conclusion' <<< "$run")" == success ]] \
    || die "le run Hermes $build_run n'est pas terminé avec succès"
  [[ "$(jq -r '.event' <<< "$run")" == workflow_dispatch \
     && "$(jq -r '.head_branch' <<< "$run")" == main ]] \
    || die "le run Hermes $build_run doit être un workflow_dispatch sur main"
  workflow_id="$(jq -r '.workflow_id' <<< "$run")"
  workflow_path="$(gh_read_retry api "repos/$HERMES_REPO/actions/workflows/$workflow_id" --jq '.path')"
  [[ "$workflow_path" == ".github/workflows/$HERMES_WORKFLOW" ]] \
    || die "le run $build_run ne vient pas de $HERMES_WORKFLOW"
  remote_head="$(gh_read_retry api "repos/$HERMES_REPO/commits/main" --jq '.sha')"
  [[ "$(jq -r '.head_sha' <<< "$run")" == "$remote_head" ]] \
    || die "le run Hermes $build_run est obsolète; reconstruire le main actuel ($remote_head)"
  artifacts="$(gh_read_retry api "repos/$HERMES_REPO/actions/runs/$build_run/artifacts")"
  artifact_name="$(jq -r '[.artifacts[] | select(.expired == false and (.name | test("^soryos-hermes-agent_[0-9][A-Za-z0-9.+:~-]*_amd64$")))] | if length == 1 then .[0].name else empty end' <<< "$artifacts")"
  [[ -n "$artifact_name" ]] || die "le run $build_run ne contient pas exactement un artefact Hermes amd64 valide/non expiré"
  validated_run_json="$(jq -c . <<< "$run")"
  validated_artifact_name="$artifact_name"
}

fetch_signed_index() {
  local prefix="$1" keyring="${1}-keyring.gpg" inrelease="${1}-InRelease"
  local packages="${1}-Packages.xz"
  curl --fail --location --silent --show-error \
    "https://raw.githubusercontent.com/$APT_REPO/main/keys/soryos-archive-keyring.gpg" --output "$keyring"
  curl --fail --location --silent --show-error "$PAGES_URL/dists/soryos-stable/InRelease" --output "$inrelease"
  gpgv --keyring "$keyring" "$inrelease" >/dev/null
  curl --fail --location --silent --show-error \
    "$GATEWAY_URL/dists/soryos-stable/main/binary-amd64/Packages.xz" --output "$packages"
}

current_apt_package_version() {
  local packages="$1" candidate best=""
  xz -t "$packages" || die "l'index APT téléchargé est invalide"
  while IFS= read -r candidate; do
    if [[ -z "$best" ]] || dpkg --compare-versions "$candidate" gt "$best"; then
      best="$candidate"
    fi
  done < <(xz -dc "$packages" | awk -v p="soryos-hermes-agent" '
    BEGIN { RS = ""; FS = "\n" }
    {
      pkg = ver = arch = ""
      for (i = 1; i <= NF; i++) {
        if ($i ~ /^Package: /) pkg = substr($i, 10)
        else if ($i ~ /^Version: /) ver = substr($i, 10)
        else if ($i ~ /^Architecture: /) arch = substr($i, 15)
      }
      if (pkg == p && (arch == "amd64" || arch == "all")) print ver
    }
  ')
  printf '%s' "$best"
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
  local job_state step_state step_key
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

verify_public_index() {
  local packages="$tmp_dir/final-Packages.xz" stanza filename sha
  fetch_signed_index "$tmp_dir/final"
  stanza="$(xz -dc "$packages" | awk -v p="$package_name" -v v="$package_version" -v a="$package_arch" '
    BEGIN { RS = ""; FS = "\n" }
    {
      pkg = ver = arch = filename = digest = ""
      for (i = 1; i <= NF; i++) {
        if ($i ~ /^Package: /) pkg = substr($i, 10)
        else if ($i ~ /^Version: /) ver = substr($i, 10)
        else if ($i ~ /^Architecture: /) arch = substr($i, 15)
        else if ($i ~ /^Filename: /) filename = substr($i, 11)
        else if ($i ~ /^SHA256: /) digest = substr($i, 9)
      }
      if (pkg == p && ver == v && (arch == a || arch == "all")) print filename "|" digest
    }
  ')"
  [[ "$stanza" == *"|"* ]] || die "$package_name $package_version absent de l'index APT signé"
  filename="${stanza%%|*}"
  sha="${stanza#*|}"
  [[ "$filename" == pool/main/* && "$sha" == "$package_sha" ]] \
    || die "l'index APT ne référence pas le SHA-256 attendu pour $package_name $package_version"
  curl --fail --location --silent --show-error --head --max-time 60 "$GATEWAY_URL/$filename" >/dev/null \
    || die "le Worker ne sert pas $filename"
}

main() {
  require_tools
  mkdir -p "${TMPDIR:-/tmp/opencode}"
  tmp_dir="$(mktemp -d "${TMPDIR:-/tmp/opencode}/hermes-apt.XXXXXXXX")"
  gh_read_retry api user >/dev/null
  gh_read_retry workflow view "$PAGES_WORKFLOW" --repo "$PAGES_REPO" >/dev/null
  gh_read_retry workflow view "$GATEWAY_WORKFLOW" --repo "$APT_REPO" >/dev/null
  validate_soryos_checkout

  local run_json artifact_name source_sha release_info
  local package_file package_name package_version package_arch expected_artifact
  local selected_mirror apt_tag current_version
  validate_build_run
  run_json="$validated_run_json"
  artifact_name="$validated_artifact_name"
  source_sha="$(jq -r '.head_sha' <<< "$run_json")"
  mkdir -p "$tmp_dir/package"
  gh run download "$build_run" --repo "$HERMES_REPO" --name "$artifact_name" --dir "$tmp_dir/package"
  local -a debs=()
  mapfile -t debs < <(find "$tmp_dir/package" -type f -name '*.deb' -print)
  ((${#debs[@]} == 1)) || die "l'artefact GitHub doit contenir exactement un .deb; trouvé ${#debs[@]}"
  package_file="${debs[0]}"
  package_name="$(dpkg-deb -f "$package_file" Package)"
  package_version="$(dpkg-deb -f "$package_file" Version)"
  package_arch="$(dpkg-deb -f "$package_file" Architecture)"
  expected_artifact="soryos-hermes-agent_${package_version}_amd64"
  [[ "$package_name" == soryos-hermes-agent && "$package_arch" == amd64 \
     && "$artifact_name" == "$expected_artifact" ]] \
    || die "identité Debian/artefact inattendue: $package_name $package_version $package_arch ($artifact_name)"
  package_sha="$(sha256sum "$package_file" | awk '{print $1}')"
  fetch_signed_index "$tmp_dir/preflight"
  current_version="$(current_apt_package_version "$tmp_dir/preflight-Packages.xz")"
  if [[ -n "$current_version" ]]; then
    dpkg --compare-versions "$package_version" gt "$current_version" \
      || die "Hermes $package_version n'est pas plus récent que la version déjà dans l'APT signé ($current_version)"
  fi

  selected_mirror="${mirror_tag:-$(latest_mirror_tag)}"
  [[ "$selected_mirror" =~ ^apt-mirror-[A-Za-z0-9._-]+$ ]] || die "aucun release apt-mirror publié"
  apt_tag="${release_tag:-$(next_release_tag "$package_version")}"
  if gh_read_retry release view "$apt_tag" --repo "$APT_REPO" >/dev/null 2>&1; then
    die "la release APT $apt_tag existe déjà; choisis un tag inédit"
  fi

  printf '\nPublication du paquet Hermes Desktop dans SoryOS APT\n'
  printf '  Dépôt source : %s\n  Run GitHub : %s (main @ %s)\n' "$HERMES_REPO" "$build_run" "$source_sha"
  printf '  Paquet : %s %s (%s), SHA-256 %s\n' "$package_name" "$package_version" "$package_arch" "$package_sha"
  printf '  Dépôt de publication : %s\n  Release APT : %s\n  Miroir Pages : %s\n' "$APT_REPO" "$apt_tag" "$selected_mirror"
  if [[ "$dry_run" == true ]]; then
    printf 'Mode dry-run : aucun release ni déploiement déclenché.\n'
    return
  fi
  if [[ "$assume_yes" != true ]]; then
    [[ -t 0 ]] || die "confirmation interactive requise; relance avec --yes"
    local answer
    read -r -p "Publier ce paquet dans SoryOS APT et rafraîchir l'index signé ? (oui/non) " answer
    [[ "${answer,,}" =~ ^(oui|o|yes|y)$ ]] || die "annulé"
  fi

  local notes_file asset_name remote_dir remote_file remote_sha pages_run worker_run
  asset_name="$(basename "$package_file")"
  notes_file="$tmp_dir/release-notes.md"
  {
    printf 'Hermes Desktop Debian package, built by GitHub Actions.\n\n'
    printf 'Source repository: %s\nBuild run: %s\nSource commit: %s\n\n' "$HERMES_REPO" "$build_run" "$source_sha"
    printf 'Package: %s\nVersion: %s\nArchitecture: %s\nSHA-256: %s\n' \
      "$package_name" "$package_version" "$package_arch" "$package_sha"
  } > "$notes_file"
  gh release create "$apt_tag" "$package_file" --repo "$APT_REPO" --draft \
   --title "SoryOS Hermes Desktop $package_version" --notes-file "$notes_file"
  release_info="$(gh_read_retry release view "$apt_tag" --repo "$APT_REPO" --json isDraft,assets)"
  [[ "$(jq -r '.isDraft' <<< "$release_info")" == true \
     && "$(jq -r '.assets | length' <<< "$release_info")" == 1 \
     && "$(jq -r '.assets[0].name' <<< "$release_info")" == "$asset_name" ]] \
    || die "la release brouillon APT ne contient pas exactement l'artefact attendu"
  remote_dir="$tmp_dir/remote"
  mkdir -p "$remote_dir"
  gh_read_retry release download "$apt_tag" --repo "$APT_REPO" --pattern "$asset_name" --dir "$remote_dir"
  remote_file="$remote_dir/$asset_name"
  remote_sha="$(sha256sum "$remote_file" | awk '{print $1}')"
  [[ "$remote_sha" == "$package_sha" ]] || die "SHA-256 distant incorrect; brouillon conservé"
  gh release edit "$apt_tag" --repo "$APT_REPO" --draft=false

  pages_run="$(dispatch_workflow "$PAGES_REPO" "$PAGES_WORKFLOW" \
    -f "release_tag=$selected_mirror" -f "package_release_tag=$apt_tag")"
  wait_for_run "$PAGES_REPO" "$pages_run" "Index APT signé (Pages)"
  worker_run="$(dispatch_workflow "$APT_REPO" "$GATEWAY_WORKFLOW")"
  wait_for_run "$APT_REPO" "$worker_run" "Gateway APT"
  verify_public_index
  printf '\nPublication terminée : %s\nAPT : %s/dists/soryos-stable/\n' "$apt_tag" "$GATEWAY_URL"
  printf 'Build GitHub : https://github.com/%s/actions/runs/%s\n' "$HERMES_REPO" "$build_run"
}

main "$@"
