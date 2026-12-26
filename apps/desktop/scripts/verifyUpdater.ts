import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LocalAutoUpdaterCore,
  type BuildInfo,
  type DesktopUpdateState,
  type LaunchInstallerParams,
} from '../src/updaterCore.js';

function sha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-updater-verify-'));
  const userDataDir = path.join(tempRoot, 'userData');
  const releaseDir = path.join(tempRoot, 'release');
  const installDir = path.join(tempRoot, 'installed');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.mkdirSync(installDir, { recursive: true });

  const feedPath = path.join(releaseDir, 'latest-build.json');
  const installerFile = 'Command Center-Setup-0.1.0.exe';
  const installerPath = path.join(releaseDir, installerFile);
  const installerBytes = Buffer.from('FAKE_INSTALLER_PAYLOAD_FOR_SHA256_CHECK_V2');
  fs.writeFileSync(installerPath, installerBytes);
  const goodHash = sha256(installerBytes);

  const currentBuild: BuildInfo = {
    version: '0.1.0',
    buildId: '0.1.0-20261223T100000Z-aaaa1111',
    builtAt: '2026-12-23T10:00:00.000Z',
    contentHash: 'aaaa1111',
    defaultFeedPath: feedPath,
  };

  const launched: LaunchInstallerParams[] = [];
  const states: DesktopUpdateState[] = [];

  const createCore = (udDir = userDataDir) =>
    new LocalAutoUpdaterCore({
      buildInfo: currentBuild,
      userDataDir: udDir,
      installedExe: path.join(installDir, 'Command Center.exe'),
      supported: true,
      pollIntervalMs: 0,
      onLaunchInstaller: (params) => {
        launched.push(params);
      },
      onStateChange: (st) => {
        states.push(st);
      },
    });

  try {
    // 1. up_to_date when buildId matches
    fs.writeFileSync(
      feedPath,
      JSON.stringify({
        version: '0.1.0',
        buildId: currentBuild.buildId,
        builtAt: currentBuild.builtAt,
        installerFile,
        installerPath,
        installerSha256: goodHash,
        installerSizeBytes: installerBytes.length,
      }),
    );
    const core1 = createCore();
    const s1 = await core1.checkForUpdates();
    assert.equal(s1.status, 'up_to_date');
    pass('1. Matching buildId returns up_to_date');

    // 2. Downgrade guard: older builtAt ignored
    fs.writeFileSync(
      feedPath,
      JSON.stringify({
        version: '0.1.0',
        buildId: '0.1.0-20261223T090000Z-old00000',
        builtAt: '2026-12-23T09:00:00.000Z',
        installerFile,
        installerPath,
        installerSha256: goodHash,
        installerSizeBytes: installerBytes.length,
      }),
    );
    const s2 = await core1.checkForUpdates();
    assert.equal(s2.status, 'up_to_date');
    assert.match(s2.message ?? '', /older/i);
    pass('2. Downgrade protection ignores older builtAt');

    // 3. Checksum mismatch rejected
    const newerBuildId = '0.1.0-20261223T110000Z-bbbb2222';
    fs.writeFileSync(
      feedPath,
      JSON.stringify({
        version: '0.1.0',
        buildId: newerBuildId,
        builtAt: '2026-12-23T11:00:00.000Z',
        installerFile,
        installerPath,
        installerSha256: '0'.repeat(64),
        installerSizeBytes: installerBytes.length,
      }),
    );
    const s3 = await core1.checkForUpdates();
    assert.equal(s3.status, 'error');
    assert.match(s3.message ?? '', /checksum mismatch/i);
    assert.equal(launched.length, 0);
    pass('3. Integrity check rejects mismatched SHA-256');

    // 4. Valid newer build transitions to available
    fs.writeFileSync(
      feedPath,
      JSON.stringify({
        version: '0.1.0',
        buildId: newerBuildId,
        builtAt: '2026-12-23T11:00:00.000Z',
        installerFile,
        installerPath,
        installerSha256: goodHash,
        installerSizeBytes: installerBytes.length,
      }),
    );
    const s4 = await core1.checkForUpdates();
    assert.equal(s4.status, 'available');
    assert.equal(s4.availableBuildId, newerBuildId);
    pass('4. Valid newer build with matching SHA-256 becomes available');

    // 5. Auto-apply on launch invokes onLaunchInstaller once & writes attempt record
    const applied = await core1.checkAndAutoApplyOnLaunch();
    assert.equal(applied, true);
    assert.equal(launched.length, 1);
    assert.equal(launched[0].targetBuildId, newerBuildId);
    assert.ok(fs.existsSync(path.join(userDataDir, 'updater-attempt.json')));
    pass('5. Auto-apply on launch triggers installer and logs attempt');

    // 6. Anti-loop guard prevents immediate second auto-apply for same buildId
    const secondTry = await core1.checkAndAutoApplyOnLaunch();
    assert.equal(secondTry, false);
    assert.equal(launched.length, 1);
    assert.equal(core1.getState().status, 'error');
    assert.match(core1.getState().message ?? '', /did not complete/i);
    pass('6. Anti-loop cooldown blocks repeated auto-update loop');

    // 7. Live fs.watch detection + persisted autoUpdateOnLaunch toggle
    const udDir2 = path.join(tempRoot, 'userData2');
    fs.mkdirSync(udDir2, { recursive: true });
    const core2 = createCore(udDir2);
    core2.setAutoUpdateOnLaunch(false);
    const reloaded = createCore(udDir2);
    assert.equal(reloaded.getState().autoUpdateOnLaunch, false);

    // Clear feed to same build, start watching, then write newer build
    fs.writeFileSync(
      feedPath,
      JSON.stringify({
        version: '0.1.0',
        buildId: currentBuild.buildId,
        builtAt: currentBuild.builtAt,
        installerFile,
        installerPath,
        installerSha256: goodHash,
        installerSizeBytes: installerBytes.length,
      }),
    );
    await reloaded.checkForUpdates();
    assert.equal(reloaded.getState().status, 'up_to_date');

    reloaded.startWatching();
    const watchBuildId = '0.1.0-20261223T120000Z-cccc3333';
    await new Promise((r) => setTimeout(r, 150));
    fs.writeFileSync(
      feedPath,
      JSON.stringify({
        version: '0.1.0',
        buildId: watchBuildId,
        builtAt: '2026-12-23T12:00:00.000Z',
        installerFile,
        installerPath,
        installerSha256: goodHash,
        installerSizeBytes: installerBytes.length,
      }),
    );

    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && reloaded.getState().status !== 'available') {
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(reloaded.getState().status, 'available');
    assert.equal(reloaded.getState().availableBuildId, watchBuildId);

    // Even with available build, disabled autoUpdateOnLaunch suppresses auto-apply
    const autoAppliedWhileDisabled = await reloaded.checkAndAutoApplyOnLaunch();
    assert.equal(autoAppliedWhileDisabled, false);
    assert.equal(launched.length, 1);
    reloaded.dispose();
    pass('7. Live fs.watch detection & persisted auto-update toggle');

    // 8. SemVer upgrade accepted even with same timestamp; SemVer downgrade rejected even with newer timestamp
    const semverUpgradeId = '0.6.0-20261223T100000Z-dddd4444';
    fs.writeFileSync(
      feedPath,
      JSON.stringify({
        version: '0.6.0',
        buildId: semverUpgradeId,
        builtAt: currentBuild.builtAt, // same timestamp
        installerFile,
        installerPath,
        installerSha256: goodHash,
        installerSizeBytes: installerBytes.length,
      }),
    );
    const s8up = await core2.checkForUpdates();
    assert.equal(s8up.status, 'available');
    assert.equal(s8up.availableVersion, '0.6.0');
    assert.match(s8up.message ?? '', /v0\.6\.0/);

    const higherBuild: BuildInfo = {
      version: '0.6.0',
      buildId: '0.6.0-20261223T100000Z-eeee5555',
      builtAt: '2026-12-23T10:00:00.000Z',
      contentHash: 'eeee5555',
      defaultFeedPath: feedPath,
    };
    const coreHigher = new LocalAutoUpdaterCore({
      buildInfo: higherBuild,
      userDataDir: udDir2,
      installedExe: path.join(installDir, 'Command Center.exe'),
      supported: true,
      pollIntervalMs: 0,
    });
    fs.writeFileSync(
      feedPath,
      JSON.stringify({
        version: '0.5.0',
        buildId: '0.5.0-20261223T235959Z-old00000',
        builtAt: '2026-12-23T23:59:59.000Z', // newer timestamp, older SemVer
        installerFile,
        installerPath,
        installerSha256: goodHash,
        installerSizeBytes: installerBytes.length,
      }),
    );
    const s8down = await coreHigher.checkForUpdates();
    assert.equal(s8down.status, 'up_to_date');
    assert.match(s8down.message ?? '', /older/i);
    pass('8. SemVer upgrade & downgrade guards');

    // 9. Public build empty defaultFeedPath parses cleanly and disables watcher safely
    const publicDistDir = path.join(tempRoot, 'public-dist');
    fs.mkdirSync(publicDistDir, { recursive: true });
    fs.writeFileSync(
      path.join(publicDistDir, 'build-info.json'),
      JSON.stringify({
        version: '0.6.0',
        buildId: '0.6.0-public',
        builtAt: '2026-12-25T00:00:00.000Z',
        contentHash: 'abc123',
        defaultFeedPath: '',
      }),
    );
    const { readBuildInfo } = await import('../src/updaterCore.js');
    const pubInfo = readBuildInfo(publicDistDir);
    assert.equal(pubInfo.defaultFeedPath, '');
    assert.equal(pubInfo.buildId, '0.6.0-public');
    const pubCore = new LocalAutoUpdaterCore({
      buildInfo: pubInfo,
      userDataDir: path.join(tempRoot, 'ud-public'),
      installedExe: path.join(installDir, 'Command Center.exe'),
      supported: true,
      pollIntervalMs: 0,
    });
    const s9 = await pubCore.checkForUpdates();
    assert.equal(s9.status, 'up_to_date');
    pubCore.startWatching();
    pubCore.dispose();
    pass('9. Public build empty defaultFeedPath handling');

    console.log('\nALL 9 AUTO-UPDATER CHECKS PASSED.');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nAUTO-UPDATER VERIFICATION FAILED:', err);
  process.exit(1);
});
