import { useEffect, useState } from 'react';
import type { MessageAttachmentRecord } from '@command-center/shared';
import { Download, FileText, X } from 'lucide-react';
import { getAuthToken } from '../../lib/api.js';

interface AttachmentPreviewModalProps {
  attachment: MessageAttachmentRecord | null;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AttachmentPreviewModal({ attachment, onClose }: AttachmentPreviewModalProps) {
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!attachment) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [attachment, onClose]);

  useEffect(() => {
    if (!attachment || attachment.kind === 'image') {
      setTextContent(null);
      return;
    }
    if (attachment.textPreview !== null) {
      setTextContent(attachment.textPreview);
      setLoading(false);
      setLoading(true);
      const token = getAuthToken();
      void fetch(`/api/attachments/${encodeURIComponent(attachment.id)}/content`, {
        credentials: 'same-origin',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      })
        .then((res) => (res.ok ? res.text() : attachment.textPreview))
        .then((txt) => setTextContent(txt ?? attachment.textPreview))
        .catch(() => setTextContent(attachment.textPreview))
        .finally(() => setLoading(false));
    } else {
      setTextContent(null);
    }
  }, [attachment]);

  if (!attachment) return null;

  const contentUrl = `/api/attachments/${encodeURIComponent(attachment.id)}/content`;
  const downloadUrl = `${contentUrl}?download=1`;

  const displayText = textContent ?? attachment.textPreview;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Preview ${attachment.filename}`}
        className="w-full max-w-4xl max-h-[90vh] flex flex-col border panel-radius overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
      >
        <div
          className="shrink-0 px-4 py-2.5 border-b flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <div className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {attachment.filename}
            </div>
            <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {attachment.mimeType} · {formatBytes(attachment.sizeBytes)} · {attachment.workspaceRelPath}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <a
              href={downloadUrl}
              download={attachment.filename}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold hover:brightness-115"
              style={{
                backgroundColor: 'var(--accent-bg)',
                borderColor: 'var(--border-default)',
                color: 'var(--accent-primary)',
              }}
            >
              <Download className="w-3.5 h-3.5" />
              DOWNLOAD
            </a>
            <button
              type="button"
              aria-label="Close preview"
              onClick={onClose}
              className="p-1.5 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-4 flex items-center justify-center bg-black/25">
          {attachment.kind === 'image' ? (
            <img
              src={contentUrl}
              alt={attachment.filename}
              className="max-w-full max-h-[75vh] object-contain border"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          ) : displayText !== null ? (
            <pre
              className="w-full max-h-[72vh] overflow-auto p-3 border font-mono-tech text-[11.5px] leading-relaxed whitespace-pre-wrap"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {loading && !displayText ? 'Loading preview...' : displayText}
            </pre>
          ) : (
            <div className="py-10 text-center space-y-3">
              <FileText className="w-10 h-10 mx-auto" style={{ color: 'var(--text-muted)' }} />
              <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Inline preview is not available for <span className="font-mono-tech">{attachment.mimeType}</span>.
              </div>
              <a
                href={downloadUrl}
                download={attachment.filename}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold"
                style={{
                  backgroundColor: 'var(--accent-bg-strong)',
                  borderColor: 'var(--border-focus)',
                  color: 'var(--accent-primary)',
                }}
              >
                <Download className="w-3.5 h-3.5" />
                DOWNLOAD FILE
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
