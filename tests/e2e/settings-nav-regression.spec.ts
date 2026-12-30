import { expect, test } from "@playwright/test";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test("every declared Preferences icon resolves and Security belongs to Preferences", async ({ page }) => {
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  const icons = page.locator("[data-settings-icon]");
  await expect.poll(async () => icons.count()).toBeGreaterThan(0);
  expect(await icons.evaluateAll(elements => elements
    .filter(element => element.querySelectorAll(":scope > svg").length !== 1)
    .map(element => element.getAttribute("data-settings-icon")))).toEqual([]);
  await expect(page.locator("#settingsNavAccess")).toBeVisible();
  await expect(page.locator('[data-settings-scope="system"]')).toHaveCount(0);
});

test("mobile Preferences aligns every chevron", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile");
  await page.goto("/");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await openSessionDrawerFooterAction(page, "Preferences");
    const edges = await page.locator(".settingsNavButton:visible .settingsNavChevron").evaluateAll(elements =>
      elements.map(element => element.getBoundingClientRect().right));
    expect(edges.length).toBeGreaterThan(1);
    expect(Math.max(...edges) - Math.min(...edges)).toBeLessThan(0.5);
    await page.locator("#settingsCloseButton").click();
  }
});

test("standalone controls keep four borders while composer footer keeps its seam", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop");
  await page.route("**/__supervisor/status", route => route.fulfill({ json: { ok: true, childGeneration: 1, childPid: 1234 } }));
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  for (const selector of ["#settingRunNotificationsTestButton", "#settingSaveModelDefaultsButton", "#restartServerButton"]) {
    const target = page.locator(selector);
    if (selector.includes("Notifications")) await page.locator("#settingsNavNotifications").click();
    if (selector.includes("ModelDefaults")) await page.locator("#settingsNavNewSessions").click();
    if (selector.includes("restart")) {
      await page.locator("#settingsCloseButton").click();
      await openSessionDrawerFooterAction(page, "System");
      await page.locator('[data-status-item="server"] > summary').click();
    }
    await expect(target).toBeVisible();
    expect(await target.evaluate(element => {
      const style = getComputedStyle(element);
      return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth];
    })).toEqual(["1px", "1px", "1px", "1px"]);
  }
  await page.locator("#systemStatusClose").click();
  await page.locator("#sessionCloseButton").click();
  await page.locator("#prompt").focus();
  expect(await page.locator("#modelSettingsButton").evaluate(element => getComputedStyle(element).borderTopWidth)).toBe("0px");
  expect(await page.locator("#primaryButton").evaluate(element => getComputedStyle(element).borderTopWidth)).toBe("0px");
  await page.locator("#modelSettingsButton").click();
  expect(await page.locator("#modelSelect").evaluate(element => getComputedStyle(element).borderTopWidth)).toBe("1px");
});
