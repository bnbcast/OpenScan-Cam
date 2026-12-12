import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectDocumentQuadFromRgba, warpHomographyRgba, processScanPixels, visibleSourceRect, isUsableQuad,
} from '../src/services/scanKernels.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// identity warp must be byte-exact under pixel-centre convention
const w = 8, h = 6;
const src = new Uint8ClampedArray(w * h * 4);
for (let i = 0; i < w * h; i++) { src[i * 4] = (i * 37) % 256; src[i * 4 + 1] = (i * 91) % 256; src[i * 4 + 2] = (i * 53) % 256; src[i * 4 + 3] = 255; }
const id = warpHomographyRgba(src, w, h, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], w, h);
let maxDiff = 0;
for (let i = 0; i < src.length; i++) maxDiff = Math.max(maxDiff, Math.abs(src[i] - id[i]));
console.log('identity maxDiff (expect 0):', maxDiff);

// degenerate throws
try {
  warpHomographyRgba(src, w, h, [{ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }, { x: 0, y: 1 }], 4, 4);
  console.log('degenerate: NO THROW (bad)');
} catch (e) { console.log('degenerate throws:', (e as Error).message); }
console.log('isUsableQuad bowtie (expect false):', isUsableQuad([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 1 }]));
console.log('visible rect 1920x1080 into 0.75AR z1:', visibleSourceRect(1920, 1080, 0.75, 1), 'z2:', visibleSourceRect(1920, 1080, 0.75, 2));

// corpus spot checks
const manifest = JSON.parse(readFileSync(join(root, 'test-corpus/manifest.json'), 'utf8'));
for (const idPage of ['page001', 'page011', 'page052', 'page086']) {
  const e = manifest.find((m: { id: string }) => m.id === idPage);
  if (!e) continue;
  const raw = readFileSync(join(root, `test-corpus/${idPage}.rgba`));
  const photo = new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.byteLength);
  // downscale long side 320 nearest (same as harness core)
  const scale = Math.min(1, 320 / Math.max(e.width, e.height));
  const nw = Math.round(e.width * scale), nh = Math.round(e.height * scale);
  const small = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const si = (Math.min(e.height - 1, Math.floor(y / nh * e.height)) * e.width + Math.min(e.width - 1, Math.floor(x / nw * e.width))) * 4;
    const di = (y * nw + x) * 4;
    small[di] = photo[si]; small[di + 1] = photo[si + 1]; small[di + 2] = photo[si + 2]; small[di + 3] = 255;
  }
  const t0 = Date.now();
  const res = detectDocumentQuadFromRgba(small, nw, nh);
  const gt = e.corners;
  const errs = res.corners.map((c, i) => Math.hypot(c.x - gt[i][0], c.y - gt[i][1]));
  console.log(idPage, e.category, e.lighting, 'conf=', res.confidence.toFixed(3), 'errNorm=', errs.map((v) => v.toFixed(3)).join(','), `(${Date.now() - t0}ms)`);
}

// filter smoke: shadow gradient must flatten, magic must not snap pastels
const gw = 200, gh = 160;
const grad = new Uint8ClampedArray(gw * gh * 4);
for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
  const v = 100 + (x / gw) * 120;
  const i = (y * gw + x) * 4;
  grad[i] = v; grad[i + 1] = v; grad[i + 2] = v; grad[i + 3] = 255;
}
const lumAt = (d: Uint8ClampedArray, x: number, y: number) => d[(y * gw + x) * 4];
const before = lumAt(grad, 20, 80);
const after = processScanPixels(new Uint8ClampedArray(grad), gw, gh, 'original', { removeShadows: true });
console.log('shadow: dark side before', before, 'after', lumAt(after, 20, 80), '| bright before', lumAt(grad, 180, 80), 'after', lumAt(after, 180, 80));
const pastel = new Uint8ClampedArray([215, 205, 195, 255]);
const mp = processScanPixels(new Uint8ClampedArray(pastel), 1, 1, 'magic', {});
console.log('magic pastel (215,205,195) ->', mp[0], mp[1], mp[2], '(old kernel snapped to 255,255,255)');
