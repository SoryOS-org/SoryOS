#!/usr/bin/env node
// Local, serial LordOS build driver. The project's Makefiles remain the source of truth for native dependencies.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoKey = crypto.createHash('sha256').update(repo).digest('hex').slice(0, 16);
const cacheRoot = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'lordos-build-manager', repoKey);
const statePath = path.join(cacheRoot, 'state.json');
const logsDir = path.join(cacheRoot, 'logs');
const helperBin = path.join(cacheRoot, 'bin');
const isoWork = path.join(cacheRoot, 'iso');
// Respect the actual dependency graph and the requested local workflow: pinned sources first,
// then native executables/libraries, then the app/theme bundles, and only then package the ISO.
const stages = ['sources', 'native', 'frontend', 'iso'];
// Publication APT : les mêmes sources, la compilation native et les bundles du bureau,
// puis uniquement les paquets .deb cœur dans iso/out/, sans chroot ni ISO ni QEMU.
const packageStages = ['sources', 'native', 'frontend', 'packages'];
const stageInfo = {
  frontend: { title: 'Préparer le bureau', detail: 'générer les thèmes, assets et manifestes' },
  sources: { title: 'Vérifier les sources lourdes', detail: 'audio.cpp, NCNN et whisper.cpp' },
  native: { title: 'Compiler LordOS', detail: 'un seul job Make/CMake à la fois' },
  packages: { title: 'Construire les paquets .deb', detail: 'paquets cœur dans iso/out/, sans ISO ni modèle IA' },
  iso: { title: 'Assembler l’ISO', detail: 'construire le système Debian live et vérifier son checksum' },
};
const minAvailableMb = Number.parseInt(process.env.LORDOS_BUILD_MIN_AVAILABLE_MB || '768', 10);
let ncnnTreeHashCache;
const frontendCommonHashes = new Map();
let activeChild;
let activeChildDetached = false;
let signalRequested;

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    signalRequested ||= sig;
    if (activeChild?.pid) {
      const childSignal = sig === 'SIGTERM' ? 'SIGTERM' : 'SIGINT';
      if (activeChildDetached) {
        try { process.kill(-activeChild.pid, childSignal); }
        catch { activeChild.kill(childSignal); }
      } else activeChild.kill(childSignal);
    }
  });
}

function usage() {
  console.log(`LordOS local build manager

Usage: ./build-manager <command>

Commands:
  plan [packages]  Afficher les étapes (ISO ou paquets seuls) et les limites de ressources
  doctor           Vérifier Debian 13, les outils et les dépendances
  run              Construire les étapes nécessaires, puis proposer QEMU
  resume           Reprendre à l’étape échouée ou modifiée
  packages         Construire sources, natif, bureau et paquets .deb cœur (sans ISO ni QEMU)
  packages-status  Afficher l’avancement du build des paquets .deb (sans ISO)
  status           Afficher l’avancement et la prochaine étape
  logs [étape]     Afficher le journal récent d’une étape (dont packages)
  qemu [iso]       Démarrer une ISO dans QEMU si disponible
  clean            Supprimer l’état et les journaux du manager seulement

Environment:
  LORDOS_BUILD_MIN_AVAILABLE_MB  memory reserve before/during native and ISO builds (default 768 MiB)
  XDG_CACHE_HOME                 optional parent folder for manager state/logs and the ISO work tree`);
}

function bar(done, total = stages.length, width = 20) {
  const filled = Math.round((done / total) * width);
  return `[${'='.repeat(filled)}${'.'.repeat(width - filled)}] ${Math.round((done / total) * 100)}%`;
}

function elapsed(started, ended = Date.now()) {
  const seconds = Math.max(0, Math.round((ended - new Date(started).getTime()) / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function stateWord(status) {
  return ({ valid: 'à jour', succeeded: 'terminé', stale: 'à reconstruire', running: 'en cours', failed: 'échoué', interrupted: 'interrompu', pending: 'à faire' })[status] || status;
}

function readState() {
  try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); }
  catch { return { version: 1, repo, stages: {} }; }
}

function writeState(state) {
  fs.mkdirSync(cacheRoot, { recursive: true });
  const tmp = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, statePath);
}

function hashFileTree(paths, excludes = new Set()) {
  const hash = crypto.createHash('sha256');
  const addFile = (file, relative) => {
    if (excludes.has(relative) || relative.split(path.sep).some((part) => excludes.has(part))) return;
    let stat;
    try { stat = fs.lstatSync(file); } catch { return; }
    hash.update(relative).update('\0').update(String(stat.mode)).update('\0');
    if (stat.isSymbolicLink()) { hash.update(fs.readlinkSync(file)); return; }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(file).sort()) addFile(path.join(file, entry), path.join(relative, entry));
    } else if (stat.isFile()) {
      hash.update(fs.readFileSync(file));
    }
  };
  for (const rel of paths) addFile(path.join(repo, rel), rel);
  return hash.digest('hex');
}

function hashText(...parts) {
  const hash = crypto.createHash('sha256');
  for (const part of parts) hash.update(String(part)).update('\0');
  return hash.digest('hex');
}

function commandVersion(command, args = ['--version']) {
  const r = spawnSync(command, args, { cwd: repo, encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? (r.stdout || r.stderr).trim().split('\n')[0] : 'missing';
}

function treeStamp(rel, omitBuild = false) {
  const omit = new Set(['.git', 'node_modules', '.cache']);
  if (omitBuild) omit.add('build');
  return hashFileTree([rel], omit);
}

function ncnnTreeStamp() {
  if (ncnnTreeHashCache === undefined) ncnnTreeHashCache = hashFileTree(['third_party/ncnn']);
  return ncnnTreeHashCache;
}

function gitStamp(rel) {
  const git = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const head = git.status === 0 ? git.stdout.trim() : 'no-git-head';
  let changed = '';
  const diff = spawnSync('git', ['-C', repo, 'diff', '--binary', 'HEAD', '--', rel], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  if (diff.status === 0) changed = diff.stdout.toString('base64');
  return crypto.createHash('sha256').update(head).update(changed).digest('hex');
}

function sourceRevision(dir, marker) {
  const full = path.join(repo, dir);
  if (fs.existsSync(path.join(full, '.git'))) {
    const r = spawnSync('git', ['-C', full, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
    const status = spawnSync('git', ['-C', full, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (r.status === 0) return `${r.stdout.trim()}:${status.status === 0 && !status.stdout ? 'clean' : crypto.createHash('sha256').update(status.stdout || '').digest('hex')}`;
  }
  try { return fs.readFileSync(path.join(full, marker), 'utf8').trim(); } catch { return 'missing'; }
}

function packageStamp() {
  const r = spawnSync('dpkg-query', ['-W', '-f=${binary:Package}=${Version}\n'], { encoding: 'utf8' });
  if (r.status !== 0) return 'dpkg-unavailable';
  const names = /^(build-essential|clang|cmake|debootstrap|dpkg-dev|gcc|g\+\+|lib.*-dev|make|nodejs|npm|pkg-config|python3|squashfs-tools|xorriso|grub.*|mtools|dosfstools|lintian)=/;
  return r.stdout.split('\n').filter((line) => names.test(line)).sort().join('\n');
}

function rcloneStamp() {
  const dir = path.join(isoWork, 'out');
  try {
    const files = fs.readdirSync(dir).filter((f) => /^lordos-rclone_.*_amd64\.deb$/.test(f)).sort();
    return files.map((f) => `${f}:${fs.statSync(path.join(dir, f)).size}:${fs.statSync(path.join(dir, f)).mtimeMs}`).join('\n') || 'no-rclone-cache';
  } catch { return 'no-rclone-cache'; }
}

function nativeConfigStamp() {
  const names = ['CC', 'CXX', 'CFLAGS', 'CPPFLAGS', 'LDFLAGS', 'GPU', 'RELEASE', 'SESSIOND', 'MEDIA', 'DOCHELPER', 'OCRHELPER', 'TTSHELPER', 'TTS_VULKAN', 'UPSCALEHELPER', 'STTHELPER', 'BPF'];
  const env = names.map((name) => `${name}=${process.env[name] || ''}`).join('\n');
  return crypto.createHash('sha256').update(hashFileTree(['server/Makefile', 'server/mk'])).update(env)
    .update(`resolved-TTS_VULKAN=${ttsVulkanMode()}\n`)
    .update([commandVersion('cc'), commandVersion('c++'), packageStamp()].join('\n')).digest('hex');
}

function frontendTargetNames() {
  const themes = fs.readdirSync(path.join(repo, 'themes'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(repo, 'themes', e.name, 'index.jsx')))
    .map((e) => `theme:${e.name}`).sort();
  const isolated = fs.readdirSync(path.join(repo, 'apps'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .filter((e) => {
      try { return JSON.parse(fs.readFileSync(path.join(repo, 'apps', e.name, 'manifest.json'), 'utf8')).process === 'isolated'; }
      catch { return false; }
    })
    .map((e) => `sysapp:${e.name}`).sort();
  return [...themes, 'app-host', 'theme-host', ...isolated];
}

function frontendCommonStamp(kind) {
  if (frontendCommonHashes.has(kind)) return frontendCommonHashes.get(kind);
  const packageInputs = ['package.json', 'package-lock.json', 'tools/build-theme.mjs', 'tools/react-stop-patch.mjs'];
  const common = kind === 'theme'
    ? ['apps', 'sdk', 'runtime', ...packageInputs]
    : kind === 'app-host'
      ? ['sdk', 'runtime', ...packageInputs]
      : kind === 'theme-host'
        ? ['sdk', 'runtime', ...packageInputs]
        : packageInputs;
  const hash = hashText(hashFileTree(common, new Set(['node_modules', '.git', 'build'])),
    commandVersion('node'), commandVersion(path.join(repo, 'node_modules/.bin/esbuild')),
    kind === 'theme' || kind === 'theme-host' ? process.env.LORD_NOMINIFY || '' : '',
    kind === 'theme' || kind === 'theme-host' ? process.env.LORD_SOURCEMAP || '' : '');
  frontendCommonHashes.set(kind, hash);
  return hash;
}

function frontendTargetFingerprint(target) {
  if (target.startsWith('theme:')) {
    const name = target.slice('theme:'.length);
    return hashText(target, frontendCommonStamp('theme'), hashFileTree([`themes/${name}`], new Set(['theme.bundle.js', 'theme.bundle.js.map', '.git', 'node_modules', 'build'])));
  }
  if (target === 'app-host' || target === 'theme-host') return hashText(target, frontendCommonStamp(target));
  if (target.startsWith('sysapp:')) {
    const id = target.slice('sysapp:'.length);
    const locales = [];
    const localeRoot = path.join(repo, 'assets/locales');
    for (const lang of fs.readdirSync(localeRoot).sort()) {
      const file = path.join(localeRoot, lang, `${id}.json`);
      if (fs.existsSync(file)) locales.push(path.relative(repo, file));
    }
    return hashText(target, frontendCommonStamp('sysapp'), hashFileTree([`apps/${id}`, ...locales], new Set(['node_modules', '.git', 'build'])));
  }
  return 'unknown-target';
}

function frontendTargetOutputs(target) {
  if (target.startsWith('theme:')) return [`themes/${target.slice(6)}/theme.bundle.js`];
  if (target === 'app-host') return ['assets/app-host.bundle.js'];
  if (target === 'theme-host') return ['assets/theme-host.bundle.js'];
  if (target.startsWith('sysapp:')) {
    const id = target.slice(7);
    return [`assets/sysapps/${id}/app.js`, `assets/sysapps/${id}/manifest.json`, ...fs.readdirSync(path.join(repo, 'assets/locales')).sort()
      .map((lang) => `assets/locales/${lang}/${id}.json`).filter((f) => fs.existsSync(path.join(repo, f)))
      .map((f) => `assets/sysapps/${id}/locales/${path.basename(path.dirname(f))}.json`)];
  }
  return [];
}

function targetOutputFingerprint(target) {
  const paths = frontendTargetOutputs(target);
  if (!paths.length || paths.some((f) => !fs.existsSync(path.join(repo, f)) || !fs.statSync(path.join(repo, f)).isFile() || fs.statSync(path.join(repo, f)).size === 0)) return null;
  return hashFileTree(paths);
}

function isoArtifactFromDisk() {
  try {
    const out = path.join(isoWork, 'out');
    const name = fs.readdirSync(out).find((f) => /^lordos-live-.*-amd64\.iso$/.test(f));
    if (!name) return null;
    const iso = path.join(out, name);
    const stat = fs.statSync(iso);
    const match = /^([a-f\d]{64})\s+\*?([^\s]+)$/i.exec(fs.readFileSync(`${iso}.sha256`, 'utf8').trim());
    if (!stat.size || !match || match[2] !== name) return null;
    return { name, size: stat.size, mtimeMs: stat.mtimeMs, sha256: match[1].toLowerCase() };
  } catch { return null; }
}

function debArch() {
  const r = spawnSync('dpkg', ['--print-architecture'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : 'amd64';
}

function hwdataPackageName() {
  try {
    const head = fs.readFileSync(path.join(repo, 'assets/hwreport/snapshot.json'), 'utf8').slice(0, 200);
    const generated = /"generated":"(\d{4}-\d{2}-\d{2})"/.exec(head)?.[1];
    if (!generated) return null;
    let version = generated.replace(/-/g, '.');
    if (process.env.HWDATA_SERIAL) version += `.${process.env.HWDATA_SERIAL}`;
    return `lordos-hwdata_${version}_all.deb`;
  } catch { return null; }
}

// The six core packages built by the publication flow (never an AI model package).
function packageArtifactsFromDisk() {
  try {
    const out = path.join(isoWork, 'out');
    const names = fs.readdirSync(out);
    const version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
    const arch = debArch();
    const rcloneSource = fs.readFileSync(path.join(repo, 'tools/iso/mkdeb-rclone.sh'), 'utf8');
    const rcloneVersion = /^RCLONE_VERSION=(.+)$/m.exec(rcloneSource)?.[1]?.trim();
    const rcloneRev = process.env.PKG_REV || '1';
    const themesManifest = fs.readFileSync(path.join(repo, 'code-manifest.d/lordos-themes.json'), 'utf8');
    const themesVersion = /"version":\s*"([^"]+)"/.exec(themesManifest)?.[1];
    const themesPackage = themesVersion && (themesVersion === version || themesVersion.startsWith(`${version}+t`))
      ? `lordos-themes_${themesVersion}_all.deb` : null;
    const hwdata = hwdataPackageName();
    if (!version || !rcloneVersion || !hwdata || !themesPackage) return null;
    const selected = [
      `lordos_${version}_${arch}.deb`,
      hwdata,
      themesPackage,
      `lordos-rclone_${rcloneVersion}-${rcloneRev}_${arch}.deb`,
      `lordos-machines_${version}_${arch}.deb`,
      `lordos-databases_${version}_${arch}.deb`,
    ];
    if (selected.length !== 6 || !selected.every((name) => names.includes(name))) return null;
    return selected.sort().map((name) => {
      const file = path.join(out, name);
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size === 0) throw new Error('empty package');
      const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      return { name, size: stat.size, mtimeMs: stat.mtimeMs, sha256 };
    });
  } catch { return null; }
}

function frontendTargetIsCurrent(state, target) {
  const row = state.components?.frontend?.[target];
  return !!row && row.status === 'succeeded' && row.fingerprint === frontendTargetFingerprint(target) &&
    row.outputFingerprint && row.outputFingerprint === targetOutputFingerprint(target);
}

function fingerprint(stage) {
  const toolchain = [commandVersion('node'), commandVersion('npm'), commandVersion('make'), commandVersion('cmake'), commandVersion('cc'), commandVersion('c++')].join('\n');
  if (stage === 'frontend') return hashText(...frontendTargetNames().map((target) => `${target}:${frontendTargetFingerprint(target)}`), hashFileTree(['tools/code-manifest.mjs']));
  if (stage === 'sources') return hashFileTree(['tools/stt/fetch-whispercpp.sh', 'tools/tts/fetch-audiocpp.sh', 'tools/upscale/fetch-ncnn.sh']);
  if (stage === 'native') {
    const src = treeStamp('server', true);
    const buildFlags = hashFileTree(['server/Makefile', 'server/mk', 'third_party/quickjs', 'third_party/stb', 'third_party/wayland', 'third_party/plasma-wayland-protocols']);
    const upstreams = [sourceRevision('third_party/ncnn', '.lordos-ncnn'), ncnnTreeStamp(), sourceRevision('third_party/audiocpp', '.lordos-source'), sourceRevision('third_party/whispercpp', '.lordos-source')].join('\n');
    return crypto.createHash('sha256').update(src).update(buildFlags).update(upstreams).update(toolchain).update(nativeConfigStamp()).digest('hex');
  }
  const nativeState = fingerprint('native');
  const frontendState = fingerprint('frontend');
  if (stage === 'packages') {
    // Publication APT : les scripts de paquets et leurs entrées, jamais tools/iso/build.sh.
    const packageInputs = hashFileTree(['tools/iso', 'packaging', 'assets', 'themes', 'package.json', 'code-manifest.json', 'code-manifest.d/lordos-themes.json'],
      new Set(['build.sh', 'build-arm64.sh', 'build-ova.sh']));
    return crypto.createHash('sha256').update(packageInputs).update(nativeState).update(frontendState).update(rcloneStamp()).update(packageStamp()).digest('hex');
  }
  const isoInputs = hashFileTree(['tools/iso', 'tools/release', 'packaging', 'assets', 'themes', 'package.json', 'tools/iso/build.sh']);
  return crypto.createHash('sha256').update(isoInputs).update(nativeState).update(frontendState).update(rcloneStamp()).update(packageStamp()).digest('hex');
}

function sourcePresent() {
  try {
    const ncnn = fs.readFileSync(path.join(repo, 'third_party/ncnn/.lordos-ncnn'), 'utf8').trim();
    const audio = sourceRevision('third_party/audiocpp', '.lordos-source');
    const whisper = sourceRevision('third_party/whispercpp', '.lordos-source');
    return fs.existsSync(path.join(repo, 'third_party/audiocpp/include/audiocpp.h')) &&
      fs.existsSync(path.join(repo, 'third_party/whispercpp/include/whisper.h')) &&
      audio === '3bbbd1d28eb8a88b202907dc102595e762340b1c:clean' &&
      whisper === 'd1be6fde11ac6e0407606b4e42fe72d34add8037:clean' &&
      ncnn === '20261020 699d9acc67489eee0993a551ca1ebc247bbf0f4e33babe1dec810e6a9a52b988';
  } catch { return false; }
}

function requiredNativeOutputs() {
  const required = new Set();
  const main = fs.readFileSync(path.join(repo, 'tools/iso/mkdeb.sh'), 'utf8');
  for (const match of main.matchAll(/\[ -x server\/build\/([A-Za-z0-9_.-]+) \] \|\|/g)) required.add(match[1]);
  const helperList = main.match(/for h in([\s\S]*?); do/);
  for (const match of helperList?.[1]?.matchAll(/(?:^|\s)([A-Za-z0-9_.-]+):/g) || []) required.add(match[1]);
  const machines = fs.readFileSync(path.join(repo, 'tools/iso/mkdeb-machines.sh'), 'utf8');
  const machineList = machines.match(/for b in ([^;]+); do/);
  for (const name of machineList?.[1]?.trim().split(/\s+/) || []) required.add(name);
  required.add('lordos-guest-win.exe');
  required.add('lordos-guest-tools.iso');
  const databases = fs.readFileSync(path.join(repo, 'tools/iso/mkdeb-databases.sh'), 'utf8');
  for (const match of databases.matchAll(/\[ -x server\/build\/([A-Za-z0-9_.-]+) \] \|\|/g)) required.add(match[1]);
  return [...required];
}

function outputs(stage, state = readState()) {
  if (stage === 'frontend') {
    const files = ['code-manifest.json', 'code-manifest.d/lordos-themes.json'];
    const manifestsExist = files.every((f) => fs.existsSync(path.join(repo, f)));
    const componentsExist = frontendTargetNames().every((target) => frontendTargetIsCurrent(state, target));
    if (!manifestsExist || !componentsExist) return false;
    const check = spawnSync('node', ['tools/code-manifest.mjs', '--check'], { cwd: repo, stdio: 'ignore' });
    return check.status === 0;
  }
  if (stage === 'sources') return sourcePresent();
  if (stage === 'native') {
    const required = requiredNativeOutputs();
    const allPresent = required.every((f) => {
      const file = path.join(repo, 'server/build', f);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size === 0) return false;
      return f.endsWith('.exe') || f.endsWith('.iso') || (stat.mode & 0o111) !== 0;
    });
    return allPresent && !fs.readFileSync(path.join(repo, 'server/build/lord-netperm'), 'utf8').includes('fw.bpfNotBuilt') && ['server/build/ncnn-sdk/lib/libncnn.a', 'server/build/lib/tts/libaudiocpp.so.0', 'server/build/lib/stt/libwhisper.so.1'].every((f) => {
      const stat = fs.statSync(path.join(repo, f), { throwIfNoEntry: false }); return !!stat?.isFile() && stat.size > 0;
    });
  }
  if (stage === 'packages') {
    const current = packageArtifactsFromDisk();
    const saved = state.stages?.packages?.artifacts;
    return !!current && !!saved && JSON.stringify(current) === JSON.stringify(saved);
  }
  const artifact = isoArtifactFromDisk();
  const saved = state.stages?.iso?.artifact;
  return !!artifact && !!saved && saved.name === artifact.name && saved.size === artifact.size && saved.mtimeMs === artifact.mtimeMs && saved.sha256 === artifact.sha256;
}

function stageFingerprint(stage) {
  if (stage === 'sources') return `${fingerprint(stage)}:${sourceRevision('third_party/ncnn', '.lordos-ncnn')}:${ncnnTreeStamp()}:${sourceRevision('third_party/audiocpp', '.lordos-source')}:${sourceRevision('third_party/whispercpp', '.lordos-source')}`;
  if (stage === 'native') return `${fingerprint(stage)}:${sourceRevision('third_party/ncnn', '.lordos-ncnn')}:${ncnnTreeStamp()}:${sourceRevision('third_party/audiocpp', '.lordos-source')}:${sourceRevision('third_party/whispercpp', '.lordos-source')}`;
  return fingerprint(stage);
}

function memoryAvailableMb() {
  try {
    const text = fs.readFileSync('/proc/meminfo', 'utf8');
    const available = text.match(/^MemAvailable:\s+(\d+)\s+kB/m);
    return available ? Math.floor(Number(available[1]) / 1024) : Infinity;
  } catch { return Infinity; }
}

function totalMemoryMb() {
  try {
    const text = fs.readFileSync('/proc/meminfo', 'utf8');
    const total = text.match(/^MemTotal:\s+(\d+)\s+kB/m);
    return total ? Math.floor(Number(total[1]) / 1024) : Infinity;
  } catch { return Infinity; }
}

function ttsVulkanMode() {
  if (process.env.TTS_VULKAN === '0' || process.env.TTS_VULKAN === '1') return process.env.TTS_VULKAN;
  return totalMemoryMb() >= 8192 && memoryAvailableMb() >= 6144 ? '1' : '0';
}

function stageRows(state, verifyFreshness = false, flow = stages) {
  return flow.map((name) => {
    const row = state.stages?.[name];
    if (!row || row.status !== 'succeeded') return { name, status: row?.status || 'pending', row };
    if (!verifyFreshness) return { name, status: outputs(name, state) ? 'succeeded' : 'stale', row };
    let valid = false;
    try { valid = row?.status === 'succeeded' && row.fingerprint === stageFingerprint(name) && outputs(name, state); } catch { valid = false; }
    const status = valid ? 'valid' : (row?.status === 'succeeded' ? 'stale' : (row?.status || 'pending'));
    return { name, status, row };
  });
}

function printPlan(state, packagesOnly = false) {
  const flow = packagesOnly ? packageStages : stages;
  console.log(`Dépôt : ${repo}`);
  let debianVersion = 'pas Debian';
  try { debianVersion = fs.readFileSync('/etc/debian_version', 'utf8').trim(); } catch { /* host */ }
  console.log(`Node : ${commandVersion('node')} | Debian : ${debianVersion}`);
  console.log(`Mémoire disponible : ${memoryAvailableMb()} MiB | réserve : ${minAvailableMb} MiB | compilateurs actifs : 1 | jobs Make/CMake : 1`);
  console.log(`Vulkan pour la voix audio.cpp : ${ttsVulkanMode() === '1' ? 'activé' : 'désactivé automatiquement pour limiter la RAM (backend CPU conservé)'}`);
  console.log(`\nÉtapes exécutées l’une après l’autre${packagesOnly ? ' (paquets cœur seulement, sans ISO)' : ''} (Make conserve le graphe interne des dépendances) :`);
  for (const [i, row] of stageRows(state, true, flow).entries()) {
    const info = stageInfo[row.name];
    console.log(`  ${i + 1}/${flow.length}  ${info.title} — ${info.detail} [${stateWord(row.status)}]`);
  }
  const targets = frontendTargetNames();
  const rebuild = targets.filter((target) => !frontendTargetIsCurrent(state, target));
  console.log(`  Bundles du bureau : ${rebuild.length}/${targets.length} à reconstruire${rebuild.length ? ` (${rebuild.join(', ')})` : ''}.`);
  if (packagesOnly) {
    console.log('  Sortie : les six paquets cœur .deb dans iso/out/ — aucune ISO, aucun QEMU, aucun modèle IA.');
  } else {
    console.log('  Après l’ISO : test QEMU interactif facultatif.');
  }
  console.log('Parallélisme : 1 compilation; le nproc privé limite aussi les appels CMake imbriqués.');
}

function checkCommand(command, args = ['--version']) {
  const r = spawnSync(command, args, { cwd: repo, stdio: 'ignore' });
  return r.status === 0;
}

function commandExists(command) {
  const r = spawnSync('sh', ['-c', 'command -v "$1" >/dev/null 2>&1', 'sh', command], { stdio: 'ignore' });
  return r.status === 0;
}

function doctor({ packagesOnly = false } = {}) {
  const debianRoot = '/opt/sory-runtime/rootfs';
  const installedDebian = (() => {
    try { return fs.readFileSync(path.join(debianRoot, 'etc/debian_version'), 'utf8').trim(); }
    catch { return ''; }
  })();
  const runningDebian13 = fs.existsSync('/etc/debian_version') && fs.readFileSync('/etc/debian_version', 'utf8').startsWith('13');
  const packageTools = ['dpkg-deb', 'gpg', 'unzip', 'curl', 'git', 'sha256sum', 'objdump', 'strip'];
  const isoCommands = ['debootstrap', 'mksquashfs', 'xorriso', 'grub-mkrescue', 'mformat', 'dpkg-deb', 'lintian', 'gpg', 'unzip', 'curl', 'git', 'sha256sum', 'objdump', 'strip'];
  const missingPackageTools = packageTools.filter((command) => !commandExists(command));
  const missingIsoCommands = packagesOnly ? [] : isoCommands.filter((command) => !commandExists(command));
  const missingGrubDirs = packagesOnly ? [] : ['/usr/lib/grub/x86_64-efi', '/usr/lib/grub/i386-pc'].filter((dir) => !fs.existsSync(dir));
  const mingwCommands = ['x86_64-w64-mingw32-gcc-posix', 'x86_64-w64-mingw32-gcc'];
  const missingMingwCommands = mingwCommands.filter((command) => !commandExists(command));
  const vulkanRequired = ttsVulkanMode() === '1';
  const checks = [
    ['Node.js', checkCommand('node')], ['npm', checkCommand('npm')], ['GNU Make', checkCommand('make')],
    ['compilateurs C/C++', checkCommand('cc') && checkCommand('c++')], ['CMake', checkCommand('cmake')],
    ['pkg-config', checkCommand('pkg-config')], ['outils Debian (dpkg)', checkCommand('dpkg-query', ['--version'])],
    ['session de compilation sous Debian 13', runningDebian13],
    ['esbuild npm déjà installé', fs.existsSync(path.join(repo, 'node_modules/.bin/esbuild'))],
    ['dépendances Wayland', checkCommand('pkg-config', ['--exists', 'wayland-server', 'wayland-client', 'xkbcommon']) && commandExists('wayland-scanner') && fs.existsSync('/usr/share/wayland-protocols/stable/xdg-shell/xdg-shell.xml')],
    ['dépendances GPU (GBM/EGL/GLES)', checkCommand('pkg-config', ['--exists', 'gbm', 'egl', 'glesv2'])],
    ['dépendances WebRTC (TLS/SRTP/SCTP)', checkCommand('pkg-config', ['--exists', 'openssl', 'libsrtp2', 'usrsctp'])],
    ['dépendances FreeRDP 3', checkCommand('pkg-config', ['--exists', 'freerdp3', 'freerdp-client3', 'winpr3'])],
    ['dépendances FFmpeg et VA', checkCommand('pkg-config', ['--exists', 'libavcodec', 'libavformat', 'libavutil', 'libswscale', 'libswresample', 'libva', 'libva-drm'])],
    ['dépendances document/OCR/PipeWire/systemd', checkCommand('pkg-config', ['--exists', 'poppler-glib', 'libarchive', 'cairo-pdf', 'cairo-ft', 'freetype2', 'fontconfig', 'tesseract', 'libpipewire-0.3', 'libsystemd'])],
    ['outils Vulkan/glslc', !vulkanRequired || (checkCommand('pkg-config', ['--exists', 'vulkan']) && checkCommand('glslc', ['--version']))],
    ...(packagesOnly
      ? [['outils de paquetage Debian', missingPackageTools.length === 0]]
      : [['outils ISO et paquet rclone signé', missingIsoCommands.length === 0 && missingGrubDirs.length === 0]]),
    ['compilateur MinGW pour outils Windows', missingMingwCommands.length < mingwCommands.length],
  ];
  for (const [name, ok] of checks) console.log(`${ok ? 'OK      ' : 'MANQUE  '} ${name}`);
  if (!vulkanRequired) console.log('INFO     Backend Vulkan TTS désactivé (mémoire limitée) : backend CPU utilisé, glslc/libvulkan-dev non requis.');
  if (packagesOnly) console.log('INFO     Mode paquets cœur : les outils ISO et GRUB ne sont pas requis.');
  console.log(`${sourcePresent() ? 'OK       Sources lourdes épinglées présentes (compilation hors ligne possible)' : 'INFO     Sources manquantes : elles seront téléchargées à l’étape 2'}`);
  console.log(`Dépôt : ${repo}`);
  console.log(`Contexte : ${fs.existsSync('/.dockerenv') ? 'conteneur' : 'hôte/chroot'} ; uid=${process.getuid?.() ?? '?'}`);
  const missing = checks.filter(([, ok]) => !ok);
  if (missing.length) {
    console.log('\nDiagnostic bloquant : les étapes de compilation ne démarreront pas tant que ces prérequis manquent.');
    if (missingPackageTools.length) {
      console.log(`Outils de paquetage absents : ${missingPackageTools.join(', ')}`);
      console.log('Paquets Debian correspondants : dpkg-dev gnupg unzip curl git coreutils binutils.');
    }
    if (missingIsoCommands.length || missingGrubDirs.length) {
      console.log(`Outils ISO absents : ${missingIsoCommands.join(', ') || 'aucune commande'}`);
      if (missingGrubDirs.length) console.log(`Répertoires GRUB absents : ${missingGrubDirs.join(', ')}`);
      console.log('Paquets Debian correspondants : debootstrap squashfs-tools xorriso grub-pc-bin grub-efi-amd64-bin grub-common mtools dosfstools lintian gnupg unzip curl git binutils coreutils dpkg-dev.');
    }
    if (missingMingwCommands.length) {
      console.log(`Commandes MinGW absentes : ${missingMingwCommands.join(', ')}`);
      console.log('Paquets Debian correspondants : gcc-mingw-w64-x86-64-posix binutils-mingw-w64-x86-64 mingw-w64-x86-64-dev.');
    }
    if (!runningDebian13 && installedDebian.startsWith('13')) {
      console.log(`Debian ${installedDebian} est installé dans ${debianRoot}, mais cette fenêtre tourne sous SliTaz.`);
      console.log('Ouvre un nouveau terminal TazTerm (son shell configuré est lordos-debian-shell), vérifie que l’invite indique « @debian », puis relance ./build-manager run depuis le dépôt.');
    }
    console.log('Le manager n’installe rien et ne modifie pas le système. Consulte docs/VM-SETUP.md et docs/ISO.md pour les dépendances Debian.');
    console.log('Si esbuild manque, installe les dépendances npm séparément avec npm ci.');
    return 1;
  }
  return 0;
}

function acquireLock() {
  fs.mkdirSync(cacheRoot, { recursive: true, mode: 0o700 });
  fs.chmodSync(cacheRoot, 0o700);
  const lockPath = path.join(cacheRoot, 'run.lock');
  try {
    fs.writeFileSync(lockPath, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
  } catch {
    let pid = 0;
    try { pid = Number(fs.readFileSync(lockPath, 'utf8').trim()); } catch { /* empty */ }
    if (pid > 0) {
      try { process.kill(pid, 0); throw new Error(`another build-manager process is active (pid ${pid})`); }
      catch (e) { if (e.message.startsWith('another build-manager')) throw e; }
    }
    fs.rmSync(lockPath, { force: true });
    fs.writeFileSync(lockPath, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
  }
  return () => { try { if (Number(fs.readFileSync(lockPath, 'utf8').trim()) === process.pid) fs.unlinkSync(lockPath); } catch { /* already removed */ } };
}

function ensureNprocShim() {
  fs.mkdirSync(helperBin, { recursive: true });
  const shim = path.join(helperBin, 'nproc');
  fs.writeFileSync(shim, '#!/bin/sh\nprintf "1\\n"\n', { mode: 0o755 });
  fs.chmodSync(shim, 0o755);
}

function readTail(file, maxBytes = 65536) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, Math.max(0, size - length));
    return buffer.toString('utf8');
  } catch { return ''; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function isoProgressSnapshot() {
  const snapshot = { phase: '', detail: '', source: '', percent: null, action: '' };
  try {
    const fields = fs.readFileSync(path.join(isoWork, 'build-progress.tsv'), 'utf8').trimEnd().split('\t');
    snapshot.phase = fields[0] || '';
    snapshot.detail = fields[1] || '';
  } catch { /* ISO script has not started */ }
  if (snapshot.phase === 'debootstrap') {
    const lines = readTail(path.join(isoWork, 'debootstrap.log')).trimEnd().split(/\r?\n/);
    snapshot.action = lines.reverse().find((line) => line.startsWith('I:')) || '';
  }
  if (snapshot.phase === 'SquashFS') {
    const log = readTail(path.join(logsDir, 'iso.log'));
    const output = log.slice(log.lastIndexOf('== squashfs'));
    const matches = [...output.matchAll(/(\d{1,3}(?:\.\d+)?)%/g)];
    if (matches.length) {
      snapshot.source = 'mksquashfs';
      snapshot.percent = Math.max(0, Math.min(100, Number(matches[matches.length - 1][1])));
      snapshot.action = 'compression du système live';
    }
  }
  if (!/^APT/.test(snapshot.phase)) return snapshot;
  try {
    const lines = readTail(path.join(isoWork, 'apt-status.log')).trimEnd().split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const parts = lines[i].split(':');
      if (!['dlstatus', 'pmstatus'].includes(parts[0])) continue;
      const pct = Number(parts[2]);
      if (!Number.isFinite(pct)) continue;
      snapshot.source = parts[0] === 'dlstatus' ? 'téléchargement APT' : 'installation dpkg';
      snapshot.percent = Math.max(0, Math.min(100, pct));
      snapshot.action = parts.slice(3).join(':').trim();
      break;
    }
  } catch { /* no APT progress record yet */ }
  return snapshot;
}

function percentageBar(value, width = 18) {
  const percent = Math.max(0, Math.min(100, value));
  const filled = Math.round(percent / 100 * width);
  return '[' + '='.repeat(filled) + '.'.repeat(width - filled) + '] ' + percent.toFixed(percent % 1 ? 1 : 0) + '%';
}

function printIsoProgress(prefix = '  ISO') {
  const progress = isoProgressSnapshot();
  if (!progress.phase) return '';
  let line = prefix + ' — ' + progress.phase + ' : ' + progress.detail;
  if (progress.percent !== null) {
    line += '\n    ' + progress.source + ' ' + percentageBar(progress.percent) + (progress.action ? ' — ' + progress.action : '');
  } else if (progress.action) line += '\n    ' + progress.action;
  console.log(line);
  return JSON.stringify(progress);
}

function runCommand(stage, cmd, args, envExtra = {}, monitorMemory = false, interactive = false) {
  return new Promise((resolve) => {
    const log = path.join(logsDir, `${stage}.log`);
    fs.mkdirSync(logsDir, { recursive: true });
    const fd = fs.openSync(log, 'a', 0o600);
    fs.writeSync(fd, `\n===== ${new Date().toISOString()} :: ${cmd} ${args.join(' ')} =====\n`);
    const env = {
      ...process.env,
      PATH: `${helperBin}${path.delimiter}${process.env.HOME ? path.join(process.env.HOME, '.local/bin') + path.delimiter + path.join(process.env.HOME, '.opencode/bin') + path.delimiter : ''}${process.env.PATH || ''}`,
      MAKEFLAGS: '-j1',
      CMAKE_BUILD_PARALLEL_LEVEL: '1',
      ...envExtra,
    };
    const detached = process.platform !== 'win32' && !interactive;
    const child = spawn(cmd, args, { cwd: repo, env, stdio: ['inherit', 'pipe', 'pipe'], detached });
    activeChild = child;
    activeChildDetached = detached;
    let lowReadings = 0;
    let guardTriggered = false;
    let lastSquashProgress = 0;
    let lastIsoProgress = '';
    let lastIsoHeartbeat = Date.now();
    let currentIsoPhase = '';
    let currentIsoPhaseStarted = Date.now();
    let settled = false;
    const write = (chunk, stream) => {
      fs.writeSync(fd, chunk);
      stream.write(chunk);
    };
    child.stdout.on('data', (chunk) => write(chunk, process.stdout));
    child.stderr.on('data', (chunk) => write(chunk, process.stderr));
    const guard = monitorMemory ? setInterval(() => {
      const available = memoryAvailableMb();
      if (stage === 'iso') {
        const progress = isoProgressSnapshot();
        const signature = JSON.stringify(progress);
        if (progress.phase !== currentIsoPhase) {
          currentIsoPhase = progress.phase;
          currentIsoPhaseStarted = Date.now();
        }
        if (progress.phase && signature !== lastIsoProgress) {
          printIsoProgress();
          lastIsoProgress = signature;
          lastIsoHeartbeat = Date.now();
        } else if (progress.phase && progress.percent === null && Date.now() - lastIsoHeartbeat >= 30000) {
          const phaseMinutes = Math.floor((Date.now() - currentIsoPhaseStarted) / 60000);
          const phaseSeconds = Math.floor((Date.now() - currentIsoPhaseStarted) / 1000) % 60;
          console.log('  ' + progress.phase + ' toujours en cours depuis ' + phaseMinutes + ' min ' + phaseSeconds + ' s (outil sans pourcentage natif).');
          lastIsoHeartbeat = Date.now();
        }
      }
      if (stage === 'iso' && Date.now() - lastSquashProgress >= 30000) {
        const squashfs = path.join(isoWork, 'image/live/filesystem.squashfs');
        try {
          const sizeMb = Math.floor(fs.statSync(squashfs).size / (1024 * 1024));
          console.log(`  Compression SquashFS en cours : ${sizeMb} Mio écrits.`);
          lastSquashProgress = Date.now();
        } catch { /* squashfs has not started yet */ }
      }
      lowReadings = available < minAvailableMb ? lowReadings + 1 : 0;
      if (lowReadings >= 3 && !guardTriggered) {
        guardTriggered = true;
        const note = `\nÉtape ${stage} interrompue : la mémoire disponible est restée sous ${minAvailableMb} MiB (actuellement ${available} MiB). Les objets terminés sont conservés pour la reprise.\n`;
        fs.writeSync(fd, note); process.stderr.write(note);
        if (detached) {
          try { process.kill(-child.pid, 'SIGINT'); } catch { child.kill('SIGINT'); }
        } else child.kill('SIGINT');
      }
    }, 1000) : null;
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      if (guard) clearInterval(guard);
      activeChild = null;
      activeChildDetached = false;
      fs.writeSync(fd, `\nErreur de lancement : ${error.stack || error}\n`);
      fs.closeSync(fd);
      resolve({ code: 127, log, error: error.message });
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      if (guard) clearInterval(guard);
      activeChild = null;
      activeChildDetached = false;
      fs.writeSync(fd, `\n===== exit: ${code ?? signal} =====\n`);
      fs.closeSync(fd);
      resolve({ code: guardTriggered ? 125 : (code ?? 1), log, error: guardTriggered ? 'memory reserve guard stopped the build' : undefined });
    });
  });
}

function validateStage(stage, state) {
  if (stage === 'frontend') return outputs('frontend', state);
  if (stage === 'sources') return sourcePresent();
  if (stage === 'native') return outputs('native', state);
  if (stage === 'packages') return outputs('packages', state);
  if (stage === 'iso') {
    return outputs('iso', state);
  }
  return false;
}

function stageCommand(stage) {
  if (stage === 'sources') return { cmd: 'sh', args: ['-eu', '-c',
    'echo "Sources 1/3 (0%) — audio.cpp"; sh tools/tts/fetch-audiocpp.sh; echo "Sources 1/3 (33%) terminé — Sources 2/3 (33%) NCNN"; sh tools/upscale/fetch-ncnn.sh; echo "Sources 2/3 (67%) terminé — Sources 3/3 (67%) whisper.cpp"; sh tools/stt/fetch-whispercpp.sh; echo "Sources 3/3 (100%) terminé"' ] };
  if (stage === 'native') return { cmd: 'make', args: ['-C', 'server', '-j1', `TTS_VULKAN=${ttsVulkanMode()}`], memory: true };
  if (stage === 'packages') {
    const version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
    if (!version) throw new Error('version absente de package.json');
    const arch = debArch();
    return {
      cmd: 'sh',
      args: ['-eu', '-c',
        'out=$1; arch=$2; version=$3; export DEB_ARCH="$arch"; mkdir -p "$out"; ' +
        'sh tools/iso/mkdeb.sh "$out/lordos_${version}_${arch}.deb"; ' +
        'sh tools/iso/mkdeb-hwdata.sh "$out"; ' +
        'sh tools/iso/mkdeb-themes.sh "$out"; ' +
        'sh tools/iso/mkdeb-machines.sh "$out"; ' +
        'sh tools/iso/mkdeb-databases.sh "$out"; ' +
        'rv=$(sed -n "s/^RCLONE_VERSION=//p" tools/iso/mkdeb-rclone.sh); rr=${PKG_REV:-1}; pkg="$out/lordos-rclone_${rv}-${rr}_${arch}.deb"; if [ ! -f "$pkg" ]; then sh tools/iso/mkdeb-rclone.sh "$out" "$arch"; fi; ' +
        'test -s "$out/lordos_${version}_${arch}.deb"',
        'lordos-build-manager', path.join(isoWork, 'out'), arch, version],
    };
  }
  const work = isoWork;
  return {
    cmd: 'sudo',
    args: ['sh', '-eu', '-c',
      'mkdir -p "$1/out"; rv=$(sed -n "s/^RCLONE_VERSION=//p" tools/iso/mkdeb-rclone.sh); rr=${PKG_REV:-1}; pkg="$1/out/lordos-rclone_${rv}-${rr}_amd64.deb"; if [ ! -f "$pkg" ]; then sh tools/iso/mkdeb-rclone.sh "$1/out" amd64; fi; tools/iso/build.sh "$1"; iso=$(find "$1/out" -maxdepth 1 -name "lordos-live-*-amd64.iso" -print -quit); test -n "$iso"; (cd "$(dirname "$iso")" && sha256sum "$(basename "$iso")" > "$(basename "$iso").sha256" && sha256sum -c "$(basename "$iso").sha256")',
      'lordos-build-manager', work],
  };
}

async function runFrontend(state, record) {
  const targets = frontendTargetNames();
  const componentState = state.components ||= {};
  componentState.frontend ||= {};
  let completed = 0;
  console.log(`  Bundles indépendants : ${targets.length}; les thèmes embarquent les apps intégrées.`);
  for (const [index, target] of targets.entries()) {
    if (signalRequested) return { code: 128, error: `interrompu par ${signalRequested}` };
    if (frontendTargetIsCurrent(state, target)) {
      completed++;
      console.log(`  ${index + 1}/${targets.length} ✓ ${target} — inchangé`);
      continue;
    }
    const expected = frontendTargetFingerprint(target);
    console.log(`  ${index + 1}/${targets.length} ▶ ${target} — reconstruction (${Math.round(index / targets.length * 100)}%)`);
    const buildTarget = target.startsWith('theme:') ? target.slice(6) : target;
    const result = await runCommand('frontend', 'node', ['tools/build-theme.mjs', buildTarget]);
    if (result.code !== 0) return result;
    const outputFingerprint = targetOutputFingerprint(target);
    if (!outputFingerprint) return { code: 1, error: `sorties absentes ou vides pour ${target}` };
    componentState.frontend[target] = {
      status: 'succeeded', fingerprint: expected, outputFingerprint, ended: new Date().toISOString(),
    };
    writeState(state);
    completed++;
    console.log(`  ${index + 1}/${targets.length} ✓ ${target} terminé (${Math.round(completed / targets.length * 100)}%)`);
  }
  // The code manifests cover the complete set of generated bundles. Refresh them after the last
  // component, even when every component was already current but a manifest was edited manually.
  let check = spawnSync('node', ['tools/code-manifest.mjs', '--check'], { cwd: repo, stdio: 'ignore' });
  if (check.status !== 0) {
    const manifest = await runCommand('frontend', 'node', ['tools/code-manifest.mjs']);
    if (manifest.code !== 0) return manifest;
    check = spawnSync('node', ['tools/code-manifest.mjs', '--check'], { cwd: repo, stdio: 'ignore' });
    if (check.status !== 0) return { code: 1, error: 'les manifestes de code restent périmés après leur génération' };
  }
  return { code: 0, log: record.log };
}

async function runBuild({ packagesOnly = false } = {}) {
  const flow = packagesOnly ? packageStages : stages;
  const resumeCommand = packagesOnly ? './build-manager packages' : './build-manager resume';
  console.log(`Contrôle des prérequis${packagesOnly ? ' (paquets cœur, sans ISO)' : ''} (aucune compilation ne démarre avant la fin de ce contrôle).`);
  const diagnosis = doctor({ packagesOnly });
  if (diagnosis !== 0) {
    console.error(`\nConstruction arrêtée avant toute compilation. Corrige les prérequis manquants, puis relance ${packagesOnly ? './build-manager packages' : './build-manager run'}.`);
    return 1;
  }
  if (memoryAvailableMb() < minAvailableMb) {
    console.error(`\nConstruction non démarrée : ${memoryAvailableMb()} MiB disponibles, mais la réserve configurée est ${minAvailableMb} MiB.`);
    console.error(`Ferme des applications ou attends que la mémoire se libère, puis relance ${packagesOnly ? './build-manager packages' : './build-manager run'}.`);
    return 1;
  }
  const releaseLock = acquireLock();
  try {
    ensureNprocShim();
    const state = readState();
    state.version = 2; state.repo = repo; state.started = new Date().toISOString();
    writeState(state);
    let completed = 0;
    console.log(`\nProgression du build${packagesOnly ? ' des paquets cœur (sans ISO)' : ''} : ${bar(completed, flow.length)} — ${flow.length} étapes, séquentielles.`);
    for (const [index, stage] of flow.entries()) {
      const info = stageInfo[stage];
      if (signalRequested) {
        state.current = null; writeState(state);
        console.error(`\nBuild interrompu avant l’étape ${index + 1}/${flow.length}. Les étapes terminées restent conservées.`);
        return 128;
      }
      const expected = stageFingerprint(stage);
      const nativeConfig = stage === 'native' ? nativeConfigStamp() : null;
      const old = state.stages[stage];
      // A previous manager version marked the ISO failed after the build command and sha256sum
      // had both succeeded, because it checked for artifact metadata before recording it. Recover
      // that exact completed artifact instead of repeating a long SquashFS compression.
      if (stage === 'iso' && old?.status === 'failed' && old.exitCode === 0 && old.fingerprint === expected && !old.artifact) {
        const artifact = isoArtifactFromDisk();
        let oldLog = '';
        try { oldLog = fs.readFileSync(old.log, 'utf8'); } catch { /* no log to recover */ }
        if (artifact && oldLog.includes(`${artifact.name}: OK`)) {
          old.status = 'succeeded'; old.artifact = artifact; old.ended ||= new Date().toISOString();
          delete old.error; state.current = null; state.failed = null; writeState(state);
          console.log(`ISO existante récupérée : ${artifact.name} (checksum déjà validé par la commande précédente).`);
        }
      }
      if (old?.fingerprint === expected && old.status === 'succeeded' && validateStage(stage, state)) {
        completed++;
        console.log(`\n${bar(completed, flow.length)}  ✓ ${index + 1}/${flow.length} — ${info.title} : déjà à jour, étape ignorée.`);
        continue;
      }
      let blocked = '';
      if (stage === 'sources' && !sourcePresent() && process.env.LORDOS_BUILD_OFFLINE === '1') {
        blocked = 'Les sources épinglées manquent et le mode hors ligne est activé. Récupère-les une fois avant de rebâtir hors ligne.';
      }
      if (['native', 'iso'].includes(stage) && memoryAvailableMb() < minAvailableMb) {
        blocked = `Mémoire insuffisante pour ${info.title} : ${memoryAvailableMb()} MiB disponibles, ${minAvailableMb} MiB requis.`;
      }
      if (blocked) {
        state.stages[stage] = { status: 'failed', fingerprint: expected, started: new Date().toISOString(), ended: new Date().toISOString(), error: blocked, log: path.join(logsDir, `${stage}.log`) };
        state.current = stage; state.failed = stage; writeState(state);
        console.error(`\n${bar(completed, flow.length)}  ⛔ ${index + 1}/${flow.length} — ${info.title} : bloqué. ${blocked}`);
        console.error(`Libère les ressources ou corrige le prérequis, puis lance : ${resumeCommand}`);
        return 1;
      }
      const step = stage === 'frontend' ? { cmd: 'node', args: ['tools/build-theme.mjs', '<composants modifiés>'] } : stageCommand(stage);
      const forceNative = stage === 'native' && old?.status === 'succeeded' && old.configFingerprint && old.configFingerprint !== nativeConfig;
      if (forceNative) step.args = ['-B', ...step.args];
      const record = { status: 'running', fingerprint: expected, configFingerprint: nativeConfig || old?.configFingerprint, started: new Date().toISOString(), log: path.join(logsDir, `${stage}.log`) };
      state.stages[stage] = record; state.current = stage; writeState(state);
      console.log(`\n${bar(completed, flow.length)}  ▶ ${index + 1}/${flow.length} — ${info.title}`);
      console.log(`  ${info.detail}${forceNative ? ' (configuration modifiée : Make revérifie toutes ses cibles)' : ''}`);
      console.log(`  Commande : ${step.cmd} ${step.args.join(' ')}`);
      console.log(`  Journal  : ${record.log}`);
      const result = stage === 'frontend'
        ? await runFrontend(state, record)
        : await runCommand(stage, step.cmd, step.args, {}, !!step.memory || stage === 'iso', stage === 'iso');
      if (stage === 'sources') ncnnTreeHashCache = undefined;
      record.ended = new Date().toISOString();
      if (stage === 'iso' && result.code === 0) record.artifact = isoArtifactFromDisk();
      if (stage === 'packages' && result.code === 0) record.artifacts = packageArtifactsFromDisk();
      if (result.code !== 0 || !validateStage(stage, state)) {
        const stageLog = (() => { try { return fs.readFileSync(record.log, 'utf8'); } catch { return ''; } })();
        const failure = result.error || (result.code !== 0
          ? (/fatal error: Killed signal terminated program cc1plus/i.test(stageLog)
            ? 'cc1plus a été tué par manque de mémoire (OOM noyau probable); les résultats terminés sont conservés'
            : `commande terminée avec le code ${result.code}`)
          : 'fichiers produits attendus absents ou invalides');
        record.status = 'failed'; record.exitCode = result.code; record.error = signalRequested ? `interrompu par ${signalRequested}` : failure;
        state.current = stage; state.failed = stage; writeState(state);
        console.error(`\n${bar(completed, flow.length)}  ✗ ${index + 1}/${flow.length} — ${info.title} : échec (${record.error}).`);
        console.error(`  Résumé du journal : ./build-manager logs ${stage}`);
        console.error(`  Pour reprendre   : ${resumeCommand}`);
        return 1;
      }
      record.status = 'succeeded';
      record.fingerprint = stageFingerprint(stage);
      if (stage === 'native') record.configFingerprint = nativeConfigStamp();
      state.current = null; state.failed = null; writeState(state);
      completed++;
      console.log(`${bar(completed, flow.length)}  ✓ ${index + 1}/${flow.length} — ${info.title} terminé en ${elapsed(record.started)}.`);
    }
    state.finished = new Date().toISOString(); state.current = null; state.failed = null; writeState(state);
    if (packagesOnly) {
      const artifacts = packageArtifactsFromDisk() || [];
      console.log(`\n${bar(flow.length, flow.length)}  ✓ Paquets cœur construits dans ${path.join(isoWork, 'out')} (sans ISO ni QEMU).`);
      for (const artifact of artifacts) console.log(`  - ${artifact.name} (${artifact.size} octets)`);
      return 0;
    }
    const dir = isoWork;
    const isoName = fs.readdirSync(path.join(dir, 'out')).find((f) => /^lordos-live-.*-amd64\.iso$/.test(f));
    const iso = path.join(dir, 'out', isoName);
    console.log(`\n${bar(flow.length, flow.length)}  ✓ ISO construite : ${iso}`);
    console.log('Le test QEMU est facultatif et sera proposé ci-dessous.');
    return await offerQemu(iso);
  } finally { releaseLock(); }
}

function prompt(question) {
  if (!process.stdin.isTTY) return Promise.resolve(false);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); resolve(/^(y|yes|o|oui)$/i.test(answer.trim())); }));
}

async function offerQemu(iso) {
  if (!await prompt('Démarrer cette ISO dans QEMU maintenant ? [o/N] ')) {
    console.log(`Pour le tester plus tard : ./build-manager qemu '${iso}'`);
    return 0;
  }
  return qemu(iso);
}

function qemu(isoArg) {
  const iso = isoArg ? path.resolve(isoArg) : (() => {
    const dir = isoWork;
    try { return path.join(dir, 'out', fs.readdirSync(path.join(dir, 'out')).find((f) => /^lordos-live-.*-amd64\.iso$/.test(f))); }
    catch { return ''; }
  })();
  if (!iso || !fs.existsSync(iso)) { console.error('ISO introuvable. Lance d’abord ./build-manager run.'); return 1; }
  const qemuReserveMb = 2560;
  if (memoryAvailableMb() < qemuReserveMb) {
    console.error(`QEMU non démarré : ${memoryAvailableMb()} MiB disponibles, ${qemuReserveMb} MiB requis pour lancer la VM de 2 Gio avec une marge pour l’hôte. Ferme des applications puis réessaie.`);
    return 1;
  }
  const qemuBin = ['qemu-system-x86_64', 'qemu-system-x86'].find((cmd) => checkCommand(cmd, ['--version']));
  if (!qemuBin) { console.error('QEMU n’est pas installé. Sous Debian 13 : sudo apt install qemu-system-x86 ovmf'); return 1; }
  const ovmf = ['/usr/share/OVMF/OVMF_CODE_4M.fd', '/usr/share/OVMF/OVMF_CODE.fd'].find((p) => fs.existsSync(p));
  const args = ['-machine', 'q35', '-smp', '2', '-m', '2048', '-vga', 'virtio', '-cdrom', iso, '-boot', 'd'];
  let varsPath;
  if (ovmf) {
    const varsSource = ovmf.replace('CODE', 'VARS');
    if (fs.existsSync(varsSource)) {
      fs.mkdirSync(cacheRoot, { recursive: true });
      varsPath = path.join(cacheRoot, `OVMF_VARS-${process.pid}.fd`);
      fs.copyFileSync(varsSource, varsPath);
      args.push('-drive', `if=pflash,format=raw,readonly=on,file=${ovmf}`, '-drive', `if=pflash,format=raw,file=${varsPath}`);
    } else args.push('-bios', ovmf);
  }
  let kvm = false;
  try { fs.accessSync('/dev/kvm', fs.constants.R_OK | fs.constants.W_OK); kvm = true; } catch { /* use TCG */ }
  if (kvm) args.push('-enable-kvm');
  else args.push('-accel', 'tcg');
  console.log(`Démarrage QEMU (${ovmf ? 'UEFI' : 'SeaBIOS'}, ${kvm ? 'KVM' : 'TCG'}). Ferme la fenêtre de la VM pour revenir ici.`);
  const r = spawnSync(qemuBin, args, { stdio: 'inherit', cwd: repo });
  if (varsPath) fs.rmSync(varsPath, { force: true });
  return r.status ?? 1;
}

function showStatus(flow = stages) {
  const state = readState();
  let processAlive = false;
  try {
    const pid = Number(fs.readFileSync(path.join(cacheRoot, 'run.lock'), 'utf8').trim());
    if (pid > 0) { process.kill(pid, 0); processAlive = true; }
  } catch { /* no live manager */ }
  const rows = stageRows(state, true, flow);
  for (const row of rows) {
    if (!processAlive && state.current === row.name && row.row?.status === 'running') row.status = 'interrupted';
  }
  const done = rows.filter((r) => ['valid', 'succeeded'].includes(r.status)).length;
  console.log(`Avancement enregistré : ${bar(done, flow.length)} (${done}/${flow.length} étapes terminées)`);
  for (const [i, row] of rows.entries()) {
    const duration = row.row?.ended ? elapsed(row.row.started, new Date(row.row.ended).getTime()) : '';
    console.log(`${i + 1}/${flow.length}  ${stageInfo[row.name].title.padEnd(28)} ${stateWord(row.status)}${duration ? ` — ${duration}` : ''}`);
    if (row.row?.error) console.log(`     Cause : ${row.row.error}`);
    if (row.row?.log && ['failed', 'interrupted', 'running'].includes(row.status)) console.log(`     Journal : ./build-manager logs ${row.name}`);
  }
  if (flow.includes('iso') && state.current === 'iso') printIsoProgress(processAlive ? 'Progression ISO' : 'Dernière progression ISO');
  const next = rows.find((r) => !['valid', 'succeeded'].includes(r.status));
  console.log(next ? `Prochaine étape : ${stageInfo[next.name].title}.` : 'Toutes les étapes ont un résultat enregistré. Le prochain run vérifiera les empreintes avant de les sauter.');
  return 0;
}

const knownStages = [...new Set([...stages, ...packageStages])];

function showLogs(stage) {
  const names = stage ? [stage] : knownStages;
  for (const name of names) {
    if (!knownStages.includes(name)) { console.error(`Étape inconnue : ${name}`); return 2; }
    const file = path.join(logsDir, `${name}.log`);
    if (!fs.existsSync(file)) { console.log(`${stageInfo[name].title} : aucun journal pour l’instant`); continue; }
    console.log(`\n===== ${stageInfo[name].title} : ${file} =====`);
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    console.log(lines.slice(-100).join('\n'));
  }
  return 0;
}

function clean() {
  const releaseLock = acquireLock();
  try {
    // Deliberately retain server/build, node_modules, pinned source trees, themes and ISO outputs.
    fs.rmSync(statePath, { force: true });
    fs.rmSync(logsDir, { recursive: true, force: true });
    console.log(`État et journaux du Build Manager supprimés de ${cacheRoot}. Les compilations et fichiers intermédiaires sont conservés.`);
    return 0;
  } finally { releaseLock(); }
}

async function main() {
  const [command = 'help', arg] = process.argv.slice(2);
  if (command === 'help' || command === '--help' || command === '-h') { usage(); return 0; }
  if (command === 'plan') {
    if (arg && arg !== 'packages') { console.error('Usage : ./build-manager plan [packages]'); return 2; }
    printPlan(readState(), arg === 'packages'); return 0;
  }
  if (command === 'doctor') return doctor();
  if (command === 'status') return showStatus();
  if (command === 'packages-status') return showStatus(packageStages);
  if (command === 'logs') return showLogs(arg);
  if (command === 'clean') return clean();
  if (command === 'qemu') return qemu(arg);
  if (command === 'run' || command === 'resume') return runBuild();
  if (command === 'packages') return runBuild({ packagesOnly: true });
  usage(); return 2;
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
  console.error(`Build Manager: ${error.message}`);
  process.exitCode = 1;
});
