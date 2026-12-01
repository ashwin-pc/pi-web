import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";
const stamp = "2026-01-01T00:00:00.000Z";
async function boot(page: Page) {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: stamp }] });
  await page.goto("/?sessionId=mock-current"); await page.waitForLoadState("networkidle");
}
async function markUnread(page: Page) {
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
}
async function unread(page: Page) {
  return (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((entry: { sessionId: string }) => entry.sessionId);
}
function reads(page: Page) {
  const seen: string[] = [];
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/session-ui-state/read") seen.push(request.postDataJSON().sessionId); });
  return seen;
}

test("late refresh A cannot apply or read after A -> overview -> new A", async ({ page }) => {
  await boot(page);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route(/\/api\/state(?:\?|$)/, async route => {
    const response = await route.fetch(); const data = await response.json(); data.sessionTitle = "STALE REFRESH TITLE";
    entered(); await gate; await route.fulfill({ json: data });
  });
  try {
    await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "thinking_level_changed", level: "off" } } }); await held;
    await openAllLaneOverview(page);
    const openedRead = page.waitForResponse(response => new URL(response.url()).pathname === "/api/session-ui-state/read");
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerItem').click();
    await openedRead;
    await expect(page.locator("#messages")).toBeVisible(); await expect.poll(() => unread(page)).not.toContain("mock-current");
    await markUnread(page); const seen = reads(page);
    const finished = page.waitForEvent("requestfinished", request => /\/api\/state(?:\?|$)/.test(request.url())); release(); await finished;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator("#statusTitle")).not.toContainText("STALE REFRESH TITLE"); expect(seen).toEqual([]); expect(await unread(page)).toContain("mock-current");
  } finally { release(); }
});

test("entering overview cancels a held canonical open without a late activation/read", async ({ page }) => {
  await boot(page); await openAllLaneOverview(page); await markUnread(page);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route("**/api/sessions/open", async route => { const response = await route.fetch(); entered(); await gate; await route.fulfill({ response }); });
  try {
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerItem').click(); await held;
    await openAllLaneOverview(page); const seen = reads(page);
    const finished = page.waitForEvent("requestfinished", request => request.url().endsWith("/api/sessions/open")); release(); await finished;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await expect(page.locator("#messages")).toBeHidden();
    expect(seen).toEqual([]); expect(await unread(page)).toContain("mock-current");
  } finally { release(); }
});

test("conversation citation traversal from overview retains entryId", async ({ page }) => {
  await boot(page); await openAllLaneOverview(page);
  await page.evaluate(() => {
    history.pushState({ ...history.state, piWebMainView: { kind: "conversation" } }, "", "?sessionId=mock-current&entryId=missing-entry");
    history.back();
  });
  await expect(page).not.toHaveURL(/entryId=/);
  await page.goForward(); await expect(page.locator("#messages")).toBeVisible(); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await expect(page).toHaveURL(/entryId=missing-entry/);
});

test("empty-ID conversation traversal leaves neutral overview for ordinary bootstrap", async ({ page }) => {
  await boot(page); await openAllLaneOverview(page);
  await page.evaluate(() => {
    history.pushState({ ...history.state, piWebSessionId: "", piWebMainView: { kind: "conversation" } }, "", "/");
    history.back();
  });
  await expect(page).toHaveURL(/sessionId=mock-current/);
  const requested = page.waitForRequest(request => new URL(request.url()).pathname === "/api/state");
  await page.goForward(); await requested; await expect(page.locator("#messages")).toBeVisible(); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await expect(page.locator("body")).toHaveAttribute("data-main-view", "conversation");
});

test("ordinary conversation refresh failure does not mark the finished session read", async ({ page }) => {
  await boot(page); const seen = reads(page);
  await page.route(/\/api\/messages(?:\?|$)/, route => route.fulfill({ status: 503, body: "controlled transcript failure" }));
  await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "agent_settled" } } });
  await expect(page.locator("#messages")).toContainText("controlled transcript failure");
  await expect.poll(() => unread(page)).toContain("mock-current"); expect(seen).toEqual([]);
});

test("manual unread in overview lasts until the real same-session exit opens and reads", async ({ page }) => {
  await boot(page); await openAllLaneOverview(page);
  await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerActions').click();
  await page.locator(".sessionInspector").getByRole("button", { name: "Mark as unread", exact: true }).click();
  await expect.poll(() => unread(page)).toContain("mock-current");
  const seen = reads(page);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect.poll(() => unread(page)).not.toContain("mock-current"); expect(seen).toEqual(["mock-current"]);
});

test("overview tears down conversation media, makes composer inert, and restores the session draft on real open", async ({ page }) => {
  await boot(page);
  await page.locator("#prompt").fill("draft kept through overview");
  const oldNodes = await page.evaluateHandle(() => {
    const video = document.createElement("video"); video.dataset.overviewTestMedia = "true";
    Object.defineProperty(video, "pause", { value: () => { document.body.dataset.conversationMediaPaused = "true"; } });
    const frame = document.createElement("iframe"); frame.srcdoc = "<p>owned conversation preview</p>";
    document.getElementById("messages")!.append(video, frame);
    return { video, frame };
  });
  const mutations: string[] = []; page.on("request", request => { if (request.method() === "POST") mutations.push(new URL(request.url()).pathname); });
  await openAllLaneOverview(page);
  expect(await oldNodes.evaluate(nodes => [nodes.video.isConnected, nodes.frame.isConnected])).toEqual([false, false]);
  await expect(page.locator("body")).toHaveAttribute("data-conversation-media-paused", "true");
  await expect(page.locator("#promptForm")).toHaveJSProperty("inert", true); await expect(page.locator("#statusTitle")).toBeHidden();
  await page.locator(".sessionLaneDrawer").focus(); await page.keyboard.press("."); expect(await page.locator("#prompt").evaluate(node => document.activeElement === node)).toBe(false);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect(page.locator("#prompt")).toHaveValue("draft kept through overview");
  expect(mutations.some(path => /abort|stop|terminate/.test(path))).toBe(false);
});
