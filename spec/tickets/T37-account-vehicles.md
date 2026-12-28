# T37 Keep vehicles in your account
Let a signed-in user keep their vehicles on the server and use them on another device. Today they stay in one browser's `localStorage` (`roadtrip:vehicles`).
- Local-first stays: vehicles work without an account, and nothing is uploaded until the user chooses to save it.
- Server: per-user vehicle routes beside account trips, with the same identity, origin and `X-Roadtrip-User` checks. Validate with core's `parseVehicle`, detect stale revisions, and count vehicles against the storage limits.
- Web app: save a vehicle to the account, edit, unlink and delete.
- When signed in, account vehicles appear in the car selection by default, on any device, with no step to add them.
- If this browser has no chosen vehicle and the account has one or more, select the one with the longest full range (core's `vehicleRangeMeters`, gas and electric alike). A vehicle the user chose, or "none", is never overridden.
- Save changes to linked vehicles in the background; keep working offline and retry.
- On a conflict, keep both copies and tell the user. Never drop edits silently.
- Signing out or switching user does not upload one user's vehicles to another's account.
- Vehicles stay out of trip files, share links and co-editing. Which vehicle is selected stays per browser.
- Adding or syncing an account vehicle does not change any trip's mpg (see T25).
- Entries this version cannot read are kept, locally and on the server.
- Tests: save, open on a fresh device, default selection by range, an earlier choice kept, offline edit then sync, conflict, user switch, another user cannot read them.
