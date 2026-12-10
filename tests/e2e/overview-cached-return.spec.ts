import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { showOverviewOptions } from "./helpers/sessionOverview.js";

async function pinchReturn(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  const box = (await page.locator(".sessionLaneDrawerBody").boundingBox())!;
  const x = box.x + box.width / 2, y = Math.min(box.y + 100, (await page.evaluate(() => innerHeight)) - 50);
  const points = (spread: number) => [{ x: x - spread / 2, y, id: 1 }, { x: x + spread / 2, y, id: 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(50) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(62) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: ["mock-current", "mock-older"].map(sessionId => ({ sessionId, lane: "pinned", since: "2026-01-01T00:00:00.000Z" })) });
  await page.goto("/?sessionId=mock-current");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Session overview — / }).click();
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await page.evaluate(async () => { await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))); });
});

test("cached return visually animates without waiting for metadata or session hydration", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let metadataRequests = 0;
  await page.route(/\/api\/sessions(?:\?.*)?$/, async route => { metadataRequests++; await held; await route.continue(); });
  await page.route("**/api/sessions/open", async route => { await held; await route.continue(); });
  await page.evaluate(() => {
    const native = document.startViewTransition.bind(document);
    (window as unknown as { returnFrame: boolean }).returnFrame = false;
    document.startViewTransition = ((update: () => void) => {
      const transition = native(update);
      void transition.ready.then(() => {
        const sample = () => {
          if (document.getAnimations().some(animation => { const progress = animation.effect?.getComputedTiming().progress; return progress !== null && progress !== undefined && progress > 0 && progress < 1; })) (window as unknown as { returnFrame: boolean }).returnFrame = true;
          else requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      return transition;
    }) as typeof document.startViewTransition;
  });
  try {
    await pinchReturn(page);
    await expect.poll(() => page.evaluate(() => (window as unknown as { returnFrame: boolean }).returnFrame)).toBe(true);
    expect(metadataRequests).toBe(0);
    await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  } finally { release(); }
});

for (const cached of [true, false]) for (const scenario of ["alternate", "empty", "fallback-race", "superseded"] as const) test(`${cached ? "cached" : "uncached"} deleted return: ${scenario}`, async ({ page }) => {
  if (!cached) {
    await page.addInitScript(() => history.replaceState({ ...history.state, piWebSessionId: "deleted-return", piWebMainView: { kind: "overview", returnSessionId: "deleted-return" } }, "", "?sessionId=deleted-return"));
    await page.reload(); await page.waitForLoadState("networkidle");
    await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  }
  const opened: string[] = []; let created = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/sessions/new") created++; });
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/api\/sessions(?:\?.*)?$/, async route => {
    const response = await route.fetch(); const data = await response.json();
    if (scenario === "superseded") { entered(); await gate; }
    await route.fulfill({ json: { ...data, sessions: scenario === "empty" ? [] : data.sessions.filter((item: { id: string }) => item.id !== "mock-current") } });
  });
  await page.route("**/api/sessions/open", async route => {
    const id = route.request().postDataJSON().sessionId; opened.push(id);
    if (id === "mock-current" || scenario === "fallback-race" && id === "mock-older") await route.fulfill({ status: 404, body: "Session not found" });
    else await route.continue();
  });
  try {
    await pinchReturn(page);
    if (scenario === "superseded") {
      await held;
      // A newer overview intent invalidates the held discovery response.
      await showOverviewOptions(page);
      const read = page.getByRole("button", { name: "Show read", exact: true });
      if (await read.getAttribute("aria-pressed") !== "true") await read.click();
      await page.locator(".sessionLaneDrawerCard[data-session-id=mock-older] .sessionLaneDrawerItem").click();
      await expect(page).toHaveURL(/sessionId=mock-older/);
      await page.getByRole("button", { name: /^Session overview — / }).click();
      release(); await page.waitForLoadState("networkidle");
      await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
      expect(created).toBe(0);
    } else {
      await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
      await expect(page.locator("#messages")).toBeVisible();
      if (scenario === "empty" || scenario === "fallback-race") {
        await expect.poll(() => created).toBe(1); await expect(page).not.toHaveURL(/sessionId=mock-(?:current|older)/);
        if (scenario === "fallback-race") expect(opened.filter(id => id === "mock-older")).toHaveLength(1);
      }
      else {
        expect(created).toBe(0);
        await expect(page).toHaveURL(/sessionId=mock-older/);
      }
    }
  } finally { release(); }
});

for (const failure of ["server", "network"] as const) test(`${failure} failure rolls back without creating a replacement or deletion notice`, async ({ page }) => {
  let created = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/sessions/new") created++; });
  await page.route("**/api/sessions/open", route => failure === "network" ? route.abort("failed") : route.fulfill({ status: 500, body: "Temporarily unavailable" }));
  await pinchReturn(page);
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await expect(page.locator(".overviewNavigationError")).toBeVisible();
  expect(created).toBe(0);
  await expect(page.locator("#messages")).not.toContainText("Previous session was deleted");
});
