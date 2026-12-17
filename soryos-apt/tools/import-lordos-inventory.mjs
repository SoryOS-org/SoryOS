#!/usr/bin/env node
// Imports names and control metadata from the published LordOS indexes for
// planning only. This never creates a SoryOS Packages index or downloads .debs.
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const gunzip = promisify(zlib.gunzip);
const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(here, '..');
const projectRoot = path.resolve(workspace, '..');
const out = path.join(workspace, 'metadata/lordos-upstream-inventory.json');
const allowUnverified = process.argv.includes('--allow-unverified-index');
const keyringArg = process.argv.indexOf('--keyring');
const keyring = keyringArg >= 0 ? path.resolve(process.argv[keyringArg + 1] || '') :
  path.join(projectRoot, 'packaging/keys/lordos-archive-keyring.gpg');
const inReleaseUrl = 'https://lordos.org/apt/dists/stable/InRelease';
const indexes = [
  ['amd64', 'https://lordos.org/apt/dists/stable/main/binary-amd64/Packages.gz'],
  ['arm64', 'https://lordos.org/apt/dists/stable/main/binary-arm64/Packages.gz'],
];

if (!allowUnverified && !fsSync.existsSync(keyring)) {
  throw new Error(`public keyring not found: ${keyring}`);
}
if (!allowUnverified) {
  try { execFileSync('gpgv', ['--version'], { stdio: 'ignore' }); }
  catch { throw new Error('gpgv is required to refresh a trusted inventory; --allow-unverified-index is only for disposable planning data'); }
}

function curl(url) {
  return execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', '45', url], { maxBuffer: 64 * 1024 * 1024 });
}
const inRelease = curl(inReleaseUrl);
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'soryos-apt-inrelease-'));
const inReleasePath = path.join(tempDir, 'InRelease');
await fs.writeFile(inReleasePath, inRelease);
let signatureVerified = false;
if (allowUnverified) {
  console.warn('WARNING: importing package metadata without verifying the LordOS archive signature.');
} else {
  try {
    execFileSync('gpgv', ['--keyring', keyring, inReleasePath], { stdio: 'pipe' });
  } catch (e) {
    await fs.rm(tempDir, { recursive: true, force: true });
    throw new Error(`LordOS InRelease signature could not be verified with ${keyring}; install gpgv or use --allow-unverified-index only for a disposable inventory: ${e.message}`);
  }
  signatureVerified = true;
}
const signedText = inRelease.toString('utf8');
const cleartext = /^-----BEGIN PGP SIGNED MESSAGE-----\r?\n[^\n]*\r?\n\r?\n([\s\S]*?)\r?\n-----BEGIN PGP SIGNATURE-----/.exec(signedText)?.[1];
if (!cleartext) throw new Error('LordOS InRelease is not a clear-signed Release file');
const releaseHashes = new Map();
const shaSection = /(?:^|\n)SHA256:\r?\n([\s\S]*?)(?=\n[A-Za-z][A-Za-z0-9-]*:|$)/.exec(cleartext)?.[1];
if (!shaSection) throw new Error('signed Release has no SHA256 section');
for (const line of shaSection.split('\n')) {
  const m = /^\s*([a-f0-9]{64})\s+(\d+)\s+(\S+)\s*$/i.exec(line);
  if (m) releaseHashes.set(m[3], { sha256: m[1].toLowerCase(), size: Number(m[2]) });
}
const gzipIndexes = new Map();
for (const [arch, url] of indexes) {
  const relative = `main/binary-${arch}/Packages.gz`;
  const expected = releaseHashes.get(relative);
  if (!expected) throw new Error(`signed Release does not list ${relative}`);
  const compressed = curl(url);
  const sha = crypto.createHash('sha256').update(compressed).digest('hex');
  if (compressed.length !== expected.size || sha !== expected.sha256) throw new Error(`${relative} does not match signed Release`);
  gzipIndexes.set(arch, await gunzip(compressed));
}
await fs.rm(tempDir, { recursive: true, force: true });

function parseParagraph(text) {
  const fields = {};
  let current;
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (/^[ \t]/.test(line) && current) fields[current] += `\n${line}`;
    else {
      const match = /^([A-Za-z0-9-]+):[ \t]*(.*)$/.exec(line);
      if (match) { current = match[1]; fields[current] = match[2]; }
    }
  }
  for (const key of ['Package', 'Version', 'Architecture', 'Filename', 'Size', 'SHA256']) {
    if (!fields[key]) throw new Error(`index record missing ${key}`);
  }
  if (!/^[a-f0-9]{64}$/i.test(fields.SHA256) || !/^\d+$/.test(fields.Size)) {
    throw new Error(`invalid size or SHA256 for ${fields.Package}`);
  }
  return fields;
}

const records = new Map();
for (const [indexArch, url] of indexes) {
  const body = gzipIndexes.get(indexArch);
  const paragraphs = body.toString('utf8').split(/\n\n+/).filter(Boolean);
  for (const paragraph of paragraphs) {
    const f = parseParagraph(paragraph);
    const key = `${f.Package}\u0000${f.Version}\u0000${f.Architecture}`;
    let record = records.get(key);
    if (!record) {
      const build = Object.fromEntries(Object.entries(f).filter(([k]) => !['Filename', 'Size', 'SHA256'].includes(k)));
      record = { ...build, indexes: {}, artifacts: {} };
      records.set(key, record);
    }
    if (record.indexes[indexArch]) throw new Error(`duplicate ${f.Package} ${f.Version} in ${indexArch}`);
    record.indexes[indexArch] = true;
    record.artifacts[indexArch] = {
      filename: f.Filename,
      size: Number(f.Size),
      sha256: f.SHA256.toLowerCase(),
    };
  }
}

const packages = [...records.values()].sort((a, b) => a.Package.localeCompare(b.Package) ||
  a.Version.localeCompare(b.Version) || a.Architecture.localeCompare(b.Architecture));
const nameCount = new Set(packages.map(p => p.Package)).size;
const snapshot = {
  schema: 1,
  purpose: 'upstream inventory only; not a SoryOS APT source or trusted package index',
  capturedAt: new Date().toISOString(),
  source: 'https://lordos.org/apt/dists/stable/main/',
  signatureVerified,
  warning: signatureVerified ? undefined : 'Imported without InRelease signature verification; do not use this inventory to produce a trusted public repository.',
  indexArchitectures: Object.fromEntries(indexes.map(([arch, url]) => [arch, url])),
  counts: {
    amd64Records: packages.filter(p => p.indexes.amd64).length,
    arm64Records: packages.filter(p => p.indexes.arm64).length,
    uniquePackageNames: nameCount,
    packageVersionArchitectureRecords: packages.length,
  },
  packages,
};
await fs.mkdir(path.dirname(out), { recursive: true });
await fs.writeFile(out, `${JSON.stringify(snapshot, null, 2)}\n`);
console.log(`wrote ${out}`);
console.log(`${snapshot.counts.uniquePackageNames} names; ${snapshot.counts.amd64Records} amd64 and ${snapshot.counts.arm64Records} arm64 records`);
