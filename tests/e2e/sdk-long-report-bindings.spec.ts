import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// The closed long-report wrapper owns the original eight-file setup.
// Keep the original wheel and one-shot geometry; drain only after old oracles.
test("base-0d8b616a81f9 pi-web:1945-1983 expands long artifacts in the chat flow without trapping the wheel", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openLongReportArtifact(app, page);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.locator("#prompt").fill("show long markdown artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

  const messages = page.locator("#messages");
  const preview = page.locator(".artifactPreview--markdown").last();
  const content = preview.locator(".artifactPreviewContent");
  const expand = preview.locator(".artifactPreviewExpand");
  await expect(content.locator("h1")).toHaveText("Long artifact report");
  await expect(expand).toBeVisible();
  await expect(expand).toHaveText("⌄ Show more");

  await messages.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const chatScrollBefore = await messages.evaluate((element) => element.scrollTop);
  await content.hover({ force: true });
  await page.mouse.wheel(0, -240);
  await expect.poll(() => messages.evaluate((element) => element.scrollTop)).toBeLessThan(chatScrollBefore);
  expect(await content.evaluate((element) => element.scrollTop)).toBe(0);

  await expand.click();
  await expect(preview).toHaveClass(/artifactPreview--expanded/);
  await expect(expand).toHaveText("⌃ Show less");
  const expandedSize = await content.evaluate((element) => ({ clientHeight: element.clientHeight, scrollHeight: element.scrollHeight }));
  expect(expandedSize.clientHeight).toBeGreaterThan(0);
  expect(Math.abs(expandedSize.scrollHeight - expandedSize.clientHeight)).toBeLessThanOrEqual(1);

  const header = preview.locator(".artifactPreviewHeader");
  await header.evaluate((element) => element.scrollIntoView({ block: "start" }));
  const pinnedGeometry = await header.evaluate((element) => {
    const messages = document.querySelector<HTMLElement>("#messages")!;
    return { headerTop: element.getBoundingClientRect().top, scrollportTop: messages.getBoundingClientRect().top + messages.clientTop };
  });
  expect(Math.abs(pinnedGeometry.headerTop - pinnedGeometry.scrollportTop)).toBeLessThanOrEqual(1);

  await expand.click();
  await expect(preview).not.toHaveClass(/artifactPreview--expanded/);
  await expect(expand).toHaveText("⌄ Show more");
  await fixture.drainAndVerify();
});
