import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
const stamp = "2026-01-01T00:00:00.000Z";
for (const manualUnread of [false, true]) test(`ready saved-open bootstrap survives a later refresh failure without reviving manual-canceled intent (manual=${manualUnread})`, async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: stamp }], sessionUnreadStates: [{ sessionId: "mock-current", unreadAt: stamp, updatedAt: stamp }] });
  await page.addInitScript(() => localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, open: true, lane: "pinned", layout: "list", showRead: true, search: "", scrollTop: 0 })));
  const reads: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) reads.push(request.postDataJSON()?.sessionId); });
  await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  // All initial state/settings/models/messages/readiness jobs finish before the
  // second genuine origin is introduced; the bootstrap read stays covered.
  await page.waitForLoadState("networkidle");
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerStatus')).toHaveText("Unread"); expect(reads).toEqual([]);
  let release!: () => void, seen!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), held = new Promise<void>(resolve => { seen = resolve; });
  await page.route(/\/api\/messages(?:\?|$)/, async route => { seen(); await gate; await route.fulfill({ status: 503, body: "controlled later refresh failure" }); });
  try {
    await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "agent_settled" } } }); await held;
    if (manualUnread) {
      const actions = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerActions');
      await actions.click(); await page.locator(".sessionInspector").getByRole("button", { name: "Mark as read", exact: true }).click();
      await actions.click(); await page.locator(".sessionInspector").getByRole("button", { name: "Mark as unread", exact: true }).click();
      // The deliberate manual read above is allowed. Track automatic reads
      // only after the subsequent manual unread has canceled the shared owner.
      reads.length = 0;
    }
    release(); await expect(page.locator("#messages")).toContainText("controlled later refresh failure");
    await page.getByRole("button", { name: "Close session overview", exact: true }).click();
    const unreadIds = async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((entry: { sessionId: string }) => entry.sessionId);
    if (manualUnread) { expect(await unreadIds()).toContain("mock-current"); expect(reads).toEqual([]); }
    else { await expect.poll(unreadIds).not.toContain("mock-current"); expect(reads).toEqual(["mock-current"]); }
  } finally { release(); }
});
