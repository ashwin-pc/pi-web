import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/** Resolve pi-web-owned state: explicit legacy override, scoped home, legacy path. */
export function resolveWebHomePath(file: string, legacyPath: string, override?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (override) return override;
  return env.PI_WEB_HOME ? join(env.PI_WEB_HOME, file) : legacyPath;
}

/** Pi-compatible config location, independent of the optional Pi SDK. */
export function resolveAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  let value = env.PI_CODING_AGENT_DIR;
  if (!value) return join(homedir(), ".pi", "agent");
  if (process.platform === "win32" && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) {
    const match = value.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
    if (match) value = `${match[1].toUpperCase()}:\\${match[2]?.replaceAll("/", "\\") ?? ""}`;
  }
  if (value === "~") return homedir();
  if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))) return join(homedir(), value.slice(2));
  return value.startsWith("file://") ? fileURLToPath(value) : value;
}
