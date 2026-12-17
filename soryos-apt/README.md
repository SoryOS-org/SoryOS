# SoryOS APT workspace

This directory contains the local SoryOS APT tooling and planned download
gateway. It does not replace the existing `apt/` application catalog. Package
names and versions stay as published by LordOS so existing SoryOS dependencies
remain compatible.

## Hosting and package routing

- APT metadata and the public archive key belong on the separate GitHub Pages
  site (`soryos-apt-pages`).
- Ordinary `.deb` files are intended as GitHub Release assets.
- `lordos-llm-qwen3-1.7b` and `lordos-llm-qwen3-4b` stay at their current
  LordOS APT download paths for now.
- A Cloudflare Worker provides one APT base URL. Relative `Filename: pool/...`
  requests for ordinary packages redirect to GitHub Release assets; requests
  for the two Qwen packages redirect to `https://lordos.org/apt/pool/...`.
  Thus APT does not add LordOS as a second repository or take ordinary updates
  from it.

The Worker streams metadata from Pages and redirects package requests. It does
not buffer package bodies. `worker/wrangler.toml` has provisional Pages URLs;
they must point at the real Pages site before deployment.

## Upstream inventory and transfer

`metadata/lordos-upstream-inventory.json` records package names, versions,
architectures, dependency fields, relative paths, sizes and SHA256 values from
LordOS's stable indexes. Refresh it with:

```sh
node tools/import-lordos-inventory.mjs
```

The importer verifies LordOS `InRelease` using the checked-in public keyring
and checks each `Packages.gz` against the signed SHA256 list. The explicit
`--allow-unverified-index` switch is only for disposable planning data.

Review the ordinary package transfer plan:

```sh
node tools/mirror-lordos-packages.mjs
```

Downloads are checksum verified and resumable. Add `--download` to copy the
indexed package files under `pool/`; the two Qwen packages are excluded by
default. `--package <name>` limits the plan to one package. Use
`--include-upstream-exceptions` only for an explicit Qwen mirror test.
Production downloads require `signatureVerified: true` in the inventory.

Create the Pages-side release asset map only after refreshing a verified
inventory and creating the GitHub Release containing the listed assets:

```sh
node tools/make-asset-map.mjs --owner SoryOS-org --repo soryos-apt --tag mirror-2026-12
```

The map generator excludes both Qwen packages and rejects files at or above
GitHub's 2 GiB per-asset limit. The tag must identify an immutable release.
Future package versions should be uploaded to a new immutable release and the
asset map updated to point each `Filename` to the release containing it.

To publish the current verified package mirror, run the manual workflow
**Publish verified LordOS package mirror** in this repository and supply a new
release tag. It verifies the LordOS `InRelease` signature using
`keys/lordos-archive-keyring.gpg`, mirrors every non-Qwen package file into a
draft release, checks each size and SHA256, and publishes the release only when
all assets match. A failed run leaves the release as a draft so the workflow
can resume without overwriting already verified assets. The transfer is about
13.8 GiB for the current captured package set and can take several hours.

## Local repository prototype

```sh
node tools/repo.mjs build --suite stable
node tools/repo.mjs verify --suite stable
node tools/repo.mjs sign --suite stable --key YOUR_SIGNING_KEY_ID
node tools/repo.mjs verify --suite stable --keyring /path/to/public-keyring.gpg
sh tests/local-repo.sh
node --test tests/worker.test.mjs
```

`repo.mjs` creates normal APT metadata over `.deb` files in the local `pool/`.
Private signing keys and generated package files must remain outside Git. The
fixture tests validate the local index format; the Worker tests validate both
routes and metadata forwarding. A real `apt update` / `apt install` test still
requires a deployed Pages site, Worker and GitHub Release.

## Publication status

No GitHub repository, Pages site, Worker or package release has been published
by this workspace yet. The checked-in inventory currently has
`signatureVerified: false`, so it is not suitable for production asset maps or
trusted package metadata. Do not change the ISO's existing APT source until the
new endpoint is live and passes a real APT client test.

The root `apt/` directory remains the existing third-party application
catalog. This `soryos-apt/` directory is the planned Debian package repository
tooling. The LordOS source checkout and local branding/build changes remain
preserved.
