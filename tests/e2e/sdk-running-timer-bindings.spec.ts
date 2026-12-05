import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

test("base-b66baad249e8 pi-web:1392-1418 keeps running elapsed timers when returning to a running session", async ({ sdkApp: app, page }, testInfo) => {
  // Original global reset/settings setup happens before the original body skip.
  const fixture = await ScriptedProviderPage.prepareRunningTimer(app, page);
  test.skip(testInfo.project.name !== "desktop", "Timer regression is covered once on desktop.");

  const current = new URL("/", app.listenerReceipt.origin);
  current.searchParams.set("sessionId", fixture.binding.sessionId);
  const older = new URL("/", app.listenerReceipt.origin);
  older.searchParams.set("sessionId", fixture.older.sessionId);
  await page.goto(current.href);
  await page.locator("#prompt").fill("progress demo");
  await page.locator("#primaryButton").click();

  const liveCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
  await expect(liveCard).toBeVisible();

  await page.waitForTimeout(2200);
  await expect(liveCard.locator(".toolCardProgress")).toContainText(/running [2-9]s|running \d+m/);

  await page.reload();
  const reloadedCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
  await expect(reloadedCard).toBeVisible();
  await expect(reloadedCard.locator(".toolCardProgress")).toContainText(/running [2-9]s|running \d+m/);

  await page.goto(older.href);
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");

  await page.goto(current.href);
  const restoredCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
  await expect(restoredCard).toBeVisible();
  await expect(restoredCard.locator(".toolCardProgress")).toContainText(/running [2-9]s|running \d+m/);
  await fixture.drainAndVerify();
});
