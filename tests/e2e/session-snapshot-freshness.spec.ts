import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import type { SessionRuntimeState } from "../../src/app/types.js";

// PRODUCT FRONTEND WIRE-FAULT regression, NOT SDK migration/cancel evidence.
// Maintained ownership seeds two genuine SDK setup turns. Runtime DTOs/metadata
// below are explicit frontend inputs, not SDK events/history/usage/results.
// The real application owns activation/reduction/DOM.
test("a delayed same-owner open snapshot cannot revive compaction after a newer terminal runtime", async ({ page, sdkApp: app }) => {
  const origin = app.listenerReceipt.origin;
  let currentId: string | undefined;
  let olderId: string | undefined;
  let older: Record<string, unknown> | undefined;
  let staleOpen: Record<string, unknown> | undefined;
  let terminalSnapshot: Record<string, unknown> | undefined;
  let faultsArmed = false;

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
    sendRuntimeFixture = isCompacting => {
      if (!faultsArmed || !currentId) throw new Error("Frontend fault owner is not assigned");
      const runtime: SessionRuntimeState = {
        loaded: true, isRunning: isCompacting, isStreaming: false, isRetrying: false, isCompacting, pendingMessageCount: 0,
        // Explicit SYNTHETIC FRONTEND timestamp, not an SDK lifecycle timestamp
        // or clock override. A nonempty start is required by the existing
        // terminal-runtime guard if setup terminal events were observed.
        ...(isCompacting ? { startedAt: new Date().toISOString() } : {}),
      };
      socket.send(JSON.stringify({ type: "session_runtime_changed", sessionId: currentId, runtime }));
    };
  });
  await page.route("**/api/sessions/open", async route => {
    if (!faultsArmed || !older || !staleOpen || route.request().method() !== "POST") return route.continue();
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
    if (faultsArmed && terminalSent && terminalSnapshot && route.request().method() === "GET" && url.searchParams.get("sessionId") === currentId)
      return route.fulfill({ json: { ok: true, ...terminalSnapshot } });
    return route.continue();
  });

  try {
    // Eager public setup owns headers/settings/pins, real hello/navigation and
    // sticky browser close. Interceptors above pass setup traffic unchanged.
    const fixture = await ScriptedProviderPage.openRoles(app, page, "slowBackground", "markdown", "both");
    currentId = fixture.current.sessionId;
    olderId = fixture.older.sessionId;
    const current = await app.state(currentId);
    older = await app.state(olderId);
    expect(current.sessionId).toBe(currentId);
    expect(older.sessionId).toBe(olderId);
    const existingRuntime = current.runtime && typeof current.runtime === "object"
      ? current.runtime as Record<string, unknown> : {};
    staleOpen = {
      ...current, sessionName: "Late open metadata applied", sessionTitle: "Late open metadata applied",
      isCompacting: true, isStreaming: false, isRetrying: false,
      runtime: { ...existingRuntime, loaded: true, isRunning: true, isCompacting: true, isStreaming: false, isRetrying: false },
    };
    terminalSnapshot = {
      ...current, sessionName: "Newer terminal snapshot applied", sessionTitle: "Newer terminal snapshot applied",
      isCompacting: false, isStreaming: false, isRetrying: false,
      runtime: { ...existingRuntime, loaded: true, isRunning: false, isCompacting: false, isStreaming: false, isRetrying: false },
    };
    faultsArmed = true;
    await expect(page.locator("#connectionStatus")).toBeHidden();
    await page.locator(".sessionBarTab").filter({ hasText: fixture.older.name }).click();
    await expect(page).toHaveURL(url => url.origin === origin && url.searchParams.get("sessionId") === olderId);
    await expect(page.locator("#statusTitle")).toHaveText(fixture.older.name);
    await page.locator(".sessionBarTab").filter({ hasText: fixture.current.name }).click();
    await arrived;
    if (!sendRuntimeFixture) throw new Error("Owned frontend WebSocket was not connected");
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
    await expect(page).toHaveURL(url => url.origin === origin && url.searchParams.get("sessionId") === currentId);
    // Intended BEFORE failure on b85e: real applyOpenedSession revives true.
    await expect(page.locator("#contextMeter")).not.toHaveClass(/\bcompacting\b/);
    await expect(page.locator("#contextMeterLabel")).not.toHaveText("compacting");
    await expect(page.locator("#stopButton")).toBeHidden();
  } finally {
    releaseOpen();
  }
});
