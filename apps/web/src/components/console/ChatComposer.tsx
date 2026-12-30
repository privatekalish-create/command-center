import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import type {
  AgentApprovalMode,
  AgentRecord,
  EffectiveApprovalMode,
  JobRecord,
  MessageAttachmentRecord,
  ProviderRecord,
  QueuedMessageMode,
  QueuedMessageRecord,
  TeachRecordingRecord,
  VoiceSettings,
  VoiceStatus,
} from '@command-center/shared';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Camera,
  Check,
  Clock,
  FileText,
  FolderPlus,
  Globe,
  Loader2,
  Monitor,
  Pencil,
  RotateCcw,
  Send,
  Square,
  X,
  Zap,
} from 'lucide-react';
import { api, buildAuthenticatedAssetUrl } from '../../lib/api.js';
import { optimizeBase64Image, optimizeImage } from '../../lib/imageOptimizer.js';
import { captureNativePhoto, isCapacitorNative, triggerHaptic } from '../../lib/mobileBridge.js';
import { ApprovalModeSwitcher } from './ApprovalModeSwitcher.js';
import type { ApprovalStrictnessFlags } from './ApprovalPolicyMatrixPanel.js';
import { ComposerActionMenu } from './ComposerActionMenu.js';
import { VoiceDictationPane } from './VoiceDictationPane.js';
import { WebcamCaptureModal } from './WebcamCaptureModal.js';

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 10;

export interface PendingUploadPayload {
  filename: string;
  mimeType: string;
  dataBase64: string;
  sizeBytes: number;
  kind: 'image' | 'file';
}

export interface PendingAttachmentItem {
  localId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'image' | 'file';
  previewUrl?: string;
  status: 'uploading' | 'ready' | 'error';
  progress: number;
  uploaded?: MessageAttachmentRecord;
  error?: string;
  retryPayload?: PendingUploadPayload;
}

interface WorkspacePhotoUpload {
  localId: string;
  filename: string;
  targetPath: string;
  mimeType: string;
  sizeBytes: number;
  previewUrl?: string;
  status: 'uploading' | 'saved' | 'error';
  progress: number;
  error?: string;
  retryPayload?: {
    filename: string;
    targetPath: string;
    mimeType: string;
    dataBase64: string;
    sizeBytes: number;
  };
}

export interface ChatComposerHandle {
  loadDraft: (text: string, existingAttachments?: MessageAttachmentRecord[]) => void;
  focus: () => void;
  setError: (msg: string | null) => void;
  triggerFiles: (files: FileList | File[]) => void;
}

function inferMimeType(file: File): string {
  if (file.type && file.type.trim()) return file.type.toLowerCase();
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    pdf: 'application/pdf',
    txt: 'text/plain',
    md: 'text/markdown',
    markdown: 'text/markdown',
    csv: 'text/csv',
    tsv: 'text/tab-separated-values',
    json: 'application/json',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  return map[ext] || 'text/plain';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function sanitizePhotoFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || `photo-${Date.now()}.jpg`;
}

function formatCameraError(err: unknown, source: 'camera' | 'photos'): { message: string; isCancelled: boolean } {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();
  if (
    lower.includes('cancel') ||
    lower.includes('no image picked') ||
    lower.includes('user dismissed')
  ) {
    return { message: '', isCancelled: true };
  }
  if (
    lower.includes('permission') ||
    lower.includes('denied') ||
    lower.includes('notallowederror') ||
    lower.includes('not authorized') ||
    lower.includes('access to camera') ||
    lower.includes('access to photos')
  ) {
    const label = source === 'camera' ? 'Camera' : 'Photo library';
    const perm = source === 'camera' ? 'Camera' : 'Photos and videos';
    return {
      message: `${label} permission denied. Allow ${perm} access for Command Center in Android Settings → Apps → Command Center → Permissions, or pick a file manually.`,
      isCancelled: false,
    };
  }
  return {
    message: raw || `Could not open ${source === 'camera' ? 'camera' : 'photo library'}.`,
    isCancelled: false,
  };
}

interface ChatComposerProps {
  agent: AgentRecord;
  agentEnvironmentMode?: 'native' | 'isolated_desktop';
  activeChannelId: string | null;
  provider: ProviderRecord | null;
  activeJob: JobRecord | null;
  turnActive: boolean;
  sending: boolean;
  spellCheckEnabled: boolean;
  activeTeachRecording: TeachRecordingRecord | null;
  queuedMessages: QueuedMessageRecord[];
  globalDefaultApprovalMode: EffectiveApprovalMode;
  approvalStrictness?: ApprovalStrictnessFlags;
  verboseMode: boolean;
  onSendMessage: (content: string, attachmentIds?: string[]) => Promise<void>;
  onQueueOrSteer?: (content: string, attachmentIds: string[], mode: QueuedMessageMode) => Promise<void>;
  onUpdateQueuedMessage?: (
    queuedId: string,
    patch: { content?: string; mode?: QueuedMessageMode; direction?: 'up' | 'down' },
  ) => Promise<void>;
  onRemoveQueuedMessage?: (queuedId: string) => Promise<void>;
  onCancelJob: (jobId: string) => void;
  onStartTeach: (target?: 'browser' | 'desktop_vm') => Promise<void>;
  onStopTeach: (recordingId: string, name?: string) => Promise<void>;
  onCancelTeach: (recordingId: string) => Promise<void>;
  onToggleVerboseMode?: () => void;
  onSetAgentApprovalMode?: (agentId: string, mode: AgentApprovalMode) => Promise<void>;
  onOpenImagePicker: () => void;
  onOpenFilePicker: () => void;
  onUserSubmitScroll: () => void;
}

export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer(
  {
    agent,
    agentEnvironmentMode,
    activeChannelId,
    provider,
    activeJob,
    turnActive,
    sending,
    spellCheckEnabled,
    activeTeachRecording,
    queuedMessages,
    globalDefaultApprovalMode,
    approvalStrictness,
    verboseMode,
    onSendMessage,
    onQueueOrSteer,
    onUpdateQueuedMessage,
    onRemoveQueuedMessage,
    onCancelJob,
    onStartTeach,
    onStopTeach,
    onCancelTeach,
    onToggleVerboseMode,
    onSetAgentApprovalMode,
    onOpenImagePicker,
    onOpenFilePicker,
    onUserSubmitScroll,
  },
  ref,
) {
  const [draft, setDraft] = useState('');
  const [pendingItems, setPendingItems] = useState<PendingAttachmentItem[]>([]);
  const [workspaceUploads, setWorkspaceUploads] = useState<WorkspacePhotoUpload[]>([]);
  const [keepOriginal, setKeepOriginal] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const [webcamModalOpen, setWebcamModalOpen] = useState(false);
  const [teachChoiceOpen, setTeachChoiceOpen] = useState(false);
  const [teachNameDraft, setTeachNameDraft] = useState('');
  const [teachBusy, setTeachBusy] = useState(false);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueDraft, setEditingQueueDraft] = useState('');
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | null>(null);
  const [voiceSettings, setVoiceSettings] = useState<Partial<VoiceSettings>>(() => {
    try {
      const tts = localStorage.getItem('cc_voice_tts_enabled');
      return { ttsEnabled: tts === '1' };
    } catch {
      return { ttsEnabled: false };
    }
  });
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const workspacePhotoInputRef = useRef<HTMLInputElement>(null);
  const teachChoiceRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<PendingAttachmentItem[]>([]);
  const workspaceUploadsRef = useRef<WorkspacePhotoUpload[]>([]);
  const uploadControlRef = useRef<Map<string, { canceled: boolean; timer: number | null }>>(new Map());
  const resizeRafRef = useRef<number | null>(null);

  pendingRef.current = pendingItems;
  workspaceUploadsRef.current = workspaceUploads;

  const clearUploadControl = (localId: string) => {
    const ctrl = uploadControlRef.current.get(localId);
    if (ctrl) {
      if (ctrl.timer !== null) window.clearInterval(ctrl.timer);
      uploadControlRef.current.delete(localId);
    }
  };

  const beginUploadControl = (localId: string, onProgress: (pct: number) => void, initialPct = 30) => {
    clearUploadControl(localId);
    let current = initialPct;
    const ctrl: { canceled: boolean; timer: number | null } = {
      canceled: false,
      timer: window.setInterval(() => {
        if (ctrl.canceled) return;
        current = current < 75 ? current + 8 : current < 92 ? current + 2 : current;
        onProgress(Math.min(92, current));
      }, 220),
    };
    uploadControlRef.current.set(localId, ctrl);
    return ctrl;
  };

  const performAttachmentUpload = async (
    localId: string,
    payload: PendingUploadPayload,
    targetAgentId: string,
    targetChannelId: string,
  ) => {
    const ctrl = beginUploadControl(localId, (pct) => {
      setPendingItems((prev) =>
        prev.map((item) =>
          item.localId === localId && item.status === 'uploading'
            ? { ...item, progress: pct }
            : item,
        ),
      );
    });

    try {
      const uploaded = await api.uploadAttachment({
        agentId: targetAgentId,
        channelId: targetChannelId,
        filename: payload.filename,
        mimeType: payload.mimeType,
        dataBase64: payload.dataBase64,
      });
      if (ctrl.canceled) {
        void api.deleteAttachment(uploaded.id).catch(() => {});
        return;
      }
      clearUploadControl(localId);
      setPendingItems((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? { ...item, status: 'ready', progress: 100, uploaded, error: undefined }
            : item,
        ),
      );
    } catch (err) {
      if (ctrl.canceled) return;
      clearUploadControl(localId);
      const msg = err instanceof Error ? err.message : String(err);
      setPendingItems((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? { ...item, status: 'error', error: msg, retryPayload: payload }
            : item,
        ),
      );
      setAttachError(msg);
    }
  };

  const enqueueOptimizedImage = async (
    dataBase64: string,
    mimeType: string,
    filename: string,
    blobForPreview?: Blob,
  ) => {
    if (!activeChannelId) return;
    setAttachError(null);
    const remainingSlots = MAX_ATTACHMENTS - pendingRef.current.length;
    if (remainingSlots <= 0) {
      setAttachError(`You can attach up to ${MAX_ATTACHMENTS} items per message.`);
      return;
    }

    const normalizedMime = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType || 'image/jpeg';
    const approxBytes = blobForPreview ? blobForPreview.size : Math.floor((dataBase64.length * 3) / 4);
    if (approxBytes > MAX_IMAGE_BYTES) {
      setAttachError(
        `"${filename}" (${formatBytes(approxBytes)}) exceeds the 10 MB image limit${keepOriginal ? '. Turn off "Keep Original" to compress it automatically.' : '.'}`,
      );
      return;
    }

    const localId = `p-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const previewUrl = blobForPreview
      ? URL.createObjectURL(blobForPreview)
      : `data:${normalizedMime};base64,${dataBase64}`;
    const payload: PendingUploadPayload = {
      filename,
      mimeType: normalizedMime,
      dataBase64,
      sizeBytes: approxBytes,
      kind: 'image',
    };

    setPendingItems((prev) => [
      ...prev,
      {
        localId,
        filename,
        mimeType: normalizedMime,
        sizeBytes: approxBytes,
        kind: 'image',
        previewUrl,
        status: 'uploading',
        progress: 25,
        retryPayload: payload,
      },
    ]);

    void performAttachmentUpload(localId, payload, agent.id, activeChannelId);
  };

  const performWorkspacePhotoUpload = async (
    localId: string,
    payload: NonNullable<WorkspacePhotoUpload['retryPayload']>,
    targetAgentId: string,
  ) => {
    const ctrl = beginUploadControl(localId, (pct) => {
      setWorkspaceUploads((prev) =>
        prev.map((item) =>
          item.localId === localId && item.status === 'uploading'
            ? { ...item, progress: pct }
            : item,
        ),
      );
    });

    try {
      await api.uploadEnvFile(targetAgentId, {
        scope: 'agent_workspace',
        path: payload.targetPath,
        dataBase64: payload.dataBase64,
      });
      if (ctrl.canceled) return;
      clearUploadControl(localId);
      setWorkspaceUploads((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? { ...item, status: 'saved', progress: 100, error: undefined }
            : item,
        ),
      );
      setWorkspaceNotice(`Saved image to agent workspace: ${payload.targetPath}`);
    } catch (err) {
      if (ctrl.canceled) return;
      clearUploadControl(localId);
      const msg = err instanceof Error ? err.message : String(err);
      setWorkspaceUploads((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? { ...item, status: 'error', error: msg, retryPayload: payload }
            : item,
        ),
      );
      setAttachError(msg);
    }
  };

  const enqueueWorkspacePhoto = async (
    dataBase64: string,
    mimeType: string,
    filename: string,
    blobForPreview?: Blob,
  ) => {
    setAttachError(null);
    const safeName = sanitizePhotoFilename(filename);
    const targetPath = `photos/${safeName}`;
    const sizeBytes = blobForPreview ? blobForPreview.size : Math.floor((dataBase64.length * 3) / 4);
    const localId = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const previewUrl = blobForPreview
      ? URL.createObjectURL(blobForPreview)
      : `data:${mimeType};base64,${dataBase64}`;
    const payload = {
      filename: safeName,
      targetPath,
      mimeType,
      dataBase64,
      sizeBytes,
    };
    setWorkspaceUploads((prev) => [
      ...prev,
      {
        localId,
        filename: safeName,
        targetPath,
        mimeType,
        sizeBytes,
        previewUrl,
        status: 'uploading',
        progress: 25,
        retryPayload: payload,
      },
    ]);
    void performWorkspacePhotoUpload(localId, payload, agent.id);
  };

  const handlePhotoCaptureOrPick = async (source: 'camera' | 'photos', target: 'attachment' | 'workspace') => {
    setAttachError(null);
    if (source === 'camera') {
      void triggerHaptic('light');
    }
    if (isCapacitorNative()) {
      try {
        const captured = await captureNativePhoto(source);
        if (!captured) return;
        const optimized = await optimizeBase64Image(
          captured.dataBase64,
          captured.mimeType,
          captured.filename,
          { keepOriginal },
        );
        if (target === 'workspace') {
          await enqueueWorkspacePhoto(optimized.dataBase64, optimized.mimeType, optimized.filename, optimized.blob);
        } else {
          await enqueueOptimizedImage(optimized.dataBase64, optimized.mimeType, optimized.filename, optimized.blob);
        }
      } catch (err) {
        const parsed = formatCameraError(err, source);
        if (!parsed.isCancelled) {
          setAttachError(parsed.message);
        }
      }
      return;
    }

    if (!isCapacitorNative()) {
      if (source === 'camera') {
        setWebcamModalOpen(true);
      } else if (target === 'workspace') {
        workspacePhotoInputRef.current?.click();
      } else {
        onOpenImagePicker();
      }
      return;
    }
  };

  const enqueueFiles = async (files: FileList | File[], target: 'attachment' | 'workspace' = 'attachment') => {
    const arr = Array.from(files);
    if (arr.length === 0) return;
    if (target === 'attachment' && !activeChannelId) return;
    setAttachError(null);

    if (target === 'attachment') {
      const remainingSlots = MAX_ATTACHMENTS - pendingRef.current.length;
      if (remainingSlots <= 0) {
        setAttachError(`You can attach up to ${MAX_ATTACHMENTS} items per message.`);
        return;
      }
      if (arr.length > remainingSlots) {
        setAttachError(`Only the first ${remainingSlots} item(s) were added (max ${MAX_ATTACHMENTS} per message).`);
      }
      arr.splice(remainingSlots);
    }

    for (const file of arr) {
      const mimeType = inferMimeType(file);
      const isImage = ALLOWED_IMAGE_MIMES.has(mimeType) || mimeType.startsWith('image/');
      if (file.size === 0) {
        setAttachError(`"${file.name}" is empty and was skipped.`);
        continue;
      }

      if (isImage) {
        const fallbackName = file.name || `photo-${Date.now()}.jpg`;
        try {
          const optimized = await optimizeImage(file, {
            filename: fallbackName,
            mimeType,
            keepOriginal,
          });
          if (target === 'workspace') {
            await enqueueWorkspacePhoto(optimized.dataBase64, optimized.mimeType, optimized.filename, optimized.blob);
          } else {
            await enqueueOptimizedImage(optimized.dataBase64, optimized.mimeType, optimized.filename, optimized.blob);
          }
        } catch (err) {
          setAttachError(err instanceof Error ? err.message : `Failed to process "${fallbackName}".`);
        }
        continue;
      }

      if (target === 'workspace') {
        setAttachError(`"${file.name}" is not an image file.`);
        continue;
      }

      if (file.size > MAX_FILE_BYTES) {
        setAttachError(
          `"${file.name}" (${formatBytes(file.size)}) exceeds the 20 MB file limit.`,
        );
        continue;
      }

      const localId = `p-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const filename = file.name || 'attachment';
      setPendingItems((prev) => [
        ...prev,
        {
          localId,
          filename,
          mimeType,
          sizeBytes: file.size,
          kind: 'file',
          status: 'uploading',
          progress: 15,
        },
      ]);

      void (async () => {
        try {
          const dataBase64 = await fileToBase64(file);
          const payload: PendingUploadPayload = {
            filename,
            mimeType,
            dataBase64,
            sizeBytes: file.size,
            kind: 'file',
          };
          setPendingItems((prev) =>
            prev.map((item) =>
              item.localId === localId ? { ...item, retryPayload: payload, progress: 30 } : item,
            ),
          );
          await performAttachmentUpload(localId, payload, agent.id, activeChannelId!);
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

  useImperativeHandle(ref, () => ({
    loadDraft: (text, existingAttachments) => {
      setDraft(text);
      if (existingAttachments && existingAttachments.length > 0) {
        setPendingItems(
          existingAttachments.map((att) => ({
            localId: `re-${att.id}-${Math.random().toString(36).slice(2, 6)}`,
            filename: att.filename,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
            kind: att.kind,
            previewUrl:
              att.kind === 'image'
                ? buildAuthenticatedAssetUrl(`/api/attachments/${encodeURIComponent(att.id)}/content`)
                : undefined,
            status: 'ready',
            progress: 100,
            uploaded: att,
          })),
        );
      }
      composerInputRef.current?.focus();
    },
    focus: () => composerInputRef.current?.focus(),
    setError: (msg) => setAttachError(msg),
    triggerFiles: (files) => {
      void enqueueFiles(files, 'attachment');
    },
  }));

  // Schedule textarea height adjustment in requestAnimationFrame to prevent synchronous per-keystroke reflow
  useEffect(() => {
    if (resizeRafRef.current !== null) cancelAnimationFrame(resizeRafRef.current);
    resizeRafRef.current = requestAnimationFrame(() => {
      const el = composerInputRef.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${Math.min(200, Math.max(44, el.scrollHeight))}px`;
      resizeRafRef.current = null;
    });
    return () => {
      if (resizeRafRef.current !== null) {
        cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
    };
  }, [draft, activeChannelId]);

  useEffect(() => {
    if (activeTeachRecording) {
      setTeachNameDraft(activeTeachRecording.name);
    }
  }, [activeTeachRecording?.id]);

  useEffect(() => {
    void api
      .getVoiceStatus()
      .then((st) => setVoiceStatus(st))
      .catch(() => {
        // Voice status is optional; browser dictation still works offline.
      });
  }, []);

  const handleVoiceInsert = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setDraft((prev) => (prev.trim() ? `${prev.trimEnd()} ${clean}` : clean));
    composerInputRef.current?.focus();
  };

  const handleVoiceSend = (text: string) => {
    const clean = text.trim();
    if (!clean || sending) return;
    onUserSubmitScroll();
    if (turnActive && onQueueOrSteer) {
      void onQueueOrSteer(clean, [], 'queue').catch((err) => {
        setAttachError(err instanceof Error ? err.message : String(err));
      });
    } else {
      void onSendMessage(clean, []).catch((err) => {
        setAttachError(err instanceof Error ? err.message : String(err));
      });
    }
  };

  useEffect(() => {
    for (const ctrl of uploadControlRef.current.values()) {
      ctrl.canceled = true;
      if (ctrl.timer !== null) window.clearInterval(ctrl.timer);
    }
    uploadControlRef.current.clear();
    for (const item of pendingRef.current) {
      if (item.previewUrl && item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl);
    }
    for (const item of workspaceUploadsRef.current) {
      if (item.previewUrl && item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl);
    }
    setPendingItems([]);
    setWorkspaceUploads([]);
    setAttachError(null);
    setWorkspaceNotice(null);
    setWebcamModalOpen(false);
    setTeachChoiceOpen(false);
  }, [activeChannelId]);

  useEffect(() => {
    if (!teachChoiceOpen) return;
    const onMouseDown = (ev: MouseEvent) => {
      if (teachChoiceRef.current && !teachChoiceRef.current.contains(ev.target as Node)) {
        setTeachChoiceOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setTeachChoiceOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [teachChoiceOpen]);

  const retryPendingItem = (localId: string) => {
    const target = pendingItems.find((i) => i.localId === localId);
    if (!target?.retryPayload || !activeChannelId) return;
    setAttachError(null);
    setPendingItems((prev) =>
      prev.map((item) =>
        item.localId === localId ? { ...item, status: 'uploading', progress: 20, error: undefined } : item,
      ),
    );
    void performAttachmentUpload(localId, target.retryPayload, agent.id, activeChannelId);
  };

  const savePendingImageToWorkspace = async (localId: string) => {
    const target = pendingItems.find((i) => i.localId === localId);
    if (!target?.retryPayload || target.kind !== 'image') return;
    await enqueueWorkspacePhoto(
      target.retryPayload.dataBase64,
      target.retryPayload.mimeType,
      target.retryPayload.filename,
    );
  };

  const removePendingItem = (localId: string) => {
    const target = pendingItems.find((i) => i.localId === localId);
    if (!target) return;
    const ctrl = uploadControlRef.current.get(localId);
    if (ctrl) {
      ctrl.canceled = true;
      if (ctrl.timer !== null) window.clearInterval(ctrl.timer);
      uploadControlRef.current.delete(localId);
    }
    if (target.previewUrl && target.previewUrl.startsWith('blob:')) URL.revokeObjectURL(target.previewUrl);
    setPendingItems((prev) => prev.filter((i) => i.localId !== localId));
    if (target.uploaded && !localId.startsWith('re-')) {
      void api.deleteAttachment(target.uploaded.id).catch(() => {});
    }
  };

  const retryWorkspaceUpload = (localId: string) => {
    const target = workspaceUploads.find((i) => i.localId === localId);
    if (!target?.retryPayload) return;
    setAttachError(null);
    setWorkspaceUploads((prev) =>
      prev.map((item) =>
        item.localId === localId ? { ...item, status: 'uploading', progress: 20, error: undefined } : item,
      ),
    );
    void performWorkspacePhotoUpload(localId, target.retryPayload, agent.id);
  };

  const removeWorkspaceUpload = (localId: string) => {
    const target = workspaceUploads.find((i) => i.localId === localId);
    if (!target) return;
    const ctrl = uploadControlRef.current.get(localId);
    if (ctrl) {
      ctrl.canceled = true;
      if (ctrl.timer !== null) window.clearInterval(ctrl.timer);
      uploadControlRef.current.delete(localId);
    }
    if (target.previewUrl && target.previewUrl.startsWith('blob:')) URL.revokeObjectURL(target.previewUrl);
    setWorkspaceUploads((prev) => prev.filter((i) => i.localId !== localId));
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
  const canSend = !sending && !hasUploading && (draft.trim().length > 0 || readyAttachments.length > 0);

  const handleSubmit = async (queueMode?: QueuedMessageMode) => {
    if (!canSend) return;
    const text = draft.trim();
    const attachmentIds = readyAttachments.map((a) => a.id);
    const snapshot = [...pendingItems];

    setDraft('');
    setPendingItems([]);
    setAttachError(null);
    onUserSubmitScroll();
    try {
      if (turnActive && onQueueOrSteer) {
        await onQueueOrSteer(text, attachmentIds, queueMode ?? 'queue');
      } else {
        await onSendMessage(text, attachmentIds);
      }
      for (const item of snapshot) {
        if (item.previewUrl && item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl);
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
          const named =
            f.name && f.name !== 'image.png'
              ? f
              : new File([f], `clipboard-${Date.now()}.${ext}`, { type: f.type });
          imageFiles.push(named);
        }
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void enqueueFiles(imageFiles);
    }
  };

  const effectiveEnvMode = agentEnvironmentMode ?? agent.environment?.mode ?? 'native';
  const isIsolatedDesktop = effectiveEnvMode === 'isolated_desktop';
  const visibleQueuedMessages = queuedMessages.filter((q) => !q.id.startsWith('qwake-'));

  const handleStartTeachClick = () => {
    setAttachError(null);
    setTeachChoiceOpen((v) => !v);
  };

  const handleSelectTeachTarget = (target: 'browser' | 'desktop_vm') => {
    if (target === 'desktop_vm' && !isIsolatedDesktop) return;
    setTeachChoiceOpen(false);
    setAttachError(null);
    setTeachBusy(true);
    void onStartTeach(target)
      .catch((err) => setAttachError(err instanceof Error ? err.message : String(err)))
      .finally(() => setTeachBusy(false));
  };

  return (
    <>
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        data-testid="composer-camera-input"
        onChange={(e) => {
          if (e.target.files) void enqueueFiles(e.target.files, 'attachment');
          e.target.value = '';
        }}
      />
      <input
        ref={workspacePhotoInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        data-testid="composer-workspace-photo-input"
        onChange={(e) => {
          if (e.target.files) void enqueueFiles(e.target.files, 'workspace');
          e.target.value = '';
        }}
      />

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

      {workspaceNotice && (
        <div
          data-testid="workspace-photo-notice"
          className="px-3 py-1.5 border control-radius flex items-center justify-between gap-2 text-[11px]"
          style={{
            backgroundColor: 'var(--status-success-bg)',
            borderColor: 'var(--status-success-muted, var(--status-success))',
            color: 'var(--status-success)',
          }}
        >
          <span>✓ {workspaceNotice}</span>
          <button
            type="button"
            onClick={() => setWorkspaceNotice(null)}
            aria-label="Dismiss workspace photo notice"
            className="p-0.5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {teachChoiceOpen && (
        <div
          ref={teachChoiceRef}
          role="dialog"
          aria-label="Choose Teach a Task target"
          data-testid="teach-target-popover"
          className="p-3 border rounded-xl space-y-2 cc-modal-in"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            boxShadow: 'var(--shadow-popover)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono-tech text-[10px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
              TEACH A TASK — CHOOSE RECORDING TARGET
            </span>
            <button
              type="button"
              onClick={() => setTeachChoiceOpen(false)}
              aria-label="Close teach target picker"
              className="p-0.5 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              data-testid="teach-target-browser"
              disabled={teachBusy}
              onClick={() => handleSelectTeachTarget('browser')}
              className="flex items-start gap-2.5 p-2.5 border control-radius text-left cursor-pointer cc-hover-surface disabled:opacity-40"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <Globe className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <div className="min-w-0">
                <div className="text-[12px] font-semibold leading-tight">Embedded Browser</div>
                <div className="text-[10.5px] mt-0.5 leading-snug" style={{ color: 'var(--text-muted)' }}>
                  Record web clicks, navigation &amp; forms
                </div>
              </div>
            </button>
            <button
              type="button"
              data-testid="teach-target-desktop-vm"
              disabled={!isIsolatedDesktop || teachBusy}
              title={!isIsolatedDesktop ? 'Requires Isolated Desktop VM mode' : 'Record actions inside the Isolated Desktop VM'}
              onClick={() => handleSelectTeachTarget('desktop_vm')}
              className="flex items-start gap-2.5 p-2.5 border control-radius text-left cursor-pointer cc-hover-surface disabled:opacity-50 disabled:cursor-not-allowed"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: isIsolatedDesktop ? 'var(--border-subtle)' : 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <Monitor
                className="w-4 h-4 mt-0.5 shrink-0"
                style={{ color: isIsolatedDesktop ? 'var(--accent-primary)' : 'var(--text-muted)' }}
              />
              <div className="min-w-0">
                <div className="text-[12px] font-semibold leading-tight">Isolated Desktop VM</div>
                <div className="text-[10.5px] mt-0.5 leading-snug" style={{ color: 'var(--text-muted)' }}>
                  {isIsolatedDesktop
                    ? 'Record apps & windows inside the desktop VM'
                    : 'Requires Isolated Desktop VM mode'}
                </div>
              </div>
            </button>
          </div>
        </div>
      )}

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

      {(pendingItems.length > 0 || workspaceUploads.length > 0) && (
        <div className="space-y-1.5" data-testid="pending-attachments-tray">
          {hasPendingImages && (
            <div className="flex items-center justify-between gap-2 px-0.5">
              <button
                type="button"
                role="switch"
                aria-checked={keepOriginal}
                data-testid="keep-original-toggle"
                onClick={() => setKeepOriginal((v) => !v)}
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10.5px] font-medium cursor-pointer cc-hover-surface"
                style={{
                  backgroundColor: keepOriginal ? 'var(--accent-bg)' : 'var(--bg-panel)',
                  borderColor: keepOriginal ? 'var(--border-focus)' : 'var(--border-subtle)',
                  color: keepOriginal ? 'var(--accent-primary)' : 'var(--text-muted)',
                }}
              >
                <span>Keep Original</span>
                <span className="font-mono-tech text-[9.5px]">
                  {keepOriginal ? 'ON' : '2048px JPEG'}
                </span>
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {pendingItems.map((item) =>
              item.kind === 'image' ? (
                <div
                  key={item.localId}
                  title={`${item.filename} (${formatBytes(item.sizeBytes)})`}
                  className="relative w-16 h-16 border control-radius overflow-hidden shrink-0 bg-black/30"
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
                      className={`w-full h-full object-cover ${item.status === 'uploading' ? 'opacity-45' : item.status === 'error' ? 'opacity-35' : ''}`}
                    />
                  )}
                  {item.status === 'uploading' && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/45 gap-0.5">
                      <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent-primary)' }} />
                      <span className="font-mono-tech text-[9px] text-white tabular-nums">
                        {Math.round(item.progress)}%
                      </span>
                      <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/60">
                        <div
                          className="h-full transition-all duration-150"
                          style={{ width: `${Math.min(100, item.progress)}%`, backgroundColor: 'var(--accent-primary)' }}
                        />
                      </div>
                    </div>
                  )}
                  {item.status === 'error' && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/55">
                      <button
                        type="button"
                        data-testid={`retry-attachment-${item.localId}`}
                        onClick={() => retryPendingItem(item.localId)}
                        aria-label={`Retry upload ${item.filename}`}
                        title="Retry upload"
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-black/85 border text-[9px] font-medium cursor-pointer"
                        style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                      >
                        <RotateCcw className="w-2.5 h-2.5" />
                        Retry
                      </button>
                    </div>
                  )}
                  {item.status === 'ready' && item.retryPayload && (
                    <button
                      type="button"
                      onClick={() => void savePendingImageToWorkspace(item.localId)}
                      aria-label={`Save ${item.filename} to agent workspace`}
                      title="Save copy to agent workspace photos/"
                      className="absolute bottom-0.5 left-0.5 w-5 h-5 rounded-full bg-black/80 flex items-center justify-center cursor-pointer"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      <FolderPlus className="w-2.5 h-2.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => removePendingItem(item.localId)}
                    aria-label={item.status === 'uploading' ? `Cancel ${item.filename}` : `Remove ${item.filename}`}
                    title={item.status === 'uploading' ? `Cancel ${item.filename}` : `Remove ${item.filename}`}
                    className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-black/80 flex items-center justify-center cursor-pointer"
                    style={{ color: '#fff' }}
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ) : (
                <div
                  key={item.localId}
                  className="relative inline-flex items-center gap-2 px-2.5 py-1.5 border control-radius max-w-[260px] overflow-hidden"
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
                    <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: item.status === 'error' ? 'var(--status-danger-text)' : 'var(--status-success)' }} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }} title={item.filename}>
                      {item.filename}
                    </div>
                    <div className="font-mono-tech text-[9.5px]" style={{ color: item.status === 'error' ? 'var(--status-danger-text)' : 'var(--text-muted)' }}>
                      {item.status === 'uploading'
                        ? `Uploading ${Math.round(item.progress)}%`
                        : item.status === 'error'
                          ? 'Upload failed'
                          : formatBytes(item.sizeBytes)}
                    </div>
                  </div>
                  {item.status === 'error' && item.retryPayload && (
                    <button
                      type="button"
                      onClick={() => retryPendingItem(item.localId)}
                      aria-label={`Retry upload ${item.filename}`}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[9.5px] font-medium cursor-pointer shrink-0"
                      style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                      Retry
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => removePendingItem(item.localId)}
                    aria-label={item.status === 'uploading' ? `Cancel ${item.filename}` : `Remove ${item.filename}`}
                    className="p-0.5 cursor-pointer shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                  {item.status === 'uploading' && (
                    <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-black/40">
                      <div
                        className="h-full transition-all duration-150"
                        style={{ width: `${Math.min(100, item.progress)}%`, backgroundColor: 'var(--accent-primary)' }}
                      />
                    </div>
                  )}
                </div>
              ),
            )}

            {workspaceUploads.map((item) => (
              <div
                key={item.localId}
                data-testid={`workspace-upload-${item.localId}`}
                className="relative inline-flex items-center gap-2 px-2 py-1.5 border control-radius max-w-[270px] overflow-hidden"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor:
                    item.status === 'error'
                      ? 'var(--status-danger)'
                      : item.status === 'saved'
                        ? 'var(--status-success-muted, var(--status-success))'
                        : 'var(--accent-primary)',
                }}
              >
                {item.previewUrl ? (
                  <img src={item.previewUrl} alt={item.filename} className="w-8 h-8 rounded object-cover shrink-0" />
                ) : (
                  <FolderPlus className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }} title={item.targetPath}>
                    {item.targetPath}
                  </div>
                  <div
                    className="font-mono-tech text-[9.5px]"
                    style={{
                      color:
                        item.status === 'error'
                          ? 'var(--status-danger-text)'
                          : item.status === 'saved'
                            ? 'var(--status-success)'
                            : 'var(--text-muted)',
                    }}
                  >
                    {item.status === 'uploading'
                      ? `Saving to workspace ${Math.round(item.progress)}%`
                      : item.status === 'saved'
                        ? 'Saved to workspace'
                        : 'Save failed'}
                  </div>
                </div>
                {item.status === 'error' && item.retryPayload && (
                  <button
                    type="button"
                    onClick={() => retryWorkspaceUpload(item.localId)}
                    aria-label={`Retry saving ${item.filename}`}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[9.5px] font-medium cursor-pointer shrink-0"
                    style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    Retry
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => removeWorkspaceUpload(item.localId)}
                  aria-label={item.status === 'uploading' ? `Cancel saving ${item.filename}` : `Dismiss ${item.filename}`}
                  className="p-0.5 cursor-pointer shrink-0"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="w-3 h-3" />
                </button>
                {item.status === 'uploading' && (
                  <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-black/40">
                    <div
                      className="h-full transition-all duration-150"
                      style={{ width: `${Math.min(100, item.progress)}%`, backgroundColor: 'var(--accent-primary)' }}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {visibleQueuedMessages.length > 0 && (
        <div
          data-testid="pending-queue-tray"
          className="p-2 border control-radius space-y-1.5"
          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-default)' }}
        >
          <div className="flex items-center justify-between gap-2 font-mono-tech text-[9.5px]">
            <span style={{ color: 'var(--accent-primary)' }}>
              PENDING QUEUE ({visibleQueuedMessages.length})
            </span>
            <span style={{ color: 'var(--text-muted)' }}>
              STEER injects before next tool step, or runs next with priority on native-loop providers
            </span>
          </div>
          <div className="space-y-1 max-h-36 overflow-y-auto">
            {visibleQueuedMessages.map((q, idx) => {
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
                          disabled={idx === visibleQueuedMessages.length - 1}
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

      <VoiceDictationPane
        voiceStatus={voiceStatus}
        settings={voiceSettings}
        onInsert={handleVoiceInsert}
        onSend={handleVoiceSend}
        onTranscribeAudio={(audioBase64, mimeType) => api.transcribeVoiceAudio(audioBase64, mimeType)}
        onSettingsChange={(patch) => {
          setVoiceSettings((prev) => {
            const next = { ...prev, ...patch };
            if (patch.ttsEnabled !== undefined) {
              try {
                localStorage.setItem('cc_voice_tts_enabled', patch.ttsEnabled ? '1' : '0');
              } catch {
                // ignore storage errors
              }
            }
            return next;
          });
        }}
      />

      <div className="cc-composer-shell space-y-1.5">
      <div
        className="rounded-2xl border p-2.5 transition-all focus-within:border-[var(--border-focus)]"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-composer)',
        }}
      >
        <div className="cc-composer-row flex items-end gap-1.5 sm:gap-2">
          <div className="cc-composer-actions-left flex items-center gap-1.5 shrink-0">
          <ComposerActionMenu
            disabled={teachBusy}
            onTakePhoto={() => void handlePhotoCaptureOrPick('camera', 'attachment')}
            onInsertImage={() => void handlePhotoCaptureOrPick('photos', 'attachment')}
            onSavePhotoToWorkspace={() => void handlePhotoCaptureOrPick('photos', 'workspace')}
            onInsertFile={onOpenFilePicker}
            onTeachTask={handleStartTeachClick}
            keepOriginal={keepOriginal}
            onToggleKeepOriginal={() => setKeepOriginal((v) => !v)}
          />
          <button
            type="button"
            data-testid="composer-camera-btn"
            disabled={teachBusy}
            onClick={() => void handlePhotoCaptureOrPick('camera', 'attachment')}
            aria-label="Take photo"
            title={keepOriginal ? 'Take photo (Keep Original)' : 'Take photo (auto-resize 2048px JPEG)'}
            className="shrink-0 w-9 h-9 sm:w-8 sm:h-8 flex items-center justify-center border rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed cc-hover-surface transition-colors"
            style={{
              backgroundColor: 'var(--accent-bg)',
              borderColor: 'color-mix(in srgb, var(--accent-primary) 35%, transparent)',
              color: 'var(--accent-primary)',
            }}
          >
            <Camera className="w-4 h-4" />
          </button>
          </div>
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
            className="cc-composer-input flex-1 min-w-0 min-h-[44px] max-h-[200px] bg-transparent resize-none outline-none text-[14px] leading-relaxed px-1.5 py-2"
            style={{ color: 'var(--text-primary)', boxShadow: 'none' }}
          />
          <div className="cc-composer-actions-right flex items-center gap-1.5 shrink-0">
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
      </div>

      {(onSetAgentApprovalMode || onToggleVerboseMode) && (
        <div
          data-testid="composer-footer-bar"
          className="flex flex-wrap items-center justify-between gap-2 pt-0.5 px-1"
        >
          <span className="cc-composer-shortcut-hint text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
            Enter to send · Shift+Enter for newline
          </span>
          <div className="flex items-center gap-2 shrink-0 ml-auto">
            {onToggleVerboseMode && (
              <button
                type="button"
                data-testid="verbose-mode-toggle"
                aria-pressed={verboseMode}
                onClick={onToggleVerboseMode}
                className="inline-flex items-center gap-1 px-2 py-0.5 border rounded-md text-[11px] font-medium cursor-pointer cc-hover-surface whitespace-nowrap"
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
                strictness={approvalStrictness}
                onChange={onSetAgentApprovalMode}
              />
            )}
          </div>
        </div>
      )}
      </div>
      <WebcamCaptureModal
        open={webcamModalOpen}
        onClose={() => setWebcamModalOpen(false)}
        onCapture={(file) => void enqueueFiles([file], 'attachment')}
        onChooseFileFallback={onOpenImagePicker}
      />
    </>
  );
});
