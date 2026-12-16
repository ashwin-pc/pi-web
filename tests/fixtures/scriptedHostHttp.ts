export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function fixtureMismatch(label: string, expected: unknown, actual: unknown): string {
  return `${label}: expected ${String(expected)}, received ${String(actual)}`;
}

export function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected API object");
  return value as Record<string, unknown>;
}

export function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error("Expected API array");
  return value.map(record);
}

export const scriptedBrowserHeaders = { "x-scripted-fixture-user": "synthetic-owner" };
export function scriptedMutationHeaders(origin: string): Readonly<Record<string, string>> {
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port
  )
    throw new Error("Expected isolated loopback origin");
  return {
    ...scriptedBrowserHeaders,
    Origin: origin,
    "x-pi-web-client-id": "scripted-fixture-client",
    "x-pi-web-test-client-intent": "playwright-test",
  };
}

export interface ScriptedOwnedClient {
  close(): Promise<void>;
  failure?(): unknown;
}

export async function settleScriptedClient(client: ScriptedOwnedClient): Promise<void> {
  await client.close();
  const failure = client.failure?.();
  if (failure) throw failure;
}
