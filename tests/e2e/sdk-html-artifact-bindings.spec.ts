import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

test("base-cbe243499c7c pi-web:2100-2126 renders html artifact links in a sandboxed iframe", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openHtmlArtifact(app, page);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.locator("#prompt").fill("show html artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

  const preview = page.locator(".artifactPreview--html").last();
  await expect(preview.locator(".artifactPreviewTitle")).toHaveText("Interactive preview");
  const frame = preview.locator("iframe.artifactPreviewFrame");
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  await expect(frame).not.toHaveAttribute("sandbox", /allow-same-origin/);
  await expect(frame).toHaveAttribute("srcdoc", /HTML artifact/);
  await expect(frame).not.toHaveAttribute("src");
  await expect(frame).toHaveCSS("pointer-events", "none");
  const shield = preview.locator(".artifactPreviewShield");
  await expect(shield).toBeVisible();
  await shield.click();
  await expect(preview).toHaveClass(/artifactPreview--interactive/);
  await expect(frame).toHaveCSS("pointer-events", "auto");
  await page.mouse.move(0, 0);
  await expect(preview).not.toHaveClass(/artifactPreview--interactive/);
  await expect(frame).toHaveCSS("pointer-events", "none");
  const artifactFrame = frame.contentFrame();
  await expect(artifactFrame.locator("#script-status")).toHaveText("script ran");
  await expect(artifactFrame.locator("#sandbox-status")).toContainText("parent blocked");
  await expect(artifactFrame.locator("#sandbox-status")).toContainText("localStorage blocked");
  await expect(artifactFrame.locator("#sandbox-status")).toContainText(/cookies (empty|blocked)/);
  await fixture.drainAndVerify();
});
