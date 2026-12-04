import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// The canonical wrapper owns the original global settings and all eight finite
// image-describe artifact files in its private workspace before navigation.
// Preserve the original describe beforeEach assertions without a Send prewait.
async function openImageFixture(app: Parameters<typeof ScriptedProviderPage.openImageArtifact>[0], page: Parameters<typeof ScriptedProviderPage.openImageArtifact>[1]) {
  const fixture = await ScriptedProviderPage.openImageArtifact(app, page);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  return fixture;
}

test("base-0e399d9528ff pi-web:2217-2230 preview button opens shared preview with image", async ({ sdkApp: app, page }) => {
  const fixture = await openImageFixture(app, page);
  await page.locator("#prompt").fill("show artifact");
  await page.locator("#primaryButton").click();

  const frame = page.locator(".message.assistant .imageFrame").last();
  await expect(frame).toBeVisible();
  await frame.hover();
  await frame.locator('[title="Preview"]').click();

  const preview = page.locator("#artifactBrowserPreview");
  await expect(preview).toBeVisible();
  await expect(preview.locator(".artifactBrowserPreviewBody--image img")).toBeVisible();
  await fixture.drainAndVerify();
});

test("base-d118b8ef5ea5 pi-web:2231-2245 shared image preview closes with its back control", async ({ sdkApp: app, page }) => {
  const fixture = await openImageFixture(app, page);
  await page.locator("#prompt").fill("show artifact");
  await page.locator("#primaryButton").click();

  const frame = page.locator(".message.assistant .imageFrame").last();
  await expect(frame).toBeVisible();
  await frame.hover();
  await frame.locator('[title="Preview"]').click();

  const preview = page.locator("#artifactBrowserPreview");
  await expect(preview).toBeVisible();
  await page.locator("#artifactBrowserPreviewBack").click();
  await expect(preview).toBeHidden();
  await fixture.drainAndVerify();
});

test("base-35fd05be6c1a pi-web:2246-2259 closing the image viewer restores focus to its opener", async ({ sdkApp: app, page }) => {
  const fixture = await openImageFixture(app, page);
  await page.locator("#prompt").fill("show artifact");
  await page.locator("#primaryButton").click();

  const frame = page.locator(".message.assistant .imageFrame").last();
  await frame.hover();
  const button = frame.locator("[title='Preview']");
  await button.click();
  await expect(page.locator("#artifactBrowserPreviewBack")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#artifactBrowserPreview")).toBeHidden();
  await expect(button).toBeFocused();
  await fixture.drainAndVerify();
});

test("base-61c54b3ee2d4 pi-web:2499-2512 image is constrained and does not overflow the message", async ({ sdkApp: app, page }) => {
  const fixture = await openImageFixture(app, page);
  await page.locator("#prompt").fill("show artifact");
  await page.locator("#primaryButton").click();

  const img = page.locator(".message.assistant .imageFrame img").last();
  await expect(img).toBeVisible();

  const imgBox = await img.boundingBox();
  const msgBox = await page.locator(".message.assistant").last().boundingBox();
  expect(imgBox).toBeTruthy();
  expect(msgBox).toBeTruthy();
  expect(imgBox!.width).toBeLessThanOrEqual(msgBox!.width + 1);
  await fixture.drainAndVerify();
});
