import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.PORT ?? 47310);
const DEV_PORT = Number(process.env.DEV_PORT ?? 47311);

const chrome = {
  ...devices["Desktop Chrome"],
  viewport: { width: 390, height: 844 },
  serviceWorkers: "block" as const,
};

export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  fullyParallel: true,
  workers: 4,
  reporter: [["list"]],
  webServer: [
    {
      command: `bunx vite preview --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: true,
    },
    {
      command: `bunx vite --port ${DEV_PORT} --strictPort`,
      url: `http://localhost:${DEV_PORT}`,
      reuseExistingServer: true,
    },
  ],
  projects: [
    {
      name: "dev",
      use: { baseURL: `http://localhost:${DEV_PORT}`, ...chrome },
      testIgnore: [
        "api-bypass.spec.ts",
        "prod-build.spec.ts",
        "offline.spec.ts",
        "proof-progress-inp.spec.ts",
        "proof-preview-inp.spec.ts",
        "proof-workout-inp.spec.ts",
        "pwa-history.spec.ts",
        "sw-update.spec.ts",
        "trainer-plan-prod.spec.ts",
      ],
    },
    {
      name: "preview",
      use: { baseURL: `http://localhost:${PORT}`, ...chrome },
      testMatch: [
        "api-bypass.spec.ts",
        "prod-build.spec.ts",
        "offline.spec.ts",
        "proof-progress-inp.spec.ts",
        "proof-preview-inp.spec.ts",
        "proof-workout-inp.spec.ts",
        "pwa-history.spec.ts",
        "sw-update.spec.ts",
        "trainer-plan-prod.spec.ts",
      ],
    },
  ],
});
