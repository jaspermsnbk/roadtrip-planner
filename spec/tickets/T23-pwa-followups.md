# T23 PWA and offline follow-ups
Minor items left over from the T12 review.
- After the service worker takes control, fetch config.json and the map style once so first-visit offline works.
- Fix the `databases()` comment in trip-store.ts (a wrongly omitted trip is not re-listed).
- Note that ngsw `!/server/**` exclusions do not apply on subpath deploys.
- State the 2 MB share limit in README.
