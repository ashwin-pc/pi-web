import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// openMinimal owns the original resetMinimal boundary (including its 50ms,
// density PATCH/GET presentation), genuine empty dependency proof and sole goto.
// Thinking also moves its original reduced-motion input into the factory,
// after resetMinimal preparation and immediately before the sole goto.
test("base-32d6ca6d3d07 minimal-workers:233-252 Minimal preserves explicit scroll intent across streamed activity reconciliation", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openMinimal(app, page, "scroll");
  await expect(page.locator("#prompt")).toBeVisible();
  await page.locator("#messages").evaluate(element => { element.scrollTop = element.scrollHeight; });
  await page.locator("#prompt").fill("slow pending tool refresh");
  await page.locator("#primaryButton").click();
  await page.waitForTimeout(50);

  await page.locator("#messages").dispatchEvent("wheel", { deltaY: -320 });
  const afterIntent = await page.locator("#messages").evaluate(element => element.scrollTop);
  await expect(page.locator(".jumpToLatestButton")).toBeVisible();
  await expect(page.locator(".message.assistant", { hasText: "Let me check that for you." })).toBeVisible({ timeout: 3000 });
  const afterDelta = await page.locator("#messages").evaluate(element => element.scrollTop);
  expect(afterDelta).toBeLessThanOrEqual(afterIntent + 1);
  await expect(page.locator(".jumpToLatestButton")).toBeVisible();
  await fixture.drainAndVerify();
});

test("base-52f85bd54fbd minimal-workers:277-291 minimal live thinking shows the streamed newest tail without group counts and honors reduced motion", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openMinimal(app, page, "thinking");
  await page.locator("#prompt").fill("please show a thinking card");
  await page.locator("#primaryButton").click();
  const preview = page.locator(".thinkingLivePreview");
  await expect(preview).toBeVisible();
  await expect(preview).not.toHaveText("");
  await expect(page.locator(".activitySummaryStatus")).toHaveText("running");
  const animated = await preview.evaluate(element => {
    const style = getComputedStyle(element);
    return style.animationName !== "none" && style.animationDuration !== "0s";
  });
  expect(animated).toBe(false);
  await fixture.drainAndVerify();
});
