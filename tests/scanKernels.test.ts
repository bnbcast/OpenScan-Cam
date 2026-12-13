import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FALLBACK_QUAD,
  analyzeFrameTelemetryFromRgba,
  detectDocumentQuadFromRgba,
  isUsableQuad,
  processScanPixels,
  solveHomographyMatrix,
  visibleSourceRect,
  warpHomographyRgba,
  type KernelCornerPoint,
} from '../src/services/scanKernels.ts';

// ---------------------------------------------------------------- fixtures
type Pt = { x: number; y: number };
type QuadN = [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint];

function blank(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b; d[i * 4 + 3] = 255;
  }
  return d;
}

function pointInQuad(x: number, y: number, q: Pt[]): boolean {
  // convex quad, winding-agnostic half-plane test
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (cross === 0) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

function polygonImage(w: number, h: number, bg: [number, number, number], quad: Pt[], fg: [number, number, number]) {
  const d = blank(w, h, bg[0], bg[1], bg[2]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (pointInQuad(x, y, quad)) {
        const i = (y * w + x) * 4;
        d[i] = fg[0]; d[i + 1] = fg[1]; d[i + 2] = fg[2];
      }
    }
  }
  return d;
}

function rectQuad(cx: number, cy: number, hw: number, hh: number, deg: number): Pt[] {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const local: Pt[] = [
    { x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh },
  ];
  return local.map((p) => ({ x: cx + p.x * cos - p.y * sin, y: cy + p.x * sin + p.y * cos }));
}

function assertCornerNear(actual: KernelCornerPoint, expectedPx: Pt, w: number, h: number, tol: number, label: string) {
  const ex = expectedPx.x / Math.max(1, w - 1);
  const ey = expectedPx.y / Math.max(1, h - 1);
  const err = Math.hypot(actual.x - ex, actual.y - ey);
  assert.ok(err <= tol, `${label}: corner error ${err.toFixed(4)} > tol ${tol} (actual ${actual.x.toFixed(3)},${actual.y.toFixed(3)} vs ${ex.toFixed(3)},${ey.toFixed(3)})`);
}

function applyH(H: Float64Array, p: Pt): Pt {
  const d = H[6] * p.x + H[7] * p.y + H[8];
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / d, y: (H[3] * p.x + H[4] * p.y + H[5]) / d };
}

// ---------------------------------------------------------------- homography
describe('solveHomographyMatrix', () => {
  test('returns finite H with H[8]=1 and reproduces correspondences (dst->src)', () => {
    const src = [{ x: 70, y: 30 }, { x: 260, y: 50 }, { x: 280, y: 210 }, { x: 50, y: 190 }];
    const dst = [{ x: 0, y: 0 }, { x: 199, y: 0 }, { x: 199, y: 159 }, { x: 0, y: 159 }];
    const H = solveHomographyMatrix(src, dst);
    assert.equal(H.length, 9);
    assert.equal(H[8], 1);
    for (let i = 0; i < 4; i++) {
      const p = applyH(H, dst[i]);
      assert.ok(Math.abs(p.x - src[i].x) < 1e-6, `corner ${i} x reprojection`);
      assert.ok(Math.abs(p.y - src[i].y) < 1e-6, `corner ${i} y reprojection`);
    }
  });

  test('identity for identical point sets', () => {
    const pts = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const H = solveHomographyMatrix(pts, pts);
    const p = applyH(H, { x: 3, y: 7 });
    assert.ok(Math.abs(p.x - 3) < 1e-9 && Math.abs(p.y - 7) < 1e-9);
  });

  test('throws on singular (collinear) configuration', () => {
    const src = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }];
    const dst = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    assert.throws(() => solveHomographyMatrix(src, dst), RangeError);
  });
});

// ---------------------------------------------------------------- warp
describe('warpHomographyRgba', () => {
  test('full-frame identity warp is byte-exact (pixel-centre convention)', () => {
    const w = 8, h = 6;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = (i * 37) % 256; src[i * 4 + 1] = (i * 91) % 256; src[i * 4 + 2] = (i * 53) % 256; src[i * 4 + 3] = 255;
    }
    const out = warpHomographyRgba(src, w, h, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], w, h);
    assert.deepEqual([...out], [...src]);
  });

  test('projective centre matches diagonal intersection (true homography, not bilinear)', () => {
    const w = 100, h = 100;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        src[i] = x * 2; src[i + 1] = y * 2; src[i + 2] = 0; src[i + 3] = 255;
      }
    }
    const corners: QuadN = [
      { x: 0.2, y: 0.1 }, { x: 0.8, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 },
    ];
    const out = warpHomographyRgba(src, w, h, corners, 61, 81);
    const ci = (40 * 61 + 30) * 4;
    assert.ok(Math.abs(out[ci] - 100) <= 4, `centre R expected ~100 got ${out[ci]}`);
    assert.ok(Math.abs(out[ci + 1] - 88.6) <= 4, `centre G expected ~88.6 got ${out[ci + 1]}`);
  });

  test('degenerate / bowtie / concave quads throw instead of smearing', () => {
    const src = blank(16, 16, 200, 200, 200);
    const dup: QuadN = [{ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    assert.throws(() => warpHomographyRgba(src, 16, 16, dup, 8, 8), RangeError);
    const bowtie: QuadN = [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 1 }];
    assert.throws(() => warpHomographyRgba(src, 16, 16, bowtie, 8, 8), RangeError);
    const concave: QuadN = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0.4, y: 0.3 }];
    assert.throws(() => warpHomographyRgba(src, 16, 16, concave, 8, 8), RangeError);
    assert.throws(() => warpHomographyRgba(src, 0, 16, bowtie, 8, 8), RangeError);
    assert.equal(isUsableQuad([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]), true);
    assert.equal(isUsableQuad(bowtie), false);
  });

  test('out-of-frame samples become white, not smeared edge pixels', () => {
    const src = blank(32, 32, 10, 10, 10);
    const corners: QuadN = [
      { x: -0.3, y: 0 }, { x: 0.7, y: 0 }, { x: 0.7, y: 1 }, { x: -0.3, y: 1 },
    ];
    const out = warpHomographyRgba(src, 32, 32, corners, 32, 32);
    const leftEdge = (16 * 32 + 0) * 4;
    assert.equal(out[leftEdge], 255);
    assert.equal(out[leftEdge + 3], 255);
  });

  test('1x1 source warp does not produce negative-index artifacts', () => {
    const src = new Uint8ClampedArray([200, 30, 40, 255]);
    const out = warpHomographyRgba(src, 1, 1, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], 3, 3);
    for (let i = 0; i < 9; i++) {
      assert.equal(out[i * 4], 200);
      assert.equal(out[i * 4 + 3], 255);
    }
  });

  test('downscale of 1px checkerboard averages toward mid-grey (AA supersampling)', () => {
    const w = 64;
    const src = new Uint8ClampedArray(w * w * 4);
    for (let y = 0; y < w; y++) {
      for (let x = 0; x < w; x++) {
        const v = (x + y) % 2 === 0 ? 240 : 20;
        const i = (y * w + x) * 4;
        src[i] = v; src[i + 1] = v; src[i + 2] = v; src[i + 3] = 255;
      }
    }
    const out = warpHomographyRgba(src, w, w, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], 16, 16);
    let sum = 0;
    let n = 0;
    for (let y = 4; y < 12; y++) {
      for (let x = 4; x < 12; x++) {
        sum += out[(y * 16 + x) * 4];
        n++;
      }
    }
    const mean = sum / n;
    assert.ok(mean > 90 && mean < 170, `checker interior mean ${mean.toFixed(1)} should be near mid-grey`);
  });
});

// ---------------------------------------------------------------- detection
describe('detectDocumentQuadFromRgba', () => {
  const W = 320;
  const H = 240;

  test('axis-aligned page: corners recovered and confidence passes the warp gate', () => {
    const quad = rectQuad(160, 120, 120, 90, 0);
    const img = polygonImage(W, H, [25, 25, 25], quad, [240, 240, 240]);
    const { corners, confidence } = detectDocumentQuadFromRgba(img, W, H);
    quad.forEach((p, i) => assertCornerNear(corners[i], p, W, H, 0.02, `corner ${i}`));
    assert.ok(confidence >= 0.55, `confidence ${confidence} should pass auto-warp gate`);
  });

  test('trapezoid page (perspective): corners recovered', () => {
    const quad: Pt[] = [{ x: 70, y: 30 }, { x: 260, y: 50 }, { x: 280, y: 210 }, { x: 50, y: 190 }];
    const img = polygonImage(W, H, [25, 25, 25], quad, [240, 240, 240]);
    const { corners, confidence } = detectDocumentQuadFromRgba(img, W, H);
    quad.forEach((p, i) => assertCornerNear(corners[i], p, W, H, 0.02, `corner ${i}`));
    assert.ok(confidence >= 0.55);
  });

  test('rotated page: corners recovered', () => {
    const quad = rectQuad(160, 120, 100, 65, 18);
    const img = polygonImage(W, H, [25, 25, 25], quad, [240, 240, 240]);
    const { corners } = detectDocumentQuadFromRgba(img, W, H);
    quad.forEach((p, i) => assertCornerNear(corners[i], p, W, H, 0.025, `corner ${i}`));
  });

  test('uniform frame: exact fallback quad with low confidence (never auto-warp)', () => {
    const img = blank(160, 120, 128, 128, 128);
    const { corners, confidence } = detectDocumentQuadFromRgba(img, 160, 120);
    assert.deepEqual(corners, FALLBACK_QUAD);
    assert.equal(confidence, 0.15);
  });

  test('tiny page: falls back instead of inventing a quad', () => {
    const quad = rectQuad(160, 120, 40, 30, 0);
    const img = polygonImage(W, H, [25, 25, 25], quad, [240, 240, 240]);
    const { corners, confidence } = detectDocumentQuadFromRgba(img, W, H);
    assert.deepEqual(corners, FALLBACK_QUAD);
    assert.ok(confidence < 0.42);
  });

  test('low-contrast page on similar background still detected (adaptive threshold)', () => {
    const quad = rectQuad(160, 120, 120, 90, 0);
    const img = polygonImage(W, H, [110, 110, 110], quad, [175, 175, 175]);
    const { corners, confidence } = detectDocumentQuadFromRgba(img, W, H);
    quad.forEach((p, i) => assertCornerNear(corners[i], p, W, H, 0.03, `corner ${i}`));
    assert.ok(confidence >= 0.42, `confidence ${confidence}`);
  });

  test('does not mutate input and is deterministic', () => {
    const quad = rectQuad(160, 120, 120, 90, 0);
    const img = polygonImage(W, H, [25, 25, 25], quad, [240, 240, 240]);
    const copy = new Uint8ClampedArray(img);
    const a = detectDocumentQuadFromRgba(img, W, H);
    const b = detectDocumentQuadFromRgba(img, W, H);
    assert.deepEqual([...img], [...copy]);
    assert.deepEqual(a.corners, b.corners);
    assert.equal(a.confidence, b.confidence);
  });
});

// ---------------------------------------------------------------- telemetry
describe('analyzeFrameTelemetryFromRgba', () => {
  test('uniform fields: mean, sharpness 0, blurry, glare extremes pinned', () => {
    const u128 = blank(160, 120, 128, 128, 128);
    const t = analyzeFrameTelemetryFromRgba(u128, 160, 120);
    assert.ok(Math.abs(t.meanLuminance - 128) < 0.01);
    assert.equal(t.sharpnessScore, 0);
    assert.equal(t.blurStatus, 'blurry');
    assert.equal(t.lowLight, false);
    assert.equal(t.glareRatio, 0);

    const dark = analyzeFrameTelemetryFromRgba(blank(160, 120, 40, 40, 40), 160, 120);
    assert.equal(dark.lowLight, true);
    const blown = analyzeFrameTelemetryFromRgba(blank(160, 120, 255, 255, 255), 160, 120);
    assert.equal(blown.glareRatio, 1);
  });
});

// ---------------------------------------------------------------- visible rect
describe('visibleSourceRect', () => {
  test('landscape sensor into portrait stage crops sides (old preview geometry)', () => {
    assert.deepEqual(visibleSourceRect(1920, 1080, 0.75, 1), { sx: 555, sy: 0, sw: 810, sh: 1080 });
  });

  test('digital zoom insets the visible rect symmetrically', () => {
    assert.deepEqual(visibleSourceRect(1920, 1080, 0.75, 2), { sx: 758, sy: 270, sw: 405, sh: 540 });
  });

  test('portrait sensor into portrait stage crops top/bottom', () => {
    assert.deepEqual(visibleSourceRect(1080, 1920, 0.75, 1), { sx: 0, sy: 240, sw: 1080, sh: 1440 });
  });

  test('matching aspects keep the full frame', () => {
    assert.deepEqual(visibleSourceRect(1440, 1920, 0.75, 1), { sx: 0, sy: 0, sw: 1440, sh: 1920 });
  });
});

// ---------------------------------------------------------------- filters
describe('processScanPixels', () => {
  test('original with no adjustments is a true no-op (same buffer back)', () => {
    const src = blank(16, 16, 90, 120, 150);
    const out = processScanPixels(src, 16, 16, 'original', {});
    assert.equal(out, src);
  });

  test('shadow removal flattens a strong gradient without erasing dark side', () => {
    const w = 200, h = 160;
    const grad = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = 100 + (x / w) * 120;
        const i = (y * w + x) * 4;
        grad[i] = v; grad[i + 1] = v; grad[i + 2] = v; grad[i + 3] = 255;
      }
    }
    const lum = (d: Uint8ClampedArray, x: number) => d[(80 * w + x) * 4];
    const beforeSpread = lum(grad, 180) - lum(grad, 20);
    const out = processScanPixels(new Uint8ClampedArray(grad), w, h, 'original', { removeShadows: true });
    const afterSpread = lum(out, 180) - lum(out, 20);
    assert.ok(lum(out, 20) >= lum(grad, 20) + 40, `dark side lifted: ${lum(grad, 20)} -> ${lum(out, 20)}`);
    assert.ok(afterSpread < beforeSpread * 0.45, `spread shrank ${beforeSpread} -> ${afterSpread}`);
  });

  test('magic preserves pastels (no 255 snap) and equalises channels', () => {
    const src = new Uint8ClampedArray([215, 205, 195, 255]);
    const out = processScanPixels(new Uint8ClampedArray(src), 1, 1, 'magic', {});
    assert.ok(out[0] < 245 && out[1] < 245 && out[2] < 245, `pastel snapped: ${out[0]},${out[1]},${out[2]}`);
    assert.ok(out[0] > 200, `pastel crushed: ${out[0]}`);
    // hue order preserved (r > g > b)
    assert.ok(out[0] >= out[1] && out[1] >= out[2]);
  });

  test('bw_ink: thin text strokes black on white paper, values exactly {18,255}', () => {
    const w = 200, h = 200;
    const img = blank(w, h, 240, 240, 240);
    for (const y0 of [60, 80, 100, 120]) {
      for (let y = y0; y < y0 + 4; y++) {
        for (let x = 40; x < 160; x++) {
          const i = (y * w + x) * 4;
          img[i] = 25; img[i + 1] = 25; img[i + 2] = 25;
        }
      }
    }
    const out = processScanPixels(new Uint8ClampedArray(img), w, h, 'bw_ink', {});
    for (let i = 0; i < w * h; i++) {
      const v = out[i * 4];
      assert.ok(v === 18 || v === 255, `bw value ${v} at ${i}`);
      assert.equal(out[i * 4 + 1], v);
      assert.equal(out[i * 4 + 2], v);
    }
    const strokeCentre = (62 * w + 100) * 4;
    const paperMid = (70 * w + 100) * 4;
    assert.equal(out[strokeCentre], 18);
    assert.equal(out[paperMid], 255);
  });

  test('grayscale equalises channels with mild contrast', () => {
    const src = new Uint8ClampedArray([100, 150, 200, 255]);
    const out = processScanPixels(new Uint8ClampedArray(src), 1, 1, 'grayscale', {});
    assert.equal(out[0], out[1]);
    assert.equal(out[1], out[2]);
    // lum = 140.75 -> (140.75-128)*1.12+128 ~= 142.4
    assert.ok(Math.abs(out[0] - 142) <= 2, `gray value ${out[0]}`);
  });

  test('whiteboard preserves saturated marker colour, whitens paper', () => {
    const red = processScanPixels(new Uint8ClampedArray([200, 40, 40, 255]), 1, 1, 'whiteboard', {});
    assert.ok(red[0] > 170 && red[0] > red[1] + 80, `red marker washed out: ${red[0]},${red[1]},${red[2]}`);
    const paper = processScanPixels(new Uint8ClampedArray([232, 232, 232, 255]), 1, 1, 'whiteboard', {});
    assert.ok(paper[0] >= 248, `paper not whitened: ${paper[0]}`);
  });

  test('alpha channel is preserved by every filter', () => {
    const src = new Uint8ClampedArray([120, 130, 140, 77, 200, 210, 220, 201]);
    for (const f of ['original', 'magic', 'whiteboard', 'grayscale', 'bw_ink'] as const) {
      const out = processScanPixels(new Uint8ClampedArray(src), 2, 1, f, { brightness: 5 });
      assert.equal(out[3], 77, `${f} alpha 0`);
      assert.equal(out[7], 201, `${f} alpha 1`);
    }
  });

  test('legacy boolean options form equals {removeShadows:true}', () => {
    const w = 64, h = 64;
    const grad = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const v = 90 + ((i % w) / w) * 130;
      grad[i * 4] = v; grad[i * 4 + 1] = v; grad[i * 4 + 2] = v; grad[i * 4 + 3] = 255;
    }
    const a = processScanPixels(new Uint8ClampedArray(grad), w, h, 'original', true);
    const b = processScanPixels(new Uint8ClampedArray(grad), w, h, 'original', { removeShadows: true });
    assert.deepEqual([...a], [...b]);
  });

  test('autoWhiteBalance reduces a warm cast but leaves neutrals alone', () => {
    // Mild warm cast that passes the near-neutral candidate filter
    // (luminance > 140, saturation <= 0.25).
    const warm = blank(32, 32, 240, 225, 205);
    const out = processScanPixels(new Uint8ClampedArray(warm), 32, 32, 'original', { autoWhiteBalance: true });
    const spreadBefore = 240 - 205;
    const spreadAfter = Math.max(out[0], out[1], out[2]) - Math.min(out[0], out[1], out[2]);
    assert.ok(spreadAfter < spreadBefore, `cast not reduced: ${spreadBefore} -> ${spreadAfter}`);
    assert.ok(out[2] > 205, 'blue channel should rise toward neutral');

    const neutral = blank(32, 32, 200, 200, 200);
    const outN = processScanPixels(new Uint8ClampedArray(neutral), 32, 32, 'original', { autoWhiteBalance: true });
    assert.ok(Math.abs(outN[0] - 200) <= 2 && Math.abs(outN[2] - 200) <= 2, `neutral shifted: ${outN[0]},${outN[2]}`);
  });

  test('NaN/Infinity brightness & contrast are sanitized, never blacken', () => {
    const src = new Uint8ClampedArray([120, 130, 140, 255]);
    const out = processScanPixels(new Uint8ClampedArray(src), 1, 1, 'original', {
      brightness: Number.NaN,
      contrast: Number.POSITIVE_INFINITY,
    });
    assert.deepEqual([...out], [...src]);
    // Finite but out-of-range values clamp to the documented ranges.
    const hot = processScanPixels(new Uint8ClampedArray([100, 100, 100, 255]), 1, 1, 'original', { brightness: 9999 });
    assert.equal(hot[0], 140);
  });
});

describe('warp edge cases (audit additions)', () => {
  test('identity warp forces opaque alpha (pinned contract)', () => {
    const src = new Uint8ClampedArray([10, 20, 30, 77, 40, 50, 60, 77, 70, 80, 90, 77, 100, 110, 120, 77]);
    const q: QuadN = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    const out = warpHomographyRgba(src, 2, 2, q, 2, 2);
    assert.equal(out[3], 255);
    assert.equal(out[0], 10);
  });

  test('strong-perspective quad warps and fills out-of-frame samples white', () => {
    const src = blank(100, 100, 200, 200, 200);
    const q: QuadN = [{ x: 0.1, y: 0.2 }, { x: 0.9, y: 0.2 }, { x: 2.0, y: 0.5 }, { x: 0.1, y: 0.8 }];
    const out = warpHomographyRgba(src, 100, 100, q, 40, 40);
    let whites = 0;
    for (let i = 0; i < out.length; i += 4) {
      if (out[i] === 255 && out[i + 1] === 255 && out[i + 2] === 255) whites++;
    }
    assert.ok(whites > 0, 'expected some white-filled OOB pixels');
  });

  test('isUsableQuad rejects null/NaN corners without throwing', () => {
    const good: QuadN = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }];
    assert.equal(isUsableQuad(good), true);
    assert.equal(isUsableQuad([null, good[1], good[2], good[3]] as unknown as QuadN), false);
    assert.equal(
      isUsableQuad([{ x: Number.NaN, y: 0.1 }, good[1], good[2], good[3]] as unknown as QuadN),
      false
    );
    assert.equal(
      isUsableQuad([{ x: Infinity, y: 0.1 }, good[1], good[2], good[3]] as unknown as QuadN),
      false
    );
  });
});

describe('visibleSourceRect device aspects (audit additions)', () => {
  test('tall phone stage AR 0.462 centre-crops sides', () => {
    assert.deepEqual(visibleSourceRect(1920, 1080, 0.462, 1), { sx: 711, sy: 0, sw: 499, sh: 1080 });
  });

  test('zoom below 1 clamps to 1; NaN boxAR falls back to frame AR', () => {
    assert.deepEqual(visibleSourceRect(1920, 1080, 0.75, 0.5), visibleSourceRect(1920, 1080, 0.75, 1));
    assert.deepEqual(visibleSourceRect(1920, 1080, Number.NaN, 1), { sx: 0, sy: 0, sw: 1920, sh: 1080 });
  });
});

describe('analyzeFrameTelemetryFromRgba invalid input (audit additions)', () => {
  test('bad dims/short buffer return neutral telemetry, no NaNs', () => {
    const t = analyzeFrameTelemetryFromRgba(new Uint8ClampedArray(16), 0, 0);
    assert.equal(t.quadConfidence, 0);
    assert.ok(Number.isFinite(t.meanLuminance));
    assert.ok(Number.isFinite(t.sharpnessScore));
    const t2 = analyzeFrameTelemetryFromRgba(new Uint8ClampedArray(16), 100, 100);
    assert.equal(t2.quadConfidence, 0);
  });
});
