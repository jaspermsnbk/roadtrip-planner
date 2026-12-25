# T11 Optional server (F10, F6)
- Hono on Node, SQLite, in `projects/server`; the web app works without it.
- Share service: store, fetch, revoke with a secret token; app can be pointed at its address.
- Public API: create trip, read itinerary, request cost estimate, reusing core. Documented.
- Caching, rate-limited provider proxy limited to configured upstreams (no open proxy/SSRF). Input validation and size limits.
