# T33 Server: link trips to users
Store trips against the signed-in user (T32), so they can be found again from another device. This is the "optional account later" in F19.
- New table for a user's trips, keyed by user id and trip id, holding the whole trip as validated by core's `parseTrip`.
- List, read, save and delete routes that only ever touch the caller's own trips. No user: `401`. Another user's trip: `404`.
- Saving carries a revision; a stale one answers `409` so one device cannot silently overwrite another.
- Record the owner on shares, API trips and co-editing rooms created while signed in (nullable column, added to existing databases without losing rows). Existing token and key access is unchanged.
- Per-user storage limit, counted within `MAX_STORAGE_BYTES`. Writes are rate limited.
- State-changing routes refuse other origins (cookie-based sign-in makes cross-site requests possible).
- Tests: isolation between two users, stale revision, migration of an existing database, quota, cross-origin write.
