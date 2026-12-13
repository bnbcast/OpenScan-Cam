import React from 'react';
import {
  Camera,
  ChevronRight,
  CreditCard,
  FileText,
  FolderOpen,
  Grid2x2,
  ImagePlus,
  Layers,
  Lock,
  PenTool,
  QrCode,
  Star,
} from 'lucide-react';
import { UI_TEXT } from '../i18n/translations';
import { formatBytes } from '../services/imageEngine';
import type {
  AppSettings,
  DocumentItem,
  Language,
  ScanModeId,
  ScanOrientation,
  ScanPageMode,
  ToolId,
} from '../types/app';

interface HomeViewProps {
  language: Language;
  settings: AppSettings;
  documents: DocumentItem[];
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onOpenScanner: (mode: ScanModeId) => void;
  onLaunchTool: (toolId: ToolId) => void;
  onSeeAllTools: () => void;
  onSeeAllFiles: () => void;
  onOpenDocument: (doc: DocumentItem) => void;
  onToggleStar: (doc: DocumentItem) => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  language,
  settings,
  documents,
  onUpdateSettings,
  onOpenScanner,
  onLaunchTool,
  onSeeAllTools,
  onSeeAllFiles,
  onOpenDocument,
  onToggleStar,
}) => {
  const recentDocs = documents.slice(0, 6);

  const quickActions = [
    {
      id: 'pdf',
      label: UI_TEXT.home.pdfTools[language],
      icon: FileText,
      onClick: () => onLaunchTool('edit_merge'),
    },
    {
      id: 'import',
      label: UI_TEXT.home.importImg[language],
      icon: ImagePlus,
      onClick: () => onLaunchTool('import_image'),
    },
    {
      id: 'idcard',
      label: UI_TEXT.home.idCard[language],
      icon: CreditCard,
      onClick: () => onOpenScanner('id_card'),
    },
    {
      id: 'sig',
      label: UI_TEXT.home.signature[language],
      icon: PenTool,
      onClick: () => onLaunchTool('edit_signature'),
    },
    {
      id: 'qr',
      label: UI_TEXT.home.qrCode[language],
      icon: QrCode,
      onClick: () => onLaunchTool('util_qr'),
    },
    {
      id: 'all',
      label: UI_TEXT.home.allTools[language],
      icon: Grid2x2,
      onClick: onSeeAllTools,
    },
  ];

  const setPageMode = (m: ScanPageMode) =>
    onUpdateSettings({ ...settings, scanPageMode: m });
  const setOri = (o: ScanOrientation) =>
    onUpdateSettings({ ...settings, scanOrientation: o });

  return (
    <div className="space-y-6">
      {/* Studio Hero Capture Panel */}
      <section className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-xs font-mono text-[#0369a1] dark:text-[#a3cfff]">
              {UI_TEXT.home.offlineReady[language]} · {settings.defaultPaperSize} · {settings.scanQuality.toUpperCase()}
            </p>
            <h2 className="text-xl sm:text-2xl font-medium tracking-[-0.02em] text-[#040404] dark:text-[#f9f8f9]">
              {language === 'id' ? 'Studio Pindai Cepat' : 'Fast Document Studio'}
            </h2>
            <p className="text-sm text-zinc-600 dark:text-[#d6d6d5]">
              {language === 'id'
                ? 'Kisi, suara rana, ukur rata & potong 4 sudut siap offline.'
                : 'Grid, shutter sound, horizon leveler & 4-corner warp ready offline.'}
            </p>
          </div>

          <button
            type="button"
            onClick={() => onOpenScanner('document')}
            className="min-h-[48px] px-6 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] hover:opacity-90 text-sm font-medium inline-flex items-center justify-center gap-2 shrink-0 transition-opacity whitespace-nowrap"
          >
            <Camera className="w-4 h-4" />
            {UI_TEXT.home.scanNow[language]}
          </button>
        </div>

        {/* Camera Preset Strip (1-Page vs Multi-Page + Orientation) */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-zinc-200 dark:border-[#1d1d1d]">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPageMode('single')}
              className={`min-h-[38px] px-4 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                settings.scanPageMode === 'single'
                  ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                  : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-600 dark:text-[#d6d6d5]'
              }`}
            >
              {language === 'id' ? '1 Halaman' : 'One Page'}
            </button>
            <button
              type="button"
              onClick={() => setPageMode('multi')}
              className={`min-h-[38px] px-4 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                settings.scanPageMode === 'multi'
                  ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                  : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-600 dark:text-[#d6d6d5]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              {language === 'id' ? 'Multi-Halaman' : 'Multi-Page'}
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {(
              [
                ['auto', language === 'id' ? 'Otomatis' : 'Auto'],
                ['horizontal', 'Horiz'],
                ['vertical', 'Vert'],
              ] as Array<[ScanOrientation, string]>
            ).map(([ori, lbl]) => (
              <button
                key={ori}
                type="button"
                onClick={() => setOri(ori)}
                className={`min-h-[38px] px-3.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                  settings.scanOrientation === ori
                    ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                    : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-600 dark:text-[#d6d6d5]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Studio Quick Tools */}
      <section className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9]">
            {UI_TEXT.home.quickActions[language]}
          </h2>
          <button
            type="button"
            onClick={onSeeAllTools}
            className="text-xs font-medium text-[#0369a1] dark:text-[#a3cfff] inline-flex items-center gap-0.5 min-h-[36px]"
          >
            {UI_TEXT.home.seeAll[language]}
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-3 sm:grid-cols-6 gap-px bg-zinc-200 dark:bg-[#1d1d1d] border border-zinc-200 dark:border-[#1d1d1d]">
          {quickActions.map((act) => {
            const Icon = act.icon;
            return (
              <button
                key={act.id}
                type="button"
                onClick={act.onClick}
                className="flex flex-col items-center justify-center gap-2 bg-zinc-50 dark:bg-[#000000] hover:bg-white dark:hover:bg-[#121212] p-3.5 transition-colors min-h-[82px]"
              >
                <Icon className="w-4 h-4 text-[#040404] dark:text-[#f9f8f9]" />
                <span className="text-[11px] font-medium text-zinc-800 dark:text-[#e5e5e4] text-center leading-tight line-clamp-1">
                  {act.label}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Instant Scan Modes */}
      <section className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9]">
            {language === 'id' ? 'Mode Pindai Khusus' : 'Specialty Scan Modes'}
          </h2>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {(
            [
              ['extract_text', 'Extract Text', 'Ekstrak Teks'],
              ['pas_foto', 'Pas Foto', 'Pas Foto'],
              ['rumus', 'Rumus Math', 'Rumus'],
              ['translate', 'Photo Translate', 'Terjemahan Foto'],
              ['buku', 'Book Split', 'Buku'],
              ['slide', 'Slide', 'Slide'],
              ['papan_tulis', 'Whiteboard', 'Papan Tulis'],
              ['stempel_waktu', 'Timestamp', 'Stempel Waktu'],
            ] as Array<[ScanModeId, string, string]>
          ).map(([modeId, en, idLbl]) => (
            <button
              key={modeId}
              type="button"
              onClick={() => onOpenScanner(modeId)}
              className="min-h-[40px] px-4 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] hover:border-zinc-400 dark:hover:border-[#3a3a3a] text-xs font-medium text-[#040404] dark:text-[#e5e5e4] whitespace-nowrap shrink-0 transition-colors"
            >
              {language === 'id' ? idLbl : en}
            </button>
          ))}
        </div>
      </section>

      {/* Recent Captures */}
      <section className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d]">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-200 dark:border-[#1d1d1d]">
          <h2 className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9]">
            {UI_TEXT.home.recentFiles[language]}
          </h2>
          <button
            type="button"
            onClick={onSeeAllFiles}
            className="text-xs font-medium text-[#0369a1] dark:text-[#a3cfff] inline-flex items-center gap-0.5 min-h-[36px]"
          >
            {UI_TEXT.home.seeAll[language]}
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {recentDocs.length === 0 ? (
          <div className="p-8 text-center space-y-3">
            <FolderOpen className="w-8 h-8 mx-auto text-zinc-400 dark:text-[#d6d6d5]" />
            <p className="text-sm text-zinc-500 dark:text-[#d6d6d5]">
              {UI_TEXT.home.emptyRecent[language]}
            </p>
            <button
              type="button"
              onClick={() => onOpenScanner('document')}
              className="min-h-[44px] px-5 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium inline-flex items-center gap-1.5"
            >
              {UI_TEXT.home.scanNow[language]}
            </button>
          </div>
        ) : (
          <div className="divide-y divide-zinc-200 dark:divide-[#1d1d1d]">
            {recentDocs.map((doc) => (
              <div
                key={doc.id}
                className="flex items-center gap-3 px-5 py-3 hover:bg-zinc-50 dark:hover:bg-[#121212] transition-colors"
              >
                <button
                  type="button"
                  onClick={() => onOpenDocument(doc)}
                  className="flex items-center gap-3.5 flex-1 min-w-0 text-left min-h-[48px]"
                >
                  <img
                    src={doc.thumbDataUrl}
                    alt={doc.title}
                    aria-hidden={doc.isLocked || undefined}
                    className={`h-12 w-10 object-contain bg-white border border-zinc-200 dark:border-[#1d1d1d] shrink-0 ${
                      doc.isLocked ? 'blur-[5px] saturate-[0.4]' : ''
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9] truncate">
                        {doc.title}
                      </p>
                      {doc.isLocked && <Lock className="w-3.5 h-3.5 text-[#0369a1] dark:text-[#a3cfff] shrink-0" />}
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-[#d6d6d5] font-mono truncate">
                      {doc.pageCount} {language === 'id' ? 'hal' : 'pg'} · {formatBytes(doc.sizeBytes)} ·{' '}
                      {new Date(doc.lastOpenedAt).toLocaleDateString(language === 'id' ? 'id-ID' : 'en-US')}
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onToggleStar(doc)}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-zinc-100 dark:hover:bg-[#1a1a1a] shrink-0"
                  aria-label={`${language === 'id' ? 'Bintang' : 'Star'}: ${doc.starred ? 'on' : 'off'}`}
                  aria-pressed={doc.starred}
                >
                  <Star
                    className={`w-4 h-4 ${doc.starred ? 'fill-[#040404] text-[#040404] dark:fill-[#a3cfff] dark:text-[#a3cfff]' : 'text-zinc-400 dark:text-[#d6d6d5]'}`}
                  />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
