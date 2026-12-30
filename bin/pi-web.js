#!/usr/bin/env node
import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = fileURLToPath(new URL("..", import.meta.url));
const env = { ...process.env };
const waitForExit = child => new Promise((resolve, reject) => {
  child.on("exit", (code, signal) => resolve({ code, signal }));
  child.on("error", reject);
});

if (process.argv[2] === "auth") {
  const child = spawn(process.execPath, ["--import", "tsx", join(appDir, "server", "auth", "cli.ts"), ...process.argv.slice(3)], { cwd: appDir, env, stdio: "inherit" });
  const result = await waitForExit(child);
  process.exit(result.code ?? 1);
}

env.PI_WEB_CWD ||= process.cwd();
env.PI_WEB_DEV = "0";
env.NODE_ENV = "production";

// Use the same validated selection as the server; custom specifiers need not be loaded here.
const { tsImport } = await import("tsx/esm/api");
const { harnessSpecifiers } = await tsImport("./server/harnesses/config.ts", new URL("../", import.meta.url).href);
const { installedHarnesses } = await tsImport("./server/bundled/manifest.ts", new URL("../", import.meta.url).href);
for (const name of harnessSpecifiers(env)) await installedHarnesses.get(name)?.onboarding?.(env, appDir);

const child = spawn(process.execPath, ["--import", "tsx", "supervisor.ts"], {
  cwd: appDir,
  env,
  stdio: "inherit",
});

const forwardedSignals = ["SIGINT", "SIGTERM", "SIGHUP"];
for (const signal of forwardedSignals) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}

child.on("exit", (code, signal) => {
  for (const forwardedSignal of forwardedSignals) process.removeAllListeners(forwardedSignal);
  const signalNumber = signal ? osConstants.signals[signal] : undefined;
  process.exit(code ?? (signalNumber ? 128 + signalNumber : 0));
});

child.on("error", (error) => {
  console.error(`pi-web failed to start: ${error.message}`);
  process.exit(1);
});
