import { readFileSync } from "node:fs";

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function assertNativeFreshHeader(value: unknown, sessionId: string, cwd: string): void {
  if (
    !object(value) ||
    value.type !== "session" ||
    value.id !== sessionId ||
    value.cwd !== cwd ||
    typeof value.version !== "number" ||
    !Number.isInteger(value.version) ||
    value.version < 1 ||
    typeof value.timestamp !== "string" ||
    !Number.isFinite(Date.parse(value.timestamp)) ||
    value.parentSession !== undefined
  )
    throw new Error("SDK session header does not match the new session");
}

export interface NativeEntryBase extends Record<string, unknown> {
  id: string;
  parentId: string | null;
  type: string;
  timestamp: string;
}

export function assertNativeEntryBase(value: unknown): asserts value is NativeEntryBase {
  if (
    !object(value) ||
    typeof value.id !== "string" ||
    !value.id ||
    !(value.parentId === null || typeof value.parentId === "string") ||
    typeof value.type !== "string" ||
    typeof value.timestamp !== "string" ||
    !Number.isFinite(Date.parse(value.timestamp))
  )
    throw new Error("Invalid SDK history entry");
}

export function parseNativeSessionJsonl(bytes: Uint8Array): readonly unknown[] {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);
}

/** Read the actual SDK-written session file after the session has settled. */
export function withNativeSessionSource<T>(
  request: { path: string },
  validate: (source: { bytes: Buffer }) => T,
): T {
  return validate({ bytes: readFileSync(request.path) });
}
