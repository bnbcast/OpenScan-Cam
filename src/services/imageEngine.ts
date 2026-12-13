import type {
  AnnotationItem,
  FilterPreset,
  PaperSize,
  ScanOrientation,
  ScanQuality,
} from '../types/app';
import type { ScanAdjustmentOptions } from './scanKernels';
import {
  runDetectQuadWorker,
  runProcessScanWorker,
  runSegmentPasFotoWorker,
  runWarpHomographyWorker,
} from './scanWorkerClient';

export const QUALITY_CONFIG: Record<ScanQuality, { maxWidth: number; jpegQuality: number }> = {
  eco: { maxWidth: 1280, jpegQuality: 0.72 },
  balanced: { maxWidth: 1800, jpegQuality: 0.85 },
  hd: { maxWidth: 2048, jpegQuality: 0.92 },
};

export interface CornerPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

/**
 * Decode an image once, honouring EXIF orientation, so downstream canvas
 * drawing always sees upright pixels whose dimensions match the painted
 * size. Primary path is createImageBitmap({imageOrientation:'from-image'});
 * falls back to a plain HTMLImageElement. Returned bitmaps carry
 * naturalWidth/naturalHeight shims for existing call sites.
 */
export async function loadImageElement(src: string): Promise<HTMLImageElement> {
  // Local sources only: every caller passes a data:/blob: URL. Refusing
  // anything else closes the latent path where a stored https:// URL in an
  // image field would silently become a network fetch.
  if (!/^(data:|blob:)/.test(src)) {
    throw new Error('loadImageElement: only data:/blob: sources are supported');
  }
  if (typeof createImageBitmap === 'function') {
    let bmp: ImageBitmap | null = null;
    try {
      const blob = await (await fetch(src)).blob();
      bmp = await createImageBitmap(blob, {
        imageOrientation: 'from-image',
      } as ImageBitmapOptions);
      // Draw into a canvas and close the bitmap IMMEDIATELY. Callers never
      // closed the returned bitmap (~15 call sites leaked GPU backing per
      // decode); a canvas needs no explicit close and is GC-reclaimed.
      // The canvas carries naturalWidth/Height shims so existing call
      // sites (drawImage + natural dims) work unchanged.
      const canvas = document.createElement('canvas');
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      canvas.getContext('2d')!.drawImage(bmp, 0, 0);
      const w = bmp.width;
      const h = bmp.height;
      bmp.close();
      bmp = null;
      const shim = canvas as unknown as HTMLImageElement & { naturalWidth: number; naturalHeight: number };
      Object.defineProperties(shim, {
        naturalWidth: { value: w, configurable: true },
        naturalHeight: { value: h, configurable: true },
      });
      return shim;
    } catch {
      // Fall through to <img> (HEIC on Chromium, SVG quirks, tainted CORS, ...).
      bmp?.close();
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function readJpegExifOrientation(bytes: Uint8Array): number {
  // Walk JPEG markers to APP1 Exif, then TIFF IFD0 tag 0x0112. Returns 1..8 (default 1).
  try {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
    let off = 2;
    while (off + 4 <= bytes.length) {
      if (bytes[off] !== 0xff) break;
      const marker = bytes[off + 1];
      if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
      const len = (bytes[off + 2] << 8) | bytes[off + 3];
      if (len < 2) break;
      const segStart = off + 4;
      if (marker === 0xe1 && len >= 8) {
        const sig = String.fromCharCode(...bytes.subarray(segStart, segStart + 4));
        if (sig === 'Exif') {
          const tiff = segStart + 6;
          const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
          const u16 = (o: number) =>
            little ? bytes[o] | (bytes[o + 1] << 8) : (bytes[o] << 8) | bytes[o + 1];
          const u32 = (o: number) =>
            little
              ? bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)
              : (bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3];
          if (u16(tiff + 2) !== 42) return 1;
          const ifd0 = tiff + u32(tiff + 4);
          const count = u16(ifd0);
          for (let i = 0; i < count; i++) {
            const entry = ifd0 + 2 + i * 12;
            if (u16(entry) === 0x0112) {
              const v = u16(entry + 8);
              return v >= 1 && v <= 8 ? v : 1;
            }
          }
          return 1;
        }
      }
      off += 2 + len;
    }
  } catch {
    return 1;
  }
  return 1;
}

function drawWithExifCorrection(
  ctx: CanvasRenderingContext2D,
  src: CanvasImageSource,
  rawW: number,
  rawH: number,
  o: number,
): void {
  switch (o) {
    case 2: ctx.transform(-1, 0, 0, 1, rawW, 0); break;
    case 3: ctx.transform(-1, 0, 0, -1, rawW, rawH); break;
    case 4: ctx.transform(1, 0, 0, -1, 0, rawH); break;
    case 5: ctx.transform(0, 1, 1, 0, 0, 0); break;
    case 6: ctx.transform(0, 1, -1, 0, rawH, 0); break;
    case 7: ctx.transform(0, -1, -1, 0, rawH, rawW); break;
    case 8: ctx.transform(0, -1, 1, 0, 0, rawW); break;
    default: break;
  }
  ctx.drawImage(src, 0, 0, rawW, rawH);
}

/**
 * Normalize an uploaded file/blob to an upright, EXIF-free JPEG dataURL.
 * Call this ONCE at ingest (gallery/camera imports) so every downstream
 * consumer can trust naturalWidth/Height === drawn pixels.
 */
export async function normalizeImageBlobToDataUrl(blob: Blob, quality = 0.9): Promise<string> {
  const head = new Uint8Array(await blob.slice(0, 1024 * 1024).arrayBuffer().catch(() => new ArrayBuffer(0)));
  const orientation = readJpegExifOrientation(head);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;

  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob, {
        imageOrientation: 'from-image',
      } as ImageBitmapOptions);
      try {
        // Cap long side at 2560px: the raw is persisted in the draft queue
        // (raw+processed per page) and the warp already caps its source at
        // 2560, so full-resolution raws only burn IndexedDB quota.
        const capScale = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
        canvas.width = Math.max(1, Math.round(bmp.width * capScale));
        canvas.height = Math.max(1, Math.round(bmp.height * capScale));
        ctx.resetTransform();
        ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', quality);
      } finally {
        bmp.close();
        canvas.width = 1;
        canvas.height = 1;
      }
    } catch {
      // fall through to manual correction
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    // Plain <img> on purpose (loadImageElement would re-orient via
    // createImageBitmap). Below we feature-detect whether this engine's
    // <img> already applies EXIF; only engines that draw raw pixels get
    // the manual correction, avoiding double rotation on modern engines.
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = (err) => reject(err);
      i.src = url;
    });
    const rawW = img.naturalWidth || 1;
    const rawH = img.naturalHeight || 1;
    const swap = orientation >= 5;
    // Feature-detect whether this engine's <img> already applies EXIF
    // (modern engines do; applying manual correction again double-rotates).
    // Probe raw (unoriented) dims via createImageBitmap without the option:
    // swapped img dims => engine oriented it; when the probe is unavailable
    // (legacy engine) fall back to manual correction as before.
    let alreadyOriented = false;
    if (typeof createImageBitmap === 'function') {
      try {
        const rawBmp = await createImageBitmap(blob);
        const rw = rawBmp.width;
        const rh = rawBmp.height;
        rawBmp.close();
        alreadyOriented = swap
          ? rawW === rh && rawH === rw
          : rawW === rw && rawH === rh;
      } catch {
        alreadyOriented = false;
      }
    }
    const orientedW = alreadyOriented ? rawW : swap ? rawH : rawW;
    const orientedH = alreadyOriented ? rawH : swap ? rawW : rawH;
    // Cap long side at 2560px up front (matches primary path + warp cap):
    // a single capped canvas instead of full-res + capped copy.
    const capScale = Math.min(1, 2560 / Math.max(orientedW, orientedH));
    canvas.width = Math.max(1, Math.round(orientedW * capScale));
    canvas.height = Math.max(1, Math.round(orientedH * capScale));
    ctx.resetTransform();
    if (alreadyOriented) {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    } else {
      ctx.scale(capScale, capScale);
      drawWithExifCorrection(ctx, img, rawW, rawH, orientation);
      ctx.resetTransform();
    }
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = 1;
    canvas.height = 1;
  }
}

/**
 * Lightweight dimension probe for dims-only reads: uses a plain Image
 * element instead of a full createImageBitmap decode (which leaked GPU
 * backing store at every call site that only needed two numbers).
 * Never rejects; falls back to 800x1000.
 */
export async function probeImageSize(src: string): Promise<{ width: number; height: number }> {
  if (typeof src !== 'string' || !/^(data:|blob:)/.test(src)) {
    return { width: 800, height: 1000 };
  }
  // EXIF-oriented dims (matching what loadImageElement will draw), so ratio
  // consumers (stitch layout) never mix raw probe ratios with oriented pixels.
  if (typeof createImageBitmap === 'function') {
    try {
      const blob = await (await fetch(src)).blob();
      const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
      const size = { width: bmp.width || 800, height: bmp.height || 1000 };
      bmp.close();
      return size;
    } catch {
      // fall through to plain <img>
    }
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 800, height: img.naturalHeight || 1000 });
    img.onerror = () => resolve({ width: 800, height: 1000 });
    img.src = src;
  });
}

export function estimateDataUrlBytes(dataUrl: string): number {
  if (typeof dataUrl !== 'string' || !dataUrl) return 0;
  const base64 = dataUrl.split(',')[1] ?? '';
  return Math.floor((base64.length * 3) / 4);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function makeThumbnail300(src: string): Promise<{ thumbUrl: string; width: number; height: number }> {
  const img = await loadImageElement(src);
  const targetW = Math.min(300, img.naturalWidth || 300);
  const ratio = targetW / (img.naturalWidth || 300);
  const targetH = Math.max(1, Math.round((img.naturalHeight || 400) * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { thumbUrl: src, width: img.naturalWidth, height: img.naturalHeight };
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);
  const thumbUrl = canvas.toDataURL('image/jpeg', 0.65);
  canvas.width = 1;
  canvas.height = 1;
  return { thumbUrl, width: img.naturalWidth || targetW, height: img.naturalHeight || targetH };
}

export async function autoDetectImageCorners(
  src: string
): Promise<{ corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]; confidence: number }> {
  const img = await loadImageElement(src);
  const iw = Math.max(1, img.naturalWidth || 800);
  const ih = Math.max(1, img.naturalHeight || 1000);
  // Fit longest side to 320px, preserving aspect exactly (no floors).
  const scale = Math.min(1, 320 / Math.max(iw, ih));
  const w = Math.max(8, Math.round(iw * scale));
  const h = Math.max(8, Math.round(ih * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  canvas.width = 1;
  canvas.height = 1;
  return runDetectQuadWorker(rgba, w, h);
}

export type AspectSnapPreset = 'free' | 'A4' | 'F4' | 'ktp' | '16x9';

export async function warpPerspective4Corners(
  src: string,
  corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint], // TL, TR, BR, BL
  orientation: ScanOrientation = 'auto',
  quality: ScanQuality = 'balanced',
  aspectSnap: AspectSnapPreset = 'free'
): Promise<string> {
  const img = await loadImageElement(src);
  const origW = img.naturalWidth || 800;
  const origH = img.naturalHeight || 1000;

  // Cap the warp SOURCE (gallery files can be 6000px) before getImageData.
  // Corners are normalized, so they stay valid after this uniform scale.
  const srcScale = Math.min(1, 2560 / Math.max(origW, origH));
  const sw = Math.max(2, Math.round(origW * srcScale));
  const sh = Math.max(2, Math.round(origH * srcScale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = sw;
  srcCanvas.height = sh;
  const sctx = srcCanvas.getContext('2d')!;
  sctx.drawImage(img, 0, 0, sw, sh);
  const srcData = sctx.getImageData(0, 0, sw, sh).data;

  const pt = (c: CornerPoint) => ({ x: c.x * (sw - 1), y: c.y * (sh - 1) });
  const tl = pt(corners[0]);
  const tr = pt(corners[1]);
  const br = pt(corners[2]);
  const bl = pt(corners[3]);

  const topW = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const botW = Math.hypot(br.x - bl.x, br.y - bl.y);
  const leftH = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const rightH = Math.hypot(br.x - tr.x, br.y - tr.y);

  // Output size from MAX edge lengths (never averaged, never stretched):
  // averaging discards resolution under strong perspective.
  let outW = Math.max(2, Math.round(Math.max(topW, botW)));
  let outH = Math.max(2, Math.round(Math.max(leftH, rightH)));

  // Orientation / KTP are applied by ROTATING the corner tuple (true pixel
  // rotation), never by resizing the canvas anisotropically.
  let warpCorners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint] = corners;
  const rotateCW = (cs: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]) =>
    [cs[3], cs[0], cs[1], cs[2]] as [CornerPoint, CornerPoint, CornerPoint, CornerPoint];

  const wantsLandscape =
    aspectSnap === 'ktp' || orientation === 'horizontal';
  const wantsPortrait = orientation === 'vertical';
  if ((wantsLandscape && outH > outW) || (wantsPortrait && outW > outH)) {
    warpCorners = rotateCW(warpCorners);
    [outW, outH] = [outH, outW];
  }

  // Aspect snap: preserve orientation + measured area, set long/short ratio.
  const snapRatio =
    aspectSnap === 'A4'
      ? 1.4142
      : aspectSnap === 'F4'
        ? 1.5349
        : aspectSnap === 'ktp'
          ? 1.5858
          : aspectSnap === '16x9'
            ? 1.7778
            : 0;
  if (snapRatio > 0) {
    const area = Math.max(4, outW * outH);
    const longSide = Math.sqrt(area * snapRatio);
    const shortSide = Math.sqrt(area / snapRatio);
    if (outW >= outH) {
      outW = Math.round(longSide);
      outH = Math.round(shortSide);
    } else {
      outW = Math.round(shortSide);
      outH = Math.round(longSide);
    }
  }

  const maxCap = QUALITY_CONFIG[quality].maxWidth;
  const capScale = Math.min(1, maxCap / Math.max(outW, outH));
  outW = Math.max(2, Math.round(outW * capScale));
  outH = Math.max(2, Math.round(outH * capScale));

  const encodeWarp = async (
    cs: [CornerPoint, CornerPoint, CornerPoint, CornerPoint],
    wOut: number,
    hOut: number,
  ): Promise<string> => {
    const warpedBytes = await runWarpHomographyWorker(srcData, sw, sh, cs, wOut, hOut);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = wOut;
    outCanvas.height = hOut;
    const octx = outCanvas.getContext('2d')!;
    const outImg = octx.createImageData(wOut, hOut);
    outImg.data.set(warpedBytes);
    octx.putImageData(outImg, 0, 0);
    const res = outCanvas.toDataURL('image/jpeg', QUALITY_CONFIG[quality].jpegQuality);
    outCanvas.width = 1;
    outCanvas.height = 1;
    return res;
  };

  try {
    const res = await encodeWarp(warpCorners, outW, outH);
    srcCanvas.width = 1;
    srcCanvas.height = 1;
    return res;
  } catch {
    // Degenerate/manual corners: fall back to an inset full-frame warp,
    // and if even that fails, return the unwarped source untouched.
    try {
      const inset: [CornerPoint, CornerPoint, CornerPoint, CornerPoint] = [
        { x: 0.03, y: 0.03 },
        { x: 0.97, y: 0.03 },
        { x: 0.97, y: 0.97 },
        { x: 0.03, y: 0.97 },
      ];
      const res = await encodeWarp(inset, outW, outH);
      srcCanvas.width = 1;
      srcCanvas.height = 1;
      return res;
    } catch {
      srcCanvas.width = 1;
      srcCanvas.height = 1;
      return src;
    }
  }
}

export async function flattenAnnotationsOnImage(
  src: string,
  annotations: AnnotationItem[]
): Promise<string> {
  if (!annotations || annotations.length === 0) return src;
  const img = await loadImageElement(src);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || 800;
  canvas.height = img.naturalHeight || 1000;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);

  for (const ann of annotations) {
    if ((ann.kind === 'highlighter' || ann.kind === 'pen') && ann.points && ann.points.length >= 1) {
      ctx.save();
      ctx.beginPath();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = ann.color;
      ctx.globalAlpha = ann.kind === 'highlighter' ? 0.36 : 0.95;
      ctx.lineWidth = ann.kind === 'highlighter' ? Math.max(14, canvas.width * 0.025) : Math.max(3, canvas.width * 0.005);
      ann.points.forEach((pt, idx) => {
        const px = pt.x * canvas.width;
        const py = pt.y * canvas.height;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if (ann.points.length === 1) {
        // Zero-length subpath with round cap paints a dot for tap strokes.
        ctx.lineTo(ann.points[0].x * canvas.width, ann.points[0].y * canvas.height);
      }
      ctx.stroke();
      ctx.restore();
    } else if (ann.kind === 'note' && ann.text) {
      const nx = (ann.x ?? 0.2) * canvas.width;
      const ny = (ann.y ?? 0.2) * canvas.height;
      const fontSize = Math.max(16, Math.round(canvas.width * 0.024));
      ctx.font = `600 ${fontSize}px sans-serif`;
      const tw = ctx.measureText(ann.text).width + 24;
      const th = fontSize * 1.9;
      ctx.fillStyle = ann.color || '#FEF08A';
      ctx.fillRect(nx, ny, tw, th);
      ctx.strokeStyle = '#18181B';
      ctx.lineWidth = 2;
      ctx.strokeRect(nx, ny, tw, th);
      ctx.fillStyle = '#18181B';
      ctx.fillText(ann.text, nx + 12, ny + fontSize * 1.3);
    }
  }
  return canvas.toDataURL('image/jpeg', 0.86);
}

export async function scaleAndFilterImage(
  src: string,
  filter: FilterPreset,
  quality: ScanQuality,
  rotationDeg = 0,
  orientation: ScanOrientation = 'auto',
  adjustments: boolean | ScanAdjustmentOptions = false
): Promise<{ dataUrl: string; width: number; height: number; bytes: number }> {
  const opts: ScanAdjustmentOptions =
    typeof adjustments === 'boolean' ? { removeShadows: adjustments } : adjustments;

  const img = await loadImageElement(src);
  const cfg = QUALITY_CONFIG[quality];
  const origW = img.naturalWidth || 800;
  const origH = img.naturalHeight || 1000;

  // Orientation is handled by the warp (true corner rotation) and by the
  // caller's explicit rotation/fineAngle. It must NEVER force a blind +90
  // pixel rotation here: aspect alone cannot pick CW vs CCW, and the old
  // behaviour silently overrode the user's rotation state (first press of
  // the 90-degree button was a no-op). The parameter is retained for API
  // compatibility and intentionally unused.
  void orientation;
  const effectiveRotation = rotationDeg;

  const scale = Math.min(1, cfg.maxWidth / Math.max(origW, origH));
  const w = Math.max(1, Math.round(origW * scale));
  const h = Math.max(1, Math.round(origH * scale));

  const needsPixelPass =
    filter !== 'original' ||
    Boolean(opts.removeShadows) ||
    Boolean(opts.autoWhiteBalance) ||
    Boolean(opts.deGlare) ||
    (opts.brightness ?? 0) !== 0 ||
    (opts.contrast ?? 1) !== 1;

  // 1) Scale + filter on the UNROTATED rectangle first, so synthetic
  //    rotation wedges never contaminate WB/shadow/Sauvola statistics.
  const workCanvas = document.createElement('canvas');
  workCanvas.width = w;
  workCanvas.height = h;
  const wctx = workCanvas.getContext('2d');
  if (!wctx) {
    return { dataUrl: src, width: w, height: h, bytes: estimateDataUrlBytes(src) };
  }
  wctx.drawImage(img, 0, 0, w, h);

  if (needsPixelPass) {
    const imageData = wctx.getImageData(0, 0, w, h);
    const processedBytes = await runProcessScanWorker(imageData.data, w, h, filter, opts);
    imageData.data.set(processedBytes);
    wctx.putImageData(imageData, 0, 0);
  }

  // 2) Rotate the filtered rectangle into its bounding box (white fill only
  //    affects the wedges, not the document pixels already filtered).
  const rad = (effectiveRotation * Math.PI) / 180;
  const normalized = ((effectiveRotation % 360) + 360) % 360;
  let canvas: HTMLCanvasElement;
  if (normalized === 0) {
    canvas = workCanvas;
  } else {
    const absCos = Math.abs(Math.cos(rad));
    const absSin = Math.abs(Math.sin(rad));
    const canvasW = Math.max(1, Math.round(w * absCos + h * absSin));
    const canvasH = Math.max(1, Math.round(w * absSin + h * absCos));
    canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.save();
    ctx.translate(canvasW / 2, canvasH / 2);
    ctx.rotate(rad);
    ctx.drawImage(workCanvas, -w / 2, -h / 2, w, h);
    ctx.restore();
    workCanvas.width = 1;
    workCanvas.height = 1;
  }

  const dataUrl = canvas.toDataURL('image/jpeg', cfg.jpegQuality);
  const outW = canvas.width;
  const outH = canvas.height;
  canvas.width = 1;
  canvas.height = 1;
  return { dataUrl, width: outW, height: outH, bytes: estimateDataUrlBytes(dataUrl) };
}

export async function buildIdCardSheet(
  frontUrl: string,
  backUrl: string | null,
  paperSize: PaperSize
): Promise<string> {
  const w = 1240;
  const h = paperSize === 'F4' ? 1903 : paperSize === 'Letter' ? 1605 : 1754;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  // CR-80 ID card aspect ratio (85.6 x 53.98 mm => 1.5858)
  const cardW = 680;
  const cardH = Math.round(cardW / 1.5858);
  const x = (w - cardW) / 2;

  // Cover-crop into the CR-80 slot (preserve aspect, centre crop) — the old
  // code stretched the whole frame into 680x429, squashing any input that
  // was not already card-proportioned (notably the raw back side).
  const drawCardCover = (cardImg: HTMLImageElement, dx: number, dy: number) => {
    const iw = Math.max(1, cardImg.naturalWidth || cardW);
    const ih = Math.max(1, cardImg.naturalHeight || cardH);
    const s = Math.max(cardW / iw, cardH / ih);
    const dw = iw * s;
    const dh = ih * s;
    ctx.save();
    ctx.beginPath();
    ctx.rect(dx, dy, cardW, cardH);
    ctx.clip();
    ctx.drawImage(cardImg, dx + (cardW - dw) / 2, dy + (cardH - dh) / 2, dw, dh);
    ctx.restore();
  };

  const front = await loadImageElement(frontUrl);
  ctx.strokeStyle = '#d4d4d8';
  ctx.lineWidth = 3;
  ctx.strokeRect(x - 2, 240 - 2, cardW + 4, cardH + 4);
  drawCardCover(front, x, 240);

  ctx.fillStyle = '#52525b';
  ctx.font = '600 22px sans-serif';
  ctx.fillText('FRONT / DEPAN (CR-80 · 85.6 × 54 mm)', x, 222);

  if (backUrl) {
    const back = await loadImageElement(backUrl);
    ctx.strokeRect(x - 2, 820 - 2, cardW + 4, cardH + 4);
    drawCardCover(back, x, 820);
    ctx.fillText('BACK / BELAKANG', x, 802);
  } else {
    ctx.fillStyle = '#fafafa';
    ctx.fillRect(x, 820, cardW, cardH);
    ctx.strokeStyle = '#d4d4d8';
    ctx.setLineDash([10, 8]);
    ctx.strokeRect(x, 820, cardW, cardH);
    ctx.setLineDash([]);
    ctx.fillStyle = '#71717a';
    ctx.fillText('BACK SIDE NOT CAPTURED', x + 180, 1035);
  }

  return canvas.toDataURL('image/jpeg', 0.86);
}

function drawCropMarks(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const m = 12;
  ctx.strokeStyle = '#71717a';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  // TL
  ctx.moveTo(x - m, y);
  ctx.lineTo(x, y);
  ctx.lineTo(x, y - m);
  // TR
  ctx.moveTo(x + w + m, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y - m);
  // BL
  ctx.moveTo(x - m, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + h + m);
  // BR
  ctx.moveTo(x + w + m, y + h);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w, y + h + m);
  ctx.stroke();
}

export async function buildPasFotoSheet(
  src: string,
  bgColor: '#DB1514' | '#0052B4' | '#FFFFFF',
  sizePreset: '2x3' | '3x4' | '4x6' | 'mix',
  recolorBackdrop = true
): Promise<string> {
  const img = await loadImageElement(src);

  const renderSinglePortrait = async (pw: number, ph: number): Promise<HTMLCanvasElement> => {
    const single = document.createElement('canvas');
    single.width = pw;
    single.height = ph;
    const sctx = single.getContext('2d')!;
    sctx.fillStyle = bgColor;
    sctx.fillRect(0, 0, pw, ph);

    const scale = Math.max(pw / img.naturalWidth, ph / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    sctx.drawImage(img, (pw - dw) / 2, (ph - dh) / 2, dw, dh);

    if (recolorBackdrop) {
      const idata = sctx.getImageData(0, 0, pw, ph);
      const br = parseInt(bgColor.slice(1, 3), 16);
      const bg = parseInt(bgColor.slice(3, 5), 16);
      const bb = parseInt(bgColor.slice(5, 7), 16);
      const segmented = await runSegmentPasFotoWorker(idata.data, pw, ph, br, bg, bb);
      idata.data.set(segmented);
      sctx.putImageData(idata, 0, 0);
    }
    return single;
  };

  const sheet = document.createElement('canvas');
  sheet.width = 1200;
  sheet.height = 1400;
  const ctx = sheet.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, sheet.width, sheet.height);

  ctx.fillStyle = '#18181b';
  ctx.font = '600 22px sans-serif';

  if (sizePreset === 'mix') {
    ctx.fillText('Pas Foto Combo Print Sheet (4 × 3x4 cm + 4 × 2x3 cm)', 80, 56);
    // 4 across at reduced size (260x347, pitch 290): the old 300px at pitch
    // 340 only fit 3 across despite the "4 × 3x4" label.
    const p34 = await renderSinglePortrait(260, 347);
    const p23 = await renderSinglePortrait(210, 315);
    for (let c = 0; c < 4; c++) {
      const px = 50 + c * 290;
      const py = 100;
      ctx.drawImage(p34, px, py);
      drawCropMarks(ctx, px, py, 260, 347);
    }
    for (let c = 0; c < 4; c++) {
      const px = 80 + c * 260;
      const py = 580;
      ctx.drawImage(p23, px, py);
      drawCropMarks(ctx, px, py, 210, 315);
    }
    return sheet.toDataURL('image/jpeg', 0.88);
  }

  const ratioMap = {
    '2x3': { pw: 240, ph: 360, cols: 4, rows: 3 },
    '3x4': { pw: 300, ph: 400, cols: 3, rows: 2 },
    '4x6': { pw: 400, ph: 600, cols: 2, rows: 2 },
  };
  const cfg = ratioMap[sizePreset];
  const single = await renderSinglePortrait(cfg.pw, cfg.ph);

  const gap = 36;
  const startX = Math.max(30, (sheet.width - (cfg.cols * cfg.pw + (cfg.cols - 1) * gap)) / 2);
  const startY = 96;
  ctx.fillText(`Pas Foto ${sizePreset} cm Print Sheet (Cut Guides Included)`, startX, 54);

  for (let r = 0; r < cfg.rows; r++) {
    for (let c = 0; c < cfg.cols; c++) {
      const px = startX + c * (cfg.pw + gap);
      const py = startY + r * (cfg.ph + gap);
      ctx.drawImage(single, px, py);
      drawCropMarks(ctx, px, py, cfg.pw, cfg.ph);
    }
  }
  return sheet.toDataURL('image/jpeg', 0.88);
}

export async function splitBookSpread(src: string, brightenGutter = true): Promise<[string, string]> {
  const img = await loadImageElement(src);
  const w = img.naturalWidth;
  const h = img.naturalHeight;

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = w;
  fullCanvas.height = h;
  const fctx = fullCanvas.getContext('2d')!;
  fctx.drawImage(img, 0, 0);

  // Locate the gutter: darkest smoothed column within +/-15% of centre
  // (perspective/asymmetric spreads rarely have the spine at exact w/2).
  let gutterX = Math.floor(w / 2);
  if (w > 80 && h > 80) {
    const bandHalf = Math.round(w * 0.15);
    const x0 = Math.max(0, Math.floor(w / 2) - bandHalf);
    const x1 = Math.min(w, Math.ceil(w / 2) + bandHalf);
    const colMean = new Float32Array(x1 - x0);
    const scan = fctx.getImageData(x0, 0, x1 - x0, h).data;
    const bandW = x1 - x0;
    for (let y = 0; y < h; y += 3) {
      for (let x = 0; x < bandW; x++) {
        const p = (y * bandW + x) * 4;
        colMean[x] += 0.299 * scan[p] + 0.587 * scan[p + 1] + 0.114 * scan[p + 2];
      }
    }
    // Smooth with a 15px window then take the darkest column.
    const win = Math.max(3, Math.round(w * 0.012));
    let best = Infinity;
    let bestX = gutterX;
    for (let x = 0; x < bandW; x++) {
      let s = 0;
      let c = 0;
      for (let k = -win; k <= win; k++) {
        const xx = x + k;
        if (xx >= 0 && xx < bandW) { s += colMean[xx]; c++; }
      }
      const v = s / Math.max(1, c);
      if (v < best) { best = v; bestX = x0 + x; }
    }
    gutterX = bestX;
  }

  if (brightenGutter && w > 80) {
    // Lift inner 14% binding spine shadow smoothly without harsh seams
    const bandHalf = Math.max(8, Math.round(w * 0.07));
    const startX = Math.max(0, gutterX - bandHalf);
    const bandW = Math.min(w - startX, bandHalf * 2);
    const idata = fctx.getImageData(startX, 0, bandW, h);
    const d = idata.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < bandW; x++) {
        const distNorm = Math.abs(x - (gutterX - startX)) / Math.max(1, bandHalf);
        const weight = Math.max(0, 1 - distNorm); // peak 1.0 at crease
        const boost = 1 + weight * 0.34;
        const p = (y * bandW + x) * 4;
        d[p] = Math.min(255, d[p] * boost + weight * 12);
        d[p + 1] = Math.min(255, d[p + 1] * boost + weight * 12);
        d[p + 2] = Math.min(255, d[p + 2] * boost + weight * 12);
      }
    }
    fctx.putImageData(idata, startX, 0);
  }

  const halfW = Math.max(1, Math.min(w - 1, gutterX));
  const left = document.createElement('canvas');
  left.width = halfW;
  left.height = h;
  left.getContext('2d')!.drawImage(fullCanvas, 0, 0, halfW, h, 0, 0, halfW, h);

  const right = document.createElement('canvas');
  right.width = w - halfW;
  right.height = h;
  right.getContext('2d')!.drawImage(fullCanvas, halfW, 0, w - halfW, h, 0, 0, w - halfW, h);

  const res: [string, string] = [left.toDataURL('image/jpeg', 0.84), right.toDataURL('image/jpeg', 0.84)];
  fullCanvas.width = 1;
  fullCanvas.height = 1;
  left.width = 1;
  left.height = 1;
  right.width = 1;
  right.height = 1;
  return res;
}

export async function splitPageGeneric(
  src: string,
  axis: 'vertical' | 'horizontal'
): Promise<[string, string]> {
  const img = await loadImageElement(src);
  const w = img.naturalWidth;
  const h = img.naturalHeight;

  const c1 = document.createElement('canvas');
  const c2 = document.createElement('canvas');

  if (axis === 'vertical') {
    const halfW = Math.floor(w / 2);
    c1.width = halfW;
    c1.height = h;
    c1.getContext('2d')!.drawImage(img, 0, 0, halfW, h, 0, 0, halfW, h);

    c2.width = w - halfW;
    c2.height = h;
    c2.getContext('2d')!.drawImage(img, halfW, 0, w - halfW, h, 0, 0, w - halfW, h);
  } else {
    const halfH = Math.floor(h / 2);
    c1.width = w;
    c1.height = halfH;
    c1.getContext('2d')!.drawImage(img, 0, 0, w, halfH, 0, 0, w, halfH);

    c2.width = w;
    c2.height = h - halfH;
    c2.getContext('2d')!.drawImage(img, 0, halfH, w, h - halfH, 0, 0, w, h - halfH);
  }

  return [c1.toDataURL('image/jpeg', 0.85), c2.toDataURL('image/jpeg', 0.85)];
}

export type TimestampCorner = 'bl' | 'br' | 'tl' | 'tr';

export async function applyTimestampOverlay(
  src: string,
  locationLabel: string,
  format: 'locale' | 'iso' = 'locale',
  corner: TimestampCorner = 'bl',
  gpsCoords?: string
): Promise<string> {
  const img = await loadImageElement(src);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);

  const now = new Date();
  const stamp =
    format === 'iso'
      ? `${now.toISOString().slice(0, 10)} · ${now.toTimeString().slice(0, 5)}`
      : `${now.toLocaleDateString()} · ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  const loc = locationLabel.trim() || 'OpenScan Verified Offline';
  const line2 = gpsCoords ? `${loc} · ${gpsCoords}` : loc;
  const pad = Math.max(10, Math.round(canvas.width * 0.015));
  let fontSize = Math.max(16, Math.round(canvas.width * 0.028));
  const maxBoxW = Math.max(80, canvas.width - pad * 2);
  // Shrink the font until the timestamp box fits the canvas width.
  for (let tries = 0; tries < 8; tries++) {
    ctx.font = `600 ${fontSize}px monospace`;
    const need = Math.max(ctx.measureText(stamp).width, ctx.measureText(line2).width) + 32;
    if (need <= maxBoxW || fontSize <= 12) break;
    fontSize = Math.max(12, Math.round(fontSize * 0.85));
  }
  // Height containment: the box must also fit vertically (short/wide images).
  const maxFontByHeight = Math.floor((canvas.height - pad * 2) / 2.7);
  if (maxFontByHeight >= 12 && fontSize > maxFontByHeight) fontSize = maxFontByHeight;
  ctx.font = `600 ${fontSize}px monospace`;
  const boxW = Math.min(maxBoxW, Math.max(ctx.measureText(stamp).width, ctx.measureText(line2).width) + 32);
  const boxH = fontSize * 2.7;
  const bx = corner === 'br' || corner === 'tr' ? Math.max(pad, canvas.width - boxW - pad) : pad;
  const by = corner === 'tl' || corner === 'tr' ? pad : Math.max(pad, canvas.height - boxH - pad);

  ctx.fillStyle = 'rgba(11, 11, 11, 0.88)';
  ctx.fillRect(bx, by, boxW, boxH);
  ctx.fillStyle = '#f9f8f9';
  ctx.fillText(stamp, bx + 16, by + fontSize + 6, Math.max(10, boxW - 32));
  ctx.fillStyle = '#a3cfff';
  ctx.fillText(line2, bx + 16, by + fontSize * 2.15, Math.max(10, boxW - 32));

  return canvas.toDataURL('image/jpeg', 0.85);
}

export async function applyWatermarkOverlay(
  src: string,
  text: string,
  opacity = 0.25,
  tiled = true
): Promise<string> {
  const img = await loadImageElement(src);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);

  const label = text.trim() || 'CONFIDENTIAL';
  const fontSize = Math.max(28, Math.round(canvas.width * 0.055));
  ctx.save();
  ctx.globalAlpha = Math.min(0.85, Math.max(0.08, opacity));
  ctx.fillStyle = '#18181b';
  ctx.font = `700 ${fontSize}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (tiled) {
    const stepX = Math.max(260, fontSize * label.length * 0.85);
    const stepY = Math.max(180, fontSize * 3.5);
    for (let y = 0; y < canvas.height + stepY; y += stepY) {
      for (let x = 0; x < canvas.width + stepX; x += stepX) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-Math.PI / 6);
        ctx.fillText(label, 0, 0);
        ctx.restore();
      }
    }
  } else {
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(-Math.PI / 5);
    ctx.fillText(label, 0, 0);
  }
  ctx.restore();
  return canvas.toDataURL('image/jpeg', 0.85);
}

export async function applySignatureOverlay(
  docImageUrl: string,
  sigDataUrl: string,
  posXRatio = 0.65,
  posYRatio = 0.72,
  widthRatio = 0.28
): Promise<string> {
  const [docImg, sigImg] = await Promise.all([loadImageElement(docImageUrl), loadImageElement(sigDataUrl)]);
  const canvas = document.createElement('canvas');
  canvas.width = docImg.naturalWidth;
  canvas.height = docImg.naturalHeight;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(docImg, 0, 0);

  const sw = Math.round(canvas.width * widthRatio);
  const sh = Math.round((sigImg.naturalHeight / Math.max(1, sigImg.naturalWidth)) * sw);
  const dx = Math.min(canvas.width - sw - 12, Math.max(12, Math.round(canvas.width * posXRatio)));
  const dy = Math.min(canvas.height - sh - 12, Math.max(12, Math.round(canvas.height * posYRatio)));
  ctx.drawImage(sigImg, dx, dy, sw, sh);
  return canvas.toDataURL('image/jpeg', 0.86);
}

export async function removeSignOrWatermarkFilter(src: string, threshold = 155): Promise<string> {
  const img = await loadImageElement(src);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imageData.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const isRedOrBlueStamp = Math.abs(r - b) > 38 && lum > 95;
    if (lum > threshold || isRedOrBlueStamp) {
      d[i] = 255;
      d[i + 1] = 255;
      d[i + 2] = 255;
    } else {
      d[i] = Math.max(0, r * 0.78);
      d[i + 1] = Math.max(0, g * 0.78);
      d[i + 2] = Math.max(0, b * 0.78);
    }
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.86);
}

export async function restorePictureFilter(src: string, sharpenAmount = 0.45, brightnessLift = 14): Promise<string> {
  const img = await loadImageElement(src);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);

  const srcData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const outData = ctx.createImageData(canvas.width, canvas.height);
  const s = srcData.data;
  const o = outData.data;
  const w = canvas.width;
  const h = canvas.height;
  const k = sharpenAmount;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        o[idx] = Math.min(255, s[idx] + brightnessLift);
        o[idx + 1] = Math.min(255, s[idx + 1] + brightnessLift);
        o[idx + 2] = Math.min(255, s[idx + 2] + brightnessLift);
        o[idx + 3] = 255;
        continue;
      }
      const up = ((y - 1) * w + x) * 4;
      const dn = ((y + 1) * w + x) * 4;
      const lf = (y * w + (x - 1)) * 4;
      const rt = (y * w + (x + 1)) * 4;
      for (let c = 0; c < 3; c++) {
        const val = s[idx + c] * (1 + 4 * k) - k * (s[up + c] + s[dn + c] + s[lf + c] + s[rt + c]) + brightnessLift;
        o[idx + c] = Math.min(255, Math.max(0, (val - 128) * 1.08 + 128));
      }
      o[idx + 3] = 255;
    }
  }
  ctx.putImageData(outData, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.88);
}

export async function stitchLongImage(imageUrls: string[], maxHeightPx = 7600): Promise<string> {
  if (imageUrls.length === 0) return '';
  // Probe sizes first, then load/draw/close one page at a time so N full-res
  // bitmaps are never held concurrently (the old Promise.all held them all).
  // Sequential probes (each may decode the page): a Promise.all here held
  // every page's decode backing concurrently on long documents.
  const dims: Array<{ width: number; height: number }> = [];
  for (const u of imageUrls) dims.push(await probeImageSize(u));
  // Single rounding pass: fix finalW first, compute per-page heights from
  // it, and size the canvas to their exact sum. (The old two-pass rounding
  // drifted up to ~1px/page and silently clipped the last page's footer.)
  let finalW = Math.max(8, Math.min(1080, Math.max(...dims.map((d) => d.width))));
  const heightsAt = (fw: number) =>
    dims.map((d) => Math.max(1, Math.round((d.height / Math.max(1, d.width)) * fw)));
  let pageHeights = heightsAt(finalW);
  let guard = 0;
  while (pageHeights.reduce((s, h) => s + h, 0) > maxHeightPx && finalW > 8 && guard++ < 40) {
    finalW = Math.max(8, Math.floor(finalW * 0.95));
    pageHeights = heightsAt(finalW);
  }
  const totalHeight = pageHeights.reduce((s, h) => s + h, 0);

  const canvas = document.createElement('canvas');
  canvas.width = finalW;
  canvas.height = Math.max(1, totalHeight);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  let y = 0;
  for (let i = 0; i < imageUrls.length; i++) {
    const img = await loadImageElement(imageUrls[i]);
    try {
      const dh = pageHeights[i];
      ctx.drawImage(img, 0, y, finalW, dh);
      y += dh;
    } finally {
      (img as unknown as ImageBitmap).close?.();
    }
  }
  const out = canvas.toDataURL('image/jpeg', 0.82);
  canvas.width = 1;
  canvas.height = 1;
  return out;
}

export async function detectCountCamPoints(
  src: string,
  sensitivity = 42
): Promise<Array<{ xPct: number; yPct: number }>> {
  const img = await loadImageElement(src);
  const iw = Math.max(1, img.naturalWidth || 800);
  const ih = Math.max(1, img.naturalHeight || 1000);
  const fitScale = Math.min(1, 320 / Math.max(iw, ih));
  const w = Math.max(8, Math.round(iw * fitScale));
  const h = Math.max(8, Math.round(ih * fitScale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  let sumLum = 0;
  const lumArr = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const lum = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    lumArr[i] = lum;
    sumLum += lum;
  }
  const meanLum = sumLum / (w * h);

  const points: Array<{ xPct: number; yPct: number }> = [];
  for (let y = 10; y < h - 10; y += 14) {
    for (let x = 10; x < w - 10; x += 14) {
      const diff = Math.abs(lumArr[y * w + x] - meanLum);
      if (diff > sensitivity) {
        const tooClose = points.some(
          (p) => Math.hypot(p.xPct - (x / w) * 100, p.yPct - (y / h) * 100) < 9
        );
        if (!tooClose) {
          points.push({ xPct: (x / w) * 100, yPct: (y / h) * 100 });
        }
      }
      if (points.length >= 40) break;
    }
    if (points.length >= 40) break;
  }
  return points;
}

export function generateSampleCanvasImage(
  title: string,
  subtitle: string,
  lines: string[],
  variant: 'doc' | 'ktp' | 'whiteboard' | 'receipt' | 'countcam' = 'doc'
): string {
  const canvas = document.createElement('canvas');
  canvas.width = variant === 'ktp' ? 860 : 800;
  canvas.height = variant === 'ktp' ? 540 : 1060;
  const ctx = canvas.getContext('2d')!;

  if (variant === 'ktp') {
    const grad = ctx.createLinearGradient(0, 0, 860, 540);
    grad.addColorStop(0, '#eef6ff');
    grad.addColorStop(1, '#dbeafe');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 860, 540);
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 4;
    ctx.strokeRect(18, 18, 824, 504);
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 28px sans-serif';
    ctx.fillText(title, 44, 66);
    ctx.fillStyle = '#18181b';
    ctx.font = '600 20px monospace';
    lines.forEach((line, idx) => ctx.fillText(line, 44, 134 + idx * 42));
    ctx.fillStyle = '#93c5fd';
    ctx.fillRect(620, 120, 180, 220);
    ctx.fillStyle = '#0f172a';
    ctx.font = '600 18px sans-serif';
    ctx.fillText('PHOTO', 678, 235);
    return canvas.toDataURL('image/jpeg', 0.85);
  }

  if (variant === 'countcam') {
    ctx.fillStyle = '#e4e4e7';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const cols = 4;
    const rows = 4;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.beginPath();
        ctx.arc(140 + c * 170, 200 + r * 200, 48, 0, Math.PI * 2);
        ctx.fillStyle = '#27272a';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(140 + c * 170, 200 + r * 200, 24, 0, Math.PI * 2);
        ctx.fillStyle = '#a1a1aa';
        ctx.fill();
      }
    }
    return canvas.toDataURL('image/jpeg', 0.84);
  }

  ctx.fillStyle = variant === 'whiteboard' ? '#fafafa' : '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#d4d4d8';
  ctx.lineWidth = 4;
  ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56);

  ctx.fillStyle = '#09090b';
  ctx.font = '700 32px sans-serif';
  ctx.fillText(title, 64, 108);

  ctx.fillStyle = '#52525b';
  ctx.font = '500 20px sans-serif';
  ctx.fillText(subtitle, 64, 148);

  ctx.fillStyle = '#d4d4d8';
  ctx.fillRect(64, 174, canvas.width - 128, 2);

  ctx.fillStyle = variant === 'whiteboard' ? '#0369a1' : '#27272a';
  ctx.font = variant === 'receipt' ? '500 22px monospace' : '400 22px sans-serif';
  lines.forEach((line, idx) => {
    ctx.fillText(line, 64, 232 + idx * 46);
  });

  return canvas.toDataURL('image/jpeg', 0.84);
}
