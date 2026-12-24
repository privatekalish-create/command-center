import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const releaseDir = path.join(repoRoot, 'release');
const feedPath = path.join(releaseDir, 'latest-build.json');

function sha256FileStream(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function psEscape(str) {
  return str.replace(/'/g, "''");
}

function resolveInstallDir() {
  const fallback = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Command Center');
  try {
    const ps = `
      $entry = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -like '*Command Center*' } | Select-Object -First 1
      if ($entry -and $entry.InstallLocation) { $entry.InstallLocation }
      elseif ($entry -and $entry.UninstallString -match '^"([^"]+)"') { Split-Path -Parent $matches[1] }
    `;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
    }).trim();
    if (out && fs.existsSync(out)) return out;
  } catch {
    // ignore and use fallback
  }
  return fallback;
}

function getRunningInstalledPids(installedExe) {
  const ps = `
    $target = '${psEscape(installedExe)}'.ToLowerInvariant()
    Get-CimInstance Win32_Process -Filter "Name = 'Command Center.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.ExecutablePath -and ($_.ExecutablePath.ToLowerInvariant() -eq $target) } |
      Select-Object -ExpandProperty ProcessId
  `;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
  }).trim();
  if (!out) return [];
  return out
    .split(/\r?\n/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

async function main() {
  if (process.platform !== 'win32') {
    console.error('[UPDATE INSTALLED] Windows only.');
    process.exit(1);
  }
  if (!fs.existsSync(feedPath)) {
    console.error(`[UPDATE INSTALLED] Missing release feed at ${feedPath}. Run "npm.cmd run desktop:build" first.`);
    process.exit(1);
  }
  const feed = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
  const installerPath = fs.existsSync(path.join(releaseDir, feed.installerFile))
    ? path.join(releaseDir, feed.installerFile)
    : feed.installerPath;

  if (!fs.existsSync(installerPath)) {
    console.error(`[UPDATE INSTALLED] Missing installer at ${installerPath}.`);
    process.exit(1);
  }

  const actualHash = await sha256FileStream(installerPath);
  if (actualHash.toLowerCase() !== String(feed.installerSha256).toLowerCase()) {
    console.error('[UPDATE INSTALLED] Installer SHA-256 mismatch! Rebuild before installing.');
    process.exit(1);
  }

  const installDir = resolveInstallDir();
  const installedExe = path.join(installDir, 'Command Center.exe');
  const shouldLaunchArg = process.argv.includes('--launch');

  let pids = getRunningInstalledPids(installedExe);
  const wasRunning = pids.length > 0;
  console.log(`[UPDATE INSTALLED] Target dir: ${installDir}`);
  console.log(`[UPDATE INSTALLED] Build: ${feed.buildId} (wasRunning=${wasRunning})`);

  if (wasRunning) {
    // 1. Try graceful --quit (supported by updater-enabled builds)
    try {
      const quitChild = spawn(installedExe, ['--quit'], { stdio: 'ignore', detached: true, windowsHide: true });
      quitChild.unref();
    } catch {
      // ignore
    }
    const gracefulDeadline = Date.now() + 5_000;
    while (Date.now() < gracefulDeadline) {
      await new Promise((r) => setTimeout(r, 300));
      pids = getRunningInstalledPids(installedExe);
      if (pids.length === 0) break;
    }

    // 2. Fallback for upgrading pre-updater running copy: stop only PIDs matching installedExe
    if (pids.length > 0) {
      console.log(`[UPDATE INSTALLED] Stopping pre-updater installed PIDs: ${pids.join(', ')}`);
      for (const pid of pids) {
        try {
          execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
        } catch {
          // ignore if already gone
        }
      }
      const stopDeadline = Date.now() + 8_000;
      while (Date.now() < stopDeadline) {
        await new Promise((r) => setTimeout(r, 250));
        if (getRunningInstalledPids(installedExe).length === 0) break;
      }
    }
  }

  await new Promise((r) => setTimeout(r, 400));
  console.log(`[UPDATE INSTALLED] Running silent installer: ${installerPath}`);
  const installPs = `
    $proc = Start-Process -FilePath '${psEscape(installerPath)}' -ArgumentList "/S /currentuser /D=${psEscape(installDir)}" -Wait -PassThru -WindowStyle Hidden
    if (-not $proc) { exit -1 }
    exit $proc.ExitCode
  `;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', installPs], {
    stdio: 'inherit',
  });

  const unpackedAsar = path.join(releaseDir, 'win-unpacked', 'resources', 'app.asar');
  const installedAsar = path.join(installDir, 'resources', 'app.asar');
  if (!fs.existsSync(installedAsar)) {
    console.error(`[UPDATE INSTALLED] Missing installed app.asar at ${installedAsar}`);
    process.exit(1);
  }
  const expectedAsarHash = await sha256FileStream(unpackedAsar);
  const installedAsarHash = await sha256FileStream(installedAsar);
  if (expectedAsarHash !== installedAsarHash) {
    console.error(`[UPDATE INSTALLED] app.asar mismatch! expected=${expectedAsarHash} got=${installedAsarHash}`);
    process.exit(1);
  }
  console.log(`[UPDATE INSTALLED] Verified installed app.asar SHA-256=${installedAsarHash.slice(0, 12)}...`);

  if (wasRunning || shouldLaunchArg) {
    const child = spawn(installedExe, [], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    const deadline = Date.now() + 20_000;
    let healthy = false;
    while (Date.now() < deadline) {
      try {
        const res = await fetch('http://127.0.0.1:4040/api/health');
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    if (!healthy) {
      console.error('[UPDATE INSTALLED] Relaunched app did not report healthy on http://127.0.0.1:4040/api/health');
      process.exit(1);
    }
    console.log('[UPDATE INSTALLED] Relaunched Command Center and confirmed /api/health OK.');
  }
}

main().catch((err) => {
  console.error('[UPDATE INSTALLED] Error:', err);
  process.exit(1);
});
