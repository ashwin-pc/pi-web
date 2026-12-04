import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Reuse the existing owned eight-file setup, original global settings, real SDK
// session and post-oracle PNG/history proof without introducing another fixture.
async function openImageFixture(app: Parameters<typeof ScriptedProviderPage.openImageArtifact>[0], page: Parameters<typeof ScriptedProviderPage.openImageArtifact>[1]) {
  const fixture = await ScriptedProviderPage.openImageArtifact(app, page);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  return fixture;
}

test("base-d80311b9c604 pi-web:2368-2384 Escape closes only the topmost layer and restores the image opener", async ({ sdkApp: app, page }) => {
  const fixture = await openImageFixture(app, page);
  await page.locator("#prompt").fill("show artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  const opener = page.locator(".message.assistant .imageFrame [title='Preview']").last();
  await page.locator(".message.assistant .imageFrame").last().hover();
  await opener.click();
  await expect(page.locator("#artifactBrowserPreviewBack")).toBeFocused();
  // Original UI-only native modal, not an SDK event or session-state producer.
  await page.evaluate(() => { const dialog = document.createElement("dialog"); dialog.id = "nested-preview-dialog"; dialog.innerHTML = "<button>Close</button>"; document.body.append(dialog); dialog.showModal(); });
  await page.keyboard.press("Escape");
  await expect(page.locator("#nested-preview-dialog")).not.toHaveAttribute("open", "");
  await expect(page.locator("#filesPanel")).toBeVisible();
  await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#filesPanel")).toBeHidden();
  await expect(opener).toBeFocused();
  await fixture.drainAndVerify();
});

test("base-2d34ca500c89 pi-web:2418-2431 Escape dismisses the session inspector above the preview panel first", async ({ sdkApp: app, page }) => {
  const fixture = await openImageFixture(app, page);
  await page.locator("#prompt").fill("show artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  const frame = page.locator(".message.assistant .imageFrame").last();
  await frame.hover(); await frame.locator("[title='Preview']").click();
  // Original synthetic UI contextmenu targets FIRST tab, not an active-SID alias.
  await page.locator(".sessionBarTab").first().evaluate((tab) => tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
  await expect(page.locator(".sessionInspector")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sessionInspector")).toHaveCount(0);
  await expect(page.locator("#filesPanel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#filesPanel")).toBeHidden();
  await fixture.drainAndVerify();
});
