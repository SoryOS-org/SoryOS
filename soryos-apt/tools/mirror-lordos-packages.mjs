#!/usr/bin/env node
// Copies the exact .deb files referenced by the captured LordOS indexes into
// this repository's local pool. Names and pool paths are preserved. Nothing
// is uploaded or configured as an APT source by this tool.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(here, '..');
const inventoryPath = path.join(workspace, 'metadata/lordos-upstream-inventory.json');
const inventory = JSON.parse(fs.readFileSync(inventoryPath, 'utf8'));
const exceptions = JSON.parse(fs.readFileSync(path.join(workspace, 'config/upstream-exceptions.json'), 'utf8'));
const download = process.argv.includes('--download');
const allowUnverified = process.argv.includes('--allow-unverified-index');
const includeExceptions = process.argv.includes('--include-upstream-exceptions');
const packageArg = process.argv.indexOf('--package');
const packageFilter = packageArg >= 0 ? process.argv[packageArg + 1] : '';
if (packageArg >= 0 && (!packageFilter || packageFilter.startsWith('--'))) throw new Error('--package requires a package name');
if (download && inventory.signatureVerified !== true && !allowUnverified) {
  throw new Error('the inventory has no verified InRelease signature; verify the upstream indexes first (or use --allow-unverified-index for a disposable test only)');
}
const base = 'https://lordos.org/apt/';
const files = new Map();

for (const pkg of inventory.packages.filter(p => (!packageFilter || p.Package === packageFilter) &&
  (includeExceptions || !exceptions.packages.includes(p.Package)))) {
  for (const artifact of Object.values(pkg.artifacts)) {
    if (!['pool/main/', 'pool/catalog/', 'pool/rpi/'].some(prefix => artifact.filename.startsWith(prefix))) {
      throw new Error(`unexpected pool path: ${artifact.filename}`);
    }
    const segments = artifact.filename.split('/');
    if (segments.some(x => !x || x === '.' || x === '..')) throw new Error(`unsafe pool path: ${artifact.filename}`);
    const previous = files.get(artifact.filename);
    if (previous && (previous.sha256 !== artifact.sha256 || previous.size !== artifact.size)) {
      throw new Error(`upstream index collision for ${artifact.filename}`);
    }
    files.set(artifact.filename, artifact);
  }
}

const list = [...files.entries()].sort(([a], [b]) => a.localeCompare(b));
const bytes = list.reduce((n, [, f]) => n + f.size, 0);
console.log(`Indexed source files: ${list.length}`);
console.log(`Transfer size: ${(bytes / 1024 ** 3).toFixed(2)} GiB`);
if (!download) {
  console.log(packageFilter ? `Package filter: ${packageFilter}` : `Package filter: all except ${includeExceptions ? 'none' : exceptions.packages.join(', ')}`);
  if (!includeExceptions) console.log(`Kept on LordOS: ${exceptions.packages.join(', ')}`);
  console.log('Plan only. Add --download to mirror the files into soryos-apt/pool/.');
  process.exit(0);
}
if (allowUnverified) console.warn('WARNING: downloading from an index snapshot whose archive signature was not verified.');

function hash(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = createReadStream(file);
    s.on('data', b => h.update(b));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('hex')));
  });
}
function runCurl(url, partial, resume) {
  const args = ['-fL', '--retry', '3', '--retry-all-errors', '--output', partial];
  if (resume) args.push('--continue-at', '-');
  args.push(url);
  return spawnSync('curl', args, { stdio: 'inherit' });
}

let completed = 0;
for (const [relative, artifact] of list) {
  const target = path.join(workspace, ...relative.split('/'));
  const partial = `${target}.part`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) {
    const st = fs.statSync(target);
    if (st.size !== artifact.size || await hash(target) !== artifact.sha256) {
      throw new Error(`existing file differs from indexed upstream package; left untouched: ${relative}`);
    }
    completed++;
    continue;
  }
  if (fs.existsSync(partial) && fs.statSync(partial).size > artifact.size) fs.rmSync(partial);
  const url = base + relative.split('/').map(encodeURIComponent).join('/');
  let result = runCurl(url, partial, fs.existsSync(partial));
  if (result.error) throw result.error;
  if (result.status !== 0 && fs.existsSync(partial)) {
    // Some mirrors do not support byte-range resumes. Restart only the
    // incomplete temporary download; never delete or overwrite a verified .deb.
    fs.rmSync(partial);
    result = runCurl(url, partial, false);
  }
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`curl failed for ${relative} (exit ${result.status}); rerun --download to resume`);
  const st = fs.statSync(partial);
  if (st.size !== artifact.size || await hash(partial) !== artifact.sha256) {
    fs.rmSync(partial);
    throw new Error(`download size/SHA256 mismatch for ${relative}; partial removed`);
  }
  fs.renameSync(partial, target);
  completed++;
  if (completed % 10 === 0 || completed === list.length) {
    console.log(`Mirrored ${completed}/${list.length} packages`);
  }
}
console.log(`Mirror complete: ${completed}/${list.length}; files kept at their upstream pool paths.`);
