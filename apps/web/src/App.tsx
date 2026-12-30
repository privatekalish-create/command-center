import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APP_VERSION,
  CHANGELOG,
  GlobalSettingsSchema,
  countUnseenCompletedFeedbackReports,
  isAgentActivityTypingPhase,
  shouldNotifyOnAgentTaskCompletion,
  type AgentActivityPhase,
  type AgentBrainSnapshot,
  type AgentCompactionStatus,
  type AgentRecord,
  type AgentSessionsSnapshot,
  type AgentTaskCompletionStatus,
  type ApprovalRecord,
  type AuditLogRecord,
  type BackgroundAssetRecord,
  type BrowserProfileRecord,
  type ChangelogEntry,
  type ChannelWithMembers,
  type DashboardRecord,
  type DesktopContainerState,
  type DesktopImageBuildStatus,
  type EnvActivityItem,
  type FeedbackReportRecord,
  type GlobalSettings,
  type JobRecord,
  type MessageActivityStep,
  type MessageRecord,
  type NotificationRecord,
  type ProviderFamily,
  type ProviderRecord,
  type ProviderTelemetry,
  type QueuedMessageMode,
  type QueuedMessageRecord,
  type RecordedStep,
  type ResolveApprovalInput,
  type SseEvent,
  type TaughtSkillTargetKind,
  type TeachRecordingRecord,
  type TerminalSessionState,
  type ThemeMode,
  type WorkflowDefinition,
  type WorkflowRunRecord,
} from '@command-center/shared';
import {
  Activity,
  BarChart3,
  Bell,
  BellOff,
  Bug,
  CheckCircle2,
  Clock,
  FileCode2,
  Globe,
  Hash,
  KeyRound,
  LayoutDashboard,
  MessageSquarePlus,
  Monitor,
  Moon,
  PanelRight,
  Plug,
  Plus,
  Server,
  Settings,
  Table2,
  TerminalSquare,
  Video,
  X,
} from 'lucide-react';
import { BackgroundLayer } from './components/chrome/BackgroundLayer.js';
import { TopStatusBar, type ActiveContextInfo } from './components/chrome/TopStatusBar.js';
import { RosterRail, type AgentCompletionIndicator } from './components/chrome/RosterRail.js';
import { CommandPalette, type CommandItem } from './components/ui/CommandPalette.js';
import { SkeletonCard } from './components/ui/Skeleton.js';
import { AgentAvatarIcon } from './components/icons/AgentAvatarIcon.js';
import { OperationsConsole } from './components/console/OperationsConsole.js';
import { DashboardView } from './components/dashboards/DashboardView.js';
import { LiveBrowserPanel } from './components/env/LiveBrowserPanel.js';
import { LiveDesktopPanel } from './components/env/LiveDesktopPanel.js';
import { TerminalPanel } from './components/env/TerminalPanel.js';
import { FilesPanel } from './components/env/FilesPanel.js';
import { ActivityPanel } from './components/env/ActivityPanel.js';
import { IntelDrawer, type IntelTab } from './components/intel/IntelDrawer.js';
import { FoldableWorkspaceShell } from './components/mobile/FoldableWorkspaceShell.js';
import { MobileApprovalsJobsView } from './components/mobile/MobileApprovalsJobsView.js';
import { type MobileTab } from './components/mobile/MobileBottomNav.js';
import { MobileHubView, type HubHostItem } from './components/mobile/MobileHubView.js';
import { MobileOnboarding } from './components/mobile/MobileOnboarding.js';
import { AgentModal } from './components/modals/AgentModal.js';
import { AutomationModal } from './components/modals/AutomationModal.js';
import { ChangelogModal } from './components/modals/ChangelogModal.js';
import { ChannelModal } from './components/modals/ChannelModal.js';
import { DashboardModal } from './components/modals/DashboardModal.js';
import { FeedbackModal } from './components/modals/FeedbackModal.js';
import { GlobalSettingsModal, type SettingsTabId } from './components/modals/GlobalSettingsModal.js';
import { McpHubModal, type McpHubTab } from './components/modals/McpHubModal.js';
import { ProvidersModal } from './components/modals/ProvidersModal.js';
import { SessionHistoryModal } from './components/modals/SessionHistoryModal.js';
import { TablesModal } from './components/modals/TablesModal.js';
import { TeachTaskModal } from './components/modals/TeachTaskModal.js';
import { TelemetryModal } from './components/modals/TelemetryModal.js';
import { VaultModal } from './components/modals/VaultModal.js';
import { WorkflowCanvasModal } from './components/modals/WorkflowCanvasModal.js';
import { useDevicePosture } from './hooks/useDevicePosture.js';
import { api, clearAuthToken, getAuthToken, setAuthToken, subscribeSettingsWs, subscribeSse } from './lib/api.js';
import {
  applyActiveHostConnection,
  loadHostProfiles,
  probeAndSelectBestUrl,
  removeHostProfile,
  subscribeHostFailoverReprobe,
  upsertHostProfile,
  type HostProfile,
} from './lib/hostProfiles.js';
import {
  consumePendingDeepLink,
  isNativeAndroid,
  setDarkStatusBar,
  subscribeAppLifecycle,
} from './lib/mobileBridge.js';
import { deleteSavedAgentPortrait3d } from './lib/portraits3d/index.js';
import { applyAppearanceSettings } from './lib/themeEngine.js';
import type { DesktopUpdateState } from './types/desktop.js';

const THEME_ORDER: ThemeMode[] = ['dark', 'light', 'high-contrast'];

export interface LiveTurnActivity {
  channelId: string;
  agentId?: string | null;
  messageId: string;
  jobId: string;
  phase: AgentActivityPhase;
  phaseLabel: string;
  startedAt: string;
  modelUsed: string | null;
  steps: MessageActivityStep[];
  text: string;
  reasoning: string;
}

export function App() {
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('cc_theme_mode') as string | null;
      if (saved === 'dark' || saved === 'light' || saved === 'high-contrast') return saved;
      return 'dark';
    } catch {
      return 'dark';
    }
  });

  const { sizeClass, posture, hingeRect, isDesktopLayout } = useDevicePosture();
  const [mobileTab, setMobileTab] = useState<MobileTab>('chats');
  const [mobileLiveSubTab, setMobileLiveSubTab] = useState<'browser' | 'desktop' | 'terminal' | 'files' | 'activity'>('browser');
  const [tabletopControlsHost, setTabletopControlsHost] = useState<HTMLDivElement | null>(null);
  const [hostProfiles, setHostProfiles] = useState<HostProfile[]>([]);
  const [activeHostId, setActiveHostId] = useState<string | null>(null);
  const [hostReachability, setHostReachability] = useState<Record<string, { reachable: boolean; latencyMs: number | null }>>({});
  const [probingHostId, setProbingHostId] = useState<string | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [pendingDeepLinkPair, setPendingDeepLinkPair] = useState<string | null>(null);
  const lastHandledDeepLinkRef = useRef<{ url: string; at: number } | null>(null);

  const handlePairingDeepLink = useCallback((rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed.toLowerCase().startsWith('commandcenter://pair')) return;
    const now = Date.now();
    const prev = lastHandledDeepLinkRef.current;
    if (prev && prev.url === trimmed && now - prev.at < 1500) {
      return;
    }
    lastHandledDeepLinkRef.current = { url: trimmed, at: now };
    setPendingDeepLinkPair(trimmed);
    setOnboardingOpen(true);
  }, []);

  const [connected, setConnected] = useState(false);
  const [authState, setAuthState] = useState<'checking' | 'ready' | 'login_required' | 'onboarding'>('checking');
  const [authEpoch, setAuthEpoch] = useState(0);
  const [loginToken, setLoginToken] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [providers, setProviders] = useState<ProviderRecord[]>([]);
  const [providerTelemetry, setProviderTelemetry] = useState<ProviderTelemetry[]>([]);
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [channels, setChannels] = useState<ChannelWithMembers[]>([]);
  const [dashboards, setDashboards] = useState<DashboardRecord[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [selectedDashboardId, setSelectedDashboardId] = useState<string | null>(null);
  const [dashboardRefreshTick, setDashboardRefreshTick] = useState(0);
  const [messagesByChannel, setMessagesByChannel] = useState<Record<string, MessageRecord[]>>({});
  const [streaming, setStreaming] = useState<LiveTurnActivity | null>(null);
  const [brain, setBrain] = useState<AgentBrainSnapshot | null>(null);
  const [browserProfiles, setBrowserProfiles] = useState<BrowserProfileRecord[]>([]);
  const [desktopStatesByAgent, setDesktopStatesByAgent] = useState<Record<string, DesktopContainerState>>({});
  const [terminalStatesByAgent, setTerminalStatesByAgent] = useState<Record<string, TerminalSessionState>>({});
  const [envActivityByAgent, setEnvActivityByAgent] = useState<Record<string, EnvActivityItem[]>>({});
  const [fileChangeTick, setFileChangeTick] = useState(0);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalRecord[]>([]);
  const [queueByChannel, setQueueByChannel] = useState<Record<string, QueuedMessageRecord[]>>({});
  const [outdatedCliCount, setOutdatedCliCount] = useState(0);
  const [toasts, setToasts] = useState<NotificationRecord[]>([]);
  const [teachRecordings, setTeachRecordings] = useState<TeachRecordingRecord[]>([]);
  const [scheduledRoutines, setScheduledRoutines] = useState(0);
  const [sending, setSending] = useState(false);
  const [updateState, setUpdateState] = useState<DesktopUpdateState | null>(null);
  const [changelogVersion, setChangelogVersion] = useState<string>(APP_VERSION);
  const [changelogEntries, setChangelogEntries] = useState<ChangelogEntry[]>(CHANGELOG);
  const [changelogModalOpen, setChangelogModalOpen] = useState(false);
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);
  const [feedbackReports, setFeedbackReports] = useState<FeedbackReportRecord[]>([]);

  // Responsive default: persist desktop preference, collapse on narrow widths (<1280px)
  const [intelOpen, setIntelOpen] = useState(() => {
    if (typeof window === 'undefined') return true;
    if (window.innerWidth < 1280) return false;
    try {
      const saved = localStorage.getItem('cc_intel_open');
      if (saved === '0') return false;
      if (saved === '1') return true;
    } catch {
      // ignore
    }
    return true;
  });
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [intelTab, setIntelTab] = useState<IntelTab>('soul');
  const [rosterMobileOpen, setRosterMobileOpen] = useState(false);
  const [providersModalOpen, setProvidersModalOpen] = useState(false);
  const [focusProviderId, setFocusProviderId] = useState<string | null>(null);
  const [focusProviderFamily, setFocusProviderFamily] = useState<ProviderFamily | null>(null);
  const [providerAlertByChannel, setProviderAlertByChannel] = useState<
    Record<string, { code: 'auth_expired' | 'rate_limited'; providerId?: string; message: string }>
  >({});
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [mcpInitialTab, setMcpInitialTab] = useState<McpHubTab>('servers');
  const [automationModalOpen, setAutomationModalOpen] = useState(false);
  const [workflowsModalOpen, setWorkflowsModalOpen] = useState(false);
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunRecord[]>([]);
  const [memoryAutoCaptureTick, setMemoryAutoCaptureTick] = useState(0);
  const [skillRevisionTick, setSkillRevisionTick] = useState(0);
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [tablesModalOpen, setTablesModalOpen] = useState(false);
  const [telemetryModalOpen, setTelemetryModalOpen] = useState(false);
  const [channelModalOpen, setChannelModalOpen] = useState(false);
  const [editingChannel, setEditingChannel] = useState<ChannelWithMembers | null>(null);
  const [dashboardModalOpen, setDashboardModalOpen] = useState(false);
  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentRecord | null>(null);
  const [agentModalSection, setAgentModalSection] = useState<'general' | 'portrait'>('general');
  const [agentModalInitialMode, setAgentModalInitialMode] = useState<'create' | 'edit' | 'import'>('create');
  const [teachModalOpen, setTeachModalOpen] = useState(false);
  const [teachModalReRecord, setTeachModalReRecord] = useState<{
    name: string;
    targetKind: TaughtSkillTargetKind;
  } | null>(null);
  const [latestLiveTeachStep, setLatestLiveTeachStep] = useState<{
    recordingId: string;
    step: RecordedStep;
  } | null>(null);
  const [unreadByAgent, setUnreadByAgent] = useState<Record<string, number>>({});
  const [completedUnreadByAgent, setCompletedUnreadByAgent] = useState<
    Record<string, AgentCompletionIndicator>
  >({});
  const selectedAgentIdRef = useRef<string | null>(null);
  selectedAgentIdRef.current = selectedAgentId;
  const selectedRoomIdRef = useRef<string | null>(null);
  selectedRoomIdRef.current = selectedRoomId;
  const selectedDashboardIdRef = useRef<string | null>(null);
  selectedDashboardIdRef.current = selectedDashboardId;
  const agentsRef = useRef<AgentRecord[]>([]);
  agentsRef.current = agents;

  const [globalSettings, setGlobalSettings] = useState<GlobalSettings>(() => GlobalSettingsSchema.parse({}));
  const globalSettingsRef = useRef<GlobalSettings>(globalSettings);
  globalSettingsRef.current = globalSettings;
  const [settingsBackgrounds, setSettingsBackgrounds] = useState<BackgroundAssetRecord[]>([]);
  const [compactionStatus, setCompactionStatus] = useState<AgentCompactionStatus[]>([]);
  const [sessionsByAgent, setSessionsByAgent] = useState<Record<string, AgentSessionsSnapshot>>({});
  const [sessionHistoryOpen, setSessionHistoryOpen] = useState(false);
  const [desktopImageBuild, setDesktopImageBuild] = useState<DesktopImageBuildStatus | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>('appearance');

  useEffect(() => {
    const res = applyAppearanceSettings(globalSettings.appearance);
    setThemeMode(res.effectiveTheme);
    try {
      localStorage.setItem('cc_theme_mode', res.effectiveTheme);
    } catch {
      // ignore
    }
  }, [globalSettings.appearance]);

  // Listen to OS color-scheme changes when baseTheme === 'system'
  useEffect(() => {
    if (globalSettings.appearance.baseTheme !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => {
      const res = applyAppearanceSettings(globalSettings.appearance);
      setThemeMode(res.effectiveTheme);
    };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [globalSettings.appearance]);

  // Keyboard shortcuts: Ctrl+K opens Command Palette; Ctrl+, opens Settings; Ctrl+/-/0 adjusts Global UI Scale
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
        return;
      }
      if (e.key === ',') {
        e.preventDefault();
        setSettingsInitialTab('appearance');
        setSettingsModalOpen(true);
        return;
      }
      if (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '_' || e.key === '0') {
        e.preventDefault();
        setGlobalSettings((prev) => {
          const current = prev.appearance.uiScale ?? 100;
          const next =
            e.key === '0'
              ? 100
              : e.key === '-' || e.key === '_'
                ? Math.max(80, current - 10)
                : Math.min(150, current + 10);
          if (next === current) return prev;
          void api.patchGlobalSettings({ appearance: { uiScale: next } }).catch(() => {});
          return { ...prev, appearance: { ...prev.appearance, uiScale: next } };
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const cycleTheme = () => {
    const nextMode = THEME_ORDER[(THEME_ORDER.indexOf(themeMode) + 1) % THEME_ORDER.length];
    setThemeMode(nextMode);
    setGlobalSettings((prev) => ({ ...prev, appearance: { ...prev.appearance, baseTheme: nextMode } }));
    void api.patchGlobalSettings({ appearance: { baseTheme: nextMode } }).catch(() => {});
  };

  const refreshProviders = useCallback(async () => {
    const list = await api.listProviders();
    setProviders(list);
    setProviderTelemetry(
      list.map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.kind,
        enabled: p.enabled,
        isLocal: p.kind === 'openai_compat',
        activeSlots: p.activeSlots,
        maxSlots: p.maxSlots,
        queuedRequests: p.queuedRequests,
        healthStatus: p.healthStatus,
        healthDetail: p.healthDetail,
        lastLatencyMs: p.lastLatencyMs,
        availableModels: p.availableModels,
        supportsVision: p.supportsVision,
        supportsTools: p.supportsTools,
        supportsReasoningEffort: p.supportsReasoningEffort,
        maxContextTokens: p.maxContextTokens,
        rateLimitResetAt: p.rateLimitResetAt,
      })),
    );
  }, []);

  const refreshAgents = useCallback(async () => {
    const list = await api.listAgents();
    setAgents(list);
    setSelectedAgentId((prev) => {
      if (prev && list.some((a) => a.id === prev)) return prev;
      return list[0]?.id ?? null;
    });
  }, []);

  const refreshChannels = useCallback(async () => {
    setChannels(await api.listChannels());
  }, []);

  const refreshBrain = useCallback(async (agentId: string) => {
    const snapshot = await api.getAgentBrain(agentId);
    setBrain(snapshot);
  }, []);

  const refreshMessages = useCallback(async (channelId: string) => {
    const msgs = await api.listMessages(channelId, { includeSteps: false });
    setMessagesByChannel((prev) => ({ ...prev, [channelId]: msgs }));
  }, []);

  const refreshAgentSessions = useCallback(async (agentId: string) => {
    try {
      const snap = await api.getAgentSessions(agentId);
      setSessionsByAgent((prev) => ({ ...prev, [agentId]: snap }));
    } catch {
      // ignore transient error
    }
  }, []);

  const refreshRoutinesCount = useCallback(async () => {
    const list = await api.listRoutines();
    setScheduledRoutines(list.filter((r) => r.enabled).length);
  }, []);

  const refreshFeedback = useCallback(async () => {
    try {
      const res = await api.listFeedbackReports({ limit: 100 });
      setFeedbackReports(res.reports);
    } catch {
      // ignore if daemon temporarily unreachable
    }
  }, []);

  const refreshOps = useCallback(async () => {
    const [j, a, ap, bp, rt, ch, db, tr, dk, fb] = await Promise.all([
      api.listJobs(),
      api.listAudit(),
      api.listApprovals('pending'),
      api.listBrowserProfiles(),
      api.listRoutines(),
      api.listChannels(),
      api.listDashboards(),
      api.listTeachRecordings(),
      api.listDesktops().catch(() => []),
      api.listFeedbackReports({ limit: 100 }).catch(() => ({ reports: [], openCount: 0 })),
    ]);
    setJobs(j);
    setAuditLogs(a);
    setPendingApprovals(ap);
    setBrowserProfiles(bp);
    setScheduledRoutines(rt.filter((r) => r.enabled).length);
    setChannels(ch);
    setDashboards(db);
    setTeachRecordings(tr.filter((r) => r.status === 'recording'));
    setDesktopStatesByAgent(Object.fromEntries(dk.map((d) => [d.agentId, d])));
    setFeedbackReports(fb.reports);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const onAuthRequired = () => {
      if (!cancelled) setAuthState('login_required');
    };
    window.addEventListener('cc:auth-required', onAuthRequired);

    const bootstrapAuth = async () => {
      void setDarkStatusBar();

      // Load saved host profiles from EncryptedSharedPreferences/Keystore (or web fallback)
      const { profiles, activeHostId: savedActiveId } = await loadHostProfiles();
      if (cancelled) return;
      setHostProfiles(profiles);
      setActiveHostId(savedActiveId);

      const activeProfile = savedActiveId ? profiles.find((p) => p.id === savedActiveId) ?? null : null;
      if (activeProfile) {
        setProbingHostId(activeProfile.id);
        const probeRes = await probeAndSelectBestUrl(activeProfile, 2500);
        if (cancelled) return;
        setProbingHostId(null);
        setHostReachability((prev) => ({
          ...prev,
          [activeProfile.id]: { reachable: probeRes.reachable, latencyMs: probeRes.latencyMs },
        }));
        if (probeRes.reachable && probeRes.selectedUrl !== activeProfile.activeUrl) {
          const updated: HostProfile = {
            ...activeProfile,
            activeUrl: probeRes.selectedUrl,
            lastLatencyMs: probeRes.latencyMs,
            lastConnectedAt: new Date().toISOString(),
            hostName: probeRes.status?.hostName || activeProfile.hostName,
            daemonVersion: probeRes.status?.daemonVersion || activeProfile.daemonVersion,
          };
          setHostProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
          void upsertHostProfile(updated, true);
        }
        if (probeRes.status && (!probeRes.status.remoteAuthEnabled || probeRes.status.authenticated)) {
          setAuthState('ready');
          setAuthEpoch((n) => n + 1);
          return;
        }
        if (isNativeAndroid()) {
          if (probeRes.reachable && probeRes.status && probeRes.status.remoteAuthEnabled && !probeRes.status.authenticated) {
            setOnboardingOpen(true);
            setAuthState('onboarding');
            return;
          }
          setAuthState('ready');
          setAuthEpoch((n) => n + 1);
          return;
        }
      } else if (isNativeAndroid()) {
        setOnboardingOpen(true);
        setAuthState('onboarding');
        return;
      }

      const hashMatch = window.location.hash.match(/cc_token=([^&]+)/);
      if (hashMatch) {
        const tokenFromHash = decodeURIComponent(hashMatch[1]).trim();
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        if (tokenFromHash) {
          try {
            await api.loginWithToken(tokenFromHash);
            setAuthToken(tokenFromHash);
            if (!cancelled) {
              setAuthState('ready');
              setAuthEpoch((n) => n + 1);
            }
            return;
          } catch (err) {
            if (!cancelled) {
              setLoginError(err instanceof Error ? err.message : 'Invalid sign-in token.');
              setAuthState('login_required');
            }
            return;
          }
        }
      }

      try {
        const st = await api.getAuthStatus();
        if (cancelled) return;
        if (!st.remoteAuthEnabled || st.authenticated) {
          setAuthState('ready');
          return;
        }
        const saved = getAuthToken();
        if (saved) {
          try {
            await api.loginWithToken(saved);
            if (!cancelled) {
              setAuthState('ready');
              setAuthEpoch((n) => n + 1);
            }
            return;
          } catch {
            clearAuthToken();
          }
        }
        setAuthState('login_required');
      } catch {
        if (!cancelled) setAuthState('ready');
      }
    };

    void bootstrapAuth();
    return () => {
      cancelled = true;
      window.removeEventListener('cc:auth-required', onAuthRequired);
    };
  }, []);

  // Auto-reprobe active host when switching between Wi-Fi <-> 5G / Tailscale
  useEffect(() => {
    const activeProfile = activeHostId ? hostProfiles.find((p) => p.id === activeHostId) ?? null : null;
    if (!activeProfile) return;
    return subscribeHostFailoverReprobe(
      () => activeProfile,
      (updated, latencyMs, reachable) => {
        setHostReachability((prev) => ({
          ...prev,
          [updated.id]: { reachable, latencyMs },
        }));
        setHostProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
        if (reachable && updated.activeUrl !== activeProfile.activeUrl) {
          setAuthEpoch((n) => n + 1);
        }
      },
    );
  }, [activeHostId, hostProfiles]);

  // Consume cold-launch pairing deep link buffered before JS mounted
  useEffect(() => {
    let cancelled = false;
    void consumePendingDeepLink().then((url) => {
      if (!cancelled && url) {
        handlePairingDeepLink(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [handlePairingDeepLink]);

  // Android hardware Back button stack + deep link pairing + foreground resume
  useEffect(() => {
    return subscribeAppLifecycle({
      onAppUrlOpen: (url) => {
        handlePairingDeepLink(url);
      },
      onResume: () => {
        void setDarkStatusBar();
        const activeProfile = activeHostId ? hostProfiles.find((p) => p.id === activeHostId) ?? null : null;
        if (activeProfile) {
          void probeAndSelectBestUrl(activeProfile, 2500).then((res) => {
            setHostReachability((prev) => ({
              ...prev,
              [activeProfile.id]: { reachable: res.reachable, latencyMs: res.latencyMs },
            }));
            if (res.reachable && res.selectedUrl !== activeProfile.activeUrl) {
              const updated = { ...activeProfile, activeUrl: res.selectedUrl, lastLatencyMs: res.latencyMs };
              setHostProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
              void upsertHostProfile(updated, true);
              setAuthEpoch((n) => n + 1);
            }
          });
        }
      },
      onBackButton: () => {
        if (onboardingOpen && hostProfiles.length > 0) {
          setOnboardingOpen(false);
          setPendingDeepLinkPair(null);
          return true;
        }
        if (commandPaletteOpen) { setCommandPaletteOpen(false); return true; }
        if (agentModalOpen) { setAgentModalOpen(false); setAgentModalSection('general'); return true; }
        if (channelModalOpen) { setChannelModalOpen(false); return true; }
        if (dashboardModalOpen) { setDashboardModalOpen(false); return true; }
        if (providersModalOpen) { setProvidersModalOpen(false); return true; }
        if (mcpModalOpen) { setMcpModalOpen(false); return true; }
        if (settingsModalOpen) { setSettingsModalOpen(false); return true; }
        if (workflowsModalOpen) { setWorkflowsModalOpen(false); return true; }
        if (automationModalOpen) { setAutomationModalOpen(false); return true; }
        if (vaultModalOpen) { setVaultModalOpen(false); return true; }
        if (tablesModalOpen) { setTablesModalOpen(false); return true; }
        if (telemetryModalOpen) { setTelemetryModalOpen(false); return true; }
        if (sessionHistoryOpen) { setSessionHistoryOpen(false); return true; }
        if (teachModalOpen) { setTeachModalOpen(false); setTeachModalReRecord(null); return true; }
        if (feedbackModalOpen) { setFeedbackModalOpen(false); return true; }
        if (changelogModalOpen) { setChangelogModalOpen(false); return true; }
        if (typeof document !== 'undefined' && document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
          return true;
        }
        if (rosterMobileOpen) { setRosterMobileOpen(false); return true; }
        if (!isDesktopLayout && mobileTab !== 'chats') {
          setMobileTab('chats');
          return true;
        }
        return false;
      },
    });
  }, [
    activeHostId,
    hostProfiles,
    onboardingOpen,
    commandPaletteOpen,
    agentModalOpen,
    channelModalOpen,
    dashboardModalOpen,
    providersModalOpen,
    mcpModalOpen,
    settingsModalOpen,
    automationModalOpen,
    vaultModalOpen,
    tablesModalOpen,
    telemetryModalOpen,
    sessionHistoryOpen,
    teachModalOpen,
    feedbackModalOpen,
    changelogModalOpen,
    rosterMobileOpen,
    isDesktopLayout,
    mobileTab,
  ]);

  useEffect(() => {
    if (authState !== 'ready') return;
    void Promise.all([refreshProviders(), refreshAgents(), refreshOps()]);
    void api
      .getGlobalSettings()
      .then((res) => {
        setGlobalSettings(res.settings);
        setSettingsBackgrounds(res.backgrounds);
        setCompactionStatus(res.compactionStatus);
      })
      .catch(() => {});
    void api
      .getChangelog()
      .then((res) => {
        if (res.version) setChangelogVersion(res.version);
        if (Array.isArray(res.entries) && res.entries.length > 0) setChangelogEntries(res.entries);
      })
      .catch(() => {
        // Keep bundled fallback changelog if offline
      });
    void api
      .getProviderCliUpdates()
      .then((res) => setOutdatedCliCount(res.outdatedCount))
      .catch(() => {});
    return subscribeSettingsWs((next) => {
      setGlobalSettings(next);
    });
  }, [authState, authEpoch, refreshProviders, refreshAgents, refreshOps]);

  useEffect(() => {
    if (!changelogVersion) return;
    try {
      const lastSeen = localStorage.getItem('cc_last_seen_changelog_version');
      const autoOpenPref = localStorage.getItem('cc_changelog_auto_open_on_upgrade');
      if (lastSeen && lastSeen !== changelogVersion && autoOpenPref !== '0') {
        setChangelogModalOpen(true);
      }
    } catch {
      // ignore storage errors
    }
  }, [changelogVersion]);

  useEffect(() => {
    const bridge = window.commandCenterDesktop;
    if (!bridge?.getUpdateState) return;
    let active = true;
    void bridge.getUpdateState().then((st) => {
      if (active && st) setUpdateState(st);
    });
    const unsub = bridge.onUpdateState?.((st) => {
      if (active) setUpdateState(st);
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, []);

  const activeRoom = selectedRoomId ? channels.find((c) => c.id === selectedRoomId && c.kind === 'room') ?? null : null;
  const selectedAgent = activeRoom
    ? agents.find((a) => a.id === activeRoom.coordinatorAgentId) ?? agents[0] ?? null
    : agents.find((a) => a.id === selectedAgentId) ?? null;
  const activeChannelId = activeRoom ? activeRoom.id : selectedAgent?.dmChannelId ?? null;

  useEffect(() => {
    if (!selectedAgent?.id) {
      setBrain(null);
      return;
    }
    void refreshBrain(selectedAgent.id);
    void refreshAgentSessions(selectedAgent.id);
    void api.listEnvActivity(selectedAgent.id).then((items) => {
      setEnvActivityByAgent((prev) => ({ ...prev, [selectedAgent.id]: items }));
    }).catch(() => {});
  }, [selectedAgent?.id, refreshBrain, refreshAgentSessions]);

  useEffect(() => {
    if (!activeChannelId) return;
    void refreshMessages(activeChannelId);
    void api
      .listChannelQueue(activeChannelId)
      .then((res) => setQueueByChannel((prev) => ({ ...prev, [activeChannelId]: res.items })))
      .catch(() => {});
  }, [activeChannelId, refreshMessages]);

  // Real-time SSE stream with requestAnimationFrame delta batching
  useEffect(() => {
    if (authState !== 'ready') return;
    let deltaRafId: number | null = null;
    type PendingDelta =
      | { kind: 'message_delta'; channelId: string; messageId: string; jobId: string; deltaKind: 'text' | 'reasoning'; delta: string }
      | { kind: 'thinking_delta'; channelId: string; messageId: string; jobId: string; stepId: string; delta: string; summary?: string }
      | { kind: 'tool_output'; channelId: string; messageId: string; stepId: string; chunk: string };
    let pendingDeltas: PendingDelta[] = [];

    const flushDeltas = () => {
      if (deltaRafId !== null) {
        cancelAnimationFrame(deltaRafId);
        deltaRafId = null;
      }
      if (pendingDeltas.length === 0) return;
      const batch = pendingDeltas;
      pendingDeltas = [];
      setStreaming((prev) => {
        let cur = prev;
        for (const d of batch) {
          if (d.kind === 'message_delta') {
            const adoptingOptimistic =
              cur && cur.channelId === d.channelId && cur.messageId.startsWith('optimistic-');
            if (!cur || (!adoptingOptimistic && cur.messageId !== d.messageId)) {
              cur = {
                channelId: d.channelId,
                messageId: d.messageId,
                jobId: d.jobId,
                phase: d.deltaKind === 'text' ? 'writing' : 'thinking',
                phaseLabel: d.deltaKind === 'text' ? 'Writing' : 'Thinking',
                startedAt: new Date().toISOString(),
                modelUsed: null,
                steps: [],
                text: d.deltaKind === 'text' ? d.delta : '',
                reasoning: d.deltaKind === 'reasoning' ? d.delta : '',
              };
            } else {
              cur = {
                ...cur,
                messageId: d.messageId,
                jobId: d.jobId,
                phase: d.deltaKind === 'text' ? 'writing' : cur.phase,
                phaseLabel: d.deltaKind === 'text' ? 'Writing' : cur.phaseLabel,
                text: d.deltaKind === 'text' ? cur.text + d.delta : cur.text,
                reasoning: d.deltaKind === 'reasoning' ? cur.reasoning + d.delta : cur.reasoning,
              };
            }
          } else if (d.kind === 'thinking_delta') {
            const adoptingOptimistic =
              cur && cur.channelId === d.channelId && cur.messageId.startsWith('optimistic-');
            const base: LiveTurnActivity =
              !cur || (!adoptingOptimistic && cur.messageId !== d.messageId)
                ? {
                    channelId: d.channelId,
                    messageId: d.messageId,
                    jobId: d.jobId,
                    phase: 'thinking',
                    phaseLabel: 'Thinking',
                    startedAt: new Date().toISOString(),
                    modelUsed: null,
                    steps: [],
                    text: '',
                    reasoning: '',
                  }
                : { ...cur, messageId: d.messageId, jobId: d.jobId };
            const exists = base.steps.some((s) => s.id === d.stepId);
            const steps = exists
              ? base.steps.map((s) =>
                  s.id === d.stepId
                    ? {
                        ...s,
                        reasoningText: `${s.reasoningText ?? ''}${d.delta}`,
                        summary: d.summary ?? s.summary,
                      }
                    : s,
                )
              : [
                  ...base.steps,
                  {
                    id: d.stepId,
                    seq: base.steps.length + 1,
                    kind: 'reasoning' as const,
                    status: 'running' as const,
                    label: 'Reasoning',
                    summary: d.summary ?? null,
                    reasoningText: d.delta,
                    startedAt: new Date().toISOString(),
                  },
                ];
            cur = { ...base, steps, reasoning: `${base.reasoning}${d.delta}` };
          } else if (d.kind === 'tool_output') {
            if (cur && cur.messageId === d.messageId) {
              cur = {
                ...cur,
                steps: cur.steps.map((s) =>
                  s.id === d.stepId ? { ...s, outputText: d.chunk } : s,
                ),
              };
            }
          }
        }
        return cur;
      });
    };

    const scheduleDeltaFlush = () => {
      if (deltaRafId === null) {
        deltaRafId = requestAnimationFrame(flushDeltas);
      }
    };

    const handleEvent = (ev: SseEvent) => {
      switch (ev.type) {
        case 'telemetry_snapshot':
          setProviderTelemetry(ev.data.providers);
          setScheduledRoutines(ev.data.scheduledRoutines);
          setAgents((prev) =>
            prev.map((a) => {
              const found = ev.data.agents.find((s) => s.id === a.id);
              return found ? { ...a, status: found.status } : a;
            }),
          );
          break;

        case 'agent_status':
          setAgents((prev) =>
            prev.map((a) => (a.id === ev.data.agentId ? { ...a, status: ev.data.status } : a)),
          );
          break;

        case 'agent_updated':
          setAgents((prev) => prev.map((a) => (a.id === ev.data.id ? ev.data : a)));
          if (ev.data.environment?.mode === 'isolated_desktop') {
            void api
              .listDesktops()
              .then((dk) => setDesktopStatesByAgent(Object.fromEntries(dk.map((d) => [d.agentId, d]))))
              .catch(() => {});
          } else {
            setDesktopStatesByAgent((prev) => {
              if (!(ev.data.id in prev)) return prev;
              const next = { ...prev };
              delete next[ev.data.id];
              return next;
            });
          }
          break;

        case 'agent_created':
          setAgents((prev) => (prev.some((a) => a.id === ev.data.id) ? prev : [...prev, ev.data]));
          void api
            .listChannels()
            .then((chs) => setChannels(chs))
            .catch(() => {});
          void api
            .listBrowserProfiles()
            .then((profs) => setBrowserProfiles(profs))
            .catch(() => {});
          void api
            .listDesktops()
            .then((dk) => setDesktopStatesByAgent(Object.fromEntries(dk.map((d) => [d.agentId, d]))))
            .catch(() => {});
          break;

        case 'provider_telemetry':
          setProviderTelemetry((prev) => {
            const exists = prev.some((p) => p.id === ev.data.id);
            return exists ? prev.map((p) => (p.id === ev.data.id ? ev.data : p)) : [...prev, ev.data];
          });
          setProviders((prev) =>
            prev.map((p) =>
              p.id === ev.data.id
                ? {
                    ...p,
                    activeSlots: ev.data.activeSlots,
                    maxSlots: ev.data.maxSlots,
                    queuedRequests: ev.data.queuedRequests,
                    healthStatus: ev.data.healthStatus,
                    healthDetail: ev.data.healthDetail,
                    lastLatencyMs: ev.data.lastLatencyMs,
                    availableModels: ev.data.availableModels,
                    supportsVision: ev.data.supportsVision,
                    supportsTools: ev.data.supportsTools,
                    supportsReasoningEffort: ev.data.supportsReasoningEffort,
                    maxContextTokens: ev.data.maxContextTokens,
                    rateLimitResetAt: ev.data.rateLimitResetAt,
                  }
                : p,
            ),
          );
          if (ev.data.healthStatus === 'healthy') {
            setProviderAlertByChannel((prev) => {
              let changed = false;
              const next: typeof prev = {};
              for (const [chId, alert] of Object.entries(prev)) {
                if (alert.providerId === ev.data.id) {
                  changed = true;
                } else {
                  next[chId] = alert;
                }
              }
              return changed ? next : prev;
            });
          }
          break;

        case 'message_created':
          setMessagesByChannel((prev) => {
            const existing = prev[ev.data.channelId] ?? [];
            if (existing.some((m) => m.id === ev.data.id)) return prev;
            return { ...prev, [ev.data.channelId]: [...existing, ev.data] };
          });
          break;

        case 'message_updated':
          setMessagesByChannel((prev) => {
            const existing = prev[ev.data.channelId] ?? [];
            if (!existing.some((m) => m.id === ev.data.id)) return prev;
            return {
              ...prev,
              [ev.data.channelId]: existing.map((m) => (m.id === ev.data.id ? ev.data : m)),
            };
          });
          break;

        case 'status_change':
          setStreaming((prev) => {
            if (prev && prev.channelId === ev.data.channelId && prev.messageId.startsWith('optimistic-')) {
              return {
                ...prev,
                agentId: ev.data.agentId ?? prev.agentId ?? null,
                messageId: ev.data.messageId,
                jobId: ev.data.jobId,
                phase: ev.data.phase,
                phaseLabel: ev.data.label,
                modelUsed: ev.data.modelUsed ?? prev.modelUsed,
              };
            }
            if (!prev || prev.messageId !== ev.data.messageId) {
              return {
                channelId: ev.data.channelId,
                agentId: ev.data.agentId ?? null,
                messageId: ev.data.messageId,
                jobId: ev.data.jobId,
                phase: ev.data.phase,
                phaseLabel: ev.data.label,
                startedAt: ev.data.startedAt,
                modelUsed: ev.data.modelUsed ?? null,
                steps: [],
                text: '',
                reasoning: '',
              };
            }
            return {
              ...prev,
              agentId: ev.data.agentId ?? prev.agentId ?? null,
              phase: ev.data.phase,
              phaseLabel: ev.data.label,
              modelUsed: ev.data.modelUsed ?? prev.modelUsed,
              startedAt: prev.startedAt || ev.data.startedAt,
            };
          });
          break;

        case 'thinking_delta':
          pendingDeltas.push({
            kind: 'thinking_delta',
            channelId: ev.data.channelId,
            messageId: ev.data.messageId,
            jobId: ev.data.jobId,
            stepId: ev.data.stepId,
            delta: ev.data.delta,
            summary: ev.data.summary,
          });
          scheduleDeltaFlush();
          break;

        case 'tool_start':
          flushDeltas();
          setStreaming((prev) => {
            const adoptingOptimistic =
              prev && prev.channelId === ev.data.channelId && prev.messageId.startsWith('optimistic-');
            const base: LiveTurnActivity =
              !prev || (!adoptingOptimistic && prev.messageId !== ev.data.messageId)
                ? {
                    channelId: ev.data.channelId,
                    messageId: ev.data.messageId,
                    jobId: ev.data.jobId,
                    phase: ev.data.step.kind === 'tool' ? 'working' : 'thinking',
                    phaseLabel: ev.data.step.kind === 'tool' ? `Running ${ev.data.step.label}` : 'Thinking',
                    startedAt: ev.data.step.startedAt,
                    modelUsed: ev.data.step.modelUsed ?? null,
                    steps: [],
                    text: '',
                    reasoning: '',
                  }
                : { ...prev, messageId: ev.data.messageId, jobId: ev.data.jobId };
            const exists = base.steps.some((s) => s.id === ev.data.step.id);
            const steps = exists
              ? base.steps.map((s) => (s.id === ev.data.step.id ? ev.data.step : s))
              : [...base.steps, ev.data.step];
            return { ...base, steps };
          });
          break;

        case 'tool_output':
          pendingDeltas.push({
            kind: 'tool_output',
            channelId: ev.data.channelId,
            messageId: ev.data.messageId,
            stepId: ev.data.stepId,
            chunk: ev.data.chunk,
          });
          scheduleDeltaFlush();
          break;

        case 'tool_end':
          flushDeltas();
          setStreaming((prev) => {
            if (!prev || prev.messageId !== ev.data.messageId) return prev;
            const exists = prev.steps.some((s) => s.id === ev.data.step.id);
            return {
              ...prev,
              steps: exists
                ? prev.steps.map((s) => (s.id === ev.data.step.id ? ev.data.step : s))
                : [...prev.steps, ev.data.step],
            };
          });
          break;

        case 'approval_wait':
          flushDeltas();
          setStreaming((prev) => {
            if (!prev || prev.messageId !== ev.data.messageId) return prev;
            return {
              ...prev,
              phase: 'waiting_approval',
              phaseLabel: 'Waiting for approval',
              steps: prev.steps.map((s) =>
                s.id === ev.data.stepId
                  ? {
                      ...s,
                      status: 'waiting_approval',
                      summary: ev.data.scopeSummary,
                      riskCategory: ev.data.riskCategory ?? s.riskCategory,
                      riskReason: ev.data.riskReason ?? s.riskReason,
                    }
                  : s,
              ),
            };
          });
          break;

        case 'turn_summary':
          flushDeltas();
          setStreaming((prev) => {
            if (!prev || prev.messageId !== ev.data.messageId) return prev;
            if (ev.data.summary.status === 'error') return null;
            return {
              ...prev,
              phase: ev.data.summary.status,
              steps: ev.data.steps,
            };
          });
          break;

        case 'message_delta':
          pendingDeltas.push({
            kind: 'message_delta',
            channelId: ev.data.channelId,
            messageId: ev.data.messageId,
            jobId: ev.data.jobId,
            deltaKind: ev.data.kind,
            delta: ev.data.delta,
          });
          scheduleDeltaFlush();
          break;

        case 'message_completed':
          flushDeltas();
          setStreaming((prev) => (prev && prev.messageId === ev.data.id ? null : prev));
          setMessagesByChannel((prev) => {
            const existing = prev[ev.data.channelId] ?? [];
            if (existing.some((m) => m.id === ev.data.id)) {
              return {
                ...prev,
                [ev.data.channelId]: existing.map((m) => (m.id === ev.data.id ? ev.data : m)),
              };
            }
            return { ...prev, [ev.data.channelId]: [...existing, ev.data] };
          });
          if (ev.data.metadata?.mutatedBrain && ev.data.senderAgentId) {
            void refreshBrain(ev.data.senderAgentId);
          }
          if (ev.data.senderAgentId) {
            void refreshAgentSessions(ev.data.senderAgentId);
          }
          break;

        case 'job_updated':
          setJobs((prev) => {
            const exists = prev.some((j) => j.id === ev.data.id);
            const next = exists ? prev.map((j) => (j.id === ev.data.id ? ev.data : j)) : [ev.data, ...prev];
            return next.slice(0, 50);
          });
          if (ev.data.status !== 'running' && ev.data.status !== 'awaiting_approval') {
            setStreaming((prev) => (prev && prev.jobId === ev.data.id ? null : prev));
          }
          break;

        case 'approval_requested':
          setPendingApprovals((prev) => {
            if (prev.some((a) => a.id === ev.data.id)) return prev;
            return [ev.data, ...prev];
          });
          break;

        case 'approval_resolved':
          setPendingApprovals((prev) => prev.filter((a) => a.id !== ev.data.id));
          break;

        case 'tool_activity':
          break;

        case 'browser_state':
          setBrowserProfiles((prev) => {
            const old = prev.find((p) => p.id === ev.data.id);
            if (!old?.takeoverRequested && ev.data.takeoverRequested) {
              if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                new Notification(`Take Over Needed — ${ev.data.name}`, {
                  body: ev.data.takeoverReason || 'Manual verification or sign-in required.',
                });
              }
            }
            const exists = prev.some((p) => p.id === ev.data.id);
            return exists ? prev.map((p) => (p.id === ev.data.id ? ev.data : p)) : [...prev, ev.data];
          });
          break;

        case 'routine_updated':
          void refreshRoutinesCount();
          break;

        case 'channel_created':
          setChannels((prev) => (prev.some((c) => c.id === ev.data.id) ? prev : [...prev, ev.data]));
          break;

        case 'channel_updated':
          setChannels((prev) => prev.map((c) => (c.id === ev.data.id ? ev.data : c)));
          break;

        case 'channel_cleared':
          setMessagesByChannel((prev) => ({ ...prev, [ev.data.channelId]: [] }));
          setQueueByChannel((prev) => ({ ...prev, [ev.data.channelId]: [] }));
          break;

        case 'channel_deleted':
          setChannels((prev) => prev.filter((c) => c.id !== ev.data.channelId));
          setMessagesByChannel((prev) => {
            const next = { ...prev };
            delete next[ev.data.channelId];
            return next;
          });
          setQueueByChannel((prev) => {
            const next = { ...prev };
            delete next[ev.data.channelId];
            return next;
          });
          setSelectedRoomId((prev) => (prev === ev.data.channelId ? null : prev));
          break;

        case 'dashboard_updated':
          setDashboards((prev) => {
            const exists = prev.some((d) => d.id === ev.data.id);
            const next = exists ? prev.map((d) => (d.id === ev.data.id ? ev.data : d)) : [ev.data, ...prev];
            return next;
          });
          setDashboardRefreshTick((n) => n + 1);
          break;

        case 'dashboard_deleted':
          setDashboards((prev) => prev.filter((d) => d.id !== ev.data.dashboardId));
          setSelectedDashboardId((prev) => (prev === ev.data.dashboardId ? null : prev));
          break;

        case 'table_updated':
          setDashboardRefreshTick((n) => n + 1);
          break;

        case 'env_activity':
          setEnvActivityByAgent((prev) => {
            const list = prev[ev.data.agentId] ?? [];
            return { ...prev, [ev.data.agentId]: [ev.data, ...list].slice(0, 150) };
          });
          break;

        case 'env_file_changed':
          setFileChangeTick((n) => n + 1);
          break;

        case 'terminal_state':
          setTerminalStatesByAgent((prev) => ({ ...prev, [ev.data.agentId]: ev.data }));
          break;

        case 'desktop_state':
          setDesktopStatesByAgent((prev) => ({ ...prev, [ev.data.agentId]: ev.data }));
          break;

        case 'desktop_image_build':
          setDesktopImageBuild(ev.data);
          break;

        case 'desktop_takeover_requested':
          setSelectedRoomId(null);
          setSelectedDashboardId(null);
          setSelectedAgentId(ev.data.agentId);
          setIntelOpen(true);
          setIntelTab('desktop');
          break;

        case 'teach_step_recorded':
          setLatestLiveTeachStep({ recordingId: ev.data.recordingId, step: ev.data.step });
          setTeachRecordings((prev) =>
            prev.map((r) =>
              r.id === ev.data.recordingId
                ? { ...r, steps: [...r.steps, ev.data.step] }
                : r,
            ),
          );
          break;

        case 'teach_recording_updated':
          setTeachRecordings((prev) => {
            if (ev.data.status !== 'recording') {
              return prev.filter((r) => r.id !== ev.data.id);
            }
            const exists = prev.some((r) => r.id === ev.data.id);
            return exists ? prev.map((r) => (r.id === ev.data.id ? ev.data : r)) : [ev.data, ...prev];
          });
          break;

        case 'teach_recording_removed':
          setTeachRecordings((prev) => prev.filter((r) => r.id !== ev.data.recordingId));
          break;

        case 'notification': {
          const notif = ev.data;
          const notifSettings = globalSettingsRef.current.notificationsBackup;
          const toastsEnabled = notifSettings.desktopToastsEnabled !== false;

          if (notif.kind === 'feedback_resolved' || notif.feedbackCompletion) {
            void refreshFeedback();
            if (notifSettings.notifyOnFeedbackResolved === false) {
              break;
            }
            if (toastsEnabled) {
              setToasts((prev) => [notif, ...prev.filter((x) => x.id !== notif.id)].slice(0, 4));
              setTimeout(() => {
                setToasts((prev) => prev.filter((t) => t.id !== notif.id));
              }, 9000);
            }
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
              new Notification(notif.title, { body: notif.body });
            }
            break;
          }

          if (notif.kind === 'task_completed' || notif.taskCompletion) {
            const tc = notif.taskCompletion;
            const targetAgentId = tc?.agentId ?? notif.agentId ?? null;
            const targetAgent = targetAgentId
              ? agentsRef.current.find((a) => a.id === targetAgentId) ?? null
              : null;

            const allowed = targetAgent
              ? shouldNotifyOnAgentTaskCompletion({
                  agent: targetAgent,
                  notifications: notifSettings,
                })
              : notifSettings.notifyOnComplete !== false &&
                !(targetAgentId && notifSettings.mutedAgentIds?.includes(targetAgentId));

            if (!allowed) {
              break;
            }

            const isBackgroundAgent =
              !targetAgentId ||
              targetAgentId !== selectedAgentIdRef.current ||
              selectedRoomIdRef.current !== null ||
              selectedDashboardIdRef.current !== null ||
              (typeof document !== 'undefined' && document.hidden);

            if (!isBackgroundAgent) {
              break;
            }

            if (targetAgentId) {
              const status: AgentTaskCompletionStatus = tc?.status ?? 'completed';
              setCompletedUnreadByAgent((prev) => ({
                ...prev,
                [targetAgentId]: {
                  count: (prev[targetAgentId]?.count ?? 0) + 1,
                  status,
                  summary: tc?.summary || notif.body,
                },
              }));
            }

            if (toastsEnabled) {
              setToasts((prev) => [notif, ...prev.filter((x) => x.id !== notif.id)].slice(0, 4));
              setTimeout(() => {
                setToasts((prev) => prev.filter((t) => t.id !== notif.id));
              }, 9000);
            }
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
              new Notification(notif.title, { body: tc?.summary || notif.body });
            }
            break;
          }

          if (toastsEnabled) {
            setToasts((prev) => [notif, ...prev.filter((x) => x.id !== notif.id)].slice(0, 4));
            setTimeout(() => {
              setToasts((prev) => prev.filter((t) => t.id !== notif.id));
            }, 7000);
          }
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
            new Notification(notif.title, { body: notif.body });
          }
          break;
        }

        case 'audit_logged':
          setAuditLogs((prev) => [ev.data, ...prev].slice(0, 80));
          break;

        case 'settings_updated':
          setGlobalSettings(ev.data);
          break;

        case 'session_changed':
          void refreshAgentSessions(ev.data.agentId);
          void refreshMessages(ev.data.channelId);
          break;

        case 'channel_queue_updated':
          setQueueByChannel((prev) => ({ ...prev, [ev.data.channelId]: ev.data.items }));
          break;

        case 'turn_steered':
          break;

        case 'feedback_created':
          setFeedbackReports((prev) => [ev.data, ...prev.filter((r) => r.id !== ev.data.id)]);
          break;

        case 'feedback_updated':
          setFeedbackReports((prev) => prev.map((r) => (r.id === ev.data.id ? ev.data : r)));
          break;

        case 'feedback_deleted':
          setFeedbackReports((prev) => prev.filter((r) => r.id !== ev.data.id));
          break;

        case 'agent_inbox_updated':
          if (ev.data.toAgentId !== selectedAgentIdRef.current || selectedRoomIdRef.current !== null) {
            setUnreadByAgent((prev) => ({
              ...prev,
              [ev.data.toAgentId]: ev.data.unreadCount,
            }));
          }
          break;

        case 'agent_message_delivery': {
          if (ev.data.senderChannelId) {
            void refreshMessages(ev.data.senderChannelId);
          }
          if (ev.data.recipientChannelId && ev.data.recipientChannelId !== ev.data.senderChannelId) {
            void refreshMessages(ev.data.recipientChannelId);
          }
          if (ev.data.toAgentId !== selectedAgentIdRef.current || selectedRoomIdRef.current !== null) {
            setUnreadByAgent((prev) => ({
              ...prev,
              [ev.data.toAgentId]: (prev[ev.data.toAgentId] ?? 0) + 1,
            }));
            const toastId = `delivery-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            const toast: NotificationRecord = {
              id: toastId,
              level: 'info',
              title: `${ev.data.fromAgentName} → ${ev.data.toAgentName}`,
              body: ev.data.subject || ev.data.detail || 'Inter-agent message delivered',
              agentId: ev.data.toAgentId,
              channelId: ev.data.recipientChannelId ?? null,
              createdAt: ev.data.timestamp,
            };
            setToasts((prev) => [toast, ...prev].slice(0, 4));
            setTimeout(() => {
              setToasts((prev) => prev.filter((t) => t.id !== toastId));
            }, 5000);
          }
          break;
        }

        case 'skill_proposed': {
          if (selectedAgentIdRef.current === ev.data.agentId) {
            void refreshBrain(ev.data.agentId);
          }
          const toastId = `skill-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const toast: NotificationRecord = {
            id: toastId,
            level: 'info',
            title: 'New Skill Proposed',
            body: `"${ev.data.name || ev.data.filename}" is ready for review in Rules & Skills.`,
            agentId: ev.data.agentId,
            createdAt: new Date().toISOString(),
          };
          setToasts((prev) => [toast, ...prev].slice(0, 4));
          setTimeout(() => {
            setToasts((prev) => prev.filter((t) => t.id !== toastId));
          }, 6000);
          break;
        }

        case 'error':
          flushDeltas();
          setStreaming((prev) => (prev && prev.jobId === ev.data.jobId ? null : prev));
          if (
            ev.data.channelId &&
            (ev.data.code === 'auth_expired' || ev.data.code === 'rate_limited')
          ) {
            const chId = ev.data.channelId;
            setProviderAlertByChannel((prev) => ({
              ...prev,
              [chId]: {
                code: ev.data.code as 'auth_expired' | 'rate_limited',
                providerId: ev.data.providerId,
                message: ev.data.message,
              },
            }));
          }
          break;

        case 'mcp_status':
          break;

        case 'memory_auto_captured':
          if (selectedAgentIdRef.current === ev.data.agentId) {
            void refreshBrain(ev.data.agentId);
            setMemoryAutoCaptureTick((n) => n + 1);
          }
          break;

        case 'skill_revision_proposed':
          if (selectedAgentIdRef.current === ev.data.agentId) {
            void refreshBrain(ev.data.agentId);
            setSkillRevisionTick((n) => n + 1);
          }
          break;

        case 'workflow_run_updated':
          setWorkflowRuns((prev) => {
            const exists = prev.some((r) => r.id === ev.data.id);
            return exists ? prev.map((r) => (r.id === ev.data.id ? ev.data : r)) : [ev.data, ...prev];
          });
          break;

        case 'bridge_status_updated':
          break;
      }
    };

    const unsubscribe = subscribeSse(handleEvent, setConnected);
    return () => {
      if (deltaRafId !== null) {
        cancelAnimationFrame(deltaRafId);
        deltaRafId = null;
      }
      pendingDeltas = [];
      unsubscribe();
    };
  }, [authState, authEpoch, refreshBrain, refreshRoutinesCount, refreshAgentSessions, refreshMessages, refreshFeedback]);

  const handleSendMessage = async (content: string, attachmentIds: string[] = []) => {
    if (!activeChannelId) return;
    const optimisticId = `optimistic-${Date.now()}`;
    const startedIso = new Date().toISOString();
    setStreaming((prev) =>
      prev && prev.channelId === activeChannelId
        ? prev
        : {
            channelId: activeChannelId,
            agentId: selectedRoomId
              ? (activeRoom?.coordinatorAgentId ?? selectedAgent?.id ?? null)
              : (selectedAgent?.id ?? null),
            messageId: optimisticId,
            jobId: optimisticId,
            phase: 'thinking',
            phaseLabel: attachmentIds.length > 0 ? 'Dispatching with attachments…' : 'Dispatching to agent…',
            startedAt: startedIso,
            modelUsed: selectedAgent?.modelOverride ?? null,
            steps: [],
            text: '',
            reasoning: '',
          },
    );
    setSending(true);
    try {
      await api.sendMessage(activeChannelId, content, attachmentIds);
    } catch (err) {
      setStreaming((prev) => (prev && prev.messageId === optimisticId ? null : prev));
      throw err;
    } finally {
      setSending(false);
    }
  };

  const handleCancelJob = (jobId: string) => {
    void api.cancelJob(jobId);
  };

  const handleResolveApproval = async (approvalId: string, input: ResolveApprovalInput) => {
    await api.resolveApproval(approvalId, input);
    setPendingApprovals((prev) => prev.filter((a) => a.id !== approvalId));
  };

  const selectedProvider =
    selectedAgent?.primaryProviderId
      ? providers.find((p) => p.id === selectedAgent.primaryProviderId) ?? null
      : null;

  const selectedBrowserProfile = selectedAgent
    ? (selectedAgent.browserProfileId
        ? browserProfiles.find((p) => p.id === selectedAgent.browserProfileId) ?? null
        : null) ??
      browserProfiles.find((p) => p.agentId === selectedAgent.id) ??
      null
    : null;

  const activeTeachRecording = selectedAgent
    ? teachRecordings.find((r) => r.agentId === selectedAgent.id && r.status === 'recording') ?? null
    : null;

  const activeMessages = activeChannelId ? messagesByChannel[activeChannelId] ?? [] : [];
  const activeChannelApprovals = activeChannelId
    ? pendingApprovals.filter((a) => a.channelId === activeChannelId)
    : [];
  const pendingApprovalsByAgent = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const ap of pendingApprovals) {
      counts[ap.agentId] = (counts[ap.agentId] ?? 0) + 1;
    }
    return counts;
  }, [pendingApprovals]);
  const activeStream = streaming && streaming.channelId === activeChannelId ? streaming : null;
  const activeQueuedMessages = activeChannelId ? queueByChannel[activeChannelId] ?? [] : [];
  const activeJob = activeChannelId
    ? jobs.find((j) => j.channelId === activeChannelId && (j.status === 'running' || j.status === 'awaiting_approval')) ?? null
    : null;
  const activeFleetJobs = jobs.filter((j) => j.status === 'running' || j.status === 'awaiting_approval');
  const recentFleetJobs = jobs.filter((j) => j.status === 'completed' || j.status === 'failed' || j.status === 'cancelled');
  const runningJobsCount = jobs.filter((j) => j.status === 'running' || j.status === 'queued' || j.status === 'awaiting_approval').length;
  const onlineAgentsCount = agents.filter((a) => a.status !== 'offline').length;

  const activeDashboard = selectedDashboardId
    ? dashboards.find((d) => d.id === selectedDashboardId) ?? null
    : null;
  const activeContextModelId =
    selectedAgent?.modelOverride ||
    (typeof selectedProvider?.config?.model === 'string' && selectedProvider.config.model.trim()) ||
    '';
  const activeContextModelLabel = activeContextModelId
    ? selectedProvider?.modelCatalog?.find((m) => m.id.toLowerCase() === activeContextModelId.toLowerCase())?.label ||
      activeContextModelId.replace(/^accounts\/[^/]+\/models\//, '')
    : null;
  const activeContext: ActiveContextInfo | null = activeDashboard
    ? { kind: 'dashboard', title: activeDashboard.title }
    : activeRoom
      ? { kind: 'room', title: activeRoom.name }
      : selectedAgent
        ? {
            kind: 'agent',
            title: selectedAgent.name,
            status: selectedAgent.status,
            modelLabel: activeContextModelLabel,
          }
        : null;

  const queuedCountByChannel: Record<string, number> = {};
  for (const [chId, list] of Object.entries(queueByChannel)) {
    if (list.length > 0) queuedCountByChannel[chId] = list.length;
  }
  const hasRateLimitedProvider = providerTelemetry.some((p) => p.enabled && p.healthStatus === 'rate_limited');
  const openFeedbackCount = feedbackReports.filter((r) => r.status === 'open').length;
  const unseenCompletedFeedbackCount = countUnseenCompletedFeedbackReports(feedbackReports);

  const clearAgentUnreadIndicators = useCallback((agentId: string) => {
    setUnreadByAgent((prev) => {
      if (!(agentId in prev)) return prev;
      const next = { ...prev };
      delete next[agentId];
      return next;
    });
    setCompletedUnreadByAgent((prev) => {
      if (!(agentId in prev)) return prev;
      const next = { ...prev };
      delete next[agentId];
      return next;
    });
  }, []);

  const openAgentSession = useCallback(
    (agentId: string) => {
      setSelectedDashboardId(null);
      setSelectedRoomId(null);
      setSelectedAgentId(agentId);
      clearAgentUnreadIndicators(agentId);
      setMobileTab('chats');
      setRosterMobileOpen(false);
    },
    [clearAgentUnreadIndicators],
  );

  const handleMuteAgentCompletions = useCallback(async (agentId: string) => {
    const currentMuted = globalSettingsRef.current.notificationsBackup.mutedAgentIds ?? [];
    if (currentMuted.includes(agentId)) return;
    const nextMuted = [...currentMuted, agentId];
    setGlobalSettings((prev) => ({
      ...prev,
      notificationsBackup: { ...prev.notificationsBackup, mutedAgentIds: nextMuted },
    }));
    try {
      const res = await api.patchGlobalSettings({
        notificationsBackup: { mutedAgentIds: nextMuted },
      });
      setGlobalSettings(res.settings);
      setCompactionStatus(res.compactionStatus);
    } catch {
      // ignore transient error
    }
  }, []);

  const handleMarkFeedbackCompletionSeen = useCallback(async (reportId: string) => {
    const nowIso = new Date().toISOString();
    setFeedbackReports((prev) =>
      prev.map((r) => (r.id === reportId ? { ...r, completionSeenAt: r.completionSeenAt ?? nowIso } : r)),
    );
    try {
      const res = await api.markFeedbackCompletionSeen(reportId);
      if (res?.report) {
        setFeedbackReports((prev) => prev.map((r) => (r.id === res.report.id ? res.report : r)));
      }
    } catch {
      // ignore transient error
    }
  }, []);

  const handleMarkAllFeedbackCompletionsSeen = useCallback(async () => {
    const nowIso = new Date().toISOString();
    setFeedbackReports((prev) =>
      prev.map((r) =>
        r.status === 'resolved' && !r.completionSeenAt ? { ...r, completionSeenAt: nowIso } : r,
      ),
    );
    try {
      await api.markAllFeedbackCompletionsSeen({ markAll: true });
      await refreshFeedback();
    } catch {
      // ignore transient error
    }
  }, [refreshFeedback]);

  const commandItems: CommandItem[] = useMemo(() => {
    if (!commandPaletteOpen) return [];
    return [
    ...agents.map((a) => ({
      id: `agent-${a.id}`,
      group: 'Agents',
      label: a.name,
      subtitle: a.role,
      keywords: a.division,
      icon: (
        <AgentAvatarIcon
          agent={a}
          status={a.status}
          pendingApprovalsCount={pendingApprovalsByAgent[a.id] ?? 0}
          size={18}
        />
      ),
      statusDot:
        a.status === 'executing'
          ? ('working' as const)
          : a.status === 'awaiting_auth'
            ? ('approval' as const)
            : a.status === 'offline'
              ? ('offline' as const)
              : undefined,
      onSelect: () => {
        openAgentSession(a.id);
      },
    })),
    ...channels
      .filter((c) => c.kind === 'room')
      .map((room) => ({
        id: `room-${room.id}`,
        group: 'Channels',
        label: `#${room.name}`,
        subtitle: `${room.memberAgentIds.length} member${room.memberAgentIds.length === 1 ? '' : 's'}`,
        icon: <Hash className="w-3.5 h-3.5" />,
        onSelect: () => {
          setSelectedDashboardId(null);
          setSelectedRoomId(room.id);
        },
      })),
    ...dashboards.map((dash) => ({
      id: `dash-${dash.id}`,
      group: 'Dashboards',
      label: dash.title,
      subtitle: `${dash.widgets.length} widget${dash.widgets.length === 1 ? '' : 's'}`,
      icon: <LayoutDashboard className="w-3.5 h-3.5" />,
      onSelect: () => {
        setSelectedRoomId(null);
        setSelectedDashboardId(dash.id);
      },
    })),
    {
      id: 'act-new-agent',
      group: 'Quick Actions',
      label: 'Create new agent',
      subtitle: 'Configure identity, model, tools & environment',
      icon: <Plus className="w-3.5 h-3.5" />,
      onSelect: () => {
        setEditingAgent(null);
        setAgentModalSection('general');
        setAgentModalInitialMode('create');
        setAgentModalOpen(true);
      },
    },
    {
      id: 'act-import-agent',
      group: 'Quick Actions',
      label: 'Import external agent',
      subtitle: 'Import OpenBot JSON, generic JSON, or Markdown prompt',
      icon: <Plus className="w-3.5 h-3.5" />,
      onSelect: () => {
        setEditingAgent(null);
        setAgentModalSection('general');
        setAgentModalInitialMode('import');
        setAgentModalOpen(true);
      },
    },
    ...(selectedAgent && !activeRoom
      ? [
          {
            id: 'act-fresh-chat',
            group: 'Quick Actions',
            label: `Start fresh chat with ${selectedAgent.name}`,
            subtitle: 'Archive current thread and open a clean session',
            icon: <MessageSquarePlus className="w-3.5 h-3.5" />,
            onSelect: () => {
              void api.startFreshChat(selectedAgent.id, { carryOverSummary: false }).then(() =>
                Promise.all([
                  refreshAgentSessions(selectedAgent.id),
                  selectedAgent.dmChannelId ? refreshMessages(selectedAgent.dmChannelId) : Promise.resolve(),
                ]),
              );
            },
          },
        ]
      : []),
    {
      id: 'act-toggle-intel',
      group: 'Quick Actions',
      label: intelOpen ? 'Hide right inspector' : 'Show right inspector',
      subtitle: 'Browser, desktop, terminal, files & ops',
      icon: <PanelRight className="w-3.5 h-3.5" />,
      onSelect: () => {
        setIntelOpen((v) => {
          const next = !v;
          try {
            localStorage.setItem('cc_intel_open', next ? '1' : '0');
          } catch {
            // ignore
          }
          return next;
        });
      },
    },
    {
      id: 'act-cycle-theme',
      group: 'Quick Actions',
      label: 'Cycle color theme',
      subtitle: `Current: ${themeMode}`,
      icon: <Moon className="w-3.5 h-3.5" />,
      onSelect: cycleTheme,
    },
    {
      id: 'tool-settings',
      group: 'Tools & Settings',
      label: 'Global Settings',
      subtitle: 'Appearance, memory, security, environments & backups',
      icon: <Settings className="w-3.5 h-3.5" />,
      shortcut: 'Ctrl+,',
      onSelect: () => {
        setSettingsInitialTab('appearance');
        setSettingsModalOpen(true);
      },
    },
    {
      id: 'tool-providers',
      group: 'Tools & Settings',
      label: 'Model Providers',
      subtitle: 'Subscriptions, API keys, Fireworks custom models & local GPUs',
      icon: <Server className="w-3.5 h-3.5" />,
      onSelect: () => {
        setFocusProviderId(null);
        setFocusProviderFamily(null);
        setProvidersModalOpen(true);
      },
    },
    {
      id: 'tool-mcp',
      group: 'Tools & Settings',
      label: 'MCP Hub & Connectors',
      subtitle: 'Composio, toolkits, MCP servers & allowlists',
      icon: <Plug className="w-3.5 h-3.5" />,
      onSelect: () => setMcpModalOpen(true),
    },
    {
      id: 'tool-vault',
      group: 'Tools & Settings',
      label: 'Encrypted Vault',
      subtitle: 'AES-256-GCM credentials, API keys & cards',
      icon: <KeyRound className="w-3.5 h-3.5" />,
      onSelect: () => setVaultModalOpen(true),
    },
    {
      id: 'tool-workflows',
      group: 'Tools & Settings',
      label: 'Workflows',
      subtitle: 'Visual workflow canvas, runs & approvals',
      icon: <Globe className="w-3.5 h-3.5" />,
      onSelect: () => setWorkflowsModalOpen(true),
    },
    {
      id: 'tool-automation',
      group: 'Tools & Settings',
      label: 'Automations & Webhooks',
      subtitle: `${scheduledRoutines} enabled routine${scheduledRoutines === 1 ? '' : 's'}`,
      icon: <Clock className="w-3.5 h-3.5" />,
      onSelect: () => setAutomationModalOpen(true),
    },
    {
      id: 'tool-tables',
      group: 'Tools & Settings',
      label: 'Shared Tables',
      subtitle: 'Structured agent-maintained datasets',
      icon: <Table2 className="w-3.5 h-3.5" />,
      onSelect: () => setTablesModalOpen(true),
    },
    {
      id: 'tool-telemetry',
      group: 'Tools & Settings',
      label: 'Telemetry & Remote Access',
      subtitle: 'Token usage, costs, Tailscale & bearer auth',
      icon: <BarChart3 className="w-3.5 h-3.5" />,
      onSelect: () => setTelemetryModalOpen(true),
    },
    {
      id: 'tool-teach',
      group: 'Tools & Settings',
      label: 'Teach a Task & Recorded Skills',
      subtitle: 'Record, inspect, edit steps, and replay Browser or VM workflows',
      icon: <Video className="w-3.5 h-3.5" />,
      onSelect: () => {
        setTeachModalReRecord(null);
        setTeachModalOpen(true);
      },
    },
    {
      id: 'tool-feedback',
      group: 'Tools & Settings',
      label: 'Feedback Hub',
      subtitle:
        unseenCompletedFeedbackCount > 0
          ? `${unseenCompletedFeedbackCount} completed · ${openFeedbackCount} open`
          : `${openFeedbackCount} open report${openFeedbackCount === 1 ? '' : 's'}`,
      icon: <Bug className="w-3.5 h-3.5" />,
      onSelect: () => setFeedbackModalOpen(true),
    },
  ];
  }, [commandPaletteOpen, agents, channels, dashboards, selectedAgent, activeRoom, intelOpen, themeMode, scheduledRoutines, openFeedbackCount, unseenCompletedFeedbackCount, pendingApprovalsByAgent, openAgentSession]);

  const hasActiveBackground =
    globalSettings.appearance.backgroundSource === 'preset' ||
    (globalSettings.appearance.backgroundSource === 'image' && Boolean(globalSettings.appearance.backgroundImageId)) ||
    (globalSettings.appearance.backgroundSource === 'html' && globalSettings.appearance.backgroundHtml.trim().length > 0);

  const handleBrowserLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = loginToken.trim();
    if (!trimmed) {
      setLoginError('Enter your Command Center bearer token.');
      return;
    }
    setLoginBusy(true);
    setLoginError(null);
    try {
      await api.loginWithToken(trimmed);
      setAuthToken(trimmed);
      setLoginToken('');
      setAuthState('ready');
      setAuthEpoch((n) => n + 1);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Invalid Command Center bearer token.');
    } finally {
      setLoginBusy(false);
    }
  };

  if (authState === 'checking') {
    return (
      <div
        className="min-h-screen flex items-center justify-center p-6"
        style={{ backgroundColor: 'var(--bg-base, #090a0d)' }}
      >
        <div className="w-full max-w-sm space-y-3">
          <SkeletonCard lines={2} />
          <div className="text-center text-[12px]" style={{ color: 'var(--text-muted, #6c7486)' }}>
            Connecting to Command Center…
          </div>
        </div>
      </div>
    );
  }

  if (onboardingOpen || authState === 'onboarding') {
    return (
      <MobileOnboarding
        initialQrPayload={pendingDeepLinkPair}
        onCancel={
          hostProfiles.length > 0 || !isNativeAndroid()
            ? () => {
                setOnboardingOpen(false);
                setPendingDeepLinkPair(null);
                if (authState === 'onboarding') setAuthState('ready');
              }
            : undefined
        }
        onPaired={(profile) => {
          setHostProfiles((prev) =>
            prev.some((p) => p.id === profile.id)
              ? prev.map((p) => (p.id === profile.id ? profile : p))
              : [profile, ...prev],
          );
          setActiveHostId(profile.id);
          setHostReachability((prev) => ({
            ...prev,
            [profile.id]: { reachable: true, latencyMs: profile.lastLatencyMs ?? null },
          }));
          setPendingDeepLinkPair(null);
          setOnboardingOpen(false);
          setMobileTab('chats');
          setAuthState('ready');
          setAuthEpoch((n) => n + 1);
        }}
      />
    );
  }

  if (authState === 'login_required') {
    return (
      <div
        className="min-h-screen flex items-center justify-center p-4"
        style={{ backgroundColor: 'var(--bg-base, #090a0d)', color: 'var(--text-primary, #f4f5f7)' }}
      >
        <form
          onSubmit={(e) => void handleBrowserLogin(e)}
          className="w-full max-w-md border rounded-2xl p-6 space-y-4 cc-modal-in"
          style={{
            backgroundColor: 'var(--bg-panel, #13161c)',
            borderColor: 'var(--border-default, rgba(255,255,255,0.12))',
            boxShadow: 'var(--shadow-modal)',
          }}
        >
          <div className="space-y-1">
            <h1 className="text-[16px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary, #f4f5f7)' }}>
              Sign in to Command Center
            </h1>
            <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary, #a1a8b8)' }}>
              Remote Bearer Auth is enabled. Paste your token to start a secure session cookie.
            </p>
          </div>
          {loginError && (
            <div
              className="p-2.5 rounded-lg border text-[12px]"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'rgba(244,63,94,0.35)',
                color: 'var(--status-danger-text)',
              }}
            >
              {loginError}
            </div>
          )}
          <input
            type="password"
            autoFocus
            value={loginToken}
            onChange={(e) => setLoginToken(e.target.value)}
            placeholder="cc_..."
            className="w-full px-3 py-2 rounded-lg border font-mono-tech text-[12.5px] outline-none"
            style={{
              backgroundColor: 'var(--bg-input, #0c0e12)',
              borderColor: 'var(--border-default, rgba(255,255,255,0.12))',
              color: 'var(--text-primary, #f4f5f7)',
            }}
          />
          <button
            type="submit"
            disabled={loginBusy}
            className="w-full py-2 rounded-lg text-[13px] font-medium cursor-pointer disabled:opacity-50 hover:brightness-110 transition-all"
            style={{
              backgroundColor: 'var(--accent-primary, #60a5fa)',
              color: '#090a0d',
            }}
          >
            {loginBusy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="text-[11.5px]" style={{ color: 'var(--text-muted, #6c7486)' }}>
            Find or rotate this token on the host desktop app under <strong>Settings → Vault &amp; Security</strong>.
          </p>
        </form>
      </div>
    );
  }

  const activeHostProfile = activeHostId ? hostProfiles.find((p) => p.id === activeHostId) ?? null : null;
  const hubHostItems: HubHostItem[] = hostProfiles.map((p) => ({
    id: p.id,
    hostName: p.hostName,
    activeUrl: p.activeUrl,
    urls: p.urls,
    latencyMs: hostReachability[p.id]?.latencyMs ?? p.lastLatencyMs ?? null,
    reachable: hostReachability[p.id]?.reachable ?? (p.id === activeHostId ? connected : undefined),
    lastConnectedAt: p.lastConnectedAt ?? null,
    daemonVersion: p.daemonVersion ?? null,
  }));

  const handleSelectHost = async (hostId: string) => {
    const target = hostProfiles.find((p) => p.id === hostId);
    if (!target) return;
    setActiveHostId(hostId);
    setProbingHostId(hostId);
    applyActiveHostConnection(target.activeUrl, target.token);
    const probeRes = await probeAndSelectBestUrl(target, 2500);
    setProbingHostId(null);
    const updated: HostProfile = {
      ...target,
      activeUrl: probeRes.selectedUrl,
      lastLatencyMs: probeRes.latencyMs,
      lastConnectedAt: probeRes.reachable ? new Date().toISOString() : target.lastConnectedAt,
      hostName: probeRes.status?.hostName || target.hostName,
      daemonVersion: probeRes.status?.daemonVersion || target.daemonVersion,
    };
    setHostReachability((prev) => ({
      ...prev,
      [hostId]: { reachable: probeRes.reachable, latencyMs: probeRes.latencyMs },
    }));
    setHostProfiles((prev) => prev.map((p) => (p.id === hostId ? updated : p)));
    await upsertHostProfile(updated, true);
    setAuthEpoch((n) => n + 1);
    setMobileTab('chats');
  };

  const handleProbeAllHosts = async () => {
    if (hostProfiles.length === 0) return;
    setProbingHostId('__all__');
    await Promise.all(
      hostProfiles.map(async (prof) => {
        const res = await probeAndSelectBestUrl(prof, 2500);
        setHostReachability((prev) => ({
          ...prev,
          [prof.id]: { reachable: res.reachable, latencyMs: res.latencyMs },
        }));
      }),
    );
    if (activeHostProfile) {
      applyActiveHostConnection(activeHostProfile.activeUrl, activeHostProfile.token);
    }
    setProbingHostId(null);
  };

  const handleRemoveHost = async (hostId: string) => {
    const res = await removeHostProfile(hostId);
    setHostProfiles(res.profiles);
    setActiveHostId(res.activeHostId);
    if (res.activeHostId) {
      const nextProf = res.profiles.find((p) => p.id === res.activeHostId);
      if (nextProf) {
        applyActiveHostConnection(nextProf.activeUrl, nextProf.token);
        setAuthEpoch((n) => n + 1);
      }
    } else if (isNativeAndroid()) {
      setOnboardingOpen(true);
      setAuthState('onboarding');
    }
  };

  const renderRosterRail = (inDrawer: boolean) => (
    <RosterRail
      agents={agents}
      channels={channels}
      dashboards={dashboards}
      providers={providers}
      selectedAgentId={activeRoom || selectedDashboardId ? null : selectedAgentId}
      selectedChannelId={selectedDashboardId ? null : selectedRoomId}
      selectedDashboardId={selectedDashboardId}
      queuedCountByChannel={queuedCountByChannel}
      unreadByAgent={unreadByAgent}
      completedUnreadByAgent={completedUnreadByAgent}
      pendingApprovalsByAgent={pendingApprovalsByAgent}
      streamingAgentId={
        activeStream && isAgentActivityTypingPhase(activeStream.phase)
          ? (activeStream.agentId ?? activeJob?.agentId ?? null)
          : null
      }
      scheduledRoutines={scheduledRoutines}
      openFeedbackCount={openFeedbackCount}
      unseenCompletedFeedbackCount={unseenCompletedFeedbackCount}
      outdatedCliCount={outdatedCliCount}
      hasRateLimitedProvider={hasRateLimitedProvider}
      inDrawer={inDrawer}
      onSelectAgent={(id) => {
        openAgentSession(id);
      }}
      onSelectRoom={(chId) => {
        setSelectedDashboardId(null);
        setSelectedRoomId(chId);
        setMobileTab('chats');
        setRosterMobileOpen(false);
      }}
      onSelectDashboard={(dashId) => {
        setSelectedRoomId(null);
        setSelectedDashboardId(dashId);
        setMobileTab('chats');
        setRosterMobileOpen(false);
      }}
      onNewAgent={() => {
        setEditingAgent(null);
        setAgentModalSection('general');
        setAgentModalInitialMode('create');
        setAgentModalOpen(true);
      }}
      onOpenImportAgent={() => {
        setEditingAgent(null);
        setAgentModalSection('general');
        setAgentModalInitialMode('import');
        setAgentModalOpen(true);
      }}
      onNewChannel={() => {
        setEditingChannel(null);
        setChannelModalOpen(true);
      }}
      onNewDashboard={() => setDashboardModalOpen(true)}
      onOpenWorkflows={() => setWorkflowsModalOpen(true)}
      onQuickMessageTarget={async (channelId, text) => {
        await api.sendMessage(channelId, text, []);
      }}
      onFreshChatAgent={(agentId) => {
        const target = agents.find((a) => a.id === agentId);
        void api.startFreshChat(agentId, { carryOverSummary: false }).then(() =>
          Promise.all([
            refreshAgentSessions(agentId),
            target?.dmChannelId ? refreshMessages(target.dmChannelId) : Promise.resolve(),
          ]),
        );
        openAgentSession(agentId);
      }}
      onEditAgent={(ag) => {
        setEditingAgent(ag);
        setAgentModalSection('general');
        setAgentModalInitialMode('edit');
        setAgentModalOpen(true);
      }}
      onEditChannel={(room) => {
        setEditingChannel(room);
        setChannelModalOpen(true);
      }}
      onDeleteAgent={async (ag) => {
        await api.deleteAgent(ag.id);
        deleteSavedAgentPortrait3d(ag.id);
        setAgents((prev) => prev.filter((x) => x.id !== ag.id));
        if (ag.dmChannelId) {
          const dmId = ag.dmChannelId;
          setMessagesByChannel((prev) => {
            if (!(dmId in prev)) return prev;
            const next = { ...prev };
            delete next[dmId];
            return next;
          });
          setQueueByChannel((prev) => {
            if (!(dmId in prev)) return prev;
            const next = { ...prev };
            delete next[dmId];
            return next;
          });
        }
        setSessionsByAgent((prev) => {
          if (!(ag.id in prev)) return prev;
          const next = { ...prev };
          delete next[ag.id];
          return next;
        });
        setDesktopStatesByAgent((prev) => {
          if (!(ag.id in prev)) return prev;
          const next = { ...prev };
          delete next[ag.id];
          return next;
        });
        setTerminalStatesByAgent((prev) => {
          if (!(ag.id in prev)) return prev;
          const next = { ...prev };
          delete next[ag.id];
          return next;
        });
        setEnvActivityByAgent((prev) => {
          if (!(ag.id in prev)) return prev;
          const next = { ...prev };
          delete next[ag.id];
          return next;
        });
        setSelectedAgentId((prev) => (prev === ag.id ? null : prev));
        await Promise.all([refreshAgents(), refreshOps()]);
      }}
      onDeleteChannel={async (channelId) => {
        await api.deleteChannel(channelId);
        setChannels((prev) => prev.filter((c) => c.id !== channelId));
        setMessagesByChannel((prev) => {
          if (!(channelId in prev)) return prev;
          const next = { ...prev };
          delete next[channelId];
          return next;
        });
        setQueueByChannel((prev) => {
          if (!(channelId in prev)) return prev;
          const next = { ...prev };
          delete next[channelId];
          return next;
        });
        setSelectedRoomId((prev) => (prev === channelId ? null : prev));
      }}
      onOpenSettings={() => {
        setSettingsInitialTab('appearance');
        setSettingsModalOpen(true);
      }}
      onOpenProviders={() => {
        setFocusProviderId(null);
        setFocusProviderFamily(null);
        setProvidersModalOpen(true);
      }}
      onOpenMcpHub={() => setMcpModalOpen(true)}
      onOpenAutomation={() => setAutomationModalOpen(true)}
      onOpenVault={() => setVaultModalOpen(true)}
      onOpenTables={() => setTablesModalOpen(true)}
      onOpenTelemetry={() => setTelemetryModalOpen(true)}
      onOpenFeedback={() => setFeedbackModalOpen(true)}
      mobileOpen={isDesktopLayout ? rosterMobileOpen : false}
      onCloseMobile={() => setRosterMobileOpen(false)}
      onCloseMobileDrawer={() => setRosterMobileOpen(false)}
    />
  );

  const dashboardViewNode = selectedDashboardId ? (
    <DashboardView
      dashboardId={selectedDashboardId}
      agents={agents}
      pendingApprovalsByAgent={pendingApprovalsByAgent}
      refreshTick={dashboardRefreshTick}
      onDeleted={() => {
        setSelectedDashboardId(null);
      }}
      onAskAgentToUpdate={async (agentId, prompt) => {
        const target = agents.find((a) => a.id === agentId);
        if (!target?.dmChannelId) return;
        setSelectedDashboardId(null);
        setSelectedRoomId(null);
        setSelectedAgentId(target.id);
        setMobileTab('chats');
        await api.sendMessage(target.dmChannelId, prompt);
      }}
    />
  ) : null;

  const operationsConsoleNode = (
    <OperationsConsole
      agent={selectedAgent}
      agents={agents}
      activeRoom={activeRoom}
      activeChannelId={activeChannelId}
      provider={selectedProvider}
      providerAlert={activeChannelId ? providerAlertByChannel[activeChannelId] ?? null : null}
      messages={activeMessages}
      pendingApprovals={activeChannelApprovals}
      pendingApprovalsByAgent={pendingApprovalsByAgent}
      streaming={activeStream}
      onEditRoom={(room) => {
        setEditingChannel(room);
        setChannelModalOpen(true);
      }}
      onClearRoomMessages={async (roomId) => {
        await api.clearChannelMessages(roomId);
        setMessagesByChannel((prev) => ({ ...prev, [roomId]: [] }));
        setQueueByChannel((prev) => ({ ...prev, [roomId]: [] }));
      }}
      onDeleteRoom={async (roomId) => {
        await api.deleteChannel(roomId);
        setChannels((prev) => prev.filter((c) => c.id !== roomId));
        setMessagesByChannel((prev) => {
          const next = { ...prev };
          delete next[roomId];
          return next;
        });
        setSelectedRoomId((prev) => (prev === roomId ? null : prev));
      }}
      activeJob={activeJob}
      sending={sending}
      activeTeachRecording={activeTeachRecording}
      queuedMessages={activeQueuedMessages}
      onQueueOrSteer={async (content, attachmentIds, mode: QueuedMessageMode) => {
        if (!activeChannelId) return;
        const res = await api.enqueueOrSteerMessage(activeChannelId, content, attachmentIds, mode);
        setQueueByChannel((prev) => ({ ...prev, [activeChannelId]: res.queue }));
      }}
      onUpdateQueuedMessage={async (queuedId, patch) => {
        if (!activeChannelId) return;
        const res = await api.updateQueuedMessage(activeChannelId, queuedId, patch);
        setQueueByChannel((prev) => ({ ...prev, [activeChannelId]: res.items }));
      }}
      onRemoveQueuedMessage={async (queuedId) => {
        if (!activeChannelId) return;
        const res = await api.removeQueuedMessage(activeChannelId, queuedId);
        setQueueByChannel((prev) => ({ ...prev, [activeChannelId]: res.items }));
      }}
      onResendMessage={async (messageId, mode) => {
        if (!activeChannelId) return;
        const res = await api.resendMessage(activeChannelId, messageId, mode);
        if (res.queue) {
          setQueueByChannel((prev) => ({ ...prev, [activeChannelId]: res.queue }));
        }
      }}
      spellCheckEnabled={globalSettings.appearance.spellCheckEnabled ?? true}
      onSendMessage={handleSendMessage}
      onCancelJob={handleCancelJob}
      onResolveApproval={handleResolveApproval}
      onStartTeach={async (target) => {
        if (!selectedAgent || !activeChannelId) return;
        const resolvedTarget = target ?? 'browser';
        const rec = await api.startTeachRecording({
          agentId: selectedAgent.id,
          channelId: activeChannelId,
          headless: resolvedTarget === 'desktop_vm' ? false : true,
          target: resolvedTarget,
        });
        setTeachRecordings((prev) => [rec, ...prev.filter((r) => r.id !== rec.id)]);
        const nextTab = resolvedTarget === 'desktop_vm' ? 'desktop' : 'browser';
        setIntelTab(nextTab);
        setIntelOpen(true);
        if (!isDesktopLayout) {
          setMobileLiveSubTab(nextTab);
          setMobileTab('live');
        }
      }}
      onStopTeach={async (recordingId, name) => {
        await api.stopTeachRecording(recordingId, {
          channelId: activeChannelId ?? undefined,
          postToChat: true,
          name,
        });
        setTeachRecordings((prev) => prev.filter((r) => r.id !== recordingId));
      }}
      onCancelTeach={async (recordingId) => {
        await api.cancelTeachRecording(recordingId);
        setTeachRecordings((prev) => prev.filter((r) => r.id !== recordingId));
      }}
      onTeachSkillSaved={async (aId) => {
        await refreshBrain(aId);
        await refreshRoutinesCount();
      }}
      onDismissTeachDraft={async (recordingId, chId) => {
        await api.dismissTeachDraft(recordingId, chId);
      }}
      onEditAgent={(section) => {
        setEditingAgent(selectedAgent);
        setAgentModalSection(section ?? 'general');
        setAgentModalInitialMode('edit');
        setAgentModalOpen(true);
      }}
      sessionSnapshot={!activeRoom && selectedAgent ? sessionsByAgent[selectedAgent.id] ?? null : null}
      onCompactSession={
        !activeRoom && selectedAgent
          ? async () => {
              await api.compactAgentSession(selectedAgent.id);
              await Promise.all([
                refreshAgentSessions(selectedAgent.id),
                selectedAgent.dmChannelId ? refreshMessages(selectedAgent.dmChannelId) : Promise.resolve(),
              ]);
            }
          : undefined
      }
      onFreshChat={
        !activeRoom && selectedAgent
          ? async (carryOverSummary) => {
              await api.startFreshChat(selectedAgent.id, { carryOverSummary });
              await Promise.all([
                refreshAgentSessions(selectedAgent.id),
                selectedAgent.dmChannelId ? refreshMessages(selectedAgent.dmChannelId) : Promise.resolve(),
              ]);
            }
          : undefined
      }
      onDeleteCurrentSession={
        !activeRoom && selectedAgent
          ? async () => {
              const snap = sessionsByAgent[selectedAgent.id];
              if (!snap) return;
              await api.deleteAgentSession(selectedAgent.id, snap.activeSession.id);
              await Promise.all([
                refreshAgentSessions(selectedAgent.id),
                selectedAgent.dmChannelId ? refreshMessages(selectedAgent.dmChannelId) : Promise.resolve(),
              ]);
            }
          : undefined
      }
      onOpenSessionHistory={!activeRoom && selectedAgent ? () => setSessionHistoryOpen(true) : undefined}
      globalDefaultApprovalMode={globalSettings.security.defaultApprovalMode ?? 'manual'}
      approvalStrictness={globalSettings.security}
      onSetAgentApprovalMode={async (agentId, nextMode) => {
        const res = await api.setAgentApprovalMode(agentId, nextMode);
        setAgents((prev) => prev.map((a) => (a.id === res.agent.id ? res.agent : a)));
      }}
      verboseMode={Boolean(globalSettings.appearance.verboseActivityMode)}
      onToggleVerboseMode={() => {
        const next = !globalSettings.appearance.verboseActivityMode;
        setGlobalSettings((prev) => ({
          ...prev,
          appearance: { ...prev.appearance, verboseActivityMode: next },
        }));
        void api
          .patchGlobalSettings({ appearance: { verboseActivityMode: next } })
          .then((res) => setGlobalSettings(res.settings))
          .catch(() => {});
      }}
      onOpenProviders={() => {
        setFocusProviderId(null);
        setProvidersModalOpen(true);
      }}
      onRefreshProviders={refreshProviders}
      onReauthProvider={(provId) => {
        setFocusProviderId(provId ?? selectedProvider?.id ?? null);
        setProvidersModalOpen(true);
      }}
      onDismissProviderAlert={() => {
        if (!activeChannelId) return;
        setProviderAlertByChannel((prev) => {
          const next = { ...prev };
          delete next[activeChannelId];
          return next;
        });
      }}
      onTakeOverInBrowser={(profileId) => {
        setIntelTab('browser');
        setIntelOpen(true);
        if (!isDesktopLayout) {
          setMobileLiveSubTab('browser');
          setMobileTab('live');
        }
        void api.takeoverBrowser(profileId, undefined, false).then((p) => {
          setBrowserProfiles((prev) =>
            prev.some((x) => x.id === p.id) ? prev.map((x) => (x.id === p.id ? p : x)) : [...prev, p],
          );
        });
      }}
      onHandBackBrowser={async (profileId) => {
        const p = await api.handBackBrowser(profileId);
        setBrowserProfiles((prev) =>
          prev.some((x) => x.id === p.id) ? prev.map((x) => (x.id === p.id ? p : x)) : [...prev, p],
        );
      }}
      onJumpToTab={(tab) => {
        setIntelTab(tab);
        setIntelOpen(true);
        if (!isDesktopLayout) {
          if (tab === 'browser') {
            setMobileLiveSubTab('browser');
            setMobileTab('live');
          } else if (tab === 'ops') {
            setMobileTab('approvals');
          } else {
            setMobileTab('live');
          }
        }
      }}
      hasBackground={hasActiveBackground}
      chatReadabilityShield={globalSettings.appearance.chatReadabilityShield}
      chatShieldOpacity={globalSettings.appearance.chatShieldOpacity ?? 55}
    />
  );

  const hasTakeoverAlert =
    browserProfiles.some((p) => p.takeoverRequested) ||
    Object.values(desktopStatesByAgent).some((d) => d.controlMode === 'human_takeover');

  const mobileLiveViewNode = (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div
        className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 border-b overflow-x-auto cc-no-scrollbar"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        {(
          [
            { id: 'browser', label: 'Browser', Icon: Globe },
            { id: 'desktop', label: 'Desktop', Icon: Monitor },
            { id: 'terminal', label: 'Terminal', Icon: TerminalSquare },
            { id: 'files', label: 'Files', Icon: FileCode2 },
            { id: 'activity', label: 'Activity', Icon: Activity },
          ] as const
        ).map(({ id, label, Icon }) => {
          const active = mobileLiveSubTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setMobileLiveSubTab(id)}
              className="inline-flex items-center gap-1.5 px-3 min-h-[36px] rounded-lg text-[12px] font-medium shrink-0 cursor-pointer"
              style={{
                backgroundColor: active ? 'var(--accent-bg)' : 'transparent',
                color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          );
        })}
      </div>
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {mobileLiveSubTab === 'browser' && (
          <LiveBrowserPanel
            agent={selectedAgent}
            profile={selectedBrowserProfile}
            allProfiles={browserProfiles}
            isTabletopMode={posture === 'tabletop'}
            tabletopControlsHost={posture === 'tabletop' ? tabletopControlsHost : null}
            onProfileUpdated={(profile) => {
              setBrowserProfiles((prev) =>
                prev.some((p) => p.id === profile.id)
                  ? prev.map((p) => (p.id === profile.id ? profile : p))
                  : [...prev, profile],
              );
            }}
            onBrowserProfilesChanged={async () => {
              await Promise.all([refreshAgents(), refreshOps()]);
            }}
          />
        )}
        {mobileLiveSubTab === 'desktop' && selectedAgent && (
          <LiveDesktopPanel
            agent={selectedAgent}
            desktopState={desktopStatesByAgent[selectedAgent.id] ?? null}
            isTabletopMode={posture === 'tabletop'}
            tabletopControlsHost={posture === 'tabletop' ? tabletopControlsHost : null}
            onDesktopStateUpdated={(st) => {
              setDesktopStatesByAgent((prev) => ({ ...prev, [st.agentId]: st }));
            }}
            onOpenEnvironmentsSettings={() => {
              setSettingsInitialTab('desktopEnvironments');
              setSettingsModalOpen(true);
            }}
          />
        )}
        {mobileLiveSubTab === 'desktop' && !selectedAgent && (
          <div className="p-6 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
            Select an agent from the roster to open its Live Desktop.
          </div>
        )}
        {mobileLiveSubTab === 'terminal' && selectedAgent && (
          <TerminalPanel
            agent={selectedAgent}
            terminalState={terminalStatesByAgent[selectedAgent.id] ?? null}
            onTerminalStateChange={(st) => {
              setTerminalStatesByAgent((prev) => ({ ...prev, [st.agentId]: st }));
            }}
          />
        )}
        {mobileLiveSubTab === 'files' && selectedAgent && (
          <FilesPanel agent={selectedAgent} fileChangeTick={fileChangeTick} />
        )}
        {mobileLiveSubTab === 'activity' && selectedAgent && (
          <ActivityPanel items={envActivityByAgent[selectedAgent.id] ?? []} />
        )}
      </div>
    </div>
  );

  const renderIntelDrawer = (docked: boolean) => (
    <IntelDrawer
      open={isDesktopLayout ? intelOpen : true}
      docked={docked}
      activeTab={intelTab}
      onTabChange={setIntelTab}
      onClose={() => setIntelOpen(false)}
      agent={selectedAgent}
      agents={agents}
      brain={brain}
      browserProfile={selectedBrowserProfile}
      browserProfiles={browserProfiles}
      spellCheckEnabled={globalSettings.appearance.spellCheckEnabled ?? true}
      onBrowserProfileUpdated={(profile) => {
        setBrowserProfiles((prev) =>
          prev.some((p) => p.id === profile.id)
            ? prev.map((p) => (p.id === profile.id ? profile : p))
            : [...prev, profile],
        );
      }}
      onBrowserProfilesChanged={async () => {
        await Promise.all([refreshAgents(), refreshOps()]);
      }}
      terminalState={selectedAgent ? terminalStatesByAgent[selectedAgent.id] ?? null : null}
      onTerminalStateChange={(st) => {
        setTerminalStatesByAgent((prev) => ({ ...prev, [st.agentId]: st }));
      }}
      desktopState={selectedAgent ? desktopStatesByAgent[selectedAgent.id] ?? null : null}
      onDesktopStateUpdated={(st) => {
        setDesktopStatesByAgent((prev) => ({ ...prev, [st.agentId]: st }));
      }}
      onOpenEnvironmentsSettings={() => {
        setSettingsInitialTab('desktopEnvironments');
        setSettingsModalOpen(true);
      }}
      envActivities={selectedAgent ? envActivityByAgent[selectedAgent.id] ?? [] : []}
      fileChangeTick={fileChangeTick}
      jobs={jobs}
      pendingApprovals={pendingApprovals}
      auditLogs={auditLogs}
      onRefreshBrain={refreshBrain}
      onCancelJob={handleCancelJob}
      onResolveApproval={handleResolveApproval}
      onOpenTeachModal={() => {
        setTeachModalReRecord(null);
        setTeachModalOpen(true);
      }}
      onReRecordTaughtSkill={(wf) => {
        setTeachModalReRecord({ name: wf.name, targetKind: wf.targetKind });
        setTeachModalOpen(true);
      }}
      memoryAutoCaptureTick={memoryAutoCaptureTick}
      skillRevisionTick={skillRevisionTick}
    />
  );

  return (
    <>
      <BackgroundLayer appearance={globalSettings.appearance} />
      {isDesktopLayout ? (
      <div className="app-shell">
      <TopStatusBar
        connected={connected}
        activeContext={activeContext}
        onlineAgents={onlineAgentsCount}
        totalAgents={agents.length}
        runningJobs={runningJobsCount}
        activeJobs={activeFleetJobs}
        recentJobs={recentFleetJobs}
        outdatedCliCount={outdatedCliCount}
        onJumpToAgent={(aId) => {
          openAgentSession(aId);
        }}
        onCancelJob={handleCancelJob}
        pendingApprovals={pendingApprovals.length}
        pendingApprovalItems={pendingApprovals}
        agents={agents}
        onResolveApproval={handleResolveApproval}
        onOpenStandingApprovals={() => {
          setMcpInitialTab('grants');
          setMcpModalOpen(true);
        }}
        scheduledRoutines={scheduledRoutines}
        providers={providerTelemetry}
        themeMode={themeMode}
        localModelsPaused={globalSettings.providers.localModelsPaused}
        onToggleLocalModelsPaused={(paused) => {
          void api
            .patchGlobalSettings({ providers: { localModelsPaused: paused } })
            .then((res) => {
              setGlobalSettings(res.settings);
              setCompactionStatus(res.compactionStatus);
            })
            .catch(() => {});
        }}
        onCycleTheme={cycleTheme}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onOpenSettings={() => {
          setSettingsInitialTab('appearance');
          setSettingsModalOpen(true);
        }}
        onOpenProviders={() => {
          setFocusProviderId(null);
          setFocusProviderFamily(null);
          setProvidersModalOpen(true);
        }}
        onOpenLocalGpuSettings={() => {
          setSettingsInitialTab('providers');
          setSettingsModalOpen(true);
        }}
        onOpenLocalServers={() => {
          setFocusProviderId(null);
          setFocusProviderFamily('local');
          setProvidersModalOpen(true);
        }}
        onOpenMcpHub={() => setMcpModalOpen(true)}
        onOpenAutomation={() => setAutomationModalOpen(true)}
        onOpenVault={() => setVaultModalOpen(true)}
        onOpenTables={() => setTablesModalOpen(true)}
        onOpenDashboards={() => {
          if (dashboards.length > 0) {
            setSelectedRoomId(null);
            setSelectedDashboardId(dashboards[0].id);
          } else {
            setDashboardModalOpen(true);
          }
        }}
        onOpenTelemetry={() => setTelemetryModalOpen(true)}
        onOpenFeedback={() => setFeedbackModalOpen(true)}
        openFeedbackCount={feedbackReports.filter((r) => r.status === 'open').length}
        onOpenApprovals={() => {
          setIntelTab('ops');
          setIntelOpen(true);
        }}
        onToggleRoster={() => setRosterMobileOpen((v) => !v)}
        onToggleIntel={() => {
          setIntelOpen((v) => {
            const next = !v;
            try {
              localStorage.setItem('cc_intel_open', next ? '1' : '0');
            } catch {
              // ignore
            }
            return next;
          });
        }}
        onStopAll={() => void api.cancelAllJobs()}
        intelOpen={intelOpen}
        appVersion={changelogVersion}
        onOpenChangelog={() => setChangelogModalOpen(true)}
        updateState={updateState}
        onInstallUpdate={() => void window.commandCenterDesktop?.installUpdate?.()}
      />

      <div className="flex-1 min-h-0 flex overflow-hidden">
        {renderRosterRail(false)}
        {dashboardViewNode ?? operationsConsoleNode}
        {renderIntelDrawer(false)}
      </div>
      </div>
      ) : (
        <FoldableWorkspaceShell
          sizeClass={sizeClass}
          posture={posture}
          hingeRect={hingeRect}
          connected={connected}
          hostName={activeHostProfile?.hostName ?? null}
          activeTab={mobileTab}
          onSelectTab={setMobileTab}
          rosterDrawerOpen={rosterMobileOpen}
          onSetRosterDrawerOpen={setRosterMobileOpen}
          selectedAgent={selectedAgent}
          activeRoom={activeRoom}
          activeDashboard={activeDashboard}
          pendingApprovalsCount={pendingApprovals.length}
          pendingApprovalsByAgent={pendingApprovalsByAgent}
          runningJobsCount={runningJobsCount}
          hasTakeoverAlert={hasTakeoverAlert}
          onStopAll={() => void api.cancelAllJobs()}
          onTabletopControlsHostChange={setTabletopControlsHost}
          rosterNode={renderRosterRail(true)}
          chatNode={operationsConsoleNode}
          dashboardNode={dashboardViewNode}
          liveViewNode={mobileLiveViewNode}
          intelPaneNode={renderIntelDrawer(true)}
          approvalsNode={
            <MobileApprovalsJobsView
              agents={agents}
              pendingApprovals={pendingApprovals}
              pendingApprovalsByAgent={pendingApprovalsByAgent}
              jobs={jobs}
              onResolveApproval={handleResolveApproval}
              onCancelJob={handleCancelJob}
              onStopAll={() => void api.cancelAllJobs()}
              onJumpToAgent={(aId) => {
                setSelectedDashboardId(null);
                setSelectedRoomId(null);
                setSelectedAgentId(aId);
                setMobileTab('chats');
              }}
            />
          }
          hubNode={
            <MobileHubView
              connected={connected}
              hosts={hubHostItems}
              activeHostId={activeHostId}
              probingHostId={probingHostId}
              onSelectHost={(hostId) => void handleSelectHost(hostId)}
              onProbeHosts={() => void handleProbeAllHosts()}
              onRemoveHost={(hostId) => void handleRemoveHost(hostId)}
              onAddHost={() => setOnboardingOpen(true)}
              dashboards={dashboards}
              scheduledRoutines={scheduledRoutines}
              outdatedCliCount={outdatedCliCount}
              onOpenDashboard={(dashId) => {
                setSelectedRoomId(null);
                setSelectedDashboardId(dashId);
                setMobileTab('chats');
              }}
              onOpenDashboards={() => {
                if (dashboards.length > 0) {
                  setSelectedRoomId(null);
                  setSelectedDashboardId(dashboards[0].id);
                  setMobileTab('chats');
                } else {
                  setDashboardModalOpen(true);
                }
              }}
              onOpenVault={() => setVaultModalOpen(true)}
              onOpenAutomations={() => setAutomationModalOpen(true)}
              onOpenProviders={() => {
                setFocusProviderId(null);
                setFocusProviderFamily(null);
                setProvidersModalOpen(true);
              }}
              onOpenMcpHub={() => setMcpModalOpen(true)}
              onOpenTables={() => setTablesModalOpen(true)}
              onOpenTelemetry={() => setTelemetryModalOpen(true)}
              onOpenSettings={() => {
                setSettingsInitialTab('appearance');
                setSettingsModalOpen(true);
              }}
            />
          }
        />
      )}

      {/* Live Toast Notifications */}
      {toasts.length > 0 && (
        <div
          data-testid="live-toast-stack"
          className="fixed bottom-4 right-4 z-50 space-y-2 w-88 max-w-[92vw] pointer-events-none"
        >
          {toasts.map((t) => {
            const isTaskCompleted = t.kind === 'task_completed' || Boolean(t.taskCompletion);
            const isFeedbackResolved = t.kind === 'feedback_resolved' || Boolean(t.feedbackCompletion);
            const tc = t.taskCompletion;
            const fc = t.feedbackCompletion;
            const taskAgentId = tc?.agentId ?? t.agentId ?? null;
            const taskStatus = tc?.status ?? 'completed';
            const stripeColor = isFeedbackResolved
              ? 'var(--status-success)'
              : isTaskCompleted
                ? taskStatus === 'failed'
                  ? 'var(--status-danger)'
                  : taskStatus === 'cancelled'
                    ? 'var(--status-warning)'
                    : 'var(--status-success)'
                : t.level === 'approval'
                  ? 'var(--status-warning)'
                  : t.level === 'error'
                    ? 'var(--status-danger)'
                    : t.level === 'warning'
                      ? 'var(--status-warning)'
                      : 'var(--status-success)';
            const dismissToast = () => {
              setToasts((prev) => prev.filter((x) => x.id !== t.id));
              if (isFeedbackResolved && fc?.reportId) {
                void handleMarkFeedbackCompletionSeen(fc.reportId);
              }
            };

            return (
              <div
                key={t.id}
                data-testid={
                  isTaskCompleted
                    ? 'toast-task-completed'
                    : isFeedbackResolved
                      ? 'toast-feedback-resolved'
                      : 'toast-general'
                }
                className="pointer-events-auto border rounded-xl overflow-hidden flex cc-toast-in"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
                  boxShadow: 'var(--shadow-popover)',
                }}
              >
                <div className="w-[3px] shrink-0" style={{ backgroundColor: stripeColor }} />
                <div className="flex-1 min-w-0 p-3 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                      {isFeedbackResolved || (isTaskCompleted && taskStatus === 'completed') ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: stripeColor }} />
                      ) : (
                        <Bell className="w-3.5 h-3.5 shrink-0" style={{ color: stripeColor }} />
                      )}
                      <span
                        className="text-[12px] font-semibold truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {isTaskCompleted
                          ? tc?.agentName || t.agentName || t.title
                          : isFeedbackResolved
                            ? fc?.title || t.title
                            : t.title}
                      </span>
                      {isTaskCompleted && (
                        <span
                          className="px-1.5 py-0.5 border rounded font-mono-tech text-[8.5px] font-semibold uppercase"
                          style={{
                            borderColor: stripeColor,
                            color: stripeColor,
                            backgroundColor:
                              taskStatus === 'failed'
                                ? 'var(--status-danger-bg)'
                                : 'var(--status-success-bg)',
                          }}
                        >
                          {taskStatus.replace('_', ' ')}
                        </span>
                      )}
                      {isFeedbackResolved && fc?.resolvedIssueNumber && (
                        <span
                          className="px-1.5 py-0.5 border rounded font-mono-tech text-[8.5px] font-semibold"
                          style={{
                            borderColor: 'var(--border-default)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          #{fc.resolvedIssueNumber}
                        </span>
                      )}
                      {isFeedbackResolved && fc?.resolvedVersion && (
                        <span
                          className="px-1.5 py-0.5 border rounded font-mono-tech text-[8.5px] font-semibold"
                          style={{
                            borderColor: 'var(--status-success-muted)',
                            backgroundColor: 'var(--status-success-bg)',
                            color: 'var(--status-success)',
                          }}
                        >
                          v{fc.resolvedVersion}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      data-testid="toast-dismiss-btn"
                      aria-label="Dismiss notification"
                      onClick={dismissToast}
                      className="w-5 h-5 rounded flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>

                  <p className="text-[12px] leading-snug line-clamp-2" style={{ color: 'var(--text-secondary)' }}>
                    {isTaskCompleted ? tc?.summary || t.body : t.body}
                  </p>

                  {isTaskCompleted && taskAgentId && (
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        data-testid="toast-open-agent-btn"
                        onClick={() => {
                          openAgentSession(taskAgentId);
                          setToasts((prev) => prev.filter((x) => x.id !== t.id));
                        }}
                        className="px-2 py-0.5 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer hover:brightness-115"
                        style={{
                          backgroundColor: 'var(--accent-bg)',
                          borderColor: 'var(--accent-primary)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        Open
                      </button>
                      <button
                        type="button"
                        data-testid="toast-mute-agent-btn"
                        onClick={() => {
                          void handleMuteAgentCompletions(taskAgentId);
                          setToasts((prev) => prev.filter((x) => x.id !== t.id));
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 border control-radius font-mono-tech text-[9.5px] cursor-pointer hover:brightness-115"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        <BellOff className="w-2.5 h-2.5" />
                        Mute
                      </button>
                      <button
                        type="button"
                        onClick={dismissToast}
                        className="px-2 py-0.5 font-mono-tech text-[9.5px] cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Dismiss
                      </button>
                    </div>
                  )}

                  {isFeedbackResolved && (
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        data-testid="toast-open-feedback-btn"
                        onClick={() => {
                          setFeedbackModalOpen(true);
                          setToasts((prev) => prev.filter((x) => x.id !== t.id));
                          if (fc?.reportId) {
                            void handleMarkFeedbackCompletionSeen(fc.reportId);
                          }
                        }}
                        className="px-2 py-0.5 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer hover:brightness-115"
                        style={{
                          backgroundColor: 'var(--status-success-bg)',
                          borderColor: 'var(--status-success-muted)',
                          color: 'var(--status-success)',
                        }}
                      >
                        View in Feedback Hub
                      </button>
                      <button
                        type="button"
                        onClick={dismissToast}
                        className="px-2 py-0.5 font-mono-tech text-[9.5px] cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Dismiss
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        items={commandItems}
      />

      <AgentModal
        open={agentModalOpen}
        editingAgent={editingAgent}
        initialSection={agentModalSection}
        initialMode={agentModalInitialMode}
        providers={providers}
        browserProfiles={browserProfiles}
        globalDefaultApprovalMode={globalSettings.security.defaultApprovalMode ?? 'manual'}
        securitySettings={globalSettings.security}
        globallyMutedAgentIds={globalSettings.notificationsBackup.mutedAgentIds ?? []}
        onClose={() => {
          setAgentModalOpen(false);
          setAgentModalSection('general');
          setAgentModalInitialMode('create');
        }}
        onPortraitSaved={(updated: AgentRecord) => {
          setAgents((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
          setEditingAgent((prev) => (prev?.id === updated.id ? updated : prev));
        }}
        onSaved={async (agent) => {
          await refreshAgents();
          await refreshOps();
          setSelectedRoomId(null);
          setSelectedAgentId(agent.id);
          await refreshBrain(agent.id);
        }}
        onDeleted={async () => {
          await Promise.all([refreshAgents(), refreshOps()]);
        }}
      />

      <ChannelModal
        open={channelModalOpen}
        agents={agents}
        editingChannel={editingChannel}
        onClose={() => {
          setChannelModalOpen(false);
          setEditingChannel(null);
        }}
        onCreated={(channel) => {
          void refreshChannels();
          setSelectedDashboardId(null);
          setSelectedRoomId(channel.id);
        }}
        onUpdated={(channel) => {
          setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
        }}
        onCleared={(channelId) => {
          setMessagesByChannel((prev) => ({ ...prev, [channelId]: [] }));
          setQueueByChannel((prev) => ({ ...prev, [channelId]: [] }));
        }}
        onDeleted={(channelId) => {
          setChannels((prev) => prev.filter((c) => c.id !== channelId));
          setMessagesByChannel((prev) => {
            const next = { ...prev };
            delete next[channelId];
            return next;
          });
          setSelectedRoomId((prev) => (prev === channelId ? null : prev));
        }}
      />

      <DashboardModal
        open={dashboardModalOpen}
        agents={agents}
        onClose={() => setDashboardModalOpen(false)}
        onCreated={(dashboard) => {
          setDashboards((prev) => (prev.some((d) => d.id === dashboard.id) ? prev : [dashboard, ...prev]));
          setSelectedRoomId(null);
          setSelectedDashboardId(dashboard.id);
        }}
      />

      <ProvidersModal
        open={providersModalOpen}
        providers={providers}
        focusProviderId={focusProviderId}
        focusFamily={focusProviderFamily}
        onClose={() => {
          setProvidersModalOpen(false);
          setFocusProviderId(null);
          setFocusProviderFamily(null);
          void api
            .getProviderCliUpdates()
            .then((res) => setOutdatedCliCount(res.outdatedCount))
            .catch(() => {});
        }}
        onRefresh={refreshProviders}
      />

      <McpHubModal
        open={mcpModalOpen}
        initialTab={mcpInitialTab}
        agents={agents}
        selectedAgentId={selectedAgent?.id ?? null}
        onClose={() => {
          setMcpModalOpen(false);
          setMcpInitialTab('servers');
        }}
        onAgentsChanged={refreshAgents}
      />

      <GlobalSettingsModal
        open={settingsModalOpen}
        initialTab={settingsInitialTab}
        settings={globalSettings}
        backgrounds={settingsBackgrounds}
        compactionStatus={compactionStatus}
        agents={agents}
        providers={providers}
        desktopImageBuild={desktopImageBuild}
        onClose={() => setSettingsModalOpen(false)}
        onSettingsSaved={(next, status) => {
          setGlobalSettings(next);
          setCompactionStatus(status);
        }}
        onBackgroundsChanged={setSettingsBackgrounds}
        onOpenProviders={() => setProvidersModalOpen(true)}
        onOpenComposio={() => {
          setMcpInitialTab('composio');
          setMcpModalOpen(true);
        }}
        onOpenVault={() => setVaultModalOpen(true)}
        onOpenStandingApprovals={() => {
          setMcpInitialTab('grants');
          setMcpModalOpen(true);
        }}
        onEditAgent={(ag) => {
          setSettingsModalOpen(false);
          setEditingAgent(ag);
          setAgentModalSection('general');
          setAgentModalOpen(true);
        }}
      />

      <AutomationModal
        open={automationModalOpen}
        agents={agents}
        onClose={() => setAutomationModalOpen(false)}
        onRoutinesChanged={refreshRoutinesCount}
      />

      <VaultModal
        open={vaultModalOpen}
        agents={agents}
        onClose={() => setVaultModalOpen(false)}
      />

      <TablesModal open={tablesModalOpen} onClose={() => setTablesModalOpen(false)} />

      <TelemetryModal open={telemetryModalOpen} onClose={() => setTelemetryModalOpen(false)} />

      <SessionHistoryModal
        open={sessionHistoryOpen}
        agent={selectedAgent}
        snapshot={selectedAgent ? sessionsByAgent[selectedAgent.id] ?? null : null}
        onClose={() => setSessionHistoryOpen(false)}
        onFreshChat={async (carryOverSummary) => {
          if (!selectedAgent) return;
          await api.startFreshChat(selectedAgent.id, { carryOverSummary });
          await Promise.all([
            refreshAgentSessions(selectedAgent.id),
            selectedAgent.dmChannelId ? refreshMessages(selectedAgent.dmChannelId) : Promise.resolve(),
          ]);
        }}
        onCompact={async (focusNote) => {
          if (!selectedAgent) return;
          await api.compactAgentSession(selectedAgent.id, { focusNote });
          await Promise.all([
            refreshAgentSessions(selectedAgent.id),
            selectedAgent.dmChannelId ? refreshMessages(selectedAgent.dmChannelId) : Promise.resolve(),
          ]);
        }}
        onActivateSession={async (sessionId) => {
          if (!selectedAgent) return;
          await api.activateAgentSession(selectedAgent.id, sessionId);
          await Promise.all([
            refreshAgentSessions(selectedAgent.id),
            selectedAgent.dmChannelId ? refreshMessages(selectedAgent.dmChannelId) : Promise.resolve(),
          ]);
        }}
        onDeleteSession={async (sessionId) => {
          if (!selectedAgent) return;
          await api.deleteAgentSession(selectedAgent.id, sessionId);
          await Promise.all([
            refreshAgentSessions(selectedAgent.id),
            selectedAgent.dmChannelId ? refreshMessages(selectedAgent.dmChannelId) : Promise.resolve(),
          ]);
        }}
      />

      <FeedbackModal
        open={feedbackModalOpen}
        reports={feedbackReports}
        defaultGithubRepo={globalSettings.advanced.feedbackGithubRepo ?? ''}
        defaultRelayUrl={globalSettings.advanced.feedbackRelayUrl ?? ''}
        githubSubmitMode={globalSettings.advanced.feedbackGithubSubmitMode ?? 'auto'}
        onClose={() => setFeedbackModalOpen(false)}
        onRefresh={refreshFeedback}
        onReportUpdated={(rep) =>
          setFeedbackReports((prev) => prev.map((r) => (r.id === rep.id ? rep : r)))
        }
        onReportDeleted={(id) =>
          setFeedbackReports((prev) => prev.filter((r) => r.id !== id))
        }
        onMarkCompletionSeen={handleMarkFeedbackCompletionSeen}
        onMarkAllCompletionsSeen={handleMarkAllFeedbackCompletionsSeen}
      />

      <TeachTaskModal
        open={teachModalOpen}
        agents={agents}
        selectedAgentId={selectedAgent?.id ?? null}
        liveStep={latestLiveTeachStep}
        initialReRecord={teachModalReRecord}
        onClose={() => {
          setTeachModalOpen(false);
          setTeachModalReRecord(null);
        }}
        onSkillSaved={async (aId) => {
          await refreshBrain(aId);
          await refreshRoutinesCount();
        }}
      />

      <WorkflowCanvasModal
        open={workflowsModalOpen}
        onClose={() => setWorkflowsModalOpen(false)}
        agents={agents}
        initialWorkflows={workflows}
        initialRuns={workflowRuns}
        onSaveWorkflow={async (wf) => {
          try {
            const saved = wf.id.startsWith('wf-')
              ? await api.createWorkflow({ name: wf.name, description: wf.description, enabled: wf.enabled, nodes: wf.nodes, edges: wf.edges })
              : await api.updateWorkflow(wf.id, wf);
            setWorkflows((prev) => {
              const exists = prev.some((x) => x.id === saved.id);
              return exists ? prev.map((x) => (x.id === saved.id ? saved : x)) : [...prev, saved];
            });
          } catch {
            // Keep local state if workflow endpoint unavailable
          }
        }}
        onRunWorkflow={async (workflowId) => {
          try {
            const run = await api.runWorkflow(workflowId);
            setWorkflowRuns((prev) => [run, ...prev]);
            return run;
          } catch {
            return undefined;
          }
        }}
        onApproveRun={async (runId, approve, note) => {
          try {
            const updated = approve
              ? await api.approveWorkflowRun(runId, note)
              : await api.denyWorkflowRun(runId, note);
            setWorkflowRuns((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
          } catch {
            // ignore transient errors
          }
        }}
        onDeleteWorkflow={async (workflowId) => {
          try {
            await api.deleteWorkflow(workflowId);
            setWorkflows((prev) => prev.filter((w) => w.id !== workflowId));
          } catch {
            // ignore
          }
        }}
      />

      <ChangelogModal
        open={changelogModalOpen}
        onClose={() => setChangelogModalOpen(false)}
        version={changelogVersion}
        entries={changelogEntries}
        updateState={updateState}
        onCheckForUpdates={() => void window.commandCenterDesktop?.checkForUpdates?.()}
        onInstallUpdate={() => void window.commandCenterDesktop?.installUpdate?.()}
        onToggleAutoUpdate={(enabled) => void window.commandCenterDesktop?.setAutoUpdateOnLaunch?.(enabled)}
      />
    </>
  );
}
