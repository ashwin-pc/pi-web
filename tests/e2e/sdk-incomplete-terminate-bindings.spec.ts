import { test, expect } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Original retry-errors:83–106. Only the initial origin is bound to the owned SDK app.
test("continues an incomplete tool-result turn without adding a user message (SDK terminate)", async ({ page, sdkApp }) => {
  const fixture = await ScriptedProviderPage.prepareTerminateFixture(sdkApp, page);
  await page.goto(fixture.target);
  await page.locator("#settingDensitySelect").evaluate((select: HTMLSelectElement) => {
    select.value = "compact";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.locator("#prompt").fill("incomplete tool result");
  await page.locator("#primaryButton").click();

  const incompleteCard = page.locator(".runtimeErrorCard", { hasText: "response incomplete" }).last();
  await expect(incompleteCard).toBeVisible();
  await expect(incompleteCard.locator(".toolCardBody")).toHaveCount(1);
  await expect(incompleteCard.locator(".toolCardBody")).toBeVisible();
  await expect(incompleteCard.locator(".toolCardBody")).toContainText("Continue from the current context");
  await expect(incompleteCard.locator(".runtimeErrorAction", { hasText: "Continue" })).toBeVisible();
  await expect(incompleteCard.locator(".runtimeErrorAction", { hasText: "Switch model" })).toBeVisible();

  await page.reload();
  const reloadedIncompleteCard = page.locator(".runtimeErrorCard", { hasText: "response incomplete" }).last();
  await expect(reloadedIncompleteCard).toBeVisible();
  await reloadedIncompleteCard.locator(".runtimeErrorAction", { hasText: "Continue" }).click();
  await expect(page.locator(".message.assistant", { hasText: "Completed after manual continue." }).last()).toBeVisible();
  await expect(page.locator(".message.user", { hasText: "Please retry the previous request." })).toHaveCount(0);

  await fixture.drainAndVerify();
});
