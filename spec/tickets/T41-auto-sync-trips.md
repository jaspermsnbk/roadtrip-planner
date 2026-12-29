# T41 Web app: trips save to your account and load on every visit (F19)
Replace "link a trip" (T35) with automatic sync. A signed-in user never has to think about it: every trip they create is saved to their account, and every account trip is on the device when they open the app.
- Signed in: a new trip is saved to the account right away, with no link step. Edits keep going through the existing background save (debounce, offline retry, revision check from T33/T35).
- On load, and when the user signs in or the tab regains focus, pull the account's trip list and fetch every trip not yet on this device, or newer on the server. No "open from account" step.
- Remove the per-trip link and unlink controls from the trips page. Each trip shows only its save state (saved, waiting, offline, conflict, failed). Keep the delete choices below.
- Local-first stays: signed out, or no server, the app works exactly as today and nothing leaves the browser.
- Trips already on this device when someone first signs in:
  - Trips never linked to any account are uploaded after one confirmation that names the count ("Save 4 trips to your account?"). Declining leaves them local and asks again only when new unlinked trips appear.
  - Trips linked to a different account are never uploaded (T35 rule on user switch).
- Deleting a trip asks whether to delete it everywhere or only remove it from this device. "Everywhere" deletes the account copy. "This device" must not be pulled back on the next load, so remember the choice per trip and per user until the user opens it again from the account.
- A trip deleted from the account on another device is removed here after the next pull, unless it has unsent edits. In that case keep it and say why. Never drop edits silently.
- Pulling never overwrites a local trip that has unsent changes. A difference on both sides is the existing `409` conflict handling: keep both copies and tell the user.
- Storage limit (T33): when auto-save would exceed it, stop saving the new trip, keep it local, and say so with a link to the account page (T38). Other trips keep syncing.
- A large account must not slow startup: show local trips immediately, pull in the background, fetch trip bodies lazily when listing is done.
- Shared trips, co-editing rooms and API trips keep their own access. Creating a trip from a share link or room does not by itself add it to the account.
- Update `spec/product.md` F19 and T35's "nothing is uploaded until the user chooses" line, which this ticket supersedes.
- Tests (fake server): create while signed in saves without a click; fresh device pulls everything on load; offline create syncs when back online; first sign-in with unlinked local trips (confirm, decline); user switch uploads nothing across accounts; delete everywhere vs this device; remote deletion; unsent edits survive a pull; quota reached; signed out is unchanged.
- Open question: should the first-sign-in upload of old local trips be automatic as well? Recommended: confirm once, because a browser may be shared and the local trips may not belong to the person signing in.
