import type {
  AccountState,
  AppSettings,
  DocumentItem,
  FolderItem,
  SignatureAsset,
} from '../types/app';
import { estimateDataUrlBytes, generateSampleCanvasImage, makeThumbnail300 } from '../services/imageEngine';

const DB_NAME = 'camscan_foss_db';
const DB_VERSION = 1;

const STORES = {
  folders: 'folders',
  documents: 'documents',
  signatures: 'signatures',
  cache: 'cache',
  meta: 'meta',
} as const;

export const DEFAULT_SETTINGS: AppSettings = {
  language: 'en',
  theme: 'dark',
  defaultPaperSize: 'A4',
  scanQuality: 'balanced',
  defaultFilter: 'magic',
  scanPageMode: 'single',
  scanOrientation: 'auto',
  showGridKisi: true,
  shutterSoundSuara: true,
  showLevelUkurRata: true,
  timerSeconds: 0,
  autoCaptureSteady: false,
  autoCrop: true,
  autoCopyOcr: false,
  wifiOnlySync: true,
  autoSync: false,
  appLockEnabled: false,
  appPin: '1234',
  buildFlavor: 'foss',
  notificationsEnabled: true,
  remindersEnabled: false,
  cameraPermissionGranted: false,
  storagePermissionGranted: true,
  widgetShortcuts: ['scan_document', 'scan_id_card', 'util_qr', 'edit_signature'],
};

export const DEFAULT_ACCOUNT: AccountState = {
  displayName: 'FOSS Studio User',
  email: 'local@device.offline',
  googleConnected: false,
  googleEmail: 'user@gmail.com',
  microsoftConnected: false,
  microsoftEmail: 'user@outlook.com',
  lastSyncedAt: null,
  saldo: 120,
  adFreeUntil: null,
  completedTaskIds: [],
  lastCheckinDate: null,
  eduVerified: false,
  eduEmail: '',
  ledger: [
    {
      id: 'welcome-bonus',
      actionType: 'task_reward',
      label: 'Welcome FOSS Offline Bonus',
      pointsDelta: 120,
      createdAt: Date.now() - 86400000,
    },
  ],
  feedbackLog: [],
};

const DB_OPEN_TIMEOUT_MS = 8000;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('IndexedDB open timed out (blocked by another tab?)'));
      }
    }, DB_OPEN_TIMEOUT_MS);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.folders)) db.createObjectStore(STORES.folders, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.documents)) db.createObjectStore(STORES.documents, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.signatures)) db.createObjectStore(STORES.signatures, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.cache)) db.createObjectStore(STORES.cache, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.meta)) db.createObjectStore(STORES.meta, { keyPath: 'key' });
    };
    req.onblocked = () => {
      // Another tab holds an older connection open. Keep waiting — the
      // timeout above bounds the hang so boot can fall back to defaults.
    };
    req.onsuccess = () => {
      if (settled) {
        // Timed out already: close the late connection instead of leaking.
        try {
          req.result.close();
        } catch {
          /* noop */
        }
        return;
      }
      settled = true;
      clearTimeout(timer);
      const db = req.result;
      // Never let a leaked connection block a future schema upgrade.
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          /* noop */
        }
      };
      resolve(db);
    };
    req.onerror = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(req.error);
      }
    };
  });
}

function closeDb(db: IDBDatabase): void {
  try {
    db.close();
  } catch {
    /* noop */
  }
}

async function getAllFromStore<T>(storeName: string): Promise<T[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => {
      const result = (req.result as T[]) || [];
      closeDb(db);
      resolve(result);
    };
    req.onerror = () => {
      closeDb(db);
      reject(req.error);
    };
  });
}

async function getOneFromStore<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => {
      const result = req.result as T | undefined;
      closeDb(db);
      resolve(result);
    };
    req.onerror = () => {
      closeDb(db);
      reject(req.error);
    };
  });
}

async function putInStore<T>(storeName: string, value: T): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => {
      closeDb(db);
      resolve();
    };
    tx.onerror = () => {
      closeDb(db);
      reject(tx.error);
    };
    tx.onabort = () => {
      closeDb(db);
      reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    };
  });
}

async function deleteFromStore(storeName: string, key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => {
      closeDb(db);
      resolve();
    };
    tx.onerror = () => {
      closeDb(db);
      reject(tx.error);
    };
    tx.onabort = () => {
      closeDb(db);
      reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    };
  });
}

async function clearStore(storeName: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => {
      closeDb(db);
      resolve();
    };
    tx.onerror = () => {
      closeDb(db);
      reject(tx.error);
    };
    tx.onabort = () => {
      closeDb(db);
      reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    };
  });
}

export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  let db: IDBDatabase;
  try {
    db = await openDb();
  } catch {
    return fallback;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORES.meta, 'readonly');
      const req = tx.objectStore(STORES.meta).get(key);
      req.onsuccess = () => {
        const row = req.result as { key: string; value: T } | undefined;
        closeDb(db);
        resolve(row && row.value !== undefined ? row.value : fallback);
      };
      req.onerror = () => {
        closeDb(db);
        resolve(fallback);
      };
    } catch {
      closeDb(db);
      resolve(fallback);
    }
  });
}

export async function setMeta<T>(key: string, value: T): Promise<void> {
  await putInStore(STORES.meta, { key, value });
}

export async function loadFolders(): Promise<FolderItem[]> {
  return getAllFromStore<FolderItem>(STORES.folders);
}
export async function saveFolder(folder: FolderItem): Promise<void> {
  return putInStore(STORES.folders, folder);
}
export async function deleteFolder(id: string): Promise<void> {
  return deleteFromStore(STORES.folders, id);
}

export async function loadAllDocumentsRaw(): Promise<DocumentItem[]> {
  const docs = await getAllFromStore<DocumentItem>(STORES.documents);
  return docs.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
}

export async function loadDocuments(): Promise<DocumentItem[]> {
  const docs = await loadAllDocumentsRaw();
  return docs.filter((d) => !d.deletedAt);
}

export async function loadTrashDocuments(): Promise<DocumentItem[]> {
  const docs = await loadAllDocumentsRaw();
  return docs.filter((d) => !!d.deletedAt).sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
}

export async function saveDocument(doc: DocumentItem): Promise<void> {
  return putInStore(STORES.documents, doc);
}

export async function softDeleteDocument(id: string): Promise<void> {
  const doc = await getOneFromStore<DocumentItem>(STORES.documents, id);
  if (!doc) return;
  await putInStore(STORES.documents, { ...doc, deletedAt: Date.now() });
}

export async function restoreDocument(id: string): Promise<void> {
  const doc = await getOneFromStore<DocumentItem>(STORES.documents, id);
  if (!doc) return;
  await putInStore(STORES.documents, { ...doc, deletedAt: null, lastOpenedAt: Date.now() });
}

export async function deleteDocument(id: string): Promise<void> {
  return deleteFromStore(STORES.documents, id);
}

export async function emptyTrashDocuments(): Promise<void> {
  const trashed = await loadTrashDocuments();
  await Promise.all(trashed.map((d) => deleteFromStore(STORES.documents, d.id)));
}

export async function loadSignatures(): Promise<SignatureAsset[]> {
  const rows = await getAllFromStore<SignatureAsset>(STORES.signatures);
  // Drop corrupt/legacy rows instead of letting them crash stats/render.
  return rows.filter(
    (s) => !!s && typeof s.id === 'string' && typeof s.dataUrl === 'string' && typeof s.label === 'string'
  );
}
export async function saveSignature(sig: SignatureAsset): Promise<void> {
  return putInStore(STORES.signatures, sig);
}
export async function deleteSignature(id: string): Promise<void> {
  return deleteFromStore(STORES.signatures, id);
}

export async function writeTempCacheEntry(id: string, payload: string): Promise<void> {
  await putInStore(STORES.cache, { id, payload, createdAt: Date.now() });
}

export async function getStorageStats(): Promise<{ vaultBytes: number; cacheBytes: number; docCount: number }> {
  const [docs, sigs, cacheRows] = await Promise.all([
    getAllFromStore<DocumentItem>(STORES.documents),
    getAllFromStore<SignatureAsset>(STORES.signatures),
    getAllFromStore<{ id: string; payload: string }>(STORES.cache),
  ]);
  const vaultBytes =
    docs.reduce((acc, d) => acc + (d.sizeBytes || 0), 0) +
    sigs.reduce((acc, s) => acc + estimateDataUrlBytes(s.dataUrl), 0);
  const cacheBytes = cacheRows.reduce((acc, c) => acc + (c.payload?.length || 0), 0);
  return { vaultBytes, cacheBytes, docCount: docs.filter((d) => !d.deletedAt).length };
}

export async function clearCacheOnly(): Promise<void> {
  await clearStore(STORES.cache);
}

export async function clearAllVaultData(): Promise<void> {
  await Promise.all([
    clearStore(STORES.documents),
    clearStore(STORES.folders),
    clearStore(STORES.signatures),
    clearStore(STORES.cache),
  ]);
}

export async function seedInitialWorkspaceIfEmpty(): Promise<boolean> {
  const alreadySeeded = await getMeta<boolean>('seeded_v1', false);
  const existingDocs = await loadAllDocumentsRaw();
  if (alreadySeeded || existingDocs.length > 0) return false;

  const now = Date.now();
  const f1: FolderItem = { id: 'fld-personal', name: 'ID & Administration', color: '#a3cfff', createdAt: now - 7200000 };
  const f2: FolderItem = { id: 'fld-study', name: 'Campus & Notes', color: '#e5e5e4', createdAt: now - 5400000 };
  const f3: FolderItem = { id: 'fld-finance', name: 'Receipts & Tax', color: '#a1a1aa', createdAt: now - 3600000 };

  await Promise.all([saveFolder(f1), saveFolder(f2), saveFolder(f3)]);

  const imgKtp = generateSampleCanvasImage(
    'KARTU TANDA PENDUDUK',
    'REPUBLIK INDONESIA',
    ['NIK  : 3174012405980001', 'Nama : AHMAD FAUZI', 'Alamat: JL. MERDEKA NO. 12', 'Berlaku Hingga: SEUMUR HIDUP'],
    'ktp'
  );
  const imgNotes = generateSampleCanvasImage(
    'Calculus & Linear Algebra Notes',
    'Lecture 04 · Offline Rumus Practice',
    [
      '1. Solve linear system: 3x + 12 = 27',
      '2. Matrix determinant & eigenvalue review',
      '3. F4 / Folio submission due Friday 14:00',
      '4. Scan signed laboratory clearance sheet',
    ],
    'whiteboard'
  );
  const imgReceipt = generateSampleCanvasImage(
    'KWITANSI PEMBAYARAN #INV-2026',
    'Koperasi Kampus Nusantara',
    [
      'Item 01: Buku Panduan FOSS     Rp 45.000',
      'Item 02: Cetak Pas Foto 3x4    Rp 15.000',
      'Item 03: Jilid Dokumen F4      Rp 12.000',
      '---------------------------------------',
      'Total Bayar                    Rp 72.000',
    ],
    'receipt'
  );

  const [t1, t2, t3] = await Promise.all([
    makeThumbnail300(imgKtp),
    makeThumbnail300(imgNotes),
    makeThumbnail300(imgReceipt),
  ]);

  const docs: DocumentItem[] = [
    {
      id: 'doc-sample-ktp',
      folderId: f1.id,
      title: 'KTP_Ahmad_Fauzi_2in1',
      kind: 'scan',
      scanMode: 'id_card',
      orientation: 'horizontal',
      pageCount: 1,
      sizeBytes: estimateDataUrlBytes(imgKtp),
      thumbDataUrl: t1.thumbUrl,
      pages: [
        {
          id: 'pg-1',
          pageIndex: 0,
          imageDataUrl: imgKtp,
          ocrText: 'Kartu Tanda Penduduk NIK 3174012405980001 Ahmad Fauzi Jakarta',
          width: t1.width,
          height: t1.height,
        },
      ],
      isLocked: false,
      starred: true,
      deletedAt: null,
      lastOpenedAt: now - 300000,
      createdAt: now - 3600000,
    },
    {
      id: 'doc-sample-notes',
      folderId: f2.id,
      title: 'Calculus_Whiteboard_Notes',
      kind: 'scan',
      scanMode: 'papan_tulis',
      orientation: 'vertical',
      pageCount: 1,
      sizeBytes: estimateDataUrlBytes(imgNotes),
      thumbDataUrl: t2.thumbUrl,
      pages: [
        {
          id: 'pg-2',
          pageIndex: 0,
          imageDataUrl: imgNotes,
          ocrText: 'Calculus Linear Algebra 3x + 12 = 27 F4 Folio submission',
          width: t2.width,
          height: t2.height,
        },
      ],
      isLocked: false,
      starred: false,
      deletedAt: null,
      lastOpenedAt: now - 1800000,
      createdAt: now - 7200000,
    },
    {
      id: 'doc-sample-receipt',
      folderId: f3.id,
      title: 'Kwitansi_Koperasi_2026',
      kind: 'doc',
      scanMode: 'extract_text',
      orientation: 'vertical',
      pageCount: 1,
      sizeBytes: estimateDataUrlBytes(imgReceipt),
      thumbDataUrl: t3.thumbUrl,
      pages: [
        {
          id: 'pg-3',
          pageIndex: 0,
          imageDataUrl: imgReceipt,
          ocrText: 'Kwitansi Pembayaran Koperasi Kampus Total Bayar Rp 72.000 Pas Foto F4',
          width: t3.width,
          height: t3.height,
        },
      ],
      isLocked: false,
      starred: false,
      deletedAt: null,
      lastOpenedAt: now - 4200000,
      createdAt: now - 10800000,
    },
  ];

  await Promise.all(docs.map(saveDocument));
  await writeTempCacheEntry('preview-buffer-init', 'cached_render_buffer_ready');
  await setMeta('seeded_v1', true);
  return true;
}
