import type { FilterPreset } from '../types/app';

export interface KernelCornerPoint {
  x: number; // normalized 0..1 (pixel-centre convention: 1.0 = last pixel centre)
  y: number; // normalized 0..1
}

export interface FrameTelemetry {
  meanLuminance: number; // 0..255
  sharpnessScore: number; // Laplacian variance
  blurStatus: 'crisp' | 'ok' | 'blurry';
  lowLight: boolean;
  glareRatio: number; // 0..1
  detectedQuad: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint];
  quadConfidence: number; // 0..1 (calibrated: perimeter edge support + geometry, no floor)
}

export interface TextLineBox {
  x: number; // normalized 0..1
  y: number;
  w: number;
  h: number;
}

export const FALLBACK_QUAD: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint] = [
  { x: 0.08, y: 0.08 },
  { x: 0.92, y: 0.08 },
  { x: 0.92, y: 0.92 },
  { x: 0.08, y: 0.92 },
];

function cross2(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
): number {
  return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
}

/** True when the quad is finite, strictly convex, non-degenerate and ordered TL,TR,BR,BL. */
export function isUsableQuad(
  corners: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint],
): boolean {
  if (!corners || corners.length !== 4) return false;
  for (const p of corners) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  }
  // distinct corners
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      if (Math.hypot(corners[i].x - corners[j].x, corners[i].y - corners[j].y) < 1e-4) return false;
    }
  }
  const turns = [0, 1, 2, 3].map((i) => cross2(corners[i], corners[(i + 1) % 4], corners[(i + 2) % 4]));
  const allPos = turns.every((t) => t > 1e-9);
  const allNeg = turns.every((t) => t < -1e-9);
  if (!allPos && !allNeg) return false;
  // non-zero area
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const q = corners[(i + 1) % 4];
    a += corners[i].x * q.y - q.x * corners[i].y;
  }
  return Math.abs(a) > 1e-6;
}

/**
 * The single source rectangle shared by preview, telemetry, capture and overlay
 * (WYSIWYG): centre cover-crop of the video frame to the stage box aspect,
 * then optional digital-zoom inset. All crops in the scanner are centred, so
 * the origin is simply centred too.
 * Returns the rect in video pixel coordinates.
 */
export function visibleSourceRect(
  vw: number,
  vh: number,
  boxAR: number,
  zoom = 1,
): { sx: number; sy: number; sw: number; sh: number } {
  const z = Math.max(1, zoom || 1);
  const ar = boxAR > 0 ? boxAR : vw / Math.max(1, vh);
  let sw = vw;
  let sh = vh;
  if (vw / vh > ar) {
    sw = Math.round(vh * ar);
  } else {
    sh = Math.round(vw / ar);
  }
  sw = Math.max(2, Math.round(sw / z));
  sh = Math.max(2, Math.round(sh / z));
  return { sx: Math.round((vw - sw) / 2), sy: Math.round((vh - sh) / 2), sw, sh };
}

/**
 * Pure compact WASM-friendly + TypedArray kernels (zero DOM dependency, safe inside Web Workers).
 * Solves 8x8 linear system with partial pivoting to obtain true 3x3 projective homography.
 * NOTE: this returns the map dst -> src (what inverse warping needs), despite the name.
 */
export function solveHomographyMatrix(
  srcPts: Array<{ x: number; y: number }>, // [TL, TR, BR, BL]
  dstPts: Array<{ x: number; y: number }>  // [TL, TR, BR, BL]
): Float64Array {
  // Build 8x9 augmented matrix A * h = b mapping dst -> src for inverse sampling
  const A = Array.from({ length: 8 }, () => new Float64Array(9));

  for (let i = 0; i < 4; i++) {
    const dx = dstPts[i].x;
    const dy = dstPts[i].y;
    const sx = srcPts[i].x;
    const sy = srcPts[i].y;

    const r1 = i * 2;
    A[r1][0] = dx;
    A[r1][1] = dy;
    A[r1][2] = 1;
    A[r1][6] = -dx * sx;
    A[r1][7] = -dy * sx;
    A[r1][8] = sx;

    const r2 = i * 2 + 1;
    A[r2][3] = dx;
    A[r2][4] = dy;
    A[r2][5] = 1;
    A[r2][6] = -dx * sy;
    A[r2][7] = -dy * sy;
    A[r2][8] = sy;
  }

  // Gaussian elimination with partial pivoting
  for (let col = 0; col < 8; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(A[col][col]);
    for (let row = col + 1; row < 8; row++) {
      const val = Math.abs(A[row][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = row;
      }
    }
    if (pivotRow !== col) {
      const tmp = A[col];
      A[col] = A[pivotRow];
      A[pivotRow] = tmp;
    }

    const pivot = A[col][col];
    if (Math.abs(pivot) < 1e-12) {
      throw new RangeError('Singular homography system (degenerate quad)');
    }

    for (let j = col; j < 9; j++) {
      A[col][j] /= pivot;
    }
    for (let row = 0; row < 8; row++) {
      if (row === col) continue;
      const factor = A[row][col];
      if (Math.abs(factor) < 1e-12) continue;
      for (let j = col; j < 9; j++) {
        A[row][j] -= factor * A[col][j];
      }
    }
  }

  const H = new Float64Array(9);
  for (let i = 0; i < 8; i++) H[i] = A[i][8];
  H[8] = 1;
  return H;
}

function bilinearSample(
  srcData: Uint8ClampedArray,
  sw: number,
  sh: number,
  sx: number,
  sy: number,
): [number, number, number] {
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx < -0.5 || sy < -0.5 || sx > sw - 0.5 || sy > sh - 0.5) {
    return [255, 255, 255];
  }
  const cx = Math.min(Math.max(sx, 0), sw - 1);
  const cy = Math.min(Math.max(sy, 0), sh - 1);
  if (sw === 1 || sh === 1) {
    const i = (Math.round(cy) * sw + Math.round(cx)) * 4;
    return [srcData[i], srcData[i + 1], srcData[i + 2]];
  }
  const x0 = Math.min(Math.floor(cx), sw - 2);
  const y0 = Math.min(Math.floor(cy), sh - 2);
  const fx = cx - x0;
  const fy = cy - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  const i00 = (y0 * sw + x0) * 4;
  const i10 = i00 + 4;
  const i01 = i00 + sw * 4;
  const i11 = i01 + 4;
  return [
    srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11,
    srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11,
    srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11,
  ];
}

/**
 * True projective homography warp with bilinear sub-pixel interpolation.
 * Corners are pixel-centre normalized (1.0 = last pixel centre), ordered TL,TR,BR,BL.
 * Out-of-frame samples become white (paper), never smeared edge pixels.
 * Throws RangeError for degenerate/non-convex quads or invalid dimensions;
 * callers must catch and fall back (unwarped image / inset quad).
 */
export function warpHomographyRgba(
  srcData: Uint8ClampedArray,
  sw: number,
  sh: number,
  corners: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint],
  outW: number,
  outH: number
): Uint8ClampedArray {
  if (
    !Number.isInteger(sw) || !Number.isInteger(sh) ||
    !Number.isInteger(outW) || !Number.isInteger(outH) ||
    sw <= 0 || sh <= 0 || outW <= 0 || outH <= 0 ||
    srcData.length < sw * sh * 4
  ) {
    throw new RangeError('Invalid warp dimensions or source buffer');
  }
  if (!isUsableQuad(corners)) {
    throw new RangeError('Degenerate, concave, or self-intersecting quad');
  }
  if (sw === 1 || sh === 1) {
    // Degenerate source strip: homography is singular by construction.
    // Nearest-neighbour proportional fill is the only sane mapping.
    const dst = new Uint8ClampedArray(outW * outH * 4);
    for (let y = 0; y < outH; y++) {
      const sy = outH > 1 ? (y / (outH - 1)) * (sh - 1) : 0;
      for (let x = 0; x < outW; x++) {
        const sx = outW > 1 ? (x / (outW - 1)) * (sw - 1) : 0;
        const [r, g, b] = bilinearSample(srcData, sw, sh, sx, sy);
        const di = (y * outW + x) * 4;
        dst[di] = r; dst[di + 1] = g; dst[di + 2] = b; dst[di + 3] = 255;
      }
    }
    return dst;
  }
  const srcPts = [
    { x: corners[0].x * (sw - 1), y: corners[0].y * (sh - 1) },
    { x: corners[1].x * (sw - 1), y: corners[1].y * (sh - 1) },
    { x: corners[2].x * (sw - 1), y: corners[2].y * (sh - 1) },
    { x: corners[3].x * (sw - 1), y: corners[3].y * (sh - 1) },
  ];
  const dstPts = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];

  const H = solveHomographyMatrix(srcPts, dstPts);
  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7], h8 = H[8];

  // Horizon check: denominator must keep one sign over the whole output.
  const denoms = [
    h8,
    h6 * (outW - 1) + h8,
    h6 * (outW - 1) + h7 * (outH - 1) + h8,
    h7 * (outH - 1) + h8,
  ];
  if (denoms.some((d) => !Number.isFinite(d) || d <= 1e-12)) {
    throw new RangeError('Homography maps quad through projective horizon');
  }

  // Anti-aliasing: supersample when minifying so single taps don't alias.
  const srcQuadW = Math.max(
    Math.hypot(srcPts[1].x - srcPts[0].x, srcPts[1].y - srcPts[0].y),
    Math.hypot(srcPts[2].x - srcPts[3].x, srcPts[2].y - srcPts[3].y),
  );
  const srcQuadH = Math.max(
    Math.hypot(srcPts[3].x - srcPts[0].x, srcPts[3].y - srcPts[0].y),
    Math.hypot(srcPts[2].x - srcPts[1].x, srcPts[2].y - srcPts[1].y),
  );
  const minify = Math.max(srcQuadW / Math.max(1, outW), srcQuadH / Math.max(1, outH));
  const SS = minify > 2.6 ? 3 : minify > 1.35 ? 2 : 1;

  const dst = new Uint8ClampedArray(outW * outH * 4);
  const invSS2 = 1 / (SS * SS);

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let r = 0, g = 0, b = 0;
      for (let j = 0; j < SS; j++) {
        const yy = SS === 1 ? y : y + (j + 0.5) / SS - 0.5;
        const rowBaseX = h1 * yy + h2;
        const rowBaseY = h4 * yy + h5;
        const rowBaseW = h7 * yy + h8;
        for (let i = 0; i < SS; i++) {
          const xx = SS === 1 ? x : x + (i + 0.5) / SS - 0.5;
          const denom = h6 * xx + rowBaseW;
          if (!Number.isFinite(denom) || denom <= 1e-12) continue;
          const sx = (h0 * xx + rowBaseX) / denom;
          const sy = (h3 * xx + rowBaseY) / denom;
          const [pr, pg, pb] = bilinearSample(srcData, sw, sh, sx, sy);
          r += pr; g += pg; b += pb;
        }
      }
      const di = (y * outW + x) * 4;
      dst[di] = r * invSS2;
      dst[di + 1] = g * invSS2;
      dst[di + 2] = b * invSS2;
      dst[di + 3] = 255;
    }
  }

  return dst;
}

function blurLuminance(lum: Float32Array, w: number, h: number): Float32Array {
  // Separable [1,2,1]/4, edge-clamped. Suppresses sensor/JPEG speckle so
  // thin text strokes don't compete with long document sides.
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : x;
      const xp = x < w - 1 ? x + 1 : x;
      tmp[row + x] = (lum[row + xm] + 2 * lum[row + x] + lum[row + xp]) * 0.25;
    }
  }
  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : y;
    const yp = y < h - 1 ? y + 1 : y;
    for (let x = 0; x < w; x++) {
      out[y * w + x] = (tmp[ym * w + x] + 2 * tmp[y * w + x] + tmp[yp * w + x]) * 0.25;
    }
  }
  return out;
}

function weightedMedian(values: Array<{ v: number; w: number }>): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a.v - b.v);
  const total = sorted.reduce((s, p) => s + p.w, 0);
  let acc = 0;
  for (const p of sorted) {
    acc += p.w;
    if (acc >= total / 2) return p.v;
  }
  return sorted[sorted.length - 1].v;
}

function laplacianVariance(lum: Float32Array, w: number, h: number): number {
  let sum = 0;
  let sq = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const idx = y * w + x;
      const lap = lum[idx - w] + lum[idx + w] + lum[idx - 1] + lum[idx + 1] - 4 * lum[idx];
      sum += lap;
      sq += lap * lap;
      n++;
    }
  }
  if (!n) return 0;
  const mean = sum / n;
  return Math.max(0, sq / n - mean * mean);
}

/**
 * Document quad detection on a downscaled frame (callers preserve aspect and
 * use the visible-rectangle crop, so normalized output is in captured-image space).
 *
 * Pipeline: luminance -> blur -> Sobel magnitude map -> adaptive threshold
 * (percentile-based, with retries) -> per-quadrant percentile corners
 * (weighted median of the extremal band, never a single noisy pixel) ->
 * hard geometric validation + perimeter edge-support -> calibrated confidence.
 * Any failure returns the inset fallback quad with low confidence (0.15),
 * which callers must NOT auto-warp from.
 */
export function detectDocumentQuadFromRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): { corners: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint]; confidence: number } {
  const fallback = (): { corners: typeof FALLBACK_QUAD; confidence: number } => ({
    corners: FALLBACK_QUAD.map((p) => ({ ...p })) as typeof FALLBACK_QUAD,
    confidence: 0.15,
  });
  if (!w || !h || w < 16 || h < 16 || rgba.length < w * h * 4) return fallback();

  const total = w * h;
  const rawLum = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    rawLum[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  const lum = blurLuminance(rawLum, w, h);

  const mag = new Float32Array(total);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const gx =
        -lum[idx - w - 1] + lum[idx - w + 1] -
        2 * lum[idx - 1] + 2 * lum[idx + 1] -
        lum[idx + w - 1] + lum[idx + w + 1];
      const gy =
        -lum[idx - w - 1] - 2 * lum[idx - w] - lum[idx - w + 1] +
        lum[idx + w - 1] + 2 * lum[idx + w] + lum[idx + w + 1];
      mag[idx] = Math.abs(gx) + Math.abs(gy);
    }
  }

  // Percentiles of gradient magnitude (256-bin histogram over 0..1024+).
  const BINS = 256;
  const SCALE = 4;
  const hist = new Uint32Array(BINS);
  for (let i = 0; i < total; i++) {
    const b = Math.min(BINS - 1, (mag[i] / SCALE) | 0);
    hist[b]++;
  }
  const percentile = (q: number): number => {
    const target = q * total;
    let acc = 0;
    for (let b = 0; b < BINS; b++) {
      acc += hist[b];
      if (acc >= target) return b * SCALE;
    }
    return 0;
  };
  const p995 = percentile(0.995);
  const thr0 = Math.min(190, Math.max(36, 0.3 * p995));

  const diagPx = Math.hypot(w, h);
  const blurPenalty = laplacianVariance(lum, w, h) < 42 ? 0.65 : 1;

  for (const thrScale of [1, 0.65, 1.5]) {
    const thr = thr0 * thrScale;
    const densityTarget = total;

    // Collect strong edge points (typed arrays via growable JS arrays of indices,
    // frames here are <= ~320x480 so this stays cheap).
    const pts: number[] = [];
    const minX = w * 0.03, maxX = w * 0.97, minY = h * 0.03, maxY = h * 0.97;
    for (let y = Math.max(1, Math.floor(minY)); y < Math.min(h - 1, Math.ceil(maxY)); y++) {
      const row = y * w;
      for (let x = Math.max(1, Math.floor(minX)); x < Math.min(w - 1, Math.ceil(maxX)); x++) {
        if (mag[row + x] > thr) pts.push(row + x);
      }
    }
    const density = pts.length / densityTarget;
    if (pts.length < 24 || density < 0.002 || density > 0.3) continue;

    // Per-quadrant percentile corners: weighted median of points in the
    // extremal score band (robust to single outliers and text edges).
    const cornerFor = (
      quadrant: (x: number, y: number) => boolean,
      score: (u: number, v: number) => number,
      pickMax: boolean,
    ): { x: number; y: number; spread: number } | null => {
      let best = pickMax ? -Infinity : Infinity;
      for (const idx of pts) {
        const x = idx % w;
        const y = (idx / w) | 0;
        if (!quadrant(x, y)) continue;
        const s = score(x / w, y / h);
        if (pickMax ? s > best : s < best) best = s;
      }
      if (!Number.isFinite(best)) return null;
      const BAND = 0.018;
      const xs: Array<{ v: number; w: number }> = [];
      const ys: Array<{ v: number; w: number }> = [];
      for (const idx of pts) {
        const x = idx % w;
        const y = (idx / w) | 0;
        if (!quadrant(x, y)) continue;
        const s = score(x / w, y / h);
        const inBand = pickMax ? s >= best - BAND : s <= best + BAND;
        if (!inBand) continue;
        const weight = Math.sqrt(Math.max(0, mag[idx] - thr)) + 1;
        xs.push({ v: x, w: weight });
        ys.push({ v: y, w: weight });
        if (xs.length >= 600) break;
      }
      if (xs.length < 3) return null;
      const mx = weightedMedian(xs);
      const my = weightedMedian(ys);
      // Cluster tightness: median absolute deviation around the median corner.
      const devs = xs.map((p, i) => Math.hypot(p.v - mx, ys[i].v - my)).sort((a, b) => a - b);
      const spread = devs[Math.floor(devs.length / 2)] / Math.max(1, diagPx);
      return { x: mx, y: my, spread };
    };

    const tl = cornerFor((x, y) => x < w * 0.55 && y < h * 0.55, (u, v) => -(u + v), true);
    const tr = cornerFor((x, y) => x > w * 0.45 && y < h * 0.55, (u, v) => u - v, true);
    const br = cornerFor((x, y) => x > w * 0.45 && y > h * 0.45, (u, v) => u + v, true);
    const bl = cornerFor((x, y) => x < w * 0.55 && y > h * 0.45, (u, v) => -(u - v), true);
    if (!tl || !tr || !br || !bl) continue;

    const clampN = (v: number) => Math.min(0.99, Math.max(0.01, v));
    const quadPx = [
      { x: clampN(tl.x / Math.max(1, w - 1)), y: clampN(tl.y / Math.max(1, h - 1)) },
      { x: clampN(tr.x / Math.max(1, w - 1)), y: clampN(tr.y / Math.max(1, h - 1)) },
      { x: clampN(br.x / Math.max(1, w - 1)), y: clampN(br.y / Math.max(1, h - 1)) },
      { x: clampN(bl.x / Math.max(1, w - 1)), y: clampN(bl.y / Math.max(1, h - 1)) },
    ] as [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint];

    if (!isUsableQuad(quadPx)) continue;

    // Line-fit refinement: fit each side through nearby edge points (PCA /
    // total least squares) and intersect adjacent lines. The percentile
    // corner sits inset along both edges; intersections are unbiased.
    const refineQuad = (
      quad: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint],
    ): [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint] | null => {
      const pxq = quad.map((c) => ({ x: c.x * (w - 1), y: c.y * (h - 1) }));
      type Line = { px: number; py: number; dx: number; dy: number };
      const quadCx = pxq.reduce((s, p) => s + p.x, 0) / 4;
      const quadCy = pxq.reduce((s, p) => s + p.y, 0) / 4;
      const fitSide = (a: { x: number; y: number }, b: { x: number; y: number }): Line | null => {
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const len = Math.hypot(vx, vy);
        if (len < 1) return null;
        const ux = vx / len;
        const uy = vy / len;
        // Outward normal (away from quad centroid). Only points on or outside
        // the initial side are true outer-edge points; inner parallel lines
        // (page borders, table edges) sit inside and are excluded.
        let onx = -uy;
        let ony = ux;
        const midX = (a.x + b.x) / 2 - quadCx;
        const midY = (a.y + b.y) / 2 - quadCy;
        if (onx * midX + ony * midY < 0) { onx = -onx; ony = -ony; }
        const minSigned = -0.004 * diagPx;
        const maxSigned = 0.02 * diagPx;
        let sx = 0, sy = 0, n = 0;
        const collected: Array<{ x: number; y: number }> = [];
        for (const idx of pts) {
          const x = idx % w;
          const y = (idx / w) | 0;
          const relX = x - a.x;
          const relY = y - a.y;
          const t = (relX * ux + relY * uy) / len;
          if (t < 0.12 || t > 0.88) continue;
          const signed = relX * onx + relY * ony;
          if (signed < minSigned || signed > maxSigned) continue;
          collected.push({ x, y });
          sx += x; sy += y; n++;
        }
        if (n < 8) return null;
        const mx = sx / n;
        const my = sy / n;
        let sxx = 0, syy = 0, sxy = 0;
        for (const p of collected) {
          const dx = p.x - mx;
          const dy = p.y - my;
          sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
        }
        const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        return { px: mx, py: my, dx: Math.cos(theta), dy: Math.sin(theta) };
      };
      const intersect = (l1: Line, l2: Line): { x: number; y: number } | null => {
        const denom = l1.dx * l2.dy - l1.dy * l2.dx;
        if (Math.abs(denom) < 1e-9) return null;
        const t = ((l2.px - l1.px) * l2.dy - (l2.py - l1.py) * l2.dx) / denom;
        return { x: l1.px + l1.dx * t, y: l1.py + l1.dy * t };
      };
      const top = fitSide(pxq[0], pxq[1]);
      const right = fitSide(pxq[1], pxq[2]);
      const bottom = fitSide(pxq[2], pxq[3]);
      const left = fitSide(pxq[3], pxq[0]);
      if (!top || !right || !bottom || !left) return null;
      const cornersPx = [
        intersect(left, top),
        intersect(top, right),
        intersect(right, bottom),
        intersect(bottom, left),
      ];
      if (cornersPx.some((c) => !c)) return null;
      const refined = cornersPx.map((c) => ({
        x: Math.min(0.99, Math.max(0.01, c!.x / Math.max(1, w - 1))),
        y: Math.min(0.99, Math.max(0.01, c!.y / Math.max(1, h - 1))),
      })) as [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint];
      // Reject implausible jumps.
      for (let i = 0; i < 4; i++) {
        const move = Math.hypot(
          (refined[i].x - quad[i].x) * (w - 1),
          (refined[i].y - quad[i].y) * (h - 1),
        );
        if (move > 0.08 * diagPx) return null;
      }
      return refined;
    };

    const refinedQuad = refineQuad(quadPx);
    const finalQuad = refinedQuad && isUsableQuad(refinedQuad) ? refinedQuad : quadPx;

    // Pixel-space geometry validation.
    const px = finalQuad.map((c) => ({ x: c.x * (w - 1), y: c.y * (h - 1) }));
    const sideLens = [0, 1, 2, 3].map((i) => {
      const a = px[i];
      const b = px[(i + 1) % 4];
      return Math.hypot(b.x - a.x, b.y - a.y);
    });
    let areaPx = 0;
    for (let i = 0; i < 4; i++) {
      const a = px[i];
      const b = px[(i + 1) % 4];
      areaPx += a.x * b.y - b.x * a.y;
    }
    areaPx = Math.abs(areaPx / 2);
    const areaFrac = areaPx / total;
    if (areaFrac < 0.18 || areaFrac > 0.97) continue;
    if (Math.min(...sideLens) < 0.13 * Math.min(w, h)) continue;
    const topBot = sideLens[0] / Math.max(1, sideLens[2]);
    const leftRight = sideLens[3] / Math.max(1, sideLens[1]);
    if (topBot < 0.3 || topBot > 3.3 || leftRight < 0.3 || leftRight > 3.3) continue;
    const avgW = (sideLens[0] + sideLens[2]) / 2;
    const avgH = (sideLens[1] + sideLens[3]) / 2;
    const quadAR = avgW / Math.max(1, avgH);
    if (quadAR < 0.28 || quadAR > 3.6) continue;
    let minPair = Infinity;
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        minPair = Math.min(minPair, Math.hypot(px[i].x - px[j].x, px[i].y - px[j].y));
      }
    }
    if (minPair < 0.06 * diagPx) continue;

    // Interior angles (sine score).
    let minSin = 1;
    for (let i = 0; i < 4; i++) {
      const prev = px[(i + 3) % 4];
      const cur = px[i];
      const next = px[(i + 1) % 4];
      const v1 = { x: prev.x - cur.x, y: prev.y - cur.y };
      const v2 = { x: next.x - cur.x, y: next.y - cur.y };
      const denom = Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y);
      if (denom > 0) minSin = Math.min(minSin, Math.abs(v1.x * v2.y - v1.y * v2.x) / denom);
    }
    if (minSin < 0.25) continue; // angle outside ~[14deg, 166deg]

    // Perimeter edge support: sample along each side, search perpendicular.
    let supportSum = 0;
    let sidesOk = 0;
    for (let s = 0; s < 4; s++) {
      const a = px[s];
      const b = px[(s + 1) % 4];
      const len = Math.max(1, sideLens[s]);
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      const nxp = -uy;
      const nyp = ux;
      const steps = Math.max(4, Math.floor(len / 3));
      let hits = 0;
      for (let k = 0; k <= steps; k++) {
        const t = 0.04 + 0.92 * (k / steps);
        const cx = a.x + (b.x - a.x) * t;
        const cy = a.y + (b.y - a.y) * t;
        let found = false;
        for (let o = -2; o <= 2 && !found; o++) {
          const xx = Math.round(cx + nxp * o);
          const yy = Math.round(cy + nyp * o);
          if (xx >= 1 && yy >= 1 && xx < w - 1 && yy < h - 1 && mag[yy * w + xx] > 0.6 * thr) {
            found = true;
          }
        }
        if (found) hits++;
      }
      const support = hits / (steps + 1);
      supportSum += support;
      if (support >= 0.35) sidesOk++;
    }
    const edgeSupport = supportSum / 4;
    if (edgeSupport < 0.4 || sidesOk < 3) continue;

    const tightness = Math.min(1, Math.max(0, 1 - ((tl.spread + tr.spread + br.spread + bl.spread) / 4) * 7));
    const densityScore = Math.min(1, Math.max(0, 1 - Math.abs(Math.log10(Math.max(1e-4, density) / 0.02))));
    const areaScore = Math.min(1, areaFrac / 0.85);
    const angleScore = Math.min(1, minSin / 0.8);
    const confidence = Math.min(
      0.95,
      Math.max(
        0,
        (0.45 * edgeSupport + 0.2 * angleScore + 0.15 * areaScore + 0.1 * tightness + 0.1 * densityScore) * blurPenalty,
      ),
    );

    return { corners: finalQuad, confidence };
  }

  return fallback();
}

/**
 * Real-time sharpness (Laplacian variance), luminance, glare, and auto-quad telemetry.
 */
export function analyzeFrameTelemetryFromRgba(rgba: Uint8ClampedArray, w: number, h: number): FrameTelemetry {
  // Invalid dims/buffer: neutral "nothing detected" telemetry instead of NaNs.
  if (
    !rgba ||
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    w < 16 ||
    h < 16 ||
    rgba.length < w * h * 4
  ) {
    return {
      meanLuminance: 0,
      sharpnessScore: 0,
      blurStatus: 'blurry',
      lowLight: true,
      glareRatio: 0,
      detectedQuad: FALLBACK_QUAD.map((c) => ({ ...c })) as FrameTelemetry['detectedQuad'],
      quadConfidence: 0,
    };
  }
  const total = w * h;
  const lum = new Float32Array(total);
  let sumLum = 0;
  let glarePixels = 0;

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const l = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    lum[i] = l;
    sumLum += l;
    if (l > 246) glarePixels++;
  }

  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const lap = lum[idx - w] + lum[idx + w] + lum[idx - 1] + lum[idx + 1] - 4 * lum[idx];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount++;
    }
  }

  const lapMean = lapSum / Math.max(1, lapCount);
  const sharpnessScore = Math.max(0, lapSqSum / Math.max(1, lapCount) - lapMean * lapMean);
  const meanLuminance = sumLum / Math.max(1, total);
  const { corners, confidence } = detectDocumentQuadFromRgba(rgba, w, h);

  return {
    meanLuminance,
    sharpnessScore,
    blurStatus: sharpnessScore >= 110 ? 'crisp' : sharpnessScore >= 42 ? 'ok' : 'blurry',
    lowLight: meanLuminance < 68,
    glareRatio: glarePixels / Math.max(1, total),
    detectedQuad: corners,
    quadConfidence: confidence,
  };
}

export interface ScanAdjustmentOptions {
  removeShadows?: boolean;
  autoWhiteBalance?: boolean;
  deGlare?: boolean;
  brightness?: number; // -40..+40
  contrast?: number;   // 0.7..1.5
}

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/**
 * Illumination normalization (shadow removal), white balance, glare compression,
 * brightness/contrast, and filter kernel (original / magic / whiteboard /
 * grayscale / bw_ink Sauvola).
 *
 * Tuning principles (measured on the 120-page corpus + scanner literature):
 * - Shadow: large-cell (approx 4.5% of min dimension) p90 background, gain
 *   clamped to [0.92, 1.9] toward target 240. The old per-16px-cell max gain
 *   (up to 3.3x) erased thick ink/stamps and amplified noise.
 * - WB: near-neutral bright pixels only, gains damped 55% and clamped
 *   [0.88, 1.18] so saturated content (stamps, logos, skin) is not neutralized.
 * - Magic: mild luminance-ratio contrast (x1.12) with a soft highlight
 *   shoulder and NO white snap (the old >215 snap erased pastels/skin/sky).
 * - Whiteboard: soft smoothstep whitening for low-saturation paper, hue
 *   preserving; saturated marker colours survive.
 * - Sauvola: window radius ~2.5% of min dimension (clamped 14..48), k=0.30.
 * Enhancements never stack at full strength: callers should enable at most
 * shadow+WB+magic for documents, and nothing auto for IDs/portraits.
 */
export function processScanPixels(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  filter: FilterPreset,
  optionsOrShadows: boolean | ScanAdjustmentOptions = false
): Uint8ClampedArray {
  const opts: ScanAdjustmentOptions =
    typeof optionsOrShadows === 'boolean' ? { removeShadows: optionsOrShadows } : optionsOrShadows;

  const removeShadows = Boolean(opts.removeShadows);
  const autoWhiteBalance = Boolean(opts.autoWhiteBalance);
  const deGlare = Boolean(opts.deGlare);
  // Sanitize numeric options: NaN/Inf must never blacken/clip the page.
  const rawBrightness = opts.brightness ?? 0;
  const brightness = Number.isFinite(rawBrightness) ? Math.max(-40, Math.min(40, rawBrightness)) : 0;
  const rawContrast = opts.contrast ?? 1;
  const contrast = Number.isFinite(rawContrast) ? Math.max(0.7, Math.min(1.5, rawContrast)) : 1;
  if (!Number.isInteger(w) || !Number.isInteger(h) || !data || data.length < w * h * 4) return data;
  const total = w * h;
  if (total <= 0) return data;

  // True original: no auto stages at all.
  if (
    filter === 'original' &&
    !removeShadows && !autoWhiteBalance && !deGlare &&
    brightness === 0 && contrast === 1
  ) {
    return data;
  }

  // Step 0: Auto White-Balance Paper Neutralizer (near-neutral bright pixels, damped)
  if (autoWhiteBalance) {
    let sumR = 0, sumG = 0, sumB = 0, cnt = 0;
    for (let i = 0; i < total * 4; i += 16) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum <= 140) continue;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      if (sat > 0.25) continue;
      sumR += r; sumG += g; sumB += b; cnt++;
    }
    if (cnt > 24) {
      const avgR = sumR / cnt;
      const avgG = sumG / cnt;
      const avgB = sumB / cnt;
      const avgAll = (avgR + avgG + avgB) / 3;
      const damp = (avg: number) => {
        const k = avgAll / Math.max(1, avg);
        const damped = 1 + (k - 1) * 0.55;
        return Math.min(1.18, Math.max(0.88, damped));
      };
      const kR = damp(avgR);
      const kG = damp(avgG);
      const kB = damp(avgB);
      // Only apply when a real cast exists (avoid pointless shifts on neutral pages).
      const cast = Math.max(kR, kG, kB) / Math.min(kR, kG, kB);
      if (cast > 1.04) {
        for (let i = 0; i < total * 4; i += 4) {
          data[i] = clamp255(data[i] * kR);
          data[i + 1] = clamp255(data[i + 1] * kG);
          data[i + 2] = clamp255(data[i + 2] * kB);
        }
      }
    }
  }

  // Step 1: Illumination division on a smooth large-cell p90 background field
  if (removeShadows) {
    const cellTarget = Math.min(96, Math.max(32, Math.round(Math.min(w, h) * 0.045)));
    const gridW = Math.max(4, Math.ceil(w / cellTarget));
    const gridH = Math.max(4, Math.ceil(h / cellTarget));
    const cellW = w / gridW;
    const cellH = h / gridH;
    const bgGrid = new Float32Array(gridW * gridH);
    const cellStd = new Float32Array(gridW * gridH);

    // Global paper level (sampled p90) to recognise dark content cells.
    const globalSamples: number[] = [];
    for (let i = 0; i < total * 4; i += 24) {
      globalSamples.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    }
    globalSamples.sort((a, b) => a - b);
    const globalPaperP90 = globalSamples.length
      ? globalSamples[Math.floor(globalSamples.length * 0.9)]
      : 240;

    for (let gy = 0; gy < gridH; gy++) {
      for (let gx = 0; gx < gridW; gx++) {
        const sx = Math.floor(gx * cellW);
        const ex = Math.min(w, Math.ceil((gx + 1) * cellW));
        const sy = Math.floor(gy * cellH);
        const ey = Math.min(h, Math.ceil((gy + 1) * cellH));
        const samples: number[] = [];
        for (let y = sy; y < ey; y += 2) {
          for (let x = sx; x < ex; x += 2) {
            const p = (y * w + x) * 4;
            samples.push(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
          }
        }
        if (!samples.length) {
          bgGrid[gy * gridW + gx] = 240;
          continue;
        }
        const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
        const variance = samples.reduce((s, v) => s + (v - mean) * (v - mean), 0) / samples.length;
        cellStd[gy * gridW + gx] = Math.sqrt(variance);
        samples.sort((a, b) => a - b);
        const p90 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.9))];
        bgGrid[gy * gridW + gx] = Math.min(255, Math.max(110, p90));
      }
    }

    // Dark heterogeneous cells (photos, dense ink blocks) are content, not
    // illumination: inpaint their background from paper neighbours so the
    // gain field does not amplify the photo/text itself.
    const isContent = new Uint8Array(gridW * gridH);
    for (let i = 0; i < gridW * gridH; i++) {
      const bg = bgGrid[i];
      if (bg < 0.78 * globalPaperP90 && cellStd[i] > 0.1 * Math.max(1, bg)) isContent[i] = 1;
    }
    const filled = new Uint8Array(gridW * gridH);
    for (let iter = 0; iter < 4; iter++) {
      let any = false;
      for (let gy = 0; gy < gridH; gy++) {
        for (let gx = 0; gx < gridW; gx++) {
          const idx = gy * gridW + gx;
          if (!isContent[idx] || filled[idx]) continue;
          let sum = 0;
          let cnt = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const ny = gy + dy;
              const nx = gx + dx;
              if (nx < 0 || ny < 0 || nx >= gridW || ny >= gridH) continue;
              const nIdx = ny * gridW + nx;
              if (!isContent[nIdx] || filled[nIdx]) {
                sum += bgGrid[nIdx];
                cnt++;
              }
            }
          }
          if (cnt) {
            bgGrid[idx] = sum / cnt;
            filled[idx] = 1;
            any = true;
          }
        }
      }
      if (!any) break;
    }

    // Two smoothing passes so the gain field is genuinely low-frequency.
    let smoothGrid = bgGrid;
    for (let pass = 0; pass < 2; pass++) {
      const next = new Float32Array(gridW * gridH);
      for (let gy = 0; gy < gridH; gy++) {
        for (let gx = 0; gx < gridW; gx++) {
          let sum = 0;
          let cnt = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const ny = Math.min(gridH - 1, Math.max(0, gy + dy));
              const nx = Math.min(gridW - 1, Math.max(0, gx + dx));
              sum += smoothGrid[ny * gridW + nx];
              cnt++;
            }
          }
          next[gy * gridW + gx] = sum / cnt;
        }
      }
      smoothGrid = next;
    }

    for (let y = 0; y < h; y++) {
      const fy = (y / h) * (gridH - 1);
      const y0 = Math.floor(fy);
      const y1 = Math.min(gridH - 1, y0 + 1);
      const wy = fy - y0;

      for (let x = 0; x < w; x++) {
        const fx = (x / w) * (gridW - 1);
        const x0 = Math.floor(fx);
        const x1 = Math.min(gridW - 1, x0 + 1);
        const wx = fx - x0;

        const bg =
          smoothGrid[y0 * gridW + x0] * (1 - wx) * (1 - wy) +
          smoothGrid[y0 * gridW + x1] * wx * (1 - wy) +
          smoothGrid[y1 * gridW + x0] * (1 - wx) * wy +
          smoothGrid[y1 * gridW + x1] * wx * wy;

        const gain = Math.min(1.9, Math.max(0.92, 240 / Math.max(110, bg)));
        const p = (y * w + x) * 4;
        data[p] = clamp255(data[p] * gain);
        data[p + 1] = clamp255(data[p + 1] * gain);
        data[p + 2] = clamp255(data[p + 2] * gain);
      }
    }
  }

  // Step 1.5: Soft glare compression / brightness+contrast tone pass
  if (deGlare || brightness !== 0 || contrast !== 1) {
    for (let i = 0; i < total * 4; i += 4) {
      let r = data[i];
      let g = data[i + 1];
      let b = data[i + 2];

      if (deGlare) {
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum > 240 && sat < 0.12 && maxC > 246) {
          // Compress highlights toward 246 preserving chroma (no flat gray patch).
          const scale = 0.4 + 0.6 * (246 / maxC);
          r = Math.min(250, r * scale);
          g = Math.min(250, g * scale);
          b = Math.min(250, b * scale);
        } else if (lum > 200) {
          r = Math.min(250, r * 0.98 + 3);
          g = Math.min(250, g * 0.98 + 3);
          b = Math.min(250, b * 0.98 + 3);
        }
      }

      if (brightness !== 0 || contrast !== 1) {
        r = clamp255((r - 128) * contrast + 128 + brightness);
        g = clamp255((g - 128) * contrast + 128 + brightness);
        b = clamp255((b - 128) * contrast + 128 + brightness);
      }

      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }

  // Step 2: Sauvola Integral-Image Local Thresholding for crisp B&W Ink
  if (filter === 'bw_ink') {
    const integral = new Float64Array((w + 1) * (h + 1));
    const integralSq = new Float64Array((w + 1) * (h + 1));
    const stride = w + 1;

    for (let y = 1; y <= h; y++) {
      let rowSum = 0;
      let rowSq = 0;
      for (let x = 1; x <= w; x++) {
        const p = ((y - 1) * w + (x - 1)) * 4;
        const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        rowSum += lum;
        rowSq += lum * lum;
        integral[y * stride + x] = integral[(y - 1) * stride + x] + rowSum;
        integralSq[y * stride + x] = integralSq[(y - 1) * stride + x] + rowSq;
      }
    }

    const r = Math.min(48, Math.max(14, Math.round(Math.min(w, h) * 0.025)));
    const k = 0.3;
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - r);
      const y2 = Math.min(h - 1, y + r);
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - r);
        const x2 = Math.min(w - 1, x + r);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[(y2 + 1) * stride + (x2 + 1)] -
          integral[y1 * stride + (x2 + 1)] -
          integral[(y2 + 1) * stride + x1] +
          integral[y1 * stride + x1];
        const sumSq =
          integralSq[(y2 + 1) * stride + (x2 + 1)] -
          integralSq[y1 * stride + (x2 + 1)] -
          integralSq[(y2 + 1) * stride + x1] +
          integralSq[y1 * stride + x1];

        const mean = sum / area;
        const variance = Math.max(0, sumSq / area - mean * mean);
        const stdDev = Math.sqrt(variance);
        const thresh = mean * (1 + k * (stdDev / 128 - 1));

        const p = (y * w + x) * 4;
        const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        const out = lum < thresh ? 18 : 255;
        data[p] = out;
        data[p + 1] = out;
        data[p + 2] = out;
      }
    }
    return data;
  }

  if (filter === 'original') return data;

  for (let i = 0; i < total * 4; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    if (filter === 'grayscale') {
      const c = clamp255((lum - 128) * 1.12 + 128);
      data[i] = c;
      data[i + 1] = c;
      data[i + 2] = c;
    } else if (filter === 'whiteboard') {
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      if (sat > 0.4) {
        // Saturated marker colour: keep it (only a gentle lift).
        data[i] = clamp255(r * 0.97 + 4);
        data[i + 1] = clamp255(g * 0.97 + 4);
        data[i + 2] = clamp255(b * 0.97 + 4);
      } else if (lum > 175) {
        // Soft whitening toward paper, preserving tint ratio. No hard cliff.
        const tRaw = Math.min(1, Math.max(0, (lum - 175) / 40));
        const t = tRaw * tRaw * (3 - 2 * tRaw);
        const paperScale = lum > 0 ? 252 / lum : 1;
        data[i] = clamp255(r * (1 - t) + Math.min(255, r * paperScale) * t);
        data[i + 1] = clamp255(g * (1 - t) + Math.min(255, g * paperScale) * t);
        data[i + 2] = clamp255(b * (1 - t) + Math.min(255, b * paperScale) * t);
      } else {
        data[i] = clamp255(r * 0.95);
        data[i + 1] = clamp255(g * 0.95);
        data[i + 2] = clamp255(b * 0.95);
      }
    } else if (filter === 'magic') {
      // Luminance-ratio contrast preserves hue; soft shoulder, no white snap.
      let lum2 = (lum - 128) * 1.12 + 132;
      if (lum2 > 235) lum2 = 235 + (lum2 - 235) * 0.4;
      lum2 = Math.max(0, Math.min(255, lum2));
      const scale = lum > 0 ? lum2 / lum : 1;
      data[i] = clamp255(r * scale);
      data[i + 1] = clamp255(g * scale);
      data[i + 2] = clamp255(b * scale);
    }
  }

  return data;
}

/**
 * Edge-barrier BFS flood-fill matte segmentation for Pas Foto backdrop replacement.
 */
export function segmentPasFotoBackdropRgba(
  d: Uint8ClampedArray,
  w: number,
  h: number,
  bgR: number,
  bgG: number,
  bgB: number
): Uint8ClampedArray {
  const total = w * h;
  const visited = new Uint8Array(total);
  const bgMask = new Uint8Array(total);
  const lum = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    lum[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
  }

  // Reference backdrop color from top-left and top-right corners
  const r0 = d[0], g0 = d[1], b0 = d[2];
  const trIdx = (w - 1) * 4;
  const refR = (r0 + d[trIdx]) / 2;
  const refG = (g0 + d[trIdx + 1]) / 2;
  const refB = (b0 + d[trIdx + 2]) / 2;

  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  // Seed along top row & upper left/right margins (skipping bottom torso edge)
  for (let x = 0; x < w; x += 2) {
    queue[tail++] = x;
    visited[x] = 1;
  }
  for (let y = 0; y < Math.floor(h * 0.72); y += 2) {
    const lIdx = y * w;
    const rIdx = y * w + (w - 1);
    if (!visited[lIdx]) {
      queue[tail++] = lIdx;
      visited[lIdx] = 1;
    }
    if (!visited[rIdx]) {
      queue[tail++] = rIdx;
      visited[rIdx] = 1;
    }
  }

  while (head < tail) {
    const cur = queue[head++];
    const p = cur * 4;
    const dist = Math.abs(d[p] - refR) + Math.abs(d[p + 1] - refG) + Math.abs(d[p + 2] - refB);
    if (dist > 118) continue;

    bgMask[cur] = 1;
    const cx = cur % w;
    const cy = (cur / w) | 0;

    const neighbors = [
      cx > 0 ? cur - 1 : -1,
      cx < w - 1 ? cur + 1 : -1,
      cy > 0 ? cur - w : -1,
      cy < h - 1 ? cur + w : -1,
    ];

    for (let k = 0; k < 4; k++) {
      const nb = neighbors[k];
      if (nb >= 0 && !visited[nb]) {
        const edgeDiff = Math.abs(lum[cur] - lum[nb]);
        if (edgeDiff < 26) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }
  }

  // Apply clean matte + 1px soft edge feathering
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const p = idx * 4;
      if (bgMask[idx] === 1) {
        d[p] = bgR;
        d[p + 1] = bgG;
        d[p + 2] = bgB;
      } else {
        const touchesBg =
          (x > 0 && bgMask[idx - 1]) ||
          (x < w - 1 && bgMask[idx + 1]) ||
          (y > 0 && bgMask[idx - w]) ||
          (y < h - 1 && bgMask[idx + w]);
        if (touchesBg) {
          d[p] = Math.round(d[p] * 0.55 + bgR * 0.45);
          d[p + 1] = Math.round(d[p + 1] * 0.55 + bgG * 0.45);
          d[p + 2] = Math.round(d[p + 2] * 0.55 + bgB * 0.45);
        }
      }
    }
  }

  return d;
}

/**
 * Connected line-band detector returning normalized bounding boxes for OCR highlight overlay.
 */
export function detectTextLineBoxesFromRgba(rgba: Uint8ClampedArray, w: number, h: number): TextLineBox[] {
  const rowDensity = new Int32Array(h);
  const rowMinX = new Int32Array(h).fill(w);
  const rowMaxX = new Int32Array(h).fill(0);

  for (let y = 0; y < h; y++) {
    let dark = 0;
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      if (lum < 145) {
        dark++;
        if (x < rowMinX[y]) rowMinX[y] = x;
        if (x > rowMaxX[y]) rowMaxX[y] = x;
      }
    }
    rowDensity[y] = dark;
  }

  const boxes: TextLineBox[] = [];
  let inBand = false;
  let startY = 0;
  let bandMinX = w;
  let bandMaxX = 0;

  for (let y = 0; y < h; y++) {
    const active = rowDensity[y] > Math.max(3, w * 0.015) && rowDensity[y] < w * 0.85;
    if (active) {
      if (!inBand) {
        inBand = true;
        startY = y;
        bandMinX = rowMinX[y];
        bandMaxX = rowMaxX[y];
      } else {
        if (rowMinX[y] < bandMinX) bandMinX = rowMinX[y];
        if (rowMaxX[y] > bandMaxX) bandMaxX = rowMaxX[y];
      }
    } else if (inBand) {
      inBand = false;
      const bh = y - startY;
      if (bh >= 2 && bandMaxX > bandMinX + 4) {
        boxes.push({
          x: Math.max(0.02, (bandMinX - 2) / w),
          y: Math.max(0.02, (startY - 1) / h),
          w: Math.min(0.96, (bandMaxX - bandMinX + 4) / w),
          h: Math.min(0.2, (bh + 2) / h),
        });
      }
    }
  }
  return boxes.slice(0, 32);
}
