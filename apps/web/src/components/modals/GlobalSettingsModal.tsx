import { useEffect, useRef, useState } from 'react';
import {
  APPROVAL_TIER_METADATA,
  GlobalSettingsSchema,
  resolveApprovalModeWithSource,
  type AgentCompactionStatus,
  type AgentRecord,
  type AvatarMotion,
  type BackgroundAssetRecord,
  type BackgroundFit,
  type BackgroundSource,
  type BaseTheme,
  type ChatDensity,
  type ComposioStatusSnapshot,
  type ContainerEngineHealthStatus,
  type DesktopContainerState,
  type DesktopImageBuildStatus,
  type DiskUsageBreakdown,
  type EffectiveApprovalMode,
  type GlobalSettings,
  type GlobalSettingsSection,
  type MemoryCapBehavior,
  type NetworkPolicyMode,
  type PreferredOciEngine,
  type ProviderRecord,
  type RemoteAccessSettings,
  type SandboxProviderSummary,
  type SandboxRegistrySnapshot,
  type SkillLearningMode,
} from '@command-center/shared';
import {
  Bell,
  Brain,
  Check,
  Copy,
  Database,
  Download,
  HardDrive,
  Lock,
  Monitor,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import { api, buildAuthenticatedAssetUrl, clearAuthToken, setAuthToken } from '../../lib/api.js';
import { ACCENT_PRESETS, BACKGROUND_PRESETS, applyAppearanceSettings } from '../../lib/themeEngine.js';
import {
  ApprovalPolicyMatrixTable,
  ApprovalSourceBadge,
  ApprovalTierDiffPreview,
} from '../console/ApprovalPolicyMatrixPanel.js';
import { MobilePairingCard } from './MobilePairingCard.js';

export type SettingsTabId = GlobalSettingsSection;

interface GlobalSettingsModalProps {
  open: boolean;
  initialTab?: SettingsTabId;
  settings: GlobalSettings;
  backgrounds: BackgroundAssetRecord[];
  compactionStatus: AgentCompactionStatus[];
  agents: AgentRecord[];
  providers: ProviderRecord[];
  desktopImageBuild?: DesktopImageBuildStatus | null;
  onClose: () => void;
  onSettingsSaved: (settings: GlobalSettings, compactionStatus: AgentCompactionStatus[]) => void;
  onBackgroundsChanged: (backgrounds: BackgroundAssetRecord[]) => void;
  onOpenProviders: () => void;
  onOpenComposio?: () => void;
  onOpenVault: () => void;
  onOpenStandingApprovals: () => void;
  onEditAgent: (agent: AgentRecord) => void;
}

const TAB_ITEMS: Array<{ id: SettingsTabId; label: string; icon: React.ReactNode }> = [
  { id: 'appearance', label: 'Appearance', icon: <Palette className="w-3.5 h-3.5" /> },
  { id: 'contextMemory', label: 'Context & Memory', icon: <Brain className="w-3.5 h-3.5" /> },
  { id: 'providers', label: 'Providers & Local', icon: <Server className="w-3.5 h-3.5" /> },
  { id: 'skills', label: 'Skills & Learning', icon: <Sparkles className="w-3.5 h-3.5" /> },
  { id: 'security', label: 'Vault & Security', icon: <Shield className="w-3.5 h-3.5" /> },
  { id: 'notificationsBackup', label: 'Alerts & Backups', icon: <Bell className="w-3.5 h-3.5" /> },
  { id: 'desktopEnvironments', label: 'Environments', icon: <Monitor className="w-3.5 h-3.5" /> },
  { id: 'advanced', label: 'Advanced', icon: <Sliders className="w-3.5 h-3.5" /> },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result ?? '');
      const i = s.indexOf(',');
      resolve(i >= 0 ? s.slice(i + 1) : s);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

function toSafeAssetUrl(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/\\')) return undefined;
  if (!trimmed.startsWith('/') && !/^https?:\/\//i.test(trimmed)) {
    return undefined;
  }
  try {
    const baseOrigin =
      typeof window !== 'undefined' &&
      window.location?.origin &&
      window.location.origin !== 'null'
        ? window.location.origin
        : 'http://127.0.0.1';
    const parsed = new URL(trimmed, baseOrigin);
    const protocol =
      parsed.protocol === 'https:'
        ? 'https:'
        : parsed.protocol === 'http:'
          ? 'http:'
          : null;
    if (!protocol || parsed.username || parsed.password) return undefined;
    const host = parsed.host;
    if (!host) return undefined;
    if (/["'&<>\\]/.test(host)) return undefined;
    const safePath = parsed.pathname
      .split('/')
      .map((seg) => {
        try {
          return encodeURIComponent(decodeURIComponent(seg));
        } catch {
          return encodeURIComponent(seg);
        }
      })
      .join('/');
    if (!safePath.startsWith('/') || safePath.startsWith('//')) {
      return undefined;
    }
    const queryParts: string[] = [];
    parsed.searchParams.forEach((value, key) => {
      queryParts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
    });
    const query = queryParts.length > 0 ? `?${queryParts.join('&')}` : '';
    if (trimmed.startsWith('/')) {
      return parsed.origin === baseOrigin ? `${safePath}${query}` : undefined;
    }
    return `${protocol}//${host}${safePath}${query}`;
  } catch {
    return undefined;
  }
}

export function GlobalSettingsModal({
  open,
  initialTab = 'appearance',
  settings,
  backgrounds,
  compactionStatus,
  agents,
  providers,
  desktopImageBuild,
  onClose,
  onSettingsSaved,
  onBackgroundsChanged,
  onOpenProviders,
  onOpenComposio,
  onOpenVault,
  onOpenStandingApprovals,
  onEditAgent,
}: GlobalSettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [draft, setDraft] = useState<GlobalSettings>(settings);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingBg, setUploadingBg] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [diskUsage, setDiskUsage] = useState<DiskUsageBreakdown | null>(null);
  const [remoteAccess, setRemoteAccess] = useState<RemoteAccessSettings | null>(null);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [restartingApp, setRestartingApp] = useState(false);
  const [remoteGeneratedToken, setRemoteGeneratedToken] = useState<string | null>(null);
  const [engineHealth, setEngineHealth] = useState<ContainerEngineHealthStatus | null>(null);
  const [sandboxSnapshot, setSandboxSnapshot] = useState<SandboxRegistrySnapshot | null>(null);
  const [desktopsList, setDesktopsList] = useState<DesktopContainerState[]>([]);
  const [imageBuild, setImageBuild] = useState<DesktopImageBuildStatus | null>(null);
  const [stoppingDesktops, setStoppingDesktops] = useState(false);
  const [installingPodman, setInstallingPodman] = useState(false);
  const [startingEngineId, setStartingEngineId] = useState<string | null>(null);
  const [recheckingEnv, setRecheckingEnv] = useState(false);
  const [composioStatus, setComposioStatus] = useState<ComposioStatusSnapshot | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [contrastWarning, setContrastWarning] = useState<string | null>(null);
  const [spellCheckLangs, setSpellCheckLangs] = useState<string[]>([]);
  const bgFileRef = useRef<HTMLInputElement>(null);
  const importFileRef = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setDraft(settings);
    setDirty(false);
    setError(null);
    setNotice(null);
    setRemoteGeneratedToken(null);
    void api.getDiskUsage().then(setDiskUsage).catch(() => {});
    void api.getRemoteAccess().then(setRemoteAccess).catch(() => {});
    void api.getContainerEngineHealth().then(setEngineHealth).catch(() => {});
    void api.getSandboxProviders().then(setSandboxSnapshot).catch(() => {});
    void api.listDesktops().then(setDesktopsList).catch(() => {});
    void api.getDesktopImageStatus().then(setImageBuild).catch(() => {});
    void api.getComposioStatus(false).then(setComposioStatus).catch(() => setComposioStatus(null));
    void window.commandCenterDesktop?.getSpellCheckLanguages?.().then((langs) => {
      if (Array.isArray(langs)) setSpellCheckLangs(langs);
    }).catch(() => {});
    let cancelled = false;
    void api
      .getGlobalSettings()
      .then((res) => {
        if (cancelled) return;
        onBackgroundsChanged(res.backgrounds);
        if (!dirtyRef.current) {
          setDraft(res.settings);
          onSettingsSaved(res.settings, res.compactionStatus);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab]);

  // Sync live SSE desktop image build updates into local state
  useEffect(() => {
    if (desktopImageBuild) {
      setImageBuild(desktopImageBuild);
    }
  }, [desktopImageBuild]);

  // Poll build status while actively building in case SSE misses a frame
  useEffect(() => {
    if (!open || !imageBuild?.running) return;
    const t = setInterval(() => {
      void api
        .getDesktopImageStatus()
        .then((st) => {
          setImageBuild(st);
          if (!st.running) {
            void api.getContainerEngineHealth().then(setEngineHealth).catch(() => {});
            void api.getSandboxProviders().then(setSandboxSnapshot).catch(() => {});
          }
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(t);
  }, [open, imageBuild?.running]);

  // Sync incoming external settings updates when there are no unsaved edits
  useEffect(() => {
    if (!open || dirtyRef.current) return;
    setDraft(settings);
  }, [open, settings]);

  // Live instant preview whenever draft.appearance changes while modal is open
  useEffect(() => {
    if (!open) return;
    const res = applyAppearanceSettings(draft.appearance);
    setContrastWarning(
      res.accentAdjusted
        ? `Accent adjusted automatically for readable contrast (${res.accentRatio.toFixed(1)}:1).`
        : null,
    );
  }, [open, draft.appearance]);

  // Escape closes & reverts unsaved live preview
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        applyAppearanceSettings(settings.appearance);
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, settings.appearance, onClose]);

  if (!open) return null;

  const updateSection = <K extends GlobalSettingsSection>(
    section: K,
    patch: Partial<GlobalSettings[K]>,
  ) => {
    setDraft((prev) => ({
      ...prev,
      [section]: { ...prev[section], ...patch },
    }));
    setDirty(true);
    setNotice(null);
  };

  const handleClose = () => {
    applyAppearanceSettings(settings.appearance);
    onClose();
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    setRemoteGeneratedToken(null);
    try {
      const res = await api.patchGlobalSettings({
        appearance: draft.appearance,
        contextMemory: draft.contextMemory,
        providers: draft.providers,
        skills: draft.skills,
        security: draft.security,
        notificationsBackup: draft.notificationsBackup,
        desktopEnvironments: draft.desktopEnvironments,
        advanced: draft.advanced,
      });
      setDraft(res.settings);
      setDirty(false);
      onSettingsSaved(res.settings, res.compactionStatus);
      setNotice('Settings saved and broadcast live to all connected tabs.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const refreshEnvironmentState = async () => {
    setRecheckingEnv(true);
    try {
      await Promise.all([
        api.getSandboxProviders().then(setSandboxSnapshot).catch(() => {}),
        api.getContainerEngineHealth().then(setEngineHealth).catch(() => {}),
        api.listDesktops().then(setDesktopsList).catch(() => {}),
      ]);
    } finally {
      setRecheckingEnv(false);
    }
  };

  const handleStartEngine = async (providerId?: 'oci-podman' | 'oci-containerd') => {
    if (startingEngineId) return;
    setStartingEngineId(providerId ?? 'auto');
    setError(null);
    setNotice('Starting / recovering container engine (this may take 10–45s on Windows)...');
    try {
      const r = await api.startContainerEngine({
        providerId,
        waitForReady: true,
        timeoutMs: 60_000,
      });
      if (r.sandboxSnapshot) {
        setSandboxSnapshot(r.sandboxSnapshot);
      }
      if (r.health) {
        setEngineHealth(r.health);
      }
      if (r.sandboxSnapshot && r.health) {
        void api.listDesktops().then(setDesktopsList).catch(() => {});
      } else {
        await refreshEnvironmentState();
      }
      if (r.ok && r.ready) {
        setNotice(r.message ?? 'Container engine is online and ready.');
        setError(null);
      } else {
        setError(r.error ?? r.message ?? 'Failed to start container engine.');
        setNotice(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setNotice(null);
    } finally {
      setStartingEngineId(null);
    }
  };

  const handleResetSection = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    setRemoteGeneratedToken(null);
    try {
      const res = await api.resetGlobalSettings(activeTab);
      setDraft(res.settings);
      setDirty(false);
      onSettingsSaved(res.settings, res.compactionStatus);
      setNotice(`Reset "${TAB_ITEMS.find((t) => t.id === activeTab)?.label ?? activeTab}" section to defaults.`);
      if (activeTab === 'desktopEnvironments') {
        void refreshEnvironmentState();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleUploadBg = async (file: File) => {
    setUploadingBg(true);
    setError(null);
    try {
      const dataBase64 = await fileToBase64(file);
      const asset = await api.uploadBackground({
        filename: file.name,
        mimeType: file.type || 'image/png',
        dataBase64,
      });
      onBackgroundsChanged([asset, ...backgrounds]);
      updateSection('appearance', {
        backgroundSource: 'image',
        backgroundImageId: asset.id,
      });
      setNotice(`Uploaded wallpaper "${asset.filename}". Click Save Settings to persist.`);
      void api.getDiskUsage().then(setDiskUsage).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingBg(false);
    }
  };

  const handleDeleteBg = async (id: string) => {
    setError(null);
    try {
      await api.deleteBackground(id);
      const remaining = backgrounds.filter((b) => b.id !== id);
      onBackgroundsChanged(remaining);
      if (draft.appearance.backgroundImageId === id) {
        updateSection('appearance', { backgroundImageId: null, backgroundSource: 'none' });
      }
      void api.getDiskUsage().then(setDiskUsage).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBackupNow = async () => {
    setBackingUp(true);
    setError(null);
    try {
      const res = await api.runBackupNow();
      setDraft((prev) => ({
        ...prev,
        notificationsBackup: {
          ...prev.notificationsBackup,
          lastBackupAt: res.createdAt,
          lastBackupPath: res.backupPath,
        },
      }));
      setNotice(`Online backup created (${formatBytes(res.sizeBytes)}): ${res.backupPath}`);
      void api.getDiskUsage().then(setDiskUsage).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBackingUp(false);
    }
  };

  const handleExport = async () => {
    try {
      const payload = await api.exportGlobalSettings();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `command-center-settings-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice('Exported non-secret settings JSON.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImport = async (file: File) => {
    setError(null);
    try {
      const raw = JSON.parse(await file.text()) as { settings?: unknown };
      const parsed = GlobalSettingsSchema.parse(raw.settings ?? raw);
      const res = await api.importGlobalSettings(parsed);
      setDraft(res.settings);
      setDirty(false);
      onSettingsSaved(res.settings, res.compactionStatus);
      setNotice('Imported settings JSON and applied live.');
    } catch (err) {
      setError(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const inheritCount = compactionStatus.filter((c) => c.mode === 'inherit').length;
  const customAgents = compactionStatus.filter((c) => c.mode === 'custom');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Global Settings"
        data-testid="global-settings-modal"
        className="w-full max-w-5xl h-[90vh] sm:h-[86vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        {/* Top Bar */}
        <div
          className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3 flex-wrap"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)', boxShadow: 'var(--highlight-top)' }}
            >
              <Sliders className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
                  Settings
                </h2>
                {dirty && (
                  <span
                    data-testid="unsaved-changes-badge"
                    className="rounded-full text-[10px] font-medium px-2 py-0.5 border"
                    style={{
                      borderColor: 'var(--status-warning-border)',
                      backgroundColor: 'var(--status-warning-bg)',
                      color: 'var(--status-warning-text)',
                    }}
                  >
                    Unsaved changes
                  </span>
                )}
              </div>
              <p className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                Appearance, context &amp; memory, providers, security, environments, and backups
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleResetSection()}
              className="h-7 inline-flex items-center gap-1.5 px-2.5 border rounded-md text-[12px] font-medium cursor-pointer cc-hover-surface disabled:opacity-40"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
            >
              <RotateCcw className="w-3 h-3" />
              <span className="hidden sm:inline">Reset section</span>
            </button>
            <button
              type="button"
              disabled={saving || !dirty}
              onClick={() => void handleSave()}
              data-testid="save-settings-btn"
              className="h-7 inline-flex items-center gap-1.5 px-3 rounded-md text-[12px] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#090a0d',
              }}
            >
              <Save className="w-3 h-3" />
              {saving ? 'Saving…' : 'Save changes'}
            </button>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close Global Settings"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Tab Rail (desktop) / Top Strip (mobile) */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          <nav
            aria-label="Settings sections"
            className="shrink-0 flex md:flex-col overflow-x-auto md:overflow-y-auto md:w-52 border-b md:border-b-0 md:border-r p-2.5 gap-0.5 cc-no-scrollbar"
            style={{ backgroundColor: 'var(--bg-base)', borderColor: 'var(--border-subtle)' }}
          >
            {TAB_ITEMS.map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left text-[12.5px] font-medium whitespace-nowrap cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-bg)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Content Pane */}
          <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4 text-xs">
            {error && (
              <div
                className="p-2.5 border control-radius text-xs"
                style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
              >
                {error}
              </div>
            )}
            {notice && (
              <div
                className="p-2.5 border control-radius font-mono-tech text-[11px] flex items-center gap-1.5"
                style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}
              >
                <Check className="w-3.5 h-3.5 shrink-0" />
                <span>{notice}</span>
              </div>
            )}

            {/* ── TAB 1: APPEARANCE ──────────────────────────────────── */}
            {activeTab === 'appearance' && (
              <div className="space-y-5">
                <section className="space-y-2.5">
                  <h3 className="font-mono-tech text-[11px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                    BASE THEME &amp; ACCENT PRESETS
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {(['dark', 'light', 'system', 'high-contrast'] as BaseTheme[]).map((mode) => {
                      const active = draft.appearance.baseTheme === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => updateSection('appearance', { baseTheme: mode })}
                          className="px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] uppercase cursor-pointer"
                          style={{
                            backgroundColor: active ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                            borderColor: active ? 'var(--border-focus)' : 'var(--border-subtle)',
                            color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                          }}
                        >
                          {mode}
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 pt-1">
                    {ACCENT_PRESETS.map((p) => {
                      const active = draft.appearance.accentPreset === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() =>
                            updateSection('appearance', {
                              accentPreset: p.id,
                              accentColor: p.accentColor,
                              surfaceTint: p.surfaceTint,
                              userBubbleColor: p.userBubbleColor,
                              agentBubbleColor: p.agentBubbleColor,
                            })
                          }
                          className="flex items-center gap-2 px-2.5 py-2 border control-radius cursor-pointer"
                          style={{
                            backgroundColor: active ? 'var(--accent-bg)' : 'var(--bg-elevated)',
                            borderColor: active ? p.accentColor : 'var(--border-subtle)',
                          }}
                        >
                          <span className="w-3.5 h-3.5 rounded-full shrink-0 border border-white/20" style={{ backgroundColor: p.accentColor }} />
                          <span className="text-[11px] truncate" style={{ color: 'var(--text-primary)' }}>{p.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    {(
                      [
                        { key: 'accentColor', label: 'Primary Accent Color' },
                        { key: 'surfaceTint', label: 'Sidebar / Surface Tint' },
                        { key: 'userBubbleColor', label: 'User Chat Bubble Accent' },
                        { key: 'agentBubbleColor', label: 'Agent Chat Bubble Accent' },
                      ] as const
                    ).map((item) => (
                      <label key={item.key} className="flex items-center justify-between gap-2 p-2.5 border control-radius" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                        <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{item.label}</span>
                        <span className="flex items-center gap-1.5">
                          <input
                            type="color"
                            aria-label={`${item.label} picker`}
                            value={draft.appearance[item.key]}
                            onChange={(e) => updateSection('appearance', { [item.key]: e.target.value, accentPreset: 'custom' })}
                            className="w-7 h-7 p-0 border-0 bg-transparent cursor-pointer"
                          />
                          <input
                            type="text"
                            aria-label={`${item.label} hex`}
                            value={draft.appearance[item.key]}
                            onChange={(e) => {
                              const v = e.target.value;
                              if (/^#[0-9a-fA-F]{6}$/.test(v)) {
                                updateSection('appearance', { [item.key]: v, accentPreset: 'custom' });
                              } else {
                                setDraft((prev) => ({ ...prev, appearance: { ...prev.appearance, [item.key]: v } }));
                              }
                            }}
                            className="w-20 px-1.5 py-1 border font-mono-tech text-[10.5px] outline-none"
                            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          />
                        </span>
                      </label>
                    ))}
                  </div>
                  {contrastWarning && (
                    <div className="font-mono-tech text-[10px]" style={{ color: 'var(--accent-primary)' }}>
                      ℹ {contrastWarning}
                    </div>
                  )}
                </section>

                <section className="space-y-3 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <h3 className="font-mono-tech text-[11px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                    CUSTOM BACKGROUNDS &amp; WALLPAPERS
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        { id: 'none', label: 'None' },
                        { id: 'preset', label: 'Built-in Presets' },
                        { id: 'image', label: 'Custom Image' },
                        { id: 'html', label: 'Sandboxed HTML' },
                      ] as Array<{ id: BackgroundSource; label: string }>
                    ).map((src) => {
                      const active = draft.appearance.backgroundSource === src.id;
                      return (
                        <button
                          key={src.id}
                          type="button"
                          onClick={() => updateSection('appearance', { backgroundSource: src.id })}
                          className="px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] cursor-pointer"
                          style={{
                            backgroundColor: active ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                            borderColor: active ? 'var(--border-focus)' : 'var(--border-subtle)',
                            color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                          }}
                        >
                          {src.label}
                        </button>
                      );
                    })}
                  </div>

                  {draft.appearance.backgroundSource === 'preset' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 md:grid-cols-5 gap-2">
                      {BACKGROUND_PRESETS.map((p) => {
                        const active = draft.appearance.backgroundPresetId === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => updateSection('appearance', { backgroundPresetId: p.id })}
                            className="text-left border control-radius overflow-hidden cursor-pointer"
                            style={{ borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)' }}
                          >
                            <div className={`h-14 w-full ${p.className}`} />
                            <div className="p-2" style={{ backgroundColor: 'var(--bg-elevated)' }}>
                              <div className="text-[11px] font-semibold" style={{ color: 'var(--text-primary)' }}>{p.label}</div>
                              <div className="text-[9.5px] truncate" style={{ color: 'var(--text-muted)' }}>{p.description}</div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {draft.appearance.backgroundSource === 'image' && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2">
                        <input
                          ref={bgFileRef}
                          type="file"
                          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                          className="hidden"
                          data-testid="bg-upload-input"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadBg(f);
                            e.target.value = '';
                          }}
                        />
                        <button
                          type="button"
                          disabled={uploadingBg}
                          onClick={() => bgFileRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer"
                          style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                        >
                          <Upload className="w-3.5 h-3.5" />
                          {uploadingBg ? 'UPLOADING...' : 'UPLOAD WALLPAPER (.PNG / .JPG / .WEBP)'}
                        </button>
                      </div>

                      {backgrounds.length === 0 ? (
                        <div className="p-4 border text-center font-mono-tech text-[10.5px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                          No wallpapers uploaded yet. Images stay strictly local in <code>data/backgrounds/</code>.
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          {backgrounds.map((bg) => {
                            const active = draft.appearance.backgroundImageId === bg.id;
                            return (
                              <div
                                key={bg.id}
                                className="border control-radius overflow-hidden group relative"
                                style={{ borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)' }}
                              >
                                <button
                                  type="button"
                                  onClick={() => updateSection('appearance', { backgroundImageId: bg.id, backgroundSource: 'image' })}
                                  className="block w-full text-left cursor-pointer"
                                >
                                  <img
                                    src={toSafeAssetUrl(
                                      buildAuthenticatedAssetUrl(
                                        `/api/settings/backgrounds/${encodeURIComponent(bg.id)}/content`,
                                      ),
                                    )}
                                    alt={bg.filename}
                                    className="w-full h-20 object-cover block"
                                  />
                                  <div className="px-2 py-1 truncate font-mono-tech text-[9.5px]" style={{ backgroundColor: 'var(--bg-elevated)', color: active ? 'var(--accent-primary)' : 'var(--text-secondary)' }}>
                                    {bg.filename}
                                  </div>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteBg(bg.id)}
                                  title={`Delete ${bg.filename}`}
                                  aria-label={`Delete ${bg.filename}`}
                                  className="absolute top-1 right-1 p-1 bg-black/70 border border-white/20 cursor-pointer"
                                  style={{ color: 'var(--status-danger)' }}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {draft.appearance.backgroundSource === 'html' && (
                    <div className="space-y-1.5">
                      <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                        Rendered inside a strict sandboxed iframe (<code>sandbox=&quot;&quot;</code> — no scripts, CSS animations/SVG only).
                      </div>
                      <textarea
                        rows={5}
                        value={draft.appearance.backgroundHtml}
                        onChange={(e) => updateSection('appearance', { backgroundHtml: e.target.value })}
                        placeholder="<div style='width:100%;height:100%;background:radial-gradient(circle at 20% 20%, rgba(96,165,250,0.18), transparent 60%);'></div>"
                        className="w-full p-2.5 border font-mono-tech text-[11px] outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </div>
                  )}

                  {draft.appearance.backgroundSource !== 'none' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 border control-radius" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                      <label className="space-y-1">
                        <div className="flex justify-between font-mono-tech text-[10px]">
                          <span style={{ color: 'var(--text-muted)' }}>DIM / SCRIM OPACITY</span>
                          <span style={{ color: 'var(--accent-primary)' }}>{draft.appearance.dimOpacity}%</span>
                        </div>
                        <input
                          type="range"
                          aria-label="Dim Opacity"
                          min={0}
                          max={90}
                          value={draft.appearance.dimOpacity}
                          onChange={(e) => updateSection('appearance', { dimOpacity: Number(e.target.value) })}
                          className="w-full"
                        />
                      </label>
                      <label className="space-y-1">
                        <div className="flex justify-between font-mono-tech text-[10px]">
                          <span style={{ color: 'var(--text-muted)' }}>BACKGROUND BLUR</span>
                          <span style={{ color: 'var(--accent-primary)' }}>{draft.appearance.blurPx}px</span>
                        </div>
                        <input
                          type="range"
                          aria-label="Background Blur"
                          min={0}
                          max={24}
                          value={draft.appearance.blurPx}
                          onChange={(e) => updateSection('appearance', { blurPx: Number(e.target.value) })}
                          className="w-full"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>FIT MODE</span>
                        <select
                          aria-label="Background Fit Mode"
                          value={draft.appearance.fitMode}
                          onChange={(e) => updateSection('appearance', { fitMode: e.target.value as BackgroundFit })}
                          className="w-full px-2 py-1.5 border outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        >
                          <option value="cover">Cover</option>
                          <option value="contain">Contain</option>
                          <option value="tile">Tile</option>
                        </select>
                      </label>
                      <label className="space-y-1">
                        <div className="flex justify-between font-mono-tech text-[10px]">
                          <span style={{ color: 'var(--text-muted)' }}>CHAT BOX OPACITY</span>
                          <span style={{ color: 'var(--accent-primary)' }}>
                            {draft.appearance.chatBubbleOpacity ?? 72}%
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label="Chat Box Opacity"
                          min={0}
                          max={100}
                          value={draft.appearance.chatBubbleOpacity ?? 72}
                          onChange={(e) =>
                            updateSection('appearance', { chatBubbleOpacity: Number(e.target.value) })
                          }
                          className="w-full"
                        />
                        {(draft.appearance.chatBubbleOpacity ?? 72) < 35 && (
                          <div className="text-[10px]" style={{ color: 'var(--status-warning-text)' }}>
                            Low opacity: subtle text shadow enabled for readability.
                          </div>
                        )}
                      </label>
                      <label className="space-y-1">
                        <div className="flex justify-between font-mono-tech text-[10px]">
                          <span style={{ color: 'var(--text-muted)' }}>CHAT BOX GLASS BLUR</span>
                          <span style={{ color: 'var(--accent-primary)' }}>
                            {draft.appearance.chatBubbleBlurPx ?? 4}px
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label="Chat Box Glass Blur"
                          min={0}
                          max={20}
                          value={draft.appearance.chatBubbleBlurPx ?? 4}
                          onChange={(e) =>
                            updateSection('appearance', { chatBubbleBlurPx: Number(e.target.value) })
                          }
                          className="w-full"
                        />
                      </label>
                      <label className="space-y-1">
                        <div className="flex justify-between font-mono-tech text-[10px]">
                          <span style={{ color: 'var(--text-muted)' }}>READABILITY SHIELD OPACITY</span>
                          <span style={{ color: 'var(--accent-primary)' }}>
                            {draft.appearance.chatReadabilityShield
                              ? `${draft.appearance.chatShieldOpacity ?? 55}%`
                              : '0% (Off)'}
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label="Readability Shield Opacity"
                          min={0}
                          max={90}
                          value={
                            draft.appearance.chatReadabilityShield
                              ? (draft.appearance.chatShieldOpacity ?? 55)
                              : 0
                          }
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            updateSection('appearance', {
                              chatShieldOpacity: val,
                              chatReadabilityShield: val > 0,
                            });
                          }}
                          className="w-full"
                        />
                      </label>
                      <label className="space-y-1">
                        <div className="flex justify-between font-mono-tech text-[10px]">
                          <span style={{ color: 'var(--text-muted)' }}>PANEL / CHROME OPACITY</span>
                          <span style={{ color: 'var(--accent-primary)' }}>
                            {draft.appearance.surfaceOpacity ?? 88}%
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label="Panel Opacity"
                          min={40}
                          max={100}
                          value={draft.appearance.surfaceOpacity ?? 88}
                          onChange={(e) =>
                            updateSection('appearance', { surfaceOpacity: Number(e.target.value) })
                          }
                          className="w-full"
                        />
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer pt-2 sm:col-span-2">
                        <input
                          type="checkbox"
                          checked={draft.appearance.chatReadabilityShield}
                          onChange={(e) =>
                            updateSection('appearance', {
                              chatReadabilityShield: e.target.checked,
                              chatShieldOpacity:
                                e.target.checked && (draft.appearance.chatShieldOpacity ?? 55) === 0
                                  ? 55
                                  : draft.appearance.chatShieldOpacity,
                            })
                          }
                        />
                        <span className="text-[11px]" style={{ color: 'var(--text-primary)' }}>
                          Center Chat Readability Shield (0% = completely off)
                        </span>
                      </label>
                    </div>
                  )}
                </section>

                <section className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>AVATAR MOTION</span>
                    <select
                      aria-label="Avatar Motion"
                      value={draft.appearance.avatarMotion}
                      onChange={(e) => updateSection('appearance', { avatarMotion: e.target.value as AvatarMotion })}
                      className="w-full px-2 py-1.5 border outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="full">Full (animated when working)</option>
                      <option value="subtle">Subtle (slower gentle motion)</option>
                      <option value="static">Static (no motion)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>CHAT DENSITY</span>
                    <select
                      aria-label="Chat Density"
                      value={draft.appearance.chatDensity}
                      onChange={(e) => updateSection('appearance', { chatDensity: e.target.value as ChatDensity })}
                      className="w-full px-2 py-1.5 border outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="comfortable">Comfortable</option>
                      <option value="compact">Compact</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>ACTIVITY DISPLAY MODE</span>
                    <select
                      aria-label="Activity Display Mode"
                      data-testid="settings-activity-display-mode"
                      value={draft.appearance.verboseActivityMode ? 'verbose' : 'standard'}
                      onChange={(e) => updateSection('appearance', { verboseActivityMode: e.target.value === 'verbose' })}
                      className="w-full px-2 py-1.5 border outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="standard">Standard (compact collapsed)</option>
                      <option value="verbose">Verbose (auto-expand details)</option>
                    </select>
                  </label>
                </section>

                <section className="space-y-3 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-mono-tech text-[11px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                      DISPLAY &amp; TEXT SCALING
                    </h3>
                    <button
                      type="button"
                      data-testid="settings-reset-scale"
                      onClick={() => updateSection('appearance', { uiScale: 100, textScale: 100 })}
                      className="font-mono-tech text-[10px] px-2 py-0.5 border hover:opacity-85 cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      RESET 100%
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="space-y-1.5">
                      <div className="flex items-center justify-between font-mono-tech text-[10px]">
                        <span style={{ color: 'var(--text-muted)' }}>GLOBAL UI SCALE (CTRL +/-/0)</span>
                        <span style={{ color: 'var(--text-primary)' }}>{draft.appearance.uiScale ?? 100}%</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Global UI Scale"
                        data-testid="settings-ui-scale-slider"
                        min={80}
                        max={150}
                        step={5}
                        value={draft.appearance.uiScale ?? 100}
                        onChange={(e) => updateSection('appearance', { uiScale: Number(e.target.value) })}
                        className="w-full"
                      />
                    </label>
                    <label className="space-y-1.5">
                      <div className="flex items-center justify-between font-mono-tech text-[10px]">
                        <span style={{ color: 'var(--text-muted)' }}>CHAT &amp; MARKDOWN TEXT SCALE</span>
                        <span style={{ color: 'var(--text-primary)' }}>{draft.appearance.textScale ?? 100}%</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Text Scale"
                        data-testid="settings-text-scale-slider"
                        min={85}
                        max={150}
                        step={5}
                        value={draft.appearance.textScale ?? 100}
                        onChange={(e) => updateSection('appearance', { textScale: Number(e.target.value) })}
                        className="w-full"
                      />
                    </label>
                  </div>
                  <div
                    className="p-2.5 border text-[12px]"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--bg-panel)',
                      color: 'var(--text-secondary)',
                      fontSize: `calc(0.92rem * ${(draft.appearance.textScale ?? 100) / 100})`,
                    }}
                  >
                    Live preview: readable text, tables, and controls scale smoothly.
                  </div>
                </section>

                <section className="space-y-3 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-mono-tech text-[11px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                      SPELL CHECK (OFFLINE DICTIONARY)
                    </h3>
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                      Local only · Respects Privacy Strict
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid="settings-spellcheck-toggle"
                        checked={draft.appearance.spellCheckEnabled ?? true}
                        onChange={(e) => updateSection('appearance', { spellCheckEnabled: e.target.checked })}
                      />
                      <span className="text-[11.5px]" style={{ color: 'var(--text-primary)' }}>
                        Enable built-in spell check &amp; right-click suggestions
                      </span>
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        DICTIONARY LANGUAGE
                      </span>
                      <select
                        aria-label="Spell Check Language"
                        data-testid="settings-spellcheck-lang"
                        disabled={!(draft.appearance.spellCheckEnabled ?? true)}
                        value={(draft.appearance.spellCheckLanguages ?? [])[0] ?? ''}
                        onChange={(e) =>
                          updateSection('appearance', {
                            spellCheckLanguages: e.target.value ? [e.target.value] : [],
                          })
                        }
                        className="w-full px-2 py-1.5 border outline-none disabled:opacity-45"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <option value="">System Default Locale</option>
                        {(spellCheckLangs.length > 0
                          ? spellCheckLangs
                          : ['en-US', 'en-GB', 'es-ES', 'fr-FR', 'de-DE']
                        ).map((lang) => (
                          <option key={lang} value={lang}>
                            {lang}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </section>
              </div>
            )}

            {/* ── TAB 2: CONTEXT & MEMORY ────────────────────────────── */}
            {activeTab === 'contextMemory' && (
              <div className="space-y-5">
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h3 className="font-mono-tech text-[11px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                      GLOBAL AUTO-COMPACT DEFAULTS
                    </h3>
                    <span
                      data-testid="compaction-inherit-badge"
                      className="font-mono-tech text-[10px] px-2 py-0.5 border"
                      style={{ borderColor: 'var(--status-success-muted)', backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success)' }}
                    >
                      {inheritCount} Inherit Global · {customAgents.length} Custom Override
                    </span>
                  </div>

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.contextMemory.autoCompactEnabled}
                      onChange={(e) => updateSection('contextMemory', { autoCompactEnabled: e.target.checked })}
                    />
                    <span style={{ color: 'var(--text-primary)' }}>
                      Enable automatic context compaction (archives full transcript in SQLite)
                    </span>
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>THRESHOLD (%)</span>
                      <input
                        type="number"
                        min={15}
                        max={95}
                        value={draft.contextMemory.compactThresholdPercent}
                        onChange={(e) => updateSection('contextMemory', { compactThresholdPercent: Math.max(15, Math.min(95, Number(e.target.value) || 60)) })}
                        className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>EXPLICIT TOKENS (OPT)</span>
                      <input
                        type="number"
                        min={256}
                        placeholder="Auto from %"
                        value={draft.contextMemory.compactThresholdTokens ?? ''}
                        onChange={(e) =>
                          updateSection('contextMemory', {
                            compactThresholdTokens: e.target.value ? Math.max(256, Number(e.target.value)) : null,
                          })
                        }
                        className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>KEEP RECENT TURNS</span>
                      <input
                        type="number"
                        min={2}
                        max={50}
                        value={draft.contextMemory.keepRecentTurns}
                        onChange={(e) => updateSection('contextMemory', { keepRecentTurns: Math.max(2, Math.min(50, Number(e.target.value) || 8)) })}
                        className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                  </div>

                  {/* Token Efficiency & Semantic Compaction (#66) */}
                  <div className="p-3 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                    <div className="font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                      TOKEN EFFICIENCY &amp; SEMANTIC COMPACTION
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <label className="space-y-1">
                        <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>COMPACTION PRESET</span>
                        <select
                          value={draft.contextMemory.compactionPreset ?? 'balanced'}
                          onChange={(e) =>
                            updateSection('contextMemory', {
                              compactionPreset: e.target.value as 'balanced' | 'aggressive' | 'lossless',
                            })
                          }
                          className="w-full px-2 py-1.5 border font-mono-tech text-[10.5px] outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        >
                          <option value="balanced">Balanced (default)</option>
                          <option value="aggressive">Aggressive (low-token)</option>
                          <option value="lossless">Lossless (high-context)</option>
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>KEEP RECENT MAX TOKENS</span>
                        <input
                          type="number"
                          min={500}
                          max={200000}
                          step={500}
                          value={draft.contextMemory.keepRecentMaxTokens ?? 12000}
                          onChange={(e) =>
                            updateSection('contextMemory', {
                              keepRecentMaxTokens: Math.max(500, Math.min(200000, Number(e.target.value) || 12000)),
                            })
                          }
                          className="w-full px-2 py-1.5 border font-mono-tech text-[10.5px] outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>TOOL SCHEMA LOADING</span>
                        <select
                          value={draft.contextMemory.toolSchemaMode ?? 'lazy'}
                          onChange={(e) =>
                            updateSection('contextMemory', {
                              toolSchemaMode: e.target.value as 'lazy' | 'full',
                            })
                          }
                          className="w-full px-2 py-1.5 border font-mono-tech text-[10.5px] outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        >
                          <option value="lazy">Lazy / On-Demand (tool_search)</option>
                          <option value="full">Full (send all schemas every turn)</option>
                        </select>
                      </label>
                    </div>
                    <div className="flex flex-wrap gap-4 pt-0.5">
                      <label className="flex items-center gap-2 text-[11px] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.contextMemory.useLlmCompaction !== false}
                          onChange={(e) => updateSection('contextMemory', { useLlmCompaction: e.target.checked })}
                        />
                        <span style={{ color: 'var(--text-secondary)' }}>Use LLM semantic compaction (heuristic fallback offline)</span>
                      </label>
                      <label className="flex items-center gap-2 text-[11px] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.contextMemory.distillToCoreMemory !== false}
                          onChange={(e) => updateSection('contextMemory', { distillToCoreMemory: e.target.checked })}
                        />
                        <span style={{ color: 'var(--text-secondary)' }}>Distill durable facts into Core Memory before compacting</span>
                      </label>
                    </div>
                  </div>

                  {/* Per-provider defaults */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {(['cloud', 'local'] as const).map((grp) => {
                      const pd = draft.contextMemory.providerDefaults[grp];
                      return (
                        <div key={grp} className="p-3 border control-radius space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                          <label className="flex items-center justify-between cursor-pointer">
                            <span className="font-mono-tech text-[10.5px] font-semibold uppercase" style={{ color: 'var(--text-primary)' }}>
                              {grp === 'local' ? 'Local Servers Override' : 'Cloud Providers Override'}
                            </span>
                            <input
                              type="checkbox"
                              checked={pd.enabled}
                              onChange={(e) =>
                                updateSection('contextMemory', {
                                  providerDefaults: {
                                    ...draft.contextMemory.providerDefaults,
                                    [grp]: { ...pd, enabled: e.target.checked },
                                  },
                                })
                              }
                            />
                          </label>
                          <div className="grid grid-cols-2 gap-2">
                            <label className="space-y-0.5">
                              <span className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>THRESHOLD %</span>
                              <input
                                type="number"
                                min={15}
                                max={95}
                                disabled={!pd.enabled}
                                value={pd.compactThresholdPercent}
                                onChange={(e) =>
                                  updateSection('contextMemory', {
                                    providerDefaults: {
                                      ...draft.contextMemory.providerDefaults,
                                      [grp]: { ...pd, compactThresholdPercent: Math.max(15, Math.min(95, Number(e.target.value) || 45)) },
                                    },
                                  })
                                }
                                className="w-full px-2 py-1 border font-mono-tech text-[10.5px] outline-none disabled:opacity-45"
                                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                              />
                            </label>
                            <label className="space-y-0.5">
                              <span className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>KEEP TURNS</span>
                              <input
                                type="number"
                                min={2}
                                max={50}
                                disabled={!pd.enabled}
                                value={pd.keepRecentTurns}
                                onChange={(e) =>
                                  updateSection('contextMemory', {
                                    providerDefaults: {
                                      ...draft.contextMemory.providerDefaults,
                                      [grp]: { ...pd, keepRecentTurns: Math.max(2, Math.min(50, Number(e.target.value) || 6)) },
                                    },
                                  })
                                }
                                className="w-full px-2 py-1 border font-mono-tech text-[10.5px] outline-none disabled:opacity-45"
                                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                              />
                            </label>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {customAgents.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>CUSTOM OVERRIDES:</span>
                      {customAgents.map((ca) => {
                        const agObj = agents.find((a) => a.id === ca.agentId);
                        return (
                          <button
                            key={ca.agentId}
                            type="button"
                            onClick={() => { if (agObj) onEditAgent(agObj); }}
                            className="px-2 py-0.5 border font-mono-tech text-[10px] cursor-pointer hover:brightness-125"
                            style={{ borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)', backgroundColor: 'var(--accent-bg)' }}
                          >
                            {ca.agentName} ({ca.effective.compactThresholdPercent}%)
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className="space-y-3 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <h3 className="font-mono-tech text-[11px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                    GLOBAL MEMORY LIMITS &amp; AUTO-EXTRACTION
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>MAX MEMORIES PER AGENT (20–2000)</span>
                      <input
                        type="number"
                        aria-label="Max Memories Per Agent"
                        min={20}
                        max={2000}
                        value={draft.contextMemory.maxMemoriesPerAgent}
                        onChange={(e) => updateSection('contextMemory', { maxMemoriesPerAgent: Math.max(20, Math.min(2000, Number(e.target.value) || 256)) })}
                        className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>ESSENTIAL MEMORY BUDGET (BYTES)</span>
                      <input
                        type="number"
                        aria-label="Essential Memory Budget Bytes"
                        min={512}
                        max={65536}
                        value={draft.contextMemory.essentialMemoryBudgetBytes}
                        onChange={(e) => updateSection('contextMemory', { essentialMemoryBudgetBytes: Math.max(512, Math.min(65536, Number(e.target.value) || 8192)) })}
                        className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                    <label className="space-y-1 sm:col-span-2">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>WHEN MEMORY LIMIT IS REACHED</span>
                      <select
                        aria-label="Memory Cap Behavior"
                        value={draft.contextMemory.memoryCapBehavior}
                        onChange={(e) => updateSection('contextMemory', { memoryCapBehavior: e.target.value as MemoryCapBehavior })}
                        className="w-full px-2 py-1.5 border outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        <option value="prune_oldest">Auto-merge / prune oldest unpinned memories</option>
                        <option value="notify_stop">Stop saving new entries and notify user</option>
                      </select>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 border control-radius" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid="settings-auto-capture-memories-toggle"
                        checked={draft.contextMemory.autoCaptureMemories !== false}
                        onChange={(e) => updateSection('contextMemory', { autoCaptureMemories: e.target.checked })}
                      />
                      <span style={{ color: 'var(--text-primary)' }}>Auto-Capture Memories</span>
                    </label>
                    <span className="text-[10.5px] self-center" style={{ color: 'var(--text-muted)' }}>
                      Captures durable facts from turns as pending auto memories you can review, prune, or pin in the Memory tab.
                    </span>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.contextMemory.autoExtractMemory}
                        onChange={(e) => updateSection('contextMemory', { autoExtractMemory: e.target.checked })}
                      />
                      <span style={{ color: 'var(--text-primary)' }}>Automatic post-turn memory extraction</span>
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>EXTRACTION MODEL</span>
                      <select
                        value={draft.contextMemory.memoryExtractorModel}
                        onChange={(e) => updateSection('contextMemory', { memoryExtractorModel: e.target.value })}
                        className="w-full px-2 py-1 border outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        <option value="agent_own">Agent&apos;s own model</option>
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                </section>
              </div>
            )}

            {/* ── TAB 3: PROVIDERS & LOCAL MODELS ────────────────────── */}
            {activeTab === 'providers' && (
              <div className="space-y-4">
                <div className="p-3.5 border control-radius space-y-2.5" style={{ backgroundColor: draft.providers.localModelsPaused ? 'var(--status-danger-bg)' : 'var(--bg-elevated)', borderColor: draft.providers.localModelsPaused ? 'var(--status-danger)' : 'var(--border-subtle)' }}>
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div>
                      <div className="font-mono-tech text-[11px] font-semibold" style={{ color: draft.providers.localModelsPaused ? 'var(--status-danger-text)' : 'var(--text-primary)' }}>
                        LOCAL MODELS PAUSED / GAMING MODE
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        Pauses local GPU inference endpoints cleanly. Agents without cloud fallback hold instead of retry-looping.
                      </div>
                    </div>
                    <label className="inline-flex items-center gap-2 font-mono-tech text-[10.5px] font-semibold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.providers.localModelsPaused}
                        onChange={(e) => updateSection('providers', { localModelsPaused: e.target.checked })}
                      />
                      <span style={{ color: draft.providers.localModelsPaused ? 'var(--status-danger-text)' : 'var(--status-success)' }}>
                        {draft.providers.localModelsPaused ? 'PAUSED' : 'ACTIVE'}
                      </span>
                    </label>
                  </div>
                  <div className="pt-2 border-t flex items-center justify-between gap-2 flex-wrap" style={{ borderColor: 'var(--border-subtle)' }}>
                    <label className="inline-flex items-center gap-2 text-[11px] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.desktopEnvironments.stopDesktopsOnGamingMode}
                        onChange={(e) => updateSection('desktopEnvironments', { stopDesktopsOnGamingMode: e.target.checked })}
                      />
                      <span style={{ color: 'var(--text-secondary)' }}>
                        Stop all running agent desktop containers when Gaming Mode is enabled
                      </span>
                    </label>
                    <button
                      type="button"
                      data-testid="gaming-stop-desktops-btn"
                      disabled={stoppingDesktops}
                      onClick={() => {
                        setStoppingDesktops(true);
                        void api
                          .stopAllDesktops()
                          .then((r) => {
                            setNotice(`Stopped ${r.stopped} isolated desktop container(s).`);
                            return api.listDesktops().then(setDesktopsList);
                          })
                          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                          .finally(() => setStoppingDesktops(false));
                      }}
                      className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                      style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger)' }}
                    >
                      {stoppingDesktops ? 'STOPPING...' : 'STOP ALL DESKTOPS'}
                    </button>
                  </div>
                </div>

                <label className="block space-y-1 max-w-xs">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>AUTO-PROBE INTERVAL (MS)</span>
                  <input
                    type="number"
                    min={5000}
                    max={600000}
                    step={5000}
                    value={draft.providers.autoProbeLocalMs}
                    onChange={(e) => updateSection('providers', { autoProbeLocalMs: Math.max(5000, Number(e.target.value) || 30000) })}
                    className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  />
                </label>

                <div className="space-y-1.5">
                  <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>CONNECTED PROVIDERS ({providers.length})</div>
                  {providers.map((p) => (
                    <div key={p.id} className="px-3 py-2 border control-radius flex items-center justify-between" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                      <div>
                        <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{p.name}</span>
                        <span className="ml-2 font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>{p.kind}</span>
                      </div>
                      <span className="font-mono-tech text-[9.5px] uppercase" style={{ color: p.healthStatus === 'healthy' ? 'var(--status-success)' : 'var(--text-muted)' }}>
                        {p.healthStatus}
                      </span>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => { handleClose(); onOpenProviders(); }}
                  className="px-3.5 py-2 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                >
                  OPEN FULL PROVIDER SETUP (GOOGLE / CLAUDE / CHATGPT / GROK / OPENCODE FREE / FIREWORKS / OPENROUTER / LOCAL)
                </button>

                <div
                  className="p-3.5 border control-radius flex items-center justify-between gap-3 flex-wrap"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div>
                    <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                      NATIVE COMPOSIO CONNECTOR
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {composioStatus?.configured
                        ? `${composioStatus.enabled ? 'Enabled' : 'Disabled'} · ${composioStatus.connectedAccountCount} active account(s) · ${composioStatus.enabledToolkits.length} enabled toolkit(s)`
                        : 'Not configured — connect Gmail, GitHub, Slack, Notion, and 250+ apps via OAuth.'}
                    </div>
                  </div>
                  {onOpenComposio && (
                    <button
                      type="button"
                      onClick={() => { handleClose(); onOpenComposio(); }}
                      className="px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--accent-bg)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      CONFIGURE COMPOSIO
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* ── TAB 4: SKILLS & LEARNING ───────────────────────────── */}
            {activeTab === 'skills' && (
              <div className="space-y-4">
                <label className="block space-y-1 max-w-md">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>DEFAULT SKILL LEARNING MODE</span>
                  <select
                    value={draft.skills.learningMode}
                    onChange={(e) => updateSection('skills', { learningMode: e.target.value as SkillLearningMode })}
                    className="w-full px-2.5 py-1.5 border outline-none"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  >
                    <option value="suggest">Suggest &amp; Approve (inline card)</option>
                    <option value="draft">Drafts Queue (quietly save drafts)</option>
                    <option value="auto">Auto-Apply (with changelog &amp; undo)</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.skills.sharedSkillsEnabled}
                    onChange={(e) => updateSection('skills', { sharedSkillsEnabled: e.target.checked })}
                  />
                  <span style={{ color: 'var(--text-primary)' }}>Enable shared team skill library across agents</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.skills.stripSecretsOnLearn}
                    onChange={(e) => updateSection('skills', { stripSecretsOnLearn: e.target.checked })}
                  />
                  <span style={{ color: 'var(--text-primary)' }}>Strip personal data, one-off IDs, and secrets from learned skills</span>
                </label>
              </div>
            )}

            {/* ── TAB 5: VAULT & SECURITY ────────────────────────────── */}
            {activeTab === 'security' && (
              <div className="space-y-4">

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>WEB SESSION TIMEOUT (MIN)</span>
                    <input
                      type="number"
                      min={5}
                      max={10080}
                      value={draft.security.sessionTimeoutMinutes}
                      onChange={(e) => updateSection('security', { sessionTimeoutMinutes: Math.max(5, Number(e.target.value) || 720) })}
                      className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>VAULT IDLE LOCK (MIN)</span>
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={draft.security.vaultIdleLockMinutes}
                      onChange={(e) => updateSection('security', { vaultIdleLockMinutes: Math.max(1, Number(e.target.value) || 30) })}
                      className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                </div>

                {(() => {
                  const savedDefault: EffectiveApprovalMode = settings.security.defaultApprovalMode ?? 'manual';
                  const draftDefault: EffectiveApprovalMode = draft.security.defaultApprovalMode ?? 'manual';
                  const inheritingAgents = agents.filter(
                    (a) => resolveApprovalModeWithSource(a.approvalMode, draftDefault).source === 'global',
                  );
                  const overriddenAgents = agents.filter(
                    (a) => resolveApprovalModeWithSource(a.approvalMode, draftDefault).source === 'override',
                  );
                  return (
                    <div className="p-3 border control-radius space-y-3" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                            DEFAULT APPROVAL MODE
                          </span>
                          <ApprovalSourceBadge source="global" globalDefault={draftDefault} testId="settings-approval-global-badge" />
                        </div>
                        <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                          {inheritingAgents.length} inheriting · {overriddenAgents.length} per-agent override{overriddenAgents.length === 1 ? '' : 's'}
                        </span>
                      </div>

                      <label className="block space-y-1">
                        <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>DEFAULT FOR NEW &amp; INHERITING AGENTS</span>
                        <select
                          data-testid="settings-default-approval-mode"
                          value={draftDefault}
                          onChange={(e) =>
                            updateSection('security', {
                              defaultApprovalMode: e.target.value as EffectiveApprovalMode,
                            })
                          }
                          className="w-full px-2.5 py-1.5 border outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        >
                          <option value="manual">Manual — {APPROVAL_TIER_METADATA.manual.summary}</option>
                          <option value="smart_auto">Smart Auto-Approve — {APPROVAL_TIER_METADATA.smart_auto.summary}</option>
                          <option value="unrestricted">{APPROVAL_TIER_METADATA.unrestricted.label} — {APPROVAL_TIER_METADATA.unrestricted.summary}</option>
                        </select>
                      </label>

                      {savedDefault !== draftDefault && (
                        <ApprovalTierDiffPreview
                          currentMode={savedDefault}
                          targetMode={draftDefault}
                          testId="settings-approval-tier-diff"
                        />
                      )}

                      <div className="space-y-1.5 pt-1">
                        <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                          SMART AUTO-APPROVE STRICTNESS RULES
                        </div>
                        <label className="flex items-center gap-2 text-[11.5px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                          <input
                            type="checkbox"
                            data-testid="settings-always-ask-shell"
                            checked={Boolean(draft.security.smartAutoAlwaysAskShell)}
                            onChange={(e) => updateSection('security', { smartAutoAlwaysAskShell: e.target.checked })}
                          />
                          <span>Always ask before any shell command</span>
                        </label>
                        <label className="flex items-center gap-2 text-[11.5px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                          <input
                            type="checkbox"
                            data-testid="settings-always-ask-browser-click"
                            checked={draft.security.smartAutoAlwaysAskBrowserClick !== false}
                            onChange={(e) => updateSection('security', { smartAutoAlwaysAskBrowserClick: e.target.checked })}
                          />
                          <span>Always ask before any browser click/submit</span>
                        </label>
                        <label className="flex items-center gap-2 text-[11.5px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                          <input
                            type="checkbox"
                            data-testid="settings-always-ask-outside-workspace"
                            checked={draft.security.smartAutoAlwaysAskOutsideWorkspace !== false}
                            onChange={(e) => updateSection('security', { smartAutoAlwaysAskOutsideWorkspace: e.target.checked })}
                          />
                          <span>Always ask before editing or accessing files outside workspace</span>
                        </label>
                      </div>

                      <ApprovalPolicyMatrixTable
                        mode={draftDefault}
                        strictness={draft.security}
                        defaultExpanded
                        testId="settings-approval-policy-matrix"
                      />

                      {overriddenAgents.length > 0 && (
                        <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                          <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                            AGENTS WITH PER-AGENT OVERRIDES ({overriddenAgents.length})
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {overriddenAgents.map((ag) => {
                              const agResolved = resolveApprovalModeWithSource(ag.approvalMode, draftDefault);
                              return (
                                <button
                                  key={ag.id}
                                  type="button"
                                  onClick={() => onEditAgent(ag)}
                                  className="inline-flex items-center gap-1.5 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer hover:brightness-115"
                                  style={{
                                    backgroundColor: 'var(--bg-input)',
                                    borderColor: 'var(--status-warning-border)',
                                    color: 'var(--text-primary)',
                                  }}
                                >
                                  <span>{ag.name}</span>
                                  <span style={{ color: 'var(--status-warning-text)' }}>
                                    {agResolved.tierMeta.label}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                <label className="block space-y-1 max-w-md">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>DEFAULT APPROVAL STRICTNESS</span>
                  <select
                    value={draft.security.approvalStrictness}
                    onChange={(e) => updateSection('security', { approvalStrictness: e.target.value as 'strict' | 'balanced' })}
                    className="w-full px-2.5 py-1.5 border outline-none"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  >
                    <option value="strict">Strict (hard gates on all risky/external actions)</option>
                    <option value="balanced">Balanced (still never bypasses payments/deletes/settings)</option>
                  </select>
                </label>

                {remoteAccess && (
                  <div className="p-3 border control-radius space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                        <Lock className="w-3.5 h-3.5" />
                        NETWORK BIND &amp; REMOTE / TAILSCALE AUTH
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={remoteBusy}
                          onClick={() => {
                            setRemoteBusy(true);
                            setError(null);
                            void api
                              .updateRemoteAccess({ enabled: !remoteAccess.enabled, rotateToken: false })
                              .then((res) => {
                                setRemoteAccess(res.settings);
                                if (res.generatedToken) {
                                  setAuthToken(res.generatedToken);
                                  setRemoteGeneratedToken(res.generatedToken);
                                } else if (!res.settings.enabled) {
                                  clearAuthToken();
                                  setRemoteGeneratedToken(null);
                                }
                                setNotice(
                                  res.settings.enabled
                                    ? 'Remote / Tailscale Bearer Auth enabled (this window stays signed in automatically).'
                                    : 'Remote / Tailscale Bearer Auth disabled.',
                                );
                              })
                              .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                              .finally(() => setRemoteBusy(false));
                          }}
                          className="px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                          style={{
                            borderColor: remoteAccess.enabled ? 'var(--status-success)' : 'var(--border-subtle)',
                            color: remoteAccess.enabled ? 'var(--status-success)' : 'var(--text-secondary)',
                          }}
                        >
                          {remoteAccess.enabled ? 'DISABLE AUTH' : 'ENABLE AUTH'}
                        </button>
                        <button
                          type="button"
                          disabled={remoteBusy}
                          onClick={() => {
                            setRemoteBusy(true);
                            setError(null);
                            void api
                              .updateRemoteAccess({ enabled: true, rotateToken: true })
                              .then((res) => {
                                setRemoteAccess(res.settings);
                                if (res.generatedToken) {
                                  setAuthToken(res.generatedToken);
                                  setRemoteGeneratedToken(res.generatedToken);
                                }
                                setNotice('Bearer token rotated. Other browsers must sign in again with the new token.');
                              })
                              .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                              .finally(() => setRemoteBusy(false));
                          }}
                          className="px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                          style={{
                            borderColor: 'var(--accent-primary)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          ROTATE TOKEN
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="font-mono-tech text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
                        Bound to <strong>{remoteAccess.host}:{remoteAccess.port}</strong>
                        {remoteAccess.restartRequired && (
                          <span style={{ color: 'var(--status-warning-text)' }}>
                            {' '}→ pending {remoteAccess.configuredHost}:{remoteAccess.port} (restart required)
                          </span>
                        )}
                        {' '}· Remote Bearer Auth: {remoteAccess.enabled ? 'ENABLED' : 'OFF (local loopback)'}
                      </div>
                      {remoteAccess.restartRequired && (
                        typeof window.commandCenterDesktop?.restartApp === 'function' ? (
                          <button
                            type="button"
                            disabled={restartingApp}
                            onClick={() => {
                              setRestartingApp(true);
                              setError(null);
                              void window.commandCenterDesktop?.restartApp?.().catch((err) => {
                                setError(err instanceof Error ? err.message : String(err));
                                setRestartingApp(false);
                              });
                            }}
                            data-testid="remote-access-restart-btn"
                            className="px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                            style={{
                              backgroundColor: 'var(--accent-primary)',
                              borderColor: 'var(--accent-primary)',
                              color: '#090a0d',
                            }}
                          >
                            {restartingApp ? 'RESTARTING...' : 'RESTART TO APPLY'}
                          </button>
                        ) : (
                          <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--status-warning-text)' }}>
                            Restart daemon to apply {remoteAccess.configuredHost}:{remoteAccess.port}
                          </span>
                        )
                      )}
                    </div>
                    {remoteGeneratedToken && (
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-1.5 font-mono-tech text-[10px]">
                          <code
                            className="flex-1 p-1.5 border truncate"
                            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--accent-primary)', color: 'var(--status-success)' }}
                          >
                            {remoteGeneratedToken}
                          </code>
                          <button
                            type="button"
                            onClick={() => void navigator.clipboard?.writeText(remoteGeneratedToken)}
                            className="p-1.5 border cursor-pointer"
                            style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                            title="Copy bearer token"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void navigator.clipboard?.writeText(`${window.location.origin}/#cc_token=${remoteGeneratedToken}`)}
                            className="px-2 py-1 border font-mono-tech text-[9.5px] cursor-pointer whitespace-nowrap"
                            style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                          >
                            COPY SIGN-IN LINK
                          </button>
                        </div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          Remote browsers can open <code>&lt;your-tailscale-url&gt;/#cc_token=&lt;token&gt;</code> or paste the token on the browser login screen.
                        </div>
                      </div>
                    )}
                    <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      Tailscale hint: <code>{remoteAccess.tailscaleHint}</code>
                    </div>
                  </div>
                )}

                <MobilePairingCard
                  remoteAccess={remoteAccess}
                  onRemoteAccessUpdated={setRemoteAccess}
                  onNotice={setNotice}
                  onError={setError}
                />

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => { handleClose(); onOpenVault(); }}
                    className="px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                  >
                    OPEN ENCRYPTED VAULT
                  </button>
                  <button
                    type="button"
                    onClick={() => { handleClose(); onOpenStandingApprovals(); }}
                    className="px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  >
                    MANAGE STANDING APPROVALS
                  </button>
                </div>
              </div>
            )}

            {/* ── TAB 6: NOTIFICATIONS & BACKUPS ─────────────────────── */}
            {activeTab === 'notificationsBackup' && (
              <div className="space-y-5">
                <section className="space-y-2.5">
                  <h3 className="font-mono-tech text-[11px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                    NOTIFICATIONS &amp; PUSH WEBHOOKS
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={draft.notificationsBackup.desktopToastsEnabled} onChange={(e) => updateSection('notificationsBackup', { desktopToastsEnabled: e.target.checked })} />
                      <span>Desktop toast alerts</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={draft.notificationsBackup.notifyOnApproval} onChange={(e) => updateSection('notificationsBackup', { notifyOnApproval: e.target.checked })} />
                      <span>Notify on approval needed</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={draft.notificationsBackup.notifyOnComplete} onChange={(e) => updateSection('notificationsBackup', { notifyOnComplete: e.target.checked })} />
                      <span>Notify on background task complete</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={draft.notificationsBackup.notifyOnError} onChange={(e) => updateSection('notificationsBackup', { notifyOnError: e.target.checked })} />
                      <span>Notify on failures / errors</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer sm:col-span-2">
                      <input
                        type="checkbox"
                        data-testid="settings-notify-feedback-resolved"
                        checked={draft.notificationsBackup.notifyOnFeedbackResolved !== false}
                        onChange={(e) => updateSection('notificationsBackup', { notifyOnFeedbackResolved: e.target.checked })}
                      />
                      <span>Notify when submitted bug reports or feature requests are resolved</span>
                    </label>
                  </div>

                  {agents.length > 0 && (
                    <div
                      data-testid="settings-muted-agents-list"
                      className="p-3 border control-radius space-y-2"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-mono-tech text-[10px] font-semibold tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                          PER-AGENT BACKGROUND COMPLETION ALERTS
                        </span>
                        <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                          {(draft.notificationsBackup.mutedAgentIds ?? []).length} muted
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {agents.map((ag) => {
                          const mutedIds = draft.notificationsBackup.mutedAgentIds ?? [];
                          const isMuted = mutedIds.includes(ag.id);
                          const agentDisabled =
                            ag.notifyOnCompletion === false ||
                            ag.toolPolicy?.notifyOnCompletion === false;
                          return (
                            <button
                              key={ag.id}
                              type="button"
                              data-testid={`settings-mute-agent-${ag.id}`}
                              onClick={() => {
                                const next = isMuted
                                  ? mutedIds.filter((id) => id !== ag.id)
                                  : [...mutedIds, ag.id];
                                updateSection('notificationsBackup', { mutedAgentIds: next });
                              }}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer hover:brightness-115"
                              style={{
                                backgroundColor: isMuted ? 'var(--status-warning-bg)' : 'var(--bg-input)',
                                borderColor: isMuted ? 'var(--status-warning-border)' : 'var(--border-subtle)',
                                color: isMuted ? 'var(--status-warning-text)' : 'var(--text-primary)',
                              }}
                              title={
                                isMuted
                                  ? `Click to unmute ${ag.name} completion notifications`
                                  : `Click to mute ${ag.name} completion notifications`
                              }
                            >
                              <span>{ag.name}</span>
                              <span className="text-[9px] uppercase opacity-80">
                                {isMuted ? 'MUTED' : agentDisabled ? 'AGENT OFF' : 'ON'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>MOBILE PUSH ADAPTER</span>
                      <select
                        value={draft.notificationsBackup.webhookProvider}
                        onChange={(e) => updateSection('notificationsBackup', { webhookProvider: e.target.value as 'none' | 'ntfy' | 'discord' | 'telegram' })}
                        className="w-full px-2 py-1.5 border outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        <option value="none">Disabled</option>
                        <option value="ntfy">ntfy</option>
                        <option value="discord">Discord Webhook</option>
                        <option value="telegram">Telegram Bot</option>
                      </select>
                    </label>
                    <label className="space-y-1 sm:col-span-2">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>WEBHOOK URL</span>
                      <input
                        type="url"
                        placeholder="https://ntfy.sh/my-topic"
                        value={draft.notificationsBackup.webhookUrl}
                        onChange={(e) => updateSection('notificationsBackup', { webhookUrl: e.target.value })}
                        className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                  </div>
                </section>

                <section className="space-y-3 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <h3 className="font-mono-tech text-[11px] font-semibold tracking-wider flex items-center gap-1.5" style={{ color: 'var(--accent-primary)' }}>
                    <Database className="w-3.5 h-3.5" />
                    ONLINE SQLITE BACKUPS (VACUUM INTO)
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>SCHEDULE</span>
                      <select
                        value={draft.notificationsBackup.backupSchedule}
                        onChange={(e) => updateSection('notificationsBackup', { backupSchedule: e.target.value as 'manual' | 'daily' | 'weekly' })}
                        className="w-full px-2 py-1.5 border outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        <option value="manual">Manual Only</option>
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>RETENTION COUNT</span>
                      <input
                        type="number"
                        min={1}
                        max={60}
                        value={draft.notificationsBackup.backupRetentionCount}
                        onChange={(e) => updateSection('notificationsBackup', { backupRetentionCount: Math.max(1, Math.min(60, Number(e.target.value) || 7)) })}
                        className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                  </div>
                  <div className="flex items-center justify-between gap-3 flex-wrap p-3 border control-radius" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                    <div className="min-w-0 font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {draft.notificationsBackup.lastBackupAt ? (
                        <>
                          Last backup: <strong style={{ color: 'var(--status-success)' }}>{new Date(draft.notificationsBackup.lastBackupAt).toLocaleString()}</strong>
                          <div className="truncate">{draft.notificationsBackup.lastBackupPath}</div>
                        </>
                      ) : (
                        'No online backup created yet.'
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={backingUp}
                      onClick={() => void handleBackupNow()}
                      data-testid="backup-now-btn"
                      className="px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
                      style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                    >
                      {backingUp ? 'BACKING UP...' : 'BACK UP NOW'}
                    </button>
                  </div>
                </section>
              </div>
            )}

            {/* ── TAB 7: SANDBOX PROVIDERS & ENVIRONMENTS ─────────────── */}
            {activeTab === 'desktopEnvironments' && (() => {
              const providers = sandboxSnapshot?.providers ?? [];
              const t1 = providers.find((p) => p.capabilities.tier === 'tier1_builtin');
              const t2List = providers.filter((p) => p.capabilities.tier === 'tier2_local_oci');
              const anyTier2Online = Boolean(sandboxSnapshot?.activeTier2ProviderId || engineHealth?.available);
              const stoppedAutoStartProvider = !anyTier2Online
                ? t2List.find((p) => p.health.status === 'stopped' && p.health.canAutoStart) ?? null
                : null;
              const lockedFields = new Set(sandboxSnapshot?.lockedFields ?? []);
              const policy = draft.desktopEnvironments.sandboxPolicy ?? {
                preferredOciEngine: 'auto_podman_first' as PreferredOciEngine,
                fallbackToTier1: true,
                blockedProviders: [],
                forceTier: null,
                defaultNetworkPolicy: 'loopback-only' as NetworkPolicyMode,
                maxNetworkPolicy: 'full' as NetworkPolicyMode,
                wasmMemoryLimitMb: 256,
                wasmTimeoutMs: 30000,
              };
              const updatePolicy = (patch: Partial<typeof policy>) => {
                updateSection('desktopEnvironments', {
                  sandboxPolicy: { ...policy, ...patch },
                });
              };
              const statusBadge = (st: SandboxProviderSummary['health']['status']) => {
                if (st === 'ready') return { label: 'READY', color: 'var(--status-success)', bg: 'var(--status-success-bg)' };
                if (st === 'blocked_by_policy') return { label: 'BLOCKED BY POLICY', color: 'var(--status-danger)', bg: 'var(--status-danger-bg)' };
                if (st === 'stopped') return { label: 'STOPPED', color: 'var(--accent-primary)', bg: 'var(--accent-bg)' };
                if (st === 'error') return { label: 'ERROR', color: 'var(--status-danger)', bg: 'var(--status-danger-bg)' };
                if (st === 'not_configured') return { label: 'NOT CONFIGURED', color: 'var(--text-muted)', bg: 'var(--bg-input)' };
                return { label: 'NOT INSTALLED', color: 'var(--text-muted)', bg: 'var(--bg-input)' };
              };
              const podmanInstallCmd =
                engineHealth?.platform === 'win32'
                  ? 'winget install -e --id RedHat.Podman; podman machine init; podman machine start'
                  : 'sudo apt install -y podman';
              const podmanEntry = t2List.find((p) => p.capabilities.providerId === 'oci-podman');
              const podmanNotInstalled = podmanEntry?.health.status === 'not_installed';
              const triggerPodmanInstall = () => {
                setInstallingPodman(true);
                setError(null);
                setNotice(null);
                void api
                  .launchPrerequisitesSetup()
                  .then((r) => {
                    if (r.launched) {
                      setNotice('Launched elevated Podman + WSL2 setup. Complete the PowerShell window, then click Recheck.');
                    } else {
                      setError(r.error ?? 'Failed to launch Podman installer. Use Copy Podman Install in an Admin PowerShell.');
                    }
                  })
                  .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                  .finally(() => setInstallingPodman(false));
              };

              const tier1Section = (
                <section className="p-3.5 border control-radius space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--status-success-muted)' }}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <Shield className="w-4 h-4" style={{ color: 'var(--status-success)' }} />
                      <div>
                        <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--status-success)' }}>
                          TIER 1 · SANDBOXED HOST (BUILT-IN SANDBOX · DEFAULT · ZERO-INSTALL)
                        </div>
                        <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                          {t1?.capabilities.license ?? 'Apache-2.0 (Wasmtime / WASI) + Scoped Workspace Isolation (Not Direct Host Desktop Access)'}
                        </div>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold" style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}>
                      {t1 ? statusBadge(t1.health.status).label : 'READY'}
                    </span>
                  </div>
                  <div className="text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
                    {t1?.health.detail ?? 'Ready out of the box with zero external container engine, WSL2, VM, or paid license required.'}
                  </div>
                  {t1?.health.isolationDetails && t1.health.isolationDetails.length > 0 && (
                    <ul className="text-[10px] font-mono-tech space-y-0.5 pl-3 list-disc" style={{ color: 'var(--text-muted)' }}>
                      {t1.health.isolationDetails.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  )}
                </section>
              );

              const tier2Section = (
                <section className="p-3.5 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: anyTier2Online ? 'var(--status-success-muted)' : 'var(--border-subtle)' }}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <Monitor className="w-4 h-4" style={{ color: anyTier2Online ? 'var(--status-success)' : 'var(--text-muted)' }} />
                      <div>
                        <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          TIER 2 · LOCAL OCI CONTAINER RUNNER (PODMAN-FIRST · OPTIONAL)
                        </div>
                        <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                          Active: {engineHealth?.engineName ? `${engineHealth.engineName} (${sandboxSnapshot?.activeTier2ProviderId ?? engineHealth.engineKind})` : sandboxSnapshot?.activeTier2ProviderId ?? 'None'} · Image: {engineHealth?.imagePresent ? 'READY' : 'NOT BUILT'} · Running: {engineHealth?.runningDesktops ?? 0}/{draft.desktopEnvironments.maxConcurrentDesktops}
                        </div>
                      </div>
                    </div>
                    {!anyTier2Online && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {engineHealth?.platform === 'win32' && podmanNotInstalled && (
                          <button
                            type="button"
                            data-testid="install-podman-btn"
                            disabled={installingPodman}
                            onClick={triggerPodmanInstall}
                            className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-60"
                            style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
                          >
                            {installingPodman ? 'LAUNCHING UAC...' : 'INSTALL PODMAN (1-CLICK)'}
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid="copy-podman-cmd-btn"
                          onClick={() => {
                            void navigator.clipboard?.writeText(podmanInstallCmd).then(
                              () => setNotice(`Copied Podman install command: ${podmanInstallCmd}`),
                              () => setNotice(`Run to install Podman (Apache 2.0): ${podmanInstallCmd}`),
                            );
                          }}
                          className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                        >
                          COPY PODMAN INSTALL
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {t2List.map((p) => {
                      const badge = statusBadge(p.health.status);
                      return (
                        <div key={p.capabilities.providerId} className="p-2 border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-mono-tech text-[10px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                              {p.capabilities.providerId}
                            </span>
                            <span className="px-1.5 py-0.5 border font-mono-tech text-[8.5px]" style={{ backgroundColor: badge.bg, borderColor: badge.color, color: badge.color }}>
                              {badge.label}
                            </span>
                          </div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {p.health.detail ?? p.capabilities.license}
                          </div>
                          {p.capabilities.providerId === 'oci-podman' && p.health.status === 'not_installed' && engineHealth?.platform === 'win32' && (
                            <button
                              type="button"
                              disabled={installingPodman}
                              onClick={triggerPodmanInstall}
                              className="px-2 py-0.5 border font-mono-tech text-[9px] font-semibold cursor-pointer disabled:opacity-60"
                              style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
                            >
                              {installingPodman ? 'LAUNCHING UAC...' : 'INSTALL PODMAN (1-CLICK)'}
                            </button>
                          )}
                          {p.health.status === 'stopped' && p.health.canAutoStart && (
                            <button
                              type="button"
                              disabled={Boolean(startingEngineId)}
                              onClick={() => {
                                const pid = p.capabilities.providerId as 'oci-podman' | 'oci-containerd';
                                void handleStartEngine(pid);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 border font-mono-tech text-[9px] font-semibold cursor-pointer disabled:opacity-50"
                              style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                            >
                              {startingEngineId === p.capabilities.providerId ? (
                                <>
                                  <RefreshCw className="w-3 h-3 animate-spin" />
                                  STARTING / RECOVERING...
                                </>
                              ) : (
                                'START ENGINE'
                              )}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {engineHealth?.platform === 'win32' && (
                    <div className="p-2.5 border text-[10.5px] space-y-2" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="font-mono-tech text-[10px]" style={{ color: 'var(--accent-primary)' }}>
                          OPTIONAL WSL2 MEMORY CAP (%USERPROFILE%\.wslconfig)
                        </div>
                        {!engineHealth.wslConfigExists && (
                          <button
                            type="button"
                            onClick={() => {
                              void api
                                .writeRecommendedWslConfig(false)
                                .then((r) => {
                                  setNotice(r.wrote ? `Created ${r.path}` : `${r.path} already exists.`);
                                  return api.getContainerEngineHealth().then(setEngineHealth);
                                })
                                .catch((err) => setError(err instanceof Error ? err.message : String(err)));
                            }}
                            className="px-2 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                            style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                          >
                            WRITE .WSLCONFIG
                          </button>
                        )}
                      </div>
                      <div style={{ color: 'var(--text-muted)' }}>
                        WSL2: {engineHealth.wslInstalled ? `Installed (v${engineHealth.wslVersion ?? '2'})` : 'Not installed (only needed for Windows Tier 2 containers)'} · .wslconfig: {engineHealth.wslConfigExists ? 'Present' : 'Not yet written'}
                      </div>
                      <pre data-testid="wslconfig-snippet" className="font-mono-tech text-[10px] overflow-x-auto p-2 border" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                        {engineHealth.wslConfigSnippet}
                      </pre>
                    </div>
                  )}
                  <label className="flex items-center gap-2 text-[11px] cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={draft.desktopEnvironments.autoBuildImageOnStartup !== false}
                      onChange={(e) => updateSection('desktopEnvironments', { autoBuildImageOnStartup: e.target.checked })}
                    />
                    <span style={{ color: 'var(--text-secondary)' }}>Auto-build desktop base image on startup when a Tier 2 OCI engine is online</span>
                  </label>
                  {imageBuild && imageBuild.logs.length > 0 && (
                    <pre className="max-h-36 overflow-y-auto p-2 border font-mono-tech text-[9.5px] whitespace-pre-wrap" style={{ backgroundColor: '#090c11', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                      {imageBuild.logs.slice(-40).join('\n')}
                    </pre>
                  )}
                </section>
              );

              return (
              <div className="space-y-4">
                {/* Header & Refresh */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      SANDBOX PROVIDERS &amp; ENVIRONMENTS
                    </div>
                    <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                      Agents default to the zero-install <strong>Sandboxed Host (Tier 1 Built-in Sandbox)</strong> (workspace-scoped files &amp; terminal — distinct from per-agent Host Desktop Access), or can opt into a local Tier 2 Isolated Desktop VM (Podman / containerd).
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      disabled={recheckingEnv || Boolean(startingEngineId)}
                      onClick={() => void refreshEnvironmentState()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      <RefreshCw className={`w-3 h-3 ${recheckingEnv ? 'animate-spin' : ''}`} />
                      RECHECK
                    </button>
                    {stoppedAutoStartProvider && (
                      <button
                        type="button"
                        data-testid="env-top-start-engine-btn"
                        disabled={Boolean(startingEngineId)}
                        onClick={() =>
                          void handleStartEngine(
                            stoppedAutoStartProvider.capabilities.providerId as 'oci-podman' | 'oci-containerd',
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                        style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                      >
                        {startingEngineId ? (
                          <>
                            <RefreshCw className="w-3 h-3 animate-spin" />
                            STARTING ENGINE...
                          </>
                        ) : (
                          'START / RECOVER ENGINE'
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="build-desktop-image-btn"
                      disabled={!anyTier2Online || Boolean(imageBuild?.running)}
                      title={!anyTier2Online ? 'No Tier 2 OCI container engine is online' : 'Build or update the local desktop base image'}
                      onClick={() => {
                        void api
                          .buildDesktopImage()
                          .then((st) => setImageBuild(st))
                          .catch((err) => setError(err instanceof Error ? err.message : String(err)));
                      }}
                      className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                      style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                    >
                      {imageBuild?.running ? 'BUILDING...' : 'BUILD / UPDATE DESKTOP IMAGE'}
                    </button>
                  </div>
                </div>

                {stoppedAutoStartProvider && (
                  <div
                    className="p-3 border control-radius flex items-center justify-between gap-3 flex-wrap"
                    style={{
                      backgroundColor: 'var(--status-warning-bg)',
                      borderColor: 'var(--status-warning-border)',
                    }}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--status-warning-text)' }}>
                        {stoppedAutoStartProvider.capabilities.displayName.toUpperCase()} IS INSTALLED BUT OFFLINE
                      </div>
                      <div className="text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
                        {stoppedAutoStartProvider.health.detail ?? 'Start or recover the local container engine to enable isolated desktop VMs and image builds.'}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="env-offline-banner-start-btn"
                      disabled={Boolean(startingEngineId)}
                      onClick={() =>
                        void handleStartEngine(
                          stoppedAutoStartProvider.capabilities.providerId as 'oci-podman' | 'oci-containerd',
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer shrink-0 disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--status-success-bg)',
                        borderColor: 'var(--status-success)',
                        color: 'var(--status-success)',
                      }}
                    >
                      {startingEngineId ? (
                        <>
                          <RefreshCw className="w-3 h-3 animate-spin" />
                          STARTING / RECOVERING...
                        </>
                      ) : (
                        `START / RECOVER ${stoppedAutoStartProvider.capabilities.providerId === 'oci-podman' ? 'PODMAN' : 'ENGINE'}`
                      )}
                    </button>
                  </div>
                )}

                {tier1Section}
                {tier2Section}

                {/* Sandbox Policy Controls */}
                <section className="p-3.5 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                      SANDBOX SELECTION POLICY
                    </span>
                    {sandboxSnapshot?.enterprisePolicyLocked && (
                      <span className="px-2 py-0.5 border font-mono-tech text-[9px] font-semibold" style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}>
                        LOCKED BY POLICY FILE
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>PREFERRED OCI ENGINE</span>
                      <select
                        disabled={lockedFields.has('preferredOciEngine')}
                        value={policy.preferredOciEngine}
                        onChange={(e) => updatePolicy({ preferredOciEngine: e.target.value as PreferredOciEngine })}
                        className="w-full px-2 py-1.5 border font-mono-tech text-[10.5px] outline-none disabled:opacity-50"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        <option value="auto_podman_first">Auto (Podman First)</option>
                        <option value="podman">Podman Only</option>
                        <option value="containerd">containerd / nerdctl</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>DEFAULT NETWORK POLICY</span>
                      <select
                        disabled={lockedFields.has('defaultNetworkPolicy')}
                        value={policy.defaultNetworkPolicy}
                        onChange={(e) => updatePolicy({ defaultNetworkPolicy: e.target.value as NetworkPolicyMode })}
                        className="w-full px-2 py-1.5 border font-mono-tech text-[10.5px] outline-none disabled:opacity-50"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        <option value="none">None (Offline)</option>
                        <option value="loopback-only">Loopback Only</option>
                        <option value="allowlist">Allowlist</option>
                        <option value="full">Full</option>
                      </select>
                    </label>
                    <label className="flex items-center gap-2 text-[11px] cursor-pointer pt-4">
                      <input
                        type="checkbox"
                        disabled={lockedFields.has('fallbackToTier1')}
                        checked={policy.fallbackToTier1}
                        onChange={(e) => updatePolicy({ fallbackToTier1: e.target.checked })}
                      />
                      <span style={{ color: 'var(--text-secondary)' }}>
                        Fall back to Tier 1 if Tier 2 offline
                      </span>
                    </label>
                  </div>
                </section>

                {/* Global Container Resource & Idle Defaults */}
                <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <label className="space-y-1 sm:col-span-2 lg:col-span-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>BASE IMAGE NAME</span>
                    <input
                      value={draft.desktopEnvironments.imageName}
                      onChange={(e) => updateSection('desktopEnvironments', { imageName: e.target.value })}
                      className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>IDLE AUTO-SLEEP (MIN)</span>
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={draft.desktopEnvironments.defaultIdleTimeoutMinutes}
                      onChange={(e) => updateSection('desktopEnvironments', { defaultIdleTimeoutMinutes: Math.max(1, Number(e.target.value) || 15) })}
                      className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>MAX CONCURRENT DESKTOPS</span>
                    <input
                      type="number"
                      min={1}
                      max={16}
                      value={draft.desktopEnvironments.maxConcurrentDesktops}
                      onChange={(e) => updateSection('desktopEnvironments', { maxConcurrentDesktops: Math.max(1, Number(e.target.value) || 2) })}
                      className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>DEFAULT RAM (MB)</span>
                    <input
                      type="number"
                      min={512}
                      max={32768}
                      step={256}
                      value={draft.desktopEnvironments.defaultMemoryLimitMb}
                      onChange={(e) => updateSection('desktopEnvironments', { defaultMemoryLimitMb: Math.max(512, Number(e.target.value) || 2048) })}
                      className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>DEFAULT CPU CORES</span>
                    <input
                      type="number"
                      min={0.5}
                      max={16}
                      step={0.5}
                      value={draft.desktopEnvironments.defaultCpuCores}
                      onChange={(e) => updateSection('desktopEnvironments', { defaultCpuCores: Math.max(0.5, Number(e.target.value) || 2) })}
                      className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>PIDS LIMIT</span>
                    <input
                      type="number"
                      min={64}
                      max={4096}
                      value={draft.desktopEnvironments.pidsLimit}
                      onChange={(e) => updateSection('desktopEnvironments', { pidsLimit: Math.max(64, Number(e.target.value) || 256) })}
                      className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                </section>

                {/* Active Isolated Desktops List */}
                <section className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex items-center justify-between">
                    <span className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                      ISOLATED DESKTOP AGENTS ({desktopsList.length})
                    </span>
                    <button
                      type="button"
                      disabled={stoppingDesktops || desktopsList.length === 0}
                      onClick={() => {
                        setStoppingDesktops(true);
                        void api
                          .stopAllDesktops()
                          .then((r) => {
                            setNotice(`Stopped ${r.stopped} isolated desktop(s).`);
                            return api.listDesktops().then(setDesktopsList);
                          })
                          .finally(() => setStoppingDesktops(false));
                      }}
                      className="px-2 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
                      style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger)' }}
                    >
                      STOP ALL
                    </button>
                  </div>
                  {desktopsList.length === 0 ? (
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      No agents use Isolated Desktop mode yet. Enable it when creating or editing an agent.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {desktopsList.map((d) => (
                        <div key={d.agentId} className="p-2 border control-radius flex items-center justify-between gap-2 font-mono-tech text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                          <div className="min-w-0">
                            <div style={{ color: 'var(--text-primary)' }}>{d.agentName}</div>
                            <div style={{ color: 'var(--text-muted)' }}>
                              {d.status.toUpperCase()} · {d.memoryLimitMb} MB · {d.cpuCores} CPU · Shared: {d.mountSharedFolder}
                            </div>
                          </div>
                          {d.status === 'running' ? (
                            <button
                              type="button"
                              onClick={() => void api.sleepDesktop(d.agentId).then(() => api.listDesktops().then(setDesktopsList))}
                              className="px-2 py-0.5 border cursor-pointer"
                              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                            >
                              SLEEP
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={!anyTier2Online}
                              title={!anyTier2Online ? 'No Tier 2 container engine is online' : 'Wake isolated desktop'}
                              onClick={() =>
                                void api
                                  .wakeDesktop(d.agentId)
                                  .then(() => api.listDesktops().then(setDesktopsList))
                                  .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                              }
                              className="px-2 py-0.5 border cursor-pointer disabled:opacity-40"
                              style={{ borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                            >
                              WAKE
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
              );
            })()}

            {/* ── TAB 8: ADVANCED ────────────────────────────────────── */}
            {activeTab === 'advanced' && (
              <div className="space-y-5">
                <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <div className="flex justify-between font-mono-tech text-[10px]">
                      <span style={{ color: 'var(--text-muted)' }}>BROWSER SCREENCAST MAX FPS</span>
                      <span style={{ color: 'var(--accent-primary)' }}>{draft.advanced.screencastMaxFps} FPS</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={30}
                      value={draft.advanced.screencastMaxFps}
                      onChange={(e) => updateSection('advanced', { screencastMaxFps: Number(e.target.value) })}
                      className="w-full"
                    />
                  </label>
                  <label className="space-y-1">
                    <div className="flex justify-between font-mono-tech text-[10px]">
                      <span style={{ color: 'var(--text-muted)' }}>SCREENCAST QUALITY</span>
                      <span style={{ color: 'var(--accent-primary)' }}>{draft.advanced.screencastQuality}%</span>
                    </div>
                    <input
                      type="range"
                      min={20}
                      max={95}
                      value={draft.advanced.screencastQuality}
                      onChange={(e) => updateSection('advanced', { screencastQuality: Number(e.target.value) })}
                      className="w-full"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>MAX IMAGE UPLOAD (MB)</span>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={draft.advanced.maxImageUploadMb}
                      onChange={(e) => updateSection('advanced', { maxImageUploadMb: Math.max(1, Math.min(50, Number(e.target.value) || 10)) })}
                      className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>MAX FILE UPLOAD (MB)</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={draft.advanced.maxFileUploadMb}
                      onChange={(e) => updateSection('advanced', { maxFileUploadMb: Math.max(1, Math.min(100, Number(e.target.value) || 20)) })}
                      className="w-full px-2.5 py-1.5 border font-mono-tech outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>LOG VERBOSITY</span>
                    <select
                      value={draft.advanced.logVerbosity}
                      onChange={(e) => updateSection('advanced', { logVerbosity: e.target.value as 'error' | 'warn' | 'info' | 'debug' })}
                      className="w-full px-2 py-1.5 border outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="error">Error</option>
                      <option value="warn">Warn</option>
                      <option value="info">Info</option>
                      <option value="debug">Debug</option>
                    </select>
                  </label>
                </section>

                <section
                  className="p-3 border control-radius space-y-3"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                    FEEDBACK &amp; GITHUB BUG REPORTING
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1 sm:col-span-2">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        GITHUB BUG REPORT SUBMISSION MODE
                      </span>
                      <select
                        data-testid="feedback-github-submit-mode"
                        value={draft.advanced.feedbackGithubSubmitMode ?? 'auto'}
                        onChange={(e) =>
                          updateSection('advanced', {
                            feedbackGithubSubmitMode: e.target.value as 'auto' | 'manual',
                          })
                        }
                        className="w-full px-2 py-1.5 border outline-none text-xs"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        <option value="auto">Auto — Send directly to GitHub without confirmation (Default)</option>
                        <option value="manual">Manual — Pause with an Approval Card before sending</option>
                      </select>
                    </label>
                    <label className="space-y-1 sm:col-span-2">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        FEEDBACK RELAY URL (ZERO-SETUP FOR TESTERS — RECOMMENDED)
                      </span>
                      <input
                        data-testid="feedback-relay-url"
                        type="url"
                        value={draft.advanced.feedbackRelayUrl ?? ''}
                        onChange={(e) => updateSection('advanced', { feedbackRelayUrl: e.target.value })}
                        placeholder="https://command-center-feedback-relay.<account>.workers.dev"
                        className="w-full px-2 py-1.5 border outline-none font-mono-tech text-[11px]"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        FEEDBACK GITHUB REPOSITORY (OWNER/REPO)
                      </span>
                      <input
                        type="text"
                        value={draft.advanced.feedbackGithubRepo ?? ''}
                        onChange={(e) => updateSection('advanced', { feedbackGithubRepo: e.target.value })}
                        placeholder="owner/repo"
                        className="w-full px-2 py-1.5 border outline-none font-mono-tech text-[11px]"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        GITHUB TOKEN VAULT HANDLE (OPTIONAL)
                      </span>
                      <input
                        type="text"
                        value={draft.advanced.feedbackGithubVaultHandle ?? ''}
                        onChange={(e) => updateSection('advanced', { feedbackGithubVaultHandle: e.target.value })}
                        placeholder="github-pat (optional if gh CLI is not logged in)"
                        className="w-full px-2 py-1.5 border outline-none font-mono-tech text-[11px]"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                  </div>
                </section>

                {diskUsage && (
                  <section className="p-3 border control-radius space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                    <div className="flex items-center justify-between font-mono-tech text-[10.5px]">
                      <span className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--accent-primary)' }}>
                        <HardDrive className="w-3.5 h-3.5" />
                        DISK USAGE BREAKDOWN
                      </span>
                      <span style={{ color: 'var(--text-primary)' }}>{formatBytes(diskUsage.totalBytes)}</span>
                    </div>
                    {(
                      [
                        { label: 'SQLite Database', bytes: diskUsage.sqliteBytes },
                        { label: 'Chat Uploads', bytes: diskUsage.uploadsBytes },
                        { label: 'Wallpapers / Backgrounds', bytes: diskUsage.backgroundsBytes },
                        { label: 'Browser Profiles', bytes: diskUsage.browserProfilesBytes },
                        { label: 'Isolated Desktop Homes', bytes: diskUsage.desktopHomesBytes ?? 0 },
                        { label: 'Backups', bytes: diskUsage.backupsBytes },
                      ] as const
                    ).map((row) => {
                      const pct = diskUsage.totalBytes > 0 ? Math.min(100, (row.bytes / diskUsage.totalBytes) * 100) : 0;
                      return (
                        <div key={row.label} className="space-y-0.5">
                          <div className="flex justify-between font-mono-tech text-[10px]">
                            <span style={{ color: 'var(--text-secondary)' }}>{row.label}</span>
                            <span style={{ color: 'var(--text-muted)' }}>{formatBytes(row.bytes)}</span>
                          </div>
                          <div className="h-1.5 w-full rounded overflow-hidden" style={{ backgroundColor: 'var(--bg-input)' }}>
                            <div className="h-full" style={{ width: `${Math.max(row.bytes > 0 ? 2 : 0, pct)}%`, backgroundColor: 'var(--accent-primary)' }} />
                          </div>
                        </div>
                      );
                    })}
                  </section>
                )}

                <section className="flex flex-wrap gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <input
                    ref={importFileRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImport(f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void handleExport()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                  >
                    <Download className="w-3.5 h-3.5" />
                    EXPORT SETTINGS JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => importFileRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    IMPORT SETTINGS JSON
                  </button>
                </section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
