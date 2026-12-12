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
import { DocumentViewerModal } from './components/DocumentViewerModal';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { ScannerStudioModal } from './components/ScannerStudioModal';
import { ToolWorkspaceModal } from './components/ToolWorkspaceModal';
import {
  DEFAULT_ACCOUNT,
  DEFAULT_SETTINGS,
  deleteDocument,
  deleteFolder,
  emptyTrashDocuments,
  getMeta,
  loadDocuments,
  loadFolders,
  loadSignatures,
  loadTrashDocuments,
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
import { LandingPage } from './views/LandingPage';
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

  const pushToast = useCallback((text: string, tone: ToastMessage['tone'] = 'info') => {
    const id = `t-${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev.slice(-2), { id, text, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2800);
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
    const [docs, trashed, flds, sigs] = await Promise.all([
      loadDocuments(),
      loadTrashDocuments(),
      loadFolders(),
      loadSignatures(),
    ]);
    setDocuments(docs);
    setTrashDocuments(trashed);
    setFolders(flds);
    setSignatures(sigs);
  }, []);

  useEffect(() => {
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
        if (!Array.isArray(s.widgetShortcuts)) s.widgetShortcuts = [...DEFAULT_SETTINGS.widgetShortcuts];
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
        setSettings(s);
        setAccount(a);
        setUnlocked(!s.appLockEnabled);
        await seedInitialWorkspaceIfEmpty();
        await reloadVault();
      } catch {
        // Storage unavailable/corrupt must never strand the user on the
        // splash screen: fall through with in-memory defaults.
        setSettings(DEFAULT_SETTINGS);
        setAccount(DEFAULT_ACCOUNT);
        setUnlocked(true);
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
      pushToast('Failed to save settings (storage unavailable).', 'error');
    }
  };

  const handleUpdateAccount = async (next: AccountState) => {
    setAccount(next);
    try {
      await setMeta('account', next);
    } catch {
      pushToast('Failed to save account (storage unavailable).', 'error');
    }
  };

  const handleSaveDocument = async (doc: DocumentItem) => {
    await saveDocument(doc);
    await reloadVault();
  };

  const handleUpdateDocument = async (doc: DocumentItem) => {
    await saveDocument(doc);
    if (viewerDoc?.id === doc.id) {
      setViewerDoc(doc);
    }
    await reloadVault();
  };

  const handleSoftDeleteDocument = async (docId: string) => {
    await softDeleteDocument(docId);
    if (viewerDoc?.id === docId) setViewerDoc(null);
    await reloadVault();
    pushToast(settings.language === 'id' ? 'Dipindahkan ke Sampah.' : 'Moved to Trash.');
  };

  const handleOpenDocument = async (doc: DocumentItem) => {
    const updated = { ...doc, lastOpenedAt: Date.now() };
    await saveDocument(updated);
    setViewerDoc(updated);
    reloadVault();
  };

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
            className="lg:hidden min-h-[36px] px-3 rounded-full border border-zinc-200 dark:border-[#1d1d1d] text-[11px] font-medium text-zinc-700 dark:text-[#e5e5e4] whitespace-nowrap"
          >
            Info
          </button>
          {activeTab !== 'home' && (
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-zinc-600 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#0b0b0b]"
              aria-label="Global Search"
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
            className="min-h-[36px] px-3 rounded-full border border-zinc-200 dark:border-[#1d1d1d] text-xs font-mono font-medium text-zinc-800 dark:text-[#f9f8f9] hover:bg-zinc-100 dark:hover:bg-[#0b0b0b] whitespace-nowrap"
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
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-zinc-600 dark:text-[#d6d6d5] hover:bg-zinc-100 dark:hover:bg-[#0b0b0b]"
            aria-label="Toggle Theme"
          >
            {settings.theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-5xl mx-auto p-4 sm:p-6">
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
              await saveFolder({
                id: `fld-${Date.now()}`,
                name,
                color: '#a3cfff',
                createdAt: Date.now(),
              });
              await reloadVault();
              pushToast(settings.language === 'id' ? `Folder "${name}" dibuat.` : `Folder "${name}" created.`);
            }}
            onDeleteFolder={async (id) => {
              await deleteFolder(id);
              if (activeFolderId === id) setActiveFolderId(null);
              await reloadVault();
            }}
            onOpenDocument={handleOpenDocument}
            onToggleStar={(doc) => handleUpdateDocument({ ...doc, starred: !doc.starred })}
            onDeleteDocument={handleSoftDeleteDocument}
            onRestoreDocument={async (id) => {
              await restoreDocument(id);
              await reloadVault();
              pushToast(settings.language === 'id' ? 'Dokumen dipulihkan.' : 'Document restored.');
            }}
            onPermanentDeleteDocument={async (id) => {
              await deleteDocument(id);
              await reloadVault();
              pushToast(settings.language === 'id' ? 'Dihapus permanen.' : 'Deleted permanently.');
            }}
            onEmptyTrash={async () => {
              await emptyTrashDocuments();
              await reloadVault();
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
          className="no-print lg:hidden fixed bottom-20 right-4 z-30 h-13 w-13 rounded-full bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] border border-zinc-300 dark:border-[#1d1d1d] shadow-lg flex items-center justify-center active:scale-95 transition-transform"
          aria-label="Scan Document"
        >
          <Camera className="w-5 h-5" />
        </button>
      )}

      {/* Mobile Fixed 4-Tab Bottom Navigation Bar (56px height) */}
      <nav className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-40 h-14 bg-white/95 dark:bg-[#000000]/95 backdrop-blur-md border-t border-zinc-200 dark:border-[#1d1d1d] grid grid-cols-4 items-center">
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

      {/* Modals & Workspaces */}
      <GlobalSearchModal
        key={searchOpen ? 'search-open' : 'search-closed'}
        isOpen={searchOpen}
        onClose={() => setSearchOpen(false)}
        language={settings.language}
        documents={documents}
        folders={folders}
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
        onClose={() => setActiveToolId(null)}
        onSaveDocument={handleSaveDocument}
        onUpdateDocument={handleUpdateDocument}
        onSaveSignature={async (sig) => {
          await saveSignature(sig);
          await reloadVault();
        }}
        onDeleteSignature={async (id) => {
          await deleteSignature(id);
          await reloadVault();
        }}
        onToast={(m) => pushToast(m, 'success')}
      />

      <OfflineIndicator language={settings.language} />

      {/* Toast Stack */}
      <div className="no-print fixed top-16 right-4 z-50 space-y-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="border border-zinc-200 dark:border-[#1d1d1d] bg-[#040404] dark:bg-[#ededed] text-[#f9f8f9] dark:text-[#040404] px-4 py-2 text-xs font-medium shadow-lg"
          >
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
