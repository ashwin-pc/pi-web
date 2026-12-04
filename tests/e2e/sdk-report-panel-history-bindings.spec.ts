import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

test("base-b9017dd95c01 pi-web:2052-2099 opens artifacts in the responsive Artifacts panel", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openReportArtifact(app, page, "report");
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.locator("#prompt").fill("show markdown artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

  const panel = page.locator("#filesPanel");
  const open = page.locator(".artifactPreview--markdown").last().getByRole("button", { name: "Open in Artifacts panel" });
  await expect(panel).toBeHidden();
  await open.click();

  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-files-scope", "artifacts");
  await expect(panel).toHaveAttribute("data-artifact-view", "preview");
  await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("report.md");
  await expect(page.locator("#artifactBrowserPreviewBody h1")).toHaveText("Artifact report");
  const width = (await panel.boundingBox())?.width || 0;
  const viewportWidth = page.viewportSize()?.width || 0;
  if (viewportWidth <= 1024) expect(Math.abs(width - viewportWidth)).toBeLessThanOrEqual(1);
  else expect(width).toBeLessThan(viewportWidth);

  // A second open is a distinct preview navigation: Back returns to the
  // previous preview before returning to the originally closed drawer.
  await open.evaluate((button: HTMLButtonElement) => button.click());
  await page.goBack();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-artifact-view", "preview");
  await page.goBack();
  await expect(panel).toBeHidden();

  await page.goForward();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-artifact-view", "preview");
  await page.locator("#artifactBrowserPreviewBack").click();
  await expect(panel).toBeHidden();

  // If the panel was already open elsewhere, the preview owns only one new
  // entry and Back restores that prior panel location instead of closing it.
  await page.locator("#filesButton").evaluate((button: HTMLButtonElement) => button.click());
  await expect(panel).toBeVisible();
  await page.locator("#artifactBrowserPreviewBack").click();
  await page.locator("#filesWorkspaceScope").evaluate((button: HTMLButtonElement) => button.click());
  await expect(panel).toHaveAttribute("data-files-scope", "workspace");
  await open.evaluate((button: HTMLButtonElement) => button.click());
  await expect(panel).toHaveAttribute("data-artifact-view", "preview");
  await page.goBack();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-files-scope", "workspace");
  await fixture.drainAndVerify();
});
