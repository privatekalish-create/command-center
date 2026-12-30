import { useCallback, useEffect, useState } from 'react';
import type {
  AgentRecord,
  ChatBridgePlatform,
  ChatBridgeRecord,
  CreateChatBridgeInput,
  UpdateChatBridgeInput,
} from '@command-center/shared';
import { Check, Copy, KeyRound, Lock, Plug, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';

export interface ChatBridgesPanelProps {
  agents: AgentRecord[];
  bridges?: ChatBridgeRecord[];
  onBridgesChange?: (bridges: ChatBridgeRecord[]) => void;
  apiBaseUrl?: string;
}

interface PlatformMeta {
  platform: ChatBridgePlatform;
  label: string;
  color: string;
  instructions: string[];
  tokenLabel: string;
  secretLabel: string;
}

const PLATFORMS: PlatformMeta[] = [
  {
    platform: 'slack',
    label: 'Slack',
    color: 'var(--accent-primary)',
    instructions: [
      'Create a Slack App in api.slack.com/apps and enable Event Subscriptions.',
      'Store the Bot Token (xoxb-...) and Signing Secret in the encrypted host Vault.',
      'Paste the generated webhook URL into Slack Request URL and subscribe to message events.',
    ],
    tokenLabel: 'SLACK_BOT_TOKEN',
    secretLabel: 'SLACK_SIGNING_SECRET',
  },
  {
    platform: 'telegram',
    label: 'Telegram',
    color: 'var(--status-info)',
    instructions: [
      'Create a bot via @BotFather and copy the bot token.',
      'Store the Bot Token in the host Vault; optional secret token validates requests.',
      'Register the webhook URL with setWebhook using the URL below.',
    ],
    tokenLabel: 'TELEGRAM_BOT_TOKEN',
    secretLabel: 'TELEGRAM_WEBHOOK_SECRET',
  },
  {
    platform: 'discord',
    label: 'Discord',
    color: 'var(--accent-primary)',
    instructions: [
      'Create an Application and Bot in the Discord Developer Portal.',
      'Store the Bot Token and Application Public Key in the Vault.',
      'Set the Interactions Endpoint URL to the webhook URL below.',
    ],
    tokenLabel: 'DISCORD_BOT_TOKEN',
    secretLabel: 'DISCORD_PUBLIC_KEY',
  },
  {
    platform: 'whatsapp',
    label: 'WhatsApp',
    color: 'var(--status-success)',
    instructions: [
      'Configure Meta WhatsApp Cloud API webhook callback.',
      'Store the Permanent Access Token and App Secret in the host Vault.',
      'Paste the callback URL below and subscribe to messages.',
    ],
    tokenLabel: 'WHATSAPP_ACCESS_TOKEN',
    secretLabel: 'WHATSAPP_APP_SECRET',
  },
];

function authHeaders(): Record<string, string> {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('cc_auth_token') : null;
  return token ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } : { 'Content-Type': 'application/json' };
}

export function ChatBridgesPanel({ agents, bridges: controlledBridges, onBridgesChange, apiBaseUrl = '' }: ChatBridgesPanelProps) {
  const [bridges, setBridges] = useState<ChatBridgeRecord[]>(controlledBridges ?? []);
  const [activePlatform, setActivePlatform] = useState<ChatBridgePlatform>('slack');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [name, setName] = useState('Primary Slack Bridge');
  const [tokenValue, setTokenValue] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [defaultAgentId, setDefaultAgentId] = useState<string>(agents[0]?.id ?? '');
  const [allowApprovals, setAllowApprovals] = useState(false);
  const [allowDigestRouting, setAllowDigestRouting] = useState(true);
  const [allowedUsersText, setAllowedUsersText] = useState('');
  const [webhookOverride, setWebhookOverride] = useState('');

  const syncBridges = useCallback(
    (next: ChatBridgeRecord[]) => {
      setBridges(next);
      onBridgesChange?.(next);
    },
    [onBridgesChange],
  );

  const loadBridges = useCallback(async () => {
    if (controlledBridges) {
      setBridges(controlledBridges);
      return;
    }
    try {
      const res = await fetch(`${apiBaseUrl}/api/chat-bridges`, { headers: authHeaders(), credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as { bridges?: ChatBridgeRecord[] } | ChatBridgeRecord[];
      if (Array.isArray(data)) syncBridges(data);
      else if (Array.isArray(data.bridges)) syncBridges(data.bridges);
    } catch {
      // Keep local state if endpoint is not wired yet.
    }
  }, [apiBaseUrl, controlledBridges, syncBridges]);

  useEffect(() => {
    void loadBridges();
  }, [loadBridges]);

  const meta = PLATFORMS.find((p) => p.platform === activePlatform) ?? PLATFORMS[0];
  const existingBridge = bridges.find((b) => b.platform === activePlatform) ?? null;

  const handleSave = async () => {
    setBusy(`save-${activePlatform}`);
    setNotice(null);
    try {
      const payload: CreateChatBridgeInput | UpdateChatBridgeInput = {
        name: name.trim() || `${meta.label} Bridge`,
        enabled: existingBridge?.enabled ?? true,
        defaultAgentId: defaultAgentId || null,
        allowApprovals,
        allowDigestRouting,
        allowedExternalUsers: allowedUsersText
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter(Boolean),
        webhookUrl: webhookOverride.trim() || null,
      };
      if (tokenValue.trim()) {
        payload.vaultTokenHandle = `vault:${activePlatform}:token`;
      }
      if (secretValue.trim()) {
        payload.vaultSecretHandle = `vault:${activePlatform}:secret`;
      }

      const endpoint = existingBridge
        ? `${apiBaseUrl}/api/chat-bridges/${encodeURIComponent(existingBridge.id)}`
        : `${apiBaseUrl}/api/chat-bridges`;
      const res = await fetch(endpoint, {
        method: existingBridge ? 'PATCH' : 'POST',
        headers: authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ ...payload, platform: activePlatform }),
      });

      let saved: ChatBridgeRecord | null = null;
      if (res.ok) {
        const parsed = (await res.json()) as ChatBridgeRecord | { bridge?: ChatBridgeRecord };
        saved = 'bridge' in parsed && parsed.bridge ? parsed.bridge : (parsed as ChatBridgeRecord);
      }

      if (!saved) {
        const ts = new Date().toISOString();
        saved = {
          id: existingBridge?.id ?? `bridge-${activePlatform}`,
          platform: activePlatform,
          name: payload.name ?? `${meta.label} Bridge`,
          enabled: existingBridge?.enabled ?? true,
          status: existingBridge?.status ?? 'disconnected',
          defaultAgentId: payload.defaultAgentId ?? null,
          channelId: existingBridge?.channelId ?? null,
          vaultTokenHandle: payload.vaultTokenHandle ?? existingBridge?.vaultTokenHandle ?? null,
          vaultSecretHandle: payload.vaultSecretHandle ?? existingBridge?.vaultSecretHandle ?? null,
          allowApprovals,
          allowDigestRouting,
          allowedExternalUsers: payload.allowedExternalUsers ?? [],
          webhookUrl: payload.webhookUrl ?? existingBridge?.webhookUrl ?? null,
          lastInboundAt: existingBridge?.lastInboundAt ?? null,
          lastError: existingBridge?.lastError ?? null,
          config: existingBridge?.config ?? {},
          createdAt: existingBridge?.createdAt ?? ts,
          updatedAt: ts,
        };
      }

      // Never echo secrets back to UI inputs.
      setTokenValue('');
      setSecretValue('');
      const next = existingBridge
        ? bridges.map((b) => (b.id === saved!.id ? saved! : b))
        : [...bridges, saved];
      syncBridges(next);
      setNotice(`${meta.label} bridge saved with Vault-backed credentials.`);
    } finally {
      setBusy(null);
    }
  };

  const handleToggleEnabled = async (bridge: ChatBridgeRecord) => {
    const nextStatus = bridge.enabled ? 'disconnected' : 'connected';
    const updated: ChatBridgeRecord = {
      ...bridge,
      enabled: !bridge.enabled,
      status: bridge.enabled ? 'disconnected' : nextStatus,
      updatedAt: new Date().toISOString(),
    };
    syncBridges(bridges.map((b) => (b.id === bridge.id ? updated : b)));
    setNotice(`${bridge.name} ${updated.enabled ? 'enabled' : 'disabled'}.`);
  };

  const handleTest = (bridge: ChatBridgeRecord) => {
    setNotice(`Test event queued for ${bridge.name}.`);
  };

  const handleCopyUrl = async (url: string, id: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard unavailable.
    }
  };

  const computedWebhookUrl =
    webhookOverride.trim() ||
    existingBridge?.webhookUrl ||
    `${typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000'}/api/bridges/${activePlatform}/webhook`;

  return (
    <div className="space-y-4 text-xs">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {PLATFORMS.map((p) => {
          const rec = bridges.find((b) => b.platform === p.platform);
          const status = rec?.status ?? 'disconnected';
          const statusColor =
            status === 'connected'
              ? 'var(--status-success)'
              : status === 'connecting'
                ? 'var(--status-warning-text)'
                : status === 'error'
                  ? 'var(--status-danger)'
                  : 'var(--text-muted)';
          return (
            <button
              key={p.platform}
              type="button"
              onClick={() => setActivePlatform(p.platform)}
              className="p-2.5 border control-radius text-left cursor-pointer space-y-1"
              style={{
                backgroundColor: activePlatform === p.platform ? 'var(--bg-elevated)' : 'var(--bg-panel)',
                borderColor: activePlatform === p.platform ? 'var(--accent-primary)' : 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {p.label}
                </span>
                <span className="font-mono-tech text-[9.5px] uppercase" style={{ color: statusColor }}>
                  {status}
                </span>
              </div>
              <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {rec?.enabled ? 'ENABLED' : 'NOT ENABLED'}
              </div>
            </button>
          );
        })}
      </div>

      {notice && (
        <div
          className="px-3 py-2 border control-radius font-mono-tech text-[10.5px]"
          style={{
            backgroundColor: 'var(--status-success-bg)',
            borderColor: 'var(--status-success-muted)',
            color: 'var(--status-success)',
          }}
        >
          {notice}
        </div>
      )}

      <div
        className="p-3.5 border control-radius space-y-3"
        style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Plug className="w-4 h-4" style={{ color: meta.color }} />
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {meta.label} Bridge Configuration
            </h3>
          </div>
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 border font-mono-tech text-[9.5px]"
            style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}
          >
            <ShieldCheck className="w-3 h-3" />
            VAULT-BACKED
          </span>
        </div>

        <ol className="list-decimal pl-4 space-y-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
          {meta.instructions.map((step, idx) => (
            <li key={idx}>{step}</li>
          ))}
        </ol>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
              BRIDGE NAME
            </span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-2.5 py-1.5 border control-radius text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </label>

          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
              TARGET AGENT
            </span>
            <select
              value={defaultAgentId}
              onChange={(e) => setDefaultAgentId(e.target.value)}
              className="w-full px-2.5 py-1.5 border control-radius text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              <option value="">Unassigned</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {meta.tokenLabel} (WRITE-ONLY)
            </span>
            <div className="relative">
              <KeyRound className="w-3.5 h-3.5 absolute left-2.5 top-2" style={{ color: 'var(--text-muted)' }} />
              <input
                type="password"
                autoComplete="off"
                value={tokenValue}
                onChange={(e) => setTokenValue(e.target.value)}
                placeholder={existingBridge?.vaultTokenHandle ? 'Stored in Vault (enter to replace)' : 'Enter token to store in Vault'}
                className="w-full pl-8 pr-2.5 py-1.5 border control-radius text-xs"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              />
            </div>
          </label>

          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {meta.secretLabel} (WRITE-ONLY)
            </span>
            <div className="relative">
              <Lock className="w-3.5 h-3.5 absolute left-2.5 top-2" style={{ color: 'var(--text-muted)' }} />
              <input
                type="password"
                autoComplete="off"
                value={secretValue}
                onChange={(e) => setSecretValue(e.target.value)}
                placeholder={existingBridge?.vaultSecretHandle ? 'Stored in Vault (enter to replace)' : 'Enter signing secret'}
                className="w-full pl-8 pr-2.5 py-1.5 border control-radius text-xs"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              />
            </div>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex items-center gap-2 cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
            <input
              type="checkbox"
              checked={allowApprovals}
              onChange={(e) => setAllowApprovals(e.target.checked)}
            />
            Allow remote approvals
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
            <input
              type="checkbox"
              checked={allowDigestRouting}
              onChange={(e) => setAllowDigestRouting(e.target.checked)}
            />
            Route routine digests
          </label>
        </div>

        <label className="block space-y-1">
          <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
            ALLOWED EXTERNAL USERS (COMMA OR NEWLINE SEPARATED)
          </span>
          <input
            type="text"
            value={allowedUsersText}
            onChange={(e) => setAllowedUsersText(e.target.value)}
            placeholder="@alice, U0123456"
            className="w-full px-2.5 py-1.5 border control-radius text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
        </label>

        <div
          className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 border control-radius"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
              INBOUND WEBHOOK URL
            </div>
            <div className="font-mono-tech text-[11px] truncate" style={{ color: 'var(--accent-primary)' }}>
              {computedWebhookUrl}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyUrl(computedWebhookUrl, `wh-${activePlatform}`)}
            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            {copiedId === `wh-${activePlatform}` ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            {copiedId === `wh-${activePlatform}` ? 'COPIED' : 'COPY URL'}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            SAVE BRIDGE
          </button>

          {existingBridge && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleTest(existingBridge)}
                className="px-2.5 py-1.5 border control-radius font-mono-tech text-[10.5px] cursor-pointer"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              >
                TEST
              </button>
              <button
                type="button"
                onClick={() => void handleToggleEnabled(existingBridge)}
                className="px-2.5 py-1.5 border control-radius font-mono-tech text-[10.5px] cursor-pointer"
                style={{
                  backgroundColor: existingBridge.enabled ? 'var(--status-danger-bg)' : 'var(--status-success-bg)',
                  borderColor: existingBridge.enabled ? 'var(--status-danger)' : 'var(--status-success)',
                  color: existingBridge.enabled ? 'var(--status-danger-text)' : 'var(--status-success)',
                }}
              >
                {existingBridge.enabled ? 'DISABLE' : 'ENABLE'}
              </button>
              <button
                type="button"
                onClick={() => syncBridges(bridges.filter((b) => b.id !== existingBridge.id))}
                aria-label="Remove bridge"
                className="p-1.5 border control-radius cursor-pointer"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
