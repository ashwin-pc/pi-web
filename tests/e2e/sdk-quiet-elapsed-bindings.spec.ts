import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { quietElapsedPlan } from "../fixtures/scriptedProviderQuietElapsed.js";

// Closed profile is selected BEFORE sdkApp/Host/lifecycle construction.
test.use({ sdkBudgetProfile: "quietElapsed" });
test.setTimeout(quietElapsedPlan.body);

test("base-624b37a8a732 pi-web:1419-1442 keeps quiet activity elapsed when returning to a running session", async ({ sdkApp: app, page }, testInfo) => {
  const fixture = await ScriptedProviderPage.prepareQuietElapsed(app, page);
  test.skip(testInfo.project.name !== "desktop", "Timer regression is covered once on desktop.");

  const quietPattern = /no updates (3[0-9]|4[0-9]|5[0-9])s|no updates \d+m/;
  const current = new URL("/", app.listenerReceipt.origin);
  current.searchParams.set("sessionId", fixture.binding.sessionId);
  const older = new URL("/", app.listenerReceipt.origin);
  older.searchParams.set("sessionId", fixture.older.sessionId);

  await page.goto(current.href);
  await page.locator("#prompt").fill("quiet runtime");
  await page.locator("#primaryButton").click();

  await expect(page.locator("#runtimeStatus")).toContainText(quietPattern, { timeout: quietElapsedPlan.firstAssertion });

  await page.reload();
  await expect(page.locator("#runtimeStatus")).toContainText(quietPattern);

  await page.goto(older.href);
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");

  await page.goto(current.href);
  await expect(page.locator("#runtimeStatus")).toContainText(quietPattern);

  await page.locator("#stopButton").click();
  await expect(page.locator("#runtimeStatus")).toBeHidden();

  // Supplemental read-only SDK proof only AFTER the final original Stop oracle.
  await fixture.drainAndVerify();
});
