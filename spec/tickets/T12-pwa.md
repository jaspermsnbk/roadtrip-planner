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

From merging: `app.spec.ts` "lazy-loads every page route" exceeds its 5 s timeout on a loaded machine; give it a longer timeout.
From T10 review: e2e "says so when the browser stops saving changes" (trips.spec.ts) has been flaky under load.

Follow-ups from T10 review (non-blocking):
- A broken percent escape in the share fragment shows the planner instead of the damaged-link message.
- Share panel: show a status if the trip changes while the link is encoding.
- Map framing goes the long way round across the antimeridian (planner and share maps).
- Consider a lower decompression limit for share links.

From T07: Anna Maria, FL (-82.73, 27.53) falls outside the fuel region outline; move the Florida outline slightly offshore.

From T08 review (WCAG 4.1.3): put the discovery "could not be searched", "Incomplete" and "route has changed" notices in an always-present live region.



From T05 review (minor): a night moved past a long visit can leave a short extra day; explain why "later" is disabled on long-visit nights. spec/architecture.md / README should note that the default map style uses OSM raster tiles (development only).

From T11 review (minor, server): add an overall routing deadline and cancel on client abort; document memory needs, same-origin-over-HTTP behind a proxy, and that very low router location limits can refuse large trips.
From T06: the reload race that can drop an edit made just before reload probably also affects other TripStore writes (trip-storage.ts).
