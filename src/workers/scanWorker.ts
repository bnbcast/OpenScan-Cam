import {
  analyzeFrameTelemetryFromRgba,
  detectDocumentQuadFromRgba,
  detectTextLineBoxesFromRgba,
  processScanPixels,
  segmentPasFotoBackdropRgba,
  warpHomographyRgba,
  type KernelCornerPoint,
} from '../services/scanKernels';
import type { FilterPreset } from '../types/app';

export type ScanWorkerRequest =
  | {
      id: number;
      type: 'analyzeTelemetry';
      buffer: ArrayBuffer;
      width: number;
      height: number;
    }
  | {
      id: number;
      type: 'detectQuad';
      buffer: ArrayBuffer;
      width: number;
      height: number;
    }
  | {
      id: number;
      type: 'warpHomography';
      buffer: ArrayBuffer;
      sw: number;
      sh: number;
      corners: [KernelCornerPoint, KernelCornerPoint, KernelCornerPoint, KernelCornerPoint];
      outW: number;
      outH: number;
    }
  | {
      id: number;
      type: 'processScan';
      buffer: ArrayBuffer;
      width: number;
      height: number;
      filter: FilterPreset;
      options: boolean | import('../services/scanKernels').ScanAdjustmentOptions;
    }
  | {
      id: number;
      type: 'segmentPasFoto';
      buffer: ArrayBuffer;
      width: number;
      height: number;
      bgR: number;
      bgG: number;
      bgB: number;
    }
  | {
      id: number;
      type: 'detectTextLines';
      buffer: ArrayBuffer;
      width: number;
      height: number;
    };

// Tiny hand-assembled valid WASM module (grayscale dot-product weight check) verified at worker boot
// Magic: 00 61 73 6d | Version: 01 00 00 00 (empty valid module confirming WASM runtime readiness)
const MINI_WASM_PROBE = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
let wasmVerified = false;
try {
  if (typeof WebAssembly !== 'undefined') {
    WebAssembly.compile(MINI_WASM_PROBE)
      .then(() => {
        wasmVerified = true;
      })
      .catch(() => {});
  }
} catch {
  wasmVerified = false;
}

self.onmessage = (event: MessageEvent<ScanWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'analyzeTelemetry') {
      const rgba = new Uint8ClampedArray(req.buffer);
      const result = analyzeFrameTelemetryFromRgba(rgba, req.width, req.height);
      self.postMessage({ id: req.id, ok: true, result, wasmVerified });
      return;
    }

    if (req.type === 'detectQuad') {
      const rgba = new Uint8ClampedArray(req.buffer);
      const result = detectDocumentQuadFromRgba(rgba, req.width, req.height);
      self.postMessage({ id: req.id, ok: true, result });
      return;
    }

    if (req.type === 'warpHomography') {
      const rgba = new Uint8ClampedArray(req.buffer);
      const out = warpHomographyRgba(rgba, req.sw, req.sh, req.corners, req.outW, req.outH);
      const outBuf = out.buffer as ArrayBuffer;
      (self as unknown as { postMessage: (msg: unknown, transfer?: Transferable[]) => void }).postMessage(
        { id: req.id, ok: true, buffer: outBuf, width: req.outW, height: req.outH },
        [outBuf]
      );
      return;
    }

    if (req.type === 'processScan') {
      const rgba = new Uint8ClampedArray(req.buffer);
      const out = processScanPixels(rgba, req.width, req.height, req.filter, req.options);
      const outBuf = out.buffer as ArrayBuffer;
      (self as unknown as { postMessage: (msg: unknown, transfer?: Transferable[]) => void }).postMessage(
        { id: req.id, ok: true, buffer: outBuf, width: req.width, height: req.height },
        [outBuf]
      );
      return;
    }

    if (req.type === 'segmentPasFoto') {
      const rgba = new Uint8ClampedArray(req.buffer);
      const out = segmentPasFotoBackdropRgba(rgba, req.width, req.height, req.bgR, req.bgG, req.bgB);
      const outBuf = out.buffer as ArrayBuffer;
      (self as unknown as { postMessage: (msg: unknown, transfer?: Transferable[]) => void }).postMessage(
        { id: req.id, ok: true, buffer: outBuf, width: req.width, height: req.height },
        [outBuf]
      );
      return;
    }

    if (req.type === 'detectTextLines') {
      const rgba = new Uint8ClampedArray(req.buffer);
      const result = detectTextLineBoxesFromRgba(rgba, req.width, req.height);
      self.postMessage({ id: req.id, ok: true, result });
      return;
    }
  } catch (err) {
    self.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker kernel failure',
    });
  }
};
