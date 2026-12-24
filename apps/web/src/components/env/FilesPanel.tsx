import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentRecord, EnvironmentFileEntry } from '@command-center/shared';
import { Download, Eye, FileText, Folder, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../../lib/api.js';

interface FilesPanelProps {
  agent: AgentRecord;
  fileChangeTick: number;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result ?? '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Read failed'));
    reader.readAsDataURL(file);
  });
}

export function FilesPanel({ agent, fileChangeTick }: FilesPanelProps) {
  const [scope, setScope] = useState<'workspace' | 'shared'>('workspace');
  const [files, setFiles] = useState<EnvironmentFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    entry: EnvironmentFileEntry;
    content?: string;
    mimeType: string;
    isImage: boolean;
  } | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const loadFiles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listEnvFiles(agent.id, scope);
      setFiles(res.files);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [agent.id, scope]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles, fileChangeTick]);

  const handleOpenPreview = async (entry: EnvironmentFileEntry) => {
    if (entry.isDirectory) return;
    setError(null);
    const isImage = /\.(png|jpe?g|webp|gif|svg)$/i.test(entry.name);
    if (isImage) {
      setPreview({ entry, mimeType: 'image/*', isImage: true });
      return;
    }
    try {
      const data = await api.getEnvFileContent(agent.id, entry.scope, entry.path);
      setPreview({ entry, content: data.content, mimeType: data.mimeType, isImage: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    for (const file of Array.from(fileList)) {
      try {
        const dataBase64 = await fileToBase64(file);
        await api.uploadEnvFile(agent.id, { scope, path: file.name, dataBase64 });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
    await loadFiles();
  };

  const handleDelete = async (entry: EnvironmentFileEntry) => {
    setError(null);
    try {
      await api.deleteEnvFile(agent.id, entry.scope, entry.path);
      if (preview?.entry.path === entry.path && preview?.entry.scope === entry.scope) {
        setPreview(null);
      }
      await loadFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const downloadUrl = (entry: EnvironmentFileEntry) =>
    `/api/env/${encodeURIComponent(agent.id)}/files/content?scope=${entry.scope}&path=${encodeURIComponent(entry.path)}&download=1`;

  const isIsolated = agent.environment?.mode === 'isolated_desktop';
  const sharedMode = agent.environment?.mountSharedFolder ?? 'none';

  return (
    <div className="flex flex-col h-full gap-2.5 text-xs">
      <input
        ref={uploadRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleUpload(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Scope Switch + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1" role="tablist" aria-label="File scope">
          {(['workspace', 'shared'] as const)
            .filter((sc) => !(isIsolated && sc === 'shared' && sharedMode === 'none'))
            .map((sc) => {
              const active = scope === sc;
              return (
                <button
                  key={sc}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setScope(sc);
                    setPreview(null);
                  }}
                  className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                    borderColor: active ? 'var(--border-focus)' : 'var(--border-subtle)',
                    color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                >
                  {sc === 'workspace'
                    ? isIsolated
                      ? 'DESKTOP HOME (/home/agent)'
                      : 'PRIVATE (files/)'
                    : isIsolated && sharedMode === 'read-only'
                      ? 'SHARED (RO)'
                      : 'SHARED FOLDER'}
                </button>
              );
            })}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => uploadRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
            style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
          >
            <Upload className="w-3 h-3" />
            UPLOAD
          </button>
          <button
            type="button"
            onClick={() => void loadFiles()}
            className="p-1 border control-radius cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            title="Refresh file list"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="px-2 py-1.5 border text-[11px]" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}>
          {error}
        </div>
      )}

      {/* File List */}
      <div className="border control-radius overflow-y-auto max-h-[240px]" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-input)' }}>
        {files.length === 0 ? (
          <div className="p-4 text-center font-mono-tech text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
            {scope === 'workspace' ? 'Private workspace files/ folder is empty.' : 'Shared team folder is empty.'}
          </div>
        ) : (
          <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {files.map((f) => (
              <li
                key={`${f.scope}:${f.path}`}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 hover:brightness-110"
                style={{
                  backgroundColor: f.recentAction ? 'rgba(74, 222, 128, 0.06)' : 'transparent',
                }}
              >
                <button
                  type="button"
                  disabled={f.isDirectory}
                  onClick={() => void handleOpenPreview(f)}
                  className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer disabled:cursor-default"
                >
                  {f.isDirectory ? (
                    <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                  ) : (
                    <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />
                  )}
                  <span className="font-mono-tech text-[10.5px] truncate" style={{ color: 'var(--text-primary)' }} title={f.path}>
                    {f.path}
                  </span>
                  {f.recentAction && (
                    <span className="px-1 border font-mono-tech text-[8.5px] uppercase shrink-0" style={{ borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
                      {f.recentAction === 'created' ? 'NEW' : 'EDITED'}
                    </span>
                  )}
                </button>
                {!f.isDirectory && (
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                      {formatSize(f.size)}
                    </span>
                    <button type="button" onClick={() => void handleOpenPreview(f)} className="p-0.5 cursor-pointer" style={{ color: 'var(--accent-primary)' }} title="Preview">
                      <Eye className="w-3 h-3" />
                    </button>
                    <a href={downloadUrl(f)} download={f.name} className="p-0.5" style={{ color: 'var(--text-secondary)' }} title="Download">
                      <Download className="w-3 h-3" />
                    </a>
                    <button type="button" onClick={() => void handleDelete(f)} className="p-0.5 cursor-pointer" style={{ color: 'var(--text-muted)' }} title="Delete">
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Inline File Preview */}
      {preview && (
        <div className="flex-1 min-h-[160px] flex flex-col border control-radius overflow-hidden" style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-panel)' }}>
          <div className="px-2.5 py-1.5 border-b flex items-center justify-between gap-2 shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
            <span className="font-mono-tech text-[10px] font-semibold truncate" style={{ color: 'var(--accent-primary)' }}>
              {preview.entry.scope.toUpperCase()}: {preview.entry.path}
            </span>
            <button type="button" onClick={() => setPreview(null)} className="cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-auto p-2.5">
            {preview.isImage ? (
              <img
                src={`/api/env/${encodeURIComponent(agent.id)}/files/content?scope=${preview.entry.scope}&path=${encodeURIComponent(preview.entry.path)}`}
                alt={preview.entry.name}
                className="max-w-full max-h-[320px] object-contain mx-auto"
              />
            ) : /\.md$/i.test(preview.entry.name) ? (
              <div className="markdown-body text-xs">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{preview.content ?? ''}</ReactMarkdown>
              </div>
            ) : (
              <pre className="font-mono-tech text-[10.5px] whitespace-pre-wrap break-words" style={{ color: 'var(--text-primary)' }}>
                {preview.content ?? ''}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
