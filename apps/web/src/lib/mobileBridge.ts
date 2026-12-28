import { App as CapApp } from '@capacitor/app';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Clipboard } from '@capacitor/clipboard';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { Network } from '@capacitor/network';
import { StatusBar, Style } from '@capacitor/status-bar';

export function isCapacitorNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// SecureHostStore (Android EncryptedSharedPreferences + Keystore / web fallback)
// ---------------------------------------------------------------------------

export interface SecureHostStorePlugin {
  getProfiles(): Promise<{ profilesJson: string }>;
  saveProfiles(options: { profilesJson: string }): Promise<void>;
  getActiveHostId(): Promise<{ activeHostId: string | null }>;
  setActiveHostId(options: { activeHostId: string | null }): Promise<void>;
  clearAll(): Promise<void>;
  validateHostUrl(options: { url: string }): Promise<{ ok: boolean; reason?: string }>;
}

const WEB_PROFILES_KEY = 'cc_mobile_host_profiles_v1';
const WEB_ACTIVE_HOST_KEY = 'cc_mobile_active_host_id_v1';

function isAllowedCleartextHostWeb(url: string): { ok: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: 'Invalid URL format.' };
  }
  if (parsed.protocol === 'https:') return { ok: true };
  if (parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Only http:// (private LAN/Tailscale) and https:// URLs are allowed.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host.endsWith('.local')) {
    return { ok: true };
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    const c = Number(ipv4[3]);
    const d = Number(ipv4[4]);
    if (a <= 255 && b <= 255 && c <= 255 && d <= 255) {
      if (a === 10) return { ok: true };
      if (a === 127) return { ok: true };
      if (a === 172 && b >= 16 && b <= 31) return { ok: true };
      if (a === 192 && b === 168) return { ok: true };
      if (a === 100 && b >= 64 && b <= 127) return { ok: true };
    }
  }
  return { ok: false, reason: 'Plain http:// is only allowed for private LAN, Tailscale, localhost, or *.local hosts. Use https:// for public domains.' };
}

const NativeSecureHostStore = registerPlugin<SecureHostStorePlugin>('SecureHostStore');

export const SecureHostStore: SecureHostStorePlugin = {
  async getProfiles() {
    if (isNativeAndroid()) {
      return NativeSecureHostStore.getProfiles();
    }
    try {
      return { profilesJson: localStorage.getItem(WEB_PROFILES_KEY) ?? '[]' };
    } catch {
      return { profilesJson: '[]' };
    }
  },
  async saveProfiles(options) {
    if (isNativeAndroid()) {
      await NativeSecureHostStore.saveProfiles(options);
      return;
    }
    try {
      localStorage.setItem(WEB_PROFILES_KEY, options.profilesJson);
    } catch {
      // ignore storage errors
    }
  },
  async getActiveHostId() {
    if (isNativeAndroid()) {
      return NativeSecureHostStore.getActiveHostId();
    }
    try {
      return { activeHostId: localStorage.getItem(WEB_ACTIVE_HOST_KEY) || null };
    } catch {
      return { activeHostId: null };
    }
  },
  async setActiveHostId(options) {
    if (isNativeAndroid()) {
      await NativeSecureHostStore.setActiveHostId(options);
      return;
    }
    try {
      if (options.activeHostId) {
        localStorage.setItem(WEB_ACTIVE_HOST_KEY, options.activeHostId);
      } else {
        localStorage.removeItem(WEB_ACTIVE_HOST_KEY);
      }
    } catch {
      // ignore storage errors
    }
  },
  async clearAll() {
    if (isNativeAndroid()) {
      await NativeSecureHostStore.clearAll();
      return;
    }
    try {
      localStorage.removeItem(WEB_PROFILES_KEY);
      localStorage.removeItem(WEB_ACTIVE_HOST_KEY);
    } catch {
      // ignore storage errors
    }
  },
  async validateHostUrl(options) {
    if (isNativeAndroid()) {
      return NativeSecureHostStore.validateHostUrl(options);
    }
    return isAllowedCleartextHostWeb(options.url);
  },
};

// ---------------------------------------------------------------------------
// FoldableBridge (Android Jetpack WindowManager / web resize fallback)
// ---------------------------------------------------------------------------

export type DeviceSizeClass = 'compact' | 'medium' | 'expanded';
export type FoldPosture = 'flat' | 'book' | 'tabletop';

export interface HingeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DevicePostureSnapshot {
  sizeClass: DeviceSizeClass;
  posture: FoldPosture;
  hingeRect: HingeRect;
}

export interface FoldableBridgePlugin {
  getPosture(): Promise<DevicePostureSnapshot>;
  consumePendingDeepLink(): Promise<{ url: string | null }>;
  addListener(
    eventName: 'postureChanged',
    listenerFunc: (data: DevicePostureSnapshot) => void,
  ): Promise<PluginListenerHandle>;
}

const NativeFoldableBridge = registerPlugin<FoldableBridgePlugin>('FoldableBridge');

function computeFallbackPosture(): DevicePostureSnapshot {
  const width = typeof window !== 'undefined' ? window.innerWidth : 1280;
  let sizeClass: DeviceSizeClass = 'expanded';
  if (width < 600) sizeClass = 'compact';
  else if (width < 840) sizeClass = 'medium';
  return {
    sizeClass,
    posture: 'flat',
    hingeRect: { x: 0, y: 0, width: 0, height: 0 },
  };
}

export const FoldableBridge: FoldableBridgePlugin = {
  async getPosture() {
    if (isNativeAndroid()) {
      try {
        return await NativeFoldableBridge.getPosture();
      } catch {
        return computeFallbackPosture();
      }
    }
    return computeFallbackPosture();
  },
  async consumePendingDeepLink() {
    if (isNativeAndroid()) {
      try {
        return await NativeFoldableBridge.consumePendingDeepLink();
      } catch {
        return { url: null };
      }
    }
    return { url: null };
  },
  async addListener(eventName, listenerFunc) {
    if (isNativeAndroid()) {
      return NativeFoldableBridge.addListener(eventName, listenerFunc);
    }
    const onResize = () => {
      listenerFunc(computeFallbackPosture());
    };
    window.addEventListener('resize', onResize);
    return {
      remove: async () => {
        window.removeEventListener('resize', onResize);
      },
    };
  },
};

// ---------------------------------------------------------------------------
// QrScanner (Android CameraX + ML Kit Barcode Scanning)
// ---------------------------------------------------------------------------

export interface QrScannerResult {
  rawValue: string;
  format: string;
}

export interface QrScannerPlugin {
  scan(): Promise<QrScannerResult>;
}

const NativeQrScanner = registerPlugin<QrScannerPlugin>('QrScanner');

export const QrScanner: QrScannerPlugin = {
  async scan() {
    if (!isNativeAndroid()) {
      throw new Error('Native QR scanner is only available inside the Android app. Paste the pairing link or enter the code manually.');
    }
    return NativeQrScanner.scan();
  },
};

// ---------------------------------------------------------------------------
// Haptics, Clipboard, Camera, Status Bar
// ---------------------------------------------------------------------------

export async function triggerHaptic(style: 'light' | 'medium' | 'heavy' = 'light'): Promise<void> {
  if (isCapacitorNative()) {
    try {
      const impact =
        style === 'heavy'
          ? ImpactStyle.Heavy
          : style === 'medium'
            ? ImpactStyle.Medium
            : ImpactStyle.Light;
      await Haptics.impact({ style: impact });
      return;
    } catch {
      // Fall through to Vibration API
    }
  }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      const ms = style === 'heavy' ? 28 : style === 'medium' ? 16 : 8;
      navigator.vibrate(ms);
    }
  } catch {
    // Ignore unsupported vibration
  }
}

export async function readClipboardText(): Promise<string> {
  if (isCapacitorNative()) {
    try {
      const res = await Clipboard.read();
      if (typeof res.value === 'string') return res.value;
    } catch {
      // Fall through to browser clipboard API
    }
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
    return navigator.clipboard.readText();
  }
  return '';
}

export interface CapturedPhoto {
  dataBase64: string;
  mimeType: string;
  filename: string;
}

export async function captureNativePhoto(source: 'camera' | 'photos'): Promise<CapturedPhoto | null> {
  if (!isCapacitorNative()) return null;
  const photo = await Camera.getPhoto({
    quality: 92,
    allowEditing: false,
    resultType: CameraResultType.Base64,
    source: source === 'camera' ? CameraSource.Camera : CameraSource.Photos,
    correctOrientation: true,
    saveToGallery: false,
  });
  if (!photo.base64String) return null;
  const fmt = (photo.format || 'jpeg').toLowerCase();
  const mimeType = fmt === 'png' ? 'image/png' : fmt === 'webp' ? 'image/webp' : fmt === 'heic' ? 'image/heic' : 'image/jpeg';
  const ext = fmt === 'jpeg' ? 'jpg' : fmt;
  const filename = `photo-${Date.now()}.${ext}`;
  return {
    dataBase64: photo.base64String,
    mimeType,
    filename,
  };
}

export async function setDarkStatusBar(): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    await StatusBar.setStyle({ style: Style.Dark });
    if (isNativeAndroid()) {
      await StatusBar.setBackgroundColor({ color: '#090a0d' });
    }
  } catch {
    // Non-fatal if status bar plugin unavailable
  }
}

// ---------------------------------------------------------------------------
// Network & App Lifecycle Subscriptions
// ---------------------------------------------------------------------------

export function subscribeNetworkChange(
  cb: (connected: boolean, connectionType: string) => void,
): () => void {
  let disposed = false;
  let handle: PluginListenerHandle | null = null;

  if (isCapacitorNative()) {
    void Network.addListener('networkStatusChange', (status) => {
      if (!disposed) cb(status.connected, status.connectionType);
    }).then((h) => {
      if (disposed) {
        void h.remove();
      } else {
        handle = h;
      }
    });
    return () => {
      disposed = true;
      if (handle) void handle.remove();
    };
  }

  const onOnline = () => cb(true, 'unknown');
  const onOffline = () => cb(false, 'none');
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  return () => {
    disposed = true;
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
  };
}

export function subscribeAppLifecycle(cbs: {
  onResume?: () => void;
  onBackButton?: () => boolean;
  onAppUrlOpen?: (url: string) => void;
}): () => void {
  let disposed = false;
  const handles: PluginListenerHandle[] = [];

  const register = (promise: Promise<PluginListenerHandle>) => {
    void promise
      .then((h) => {
        if (disposed) void h.remove();
        else handles.push(h);
      })
      .catch(() => {});
  };

  if (isCapacitorNative()) {
    let onPairEvent: ((event: Event) => void) | null = null;
    if (cbs.onResume) {
      register(
        CapApp.addListener('appStateChange', ({ isActive }) => {
          if (isActive && !disposed) cbs.onResume?.();
        }),
      );
    }
    if (cbs.onBackButton) {
      register(
        CapApp.addListener('backButton', () => {
          if (disposed) return;
          const handled = cbs.onBackButton?.() ?? false;
          if (!handled) {
            void CapApp.minimizeApp();
          }
        }),
      );
    }
    if (cbs.onAppUrlOpen) {
      const DEDUPE_WINDOW_MS = 1500;
      let lastUrl: string | null = null;
      let lastAt = 0;
      const dispatchUrl = (raw: string | null | undefined) => {
        if (disposed || typeof raw !== 'string') return;
        const trimmed = raw.trim();
        if (!trimmed) return;
        const now = Date.now();
        if (lastUrl === trimmed && now - lastAt < DEDUPE_WINDOW_MS) return;
        lastUrl = trimmed;
        lastAt = now;
        cbs.onAppUrlOpen?.(trimmed);
      };
      register(
        CapApp.addListener('appUrlOpen', ({ url }) => {
          dispatchUrl(url);
        }),
      );
      onPairEvent = (event: Event) => {
        // Capacitor triggerWindowJSEvent copies properties directly onto the Event object,
        // while standard CustomEvent stores them under event.detail.
        const candidate =
          (event as { url?: unknown }).url ??
          (event as CustomEvent<{ url?: unknown }>).detail?.url;
        if (typeof candidate === 'string') {
          dispatchUrl(candidate);
        }
      };
      window.addEventListener('commandcenter:pair', onPairEvent);
    }
    return () => {
      disposed = true;
      for (const h of handles) void h.remove();
      if (onPairEvent) window.removeEventListener('commandcenter:pair', onPairEvent);
    };
  }

  const onVisibility = () => {
    if (!document.hidden && cbs.onResume) cbs.onResume();
  };
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    disposed = true;
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

export async function consumePendingDeepLink(): Promise<string | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await FoldableBridge.consumePendingDeepLink();
    return typeof res?.url === 'string' && res.url.trim().length > 0 ? res.url : null;
  } catch {
    return null;
  }
}

export async function minimizeAndroidApp(): Promise<void> {
  if (isCapacitorNative()) {
    try {
      await CapApp.minimizeApp();
    } catch {
      // ignore
    }
  }
}
