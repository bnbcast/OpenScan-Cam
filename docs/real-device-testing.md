# Real-Device Test Checklist (P0)

Camera behaviour cannot be validated in a desktop browser — run this on a
physical Android phone before release. Serve over a secure context:
`adb reverse tcp:3000 tcp:3000` + `http://localhost:3000`, or any HTTPS host.
Plain LAN IPs load the app but Chrome blocks the camera there (not a bug).

Materials: printed A4 page with a bold `▲ TEST TOP` marker, ID-size dummy
card, open book, whiteboard with markers, stack of books (phone rest), lamp.

| # | Test | Pass looks like |
| --- | --- | --- |
| 1 | Install PWA (prompt/install button) | Home-screen icon launches standalone, offline after first online visit |
| 2 | Camera permission grant + deny | Grant → live preview; Deny → clear message + Gallery still works |
| 3 | WYSIWYG framing 1x and 2x | Marker at preview edge lands at same spot in capture at both zooms (no 4x double-zoom) |
| 4 | A4 on dark wood desk | Auto quad hugs page, straightened output, no desk margins |
| 5 | A4 on white desk | Auto-detect or manual corner drag fixes cleanly; no cut text |
| 6 | Hard shadow across page | Remove Shadow visibly evens paper without crushing text under shadow |
| 7 | Glossy page glare | Reduce Glare softens hotspot; surrounding text stays sharp |
| 8 | Low light + Fill / EV+1 | "Too dark" hint shows; Fill/EV visibly brighten result |
| 9 | Wave phone vs hold still (Auto on) | Auto-capture never fires while moving/blurry; fires ~1s after steady+aligned |
| 10 | ID card front+back in guide | One doc, front then back, neither stretched, neither mirrored |
| 11 | Book spread | Saves as 2 pages L→R (4 pages for 2 spreads), gutter handled |
| 12 | Whiteboard markers (black/blue/red) | Colours survive Whiteboard filter; shadow corner cleaned |
| 13 | Pas Foto front camera | Preview mirrored, SAVED photo not mirrored; guide follows 2x3/3x4/4x6; backdrop recolours |
| 14 | Gallery EXIF portrait photo (stock camera app) | Imports upright (TEST TOP at top), corners map correctly |
| 15 | Multi-page: reorder, delete+undo, duplicate, save | Order/toast/counts correct in viewer |
| 16 | Corner editor drag + loupe + nudge + Cancel/Apply | Handles track finger 1:1; Cancel restores; Apply warps exactly |
| 17 | Filters cycle on one capture | Original restores unfiltered look; Enhanced/B&W keep small text crisp |
| 18 | Save + PDF export | PDF page count/orientation match doc, legible zoomed |
| 19 | Airplane mode relaunch (installed PWA) | Loads offline, vault + scanning work |
| 20 | Kill app mid-batch, relaunch | Draft resume banner restores pages incl. ID back side |

Log every fail with step #, mode, zoom, quality setting, and a screenshot
with telemetry/zoom visible.
