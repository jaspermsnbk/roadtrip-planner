import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env['E2E_PORT'] ?? 4300);

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  // Each map renders in software on the CPU: more workers than this run into test timeouts.
  workers: 4,
  forbidOnly: !!process.env['CI'],
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    channel: 'chrome',
    trace: 'retain-on-failure',
    // Playwright's routes miss what a service worker fetches. `pwa.spec.ts` allows it again.
    serviceWorkers: 'block',
    // Software WebGL, so the map renders headless.
    launchOptions: {
      args: [
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        // Second line of defense behind e2e/fixtures.ts: no name but localhost resolves.
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
      ],
    },
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 360, height: 740 } } },
  ],
  webServer: {
    command: `pnpm exec ng serve --port ${port}`,
    url: `http://localhost:${port}`,
    // Never test another worktree's server by accident.
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
