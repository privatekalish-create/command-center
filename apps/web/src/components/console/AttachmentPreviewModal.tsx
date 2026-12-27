import { useEffect, useState } from 'react';
import type { MessageAttachmentRecord } from '@command-center/shared';
import { Download, FileText } from 'lucide-react';
import { getAuthToken } from '../../lib/api.js';
import { DialogShell } from '../ui/DialogShell.js';
import { EmptyState } from '../ui/EmptyState.js';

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
    if (!attachment || attachment.kind === 'image') {
      setTextContent(null);
      return;
    }
    if (attachment.textPreview !== null) {
      setTextContent(attachment.textPreview);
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
    <DialogShell
      open
      onClose={onClose}
      ariaLabel={`Preview ${attachment.filename}`}
      closeLabel="Close preview"
      title={attachment.filename}
      subtitle={`${attachment.mimeType} · ${formatBytes(attachment.sizeBytes)} · ${attachment.workspaceRelPath}`}
      icon={<FileText className="w-4 h-4" />}
      maxWidth="4xl"
      heightClass="max-h-[90vh]"
      headerActions={
        <a
          href={downloadUrl}
          download={attachment.filename}
          className="h-7 inline-flex items-center gap-1.5 px-2.5 rounded-md border text-[12px] font-medium hover:brightness-110"
          style={{
            backgroundColor: 'var(--accent-bg)',
            borderColor: 'color-mix(in srgb, var(--accent-primary) 28%, transparent)',
            color: 'var(--accent-primary)',
          }}
        >
          <Download className="w-3.5 h-3.5" />
          Download
        </a>
      }
      bodyClassName="p-5 flex items-center justify-center"
    >
      {attachment.kind === 'image' ? (
        <img
          src={contentUrl}
          alt={attachment.filename}
          className="max-w-full max-h-[72vh] object-contain rounded-lg border"
          style={{ borderColor: 'var(--border-subtle)' }}
        />
      ) : displayText !== null ? (
        <pre
          className="w-full max-h-[70vh] overflow-auto p-4 rounded-xl border font-mono-tech text-[11.5px] leading-relaxed whitespace-pre-wrap m-0"
          style={{
            backgroundColor: 'var(--bg-code)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          {loading && !displayText ? 'Loading preview…' : displayText}
        </pre>
      ) : (
        <EmptyState
          className="w-full max-w-md"
          icon={<FileText className="w-5 h-5" />}
          title="Preview unavailable"
          description={`Inline preview is not available for ${attachment.mimeType}.`}
          action={
            <a
              href={downloadUrl}
              download={attachment.filename}
              className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-lg text-[12.5px] font-medium hover:brightness-110"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#090a0d',
              }}
            >
              <Download className="w-3.5 h-3.5" />
              Download file
            </a>
          }
        />
      )}
    </DialogShell>
  );
}
