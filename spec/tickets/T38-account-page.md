# T38 Account page (F19)
A page where a signed-in user sees who they are, switches to another account and manages the data the server holds for them.
- Lazy-loaded `/account` route. An "Account" link sits at the far right of the header, after Help, and fits at 360px. It is shown only where a server can report users (`Session.server`); otherwise the app looks as it does today, and the page says accounts are not available.
- The page shows the name and email, or offers sign-in when signed out or expired (T34). Name and email come from the sign-in provider and are not editable here.
- Switch account: sign out at `signOutUrl`, then sign in as someone else. The proxy holds one session, so the app does not keep several accounts signed in at once. Without `signOutUrl`, say that switching is not available. Check with a live proxy that signing out ends on a sign-in page that lets a different account be chosen.
- Say that trips in this browser stay here after switching, and are visible to whoever uses the browser. Nothing of one user's is uploaded to another's account (T35).
- Manage account data:
  - List the account trips with the storage used and the limit.
  - Download all account trips as a file that can be imported again.
  - Delete one trip, or all account data, after a confirmation that names what is lost. Local copies stay, unlinked.
- Deleting all account data removes the user's trips and removes their id from shares, API trips and co-editing rooms. Those keep working for anyone with their token or key, and the confirmation says so. It does not delete the login at the provider.
- Another device still linked to a deleted trip must not upload it again without asking.
- The account bar's name and sign-out link move to this page; the expired-session message stays on every page.
- New server routes touch only the caller's data, refuse other origins and are rate limited (as in T33). Add them to `projects/server/README.md`.
- Out of scope: creating or editing logins. Merging two logins into one account is T39.
- Tests: no server, signed out, signed in, expired; export then import; delete all leaves another user's data alone; a second device after deletion; cross-origin delete refused.
