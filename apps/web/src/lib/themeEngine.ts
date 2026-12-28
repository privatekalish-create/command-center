import type {
  AccentPresetId,
  AppearanceSettings,
  BackgroundPresetId,
  ThemeMode,
} from '@command-center/shared';

export interface AccentPreset {
  id: Exclude<AccentPresetId, 'custom'>;
  label: string;
  accentColor: string;
  surfaceTint: string;
  userBubbleColor: string;
  agentBubbleColor: string;
}

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: 'slate-blue', label: 'Indigo Blue', accentColor: '#60a5fa', surfaceTint: '#0f1115', userBubbleColor: '#172336', agentBubbleColor: '#13161c' },
  { id: 'emerald', label: 'Emerald', accentColor: '#34d399', surfaceTint: '#0d1211', userBubbleColor: '#102921', agentBubbleColor: '#121816' },
  { id: 'amber', label: 'Amber', accentColor: '#f59e0b', surfaceTint: '#12100d', userBubbleColor: '#2d2210', agentBubbleColor: '#181511' },
  { id: 'crimson', label: 'Rose', accentColor: '#f43f5e', surfaceTint: '#130e10', userBubbleColor: '#2e141c', agentBubbleColor: '#191315' },
  { id: 'violet', label: 'Violet', accentColor: '#a78bfa', surfaceTint: '#100f15', userBubbleColor: '#211938', agentBubbleColor: '#15131c' },
  { id: 'neutral', label: 'Graphite', accentColor: '#a1a8b8', surfaceTint: '#0f1012', userBubbleColor: '#1f2228', agentBubbleColor: '#141518' },
] as const;

export interface BackgroundPreset {
  id: BackgroundPresetId;
  label: string;
  description: string;
  className: string;
}

export const BACKGROUND_PRESETS: readonly BackgroundPreset[] = [
  { id: 'subtle-grid', label: 'Subtle Grid', description: 'Fine architectural grid lines', className: 'cc-bg-preset-subtle-grid' },
  { id: 'radial-aurora', label: 'Radial Aurora', description: 'Soft ambient corner glow', className: 'cc-bg-preset-radial-aurora' },
  { id: 'dot-matrix', label: 'Dot Matrix', description: 'Clean drafting dot field', className: 'cc-bg-preset-dot-matrix' },
  { id: 'horizon-glow', label: 'Horizon Glow', description: 'Quiet bottom gradient wash', className: 'cc-bg-preset-horizon-glow' },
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
  const target = bgIsDark ? '#f4f5f7' : '#111827';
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

  const bubbleOpacity = Math.max(0, Math.min(100, Math.round(appearance.chatBubbleOpacity ?? 72)));
  const bubbleBlurPx = Math.max(0, Math.min(20, Math.round(appearance.chatBubbleBlurPx ?? 4)));
  const shieldOpacity = Math.max(0, Math.min(90, Math.round(appearance.chatShieldOpacity ?? 55)));
  const surfaceOpacity = Math.max(40, Math.min(100, Math.round(appearance.surfaceOpacity ?? 88)));

  root.setAttribute('data-bubble-blur', hasBg && bubbleBlurPx > 0 ? 'true' : 'false');
  root.setAttribute('data-chat-low-opacity', hasBg && bubbleOpacity < 35 ? 'true' : 'false');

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
      '--chat-bubble-blur',
    ]) {
      root.style.removeProperty(k);
    }
    return { effectiveTheme, accentAdjusted: false, accentRatio: 10 };
  }

  const isLight = effectiveTheme === 'light';
  const baseBg = isLight ? '#fafafa' : '#090a0d';
  const readableAccent = ensureReadableAccent(appearance.accentColor, baseBg, isLight ? 4.2 : 3.8);
  const accentDim = mixHex(readableAccent.hex, isLight ? '#111827' : '#000000', 0.16);

  root.style.setProperty('--accent-primary', readableAccent.hex);
  root.style.setProperty('--accent-primary-dim', accentDim);
  root.style.setProperty('--accent-bg', hexToRgba(readableAccent.hex, isLight ? 0.08 : 0.10));
  root.style.setProperty('--accent-bg-strong', hexToRgba(readableAccent.hex, isLight ? 0.15 : 0.18));
  root.style.setProperty('--border-focus', hexToRgba(readableAccent.hex, 0.55));

  // Surface tint with automatic lightness clamp so dark stays obsidian and light stays crisp
  const safeSurface = isLight
    ? relativeLuminance(appearance.surfaceTint) < 0.6
      ? mixHex(appearance.surfaceTint, '#ffffff', 0.90)
      : appearance.surfaceTint
    : relativeLuminance(appearance.surfaceTint) > 0.16
      ? mixHex(appearance.surfaceTint, '#090a0d', 0.84)
      : appearance.surfaceTint;
  root.style.setProperty('--bg-surface', hasBg ? hexToRgba(safeSurface, surfaceOpacity / 100) : safeSurface);

  // Respect user's configured agentBubbleColor / userBubbleColor and apply configurable glass opacity (#48)
  const safeAgentBase = isLight
    ? relativeLuminance(appearance.agentBubbleColor) < 0.65
      ? mixHex(appearance.agentBubbleColor, '#ffffff', 0.88)
      : appearance.agentBubbleColor
    : relativeLuminance(appearance.agentBubbleColor) > 0.22
      ? mixHex(appearance.agentBubbleColor, '#13161c', 0.78)
      : appearance.agentBubbleColor;

  const safeUserBase = isLight
    ? mixHex(appearance.userBubbleColor, '#ffffff', 0.72)
    : mixHex(appearance.userBubbleColor, readableAccent.hex, 0.22);

  const safeUserBubble = hasBg
    ? bubbleOpacity === 0
      ? 'transparent'
      : hexToRgba(safeUserBase, Math.min(1, (bubbleOpacity / 100) * (isLight ? 0.95 : 0.92)))
    : isLight
      ? hexToRgba(mixHex(appearance.userBubbleColor, '#ffffff', 0.72), 0.72)
      : hexToRgba(readableAccent.hex, 0.10);

  const safeAgentBubble = hasBg
    ? bubbleOpacity === 0
      ? 'transparent'
      : hexToRgba(safeAgentBase, bubbleOpacity / 100)
    : 'transparent';

  root.style.setProperty('--user-bubble-bg', safeUserBubble);
  root.style.setProperty(
    '--user-bubble-border',
    hasBg && bubbleOpacity === 0
      ? hexToRgba(readableAccent.hex, 0.18)
      : hexToRgba(readableAccent.hex, 0.24),
  );
  root.style.setProperty('--agent-bubble-bg', safeAgentBubble);
  root.style.setProperty('--agent-bubble-border', isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.07)');
  root.style.setProperty('--chat-bubble-blur', hasBg && bubbleBlurPx > 0 ? `${bubbleBlurPx}px` : '0px');

  const shieldEnabled = Boolean(appearance.chatReadabilityShield) && shieldOpacity > 0;
  root.style.setProperty(
    '--chat-shield-bg',
    !shieldEnabled
      ? 'transparent'
      : isLight
        ? `rgba(250, 250, 250, ${shieldOpacity / 100})`
        : `rgba(9, 10, 13, ${shieldOpacity / 100})`,
  );

  return { effectiveTheme, accentAdjusted: readableAccent.adjusted, accentRatio: readableAccent.ratio };
}
