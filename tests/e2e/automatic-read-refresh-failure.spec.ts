import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";
const stamp = "2026-01-01T00:00:00.000Z";
for (const manualUnread of [false, true]) test(`overview has no deferred transcript refresh; exit really opens and reads (manual=${manualUnread})`, async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: stamp }] });
  await seedOverviewHistory(page, { lane: "pinned", layout: "list", showRead: true, search: "", scrollTop: 0 });
  let transcriptRequests = 0;
  await page.route(/\/api\/messages(?:\?|$)/, route => { transcriptRequests++; return route.fulfill({ status: 503, body: "overview must not request a transcript" }); });
  const reads: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) reads.push(request.postDataJSON().sessionId); });
  await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await page.waitForLoadState("networkidle");
  await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "agent_settled" } } });
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]'); await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Unread");
  expect(transcriptRequests).toBe(0); expect(reads).toEqual([]);
  if (manualUnread) {
    await card.locator(".sessionLaneDrawerActions").click(); await page.locator(".sessionInspector").getByRole("button", { name: "Mark as read", exact: true }).click();
    await card.locator(".sessionLaneDrawerActions").click(); await page.locator(".sessionInspector").getByRole("button", { name: "Mark as unread", exact: true }).click();
    reads.length = 0;
  }
  await page.unroute(/\/api\/messages(?:\?|$)/);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((entry: { sessionId: string }) => entry.sessionId)).not.toContain("mock-current");
  expect(reads).toEqual(["mock-current"]); await expect(page.locator("#messages")).toBeVisible();
});
