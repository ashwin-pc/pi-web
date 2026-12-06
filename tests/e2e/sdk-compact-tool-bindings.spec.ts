import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

test("base-00d4064bc7e1 pi-web:1443-1473 compact density keeps tool calls to one row until expanded", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.prepareCompactTool(app, page);
  const settingsLoaded = page.waitForResponse((response) => response.url().includes("/api/settings") && response.ok());
  await page.goto(fixture.url);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await settingsLoaded;
  await page.evaluate(() => { document.documentElement.dataset.density = "compact"; });
  await page.locator("#prompt").fill("use tool");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.assistant", { hasText: "Let me check that for you." }).last()).toBeVisible();
  await expect(page.locator(".message.assistant", { hasText: "Done reading." }).last()).toBeVisible();

  const card = page.locator(".toolCard.toolCard--success").last();
  await expect(card).toBeVisible();
  await expect(card).toHaveClass(/toolCard--compactCollapsed/);
  await expect(card.locator(".toolCardExpandToggle")).toHaveAttribute("aria-expanded", "false");
  await expect(card.locator(".toolCardBody")).toBeHidden();

  const collapsedHeight = await card.evaluate((el) => el.getBoundingClientRect().height);
  expect(collapsedHeight).toBeLessThanOrEqual(32);

  await card.locator(".toolCardExpandToggle").click();
  await expect(card).not.toHaveClass(/toolCard--compactCollapsed/);
  await expect(card.locator(".toolCardBody")).toBeVisible();
  await expect(card.locator(".toolCardArgKey")).toContainText("path");
  await expect(card.locator(".toolCardArgValue")).toContainText("/some/file");
  await expect(card.locator(".toolCardExpandToggle")).toHaveAttribute("aria-expanded", "true");

  const expandedHeight = await card.evaluate((el) => el.getBoundingClientRect().height);
  expect(expandedHeight).toBeGreaterThan(collapsedHeight);
  await fixture.drainAndVerify();
});
