#!/bin/sh
set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
WORK="$HERE/.work/prototype"
rm -rf "$WORK"
mkdir -p "$WORK/repo/pool/main/s/soryos-base" "$WORK/repo/pool/main/s/soryos-system" "$WORK/repo/pool/main/s/soryos-files"

make_deb() {
    name=$1
    arch=$2
    depends=${3:-}
    root="$WORK/$name"
    mkdir -p "$root/DEBIAN" "$root/usr/share/$name"
    {
        printf 'Package: %s\n' "$name"
        printf 'Version: 0.1.0\nArchitecture: %s\n' "$arch"
        [ -z "$depends" ] || printf 'Depends: %s\n' "$depends"
        printf 'Maintainer: SoryOS prototype <packages@example.invalid>\nDescription: Disposable APT repository test package\n'
    } > "$root/DEBIAN/control"
    printf '%s prototype payload\n' "$name" > "$root/usr/share/$name/info"
    dpkg-deb --build "$root" "$WORK/repo/pool/main/s/$name/${name}_0.1.0_${arch}.deb" >/dev/null
}

command -v dpkg-deb >/dev/null 2>&1 || { echo 'dpkg-deb is required' >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo 'Node.js is required' >&2; exit 1; }
make_deb soryos-base all
make_deb soryos-system amd64 'soryos-base (>= 0.1.0)'
make_deb soryos-files amd64 'soryos-system (>= 0.1.0)'
node "$HERE/tools/repo.mjs" build --root "$WORK/repo" --suite stable
node "$HERE/tools/repo.mjs" verify --root "$WORK/repo" --suite stable
grep -q '^Package: soryos-system$' "$WORK/repo/dists/stable/main/binary-amd64/Packages"
grep -q '^Depends: soryos-base (>= 0.1.0)$' "$WORK/repo/dists/stable/main/binary-amd64/Packages"
if grep -q '^Package: soryos-system$' "$WORK/repo/dists/stable/main/binary-arm64/Packages"; then
    echo 'amd64-only package leaked into arm64 index' >&2
    exit 1
fi
grep -q '^Package: soryos-base$' "$WORK/repo/dists/stable/main/binary-arm64/Packages"
gzip -dc "$WORK/repo/dists/stable/main/binary-amd64/Packages.gz" > "$WORK/Packages.uncompressed"
cmp "$WORK/Packages.uncompressed" "$WORK/repo/dists/stable/main/binary-amd64/Packages"
printf '\n# tamper check\n' >> "$WORK/repo/dists/stable/main/binary-amd64/Packages"
if node "$HERE/tools/repo.mjs" verify --root "$WORK/repo" --suite stable >/dev/null 2>&1; then
    echo 'verification accepted modified repository metadata' >&2
    exit 1
fi
echo 'local repository prototype passed (unsigned; no network publication tested)'
