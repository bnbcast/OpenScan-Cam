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
import { playCountdownBeep, playShutterSound, triggerHaptic } from '../services/audioShutter';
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
  makeThumbnail300,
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
import type { FrameTelemetry, TextLineBox } from '../services/scanKernels';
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
  mode: ScanModeId;
  title: string;
  pageMode: ScanPageMode;
  queue: QueuedPage[];
  savedAt: number;
}

const DEFAULT_CORNERS: [CornerPoint, CornerPoint, CornerPoint, CornerPoint] = [
  { x: 0.06, y: 0.06 },
  { x: 0.94, y: 0.06 },
  { x: 0.94, y: 0.94 },
  { x: 0.06, y: 0.94 },
];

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
  const [lastRemoved, setLastRemoved] = useState<{ item: QueuedPage; index: number } | null>(null);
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
  const [bookGutterBrighten, setBookGutterBrighten] = useState(true);
  const [bookRtlOrder, setBookRtlOrder] = useState(false);
  const [stampCity, setStampCity] = useState('Jakarta, ID');
  const [stampFormat, setStampFormat] = useState<'locale' | 'iso'>('locale');
  const [stampCorner, setStampCorner] = useState<TimestampCorner>('bl');
  const [stampGps, setStampGps] = useState<string>('');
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

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setFlashMode('off');
    setTelemetry(null);
    setSteadyProgress(0);
  }, []);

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
      setQueue([]);
      setActiveIdx(null);
      setLastRemoved(null);
      setShowBatchGrid(false);
      setConfirmDiscardBatch(false);
      setBackIdRaw(null);
      setIdPrivacyWatermark(false);
      setEditingCorners(false);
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
    setTitle(`${prefixMap[mode]}_${dateTag}_${timeTag}`);

    getMeta<DraftSessionPayload | null>('draft_scan_session', null).then((draft) => {
      if (draft && draft.queue && draft.queue.length > 0) {
        setSavedDraft(draft);
      } else {
        setSavedDraft(null);
      }
    });
  }, [isOpen, mode, pasSize, stopCamera]);

  // Persist unsaved multi-page batch draft safely to IndexedDB
  useEffect(() => {
    if (!isOpen) return;
    if (queue.length > 0) {
      const payload: DraftSessionPayload = {
        mode,
        title,
        pageMode,
        queue: queue.slice(0, 15),
        savedAt: Date.now(),
      };
      setMeta('draft_scan_session', payload).catch(() => {});
    }
  }, [isOpen, queue, mode, title, pageMode]);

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

  // Live 280ms Worker Telemetry Loop (Edge Quad + Blur + Low Light)
  useEffect(() => {
    if (!isOpen || !cameraActive || activeIdx !== null) return;
    let cancelled = false;

    const tick = async () => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth || cancelled) return;
      if (!telemetryCanvasRef.current) {
        telemetryCanvasRef.current = document.createElement('canvas');
      }
      const c = telemetryCanvasRef.current;
      c.width = 160;
      c.height = 120;
      const ctx = c.getContext('2d');
      if (!ctx) return;

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const zw = vw / zoomLevel;
      const zh = vh / zoomLevel;
      const zx = (vw - zw) / 2;
      const zy = (vh - zh) / 2;

      ctx.drawImage(video, zx, zy, zw, zh, 0, 0, 160, 120);
      const rgba = ctx.getImageData(0, 0, 160, 120).data;
      const res = await runTelemetryWorker(rgba, 160, 120);
      if (!cancelled) {
        setTelemetry(res);
      }
    };

    const iv = window.setInterval(tick, 280);
    return () => {
      cancelled = true;
      window.clearInterval(iv);
    };
  }, [isOpen, cameraActive, activeIdx, zoomLevel]);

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

  const applyZoom = useCallback(async (nextZoom: number) => {
    const clamped = Math.min(4, Math.max(1, Number(nextZoom.toFixed(1))));
    setZoomLevel(clamped);
    const track = streamRef.current?.getVideoTracks()[0];
    if (track && 'applyConstraints' in track) {
      try {
        await track.applyConstraints({
          advanced: [{ zoom: clamped } as unknown as MediaTrackConstraintSet],
        });
      } catch {
        // Canvas crop handles zoom smoothly
      }
    }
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
    const track = streamRef.current?.getVideoTracks()[0];
    if (track && 'applyConstraints' in track) {
      try {
        await track.applyConstraints({
          advanced: [
            {
              focusMode: 'single-shot',
              pointsOfInterest: [{ x: xPct / 100, y: yPct / 100 }],
            } as unknown as MediaTrackConstraintSet,
          ],
        });
      } catch {
        // Visual reticle confirmation
      }
    }
    window.setTimeout(() => {
      setFocusPoint((prev) => (prev ? { ...prev, active: false } : null));
    }, 950);
  };

  const startCamera = useCallback(
    async (facingOverride?: 'environment' | 'user') => {
      setCameraError(null);
      const targetFacing = facingOverride ?? cameraFacing;
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          language === 'id' ? 'Kamera tidak didukung di browser ini.' : 'Camera API unavailable in this browser.'
        );
        return;
      }
      stopCamera();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: targetFacing },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
        setCameraActive(true);
      } catch {
        setCameraError(
          language === 'id'
            ? 'Izin kamera ditolak/tidak tersedia. Gunakan Galeri atau Sampel.'
            : 'Camera permission denied or unavailable. Use Gallery or Sample Capture.'
        );
      }
    },
    [cameraFacing, language, stopCamera]
  );

  const toggleCameraFacing = () => {
    const next = cameraFacing === 'environment' ? 'user' : 'environment';
    setCameraFacing(next);
    if (cameraActive) {
      startCamera(next);
    }
  };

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
        processed = await buildIdCardSheet(processed, backIdRaw, defaultPaperSize);
        if (idPrivacyWatermark) {
          processed = await applyWatermarkOverlay(processed, 'FOR VERIFICATION ONLY', 0.22, true);
        }
      } else if (mode === 'pas_foto') {
        processed = await buildPasFotoSheet(processed, pasBg, pasSize);
      } else if (mode === 'stempel_waktu') {
        processed = await applyTimestampOverlay(processed, stampCity, stampFormat, stampCorner, stampGps || undefined);
      } else if (mode === 'extract_text' || mode === 'translate') {
        const metrics = await extractLocalTextMetrics(processed);
        setOcrStats(
          `${metrics.detectedLines} lines · ~${metrics.estimatedWords} words · ${metrics.contrastScore}% contrast`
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
    ]
  );

  const enqueueCapture = useCallback(
    async (rawUrl: string) => {
      if (suaraOn) {
        playShutterSound();
        triggerHaptic(14);
      }
      setFlashPulse(true);
      setTimeout(() => setFlashPulse(false), 140);

      if (mode === 'id_card' && queue.length > 0 && !backIdRaw && retakeTargetIdx === null) {
        setBackIdRaw(rawUrl);
        setBusy(true);
        try {
          const cur = queue[0];
          let backSheet = await buildIdCardSheet(cur.rawUrl, rawUrl, defaultPaperSize);
          if (idPrivacyWatermark) {
            backSheet = await applyWatermarkOverlay(backSheet, 'FOR VERIFICATION ONLY', 0.22, true);
          }
          setQueue((prev) =>
            prev.map((q, i) =>
              i === 0 ? { ...q, processedUrl: backSheet, bytes: estimateDataUrlBytes(backSheet) } : q
            )
          );
          setActiveIdx(0);
          stopCamera();
        } finally {
          setBusy(false);
        }
        return;
      }

      setBusy(true);
      try {
        const autoQuad = await autoDetectImageCorners(rawUrl);
        const corners = autoQuad.corners;
        const shouldAutoWarp = settings.autoCrop && autoQuad.confidence >= 0.42;

        // Mode-aware smart filter/lighting defaults
        const initFilter: FilterPreset =
          mode === 'papan_tulis' ? 'whiteboard' : mode === 'slide' ? 'magic' : defaultFilter;
        const initShadow = mode === 'papan_tulis' || mode === 'buku' || mode === 'document';
        const initGlare = mode === 'slide' || mode === 'id_card';
        const initAspect: AspectSnapPreset = mode === 'id_card' ? 'ktp' : 'free';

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

        const item: QueuedPage = {
          id: `qp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          rawUrl,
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
      pageMode,
      stopCamera,
    ]
  );

  const captureFromVideoNow = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const zw = vw / zoomLevel;
    const zh = vh / zoomLevel;
    const zx = (vw - zw) / 2;
    const zy = (vh - zh) / 2;

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(zw);
    canvas.height = Math.round(zh);
    const ctx = canvas.getContext('2d')!;
    if (evBias !== 0) {
      ctx.filter = `brightness(${1 + evBias * 0.16})`;
    }
    ctx.drawImage(video, zx, zy, zw, zh, 0, 0, canvas.width, canvas.height);
    enqueueCapture(canvas.toDataURL('image/jpeg', 0.88));
  }, [enqueueCapture, zoomLevel, evBias]);

  const triggerSampleCapture = useCallback(() => {
    const sample =
      mode === 'id_card'
        ? generateSampleCanvasImage(
            queue.length > 0 && !backIdRaw ? 'KTP BELAKANG / BACK' : 'KARTU TANDA PENDUDUK',
            'REPUBLIK INDONESIA',
            queue.length > 0 && !backIdRaw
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

  // Auto steady-capture progress ring
  useEffect(() => {
    if (!isOpen || !autoCapture || activeIdx !== null || !cameraActive || !isLevelSteady) {
      setSteadyProgress(0);
      return;
    }
    let elapsed = 0;
    const stepMs = 100;
    const targetMs = 1100;
    const iv = window.setInterval(() => {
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
  }, [isOpen, autoCapture, activeIdx, cameraActive, isLevelSteady, captureFromVideoNow]);

  const handleShutterClick = useCallback(() => {
    const fire = () => {
      if (cameraActive) captureFromVideoNow();
      else triggerSampleCapture();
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
        clearInterval(iv);
        setCountdown(null);
        if (suaraOn) playCountdownBeep(true);
        fire();
      } else {
        setCountdown(rem);
        if (suaraOn) playCountdownBeep(false);
      }
    }, 1000);
  }, [cameraActive, captureFromVideoNow, triggerSampleCapture, timerSec, suaraOn]);

  // Keyboard & Hardware Volume Shutter Support
  useEffect(() => {
    if (!isOpen || activeIdx !== null || showBatchGrid) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space' || e.key === 'AudioVolumeUp' || e.key === 'AudioVolumeDown') {
        e.preventDefault();
        handleShutterClick();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, activeIdx, showBatchGrid, handleShutterClick]);

  const activePage = activeIdx !== null ? queue[activeIdx] || null : null;

  const refreshActivePage = async (patch: Partial<QueuedPage>) => {
    if (activeIdx === null || !queue[activeIdx]) return;
    const current = { ...queue[activeIdx], ...patch };
    setBusy(true);
    try {
      const res = await processPageItem(current);
      setQueue((prev) =>
        prev.map((q, idx) =>
          idx === activeIdx
            ? {
                ...current,
                processedUrl: res.url,
                bytes: res.bytes,
                lineBoxes: res.lineBoxes,
                detectedQr: res.detectedQr,
              }
            : q
        )
      );
    } finally {
      setBusy(false);
    }
  };

  const applyFilterToAllPages = async () => {
    if (!activePage || queue.length < 2) return;
    setBusy(true);
    try {
      const updated = await Promise.all(
        queue.map(async (q) => {
          const next = {
            ...q,
            filter: activePage.filter,
            removeShadows: activePage.removeShadows,
            autoWhiteBalance: activePage.autoWhiteBalance,
            deGlare: activePage.deGlare,
          };
          const res = await processPageItem(next);
          return {
            ...next,
            processedUrl: res.url,
            bytes: res.bytes,
            lineBoxes: res.lineBoxes,
          };
        })
      );
      setQueue(updated);
      onToast(
        language === 'id'
          ? `Preset diterapkan ke ${updated.length} halaman.`
          : `Applied preset to all ${updated.length} pages.`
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
      const updated = await Promise.all(
        queue.map(async (q) => {
          const next = {
            ...q,
            corners: targetCorners,
            aspectSnap: targetSnap,
            warped: true,
          };
          const res = await processPageItem(next);
          return {
            ...next,
            processedUrl: res.url,
            bytes: res.bytes,
          };
        })
      );
      setQueue(updated);
      setEditingCorners(false);
      onToast(
        language === 'id'
          ? `Batas 4 sudut diterapkan ke ${updated.length} halaman.`
          : `Applied 4-corner bounds to ${updated.length} pages.`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    files.forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        enqueueCapture(String(reader.result));
      };
      reader.readAsDataURL(file);
    });
    e.target.value = '';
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
    setLastRemoved({ item: removedItem, index: idx });
    setQueue((prev) => prev.filter((_, i) => i !== idx));
    if (activeIdx === idx) {
      setActiveIdx(null);
    } else if (activeIdx !== null && activeIdx > idx) {
      setActiveIdx(activeIdx - 1);
    }
  };

  const undoRemovePage = () => {
    if (!lastRemoved) return;
    const { item, index } = lastRemoved;
    setQueue((prev) => {
      const copy = [...prev];
      copy.splice(Math.min(index, copy.length), 0, item);
      return copy;
    });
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
    setBusy(true);
    try {
      const [partA, partB] = await splitPageGeneric(activePage.processedUrl, axis);
      const itemA: QueuedPage = {
        ...activePage,
        id: `${activePage.id}-a`,
        rawUrl: partA,
        processedUrl: partA,
        bytes: estimateDataUrlBytes(partA),
      };
      const itemB: QueuedPage = {
        ...activePage,
        id: `${activePage.id}-b`,
        rawUrl: partB,
        processedUrl: partB,
        bytes: estimateDataUrlBytes(partB),
      };
      setQueue((prev) => {
        const copy = [...prev];
        copy.splice(activeIdx, 1, itemA, itemB);
        return copy;
      });
      onToast(language === 'id' ? 'Halaman dibelah menjadi 2.' : 'Split page into 2.');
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
      onToast(label);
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
      onToast('Geolocation unavailable.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = `${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)}`;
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

      if (mode === 'buku' && finalEntries.length === 1) {
        const [left, right] = await splitBookSpread(finalEntries[0].url, bookGutterBrighten);
        finalEntries = bookRtlOrder
          ? [
              { url: right, caption: 'Page R' },
              { url: left, caption: 'Page L' },
            ]
          : [
              { url: left, caption: 'Page L' },
              { url: right, caption: 'Page R' },
            ];
      }

      const pages = await Promise.all(
        finalEntries.map(async (entry, idx) => {
          const thumb = await makeThumbnail300(entry.url);
          const baseText =
            mode === 'rumus'
              ? `${mathInput} => ${mathSolution.result}`
              : mode === 'translate'
                ? `${translateSource} -> ${translateOfflineText(translateSource, translateDir)}`
                : ocrText || `${title} (${mode})`;
          const combinedOcr = entry.caption.trim() ? `${entry.caption.trim()} — ${baseText}` : baseText;
          return {
            id: `pg-${Date.now()}-${idx}`,
            pageIndex: idx,
            imageDataUrl: entry.url,
            ocrText: combinedOcr,
            width: thumb.width,
            height: thumb.height,
          };
        })
      );

      const firstThumb = await makeThumbnail300(finalEntries[0].url);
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
      await setMeta('draft_scan_session', null);
      setSavedDraft(null);
      onToast(
        language === 'id'
          ? `${pages.length} halaman disimpan ke Brankas!`
          : `${pages.length} page(s) saved to Vault!`
      );
      onClose();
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

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#000000] text-[#f9f8f9] select-none pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
      {flashPulse && <div className="pointer-events-none fixed inset-0 z-50 bg-white/80" />}

      {/* Top Camera HUD */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[#1d1d1d] bg-[#0b0b0b]">
        <button
          type="button"
          onClick={() => {
            stopCamera();
            onClose();
          }}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[#d6d6d5] hover:bg-[#161616] shrink-0"
          aria-label="Close Studio"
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
            aria-label="Flash Mode"
          >
            <Flashlight className="w-3.5 h-3.5" />
            {flashMode === 'off' ? '' : flashMode === 'led' ? 'LED' : 'Fill'}
          </button>

          <button
            type="button"
            onClick={cycleEvBias}
            className={`min-h-[36px] px-3 rounded-full text-[11px] font-mono font-medium inline-flex items-center gap-1 whitespace-nowrap ${
              evBias !== 0 ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]'
            }`}
            aria-label="Exposure EV"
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
            aria-label="Timer"
          >
            <Timer className="w-3.5 h-3.5" />
            {timerSec > 0 ? `${timerSec}s` : ''}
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
          >
            Auto
          </button>

          <button
            type="button"
            onClick={cycleOrientation}
            className="min-h-[36px] px-3 rounded-full border border-[#1d1d1d] bg-[#000000] text-[#f9f8f9] text-[11px] font-medium whitespace-nowrap"
            aria-label="Scan Orientation"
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
            aria-label="Grid Mode"
          >
            <Grid3x3 className="w-3.5 h-3.5" />
            {kisiPattern === 'off' ? 'Kisi' : kisiPattern}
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
          >
            {suaraOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            Suara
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
            aria-label="Ukur Rata Leveler"
          >
            <Compass className="w-3.5 h-3.5" />
            Rata
          </button>

          <button
            type="button"
            onClick={cycleSessionQuality}
            className="min-h-[36px] px-3 rounded-full border border-[#1d1d1d] bg-[#000000] text-[#a3cfff] text-[11px] font-mono uppercase whitespace-nowrap"
            aria-label="Scan Quality"
          >
            {sessionQuality === 'balanced' ? 'BAL' : sessionQuality.toUpperCase()}
          </button>

          <button
            type="button"
            onClick={toggleCameraFacing}
            className="min-h-[36px] px-2.5 rounded-full border border-[#1d1d1d] bg-[#000000] text-[#d6d6d5]"
            aria-label="Flip Camera"
          >
            <SwitchCamera className="w-3.5 h-3.5" />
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

      {/* Scan Mode Ribbon */}
      <div className="flex items-center gap-1.5 overflow-x-auto px-3 py-2 bg-[#0b0b0b] border-b border-[#1d1d1d]">
        {SCAN_MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setMode(m.id)}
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

      {/* Main Viewfinder, Batch Grid Overview, or Page Inspector */}
      <div className="flex-1 overflow-y-auto flex flex-col items-center justify-center p-3 gap-2.5">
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
                      await setMeta('draft_scan_session', null);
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
          <div className="w-full max-w-md flex flex-col items-center gap-2.5">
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
                      setSavedDraft(null);
                      await setMeta('draft_scan_session', null);
                    }}
                    className="px-2.5 py-1 rounded-full border border-[#1d1d1d] text-[11px] text-[#d6d6d5]"
                  >
                    {language === 'id' ? 'Abaikan' : 'Dismiss'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode(savedDraft.mode);
                      setTitle(savedDraft.title);
                      setPageMode(savedDraft.pageMode);
                      setQueue(savedDraft.queue);
                      setActiveIdx(0);
                      setSavedDraft(null);
                    }}
                    className="px-3 py-1 rounded-full bg-[#ededed] text-[#040404] text-[11px] font-medium"
                  >
                    {language === 'id' ? 'Pulihkan' : 'Resume'}
                  </button>
                </div>
              </div>
            )}

            {/* Low-RAM Batch Cap Safety Guard */}
            {isLowMemoryDevice && queue.length >= 15 && (
              <div className="w-full border border-[#1d1d1d] bg-[#0b0b0b] px-3 py-1.5 text-[11px] text-[#a3cfff] font-mono">
                2GB RAM Guard: Auto Eco compression active for large batch ({queue.length} pg)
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
                  className="text-[#d6d6d5] hover:text-[#f9f8f9]"
                >
                  {language === 'id' ? 'Batal' : 'Cancel'}
                </button>
              </div>
            )}

            {/* Live Camera Stage */}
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
              className={`relative w-full overflow-hidden bg-[#0b0b0b] border ${
                flashMode === 'fill'
                  ? 'border-[6px] border-[#ffffff]'
                  : flashMode === 'led'
                    ? 'border-[#a3cfff]'
                    : 'border-[#1d1d1d]'
              } flex items-center justify-center ${
                mode === 'slide' || orientation === 'horizontal'
                  ? 'aspect-[16/9] max-h-[42vh]'
                  : 'aspect-[3/4] max-h-[46vh]'
              }`}
            >
              {cameraActive ? (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  style={{
                    transform: `scale(${zoomLevel})`,
                    filter: evBias !== 0 ? `brightness(${1 + evBias * 0.16})` : undefined,
                  }}
                  className="w-full h-full object-cover transition-transform duration-100"
                />
              ) : (
                <div className="p-6 text-center space-y-3">
                  <Camera className="w-9 h-9 mx-auto text-[#f9f8f9]" />
                  <p className="text-xs text-[#d6d6d5] max-w-xs mx-auto leading-relaxed">
                    {cameraError ||
                      (language === 'id'
                        ? 'Aktifkan kamera, impor galeri, atau ketuk tombol jepret untuk uji coba pindai.'
                        : 'Enable live camera, import from gallery, or tap Shutter to test capture.')}
                  </p>
                  {!cameraError && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        startCamera();
                      }}
                      className="min-h-[40px] px-4 rounded-full border border-[#1d1d1d] bg-[#000000] hover:border-[#3a3a3a] text-xs font-medium text-[#f9f8f9]"
                    >
                      {language === 'id' ? 'Nyalakan Kamera' : 'Start Live Camera'}
                    </button>
                  )}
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
                    points={telemetry.detectedQuad.map((c) => `${c.x * 100},${c.y * 100}`).join(' ')}
                    fill="rgba(163, 207, 255, 0.08)"
                    stroke="#a3cfff"
                    strokeWidth="0.65"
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

              {/* Mode-Specific Viewfinder Guides */}
              {mode === 'id_card' && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                  <div className="w-full max-w-[300px] aspect-[1.586/1] border-2 border-dashed border-[#a3cfff]/80 flex items-end justify-center pb-2 bg-[#000000]/15">
                    <span className="px-2 py-0.5 bg-[#000000]/80 text-[10px] font-mono text-[#a3cfff]">
                      {queue.length > 0 && !backIdRaw ? 'BACK / BELAKANG (CR-80)' : 'FRONT / DEPAN (CR-80)'}
                    </span>
                  </div>
                </div>
              )}

              {mode === 'pas_foto' && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="relative w-40 h-52 border border-dashed border-[#a3cfff]/75 flex flex-col items-center justify-center">
                    <div className="w-24 h-32 rounded-full border border-[#a3cfff]/80 mb-2" />
                    <div className="w-32 h-10 border-t border-dashed border-[#a3cfff]/60" />
                    <span className="absolute top-1.5 text-[9px] font-mono text-[#a3cfff] bg-[#000000]/75 px-1.5">
                      HEADROOM GUIDE
                    </span>
                  </div>
                </div>
              )}

              {mode === 'buku' && (
                <div className="pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 flex flex-col items-center justify-between py-2">
                  <span className="px-1.5 py-0.5 bg-[#000000]/80 text-[9px] font-mono text-[#a3cfff]">
                    SPINE / LIPATAN
                  </span>
                  <div className="w-[1.5px] flex-1 border-l-2 border-dashed border-[#a3cfff]/85 my-1" />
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

              {/* Dual-Axis Ukur Rata Spirit Level HUD */}
              {ukurRataOn && (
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
                <div className="pointer-events-none absolute top-2 left-2 right-2 flex items-center justify-between gap-2 text-[10px] font-mono">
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

            {/* Digital Zoom Bar */}
            {cameraActive && (
              <div className="w-full flex items-center justify-between gap-2 px-3 py-1.5 bg-[#0b0b0b] border border-[#1d1d1d] text-[11px] font-mono">
                <span className="inline-flex items-center gap-1 text-[#d6d6d5]">
                  <ZoomIn className="w-3.5 h-3.5" />
                  Zoom
                </span>
                <div className="flex items-center gap-1">
                  {[1, 1.5, 2, 3].map((z) => (
                    <button
                      key={z}
                      type="button"
                      onClick={() => applyZoom(z)}
                      className={`px-2.5 py-1 rounded-full text-[10px] tabular-nums ${
                        Math.abs(zoomLevel - z) < 0.2
                          ? 'bg-[#ededed] text-[#040404]'
                          : 'border border-[#1d1d1d] text-[#d6d6d5]'
                      }`}
                    >
                      {z}x
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Desktop Ukur Rata Test Slider */}
            {ukurRataOn && !hasGyroData && (
              <div className="w-full flex items-center gap-3 px-3 py-1.5 bg-[#0b0b0b] border border-[#1d1d1d] text-[11px] text-[#d6d6d5]">
                <span className="whitespace-nowrap">Ukur Rata Test:</span>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={0.5}
                  value={tiltDeg}
                  onChange={(e) => setTiltDeg(Number(e.target.value))}
                  className="flex-1 accent-[#a3cfff]"
                />
                <span className="font-mono w-11 text-right tabular-nums">{tiltDeg}°</span>
              </div>
            )}

            {/* Single-Page vs Multi-Page Mode Switcher + Batch Grid Trigger */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPageMode('single');
                  persistHud({ scanPageMode: 'single' });
                }}
                className={`px-4 py-1.5 rounded-full text-xs font-medium whitespace-nowrap ${
                  pageMode === 'single'
                    ? 'bg-[#ededed] text-[#040404]'
                    : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                }`}
              >
                {language === 'id' ? '1 Halaman' : 'One Page'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPageMode('multi');
                  persistHud({ scanPageMode: 'multi' });
                }}
                className={`px-4 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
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
                  className="px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-xs text-[#a3cfff] inline-flex items-center gap-1"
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
                  className="inline-flex items-center gap-1 text-[#a3cfff] font-medium"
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
                      <img src={item.processedUrl} alt={`Page ${idx + 1}`} className="h-14 w-11 object-cover" />
                    </button>
                    <div className="flex items-center justify-between gap-0.5 text-[9px] font-mono">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveQueuePage(idx, -1)}
                        className="p-0.5 text-[#d6d6d5] disabled:opacity-25 hover:text-[#f9f8f9]"
                        aria-label="Move Left"
                      >
                        <ArrowLeft className="w-3 h-3" />
                      </button>
                      <span className="tabular-nums text-[#a3cfff]">{idx + 1}</span>
                      <button
                        type="button"
                        disabled={idx === queue.length - 1}
                        onClick={() => moveQueuePage(idx, 1)}
                        className="p-0.5 text-[#d6d6d5] disabled:opacity-25 hover:text-[#f9f8f9]"
                        aria-label="Move Right"
                      >
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeQueuePage(idx)}
                      className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-[#0b0b0b] border border-[#333333] text-[10px] flex items-center justify-center text-[#f9f8f9]"
                      aria-label={`Remove Page ${idx + 1}`}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Tactile Shutter Bar */}
            <div className="w-full flex items-center justify-between px-4 pt-1">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[48px] min-w-[48px] rounded-full bg-[#0b0b0b] border border-[#1d1d1d] flex flex-col items-center justify-center px-4 text-[11px] text-[#d6d6d5]"
              >
                <ImagePlus className="w-4 h-4 mb-0.5" />
                {language === 'id' ? 'Galeri' : 'Gallery'}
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
                onClick={triggerSampleCapture}
                className="min-h-[48px] min-w-[48px] rounded-full bg-[#0b0b0b] border border-[#1d1d1d] flex flex-col items-center justify-center px-4 text-[11px] text-[#d6d6d5]"
              >
                <Sparkles className="w-4 h-4 mb-0.5 text-[#a3cfff]" />
                {language === 'id' ? 'Sampel' : 'Sample'}
              </button>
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
                onChange={(e) => setTitle(e.target.value)}
                className="flex-1 bg-[#0b0b0b] border border-[#1d1d1d] px-3.5 py-2 text-sm text-[#f9f8f9] focus:outline-none focus:border-[#a3cfff]"
                placeholder="Document Title"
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
                  onClick={() => setActiveIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
                  className="p-1 text-[#d6d6d5] disabled:opacity-30"
                  aria-label="Previous Page"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="tabular-nums text-[#f9f8f9]">
                  {activeIdx + 1} / {queue.length}
                </span>
                <button
                  type="button"
                  disabled={activeIdx >= queue.length - 1}
                  onClick={() => setActiveIdx((i) => (i !== null && i < queue.length - 1 ? i + 1 : i))}
                  className="p-1 text-[#d6d6d5] disabled:opacity-30"
                  aria-label="Next Page"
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
                  Split
                </button>
                <button
                  type="button"
                  onClick={duplicateActivePage}
                  className="px-2 py-1 rounded-full border border-[#1d1d1d] text-[10px] text-[#d6d6d5] hover:text-[#f9f8f9] inline-flex items-center gap-1"
                  title="Duplicate Page"
                >
                  <CopyPlus className="w-3 h-3" />
                  Dup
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
                  className="relative w-full max-h-[38vh] mx-auto overflow-hidden bg-[#0b0b0b] border border-[#a3cfff] touch-none"
                >
                  <img
                    src={activePage.rawUrl}
                    alt="4-Corner Crop"
                    className="w-full max-h-[38vh] object-contain mx-auto block pointer-events-none"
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
                      ] as Array<[AspectSnapPreset, string]>
                    ).map(([snapId, snapLabel]) => (
                      <button
                        key={snapId}
                        type="button"
                        onClick={() =>
                          setQueue((prev) =>
                            prev.map((q, idx) => (idx === activeIdx ? { ...q, aspectSnap: snapId } : q))
                          )
                        }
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
                        setQueue((prev) =>
                          prev.map((q, idx) => (idx === activeIdx ? { ...q, corners: detected.corners } : q))
                        );
                      }}
                      className="px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-xs text-[#a3cfff]"
                    >
                      Auto Detect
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
                      Full Frame
                    </button>
                    <button
                      type="button"
                      onClick={() => setMagneticSnap((v) => !v)}
                      className={`px-3 py-1.5 rounded-full text-xs inline-flex items-center gap-1 ${
                        magneticSnap
                          ? 'bg-[#ededed] text-[#040404]'
                          : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                      }`}
                    >
                      <Magnet className="w-3 h-3" />
                      Snap
                    </button>
                  </div>

                  {queue.length > 1 && (
                    <button
                      type="button"
                      onClick={applyBoundsToAllPages}
                      className="px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-xs text-[#a3cfff]"
                    >
                      Apply Bounds All
                    </button>
                  )}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingCorners(false)}
                    className="flex-1 min-h-[42px] rounded-full border border-[#1d1d1d] bg-[#0b0b0b] text-xs font-medium"
                  >
                    {language === 'id' ? 'Batal' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await refreshActivePage({ warped: true });
                      setEditingCorners(false);
                    }}
                    className="flex-1 min-h-[42px] rounded-full bg-[#ededed] text-[#040404] text-xs font-medium"
                  >
                    {language === 'id' ? 'Terapkan Homografi' : 'Apply Homography Warp'}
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
                  onPointerDown={() => setComparingOriginal(true)}
                  onPointerUp={() => setComparingOriginal(false)}
                  onPointerLeave={() => setComparingOriginal(false)}
                  className="absolute bottom-3 right-3 px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#000000]/85 text-[10px] font-mono text-[#f9f8f9] inline-flex items-center gap-1"
                >
                  <Eye className="w-3 h-3 text-[#a3cfff]" />
                  {comparingOriginal ? 'ORIGINAL' : 'Hold: Compare'}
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
                      <span>Bright</span>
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
                      <span>Contrast</span>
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
                      <span>Straighten</span>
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
                        onClick={async () => {
                          const front = activePage.rawUrl;
                          const back = backIdRaw;
                          setBackIdRaw(front);
                          setBusy(true);
                          try {
                            let swapped = await buildIdCardSheet(back, front, defaultPaperSize);
                            if (idPrivacyWatermark) {
                              swapped = await applyWatermarkOverlay(swapped, 'FOR VERIFICATION ONLY', 0.22, true);
                            }
                            setQueue((prev) =>
                              prev.map((q, idx) =>
                                idx === 0
                                  ? { ...q, rawUrl: back, processedUrl: swapped, bytes: estimateDataUrlBytes(swapped) }
                                  : q
                              )
                            );
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#000000] text-xs font-medium text-[#a3cfff]"
                      >
                        {language === 'id' ? 'Tukar Sisi' : 'Swap Front/Back'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-full border border-[#1d1d1d] bg-[#000000] text-xs font-medium"
                    >
                      {language === 'id' ? 'Unggah' : 'Upload'}
                    </button>
                    <button
                      type="button"
                      onClick={triggerSampleCapture}
                      className="px-3 py-1.5 rounded-full bg-[#ededed] text-[#040404] text-xs font-medium"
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
                        onClick={() => {
                          setPasBg(col);
                          setTimeout(() => refreshActivePage({}), 10);
                        }}
                        className={`h-7 w-7 rounded-full border-2 ${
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
                    onChange={(e) => setStampCity(e.target.value)}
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
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                  <button
                    type="button"
                    onClick={() => {
                      setStampFormat((f) => (f === 'locale' ? 'iso' : 'locale'));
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
                onClick={() => setEditingCorners((v) => !v)}
                className={`px-3.5 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px] ${
                  editingCorners ? 'bg-[#ededed] text-[#040404]' : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#f9f8f9]'
                }`}
              >
                <Crop className="w-3.5 h-3.5" />
                {language === 'id' ? '4 Sudut' : '4-Corner'}
              </button>

              <button
                type="button"
                onClick={() => refreshActivePage({ removeShadows: !activePage.removeShadows })}
                className={`px-3.5 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px] ${
                  activePage.removeShadows
                    ? 'bg-[#ededed] text-[#040404]'
                    : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                }`}
              >
                <Eraser className="w-3.5 h-3.5" />
                De-Shadow
              </button>

              <button
                type="button"
                onClick={() => refreshActivePage({ autoWhiteBalance: !activePage.autoWhiteBalance })}
                className={`px-3.5 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px] ${
                  activePage.autoWhiteBalance
                    ? 'bg-[#ededed] text-[#040404]'
                    : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                }`}
              >
                <Wand2 className="w-3.5 h-3.5" />
                WB
              </button>

              <button
                type="button"
                onClick={() => refreshActivePage({ deGlare: !activePage.deGlare })}
                className={`px-3.5 py-2 rounded-full text-xs font-medium whitespace-nowrap min-h-[40px] ${
                  activePage.deGlare
                    ? 'bg-[#ededed] text-[#040404]'
                    : 'border border-[#1d1d1d] bg-[#0b0b0b] text-[#d6d6d5]'
                }`}
              >
                De-Glare
              </button>

              {(
                [
                  ['original', 'Original'],
                  ['magic', 'Magic'],
                  ['whiteboard', 'Whiteboard'],
                  ['grayscale', 'Gray'],
                  ['bw_ink', 'B&W Ink'],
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
