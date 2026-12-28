import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentRecord, EnvironmentFileEntry } from '@command-center/shared';
import { ChevronRight, CornerLeftUp, Download, Eye, FileArchive, FileCode2, FileImage, FileJson, FileText, Folder, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, buildAuthenticatedAssetUrl } from '../../lib/api.js';
import { EmptyState } from '../ui/EmptyState.js';
import { SkeletonLine } from '../ui/Skeleton.js';

function getFileIcon(name: string) {
  const lower = name.toLowerCase();
  if (/\.(png|jpe?g|webp|gif|svg|ico)$/.test(lower)) {
    return <FileImage className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-info)' }} />;
  }
  if (/\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|c|cpp|h|cs|sh|ps1|bat|html|css|scss)$/.test(lower)) {
    return <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
  }
  if (/\.(json|jsonc|ya?ml|toml|xml)$/.test(lower)) {
    return <FileJson className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-warning)' }} />;
  }
  if (/\.(zip|tar|gz|7z|rar)$/.test(lower)) {
    return <FileArchive className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />;
  }
  return <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />;
}

interface FilesPanelProps {
  agent: AgentRecord;
  fileChangeTick: number;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function getParentDir(normPath: string): string {
  const idx = normPath.lastIndexOf('/');
  return idx >= 0 ? normPath.slice(0, idx) : '';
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

export function FilesPanel({ agent, fileChangeTick }: FilesPanelProps) {
  const [scope, setScope] = useState<'workspace' | 'shared' | 'agent_workspace'>('workspace');
  const [currentDir, setCurrentDir] = useState<string>('');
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

  useEffect(() => {
    setCurrentDir('');
    setPreview(null);
  }, [agent.id, scope]);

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

  const { childDirs, childFiles } = useMemo(() => {
    const dirMap = new Map<string, EnvironmentFileEntry>();
    const allFilePaths = new Set<string>();
    const allDirPaths = new Set<string>();
    const directFiles: EnvironmentFileEntry[] = [];

    for (const entry of files) {
      const norm = normalizeRelPath(entry.path);
      if (!norm) continue;
      if (entry.isDirectory) {
        dirMap.set(norm, { ...entry, path: norm, name: entry.name || norm.split('/').pop() || norm });
        allDirPaths.add(norm);
      } else {
        allFilePaths.add(norm);
        const parent = getParentDir(norm);
        if (parent === currentDir) {
          directFiles.push({ ...entry, path: norm });
        }
        // Synthesize implicit ancestor folders if missing from flat listing
        let anc = parent;
        while (anc) {
          if (!dirMap.has(anc)) {
            dirMap.set(anc, {
              scope: entry.scope,
              path: anc,
              name: anc.split('/').pop() || anc,
              isDirectory: true,
              size: 0,
              updatedAt: entry.updatedAt,
            });
            allDirPaths.add(anc);
          }
          anc = getParentDir(anc);
        }
      }
    }

    const dirs = Array.from(dirMap.values())
      .filter((d) => getParentDir(d.path) === currentDir)
      .map((d) => {
        let count = 0;
        for (const fp of allFilePaths) {
          if (getParentDir(fp) === d.path) count += 1;
        }
        for (const dp of allDirPaths) {
          if (getParentDir(dp) === d.path) count += 1;
        }
        return { entry: d, itemCount: count };
      })
      .sort((a, b) => a.entry.name.localeCompare(b.entry.name));

    directFiles.sort((a, b) => a.name.localeCompare(b.name));
    return { childDirs: dirs, childFiles: directFiles };
  }, [files, currentDir]);

  const breadcrumbs = useMemo(() => {
    if (!currentDir) return [] as Array<{ label: string; path: string }>;
    const parts = currentDir.split('/').filter(Boolean);
    const out: Array<{ label: string; path: string }> = [];
    parts.forEach((part, idx) => {
      out.push({ label: part, path: parts.slice(0, idx + 1).join('/') });
    });
    return out;
  }, [currentDir]);

  const handleOpenPreview = async (entry: EnvironmentFileEntry) => {
    if (entry.isDirectory) {
      setCurrentDir(normalizeRelPath(entry.path));
      setPreview(null);
      return;
    }
    setError(null);
    const isImage = /\.(png|jpe?g|webp|gif|svg)$/i.test(entry.name);
    if (isImage) {
      setPreview({ entry, mimeType: 'image/*', isImage: true });
      return;
    }
    try {
      const data = await api.getEnvFileContent(agent.id, scope, entry.path);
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
        const targetPath = currentDir ? `${currentDir}/${file.name}` : file.name;
        await api.uploadEnvFile(agent.id, { scope, path: targetPath, dataBase64 });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
    await loadFiles();
  };

  const handleDelete = async (entry: EnvironmentFileEntry) => {
    setError(null);
    try {
      await api.deleteEnvFile(agent.id, scope, entry.path);
      if (preview?.entry.path === entry.path && preview?.entry.scope === entry.scope) {
        setPreview(null);
      }
      await loadFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const downloadUrl = (entry: EnvironmentFileEntry) =>
    toSafeAssetUrl(
      buildAuthenticatedAssetUrl(
        `/api/env/${encodeURIComponent(agent.id)}/files/content?scope=${encodeURIComponent(scope)}&path=${encodeURIComponent(entry.path)}&download=1`,
      ),
    );

  const isIsolated = agent.environment?.mode === 'isolated_desktop';
  const sharedMode = agent.environment?.mountSharedFolder ?? 'none';
  const rootLabel =
    scope === 'workspace'
      ? isIsolated
        ? '/home/agent'
        : 'files'
      : scope === 'agent_workspace'
        ? 'workspace/files'
        : 'Shared';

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
        <div className="flex items-center gap-1 flex-wrap" role="tablist" aria-label="File scope">
          {([
            'workspace',
            ...(isIsolated ? (['agent_workspace'] as const) : []),
            'shared',
          ] as const)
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
                    setCurrentDir('');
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
                      ? 'DESKTOP HOME'
                      : 'PRIVATE (files/)'
                    : sc === 'agent_workspace'
                      ? 'WORKSPACE'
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
            title={`Upload to ${currentDir ? `${rootLabel}/${currentDir}` : rootLabel}`}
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

      {/* Breadcrumbs Navigation */}
      <div
        className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] shrink-0 overflow-x-auto"
        style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
        data-testid="files-breadcrumbs"
      >
        {currentDir && (
          <button
            type="button"
            onClick={() => setCurrentDir(getParentDir(currentDir))}
            className="p-0.5 mr-0.5 cursor-pointer hover:brightness-125 shrink-0"
            style={{ color: 'var(--accent-primary)' }}
            title="Go up one folder"
            aria-label="Go up one folder"
          >
            <CornerLeftUp className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setCurrentDir('')}
          className="cursor-pointer hover:underline whitespace-nowrap shrink-0"
          style={{ color: currentDir ? 'var(--text-secondary)' : 'var(--accent-primary)' }}
        >
          {rootLabel}
        </button>
        {breadcrumbs.map((crumb, idx) => {
          const isLast = idx === breadcrumbs.length - 1;
          return (
            <span key={crumb.path} className="inline-flex items-center gap-1 shrink-0">
              <ChevronRight className="w-3 h-3" style={{ color: 'var(--text-muted)' }} />
              <button
                type="button"
                onClick={() => setCurrentDir(crumb.path)}
                className="cursor-pointer hover:underline whitespace-nowrap"
                style={{ color: isLast ? 'var(--accent-primary)' : 'var(--text-secondary)' }}
              >
                {crumb.label}
              </button>
            </span>
          );
        })}
      </div>

      {error && (
        <div className="px-2 py-1.5 border text-[11px]" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}>
          {error}
        </div>
      )}

      {/* File & Folder List */}
      <div className="border rounded-xl overflow-y-auto max-h-[280px]" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-panel)' }}>
        {loading && childDirs.length === 0 && childFiles.length === 0 ? (
          <div className="p-3.5 space-y-2.5">
            <SkeletonLine className="h-3.5 w-3/4" />
            <SkeletonLine className="h-3.5 w-1/2" />
            <SkeletonLine className="h-3.5 w-2/3" />
          </div>
        ) : childDirs.length === 0 && childFiles.length === 0 ? (
          <EmptyState
            className="border-0 rounded-none py-7"
            icon={<Folder className="w-4 h-4" />}
            title="No files here yet"
            description={
              currentDir
                ? `Folder "${currentDir}" is empty.`
                : scope === 'workspace'
                  ? isIsolated
                    ? 'Desktop home folder is empty.'
                    : 'Private workspace files/ folder is empty.'
                  : 'Shared team folder is empty.'
            }
          />
        ) : (
          <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {childDirs.map(({ entry: dir, itemCount }) => (
              <li key={`${dir.scope}:dir:${dir.path}`} className="cc-hover-surface">
                <button
                  type="button"
                  data-testid={`files-folder-${dir.name}`}
                  onClick={() => {
                    setCurrentDir(dir.path);
                    setPreview(null);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0 flex-1">
                    <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                    <span className="font-mono-tech text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }} title={dir.path}>
                      {dir.name}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0 font-mono-tech text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    <span>{itemCount === 0 ? 'empty' : `${itemCount} ${itemCount === 1 ? 'item' : 'items'}`}</span>
                    <ChevronRight className="w-3 h-3" />
                  </span>
                </button>
              </li>
            ))}
            {childFiles.map((f) => (
              <li
                key={`${f.scope}:${f.path}`}
                className="group flex items-center justify-between gap-2 px-3 py-2 cc-hover-surface"
                style={{
                  backgroundColor: f.recentAction ? 'var(--status-success-bg)' : undefined,
                }}
              >
                <button
                  type="button"
                  onClick={() => void handleOpenPreview(f)}
                  className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                >
                  {getFileIcon(f.name)}
                  <span className="font-mono-tech text-[11px] truncate" style={{ color: 'var(--text-primary)' }} title={f.path}>
                    {f.name}
                  </span>
                  {f.recentAction && (
                    <span className="px-1.5 py-0.5 rounded-full border font-mono-tech text-[8.5px] uppercase shrink-0" style={{ borderColor: 'rgba(16,185,129,0.35)', color: 'var(--status-success)' }}>
                      {f.recentAction === 'created' ? 'New' : 'Edited'}
                    </span>
                  )}
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="font-mono-tech text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {formatSize(f.size)}
                  </span>
                  <span className="inline-flex items-center gap-0.5 opacity-60 group-hover:opacity-100 transition-opacity">
                    <button type="button" onClick={() => void handleOpenPreview(f)} className="p-1 rounded cursor-pointer cc-hover-surface" style={{ color: 'var(--accent-primary)' }} title="Preview">
                      <Eye className="w-3 h-3" />
                    </button>
                    <a href={downloadUrl(f)} download={f.name} className="p-1 rounded cc-hover-surface" style={{ color: 'var(--text-secondary)' }} title="Download">
                      <Download className="w-3 h-3" />
                    </a>
                    <button type="button" onClick={() => void handleDelete(f)} className="p-1 rounded cursor-pointer cc-hover-surface" style={{ color: 'var(--text-muted)' }} title="Delete">
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                </div>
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
                src={toSafeAssetUrl(
                  buildAuthenticatedAssetUrl(
                    `/api/env/${encodeURIComponent(agent.id)}/files/content?scope=${encodeURIComponent(preview.entry.scope)}&path=${encodeURIComponent(preview.entry.path)}`,
                  ),
                )}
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
