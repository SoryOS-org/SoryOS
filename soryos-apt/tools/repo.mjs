#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createReadStream } from 'node:fs';
import { spawnSync } from 'node:child_process';

const HERE = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const config = JSON.parse(fs.readFileSync(path.join(HERE, 'config/repository.json'), 'utf8'));
const args = process.argv.slice(2);
const command = args.shift();
function option(name, fallback) {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args[i + 1];
}
function fail(message) { console.error(`soryos-apt: ${message}`); process.exit(1); }
function run(bin, argv, opts = {}) {
  const r = spawnSync(bin, argv, { encoding: 'utf8', ...opts });
  if (r.error) fail(`${bin} is required: ${r.error.message}`);
  if (r.status !== 0) fail(`${bin} failed${r.stderr ? `: ${r.stderr.trim()}` : ''}`);
  return r.stdout;
}
const root = path.resolve(option('--root', HERE));
const suite = option('--suite', 'stable');
if (!Object.hasOwn(config.suites, suite)) fail(`unknown suite '${suite}' (choose ${Object.keys(config.suites).join(', ')})`);
const suiteDir = path.join(root, 'dists', suite);
const pool = path.join(root, 'pool');

function walkDebs(dir) {
  if (!fs.existsSync(dir)) return [];
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walkDebs(file));
    else if (entry.isFile() && entry.name.endsWith('.deb')) found.push(file);
  }
  return found;
}
function control(file) {
  const raw = run('dpkg-deb', ['-f', file]);
  const fields = new Map();
  let last = '';
  for (const line of raw.replace(/\r/g, '').split('\n')) {
    if (/^[ \t]/.test(line) && last) fields.set(last, `${fields.get(last)}\n${line}`);
    else {
      const m = /^([A-Za-z0-9-]+):[ \t]*(.*)$/.exec(line);
      if (m) { last = m[1]; fields.set(last, m[2]); }
    }
  }
  for (const field of ['Package', 'Version', 'Architecture', 'Description']) {
    if (!fields.has(field)) fail(`${path.basename(file)} has no ${field} field`);
  }
  return fields;
}
function digest(file, algorithm) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = createReadStream(file);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}
async function packageParagraph(file, fields) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  const st = fs.statSync(file);
  let paragraph = '';
  for (const [k, v] of fields) paragraph += `${k}: ${v}\n`;
  paragraph += `Filename: ${rel}\nSize: ${st.size}\nSHA256: ${await digest(file, 'sha256')}\n`;
  return paragraph;
}
async function writePackages(stage, arch) {
  const candidates = walkDebs(pool).map(file => ({ file, fields: control(file) }))
    .filter(p => p.fields.get('Architecture') === arch || p.fields.get('Architecture') === 'all')
    .sort((a, b) => a.fields.get('Package').localeCompare(b.fields.get('Package')) ||
      a.fields.get('Version').localeCompare(b.fields.get('Version')));
  const dir = path.join(stage, 'main', `binary-${arch}`);
  fs.mkdirSync(dir, { recursive: true });
  const paragraphs = [];
  for (const p of candidates) paragraphs.push(await packageParagraph(p.file, p.fields));
  const text = paragraphs.join('\n');
  fs.writeFileSync(path.join(dir, 'Packages'), text);
  fs.writeFileSync(path.join(dir, 'Packages.gz'), zlib.gzipSync(text, { level: 9, mtime: 0 }));
  return candidates.length;
}
async function makeRelease(stage) {
  const files = [];
  function visit(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) visit(f);
      else if (e.name !== 'Release' && e.name !== 'InRelease' && e.name !== 'Release.gpg') files.push(f);
    }
  }
  visit(stage);
  const fields = [
    `Origin: ${config.origin}`, `Label: ${config.label}`, `Suite: ${suite}`,
    `Codename: ${config.suites[suite].codename}`,
    `Architectures: ${config.architectures.join(' ')}`,
    `Components: ${config.components.join(' ')}`,
    `Description: ${config.description}`, 'Date: ' + new Date().toUTCString(), '', 'SHA256:'
  ];
  for (const f of files.sort()) {
    const rel = path.relative(stage, f).split(path.sep).join('/');
    fields.push(` ${await digest(f, 'sha256')} ${String(fs.statSync(f).size).padStart(16)} ${rel}`);
  }
  fs.writeFileSync(path.join(stage, 'Release'), `${fields.join('\n')}\n`);
}
async function build() {
  if (!fs.existsSync(pool)) fail(`no package pool at ${pool}; add .deb files under pool/<component>/<letter>/<package>/`);
  const parent = path.dirname(suiteDir);
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, `.${suite}.stage-`));
  try {
    for (const arch of config.architectures) {
      const n = await writePackages(stage, arch);
      console.log(`${arch}: ${n} package(s)`);
    }
    await makeRelease(stage);
    const old = `${suiteDir}.old-${process.pid}`;
    if (fs.existsSync(suiteDir)) fs.renameSync(suiteDir, old);
    try { fs.renameSync(stage, suiteDir); }
    catch (e) { if (fs.existsSync(old)) fs.renameSync(old, suiteDir); throw e; }
    fs.rmSync(old, { recursive: true, force: true });
    console.log(`built unsigned local metadata: ${suiteDir}`);
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}
function sign() {
  const key = option('--key', '');
  if (!key) fail('sign requires --key <key-id>; keep the private key outside this repository');
  const release = path.join(suiteDir, 'Release');
  if (!fs.existsSync(release)) fail(`missing ${release}; run build first`);
  run('gpg', ['--batch', '--yes', '--local-user', key, '--digest-algo', 'SHA512', '--clearsign', '-o', path.join(suiteDir, 'InRelease'), release]);
  run('gpg', ['--batch', '--yes', '--local-user', key, '--digest-algo', 'SHA512', '--armor', '--detach-sign', '-o', path.join(suiteDir, 'Release.gpg'), release]);
  console.log(`signed ${suiteDir}; verify with the public archive key before publishing`);
}
async function verify() {
  const release = path.join(suiteDir, 'Release');
  if (!fs.existsSync(release)) fail(`missing ${release}`);
  const text = fs.readFileSync(release, 'utf8');
  const section = text.split('\nSHA256:\n')[1];
  if (!section) fail('Release has no SHA256 section');
  const rows = section.trim().split('\n').filter(Boolean);
  for (const row of rows) {
    const m = /^\s*([a-f0-9]{64})\s+(\d+)\s+(.+)$/.exec(row);
    if (!m) fail(`malformed Release checksum row: ${row}`);
    const file = path.resolve(suiteDir, m[3]);
    if (!file.startsWith(`${suiteDir}${path.sep}`) || !fs.existsSync(file)) fail(`missing or unsafe indexed file: ${m[3]}`);
    if (fs.statSync(file).size !== Number(m[2]) || await digest(file, 'sha256') !== m[1]) fail(`checksum mismatch: ${m[3]}`);
  }
  for (const arch of config.architectures) {
    const f = path.join(suiteDir, 'main', `binary-${arch}`, 'Packages');
    if (!fs.existsSync(f)) fail(`missing ${f}`);
    const records = fs.readFileSync(f, 'utf8').split(/\n\n+/).filter(Boolean);
    for (const p of records) {
      const filename = /^Filename: (.+)$/m.exec(p)?.[1];
      const sum = /^SHA256: ([a-f0-9]{64})$/m.exec(p)?.[1];
      if (!filename || !sum) fail(`package record in ${arch} lacks Filename or SHA256`);
      const deb = path.resolve(root, filename);
      if (!deb.startsWith(`${root}${path.sep}`) || !fs.existsSync(deb) || await digest(deb, 'sha256') !== sum) fail(`package file check failed: ${filename}`);
    }
    console.log(`${arch}: ${records.length} index record(s) verified`);
  }
  const keyring = option('--keyring', '');
  if (keyring) {
    if (!fs.existsSync(path.join(suiteDir, 'InRelease')) || !fs.existsSync(path.join(suiteDir, 'Release.gpg'))) fail('signed metadata is incomplete');
    run('gpgv', ['--keyring', path.resolve(keyring), path.join(suiteDir, 'InRelease')]);
    run('gpgv', ['--keyring', path.resolve(keyring), path.join(suiteDir, 'Release.gpg'), release]);
    console.log('Release signatures verified');
  } else if (fs.existsSync(path.join(suiteDir, 'InRelease')) || fs.existsSync(path.join(suiteDir, 'Release.gpg'))) {
    console.log('signature files exist; supply --keyring to verify them');
  } else console.log('metadata is unsigned (expected for local prototype only)');
  console.log('repository metadata and package checksums are consistent');
}

if (command === 'build') await build();
else if (command === 'sign') sign();
else if (command === 'verify') await verify();
else fail('usage: repo.mjs <build|sign|verify> [--root PATH] [--suite stable|testing] [--key ID] [--keyring FILE]');
