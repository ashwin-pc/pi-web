import { test, expect } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { openLauncherAction } from "./helpers/actionLauncher.js";

// Original conversation-tree helper; actual launcher/tree UI, not a supplied history response.
async function openConversationTree(page: any) {
  await openLauncherAction(page, "Conversation tree");
  const panel = page.locator(".conversationTreePanel");
  await expect(panel).toBeVisible();
  return panel;
}

test("base-549ebd7bb4b6 conversation-tree:72-94 renders assistant provider errors as compact expandable error cards in chat", async ({ sdkApp: app, page }) => {
  const history = await ScriptedProviderPage.openProviderError(app, page, "compact");
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");

  await page.locator("#prompt").fill("provider error");
  await page.locator("#primaryButton").click();

  const card = page.locator(".runtimeErrorCard.toolCard--error").last();
  await expect(card).toBeVisible();
  await expect(card).toHaveClass(/toolCard--compactCollapsed/);
  await expect(card.locator(".toolCardName")).toHaveText("assistant error");
  await expect(card.locator(".toolCardSubtitle")).toContainText("The usage limit has been reached");
  await expect(card.locator(".toolCardBody")).toBeHidden();

  const collapsedHeight = await card.evaluate((el: HTMLElement) => el.getBoundingClientRect().height);
  expect(collapsedHeight).toBeLessThanOrEqual(32);

  await card.locator(".toolCardExpandToggle").click();
  await expect(card).not.toHaveClass(/toolCard--compactCollapsed/);
  await expect(card.locator(".toolCardBody")).toBeVisible();
  await expect(card.locator(".toolCardBody")).toContainText("usage_limit_reached");

  // Supplemental actual SDK error/history/tree proof only after all original card predicates.
  await history.drainAndVerify();
});

test("base-419d71b55b8b conversation-tree:96-109 keeps provider errors out of the default tree but exposes them in all entries", async ({ sdkApp: app, page }) => {
  const history = await ScriptedProviderPage.openProviderError(app, page, "comfortable");
  await page.locator("#prompt").fill("provider error");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".runtimeErrorCard").last()).toBeVisible();

  const panel = await openConversationTree(page);
  await expect(panel).not.toContainText("usage limit");

  await panel.locator(".conversationTreeFilter").selectOption("all");
  await expect(panel).toContainText("error:");
  await expect(panel).toContainText("The usage limit has been reached");

  await history.drainAndVerify();
});
