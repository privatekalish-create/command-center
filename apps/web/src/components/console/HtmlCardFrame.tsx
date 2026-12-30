import { useMemo, useState } from 'react';
import type { HtmlCardAttachment } from '@command-center/shared';
import { Check, Code2, Copy, Globe, Maximize2, Minimize2, ShieldCheck } from 'lucide-react';

export interface HtmlCardFrameProps {
  card: HtmlCardAttachment;
  onPublishSite?: (card: HtmlCardAttachment) => void;
}

const STRICT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

export function buildSandboxedHtmlDocument(html: string): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8" />',
    `<meta http-equiv="Content-Security-Policy" content="${STRICT_CSP}" />`,
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<style>html,body{margin:0;padding:0;background:#0f1115;color:#f4f5f7;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}</style>',
    '</head>',
    '<body>',
    html,
    '</body>',
    '</html>',
  ].join('\n');
}

export function HtmlCardFrame({ card, onPublishSite }: HtmlCardFrameProps & { onPublishSite?: (card: HtmlCardAttachment) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const wrappedHtml = useMemo(() => buildSandboxedHtmlDocument(card.html), [card.html]);
  const baseHeight = Math.max(120, Math.min(2000, card.heightPx || 320));
  const renderedHeight = expanded ? Math.min(920, Math.max(baseHeight * 2, 520)) : baseHeight;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(card.html);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  return (
    <div
      className="my-2 border control-radius overflow-hidden flex flex-col"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: 'var(--border-default)',
        boxShadow: 'var(--shadow-card)',
      }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b text-xs"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[9.5px] font-semibold shrink-0"
            style={{
              backgroundColor: 'var(--accent-bg)',
              borderColor: 'var(--accent-primary)',
              color: 'var(--accent-primary)',
            }}
          >
            <Code2 className="w-3 h-3" />
            HTML CARD
          </span>
          <span className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
            {card.title || 'Interactive HTML Preview'}
          </span>
          <span
            className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[9.5px] shrink-0"
            style={{
              backgroundColor: 'var(--status-success-bg)',
              borderColor: 'var(--status-success-muted)',
              color: 'var(--status-success)',
            }}
            title="Rendered in an opaque-origin sandboxed iframe with strict CSP"
          >
            <ShieldCheck className="w-3 h-3" />
            SANDBOXED
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer cc-hover-surface"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {copied ? <Check className="w-3 h-3" style={{ color: 'var(--status-success)' }} /> : <Copy className="w-3 h-3" />}
            {copied ? 'COPIED' : 'COPY HTML'}
          </button>

          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-label={expanded ? 'Collapse card height' : 'Expand card height'}
            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer cc-hover-surface"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {expanded ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
            {expanded ? 'COLLAPSE' : 'EXPAND'}
          </button>

          {onPublishSite && (
            <button
              type="button"
              onClick={() => onPublishSite(card)}
              className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-bg)',
                borderColor: 'var(--accent-primary)',
                color: 'var(--accent-primary)',
              }}
            >
              <Globe className="w-3 h-3" />
              PUBLISH AS SITE
            </button>
          )}
        </div>
      </div>

      <iframe
        title={card.title || 'HTML card preview'}
        sandbox="allow-scripts"
        srcDoc={wrappedHtml}
        style={{
          width: '100%',
          height: `${renderedHeight}px`,
          border: 0,
          display: 'block',
          backgroundColor: 'var(--bg-code)',
        }}
      />
    </div>
  );
}
