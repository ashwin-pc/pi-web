import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";
import base from "../playwright.config.js";

if (process.platform !== "linux") throw new Error("Temporary SDK baseline creation is Linux-only");

const root = fileURLToPath(new URL("../", import.meta.url));
const capture = resolve(root, ".pi/web/artifacts/sdk-linux-capture");

// TEMPORARY creation candidates, never regression approval. No source golden
// directory is consulted or written. Remove after reviewed Linux baselines land.
// One config object avoids defineConfig's multi-argument web-server concatenation.
export default defineConfig({
  ...base,
  testDir: resolve(root, "tests/e2e"),
  testMatch: "sdk-website-story-bindings.spec.ts",
  projects: base.projects?.filter(project => ["mobile", "tablet", "desktop"].includes(project.name ?? "")),
  webServer: [], // These canonical SDK fixtures own their real servers.
  outputDir: resolve(capture, "test-results"),
  snapshotPathTemplate: `${resolve(capture, "candidates")}/{platform}/{arg}{ext}`,
  updateSnapshots: "missing",
  reporter: [["list"], ["json", { outputFile: resolve(capture, "report.json") }]],
});
