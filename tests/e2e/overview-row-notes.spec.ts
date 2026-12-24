import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

const since = "2026-01-01T00:00:00.000Z";
const research = { id: "lane-11111111-1111-4111-8111-111111111111", name: "Research" };
const builtins = [{ id: "pinned", name: "Pinned" }, { id: "parked", name: "Parked" }, { id: "bookmarks", name: "Bookmarks" }];
const lanes = [
  ...["mock-current", "window-third", "window-fourth"].map(sessionId => ({ sessionId, lane: "pinned", since })),
  { sessionId: "bookmark-one", lane: "bookmarks", since },
  ...["mock-older", "research-two"].map(sessionId => ({ sessionId, lane: research.id, since })),
];
const card = (page: Page, id: string) => page.locator(`.sessionLaneDrawerCard[data-session-id="${id}"]`);
async function openOverview(page: Page) {
  await page.getByRole("button", { name: /^Session overview — / }).click();
  await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { laneSchemaVersion: 4, laneDefinitions: [...builtins, research], lanes });
  await page.goto("/");
  await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-current"]')).toBeVisible();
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
  // The press may land on the row's title and be released on the row's padding: still one click, still swallowed.
  await icon("window-fourth").click();
  await expect(popover).toBeVisible();
  const pressed = (await card(page, "window-third").locator(".sessionLaneDrawerItemTitle").boundingBox())!; const whole = (await card(page, "window-third").boundingBox())!;
  await page.mouse.move(pressed.x + 4, pressed.y + pressed.height / 2); await page.mouse.down();
  await page.mouse.move(whole.x + whole.width - 60, whole.y + whole.height - 3); await page.mouse.up();
  await expect(popover).toBeHidden(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  // A slow press is still the dismissing press.
  await icon("window-fourth").click();
  await expect(popover).toBeVisible();
  await page.mouse.move(pressed.x + 4, pressed.y + pressed.height / 2); await page.mouse.down();
  await page.waitForTimeout(900); await page.mouse.up();
  await expect(popover).toBeHidden(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  // Where a long press is the gesture for a row's actions menu, that menu opens instead; it is not a session.
  if (await page.locator(".sessionInspectorBackdrop").count()) { await page.keyboard.press("Escape"); await expect(page.locator(".sessionInspectorBackdrop")).toHaveCount(0); }
  // A note edited elsewhere while it is showing is updated in place.
  await icon("window-fourth").click();
  await expect(popover).toContainText("Short.");
  await seedSessionUiState(page, { sessionNotes: [{ sessionId: "mock-current", note, updatedAt: since }, { sessionId: "mock-older", note: "Batch 3 is missing.", updatedAt: since }, { sessionId: "window-fourth", note: "Longer now.", updatedAt: since }] });
  await expect(popover).toContainText("Longer now."); await expect(popover).toBeVisible();
  await page.keyboard.press("Escape");
  // Only the click of the dismissing press is swallowed. A press that never becomes a click, such as the
  // start of a scroll, must not make the next deliberate click on something else do nothing.
  await icon("window-fourth").click();
  await expect(popover).toBeVisible();
  const row = (await card(page, "window-third").locator(".sessionLaneDrawerItemTitle").boundingBox())!;
  await page.mouse.move(row.x + 4, row.y + row.height / 2); await page.mouse.down();
  await expect(popover).toBeHidden();
  const tab = page.getByRole("tab", { name: "Bookmarks", exact: true }); await tab.scrollIntoViewIfNeeded();
  const tabBox = (await tab.boundingBox())!;
  await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2); await page.mouse.up();
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Pinned", exact: true }).click();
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
