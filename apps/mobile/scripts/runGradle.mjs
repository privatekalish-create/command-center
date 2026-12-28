#!/usr/bin/env node
/**
 * Cross-platform Gradle runner for the Command Center Android app.
 *
 * Locates gradlew.bat (Windows) or gradlew (macOS/Linux), verifies that
 * Java (JDK) and the Android SDK are discoverable, and runs the requested
 * Gradle task(s) with clear diagnostics if prerequisites are missing.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const mobileRoot = path.resolve(__dirname, '..');
const androidDir = path.join(mobileRoot, 'android');

const tasks = process.argv.slice(2);
if (tasks.length === 0) {
  console.error('Usage: node scripts/runGradle.mjs <gradle-task> [...args]');
  process.exit(1);
}

const isWindows = process.platform === 'win32';
const gradleWrapper = path.join(androidDir, isWindows ? 'gradlew.bat' : 'gradlew');

if (!fs.existsSync(gradleWrapper)) {
  console.error(`ERROR: Gradle wrapper not found at ${gradleWrapper}`);
  console.error('Run "npx cap add android" inside apps/mobile first.');
  process.exit(1);
}

function detectJavaHome() {
  if (process.env.JAVA_HOME && fs.existsSync(process.env.JAVA_HOME)) {
    return process.env.JAVA_HOME;
  }
  const javaCheck = spawnSync(isWindows ? 'where.exe' : 'which', ['java'], {
    encoding: 'utf8',
    shell: false,
  });
  if (javaCheck.status === 0 && javaCheck.stdout.trim()) {
    return null; // java is on PATH
  }
  return '';
}

function parseLocalPropertiesSdkDir() {
  const localPropsPath = path.join(androidDir, 'local.properties');
  if (!fs.existsSync(localPropsPath)) {
    return null;
  }
  const raw = fs.readFileSync(localPropsPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^sdk\.dir\s*=\s*(.+)$/.exec(trimmed);
    if (match) {
      return match[1].replace(/\\:/g, ':').replace(/\\\\/g, '\\').trim();
    }
  }
  return null;
}

function detectAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    parseLocalPropertiesSdkDir(),
  ];

  if (isWindows) {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      candidates.push(path.join(localAppData, 'Android', 'Sdk'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push(path.join(os.homedir(), 'Library', 'Android', 'sdk'));
  } else {
    candidates.push(path.join(os.homedir(), 'Android', 'Sdk'));
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

const javaHome = detectJavaHome();
if (javaHome === '') {
  console.error('ERROR: JDK not found.');
  console.error('Install JDK 17 or JDK 21 (Eclipse Temurin / Android Studio JBR) and set JAVA_HOME.');
  console.error('Example (Windows PowerShell):');
  console.error('  $env:JAVA_HOME = "C:\\Program Files\\Eclipse Adoptium\\jdk-21.0.x-hotspot"');
  process.exit(1);
}

const androidSdk = detectAndroidSdk();
if (!androidSdk) {
  console.error('ERROR: Android SDK not found.');
  console.error('Install Android Studio (or Android command-line tools) and SDK Platform 35, then set ANDROID_HOME or create apps/mobile/android/local.properties.');
  console.error('Example (Windows PowerShell):');
  console.error('  $env:ANDROID_HOME = "$env:LOCALAPPDATA\\Android\\Sdk"');
  console.error('  $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME');
  console.error('Or create apps/mobile/android/local.properties with:');
  console.error('  sdk.dir=C:\\\\Users\\\\<you>\\\\AppData\\\\Local\\\\Android\\\\Sdk');
  process.exit(1);
}

const env = {
  ...process.env,
  ANDROID_HOME: androidSdk,
  ANDROID_SDK_ROOT: androidSdk,
};
if (javaHome) {
  env.JAVA_HOME = javaHome;
}

console.log(`[mobile:gradle] JDK detected via ${javaHome ? 'JAVA_HOME' : 'PATH'}`);
console.log(`[mobile:gradle] Android SDK configured: ${Boolean(androidSdk)}`);
console.log(`[mobile:gradle] Running Gradle task(s): ${tasks.join(' ')}`);

const result = spawnSync(gradleWrapper, tasks, {
  cwd: androidDir,
  stdio: 'inherit',
  env,
  shell: isWindows,
});

if (result.error) {
  console.error(`ERROR: Failed to launch Gradle wrapper: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
