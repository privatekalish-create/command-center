import { useEffect, useRef, useState } from 'react';
import {
  formatReasoningEffortLabel,
  type AgentApprovalMode,
  type AgentIconId,
  type AgentRecord,
  type AgentStatus,
  type BrowserProfileRecord,
  type ComposioStatusSnapshot,
  type ContainerEngineHealthStatus,
  type EnvironmentMode,
  type ImportAgentReport,
  type ModelCatalogEntry,
  type ProviderRecord,
  type ReasoningEffort,
  type SharedFolderMountMode,
} from '@command-center/shared';
import { AlertTriangle, FileUp, Globe, Lock, Monitor, MousePointerClick, RefreshCw, ShieldAlert, Trash2, X } from 'lucide-react';
import { api } from '../../lib/api.js';
import {
  buildMirroredPortraitPayload,
  composePortraitFrame,
  createSeededPortraitForAgent,
  deleteSavedAgentPortrait,
  quantizeAndEncodeRgbaToDataUrl,
  resolveAgentPortrait,
  saveAgentPortrait,
  type MirroredPixelPortrait,
  type PixelPortraitConfig,
} from '../../lib/pixelPortraits/index.js';
import { AGENT_ICON_CATALOG, AgentAvatarIcon, getAgentIconMeta } from '../icons/AgentAvatarIcon.js';
import { PortraitStudio } from '../portraits/PortraitStudio.js';

function buildSnapshotPngDataUrl(config: PixelPortraitConfig): string | undefined {
  if (config.customSpriteDataUrl) {
    return undefined;
  }
  const frame = composePortraitFrame(config, 'idle', 0);
  const encoded = quantizeAndEncodeRgbaToDataUrl(frame.rgba, frame.width, frame.height, {
    palette: config.palette,
  });
  return encoded.pngDataUrl;
}

function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

interface AgentModalProps {
  open: boolean;
  editingAgent: AgentRecord | null;
  providers: ProviderRecord[];
  browserProfiles?: BrowserProfileRecord[];
  initialSection?: 'general' | 'portrait';
  initialMode?: 'create' | 'edit' | 'import';
  onClose: () => void;
  onSaved: (agent: AgentRecord) => Promise<void>;
  onPortraitSaved?: (updatedAgent: AgentRecord) => void;
  onDeleted: (agentId: string) => Promise<void>;
}

export function AgentModal(props: AgentModalProps) {
  const [wasOpen, setWasOpen] = useState(false);
  const [openSession, setOpenSession] = useState(0);

  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) {
      setOpenSession((c) => c + 1);
    }
  }

  if (!props.open) return null;

  return (
    <AgentModalInner
      key={`${openSession}:${props.editingAgent?.id ?? 'new'}:${props.initialMode ?? 'default'}`}
      {...props}
    />
  );
}

function AgentModalInner({
  open,
  editingAgent,
  providers,
  browserProfiles = [],
  initialSection = 'general',
  initialMode,
  onClose,
  onSaved,
  onPortraitSaved,
  onDeleted,
}: AgentModalProps) {
  const [modalMode, setModalMode] = useState<'create' | 'import'>(() =>
    !editingAgent && initialMode === 'import' ? 'import' : 'create',
  );
  const [importRawContent, setImportRawContent] = useState('');
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importNameOverride, setImportNameOverride] = useState('');
  const [importProviderOverride, setImportProviderOverride] = useState('');
  const [importEnvMode, setImportEnvMode] = useState<EnvironmentMode>('native');
  const [importPreview, setImportPreview] = useState<ImportAgentReport | null>(null);
  const [importBusy, setImportBusy] = useState<'preview' | 'confirm' | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const [name, setName] = useState(() => editingAgent?.name ?? '');
  const [division, setDivision] = useState(() => editingAgent?.division ?? 'Operations');
  const [role, setRole] = useState(() => editingAgent?.role ?? 'Specialist Agent');
  const [icon, setIcon] = useState<AgentIconId>(() => editingAgent?.icon ?? 'terminal-dev');
  const [previewStatus, setPreviewStatus] = useState<AgentStatus>('executing');
  const [confirmDeleteAgent, setConfirmDeleteAgent] = useState(false);
  const [primaryProviderId, setPrimaryProviderId] = useState<string>(
    () => editingAgent?.primaryProviderId ?? providers[0]?.id ?? '',
  );
  const [fallbackProviderId, setFallbackProviderId] = useState<string>(
    () => editingAgent?.fallbackProviderId ?? '',
  );
  const [modelOverride, setModelOverride] = useState(() => editingAgent?.modelOverride ?? '');
  const [modelSearch, setModelSearch] = useState('');
  const [useCustomModel, setUseCustomModel] = useState(() => {
    if (!editingAgent?.modelOverride) return false;
    const prov = providers.find((p) => p.id === editingAgent.primaryProviderId);
    const knownIds = new Set([
      ...(prov?.modelCatalog?.map((m) => m.id) ?? []),
      ...(prov?.availableModels ?? []),
    ]);
    return !knownIds.has(editingAgent.modelOverride);
  });
  const [reasoningEffort, setReasoningEffort] = useState<'' | ReasoningEffort>(
    () => (editingAgent?.reasoningEffort as ReasoningEffort | null) ?? '',
  );
  const [privacyStrict, setPrivacyStrict] = useState(() => editingAgent?.privacyStrict ?? false);
  const [approvalMode, setApprovalMode] = useState<AgentApprovalMode>(
    () => editingAgent?.approvalMode ?? 'inherit_global',
  );
  const [maxToolSteps, setMaxToolSteps] = useState(() => {
    const rawMaxSteps = editingAgent?.toolPolicy?.maxToolSteps;
    return typeof rawMaxSteps === 'number' && Number.isFinite(rawMaxSteps)
      ? Math.max(1, Math.min(100, Math.round(rawMaxSteps)))
      : 20;
  });
  const [createIsolatedBrowser, setCreateIsolatedBrowser] = useState(true);
  const [autoApproveBenignBrowserClicks, setAutoApproveBenignBrowserClicks] = useState(() =>
    Boolean(editingAgent?.toolPolicy?.autoApproveBenignBrowserClicks),
  );
  const [allowHostDesktopControl, setAllowHostDesktopControl] = useState(() =>
    Boolean(editingAgent?.toolPolicy?.allowHostDesktopControl),
  );
  const [compactMode, setCompactMode] = useState<'inherit' | 'custom'>(() => {
    const cc = editingAgent?.toolPolicy?.contextCompaction as { mode?: string } | undefined;
    return cc?.mode === 'custom' ? 'custom' : 'inherit';
  });
  const [compactThresholdPct, setCompactThresholdPct] = useState(() => {
    const cc = editingAgent?.toolPolicy?.contextCompaction as { compactThresholdPercent?: number } | undefined;
    return typeof cc?.compactThresholdPercent === 'number' ? cc.compactThresholdPercent : 60;
  });
  const [compactKeepTurns, setCompactKeepTurns] = useState(() => {
    const cc = editingAgent?.toolPolicy?.contextCompaction as { keepRecentTurns?: number } | undefined;
    return typeof cc?.keepRecentTurns === 'number' ? cc.keepRecentTurns : 8;
  });
  const [excludeFromAutoReset, setExcludeFromAutoReset] = useState(() => {
    const cc = editingAgent?.toolPolicy?.contextCompaction as { excludeFromAutoReset?: boolean } | undefined;
    return Boolean(cc?.excludeFromAutoReset);
  });
  const [envMode, setEnvMode] = useState<EnvironmentMode>(() => editingAgent?.environment?.mode ?? 'native');
  const [mountSharedFolder, setMountSharedFolder] = useState<SharedFolderMountMode>(
    () => editingAgent?.environment?.mountSharedFolder ?? 'none',
  );
  const [envIdleMinutes, setEnvIdleMinutes] = useState<string>(() =>
    editingAgent?.environment?.idleTimeoutMinutes != null
      ? String(editingAgent.environment.idleTimeoutMinutes)
      : '',
  );
  const [envMemoryMb, setEnvMemoryMb] = useState<string>(() =>
    editingAgent?.environment?.memoryLimitMb != null
      ? String(editingAgent.environment.memoryLimitMb)
      : '',
  );
  const [envCpuCores, setEnvCpuCores] = useState<string>(() =>
    editingAgent?.environment?.cpuCores != null
      ? String(editingAgent.environment.cpuCores)
      : '',
  );
  const [envEngineHealth, setEnvEngineHealth] = useState<ContainerEngineHealthStatus | null>(null);
  const [installingPodman, setInstallingPodman] = useState(false);
  const [podmanNotice, setPodmanNotice] = useState<string | null>(null);
  const [browserProfileId, setBrowserProfileId] = useState<string>(() => editingAgent?.browserProfileId ?? '');
  const [composioStatus, setComposioStatus] = useState<ComposioStatusSnapshot | null>(null);
  const [composioMode, setComposioMode] = useState<'inherit' | 'enabled' | 'disabled'>(() => {
    const comp = editingAgent?.toolPolicy?.composio as { mode?: string } | undefined;
    return comp?.mode === 'enabled' ? 'enabled' : comp?.mode === 'disabled' ? 'disabled' : 'inherit';
  });
  const [composioToolkits, setComposioToolkits] = useState<string[]>(() => {
    const comp = editingAgent?.toolPolicy?.composio as { allowedToolkits?: string[] } | undefined;
    return Array.isArray(comp?.allowedToolkits) ? comp.allowedToolkits : [];
  });
  const [soulMd, setSoulMd] = useState('');
  const [saving, setSaving] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [refreshedCatalogByProvider, setRefreshedCatalogByProvider] = useState<Record<string, ModelCatalogEntry[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [draftPortrait, setDraftPortrait] = useState<PixelPortraitConfig>(() =>
    editingAgent
      ? resolveAgentPortrait(editingAgent)
      : createSeededPortraitForAgent({ name: '', role: 'Specialist Agent', icon: 'terminal-dev' }),
  );
  const [savedPixelPortrait, setSavedPixelPortrait] = useState<MirroredPixelPortrait | null>(() => {
    if (
      editingAgent?.toolPolicy &&
      typeof editingAgent.toolPolicy === 'object' &&
      'pixelPortrait' in editingAgent.toolPolicy &&
      editingAgent.toolPolicy.pixelPortrait &&
      typeof editingAgent.toolPolicy.pixelPortrait === 'object'
    ) {
      return editingAgent.toolPolicy.pixelPortrait as MirroredPixelPortrait;
    }
    return null;
  });
  const [savingPortrait, setSavingPortrait] = useState(false);
  const [portraitSaveNotice, setPortraitSaveNotice] = useState<string | null>(null);
  const [portraitSaveError, setPortraitSaveError] = useState<string | null>(null);
  const portraitTouchedRef = useRef(false);
  const portraitSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void api
      .getComposioStatus(false)
      .then(setComposioStatus)
      .catch(() => setComposioStatus(null));
  }, []);

  // Keep seeded draft portrait responsive while creating a new agent unless user edited Portrait Studio
  useEffect(() => {
    if (!open || editingAgent || portraitTouchedRef.current) return;
    setDraftPortrait(
      createSeededPortraitForAgent({
        name: name.trim(),
        role: role.trim() || 'Specialist Agent',
        icon,
      }),
    );
  }, [open, editingAgent, name, role, icon]);

  // Scroll directly to the Portrait Studio section when opened via portrait click
  useEffect(() => {
    if (open && initialSection === 'portrait') {
      portraitSectionRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
    }
  }, [open, initialSection, editingAgent?.id]);

  // Non-destructively fill initial provider when creating if list loads after modal opens
  useEffect(() => {
    if (!open || editingAgent || primaryProviderId || providers.length === 0) return;
    setPrimaryProviderId(providers[0].id);
  }, [open, editingAgent, primaryProviderId, providers]);

  // Check Tier 2 container engine readiness when Isolated Desktop is selected
  useEffect(() => {
    if (!open || envMode !== 'isolated_desktop') return;
    setPodmanNotice(null);
    void api
      .getContainerEngineHealth()
      .then(setEnvEngineHealth)
      .catch(() => setEnvEngineHealth(null));
  }, [open, envMode]);

  if (!open) return null;

  const handleSavePortraitToAgent = async () => {
    if (!editingAgent) return;
    setSavingPortrait(true);
    setPortraitSaveNotice(null);
    setPortraitSaveError(null);
    try {
      const savedLocal = saveAgentPortrait(editingAgent.id, draftPortrait);
      const snapshotPngDataUrl = buildSnapshotPngDataUrl(savedLocal);
      const mirrored = buildMirroredPortraitPayload(savedLocal, snapshotPngDataUrl);
      const updated = await api.updateAgent(editingAgent.id, {
        toolPolicy: {
          ...(editingAgent.toolPolicy ?? {}),
          pixelPortrait: mirrored,
        },
      });
      setSavedPixelPortrait(mirrored);
      setPortraitSaveNotice('Portrait saved to agent.');
      onPortraitSaved?.(updated);
    } catch (err) {
      setPortraitSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPortrait(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Agent name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const snapshotPngDataUrl = buildSnapshotPngDataUrl(draftPortrait);
      const mirrored = buildMirroredPortraitPayload(draftPortrait, snapshotPngDataUrl);
      if (editingAgent) {
        saveAgentPortrait(editingAgent.id, draftPortrait);
        const updated = await api.updateAgent(editingAgent.id, {
          name: name.trim(),
          division: division.trim() || 'Command',
          role: role.trim() || 'Specialist Agent',
          icon,
          primaryProviderId: primaryProviderId || null,
          fallbackProviderId: fallbackProviderId || null,
          modelOverride: modelOverride.trim() || null,
          reasoningEffort: reasoningEffort || null,
          browserProfileId: browserProfileId || null,
          privacyStrict,
          approvalMode,
          allowHostDesktopControl,
          environment: {
            mode: envMode,
            mountSharedFolder,
            idleTimeoutMinutes: envIdleMinutes.trim() ? Math.max(1, Number(envIdleMinutes)) : null,
            memoryLimitMb: envMemoryMb.trim() ? Math.max(512, Number(envMemoryMb)) : null,
            cpuCores: envCpuCores.trim() ? Math.max(0.5, Number(envCpuCores)) : null,
          },
          toolPolicy: {
            ...(editingAgent.toolPolicy ?? {}),
            ...(savedPixelPortrait ? { pixelPortrait: savedPixelPortrait } : {}),
            pixelPortrait: mirrored,
            autoApproveBenignBrowserClicks,
            allowHostDesktopControl,
            maxToolSteps: Math.max(1, Math.min(100, Math.round(maxToolSteps || 20))),
            composio: {
              ...((editingAgent.toolPolicy?.composio as Record<string, unknown> | undefined) ?? {}),
              mode: composioMode,
              allowedToolkits: composioToolkits,
            },
            contextCompaction:
              compactMode === 'custom'
                ? {
                    mode: 'custom',
                    autoCompactEnabled: true,
                    compactThresholdPercent: compactThresholdPct,
                    keepRecentTurns: compactKeepTurns,
                    excludeFromAutoReset,
                  }
                : { mode: 'inherit', excludeFromAutoReset },
          },
        });
        await onSaved(updated);
      } else {
        const created = await api.createAgent({
          name: name.trim(),
          division: division.trim() || 'Command',
          role: role.trim() || 'Specialist Agent',
          icon,
          primaryProviderId: primaryProviderId || null,
          fallbackProviderId: fallbackProviderId || null,
          modelOverride: modelOverride.trim() || null,
          reasoningEffort: reasoningEffort || null,
          browserProfileId: browserProfileId || null,
          privacyStrict,
          approvalMode,
          createIsolatedBrowser: browserProfileId ? false : createIsolatedBrowser,
          autoApproveBenignBrowserClicks,
          allowHostDesktopControl,
          maxToolSteps: Math.max(1, Math.min(100, Math.round(maxToolSteps || 20))),
          environment: {
            mode: envMode,
            mountSharedFolder,
            idleTimeoutMinutes: envIdleMinutes.trim() ? Math.max(1, Number(envIdleMinutes)) : null,
            memoryLimitMb: envMemoryMb.trim() ? Math.max(512, Number(envMemoryMb)) : null,
            cpuCores: envCpuCores.trim() ? Math.max(0.5, Number(envCpuCores)) : null,
          },
          soulMd: soulMd.trim() || undefined,
        });
        saveAgentPortrait(created.id, draftPortrait);
        const finalCreated = await api.updateAgent(created.id, {
          toolPolicy: {
            ...(created.toolPolicy ?? {}),
            pixelPortrait: mirrored,
          },
        });
        await onSaved(finalCreated);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingAgent) return;
    setSaving(true);
    try {
      await api.deleteAgent(editingAgent.id);
      deleteSavedAgentPortrait(editingAgent.id);
      await onDeleted(editingAgent.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const buildImportOverrides = () => {
    const overrides: {
      name?: string;
      primaryProviderId?: string | null;
      environmentMode?: EnvironmentMode;
    } = {};
    if (importNameOverride.trim()) overrides.name = importNameOverride.trim();
    if (importProviderOverride) overrides.primaryProviderId = importProviderOverride;
    if (importEnvMode !== 'native') overrides.environmentMode = importEnvMode;
    return Object.keys(overrides).length > 0 ? overrides : undefined;
  };

  const handleImportFile = async (file: File) => {
    setImportError(null);
    try {
      const text = await file.text();
      setImportFileName(file.name);
      setImportRawContent(text);
      setImportPreview(null);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to read file.');
    }
  };

  const handlePreviewImport = async () => {
    if (!importRawContent.trim()) {
      setImportError('Paste JSON or Markdown content, or upload a .json / .md file first.');
      return;
    }
    setImportBusy('preview');
    setImportError(null);
    try {
      const report = await api.importAgent({
        rawContent: importRawContent,
        overrides: buildImportOverrides(),
        dryRun: true,
      });
      setImportPreview(report);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(null);
    }
  };

  const handleConfirmImport = async () => {
    if (!importRawContent.trim()) {
      setImportError('Paste JSON or Markdown content, or upload a .json / .md file first.');
      return;
    }
    setImportBusy('confirm');
    setImportError(null);
    try {
      const report = await api.importAgent({
        rawContent: importRawContent,
        overrides: buildImportOverrides(),
        dryRun: false,
      });
      if (report.agent) {
        await onSaved(report.agent);
      }
      onClose();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(null);
    }
  };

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
        aria-label={editingAgent ? `Edit ${editingAgent.name}` : 'Create Agent'}
        className="w-full max-w-3xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div
          className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-[-0.015em] truncate" style={{ color: 'var(--text-primary)' }}>
              {editingAgent ? `Edit ${editingAgent.name}` : modalMode === 'import' ? 'Import External Agent' : 'Create Agent'}
            </h2>
            <p className="text-[12px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
              {modalMode === 'import' && !editingAgent
                ? 'Import OpenBot JSON, generic JSON, or Markdown agent definitions with transparent tool & memory mapping.'
                : 'Configure identity, model routing, environment isolation, and compaction policy.'}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {!editingAgent && (
              <div className="flex items-center border control-radius overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  data-testid="agent-modal-tab-create"
                  onClick={() => setModalMode('create')}
                  className="px-2.5 py-1 font-mono-tech text-[10px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: modalMode === 'create' ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                    color: modalMode === 'create' ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                >
                  CREATE
                </button>
                <button
                  type="button"
                  data-testid="agent-modal-tab-import"
                  onClick={() => setModalMode('import')}
                  className="px-2.5 py-1 font-mono-tech text-[10px] font-semibold cursor-pointer border-l"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: modalMode === 'import' ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                    color: modalMode === 'import' ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                >
                  IMPORT AGENT
                </button>
              </div>
            )}
            <button
              type="button"
              aria-label="Close agent modal"
              onClick={onClose}
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {!editingAgent && modalMode === 'import' ? (
          <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs" data-testid="agent-import-panel">
            {importError && (
              <div
                className="p-2.5 border text-xs"
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  borderColor: 'var(--status-danger)',
                  color: 'var(--status-danger)',
                }}
              >
                {importError}
              </div>
            )}

            <div className="p-3 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <div className="font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                    PASTE DEFINITION OR UPLOAD FILE (.JSON / .MD)
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Supports OpenBot JSON, generic agent JSON, or Markdown system prompts (with optional YAML frontmatter).
                  </div>
                </div>
                <div>
                  <input
                    ref={importFileInputRef}
                    type="file"
                    accept=".json,.md,.markdown,.txt"
                    className="hidden"
                    data-testid="agent-import-file-input"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImportFile(f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => importFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    {importFileName ? `LOADED: ${importFileName}` : 'UPLOAD .JSON / .MD'}
                  </button>
                </div>
              </div>
              <textarea
                rows={8}
                data-testid="agent-import-textarea"
                value={importRawContent}
                onChange={(e) => {
                  setImportRawContent(e.target.value);
                  setImportPreview(null);
                }}
                placeholder={'{\n  "name": "Research Scout",\n  "role": "Market & Technical Analyst",\n  "systemPrompt": "You are...",\n  "tools": ["web_search", "memory_save"],\n  "memories": ["Prefers concise bullet summaries"]\n}'}
                className="w-full p-2.5 border font-mono-tech text-[11px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1">
                <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>NAME OVERRIDE (OPT)</span>
                <input
                  value={importNameOverride}
                  onChange={(e) => {
                    setImportNameOverride(e.target.value);
                    setImportPreview(null);
                  }}
                  placeholder="Keep imported name"
                  className="w-full px-2.5 py-1.5 border outline-none"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                />
              </label>
              <label className="space-y-1">
                <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>PROVIDER OVERRIDE (OPT)</span>
                <select
                  value={importProviderOverride}
                  onChange={(e) => {
                    setImportProviderOverride(e.target.value);
                    setImportPreview(null);
                  }}
                  className="w-full px-2 py-1.5 border outline-none"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                >
                  <option value="">Auto-match from import</option>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>ENVIRONMENT MODE</span>
                <select
                  value={importEnvMode}
                  onChange={(e) => {
                    setImportEnvMode(e.target.value as EnvironmentMode);
                    setImportPreview(null);
                  }}
                  className="w-full px-2 py-1.5 border outline-none"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                >
                  <option value="native">Sandboxed Host (Tier 1)</option>
                  <option value="isolated_desktop">Isolated Desktop VM (Tier 2)</option>
                </select>
              </label>
            </div>

            {importPreview && (
              <div
                className="p-3.5 border control-radius space-y-3"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}
                data-testid="agent-import-preview-panel"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                    IMPORT PREVIEW — {importPreview.preview.name}
                  </div>
                  <span
                    className="px-2 py-0.5 border font-mono-tech text-[9.5px] uppercase"
                    style={{ borderColor: 'var(--border-default)', color: 'var(--status-success)', backgroundColor: 'var(--status-success-bg)' }}
                  >
                    FORMAT: {importPreview.detectedFormat.replace('_', ' ')}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="p-2 border" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-panel)' }}>
                    <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>SLUG</div>
                    <div className="font-mono-tech truncate">{importPreview.preview.slug}</div>
                  </div>
                  <div className="p-2 border" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-panel)' }}>
                    <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>TEAM / ROLE</div>
                    <div className="truncate">{importPreview.preview.division} · {importPreview.preview.role}</div>
                  </div>
                  <div className="p-2 border" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-panel)' }}>
                    <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>MODEL</div>
                    <div className="font-mono-tech truncate">{importPreview.preview.modelOverride ?? 'Default'}</div>
                  </div>
                  <div className="p-2 border" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-panel)' }}>
                    <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>MEMORIES</div>
                    <div className="font-mono-tech">{importPreview.importedMemoriesCount} archive item(s)</div>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                    MAPPED TOOLS ({importPreview.mappedTools.length})
                  </div>
                  {importPreview.mappedTools.length === 0 ? (
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Default built-in toolset</div>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {importPreview.mappedTools.map((t) => (
                        <span key={t} className="px-1.5 py-0.5 border font-mono-tech text-[9.5px]" style={{ borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {importPreview.unmappedTools.length > 0 && (
                  <div className="p-2 border space-y-1" style={{ borderColor: 'var(--status-warning-border)', backgroundColor: 'var(--status-warning-bg)' }} data-testid="agent-import-unmapped-tools">
                    <div className="font-mono-tech text-[9.5px] font-semibold" style={{ color: 'var(--status-warning-text)' }}>
                      UNMAPPED TOOLS ({importPreview.unmappedTools.length}) — NOT IMPORTED
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {importPreview.unmappedTools.map((t) => (
                        <span key={t} className="px-1.5 py-0.5 border font-mono-tech text-[9.5px]" style={{ borderColor: 'var(--status-warning-border)', color: 'var(--status-warning-text)' }}>
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {importPreview.warnings.length > 0 && (
                  <div className="p-2 border space-y-1" style={{ borderColor: 'var(--status-warning-border)', backgroundColor: 'var(--status-warning-bg)' }} data-testid="agent-import-warnings">
                    <div className="flex items-center gap-1 font-mono-tech text-[9.5px] font-semibold" style={{ color: 'var(--status-warning-text)' }}>
                      <AlertTriangle className="w-3 h-3" />
                      WARNINGS ({importPreview.warnings.length})
                    </div>
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px]" style={{ color: 'var(--status-warning-text)' }}>
                      {importPreview.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <div className="pt-2 flex items-center justify-end gap-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 border font-mono-tech text-[10px] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                CANCEL
              </button>
              <button
                type="button"
                data-testid="agent-import-preview-btn"
                disabled={importBusy !== null || !importRawContent.trim()}
                onClick={() => void handlePreviewImport()}
                className="px-3.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--accent-primary)',
                }}
              >
                {importBusy === 'preview' ? 'PREVIEWING...' : 'PREVIEW IMPORT'}
              </button>
              <button
                type="button"
                data-testid="agent-import-confirm-btn"
                disabled={importBusy !== null || !importRawContent.trim()}
                onClick={() => void handleConfirmImport()}
                className="px-4 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--accent-bg-strong)',
                  borderColor: 'var(--border-focus)',
                  color: 'var(--accent-primary)',
                }}
              >
                {importBusy === 'confirm' ? 'IMPORTING...' : 'CONFIRM IMPORT'}
              </button>
            </div>
          </div>
        ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {error && (
            <div
              className="p-2 border text-xs"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger)',
                color: 'var(--status-danger)',
              }}
            >
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                AGENT NAME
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
                placeholder="e.g. Analyst"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                TEAM
              </span>
              <input
                value={division}
                onChange={(e) => setDivision(e.target.value)}
                className="w-full px-2.5 py-1.5 border outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
                placeholder="Operations / Engineering / Research"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
              ROLE / SPECIALIZATION
            </span>
            <input
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="w-full px-2.5 py-1.5 border outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
              placeholder="e.g. Code Review & Systems Architecture"
            />
          </label>

          {/* 16-Bit Pixel Portrait Studio */}
          <div id="agent-modal-portrait-section" data-testid="portrait-studio-section" ref={portraitSectionRef}>
            <PortraitStudio
              key={editingAgent?.id ?? 'new'}
              draftPortrait={draftPortrait}
              onChange={(next) => {
                portraitTouchedRef.current = true;
                setPortraitSaveNotice(null);
                setPortraitSaveError(null);
                setDraftPortrait(next);
              }}
              agentId={editingAgent?.id ?? null}
              agentName={name.trim() || editingAgent?.name || 'Agent'}
              canSaveDirectly={Boolean(editingAgent)}
              onSaveToAgent={handleSavePortraitToAgent}
              savingToAgent={savingPortrait}
              saveNotice={portraitSaveNotice}
              saveError={portraitSaveError}
            />
          </div>

          {/* Collapsible Fallback Icon (SVG) Picker (20 Original Command Center Icons) */}
          <details
            className="p-3 border control-radius"
            style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
          >
            <summary
              className="cursor-pointer select-none flex items-center justify-between gap-2 font-mono-tech text-[10px] tracking-[0.14em]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span className="flex items-center gap-2">
                <AgentAvatarIcon icon={icon} status={previewStatus} size={22} forceSvgFallback />
                <span>Fallback Icon (SVG) — {getAgentIconMeta(icon).label}</span>
              </span>
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {AGENT_ICON_CATALOG.length} icons
              </span>
            </summary>

            <div className="mt-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <AgentAvatarIcon icon={icon} status={previewStatus} size={40} showBadge forceSvgFallback />
                  <div className="min-w-0">
                    <div className="font-mono-tech text-[10px] tracking-[0.14em]" style={{ color: 'var(--accent-primary)' }}>
                      FALLBACK ICON (SVG) ({AGENT_ICON_CATALOG.length} ANIMATED)
                    </div>
                    <div className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {getAgentIconMeta(icon).label}
                    </div>
                    <div className="font-mono-tech text-[10px]" style={{ color: 'var(--status-success)' }}>
                      {previewStatus === 'executing'
                        ? `WORKING: ${getAgentIconMeta(icon).workingHint}`
                        : previewStatus === 'awaiting_auth'
                          ? 'STATE: Awaiting approval'
                          : 'STATE: Idle'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1" role="group" aria-label="Preview fallback icon animation state">
                  {(
                    [
                      { id: 'idle', label: 'IDLE' },
                      { id: 'executing', label: 'WORKING' },
                      { id: 'awaiting_auth', label: 'AUTH' },
                    ] as const
                  ).map((mode) => {
                    const active = previewStatus === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() => setPreviewStatus(mode.id)}
                        className="px-2 py-1 border font-mono-tech text-[9.5px] cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                          borderColor: active ? 'var(--border-focus)' : 'var(--border-subtle)',
                          color:
                            active
                              ? mode.id === 'executing'
                                ? 'var(--status-success)'
                                : mode.id === 'awaiting_auth'
                                  ? 'var(--status-danger)'
                                  : 'var(--accent-primary)'
                              : 'var(--text-muted)',
                        }}
                      >
                        {mode.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-4 sm:grid-cols-5 gap-1.5" role="radiogroup" aria-label="Select fallback SVG icon">
                {AGENT_ICON_CATALOG.map((item) => {
                  const selected = item.id === icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-label={`${item.label} (${item.workingHint})`}
                      aria-pressed={selected}
                      onClick={() => setIcon(item.id)}
                      className="flex flex-col items-center gap-1 p-1.5 border control-radius cursor-pointer transition-colors hover:brightness-115"
                      style={{
                        backgroundColor: selected ? 'var(--accent-bg)' : 'var(--bg-input)',
                        borderColor: selected ? 'var(--border-focus)' : 'var(--border-subtle)',
                      }}
                    >
                      <AgentAvatarIcon icon={item.id} status={previewStatus} size={32} forceSvgFallback />
                      <span
                        className="font-mono-tech text-[8.5px] leading-tight text-center truncate w-full"
                        style={{ color: selected ? 'var(--accent-primary)' : 'var(--text-secondary)' }}
                      >
                        {item.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </details>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                PRIMARY PROVIDER
              </span>
              <select
                value={primaryProviderId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setPrimaryProviderId(nextId);
                  setModelOverride('');
                  setModelSearch('');
                  setUseCustomModel(false);
                  setReasoningEffort('');
                }}
                className="w-full px-2 py-1.5 border outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="">-- Unassigned --</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                BACKUP / FALLBACK MODEL
              </span>
              <select
                value={fallbackProviderId}
                onChange={(e) => setFallbackProviderId(e.target.value)}
                className="w-full px-2 py-1.5 border outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="">None</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <span className="block text-[10px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                Default None — never spends another provider&apos;s quota unless explicitly configured.
              </span>
            </label>
          </div>

          {(() => {
            const selectedProv = providers.find((p) => p.id === primaryProviderId) ?? null;
            const catalog =
              (primaryProviderId ? refreshedCatalogByProvider[primaryProviderId] : undefined) ??
              selectedProv?.modelCatalog ??
              [];
            const catalogIds = new Set(catalog.map((m) => m.id));
            const extraModels = (selectedProv?.availableModels ?? []).filter((id) => !catalogIds.has(id));
            const handleRefreshModels = async () => {
              if (!primaryProviderId || refreshingModels) return;
              setRefreshingModels(true);
              setError(null);
              try {
                const res = await api.refreshProviderModels(primaryProviderId);
                if (res.models.length > 0) {
                  setRefreshedCatalogByProvider((prev) => ({ ...prev, [primaryProviderId]: res.models }));
                }
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              } finally {
                setRefreshingModels(false);
              }
            };
            const activeModelId =
              modelOverride ||
              (typeof selectedProv?.config?.model === 'string' ? selectedProv.config.model : '') ||
              '';
            const selectedCatalogEntry =
              catalog.find((m) => m.id === activeModelId) ??
              (modelOverride ? catalog.find((m) => m.id === modelOverride) : undefined);
            const supportsReasoning = Boolean(
              selectedCatalogEntry?.supportsReasoningEffort ?? selectedProv?.supportsReasoningEffort,
            );
            const reasoningLevels: ReasoningEffort[] =
              selectedCatalogEntry?.reasoningLevels && selectedCatalogEntry.reasoningLevels.length > 0
                ? selectedCatalogEntry.reasoningLevels
                : ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
            const defaultModelId =
              typeof selectedProv?.config?.model === 'string' && selectedProv.config.model.trim()
                ? selectedProv.config.model.trim()
                : '';
            const defaultCatalogEntry = defaultModelId
              ? catalog.find((m) => m.id.toLowerCase() === defaultModelId.toLowerCase())
              : undefined;
            const defaultModelDisplay = defaultCatalogEntry?.label
              ? defaultCatalogEntry.label
              : defaultModelId
                ? defaultModelId.replace(/^accounts\/[^/]+\/models\//, '')
                : '';
            const defaultModelLabel = defaultModelDisplay
              ? `Provider Default (${defaultModelDisplay})`
              : 'Provider Default';
            const totalModels = catalog.length + extraModels.length;
            const showModelFilter = totalModels > 10;
            const query = modelSearch.trim().toLowerCase();
            const filteredCatalog = query
              ? catalog.filter((m) => {
                  if (modelOverride && m.id === modelOverride) return true;
                  if (m.id.toLowerCase().includes(query)) return true;
                  if (m.label && m.label.toLowerCase().includes(query)) return true;
                  if (query.includes('vision') && m.supportsVision) return true;
                  if (query.includes('reasoning') && m.supportsReasoningEffort) return true;
                  return false;
                })
              : catalog;
            const filteredExtras = query
              ? extraModels.filter(
                  (id) => (modelOverride && id === modelOverride) || id.toLowerCase().includes(query),
                )
              : extraModels;
            const shownModels = filteredCatalog.length + filteredExtras.length;
            const selectValue = useCustomModel ? '__custom__' : modelOverride;

            return (
              <div className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="block space-y-1">
                    <span className="flex items-center justify-between gap-2 font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                      <span>
                        MODEL{query && showModelFilter ? ` (${shownModels}/${totalModels})` : ''}
                      </span>
                      {primaryProviderId && (
                        <button
                          type="button"
                          data-testid="agent-modal-refresh-models-btn"
                          disabled={refreshingModels}
                          onClick={(e) => {
                            e.preventDefault();
                            void handleRefreshModels();
                          }}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[9px] tracking-wider cursor-pointer disabled:opacity-50"
                          style={{
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--accent-primary)',
                            backgroundColor: 'var(--bg-elevated)',
                          }}
                          title="Fetch latest models from this provider without clearing your form"
                        >
                          <RefreshCw className={`w-2.5 h-2.5 ${refreshingModels ? 'animate-spin' : ''}`} />
                          {refreshingModels ? 'REFRESHING...' : 'REFRESH'}
                        </button>
                      )}
                    </span>
                    {showModelFilter && (
                      <input
                        type="search"
                        aria-label="Filter models"
                        data-testid="agent-modal-model-filter"
                        value={modelSearch}
                        onChange={(e) => setModelSearch(e.target.value)}
                        placeholder={`Filter ${totalModels} models (e.g. deepseek, qwen, kimi, vision)...`}
                        className="w-full px-2 py-1 border outline-none font-mono-tech text-[10.5px]"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                    )}
                    <select
                      aria-label="Model"
                      value={selectValue}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__custom__') {
                          setUseCustomModel(true);
                        } else {
                          setUseCustomModel(false);
                          setModelOverride(val);
                          const targetId = val || defaultModelId;
                          const entry = catalog.find((m) => m.id === targetId);
                          if (entry && !entry.supportsReasoningEffort) {
                            setReasoningEffort('');
                          } else if (
                            reasoningEffort &&
                            entry?.reasoningLevels &&
                            !entry.reasoningLevels.includes(reasoningEffort)
                          ) {
                            setReasoningEffort('');
                          }
                        }
                      }}
                      className="w-full px-2 py-1.5 border outline-none font-mono-tech text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="">{defaultModelLabel}</option>
                      {filteredCatalog.map((m) => {
                        const isAccountModel = !m.isCustom && /^accounts\/(?!fireworks\/)[^/]+\/models\//i.test(m.id);
                        const tags = [
                          m.isCustom ? 'Custom' : isAccountModel ? 'Account' : null,
                          m.contextWindow ? formatContextWindow(m.contextWindow) : null,
                          m.supportsVision ? 'Vision' : null,
                          m.supportsReasoningEffort ? 'Reasoning' : null,
                        ].filter(Boolean);
                        return (
                          <option key={m.id} value={m.id}>
                            {m.label || m.id}
                            {tags.length > 0 ? ` (${tags.join(' · ')})` : ''}
                          </option>
                        );
                      })}
                      {filteredExtras.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                      <option value="__custom__">Custom model ID...</option>
                    </select>
                  </div>

                  {supportsReasoning ? (
                    <label className="block space-y-1">
                      <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                        REASONING / THINKING EFFORT
                      </span>
                      <select
                        aria-label="Reasoning / Thinking Effort"
                        value={reasoningEffort}
                        onChange={(e) => setReasoningEffort(e.target.value as '' | ReasoningEffort)}
                        className="w-full px-2 py-1.5 border outline-none font-mono-tech text-[11px]"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <option value="">Default</option>
                        {reasoningLevels.map((lvl) => (
                          <option key={lvl} value={lvl}>
                            {formatReasoningEffortLabel(lvl)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <div className="flex items-end pb-1.5 text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                      {selectedCatalogEntry
                        ? `Context: ${formatContextWindow(selectedCatalogEntry.contextWindow)} · ${
                            selectedCatalogEntry.supportsVision ? 'Vision' : 'Text-only'
                          }${selectedCatalogEntry.supportsTools ? ' · Tools' : ''}`
                        : selectedProv
                          ? `${selectedProv.supportsVision ? 'Vision' : 'Text-only'}${
                              selectedProv.supportsTools ? ' · Tools' : ''
                            }`
                          : 'Select a primary provider to see models.'}
                    </div>
                  )}
                </div>

                {useCustomModel && (
                  <label className="block space-y-1">
                    <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                      CUSTOM MODEL ID
                    </span>
                    <input
                      value={modelOverride}
                      onChange={(e) => setModelOverride(e.target.value)}
                      className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                      placeholder={
                        selectedProv?.kind === 'fireworks_api'
                          ? 'e.g. accounts/<account>/models/<model-id>'
                          : selectedProv?.kind === 'openrouter_api'
                            ? 'e.g. openrouter/auto, anthropic/claude-sonnet-5.5, deepseek/deepseek-v4.1-flash'
                            : 'e.g. gemini-helium, claude-sonnet-5-6, gpt-6.2-sol, grok-4.7, openrouter/auto'
                      }
                    />
                  </label>
                )}

                {supportsReasoning && selectedCatalogEntry && (
                  <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    Context: {formatContextWindow(selectedCatalogEntry.contextWindow)} ·{' '}
                    {selectedCatalogEntry.supportsVision ? 'Vision' : 'Text-only'}
                    {selectedCatalogEntry.supportsTools ? ' · Tools' : ''} · Effort:{' '}
                    {reasoningLevels.map(formatReasoningEffortLabel).join(' / ')}
                  </div>
                )}
              </div>
            );
          })()}

          <label
            className="flex items-start gap-2.5 p-2.5 border cursor-pointer"
            style={{
              backgroundColor: privacyStrict ? 'var(--status-success-bg)' : 'var(--bg-panel)',
              borderColor: privacyStrict ? 'var(--status-success-muted)' : 'var(--border-subtle)',
            }}
          >
            <input
              type="checkbox"
              checked={privacyStrict}
              onChange={(e) => setPrivacyStrict(e.target.checked)}
              className="mt-0.5"
            />
            <div>
              <div className="flex items-center gap-1 font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--status-success)' }}>
                <Lock className="w-3 h-3" />
                PRIVACY STRICT (LOCAL-ONLY LOCK)
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Blocks failover to any cloud provider if the local server goes offline.
              </div>
            </div>
          </label>

          {composioStatus?.configured && (
            <div
              className="p-2.5 border control-radius space-y-2"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                  COMPOSIO ACCESS
                </span>
                <select
                  aria-label="Composio Access Mode"
                  value={composioMode}
                  onChange={(e) => setComposioMode(e.target.value as 'inherit' | 'enabled' | 'disabled')}
                  className="px-2 py-1 border text-[10.5px] outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="inherit">Inherit Global ({composioStatus.defaultAgentAccess === 'per_agent_opt_in' ? 'Off' : 'On'})</option>
                  <option value="enabled">Enabled</option>
                  <option value="disabled">Disabled</option>
                </select>
              </div>
              {composioMode !== 'disabled' && composioStatus.enabledToolkits.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {composioStatus.enabledToolkits.map((slug) => {
                    const checked = composioToolkits.includes(slug);
                    return (
                      <label
                        key={slug}
                        className="inline-flex items-center gap-1 px-2 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                        style={{
                          backgroundColor: checked ? 'var(--accent-bg)' : 'var(--bg-input)',
                          borderColor: checked ? 'var(--border-focus)' : 'var(--border-subtle)',
                          color: checked ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setComposioToolkits((prev) =>
                              prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug],
                            )
                          }
                        />
                        {slug}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {browserProfiles.some((p) => p.agentId === null) && (
            <label className="block space-y-1">
              <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                BROWSER PROFILE ASSIGNMENT
              </span>
              <select
                value={browserProfileId}
                onChange={(e) => setBrowserProfileId(e.target.value)}
                className="w-full px-2 py-1.5 border outline-none text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="">Isolated Profile (Default)</option>
                {browserProfiles
                  .filter((p) => p.agentId === null)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      Shared: {p.name} ({p.slug})
                    </option>
                  ))}
              </select>
            </label>
          )}

          {!editingAgent && !browserProfileId && (
            <label
              className="flex items-start gap-2.5 p-2.5 border cursor-pointer"
              style={{
                backgroundColor: createIsolatedBrowser ? 'var(--accent-bg)' : 'var(--bg-panel)',
                borderColor: createIsolatedBrowser ? 'var(--border-focus)' : 'var(--border-subtle)',
              }}
            >
              <input
                type="checkbox"
                checked={createIsolatedBrowser}
                onChange={(e) => setCreateIsolatedBrowser(e.target.checked)}
                className="mt-0.5"
              />
              <div>
                <div
                  className="flex items-center gap-1 font-mono-tech text-[10px] font-semibold"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  <Globe className="w-3 h-3" />
                  ISOLATED AGENT ENVIRONMENT (DEFAULT)
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Creates a dedicated persistent Chromium browser profile, private workspace folder (<code>files/</code>, <code>skills/</code>, <code>SOUL.md</code>, <code>AGENTS.md</code>, <code>MEMORY.md</code>), and scoped terminal directory for this agent.
                </div>
              </div>
            </label>
          )}

          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
              APPROVAL MODE (PER AGENT)
            </span>
            <select
              data-testid="agent-approval-mode-select"
              value={approvalMode}
              onChange={(e) => setApprovalMode(e.target.value as AgentApprovalMode)}
              className="w-full px-2 py-1.5 border outline-none text-[11px]"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="inherit_global">Inherit Global Default</option>
              <option value="manual">Manual (Ask before every mutating action)</option>
              <option value="smart_auto">Smart Auto-Approve (Safe work auto-runs; unsafe always pauses)</option>
              <option value="unrestricted">
                Unrestricted (Auto-run all allowed tools; payment cards stay gated)
              </option>
            </select>
          </label>

          <div
            className="p-2.5 border control-radius space-y-2"
            style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <div className="font-mono-tech text-[10px] font-semibold tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  MAX TOOL STEPS PER TURN
                </div>
                <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  Safety bound on tool rounds per turn (1–100). Raise to 40–60 for long QA sweeps.
                </div>
              </div>
              <input
                type="number"
                data-testid="agent-max-tool-steps-input"
                aria-label="Max Tool Steps per Turn"
                min={1}
                max={100}
                value={maxToolSteps}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  if (Number.isFinite(next)) {
                    setMaxToolSteps(Math.max(1, Math.min(100, Math.round(next))));
                  }
                }}
                className="w-20 px-2 py-1 border font-mono-tech text-[11px] outline-none tabular-nums text-right"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {[12, 20, 40, 60, 100].map((preset) => {
                const active = maxToolSteps === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setMaxToolSteps(preset)}
                    className="px-2 py-0.5 border control-radius font-mono-tech text-[10px] cursor-pointer tabular-nums"
                    style={{
                      backgroundColor: active ? 'var(--accent-bg)' : 'var(--bg-input)',
                      borderColor: active ? 'var(--border-focus)' : 'var(--border-subtle)',
                      color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
          </div>

          <label
            className="flex items-start gap-2.5 p-2.5 border cursor-pointer"
            style={{
              backgroundColor: autoApproveBenignBrowserClicks ? 'var(--status-success-bg)' : 'var(--bg-panel)',
              borderColor: autoApproveBenignBrowserClicks ? 'var(--status-success-muted)' : 'var(--border-subtle)',
            }}
          >
            <input
              type="checkbox"
              checked={autoApproveBenignBrowserClicks}
              onChange={(e) => setAutoApproveBenignBrowserClicks(e.target.checked)}
              className="mt-0.5"
            />
            <div>
              <div
                className="flex items-center gap-1 font-mono-tech text-[10px] font-semibold"
                style={{ color: autoApproveBenignBrowserClicks ? 'var(--status-success)' : 'var(--text-primary)' }}
              >
                <MousePointerClick className="w-3 h-3" />
                AUTO-APPROVE BENIGN BROWSING CLICKS
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Allows navigation links, tabs, and non-submit UI toggles without prompting. Payments, transfers, form submits, Vault fills, deletions, and canvas clicks always require approval.
              </div>
            </div>
          </label>

          {/* Environment Mode (Sandboxed Host Tier 1 vs On-Demand Isolated Linux Desktop Container) */}
          <div className="p-2.5 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--bg-panel)', borderColor: envMode === 'isolated_desktop' ? 'var(--accent-primary)' : 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                <Monitor className="w-3.5 h-3.5" />
                ENVIRONMENT MODE
              </span>
              <select
                aria-label="Environment Mode"
                data-testid="agent-env-mode-select"
                value={envMode}
                onChange={(e) => setEnvMode(e.target.value as EnvironmentMode)}
                className="px-2 py-1 border font-mono-tech text-[10px] outline-none"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              >
                <option value="native">
                  Sandboxed Host (Built-in Tier 1 — Scoped workspace, no VM needed)
                </option>
                <option value="isolated_desktop">
                  Isolated Desktop VM (Tier 2 — Local Podman / containerd)
                </option>
              </select>
            </div>
            {envMode === 'native' && (
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                Files &amp; terminal stay sandboxed inside this agent&apos;s scoped workspace (NOT full host desktop access). Direct host mouse/keyboard control remains off unless explicitly enabled below.
              </div>
            )}
            {envMode === 'isolated_desktop' && (
              <div className="space-y-2 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  Runs a private Debian/Openbox Linux desktop container with its own <code>/home/agent</code> folder and Chromium profile. Vault secrets stay strictly on the host and are never mounted into the container.
                </div>
                {envEngineHealth && !envEngineHealth.available && envEngineHealth.engineInstalled === false ? (
                  <div
                    className="p-2 border control-radius flex flex-wrap items-center justify-between gap-2 text-[10.5px]"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--accent-primary)' }}
                  >
                    <span style={{ color: 'var(--text-secondary)' }}>
                      No local container engine is installed yet. Isolated Desktop requires Podman (Apache 2.0, free) or another Tier 2 OCI engine.
                    </span>
                    {envEngineHealth.platform === 'win32' && (
                      <button
                        type="button"
                        data-testid="agent-modal-install-podman-btn"
                        disabled={installingPodman}
                        onClick={() => {
                          setInstallingPodman(true);
                          setPodmanNotice(null);
                          void api
                            .launchPrerequisitesSetup()
                            .then((r) => {
                              setPodmanNotice(
                                r.launched
                                  ? 'Launched elevated Podman + WSL2 setup. Complete the PowerShell window, then recheck in Global Settings > Environments.'
                                  : r.error ?? 'Failed to launch Podman installer.',
                              );
                            })
                            .catch((err) => setPodmanNotice(err instanceof Error ? err.message : String(err)))
                            .finally(() => setInstallingPodman(false));
                        }}
                        className="px-2 py-1 border font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-60"
                        style={{
                          backgroundColor: 'var(--accent-bg)',
                          borderColor: 'var(--accent-primary)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        {installingPodman ? 'LAUNCHING UAC...' : 'INSTALL PODMAN (1-CLICK)'}
                      </button>
                    )}
                    {podmanNotice && (
                      <div className="w-full font-mono-tech text-[9.5px]" style={{ color: 'var(--accent-primary)' }}>
                        {podmanNotice}
                      </div>
                    )}
                  </div>
                ) : null}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <label className="space-y-0.5 col-span-2 sm:col-span-1">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>SHARED FOLDER</span>
                    <select
                      aria-label="Mount Shared Folder"
                      value={mountSharedFolder}
                      onChange={(e) => setMountSharedFolder(e.target.value as SharedFolderMountMode)}
                      className="w-full px-1.5 py-1 border font-mono-tech text-[10px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="none">None (Strict)</option>
                      <option value="read-only">Read-only</option>
                      <option value="read-write">Read-write</option>
                    </select>
                  </label>
                  <label className="space-y-0.5">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>IDLE (MIN)</span>
                    <input
                      type="number"
                      min={1}
                      placeholder="Global"
                      value={envIdleMinutes}
                      onChange={(e) => setEnvIdleMinutes(e.target.value)}
                      className="w-full px-2 py-1 border font-mono-tech text-[10px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>RAM (MB)</span>
                    <input
                      type="number"
                      min={512}
                      step={256}
                      placeholder="Global"
                      value={envMemoryMb}
                      onChange={(e) => setEnvMemoryMb(e.target.value)}
                      className="w-full px-2 py-1 border font-mono-tech text-[10px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>CPU CORES</span>
                    <input
                      type="number"
                      min={0.5}
                      max={16}
                      step={0.5}
                      placeholder="Global"
                      value={envCpuCores}
                      onChange={(e) => setEnvCpuCores(e.target.value)}
                      className="w-full px-2 py-1 border font-mono-tech text-[10px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                </div>
              </div>
            )}
          </div>

          <label
            className="flex items-start gap-2.5 p-2.5 border control-radius cursor-pointer"
            style={{
              backgroundColor: allowHostDesktopControl ? 'var(--status-warning-bg)' : 'var(--bg-panel)',
              borderColor: allowHostDesktopControl ? 'var(--status-warning-border)' : 'var(--border-subtle)',
            }}
          >
            <input
              type="checkbox"
              data-testid="agent-allow-host-desktop-toggle"
              checked={allowHostDesktopControl}
              onChange={(e) => setAllowHostDesktopControl(e.target.checked)}
              className="mt-0.5"
            />
            <div>
              <div
                className="flex items-center gap-1.5 font-mono-tech text-[10px] font-semibold"
                style={{ color: allowHostDesktopControl ? 'var(--status-warning-text)' : 'var(--text-primary)' }}
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                Allow Direct Host Desktop Control (Mouse &amp; Keyboard)
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Default OFF. Grants access to host mouse/keyboard tools (<code>host_desktop_*</code>). Individual host mouse clicks, moves, typing, and hotkeys still require explicit per-action approval even if this agent uses Unrestricted mode.
              </div>
            </div>
          </label>

          {editingAgent && (
            <div className="p-2.5 border control-radius space-y-2" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                  CONTEXT AUTO-COMPACT
                </span>
                <div className="flex items-center gap-1.5">
                  <select
                    aria-label="Context Auto-Compact Mode"
                    value={compactMode}
                    onChange={(e) => setCompactMode(e.target.value as 'inherit' | 'custom')}
                    className="px-2 py-0.5 border font-mono-tech text-[10px] outline-none"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  >
                    <option value="inherit">Inherit Global</option>
                    <option value="custom">Custom for this Agent</option>
                  </select>
                  {compactMode === 'custom' && (
                    <button
                      type="button"
                      onClick={() => setCompactMode('inherit')}
                      className="px-1.5 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
              {compactMode === 'custom' && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-0.5">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>THRESHOLD %</span>
                    <input
                      type="number"
                      min={15}
                      max={95}
                      value={compactThresholdPct}
                      onChange={(e) => setCompactThresholdPct(Math.max(15, Math.min(95, Number(e.target.value) || 60)))}
                      className="w-full px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>KEEP RECENT TURNS</span>
                    <input
                      type="number"
                      min={2}
                      max={50}
                      value={compactKeepTurns}
                      onChange={(e) => setCompactKeepTurns(Math.max(2, Math.min(50, Number(e.target.value) || 8)))}
                      className="w-full px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                </div>
              )}
              <label className="flex items-center gap-2 text-[10.5px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={excludeFromAutoReset}
                  onChange={(e) => setExcludeFromAutoReset(e.target.checked)}
                />
                <span style={{ color: 'var(--text-secondary)' }}>Exclude from automatic fresh-chat reset</span>
              </label>
            </div>
          )}

          {!editingAgent && (
            <label className="block space-y-1">
              <span className="font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                INITIAL SOUL.MD (OPTIONAL)
              </span>
              <textarea
                value={soulMd}
                onChange={(e) => setSoulMd(e.target.value)}
                rows={3}
                className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
                placeholder="Voice, temperament, core principles (editable anytime in the Soul tab)"
              />
            </label>
          )}

          <div className="pt-2 flex items-center justify-between gap-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            {editingAgent ? (
              !confirmDeleteAgent ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmDeleteAgent(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 border font-mono-tech text-[10px] cursor-pointer"
                  style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger)' }}
                >
                  <Trash2 className="w-3 h-3" />
                  DELETE AGENT
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--status-danger-text)' }}>
                    Delete agent &ldquo;{editingAgent.name}&rdquo;? Removes workspace &amp; DM history permanently.
                  </span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setConfirmDeleteAgent(false)}
                    className="px-2 py-1 border font-mono-tech text-[9.5px] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  >
                    CANCEL
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDelete()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--status-danger)', borderColor: 'var(--status-danger)', color: '#fff' }}
                  >
                    <Trash2 className="w-3 h-3" />
                    CONFIRM DELETE AGENT
                  </button>
                </div>
              )
            ) : (
              <div />
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 border font-mono-tech text-[10px] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                CANCEL
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--accent-bg-strong)',
                  borderColor: 'var(--border-focus)',
                  color: 'var(--accent-primary)',
                }}
              >
                {saving ? 'SAVING...' : editingAgent ? 'SAVE CHANGES' : 'CREATE'}
              </button>
            </div>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}
