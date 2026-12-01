import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";

async function seed(page: import("@playwright/test").Page, layout = "cards") {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: ["mock-current", "mock-older"].map(sessionId => ({ sessionId, lane: "pinned", since: new Date().toISOString() })) });
  await seedOverviewHistory(page, { lane: "all", layout, showRead: true });
}

test("List is metadata-only; Cards hydrate visible members and clear passive content on switch/close", async ({ page }) => {
  await seed(page, "list"); const calls: string[] = []; page.on("request", request => { if (request.url().includes("/response-previews")) calls.push(request.url()); });
  await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await page.waitForLoadState("networkidle");
  expect(calls).toEqual([]);
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  const preview = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerPreview');
  await expect(preview.locator(".sessionPreviewTranscript")).toBeVisible();
  expect(calls.some(url => url.includes("?id="))).toBe(true);
  await expect(page.locator("#messages")).toBeHidden(); await expect(page.locator(".sessionBarTab.active,.sessionLaneDrawerCard.current")).toHaveCount(0);
  await page.getByRole("button", { name: "List", exact: true }).click(); await expect(preview).toBeEmpty();
  await page.waitForLoadState("networkidle"); const count = calls.length;
  await page.getByRole("searchbox").fill("older"); await page.waitForLoadState("networkidle"); expect(calls.length).toBe(count);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
});

for (const width of [320, 390, 768]) test(`Cards preserve canonical fonts at uniform half scale and adaptive portrait geometry ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 }); await seed(page); await page.goto("/");
  const cards = page.locator(".sessionLaneDrawerCard"); await expect(cards).toHaveCount(2);
  await expect(cards.first().locator(".sessionPreviewTranscript")).toBeVisible();
  const geometry = await cards.evaluateAll(cards => cards.map(card => { const rect = card.getBoundingClientRect(); const transcript = card.querySelector(".sessionPreviewTranscript")!; return { x: rect.x, width: rect.width, height: rect.height, transform: getComputedStyle(transcript).transform, overflow: document.documentElement.scrollWidth > innerWidth }; }));
  if (width < 500) expect(Math.abs(geometry[0].x - geometry[1].x)).toBeGreaterThan(100);
  for (const item of geometry) { expect(item.width / item.height).toBeCloseTo(2 / 3, 1); expect(item.transform).toBe("matrix(0.5, 0, 0, 0.5, 0, 0)"); expect(item.overflow).toBe(false); }
  await page.screenshot({ path: `.pi/web/artifacts/pr2/cards-${width}.png`, animations: "disabled" });
});

test("only intersecting cards hydrate; scrolling evicts offscreen rendered content", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: Array.from({ length: 45 }, (_, i) => ({ sessionId: `visible-${i}`, lane: "pinned", since: new Date().toISOString() })) });
  await seedOverviewHistory(page, { lane: "all", layout: "cards", showRead: true });
  const batches: string[][] = [];
  await page.route("**/api/sessions/response-previews?*", route => {
    const ids = new URL(route.request().url()).searchParams.getAll("id"); batches.push(ids);
    return route.fulfill({ json: { ok: true, previews: Object.fromEntries(ids.map(id => [id, { status: "ready", text: `preview ${id}`, truncated: false, messages: [{ role: "assistant", text: `preview ${id}`, truncated: false }] }])) } });
  });
  await page.route("**/api/sessions/response-previews/subscription", route => route.fulfill({ json: { ok: true } }));
  await page.goto("/"); const first = page.locator('.sessionLaneDrawerCard[data-session-id="visible-0"] .sessionLaneDrawerPreview');
  await expect(first).toContainText("preview visible-0");
  expect(batches.flat()).not.toContain("visible-44");
  await page.locator(".sessionLaneDrawerBody").evaluate(body => { body.scrollTop = body.scrollHeight; });
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="visible-44"] .sessionLaneDrawerPreview')).toContainText("preview visible-44");
  await expect(first).toBeEmpty(); expect(batches.every(ids => ids.length <= 32)).toBe(true);
});

test("opening midstream uses canonical prefix, stays inactive/unread and reconnect rehydrates", async ({ page }) => {
  await seed(page); await page.goto("/?sessionId=mock-current"); await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.request.post("/api/prompt", { data: { sessionId: "mock-current", message: "streaming reveal fixture" } });
  await expect(page.locator("#messages")).toContainText("Hello");
  await page.getByRole("button", { name: /^Session overview — / }).click();
  const preview = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerPreview');
  await expect(preview).toContainText("Hello"); await expect(preview).toContainText("Final tail.");
  await expect(page.locator("#messages")).toBeHidden();
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.some((entry: any) => entry.sessionId === "mock-current")).toBe(true);
  const requests: string[] = []; page.on("request", request => requests.push(new URL(request.url()).pathname));
  await page.reload(); await expect(preview).toContainText("Final tail."); await expect(page.locator("#messages")).toBeHidden();
  expect(requests.filter(path => ["/api/messages", "/api/session-ui-state/read"].includes(path))).toEqual([]);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await expect(page.locator("#messages")).toBeVisible();
});
