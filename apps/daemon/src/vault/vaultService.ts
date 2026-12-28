import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CreateVaultEntryInput, UpdateVaultEntryInput, VaultHandleRecord, VaultKind } from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import { loadOrCreateMasterKey } from './masterKeyProvider.js';
import type { SecretRedactor } from './secretRedactor.js';
import { generateTotp } from './totp.js';

interface VaultEntryPayload {
  id: string;
  handle: string;
  label: string;
  kind: VaultKind;
  domainScope: string | null;
  username?: string;
  password?: string;
  totpSecret?: string;
  secretValue?: string;
  cardholderName?: string;
  cardNumber?: string;
  cardExpMonth?: string;
  cardExpYear?: string;
  cardCvv?: string;
  billingZip?: string;
  fullName?: string;
  email?: string;
  phone?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
  allowedAgentIds: string[];
  createdAt: string;
  updatedAt: string;
}

interface EncryptedVaultEnvelope {
  version: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

export interface ResolvedVaultCredentials {
  handle: string;
  kind: VaultKind;
  username?: string;
  password?: string;
  totpCode?: string;
  secretValue?: string;
  cardholderName?: string;
  cardNumber?: string;
  cardExpMonth?: string;
  cardExpYear?: string;
  cardCvv?: string;
  billingZip?: string;
  fullName?: string;
  email?: string;
  phone?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
}

function detectCardBrand(rawPan: string): string {
  const digits = rawPan.replace(/\D/g, '');
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'Amex';
  if (/^6(?:011|5)/.test(digits)) return 'Discover';
  return 'Card';
}

function cardLast4(rawPan: string): string | null {
  const digits = rawPan.replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

export function normalizeHost(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  try {
    if (cleaned.includes('://')) {
      return new URL(cleaned).hostname.toLowerCase();
    }
  } catch {
    // fall through
  }
  let start = 0;
  let end = cleaned.length;
  while (start < end && cleaned[start] === '/') start += 1;
  while (end > start && cleaned[end - 1] === '/') end -= 1;
  return cleaned.slice(start, end).split('/')[0].split(':')[0];
}

export function domainMatchesScope(hostname: string, domainScope: string | null): boolean {
  if (!domainScope || !domainScope.trim()) return true;
  const host = normalizeHost(hostname);
  const scope = normalizeHost(domainScope);
  if (!host || !scope) return false;
  return host === scope || host.endsWith(`.${scope}`);
}

export class VaultService {
  private readonly vaultPath: string;
  private masterKey: Buffer;
  public readonly keySource: string;
  private entries = new Map<string, VaultEntryPayload>();

  constructor(
    dataDir: string,
    private readonly store: CommandCenterStore,
    private readonly redactor: SecretRedactor,
  ) {
    this.vaultPath = path.join(dataDir, 'vault.enc');
    const loaded = loadOrCreateMasterKey(dataDir);
    this.masterKey = loaded.key;
    this.keySource = loaded.source;
    this.loadFromDisk();
    this.syncRedactor();
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.vaultPath)) return;
    const raw = fs.readFileSync(this.vaultPath, 'utf-8');
    const env = JSON.parse(raw) as EncryptedVaultEnvelope;
    if (env.alg !== 'aes-256-gcm' || !env.iv || !env.tag || !env.data) {
      throw new Error('Corrupted or unsupported vault.enc envelope');
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.masterKey, Buffer.from(env.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(env.data, 'base64')), decipher.final()]).toString('utf-8');
    const parsed = JSON.parse(plain) as { entries?: VaultEntryPayload[] };
    this.entries.clear();
    for (const entry of parsed.entries ?? []) {
      this.entries.set(entry.handle, entry);
      this.syncHandleRow(entry);
    }
  }

  private saveToDisk(): void {
    const plain = JSON.stringify({ entries: Array.from(this.entries.values()) });
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.masterKey, iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf-8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const envelope: EncryptedVaultEnvelope = {
      version: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    };
    const tmpPath = `${this.vaultPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(envelope, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, this.vaultPath);
  }

  private syncHandleRow(entry: VaultEntryPayload): VaultHandleRecord {
    const cleanPan = entry.cardNumber?.replace(/\D/g, '') ?? '';
    const last4 = cleanPan ? cardLast4(cleanPan) : null;
    const brand = cleanPan ? detectCardBrand(cleanPan) : null;
    const exp =
      entry.cardExpMonth && entry.cardExpYear
        ? `${entry.cardExpMonth.padStart(2, '0')}/${entry.cardExpYear.slice(-2)}`
        : null;
    const contactSummary =
      entry.kind === 'contact'
        ? [entry.fullName, entry.email, entry.city].filter(Boolean).join(' · ') || null
        : null;
    return this.store.upsertVaultHandle({
      id: entry.id,
      handle: entry.handle,
      label: entry.label,
      kind: entry.kind,
      domainScope: entry.domainScope,
      usernameHint: entry.username ? entry.username : null,
      allowedAgentIds: entry.allowedAgentIds,
      hasPassword: Boolean(entry.password),
      hasTotp: Boolean(entry.totpSecret),
      hasSecretValue: Boolean(entry.secretValue),
      cardBrand: brand,
      cardLast4: last4,
      cardExp: exp,
      contactSummary,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    });
  }

  private syncRedactor(): void {
    const plainSecrets: string[] = [];
    const totpSeeds: string[] = [];
    for (const entry of this.entries.values()) {
      if (entry.password) plainSecrets.push(entry.password);
      if (entry.secretValue) plainSecrets.push(entry.secretValue);
      if (entry.cardNumber) {
        plainSecrets.push(entry.cardNumber);
        const stripped = entry.cardNumber.replace(/\D/g, '');
        if (stripped.length >= 8) plainSecrets.push(stripped);
      }
      if (entry.cardCvv && entry.cardCvv.length >= 3) {
        plainSecrets.push(entry.cardCvv);
      }
      if (entry.totpSecret) {
        plainSecrets.push(entry.totpSecret);
        totpSeeds.push(entry.totpSecret);
      }
    }
    this.redactor.updateSecrets(plainSecrets, totpSeeds);
  }

  listHandles(): VaultHandleRecord[] {
    return this.store.listVaultHandles();
  }

  listHandlesForAgent(agentId: string): VaultHandleRecord[] {
    return this.store.listVaultHandles().filter((h) => h.allowedAgentIds.includes(agentId));
  }

  createEntry(input: CreateVaultEntryInput): VaultHandleRecord {
    const handle = input.handle.toLowerCase();
    if (this.entries.has(handle)) {
      const err = new Error(`Vault handle already exists: ${handle}`) as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }
    const now = new Date().toISOString();
    const entry: VaultEntryPayload = {
      id: `vlt-${crypto.randomUUID().slice(0, 12)}`,
      handle,
      label: input.label,
      kind: input.kind,
      domainScope: input.domainScope ? normalizeHost(input.domainScope) : null,
      username: input.username?.trim() || undefined,
      password: input.password || undefined,
      totpSecret: input.totpSecret?.trim() || undefined,
      secretValue: input.secretValue || undefined,
      cardholderName: input.cardholderName?.trim() || undefined,
      cardNumber: input.cardNumber?.replace(/\s+/g, '') || undefined,
      cardExpMonth: input.cardExpMonth?.trim() || undefined,
      cardExpYear: input.cardExpYear?.trim() || undefined,
      cardCvv: input.cardCvv?.trim() || undefined,
      billingZip: input.billingZip?.trim() || undefined,
      fullName: input.fullName?.trim() || undefined,
      email: input.email?.trim() || undefined,
      phone: input.phone?.trim() || undefined,
      addressLine1: input.addressLine1?.trim() || undefined,
      addressLine2: input.addressLine2?.trim() || undefined,
      city: input.city?.trim() || undefined,
      state: input.state?.trim() || undefined,
      postalCode: input.postalCode?.trim() || undefined,
      country: input.country?.trim() || undefined,
      allowedAgentIds: Array.from(new Set(input.allowedAgentIds)),
      createdAt: now,
      updatedAt: now,
    };
    this.entries.set(handle, entry);
    this.saveToDisk();
    this.syncRedactor();
    return this.syncHandleRow(entry);
  }

  updateEntry(handle: string, patch: UpdateVaultEntryInput): VaultHandleRecord | null {
    const key = handle.toLowerCase();
    const existing = this.entries.get(key);
    if (!existing) return null;
    const updated: VaultEntryPayload = {
      ...existing,
      label: patch.label ?? existing.label,
      kind: patch.kind ?? existing.kind,
      domainScope:
        patch.domainScope !== undefined ? (patch.domainScope ? normalizeHost(patch.domainScope) : null) : existing.domainScope,
      username: patch.username !== undefined ? patch.username.trim() || undefined : existing.username,
      password: patch.password !== undefined ? patch.password || undefined : existing.password,
      totpSecret: patch.totpSecret !== undefined ? patch.totpSecret.trim() || undefined : existing.totpSecret,
      secretValue: patch.secretValue !== undefined ? patch.secretValue || undefined : existing.secretValue,
      cardholderName: patch.cardholderName !== undefined ? patch.cardholderName.trim() || undefined : existing.cardholderName,
      cardNumber: patch.cardNumber !== undefined ? patch.cardNumber.replace(/\s+/g, '') || undefined : existing.cardNumber,
      cardExpMonth: patch.cardExpMonth !== undefined ? patch.cardExpMonth.trim() || undefined : existing.cardExpMonth,
      cardExpYear: patch.cardExpYear !== undefined ? patch.cardExpYear.trim() || undefined : existing.cardExpYear,
      cardCvv: patch.cardCvv !== undefined ? patch.cardCvv.trim() || undefined : existing.cardCvv,
      billingZip: patch.billingZip !== undefined ? patch.billingZip.trim() || undefined : existing.billingZip,
      fullName: patch.fullName !== undefined ? patch.fullName.trim() || undefined : existing.fullName,
      email: patch.email !== undefined ? patch.email.trim() || undefined : existing.email,
      phone: patch.phone !== undefined ? patch.phone.trim() || undefined : existing.phone,
      addressLine1: patch.addressLine1 !== undefined ? patch.addressLine1.trim() || undefined : existing.addressLine1,
      addressLine2: patch.addressLine2 !== undefined ? patch.addressLine2.trim() || undefined : existing.addressLine2,
      city: patch.city !== undefined ? patch.city.trim() || undefined : existing.city,
      state: patch.state !== undefined ? patch.state.trim() || undefined : existing.state,
      postalCode: patch.postalCode !== undefined ? patch.postalCode.trim() || undefined : existing.postalCode,
      country: patch.country !== undefined ? patch.country.trim() || undefined : existing.country,
      allowedAgentIds: patch.allowedAgentIds !== undefined ? Array.from(new Set(patch.allowedAgentIds)) : existing.allowedAgentIds,
      updatedAt: new Date().toISOString(),
    };
    this.entries.set(key, updated);
    this.saveToDisk();
    this.syncRedactor();
    return this.syncHandleRow(updated);
  }

  deleteEntry(handle: string): boolean {
    const key = handle.toLowerCase();
    const existed = this.entries.delete(key);
    if (existed) {
      this.saveToDisk();
      this.syncRedactor();
    }
    this.store.deleteVaultHandle(key);
    return existed;
  }

  /**
   * Resolves plaintext credentials strictly inside runtime tool/browser executors.
   * Enforces explicit per-agent allowlist AND domain-scope matching before returning secrets.
   */
  resolveForRuntime(handle: string, agentId: string, targetHostname?: string): ResolvedVaultCredentials {
    const key = handle.replace(/^vault:\/\//i, '').toLowerCase();
    const entry = this.entries.get(key);
    if (!entry) {
      throw new Error(`Vault handle not found: vault://${key}`);
    }
    if (!entry.allowedAgentIds.includes(agentId)) {
      throw new Error(`VAULT DENIED: Agent "${agentId}" is not authorized to use vault://${key}`);
    }
    if (entry.domainScope && targetHostname) {
      if (!domainMatchesScope(targetHostname, entry.domainScope)) {
        throw new Error(
          `VAULT DOMAIN MISMATCH: vault://${key} is scoped to "${entry.domainScope}" but target host is "${targetHostname}"`,
        );
      }
    }
    return {
      handle: entry.handle,
      kind: entry.kind,
      username: entry.username,
      password: entry.password,
      totpCode: entry.totpSecret ? generateTotp(entry.totpSecret) : undefined,
      secretValue: entry.secretValue,
      cardholderName: entry.cardholderName,
      cardNumber: entry.cardNumber,
      cardExpMonth: entry.cardExpMonth,
      cardExpYear: entry.cardExpYear,
      cardCvv: entry.cardCvv,
      billingZip: entry.billingZip,
      fullName: entry.fullName,
      email: entry.email,
      phone: entry.phone,
      addressLine1: entry.addressLine1,
      addressLine2: entry.addressLine2,
      city: entry.city,
      state: entry.state,
      postalCode: entry.postalCode,
      country: entry.country,
    };
  }

  /**
   * Returns safe, non-secret metadata for Payment Approval Card previews.
   * NEVER includes plaintext PAN, CVV, password, API key, or TOTP seed.
   */
  getSafeMetadata(handle: string): {
    handle: string;
    label: string;
    kind: VaultKind;
    domainScope: string | null;
    cardBrand: string | null;
    cardLast4: string | null;
    cardExp: string | null;
    contactSummary: string | null;
  } | null {
    const key = handle.replace(/^vault:\/\//i, '').toLowerCase();
    const entry = this.entries.get(key);
    if (!entry) return null;
    const cleanPan = entry.cardNumber?.replace(/\D/g, '') ?? '';
    return {
      handle: entry.handle,
      label: entry.label,
      kind: entry.kind,
      domainScope: entry.domainScope,
      cardBrand: cleanPan ? detectCardBrand(cleanPan) : null,
      cardLast4: cleanPan ? cardLast4(cleanPan) : null,
      cardExp:
        entry.cardExpMonth && entry.cardExpYear
          ? `${entry.cardExpMonth.padStart(2, '0')}/${entry.cardExpYear.slice(-2)}`
          : null,
      contactSummary:
        entry.kind === 'contact'
          ? [entry.fullName, entry.email, entry.city].filter(Boolean).join(' · ') || null
          : null,
    };
  }

  /**
   * Stores an internal provider API key in the encrypted Vault with empty allowedAgentIds
   * so agent tools and LLM context can never inspect or reveal it.
   */
  upsertProviderApiKey(
    handle: string,
    label: string,
    domainScope: string | null,
    apiKey: string,
  ): VaultHandleRecord {
    const key = handle.toLowerCase();
    if (this.entries.has(key)) {
      return this.updateEntry(key, {
        label,
        kind: 'api_key',
        domainScope,
        secretValue: apiKey,
        allowedAgentIds: [],
      })!;
    }
    return this.createEntry({
      handle: key,
      label,
      kind: 'api_key',
      domainScope,
      secretValue: apiKey,
      allowedAgentIds: [],
    });
  }

  resolveInternalSecret(handle: string): string | null {
    const key = handle.replace(/^vault:\/\//i, '').toLowerCase();
    if (!key) return null;
    return this.entries.get(key)?.secretValue ?? null;
  }

  hasEntry(handle: string): boolean {
    const key = handle.replace(/^vault:\/\//i, '').toLowerCase();
    return Boolean(key && this.entries.has(key));
  }

  dispose(): void {
    this.masterKey.fill(0);
    this.entries.clear();
    this.redactor.clear();
  }
}
