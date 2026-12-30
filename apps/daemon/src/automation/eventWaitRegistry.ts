import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EventSubscriptionRecord } from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';

export interface EventWaitRegistryOptions {
  store: CommandCenterStore;
  onWake: (sub: EventSubscriptionRecord, payload: Record<string, unknown>) => void | Promise<void>;
}

export interface SubscribeEventInput {
  agentId: string;
  channelId?: string | null;
  jobId?: string | null;
  eventType: EventSubscriptionRecord['eventType'];
  matchKey: string;
  resumePrompt: string;
  expiresAt?: string | null;
}

interface InternalSubscriptionEntry {
  record: EventSubscriptionRecord;
  watcher?: fs.FSWatcher;
}

function isWithinDir(baseReal: string, target: string): boolean {
  const rel = path.relative(baseReal, target);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  return true;
}

export class EventWaitRegistry {
  private readonly store: CommandCenterStore;
  private readonly onWake: EventWaitRegistryOptions['onWake'];
  private readonly entries = new Map<string, InternalSubscriptionEntry>();
  private readonly sweepTimer: NodeJS.Timeout;

  constructor(options: EventWaitRegistryOptions) {
    this.store = options.store;
    this.onWake = options.onWake;
    this.sweepTimer = setInterval(() => {
      this.sweepExpired();
    }, 30_000);
    this.sweepTimer.unref?.();
  }

  subscribe(input: SubscribeEventInput): EventSubscriptionRecord {
    const now = new Date().toISOString();
    const record: EventSubscriptionRecord = {
      id: `evsub-${crypto.randomUUID().slice(0, 12)}`,
      agentId: input.agentId,
      channelId: input.channelId ?? null,
      jobId: input.jobId ?? null,
      eventType: input.eventType,
      matchKey: input.matchKey,
      resumePrompt: input.resumePrompt,
      status: 'waiting',
      expiresAt: input.expiresAt ?? null,
      triggeredAt: null,
      createdAt: now,
    };

    const entry: InternalSubscriptionEntry = { record };
    if (record.eventType === 'file_change' && record.matchKey) {
      entry.watcher = this.attachFileWatcher(record);
    }
    this.entries.set(record.id, entry);
    return record;
  }

  private attachFileWatcher(record: EventSubscriptionRecord): fs.FSWatcher | undefined {
    const targetPath = record.matchKey;
    if (!targetPath || targetPath.includes('\0')) return undefined;
    try {
      if (!fs.existsSync(targetPath)) return undefined;
      const realTarget = fs.realpathSync(targetPath);
      const stat = fs.statSync(realTarget);
      const baseDir = stat.isDirectory() ? realTarget : path.dirname(realTarget);
      const baseReal = fs.realpathSync(baseDir);
      if (!isWithinDir(baseReal, realTarget)) return undefined;

      const watcher = fs.watch(baseReal, { persistent: false }, (_eventType, filename) => {
        if (!filename) return;
        const changedPath = path.resolve(baseReal, filename.toString());
        if (!isWithinDir(baseReal, changedPath)) return;
        if (changedPath !== realTarget && baseReal !== realTarget) return;
        this.triggerSubscription(record.id, { path: changedPath, event: 'file_change' });
      });
      watcher.on('error', () => {
        try {
          watcher.close();
        } catch {
          // ignore
        }
      });
      return watcher;
    } catch {
      return undefined;
    }
  }

  list(agentId?: string): EventSubscriptionRecord[] {
    const now = Date.now();
    const results: EventSubscriptionRecord[] = [];
    for (const entry of this.entries.values()) {
      const r = entry.record;
      if (agentId && r.agentId !== agentId) continue;
      if (r.status === 'waiting' && r.expiresAt && Date.parse(r.expiresAt) <= now) {
        r.status = 'expired';
        try {
          entry.watcher?.close();
        } catch {
          // ignore
        }
      }
      results.push({ ...r });
    }
    return results;
  }

  cancel(subscriptionId: string): boolean {
    const entry = this.entries.get(subscriptionId);
    if (!entry) return false;
    if (entry.record.status === 'waiting') {
      entry.record.status = 'cancelled';
    }
    try {
      entry.watcher?.close();
    } catch {
      // ignore
    }
    return true;
  }

  async dispatchWebhook(slug: string, payload: Record<string, unknown>): Promise<EventSubscriptionRecord[]> {
    return this.dispatchMatching('webhook', slug, payload);
  }

  async dispatchCustom(matchKey: string, payload: Record<string, unknown>): Promise<EventSubscriptionRecord[]> {
    return this.dispatchMatching('custom', matchKey, payload);
  }

  private async dispatchMatching(
    eventType: EventSubscriptionRecord['eventType'],
    matchKey: string,
    payload: Record<string, unknown>,
  ): Promise<EventSubscriptionRecord[]> {
    const triggered: EventSubscriptionRecord[] = [];
    const now = Date.now();
    for (const entry of this.entries.values()) {
      const r = entry.record;
      if (r.status !== 'waiting') continue;
      if (r.eventType !== eventType && r.eventType !== 'custom') continue;
      if (r.matchKey !== matchKey) continue;
      if (r.expiresAt && Date.parse(r.expiresAt) <= now) {
        r.status = 'expired';
        continue;
      }
      const res = await this.triggerSubscription(r.id, payload);
      if (res) triggered.push(res);
    }
    return triggered;
  }

  private async triggerSubscription(
    subscriptionId: string,
    payload: Record<string, unknown>,
  ): Promise<EventSubscriptionRecord | null> {
    const entry = this.entries.get(subscriptionId);
    if (!entry) return null;
    if (entry.record.status !== 'waiting') return null;
    entry.record.status = 'triggered';
    entry.record.triggeredAt = new Date().toISOString();
    try {
      entry.watcher?.close();
    } catch {
      // ignore
    }
    await Promise.resolve(this.onWake({ ...entry.record }, payload));
    return { ...entry.record };
  }

  sweepExpired(): number {
    const now = Date.now();
    let count = 0;
    for (const entry of this.entries.values()) {
      const r = entry.record;
      if (r.status === 'waiting' && r.expiresAt && Date.parse(r.expiresAt) <= now) {
        r.status = 'expired';
        try {
          entry.watcher?.close();
        } catch {
          // ignore
        }
        count += 1;
      }
    }
    return count;
  }

  dispose(): void {
    clearInterval(this.sweepTimer);
    for (const entry of this.entries.values()) {
      try {
        entry.watcher?.close();
      } catch {
        // ignore
      }
    }
    this.entries.clear();
  }
}
