# T35 Web app: trips linked to your account
Let a signed-in user keep trips on the server and open them on another device (T33).
- Local-first stays: trips live in the browser and nothing is uploaded until the user chooses to link a trip.
- Trips page: link a local trip, see which trips are linked, open account trips not yet on this device, unlink, delete.
- Save changes to linked trips in the background; keep working offline and retry.
- On a `409` conflict, keep both copies and tell the user. Never drop edits silently.
- Signing out or switching user does not upload one user's trips to another's account.
- Tests: link, open on a fresh device, offline edit then sync, conflict, user switch.
