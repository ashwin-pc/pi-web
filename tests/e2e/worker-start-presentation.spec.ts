import { expect, test } from "@playwright/test";

const task = "Validate the Qwen tokenizer in Docker; report tests and blockers.";
const original = `[pi-web-dispatch:12345678-1234-1234-1234-123456789abc]\n\n[pi-web orchestrated worker] Full bootstrap instructions remain here.\n\nTASK: ${task}`;

for (const density of ["minimal", "comfortable"]) {
  test(`annotated initial prompt keeps a two-row brief and original actions in ${density}`, async ({ page }) => {
    await page.request.post("/api/mock/reset");
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => {
        (window as typeof window & { copiedPrompt?: string }).copiedPrompt = text;
      } } });
    });
    await page.route("**/api/settings", route => route.request().method() === "GET"
      ? route.fulfill({ json: { settings: { appearance: { density } } } }) : route.continue());
    await page.route("**/api/messages?*", route => route.fulfill({ json: { messages: [{
      role: "user", entryId: "task-entry", text: original, raw: { role: "user", content: original },
      presentation: { layout: "brief", label: "Assigned task", preview: task, body: task, sourceSessionId: "mock-older" },
    }, { role: "assistant", isError: false, text: "I’ll run the isolated tokenizer checks." }, {
      role: "user", entryId: "ordinary-entry", text: original, raw: { role: "user", content: original },
    }] } }));
    await page.goto("/");
    const brief = page.locator(".customMessageReport--brief");
    await expect(brief).toHaveCount(1);
    await expect(brief.locator(".customMessageReportLabel")).toHaveText("Assigned task");
    await expect(brief.locator(".customMessageReportPreview")).toHaveText(task);
    expect((await brief.boundingBox())!.height).toBe(66);
    const border = await brief.evaluate(element => {
      const style = getComputedStyle(element);
      return { left: style.borderLeftWidth, right: style.borderRightWidth, leftColor: style.borderLeftColor, rightColor: style.borderRightColor };
    });
    expect(border.left).toBe("1px");
    expect(border.left).toBe(border.right);
    expect(border.leftColor).toBe(border.rightColor);
    await expect(brief.locator(".customMessageReportBody")).toBeHidden();
    await expect(page.locator(".message.user")).toHaveCount(1);
    await expect(page.locator(".message.user")).toContainText("[pi-web-dispatch:");
    await brief.locator(".customMessageReportToggle").click();
    await expect(brief.locator(".customMessageReportBody")).toContainText(task);
    const technical = brief.locator(".customMessageReportTechnical");
    await expect(technical.locator("pre")).toBeHidden();
    await technical.locator("summary").click();
    await expect(technical.locator("pre")).toHaveText(original);
    await expect(brief.getByRole("button", { name: "Edit message from here", includeHidden: true })).toBeAttached();
    await expect(brief.getByRole("button", { name: "Rerun message from here", includeHidden: true })).toBeAttached();
    // Copy must preserve the actual prompt, not just the display-only task body.
    if ((page.viewportSize()?.width || 0) <= 700) {
      const preview = (await brief.locator(".customMessageReportPreview").boundingBox())!;
      await page.mouse.move(preview.x + preview.width / 2, preview.y + preview.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(650); // Real long-press gesture, matching the existing action-menu tests.
      await page.mouse.up();
      await expect(page.locator(".messageActionMenu")).toBeVisible();
      await expect(page.locator(".messageActionMenu").getByRole("menuitem", { name: "Edit", exact: true })).toBeVisible();
      await expect(page.locator(".messageActionMenu").getByRole("menuitem", { name: "Rerun", exact: true })).toBeVisible();
      await page.locator(".messageActionMenu").getByRole("menuitem", { name: "Copy", exact: true }).click();
    } else {
      await brief.hover();
      await brief.getByRole("button", { name: "Copy user message", exact: true }).click();
    }
    expect(await page.evaluate(() => (window as typeof window & { copiedPrompt?: string }).copiedPrompt)).toBe(original);
    const opened = page.waitForResponse(response => new URL(response.url()).pathname === "/api/sessions/open" && response.request().method() === "POST");
    await brief.getByRole("link", { name: "Open session ↗", exact: true }).click();
    const response = await opened;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, sessionId: "mock-older" });
    await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === "mock-older");
  });
}
