import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { isolatedAuthEnv } from "./tests/auth-isolation.js";

const port = Number(process.env.PLAYWRIGHT_PORT || 9876);
const authOnly = process.env.PI_WEB_E2E_AUTH === "1";
const trustedUser = "owner@example.test";
const runtimeDir = mkdtempSync(join(tmpdir(), "pi-web-playwright-"));
const settingsFile = (serverPort: number) => join(runtimeDir, `settings-${serverPort}.json`);
writeFileSync(settingsFile(port), JSON.stringify({ composer: { catchUpAfterHours: 0 } }));
const sessionUiStateFile = (serverPort: number) => join(runtimeDir, `session-ui-state-${serverPort}.json`);

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  // Allow Playwright's --shard option to distribute individual tests rather
  // than assigning the large pi-web.spec.ts file to a single long-running shard.
  fullyParallel: true,
  workers: 1,
  retries: process.env.CI ? 2 : 1,
  // Concurrent shard processes must not delete or overwrite each other's
  // failure artifacts while Playwright prepares its output directory.
  outputDir: join("test-results", String(port)),
  // The existing baselines were captured by the macOS CI job. System fonts
  // have different metrics on Linux; compare each platform to its own baseline.
  snapshotPathTemplate: process.platform === "darwin"
    ? "{testDir}/{testFilePath}-snapshots/{arg}{ext}"
    : "{testDir}/{testFilePath}-snapshots/{platform}/{arg}{ext}",
  expect: {
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.025,
    },
  },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // APIRequestContext mutations need intent without changing browser GET identity.
    extraHTTPHeaders: { "x-pi-web-test-client-intent": "playwright-test" },
    // Tracing this bundle can add several minutes to a retry while Playwright
    // collects and compresses source maps. Enable it only for focused debugging.
    trace: process.env.PI_WEB_E2E_TRACE === "1" ? "on-first-retry" : "off",
    // Production builds register a service worker. Its activation can reload a
    // page in the middle of an interaction, producing detached-element flakes
    // and 30-second retries that dominate the suite runtime.
    serviceWorkers: "block",
  },
  // These fixtures launch their own servers. The all-tests runner schedules
  // them exclusively after the viewport matrix, without an unused mock server.
  webServer: process.env.PI_WEB_E2E_ISOLATED === "1" ? undefined : {
    env: Object.fromEntries(Object.entries(isolatedAuthEnv()).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    // E2E runs against the preflight production build. Starting many embedded
    // Vite optimizers in parallel made sharded runs slow and resource-sensitive.
    command: `PI_WEB_DEV=0 NODE_ENV=test PI_WEB_MOCK=1 HOST=127.0.0.1 PORT=${port} PI_WEB_AUTH_STORE=${JSON.stringify(join(runtimeDir, `auth-${port}.json`))} PI_WEB_AUTH_MODE=${authOnly ? "external" : "none"} PI_WEB_AUTH_POLICY= PI_WEB_AUTH_METHODS= PI_WEB_AUTH_ORIGIN=http://127.0.0.1:${port} PI_WEB_AUTH_TRUSTED_HEADER=${authOnly ? "x-test-user" : ""} PI_WEB_AUTH_PROXY_PEERS= PI_WEB_CWD=$PWD PI_WEB_SETTINGS_FILE=${JSON.stringify(settingsFile(port))} PI_WEB_SESSION_UI_STATE_FILE=${JSON.stringify(sessionUiStateFile(port))} node --import tsx server.ts`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 20_000,
  },
  projects: [
    { name: "mobile", use: { ...devices["Pixel 5"] }, testIgnore: ["**/auth.spec.ts", "**/multi-auth.spec.ts"] },
    { name: "tablet", use: { viewport: { width: 768, height: 1024 } }, testIgnore: ["**/auth.spec.ts", "**/multi-auth.spec.ts"] },
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } }, testIgnore: ["**/auth.spec.ts", "**/identity-missing-custom.spec.ts", "**/multi-auth.spec.ts"] },
    { name: "isolated", use: { viewport: { width: 1280, height: 800 } }, testMatch: ["**/identity-missing-custom.spec.ts", "**/multi-auth.spec.ts"] },
    { name: "auth", use: { baseURL: `http://127.0.0.1:${port}`, viewport: { width: 1280, height: 800 }, extraHTTPHeaders: { "x-test-user": trustedUser } }, testMatch: ["**/auth.spec.ts"] },
  ],
});
