import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

const since = "2026-01-01T00:00:00.000Z";
const research = { id: "lane-11111111-1111-4111-8111-111111111111", name: "Research" };
const builtins = [{ id: "pinned", name: "Pinned" }, { id: "parked", name: "Parked" }, { id: "bookmarks", name: "Bookmarks" }];
const lanes = [
  ...["mock-current", "window-third", "window-fourth"].map(sessionId => ({ sessionId, lane: "pinned", since })),
  { sessionId: "bookmark-one", lane: "bookmarks", since },
  ...["mock-older", "research-two"].map(sessionId => ({ sessionId, lane: research.id, since })),
];
type Entry = { sessionId: string; lane: string };
const entries = async (page: Page) => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.lanes as Entry[];
const laneOf = async (page: Page, sessionId: string) => (await entries(page)).find(entry => entry.sessionId === sessionId)?.lane;
const launcher = (page: Page) => page.locator(".sessionOverviewButton");
const card = (page: Page, id: string) => page.locator(`.sessionLaneDrawerCard[data-session-id="${id}"]`);
const column = (page: Page, lane: string) => page.locator(`.sessionLaneDrawerSection[data-lane="${lane}"]`);
async function openOverview(page: Page) {
  await page.getByRole("button", { name: /^Session overview — / }).click();
  await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
}
async function drag(page: Page, context: BrowserContext, input: "mouse" | "touch", from: { x: number; y: number }, to: { x: number; y: number }) {
  if (input === "mouse") { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 10 }); await page.mouse.up(); return; }
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...from, id: 1 }] }); await page.waitForTimeout(350);
  for (let step = 1; step <= 10; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (to.x - from.x) * step / 10, y: from.y + (to.y - from.y) * step / 10, id: 1 }] }); await page.waitForTimeout(20); }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await cdp.detach();
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { laneSchemaVersion: 4, laneDefinitions: [...builtins, research], lanes });
  await page.goto("/");
  await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-current"]')).toBeVisible();
});

test("the window strip sits on the session bar and selects which window that bar shows", async ({ page }) => {
  await openOverview(page);
  const strip = page.locator(".sessionOverviewWindows"); const bar = page.locator("#sessionBar");
  const stripBox = (await strip.boundingBox())!; const barBox = (await bar.boundingBox())!;
  expect(Math.abs(stripBox.y + stripBox.height - barBox.y)).toBeLessThanOrEqual(1);
  expect(stripBox.y).toBeGreaterThan((await page.locator(".sessionLaneDrawerBody").boundingBox())!.y);
  await expect(page.getByRole("tab", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".sessionBarTab.laned")).toHaveCount(3);

  const opens: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/sessions/open")) opens.push(request.url()); });
  await page.getByRole("tab", { name: "Research", exact: true }).click();
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Research");
  await expect(page.locator(".sessionBarTab.laned")).toHaveCount(2);
  await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-older"]')).toBeVisible();
  await expect(card(page, "mock-current")).toBeHidden();
  // Choosing a window changes what is shown, never which conversation is open.
  expect(opens).toEqual([]);

  // Closing returns to the conversation that was open, and keeps the window that was chosen.
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Research");
  await expect(page.locator('.sessionBarTab.temporary.active[data-session-id="mock-current"]')).toBeVisible();
  await expect(page.locator(".sessionBarTab.laned")).toHaveCount(2);
  // The strip follows the window in front even when it was changed outside the overview.
  await page.locator('.sessionBarTab.laned[data-session-id="window-third"]').waitFor({ state: "detached" });
  await page.reload();
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Research");
  await page.locator('.sessionBarTab.laned[data-session-id="mock-older"] .sessionBarTabOpen').click();
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  await openOverview(page);
  await expect(page.getByRole("tab", { name: "Research", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("a new window takes one click and tabs look the same in every window", async ({ page }) => {
  await openOverview(page);
  const pinnedTab = page.locator('.sessionBarTab.laned[data-session-id="window-third"]');
  const look = (tab: typeof pinnedTab) => tab.evaluate(element => { const style = getComputedStyle(element); return { opacity: style.opacity, filter: style.filter, color: style.color }; });
  const pinnedLook = await look(pinnedTab);
  await page.getByRole("tab", { name: "Research", exact: true }).click();
  await page.mouse.move(0, 0);
  expect(await look(page.locator('.sessionBarTab.laned[data-session-id="research-two"]'))).toEqual(pinnedLook);

  const create = page.getByRole("button", { name: "New window", exact: true });
  await create.click();
  await expect(page.locator(".sessionNoteEditorBackdrop")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Window 2", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Window 2");
  await expect(page.locator(".sessionBarTab.laned")).toHaveCount(0);
  await create.click();
  await expect(page.getByRole("tab", { name: "Window 3", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.laneDefinitions.map((lane: { name: string }) => lane.name))
    .toEqual(["Pinned", "Parked", "Bookmarks", "Research", "Window 2", "Window 3"]);
  // Naming stays optional and in place: double-click the tab.
  await page.getByRole("tab", { name: "Window 3", exact: true }).dblclick();
  await page.getByRole("textbox", { name: "Rename window" }).fill("Launch"); await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Launch", exact: true })).toHaveAttribute("aria-selected", "true");
});

for (const input of ["mouse", "touch"] as const) test(`board shows every window as a column and moves sessions between them by ${input}`, async ({ page, context }) => {
  await openOverview(page);
  await page.getByRole("button", { name: "Board", exact: true }).click();
  const drawer = page.locator(".sessionLaneDrawer");
  await expect(drawer).toHaveAttribute("data-board", "true");
  for (const lane of ["pinned", "parked", "bookmarks", research.id]) await expect(column(page, lane)).toBeAttached();
  // The board is for arranging, so read sessions are listed without touching "Show read".
  await expect(column(page, "pinned").locator(".sessionLaneDrawerCard:not([hidden])")).toHaveCount(3);
  await expect(column(page, research.id).locator(".sessionLaneDrawerCard:not([hidden])")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Show read", exact: true, includeHidden: true })).toBeHidden();

  // Drop the open session on the next column: it moves, and the window in front does not.
  const handle = (await card(page, "mock-current").locator(".sessionLaneDragHandle").boundingBox())!;
  const target = (await column(page, "parked").boundingBox())!; const width = page.viewportSize()!.width;
  await drag(page, context, input, { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, { x: Math.min(target.x + target.width / 2, target.x + 24, width - 30), y: target.y + 80 });
  await expect.poll(() => laneOf(page, "mock-current")).toBe("parked");
  // Arranging is not interrupted: no note editor and no receipt. A note is added from the row's actions menu.
  await expect(page.locator(".sessionNoteEditorBackdrop")).toHaveCount(0);
  await expect(page.locator(".sessionOverviewNotice")).not.toContainText("Moved");
  await card(page, "mock-current").locator(".sessionLaneDrawerActions").click();
  await expect(page.locator(".sessionInspectorNote")).toBeVisible();
  await page.keyboard.press("Escape"); await expect(page.locator(".sessionInspectorBackdrop")).toHaveCount(0);
  await expect(column(page, "parked").locator('[data-session-id="mock-current"]')).toHaveCount(1);
  await expect(page.getByRole("tab", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Pinned");

  // Arrow keys on the handle do the same without a pointer.
  const keyboardHandle = card(page, "bookmark-one").locator(".sessionLaneDragHandle");
  await keyboardHandle.focus(); await page.keyboard.press("ArrowRight");
  await expect.poll(() => laneOf(page, "bookmark-one")).toBe(research.id);
  await expect(keyboardHandle).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => laneOf(page, "bookmark-one")).toBe("bookmarks");

  // A session can also be dropped on a window tab, which is always on screen.
  await card(page, "window-third").scrollIntoViewIfNeeded();
  const from = (await card(page, "window-third").locator(".sessionLaneDragHandle").boundingBox())!;
  const tab = page.getByRole("tab", { name: "Bookmarks", exact: true }); await tab.scrollIntoViewIfNeeded(); const tabBox = (await tab.boundingBox())!;
  await drag(page, context, input, { x: from.x + from.width / 2, y: from.y + from.height / 2 }, { x: tabBox.x + tabBox.width / 2, y: tabBox.y + tabBox.height / 2 });
  await expect.poll(() => laneOf(page, "window-third")).toBe("bookmarks");

  await page.getByRole("button", { name: "Add a window to the board", exact: true }).click();
  await expect(column(page, research.id)).toBeAttached();
  await expect(page.locator(".sessionLaneDrawerSection")).toHaveCount(5);
  await page.reload();
  await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-board", "true");
  await expect(page.locator(".sessionLaneDrawerSection:not([hidden])")).toHaveCount(5);
});

test("holding a dragged session at the board's edge scrolls to windows that are off screen", async ({ page, context }) => {
  test.skip(page.viewportSize()!.width > 500, "Only a narrow screen has columns off screen with this fixture");
  await openOverview(page);
  await page.getByRole("button", { name: "Board", exact: true }).click();
  const body = page.locator(".sessionLaneDrawerBody");
  const handle = (await card(page, "window-fourth").locator(".sessionLaneDragHandle").boundingBox())!;
  const from = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }; const edge = { x: page.viewportSize()!.width - 12, y: from.y + 60 };
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...from, id: 1 }] }); await page.waitForTimeout(350);
  for (let step = 1; step <= 8; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (edge.x - from.x) * step / 8, y: from.y + (edge.y - from.y) * step / 8, id: 1 }] }); await page.waitForTimeout(20); }
  // The finger now rests at the edge. The board keeps scrolling until its last column is in reach.
  await expect.poll(() => body.evaluate(element => element.scrollLeft + element.clientWidth >= element.scrollWidth - 1)).toBe(true);
  await expect(page.locator(".sessionLaneDrawerSection.drop-target")).toHaveAttribute("data-lane", research.id);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await cdp.detach();
  await expect.poll(() => laneOf(page, "window-fourth")).toBe(research.id);
});

test("a sideways swipe on Cards or List turns to the neighbouring window without opening anything", async ({ page, context }) => {
  await openOverview(page);
  await page.getByRole("button", { name: "List", exact: true }).click();
  const opens: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/sessions/open")) opens.push(request.url()); });
  const cdp = await context.newCDPSession(page);
  const box = (await page.locator(".sessionLaneDrawerBody").boundingBox())!; const y = box.y + Math.min(120, box.height / 2);
  async function swipe(fromX: number, toX: number) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: fromX, y, id: 1 }] });
    for (let step = 1; step <= 8; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: fromX + (toX - fromX) * step / 8, y, id: 1 }] }); await page.waitForTimeout(16); }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  const middle = box.x + box.width / 2;
  await swipe(middle + 90, middle - 90);
  await expect(page.getByRole("tab", { name: "Parked", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Parked");
  // A short movement is not a swipe, and Pinned has no window before it.
  await swipe(middle, middle + 20);
  await expect(page.getByRole("tab", { name: "Parked", exact: true })).toHaveAttribute("aria-selected", "true");
  await swipe(middle - 90, middle + 90);
  await expect(page.getByRole("tab", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true");
  await swipe(middle - 90, middle + 90);
  await expect(page.getByRole("tab", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
  expect(opens).toEqual([]);
  await cdp.detach();
});

test("the session inspector names custom windows and a window name is a one-line field", async ({ page }) => {
  await page.locator('.sessionBarTab[data-session-id="mock-current"]').click({ button: "right" });
  const move = page.getByRole("button", { name: "Move to Research", exact: true });
  await expect(move).toContainText("Research");
  await expect(page.locator(".sessionInspectorRow").first()).toContainText("Window");
  await move.click();
  await expect.poll(() => laneOf(page, "mock-current")).toBe(research.id);
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Pinned");
  await openOverview(page);
  await page.getByRole("tab", { name: "Research", exact: true }).dblclick();
  const name = page.getByRole("textbox", { name: "Rename window" });
  await expect(name).toHaveJSProperty("tagName", "INPUT"); await expect(name).toHaveValue("Research");
  await name.fill("Reading"); await name.press("Enter");
  await expect(page.getByRole("tab", { name: "Reading", exact: true })).toBeVisible();
});

test("overview rows mark unread with the tab bar's amber dot and never spell out a state", async ({ page }) => {
  // A bucket colours the row. The unread dot stays amber on it, in the overview and in the tab bar.
  await seedSessionUiState(page, { sessionMarkers: [{ sessionId: "mock-older", color: "blue", updatedAt: since }] });
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-older" } });
  await page.reload();
  await openOverview(page);
  const amber = await page.evaluate(() => { const probe = document.createElement("i"); probe.style.color = "var(--accent)"; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; });
  for (const mode of ["Board", "List", "Cards"]) {
    await page.getByRole("button", { name: mode, exact: true }).click();
    if (mode !== "Board") await page.getByRole("tab", { name: "Research", exact: true }).click();
    const unread = card(page, "mock-older").locator(".sessionLaneDrawerStatus");
    await expect(card(page, "mock-older")).toHaveClass(/marker-blue/);
    await expect(unread).toBeVisible(); await expect(unread).toHaveCSS("font-size", "0px"); await expect(unread).toHaveCSS("border-radius", "999px");
    await expect(unread).toHaveCSS("background-color", amber);
    if (mode !== "Board") await expect(page.locator('.sessionBarTab.marked[data-session-id="mock-older"] .sessionBarUnreadDot')).toHaveCSS("background-color", amber);
    expect((await unread.boundingBox())!).toMatchObject({ width: 7, height: 7 });
    // The word remains only as the dot's accessible name.
    await expect(unread).toHaveAttribute("aria-label", "Unread");
  }
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(card(page, "window-third")).toBeVisible();
  await expect(card(page, "window-third").locator(".sessionLaneDrawerStatus")).toBeHidden();
  // Running is the same effect the tab shows, with no word beside it.
  await page.request.post("/api/mock/event", { data: { type: "session_runtime_changed", sessionId: "mock-current", runtime: { loaded: true, isRunning: true, isStreaming: true, isRetrying: false, isCompacting: false, pendingMessageCount: 0 } } });
  const running = card(page, "mock-current");
  await expect(running).toHaveClass(/\brunning\b/); await expect(running.locator(".sessionBarTabSpark")).toHaveCount(12);
  await expect(running.locator(".sessionLaneDrawerStatus")).toBeHidden();
  await expect(running.locator(".sessionLaneDrawerItem")).toHaveAttribute("aria-description", /Running/);
});

test("a row with a note shows a note icon beside its title that reveals the note on hover, click or tap", async ({ page, context }) => {
  const note = "Waiting on pricing from Dana.\nSend to legal once the numbers land.";
  await seedSessionUiState(page, { sessionNotes: [{ sessionId: "mock-current", note, updatedAt: since }, { sessionId: "mock-older", note: "Batch 3 is missing.", updatedAt: since }, { sessionId: "window-fourth", note: "Short.", updatedAt: since }] });
  await page.reload();
  await openOverview(page);
  const opens: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/sessions/open")) opens.push(request.url()); });
  const icon = (id: string) => card(page, id).locator(".sessionLaneDrawerNoteIcon");
  const popover = page.locator(".sessionOverviewNote");
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(icon("mock-current")).toBeVisible(); await expect(icon("mock-older")).toBeVisible();
  await expect(icon("window-third")).toBeHidden();
  await expect(card(page, "mock-current").locator(".sessionLaneDrawerItem")).toHaveAttribute("aria-description", /Note: Waiting on pricing from Dana\./);
  for (const mode of ["Board", "List", "Cards"]) {
    await page.getByRole("button", { name: mode, exact: true }).click();
    // The icon follows the title directly, not the row's right edge.
    const title = (await card(page, "mock-current").locator(".sessionLaneDrawerItemTitle").boundingBox())!; const box = (await icon("mock-current").boundingBox())!;
    expect(box.x - (title.x + title.width)).toBeGreaterThanOrEqual(0); expect(box.x - (title.x + title.width)).toBeLessThanOrEqual(12);
    // Mouse: resting on the icon shows the note, leaving hides it, and nothing moves or opens.
    const height = (await card(page, "mock-current").boundingBox())!.height;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(popover).toBeVisible(); await expect(popover).toContainText("Waiting on pricing from Dana."); await expect(popover).toContainText("Send to legal once the numbers land.");
    expect((await card(page, "mock-current").boundingBox())!.height).toBe(height);
    await page.mouse.move(2, 2);
    await expect(popover).toBeHidden();
    // Click: the note stays until Escape, which closes the note and not the overview.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.move(2, 2);
    await expect(popover).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  }
  // A press elsewhere dismisses a kept-open note and does nothing else, so it cannot open a session by accident.
  // The note belongs to the last row of its window, so it opens below every row that could be pressed.
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await icon("window-fourth").click();
  await expect(popover).toBeVisible(); await expect(popover).toContainText("Short.");
  await card(page, "window-third").locator(".sessionLaneDrawerItemTitle").click();
  await expect(popover).toBeHidden(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  // Touch: a tap toggles it.
  const cdp = await context.newCDPSession(page);
  const tap = async (x: number, y: number) => { await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] }); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); };
  const target = (await icon("mock-current").boundingBox())!;
  await tap(target.x + target.width / 2, target.y + target.height / 2);
  await expect(popover).toBeVisible(); await expect(popover).toContainText("Waiting on pricing");
  await tap(target.x + target.width / 2, target.y + target.height / 2);
  await expect(popover).toBeHidden();
  await cdp.detach();
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  expect(opens).toEqual([]);
});

test("moving the open session to another window leaves the window in front alone", async ({ page }) => {
  await page.locator("#prompt").focus();
  await page.keyboard.press("Control+Shift+B");
  await expect.poll(() => laneOf(page, "mock-current")).toBe("bookmarks");
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Pinned");
  await expect(page.locator('.sessionBarTab.temporary[data-session-id="mock-current"]')).toBeVisible();
  await expect(page.locator(".sessionBarTab.laned")).toHaveCount(2);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-lane-focus") || "{}").lane)).toBe("pinned");
});

test("a new session joins the window in front instead of pulling the user to Pinned", async ({ page }) => {
  const original = (await (await page.request.get("/api/settings")).json()).settings.defaults.pinNewSessions as boolean;
  await page.request.patch("/api/settings", { data: { defaults: { pinNewSessions: true } } });
  try {
    await page.reload();
    await openOverview(page);
    await page.getByRole("tab", { name: "Research", exact: true }).click();
    await page.locator('.sessionBarTab.laned[data-session-id="mock-older"] .sessionBarTabOpen').click();
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    const created = page.waitForResponse(response => response.url().endsWith("/api/sessions/new") && response.ok());
    await page.locator("#prompt").focus(); await page.keyboard.press("Control+Shift+O");
    const { sessionId } = await (await created).json() as { sessionId: string };
    await expect.poll(() => laneOf(page, sessionId)).toBe(research.id);
    await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Research");
    await expect(page.locator(`.sessionBarTab.laned.active[data-session-id="${sessionId}"]`)).toBeVisible();
    await expect(page.locator(".sessionBarTab.laned")).toHaveCount(3);
    expect((await entries(page)).filter(entry => entry.lane === "pinned").map(entry => entry.sessionId)).toEqual(["mock-current", "window-third", "window-fourth"]);
  } finally { await page.request.patch("/api/settings", { data: { defaults: { pinNewSessions: original } } }); }
});
