# OpenScan — Offline Scanner & PDF Toolkit

A lightweight, 100% offline document scanner, PDF toolkit, and local vault
(PWA) built for low-end Android devices. Everything runs locally in the
browser: camera capture with live edge detection, perspective correction,
enhancement filters, multi-page batches, ID-card / book / whiteboard modes,
PDF merge/split/export, and an IndexedDB vault. No accounts, no cloud, no
telemetry — fonts are self-hosted and precached by the service worker.

## Features

- **Scanner studio** — live viewfinder with a paper guide (A4/F4/Letter),
  stabilized edge-quad overlay, tap-to-focus, digital zoom, torch/fill light,
  level bubble, timer, and gated auto-capture (fires only when a confident,
  sharp, well-lit quad is steady). What you see in the preview is exactly
  what gets captured (single shared visible-rectangle crop).
- **Perspective warp** — validated homography with anti-aliased downscaling;
  corner editing with loupe, nudge pad, aspect snap (Free/A4/F4/KTP), and a
  real Cancel (restores the pre-edit corners).
- **Enhancement tuned on real documents** — illumination flattening
  (shadow removal with content-cell inpainting), paper-colour white balance,
  glare compression, and filters: Original / Enhanced / Whiteboard /
  Grayscale / Black & White (Sauvola). Filters always re-render from the raw
  capture, never destructively stacked.
- **Modes** — Document, ID Card (front+back CR-80 sheet), Book spread
  (gutter-detected split), Slide, Whiteboard, Pas Foto (front camera,
  mirrored preview / unmirrored capture, backdrop matte), Timestamp,
  Extract Text (line metrics), Rumus (math), Translate (offline dictionary).
- **Vault** — folders, trash/restore, star, search, app PIN lock (casual
  access gate), draft-session recovery after a crash.
- **Tools (31)** — merge/split/sort/compress PDFs, annotate, sign, watermark,
  smart-delete, restore photo, long-image stitch, QR, count-cam, conversions.
- **PDF export** — pages follow image orientation (landscape scans get
  landscape pages), embedded at up to 2048px / JPEG 0.88.

## Run locally

Prerequisites: Node.js 22+, npm.

```bash
npm ci          # or: npm install
npm run dev     # http://localhost:3000
```

Camera access requires a secure context: use `localhost`, an HTTPS
deployment, or `adb reverse tcp:3000 tcp:3000` with a USB-connected phone.
Opening the dev server via a plain LAN IP will load the app but Chrome will
block the camera — Gallery import still works.

No environment variables are needed (the app is fully offline;
`.env.example` is kept only for reference).

## Verify

```bash
npm run lint    # tsc --noEmit
npm test        # node:test kernel suite (tests/scanKernels.test.ts)
npm run build   # production PWA build -> dist/
```

### 120-page document corpus

`scripts/gen_test_corpus.py` generates 120 photographed-document fixtures
(typed docs, tables, receipts, ID cards, book spreads, whiteboards under
shadow/glare/low-light/blur) with ground-truth corners and clean references
into `test-corpus/` (binaries are git-ignored). Score the kernels with:

```bash
python scripts/gen_test_corpus.py
npm run eval:corpus -- baseline   # writes test-corpus/results-baseline.json
```

Metrics per page: quad corner error/IoU, confidence gate, and tolerant ink
F1 / PSNR of detected- and GT-corner warps vs the clean reference, plus
filter-stack comparisons.

## Android APK (Capacitor)

The web app ships as a PWA; an Android project is scaffolded in `android/`
(Capacitor 8). The native flavor disables the service worker (assets are
bundled into the APK) via `npm run build:cap`. Camera permission is declared
in `android/app/src/main/AndroidManifest.xml` (no audio permissions — every
capture request uses `audio: false`).

```bash
npm ci
npm run build:cap
npx cap sync android
# then open android/ in Android Studio, or build from CLI:
cd android && ./gradlew assembleRelease   # unsigned locally; CI injects signing (below)
```

One-time toolchain prerequisites: Node 22, JDK 21 (Android Studio bundles
one), Android SDK platform 36 + build-tools 36. Signing: configure a release
keystore (never commit it — `*.jks`/`keystore.properties` are git-ignored);
CI (`.github/workflows/android-release.yml`, triggered by `v*.*.*` tags)
signs via AGP injected-signing properties when **all four** secrets are set:
`ANDROID_KEYSTORE_BASE64` (single-line base64 of the keystore),
`ANDROID_KEYSTORE_PASSWORD` (store password), `ANDROID_KEY_ALIAS` (key
alias), and `ANDROID_KEY_PASSWORD` (key password). If any is missing, CI
falls back to a per-run **ephemeral** keystore so the APK is installable,
but such APKs cannot be updated in place — configure the secrets for
stable signing before distributing updates.
Before a Play Store release, change `appId` in `capacitor.config.ts` to a
reverse-domain you control (it is immutable after first publish), and
complete Play's Data Safety / camera prominent-disclosure requirements:
images are processed only on-device and never transmitted.

## Architecture

| Area | Where |
| --- | --- |
| Scan kernels (homography, quad detection, filters) | `src/services/scanKernels.ts` (pure TS, worker-safe) |
| Worker client (serialization, timeouts, recovery) | `src/services/scanWorkerClient.ts`, `src/workers/scanWorker.ts` |
| Image pipeline (warp sizing, EXIF normalization, sheets) | `src/services/imageEngine.ts` |
| Scanner UI/UX | `src/components/ScannerStudioModal.tsx` |
| Vault storage | `src/db/indexedDb.ts` (IndexedDB) |
| PDF export | `src/services/pdfEngine.ts` |
| Offline smart features (QR, math, translate) | `src/services/offlineSmartEngine.ts` |

## Privacy

All processing is on-device. Documents live in IndexedDB on your device;
nothing is uploaded, tracked, or sent to a server. The only network requests
in a self-hosted deployment are the app shell itself (fonts are bundled).

## License

MIT — see [LICENSE](LICENSE). Bundled fonts (Host Grotesk, JetBrains Mono)
are SIL Open Font License 1.1; see `public/fonts/*-OFL.txt`.
