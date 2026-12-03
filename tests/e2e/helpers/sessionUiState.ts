import { expect, type APIRequestContext, type Page } from "@playwright/test";

type SessionUiStateSnapshot = { revision: number; initialized: boolean };
type SessionUiStateResponse = { sessionUiState: SessionUiStateSnapshot };

export interface OwnedSessionUiStateOptions { readonly ownedOrigin: string; readonly mutationHeaders: Readonly<Record<string, string>> }
/** Seed intentional user metadata through the ONE revisioned CAS path. Legacy callers remain relative. */
export async function seedSessionUiState(page: Page, fields: Record<string, unknown>, options?: OwnedSessionUiStateOptions) {
  const request: APIRequestContext = page.request;
  let endpoint = "/api/session-ui-state";
  if (options) {
    const origin = new URL(options.ownedOrigin);
    if (origin.origin !== options.ownedOrigin || origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || !origin.port
      || origin.username || origin.password || options.mutationHeaders.Origin !== options.ownedOrigin || !options.mutationHeaders["x-pi-web-client-id"]) throw new Error("Owned UI-state origin/intent mismatch");
    endpoint = `${options.ownedOrigin}${endpoint}`;
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const read = options ? await request.get(endpoint, { headers: options.mutationHeaders }) : await request.get("/api/session-ui-state");
    expect(read.ok(), `Cannot seed UI state: GET returned ${read.status()}`).toBe(true);
    const { sessionUiState } = await read.json() as SessionUiStateResponse;
    expect(Number.isSafeInteger(sessionUiState?.revision) && sessionUiState.revision >= 0).toBe(true);
    expect(typeof sessionUiState.initialized).toBe("boolean");
    const response = await request.patch(endpoint, {
      ...(options ? { headers: options.mutationHeaders } : {}),
      data: { ...fields, expectedRevision: sessionUiState.revision, ...(!sessionUiState.initialized ? { initialize: true } : {}) },
    });
    if (response.status() === 409) continue;
    expect(response.ok(), `Cannot seed UI state: PATCH returned ${response.status()} ${await response.text()}`).toBe(true);
    return;
  }
  throw new Error("Cannot seed UI state: four consecutive revision conflicts in isolated mock fixture");
}
