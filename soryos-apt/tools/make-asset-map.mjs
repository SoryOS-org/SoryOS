#!/usr/bin/env node
// Create the Pages-hosted map used by the gateway to redirect relative APT
// Filename values to immutable GitHub Release assets. Requires authenticated
// upstream metadata; never turns an unverified index into release mappings.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(here, '..');
const inventory = JSON.parse(fs.readFileSync(path.join(workspace, 'metadata/lordos-upstream-inventory.json'), 'utf8'));
const exceptions = JSON.parse(fs.readFileSync(path.join(workspace, 'config/upstream-exceptions.json'), 'utf8'));

function option(name, fallback = '') {
  const i = process.argv.indexOf(name);
  return i < 0 ? fallback : process.argv[i + 1] || '';
}
const owner = option('--owner', 'SoryOS-org');
const repo = option('--repo', 'soryos-apt');
const tag = option('--tag');
const output = path.resolve(option('--output', path.join(workspace, 'site/asset-map.json')));
if (inventory.signatureVerified !== true) throw new Error('refusing unsigned or unverified inventory; refresh it with a verified LordOS InRelease first');
if (!tag || !/^[A-Za-z0-9._-]+$/.test(tag)) throw new Error('--tag must be an immutable, URL-safe GitHub Release tag');
for (const value of [owner, repo]) if (!/^[A-Za-z0-9_.-]+$/.test(value)) throw new Error(`invalid GitHub path component: ${value}`);

const excluded = new Set(exceptions.packages);
const assets = {};
const digestByPath = new Map();
const digestByAssetName = new Map();
for (const pkg of inventory.packages) {
  if (excluded.has(pkg.Package)) continue;
  for (const artifact of Object.values(pkg.artifacts)) {
    const filename = artifact.filename;
    if (!filename.startsWith('pool/') || filename.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new Error(`unsafe or unsupported APT Filename: ${filename}`);
    }
    if (artifact.size >= 2 * 1024 ** 3) throw new Error(`${filename} exceeds GitHub's 2 GiB per-asset limit`);
    const previous = digestByPath.get(filename);
    if (previous && previous !== artifact.sha256) throw new Error(`conflicting package data for ${filename}`);
    digestByPath.set(filename, artifact.sha256);
    // GitHub Release uploads normalize '~' to '.' in stored asset names.
    // Preserve APT's signed Filename as the map key, but link to the actual
    // release asset name verified by the publisher.
    const assetName = path.posix.basename(filename).replaceAll('~', '.');
    const sameName = digestByAssetName.get(assetName);
    if (sameName && sameName !== artifact.sha256) throw new Error(`GitHub Release asset name collision: ${assetName}`);
    digestByAssetName.set(assetName, artifact.sha256);
    assets[filename] = `https://github.com/${owner}/${repo}/releases/download/${tag}/${encodeURIComponent(assetName)}`;
  }
}
if (digestByAssetName.size > 1000) throw new Error(`release would contain ${digestByAssetName.size} assets; GitHub allows at most 1000 per release`);

const result = {
  schema: 1,
  repository: `${owner}/${repo}`,
  releaseTag: tag,
  generatedAt: new Date().toISOString(),
  excludedPackages: [...excluded],
  packageFileCount: Object.keys(assets).length,
  assets,
};
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
console.log(`wrote ${output}: ${result.packageFileCount} package files; excluded ${[...excluded].join(', ')}`);
