import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { assertRetainedHtmlCheckpoint } from "../fixtures/scriptedProviderGallery.js";

test("base-94123ac458aa pi-web:2399-2417 reopening for a different preview never requests retained HTML", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openGallery(app, page, "retained-html");
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#connectionStatus")).toBeHidden();

  let htmlRequests = 0;
  page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/artifacts/preview.html") htmlRequests++; });
  for (const prompt of ["show html artifact", "show artifact"]) {
    await page.locator("#prompt").fill(prompt);
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  }
  const html = page.locator(".artifactPreview--html").last();
  await html.getByRole("button", { name: "Open in Artifacts panel" }).click();
  await expect(page.locator("#artifactBrowserPreviewBody iframe")).toBeVisible();
  await page.locator("#filesCloseButton").click();
  await expect(page.locator("#filesPanel")).toBeHidden();
  const before = htmlRequests;
  const actualRouteBefore = fixture.htmlRequestCount(); // SAME synchronous checkpoint; no await/gate.
  const image = page.locator(".message.assistant .imageFrame").last();
  await image.hover(); await image.locator("[title='Preview']").click();
  await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
  expect(htmlRequests).toBe(before);

  // Original literal monitor remains untouched, but0==0 is not our provenance proof.
  // Require actual owned scoped/unscoped requests BEFORE and no increase AFTER.
  assertRetainedHtmlCheckpoint(actualRouteBefore, fixture.htmlRequestCount());
  await fixture.drainAndVerify();
});
