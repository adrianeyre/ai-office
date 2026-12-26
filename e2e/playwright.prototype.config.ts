import { defineConfig, devices } from "@playwright/test";

// The MCP Servers prototype (`pnpm --filter @ai-office/e2e prototype`): the
// page on a made-up office, with no server or database. It measures the
// map's frame rate at the size the PRD sets (FR-306), checks it stays
// readable there, and takes the pictures in the art direction and the
// guide. A frame rate is only true on the machine it was measured on, with
// its GPU, so this is run by hand and not in CI. It draws to no screen: one
// that is asleep, or runs at 30 Hz, would be what was measured.
export default defineConfig({
  testDir: "./prototype",
  timeout: 120_000,
  workers: 1,
  reporter: [["list"]],
  outputDir: "test-results/prototype",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:3051",
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: "pnpm --filter @ai-office/web prototype:serve",
    url: "http://127.0.0.1:3051",
    reuseExistingServer: true,
  },
  projects: [
    {
      name: "chromium",
      use: {
        channel: "chromium",
        launchOptions: { args: ["--enable-gpu"] },
      },
    },
  ],
});
