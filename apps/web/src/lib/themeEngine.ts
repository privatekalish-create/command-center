import type { AppearanceSettings, ThemeMode } from '@command-center/shared';

export interface AccentPreset {
  id: string;
  label: string;
  accentColor: string;
  surfaceTint: string;
  userBubbleColor: string;
  agentBubbleColor: string;
}

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: 'slate-blue', label: 'Slate Blue', accentColor: '#60a5fa', surfaceTint: '#11141b', userBubbleColor: '#1d3557', agentBubbleColor: '#191e29' },
  { id: 'emerald', label: 'Emerald', accentColor: '#22c55e', surfaceTint: '#0e1713', userBubbleColor: '#123824', agentBubbleColor: '#14201a' },
  { id: 'amber', label: 'Amber', accentColor: '#f59e0b', surfaceTint: '#17140f', userBubbleColor: '#3b2b10', agentBubbleColor: '#211c15' },
  { id: 'crimson', label: 'Crimson', accentColor: '#ef4444', surfaceTint: '#171012', userBubbleColor: '#3d151b', agentBubbleColor: '#211619' },
  { id: 'violet', label: 'Violet', accentColor: '#a78bfa', surfaceTint: '#13111a', userBubbleColor: '#2d204d', agentBubbleColor: '#1c1826' },
  { id: 'neutral', label: 'Neutral', accentColor: '#94a3b8', surfaceTint: '#121316', userBubbleColor: '#272b33', agentBubbleColor: '#1b1d22' },
] as const;

export interface BackgroundPreset {
  id: string;
  label: string;
  description: string;
  className: string;
}

export const BACKGROUND_PRESETS: readonly BackgroundPreset[] = [
  { id: 'subtle-grid', label: 'Subtle Grid', description: 'Fine architectural grid lines', className: 'cc-bg-preset-subtle-grid' },
  { id: 'radial-aurora', label: 'Radial Aurora', description: 'Soft ambient corner glow', className: 'cc-bg-preset-radial-aurora' },
  { id: 'dot-matrix', label: 'Dot Matrix', description: 'Clean drafting dot field', className: 'cc-bg-preset-dot-matrix' },
  { id: 'horizon-glow', label: 'Horizon Glow', description: 'Warm bottom gradient wash', className: 'cc-bg-preset-horizon-glow' },
  { id: 'blueprint-mesh', label: 'Blueprint Mesh', description: 'Dual-scale technical mesh', className: 'cc-bg-preset-blueprint-mesh' },
] as const;

export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const m = hex.trim().match(/^#([0-9a-fA-F]{6})$/);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')
  );
}

export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0.5;
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

export function mixHex(hexA: string, hexB: string, ratio: number): string {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a || !b) return hexA;
  const t = Math.max(0, Math.min(1, ratio));
  return rgbToHex(
    a.r + (b.r - a.r) * t,
    a.g + (b.g - a.g) * t,
    a.b + (b.b - a.b) * t,
  );
}

export function hexToRgba(hex: string, alpha: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return `rgba(96, 165, 250, ${alpha})`;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

/**
 * Ensures an accent color achieves readable contrast against the active theme surface.
 */
export function ensureReadableAccent(accentHex: string, bgHex: string, minRatio = 3.2): { hex: string; adjusted: boolean; ratio: number } {
  const initialRatio = contrastRatio(accentHex, bgHex);
  if (initialRatio >= minRatio) {
    return { hex: accentHex, adjusted: false, ratio: initialRatio };
  }
  const bgIsDark = relativeLuminance(bgHex) < 0.35;
  const target = bgIsDark ? '#f8fafc' : '#0f172a';
  let candidate = accentHex;
  for (let step = 1; step <= 10; step += 1) {
    candidate = mixHex(accentHex, target, step * 0.09);
    const r = contrastRatio(candidate, bgHex);
    if (r >= minRatio) {
      return { hex: candidate, adjusted: true, ratio: r };
    }
  }
  return { hex: candidate, adjusted: true, ratio: contrastRatio(candidate, bgHex) };
}

export function resolveEffectiveTheme(baseTheme: AppearanceSettings['baseTheme']): ThemeMode {
  if (baseTheme === 'system') {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
    return 'dark';
  }
  return baseTheme;
}

export function applyAppearanceSettings(appearance: AppearanceSettings): { effectiveTheme: ThemeMode; accentAdjusted: boolean; accentRatio: number } {
  const effectiveTheme = resolveEffectiveTheme(appearance.baseTheme);
  const root = document.documentElement;
  root.setAttribute('data-theme', effectiveTheme);
  root.setAttribute('data-avatar-motion', appearance.avatarMotion);
  root.setAttribute('data-chat-density', appearance.chatDensity);

  // Global UI scale (80-150%) and chat/markdown text scale (85-150%)
  const uiScale = Math.max(80, Math.min(150, Math.round(appearance.uiScale ?? 100)));
  const textScale = Math.max(85, Math.min(150, Math.round(appearance.textScale ?? 100)));
  root.style.setProperty('--cc-text-scale', String(textScale / 100));
  if (typeof window !== 'undefined' && typeof window.commandCenterDesktop?.setZoomFactor === 'function') {
    root.style.removeProperty('font-size');
    void window.commandCenterDesktop.setZoomFactor(uiScale / 100).catch(() => {});
  } else {
    root.style.fontSize = uiScale === 100 ? '' : `${uiScale}%`;
  }
  if (typeof window !== 'undefined' && typeof window.commandCenterDesktop?.setSpellCheck === 'function') {
    void window.commandCenterDesktop
      .setSpellCheck(appearance.spellCheckEnabled ?? true, appearance.spellCheckLanguages ?? [])
      .catch(() => {});
  }

  const hasBg =
    appearance.backgroundSource === 'preset' ||
    (appearance.backgroundSource === 'image' && Boolean(appearance.backgroundImageId)) ||
    (appearance.backgroundSource === 'html' && appearance.backgroundHtml.trim().length > 0);
  root.setAttribute('data-has-bg', hasBg ? 'true' : 'false');

  // Clear custom inline tokens when in high-contrast mode for strict accessibility
  if (effectiveTheme === 'high-contrast') {
    for (const k of [
      '--accent-primary',
      '--accent-primary-dim',
      '--accent-bg',
      '--accent-bg-strong',
      '--border-focus',
      '--bg-surface',
      '--user-bubble-bg',
      '--user-bubble-border',
      '--agent-bubble-bg',
      '--agent-bubble-border',
      '--chat-shield-bg',
    ]) {
      root.style.removeProperty(k);
    }
    return { effectiveTheme, accentAdjusted: false, accentRatio: 10 };
  }

  const isLight = effectiveTheme === 'light';
  const baseBg = isLight ? '#f8fafc' : '#0b0d11';
  const readableAccent = ensureReadableAccent(appearance.accentColor, baseBg, isLight ? 4.0 : 3.6);
  const accentDim = mixHex(readableAccent.hex, isLight ? '#0f172a' : '#000000', 0.18);

  root.style.setProperty('--accent-primary', readableAccent.hex);
  root.style.setProperty('--accent-primary-dim', accentDim);
  root.style.setProperty('--accent-bg', hexToRgba(readableAccent.hex, isLight ? 0.1 : 0.13));
  root.style.setProperty('--accent-bg-strong', hexToRgba(readableAccent.hex, isLight ? 0.18 : 0.22));
  root.style.setProperty('--border-focus', hexToRgba(readableAccent.hex, 0.58));

  // Surface tint with automatic lightness clamp so dark stays dark and light stays light
  const safeSurface = isLight
    ? relativeLuminance(appearance.surfaceTint) < 0.55
      ? mixHex(appearance.surfaceTint, '#ffffff', 0.86)
      : appearance.surfaceTint
    : relativeLuminance(appearance.surfaceTint) > 0.22
      ? mixHex(appearance.surfaceTint, '#0b0d11', 0.82)
      : appearance.surfaceTint;
  root.style.setProperty('--bg-surface', hasBg ? hexToRgba(safeSurface, isLight ? 0.88 : 0.86) : safeSurface);

  // User & Agent chat bubbles
  const safeUserBubble = isLight
    ? mixHex(appearance.userBubbleColor, '#ffffff', 0.82)
    : hexToRgba(
        relativeLuminance(appearance.userBubbleColor) > 0.25
          ? mixHex(appearance.userBubbleColor, '#0b0d11', 0.65)
          : appearance.userBubbleColor,
        0.92,
      );
  const safeAgentBubble = isLight
    ? mixHex(appearance.agentBubbleColor, '#ffffff', 0.9)
    : hexToRgba(
        relativeLuminance(appearance.agentBubbleColor) > 0.22
          ? mixHex(appearance.agentBubbleColor, '#0b0d11', 0.72)
          : appearance.agentBubbleColor,
        0.92,
      );

  root.style.setProperty('--user-bubble-bg', safeUserBubble);
  root.style.setProperty('--user-bubble-border', hexToRgba(readableAccent.hex, isLight ? 0.4 : 0.45));
  root.style.setProperty('--agent-bubble-bg', safeAgentBubble);
  root.style.setProperty('--agent-bubble-border', isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.22)');

  const shieldAlpha = isLight ? 0.82 : 0.74;
  root.style.setProperty('--chat-shield-bg', isLight ? `rgba(248, 250, 252, ${shieldAlpha})` : `rgba(11, 13, 17, ${shieldAlpha})`);

  return { effectiveTheme, accentAdjusted: readableAccent.adjusted, accentRatio: readableAccent.ratio };
}
