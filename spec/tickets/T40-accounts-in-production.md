# T40 Turn accounts on in production (F19, F20)
The live deployment signs people in at the proxy but does not tell the server who they are, so account trips (T35) are not available. Turn them on. The settings live in the home-lab repository; see "Signing in" in `deploy/chart/README.md`.
- First make the cluster enforce NetworkPolicy, and check it with a request that must fail. The server believes the identity headers, so this comes before anything else. Enforcement is cluster-wide: check the other apps afterwards.
- Set `server.authHeaders` (`sub`, `name`, `email`), `web.config.signOutUrl` and `networkPolicy.enabled`.
- Set `networkPolicy.webFrom` to the ingress controller actually used; the chart's default may not match.
- Check that the proxy's middleware lists every header named in `server.authHeaders`, on every route to the app.
- Check that only intended people can sign in: the tinyauth whitelist and the passkey provider's registration.
- Back up the server's volume first, or as part of T30: it will hold people's trips.
- Merging to the home-lab main branch deploys, so ask the user before that push and before changing the cluster.
- Gate, on the live app: `GET /api/me` answers the signed-in user; a trip saved to the account opens on a second device; sign-out works; a forged `Remote-Sub` is overwritten; both probes in the chart README fail.
