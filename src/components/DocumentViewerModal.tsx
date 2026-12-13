import React, { useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  FolderInput,
  Highlighter,
  Image as ImageIcon,
  Lock,
  PenTool,
  Pencil,
  Presentation,
  Printer,
  Star,
  StickyNote,
  Trash2,
  Undo2,
  Unlock,
  Wrench,
  X,
} from 'lucide-react';
import {
  estimateDataUrlBytes,
  flattenAnnotationsOnImage,
  formatBytes,
  makeThumbnail300,
  stitchLongImage,
} from '../services/imageEngine';
import {
  base64ToUint8,
  createPdfFromImages,
  exportAsExcelCsv,
  exportAsPptHtmlSlides,
  exportAsWordRtf,
  safeFileName,
  triggerBlobDownload,
} from '../services/pdfEngine';
import type { AnnotationItem, DocumentItem, FolderItem, Language, PaperSize, ToolId } from '../types/app';

interface DocumentViewerModalProps {
  doc: DocumentItem | null;
  folders: FolderItem[];
  language: Language;
  defaultPaperSize: PaperSize;
  onClose: () => void;
  onUpdateDoc: (updated: DocumentItem) => Promise<void>;
  onDeleteDoc: (docId: string) => Promise<void>;
  onLaunchToolWithDoc: (toolId: ToolId, doc: DocumentItem) => void;
  onToast: (msg: string) => void;
}

export const DocumentViewerModal: React.FC<DocumentViewerModalProps> = ({
  doc,
  folders,
  language,
  defaultPaperSize,
  onClose,
  onUpdateDoc,
  onDeleteDoc,
  onLaunchToolWithDoc,
  onToast,
}) => {
  const [activePage, setActivePage] = useState(0);
  const [viewMode, setViewMode] = useState<'image' | 'annotate' | 'ocr'>('image');
  const [pinEntry, setPinEntry] = useState('');
  const [pinFails, setPinFails] = useState(0);
  const exportInFlightRef = useRef(false);
  const [unlockedThisSession, setUnlockedThisSession] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [ocrDraft, setOcrDraft] = useState('');
  const [showFolderPicker, setShowFolderPicker] = useState(false);

  const [annTool, setAnnTool] = useState<'highlighter' | 'pen' | 'note'>('highlighter');
  const [annColor, setAnnColor] = useState('#FACC15');
  const [noteInput, setNoteInput] = useState('Checked OK');
  const [draftAnnotations, setDraftAnnotations] = useState<AnnotationItem[]>([]);
  const [drawingStroke, setDrawingStroke] = useState<AnnotationItem | null>(null);

  if (!doc) return null;

  const isGateBlocked = doc.isLocked && !unlockedThisSession;

  const tryUnlock = () => {
    if (pinFails >= 5) return;
    if (pinEntry === (doc.pinCode || '1234')) {
      setUnlockedThisSession(true);
      setPinEntry('');
      setPinFails(0);
    } else {
      const nextFails = pinFails + 1;
      setPinFails(nextFails);
      setPinEntry('');
      const left = 5 - nextFails;
      onToast(
        language === 'id'
          ? left > 0
            ? `PIN salah (sisa percobaan: ${left})`
            : 'PIN salah. Terlalu banyak percobaan — tutup dan buka lagi.'
          : left > 0
            ? `Incorrect PIN (attempts left: ${left})`
            : 'Incorrect PIN. Too many attempts — close and reopen.'
      );
    }
  };
  const currentPage = doc.pages[Math.min(activePage, doc.pages.length - 1)];
  const activeAnnotations =
    viewMode === 'annotate' ? draftAnnotations : currentPage?.annotations || [];

  const enterAnnotateMode = () => {
    setDraftAnnotations(currentPage?.annotations ? [...currentPage.annotations] : []);
    setViewMode('annotate');
  };

  const handleSaveAnnotations = async (flatten: boolean) => {
    if (!currentPage) return;
    let nextImg = currentPage.imageDataUrl;
    let nextThumb = doc.thumbDataUrl;
    let savedAnns = draftAnnotations;

    if (flatten && draftAnnotations.length > 0) {
      nextImg = await flattenAnnotationsOnImage(currentPage.imageDataUrl, draftAnnotations);
      if (activePage === 0) {
        nextThumb = (await makeThumbnail300(nextImg)).thumbUrl;
      }
      savedAnns = [];
    }

    const updatedPages = doc.pages.map((p, idx) =>
      idx === activePage ? { ...p, imageDataUrl: nextImg, annotations: savedAnns } : p
    );
    try {
      await onUpdateDoc({
        ...doc,
        // Flattened annotations change page pixels: any stored PDF is stale.
        pdfBase64: undefined,
        pages: updatedPages,
        thumbDataUrl: nextThumb,
        sizeBytes: updatedPages.reduce((a, p) => a + estimateDataUrlBytes(p.imageDataUrl), 0),
        lastOpenedAt: Date.now(),
      });
    } catch {
      onToast(language === 'id' ? 'Gagal menyimpan anotasi.' : 'Could not save annotations.');
      return;
    }
    setDraftAnnotations(savedAnns);
    onToast(
      flatten
        ? language === 'id'
          ? 'Anotasi digabungkan ke halaman!'
          : 'Annotations flattened onto page!'
        : language === 'id'
          ? 'Anotasi disimpan!'
          : 'Annotations saved!'
    );
  };

  const handleExportPdf = async () => {
    if (isGateBlocked || exportInFlightRef.current) return;
    exportInFlightRef.current = true;
    const downloadFromPages = async () => {
      const { pdfBytes } = await createPdfFromImages(
        doc.pages.map((p) => p.imageDataUrl),
        defaultPaperSize,
        0.88,
        doc.title
      );
      const ok = triggerBlobDownload(new Blob([pdfBytes.slice()], { type: 'application/pdf' }), `${safeFileName(doc.title)}.pdf`);
      if (!ok) throw new Error('download blocked');
    };
    try {
      if (doc.pdfBase64) {
        let storedOk = false;
        try {
          const bytes = base64ToUint8(doc.pdfBase64);
          // Valid-base64-but-corrupt bytes must not download as a "PDF":
          // require the %PDF magic header, else regenerate from pages.
          storedOk =
            bytes.length > 4 &&
            bytes[0] === 0x25 &&
            bytes[1] === 0x50 &&
            bytes[2] === 0x44 &&
            bytes[3] === 0x46;
          if (storedOk) {
            const ok = triggerBlobDownload(new Blob([bytes.slice()], { type: 'application/pdf' }), `${safeFileName(doc.title)}.pdf`);
            if (!ok) throw new Error('download blocked');
          }
        } catch {
          storedOk = false;
        }
        if (!storedOk) {
          await downloadFromPages();
        }
      } else {
        await downloadFromPages();
      }
      onToast(language === 'id' ? 'PDF berhasil diekspor.' : 'PDF exported.');
    } catch {
      onToast(language === 'id' ? 'Gagal mengekspor PDF.' : 'Failed to export PDF.');
    } finally {
      exportInFlightRef.current = false;
    }
  };

  const handleExportLongImage = async () => {
    if (isGateBlocked || exportInFlightRef.current) return;
    exportInFlightRef.current = true;
    try {
      const stitched = await stitchLongImage(doc.pages.map((p) => p.imageDataUrl));
      const res = await fetch(stitched);
      const blob = await res.blob();
      const ok = triggerBlobDownload(blob, `${safeFileName(doc.title)}_long.jpg`);
      if (!ok) throw new Error('download blocked');
      onToast(language === 'id' ? 'Gambar panjang disimpan.' : 'Long image saved.');
    } catch {
      onToast(language === 'id' ? 'Gagal mengekspor gambar panjang.' : 'Failed to export long image.');
    } finally {
      exportInFlightRef.current = false;
    }
  };

  const handleExportSingleImage = async () => {
    if (!currentPage || isGateBlocked || exportInFlightRef.current) return;
    exportInFlightRef.current = true;
    try {
      const res = await fetch(currentPage.imageDataUrl);
      const blob = await res.blob();
      // Extension follows the actual bytes (blob MIME, then data-URL prefix).
      const fromPrefix = currentPage.imageDataUrl.startsWith('data:image/png')
        ? 'png'
        : currentPage.imageDataUrl.startsWith('data:image/webp')
          ? 'webp'
          : currentPage.imageDataUrl.startsWith('data:image/gif')
            ? 'gif'
            : null;
      const ext = blob.type.includes('png')
        ? 'png'
        : blob.type.includes('webp')
          ? 'webp'
          : blob.type.includes('gif')
            ? 'gif'
            : fromPrefix ?? 'jpg';
      const ok = triggerBlobDownload(blob, `${safeFileName(doc.title)}_p${activePage + 1}.${ext}`);
      if (!ok) throw new Error('download blocked');
      onToast(
        language === 'id' ? `${ext.toUpperCase()} diunduh.` : `${ext.toUpperCase()} downloaded.`
      );
    } catch {
      onToast(language === 'id' ? 'Gagal mengunduh gambar.' : 'Failed to download image.');
    } finally {
      exportInFlightRef.current = false;
    }
  };

  const handleCopyOcr = async () => {
    // Copy what the user sees: the edited draft for the active page — even
    // when intentionally cleared (stored text must not resurrect).
    const text = doc.pages
      .map((p, idx) => (idx === activePage ? ocrDraft : p.ocrText))
      .filter(Boolean)
      .join('\n\n');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      onToast(language === 'id' ? 'Teks disalin ke clipboard.' : 'Text copied to clipboard.');
    } catch {
      onToast(
        language === 'id'
          ? 'Tidak dapat menyalin (izin papan klip?).'
          : 'Could not copy (clipboard permission?).'
      );
    }
  };

  const saveOcrEdits = async () => {
    const updatedPages = doc.pages.map((p, idx) =>
      idx === activePage ? { ...p, ocrText: ocrDraft } : p
    );
    try {
      await onUpdateDoc({ ...doc, pages: updatedPages, lastOpenedAt: Date.now() });
    } catch {
      onToast(language === 'id' ? 'Gagal menyimpan teks OCR.' : 'Could not save OCR text.');
      return;
    }
    onToast(language === 'id' ? 'Teks OCR disimpan.' : 'OCR text saved.');
  };

  const getRelPt = (el: HTMLDivElement, cx: number, cy: number) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (cx - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (cy - r.top) / r.height)),
    };
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#FAFAFA] dark:bg-[#000000]">
      {/* Header */}
      <header className="no-print flex items-center justify-between gap-2 border-b border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] px-3 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-zinc-600 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#161616] shrink-0"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
          {editingTitle ? (
            <div className="flex items-center gap-1.5">
              <input
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                className="border border-[#040404] dark:border-[#a3cfff] bg-white dark:bg-[#000000] px-2.5 py-1 text-sm text-[#040404] dark:text-[#f9f8f9]"
                autoFocus
              />
              <button
                type="button"
                onClick={async () => {
                  try {
                    if (draftTitle.trim()) {
                      await onUpdateDoc({ ...doc, title: draftTitle.trim() });
                    }
                  } catch {
                    onToast(language === 'id' ? 'Gagal menyimpan judul.' : 'Could not save title.');
                    return;
                  }
                  setEditingTitle(false);
                }}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]"
              >
                <Check className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={isGateBlocked}
              onClick={() => {
                setDraftTitle(doc.title);
                setEditingTitle(true);
              }}
              className="flex items-center gap-1.5 min-w-0 text-left disabled:opacity-50 disabled:pointer-events-none"
              aria-label={language === 'id' ? 'Ubah judul' : 'Rename document'}
            >
              <h2 className="text-sm sm:text-base font-medium text-[#040404] dark:text-[#f9f8f9] truncate">
                {doc.title}
              </h2>
              <Pencil className="w-3.5 h-3.5 text-zinc-400 dark:text-[#d6d6d5] shrink-0" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={isGateBlocked}
            onClick={() => onUpdateDoc({ ...doc, starred: !doc.starred }).catch(() => undefined)}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-zinc-100 dark:hover:bg-[#161616] disabled:opacity-40 disabled:pointer-events-none"
            aria-label={`${language === 'id' ? 'Bintang' : 'Star'}: ${doc.starred ? 'on' : 'off'}`}
            aria-pressed={doc.starred}
          >
            <Star
              className={`w-4 h-4 ${
                doc.starred
                  ? 'fill-[#040404] text-[#040404] dark:fill-[#a3cfff] dark:text-[#a3cfff]'
                  : 'text-zinc-400 dark:text-[#d6d6d5]'
              }`}
            />
          </button>
          <button
            type="button"
            disabled={isGateBlocked}
            onClick={() => setShowFolderPicker((v) => !v)}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-zinc-500 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#161616] disabled:opacity-40 disabled:pointer-events-none"
            aria-label={language === 'id' ? 'Pindah folder' : 'Move folder'}
          >
            <FolderInput className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={isGateBlocked}
            onClick={handleExportPdf}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-zinc-500 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#161616] disabled:opacity-40 disabled:pointer-events-none"
            aria-label="Print"
          >
            <Printer className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={isGateBlocked}
            onClick={async () => {
              try {
                await onDeleteDoc(doc.id);
              } catch {
                return;
              }
              onClose();
            }}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-40 disabled:pointer-events-none"
            aria-label={language === 'id' ? 'Pindahkan ke Sampah' : 'Move to Trash'}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </header>

      {showFolderPicker && (
        <div className="no-print border-b border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] px-4 py-2.5 flex items-center gap-2 overflow-x-auto">
          <span className="text-xs font-medium text-zinc-500 dark:text-[#d6d6d5] whitespace-nowrap">
            {language === 'id' ? 'Pindah ke:' : 'Move to:'}
          </span>
          <button
            type="button"
            onClick={async () => {
              try {
                await onUpdateDoc({ ...doc, folderId: null });
              } catch {
                return;
              }
              setShowFolderPicker(false);
              onToast(language === 'id' ? 'Dipindahkan ke Semua File' : 'Moved to Root');
            }}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap ${
              doc.folderId === null
                ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-700 dark:text-[#d6d6d5]'
            }`}
          >
            {language === 'id' ? 'Utama' : 'Root'}
          </button>
          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={async () => {
                try {
                  await onUpdateDoc({ ...doc, folderId: f.id });
                } catch {
                  return;
                }
                setShowFolderPicker(false);
                onToast(`${f.name}`);
              }}
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap ${
                doc.folderId === f.id
                  ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                  : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-700 dark:text-[#d6d6d5]'
              }`}
            >
              {f.name}
            </button>
          ))}
        </div>
      )}

      {isGateBlocked ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-xs bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-6 text-center">
            <Lock className="w-8 h-8 mx-auto text-[#0369a1] dark:text-[#a3cfff] mb-3" />
            <h3 className="text-base font-medium text-[#040404] dark:text-[#f9f8f9]">
              {language === 'id' ? 'Dokumen Terkunci' : 'Locked Document'}
            </h3>
            <p className="text-xs text-zinc-500 dark:text-[#d6d6d5] mt-1">
              {language === 'id' ? 'Masukkan PIN dokumen untuk melihat isi.' : 'Enter document PIN to open.'}
            </p>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              value={pinEntry}
              disabled={pinFails >= 5}
              onChange={(e) => setPinEntry(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') tryUnlock();
              }}
              placeholder="PIN"
              aria-label={language === 'id' ? 'PIN dokumen' : 'Document PIN'}
              className="mt-4 w-full border border-zinc-300 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3 py-2.5 text-center font-mono text-base disabled:opacity-40"
            />
            {pinFails >= 5 && (
              <p className="mt-2 text-xs text-red-600 dark:text-red-400">
                {language === 'id'
                  ? 'Terlalu banyak percobaan. Tutup dan buka lagi dokumen ini.'
                  : 'Too many attempts. Close and reopen this document.'}
              </p>
            )}
            <button
              type="button"
              disabled={pinFails >= 5}
              onClick={tryUnlock}
              className="mt-3 w-full min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium disabled:opacity-40"
            >
              {language === 'id' ? 'Buka Kunci' : 'Unlock'}
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Mode Bar */}
          <div className="no-print flex items-center justify-between gap-2 px-4 py-2.5 border-b border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setViewMode('image')}
                className={`px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap ${
                  viewMode === 'image'
                    ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                    : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-600 dark:text-[#d6d6d5]'
                }`}
              >
                {language === 'id' ? 'Halaman' : 'Pages'} ({doc.pages.length})
              </button>
              <button
                type="button"
                onClick={enterAnnotateMode}
                className={`px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap ${
                  viewMode === 'annotate'
                    ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                    : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-600 dark:text-[#d6d6d5]'
                }`}
              >
                {language === 'id' ? 'Anotasi' : 'Annotate'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOcrDraft(currentPage?.ocrText || '');
                  setViewMode('ocr');
                }}
                className={`px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap ${
                  viewMode === 'ocr'
                    ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                    : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-600 dark:text-[#d6d6d5]'
                }`}
              >
                OCR
              </button>
            </div>

            <span className="text-xs font-mono text-zinc-500 dark:text-[#d6d6d5] whitespace-nowrap">
              {formatBytes(doc.sizeBytes)} · {defaultPaperSize}
            </span>
          </div>

          {/* Annotation Toolbar */}
          {viewMode === 'annotate' && (
            <div className="no-print border-b border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] px-4 py-2.5 flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAnnTool('highlighter');
                    setAnnColor('#FACC15');
                  }}
                  className={`min-h-[36px] px-3 rounded-full text-xs font-medium inline-flex items-center gap-1 ${
                    annTool === 'highlighter'
                      ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                      : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000]'
                  }`}
                >
                  <Highlighter className="w-3.5 h-3.5" />
                  {language === 'id' ? 'Stabilo' : 'Highlight'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAnnTool('pen');
                    setAnnColor('#040404');
                  }}
                  className={`min-h-[36px] px-3 rounded-full text-xs font-medium inline-flex items-center gap-1 ${
                    annTool === 'pen'
                      ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                      : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000]'
                  }`}
                >
                  <PenTool className="w-3.5 h-3.5" />
                  {language === 'id' ? 'Tinta' : 'Pen'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAnnTool('note');
                    setAnnColor('#FEF08A');
                  }}
                  className={`min-h-[36px] px-3 rounded-full text-xs font-medium inline-flex items-center gap-1 ${
                    annTool === 'note'
                      ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                      : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000]'
                  }`}
                >
                  <StickyNote className="w-3.5 h-3.5" />
                  {language === 'id' ? 'Catatan' : 'Note'}
                </button>
              </div>

              {annTool === 'note' && (
                <input
                  value={noteInput}
                  onChange={(e) => setNoteInput(e.target.value)}
                  placeholder="Note text..."
                  className="border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-2.5 py-1 text-xs w-36"
                />
              )}

              <div className="flex items-center gap-1.5">
                {['#FACC15', '#a3cfff', '#EF4444', '#18181B'].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setAnnColor(c)}
                    className={`h-6 w-6 rounded-full border-2 ${
                      annColor === c ? 'border-[#040404] dark:border-[#a3cfff] scale-110' : 'border-zinc-300 dark:border-[#333333]'
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>

              <button
                type="button"
                onClick={() => setDraftAnnotations((prev) => prev.slice(0, -1))}
                className="min-h-[36px] px-3 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-xs inline-flex items-center gap-1"
              >
                <Undo2 className="w-3.5 h-3.5" />
                Undo
              </button>

              <button
                type="button"
                onClick={() => handleSaveAnnotations(true)}
                className="min-h-[36px] px-4 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium ml-auto"
              >
                {language === 'id' ? 'Simpan ke Halaman' : 'Flatten & Save'}
              </button>
            </div>
          )}

          {/* Content */}
          <div className="flex-1 overflow-y-auto p-4 flex flex-col items-center">
            {viewMode !== 'ocr' ? (
              <div className="w-full max-w-2xl space-y-4">
                {currentPage && (
                  <div
                    className={`relative overflow-hidden bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-2 ${
                      viewMode === 'annotate' ? 'touch-none cursor-crosshair' : ''
                    }`}
                    onPointerDown={(e) => {
                      if (viewMode !== 'annotate') return;
                      const pt = getRelPt(e.currentTarget, e.clientX, e.clientY);
                      if (annTool === 'note') {
                        setDraftAnnotations((prev) => [
                          ...prev,
                          {
                            id: `ann-${Date.now()}`,
                            kind: 'note',
                            color: '#FEF08A',
                            text: noteInput.trim() || 'Note',
                            x: pt.x,
                            y: pt.y,
                          },
                        ]);
                      } else {
                        setDrawingStroke({
                          id: `ann-${Date.now()}`,
                          kind: annTool,
                          color: annColor,
                          points: [pt],
                        });
                      }
                    }}
                    onPointerMove={(e) => {
                      if (viewMode !== 'annotate' || !drawingStroke) return;
                      const pt = getRelPt(e.currentTarget, e.clientX, e.clientY);
                      setDrawingStroke((prev) =>
                        prev ? { ...prev, points: [...(prev.points || []), pt] } : null
                      );
                    }}
                    onPointerUp={() => {
                      if (drawingStroke) {
                        setDraftAnnotations((prev) => [...prev, drawingStroke]);
                        setDrawingStroke(null);
                      }
                    }}
                  >
                    <img
                      src={currentPage.imageDataUrl}
                      alt={`${doc.title} page ${activePage + 1}`}
                      className="w-full h-auto max-h-[60vh] object-contain mx-auto pointer-events-none select-none"
                    />
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      className="pointer-events-none absolute inset-2 w-[calc(100%-1rem)] h-[calc(100%-1rem)]"
                    >
                      {[...activeAnnotations, ...(drawingStroke ? [drawingStroke] : [])].map((ann) => {
                        if ((ann.kind === 'highlighter' || ann.kind === 'pen') && ann.points && ann.points.length >= 1) {
                          const d = (ann.points.length === 1 ? [ann.points[0], ann.points[0]] : ann.points)
                            .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x * 100} ${p.y * 100}`)
                            .join(' ');
                          return (
                            <path
                              key={ann.id}
                              d={d}
                              fill="none"
                              stroke={ann.color}
                              strokeOpacity={ann.kind === 'highlighter' ? 0.4 : 0.95}
                              strokeWidth={ann.kind === 'highlighter' ? 3.2 : 0.7}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          );
                        }
                        return null;
                      })}
                    </svg>
                    {activeAnnotations
                      .filter((a) => a.kind === 'note' && a.text)
                      .map((note) => (
                        <div
                          key={note.id}
                          style={{ left: `${(note.x || 0.2) * 100}%`, top: `${(note.y || 0.2) * 100}%` }}
                          className="pointer-events-none absolute -translate-y-1/2 px-2 py-1 bg-[#ededed] border border-[#040404] text-[11px] font-medium text-[#040404] shadow"
                        >
                          {note.text}
                        </div>
                      ))}
                  </div>
                )}

                {doc.pages.length > 1 && (
                  <div className="no-print flex items-center gap-2 overflow-x-auto pb-1">
                    {doc.pages.map((pg, idx) => (
                      <button
                        key={pg.id}
                        type="button"
                        onClick={() => {
                          setActivePage(idx);
                          setDrawingStroke(null);
                          setOcrDraft(pg.ocrText || '');
                          if (viewMode === 'annotate') {
                            setDraftAnnotations(pg.annotations ? [...pg.annotations] : []);
                          }
                        }}
                        className={`shrink-0 border p-1 transition-colors ${
                          idx === activePage
                            ? 'border-[#040404] dark:border-[#a3cfff] bg-zinc-100 dark:bg-[#161616]'
                            : 'border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b]'
                        }`}
                      >
                        <img
                          src={pg.imageDataUrl}
                          alt={`Page ${idx + 1}`}
                          loading="lazy"
                          decoding="async"
                          className="h-14 w-11 object-contain bg-white"
                        />
                        <span className="block text-[10px] font-mono text-center mt-0.5 text-zinc-600 dark:text-[#d6d6d5]">
                          {idx + 1}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="w-full max-w-2xl bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-zinc-600 dark:text-[#d6d6d5]">
                    {language === 'id'
                      ? `Teks Terindeks Halaman ${activePage + 1}`
                      : `Indexed OCR Text — Page ${activePage + 1}`}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyOcr}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-xs font-medium text-[#040404] dark:text-[#f9f8f9]"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {language === 'id' ? 'Salin' : 'Copy'}
                  </button>
                </div>
                <textarea
                  value={ocrDraft}
                  onChange={(e) => setOcrDraft(e.target.value)}
                  rows={8}
                  className="w-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] p-3 text-sm text-[#040404] dark:text-[#f9f8f9] focus:outline-none focus:border-[#040404] dark:focus:border-[#a3cfff]"
                  placeholder={
                    language === 'id'
                      ? 'Tambahkan atau sunting teks OCR untuk pencarian offline...'
                      : 'Add or edit OCR text for instant offline search...'
                  }
                />
                <button
                  type="button"
                  onClick={saveOcrEdits}
                  className="min-h-[44px] px-5 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium"
                >
                  {language === 'id' ? 'Simpan Teks OCR' : 'Save OCR Text'}
                </button>
              </div>
            )}
          </div>

          {/* Bottom Export & Edit Bar */}
          <div className="no-print border-t border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] p-3">
            <div className="max-w-3xl mx-auto flex items-center gap-2 overflow-x-auto">
              <button
                type="button"
                onClick={handleExportPdf}
                className="min-h-[42px] px-4 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Download className="w-4 h-4" />
                PDF
              </button>
              <button
                type="button"
                onClick={() => handleExportSingleImage()}
                className="min-h-[42px] px-3.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ImageIcon className="w-4 h-4" />
                {currentPage?.imageDataUrl.startsWith('data:image/png')
                  ? 'PNG'
                  : currentPage?.imageDataUrl.startsWith('data:image/webp')
                    ? 'WEBP'
                    : 'JPG'}
              </button>
              <button
                type="button"
                onClick={handleExportLongImage}
                className="min-h-[42px] px-3.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ImageIcon className="w-4 h-4" />
                {language === 'id' ? 'Gambar Panjang' : 'Long Image'}
              </button>
              <button
                type="button"
                onClick={() => exportAsWordRtf(doc)}
                className="min-h-[42px] px-3.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FileText className="w-4 h-4" />
                Word (.rtf)
              </button>
              <button
                type="button"
                onClick={() => exportAsExcelCsv(doc)}
                className="min-h-[42px] px-3.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-4 h-4" />
                Excel (.csv)
              </button>
              <button
                type="button"
                onClick={() => exportAsPptHtmlSlides(doc)}
                className="min-h-[42px] px-3.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Presentation className="w-4 h-4" />
                PPT Slides
              </button>
              <button
                type="button"
                onClick={() => onLaunchToolWithDoc('edit_signature', doc)}
                className="min-h-[42px] px-3.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Wrench className="w-4 h-4" />
                {language === 'id' ? 'Tanda Tangan' : 'Sign'}
              </button>
              <button
                type="button"
                onClick={() => onLaunchToolWithDoc('edit_compress', doc)}
                className="min-h-[42px] px-3.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Wrench className="w-4 h-4" />
                {language === 'id' ? 'Kompres' : 'Compress'}
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!doc.isLocked && !doc.pinCode) {
                    // Never silently lock with a known default PIN: route
                    // the user to Tools -> Lock where they choose one.
                    onToast(
                      language === 'id'
                        ? 'Buat PIN dulu di Alat → Kunci Dokumen.'
                        : 'Create a PIN first in Tools → Lock Document.'
                    );
                    return;
                  }
                  const locking = !doc.isLocked;
                  try {
                    await onUpdateDoc({
                      ...doc,
                      isLocked: locking,
                      pinCode: locking ? doc.pinCode : undefined,
                    });
                  } catch {
                    onToast(
                      language === 'id' ? 'Gagal mengubah kunci dokumen.' : 'Could not change document lock.'
                    );
                    return;
                  }
                  // Re-locking must re-gate immediately in this same mount;
                  // unlocking keeps the session unlocked with the old PIN
                  // cleared (next lock needs a fresh PIN from Tools).
                  setUnlockedThisSession(!locking);
                  if (locking) {
                    setPinEntry('');
                    setPinFails(0);
                  }
                }}
                className="min-h-[42px] px-3.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {doc.isLocked ? <Unlock className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                {doc.isLocked
                  ? language === 'id'
                    ? 'Buka'
                    : 'Unlock'
                  : language === 'id'
                    ? 'Kunci'
                    : 'Lock'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
