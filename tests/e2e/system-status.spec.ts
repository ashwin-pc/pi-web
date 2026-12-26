import { expect, test, type Page } from "@playwright/test";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";

const item = (page: Page, name: string) => page.locator(`[data-status-item="${name}"]`);

test.beforeEach(async ({ page }) => { await page.request.post("/api/mock/reset"); });

test("System status keeps focus, expansion state, and live status; closing returns to its chip", async ({ page }) => {
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "System");
  const card = page.getByRole("dialog", { name: "System status" });
  await expect(card).toBeVisible();
  await expect(page.locator("#systemStatusTitle")).toBeFocused();
  await expect(card.locator("input,select,textarea,nav")).toHaveCount(0);
  const summary = item(page, "extensions").locator("summary");
  await summary.click();
  await expect(summary).toBeFocused();
  await expect(item(page, "extensions")).toHaveAttribute("open", "");
  await page.locator("#prompt").evaluate((input: HTMLElement) => input.focus());
  expect(await card.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.locator("#systemStatusClose").focus();
  await page.keyboard.press("Tab");
  expect(await card.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(card).not.toBeVisible();
  await expect(page.locator("#sessionDrawerInfoButton")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(item(page, "extensions")).toHaveAttribute("open", "");
});

test("Preferences search restores its field, or its heading when the field disappears", async ({ page }) => {
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  const search = page.locator("#settingsSearchInput");
  const heading = page.locator(page.viewportSize()!.width <= 640 ? "#settingsMobileTitle" : ".settingsDesktopTitle");
  await search.fill("connected devices");
  const result = page.getByRole("button", { name: /Connected devices.*System status/ });
  await result.click();
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  await expect(page.locator("#sessionDrawer")).toBeHidden();
  await result.click();
  await search.evaluate(node => node.remove());
  await page.locator("#systemStatusClose").click();
  await expect(heading).toBeFocused();
  await expect(page.locator("#sessionDrawer")).toBeHidden();
});

test("status restores its actual origin, or the chip if that origin disappears with Preferences closed", async ({ page }) => {
  await page.goto("/");
  await page.locator("#sessionButton").click();
  await page.locator(".sessionDrawerFooter").evaluate(footer => {
    const origin = document.createElement("button");
    origin.id = "statusFocusOrigin";
    origin.textContent = "Open status for focus test";
    origin.addEventListener("click", () => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system" } })));
    footer.append(origin);
  });
  const origin = page.locator("#statusFocusOrigin");
  await origin.click();
  await page.locator("#systemStatusClose").click();
  await expect(origin).toBeFocused();
  await origin.click();
  await origin.evaluate(node => node.remove());
  await page.locator("#systemStatusClose").click();
  await expect(page.locator("#sessionDrawerInfoButton")).toBeFocused();
  await expect(page.locator("#settingsPanel")).toBeHidden();
});

test("the command palette opens System status rather than a Preferences scope", async ({ page }) => {
  await page.goto("/");
  await page.locator("#prompt").focus();
  await page.keyboard.press("Control+K");
  const palette = page.locator(".commandPalette");
  await palette.getByRole("combobox", { name: "Search actions and sessions" }).fill("System status");
  await palette.getByRole("option", { name: /^System status/ }).click();
  await expect(page.locator("#systemStatusCard")).toBeVisible();
  await expect(page.locator("#settingsPanel")).toBeHidden();
  await expect(page.locator("#systemStatusTitle")).toBeFocused();
});

test("runtime fetching follows Server expansion and every real reopen", async ({ page }) => {
  let snapshots = 0;
  await page.route("**/api/system-info", route => { snapshots++; return route.continue(); });
  await page.goto("/");
  await page.locator("#prompt").waitFor();
  expect(snapshots).toBe(0);
  await openSessionDrawerFooterAction(page, "System");
  expect(snapshots).toBe(0);
  await item(page, "server").locator("summary").click();
  await expect.poll(() => snapshots).toBe(1);
  await expect(page.locator("#systemInfoPanel")).toContainText("Host machine");
  await page.locator("#systemStatusClose").click();
  await page.locator("#sessionDrawerInfoButton").click();
  await expect.poll(() => snapshots).toBe(2);
  await item(page, "server").locator("summary").click();
  await expect(item(page, "server")).not.toHaveAttribute("open", "");
  expect(snapshots).toBe(2);
});

test("legacy events and search route to status items while Security stays in Preferences", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system", page: "extension-health" } })));
  await expect(item(page, "extensions")).toHaveAttribute("open", "");
  await page.locator("#systemStatusClose").click();
  await page.evaluate(() => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system", page: "security" } })));
  await expect(page.locator("#settingsPanel")).toHaveAttribute("data-scope", "preferences");
  await expect(page.locator("#securitySettings")).toBeVisible();
  if (page.viewportSize()!.width <= 640) await page.locator("#settingsBackButton").click();
  await page.locator("#settingsSearchInput").fill("sessions");
  await expect(page.locator("#settingsSearchResults")).toContainText("Settings");
  await expect(page.locator("#settingsSearchResults")).toContainText("System status · Not a setting");
  await page.locator("#settingsSearchInput").fill("connected");
  await expect(page.locator("#settingsSearchResults")).toContainText("System status · Not a setting");
  await page.getByRole("button", { name: /Connected devices.*System status/ }).click();
  await expect(item(page, "devices")).toHaveAttribute("open", "");
  await item(page, "devices").getByRole("button", { name: "Preferences › Security" }).click();
  await expect(page.locator("#securitySettings")).toBeVisible();
});

test("extension rows link to exact settings sections without claiming individual health", async ({ page }) => {
  await page.request.post("/api/mock/reset", { data: { settingsSchemas: [
    { id: "demo.tools", title: "Demo tools", schemaVersion: 1, placement: { page: "composer" }, fields: [{ key: "enabled", type: "toggle", label: "Enable tools", default: true }] },
  ] } });
  await page.route("**/api/extensions/status?*", route => route.fulfill({ json: { ok: true, status: { state: "degraded", attempt: 2, extensionCount: 1, errors: [{ path: "/extensions/broken.ts", error: "Load failed" }], runtimeErrors: [{ path: "/extensions/other.ts", event: "session_start", error: "Runtime failed", timestamp: "2026-01-15T12:00:00Z" }], message: "Some extensions failed" } } }));
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "System");
  await item(page, "extensions").locator("summary").click();
  await expect(item(page, "extensions")).toContainText("1 loaded · Degraded");
  await expect(item(page, "extensions")).toContainText("/extensions/broken.ts: Load failed");
  await expect(item(page, "extensions")).toContainText("Runtime failed");
  const link = item(page, "extensions").getByRole("button", { name: "Demo tools › Settings" });
  await expect(link).toBeVisible();
  await link.click();
  const section = page.locator('[data-extension-settings-id="demo.tools"]');
  await expect(section).toBeVisible();
  await expect(section).toHaveClass(/settingsSearchHighlight/);
  await section.locator(".extSettingsSourceTag").click();
  await expect(item(page, "extensions")).toHaveAttribute("open", "");
});

for (const viewport of [{ width: 412, height: 960 }, { width: 750, height: 832 }, { width: 960, height: 412 }]) {
  test(`touch status dismissal follows the finger, snaps back and cancels at ${viewport.width} × ${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await openSessionDrawerFooterAction(page, "System");
    const card = page.locator("#systemStatusCard");
    const header = card.locator(".systemStatusHeader");
    const drag = async (distance: number, cancelled = false) => header.evaluate((node, { distance, cancelled }) => {
      const emit = (type: string, y: number) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: 100, clientY: y }));
      // Synthetic pointers cannot be captured, so isolate only that browser API.
      node.setPointerCapture = () => {};
      emit("pointerdown", 50);
      emit("pointermove", 50 + distance);
      const transform = node.parentElement!.style.transform;
      emit(cancelled ? "pointercancel" : "pointerup", 50 + distance);
      return transform;
    }, { distance, cancelled });
    expect(await drag(30)).toBe("translateY(30px)");
    await expect(card).toBeVisible();
    expect(await drag(100, true)).toBe("translateY(100px)");
    await expect(card).toBeVisible();
    await expect(card).toHaveCSS("transform", "none");
    await item(page, "server").locator("summary").click();
    await expect(page.locator("#systemInfoPanel")).toContainText("Host machine");
    await expect(page.locator("#systemStatusClose")).toBeInViewport();
    expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await drag(100);
    await expect(card).not.toBeVisible();
    await expect(page.locator("#sessionDrawerInfoButton")).toBeFocused();
  });
}
