import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { showOverviewOptions } from "./helpers/sessionOverview.js";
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
  await showOverviewOptions(page);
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
  await page.setViewportSize({ width, height: 844 }); await seed(page);
  const cold = await (await page.request.get("/api/sessions/response-previews?id=mock-older")).json();
  expect(cold.previews["mock-older"]).toMatchObject({ status: "unavailable" });
  // Populate this fixture through an ordinary authorized session read; overview
  // previews themselves must never activate an otherwise cold mock runtime.
  await page.request.get("/api/state?sessionId=mock-older"); await page.goto("/");
  const cards = page.locator(".sessionLaneDrawerCard"); await expect(cards).toHaveCount(2);
  await expect(cards.first().locator(".sessionPreviewTranscript")).toBeVisible();
  const geometry = await cards.evaluateAll(cards => cards.map(card => { const rect = card.getBoundingClientRect(); const transcript = card.querySelector(".sessionPreviewTranscript")!; return { x: rect.x, width: rect.width, height: rect.height, transform: getComputedStyle(transcript).transform, overflow: document.documentElement.scrollWidth > innerWidth }; }));
  if (width < 500) expect(Math.abs(geometry[0].x - geometry[1].x)).toBeGreaterThan(100);
  for (const item of geometry) { expect(item.width / item.height).toBeCloseTo(2 / 3, 1); expect(item.transform).toBe("matrix(0.5, 0, 0, 0.5, 0, 0)"); expect(item.overflow).toBe(false); }
  await page.screenshot({ path: `.pi/web/artifacts/pr2/cards-${width}.png`, animations: "disabled" });
});

test("authorized warming after reset makes the shared builtin ready without preview activation", async ({ page }) => {
  await seed(page);
  const preview = async () => (await (await page.request.get("/api/sessions/response-previews?id=mock-older")).json()).previews["mock-older"];
  // Deliberately do not assert initial coldness for this globally reused ID.
  // Deterministically expose the old fixture's invalid premise: reset does not
  // prevent another authorized reader from warming a globally reused identity.
  expect((await page.request.get("/api/state?sessionId=mock-older")).ok()).toBe(true);
  expect(await preview()).toMatchObject({ status: "ready", text: "Resumed older session." });
  const before = (await (await page.request.get("/api/mock/live-sessions")).json()).liveSessions;
  const activations: string[] = []; page.on("request", request => { if (/\/api\/(state|messages)(?:\?|$)|\/api\/sessions\/open$|\/api\/session-ui-state\/read$/.test(request.url())) activations.push(request.url()); });
  await page.goto("/"); await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerPreview')).toContainText("Resumed older session.");
  expect(activations).toEqual([]);
  const after = (await (await page.request.get("/api/mock/live-sessions")).json()).liveSessions;
  expect(after.map((entry: { sessionId: string }) => entry.sessionId).sort()).toEqual(before.map((entry: { sessionId: string }) => entry.sessionId).sort());
  expect(after.find((entry: {sessionId:string}) => entry.sessionId === "mock-older").viewerLeases).toBe(0);
});

test("intentionally unavailable cold card retains portrait geometry and readable metadata", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 }); await seed(page);
  // Builtin mock-older is deliberately warmed elsewhere in this shared server.
  // An unavailable fixture owns a never-loaded identity, not global reset timing.
  const id = `cold-unavailable-${crypto.randomUUID()}`;
  await seedSessionUiState(page, { lanes: [{ sessionId: id, lane: "pinned", since: new Date().toISOString() }] });
  const runtimeIds = async () => (await (await page.request.get("/api/mock/live-sessions")).json()).liveSessions.map((entry: { sessionId: string }) => entry.sessionId).sort();
  const before = await runtimeIds(); expect(before).not.toContain(id);
  const coldSeed = async () => (await (await page.request.get(`/api/sessions/response-previews?id=${id}`)).json()).previews[id];
  expect(await coldSeed()).toMatchObject({ status: "unavailable" });
  const activations: string[] = [];
  page.on("request", request => { if (/\/api\/(state|messages)(?:\?|$)|\/api\/sessions\/open$|\/api\/session-ui-state\/read$/.test(request.url())) activations.push(request.url()); });
  await page.goto("/");
  const card = page.locator(`.sessionLaneDrawerCard[data-session-id="${id}"]`);
  await expect(card.locator(".sessionLaneDrawerPreview")).toHaveText("Preview unavailable");
  await expect(card.locator(".sessionLaneDrawerItemTitle")).toHaveText("Session");
  expect(await coldSeed()).toMatchObject({ status: "unavailable" });
  expect(await runtimeIds()).toEqual(before); expect(activations).toEqual([]);
  await expect(card.locator(".sessionLaneDrawerItemTitle")).toHaveCSS("font-size", "13px");
  const rect = await card.boundingBox(); expect(rect).not.toBeNull(); expect(rect!.width / rect!.height).toBeCloseTo(2 / 3, 1);
});

test("only intersecting cards hydrate; scrolling evicts offscreen rendered content", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: Array.from({ length: 45 }, (_, i) => ({ sessionId: `visible-${i}`, lane: "pinned", since: new Date().toISOString() })) });
  await seedOverviewHistory(page, { lane: "all", layout: "cards", showRead: true });
  const batches: string[][] = [];
  await page.route("**/api/sessions/response-previews?*", async route => {
    const ids = new URL(route.request().url()).searchParams.getAll("id"); batches.push(ids);
    const response = await route.fetch(); const cuts = await response.json();
    return route.fulfill({ json: { ...cuts, previews: Object.fromEntries(ids.map(id => [id, { status: "ready", text: `preview ${id}`, truncated: false, messages: [{ role: "assistant", text: `preview ${id}`, truncated: false }] }])) } });
  });
  await page.goto("/"); const first = page.locator('.sessionLaneDrawerCard[data-session-id="visible-0"] .sessionLaneDrawerPreview');
  await expect(first).toContainText("preview visible-0");
  expect(batches.flat()).not.toContain("visible-44");
  await page.locator(".sessionLaneDrawerBody").evaluate(body => { body.scrollTop = body.scrollHeight; });
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="visible-44"] .sessionLaneDrawerPreview')).toContainText("preview visible-44");
  await expect(first).toBeEmpty(); expect(batches.every(ids => ids.length <= 32)).toBe(true);
});

test("24 cold visible lookups seed once each without self-induced admission failures", async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 }); await page.request.post("/api/mock/reset");
  const ids = Array.from({ length: 24 }, (_, i) => `cold-visible-${i}`);
  await seedSessionUiState(page, { lanes: ids.map(sessionId => ({ sessionId, lane: "pinned", since: new Date().toISOString() })) });
  await seedOverviewHistory(page, { lane: "all", layout: "cards", showRead: true });
  const requested: string[] = []; const statuses: number[] = [];
  page.on("request", request => { if (request.url().includes("/response-previews?")) requested.push(...new URL(request.url()).searchParams.getAll("id")); });
  page.on("response", response => { if (response.url().includes("/response-previews?")) statuses.push(response.status()); });
  await page.goto("/");
  await expect(page.locator('.sessionLaneDrawerPreview[data-status="unavailable"]')).toHaveCount(24);
  expect(requested.slice().sort()).toEqual(ids.slice().sort()); expect(statuses).toEqual([200]);
});

test("structural lane rebuild keeps retained visible values without loading flash or refetch", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 }); await seed(page);
  const batches: string[][] = [];
  await page.route("**/api/sessions/response-previews?*", async route => {
    const ids = new URL(route.request().url()).searchParams.getAll("id"); batches.push(ids);
    const response = await route.fetch(); const cuts = await response.json();
    return route.fulfill({ json: { ...cuts, previews: Object.fromEntries(ids.map(id => [id, { status: "ready", text: `retained ${id}`, truncated: false }])) } });
  });
  await page.goto("/"); const current = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerPreview');
  await expect(current).toContainText("retained mock-current");
  await page.evaluate(() => {
    (window as any).__previewFlashed = false;
    const observer = new MutationObserver(() => {
      const text = document.querySelector('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerPreview')?.textContent;
      if (text?.includes("Loading messages")) (window as any).__previewFlashed = true;
    });
    observer.observe(document.querySelector("main.app")!, { childList: true, subtree: true });
  });
  await page.getByRole("searchbox").focus();
  await seedSessionUiState(page, { lanes: ["mock-current", "mock-older", "new-visible"].map(sessionId => ({ sessionId, lane: "pinned", since: new Date().toISOString() })) });
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="new-visible"] .sessionLaneDrawerPreview')).toContainText("retained new-visible");
  await expect(current).toContainText("retained mock-current");
  expect(batches.flat().filter(id => id === "mock-current")).toHaveLength(1);
  expect(batches.flat().filter(id => id === "mock-older")).toHaveLength(1);
  expect(await page.evaluate(() => (window as any).__previewFlashed)).toBe(false);
  await expect(page.getByRole("searchbox")).toBeFocused();
});

test("live retry uses one safe transient card, including a mid-backoff seed after reload", async ({ page }) => {
  await seed(page); await page.goto("/");
  const preview = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerPreview');
  await expect(preview.locator(".sessionPreviewTranscript")).toBeVisible();
  await page.request.post("/api/prompt", { data: { sessionId: "mock-current", message: "retry failure screenshot" } });
  await expect(preview.locator(".runtimeErrorCard .toolCardName")).toHaveText("retrying assistant request");
  await expect(preview.locator(".runtimeErrorCard")).toHaveCount(1);
  await expect(preview).not.toContainText("_readableState");
  await page.reload();
  await expect(preview.locator(".runtimeErrorCard .toolCardName")).toHaveText("retrying assistant request");
  await expect(preview.locator(".runtimeErrorCard")).toHaveCount(1);
  await expect(preview.locator(".runtimeErrorCard .toolCardName")).toHaveText("response failed", { timeout: 10000 });
  await expect(preview).not.toContainText("_readableState"); await expect(page.locator("#messages")).toBeHidden();
});
for (const prompt of ["aborted assistant", "incomplete tool"]) test(`settled ${prompt} follows canonical incomplete and unread policy`, async ({ page }) => {
  await seed(page); await page.goto("/");
  const preview = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerPreview');
  await expect(preview.locator(".sessionPreviewTranscript")).toBeVisible();
  await page.request.post("/api/prompt", { data: { sessionId: "mock-current", message: prompt } });
  await expect(preview.locator(".runtimeErrorCard .toolCardName", { hasText: "response incomplete" })).toHaveCount(1);
  await expect(page.locator("#messages")).toBeHidden();
  // Canonical unread tracking marks non-aborted settlement only; previews do
  // not invent unread for an aborted run or consume it for a completed tool run.
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.some((entry: any) => entry.sessionId === "mock-current")).toBe(prompt === "incomplete tool");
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
