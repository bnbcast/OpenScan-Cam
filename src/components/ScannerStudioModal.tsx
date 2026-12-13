import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns,
  Compass,
  Copy,
  CopyPlus,
  Crop,
  Download,
  Eraser,
  Eye,
  Flashlight,
  Focus,
  Grid3x3,
  ImagePlus,
  Languages,
  Layers,
  LayoutGrid,
  Magnet,
  MapPin,
  QrCode,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScanLine,
  ShieldCheck,
  Sparkles,
  SunMedium,
  SwitchCamera,
  Timer,
  Trash2,
  Volume2,
  VolumeX,
  Wand2,
  X,
  ZoomIn,
} from 'lucide-react';
import { getMeta, setMeta } from '../db/indexedDb';
import { playCountdownBeep, playShutterSound, triggerHaptic, unlockAudio } from '../services/audioShutter';
import {
  applyTimestampOverlay,
  applyWatermarkOverlay,
  AspectSnapPreset,
  autoDetectImageCorners,
  buildIdCardSheet,
  buildPasFotoSheet,
  CornerPoint,
  estimateDataUrlBytes,
  formatBytes,
  generateSampleCanvasImage,
  probeImageSize,
  makeThumbnail300,
  normalizeImageBlobToDataUrl,
  scaleAndFilterImage,
  splitBookSpread,
  splitPageGeneric,
  TimestampCorner,
  warpPerspective4Corners,
} from '../services/imageEngine';
import {
  decodeQrFromImageUrl,
  extractLocalTextMetrics,
  parseStructuredDocumentFields,
  solveMathExpression,
  translateOfflineText,
} from '../services/offlineSmartEngine';
import { visibleSourceRect, type FrameTelemetry, type TextLineBox } from '../services/scanKernels';
import { runTelemetryWorker } from '../services/scanWorkerClient';
import type {
  AppSettings,
  DocumentItem,
  FilterPreset,
  Language,
  PaperSize,
  ScanModeId,
  ScanOrientation,
  ScanPageMode,
  ScanQuality,
} from '../types/app';

const SCAN_MODES: Array<{ id: ScanModeId; en: string; idLabel: string }> = [
  { id: 'document', en: 'Document', idLabel: 'Dokumen' },
  { id: 'id_card', en: 'ID Card', idLabel: 'Kartu ID' },
  { id: 'extract_text', en: 'Extract Text', idLabel: 'Ekstrak Teks' },
  { id: 'pas_foto', en: 'Pas Foto', idLabel: 'Pas Foto' },
  { id: 'rumus', en: 'Rumus', idLabel: 'Rumus' },
  { id: 'translate', en: 'Translate', idLabel: 'Terjemahan' },
  { id: 'buku', en: 'Book', idLabel: 'Buku' },
  { id: 'slide', en: 'Slide', idLabel: 'Slide' },
  { id: 'papan_tulis', en: 'Whiteboard', idLabel: 'Papan Tulis' },
  { id: 'stempel_waktu', en: 'Timestamp', idLabel: 'Stempel Waktu' },
];

interface QueuedPage {
  id: string;
  rawUrl: string;
  rawWidth?: number;
  rawHeight?: number;
  processedUrl: string;
  filter: FilterPreset;
  removeShadows: boolean;
  autoWhiteBalance: boolean;
  deGlare: boolean;
  brightness: number;
  contrast: number;
  rotation: number;
  fineAngle: number;
  corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
  aspectSnap: AspectSnapPreset;
  warped: boolean;
  bytes: number;
  caption: string;
  lineBoxes?: TextLineBox[];
  detectedQr?: string | null;
}

interface DraftSessionPayload {
  version?: 2; // absent = legacy v1; persist effect always writes 2
  mode: ScanModeId;
  title: string;
  pageMode: ScanPageMode;
  queue: QueuedPage[];
  savedAt: number;
  // v2 extensions: sheet-mode globals needed to rebuild pages identically
  // after a crash/restore (v1 lost the ID back side and all sheet params).
  backIdRaw?: string | null;
  idPrivacyWatermark?: boolean;
  pasBg?: '#DB1514' | '#0052B4' | '#FFFFFF';
  pasSize?: '2x3' | '3x4' | '4x6' | 'mix';
  bookGutterBrighten?: boolean;
  bookRtlOrder?: boolean;
  stampCity?: string;
  stampFormat?: 'locale' | 'iso';
  stampCorner?: TimestampCorner;
  stampGps?: string;
  ocrText?: string;
  ocrStats?: string;
  lowContrastWarn?: boolean;
  showLineBoxes?: boolean;
  mathInput?: string;
  translateDir?: 'id_to_en' | 'en_to_id';
  translateSource?: string;
}

const DEFAULT_CORNERS: [CornerPoint, CornerPoint, CornerPoint, CornerPoint] = [
  { x: 0.06, y: 0.06 },
  { x: 0.94, y: 0.06 },
  { x: 0.94, y: 0.94 },
  { x: 0.06, y: 0.94 },
];

const VALID_FILTER_PRESETS: FilterPreset[] = ['original', 'magic', 'whiteboard', 'grayscale', 'bw_ink'];
const VALID_ASPECT_SNAPS: AspectSnapPreset[] = ['free', 'A4', 'F4', 'ktp', '16x9'];

/**
 * Backfill a persisted draft queue (any schema version) into complete
 * QueuedPage objects. Legacy drafts missing fields that the editor reads
 * unconditionally (corners/contrast/caption/...) previously crashed on
 * resume. Pages with no image at all are dropped instead of restored broken.
 */
async function normalizeDraftQueue(
  rawQueue: unknown,
  mode: ScanModeId,
  defaultFilter: FilterPreset,
): Promise<QueuedPage[]> {
  if (!Array.isArray(rawQueue)) return [];
  const fallbackFilter: FilterPreset =
    mode === 'papan_tulis' ? 'whiteboard' : mode === 'slide' ? 'magic' : defaultFilter;
  const fallbackAspectSnap: AspectSnapPreset =
    mode === 'id_card' ? 'ktp' : mode === 'slide' ? '16x9' : 'free';
  const finiteOr = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;

  const normalized = await Promise.all(
    rawQueue.slice(0, 15).map(async (raw, idx): Promise<QueuedPage | null> => {
      if (!raw || typeof raw !== 'object') return null;
      const p = raw as Partial<QueuedPage>;
      const rawUrl = typeof p.rawUrl === 'string' ? p.rawUrl : '';
      const processedUrl = typeof p.processedUrl === 'string' && p.processedUrl ? p.processedUrl : rawUrl;
      const effectiveRawUrl = rawUrl || processedUrl;
      if (!effectiveRawUrl || !processedUrl) return null;

      let rawWidth = typeof p.rawWidth === 'number' && p.rawWidth > 0 ? Math.round(p.rawWidth) : 0;
      let rawHeight = typeof p.rawHeight === 'number' && p.rawHeight > 0 ? Math.round(p.rawHeight) : 0;
      if (!rawWidth || !rawHeight) {
        const probed = await probeImageSize(effectiveRawUrl);
        rawWidth = rawWidth || probed.width;
        rawHeight = rawHeight || probed.height;
      }

      const corners: QueuedPage['corners'] =
        Array.isArray(p.corners) && p.corners.length === 4
          ? (p.corners.map((c, i) =>
              c && Number.isFinite(c.x) && Number.isFinite(c.y)
                ? { x: Math.min(1, Math.max(0, c.x)), y: Math.min(1, Math.max(0, c.y)) }
                : { ...DEFAULT_CORNERS[i] },
            ) as QueuedPage['corners'])
          : (DEFAULT_CORNERS.map((c) => ({ ...c })) as QueuedPage['corners']);

      return {
        id: typeof p.id === 'string' && p.id ? p.id : `qp-draft-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        rawUrl: effectiveRawUrl,
        rawWidth,
        rawHeight,
        processedUrl,
        filter: VALID_FILTER_PRESETS.includes(p.filter as FilterPreset)
          ? (p.filter as FilterPreset)
          : fallbackFilter,
        removeShadows:
          typeof p.removeShadows === 'boolean'
            ? p.removeShadows
            : mode === 'papan_tulis' || mode === 'buku' || mode === 'document',
        autoWhiteBalance:
          typeof p.autoWhiteBalance === 'boolean'
            ? p.autoWhiteBalance
            : mode === 'document' || mode === 'buku',
        deGlare: typeof p.deGlare === 'boolean' ? p.deGlare : mode === 'slide' || mode === 'id_card',
        brightness: finiteOr(p.brightness, 0),
        contrast: finiteOr(p.contrast, 1),
        rotation: finiteOr(p.rotation, 0),
        fineAngle: finiteOr(p.fineAngle, 0),
        corners,
        aspectSnap: VALID_ASPECT_SNAPS.includes(p.aspectSnap as AspectSnapPreset)
          ? (p.aspectSnap as AspectSnapPreset)
          : fallbackAspectSnap,
        warped: typeof p.warped === 'boolean' ? p.warped : false,
        bytes:
          typeof p.bytes === 'number' && p.bytes > 0 && Number.isFinite(p.bytes)
            ? p.bytes
            : estimateDataUrlBytes(processedUrl),
        caption: typeof p.caption === 'string' ? p.caption : '',
        lineBoxes: Array.isArray(p.lineBoxes) ? p.lineBoxes : undefined,
        detectedQr: typeof p.detectedQr === 'string' || p.detectedQr === null ? p.detectedQr : undefined,
      };
    }),
  );
  return normalized.filter((page): page is QueuedPage => page !== null);
}

type FlashState = 'off' | 'led' | 'fill';
type KisiPattern = '3x3' | 'frame' | 'cross' | 'off';

interface ScannerStudioModalProps {
  isOpen: boolean;
  initialMode: ScanModeId;
  language: Language;
  settings: AppSettings;
  activeFolderId: string | null;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onClose: () => void;
  onSaveDocument: (doc: DocumentItem) => Promise<void>;
  onToast: (msg: string) => void;
}

export const ScannerStudioModal: React.FC<ScannerStudioModalProps> = ({
  isOpen,
  initialMode,
  language,
  settings,
  activeFolderId,
  onUpdateSettings,
  onClose,
  onSaveDocument,
  onToast,
}) => {
  const [mode, setMode] = useState<ScanModeId>(initialMode);
  const [pageMode, setPageMode] = useState<ScanPageMode>(settings.scanPageMode);
  const [orientation, setOrientation] = useState<ScanOrientation>(settings.scanOrientation);
  const [kisiPattern, setKisiPattern] = useState<KisiPattern>(settings.showGridKisi ? '3x3' : 'off');
  const [suaraOn, setSuaraOn] = useState(settings.shutterSoundSuara);
  const [ukurRataOn, setUkurRataOn] = useState(settings.showLevelUkurRata);
  const [flashMode, setFlashMode] = useState<FlashState>('off');
  const [timerSec, setTimerSec] = useState<0 | 3 | 5>(settings.timerSeconds);
  const [autoCapture, setAutoCapture] = useState(settings.autoCaptureSteady);
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>(
    initialMode === 'pas_foto' ? 'user' : 'environment'
  );
  const [sessionQuality, setSessionQuality] = useState<ScanQuality>(settings.scanQuality);

  // Pro HUD States
  const [zoomLevel, setZoomLevel] = useState<number>(1.0);
  const [evBias, setEvBias] = useState<-1 | 0 | 1>(0);
  const [focusPoint, setFocusPoint] = useState<{ xPct: number; yPct: number; active: boolean } | null>(null);
  const [telemetry, setTelemetry] = useState<FrameTelemetry | null>(null);
  const [steadyProgress, setSteadyProgress] = useState<number>(0);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [flashPulse, setFlashPulse] = useState(false);

  // Dual-axis Spirit Level (roll + pitch)
  const [tiltDeg, setTiltDeg] = useState<number>(0);
  const [pitchDeg, setPitchDeg] = useState<number>(0);
  const [hasGyroData, setHasGyroData] = useState(false);

  // Batch & Draft Recovery States
  const [queue, setQueue] = useState<QueuedPage[]>([]);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const [lastRemoved, setLastRemoved] = useState<{
    item: QueuedPage;
    index: number;
    backIdRaw?: string | null;
  } | null>(null);
  const [savedDraft, setSavedDraft] = useState<DraftSessionPayload | null>(null);
  const [showBatchGrid, setShowBatchGrid] = useState(false);
  const [confirmDiscardBatch, setConfirmDiscardBatch] = useState(false);

  const [backIdRaw, setBackIdRaw] = useState<string | null>(null);
  const [idPrivacyWatermark, setIdPrivacyWatermark] = useState(false);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  // 4-Corner Crop & Loupe & Compare States
  const [editingCorners, setEditingCorners] = useState(false);
  const [draggingCorner, setDraggingCorner] = useState<number | null>(null);
  const [selectedCornerIdx, setSelectedCornerIdx] = useState<number>(0);
  const [magneticSnap, setMagneticSnap] = useState(true);
  const [comparingOriginal, setComparingOriginal] = useState(false);
  const [retakeTargetIdx, setRetakeTargetIdx] = useState<number | null>(null);

  // Mode-specific states
  const [pasBg, setPasBg] = useState<'#DB1514' | '#0052B4' | '#FFFFFF'>('#DB1514');
  const [pasSize, setPasSize] = useState<'2x3' | '3x4' | '4x6' | 'mix'>('3x4');
  // Synchronous mirrors for the setTimeout-refresh toggle pattern: the
  // timeout closure captures pre-update state, so pas/watermark rebuilds
  // lagged one step behind. Handlers write refs first; effects keep them
  // synced for draft-restore paths.
  const pasBgRef = useRef(pasBg);
  const pasSizeRef = useRef(pasSize);
  const idWatermarkRef = useRef(idPrivacyWatermark);
  useEffect(() => { pasBgRef.current = pasBg; }, [pasBg]);
  useEffect(() => { pasSizeRef.current = pasSize; }, [pasSize]);
  useEffect(() => { idWatermarkRef.current = idPrivacyWatermark; }, [idPrivacyWatermark]);
  // Same one-step-lag fix for timestamp stamp state (handlers refresh via
  // setTimeout and captured the pre-update closure).
  const stampSyncRef = useRef({
    city: 'Jakarta, ID',
    format: 'locale' as 'locale' | 'iso',
    corner: 'bl' as TimestampCorner,
    gps: '',
  });
  // (sync effects live below the stamp states they mirror)
  // Facing the live stream was actually started with (vs requested state):
  // a flip issued during an in-flight start is dropped by the guard, so an
  // effect below reconciles state -> stream after the start settles.
  const streamFacingRef = useRef<'environment' | 'user'>('environment');
  // Latest queue length + draft-fetch sequence (resurrection guards).
  const queueLenRef = useRef(0);
  const draftFetchSeqRef = useRef(0);
  // Set by inspector Upload/Sample when the user intends to RETAKE the ID
  // back side (consumed by the next enqueueCapture).
  const idRetakeBackRef = useRef(false);
  const [bookGutterBrighten, setBookGutterBrighten] = useState(true);
  const [bookRtlOrder, setBookRtlOrder] = useState(false);
  const [stampCity, setStampCity] = useState('Jakarta, ID');
  const [stampFormat, setStampFormat] = useState<'locale' | 'iso'>('locale');
  const [stampCorner, setStampCorner] = useState<TimestampCorner>('bl');
  const [stampGps, setStampGps] = useState<string>('');
  useEffect(() => { stampSyncRef.current.city = stampCity; }, [stampCity]);
  useEffect(() => { stampSyncRef.current.format = stampFormat; }, [stampFormat]);
  useEffect(() => { stampSyncRef.current.corner = stampCorner; }, [stampCorner]);
  useEffect(() => { stampSyncRef.current.gps = stampGps; }, [stampGps]);
  const [ocrText, setOcrText] = useState('');
  const [ocrStats, setOcrStats] = useState('');
  const [lowContrastWarn, setLowContrastWarn] = useState(false);
  const [showLineBoxes, setShowLineBoxes] = useState(true);
  const [mathInput, setMathInput] = useState('x^2 - 5*x + 6 = 0');
  const [mathSolution, setMathSolution] = useState(() => solveMathExpression('x^2 - 5*x + 6 = 0'));
  const [translateDir, setTranslateDir] = useState<'id_to_en' | 'en_to_id'>('id_to_en');
  const [translateSource, setTranslateSource] = useState(
    'Kartu Tanda Penduduk · Nama Lengkap · Berlaku Hingga Seumur Hidup'
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cropStageRef = useRef<HTMLDivElement | null>(null);
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartZoomRef = useRef<number>(1.0);
  const telemetryCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wakeLockRef = useRef<{ release?: () => Promise<void> } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const telemetryInFlightRef = useRef(false);
  const smoothQuadRef = useRef<[CornerPoint, CornerPoint, CornerPoint, CornerPoint] | null>(null);
  const quadHoldTicksRef = useRef(0);
  const countdownIntervalRef = useRef<number | null>(null);
  const draftHadQueueRef = useRef(false);
  const draftWarnAtRef = useRef(0);
  const draftTruncWarnRef = useRef(false);
  const resumeGuardRef = useRef(false);
  const titleTouchedRef = useRef(false);
  const telemetryRef = useRef<FrameTelemetry | null>(null);
  const busyRef = useRef(false);
  const refreshSeqRef = useRef(0);
  const startInFlightRef = useRef(false);
  const startGenRef = useRef(0);
  const captureRef = useRef<() => void>(() => {});
  const nudgeRef = useRef<(dx: number, dy: number) => void>(() => {});
  const [documentVisible, setDocumentVisible] = useState<boolean>(
    typeof document === 'undefined' ? true : !document.hidden,
  );

  // Callback ref: attaches the live stream whenever the <video> element
  // (re)mounts — cold start and batch-grid/remount returns included. The
  // old imperative assign ran before the element existed (it only renders
  // when cameraActive), leaving a black preview with a live stream.
  const attachVideoRef = useCallback((el: HTMLVideoElement | null) => {
    videoRef.current = el;
    if (el && streamRef.current && el.srcObject !== streamRef.current) {
      el.srcObject = streamRef.current;
      el.play().catch(() => {});
    }
  }, []);

  // Blurred-backdrop twin of the stage video (same stream, decorative):
  // fills the letterbox area around the aspect-correct stage so the screen
  // still feels full-bleed without cropping the 1x field of view.
  const attachBackdropRef = useCallback((el: HTMLVideoElement | null) => {
    if (el && streamRef.current && el.srcObject !== streamRef.current) {
      el.srcObject = streamRef.current;
      el.play().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onVis = () => setDocumentVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  const cornersSnapshotRef = useRef<{
    corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
    aspectSnap: AspectSnapPreset;
  } | null>(null);

  // Single framing target shared by viewfinder, guides, telemetry and capture.
  const isLandscapeTarget =
    mode === 'slide' || mode === 'buku' || mode === 'papan_tulis' || orientation === 'horizontal';
  const targetAR = isLandscapeTarget ? 16 / 9 : 3 / 4;

  const stageBoxAR = useCallback(() => {
    const el = stageRef.current;
    if (el && el.clientWidth > 0 && el.clientHeight > 0) return el.clientWidth / el.clientHeight;
    return targetAR;
  }, [targetAR]);

  const visibleRectForVideo = useCallback(
    (zoom: number) => {
      const video = videoRef.current;
      const vw = video?.videoWidth || 1280;
      const vh = video?.videoHeight || 960;
      return visibleSourceRect(vw, vh, stageBoxAR(), zoom);
    },
    [stageBoxAR],
  );

  useEffect(() => {
    telemetryRef.current = telemetry;
    busyRef.current = busy;
    queueLenRef.current = queue.length;
  });

  const defaultFilter: FilterPreset = settings.defaultFilter;
  const defaultPaperSize: PaperSize = settings.defaultPaperSize;

  const isLowMemoryDevice = useMemo(() => {
    const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
    return typeof mem === 'number' && mem <= 2;
  }, []);

  useEffect(() => {
    setMode(initialMode);
    setCameraFacing(initialMode === 'pas_foto' ? 'user' : 'environment');
  }, [initialMode]);

  useEffect(() => {
    setSessionQuality(settings.scanQuality);
  }, [settings.scanQuality]);

  // Keep local session state in sync with persisted settings (the modal is
  // always mounted, so mount-only initializers went stale across sessions:
  // Home/Account changes had no effect on the next scanner open).
  useEffect(() => {
    setSuaraOn(settings.shutterSoundSuara);
  }, [settings.shutterSoundSuara]);

  useEffect(() => {
    setOrientation(settings.scanOrientation);
  }, [settings.scanOrientation]);

  useEffect(() => {
    setPageMode(settings.scanPageMode);
  }, [settings.scanPageMode]);

  useEffect(() => {
    setTimerSec(settings.timerSeconds);
  }, [settings.timerSeconds]);

  useEffect(() => {
    setAutoCapture(settings.autoCaptureSteady);
  }, [settings.autoCaptureSteady]);

  useEffect(() => {
    setUkurRataOn(settings.showLevelUkurRata);
  }, [settings.showLevelUkurRata]);

  useEffect(() => {
    smoothQuadRef.current = null;
    quadHoldTicksRef.current = 0;
  }, [mode]);

  // Keep the active mode visible in the horizontally scrolling ribbon
  // (opened via initialMode/deep-link, end modes start off-screen).
  useEffect(() => {
    if (!isOpen) return;
    document
      .querySelector(`[data-scan-mode="${mode}"]`)
      ?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [isOpen, mode]);

  const stopCamera = useCallback(() => {
    // Invalidate any in-flight startCamera so a late-resolving
    // getUserMedia cannot resurrect a stream behind a closed/hidden modal.
    startGenRef.current++;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setFlashMode('off');
    setTelemetry(null);
    setSteadyProgress(0);
  }, []);

  // Airtight cleanup if this instance unmounts while open (key remounts):
  // never leave a live camera or countdown behind.
  useEffect(() => {
    return () => {
      stopCamera();
      if (countdownIntervalRef.current !== null) {
        window.clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
    };
  }, [stopCamera]);

  // Wake Lock API & Visibility Pause while camera active
  useEffect(() => {
    if (!isOpen || !cameraActive) {
      if (wakeLockRef.current?.release) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
      return;
    }

    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    nav.wakeLock
      ?.request('screen')
      .then((sentinel) => {
        wakeLockRef.current = sentinel;
      })
      .catch(() => {});

    const onVisChange = () => {
      if (document.hidden) {
        stopCamera();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      if (wakeLockRef.current?.release) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [isOpen, cameraActive, stopCamera]);

  // Mode-aware title templating & draft session check
  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      draftHadQueueRef.current = false;
      titleTouchedRef.current = false;
      setQueue([]);
      setActiveIdx(null);
      setLastRemoved(null);
      setSavedDraft(null);
      setShowBatchGrid(false);
      setConfirmDiscardBatch(false);
      setBackIdRaw(null);
      setIdPrivacyWatermark(false);
      setEditingCorners(false);
      if (countdownIntervalRef.current !== null) {
        window.clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
      setCountdown(null);
      setFlashMode('off');
      setZoomLevel(1.0);
      setEvBias(0);
      setRetakeTargetIdx(null);
      return;
    }

    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const timeTag = new Date().toISOString().slice(11, 16).replace(/:/g, '');
    const prefixMap: Record<ScanModeId, string> = {
      document: 'Doc',
      id_card: 'KTP_ID',
      extract_text: 'OCR',
      pas_foto: `PasFoto_${pasSize}`,
      rumus: 'Rumus',
      translate: 'Translate',
      buku: 'Book',
      slide: 'Slide_16x9',
      papan_tulis: 'Whiteboard',
      stempel_waktu: 'Timestamp',
    };
    if (resumeGuardRef.current) {
      resumeGuardRef.current = false;
    } else if (!titleTouchedRef.current) {
      setTitle(`${prefixMap[mode]}_${dateTag}_${timeTag}`);
    }

    // Sequence-guarded fetch: this effect re-runs on mode/pasSize changes
    // mid-session; a stale resolution must not resurrect a draft the user
    // already resumed/discarded, nor appear while a live queue exists.
    const fetchSeq = ++draftFetchSeqRef.current;
    getMeta<DraftSessionPayload | null>('draft_scan_session', null)
      .then((draft) => {
        if (fetchSeq !== draftFetchSeqRef.current) return;
        if (queueLenRef.current > 0) return;
        if (draft && draft.queue && draft.queue.length > 0) {
          setSavedDraft(draft);
        } else {
          setSavedDraft(null);
        }
      })
      .catch(() => {
        if (fetchSeq === draftFetchSeqRef.current) setSavedDraft(null);
      });
  }, [isOpen, mode, pasSize, stopCamera]);

  // Persist unsaved multi-page batch draft safely to IndexedDB (v2 payload
  // carries every sheet-mode global needed to rebuild pages after restore).
  useEffect(() => {
    if (!isOpen) return;
    if (queue.length > 0) {
      draftHadQueueRef.current = true;
      if (queue.length > 15 && !draftTruncWarnRef.current) {
        draftTruncWarnRef.current = true;
        onToast(
          language === 'id'
            ? 'Draf otomatis hanya menyimpan 15 halaman pertama.'
            : 'Auto-draft keeps only the first 15 pages.'
        );
      }
      const payload: DraftSessionPayload = {
        version: 2,
        mode,
        title,
        pageMode,
        queue: queue.slice(0, 15),
        savedAt: Date.now(),
        backIdRaw,
        idPrivacyWatermark,
        pasBg,
        pasSize,
        bookGutterBrighten,
        bookRtlOrder,
        stampCity,
        stampFormat,
        stampCorner,
        stampGps,
        ocrText,
        ocrStats,
        lowContrastWarn,
        showLineBoxes,
        mathInput,
        translateDir,
        translateSource,
      };
      setMeta('draft_scan_session', payload).catch(() => {
        // Quota/full-storage failures must not be silent (throttled toast).
        const now = Date.now();
        if (now - draftWarnAtRef.current > 10000) {
          draftWarnAtRef.current = now;
          onToast(
            language === 'id'
              ? 'Draf tidak tersimpan (penyimpanan penuh?)'
              : 'Draft not saved (storage full?)',
          );
        }
      });
    } else if (draftHadQueueRef.current) {
      // Queue emptied in-session (deleted all pages): clear the draft so it
      // cannot resurrect on next open. Guarded by had-queue so the initial
      // empty state never deletes a not-yet-resumed saved draft.
      draftHadQueueRef.current = false;
      draftTruncWarnRef.current = false;
      setSavedDraft(null);
      setMeta('draft_scan_session', null).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isOpen, queue, mode, title, pageMode,
    backIdRaw, idPrivacyWatermark, pasBg, pasSize,
    bookGutterBrighten, bookRtlOrder,
    stampCity, stampFormat, stampCorner, stampGps,
    ocrText, ocrStats, lowContrastWarn, showLineBoxes,
    mathInput, translateDir, translateSource,
  ]);

  // Smooth Dual-Axis Gyroscope Ukur Rata
  useEffect(() => {
    if (!isOpen || !ukurRataOn) return;
    const onOrient = (e: DeviceOrientationEvent) => {
      if (typeof e.gamma === 'number') {
        setHasGyroData(true);
        const clampedRoll = Math.max(-45, Math.min(45, e.gamma));
        setTiltDeg((prev) => Number((prev * 0.6 + clampedRoll * 0.4).toFixed(1)));
      }
      if (typeof e.beta === 'number') {
        const clampedPitch = Math.max(-35, Math.min(35, e.beta - 30));
        setPitchDeg((prev) => Number((prev * 0.6 + clampedPitch * 0.4).toFixed(1)));
      }
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, [isOpen, ukurRataOn]);

  const isLevelSteady = Math.abs(tiltDeg) <= 1.5;

  // Live 280ms Worker Telemetry Loop (Edge Quad + Blur + Low Light).
  // Samples the SAME visible rectangle the user sees and that capture saves
  // (WYSIWYG), preserving aspect (long side 320px) instead of squashing to
  // a fixed 160x120. Quad is smoothed (EMA) with hold-last-good hysteresis
  // so the overlay glides instead of jittering/popping.
  useEffect(() => {
    if (!isOpen || !cameraActive || activeIdx !== null) return;
    let cancelled = false;

    const tick = async () => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth || cancelled) return;
      if (telemetryInFlightRef.current) return;
      if (!telemetryCanvasRef.current) {
        telemetryCanvasRef.current = document.createElement('canvas');
      }
      const c = telemetryCanvasRef.current;
      const r = visibleRectForVideo(zoomLevel);
      const tw = 320;
      // Preserve aspect on tall full-bleed stages (AR < 0.571 needs th>560;
      // the old clamp vertically squashed the detection frame ~19%).
      const th = Math.max(60, Math.min(760, Math.round((320 * r.sh) / Math.max(1, r.sw))));
      if (c.width !== tw || c.height !== th) {
        c.width = tw;
        c.height = th;
      }
      const ctx = c.getContext('2d');
      if (!ctx) return;

      ctx.drawImage(video, r.sx, r.sy, r.sw, r.sh, 0, 0, tw, th);
      const rgba = ctx.getImageData(0, 0, tw, th).data;
      telemetryInFlightRef.current = true;
      try {
        const res = await runTelemetryWorker(rgba, tw, th);
        if (cancelled) return;
        if (res.quadConfidence >= 0.35) {
          quadHoldTicksRef.current = 0;
          const prev = smoothQuadRef.current;
          if (prev) {
            const alpha = 0.45;
            const smoothed = res.detectedQuad.map((pt, i) => ({
              x: prev[i].x + (pt.x - prev[i].x) * alpha,
              y: prev[i].y + (pt.y - prev[i].y) * alpha,
            })) as [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
            smoothQuadRef.current = smoothed;
            setTelemetry({ ...res, detectedQuad: smoothed });
          } else {
            smoothQuadRef.current = res.detectedQuad;
            setTelemetry(res);
          }
        } else if (smoothQuadRef.current && quadHoldTicksRef.current < 3) {
          // Hold the last good quad briefly instead of blinking out.
          quadHoldTicksRef.current++;
          setTelemetry({ ...res, detectedQuad: smoothQuadRef.current, quadConfidence: res.quadConfidence });
        } else {
          smoothQuadRef.current = null;
          setTelemetry(res);
        }
      } catch {
        // Worker hiccup: keep last telemetry; next tick retries.
      } finally {
        telemetryInFlightRef.current = false;
      }
    };

    const iv = window.setInterval(tick, 280);
    return () => {
      cancelled = true;
      window.clearInterval(iv);
    };
  }, [isOpen, cameraActive, activeIdx, zoomLevel, visibleRectForVideo]);

  const cycleFlashMode = async () => {
    const order: FlashState[] = ['off', 'led', 'fill'];
    const next = order[(order.indexOf(flashMode) + 1) % order.length];
    setFlashMode(next);
    const track = streamRef.current?.getVideoTracks()[0];
    if (track && 'applyConstraints' in track) {
      try {
        await track.applyConstraints({
          advanced: [{ torch: next === 'led' } as unknown as MediaTrackConstraintSet],
        });
      } catch {
        // Screen Fill mode handles illumination when rear torch is unavailable
      }
    }
  };

  // ONE zoom mechanism only: digital centre-crop of the visible rectangle,
  // mirrored in the preview by CSS scale. The old code also sent a hardware
  // track zoom, which double-magnified (Z^2) on devices that honour it and
  // silently did nothing elsewhere.
  const applyZoom = useCallback(async (nextZoom: number) => {
    const clamped = Math.min(4, Math.max(1, Number(nextZoom.toFixed(1))));
    setZoomLevel(clamped);
    // Smoothed quad belongs to the previous visible rectangle.
    smoothQuadRef.current = null;
    quadHoldTicksRef.current = 0;
  }, []);

  const cycleEvBias = async () => {
    const order: Array<-1 | 0 | 1> = [0, 1, -1];
    const next = order[(order.indexOf(evBias) + 1) % order.length];
    setEvBias(next);
    const track = streamRef.current?.getVideoTracks()[0];
    if (track && 'applyConstraints' in track) {
      try {
        await track.applyConstraints({
          advanced: [{ exposureCompensation: next * 1.0 } as unknown as MediaTrackConstraintSet],
        });
      } catch {
        // Pre-gain fallback
      }
    }
  };

  const handleTapToFocus = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (!cameraActive) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const xPct = Math.min(92, Math.max(8, ((e.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.min(92, Math.max(8, ((e.clientY - rect.top) / rect.height) * 100));
    setFocusPoint({ xPct, yPct, active: true });
    triggerHaptic(8);
    // Map the tap through the visible rectangle (and mirror for front camera)
    // into full-frame sensor coordinates for the optional POI constraint.
    const video = videoRef.current;
    const vw = video?.videoWidth || 0;
    const vh = video?.videoHeight || 0;
    if (vw > 0 && vh > 0) {
      const r = visibleRectForVideo(zoomLevel);
      const visX = cameraFacing === 'user' ? 1 - xPct / 100 : xPct / 100;
      const poiX = Math.min(0.98, Math.max(0.02, (r.sx + visX * r.sw) / vw));
      const poiY = Math.min(0.98, Math.max(0.02, (r.sy + (yPct / 100) * r.sh) / vh));
      const track = streamRef.current?.getVideoTracks()[0];
      if (track && 'applyConstraints' in track) {
        try {
          await track.applyConstraints({
            advanced: [
              {
                focusMode: 'continuous',
                pointsOfInterest: [{ x: poiX, y: poiY }],
              } as unknown as MediaTrackConstraintSet,
            ],
          });
        } catch {
          // Visual reticle confirmation (most browsers expose no POI focus)
        }
      }
    }
    window.setTimeout(() => {
      setFocusPoint((prev) => (prev ? { ...prev, active: false } : null));
    }, 950);
  };

  const startCamera = useCallback(
    async (facingOverride?: 'environment' | 'user') => {
      if (startInFlightRef.current) return;
      setCameraError(null);
      const targetFacing = facingOverride ?? cameraFacing;
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          language === 'id' ? 'Kamera tidak didukung di browser ini.' : 'Camera API unavailable in this browser.'
        );
        return;
      }
      startInFlightRef.current = true;
      stopCamera();
      const gen = startGenRef.current;
      setZoomLevel(1);
      setEvBias(0);
      smoothQuadRef.current = null;
      quadHoldTicksRef.current = 0;
      unlockAudio();
      try {
        // Ideal-only constraints matching the framing target (never exact:
        // ideals pick the closest native mode and never throw
        // OverconstrainedError). The visible-rectangle crop absorbs
        // whatever aspect the device actually returns.
        const landscape = targetAR > 1;
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: targetFacing },
            width: { ideal: landscape ? 1920 : 1440 },
            height: { ideal: landscape ? 1440 : 1920 },
            aspectRatio: { ideal: targetAR },
            frameRate: { ideal: 15, max: 30 },
          },
          audio: false,
        });
        if (gen !== startGenRef.current || document.hidden) {
          // Closed/hidden/flipped while awaiting permission: release this
          // stream immediately instead of leaking a live camera. The
          // document.hidden check covers backgrounding DURING the await,
          // when no visibility listener is registered yet (cameraActive
          // is still false because startCamera stopped it internally).
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        streamFacingRef.current = targetFacing;
        // If the OS/browser kills the track (permission revoked, USB cam
        // unplugged, suspend), fall back to the placeholder instead of a
        // black "active" preview with no recovery path.
        stream.getTracks().forEach((t) => {
          t.addEventListener('ended', () => {
            if (streamRef.current === stream) stopCamera();
          });
        });
        if (videoRef.current && videoRef.current.srcObject !== stream) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
        const track = stream.getVideoTracks()[0];
        if (track) {
          try { track.contentHint = 'detail'; } catch { /* hint only */ }
          if ('applyConstraints' in track) {
            try {
              await track.applyConstraints({
                advanced: [{ focusMode: 'continuous' } as unknown as MediaTrackConstraintSet],
              });
            } catch { /* continuous AF is the platform default on most devices */ }
          }
        }
        if (gen !== startGenRef.current) return;
        if (document.hidden) {
          stream.getTracks().forEach((t) => t.stop());
          if (streamRef.current === stream) streamRef.current = null;
          return;
        }
        setCameraActive(true);
      } catch {
        if (gen !== startGenRef.current) return;
        setCameraError(
          language === 'id'
            ? 'Izin kamera ditolak/tidak tersedia. Gunakan Galeri atau Sampel.'
            : 'Camera permission denied or unavailable. Use Gallery or Sample Capture.'
        );
      } finally {
        startInFlightRef.current = false;
      }
    },
    [cameraFacing, language, stopCamera, targetAR]
  );

  const toggleCameraFacing = () => {
    const next = cameraFacing === 'environment' ? 'user' : 'environment';
    setCameraFacing(next);
    // Clear a prior error so flipping while in the error state actually
    // retries instead of silently doing nothing.
    setCameraError(null);
    if (cameraActive || !startInFlightRef.current) {
      startCamera(next);
    }
  };

  // Reconcile dropped flips: if the user flipped while a start was in
  // flight, that start resolved with the OLD facing while preview mirroring
  // keys off the NEW state. Restart once settled when they diverge.
  useEffect(() => {
    if (!cameraActive || startInFlightRef.current) return;
    if (streamFacingRef.current !== cameraFacing) {
      void startCamera(cameraFacing);
    }
  }, [cameraActive, cameraFacing, startCamera]);

  // Auto-start the camera whenever the studio is open on the capture screen
  // (also restarts it after Add Page / Retake instead of a dead placeholder).
  // Gated on document visibility so the visibility-pause is not undone.
  useEffect(() => {
    if (!isOpen || !documentVisible || activeIdx !== null || cameraActive || cameraError || busy) return;
    void startCamera();
  }, [isOpen, documentVisible, activeIdx, cameraActive, cameraError, busy, startCamera]);

  // Process one ID-card side exactly like a document side (detect + warp
  // with KTP snap + filter) so front/back sheets never stretch raw frames.
  // opts propagate the front page's manual rotation/fine-angle and the
  // effective (low-RAM-adjusted) quality so both sheet sides match.
  const processIdSide = useCallback(
    async (
      sideUrl: string,
      filter: FilterPreset,
      opts?: { rotation?: number; fineAngle?: number; quality?: ScanQuality }
    ): Promise<string> => {
      const quality = opts?.quality ?? sessionQuality;
      try {
        const quad = await autoDetectImageCorners(sideUrl);
        let working = sideUrl;
        let rotation = (opts?.rotation ?? 0) + (opts?.fineAngle ?? 0);
        if (quad.confidence >= 0.55) {
          working = await warpPerspective4Corners(sideUrl, quad.corners, orientation, quality, 'ktp');
          // Warp already applied orientation; user rotation still applies
          // on top via the filter pass below (rotation param).
        } else {
          // Low-confidence fallback used to stay portrait-raw and then get
          // center cover-cropped into the landscape slot, clipping the
          // top/bottom thirds. Rotate a portrait raw 90° CW so the whole
          // frame lands in the slot instead.
          const dims = await probeImageSize(sideUrl);
          if (dims.height > dims.width && rotation === 0) rotation = 90;
        }
        const filtered = await scaleAndFilterImage(working, filter, quality, rotation, 'auto', {
          deGlare: true,
        });
        return filtered.dataUrl;
      } catch {
        return sideUrl;
      }
    },
    [orientation, sessionQuality],
  );

  const processPageItem = useCallback(
    async (pageConfig: {
      rawUrl: string;
      filter: FilterPreset;
      rotation: number;
      fineAngle: number;
      corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
      aspectSnap: AspectSnapPreset;
      warped: boolean;
      removeShadows: boolean;
      autoWhiteBalance: boolean;
      deGlare: boolean;
      brightness: number;
      contrast: number;
    }): Promise<{ url: string; bytes: number; lineBoxes?: TextLineBox[]; detectedQr?: string | null }> => {
      const effectiveQuality: ScanQuality = isLowMemoryDevice && queue.length >= 12 ? 'eco' : sessionQuality;
      let working = pageConfig.rawUrl;
      if (pageConfig.warped) {
        working = await warpPerspective4Corners(
          pageConfig.rawUrl,
          pageConfig.corners,
          orientation,
          effectiveQuality,
          pageConfig.aspectSnap
        );
      }
      const totalRotation = pageConfig.rotation + pageConfig.fineAngle;
      const filtered = await scaleAndFilterImage(
        working,
        pageConfig.filter,
        effectiveQuality,
        totalRotation,
        pageConfig.warped ? 'auto' : orientation,
        {
          removeShadows: pageConfig.removeShadows,
          autoWhiteBalance: pageConfig.autoWhiteBalance,
          deGlare: pageConfig.deGlare,
          brightness: pageConfig.brightness,
          contrast: pageConfig.contrast,
        }
      );
      let processed = filtered.dataUrl;

      if (mode === 'id_card') {
        const processedBack = backIdRaw
          ? await processIdSide(backIdRaw, pageConfig.filter, {
              rotation: pageConfig.rotation,
              fineAngle: pageConfig.fineAngle,
              quality: effectiveQuality,
            })
          : null;
        processed = await buildIdCardSheet(processed, processedBack, defaultPaperSize);
        if (idWatermarkRef.current) {
          processed = await applyWatermarkOverlay(processed, 'FOR VERIFICATION ONLY', 0.22, true);
        }
      } else if (mode === 'pas_foto') {
        processed = await buildPasFotoSheet(processed, pasBgRef.current, pasSizeRef.current);
      } else if (mode === 'stempel_waktu') {
        const stamp = stampSyncRef.current;
        processed = await applyTimestampOverlay(processed, stamp.city, stamp.format, stamp.corner, stamp.gps || undefined);
      } else if (mode === 'extract_text' || mode === 'translate') {
        const metrics = await extractLocalTextMetrics(processed);
        setOcrStats(
          language === 'id'
            ? `${metrics.detectedLines} baris · ~${metrics.estimatedWords} kata · kontras ${metrics.contrastScore}%`
            : `${metrics.detectedLines} lines · ~${metrics.estimatedWords} words · ${metrics.contrastScore}% contrast`
        );
        setLowContrastWarn(metrics.contrastScore < 35);
        return {
          url: processed,
          bytes: estimateDataUrlBytes(processed),
          lineBoxes: metrics.lineBoxes,
        };
      }

      let detectedQr: string | null = null;
      if (mode === 'document') {
        detectedQr = await decodeQrFromImageUrl(processed).catch(() => null);
      }

      return { url: processed, bytes: estimateDataUrlBytes(processed), detectedQr };
    },
    [
      isLowMemoryDevice,
      queue.length,
      sessionQuality,
      orientation,
      mode,
      backIdRaw,
      defaultPaperSize,
      idPrivacyWatermark,
      pasBg,
      pasSize,
      stampCity,
      stampFormat,
      stampCorner,
      stampGps,
      processIdSide,
    ]
  );

  const enqueueCapture = useCallback(
    async (rawUrl: string, dims?: { width: number; height: number }) => {
      if (suaraOn) {
        playShutterSound();
      }
      // Haptics are independent of the sound toggle.
      triggerHaptic(14);
      setFlashPulse(true);
      setTimeout(() => setFlashPulse(false), 140);

      // ID back capture — or an explicit inspector "retake back" (Upload /
      // Sample while a back already exists, flagged via idRetakeBackRef).
      // Without the retake flag a second photo would be treated as a new
      // front and silently keep the stale back.
      const isBackCapture =
        mode === 'id_card' &&
        queue.length > 0 &&
        retakeTargetIdx === null &&
        (!backIdRaw || idRetakeBackRef.current);
      if (isBackCapture) {
        idRetakeBackRef.current = false;
        const targetIdx = activeIdx ?? 0;
        setBackIdRaw(rawUrl);
        setBusy(true);
        try {
          const cur = queue[targetIdx];
          const effQ: ScanQuality = isLowMemoryDevice && queue.length >= 12 ? 'eco' : sessionQuality;
          const frontSide = await processIdSide(cur.rawUrl, cur.filter, {
            rotation: cur.rotation,
            fineAngle: cur.fineAngle,
            quality: effQ,
          });
          const backSide = await processIdSide(rawUrl, cur.filter, {
            rotation: cur.rotation,
            fineAngle: cur.fineAngle,
            quality: effQ,
          });
          let backSheet = await buildIdCardSheet(frontSide, backSide, defaultPaperSize);
          if (idPrivacyWatermark) {
            backSheet = await applyWatermarkOverlay(backSheet, 'FOR VERIFICATION ONLY', 0.22, true);
          }
          setQueue((prev) =>
            prev.map((q, i) =>
              i === targetIdx ? { ...q, processedUrl: backSheet, bytes: estimateDataUrlBytes(backSheet) } : q
            )
          );
          setActiveIdx(targetIdx);
          stopCamera();
        } catch {
          onToast(
            language === 'id'
              ? 'Gagal memproses sisi belakang KTP.'
              : 'Could not process the ID back side.'
          );
        } finally {
          setBusy(false);
        }
        return;
      }

      setBusy(true);
      try {
        const autoQuad = await autoDetectImageCorners(rawUrl);
        const corners = autoQuad.corners;
        // Confidence is now calibrated (perimeter support + geometry, no
        // floor), so 0.55 is a meaningful auto-warp gate.
        const shouldAutoWarp = settings.autoCrop && autoQuad.confidence >= 0.55;

        // Mode-aware smart filter/lighting defaults
        const initFilter: FilterPreset =
          mode === 'papan_tulis' ? 'whiteboard' : mode === 'slide' ? 'magic' : defaultFilter;
        const initShadow = mode === 'papan_tulis' || mode === 'buku' || mode === 'document';
        const initGlare = mode === 'slide' || mode === 'id_card';
        const initAspect: AspectSnapPreset =
          mode === 'id_card' ? 'ktp' : mode === 'slide' ? '16x9' : 'free';

        const processed = await processPageItem({
          rawUrl,
          filter: initFilter,
          rotation: 0,
          fineAngle: 0,
          corners,
          aspectSnap: initAspect,
          warped: shouldAutoWarp,
          removeShadows: initShadow,
          autoWhiteBalance: mode === 'document' || mode === 'buku',
          deGlare: initGlare,
          brightness: 0,
          contrast: 1,
        });

        const rawDims = dims ?? (await probeImageSize(rawUrl));

        const item: QueuedPage = {
          id: `qp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          rawUrl,
          rawWidth: rawDims.width,
          rawHeight: rawDims.height,
          processedUrl: processed.url,
          filter: initFilter,
          removeShadows: initShadow,
          autoWhiteBalance: mode === 'document' || mode === 'buku',
          deGlare: initGlare,
          brightness: 0,
          contrast: 1,
          rotation: 0,
          fineAngle: 0,
          corners,
          aspectSnap: initAspect,
          warped: shouldAutoWarp,
          bytes: processed.bytes,
          caption: '',
          lineBoxes: processed.lineBoxes,
          detectedQr: processed.detectedQr,
        };

        if (retakeTargetIdx !== null && queue[retakeTargetIdx]) {
          const target = retakeTargetIdx;
          setRetakeTargetIdx(null);
          setQueue((prev) => prev.map((q, idx) => (idx === target ? item : q)));
          setActiveIdx(target);
          stopCamera();
          return;
        }

        setQueue((prev) => {
          const next = pageMode === 'single' ? [item] : [...prev, item];
          if (pageMode === 'single') {
            setActiveIdx(0);
            stopCamera();
          }
          return next;
        });
      } catch {
        // Processing failures used to vanish (try/finally only): the shutter
        // sound/haptic already played, so the user believed it captured.
        onToast(
          language === 'id'
            ? 'Gagal memproses jepretan. Coba lagi.'
            : 'Could not process that capture. Please try again.'
        );
      } finally {
        setBusy(false);
      }
    },
    [
      suaraOn,
      mode,
      queue,
      backIdRaw,
      retakeTargetIdx,
      defaultPaperSize,
      idPrivacyWatermark,
      settings.autoCrop,
      defaultFilter,
      processPageItem,
      processIdSide,
      pageMode,
      stopCamera,
      activeIdx,
      isLowMemoryDevice,
      sessionQuality,
      onToast,
      language,
    ]
  );

  // Always-fresh enqueue for multi-file gallery loops (the closure captured
  // at loop start sees pre-loop queue/back state for files 2..n).
  const enqueueRef = useRef(enqueueCapture);
  useEffect(() => {
    enqueueRef.current = enqueueCapture;
  });

  const captureFromVideoNow = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    // Capture EXACTLY the visible rectangle (cover-crop to stage aspect,
    // then digital zoom inset) — what you see is what you get.
    const r = visibleRectForVideo(zoomLevel);

    // Cap the stored raw at 2560px long side (matches gallery normalize +
    // warp source cap): devices returning 4K frames otherwise persist a
    // multi-MB raw per page in the draft queue.
    const capScale = Math.min(1, 2560 / Math.max(r.sw, r.sh));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(2, Math.round(r.sw * capScale));
    canvas.height = Math.max(2, Math.round(r.sh * capScale));
    const ctx = canvas.getContext('2d')!;
    ctx.resetTransform();
    if (evBias !== 0) {
      ctx.filter = `brightness(${1 + evBias * 0.16})`;
    }
    ctx.drawImage(video, r.sx, r.sy, r.sw, r.sh, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
    const dims = { width: canvas.width, height: canvas.height };
    canvas.width = 1;
    canvas.height = 1;
    enqueueCapture(dataUrl, dims);
  }, [enqueueCapture, zoomLevel, evBias, visibleRectForVideo]);

  // Always-fresh capture for the countdown closure (zoom/EV may change
  // during a 3-5s countdown; capturing with the click-time snapshot was stale).
  useEffect(() => {
    captureRef.current = captureFromVideoNow;
  });

  const triggerSampleCapture = useCallback(() => {
    const sample =
      mode === 'id_card'
        ? generateSampleCanvasImage(
            queue.length > 0 && (!backIdRaw || idRetakeBackRef.current)
              ? 'KTP BELAKANG / BACK'
              : 'KARTU TANDA PENDUDUK',
            'REPUBLIK INDONESIA',
            queue.length > 0 && (!backIdRaw || idRetakeBackRef.current)
              ? ['Gol. Darah: O', 'Pekerjaan: Mahasiswa', 'Kewarganegaraan: WNI']
              : ['NIK  : 3201051908990002', 'Nama : SITI RAHMAWATI', 'Tanggal: 17-08-2026 · Rp 125.000'],
            'ktp'
          )
        : mode === 'papan_tulis' || mode === 'rumus'
          ? generateSampleCanvasImage(
              mode === 'rumus' ? 'Math Equation Sheet' : 'Whiteboard Lecture Notes',
              'Captured Offline',
              ['x^2 - 5x + 6 = 0', '3x + 12 = 27', 'Area = pi * r^2'],
              'whiteboard'
            )
          : generateSampleCanvasImage(
              `${SCAN_MODES.find((m) => m.id === mode)?.en || 'Document'} · Page ${queue.length + 1}`,
              `${orientation.toUpperCase()} · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
              [
                'Surat Keterangan & Dokumen Resmi',
                'NIK: 3201051908990002 · Total: Rp 245.000',
                'https://openscan.local/archive · admin@campus.ac.id',
              ],
              'doc'
            );

    if ((mode === 'extract_text' || mode === 'id_card') && !ocrText) {
      setOcrText(
        'Surat Keterangan & Dokumen Resmi\nNIK: 3201051908990002 · Tanggal: 24/11/2026\nTotal: Rp 245.000 · admin@campus.ac.id'
      );
    }
    enqueueCapture(sample);
  }, [mode, queue.length, backIdRaw, orientation, ocrText, enqueueCapture]);

  // Auto steady-capture progress ring. Fires only when ALL gates hold
  // continuously: level (when gyro data exists), a confident quad, sharp,
  // not too dark/glared, and not already processing. The old gate was
  // gyro-roll-only and fired on a fake "steady" (tilt defaults to 0 with
  // no sensor data), flooding the queue with garbage frames.
  useEffect(() => {
    if (!isOpen || !autoCapture || activeIdx !== null || !cameraActive || showBatchGrid) {
      setSteadyProgress(0);
      return;
    }
    let elapsed = 0;
    const stepMs = 100;
    const targetMs = 1100;
    const readyNow = () => {
      const t = telemetryRef.current;
      if (!t || busyRef.current || countdownIntervalRef.current !== null) return false;
      if (hasGyroData && !isLevelSteady) return false;
      return t.quadConfidence >= 0.55 && t.blurStatus !== 'blurry' && !t.lowLight && t.glareRatio < 0.15;
    };
    const iv = window.setInterval(() => {
      if (!readyNow()) {
        elapsed = 0;
        setSteadyProgress(0);
        return;
      }
      elapsed += stepMs;
      setSteadyProgress(Math.min(100, Math.round((elapsed / targetMs) * 100)));
      if (elapsed >= targetMs) {
        window.clearInterval(iv);
        setSteadyProgress(0);
        captureFromVideoNow();
      }
    }, stepMs);
    return () => {
      window.clearInterval(iv);
      setSteadyProgress(0);
    };
  }, [isOpen, autoCapture, activeIdx, cameraActive, isLevelSteady, hasGyroData, captureFromVideoNow, showBatchGrid]);

  const handleShutterClick = useCallback(() => {
    // Re-tapping during a countdown cancels it (no stacked intervals).
    if (countdownIntervalRef.current !== null) {
      window.clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
      setCountdown(null);
      return;
    }
    if (busyRef.current) return;
    const fire = () => {
      if (cameraActive) {
        if (!busyRef.current) captureRef.current();
      } else {
        // Never fabricate a synthetic "scan" from the shutter: the old
        // sample fallback silently queued fake documents when the camera
        // was off/denied. Point at the real controls instead.
        onToast(
          language === 'id'
            ? 'Kamera belum aktif — ketuk Nyalakan Kamera atau Galeri.'
            : 'Camera is not on — tap Start Camera or Gallery.',
        );
      }
    };
    if (timerSec === 0) {
      fire();
      return;
    }
    let rem: number = timerSec;
    setCountdown(rem);
    if (suaraOn) playCountdownBeep(false);
    const iv = window.setInterval(() => {
      rem -= 1;
      if (rem <= 0) {
        window.clearInterval(iv);
        countdownIntervalRef.current = null;
        setCountdown(null);
        if (suaraOn) playCountdownBeep(true);
        fire();
      } else {
        setCountdown(rem);
        if (suaraOn) playCountdownBeep(false);
      }
    }, 1000);
    countdownIntervalRef.current = iv;
  }, [cameraActive, captureFromVideoNow, timerSec, suaraOn, language, onToast]);

  // Keyboard & Hardware Volume Shutter Support + Escape priority stack.
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (comparingOriginal) {
          setComparingOriginal(false);
          return;
        }
        if (countdownIntervalRef.current !== null) {
          window.clearInterval(countdownIntervalRef.current);
          countdownIntervalRef.current = null;
          setCountdown(null);
          return;
        }
        // Topmost layer first: batch grid sits above the crop editor.
        if (showBatchGrid) {
          if (confirmDiscardBatch) {
            setConfirmDiscardBatch(false);
          } else {
            setShowBatchGrid(false);
          }
          return;
        }
        if (editingCorners) {
          const snap = cornersSnapshotRef.current;
          if (snap && activeIdx !== null) {
            setQueue((prev) =>
              prev.map((q, idx) =>
                idx === activeIdx ? { ...q, corners: snap.corners, aspectSnap: snap.aspectSnap } : q,
              ),
            );
          }
          cornersSnapshotRef.current = null;
          setEditingCorners(false);
          return;
        }
        if (retakeTargetIdx !== null) {
          setRetakeTargetIdx(null);
          setActiveIdx(retakeTargetIdx);
          return;
        }
        stopCamera();
        onClose();
        return;
      }
      // Arrow keys nudge the selected crop corner while editing.
      if (editingCorners && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        const step = e.shiftKey ? 0.001 : 0.005;
        if (e.key === 'ArrowLeft') nudgeRef.current(-step, 0);
        else if (e.key === 'ArrowRight') nudgeRef.current(step, 0);
        else if (e.key === 'ArrowUp') nudgeRef.current(0, -step);
        else nudgeRef.current(0, step);
        return;
      }
      if (activeIdx !== null || showBatchGrid) return;
      if (e.repeat) return;
      const isVolumeKey =
        e.key === 'AudioVolumeUp' ||
        e.key === 'AudioVolumeDown' ||
        e.key === 'VolumeUp' ||
        e.key === 'VolumeDown' ||
        e.code === 'VolumeUp' ||
        e.code === 'VolumeDown';
      // Volume keys always shutter (checked BEFORE the focus guard, which
      // is Space/Enter-only semantics — after tapping a control, focus sits
      // on it and previously killed the volume shutter entirely).
      if (isVolumeKey) {
        e.preventDefault();
        handleShutterClick();
        return;
      }
      const target = e.target as HTMLElement | null;
      // Space/Enter on a focused control must activate THAT control.
      if (target?.closest?.('button, a, input, textarea, select, [contenteditable="true"]')) return;
      if (e.code === 'Space' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        handleShutterClick();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isOpen,
    activeIdx,
    showBatchGrid,
    confirmDiscardBatch,
    retakeTargetIdx,
    handleShutterClick,
    comparingOriginal,
    editingCorners,
    onClose,
    stopCamera,
  ]);

  const activePage = activeIdx !== null ? queue[activeIdx] || null : null;

  const refreshActivePage = async (patch: Partial<QueuedPage>) => {
    if (activeIdx === null || !queue[activeIdx]) return;
    const targetIdx = activeIdx;
    const seq = ++refreshSeqRef.current;
    const current = { ...queue[targetIdx], ...patch };
    setBusy(true);
    try {
      const res = await processPageItem(current);
      // Discard stale completions (rapid slider drags) so an older, slower
      // render cannot overwrite the newest settings.
      if (seq !== refreshSeqRef.current) return;
      setQueue((prev) =>
        prev.map((q, idx) => {
          // Stale-index guard: if pages were moved/removed during the await,
          // targetIdx may now hold a different page — never overwrite it
          // with this snapshot.
          if (idx === targetIdx && q.id !== current.id) return q;
          return idx === targetIdx
            ? {
                ...current,
                processedUrl: res.url,
                bytes: res.bytes,
                lineBoxes: res.lineBoxes,
                detectedQr: res.detectedQr,
              }
            : q;
        })
      );
    } catch {
      if (seq === refreshSeqRef.current) {
        onToast(
          language === 'id' ? 'Gagal memperbarui halaman.' : 'Could not update that page.'
        );
      }
    } finally {
      if (seq === refreshSeqRef.current) setBusy(false);
    }
  };

  const applyFilterToAllPages = async () => {
    if (!activePage || queue.length < 2) return;
    setBusy(true);
    try {
      // Sequential: Promise.all here allocated every page's buffers up front
      // while they queued behind the serialized worker (OOM on 2GB devices).
      const updated: QueuedPage[] = [];
      for (const q of queue) {
        const next = {
          ...q,
          filter: activePage.filter,
          removeShadows: activePage.removeShadows,
          autoWhiteBalance: activePage.autoWhiteBalance,
          deGlare: activePage.deGlare,
        };
        const res = await processPageItem(next);
        updated.push({
          ...next,
          processedUrl: res.url,
          bytes: res.bytes,
          lineBoxes: res.lineBoxes,
        });
      }
      setQueue(updated);
      onToast(
        language === 'id'
          ? `Preset diterapkan ke ${updated.length} halaman.`
          : `Applied preset to all ${updated.length} pages.`
      );
    } catch {
      onToast(
        language === 'id' ? 'Gagal menerapkan preset ke semua halaman.' : 'Could not apply preset to all pages.'
      );
    } finally {
      setBusy(false);
    }
  };

  const applyBoundsToAllPages = async () => {
    if (!activePage || queue.length < 2) return;
    setBusy(true);
    try {
      const targetCorners = activePage.corners;
      const targetSnap = activePage.aspectSnap;
      // Sequential (same OOM rationale as applyFilterToAllPages).
      const updated: QueuedPage[] = [];
      for (const q of queue) {
        const next = {
          ...q,
          corners: targetCorners,
          aspectSnap: targetSnap,
          warped: true,
        };
        const res = await processPageItem(next);
        updated.push({
          ...next,
          processedUrl: res.url,
          bytes: res.bytes,
        });
      }
      setQueue(updated);
      setEditingCorners(false);
      onToast(
        language === 'id'
          ? `Batas 4 sudut diterapkan ke ${updated.length} halaman.`
          : `Applied 4-corner bounds to ${updated.length} pages.`
      );
    } catch {
      onToast(
        language === 'id' ? 'Gagal menerapkan batas ke semua halaman.' : 'Could not apply bounds to all pages.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleUploadImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) {
      // Picker cancelled: drop any retake-back intent set by the button.
      idRetakeBackRef.current = false;
      return;
    }
    // Sequential (preserves order, avoids stale-closure races) and each file
    // is EXIF-normalized once at ingest so downstream canvas code can trust
    // dimensions === drawn pixels in every browser.
    for (const file of files) {
      if (file.size > 32 * 1024 * 1024) {
        onToast(
          language === 'id'
            ? 'Gambar terlalu besar (maks 32 MB).'
            : 'Image too large (max 32 MB).'
        );
        continue;
      }
      try {
        const normalized = await normalizeImageBlobToDataUrl(file);
        await enqueueRef.current(normalized);
      } catch {
        try {
          const legacy = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          });
          await enqueueRef.current(legacy);
        } catch {
          onToast(
            language === 'id' ? 'Gagal membuka gambar.' : 'Could not open that image.',
          );
        }
      }
    }
  };

  const handleCornerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingCorner === null || !cropStageRef.current || !activePage) return;
    const rect = cropStageRef.current.getBoundingClientRect();
    let nx = Math.min(0.98, Math.max(0.02, (e.clientX - rect.left) / rect.width));
    let ny = Math.min(0.98, Math.max(0.02, (e.clientY - rect.top) / rect.height));
    if (magneticSnap) {
      if (nx < 0.055) nx = 0.04;
      if (nx > 0.945) nx = 0.96;
      if (ny < 0.055) ny = 0.04;
      if (ny > 0.945) ny = 0.96;
    }
    const nextCorners = [...activePage.corners] as [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
    nextCorners[draggingCorner] = { x: nx, y: ny };
    setQueue((prev) => prev.map((q, idx) => (idx === activeIdx ? { ...q, corners: nextCorners } : q)));
  };

  const nudgeSelectedCorner = (dx: number, dy: number) => {
    if (activeIdx === null || !activePage) return;
    const nextCorners = [...activePage.corners] as [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
    const cur = nextCorners[selectedCornerIdx];
    nextCorners[selectedCornerIdx] = {
      x: Math.min(0.98, Math.max(0.02, Number((cur.x + dx).toFixed(4)))),
      y: Math.min(0.98, Math.max(0.02, Number((cur.y + dy).toFixed(4)))),
    };
    setQueue((prev) => prev.map((q, idx) => (idx === activeIdx ? { ...q, corners: nextCorners } : q)));
  };
  nudgeRef.current = nudgeSelectedCorner;

  const moveQueuePage = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= queue.length) return;
    setQueue((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
    if (activeIdx === idx) setActiveIdx(target);
    else if (activeIdx === target) setActiveIdx(idx);
  };

  const removeQueuePage = (idx: number) => {
    const removedItem = queue[idx];
    if (!removedItem) return;
    // Deleting the ID front must not leave a stale back side attached to
    // the next front capture. Stash it so Undo can restore the pair.
    const stashedBack = mode === 'id_card' && idx === 0 ? backIdRaw : undefined;
    if (mode === 'id_card' && idx === 0) setBackIdRaw(null);
    setLastRemoved({ item: removedItem, index: idx, backIdRaw: stashedBack });
    setQueue((prev) => prev.filter((_, i) => i !== idx));
    if (activeIdx === idx) {
      setActiveIdx(null);
      // Leaving the page that was being crop-edited must not leak its
      // snapshot onto the next page the user opens.
      setEditingCorners(false);
      setDraggingCorner(null);
      cornersSnapshotRef.current = null;
    } else if (activeIdx !== null && activeIdx > idx) {
      setActiveIdx(activeIdx - 1);
    }
    if (queue.length === 1) {
      // Queue becomes empty: a stale recovered-draft banner must not offer
      // to resurrect pages the user just deleted one by one.
      draftFetchSeqRef.current++;
      setSavedDraft(null);
    }
  };

  const undoRemovePage = () => {
    if (!lastRemoved) return;
    const { item, index, backIdRaw: stashedBack } = lastRemoved;
    const insertAt = Math.min(index, queue.length);
    setQueue((prev) => {
      const copy = [...prev];
      copy.splice(Math.min(index, copy.length), 0, item);
      return copy;
    });
    if (stashedBack !== undefined) setBackIdRaw(stashedBack);
    if (activeIdx !== null && insertAt <= activeIdx) {
      setActiveIdx(activeIdx + 1);
    }
    setLastRemoved(null);
  };

  const duplicateActivePage = () => {
    if (activeIdx === null || !activePage) return;
    const clone: QueuedPage = {
      ...activePage,
      id: `qp-${Date.now()}-dup`,
    };
    setQueue((prev) => {
      const copy = [...prev];
      copy.splice(activeIdx + 1, 0, clone);
      return copy;
    });
    setActiveIdx(activeIdx + 1);
    onToast(language === 'id' ? 'Halaman diduplikasi.' : 'Page duplicated.');
  };

  const handleSplitActivePage = async (axis: 'vertical' | 'horizontal') => {
    if (activeIdx === null || !activePage) return;
    const targetId = activePage.id;
    const targetIdx = activeIdx;
    setEditingCorners(false);
    setDraggingCorner(null);
    cornersSnapshotRef.current = null;
    setBusy(true);
    try {
      // Split the RAW image and reset geometry: halves must not inherit the
      // parent's warped/corners/filter state (that re-warped an already
      // processed half with full-page corners on the next edit).
      const [partA, partB] = await splitPageGeneric(activePage.rawUrl, axis);
      const baseConfig = {
        ...activePage,
        warped: false,
        corners: DEFAULT_CORNERS.map((c) => ({ ...c })) as [CornerPoint, CornerPoint, CornerPoint, CornerPoint],
        aspectSnap: 'free' as AspectSnapPreset,
        rotation: 0,
        fineAngle: 0,
      };
      const processedA = await processPageItem({ ...baseConfig, rawUrl: partA });
      const processedB = await processPageItem({ ...baseConfig, rawUrl: partB });
      const dimsOf = (url: string) => probeImageSize(url);
      const dimsA = await dimsOf(partA);
      const dimsB = await dimsOf(partB);
      const itemA: QueuedPage = {
        ...baseConfig,
        id: `${activePage.id}-a`,
        rawUrl: partA,
        rawWidth: dimsA.width,
        rawHeight: dimsA.height,
        processedUrl: processedA.url,
        bytes: processedA.bytes,
        lineBoxes: processedA.lineBoxes,
        detectedQr: processedA.detectedQr,
      };
      const itemB: QueuedPage = {
        ...baseConfig,
        id: `${activePage.id}-b`,
        rawUrl: partB,
        rawWidth: dimsB.width,
        rawHeight: dimsB.height,
        processedUrl: processedB.url,
        bytes: processedB.bytes,
        lineBoxes: processedB.lineBoxes,
        detectedQr: processedB.detectedQr,
      };
      let applied = false;
      setQueue((prev) => {
        // Stale-index guard: queue changed during the awaits — only splice
        // when the original page still sits at the captured index.
        if (!prev[targetIdx] || prev[targetIdx].id !== targetId) return prev;
        applied = true;
        const copy = [...prev];
        copy.splice(targetIdx, 1, itemA, itemB);
        return copy;
      });
      if (applied) {
        onToast(language === 'id' ? 'Halaman dibelah menjadi 2.' : 'Split page into 2.');
      } else {
        onToast(
          language === 'id'
            ? 'Halaman berubah saat dibelah — dibatalkan.'
            : 'Page changed while splitting — cancelled.'
        );
      }
    } catch {
      onToast(
        language === 'id' ? 'Gagal membelah halaman.' : 'Could not split that page.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      onToast(language === 'id' ? `${label} disalin.` : `${label} copied.`);
    } catch {
      onToast(
        language === 'id' ? 'Tidak dapat menyalin (izin papan klip?).' : 'Could not copy (clipboard permission?).'
      );
    }
  };

  const downloadTextFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const requestOfflineGps = () => {
    if (!navigator.geolocation) {
      onToast(language === 'id' ? 'Layanan lokasi tidak tersedia.' : 'Geolocation unavailable.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = `${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)}`;
        stampSyncRef.current.gps = coords;
        setStampGps(coords);
        refreshActivePage({});
      },
      () => {
        onToast(language === 'id' ? 'Izin lokasi tidak tersedia.' : 'Location permission denied.');
      },
      { timeout: 4000 }
    );
  };

  const handleSaveAll = async () => {
    if (queue.length === 0) return;
    setBusy(true);
    try {
      let finalEntries: Array<{ url: string; caption: string }> = queue.map((q) => ({
        url: q.processedUrl,
        caption: q.caption,
      }));

      if (mode === 'buku') {
        // Split EVERY queued spread (the old code only split a single-page
        // queue, silently saving multi-page book batches unsplit).
        const splitEntries: Array<{ url: string; caption: string }> = [];
        for (const entry of finalEntries) {
          const [left, right] = await splitBookSpread(entry.url, bookGutterBrighten);
          if (bookRtlOrder) {
            splitEntries.push({ url: right, caption: entry.caption || 'Page R' });
            splitEntries.push({ url: left, caption: entry.caption || 'Page L' });
          } else {
            splitEntries.push({ url: left, caption: entry.caption || 'Page L' });
            splitEntries.push({ url: right, caption: entry.caption || 'Page R' });
          }
        }
        finalEntries = splitEntries;
      }

      // Sequential thumbnails: Promise.all decoded every page concurrently
      // (20 full-res decodes just for width/height — OOM on 2GB devices).
      const pages: DocumentItem['pages'] = [];
      let firstThumbUrl = '';
      for (let idx = 0; idx < finalEntries.length; idx++) {
        const entry = finalEntries[idx];
        const thumb = await makeThumbnail300(entry.url);
        if (idx === 0) firstThumbUrl = thumb.thumbUrl;
        const baseText =
          mode === 'rumus'
            ? `${mathInput} => ${mathSolution.result}`
            : mode === 'translate'
              ? `${translateSource} -> ${translateOfflineText(translateSource, translateDir)}`
              : ocrText || `${title} (${mode})`;
        const combinedOcr = entry.caption.trim() ? `${entry.caption.trim()} — ${baseText}` : baseText;
        pages.push({
          id: `pg-${Date.now()}-${idx}`,
          pageIndex: idx,
          imageDataUrl: entry.url,
          ocrText: combinedOcr,
          width: thumb.width,
          height: thumb.height,
        });
      }
      const firstThumb = { thumbUrl: firstThumbUrl };
      const totalBytes = finalEntries.reduce((acc, u) => acc + estimateDataUrlBytes(u.url), 0);

      const newDoc: DocumentItem = {
        id: `doc-${Date.now()}`,
        folderId: activeFolderId,
        title: title.trim() || `Scan_${Date.now()}`,
        kind: 'scan',
        scanMode: mode,
        orientation,
        pageCount: pages.length,
        sizeBytes: totalBytes,
        thumbDataUrl: firstThumb.thumbUrl,
        pages,
        isLocked: false,
        starred: false,
        deletedAt: null,
        lastOpenedAt: Date.now(),
        createdAt: Date.now(),
      };

      await onSaveDocument(newDoc);
      // Draft clear in its own try: a failure here must not report a
      // successful document save as failed (which invited duplicate saves).
      try {
        await setMeta('draft_scan_session', null);
      } catch {
        /* draft will be cleared by the empty-queue effect / next open */
      }
      draftFetchSeqRef.current++;
      setSavedDraft(null);
      onToast(
        language === 'id'
          ? `${pages.length} halaman disimpan ke Brankas!`
          : `${pages.length} page(s) saved to Vault!`
      );
      onClose();
    } catch {
      // A failed save (e.g. IndexedDB quota) must never fail silently.
      onToast(
        language === 'id'
          ? 'Gagal menyimpan — penyimpanan penuh? Coba lagi.'
          : 'Save failed — storage full? Please try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  const totalBatchBytes = useMemo(() => queue.reduce((sum, item) => sum + item.bytes, 0), [queue]);
  const structuredFields = useMemo(() => parseStructuredDocumentFields(ocrText), [ocrText]);

  if (!isOpen) return null;

  const persistHud = (patch: Partial<AppSettings>) => {
    onUpdateSettings({ ...settings, ...patch });
  };

  const cycleOrientation = () => {
    const order: ScanOrientation[] = ['auto', 'horizontal', 'vertical'];
    const next = order[(order.indexOf(orientation) + 1) % order.length];
    setOrientation(next);
    persistHud({ scanOrientation: next });
  };

  const cycleTimer = () => {
    const order: Array<0 | 3 | 5> = [0, 3, 5];
    const next = order[(order.indexOf(timerSec) + 1) % order.length];
    setTimerSec(next);
    persistHud({ timerSeconds: next });
  };

  const cycleKisi = () => {
    const order: KisiPattern[] = ['3x3', 'frame', 'cross', 'off'];
    const next = order[(order.indexOf(kisiPattern) + 1) % order.length];
    setKisiPattern(next);
    persistHud({ showGridKisi: next !== 'off' });
  };

  const cycleSessionQuality = () => {
    const order: ScanQuality[] = ['eco', 'balanced', 'hd'];
    const next = order[(order.indexOf(sessionQuality) + 1) % order.length];
    setSessionQuality(next);
    persistHud({ scanQuality: next });
  };

  const draggedPt = draggingCorner !== null && activePage ? activePage.corners[draggingCorner] : null;

  // One plain-language coaching hint at a time (priority ordered), rendered
  // in a non-occluding strip above the shutter deck with aria-live.
  const captureHint: string | null = (() => {
    if (!cameraActive) return null;
    const idL = language === 'id';
    if (!telemetry) return idL ? 'Arahkan kamera ke dokumen' : 'Point the camera at a document';
    if (telemetry.lowLight)
      return idL ? 'Terlalu gelap — cari cahaya atau ketuk Isi' : 'Too dark — find more light or tap Fill';
    if (telemetry.glareRatio > 0.08)
      return idL ? 'Silau — miringkan HP sedikit' : 'Glare — tilt the phone a little';
    if (telemetry.blurStatus === 'blurry') return idL ? 'Tahan tetap' : 'Hold steady';
    const q = telemetry.detectedQuad;
    let area2 = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i];
      const b = q[(i + 1) % 4];
      area2 += a.x * b.y - b.x * a.y;
    }
    const quadArea = Math.abs(area2 / 2);
    if (telemetry.quadConfidence >= 0.35 && quadArea < 0.3)
      return idL ? 'Dekatkan kamera — paskan halaman di bingkai' : 'Move closer — fit the page in the frame';
    if (q.some((c) => c.x < 0.03 || c.x > 0.97 || c.y < 0.03 || c.y > 0.97))
      return idL ? 'Mundurkan sedikit' : 'Move back a little';
    if (hasGyroData && !isLevelSteady) return idL ? 'Luruskan HP' : 'Straighten the phone';
    if (telemetry.quadConfidence >= 0.55) return idL ? 'Siap — tahan sebentar' : 'Ready — hold steady';
    return idL ? 'Sejajarkan halaman dengan bingkai' : 'Align the page in the frame';
  })();

  // Default-camera layout: in capture view the viewfinder fills the whole
  // screen and the HUD/controls float over it (translucent overlays); in
  // inspector/batch views the chrome returns to normal flow.
  const isCaptureView = !showBatchGrid && (activePage === null || activeIdx === null);
  const paperBaseAR = defaultPaperSize === 'F4' ? 1.5349 : defaultPaperSize === 'Letter' ? 1.2941 : 1.4142;
  const paperGuideAR = isLandscapeTarget ? paperBaseAR : 1 / paperBaseAR;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={language === 'id' ? 'Studio Pemindai' : 'Scanner Studio'}
      className={
        isCaptureView
          ? // Capture: safe-areas applied exactly once (HUD top / deck
            // bottom / side vars below); root itself stays full-bleed.
            'fixed inset-0 z-50 flex flex-col bg-[#000000] text-[#f9f8f9] select-none pl-[var(--sal)] pr-[var(--sar)]'
          : 'fixed inset-0 z-50 flex flex-col bg-[#000000] text-[#f9f8f9] select-none pb-[var(--sab)] pt-[var(--sat)]'
      }
    >
      {flashPulse && <div className="pointer-events-none fixed inset-0 z-[60] bg-white/80" />}

      {/* Top Camera HUD */}
      <div
        className={
          isCaptureView
            ? 'absolute inset-x-0 top-0 z-40 flex items-center justify-between gap-2 px-3 py-2 pt-[calc(0.5rem+var(--sat))] pl-[calc(0.75rem+var(--sal))] pr-[calc(0.75rem+var(--sar))] bg-gradient-to-b from-black/75 via-black/35 to-transparent lg:left-1/2 lg:right-auto lg:w-[min(100vw,900px)] lg:-translate-x-1/2'
            : 'flex items-center justify-between gap-2 px-3 py-2 border-b border-[#1d1d1d] bg-[#0b0b0b]'
        }
      >
        <button
          type="button"
          onClick={() => {
            stopCamera();
            onClose();
          }}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[#d6d6d5] bg-[#000000]/60 hover:bg-[#161616] shrink-0"
          aria-label={language === 'id' ? 'Tutup Studio' : 'Close Studio'}
        >
          <X className="w-5 h-5" />
        </button>

        {/* Pro Cam HUD Controls */}
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={cycleFlashMode}
            className={`min-h-[36px] px-3 rounded-full text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap ${
              flashMode !== 'off'
                ? 'bg-[#ededed] text-[#040404]'
                : 'border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]'
            }`}
            aria-label={`Flash mode: ${flashMode}`}
          >
            <Flashlight className="w-3.5 h-3.5" />
            {flashMode === 'off'
              ? language === 'id'
                ? 'Mati'
                : 'Off'
              : flashMode === 'led'
                ? 'LED'
                : language === 'id'
                  ? 'Isi'
                  : 'Fill'}
          </button>

          <button
            type="button"
            onClick={cycleEvBias}
            className={`min-h-[36px] px-3 rounded-full text-[11px] font-mono font-medium inline-flex items-center gap-1 whitespace-nowrap ${
              evBias !== 0 ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]'
            }`}
            aria-label={`Exposure EV: ${evBias > 0 ? '+1' : evBias < 0 ? '-1' : '0'}`}
          >
            <SunMedium className="w-3.5 h-3.5" />
            {evBias === 0 ? 'EV' : evBias > 0 ? '+1' : '-1'}
          </button>

          <button
            type="button"
            onClick={cycleTimer}
            className={`min-h-[36px] px-3 rounded-full text-[11px] font-mono font-medium inline-flex items-center gap-1 whitespace-nowrap ${
              timerSec > 0 ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]'
            }`}
            aria-label={`Timer: ${timerSec > 0 ? `${timerSec}s` : 'off'}`}
          >
            <Timer className="w-3.5 h-3.5" />
            {timerSec > 0 ? `${timerSec}s` : language === 'id' ? 'Mati' : 'Off'}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !autoCapture;
              setAutoCapture(next);
              persistHud({ autoCaptureSteady: next });
            }}
            className={`min-h-[36px] px-3 rounded-full text-[11px] font-medium whitespace-nowrap ${
              autoCapture ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]'
            }`}
            aria-pressed={autoCapture}
            aria-label={language === 'id' ? 'Tangkap otomatis' : 'Auto capture'}
          >
            Auto
          </button>

          <button
            type="button"
            onClick={cycleOrientation}
            className="min-h-[36px] px-3 rounded-full border border-[#1d1d1d] bg-[#000000] text-[#f9f8f9] text-[11px] font-medium whitespace-nowrap"
            aria-label={`Scan orientation: ${orientation}`}
          >
            {orientation === 'auto'
              ? language === 'id'
                ? 'Otomatis'
                : 'Auto-Ori'
              : orientation === 'horizontal'
                ? 'Horiz'
                : 'Vert'}
          </button>

          <button
            type="button"
            onClick={cycleKisi}
            className={`min-h-[36px] px-3 rounded-full text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap ${
              kisiPattern !== 'off'
                ? 'bg-[#ededed] text-[#040404]'
                : 'border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]'
            }`}
            aria-label={`Grid: ${kisiPattern}`}
          >
            <Grid3x3 className="w-3.5 h-3.5" />
            {kisiPattern === 'off' ? (language === 'id' ? 'Kisi' : 'Grid') : kisiPattern}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !suaraOn;
              setSuaraOn(next);
              persistHud({ shutterSoundSuara: next });
            }}
            className={`min-h-[36px] px-3 rounded-full text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap ${
              suaraOn ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]'
            }`}
            aria-label="Shutter Sound"
            aria-pressed={suaraOn}
          >
            {suaraOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            {language === 'id' ? 'Suara' : 'Sound'}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !ukurRataOn;
              setUkurRataOn(next);
              persistHud({ showLevelUkurRata: next });
            }}
            className={`min-h-[36px] px-3 rounded-full text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap ${
              ukurRataOn ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]'
            }`}
            aria-label={language === 'id' ? 'Ukur Rata Leveler' : 'Leveler'}
            aria-pressed={ukurRataOn}
          >
            <Compass className="w-3.5 h-3.5" />
            {language === 'id' ? 'Rata' : 'Level'}
          </button>

          <button
            type="button"
            onClick={cycleSessionQuality}
            className="min-h-[36px] px-3 rounded-full border border-[#1d1d1d] bg-[#000000] text-[#a3cfff] text-[11px] font-mono uppercase whitespace-nowrap"
            aria-label={`Scan quality: ${sessionQuality}`}
          >
            {sessionQuality === 'balanced' ? 'BAL' : sessionQuality.toUpperCase()}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={triggerSampleCapture}
            className="min-h-[36px] px-3 rounded-full border border-[#1d1d1d] bg-[#000000] text-[#a3cfff] text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-40"
            aria-label={language === 'id' ? 'Contoh jepretan' : 'Sample capture'}
          >
            <Sparkles className="w-3.5 h-3.5" />
            {language === 'id' ? 'Sampel' : 'Sample'}
          </button>
        </div>

        {queue.length > 0 ? (
          <button
            type="button"
            disabled={busy}
            onClick={handleSaveAll}
            className="min-h-[40px] px-4 rounded-full bg-[#ededed] hover:bg-white text-[#040404] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Check className="w-4 h-4" />
            {language === 'id' ? `Simpan (${queue.length})` : `Save (${queue.length})`}
          </button>
        ) : (
          <div className="w-10 shrink-0" />
        )}
      </div>

      {/* Main Viewfinder, Batch Grid Overview, or Page Inspector */}
      <div
        className={
          isCaptureView
            ? `flex-1 min-h-0 relative overflow-hidden lg:mx-auto lg:w-full ${
                isLandscapeTarget ? 'lg:max-w-[min(100vw,160dvh)]' : 'lg:max-w-[min(100vw,75dvh)]'
              }`
            : 'flex-1 overflow-y-auto flex flex-col items-center justify-center p-3 gap-2.5'
        }
      >
        {showBatchGrid ? (
          /* Batch Grid Overview Modal View */
          <div className="w-full max-w-2xl border border-[#1d1d1d] bg-[#0b0b0b] p-4 space-y-4">
            <div className="flex items-center justify-between border-b border-[#1d1d1d] pb-3">
              <div>
                <h3 className="text-sm font-medium text-[#f9f8f9]">
                  {language === 'id' ? `Semua Halaman Antrean (${queue.length})` : `Batch Overview (${queue.length} pages)`}
                </h3>
                <p className="text-xs font-mono text-[#a3cfff] tabular-nums">{formatBytes(totalBatchBytes)}</p>
              </div>
              <div className="flex items-center gap-2">
                {!confirmDiscardBatch ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDiscardBatch(true)}
                    className="px-3 py-1.5 rounded-full border border-[#1d1d1d] text-xs text-[#ef4444]"
                  >
                    {language === 'id' ? 'Buang Semua' : 'Discard Batch'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      setQueue([]);
                      setActiveIdx(null);
                      setShowBatchGrid(false);
                      setConfirmDiscardBatch(false);
                      // Full reset: stale undo/back/crop state must not
                      // resurrect discarded pages or pair an old ID back
                      // with the next front capture.
                      setLastRemoved(null);
                      setBackIdRaw(null);
                      setEditingCorners(false);
                      setDraggingCorner(null);
                      cornersSnapshotRef.current = null;
                      draftFetchSeqRef.current++;
                      setSavedDraft(null);
                      await setMeta('draft_scan_session', null).catch(() => {});
                    }}
                    className="px-3 py-1.5 rounded-full bg-[#ef4444] text-white text-xs font-medium"
                  >
                    {language === 'id' ? 'Konfirmasi Hapus' : 'Confirm Discard'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDiscardBatch(false);
                    setShowBatchGrid(false);
                  }}
                  className="px-3.5 py-1.5 rounded-full bg-[#ededed] text-[#040404] text-xs font-medium"
                >
                  {language === 'id' ? 'Selesai' : 'Done'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 max-h-[60vh] overflow-y-auto">
              {queue.map((pg, idx) => (
                <div key={pg.id} className="border border-[#1d1d1d] bg-[#000000] p-2 space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveIdx(idx);
                      setShowBatchGrid(false);
                    }}
                    className="block w-full aspect-[3/4] overflow-hidden bg-[#0b0b0b]"
                  >
                    <img src={pg.processedUrl} alt={`Page ${idx + 1}`} className="w-full h-full object-contain" />
                  </button>
                  <div className="flex items-center justify-between text-[10px] font-mono">
                    <span className="text-[#a3cfff] tabular-nums">
                      #{idx + 1} · {formatBytes(pg.bytes)}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeQueuePage(idx)}
                      className="text-[#ef4444]"
                      aria-label={`Remove page ${idx + 1}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : activePage === null || activeIdx === null ? (
          <div className="absolute inset-0 flex items-center justify-center [container-type:size]">
            {/* Banners float over the preview under the HUD (capture view is
                full-bleed; taps pass through except on the banners). */}
            <div className="absolute inset-x-3 top-[calc(68px+var(--sat))] z-30 space-y-2 pointer-events-none [&>*]:pointer-events-auto">
            {/* Resume Unsaved Draft Banner */}
            {savedDraft && queue.length === 0 && (
              <div className="w-full border border-[#1d1d1d] bg-[#0b0b0b] px-3 py-2 flex items-center justify-between gap-2 text-xs">
                <span className="text-[#e5e5e4]">
                  {language === 'id'
                    ? `Lanjutkan draf (${savedDraft.queue.length} hal)?`
                    : `Resume unsaved batch (${savedDraft.queue.length} pg)?`}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      draftFetchSeqRef.current++;
                      setSavedDraft(null);
                      await setMeta('draft_scan_session', null).catch(() => {});
                    }}
                    className="min-h-[36px] px-3 py-1.5 rounded-full border border-[#1d1d1d] text-[11px] text-[#d6d6d5]"
                  >
                    {language === 'id' ? 'Abaikan' : 'Dismiss'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const normalizedQueue = await normalizeDraftQueue(
                        savedDraft.queue,
                        savedDraft.mode,
                        defaultFilter,
                      );
                      if (normalizedQueue.length === 0) {
                        await setMeta('draft_scan_session', null).catch(() => {});
                        setSavedDraft(null);
                        return;
                      }
                      resumeGuardRef.current = true;
                      titleTouchedRef.current = true;
                      // Validate mode/title: a corrupt draft must not poison
                      // mode fallbacks or crash render with a non-string.
                      const validModes: ScanModeId[] = [
                        'document', 'id_card', 'extract_text', 'pas_foto', 'rumus',
                        'translate', 'buku', 'slide', 'papan_tulis', 'stempel_waktu',
                      ];
                      const resumeMode = validModes.includes(savedDraft.mode) ? savedDraft.mode : mode;
                      setMode(resumeMode);
                      setCameraFacing(resumeMode === 'pas_foto' ? 'user' : 'environment');
                      if (typeof savedDraft.title === 'string') setTitle(savedDraft.title);
                      if (savedDraft.pageMode === 'single' || savedDraft.pageMode === 'multi') {
                        setPageMode(savedDraft.pageMode);
                      }
                      setBackIdRaw(savedDraft.backIdRaw ?? null);
                      if (typeof savedDraft.idPrivacyWatermark === 'boolean') {
                        setIdPrivacyWatermark(savedDraft.idPrivacyWatermark);
                      }
                      if (
                        savedDraft.pasBg === '#DB1514' ||
                        savedDraft.pasBg === '#0052B4' ||
                        savedDraft.pasBg === '#FFFFFF'
                      ) {
                        setPasBg(savedDraft.pasBg);
                      }
                      if (
                        savedDraft.pasSize === '2x3' ||
                        savedDraft.pasSize === '3x4' ||
                        savedDraft.pasSize === '4x6' ||
                        savedDraft.pasSize === 'mix'
                      ) {
                        setPasSize(savedDraft.pasSize);
                      }
                      if (typeof savedDraft.bookGutterBrighten === 'boolean') {
                        setBookGutterBrighten(savedDraft.bookGutterBrighten);
                      }
                      if (typeof savedDraft.bookRtlOrder === 'boolean') {
                        setBookRtlOrder(savedDraft.bookRtlOrder);
                      }
                      if (savedDraft.stampCity !== undefined) setStampCity(savedDraft.stampCity);
                      if (savedDraft.stampFormat === 'locale' || savedDraft.stampFormat === 'iso') {
                        setStampFormat(savedDraft.stampFormat);
                      }
                      if (
                        savedDraft.stampCorner === 'bl' ||
                        savedDraft.stampCorner === 'br' ||
                        savedDraft.stampCorner === 'tl' ||
                        savedDraft.stampCorner === 'tr'
                      ) {
                        setStampCorner(savedDraft.stampCorner);
                      }
                      if (typeof savedDraft.stampGps === 'string') setStampGps(savedDraft.stampGps);
                      if (typeof savedDraft.ocrText === 'string') setOcrText(savedDraft.ocrText);
                      if (typeof savedDraft.ocrStats === 'string') setOcrStats(savedDraft.ocrStats);
                      if (typeof savedDraft.lowContrastWarn === 'boolean') {
                        setLowContrastWarn(savedDraft.lowContrastWarn);
                      }
                      if (typeof savedDraft.showLineBoxes === 'boolean') {
                        setShowLineBoxes(savedDraft.showLineBoxes);
                      }
                      if (typeof savedDraft.mathInput === 'string') {
                        setMathInput(savedDraft.mathInput);
                        setMathSolution(solveMathExpression(savedDraft.mathInput));
                      }
                      if (savedDraft.translateDir === 'id_to_en' || savedDraft.translateDir === 'en_to_id') {
                        setTranslateDir(savedDraft.translateDir);
                      }
                      if (typeof savedDraft.translateSource === 'string') {
                        setTranslateSource(savedDraft.translateSource);
                      }
                      setQueue(normalizedQueue);
                      setActiveIdx(0);
                      setSavedDraft(null);
                    }}
                    className="min-h-[36px] px-3.5 py-1.5 rounded-full bg-[#ededed] text-[#040404] text-[11px] font-medium"
                  >
                    {language === 'id' ? 'Pulihkan' : 'Resume'}
                  </button>
                </div>
              </div>
            )}

            {/* Low-RAM Batch Cap Safety Guard */}
            {isLowMemoryDevice && queue.length >= 15 && (
              <div className="w-full border border-[#1d1d1d] bg-[#0b0b0b] px-3 py-1.5 text-[11px] text-[#a3cfff] font-mono">
                {language === 'id'
                  ? `Penjaga RAM 2GB: Kompresi Eco otomatis aktif untuk batch besar (${queue.length} hal)`
                  : `2GB RAM Guard: Auto Eco compression active for large batch (${queue.length} pg)`}
              </div>
            )}

            {retakeTargetIdx !== null && (
              <div className="w-full border border-[#1d1d1d] bg-[#0b0b0b] px-3 py-1.5 flex items-center justify-between text-xs">
                <span className="text-[#a3cfff] font-mono">
                  {language === 'id'
                    ? `Ambil ulang Halaman ${retakeTargetIdx + 1}`
                    : `Retaking Page ${retakeTargetIdx + 1}`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setRetakeTargetIdx(null);
                    setActiveIdx(retakeTargetIdx);
                  }}
                  className="min-h-[36px] px-3 inline-flex items-center text-[#d6d6d5] hover:text-[#f9f8f9]"
                >
                  {language === 'id' ? 'Batal' : 'Cancel'}
                </button>
              </div>
            )}

            </div>

            {/* Blurred backdrop fill (decorative twin video): the stage box
                keeps the target aspect (3:4 / 16:9) so 1x FOV matches a
                stock camera; this fills the remaining screen area. */}
            {cameraActive && (
              <video
                ref={attachBackdropRef}
                autoPlay
                muted
                playsInline
                aria-hidden="true"
                style={{
                  transform: `scale(${zoomLevel}) scaleX(${cameraFacing === 'user' ? -1 : 1})`,
                }}
                className="pointer-events-none absolute inset-0 h-full w-full object-cover blur-2xl brightness-[0.55] saturate-[1.2]"
              />
            )}

            {/* Live Camera Stage — largest targetAR box fitting the screen;
                capture crops this exact box via stageBoxAR() (WYSIWYG). */}
            <div
              onClick={handleTapToFocus}
              onTouchStart={(e) => {
                if (e.touches.length === 2) {
                  const dx = e.touches[0].clientX - e.touches[1].clientX;
                  const dy = e.touches[0].clientY - e.touches[1].clientY;
                  pinchStartDistRef.current = Math.hypot(dx, dy);
                  pinchStartZoomRef.current = zoomLevel;
                }
              }}
              onTouchMove={(e) => {
                if (e.touches.length === 2 && pinchStartDistRef.current) {
                  const dx = e.touches[0].clientX - e.touches[1].clientX;
                  const dy = e.touches[0].clientY - e.touches[1].clientY;
                  const dist = Math.hypot(dx, dy);
                  applyZoom(pinchStartZoomRef.current * (dist / pinchStartDistRef.current));
                }
              }}
              onTouchEnd={() => {
                pinchStartDistRef.current = null;
              }}
              ref={stageRef}
              style={{
                aspectRatio: `${targetAR}`,
                width: `min(100cqw, calc(100cqh * ${targetAR}))`,
              }}
              className={`relative h-auto shrink-0 overflow-hidden bg-[#0b0b0b] [container-type:size] ${
                flashMode === 'fill'
                  ? 'shadow-[inset_0_0_0_4px_#ffffff]'
                  : flashMode === 'led'
                    ? 'shadow-[inset_0_0_0_2px_#a3cfff]'
                    : ''
              } flex items-center justify-center touch-none`}
            >
              {cameraActive ? (
                <video
                  ref={attachVideoRef}
                  autoPlay
                  muted
                  playsInline
                  style={{
                    // Front camera: mirror the PREVIEW only (capture stays raw
                    // so document text/IDs are never mirror-reversed).
                    // No CSS transition on the zoom transform: a 100ms lag
                    // made pinch/capture/tap-focus disagree mid-gesture.
                    transform: `scale(${zoomLevel}) scaleX(${cameraFacing === 'user' ? -1 : 1})`,
                    filter: evBias !== 0 ? `brightness(${1 + evBias * 0.16})` : undefined,
                  }}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="p-6 text-center space-y-3">
                  <Camera className="w-9 h-9 mx-auto text-[#f9f8f9]" />
                  <p className="text-xs text-[#d6d6d5] max-w-xs mx-auto leading-relaxed">
                    {cameraError ||
                      (language === 'id'
                        ? 'Aktifkan kamera atau impor dari galeri.'
                        : 'Enable live camera or import from gallery.')}
                  </p>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setCameraError(null);
                      void startCamera();
                    }}
                    className="min-h-[48px] px-5 rounded-full border border-[#1d1d1d] bg-[#000000] hover:border-[#3a3a3a] text-sm font-medium text-[#f9f8f9]"
                  >
                    {cameraError
                      ? language === 'id'
                        ? 'Coba Lagi'
                        : 'Retry Camera'
                      : language === 'id'
                        ? 'Nyalakan Kamera'
                        : 'Start Live Camera'}
                  </button>
                </div>
              )}

              {/* Live Worker 4-Corner Auto-Edge Quad Overlay */}
              {cameraActive && telemetry && telemetry.quadConfidence >= 0.35 && (
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 w-full h-full"
                >
                  <polygon
                    points={telemetry.detectedQuad
                      .map((c) => `${(cameraFacing === 'user' ? 1 - c.x : c.x) * 100},${c.y * 100}`)
                      .join(' ')}
                    fill="rgba(163, 207, 255, 0.08)"
                    stroke="#a3cfff"
                    strokeWidth="0.65"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              )}

              {/* Switchable Kisi Framing Guides */}
              {kisiPattern === '3x3' && (
                <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                  {Array.from({ length: 9 }).map((_, idx) => (
                    <div key={idx} className="border border-white/15" />
                  ))}
                </div>
              )}
              {kisiPattern === 'frame' && (
                <div className="pointer-events-none absolute inset-5 border border-dashed border-white/40" />
              )}
              {kisiPattern === 'cross' && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-full h-[1px] bg-white/20 absolute" />
                  <div className="h-full w-[1px] bg-white/20 absolute" />
                </div>
              )}

              {/* Paper guide for document-like modes (fit page inside) */}
              {(mode === 'document' ||
                mode === 'extract_text' ||
                mode === 'rumus' ||
                mode === 'translate' ||
                mode === 'stempel_waktu') && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div
                    style={{
                      aspectRatio: `${paperGuideAR}`,
                      width: `min(92cqw, calc(88cqh * ${paperGuideAR}))`,
                    }}
                    className="relative border-2 border-dashed border-white/35 flex items-end justify-center pb-1.5"
                  >
                    <span className="px-1.5 py-0.5 bg-[#000000]/70 text-[10px] font-mono text-white/70">
                      {defaultPaperSize} ·{' '}
                      {language === 'id' ? 'paskan halaman di dalam bingkai' : 'fit the page inside'}
                    </span>
                  </div>
                </div>
              )}

              {/* Mode-Specific Viewfinder Guides */}
              {mode === 'id_card' && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                  <div className="w-full max-w-[300px] lg:max-w-[340px] aspect-[1.586/1] border-2 border-dashed border-[#a3cfff]/80 flex items-end justify-center pb-2 bg-[#000000]/15">
                    <span className="px-2 py-0.5 bg-[#000000]/80 text-[10px] font-mono text-[#a3cfff]">
                      {queue.length > 0 && !backIdRaw ? 'BACK / BELAKANG (CR-80)' : 'FRONT / DEPAN (CR-80)'}
                    </span>
                  </div>
                </div>
              )}

              {mode === 'pas_foto' && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div
                    style={{
                      aspectRatio: pasSize === '3x4' || pasSize === 'mix' ? '3/4' : '2/3',
                      width: `min(86cqw, calc(78cqh * ${pasSize === '3x4' || pasSize === 'mix' ? 0.75 : 2 / 3}))`,
                    }}
                    className="relative border border-dashed border-[#a3cfff]/75 flex flex-col items-center justify-center"
                  >
                    <div className="w-24 h-32 rounded-full border border-[#a3cfff]/80 mb-2" />
                    <div className="w-32 h-10 border-t border-dashed border-[#a3cfff]/60" />
                    <span className="absolute top-1.5 text-[9px] font-mono text-[#a3cfff] bg-[#000000]/75 px-1.5">
                      {language === 'id' ? 'PANDUAN RUANG KEPALA' : 'HEADROOM GUIDE'}
                    </span>
                  </div>
                </div>
              )}

              {mode === 'buku' && (
                <>
                  <div className="pointer-events-none absolute inset-x-[4%] inset-y-[6%] border-2 border-dashed border-[#a3cfff]/70" />
                  <div className="pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 flex flex-col items-center justify-between py-2">
                  <span className="px-1.5 py-0.5 bg-[#000000]/80 text-[9px] font-mono text-[#a3cfff]">
                    SPINE / LIPATAN
                  </span>
                    <div className="w-[1.5px] flex-1 border-l-2 border-dashed border-[#a3cfff]/85 my-1" />
                  </div>
                </>
              )}

              {mode === 'slide' && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div
                    style={{ aspectRatio: '16/9', width: 'min(94cqw, calc(56cqh * 1.7778))' }}
                    className="relative border-2 border-dashed border-[#a3cfff]/70 flex items-end justify-center pb-1.5"
                  >
                    <span className="px-1.5 py-0.5 bg-[#000000]/70 text-[10px] font-mono text-[#a3cfff]">
                      16:9 · {language === 'id' ? 'paskan layar di dalam bingkai' : 'fit the screen inside'}
                    </span>
                  </div>
                </div>
              )}

              {mode === 'papan_tulis' && (
                <div className="pointer-events-none absolute inset-x-[5%] inset-y-[8%] border-2 border-dashed border-[#a3cfff]/70 flex items-end justify-center pb-1.5">
                  <span className="px-1.5 py-0.5 bg-[#000000]/70 text-[10px] font-mono text-[#a3cfff]">
                    {language === 'id' ? 'paskan papan di dalam bingkai' : 'fit the board inside'}
                  </span>
                </div>
              )}

              {/* Tap-to-Focus Reticle */}
              {focusPoint && (
                <div
                  style={{ left: `${focusPoint.xPct}%`, top: `${focusPoint.yPct}%` }}
                  className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 h-12 w-12 border ${
                    focusPoint.active ? 'border-[#a3cfff] scale-110' : 'border-white/50 scale-95'
                  } transition-all duration-150 flex items-center justify-center`}
                >
                  <Focus className="w-4 h-4 text-[#a3cfff]" />
                </div>
              )}

              {/* Dual-Axis Ukur Rata Spirit Level HUD (live camera only — it
                  sits centre-frame and must never occlude the placeholder) */}
              {ukurRataOn && cameraActive && (
                <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 flex flex-col items-center gap-1">
                  <div className="relative flex items-center justify-center w-36 h-10">
                    <div
                      style={{ transform: `rotate(${tiltDeg}deg)` }}
                      className={`w-32 h-0.5 transition-transform duration-75 ${
                        isLevelSteady ? 'bg-[#a3cfff]' : 'bg-[#ef4444]'
                      }`}
                    />
                    <div
                      className={`absolute h-6 w-6 rounded-full border ${
                        isLevelSteady ? 'border-[#a3cfff]' : 'border-white/60'
                      }`}
                    />
                    {/* Pitch bubble dot */}
                    <div
                      style={{ transform: `translate(${tiltDeg * 0.4}px, ${pitchDeg * 0.35}px)` }}
                      className={`absolute h-2 w-2 rounded-full ${
                        isLevelSteady ? 'bg-[#a3cfff]' : 'bg-[#ef4444]'
                      }`}
                    />
                  </div>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-mono font-medium bg-[#000000]/80 tabular-nums ${
                      isLevelSteady ? 'text-[#a3cfff]' : 'text-[#ef4444]'
                    }`}
                  >
                    {tiltDeg > 0 ? `+${tiltDeg}` : tiltDeg}° ·{' '}
                    {isLevelSteady
                      ? language === 'id'
                        ? 'RATA'
                        : 'LEVEL'
                      : language === 'id'
                        ? 'MIRING'
                        : 'TILTED'}
                  </span>
                </div>
              )}

              {/* Live Telemetry Top Overlay */}
              {cameraActive && (
                <div className="pointer-events-none absolute top-[calc(112px+var(--sat))] left-2 right-2 flex items-center justify-between gap-2 text-[10px] font-mono">
                  <span
                    className={`px-2 py-0.5 bg-[#000000]/80 ${
                      telemetry?.lowLight || telemetry?.blurStatus === 'blurry'
                        ? 'text-[#ef4444]'
                        : 'text-[#a3cfff]'
                    }`}
                  >
                    {telemetry?.lowLight
                      ? language === 'id'
                        ? 'Cahaya Redup'
                        : 'Low Light'
                      : telemetry?.blurStatus === 'blurry'
                        ? language === 'id'
                          ? 'Goyang / Blur'
                          : 'Hold Steady'
                        : language === 'id'
                          ? 'Fokus Tajam'
                          : 'Crisp Frame'}
                  </span>
                  <span className="px-2 py-0.5 bg-[#000000]/80 text-[#f9f8f9] tabular-nums">
                    {zoomLevel.toFixed(1)}x
                  </span>
                </div>
              )}

              {/* Countdown Overlay */}
              {countdown !== null && (
                <div className="absolute inset-0 bg-[#000000]/65 flex items-center justify-center">
                  <span className="text-6xl font-mono font-medium text-[#a3cfff] tabular-nums">{countdown}</span>
                </div>
              )}
            </div>

            {/* Default-camera bottom deck: mode ribbon, hint, zoom, page
                mode, tray and shutter float over the full-bleed preview. */}
            <div className="absolute inset-x-0 bottom-0 z-30 flex flex-col max-h-[62%] overflow-y-auto pointer-events-none [&>*]:pointer-events-auto bg-gradient-to-t from-black/85 via-black/45 to-transparent pt-10 pb-[var(--sab)]">
            {/* Scan Mode Ribbon — above the shutter, like a stock camera */}
            <div
              className="flex items-center gap-1.5 overflow-x-auto px-3 pb-2 lg:justify-center"
              role="radiogroup"
              aria-label={language === 'id' ? 'Mode pindai' : 'Scan mode'}
            >
        {SCAN_MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={mode === m.id}
            data-scan-mode={m.id}
            onClick={() => {
              setMode(m.id);
              // Switching modes aborts any in-flight ID front/back pairing:
              // a stale back must never attach to the next ID front.
              setBackIdRaw(null);
              idRetakeBackRef.current = false;
              // Pas Foto always wants the front camera; leaving it wants the
              // rear camera back (ribbon switches previously kept stale facing).
              const wantUser = m.id === 'pas_foto';
              const wantFacing = wantUser ? 'user' : 'environment';
              if (cameraFacing !== wantFacing) {
                setCameraFacing(wantFacing);
                if (cameraActive) void startCamera(wantFacing);
              }
            }}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 min-h-[34px] transition-colors ${
              mode === m.id
                ? 'bg-[#ededed] text-[#040404]'
                : 'border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5] hover:text-[#f9f8f9]'
            }`}
          >
            {language === 'id' ? m.idLabel : m.en}
          </button>
        ))}
      </div>

            {/* Coaching hint (one at a time, non-occluding, announced politely) */}
            {cameraActive && captureHint && (
              <div
                role="status"
                aria-live="polite"
                className="mx-3 text-center text-sm font-medium text-[#f9f8f9] bg-[#000000]/75 border border-[#2a2a2a] rounded-full px-4 py-2"
              >
                {captureHint}
              </div>
            )}

            {/* Digital Zoom Bar */}
            {cameraActive && (
              <div className="w-full flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] font-mono lg:justify-center lg:gap-3">
                <span className="inline-flex items-center gap-1 text-[#d6d6d5] bg-[#000000]/70 rounded-full px-2.5 py-1.5">
                  <ZoomIn className="w-3.5 h-3.5" />
                  {language === 'id' ? 'Perbesar' : 'Zoom'}
                </span>
                <div
                  className="flex items-center gap-1"
                  role="radiogroup"
                  aria-label={language === 'id' ? 'Tingkat perbesaran' : 'Zoom level'}
                >
                  {[1, 1.5, 2, 3].map((z) => (
                    <button
                      key={z}
                      type="button"
                      role="radio"
                      aria-checked={Math.abs(zoomLevel - z) < 0.2}
                      onClick={() => applyZoom(z)}
                      className={`min-h-[36px] px-3.5 py-1.5 rounded-full text-xs tabular-nums ${
                        Math.abs(zoomLevel - z) < 0.2
                          ? 'bg-[#ededed] text-[#040404]'
                          : 'border border-[#1d1d1d] bg-[#000000]/60 text-[#d6d6d5]'
                      }`}
                    >
                      {z}x
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Single-Page vs Multi-Page Mode Switcher + Batch Grid Trigger */}
            <div
              className="flex items-center justify-center gap-2 px-3"
              role="radiogroup"
              aria-label={language === 'id' ? 'Jumlah halaman' : 'Page count'}
            >
              <button
                type="button"
                role="radio"
                aria-checked={pageMode === 'single'}
                onClick={() => {
                  setPageMode('single');
                  persistHud({ scanPageMode: 'single' });
                }}
                className={`min-h-[36px] px-4 py-1.5 rounded-full text-xs font-medium whitespace-nowrap ${
                  pageMode === 'single'
                    ? 'bg-[#ededed] text-[#040404]'
                    : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                }`}
              >
                {language === 'id' ? '1 Halaman' : 'One Page'}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={pageMode === 'multi'}
                onClick={() => {
                  setPageMode('multi');
                  persistHud({ scanPageMode: 'multi' });
                }}
                className={`min-h-[36px] px-4 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                  pageMode === 'multi'
                    ? 'bg-[#ededed] text-[#040404]'
                    : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                {language === 'id' ? 'Multi-Halaman' : 'Multi-Page'}
              </button>
              {queue.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowBatchGrid(true)}
                  className="min-h-[36px] px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-xs text-[#a3cfff] inline-flex items-center gap-1"
                  aria-label="Open Batch Grid"
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span className="font-mono tabular-nums">{queue.length}</span>
                </button>
              )}
            </div>

            {/* Undo Remove Page Pill */}
            {lastRemoved && (
              <div className="w-full border border-[#1d1d1d] bg-[#0b0b0b] px-3 py-1.5 flex items-center justify-between text-xs">
                <span className="text-[#d6d6d5]">
                  {language === 'id' ? 'Halaman dihapus dari antrean.' : 'Page removed from batch.'}
                </span>
                <button
                  type="button"
                  onClick={undoRemovePage}
                  className="min-h-[36px] px-3 inline-flex items-center gap-1 text-[#a3cfff] font-medium"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {language === 'id' ? 'Urungkan' : 'Undo'}
                </button>
              </div>
            )}

            {/* Multi-Page Batch Thumbnail Tray */}
            {queue.length > 0 && (
              <div className="w-full bg-[#0b0b0b] border border-[#1d1d1d] p-2 flex items-center gap-2 overflow-x-auto">
                {queue.map((item, idx) => (
                  <div key={item.id} className="relative shrink-0 border border-[#2d2d2d] bg-[#000000] p-1 space-y-1">
                    <button
                      type="button"
                      onClick={() => setActiveIdx(idx)}
                      className="block overflow-hidden"
                    >
                      <img src={item.processedUrl} alt={`Page ${idx + 1}`} className="h-14 w-11 object-contain bg-[#000000]" />
                    </button>
                    <div className="flex items-center justify-between gap-0.5 text-[9px] font-mono">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveQueuePage(idx, -1)}
                        className="min-h-[28px] min-w-[28px] flex items-center justify-center text-[#d6d6d5] disabled:opacity-25 hover:text-[#f9f8f9]"
                        aria-label="Move Left"
                      >
                        <ArrowLeft className="w-3 h-3" />
                      </button>
                      <span className="tabular-nums text-[#a3cfff]">{idx + 1}</span>
                      <button
                        type="button"
                        disabled={idx === queue.length - 1}
                        onClick={() => moveQueuePage(idx, 1)}
                        className="min-h-[28px] min-w-[28px] flex items-center justify-center text-[#d6d6d5] disabled:opacity-25 hover:text-[#f9f8f9]"
                        aria-label="Move Right"
                      >
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeQueuePage(idx)}
                      className="absolute -top-1.5 -right-1.5 h-7 w-7 rounded-full bg-[#0b0b0b] border border-[#333333] text-xs flex items-center justify-center text-[#f9f8f9]"
                      aria-label={`Remove Page ${idx + 1}`}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Tactile Shutter Bar — Gallery | Shutter | Flip, like a stock camera */}
            <div className="sticky bottom-0 w-full flex items-center justify-between px-4 pt-2 pb-2 bg-gradient-to-t from-black/85 via-black/60 to-transparent lg:justify-center lg:gap-10">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-12 w-12 shrink-0 rounded-full bg-[#0b0b0b]/80 border border-[#3a3a3a] flex items-center justify-center text-[#f9f8f9] active:scale-95 transition-transform"
                aria-label={language === 'id' ? 'Impor dari galeri' : 'Import from gallery'}
              >
                <ImagePlus className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={handleShutterClick}
                className="relative h-16 w-16 rounded-full border-2 border-[#ededed] p-1.5 flex items-center justify-center active:scale-95 transition-transform"
                aria-label="Shutter"
              >
                {steadyProgress > 0 && (
                  <svg viewBox="0 0 36 36" className="absolute -inset-1 w-[72px] h-[72px] -rotate-90 pointer-events-none">
                    <circle
                      cx="18"
                      cy="18"
                      r="16.5"
                      fill="none"
                      stroke="#a3cfff"
                      strokeWidth="1.5"
                      strokeDasharray={`${steadyProgress} 100`}
                    />
                  </svg>
                )}
                <span className="h-full w-full rounded-full bg-[#ededed] block" />
              </button>

              <button
                type="button"
                onClick={toggleCameraFacing}
                className="h-12 w-12 shrink-0 rounded-full bg-[#0b0b0b]/80 border border-[#3a3a3a] flex items-center justify-center text-[#f9f8f9] active:scale-95 transition-transform"
                aria-label={language === 'id' ? 'Balik kamera' : 'Flip camera'}
              >
                <SwitchCamera className="w-5 h-5" />
              </button>
            </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple={pageMode === 'multi'}
              className="hidden"
              onChange={handleUploadImage}
            />
          </div>
        ) : (
          /* Post-Capture Page Inspector */
          <div className="w-full max-w-xl space-y-2.5">
            <div className="flex items-center gap-2">
              <input
                value={title}
                maxLength={120}
                aria-label={language === 'id' ? 'Judul dokumen' : 'Document title'}
                onChange={(e) => {
                  titleTouchedRef.current = true;
                  setTitle(e.target.value);
                }}
                className="flex-1 bg-[#0b0b0b] border border-[#1d1d1d] px-3.5 py-2 text-sm text-[#f9f8f9] focus:outline-none focus:border-[#a3cfff]"
                placeholder={language === 'id' ? 'Judul Dokumen' : 'Document Title'}
              />
              {pageMode === 'multi' && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingCorners(false);
                    setActiveIdx(null);
                  }}
                  className="min-h-[40px] px-4 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-xs font-medium text-[#a3cfff] whitespace-nowrap"
                >
                  + {language === 'id' ? 'Tambah Hal' : 'Add Page'}
                </button>
              )}
            </div>

            {/* Batch Stepper, Grid, Duplicate, Split & Retake Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border border-[#1d1d1d] bg-[#0b0b0b] px-3 py-1.5 text-xs font-mono">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={activeIdx === 0}
                  onClick={() => {
                    // Changing page abandons crop editing: its snapshot is
                    // bound to the previous page and must never apply here.
                    setEditingCorners(false);
                    setDraggingCorner(null);
                    cornersSnapshotRef.current = null;
                    setActiveIdx((i) => (i !== null && i > 0 ? i - 1 : i));
                  }}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center text-[#d6d6d5] disabled:opacity-30"
                  aria-label={language === 'id' ? 'Halaman sebelumnya' : 'Previous page'}
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="tabular-nums text-[#f9f8f9]">
                  {activeIdx + 1} / {queue.length}
                </span>
                <button
                  type="button"
                  disabled={activeIdx >= queue.length - 1}
                  onClick={() => {
                    setEditingCorners(false);
                    setDraggingCorner(null);
                    cornersSnapshotRef.current = null;
                    setActiveIdx((i) => (i !== null && i < queue.length - 1 ? i + 1 : i));
                  }}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center text-[#d6d6d5] disabled:opacity-30"
                  aria-label={language === 'id' ? 'Halaman berikutnya' : 'Next page'}
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <span className="text-[#a3cfff] tabular-nums">
                {formatBytes(totalBatchBytes)} · {queue.length} pg
              </span>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowBatchGrid(true)}
                  className="px-2 py-1 rounded-full border border-[#1d1d1d] text-[10px] text-[#d6d6d5] hover:text-[#f9f8f9]"
                  title="Batch Grid"
                >
                  <LayoutGrid className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => handleSplitActivePage('vertical')}
                  className="px-2 py-1 rounded-full border border-[#1d1d1d] text-[10px] text-[#d6d6d5] hover:text-[#f9f8f9] inline-flex items-center gap-1"
                  title="Split Page Left/Right"
                >
                  <Columns className="w-3 h-3" />
                  {language === 'id' ? 'Belah' : 'Split'}
                </button>
                <button
                  type="button"
                  onClick={duplicateActivePage}
                  className="px-2 py-1 rounded-full border border-[#1d1d1d] text-[10px] text-[#d6d6d5] hover:text-[#f9f8f9] inline-flex items-center gap-1"
                  title="Duplicate Page"
                >
                  <CopyPlus className="w-3 h-3" />
                  {language === 'id' ? 'Duplikat' : 'Dup'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRetakeTargetIdx(activeIdx);
                    setActiveIdx(null);
                  }}
                  className="px-2 py-1 rounded-full border border-[#1d1d1d] text-[10px] text-[#d6d6d5] hover:text-[#f9f8f9] inline-flex items-center gap-1"
                  title="Retake This Page"
                >
                  <RefreshCw className="w-3 h-3" />
                  {language === 'id' ? 'Ulang' : 'Retake'}
                </button>
              </div>
            </div>

            {/* 4-Corner Interactive Stage + Precision D-pad + Aspect Snap OR Preview + Hold-to-Compare */}
            {editingCorners ? (
              <div className="space-y-2.5">
                <div
                  ref={cropStageRef}
                  onPointerMove={handleCornerPointerMove}
                  onPointerUp={() => setDraggingCorner(null)}
                  onPointerLeave={() => setDraggingCorner(null)}
                  style={{
                    // Stage box aspect === image aspect, so container-% ==
                    // image-% everywhere (drag, handles, SVG, loupe). The old
                    // max-h letterboxed the image and offset every coordinate.
                    aspectRatio: `${activePage.rawWidth ?? 600} / ${activePage.rawHeight ?? 800}`,
                    width: `min(100%, calc(38dvh * ${(activePage.rawWidth ?? 600) / (activePage.rawHeight ?? 800)}))`,
                  }}
                  className="relative mx-auto overflow-hidden bg-[#0b0b0b] border border-[#a3cfff] touch-none"
                >
                  <img
                    src={activePage.rawUrl}
                    alt="4-Corner Crop"
                    className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                  />
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="pointer-events-none absolute inset-0 w-full h-full"
                  >
                    <polygon
                      points={activePage.corners.map((c) => `${c.x * 100},${c.y * 100}`).join(' ')}
                      fill="rgba(163,207,255,0.12)"
                      stroke="#a3cfff"
                      strokeWidth="0.8"
                    />
                  </svg>

                  {/* 2.2x Magnifier Loupe while dragging any corner */}
                  {draggedPt && (
                    <div
                      style={{
                        left: draggedPt.x > 0.5 ? '12px' : 'auto',
                        right: draggedPt.x > 0.5 ? 'auto' : '12px',
                        top: '12px',
                        backgroundImage: `url(${activePage.rawUrl})`,
                        backgroundSize: '260% 260%',
                        backgroundPosition: `${draggedPt.x * 100}% ${draggedPt.y * 100}%`,
                      }}
                      className="pointer-events-none absolute z-20 h-24 w-24 border-2 border-[#a3cfff] bg-[#000000] shadow-xl flex items-center justify-center"
                    >
                      <div className="w-full h-[1px] bg-[#a3cfff]/80 absolute" />
                      <div className="h-full w-[1px] bg-[#a3cfff]/80 absolute" />
                    </div>
                  )}

                  {activePage.corners.map((c, cIdx) => (
                    <button
                      key={cIdx}
                      type="button"
                      onPointerDown={() => {
                        setSelectedCornerIdx(cIdx);
                        setDraggingCorner(cIdx);
                      }}
                      style={{ left: `${c.x * 100}%`, top: `${c.y * 100}%` }}
                      className={`absolute -translate-x-1/2 -translate-y-1/2 h-8 w-8 rounded-full border-2 shadow-lg cursor-grab active:cursor-grabbing ${
                        selectedCornerIdx === cIdx
                          ? 'bg-[#a3cfff] border-[#040404]'
                          : 'bg-[#ededed] border-[#040404]'
                      }`}
                      aria-label={`Corner ${cIdx + 1}`}
                    />
                  ))}
                </div>

                {/* Aspect Ratio Snap & Precision Nudge Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {(
                      [
                        ['free', 'Free'],
                        ['A4', 'A4'],
                        ['F4', 'F4'],
                        ['ktp', 'KTP'],
                        ['16x9', '16:9'],
                      ] as Array<[AspectSnapPreset, string]>
                    ).map(([snapId, snapLabel]) => (
                      <button
                        key={snapId}
                        type="button"
                        onClick={() => void refreshActivePage({ aspectSnap: snapId })}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-mono ${
                          activePage.aspectSnap === snapId
                            ? 'bg-[#ededed] text-[#040404]'
                            : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                        }`}
                      >
                        {snapLabel}
                      </button>
                    ))}
                  </div>

                  {/* 1px Corner Fine-Nudge D-pad */}
                  <div className="flex items-center gap-1 text-[10px] font-mono">
                    <span className="text-[#a3cfff] mr-1">C{selectedCornerIdx + 1}</span>
                    <button
                      type="button"
                      onClick={() => nudgeSelectedCorner(-0.005, 0)}
                      className="p-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b]"
                      aria-label="Nudge Left"
                    >
                      <ArrowLeft className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nudgeSelectedCorner(0, -0.005)}
                      className="p-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b]"
                      aria-label="Nudge Up"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nudgeSelectedCorner(0, 0.005)}
                      className="p-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b]"
                      aria-label="Nudge Down"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nudgeSelectedCorner(0.005, 0)}
                      className="p-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b]"
                      aria-label="Nudge Right"
                    >
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        const detected = await autoDetectImageCorners(activePage.rawUrl);
                        if (detected.confidence < 0.42) {
                          onToast(
                            language === 'id'
                              ? 'Tepi tidak terdeteksi — geser sudut secara manual.'
                              : 'Could not detect edges — drag the corners manually.',
                          );
                          return;
                        }
                        setQueue((prev) =>
                          prev.map((q, idx) => (idx === activeIdx ? { ...q, corners: detected.corners } : q))
                        );
                      }}
                      className="px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-xs text-[#a3cfff]"
                    >
                      {language === 'id' ? 'Deteksi Otomatis' : 'Auto Detect'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const full: [CornerPoint, CornerPoint, CornerPoint, CornerPoint] = [
                          { x: 0.02, y: 0.02 },
                          { x: 0.98, y: 0.02 },
                          { x: 0.98, y: 0.98 },
                          { x: 0.02, y: 0.98 },
                        ];
                        setQueue((prev) =>
                          prev.map((q, idx) => (idx === activeIdx ? { ...q, corners: full } : q))
                        );
                      }}
                      className="px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-xs text-[#d6d6d5]"
                    >
                      {language === 'id' ? 'Bingkai Penuh' : 'Full Frame'}
                    </button>
                    <button
                      type="button"
                      aria-pressed={magneticSnap}
                      onClick={() => setMagneticSnap((v) => !v)}
                      className={`px-3 py-1.5 rounded-full text-xs inline-flex items-center gap-1 ${
                        magneticSnap
                          ? 'bg-[#ededed] text-[#040404]'
                          : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                      }`}
                    >
                      <Magnet className="w-3 h-3" />
                      {language === 'id' ? 'Magnet' : 'Snap'}
                    </button>
                  </div>

                  {queue.length > 1 && (
                    <button
                      type="button"
                      onClick={applyBoundsToAllPages}
                      className="px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-xs text-[#a3cfff]"
                    >
                      {language === 'id' ? 'Terapkan Batas ke Semua' : 'Apply Bounds All'}
                    </button>
                  )}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      // Real cancel: restore the corners/snap captured when
                      // edit mode was entered (dragging mutates queue live).
                      const snap = cornersSnapshotRef.current;
                      if (snap && activeIdx !== null) {
                        setQueue((prev) =>
                          prev.map((q, idx) =>
                            idx === activeIdx ? { ...q, corners: snap.corners, aspectSnap: snap.aspectSnap } : q,
                          ),
                        );
                      }
                      cornersSnapshotRef.current = null;
                      setEditingCorners(false);
                    }}
                    className="flex-1 min-h-[48px] rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-sm font-medium"
                  >
                    {language === 'id' ? 'Batal' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      cornersSnapshotRef.current = null;
                      await refreshActivePage({ warped: true });
                      setEditingCorners(false);
                    }}
                    className="flex-1 min-h-[48px] rounded-full bg-[#ededed] text-[#040404] text-sm font-medium"
                  >
                    {language === 'id' ? 'Terapkan Potongan' : 'Apply Crop'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="relative overflow-hidden bg-[#0b0b0b] border border-[#1d1d1d] p-2">
                <div className="relative w-fit mx-auto">
                  <img
                    src={comparingOriginal ? activePage.rawUrl : activePage.processedUrl}
                    alt="Scan preview"
                    className="w-full max-h-[32vh] object-contain mx-auto block"
                  />
                  {mode === 'extract_text' && !comparingOriginal && showLineBoxes && activePage.lineBoxes && (
                    <div className="pointer-events-none absolute inset-0">
                      {activePage.lineBoxes.map((b, bIdx) => (
                        <div
                          key={bIdx}
                          style={{
                            left: `${b.x * 100}%`,
                            top: `${b.y * 100}%`,
                            width: `${b.w * 100}%`,
                            height: `${b.h * 100}%`,
                          }}
                          className="absolute border border-[#a3cfff]/80 bg-[#a3cfff]/10"
                        />
                      ))}
                    </div>
                  )}
                </div>

                {/* Hold-to-Compare Original vs Enhanced */}
                <button
                  type="button"
                  aria-pressed={comparingOriginal}
                  onClick={() => setComparingOriginal((v) => !v)}
                  onFocus={() => setComparingOriginal(true)}
                  onBlur={() => setComparingOriginal(false)}
                  className="absolute bottom-3 right-3 px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#000000]/85 text-[10px] font-mono text-[#f9f8f9] inline-flex items-center gap-1"
                >
                  <Eye className="w-3 h-3 text-[#a3cfff]" />
                  {comparingOriginal
                    ? 'ORIGINAL'
                    : language === 'id'
                      ? 'Bandingkan'
                      : 'Compare'}
                </button>
              </div>
            )}

            {/* Inline QR Auto-Peek Chip in Document Mode */}
            {mode === 'document' && activePage.detectedQr && (
              <div className="border border-[#1d1d1d] bg-[#0b0b0b] px-3 py-2 flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <QrCode className="w-4 h-4 text-[#a3cfff] shrink-0" />
                  <span className="font-mono text-[#f9f8f9] truncate">{activePage.detectedQr}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyText(activePage.detectedQr || '', 'QR Data')}
                  className="px-3 py-1 rounded-full bg-[#ededed] text-[#040404] text-[10px] font-medium shrink-0"
                >
                  Copy QR
                </button>
              </div>
            )}

            {/* Tone & Micro-Straighten Fine Sliders + Caption */}
            {!editingCorners && (
              <div className="border border-[#1d1d1d] bg-[#0b0b0b] p-2.5 space-y-2 text-[11px] font-mono text-[#d6d6d5]">
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="flex justify-between">
                      <span>{language === 'id' ? 'Terang' : 'Bright'}</span>
                      <span className="tabular-nums">{activePage.brightness}</span>
                    </span>
                    <input
                      type="range"
                      min={-30}
                      max={30}
                      step={5}
                      value={activePage.brightness}
                      onChange={(e) => refreshActivePage({ brightness: Number(e.target.value) })}
                      className="w-full accent-[#a3cfff]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="flex justify-between">
                      <span>{language === 'id' ? 'Kontras' : 'Contrast'}</span>
                      <span className="tabular-nums">{activePage.contrast.toFixed(1)}</span>
                    </span>
                    <input
                      type="range"
                      min={0.7}
                      max={1.5}
                      step={0.1}
                      value={activePage.contrast}
                      onChange={(e) => refreshActivePage({ contrast: Number(e.target.value) })}
                      className="w-full accent-[#a3cfff]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="flex justify-between">
                      <span>{language === 'id' ? 'Luruskan' : 'Straighten'}</span>
                      <span className="tabular-nums">{activePage.fineAngle}°</span>
                    </span>
                    <input
                      type="range"
                      min={-15}
                      max={15}
                      step={0.5}
                      value={activePage.fineAngle}
                      onChange={(e) => refreshActivePage({ fineAngle: Number(e.target.value) })}
                      className="w-full accent-[#a3cfff]"
                    />
                  </label>
                </div>
                <input
                  value={activePage.caption}
                  onChange={(e) =>
                    setQueue((prev) =>
                      prev.map((q, idx) => (idx === activeIdx ? { ...q, caption: e.target.value } : q))
                    )
                  }
                  placeholder={language === 'id' ? 'Catatan / label halaman (opsional)...' : 'Page caption / note (optional)...'}
                  className="w-full bg-[#000000] border border-[#1d1d1d] px-2.5 py-1.5 text-xs text-[#f9f8f9] font-sans"
                />
              </div>
            )}

            {/* Mode-Specific Controls */}
            {mode === 'id_card' && (
              <div className="bg-[#0b0b0b] border border-[#1d1d1d] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-[#d6d6d5]">
                    {backIdRaw
                      ? language === 'id'
                        ? 'Depan + Belakang siap (CR-80)'
                        : 'Front + Back ready (CR-80)'
                      : language === 'id'
                        ? 'Tambahkan sisi belakang kartu ID'
                        : 'Add back side of ID Card'}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {backIdRaw && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          const front = activePage.rawUrl;
                          const back = backIdRaw;
                          const targetIdx = activeIdx;
                          const targetId = activePage.id;
                          const pageFilter = activePage.filter;
                          const effQ: ScanQuality =
                            isLowMemoryDevice && queue.length >= 12 ? 'eco' : sessionQuality;
                          setBusy(true);
                          try {
                            // Same processing as capture/refresh paths, with
                            // the PAGE's filter (not the session default).
                            // Geometry/dims are reset below: the new front is
                            // the former back, so the old front's corners and
                            // dimensions must not carry over to it.
                            const newFront = await processIdSide(back, pageFilter, { quality: effQ });
                            const newBack = await processIdSide(front, pageFilter, { quality: effQ });
                            let swapped = await buildIdCardSheet(newFront, newBack, defaultPaperSize);
                            if (idWatermarkRef.current) {
                              swapped = await applyWatermarkOverlay(swapped, 'FOR VERIFICATION ONLY', 0.22, true);
                            }
                            const newDims = await probeImageSize(back);
                            let applied = false;
                            setQueue((prev) =>
                              prev.map((q, idx) => {
                                if (idx !== targetIdx || q.id !== targetId) return q;
                                applied = true;
                                return {
                                  ...q,
                                  rawUrl: back,
                                  rawWidth: newDims.width,
                                  rawHeight: newDims.height,
                                  processedUrl: swapped,
                                  bytes: estimateDataUrlBytes(swapped),
                                  corners: DEFAULT_CORNERS.map((c) => ({ ...c })) as [CornerPoint, CornerPoint, CornerPoint, CornerPoint],
                                  warped: false,
                                  aspectSnap: 'free' as AspectSnapPreset,
                                  rotation: 0,
                                  fineAngle: 0,
                                };
                              })
                            );
                            // Only flip the stored back AFTER the sheet was
                            // built and applied, so a failure mid-swap cannot
                            // desync backIdRaw from the queue item.
                            if (applied) setBackIdRaw(front);
                          } catch {
                            onToast(
                              language === 'id'
                                ? 'Gagal menukar sisi kartu ID.'
                                : 'Could not swap ID sides.'
                            );
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="min-h-[36px] px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#000000] text-xs font-medium text-[#a3cfff] disabled:opacity-40"
                      >
                        {language === 'id' ? 'Tukar Sisi' : 'Swap Front/Back'}
                      </button>
                    )}
                    {/* Inspector-mounted file input (same ref; capture-view
                        input is unmounted in this branch, so Upload was a
                        silent no-op here) + camera path back to capture the
                        ID back side in single-page mode. */}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={handleUploadImage}
                    />
                    {!backIdRaw && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCorners(false);
                          setDraggingCorner(null);
                          cornersSnapshotRef.current = null;
                          setActiveIdx(null);
                        }}
                        className="min-h-[36px] px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#000000] text-xs font-medium text-[#a3cfff]"
                      >
                        {language === 'id' ? 'Ambil Belakang (Kamera)' : 'Capture Back (Camera)'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        // With a back already captured this is a RETAKE of
                        // the back, not a new front.
                        if (backIdRaw) idRetakeBackRef.current = true;
                        fileInputRef.current?.click();
                      }}
                      className="min-h-[36px] px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#000000] text-xs font-medium"
                    >
                      {language === 'id' ? 'Unggah' : 'Upload'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (backIdRaw) idRetakeBackRef.current = true;
                        triggerSampleCapture();
                      }}
                      className="min-h-[36px] px-3 py-1.5 rounded-full bg-[#ededed] text-[#040404] text-xs font-medium disabled:opacity-40"
                    >
                      {backIdRaw
                        ? language === 'id'
                          ? 'Ulang Belakang'
                          : 'Retake Back'
                        : language === 'id'
                          ? 'Sampel'
                          : 'Sample'}
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between border-t border-[#1d1d1d] pt-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 text-[#d6d6d5]">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#a3cfff]" />
                    {language === 'id' ? 'Watermark Privasi Verifikasi' : 'Verification Privacy Watermark'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !idPrivacyWatermark;
                      idWatermarkRef.current = next;
                      setIdPrivacyWatermark(next);
                      setTimeout(() => refreshActivePage({}), 15);
                    }}
                    className={`px-3 py-1 rounded-full text-[11px] font-medium ${
                      idPrivacyWatermark
                        ? 'bg-[#ededed] text-[#040404]'
                        : 'border border-[#1d1d1d] text-[#d6d6d5]'
                    }`}
                  >
                    {idPrivacyWatermark ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            )}

            {mode === 'pas_foto' && (
              <div className="bg-[#0b0b0b] border border-[#1d1d1d] p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-[#d6d6d5]">
                    {language === 'id' ? 'Latar & Ukuran (Potong Otomatis):' : 'Backdrop & Size (Edge Matte):'}
                  </span>
                  <div className="flex items-center gap-2">
                    {(['#DB1514', '#0052B4', '#FFFFFF'] as const).map((col) => (
                      <button
                        key={col}
                        type="button"
                        aria-label={`${language === 'id' ? 'Latar' : 'Backdrop'} ${col === '#DB1514' ? (language === 'id' ? 'Merah' : 'Red') : col === '#0052B4' ? (language === 'id' ? 'Biru' : 'Blue') : (language === 'id' ? 'Putih' : 'White')}`}
                        aria-pressed={pasBg === col}
                        onClick={() => {
                          pasBgRef.current = col;
                          setPasBg(col);
                          setTimeout(() => refreshActivePage({}), 10);
                        }}
                        className={`h-9 w-9 rounded-full border-2 ${
                          pasBg === col ? 'border-[#a3cfff] scale-110' : 'border-[#333333]'
                        }`}
                        style={{ backgroundColor: col }}
                      />
                    ))}
                  </div>
                </div>
                <div className="flex gap-1.5">
                  {(['2x3', '3x4', '4x6', 'mix'] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => {
                        pasSizeRef.current = sz;
                        setPasSize(sz);
                        setTimeout(() => refreshActivePage({}), 10);
                      }}
                      className={`flex-1 py-2 rounded-full text-xs font-mono font-medium ${
                        pasSize === sz ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]'
                      }`}
                    >
                      {sz === 'mix' ? 'Mix 2x3+3x4' : `${sz} cm`}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {mode === 'buku' && (
              <div className="bg-[#0b0b0b] border border-[#1d1d1d] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setBookGutterBrighten((v) => !v)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium ${
                    bookGutterBrighten
                      ? 'bg-[#ededed] text-[#040404]'
                      : 'border border-[#1d1d1d] text-[#d6d6d5]'
                  }`}
                >
                  Spine Brighten: {bookGutterBrighten ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => setBookRtlOrder((v) => !v)}
                  className="px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#000000] text-xs font-mono text-[#a3cfff]"
                >
                  Order: {bookRtlOrder ? 'R -> L (RTL)' : 'L -> R (LTR)'}
                </button>
              </div>
            )}

            {mode === 'stempel_waktu' && (
              <div className="bg-[#0b0b0b] border border-[#1d1d1d] p-3 space-y-2">
                <div className="flex gap-2 items-center">
                  <input
                    value={stampCity}
                    onChange={(e) => {
                      stampSyncRef.current.city = e.target.value;
                      setStampCity(e.target.value);
                    }}
                    className="flex-1 bg-[#000000] border border-[#1d1d1d] px-3 py-2 text-xs text-[#f9f8f9]"
                  />
                  <button
                    type="button"
                    onClick={requestOfflineGps}
                    className="px-3 py-2 rounded-full border border-[#1d1d1d] bg-[#000000] text-xs text-[#a3cfff] inline-flex items-center gap-1"
                    title="Attach GPS Coordinates"
                  >
                    <MapPin className="w-3.5 h-3.5" />
                    GPS
                  </button>
                  <button
                    type="button"
                    onClick={() => refreshActivePage({})}
                    className="px-4 py-2 rounded-full bg-[#ededed] text-[#040404] text-xs font-medium"
                  >
                    {language === 'id' ? 'Terapkan' : 'Apply'}
                  </button>
                </div>
                <p className="text-[10px] text-[#8b8b89]">
                  {language === 'id'
                    ? 'Koordinat GPS ditempel langsung ke gambar hasil pindai.'
                    : 'GPS coordinates are burned into the scanned image.'}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                  <button
                    type="button"
                    onClick={() => {
                      const nextFmt = stampSyncRef.current.format === 'locale' ? 'iso' : 'locale';
                      stampSyncRef.current.format = nextFmt;
                      setStampFormat(nextFmt);
                      setTimeout(() => refreshActivePage({}), 15);
                    }}
                    className="px-3 py-1 rounded-full border border-[#1d1d1d] text-[#d6d6d5]"
                  >
                    Fmt: {stampFormat.toUpperCase()}
                  </button>
                  <div className="flex gap-1">
                    {(['bl', 'br', 'tl', 'tr'] as TimestampCorner[]).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => {
                          stampSyncRef.current.corner = c;
                          setStampCorner(c);
                          setTimeout(() => refreshActivePage({}), 15);
                        }}
                        className={`px-2.5 py-1 rounded-full uppercase ${
                          stampCorner === c ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] text-[#d6d6d5]'
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {mode === 'extract_text' && (
              <div className="bg-[#0b0b0b] border border-[#1d1d1d] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-mono text-[#a3cfff] tabular-nums">{ocrStats}</p>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowLineBoxes((v) => !v)}
                      className={`px-2.5 py-1 rounded-full text-[10px] font-mono inline-flex items-center gap-1 ${
                        showLineBoxes ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] text-[#d6d6d5]'
                      }`}
                    >
                      <ScanLine className="w-3 h-3" />
                      Lines
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopyText(ocrText, 'Text')}
                      className="px-2.5 py-1 rounded-full border border-[#1d1d1d] text-[10px] font-mono text-[#f9f8f9] inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" />
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadTextFile(`${title || 'ocr'}.txt`, ocrText || ocrStats)}
                      className="px-2.5 py-1 rounded-full border border-[#1d1d1d] text-[10px] font-mono text-[#a3cfff] inline-flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      .TXT
                    </button>
                  </div>
                </div>
                {lowContrastWarn && (
                  <p className="text-[11px] font-mono text-[#ef4444]">
                    {language === 'id'
                      ? 'Kontras teks rendah — coba filter B&W Ink atau Magic.'
                      : 'Low ink contrast detected — try B&W Ink or Magic filter.'}
                  </p>
                )}
                <textarea
                  value={ocrText}
                  onChange={(e) => setOcrText(e.target.value)}
                  rows={2}
                  className="w-full bg-[#000000] border border-[#1d1d1d] p-2.5 text-xs text-[#f9f8f9]"
                />
                <div className="flex items-center justify-between text-[10px] font-mono text-[#d6d6d5] tabular-nums">
                  <span>
                    {ocrText.trim() ? ocrText.trim().split(/\s+/).length : 0} words · {ocrText.length} chars
                  </span>
                  <div className="flex flex-wrap gap-2 text-[#a3cfff]">
                    {structuredFields.niks.map((n) => (
                      <span key={n}>NIK:{n}</span>
                    ))}
                    {structuredFields.currencies.map((c) => (
                      <span key={c}>{c}</span>
                    ))}
                    {structuredFields.dates.slice(0, 1).map((d) => (
                      <span key={d}>{d}</span>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {mode === 'rumus' && (
              <div className="bg-[#0b0b0b] border border-[#1d1d1d] p-3 space-y-2">
                <div className="flex gap-1.5">
                  <input
                    value={mathInput}
                    maxLength={200}
                    onChange={(e) => {
                      setMathInput(e.target.value);
                      setMathSolution(solveMathExpression(e.target.value));
                    }}
                    className="flex-1 bg-[#000000] border border-[#1d1d1d] px-3 py-2 text-xs font-mono text-[#f9f8f9]"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      handleCopyText(
                        `${mathInput}\n${mathSolution.result}\n${mathSolution.steps.join('\n')}`,
                        'Formula'
                      )
                    }
                    className="px-3 py-2 rounded-full border border-[#1d1d1d] text-xs font-mono text-[#f9f8f9] inline-flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3" />
                    Copy
                  </button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {['x', '^2', 'sqrt(', 'pi', '%', '=', '(', ')'].map((sym) => (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => {
                        const next = `${mathInput}${sym}`;
                        setMathInput(next);
                        setMathSolution(solveMathExpression(next));
                      }}
                      className="px-2.5 py-1 rounded-full border border-[#1d1d1d] bg-[#000000] text-[11px] font-mono text-[#e5e5e4]"
                    >
                      {sym}
                    </button>
                  ))}
                </div>
                <p className="text-xs font-mono text-[#a3cfff]">
                  {mathSolution.error || `${mathSolution.result} (${mathSolution.simplified})`}
                </p>
                {mathSolution.steps.length > 0 && (
                  <div className="text-[11px] font-mono text-[#d6d6d5] space-y-0.5 border-t border-[#1d1d1d] pt-1.5">
                    {mathSolution.steps.map((s) => (
                      <p key={s}>{s}</p>
                    ))}
                  </div>
                )}
              </div>
            )}

            {mode === 'translate' && (
              <div className="bg-[#0b0b0b] border border-[#1d1d1d] p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 text-[#d6d6d5]">
                    <Languages className="w-3.5 h-3.5 text-[#a3cfff]" />
                    {translateDir === 'id_to_en' ? 'ID -> EN' : 'EN -> ID'}
                  </span>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyText(translateOfflineText(translateSource, translateDir), 'Translation')
                      }
                      className="text-[#f9f8f9] text-[11px] font-mono inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" />
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          `${title || 'bilingual'}_sheet.txt`,
                          `SOURCE (${translateDir === 'id_to_en' ? 'ID' : 'EN'}):\n${translateSource}\n\nTRANSLATED:\n${translateOfflineText(
                            translateSource,
                            translateDir
                          )}`
                        )
                      }
                      className="text-[#a3cfff] text-[11px] font-mono inline-flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      Sheet
                    </button>
                    <button
                      type="button"
                      onClick={() => setTranslateDir((d) => (d === 'id_to_en' ? 'en_to_id' : 'id_to_en'))}
                      className="text-[#a3cfff] font-medium"
                    >
                      Swap
                    </button>
                  </div>
                </div>
                <textarea
                  value={translateSource}
                  onChange={(e) => setTranslateSource(e.target.value)}
                  rows={2}
                  className="w-full bg-[#000000] border border-[#1d1d1d] p-2.5 text-xs text-[#f9f8f9]"
                />
                <p className="text-xs text-[#a3cfff]">{translateOfflineText(translateSource, translateDir)}</p>
              </div>
            )}

            {/* Filter, De-Shadow, White Balance, De-Glare, 4-Corner Crop & Rotate Bar */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                aria-pressed={editingCorners}
                onClick={() => {
                  if (!editingCorners && activePage) {
                    cornersSnapshotRef.current = {
                      corners: activePage.corners.map((c) => ({ ...c })) as [
                        CornerPoint,
                        CornerPoint,
                        CornerPoint,
                        CornerPoint,
                      ],
                      aspectSnap: activePage.aspectSnap,
                    };
                  }
                  setEditingCorners((v) => !v);
                }}
                className={`px-3.5 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap min-h-[44px] ${
                  editingCorners ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#f9f8f9]'
                }`}
              >
                <Crop className="w-3.5 h-3.5" />
                {language === 'id' ? 'Sudut' : 'Corners'}
              </button>

              <button
                type="button"
                aria-pressed={activePage.removeShadows}
                onClick={() => refreshActivePage({ removeShadows: !activePage.removeShadows })}
                className={`px-3.5 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px] ${
                  activePage.removeShadows
                    ? 'bg-[#ededed] text-[#040404]'
                    : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                }`}
              >
                <Eraser className="w-3.5 h-3.5" />
                {language === 'id' ? 'Hapus Bayangan' : 'Remove Shadow'}
              </button>

              <button
                type="button"
                aria-pressed={activePage.autoWhiteBalance}
                onClick={() => refreshActivePage({ autoWhiteBalance: !activePage.autoWhiteBalance })}
                className={`px-3.5 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px] ${
                  activePage.autoWhiteBalance
                    ? 'bg-[#ededed] text-[#040404]'
                    : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                }`}
              >
                <Wand2 className="w-3.5 h-3.5" />
                {language === 'id' ? 'Warna Kertas' : 'Paper Colour'}

              </button>

              <button
                type="button"
                aria-pressed={activePage.deGlare}
                onClick={() => refreshActivePage({ deGlare: !activePage.deGlare })}
                className={`px-3.5 py-2 rounded-full text-xs font-medium whitespace-nowrap min-h-[40px] ${
                  activePage.deGlare
                    ? 'bg-[#ededed] text-[#040404]'
                    : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                }`}
              >
                {language === 'id' ? 'Kurangi Silau' : 'Reduce Glare'}
              </button>

              {(
                [
                  ['original', language === 'id' ? 'Asli' : 'Original'],
                  ['magic', language === 'id' ? 'Ditingkatkan' : 'Enhanced'],
                  ['whiteboard', language === 'id' ? 'Papan Tulis' : 'Whiteboard'],
                  ['grayscale', language === 'id' ? 'Skala Abu' : 'Grayscale'],
                  ['bw_ink', language === 'id' ? 'Hitam Putih' : 'Black & White'],
                ] as Array<[FilterPreset, string]>
              ).map(([f, label]) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => refreshActivePage({ filter: f })}
                  className={`px-3.5 py-2 rounded-full text-xs font-medium whitespace-nowrap min-h-[40px] ${
                    activePage.filter === f
                      ? 'bg-[#ededed] text-[#040404]'
                      : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                  }`}
                >
                  {label}
                </button>
              ))}

              <button
                type="button"
                onClick={() => refreshActivePage({ rotation: (activePage.rotation + 90) % 360 })}
                className="px-3.5 py-2 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-[#f9f8f9] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px]"
              >
                <RotateCw className="w-3.5 h-3.5" />
                90°
              </button>

              {queue.length > 1 && (
                <button
                  type="button"
                  onClick={applyFilterToAllPages}
                  className="px-3.5 py-2 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-[#a3cfff] text-xs font-medium whitespace-nowrap min-h-[40px]"
                >
                  {language === 'id' ? 'Semua Hal' : 'Apply All'}
                </button>
              )}

              <button
                type="button"
                onClick={() => removeQueuePage(activeIdx)}
                className="px-3.5 py-2 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-[#ef4444] text-xs font-medium whitespace-nowrap min-h-[40px]"
              >
                {language === 'id' ? 'Hapus' : 'Drop'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
