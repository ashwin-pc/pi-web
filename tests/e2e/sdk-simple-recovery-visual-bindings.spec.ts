import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import type { Page } from "@playwright/test";

test.use({ sdkRuntimePreset: "visualRecovery" });

async function sendPrompt(page: Page, prompt: string) {
  await page.locator("#prompt").fill(prompt);
  await page.locator("#primaryButton").click();
}
async function startEmptySession(page: Page) {
  await page.locator("#sessionButton").click();
  const created = page.waitForResponse(response => response.url().endsWith("/api/sessions/new") && response.request().method() === "POST");
  await page.locator("#sessionNewButton").click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const { sessionId } = await response.json();
  await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === sessionId);
  await expect(page.locator("#sessionNewButton")).toBeEnabled();
  await expect(page.locator("#emptyCwdChooser")).toBeVisible();
  await expect(page.locator("#statusTitle")).toHaveText("New session");
  if (await page.locator("#sessionDrawer").isVisible()) await page.locator("#sessionCloseButton").evaluate((button: HTMLButtonElement) => button.click());
  return sessionId as string;
}

test("base-09ef519b05d5 visual:400-421 focused transcript and recovery", async ({ sdkApp: app, page }, testInfo) => {
  // Original beforeEach order; canonical owned setup replaces mock reset/files.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const fixture = await ScriptedProviderPage.prepareVisual(app, page, "recovery");
  await page.addStyleTag({ content: `
    *, *::before, *::after {
      animation-duration: 0s !important;
      animation-delay: 0s !important;
      transition-duration: 0s !important;
      transition-delay: 0s !important;
      caret-color: transparent !important;
    }
  ` });
  test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
  await page.setViewportSize(testInfo.project.name === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
  // These original routes are PRESENTATION ONLY. Actual SDK identity is checked
  // independently after the final original screenshot, not claimed to be Claude.
  const model = { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, contextWindow: 200000, maxTokens: 8192 };
  let activeSessionId = fixture.binding.sessionId;
  await page.route("**/api/models**", route => route.fulfill({ json: {
    ok: true, cwd: "/workspace/studio", current: model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"], models: [model],
  } }));
  await page.route(/\/api\/model(?:\?.*)?$/, route => route.fulfill({ json: {
    ok: true, sessionId: activeSessionId, cwd: "/workspace/studio", model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"],
  } }));
  const target = new URL("/", app.listenerReceipt.origin); target.searchParams.set("sessionId", activeSessionId);
  await page.goto(target.href);
  await expect(page.locator("#prompt")).toBeVisible();
  activeSessionId = await startEmptySession(page);
  await page.locator("#statusTitle").click();
  await page.locator("#statusTitle input").fill("Launch research workspace");
  await page.locator("#statusTitle input").press("Enter");
  await page.locator("#modelSettingsButton").click();
  await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
  await page.mouse.click(5, 5);
  await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}.messageTimestamp{visibility:hidden!important}" });
  await fixture.bindNewSession();

  await sendPrompt(page, "Return the launch checklist as markdown with a short code example.");
  await expect(page.locator(".message.assistant .markdownBody pre").last()).toBeVisible();
  await expect(page.locator("#stopButton")).toBeHidden();
  await sendPrompt(page, "Explain your reasoning with a thinking card before the recommendation.");
  await expect(page.locator(".toolCard--thinking")).toBeVisible();
  await expect(page.locator("#stopButton")).toBeHidden();
  await sendPrompt(page, "Retry the customer synthesis after the throttle failure.");
  await expect(page.locator(".runtimeErrorCard", { hasText: "response failed" })).toBeVisible({ timeout: 8_000 });
  await expect(page.locator("#stopButton")).toBeHidden();
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.locator(".message.assistant .markdownBody pre").first().hover();
  await page.evaluate(() => { const messages = document.querySelector("#messages"); if (messages) messages.scrollTop = messages.scrollHeight; });
  await expect(page.locator(".runtimeErrorCard").getByRole("button", { name: "Retry", exact: true })).toBeInViewport();
  await expect(page.locator(".jumpToLatestButton")).toBeHidden();
  // Separate SDK-only snapshot directory. No original PNG is copied or updated.
  await expect(page).toHaveScreenshot(`capability-transcript-recovery-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });

  // All supplemental SDK/history/reload proof is AFTER the last original oracle.
  await fixture.drainAndVerify();
  // Post-original-oracle ownership check: one settled recovery card, not a raw
  // terminal error card plus a second externally owned recovery presentation.
  await expect(page.locator(".runtimeErrorCard")).toHaveCount(1);
  const settledCard = page.locator(".runtimeErrorCard", { hasText: "response failed" });
  await expect(settledCard).toBeVisible();
  await expect(settledCard.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect(settledCard.getByRole("button", { name: "Switch model", exact: true })).toBeVisible();
  const before = await app.messages(activeSessionId);
  await page.reload();
  const card = page.locator(".runtimeErrorCard", { hasText: "response failed" });
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Switch model", exact: true })).toBeVisible();
  await expect(page.locator("#stopButton")).toBeHidden();
  await expect(card).not.toContainText(/failed after \d+ attempts|exhausted automatic retries/);
  const after = await app.messages(activeSessionId);
  expect(after).toEqual(before);
  await fixture.drainAndVerify(); // Recheck sticky browser failures as well as SDK/source closure after Reload.
});
