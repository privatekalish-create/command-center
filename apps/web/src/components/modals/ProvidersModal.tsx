import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CustomModelEntry,
  ModelCatalogEntry,
  ProviderAuthSession,
  ProviderCliInstallSession,
  ProviderCliUpdateStatus,
  ProviderFamily,
  ProviderFamilyCatalogItem,
  ProviderKind,
  ProviderRecord,
  SubscriptionUsageSummary,
} from '@command-center/shared';
import {
  Activity,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../lib/api.js';

interface ProvidersModalProps {
  open: boolean;
  providers: ProviderRecord[];
  focusProviderId?: string | null;
  focusFamily?: ProviderFamily | null;
  onClose: () => void;
  onRefresh: () => Promise<void>;
}

const FAMILY_ORDER: ProviderFamily[] = ['google', 'claude', 'chatgpt', 'grok', 'fireworks', 'openrouter', 'local'];

function formatContextShort(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

function getProviderModelOptions(
  p: ProviderRecord | null | undefined,
  familyModels: ModelCatalogEntry[],
): ModelCatalogEntry[] {
  const out: ModelCatalogEntry[] = [];
  const seen = new Set<string>();
  const addEntry = (entry: ModelCatalogEntry) => {
    const key = entry.id.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(entry);
  };
  for (const m of p?.modelCatalog ?? []) addEntry(m);
  for (const m of familyModels) addEntry(m);
  for (const rawId of p?.availableModels ?? []) {
    const id = rawId.trim();
    if (!id || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    out.push({
      id,
      label: id.replace(/^accounts\/[^/]+\/models\//, ''),
      contextWindow: p?.maxContextTokens ?? 131_072,
      supportsVision: Boolean(p?.supportsVision),
      supportsTools: true,
      supportsReasoningEffort: Boolean(p?.supportsReasoningEffort),
    });
  }
  return out;
}

function formatModelOptionLabel(m: ModelCatalogEntry): string {
  const isAccountModel = !m.isCustom && /^accounts\/(?!fireworks\/)[^/]+\/models\//i.test(m.id);
  const isFree = m.isFree === true || m.pricingTier === 'free';
  const tags = [
    isFree ? 'FREE' : null,
    m.isCustom ? 'Custom' : isAccountModel ? 'Account' : null,
    m.contextWindow ? formatContextShort(m.contextWindow) : null,
    m.supportsVision ? 'Vision' : null,
    m.supportsReasoningEffort ? 'Reasoning' : null,
  ].filter(Boolean);
  return `${m.label || m.id}${tags.length > 0 ? ` (${tags.join(' · ')})` : ''}`;
}

function readProviderCustomModels(p: ProviderRecord): CustomModelEntry[] {
  const raw = p.config?.customModels;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (entry): entry is CustomModelEntry =>
      Boolean(entry) && typeof entry === 'object' && typeof (entry as CustomModelEntry).id === 'string' && Boolean((entry as CustomModelEntry).id.trim()),
  );
}

function statusBadgeMeta(status: string): { label: string; color: string; bg: string; border: string } {
  switch (status) {
    case 'healthy':
      return {
        label: 'Connected',
        color: 'var(--status-success)',
        bg: 'var(--status-success-bg)',
        border: 'var(--status-success-muted)',
      };
    case 'auth_expired':
      return {
        label: 'Auth Expired',
        color: 'var(--status-danger-text)',
        bg: 'var(--status-danger-bg)',
        border: 'var(--status-danger)',
      };
    case 'rate_limited':
      return {
        label: 'Rate Limited',
        color: 'var(--accent-primary)',
        bg: 'var(--accent-bg)',
        border: 'var(--accent-primary)',
      };
    case 'offline':
      return {
        label: 'Offline',
        color: 'var(--text-muted)',
        bg: 'var(--bg-input)',
        border: 'var(--border-subtle)',
      };
    default:
      return {
        label: 'Not Configured',
        color: 'var(--text-muted)',
        bg: 'var(--bg-input)',
        border: 'var(--border-subtle)',
      };
  }
}

export function ProvidersModal({
  open,
  providers,
  focusProviderId,
  focusFamily,
  onClose,
  onRefresh,
}: ProvidersModalProps) {
  const familyCardRefs = useRef<Partial<Record<ProviderFamily, HTMLDivElement | null>>>({});
  const scrolledFocusRef = useRef(false);
  const [families, setFamilies] = useState<ProviderFamilyCatalogItem[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [refreshingModelsId, setRefreshingModelsId] = useState<string | null>(null);
  const [savingModelId, setSavingModelId] = useState<string | null>(null);
  const [customModelsOpenById, setCustomModelsOpenById] = useState<Record<string, boolean>>({});
  const [customEditorProviderId, setCustomEditorProviderId] = useState<string | null>(null);
  const [customModelId, setCustomModelId] = useState('');
  const [customModelLabel, setCustomModelLabel] = useState('');
  const [customModelCtxPreset, setCustomModelCtxPreset] = useState('256000');
  const [customModelCtxCustom, setCustomModelCtxCustom] = useState('1000000');
  const [customModelVision, setCustomModelVision] = useState(true);
  const [customModelTools, setCustomModelTools] = useState(true);
  const [customModelReasoning, setCustomModelReasoning] = useState(true);
  const [savingCustomModel, setSavingCustomModel] = useState(false);
  const [authModeByFamily, setAuthModeByFamily] = useState<Record<string, 'oauth' | 'api_key'>>({});
  const [apiKeyDraftByFamily, setApiKeyDraftByFamily] = useState<Record<string, string>>({});
  const [activeAuthSession, setActiveAuthSession] = useState<ProviderAuthSession | null>(null);
  const [confirmInstallFamily, setConfirmInstallFamily] = useState<ProviderFamily | null>(null);
  const [installSessionsByFamily, setInstallSessionsByFamily] = useState<
    Record<string, ProviderCliInstallSession>
  >({});
  const [pendingSignInFamily, setPendingSignInFamily] = useState<ProviderFamily | null>(null);
  const [cliUpdatesByFamily, setCliUpdatesByFamily] = useState<
    Record<string, ProviderCliUpdateStatus>
  >({});
  const [updatesLastCheckedAt, setUpdatesLastCheckedAt] = useState<string | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [forceUpdateWarning, setForceUpdateWarning] = useState<{
    family: ProviderFamily;
    message: string;
  } | null>(null);
  const [subUsageByFamily, setSubUsageByFamily] = useState<
    Record<string, SubscriptionUsageSummary[]>
  >({});
  const [busyFamily, setBusyFamily] = useState<string | null>(null);
  const [opencodeBusy, setOpencodeBusy] = useState(false);
  const [opencodeApiKeyDraft, setOpencodeApiKeyDraft] = useState('');
  const [opencodeCliBusy, setOpencodeCliBusy] = useState(false);
  const [opencodeCliCommandDraft, setOpencodeCliCommandDraft] = useState('opencode');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Custom / edit local or advanced provider form
  const [editingId, setEditingId] = useState<string | null>(null);
  const [addingCustom, setAddingCustom] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ProviderKind>('openai_compat');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [model, setModel] = useState('local-model');
  const [useCustomEditModel, setUseCustomEditModel] = useState(false);
  const [contextWindow, setContextWindow] = useState(32768);
  const [supportsVision, setSupportsVision] = useState(false);
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [persistentSessions, setPersistentSessions] = useState(true);
  const [sessionIdleMinutes, setSessionIdleMinutes] = useState(15);
  const [bridgeTools, setBridgeTools] = useState(true);
  const [maxSlots, setMaxSlots] = useState(2);
  const [enabled, setEnabled] = useState(true);

  const loadCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    try {
      const res = await api.getProviderCatalog();
      setFamilies(
        [...res.families].sort(
          (a, b) => FAMILY_ORDER.indexOf(a.family) - FAMILY_ORDER.indexOf(b.family),
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  const loadUpdatesAndUsage = useCallback(async () => {
    try {
      const [upd, usage] = await Promise.all([
        api.getProviderCliUpdates(),
        api.getSubscriptionUsage(),
      ]);
      const uMap: Record<string, ProviderCliUpdateStatus> = {};
      for (const u of upd.updates) uMap[u.family] = u;
      setCliUpdatesByFamily(uMap);
      setUpdatesLastCheckedAt(upd.lastCheckedAt);

      const sMap: Record<string, SubscriptionUsageSummary[]> = {};
      for (const s of usage.subscriptions) {
        sMap[s.family] = [...(sMap[s.family] ?? []), s];
      }
      setSubUsageByFamily(sMap);
    } catch {
      // non-fatal
    }
  }, []);

  const handleCheckCliUpdates = async () => {
    setCheckingUpdates(true);
    setError(null);
    try {
      const res = await api.checkProviderCliUpdates();
      const uMap: Record<string, ProviderCliUpdateStatus> = {};
      for (const u of res.updates) uMap[u.family] = u;
      setCliUpdatesByFamily(uMap);
      setUpdatesLastCheckedAt(res.lastCheckedAt);
      setNotice(
        res.outdatedCount > 0
          ? `${res.outdatedCount} provider CLI update(s) available.`
          : 'All npm-managed provider CLIs are up to date.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleApplyCliUpdate = async (family: ProviderFamily, force = false) => {
    setError(null);
    setForceUpdateWarning(null);
    try {
      const session = await api.applyProviderCliUpdate(family, force);
      setInstallSessionsByFamily((prev) => ({ ...prev, [family]: session }));
      if (session.status === 'completed') {
        setNotice(`Updated ${session.displayName} CLI${session.cliVersion ? ` (${session.cliVersion})` : ''}.`);
        await loadCatalog();
        await loadUpdatesAndUsage();
        await onRefresh();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/active job/i.test(msg)) {
        setForceUpdateWarning({ family, message: msg });
      } else {
        setError(msg);
      }
    }
  };

  useEffect(() => {
    if (!open) {
      scrolledFocusRef.current = false;
      return;
    }
    setError(null);
    setNotice(null);
    setAddingCustom(false);
    setEditingId(null);
    setConfirmInstallFamily(null);
    setForceUpdateWarning(null);
    void loadCatalog();
    void loadUpdatesAndUsage();
    void api
      .listProviderCliInstalls()
      .then((sessions) => {
        if (sessions.length === 0) return;
        setInstallSessionsByFamily((prev) => {
          const next = { ...prev };
          for (const s of sessions) next[s.family] = s;
          return next;
        });
      })
      .catch(() => {});
  }, [open, loadCatalog, loadUpdatesAndUsage]);

  // Poll active one-click CLI installs until they complete, fail, or are cancelled
  const runningInstallFamilies = Object.values(installSessionsByFamily)
    .filter((s) => s.status === 'running')
    .map((s) => s.family);
  const runningInstallKey = runningInstallFamilies.sort().join(',');

  useEffect(() => {
    if (!open || !runningInstallKey) return;
    const familiesToPoll = runningInstallKey.split(',') as ProviderFamily[];
    const timer = setInterval(() => {
      for (const fam of familiesToPoll) {
        void api
          .getProviderCliInstallStatus(fam)
          .then((sess) => {
            if (!sess) return;
            setInstallSessionsByFamily((prev) => {
              if (
                prev[fam]?.status === sess.status &&
                prev[fam]?.outputLog === sess.outputLog &&
                prev[fam]?.error === sess.error
              ) {
                return prev;
              }
              return { ...prev, [fam]: sess };
            });
            if (sess.status === 'completed') {
              setNotice(
                `Installed ${sess.displayName} CLI${sess.cliVersion ? ` (${sess.cliVersion})` : ''}. Ready to sign in.`,
              );
              void loadCatalog();
              void loadUpdatesAndUsage();
              void onRefresh();
              if (pendingSignInFamily === fam) {
                setPendingSignInFamily(null);
                const matchedFam = families.find((f) => f.family === fam);
                if (matchedFam) {
                  void handleStartSignIn(matchedFam);
                }
              }
            } else if (sess.status === 'failed' || sess.status === 'cancelled') {
              if (pendingSignInFamily === fam) {
                setPendingSignInFamily(null);
              }
            }
          })
          .catch(() => {});
      }
    }, 750);
    return () => clearInterval(timer);
  }, [open, runningInstallKey, loadCatalog, loadUpdatesAndUsage, onRefresh, pendingSignInFamily, families]);

  // Poll live device-code / OAuth auth flow
  useEffect(() => {
    if (!activeAuthSession) return;
    if (activeAuthSession.status !== 'starting' && activeAuthSession.status !== 'awaiting_user') return;
    const timer = setInterval(() => {
      void api.getProviderAuthStatus(activeAuthSession.providerId).then((sess) => {
        if (!sess) return;
        setActiveAuthSession(sess);
        if (sess.status === 'completed') {
          setNotice('Sign-in verified and connected.');
          void onRefresh();
          void loadCatalog();
        }
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [activeAuthSession, onRefresh, loadCatalog]);

  useEffect(() => {
    if (!open || families.length === 0 || scrolledFocusRef.current) return;
    const targetFam =
      focusFamily ??
      (focusProviderId
        ? families.find((f) => f.providers.some((p) => p.id === focusProviderId))?.family
        : null);
    if (!targetFam) return;
    const el = familyCardRefs.current[targetFam];
    if (el) {
      scrolledFocusRef.current = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [open, families, focusFamily, focusProviderId]);

  if (!open) return null;

  const ensureProviderRecord = async (
    family: ProviderFamilyCatalogItem,
    mode: 'oauth' | 'api_key',
  ): Promise<ProviderRecord> => {
    const targetKind = mode === 'oauth' ? family.cliKind : family.apiKind;
    if (!targetKind) throw new Error(`No ${mode} adapter available for ${family.displayName}`);
    const existing = family.providers.find((p) => p.kind === targetKind);
    if (existing) return existing;

    const defaultModel = family.defaultModels[0]?.id ?? '';
    const config: Record<string, unknown> =
      mode === 'oauth'
        ? {
            command: family.cliCommand ?? '',
            args: targetKind === 'google_acp' ? ['acp'] : [],
            model: defaultModel,
          }
        : {
            model: defaultModel || 'local-model',
            apiKeyEnv: family.apiKeyEnv ?? '',
            baseUrl: family.defaultApiBaseUrl ?? undefined,
          };

    const label =
      mode === 'oauth'
        ? `${family.displayName.split(' ')[0]} (Subscription CLI)`
        : `${family.displayName.split(' ')[0]} (Official API)`;

    const created = await api.createProvider({
      name: label,
      kind: targetKind,
      config,
      maxSlots: 4,
      enabled: true,
    });
    return created.provider;
  };

  const handleConfirmInstallCli = async (fam: ProviderFamilyCatalogItem) => {
    setConfirmInstallFamily(null);
    setError(null);
    setNotice(null);
    try {
      const session = await api.startProviderCliInstall(fam.family);
      setInstallSessionsByFamily((prev) => ({ ...prev, [fam.family]: session }));
      if (session.status === 'completed') {
        setNotice(
          `Installed ${session.displayName} CLI${session.cliVersion ? ` (${session.cliVersion})` : ''}. Ready to sign in.`,
        );
        await loadCatalog();
        await loadUpdatesAndUsage();
        await onRefresh();
        if (pendingSignInFamily === fam.family) {
          setPendingSignInFamily(null);
          await handleStartSignIn(fam);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartSignIn = async (family: ProviderFamilyCatalogItem) => {
    setBusyFamily(family.family);
    setError(null);
    setNotice(null);
    try {
      const prov = await ensureProviderRecord(family, 'oauth');
      const session = await api.startProviderAuth(prov.id);
      setActiveAuthSession(session);
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyFamily(null);
    }
  };

  const handleSaveApiKey = async (family: ProviderFamilyCatalogItem) => {
    const key = (apiKeyDraftByFamily[family.family] ?? '').trim();
    if (!key) {
      setError(`Enter an API key for ${family.displayName} first.`);
      return;
    }
    setBusyFamily(family.family);
    setError(null);
    setNotice(null);
    try {
      const prov = await ensureProviderRecord(family, 'api_key');
      await api.saveProviderApiKey(prov.id, key);
      setApiKeyDraftByFamily((prev) => ({ ...prev, [family.family]: '' }));
      setNotice(`${family.displayName} API key saved securely to encrypted Vault.`);
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyFamily(null);
    }
  };

  const handleEnableOpenCode = async () => {
    if (opencodeBusy) return;
    setOpencodeBusy(true);
    setError(null);
    setNotice(null);
    try {
      const existing = providers.find((p) => p.kind === 'opencode');
      if (!existing) {
        await api.createProvider({
          name: 'OpenCode Zen (API)',
          kind: 'opencode',
          config: {
            model: 'opencode/big-pickle',
            apiKeyEnv: 'OPENCODE_API_KEY',
            baseUrl: 'https://opencode.ai/zen/v1',
          },
          maxSlots: 4,
          enabled: true,
        });
      }
      setNotice('OpenCode Zen API enabled with zero-key default models.');
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpencodeBusy(false);
    }
  };

  const handleEnableOpenCodeCli = async () => {
    if (opencodeCliBusy) return;
    setOpencodeCliBusy(true);
    setError(null);
    setNotice(null);
    try {
      const existing = providers.find((p) => p.kind === 'opencode_cli');
      if (!existing) {
        await api.createProvider({
          name: 'OpenCode CLI',
          kind: 'opencode_cli',
          config: {
            command: opencodeCliCommandDraft.trim() || 'opencode',
            model: '',
            args: [],
          },
          maxSlots: 2,
          enabled: true,
        });
      }
      setNotice('OpenCode CLI provider enabled.');
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpencodeCliBusy(false);
    }
  };

  const handleSaveOpenCodeKey = async () => {
    const key = opencodeApiKeyDraft.trim();
    if (!key) {
      setError('Enter an optional OpenCode API key first.');
      return;
    }
    if (opencodeBusy) return;
    setOpencodeBusy(true);
    setError(null);
    setNotice(null);
    try {
      let existing = providers.find((p) => p.kind === 'opencode');
      if (!existing) {
        const created = await api.createProvider({
          name: 'OpenCode (Free Tier)',
          kind: 'opencode',
          config: {
            model: 'opencode/big-pickle',
            apiKeyEnv: 'OPENCODE_API_KEY',
            baseUrl: 'https://opencode.ai/zen/v1',
          },
          maxSlots: 4,
          enabled: true,
        });
        existing = created.provider;
      }
      await api.saveProviderApiKey(existing.id, key);
      setOpencodeApiKeyDraft('');
      setNotice('OpenCode API key saved securely to encrypted Vault.');
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpencodeBusy(false);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    setError(null);
    try {
      await api.checkProviderHealth(id);
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingId(null);
    }
  };

  const handleRefreshModels = async (id: string) => {
    setRefreshingModelsId(id);
    setError(null);
    try {
      const res = await api.refreshProviderModels(id);
      setNotice(`Refreshed ${res.models.length} model(s).`);
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshingModelsId(null);
    }
  };

  const handleDisconnect = async (id: string) => {
    setError(null);
    try {
      await api.disconnectProvider(id);
      setNotice('Provider disconnected.');
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleQuickDefaultModelChange = async (p: ProviderRecord, nextModelId: string) => {
    const trimmed = nextModelId.trim();
    if (!trimmed) return;
    setSavingModelId(p.id);
    setError(null);
    setNotice(null);
    try {
      await api.updateProvider(p.id, { config: { model: trimmed } });
      const shortLabel =
        p.modelCatalog?.find((m) => m.id.toLowerCase() === trimmed.toLowerCase())?.label ??
        trimmed.replace(/^accounts\/[^/]+\/models\//, '');
      setNotice(`Default model updated for ${p.name}: ${shortLabel}.`);
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingModelId(null);
    }
  };

  const openCustomModelEditor = (providerId: string) => {
    setCustomModelsOpenById((prev) => ({ ...prev, [providerId]: true }));
    setCustomEditorProviderId(providerId);
    setCustomModelId('');
    setCustomModelLabel('');
    setCustomModelCtxPreset('256000');
    setCustomModelCtxCustom('1000000');
    setCustomModelVision(true);
    setCustomModelTools(true);
    setCustomModelReasoning(true);
    setError(null);
  };

  const handleAddCustomModel = async (p: ProviderRecord, setAsDefault: boolean) => {
    const trimmedId = customModelId.trim();
    if (!trimmedId) {
      setError('Enter a custom Fireworks model ID (e.g. accounts/<account>/models/<model-id>).');
      return;
    }
    const rawCtx =
      customModelCtxPreset === 'custom' ? Number(customModelCtxCustom) : Number(customModelCtxPreset);
    const ctxWindow = Number.isFinite(rawCtx)
      ? Math.max(1_024, Math.min(10_000_000, Math.round(rawCtx)))
      : 256_000;
    const entry: CustomModelEntry = {
      id: trimmedId,
      ...(customModelLabel.trim() ? { label: customModelLabel.trim() } : {}),
      contextWindow: ctxWindow,
      supportsVision: customModelVision,
      supportsTools: customModelTools,
      supportsReasoningEffort: customModelReasoning,
      ...(customModelReasoning ? { reasoningLevels: ['low', 'medium', 'high'] } : {}),
    };
    const existing = readProviderCustomModels(p);
    const idx = existing.findIndex((m) => m.id.toLowerCase() === trimmedId.toLowerCase());
    const nextCustomModels =
      idx >= 0 ? existing.map((m, i) => (i === idx ? entry : m)) : [...existing, entry];
    setSavingCustomModel(true);
    setError(null);
    setNotice(null);
    try {
      await api.updateProvider(p.id, {
        config: {
          customModels: nextCustomModels,
          ...(setAsDefault ? { model: entry.id } : {}),
        },
      });
      setCustomEditorProviderId(null);
      setCustomModelId('');
      setCustomModelLabel('');
      setNotice(
        `${idx >= 0 ? 'Updated' : 'Added'} custom model ${entry.label || entry.id.replace(/^accounts\/[^/]+\/models\//, '')}${setAsDefault ? ' and set as default' : ''}.`,
      );
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCustomModel(false);
    }
  };

  const handleRemoveCustomModel = async (p: ProviderRecord, modelIdToRemove: string) => {
    const existing = readProviderCustomModels(p);
    const nextCustomModels = existing.filter((m) => m.id.toLowerCase() !== modelIdToRemove.toLowerCase());
    setSavingCustomModel(true);
    setError(null);
    setNotice(null);
    try {
      await api.updateProvider(p.id, { config: { customModels: nextCustomModels } });
      setNotice(`Removed custom model ${modelIdToRemove.replace(/^accounts\/[^/]+\/models\//, '')}.`);
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCustomModel(false);
    }
  };

  const startEdit = (p: ProviderRecord) => {
    setAddingCustom(false);
    setEditingId(p.id);
    setError(null);
    setName(p.name);
    setKind(p.kind);
    setMaxSlots(p.maxSlots);
    setEnabled(p.enabled);
    setBaseUrl(String(p.config.baseUrl ?? 'http://127.0.0.1:8080/v1'));
    const nextModel = String(p.config.model ?? '');
    setModel(nextModel);
    const matchingFam = families.find((f) => f.cliKind === p.kind || f.apiKind === p.kind);
    const options = getProviderModelOptions(p, matchingFam?.defaultModels ?? []);
    setUseCustomEditModel(
      Boolean(nextModel && options.length > 0 && !options.some((m) => m.id.toLowerCase() === nextModel.toLowerCase())),
    );
    setContextWindow(Number(p.config.contextWindow ?? 32768));
    setSupportsVision(Boolean(p.config.supportsVision ?? p.supportsVision));
    setCommand(String(p.config.command ?? ''));
    setArgsText(Array.isArray(p.config.args) ? p.config.args.join(' ') : '');
    setPersistentSessions(p.config.persistentSessions !== false);
    setSessionIdleMinutes(Math.max(1, Math.round(Number(p.config.sessionIdleTtlMs ?? 900_000) / 60_000)));
    setBridgeTools(p.config.bridgeTools !== false);
  };

  const handleSaveCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const isCloudApi =
      kind === 'gemini_api' ||
      kind === 'anthropic_api' ||
      kind === 'openai_api' ||
      kind === 'xai_api' ||
      kind === 'fireworks_api' ||
      kind === 'openrouter_api' ||
      kind === 'opencode';
    const existingProv = editingId ? providers.find((p) => p.id === editingId) : undefined;
    const config: Record<string, unknown> =
      kind === 'openai_compat'
        ? { baseUrl: baseUrl.trim(), model: model.trim() || 'local-model', contextWindow, supportsVision }
        : isCloudApi
          ? {
              ...(existingProv?.config ?? {}),
              baseUrl: baseUrl.trim() || undefined,
              model: model.trim() || String(existingProv?.config.model ?? ''),
            }
          : kind === 'google_acp'
            ? {
                command: command.trim() || 'gemini',
                args: argsText.trim().split(/\s+/).filter(Boolean),
                model: model.trim(),
                persistentSessions,
                sessionIdleTtlMs: Math.max(1, sessionIdleMinutes) * 60_000,
                bridgeTools,
              }
            : {
                command: command.trim() || undefined,
                args: argsText.trim().split(/\s+/).filter(Boolean),
                model: model.trim(),
              };

    try {
      if (editingId) {
        await api.updateProvider(editingId, { name: name.trim(), kind, config, maxSlots, enabled });
        await api.checkProviderHealth(editingId);
      } else {
        await api.createProvider({ name: name.trim() || 'Local Server', kind, config, maxSlots, enabled });
      }
      setAddingCustom(false);
      setEditingId(null);
      await onRefresh();
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const showForm = addingCustom || editingId !== null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings — Model Providers"
        className="w-full max-w-5xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div
          className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
              Model Providers
            </h2>
            <p className="text-[12px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
              Official subscriptions (OAuth / device-code CLIs), Vault-encrypted API keys, Fireworks custom &amp; account models, and local servers.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {!showForm && (
              <>
                {updatesLastCheckedAt && (
                  <span className="hidden sm:inline font-mono-tech text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    Checked {new Date(updatesLastCheckedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                )}
                <button
                  type="button"
                  data-testid="providers-check-updates-btn"
                  onClick={() => void handleCheckCliUpdates()}
                  disabled={checkingUpdates}
                  className="h-7 inline-flex items-center gap-1.5 px-2.5 border rounded-md text-[11.5px] font-medium cursor-pointer cc-hover-surface disabled:opacity-45"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                  title="Check npm registry for official provider CLI updates (never auto-upgrades)"
                >
                  <Download className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-pulse' : ''}`} />
                  {checkingUpdates ? 'Checking…' : 'Check updates'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void loadCatalog();
                    void loadUpdatesAndUsage();
                  }}
                  disabled={loadingCatalog}
                  className="h-7 inline-flex items-center gap-1.5 px-2.5 border rounded-md text-[11.5px] font-medium cursor-pointer cc-hover-surface disabled:opacity-45"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  <RefreshCw className={`w-3 h-3 ${loadingCatalog ? 'animate-spin' : ''}`} />
                  Recheck
                </button>
              </>
            )}
            <button
              type="button"
              aria-label="Close providers modal"
              onClick={onClose}
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3.5 text-xs">
          {error && (
            <div
              className="p-2.5 border control-radius flex items-center justify-between gap-2"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger)',
                color: 'var(--status-danger-text)',
              }}
            >
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)} className="cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {notice && (
            <div
              className="p-2.5 border control-radius flex items-center gap-2 font-mono-tech text-[10.5px]"
              style={{
                backgroundColor: 'var(--status-success-bg)',
                borderColor: 'var(--status-success-muted)',
                color: 'var(--status-success)',
              }}
            >
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {/* Active OAuth / Device-Code Sign-In Panel */}
          {activeAuthSession && (
            <div
              className="p-3.5 border control-radius space-y-2"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--accent-primary)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                  SIGN-IN FLOW — {activeAuthSession.status.toUpperCase().replace('_', ' ')}
                </span>
                <div className="flex items-center gap-1.5">
                  {(activeAuthSession.status === 'starting' || activeAuthSession.status === 'awaiting_user') && (
                    <button
                      type="button"
                      onClick={() =>
                        void api.cancelProviderAuth(activeAuthSession.providerId).then(() => {
                          setActiveAuthSession(null);
                        })
                      }
                      className="px-2 py-0.5 border font-mono-tech text-[10px] cursor-pointer"
                      style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                    >
                      CANCEL
                    </button>
                  )}
                  {(activeAuthSession.status === 'completed' || activeAuthSession.status === 'failed' || activeAuthSession.status === 'cancelled') && (
                    <button
                      type="button"
                      onClick={() => setActiveAuthSession(null)}
                      className="px-2 py-0.5 border font-mono-tech text-[10px] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      CLOSE
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                {activeAuthSession.instructions}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                {activeAuthSession.verificationUrl && (
                  <a
                    href={activeAuthSession.verificationUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold"
                    style={{
                      backgroundColor: 'var(--accent-bg-strong)',
                      borderColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    OPEN VERIFICATION LINK
                  </a>
                )}
                {activeAuthSession.userCode && (
                  <div
                    className="inline-flex items-center gap-2 px-3 py-1.5 border control-radius font-mono-tech text-sm font-bold tracking-[0.2em]"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--status-success-muted)',
                      color: 'var(--status-success)',
                    }}
                  >
                    <span>{activeAuthSession.userCode}</span>
                    <button
                      type="button"
                      onClick={() => void navigator.clipboard?.writeText(activeAuthSession.userCode!)}
                      className="p-0.5 cursor-pointer"
                      title="Copy code"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
              {activeAuthSession.outputLog && (
                <pre
                  className="max-h-28 overflow-auto p-2 border font-mono-tech text-[10px] whitespace-pre-wrap"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-muted)',
                  }}
                >
                  {activeAuthSession.outputLog}
                </pre>
              )}
            </div>
          )}

          {!showForm && (
            <>
              {(() => {
                const openCodeProv = providers.find((p) => p.kind === 'opencode') ?? null;
                const openCodeCliProv = providers.find((p) => p.kind === 'opencode_cli') ?? null;
                const openCodeIsConnected = openCodeProv?.healthStatus === 'healthy';
                const openCodeBadge = statusBadgeMeta(openCodeProv?.healthStatus ?? 'not_configured');
                const openCodeCliBadge = statusBadgeMeta(openCodeCliProv?.healthStatus ?? 'not_configured');
                return (
                  <div
                    data-testid="opencode-free-tier-card"
                    className="p-3.5 border control-radius space-y-2.5"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: openCodeProv ? 'var(--status-success-muted)' : 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                            OpenCode Zen API &amp; OpenCode CLI
                          </span>
                          <span
                            className="px-1.5 py-0.5 border rounded font-mono-tech text-[8.5px] font-semibold"
                            style={{
                              borderColor: 'var(--status-success-muted)',
                              backgroundColor: 'var(--status-success-bg)',
                              color: 'var(--status-success)',
                            }}
                          >
                            FREE
                          </span></div>
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          Zero-key Zen API models or local OpenCode CLI provider.
                        </div>
                      </div>
                      <span
                        className="shrink-0 px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold"
                        style={{
                          color: openCodeBadge.color,
                          backgroundColor: openCodeBadge.bg,
                          borderColor: openCodeBadge.border,
                        }}
                      >
                        {openCodeIsConnected ? openCodeBadge.label : openCodeProv ? openCodeBadge.label : 'FREE'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="opencode-enable-free-btn"
                        disabled={opencodeBusy}
                        onClick={() => void handleEnableOpenCode()}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                        style={{
                          backgroundColor: 'var(--status-success-bg)',
                          borderColor: 'var(--status-success-muted)',
                          color: 'var(--status-success)',
                        }}
                      >
                        <Plus className="w-3 h-3" />
                        {openCodeProv ? 'RECHECK ZEN API' : 'ENABLE ZEN API'}
                      </button>
                      {openCodeProv && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleTest(openCodeProv.id)}
                            disabled={testingId === openCodeProv.id}
                            className="px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                            style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-success)' }}
                          >
                            {testingId === openCodeProv.id ? 'TESTING...' : 'TEST'}
                          </button>
                          <button
                            type="button"
                            onClick={() => startEdit(openCodeProv)}
                            className="px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                          >
                            EDIT
                          </button>
                        </>
                      )}
                    </div>

                    {/* OpenCode CLI Provider Row */}
                    <div
                      data-testid="opencode-cli-row"
                      className="pt-2 border-t flex flex-wrap items-center justify-between gap-2"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          OpenCode CLI
                        </span>
                        <input
                          value={opencodeCliCommandDraft}
                          onChange={(e) => setOpencodeCliCommandDraft(e.target.value)}
                          placeholder="opencode"
                          aria-label="OpenCode CLI command"
                          className="w-24 px-1.5 py-0.5 border font-mono-tech text-[10px] outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        />
                        <span
                          className="px-1.5 py-0.5 border font-mono-tech text-[8.5px]"
                          style={{
                            borderColor: openCodeCliBadge.border,
                            color: openCodeCliBadge.color,
                          }}
                        >
                          {openCodeCliProv ? openCodeCliBadge.label : 'OFF'}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="opencode-enable-cli-btn"
                          disabled={opencodeCliBusy}
                          onClick={() => void handleEnableOpenCodeCli()}
                          className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                          style={{
                            backgroundColor: 'var(--accent-bg)',
                            borderColor: 'var(--accent-primary)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          <Plus className="w-3 h-3" />
                          {openCodeCliProv ? 'RECHECK CLI' : 'ENABLE CLI'}
                        </button>
                        {openCodeCliProv && (
                          <button
                            type="button"
                            onClick={() => void handleTest(openCodeCliProv.id)}
                            disabled={testingId === openCodeCliProv.id}
                            className="px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                          >
                            {testingId === openCodeCliProv.id ? 'TESTING...' : 'TEST'}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="flex items-center justify-between font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                        <span className="inline-flex items-center gap-1">
                          <KeyRound className="w-3 h-3" style={{ color: 'var(--accent-primary)' }} />
                          OPTIONAL API KEY (AES-256-GCM VAULT)
                        </span>
                        {openCodeProv?.runtimeProbe?.hasVaultApiKey && (
                          <span style={{ color: 'var(--status-success)' }}>STORED IN VAULT</span>
                        )}
                      </div>
                      <div className="flex gap-1.5">
                        <input
                          type="password"
                          aria-label="Optional OpenCode API key"
                          value={opencodeApiKeyDraft}
                          onChange={(e) => setOpencodeApiKeyDraft(e.target.value)}
                          placeholder="Optional API key (leave blank for free tier)..."
                          className="flex-1 min-w-0 px-2 py-1 border outline-none font-mono-tech text-[10.5px]"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                        <button
                          type="button"
                          disabled={opencodeBusy || !opencodeApiKeyDraft.trim()}
                          onClick={() => void handleSaveOpenCodeKey()}
                          className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-default)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          SAVE KEY
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })()}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {families.map((fam) => {
                  const isFocused = Boolean(
                    (focusFamily && fam.family === focusFamily) ||
                      (focusProviderId && fam.providers.some((p) => p.id === focusProviderId)),
                  );
                  const activeMode =
                    authModeByFamily[fam.family] ??
                    (fam.cliKind ? 'oauth' : 'api_key');
                  const matchedProv =
                    fam.family === 'local'
                      ? fam.providers[0] ?? null
                      : fam.providers.find((p) => (activeMode === 'oauth' ? p.kind === fam.cliKind : p.kind === fam.apiKind)) ??
                        fam.providers[0] ??
                        null;
                  const bestStatus =
                    fam.providers.some((p) => p.healthStatus === 'healthy')
                      ? 'healthy'
                      : matchedProv?.healthStatus ?? 'not_configured';
                  const badge = statusBadgeMeta(bestStatus);

                  return (
                    <div
                      key={fam.family}
                      ref={(el) => {
                        familyCardRefs.current[fam.family] = el;
                      }}
                      data-provider-family={fam.family}
                      className="p-3.5 border control-radius flex flex-col gap-2.5"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: isFocused ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {fam.displayName}
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {fam.subscriptionLabel}
                          </div>
                        </div>
                        <span
                          className="shrink-0 px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold"
                          style={{
                            color: badge.color,
                            backgroundColor: badge.bg,
                            borderColor: badge.border,
                          }}
                        >
                          {badge.label}
                        </span>
                      </div>

                      {/* Auth Mode Toggle (for Cloud Providers) */}
                      {fam.cliKind && fam.apiKind && (
                        <div className="flex items-center gap-1" role="tablist" aria-label={`${fam.displayName} auth mode`}>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={activeMode === 'oauth'}
                            onClick={() => setAuthModeByFamily((prev) => ({ ...prev, [fam.family]: 'oauth' }))}
                            className="flex-1 py-1 px-2 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                            style={{
                              backgroundColor: activeMode === 'oauth' ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                              borderColor: activeMode === 'oauth' ? 'var(--border-focus)' : 'var(--border-subtle)',
                              color: activeMode === 'oauth' ? 'var(--accent-primary)' : 'var(--text-muted)',
                            }}
                          >
                            SUBSCRIPTION (OAUTH)
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={activeMode === 'api_key'}
                            onClick={() => setAuthModeByFamily((prev) => ({ ...prev, [fam.family]: 'api_key' }))}
                            className="flex-1 py-1 px-2 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                            style={{
                              backgroundColor: activeMode === 'api_key' ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                              borderColor: activeMode === 'api_key' ? 'var(--border-focus)' : 'var(--border-subtle)',
                              color: activeMode === 'api_key' ? 'var(--accent-primary)' : 'var(--text-muted)',
                            }}
                          >
                            API KEY (VAULT)
                          </button>
                        </div>
                      )}

                      {/* OAuth / CLI Mode */}
                      {fam.cliKind && activeMode === 'oauth' && (() => {
                        const installSession = installSessionsByFamily[fam.family] ?? null;
                        const isInstalling = installSession?.status === 'running';
                        const showConfirm = confirmInstallFamily === fam.family && !isInstalling && !fam.cliInstalled;
                        const upd = cliUpdatesByFamily[fam.family] ?? null;
                        const famSubUsage = subUsageByFamily[fam.family] ?? [];
                        const isAutoSignInPending = pendingSignInFamily === fam.family;
                        const fmtTok = (n: number) =>
                          n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}k` : String(n);
                        return (
                          <div
                            className="p-2.5 border control-radius space-y-2"
                            style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
                          >
                            <div className="flex items-start gap-2 font-mono-tech text-[10px]">
                              <Terminal className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: fam.cliInstalled ? 'var(--status-success)' : 'var(--text-muted)' }} />
                              <div className="min-w-0 flex-1">
                                {fam.cliInstalled ? (
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span style={{ color: 'var(--status-success)' }}>
                                      CLI detected: {fam.cliVersion || fam.cliCommand}
                                    </span>
                                    {upd?.updateAvailable && (
                                      <span
                                        data-testid={`cli-update-badge-${fam.family}`}
                                        className="px-1.5 py-0.5 border text-[9px] font-semibold"
                                        style={{
                                          borderColor: '#f59e0b',
                                          backgroundColor: 'rgba(245, 158, 11, 0.14)',
                                          color: '#fbbf24',
                                        }}
                                      >
                                        UPDATE AVAILABLE ({upd.currentVersion ?? '?'} → {upd.latestVersion})
                                      </span>
                                    )}
                                    {upd?.status === 'check_unavailable' && (
                                      <span className="text-[9px]" style={{ color: 'var(--text-muted)' }}>
                                        (script-managed)
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <div className="space-y-1">
                                    <div style={{ color: 'var(--text-secondary)' }}>
                                      Official CLI <code>{fam.cliCommand}</code> not found. Click{' '}
                                      <strong>SIGN IN IN BROWSER</strong> to install and launch OAuth in one step.
                                    </div>
                                    <code className="block text-[9.5px] break-all" style={{ color: 'var(--accent-primary)' }}>
                                      {fam.installHint}
                                    </code>
                                  </div>
                                )}
                                {isAutoSignInPending && (
                                  <div className="mt-1 text-[9.5px]" style={{ color: 'var(--accent-primary)' }}>
                                    Installing official CLI, then opening browser sign-in...
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                data-testid={`signin-browser-btn-${fam.family}`}
                                disabled={isInstalling || busyFamily === fam.family}
                                onClick={() => {
                                  if (fam.cliInstalled) {
                                    void handleStartSignIn(fam);
                                  } else if (fam.cliInstallSpec) {
                                    setPendingSignInFamily(fam.family);
                                    void handleConfirmInstallCli(fam);
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                                style={{
                                  backgroundColor: 'var(--accent-bg-strong)',
                                  borderColor: 'var(--border-focus)',
                                  color: 'var(--accent-primary)',
                                }}
                                title={
                                  fam.cliInstalled
                                    ? 'Launch official browser OAuth sign-in'
                                    : 'Auto-install official CLI and immediately launch browser OAuth sign-in'
                                }
                              >
                                <LogIn className="w-3 h-3" />
                                {isAutoSignInPending
                                  ? 'PREPARING SIGN IN...'
                                  : fam.cliInstalled
                                    ? 'SIGN IN IN BROWSER'
                                    : 'INSTALL & SIGN IN IN BROWSER'}
                              </button>
                              {upd?.updateAvailable && fam.cliInstalled && (
                                <button
                                  type="button"
                                  data-testid={`cli-update-now-btn-${fam.family}`}
                                  disabled={isInstalling}
                                  onClick={() => void handleApplyCliUpdate(fam.family, false)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                                  style={{
                                    borderColor: '#f59e0b',
                                    backgroundColor: 'rgba(245, 158, 11, 0.14)',
                                    color: '#fbbf24',
                                  }}
                                >
                                  <Download className="w-3 h-3" />
                                  UPDATE NOW
                                </button>
                              )}
                              {!fam.cliInstalled && fam.cliInstallSpec && (
                                <button
                                  type="button"
                                  disabled={isInstalling || busyFamily === fam.family}
                                  onClick={() =>
                                    setConfirmInstallFamily((prev) => (prev === fam.family ? null : fam.family))
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                                  style={{
                                    backgroundColor: 'var(--status-success-bg)',
                                    borderColor: 'var(--status-success-muted)',
                                    color: 'var(--status-success)',
                                  }}
                                >
                                  <Download className="w-3 h-3" />
                                  {isInstalling ? 'INSTALLING...' : 'INSTALL CLI'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  void loadCatalog();
                                  void loadUpdatesAndUsage();
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                              >
                                <RefreshCw className="w-3 h-3" />
                                RECHECK
                              </button>
                            </div>

                            {forceUpdateWarning && forceUpdateWarning.family === fam.family && (
                              <div
                                className="p-2 border control-radius flex items-center justify-between gap-2 text-[10px]"
                                style={{
                                  borderColor: '#f59e0b',
                                  backgroundColor: 'rgba(245, 158, 11, 0.12)',
                                  color: '#fbbf24',
                                }}
                              >
                                <span>{forceUpdateWarning.message}</span>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => void handleApplyCliUpdate(fam.family, true)}
                                    className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                                    style={{ borderColor: '#f59e0b', color: '#fbbf24' }}
                                  >
                                    Force Update
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setForceUpdateWarning(null)}
                                    className="px-1.5 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}

                            {/* Subscription Usage Strip (#18) */}
                            {famSubUsage.length > 0 && (
                              <div
                                data-testid={`sub-usage-strip-${fam.family}`}
                                className="pt-2 mt-1 border-t space-y-1.5 font-mono-tech text-[9.5px]"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                {famSubUsage.map((sub) => (
                                  <div key={sub.providerId} className="space-y-1">
                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                      <span style={{ color: 'var(--text-muted)' }}>
                                        USAGE ({sub.providerName})
                                      </span>
                                      <span
                                        className="px-1.5 py-0.5 border text-[8.5px]"
                                        style={{
                                          borderColor: 'var(--border-subtle)',
                                          color: 'var(--text-muted)',
                                        }}
                                        title="Aggregated locally from Command Center turn telemetry — distinct from provider-side quota caps"
                                      >
                                        LOCAL TELEMETRY
                                      </span>
                                    </div>
                                    {sub.warningLevel !== 'none' && sub.warningMessage && (
                                      <div
                                        className="px-2 py-1 border text-[9.5px]"
                                        style={{
                                          borderColor: sub.warningLevel === 'red' ? 'var(--status-danger)' : '#f59e0b',
                                          backgroundColor:
                                            sub.warningLevel === 'red'
                                              ? 'var(--status-danger-bg)'
                                              : 'rgba(245, 158, 11, 0.12)',
                                          color: sub.warningLevel === 'red' ? 'var(--status-danger-text)' : '#fbbf24',
                                        }}
                                      >
                                        {sub.warningMessage}
                                      </div>
                                    )}
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                                      {sub.windows.map((w) => (
                                        <div
                                          key={w.window}
                                          className="p-1.5 border control-radius"
                                          style={{
                                            backgroundColor: 'var(--bg-elevated)',
                                            borderColor: 'var(--border-subtle)',
                                          }}
                                        >
                                          <div style={{ color: 'var(--text-muted)' }}>{w.window.toUpperCase()}</div>
                                          <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                                            {fmtTok(w.totalTokens)} tok
                                          </div>
                                          <div className="text-[8.5px]" style={{ color: 'var(--text-muted)' }}>
                                            {w.requestCount} req · ~${w.estimatedCostUsd.toFixed(2)}
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}

                            {showConfirm && fam.cliInstallSpec && (
                              <div
                                className="p-2.5 border control-radius space-y-2"
                                style={{
                                  backgroundColor: 'var(--bg-elevated)',
                                  borderColor: 'var(--status-success-muted)',
                                }}
                              >
                                <div className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--status-success)' }}>
                                  INSTALL {fam.cliCommand?.toUpperCase()} CLI
                                </div>
                                {fam.cliInstallSpec.packageName && (
                                  <div className="text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
                                    Package: <code className="font-mono-tech">{fam.cliInstallSpec.packageName}</code>
                                  </div>
                                )}
                                <code
                                  className="block p-1.5 border font-mono-tech text-[9.5px] break-all"
                                  style={{
                                    backgroundColor: 'var(--bg-input)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--accent-primary)',
                                  }}
                                >
                                  {fam.cliInstallSpec.commandPreview}
                                </code>
                                {fam.cliInstallSpec.requiresNpm && (
                                  <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                    Requires Node.js &amp; npm on PATH.
                                  </div>
                                )}
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleConfirmInstallCli(fam)}
                                    className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                                    style={{
                                      backgroundColor: 'var(--status-success-bg)',
                                      borderColor: 'var(--status-success)',
                                      color: 'var(--status-success)',
                                    }}
                                  >
                                    CONFIRM &amp; INSTALL
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmInstallFamily(null)}
                                    className="px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                                  >
                                    CANCEL
                                  </button>
                                </div>
                              </div>
                            )}

                            {installSession && (
                              <div
                                className="p-2 border control-radius space-y-1.5"
                                style={{
                                  backgroundColor: 'var(--bg-elevated)',
                                  borderColor:
                                    installSession.status === 'failed'
                                      ? 'var(--status-danger)'
                                      : installSession.status === 'completed'
                                        ? 'var(--status-success-muted)'
                                        : 'var(--border-subtle)',
                                }}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span
                                    className="inline-flex items-center gap-1.5 font-mono-tech text-[9.5px] font-semibold uppercase"
                                    style={{
                                      color:
                                        installSession.status === 'failed'
                                          ? 'var(--status-danger-text)'
                                          : installSession.status === 'completed'
                                            ? 'var(--status-success)'
                                            : 'var(--accent-primary)',
                                    }}
                                  >
                                    {installSession.status === 'running' && (
                                      <RefreshCw className="w-3 h-3 animate-spin" />
                                    )}
                                    {installSession.status === 'running'
                                      ? 'INSTALLING...'
                                      : installSession.status === 'completed'
                                        ? 'INSTALLED'
                                        : installSession.status === 'failed'
                                          ? 'FAILED'
                                          : 'CANCELLED'}
                                  </span>
                                  {installSession.status === 'running' ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void api
                                          .cancelProviderCliInstall(fam.family)
                                          .then((res) => {
                                            if (res.session) {
                                              setInstallSessionsByFamily((prev) => ({
                                                ...prev,
                                                [fam.family]: res.session!,
                                              }));
                                            }
                                          })
                                          .catch(() => {})
                                      }
                                      className="px-1.5 py-0.5 border font-mono-tech text-[9px] cursor-pointer"
                                      style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                                    >
                                      CANCEL
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setInstallSessionsByFamily((prev) => {
                                          const next = { ...prev };
                                          delete next[fam.family];
                                          return next;
                                        })
                                      }
                                      className="px-1.5 py-0.5 border font-mono-tech text-[9px] cursor-pointer"
                                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                                    >
                                      DISMISS
                                    </button>
                                  )}
                                </div>
                                {installSession.error && (
                                  <div
                                    className="p-1.5 border text-[10px]"
                                    style={{
                                      backgroundColor: 'var(--status-danger-bg)',
                                      borderColor: 'var(--status-danger)',
                                      color: 'var(--status-danger-text)',
                                    }}
                                  >
                                    {installSession.error}
                                  </div>
                                )}
                                {installSession.outputLog && (
                                  <pre
                                    className="max-h-36 overflow-auto p-1.5 border font-mono-tech text-[9.5px] whitespace-pre-wrap break-all"
                                    style={{
                                      backgroundColor: 'var(--bg-input)',
                                      borderColor: 'var(--border-subtle)',
                                      color: 'var(--text-muted)',
                                    }}
                                  >
                                    {installSession.outputLog}
                                  </pre>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* API Key (Vault) Mode */}
                      {fam.family !== 'local' && fam.apiKind && activeMode === 'api_key' && (
                        <div
                          className="p-2.5 border control-radius space-y-2"
                          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
                        >
                          <div className="flex items-center justify-between font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                            <span className="inline-flex items-center gap-1">
                              <KeyRound className="w-3 h-3" style={{ color: 'var(--accent-primary)' }} />
                              {fam.apiKeyEnv} (AES-256-GCM Vault)
                            </span>
                            {matchedProv?.runtimeProbe?.hasVaultApiKey && (
                              <span style={{ color: 'var(--status-success)' }}>STORED IN VAULT</span>
                            )}
                          </div>
                          {!fam.cliKind && fam.installHint && (
                            <div className="text-[10px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                              {fam.installHint}
                            </div>
                          )}
                          <div className="flex gap-1.5">
                            <input
                              type="password"
                              value={apiKeyDraftByFamily[fam.family] ?? ''}
                              onChange={(e) =>
                                setApiKeyDraftByFamily((prev) => ({ ...prev, [fam.family]: e.target.value }))
                              }
                              placeholder="Paste official API key..."
                              className="flex-1 min-w-0 px-2 py-1 border outline-none font-mono-tech text-[10.5px]"
                              style={{
                                backgroundColor: 'var(--bg-input)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                              }}
                            />
                            <button
                              type="button"
                              disabled={busyFamily === fam.family}
                              onClick={() => void handleSaveApiKey(fam)}
                              className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                              style={{
                                backgroundColor: 'var(--status-success-bg)',
                                borderColor: 'var(--status-success-muted)',
                                color: 'var(--status-success)',
                              }}
                            >
                              SAVE KEY
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Configured Provider Instances for this Family */}
                      {fam.providers.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          {fam.providers.map((p) => {
                            const pb = statusBadgeMeta(p.healthStatus);
                            return (
                              <div
                                key={p.id}
                                className="px-2.5 py-2 border control-radius space-y-1"
                                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="font-semibold text-[11px] truncate" style={{ color: 'var(--text-primary)' }}>
                                      {p.name}
                                    </div>
                                    <div className="font-mono-tech text-[9.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                                      {p.kind} · {p.activeSlots}/{p.maxSlots} slots
                                      {p.lastLatencyMs !== null ? ` · ${p.lastLatencyMs}ms` : ''}
                                      {' · '}
                                      <span style={{ color: pb.color }}>{pb.label}</span>
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => void handleTest(p.id)}
                                      disabled={testingId === p.id}
                                      className="px-1.5 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-success)' }}
                                      title="Test Connection"
                                    >
                                      {testingId === p.id ? '...' : 'TEST'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleRefreshModels(p.id)}
                                      disabled={refreshingModelsId === p.id}
                                      className="px-1.5 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                                      title="Refresh Models"
                                    >
                                      MODELS
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => startEdit(p)}
                                      className="px-1.5 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                                    >
                                      EDIT
                                    </button>
                                    {fam.family !== 'local' && (
                                      <button
                                        type="button"
                                        onClick={() => void handleDisconnect(p.id)}
                                        className="p-0.5 border cursor-pointer"
                                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                                        title="Disconnect"
                                      >
                                        <LogOut className="w-3 h-3" />
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => void api.deleteProvider(p.id).then(onRefresh).then(loadCatalog)}
                                      className="p-0.5 border cursor-pointer"
                                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                                      title="Remove provider"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  </div>
                                </div>
                                {p.healthDetail && (
                                  <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }} title={p.healthDetail}>
                                    {p.healthDetail}
                                  </div>
                                )}
                                {(() => {
                                  const modelOptions = getProviderModelOptions(p, fam.defaultModels);
                                  if (fam.family === 'local' || modelOptions.length === 0) return null;
                                  const currentModel = typeof p.config.model === 'string' ? p.config.model.trim() : '';
                                  const isCustomCurrent =
                                    Boolean(currentModel) &&
                                    !modelOptions.some((m) => m.id.toLowerCase() === currentModel.toLowerCase());
                                  const isFireworks = p.kind === 'fireworks_api';
                                  const savedCustomModels = isFireworks ? readProviderCustomModels(p) : [];
                                  const showCustomPanel = Boolean(customModelsOpenById[p.id]) || customEditorProviderId === p.id;
                                  const isAddingHere = customEditorProviderId === p.id;
                                  return (
                                    <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                                      <label className="flex items-center gap-2">
                                        <span
                                          className="shrink-0 font-mono-tech text-[9px] tracking-wider"
                                          style={{ color: 'var(--text-muted)' }}
                                        >
                                          DEFAULT MODEL
                                        </span>
                                        <select
                                          aria-label={`Default model for ${p.name}`}
                                          value={currentModel || modelOptions[0]?.id || ''}
                                          disabled={savingModelId === p.id}
                                          onChange={(e) => {
                                            const val = e.target.value;
                                            if (val === '__add_custom__') {
                                              openCustomModelEditor(p.id);
                                              return;
                                            }
                                            void handleQuickDefaultModelChange(p, val);
                                          }}
                                          className="flex-1 min-w-0 px-1.5 py-0.5 border outline-none font-mono-tech text-[10px] disabled:opacity-50"
                                          style={{
                                            backgroundColor: 'var(--bg-panel)',
                                            borderColor: 'var(--border-subtle)',
                                            color: 'var(--text-primary)',
                                          }}
                                        >
                                          {isCustomCurrent && (
                                            <option value={currentModel}>
                                              {currentModel.replace(/^accounts\/[^/]+\/models\//, '')} (Custom)
                                            </option>
                                          )}
                                          {modelOptions.map((m) => (
                                            <option key={m.id} value={m.id}>
                                              {formatModelOptionLabel(m)}
                                            </option>
                                          ))}
                                          {isFireworks && (
                                            <option value="__add_custom__">+ Add custom model...</option>
                                          )}
                                        </select>
                                      </label>
                                      {(() => {
                                        const activeOpt = modelOptions.find((m) => m.id.toLowerCase() === (currentModel || modelOptions[0]?.id || '').toLowerCase());
                                        if (!activeOpt || !(activeOpt.isFree === true || activeOpt.pricingTier === 'free')) return null;
                                        return (
                                          <div className="flex items-center gap-1.5">
                                            <span
                                              className="px-1.5 py-0.5 border rounded font-mono-tech text-[8.5px] font-semibold"
                                              style={{
                                                borderColor: 'var(--status-success-muted)',
                                                backgroundColor: 'var(--status-success-bg)',
                                                color: 'var(--status-success)',
                                              }}
                                            >
                                              FREE
                                            </span>
                                            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                              Free tier model — zero API key required
                                            </span>
                                          </div>
                                        );
                                      })()}

                                      {isFireworks && (
                                        <div className="space-y-1.5">
                                          <div className="flex items-center justify-between gap-2">
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setCustomModelsOpenById((prev) => ({
                                                  ...prev,
                                                  [p.id]: !showCustomPanel,
                                                }))
                                              }
                                              className="font-mono-tech text-[9.5px] tracking-wider cursor-pointer hover:brightness-125"
                                              style={{ color: 'var(--text-secondary)' }}
                                            >
                                              {showCustomPanel ? '▾' : '▸'} CUSTOM MODELS ({savedCustomModels.length})
                                            </button>
                                            <button
                                              type="button"
                                              data-testid={`add-custom-model-btn-${p.id}`}
                                              onClick={() =>
                                                isAddingHere
                                                  ? setCustomEditorProviderId(null)
                                                  : openCustomModelEditor(p.id)
                                              }
                                              className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[9px] cursor-pointer"
                                              style={{
                                                borderColor: 'var(--border-subtle)',
                                                backgroundColor: 'var(--bg-panel)',
                                                color: 'var(--accent-primary)',
                                              }}
                                            >
                                              <Plus className="w-2.5 h-2.5" />
                                              {isAddingHere ? 'CLOSE' : 'ADD CUSTOM MODEL'}
                                            </button>
                                          </div>

                                          {showCustomPanel && (
                                            <div
                                              className="p-2 border control-radius space-y-2"
                                              style={{
                                                backgroundColor: 'var(--bg-panel)',
                                                borderColor: 'var(--border-subtle)',
                                              }}
                                            >
                                              {savedCustomModels.length === 0 && !isAddingHere && (
                                                <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                                  No custom models registered yet. Add any private or fine-tuned Fireworks model ID with its context window and capabilities.
                                                </div>
                                              )}

                                              {savedCustomModels.length > 0 && (
                                                <div className="space-y-1">
                                                  {savedCustomModels.map((cm) => {
                                                    const isDefault = currentModel.toLowerCase() === cm.id.toLowerCase();
                                                    const badges = [
                                                      formatContextShort(cm.contextWindow ?? 256_000),
                                                      cm.supportsVision ? 'Vision' : null,
                                                      cm.supportsTools !== false ? 'Tools' : null,
                                                      cm.supportsReasoningEffort ? 'Reasoning' : null,
                                                    ].filter(Boolean);
                                                    return (
                                                      <div
                                                        key={cm.id}
                                                        className="flex items-center justify-between gap-2 px-2 py-1.5 border control-radius"
                                                        style={{
                                                          backgroundColor: 'var(--bg-input)',
                                                          borderColor: isDefault
                                                            ? 'var(--border-focus)'
                                                            : 'var(--border-subtle)',
                                                        }}
                                                      >
                                                        <div className="min-w-0">
                                                          <div className="text-[10.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                                                            {cm.label || cm.id.replace(/^accounts\/[^/]+\/models\//, '')}
                                                          </div>
                                                          <div className="font-mono-tech text-[9px] truncate" style={{ color: 'var(--text-muted)' }} title={cm.id}>
                                                            {cm.id}
                                                          </div>
                                                          <div className="font-mono-tech text-[8.5px]" style={{ color: 'var(--text-secondary)' }}>
                                                            {badges.join(' · ')}
                                                          </div>
                                                        </div>
                                                        <div className="flex items-center gap-1 shrink-0">
                                                          {isDefault ? (
                                                            <span
                                                              className="px-1.5 py-0.5 border font-mono-tech text-[8.5px]"
                                                              style={{
                                                                borderColor: 'var(--status-success-muted)',
                                                                color: 'var(--status-success)',
                                                                backgroundColor: 'var(--status-success-bg)',
                                                              }}
                                                            >
                                                              DEFAULT
                                                            </span>
                                                          ) : (
                                                            <button
                                                              type="button"
                                                              disabled={savingModelId === p.id}
                                                              onClick={() => void handleQuickDefaultModelChange(p, cm.id)}
                                                              className="px-1.5 py-0.5 border font-mono-tech text-[9px] cursor-pointer disabled:opacity-40"
                                                              style={{
                                                                borderColor: 'var(--border-subtle)',
                                                                color: 'var(--accent-primary)',
                                                              }}
                                                            >
                                                              USE
                                                            </button>
                                                          )}
                                                          <button
                                                            type="button"
                                                            disabled={savingCustomModel}
                                                            onClick={() => void handleRemoveCustomModel(p, cm.id)}
                                                            className="p-0.5 border cursor-pointer disabled:opacity-40"
                                                            style={{
                                                              borderColor: 'var(--border-subtle)',
                                                              color: 'var(--text-muted)',
                                                            }}
                                                            title={`Remove ${cm.id}`}
                                                          >
                                                            <Trash2 className="w-3 h-3" />
                                                          </button>
                                                        </div>
                                                      </div>
                                                    );
                                                  })}
                                                </div>
                                              )}

                                              {isAddingHere && (
                                                <div className="space-y-2 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                                    <label className="space-y-0.5 sm:col-span-2">
                                                      <span className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>
                                                        MODEL ID *
                                                      </span>
                                                      <input
                                                        data-testid="custom-model-id-input"
                                                        value={customModelId}
                                                        onChange={(e) => setCustomModelId(e.target.value)}
                                                        placeholder="accounts/<account>/models/<model-id>"
                                                        className="w-full px-2 py-1 border outline-none font-mono-tech text-[10px]"
                                                        style={{
                                                          backgroundColor: 'var(--bg-input)',
                                                          borderColor: 'var(--border-subtle)',
                                                          color: 'var(--text-primary)',
                                                        }}
                                                      />
                                                    </label>
                                                    <label className="space-y-0.5">
                                                      <span className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>
                                                        DISPLAY LABEL
                                                      </span>
                                                      <input
                                                        value={customModelLabel}
                                                        onChange={(e) => setCustomModelLabel(e.target.value)}
                                                        placeholder="Optional display name"
                                                        className="w-full px-2 py-1 border outline-none font-mono-tech text-[10px]"
                                                        style={{
                                                          backgroundColor: 'var(--bg-input)',
                                                          borderColor: 'var(--border-subtle)',
                                                          color: 'var(--text-primary)',
                                                        }}
                                                      />
                                                    </label>
                                                    <label className="space-y-0.5">
                                                      <span className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>
                                                        CONTEXT WINDOW
                                                      </span>
                                                      <select
                                                        value={customModelCtxPreset}
                                                        onChange={(e) => setCustomModelCtxPreset(e.target.value)}
                                                        className="w-full px-1.5 py-1 border outline-none font-mono-tech text-[10px]"
                                                        style={{
                                                          backgroundColor: 'var(--bg-input)',
                                                          borderColor: 'var(--border-subtle)',
                                                          color: 'var(--text-primary)',
                                                        }}
                                                      >
                                                        <option value="131072">128K (131,072)</option>
                                                        <option value="200000">200K (200,000)</option>
                                                        <option value="256000">256K (256,000)</option>
                                                        <option value="512000">512K (512,000)</option>
                                                        <option value="1000000">1M (1,000,000)</option>
                                                        <option value="custom">Custom...</option>
                                                      </select>
                                                    </label>
                                                    {customModelCtxPreset === 'custom' && (
                                                      <label className="space-y-0.5 sm:col-span-2">
                                                        <span className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>
                                                          CUSTOM CONTEXT TOKENS
                                                        </span>
                                                        <input
                                                          type="number"
                                                          min={1024}
                                                          max={10000000}
                                                          value={customModelCtxCustom}
                                                          onChange={(e) => setCustomModelCtxCustom(e.target.value)}
                                                          className="w-full px-2 py-1 border outline-none font-mono-tech text-[10px]"
                                                          style={{
                                                            backgroundColor: 'var(--bg-input)',
                                                            borderColor: 'var(--border-subtle)',
                                                            color: 'var(--text-primary)',
                                                          }}
                                                        />
                                                      </label>
                                                    )}
                                                  </div>
                                                  <div className="flex flex-wrap items-center gap-3 font-mono-tech text-[9.5px]" style={{ color: 'var(--text-secondary)' }}>
                                                    <label className="inline-flex items-center gap-1 cursor-pointer">
                                                      <input
                                                        type="checkbox"
                                                        checked={customModelTools}
                                                        onChange={(e) => setCustomModelTools(e.target.checked)}
                                                      />
                                                      Tools
                                                    </label>
                                                    <label className="inline-flex items-center gap-1 cursor-pointer">
                                                      <input
                                                        type="checkbox"
                                                        checked={customModelVision}
                                                        onChange={(e) => setCustomModelVision(e.target.checked)}
                                                      />
                                                      Vision
                                                    </label>
                                                    <label className="inline-flex items-center gap-1 cursor-pointer">
                                                      <input
                                                        type="checkbox"
                                                        checked={customModelReasoning}
                                                        onChange={(e) => setCustomModelReasoning(e.target.checked)}
                                                      />
                                                      Reasoning
                                                    </label>
                                                  </div>
                                                  <div className="flex flex-wrap items-center gap-1.5">
                                                    <button
                                                      type="button"
                                                      disabled={savingCustomModel}
                                                      onClick={() => void handleAddCustomModel(p, false)}
                                                      className="px-2 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                                                      style={{
                                                        borderColor: 'var(--border-subtle)',
                                                        backgroundColor: 'var(--bg-elevated)',
                                                        color: 'var(--text-primary)',
                                                      }}
                                                    >
                                                      ADD
                                                    </button>
                                                    <button
                                                      type="button"
                                                      disabled={savingCustomModel}
                                                      onClick={() => void handleAddCustomModel(p, true)}
                                                      className="px-2 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                                                      style={{
                                                        borderColor: 'var(--status-success-muted)',
                                                        backgroundColor: 'var(--status-success-bg)',
                                                        color: 'var(--status-success)',
                                                      }}
                                                    >
                                                      ADD &amp; SET DEFAULT
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={() => setCustomEditorProviderId(null)}
                                                      className="px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer"
                                                      style={{
                                                        borderColor: 'var(--border-subtle)',
                                                        color: 'var(--text-muted)',
                                                      }}
                                                    >
                                                      CANCEL
                                                    </button>
                                                  </div>
                                                </div>
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })()}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="font-mono-tech text-[10px] flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                  <Activity className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                  <span>
                    {providers.length} configured instance{providers.length === 1 ? '' : 's'} · independent quota &amp; auth isolation
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAddingCustom(true);
                    setEditingId(null);
                    setKind('openai_compat');
                    setName('Custom Local Server');
                    setBaseUrl('http://127.0.0.1:11434/v1');
                    setModel('qwen3:8b');
                    setUseCustomEditModel(false);
                    setContextWindow(32768);
                    setSupportsVision(false);
                    setMaxSlots(2);
                    setEnabled(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-bg)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  ADD LOCAL / CUSTOM SERVER
                </button>
              </div>
            </>
          )}

          {showForm && (
            <form onSubmit={(e) => void handleSaveCustom(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    DISPLAY NAME
                  </span>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full px-2.5 py-1.5 border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                    required
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    ADAPTER KIND
                  </span>
                  <select
                    value={kind}
                    onChange={(e) => {
                      const nextKind = e.target.value as ProviderKind;
                      setKind(nextKind);
                      setUseCustomEditModel(false);
                      if (!editingId) {
                        const fam = families.find((f) => f.cliKind === nextKind || f.apiKind === nextKind);
                        if (fam) {
                          if (fam.defaultApiBaseUrl) setBaseUrl(fam.defaultApiBaseUrl);
                          if (fam.defaultModels[0]?.id) setModel(fam.defaultModels[0].id);
                          else if (nextKind === 'openai_compat') setModel('local-model');
                        }
                      }
                    }}
                    className="w-full px-2 py-1.5 border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <option value="openai_compat">Local / OpenAI-Compatible</option>
                    <option value="google_acp">Google ACP CLI</option>
                    <option value="gemini_api">Gemini API</option>
                    <option value="claude_cli">Claude Code CLI</option>
                    <option value="anthropic_api">Anthropic Messages API</option>
                    <option value="codex_cli">OpenAI Codex CLI</option>
                    <option value="openai_api">OpenAI Responses API</option>
                    <option value="grok_cli">Grok CLI (xAI)</option>
                    <option value="xai_api">xAI API</option>
                    <option value="fireworks_api">Fireworks AI API</option>
                    <option value="openrouter_api">OpenRouter API</option>
                    <option value="opencode">OpenCode (Free Tier)</option>
                  </select>
                </label>
              </div>

              {kind === 'openai_compat' && (
                <div className="space-y-3">
                  <label className="block space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      BASE URL (e.g. http://127.0.0.1:8080/v1 or Ollama /v1)
                    </span>
                    <input
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                      required
                    />
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        MODEL ID
                      </span>
                      <input
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        CONTEXT WINDOW
                      </span>
                      <input
                        type="number"
                        value={contextWindow}
                        onChange={(e) => setContextWindow(Number(e.target.value) || 32768)}
                        className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={supportsVision}
                      onChange={(e) => setSupportsVision(e.target.checked)}
                    />
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                      VISION-CAPABLE MODEL (ACCEPT MULTIMODAL IMAGES)
                    </span>
                  </label>
                </div>
              )}

              {(kind === 'gemini_api' ||
                kind === 'anthropic_api' ||
                kind === 'openai_api' ||
                kind === 'xai_api' ||
                kind === 'fireworks_api' ||
                kind === 'openrouter_api' ||
                kind === 'opencode') &&
                (() => {
                  const editingProv = editingId ? providers.find((p) => p.id === editingId) : null;
                  const matchingFam = families.find((f) => f.apiKind === kind) ?? (kind === 'opencode' ? families.find((f) => f.family === 'local') : undefined);
                  const formModelOptions = getProviderModelOptions(
                    editingProv?.kind === kind ? editingProv : null,
                    matchingFam?.defaultModels ?? (kind === 'opencode' ? [
                      { id: 'opencode/big-pickle', label: 'OpenCode Big Pickle (Free)', contextWindow: 200_000, supportsVision: false, supportsTools: true, supportsReasoningEffort: false, isFree: true, pricingTier: 'free' },
                      { id: 'opencode/grok-code', label: 'OpenCode Grok Code (Free)', contextWindow: 200_000, supportsVision: false, supportsTools: true, supportsReasoningEffort: false, isFree: true, pricingTier: 'free' },
                    ] : []),
                  );
                  const isCustomSelected =
                    useCustomEditModel ||
                    (Boolean(model) &&
                      formModelOptions.length > 0 &&
                      !formModelOptions.some((m) => m.id.toLowerCase() === model.toLowerCase()));
                  return (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="space-y-1">
                          <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {kind === 'fireworks_api'
                              ? 'BASE URL (e.g. https://api.fireworks.ai/inference/v1)'
                              : kind === 'openrouter_api'
                                ? 'BASE URL (e.g. https://openrouter.ai/api/v1)'
                                : 'BASE URL'}
                          </span>
                          <input
                            value={baseUrl}
                            onChange={(e) => setBaseUrl(e.target.value)}
                            className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            DEFAULT MODEL
                          </span>
                          {formModelOptions.length > 0 ? (
                            <select
                              aria-label="Default Model"
                              value={isCustomSelected ? '__custom__' : model || formModelOptions[0]?.id || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === '__custom__') {
                                  setUseCustomEditModel(true);
                                } else {
                                  setUseCustomEditModel(false);
                                  setModel(val);
                                }
                              }}
                              className="w-full px-2 py-1.5 border outline-none font-mono-tech text-[11px]"
                              style={{
                                backgroundColor: 'var(--bg-input)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {formModelOptions.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {formatModelOptionLabel(m)}
                                </option>
                              ))}
                              <option value="__custom__">Custom model ID...</option>
                            </select>
                          ) : (
                            <input
                              value={model}
                              onChange={(e) => setModel(e.target.value)}
                              className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                              style={{
                                backgroundColor: 'var(--bg-input)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                              }}
                            />
                          )}
                        </label>
                      </div>
                      {formModelOptions.length > 0 && isCustomSelected && (
                        <label className="block space-y-1">
                          <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            CUSTOM MODEL ID
                          </span>
                          <input
                            value={model}
                            onChange={(e) => setModel(e.target.value)}
                            placeholder={
                              kind === 'fireworks_api'
                                ? 'accounts/<account>/models/<model-id>'
                                : kind === 'openrouter_api'
                                  ? 'openrouter/auto or anthropic/claude-sonnet-5.5'
                                  : 'Enter official model ID...'
                            }
                            className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          />
                        </label>
                      )}
                    </div>
                  );
                })()}

              {(kind === 'google_acp' || kind === 'claude_cli' || kind === 'codex_cli' || kind === 'grok_cli') &&
                (() => {
                  const editingProv = editingId ? providers.find((p) => p.id === editingId) : null;
                  const matchingFam = families.find((f) => f.cliKind === kind);
                  const formModelOptions = getProviderModelOptions(
                    editingProv?.kind === kind ? editingProv : null,
                    matchingFam?.defaultModels ?? [],
                  );
                  const isCustomSelected =
                    useCustomEditModel ||
                    (Boolean(model) &&
                      formModelOptions.length > 0 &&
                      !formModelOptions.some((m) => m.id.toLowerCase() === model.toLowerCase()));
                  return (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="space-y-1">
                          <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            CLI COMMAND
                          </span>
                          <input
                            value={command}
                            onChange={(e) => setCommand(e.target.value)}
                            className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            DEFAULT MODEL
                          </span>
                          {formModelOptions.length > 0 ? (
                            <select
                              aria-label="Default Model"
                              value={isCustomSelected ? '__custom__' : model || formModelOptions[0]?.id || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === '__custom__') {
                                  setUseCustomEditModel(true);
                                } else {
                                  setUseCustomEditModel(false);
                                  setModel(val);
                                }
                              }}
                              className="w-full px-2 py-1.5 border outline-none font-mono-tech text-[11px]"
                              style={{
                                backgroundColor: 'var(--bg-input)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {formModelOptions.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {formatModelOptionLabel(m)}
                                </option>
                              ))}
                              <option value="__custom__">Custom model ID...</option>
                            </select>
                          ) : (
                            <input
                              value={model}
                              onChange={(e) => setModel(e.target.value)}
                              className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                              style={{
                                backgroundColor: 'var(--bg-input)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                              }}
                            />
                          )}
                        </label>
                      </div>
                      {formModelOptions.length > 0 && isCustomSelected && (
                        <label className="block space-y-1">
                          <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            CUSTOM MODEL ID
                          </span>
                          <input
                            value={model}
                            onChange={(e) => setModel(e.target.value)}
                            placeholder="Enter official model ID..."
                            className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          />
                        </label>
                      )}
                      <label className="block space-y-1">
                        <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          EXTRA ARGS
                        </span>
                        <input
                          value={argsText}
                          onChange={(e) => setArgsText(e.target.value)}
                          className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </label>
                    </div>
                  );
                })()}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    CONCURRENCY / GPU SLOTS
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={64}
                    value={maxSlots}
                    onChange={(e) => setMaxSlots(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
                <label className="flex items-center gap-2 cursor-pointer pt-4">
                  <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-primary)' }}>
                    ENABLED
                  </span>
                </label>
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  onClick={() => {
                    setAddingCustom(false);
                    setEditingId(null);
                  }}
                  className="px-3 py-1.5 border font-mono-tech text-[10px] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  CANCEL
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-bg-strong)',
                    borderColor: 'var(--border-focus)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  SAVE PROVIDER
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
