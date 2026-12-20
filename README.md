# Road Trip Planner

Free, open-source, local-first road trip planner. See `SPEC.md` for scope and `ARCHITECTURE.md` for the code layout.

## Development

Requires Node 24 and pnpm (and Google Chrome for end-to-end tests).

```bash
pnpm install
pnpm start       # http://localhost:4200
pnpm build       # static SPA in dist/roadtrip-planner/browser
pnpm test        # web app unit tests
pnpm test:core   # core library type-check and tests
pnpm e2e         # Playwright + axe; set E2E_PORT to change the port
```
