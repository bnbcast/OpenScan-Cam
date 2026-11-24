import type { FilterPreset } from '../types/app';

export interface KernelCornerPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface FrameTelemetry {
  meanLuminance: number; // 0..255
  sharpnessScore: number; // Laplacian variance
  blurStatus: 'crisp' | 'ok' | 'blurry';
  lowLight: boolean;
  glareRatio: number; // 0..1
  detectedQuad: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint];
  quadConfidence: number; // 0..1
}

export interface TextLineBox {
  x: number; // normalized 0..1
  y: number;
  w: number;
  h: number;
}

/**
 * Pure compact WASM-friendly + TypedArray kernels (zero DOM dependency, safe inside Web Workers).
 * Solves 8x8 linear system with partial pivoting to obtain true 3x3 projective homography.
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
    if (Math.abs(pivot) < 1e-10) continue;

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

/**
 * True projective homography warp with bilinear sub-pixel interpolation.
 */
export function warpHomographyRgba(
  srcData: Uint8ClampedArray,
  sw: number,
  sh: number,
  corners: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint],
  outW: number,
  outH: number
): Uint8ClampedArray {
  const srcPts = [
    { x: corners[0].x * sw, y: corners[0].y * sh },
    { x: corners[1].x * sw, y: corners[1].y * sh },
    { x: corners[2].x * sw, y: corners[2].y * sh },
    { x: corners[3].x * sw, y: corners[3].y * sh },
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

  const dst = new Uint8ClampedArray(outW * outH * 4);

  for (let y = 0; y < outH; y++) {
    const rowBaseX = h1 * y + h2;
    const rowBaseY = h4 * y + h5;
    const rowBaseW = h7 * y + h8;

    for (let x = 0; x < outW; x++) {
      const denom = h6 * x + rowBaseW || 1;
      const sx = (h0 * x + rowBaseX) / denom;
      const sy = (h3 * x + rowBaseY) / denom;

      const x0 = sx < 0 ? 0 : sx >= sw - 1 ? sw - 2 : sx | 0;
      const y0 = sy < 0 ? 0 : sy >= sh - 1 ? sh - 2 : sy | 0;
      const fx = Math.max(0, Math.min(1, sx - x0));
      const fy = Math.max(0, Math.min(1, sy - y0));

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * sw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + sw * 4;
      const i11 = i01 + 4;

      const di = (y * outW + x) * 4;
      dst[di] = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
      dst[di + 1] =
        srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
      dst[di + 2] =
        srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;
      dst[di + 3] = 255;
    }
  }

  return dst;
}

/**
 * Downsampled Sobel + quadrant extreme contour heuristic for real-time 4-corner detection.
 */
export function detectDocumentQuadFromRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): { corners: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint]; confidence: number } {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    lum[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }

  // Compute Sobel gradient magnitude and find strong edge pixels
  const edges: Array<{ x: number; y: number; mag: number }> = [];
  let sumMag = 0;
  let strongCount = 0;

  for (let y = 3; y < h - 3; y++) {
    for (let x = 3; x < w - 3; x++) {
      const idx = y * w + x;
      const gx =
        -lum[idx - w - 1] +
        lum[idx - w + 1] -
        2 * lum[idx - 1] +
        2 * lum[idx + 1] -
        lum[idx + w - 1] +
        lum[idx + w + 1];
      const gy =
        -lum[idx - w - 1] -
        2 * lum[idx - w] -
        lum[idx - w + 1] +
        lum[idx + w - 1] +
        2 * lum[idx + w] +
        lum[idx + w + 1];
      const mag = Math.abs(gx) + Math.abs(gy);
      if (mag > 145) {
        edges.push({ x, y, mag });
        sumMag += mag;
        strongCount++;
      }
    }
  }

  if (edges.length < 24) {
    return {
      corners: [
        { x: 0.08, y: 0.08 },
        { x: 0.92, y: 0.08 },
        { x: 0.92, y: 0.92 },
        { x: 0.08, y: 0.92 },
      ],
      confidence: 0.15,
    };
  }

  // Extremal projection in 4 diagonal directions (TL: min x+y, TR: max x-y, BR: max x+y, BL: min x-y)
  // Ignore extreme outer 3% vignette border noise
  let bestTL = { x: w * 0.08, y: h * 0.08, score: Infinity };
  let bestTR = { x: w * 0.92, y: h * 0.08, score: -Infinity };
  let bestBR = { x: w * 0.92, y: h * 0.92, score: -Infinity };
  let bestBL = { x: w * 0.08, y: h * 0.92, score: Infinity };

  const minX = w * 0.03;
  const maxX = w * 0.97;
  const minY = h * 0.03;
  const maxY = h * 0.97;

  for (const pt of edges) {
    if (pt.x < minX || pt.x > maxX || pt.y < minY || pt.y > maxY) continue;
    const sum = pt.x + pt.y;
    const diff = pt.x - pt.y;

    if (pt.x < w * 0.52 && pt.y < h * 0.52 && sum < bestTL.score) {
      bestTL = { x: pt.x, y: pt.y, score: sum };
    }
    if (pt.x > w * 0.48 && pt.y < h * 0.52 && diff > bestTR.score) {
      bestTR = { x: pt.x, y: pt.y, score: diff };
    }
    if (pt.x > w * 0.48 && pt.y > h * 0.48 && sum > bestBR.score) {
      bestBR = { x: pt.x, y: pt.y, score: sum };
    }
    if (pt.x < w * 0.52 && pt.y > h * 0.48 && diff < bestBL.score) {
      bestBL = { x: pt.x, y: pt.y, score: diff };
    }
  }

  const clampN = (v: number) => Math.min(0.96, Math.max(0.04, Number(v.toFixed(4))));
  const quad: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint] = [
    { x: clampN(bestTL.x / w), y: clampN(bestTL.y / h) },
    { x: clampN(bestTR.x / w), y: clampN(bestTR.y / h) },
    { x: clampN(bestBR.x / w), y: clampN(bestBR.y / h) },
    { x: clampN(bestBL.x / w), y: clampN(bestBL.y / h) },
  ];

  // Validate minimum quad area (> 18% of frame)
  const area =
    0.5 *
    Math.abs(
      quad[0].x * quad[1].y -
        quad[1].x * quad[0].y +
        (quad[1].x * quad[2].y - quad[2].x * quad[1].y) +
        (quad[2].x * quad[3].y - quad[3].x * quad[2].y) +
        (quad[3].x * quad[0].y - quad[0].x * quad[3].y)
    );

  if (area < 0.18) {
    return {
      corners: [
        { x: 0.08, y: 0.08 },
        { x: 0.92, y: 0.08 },
        { x: 0.92, y: 0.92 },
        { x: 0.08, y: 0.92 },
      ],
      confidence: 0.25,
    };
  }

  const avgEdgeStrength = sumMag / Math.max(1, strongCount);
  const confidence = Math.min(0.98, Math.max(0.4, area * 0.7 + Math.min(0.35, avgEdgeStrength / 900)));
  return { corners: quad, confidence };
}

/**
 * Real-time sharpness (Laplacian variance), luminance, glare, and auto-quad telemetry.
 */
export function analyzeFrameTelemetryFromRgba(rgba: Uint8ClampedArray, w: number, h: number): FrameTelemetry {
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

/**
 * Adaptive shadow removal, white balance paper neutralizer, glare compression, brightness/contrast,
 * and Sauvola B&W Ink / Magic / Whiteboard / Grayscale filter kernel.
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
  const brightness = opts.brightness ?? 0;
  const contrast = opts.contrast ?? 1;
  const total = w * h;

  // Step 0: Auto White-Balance Paper Neutralizer (Gray-World / 90th-percentile paper white cast removal)
  if (autoWhiteBalance) {
    let sumR = 0, sumG = 0, sumB = 0, cnt = 0;
    for (let i = 0; i < total * 4; i += 16) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 115) {
        sumR += r;
        sumG += g;
        sumB += b;
        cnt++;
      }
    }
    if (cnt > 24) {
      const avgR = sumR / cnt;
      const avgG = sumG / cnt;
      const avgB = sumB / cnt;
      const avgAll = (avgR + avgG + avgB) / 3;
      const kR = Math.min(1.35, Math.max(0.75, avgAll / Math.max(1, avgR)));
      const kG = Math.min(1.35, Math.max(0.75, avgAll / Math.max(1, avgG)));
      const kB = Math.min(1.35, Math.max(0.75, avgAll / Math.max(1, avgB)));
      for (let i = 0; i < total * 4; i += 4) {
        data[i] = Math.min(255, data[i] * kR);
        data[i + 1] = Math.min(255, data[i + 1] * kG);
        data[i + 2] = Math.min(255, data[i + 2] * kB);
      }
    }
  }

  // Step 1: Adaptive morphological illumination division to remove hand/lamp shadows
  if (removeShadows) {
    const gridW = Math.max(8, Math.floor(w / 16));
    const gridH = Math.max(8, Math.floor(h / 16));
    const bgGrid = new Float32Array(gridW * gridH);
    const cellW = w / gridW;
    const cellH = h / gridH;

    for (let gy = 0; gy < gridH; gy++) {
      for (let gx = 0; gx < gridW; gx++) {
        const sx = Math.floor(gx * cellW);
        const ex = Math.min(w, Math.ceil((gx + 1) * cellW));
        const sy = Math.floor(gy * cellH);
        const ey = Math.min(h, Math.ceil((gy + 1) * cellH));
        let maxCellLum = 75;
        for (let y = sy; y < ey; y += 2) {
          for (let x = sx; x < ex; x += 2) {
            const p = (y * w + x) * 4;
            const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
            if (lum > maxCellLum) maxCellLum = lum;
          }
        }
        bgGrid[gy * gridW + gx] = maxCellLum;
      }
    }

    const smoothGrid = new Float32Array(gridW * gridH);
    for (let gy = 0; gy < gridH; gy++) {
      for (let gx = 0; gx < gridW; gx++) {
        let sum = 0;
        let cnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const ny = Math.min(gridH - 1, Math.max(0, gy + dy));
            const nx = Math.min(gridW - 1, Math.max(0, gx + dx));
            sum += bgGrid[ny * gridW + nx];
            cnt++;
          }
        }
        smoothGrid[gy * gridW + gx] = sum / cnt;
      }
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

        const gain = 248 / Math.max(55, bg);
        const p = (y * w + x) * 4;
        data[p] = Math.min(255, data[p] * gain);
        data[p + 1] = Math.min(255, data[p + 1] * gain);
        data[p + 2] = Math.min(255, data[p + 2] * gain);
      }
    }
  }

  // Step 1.5: Glare / Specular Reflection & Brightness/Contrast pass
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
        if (lum > 228 && sat < 0.15) {
          r = 242;
          g = 242;
          b = 242;
        } else if (lum > 180) {
          r = Math.min(250, r * 0.96 + 6);
          g = Math.min(250, g * 0.96 + 6);
          b = Math.min(250, b * 0.96 + 6);
        }
      }

      if (brightness !== 0 || contrast !== 1) {
        r = Math.min(255, Math.max(0, (r - 128) * contrast + 128 + brightness));
        g = Math.min(255, Math.max(0, (g - 128) * contrast + 128 + brightness));
        b = Math.min(255, Math.max(0, (b - 128) * contrast + 128 + brightness));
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

    const r = Math.max(8, Math.round(Math.min(w, h) * 0.02));
    const k = 0.22;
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
      const c = Math.min(255, Math.max(0, (lum - 128) * 1.18 + 128));
      data[i] = c;
      data[i + 1] = c;
      data[i + 2] = c;
    } else if (filter === 'whiteboard') {
      if (lum > 165) {
        data[i] = 252;
        data[i + 1] = 252;
        data[i + 2] = 252;
      } else {
        data[i] = Math.max(0, r * 0.8);
        data[i + 1] = Math.max(0, g * 0.8);
        data[i + 2] = Math.max(0, b * 0.8);
      }
    } else if (filter === 'magic') {
      const boost = 1.24;
      const nr = Math.min(255, Math.max(0, (r - 128) * boost + 138));
      const ng = Math.min(255, Math.max(0, (g - 128) * boost + 138));
      const nb = Math.min(255, Math.max(0, (b - 128) * boost + 138));
      data[i] = nr > 215 && ng > 215 && nb > 215 ? 255 : nr;
      data[i + 1] = nr > 215 && ng > 215 && nb > 215 ? 255 : ng;
      data[i + 2] = nr > 215 && ng > 215 && nb > 215 ? 255 : nb;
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
