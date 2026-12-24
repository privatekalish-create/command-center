import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function runPowerShellStdin(command: string, stdinText: string): string {
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    input: stdinText,
    encoding: 'utf-8',
    shell: false,
    windowsHide: true,
    timeout: 10_000,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Windows DPAPI call failed (exit ${res.status}): ${(res.stderr || '').trim().slice(0, 240)}`);
  }
  return (res.stdout || '').trim();
}

function dpapiProtect(rawKey: Buffer): string {
  const script =
    "Add-Type -AssemblyName System.Security; " +
    "$in=[Console]::In.ReadToEnd().Trim(); " +
    "$bytes=[Convert]::FromBase64String($in); " +
    "$enc=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Convert]::ToBase64String($enc)";
  return runPowerShellStdin(script, rawKey.toString('base64'));
}

function dpapiUnprotect(protectedBase64: string): Buffer {
  const script =
    "Add-Type -AssemblyName System.Security; " +
    "$in=[Console]::In.ReadToEnd().Trim(); " +
    "$bytes=[Convert]::FromBase64String($in); " +
    "$dec=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Convert]::ToBase64String($dec)";
  const b64 = runPowerShellStdin(script, protectedBase64);
  return Buffer.from(b64, 'base64');
}

/**
 * Loads or generates the 32-byte AES-256-GCM Vault master key:
 * 1. If CC_VAULT_PASSPHRASE is set -> scrypt-derived key using persisted data/vault.salt.
 * 2. On Windows -> random 32-byte key sealed via DPAPI (CurrentUser) over stdin into data/vault.key.dpapi.
 * 3. On Linux/POSIX -> random 32-byte key stored in data/vault.key with 0o600 permissions.
 */
export function loadOrCreateMasterKey(dataDir: string): { key: Buffer; source: string } {
  fs.mkdirSync(dataDir, { recursive: true });

  const passphrase = process.env.CC_VAULT_PASSPHRASE;
  if (passphrase && passphrase.length > 0) {
    const saltPath = path.join(dataDir, 'vault.salt');
    let salt: Buffer;
    if (fs.existsSync(saltPath)) {
      salt = fs.readFileSync(saltPath);
    } else {
      salt = crypto.randomBytes(32);
      fs.writeFileSync(saltPath, salt, { mode: 0o600 });
    }
    return {
      key: crypto.scryptSync(passphrase, salt, 32),
      source: 'env:CC_VAULT_PASSPHRASE',
    };
  }

  if (process.platform === 'win32') {
    const dpapiPath = path.join(dataDir, 'vault.key.dpapi');
    if (fs.existsSync(dpapiPath)) {
      const protectedB64 = fs.readFileSync(dpapiPath, 'utf-8').trim();
      const key = dpapiUnprotect(protectedB64);
      if (key.length !== 32) {
        throw new Error('Unsealed DPAPI vault master key has invalid length');
      }
      return { key, source: 'windows-dpapi' };
    }
    const key = crypto.randomBytes(32);
    const protectedB64 = dpapiProtect(key);
    fs.writeFileSync(dpapiPath, protectedB64, 'utf-8');
    return { key, source: 'windows-dpapi' };
  }

  const keyPath = path.join(dataDir, 'vault.key');
  if (fs.existsSync(keyPath)) {
    const key = fs.readFileSync(keyPath);
    if (key.length !== 32) {
      throw new Error('Vault master key file has invalid length');
    }
    return { key, source: 'file:0600' };
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key, { mode: 0o600 });
  return { key, source: 'file:0600' };
}
