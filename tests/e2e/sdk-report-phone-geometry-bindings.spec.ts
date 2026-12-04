import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

test("base-718794541bc6 pi-web:2026-2051 keeps top-level artifact cards flush on phones", async ({ sdkApp: app, page }) => {
  // Original global/image setup precedes the original body-level phone skip.
  // Skipped projects retain normal canonical fixture ownership and teardown.
  const fixture = await ScriptedProviderPage.openReportArtifact(app, page, "report");
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#connectionStatus")).toBeHidden();

  test.skip((page.viewportSize()?.width || 0) > 700, "Phone-only geometry");
  await page.locator("html").evaluate((root) => root.setAttribute("data-density", "compact"));
  await page.locator("#prompt").fill("show markdown artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

  const preview = page.locator(".artifactPreview--markdown").last();
  await expect(preview.locator(".artifactPreviewContent h1")).toHaveText("Artifact report");
  const geometry = await preview.evaluate((card) => {
    const cardRect = card.getBoundingClientRect();
    const messageRect = card.closest(".message.assistant")!.getBoundingClientRect();
    const transcript = card.closest(".messages") as HTMLElement;
    return {
      cardLeft: cardRect.left,
      cardRight: cardRect.right,
      messageLeft: messageRect.left,
      messageRight: messageRect.right,
      transcriptClientWidth: transcript.clientWidth,
      transcriptScrollWidth: transcript.scrollWidth,
    };
  });
  expect(Math.abs(geometry.cardLeft - geometry.messageLeft)).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.cardRight - geometry.messageRight)).toBeLessThanOrEqual(1);
  expect(geometry.transcriptScrollWidth).toBe(geometry.transcriptClientWidth);
  await fixture.drainAndVerify();
});
