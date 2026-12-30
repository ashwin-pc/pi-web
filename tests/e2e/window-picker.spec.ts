import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

const since = "2026-01-01T00:00:00.000Z";
const starters = [{ id: "pinned", name: "Pinned" }, { id: "parked", name: "Parked" }, { id: "bookmarks", name: "Bookmarks" }];
const added = ["Research", "Release 2.0", "Code review", "Reading list", "On call", "Ideas", "Customer escalations and follow-ups", "Archive", "Favourites"]
  .map((name, index) => ({ id: `lane-${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`, name }));
const twelve = [...starters, ...added];
const idOf = (name: string) => twelve.find(window => window.name === name)!.id;
const lanes = [
  ...["mock-current", "window-second"].map(sessionId => ({ sessionId, lane: "pinned", since })),
  { sessionId: "mock-older", lane: "parked", since },
  { sessionId: "research-one", lane: idOf("Research"), since },
];
const laneOf = async (page: Page, sessionId: string) => ((await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.lanes as { sessionId: string; lane: string }[]).find(entry => entry.sessionId === sessionId)?.lane;
const launcher = (page: Page) => page.locator(".sessionOverviewButton");
const picker = (page: Page) => page.locator(".windowPicker");
async function start(page: Page, laneDefinitions = twelve) {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { laneSchemaVersion: 5, laneDefinitions, lanes: lanes.filter(entry => laneDefinitions.some(window => window.id === entry.lane)) });
  await page.goto("/");
  await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-current"]')).toBeVisible();
}
async function openOverview(page: Page) {
  await launcher(page).click();
  await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
}

test("with twelve windows, the inspector moves a session through one list that can be narrowed", async ({ page }) => {
  await start(page);
  await page.locator('.sessionBarTab[data-session-id="mock-current"]').click({ button: "right" });
  const inspector = page.locator(".sessionInspector");
  // One control names the session's window; it does not grow with the number of windows.
  await expect(inspector.getByRole("button", { name: /^Window: / })).toHaveCount(1);
  await expect(inspector.getByRole("button", { name: /^Move to / })).toHaveCount(0);
  const heightBefore = (await inspector.boundingBox())!.height;
  await inspector.getByRole("button", { name: "Window: Pinned", exact: true }).click();
  await expect(page.getByRole("listbox", { name: "Move to window" })).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(12);
  await expect(page.getByRole("option", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true");
  expect((await inspector.boundingBox())!.height).toBe(heightBefore);
  // The list stays on the screen and scrolls inside itself.
  const box = (await picker(page).boundingBox())!, view = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width); expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  await page.getByRole("option", { name: "Favourites", exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("option", { name: "Favourites", exact: true })).toBeVisible();

  // Typing narrows the list; Enter takes the first match.
  const find = page.getByRole("searchbox", { name: "Find a window" });
  await find.fill("zzz");
  await expect(page.getByRole("option")).toHaveCount(0); await expect(picker(page)).toContainText("No window matches");
  await find.fill("re");
  await expect(page.locator(".windowPickerOption:visible .windowPickerName")).toHaveText(["Research", "Release 2.0", "Code review", "Reading list"]);
  // Arrow keys walk the matches, and from the first one go back to the field.
  await find.press("ArrowDown"); await expect(page.getByRole("option", { name: "Research", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown"); await expect(page.getByRole("option", { name: "Release 2.0", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowUp"); await page.keyboard.press("ArrowUp"); await expect(find).toBeFocused();
  // Escape closes the list only; the inspector stays.
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0); await expect(inspector).toBeVisible();
  await expect(inspector.getByRole("button", { name: "Window: Pinned", exact: true })).toBeFocused();

  await inspector.getByRole("button", { name: "Window: Pinned", exact: true }).click();
  await page.getByRole("searchbox", { name: "Find a window" }).fill("escal"); await page.keyboard.press("Enter");
  await expect.poll(() => laneOf(page, "mock-current")).toBe(idOf("Customer escalations and follow-ups"));
  await expect(picker(page)).toHaveCount(0); await expect(inspector).toHaveCount(0);
  // Moving a session never changes the window in front.
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Pinned");
});

test("pressing the control that opened the list again closes it", async ({ page }) => {
  await start(page);
  await page.locator('.sessionBarTab[data-session-id="mock-current"]').click({ button: "right" });
  const control = page.locator(".sessionInspector").getByRole("button", { name: "Window: Pinned", exact: true });
  await control.click(); await expect(picker(page)).toBeVisible();
  await control.click(); await expect(picker(page)).toHaveCount(0);
  await control.click(); await expect(picker(page)).toBeVisible();
  // A press outside the list closes it and leaves the inspector open.
  await page.locator(".sessionInspectorRow > span", { hasText: "Bucket" }).click();
  await expect(picker(page)).toHaveCount(0); await expect(page.locator(".sessionInspector")).toBeVisible();
});

test("Recents has one Move entry and one Window filter entry however many windows there are", async ({ page }) => {
  await start(page);
  await page.locator("#sessionButton").click();
  const older = page.locator(".sessionItem").filter({ hasText: "Older mock session" });
  await older.locator(".sessionItemActionsBtn").click();
  await expect(page.locator(".sessionActionsMenuItem").filter({ hasText: /^Move to/ })).toHaveText(["Move to window…"]);
  await page.locator(".sessionActionsMenuItem", { hasText: "Move to window" }).click();
  await expect(page.locator(".sessionActionsMenu")).toHaveCount(0);
  await expect(page.getByRole("option")).toHaveCount(12);
  await expect(page.getByRole("option", { name: "Parked", exact: true })).toHaveAttribute("aria-selected", "true");
  const box = (await picker(page).boundingBox())!, view = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(view.width); expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  await page.getByRole("option", { name: "On call", exact: true }).click();
  await expect.poll(() => laneOf(page, "mock-older")).toBe(idOf("On call"));
  await expect(older.locator(".sessionItemWindowIcon")).toHaveAttribute("title", "In On call");
  // The keyboard keeps its place: focus is on the moved row's actions button in the list drawn after the move.
  await expect(older.locator(".sessionItemActionsBtn")).toBeFocused();

  await page.locator(".sessionColorFilterButton").click();
  await expect(page.locator(".sessionColorFilterMenuItem.lane")).toHaveCount(1);
  await page.getByRole("menuitem", { name: "Window: All windows", exact: true }).click();
  await expect(page.getByRole("option")).toHaveCount(13);
  await page.getByRole("option", { name: "On call", exact: true }).click();
  await expect(page.locator(".sessionItem")).toHaveCount(1); await expect(older).toBeVisible();
  await page.locator(".sessionColorFilterButton").click();
  await expect(page.getByRole("menuitem", { name: "Window: On call", exact: true })).toBeVisible();
});

for (const focusElsewhere of [false, true]) test(`Recents preserves actions focus through delayed move confirmation (focus elsewhere=${focusElsewhere})`, async ({ page }) => {
  await start(page); await page.locator("#sessionButton").click();
  const older = page.locator('.sessionItem[data-session-id="mock-older"]');
  await older.locator(".sessionItemActionsBtn").click();
  await page.locator(".sessionActionsMenuItem", { hasText: "Move to window" }).click();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let entered = false;
  await page.route("**/api/session-ui-state", async route => {
    if (route.request().method() === "PATCH" && route.request().postDataJSON()?.lanes) { entered = true; await gate; }
    await route.continue();
  });
  await page.getByRole("option", { name: "On call", exact: true }).click();
  await expect.poll(() => entered).toBe(true);
  await expect(older.locator(".sessionItemActionsBtn")).toBeFocused();
  const beforeConfirmation = await older.locator(".sessionItemActionsBtn").elementHandle();
  if (focusElsewhere) await page.getByRole("searchbox", { name: "Search sessions", exact: true }).focus();
  release();
  await expect.poll(() => laneOf(page, "mock-older")).toBe(idOf("On call"));
  // Observe the actual authoritative redraw, not merely the optimistic marker.
  await expect.poll(() => beforeConfirmation!.evaluate(element => element.isConnected)).toBe(false);
  await expect(focusElsewhere ? page.getByRole("searchbox", { name: "Search sessions", exact: true }) : older.locator(".sessionItemActionsBtn")).toBeFocused();
});

test("a move from an overview row's inspector hands focus back to the overview", async ({ page }) => {
  await start(page);
  await openOverview(page);
  await page.getByRole("button", { name: "Board", exact: true }).click();
  const actions = page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerActions');
  await actions.focus(); await page.keyboard.press("Enter");
  await page.locator(".sessionInspector").getByRole("button", { name: "Window: Parked", exact: true }).click();
  await page.getByRole("option", { name: "Research", exact: true }).click();
  await expect.poll(() => laneOf(page, "mock-older")).toBe(idOf("Research"));
  await expect(page.locator(".sessionInspector")).toHaveCount(0);
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest(".sessionLaneDrawer")))).toBe(true);
});

test("the overview's window strip offers a list of all windows only when they do not fit", async ({ page }) => {
  await start(page);
  await openOverview(page);
  const all = page.getByRole("button", { name: "All windows", exact: true });
  await expect(all).toBeVisible();
  // New window stays in reach beside it.
  await expect(page.getByRole("button", { name: "New window", exact: true })).toBeVisible();
  await all.click();
  await expect(page.getByRole("listbox", { name: "Go to window" })).toBeVisible();
  await expect(page.getByRole("option", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("option", { name: "Favourites", exact: true }).click();
  const tab = page.getByRole("tab", { name: "Favourites", exact: true });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  // The chosen window's tab is brought into the strip's visible part.
  const strip = (await page.locator(".sessionOverviewTabs").boundingBox())!, tabBox = (await tab.boundingBox())!;
  expect(tabBox.x).toBeGreaterThanOrEqual(strip.x - 1); expect(tabBox.x + tabBox.width).toBeLessThanOrEqual(strip.x + strip.width + 1);
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Favourites");
});

test("with a few windows there is no field to narrow them and no list control on a strip that fits", async ({ page }) => {
  await start(page, starters);
  await page.locator('.sessionBarTab[data-session-id="mock-current"]').click({ button: "right" });
  await page.locator(".sessionInspector").getByRole("button", { name: "Window: Pinned", exact: true }).click();
  await expect(page.locator(".windowPickerName")).toHaveText(["Pinned", "Parked", "Bookmarks"]);
  await expect(page.getByRole("searchbox", { name: "Find a window" })).toHaveCount(0);
  // Without a field, the window the session is in has the focus and the arrows wrap around.
  await expect(page.getByRole("option", { name: "Pinned", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowUp"); await expect(page.getByRole("option", { name: "Bookmarks", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => laneOf(page, "mock-current")).toBe("bookmarks");
  await openOverview(page);
  await expect(page.getByRole("tab")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "All windows", exact: true })).toBeHidden();
});
