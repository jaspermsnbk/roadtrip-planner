# T12 Installable responsive PWA (F18)
- `@angular/service-worker` app-shell caching and update prompt; manifest and icons; installable.
- Responsive pass over all screens, with e2e checks on phone and desktop viewports.

Follow-ups from T02 review (non-blocking):
- trip-store `dropMissing`: remove only the summary (no permanent tombstone) and try/catch `indexedDB.databases()`.
- Add a `beforeunload` warning while `unsaved()` is true.
- Fix the narrow race where a retry can re-register a discarded document as unsaved (trip-storage.ts).

Follow-ups from T09 review (non-blocking):
- `exportFileName`: keep combining marks (\p{M}) and slice by code points.
- GPX: print tiny coordinates as decimals; map longitude 180 to -180.
- Clear the "Downloaded" status when the trip changes.

From T09: once daily legs exist, pass the scheduler day boundaries as `dayEnds` in handoff-panel.ts `describe()` (today it splits only at `stop.overnight`).
