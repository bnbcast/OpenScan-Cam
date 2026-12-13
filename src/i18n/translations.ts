import type { Language, ScanModeId, ToolId } from '../types/app';

export interface ToolMeta {
  id: ToolId;
  category: 'scan' | 'import' | 'edit' | 'convert' | 'utilities';
  label: Record<Language, string>;
  desc: Record<Language, string>;
  scanMode?: ScanModeId;
}

export const TOOL_CATALOG: ToolMeta[] = [
  // Scan
  {
    id: 'scan_document',
    category: 'scan',
    scanMode: 'document',
    label: { en: 'Document Scan', id: 'Pindai Dokumen' },
    desc: { en: 'Single or multi-page with 4-corner warp', id: '1 atau multi-halaman dengan potong 4 sudut' },
  },
  {
    id: 'scan_id_card',
    category: 'scan',
    scanMode: 'id_card',
    label: { en: 'ID Card (2-in-1)', id: 'Kartu ID / KTP' },
    desc: { en: 'Front & back stacked on 1 A4/F4 page', id: 'Depan & belakang rapi di 1 halaman A4/F4' },
  },
  {
    id: 'scan_extract_text',
    category: 'scan',
    scanMode: 'extract_text',
    label: { en: 'Extract Text', id: 'Ekstrak Teks' },
    desc: { en: 'Offline line metrics & searchable text index', id: 'Metrik baris offline & indeks teks yang bisa dicari' },
  },
  {
    id: 'scan_pas_foto',
    category: 'scan',
    scanMode: 'pas_foto',
    label: { en: 'Pas Foto Studio', id: 'Pas Foto' },
    desc: { en: 'Red/Blue/White backdrop + 2x3, 3x4, 4x6', id: 'Latar Merah/Biru/Putih + cetak 2x3, 3x4, 4x6' },
  },
  {
    id: 'scan_rumus',
    category: 'scan',
    scanMode: 'rumus',
    label: { en: 'Formula Solver', id: 'Rumus Matematika' },
    desc: { en: 'Offline algebra & arithmetic solver', id: 'Hitung aljabar & aritmatika offline' },
  },
  {
    id: 'scan_translate',
    category: 'scan',
    scanMode: 'translate',
    label: { en: 'Photo Translation', id: 'Penerjemahan Foto' },
    desc: { en: 'Offline EN <-> ID phrase translator', id: 'Terjemahan foto EN <-> ID offline' },
  },
  {
    id: 'scan_buku',
    category: 'scan',
    scanMode: 'buku',
    label: { en: 'Book Mode', id: 'Mode Buku' },
    desc: { en: 'Split 2-page spread down the spine', id: 'Belah 2 halaman buku otomatis di tengah' },
  },
  {
    id: 'scan_slide',
    category: 'scan',
    scanMode: 'slide',
    label: { en: 'Slide Capture', id: 'Pindai Slide' },
    desc: { en: '16:9 screen glare & color boost', id: 'Kurangi silau layar presentasi 16:9' },
  },
  {
    id: 'scan_papan_tulis',
    category: 'scan',
    scanMode: 'papan_tulis',
    label: { en: 'Whiteboard', id: 'Papan Tulis' },
    desc: { en: 'Whiten board & sharpen marker ink', id: 'Putihkan papan & pertegas tinta spidol' },
  },
  {
    id: 'scan_stempel_waktu',
    category: 'scan',
    scanMode: 'stempel_waktu',
    label: { en: 'Timestamp Cam', id: 'Stempel Waktu' },
    desc: { en: 'Burn date, time & city tag onto photo', id: 'Tempel tanggal, jam & lokasi ke foto' },
  },
  // Import
  {
    id: 'import_image',
    category: 'import',
    label: { en: 'Import Image', id: 'Impor Gambar' },
    desc: { en: 'Multi-select JPG, PNG, WebP to Vault', id: 'Pilih banyak foto ke Brankas lokal' },
  },
  {
    id: 'import_file',
    category: 'import',
    label: { en: 'Import File', id: 'Impor File' },
    desc: { en: 'Import PDF, TXT, CSV or HTML docs', id: 'Impor dokumen PDF, TXT, CSV, atau HTML' },
  },
  // Edit
  {
    id: 'edit_annotate',
    category: 'edit',
    label: { en: 'Annotate & Highlight', id: 'Anotasi & Stabilo' },
    desc: { en: 'Highlight, draw ink & pin text notes', id: 'Stabilo, coretan tinta & catatan teks' },
  },
  {
    id: 'edit_signature',
    category: 'edit',
    label: { en: 'Signature', id: 'Tanda Tangan' },
    desc: { en: 'Draw reusable transparent stamp', id: 'Gambar tanda tangan & tempel ke dokumen' },
  },
  {
    id: 'edit_watermark',
    category: 'edit',
    label: { en: 'Watermark', id: 'Tanda Air' },
    desc: { en: 'Add diagonal or tiled text watermark', id: 'Tambah teks watermark diagonal/berulang' },
  },
  {
    id: 'edit_smart_delete',
    category: 'edit',
    label: { en: 'Smart Delete', id: 'Hapus Cerdas' },
    desc: { en: 'Brush patch to heal unwanted marks', id: 'Kuas tambal latar untuk hapus noda/objek' },
  },
  {
    id: 'edit_remove_mark',
    category: 'edit',
    label: { en: 'Remove Sign / Mark', id: 'Hapus Tanda / Cap' },
    desc: { en: 'Clean faint stamps & watermarks', id: 'Bersihkan cap samar & watermark dari kertas' },
  },
  {
    id: 'edit_restore_pic',
    category: 'edit',
    label: { en: 'Restore Pic', id: 'Pulihkan Foto' },
    desc: { en: 'Sharpen, auto-levels & shadow lift', id: 'Pertajam, perbaiki kontras & angkat bayangan' },
  },
  {
    id: 'edit_merge',
    category: 'edit',
    label: { en: 'Merge File', id: 'Gabung File PDF' },
    desc: { en: 'Combine multiple PDFs or scans', id: 'Gabungkan beberapa PDF atau pindaian' },
  },
  {
    id: 'edit_split',
    category: 'edit',
    label: { en: 'Split File PDF', id: 'Pisah File PDF' },
    desc: { en: 'Extract page ranges or burst pages', id: 'Ekstrak rentang halaman atau pecah PDF' },
  },
  {
    id: 'edit_sort',
    category: 'edit',
    label: { en: 'Sort Pages', id: 'Urutkan Halaman' },
    desc: { en: 'Reorder, rotate or remove pages', id: 'Susun ulang, putar, atau hapus halaman' },
  },
  {
    id: 'edit_lock',
    category: 'edit',
    label: { en: 'Lock PDF / Vault', id: 'Kunci Dokumen' },
    desc: { en: 'Protect file with PIN & PDF metadata', id: 'Lindungi dokumen dengan PIN & kunci PDF' },
  },
  {
    id: 'edit_compress',
    category: 'edit',
    label: { en: 'Compress', id: 'Kompres Ukuran' },
    desc: { en: 'Shrink file size with live KB preview', id: 'Perkecil ukuran KB/MB dengan pratinjau langsung' },
  },
  // Convert
  {
    id: 'convert_word',
    category: 'convert',
    label: { en: 'To Docs / Word', id: 'Ke Docs / Word' },
    desc: { en: 'Export structured .rtf / .doc file', id: 'Ekspor ke dokumen .rtf kompatibel Word' },
  },
  {
    id: 'convert_excel',
    category: 'convert',
    label: { en: 'To Excel', id: 'Ke Excel (.csv)' },
    desc: { en: 'Export extracted lines as .csv sheet', id: 'Ekspor baris teks/tabel ke spreadsheet .csv' },
  },
  {
    id: 'convert_ppt',
    category: 'convert',
    label: { en: 'To PPT Slides', id: 'Ke Presentasi' },
    desc: { en: 'Export standalone HTML slide deck', id: 'Ekspor halaman jadi dek presentasi HTML' },
  },
  {
    id: 'convert_image',
    category: 'convert',
    label: { en: 'To JPG / PNG', id: 'Ke JPG / PNG' },
    desc: { en: 'Save pages as crisp image files', id: 'Simpan halaman sebagai gambar JPG/PNG' },
  },
  {
    id: 'convert_long_image',
    category: 'convert',
    label: { en: 'Long Image', id: 'Gambar Panjang' },
    desc: { en: 'Vertical stitch with low-RAM cap', id: 'Gabung vertikal aman untuk RAM 2–3 GB' },
  },
  // Utilities
  {
    id: 'util_countcam',
    category: 'utilities',
    label: { en: 'CountCam', id: 'CountCam Hitung' },
    desc: { en: 'Auto-detect & tap-count items in photo', id: 'Deteksi & hitung jumlah benda di foto' },
  },
  {
    id: 'util_print',
    category: 'utilities',
    label: { en: 'Print', id: 'Cetak Dokumen' },
    desc: { en: 'Formatted A4 / F4 / Letter print sheet', id: 'Tata letak cetak A4 / F4 / Letter rapi' },
  },
  {
    id: 'util_qr',
    category: 'utilities',
    label: { en: 'QR Scan & Maker', id: 'Pindai & Buat QR' },
    desc: { en: 'Offline camera/image QR decoder', id: 'Baca QR kamera/galeri & buat QR offline' },
  },
];

export const UI_TEXT = {
  tabs: {
    home: { en: 'Studio', id: 'Studio' },
    files: { en: 'Files', id: 'File' },
    tools: { en: 'Tools', id: 'Alat' },
    account: { en: 'Account', id: 'Akun' },
  },
  home: {
    searchPlaceholder: { en: 'Search files, OCR text, folders, tools...', id: 'Cari file, teks OCR, folder, alat...' },
    quickActions: { en: 'Studio Actions', id: 'Aksi Studio' },
    recentFiles: { en: 'Recent Captures', id: 'Pindaian Terbaru' },
    seeAll: { en: 'See All', id: 'Lihat Semua' },
    scanNow: { en: 'Scan Document', id: 'Pindai Dokumen' },
    pdfTools: { en: 'PDF Merge', id: 'Gabung PDF' },
    importImg: { en: 'Import', id: 'Impor' },
    idCard: { en: 'ID Card', id: 'Kartu ID' },
    signature: { en: 'Signature', id: 'Tanda Tangan' },
    qrCode: { en: 'Scan QR', id: 'Pindai QR' },
    allTools: { en: 'All Tools', id: 'Semua Alat' },
    emptyRecent: { en: 'No documents yet. Tap Scan or Import to begin.', id: 'Belum ada dokumen. Ketuk Pindai atau Impor.' },
    offlineReady: { en: 'Offline Vault', id: 'Brankas Offline' },
  },
  files: {
    title: { en: 'Files & Trash', id: 'File & Sampah' },
    newFolder: { en: '+ Folder', id: '+ Folder' },
    importBtn: { en: 'Import', id: 'Impor' },
    allFolders: { en: 'All Files', id: 'Semua File' },
    recentOpened: { en: 'Recently Opened', id: 'Baru Dibuka' },
    sortRecent: { en: 'Recent', id: 'Terbaru' },
    sortName: { en: 'Name', id: 'Nama' },
    sortSize: { en: 'Size', id: 'Ukuran' },
    emptyFolder: { en: 'No documents here.', id: 'Belum ada dokumen di sini.' },
    trashBin: { en: 'Trash', id: 'Sampah' },
  },
  tools: {
    title: { en: 'Studio Toolkit', id: 'Alat Studio' },
    searchTools: { en: 'Filter 31 offline tools...', id: 'Cari 31 alat offline...' },
    categories: {
      scan: { en: 'Scan Modes', id: 'Mode Pindai' },
      import: { en: 'Import', id: 'Impor' },
      edit: { en: 'Edit, Annotate & PDF', id: 'Edit, Anotasi & PDF' },
      convert: { en: 'Convert & Export', id: 'Konversi & Ekspor' },
      utilities: { en: 'Utilities', id: 'Utilitas' },
    },
  },
  account: {
    title: { en: 'Account & Preferences', id: 'Akun & Preferensi' },
    cloudSync: { en: 'Cloud Sync (Simulated)', id: 'Sinkronisasi Cloud (Simulasi)' },
    saldoCard: { en: 'Points & Education', id: 'Poin & Edukasi' },
    settingsCard: { en: 'Camera, Paper & Security', id: 'Kamera, Kertas & Keamanan' },
    supportCard: { en: 'Recommendations, Help & Feedback', id: 'Rekomendasi, Bantuan & Saran' },
  },
} as const;
