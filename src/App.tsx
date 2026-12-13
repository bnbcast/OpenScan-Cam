import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Camera,
  Folder,
  Home,
  Moon,
  Search,
  Sun,
  User,
  Wrench,
} from 'lucide-react';
import { AppLockGate } from './components/AppLockGate';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';

// Code-split the heavy modals (they pull in mathjs/jsQR/pdf-lib): first paint
// no longer parses ~1.9 MB of JS for screens the user may never open. Mount
// is still gated by the same state + remount keys, so semantics are unchanged.
const DocumentViewerModal = React.lazy(() =>
  import('./components/DocumentViewerModal').then((m) => ({ default: m.DocumentViewerModal }))
);
const GlobalSearchModal = React.lazy(() =>
  import('./components/GlobalSearchModal').then((m) => ({ default: m.GlobalSearchModal }))
);
const ScannerStudioModal = React.lazy(() =>
  import('./components/ScannerStudioModal').then((m) => ({ default: m.ScannerStudioModal }))
);
const ToolWorkspaceModal = React.lazy(() =>
  import('./components/ToolWorkspaceModal').then((m) => ({ default: m.ToolWorkspaceModal }))
);
import {
  DEFAULT_ACCOUNT,
  DEFAULT_SETTINGS,
  deleteDocument,
  deleteFolder,
  emptyTrashDocuments,
  getMeta,
  loadAllDocumentsRaw,
  loadFolders,
  loadSignatures,
  restoreDocument,
  saveDocument,
  saveFolder,
  saveSignature,
  deleteSignature,
  seedInitialWorkspaceIfEmpty,
  setMeta,
  softDeleteDocument,
} from './db/indexedDb';
import { UI_TEXT } from './i18n/translations';
import type {
  AccountState,
  AppSettings,
  DocumentItem,
  FolderItem,
  ScanModeId,
  SignatureAsset,
  TabId,
  ToastMessage,
  ToolId,
} from './types/app';
import { AccountView } from './views/AccountView';
import { FilesView } from './views/FilesView';
import { HomeView } from './views/HomeView';
const LandingPage = React.lazy(() =>
  import('./views/LandingPage').then((m) => ({ default: m.LandingPage }))
);
import { ToolsView } from './views/ToolsView';

function isLandingRoute(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.pathname === '/landing' ||
    window.location.hash === '#/landing' ||
    new URLSearchParams(window.location.search).get('page') === 'landing'
  );
}

export default function App() {
  const [showLanding, setShowLanding] = useState<boolean>(isLandingRoute);
  const [activeTab, setActiveTab] = useState<TabId>('home');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [account, setAccount] = useState<AccountState>(DEFAULT_ACCOUNT);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [trashDocuments, setTrashDocuments] = useState<DocumentItem[]>([]);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [signatures, setSignatures] = useState<SignatureAsset[]>([]);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [unlocked, setUnlocked] = useState(false);

  // Modals
  const [searchOpen, setSearchOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerMode, setScannerMode] = useState<ScanModeId>('document');
  const [viewerDoc, setViewerDoc] = useState<DocumentItem | null>(null);
  const [activeToolId, setActiveToolId] = useState<ToolId | null>(null);
  const [toolDoc, setToolDoc] = useState<DocumentItem | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const lastToastRef = React.useRef<{ text: string; tone: string; at: number }>({ text: '', tone: '', at: 0 });
  const pushToast = useCallback((text: string, tone: ToastMessage['tone'] = 'info') => {
    const now = Date.now();
    const last = lastToastRef.current;
    // Dedupe: identical text twice in 1.5s, or a second error in 1.2s
    // (central handler + caller both reporting the same failure).
    if (last.text === text && last.tone === tone && now - last.at < 1500) return;
    if (tone === 'error' && last.tone === 'error' && now - last.at < 1200) return;
    lastToastRef.current = { text, tone, at: now };
    const id = `t-${now}-${Math.random()}`;
    setToasts((prev) => [...prev.slice(-2), { id, text, tone }]);
    // Errors get reading time; successes stay brief.
    setTimeout(
      () => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      },
      tone === 'error' ? 6000 : 2800
    );
  }, []);

  const navigateLanding = useCallback((nextShow: boolean) => {
    setShowLanding(nextShow);
    if (typeof window !== 'undefined') {
      const targetUrl = nextShow ? '/landing' : '/';
      if (window.location.pathname !== targetUrl) {
        window.history.pushState({}, '', targetUrl);
      }
      window.scrollTo({ top: 0 });
    }
  }, []);

  useEffect(() => {
    const onPop = () => setShowLanding(isLandingRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const reloadVault = useCallback(async () => {
    // One documents scan partitioned in memory (was two full getAll clones).
    const [allDocs, flds, sigs] = await Promise.all([
      loadAllDocumentsRaw(),
      loadFolders(),
      loadSignatures(),
    ]);
    setDocuments(allDocs.filter((d) => !d.deletedAt));
    setTrashDocuments(
      allDocs
        .filter((d) => !!d.deletedAt)
        .sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0))
    );
    setFolders(flds);
    setSignatures(sigs);
  }, []);

  useEffect(() => {
    let settingsLoaded = false;
    (async () => {
      try {
        const [savedSettings, savedAccount] = await Promise.all([
          getMeta<AppSettings>('settings', DEFAULT_SETTINGS),
          getMeta<AccountState>('account', DEFAULT_ACCOUNT),
        ]);
        // Sanitize merged settings: corrupt/wrong-typed persisted values must
        // never white-screen the app or permanently lock the user out.
        const s: AppSettings = {
          ...DEFAULT_SETTINGS,
          ...(savedSettings && typeof savedSettings === 'object' ? savedSettings : {}),
        };
        if (!['eco', 'balanced', 'hd'].includes(s.scanQuality)) s.scanQuality = 'balanced';
        if (!['en', 'id'].includes(s.language)) s.language = 'en';
        if (!['light', 'dark'].includes(s.theme)) s.theme = 'dark';
        if (!['auto', 'horizontal', 'vertical'].includes(s.scanOrientation)) s.scanOrientation = 'auto';
        if (!['original', 'magic', 'whiteboard', 'grayscale', 'bw_ink'].includes(s.defaultFilter))
          s.defaultFilter = 'magic';
        if (!['single', 'multi'].includes(s.scanPageMode)) s.scanPageMode = 'single';
        if (!['A4', 'F4', 'Letter'].includes(s.defaultPaperSize)) s.defaultPaperSize = 'A4';
        if (!['foss', 'play'].includes(s.buildFlavor)) s.buildFlavor = 'foss';
        if (![0, 3, 5].includes(s.timerSeconds)) s.timerSeconds = 0;
        if (!Array.isArray(s.widgetShortcuts)) s.widgetShortcuts = [...DEFAULT_SETTINGS.widgetShortcuts];
        else s.widgetShortcuts = s.widgetShortcuts.filter((id) => typeof id === 'string');
        if (typeof s.appLockEnabled !== 'boolean') s.appLockEnabled = false;
        if (typeof s.appPin !== 'string' || !/^\d{4,6}$/.test(s.appPin)) {
          // Invalid/corrupt PIN would lock the user out forever (the pad caps
          // entry at 6 digits and compares exactly). Reset to a disabled lock;
          // the user re-enables it deliberately from Account.
          s.appPin = '1234';
          s.appLockEnabled = false;
        }
        const a: AccountState = {
          ...DEFAULT_ACCOUNT,
          ...(savedAccount && typeof savedAccount === 'object' ? savedAccount : {}),
        };
        if (!Array.isArray(a.ledger)) a.ledger = [];
        if (!Array.isArray(a.feedbackLog)) a.feedbackLog = [];
        if (!Array.isArray(a.completedTaskIds)) a.completedTaskIds = [];
        if (typeof a.saldo !== 'number' || !Number.isFinite(a.saldo)) a.saldo = 0;
        for (const k of ['displayName', 'email', 'googleEmail', 'microsoftEmail', 'eduEmail'] as const) {
          if (typeof a[k] !== 'string') a[k] = DEFAULT_ACCOUNT[k];
        }
        if (typeof a.googleConnected !== 'boolean') a.googleConnected = DEFAULT_ACCOUNT.googleConnected;
        if (typeof a.microsoftConnected !== 'boolean') a.microsoftConnected = DEFAULT_ACCOUNT.microsoftConnected;
        if (typeof a.eduVerified !== 'boolean') a.eduVerified = DEFAULT_ACCOUNT.eduVerified;
        setSettings(s);
        setAccount(a);
        setUnlocked(!s.appLockEnabled);
        settingsLoaded = true;
        // Seeding is isolated: a quota failure here must not prevent loading
        // the user's existing vault below.
        try {
          await seedInitialWorkspaceIfEmpty();
        } catch {
          /* next boot retries (seeded_v1 is only set on full success) */
        }
        await reloadVault();
      } catch {
        // Storage unavailable/corrupt must never strand the user on the
        // splash screen: fall through with in-memory defaults — but only
        // when settings never loaded. A failure AFTER a successful settings
        // read must not silently override them (that fail-opened an enabled
        // app PIN lock for the session).
        if (!settingsLoaded) {
          setSettings(DEFAULT_SETTINGS);
          setAccount(DEFAULT_ACCOUNT);
          setUnlocked(true);
        }
      } finally {
        setHydrated(true);
      }
    })();
  }, [reloadVault]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', showLanding || settings.theme === 'dark');
  }, [settings.theme, showLanding]);

  const handleUpdateSettings = async (next: AppSettings) => {
    setSettings(next);
    try {
      await setMeta('settings', next);
    } catch {
      pushToast(
        settings.language === 'id'
          ? 'Gagal menyimpan pengaturan (penyimpanan tidak tersedia).'
          : 'Failed to save settings (storage unavailable).',
        'error'
      );
    }
  };

  const handleUpdateAccount = async (next: AccountState) => {
    setAccount(next);
    try {
      await setMeta('account', next);
    } catch {
      pushToast(
        settings.language === 'id'
          ? 'Gagal menyimpan akun (penyimpanan tidak tersedia).'
          : 'Failed to save account (storage unavailable).',
        'error'
      );
    }
  };

  // Central document persistence errors: toast (localized) + rethrow so
  // callers don't stack a false success toast on top. The global
  // unhandledrejection handler below dedupes the rethrow.
  const storageErrorToast = (whatId: string, whatEn: string) =>
    pushToast(
      settings.language === 'id'
        ? `Gagal ${whatId} (penyimpanan penuh?)`
        : `Failed to ${whatEn} (storage full?)`,
      'error'
    );

  const handleSaveDocument = async (doc: DocumentItem) => {
    try {
      await saveDocument(doc);
      await reloadVault();
    } catch (err) {
      storageErrorToast('menyimpan dokumen', 'save document');
      throw err;
    }
  };

  const handleUpdateDocument = async (doc: DocumentItem) => {
    try {
      await saveDocument(doc);
      if (viewerDoc?.id === doc.id) {
        setViewerDoc(doc);
      }
      await reloadVault();
    } catch (err) {
      storageErrorToast('memperbarui dokumen', 'update document');
      throw err;
    }
  };

  const handleSoftDeleteDocument = async (docId: string) => {
    try {
      await softDeleteDocument(docId);
      if (viewerDoc?.id === docId) setViewerDoc(null);
      await reloadVault();
    } catch (err) {
      storageErrorToast('memindahkan dokumen ke sampah', 'move document to trash');
      throw err;
    }
    pushToast(settings.language === 'id' ? 'Dipindahkan ke Sampah.' : 'Moved to Trash.');
  };

  const handleOpenDocument = async (doc: DocumentItem) => {
    const updated = { ...doc, lastOpenedAt: Date.now() };
    try {
      await saveDocument(updated);
    } catch {
      storageErrorToast('membuka dokumen', 'open document');
      return;
    }
    setViewerDoc(updated);
    await reloadVault().catch(() => undefined);
  };

  // Last-resort reporter for bare-await call sites that never catch (tool
  // handlers, folder ops): one localized toast per failure burst instead
  // of a silent unhandled rejection. pushToast dedupe absorbs cases where
  // a central handler already reported the same failure.
  useEffect(() => {
    const onUnhandled = () => {
      pushToast(
        settings.language === 'id'
          ? 'Terjadi kesalahan. Perubahan terakhir mungkin tidak tersimpan.'
          : 'Something went wrong. Your last change may not have been saved.',
        'error'
      );
    };
    window.addEventListener('unhandledrejection', onUnhandled);
    return () => window.removeEventListener('unhandledrejection', onUnhandled);
  }, [pushToast, settings.language]);

  const handleOpenScanner = (mode: ScanModeId) => {
    setScannerMode(mode);
    setScannerOpen(true);
  };

  const handleLaunchTool = (toolId: ToolId, doc: DocumentItem | null = null) => {
    // Guard: scan_* tools belong to the scanner, never the tool workspace
    // (which has no branch for them and would render a blank modal).
    const scanModeForTool: Partial<Record<ToolId, ScanModeId>> = {
      scan_document: 'document',
      scan_id_card: 'id_card',
      scan_extract_text: 'extract_text',
      scan_pas_foto: 'pas_foto',
      scan_rumus: 'rumus',
      scan_translate: 'translate',
      scan_buku: 'buku',
      scan_slide: 'slide',
      scan_papan_tulis: 'papan_tulis',
      scan_stempel_waktu: 'stempel_waktu',
    };
    const scanMode = scanModeForTool[toolId];
    if (scanMode) {
      handleOpenScanner(scanMode);
      return;
    }
    setToolDoc(doc);
    setActiveToolId(toolId);
  };

  if (!hydrated) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAFAFA] dark:bg-[#000000] text-zinc-600 dark:text-[#d6d6d5] text-sm">
        OpenScan...
      </div>
    );
  }

  if (showLanding) {
    return (
      <React.Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-[#FAFAFA] dark:bg-[#000000] text-zinc-600 dark:text-[#d6d6d5] text-sm">
            OpenScan...
          </div>
        }
      >
      <LandingPage
        language={settings.language}
        onToggleLanguage={() =>
          handleUpdateSettings({
            ...settings,
            language: settings.language === 'en' ? 'id' : 'en',
          })
        }
        onEnterApp={(targetTab = 'home', openScanMode, openToolId) => {
          navigateLanding(false);
          setActiveTab(targetTab);
          if (openScanMode) {
            setTimeout(() => handleOpenScanner(openScanMode), 50);
          } else if (openToolId) {
            setTimeout(() => handleLaunchTool(openToolId), 50);
          }
        }}
      />
      </React.Suspense>
    );
  }

  if (settings.appLockEnabled && !unlocked) {
    return (
      <AppLockGate
        expectedPin={settings.appPin}
        language={settings.language}
        onUnlock={() => setUnlocked(true)}
      />
    );
  }

  const navItems: Array<{ id: TabId; label: string; icon: React.ElementType }> = [
    { id: 'home', label: UI_TEXT.tabs.home[settings.language], icon: Home },
    { id: 'files', label: UI_TEXT.tabs.files[settings.language], icon: Folder },
    { id: 'tools', label: UI_TEXT.tabs.tools[settings.language], icon: Wrench },
    { id: 'account', label: UI_TEXT.tabs.account[settings.language], icon: User },
  ];

  return (
    <div className="min-h-screen bg-[#FAFAFA] dark:bg-[#000000] text-[#040404] dark:text-[#f9f8f9] lg:pl-64 pb-20 lg:pb-8">
      {/* Desktop Left Navigation Rail */}
      <aside className="no-print hidden lg:flex lg:fixed lg:inset-y-0 lg:left-0 lg:w-64 lg:flex-col border-r border-zinc-200 dark:border-[#1d1d1d] bg-white dark:bg-[#0b0b0b] p-5 justify-between">
        <div className="space-y-6">
          <div className="px-1 pt-1">
            <h1 className="text-xl font-medium tracking-[-0.02em] text-[#040404] dark:text-[#f9f8f9]">
              OpenScan
            </h1>
            <p className="text-xs text-zinc-500 dark:text-[#d6d6d5] mt-0.5">
              {settings.language === 'id' ? 'Pemindai & PDF Offline' : 'Offline Scanner & PDF'}
            </p>
          </div>

          <button
            type="button"
            onClick={() => handleOpenScanner('document')}
            className="w-full min-h-[44px] rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] hover:opacity-90 text-sm font-medium inline-flex items-center justify-center gap-2 transition-opacity whitespace-nowrap"
          >
            <Camera className="w-4 h-4" />
            {UI_TEXT.home.scanNow[settings.language]}
          </button>

          <nav className="space-y-1 border-t border-zinc-200 dark:border-[#1d1d1d] pt-4">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full min-h-[44px] px-3.5 rounded-full flex items-center gap-3 text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#040404] dark:bg-[#161616] text-[#f9f8f9] dark:text-[#a3cfff] border border-transparent dark:border-[#2a2a2a]'
                      : 'text-zinc-600 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#121212] hover:text-[#040404] dark:hover:text-[#f9f8f9]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-3 border-t border-zinc-200 dark:border-[#1d1d1d] pt-4">
          <button
            type="button"
            onClick={() => navigateLanding(true)}
            className="w-full min-h-[40px] px-3.5 rounded-full border border-zinc-200 dark:border-[#1d1d1d] bg-zinc-50 dark:bg-[#000000] text-xs font-medium text-[#040404] dark:text-[#e5e5e4] hover:border-zinc-400 dark:hover:border-[#3a3a3a] inline-flex items-center justify-between transition-colors"
          >
            <span>{settings.language === 'id' ? 'Halaman Produk' : 'Product Overview'}</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
          <PWAInstallButton language={settings.language} />
          <p className="text-[11px] font-mono text-zinc-500 dark:text-[#d6d6d5] px-1">
            {settings.defaultPaperSize} · {settings.scanQuality.toUpperCase()}
          </p>
        </div>
      </aside>

      {/* Contextual Sticky Top Header (Mobile <= 52px) */}
      <header className="no-print sticky top-0 z-30 h-[52px] border-b border-zinc-200 dark:border-[#1d1d1d] bg-white/95 dark:bg-[#000000]/95 backdrop-blur-md px-4 flex items-center justify-between gap-3">
        {activeTab === 'home' ? (
          <>
            <span className="text-base font-medium tracking-[-0.02em] text-[#040404] dark:text-[#f9f8f9] whitespace-nowrap shrink-0">
              OpenScan
            </span>
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="flex-1 max-w-md min-h-[38px] bg-zinc-100 dark:bg-[#0b0b0b] border border-zinc-200 dark:border-[#1d1d1d] px-3 flex items-center gap-2 text-xs text-zinc-500 dark:text-[#d6d6d5] text-left truncate"
            >
              <Search className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{UI_TEXT.home.searchPlaceholder[settings.language]}</span>
            </button>
          </>
        ) : (
          <>
            <h1 className="text-base font-medium text-[#040404] dark:text-[#f9f8f9] truncate">
              {activeTab === 'files'
                ? UI_TEXT.files.title[settings.language]
                : activeTab === 'tools'
                  ? UI_TEXT.tools.title[settings.language]
                  : UI_TEXT.account.title[settings.language]}
            </h1>
            <div className="flex-1" />
          </>
        )}

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => navigateLanding(true)}
            className="lg:hidden min-h-[40px] px-3 rounded-full border border-zinc-200 dark:border-[#1d1d1d] text-[11px] font-medium text-zinc-700 dark:text-[#e5e5e4] whitespace-nowrap"
          >
            Info
          </button>
          {activeTab !== 'home' && (
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-zinc-600 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#0b0b0b]"
              aria-label={settings.language === 'id' ? 'Pencarian Global' : 'Global Search'}
            >
              <Search className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              handleUpdateSettings({
                ...settings,
                language: settings.language === 'en' ? 'id' : 'en',
              })
            }
            className="min-h-[40px] px-3 rounded-full border border-zinc-200 dark:border-[#1d1d1d] text-xs font-mono font-medium text-zinc-800 dark:text-[#f9f8f9] hover:bg-zinc-100 dark:hover:bg-[#0b0b0b] whitespace-nowrap"
            aria-label={settings.language === 'id' ? 'Ganti bahasa (English)' : 'Switch language (Bahasa Indonesia)'}
          >
            {settings.language.toUpperCase()}
          </button>
          <button
            type="button"
            onClick={() =>
              handleUpdateSettings({
                ...settings,
                theme: settings.theme === 'light' ? 'dark' : 'light',
              })
            }
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-zinc-600 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#0b0b0b]"
            aria-label={settings.language === 'id' ? 'Ganti Tema' : 'Toggle Theme'}
          >
            {settings.theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-5xl mx-auto p-4 sm:p-6 pb-[calc(4.5rem+var(--sab))] lg:pb-6">
        {activeTab === 'home' && (
          <HomeView
            language={settings.language}
            settings={settings}
            documents={documents}
            onUpdateSettings={handleUpdateSettings}
            onOpenScanner={handleOpenScanner}
            onLaunchTool={(t) => handleLaunchTool(t)}
            onSeeAllTools={() => setActiveTab('tools')}
            onSeeAllFiles={() => setActiveTab('files')}
            onOpenDocument={handleOpenDocument}
            onToggleStar={(doc) => handleUpdateDocument({ ...doc, starred: !doc.starred })}
          />
        )}

        {activeTab === 'files' && (
          <FilesView
            language={settings.language}
            folders={folders}
            documents={documents}
            trashDocuments={trashDocuments}
            activeFolderId={activeFolderId}
            onSelectFolder={setActiveFolderId}
            onCreateFolder={async (name) => {
              try {
                await saveFolder({
                  id: `fld-${Date.now()}`,
                  name,
                  color: '#a3cfff',
                  createdAt: Date.now(),
                });
                await reloadVault();
              } catch {
                storageErrorToast('membuat folder', 'create folder');
                return;
              }
              pushToast(settings.language === 'id' ? `Folder "${name}" dibuat.` : `Folder "${name}" created.`);
            }}
            onDeleteFolder={async (id) => {
              try {
                await deleteFolder(id);
                if (activeFolderId === id) setActiveFolderId(null);
                await reloadVault();
              } catch {
                storageErrorToast('menghapus folder', 'delete folder');
              }
            }}
            onOpenDocument={handleOpenDocument}
            onToggleStar={(doc) => handleUpdateDocument({ ...doc, starred: !doc.starred })}
            onDeleteDocument={handleSoftDeleteDocument}
            onRestoreDocument={async (id) => {
              try {
                await restoreDocument(id);
                await reloadVault();
              } catch {
                storageErrorToast('memulihkan dokumen', 'restore document');
                return;
              }
              pushToast(settings.language === 'id' ? 'Dokumen dipulihkan.' : 'Document restored.');
            }}
            onPermanentDeleteDocument={async (id) => {
              try {
                await deleteDocument(id);
                await reloadVault();
              } catch {
                storageErrorToast('menghapus dokumen permanen', 'permanently delete document');
                return;
              }
              pushToast(settings.language === 'id' ? 'Dihapus permanen.' : 'Deleted permanently.');
            }}
            onEmptyTrash={async () => {
              try {
                await emptyTrashDocuments();
                await reloadVault();
              } catch {
                storageErrorToast('mengosongkan sampah', 'empty trash');
                return;
              }
              pushToast(settings.language === 'id' ? 'Sampah dikosongkan.' : 'Trash emptied.');
            }}
            onLaunchTool={(t) => handleLaunchTool(t)}
            onOpenScanner={handleOpenScanner}
          />
        )}

        {activeTab === 'tools' && (
          <ToolsView
            language={settings.language}
            onOpenScanner={handleOpenScanner}
            onLaunchTool={(t) => handleLaunchTool(t)}
          />
        )}

        {activeTab === 'account' && (
          <AccountView
            account={account}
            settings={settings}
            docCount={documents.length}
            onUpdateAccount={handleUpdateAccount}
            onUpdateSettings={handleUpdateSettings}
            onVaultCleared={reloadVault}
            onOpenLanding={() => navigateLanding(true)}
            onToast={(m) => pushToast(m, 'success')}
          />
        )}
      </main>

      {/* Mobile Floating Scan Button */}
      {activeTab !== 'account' && (
        <button
          type="button"
          onClick={() => handleOpenScanner('document')}
          className="no-print lg:hidden fixed bottom-[calc(4.5rem+var(--sab))] right-4 z-30 h-13 w-13 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] border border-zinc-300 dark:border-[#1d1d1d] shadow-lg flex items-center justify-center active:scale-95 transition-transform"
          aria-label={settings.language === 'id' ? 'Pindai Dokumen' : 'Scan Document'}
        >
          <Camera className="w-5 h-5" />
        </button>
      )}

      {/* Mobile Fixed 4-Tab Bottom Navigation Bar (56px height) */}
      <nav className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-40 min-h-14 pb-[var(--sab)] bg-white/95 dark:bg-[#000000]/95 backdrop-blur-md border-t border-zinc-200 dark:border-[#1d1d1d] grid grid-cols-4 items-center">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`h-full flex flex-col items-center justify-center gap-0.5 transition-colors ${
                active
                  ? 'text-[#0369a1] dark:text-[#a3cfff] font-medium'
                  : 'text-zinc-500 dark:text-[#d6d6d5]'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[10px] tracking-tight whitespace-nowrap">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Modals & Workspaces (lazy chunks; Suspense fallback null = brief
          blank while the local chunk parses, invisible in practice) */}
      <React.Suspense fallback={null}>
      <GlobalSearchModal
        key={searchOpen ? 'search-open' : 'search-closed'}
        isOpen={searchOpen}
        onClose={() => setSearchOpen(false)}
        language={settings.language}
        documents={documents}
        folders={folders}
        onOpenScanner={() => handleOpenScanner('document')}
        onOpenDocument={handleOpenDocument}
        onSelectFolder={(fid) => {
          setActiveFolderId(fid);
          setActiveTab('files');
        }}
        onLaunchTool={(tid) => {
          const modeMap: Partial<Record<ToolId, ScanModeId>> = {
            scan_document: 'document',
            scan_id_card: 'id_card',
            scan_extract_text: 'extract_text',
            scan_pas_foto: 'pas_foto',
            scan_rumus: 'rumus',
            scan_translate: 'translate',
            scan_buku: 'buku',
            scan_slide: 'slide',
            scan_papan_tulis: 'papan_tulis',
            scan_stempel_waktu: 'stempel_waktu',
          };
          if (modeMap[tid]) {
            handleOpenScanner(modeMap[tid]!);
          } else {
            handleLaunchTool(tid);
          }
        }}
      />

      <ScannerStudioModal
        key={scannerOpen ? `scanner-open-${scannerMode}` : 'scanner-closed'}
        isOpen={scannerOpen}
        initialMode={scannerMode}
        language={settings.language}
        settings={settings}
        activeFolderId={activeFolderId}
        onUpdateSettings={handleUpdateSettings}
        onClose={() => setScannerOpen(false)}
        onSaveDocument={handleSaveDocument}
        onToast={(m) => pushToast(m, 'success')}
      />

      <DocumentViewerModal
        key={viewerDoc?.id ?? 'viewer-closed'}
        doc={viewerDoc}
        folders={folders}
        language={settings.language}
        defaultPaperSize={settings.defaultPaperSize}
        onClose={() => setViewerDoc(null)}
        onUpdateDoc={handleUpdateDocument}
        onDeleteDoc={handleSoftDeleteDocument}
        onLaunchToolWithDoc={(tid, doc) => {
          setViewerDoc(null);
          handleLaunchTool(tid, doc);
        }}
        onToast={(m) => pushToast(m, 'success')}
      />

      <ToolWorkspaceModal
        key={`tools-${activeToolId ?? 'closed'}-${toolDoc?.id ?? 'none'}`}
        toolId={activeToolId}
        initialDoc={toolDoc}
        documents={documents}
        signatures={signatures}
        language={settings.language}
        defaultPaperSize={settings.defaultPaperSize}
        activeFolderId={activeFolderId}
        onClose={() => {
          setActiveToolId(null);
          setToolDoc(null);
        }}
        onSaveDocument={handleSaveDocument}
        onUpdateDocument={handleUpdateDocument}
        onSaveSignature={async (sig) => {
          try {
            await saveSignature(sig);
            await reloadVault();
          } catch (err) {
            storageErrorToast('menyimpan tanda tangan', 'save signature');
            throw err;
          }
        }}
        onDeleteSignature={async (id) => {
          try {
            await deleteSignature(id);
            await reloadVault();
          } catch (err) {
            storageErrorToast('menghapus tanda tangan', 'delete signature');
            throw err;
          }
        }}
        onToast={(m) => pushToast(m, 'success')}
      />
      </React.Suspense>

      <OfflineIndicator language={settings.language} />

      {/* Toast Stack */}
      <div
        className="no-print fixed top-16 right-4 z-50 space-y-2 pointer-events-none"
        role="status"
        aria-live="polite"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`border px-4 py-2 text-xs font-medium shadow-lg max-w-xs ${
              t.tone === 'error'
                ? 'border-red-900 bg-[#b91c1c] text-white'
                : t.tone === 'warning'
                  ? 'border-amber-700 bg-[#b45309] text-white'
                  : 'border-zinc-200 dark:border-[#1d1d1d] bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404]'
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
