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

function assertInputSize(buffer: ArrayBuffer, width: number, height: number): void {
  if (!buffer || buffer.byteLength !== width * height * 4) {
    throw new Error(
      `Worker input buffer size mismatch: got ${buffer?.byteLength ?? 0}, expected ${width * height * 4}`,
    );
  }
}

self.onmessage = (event: MessageEvent<ScanWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'analyzeTelemetry') {
      assertInputSize(req.buffer, req.width, req.height);
      const rgba = new Uint8ClampedArray(req.buffer);
      const result = analyzeFrameTelemetryFromRgba(rgba, req.width, req.height);
      self.postMessage({ id: req.id, ok: true, result });
      return;
    }

    if (req.type === 'detectQuad') {
      assertInputSize(req.buffer, req.width, req.height);
      const rgba = new Uint8ClampedArray(req.buffer);
      const result = detectDocumentQuadFromRgba(rgba, req.width, req.height);
      self.postMessage({ id: req.id, ok: true, result });
      return;
    }

    if (req.type === 'warpHomography') {
      assertInputSize(req.buffer, req.sw, req.sh);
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
      assertInputSize(req.buffer, req.width, req.height);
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
      assertInputSize(req.buffer, req.width, req.height);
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
      assertInputSize(req.buffer, req.width, req.height);
      const rgba = new Uint8ClampedArray(req.buffer);
      const result = detectTextLineBoxesFromRgba(rgba, req.width, req.height);
      self.postMessage({ id: req.id, ok: true, result });
      return;
    }
    // Unknown type (e.g. cached old worker): reply instead of hanging the
    // client until its job timeout kills a healthy worker.
    self.postMessage({
      id: (req as { id: number }).id,
      ok: false,
      error: `Unknown worker message type: ${String((req as { type?: unknown }).type)}`,
    });
  } catch (err) {
    self.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker kernel failure',
    });
  }
};
