import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Location only. Source snapshots belong to external review, not each SDK case. */
export const scriptedProjectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
