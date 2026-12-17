#!/usr/bin/env node
// Build a Pages snapshot from LordOS's signed indexes and the published,
// checksum-verified SoryOS Release assets. Pages serves metadata only.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const inventory = JSON.parse(fs.readFileSync(path.join(root, 'metadata/lordos-upstream-inventory.json'), 'utf8'));
const exceptions = JSON.parse(fs.readFileSync(path.join(root, 'config/upstream-exceptions.json'), 'utf8'));
function option(name, fallback = '') {
  const i = process.argv.indexOf(name);
  return i < 0 ? fallback : process.argv[i + 1] || '';
}
const tag = option('--tag');
const output = path.resolve(option('--output', path.join(root, 'site')));
const keyring = path.resolve(option('--keyring', path.join(root, 'keys/lordos-archive-keyring.gpg')));
const owner = 'SoryOS-org';
const repo = 'soryos-apt';
const base = 'https://lordos.org/apt/';
const indexFiles = [
  'main/binary-amd64/Packages.gz',
  'main/binary-arm64/Packages.gz',
];

if (!inventory || inventory.signatureVerified !== true) throw new Error('verified LordOS inventory required');
if (!/^[A-Za-z0-9._-]+$/.test(tag)) throw new Error('--tag must identify a published immutable release');
if (!fs.existsSync(keyring)) throw new Error(`public keyring missing: ${keyring}`);
if (output === path.parse(output).root || output === root) throw new Error(`unsafe output directory: ${output}`);

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000), headers: { 'user-agent': 'SoryOS-APT-Pages/1' } });
  if (!response.ok) throw new Error(`GET ${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}
const inRelease = await get(`${base}dists/stable/InRelease`);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'soryos-pages-inrelease-'));
try {
  const inReleasePath = path.join(temp, 'InRelease');
  fs.writeFileSync(inReleasePath, inRelease);
  execFileSync('gpgv', ['--keyring', keyring, inReleasePath], { stdio: 'inherit' });

  const clear = /^-----BEGIN PGP SIGNED MESSAGE-----\r?\n[^\n]*\r?\n\r?\n([\s\S]*?)\r?\n-----BEGIN PGP SIGNATURE-----/.exec(inRelease.toString('utf8'))?.[1];
  const shaBlock = /(?:^|\n)SHA256:\r?\n([\s\S]*?)(?=\n[A-Za-z][A-Za-z0-9-]*:|$)/.exec(clear || '')?.[1];
  if (!shaBlock) throw new Error('signed InRelease has no SHA256 section');
  const signedFiles = new Map();
  for (const line of shaBlock.split('\n')) {
    const m = /^\s*([a-f0-9]{64})\s+(\d+)\s+(\S+)\s*$/i.exec(line);
    if (m) signedFiles.set(m[3], { sha256: m[1].toLowerCase(), size: Number(m[2]) });
  }

  const site = path.join(output, 'dists/stable');
  for (const relative of indexFiles) {
    const expected = signedFiles.get(relative);
    if (!expected) throw new Error(`InRelease does not sign ${relative}`);
    const bytes = await get(`${base}dists/stable/${relative}`);
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    if (bytes.length !== expected.size || digest !== expected.sha256) throw new Error(`${relative} differs from signed InRelease`);
    const target = path.join(site, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  fs.writeFileSync(path.join(site, 'InRelease'), inRelease);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

// Confirm every ordinary index entry points to an asset that exists in this
// release and carries the same SHA256 before publishing the Pages map.
const release = await (async () => {
  const bytes = await get(`https://api.github.com/repos/${owner}/${repo}/releases/tags/${tag}`);
  return JSON.parse(bytes.toString('utf8'));
})();
if (release.draft || release.tag_name !== tag) throw new Error(`release ${tag} is not published`);
const excluded = new Set(exceptions.packages);
const expectedAssets = new Map();
for (const pkg of inventory.packages) {
  if (excluded.has(pkg.Package)) continue;
  for (const artifact of Object.values(pkg.artifacts)) {
    const name = path.posix.basename(artifact.filename).replaceAll('~', '.');
    const old = expectedAssets.get(name);
    if (old && old.sha256 !== artifact.sha256) throw new Error(`asset name collision: ${name}`);
    expectedAssets.set(name, artifact);
  }
}
const actualAssets = new Map((release.assets || []).map((asset) => [asset.name, asset]));
if (actualAssets.size !== expectedAssets.size) throw new Error(`release contains ${actualAssets.size} assets; expected ${expectedAssets.size}`);
for (const [name, artifact] of expectedAssets) {
  const asset = actualAssets.get(name);
  if (!asset || asset.size !== artifact.size || asset.digest !== `sha256:${artifact.sha256}`) {
    throw new Error(`release asset missing or SHA256 mismatch: ${name}`);
  }
}

const assetMap = { schema: 1, repository: `${owner}/${repo}`, releaseTag: tag, generatedAt: new Date().toISOString(),
  excludedPackages: [...excluded], packageFileCount: 0, assets: {} };
for (const pkg of inventory.packages) {
  if (excluded.has(pkg.Package)) continue;
  for (const artifact of Object.values(pkg.artifacts)) {
    const assetName = path.posix.basename(artifact.filename).replaceAll('~', '.');
    assetMap.assets[artifact.filename] = `https://github.com/${owner}/${repo}/releases/download/${tag}/${encodeURIComponent(assetName)}`;
  }
}
assetMap.packageFileCount = Object.keys(assetMap.assets).length;
fs.mkdirSync(path.join(output, 'keyrings'), { recursive: true });
fs.copyFileSync(keyring, path.join(output, 'keyrings/lordos-archive-keyring.gpg'));
fs.writeFileSync(path.join(output, 'asset-map.json'), `${JSON.stringify(assetMap, null, 2)}\n`);
console.log(`Pages site ready: signed indexes for ${indexFiles.length} architectures, ${assetMap.packageFileCount} package paths, release ${tag}`);
