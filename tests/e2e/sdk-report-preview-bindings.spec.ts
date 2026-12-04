import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Canonical owned setup preserves the original global settings and eight
// artifact files. Keep the original image-describe beforeEach UI assertions.
async function openReportFixture(app: Parameters<typeof ScriptedProviderPage.openReportArtifact>[0], page: Parameters<typeof ScriptedProviderPage.openReportArtifact>[1], expectedResources: "report" | "report-and-html") {
  const fixture = await ScriptedProviderPage.openReportArtifact(app, page, expectedResources);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  return fixture;
}

test("base-49c0ddb3b3e3 pi-web:1984-2001 minimizes an artifact to its compact sticky header", async ({ sdkApp: app, page }) => {
  const fixture = await openReportFixture(app, page, "report");
  await page.locator("#prompt").fill("show markdown artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

  const preview = page.locator(".artifactPreview--markdown").last();
  const disclosure = preview.locator(".artifactPreviewDisclosure");
  await expect(preview.locator(".artifactPreviewContent h1")).toHaveText("Artifact report");
  await disclosure.click();
  await expect(preview).toHaveClass(/artifactPreview--minimized/);
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await expect(preview.locator(".artifactPreviewContent")).toBeHidden();

  await preview.locator(".artifactPreviewTitle").click();
  await expect(preview).not.toHaveClass(/artifactPreview--minimized/);
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(preview.locator(".artifactPreviewContent")).toBeVisible();
  await fixture.drainAndVerify();
});

test("base-c5b3fcd4e9de pi-web:2348-2367 Markdown preview artifact links navigate the panel without recursive cards or hijacking other links", async ({ sdkApp: app, page }) => {
  const fixture = await openReportFixture(app, page, "report-and-html");
  await page.locator("#prompt").fill("show markdown artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await page.locator(".artifactPreview--markdown").getByRole("button", { name: "Open in Artifacts panel" }).click();
  const body = page.locator("#artifactBrowserPreviewBody");
  await expect(body.locator("h1")).toHaveText("Artifact report");
  await expect(body.locator(".artifactPreview")).toHaveCount(0);
  await expect(body.getByRole("link", { name: "External docs" })).toHaveAttribute("href", "https://example.com/");
  const link = body.getByRole("link", { name: "Open HTML" });
  await link.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("report.md");
  await link.click();
  await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("preview.html");
  await expect(body.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
  await page.goBack();
  await expect(body.locator("h1")).toHaveText("Artifact report");
  await expect(body.locator(".artifactPreview")).toHaveCount(0);
  await fixture.drainAndVerify();
});
