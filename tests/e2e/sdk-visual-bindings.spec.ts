import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import type { Page } from "@playwright/test";

type App = Parameters<typeof ScriptedProviderPage.prepareVisual>[0];
type VisualScenario = "mermaid" | "quote" | "queues";

async function sendPrompt(page: Page, prompt: string) {
  await page.locator("#prompt").fill(prompt);
  await page.locator("#primaryButton").click();
}

async function startEmptySession(page: Page) {
  await page.locator("#sessionButton").click();
  const created = page.waitForResponse((response) => response.url().endsWith("/api/sessions/new") && response.request().method() === "POST");
  await page.locator("#sessionNewButton").click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const { sessionId } = await response.json();
  await expect(page).toHaveURL((url) => url.searchParams.get("sessionId") === sessionId);
  // Original completion boundary includes drawer focus restoration.
  await expect(page.locator("#sessionNewButton")).toBeEnabled();
  await expect(page.locator("#emptyCwdChooser")).toBeVisible();
  await expect(page.locator("#statusTitle")).toHaveText("New session");
  if (await page.locator("#sessionDrawer").isVisible()) {
    await page.locator("#sessionCloseButton").evaluate((button: HTMLButtonElement) => button.click());
  }
  return sessionId as string;
}

async function prepareVisualSetup(app: App, page: Page, scenario: VisualScenario) {
  // Original beforeEach order: media, reset/settings/files, then animation CSS.
  // Canonical preparation replaces only reset/owned settings/file authority.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const fixture = await ScriptedProviderPage.prepareVisual(app, page, scenario);
  await page.addStyleTag({
    content: `
      *, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        caret-color: transparent !important;
      }
    `,
  });
  return fixture;
}

async function prepareNeutralWorkspace(app: App, page: Page, projectName: string, rootSessionId: string) {
  await page.setViewportSize(projectName === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
  // Original neutral reset authority is the already prepared isolated SDK root.
  // These original routes are PRESENTATION ONLY, not SDK execution evidence.
  const model = { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, contextWindow: 200000, maxTokens: 8192 };
  let activeSessionId = rootSessionId;
  await page.route("**/api/models**", (route) => route.fulfill({ json: {
    ok: true, cwd: "/workspace/studio", current: model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"], models: [model],
  } }));
  await page.route(/\/api\/model(?:\?.*)?$/, (route) => route.fulfill({ json: {
    ok: true, sessionId: activeSessionId, cwd: "/workspace/studio", model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"],
  } }));
  const target = new URL("/", app.listenerReceipt.origin);
  target.searchParams.set("sessionId", rootSessionId);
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
}

test("base-55a12281f527 visual:422-436 focused steer and follow-up queues", async ({ sdkApp: app, page }, testInfo) => {
  const fixture = await prepareVisualSetup(app, page, "queues");
  test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
  await prepareNeutralWorkspace(app, page, testInfo.project.name, fixture.binding.sessionId);
  await fixture.bindNewSession();
  await page.locator("#prompt").fill("Review the research notes slowly while I prepare a redirect.");
  await page.locator("#primaryButton").click();
  await expect(page.locator("#stopButton")).toBeVisible();
  await page.locator("#prompt").fill("Steer toward the customer evidence first.");
  await page.locator("#primaryButton").click();
  await page.locator("#queueToggle").evaluate((button: HTMLButtonElement) => button.click());
  await page.locator("#prompt").fill("Then summarize the unresolved questions.");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".pendingMessage")).toHaveCount(2);
  await expect(page).toHaveScreenshot(`capability-queues-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  await fixture.drainAndVerify();
});

test("base-5fa825ba6c7c visual:470-488 focused quote and branch actions", async ({ sdkApp: app, page }, testInfo) => {
  const fixture = await prepareVisualSetup(app, page, "quote");
  test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
  await prepareNeutralWorkspace(app, page, testInfo.project.name, fixture.binding.sessionId);
  await fixture.bindNewSession();
  await sendPrompt(page, "Draft the decision note in markdown.");
  const paragraph = page.locator(".message.assistant .body p", { hasText: "Here is" }).last();
  await paragraph.evaluate((element: HTMLElement) => {
    const text = element.firstChild as Text; const start = text.data.indexOf("Here is");
    const range = document.createRange(); range.setStart(text, start); range.setEnd(text, start + 7);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Which branch preserves the mobile draft?");
  await page.getByRole("button", { name: "Confirm question" }).click();
  await page.locator("#prompt").fill("Compare this with the alternate approach.");
  await expect(page.locator(".quoteReplySummaryButton")).toContainText("1 linked reply");
  await expect(page).toHaveScreenshot(`capability-branch-actions-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  await fixture.drainAndVerify();
});

test("base-066fa453d132 visual:489-498 focused Mermaid viewer", async ({ sdkApp: app, page }, testInfo) => {
  const fixture = await prepareVisualSetup(app, page, "mermaid");
  test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
  await prepareNeutralWorkspace(app, page, testInfo.project.name, fixture.binding.sessionId);
  await fixture.bindNewSession();
  await sendPrompt(page, "Map the launch handoff as a Mermaid diagram.");
  await expect(page.locator(".mermaidDiagram > svg")).toBeVisible();
  await page.getByRole("button", { name: "Open diagram viewer" }).click();
  await expect(page.getByRole("dialog", { name: "Diagram viewer" })).toBeVisible();
  await expect(page).toHaveScreenshot(`capability-mermaid-viewer-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  await fixture.drainAndVerify();
});
