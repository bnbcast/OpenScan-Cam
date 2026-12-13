import React, { useMemo, useState } from 'react';
import {
  Calendar,
  Camera,
  FilePlus2,
  Folder,
  FolderPlus,
  ImagePlus,
  LayoutGrid,
  List,
  Lock,
  RotateCcw,
  Star,
  Trash2,
} from 'lucide-react';
import { UI_TEXT } from '../i18n/translations';
import { formatBytes } from '../services/imageEngine';
import type { DocumentItem, FolderItem, Language, ScanModeId, ToolId } from '../types/app';

type DateRangeFilter = 'all' | 'today' | 'week' | 'month' | 'year' | 'older';
type DateBucketKey = 'today' | 'week' | 'month' | 'year' | 'older';

function getCalendarBounds() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  const day = now.getDay();
  const diffToMonday = day === 0 ? 6 : day - 1;

  return {
    startOfToday: new Date(y, m, d).getTime(),
    startOfWeek: new Date(y, m, d - diffToMonday).getTime(),
    startOfMonth: new Date(y, m, 1).getTime(),
    startOfYear: new Date(y, 0, 1).getTime(),
  };
}

function getExclusiveBucket(ts: number, bounds: ReturnType<typeof getCalendarBounds>): DateBucketKey {
  if (ts >= bounds.startOfToday) return 'today';
  if (ts >= bounds.startOfWeek) return 'week';
  if (ts >= bounds.startOfMonth) return 'month';
  if (ts >= bounds.startOfYear) return 'year';
  return 'older';
}

function formatAddedLabel(ts: number, language: Language, bounds: ReturnType<typeof getCalendarBounds>): string {
  const date = new Date(ts);
  const locale = language === 'id' ? 'id-ID' : 'en-US';
  if (ts >= bounds.startOfToday) {
    const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    return language === 'id' ? `Hari ini · ${time}` : `Today · ${time}`;
  }
  if (ts >= bounds.startOfYear) {
    return date.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  }
  return date.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
}

interface FilesViewProps {
  language: Language;
  folders: FolderItem[];
  documents: DocumentItem[];
  trashDocuments: DocumentItem[];
  activeFolderId: string | null;
  onSelectFolder: (folderId: string | null) => void;
  onCreateFolder: (name: string) => Promise<void>;
  onDeleteFolder: (folderId: string) => Promise<void>;
  onOpenDocument: (doc: DocumentItem) => void;
  onToggleStar: (doc: DocumentItem) => void;
  onDeleteDocument: (docId: string) => Promise<void>;
  onRestoreDocument: (docId: string) => Promise<void>;
  onPermanentDeleteDocument: (docId: string) => Promise<void>;
  onEmptyTrash: () => Promise<void>;
  onLaunchTool: (toolId: ToolId) => void;
  onOpenScanner: (mode: ScanModeId) => void;
}

export const FilesView: React.FC<FilesViewProps> = ({
  language,
  folders,
  documents,
  trashDocuments,
  activeFolderId,
  onSelectFolder,
  onCreateFolder,
  onDeleteFolder,
  onOpenDocument,
  onToggleStar,
  onDeleteDocument,
  onRestoreDocument,
  onPermanentDeleteDocument,
  onEmptyTrash,
  onLaunchTool,
  onOpenScanner,
}) => {
  const [viewLayout, setViewLayout] = useState<'list' | 'grid'>('list');
  const [sortBy, setSortBy] = useState<'newest' | 'recent' | 'name' | 'size'>('newest');
  const [kindFilter, setKindFilter] = useState<'all' | 'scan' | 'pdf' | 'image' | 'locked' | 'trash'>('all');
  const [dateRange, setDateRange] = useState<DateRangeFilter>('all');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const bounds = useMemo(() => getCalendarBounds(), [documents.length]);

  const recentOpened = useMemo(
    () => [...documents].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, 5),
    [documents]
  );

  // Documents scoped by folder + kind (used to show accurate period counts)
  const scopedNonTrashDocs = useMemo(() => {
    let list = activeFolderId ? documents.filter((d) => d.folderId === activeFolderId) : documents;
    if (kindFilter === 'locked') {
      list = list.filter((d) => d.isLocked);
    } else if (kindFilter !== 'all' && kindFilter !== 'trash') {
      list = list.filter((d) => d.kind === kindFilter);
    }
    return list;
  }, [documents, activeFolderId, kindFilter]);

  const periodCounts = useMemo(() => {
    let today = 0;
    let week = 0;
    let month = 0;
    let year = 0;
    let older = 0;
    for (const d of scopedNonTrashDocs) {
      const ts = d.createdAt || d.lastOpenedAt;
      if (ts >= bounds.startOfToday) today += 1;
      if (ts >= bounds.startOfWeek) week += 1;
      if (ts >= bounds.startOfMonth) month += 1;
      if (ts >= bounds.startOfYear) year += 1;
      else older += 1;
    }
    return {
      all: scopedNonTrashDocs.length,
      today,
      week,
      month,
      year,
      older,
    };
  }, [scopedNonTrashDocs, bounds]);

  const filteredDocs = useMemo(() => {
    if (kindFilter === 'trash') {
      return trashDocuments;
    }
    let list = scopedNonTrashDocs;
    if (dateRange !== 'all') {
      list = list.filter((d) => {
        const ts = d.createdAt || d.lastOpenedAt;
        if (dateRange === 'today') return ts >= bounds.startOfToday;
        if (dateRange === 'week') return ts >= bounds.startOfWeek;
        if (dateRange === 'month') return ts >= bounds.startOfMonth;
        if (dateRange === 'year') return ts >= bounds.startOfYear;
        return ts < bounds.startOfYear;
      });
    }
    return [...list].sort((a, b) => {
      if (sortBy === 'name') return a.title.localeCompare(b.title);
      if (sortBy === 'size') return b.sizeBytes - a.sizeBytes;
      if (sortBy === 'recent') return b.lastOpenedAt - a.lastOpenedAt;
      return (b.createdAt || b.lastOpenedAt) - (a.createdAt || a.lastOpenedAt);
    });
  }, [kindFilter, trashDocuments, scopedNonTrashDocs, dateRange, sortBy, bounds]);

  const timelineGroups = useMemo(() => {
    if (kindFilter === 'trash' || sortBy === 'name' || sortBy === 'size') {
      return null;
    }
    const order: DateBucketKey[] = ['today', 'week', 'month', 'year', 'older'];
    const buckets: Record<DateBucketKey, DocumentItem[]> = {
      today: [],
      week: [],
      month: [],
      year: [],
      older: [],
    };
    for (const doc of filteredDocs) {
      const ts = sortBy === 'recent' ? doc.lastOpenedAt : doc.createdAt || doc.lastOpenedAt;
      buckets[getExclusiveBucket(ts, bounds)].push(doc);
    }
    const labels: Record<DateBucketKey, { en: string; id: string }> = {
      today: { en: 'Added Today', id: 'Ditambahkan Hari Ini' },
      week: { en: 'This Week', id: 'Minggu Ini' },
      month: { en: 'This Month', id: 'Bulan Ini' },
      year: { en: 'This Year', id: 'Tahun Ini' },
      older: { en: 'Earlier Years', id: 'Tahun Sebelumnya' },
    };
    const recentLabels: Record<DateBucketKey, { en: string; id: string }> = {
      today: { en: 'Opened Today', id: 'Dibuka Hari Ini' },
      week: { en: 'This Week', id: 'Minggu Ini' },
      month: { en: 'This Month', id: 'Bulan Ini' },
      year: { en: 'This Year', id: 'Tahun Ini' },
      older: { en: 'Earlier Years', id: 'Tahun Sebelumnya' },
    };
    return order
      .filter((key) => buckets[key].length > 0)
      .map((key) => ({
        key,
        label: (sortBy === 'recent' ? recentLabels : labels)[key][language],
        items: buckets[key],
      }));
  }, [kindFilter, sortBy, filteredDocs, bounds, language]);

  const renderDocList = (items: DocumentItem[]) => (
    <div className="divide-y divide-zinc-200 dark:divide-[#1d1d1d] bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d]">
      {items.map((doc) => {
        const addedLabel = formatAddedLabel(doc.createdAt || doc.lastOpenedAt, language, bounds);
        return (
          <div key={doc.id} className="flex items-center gap-3 px-4 py-3 hover:bg-zinc-50 dark:hover:bg-[#121212]">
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
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <p className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9] truncate">{doc.title}</p>
                  {doc.isLocked && <Lock className="w-3.5 h-3.5 text-[#0369a1] dark:text-[#a3cfff] shrink-0" />}
                </div>
                <p className="text-xs font-mono text-zinc-500 dark:text-[#d6d6d5] truncate tabular-nums">
                  {doc.kind.toUpperCase()} · {doc.pageCount} {language === 'id' ? 'hal' : 'pg'} · {formatBytes(doc.sizeBytes)} · {addedLabel}
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={() => onToggleStar(doc)}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full"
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
              onClick={() => onDeleteDocument(doc.id)}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-zinc-400 dark:text-[#d6d6d5] hover:text-red-600 dark:hover:text-red-400"
              aria-label={language === 'id' ? 'Pindahkan ke Sampah' : 'Move to Trash'}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );

  const renderDocGrid = (items: DocumentItem[]) => (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
      {items.map((doc) => {
        const addedLabel = formatAddedLabel(doc.createdAt || doc.lastOpenedAt, language, bounds);
        return (
          <button
            key={doc.id}
            type="button"
            onClick={() => onOpenDocument(doc)}
            className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-2.5 text-left hover:border-zinc-400 dark:hover:border-[#3a3a3a] transition-colors space-y-1.5"
          >
            <img
              src={doc.thumbDataUrl}
              alt={doc.title}
              className={`h-32 w-full object-contain bg-white border border-zinc-100 dark:border-[#1d1d1d] ${doc.isLocked ? 'blur-[6px] saturate-[0.4]' : ''}`}
            />
            <p className="text-xs font-medium text-[#040404] dark:text-[#f9f8f9] truncate">
              {doc.title}
            </p>
            <p className="text-[11px] font-mono text-zinc-500 dark:text-[#d6d6d5] truncate tabular-nums">
              {doc.pageCount}p · {formatBytes(doc.sizeBytes)} · {addedLabel}
            </p>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Action & Import Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setCreatingFolder((v) => !v)}
            className="min-h-[40px] px-4 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <FolderPlus className="w-4 h-4" />
            {UI_TEXT.files.newFolder[language]}
          </button>
          <button
            type="button"
            onClick={() => onLaunchTool('import_image')}
            className="min-h-[40px] px-4 rounded-full bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] text-xs font-medium text-[#040404] dark:text-[#f9f8f9] inline-flex items-center gap-1.5 whitespace-nowrap hover:border-zinc-400 dark:hover:border-[#3a3a3a]"
          >
            <ImagePlus className="w-4 h-4" />
            {language === 'id' ? 'Impor Gambar' : 'Import Image'}
          </button>
          <button
            type="button"
            onClick={() => onLaunchTool('import_file')}
            className="min-h-[40px] px-4 rounded-full bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] text-xs font-medium text-[#040404] dark:text-[#f9f8f9] inline-flex items-center gap-1.5 whitespace-nowrap hover:border-zinc-400 dark:hover:border-[#3a3a3a]"
          >
            <FilePlus2 className="w-4 h-4" />
            {language === 'id' ? 'Impor File' : 'Import File'}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'newest' | 'recent' | 'name' | 'size')}
            className="min-h-[40px] bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] px-3 text-xs font-medium text-[#040404] dark:text-[#f9f8f9]"
          >
            <option value="newest">{language === 'id' ? 'Tanggal Ditambah' : 'Date Added'}</option>
            <option value="recent">{UI_TEXT.files.sortRecent[language]}</option>
            <option value="name">{UI_TEXT.files.sortName[language]}</option>
            <option value="size">{UI_TEXT.files.sortSize[language]}</option>
          </select>
          <button
            type="button"
            onClick={() => setViewLayout((v) => (v === 'list' ? 'grid' : 'list'))}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] text-[#040404] dark:text-[#f9f8f9]"
            aria-label={language === 'id' ? 'Ganti tampilan grid/list' : 'Toggle grid or list'}
            aria-pressed={viewLayout === 'grid'}
          >
            {viewLayout === 'list' ? <LayoutGrid className="w-4 h-4" /> : <List className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* New Folder Input */}
      {creatingFolder && (
        <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-3 flex items-center gap-2">
          <input
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key !== 'Enter' || !newFolderName.trim()) return;
              await onCreateFolder(newFolderName.trim());
              setNewFolderName('');
              setCreatingFolder(false);
            }}
            placeholder={language === 'id' ? 'Nama folder baru...' : 'New folder name...'}
            aria-label={language === 'id' ? 'Nama folder baru' : 'New folder name'}
            className="flex-1 min-h-[44px] border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] px-3 py-2 text-sm text-[#040404] dark:text-[#f9f8f9] focus:outline-none focus:border-[#040404] dark:focus:border-[#a3cfff]"
            autoFocus
          />
          <button
            type="button"
            disabled={!newFolderName.trim()}
            onClick={async () => {
              if (!newFolderName.trim()) return;
              await onCreateFolder(newFolderName.trim());
              setNewFolderName('');
              setCreatingFolder(false);
            }}
            className="min-h-[44px] px-5 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-xs font-medium disabled:opacity-40"
          >
            {language === 'id' ? 'Buat' : 'Create'}
          </button>
        </div>
      )}

      {/* Recently Opened Grid (No Horizontal Scroll) */}
      {kindFilter !== 'trash' && recentOpened.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <h3 className="text-xs font-medium text-zinc-500 dark:text-[#d6d6d5]">
              {UI_TEXT.files.recentOpened[language]}
            </h3>
            <span className="text-[11px] font-mono tabular-nums text-zinc-400 dark:text-[#d6d6d5]">
              {Math.min(4, recentOpened.length)}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {recentOpened.slice(0, 4).map((doc) => (
              <button
                key={doc.id}
                type="button"
                onClick={() => onOpenDocument(doc)}
                className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-2.5 text-left hover:border-zinc-400 dark:hover:border-[#3a3a3a] transition-colors space-y-2"
              >
                <img
                  src={doc.thumbDataUrl}
                  alt={doc.title}
                  className={`h-20 w-full object-contain bg-white border border-zinc-100 dark:border-[#1d1d1d] ${doc.isLocked ? 'blur-[6px] saturate-[0.4]' : ''}`}
                />
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-medium text-[#040404] dark:text-[#f9f8f9] truncate">
                    {doc.title}
                  </p>
                  <p className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-[#d6d6d5] truncate">
                    {doc.pageCount}p · {formatAddedLabel(doc.createdAt || doc.lastOpenedAt, language, bounds)}
                  </p>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Unified Organization Panel: Folders + Type + Timeline */}
      <section className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d]">
        {/* Folders & Type Filter */}
        <div className="p-3.5 sm:p-4 space-y-3">
          {kindFilter !== 'trash' && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => onSelectFolder(null)}
                  className={`min-h-[36px] px-3.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    activeFolderId === null
                      ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                      : 'bg-zinc-50 dark:bg-[#000000] border border-zinc-200 dark:border-[#1d1d1d] text-zinc-700 dark:text-[#d6d6d5] hover:border-zinc-400 dark:hover:border-[#3a3a3a]'
                  }`}
                >
                  {UI_TEXT.files.allFolders[language]} ({documents.length})
                </button>

                {folders.length > 0 && (
                  <div className="relative flex items-center min-w-0 flex-1 max-w-xs">
                    <Folder className="w-3.5 h-3.5 text-[#0369a1] dark:text-[#a3cfff] absolute left-3 pointer-events-none shrink-0" />
                    <select
                      value={activeFolderId || ''}
                      onChange={(e) => onSelectFolder(e.target.value || null)}
                      aria-label={language === 'id' ? 'Pilih Folder' : 'Select Folder'}
                      className={`w-full min-h-[36px] pl-8 pr-3 border text-xs font-medium truncate transition-colors ${
                        activeFolderId
                          ? 'border-[#040404] dark:border-[#a3cfff] bg-[#040404] dark:bg-[#161616] text-[#f9f8f9]'
                          : 'border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-700 dark:text-[#d6d6d5]'
                      }`}
                    >
                      <option value="">
                        {language === 'id' ? `Pilih Folder (${folders.length})` : `Select Folder (${folders.length})`}
                      </option>
                      {folders.map((folder) => {
                        const count = documents.filter((d) => d.folderId === folder.id).length;
                        return (
                          <option key={folder.id} value={folder.id}>
                            {folder.name} ({count})
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}
              </div>

              {activeFolderId && (
                <button
                  type="button"
                  onClick={() => onDeleteFolder(activeFolderId)}
                  className="min-h-[36px] px-3 rounded-full border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-600 dark:text-red-400 text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
                  aria-label={language === 'id' ? 'Hapus folder' : 'Delete folder'}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{language === 'id' ? 'Hapus Folder' : 'Delete Folder'}</span>
                </button>
              )}
            </div>
          )}

          {/* Type Filter + Trash Controls (Wrapping, Zero Horizontal Scroll) */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-zinc-200 dark:border-[#1d1d1d]">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', en: 'All', idLbl: 'Semua' },
                  { id: 'scan', en: 'Scan', idLbl: 'Scan' },
                  { id: 'pdf', en: 'PDF', idLbl: 'PDF' },
                  { id: 'image', en: 'Image', idLbl: 'Gambar' },
                  { id: 'locked', en: 'Locked', idLbl: 'Terkunci' },
                  { id: 'trash', en: UI_TEXT.files.trashBin.en, idLbl: UI_TEXT.files.trashBin.id },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setKindFilter(t.id)}
                  className={`min-h-[36px] px-3 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                    kindFilter === t.id
                      ? t.id === 'trash'
                        ? 'bg-red-600 text-white'
                        : 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                      : 'border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-zinc-600 dark:text-[#d6d6d5]'
                  }`}
                >
                  {t.id === 'trash'
                    ? `${language === 'id' ? t.idLbl : t.en} (${trashDocuments.length})`
                    : language === 'id'
                      ? t.idLbl
                      : t.en}
                </button>
              ))}
            </div>

            {kindFilter === 'trash' && trashDocuments.length > 0 && (
              <button
                type="button"
                onClick={onEmptyTrash}
                className="min-h-[36px] px-3.5 rounded-full border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 text-xs font-medium"
              >
                {language === 'id' ? 'Kosongkan Sampah' : 'Empty Trash'}
              </button>
            )}
          </div>
        </div>

        {/* Chronological Timeline Grid (Today / This Week / This Month / This Year) */}
        {kindFilter !== 'trash' && (
          <div className="border-t border-zinc-200 dark:border-[#1d1d1d]">
            <div className="px-3.5 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-zinc-50/70 dark:bg-[#060606] border-b border-zinc-200 dark:border-[#1d1d1d]">
              <span className="text-xs font-medium text-[#040404] dark:text-[#f9f8f9] inline-flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-[#0369a1] dark:text-[#a3cfff]" />
                {language === 'id' ? 'Ringkasan File Ditambahkan' : 'Timeline Added'}
              </span>
              <div className="flex items-center gap-2">
                {periodCounts.older > 0 && (
                  <button
                    type="button"
                    onClick={() => setDateRange(dateRange === 'older' ? 'all' : 'older')}
                    className={`min-h-[32px] px-3 py-1 rounded-full text-[11px] font-medium font-mono tabular-nums inline-flex items-center ${
                      dateRange === 'older'
                        ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                        : 'border border-zinc-200 dark:border-[#1d1d1d] text-zinc-600 dark:text-[#d6d6d5]'
                    }`}
                  >
                    {language === 'id' ? 'Terdahulu' : 'Earlier'} ({periodCounts.older})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDateRange('all')}
                  className={`min-h-[32px] px-3 py-1 rounded-full text-[11px] font-medium font-mono tabular-nums inline-flex items-center ${
                    dateRange === 'all'
                      ? 'bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
                      : 'text-[#0369a1] dark:text-[#a3cfff] hover:underline'
                  }`}
                >
                  {language === 'id' ? `Semua (${periodCounts.all})` : `All (${periodCounts.all})`}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-zinc-200 dark:bg-[#1d1d1d]">
              {(
                [
                  { id: 'today', en: 'Today', idLbl: 'Hari Ini', count: periodCounts.today },
                  { id: 'week', en: 'This Week', idLbl: 'Minggu Ini', count: periodCounts.week },
                  { id: 'month', en: 'This Month', idLbl: 'Bulan Ini', count: periodCounts.month },
                  { id: 'year', en: 'This Year', idLbl: 'Tahun Ini', count: periodCounts.year },
                ] as Array<{ id: DateRangeFilter; en: string; idLbl: string; count: number }>
              ).map((period) => {
                const active = dateRange === period.id;
                return (
                  <button
                    key={period.id}
                    type="button"
                    onClick={() => setDateRange(active ? 'all' : period.id)}
                    className={`px-3.5 py-2.5 text-left transition-colors flex items-center justify-between gap-2 ${
                      active
                        ? 'bg-[#040404] dark:bg-[#161616] text-[#f9f8f9]'
                        : 'bg-white dark:bg-[#0b0b0b] hover:bg-zinc-50 dark:hover:bg-[#121212] text-[#040404] dark:text-[#f9f8f9]'
                    }`}
                  >
                    <span className={`text-xs font-medium ${active ? 'text-[#f9f8f9]' : 'text-zinc-600 dark:text-[#d6d6d5]'}`}>
                      {language === 'id' ? period.idLbl : period.en}
                    </span>
                    <span
                      className={`text-sm font-mono font-medium tabular-nums ${
                        active ? 'text-[#a3cfff]' : 'text-[#040404] dark:text-[#f9f8f9]'
                      }`}
                    >
                      {period.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Documents List / Grid / Trash */}
      {filteredDocs.length === 0 ? (
        <div className="bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] p-8 text-center text-sm text-zinc-500 dark:text-[#d6d6d5]">
          {kindFilter === 'trash'
            ? language === 'id'
              ? 'Keranjang sampah kosong.'
              : 'Recycle bin is empty.'
            : dateRange !== 'all'
              ? language === 'id'
                ? 'Belum ada file yang ditambahkan pada rentang waktu ini.'
                : 'No files added in this time period.'
              : UI_TEXT.files.emptyFolder[language]}
          {kindFilter !== 'trash' && (
            <div className="mt-4">
              <button
                type="button"
                onClick={() => onOpenScanner('document')}
                className="min-h-[44px] px-5 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] text-sm font-medium inline-flex items-center gap-2"
              >
                <Camera className="w-4 h-4" />
                {UI_TEXT.home.scanNow[language]}
              </button>
            </div>
          )}
        </div>
      ) : kindFilter === 'trash' ? (
        <div className="divide-y divide-zinc-200 dark:divide-[#1d1d1d] bg-white dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d]">
          {filteredDocs.map((doc) => (
            <div key={doc.id} className="flex items-center gap-3 px-4 py-3">
              <img
                src={doc.thumbDataUrl}
                alt={doc.title}
                className={`h-12 w-10 object-contain bg-white border border-zinc-200 dark:border-[#1d1d1d] shrink-0 opacity-75 ${doc.isLocked ? 'blur-[5px] saturate-[0.4]' : ''}`}
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[#040404] dark:text-[#f9f8f9] truncate">{doc.title}</p>
                <p className="text-xs font-mono text-zinc-500 dark:text-[#d6d6d5] truncate tabular-nums">
                  {doc.pageCount}p · {formatBytes(doc.sizeBytes)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onRestoreDocument(doc.id)}
                className="min-h-[44px] px-4 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-[#0369a1] dark:text-[#a3cfff] text-xs font-medium inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {language === 'id' ? 'Pulihkan' : 'Restore'}
              </button>
              <button
                type="button"
                onClick={() => onPermanentDeleteDocument(doc.id)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                aria-label={language === 'id' ? 'Hapus permanen' : 'Delete permanently'}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      ) : timelineGroups ? (
        <div className="space-y-5">
          {timelineGroups.map((group) => (
            <section key={group.key} className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-xs font-medium text-[#040404] dark:text-[#f9f8f9]">
                  {group.label}
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-[#d6d6d5]">
                  {group.items.length} {language === 'id' ? 'file' : group.items.length === 1 ? 'file' : 'files'}
                </span>
              </div>
              {viewLayout === 'list' ? renderDocList(group.items) : renderDocGrid(group.items)}
            </section>
          ))}
        </div>
      ) : viewLayout === 'list' ? (
        renderDocList(filteredDocs)
      ) : (
        renderDocGrid(filteredDocs)
      )}
    </div>
  );
};
