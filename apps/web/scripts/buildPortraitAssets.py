#!/usr/bin/env python3
"""
Offline 3D Depth-Displaced Portrait Asset Compiler for Command Center.

Processes the 6 approved 1024x1024 hyper-realistic studio CGI portrait sets
(idle, blink, working, waiting) into compact 512x512 WebP bundles under:
  apps/web/src/assets/portraits3d/<modelId>/
    - idle.webp         (lossy WebP q=90, baseline neutral portrait)
    - blink.webp        (lossy WebP q=90, sub-pixel aligned & eye-band composited)
    - working.webp      (lossy WebP q=90, sub-pixel aligned & face-oval composited)
    - waiting.webp      (lossy WebP q=90, sub-pixel aligned & face-oval composited)
    - depth_normal.webp (lossless RGBA WebP: R=nx, G=ny, B=depth, A=fg mask)
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
from PIL import Image
from scipy.ndimage import (
    binary_closing,
    binary_fill_holes,
    distance_transform_edt,
    gaussian_filter,
    label,
    shift as nd_shift,
    sobel,
)

SCRIPT_DIR = Path(__file__).resolve().parent
SOURCE_DIR = Path(
    os.environ.get("CC_PORTRAIT_SOURCE_DIR", str(SCRIPT_DIR / "portrait-sources"))
)
OUT_ROOT = SCRIPT_DIR.parent / "src" / "assets" / "portraits3d"
OUT_SIZE = 512

MODEL_SOURCES: Dict[str, Dict[str, str]] = {
    "vanguard-architect": {
        "idle": "vanguard_architect_bust_1798477549016.jpg",
        "blink": "vanguard_architect_blink_1798477777749.jpg",
        "working": "vanguard_architect_working_1798477868151.jpg",
        "waiting": "vanguard_architect_waiting_1798477733718.jpg",
    },
    "atelier-strategist": {
        "idle": "atelier_strategist_bust_1798477549495.jpg",
        "blink": "atelier_strategist_blink_1798477709788.jpg",
        "working": "atelier_strategist_working_1798477723182.jpg",
        "waiting": "atelier_strategist_waiting_1798477780975.jpg",
    },
    "biolab-analyst": {
        "idle": "biolab_analyst_portrait_1798477548580.jpg",
        "blink": "biolab_analyst_blink_1798477708740.jpg",
        "working": "biolab_analyst_working_1798477714736.jpg",
        "waiting": "biolab_analyst_waiting_1798477777384.jpg",
    },
    "cyber-sentinel": {
        "idle": "cyber_sentinel_portrait_1798477550208.jpg",
        "blink": "cyber_sentinel_blink_1798477714381.jpg",
        "working": "cyber_sentinel_working_1798477778030.jpg",
        "waiting": "cyber_sentinel_waiting_1798477818395.jpg",
    },
    "nova-engineer": {
        "idle": "nova_engineer_portrait_1798477552274.jpg",
        "blink": "nova_engineer_blink_1798477710247.jpg",
        "working": "nova_engineer_working_1798477722331.jpg",
        "waiting": "nova_engineer_waiting_1798477736493.jpg",
    },
    "aegis-synth": {
        "idle": "aegis_synth_portrait_1798477552324.jpg",
        "blink": "aegis_synth_blink_1798477708932.jpg",
        "working": "aegis_synth_working_1798477780064.jpg",
        "waiting": "aegis_synth_waiting_1798477730116.jpg",
    },
    "muse-oracle": {
        "idle": "muse-oracle/idle.png",
        "blink": "muse-oracle/blink.png",
        "working": "muse-oracle/working.png",
        "waiting": "muse-oracle/waiting.png",
    },
    "solaris-muse": {
        "idle": "solaris-muse/idle.png",
        "blink": "solaris-muse/blink.png",
        "working": "solaris-muse/working.png",
        "waiting": "solaris-muse/waiting.png",
    },
    "kestrel-synth": {
        "idle": "kestrel-synth/idle.png",
        "blink": "kestrel-synth/blink.png",
        "working": "kestrel-synth/working.png",
        "waiting": "kestrel-synth/waiting.png",
    },
    "vesper-automaton": {
        "idle": "vesper-automaton/idle.png",
        "blink": "vesper-automaton/blink.png",
        "working": "vesper-automaton/working.png",
        "waiting": "vesper-automaton/waiting.png",
    },
    "helios-curator": {
        "idle": "helios-curator/idle.png",
        "blink": "helios-curator/blink.png",
        "working": "helios-curator/working.png",
        "waiting": "helios-curator/waiting.png",
    },
    "lyra-nexus": {
        "idle": "lyra-nexus/idle.png",
        "blink": "lyra-nexus/blink.png",
        "working": "lyra-nexus/working.png",
        "waiting": "lyra-nexus/waiting.png",
    },
}

SUPPORTED_SOURCE_EXTS = (".png", ".webp", ".jpg", ".jpeg")


def resolve_source_path(source_dir: Path, rel_spec: str) -> Path:
    candidate = source_dir / rel_spec
    if candidate.exists():
        return candidate
    stem = candidate.with_suffix("")
    for ext in SUPPORTED_SOURCE_EXTS:
        alt = Path(f"{stem}{ext}")
        if alt.exists():
            return alt
    # Also support flat <modelId>_<state>.<ext> naming
    model_part = Path(rel_spec).parent.name
    state_part = Path(rel_spec).stem
    if model_part:
        for ext in SUPPORTED_SOURCE_EXTS:
            flat = source_dir / f"{model_part}_{state_part}{ext}"
            if flat.exists():
                return flat
    raise FileNotFoundError(f"Missing source image: {candidate}")


def load_rgb_float(path: Path) -> np.ndarray:
    if not path.exists():
        raise FileNotFoundError(f"Missing source image: {path}")
    with Image.open(path) as img:
        rgb = img.convert("RGB").resize((OUT_SIZE, OUT_SIZE), Image.Resampling.LANCZOS)
        return np.asarray(rgb, dtype=np.float32) / 255.0


def rgb_to_luma(rgb: np.ndarray) -> np.ndarray:
    return 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]


def estimate_phase_shift(ref: np.ndarray, mov: np.ndarray) -> Tuple[float, float]:
    """Sub-pixel translation (dy, dx) to align mov onto ref via FFT phase correlation."""
    h, w = ref.shape[:2]
    y0, y1 = int(h * 0.22), int(h * 0.68)
    x0, x1 = int(w * 0.28), int(w * 0.72)

    r = rgb_to_luma(ref[y0:y1, x0:x1])
    m = rgb_to_luma(mov[y0:y1, x0:x1])
    r = r - np.mean(r)
    m = m - np.mean(m)

    # Apply Hanning window to suppress edge wrap artifacts
    wy = np.hanning(r.shape[0])[:, None]
    wx = np.hanning(r.shape[1])[None, :]
    win = wy * wx

    fr = np.fft.fft2(r * win)
    fm = np.fft.fft2(m * win)
    cross = fr * np.conj(fm)
    denom = np.maximum(np.abs(cross), 1e-8)
    corr = np.fft.ifft2(cross / denom).real

    rh, rw = corr.shape
    # Restrict search to +-6 px
    max_s = 6
    py, px = np.unravel_index(np.argmax(corr), corr.shape)
    if py > rh // 2:
        py -= rh
    if px > rw // 2:
        px -= rw

    if abs(py) > max_s or abs(px) > max_s:
        return 0.0, 0.0

    # Quadratic sub-pixel peak refinement
    def subpix(vals: Tuple[float, float, float]) -> float:
        vm, v0, vp = vals
        d = vm - 2.0 * v0 + vp
        if abs(d) < 1e-8:
            return 0.0
        return float(np.clip(0.5 * (vm - vp) / d, -0.5, 0.5))

    ry = (py) % rh
    rx = (px) % rw
    dy = float(py) + subpix(
        (float(corr[(ry - 1) % rh, rx]), float(corr[ry, rx]), float(corr[(ry + 1) % rh, rx]))
    )
    dx = float(px) + subpix(
        (float(corr[ry, (rx - 1) % rw]), float(corr[ry, rx]), float(corr[ry, (rx + 1) % rw]))
    )
    return float(np.clip(dy, -6.0, 6.0)), float(np.clip(dx, -6.0, 6.0))


def align_and_match_exposure(
    idle: np.ndarray, expr: np.ndarray
) -> Tuple[np.ndarray, Tuple[float, float], np.ndarray]:
    dy, dx = estimate_phase_shift(idle, expr)
    if abs(dy) >= 6.0 or abs(dx) >= 6.0:
        raise ValueError(
            f"Expression alignment shift out of bounds (dy={dy:+.2f}, dx={dx:+.2f}); "
            "expected abs(dy) < 6.0 and abs(dx) < 6.0"
        )
    if abs(dx) > 0.15 or abs(dy) > 0.15:
        aligned = np.empty_like(expr)
        for ch in range(3):
            aligned[..., ch] = nd_shift(expr[..., ch], shift=(dy, dx), order=3, mode="nearest")
        aligned = np.clip(aligned, 0.0, 1.0)
    else:
        aligned = expr.copy()

    # Match mean RGB inside central face region to eliminate exposure flicker
    h, w = idle.shape[:2]
    y0, y1 = int(h * 0.28), int(h * 0.64)
    x0, x1 = int(w * 0.34), int(w * 0.66)
    ref_mean = np.mean(idle[y0:y1, x0:x1], axis=(0, 1))
    mov_mean = np.maximum(np.mean(aligned[y0:y1, x0:x1], axis=(0, 1)), 1e-4)
    raw_gain = ref_mean / mov_mean
    if np.any(raw_gain < 0.85) or np.any(raw_gain > 1.18):
        raise ValueError(
            f"Gross central-face exposure drift detected: raw_gain={raw_gain.round(3).tolist()}"
        )
    if np.any(raw_gain < 0.96) or np.any(raw_gain > 1.04):
        print(
            f"  WARN: exposure raw_gain={raw_gain.round(3).tolist()} clamped to [0.96, 1.04]",
            file=sys.stderr,
        )
    gain = np.clip(raw_gain, 0.96, 1.04)
    matched = np.clip(aligned * gain[None, None, :], 0.0, 1.0)
    return matched, (dy, dx), gain


def make_blend_mask(kind: str, h: int, w: int) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    yn = yy / float(h - 1)
    xn = xx / float(w - 1)

    if kind == "blink":
        # Rounded eye-band box covering both eyes + lashes cleanly
        cx, cy = 0.50, 0.41
        rx, ry = 0.19, 0.09
        nx = np.abs(xn - cx) / rx
        ny = np.abs(yn - cy) / ry
        super_ellipse = (nx ** 4.0) + (ny ** 4.0)
        raw = (super_ellipse <= 1.0).astype(np.float32)
        mask = gaussian_filter(raw, sigma=12.0)
    else:
        # Smooth facial oval for working / waiting expressions
        cx, cy = 0.50, 0.45
        rx, ry = 0.22, 0.25
        dist = ((xn - cx) / rx) ** 2 + ((yn - cy) / ry) ** 2
        raw = (dist <= 1.0).astype(np.float32)
        mask = gaussian_filter(raw, sigma=20.0)

    max_v = float(mask.max())
    if max_v > 0:
        mask = mask / max_v
    return np.clip(mask, 0.0, 1.0)


def fit_quadratic_background(rgb: np.ndarray) -> np.ndarray:
    h, w = rgb.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    yn = (yy / float(h - 1)) * 2.0 - 1.0
    xn = (xx / float(w - 1)) * 2.0 - 1.0

    y_frac = yy / float(h - 1)
    x_frac = xx / float(w - 1)
    bg_region = (y_frac < 0.045) | ((y_frac < 0.58) & ((x_frac < 0.07) | (x_frac > 0.93)))

    features = np.stack(
        [np.ones_like(xn), xn, yn, xn * xn, xn * yn, yn * yn], axis=-1
    )
    a_mat = features[bg_region]
    bg_model = np.empty_like(rgb)
    flat_feat = features.reshape(-1, 6)

    for ch in range(3):
        b_vec = rgb[..., ch][bg_region]
        # Two-pass robust fit: reject any stray hair pixels overlapping top edge
        coeffs, *_ = np.linalg.lstsq(a_mat, b_vec, rcond=None)
        resid = np.abs(a_mat @ coeffs - b_vec)
        inliers = resid <= np.maximum(0.03, np.percentile(resid, 90))
        if np.sum(inliers) >= 200:
            coeffs, *_ = np.linalg.lstsq(a_mat[inliers], b_vec[inliers], rcond=None)
        bg_model[..., ch] = (flat_feat @ coeffs).reshape(h, w)

    return np.clip(bg_model, 0.0, 1.0)


def make_circular_structure(radius: int) -> np.ndarray:
    yy, xx = np.ogrid[-radius : radius + 1, -radius : radius + 1]
    return (xx * xx + yy * yy) <= (radius * radius)


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / max(edge1 - edge0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def build_depth_normal_map(idle_rgb: np.ndarray) -> Tuple[np.ndarray, float, float, float]:
    h, w = idle_rgb.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    yn = yy / float(h - 1)
    xn = xx / float(w - 1)

    bg = fit_quadratic_background(idle_rgb)
    dist = np.sqrt(np.sum((idle_rgb - bg) ** 2, axis=-1))

    # Interior anatomical bust seeds guarantee dark hair, eyes, and dark turtlenecks stay solid
    head_seed = (((xn - 0.50) / 0.14) ** 2 + ((yn - 0.43) / 0.18) ** 2) <= 1.0
    neck_seed = (((xn - 0.50) / 0.085) ** 2 + ((yn - 0.67) / 0.09) ** 2) <= 1.0
    # Curved shoulder arch seed (no boxy rectangle corners)
    torso_seed = (yn > 0.80 + 0.35 * ((xn - 0.50) ** 2)) & (np.abs(xn - 0.50) < 0.44)
    seed = head_seed | neck_seed | torso_seed

    fg_raw = (dist > 0.050) | seed

    # Keep the connected component anchored at the bottom-center torso
    labeled, num_features = label(fg_raw)
    if num_features > 0:
        anchor_region = labeled[int(h * 0.85) : h, int(w * 0.35) : int(w * 0.65)]
        nonzero = anchor_region[anchor_region > 0]
        if nonzero.size > 0:
            counts = np.bincount(nonzero)
            main_label = int(np.argmax(counts))
            fg = labeled == main_label
        else:
            sizes = np.bincount(labeled.ravel())[1:]
            fg = labeled == (int(np.argmax(sizes)) + 1)
    else:
        fg = seed

    fg = binary_closing(fg, structure=make_circular_structure(4))
    fg = binary_fill_holes(fg)
    # Remove thin vignette spikes outside the head/hair silhouette
    fg = gaussian_filter(fg.astype(np.float32), sigma=2.0)
    mask = np.clip(fg, 0.0, 1.0)

    # Calibrated anatomical bust depth field (0..1)
    # 1. Head dome centered at (0.50, 0.42)
    head_r2 = ((xn - 0.50) / 0.22) ** 2 + ((yn - 0.42) / 0.26) ** 2
    head_dome = np.sqrt(np.clip(1.0 - head_r2, 0.0, 1.0)) * 0.85

    # 2. Sculpted nose bridge & tip
    nose = np.exp(-(((xn - 0.50) / 0.045) ** 2 + ((yn - 0.47) / 0.095) ** 2)) * 0.13

    # 3. Subtle brow, cheekbones, and chin fullness
    brow = np.exp(-(((xn - 0.50) / 0.125) ** 2 + ((yn - 0.365) / 0.042) ** 2)) * 0.045
    cheek_l = np.exp(-(((xn - 0.405) / 0.068) ** 2 + ((yn - 0.475) / 0.060) ** 2)) * 0.048
    cheek_r = np.exp(-(((xn - 0.595) / 0.068) ** 2 + ((yn - 0.475) / 0.060) ** 2)) * 0.048
    chin = np.exp(-(((xn - 0.50) / 0.065) ** 2 + ((yn - 0.575) / 0.052) ** 2)) * 0.045

    # 4. Recessed neck cylinder
    neck_x = np.sqrt(np.clip(1.0 - ((xn - 0.50) / 0.12) ** 2, 0.0, 1.0))
    neck_band = np.exp(-(((yn - 0.68) / 0.10) ** 2))
    neck_depth = 0.48 * neck_x * neck_band

    # 5. Broad curved shoulders tapering smoothly toward outer edges
    shoulder_w = smoothstep(0.66, 0.77, yn)
    shoulder_curve = np.clip(1.0 - np.abs(xn - 0.50) / 0.52, 0.0, 1.0)
    shoulder_depth = (0.30 + 0.28 * (shoulder_curve ** 0.75)) * shoulder_w

    d_anat = np.maximum.reduce(
        [head_dome + nose + brow + cheek_l + cheek_r + chin, neck_depth, shoulder_depth]
    )
    d_anat = np.clip(d_anat, 0.0, 1.0)

    # Silhouette distance rolloff so edges taper softly without 3D cliffs
    edt = distance_transform_edt(mask > 0.35).astype(np.float32)
    d_sil = np.sqrt(np.clip(edt / 68.0, 0.0, 1.0))

    # Subtle shape-from-shading relief so eyelids, brows, lips, glasses & seams catch light
    luma = rgb_to_luma(idle_rgb)
    d_sfs = np.clip(
        (gaussian_filter(luma, sigma=3.0) - gaussian_filter(luma, sigma=16.0)) * 0.22,
        -0.04,
        0.04,
    )

    depth = mask * np.clip(0.66 * d_anat + 0.34 * d_sil + d_sfs, 0.0, 1.0)
    depth = gaussian_filter(depth, sigma=1.8)
    depth = np.clip(depth, 0.0, 1.0)

    # Tangent-space normal map in OpenGL UV orientation (v=1 is top of image)
    # sobel(axis=1) = d/dx (rightward +), sobel(axis=0) = d/dy_row (downward + = -d/dv)
    gx_depth = sobel(depth, axis=1) / 8.0
    gy_depth = sobel(depth, axis=0) / 8.0
    gx_luma = sobel(gaussian_filter(luma, sigma=0.8), axis=1) / 8.0
    gy_luma = sobel(gaussian_filter(luma, sigma=0.8), axis=0) / 8.0

    # For OpenGL normals: nx = -dDepth/du, ny = -dDepth/dv = +dDepth/dy_row
    nx = (-gx_depth * 5.2) + (-gx_luma * 0.65 * mask)
    ny = (+gy_depth * 5.2) + (+gy_luma * 0.65 * mask)
    nz = np.ones_like(depth)

    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    nx *= inv_len
    ny *= inv_len
    nz *= inv_len

    rgba = np.empty((h, w, 4), dtype=np.uint8)
    rgba[..., 0] = np.clip((nx * 0.5 + 0.5) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgba[..., 1] = np.clip((ny * 0.5 + 0.5) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgba[..., 2] = np.clip(depth * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(mask * 255.0 + 0.5, 0, 255).astype(np.uint8)

    mask_cov = float(np.mean(mask > 0.5))
    return rgba, mask_cov, float(depth.min()), float(depth.max())


def build_typing_depth_normal_map(typing_rgb: np.ndarray, out_size: int = 256) -> Tuple[np.ndarray, float, float, float]:
    """Build a calibrated 3D depth+normal map for the medium-close desk typing workstation pose."""
    u8 = np.clip(typing_rgb * 255.0 + 0.5, 0, 255).astype(np.uint8)
    small = np.asarray(
        Image.fromarray(u8, mode="RGB").resize((out_size, out_size), Image.Resampling.LANCZOS),
        dtype=np.float32,
    ) / 255.0

    h, w = small.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    yn = yy / float(h - 1)
    xn = xx / float(w - 1)

    bg = fit_quadratic_background(small)
    dist = np.sqrt(np.sum((small - bg) ** 2, axis=-1))

    # Medium-close workstation silhouette seeds: head, neck, curved torso/shoulder arch, hands & keyboard desk
    head_seed = (((xn - 0.50) / 0.125) ** 2 + ((yn - 0.255) / 0.172) ** 2) <= 1.0
    neck_seed = (((xn - 0.50) / 0.068) ** 2 + ((yn - 0.45) / 0.068) ** 2) <= 1.0
    torso_seed = (
        (yn >= 0.51 + 0.58 * ((xn - 0.50) ** 2))
        & (yn <= 0.94)
        & (np.abs(xn - 0.50) < 0.37)
    )
    hands_seed = (yn > 0.78) & (yn < 0.95) & (np.abs(xn - 0.50) < 0.38)
    desk_seed = yn > 0.895
    seed = head_seed | neck_seed | torso_seed | hands_seed | desk_seed

    fg_raw = (dist > 0.056) | seed

    labeled, num_features = label(fg_raw)
    if num_features > 0:
        anchor_region = labeled[int(h * 0.85) : h, int(w * 0.30) : int(w * 0.70)]
        nonzero = anchor_region[anchor_region > 0]
        if nonzero.size > 0:
            counts = np.bincount(nonzero)
            main_label = int(np.argmax(counts))
            fg = labeled == main_label
        else:
            sizes = np.bincount(labeled.ravel())[1:]
            fg = labeled == (int(np.argmax(sizes)) + 1)
    else:
        fg = seed

    fg = binary_closing(fg, structure=make_circular_structure(3))
    fg = binary_fill_holes(fg)
    fg = gaussian_filter(fg.astype(np.float32), sigma=2.2)
    mask = np.clip(fg, 0.0, 1.0)

    # 1. Head dome centered around (0.50, 0.27)
    head_r2 = ((xn - 0.50) / 0.165) ** 2 + ((yn - 0.27) / 0.195) ** 2
    head_dome = np.sqrt(np.clip(1.0 - head_r2, 0.0, 1.0)) * 0.78
    nose = np.exp(-(((xn - 0.50) / 0.035) ** 2 + ((yn - 0.31) / 0.065) ** 2)) * 0.11

    # 2. Recessed neck cylinder
    neck_x = np.sqrt(np.clip(1.0 - ((xn - 0.50) / 0.095) ** 2, 0.0, 1.0))
    neck_band = np.exp(-(((yn - 0.455) / 0.07) ** 2))
    neck_depth = 0.44 * neck_x * neck_band

    # 3. Torso & shoulders (y: 0.48..0.88)
    torso_w = smoothstep(0.45, 0.56, yn) * (1.0 - 0.25 * smoothstep(0.84, 0.96, yn))
    torso_curve = np.clip(1.0 - np.abs(xn - 0.50) / 0.48, 0.0, 1.0)
    torso_depth = (0.34 + 0.28 * (torso_curve ** 0.7)) * torso_w

    # 4. Protruding forearms & hands in foreground (closest to camera!)
    left_hand = np.exp(-(((xn - 0.33) / 0.13) ** 2 + ((yn - 0.84) / 0.095) ** 2)) * 0.94
    right_hand = np.exp(-(((xn - 0.68) / 0.13) ** 2 + ((yn - 0.84) / 0.095) ** 2)) * 0.94

    # 5. Keyboard slab + front desk edge in immediate foreground
    kbd_depth = smoothstep(0.88, 0.93, yn) * (0.72 + 0.20 * (1.0 - np.clip(np.abs(xn - 0.50) / 0.48, 0.0, 1.0)))

    d_anat = np.maximum.reduce([head_dome + nose, neck_depth, torso_depth, left_hand, right_hand, kbd_depth])
    d_anat = np.clip(d_anat, 0.0, 1.0)

    edt = distance_transform_edt(mask > 0.35).astype(np.float32)
    d_sil = np.sqrt(np.clip(edt / 36.0, 0.0, 1.0))

    luma = rgb_to_luma(small)
    d_sfs = np.clip(
        (gaussian_filter(luma, sigma=2.0) - gaussian_filter(luma, sigma=10.0)) * 0.20,
        -0.04,
        0.04,
    )

    depth = mask * np.clip(0.72 * d_anat + 0.28 * d_sil + d_sfs, 0.0, 1.0)
    depth = gaussian_filter(depth, sigma=1.2)
    depth = np.clip(depth, 0.0, 1.0)

    gx_depth = sobel(depth, axis=1) / 8.0
    gy_depth = sobel(depth, axis=0) / 8.0
    gx_luma = sobel(gaussian_filter(luma, sigma=0.7), axis=1) / 8.0
    gy_luma = sobel(gaussian_filter(luma, sigma=0.7), axis=0) / 8.0

    nx = (-gx_depth * 4.6) + (-gx_luma * 0.55 * mask)
    ny = (+gy_depth * 4.6) + (+gy_luma * 0.55 * mask)
    nz = np.ones_like(depth)

    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    nx *= inv_len
    ny *= inv_len
    nz *= inv_len

    rgba = np.empty((h, w, 4), dtype=np.uint8)
    rgba[..., 0] = np.clip((nx * 0.5 + 0.5) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgba[..., 1] = np.clip((ny * 0.5 + 0.5) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgba[..., 2] = np.clip(depth * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(mask * 255.0 + 0.5, 0, 255).astype(np.uint8)

    mask_cov = float(np.mean(mask > 0.5))
    return rgba, mask_cov, float(depth.min()), float(depth.max())


def make_typing_hands_mask(h: int, w: int) -> np.ndarray:
    """Smooth lower-body/hands/keyboard blend mask so face, hair & upper shoulders stay 100% locked."""
    yy = np.arange(h, dtype=np.float32)[:, None] / float(h - 1)
    mask_1d = smoothstep(0.58, 0.70, yy)
    return np.repeat(mask_1d, w, axis=1)


def align_typing_pair(typing_a: np.ndarray, typing_b: np.ndarray) -> Tuple[np.ndarray, Tuple[float, float], np.ndarray]:
    """Align typing_b onto typing_a using the upper head/shoulders region and match exposure."""
    h, w = typing_a.shape[:2]
    y0, y1 = int(h * 0.12), int(h * 0.54)
    x0, x1 = int(w * 0.25), int(w * 0.75)

    r = rgb_to_luma(typing_a[y0:y1, x0:x1])
    m = rgb_to_luma(typing_b[y0:y1, x0:x1])
    r = r - np.mean(r)
    m = m - np.mean(m)

    wy = np.hanning(r.shape[0])[:, None]
    wx = np.hanning(r.shape[1])[None, :]
    win = wy * wx

    fr = np.fft.fft2(r * win)
    fm = np.fft.fft2(m * win)
    cross = fr * np.conj(fm)
    corr = np.fft.ifft2(cross / np.maximum(np.abs(cross), 1e-8)).real

    rh, rw = corr.shape
    py, px = np.unravel_index(np.argmax(corr), corr.shape)
    if py > rh // 2:
        py -= rh
    if px > rw // 2:
        px -= rw
    dy = float(np.clip(py, -6.0, 6.0))
    dx = float(np.clip(px, -6.0, 6.0))

    if abs(dx) > 0.15 or abs(dy) > 0.15:
        aligned = np.empty_like(typing_b)
        for ch in range(3):
            aligned[..., ch] = nd_shift(typing_b[..., ch], shift=(dy, dx), order=3, mode="nearest")
        aligned = np.clip(aligned, 0.0, 1.0)
    else:
        aligned = typing_b.copy()

    # Exposure match over upper torso/face to keep skin tone & desk brightness identical
    ref_mean = np.mean(typing_a[y0:y1, x0:x1], axis=(0, 1))
    mov_mean = np.maximum(np.mean(aligned[y0:y1, x0:x1], axis=(0, 1)), 1e-4)
    gain = np.clip(ref_mean / mov_mean, 0.95, 1.05)
    matched = np.clip(aligned * gain[None, None, :], 0.0, 1.0)
    return matched, (dy, dx), gain


def resolve_typing_source(typing_dir: Path, model_id: str, variant: str) -> Path:
    slug_us = model_id.replace("-", "_")
    candidates = [
        typing_dir / model_id / f"typing_{variant}",
        typing_dir / f"typing_{variant}_{slug_us}",
        typing_dir / f"{model_id}_typing_{variant}",
    ]
    for stem in candidates:
        for ext in SUPPORTED_SOURCE_EXTS:
            p = Path(f"{stem}{ext}")
            if p.exists():
                return p
    # Also match timestamped generated images like typing_a_vanguard_architect_1798515747784.jpg
    for pattern in (f"typing_{variant}_{slug_us}_*", f"test_{slug_us.split('_')[0]}_typing_{variant}*"):
        matches = sorted(typing_dir.glob(pattern))
        for m in matches:
            if m.suffix.lower() in SUPPORTED_SOURCE_EXTS:
                return m
    raise FileNotFoundError(f"Missing typing_{variant} source for {model_id} in {typing_dir}")


def save_webp_rgb(arr: np.ndarray, out_path: Path, quality: int = 90) -> int:
    u8 = np.clip(arr * 255.0 + 0.5, 0, 255).astype(np.uint8)
    img = Image.fromarray(u8, mode="RGB")
    img.save(out_path, format="WEBP", quality=quality, method=6)
    return out_path.stat().st_size


def save_webp_rgba_lossless(rgba: np.ndarray, out_path: Path) -> int:
    img = Image.fromarray(rgba, mode="RGBA")
    img.save(out_path, format="WEBP", lossless=True, method=6)
    return out_path.stat().st_size


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Compile Command Center 3D depth-displaced portrait WebP assets."
    )
    parser.add_argument(
        "--only",
        type=str,
        default="",
        help="Comma-separated list of model IDs to compile (skips all others).",
    )
    parser.add_argument(
        "--typing-only",
        action="store_true",
        help="Compile only typing_a.webp, typing_b.webp, and typing_depth_normal.webp assets.",
    )
    parser.add_argument(
        "--rebuild-typing-depth",
        action="store_true",
        help="Rebuild typing_depth_normal.webp directly from compiled typing_a.webp assets.",
    )
    parser.add_argument(
        "--typing-source-dir",
        type=str,
        default="",
        help="Directory containing raw typing_a / typing_b images.",
    )
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> None:
    args = parse_args(argv)
    if args.only.strip():
        selected_ids = [m.strip() for m in args.only.split(",") if m.strip()]
        unknown = [m for m in selected_ids if m not in MODEL_SOURCES]
        if unknown:
            raise ValueError(f"Unknown model IDs in --only: {unknown}")
        selected_items = [(m, MODEL_SOURCES[m]) for m in selected_ids]
    else:
        selected_items = list(MODEL_SOURCES.items())

    OUT_ROOT.mkdir(parents=True, exist_ok=True)

    if args.rebuild_typing_depth:
        total_bytes = 0
        for model_id, _ in selected_items:
            model_dir = OUT_ROOT / model_id
            typing_a = load_rgb_float(model_dir / "typing_a.webp")
            tdn_rgba, mask_cov, d_min, d_max = build_typing_depth_normal_map(typing_a, out_size=256)
            tdn_bytes = save_webp_rgba_lossless(tdn_rgba, model_dir / "typing_depth_normal.webp")
            total_bytes += tdn_bytes
            print(
                f"[{model_id}] typing_depth_normal={tdn_bytes/1024:.1f}KB "
                f"mask={mask_cov*100:.1f}% depth=[{d_min:.2f},{d_max:.2f}]"
            )
        print(
            f"\nREBUILT TYPING DEPTH/NORMAL MAPS FOR {len(selected_items)}/{len(MODEL_SOURCES)} MODELS — "
            f"TOTAL: {total_bytes/1024:.1f}KB"
        )
        return

    if args.typing_only:
        t_dir = Path(args.typing_source_dir) if args.typing_source_dir.strip() else SOURCE_DIR
        hands_mask = make_typing_hands_mask(OUT_SIZE, OUT_SIZE)[..., None]
        total_bytes = 0
        for model_id, _ in selected_items:
            model_dir = OUT_ROOT / model_id
            model_dir.mkdir(parents=True, exist_ok=True)

            src_a = resolve_typing_source(t_dir, model_id, "a")
            src_b = resolve_typing_source(t_dir, model_id, "b")

            typing_a = load_rgb_float(src_a)
            typing_b_raw = load_rgb_float(src_b)
            matched_b, (dy, dx), gain = align_typing_pair(typing_a, typing_b_raw)
            typing_b = np.clip(typing_a * (1.0 - hands_mask) + matched_b * hands_mask, 0.0, 1.0)

            a_bytes = save_webp_rgb(typing_a, model_dir / "typing_a.webp", quality=88)
            b_bytes = save_webp_rgb(typing_b, model_dir / "typing_b.webp", quality=88)

            tdn_rgba, mask_cov, d_min, d_max = build_typing_depth_normal_map(typing_a, out_size=256)
            tdn_bytes = save_webp_rgba_lossless(tdn_rgba, model_dir / "typing_depth_normal.webp")

            model_bytes = a_bytes + b_bytes + tdn_bytes
            total_bytes += model_bytes
            hand_diff = float(np.mean(np.abs(typing_a[int(OUT_SIZE * 0.72) :, :, :] - typing_b[int(OUT_SIZE * 0.72) :, :, :])))
            print(
                f"[{model_id}] typing={model_bytes/1024:.1f}KB "
                f"(a={a_bytes/1024:.1f}KB b={b_bytes/1024:.1f}KB dn={tdn_bytes/1024:.1f}KB) "
                f"shift=({dy:+.1f},{dx:+.1f}) g={float(np.mean(gain)):.3f} handDelta={hand_diff:.4f} "
                f"mask={mask_cov*100:.1f}% depth=[{d_min:.2f},{d_max:.2f}]"
            )
        print(
            f"\nCOMPILED TYPING ASSETS FOR {len(selected_items)}/{len(MODEL_SOURCES)} MODELS — "
            f"TOTAL: {total_bytes/1024:.1f}KB ({total_bytes/(1024*1024):.2f} MB)"
        )
        return

    blink_mask = make_blend_mask("blink", OUT_SIZE, OUT_SIZE)[..., None]
    expr_mask = make_blend_mask("expression", OUT_SIZE, OUT_SIZE)[..., None]

    total_bytes = 0
    for model_id, mapping in selected_items:
        model_dir = OUT_ROOT / model_id
        model_dir.mkdir(parents=True, exist_ok=True)

        idle = load_rgb_float(resolve_source_path(SOURCE_DIR, mapping["idle"]))
        idle_bytes = save_webp_rgb(idle, model_dir / "idle.webp", quality=90)

        expr_sizes = {"idle": idle_bytes}
        shift_logs = []

        for key in ("blink", "working", "waiting"):
            raw_expr = load_rgb_float(resolve_source_path(SOURCE_DIR, mapping[key]))
            matched, (dy, dx), gain = align_and_match_exposure(idle, raw_expr)
            assert abs(dy) < 6.0 and abs(dx) < 6.0, (
                f"{model_id}/{key}: alignment shift out of bounds (dy={dy:+.2f}, dx={dx:+.2f})"
            )
            assert np.all((gain >= 0.96) & (gain <= 1.04)), (
                f"{model_id}/{key}: gain out of [0.96, 1.04]: {gain}"
            )
            blend = blink_mask if key == "blink" else expr_mask
            composited = np.clip(idle * (1.0 - blend) + matched * blend, 0.0, 1.0)
            expr_sizes[key] = save_webp_rgb(composited, model_dir / f"{key}.webp", quality=90)
            g_mean = float(np.mean(gain))
            shift_logs.append(f"{key}(dy={dy:+.2f},dx={dx:+.2f},g={g_mean:.3f})")

        dn_rgba, mask_cov, d_min, d_max = build_depth_normal_map(idle)
        dn_bytes = save_webp_rgba_lossless(dn_rgba, model_dir / "depth_normal.webp")

        assert 0.30 <= mask_cov <= 0.85, (
            f"{model_id}: mask coverage {mask_cov:.3f} outside [0.30, 0.85]"
        )
        assert d_max > 0.75, f"{model_id}: depth max {d_max:.3f} <= 0.75"

        model_bytes = sum(expr_sizes.values()) + dn_bytes
        total_bytes += model_bytes

        print(
            f"[{model_id}] total={model_bytes/1024:.1f}KB | "
            f"idle={expr_sizes['idle']/1024:.1f}KB blink={expr_sizes['blink']/1024:.1f}KB "
            f"work={expr_sizes['working']/1024:.1f}KB wait={expr_sizes['waiting']/1024:.1f}KB "
            f"dn={dn_bytes/1024:.1f}KB | mask={mask_cov*100:.1f}% depth=[{d_min:.2f},{d_max:.2f}] | "
            + " ".join(shift_logs)
        )

    print(
        f"\nCOMPILED {len(selected_items)}/{len(MODEL_SOURCES)} MODELS — "
        f"TOTAL: {total_bytes/1024:.1f}KB ({total_bytes/(1024*1024):.2f} MB)"
    )


if __name__ == "__main__":
    main()
