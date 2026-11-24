export type TabId = 'home' | 'files' | 'tools' | 'account';
export type Language = 'en' | 'id';
export type ThemeMode = 'light' | 'dark';
export type PaperSize = 'A4' | 'F4' | 'Letter';
export type ScanQuality = 'eco' | 'balanced' | 'hd';
export type BuildFlavor = 'foss' | 'play';
export type FilterPreset = 'original' | 'magic' | 'whiteboard' | 'grayscale' | 'bw_ink';
export type ScanPageMode = 'single' | 'multi';
export type ScanOrientation = 'auto' | 'horizontal' | 'vertical';

export type ScanModeId =
  | 'document'
  | 'id_card'
  | 'extract_text'
  | 'pas_foto'
  | 'rumus'
  | 'translate'
  | 'buku'
  | 'slide'
  | 'papan_tulis'
  | 'stempel_waktu';

export type ToolId =
  | 'scan_document'
  | 'scan_id_card'
  | 'scan_extract_text'
  | 'scan_pas_foto'
  | 'scan_rumus'
  | 'scan_translate'
  | 'scan_buku'
  | 'scan_slide'
  | 'scan_papan_tulis'
  | 'scan_stempel_waktu'
  | 'import_image'
  | 'import_file'
  | 'convert_word'
  | 'convert_excel'
  | 'convert_ppt'
  | 'convert_image'
  | 'convert_long_image'
  | 'edit_signature'
  | 'edit_watermark'
  | 'edit_annotate'
  | 'edit_smart_delete'
  | 'edit_remove_mark'
  | 'edit_restore_pic'
  | 'edit_merge'
  | 'edit_split'
  | 'edit_sort'
  | 'edit_lock'
  | 'edit_compress'
  | 'util_countcam'
  | 'util_print'
  | 'util_qr';

export interface FolderItem {
  id: string;
  name: string;
  color: string;
  createdAt: number;
}

export interface AnnotationItem {
  id: string;
  kind: 'highlighter' | 'pen' | 'note';
  color: string;
  points?: Array<{ x: number; y: number }>;
  text?: string;
  x?: number;
  y?: number;
}

export interface DocumentPage {
  id: string;
  pageIndex: number;
  imageDataUrl: string;
  ocrText: string;
  width: number;
  height: number;
  annotations?: AnnotationItem[];
}

export type DocumentKind = 'scan' | 'pdf' | 'image' | 'doc' | 'sheet';

export interface DocumentItem {
  id: string;
  folderId: string | null;
  title: string;
  kind: DocumentKind;
  scanMode: ScanModeId | 'import' | 'merged' | 'split';
  orientation?: ScanOrientation;
  pageCount: number;
  sizeBytes: number;
  thumbDataUrl: string;
  pages: DocumentPage[];
  pdfBase64?: string;
  isLocked: boolean;
  pinCode?: string;
  starred: boolean;
  deletedAt?: number | null;
  lastOpenedAt: number;
  createdAt: number;
}

export interface SignatureAsset {
  id: string;
  label: string;
  dataUrl: string;
  createdAt: number;
}

export interface PointsLedgerEntry {
  id: string;
  actionType: 'daily_checkin' | 'task_reward' | 'redeem_adfree';
  label: string;
  pointsDelta: number;
  createdAt: number;
}

export interface FeedbackEntry {
  id: string;
  category: 'rekomendasi' | 'kritik' | 'bug';
  message: string;
  createdAt: number;
}

export interface AccountState {
  displayName: string;
  email: string;
  googleConnected: boolean;
  googleEmail: string;
  microsoftConnected: boolean;
  microsoftEmail: string;
  lastSyncedAt: number | null;
  saldo: number;
  adFreeUntil: number | null;
  completedTaskIds: string[];
  lastCheckinDate: string | null;
  eduVerified: boolean;
  eduEmail: string;
  ledger: PointsLedgerEntry[];
  feedbackLog: FeedbackEntry[];
}

export interface AppSettings {
  language: Language;
  theme: ThemeMode;
  defaultPaperSize: PaperSize;
  scanQuality: ScanQuality;
  defaultFilter: FilterPreset;
  scanPageMode: ScanPageMode;
  scanOrientation: ScanOrientation;
  showGridKisi: boolean;
  shutterSoundSuara: boolean;
  showLevelUkurRata: boolean;
  timerSeconds: 0 | 3 | 5;
  autoCaptureSteady: boolean;
  autoCrop: boolean;
  autoCopyOcr: boolean;
  exportFormat: 'pdf' | 'jpg' | 'png';
  jpegQuality: number;
  wifiOnlySync: boolean;
  autoSync: boolean;
  appLockEnabled: boolean;
  appPin: string;
  buildFlavor: BuildFlavor;
  notificationsEnabled: boolean;
  remindersEnabled: boolean;
  cameraPermissionGranted: boolean;
  storagePermissionGranted: boolean;
  widgetShortcuts: ToolId[];
}

export interface ToastMessage {
  id: string;
  text: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}
