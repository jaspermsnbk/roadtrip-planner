# T34 Web app: signed-in user
Show who is signed in when the server reports a user (T32). Without a server or a user, the app looks and works as it does today.
- Call `GET /api/me` on the configured server; show the name and a sign-out link (address from `config.json`, hidden if unset).
- Handle an expired session: the service worker can still serve the app while server requests are redirected to sign-in or refused. Detect this, say so, and offer to sign in again with a full page load that is not answered from the service worker cache.
- Check the installed PWA behind forward auth: the manifest and service worker updates must load (the manifest link may need `crossorigin="use-credentials"`), and offline use must still work.
- Tests with a fake server: no server, no user, user, expired session.
