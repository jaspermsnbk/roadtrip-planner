# T12 Installable responsive PWA (F18)
- `@angular/service-worker` app-shell caching and update prompt; manifest and icons; installable.
- Responsive pass over all screens, with e2e checks on phone and desktop viewports.

Follow-ups from T02 review (non-blocking):
- trip-store `dropMissing`: remove only the summary (no permanent tombstone) and try/catch `indexedDB.databases()`.
- Add a `beforeunload` warning while `unsaved()` is true.
- Fix the narrow race where a retry can re-register a discarded document as unsaved (trip-storage.ts).
