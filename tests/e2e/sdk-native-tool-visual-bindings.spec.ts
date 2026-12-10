import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import type { Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";

type App = Parameters<typeof ScriptedProviderPage.prepareNativeTools>[0];
type Fixture = Awaited<ReturnType<typeof ScriptedProviderPage.prepareNativeTools>>;

async function sendPrompt(page: Page, prompt: string) {
  await page.locator("#prompt").fill(prompt);
  await page.locator("#primaryButton").click();
}
async function scrollMessagesToBottom(page: Page) {
  await page.evaluate(() => { const messages = document.querySelector("#messages"); if (messages) messages.scrollTop = messages.scrollHeight; });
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
async function setup(app: App, page: Page, kind: "visualTool" | "hero" | "diffReview") {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const fixture = await ScriptedProviderPage.prepareNativeTools(app, page, kind);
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
async function goto(app: App, page: Page, fixture: Fixture) {
  const target = new URL("/", app.listenerReceipt.origin);
  target.searchParams.set("sessionId", fixture.binding.sessionId);
  await page.goto(target.href);
}
async function prepareNeutralWorkspace(app: App, page: Page, projectName: string, fixture: Fixture) {
  await page.setViewportSize(projectName === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
  // Original display stubs ONLY; machine model/provider remains finite SDK.
  const model = { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, contextWindow: 200000, maxTokens: 8192 };
  let activeSessionId = fixture.binding.sessionId;
  await page.route("**/api/models**", route => route.fulfill({ json: {
    ok: true, cwd: "/workspace/studio", current: model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"], models: [model],
  } }));
  await page.route(/\/api\/model(?:\?.*)?$/, route => route.fulfill({ json: {
    ok: true, sessionId: activeSessionId, cwd: "/workspace/studio", model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"],
  } }));
  await goto(app, page, fixture);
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
async function seedSessionShowcaseState(app: App, page: Page, fixture: Fixture, currentSessionId: string, currentLabel: string) {
  if (!fixture.older || !fixture.release || !fixture.git) throw new Error("Missing genuine showcase roles");
  // Original unqualified /api/state seeds the prepared default root, not the executing New session.
  currentSessionId = fixture.binding.sessionId; currentLabel = fixture.binding.name;
  const older = fixture.older.sessionId, release = fixture.release.sessionId, git = fixture.git.sessionId;
  for (const [sessionId, name] of [[currentSessionId, currentLabel], [older, "Customer evidence"], [release, "Release handoff"], [git, "Reference implementation"]] as const) {
    await page.request.post(`${app.listenerReceipt.origin}/api/session/name`, { headers: app.mutationHeaders, data: { sessionId, name } });
  }
  await seedSessionUiState(page, {
    lanes: [
      { sessionId: currentSessionId, lane: "pinned", since: "2026-01-04T00:00:00.000Z" },
      { sessionId: older, lane: "pinned", since: "2026-01-03T00:00:00.000Z" },
      { sessionId: release, lane: "parked", since: "2026-01-02T00:00:00.000Z" },
      { sessionId: git, lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" },
    ],
    sessionNotes: [
      { sessionId: currentSessionId, note: "Active implementation work", updatedAt: "2026-01-04T00:00:00.000Z" },
      { sessionId: release, note: "Resume after the next release", updatedAt: "2026-01-02T00:00:00.000Z" },
      { sessionId: git, note: "Reference implementation", updatedAt: "2026-01-01T00:00:00.000Z" },
    ],
    sessionMarkers: [
      { sessionId: currentSessionId, color: "blue", updatedAt: "2026-01-01T00:00:00.000Z" },
      { sessionId: older, color: "green", updatedAt: "2026-01-01T00:00:00.000Z" },
      { sessionId: release, color: "purple", updatedAt: "2026-01-01T00:00:00.000Z" },
      { sessionId: git, color: "yellow", updatedAt: "2026-01-01T00:00:00.000Z" },
    ], selectedMarkerColor: "green",
  }, { ownedOrigin: app.listenerReceipt.origin, mutationHeaders: app.mutationHeaders });
}

// New SDK-only expected images, never linked to or updating original goldens.
test("base-6f27ef213c85 visual:389-399 focused native tool activity", async ({ sdkApp: app, page }, testInfo) => {
  const fixture = await setup(app, page, "visualTool");
  test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
  await prepareNeutralWorkspace(app, page, testInfo.project.name, fixture);
  await sendPrompt(page, "Inspect the research brief with the read tool.");
  try {
    await expect(page.locator(".toolCard.toolCard--success")).toBeVisible();
  } catch (originalError) {
    const errors: unknown[] = [originalError];
    let observation: Awaited<ReturnType<Fixture["observeSubmitFailure"]>> | undefined;
    try {
      observation = await fixture.observeSubmitFailure();
      errors.push(...observation.errors);
    } catch (error) { errors.push(error); }
    try {
      const path = testInfo.outputPath("sdk-native-submit-observation.json");
      await writeFile(path, JSON.stringify({
        starterSessionId: fixture.binding.sessionId,
        observedResponses: observation?.observedResponses ?? null,
        responses: observation?.responses ?? [],
        observationErrors: errors.slice(1).map(error => error instanceof Error
          ? { name: error.name, message: error.message } : { value: String(error) }),
      }, null, 2), { mode: 0o600, flag: "wx" });
      await testInfo.attach("sdk-native-submit-observation", { path, contentType: "application/json" });
    } catch (error) { errors.push(error); }
    if (errors.length === 1) throw originalError;
    throw new AggregateError(errors, "Original native read success oracle failed; supplemental submit observation also failed", { cause: originalError });
  }
  await expect(page.locator("#stopButton")).toBeHidden();
  await sendPrompt(page, "Show progress while checking the final evidence file.");
  // Approved replacement: genuine native running state/timer, not fabricated partial output.
  const running = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
  await expect(running).toBeVisible();
  await expect(running.locator(".toolCardProgress")).toContainText(/running \d+s|running \d+m/);
  await expect(page).toHaveScreenshot(`sdk-capability-tool-activity-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  await fixture.drainAndVerify();
});

test("base-7bf7656dcf33 visual:704-747 native hero showcase", async ({ sdkApp: app, page }, testInfo) => {
  const fixture = await setup(app, page, "hero");
  test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");
  if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1280, height: 1000 });
  await goto(app, page, fixture);
  await expect(page.locator("#prompt")).toBeVisible();
  const currentSessionId = await startEmptySession(page);
  const state = await (await page.request.get(`${app.listenerReceipt.origin}/api/state?sessionId=${encodeURIComponent(currentSessionId)}`)).json();
  await seedSessionShowcaseState(app, page, fixture, state.sessionId, state.sessionTitle || "New session");
  await expect(page.locator(".sessionBarTab.pinned")).toHaveCount(2);
  await sendPrompt(page, "showcase");
  await expect(page.locator(".message.assistant .markdownBody pre").last()).toBeVisible();
  await expect(page.locator(".toolCard.toolCard--success", { hasText: "read" })).toBeVisible();
  await expect(page.locator(".toolCard.toolCard--success", { hasText: "edit" })).toBeVisible();
  await expect(page.locator(".message.assistant .imageFrame")).toBeVisible();
  if (testInfo.project.name === "mobile") await scrollMessagesToBottom(page);
  if (testInfo.project.name === "desktop") {
    await page.locator("#prompt").focus();
    await expect(page.locator("#promptForm")).not.toHaveClass(/compactInactive/);
  } else {
    await page.locator("#prompt").blur();
    await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
  }
  await expect(page.locator("#modelSettingsButton")).toHaveScreenshot(`sdk-model-picker-${testInfo.project.name}.png`, { animations: "disabled", maxDiffPixelRatio: 0.001 });
  await page.locator("#prompt").blur();
  await page.locator(".actionLauncherToggle").click();
  await expect(page.locator(".actionLauncher")).toHaveClass(/open/);
  await expect(page).toHaveScreenshot(`sdk-hero-showcase-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled" });
  await fixture.drainAndVerify();
});

test("base-3b901508e324 visual:915-929 native diff review", async ({ sdkApp: app, page }, testInfo) => {
  const fixture = await setup(app, page, "diffReview");
  test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");
  await goto(app, page, fixture);
  await startEmptySession(page);
  await sendPrompt(page, "edit diff");
  await expect(page.locator(".toolCard.toolCard--success", { hasText: "edit" })).toBeVisible();
  await scrollMessagesToBottom(page);
  await expect(page).toHaveScreenshot(`sdk-diff-review-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled" });
  await fixture.drainAndVerify();
});
