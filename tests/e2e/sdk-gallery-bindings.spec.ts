import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Original minimal valid 1x1 transparent PNG. Upload remains an unsent draft.
const VALID_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function openGalleryFixture(app: Parameters<typeof ScriptedProviderPage.openGallery>[0], page: Parameters<typeof ScriptedProviderPage.openGallery>[1], kind: "composer" | "panning") {
  const fixture = await ScriptedProviderPage.openGallery(app, page, kind);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  return fixture;
}

test("base-48a06f056be4 pi-web:2385-2398 composer-only preview disables stepping even with session artifacts", async ({ sdkApp: app, page }) => {
  const fixture = await openGalleryFixture(app, page, "composer");
  await page.setViewportSize({ width: 411, height: 903 });
  for (const prompt of ["show artifact", "show markdown artifact"]) {
    await page.locator("#prompt").fill(prompt);
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  }
  await expect(page.locator(".message.assistant").last()).toContainText("Here is a markdown artifact:");
  await expect(page.locator("#stopButton")).toBeHidden();
  await page.locator("#imageInput").setInputFiles({ name: "composer.png", mimeType: "image/png", buffer: VALID_PNG });
  await page.locator("#prompt").focus();
  await page.locator(".attachmentChip img").click();
  await expect(page.locator("#filesPanel")).toBeVisible();
  await expect(page.locator("button[aria-label='Previous preview']")).toBeDisabled();
  await expect(page.locator("button[aria-label='Next preview']")).toBeDisabled();
  await fixture.drainAndVerify();
});

test("base-c3bd3295aae9 pi-web:2474-2498 mouse panning uses cumulative motion only on images; zoom resets when navigating", async ({ sdkApp: app, page }) => {
  const fixture = await openGalleryFixture(app, page, "panning");
  await page.locator("#prompt").fill("show artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await page.locator("#prompt").fill("show video artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await page.locator(".message.assistant .imageFrame").last().hover();
  await page.locator(".message.assistant .imageFrame [title='Preview']").last().click();
  const image = page.locator("#artifactBrowserPreviewBody > img");
  await image.evaluate((node) => { node.style.width = "100%"; node.style.height = "100%"; });
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByRole("button", { name: "Reset zoom" })).toHaveText("125%");
  const box = (await image.boundingBox())!;
  await image.evaluate((node) => { node.addEventListener("click", (event) => { (window as any).__previewDragSuppressed = event.defaultPrevented; }, { once: true }); });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(box.x + box.width / 2 + i, box.y + box.height / 2);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as any).__previewDragSuppressed)).toBe(true);
  await page.getByRole("button", { name: "Next preview" }).click();
  await expect(page.locator("#artifactBrowserPreviewBody video")).toBeVisible();
  await expect(page.locator("#artifactBrowserPreviewBody img")).toHaveCount(0);
  await page.getByRole("button", { name: "Previous preview" }).click();
  await expect(page.getByRole("button", { name: "Reset zoom" })).toHaveText("100%");
  await fixture.drainAndVerify();
});
