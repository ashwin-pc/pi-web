import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import type { CustomMessageReportData } from "../../server/shared/customMessageReports.js";

// A trusted projection, not a classifier for text resembling a workflow envelope.
const brief = {
  layout: "brief",
  customType: "example-brief",
  label: "Assigned task",
  preview: "Validate the Qwen tokenizer in Docker; report the result and explain any differences.",
  text: "## Task\nValidate the Qwen tokenizer in Docker.\n\nReport the complete tokenizer comparison and all differences.",
  technical: "Keep the full model prompt unchanged.\n<script>globalThis.technicalExecuted = true</script>\n<img src=x onerror=alert(1)>\n**Literal Markdown**",
  tone: "neutral",
  refs: [{ sessionId: "mock-older", name: "Lead session" }],
  error: false,
} satisfies CustomMessageReportData;

for (const width of [390, 1280]) {
  test(`generic brief is two rows with independent accessible controls at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const bundle = await build({
      stdin: { contents: `import { renderCustomMessageReport } from './src/messages/customMessageReports.ts'; globalThis.renderBriefFixture = renderCustomMessageReport;`, resolveDir: process.cwd() },
      bundle: true, write: false, format: "iife", platform: "browser",
    });
    const css = ["base.css", "customMessageReports.css"].map(name => readFileSync(`src/styles/${name}`, "utf8")).join("\n");
    await page.route("**/brief-fixture", route => route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body></body></html>` }));
    await page.goto("/brief-fixture");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(data => {
      // Exercise the same renderer as interactive and read-only consumers.
      const renderCustomMessageReport = (window as typeof window & {
        renderBriefFixture: typeof import("../../src/messages/customMessageReports.js").renderCustomMessageReport;
      }).renderBriefFixture;
      const fixture = document.createElement("div");
      fixture.id = "brief-fixture";
      fixture.style.cssText = "position:fixed;inset:0;background:var(--bg);z-index:99999;overflow:auto";
      const markdown = { renderAssistantMarkdown: (body: HTMLElement, text: string) => { body.textContent = text; } };
      const input = { text: "Original unmodified model prompt", customType: data.customType };
      const card = renderCustomMessageReport(input, {
        data, markdown, entryId: "brief-entry",
        openSession: id => { fixture.dataset.opened = id; },
        onExpandedChange: (id, expanded) => { fixture.dataset.expansion = `${id}:${expanded}`; },
      })!;
      fixture.append(card, renderCustomMessageReport(input, { data, markdown, readonly: true, expanded: true })!);
      document.body.append(fixture);
    }, brief);
    const fixture = page.locator("#brief-fixture");
    const card = fixture.locator(".customMessageReport").first();
    await expect(card).toHaveClass(/customMessageReport--brief/);
    await expect(card.locator(".customMessageReportLabel")).toHaveText(brief.label);
    await expect(card.locator(".customMessageReportPreview")).toHaveText(brief.preview);
    const bounds = (await card.boundingBox())!;
    expect(bounds.height).toBe(66);
    const style = await card.evaluate(el => {
      const box = getComputedStyle(el);
      const preview = getComputedStyle(el.querySelector(".customMessageReportPreview")!);
      return { left: box.borderLeftWidth, right: box.borderRightWidth, font: preview.fontSize, overflow: preview.textOverflow, nowrap: preview.whiteSpace };
    });
    expect(style).toEqual({ left: "1px", right: "1px", font: "13px", overflow: "ellipsis", nowrap: "nowrap" });
    const parent = card.locator(".customMessageReportSender");
    await expect(parent).toHaveAttribute("href", "/?sessionId=mock-older");
    const fixtureUrl = page.url();
    // Native modified-click tabs need not have a page-level popup opener.
    const popupPromise = page.context().waitForEvent("page");
    await parent.click({ modifiers: ["ControlOrMeta"] });
    const popup = await popupPromise;
    try {
      await expect(popup).toHaveURL(new URL("/?sessionId=mock-older", fixtureUrl).href);
    } finally {
      await popup.close();
    }
    await expect(page).toHaveURL(fixtureUrl);
    await expect(fixture).toBeVisible();
    await expect(fixture).not.toHaveAttribute("data-opened");
    await expect(card).toHaveClass(/collapsed/);
    await parent.click();
    await expect(fixture).toHaveAttribute("data-opened", "mock-older");
    const toggle = card.getByRole("button");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(fixture).toHaveAttribute("data-expansion", "brief-entry:true");
    await expect(card.locator(".customMessageReportBody")).toContainText("Report the complete tokenizer comparison and all differences.");
    const technical = card.locator(".customMessageReportTechnical");
    await expect(technical).not.toHaveAttribute("open");
    await expect(technical.locator("pre")).toBeHidden();
    await technical.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(technical).toHaveAttribute("open", "");
    await expect(technical.locator("pre")).toHaveText(brief.technical);
    await expect(technical.locator("script, img, strong")).toHaveCount(0);
    await toggle.focus();
    await expect(card.getByRole("link", { name: "Open session ↗", exact: true })).toBeVisible();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const readonly = fixture.locator(".customMessageReport").last();
    await expect(readonly.locator("button, a")).toHaveCount(0);
    await expect(readonly.locator("span.customMessageReportSender")).toHaveText("Lead session");
    await expect(readonly.locator(".customMessageReportBody")).toBeVisible();
    await expect(readonly.locator(".customMessageReportTechnical")).not.toHaveAttribute("open");
  });
}
