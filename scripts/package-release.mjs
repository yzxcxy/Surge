#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_DEST = '/Volumes/nfs/resources/Surge';

function usage() {
  return `Usage: node scripts/package-release.mjs [--version <YYYY.MM.DD>] [--dest <dir>] [--force]

Builds the Surge server Docker image for linux/amd64, exports it to the NFS release
directory, and generates the matching self-contained upgrade script. If --version is
omitted, today's date is used; a second build on the same day gets a time suffix.`;
}

function parseArgs(argv) {
  const options = { dest: DEFAULT_DEST, force: false, version: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { console.log(usage()); process.exit(0); }
    else if (arg === '--force') options.force = true;
    else if (arg === '--version') { options.version = argv[++i]; if (!options.version) throw new Error('--version requires a value'); }
    else if (arg === '--dest') { options.dest = argv[++i]; if (!options.dest) throw new Error('--dest requires a value'); }
    else throw new Error('Unknown argument: ' + arg);
  }
  return options;
}

function dateStamp(date = new Date(), withTime = false) {
  const pad = value => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
  return withTime ? `${day}-${pad(date.getHours())}${pad(date.getMinutes())}` : day;
}

function sha256File(path) {
  const hash = createHash('sha256');
  hash.update(readFileSync(path));
  return hash.digest('hex');
}

function renderUpgradeScript(template, version, archive, sha256) {
  let output = template
    .replace(/^VERSION = '.*'$/m, `VERSION = '${version}'`)
    .replace(/^IMAGE = .*$/m, "IMAGE = 'surge-sync:' + VERSION")
    .replace(/^ARCHIVE = '.*'$/m, `ARCHIVE = '${archive}'`)
    .replace(/^SHA256 = '.*'$/m, `SHA256 = '${sha256}'`);
  if (!output.includes(`VERSION = '${version}'`) || !output.includes(`ARCHIVE = '${archive}'`) || !output.includes(`SHA256 = '${sha256}'`)) {
    throw new Error('scripts/upgrade-docker.py is missing the expected VERSION/ARCHIVE/SHA256 template lines');
  }
  return output;
}

function resolveVersion(requested, dest, force) {
  const archiveExists = version => existsSync(join(dest, `surge-sync-${version}-linux-amd64.tar`)) || existsSync(join(dest, `surge-upgrade-${version}.py`));
  if (requested) {
    if (!force && archiveExists(requested)) throw new Error(`Version ${requested} already exists in ${dest}; choose a new version or pass --force`);
    return requested;
  }
  const base = dateStamp();
  if (!archiveExists(base)) return base;
  const withTime = dateStamp(new Date(), true);
  if (!archiveExists(withTime)) return withTime;
  throw new Error(`Release artifacts for ${withTime} already exist; pass --version`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const dest = resolve(options.dest);
  if (!existsSync(dest) || !statSync(dest).isDirectory()) throw new Error(`Release directory not found: ${dest}`);
  const dockerCheck = spawnSync('docker', ['info'], { stdio: 'ignore' });
  if (dockerCheck.status !== 0) throw new Error('Docker daemon is not reachable. Start Docker Desktop and retry.');
  const version = resolveVersion(options.version, dest, options.force);
  const image = `surge-sync:${version}`;
  const archiveName = `surge-sync-${version}-linux-amd64.tar`;
  const scriptName = `surge-upgrade-${version}.py`;
  const sumsName = `SHA256SUMS-${version}.txt`;
  const archivePath = join(dest, archiveName);
  const scriptPath = join(dest, scriptName);
  const tempDir = mkdtempSync(join(tmpdir(), 'surge-release-'));
  try {
    console.log(`Building ${image} for linux/amd64 in ${repoRoot} ...`);
    execFileSync('docker', ['buildx', 'build', '--platform', 'linux/amd64', '-t', image, '--load', repoRoot], { stdio: 'inherit' });
    const tempArchive = join(tempDir, archiveName);
    console.log('Exporting Docker image ...');
    execFileSync('docker', ['save', '-o', tempArchive, image], { stdio: 'inherit' });
    const sha256 = sha256File(tempArchive);
    copyFileSync(tempArchive, archivePath);
    const template = readFileSync(join(repoRoot, 'scripts/upgrade-docker.py'), 'utf8');
    writeFileSync(scriptPath, renderUpgradeScript(template, version, archiveName, sha256), { mode: 0o755 });
    chmodSync(scriptPath, 0o755);
    const scriptSha = sha256File(scriptPath);
    writeFileSync(join(dest, sumsName), `${sha256}  ${archiveName}\n${scriptSha}  ${scriptName}\n`);
    console.log(JSON.stringify({ version, image, dest, archive: archivePath, archiveSha256: sha256, script: scriptPath, scriptSha256: scriptSha, sums: join(dest, sumsName) }, null, 2));
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

try { main(); } catch (error) {
  console.error(error.message || String(error));
  process.exit(1);
}
