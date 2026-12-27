import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

// The session list replaces its elements whenever it is drawn again, and it is drawn again for reasons the
// user did not cause. Keyboard focus has to survive that.

const row = (page: Page, name: string) => page.locator(".sessionItem").filter({ hasText: name });
const runtime = (isRunning: boolean) => ({ loaded: true, isRunning, isStreaming: isRunning, isRetrying: false, isCompacting: false, pendingMessageCount: 0 });

async function openDrawer(page: Page) {
  await page.request.post("/api/mock/reset");
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  await page.locator("#sessionButton").click();
  await expect(row(page, "Older mock session")).toBeVisible();
}

/** Mark the element, so the test can tell a redraw happened: the list makes new elements, and they are unmarked. */
const mark = (page: Page, selector: string) => page.locator(selector).first().evaluate(element => { (element as HTMLElement).dataset.before = "1"; });

test("a row's control keeps keyboard focus when another session's state redraws the list", async ({ page }) => {
  await openDrawer(page);
  const actions = row(page, "Older mock session").locator(".sessionItemActionsBtn");
  await actions.focus();
  await expect(actions).toBeFocused();

  // A different session starts running: only its own row is replaced.
  await mark(page, ".sessionItem[data-session-id='mock-older']");
  await page.request.post("/api/mock/event", { data: { type: "session_runtime_changed", sessionId: "mock-current", runtime: runtime(true) } });
  await expect(row(page, "Current mock session").locator(".sessionSpinner")).toBeVisible();
  await expect(actions).toBeFocused();

  // The focused row's own session starts running: the focused row itself is replaced.
  await page.request.post("/api/mock/event", { data: { type: "session_runtime_changed", sessionId: "mock-older", runtime: runtime(true) } });
  await expect(page.locator(".sessionItem[data-session-id='mock-older'][data-before]")).toHaveCount(0);
  await expect(row(page, "Older mock session").locator(".sessionSpinner")).toBeVisible();
  await expect(actions).toBeFocused();

  // A note written in another tab redraws the whole list.
  await mark(page, ".sessionFolderGroup");
  await seedSessionUiState(page, { sessionNotes: [{ sessionId: "mock-current", note: "Written in another tab", updatedAt: "2026-01-01T00:00:00.000Z" }] });
  await expect(row(page, "Current mock session").locator(".sessionLaneNote")).toHaveText("Written in another tab");
  await expect(page.locator(".sessionFolderGroup[data-before]")).toHaveCount(0);
  await expect(actions).toBeFocused();
  // It is the keyboard's focus that is kept: the next key goes to the same control.
  await page.keyboard.press("Enter");
  await expect(page.locator(".sessionActionsMenu")).toBeVisible();
});

test("collapsing and expanding a folder from the keyboard keeps focus on the folder", async ({ page }) => {
  await openDrawer(page);
  const toggle = page.locator(".sessionFolderToggle").first();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(row(page, "Older mock session")).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row(page, "Older mock session")).toBeVisible();
  await expect(toggle).toBeFocused();
});

test("focus that was moved somewhere else on purpose is left alone", async ({ page }) => {
  await openDrawer(page);
  await row(page, "Older mock session").locator(".sessionItemActionsBtn").focus();
  const search = page.locator(".sessionDrawerSearch");
  await search.focus();
  await page.request.post("/api/mock/event", { data: { type: "session_runtime_changed", sessionId: "mock-older", runtime: runtime(true) } });
  await expect(row(page, "Older mock session").locator(".sessionSpinner")).toBeVisible();
  await expect(search).toBeFocused();
});
