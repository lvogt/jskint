import { defineConfig } from "@playwright/test";

// The demos in real browsers (README.md, "Browser tests"): `pnpm test:e2e`, not part of
// `pnpm check`.

const PORT = 4183;
const VITE = "node node_modules/vite/bin/vite.js";
/** Inside node_modules: neither `dist/` (a build to deploy) nor anything to ignore. */
const BUILD = "node_modules/.cache/jskint-e2e";

export default defineConfig({
  testDir: "e2e",
  outputDir: "e2e/results",
  reporter: [["list"], ["html", { outputFolder: "e2e/report", open: "never" }]],
  fullyParallel: true,
  workers: 3,
  timeout: 120_000,
  globalTimeout: 20 * 60_000,
  use: {
    baseURL: `http://localhost:${PORT}/`,
    viewport: { width: 1100, height: 800 },
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    {
      name: "firefox",
      use: {
        browserName: "firefox",
        launchOptions: {
          firefoxUserPrefs: {
            // headless Firefox reports no mouse: JSKINT would take it for a touch device
            "ui.primaryPointerCapabilities": 6,
            "ui.allPointerCapabilities": 6,
          },
        },
      },
    },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: {
    // without pnpm: its child would outlive it, and Playwright wait for the server forever
    command: `${VITE} build --outDir ${BUILD} && exec ${VITE} preview --outDir ${BUILD} --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: false,
  },
});
