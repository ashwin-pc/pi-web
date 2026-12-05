import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openLauncherAction } from "./helpers/actionLauncher.js";
import { websiteStoryRichHtml } from "../fixtures/scriptedProviderWebsiteStory.js";
import type { Page } from "@playwright/test";

test.use({ sdkRuntimePreset: "websiteStory" });

type App = Parameters<typeof ScriptedProviderPage.prepareWebsiteStory>[0];
type Fixture = Awaited<ReturnType<typeof ScriptedProviderPage.prepareWebsiteStory>>;

async function sendPrompt(page: Page, prompt: string) {
  await page.locator("#prompt").fill(prompt);
  await page.locator("#primaryButton").click();
}

async function prepareWebsiteSetup(app: App, page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const fixture = await ScriptedProviderPage.prepareWebsiteStory(app, page);
  await page.addStyleTag({ content: `
      *, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        caret-color: transparent !important;
      }
    ` });
  return fixture;
}

async function prepareWebsiteWorkStory(app: App, page: Page, projectName: string, fixture: Fixture) {
  await page.setViewportSize(projectName === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
  // Original reset is replaced by genuine prepared SDK roles, not fake history.
  // Both model routes retain original PRESENTATION ONLY values.
  const defaultModel = { provider: "mock", id: "model", name: "Default test model", reasoning: true, contextWindow: 128000, maxTokens: 4096 };
  const marketingModel = { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, contextWindow: 200000, maxTokens: 8192 };
  let selectedModel = defaultModel;
  await page.route("**/api/models**", (route) => route.fulfill({ json: {
    ok: true, cwd: "/workspace/launch-plan", current: selectedModel, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"], models: [defaultModel, marketingModel],
  } }));
  await page.route(/\/api\/model(?:\?.*)?$/, (route) => {
    selectedModel = marketingModel;
    return route.fulfill({ json: {
      ok: true, sessionId: fixture.binding.sessionId, cwd: "/workspace/launch-plan", model: marketingModel, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"],
    } });
  });
  // ORIGINAL independently browser-fulfilled rich HTML presentation fixture.
  // The native SDK write produces different concise bytes, never this HTML.
  await page.route(/\/api\/(?:artifacts\/|session-artifacts\/[^/]+\/)launch-brief\.html(?:\?.*)?$/, (route) => route.fulfill({
    contentType: "text/html; charset=utf-8", body: websiteStoryRichHtml,
  }));

  const target = new URL("/", app.listenerReceipt.origin);
  target.searchParams.set("sessionId", fixture.binding.sessionId);
  await page.goto(target.href);
  await expect(page.locator("#prompt")).toBeVisible();
  await page.locator("#statusTitle").click();
  await page.locator("#statusTitle input").fill("Launch brief from customer research");
  await page.locator("#statusTitle input").press("Enter");
  await expect(page.locator("#statusTitle")).toHaveText("Launch brief from customer research");
  const state = await (await page.request.get(`${app.listenerReceipt.origin}/api/state?sessionId=${encodeURIComponent(fixture.binding.sessionId)}`)).json();
  const sessionId = state.sessionId as string;
  await page.request.post(`${app.listenerReceipt.origin}/api/session/name`, {
    headers: app.mutationHeaders, data: { sessionId: fixture.older.sessionId, name: "Customer evidence library" },
  });
  await seedSessionUiState(page, {
    lanes: [
      { sessionId, lane: "pinned", since: "2026-05-07T08:00:00.000Z" },
      { sessionId: fixture.older.sessionId, lane: "pinned", since: "2026-05-06T08:00:00.000Z" },
    ],
    sessionNotes: [
      { sessionId, note: "Final brief ready for review", updatedAt: "2026-05-07T08:00:00.000Z" },
      { sessionId: fixture.older.sessionId, note: "Interview excerpts and source notes", updatedAt: "2026-05-06T08:00:00.000Z" },
    ],
    sessionMarkers: [
      { sessionId, color: "blue", updatedAt: "2026-05-07T08:00:00.000Z" },
      { sessionId: fixture.older.sessionId, color: "green", updatedAt: "2026-05-06T08:00:00.000Z" },
    ],
    selectedMarkerColor: "blue",
  }, { ownedOrigin: app.listenerReceipt.origin, mutationHeaders: app.mutationHeaders });
  await sendPrompt(page, "Create the launch brief story from the interview and research notes.");
  await expect(page.locator(".message.assistant", { hasText: "Launch brief ready" })).toBeVisible();
  await expect(page.locator(".toolCard.toolCard--success", { hasText: "read" })).toBeVisible();
  await expect(page.locator(".toolCard.toolCard--success", { hasText: "write" })).toBeVisible();
  const artifact = page.locator(".artifactPreview--html", { hasText: "Open the visual launch brief" });
  await expect(artifact).toBeVisible();
  await expect(artifact.locator("iframe").contentFrame().locator("h1")).toHaveText("Make every handoff feel effortless.");
  await page.locator("#modelSettingsButton").click();
  await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
  await page.mouse.click(5, 5);
  await expect(page.locator("#modelSettingsPopover")).toBeHidden();
  await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
  if (projectName === "mobile") await artifact.getByRole("button", { name: "Minimize preview" }).click();
  await page.locator(".message.assistant", { hasText: "Launch brief ready" }).evaluate((element) => element.scrollIntoView({ block: "start" }));
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}.messageTimestamp{visibility:hidden!important}" });
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
}

// USER-APPROVED SDK-specific goldens: genuine owned relative read/write paths
// and native tool result/grouping intentionally differ from original mock data.
// No snapshot symlink: original visual.spec.ts-snapshots stays byte-identical.
test("base-f650046bb364 visual:625-635 website work story", async ({ sdkApp: app, page }, testInfo) => {
  const fixture = await prepareWebsiteSetup(app, page);
  test.skip(testInfo.project.name === "tablet", "Website captures use the maintained desktop and mobile projects");
  await prepareWebsiteWorkStory(app, page, testInfo.project.name, fixture);

  await expect(page).toHaveScreenshot(`website-work-${testInfo.project.name}.png`, {
    fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css",
  });
  await fixture.drainAndVerify();
});

test("base-dc4392f0877a visual:636-654 website extension workflow", async ({ sdkApp: app, page }, testInfo) => {
  const fixture = await prepareWebsiteSetup(app, page);
  test.skip(testInfo.project.name === "tablet", "Website captures use the maintained desktop and mobile projects");
  await prepareWebsiteWorkStory(app, page, testInfo.project.name, fixture);

  await openLauncherAction(page, "Decisions");
  const panel = page.locator("#webExtensionPanel");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Launch decisions" })).toBeVisible();
  await expect(panel.locator(".launchDecision")).toHaveCount(3);
  await expect(panel.getByRole("status")).toHaveText("3 decisions ready for launch");
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });

  await expect(page).toHaveScreenshot(`website-extension-${testInfo.project.name}.png`, {
    fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css",
  });
  await fixture.drainAndVerify();
});

test("base-9fa498ff03c8 visual:655-668 core everyday workspace", async ({ sdkApp: app, page }, testInfo) => {
  const fixture = await prepareWebsiteSetup(app, page);
  test.skip(testInfo.project.name === "tablet", "Website captures use the maintained desktop and mobile projects");
  await prepareWebsiteWorkStory(app, page, testInfo.project.name, fixture);
  await page.locator("#prompt").fill("Add one final accessibility review before handoff.");
  await page.locator(".actionLauncherToggle").click();
  await expect(page.locator(".actionLauncher")).toHaveClass(/open/);

  await expect(page).toHaveScreenshot(`core-everyday-${testInfo.project.name}.png`, {
    fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css",
  });
  await fixture.drainAndVerify();
});
