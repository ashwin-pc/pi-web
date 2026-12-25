import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const longMessage = "Cannot read local configuration. " + "The configured service endpoint is unavailable and the requested status could not be retrieved. ".repeat(8);
const longSuggestion = "Open help and check the service configuration, then retry status. " + "Verify the endpoint and local permissions before proceeding. ".repeat(6);

for (const density of ["comfortable", "compact", "minimal"]) {
  test(`failed tool cards preserve invocation and show a separate error in ${density}`, async ({ page }) => {
    const bundle = await build({
      stdin: { contents: `import {createToolCards} from './src/tools/toolCards.ts';
        const tools = createToolCards(document.querySelector('#messages'), () => {});
        const error = {message: ${JSON.stringify(longMessage)}, suggestion: ${JSON.stringify(longSuggestion)}, technical: 'Original diagnostic'};
        tools.startTool('status', 'snapmaker', {args: ['status']});
        tools.endTool('status', 'snapmaker', true, error);
        tools.addToolHistoryCard('snapmaker', true, error, {args: ['status']});
        tools.addToolHistoryCard('modeling', true, '<script>unsafe</script>', {args: ['fusion', 'read', '--json', '{"queryType":"active command"}', '']});
        tools.addToolHistoryCard('bash', true, 'Permission denied', {command: 'restricted command'});
        tools.addToolHistoryCard('read', true, 'Missing file', {path: 'missing.txt'});
        tools.addToolHistoryCard('custom', true, 'Failed', {args: [1, 'status'], title: 'fallback'});
        tools.addRuntimeErrorCard({title: 'Runtime error', technicalDetails: 'Visible runtime details'});
        tools.addToolHistoryCard('custom', true, 'Empty argv failed', {args: [], target: 'fallback-target'});
        tools.addToolHistoryCard('read', true, 'A name-only error needs the available row width', {count: 2});`, resolveDir: process.cwd() },
      bundle: true, write: false, format: "iife", platform: "browser",
    });
    await page.route("**/tool-error-fixture", (route) => route.fulfill({
      contentType: "text/html", body: `<html data-density="${density}"><style>${readFileSync("src/styles/toolCards.css", "utf8")}</style><div id="messages"></div></html>`,
    }));
    await page.goto("/tool-error-fixture");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const cards = page.locator(".toolCard");
    for (const index of [0, 1]) {
      const card = cards.nth(index);
      await expect(card.locator(".toolCardName")).toHaveText("snapmaker");
      await expect(card.locator(".toolCardSubtitle")).toHaveText("status");
      await expect(card.locator(".toolCardErrorSummary")).toHaveText(`${longMessage.trim()} · ${longSuggestion.trim()}`);
      await expect(card.locator(".toolCardErrorSummary")).toBeVisible();
      await expect.poll(async () => Math.round((await card.boundingBox())!.height)).toBe(30);
      const toggle = card.getByRole("button", { name: "Show tool details", exact: true });
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(card.locator(".toolCardBody")).toHaveCount(0);
      await toggle.focus();
      await page.keyboard.press("Enter");
      await expect(card.getByRole("button", { name: "Hide tool details", exact: true })).toHaveAttribute("aria-expanded", "true");
      const summary = card.locator(".toolCardErrorSummary");
      await expect(summary).toHaveCount(1);
      await expect(summary).toBeVisible();
      await expect(summary).toHaveText(`${longMessage.trim()} · ${longSuggestion.trim()}`);
      await expect(summary).toHaveCSS("white-space", "pre-line");
      await expect(summary).toHaveCSS("overflow", "visible");
      await expect.poll(() => summary.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const header = element.parentElement!.getBoundingClientRect();
        const range = document.createRange(); range.selectNodeContents(element);
        const text = range.getBoundingClientRect();
        return { multiline: rect.height > 40, fitsHeader: rect.bottom <= header.bottom + 1,
          fitsText: text.left >= rect.left - 1 && text.right <= rect.right + 1 && text.bottom <= rect.bottom + 1 };
      })).toEqual({ multiline: true, fitsHeader: true, fitsText: true });
      await summary.click({ position: { x: 15, y: 8 } });
      await expect(card).not.toHaveClass(/toolCard--compactCollapsed/);
      await summary.dblclick({ position: { x: 15, y: 8 } });
      expect(await page.evaluate(() => window.getSelection()?.toString().length)).toBeGreaterThan(0);
      await expect(card).not.toHaveClass(/toolCard--compactCollapsed/);
      // Clear the word selection so the next gesture selects rather than drags it.
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      // A drag selection must remain available to copy after its ending click.
      await summary.evaluate((element) => element.scrollIntoView({ block: "start" }));
      const selectionBox = (await summary.boundingBox())!;
      await page.mouse.move(selectionBox.x + 2, selectionBox.y + 8);
      await page.mouse.down();
      await page.mouse.move(selectionBox.x + 140, selectionBox.y + 8, { steps: 8 });
      await page.mouse.up();
      expect(await page.evaluate(() => window.getSelection()?.toString().length)).toBeGreaterThan(5);
      await expect(card).not.toHaveClass(/toolCard--compactCollapsed/);
      await expect(card.locator(".toolCardArgs")).toContainText("status");
      await expect(card.locator(".toolCardBody")).toContainText("Original diagnostic");
      await card.getByRole("button", { name: "Hide tool details", exact: true }).click();
      await expect(card.locator(".toolCardBody")).toBeHidden();
      await expect(card.locator(".toolCardErrorSummary")).toBeVisible();
      await expect(card.locator(".toolCardErrorSummary")).toHaveCSS("white-space", "nowrap");
      await expect.poll(async () => Math.round((await card.boundingBox())!.height)).toBe(30);
    }
    await expect(cards.nth(2).locator(".toolCardSubtitle")).toHaveText('fusion read --json "{\\"queryType\\":\\"active command\\"}" ""');
    await expect(cards.nth(2).locator(".toolCardErrorSummary")).toHaveText("<script>unsafe</script>");
    await expect(cards.nth(2).locator("script")).toHaveCount(0);
    await expect(cards.nth(3).locator(".toolCardName")).toHaveText("bash");
    await expect(cards.nth(3).locator(".toolCardSubtitle")).toHaveText("restricted command · in agent context");
    await expect(cards.nth(4).locator(".toolCardSubtitle")).toHaveText("missing.txt");
    await expect(cards.nth(5).locator(".toolCardSubtitle")).toHaveText("fallback");
    await expect(cards.nth(6).locator(".toolCardName")).toHaveText("Runtime error");
    await expect(cards.nth(6).locator(".toolCardErrorSummary")).toHaveCount(0);
    await expect(cards.nth(7).locator(".toolCardSubtitle")).toHaveText("fallback-target");
    const nameOnly = cards.nth(8);
    await expect(nameOnly.locator(".toolCardSubtitle")).toHaveCount(0);
    const sizing = await nameOnly.evaluate((card) => {
      const label = card.querySelector<HTMLElement>(".toolCardLabel")!;
      const summary = card.querySelector<HTMLElement>(".toolCardErrorSummary")!;
      const name = card.querySelector<HTMLElement>(".toolCardName")!;
      return { label: label.getBoundingClientRect().width, name: name.getBoundingClientRect().width,
        remaining: summary.getBoundingClientRect().width, font: getComputedStyle(summary).fontSize };
    });
    expect(sizing.label).toBeLessThanOrEqual(sizing.name + 2);
    expect(sizing.remaining).toBeGreaterThan(sizing.label * 2);
    expect(sizing.font).toBe(density === "comfortable" ? "12px" : "11px");
    await expect(nameOnly).toHaveCSS("height", "30px");
    // Collapsed summary clicks still disclose the friendly error.
    await nameOnly.locator(".toolCardErrorSummary").click();
    await expect(nameOnly).not.toHaveClass(/toolCard--compactCollapsed/);
    await nameOnly.getByRole("button", { name: "Hide tool details", exact: true }).click();
    await expect(nameOnly).toHaveClass(/toolCard--compactCollapsed/);
  });
}
