import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  formatReasoningEffortLabel,
  type AgentActivityPhase,
  type AgentApprovalMode,
  type AgentRecord,
  type AgentSessionsSnapshot,
  type ApprovalRecord,
  type BrowserTakeoverCardPayload,
  type ChannelWithMembers,
  type EffectiveApprovalMode,
  type HandoffPacket,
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
  Eye,
  FileText,
  Hash,
  History,
  Loader2,
  Lock,
  MessageSquarePlus,
  Minimize2,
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
import { api } from '../../lib/api.js';
import { AgentAvatarIcon } from '../icons/AgentAvatarIcon.js';
import { MemoryIcon, SoulIcon } from '../icons/BrandIcons.js';
import { ApprovalModeSwitcher } from './ApprovalModeSwitcher.js';
import { AgentActivityBox } from './AgentActivityBox.js';
import { AttachmentPreviewModal } from './AttachmentPreviewModal.js';
import { BrowserTakeoverCard } from './BrowserTakeoverCard.js';
import { ApprovalCard } from './ApprovalCard.js';
import { ComposerActionMenu } from './ComposerActionMenu.js';
import { TeachDraftCard } from './TeachDraftCard.js';

interface StreamingState {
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
  toolActivities: ToolActivityEvent[];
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
  onStartTeach: () => Promise<void>;
  onStopTeach: (recordingId: string, name?: string) => Promise<void>;
  onCancelTeach: (recordingId: string) => Promise<void>;
  onTeachSkillSaved: (agentId: string) => Promise<void>;
  onDismissTeachDraft: (recordingId: string, channelId: string) => Promise<void>;
  onEditAgent: () => void;
  sessionSnapshot?: AgentSessionsSnapshot | null;
  onCompactSession?: () => Promise<void>;
  onFreshChat?: (carryOverSummary: boolean) => Promise<void>;
  onDeleteCurrentSession?: () => Promise<void>;
  onOpenSessionHistory?: () => void;
  globalDefaultApprovalMode?: EffectiveApprovalMode;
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

export function OperationsConsole({
  agent,
  agents,
  activeRoom,
  activeChannelId,
  provider,
  providerAlert,
  messages,
  pendingApprovals,
  toolActivities,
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
  sessionSnapshot = null,
  onCompactSession,
  onFreshChat,
  onDeleteCurrentSession,
  onOpenSessionHistory,
  globalDefaultApprovalMode = 'manual',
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
}: OperationsConsoleProps) {
  const [draft, setDraft] = useState('');
  const [pendingItems, setPendingItems] = useState<PendingAttachmentItem[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<MessageAttachmentRecord | null>(null);
  const [teachNameDraft, setTeachNameDraft] = useState('');
  const [teachBusy, setTeachBusy] = useState(false);
  const [freshMenuOpen, setFreshMenuOpen] = useState(false);
  const [carryOverSummary, setCarryOverSummary] = useState(false);
  const [confirmDeleteActive, setConfirmDeleteActive] = useState(false);
  const [sessionBusy, setSessionBusy] = useState<'compact' | 'fresh' | 'delete' | null>(null);
  const [sessionToast, setSessionToast] = useState<string | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelMenuSearch, setModelMenuSearch] = useState('');
  const [modelMenuBusy, setModelMenuBusy] = useState(false);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueDraft, setEditingQueueDraft] = useState('');
  const [resendingMsgId, setResendingMsgId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [modelMenuRefreshing, setModelMenuRefreshing] = useState(false);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const freshMenuRef = useRef<HTMLDivElement>(null);
  const dragCounterRef = useRef(0);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const endRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<PendingAttachmentItem[]>([]);

  pendingRef.current = pendingItems;

  // Auto-grow composer textarea cleanly between 44px and 200px
  useEffect(() => {
    const el = composerInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(200, Math.max(44, el.scrollHeight))}px`;
  }, [draft, activeChannelId]);

  useEffect(() => {
    if (activeTeachRecording) {
      setTeachNameDraft(activeTeachRecording.name);
    }
  }, [activeTeachRecording?.id]);

  // Reset pending attachments and snap scroll to bottom when switching channels
  useEffect(() => {
    for (const item of pendingRef.current) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setPendingItems([]);
    setAttachError(null);
    setFreshMenuOpen(false);
    setModelMenuOpen(false);
    setModelMenuSearch('');
    setConfirmDeleteActive(false);
    setCarryOverSummary(false);
    setSessionToast(null);
    setShowJumpToLatest(false);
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
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streaming?.text, streaming?.steps.length, pendingApprovals.length]);

  if (!agent) {
    return (
      <main className="flex-1 flex items-center justify-center p-6" style={{ backgroundColor: 'var(--bg-base)' }}>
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

  const enqueueFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length === 0 || !activeChannelId) return;
    setAttachError(null);

    const remainingSlots = MAX_ATTACHMENTS - pendingRef.current.length;
    if (remainingSlots <= 0) {
      setAttachError(`You can attach up to ${MAX_ATTACHMENTS} items per message.`);
      return;
    }

    const accepted = arr.slice(0, remainingSlots);
    if (arr.length > remainingSlots) {
      setAttachError(`Only the first ${remainingSlots} item(s) were added (max ${MAX_ATTACHMENTS} per message).`);
    }

    for (const file of accepted) {
      const mimeType = inferMimeType(file);
      const isImage = ALLOWED_IMAGE_MIMES.has(mimeType);
      const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
      if (file.size === 0) {
        setAttachError(`"${file.name}" is empty and was skipped.`);
        continue;
      }
      if (file.size > maxBytes) {
        setAttachError(
          `"${file.name}" (${formatBytes(file.size)}) exceeds the ${isImage ? '10 MB image' : '20 MB file'} limit.`,
        );
        continue;
      }

      const localId = `p-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
      setPendingItems((prev) => [
        ...prev,
        {
          localId,
          filename: file.name || (isImage ? 'pasted-image.png' : 'attachment'),
          mimeType,
          sizeBytes: file.size,
          kind: isImage ? 'image' : 'file',
          previewUrl,
          status: 'uploading',
        },
      ]);

      void (async () => {
        try {
          const dataBase64 = await fileToBase64(file);
          const uploaded = await api.uploadAttachment({
            agentId: agent.id,
            channelId: activeChannelId,
            filename: file.name || (isImage ? 'pasted-image.png' : 'attachment'),
            mimeType,
            dataBase64,
          });
          setPendingItems((prev) =>
            prev.map((item) =>
              item.localId === localId ? { ...item, status: 'ready', uploaded } : item,
            ),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setPendingItems((prev) =>
            prev.map((item) =>
              item.localId === localId ? { ...item, status: 'error', error: msg } : item,
            ),
          );
          setAttachError(msg);
        }
      })();
    }
  };

  const removePendingItem = (localId: string) => {
    const target = pendingItems.find((i) => i.localId === localId);
    if (!target) return;
    if (target.previewUrl) URL.revokeObjectURL(target.previewUrl);
    setPendingItems((prev) => prev.filter((i) => i.localId !== localId));
    if (target.uploaded) {
      void api.deleteAttachment(target.uploaded.id).catch(() => {});
    }
  };

  const hasUploading = pendingItems.some((i) => i.status === 'uploading');
  const readyAttachments = pendingItems
    .filter((i) => i.status === 'ready' && i.uploaded)
    .map((i) => i.uploaded!);
  const hasPendingImages = pendingItems.some((i) => i.kind === 'image' && i.status !== 'error');
  const defaultProviderModelId =
    typeof provider?.config?.model === 'string' && provider.config.model.trim()
      ? provider.config.model.trim()
      : '';
  const rawModelId = agent.modelOverride || defaultProviderModelId;
  const matchedCatalogEntry = provider?.modelCatalog?.find(
    (m) => m.id.toLowerCase() === rawModelId.toLowerCase(),
  );
  const activeSupportsVision = matchedCatalogEntry
    ? matchedCatalogEntry.supportsVision
    : provider?.supportsVision;
  const showNonVisionNotice = hasPendingImages && provider && activeSupportsVision === false;
  const turnActive = Boolean(activeJob || streaming);
  const canSend = !sending && !hasUploading && (draft.trim().length > 0 || readyAttachments.length > 0);

  const handleSubmit = async (queueMode?: QueuedMessageMode) => {
    if (!canSend) return;
    const text = draft.trim();
    const attachmentIds = readyAttachments.map((a) => a.id);
    const snapshot = [...pendingItems];

    setDraft('');
    setPendingItems([]);
    setAttachError(null);
    isNearBottomRef.current = true;
    try {
      if (turnActive && onQueueOrSteer) {
        await onQueueOrSteer(text, attachmentIds, queueMode ?? 'queue');
      } else {
        await onSendMessage(text, attachmentIds);
      }
      for (const item of snapshot) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    } catch (err) {
      setDraft(text);
      setPendingItems(snapshot);
      setAttachError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) {
          const ext = f.type === 'image/jpeg' ? 'jpg' : f.type.split('/')[1] || 'png';
          const named = f.name && f.name !== 'image.png' ? f : new File([f], `clipboard-${Date.now()}.${ext}`, { type: f.type });
          imageFiles.push(named);
        }
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void enqueueFiles(imageFiles);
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
    void enqueueFiles(e.dataTransfer.files);
  };

  const handleStartTeachClick = () => {
    setAttachError(null);
    setTeachBusy(true);
    void onStartTeach()
      .catch((err) => setAttachError(err instanceof Error ? err.message : String(err)))
      .finally(() => setTeachBusy(false));
  };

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
      className="relative flex-1 min-w-0 flex flex-col"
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
          if (e.target.files) void enqueueFiles(e.target.files);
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
          if (e.target.files) void enqueueFiles(e.target.files);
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
                <AgentAvatarIcon icon={agent.icon} status={agent.status} size={28} showBadge />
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
          </div>
          <div className="flex items-center gap-2 mt-0.5 font-mono-tech text-[11px]">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${providerOnline ? 'pip-executing' : 'pip-offline'}`}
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
                                <div className="text-[11px] font-medium truncate">{m.label || m.id}</div>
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

        <div className="flex items-center gap-1.5 flex-wrap">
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
                  className="inline-flex items-center gap-1.5 px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer hover:brightness-115"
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
                    className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer hover:brightness-115 disabled:opacity-40"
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
                      className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer hover:brightness-115 disabled:opacity-40"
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

          <button
            type="button"
            onClick={() => onJumpToTab('soul')}
            className="flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer hover:brightness-115"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--accent-primary)',
            }}
          >
            <SoulIcon className="w-3.5 h-3.5" />
            SOUL
          </button>
          <button
            type="button"
            onClick={() => onJumpToTab('memory')}
            className="flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer hover:brightness-115"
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
            onClick={onEditAgent}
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
        onScroll={(e) => {
          const el = e.currentTarget;
          const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
          const nearBottom = distFromBottom < 120;
          isNearBottomRef.current = nearBottom;
          setShowJumpToLatest(!nearBottom && el.scrollHeight > el.clientHeight + 200);
        }}
        className={`relative flex-1 overflow-y-auto px-4 sm:px-6 pt-5 pb-6 ${
          hasBackground && chatReadabilityShield ? 'backdrop-blur-md' : ''
        }`}
        style={
          hasBackground && chatReadabilityShield
            ? { backgroundColor: 'var(--chat-shield-bg)' }
            : undefined
        }
      >
      <div className="cc-chat-feed flex flex-col space-y-5 max-w-3xl mx-auto">
        {messages.length === 0 && !streaming && (
          <div className="flex flex-col items-center justify-center text-center max-w-xl mx-auto py-14 sm:py-20 space-y-5">
            <AgentAvatarIcon icon={agent.icon} status={agent.status} size={56} showBadge />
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
                    <span className={`w-1.5 h-1.5 rounded-full ${providerOnline ? 'pip-executing' : 'pip-offline'}`} />
                    {modelLabel}
                  </span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full pt-2">
              {[
                { label: 'Summarize current workspace', prompt: 'Inspect my workspace files and summarize what is here and any next steps.' },
                { label: 'Plan a multi-step task', prompt: 'Help me break down a project goal into a clear, actionable plan with verification steps.' },
                { label: 'Check connected tools', prompt: 'Which tools, browser profiles, and shared tables do you currently have access to?' },
                { label: 'Review SOUL & memory', prompt: 'Briefly review your active SOUL.md, AGENTS.md, and pinned memory facts.' },
              ].map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => {
                    setDraft(s.prompt);
                    composerInputRef.current?.focus();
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

        {messages.map((msg) => {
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

          const isUser = msg.senderType === 'user';
          const isSystem = msg.senderType === 'system';
          const isError = Boolean(msg.metadata?.error);
          const handoff = msg.metadata?.handoff as HandoffPacket | undefined;
          const attachments = Array.isArray(msg.metadata?.attachments)
            ? (msg.metadata.attachments as MessageAttachmentRecord[])
            : [];
          const imageAttachments = attachments.filter((a) => a.kind === 'image');
          const fileAttachments = attachments.filter((a) => a.kind === 'file');
          const senderObj = msg.senderAgentId ? agents.find((a) => a.id === msg.senderAgentId) : null;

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
                    <AgentAvatarIcon icon={senderObj?.icon ?? agent.icon} status="idle" size={20} />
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
                          setDraft(msg.contentMd ?? '');
                          const existingAtts = Array.isArray(msg.metadata?.attachments)
                            ? (msg.metadata.attachments as MessageAttachmentRecord[])
                            : [];
                          if (existingAtts.length > 0) {
                            setPendingItems(
                              existingAtts.map((att) => ({
                                localId: `reuse-${att.id}-${Date.now()}`,
                                kind: att.kind,
                                filename: att.filename,
                                mimeType: att.mimeType,
                                sizeBytes: att.sizeBytes,
                                previewUrl:
                                  att.kind === 'image'
                                    ? `/api/attachments/${encodeURIComponent(att.id)}/content`
                                    : undefined,
                                status: 'ready',
                                uploaded: att,
                              })),
                            );
                          }
                          composerInputRef.current?.focus();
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
                        src={`/api/attachments/${encodeURIComponent(img.id)}/content`}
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
                          href={`/api/attachments/${encodeURIComponent(file.id)}/content?download=1`}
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
                    modelUsed={msg.modelUsed}
                    steps={boxSteps}
                    summary={activitySummary}
                    verboseMode={verboseMode}
                  />
                );
              })()}

              {msg.contentMd.trim() && (
                <div className="markdown-body">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
                    {msg.contentMd}
                  </ReactMarkdown>
                </div>
              )}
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

        {streaming && (
          <div className="px-1 py-1">
            <div className="flex items-center justify-between gap-2 mb-2 text-[11px]">
              <span className="flex items-center gap-2 font-medium" style={{ color: 'var(--text-primary)' }}>
                <AgentAvatarIcon icon={agent.icon} status="executing" size={20} />
                <span>{agent.name}</span>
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
            {streaming.text && (
              <div className="markdown-body">
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
                  {streaming.text}
                </ReactMarkdown>
              </div>
            )}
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
                onClick={onEditAgent}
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

        {/* Active Teach a Task Recording Status Bar */}
        {activeTeachRecording && (
          <div
            className="px-3 py-2 border control-radius flex flex-wrap items-center justify-between gap-2 text-xs"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              borderColor: 'var(--status-danger)',
            }}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <span className="w-2.5 h-2.5 rounded-full pip-awaiting shrink-0" />
              <span className="font-mono-tech text-[10.5px] font-semibold shrink-0" style={{ color: 'var(--status-danger-text)' }}>
                RECORDING:
              </span>
              <input
                value={teachNameDraft}
                onChange={(e) => setTeachNameDraft(e.target.value)}
                aria-label="Workflow recording name"
                className="min-w-[120px] flex-1 max-w-[220px] px-1.5 py-0.5 border font-mono-tech text-[10.5px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <span
                className="px-1.5 py-0.5 border font-mono-tech text-[10px] shrink-0"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              >
                {activeTeachRecording.steps.length} step{activeTeachRecording.steps.length === 1 ? '' : 's'}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={teachBusy}
                onClick={() => {
                  setTeachBusy(true);
                  void onStopTeach(activeTeachRecording.id, teachNameDraft.trim() || activeTeachRecording.name)
                    .catch((err) => setAttachError(err instanceof Error ? err.message : String(err)))
                    .finally(() => setTeachBusy(false));
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--accent-bg-strong)',
                  borderColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary)',
                }}
              >
                <Square className="w-2.5 h-2.5 fill-current" />
                STOP &amp; DRAFT SKILL/ROUTINE
              </button>
              <button
                type="button"
                disabled={teachBusy}
                onClick={() => {
                  setTeachBusy(true);
                  void onCancelTeach(activeTeachRecording.id)
                    .catch((err) => setAttachError(err instanceof Error ? err.message : String(err)))
                    .finally(() => setTeachBusy(false));
                }}
                className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                style={{
                  borderColor: 'var(--status-danger)',
                  color: 'var(--status-danger-text)',
                }}
              >
                CANCEL
              </button>
            </div>
          </div>
        )}

        {/* Validation / Upload Error Notice */}
        {attachError && (
          <div
            className="px-3 py-1.5 border control-radius flex items-center justify-between gap-2 text-[11px]"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              borderColor: 'var(--status-danger)',
              color: 'var(--status-danger-text)',
            }}
          >
            <span>{attachError}</span>
            <button
              type="button"
              onClick={() => setAttachError(null)}
              aria-label="Dismiss attachment error"
              className="p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Non-Blocking Non-Vision Model Notice */}
        {showNonVisionNotice && (
          <div
            className="px-3 py-1.5 border control-radius flex items-center gap-2 text-[11px]"
            style={{
              backgroundColor: 'var(--accent-bg)',
              borderColor: 'var(--border-default)',
              color: 'var(--accent-primary)',
            }}
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>
              <strong>{provider?.name}</strong> is not marked vision-capable. Attached images will still be saved in this agent&apos;s workspace and passed by path.
            </span>
          </div>
        )}

        {/* Pending Attachments Tray */}
        {pendingItems.length > 0 && (
          <div className="flex flex-wrap items-center gap-2" data-testid="pending-attachments-tray">
            {pendingItems.map((item) =>
              item.kind === 'image' ? (
                <div
                  key={item.localId}
                  title={`${item.filename} (${formatBytes(item.sizeBytes)})`}
                  className="relative w-14 h-14 border control-radius overflow-hidden shrink-0 bg-black/30"
                  style={{
                    borderColor:
                      item.status === 'error'
                        ? 'var(--status-danger)'
                        : item.status === 'uploading'
                          ? 'var(--accent-primary)'
                          : 'var(--border-default)',
                  }}
                >
                  {item.previewUrl && (
                    <img
                      src={item.previewUrl}
                      alt={item.filename}
                      className={`w-full h-full object-cover ${item.status === 'uploading' ? 'opacity-50' : ''}`}
                    />
                  )}
                  {item.status === 'uploading' && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40">
                      <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent-primary)' }} />
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => removePendingItem(item.localId)}
                    aria-label={`Remove ${item.filename}`}
                    title={`Remove ${item.filename}`}
                    className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/80 flex items-center justify-center cursor-pointer"
                    style={{ color: '#fff' }}
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ) : (
                <div
                  key={item.localId}
                  className="inline-flex items-center gap-2 px-2.5 py-1.5 border control-radius max-w-[260px]"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor:
                      item.status === 'error'
                        ? 'var(--status-danger)'
                        : item.status === 'uploading'
                          ? 'var(--accent-primary)'
                          : 'var(--border-default)',
                  }}
                >
                  {item.status === 'uploading' ? (
                    <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" style={{ color: 'var(--accent-primary)' }} />
                  ) : (
                    <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }} title={item.filename}>
                      {item.filename}
                    </div>
                    <div className="font-mono-tech text-[9.5px]" style={{ color: item.status === 'error' ? 'var(--status-danger-text)' : 'var(--text-muted)' }}>
                      {item.status === 'error' ? 'Upload failed' : formatBytes(item.sizeBytes)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => removePendingItem(item.localId)}
                    aria-label={`Remove ${item.filename}`}
                    className="p-0.5 cursor-pointer shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ),
            )}
          </div>
        )}

        {/* Pending Queue Tray (#19) */}
        {queuedMessages.length > 0 && (
          <div
            data-testid="pending-queue-tray"
            className="p-2 border control-radius space-y-1.5"
            style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center justify-between gap-2 font-mono-tech text-[9.5px]">
              <span style={{ color: 'var(--accent-primary)' }}>
                PENDING QUEUE ({queuedMessages.length})
              </span>
              <span style={{ color: 'var(--text-muted)' }}>
                STEER injects before next tool step, or runs next with priority on native-loop providers
              </span>
            </div>
            <div className="space-y-1 max-h-36 overflow-y-auto">
              {queuedMessages.map((q, idx) => {
                const isEditing = editingQueueId === q.id;
                const isSteer = q.mode === 'steer';
                return (
                  <div
                    key={q.id}
                    className="flex items-center gap-2 px-2 py-1.5 border control-radius text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: isSteer ? '#f59e0b' : 'var(--border-subtle)',
                    }}
                  >
                    <span
                      className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 border font-mono-tech text-[8.5px] font-semibold uppercase"
                      style={{
                        borderColor: isSteer ? '#f59e0b' : 'var(--border-subtle)',
                        color: isSteer ? '#fbbf24' : 'var(--text-muted)',
                      }}
                    >
                      {isSteer ? <Zap className="w-2.5 h-2.5" /> : <Clock className="w-2.5 h-2.5" />}
                      {isSteer ? 'STEER' : 'QUEUE'}
                    </span>
                    {isEditing ? (
                      <input
                        value={editingQueueDraft}
                        onChange={(e) => setEditingQueueDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && editingQueueDraft.trim()) {
                            void onUpdateQueuedMessage?.(q.id, { content: editingQueueDraft.trim() });
                            setEditingQueueId(null);
                          } else if (e.key === 'Escape') {
                            setEditingQueueId(null);
                          }
                        }}
                        className="flex-1 min-w-0 px-1.5 py-0.5 border bg-transparent outline-none text-[11px]"
                        style={{ borderColor: 'var(--accent-primary)', color: 'var(--text-primary)' }}
                        autoFocus
                      />
                    ) : (
                      <span className="flex-1 min-w-0 truncate" style={{ color: 'var(--text-primary)' }}>
                        {q.content}
                      </span>
                    )}
                    <div className="shrink-0 flex items-center gap-0.5">
                      {isEditing ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (editingQueueDraft.trim()) {
                              void onUpdateQueuedMessage?.(q.id, { content: editingQueueDraft.trim() });
                            }
                            setEditingQueueId(null);
                          }}
                          className="p-1 cursor-pointer"
                          style={{ color: 'var(--status-success)' }}
                          title="Save edit"
                        >
                          <Check className="w-3 h-3" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingQueueId(q.id);
                            setEditingQueueDraft(q.content);
                          }}
                          className="p-1 cursor-pointer"
                          style={{ color: 'var(--text-muted)' }}
                          title="Edit queued message"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                      )}
                      {onUpdateQueuedMessage && (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => void onUpdateQueuedMessage(q.id, { direction: 'up' })}
                            className="p-1 cursor-pointer disabled:opacity-30"
                            style={{ color: 'var(--text-muted)' }}
                            title="Move up"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === queuedMessages.length - 1}
                            onClick={() => void onUpdateQueuedMessage(q.id, { direction: 'down' })}
                            className="p-1 cursor-pointer disabled:opacity-30"
                            style={{ color: 'var(--text-muted)' }}
                            title="Move down"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void onUpdateQueuedMessage(q.id, { mode: isSteer ? 'queue' : 'steer' })
                            }
                            className="px-1.5 py-0.5 border font-mono-tech text-[8.5px] cursor-pointer"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              color: isSteer ? 'var(--text-muted)' : '#fbbf24',
                            }}
                            title={isSteer ? 'Demote to queue' : 'Promote to mid-run steer'}
                          >
                            {isSteer ? 'Demote' : 'Steer'}
                          </button>
                        </>
                      )}
                      {onRemoveQueuedMessage && (
                        <button
                          type="button"
                          onClick={() => void onRemoveQueuedMessage(q.id)}
                          className="p-1 cursor-pointer"
                          style={{ color: 'var(--status-danger)' }}
                          title="Remove from queue"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Floating Composer Card */}
        <div
          className="rounded-2xl border p-2.5 transition-all focus-within:border-[var(--border-focus)]"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            boxShadow: 'var(--shadow-composer)',
          }}
        >
        <div className="flex items-end gap-2">
          <ComposerActionMenu
            disabled={teachBusy}
            onInsertImage={() => imageInputRef.current?.click()}
            onInsertFile={() => fileInputRef.current?.click()}
            onTeachTask={handleStartTeachClick}
          />
          <textarea
            ref={composerInputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={handlePaste}
            spellCheck={spellCheckEnabled}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                void handleSubmit(turnActive ? 'queue' : undefined);
              } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void handleSubmit(turnActive ? 'steer' : undefined);
              }
            }}
            rows={1}
            placeholder={
              turnActive
                ? `${agent.name} is working… Enter to queue, Ctrl+Enter to steer`
                : `Message ${agent.name}…`
            }
            className="flex-1 min-w-0 min-h-[44px] max-h-[200px] bg-transparent resize-none outline-none text-[14px] leading-relaxed px-1.5 py-2"
            style={{ color: 'var(--text-primary)', boxShadow: 'none' }}
          />
          {turnActive && draft.trim().length === 0 && pendingItems.length === 0 && activeJob ? (
            <button
              type="button"
              onClick={() => onCancelJob(activeJob.id)}
              className="shrink-0 h-8 flex items-center gap-1.5 px-3 rounded-lg border text-[12px] font-medium cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'rgba(244,63,94,0.4)',
                color: 'var(--status-danger-text)',
              }}
            >
              <Square className="w-3 h-3 fill-current" />
              Stop
            </button>
          ) : turnActive && onQueueOrSteer ? (
            <div className="shrink-0 flex items-center gap-1.5">
              {activeJob && (
                <button
                  type="button"
                  onClick={() => onCancelJob(activeJob.id)}
                  className="w-8 h-8 flex items-center justify-center rounded-lg border cursor-pointer hover:brightness-110"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    borderColor: 'rgba(244,63,94,0.4)',
                    color: 'var(--status-danger-text)',
                  }}
                  title="Stop current run"
                >
                  <Square className="w-3 h-3 fill-current" />
                </button>
              )}
              <button
                type="button"
                data-testid="composer-queue-btn"
                onClick={() => void handleSubmit('queue')}
                disabled={!canSend}
                className="h-8 flex items-center gap-1 px-2.5 rounded-lg border text-[12px] font-medium cursor-pointer disabled:opacity-40 hover:brightness-110"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  borderColor: 'var(--border-focus)',
                  color: 'var(--accent-primary)',
                }}
                title="Queue message to run after the current turn completes"
              >
                <Clock className="w-3 h-3" />
                Queue
              </button>
              <button
                type="button"
                data-testid="composer-steer-btn"
                onClick={() => void handleSubmit('steer')}
                disabled={!canSend}
                className="h-8 flex items-center gap-1 px-2.5 rounded-lg border text-[12px] font-medium cursor-pointer disabled:opacity-40 hover:brightness-110"
                style={{
                  backgroundColor: 'var(--status-warning-bg)',
                  borderColor: 'var(--status-warning-border)',
                  color: 'var(--status-warning-text)',
                }}
                title="Inject before next tool step, or run next with priority on native-loop providers"
              >
                <Zap className="w-3 h-3" />
                Steer
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={!canSend}
              className="shrink-0 h-8 flex items-center gap-1.5 px-3.5 rounded-lg text-[12.5px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed hover:brightness-110 transition-all"
              style={{
                backgroundColor: canSend ? 'var(--accent-primary)' : 'var(--bg-panel)',
                color: canSend ? '#090a0d' : 'var(--text-muted)',
              }}
            >
              {hasUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              Send
            </button>
          )}
        </div>
        </div>

        {/* Subtle Composer Footer: Verbose Mode + Per-Agent Approval Mode on Right Side */}
        {agent && (onSetAgentApprovalMode || onToggleVerboseMode) && (
          <div
            data-testid="composer-footer-bar"
            className="flex items-center justify-between gap-2 pt-0.5 px-1"
          >
            <span className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              Enter to send · Shift+Enter for newline
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {onToggleVerboseMode && (
                <button
                  type="button"
                  data-testid="verbose-mode-toggle"
                  aria-pressed={verboseMode}
                  onClick={onToggleVerboseMode}
                  className="inline-flex items-center gap-1 px-2 py-0.5 border rounded-md text-[11px] font-medium cursor-pointer cc-hover-surface"
                  style={{
                    backgroundColor: verboseMode ? 'var(--accent-bg)' : 'transparent',
                    borderColor: verboseMode ? 'var(--border-focus)' : 'var(--border-subtle)',
                    color: verboseMode ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                  title="Verbose Mode auto-expands live activity and shows raw reasoning, tool args, outputs, and verdicts"
                >
                  {verboseMode ? 'Verbose: On' : 'Verbose: Off'}
                </button>
              )}
              {onSetAgentApprovalMode && (
                <ApprovalModeSwitcher
                  agentId={agent.id}
                  agentName={agent.name}
                  mode={agent.approvalMode ?? 'inherit_global'}
                  globalDefault={globalDefaultApprovalMode}
                  deploymentProfile={agent.deploymentProfile ?? 'personal'}
                  onChange={onSetAgentApprovalMode}
                />
              )}
            </div>
          </div>
        )}
      </div>
      </div>

      <AttachmentPreviewModal
        attachment={previewAttachment}
        onClose={() => setPreviewAttachment(null)}
      />
    </main>
  );
}
