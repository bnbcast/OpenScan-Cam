import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  Eraser,
  FilePlus2,
  Highlighter,
  Lock,
  Printer,
  QrCode,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import { TOOL_CATALOG } from '../i18n/translations';
import {
  applySignatureOverlay,
  applyWatermarkOverlay,
  detectCountCamPoints,
  estimateDataUrlBytes,
  flattenAnnotationsOnImage,
  formatBytes,
  generateSampleCanvasImage,
  loadImageElement,
  makeThumbnail300,
  normalizeImageBlobToDataUrl,
  removeSignOrWatermarkFilter,
  restorePictureFilter,
  scaleAndFilterImage,
  stitchLongImage,
} from '../services/imageEngine';
import { decodeQrFromImageUrl, decodeQrFromVideoFrame } from '../services/offlineSmartEngine';
import {
  addProtectedCoverMetadata,
  createPdfFromImages,
  exportAsExcelCsv,
  exportAsPptHtmlSlides,
  exportAsWordRtf,
  mergeDocumentsToPdf,
  safeFileName,
  splitDocumentPages,
  triggerBlobDownload,
} from '../services/pdfEngine';
import type {
  AnnotationItem,
  DocumentItem,
  Language,
  PaperSize,
  SignatureAsset,
  ToolId,
} from '../types/app';

interface ToolWorkspaceModalProps {
  toolId: ToolId | null;
  initialDoc: DocumentItem | null;
  documents: DocumentItem[];
  signatures: SignatureAsset[];
  language: Language;
  defaultPaperSize: PaperSize;
  activeFolderId: string | null;
  onClose: () => void;
  onSaveDocument: (doc: DocumentItem) => Promise<void>;
  onUpdateDocument: (doc: DocumentItem) => Promise<void>;
  onSaveSignature: (sig: SignatureAsset) => Promise<void>;
  onDeleteSignature?: (id: string) => Promise<void>;
  onToast: (msg: string) => void;
}

export const ToolWorkspaceModal: React.FC<ToolWorkspaceModalProps> = ({
  toolId,
  initialDoc,
  documents,
  signatures,
  language,
  defaultPaperSize,
  activeFolderId,
  onClose,
  onSaveDocument,
  onUpdateDocument,
  onSaveSignature,
  onDeleteSignature,
  onToast,
}) => {
  const [selectedDocId, setSelectedDocId] = useState<string>(initialDoc?.id || documents[0]?.id || '');
  const [mergeSelectedIds, setMergeSelectedIds] = useState<string[]>([]);
  const [splitSelectedPages, setSplitSelectedPages] = useState<number[]>([0]);
  const [watermarkText, setWatermarkText] = useState('CONFIDENTIAL');
  const [watermarkOpacity, setWatermarkOpacity] = useState(0.28);
  const [watermarkTiled, setWatermarkTiled] = useState(true);
  const [compressQuality, setCompressQuality] = useState(60);
  const [compressPreviewUrl, setCompressPreviewUrl] = useState<string | null>(null);
  const [compressBytes, setCompressBytes] = useState<number>(0);
  const [lockPin, setLockPin] = useState(''); // no pre-filled known PIN: user must choose one (min 4 chars enforced by the Lock button)
  const [removeThreshold, setRemoveThreshold] = useState(155);
  const [restoreSharpen, setRestoreSharpen] = useState(0.45);
  const [restoreLift, setRestoreLift] = useState(14);
  const [processedPreview, setProcessedPreview] = useState<string | null>(null);

  const [annList, setAnnList] = useState<AnnotationItem[]>([]);
  const [annStroke, setAnnStroke] = useState<AnnotationItem | null>(null);
  // Per-document annotation stash: switching docs used to destroy unsaved
  // strokes. Stash on switch (committing any in-progress stroke), restore
  // when returning to the same document in this modal session.
  const annStashRef = useRef(new Map<string, AnnotationItem[]>());
  const annListRef = useRef<AnnotationItem[]>([]);
  const annStrokeRef = useRef<AnnotationItem | null>(null);
  annListRef.current = annList;
  annStrokeRef.current = annStroke;
  const prevAnnDocRef = useRef<string | null>(null);
  const compressGenRef = useRef(0);
  const wmGenRef = useRef(0);
  const countCamTouchedRef = useRef(false);
  const mergeSeedKeyRef = useRef('');
  const [mergeBusy, setMergeBusy] = useState(false);
  const [splitBusy, setSplitBusy] = useState(false);
  const [qrCamError, setQrCamError] = useState<string | null>(null);
  const [annColor, setAnnColor] = useState('#FACC15');

  const sigCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDrawingSig, setIsDrawingSig] = useState(false);

  const patchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const patchGenRef = useRef(0);
  const [patchReady, setPatchReady] = useState(false);
  const [isPatching, setIsPatching] = useState(false);

  const [countCamImg, setCountCamImg] = useState<string>('');
  const [countPoints, setCountPoints] = useState<Array<{ xPct: number; yPct: number }>>([]);

  const [qrResult, setQrResult] = useState<string>('');
  const [qrCamActive, setQrCamActive] = useState(false);
  const [qrInputText, setQrInputText] = useState('https://github.com');
  const qrVideoRef = useRef<HTMLVideoElement | null>(null);
  const qrStreamRef = useRef<MediaStream | null>(null);
  const qrGenRef = useRef(0);
  // Callback ref: attaches the stream whenever the <video> (re)mounts. The
  // old imperative assign ran before the conditional video existed, so the
  // QR camera showed black forever while the stream ran unseen.
  const attachQrVideoRef = useCallback((el: HTMLVideoElement | null) => {
    qrVideoRef.current = el;
    if (el && qrStreamRef.current && el.srcObject !== qrStreamRef.current) {
      el.srcObject = qrStreamRef.current;
      el.play().catch(() => {});
    }
  }, []);

  const [sortPagesOrder, setSortPagesOrder] = useState<DocumentItem['pages']>([]);

  const fileUploadRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSelectedDocId(initialDoc?.id || documents[0]?.id || '');
    setProcessedPreview(null);
    setCompressPreviewUrl(null);
    setCompressBytes(0);
    setQrResult('');
    // Merge preselect only once per tool+doc session: this effect re-runs on
    // any documents identity change and used to clobber manual checkbox
    // choices back to docs 0+1.
    const seedKey = `${toolId ?? ''}:${initialDoc?.id ?? ''}`;
    if (toolId === 'edit_merge' && documents.length >= 2 && mergeSeedKeyRef.current !== seedKey) {
      mergeSeedKeyRef.current = seedKey;
      setMergeSelectedIds([documents[0].id, documents[1].id]);
    }
    if (toolId === 'util_countcam' && !countCamTouchedRef.current) {
      const sample = generateSampleCanvasImage('CountCam Sample', '', [], 'countcam');
      setCountCamImg(sample);
      setCountPoints([]);
      detectCountCamPoints(sample)
        .then(setCountPoints)
        .catch(() => {
          onToast(
            language === 'id' ? 'Deteksi hitung gagal.' : 'Count detection failed.'
          );
        });
    }
    return () => {
      qrGenRef.current++; // invalidate any pending getUserMedia start
      if (qrStreamRef.current) {
        qrStreamRef.current.getTracks().forEach((t) => t.stop());
        qrStreamRef.current = null;
      }
      setQrCamActive(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolId, initialDoc, documents]);

  const activeDoc = documents.find((d) => d.id === selectedDocId) || documents[0] || null;
  const toolMeta = TOOL_CATALOG.find((t) => t.id === toolId);

  // Annotate stash/restore per document (see annStashRef above).
  useEffect(() => {
    const docId = activeDoc?.id ?? null;
    const prevId = prevAnnDocRef.current;
    if (prevId && prevId !== docId) {
      const pendingStroke = annStrokeRef.current;
      annStashRef.current.set(
        prevId,
        pendingStroke ? [...annListRef.current, pendingStroke] : annListRef.current
      );
    }
    if (prevId !== docId) {
      setAnnList(docId ? annStashRef.current.get(docId) ?? [] : []);
      setAnnStroke(null);
    }
    prevAnnDocRef.current = docId;
  }, [activeDoc?.id]);

  useEffect(() => {
    if (activeDoc && toolId === 'edit_sort') {
      setSortPagesOrder([...activeDoc.pages]);
    }
  }, [activeDoc, toolId]);

  useEffect(() => {
    if (toolId !== 'edit_smart_delete' || !activeDoc?.pages[0]) {
      setPatchReady(false);
      return;
    }
    const gen = ++patchGenRef.current;
    setPatchReady(false);
    const srcPage = activeDoc.pages[0];
    loadImageElement(srcPage.imageDataUrl)
      .then((img) => {
        if (gen !== patchGenRef.current) {
          (img as unknown as ImageBitmap).close?.();
          return; // stale load for a previous doc
        }
        const c = patchCanvasRef.current;
        if (!c) {
          (img as unknown as ImageBitmap).close?.();
          return;
        }
        // Full resolution (old 720px cap destroyed scan resolution), but
        // capped at 2560px long side like the rest of the pipeline so a
        // legacy 48MP import cannot OOM the WebView canvas.
        const capScale = Math.min(1, 2560 / Math.max(img.naturalWidth, img.naturalHeight));
        c.width = Math.max(1, Math.round(img.naturalWidth * capScale));
        c.height = Math.max(1, Math.round(img.naturalHeight * capScale));
        c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
        (img as unknown as ImageBitmap).close?.();
        setPatchReady(true);
      })
      .catch(() => {
        if (gen === patchGenRef.current) {
          setPatchReady(false);
          onToast(
            language === 'id'
              ? 'Gagal memuat gambar untuk smart-delete.'
              : 'Could not load the image for smart-delete.'
          );
        }
      });
    return () => {
      patchGenRef.current++;
    };
  }, [toolId, activeDoc]);

  useEffect(() => {
    if (toolId === 'edit_compress' && activeDoc?.pages[0]) {
      const gen = ++compressGenRef.current;
      const doc = activeDoc;
      const qLevel = compressQuality / 100;
      loadImageElement(doc.pages[0].imageDataUrl)
        .then((img) => {
          if (gen !== compressGenRef.current) return; // stale (doc/quality changed)
          const canvas = document.createElement('canvas');
          const scale = compressQuality < 55 ? 0.65 : compressQuality < 75 ? 0.82 : 1;
          // Single common scale: independent per-axis floors stretched
          // narrow/tall pages (aspect distortion).
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
          const url = canvas.toDataURL('image/jpeg', qLevel);
          canvas.width = 1;
          canvas.height = 1;
          if (gen !== compressGenRef.current) return;
          setCompressPreviewUrl(url);
          setCompressBytes(estimateDataUrlBytes(url) * doc.pages.length);
        })
        .catch(() => {
          if (gen === compressGenRef.current) setCompressPreviewUrl(null);
        });
      return () => {
        compressGenRef.current++;
      };
    }
  }, [toolId, activeDoc, compressQuality]);

  if (!toolId) return null;

  const handleFileImportInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = ''; // allow re-picking the same files later
    if (files.length === 0) return;

    if (toolId === 'import_image') {
      const imageUrls: string[] = [];
      const successNames: string[] = []; // aligned with imageUrls (partial failures must not shift names)
      for (const f of files) {
        if (f.size > 32 * 1024 * 1024) {
          onToast(
            language === 'id'
              ? `Gambar terlalu besar (maks 32 MB): ${f.name}`
              : `Image too large (max 32 MB): ${f.name}`
          );
          continue;
        }
        try {
          // EXIF-normalize once at ingest (same authority as the scanner),
          // instead of trusting browser drawImage orientation behaviour.
          const normalized = await normalizeImageBlobToDataUrl(f);
          const scaled = await scaleAndFilterImage(normalized, 'original', 'balanced');
          imageUrls.push(scaled.dataUrl);
          successNames.push(f.name);
        } catch {
          onToast(
            language === 'id'
              ? `Gagal membuka ${f.name}.`
              : `Could not open ${f.name}.`,
          );
        }
      }
      if (!imageUrls.length) return;
      // Sequential thumbnails (Promise.all decoded every page concurrently).
      const pages: DocumentItem['pages'] = [];
      let firstThumbUrl = '';
      for (let idx = 0; idx < imageUrls.length; idx++) {
        const m = await makeThumbnail300(imageUrls[idx]);
        if (idx === 0) firstThumbUrl = m.thumbUrl;
        pages.push({
          id: `pg-${Date.now()}-${idx}`,
          pageIndex: idx,
          imageDataUrl: imageUrls[idx],
          ocrText: successNames[idx] || '',
          width: m.width,
          height: m.height,
        });
      }
      try {
        await onSaveDocument({
        id: `doc-${Date.now()}`,
        folderId: activeFolderId,
        title: successNames[0].replace(/\.[^.]+$/, '') || 'Imported_Images',
        kind: 'image',
        scanMode: 'import',
        pageCount: pages.length,
        sizeBytes: imageUrls.reduce((a, u) => a + estimateDataUrlBytes(u), 0),
        thumbDataUrl: firstThumbUrl,
        pages,
        isLocked: false,
        starred: false,
        deletedAt: null,
        lastOpenedAt: Date.now(),
        createdAt: Date.now(),
        });
      } catch {
        onToast(
          language === 'id' ? 'Impor gambar gagal disimpan.' : 'Could not save imported images.'
        );
        return;
      }
      onToast(language === 'id' ? `${imageUrls.length} gambar diimpor.` : `${imageUrls.length} image(s) imported.`);
      onClose();
      return;
    }

    const file = files[0];
    const isPdf = file.name.toLowerCase().endsWith('.pdf');
    // Size guards before any whole-file read (a huge text/PDF otherwise
    // OOMs the WebView before the 4000-char slice ever applies).
    if (isPdf && file.size > 25 * 1024 * 1024) {
      onToast(
        language === 'id' ? 'PDF terlalu besar (maks 25 MB).' : 'PDF too large (max 25 MB).'
      );
      return;
    }
    let textContent = '';
    let pdfBase64: string | undefined;

    try {
      if (isPdf) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        pdfBase64 = btoa(bin);
        textContent = `PDF Document: ${file.name} (${formatBytes(file.size)})`;
      } else {
        textContent = await file.slice(0, 256 * 1024).text();
      }

      const previewImg = generateSampleCanvasImage(
        file.name,
        `${formatBytes(file.size)} · Imported File`,
        textContent.split(/\r?\n/).slice(0, 12),
        'doc'
      );
      const thumb = await makeThumbnail300(previewImg);

      await onSaveDocument({
        id: `doc-${Date.now()}`,
        folderId: activeFolderId,
        title: file.name.replace(/\.[^.]+$/, ''),
        kind: isPdf ? 'pdf' : 'doc',
        scanMode: 'import',
        pageCount: 1,
        sizeBytes: file.size,
        thumbDataUrl: thumb.thumbUrl,
        pages: [
          {
            id: `pg-${Date.now()}`,
            pageIndex: 0,
            imageDataUrl: previewImg,
            ocrText: textContent.slice(0, 4000),
            width: thumb.width,
            height: thumb.height,
          },
        ],
        pdfBase64,
        isLocked: false,
        starred: false,
        deletedAt: null,
        lastOpenedAt: Date.now(),
        createdAt: Date.now(),
      });
    } catch {
      onToast(language === 'id' ? 'Impor file gagal.' : 'File import failed.');
      return;
    }
    onToast(language === 'id' ? 'File berhasil diimpor.' : 'File imported to Vault.');
    onClose();
  };

  const getCanvasPoint = (canvas: HTMLCanvasElement, clientX: number, clientY: number) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const applyPatchAt = (clientX: number, clientY: number) => {
    const canvas = patchCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getCanvasPoint(canvas, clientX, clientY);
    // Brush radius scales with the (now full-resolution) canvas so the
    // touch feel stays constant regardless of page size.
    const r = Math.max(6, Math.round(14 * (canvas.width / 720)));
    const sx = Math.min(canvas.width - 1, Math.max(0, Math.round(x - r * 2)));
    const sy = Math.min(canvas.height - 1, Math.max(0, Math.round(y - r * 2)));
    const sample = ctx.getImageData(sx, sy, 1, 1).data;
    ctx.fillStyle = `rgb(${sample[0]}, ${sample[1]}, ${sample[2]})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };

  const renderDocPicker = () => (
    <div className="space-y-1.5">
      <label className="block text-xs font-medium text-zinc-600 dark:text-[#d6d6d5]">
        {language === 'id' ? 'Pilih Dokumen' : 'Select Document'}
      </label>
      <select
        value={selectedDocId}
        onChange={(e) => {
          setSelectedDocId(e.target.value);
          setProcessedPreview(null);
          setCompressPreviewUrl(null);
          setCompressBytes(0);
          wmGenRef.current++;
          // Per-tool draft state must not leak across documents (split
          // selection / lock PIN from doc A applied to B). Annotate strokes
          // are stashed per-document by the activeDoc effect instead of
          // being destroyed here.
          setSplitSelectedPages([0]);
          setLockPin('');
          patchGenRef.current++;
          setPatchReady(false);
          setIsPatching(false);
          if (patchCanvasRef.current) {
            patchCanvasRef.current.width = 1;
            patchCanvasRef.current.height = 1;
          }
        }}
        className="w-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3 py-2.5 text-sm text-[#040404] dark:text-[#f9f8f9]"
      >
        {documents.map((d) => (
          <option key={d.id} value={d.id}>
            {d.title} ({d.pageCount}p · {formatBytes(d.sizeBytes)})
          </option>
        ))}
      </select>
    </div>
  );

  const saveModifiedFirstPage = async (newDataUrl: string, suffix: string) => {
    if (!activeDoc) return;
    const thumb = await makeThumbnail300(newDataUrl);
    const pages = activeDoc.pages.map((p, idx) =>
      idx === 0 ? { ...p, imageDataUrl: newDataUrl, width: thumb.width, height: thumb.height } : p
    );
    await onSaveDocument({
      ...activeDoc,
      // Edited pages invalidate any stored PDF (it contains pre-edit pages;
      // merge/export would otherwise silently resurrect the old content).
      pdfBase64: undefined,
      id: `doc-${Date.now()}`,
      title: `${activeDoc.title}_${suffix}`,
      thumbDataUrl: thumb.thumbUrl,
      pages,
      sizeBytes: pages.reduce((a, p) => a + estimateDataUrlBytes(p.imageDataUrl), 0),
      deletedAt: null,
      lastOpenedAt: Date.now(),
      createdAt: Date.now(),
    });
    onToast(language === 'id' ? 'Salinan baru disimpan!' : 'Saved edited copy to Vault!');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#FAFAFA] dark:bg-[#000000]">
      <header className="no-print flex items-center justify-between border-b border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] px-4 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-zinc-500 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#161616]"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h2 className="text-base font-medium text-[#040404] dark:text-[#f9f8f9] truncate">
              {toolMeta?.label[language]}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-[#d6d6d5] truncate">
              {toolMeta?.desc[language]}
            </p>
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-4 max-w-2xl w-full mx-auto space-y-5">
        {/* Empty vault: doc-gated tools previously rendered a header-only
            blank modal. Explain + offer the way out instead. */}
        {!activeDoc &&
          toolId !== 'import_image' &&
          toolId !== 'import_file' &&
          toolId !== 'edit_merge' &&
          toolId !== 'edit_signature' &&
          toolId !== 'util_countcam' &&
          toolId !== 'util_qr' && (
            <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-8 text-center space-y-4">
              <p className="text-sm text-zinc-600 dark:text-[#d6d6d5]">
                {language === 'id'
                  ? 'Belum ada dokumen. Pindai atau impor dokumen terlebih dahulu, lalu kembali ke sini.'
                  : 'No documents yet. Scan or import a document first, then come back here.'}
              </p>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-6 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
              >
                {language === 'id' ? 'Tutup' : 'Close'}
              </button>
            </div>
          )}

        {/* IMPORT IMAGE / FILE */}
        {(toolId === 'import_image' || toolId === 'import_file') && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-8 text-center space-y-4">
            <FilePlus2 className="w-9 h-9 mx-auto text-[#040404] dark:text-[#f9f8f9]" />
            <p className="text-sm text-zinc-600 dark:text-[#d6d6d5]">
              {toolId === 'import_image'
                ? language === 'id'
                  ? 'Pilih satu atau beberapa gambar (JPG, PNG, WebP) untuk disimpan ke Brankas lokal.'
                  : 'Select one or more images (JPG, PNG, WebP) to save into your offline Vault.'
                : language === 'id'
                  ? 'Pilih file PDF, TXT, CSV, atau HTML untuk diindeks dan dikelola offline.'
                  : 'Select a PDF, TXT, CSV, or HTML file to index and manage offline.'}
            </p>
            <button
              type="button"
              onClick={() => fileUploadRef.current?.click()}
              className="min-h-[48px] px-7 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
            >
              {language === 'id' ? 'Pilih File dari Perangkat' : 'Choose File from Device'}
            </button>
            <input
              ref={fileUploadRef}
              type="file"
              multiple={toolId === 'import_image'}
              accept={toolId === 'import_image' ? 'image/*' : '.pdf,.txt,.csv,.html,.md'}
              className="hidden"
              onChange={handleFileImportInput}
            />
          </div>
        )}

        {/* ANNOTATE & HIGHLIGHT */}
        {toolId === 'edit_annotate' && activeDoc && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
            {renderDocPicker()}
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 text-zinc-600 dark:text-[#d6d6d5]">
                <Highlighter className="w-4 h-4 text-[#0369a1] dark:text-[#a3cfff]" />
                {language === 'id' ? 'Coret dengan jari untuk stabilo' : 'Drag across page to highlight'}
              </span>
              <div className="flex items-center gap-1.5">
                {['#FACC15', '#a3cfff', '#EF4444'].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setAnnColor(c)}
                    className={`h-6 w-6 rounded-full border-2 ${annColor === c ? 'border-[#040404] dark:border-white' : 'border-zinc-300 dark:border-[#333333]'}`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
            <div
              className="relative overflow-hidden border border-zinc-200 dark:border-[#1d1d1d] touch-none cursor-crosshair"
              onPointerDown={(e) => {
                if (!e.isPrimary) return;
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  /* capture is best-effort */
                }
                const r = e.currentTarget.getBoundingClientRect();
                const pt = {
                  x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
                  y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
                };
                setAnnStroke({ id: `a-${Date.now()}`, kind: 'highlighter', color: annColor, points: [pt] });
              }}
              onPointerMove={(e) => {
                if (!e.isPrimary || !annStroke) return;
                const r = e.currentTarget.getBoundingClientRect();
                const pt = {
                  x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
                  y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
                };
                setAnnStroke((prev) => (prev ? { ...prev, points: [...(prev.points || []), pt] } : null));
              }}
              onPointerUp={() => {
                if (annStroke) {
                  setAnnList((prev) => [...prev, annStroke]);
                  setAnnStroke(null);
                }
              }}
              onPointerCancel={() => setAnnStroke(null)}
            >
              <img src={activeDoc.pages[0].imageDataUrl} alt="Annotate" className="w-full h-auto block pointer-events-none" />
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 w-full h-full">
                {[...annList, ...(annStroke ? [annStroke] : [])].map((ann) =>
                  ann.points && ann.points.length >= 1 ? (
                    <path
                      key={ann.id}
                      d={(ann.points.length === 1 ? [ann.points[0], ann.points[0]] : ann.points)
                        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x * 100} ${p.y * 100}`)
                        .join(' ')}
                      fill="none"
                      stroke={ann.color}
                      strokeOpacity={0.42}
                      strokeWidth={3.2}
                      strokeLinecap="round"
                    />
                  ) : null
                )}
              </svg>
            </div>
            <button
              type="button"
              onClick={async () => {
                const strokes = annStroke ? [...annList, annStroke] : annList;
                if (strokes.length === 0) {
                  onToast(
                    language === 'id' ? 'Coret dulu halamannya.' : 'Highlight something first.'
                  );
                  return;
                }
                try {
                  const flattened = await flattenAnnotationsOnImage(activeDoc.pages[0].imageDataUrl, strokes);
                  await saveModifiedFirstPage(flattened, 'annotated');
                } catch {
                  onToast(
                    language === 'id' ? 'Gagal menyimpan anotasi.' : 'Could not save annotation.'
                  );
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
            >
              {language === 'id' ? 'Simpan Dokumen Teranotasi' : 'Save Annotated Copy'}
            </button>
          </div>
        )}

        {/* SIGNATURE PAD + STAMP */}
        {toolId === 'edit_signature' && (
          <div className="space-y-4">
            <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#040404] dark:text-[#f9f8f9]">
                  {language === 'id' ? 'Kanvas Tanda Tangan' : 'Draw Signature'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const c = sigCanvasRef.current;
                    if (c) c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
                  }}
                  className="text-xs text-red-600 dark:text-red-400 font-medium"
                >
                  {language === 'id' ? 'Hapus' : 'Clear'}
                </button>
              </div>
              <canvas
                ref={sigCanvasRef}
                width={560}
                height={200}
                onPointerDown={(e) => {
                  const c = sigCanvasRef.current;
                  if (!c || !e.isPrimary) return;
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {
                    /* best-effort */
                  }
                  setIsDrawingSig(true);
                  const ctx = c.getContext('2d')!;
                  ctx.strokeStyle = '#040404';
                  ctx.lineWidth = 4;
                  ctx.lineCap = 'round';
                  const p = getCanvasPoint(c, e.clientX, e.clientY);
                  ctx.beginPath();
                  ctx.moveTo(p.x, p.y);
                  ctx.lineTo(p.x, p.y);
                  ctx.stroke(); // zero-length stroke with round cap paints a dot on tap
                }}
                onPointerMove={(e) => {
                  if (!e.isPrimary || !isDrawingSig || !sigCanvasRef.current) return;
                  const ctx = sigCanvasRef.current.getContext('2d')!;
                  const p = getCanvasPoint(sigCanvasRef.current, e.clientX, e.clientY);
                  ctx.lineTo(p.x, p.y);
                  ctx.stroke();
                }}
                onPointerUp={() => setIsDrawingSig(false)}
                onPointerCancel={() => setIsDrawingSig(false)}
                className="w-full h-44 border border-dashed border-zinc-300 dark:border-[#2d2d2d] bg-white touch-none cursor-crosshair"
              />
              <button
                type="button"
                onClick={async () => {
                  const c = sigCanvasRef.current;
                  if (!c) return;
                  // Empty-pad guard: a blank transparent PNG must never be
                  // persisted as a reusable signature (and cannot be deleted).
                  const alpha = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data;
                  const hasInk = alpha ? alpha.some((_, i) => i % 4 === 3 && alpha[i] > 0) : false;
                  if (!hasInk) {
                    onToast(language === 'id' ? 'Gambar dulu tanda tanganmu.' : 'Draw your signature first.');
                    return;
                  }
                  const dataUrl = c.toDataURL('image/png');
                  await onSaveSignature({
                    id: `sig-${Date.now()}`,
                    label: `Signature ${signatures.length + 1}`,
                    dataUrl,
                    createdAt: Date.now(),
                  });
                  // Clear after save so a repeated Save click cannot create
                  // duplicate assets of the same ink.
                  c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
                  onToast(language === 'id' ? 'Tanda tangan disimpan!' : 'Signature saved!');
                }}
                className="w-full min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
              >
                {language === 'id' ? 'Simpan Tanda Tangan' : 'Save Reusable Signature'}
              </button>
            </div>

            {signatures.length > 0 && activeDoc && (
              <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-3">
                {renderDocPicker()}
                <p className="text-xs text-zinc-500 dark:text-[#d6d6d5]">
                  {language === 'id' ? 'Ketuk tanda tangan untuk ditempel ke dokumen:' : 'Tap a saved signature to stamp onto document:'}
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  {signatures.map((sig) => (
                    <div
                      key={sig.id}
                      className="relative border border-zinc-200 dark:border-[#1d1d1d] bg-white hover:border-[#040404] dark:hover:border-[#a3cfff]"
                    >
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const stamped = await applySignatureOverlay(activeDoc.pages[0].imageDataUrl, sig.dataUrl);
                            await saveModifiedFirstPage(stamped, 'signed');
                          } catch {
                            onToast(
                              language === 'id' ? 'Gagal menempel tanda tangan.' : 'Could not stamp signature.'
                            );
                          }
                        }}
                        className="w-full p-2.5"
                      >
                        <img src={sig.dataUrl} alt={sig.label} className="h-14 mx-auto object-contain" />
                        <span className="block text-[11px] text-zinc-600 mt-1">{sig.label}</span>
                      </button>
                      {onDeleteSignature && (
                        <button
                          type="button"
                          aria-label={`${language === 'id' ? 'Hapus' : 'Delete'} ${sig.label}`}
                          onClick={async () => {
                            await onDeleteSignature(sig.id);
                            onToast(language === 'id' ? 'Tanda tangan dihapus.' : 'Signature deleted.');
                          }}
                          className="absolute top-1 right-1 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* WATERMARK */}
        {toolId === 'edit_watermark' && activeDoc && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
            {renderDocPicker()}
            <div className="space-y-2">
              <label className="text-xs font-medium text-zinc-600 dark:text-[#d6d6d5]">Watermark Text</label>
              <input
                value={watermarkText}
                onChange={(e) => { wmGenRef.current++; setProcessedPreview(null); setWatermarkText(e.target.value); }}
                className="w-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3 py-2 text-sm"
              />
              <div className="flex items-center justify-between text-xs">
                <span>Opacity: {Math.round(watermarkOpacity * 100)}%</span>
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={watermarkTiled}
                    onChange={(e) => { wmGenRef.current++; setProcessedPreview(null); setWatermarkTiled(e.target.checked); }}
                    className="accent-[#040404] dark:accent-[#a3cfff]"
                  />
                  {language === 'id' ? 'Pola Ubin' : 'Tiled'}
                </label>
              </div>
              <input
                type="range"
                min={10}
                max={75}
                value={Math.round(watermarkOpacity * 100)}
                onChange={(e) => { wmGenRef.current++; setProcessedPreview(null); setWatermarkOpacity(Number(e.target.value) / 100); }}
                className="w-full accent-[#040404] dark:accent-[#a3cfff]"
              />
            </div>
            {processedPreview && (
              <img src={processedPreview} alt="Watermark preview" className="w-full max-h-64 object-contain border border-zinc-200 dark:border-[#1d1d1d]" />
            )}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={async () => {
                  const gen = ++wmGenRef.current;
                  try {
                    const res = await applyWatermarkOverlay(
                      activeDoc.pages[0].imageDataUrl,
                      watermarkText,
                      watermarkOpacity,
                      watermarkTiled
                    );
                    // Discard if settings/doc changed while generating:
                    // a stale preview here previously got baked by Save.
                    if (gen !== wmGenRef.current) return;
                    setProcessedPreview(res);
                  } catch {
                    if (gen === wmGenRef.current) {
                      onToast(
                        language === 'id' ? 'Gagal membuat pratinjau watermark.' : 'Could not render watermark preview.'
                      );
                    }
                  }
                }}
                className="min-h-[44px] rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-sm font-medium"
              >
                {language === 'id' ? 'Pratinjau' : 'Preview'}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res =
                      processedPreview ||
                      (await applyWatermarkOverlay(
                        activeDoc.pages[0].imageDataUrl,
                        watermarkText,
                        watermarkOpacity,
                        watermarkTiled
                      ));
                    await saveModifiedFirstPage(res, 'watermark');
                  } catch {
                    onToast(
                      language === 'id' ? 'Gagal menyimpan watermark.' : 'Could not save watermark.'
                    );
                  }
                }}
                className="min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
              >
                {language === 'id' ? 'Simpan Salinan' : 'Save Copy'}
              </button>
            </div>
          </div>
        )}

        {/* SMART DELETE PATCH BRUSH */}
        {toolId === 'edit_smart_delete' && activeDoc && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-3">
            {renderDocPicker()}
            <p className="text-xs text-zinc-500 dark:text-[#d6d6d5] inline-flex items-center gap-1.5">
              <Eraser className="w-4 h-4 text-[#0369a1] dark:text-[#a3cfff]" />
              {language === 'id'
                ? 'Usap jari pada noda atau teks untuk menambal warna kertas di sekitarnya.'
                : 'Drag across marks or smudges to heal using nearby paper background color.'}
            </p>
            <canvas
              ref={patchCanvasRef}
              onPointerDown={(e) => {
                if (!patchReady || !e.isPrimary) return;
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  /* best-effort */
                }
                setIsPatching(true);
                applyPatchAt(e.clientX, e.clientY);
              }}
              onPointerMove={(e) => {
                if (patchReady && isPatching && e.isPrimary) applyPatchAt(e.clientX, e.clientY);
              }}
              onPointerUp={() => setIsPatching(false)}
              onPointerCancel={() => setIsPatching(false)}
              className="w-full border border-zinc-200 dark:border-[#1d1d1d] touch-none cursor-crosshair"
            />
            <button
              type="button"
              disabled={!patchReady}
              onClick={async () => {
                if (!patchCanvasRef.current || !patchReady) return;
                await saveModifiedFirstPage(patchCanvasRef.current.toDataURL('image/jpeg', 0.86), 'healed');
              }}
              className="w-full min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium disabled:opacity-40 disabled:pointer-events-none"
            >
              {language === 'id' ? 'Simpan Hasil Hapus Cerdas' : 'Save Patched Document'}
            </button>
          </div>
        )}

        {/* REMOVE SIGN OR WATERMARK / RESTORE PIC */}
        {(toolId === 'edit_remove_mark' || toolId === 'edit_restore_pic') && activeDoc && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
            {renderDocPicker()}
            {toolId === 'edit_remove_mark' ? (
              <div>
                <label className="text-xs font-medium">
                  {language === 'id' ? 'Ambang Pembersihan Cap/Watermark:' : 'Stamp/Watermark Cutoff:'} {removeThreshold}
                </label>
                <input
                  type="range"
                  min={100}
                  max={220}
                  value={removeThreshold}
                  onChange={(e) => { setProcessedPreview(null); setRemoveThreshold(Number(e.target.value)); }}
                  className="w-full mt-1 accent-[#040404] dark:accent-[#a3cfff]"
                />
              </div>
            ) : (
              <div className="space-y-2">
                <label className="text-xs font-medium block">
                  {language === 'id' ? 'Ketajaman:' : 'Sharpen:'} {Math.round(restoreSharpen * 100)}%
                </label>
                <input
                  type="range"
                  min={0}
                  max={90}
                  value={Math.round(restoreSharpen * 100)}
                  onChange={(e) => { setProcessedPreview(null); setRestoreSharpen(Number(e.target.value) / 100); }}
                  className="w-full accent-[#040404] dark:accent-[#a3cfff]"
                />
                <label className="text-xs font-medium block">
                  {language === 'id' ? 'Angkat Bayangan:' : 'Shadow Lift:'} +{restoreLift}
                </label>
                <input
                  type="range"
                  min={0}
                  max={40}
                  value={restoreLift}
                  onChange={(e) => { setProcessedPreview(null); setRestoreLift(Number(e.target.value)); }}
                  className="w-full accent-[#040404] dark:accent-[#a3cfff]"
                />
              </div>
            )}
            <img
              src={processedPreview || activeDoc.pages[0]?.imageDataUrl}
              alt="Preview"
              className="w-full max-h-64 object-contain border border-zinc-200 dark:border-[#1d1d1d]"
            />
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res =
                      toolId === 'edit_remove_mark'
                        ? await removeSignOrWatermarkFilter(activeDoc.pages[0].imageDataUrl, removeThreshold)
                        : await restorePictureFilter(activeDoc.pages[0].imageDataUrl, restoreSharpen, restoreLift);
                    setProcessedPreview(res);
                  } catch {
                    onToast(
                      language === 'id' ? 'Gagal membuat pratinjau.' : 'Could not render preview.'
                    );
                  }
                }}
                className="min-h-[44px] rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-sm font-medium"
              >
                {language === 'id' ? 'Terapkan Filter' : 'Apply Preview'}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res =
                      processedPreview ||
                      (toolId === 'edit_remove_mark'
                        ? await removeSignOrWatermarkFilter(activeDoc.pages[0].imageDataUrl, removeThreshold)
                        : await restorePictureFilter(activeDoc.pages[0].imageDataUrl, restoreSharpen, restoreLift));
                    await saveModifiedFirstPage(res, toolId === 'edit_remove_mark' ? 'cleaned' : 'restored');
                  } catch {
                    onToast(
                      language === 'id' ? 'Gagal menyimpan hasil filter.' : 'Could not save filtered copy.'
                    );
                  }
                }}
                className="min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
              >
                {language === 'id' ? 'Simpan' : 'Save Copy'}
              </button>
            </div>
          </div>
        )}

        {/* MERGE FILE PDF */}
        {toolId === 'edit_merge' && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-3">
            <p className="text-xs text-zinc-500 dark:text-[#d6d6d5]">
              {language === 'id'
                ? 'Pilih minimal 2 dokumen untuk digabung menjadi 1 file PDF:'
                : 'Select 2 or more documents to merge into one PDF:'}
            </p>
            <div className="divide-y divide-zinc-200 dark:divide-[#1d1d1d] max-h-64 overflow-y-auto">
              {documents.map((d) => {
                const checked = mergeSelectedIds.includes(d.id);
                return (
                  <label key={d.id} className="flex items-center gap-3 py-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setMergeSelectedIds((prev) =>
                          checked ? prev.filter((x) => x !== d.id) : [...prev, d.id]
                        )
                      }
                      className="h-4 w-4 accent-[#040404] dark:accent-[#a3cfff]"
                    />
                    <img
                      src={d.thumbDataUrl}
                      alt=""
                      aria-hidden={d.isLocked || undefined}
                      className={`h-9 w-7 object-contain bg-white border border-zinc-200 dark:border-[#1d1d1d] ${
                        d.isLocked ? 'blur-[4px] saturate-[0.4]' : ''
                      }`}
                    />
                    <span className="text-sm flex-1 truncate">{d.title}</span>
                    <span className="text-xs font-mono text-zinc-500 dark:text-[#d6d6d5]">{d.pageCount}p</span>
                  </label>
                );
              })}
            </div>
            {documents.length === 0 && (
              <p className="text-xs text-zinc-500 dark:text-[#d6d6d5]">
                {language === 'id'
                  ? 'Belum ada dokumen. Pindai atau impor dulu, lalu kembali ke sini.'
                  : 'No documents yet. Scan or import first, then come back here.'}
              </p>
            )}
            <button
              type="button"
              disabled={mergeSelectedIds.length < 2 || mergeBusy}
              onClick={async () => {
                if (mergeBusy) return;
                // Click order (mergeSelectedIds appends in tap order), not
                // vault order — the old filter silently reordered the merge.
                const selectedDocs = mergeSelectedIds
                  .map((id) => documents.find((d) => d.id === id))
                  .filter((d): d is DocumentItem => !!d);
                if (selectedDocs.length < 2) {
                  onToast(
                    language === 'id' ? 'Pilih minimal 2 dokumen untuk digabung.' : 'Select at least 2 documents to merge.',
                  );
                  return;
                }
                setMergeBusy(true);
                try {
                  const { pdfBase64, pageImages, pdfBytes } = await mergeDocumentsToPdf(selectedDocs, defaultPaperSize);
                  if (!pageImages.length) {
                    onToast(language === 'id' ? 'Tidak ada halaman untuk digabung.' : 'No pages to merge.');
                    return;
                  }
                  const mergedOcr = selectedDocs.flatMap((d) => d.pages.map((p) => p.ocrText || ''));
                  // Sequential thumbnails, first reused as doc thumb.
                  const pages: DocumentItem['pages'] = [];
                  let firstThumbUrl = '';
                  for (let idx = 0; idx < pageImages.length; idx++) {
                    const m = await makeThumbnail300(pageImages[idx]);
                    if (idx === 0) firstThumbUrl = m.thumbUrl;
                    pages.push({
                      id: `pg-${Date.now()}-${idx}`,
                      pageIndex: idx,
                      imageDataUrl: pageImages[idx],
                      ocrText: mergedOcr[idx] || '',
                      width: m.width,
                      height: m.height,
                    });
                  }
                  await onSaveDocument({
                    id: `doc-${Date.now()}`,
                    folderId: activeFolderId,
                    title: `Merged_${selectedDocs.length}_Files`,
                    kind: 'pdf',
                    scanMode: 'merged',
                    pageCount: pages.length,
                    sizeBytes: pdfBytes.length,
                    thumbDataUrl: firstThumbUrl,
                    pages,
                    pdfBase64,
                    isLocked: false,
                    starred: false,
                    deletedAt: null,
                    lastOpenedAt: Date.now(),
                    createdAt: Date.now(),
                  });
                } catch {
                  onToast(
                    language === 'id' ? 'Penggabungan PDF gagal.' : 'Merge failed.'
                  );
                  return;
                } finally {
                  setMergeBusy(false);
                }
                onToast(language === 'id' ? 'PDF berhasil digabung!' : 'Merged PDF saved!');
                onClose();
              }}
              className="w-full min-h-[48px] rounded-full bg-[#040404] dark:bg-[#ededed] disabled:opacity-40 text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
            >
              {language === 'id'
                ? `Gabung ${mergeSelectedIds.length} Dokumen`
                : `Merge ${mergeSelectedIds.length} Documents`}
            </button>
          </div>
        )}

        {/* SPLIT FILE PDF */}
        {toolId === 'edit_split' && activeDoc && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-3">
            {renderDocPicker()}
            <p className="text-xs text-zinc-500 dark:text-[#d6d6d5]">
              {language === 'id'
                ? 'Centang halaman yang ingin dipisah menjadi PDF baru:'
                : 'Select pages to extract into a new PDF:'}
            </p>
            <div className="grid grid-cols-3 gap-2.5">
              {activeDoc.pages.map((p, idx) => {
                const picked = splitSelectedPages.includes(idx);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() =>
                      setSplitSelectedPages((prev) =>
                        picked ? prev.filter((x) => x !== idx) : [...prev, idx]
                      )
                    }
                    className={`border p-1.5 text-center ${
                      picked
                        ? 'border-[#040404] dark:border-[#a3cfff] bg-zinc-100 dark:bg-[#161616]'
                        : 'border-zinc-200 dark:border-[#1d1d1d]'
                    }`}
                  >
                    <img src={p.imageDataUrl} alt="" className="h-24 w-full object-contain bg-white dark:bg-[#000000]" />
                    <span className="block text-xs font-mono mt-1">Page {idx + 1}</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              disabled={
                splitBusy ||
                !activeDoc ||
                ![...splitSelectedPages].some((i) => i >= 0 && i < activeDoc.pages.length)
              }
              onClick={async () => {
                if (splitBusy) return;
                // Validate against THIS doc (stale indices from another doc
                // silently filtered to an empty, crashing extraction before).
                const validIndices = [...splitSelectedPages]
                  .filter((i) => i >= 0 && i < activeDoc.pages.length)
                  .sort((a, b) => a - b);
                if (!validIndices.length) {
                  onToast(
                    language === 'id' ? 'Pilih halaman yang valid untuk dokumen ini.' : 'Select a valid page of this document.',
                  );
                  return;
                }
                setSplitBusy(true);
                try {
                  const { pdfBytes, pdfBase64, selectedUrls } = await splitDocumentPages(
                    activeDoc,
                    validIndices,
                    defaultPaperSize
                  );
                  if (!selectedUrls.length) {
                    onToast(language === 'id' ? 'Tidak ada halaman yang bisa diekstrak.' : 'No pages could be extracted.');
                    return;
                  }
                  // Sequential thumbnails (first reused as doc thumb).
                  const splitPages: DocumentItem['pages'] = [];
                  let firstThumbUrl = '';
                  for (let idx = 0; idx < selectedUrls.length; idx++) {
                    const m = await makeThumbnail300(selectedUrls[idx]);
                    if (idx === 0) firstThumbUrl = m.thumbUrl;
                    splitPages.push({
                      id: `pg-${Date.now()}-${idx}`,
                      pageIndex: idx,
                      imageDataUrl: selectedUrls[idx],
                      ocrText: activeDoc.pages[validIndices[idx]]?.ocrText || '',
                      width: m.width,
                      height: m.height,
                    });
                  }
                  await onSaveDocument({
                    id: `doc-${Date.now()}`,
                    folderId: activeFolderId,
                    title: `${activeDoc.title}_Split`,
                    kind: 'pdf',
                    scanMode: 'split',
                    pageCount: selectedUrls.length,
                    sizeBytes: pdfBytes.length,
                    thumbDataUrl: firstThumbUrl,
                    pages: splitPages,
                    pdfBase64,
                    isLocked: false,
                    starred: false,
                    deletedAt: null,
                    lastOpenedAt: Date.now(),
                    createdAt: Date.now(),
                  });
                } catch {
                  onToast(
                    language === 'id' ? 'Pemisahan PDF gagal.' : 'Split failed.'
                  );
                  return;
                } finally {
                  setSplitBusy(false);
                }
                onToast(language === 'id' ? 'Halaman dipisah ke PDF baru!' : 'Split PDF saved!');
                onClose();
              }}
              className="w-full min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium disabled:opacity-40"
            >
              {language === 'id' ? 'Ekstrak Halaman Terpilih' : 'Extract Selected Pages'}
            </button>
          </div>
        )}

        {/* SORT PAGES */}
        {toolId === 'edit_sort' && activeDoc && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-3">
            {renderDocPicker()}
            <div className="space-y-2">
              {sortPagesOrder.map((p, idx) => (
                <div
                  key={p.id}
                  className="flex items-center gap-3 border border-zinc-200 dark:border-[#1d1d1d] p-2"
                >
                  <img src={p.imageDataUrl} alt="" className="h-14 w-11 object-contain bg-white dark:bg-[#000000] border border-zinc-200 dark:border-[#1d1d1d]" />
                  <span className="text-sm font-mono flex-1">Page {idx + 1}</span>
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => {
                      const next = [...sortPagesOrder];
                      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                      setSortPagesOrder(next);
                    }}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full border border-zinc-200 dark:border-[#1d1d1d] disabled:opacity-30"
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === sortPagesOrder.length - 1}
                    onClick={() => {
                      const next = [...sortPagesOrder];
                      [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                      setSortPagesOrder(next);
                    }}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full border border-zinc-200 dark:border-[#1d1d1d] disabled:opacity-30"
                  >
                    <ArrowDown className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      // Apply by page ID, not index: reorder/doc-switch during
                      // the await must not stamp this rotation onto another page.
                      const targetId = p.id;
                      try {
                        const rotated = await scaleAndFilterImage(p.imageDataUrl, 'original', 'balanced', 90);
                        setSortPagesOrder((prev) =>
                          prev.map((item) =>
                            item.id === targetId
                              ? { ...item, imageDataUrl: rotated.dataUrl, width: rotated.width, height: rotated.height }
                              : item,
                          )
                        );
                      } catch {
                        onToast(
                          language === 'id' ? 'Gagal memutar halaman.' : 'Could not rotate that page.'
                        );
                      }
                    }}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full border border-zinc-200 dark:border-[#1d1d1d]"
                  >
                    <RotateCw className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={sortPagesOrder.length <= 1}
                    onClick={() => setSortPagesOrder((prev) => prev.filter((_, i) => i !== idx))}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900 disabled:opacity-30"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={async () => {
                if (!sortPagesOrder.length) {
                  onToast(language === 'id' ? 'Tidak ada halaman tersisa.' : 'No pages left to save.');
                  return;
                }
                try {
                  const thumb = await makeThumbnail300(sortPagesOrder[0].imageDataUrl);
                  const sortedPages = sortPagesOrder.map((p, idx) => ({ ...p, pageIndex: idx }));
                  await onUpdateDocument({
                    ...activeDoc,
                    // Reorder/rotate/delete invalidates the stored PDF.
                    pdfBase64: undefined,
                    pages: sortedPages,
                    pageCount: sortedPages.length,
                    sizeBytes: sortedPages.reduce((a, p) => a + estimateDataUrlBytes(p.imageDataUrl), 0),
                    thumbDataUrl: thumb.thumbUrl,
                    lastOpenedAt: Date.now(),
                  });
                } catch {
                  onToast(
                    language === 'id' ? 'Gagal menyimpan urutan halaman.' : 'Could not save page order.'
                  );
                  return;
                }
                onToast(language === 'id' ? 'Urutan halaman disimpan!' : 'Page order saved!');
                onClose();
              }}
              className="w-full min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
            >
              {language === 'id' ? 'Simpan Urutan' : 'Save Page Order'}
            </button>
          </div>
        )}

        {/* LOCK PDF */}
        {toolId === 'edit_lock' && activeDoc && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
            {renderDocPicker()}
            <div>
              <label className="text-xs font-medium block mb-1">
                {language === 'id' ? 'PIN Proteksi Dokumen (min 4 karakter)' : 'Document Protection PIN (min 4 chars)'}
              </label>
              <input
                type="password"
                value={lockPin}
                onChange={(e) => setLockPin(e.target.value)}
                className="w-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3 py-2.5 font-mono text-sm"
              />
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-[#8b8b89]">
              {language === 'id'
                ? 'Kunci ini hanya gerbang di dalam aplikasi — file PDF hasil ekspor tidak terenkripsi.'
                : 'This lock is an in-app gate only — exported PDFs are not encrypted.'}
            </p>
            <button
              type="button"
              disabled={lockPin.trim().length < 4}
              onClick={async () => {
                if (lockPin.trim().length < 4) return;
                try {
                  const { pdfBase64 } = await addProtectedCoverMetadata(activeDoc, lockPin, defaultPaperSize);
                  await onUpdateDocument({
                    ...activeDoc,
                    isLocked: true,
                    pinCode: lockPin,
                    pdfBase64,
                  });
                } catch {
                  onToast(
                    language === 'id' ? 'Gagal mengunci dokumen.' : 'Could not lock document.'
                  );
                  return;
                }
                onToast(language === 'id' ? 'Dokumen dikunci dengan PIN!' : 'Document locked with PIN!');
                onClose();
              }}
              className="w-full min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium inline-flex items-center justify-center gap-2 disabled:opacity-40"
            >
              <Lock className="w-4 h-4" />
              {language === 'id' ? 'Kunci Dokumen & PDF' : 'Lock Document & PDF'}
            </button>
          </div>
        )}

        {/* COMPRESS */}
        {toolId === 'edit_compress' && activeDoc && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
            {renderDocPicker()}
            <div className="flex items-center justify-between text-xs font-mono">
              <span>Original: {formatBytes(activeDoc.sizeBytes)}</span>
              <span className="text-[#0369a1] dark:text-[#a3cfff] font-medium">
                Compressed: {formatBytes(compressBytes || activeDoc.sizeBytes)}
              </span>
            </div>
            <input
              type="range"
              min={30}
              max={90}
              value={compressQuality}
              onChange={(e) => setCompressQuality(Number(e.target.value))}
              className="w-full accent-[#040404] dark:accent-[#a3cfff]"
            />
            <div className="flex justify-between text-[11px] text-zinc-500 dark:text-[#d6d6d5]">
              <span>{language === 'id' ? 'Kecil (30%)' : 'Small (30%)'}</span>
              <span>{language === 'id' ? 'Sedang' : 'Medium'} ({compressQuality}%)</span>
              <span>{language === 'id' ? 'Besar (90%)' : 'Large (90%)'}</span>
            </div>
            {compressPreviewUrl && (
              <img src={compressPreviewUrl} alt="Compressed preview" className="w-full max-h-56 object-contain border border-zinc-200 dark:border-[#1d1d1d]" />
            )}
            <button
              type="button"
              onClick={async () => {
                if (!activeDoc) return;
                if (!activeDoc.pages.length) {
                  onToast(language === 'id' ? 'Dokumen tidak memiliki halaman.' : 'Document has no pages.');
                  return;
                }
                // Compress EVERY page (the old handler saved only page 0
                // compressed and left the rest at full size while claiming
                // whole-document savings).
                try {
                  const qLevel = compressQuality / 100;
                  const scaleF = compressQuality < 55 ? 0.65 : compressQuality < 75 ? 0.82 : 1;
                  // Sequential: one full-res decode at a time (Promise.all over
                  // every page OOMs low-end WebViews on multi-page docs).
                  const pages = [];
                  for (let idx = 0; idx < activeDoc.pages.length; idx++) {
                    const p = activeDoc.pages[idx];
                    const img = await loadImageElement(p.imageDataUrl);
                    const cw = Math.max(1, Math.round(img.naturalWidth * scaleF));
                    const ch = Math.max(1, Math.round(img.naturalHeight * scaleF));
                    const cv = document.createElement('canvas');
                    cv.width = cw;
                    cv.height = ch;
                    try {
                      cv.getContext('2d')!.drawImage(img, 0, 0, cw, ch);
                      pages.push({
                        ...p,
                        id: `pg-${Date.now()}-${idx}`,
                        pageIndex: idx,
                        imageDataUrl: cv.toDataURL('image/jpeg', qLevel),
                        width: cw,
                        height: ch,
                      });
                    } finally {
                      (img as unknown as ImageBitmap).close?.();
                      cv.width = 1;
                      cv.height = 1;
                    }
                  }
                  const thumb = await makeThumbnail300(pages[0].imageDataUrl);
                  await onSaveDocument({
                    ...activeDoc,
                    pdfBase64: undefined,
                    id: `doc-${Date.now()}`,
                    title: `${activeDoc.title}_compressed_${compressQuality}`,
                    thumbDataUrl: thumb.thumbUrl,
                    pages,
                    pageCount: pages.length,
                    sizeBytes: pages.reduce((a, p) => a + estimateDataUrlBytes(p.imageDataUrl), 0),
                    deletedAt: null,
                    lastOpenedAt: Date.now(),
                    createdAt: Date.now(),
                  });
                  onToast(language === 'id' ? 'Salinan terkompresi disimpan!' : 'Compressed copy saved!');
                  onClose();
                } catch {
                  onToast(
                    language === 'id' ? 'Gagal mengompresi dokumen.' : 'Failed to compress document.',
                  );
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
            >
              {language === 'id' ? 'Simpan PDF/Gambar Terkompresi' : 'Save Compressed Copy'}
            </button>
          </div>
        )}

        {/* CONVERSIONS */}
        {(toolId === 'convert_word' ||
          toolId === 'convert_excel' ||
          toolId === 'convert_ppt' ||
          toolId === 'convert_image' ||
          toolId === 'convert_long_image') &&
          activeDoc && (
            <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
              {renderDocPicker()}
              <button
                type="button"
                onClick={async () => {
                  try {
                    if (toolId === 'convert_word') {
                      exportAsWordRtf(activeDoc);
                    } else if (toolId === 'convert_excel') {
                      exportAsExcelCsv(activeDoc);
                    } else if (toolId === 'convert_ppt') {
                      exportAsPptHtmlSlides(activeDoc);
                    } else if (toolId === 'convert_image') {
                      // Every page, with an extension matching the actual bytes
                      // (old code dropped pages 2..n and always named .jpg).
                      for (let i = 0; i < activeDoc.pages.length; i++) {
                        const res = await fetch(activeDoc.pages[i].imageDataUrl);
                        const blob = await res.blob();
                        const ext = blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : 'jpg';
                        const suffix = activeDoc.pages.length > 1 ? `_p${i + 1}` : '';
                        triggerBlobDownload(blob, `${safeFileName(activeDoc.title)}${suffix}.${ext}`);
                      }
                    } else if (toolId === 'convert_long_image') {
                      const stitched = await stitchLongImage(activeDoc.pages.map((p) => p.imageDataUrl));
                      const res = await fetch(stitched);
                      triggerBlobDownload(await res.blob(), `${safeFileName(activeDoc.title)}_long.jpg`);
                    }
                  } catch {
                    onToast(
                      language === 'id' ? 'Konversi gagal.' : 'Conversion failed.'
                    );
                    return;
                  }
                  onToast(language === 'id' ? 'Ekspor selesai!' : 'Export complete!');
                }}
                className="w-full min-h-[48px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium inline-flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                {language === 'id' ? 'Konversi & Unduh Sekarang' : 'Convert & Download Now'}
              </button>
            </div>
          )}

        {/* COUNTCAM */}
        {toolId === 'util_countcam' && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-zinc-500 dark:text-[#d6d6d5]">{language === 'id' ? 'Total Terhitung' : 'Detected Count'}</p>
                <p className="text-2xl font-mono font-medium text-[#0369a1] dark:text-[#a3cfff]">{countPoints.length}</p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => fileUploadRef.current?.click()}
                  className="px-4 py-2 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-xs font-medium"
                >
                  {language === 'id' ? 'Unggah Foto' : 'Upload Photo'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCountPoints([]);
                    detectCountCamPoints(countCamImg)
                      .then(setCountPoints)
                      .catch(() => {
                        onToast(
                          language === 'id' ? 'Deteksi hitung gagal.' : 'Count detection failed.'
                        );
                      });
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium"
                >
                  {language === 'id' ? 'Hitung Ulang' : 'Auto Detect'}
                </button>
              </div>
            </div>

            <div
              className="relative overflow-hidden border border-zinc-200 dark:border-[#1d1d1d] cursor-crosshair"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const xPct = ((e.clientX - rect.left) / rect.width) * 100;
                const yPct = ((e.clientY - rect.top) / rect.height) * 100;
                const nearIdx = countPoints.findIndex((p) => Math.hypot(p.xPct - xPct, p.yPct - yPct) < 5);
                if (nearIdx >= 0) {
                  setCountPoints((prev) => prev.filter((_, idx) => idx !== nearIdx));
                } else {
                  setCountPoints((prev) => [...prev, { xPct, yPct }]);
                }
              }}
            >
              {countCamImg && <img src={countCamImg} alt="CountCam" className="w-full h-auto block" />}
              {countPoints.map((pt, idx) => (
                <div
                  key={idx}
                  style={{ left: `${pt.xPct}%`, top: `${pt.yPct}%` }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 h-6 w-6 rounded-full bg-[#ededed] text-[#040404] text-[10px] font-mono font-bold flex items-center justify-center border-2 border-[#040404] shadow"
                >
                  {idx + 1}
                </div>
              ))}
            </div>
            <p className="text-xs text-zinc-500 dark:text-[#d6d6d5]">
              {language === 'id'
                ? 'Ketuk benda pada gambar untuk menambah atau menghapus penanda hitungan.'
                : 'Tap anywhere on the photo to add or remove count markers.'}
            </p>
            <input
              ref={fileUploadRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = ''; // allow re-picking the same photo
                if (!f) return;
                countCamTouchedRef.current = true;
                const r = new FileReader();
                r.onerror = () => {
                  onToast(
                    language === 'id' ? 'Gagal membaca foto.' : 'Could not read that photo.'
                  );
                };
                r.onload = () => {
                  const url = String(r.result);
                  setCountCamImg(url);
                  setCountPoints([]);
                  detectCountCamPoints(url)
                    .then(setCountPoints)
                    .catch(() => {
                      onToast(
                        language === 'id' ? 'Deteksi hitung gagal.' : 'Count detection failed.'
                      );
                    });
                };
                r.readAsDataURL(f);
              }}
            />
          </div>
        )}

        {/* QR SCAN & MAKER */}
        {toolId === 'util_qr' && (
          <div className="space-y-4">
            <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium inline-flex items-center gap-2">
                  <QrCode className="w-4 h-4 text-[#0369a1] dark:text-[#a3cfff]" />
                  {language === 'id' ? 'Pemindai QR Offline (jsQR)' : 'Offline QR Scanner (jsQR)'}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      if (qrCamActive) {
                        qrGenRef.current++;
                        qrStreamRef.current?.getTracks().forEach((t) => t.stop());
                        qrStreamRef.current = null;
                        setQrCamActive(false);
                        return;
                      }
                      const gen = ++qrGenRef.current;
                      setQrCamError(null);
                      try {
                        const s = await navigator.mediaDevices.getUserMedia({
                          video: {
                            facingMode: { ideal: 'environment' },
                            width: { ideal: 1280 },
                            height: { ideal: 720 },
                            frameRate: { ideal: 15, max: 30 },
                          },
                          audio: false,
                        });
                        if (gen !== qrGenRef.current) {
                          s.getTracks().forEach((t) => t.stop());
                          return;
                        }
                        qrStreamRef.current = s;
                        if (qrVideoRef.current && qrVideoRef.current.srcObject !== s) {
                          qrVideoRef.current.srcObject = s;
                          qrVideoRef.current.play().catch(() => {});
                        }
                        setQrCamActive(true);
                        let frames = 0;
                        const tick = () => {
                          if (gen !== qrGenRef.current || !qrStreamRef.current) return;
                          try {
                            const video = qrVideoRef.current;
                            if (video && video.readyState >= 2) {
                              frames++;
                              // Throttle jsQR to ~1/3 of rAF instead of every vsync.
                              if (frames % 3 === 0) {
                                const decoded = decodeQrFromVideoFrame(video);
                                if (decoded) {
                                  setQrResult(decoded);
                                  qrGenRef.current++;
                                  qrStreamRef.current?.getTracks().forEach((t) => t.stop());
                                  qrStreamRef.current = null;
                                  setQrCamActive(false);
                                  return;
                                }
                              }
                            }
                          } catch {
                            // A decode throw must not kill the rAF loop
                            // silently — reschedule in finally below.
                          }
                          if (gen === qrGenRef.current && qrStreamRef.current) {
                            requestAnimationFrame(tick);
                          }
                        };
                        requestAnimationFrame(tick);
                      } catch {
                        if (gen === qrGenRef.current) {
                          setQrCamError(
                            language === 'id'
                              ? 'Kamera tidak tersedia. Izinkan akses kamera, atau gunakan "Dari Gambar".'
                              : 'Camera unavailable. Allow camera access, or use "From Image".'
                          );
                        }
                      }
                    }}
                    className="px-4 py-2 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium"
                  >
                    {qrCamActive ? 'Stop' : language === 'id' ? 'Kamera' : 'Camera'}
                  </button>
                  <button
                    type="button"
                    onClick={() => fileUploadRef.current?.click()}
                    className="px-4 py-2 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-xs font-medium"
                  >
                    {language === 'id' ? 'Dari Gambar' : 'From Image'}
                  </button>
                </div>
              </div>

              {qrCamActive && <video ref={attachQrVideoRef} autoPlay muted playsInline className="w-full max-h-56 object-cover bg-black" />}
              {qrCamError && (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2">
                  {qrCamError}
                </p>
              )}

              {qrResult && (
                <div className="border border-[#0369a1]/40 dark:border-[#a3cfff]/40 bg-zinc-50 dark:bg-[#000000] p-3.5 space-y-2">
                  <p className="text-xs font-medium text-[#0369a1] dark:text-[#a3cfff]">Decoded QR Payload:</p>
                  <p className="text-sm font-mono break-all text-[#040404] dark:text-[#f9f8f9]">{qrResult}</p>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(qrResult);
                        onToast(language === 'id' ? 'Hasil QR disalin.' : 'QR text copied.');
                      } catch {
                        onToast(
                          language === 'id'
                            ? 'Tidak dapat menyalin (izin papan klip?).'
                            : 'Could not copy (clipboard permission?).'
                        );
                      }
                    }}
                    className="px-4 py-1.5 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium"
                  >
                    {language === 'id' ? 'Salin Hasil' : 'Copy Result'}
                  </button>
                </div>
              )}

              <input
                ref={fileUploadRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = ''; // allow re-picking the same file
                  if (!f) return;
                  setQrResult('');
                  const r = new FileReader();
                  r.onerror = () => {
                    onToast(language === 'id' ? 'Gagal membaca gambar.' : 'Could not read image.');
                  };
                  r.onload = async () => {
                    try {
                      const decoded = await decodeQrFromImageUrl(String(r.result));
                      if (decoded) {
                        setQrResult(decoded);
                      } else {
                        onToast(
                          language === 'id' ? 'QR tidak terdeteksi pada gambar.' : 'No QR code detected in image.',
                        );
                      }
                    } catch {
                      onToast(
                        language === 'id' ? 'Gagal membaca gambar.' : 'Could not decode that image.',
                      );
                    }
                  };
                  r.readAsDataURL(f);
                }}
              />
            </div>

            <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-3">
              <label className="text-xs font-medium text-[#040404] dark:text-[#f9f8f9]">
                {language === 'id' ? 'Simpan Teks / Tautan QR ke Brankas' : 'Save QR Note / Link to Vault'}
              </label>
              <input
                value={qrInputText}
                onChange={(e) => setQrInputText(e.target.value)}
                className="w-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={async () => {
                  try {
                  const img = generateSampleCanvasImage('QR Payload Record', new Date().toLocaleString(), [qrInputText], 'doc');
                  const thumb = await makeThumbnail300(img);
                  await onSaveDocument({
                    id: `doc-${Date.now()}`,
                    folderId: activeFolderId,
                    title: `QR_Note_${Date.now().toString().slice(-4)}`,
                    kind: 'doc',
                    scanMode: 'extract_text',
                    pageCount: 1,
                    sizeBytes: estimateDataUrlBytes(img),
                    thumbDataUrl: thumb.thumbUrl,
                    pages: [{ id: `pg-${Date.now()}`, pageIndex: 0, imageDataUrl: img, ocrText: qrInputText, width: thumb.width, height: thumb.height }],
                    isLocked: false,
                    starred: false,
                    deletedAt: null,
                    lastOpenedAt: Date.now(),
                    createdAt: Date.now(),
                  });
                  } catch {
                    onToast(
                      language === 'id' ? 'Gagal menyimpan catatan QR.' : 'Could not save QR note.'
                    );
                    return;
                  }
                  onToast(language === 'id' ? 'Catatan QR disimpan!' : 'QR note saved to Vault!');
                }}
                className="min-h-[44px] px-5 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                {language === 'id' ? 'Simpan ke Brankas' : 'Save to Vault'}
              </button>
            </div>
          </div>
        )}

        {/* PRINT */}
        {toolId === 'util_print' && activeDoc && (
          <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-4">
            <div className="no-print space-y-3">
              {renderDocPicker()}
              <p className="text-xs text-zinc-500 dark:text-[#d6d6d5]">
                {language === 'id'
                  ? `Tata letak cetak disiapkan untuk kertas ${defaultPaperSize}.`
                  : `Print sheet formatted for ${defaultPaperSize}.`}
              </p>
              <button
                type="button"
                onClick={async () => {
                  // Route through the PDF generator: window.print() on the
                  // fixed scroll modal clips pages beyond the first screenful
                  // and ignores the paper size. A generated PDF prints
                  // reliably, one page per sheet, from any PDF viewer.
                  try {
                    const { pdfBytes } = await createPdfFromImages(
                      activeDoc.pages.map((p) => p.imageDataUrl),
                      defaultPaperSize,
                      0.88,
                      activeDoc.title,
                    );
                    triggerBlobDownload(
                      new Blob([pdfBytes.slice()], { type: 'application/pdf' }),
                      `${safeFileName(activeDoc.title)}.pdf`,
                    );
                    onToast(language === 'id' ? 'PDF siap cetak diunduh.' : 'Print-ready PDF downloaded.');
                  } catch {
                    onToast(language === 'id' ? 'Gagal membuat PDF.' : 'Failed to create PDF.');
                  }
                }}
                className="w-full min-h-[48px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium inline-flex items-center justify-center gap-2"
              >
                <Printer className="w-4 h-4" />
                {language === 'id' ? `Unduh PDF Cetak (${defaultPaperSize})` : `Download Print PDF (${defaultPaperSize})`}
              </button>
            </div>
            <div className="space-y-4">
              {activeDoc.pages.map((p, idx) => (
                <img
                  key={p.id}
                  src={p.imageDataUrl}
                  alt={`${activeDoc.title} page ${idx + 1}`}
                  className="w-full max-h-96 object-contain border border-zinc-200 dark:border-[#1d1d1d] mx-auto"
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
