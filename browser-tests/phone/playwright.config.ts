import { defineConfig, devices } from "@playwright/test";

// The Keeper app in real browsers at a phone's size, against a made-up API
// (src/fake-api.ts): nothing leaves the machine. Run by
// .github/workflows/phone.yml after `next build` in apps/web-console-next.
export default defineConfig({
  testDir: "src",
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 2,
  retries: 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://127.0.0.1:3001",
    serviceWorkers: "block",
    trace: "retain-on-failure",
    locale: "en-GB",
    timezoneId: "Asia/Kolkata",
  },
  webServer: {
    command: "node_modules/.bin/next start -H 127.0.0.1 -p 3001",
    cwd: "../../apps/web-console-next",
    url: "http://127.0.0.1:3001/login",
    timeout: 60_000,
    env: { CONSOLE_DEPLOY_ENV: "stage", NEXT_TELEMETRY_DISABLED: "1" },
  },
  projects: [
    { name: "android", use: { ...devices["Pixel 7"] }, testIgnore: /desktop/ },
    { name: "iphone", use: { ...devices["iPhone 14"] }, testIgnore: /desktop/ },
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, testMatch: /desktop/ },
    // Safari on a Mac, as near as Linux has it (keeper-desktop).
    { name: "desktop-webkit", use: { ...devices["Desktop Safari"] }, testMatch: /desktop/ },
  ],
});
