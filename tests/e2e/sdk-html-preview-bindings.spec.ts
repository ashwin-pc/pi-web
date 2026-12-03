import { test, expect, exactAttempt, sentOnce } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { plans } from "../fixtures/scriptedProviderControl.js";

test("base-2156187228a7 pi-web:1543-1565 renders sandboxed interactive HTML previews with sizing and a source toggle", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "htmlInteractive", "markdown");
  await page.locator("#prompt").fill("please return html preview");
  await page.locator("#primaryButton").click();

  const assistant = page.locator(".message.assistant", { hasText: "Interactive result" }).last();
  const preview = assistant.locator(".htmlPreview");
  const frame = preview.locator("iframe");
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  await expect(frame.contentFrame().locator("#ran")).toHaveText("script ran");
  await expect.poll(() => preview.evaluate((element) => element.getBoundingClientRect().width)).toBeLessThan(300);
  await expect(preview).toHaveClass(/htmlPreview--compact/);

  const initialHeight = await frame.evaluate((element) => element.getBoundingClientRect().height);
  await frame.contentFrame().getByRole("button", { name: "Toggle" }).click();
  await expect.poll(() => frame.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(initialHeight + 100);
  await expect(preview).not.toHaveClass(/htmlPreview--compact/);

  await preview.getByRole("button", { name: "Show HTML source" }).click();
  await expect(preview.locator("pre code.language-html")).toBeVisible();
  await preview.getByRole("button", { name: "Show interactive preview" }).click();
  await expect(frame).toBeVisible();

  await app.control.waitMarker(owner.binding.sessionId, 1, "done");
  await app.idle(owner.binding.sessionId);
  const messages = await sentOnce(app, owner.binding);
  expect(messages.filter(message => message.role === "assistant").map(message => message.text)).toEqual([plans.htmlInteractive.final]);
  exactAttempt(app, owner.binding, "done");
});

test("base-1f9dfb5ee11c pi-web:1567-1587 keeps full-width and bare-text HTML previews from collapsing", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "htmlStable", "markdown");
  await page.locator("#prompt").fill("please return stable html preview");
  await page.locator("#primaryButton").click();

  const assistant = page.locator(".message.assistant", { hasText: "Stable previews" }).last();
  const previews = assistant.locator(".htmlPreview");
  await expect(previews).toHaveCount(2);
  await expect(previews.nth(0).locator("iframe").contentFrame().getByText("Full-width preview")).toBeVisible();
  await expect(previews.nth(1).locator("iframe").contentFrame().getByText("Bare preview text")).toBeVisible();

  const width = (index: number) => previews.nth(index).evaluate((element) => element.getBoundingClientRect().width);
  const initialFullWidth = await width(0);
  const initialBareWidth = await width(1);
  expect(initialFullWidth).toBeGreaterThan(250);
  expect(initialBareWidth).toBeGreaterThan(100);

  // Original stability observation interval, not a new readiness sleep.
  await page.waitForTimeout(3_000);
  expect(await width(0)).toBeGreaterThanOrEqual(initialFullWidth - 2);
  expect(await width(1)).toBeGreaterThanOrEqual(initialBareWidth - 2);

  await app.control.waitMarker(owner.binding.sessionId, 1, "done");
  await app.idle(owner.binding.sessionId);
  const messages = await sentOnce(app, owner.binding);
  expect(messages.filter(message => message.role === "assistant").map(message => message.text)).toEqual([plans.htmlStable.final]);
  exactAttempt(app, owner.binding, "done");
});
