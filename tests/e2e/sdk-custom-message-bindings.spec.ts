import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

test("base-f3fcc39f8719 custom-messages:55-78 renders an extension custom message as a card that links to referenced sessions", async ({ sdkApp: app, page }) => {
  await page.route("**/api/settings", route => route.request().method() === "GET"
    ? route.fulfill({ json: { settings: { appearance: { density: "comfortable" } } } })
    : route.continue());
  const owner = await ScriptedProviderPage.open(app, page, "customMessageCard", "reset-only");
  await page.locator("#prompt").fill("slow live message kinds");
  await page.locator("#primaryButton").click();

  // Custom messages render as a notification card, keeping the custom--<type> hook.
  const card = page.locator(".message.customCard.custom--probe");
  await expect(card).toHaveCount(1, { timeout: 5_000 });
  await expect(card).toContainText("hello from an extension");
  await expect(card.locator(".customCardLabel")).toHaveText("Probe");

  // Structured `details` become chips that open the referenced session.
  const chip = card.locator(".customCardSessionChip");
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText("mock worker");
  await expect(chip).toHaveAttribute("href", /sessionId=mock-worker-1/);

  await page.locator("#stopButton").click();
  await expect(page.locator("#stopButton")).toBeHidden();
  await expect(card.locator(".customCardSessionChip")).toHaveCount(1);

  // Only after ALL original oracles: genuine SDK cancellation/persistence.
  await app.customMessageDrain(owner.binding);
});
