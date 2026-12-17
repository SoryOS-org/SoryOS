#!/usr/bin/env node
// Mirror authenticated LordOS package files into one immutable SoryOS draft
// Release, then publish it only after every expected asset is present.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const inventory = JSON.parse(fs.readFileSync(path.join(root, 'metadata/lordos-upstream-inventory.json'), 'utf8'));
const exceptions = JSON.parse(fs.readFileSync(path.join(root, 'config/upstream-exceptions.json'), 'utf8'));
const owner = process.env.GITHUB_REPOSITORY_OWNER || 'SoryOS-org';
const repo = process.env.GITHUB_REPOSITORY?.split('/')[1] || 'soryos-apt';
const tag = process.env.RELEASE_TAG || '';
const base = process.env.LORDOS_APT_BASE_URL || 'https://lordos.org/apt/';
const batchSize = Number(process.env.UPLOAD_BATCH_SIZE || 8);
if (inventory.signatureVerified !== true) throw new Error('upstream inventory is not authenticated; run the verified importer before publishing');
if (!/^[A-Za-z0-9._-]+$/.test(tag)) throw new Error('RELEASE_TAG must be an immutable URL-safe tag');
if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 24) throw new Error('UPLOAD_BATCH_SIZE must be 1..24');

function gh(args, { capture = false } = {}) {
  const r = spawnSync('gh', args, { encoding: capture ? 'utf8' : undefined, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`gh ${args[0]} failed with exit ${r.status}`);
  return capture ? r.stdout : '';
}
function safePoolName(filename) {
  const parts = filename.split('/');
  if (parts[0] !== 'pool' || parts.length < 5 || parts.some((x) => !x || x === '.' || x === '..' || x.includes('\\'))) {
    throw new Error(`unsafe or unsupported package path: ${filename}`);
  }
}
// GitHub's release upload endpoint normalizes '~' to '.' in asset names.
// APT keeps the original Filename; the gateway map translates it to this
// storage name. SHA256 is always checked against the signed index.
function releaseAssetName(filename) {
  return path.posix.basename(filename).replaceAll('~', '.');
}
function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = createReadStream(file);
    s.on('data', (b) => h.update(b));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('hex')));
  });
}
function assetRecords() {
  const rows = gh(['api', '--paginate', `repos/${owner}/${repo}/releases?per_page=100`, '--jq', '.[] | @json'], { capture: true })
    .trim().split('\n').filter(Boolean);
  const release = rows.map((row) => JSON.parse(row)).find((item) => item.tag_name === tag);
  if (!release) throw new Error(`draft release ${tag} was not found`);
  if (!release.draft) throw new Error(`release ${tag} already exists as published; refusing to mutate it`);
  return new Map((release.assets || []).map((a) => [a.name, a]));
}

const files = new Map();
const excluded = new Set(exceptions.packages);
for (const pkg of inventory.packages) {
  if (excluded.has(pkg.Package)) continue;
  for (const artifact of Object.values(pkg.artifacts)) {
    safePoolName(artifact.filename);
    if (!Number.isSafeInteger(artifact.size) || artifact.size <= 0 || artifact.size >= 2 * 1024 ** 3) {
      throw new Error(`${artifact.filename}: unsupported size ${artifact.size}; GitHub Release assets must be below 2 GiB`);
    }
    const name = releaseAssetName(artifact.filename);
    const previous = files.get(name);
    if (previous && (previous.sha256 !== artifact.sha256 || previous.filename !== artifact.filename)) {
      throw new Error(`Release asset name collision: ${name}`);
    }
    files.set(name, artifact);
  }
}
if (files.size > 1000) throw new Error(`release contains ${files.size} assets; GitHub permits at most 1000`);

const expected = [...files.entries()].sort(([a], [b]) => a.localeCompare(b));
const totalBytes = expected.reduce((sum, [, a]) => sum + a.size, 0);
console.log(`Publishing ${expected.length} files (${(totalBytes / 1024 ** 3).toFixed(2)} GiB); excluded: ${[...excluded].join(', ')}`);

const present = assetRecords();

const missing = [];
for (const [name, artifact] of expected) {
  const existing = present.get(name);
  if (!existing) { missing.push([name, artifact]); continue; }
  // GitHub provides SHA256 digests for release assets. Require it for safe resume.
  const digest = existing.digest?.replace(/^sha256:/, '').toLowerCase();
  if (!digest || digest !== artifact.sha256) throw new Error(`existing release asset ${name} has no matching GitHub SHA256; draft left intact`);
}
console.log(`Already uploaded and verified: ${present.size - missing.length}/${expected.length}`);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'soryos-apt-release-'));
let uploaded = present.size - missing.length;
if (uploaded < 0) uploaded = 0;
try {
  for (let start = 0; start < missing.length; start += batchSize) {
    const batch = missing.slice(start, start + batchSize);
    const localFiles = [];
    for (const [name, artifact] of batch) {
      const target = path.join(temp, name);
      const partial = `${target}.part`;
      const url = base + artifact.filename.split('/').map(encodeURIComponent).join('/');
      const curl = spawnSync('curl', ['--fail', '--location', '--retry', '5', '--retry-all-errors', '--connect-timeout', '30',
        '--output', partial, url], { stdio: 'inherit' });
      if (curl.error) throw curl.error;
      if (curl.status !== 0) throw new Error(`download failed for ${artifact.filename}; draft retained for resume`);
      const stat = fs.statSync(partial);
      const hash = await sha256(partial);
      if (stat.size !== artifact.size || hash !== artifact.sha256) {
        fs.unlinkSync(partial);
        throw new Error(`${artifact.filename}: downloaded size/SHA256 differs from signed index`);
      }
      fs.renameSync(partial, target);
      localFiles.push(target);
    }
    gh(['release', 'upload', tag, '--repo', `${owner}/${repo}`, ...localFiles]);
    uploaded += localFiles.length;
    console.log(`Uploaded and verified ${uploaded}/${expected.length} assets`);
    for (const f of localFiles) fs.unlinkSync(f);
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

const final = assetRecords();
if (final.size !== expected.length) throw new Error(`release asset count ${final.size}, expected ${expected.length}; draft retained`);
for (const [name, artifact] of expected) {
  const digest = final.get(name)?.digest?.replace(/^sha256:/, '').toLowerCase();
  if (digest !== artifact.sha256) throw new Error(`final GitHub SHA256 mismatch for ${name}; draft retained`);
}
gh(['release', 'edit', tag, '--repo', `${owner}/${repo}`, '--draft=false']);
console.log(`Published https://github.com/${owner}/${repo}/releases/tag/${tag}`);
