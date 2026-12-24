import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

for (const density of ["comfortable", "compact", "minimal"]) {
  test(`failed tool cards preserve invocation and show a separate error in ${density}`, async ({ page }) => {
    const bundle = await build({
      stdin: { contents: `import {createToolCards} from './src/tools/toolCards.ts';
        const tools = createToolCards(document.querySelector('#messages'), () => {});
        const error = {message: 'Cannot read local config', suggestion: 'See help for setup', technical: 'Original diagnostic'};
        tools.startTool('status', 'snapmaker', {args: ['status']});
        tools.endTool('status', 'snapmaker', true, error);
        tools.addToolHistoryCard('snapmaker', true, error, {args: ['status']});
        tools.addToolHistoryCard('modeling', true, '<script>unsafe</script>', {args: ['fusion', 'read', '--json', '{"queryType":"active command"}', '']});
        tools.addToolHistoryCard('bash', true, 'Permission denied', {command: 'restricted command'});
        tools.addToolHistoryCard('read', true, 'Missing file', {path: 'missing.txt'});
        tools.addToolHistoryCard('custom', true, 'Failed', {args: [1, 'status'], title: 'fallback'});
        tools.addRuntimeErrorCard({title: 'Runtime error', technicalDetails: 'Visible runtime details'});`, resolveDir: process.cwd() },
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
      await expect(card.locator(".toolCardErrorSummary")).toHaveText("Cannot read local config · See help for setup");
      await expect(card.locator(".toolCardErrorSummary")).toBeVisible();
      await expect.poll(async () => Math.round((await card.boundingBox())!.height)).toBe(30);
      const toggle = card.getByRole("button", { name: "Show tool details", exact: true });
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(card.locator(".toolCardBody")).toHaveCount(0);
      await toggle.focus();
      await page.keyboard.press("Enter");
      await expect(card.getByRole("button", { name: "Hide tool details", exact: true })).toHaveAttribute("aria-expanded", "true");
      await expect(card.locator(".toolCardArgs")).toContainText("status");
      await expect(card.locator(".toolCardBody")).toContainText("Original diagnostic");
      await card.getByRole("button", { name: "Hide tool details", exact: true }).click();
      await expect(card.locator(".toolCardBody")).toBeHidden();
      await expect(card.locator(".toolCardErrorSummary")).toBeVisible();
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
  });
}
