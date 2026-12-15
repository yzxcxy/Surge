#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_HOST = 'FQCAdmin@nas.tensorai.top';
const DEFAULT_PORT = '9999';
const DEFAULT_KEY = `${process.env.HOME}/.ssh/id_ed25519`;
const DEFAULT_REMOTE_DIR = '/fs/1000/nfs/resources/Surge';
const LOCAL_RELEASE_DIR = '/Volumes/nfs/resources/Surge';
const HEALTH_URL = 'http://127.0.0.1:8787/api/health';

function usage() {
  return `Usage: node scripts/deploy-surge.mjs --version <YYYY.MM.DD> [--container <name>] [--dry-run]

Runs the generated upgrade script on the flyniu NAS over SSH, then checks the local
health endpoint. The NAS user needs non-interactive sudo for the upgrade script (or
run the printed sudo command manually after supplying the password).`;
}

function parseArgs(argv) {
  const options = { version: null, container: '', dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { console.log(usage()); process.exit(0); }
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--version') { options.version = argv[++i]; if (!options.version) throw new Error('--version requires a value'); }
    else if (arg === '--container') { options.container = argv[++i]; if (!options.container) throw new Error('--container requires a value'); }
    else throw new Error('Unknown argument: ' + arg);
  }
  if (!options.version) throw new Error('--version is required');
  return options;
}

const shellQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;

function ssh(host, port, key, remoteCommand, stdio = 'inherit') {
  return spawnSync('ssh', ['-o', 'BatchMode=yes', '-p', port, '-i', key, host, remoteCommand], { stdio });
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const host = process.env.SURGE_SSH_HOST || DEFAULT_HOST;
  const port = process.env.SURGE_SSH_PORT || DEFAULT_PORT;
  const key = process.env.SURGE_SSH_KEY || DEFAULT_KEY;
  const remoteDir = process.env.SURGE_NAS_DIR || DEFAULT_REMOTE_DIR;
  const scriptName = `surge-upgrade-${options.version}.py`;
  const archiveName = `surge-sync-${options.version}-linux-amd64.tar`;
  if (!existsSync(join(LOCAL_RELEASE_DIR, scriptName)) || !existsSync(join(LOCAL_RELEASE_DIR, archiveName))) {
    throw new Error(`Missing ${scriptName} or ${archiveName} in ${LOCAL_RELEASE_DIR}; run scripts/package-release.mjs first`);
  }
  const remoteScript = `${remoteDir}/${scriptName}`;
  const upgradeCommand = `sudo -n /usr/bin/python3 ${shellQuote(remoteScript)}${options.container ? ` --container ${shellQuote(options.container)}` : ''}`;
  const checkCommand = `test -f ${shellQuote(`${remoteDir}/${archiveName}`)} && test -f ${shellQuote(remoteScript)} && sudo -n /usr/bin/python3 ${shellQuote(remoteScript)} --help >/dev/null`;
  const manual = `ssh -p ${port} -i ${key} ${host}`;
  if (options.dryRun) {
    console.log(`ssh -o BatchMode=yes -p ${port} -i ${key} ${host} ${shellQuote(upgradeCommand)}`);
    return;
  }
  console.log('Checking SSH access and non-interactive sudo on NAS ...');
  const preflight = ssh(host, port, key, checkCommand);
  if (preflight.status !== 0) {
    throw new Error(`SSH preflight failed. The NAS account needs passwordless sudo for this upgrade, or run this manually in a terminal:\n  ${manual}\n  cd ${remoteDir} && sudo python3 ./${scriptName}`);
  }
  console.log(`Running ${scriptName} on ${host} ...`);
  const upgrade = ssh(host, port, key, upgradeCommand);
  if (upgrade.status !== 0) throw new Error(`Remote upgrade command failed with exit code ${upgrade.status}`);
  console.log('Checking Surge health endpoint ...');
  const health = ssh(host, port, key, `curl -fsS ${shellQuote(HEALTH_URL)}`);
  if (health.status !== 0) throw new Error('Remote health check failed');
  console.log('\nDeployment finished.');
}

try { main(); } catch (error) {
  console.error(error.message || String(error));
  process.exit(1);
}
