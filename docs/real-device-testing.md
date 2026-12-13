# Real-Device Test Checklist (P0)

Camera behaviour cannot be validated in a desktop browser — run this on a
physical Android phone before release. Serve over a secure context:
`adb reverse tcp:3000 tcp:3000` + `http://localhost:3000`, or any HTTPS host.
Plain LAN IPs load the app but Chrome blocks the camera there (not a bug).

Materials: printed A4 page with a bold `▲ TEST TOP` marker, F4 and Letter
sheets, ID-size dummy card, open book, whiteboard with markers, stack of
books (phone rest), lamp, plain light wall (Pas Foto backdrop test).

Run TWO tracks — the PWA over localhost/HTTPS, and the **APK** (release
build from GitHub Releases). Items 1 and 19 are PWA-only; items 2, 3, 8, 13
must pass on the APK too (WebView `https://localhost` origin, Bridge-mapped
CAMERA permission, System WebView version variance are APK-specific risks).
Log: device model, Android version, Chrome/WebView version, flavor
(PWA/APK + version), plus the per-fail fields below.

| # | Test | Pass looks like |
| --- | --- | --- |
| 1 | Install PWA (prompt/install button) | Home-screen icon launches standalone, offline after first online visit |
| 2 | Camera permission grant + deny | Grant → live preview; Deny → clear message + Gallery still works |
| 3 | WYSIWYG framing 1x/2x/3x + pinch to 4x | Marker at preview edge lands at same spot in capture at every zoom (single digital zoom, no stacked hardware zoom) |
| 4 | A4 on dark wood desk | Auto quad hugs page, straightened output, no desk margins |
| 5 | A4 on white desk | Auto-detect or manual corner drag fixes cleanly; no cut text |
| 6 | Hard shadow across page | Remove Shadow visibly evens paper without crushing text under shadow |
| 7 | Glossy page glare | Reduce Glare softens hotspot; surrounding text stays sharp |
| 8 | Low light + Fill / EV+1 / rear torch LED | "Too dark" hint shows; Fill/EV visibly brighten result (EV/torch are best-effort `applyConstraints` — silent no-op on unsupported WebViews is acceptable, note it). Low light + no gyro: level gate is skipped, Auto still needs sharp+aligned |
| 9 | Wave phone vs hold still (Auto on) | Auto-capture never fires while moving/blurry/tilted (with gyro data); fires ~1s after steady+aligned |
| 10 | ID card front+back in guide | One doc, front then back, neither stretched, neither mirrored |
| 11 | Book spread (+ RTL toggle) | Saves as 2 pages L→R by default (RTL toggle reverses), gutter handled; rotate phone to landscape for spread framing |
| 12 | Whiteboard markers (black/blue/red) | Colours survive Whiteboard filter; shadow corner cleaned |
| 13 | Pas Foto front camera | Preview mirrored, SAVED photo not mirrored; guide follows 2x3/3x4/4x6/mix (2x3 and 4x6 share the 2/3 guide); backdrop recolours against a plain wall |
| 14 | Gallery EXIF portrait photo (stock camera app) | Imports upright (TEST TOP at top), corners map correctly |
| 15 | Multi-page: reorder, delete+undo, duplicate, save | Order/toast/counts correct in viewer |
| 16 | Corner editor drag + loupe + nudge + Cancel/Apply | Handles track finger 1:1; Cancel restores; Apply warps exactly |
| 17 | Filters cycle on one capture | Original restores unfiltered look; Enhanced/B&W keep small text crisp |
| 18 | Save + PDF export (web + APK) | PDF page count/orientation match doc, legible zoomed; on APK the file actually arrives (no silent download no-op) |
| 19 | Airplane mode relaunch (installed PWA / APK) | Loads offline, vault + scanning work |
| 20 | Kill app mid-batch, relaunch | Draft resume banner restores pages incl. ID back side; discard-batch then resume must NOT resurrect pages |
| 21 | Tap-to-focus anywhere on preview | Reticle lands on tap point; most browsers lack POI focus API — reticle-only is acceptable, note WebView version |
| 22 | Timer 0/3/5s, grid patterns, flip camera, volume-key shutter | Countdown cancels on re-tap; flip is the bottom-right button; volume key captures from capture view |
| 23 | F4 / Letter paper guides + Slide 16:9 snap | Guide aspect follows the selected paper; slide capture snaps 16:9 |
| 24 | Timestamp / Extract / Rumus / Translate / QR-overlay / CountCam smoke | Each mode captures and saves without error; QR chip appears on decoded codes; CountCam counts sample dots |
| 25 | Landscape rotation of the phone | Viewfinder + shutter/deck usable (deck scrolls, shutter pinned); portrait capture framing not broken |

Log every fail with step #, mode, zoom, quality setting, device/Android/
WebView versions, flavor + build version, and a screenshot with
telemetry/zoom visible.
