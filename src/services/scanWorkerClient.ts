import {
  analyzeFrameTelemetryFromRgba,
  detectDocumentQuadFromRgba,
  detectTextLineBoxesFromRgba,
  isUsableQuad,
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
  timer: ReturnType<typeof setTimeout> | null;
}

let workerInstance: Worker | null = null;
// Circuit breaker: timestamp until which we refuse to recreate a failed
// worker. Never permanent — a transient failure must not degrade the whole
// session to synchronous main-thread kernels (multi-second UI freezes).
let failedUntil = 0;
let jobSeq = 1;
let workerGeneration = 0;
const pending = new Map<number, PendingJob>();

function killWorker(reason: string, cooldownMs: number): void {
  workerGeneration++;
  failedUntil = Date.now() + cooldownMs;
  const victim = workerInstance;
  workerInstance = null;
  if (victim) {
    try { victim.terminate(); } catch { /* already dead */ }
  }
  const err = new Error(reason);
  pending.forEach((p) => {
    if (p.timer) clearTimeout(p.timer);
    p.reject(err);
  });
  pending.clear();
}

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (workerInstance) return workerInstance;
  if (Date.now() < failedUntil) return null;
  try {
    const gen = workerGeneration;
    const w = new Worker(new URL('../workers/scanWorker.ts', import.meta.url), {
      type: 'module',
    });
    workerInstance = w;
    w.onmessage = (event: MessageEvent<{ id: number; ok: boolean; error?: string; result?: unknown; buffer?: ArrayBuffer; width?: number; height?: number }>) => {
      if (gen !== workerGeneration) return; // stale worker after kill/recreate
      const msg = event.data;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (!msg.ok) {
        entry.reject(new Error(msg.error || 'Worker error'));
      } else if (msg.buffer !== undefined) {
        entry.resolve({ buffer: msg.buffer, width: msg.width, height: msg.height });
      } else {
        entry.resolve(msg.result);
      }
    };
    w.onerror = () => {
      if (workerInstance === w) killWorker('Worker runtime error', 3000);
    };
    w.onmessageerror = () => {
      if (workerInstance === w) killWorker('Worker message error', 3000);
    };
    return w;
  } catch {
    failedUntil = Date.now() + 3000;
    return null;
  }
}

// Serialize jobs client-side: the worker is single-threaded, so a job's
// timeout must measure its own execution, not time queued behind a long
// predecessor (which previously caused spurious telemetry timeouts that
// killed a healthy worker mid-scan).
let dispatchChain: Promise<void> = Promise.resolve();

function dispatchWorker<T>(
  payload: Record<string, unknown>,
  transfer: Transferable[] = [],
  timeoutMs = 8000,
): Promise<T> {
  const result = dispatchChain.then(() => dispatchWorkerNow<T>(payload, transfer, timeoutMs));
  dispatchChain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function dispatchWorkerNow<T>(
  payload: Record<string, unknown>,
  transfer: Transferable[] = [],
  timeoutMs = 8000,
): Promise<T> {
  const w = getWorker();
  if (!w) return Promise.reject(new Error('No worker'));
  const id = jobSeq++;
  return new Promise<T>((resolve, reject) => {
    // A wedged worker must not hang the scan forever: time out, terminate,
    // and let the caller's main-thread fallback run instead.
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      killWorker('Worker job timed out', 1000);
      reject(new Error('Worker job timed out'));
    }, timeoutMs);
    pending.set(id, {
      resolve: resolve as (v: unknown) => void,
      reject,
      timer,
    });
    try {
      w.postMessage({ ...payload, id }, transfer);
    } catch (err) {
      pending.delete(id);
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error('Worker postMessage failed'));
    }
  });
}

function assertBufferSize(
  res: { buffer: ArrayBuffer; width: number; height: number },
  width: number,
  height: number,
): void {
  if (
    res.width !== width ||
    res.height !== height ||
    res.buffer.byteLength !== res.width * res.height * 4
  ) {
    throw new Error('Worker returned buffer with unexpected size');
  }
}

// Structured-result validation: a version-skewed cached worker could reply
// ok:true with a malformed shape. Buffer jobs already assert exact sizes;
// these checks give telemetry/quad/text-lines the same fail-to-fallback
// behaviour instead of propagating garbage to the UI.
function assertValidTelemetry(res: FrameTelemetry): void {
  const ok =
    res &&
    Number.isFinite(res.meanLuminance) &&
    Number.isFinite(res.sharpnessScore) &&
    (res.blurStatus === 'crisp' || res.blurStatus === 'ok' || res.blurStatus === 'blurry') &&
    typeof res.lowLight === 'boolean' &&
    Number.isFinite(res.glareRatio) &&
    Number.isFinite(res.quadConfidence) &&
    res.quadConfidence >= 0 &&
    res.quadConfidence <= 1 &&
    Array.isArray(res.detectedQuad) &&
    isUsableQuad(res.detectedQuad as [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint]);
  if (!ok) throw new Error('Malformed telemetry result from worker');
}

function assertValidQuadResult(res: {
  corners: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint];
  confidence: number;
}): void {
  if (
    !res ||
    !Array.isArray(res.corners) ||
    !isUsableQuad(res.corners) ||
    !Number.isFinite(res.confidence) ||
    res.confidence < 0 ||
    res.confidence > 1
  ) {
    throw new Error('Malformed quad result from worker');
  }
}

function assertValidTextLines(res: TextLineBox[]): void {
  const ok =
    Array.isArray(res) &&
    res.every(
      (b) =>
        b &&
        Number.isFinite(b.x) &&
        Number.isFinite(b.y) &&
        Number.isFinite(b.w) &&
        Number.isFinite(b.h)
    );
  if (!ok) throw new Error('Malformed text-lines result from worker');
}

export async function runTelemetryWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<FrameTelemetry> {
  try {
    if (!getWorker()) throw new Error('No worker'); // probe before the expensive copy
    const copy = new Uint8ClampedArray(rgba);
    const res = await dispatchWorker<FrameTelemetry>(
      { type: 'analyzeTelemetry', buffer: copy.buffer, width, height },
      [copy.buffer],
      2500,
    );
    assertValidTelemetry(res);
    return res;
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
    if (!getWorker()) throw new Error('No worker'); // probe before the expensive copy
    const copy = new Uint8ClampedArray(rgba);
    const res = await dispatchWorker<{
      corners: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint];
      confidence: number;
    }>(
      { type: 'detectQuad', buffer: copy.buffer, width, height },
      [copy.buffer],
      4000,
    );
    assertValidQuadResult(res);
    return res;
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
    if (!getWorker()) throw new Error('No worker'); // probe before the expensive copy
    const copy = new Uint8ClampedArray(rgba);
    const budgetMs = Math.min(25000, 4000 + Math.round((sw * sh) / 500000) * 2000);
    const res = await dispatchWorker<{ buffer: ArrayBuffer; width: number; height: number }>(
      { type: 'warpHomography', buffer: copy.buffer, sw, sh, corners, outW, outH },
      [copy.buffer],
      budgetMs,
    );
    assertBufferSize(res, outW, outH);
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
    if (!getWorker()) throw new Error('No worker'); // probe before the expensive copy
    const copy = new Uint8ClampedArray(rgba);
    const budgetMs = Math.min(30000, 5000 + Math.round((width * height) / 500000) * 2500);
    const res = await dispatchWorker<{ buffer: ArrayBuffer; width: number; height: number }>(
      { type: 'processScan', buffer: copy.buffer, width, height, filter, options },
      [copy.buffer],
      budgetMs,
    );
    assertBufferSize(res, width, height);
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
    if (!getWorker()) throw new Error('No worker'); // probe before the expensive copy
    const copy = new Uint8ClampedArray(rgba);
    const res = await dispatchWorker<{ buffer: ArrayBuffer; width: number; height: number }>(
      { type: 'segmentPasFoto', buffer: copy.buffer, width, height, bgR, bgG, bgB },
      [copy.buffer],
      15000,
    );
    assertBufferSize(res, width, height);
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
    if (!getWorker()) throw new Error('No worker'); // probe before the expensive copy
    const copy = new Uint8ClampedArray(rgba);
    const res = await dispatchWorker<TextLineBox[]>(
      { type: 'detectTextLines', buffer: copy.buffer, width, height },
      [copy.buffer],
      4000,
    );
    assertValidTextLines(res);
    return res;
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
  // 1 warmup (worker spawn/JIT) + median of 3 runs: a single timed run
  // misclassifies devices on thermal/background hiccups.
  const runs: number[] = [];
  for (let i = 0; i < 4; i++) {
    const t0 = performance.now();
    await runProcessScanWorker(testBuf, w, h, 'magic', { removeShadows: true, autoWhiteBalance: true });
    if (i > 0) runs.push(performance.now() - t0);
  }
  runs.sort((a, b) => a - b);
  const elapsedMs = Math.max(1, Math.round(runs[Math.floor(runs.length / 2)]));
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
  if ((typeof mem === 'number' && mem <= 2) || elapsedMs > 180) {
    return { elapsedMs, recommendedQuality: 'eco' };
  }
  if (elapsedMs > 75) {
    return { elapsedMs, recommendedQuality: 'balanced' };
  }
  return { elapsedMs, recommendedQuality: 'hd' };
}
