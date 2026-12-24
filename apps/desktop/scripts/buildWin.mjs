import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const releaseDir = path.resolve(desktopDir, '..', '..', 'release');
const require = createRequire(import.meta.url);
const builderCli = require.resolve('electron-builder/cli.js');

const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const currentVersion = String(pkg.version || '0.6.0');
const currentPortable = `Command Center-${currentVersion}-portable.exe`.toLowerCase();
const currentInstaller = `Command Center-Setup-${currentVersion}.exe`.toLowerCase();
const currentBlockmap = `${currentInstaller}.blockmap`;

if (fs.existsSync(releaseDir)) {
  for (const name of fs.readdirSync(releaseDir)) {
    const lower = name.toLowerCase();
    const isPortable = /^command center-.*-portable\.exe$/i.test(name);
    const isInstaller = /^command center-setup-.*\.exe$/i.test(name);
    const isBlockmap = /^command center-setup-.*\.exe\.blockmap$/i.test(name);
    if (
      (isPortable && lower !== currentPortable) ||
      (isInstaller && lower !== currentInstaller) ||
      (isBlockmap && lower !== currentBlockmap)
    ) {
      fs.rmSync(path.join(releaseDir, name), { force: true });
      console.log(`[BUILD WIN] Removed stale artifact: ${name}`);
    }
  }
}

const env = {
  ...process.env,
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
};

const result = spawnSync(
  process.execPath,
  [builderCli, '--win', '--config', 'electron-builder.json'],
  {
    cwd: desktopDir,
    env,
    stdio: 'inherit',
  },
);

if (result.error) {
  console.error('[BUILD WIN] Failed to launch electron-builder:', result.error);
  process.exit(1);
}
if ((result.status ?? 1) !== 0) {
  process.exit(result.status ?? 1);
}

function sha256FileStream(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

const buildInfoPath = path.join(desktopDir, 'dist', 'build-info.json');
if (!fs.existsSync(buildInfoPath)) {
  console.error(`[BUILD WIN] Missing build-info.json at ${buildInfoPath}`);
  process.exit(1);
}
const buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
const installerFile = `Command Center-Setup-${buildInfo.version}.exe`;
const installerPath = path.join(releaseDir, installerFile);
if (!fs.existsSync(installerPath)) {
  console.error(`[BUILD WIN] Expected installer not found at ${installerPath}`);
  process.exit(1);
}

const installerSha256 = await sha256FileStream(installerPath);
const installerSizeBytes = fs.statSync(installerPath).size;
const feedPath = path.join(releaseDir, 'latest-build.json');
const tmpFeedPath = `${feedPath}.tmp`;

const feed = {
  version: buildInfo.version,
  buildId: buildInfo.buildId,
  builtAt: buildInfo.builtAt,
  contentHash: buildInfo.contentHash,
  installerFile,
  installerPath,
  installerSha256,
  installerSizeBytes,
};

fs.mkdirSync(releaseDir, { recursive: true });
fs.writeFileSync(tmpFeedPath, JSON.stringify(feed, null, 2) + '\n', 'utf8');
fs.renameSync(tmpFeedPath, feedPath);
console.log(`[BUILD WIN] Published update feed: ${feedPath} (buildId=${buildInfo.buildId})`);
