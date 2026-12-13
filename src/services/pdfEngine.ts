import { PDFDocument, PageSizes, StandardFonts, rgb } from '@cantoo/pdf-lib';
import { Capacitor } from '@capacitor/core';
import type { DocumentItem, PaperSize } from '../types/app';
import { loadImageElement } from './imageEngine';

export const PAPER_DIMENSIONS: Record<PaperSize, [number, number]> = {
  A4: PageSizes.A4, // 595.28 x 841.89 pt
  F4: [609.45, 935.43], // 215mm x 330mm Indonesian Folio
  Letter: PageSizes.Letter,
};

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToUint8(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function dataUrlToJpegBytes(dataUrl: string, quality = 0.82): Promise<Uint8Array> {
  const img = await loadImageElement(dataUrl);
  try {
    // Defensive cap: pages from the capped scan pipeline are <=2048px, but
    // imported/normalized raws can be far larger (24MP canvas OOM risk).
    const srcW = img.naturalWidth || 800;
    const srcH = img.naturalHeight || 1000;
    const capScale = Math.min(1, 2048 / Math.max(srcW, srcH));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(srcW * capScale));
    canvas.height = Math.max(1, Math.round(srcH * capScale));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpegUrl = canvas.toDataURL('image/jpeg', quality);
    canvas.width = 1;
    canvas.height = 1;
    return base64ToUint8(jpegUrl.split(',')[1] ?? '');
  } finally {
    // Release decoded bitmap backing store (no-op for <img> fallbacks).
    (img as unknown as ImageBitmap).close?.();
  }
}

/** Page size follows the image orientation (landscape scans get landscape pages). */
function pageSizeFor(imgW: number, imgH: number, paperSize: PaperSize): [number, number] {
  const [pw, ph] = PAPER_DIMENSIONS[paperSize];
  return imgW > imgH ? [ph, pw] : [pw, ph];
}

export async function createPdfFromImages(
  imageDataUrls: string[],
  paperSize: PaperSize = 'A4',
  jpegQuality = 0.88,
  title = 'OpenScan Document'
): Promise<{ pdfBytes: Uint8Array; pdfBase64: string }> {
  if (!imageDataUrls || imageDataUrls.length === 0) {
    throw new Error('createPdfFromImages: no images');
  }
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(title);
  pdfDoc.setProducer('OpenScan (@cantoo/pdf-lib)');

  for (const url of imageDataUrls) {
    const jpgBytes = await dataUrlToJpegBytes(url, jpegQuality);
    const embedded = await pdfDoc.embedJpg(jpgBytes);
    const [pw, ph] = pageSizeFor(embedded.width, embedded.height, paperSize);
    const page = pdfDoc.addPage([pw, ph]);
    const margin = 20;
    const availW = pw - margin * 2;
    const availH = ph - margin * 2;
    const scale = Math.min(availW / embedded.width, availH / embedded.height);
    const dw = embedded.width * scale;
    const dh = embedded.height * scale;
    page.drawImage(embedded, {
      x: (pw - dw) / 2,
      y: (ph - dh) / 2,
      width: dw,
      height: dh,
    });
  }

  const pdfBytes = await pdfDoc.save();
  return { pdfBytes, pdfBase64: uint8ToBase64(pdfBytes) };
}

export async function mergeDocumentsToPdf(
  docs: DocumentItem[],
  paperSize: PaperSize = 'A4'
): Promise<{ pdfBytes: Uint8Array; pdfBase64: string; pageImages: string[] }> {
  const merged = await PDFDocument.create();
  merged.setProducer('OpenScan Merge Engine');
  const pageImages: string[] = [];

  for (const doc of docs) {
    if (doc.pdfBase64) {
      try {
        const srcPdf = await PDFDocument.load(base64ToUint8(doc.pdfBase64));
        // copyPages copies ALL stored-PDF pages, but pageImages below tracks
        // doc.pages only. If counts diverge (imported PDFs keep one synthetic
        // preview page), the merged doc would desync — fall back to images.
        if (srcPdf.getPageCount() === doc.pages.length) {
          const copied = await merged.copyPages(srcPdf, srcPdf.getPageIndices());
          copied.forEach((p) => merged.addPage(p));
          doc.pages.forEach((p) => pageImages.push(p.imageDataUrl));
          continue;
        }
      } catch {
        // Fallback to page images below
      }
    }
    for (const p of doc.pages) {
      pageImages.push(p.imageDataUrl);
      const jpgBytes = await dataUrlToJpegBytes(p.imageDataUrl, 0.88);
      const img = await merged.embedJpg(jpgBytes);
      const [pw, ph] = pageSizeFor(img.width, img.height, paperSize);
      const page = merged.addPage([pw, ph]);
      const scale = Math.min((pw - 32) / img.width, (ph - 32) / img.height);
      page.drawImage(img, {
        x: (pw - img.width * scale) / 2,
        y: (ph - img.height * scale) / 2,
        width: img.width * scale,
        height: img.height * scale,
      });
    }
  }

  const pdfBytes = await merged.save();
  return { pdfBytes, pdfBase64: uint8ToBase64(pdfBytes), pageImages };
}

export async function splitDocumentPages(
  doc: DocumentItem,
  zeroBasedIndices: number[],
  paperSize: PaperSize = 'A4'
): Promise<{ pdfBytes: Uint8Array; pdfBase64: string; selectedUrls: string[] }> {
  const selectedUrls = zeroBasedIndices
    .filter((i) => i >= 0 && i < doc.pages.length)
    .map((i) => doc.pages[i].imageDataUrl);
  const { pdfBytes, pdfBase64 } = await createPdfFromImages(selectedUrls, paperSize, 0.88, `${doc.title} (Split)`);
  return { pdfBytes, pdfBase64, selectedUrls };
}

export async function addProtectedCoverMetadata(
  doc: DocumentItem,
  pinCode: string,
  paperSize: PaperSize = 'A4'
): Promise<{ pdfBytes: Uint8Array; pdfBase64: string }> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`${doc.title} [Protected]`);
  pdfDoc.setSubject(`Protected with OpenScan Vault PIN (${pinCode.length} digits)`);
  const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  for (const p of doc.pages) {
    const jpgBytes = await dataUrlToJpegBytes(p.imageDataUrl, 0.88);
    const img = await pdfDoc.embedJpg(jpgBytes);
    const [pw, ph] = pageSizeFor(img.width, img.height, paperSize);
    const page = pdfDoc.addPage([pw, ph]);
    const scale = Math.min((pw - 40) / img.width, (ph - 60) / img.height);
    page.drawImage(img, {
      x: (pw - img.width * scale) / 2,
      y: (ph - img.height * scale) / 2,
      width: img.width * scale,
      height: img.height * scale,
    });
    page.drawText('OPENSCAN PROTECTED VAULT COPY', {
      x: 24,
      y: 16,
      size: 9,
      font,
      color: rgb(0.45, 0.52, 0.62),
    });
  }
  const pdfBytes = await pdfDoc.save();
  return { pdfBytes, pdfBase64: uint8ToBase64(pdfBytes) };
}

export function triggerBlobDownload(blob: Blob, filename: string): boolean {
  const url = URL.createObjectURL(blob);
  let ok = false;
  try {
    if (!Capacitor.isNativePlatform()) {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      ok = true;
    } else {
      // `<a download>` is commonly ignored in Capacitor WebViews (silent
      // no-op). Opening the blob URL gives the user a visible save/share
      // surface; report success only when a window actually opened.
      const w = window.open(url, '_blank');
      if (w) {
        ok = true;
      }
      // Popup blocked: report failure honestly instead of a silent no-op
      // download that never reaches the user (callers toast the error).
    }
  } catch {
    ok = false;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return ok;
}

function rtfUnicodeUnit(code: number): string {
  return code > 32767 ? `\\u${code - 65536}?` : `\\u${code}?`;
}

export function escapeRtf(text: string): string {
  let out = '';
  // Iterate by code point so astral characters emit a proper UTF-16
  // surrogate pair of \u escapes instead of one mangled unit.
  for (const ch of text) {
    if (ch === '\\') out += '\\\\';
    else if (ch === '{') out += '\\{';
    else if (ch === '}') out += '\\}';
    else if (ch.codePointAt(0)! > 0x7f) {
      const cp = ch.codePointAt(0)!;
      if (cp > 0xffff) {
        const v = cp - 0x10000;
        out += rtfUnicodeUnit(0xd800 + (v >> 10)) + rtfUnicodeUnit(0xdc00 + (v & 0x3ff));
      } else {
        out += rtfUnicodeUnit(cp);
      }
    } else {
      out += ch;
    }
  }
  return out;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportAsWordRtf(doc: DocumentItem): void {
  const body = doc.pages
    .map((p, idx) => `\\b Page ${idx + 1}\\b0\\par ${escapeRtf(p.ocrText || doc.title).replace(/\n/g, '\\par ')}\\par\\par`)
    .join('');
  const rtf = `{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0 Arial;}}\\fs22 \\b ${escapeRtf(doc.title)}\\b0\\par\\par ${body}}`;
  triggerBlobDownload(new Blob([rtf], { type: 'application/rtf' }), `${safeFileName(doc.title)}.rtf`);
}

export function exportAsExcelCsv(doc: DocumentItem): void {
  const rows = [['Page', 'Document', 'Extracted Line']];
  doc.pages.forEach((p, idx) => {
    const lines = (p.ocrText || doc.title).split(/\r?\n/).filter(Boolean);
    lines.forEach((line) => {
      rows.push([String(idx + 1), doc.title, line]);
    });
  });
  const csv =
    '\uFEFF' +
    rows
      .map((r) =>
        r
          .map((cell) => {
            // Neutralise spreadsheet formula injection from OCR/user text.
            // Check after leading whitespace too: importers strip/skip it
            // before formula parsing (" =cmd…" must not slip through).
            const safe = /^\s*[=+\-@|%]/.test(cell) ? `'${cell}` : cell;
            return `"${safe.replace(/"/g, '""')}"`;
          })
          .join(','),
      )
      .join('\r\n');
  triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), `${safeFileName(doc.title)}.csv`);
}

export function exportAsPptHtmlSlides(doc: DocumentItem): void {
  const slides = doc.pages
    .map(
      (p, idx) => `
      <section style="min-height:92vh;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:32px;border-bottom:2px solid #e2e8f0;page-break-after:always;">
        <h2 style="font-family:sans-serif;color:#0f172a;margin:0 0 16px;">${escapeHtml(doc.title)} — Slide ${idx + 1}</h2>
        <img src="${escapeHtml(p.imageDataUrl)}" alt="" style="max-width:90%;max-height:72vh;border:1px solid #cbd5e1;border-radius:8px;" />
        <p style="font-family:sans-serif;color:#475569;max-width:720px;margin-top:16px;">${escapeHtml(p.ocrText || '')}</p>
      </section>`
    )
    .join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(doc.title)} Slides</title></head><body style="margin:0;background:#f8fafc;">${slides}</body></html>`;
  triggerBlobDownload(new Blob([html], { type: 'text/html' }), `${safeFileName(doc.title)}-slides.html`);
}

export function safeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'openscan_export';
}
