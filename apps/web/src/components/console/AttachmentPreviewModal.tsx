import { useCallback, useEffect, useRef, useState } from 'react';
import type { MessageAttachmentRecord } from '@command-center/shared';
import { Download, FileText, Minus, Plus, RotateCcw } from 'lucide-react';
import {
  buildAuthenticatedAssetUrl,
  getAuthToken,
  getHostBaseUrl,
  resolveApiUrl,
} from '../../lib/api.js';
import { DialogShell } from '../ui/DialogShell.js';
import { EmptyState } from '../ui/EmptyState.js';

interface AttachmentPreviewModalProps {
  attachment: MessageAttachmentRecord | null;
  onClose: () => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const DOUBLE_TAP_ZOOM = 2.5;
const DOUBLE_TAP_DELAY_MS = 300;
const DOUBLE_TAP_MAX_DIST = 24;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function touchDistance(a: React.Touch, b: React.Touch): number {
  const dx = a.clientX - b.clientX;
  const dy = a.clientY - b.clientY;
  return Math.hypot(dx, dy);
}

function touchCenter(a: React.Touch, b: React.Touch): { x: number; y: number } {
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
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

export function AttachmentPreviewModal({ attachment, onClose }: AttachmentPreviewModalProps) {
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Image zoom & pan state
  const [scale, setScale] = useState(1);
  const [translate, setTranslate] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [interacting, setInteracting] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const scaleRef = useRef(1);
  const translateRef = useRef({ x: 0, y: 0 });
  const pinchRef = useRef<{
    startDist: number;
    startScale: number;
    startCenter: { x: number; y: number };
    startTranslate: { x: number; y: number };
  } | null>(null);
  const panRef = useRef<{
    startX: number;
    startY: number;
    startTranslate: { x: number; y: number };
    moved: boolean;
  } | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);

  scaleRef.current = scale;
  translateRef.current = translate;

  const clampTranslate = useCallback((x: number, y: number, targetScale: number) => {
    if (targetScale <= 1) return { x: 0, y: 0 };
    const viewport = viewportRef.current;
    const img = imgRef.current;
    const vw = viewport?.clientWidth ?? 600;
    const vh = viewport?.clientHeight ?? 500;
    const baseW = img?.clientWidth ?? vw;
    const baseH = img?.clientHeight ?? vh;
    const maxX = Math.max(0, (baseW * targetScale - vw) / 2) + vw * 0.15;
    const maxY = Math.max(0, (baseH * targetScale - vh) / 2) + vh * 0.15;
    return {
      x: clamp(x, -maxX, maxX),
      y: clamp(y, -maxY, maxY),
    };
  }, []);

  const resetZoom = useCallback(() => {
    setInteracting(false);
    setScale(1);
    setTranslate({ x: 0, y: 0 });
  }, []);

  const applyZoom = useCallback(
    (nextScaleRaw: number, focalClientX?: number, focalClientY?: number) => {
      const nextScale = clamp(nextScaleRaw, MIN_ZOOM, MAX_ZOOM);
      if (nextScale <= 1.001) {
        setScale(1);
        setTranslate({ x: 0, y: 0 });
        return;
      }
      const prevScale = scaleRef.current;
      let nextX = translateRef.current.x;
      let nextY = translateRef.current.y;
      if (
        typeof focalClientX === 'number' &&
        typeof focalClientY === 'number' &&
        viewportRef.current
      ) {
        const rect = viewportRef.current.getBoundingClientRect();
        const cx = focalClientX - (rect.left + rect.width / 2);
        const cy = focalClientY - (rect.top + rect.height / 2);
        const ratio = nextScale / prevScale;
        nextX = cx - (cx - nextX) * ratio;
        nextY = cy - (cy - nextY) * ratio;
      }
      setScale(nextScale);
      setTranslate(clampTranslate(nextX, nextY, nextScale));
    },
    [clampTranslate],
  );

  const toggleDoubleTapZoom = useCallback(
    (clientX: number, clientY: number) => {
      setInteracting(false);
      if (scaleRef.current > 1.05) {
        resetZoom();
      } else {
        applyZoom(DOUBLE_TAP_ZOOM, clientX, clientY);
      }
    },
    [applyZoom, resetZoom],
  );

  useEffect(() => {
    resetZoom();
  }, [attachment?.id, resetZoom]);

  useEffect(() => {
    if (!attachment || attachment.kind === 'image') {
      setTextContent(null);
      return;
    }
    if (attachment.textPreview !== null) {
      setTextContent(attachment.textPreview);
      setLoading(true);
      const token = getAuthToken();
      const apiPath = `/api/attachments/${encodeURIComponent(attachment.id)}/content`;
      void fetch(resolveApiUrl(apiPath), {
        credentials: getHostBaseUrl() ? 'omit' : 'same-origin',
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

  const contentPath = `/api/attachments/${encodeURIComponent(attachment.id)}/content`;
  const contentUrl = toSafeAssetUrl(buildAuthenticatedAssetUrl(contentPath));
  const downloadUrl = toSafeAssetUrl(buildAuthenticatedAssetUrl(`${contentPath}?download=1`));
  const displayText = textContent ?? attachment.textPreview;
  const isImage = attachment.kind === 'image';
  const isZoomed = scale > 1.01;

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!isImage) return;
    if (e.touches.length === 2) {
      e.preventDefault();
      panRef.current = null;
      const a = e.touches[0];
      const b = e.touches[1];
      pinchRef.current = {
        startDist: Math.max(1, touchDistance(a, b)),
        startScale: scaleRef.current,
        startCenter: touchCenter(a, b),
        startTranslate: { ...translateRef.current },
      };
      setInteracting(true);
    } else if (e.touches.length === 1) {
      const t = e.touches[0];
      const now = Date.now();
      const prev = lastTapRef.current;
      if (
        prev &&
        now - prev.time <= DOUBLE_TAP_DELAY_MS &&
        Math.hypot(t.clientX - prev.x, t.clientY - prev.y) <= DOUBLE_TAP_MAX_DIST
      ) {
        e.preventDefault();
        lastTapRef.current = null;
        toggleDoubleTapZoom(t.clientX, t.clientY);
        return;
      }
      lastTapRef.current = { time: now, x: t.clientX, y: t.clientY };
      if (scaleRef.current > 1.01) {
        panRef.current = {
          startX: t.clientX,
          startY: t.clientY,
          startTranslate: { ...translateRef.current },
          moved: false,
        };
        setInteracting(true);
      }
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!isImage) return;
    if (e.touches.length === 2 && pinchRef.current) {
      e.preventDefault();
      const a = e.touches[0];
      const b = e.touches[1];
      const dist = touchDistance(a, b);
      const center = touchCenter(a, b);
      const ratio = dist / pinchRef.current.startDist;
      const nextScale = clamp(pinchRef.current.startScale * ratio, MIN_ZOOM, MAX_ZOOM);
      const scaleFactor = nextScale / pinchRef.current.startScale;
      const dx = center.x - pinchRef.current.startCenter.x;
      const dy = center.y - pinchRef.current.startCenter.y;
      let nextX = pinchRef.current.startTranslate.x * scaleFactor + dx;
      let nextY = pinchRef.current.startTranslate.y * scaleFactor + dy;
      if (nextScale <= 1.001) {
        nextX = 0;
        nextY = 0;
      }
      setScale(nextScale);
      setTranslate(clampTranslate(nextX, nextY, nextScale));
    } else if (e.touches.length === 1 && panRef.current && scaleRef.current > 1.01) {
      e.preventDefault();
      const t = e.touches[0];
      const dx = t.clientX - panRef.current.startX;
      const dy = t.clientY - panRef.current.startY;
      if (Math.hypot(dx, dy) > 4) {
        panRef.current.moved = true;
      }
      setTranslate(
        clampTranslate(
          panRef.current.startTranslate.x + dx,
          panRef.current.startTranslate.y + dy,
          scaleRef.current,
        ),
      );
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2) {
      pinchRef.current = null;
    }
    if (e.touches.length === 0) {
      panRef.current = null;
      setInteracting(false);
      if (scaleRef.current <= 1.02) {
        resetZoom();
      }
    } else if (e.touches.length === 1 && scaleRef.current > 1.01) {
      const t = e.touches[0];
      panRef.current = {
        startX: t.clientX,
        startY: t.clientY,
        startTranslate: { ...translateRef.current },
        moved: false,
      };
    }
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isImage || e.button !== 0 || scaleRef.current <= 1.01) return;
    e.preventDefault();
    panRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startTranslate: { ...translateRef.current },
      moved: false,
    };
    setInteracting(true);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!panRef.current || scaleRef.current <= 1.01) return;
    e.preventDefault();
    const dx = e.clientX - panRef.current.startX;
    const dy = e.clientY - panRef.current.startY;
    if (Math.hypot(dx, dy) > 4) {
      panRef.current.moved = true;
    }
    setTranslate(
      clampTranslate(
        panRef.current.startTranslate.x + dx,
        panRef.current.startTranslate.y + dy,
        scaleRef.current,
      ),
    );
  };

  const handleMouseUp = () => {
    if (!panRef.current) return;
    panRef.current = null;
    setInteracting(false);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!isImage) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.35 : -0.35;
    setInteracting(false);
    applyZoom(scaleRef.current + delta, e.clientX, e.clientY);
  };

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
        <div className="flex items-center gap-1.5">
          {isImage && isZoomed && (
            <button
              type="button"
              data-testid="attachment-reset-zoom-header"
              onClick={resetZoom}
              className="h-7 inline-flex items-center gap-1 px-2 rounded-md border text-[11.5px] font-medium cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <RotateCcw className="w-3 h-3" />
              Reset Zoom
            </button>
          )}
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
        </div>
      }
      bodyClassName={isImage ? 'relative p-0 flex items-center justify-center overflow-hidden' : 'p-5 flex items-center justify-center'}
    >
      {isImage ? (
        <div
          ref={viewportRef}
          data-testid="attachment-image-viewport"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onDoubleClick={(e) => toggleDoubleTapZoom(e.clientX, e.clientY)}
          onWheel={handleWheel}
          className="relative w-full h-[72vh] max-h-[75vh] flex items-center justify-center overflow-hidden select-none"
          style={{
            backgroundColor: 'var(--bg-base)',
            touchAction: 'none',
            cursor: isZoomed ? (interacting ? 'grabbing' : 'grab') : 'zoom-in',
          }}
        >
          <img
            ref={imgRef}
            src={contentUrl}
            alt={attachment.filename}
            draggable={false}
            className="max-w-full max-h-full object-contain rounded-lg border pointer-events-none"
            style={{
              borderColor: 'var(--border-subtle)',
              transform: `translate3d(${translate.x}px, ${translate.y}px, 0) scale(${scale})`,
              transformOrigin: 'center center',
              transition: interacting ? 'none' : 'transform 180ms ease-out',
              willChange: 'transform',
            }}
          />

          {/* Floating Zoom Controls */}
          <div
            data-testid="attachment-zoom-controls"
            className="absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 px-2 py-1 rounded-full border backdrop-blur-md"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 88%, transparent)',
              borderColor: 'var(--border-default)',
              boxShadow: 'var(--shadow-popover)',
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-label="Zoom out"
              disabled={scale <= MIN_ZOOM + 0.01}
              onClick={() => applyZoom(scale - 0.5)}
              className="w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer disabled:opacity-35 cc-hover-surface"
              style={{ color: 'var(--text-primary)' }}
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span
              data-testid="attachment-zoom-level"
              className="font-mono-tech text-[11px] tabular-nums min-w-[3.2rem] text-center"
              style={{ color: 'var(--text-secondary)' }}
            >
              {scale.toFixed(1)}x
            </span>
            <button
              type="button"
              aria-label="Zoom in"
              disabled={scale >= MAX_ZOOM - 0.01}
              onClick={() => applyZoom(scale + 0.5)}
              className="w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer disabled:opacity-35 cc-hover-surface"
              style={{ color: 'var(--text-primary)' }}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <div className="w-px h-4 mx-0.5" style={{ backgroundColor: 'var(--border-subtle)' }} />
            <button
              type="button"
              data-testid="attachment-reset-zoom-btn"
              disabled={!isZoomed}
              onClick={resetZoom}
              className="h-7 px-2 rounded-full inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer disabled:opacity-40 cc-hover-surface whitespace-nowrap"
              style={{ color: isZoomed ? 'var(--accent-primary)' : 'var(--text-muted)' }}
            >
              <RotateCcw className="w-3 h-3" />
              Reset Zoom
            </button>
          </div>
        </div>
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
