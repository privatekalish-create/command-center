import { memo, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  formatReasoningEffortLabel,
  isAgentActivityTypingPhase,
  type AgentActivityPhase,
  type AgentApprovalMode,
  type AgentRecord,
  type AgentSessionsSnapshot,
  type ApprovalRecord,
  type BrowserTakeoverCardPayload,
  type ChannelWithMembers,
  type EffectiveApprovalMode,
  type HandoffPacket,
  type HtmlCardAttachment,
  type JobRecord,
  type MessageActivityStep,
  type MessageActivitySummary,
  type MessageAttachmentRecord,
  type MessageRecord,
  type ProviderRecord,
  type QueuedMessageMode,
  type QueuedMessageRecord,
  type ReasoningEffort,
  type ResolveApprovalInput,
  type TeachDraftCardPayload,
  type TeachRecordingRecord,
  type ToolActivityEvent,
} from '@command-center/shared';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Download,
  Eraser,
  Eye,
  FileText,
  Hash,
  History,
  Loader2,
  Lock,
  Mail,
  MessageSquarePlus,
  Minimize2,
  Monitor,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  Server,
  Settings2,
  Square,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type { Components } from 'react-markdown';

function MarkdownCodePre({ children }: { children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const childEl = Array.isArray(children) ? children[0] : children;
  const codeProps =
    childEl && typeof childEl === 'object' && 'props' in (childEl as object)
      ? ((childEl as React.ReactElement<{ className?: string; children?: React.ReactNode }>).props ?? {})
      : {};
  const className = typeof codeProps.className === 'string' ? codeProps.className : '';
  const langMatch = className.match(/language-([a-z0-9_+-]+)/i);
  const language = langMatch ? langMatch[1] : 'code';
  const rawText = String(codeProps.children ?? '').replace(/\n$/, '');

  const handleCopy = () => {
    void navigator.clipboard?.writeText(rawText).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div
      className="my-3 rounded-xl border overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-code)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div
        className="flex items-center justify-between gap-2 px-3 py-1.5 border-b text-[10.5px]"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        <span className="font-mono-tech uppercase tracking-wider">{language}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-medium cursor-pointer cc-hover-surface"
          style={{ color: copied ? 'var(--status-success)' : 'var(--text-secondary)' }}
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="!m-0 !border-0 !rounded-none !bg-transparent px-3.5 py-3 overflow-x-auto">{children}</pre>
    </div>
  );
}

const MARKDOWN_COMPONENTS: Components = {
  pre: ({ children }) => <MarkdownCodePre>{children}</MarkdownCodePre>,
};
const REMARK_PLUGINS = [remarkGfm];
const MemoizedMarkdown = memo(function MemoizedMarkdown({ content }: { content: string }) {
  return (
    <div className="markdown-body">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {content}
      </ReactMarkdown>
    </div>
  );
});
import { api, buildAuthenticatedAssetUrl } from '../../lib/api.js';
import { AgentAvatarIcon } from '../icons/AgentAvatarIcon.js';
import { MemoryIcon, SoulIcon } from '../icons/BrandIcons.js';
import { AgentActivityBox } from './AgentActivityBox.js';
import { AttachmentPreviewModal } from './AttachmentPreviewModal.js';
import type { ApprovalStrictnessFlags } from './ApprovalPolicyMatrixPanel.js';
import { BrowserTakeoverCard } from './BrowserTakeoverCard.js';
import { ApprovalCard } from './ApprovalCard.js';
import { ChatComposer, type ChatComposerHandle } from './ChatComposer.js';
import { HtmlCardFrame } from './HtmlCardFrame.js';
import { TeachDraftCard } from './TeachDraftCard.js';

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

interface StreamingState {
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

interface PendingAttachmentItem {
  localId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'image' | 'file';
  previewUrl?: string;
  status: 'uploading' | 'ready' | 'error';
  error?: string;
  uploaded?: MessageAttachmentRecord;
}

interface ProviderAlert {
  code: 'auth_expired' | 'rate_limited';
  providerId?: string;
  message: string;
}

interface OperationsConsoleProps {
  agent: AgentRecord | null;
  agents: AgentRecord[];
  activeRoom: ChannelWithMembers | null;
  activeChannelId: string | null;
  provider: ProviderRecord | null;
  providerAlert?: ProviderAlert | null;
  messages: MessageRecord[];
  pendingApprovals: ApprovalRecord[];
  pendingApprovalsByAgent?: Record<string, number>;
  streaming: StreamingState | null;
  activeJob: JobRecord | null;
  sending: boolean;
  activeTeachRecording: TeachRecordingRecord | null;
  queuedMessages?: QueuedMessageRecord[];
  onQueueOrSteer?: (content: string, attachmentIds: string[], mode: QueuedMessageMode) => Promise<void>;
  onUpdateQueuedMessage?: (queuedId: string, patch: { content?: string; mode?: QueuedMessageMode; direction?: 'up' | 'down' }) => Promise<void>;
  onRemoveQueuedMessage?: (queuedId: string) => Promise<void>;
  onResendMessage?: (messageId: string, mode?: QueuedMessageMode) => Promise<void>;
  spellCheckEnabled?: boolean;
  onSendMessage: (content: string, attachmentIds?: string[]) => Promise<void>;
  onCancelJob: (jobId: string) => void;
  onResolveApproval: (approvalId: string, input: ResolveApprovalInput) => Promise<void>;
  onStartTeach: (target?: 'browser' | 'desktop_vm') => Promise<void>;
  onStopTeach: (recordingId: string, name?: string) => Promise<void>;
  onCancelTeach: (recordingId: string) => Promise<void>;
  onTeachSkillSaved: (agentId: string) => Promise<void>;
  onDismissTeachDraft: (recordingId: string, channelId: string) => Promise<void>;
  onEditAgent: (initialSection?: 'general' | 'portrait') => void;
  onEditRoom?: (room: ChannelWithMembers) => void;
  onClearRoomMessages?: (roomId: string) => Promise<void>;
  onDeleteRoom?: (roomId: string) => Promise<void>;
  sessionSnapshot?: AgentSessionsSnapshot | null;
  onCompactSession?: () => Promise<void>;
  onFreshChat?: (carryOverSummary: boolean) => Promise<void>;
  onDeleteCurrentSession?: () => Promise<void>;
  onOpenSessionHistory?: () => void;
  globalDefaultApprovalMode?: EffectiveApprovalMode;
  approvalStrictness?: ApprovalStrictnessFlags;
  onSetAgentApprovalMode?: (agentId: string, mode: AgentApprovalMode) => Promise<void>;
  verboseMode?: boolean;
  onToggleVerboseMode?: () => void;
  onOpenProviders: () => void;
  onRefreshProviders?: () => Promise<void>;
  onReauthProvider?: (providerId?: string) => void;
  onDismissProviderAlert?: () => void;
  onTakeOverInBrowser?: (profileId: string) => void;
  onHandBackBrowser?: (profileId: string) => Promise<void>;
  onJumpToTab: (tab: 'soul' | 'memory' | 'orders' | 'browser' | 'ops') => void;
  hasBackground?: boolean;
  chatReadabilityShield?: boolean;
  chatShieldOpacity?: number;
}

const IMAGE_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif';
const FILE_ACCEPT =
  '.pdf,.txt,.md,.markdown,.csv,.tsv,.json,.docx,.xlsx,.ts,.tsx,.js,.jsx,.mjs,.cjs,.py,.go,.rs,.java,.c,.cpp,.cs,.html,.css,.yml,.yaml,.xml,.sql,.log,.sh,.ps1';
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 12;

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function inferMimeType(file: File): string {
  if (file.type) return file.type === 'image/jpg' ? 'image/jpeg' : file.type;
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown';
  if (lower.endsWith('.txt') || lower.endsWith('.log')) return 'text/plain';
  return 'application/octet-stream';
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

function stripRawAimIds(raw: string): string {
  return raw
    .replace(/\s*\|\s*msg=aim-[a-z0-9_-]+/gi, '')
    .replace(/\(\s*aim-[a-z0-9_-]+\s*\)/gi, '')
    .replace(/\baim-[a-z0-9_-]+\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export const OperationsConsole = memo(function OperationsConsole({
  agent,
  agents,
  activeRoom,
  activeChannelId,
  provider,
  providerAlert,
  messages,
  pendingApprovals,
  pendingApprovalsByAgent = {},
  streaming,
  activeJob,
  sending,
  activeTeachRecording,
  queuedMessages = [],
  onQueueOrSteer,
  onUpdateQueuedMessage,
  onRemoveQueuedMessage,
  onResendMessage,
  spellCheckEnabled = true,
  onSendMessage,
  onCancelJob,
  onResolveApproval,
  onStartTeach,
  onStopTeach,
  onCancelTeach,
  onTeachSkillSaved,
  onDismissTeachDraft,
  onEditAgent,
  onEditRoom,
  onClearRoomMessages,
  onDeleteRoom,
  sessionSnapshot = null,
  onCompactSession,
  onFreshChat,
  onDeleteCurrentSession,
  onOpenSessionHistory,
  globalDefaultApprovalMode = 'manual',
  approvalStrictness,
  onSetAgentApprovalMode,
  verboseMode = false,
  onToggleVerboseMode,
  onOpenProviders,
  onRefreshProviders,
  onReauthProvider,
  onDismissProviderAlert,
  onTakeOverInBrowser,
  onHandBackBrowser,
  onJumpToTab,
  hasBackground = false,
  chatReadabilityShield = true,
  chatShieldOpacity = 55,
}: OperationsConsoleProps) {
  const [dragActive, setDragActive] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<MessageAttachmentRecord | null>(null);
  const [freshMenuOpen, setFreshMenuOpen] = useState(false);
  const [carryOverSummary, setCarryOverSummary] = useState(false);
  const [confirmDeleteActive, setConfirmDeleteActive] = useState(false);
  const [confirmClearRoom, setConfirmClearRoom] = useState(false);
  const [confirmDeleteRoom, setConfirmDeleteRoom] = useState(false);
  const [roomActionBusy, setRoomActionBusy] = useState(false);
  const [sessionBusy, setSessionBusy] = useState<'compact' | 'fresh' | 'delete' | null>(null);
  const [sessionToast, setSessionToast] = useState<string | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelMenuSearch, setModelMenuSearch] = useState('');
  const [modelMenuBusy, setModelMenuBusy] = useState(false);
  const [resendingMsgId, setResendingMsgId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [modelMenuRefreshing, setModelMenuRefreshing] = useState(false);
  const [visibleCount, setVisibleCount] = useState(60);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const freshMenuRef = useRef<HTMLDivElement>(null);
  const dragCounterRef = useRef(0);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<ChatComposerHandle>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const endRef = useRef<HTMLDivElement>(null);

  const agentsById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const visibleQueuedMessages = useMemo(
    () => queuedMessages.filter((q) => !q.id.startsWith('qwake-')),
    [queuedMessages],
  );

  // Reset transient header menus and scroll window when switching channels
  useEffect(() => {
    setFreshMenuOpen(false);
    setModelMenuOpen(false);
    setModelMenuSearch('');
    setConfirmDeleteActive(false);
    setConfirmClearRoom(false);
    setConfirmDeleteRoom(false);
    setCarryOverSummary(false);
    setSessionToast(null);
    setShowJumpToLatest(false);
    setVisibleCount(60);
    isNearBottomRef.current = true;
  }, [activeChannelId]);

  useEffect(() => {
    if (!freshMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (freshMenuRef.current && !freshMenuRef.current.contains(e.target as Node)) {
        setFreshMenuOpen(false);
        setConfirmDeleteActive(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFreshMenuOpen(false);
        setConfirmDeleteActive(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [freshMenuOpen]);

  useEffect(() => {
    if (!modelMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModelMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [modelMenuOpen]);

  useEffect(() => {
    if (!isNearBottomRef.current) return;
    // Instant scroll during live streaming deltas to avoid restarting smooth scroll animations on every token
    endRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth', block: 'end' });
  }, [messages.length, streaming?.text, streaming?.steps.length, pendingApprovals.length]);

  if (!agent) {
    return (
      <main className="flex-1 min-w-0 min-h-0 overflow-hidden flex items-center justify-center p-6" style={{ backgroundColor: 'var(--bg-base)' }}>
        <div
          className="text-center p-8 rounded-2xl border max-w-sm space-y-2"
          style={{
            backgroundColor: 'var(--bg-panel)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            Select an agent to get started
          </div>
          <p className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
            Choose an agent, channel, or dashboard from the sidebar — or press Ctrl+K to jump anywhere.
          </p>
        </div>
      </main>
    );
  }

  const setAttachError = (msg: string | null) => composerRef.current?.setError(msg);
  const activeStreamAgentId = streaming?.agentId ?? activeJob?.agentId ?? null;
  const streamPhase = streaming?.phase;
  const isTerminalStream = streaming
    ? streaming.phase === 'completed' ||
      streaming.phase === 'limit_reached' ||
      streaming.phase === 'stopped' ||
      streaming.phase === 'error'
    : false;
  const streamIsTyping = streaming ? isAgentActivityTypingPhase(streaming.phase) : undefined;
  const streamingSpeaker = streaming
    ? (agentsById.get(activeStreamAgentId ?? '') ?? agent)
    : null;
  const heroFollowsStream = !activeRoom || activeStreamAgentId === agent.id;
  const defaultProviderModelId =
    typeof provider?.config?.model === 'string' && provider.config.model.trim()
      ? provider.config.model.trim()
      : '';
  const rawModelId = agent.modelOverride || defaultProviderModelId;
  const matchedCatalogEntry = provider?.modelCatalog?.find(
    (m) => m.id.toLowerCase() === rawModelId.toLowerCase(),
  );
  const turnActive = Boolean(activeJob || streaming);

  const handlePublishHtmlCard = async (card: HtmlCardAttachment) => {
    const slugBase =
      card.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'html-card';
    const slug = `${slugBase}-${card.id.slice(0, 6)}`;
    try {
      const site = await api.publishSite({
        slug,
        title: card.title || 'Published HTML Card',
        html: card.html,
        agentId: agent.id,
      });
      setSessionToast(`Published site at ${site.localUrl}`);
      window.setTimeout(() => setSessionToast(null), 3500);
    } catch (err) {
      setSessionToast(err instanceof Error ? err.message : 'Failed to publish site');
      window.setTimeout(() => setSessionToast(null), 3500);
    }
  };

  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragCounterRef.current += 1;
    setDragActive(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) setDragActive(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer?.files || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    dragCounterRef.current = 0;
    setDragActive(false);
    composerRef.current?.triggerFiles(e.dataTransfer.files);
  };

  const isMatchedFree = Boolean(
    matchedCatalogEntry?.isFree === true || matchedCatalogEntry?.pricingTier === 'free',
  );
  const providerOnline = provider?.healthStatus === 'healthy';
  const modelLabel =
    matchedCatalogEntry?.label ||
    rawModelId.replace(/^accounts\/[^/]+\/models\//, '') ||
    '';
  const reasoningLabel = agent.reasoningEffort
    ? formatReasoningEffortLabel(agent.reasoningEffort)
    : '';
  const providerSubtitle = provider
    ? [provider.name, modelLabel, reasoningLabel ? `Effort: ${reasoningLabel}` : ''].filter(Boolean).join(' · ')
    : 'No provider assigned';

  const formatCtxShort = (tokens: number): string => {
    if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
    if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
    return String(tokens);
  };

  const handleQuickModelSelect = async (nextModelId: string) => {
    if (!provider || modelMenuBusy) return;
    setModelMenuBusy(true);
    setAttachError(null);
    try {
      const targetId = nextModelId || defaultProviderModelId;
      const entry = provider.modelCatalog?.find((m) => m.id.toLowerCase() === targetId.toLowerCase());
      let nextEffort: ReasoningEffort | null | undefined = agent.reasoningEffort ?? null;
      if (entry && !entry.supportsReasoningEffort) {
        nextEffort = null;
      } else if (
        nextEffort &&
        entry?.reasoningLevels &&
        entry.reasoningLevels.length > 0 &&
        !entry.reasoningLevels.includes(nextEffort)
      ) {
        nextEffort = null;
      }
      await api.updateAgent(agent.id, {
        modelOverride: nextModelId || null,
        reasoningEffort: nextEffort,
      });
      setModelMenuOpen(false);
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : String(err));
    } finally {
      setModelMenuBusy(false);
    }
  };

  const handleQuickEffortSelect = async (nextEffort: ReasoningEffort | null) => {
    if (!provider || modelMenuBusy) return;
    setModelMenuBusy(true);
    setAttachError(null);
    try {
      await api.updateAgent(agent.id, { reasoningEffort: nextEffort });
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : String(err));
    } finally {
      setModelMenuBusy(false);
    }
  };

  const handleQuickModelRefresh = async () => {
    if (!provider || modelMenuRefreshing) return;
    setModelMenuRefreshing(true);
    setAttachError(null);
    try {
      await api.refreshProviderModels(provider.id);
      await onRefreshProviders?.();
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : String(err));
    } finally {
      setModelMenuRefreshing(false);
    }
  };
  const effectiveRecoveryBanner: ProviderAlert | null =
    providerAlert ??
    (provider && (provider.healthStatus === 'auth_expired' || provider.healthStatus === 'rate_limited')
      ? {
          code: provider.healthStatus,
          providerId: provider.id,
          message:
            provider.healthDetail ||
            (provider.healthStatus === 'auth_expired'
              ? `${provider.name} authentication has expired. Re-authenticate to continue.`
              : `${provider.name} is temporarily rate limited.`),
        }
      : null);

  return (
    <main
      className="cc-console-shell relative flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col"
      style={{ backgroundColor: hasBackground ? 'transparent' : 'var(--bg-base)' }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Hidden Multi-Select Pickers */}
      <input
        ref={imageInputRef}
        type="file"
        multiple
        accept={IMAGE_ACCEPT}
        className="hidden"
        data-testid="composer-image-input"
        onChange={(e) => {
          if (e.target.files) composerRef.current?.triggerFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={FILE_ACCEPT}
        className="hidden"
        data-testid="composer-file-input"
        onChange={(e) => {
          if (e.target.files) composerRef.current?.triggerFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Drag-and-Drop Overlay */}
      {dragActive && (
        <div
          className="absolute inset-3 z-40 border-2 border-dashed panel-radius flex flex-col items-center justify-center gap-2 pointer-events-none"
          style={{
            backgroundColor: 'rgba(11, 13, 17, 0.82)',
            borderColor: 'var(--accent-primary)',
            color: 'var(--accent-primary)',
          }}
        >
          <Upload className="w-8 h-8" />
          <div className="font-mono-tech text-xs font-semibold tracking-[0.14em]">
            DROP IMAGES OR FILES TO ATTACH
          </div>
          <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            Images up to 10 MB · Documents &amp; code up to 20 MB
          </div>
        </div>
      )}

      {/* Agent Sub-Header Bar */}
      <div
        className="shrink-0 px-4 py-2 border-b flex flex-wrap items-center justify-between gap-2"
        style={{ backgroundColor: 'var(--bg-base)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {activeRoom ? (
              <>
                <Hash className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                <h1 className="text-[14.5px] font-semibold tracking-[-0.015em] truncate" style={{ color: 'var(--text-primary)' }}>
                  {activeRoom.name}
                </h1>
                <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {activeRoom.memberAgentIds.length} agents · max {activeRoom.maxHandoffHops} hops
                </span>
              </>
            ) : (
              <>
                <AgentAvatarIcon
                  agent={agent}
                  status={agent.status}
                  activityPhase={streaming?.phase}
                  typing={
                    isTerminalStream
                      ? false
                      : streaming
                        ? isAgentActivityTypingPhase(streaming.phase)
                        : undefined
                  }
                  pendingApprovalsCount={pendingApprovalsByAgent[agent.id] ?? 0}
                  size={32}
                  showBadge
                  onClick={() => onEditAgent('portrait')}
                  title="Customize agent portrait"
                />
                <h1 className="text-[14.5px] font-semibold tracking-[-0.015em] truncate" style={{ color: 'var(--text-primary)' }}>
                  {agent.name}
                </h1>
                <span className="hidden sm:inline text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {agent.role}
                </span>
              </>
            )}
            {!activeRoom && agent.privacyStrict && (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[9px] tracking-wider"
                style={{
                  borderColor: 'var(--status-success-muted)',
                  backgroundColor: 'var(--status-success-bg)',
                  color: 'var(--status-success)',
                }}
              >
                <Lock className="w-2.5 h-2.5" />
                LOCAL ONLY
              </span>
            )}
            {!activeRoom && agent.toolPolicy?.allowHostDesktopControl === true && (
              <span
                data-testid="host-access-badge"
                title="Direct host mouse and keyboard control is enabled for this agent"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[9px] font-semibold tracking-wider"
                style={{
                  borderColor: 'var(--status-warning-border, #f59e0b)',
                  backgroundColor: 'var(--status-warning-bg, rgba(245, 158, 11, 0.14))',
                  color: 'var(--status-warning-text, #fbbf24)',
                }}
              >
                <Monitor className="w-2.5 h-2.5" />
                HOST ACCESS
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-0.5 font-mono-tech text-[11px]">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${providerOnline ? 'pip-online' : 'pip-offline'}`}
            />
            {activeRoom || !provider ? (
              <span className="truncate" style={{ color: providerOnline ? 'var(--text-secondary)' : 'var(--text-muted)' }}>
                {activeRoom ? `Coordinator: ${agent.name} · @mention to address directly` : providerSubtitle}
              </span>
            ) : (
              <div className="relative min-w-0" ref={modelMenuRef}>
                <button
                  type="button"
                  data-testid="header-model-switcher-btn"
                  onClick={() => {
                    setModelMenuOpen((v) => !v);
                    setModelMenuSearch('');
                  }}
                  title={rawModelId ? `${provider.name} · ${rawModelId}` : provider.name}
                  className="inline-flex items-center gap-1 max-w-full min-w-0 cursor-pointer hover:brightness-125"
                  style={{ color: providerOnline ? 'var(--text-secondary)' : 'var(--text-muted)' }}
                >
                  <span className="truncate">{providerSubtitle}</span>
                  {isMatchedFree && (
                    <span
                      data-testid="header-model-free-badge"
                      className="px-1 py-0.5 border rounded font-mono-tech text-[8.5px] font-semibold leading-none shrink-0"
                      style={{
                        borderColor: 'var(--status-success-muted)',
                        backgroundColor: 'var(--status-success-bg)',
                        color: 'var(--status-success)',
                      }}
                    >
                      FREE
                    </span>
                  )}
                  <ChevronDown className="w-3 h-3 shrink-0 opacity-75" />
                </button>

                {modelMenuOpen && (() => {
                  const catalog = provider.modelCatalog ?? [];
                  const catalogIds = new Set(catalog.map((m) => m.id.toLowerCase()));
                  const extras = (provider.availableModels ?? []).filter(
                    (id) => !catalogIds.has(id.toLowerCase()),
                  );
                  const totalCount = catalog.length + extras.length;
                  const q = modelMenuSearch.trim().toLowerCase();
                  const filteredCatalog = q
                    ? catalog.filter((m) => {
                        if (m.id.toLowerCase().includes(q)) return true;
                        if (m.label?.toLowerCase().includes(q)) return true;
                        if (q.includes('vision') && m.supportsVision) return true;
                        if (q.includes('reasoning') && m.supportsReasoningEffort) return true;
                        return false;
                      })
                    : catalog;
                  const filteredExtras = q
                    ? extras.filter((id) => id.toLowerCase().includes(q))
                    : extras;
                  const defaultEntry = defaultProviderModelId
                    ? catalog.find((m) => m.id.toLowerCase() === defaultProviderModelId.toLowerCase())
                    : undefined;
                  const defaultLabel =
                    defaultEntry?.label ||
                    defaultProviderModelId.replace(/^accounts\/[^/]+\/models\//, '') ||
                    'Default';
                  const activeSupportsReasoning = Boolean(
                    matchedCatalogEntry?.supportsReasoningEffort ?? provider.supportsReasoningEffort,
                  );
                  const activeLevels: ReasoningEffort[] =
                    matchedCatalogEntry?.reasoningLevels && matchedCatalogEntry.reasoningLevels.length > 0
                      ? matchedCatalogEntry.reasoningLevels
                      : ['low', 'medium', 'high'];

                  return (
                    <div
                      data-testid="header-model-switcher-popover"
                      className="absolute left-0 top-full mt-1.5 w-80 max-w-[90vw] z-50 border panel-radius p-2.5 shadow-2xl space-y-2 text-xs font-sans"
                      style={{
                        backgroundColor: 'var(--bg-panel)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-tech text-[10px] font-semibold truncate" style={{ color: 'var(--accent-primary)' }}>
                          {provider.name}
                        </span>
                        <button
                          type="button"
                          disabled={modelMenuRefreshing}
                          onClick={() => void handleQuickModelRefresh()}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[9px] cursor-pointer disabled:opacity-50"
                          style={{
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                            backgroundColor: 'var(--bg-elevated)',
                          }}
                        >
                          <RefreshCw className={`w-2.5 h-2.5 ${modelMenuRefreshing ? 'animate-spin' : ''}`} />
                          Refresh
                        </button>
                      </div>

                      {(totalCount > 10 || provider.kind === 'fireworks_api' || provider.kind === 'openrouter_api') && (
                        <input
                          type="search"
                          value={modelMenuSearch}
                          onChange={(e) => setModelMenuSearch(e.target.value)}
                          placeholder={
                            provider.kind === 'fireworks_api' || provider.kind === 'openrouter_api'
                              ? 'Filter models or paste custom model ID...'
                              : `Filter ${totalCount} models...`
                          }
                          className="w-full px-2 py-1 border outline-none font-mono-tech text-[10.5px]"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                          autoFocus
                        />
                      )}

                      <div className="max-h-60 overflow-y-auto space-y-0.5 pr-0.5">
                        <button
                          type="button"
                          disabled={modelMenuBusy}
                          onClick={() => void handleQuickModelSelect('')}
                          className="w-full flex items-center justify-between gap-2 px-2 py-1.5 border control-radius text-left cursor-pointer hover:brightness-115 disabled:opacity-50"
                          style={{
                            backgroundColor: !agent.modelOverride ? 'var(--accent-bg)' : 'transparent',
                            borderColor: !agent.modelOverride ? 'var(--border-focus)' : 'transparent',
                          }}
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium truncate">
                              Provider Default ({defaultLabel})
                            </div>
                          </div>
                          {!agent.modelOverride && (
                            <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                          )}
                        </button>

                        {filteredCatalog.map((m) => {
                          const isSelected = agent.modelOverride === m.id;
                          const isFree = m.isFree === true || m.pricingTier === 'free';
                          const isAccountModel = !m.isCustom && /^accounts\/(?!fireworks\/)[^/]+\/models\//i.test(m.id);
                          const tags = [
                            m.isCustom ? 'Custom' : isAccountModel ? 'Account' : null,
                            m.contextWindow ? formatCtxShort(m.contextWindow) : null,
                            m.supportsVision ? 'Vision' : null,
                            m.supportsReasoningEffort ? 'Reasoning' : null,
                          ].filter(Boolean);
                          return (
                            <button
                              key={m.id}
                              type="button"
                              disabled={modelMenuBusy}
                              onClick={() => void handleQuickModelSelect(m.id)}
                              className="w-full flex items-center justify-between gap-2 px-2 py-1.5 border control-radius text-left cursor-pointer hover:brightness-115 disabled:opacity-50"
                              style={{
                                backgroundColor: isSelected ? 'var(--accent-bg)' : 'transparent',
                                borderColor: isSelected ? 'var(--border-focus)' : 'transparent',
                              }}
                              title={m.id}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-[11px] font-medium truncate">{m.label || m.id}</span>
                                  {isFree && (
                                    <span
                                      className="px-1 py-0.5 border rounded font-mono-tech text-[8px] font-semibold leading-none shrink-0"
                                      style={{
                                        borderColor: 'var(--status-success-muted)',
                                        backgroundColor: 'var(--status-success-bg)',
                                        color: 'var(--status-success)',
                                      }}
                                    >
                                      FREE
                                    </span>
                                  )}
                                </div>
                                {tags.length > 0 && (
                                  <div className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>
                                    {tags.join(' · ')}
                                  </div>
                                )}
                              </div>
                              {isSelected && (
                                <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                              )}
                            </button>
                          );
                        })}

                        {filteredExtras.map((id) => {
                          const isSelected = agent.modelOverride === id;
                          return (
                            <button
                              key={id}
                              type="button"
                              disabled={modelMenuBusy}
                              onClick={() => void handleQuickModelSelect(id)}
                              className="w-full flex items-center justify-between gap-2 px-2 py-1.5 border control-radius text-left cursor-pointer hover:brightness-115 disabled:opacity-50"
                              style={{
                                backgroundColor: isSelected ? 'var(--accent-bg)' : 'transparent',
                                borderColor: isSelected ? 'var(--border-focus)' : 'transparent',
                              }}
                            >
                              <span className="text-[11px] font-mono-tech truncate">
                                {id.replace(/^accounts\/[^/]+\/models\//, '')}
                              </span>
                              {isSelected && (
                                <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                              )}
                            </button>
                          );
                        })}

                        {(() => {
                          const trimmedQuery = modelMenuSearch.trim();
                          if (!trimmedQuery) return null;
                          const exactMatch =
                            catalog.some((m) => m.id.toLowerCase() === trimmedQuery.toLowerCase()) ||
                            extras.some((id) => id.toLowerCase() === trimmedQuery.toLowerCase());
                          if (exactMatch) return null;
                          return (
                            <button
                              type="button"
                              data-testid="use-custom-model-id-btn"
                              disabled={modelMenuBusy}
                              onClick={() => void handleQuickModelSelect(trimmedQuery)}
                              className="w-full flex items-center justify-between gap-2 px-2 py-1.5 border control-radius text-left cursor-pointer hover:brightness-115 disabled:opacity-50"
                              style={{
                                backgroundColor: 'var(--accent-bg)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--accent-primary)',
                              }}
                              title={trimmedQuery}
                            >
                              <span className="text-[10.5px] font-mono-tech truncate">
                                Use custom model ID: &quot;{trimmedQuery}&quot;
                              </span>
                            </button>
                          );
                        })()}
                      </div>

                      {activeSupportsReasoning && (
                        <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--border-subtle)' }}>
                          <div className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>
                            REASONING EFFORT
                          </div>
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              disabled={modelMenuBusy}
                              onClick={() => void handleQuickEffortSelect(null)}
                              className="px-1.5 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                              style={{
                                backgroundColor: !agent.reasoningEffort ? 'var(--accent-bg)' : 'var(--bg-input)',
                                borderColor: !agent.reasoningEffort ? 'var(--border-focus)' : 'var(--border-subtle)',
                                color: !agent.reasoningEffort ? 'var(--accent-primary)' : 'var(--text-secondary)',
                              }}
                            >
                              Default
                            </button>
                            {activeLevels.map((lvl) => {
                              const active = agent.reasoningEffort === lvl;
                              return (
                                <button
                                  key={lvl}
                                  type="button"
                                  disabled={modelMenuBusy}
                                  onClick={() => void handleQuickEffortSelect(lvl)}
                                  className="px-1.5 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                                  style={{
                                    backgroundColor: active ? 'var(--accent-bg)' : 'var(--bg-input)',
                                    borderColor: active ? 'var(--border-focus)' : 'var(--border-subtle)',
                                    color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                                  }}
                                >
                                  {formatReasoningEffortLabel(lvl)}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                        <button
                          type="button"
                          onClick={() => {
                            setModelMenuOpen(false);
                            onEditAgent();
                          }}
                          className="w-full text-left font-mono-tech text-[10px] px-1 py-0.5 cursor-pointer hover:brightness-125"
                          style={{ color: 'var(--accent-primary)' }}
                        >
                          Switch Provider / Full Agent Settings...
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {!activeRoom && sessionSnapshot && (() => {
            const u = sessionSnapshot.contextUsage;
            const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n));
            const dotColor =
              u.level === 'red'
                ? 'var(--status-danger)'
                : u.level === 'amber'
                  ? '#d9a441'
                  : 'var(--status-success)';
            const archivedCount = sessionSnapshot.archivedSessions.length;
            return (
              <>
                <button
                  type="button"
                  data-testid="context-usage-meter"
                  onClick={() => onOpenSessionHistory?.()}
                  title={`Context: ${u.usageSource === 'provider' ? '' : '~'}${u.currentTokens.toLocaleString()} / ${u.thresholdTokens.toLocaleString()} threshold / ${u.maxContextTokens.toLocaleString()} max (${u.usageSource === 'provider' ? 'Exact Provider Telemetry' : 'Estimated'} · ${u.policySource}). Click for Session History.`}
                  className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] whitespace-nowrap cursor-pointer hover:brightness-115"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: dotColor }} />
                  <span>{u.usageSource === 'provider' ? '' : '~'}{fmt(u.currentTokens)}/{fmt(u.thresholdTokens)}</span>
                </button>

                {onCompactSession && (
                  <button
                    type="button"
                    data-testid="compact-now-btn"
                    disabled={sending || Boolean(streaming) || sessionBusy !== null || u.uncompactedMessageCount < 2}
                    title={
                      u.uncompactedMessageCount < 2
                        ? 'Need at least 2 uncompacted messages to compact'
                        : `Compact older turns for ${agent.name} now`
                    }
                    onClick={() => {
                      setSessionBusy('compact');
                      setSessionToast(null);
                      void onCompactSession()
                        .then(() => {
                          setSessionToast('Context compacted');
                          setTimeout(() => setSessionToast(null), 3000);
                        })
                        .catch((err) => setAttachError(err instanceof Error ? err.message : String(err)))
                        .finally(() => setSessionBusy(null));
                    }}
                    className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] tracking-wider whitespace-nowrap cursor-pointer hover:brightness-115 disabled:opacity-40"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    {sessionBusy === 'compact' ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Minimize2 className="w-3 h-3" />
                    )}
                    COMPACT
                  </button>
                )}

                {onFreshChat && (
                  <div className="relative" ref={freshMenuRef}>
                    <button
                      type="button"
                      data-testid="fresh-chat-btn"
                      disabled={sending || Boolean(streaming) || sessionBusy !== null}
                      onClick={() => {
                        setFreshMenuOpen((v) => !v);
                        setConfirmDeleteActive(false);
                      }}
                      className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] tracking-wider whitespace-nowrap cursor-pointer hover:brightness-115 disabled:opacity-40"
                      style={{
                        borderColor: freshMenuOpen ? 'var(--accent-primary)' : 'var(--border-subtle)',
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-primary)',
                      }}
                      title={`Start a fresh chat, browse history, or delete current chat for ${agent.name}`}
                    >
                      <MessageSquarePlus className="w-3 h-3" />
                      FRESH CHAT
                    </button>

                    {freshMenuOpen && (
                      <div
                        className="absolute right-0 top-full mt-1.5 w-72 z-50 border panel-radius p-3 shadow-2xl space-y-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--bg-panel)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                        data-testid="fresh-chat-popover"
                      >
                        <div className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                          SESSION · {agent.name.toUpperCase()}
                        </div>
                        <label className="flex items-center gap-2 text-[11px] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={carryOverSummary}
                            onChange={(e) => setCarryOverSummary(e.target.checked)}
                          />
                          <span style={{ color: 'var(--text-secondary)' }}>Carry over short handoff summary</span>
                        </label>
                        <button
                          type="button"
                          data-testid="confirm-fresh-chat-btn"
                          disabled={sessionBusy !== null}
                          onClick={() => {
                            setSessionBusy('fresh');
                            void onFreshChat(carryOverSummary)
                              .then(() => {
                                setFreshMenuOpen(false);
                                setCarryOverSummary(false);
                                setSessionToast(carryOverSummary ? 'Fresh chat started with handoff' : 'Fresh chat started');
                                setTimeout(() => setSessionToast(null), 3000);
                              })
                              .catch((err) => setAttachError(err instanceof Error ? err.message : String(err)))
                              .finally(() => setSessionBusy(null));
                          }}
                          className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                          style={{
                            backgroundColor: 'var(--status-success-bg)',
                            borderColor: 'var(--status-success)',
                            color: 'var(--status-success)',
                          }}
                        >
                          {sessionBusy === 'fresh' ? <Loader2 className="w-3 h-3 animate-spin" /> : <MessageSquarePlus className="w-3 h-3" />}
                          START FRESH CHAT
                        </button>

                        <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                          {onOpenSessionHistory && (
                            <button
                              type="button"
                              onClick={() => {
                                setFreshMenuOpen(false);
                                onOpenSessionHistory();
                              }}
                              className="w-full flex items-center justify-between px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                            >
                              <span className="inline-flex items-center gap-1.5">
                                <History className="w-3 h-3" />
                                SESSION HISTORY
                              </span>
                              <span>{archivedCount}</span>
                            </button>
                          )}

                          {onDeleteCurrentSession && (
                            !confirmDeleteActive ? (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteActive(true)}
                                className="w-full flex items-center gap-1.5 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-danger)' }}
                              >
                                <Trash2 className="w-3 h-3" />
                                DELETE CURRENT CHAT...
                              </button>
                            ) : (
                              <div
                                className="p-2 border control-radius space-y-1.5"
                                style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)' }}
                              >
                                <div className="text-[10.5px]" style={{ color: 'var(--text-primary)' }}>
                                  Permanently delete <strong>{agent.name}</strong>&rsquo;s current chat? Workspace &amp; memories stay safe.
                                </div>
                                <div className="flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteActive(false)}
                                    className="px-2 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                                  >
                                    CANCEL
                                  </button>
                                  <button
                                    type="button"
                                    disabled={sessionBusy !== null}
                                    onClick={() => {
                                      setSessionBusy('delete');
                                      void onDeleteCurrentSession()
                                        .then(() => {
                                          setFreshMenuOpen(false);
                                          setConfirmDeleteActive(false);
                                          setSessionToast('Current chat deleted');
                                          setTimeout(() => setSessionToast(null), 3000);
                                        })
                                        .catch((err) => setAttachError(err instanceof Error ? err.message : String(err)))
                                        .finally(() => setSessionBusy(null));
                                    }}
                                    className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                                    style={{ backgroundColor: 'var(--status-danger)', borderColor: 'var(--status-danger)', color: '#fff' }}
                                  >
                                    {sessionBusy === 'delete' ? 'DELETING...' : 'DELETE'}
                                  </button>
                                </div>
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {sessionToast && (
                  <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--status-success)' }}>
                    {sessionToast}
                  </span>
                )}
              </>
            );
          })()}

          {!activeRoom ? (
            <>
              <button
                type="button"
                onClick={() => onJumpToTab('soul')}
                title="Edit agent Persona"
                className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] tracking-wider whitespace-nowrap cursor-pointer hover:brightness-115"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--accent-primary)',
                }}
              >
                <SoulIcon className="w-3.5 h-3.5" />
                PERSONA
              </button>
              <button
                type="button"
                onClick={() => onJumpToTab('memory')}
                className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] tracking-wider whitespace-nowrap cursor-pointer hover:brightness-115"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--status-success)',
                }}
              >
                <MemoryIcon className="w-3.5 h-3.5" />
                MEMORY
              </button>
              <button
                type="button"
                onClick={() => onEditAgent()}
                className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer hover:brightness-115"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                }}
                title="Edit agent routing & profile"
              >
                <Settings2 className="w-3.5 h-3.5" />
              </button>
            </>
          ) : (
            <div className="flex items-center gap-1.5">
              {onEditRoom && (
                <button
                  type="button"
                  data-testid="room-settings-btn"
                  onClick={() => onEditRoom(activeRoom)}
                  className="flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer hover:brightness-115"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-secondary)',
                  }}
                  title="Channel settings, members & coordinator"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  Channel
                </button>
              )}
              {onClearRoomMessages && (
                !confirmClearRoom ? (
                  <button
                    type="button"
                    data-testid="room-clear-btn"
                    onClick={() => { setConfirmClearRoom(true); setConfirmDeleteRoom(false); }}
                    className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer hover:brightness-115"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-secondary)',
                    }}
                    title={`Clear messages in #${activeRoom.name} (does NOT delete agents)`}
                  >
                    <Eraser className="w-3.5 h-3.5" />
                    Clear
                  </button>
                ) : (
                  <div className="flex items-center gap-1 px-2 py-0.5 border control-radius" style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-panel)' }}>
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-primary)' }}>
                      Clear #{activeRoom.name}?
                    </span>
                    <button
                      type="button"
                      disabled={roomActionBusy}
                      onClick={() => setConfirmClearRoom(false)}
                      className="px-1.5 py-0.5 font-mono-tech text-[9px] cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={roomActionBusy}
                      onClick={() => {
                        setRoomActionBusy(true);
                        void onClearRoomMessages(activeRoom.id)
                          .finally(() => { setRoomActionBusy(false); setConfirmClearRoom(false); });
                      }}
                      className="px-1.5 py-0.5 border font-mono-tech text-[9px] font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--border-focus)', color: 'var(--accent-primary)' }}
                    >
                      Clear
                    </button>
                  </div>
                )
              )}
              {onDeleteRoom && (
                !confirmDeleteRoom ? (
                  <button
                    type="button"
                    data-testid="room-delete-btn"
                    onClick={() => { setConfirmDeleteRoom(true); setConfirmClearRoom(false); }}
                    className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer hover:brightness-115"
                    style={{
                      borderColor: 'var(--status-danger)',
                      backgroundColor: 'var(--status-danger-bg)',
                      color: 'var(--status-danger-text)',
                    }}
                    title={`Delete channel #${activeRoom.name} only (agents are NOT deleted)`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 px-2 py-0.5 border control-radius" style={{ borderColor: 'var(--status-danger)', backgroundColor: 'var(--status-danger-bg)' }}>
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--status-danger-text)' }}>
                      Delete channel #{activeRoom.name}? (Agents kept)
                    </span>
                    <button
                      type="button"
                      disabled={roomActionBusy}
                      onClick={() => setConfirmDeleteRoom(false)}
                      className="px-1.5 py-0.5 font-mono-tech text-[9px] cursor-pointer"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={roomActionBusy}
                      onClick={() => {
                        setRoomActionBusy(true);
                        void onDeleteRoom(activeRoom.id)
                          .finally(() => { setRoomActionBusy(false); setConfirmDeleteRoom(false); });
                      }}
                      className="px-1.5 py-0.5 border font-mono-tech text-[9px] font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--status-danger)', borderColor: 'var(--status-danger)', color: '#fff' }}
                    >
                      Delete Channel
                    </button>
                  </div>
                )
              )}
            </div>
          )}
        </div>
      </div>

      {/* Offline Provider Notice */}
      {provider && provider.healthStatus === 'offline' && (
        <div
          className="shrink-0 mx-4 mt-3 px-3 py-2 border control-radius flex items-center justify-between gap-3 text-xs"
          style={{
            backgroundColor: 'var(--accent-bg)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-secondary)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <span className="truncate">
              Primary provider <strong style={{ color: 'var(--accent-primary)' }}>{provider.name}</strong> is offline
              {provider.healthDetail ? ` (${provider.healthDetail})` : ''}.
              {agent.privacyStrict ? ' Privacy Lock blocks cloud fallback.' : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenProviders}
            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer hover:brightness-125"
            style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
          >
            <Server className="w-3 h-3" />
            CONFIGURE
          </button>
        </div>
      )}

      {/* Message Feed */}
      <div
        ref={scrollContainerRef}
        data-testid="chat-scroll-region"
        onScroll={(e) => {
          const el = e.currentTarget;
          const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
          const nearBottom = distFromBottom < 120;
          isNearBottomRef.current = nearBottom;
          setShowJumpToLatest(!nearBottom && el.scrollHeight > el.clientHeight + 200);
        }}
        className="relative flex-1 min-h-0 overflow-y-auto touch-pan-y overscroll-contain px-4 sm:px-6 pt-5 pb-6"
        style={
          hasBackground && chatReadabilityShield && chatShieldOpacity > 0
            ? { backgroundColor: 'var(--chat-shield-bg)' }
            : undefined
        }
      >
      <div className="cc-chat-feed flex flex-col space-y-5 max-w-3xl mx-auto">
        {messages.length === 0 && !streaming && (
          <div className="flex flex-col items-center justify-center text-center max-w-xl mx-auto py-14 sm:py-20 space-y-5">
            <AgentAvatarIcon
              agent={agent}
              status={agent.status}
              activityPhase={heroFollowsStream ? streamPhase : undefined}
              typing={
                heroFollowsStream
                  ? isTerminalStream
                    ? false
                    : streamIsTyping
                  : false
              }
              pendingApprovalsCount={pendingApprovalsByAgent[agent.id] ?? 0}
              size={104}
              showBadge
              onClick={!activeRoom ? () => onEditAgent('portrait') : undefined}
              title={!activeRoom ? 'Customize agent portrait' : undefined}
            />
            <div className="space-y-1.5">
              <h2
                className="text-[20px] font-semibold tracking-[-0.02em]"
                style={{ color: 'var(--text-primary)' }}
              >
                {activeRoom ? `#${activeRoom.name}` : agent.name}
              </h2>
              <p className="text-[13.5px] leading-relaxed max-w-md mx-auto" style={{ color: 'var(--text-secondary)' }}>
                {activeRoom
                  ? `Collaborate with ${activeRoom.memberAgentIds.length} agents. Mention any member with @ to route directly.`
                  : agent.role}
              </p>
              {modelLabel && (
                <div className="pt-1">
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border font-mono-tech text-[10.5px]"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${providerOnline ? 'pip-online' : 'pip-offline'}`} />
                    {modelLabel}
                    {isMatchedFree && (
                      <span
                        className="px-1 py-0.5 border rounded font-mono-tech text-[8.5px] font-semibold leading-none"
                        style={{
                          borderColor: 'var(--status-success-muted)',
                          backgroundColor: 'var(--status-success-bg)',
                          color: 'var(--status-success)',
                        }}
                      >
                        FREE
                      </span>
                    )}
                  </span>
                </div>
              )}
            </div>

            <div className="cc-empty-prompts-grid grid gap-2 w-full pt-2">
              {[
                { label: 'Summarize current workspace', prompt: 'Inspect my workspace files and summarize what is here and any next steps.' },
                { label: 'Plan a multi-step task', prompt: 'Help me break down a project goal into a clear, actionable plan with verification steps.' },
                { label: 'Check connected tools', prompt: 'Which tools, browser profiles, and shared tables do you currently have access to?' },
                { label: 'Review Persona & memory', prompt: 'Briefly review your active Persona, AGENTS.md, and pinned memory facts.' },
              ].map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => {
                    composerRef.current?.loadDraft(s.prompt);
                  }}
                  className="text-left px-3.5 py-2.5 rounded-xl border text-[12.5px] cursor-pointer cc-interactive-card"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                    boxShadow: 'var(--highlight-top)',
                  }}
                >
                  <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {s.label}
                  </div>
                  <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {s.prompt}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.length > visibleCount && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setVisibleCount((prev) => prev + 60)}
              className="px-3 py-1 rounded-full border font-mono-tech text-[10.5px] cursor-pointer cc-hover-surface"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              Show earlier messages ({messages.length - visibleCount} more)
            </button>
          </div>
        )}

        {messages.slice(-visibleCount).map((msg) => {
          const takeoverPayload = msg.metadata?.browserTakeover as BrowserTakeoverCardPayload | undefined;
          if (takeoverPayload) {
            return (
              <BrowserTakeoverCard
                key={msg.id}
                payload={takeoverPayload}
                onTakeOverInBrowser={(profileId) => {
                  if (onTakeOverInBrowser) onTakeOverInBrowser(profileId);
                  else onJumpToTab('browser');
                }}
                onHandBack={async (profileId) => {
                  if (onHandBackBrowser) await onHandBackBrowser(profileId);
                  else await api.handBackBrowser(profileId);
                }}
              />
            );
          }

          const teachDraft = msg.metadata?.teachDraft as TeachDraftCardPayload | undefined;
          if (teachDraft) {
            return (
              <TeachDraftCard
                key={msg.id}
                draft={teachDraft}
                channelId={msg.channelId}
                onSaved={onTeachSkillSaved}
                onDismissed={onDismissTeachDraft}
              />
            );
          }

          if (msg.senderType === 'system' && msg.metadata?.kind === 'inter_agent_delivery') {
            const meta = msg.metadata as Record<string, unknown>;
            const fromAgentId = typeof meta.fromAgentId === 'string' ? meta.fromAgentId : '';
            const toAgentId = typeof meta.toAgentId === 'string' ? meta.toAgentId : '';
            const fromName = stripRawAimIds(
              (typeof meta.fromAgentName === 'string' && meta.fromAgentName) ||
                agentsById.get(fromAgentId)?.name ||
                'Peer agent',
            );
            const toName = stripRawAimIds(
              (typeof meta.toAgentName === 'string' && meta.toAgentName) ||
                agentsById.get(toAgentId)?.name ||
                'Peer agent',
            );
            const cleanSubject = stripRawAimIds(
              typeof meta.subject === 'string' ? meta.subject : '',
            );
            const deliveryStatus = typeof meta.deliveryStatus === 'string' ? meta.deliveryStatus : '';
            const isInbound = Boolean(
              !activeRoom && agent && toAgentId === agent.id && fromAgentId !== agent.id,
            );
            const statusLabel =
              deliveryStatus === 'woken'
                ? 'Delivered'
                : deliveryStatus === 'surfaced_mid_turn'
                  ? 'Delivered live'
                  : deliveryStatus === 'queued_for_busy_peer'
                    ? 'Delivered (queued)'
                    : deliveryStatus === 'stored_only'
                      ? 'Stored in inbox'
                      : null;

            return (
              <div
                key={msg.id}
                data-testid="inter-agent-delivery-pill"
                data-direction={isInbound ? 'received' : 'sent'}
                className="flex justify-center"
              >
                <div
                  className="inline-flex items-center gap-2 px-3 py-1 rounded-full border text-[11px] max-w-full"
                  style={{
                    backgroundColor: isInbound ? 'var(--accent-bg)' : 'var(--bg-panel)',
                    borderColor: isInbound
                      ? 'color-mix(in srgb, var(--accent-primary) 35%, transparent)'
                      : 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {isInbound ? (
                    <Mail className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                  ) : (
                    <ArrowRight className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                  )}
                  <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                    {isInbound
                      ? `From ${fromName}${cleanSubject ? `: ${cleanSubject}` : ''}`
                      : `Sent to ${toName}${cleanSubject ? `: ${cleanSubject}` : ''}`}
                  </span>
                  {statusLabel && (
                    <span
                      className="font-mono-tech text-[9.5px] shrink-0"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      · {statusLabel}
                    </span>
                  )}
                  <span
                    className="font-mono-tech text-[9.5px] tabular-nums shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {formatTime(msg.createdAt)}
                  </span>
                </div>
              </div>
            );
          }

          const isUser = msg.senderType === 'user';
          const isSystem = msg.senderType === 'system';
          const isError = Boolean(msg.metadata?.error);
          const handoff = msg.metadata?.handoff as HandoffPacket | undefined;
          const attachments = Array.isArray(msg.metadata?.attachments)
            ? (msg.metadata.attachments as MessageAttachmentRecord[])
            : [];
          const imageAttachments = attachments.filter((a) => a.kind === 'image');
          const fileAttachments = attachments.filter((a) => a.kind === 'file');
          const senderObj = msg.senderAgentId ? agentsById.get(msg.senderAgentId) ?? null : null;

          return (
            <div
              key={msg.id}
              className={`group cc-chat-bubble ${
                isUser
                  ? 'ml-auto max-w-[90%] md:max-w-[78%] border rounded-2xl px-4 py-3'
                  : isSystem || isError || hasBackground
                    ? 'border rounded-xl px-4 py-3 max-w-full'
                    : 'px-1 py-1 max-w-full'
              }`}
              style={{
                backgroundColor: isError
                  ? 'var(--status-danger-bg)'
                  : handoff && isSystem
                    ? 'var(--accent-bg)'
                    : isUser
                      ? 'var(--user-bubble-bg)'
                      : isSystem
                        ? 'var(--bg-panel)'
                        : 'var(--agent-bubble-bg)',
                borderColor: isError
                  ? 'rgba(244, 63, 94, 0.35)'
                  : handoff && isSystem
                    ? 'color-mix(in srgb, var(--accent-primary) 35%, transparent)'
                    : isUser
                      ? 'var(--user-bubble-border)'
                      : 'var(--agent-bubble-border)',
                boxShadow: isUser ? 'var(--highlight-top)' : undefined,
              }}
            >
              <div className="flex items-center justify-between gap-2 mb-1.5 text-[11px]">
                <span
                  className="inline-flex items-center gap-2 flex-wrap font-medium"
                  style={{
                    color: isError
                      ? 'var(--status-danger-text)'
                      : handoff && isSystem
                        ? 'var(--accent-primary)'
                        : isUser
                          ? 'var(--accent-primary)'
                          : isSystem
                            ? 'var(--text-muted)'
                            : 'var(--text-primary)',
                  }}
                >
                  {!isUser && !isSystem && (
                    <AgentAvatarIcon
                      agent={senderObj ?? agent}
                      status="idle"
                      pendingApprovalsCount={0}
                      size={20}
                      freeze
                    />
                  )}
                  <span>{isUser ? 'You' : isSystem ? (handoff ? 'Task handoff' : 'System') : senderObj?.name ?? agent.name}</span>
                  {handoff && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border font-mono-tech text-[9.5px]" style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}>
                      {handoff.fromAgentName} <ArrowRight className="w-2.5 h-2.5" /> {handoff.toAgentName} [{handoff.hopCount}/{handoff.maxHops}]
                    </span>
                  )}
                  {msg.modelUsed && !isUser && (
                    <span className="font-mono-tech text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>
                      {msg.modelUsed.replace(/^accounts\/[^/]+\/models\//, '')}
                    </span>
                  )}
                  {msg.metadata?.usedFallback ? (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full border" style={{ borderColor: 'var(--status-warning-border)', color: 'var(--status-warning-text)' }}>
                      Fallback
                    </span>
                  ) : null}
                  {isUser && msg.metadata?.steered === true && (
                    <span
                      data-testid="message-steered-badge"
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full border text-[9.5px] font-medium"
                      style={{
                        borderColor: 'var(--status-warning-border)',
                        backgroundColor: 'var(--status-warning-bg)',
                        color: 'var(--status-warning-text)',
                      }}
                    >
                      <Zap className="w-2.5 h-2.5" />
                      Steered
                    </span>
                  )}
                </span>
                <span className="inline-flex items-center gap-1 shrink-0">
                  {!isUser && !isSystem && msg.contentMd.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(msg.contentMd).then(() => {
                          setCopiedMsgId(msg.id);
                          window.setTimeout(() => setCopiedMsgId((cur) => (cur === msg.id ? null : cur)), 1500);
                        });
                      }}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] cursor-pointer cc-hover-surface transition-opacity"
                      style={{ color: copiedMsgId === msg.id ? 'var(--status-success)' : 'var(--text-muted)' }}
                      title="Copy response"
                    >
                      {copiedMsgId === msg.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedMsgId === msg.id ? 'Copied' : 'Copy'}
                    </button>
                  )}
                  {isUser && onResendMessage && (
                    <>
                      <button
                        type="button"
                        data-testid={`resend-msg-btn-${msg.id}`}
                        disabled={resendingMsgId === msg.id}
                        onClick={() => {
                          setResendingMsgId(msg.id);
                          void onResendMessage(msg.id, turnActive ? 'queue' : undefined).finally(() => {
                            setResendingMsgId((cur) => (cur === msg.id ? null : cur));
                          });
                        }}
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] cursor-pointer cc-hover-surface disabled:opacity-40 transition-opacity"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-elevated)',
                          color: 'var(--text-secondary)',
                        }}
                        title={
                          turnActive
                            ? 'Queue this message (preserving text & attachments)'
                            : 'Resend this message (preserving text & attachments)'
                        }
                      >
                        {resendingMsgId === msg.id ? (
                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                        ) : (
                          <RotateCcw className="w-2.5 h-2.5" />
                        )}
                        {turnActive ? 'Queue' : 'Resend'}
                      </button>
                      <button
                        type="button"
                        data-testid={`edit-resend-btn-${msg.id}`}
                        onClick={() => {
                          const existingAtts = Array.isArray(msg.metadata?.attachments)
                            ? (msg.metadata.attachments as MessageAttachmentRecord[])
                            : [];
                          composerRef.current?.loadDraft(msg.contentMd ?? '', existingAtts);
                        }}
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded border cursor-pointer cc-hover-surface transition-opacity"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-elevated)',
                          color: 'var(--text-muted)',
                        }}
                        title="Edit & Resend (loads text & attachments into composer)"
                      >
                        <Pencil className="w-2.5 h-2.5" />
                      </button>
                    </>
                  )}
                  <span className="font-mono-tech text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {formatTime(msg.createdAt)}
                  </span>
                </span>
              </div>

              {imageAttachments.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-2">
                  {imageAttachments.map((img) => (
                    <button
                      key={img.id}
                      type="button"
                      onClick={() => setPreviewAttachment(img)}
                      title={`Preview ${img.filename} (${formatBytes(img.sizeBytes)})`}
                      className="group relative border control-radius overflow-hidden cursor-pointer bg-black/30 hover:brightness-110"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <img
                        src={toSafeAssetUrl(
                          buildAuthenticatedAssetUrl(`/api/attachments/${encodeURIComponent(img.id)}/content`),
                        )}
                        alt={img.filename}
                        className="max-w-[220px] max-h-[160px] object-cover block"
                      />
                    </button>
                  ))}
                </div>
              )}

              {fileAttachments.length > 0 && (
                <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 mb-2">
                  {fileAttachments.map((file) => (
                    <div
                      key={file.id}
                      className="flex items-center gap-2.5 px-2.5 py-2 border control-radius max-w-full"
                      style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
                    >
                      <FileText className="w-4 h-4 shrink-0" style={{ color: 'var(--status-success)' }} />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }} title={file.filename}>
                          {file.filename}
                        </div>
                        <div className="font-mono-tech text-[9.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {file.mimeType} · {formatBytes(file.sizeBytes)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setPreviewAttachment(file)}
                          className="p-1 border cursor-pointer hover:brightness-125"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                          title={`Preview ${file.filename}`}
                          aria-label={`Preview ${file.filename}`}
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <a
                          href={toSafeAssetUrl(
                            buildAuthenticatedAssetUrl(`/api/attachments/${encodeURIComponent(file.id)}/content?download=1`),
                          )}
                          download={file.filename}
                          className="p-1 border hover:brightness-125"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                          title={`Download ${file.filename}`}
                          aria-label={`Download ${file.filename}`}
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {!isUser && !isSystem && (() => {
                const persistedSteps = Array.isArray(msg.metadata?.activitySteps)
                  ? (msg.metadata.activitySteps as MessageActivityStep[])
                  : [];
                const legacySteps: MessageActivityStep[] =
                  persistedSteps.length === 0 && Array.isArray(msg.metadata?.toolSteps)
                    ? (msg.metadata.toolSteps as Array<{
                        callId: string;
                        toolName: string;
                        riskTier: string;
                        decision: string;
                        tainted?: boolean;
                        durationMs?: number;
                      }>).map((st, idx) => ({
                        id: st.callId,
                        seq: idx + 1,
                        kind: 'tool' as const,
                        status:
                          st.decision === 'denied' || st.decision === 'user_denied'
                            ? ('denied' as const)
                            : st.decision === 'error'
                              ? ('error' as const)
                              : ('success' as const),
                        label: st.toolName,
                        toolName: st.toolName,
                        decision: st.decision,
                        durationMs: st.durationMs ?? null,
                        startedAt: msg.createdAt,
                      }))
                    : [];
                const boxSteps = persistedSteps.length > 0 ? persistedSteps : legacySteps;
                const activitySummary = (msg.metadata?.activitySummary as MessageActivitySummary | undefined) ??
                  (typeof msg.metadata?.durationMs === 'number' || boxSteps.length > 0
                    ? {
                        status: msg.metadata?.cancelled ? 'stopped' : 'completed',
                        durationMs: Number(msg.metadata?.durationMs ?? 0),
                        stepCount: boxSteps.length,
                        modelUsed: msg.modelUsed,
                      }
                    : null);
                if (!activitySummary && boxSteps.length === 0) return null;
                return (
                  <AgentActivityBox
                    mode="completed"
                    messageId={msg.id}
                    modelUsed={msg.modelUsed}
                    steps={boxSteps}
                    summary={activitySummary}
                    verboseMode={verboseMode}
                  />
                );
              })()}

              {msg.contentMd.trim() && (
                <MemoizedMarkdown content={msg.contentMd} />
              )}
              {(() => {
                const htmlCards = Array.isArray(msg.metadata?.htmlCards)
                  ? (msg.metadata.htmlCards as HtmlCardAttachment[])
                  : [];
                if (htmlCards.length === 0) return null;
                return (
                  <div className="mt-2 space-y-2">
                    {htmlCards.map((card) => (
                      <HtmlCardFrame
                        key={card.id}
                        card={card}
                        onPublishSite={(c) => void handlePublishHtmlCard(c)}
                      />
                    ))}
                  </div>
                );
              })()}
            </div>
          );
        })}

        {pendingApprovals.map((ap) => (
          <ApprovalCard
            key={ap.id}
            approval={ap}
            agentName={agent.name}
            onResolve={onResolveApproval}
          />
        ))}

        {streaming && streamingSpeaker && (
          <div className="px-1 py-1">
            <div className="flex items-center justify-between gap-2 mb-2 text-[11px]">
              <span className="flex items-center gap-2 font-medium" style={{ color: 'var(--text-primary)' }}>
                <AgentAvatarIcon
                  agent={streamingSpeaker}
                  status={
                    streaming.phase === 'waiting_approval'
                      ? 'awaiting_auth'
                      : streaming.phase === 'error'
                        ? 'offline'
                        : isTerminalStream
                          ? 'idle'
                          : 'executing'
                  }
                  activityPhase={streaming.phase}
                  typing={isTerminalStream ? false : isAgentActivityTypingPhase(streaming.phase)}
                  pendingApprovalsCount={
                    streaming.phase === 'waiting_approval'
                      ? Math.max(1, pendingApprovalsByAgent[streamingSpeaker.id] ?? 0)
                      : pendingApprovalsByAgent[streamingSpeaker.id] ?? 0
                  }
                  size={22}
                />
                <span>{streamingSpeaker.name}</span>
                {streaming.modelUsed && (
                  <span className="font-mono-tech text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>
                    {streaming.modelUsed.replace(/^accounts\/[^/]+\/models\//, '')}
                  </span>
                )}
              </span>
              {activeJob && (
                <button
                  type="button"
                  onClick={() => onCancelJob(activeJob.id)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10.5px] font-medium cursor-pointer hover:brightness-115"
                  style={{
                    borderColor: 'rgba(244,63,94,0.35)',
                    backgroundColor: 'var(--status-danger-bg)',
                    color: 'var(--status-danger-text)',
                  }}
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  Stop
                </button>
              )}
            </div>
            <AgentActivityBox
              mode="live"
              phase={streaming.phase}
              phaseLabel={streaming.phaseLabel}
              startedAt={streaming.startedAt}
              modelUsed={streaming.modelUsed}
              steps={streaming.steps}
              verboseMode={verboseMode}
              onToggleVerboseMode={onToggleVerboseMode}
            />
            {streaming.text && <MemoizedMarkdown content={streaming.text} />}
          </div>
        )}

        <div ref={endRef} />
      </div>

      {showJumpToLatest && (
        <div className="sticky bottom-3 flex justify-center pointer-events-none">
          <button
            type="button"
            onClick={() => {
              isNearBottomRef.current = true;
              setShowJumpToLatest(false);
              endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
            }}
            className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11.5px] font-medium cursor-pointer hover:brightness-110 cc-modal-in"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
              boxShadow: 'var(--shadow-popover)',
            }}
          >
            <ArrowDown className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
            Jump to latest
          </button>
        </div>
      )}
      </div>

      {/* Floating Raycast-Style Composer */}
      <div className="shrink-0 px-3 sm:px-6 pb-3 pt-2">
      <div className="max-w-3xl mx-auto space-y-2">
        {/* Inline Provider Auth Expired / Rate Limited Recovery Banner (preserves unsent draft) */}
        {effectiveRecoveryBanner && (
          <div
            role="alert"
            data-testid="provider-recovery-banner"
            className="px-3 py-2 border control-radius flex flex-wrap items-center justify-between gap-2 text-xs"
            style={{
              backgroundColor:
                effectiveRecoveryBanner.code === 'auth_expired' ? 'var(--status-danger-bg)' : 'var(--accent-bg)',
              borderColor:
                effectiveRecoveryBanner.code === 'auth_expired' ? 'var(--status-danger)' : 'var(--accent-primary)',
            }}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <AlertTriangle
                className="w-4 h-4 shrink-0"
                style={{
                  color:
                    effectiveRecoveryBanner.code === 'auth_expired'
                      ? 'var(--status-danger-text)'
                      : 'var(--accent-primary)',
                }}
              />
              <div className="min-w-0">
                <div
                  className="font-mono-tech text-[10px] font-semibold tracking-wider uppercase"
                  style={{
                    color:
                      effectiveRecoveryBanner.code === 'auth_expired'
                        ? 'var(--status-danger-text)'
                        : 'var(--accent-primary)',
                  }}
                >
                  {effectiveRecoveryBanner.code === 'auth_expired' ? 'Auth Expired' : 'Rate Limited'}
                </div>
                <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                  {effectiveRecoveryBanner.message} Your draft is preserved.
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  onReauthProvider
                    ? onReauthProvider(effectiveRecoveryBanner.providerId ?? provider?.id)
                    : onOpenProviders()
                }
                className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-125"
                style={{
                  backgroundColor: 'var(--accent-bg-strong)',
                  borderColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary)',
                }}
              >
                Re-authenticate
              </button>
              <button
                type="button"
                onClick={() => onEditAgent()}
                className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer hover:brightness-125"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Switch Model
              </button>
              {providerAlert && onDismissProviderAlert && (
                <button
                  type="button"
                  onClick={onDismissProviderAlert}
                  aria-label="Dismiss provider alert"
                  className="p-0.5 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        <ChatComposer
          ref={composerRef}
          agent={agent}
          agentEnvironmentMode={agent.environment?.mode ?? 'native'}
          activeChannelId={activeChannelId}
          provider={provider}
          activeJob={activeJob}
          turnActive={turnActive}
          sending={sending}
          spellCheckEnabled={spellCheckEnabled}
          activeTeachRecording={activeTeachRecording}
          queuedMessages={visibleQueuedMessages}
          globalDefaultApprovalMode={globalDefaultApprovalMode}
          approvalStrictness={approvalStrictness}
          verboseMode={verboseMode}
          onSendMessage={onSendMessage}
          onQueueOrSteer={onQueueOrSteer}
          onUpdateQueuedMessage={onUpdateQueuedMessage}
          onRemoveQueuedMessage={onRemoveQueuedMessage}
          onCancelJob={onCancelJob}
          onStartTeach={onStartTeach}
          onStopTeach={onStopTeach}
          onCancelTeach={onCancelTeach}
          onToggleVerboseMode={onToggleVerboseMode}
          onSetAgentApprovalMode={onSetAgentApprovalMode}
          onOpenImagePicker={() => imageInputRef.current?.click()}
          onOpenFilePicker={() => fileInputRef.current?.click()}
          onUserSubmitScroll={() => { isNearBottomRef.current = true; }}
        />
      </div>
      </div>

      <AttachmentPreviewModal
        attachment={previewAttachment}
        onClose={() => setPreviewAttachment(null)}
      />
    </main>
  );
});
