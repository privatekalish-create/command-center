import { memo } from 'react';
import type { AppearanceSettings } from '@command-center/shared';
import { buildAuthenticatedAssetUrl } from '../../lib/api.js';
import { BACKGROUND_PRESETS } from '../../lib/themeEngine.js';

interface BackgroundLayerProps {
  appearance: AppearanceSettings;
}

export const BackgroundLayer = memo(function BackgroundLayer({ appearance }: BackgroundLayerProps) {
  if (appearance.backgroundSource === 'none') return null;

  const scrimAlpha = Math.max(0, Math.min(0.9, appearance.dimOpacity / 100));
  const blurPx = Math.max(0, Math.min(24, appearance.blurPx));
  const filterStyle = blurPx > 0 ? `blur(${blurPx}px)` : undefined;
  const scaleTransform = blurPx > 0 ? 'scale(1.05)' : undefined;

  if (appearance.backgroundSource === 'preset') {
    const preset =
      BACKGROUND_PRESETS.find((p) => p.id === appearance.backgroundPresetId) ?? BACKGROUND_PRESETS[0];
    const isLight = appearance.baseTheme === 'light';
    return (
      <div
        data-testid="background-layer"
        aria-hidden="true"
        className={`fixed inset-0 pointer-events-none z-0 overflow-hidden ${preset.className}`}
        style={{ filter: filterStyle }}
      >
        <div
          className="absolute inset-0"
          style={{
            backgroundColor: isLight
              ? `rgba(250, 250, 250, ${scrimAlpha * 0.45})`
              : `rgba(9, 10, 13, ${scrimAlpha * 0.65})`,
          }}
        />
      </div>
    );
  }

  if (appearance.backgroundSource === 'image' && appearance.backgroundImageId) {
    const bgUrl = buildAuthenticatedAssetUrl(
      `/api/settings/backgrounds/${encodeURIComponent(appearance.backgroundImageId)}/content`,
    );
    const bgSize =
      appearance.fitMode === 'contain' ? 'contain' : appearance.fitMode === 'tile' ? 'auto' : 'cover';
    const bgRepeat = appearance.fitMode === 'tile' ? 'repeat' : 'no-repeat';
    return (
      <div
        data-testid="background-layer"
        aria-hidden="true"
        className="fixed inset-0 pointer-events-none z-0 overflow-hidden"
      >
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: `url("${bgUrl}")`,
            backgroundSize: bgSize,
            backgroundRepeat: bgRepeat,
            backgroundPosition: 'center',
            filter: filterStyle,
            transform: scaleTransform,
          }}
        />
        <div
          className="absolute inset-0"
          style={{ backgroundColor: `rgba(0, 0, 0, ${scrimAlpha})` }}
        />
      </div>
    );
  }

  if (appearance.backgroundSource === 'html' && appearance.backgroundHtml.trim()) {
    const safeDoc = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;}</style></head><body>${appearance.backgroundHtml}</body></html>`;
    return (
      <div
        data-testid="background-layer"
        aria-hidden="true"
        className="fixed inset-0 pointer-events-none z-0 overflow-hidden"
      >
        <iframe
          title="Custom Backdrop"
          sandbox=""
          srcDoc={safeDoc}
          className="w-full h-full border-0 pointer-events-none"
          style={{ filter: filterStyle, transform: scaleTransform }}
        />
        <div
          className="absolute inset-0"
          style={{ backgroundColor: `rgba(0, 0, 0, ${scrimAlpha})` }}
        />
      </div>
    );
  }

  return null;
});
