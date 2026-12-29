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
const IDLE_THUMB_MIN_FRAME_MS = 100; // ~10fps for settled <=64px idle thumbnails when >4 slots are active
const FALLBACK_MIN_FRAME_MS = 42; // ~24fps in 2D fallback mode
const MAX_DELTA_SECONDS = 0.08;

const PLANE_SIZE = 1.26;
const PLANE_OUTER_SIZE = 2.24;
const PLANE_SEGMENTS = 96;
const SKIRT_RINGS = 6;
const PLANE_SEGMENTS_SMALL = 28;
const SKIRT_RINGS_SMALL = 2;
const SMALL_LOD_MAX_DIM = 96;
const CAMERA_FOV = 28;
const CAMERA_RADIUS = 2.02;
const CAMERA_TARGET = new THREE.Vector3(0, 0.02, 0.1);
const DEFAULT_ORBIT_YAW = 0;
const DEFAULT_ORBIT_PITCH = 0;
const MAX_ORBIT_YAW = 0.46;
const MAX_ORBIT_PITCH = 0.26;
const DEFAULT_KEYBOARD_RANGE: readonly [number, number] = [0.12, 0.88];

function createOverscanPortraitGeometry(
  segments = PLANE_SEGMENTS,
  skirtRings = SKIRT_RINGS,
): THREE.PlaneGeometry {
  const geom = new THREE.PlaneGeometry(1, 1, segments, segments);
  const posAttr = geom.attributes.position as THREE.BufferAttribute;
  const uvAttr = geom.attributes.uv as THREE.BufferAttribute;
  const halfInner = PLANE_SIZE * 0.5;
  const halfOuter = PLANE_OUTER_SIZE * 0.5;
  const innerSegs = segments - skirtRings * 2;

  const mapGridCoord = (idx: number): number => {
    if (idx <= skirtRings) {
      const t = idx / skirtRings;
      return -halfOuter + (halfOuter - halfInner) * t;
    }
    if (idx >= segments - skirtRings) {
      const t = (idx - (segments - skirtRings)) / skirtRings;
      return halfInner + (halfOuter - halfInner) * t;
    }
    const t = (idx - skirtRings) / innerSegs;
    return -halfInner + PLANE_SIZE * t;
  };

  const stride = segments + 1;
  for (let iy = 0; iy <= segments; iy += 1) {
    // PlaneGeometry builds vertices top-to-bottom (+Y to -Y)
    const py = -mapGridCoord(iy);
    const v = py / PLANE_SIZE + 0.5;
    for (let ix = 0; ix <= segments; ix += 1) {
      const px = mapGridCoord(ix);
      const u = px / PLANE_SIZE + 0.5;
      const vertIdx = iy * stride + ix;
      posAttr.setXYZ(vertIdx, px, py, 0);
      uvAttr.setXY(vertIdx, u, v);
    }
  }
  posAttr.needsUpdate = true;
  uvAttr.needsUpdate = true;
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

interface LoadedPortraitAsset {
  idleTex: THREE.Texture;
  blinkTex: THREE.Texture;
  workingTex: THREE.Texture;
  waitingTex: THREE.Texture;
  depthNormalTex: THREE.Texture;
  typingATex: THREE.Texture;
  typingBTex: THREE.Texture;
  typingDepthNormalTex: THREE.Texture;
  images: {
    idle: HTMLImageElement;
    working: HTMLImageElement;
    waiting: HTMLImageElement;
    typingA: HTMLImageElement;
    typingB: HTMLImageElement;
  };
}

interface SmoothState {
  workBlend: number;
  waitBlend: number;
  typingWeight: number;
  typingScene: number;
  leanZ: number;
  liftY: number;
  rimIntensity: number;
  screenBounce: number;
  rimR: number;
  rimG: number;
  rimB: number;
}

interface TypingKinematics {
  leftPress: number;
  rightPress: number;
  leftKeyX: number;
  rightKeyX: number;
  leftTrail: number;
  rightTrail: number;
  leftTrailX: number;
  rightTrailX: number;
  scanYaw: number;
  nodPitch: number;
  roll: number;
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
  lastRenderMs: number;
  snapshotCanvas: HTMLCanvasElement | null;
  snapshotKey: string | null;
  ready: boolean;
  dirty: boolean;
  loadFailed: boolean;
  loadToken: number;
  unobserveVisibility: () => void;
}

const VERTEX_SHADER = /* glsl */ `
uniform sampler2D uActiveDepthNormal;
uniform float uTypingScene;
uniform float uBreath;
uniform float uHeadYaw;
uniform float uHeadPitch;
uniform float uHeadRoll;
uniform float uLeanZ;
uniform float uLiftY;
uniform float uTypingWeight;
uniform float uLeftPress;
uniform float uRightPress;
uniform float uLeftKeyX;
uniform float uRightKeyX;
uniform vec2 uKbdBounds;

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
  vec2 sUv = clamp(uv, vec2(0.002), vec2(0.998));
  float tScene = clamp(uTypingScene, 0.0, 1.0);
  vec4 dn = texture2D(uActiveDepthNormal, sUv);

  // Smoothly taper displacement to 0 in the overscan backdrop skirt so extreme orbit drags never expose void edges
  float skirtX = smoothstep(-0.04, 0.02, uv.x) * (1.0 - smoothstep(0.98, 1.04, uv.x));
  float skirtTop = 1.0 - smoothstep(0.98, 1.04, uv.y);
  float skirtBot = smoothstep(-0.10, 0.005, uv.y);
  float skirtFade = skirtX * skirtTop * skirtBot;

  // Damp depth relief slightly at the crossfade midpoint so switching bust <-> typing depth maps is seamless
  float transDamp = 1.0 - 0.55 * sin(tScene * 3.14159265);
  float depth = dn.b * skirtFade * transDamp;
  float mask = dn.a * skirtFade;
  vMask = mask;
  vDepth = depth;

  vec3 pos = position;

  // Displace foreground along +Z for true 3D parallax & silhouette relief
  pos.z += depth * mix(0.24, 0.11, tScene);

  // Three.js flipY=true: uv.y=1 is top of image, uv.y=0 is bottom (keyboard/shoulders)
  float bustHeadW = smoothstep(0.30, 0.56, sUv.y) * mask;
  float bustTorsoW = smoothstep(0.50, 0.14, sUv.y) * mask;

  // Typing workstation anatomical weights (head high: 0.52..0.94, chest: 0.25..0.54, hands: 0.10..0.28, keyboard locked < 0.095)
  float typingHeadW = smoothstep(0.50, 0.64, sUv.y) * mask;
  float typingTorsoW = smoothstep(0.56, 0.34, sUv.y) * smoothstep(0.12, 0.28, sUv.y) * mask;

  float headWeight = mix(bustHeadW, typingHeadW, tScene);
  float torsoWeight = mix(bustTorsoW, typingTorsoW, tScene);

  // Gentle organic breathing expansion on chest/shoulders
  pos.y += uBreath * mix(0.0042, 0.0050, tScene) * torsoWeight;
  pos.z += uBreath * mix(0.0060, 0.0070, tScene) * torsoWeight;

  // Articulated L/R hand, finger-strike & forearm typing kinematics (keyboard below uv.y=0.098 stays rock-solid)
  if (tScene > 0.001 && uTypingWeight > 0.001 && skirtFade > 0.01) {
    float kbdSpan = max(0.25, uKbdBounds.y - uKbdBounds.x);
    float kbdMid = (uKbdBounds.x + uKbdBounds.y) * 0.5;
    float leftHomeX = uKbdBounds.x + kbdSpan * 0.29;
    float rightHomeX = uKbdBounds.x + kbdSpan * 0.71;

    float kbdGuard = smoothstep(0.095, 0.128, sUv.y);
    float handHeightBand = kbdGuard * (1.0 - smoothstep(0.23, 0.32, sUv.y)) * skirtFade;
    float leftHandMask = handHeightBand
      * smoothstep(uKbdBounds.x + 0.01, uKbdBounds.x + 0.09, sUv.x)
      * (1.0 - smoothstep(kbdMid - 0.05, kbdMid + 0.01, sUv.x));
    float rightHandMask = handHeightBand
      * smoothstep(kbdMid - 0.01, kbdMid + 0.05, sUv.x)
      * (1.0 - smoothstep(uKbdBounds.y - 0.09, uKbdBounds.y - 0.01, sUv.x));

    float armBand = smoothstep(0.12, 0.20, sUv.y) * (1.0 - smoothstep(0.32, 0.44, sUv.y)) * mask;
    float leftArmMask = armBand * (1.0 - smoothstep(kbdMid - 0.20, kbdMid - 0.06, sUv.x));
    float rightArmMask = armBand * smoothstep(kbdMid + 0.06, kbdMid + 0.20, sUv.x);

    float act = tScene * uTypingWeight;

    // Whole-hand strike dip, wrist lift, and lateral travel toward active key column
    float leftDy = -(uLeftPress - 0.42) * 0.020 * leftHandMask - (uLeftPress - 0.42) * 0.005 * leftArmMask;
    float rightDy = -(uRightPress - 0.42) * 0.020 * rightHandMask - (uRightPress - 0.42) * 0.005 * rightArmMask;
    float leftDx = (uLeftKeyX - leftHomeX) * 0.048 * leftHandMask;
    float rightDx = (uRightKeyX - rightHomeX) * 0.048 * rightHandMask;

    // Localized individual fingertip strike impulse centered on active key column
    vec2 dLeftTip = (sUv - vec2(uLeftKeyX, 0.138)) / vec2(0.044, 0.040);
    vec2 dRightTip = (sUv - vec2(uRightKeyX, 0.138)) / vec2(0.044, 0.040);
    float leftFingerDip = exp(-dot(dLeftTip, dLeftTip)) * uLeftPress * kbdGuard * skirtFade;
    float rightFingerDip = exp(-dot(dRightTip, dRightTip)) * uRightPress * kbdGuard * skirtFade;

    pos.x += (leftDx + rightDx) * act;
    pos.y += (leftDy + rightDy - (leftFingerDip + rightFingerDip) * 0.011) * act;
    pos.z += ((uLeftPress * leftHandMask + uRightPress * rightHandMask) * 0.012 + (leftFingerDip + rightFingerDip) * 0.009) * act;
  }

  // Head & neck 3D rotation around cervical pivot (positive pitch tilts nose UP)
  float rotW = mix(0.22 * torsoWeight + 1.0 * headWeight, 0.12 * torsoWeight + 0.85 * headWeight, tScene);
  vec3 pivot = mix(vec3(0.0, -0.08, 0.10), vec3(0.0, 0.14, 0.10), tScene);
  vec3 rel = pos - pivot;
  mat3 rMat = rotY(uHeadYaw * rotW) * rotX(-uHeadPitch * rotW) * rotZ(uHeadRoll * rotW);
  pos = pivot + (rMat * rel);

  // Subtle state-driven forward lean & vertical lift
  pos.z += uLeanZ * (0.35 * torsoWeight + 0.90 * headWeight) * (1.0 - 0.55 * tScene);
  pos.y += uLiftY * headWeight * (1.0 - 0.55 * tScene);

  vec4 worldPos = modelMatrix * vec4(pos, 1.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uIdleTex;
uniform sampler2D uExprTex;
uniform sampler2D uBlinkTex;
uniform sampler2D uTypingATex;
uniform sampler2D uTypingBTex;
uniform sampler2D uActiveDepthNormal;

uniform float uExprBlend;
uniform float uBlinkWeight;
uniform float uTypingScene;
uniform float uTypingWeight;

uniform float uLeftPress;
uniform float uRightPress;
uniform float uLeftKeyX;
uniform float uRightKeyX;
uniform float uLeftTrail;
uniform float uRightTrail;
uniform float uLeftTrailX;
uniform float uRightTrailX;
uniform vec2 uKbdBounds;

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
  float tScene = clamp(uTypingScene, 0.0, 1.0);
  vec2 sUv = clamp(vUv, vec2(0.002), vec2(0.998));

  // Detect overscan backdrop skirt outside [0, 1] portrait bounds
  float inX = smoothstep(-0.012, 0.012, vUv.x) * (1.0 - smoothstep(0.988, 1.012, vUv.x));
  float inY = smoothstep(-0.012, 0.012, vUv.y) * (1.0 - smoothstep(0.988, 1.012, vUv.y));
  float inPortrait = inX * inY;

  vec4 dn = texture2D(uActiveDepthNormal, sUv);
  float mask = dn.a * inPortrait;

  // 1) Close-up bust color (scale-matched dolly pullback during Idle <-> Typing transition avoids double-head ghost)
  vec3 bustCol = vec3(0.0);
  if (tScene < 0.999) {
    vec2 bustUv = sUv;
    if (tScene > 0.001) {
      vec2 bustCenter = mix(vec2(0.5, 0.58), vec2(0.5, 0.73), tScene);
      bustUv = clamp((sUv - bustCenter) * (1.0 + tScene * 0.40) + vec2(0.5, 0.58), vec2(0.002), vec2(0.998));
    }
    vec3 idleCol = srgbToLinear(texture2D(uIdleTex, bustUv).rgb);
    vec3 exprCol = srgbToLinear(texture2D(uExprTex, bustUv).rgb);
    vec3 blinkCol = srgbToLinear(texture2D(uBlinkTex, bustUv).rgb);
    bustCol = mix(idleCol, exprCol, clamp(uExprBlend, 0.0, 1.0));
    float eyeMaskY = smoothstep(0.520, 0.538, bustUv.y) * (1.0 - smoothstep(0.654, 0.672, bustUv.y));
    float eyeMaskX = smoothstep(0.31, 0.35, bustUv.x) * (1.0 - smoothstep(0.65, 0.69, bustUv.x));
    float blinkMask = eyeMaskY * eyeMaskX * inPortrait;
    bustCol = mix(bustCol, blinkCol, clamp(uBlinkWeight, 0.0, 1.0) * blinkMask);
  }

  // 2) Workstation typing color with motion-compensated L/R hand strokes & crisp mechanical keycap LEDs
  vec3 typingCol = vec3(0.0);
  if (tScene > 0.001) {
    float kbdMid = (uKbdBounds.x + uKbdBounds.y) * 0.5;
    float leftHalf = smoothstep(kbdMid + 0.03, kbdMid - 0.03, sUv.x);
    float rightHalf = 1.0 - leftHalf;

    // Snappy pose weights: typing_a = left down / right raised; typing_b = left raised / right down
    float leftBWeight = smoothstep(0.30, 0.70, 1.0 - uLeftPress);
    float rightBWeight = smoothstep(0.30, 0.70, uRightPress);
    float handsZone = smoothstep(0.36, 0.24, sUv.y) * inPortrait;
    float poseMix = handsZone * (leftHalf * leftBWeight + rightHalf * rightBWeight);

    // Motion-compensated vertical UV advection aligns moving hands at mid-stroke to eliminate double-hand ghosting
    float advZone = smoothstep(0.32, 0.22, sUv.y) * smoothstep(0.095, 0.135, sUv.y) * inPortrait * uTypingWeight;
    float advAmp = 0.015;
    float shiftA = advZone * (
      -leftHalf * leftBWeight * advAmp +
       rightHalf * rightBWeight * advAmp
    );
    float shiftB = advZone * (
       leftHalf * (1.0 - leftBWeight) * advAmp -
       rightHalf * (1.0 - rightBWeight) * advAmp
    );
    vec2 uvA = clamp(sUv + vec2(0.0, shiftA), vec2(0.002), vec2(0.998));
    vec2 uvB = clamp(sUv + vec2(0.0, shiftB), vec2(0.002), vec2(0.998));

    vec3 tACol = srgbToLinear(texture2D(uTypingATex, uvA).rgb);
    vec3 tBCol = srgbToLinear(texture2D(uTypingBTex, uvB).rgb);
    typingCol = mix(tACol, tBCol, clamp(poseMix, 0.0, 1.0));

    // Crisp backlit mechanical keycap illumination strictly confined to the keyboard key plane
    float kbdBand = smoothstep(0.042, 0.062, sUv.y) * (1.0 - smoothstep(0.096, 0.116, sUv.y))
      * smoothstep(uKbdBounds.x, uKbdBounds.x + 0.04, sUv.x)
      * (1.0 - smoothstep(uKbdBounds.y - 0.04, uKbdBounds.y, sUv.x))
      * inPortrait;
    vec2 dL = (sUv - vec2(uLeftKeyX, 0.078)) / vec2(0.026, 0.013);
    vec2 dR = (sUv - vec2(uRightKeyX, 0.078)) / vec2(0.026, 0.013);
    vec2 dLT = (sUv - vec2(uLeftTrailX, 0.078)) / vec2(0.032, 0.015);
    vec2 dRT = (sUv - vec2(uRightTrailX, 0.078)) / vec2(0.032, 0.015);
    float keyFlare =
      exp(-dot(dL, dL)) * uLeftPress * 0.48 +
      exp(-dot(dR, dR)) * uRightPress * 0.48 +
      exp(-dot(dLT, dLT)) * uLeftTrail * 0.18 +
      exp(-dot(dRT, dRT)) * uRightTrail * 0.18;
    vec3 keyLedColor = vec3(0.14, 0.94, 0.82);
    typingCol += keyLedColor * keyFlare * kbdBand * uTypingWeight;

    // Subtle localized underside bounce on the striking fingertips (no foggy halo over wrists/torso)
    float fingerBounceBand = smoothstep(0.092, 0.108, sUv.y) * (1.0 - smoothstep(0.145, 0.175, sUv.y)) * mask;
    vec2 dLF = (sUv - vec2(uLeftKeyX, 0.118)) / vec2(0.042, 0.024);
    vec2 dRF = (sUv - vec2(uRightKeyX, 0.118)) / vec2(0.042, 0.024);
    float fingerBounce = (exp(-dot(dLF, dLF)) * uLeftPress + exp(-dot(dRF, dRF)) * uRightPress) * 0.055;
    typingCol += keyLedColor * fingerBounce * fingerBounceBand * uTypingWeight;
  }

  float sceneMix = smoothstep(0.12, 0.88, tScene);
  vec3 col = mix(bustCol, typingCol, sceneMix);

  // Seamless studio-wall extension in the overscan skirt so extreme orbit drags show zero void edges or smeared elbows
  float outX = max(0.0, abs(vUv.x - 0.5) - 0.5);
  float outY = max(0.0, abs(vUv.y - 0.5) - 0.5);
  if (outX > 0.0001) {
    vec2 wallUv = vec2(sUv.x, 0.96);
    vec3 wallCol = mix(
      srgbToLinear(texture2D(uIdleTex, wallUv).rgb),
      srgbToLinear(texture2D(uTypingATex, wallUv).rgb),
      sceneMix
    );
    float sideFade = smoothstep(0.0, 0.045, outX);
    col = mix(col, wallCol, sideFade);
  }
  float skirtDist = length(vec2(outX, outY));
  col *= mix(1.0, 0.70, smoothstep(0.0, 0.28, skirtDist));

  // Reconstruct tangent-space normal and rotate gently with head pose
  vec2 nxy = dn.rg * 2.0 - 1.0;
  float nz = sqrt(max(0.06, 1.0 - dot(nxy, nxy)));
  vec3 N = normalize(vec3(nxy, nz));
  float headFactor = mix(smoothstep(0.28, 0.56, sUv.y), smoothstep(0.50, 0.66, sUv.y), tScene) * mask;
  mat3 nRot = rotY(uHeadYaw * (0.35 + 0.65 * headFactor))
    * rotX(-uHeadPitch * (0.35 + 0.65 * headFactor))
    * rotZ(uHeadRoll * 0.65 * headFactor);
  N = normalize(nRot * N);

  vec3 V = normalize(cameraPosition - vWorldPos);
  float ndotv = max(dot(N, V), 0.0);
  float fresnel = pow(1.0 - ndotv, 2.15) * mask;

  // Subtle key tone / exposure adjustment so skin remains natural
  col *= uKeyTint * uExposure;

  // Directional state rim light along foreground silhouette (refined & restrained during typing)
  vec3 Lrim = normalize(uRimDir);
  float rimMask = max(dot(N, Lrim), 0.0) * 0.65 + 0.35;
  float broadFresnel = pow(1.0 - ndotv, 1.85) * mask;
  float rimScale = mix(1.0, 0.22, tScene);
  col += uRimColor * uRimIntensity * rimScale * max(fresnel, broadFresnel * 0.72) * rimMask;

  // Subtle cool monitor catchlight on face/collar (eliminates flat green wash while keeping live screen feel)
  vec3 Lscreen = normalize(vec3(0.0, -0.45, 0.89));
  float faceScreenBand = mix(
    smoothstep(0.05, 0.24, sUv.y) * (1.0 - 0.35 * smoothstep(0.56, 0.82, sUv.y)),
    smoothstep(0.48, 0.64, sUv.y) * (1.0 - smoothstep(0.84, 0.94, sUv.y)),
    tScene
  );
  float screenFace = (0.30 + 0.70 * max(dot(N, Lscreen), 0.0)) * mask * faceScreenBand;
  vec3 screenTint = mix(vec3(0.18, 0.92, 0.82), vec3(0.45, 0.86, 0.95), tScene);
  col += screenTint * uScreenBounce * mix(1.0, 0.28, tScene) * screenFace;

  // Subtle atmospheric studio rim wash behind foreground silhouette for waiting/working clarity
  float halo = (1.0 - mask) * inPortrait * smoothstep(0.0, 0.85, uRimIntensity) * mix(0.08, 0.010, tScene);
  col += uRimColor * halo * smoothstep(0.12, 0.68, 1.0 - length(sUv - vec2(0.5, 0.45)) * 1.45);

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

const LEFT_COL_FRACS = [0.178, 0.253, 0.332, 0.411] as const;
const RIGHT_COL_FRACS = [0.589, 0.668, 0.747, 0.822] as const;

function getModelKeyboardRange(modelId: Portrait3dModelId): readonly [number, number] {
  const meta = getPortrait3dModelMeta(modelId);
  return meta.typingKeyboardRange ?? DEFAULT_KEYBOARD_RANGE;
}

function getKeyboardColX(
  bounds: readonly [number, number],
  side: 'left' | 'right',
  colIdx: number,
): number {
  const frac =
    side === 'left'
      ? LEFT_COL_FRACS[Math.min(3, Math.max(0, colIdx))]
      : RIGHT_COL_FRACS[Math.min(3, Math.max(0, colIdx))];
  return bounds[0] + (bounds[1] - bounds[0]) * frac;
}

function stepHash(idx: number, salt: number): number {
  const x = Math.sin(idx * 127.1 + salt * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function evalKeyStrikeEnvelope(ageSteps: number): number {
  if (ageSteps < 0 || ageSteps > 1.35) return 0;
  if (ageSteps < 0.24) {
    const u = ageSteps / 0.24;
    return u * u * (3 - 2 * u);
  }
  if (ageSteps < 0.52) {
    return 1;
  }
  const u = 1 - (ageSteps - 0.52) / (1.35 - 0.52);
  return u * u * (3 - 2 * u);
}

function evalTypingKinematics(
  t: number,
  motionScale: number,
  kbdBounds: readonly [number, number] = DEFAULT_KEYBOARD_RANGE,
): TypingKinematics {
  const rate = 7.4; // ~7.4 keystrokes/sec (~88 WPM), crisp and readable at 60fps
  const stepFloat = t * rate;
  const curStep = Math.floor(stepFloat);

  let leftPress = 0;
  let rightPress = 0;
  let leftKeyX: number = getKeyboardColX(kbdBounds, 'left', 2);
  let rightKeyX: number = getKeyboardColX(kbdBounds, 'right', 1);
  let leftFound = false;
  let rightFound = false;
  let leftTrail = 0;
  let rightTrail = 0;
  let leftTrailX: number = getKeyboardColX(kbdBounds, 'left', 1);
  let rightTrailX: number = getKeyboardColX(kbdBounds, 'right', 2);

  // Scan current and recent 5 steps so overlapping L/R strokes and keycap trails feel organic
  for (let offset = 0; offset <= 5; offset += 1) {
    const sIdx = curStep - offset;
    // Brief 1-step cognitive pause once every 15 strokes (keeps every 250ms window animated)
    if (((sIdx % 15) + 15) % 15 === 13) continue;

    const age = stepFloat - sIdx;
    const rHand = stepHash(sIdx, 1.3);
    const rCol = stepHash(sIdx, 4.7);
    const isLeft = (sIdx & 1) === 0 ? rHand < 0.78 : rHand < 0.22;
    const colIdx = Math.min(3, Math.floor(rCol * 4));
    const press = evalKeyStrikeEnvelope(age);
    const trail = age >= 0.25 && age < 2.6 ? Math.exp(-(age - 0.25) * 1.65) : 0;

    if (isLeft) {
      if (!leftFound) {
        leftFound = true;
        leftKeyX = getKeyboardColX(kbdBounds, 'left', colIdx);
        leftPress = press;
      } else if (trail > leftTrail) {
        leftTrail = trail;
        leftTrailX = getKeyboardColX(kbdBounds, 'left', colIdx);
      }
      if (press > leftPress) {
        leftPress = press;
      }
    } else {
      if (!rightFound) {
        rightFound = true;
        rightKeyX = getKeyboardColX(kbdBounds, 'right', colIdx);
        rightPress = press;
      } else if (trail > rightTrail) {
        rightTrail = trail;
        rightTrailX = getKeyboardColX(kbdBounds, 'right', colIdx);
      }
      if (press > rightPress) {
        rightPress = press;
      }
    }
  }

  // Natural line-reading eye/head scan across an off-screen monitor (sweep L->R, return left)
  const linePeriod = 2.6;
  const linePhase = ((t / linePeriod) % 1 + 1) % 1;
  const scanNorm =
    linePhase < 0.82
      ? (linePhase / 0.82) * 2 - 1
      : 1 - ((linePhase - 0.82) / 0.18) * 2;
  const scanYaw = (scanNorm * 0.024 + Math.sin(t * 1.9) * 0.008) * motionScale;
  const nodPitch =
    -0.022 - ((leftPress + rightPress) * 0.0045 + Math.sin(t * 2.3) * 0.004) * motionScale;
  const roll = Math.sin(t * 1.35) * 0.011 * motionScale;

  return {
    leftPress: clamp(leftPress, 0, 1),
    rightPress: clamp(rightPress, 0, 1),
    leftKeyX,
    rightKeyX,
    leftTrail: clamp(leftTrail, 0, 1),
    rightTrail: clamp(rightTrail, 0, 1),
    leftTrailX,
    rightTrailX,
    scanYaw,
    nodPitch,
    roll,
  };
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
  private sharedSmallGeometry: THREE.PlaneGeometry | null = null;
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
  private simTimeSec = 0;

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

  private getFallbackImagesSync(slot: PortraitSlot): {
    primary: HTMLImageElement | null;
    typingB: HTMLImageElement | null;
  } {
    const meta = getPortrait3dModelMeta(slot.modelId);
    const typing = isSlotTyping(slot);
    const cachedAsset = this.assetCache.get(slot.modelId);
    if (cachedAsset) {
      if (typing) {
        return {
          primary: cachedAsset.images.typingA,
          typingB: cachedAsset.images.typingB,
        };
      }
      const primary =
        slot.state === 'working'
          ? cachedAsset.images.working
          : slot.state === 'waiting_approval'
            ? cachedAsset.images.waiting
            : cachedAsset.images.idle;
      return { primary, typingB: null };
    }
    if (typing) {
      return {
        primary: this.fallbackImgCache.get(meta.assets.typingAUrl) ?? null,
        typingB: this.fallbackImgCache.get(meta.assets.typingBUrl) ?? null,
      };
    }
    const url =
      slot.state === 'working'
        ? meta.assets.workingUrl
        : slot.state === 'waiting_approval'
          ? meta.assets.waitingUrl
          : meta.assets.idleUrl;
    return { primary: this.fallbackImgCache.get(url) ?? null, typingB: null };
  }

  private paint2dFallbackCanvas(
    slot: PortraitSlot,
    width: number,
    height: number,
    img: HTMLImageElement | null,
    elapsedSec = 0,
    typingBImg: HTMLImageElement | null = null,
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
    const kbdBounds = getModelKeyboardRange(slot.modelId);
    const kin =
      typing && !isFrozen ? evalTypingKinematics(t, motionScale, kbdBounds) : null;
    let bobX = 0;
    let bobY = 0;
    let tiltRad = 0;

    if (animating && !typing) {
      const maxBobPx = Math.min(1.2, width * 0.008) * motionScale;
      if (slot.state === 'working') {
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

      if (typing && kin) {
        // Draw workstation base frame (typingA), then independently composite L/R hand halves from typingB
        ctx.drawImage(img, 0, 0, width, height);
        if (typingBImg && typingBImg.complete && typingBImg.naturalWidth > 0) {
          const handTopY = Math.floor(height * 0.64);
          const handH = height - handTopY;
          const midX = Math.floor(width * ((kbdBounds[0] + kbdBounds[1]) * 0.5));

          const leftAlpha = clamp((1 - kin.leftPress - 0.28) / 0.44, 0, 1);
          if (leftAlpha > 0.02) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, handTopY, midX, handH);
            ctx.clip();
            ctx.globalAlpha = leftAlpha;
            ctx.drawImage(typingBImg, 0, 0, width, height);
            ctx.restore();
          }

          const rightAlpha = clamp((kin.rightPress - 0.28) / 0.44, 0, 1);
          if (rightAlpha > 0.02) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(midX, handTopY, width - midX, handH);
            ctx.clip();
            ctx.globalAlpha = rightAlpha;
            ctx.drawImage(typingBImg, 0, 0, width, height);
            ctx.restore();
          }
        }

        // Crisp illuminated keycap LED glow directly under striking left/right fingers
        const drawKeyFlare = (keyX: number, strength: number) => {
          if (strength <= 0.04) return;
          const cx = keyX * width;
          const cy = height * 0.922;
          const rad = Math.max(3, width * 0.052);
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
          const alpha = clamp(strength * 0.42 * motionScale, 0, 0.45);
          g.addColorStop(0, `rgba(48, 240, 210, ${alpha.toFixed(3)})`);
          g.addColorStop(1, 'rgba(48, 240, 210, 0)');
          ctx.fillStyle = g;
          ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
        };
        drawKeyFlare(kin.leftKeyX, kin.leftPress);
        drawKeyFlare(kin.rightKeyX, kin.rightPress);
      } else if (animating) {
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

    // Subtle state-reactive edge rim gradient matching 3D shader feel
    const rimPulse =
      animating && typing
        ? Math.round((44 + 28 * (0.5 + 0.5 * Math.sin(t * 5.2))) * motionScale + 14)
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

  private ensureFallbackImageLoaded(url: string): Promise<HTMLImageElement> {
    const cached = this.fallbackImgCache.get(url);
    if (cached) return Promise.resolve(cached);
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
    return promise;
  }

  private draw2dBustFallback(slot: PortraitSlot, width: number, height: number): void {
    const meta = getPortrait3dModelMeta(slot.modelId);
    const typing = isSlotTyping(slot);
    const elapsedSec =
      this.startTimeMs > 0 && typeof performance !== 'undefined'
        ? (performance.now() - this.startTimeMs) / 1000
        : 0;

    const { primary, typingB } = this.getFallbackImagesSync(slot);
    if (primary && (!typing || typingB)) {
      this.paint2dFallbackCanvas(slot, width, height, primary, elapsedSec, typingB);
      if (this.slotNeedsFallbackLoop(slot)) {
        this.scheduleFallbackTick();
      }
      return;
    }

    // Paint available image or obsidian backdrop immediately so ready/fallback attributes are valid right away
    this.paint2dFallbackCanvas(slot, width, height, primary, elapsedSec, typingB);
    if (this.slotNeedsFallbackLoop(slot)) {
      this.scheduleFallbackTick();
    }

    const token = slot.loadToken;
    if (typing) {
      Promise.all([
        this.ensureFallbackImageLoaded(meta.assets.typingAUrl),
        this.ensureFallbackImageLoaded(meta.assets.typingBUrl),
      ])
        .then(([imgA, imgB]) => {
          const current = this.slots.get(slot.slotId);
          if (!current || current.loadToken !== token) return;
          const dims = computeTargetDimensions(current.canvas);
          const nowSec =
            this.startTimeMs > 0 && typeof performance !== 'undefined'
              ? (performance.now() - this.startTimeMs) / 1000
              : 0;
          this.paint2dFallbackCanvas(current, dims.width, dims.height, imgA, nowSec, imgB);
          if (this.slotNeedsFallbackLoop(current)) {
            this.scheduleFallbackTick();
          }
        })
        .catch(() => {
          // Backdrop already drawn safely
        });
      return;
    }

    const url =
      slot.state === 'working'
        ? meta.assets.workingUrl
        : slot.state === 'waiting_approval'
          ? meta.assets.waitingUrl
          : meta.assets.idleUrl;

    this.ensureFallbackImageLoaded(url)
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
      const { primary, typingB } = this.getFallbackImagesSync(slot);
      this.paint2dFallbackCanvas(slot, dims.width, dims.height, primary, elapsedSec, typingB);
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

      this.sharedGeometry = createOverscanPortraitGeometry(PLANE_SEGMENTS, SKIRT_RINGS);
      this.sharedSmallGeometry = createOverscanPortraitGeometry(
        PLANE_SEGMENTS_SMALL,
        SKIRT_RINGS_SMALL,
      );
      this.glCanvas = glCanvas;
      this.glRenderer = renderer;
      this.startTimeMs = performance.now();
      this.simTimeSec = 0;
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
    const {
      idleUrl,
      blinkUrl,
      workingUrl,
      waitingUrl,
      depthNormalUrl,
      typingAUrl,
      typingBUrl,
      typingDepthNormalUrl,
    } = meta.assets;

    const promise = Promise.all([
      loadImageElement(idleUrl),
      loadImageElement(blinkUrl),
      loadImageElement(workingUrl),
      loadImageElement(waitingUrl),
      loadImageElement(depthNormalUrl),
      loadImageElement(typingAUrl),
      loadImageElement(typingBUrl),
      loadImageElement(typingDepthNormalUrl),
    ])
      .then(
        ([
          idleImg,
          blinkImg,
          workingImg,
          waitingImg,
          depthNormalImg,
          typingAImg,
          typingBImg,
          typingDepthNormalImg,
        ]) => {
          const asset: LoadedPortraitAsset = {
            idleTex: makePortraitTexture(idleImg),
            blinkTex: makePortraitTexture(blinkImg),
            workingTex: makePortraitTexture(workingImg),
            waitingTex: makePortraitTexture(waitingImg),
            depthNormalTex: makePortraitTexture(depthNormalImg),
            typingATex: makePortraitTexture(typingAImg),
            typingBTex: makePortraitTexture(typingBImg),
            typingDepthNormalTex: makePortraitTexture(typingDepthNormalImg),
            images: {
              idle: idleImg,
              working: workingImg,
              waiting: waitingImg,
              typingA: typingAImg,
              typingB: typingBImg,
            },
          };
          this.fallbackImgCache.set(idleUrl, idleImg);
          this.fallbackImgCache.set(workingUrl, workingImg);
          this.fallbackImgCache.set(waitingUrl, waitingImg);
          this.fallbackImgCache.set(typingAUrl, typingAImg);
          this.fallbackImgCache.set(typingBUrl, typingBImg);
          this.assetCache.set(modelId, asset);
          return asset;
        },
      )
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
        typingScene: 0,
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
        typingScene: 0,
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
          typingScene: 1,
          leanZ: 0.022,
          liftY: -0.004,
          rimIntensity: 0.42,
          screenBounce: 0.1,
          rimR: r,
          rimG: g,
          rimB: b,
        };
      }
      return {
        workBlend: 1,
        waitBlend: 0,
        typingWeight: 0,
        typingScene: 0,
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
      typingScene: 0,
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
    const kbdBounds = getModelKeyboardRange(modelId);
    const activeDepthTex =
      target.typingScene >= 0.5 ? asset.typingDepthNormalTex : asset.depthNormalTex;
    const activeExprTex =
      target.waitBlend >= target.workBlend ? asset.waitingTex : asset.workingTex;

    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      depthTest: true,
      depthWrite: true,
      transparent: false,
      uniforms: {
        uIdleTex: { value: asset.idleTex },
        uExprTex: { value: activeExprTex },
        uBlinkTex: { value: asset.blinkTex },
        uTypingATex: { value: asset.typingATex },
        uTypingBTex: { value: asset.typingBTex },
        uActiveDepthNormal: { value: activeDepthTex },
        uExprBlend: { value: Math.max(target.workBlend, target.waitBlend) },
        uTypingScene: { value: target.typingScene },
        uBreath: { value: 0 },
        uHeadYaw: { value: 0 },
        uHeadPitch: { value: 0 },
        uHeadRoll: { value: 0 },
        uLeanZ: { value: target.leanZ },
        uLiftY: { value: target.liftY },
        uTypingWeight: { value: target.typingWeight },
        uLeftPress: { value: 0.5 },
        uRightPress: { value: 0.5 },
        uLeftKeyX: { value: getKeyboardColX(kbdBounds, 'left', 2) },
        uRightKeyX: { value: getKeyboardColX(kbdBounds, 'right', 1) },
        uLeftTrail: { value: 0 },
        uRightTrail: { value: 0 },
        uLeftTrailX: { value: getKeyboardColX(kbdBounds, 'left', 1) },
        uRightTrailX: { value: getKeyboardColX(kbdBounds, 'right', 2) },
        uKbdBounds: { value: new THREE.Vector2(kbdBounds[0], kbdBounds[1]) },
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
    const tScene = clamp(slot.smooth.typingScene, 0, 1);
    // Pull back to radius 2.57 & center vertically so all 12 workstation models show full headroom + full keyboard
    const radius = CAMERA_RADIUS + tScene * 0.55;
    const targetY = CAMERA_TARGET.y * (1 - tScene);
    const targetZ = CAMERA_TARGET.z - tScene * 0.04;
    slot.camera.position.set(
      CAMERA_TARGET.x + radius * cosP * Math.sin(yaw),
      targetY + radius * Math.sin(pitch),
      targetZ + radius * cosP * Math.cos(yaw),
    );
    slot.camera.lookAt(CAMERA_TARGET.x, targetY, targetZ);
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
      const k = 1 - Math.exp(-dt * 12.0);
      const snap = (cur: number, dst: number, eps = 0.005): number => {
        const next = cur + (dst - cur) * k;
        return Math.abs(dst - next) < eps ? dst : next;
      };
      slot.smooth.workBlend = snap(slot.smooth.workBlend, target.workBlend);
      slot.smooth.waitBlend = snap(slot.smooth.waitBlend, target.waitBlend);
      slot.smooth.typingWeight = snap(slot.smooth.typingWeight, target.typingWeight);
      slot.smooth.typingScene = snap(slot.smooth.typingScene, target.typingScene);
      slot.smooth.leanZ = snap(slot.smooth.leanZ, target.leanZ, 0.001);
      slot.smooth.liftY = snap(slot.smooth.liftY, target.liftY, 0.001);
      slot.smooth.rimIntensity = snap(slot.smooth.rimIntensity, target.rimIntensity);
      slot.smooth.screenBounce = snap(slot.smooth.screenBounce, target.screenBounce);
      slot.smooth.rimR = snap(slot.smooth.rimR, target.rimR);
      slot.smooth.rimG = snap(slot.smooth.rimG, target.rimG);
      slot.smooth.rimB = snap(slot.smooth.rimB, target.rimB);
    }

    const typing = isSlotTyping(slot);
    const t = isFrozen ? 0.65 : elapsedSec + slot.phaseOffset;
    const breath = isFrozen ? 0 : Math.sin(t * 1.35) * 0.55 * motionScale;

    // Calm idle pose: gentle breathing + tight head drift
    const idleYaw = isFrozen
      ? 0
      : clamp(
          (Math.sin(t * 0.85) * 0.0038 + Math.sin(t * 1.9) * 0.0016) * motionScale,
          -0.0055,
          0.0055,
        );
    const idlePitch = isFrozen
      ? 0
      : clamp(Math.sin(t * 1.15) * 0.0030 * motionScale, -0.0034, 0.0034);
    const idleRoll = isFrozen ? 0 : Math.sin(t * 0.7) * 0.0022 * motionScale;

    // Waiting approval pose
    const waitPitch =
      0.062 + (isFrozen ? 0 : Math.sin(t * 2.2) * 0.016 * motionScale);
    const waitRoll =
      0.044 + (isFrozen ? 0 : Math.sin(t * 1.55) * 0.02 * motionScale);
    const waitYaw = isFrozen
      ? 0.02
      : Math.sin(t * 1.75) * 0.052 * motionScale;

    // Active workstation typing kinematics: natural hand/finger strikes, line-reading gaze, subtle focus nod
    const kbdBounds = getModelKeyboardRange(slot.modelId);
    const kin = isFrozen
      ? {
          leftPress: 1,
          rightPress: 0,
          leftKeyX: getKeyboardColX(kbdBounds, 'left', 2),
          rightKeyX: getKeyboardColX(kbdBounds, 'right', 1),
          leftTrail: 0,
          rightTrail: 0,
          leftTrailX: getKeyboardColX(kbdBounds, 'left', 1),
          rightTrailX: getKeyboardColX(kbdBounds, 'right', 2),
          scanYaw: 0,
          nodPitch: -0.014,
          roll: 0,
        }
      : evalTypingKinematics(t, motionScale, kbdBounds);

    const typingPitch = kin.nodPitch;
    const typingYaw = kin.scanYaw;
    const typingRoll = kin.roll;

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
    const tScene = clamp(slot.smooth.typingScene, 0, 1);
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

    const strikeEnergy = (kin.leftPress + kin.rightPress) * 0.5;
    const rimPulse = isFrozen
      ? slot.state === 'waiting_approval' && !slot.offline
        ? 0.14
        : 0
      : strikeEnergy * 0.10 * motionScale * tMix +
        (0.5 + 0.5 * Math.sin(t * 4.8)) * 0.34 * motionScale * waitW;
    const bouncePulse = isFrozen
      ? 0
      : (0.4 + 0.6 * strikeEnergy) * 0.06 * motionScale * tMix;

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
      (u.uKeyTint.value as THREE.Color).setRGB(0.99, 1.0, 1.01);
    } else {
      exposure = 1.0;
      (u.uKeyTint.value as THREE.Color).setRGB(1.0, 1.0, 1.0);
    }

    const blinkWeight = this.updateSlotBlink(slot, elapsedSec, isFrozen);
    const loadedAsset = slot.loadedModelId
      ? this.assetCache.get(slot.loadedModelId)
      : undefined;
    if (loadedAsset) {
      u.uActiveDepthNormal.value =
        tScene >= 0.5
          ? loadedAsset.typingDepthNormalTex
          : loadedAsset.depthNormalTex;
      u.uExprTex.value =
        waitW >= workW ? loadedAsset.waitingTex : loadedAsset.workingTex;
    }

    u.uBreath.value = breath;
    u.uHeadYaw.value = headYaw;
    u.uHeadPitch.value = headPitch;
    u.uHeadRoll.value = headRoll;
    u.uLeanZ.value = clamp(slot.smooth.leanZ, -0.068, 0.068);
    u.uLiftY.value = clamp(slot.smooth.liftY, -0.018, 0.018);
    u.uTypingScene.value = tScene;
    u.uTypingWeight.value = isFrozen ? 0 : clamp(tMix * motionScale, 0, 1);
    u.uLeftPress.value = kin.leftPress;
    u.uRightPress.value = kin.rightPress;
    u.uLeftKeyX.value = kin.leftKeyX;
    u.uRightKeyX.value = kin.rightKeyX;
    u.uLeftTrail.value = kin.leftTrail;
    u.uRightTrail.value = kin.rightTrail;
    u.uLeftTrailX.value = kin.leftTrailX;
    u.uRightTrailX.value = kin.rightTrailX;
    (u.uKbdBounds.value as THREE.Vector2).set(kbdBounds[0], kbdBounds[1]);
    u.uExprBlend.value = Math.max(workW, waitW);
    u.uBlinkWeight.value = blinkWeight;
    (u.uRimColor.value as THREE.Color).setRGB(
      slot.smooth.rimR,
      slot.smooth.rimG,
      slot.smooth.rimB,
    );
    u.uRimIntensity.value = Math.max(
      0,
      (isFrozen && typing ? 0.22 : slot.smooth.rimIntensity) + rimPulse,
    );
    (u.uRimDir.value as THREE.Vector3).set(rimDirX, rimDirY, rimDirZ);
    u.uScreenBounce.value = isFrozen
      ? 0
      : Math.max(0, slot.smooth.screenBounce + bouncePulse);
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
        typingScene:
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
        nextBlinkAt: this.simTimeSec + initialBlinkDelay,
        blinkStart: 0,
        isDouble: false,
        active: false,
      },
      lastRenderMs: 0,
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
    if (this.sharedSmallGeometry) {
      this.sharedSmallGeometry.dispose();
      this.sharedSmallGeometry = null;
    }
    for (const asset of this.assetCache.values()) {
      asset.idleTex.dispose();
      asset.blinkTex.dispose();
      asset.workingTex.dispose();
      asset.waitingTex.dispose();
      asset.depthNormalTex.dispose();
      asset.typingATex.dispose();
      asset.typingBTex.dispose();
      asset.typingDepthNormalTex.dispose();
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

    if (slot.mesh && this.sharedGeometry) {
      const targetGeom =
        Math.max(width, height) <= SMALL_LOD_MAX_DIM && this.sharedSmallGeometry
          ? this.sharedSmallGeometry
          : this.sharedGeometry;
      if (slot.mesh.geometry !== targetGeom) {
        slot.mesh.geometry = targetGeom;
      }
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
        ? Math.min(MAX_DELTA_SECONDS, Math.max(0, (nowMs - this.lastTickMs) / 1000))
        : 0.016;
    this.lastTickMs = nowMs;
    this.simTimeSec += rawDt;

    const subtleThrottled =
      effectiveMotion === 'subtle' &&
      nowMs - this.lastSubtleRenderMs < SUBTLE_MIN_FRAME_MS;

    const elapsedSec = this.simTimeSec;
    const motionScale = effectiveMotion === 'subtle' ? 0.55 : 1.0;
    const paceIdleThumbs = this.slots.size > 4;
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
          slot.lastRenderMs = nowMs;
        }
        continue;
      }

      if (slot.isVisible && !this.docHidden) {
        needsContinuousLoop = true;
      }

      if (subtleThrottled && !slot.dirty) {
        continue;
      }

      if (
        paceIdleThumbs &&
        !slot.dirty &&
        slot.ready &&
        Math.max(width, height) <= 64 &&
        slot.state === 'idle' &&
        !slot.offline &&
        !slot.blink.active &&
        slot.smooth.workBlend === 0 &&
        slot.smooth.waitBlend === 0 &&
        slot.smooth.typingWeight === 0 &&
        slot.smooth.typingScene === 0 &&
        slot.smooth.leanZ === 0 &&
        slot.smooth.liftY === 0 &&
        slot.smooth.screenBounce === 0 &&
        nowMs - slot.lastRenderMs < IDLE_THUMB_MIN_FRAME_MS
      ) {
        continue;
      }

      const slotDt =
        slot.lastRenderMs > 0
          ? Math.min(MAX_DELTA_SECONDS, Math.max(0, (nowMs - slot.lastRenderMs) / 1000))
          : rawDt;
      this.updateSlotAnimation(slot, elapsedSec, slotDt, false, motionScale);
      if (this.renderSlotToCanvas(slot, width, height, false)) {
        slot.dirty = false;
        slot.lastRenderMs = nowMs;
      }
    }

    if (needsContinuousLoop && !this.docHidden) {
      this.scheduleTick();
    }
  };
}

export const portrait3dRenderer = Portrait3dRenderer.getInstance();

export type { PortraitSlot as Portrait3dSlotHandle };
