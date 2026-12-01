import { expect, test, type Page, type Route } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

const stamp = "2026-01-01T00:00:00.000Z";
function holdResponse(page: Page) {
  let release!: () => void, entered!: () => void, completed!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const held = new Promise<void>(resolve => { entered = resolve; });
  const done = new Promise<void>(resolve => { completed = resolve; });
  return { release, held, done, async handle(route: Route) {
    const response = await route.fetch();
    entered(); await gate;
    const finished = page.waitForEvent("requestfinished", request => request === route.request());
    await route.fulfill({ response }); await finished; completed();
  } };
}
async function setup(page: Page) {
  await page.request.post("/api/mock/reset");
  const b = (await (await page.request.post("/api/sessions/new", { data: {} })).json()).sessionId as string;
  await seedSessionUiState(page, {
    favoriteFolders: ["/tmp"],
    lanes: [{ sessionId: "mock-current", lane: "pinned", since: stamp }],
    sessionUnreadStates: [{ sessionId: "mock-current", unreadAt: stamp, updatedAt: stamp }, { sessionId: b, unreadAt: stamp, updatedAt: stamp }],
  });
  // A real, known SDK B is the startup default; remembered A is a different valid session.
  await page.route(/\/api\/state(?:\?|$)/, async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("sessionId")) { await route.continue(); return; }
    url.searchParams.set("sessionId", b);
    const response = await route.fetch({ url: url.href });
    const data = await response.json();
    // Preference delivery is controlled by its own endpoint, not a duplicate
    // optional metadata copy racing in the default SDK snapshot.
    delete data.sessionUiState;
    await route.fulfill({ json: data });
  });
  const reads: string[] = [], opens: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/session-ui-state/read") reads.push(request.postDataJSON().sessionId);
    if (path === "/api/sessions/open") opens.push(request.postDataJSON().sessionId);
  });
  return { b, reads, opens };
}
async function openRecentsSession(page: Page, id: string) {
  if (await page.locator("#sessionDrawer").isHidden()) await page.locator("#sessionButton").click();
  await page.locator(`.sessionItem[data-session-id="${id}"] .sessionItemNavBtn`).click();
}
async function unreadIds(page: Page) {
  return (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((entry: { sessionId: string }) => entry.sessionId) as string[];
}
async function ready(page: Page) {
  await page.locator("#prompt").fill("owned hydration is ready");
  await expect(page.locator("#primaryButton")).toBeEnabled();
}
async function drainFrames(page: Page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

for (const fail of [false, true]) test(`startup readiness follows real successor hydration while the original bootstrap stays held (failure=${fail})`, async ({ page }) => {
  const { b, reads, opens } = await setup(page);
  const original = holdResponse(page); let first = true;
  await page.route(/\/api\/messages(?:\?|$)/, async route => {
    if (!first || new URL(route.request().url()).searchParams.get("sessionId") !== b) { await route.continue(); return; }
    first = false; await original.handle(route);
  });
  if (fail) await page.route("**/api/sessions/open", route => route.fulfill({ status: 503, body: "controlled startup focus failure" }));
  const handoff = page.waitForResponse(response => response.url().endsWith("/api/sessions/open"));
  try {
    await page.goto("/"); await original.held; await handoff;
    await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === (fail ? b : "mock-current"));
    // Only real current-owner hydration, not the still-held original response, can make Send ready.
    await ready(page);
    await expect.poll(() => unreadIds(page)).not.toContain(fail ? b : "mock-current");
    expect(opens).toEqual(["mock-current"]);
    await expect.poll(() => reads).toEqual([fail ? b : "mock-current"]);
    if (fail) expect(await unreadIds(page)).toContain("mock-current");
    original.release(); await original.done; await drainFrames(page);
    expect(reads).toEqual([fail ? b : "mock-current"]);
    await expect(page.locator("#primaryButton")).toBeEnabled();
  } finally { original.release(); await page.unrouteAll({ behavior: "wait" }); }
});

test("an explicit B deep link and reload never restore remembered A", async ({ page }) => {
  const { b, reads, opens } = await setup(page);
  await page.goto(`/?sessionId=${b}`); await ready(page);
  await expect.poll(() => reads).toEqual([b]);
  expect(opens).toEqual([]);
  await page.reload(); await ready(page);
  await expect.poll(() => reads.length).toBe(2);
  expect(reads).toEqual([b, b]); expect(opens).toEqual([]);
  await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === b);
});

test("late startup preferences cannot steal a newer explicit C selection", async ({ page }) => {
  const { b, reads, opens } = await setup(page);
  const c = (await (await page.request.post("/api/sessions/new", { data: {} })).json()).sessionId as string;
  const preferences = holdResponse(page), original = holdResponse(page);
  await page.route("**/api/session-ui-state", async route => {
    if (route.request().method() === "GET") await preferences.handle(route); else await route.continue();
  });
  await page.route(/\/api\/messages(?:\?|$)/, async route => {
    if (new URL(route.request().url()).searchParams.get("sessionId") === b) await original.handle(route); else await route.continue();
  });
  try {
    await page.goto("/"); await original.held; await preferences.held;
    await openRecentsSession(page, c); await ready(page);
    await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === c);
    // Chat readiness is independent of preference readiness; its read still waits for the coordinator.
    expect(reads).toEqual([]);
    preferences.release(); await preferences.done;
    await expect.poll(() => reads).toEqual([c]);
    original.release(); await original.done; await drainFrames(page);
    expect(opens).toEqual([c]); expect(reads).toEqual([c]);
    await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === c);
    await expect(page.locator("#primaryButton")).toBeEnabled();
  } finally { preferences.release(); original.release(); await page.unrouteAll({ behavior: "wait" }); }
});

for (const fail of [false, true]) test(`superseded bootstrap and ${fail ? "origin recovery" : "ordinary open"} cannot complete readiness or read behind overview`, async ({ page }) => {
  const { b, reads } = await setup(page);
  const original = holdResponse(page), superseded = holdResponse(page), current = holdResponse(page);
  let bRequests = 0;
  await page.route(/\/api\/messages(?:\?|$)/, async route => {
    const id = new URL(route.request().url()).searchParams.get("sessionId");
    if (id === b) {
      bRequests++;
      await (bRequests === 1 ? original : fail && bRequests === 2 ? superseded : current).handle(route);
    } else if (id === "mock-current" && !fail) await superseded.handle(route);
    else await route.continue();
  });
  if (fail) await page.route("**/api/sessions/open", async route => {
    if (route.request().postDataJSON().sessionId === "mock-current") await route.fulfill({ status: 503, body: "controlled startup focus failure" }); else await route.continue();
  });
  try {
    await page.goto("/"); await original.held; await superseded.held;
    await page.locator(".sessionOverviewButton").click();
    await expect(page.locator(".sessionLaneDrawerBackdrop")).toBeVisible();
    original.release(); superseded.release();
    await Promise.all([original.done, superseded.done]); await drainFrames(page);
    expect(reads).toEqual([]);
    expect(await unreadIds(page)).toEqual(expect.arrayContaining(["mock-current", b]));
    await openRecentsSession(page, b); await current.held;
    await page.locator("#prompt").fill("not ready until my own messages arrive");
    await expect(page.locator("#primaryButton")).toBeDisabled();
    await expect(page.locator("#primaryButton")).toHaveAttribute("title", "Connecting live updates…");
    current.release(); await current.done; await ready(page);
    await expect.poll(() => reads).toEqual([b]);
  } finally { original.release(); superseded.release(); current.release(); await page.unrouteAll({ behavior: "wait" }); }
});

for (const resource of ["models", "messages"]) test(`a required ${resource} failure preserves the initialized checkpoint and readiness without rereading it`, async ({ page }) => {
  const { b, reads } = await setup(page);
  await page.goto("/?sessionId=mock-current"); await ready(page);
  await expect.poll(() => unreadIds(page)).not.toContain("mock-current");
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
  await page.route(new RegExp(`/api/${resource}(?:\\?|$)`), async route => {
    if (new URL(route.request().url()).searchParams.get("sessionId") === b) await route.fulfill({ status: 503, json: { error: "controlled required hydration failure" } }); else await route.continue();
  });
  await openRecentsSession(page, b);
  await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === "mock-current");
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await ready(page);
  expect(await unreadIds(page)).toEqual(expect.arrayContaining(["mock-current", b]));
  expect(reads).toEqual(["mock-current"]);
});
