import {
  analyzeFrameTelemetryFromRgba,
  detectDocumentQuadFromRgba,
  detectTextLineBoxesFromRgba,
  processScanPixels,
  segmentPasFotoBackdropRgba,
  warpHomographyRgba,
  type FrameTelemetry,
  type KernelCornerPoint,
  type ScanAdjustmentOptions,
  type TextLineBox,
} from './scanKernels';
import type { FilterPreset, ScanQuality } from '../types/app';

interface PendingJob {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

let workerInstance: Worker | null = null;
let workerFailed = false;
let jobSeq = 1;
const pending = new Map<number, PendingJob>();

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null;
  if (workerInstance) return workerInstance;
  try {
    workerInstance = new Worker(new URL('../workers/scanWorker.ts', import.meta.url), {
      type: 'module',
    });
    workerInstance.onmessage = (event: MessageEvent<{ id: number; ok: boolean; error?: string; result?: unknown; buffer?: ArrayBuffer; width?: number; height?: number }>) => {
      const msg = event.data;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (!msg.ok) {
        entry.reject(new Error(msg.error || 'Worker error'));
      } else if (msg.buffer !== undefined) {
        entry.resolve({ buffer: msg.buffer, width: msg.width, height: msg.height });
      } else {
        entry.resolve(msg.result);
      }
    };
    workerInstance.onerror = () => {
      workerFailed = true;
      workerInstance = null;
      pending.forEach((p) => p.reject(new Error('Worker runtime error')));
      pending.clear();
    };
    return workerInstance;
  } catch {
    workerFailed = true;
    return null;
  }
}

function dispatchWorker<T>(payload: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
  const w = getWorker();
  if (!w) return Promise.reject(new Error('No worker'));
  const id = jobSeq++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, {
      resolve: resolve as (v: unknown) => void,
      reject,
    });
    w.postMessage({ ...payload, id }, transfer);
  });
}

export async function runTelemetryWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<FrameTelemetry> {
  try {
    const copy = new Uint8ClampedArray(rgba);
    return await dispatchWorker<FrameTelemetry>(
      { type: 'analyzeTelemetry', buffer: copy.buffer, width, height },
      [copy.buffer]
    );
  } catch {
    return analyzeFrameTelemetryFromRgba(rgba, width, height);
  }
}

export async function runDetectQuadWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<{ corners: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint]; confidence: number }> {
  try {
    const copy = new Uint8ClampedArray(rgba);
    return await dispatchWorker(
      { type: 'detectQuad', buffer: copy.buffer, width, height },
      [copy.buffer]
    );
  } catch {
    return detectDocumentQuadFromRgba(rgba, width, height);
  }
}

export async function runWarpHomographyWorker(
  rgba: Uint8ClampedArray,
  sw: number,
  sh: number,
  corners: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint],
  outW: number,
  outH: number
): Promise<Uint8ClampedArray> {
  try {
    const copy = new Uint8ClampedArray(rgba);
    const res = await dispatchWorker<{ buffer: ArrayBuffer }>(
      { type: 'warpHomography', buffer: copy.buffer, sw, sh, corners, outW, outH },
      [copy.buffer]
    );
    return new Uint8ClampedArray(res.buffer);
  } catch {
    return warpHomographyRgba(rgba, sw, sh, corners, outW, outH);
  }
}

export async function runProcessScanWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  filter: FilterPreset,
  options: boolean | ScanAdjustmentOptions
): Promise<Uint8ClampedArray> {
  try {
    const copy = new Uint8ClampedArray(rgba);
    const res = await dispatchWorker<{ buffer: ArrayBuffer }>(
      { type: 'processScan', buffer: copy.buffer, width, height, filter, options },
      [copy.buffer]
    );
    return new Uint8ClampedArray(res.buffer);
  } catch {
    return processScanPixels(new Uint8ClampedArray(rgba), width, height, filter, options);
  }
}

export async function runSegmentPasFotoWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  bgR: number,
  bgG: number,
  bgB: number
): Promise<Uint8ClampedArray> {
  try {
    const copy = new Uint8ClampedArray(rgba);
    const res = await dispatchWorker<{ buffer: ArrayBuffer }>(
      { type: 'segmentPasFoto', buffer: copy.buffer, width, height, bgR, bgG, bgB },
      [copy.buffer]
    );
    return new Uint8ClampedArray(res.buffer);
  } catch {
    return segmentPasFotoBackdropRgba(new Uint8ClampedArray(rgba), width, height, bgR, bgG, bgB);
  }
}

export async function runDetectTextLinesWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<TextLineBox[]> {
  try {
    const copy = new Uint8ClampedArray(rgba);
    return await dispatchWorker<TextLineBox[]>(
      { type: 'detectTextLines', buffer: copy.buffer, width, height },
      [copy.buffer]
    );
  } catch {
    return detectTextLineBoxesFromRgba(rgba, width, height);
  }
}

export async function benchmarkWorkerSpeed(): Promise<{
  elapsedMs: number;
  recommendedQuality: ScanQuality;
}> {
  const w = 512;
  const h = 512;
  const testBuf = new Uint8ClampedArray(w * h * 4).fill(180);
  const t0 = performance.now();
  await runProcessScanWorker(testBuf, w, h, 'magic', { removeShadows: true, autoWhiteBalance: true });
  const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
  if ((typeof mem === 'number' && mem <= 2) || elapsedMs > 180) {
    return { elapsedMs, recommendedQuality: 'eco' };
  }
  if (elapsedMs > 75) {
    return { elapsedMs, recommendedQuality: 'balanced' };
  }
  return { elapsedMs, recommendedQuality: 'hd' };
}
