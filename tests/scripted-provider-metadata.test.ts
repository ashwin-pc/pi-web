import type { Page } from "@playwright/test";
import { describe, expect, it, vi } from "vitest";
import { seedSessionUiState } from "./e2e/helpers/sessionUiState.js";
import {
  scriptedBrowserHeaders,
  scriptedMutationHeaders,
} from "./fixtures/scriptedProviderHostApp.js";
import { scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";
const fixture = scriptedUnitFixtures();
describe("owned browser metadata header/CAS UNIT compatibility (no browser)", () => {
  function metadataPage(initialized = false, conflicts = 0) {
    let revision = 7;
    const get = vi.fn(async (_url: string, _options?: unknown) => ({
      ok: () => true,
      status: () => 200,
      json: async () => ({ sessionUiState: { revision: revision++, initialized } }),
    }));
    const patch = vi.fn(async (_url: string, _options?: unknown) => ({
      status: () => (conflicts-- > 0 ? 409 : 200),
      ok: () => true,
      text: async () => "ok",
    }));
    return { page: { request: { get, patch } } as unknown as Page, get, patch };
  }
  it("browser-global identity has NO client-id override; normal helper mutations retain explicit origin/intent", () => {
    expect(scriptedBrowserHeaders).toEqual({ "x-scripted-fixture-user": "synthetic-owner" });
    const headers = scriptedMutationHeaders("http://127.0.0.1:12345");
    expect(headers).toMatchObject({
      Origin: "http://127.0.0.1:12345",
      "x-pi-web-client-id": "scripted-fixture-client",
      "x-pi-web-test-client-intent": "playwright-test",
    });
    expect(() => scriptedMutationHeaders("http://example.com")).toThrow("loopback origin");
  });
  it("legacy relative GET/PATCH CAS retains all revision/initialize semantics without added headers", async () => {
    const f = metadataPage();
    const fields = { pinnedSessions: [{ id: "legacy-role" }] };
    await seedSessionUiState(f.page, fields);
    expect(f.get.mock.calls).toEqual([["/api/session-ui-state"]]);
    expect(f.patch.mock.calls).toEqual([
      ["/api/session-ui-state", { data: { ...fields, expectedRevision: 7, initialize: true } }],
    ]);
  });
  it("owned-origin branch uses same CAS loop and explicit authenticated mutation headers", async () => {
    const f = metadataPage(true, 1);
    const origin = "http://127.0.0.1:12345";
    const headers = scriptedMutationHeaders(origin);
    await seedSessionUiState(
      f.page,
      { pinnedSessions: [] },
      { ownedOrigin: origin, mutationHeaders: headers },
    );
    expect(f.get.mock.calls).toEqual([
      [`${origin}/api/session-ui-state`, { headers }],
      [`${origin}/api/session-ui-state`, { headers }],
    ]);
    expect(f.patch.mock.calls).toEqual([
      [
        `${origin}/api/session-ui-state`,
        { headers, data: { pinnedSessions: [], expectedRevision: 7 } },
      ],
      [
        `${origin}/api/session-ui-state`,
        { headers, data: { pinnedSessions: [], expectedRevision: 8 } },
      ],
    ]);
  });
  it("owned empty pins commits initialized metadata before navigation without forcing an initialized store", async () => {
    const f = metadataPage(false);
    const origin = "http://127.0.0.1:12345";
    const headers = scriptedMutationHeaders(origin);
    await seedSessionUiState(
      f.page,
      { pinnedSessions: [] },
      { ownedOrigin: origin, mutationHeaders: headers },
    );
    expect(f.patch.mock.calls).toEqual([
      [
        `${origin}/api/session-ui-state`,
        { headers, data: { pinnedSessions: [], expectedRevision: 7, initialize: true } },
      ],
    ]);
  });
  it("four conflicts still throw rather than retrying or weakening the original CAS guard", async () => {
    const f = metadataPage(false, 4);
    await expect(seedSessionUiState(f.page, {})).rejects.toThrow(
      "four consecutive revision conflicts in isolated mock fixture",
    );
    expect(f.get).toHaveBeenCalledTimes(4);
    expect(f.patch).toHaveBeenCalledTimes(4);
  });
});
