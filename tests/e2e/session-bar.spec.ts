import { expect, test } from "@playwright/test";
import { openLauncherAction } from "./helpers/actionLauncher.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { nextRealtimeHello } from "./helpers/realtimeReady.js";
import { sessionTabBox } from "./helpers/sessionBar.js";
import { openAllLaneOverview, showOverviewOptions } from "./helpers/sessionOverview.js";
import { panelOverlayModeQuery } from "../../src/layout/responsive.js";

async function seedServerSessionUiState(page: import("@playwright/test").Page, state: {
  pinnedSessions?: Array<{ id: string; cwd?: string }>;
  lanes?: Array<{ sessionId: string; lane: "pinned" | "parked" | "bookmarks"; cwd?: string; since: string }>;
  sessionNotes?: Array<{ sessionId: string; note: string; updatedAt: string }>;
  sessionMarkers?: Array<{ sessionId: string; color: string; updatedAt: string }>;
  sessionUnreadStates?: Array<{ sessionId: string; unreadAt: string; updatedAt: string }>;
  sessionOrigins?: Array<{ sessionId: string; originSessionId: string; kind: string; updatedAt: string }>;
  bucketLabels?: Record<string, string>;
}) {
  await seedSessionUiState(page, state);
}

async function seedServerPinned(page: import("@playwright/test").Page, ...sessions: Array<{ id: string; cwd?: string }>) {
  await seedServerSessionUiState(page, { pinnedSessions: sessions });
}

async function holdSessionReadSnapshot(page: import("@playwright/test").Page, sessionId: string) {
  let release!: () => void;
  let captured!: () => void;
  let delivered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const seen = new Promise<void>((resolve) => { captured = resolve; });
  const delivery = new Promise<void>((resolve) => { delivered = resolve; });
  await page.route("**/api/session-ui-state/read", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    if (body.sessionId !== sessionId) return route.continue();
    const response = await route.fetch();
    captured();
    await gate;
    await route.fulfill({ response });
    delivered();
  });
  return { release, seen, delivery };
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test.describe("session quick bar", () => {
  test("shows the current session as an unpinned tab when none are pinned", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#sessionBar")).toBeVisible();
    await expect(page.locator(".sessionBarTab.temporary")).toContainText("Current mock session");
  });

  test("pinning the current session from the header makes the tab pinned", async ({ page }) => {
    await page.goto("/");

    await page.locator(".sessionBarTab.temporary .sessionBarTabAction").click();

    await expect(page.locator("#sessionBar")).toBeVisible();
    await expect(page.locator(".sessionBarTab.laned")).toHaveCount(1);
    await expect(page.locator(".sessionBarTab.laned").nth(0)).toContainText("Current mock session");
  });

  test("a tab shows a pencil while its session holds an unsent draft", async ({ page, context }) => {
    await seedServerPinned(page, { id: "mock-current" }, { id: "mock-older" });
    await page.goto("/");
    const current = page.locator('.sessionBarTab[data-session-id="mock-current"]');
    const older = page.locator('.sessionBarTab[data-session-id="mock-older"]');
    const pencils = page.locator(".sessionBarDraftIcon");
    await expect(current).toHaveClass(/active/);

    // The open session's draft is in the composer; its tab says nothing.
    await page.locator("#prompt").fill("finish this later");
    await expect(pencils).toHaveCount(0);

    await older.locator(".sessionBarTabOpen").click();
    await expect(older).toHaveClass(/active/);
    await expect(current.locator(".sessionBarDraftIcon")).toBeVisible();
    await expect(current.locator(".sessionBarTabOpen")).toHaveAttribute("title", /Unsent draft/);
    await expect(pencils).toHaveCount(1);

    await page.reload();
    await expect(current.locator(".sessionBarDraftIcon")).toBeVisible();

    // Clearing the draft in another browser tab clears the mark here too.
    const other = await context.newPage();
    await other.goto("/");
    await other.locator('.sessionBarTab[data-session-id="mock-current"] .sessionBarTabOpen').click();
    await expect(other.locator("#prompt")).toHaveValue("finish this later");
    await other.locator("#prompt").fill("");
    await expect(pencils).toHaveCount(0);
    await other.close();

    await current.locator(".sessionBarTabOpen").click();
    await expect(current).toHaveClass(/active/);
    await expect(page.locator("#prompt")).toHaveValue("");
  });

  test("a stale mark-read response cannot repin an active session", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" }, { id: "mock-older" });
    const held = await holdSessionReadSnapshot(page, "mock-older");
    await page.goto("/");

    const older = page.locator(".sessionBarTab").filter({ hasText: "Older mock session" });
    await older.click();
    await held.seen;
    await older.locator(".sessionBarTabAction").click();
    try {
      // The mark-read response is held, so the queued unpin cannot persist yet.
      // The projected tab must still reflect the newer gesture immediately.
      await expect(page.locator(".sessionBarTab.laned").filter({ hasText: "Older mock session" })).toHaveCount(0);
    } finally {
      held.release();
    }
    await held.delivery;
    await expect.poll(async () => {
      const value = await (await page.request.get("/api/session-ui-state")).json();
      return value.sessionUiState.lanes.some((entry: { sessionId: string }) => entry.sessionId === "mock-older");
    }).toBe(false);
    await expect(page.locator(".sessionBarTab.laned").filter({ hasText: "Older mock session" })).toHaveCount(0);
  });

  test("a stale mark-read response cannot unpin a newly pinned active session", async ({ page }) => {
    const stamp = new Date().toISOString();
    await seedServerSessionUiState(page, { sessionUnreadStates: [{ sessionId: "mock-older", unreadAt: stamp, updatedAt: stamp }] });
    const unreadIds = async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((entry: { sessionId: string }) => entry.sessionId);
    expect(await unreadIds()).toContain("mock-older");
    const held = await holdSessionReadSnapshot(page, "mock-older");
    let releaseOpen!: () => void, opened!: () => void;
    const gate = new Promise<void>(resolve => { releaseOpen = resolve; }), seen = new Promise<void>(resolve => { opened = resolve; });
    await page.route("**/api/sessions/open", async route => {
      if (route.request().postDataJSON()?.sessionId !== "mock-older") return route.continue();
      const response = await route.fetch(); opened(); await gate; await route.fulfill({ response });
    });
    let reads = 0; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read") && request.postDataJSON()?.sessionId === "mock-older") reads++; });
    try {
      await page.goto("/");
      await page.locator("#sessionButton").click();
      await page.locator(".sessionItem").filter({ hasText: "Older mock session" }).locator(".sessionItemNavBtn").click();
      await seen;
      if (await page.evaluate(query => matchMedia(query).matches, panelOverlayModeQuery)) await expect(page.locator("#sessionDrawer")).toBeHidden();
      else await expect(page.locator("#sessionDrawer")).toBeVisible();
      expect(await unreadIds()).toContain("mock-older"); expect(reads).toBe(0);
      releaseOpen(); await held.seen;
      if (await page.evaluate(query => matchMedia(query).matches, panelOverlayModeQuery)) await expect(page.locator("#sessionDrawer")).toBeHidden();
      expect(reads).toBe(1);
      await page.locator(".sessionBarTab.temporary .sessionBarTabAction").click();
      await expect(page.locator(".sessionBarTab.laned").filter({ hasText: "Older mock session" })).toHaveCount(1);
    } finally {
      releaseOpen(); held.release();
    }
    await held.delivery;
    await expect.poll(async () => {
      const value = await (await page.request.get("/api/session-ui-state")).json();
      return value.sessionUiState.lanes.some((entry: { sessionId: string; lane: string }) => entry.sessionId === "mock-older" && entry.lane === "pinned");
    }).toBe(true);
    await expect(page.locator(".sessionBarTab.laned").filter({ hasText: "Older mock session" })).toHaveCount(1);
  });

  test("renaming the current session updates its pinned tab", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" });
    await page.goto("/");
    await expect(page.locator(".sessionBarTab.laned")).toContainText("Current mock session");

    await page.locator("#statusTitle").click();
    await page.locator("#statusTitle input").fill("Renamed pinned session");
    await page.keyboard.press("Enter");

    await expect(page.locator("#statusTitle")).toHaveText("Renamed pinned session");
    await expect(page.locator(".sessionBarTab.laned")).toContainText("Renamed pinned session");
  });

  test("renamed pinned tab keeps its new title after switching away and back", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" }, { id: "mock-older" });
    await page.goto("/");

    await page.locator("#statusTitle").click();
    await page.locator("#statusTitle input").fill("Renamed current tab");
    await page.keyboard.press("Enter");
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Renamed current tab" })).toHaveClass(/\bactive\b/);

    await page.locator(".sessionBarTab").filter({ hasText: "Older mock session" }).click();
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Renamed current tab" })).not.toHaveClass(/\bactive\b/);
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Current mock session" })).toHaveCount(0);

    await page.locator(".sessionBarTab").filter({ hasText: "Renamed current tab" }).click();
    await expect(page.locator("#statusTitle")).toHaveText("Renamed current tab");
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Renamed current tab" })).toHaveClass(/\bactive\b/);
  });

  test("renaming the current unpinned session updates its temporary tab", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".sessionBarTab.temporary")).toContainText("Current mock session");

    await page.locator("#statusTitle").click();
    await page.locator("#statusTitle input").fill("Renamed temporary session");
    await page.keyboard.press("Enter");

    await expect(page.locator("#statusTitle")).toHaveText("Renamed temporary session");
    await expect(page.locator(".sessionBarTab.temporary")).toContainText("Renamed temporary session");
  });

  test("unpinning the last pinned session leaves it as the current unpinned tab", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" });

    await page.goto("/");
    await expect(page.locator("#sessionBar")).toBeVisible();

    page.on("dialog", (dialog) => dialog.accept());
    await page.locator(".sessionBarTab.laned .sessionBarTabAction").click();

    await expect(page.locator("#sessionBar")).toBeVisible();
    await expect(page.locator(".sessionBarTab.temporary")).toContainText("Current mock session");
  });

  test("bar is restored from server storage and marked tabs use marker color backgrounds", async ({ page }) => {
    await seedServerSessionUiState(page, {
      pinnedSessions: [
        { id: "mock-current" },
        { id: "mock-older" },
      ],
      sessionMarkers: [{ sessionId: "mock-older", color: "green", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });

    await page.goto("/");
    // Drawer never opened — bar should still render from server-stored labels
    await expect(page.locator("#sessionBar")).toBeVisible();
    await expect(page.locator(".sessionBarTab")).toHaveCount(2);
    const olderTab = page.locator(".sessionBarTab").filter({ hasText: "Older mock session" });
    await expect(olderTab).toHaveClass(/\bmarked\b/);
    await expect(olderTab).toHaveClass(/marker-green/);
  });

  test("current session tab is marked active", async ({ page }) => {
    await seedServerPinned(
      page,
      { id: "mock-current" },
      { id: "mock-older" },
    );

    await page.goto("/");
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Current mock session" })).toHaveClass(/\bactive\b/);
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Older mock session" })).not.toHaveClass(/\bactive\b/);
  });

  test("mouse drag reorders pinned tabs and persists the order", async ({ page }) => {
    await seedServerPinned(
      page,
      { id: "mock-current" },
      { id: "mock-older" },
    );
    await page.goto("/");

    const tabs = page.locator(".sessionBarTab.laned");
    const draggedTab = tabs.filter({ hasText: "Current mock session" });
    const targetTab = tabs.filter({ hasText: "Older mock session" });
    await expect(tabs).toHaveCount(2);
    await expect(draggedTab).toBeVisible();
    await expect(targetTab).toBeVisible();
    const firstBox = await sessionTabBox(draggedTab);
    const secondBox = await sessionTabBox(targetTab);

    await page.mouse.move(firstBox!.x + firstBox!.width / 2, firstBox!.y + firstBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(firstBox!.x + firstBox!.width / 2 + 12, firstBox!.y + firstBox!.height / 2, { steps: 2 });
    await expect(draggedTab).toHaveClass(/\bdragging\b/);
    // A natural tab-on-tab gesture ends at the target center. This used to be
    // directionally asymmetric: dragging right to the exact center did nothing.
    await page.mouse.move(secondBox!.x + secondBox!.width / 2 - 0.25, secondBox!.y + secondBox!.height / 2, { steps: 6 });
    await page.mouse.up();

    await expect(tabs.nth(0)).toContainText("Older mock session");
    await expect(tabs.nth(1)).toContainText("Current mock session");
    await expect.poll(async () => {
      const uiState = await (await page.request.get("/api/session-ui-state")).json();
      return uiState.sessionUiState.lanes.filter((entry: { lane: string }) => entry.lane === "pinned").map((entry: { sessionId: string }) => entry.sessionId);
    }).toEqual(["mock-older", "mock-current"]);

    await page.reload();
    await expect(page.locator(".sessionBarTab.laned").nth(0)).toContainText("Older mock session");
    await expect(page.locator(".sessionBarTab.laned").nth(1)).toContainText("Current mock session");
  });

  test("trusted touch swipe scrolls natively without reorder or inspector", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" }, { id: "mock-older" });
    await page.goto("/");
    const bar = page.locator("#sessionBar");
    const tabs = page.locator(".sessionBarTab.laned");
    await expect(tabs).toHaveCount(2);
    await bar.evaluate((element) => {
      element.style.width = "280px";
      for (const tab of element.querySelectorAll<HTMLElement>(".sessionBarTab")) tab.style.flex = "0 0 220px";
    });
    await expect.poll(() => bar.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    const box = await sessionTabBox(tabs.nth(0));
    const cdp = await page.context().newCDPSession(page);
    const start = { x: box!.x + box!.width * 0.75, y: box!.y + box!.height / 2 };
    const before = await bar.evaluate((element) => element.scrollLeft);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...start, id: 8 }] });
    for (const dx of [-20, -45, -75]) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: start.x + dx, y: start.y, id: 8 }] });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => bar.evaluate((element) => element.scrollLeft)).toBeGreaterThan(before);
    await expect(tabs.nth(0)).toContainText("Current mock session");
    await expect(page.locator(".sessionInspectorBackdrop")).toHaveCount(0);
    await expect(page.locator(".sessionBarTab.dragging, .sessionBarTab.reorder-ready")).toHaveCount(0);
  });

  test("trusted stationary touch hold opens inspector only on release", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" }, { id: "mock-older" });
    await page.goto("/");
    const tab = page.locator('.sessionBarTab[data-session-id="mock-current"]');
    const box = await sessionTabBox(tab);
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...point, id: 9 }] });
    await page.waitForTimeout(320);
    await expect(tab).toHaveClass(/\breorder-ready\b/);
    await expect(page.locator(".sessionInspectorBackdrop")).toHaveCount(0);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.locator(".sessionInspector")).toBeVisible();
    await expect(tab).not.toHaveClass(/dragging|reorder-ready|touch-gesture-active/);
  });

  for (const pointerType of ["touch", "pen"]) for (const releaseClick of [true, false]) test(`${pointerType} inspector ignores its opening release click and admits a new tap (release click=${releaseClick})`, async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" }, { id: "mock-older" });
    await page.goto("/");
    const tab = page.locator('.sessionBarTab[data-session-id="mock-current"]');
    await sessionTabBox(tab);
    const pointer = { pointerId: 71, pointerType, isPrimary: true, button: 0, bubbles: true, cancelable: true };
    await tab.dispatchEvent("pointerdown", pointer);
    await expect(tab).toHaveClass(/\breorder-ready\b/);
    await tab.dispatchEvent("pointerup", pointer);
    const inspector = page.locator(".sessionInspector");
    await expect(inspector).toBeVisible();
    const remove = inspector.getByRole("button", { name: "Remove", exact: true });
    if (releaseClick) {
      // Reproduce Chromium retargeting the opening gesture's compatibility click
      // to the new card before its first positioning frame, without a frame race.
      await remove.evaluate((element, pointer) => element.dispatchEvent(new PointerEvent("click", pointer)), pointer);
      await expect(inspector).toBeVisible();
      await expect(tab).toHaveClass(/\blaned\b/);
    }
    // Even if the browser omits that compatibility click, a fresh contact must
    // remain usable immediately, including platforms that reuse pointer IDs.
    await remove.evaluate((element, pointer) => {
      for (const type of ["pointerdown", "pointerup", "click"]) element.dispatchEvent(new PointerEvent(type, pointer));
    }, pointer);
    await expect(inspector).toHaveCount(0);
    await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-current"]')).toHaveCount(0);
  });

  test("trusted stationary touch hold opens the temporary-tab inspector only on release", async ({ page }) => {
    await page.goto("/");
    const tab = page.locator('.sessionBarTab.temporary[data-session-id="mock-current"]');
    const box = await sessionTabBox(tab);
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...point, id: 10 }] });
    await page.waitForTimeout(700);
    await expect(page.locator(".sessionInspectorBackdrop")).toHaveCount(0);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.locator(".sessionInspector")).toBeVisible();
  });

  test("trusted touch hold arms, then drags, persists, and cancels cleanly", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" }, { id: "mock-older" });
    await page.goto("/");

    const tabs = page.locator(".sessionBarTab.laned");
    const draggedTab = tabs.filter({ hasText: "Current mock session" });
    const targetTab = tabs.filter({ hasText: "Older mock session" });
    await expect(draggedTab).toBeVisible();
    await expect(targetTab).toBeVisible();
    const firstBox = await sessionTabBox(draggedTab);
    const secondBox = await sessionTabBox(targetTab);

    // CDP touch dispatch follows Chromium's trusted touch -> pointer event path,
    // including touch-action arbitration. Synthetic PointerEvent dispatch does
    // not expose the browser cancellation that made this fail on phones.
    const cdp = await page.context().newCDPSession(page);
    const start = { x: firstBox!.x + firstBox!.width / 2, y: firstBox!.y + firstBox!.height / 2 };
    const end = { x: secondBox!.x + secondBox!.width * 0.75, y: start.y };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...start, id: 1, radiusX: 5, radiusY: 5, force: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: start.x + 3, y: start.y + 2, id: 1, radiusX: 5, radiusY: 5, force: 1 }] });
    await page.waitForTimeout(320);
    await expect(draggedTab).toHaveClass(/\breorder-ready\b/);
    await expect(page.locator(".sessionInspectorBackdrop")).toHaveCount(0);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: start.x + 14, y: start.y, id: 1, radiusX: 5, radiusY: 5, force: 1 }] });
    await expect(draggedTab).toHaveClass(/\bdragging\b/);
    await expect(page.locator(".sessionInspectorBackdrop")).toHaveCount(0);
    for (let step = 1; step <= 5; step += 1) {
      const progress = step / 5;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: start.x + (end.x - start.x) * progress, y: end.y, id: 1, radiusX: 5, radiusY: 5, force: 1 }] });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    }
    await expect(draggedTab).toHaveClass(/\bdragging\b/);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

    await expect(tabs.nth(0)).toContainText("Older mock session");
    await expect.poll(async () => {
      const uiState = await (await page.request.get("/api/session-ui-state")).json();
      return uiState.sessionUiState.lanes.filter((entry: { lane: string }) => entry.lane === "pinned").map((entry: { sessionId: string }) => entry.sessionId);
    }).toEqual(["mock-older", "mock-current"]);
    await page.reload();
    const reorderedTabs = page.locator(".sessionBarTab.laned");
    await expect(reorderedTabs.nth(0)).toContainText("Older mock session");

    const cancelTab = reorderedTabs.nth(0);
    const cancelBox = await sessionTabBox(cancelTab);
    const cancelStart = { x: cancelBox!.x + cancelBox!.width / 2, y: cancelBox!.y + cancelBox!.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...cancelStart, id: 2 }] });
    await page.waitForTimeout(320);
    await expect(cancelTab).toHaveClass(/\breorder-ready\b/);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: cancelStart.x + 16, y: cancelStart.y, id: 2 }] });
    await expect(cancelTab).toHaveClass(/\bdragging\b/);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await expect(cancelTab).not.toHaveClass(/dragging|settling|reorder-ready/);
    await expect(page.locator(".sessionInspectorBackdrop")).toHaveCount(0);
    await expect(reorderedTabs.nth(0)).toContainText("Older mock session");
  });

  test("shows unread indicators in tabs and session drawer rows", async ({ page }) => {
    await seedServerSessionUiState(page, {
      pinnedSessions: [
        { id: "mock-current" },
        { id: "mock-older" },
      ],
      sessionUnreadStates: [{ sessionId: "mock-older", unreadAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });

    await page.goto("/");
    const olderTab = page.locator(".sessionBarTab").filter({ hasText: "Older mock session" });
    await expect(olderTab).toHaveClass(/\bunread\b/);
    await expect(olderTab.locator(".sessionBarUnreadDot")).toBeVisible();
    await expect(page.locator("#sessionButton")).toHaveClass(/\bunread\b/);

    await page.locator("#sessionButton").click();
    const olderRow = page.locator(".sessionItem").filter({ hasText: "Older mock session" });
    await expect(olderRow).toHaveClass(/\bunread\b/);
    await expect(olderRow.locator(".sessionItemUnreadDot")).toBeVisible();
  });

  test("marks a read session unread from the drawer and tab inspector", async ({ page }) => {
    await seedServerSessionUiState(page, {
      pinnedSessions: [
        { id: "mock-current" },
        { id: "mock-older" },
      ],
    });
    await page.goto("/");

    const olderTab = page.locator(".sessionBarTab").filter({ hasText: "Older mock session" });
    await page.locator("#sessionButton").click();
    const olderRow = page.locator(".sessionItem").filter({ hasText: "Older mock session" });
    await olderRow.locator(".sessionItemActionsBtn").click();
    await page.getByRole("menuitem", { name: "Mark as unread" }).click();
    await expect(olderRow).toHaveClass(/\bunread\b/);
    await expect(olderTab).toHaveClass(/\bunread\b/);

    await olderRow.locator(".sessionItemActionsBtn").click();
    await page.getByRole("menuitem", { name: "Mark as read" }).click();
    await expect(olderTab).not.toHaveClass(/\bunread\b/);

    // On mobile the open drawer overlays the tab bar; close it before opening
    // the tab inspector.
    await page.keyboard.press("Escape");
    await expect(page.locator("#sessionButton")).toHaveAttribute("aria-expanded", "false");
    await olderTab.click({ button: "right" });
    await page.getByRole("button", { name: "Mark as unread" }).click();
    await expect(olderTab).toHaveClass(/\bunread\b/);
    await page.locator("#sessionButton").click();
    await expect(olderRow).toHaveClass(/\bunread\b/);

    const uiState = await (await page.request.get("/api/session-ui-state")).json();
    expect(uiState.sessionUiState.sessionUnreadStates).toEqual([
      expect.objectContaining({ sessionId: "mock-older", unreadAt: expect.any(String) }),
    ]);
  });

  test("opening an unread session clears it in other browser views", async ({ page, context }) => {
    await seedServerSessionUiState(page, {
      pinnedSessions: [
        { id: "mock-current" },
        { id: "mock-older" },
      ],
      sessionUnreadStates: [{ sessionId: "mock-older", unreadAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });

    await page.goto("/");
    const other = await context.newPage();
    await other.goto("/");

    const olderTab = page.locator(".sessionBarTab").filter({ hasText: "Older mock session" });
    const otherOlderTab = other.locator(".sessionBarTab").filter({ hasText: "Older mock session" });
    await expect(olderTab).toHaveClass(/\bunread\b/);
    await expect(otherOlderTab).toHaveClass(/\bunread\b/);

    await olderTab.locator(".sessionBarTabOpen").click();
    await expect(olderTab).toHaveClass(/\bactive\b/);
    await expect(olderTab).not.toHaveClass(/\bunread\b/);
    await expect(otherOlderTab).not.toHaveClass(/\bunread\b/);

    const uiState = await (await page.request.get("/api/session-ui-state")).json();
    expect(uiState.sessionUiState.sessionUnreadStates).toEqual([]);
    await other.close();
  });

  test("/clear returns to the new-session animation and current folder picker", async ({ page }) => {
    await page.goto("/");
    const statusPath = page.locator("#statusPath");
    await expect(statusPath).not.toHaveText("");
    const currentCwd = await statusPath.innerText();

    await page.locator("#prompt").fill("/clear");
    await page.locator("#primaryButton").click();

    await expect(page.locator("#statusTitle")).toHaveText("New session");
    await expect(page.getByText("Cleared tab. Previous session remains in history.")).toHaveCount(0);
    const emptyState = page.locator("#emptyCwdChooser");
    await expect(emptyState).toBeVisible();
    const animation = emptyState.locator("#identityNewSessionAnimation");
    await expect(animation).toBeVisible();
    await expect.poll(() => animation.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

    const folderButton = emptyState.getByRole("button", { name: "Change working directory" });
    await expect(folderButton.locator(".emptyCwdPath")).toHaveText(currentCwd);
    await folderButton.click();
    await expect(page.getByRole("dialog", { name: "Folder" })).toBeVisible();
    const savedFolderSearch = page.getByRole("searchbox", { name: "Search saved folders" });
    if ((page.viewportSize()?.width || 0) > 640) await expect(savedFolderSearch).toBeFocused();
    else await expect(savedFolderSearch).not.toBeFocused();
    await page.getByRole("button", { name: "Browse folders" }).click();
    await expect(page.getByRole("button", { name: `Use ${currentCwd}` })).toBeVisible();
  });

  test("/clear reuses the current tab pin and marker while releasing the old session", async ({ page }) => {
    await seedServerSessionUiState(page, {
      pinnedSessions: [
        { id: "mock-older" },
        { id: "mock-current" },
      ],
      sessionNotes: [{ sessionId: "mock-current", note: "Carry this forward", updatedAt: "2026-01-01T00:00:00.000Z" }],
      sessionMarkers: [{ sessionId: "mock-current", color: "green", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });

    await page.goto("/");
    const activeBefore = page.locator(".sessionBarTab.active");
    await expect(activeBefore).toContainText("Current mock session");
    await expect(activeBefore).toHaveClass(/\blaned\b/);
    await expect(activeBefore).toHaveClass(/marker-green/);

    await page.locator("#prompt").fill("/clear");
    await page.locator("#primaryButton").click();

    await expect(page.locator("#statusTitle")).toHaveText("New session");

    const activeAfter = page.locator(".sessionBarTab.active");
    await expect(activeAfter).toContainText("New session");
    await expect(activeAfter).toHaveClass(/\blaned\b/);
    await expect(activeAfter).toHaveClass(/marker-green/);
    await expect(activeAfter.locator(".sessionBarNoteIndicator")).toHaveAttribute("title", "Carry this forward");
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Current mock session" })).toHaveCount(0);

    const uiState = await (await page.request.get("/api/session-ui-state")).json();
    const pinnedLanes = uiState.sessionUiState.lanes.filter((entry: { lane: string }) => entry.lane === "pinned");
    expect(pinnedLanes).toEqual([
      expect.objectContaining({ sessionId: "mock-older" }),
      expect.objectContaining({ cwd: expect.any(String) }),
    ]);
    expect(pinnedLanes[1].sessionId).not.toBe("mock-current");
    expect(uiState.sessionUiState.sessionMarkers).toEqual([
      expect.objectContaining({ sessionId: pinnedLanes[1].sessionId, color: "green" }),
    ]);
    expect(uiState.sessionUiState.sessionNotes).toEqual([
      expect.objectContaining({ sessionId: pinnedLanes[1].sessionId, note: "Carry this forward" }),
    ]);
  });

  test("pinned tab inspector sets a session bucket and color-codes its note fold", async ({ page }) => {
    await seedServerSessionUiState(page, {
      lanes: [{ sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" }],
      sessionNotes: [{ sessionId: "mock-current", note: "Follow up", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });
    await page.goto("/");
    const tab = page.locator(".sessionBarTab.laned").filter({ hasText: "Current mock session" });
    const noteIndicator = tab.locator(".sessionBarNoteIndicator");
    await expect(noteIndicator).toBeVisible();
    await tab.click({ button: "right" }); await expect(page.locator(".sessionInspector")).toBeVisible();
    await page.locator(".sessionInspectorBuckets .marker-green").click(); await expect(tab).toHaveClass(/marker-green/);
    await expect.poll(() => noteIndicator.evaluate((element) => getComputedStyle(element.closest(".sessionBarTab")!).getPropertyValue("--session-tab-accent").trim())).toBe("#4ade80");
    const uiState = await (await page.request.get("/api/session-ui-state")).json();
    expect(uiState.sessionUiState.sessionMarkers).toEqual([expect.objectContaining({ sessionId: "mock-current", color: "green" })]);
  });

  test("mobile inspector omits Open for tabs and keeps lane footer actions on one row", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Mobile footer layout coverage");
    await seedServerPinned(page, { id: "mock-current" });
    await page.goto("/");

    const tab = page.locator('.sessionBarTab[data-session-id="mock-current"]');
    await tab.click({ button: "right" });
    let footer = page.locator(".sessionInspector > footer");
    await expect(footer.getByRole("button")).toHaveCount(2);
    await expect(footer.getByRole("button", { name: "↗ Open" })).toHaveCount(0);
    let boxes = await footer.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
    expect(new Set(boxes.map((box) => box.y)).size).toBe(1);

    await page.keyboard.press("Escape");
    await openAllLaneOverview(page);
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerActions').click();
    footer = page.locator(".sessionInspector > footer");
    await expect(footer.getByRole("button")).toHaveCount(3);
    await expect(footer.getByRole("button", { name: "↗ Open" })).toBeVisible();
    boxes = await footer.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
    expect(new Set(boxes.map((box) => box.y)).size).toBe(1);
    const footerBox = await footer.boundingBox();
    expect(Math.max(...boxes.map((box) => box.right))).toBeLessThanOrEqual(footerBox!.x + footerBox!.width + 0.5);
  });

  test("moving a session into Parked commits immediately and asks for nothing, as for any window", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" });
    await page.goto("/");
    await page.locator('.sessionBarTab[data-session-id="mock-current"]').click({ button: "right" });
    await page.getByRole("button", { name: /^Window: / }).click(); await page.getByRole("option", { name: "Parked", exact: true }).click();

    await expect.poll(async () => {
      const value = await (await page.request.get("/api/session-ui-state")).json();
      return value.sessionUiState.lanes.find((entry: { sessionId: string }) => entry.sessionId === "mock-current");
    }).toMatchObject({ lane: "parked" });
    await expect(page.locator(".sessionNoteEditorBackdrop")).toHaveCount(0);
    const value = await (await page.request.get("/api/session-ui-state")).json();
    expect(value.sessionUiState.sessionNotes).toEqual([]);
  });

  test("session notes use one read-only menu and shared editor, surviving unpin and lane moves", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" });
    await page.goto("/");

    const tab = page.locator('.sessionBarTab[data-session-id="mock-current"]');
    const openTabInspector = async () => {
      await tab.click({ button: "right" });
      await expect(page.locator(".sessionInspector")).toBeVisible();
    };
    const expectStoredLane = async (lane?: string) => {
      await expect.poll(async () => {
        const value = await (await page.request.get("/api/session-ui-state")).json();
        return value.sessionUiState.lanes.find((item: { sessionId: string }) => item.sessionId === "mock-current")?.lane;
      }).toBe(lane);
    };
    const expectStoredNote = async (note?: string) => {
      await expect.poll(async () => {
        const value = await (await page.request.get("/api/session-ui-state")).json();
        return value.sessionUiState.sessionNotes.find((item: { sessionId: string }) => item.sessionId === "mock-current")?.note;
      }).toBe(note);
    };
    const saveOpenEditor = async (note: string) => {
      const editor = page.locator(".sessionNoteEditor");
      await expect(editor).toBeVisible();
      await editor.locator(".sessionNoteEditorInput").fill(note);
      await editor.getByRole("button", { name: "Save" }).click();
    };

    await openTabInspector();
    const inspectorNote = page.locator(".sessionInspectorNote");
    await expect(inspectorNote).toHaveJSProperty("tagName", "BUTTON");
    await expect(inspectorNote).toContainText("Add a note");
    await inspectorNote.click();
    await saveOpenEditor("Pinned note\nwith more detail");
    await expectStoredNote("Pinned note\nwith more detail");
    await expectStoredLane("pinned");

    const tabNoteIndicator = tab.locator(".sessionBarNoteIndicator");
    await expect(tabNoteIndicator).toBeVisible();
    await expect(tabNoteIndicator).toHaveAttribute("title", "Pinned note\nwith more detail");
    await expect(tab.locator(".sessionBarTabOpen > .sessionBarNoteIndicator")).toHaveCount(1);
    await expect(tabNoteIndicator).toHaveCSS("pointer-events", "auto");

    // Unpinning removes only lane membership; the independent note and folded
    // corner remain on the active temporary tab.
    await tab.locator(".sessionBarTabAction").click();
    await expectStoredLane(undefined);
    await expectStoredNote("Pinned note\nwith more detail");
    await expect(tab).toHaveClass(/temporary/);
    await expect(tabNoteIndicator).toBeVisible();

    await openTabInspector();
    await expect(inspectorNote).toContainText("Pinned note\nwith more detail");
    await inspectorNote.click();
    await expect(page.locator(".sessionNoteEditorInput")).toHaveValue("Pinned note\nwith more detail");
    await saveOpenEditor("Parked note");
    await expectStoredNote("Parked note");

    await openTabInspector();
    await page.getByRole("button", { name: /^Window: / }).click(); await page.getByRole("option", { name: "Parked", exact: true }).click();
    await expectStoredLane("parked");
    await expect(page.locator(".sessionNoteEditorBackdrop")).toHaveCount(0);

    // The lane-card menu is the same shared Inspector and launches the same editor.
    await openAllLaneOverview(page); await page.getByRole("tab", { name: "Parked", exact: true }).click();
    let row = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
    await row.locator(".sessionLaneDrawerActions").click();
    await expect(page.locator(".sessionInspectorNote")).toContainText("Parked note");
    await page.locator(".sessionInspectorNote").click();
    await expect(page.locator(".sessionNoteEditorInput")).toHaveValue("Parked note");
    await saveOpenEditor("Bookmark note");
    await expectStoredNote("Bookmark note");

    await page.reload();
    await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
    await openAllLaneOverview(page);
    await page.getByRole("tab", { name: "Parked", exact: true }).click();
    row = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
    await expect(row.locator(".sessionLaneDrawerItemNote")).toBeHidden();
    await page.getByRole("button", { name: "Cards", exact: true }).click();
    await expect(row.locator(".sessionLaneDrawerItemNote")).toHaveText("Bookmark note");
    await row.locator(".sessionLaneDrawerActions").click();
    await expect(page.locator(".sessionInspectorNote")).toContainText("Bookmark note");
    await page.locator(".sessionInspectorNote").click();
    await saveOpenEditor("");
    await expectStoredNote(undefined);
    await expect(page.locator('.sessionBarTab[data-session-id="mock-current"] .sessionBarNoteIndicator')).toHaveCount(0);
  });

  test("lane drawer filters all lanes by custom bucket names", async ({ page }) => {
    const since = "2026-01-01T00:00:00.000Z";
    await seedServerSessionUiState(page, {
      lanes: [
        { sessionId: "mock-current", lane: "pinned", since },
        { sessionId: "mock-older", lane: "bookmarks", since },
      ],
      sessionMarkers: [
        { sessionId: "mock-current", color: "cyan", updatedAt: since },
        { sessionId: "mock-older", color: "pink", updatedAt: since },
      ],
      bucketLabels: { cyan: "Builds" },
    });
    await page.goto("/");
    await openAllLaneOverview(page);
    await page.locator(".sessionOverviewBuckets summary").click();

    const filters = page.locator(".sessionLaneDrawerBucketFilters");
    await expect(filters.getByRole("button")).toHaveCount(9);
    await filters.getByRole("button", { name: "Show Builds bucket" }).click();
    await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]')).toBeVisible();
    const hiddenOlder = page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]');
    await expect(hiddenOlder).toBeHidden();
    await expect(hiddenOlder).not.toBeInViewport();
    const hydratedIds: string[] = [];
    page.on("request", request => { if (request.url().includes("/response-previews?")) hydratedIds.push(...new URL(request.url()).searchParams.getAll("id")); });
    await page.getByRole("button", { name: "Cards", exact: true }).click();
    await page.reload();
    await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]')).toBeVisible();
    await expect(hiddenOlder).toBeHidden();
    await expect.poll(() => hydratedIds.length).toBeGreaterThan(0);
    expect([...new Set(hydratedIds)]).toEqual(["mock-current"]); // Only the filtered visible Card hydrates; List remains metadata-only.
    for (const handle of await page.locator(".sessionLaneDragHandle").all()) { await expect(handle).toBeEnabled(); await expect(handle).toHaveAttribute("data-drag-disabled", "true"); await expect(handle).toHaveAttribute("title", /arrow keys/); }
    await expect(page.locator(".sessionLaneDrawerSummary")).toHaveText("1 session");
    await showOverviewOptions(page);

    await page.locator(".sessionOverviewBuckets summary").click();
    await filters.getByRole("button", { name: "All buckets", exact: true }).click();
    await expect(page.locator(".sessionLaneDrawerCard")).toHaveCount(2);
  });

  test("moving a parked session to Pinned appends after existing pinned sessions, including after reload", async ({ page }) => {
    const created = await page.request.post("/api/sessions/new", { data: {} });
    expect(created.ok()).toBe(true);
    const extraPinned = (await created.json()).sessionId as string;
    expect((await page.request.post("/api/sessions/open", { data: { sessionId: "mock-current" } })).ok()).toBe(true);
    const since = "2026-01-01T00:00:00.000Z";
    await seedServerSessionUiState(page, { lanes: [
      { sessionId: "mock-current", lane: "pinned", since },
      { sessionId: extraPinned, lane: "pinned", since },
      { sessionId: "mock-older", lane: "parked", since },
    ] });
    const expected = ["mock-current", extraPinned, "mock-older"];
    const pinned = page.locator('.sessionLaneDrawerSection[data-lane="pinned"] .sessionLaneDrawerCard');
    const pinnedOrder = () => pinned.evaluateAll((cards) => cards.map((card) => card.getAttribute("data-session-id")));
    await page.goto("/");
    await openAllLaneOverview(page);
    await expect.poll(pinnedOrder).toEqual(expected.slice(0, 2));
    await page.getByRole("tab", { name: "Parked", exact: true }).click();
    await page.locator('.sessionLaneDrawerSection[data-lane="parked"] [data-session-id="mock-older"] .sessionLaneDrawerActions').click();
    await page.getByRole("button", { name: /^Window: / }).click(); await page.getByRole("option", { name: "Pinned", exact: true }).click();
    await expect.poll(pinnedOrder).toEqual(expected);
    await expect.poll(async () => {
      const response = await page.request.get("/api/session-ui-state");
      const data = await response.json();
      return data.sessionUiState.lanes.filter((entry: { lane: string }) => entry.lane === "pinned")
        .map((entry: { sessionId: string }) => entry.sessionId);
    }).toEqual(expected);
    await page.reload();
    await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
    await openAllLaneOverview(page);
    await expect.poll(pinnedOrder).toEqual(expected);
  });

  test("a stale mark-read response cannot revert a lane drawer move", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" }, { id: "mock-older" });
    const held = await holdSessionReadSnapshot(page, "mock-older");
    await page.goto("/");
    await page.locator(".sessionBarTab").filter({ hasText: "Older mock session" }).click();
    await held.seen;

    await openAllLaneOverview(page);
    const row = page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]');
    await row.locator(".sessionLaneDrawerActions").click();
    await page.getByRole("button", { name: /^Window: / }).click(); await page.getByRole("option", { name: "Bookmarks", exact: true }).click();
    try {
      await expect(page.locator('.sessionLaneDrawerSection[data-lane="bookmarks"] [data-session-id="mock-older"]')).toHaveCount(1);
    } finally {
      held.release();
    }
    await held.delivery;
    await expect.poll(async () => {
      const value = await (await page.request.get("/api/session-ui-state")).json();
      return value.sessionUiState.lanes.find((entry: { sessionId: string; lane: string }) => entry.sessionId === "mock-older")?.lane;
    }).toBe("bookmarks");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeHidden();
    await openAllLaneOverview(page);
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="bookmarks"] [data-session-id="mock-older"]')).toHaveCount(1);
  });

  test("the lane drag handle does not trigger the inspector and moves between lanes", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" });
    await page.goto("/");
    await openAllLaneOverview(page);

    const handle = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDragHandle');
    const bookmarkLane = page.getByRole("tab", { name: "Bookmarks", exact: true });
    const handleBox = await handle.boundingBox();
    const laneBox = await bookmarkLane.boundingBox();
    expect(handleBox).not.toBeNull();
    expect(laneBox).not.toBeNull();
    const pointer = { pointerId: 19, pointerType: "touch", isPrimary: true };
    await handle.dispatchEvent("pointerdown", { ...pointer, button: 0, clientX: handleBox!.x + handleBox!.width / 2, clientY: handleBox!.y + handleBox!.height / 2 });
    await page.waitForTimeout(400);
    await expect(page.locator(".sessionInspector")).toHaveCount(0);
    await page.locator("body").dispatchEvent("pointermove", { ...pointer, clientX: laneBox!.x + laneBox!.width / 2, clientY: laneBox!.y + laneBox!.height / 2 });
    await page.locator("body").dispatchEvent("pointerup", { ...pointer, clientX: laneBox!.x + laneBox!.width / 2, clientY: laneBox!.y + laneBox!.height / 2 });

    await expect.poll(async () => {
      const value = await (await page.request.get("/api/session-ui-state")).json();
      return value.sessionUiState.lanes.find((entry: { sessionId: string; lane: string }) => entry.sessionId === "mock-current")?.lane;
    }).toBe("bookmarks");
  });

  test("lane drawer drag previews motion and pointer cancellation restores order without persistence", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" }, { id: "mock-older" });
    await page.goto("/"); await openAllLaneOverview(page); await page.waitForTimeout(200);
    const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
    const handle = card.locator(".sessionLaneDragHandle"); const destination = page.locator('.sessionLaneDrawerSection[data-lane="pinned"]');
    const destinationCard = destination.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]');
    const startBox = await handle.boundingBox(); const cardBox = await card.boundingBox(); const endBox = await destination.boundingBox(); const destinationCardBox = await destinationCard.boundingBox(); expect(startBox).not.toBeNull(); expect(cardBox).not.toBeNull(); expect(endBox).not.toBeNull(); expect(destinationCardBox).not.toBeNull();
    const originalLane = await card.locator("xpath=..").getAttribute("data-lane");
    const pointer = { pointerId: 37, pointerType: "mouse", isPrimary: true, button: 0 };
    const startX = startBox!.x + 4; const startY = startBox!.y + 4;
    await card.evaluate((node) => { (node as HTMLElement).dataset.dragIdentity = "same-row"; });
    const tapPointer = { ...pointer, pointerId: 36 };
    await handle.dispatchEvent("pointerdown", { ...tapPointer, clientX: startX, clientY: startY });
    await page.locator("body").dispatchEvent("pointerup", { ...tapPointer, clientX: startX, clientY: startY });
    await expect(card).not.toHaveClass(/dragging|reorder-pressed/); await expect(page.locator(".sessionLaneDrawerDropSlot")).toHaveCount(0);
    await handle.dispatchEvent("pointerdown", { ...pointer, clientX: startX, clientY: startY });
    await expect(card).toHaveClass(/reorder-pressed/); await expect(card).not.toHaveClass(/dragging/);
    await page.locator("body").dispatchEvent("pointermove", { ...pointer, clientX: startX, clientY: startY + 4 });
    await expect(page.locator(".sessionLaneDrawerDropSlot")).toHaveCount(0);
    const destinationY = destinationCardBox!.y + destinationCardBox!.height / 2 + 4;
    await page.locator("body").dispatchEvent("pointermove", { ...pointer, clientX: endBox!.x + 20, clientY: destinationY });
    await expect(card).toHaveClass(/dragging/); await expect(card).toHaveCSS("position", "fixed"); await expect(card).not.toHaveCSS("transform", "none");
    await expect(card).toHaveAttribute("data-drag-identity", "same-row"); await expect(page.locator(".sessionLaneDrawerDropSlot")).toHaveCount(1);
    await expect(destination.locator(".sessionLaneDrawerDropSlot")).toHaveCount(1);
    const liftedStyle = await card.evaluate((node) => { const style = getComputedStyle(node); return { border: style.borderTopColor, background: style.backgroundColor, opacity: style.opacity, z: style.zIndex }; });
    expect(liftedStyle.border).not.toBe("rgba(0, 0, 0, 0)"); expect(liftedStyle.background).not.toBe("rgba(0, 0, 0, 0)"); expect(Number(liftedStyle.opacity)).toBeLessThan(1); expect(Number(liftedStyle.z)).toBeGreaterThan(2);
    await expect.poll(async () => (await destinationCard.boundingBox())!.y).toBeLessThan(destinationCardBox!.y - cardBox!.height / 2);
    const followedY = await card.evaluate((node) => node.getBoundingClientRect().top);
    expect(Math.abs(followedY - (cardBox!.y + destinationY - startY))).toBeLessThan(4);
    await page.locator("body").dispatchEvent("pointermove", { ...pointer, clientX: startX, clientY: startY + 12 });
    await expect(page.locator(`.sessionLaneDrawerSection[data-lane="${originalLane}"] .sessionLaneDrawerDropSlot`)).toHaveCount(1);
    await page.locator("body").dispatchEvent("pointermove", { ...pointer, clientX: endBox!.x + 20, clientY: destinationY });
    await expect(destination.locator(".sessionLaneDrawerDropSlot")).toHaveCount(1);
    await page.evaluate((id) => window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: id, pointerType: "mouse", isPrimary: true, bubbles: true })), pointer.pointerId);
    await expect(card).not.toHaveClass(/dragging|reorder-pressed/); await expect(page.locator(".sessionLaneDrawerDropSlot")).toHaveCount(0); expect(await card.locator("xpath=..").getAttribute("data-lane")).toBe(originalLane);
  });

  test("dragging a background session clears stale source focus without replacing destination focus", async ({ page }) => {
    const created = await page.request.post("/api/sessions/new", { data: {} });
    expect(created.ok()).toBe(true);
    const destinationFocus = (await created.json()).sessionId as string;
    expect((await page.request.post("/api/sessions/open", { data: { sessionId: "mock-current" } })).ok()).toBe(true);
    await seedServerSessionUiState(page, { lanes: [
      { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-older", lane: "parked", since: "2026-01-01T00:00:00.000Z" },
      { sessionId: destinationFocus, lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" },
    ] });
    await page.goto("/");
    await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-current"]')).toBeVisible();
    // Establish focus through the live UI after lane state has loaded; an
    // invented ID in localStorage is pruned during asynchronous boot.
    for (const sessionId of [destinationFocus, "mock-older", "mock-current"]) {
      await openAllLaneOverview(page);
      await page.getByRole("tab", { name: sessionId === destinationFocus ? "Bookmarks" : sessionId === "mock-older" ? "Parked" : "Pinned", exact: true }).click();
      const opened = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === sessionId);
      await page.locator(`.sessionLaneDrawerCard[data-session-id="${sessionId}"] .sessionLaneDrawerItem`).click();
      await opened;
      await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeHidden();
    }
    await openAllLaneOverview(page);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-lane-focus") || "{}").sessions)).toEqual({ pinned: "mock-current", parked: "mock-older", bookmarks: destinationFocus });
    await page.getByRole("tab", { name: "Parked", exact: true }).click();
    const handle = page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDragHandle');
    const destination = page.locator('.sessionLaneDrawerSection[data-lane="bookmarks"]');
    const handleBox = await handle.boundingBox(); const destinationBox = await page.getByRole("tab", { name: "Bookmarks", exact: true }).boundingBox();
    expect(handleBox).not.toBeNull(); expect(destinationBox).not.toBeNull();
    const pointer = { pointerId: 29, pointerType: "touch", isPrimary: true, button: 0 };
    await handle.dispatchEvent("pointerdown", { ...pointer, clientX: handleBox!.x + 5, clientY: handleBox!.y + 5 });
    // Wait for the browser-owned hold state, not a Node-side sleep that can
    // overtake a throttled renderer timer on a loaded CI worker.
    await expect(handle.locator("..")).toHaveClass(/reorder-ready/);
    await page.locator("body").dispatchEvent("pointermove", { ...pointer, clientX: destinationBox!.x + 20, clientY: destinationBox!.y + destinationBox!.height / 2 });
    await expect(destination.locator(".sessionLaneDrawerDropSlot")).toHaveCount(1);
    await page.locator("body").dispatchEvent("pointerup", { ...pointer, clientX: destinationBox!.x + 20, clientY: destinationBox!.y + destinationBox!.height / 2 });
    await expect(destination.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]')).toHaveCount(1);
    await expect(page.locator("#statusTitle")).toBeHidden();
    await expect(page.locator(".sessionBarTab.active")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-lane-focus") || "{}").sessions)).toEqual({ pinned: "mock-current", bookmarks: destinationFocus });
  });

  test("removing the active lane entry keeps it visible as a temporary tab", async ({ page }) => {
    await seedServerSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" }] });
    await page.goto("/");
    await openAllLaneOverview(page);
    await page.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerItem').click();
    await page.locator('.sessionBarTab[data-session-id="mock-current"] .sessionBarTabAction').click();

    await expect(page.locator('.sessionBarTab.temporary[data-session-id="mock-current"]')).toHaveClass(/\bactive\b/);
  });

  test("lane inspector preserves saved cross-workspace cwd for move and open", async ({ page }) => {
    await seedServerSessionUiState(page, { lanes: [{ sessionId: "remote-session", lane: "parked", cwd: "/saved/workspace", since: "2026-01-01T00:00:00.000Z" }] });
    await page.goto("/");
    await openAllLaneOverview(page);
    await page.getByRole("tab", { name: "Parked", exact: true }).click();
    let row = page.locator('.sessionLaneDrawerCard[data-session-id="remote-session"]');
    await row.click({ button: "right" });
    await page.getByRole("button", { name: /^Window: / }).click(); await page.getByRole("option", { name: "Bookmarks", exact: true }).click();
    await expect.poll(async () => {
      const value = await (await page.request.get("/api/session-ui-state")).json();
      return value.sessionUiState.lanes.find((entry: { sessionId: string }) => entry.sessionId === "remote-session");
    }).toMatchObject({ lane: "bookmarks", cwd: "/saved/workspace" });

    let openedCwd = "";
    await page.route("**/api/sessions/open", async (route) => {
      openedCwd = JSON.parse(route.request().postData() || "{}").cwd;
      await route.abort();
    });
    await page.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    row = page.locator('.sessionLaneDrawerCard[data-session-id="remote-session"]');
    await row.click({ button: "right" });
    await page.getByRole("button", { name: "↗ Open" }).click();
    await expect.poll(() => openedCwd).toBe("/saved/workspace");
  });

  test("keeps an explicit unlaned deep link despite remembered lane focus", async ({ page }) => {
    await seedServerSessionUiState(page, { lanes: [
      { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
    ] });
    await page.addInitScript(() => localStorage.setItem("pi-web-session-lane-focus", JSON.stringify({
      lane: "pinned", sessions: { pinned: "mock-current" },
    })));
    const opened: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/sessions/open")) opened.push(request.postData() || "");
    });
    await page.goto("/?sessionId=mock-older");
    await expect(page.locator("#sessionBar")).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(opened).toEqual([]);
    await expect(page).toHaveURL(/sessionId=mock-older/);
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  });

  test("a laned deep link selects its lane instead of remembered focus", async ({ page }) => {
    await seedServerSessionUiState(page, { lanes: [
      { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-older", lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" },
    ] });
    await page.addInitScript(() => localStorage.setItem("pi-web-session-lane-focus", JSON.stringify({
      lane: "pinned", sessions: { pinned: "mock-current" },
    })));
    await page.goto("/?sessionId=mock-older");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-older"]')).toHaveClass(/\bactive\b/);
    await expect(page).toHaveURL(/sessionId=mock-older/);
  });

  test("opens an unlaned deep link when there is no remembered lane session", async ({ page }) => {
    await seedServerSessionUiState(page, { lanes: [] });
    await page.goto("/?sessionId=mock-older");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await expect(page).toHaveURL(/sessionId=mock-older/);
  });

  test("lane focus persists across reload and switching restores each lane's session", async ({ page }) => {
    await seedServerSessionUiState(page, { lanes: [
      { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-older", lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" },
    ] });
    await page.goto("/");
    await openAllLaneOverview(page);
    await page.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    await expect(page.locator("#statusTitle")).toBeHidden();
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click();
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");

    await openAllLaneOverview(page);
    await page.getByRole("tab", { name: "Pinned", exact: true }).click();
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerItem').click();
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(page).toHaveURL(/sessionId=mock-current/);
    await page.reload();
    await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-current"]')).toHaveClass(/\bactive\b/);

    await openAllLaneOverview(page);
    await page.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click();
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  });

  test("moving overview sessions stays inactive and preserves remembered destination focus", async ({ page }) => {
    await seedServerSessionUiState(page, { lanes: [
      { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-older", lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" },
    ] });
    await page.goto("/");
    await openAllLaneOverview(page);
    let current = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
    await current.locator(".sessionLaneDrawerActions").click();
    const parked = page.waitForResponse(response => response.ok() && response.url().endsWith("/api/session-ui-state") && response.request().method() === "PATCH" && response.request().postDataJSON().lanes?.some((entry: { sessionId: string; lane: string }) => entry.sessionId === "mock-current" && entry.lane === "parked"));
    await page.getByRole("button", { name: /^Window: / }).click(); await page.getByRole("option", { name: "Parked", exact: true }).click();
    await expect(page.locator(".sessionNoteEditorBackdrop")).toHaveCount(0);
    await (await parked).finished();
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="parked"] .sessionLaneDrawerCard[data-session-id="mock-current"]')).toHaveCount(1);
    await expect(page.locator(".sessionBarTab.active")).toHaveCount(0);
    const openedOlder = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === "mock-older");
    await page.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click();
    await openedOlder;
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await openAllLaneOverview(page);
    await page.getByRole("tab", { name: "Parked", exact: true }).click();
    current = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
    await current.locator(".sessionLaneDrawerActions").click();
    const bookmarked = page.waitForResponse(response => response.ok() && response.url().endsWith("/api/session-ui-state") && response.request().method() === "PATCH" && response.request().postDataJSON().lanes?.some((entry: { sessionId: string; lane: string }) => entry.sessionId === "mock-current" && entry.lane === "bookmarks"));
    await page.getByRole("button", { name: /^Window: / }).click(); await page.getByRole("option", { name: "Bookmarks", exact: true }).click();
    await (await bookmarked).finished();
    // Only parking opens an optional note. Escape here would genuinely leave overview.
    await expect(page.locator(".sessionNoteEditorBackdrop")).toHaveCount(0);
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="bookmarks"] .sessionLaneDrawerCard[data-session-id="mock-current"]')).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
    await expect(page.locator("#statusTitle")).toBeHidden();
    await expect(page.locator(".sessionBarTab.active")).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-lane-focus") || "{}").sessions)).toMatchObject({ bookmarks: "mock-older" });
  });

  test("a real downward touch swipe cycles focused lanes", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 390, height: 844 });
    await seedServerSessionUiState(page, { lanes: [
      { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-older", lane: "parked", since: "2026-01-01T00:00:00.000Z" },
    ] });
    await page.route("**/api/sessions/open", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 750));
      await route.continue();
    });
    await page.goto("/");
    // A navigation can finish before the async session UI-state read has
    // populated both lanes. Swipe only once the source and destination are
    // rendered; otherwise this tests startup timing instead of touch behavior.
    await openAllLaneOverview(page);
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="pinned"] .sessionLaneDrawerCard[data-session-id="mock-current"]')).toBeVisible();
    await page.getByRole("tab", { name: "Parked", exact: true }).click();
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="parked"] .sessionLaneDrawerCard[data-session-id="mock-older"]')).toBeVisible();
    await page.getByRole("tab", { name: "Pinned", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".sessionLaneDrawer")).toBeHidden();
    await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-current"]')).toBeVisible();
    const tabBox = await page.locator('.sessionBarTab.laned[data-session-id="mock-current"]').boundingBox();
    expect(tabBox).not.toBeNull();
    const x = tabBox!.x + tabBox!.width / 2;
    const viewportHeight = page.viewportSize()?.height;
    expect(viewportHeight).toBeDefined();
    const y = tabBox!.y + 2;
    const endY = y + 24;
    expect(endY).toBeLessThan(viewportHeight!);
    expect(endY).toBeLessThanOrEqual(tabBox!.y + tabBox!.height);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    await page.waitForTimeout(32);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + 12, id: 1 }] });
    await page.waitForTimeout(32);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: endY, id: 1 }] });
    await page.waitForTimeout(32);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

    await expect(page.locator("#sessionBar")).toHaveClass(/\blane-swipe-exit\b/);
    await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-older"]')).toBeVisible();
    await expect(page.locator("#sessionBar")).toHaveClass(/\blane-swipe-enter\b/);
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  });

  test("opening a session from the lane drawer focuses that session's lane tabs", async ({ page }) => {
    await seedServerSessionUiState(page, { lanes: [
      { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-older", lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" },
    ] });
    await page.goto("/");
    await openAllLaneOverview(page);
    await page.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click();

    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await expect(page.locator(".sessionBarTab.laned")).toHaveCount(1);
    await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-older"]')).toHaveClass(/\bactive\b/);
    await expect(page.locator('.sessionBarTab[data-session-id="mock-current"]')).toHaveCount(0);
  });

  test("clicking a tab switches sessions and moves the active marker", async ({ page }) => {
    await seedServerPinned(
      page,
      { id: "mock-current" },
      { id: "mock-older" },
    );

    await page.goto("/");
    // Load sessions so the bar knows which session to switch to
    await page.locator("#sessionButton").click();
    await expect(page.locator("#sessionDrawer")).toBeVisible();
    await page.locator("#sessionCloseButton").click();

    await page.locator(".sessionBarTab").filter({ hasText: "Older mock session" }).click();

    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Older mock session" })).toHaveClass(/\bactive\b/);
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Current mock session" })).not.toHaveClass(/\bactive\b/);
  });

  test("session drawer open state persists across refreshes", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#sessionDrawer")).toBeHidden();

    await page.locator("#sessionButton").click();
    await expect(page.locator("#sessionDrawer")).toBeVisible();

    await page.reload();
    await expect(page.locator("#sessionDrawer")).toBeVisible();

    await page.locator("#sessionCloseButton").click();
    await expect(page.locator("#sessionDrawer")).toBeHidden();

    await page.reload();
    await expect(page.locator("#sessionDrawer")).toBeHidden();
  });

  test("new session preserves the drawer state in pane mode and closes in overlay mode", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#sessionDrawer")).toBeHidden();

    await openLauncherAction(page, "New session");

    await expect(page.locator("#statusTitle")).toHaveText("New session");
    await expect(page.locator("#sessionDrawer")).toBeHidden();

    const width = page.viewportSize()?.width || 0;
    if (width >= 1025) {
      await page.locator("#sessionButton").click();
      await expect(page.locator("#sessionDrawer")).toBeVisible();
      await openLauncherAction(page, "New session");
      await expect(page.locator("#statusTitle")).toHaveText("New session");
      await expect(page.locator("#sessionDrawer")).toBeVisible();
    }
  });

  test("session drawer drops folders with no filter matches", async ({ page }) => {
    await seedServerSessionUiState(page, { sessionMarkers: [{ sessionId: "mock-older", color: "green", updatedAt: "2026-01-01T00:00:00.000Z" }] });
    await page.goto("/"); await page.locator("#sessionButton").click();
    await page.locator(".sessionColorFilterButton").click();
    await page.getByRole("menuitemcheckbox", { name: "Green" }).click();
    await expect(page.locator(".sessionFolderGroup")).toHaveCount(1);
    await expect(page.locator(".sessionItem")).toContainText("Older mock session");
  });

  test("session drawer assigns buckets from the row menu and filters by bucket", async ({ page }) => {
    await page.goto("/"); await page.locator("#sessionButton").click();
    const older = page.locator(".sessionItem").filter({ hasText: "Older mock session" });
    await older.locator(".sessionItemActionsBtn").click(); await page.locator(".sessionActionsMarkerButton.marker-red").click();
    await expect(older).toHaveClass(/marker-red/); await expect(older.locator(".sessionItemTime")).toHaveCSS("color", "rgb(251, 113, 133)");
    await page.locator(".sessionColorFilterButton").click(); await page.getByRole("menuitemcheckbox", { name: "Red" }).click();
    await expect(page.locator(".sessionItem")).toHaveCount(1); await expect(page.locator(".sessionItem")).toContainText("Older mock session");
  });

  test("session drawer recolors rows from the row menu while bucket filters are active", async ({ page }) => {
    await seedServerSessionUiState(page, { sessionMarkers: [{ sessionId: "mock-older", color: "red", updatedAt: "2026-01-01T00:00:00.000Z" }] });
    await page.goto("/"); await page.locator("#sessionButton").click(); await page.locator(".sessionColorFilterButton").click(); await page.getByRole("menuitemcheckbox", { name: "Red" }).click();
    const older = page.locator(".sessionItem").filter({ hasText: "Older mock session" }); await older.locator(".sessionItemActionsBtn").click(); await page.locator(".sessionActionsMarkerButton.marker-blue").click();
    await expect(page.locator(".sessionItem")).toHaveCount(0); const uiState = await (await page.request.get("/api/session-ui-state")).json(); expect(uiState.sessionUiState.sessionMarkers).toEqual(expect.arrayContaining([expect.objectContaining({ sessionId: "mock-older", color: "blue" })]));
  });

  test("session drawer row shows which window keeps the session in front of the time, with no leading column", async ({ page }) => {
    await page.goto("/"); await page.locator("#sessionButton").click(); const older = page.locator(".sessionItem").filter({ hasText: "Older mock session" }); const icon = older.locator(".sessionItemMeta .sessionItemWindowIcon");
    // Outside quick-bucket mode there is no leading slot, and no icon for a session in no window.
    await expect(older.locator(".sessionItemMarkerBtn")).toHaveCount(0); await expect(icon).toHaveCount(0); await expect(older).not.toHaveClass(/inWindow/);
    await older.locator(".sessionItemActionsBtn").click(); await page.locator(".sessionActionsMenuItem", { hasText: "Move to window" }).click(); await page.getByRole("option", { name: "Parked", exact: true }).click();
    await expect(older).toHaveClass(/inWindow/); await expect(icon).toHaveAttribute("title", "In Parked"); await expect(icon.locator("svg")).toHaveAttribute("data-window-icon", "pause");
    // The list can redraw at any moment, so measure the icon and the time in one read of the same row.
    await expect.poll(() => older.locator(".sessionItemMeta").evaluate(meta => {
      const iconBox = meta.querySelector(".sessionItemWindowIcon")?.getBoundingClientRect(), timeBox = meta.querySelector(".sessionItemTime")?.getBoundingClientRect();
      return Boolean(iconBox && timeBox && iconBox.width > 0 && iconBox.right <= timeBox.left);
    })).toBe(true);
    await older.locator(".sessionItemActionsBtn").click(); await page.locator(".sessionActionsMenuItem", { hasText: "Remove from Parked" }).click();
    await expect(older).not.toHaveClass(/inWindow/); await expect(icon).toHaveCount(0);
  });

  test("session drawer row colours its time with its bucket", async ({ page }) => {
    await page.goto("/"); await page.locator("#sessionButton").click(); const older = page.locator(".sessionItem").filter({ hasText: "Older mock session" }); const time = older.locator(".sessionItemTime");
    const plain = await time.evaluate(node => getComputedStyle(node).color);
    await older.locator(".sessionItemActionsBtn").click(); await page.locator(".sessionActionsMarkerButton.marker-green").click();
    await expect(time).toHaveCSS("color", "rgb(74, 222, 128)"); expect(plain).not.toBe("rgb(74, 222, 128)");
    await older.locator(".sessionItemActionsBtn").click(); await page.locator(".sessionActionsMenuItem", { hasText: "Move to window" }).click(); await page.getByRole("option", { name: "Pinned", exact: true }).click();
    await expect(older).toHaveClass(/inWindow/); await expect(time).toHaveCSS("color", "rgb(74, 222, 128)"); await expect(older.locator(".sessionItemWindowIcon svg")).toHaveAttribute("data-window-icon", "pin");
  });

  test("uses one filter menu, keeps quick buckets visible, and preserves row geometry", async ({ page }) => {
    await seedServerSessionUiState(page, {
      lanes: [{ sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" }],
      sessionMarkers: [{ sessionId: "mock-older", color: "green", updatedAt: "2026-01-01T00:00:00.000Z" }],
      sessionOrigins: [{ sessionId: "mock-older", originSessionId: "mock-current", kind: "spawn", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });
    await page.goto("/");
    await page.locator("#sessionButton").click();

    const filters = page.locator(".sessionLaneFilters");
    await expect(filters.locator(".sessionColorFilterButton")).toHaveCount(1);
    await expect(filters.locator(".sessionBucketFilter")).toHaveCount(8);
    await expect(filters).toHaveCSS("overflow", "visible");
    const filterBox = await filters.boundingBox();
    const listBox = await page.locator("#sessionList").boundingBox();
    expect(Math.abs(filterBox!.y - listBox!.y)).toBeLessThanOrEqual(1);
    expect(filterBox!.height).toBeGreaterThanOrEqual(42);
    const filterButtonBox = await filters.locator(".sessionColorFilterButton").boundingBox();
    for (const bucket of await filters.locator(".sessionBucketFilter").all()) {
      const box = await bucket.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y).toBeGreaterThanOrEqual(filterBox!.y);
      expect(box!.y + box!.height).toBeLessThanOrEqual(filterBox!.y + filterBox!.height);
    }
    expect(filterButtonBox!.y).toBeGreaterThanOrEqual(filterBox!.y);
    expect(filterButtonBox!.y + filterButtonBox!.height).toBeLessThanOrEqual(filterBox!.y + filterBox!.height);

    await filters.locator(".sessionColorFilterButton").click();
    // The filter has one entry for the window, which opens a list of every window, not a fixed three.
    await page.getByRole("menuitem", { name: "Window: All windows", exact: true }).click();
    await expect(page.locator(".windowPickerName")).toHaveText(["All windows", "Pinned", "Parked", "Bookmarks"]);
    await page.getByRole("option", { name: "Parked", exact: true }).click();
    await expect(page.locator(".sessionItem")).toHaveCount(0);
    await filters.locator(".sessionColorFilterButton").click();
    await page.getByRole("menuitem", { name: "Window: Parked", exact: true }).click();
    await page.getByRole("option", { name: "All windows", exact: true }).click();

    const parent = page.locator('.sessionItem[data-session-id="mock-current"]');
    // With no leading slot, the chevron is the first column and a worker's title sits right of its parent's.
    await expect(parent.locator(".sessionItemMarkerBtn")).toHaveCount(0);
    // The folder and the session use the same chevron, centred in one column, and their labels start together.
    const header = page.locator(".sessionFolderHeader").first();
    await expect(header.locator(".sessionFolderChevron svg")).toHaveCount(1);
    const folderChevronBox = (await header.locator(".sessionFolderChevron svg").boundingBox())!, rowChevronBox = (await parent.locator(".sessionWorkerBranchChevron").boundingBox())!;
    expect(Math.abs((folderChevronBox.x + folderChevronBox.width / 2) - (rowChevronBox.x + rowChevronBox.width / 2))).toBeLessThanOrEqual(1);
    const folderNameBox = (await header.locator(".sessionFolderName").boundingBox())!, rowTitleBox = (await parent.locator(".sessionItemTitle").boundingBox())!;
    expect(Math.abs(folderNameBox.x - rowTitleBox.x)).toBeLessThanOrEqual(1);
    await expect(parent.locator(".sessionItemWindowIcon svg")).toHaveAttribute("data-window-icon", "pin");

    await parent.locator(".sessionWorkerBranchToggle").click();
    const worker = page.locator('.sessionItem[data-session-id="mock-older"]');
    await expect(worker.locator(".sessionWorkerBranchSpacer")).toHaveCount(1);
    const parentTitleBox = (await parent.locator(".sessionItemTitle").boundingBox())!;
    const workerTitleBox = (await worker.locator(".sessionItemTitle").boundingBox())!;
    expect(workerTitleBox.x).toBeGreaterThan(parentTitleBox.x);

    const quickBlue = filters.locator(".sessionBucketFilter.marker-blue");
    await quickBlue.click();
    await expect(quickBlue).toHaveAttribute("aria-pressed", "true");
    // A green row's blue flag is an outline, so it does not look already blue; it fills once marked.
    await expect(worker.locator(".sessionItemMarkerBtn svg")).toHaveCSS("fill", "none");
    await parent.locator(".sessionItemMarkerBtn").click();
    await worker.locator(".sessionItemMarkerBtn").click();
    await expect(parent).toHaveClass(/marker-blue/);
    await expect(worker).toHaveClass(/marker-blue/);
    await expect(worker.locator(".sessionItemMarkerBtn svg")).toHaveCSS("fill", "rgb(96, 165, 250)");
    await expect(page.locator(".sessionItem")).toHaveCount(2);
    await quickBlue.click();
    await expect(parent.locator(".sessionItemMarkerBtn")).toHaveCount(0);
  });

  test("collapses spawned workers under their parent and reveals filtered matches", async ({ page }) => {
    await seedServerSessionUiState(page, {
      sessionOrigins: [{ sessionId: "mock-older", originSessionId: "mock-current", kind: "spawn", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });
    await page.goto("/");
    await page.locator("#sessionButton").click();

    const parent = page.locator('.sessionItem[data-session-id="mock-current"]');
    const worker = page.locator('.sessionItem[data-session-id="mock-older"]');
    await expect(parent).toContainText("1 worker");
    await expect(parent.locator(".sessionWorkerBranchToggle")).toHaveAttribute("aria-expanded", "false");
    await expect(worker).toHaveCount(0);

    await parent.locator(".sessionWorkerBranchToggle").click();
    await expect(worker).toBeVisible();
    await expect(worker).toHaveClass(/sessionItemWorker/);
    await expect(page.locator(".sessionWorkerCollapseAllButton")).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("pi-web-expanded-worker-branches"))).toContain("mock-current");
    await page.reload();
    await expect(worker).toBeVisible();

    await page.locator(".sessionWorkerCollapseAllButton").click();
    await expect(worker).toHaveCount(0);
    await page.locator(".sessionDrawerSearch").fill("Older mock session");
    await expect(parent).toBeVisible();
    await expect(parent).toHaveClass(/sessionItemContext/);
    await expect(worker).toBeVisible();
  });

  test("shows a worker whose parent is not listed as an ordinary row in its own folder", async ({ page }) => {
    await seedServerSessionUiState(page, {
      sessionOrigins: [{ sessionId: "mock-older", originSessionId: "missing-parent", kind: "spawn", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });
    await page.goto("/");
    await page.locator("#sessionButton").click();

    // No separate group: the worker sits in its folder, in recency order, like a session with no parent.
    const folder = page.locator(".sessionFolderGroup");
    const worker = folder.locator('.sessionItem[data-session-id="mock-older"]');
    await expect(page.locator(".sessionUnattachedWorkerGroup")).toHaveCount(0);
    await expect(page.getByText("Unattached workers")).toHaveCount(0);
    await expect(folder).toHaveCount(1);
    await expect(worker).toBeVisible();
    await expect(worker).not.toHaveClass(/sessionItemWorker/);
    await expect(worker).toHaveAttribute("data-worker-depth", "0");
    await expect(folder.locator(".sessionItem")).toHaveCount(2);
    await expect(folder.locator(".sessionItem").nth(0)).toHaveAttribute("data-session-id", "mock-current");
    await expect(folder.locator(".sessionFolderMatchCount")).toHaveText("2");
  });

  test("worker branches do not consume folder preview slots", async ({ page }) => {
    const cwd = "/Users/ashwin/projects/pi-web";
    const now = "2026-01-01T00:00:00.000Z";
    await seedServerSessionUiState(page, {
      sessionOrigins: [
        { sessionId: "worker-a", originSessionId: "parent-0", kind: "spawn", updatedAt: now },
        { sessionId: "worker-b", originSessionId: "parent-0", kind: "spawn", updatedAt: now },
      ],
    });
    await page.route(/\/api\/sessions(?:\?.*)?$/, (route) => route.fulfill({ json: {
      ok: true,
      sessions: [
        ...Array.from({ length: 10 }, (_, index) => ({ id: `parent-${index}`, name: `Parent ${index}`, title: `Parent ${index}`, created: now, modified: now, messageCount: 1, cwd, isCurrent: false, unread: false })),
        { id: "worker-a", name: "Worker A", title: "Worker A", created: now, modified: now, messageCount: 1, cwd, isCurrent: false, unread: false },
        { id: "worker-b", name: "Worker B", title: "Worker B", created: now, modified: now, messageCount: 1, cwd, isCurrent: false, unread: false },
      ],
    } }));

    await page.goto("/");
    await page.locator("#sessionButton").click();
    await expect(page.locator(".sessionItem")).toHaveCount(8);
    await expect(page.locator('.sessionItem[data-session-id="parent-0"]')).toContainText("2 workers");
    await expect(page.locator(".sessionFolderMoreButton")).toHaveText("Show all 10 sessions");
  });

  test("runtime changes patch one drawer branch instead of rebuilding unrelated rows", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-older" });
    const hello = nextRealtimeHello(page);
    // This tests a background branch update, not the initial automatic switch
    // to a remembered pinned lane (which legitimately rebuilds the drawer).
    await page.goto("/?sessionId=mock-current");
    await hello;
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await page.locator("#sessionButton").click();
    const unaffected = page.locator('.sessionItem[data-session-id="mock-current"]');
    await unaffected.evaluate((row) => { row.dataset.renderToken = "preserved"; });

    await page.request.post("/api/mock/event", { data: {
      type: "session_runtime_changed",
      sessionId: "mock-older",
      runtime: { loaded: true, isRunning: true, isStreaming: true, isRetrying: false, isCompacting: false, pendingMessageCount: 0 },
    } });

    await expect(page.locator('.sessionItem[data-session-id="mock-older"] .sessionSpinner')).toBeVisible();
    await expect(unaffected).toHaveAttribute("data-render-token", "preserved");
  });

  test("an open drawer refreshes the session index once after a pinned run settles", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-older" });
    let sessionListRequests = 0;
    await page.route(/\/api\/sessions(?:\?.*)?$/, async (route) => {
      sessionListRequests += 1;
      await route.continue();
    });
    await page.goto("/");
    await page.locator("#sessionButton").click();
    await expect(page.locator(".sessionItem")).toHaveCount(2);
    sessionListRequests = 0;

    for (let index = 0; index < 5; index += 1) {
      await page.request.post("/api/mock/event", { data: {
        type: "agent_event",
        sessionId: "mock-older",
        event: { type: "message_end", message: { role: "assistant", content: `round ${index}` } },
      } });
    }
    await page.waitForTimeout(400);
    expect(sessionListRequests).toBe(0);

    await page.request.post("/api/mock/event", { data: {
      type: "agent_event",
      sessionId: "mock-older",
      event: { type: "agent_settled" },
    } });
    await expect.poll(() => sessionListRequests).toBe(1);
  });

  test("session actions menu moves a session into a window and out again", async ({ page }) => {
    await page.goto("/");
    await page.locator("#sessionButton").click();
    await expect(page.locator("#sessionDrawer")).toBeVisible();

    const olderItem = page.locator(".sessionItem").filter({ hasText: "Older mock session" });
    await olderItem.locator(".sessionItemActionsBtn").click();
    await expect(page.locator(".sessionActionsMenuItem", { hasText: /tab bar/ })).toHaveCount(0);
    await page.locator(".sessionActionsMenuItem", { hasText: "Move to window" }).click(); await page.getByRole("option", { name: "Pinned", exact: true }).click();

    await expect(olderItem).toHaveClass(/\binWindow\b/);
    await expect(page.locator(".sessionBarTab.laned").filter({ hasText: "Older mock session" })).toBeVisible();

    await olderItem.locator(".sessionItemActionsBtn").click();
    await page.locator(".sessionActionsMenuItem", { hasText: "Remove from Pinned" }).click();

    await expect(olderItem).not.toHaveClass(/\binWindow\b/);
    await expect(page.locator(".sessionBarTab.laned").filter({ hasText: "Older mock session" })).toHaveCount(0);
  });

  test("clicking a tab switches sessions without needing to open the drawer first", async ({ page }) => {
    // Regression test: pinned session tabs must work even if the drawer was never opened.
    // Previously cachedSessions was empty until the drawer was opened, so click handlers
    // were never attached.
    await seedServerPinned(
      page,
      { id: "mock-current" },
      { id: "mock-older" },
    );

    await page.goto("/");
    // Do NOT open the drawer — the background refresh should wire up handlers automatically.
    await expect(page.locator("#sessionDrawer")).toBeHidden();

    await page.locator(".sessionBarTab").filter({ hasText: "Older mock session" }).click();

    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Older mock session" })).toHaveClass(/\bactive\b/);
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Current mock session" })).not.toHaveClass(/\bactive\b/);
  });

  test("clicked tab highlights immediately before the server responds", async ({ page }) => {
    // Regression test: the active-tab highlight must switch optimistically on click,
    // not wait for the POST /api/sessions/open round-trip to complete.
    await seedServerPinned(
      page,
      { id: "mock-current" },
      { id: "mock-older" },
    );

    // Delay the sessions/open response so we can observe the pre-response state.
    let resolveOpen!: () => void;
    const openGate = new Promise<void>((resolve) => { resolveOpen = resolve; });
    await page.route("**/api/sessions/open", async (route) => {
      await openGate;
      await route.continue();
    });

    await page.goto("/");
    // Open the drawer to populate cachedSessions (the gate intercept only affects /open).
    await page.locator("#sessionButton").click();
    await expect(page.locator("#sessionDrawer")).toBeVisible();
    await page.locator("#sessionCloseButton").click();

    await page.locator(".sessionBarTab").filter({ hasText: "Older mock session" }).click();

    // The highlight and active tab title should switch immediately — the gate is still blocking /api/sessions/open.
    const activeTab = page.locator(".sessionBarTab.active");
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Older mock session" })).toHaveClass(/\bactive\b/);
    await expect(activeTab).toContainText("Older mock session");
    await expect(activeTab).not.toContainText("Current mock session");
    await expect(page.locator(".sessionBarTab").filter({ hasText: "Current mock session" })).not.toHaveClass(/\bactive\b/);

    // The old session messages should not remain visible under the newly active tab
    // while the new session is still loading.
    await expect(page.locator("#messages")).not.toContainText("Can you add image attachments?");
    await expect(page.locator("#messages .message, #messages .toolCard")).toHaveCount(0);

    // Release the gate and let the rest of the switch complete.
    resolveOpen();
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await expect(page.locator("#messages")).toContainText("Review the mobile composer layout");
  });

  test("note fold stays hoverable and anchored bottom-left with running tab styles", async ({ page }) => {
    await seedServerSessionUiState(page, {
      pinnedSessions: [{ id: "mock-current" }],
      sessionNotes: [{ sessionId: "mock-current", note: "Keep the fold in place", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });

    await page.goto("/");
    const tab = page.locator(".sessionBarTab").filter({ hasText: "Current mock session" });
    // Initial state can replace the tab. Apply the style and measure the same
    // connected element in one browser task, not two separate DOM snapshots.
    await expect(tab.locator(".sessionBarNoteIndicator")).toBeVisible();
    const layout = await tab.evaluateAll(([element]) => {
      element.classList.add("running");
      const note = element.querySelector<HTMLElement>(".sessionBarTabOpen > .sessionBarNoteIndicator")!;
      const style = getComputedStyle(note);
      const tabRect = element.getBoundingClientRect();
      const noteRect = note.getBoundingClientRect();
      return {
        position: style.position,
        left: style.left,
        bottom: style.bottom,
        zIndex: style.zIndex,
        pointerEvents: style.pointerEvents,
        alignedLeft: Math.abs(tabRect.left - noteRect.left) < 0.5,
        bottomDelta: Math.round((tabRect.bottom - noteRect.bottom) * 100) / 100,
      };
    });
    expect(layout).toEqual({ position: "absolute", left: "0px", bottom: "0px", zIndex: "3", pointerEvents: "auto", alignedLeft: true, bottomDelta: 0 });
    await expect(tab.locator(".sessionBarNoteIndicator")).toHaveAttribute("title", "Keep the fold in place");
  });

  test("running session tab gets the running class and loses it after the session ends", async ({ page }) => {
    await seedServerPinned(page, { id: "mock-current" });

    await page.goto("/");
    await expect(page.locator("#sessionBar")).toBeVisible();

    // Start a slow task so the session is running while we can check.
    await page.locator("#prompt").fill("slow background task");
    await page.locator("#primaryButton").click();

    // The running tab should get the .running class without needing to open the
    // drawer — session_runtime_changed events now drive the bar directly.
    const tab = page.locator(".sessionBarTab").filter({ hasText: "Current mock session" });
    await expect(tab).toHaveClass(/\brunning\b/, { timeout: 3000 });

    // After the task completes, the running class should be cleared.
    await expect(tab).not.toHaveClass(/\brunning\b/, { timeout: 5000 });
  });

  async function switchToOlder(page: import("@playwright/test").Page) {
    // Switch to the older session so mock-current is a background tab.
    await page.locator("#sessionButton").click();
    await expect(page.locator("#sessionDrawer")).toBeVisible();
    await page.locator(".sessionItem").filter({ hasText: "Older mock session" }).locator(".sessionItemNavBtn").click();
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    // Drawer auto-closes on narrow viewports after a session switch; only close manually if still open.
    if (await page.locator("#sessionDrawer").isVisible()) {
      await page.locator("#sessionCloseButton").click({ force: true }).catch(() => undefined);
    }
    await expect(page.locator("#sessionDrawer")).toBeHidden();
  }

  async function promptCurrentInBackground(page: import("@playwright/test").Page, message: string) {
    await page.evaluate(async (promptMessage) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "x-pi-web-client-id": "background-prompt-test",
      };
      // Open mock-current session in background then fire a prompt at it.
      const openRes = await fetch("/api/sessions/open", { method: "POST", headers, body: JSON.stringify({ sessionId: "mock-current", cwd: "." }) });
      await openRes.json();
      await fetch("/api/prompt", { method: "POST", headers, body: JSON.stringify({ sessionId: "mock-current", message: promptMessage }) });
    }, message);
  }

  async function switchToOlderAndPromptCurrent(page: import("@playwright/test").Page, message: string) {
    await switchToOlder(page);
    await promptCurrentInBackground(page, message);
  }

  test("running class appears on a background session without opening the drawer", async ({ page }) => {
    // Regression: running state for any pinned session must appear via
    // session_runtime_changed WebSocket events, not just when refreshSessions() fires.
    await seedServerPinned(
      page,
      { id: "mock-current" },
      { id: "mock-older" },
    );

    await page.goto("/");
    await switchToOlder(page);
    const currentTab = page.locator(".sessionBarTab").filter({ hasText: "Current mock session" });
    await seedServerSessionUiState(page, {
      sessionUnreadStates: [{ sessionId: "mock-current", unreadAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });
    await expect(currentTab).toHaveClass(/\bunread\b/);

    await promptCurrentInBackground(page, "slow background task");

    await expect(currentTab).toHaveClass(/\brunning\b/, { timeout: 4000 });
    await expect(currentTab).not.toHaveClass(/\bunread\b/);
    await expect(currentTab).not.toHaveClass(/\brunning\b/, { timeout: 6000 });
    await expect(currentTab).toHaveClass(/\bunread\b/);
  });

  test("background completion recovers unread state when agent_end is missed", async ({ page }) => {
    await seedServerPinned(
      page,
      { id: "mock-current" },
      { id: "mock-older" },
    );

    await page.goto("/");
    const currentTab = page.locator(".sessionBarTab").filter({ hasText: "Current mock session" });

    await switchToOlderAndPromptCurrent(page, "slow missing agent end");

    await expect(currentTab).toHaveClass(/\brunning\b/, { timeout: 4000 });
    await expect(currentTab).not.toHaveClass(/\bunread\b/);
    await expect(currentTab).not.toHaveClass(/\brunning\b/, { timeout: 6000 });
    await expect(currentTab).toHaveClass(/\bunread\b/);
  });
});
