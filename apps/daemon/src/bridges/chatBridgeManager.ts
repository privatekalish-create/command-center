import crypto from 'node:crypto';
import type {
  ChatBridgePlatform,
  ChatBridgeRecord,
  CreateChatBridgeInput,
  UpdateChatBridgeInput,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { EventBus } from '../runtime/eventBus.js';
import type { VaultService } from '../vault/vaultService.js';

export interface InboundBridgeMessage {
  bridgeId: string;
  platform: ChatBridgePlatform;
  externalUserId: string;
  text: string;
  rawPayload?: Record<string, unknown>;
}

export interface ParsedBridgeCommand {
  action: 'approve' | 'deny' | 'message';
  approvalId?: string;
  reason?: string;
  text: string;
}

export class ChatBridgeManager {
  private readonly bridges = new Map<string, ChatBridgeRecord>();
  private readonly lastDigestAt = new Map<string, number>();

  constructor(
    private readonly store: CommandCenterStore,
    private readonly vault: VaultService,
    private readonly eventBus: EventBus,
  ) {}

  private vaultSecretHandle(bridgeId: string, field: 'token' | 'secret'): string {
    return `chatbridge:${bridgeId}:${field}`.toLowerCase();
  }

  private emitStatus(record: ChatBridgeRecord): void {
    try {
      this.eventBus.emitEvent({ type: 'bridge_status_updated', data: record });
    } catch {
      // ignore event bus errors during shutdown
    }
  }

  createBridge(input: CreateChatBridgeInput): ChatBridgeRecord {
    const id = `bridge-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const record: ChatBridgeRecord = {
      id,
      platform: input.platform,
      name: input.name,
      enabled: input.enabled ?? true,
      status: input.enabled === false ? 'disconnected' : 'connected',
      defaultAgentId: input.defaultAgentId ?? null,
      channelId: input.channelId ?? null,
      vaultTokenHandle: input.vaultTokenHandle ?? null,
      vaultSecretHandle: input.vaultSecretHandle ?? null,
      allowApprovals: input.allowApprovals ?? false,
      allowDigestRouting: input.allowDigestRouting ?? false,
      allowedExternalUsers: input.allowedExternalUsers ?? [],
      webhookUrl: input.webhookUrl ?? null,
      lastInboundAt: null,
      lastError: null,
      config: input.config ?? {},
      createdAt: now,
      updatedAt: now,
    };
    this.bridges.set(id, record);
    this.emitStatus(record);
    return record;
  }

  updateBridge(id: string, patch: UpdateChatBridgeInput): ChatBridgeRecord | null {
    const existing = this.bridges.get(id);
    if (!existing) return null;
    const updated: ChatBridgeRecord = {
      ...existing,
      name: patch.name ?? existing.name,
      enabled: patch.enabled ?? existing.enabled,
      status:
        patch.enabled === false
          ? 'disconnected'
          : patch.enabled === true && existing.status === 'disconnected'
            ? 'connected'
            : existing.status,
      defaultAgentId: patch.defaultAgentId !== undefined ? patch.defaultAgentId : existing.defaultAgentId,
      channelId: patch.channelId !== undefined ? patch.channelId : existing.channelId,
      vaultTokenHandle: patch.vaultTokenHandle !== undefined ? patch.vaultTokenHandle : existing.vaultTokenHandle,
      vaultSecretHandle: patch.vaultSecretHandle !== undefined ? patch.vaultSecretHandle : existing.vaultSecretHandle,
      allowApprovals: patch.allowApprovals ?? existing.allowApprovals,
      allowDigestRouting: patch.allowDigestRouting ?? existing.allowDigestRouting,
      allowedExternalUsers: patch.allowedExternalUsers ?? existing.allowedExternalUsers,
      webhookUrl: patch.webhookUrl !== undefined ? patch.webhookUrl : existing.webhookUrl,
      config: patch.config ?? existing.config,
      updatedAt: new Date().toISOString(),
    };
    this.bridges.set(id, updated);
    this.emitStatus(updated);
    return updated;
  }

  listBridges(): ChatBridgeRecord[] {
    return Array.from(this.bridges.values());
  }

  getBridge(id: string): ChatBridgeRecord | null {
    return this.bridges.get(id) ?? null;
  }

  deleteBridge(id: string): boolean {
    return this.bridges.delete(id);
  }

  private getBridgeSecret(record: ChatBridgeRecord, kind: 'token' | 'secret'): string | null {
    const handle =
      kind === 'token'
        ? record.vaultTokenHandle ?? this.vaultSecretHandle(record.id, 'token')
        : record.vaultSecretHandle ?? this.vaultSecretHandle(record.id, 'secret');
    return this.vault.resolveInternalSecret(handle);
  }

  private agentAllowsOutbound(agentId: string | null | undefined): boolean {
    if (!agentId) return true;
    const agent = this.store.getAgent(agentId);
    if (!agent) return true;
    return (agent as unknown as { privacyStrict?: boolean }).privacyStrict !== true;
  }

  verifySlackSignature(
    record: ChatBridgeRecord,
    timestamp: string,
    rawBody: string,
    signature: string,
  ): boolean {
    const secret = this.getBridgeSecret(record, 'secret');
    if (!secret || !timestamp || !signature) return false;
    const base = `v0:${timestamp}:${rawBody}`;
    const expected = `v0=${crypto.createHmac('sha256', secret).update(base).digest('hex')}`;
    const a = Buffer.from(expected, 'utf-8');
    const b = Buffer.from(signature, 'utf-8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  verifyBridgeRequest(
    record: ChatBridgeRecord,
    providedToken: string,
  ): boolean {
    const expected = this.getBridgeSecret(record, 'token');
    if (!expected || !providedToken) return false;
    const a = Buffer.from(expected, 'utf-8');
    const b = Buffer.from(providedToken, 'utf-8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  parseCommand(text: string): ParsedBridgeCommand {
    const trimmed = text.trim();
    if (!trimmed) return { action: 'message', text: '' };
    const body = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;
    let i = 0;
    while (i < body.length && body.charCodeAt(i) > 32) i += 1;
    const cmd = body.slice(0, i).toLowerCase();
    if (cmd !== 'approve' && cmd !== 'deny') {
      return { action: 'message', text: trimmed };
    }
    while (i < body.length && body.charCodeAt(i) <= 32) i += 1;
    const idStart = i;
    while (i < body.length && body.charCodeAt(i) > 32) i += 1;
    const rawId = body.slice(idStart, i);
    const approvalId = /^[a-zA-Z0-9_-]{1,120}$/.test(rawId) ? rawId : undefined;
    if (cmd === 'approve') {
      return approvalId
        ? { action: 'approve', approvalId, text: trimmed }
        : { action: 'message', text: trimmed };
    }
    while (i < body.length && body.charCodeAt(i) <= 32) i += 1;
    const reason = body.slice(i).trim() || undefined;
    return approvalId || reason
      ? { action: 'deny', approvalId, reason, text: trimmed }
      : { action: 'message', text: trimmed };
  }

  handleInboundMessage(message: InboundBridgeMessage): {
    accepted: boolean;
    command: ParsedBridgeCommand;
    initialTainted: true;
    agentId: string | null;
  } {
    const bridge = this.bridges.get(message.bridgeId);
    if (!bridge || !bridge.enabled) {
      return {
        accepted: false,
        command: { action: 'message', text: message.text },
        initialTainted: true,
        agentId: null,
      };
    }
    if (
      bridge.allowedExternalUsers.length > 0 &&
      !bridge.allowedExternalUsers.includes(message.externalUserId)
    ) {
      return {
        accepted: false,
        command: { action: 'message', text: message.text },
        initialTainted: true,
        agentId: null,
      };
    }
    bridge.lastInboundAt = new Date().toISOString();
    const command = this.parseCommand(message.text);
    return {
      accepted: true,
      command,
      initialTainted: true,
      agentId: bridge.defaultAgentId ?? null,
    };
  }

  async sendOutboundReply(bridgeId: string, text: string): Promise<{ sent: boolean; reason?: string }> {
    const bridge = this.bridges.get(bridgeId);
    if (!bridge || !bridge.enabled) {
      return { sent: false, reason: 'Bridge disabled or not found' };
    }
    if (!this.agentAllowsOutbound(bridge.defaultAgentId)) {
      return { sent: false, reason: 'Blocked: target agent Privacy Strict is enabled' };
    }
    const token = this.getBridgeSecret(bridge, 'token');
    if (!token) {
      return { sent: false, reason: 'Missing bridge token in Vault' };
    }
    // Outbound HTTP dispatch uses platform-allowlisted official HTTPS endpoints (no arbitrary URLs)
    const cfg = bridge.config ?? {};
    let targetUrl = '';
    let reqHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
    let reqBody: Record<string, unknown> = {};

    if (bridge.platform === 'slack') {
      targetUrl = 'https://slack.com/api/chat.postMessage';
      reqHeaders = { ...reqHeaders, Authorization: `Bearer ${token}` };
      reqBody = { channel: bridge.channelId ?? cfg.channelId ?? '', text };
    } else if (bridge.platform === 'telegram') {
      if (!/^[a-zA-Z0-9_:@-]{1,80}$/.test(token)) {
        return { sent: false, reason: 'Invalid Telegram bot token format' };
      }
      targetUrl = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
      reqBody = { chat_id: bridge.channelId ?? cfg.chatId ?? '', text };
    } else if (bridge.platform === 'discord') {
      const discordChannelId = String(bridge.channelId ?? cfg.channelId ?? '');
      if (!/^\d{10,25}$/.test(discordChannelId)) {
        return { sent: false, reason: 'Missing or invalid Discord channel ID in bridge config' };
      }
      targetUrl = `https://discord.com/api/v10/channels/${discordChannelId}/messages`;
      reqHeaders = { ...reqHeaders, Authorization: `Bot ${token}` };
      reqBody = { content: text };
    } else if (bridge.platform === 'whatsapp') {
      const phoneNumberId = String(bridge.channelId ?? cfg.phoneNumberId ?? '');
      if (!/^\d{6,25}$/.test(phoneNumberId)) {
        return { sent: false, reason: 'Missing or invalid WhatsApp phoneNumberId in bridge config' };
      }
      targetUrl = `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`;
      reqHeaders = { ...reqHeaders, Authorization: `Bearer ${token}` };
      reqBody = { messaging_product: 'whatsapp', text: { body: text } };
    } else {
      return { sent: false, reason: 'Unsupported bridge platform' };
    }

    try {
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: reqHeaders,
        body: JSON.stringify(reqBody),
      });
      return { sent: res.ok, reason: res.ok ? undefined : `HTTP ${res.status}` };
    } catch (err) {
      return { sent: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  notifyDigest(bridgeId: string, summary: string): { allowed: boolean; delivered: boolean } {
    const bridge = this.bridges.get(bridgeId);
    if (!bridge || !bridge.enabled || !bridge.allowDigestRouting) {
      return { allowed: false, delivered: false };
    }
    if (!this.agentAllowsOutbound(bridge.defaultAgentId)) {
      return { allowed: false, delivered: false };
    }
    this.lastDigestAt.set(bridgeId, Date.now());
    return { allowed: true, delivered: Boolean(summary.trim()) };
  }

  dispose(): void {
    for (const bridge of this.bridges.values()) {
      bridge.status = 'disconnected';
    }
    this.bridges.clear();
    this.lastDigestAt.clear();
  }
}
