import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const stagingDir = path.join(repoRoot, '.drive-sync-staging');
const dataDir = path.join(repoRoot, 'data');
const releaseDir = path.join(repoRoot, 'release');
const manifestPath = path.join(dataDir, 'gdrive-sync-manifest.json');
const stagedStatePath = path.join(stagingDir, 'staged-state.json');
const stagingManifestPath = path.join(stagingDir, 'SYNC_MANIFEST.json');

const FOLDER_NAME = 'Command Center';
const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'data',
  'release',
  'web-dist',
  '.git',
  '.drive-sync-staging',
]);
const EXCLUDED_EXACT_FILES = new Set(['.env', '.DS_Store', 'Thumbs.db']);
const EXCLUDED_SUFFIXES = ['.log', '.db-wal', '.db-shm'];

function isExcludedFileName(fileName) {
  if (EXCLUDED_EXACT_FILES.has(fileName)) return true;
  const lower = fileName.toLowerCase();
  return EXCLUDED_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

function collectSourceFiles(dir, relBase = '', out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      collectSourceFiles(fullPath, relPath, out);
    } else if (entry.isFile()) {
      if (isExcludedFileName(entry.name)) continue;
      out.push({ fullPath, relPath });
    }
  }
  return out;
}

function createDeterministicZip(files, outPath) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // Fixed DOS timestamp: 2022-01-01 00:00:00
  const dosTime = 0x0000;
  const dosDate = 0x5421;
  const utf8Flag = 0x0800;

  for (const file of files) {
    const nameBuf = Buffer.from(file.relPath, 'utf8');
    const rawBuf = fs.readFileSync(file.fullPath);
    const crc = zlib.crc32(rawBuf) >>> 0;
    const deflated = zlib.deflateRawSync(rawBuf, { level: 6 });

    const useDeflate = deflated.length < rawBuf.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : rawBuf;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(utf8Flag, 6); // general purpose bit flag
    localHeader.writeUInt16LE(method, 8); // compression method
    localHeader.writeUInt16LE(dosTime, 10); // last mod file time
    localHeader.writeUInt16LE(dosDate, 12); // last mod file date
    localHeader.writeUInt32LE(crc, 14); // crc-32
    localHeader.writeUInt32LE(payload.length, 18); // compressed size
    localHeader.writeUInt32LE(rawBuf.length, 22); // uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26); // file name length
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed to extract
    centralHeader.writeUInt16LE(utf8Flag, 8); // general purpose bit flag
    centralHeader.writeUInt16LE(method, 10); // compression method
    centralHeader.writeUInt16LE(dosTime, 12); // last mod file time
    centralHeader.writeUInt16LE(dosDate, 14); // last mod file date
    centralHeader.writeUInt32LE(crc, 16); // crc-32
    centralHeader.writeUInt32LE(payload.length, 20); // compressed size
    centralHeader.writeUInt32LE(rawBuf.length, 24); // uncompressed size
    centralHeader.writeUInt16LE(nameBuf.length, 28); // file name length
    centralHeader.writeUInt16LE(0, 30); // extra field length
    centralHeader.writeUInt16LE(0, 32); // file comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attributes
    centralHeader.writeUInt32LE(0, 38); // external file attributes
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((sum, buf) => sum + buf.length, 0);
  const centralOffset = offset;

  // End of central directory record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // signature
  eocd.writeUInt16LE(0, 4); // number of this disk
  eocd.writeUInt16LE(0, 6); // disk where central directory starts
  eocd.writeUInt16LE(files.length, 8); // entries on this disk
  eocd.writeUInt16LE(files.length, 10); // total entries
  eocd.writeUInt32LE(centralSize, 12); // size of central directory
  eocd.writeUInt32LE(centralOffset, 16); // offset of central directory
  eocd.writeUInt16LE(0, 20); // comment length

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.concat([...localParts, ...centralParts, eocd]));
}

function computeSourceTreeSha256(files) {
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    hash.update(file.relPath, 'utf8');
    hash.update('\0');
    hash.update(fs.readFileSync(file.fullPath));
  }
  return hash.digest('hex');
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

function findLatestReleaseExe(regex) {
  if (!fs.existsSync(releaseDir)) return null;
  const candidates = fs
    .readdirSync(releaseDir)
    .filter((name) => regex.test(name))
    .map((name) => {
      const fullPath = path.join(releaseDir, name);
      const stat = fs.statSync(fullPath);
      return stat.isFile() ? { name, fullPath, mtimeMs: stat.mtimeMs, sizeBytes: stat.size } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name, 'en'));
  return candidates[0] ?? null;
}

function findLatestReleaseApk() {
  const fromRelease = findLatestReleaseExe(/^Command Center-.*-android.*\.apk$/i);
  if (fromRelease) return fromRelease;
  const fallbackCandidates = [
    path.join(releaseDir, 'app-debug.apk'),
    path.join(repoRoot, 'apps', 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
  ];
  for (const fullPath of fallbackCandidates) {
    if (fs.existsSync(fullPath)) {
      const stat = fs.statSync(fullPath);
      if (stat.isFile()) {
        return { name: path.basename(fullPath), fullPath, mtimeMs: stat.mtimeMs, sizeBytes: stat.size };
      }
    }
  }
  return null;
}

function readExistingManifest() {
  if (!fs.existsSync(manifestPath)) {
    return {
      folderName: FOLDER_NAME,
      folderId: null,
      manifestFileId: null,
      lastSyncedAt: null,
      repoPath: repoRoot,
      version: null,
      files: {},
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return {
      folderName: parsed.folderName ?? FOLDER_NAME,
      folderId: parsed.folderId ?? null,
      manifestFileId: parsed.manifestFileId ?? null,
      lastSyncedAt: parsed.lastSyncedAt ?? null,
      repoPath: parsed.repoPath ?? repoRoot,
      version: parsed.version ?? null,
      files: parsed.files && typeof parsed.files === 'object' ? parsed.files : {},
    };
  } catch {
    return {
      folderName: FOLDER_NAME,
      folderId: null,
      manifestFileId: null,
      lastSyncedAt: null,
      repoPath: repoRoot,
      version: null,
      files: {},
    };
  }
}

function buildReadmeContent(version) {
  return `# Command Center — Google Drive Backup

Version: \`${version}\`

This folder mirrors the **Command Center** source archive and Windows desktop builds.

## Contents
- \`Command-Center-source.zip\` — Clean monorepo source archive (excludes \`node_modules/\`, \`dist/\`, \`data/\`, \`release/\`, \`web-dist/\`, \`.git/\`, \`.env\`, and logs).
- \`Command Center-${version}-portable.exe\` — Standalone single-file Windows portable executable.
- \`Command Center-Setup-${version}.exe\` — Windows NSIS installer executable.
- \`Command Center-${version}-android-debug.apk\` — Android companion debug APK (latest version only).
- \`SYNC_MANIFEST.json\` — File IDs and SHA-256 checksums used for incremental in-place updates.
- \`README-DRIVE-BACKUP.md\` — This guide.

> **Security Note:** Local runtime state, SQLite databases, agent workspaces, browser profiles, and encrypted Vault secrets (\`data/vault.enc\`, \`data/vault.key.dpapi\`) are intentionally **not** included in this backup.

## Running the Prebuilt Desktop App (Windows)
1. Download either \`Command Center-${version}-portable.exe\` (no install required) or \`Command Center-Setup-${version}.exe\`.
2. Launch it. Packaged builds persist data locally under \`%APPDATA%\\Command Center\\data\`.
3. Closing the main window minimizes to the System Tray; right-click the tray icon and choose **Quit Command Center** to exit cleanly.

## Restoring & Rebuilding from Source
Requires Node.js >= 22.5.0 (Windows 11 or Linux).

\`\`\`powershell
# 1. Extract Command-Center-source.zip into a folder
Expand-Archive .\\Command-Center-source.zip -DestinationPath .\\Command-Center
cd .\\Command-Center

# 2. Install dependencies
npm.cmd install

# 3. Build shared, daemon, and web packages
npm.cmd run build

# 4. Run typecheck or verification suites
npm.cmd run typecheck
npm.cmd run verify:phase1

# 5. Rebuild Windows .exe installers
npm.cmd run desktop:build
\`\`\`

*(On Linux/macOS, use \`npm\` instead of \`npm.cmd\`.)*
`;
}

async function runStage() {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const version = String(pkg.version || '0.0.0');

  fs.mkdirSync(stagingDir, { recursive: true });

  // 1. Source ZIP + deterministic source tree hash
  const sourceFiles = collectSourceFiles(repoRoot);
  sourceFiles.sort((a, b) => a.relPath.localeCompare(b.relPath, 'en'));
  const sourceZipPath = path.join(stagingDir, 'Command-Center-source.zip');
  createDeterministicZip(sourceFiles, sourceZipPath);
  const sourceTreeSha256 = computeSourceTreeSha256(sourceFiles);
  const sourceZipSize = fs.statSync(sourceZipPath).size;

  // 2. Restore README
  const readmePath = path.join(stagingDir, 'README-DRIVE-BACKUP.md');
  const readmeContent = buildReadmeContent(version);
  fs.writeFileSync(readmePath, readmeContent, 'utf8');
  const readmeSha256 = crypto.createHash('sha256').update(readmeContent, 'utf8').digest('hex');
  const readmeSize = fs.statSync(readmePath).size;

  const targets = [
    {
      key: 'source',
      driveName: 'Command-Center-source.zip',
      localPath: sourceZipPath,
      mimeType: 'application/zip',
      sha256: sourceTreeSha256,
      sizeBytes: sourceZipSize,
      entryCount: sourceFiles.length,
    },
    {
      key: 'readme',
      driveName: 'README-DRIVE-BACKUP.md',
      localPath: readmePath,
      mimeType: 'text/markdown',
      sha256: readmeSha256,
      sizeBytes: readmeSize,
    },
  ];

  // 2b. CHANGELOG.md
  const changelogPath = path.join(repoRoot, 'CHANGELOG.md');
  if (fs.existsSync(changelogPath)) {
    const changelogBuf = fs.readFileSync(changelogPath);
    targets.push({
      key: 'changelog',
      driveName: 'CHANGELOG.md',
      localPath: changelogPath,
      mimeType: 'text/markdown',
      sha256: crypto.createHash('sha256').update(changelogBuf).digest('hex'),
      sizeBytes: changelogBuf.length,
    });
  }

  // 3. Portable .exe
  const portableExe = findLatestReleaseExe(/^Command Center-.*-portable\.exe$/i);
  if (portableExe) {
    targets.push({
      key: 'portable',
      driveName: portableExe.name,
      localPath: portableExe.fullPath,
      mimeType: 'application/vnd.microsoft.portable-executable',
      sha256: await sha256FileStream(portableExe.fullPath),
      sizeBytes: portableExe.sizeBytes,
    });
  }

  // 4. NSIS Installer .exe
  const installerExe = findLatestReleaseExe(/^Command Center-Setup-.*\.exe$/i);
  if (installerExe) {
    targets.push({
      key: 'installer',
      driveName: installerExe.name,
      localPath: installerExe.fullPath,
      mimeType: 'application/vnd.microsoft.portable-executable',
      sha256: await sha256FileStream(installerExe.fullPath),
      sizeBytes: installerExe.sizeBytes,
    });
  }

  // 5. Android Companion Debug APK (single latest version, replaced in-place on Drive)
  const apkFile = findLatestReleaseApk();
  if (apkFile) {
    targets.push({
      key: 'androidApk',
      driveName: `Command Center-${version}-android-debug.apk`,
      localPath: apkFile.fullPath,
      mimeType: 'application/vnd.android.package-archive',
      sha256: await sha256FileStream(apkFile.fullPath),
      sizeBytes: apkFile.sizeBytes,
    });
  }

  const manifest = readExistingManifest();
  let changedCount = 0;
  const items = targets.map((item) => {
    const prev = manifest.files[item.key];
    let action = 'upload';
    let fileId = null;
    let previousDriveName = null;

    if (prev && prev.driveName === item.driveName && prev.sha256 === item.sha256 && prev.fileId) {
      action = 'skip';
      fileId = prev.fileId;
    } else if (prev && prev.fileId && prev.driveName === item.driveName) {
      action = 'update';
      fileId = prev.fileId;
      changedCount += 1;
    } else if (prev && prev.fileId && prev.driveName !== item.driveName) {
      action = 'update_and_rename';
      fileId = prev.fileId;
      previousDriveName = prev.driveName;
      changedCount += 1;
    } else {
      action = 'upload';
      fileId = null;
      changedCount += 1;
    }

    return {
      key: item.key,
      driveName: item.driveName,
      localPath: item.localPath,
      mimeType: item.mimeType,
      sha256: item.sha256,
      sizeBytes: item.sizeBytes,
      ...(item.entryCount !== undefined ? { entryCount: item.entryCount } : {}),
      ...(previousDriveName ? { previousDriveName } : {}),
      action,
      fileId,
    };
  });

  const output = {
    status: changedCount > 0 ? 'changes_detected' : 'up_to_date',
    version,
    folderId: manifest.folderId,
    folderName: FOLDER_NAME,
    manifestFileId: manifest.manifestFileId,
    changedCount,
    items,
  };

  fs.writeFileSync(stagedStatePath, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(output, null, 2));
}

function parseCommitArgs(argv) {
  let folderId = null;
  let manifestFileId = null;
  const records = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--folder-id' && i + 1 < argv.length) {
      folderId = argv[++i];
    } else if (arg === '--manifest-file-id' && i + 1 < argv.length) {
      manifestFileId = argv[++i];
    } else if (arg === '--record' && i + 1 < argv.length) {
      const pair = argv[++i];
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) {
        throw new Error(`Invalid --record argument "${pair}". Expected <key>=<fileId>.`);
      }
      const key = pair.slice(0, eqIdx).trim();
      const id = pair.slice(eqIdx + 1).trim();
      if (!key || !id) {
        throw new Error(`Invalid --record argument "${pair}". Expected non-empty <key>=<fileId>.`);
      }
      records[key] = id;
    } else {
      throw new Error(`Unknown commit flag: ${arg}`);
    }
  }

  return { folderId, manifestFileId, records };
}

function runCommit(argv) {
  const { folderId, manifestFileId, records } = parseCommitArgs(argv);
  const manifest = readExistingManifest();
  const staged = fs.existsSync(stagedStatePath)
    ? JSON.parse(fs.readFileSync(stagedStatePath, 'utf8'))
    : null;

  const nowIso = new Date().toISOString();
  const nextFiles = { ...manifest.files };

  if (staged && Array.isArray(staged.items)) {
    for (const item of staged.items) {
      const recordedId = records[item.key];
      const prev = nextFiles[item.key];
      if (recordedId) {
        nextFiles[item.key] = {
          driveName: item.driveName,
          sha256: item.sha256,
          sizeBytes: item.sizeBytes,
          mimeType: item.mimeType,
          fileId: recordedId,
          syncedAt: nowIso,
        };
      } else if (prev && prev.driveName === item.driveName && prev.sha256 === item.sha256 && prev.fileId) {
        nextFiles[item.key] = prev;
      }
    }
  }

  // Handle any --record keys that weren't in stagedState (defensive)
  for (const [key, id] of Object.entries(records)) {
    if (!nextFiles[key] || nextFiles[key].fileId !== id) {
      nextFiles[key] = {
        ...(nextFiles[key] ?? {}),
        fileId: id,
        syncedAt: nowIso,
      };
    }
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const updatedManifest = {
    folderName: FOLDER_NAME,
    folderId: folderId ?? manifest.folderId,
    manifestFileId: manifestFileId ?? manifest.manifestFileId,
    lastSyncedAt: nowIso,
    repoPath: repoRoot,
    version: staged?.version ?? String(pkg.version || '0.0.0'),
    files: nextFiles,
  };

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  const json = JSON.stringify(updatedManifest, null, 2) + '\n';
  fs.writeFileSync(manifestPath, json, 'utf8');
  fs.writeFileSync(stagingManifestPath, json, 'utf8');
  console.log(json.trimEnd());
}

function runClean() {
  fs.rmSync(stagingDir, { recursive: true, force: true });
  console.log(JSON.stringify({ cleaned: true, stagingDir }));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'stage') {
    await runStage();
  } else if (command === 'commit') {
    runCommit(rest);
  } else if (command === 'clean') {
    runClean();
  } else {
    console.error('Usage: node scripts/driveSyncHelper.mjs <stage|commit|clean> [options]');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[driveSyncHelper] Error:', err);
  process.exit(1);
});
