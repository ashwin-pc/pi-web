import { expect, test, exactAttempt, sentOnce } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { plans } from "../fixtures/scriptedProviderControl.js";

// Additive upstream replacements: originals retained; source-authored, runtime UNRUN.
// The canonical markdown settings reproduce pi-web.spec.ts:11–20, not reset-only.
// Keep old DOM observers immediately after the single normal Send; SDK checks follow.

test("base-257c97fd196e pi-web:1589-1608 renders Mermaid code fences as diagrams", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "mermaidValid", "markdown");
  await page.locator("#prompt").fill("please return mermaid");
  await page.locator("#primaryButton").click();

  const latestAssistant = page.locator(".message.assistant", { hasText: "Here is a Mermaid diagram" }).last();
  const diagram = latestAssistant.locator(".mermaidDiagram > svg");
  await expect(diagram).toBeVisible({ timeout: 10_000 });
  await expect(latestAssistant.locator("pre > code.language-mermaid")).toHaveCount(0);
  await expect(latestAssistant.getByRole("button", { name: "Open diagram viewer" })).toBeVisible();

  const labelColor = async (text: string) => diagram.locator("g.node", { hasText: text }).locator(".label").evaluate((label) => {
    const content = label.querySelector("text, p");
    if (!content) throw new Error("Mermaid node has no label content");
    const style = getComputedStyle(content);
    return content instanceof SVGElement ? style.fill : style.color;
  });
  expect(await labelColor("Default dark node")).toBe("rgb(242, 242, 242)");
  expect(await labelColor("Pastel node")).toBe("rgb(17, 24, 39)");
  // Additional SDK causality checks intentionally start AFTER all original body oracles.
  await app.control.waitMarker(owner.binding.sessionId, 1, "done");
  await app.idle(owner.binding.sessionId);
  const messages = await sentOnce(app, owner.binding);
  expect(messages.filter(message => message.role === "assistant").map(message => message.text))
    .toEqual([plans.mermaidValid.final]);
  exactAttempt(app, owner.binding, "done");
});

test("base-e70870d57dd1 pi-web:1610-1621 shows Mermaid rendering errors alongside the source", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "mermaidInvalid", "markdown");
  await page.locator("#prompt").fill("please return invalid mermaid");
  await page.locator("#primaryButton").click();

  const latestAssistant = page.locator(".message.assistant", { hasText: "Here is an invalid Mermaid diagram" }).last();
  const diagram = latestAssistant.locator(".mermaidDiagram--error");
  await expect(diagram).toBeVisible({ timeout: 10_000 });
  await expect(diagram.getByRole("alert")).toContainText("Diagram couldn't be rendered:");
  await expect(diagram.locator("pre > code.language-mermaid")).toContainText("A -->");
  await expect(diagram.locator(":scope > svg")).toHaveCount(0);
  // Additional SDK causality checks intentionally start AFTER all original body oracles.
  await app.control.waitMarker(owner.binding.sessionId, 1, "done");
  await app.idle(owner.binding.sessionId);
  const messages = await sentOnce(app, owner.binding);
  expect(messages.filter(message => message.role === "assistant").map(message => message.text))
    .toEqual([plans.mermaidInvalid.final]);
  exactAttempt(app, owner.binding, "done");
});

test("base-364fb9705998 pi-web:1623-1683 opens and operates the full-screen Mermaid viewer", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "mermaidValid", "markdown");
  await page.locator("#prompt").fill("please return mermaid");
  await page.locator("#primaryButton").click();

  const latestAssistant = page.locator(".message.assistant", { hasText: "Here is a Mermaid diagram" }).last();
  const trigger = latestAssistant.getByRole("button", { name: "Open diagram viewer" });
  await expect(trigger).toBeVisible({ timeout: 10_000 });
  await trigger.click();

  const viewer = page.getByRole("dialog", { name: "Diagram viewer" });
  const canvas = viewer.locator(".diagramViewerCanvas");
  const layer = viewer.locator(".diagramViewerLayer");
  const zoom = viewer.locator(".diagramViewerZoom");
  await expect(viewer).toBeVisible();
  await expect(latestAssistant.locator(".mermaidDiagram > svg")).toHaveCount(0);
  await expect(layer.locator(":scope > svg")).toHaveCount(1);
  await expect(zoom).toHaveText("100%");

  const viewerBox = await viewer.boundingBox();
  expect(viewerBox?.width).toBe(page.viewportSize()?.width);
  expect(viewerBox?.height).toBe(page.viewportSize()?.height);

  await viewer.getByRole("button", { name: "Zoom in" }).click();
  await expect(zoom).toHaveText("125%");
  await viewer.getByRole("button", { name: "Zoom out" }).click();
  await expect(zoom).toHaveText("100%");

  const canvasBox = await canvas.boundingBox();
  if (!canvasBox) throw new Error("Diagram canvas has no bounds");
  await canvas.dispatchEvent("wheel", {
    deltaY: -120,
    clientX: canvasBox.x + canvasBox.width / 2,
    clientY: canvasBox.y + canvasBox.height / 2,
  });
  await expect(zoom).not.toHaveText("100%");
  await viewer.getByRole("button", { name: "Fit diagram" }).click();
  await expect(zoom).toHaveText("100%");
  await viewer.getByRole("button", { name: "Zoom in" }).click();
  await viewer.getByRole("button", { name: "Zoom in" }).click();

  const transformBeforePan = await layer.evaluate((element) => getComputedStyle(element).transform);
  await canvas.dispatchEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 200, clientY: 200 });
  await canvas.dispatchEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientX: 230, clientY: 220 });
  await canvas.dispatchEvent("pointerup", { pointerId: 1, pointerType: "mouse", clientX: 230, clientY: 220 });
  await expect.poll(() => layer.evaluate((element) => getComputedStyle(element).transform)).not.toBe(transformBeforePan);

  await canvas.dispatchEvent("pointerdown", { pointerId: 11, pointerType: "touch", clientX: 200, clientY: 300 });
  await canvas.dispatchEvent("pointerdown", { pointerId: 12, pointerType: "touch", clientX: 300, clientY: 300 });
  await canvas.dispatchEvent("pointermove", { pointerId: 12, pointerType: "touch", clientX: 400, clientY: 300 });
  await canvas.dispatchEvent("pointerup", { pointerId: 11, pointerType: "touch", clientX: 200, clientY: 300 });
  await canvas.dispatchEvent("pointerup", { pointerId: 12, pointerType: "touch", clientX: 400, clientY: 300 });
  await expect(zoom).not.toHaveText("100%");

  await page.keyboard.press("0");
  await expect(zoom).toHaveText("100%");
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(latestAssistant.locator(".mermaidDiagram > svg")).toHaveCount(1);
  await expect(trigger).toBeFocused();
  // Additional SDK causality checks intentionally start AFTER all original body oracles.
  await app.control.waitMarker(owner.binding.sessionId, 1, "done");
  await app.idle(owner.binding.sessionId);
  const messages = await sentOnce(app, owner.binding);
  expect(messages.filter(message => message.role === "assistant").map(message => message.text))
    .toEqual([plans.mermaidValid.final]);
  exactAttempt(app, owner.binding, "done");
});

test("base-2f3ef0d0ba7c pi-web:1716-1741 copy button appears on hover and switches to check icon on click", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "markdown", "markdown");
  await page.locator("#prompt").fill("please return markdown");
  await page.locator("#primaryButton").click();

  const pre = page.locator(".message.assistant .markdownBody pre").last();
  await expect(pre).toBeVisible();

  const copyBtn = pre.locator(".copyCode");

  // move mouse away so no hover state bleeds in
  await page.mouse.move(0, 0);
  await expect(copyBtn).toBeHidden();

  await pre.hover();
  await copyBtn.evaluate((el) => (el as HTMLElement).focus());
  await expect(copyBtn).toBeVisible();

  // before click: copy state
  await expect(copyBtn).toHaveAttribute("data-icon", "copy");

  await copyBtn.click();

  // after click: check state
  await expect(copyBtn).toHaveAttribute("data-icon", "check");
  // Additional SDK causality checks intentionally start AFTER all original body oracles.
  await app.control.waitMarker(owner.binding.sessionId, 1, "done");
  await app.idle(owner.binding.sessionId);
  const messages = await sentOnce(app, owner.binding);
  expect(messages.filter(message => message.role === "assistant").map(message => message.text))
    .toEqual([plans.markdown.final]);
  exactAttempt(app, owner.binding, "done");
});

test("base-ea982502cf93 pi-web:1743-1759 copy button reverts to copy icon after timeout", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "markdown", "markdown");
  await page.locator("#prompt").fill("please return markdown");
  await page.locator("#primaryButton").click();

  const pre = page.locator(".message.assistant .markdownBody pre").last();
  await pre.hover();
  const copyBtn = pre.locator(".copyCode");
  await copyBtn.evaluate((el) => (el as HTMLElement).focus());
  // This test exercises the timer, not hover visibility (covered above). On
  // touch projects Playwright may clear synthetic hover before the click.
  // Legacy-only force exception: exact original pi-web:1754 timer contract, not a new bypass.
  await copyBtn.click({ force: true });
  await expect(copyBtn).toHaveAttribute("data-icon", "check");

  await page.waitForTimeout(2000);
  await expect(pre.locator(".copyCode")).toHaveAttribute("data-icon", "copy");
  // Additional SDK causality checks intentionally start AFTER all original body oracles.
  await app.control.waitMarker(owner.binding.sessionId, 1, "done");
  await app.idle(owner.binding.sessionId);
  const messages = await sentOnce(app, owner.binding);
  expect(messages.filter(message => message.role === "assistant").map(message => message.text))
    .toEqual([plans.markdown.final]);
  exactAttempt(app, owner.binding, "done");
});
