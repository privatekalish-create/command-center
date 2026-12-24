import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, Notification } from 'electron';
import {
  buildWindowsUpdaterScript,
  LocalAutoUpdaterCore,
  readBuildInfo,
  type DesktopUpdateState,
} from './updaterCore';

export function detectInstalledAppSupport(): boolean {
  if (process.platform !== 'win32') return false;
  if (!app.isPackaged) return false;
  if (process.env.PORTABLE_EXECUTABLE_FILE) return false;
  if (process.env.CC_DISABLE_UPDATER === '1') return false;
  const uninstaller = path.join(path.dirname(process.execPath), 'Uninstall Command Center.exe');
  return fs.existsSync(uninstaller);
}

export function createDesktopUpdater(
  onStateChange: (state: DesktopUpdateState) => void,
): LocalAutoUpdaterCore {
  const buildInfo = readBuildInfo(__dirname);
  const userDataDir = app.getPath('userData');
  const installedExe = process.execPath;
  const supported = detectInstalledAppSupport();

  return new LocalAutoUpdaterCore({
    buildInfo,
    userDataDir,
    installedExe,
    supported,
    envFeedPath: process.env.CC_UPDATE_FEED_PATH,
    onStateChange,
    onLaunchInstaller: async ({ installerPath, installedExe: exe, installDir, targetBuildId }) => {
      const logPath = path.join(userDataDir, 'updater.log');
      const psPath = path.join(os.tmpdir(), `cc-updater-${Date.now()}.ps1`);
      const script = buildWindowsUpdaterScript({
        parentPid: process.pid,
        installedExe: exe,
        installDir,
        installerPath,
        logPath,
        targetBuildId,
      });
      fs.writeFileSync(psPath, script, 'utf8');

      if (Notification.isSupported()) {
        new Notification({
          title: 'Command Center',
          body: 'Updating Command Center to latest build...',
          silent: true,
        }).show();
      }

      await new Promise((r) => setTimeout(r, 200));

      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', psPath],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        },
      );
      child.unref();

      app.exit(0);
    },
  });
}
