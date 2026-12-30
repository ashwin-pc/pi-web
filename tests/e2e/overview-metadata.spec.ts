import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";

const now = "2026-01-01T00:00:00.000Z";
test.beforeEach(async ({ page }) => { await page.request.post("/api/mock/reset"); });
test("metadata List never requests previews/history and explicit current selection canonically marks read", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, layout: "list" })));
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: now }] });
  await page.goto("/"); await expect(page.locator("#connectionStatus")).toBeHidden();
  const forbidden: string[] = []; page.on("request", request => { if (/response-previews|\/api\/messages/.test(request.url())) forbidden.push(request.url()); });
  await openAllLaneOverview(page);
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
  const card = page.locator('[data-session-id="mock-current"].sessionLaneDrawerCard');
  await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Unread");
  expect(forbidden).toEqual([]);
  const read = page.waitForRequest(request => request.url().endsWith("/api/session-ui-state/read") && request.postDataJSON()?.sessionId === "mock-current");
  await card.locator(".sessionLaneDrawerItem").click(); await read;
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates).toEqual([]);
});
test("explicit deep link cancels saved cover before activation and read", async ({ page }) => {
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-older", lane: "bookmarks", since: now }], sessionUnreadStates: [{ sessionId: "mock-older", unreadAt: now }] });
  await page.addInitScript(() => localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, open: true, lane: "pinned", showRead: false, search: "", layout: "cards", scrollTop: 0 })));
  const read = page.waitForRequest(request => request.url().endsWith("/api/session-ui-state/read") && request.postDataJSON()?.sessionId === "mock-older");
  await page.goto("/?sessionId=mock-older"); await read;
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
});
test("all retained cards reapply bucket and metadata search on canonical updates", async ({ page }) => {
  await seedSessionUiState(page, { lanes: ["mock-current", "mock-older"].map(sessionId => ({ sessionId, lane: "pinned", since: now })), sessionMarkers: [{ sessionId: "mock-current", color: "blue", updatedAt: now }], sessionNotes: [{ sessionId: "mock-older", note: "Searchable note", updatedAt: now }] });
  await page.goto("/"); await openAllLaneOverview(page);
  await page.getByRole("button", { name: "Filter sessions by bucket" }).click();
  await page.getByRole("button", { name: "Show Blue bucket", exact: true }).click();
  const older = page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]');
  await expect(older).toBeHidden(); await expect(page.locator(".sessionLaneDrawerCard")).toHaveCount(2);
  const state = (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState;
  await page.request.patch("/api/session-ui-state", { data: { expectedRevision: state.revision, sessionMarkers: [{ sessionId: "mock-older", color: "blue", updatedAt: new Date().toISOString() }] } });
  await expect(older).toBeVisible();
  await page.getByRole("searchbox").fill("searchable note"); await expect(older).toBeVisible();
  await page.getByRole("button", { name: "Cards", exact: true }).click(); await expect(older).toBeVisible();
  await page.getByRole("searchbox").fill("missing metadata"); await expect(older).toBeHidden();
});
test("bucket control labels/order reconcile live without replacing focused control or search", async ({ page }) => {
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: now }] });
  await page.goto("/"); await openAllLaneOverview(page); await page.getByRole("searchbox").fill("mock");
  await page.getByRole("button", { name: "Filter sessions by bucket" }).click();
  const blue = page.locator('[data-bucket="blue"]'); await blue.focus();
  await blue.evaluate(element => element.setAttribute("data-owner", "same"));
  const state = (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState;
  await page.request.patch("/api/session-ui-state", { data: { expectedRevision: state.revision, bucketLabels: { blue: "Builds" }, bucketOrder: ["red", "blue", "purple", "yellow", "green", "orange", "cyan", "pink"] } });
  await expect(blue).toHaveAttribute("aria-label", "Show Builds bucket");
  await expect(blue).toHaveAttribute("data-owner", "same"); await expect(blue).toBeFocused();
  await expect(page.getByRole("searchbox")).toHaveValue("mock");
  await expect(page.locator(".sessionLaneDrawerBucketFilters [data-bucket]").first()).toHaveAttribute("data-bucket", "red");
});
test("pointer cancellation flushes deferred read/marker projection and lost capture/blur clean drag", async ({ page }) => {
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: now }] });
  await page.goto("/"); await openAllLaneOverview(page);
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]'); const handle = card.locator(".sessionLaneDragHandle");
  for (const mode of ["pointercancel", "lostpointercapture", "blur"] as const) {
    await handle.dispatchEvent("pointerdown", { pointerId: 7, pointerType: "mouse", button: 0, clientX: 30, clientY: 150 });
    await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
    const state = (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState;
    await page.request.patch("/api/session-ui-state", { data: { expectedRevision: state.revision, sessionMarkers: [{ sessionId: "mock-current", color: "red", updatedAt: new Date().toISOString() }] } });
    if (mode === "lostpointercapture") await handle.dispatchEvent(mode); else await page.evaluate(({ mode }) => window.dispatchEvent(mode === "blur" ? new Event(mode) : new PointerEvent(mode, { pointerId: 7 })), { mode });
    await expect(card).not.toHaveClass(/reorder-pressed|dragging/); await expect(card).toHaveClass(/marker-red/); await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Unread");
    await page.request.post("/api/session-ui-state/read", { data: { sessionId: "mock-current" } });
  }
});
test("note dialog contains Tab/ShiftTab and Escape/Cancel restore parent focus", async ({ page }) => {
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: now }] });
  await page.goto("/"); await openAllLaneOverview(page);
  for (const dismiss of ["Escape", "Cancel"]) {
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerActions').click();
    await page.getByRole("button", { name: "Add session note", exact: true }).click();
    const input = page.locator(".sessionNoteEditorInput"); await expect(input).toBeFocused();
    await page.keyboard.press("Shift+Tab"); await expect(page.locator(".sessionNoteEditor").getByRole("button", { name: "Save", exact: true })).toBeFocused();
    await page.keyboard.press("Tab"); await expect(input).toBeFocused();
    if (dismiss === "Escape") await page.keyboard.press("Escape"); else await page.locator(".sessionNoteEditor").getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.locator(".sessionNoteEditor")).toHaveCount(0); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
    await expect(page.getByRole("tab", { name: "Pinned", exact: true })).toBeFocused();
  }
});
test("metadata Cards horizontal and cross-row reorder persists all entries", async ({ page, isMobile }) => {
  test.skip(isMobile, "Grid regression uses desktop pointer coordinates"); await page.setViewportSize({ width: 1100, height: 900 });
  const ids = ["mock-current", "mock-older", "grid-third", "grid-fourth", "grid-fifth"];
  await seedSessionUiState(page, { lanes: ids.map(sessionId => ({ sessionId, lane: "pinned", since: now })) });
  await page.goto("/"); await openAllLaneOverview(page); await page.getByRole("button", { name: "Cards", exact: true }).click();
  const item = (id: string) => page.locator(`.sessionLaneDrawerCard[data-session-id="${id}"]`);
  async function drag(id: string, target: string, after: boolean) {
    const handle = (await item(id).locator(".sessionLaneDragHandle").boundingBox())!; const rect = (await item(target).boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down();
    await page.mouse.move(rect.x + rect.width * (after ? .8 : .2), handle.y + handle.height / 2, { steps: 8 });
    await page.mouse.move(rect.x + rect.width * (after ? .8 : .2), rect.y + Math.min(20, rect.height / 2), { steps: 8 }); await page.mouse.up();
  }
  await drag(ids[0], ids[2], true);
  const order = async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.lanes.map((entry: { sessionId: string }) => entry.sessionId);
  await expect.poll(order).toEqual([ids[1], ids[2], ids[0], ids[3], ids[4]]);
  await drag(ids[4], ids[1], false); await expect.poll(order).toEqual([ids[4], ids[1], ids[2], ids[0], ids[3]]);
  await page.reload(); await expect.poll(order).toEqual([ids[4], ids[1], ids[2], ids[0], ids[3]]);
});
