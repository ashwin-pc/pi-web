import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { nextRealtimeHello } from "./helpers/realtimeReady.js";

// PRODUCT FRONTEND WIRE-FAULT regression, NOT real SDK execution/migration
// evidence. Normal mock fixture IDs and runtime DTOs below are explicit frontend
// inputs. No agent_event, AgentSession, model callback, history, usage or SDK
// timestamp is fabricated. The real application owns activation/reduction/DOM.
test("a delayed same-owner open snapshot cannot revive compaction after a newer terminal runtime", async ({ page }) => {
  const currentId = "mock-current";
  const olderId = "mock-older";
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", { data: {
    appearance: { density: "comfortable", accentColor: "#e2b15f", loadingAnimation: "fireworks" },
    composer: { queueMode: "steer", expanded: false },
    defaults: { model: null, thinkingLevel: null, pinNewSessions: false },
  } });
  await seedSessionUiState(page, { pinnedSessions: [{ id: currentId }, { id: olderId }] });
  const currentResponse = await page.request.get(`/api/state?sessionId=${currentId}`);
  const olderResponse = await page.request.get(`/api/state?sessionId=${olderId}`);
  expect(currentResponse.ok()).toBe(true);
  expect(olderResponse.ok()).toBe(true);
  const current = await currentResponse.json() as Record<string, unknown>;
  const older = await olderResponse.json() as Record<string, unknown>;
  expect(current.sessionId).toBe(currentId);
  expect(older.sessionId).toBe(olderId);
  const existingRuntime = current.runtime && typeof current.runtime === "object"
    ? current.runtime as Record<string, unknown> : {};
  const staleOpen = {
    ...current, sessionName: "Late open metadata applied", sessionTitle: "Late open metadata applied",
    isCompacting: true, isStreaming: false, isRetrying: false,
    runtime: { ...existingRuntime, loaded: true, isRunning: true, isCompacting: true, isStreaming: false, isRetrying: false },
  };
  const terminalSnapshot = {
    ...current, sessionName: "Newer terminal snapshot applied", sessionTitle: "Newer terminal snapshot applied",
    isCompacting: false, isStreaming: false, isRetrying: false,
    runtime: { ...existingRuntime, loaded: true, isRunning: false, isCompacting: false, isStreaming: false, isRetrying: false },
  };

  let releaseOpen!: () => void;
  const released = new Promise<void>(resolve => { releaseOpen = resolve; });
  let openArrived!: () => void;
  const arrived = new Promise<void>(resolve => { openArrived = resolve; });
  let terminalSent = false;
  let sendRuntimeFixture: ((isCompacting: boolean) => void) | undefined;
  await page.routeWebSocket(url => url.pathname === "/ws", socket => {
    const server = socket.connectToServer();
    server.onMessage(message => socket.send(message));
    // Frontend protocol simulation only: real realtime.ts receives its normal
    // runtime DTO. This is not an asserted SDK cancellation/lifecycle event.
    sendRuntimeFixture = isCompacting => socket.send(JSON.stringify({
      type: "session_runtime_changed", sessionId: currentId,
      runtime: { loaded: true, isRunning: isCompacting, isStreaming: false, isRetrying: false, isCompacting, pendingMessageCount: 0 },
    }));
  });
  await page.route("**/api/sessions/open", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const payload = route.request().postDataJSON() as { sessionId?: string };
    if (payload.sessionId === olderId) return route.fulfill({ json: { ok: true, ...older } });
    if (payload.sessionId !== currentId) return route.continue();
    // Capture an old true snapshot at the original open-request boundary.
    openArrived();
    await released;
    await route.fulfill({ json: { ok: true, ...staleOpen } });
  });
  await page.route("**/api/state?*", route => {
    const url = new URL(route.request().url());
    if (terminalSent && route.request().method() === "GET" && url.searchParams.get("sessionId") === currentId)
      return route.fulfill({ json: { ok: true, ...terminalSnapshot } });
    return route.continue();
  });

  try {
    const hello = nextRealtimeHello(page);
    await page.goto(`/?sessionId=${currentId}`);
    await hello;
    await expect(page.locator("#connectionStatus")).toBeHidden();
    await page.locator(".sessionBarTab").filter({ hasText: "Older mock session" }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === olderId);
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await page.locator(".sessionBarTab").filter({ hasText: "Current mock session" }).click();
    await arrived;
    if (!sendRuntimeFixture) throw new Error("Normal frontend WebSocket was not connected");
    sendRuntimeFixture(true);
    await expect(page.locator("#contextMeter")).toHaveClass(/\bcompacting\b/);
    terminalSent = true;
    sendRuntimeFixture(false);
    // The actual handler's ordinary title/state refresh supplies this marker.
    // It proves the newer false snapshot was applied before releasing old open,
    // preventing a later false HTTP response from accidentally masking the bug.
    await expect(page.locator("#statusTitle")).toHaveText("Newer terminal snapshot applied");
    await expect(page.locator("#contextMeter")).not.toHaveClass(/\bcompacting\b/);
    await expect(page.locator("#stopButton")).toBeHidden();

    releaseOpen();
    // Metadata/navigation must still hydrate, even when stale runtime is refused.
    await expect(page.locator("#statusTitle")).toHaveText("Late open metadata applied");
    await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === currentId);
    // Intended BEFORE failure on b85e: real applyOpenedSession revives true.
    await expect(page.locator("#contextMeter")).not.toHaveClass(/\bcompacting\b/);
    await expect(page.locator("#contextMeterLabel")).not.toHaveText("compacting");
    await expect(page.locator("#stopButton")).toBeHidden();
  } finally {
    releaseOpen();
  }
});
