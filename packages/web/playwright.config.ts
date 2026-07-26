import { defineConfig, devices } from "@playwright/test";

const externalBaseUrl = process.env.TAXIS_BASE_URL;

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.e2e.ts",
  timeout: 30_000,
  fullyParallel: true,
  use: {
    baseURL: externalBaseUrl ?? "http://localhost:4173",
    trace: "retain-on-failure"
  },
  webServer: externalBaseUrl
    ? undefined
    : {
        command: "npm run dev -- -p 4173",
        url: "http://localhost:4173/api/health",
        reuseExistingServer: !process.env.CI,
        timeout: 120_000
      },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] }
    }
  ]
});
