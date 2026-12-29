import * as THREE from 'three';
import { getPortrait3dModelMeta } from './catalog.js';
import {
  PORTRAIT_3D_MODEL_IDS,
  type Portrait3dModelId,
  type Portrait3dMotionMode,
  type Portrait3dSlotOptions,
  type Portrait3dState,
} from './types.js';

const MAX_RENDER_SIZE = 512;
const MIN_RENDER_SIZE = 48;
const INITIAL_GL_SIZE = 256;
const SUBTLE_MIN_FRAME_MS = 50; // <= 20fps in 'subtle' mode
const FALLBACK_MIN_FRAME_MS = 42; // ~24fps in 2D fallback mode
const MAX_DELTA_SECONDS = 0.08;

const PLANE_SIZE = 1.26;
const PLANE_SEGMENTS = 96;
const CAMERA_FOV = 28;
const CAMERA_RADIUS = 2.02;
const CAMERA_TARGET = new THREE.Vector3(0, 0.02, 0.1);
const DEFAULT_ORBIT_YAW = 0;
const DEFAULT_ORBIT_PITCH = 0;
const MAX_ORBIT_YAW = 0.46;
const MAX_ORBIT_PITCH = 0.26;

interface LoadedPortraitAsset {
  idleTex: THREE.Texture;
  blinkTex: THREE.Texture;
  workingTex: THREE.Texture;
  waitingTex: THREE.Texture;
  depthNormalTex: THREE.Texture;
  images: {
    idle: HTMLImageElement;
    working: HTMLImageElement;
    waiting: HTMLImageElement;
  };
}

interface SmoothState {
  workBlend: number;
  waitBlend: number;
  typingWeight: number;
  leanZ: number;
  liftY: number;
  rimIntensity: number;
  screenBounce: number;
  rimR: number;
  rimG: number;
  rimB: number;
}

interface BlinkScheduler {
  nextBlinkAt: number;
  blinkStart: number;
  isDouble: boolean;
  active: boolean;
}

interface PortraitSlot {
  slotId: string;
  phaseOffset: number;
  canvas: HTMLCanvasElement;
  ctx2d: CanvasRenderingContext2D | null;
  modelId: Portrait3dModelId;
  loadedModelId: Portrait3dModelId | null;
  state: Portrait3dState;
  typing: boolean | undefined;
  offline: boolean;
  freeze: boolean;
  orbitYaw: number;
  orbitPitch: number;
  isVisible: boolean;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null;
  material: THREE.ShaderMaterial | null;
  smooth: SmoothState;
  blink: BlinkScheduler;
  snapshotCanvas: HTMLCanvasElement | null;
  snapshotKey: string | null;
  ready: boolean;
  dirty: boolean;
  loadFailed: boolean;
  loadToken: number;
  unobserveVisibility: () => void;
}

const VERTEX_SHADER = /* glsl */ `
uniform sampler2D uDepthNormal;
uniform float uBreath;
uniform float uHeadYaw;
uniform float uHeadPitch;
uniform float uHeadRoll;
uniform float uLeanZ;
uniform float uLiftY;
uniform float uTypingWeight;
uniform float uTypingPhase;

varying vec2 vUv;
varying vec3 vWorldPos;
varying float vMask;
varying float vDepth;

mat3 rotY(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat3(
     c, 0.0, s,
    0.0, 1.0, 0.0,
    -s, 0.0, c
  );
}

mat3 rotX(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat3(
    1.0, 0.0, 0.0,
    0.0,   c,  -s,
    0.0,   s,   c
  );
}

mat3 rotZ(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat3(
      c,  -s, 0.0,
      s,   c, 0.0,
    0.0, 0.0, 1.0
  );
}

void main() {
  vUv = uv;
  vec4 dn = texture2D(uDepthNormal, uv);
  float depth = dn.b;
  float mask = dn.a;
  vMask = mask;
  vDepth = depth;

  vec3 pos = position;

  // Displace foreground bust along +Z for true 3D parallax & silhouette relief
  pos.z += depth * 0.24;

  // Three.js flipY=true: uv.y=1 is top of head, uv.y=0 is bottom of shoulders
  float headWeight = smoothstep(0.30, 0.56, uv.y) * mask;
  float torsoWeight = smoothstep(0.50, 0.14, uv.y) * mask;

  // Gentle organic breathing expansion on chest/shoulders
  pos.y += uBreath * 0.0085 * torsoWeight;
  pos.z += uBreath * 0.0120 * torsoWeight;

  // Alternating L/R shoulder/clavicle typing cadence during active generation
  float shoulderSide = clamp((uv.x - 0.5) * 3.0, -1.0, 1.0);
  float leftShoulder = max(-shoulderSide, 0.0);
  float rightShoulder = max(shoulderSide, 0.0);
  float leftLift = sin(uTypingPhase) * 0.011 * leftShoulder;
  float rightLift = sin(uTypingPhase + 2.35) * 0.011 * rightShoulder;
  float chestPulse = sin(uTypingPhase * 2.0 + 0.6) * 0.006;
  pos.y += (leftLift + rightLift + chestPulse) * torsoWeight * uTypingWeight;
  pos.z += (abs(leftLift) + abs(rightLift)) * 0.65 * torsoWeight * uTypingWeight;

  // Head & neck 3D rotation around cervical pivot (positive pitch tilts nose UP)
  float rotW = 0.22 * torsoWeight + 1.0 * headWeight;
  vec3 pivot = vec3(0.0, -0.08, 0.10);
  vec3 rel = pos - pivot;
  mat3 rMat = rotY(uHeadYaw * rotW) * rotX(-uHeadPitch * rotW) * rotZ(uHeadRoll * rotW);
  pos = pivot + (rMat * rel);

  // Subtle state-driven forward lean (working/waiting) & vertical lift
  pos.z += uLeanZ * (0.45 * torsoWeight + 1.0 * headWeight);
  pos.y += uLiftY * headWeight;

  vec4 worldPos = modelMatrix * vec4(pos, 1.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uIdleTex;
uniform sampler2D uBlinkTex;
uniform sampler2D uWorkingTex;
uniform sampler2D uWaitingTex;
uniform sampler2D uDepthNormal;

uniform float uWorkBlend;
uniform float uWaitBlend;
uniform float uBlinkWeight;

uniform float uHeadYaw;
uniform float uHeadPitch;
uniform float uHeadRoll;
uniform vec3 uRimColor;
uniform float uRimIntensity;
uniform vec3 uRimDir;
uniform float uScreenBounce;
uniform float uExposure;
uniform vec3 uKeyTint;
uniform float uDesat;

varying vec2 vUv;
varying vec3 vWorldPos;
varying float vMask;
varying float vDepth;

vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linearToSrgb(vec3 c) {
  return pow(clamp(c, vec3(0.0), vec3(1.0)), vec3(1.0 / 2.2));
}

mat3 rotY(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat3(
     c, 0.0, s,
    0.0, 1.0, 0.0,
    -s, 0.0, c
  );
}

mat3 rotX(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat3(
    1.0, 0.0, 0.0,
    0.0,   c,  -s,
    0.0,   s,   c
  );
}

mat3 rotZ(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat3(
      c,  -s, 0.0,
      s,   c, 0.0,
    0.0, 0.0, 1.0
  );
}

void main() {
  vec3 idleCol = srgbToLinear(texture2D(uIdleTex, vUv).rgb);
  vec3 workCol = srgbToLinear(texture2D(uWorkingTex, vUv).rgb);
  vec3 waitCol = srgbToLinear(texture2D(uWaitingTex, vUv).rgb);
  vec3 blinkCol = srgbToLinear(texture2D(uBlinkTex, vUv).rgb);

  vec4 dn = texture2D(uDepthNormal, vUv);
  float mask = dn.a;

  // Pixel-locked expression crossfading
  vec3 col = mix(idleCol, workCol, clamp(uWorkBlend, 0.0, 1.0));
  col = mix(col, waitCol, clamp(uWaitBlend, 0.0, 1.0));
  col = mix(col, blinkCol, clamp(uBlinkWeight, 0.0, 1.0));

  // Reconstruct tangent-space normal and rotate gently with head pose
  vec2 nxy = dn.rg * 2.0 - 1.0;
  float nz = sqrt(max(0.06, 1.0 - dot(nxy, nxy)));
  vec3 N = normalize(vec3(nxy, nz));
  float headFactor = smoothstep(0.28, 0.56, vUv.y) * mask;
  mat3 nRot = rotY(uHeadYaw * (0.35 + 0.65 * headFactor))
    * rotX(-uHeadPitch * (0.35 + 0.65 * headFactor))
    * rotZ(uHeadRoll * 0.65 * headFactor);
  N = normalize(nRot * N);

  vec3 V = normalize(cameraPosition - vWorldPos);
  float ndotv = max(dot(N, V), 0.0);
  float fresnel = pow(1.0 - ndotv, 2.15) * mask;

  // Subtle key tone / exposure adjustment so skin remains natural
  col *= uKeyTint * uExposure;

  // Directional state rim light along bust silhouette
  vec3 Lrim = normalize(uRimDir);
  float rimMask = max(dot(N, Lrim), 0.0) * 0.65 + 0.35;
  float broadFresnel = pow(1.0 - ndotv, 1.85) * mask;
  col += uRimColor * uRimIntensity * max(fresnel, broadFresnel * 0.72) * rimMask;

  // Modulated cyan-emerald console screen reflection bounce across lower-front face & collar
  vec3 Lscreen = normalize(vec3(0.0, -0.52, 0.85));
  float collarFaceBand = smoothstep(0.05, 0.24, vUv.y) * (1.0 - 0.35 * smoothstep(0.56, 0.82, vUv.y));
  float screenFace = (0.32 + 0.68 * max(dot(N, Lscreen), 0.0)) * mask * collarFaceBand;
  col += vec3(0.18, 0.92, 0.82) * uScreenBounce * screenFace;

  // Subtle atmospheric studio rim wash behind foreground silhouette for waiting/working clarity
  float halo = (1.0 - mask) * smoothstep(0.0, 0.85, uRimIntensity) * 0.09;
  col += uRimColor * halo * smoothstep(0.12, 0.68, 1.0 - length(vUv - vec2(0.5, 0.45)) * 1.45);

  // Offline desaturation
  if (uDesat > 0.001) {
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(col, vec3(luma * 0.88), clamp(uDesat, 0.0, 1.0));
  }

  // Soft highlight compression to avoid clipping bright specular skin edges
  vec3 over = max(col - vec3(0.85), vec3(0.0));
  col = col / (vec3(1.0) + over * 0.45);

  gl_FragColor = vec4(linearToSrgb(col), 1.0);
}
`;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function readAvatarMotionMode(): Portrait3dMotionMode {
  if (typeof document === 'undefined') return 'full';
  const attr = document.documentElement.getAttribute('data-avatar-motion');
  if (attr === 'static' || attr === 'subtle') return attr;
  return 'full';
}

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function readDocumentHidden(): boolean {
  return typeof document !== 'undefined' ? document.hidden : false;
}

export function getEffectivePortrait3dMotionMode(): Portrait3dMotionMode {
  if (readReducedMotion()) return 'static';
  return readAvatarMotionMode();
}

function isSlotTyping(slot: PortraitSlot): boolean {
  return (
    !slot.freeze &&
    !slot.offline &&
    slot.state === 'working' &&
    (slot.typing ?? true)
  );
}

function syncSlotAttributes(slot: PortraitSlot, isFrozen: boolean, fallback2d: boolean): void {
  const { canvas } = slot;
  canvas.setAttribute('data-portrait-3d', 'true');
  canvas.setAttribute('data-portrait-model', slot.modelId);
  canvas.setAttribute('data-portrait-state', slot.state);
  canvas.dataset.portraitTyping =
    !isFrozen && isSlotTyping(slot) ? 'true' : 'false';
  canvas.setAttribute('data-portrait-offline', slot.offline ? 'true' : 'false');
  canvas.setAttribute('data-portrait-frozen', isFrozen ? 'true' : 'false');
  if (fallback2d) {
    canvas.setAttribute('data-portrait-fallback', '2d');
  } else {
    canvas.removeAttribute('data-portrait-fallback');
  }
  if (slot.ready) {
    canvas.setAttribute('data-portrait-ready', 'true');
  }
}

function computeTargetDimensions(canvas: HTMLCanvasElement): { width: number; height: number } {
  const clientW = canvas.clientWidth;
  const clientH = canvas.clientHeight;
  const attrW = Number(canvas.getAttribute('width')) || 0;
  const attrH = Number(canvas.getAttribute('height')) || 0;
  const cssW = clientW > 0 ? clientW : attrW > 0 ? attrW : 64;
  const cssH = clientH > 0 ? clientH : attrH > 0 ? attrH : 64;
  const dpr =
    typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

  const rawW = Math.max(MIN_RENDER_SIZE, Math.round(cssW * dpr));
  const rawH = Math.max(MIN_RENDER_SIZE, Math.round(cssH * dpr));
  const width = Math.min(MAX_RENDER_SIZE, Math.ceil(rawW / 32) * 32);
  const height = Math.min(MAX_RENDER_SIZE, Math.ceil(rawH / 32) * 32);
  return { width, height };
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load portrait image: ${url}`));
    img.src = url;
  });
}

function makePortraitTexture(img: HTMLImageElement): THREE.Texture {
  const tex = new THREE.Texture(img);
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = true;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function hexToRgbLinear(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

function nextBlinkPeriod(state: Portrait3dState, seed: number): number {
  const frac = ((Math.sin(seed * 12.9898 + 78.233) * 43758.5453) % 1 + 1) % 1;
  if (state === 'working') return 4.2 + frac * 1.8;
  if (state === 'waiting_approval') return 3.2 + frac * 1.6;
  return 3.6 + frac * 1.6;
}

function evalBlinkEnvelope(dtSinceStart: number): { weight: number; done: boolean } {
  // 70ms close, 35ms hold, 115ms open = 220ms total
  const closeDur = 0.07;
  const holdDur = 0.035;
  const openDur = 0.115;
  const total = closeDur + holdDur + openDur;

  if (dtSinceStart < 0) return { weight: 0, done: false };
  if (dtSinceStart < closeDur) {
    const t = dtSinceStart / closeDur;
    return { weight: t * t * (3 - 2 * t), done: false };
  }
  if (dtSinceStart < closeDur + holdDur) {
    return { weight: 1, done: false };
  }
  if (dtSinceStart < total) {
    const t = 1 - (dtSinceStart - closeDur - holdDur) / openDur;
    return { weight: t * t * (3 - 2 * t), done: false };
  }
  return { weight: 0, done: true };
}

export class Portrait3dRenderer {
  private static instance: Portrait3dRenderer | null = null;

  public static getInstance(): Portrait3dRenderer {
    if (!Portrait3dRenderer.instance) {
      Portrait3dRenderer.instance = new Portrait3dRenderer();
    }
    return Portrait3dRenderer.instance;
  }

  private slots = new Map<string, PortraitSlot>();
  private nextSlotSeq = 1;

  private glCanvas: HTMLCanvasElement | null = null;
  private glRenderer: THREE.WebGLRenderer | null = null;
  private sharedGeometry: THREE.PlaneGeometry | null = null;
  private glSize = INITIAL_GL_SIZE;
  private webglUnavailable = false;
  private contextLost = false;

  private assetCache = new Map<Portrait3dModelId, LoadedPortraitAsset>();
  private assetPromises = new Map<Portrait3dModelId, Promise<LoadedPortraitAsset>>();
  private fallbackImgCache = new Map<string, HTMLImageElement>();
  private fallbackImgPromises = new Map<string, Promise<HTMLImageElement>>();

  private rafId: number | null = null;
  private fallbackRafId: number | null = null;
  private lastTickMs = 0;
  private lastSubtleRenderMs = 0;
  private lastFallbackRenderMs = 0;
  private startTimeMs = 0;

  private docHidden = readDocumentHidden();
  private reducedMotion = readReducedMotion();
  private motionMode: Portrait3dMotionMode = readAvatarMotionMode();

  private listenersAttached = false;
  private motionMql: MediaQueryList | null = null;
  private attrObserver: MutationObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;

  private constructor() {}

  private slotUses2dFallback(slot: PortraitSlot): boolean {
    return this.webglUnavailable || this.contextLost || slot.loadFailed;
  }

  private slotNeedsFallbackLoop(slot: PortraitSlot): boolean {
    return (
      this.slotUses2dFallback(slot) &&
      !this.isSlotFrozen(slot) &&
      !slot.offline &&
      slot.isVisible &&
      !this.docHidden &&
      (slot.state === 'working' ||
        slot.state === 'waiting_approval' ||
        isSlotTyping(slot))
    );
  }

  private stopFallbackTick(): void {
    if (this.fallbackRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.fallbackRafId);
      this.fallbackRafId = null;
    }
  }

  private scheduleFallbackTick(): void {
    if (this.fallbackRafId !== null || this.docHidden) return;
    if (typeof requestAnimationFrame !== 'function') return;
    for (const slot of this.slots.values()) {
      if (this.slotNeedsFallbackLoop(slot)) {
        this.fallbackRafId = requestAnimationFrame(this.onFallbackFrame);
        return;
      }
    }
  }

  private syncFallbackSlots(redrawAll = false): void {
    let anyNeedsLoop = false;
    for (const slot of this.slots.values()) {
      if (!this.slotUses2dFallback(slot)) continue;
      if (redrawAll || slot.dirty) {
        slot.dirty = false;
        const dims = computeTargetDimensions(slot.canvas);
        this.draw2dBustFallback(slot, dims.width, dims.height);
      }
      if (this.slotNeedsFallbackLoop(slot)) {
        anyNeedsLoop = true;
      }
    }
    if (anyNeedsLoop) {
      this.scheduleFallbackTick();
    } else {
      this.stopFallbackTick();
    }
  }

  private onVisibilityChange = (): void => {
    this.docHidden = readDocumentHidden();
    if (!this.docHidden) {
      this.lastTickMs = performance.now();
      this.markAllSlotsDirty();
      this.scheduleTick();
      this.syncFallbackSlots(true);
    } else {
      if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.stopFallbackTick();
    }
  };

  private onReducedMotionChange = (ev: MediaQueryListEvent): void => {
    this.reducedMotion = ev.matches;
    this.markAllSlotsDirty();
    this.scheduleTick();
    this.syncFallbackSlots(true);
  };

  private attachGlobalListeners(): void {
    if (this.listenersAttached || typeof document === 'undefined') return;
    this.listenersAttached = true;

    document.addEventListener('visibilitychange', this.onVisibilityChange);

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.motionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = this.motionMql.matches;
      if (typeof this.motionMql.addEventListener === 'function') {
        this.motionMql.addEventListener('change', this.onReducedMotionChange);
      } else {
        this.motionMql.addListener(this.onReducedMotionChange);
      }
    }

    if (typeof MutationObserver !== 'undefined') {
      this.attrObserver = new MutationObserver(() => {
        const nextMode = readAvatarMotionMode();
        if (nextMode !== this.motionMode) {
          this.motionMode = nextMode;
          this.markAllSlotsDirty();
          this.scheduleTick();
          this.syncFallbackSlots(true);
        }
      });
      this.attrObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-avatar-motion'],
      });
    }

    if (typeof IntersectionObserver !== 'undefined') {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          let wokeAny = false;
          for (const entry of entries) {
            for (const slot of this.slots.values()) {
              if (slot.canvas === entry.target) {
                const nowVis = entry.isIntersecting || entry.intersectionRatio > 0;
                if (nowVis !== slot.isVisible) {
                  slot.isVisible = nowVis;
                  if (nowVis) {
                    slot.dirty = true;
                    wokeAny = true;
                  }
                }
              }
            }
          }
          if (wokeAny) {
            this.scheduleTick();
          }
          this.syncFallbackSlots(false);
        },
        { threshold: 0.01 },
      );
    }
  }

  private detachGlobalListenersIfIdle(): void {
    if (!this.listenersAttached || this.slots.size > 0) return;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (this.motionMql) {
      if (typeof this.motionMql.removeEventListener === 'function') {
        this.motionMql.removeEventListener('change', this.onReducedMotionChange);
      } else {
        this.motionMql.removeListener(this.onReducedMotionChange);
      }
      this.motionMql = null;
    }
    if (this.attrObserver) {
      this.attrObserver.disconnect();
      this.attrObserver = null;
    }
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }
    this.listenersAttached = false;
  }

  private observeVisibility(canvas: HTMLCanvasElement, slotId: string): () => void {
    if (!this.intersectionObserver) {
      return () => {};
    }
    const io = this.intersectionObserver;
    io.observe(canvas);
    return () => {
      try {
        io.unobserve(canvas);
      } catch {
        // Ignore
      }
      const slot = this.slots.get(slotId);
      if (slot) slot.isVisible = false;
    };
  }

  private getFallbackImageSync(slot: PortraitSlot): HTMLImageElement | null {
    const meta = getPortrait3dModelMeta(slot.modelId);
    const cachedAsset = this.assetCache.get(slot.modelId);
    if (cachedAsset) {
      return slot.state === 'working'
        ? cachedAsset.images.working
        : slot.state === 'waiting_approval'
          ? cachedAsset.images.waiting
          : cachedAsset.images.idle;
    }
    const url =
      slot.state === 'working'
        ? meta.assets.workingUrl
        : slot.state === 'waiting_approval'
          ? meta.assets.waitingUrl
          : meta.assets.idleUrl;
    return this.fallbackImgCache.get(url) ?? null;
  }

  private paint2dFallbackCanvas(
    slot: PortraitSlot,
    width: number,
    height: number,
    img: HTMLImageElement | null,
    elapsedSec = 0,
  ): void {
    const ctx = slot.ctx2d;
    if (!ctx) return;

    if (slot.canvas.width !== width || slot.canvas.height !== height) {
      slot.canvas.width = width;
      slot.canvas.height = height;
    }

    const isFrozen = this.isSlotFrozen(slot);
    const typing = isSlotTyping(slot);
    const effectiveMotion: Portrait3dMotionMode = this.reducedMotion
      ? 'static'
      : this.motionMode;
    const motionScale = effectiveMotion === 'subtle' ? 0.55 : 1.0;
    const animating =
      !isFrozen &&
      !slot.offline &&
      (slot.state === 'working' ||
        slot.state === 'waiting_approval' ||
        typing);

    const t = elapsedSec + slot.phaseOffset;
    let bobX = 0;
    let bobY = 0;
    let tiltRad = 0;

    if (animating) {
      const maxBobPx = Math.min(1.2, width * 0.008) * motionScale;
      if (typing) {
        const burstEnv = 0.55 + 0.45 * Math.sin(t * 2.1);
        bobX = Math.sin(t * 2.4) * maxBobPx * 0.85;
        bobY = Math.sin(t * 11.5) * maxBobPx * burstEnv;
        tiltRad =
          clamp(
            (Math.sin(t * 5.2) * 0.85 + Math.sin(t * 2.4) * 0.45) * motionScale,
            -1.4,
            1.4,
          ) *
          (Math.PI / 180);
      } else if (slot.state === 'working') {
        bobX = Math.sin(t * 1.8) * maxBobPx * 0.5;
        bobY = Math.sin(t * 2.6) * maxBobPx * 0.5;
        tiltRad =
          clamp(Math.sin(t * 1.5) * 0.6 * motionScale, -1.4, 1.4) *
          (Math.PI / 180);
      } else if (slot.state === 'waiting_approval') {
        bobX = Math.sin(t * 1.7) * maxBobPx * 0.45;
        bobY = -Math.abs(Math.sin(t * 2.2)) * maxBobPx * 0.55;
        tiltRad =
          clamp((0.7 + Math.sin(t * 1.55) * 0.4) * motionScale, -1.4, 1.4) *
          (Math.PI / 180);
      }
    }

    const meta = getPortrait3dModelMeta(slot.modelId);
    const rimHex = slot.offline
      ? '#64748b'
      : slot.state === 'waiting_approval'
        ? '#f59e0b'
        : slot.state === 'working'
          ? '#10b981'
          : meta.accentHex;

    ctx.clearRect(0, 0, width, height);

    if (img && img.complete && img.naturalWidth > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.clip();
      if (slot.offline) {
        ctx.filter = 'grayscale(0.75) brightness(0.84)';
      }
      ctx.imageSmoothingEnabled = true;
      if (animating) {
        const overscan = 1.04;
        const drawW = width * overscan;
        const drawH = height * overscan;
        ctx.translate(width * 0.5 + bobX, height * 0.5 + bobY);
        ctx.rotate(tiltRad);
        ctx.drawImage(img, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
      } else {
        ctx.drawImage(img, 0, 0, width, height);
      }
      ctx.restore();
    } else {
      const bg = ctx.createRadialGradient(
        width * 0.5,
        height * 0.34,
        width * 0.04,
        width * 0.5,
        height * 0.5,
        width * 0.72,
      );
      bg.addColorStop(0, '#141925');
      bg.addColorStop(1, '#070a10');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);
    }

    // Pulsing cyan-emerald console screen-bounce overlay during typing
    if (typing && !isFrozen) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 8.4);
      const bounceAlpha = (0.14 + 0.14 * pulse) * motionScale;
      const bounceGrad = ctx.createLinearGradient(0, height, 0, height * 0.32);
      bounceGrad.addColorStop(0, `rgba(46, 235, 209, ${bounceAlpha.toFixed(3)})`);
      bounceGrad.addColorStop(1, 'rgba(46, 235, 209, 0)');
      ctx.fillStyle = bounceGrad;
      ctx.fillRect(0, height * 0.32, width, height * 0.68);
    }

    // Subtle state-reactive edge rim gradient matching 3D shader feel
    const rimPulse =
      animating && typing
        ? Math.round((48 + 32 * (0.5 + 0.5 * Math.sin(t * 5.2))) * motionScale + 16)
        : animating && slot.state === 'waiting_approval'
          ? Math.round((48 + 36 * (0.5 + 0.5 * Math.sin(t * 4.8))) * motionScale + 16)
          : 64;
    const rimAlphaHex = clamp(rimPulse, 24, 128).toString(16).padStart(2, '0');
    const rimGrad = ctx.createLinearGradient(0, 0, width, height);
    rimGrad.addColorStop(0, `${rimHex}${rimAlphaHex}`);
    rimGrad.addColorStop(0.5, 'rgba(0,0,0,0)');
    rimGrad.addColorStop(1, `${rimHex}28`);
    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = Math.max(2, width * 0.032);
    ctx.strokeRect(0, 0, width, height);

    slot.ready = true;
    syncSlotAttributes(slot, isFrozen, true);
  }

  private draw2dBustFallback(slot: PortraitSlot, width: number, height: number): void {
    const meta = getPortrait3dModelMeta(slot.modelId);
    const elapsedSec =
      this.startTimeMs > 0 && typeof performance !== 'undefined'
        ? (performance.now() - this.startTimeMs) / 1000
        : 0;

    const cachedAsset = this.assetCache.get(slot.modelId);
    if (cachedAsset) {
      const img =
        slot.state === 'working'
          ? cachedAsset.images.working
          : slot.state === 'waiting_approval'
            ? cachedAsset.images.waiting
            : cachedAsset.images.idle;
      this.paint2dFallbackCanvas(slot, width, height, img, elapsedSec);
      if (this.slotNeedsFallbackLoop(slot)) {
        this.scheduleFallbackTick();
      }
      return;
    }

    const url =
      slot.state === 'working'
        ? meta.assets.workingUrl
        : slot.state === 'waiting_approval'
          ? meta.assets.waitingUrl
          : meta.assets.idleUrl;

    const cachedImg = this.fallbackImgCache.get(url);
    if (cachedImg) {
      this.paint2dFallbackCanvas(slot, width, height, cachedImg, elapsedSec);
      if (this.slotNeedsFallbackLoop(slot)) {
        this.scheduleFallbackTick();
      }
      return;
    }

    // Paint obsidian backdrop immediately so ready/fallback attributes are valid right away
    this.paint2dFallbackCanvas(slot, width, height, null, elapsedSec);
    if (this.slotNeedsFallbackLoop(slot)) {
      this.scheduleFallbackTick();
    }

    let promise = this.fallbackImgPromises.get(url);
    if (!promise) {
      promise = loadImageElement(url)
        .then((img) => {
          this.fallbackImgCache.set(url, img);
          return img;
        })
        .catch((err) => {
          this.fallbackImgPromises.delete(url);
          throw err;
        });
      this.fallbackImgPromises.set(url, promise);
    }

    const token = slot.loadToken;
    promise
      .then((img) => {
        const current = this.slots.get(slot.slotId);
        if (!current || current.loadToken !== token) return;
        const dims = computeTargetDimensions(current.canvas);
        const nowSec =
          this.startTimeMs > 0 && typeof performance !== 'undefined'
            ? (performance.now() - this.startTimeMs) / 1000
            : 0;
        this.paint2dFallbackCanvas(current, dims.width, dims.height, img, nowSec);
        if (this.slotNeedsFallbackLoop(current)) {
          this.scheduleFallbackTick();
        }
      })
      .catch(() => {
        // Obsidian backdrop already drawn safely
      });
  }

  private onFallbackFrame = (nowMs: number): void => {
    this.fallbackRafId = null;
    if (this.slots.size === 0 || this.docHidden) {
      return;
    }

    const effectiveMotion: Portrait3dMotionMode = this.reducedMotion
      ? 'static'
      : this.motionMode;
    const minFrameMs =
      effectiveMotion === 'subtle' ? SUBTLE_MIN_FRAME_MS : FALLBACK_MIN_FRAME_MS;

    if (nowMs - this.lastFallbackRenderMs < minFrameMs) {
      this.scheduleFallbackTick();
      return;
    }
    this.lastFallbackRenderMs = nowMs;
    if (this.startTimeMs <= 0) {
      this.startTimeMs = nowMs;
    }
    const elapsedSec = (nowMs - this.startTimeMs) / 1000;

    let anyNeedsLoop = false;
    for (const slot of this.slots.values()) {
      if (!this.slotNeedsFallbackLoop(slot)) continue;
      anyNeedsLoop = true;
      const dims = computeTargetDimensions(slot.canvas);
      const img = this.getFallbackImageSync(slot);
      this.paint2dFallbackCanvas(slot, dims.width, dims.height, img, elapsedSec);
    }

    if (anyNeedsLoop) {
      this.scheduleFallbackTick();
    }
  };

  private onWebGlContextLost = (ev: Event): void => {
    ev.preventDefault();
    this.contextLost = true;
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    for (const slot of this.slots.values()) {
      const dims = computeTargetDimensions(slot.canvas);
      this.draw2dBustFallback(slot, dims.width, dims.height);
    }
  };

  private onWebGlContextRestored = (): void => {
    this.contextLost = false;
    this.stopFallbackTick();
    if (this.glRenderer) {
      for (const slot of this.slots.values()) {
        slot.snapshotCanvas = null;
        slot.snapshotKey = null;
        slot.dirty = true;
      }
      this.scheduleTick();
    }
  };

  private ensureWebGl(): boolean {
    if (this.webglUnavailable || this.contextLost) return false;
    if (this.glRenderer) return true;
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      this.webglUnavailable = true;
      return false;
    }
    const hasWebGl =
      typeof window.WebGL2RenderingContext !== 'undefined' ||
      typeof window.WebGLRenderingContext !== 'undefined';
    if (!hasWebGl) {
      this.webglUnavailable = true;
      return false;
    }

    let glCanvas: HTMLCanvasElement | null = null;
    try {
      glCanvas = document.createElement('canvas');
      glCanvas.width = this.glSize;
      glCanvas.height = this.glSize;

      const glAttrs: WebGLContextAttributes = {
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      };
      const context =
        glCanvas.getContext('webgl2', glAttrs) ||
        glCanvas.getContext('webgl', glAttrs);

      if (!context || context.isContextLost()) {
        this.webglUnavailable = true;
        return false;
      }

      glCanvas.addEventListener('webglcontextlost', this.onWebGlContextLost, false);
      glCanvas.addEventListener('webglcontextrestored', this.onWebGlContextRestored, false);

      const renderer = new THREE.WebGLRenderer({
        canvas: glCanvas,
        context: context as unknown as WebGLRenderingContext,
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      });
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.setPixelRatio(1);
      renderer.setSize(this.glSize, this.glSize, false);

      this.sharedGeometry = new THREE.PlaneGeometry(
        PLANE_SIZE,
        PLANE_SIZE,
        PLANE_SEGMENTS,
        PLANE_SEGMENTS,
      );
      this.glCanvas = glCanvas;
      this.glRenderer = renderer;
      this.startTimeMs = performance.now();
      return true;
    } catch {
      if (glCanvas) {
        glCanvas.removeEventListener('webglcontextlost', this.onWebGlContextLost);
        glCanvas.removeEventListener('webglcontextrestored', this.onWebGlContextRestored);
      }
      this.webglUnavailable = true;
      this.glCanvas = null;
      this.glRenderer = null;
      return false;
    }
  }

  private ensureGlBufferSize(needed: number): void {
    if (!this.glRenderer || !this.glCanvas) return;
    const clamped = Math.min(MAX_RENDER_SIZE, Math.max(this.glSize, needed));
    if (clamped > this.glSize) {
      this.glSize = clamped;
      this.glRenderer.setSize(clamped, clamped, false);
    }
  }

  private loadModelAsset(modelId: Portrait3dModelId): Promise<LoadedPortraitAsset> {
    const cached = this.assetCache.get(modelId);
    if (cached) return Promise.resolve(cached);

    const existing = this.assetPromises.get(modelId);
    if (existing) return existing;

    const meta = getPortrait3dModelMeta(modelId);
    const { idleUrl, blinkUrl, workingUrl, waitingUrl, depthNormalUrl } = meta.assets;

    const promise = Promise.all([
      loadImageElement(idleUrl),
      loadImageElement(blinkUrl),
      loadImageElement(workingUrl),
      loadImageElement(waitingUrl),
      loadImageElement(depthNormalUrl),
    ])
      .then(([idleImg, blinkImg, workingImg, waitingImg, depthNormalImg]) => {
        const asset: LoadedPortraitAsset = {
          idleTex: makePortraitTexture(idleImg),
          blinkTex: makePortraitTexture(blinkImg),
          workingTex: makePortraitTexture(workingImg),
          waitingTex: makePortraitTexture(waitingImg),
          depthNormalTex: makePortraitTexture(depthNormalImg),
          images: {
            idle: idleImg,
            working: workingImg,
            waiting: waitingImg,
          },
        };
        this.fallbackImgCache.set(idleUrl, idleImg);
        this.fallbackImgCache.set(workingUrl, workingImg);
        this.fallbackImgCache.set(waitingUrl, waitingImg);
        this.assetCache.set(modelId, asset);
        return asset;
      })
      .catch((err) => {
        this.assetPromises.delete(modelId);
        throw err;
      });

    this.assetPromises.set(modelId, promise);
    return promise;
  }

  public preloadModel(modelId: Portrait3dModelId): Promise<void> {
    return this.loadModelAsset(modelId)
      .then(() => undefined)
      .catch(() => undefined);
  }

  public preloadAllModels(): Promise<void> {
    return Promise.all(PORTRAIT_3D_MODEL_IDS.map((id) => this.preloadModel(id))).then(
      () => undefined,
    );
  }

  private getTargetSmoothForSlot(slot: PortraitSlot): SmoothState {
    const meta = getPortrait3dModelMeta(slot.modelId);
    if (slot.offline) {
      const [r, g, b] = hexToRgbLinear('#64748b');
      return {
        workBlend: 0,
        waitBlend: 0,
        typingWeight: 0,
        leanZ: -0.015,
        liftY: -0.008,
        rimIntensity: 0.14,
        screenBounce: 0,
        rimR: r,
        rimG: g,
        rimB: b,
      };
    }

    if (slot.state === 'waiting_approval') {
      const [r, g, b] = hexToRgbLinear('#f59e0b');
      return {
        workBlend: 0,
        waitBlend: 1,
        typingWeight: 0,
        leanZ: 0.032,
        liftY: 0.014,
        rimIntensity: 0.78,
        screenBounce: 0,
        rimR: r,
        rimG: g,
        rimB: b,
      };
    }

    if (slot.state === 'working') {
      const [r, g, b] = hexToRgbLinear('#10b981');
      if (isSlotTyping(slot)) {
        return {
          workBlend: 1,
          waitBlend: 0,
          typingWeight: 1,
          leanZ: 0.064,
          liftY: -0.012,
          rimIntensity: 0.68,
          screenBounce: 0.14,
          rimR: r,
          rimG: g,
          rimB: b,
        };
      }
      return {
        workBlend: 1,
        waitBlend: 0,
        typingWeight: 0,
        leanZ: 0.042,
        liftY: -0.006,
        rimIntensity: 0.44,
        screenBounce: 0.05,
        rimR: r,
        rimG: g,
        rimB: b,
      };
    }

    const [r, g, b] = hexToRgbLinear(meta.accentHex);
    return {
      workBlend: 0,
      waitBlend: 0,
      typingWeight: 0,
      leanZ: 0,
      liftY: 0,
      rimIntensity: 0.22,
      screenBounce: 0,
      rimR: r,
      rimG: g,
      rimB: b,
    };
  }

  private attachAssetToSlot(
    slot: PortraitSlot,
    asset: LoadedPortraitAsset,
    modelId: Portrait3dModelId,
  ): void {
    if (!this.sharedGeometry) return;
    this.clearSlotModel(slot);

    const target = this.getTargetSmoothForSlot(slot);
    slot.smooth = { ...target };

    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      depthTest: true,
      depthWrite: true,
      transparent: false,
      uniforms: {
        uIdleTex: { value: asset.idleTex },
        uBlinkTex: { value: asset.blinkTex },
        uWorkingTex: { value: asset.workingTex },
        uWaitingTex: { value: asset.waitingTex },
        uDepthNormal: { value: asset.depthNormalTex },
        uBreath: { value: 0 },
        uHeadYaw: { value: 0 },
        uHeadPitch: { value: 0 },
        uHeadRoll: { value: 0 },
        uLeanZ: { value: target.leanZ },
        uLiftY: { value: target.liftY },
        uTypingWeight: { value: target.typingWeight },
        uTypingPhase: { value: 0 },
        uWorkBlend: { value: target.workBlend },
        uWaitBlend: { value: target.waitBlend },
        uBlinkWeight: { value: 0 },
        uRimColor: { value: new THREE.Color(target.rimR, target.rimG, target.rimB) },
        uRimIntensity: { value: target.rimIntensity },
        uRimDir: { value: new THREE.Vector3(-0.62, 0.52, 0.58) },
        uScreenBounce: { value: target.screenBounce },
        uExposure: { value: 1.0 },
        uKeyTint: { value: new THREE.Color(1, 1, 1) },
        uDesat: { value: slot.offline ? 0.65 : 0.0 },
      },
    });

    const mesh = new THREE.Mesh(this.sharedGeometry, material);
    mesh.frustumCulled = false;
    slot.scene.add(mesh);
    slot.mesh = mesh;
    slot.material = material;
    slot.loadedModelId = modelId;
    slot.loadFailed = false;
    slot.snapshotCanvas = null;
    slot.snapshotKey = null;
    slot.dirty = true;
    this.scheduleTick();
  }

  private clearSlotModel(slot: PortraitSlot): void {
    if (slot.mesh) {
      slot.scene.remove(slot.mesh);
      slot.mesh = null;
    }
    if (slot.material) {
      slot.material.dispose();
      slot.material = null;
    }
    slot.loadedModelId = null;
    slot.snapshotCanvas = null;
    slot.snapshotKey = null;
  }

  private updateCameraFromOrbit(slot: PortraitSlot, width: number, height: number): void {
    const yaw = clamp(slot.orbitYaw, -MAX_ORBIT_YAW, MAX_ORBIT_YAW);
    const pitch = clamp(slot.orbitPitch, -MAX_ORBIT_PITCH, MAX_ORBIT_PITCH);
    const cosP = Math.cos(pitch);
    slot.camera.position.set(
      CAMERA_TARGET.x + CAMERA_RADIUS * cosP * Math.sin(yaw),
      CAMERA_TARGET.y + CAMERA_RADIUS * Math.sin(pitch),
      CAMERA_TARGET.z + CAMERA_RADIUS * cosP * Math.cos(yaw),
    );
    slot.camera.lookAt(CAMERA_TARGET);
    const aspect = width / Math.max(1, height);
    if (Math.abs(slot.camera.aspect - aspect) > 1e-4) {
      slot.camera.aspect = aspect;
      slot.camera.updateProjectionMatrix();
    }
  }

  private updateSlotBlink(slot: PortraitSlot, elapsedSec: number, isFrozen: boolean): number {
    if (isFrozen || slot.offline) return 0;
    const b = slot.blink;

    if (!b.active && elapsedSec >= b.nextBlinkAt) {
      b.active = true;
      b.blinkStart = elapsedSec;
      const r = ((Math.sin((elapsedSec + slot.phaseOffset) * 91.37) * 10000) % 1 + 1) % 1;
      b.isDouble = r < 0.18;
    }

    if (!b.active) return 0;

    const dt = elapsedSec - b.blinkStart;
    const first = evalBlinkEnvelope(dt);
    if (!first.done) {
      return first.weight;
    }

    if (b.isDouble) {
      const gap = 0.085;
      const second = evalBlinkEnvelope(dt - (0.22 + gap));
      if (dt < 0.22 + gap) return 0;
      if (!second.done) return second.weight;
    }

    b.active = false;
    b.nextBlinkAt = elapsedSec + nextBlinkPeriod(slot.state, elapsedSec + slot.phaseOffset);
    return 0;
  }

  private updateSlotAnimation(
    slot: PortraitSlot,
    elapsedSec: number,
    dt: number,
    isFrozen: boolean,
    motionScale: number,
  ): void {
    const mat = slot.material;
    if (!mat) return;
    const u = mat.uniforms;

    const target = this.getTargetSmoothForSlot(slot);
    if (isFrozen) {
      slot.smooth = { ...target };
    } else {
      const k = 1 - Math.exp(-dt * 8.5);
      slot.smooth.workBlend += (target.workBlend - slot.smooth.workBlend) * k;
      slot.smooth.waitBlend += (target.waitBlend - slot.smooth.waitBlend) * k;
      slot.smooth.typingWeight += (target.typingWeight - slot.smooth.typingWeight) * k;
      slot.smooth.leanZ += (target.leanZ - slot.smooth.leanZ) * k;
      slot.smooth.liftY += (target.liftY - slot.smooth.liftY) * k;
      slot.smooth.rimIntensity += (target.rimIntensity - slot.smooth.rimIntensity) * k;
      slot.smooth.screenBounce += (target.screenBounce - slot.smooth.screenBounce) * k;
      slot.smooth.rimR += (target.rimR - slot.smooth.rimR) * k;
      slot.smooth.rimG += (target.rimG - slot.smooth.rimG) * k;
      slot.smooth.rimB += (target.rimB - slot.smooth.rimB) * k;
    }

    const typing = isSlotTyping(slot);
    const t = isFrozen ? 0.65 : elapsedSec + slot.phaseOffset;
    const breath = isFrozen ? 0 : Math.sin(t * 1.35) * 0.55 * motionScale;

    // Calm idle pose: gentle breathing + tight head drift
    const idleYaw = isFrozen
      ? 0
      : clamp(
          (Math.sin(t * 0.85) * 0.007 + Math.sin(t * 1.9) * 0.003) * motionScale,
          -0.01,
          0.01,
        );
    const idlePitch = isFrozen
      ? 0
      : clamp(Math.sin(t * 1.15) * 0.0055 * motionScale, -0.006, 0.006);
    const idleRoll = isFrozen ? 0 : Math.sin(t * 0.7) * 0.004 * motionScale;

    // Waiting approval pose
    const waitPitch =
      0.062 + (isFrozen ? 0 : Math.sin(t * 2.2) * 0.016 * motionScale);
    const waitRoll =
      0.044 + (isFrozen ? 0 : Math.sin(t * 1.55) * 0.02 * motionScale);
    const waitYaw = isFrozen
      ? 0.02
      : Math.sin(t * 1.75) * 0.052 * motionScale;

    // Active typing pose: forward console-focus tilt, keystroke micro-nod, screen-reading scan
    const burstEnv = 0.55 + 0.45 * Math.sin(t * 2.1);
    const microNod = Math.sin(t * 11.5) * 0.014 * burstEnv * motionScale;
    const typingPitch =
      -0.078 + (isFrozen ? 0 : microNod + Math.sin(t * 2.8) * 0.006 * motionScale);
    const typingYaw = isFrozen
      ? -0.03
      : (Math.sin(t * 2.4) * 0.072 + Math.sin(t * 5.2) * 0.022) * motionScale;
    const typingRoll = isFrozen
      ? -0.012
      : Math.sin(t * 1.45) * 0.018 * motionScale;

    // Non-typing working pose (when typing=false is explicitly passed)
    const calmWorkPitch =
      -0.048 + (isFrozen ? 0 : Math.sin(t * 2.1) * 0.008 * motionScale);
    const calmWorkYaw = isFrozen
      ? -0.02
      : Math.sin(t * 1.6) * 0.032 * motionScale;
    const calmWorkRoll = isFrozen
      ? -0.008
      : Math.sin(t * 1.1) * 0.01 * motionScale;

    const tMix = clamp(slot.smooth.typingWeight, 0, 1);
    const workYaw = calmWorkYaw + (typingYaw - calmWorkYaw) * tMix;
    const workPitch = calmWorkPitch + (typingPitch - calmWorkPitch) * tMix;
    const workRoll = calmWorkRoll + (typingRoll - calmWorkRoll) * tMix;

    const workW = clamp(slot.smooth.workBlend, 0, 1);
    const waitW = clamp(slot.smooth.waitBlend, 0, 1);
    const idleW = clamp(1 - workW - waitW, 0, 1);
    const offlineW = slot.offline ? 1 : 0;

    const headYaw = clamp(
      (idleYaw * idleW + workYaw * workW + waitYaw * waitW) * (1 - offlineW),
      -0.11,
      0.11,
    );
    const headPitch = clamp(
      (idlePitch * idleW + workPitch * workW + waitPitch * waitW) *
        (1 - offlineW) +
        -0.025 * offlineW,
      -0.1,
      0.1,
    );
    const headRoll =
      (idleRoll * idleW + workRoll * workW + waitRoll * waitW) * (1 - offlineW);

    const rimPulse = isFrozen
      ? typing
        ? 0.08
        : slot.state === 'waiting_approval' && !slot.offline
          ? 0.14
          : 0
      : Math.sin(t * 5.2) * 0.24 * motionScale * tMix +
        (0.5 + 0.5 * Math.sin(t * 4.8)) * 0.34 * motionScale * waitW;
    const bouncePulse = isFrozen
      ? 0
      : (0.5 + 0.5 * Math.sin(t * 8.4)) * 0.09 * motionScale * tMix;

    let rimDirX = -0.62;
    let rimDirY = 0.52;
    let rimDirZ = 0.58;
    let exposure = 1.0;

    if (slot.offline) {
      exposure = 0.88;
      (u.uKeyTint.value as THREE.Color).setRGB(1.0, 1.0, 1.0);
    } else if (slot.state === 'waiting_approval') {
      rimDirX = 0.55;
      rimDirY = 0.58;
      rimDirZ = 0.6;
      exposure = 1.03;
      (u.uKeyTint.value as THREE.Color).setRGB(1.02, 0.99, 0.94);
    } else if (slot.state === 'working') {
      rimDirX = -0.6;
      rimDirY = 0.48;
      rimDirZ = 0.64;
      exposure = 1.01;
      (u.uKeyTint.value as THREE.Color).setRGB(0.97, 1.0, 1.02);
    } else {
      exposure = 1.0;
      (u.uKeyTint.value as THREE.Color).setRGB(1.0, 1.0, 1.0);
    }

    const blinkWeight = this.updateSlotBlink(slot, elapsedSec, isFrozen);

    u.uBreath.value = breath;
    u.uHeadYaw.value = headYaw;
    u.uHeadPitch.value = headPitch;
    u.uHeadRoll.value = headRoll;
    u.uLeanZ.value = clamp(slot.smooth.leanZ, -0.068, 0.068);
    u.uLiftY.value = clamp(slot.smooth.liftY, -0.018, 0.018);
    u.uTypingWeight.value = isFrozen ? 0 : clamp(tMix * motionScale, 0, 1);
    u.uTypingPhase.value = isFrozen ? 0 : t * 9.5;
    u.uWorkBlend.value = slot.smooth.workBlend;
    u.uWaitBlend.value = slot.smooth.waitBlend;
    u.uBlinkWeight.value = blinkWeight;
    (u.uRimColor.value as THREE.Color).setRGB(
      slot.smooth.rimR,
      slot.smooth.rimG,
      slot.smooth.rimB,
    );
    u.uRimIntensity.value = Math.max(0, slot.smooth.rimIntensity + rimPulse);
    (u.uRimDir.value as THREE.Vector3).set(rimDirX, rimDirY, rimDirZ);
    u.uScreenBounce.value = Math.max(0, slot.smooth.screenBounce + bouncePulse);
    u.uExposure.value = exposure;
    u.uDesat.value = slot.offline ? 0.65 : 0.0;
  }

  private isSlotFrozen(slot: PortraitSlot): boolean {
    return slot.freeze || this.reducedMotion || this.motionMode === 'static';
  }

  private markAllSlotsDirty(): void {
    for (const slot of this.slots.values()) {
      slot.dirty = true;
    }
  }

  private triggerSlotLoad(slot: PortraitSlot): void {
    const modelId = slot.modelId;
    const token = ++slot.loadToken;
    this.loadModelAsset(modelId)
      .then((asset) => {
        const current = this.slots.get(slot.slotId);
        if (!current || current.loadToken !== token) return;
        this.attachAssetToSlot(current, asset, modelId);
      })
      .catch(() => {
        const current = this.slots.get(slot.slotId);
        if (!current || current.loadToken !== token) return;
        current.loadFailed = true;
        current.dirty = true;
        const dims = computeTargetDimensions(current.canvas);
        this.draw2dBustFallback(current, dims.width, dims.height);
      });
  }

  public registerSlot(options: Portrait3dSlotOptions): string {
    this.attachGlobalListeners();

    const slotId = `p3d_slot_${this.nextSlotSeq++}`;
    const phaseOffset = ((hashString(slotId) % 1000) / 1000) * Math.PI * 2;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 10);

    let ctx2d: CanvasRenderingContext2D | null = null;
    try {
      ctx2d = options.canvas.getContext('2d');
    } catch {
      ctx2d = null;
    }

    const nowSec =
      this.startTimeMs > 0 && typeof performance !== 'undefined'
        ? (performance.now() - this.startTimeMs) / 1000
        : 0;
    const initialBlinkDelay =
      1.2 + ((hashString(`${slotId}_b`) % 1000) / 1000) * 3.2;

    const slot: PortraitSlot = {
      slotId,
      phaseOffset,
      canvas: options.canvas,
      ctx2d,
      modelId: options.modelId,
      loadedModelId: null,
      state: options.state,
      typing: options.typing,
      offline: Boolean(options.offline),
      freeze: Boolean(options.freeze),
      orbitYaw: options.orbitYaw ?? DEFAULT_ORBIT_YAW,
      orbitPitch: options.orbitPitch ?? DEFAULT_ORBIT_PITCH,
      isVisible: true,
      scene,
      camera,
      mesh: null,
      material: null,
      smooth: {
        workBlend: options.state === 'working' ? 1 : 0,
        waitBlend: options.state === 'waiting_approval' ? 1 : 0,
        typingWeight:
          !options.freeze &&
          !options.offline &&
          options.state === 'working' &&
          (options.typing ?? true)
            ? 1
            : 0,
        leanZ: 0,
        liftY: 0,
        rimIntensity: 0.22,
        screenBounce: 0,
        rimR: 0.22,
        rimG: 0.74,
        rimB: 0.97,
      },
      blink: {
        nextBlinkAt: nowSec + initialBlinkDelay,
        blinkStart: 0,
        isDouble: false,
        active: false,
      },
      snapshotCanvas: null,
      snapshotKey: null,
      ready: false,
      dirty: true,
      loadFailed: false,
      loadToken: 0,
      unobserveVisibility: () => {},
    };

    slot.unobserveVisibility = this.observeVisibility(options.canvas, slotId);
    this.slots.set(slotId, slot);

    syncSlotAttributes(slot, this.isSlotFrozen(slot), false);

    if (!this.ensureWebGl()) {
      const dims = computeTargetDimensions(slot.canvas);
      this.draw2dBustFallback(slot, dims.width, dims.height);
      return slotId;
    }

    this.triggerSlotLoad(slot);
    this.scheduleTick();
    return slotId;
  }

  public updateSlot(
    slotId: string,
    patch: Partial<Omit<Portrait3dSlotOptions, 'canvas'>>,
  ): void {
    const slot = this.slots.get(slotId);
    if (!slot) return;

    let changed = false;
    let modelChanged = false;

    if (patch.modelId !== undefined && patch.modelId !== slot.modelId) {
      slot.modelId = patch.modelId;
      modelChanged = true;
      changed = true;
    }
    if (patch.state !== undefined && patch.state !== slot.state) {
      slot.state = patch.state;
      changed = true;
    }
    if ('typing' in patch && patch.typing !== slot.typing) {
      slot.typing = patch.typing;
      changed = true;
    }
    if (patch.offline !== undefined && Boolean(patch.offline) !== slot.offline) {
      slot.offline = Boolean(patch.offline);
      changed = true;
    }
    if (patch.freeze !== undefined && Boolean(patch.freeze) !== slot.freeze) {
      slot.freeze = Boolean(patch.freeze);
      changed = true;
    }
    if (patch.orbitYaw !== undefined && patch.orbitYaw !== slot.orbitYaw) {
      slot.orbitYaw = patch.orbitYaw;
      changed = true;
    }
    if (patch.orbitPitch !== undefined && patch.orbitPitch !== slot.orbitPitch) {
      slot.orbitPitch = patch.orbitPitch;
      changed = true;
    }

    if (!changed) return;

    syncSlotAttributes(
      slot,
      this.isSlotFrozen(slot),
      this.webglUnavailable || this.contextLost || slot.loadFailed,
    );

    if (modelChanged) {
      slot.snapshotCanvas = null;
      slot.snapshotKey = null;
      slot.ready = false;
      if (!this.webglUnavailable && !this.contextLost) {
        this.triggerSlotLoad(slot);
      } else {
        const dims = computeTargetDimensions(slot.canvas);
        this.draw2dBustFallback(slot, dims.width, dims.height);
      }
      return;
    }

    if (this.webglUnavailable || this.contextLost || slot.loadFailed) {
      const dims = computeTargetDimensions(slot.canvas);
      this.draw2dBustFallback(slot, dims.width, dims.height);
      if (!this.slotNeedsFallbackLoop(slot)) {
        this.syncFallbackSlots(false);
      }
      return;
    }

    slot.dirty = true;
    this.scheduleTick();
  }

  public setSlotOrbit(slotId: string, yaw: number, pitch: number): void {
    const slot = this.slots.get(slotId);
    if (!slot) return;
    const clampedYaw = clamp(yaw, -MAX_ORBIT_YAW, MAX_ORBIT_YAW);
    const clampedPitch = clamp(pitch, -MAX_ORBIT_PITCH, MAX_ORBIT_PITCH);
    if (
      Math.abs(clampedYaw - slot.orbitYaw) < 1e-4 &&
      Math.abs(clampedPitch - slot.orbitPitch) < 1e-4
    ) {
      return;
    }
    slot.orbitYaw = clampedYaw;
    slot.orbitPitch = clampedPitch;
    slot.dirty = true;
    this.scheduleTick();
  }

  public unregisterSlot(slotId: string): void {
    const slot = this.slots.get(slotId);
    if (!slot) return;
    slot.loadToken += 1;
    slot.unobserveVisibility();
    this.clearSlotModel(slot);
    slot.scene.clear();
    if (slot.snapshotCanvas) {
      slot.snapshotCanvas.width = 0;
      slot.snapshotCanvas.height = 0;
      slot.snapshotCanvas = null;
    }
    this.slots.delete(slotId);

    if (
      this.slots.size === 0 &&
      this.rafId !== null &&
      typeof cancelAnimationFrame === 'function'
    ) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    let anyNeedsFallback = false;
    for (const remaining of this.slots.values()) {
      if (this.slotNeedsFallbackLoop(remaining)) {
        anyNeedsFallback = true;
        break;
      }
    }
    if (!anyNeedsFallback) {
      this.stopFallbackTick();
    }
    this.detachGlobalListenersIfIdle();
  }

  public disposeAll(): void {
    this.stopFallbackTick();
    for (const slotId of Array.from(this.slots.keys())) {
      this.unregisterSlot(slotId);
    }
    if (this.sharedGeometry) {
      this.sharedGeometry.dispose();
      this.sharedGeometry = null;
    }
    for (const asset of this.assetCache.values()) {
      asset.idleTex.dispose();
      asset.blinkTex.dispose();
      asset.workingTex.dispose();
      asset.waitingTex.dispose();
      asset.depthNormalTex.dispose();
    }
    this.assetCache.clear();
    this.assetPromises.clear();
    this.fallbackImgCache.clear();
    this.fallbackImgPromises.clear();

    if (this.glCanvas) {
      this.glCanvas.removeEventListener('webglcontextlost', this.onWebGlContextLost);
      this.glCanvas.removeEventListener('webglcontextrestored', this.onWebGlContextRestored);
    }
    if (this.glRenderer) {
      this.glRenderer.dispose();
      this.glRenderer = null;
    }
    this.glCanvas = null;
  }

  private scheduleTick(): void {
    if (this.rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') return;
    this.rafId = requestAnimationFrame(this.onFrame);
  }

  private renderSlotToCanvas(
    slot: PortraitSlot,
    width: number,
    height: number,
    isFrozen: boolean,
  ): boolean {
    if (!this.glRenderer || !this.glCanvas || !slot.ctx2d) return false;

    this.ensureGlBufferSize(Math.max(width, height));
    if (slot.canvas.width !== width || slot.canvas.height !== height) {
      slot.canvas.width = width;
      slot.canvas.height = height;
    }

    this.updateCameraFromOrbit(slot, width, height);

    const vpY = this.glSize - height;
    this.glRenderer.setViewport(0, vpY, width, height);
    this.glRenderer.setScissor(0, vpY, width, height);
    this.glRenderer.setScissorTest(true);
    this.glRenderer.setClearColor(0x000000, 0);
    this.glRenderer.clear(true, true, true);
    this.glRenderer.render(slot.scene, slot.camera);

    slot.ctx2d.clearRect(0, 0, width, height);
    slot.ctx2d.imageSmoothingEnabled = true;
    slot.ctx2d.drawImage(this.glCanvas, 0, 0, width, height, 0, 0, width, height);

    slot.ready = true;
    syncSlotAttributes(slot, isFrozen, false);
    return true;
  }

  private onFrame = (nowMs: number): void => {
    this.rafId = null;
    if (this.slots.size === 0 || this.webglUnavailable || this.contextLost) {
      return;
    }

    const effectiveMotion: Portrait3dMotionMode = this.reducedMotion
      ? 'static'
      : this.motionMode;

    const rawDt =
      this.lastTickMs > 0
        ? Math.min(MAX_DELTA_SECONDS, (nowMs - this.lastTickMs) / 1000)
        : 0.016;
    this.lastTickMs = nowMs;

    const subtleThrottled =
      effectiveMotion === 'subtle' &&
      nowMs - this.lastSubtleRenderMs < SUBTLE_MIN_FRAME_MS;

    const elapsedSec = (nowMs - this.startTimeMs) / 1000;
    const motionScale = effectiveMotion === 'subtle' ? 0.55 : 1.0;
    let needsContinuousLoop = false;

    if (!subtleThrottled && effectiveMotion === 'subtle') {
      this.lastSubtleRenderMs = nowMs;
    }

    for (const slot of this.slots.values()) {
      if (!slot.mesh || !slot.material || slot.loadFailed) continue;

      const frozen = this.isSlotFrozen(slot);
      if (!slot.isVisible && !slot.dirty) continue;
      if (this.docHidden && !slot.dirty) continue;

      const { width, height } = computeTargetDimensions(slot.canvas);

      if (frozen) {
        const snapKey = `${slot.modelId}|${slot.state}|${isSlotTyping(slot) ? 1 : 0}|${slot.offline ? 1 : 0}|${slot.orbitYaw.toFixed(3)}|${slot.orbitPitch.toFixed(3)}|${width}x${height}`;
        if (slot.snapshotCanvas && slot.snapshotKey === snapKey && !slot.dirty) {
          continue;
        }
        if (slot.snapshotCanvas && slot.snapshotKey === snapKey && slot.ctx2d) {
          if (slot.canvas.width !== width || slot.canvas.height !== height) {
            slot.canvas.width = width;
            slot.canvas.height = height;
          }
          slot.ctx2d.clearRect(0, 0, width, height);
          slot.ctx2d.drawImage(slot.snapshotCanvas, 0, 0, width, height);
          slot.ready = true;
          slot.dirty = false;
          syncSlotAttributes(slot, true, false);
          continue;
        }

        this.updateSlotAnimation(slot, 0, 0, true, 0);
        if (this.renderSlotToCanvas(slot, width, height, true)) {
          if (typeof document !== 'undefined') {
            const snap = slot.snapshotCanvas ?? document.createElement('canvas');
            snap.width = width;
            snap.height = height;
            const sCtx = snap.getContext('2d');
            if (sCtx) {
              sCtx.clearRect(0, 0, width, height);
              sCtx.drawImage(slot.canvas, 0, 0, width, height);
              slot.snapshotCanvas = snap;
              slot.snapshotKey = snapKey;
            }
          }
          slot.dirty = false;
        }
        continue;
      }

      if (slot.isVisible && !this.docHidden) {
        needsContinuousLoop = true;
      }

      if (subtleThrottled && !slot.dirty) {
        continue;
      }

      this.updateSlotAnimation(slot, elapsedSec, rawDt, false, motionScale);
      if (this.renderSlotToCanvas(slot, width, height, false)) {
        slot.dirty = false;
      }
    }

    if (needsContinuousLoop && !this.docHidden) {
      this.scheduleTick();
    }
  };
}

export const portrait3dRenderer = Portrait3dRenderer.getInstance();

export type { PortraitSlot as Portrait3dSlotHandle };
