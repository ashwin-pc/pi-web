import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { writeFile } from "node:fs/promises";

// User-approved SDK-only history/count/controller adaptations. Originals and their goldens remain unchanged.
test("renders completed compaction summaries through the real SDK", async ({ page, sdkApp }) => {
  // base-874ce22c624e: genuine eligible setup replaces mock canned usage/history.
  const fixture = await ScriptedProviderPage.prepareCompaction(sdkApp, page, "compactionSummary");
  await page.goto(`${sdkApp.listenerReceipt.origin}/?sessionId=${fixture.binding.sessionId}`);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await page.locator("#prompt").fill("compact context");
  await page.locator("#primaryButton").click();
  const compaction = page.locator(".message.system.compaction").last();
  await expect(compaction).toContainText(`Context compacted from ${fixture.tokensBefore().toLocaleString("en-US")} tokens.`);
  await expect(compaction).toContainText("Mock compacted context summary.");
  await fixture.drainAndVerify();
});

test("compaction animation follows the active pinned SDK session", async ({ page, sdkApp }, testInfo) => {
  // base-7d3845e49a51: original animations, tab order and native abort; no fake stored handled-input user.
  const fixture = await ScriptedProviderPage.prepareCompaction(sdkApp, page, "compactionAnimation");
  if (!fixture.older) throw new Error("Actual older SDK role missing");
  await seedSessionUiState(page, { pinnedSessions: [{ id: fixture.binding.sessionId }, { id: fixture.older.sessionId }] }, { ownedOrigin: sdkApp.listenerReceipt.origin, mutationHeaders: sdkApp.mutationHeaders });
  await page.goto(`${sdkApp.listenerReceipt.origin}/?sessionId=${fixture.binding.sessionId}`);
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.locator("#prompt").fill("slow compaction foreground task");
  await page.locator("#primaryButton").click();
  await expect(page.locator("#contextMeter")).toHaveClass(/\bcompacting\b/);
  const fill = page.locator("#contextMeterFill");
  await expect(fill).toHaveCSS("width", /[1-9][0-9.]*px/);
  const firstAnimationTime = await fill.evaluate(element => element.getAnimations()[0]?.currentTime as number | null);
  await expect.poll(() => fill.evaluate(element => element.getAnimations()[0]?.currentTime as number | null)).not.toBe(firstAnimationTime);
  const olderTab = page.locator(".sessionBarTab").filter({ hasText: "Older mock session" });
  await olderTab.click();
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  await expect(page.locator("#contextMeter")).not.toHaveClass(/\bcompacting\b/);
  await expect(page.locator("#contextMeterLabel")).not.toHaveText("compacting");
  const currentTab = page.locator(".sessionBarTab").filter({ hasText: "Current mock session" });
  await currentTab.click();
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#contextMeter")).toHaveClass(/\bcompacting\b/);
  await expect(page.locator("#contextMeterLabel")).toHaveText("compacting");
  const abortResponse = await page.request.post(`${sdkApp.listenerReceipt.origin}/api/compaction/abort`, { headers: sdkApp.mutationHeaders, data: { sessionId: fixture.binding.sessionId } });
  const oracleStartedAt = Date.now(); // Observation only; the original expectation deadline is unchanged.
  try { await expect(page.locator("#contextMeter")).not.toHaveClass(/\bcompacting\b/); }
  catch (cause) {
    const oracleFailedAt = Date.now();
    const errors: unknown[] = [cause];
    let domObservation: Awaited<ReturnType<typeof fixture.observeDomTrace>> | undefined;
    const domRetrievalErrors: unknown[] = [];
    try {
      domObservation = await fixture.observeDomTrace();
      errors.push(...domObservation.errors);
    } catch (error) { domRetrievalErrors.push(error); errors.push(error); }
    let existingHttp: Awaited<ReturnType<typeof fixture.observeHttpFailure>> | undefined;
    try {
      existingHttp = await fixture.observeHttpFailure();
      errors.push(...existingHttp.errors);
    } catch (error) { errors.push(error); }
    try {
      // Read only the existing POST response and already-collected native events,
      // AFTER the unchanged original oracle fails. No new request or UI gate.
      const body = await abortResponse.text();
      if (body.length > 131072 || Buffer.byteLength(body) > 131072) throw new Error("Existing abort response observation bound");
      const path = testInfo.outputPath("sdk-compaction-abort-observation.json");
      await writeFile(path, JSON.stringify({ sessionId: fixture.binding.sessionId, abortStatus: abortResponse.status(), abortBody: body, oracleStartedAt, oracleFailedAt, observedPageUrl: page.url(), events: fixture.observedEvents(), runtimeFrames: fixture.observedRuntimeFrames(), browserErrors: fixture.observedBrowserErrors(), domObservation: domObservation ? { ...domObservation, errors: domObservation.errors.map(error => error instanceof Error ? { name: error.name, message: error.message } : { value: String(error) }) } : null, domRetrievalErrors: domRetrievalErrors.map(error => error instanceof Error ? { name: error.name, message: error.message } : { value: String(error) }), existingHttp: existingHttp ? { ...existingHttp, errors: existingHttp.errors.map(error => error instanceof Error ? { name: error.name, message: error.message } : { value: String(error) }) } : undefined }), { flag: "wx", mode: 0o600 });
      await testInfo.attach("sdk-compaction-abort-observation", { path, contentType: "application/json" });
    } catch (error) { errors.push(error); }
    throw new AggregateError(errors, "Native compaction cancel oracle and existing observations", { cause });
  }
  await fixture.drainAndVerify();
});

test("focused SDK models context and native compaction", async ({ page, sdkApp }, testInfo) => {
  // base-a0e5633c7581: preserve original visual beforeEach and New/rename/model-picker actions.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const fixture = await ScriptedProviderPage.prepareCompaction(sdkApp, page, "compactionVisual");
  await page.addStyleTag({ content: "*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; transition-delay: 0s !important; caret-color: transparent !important; }" });
  test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
  await page.setViewportSize(testInfo.project.name === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
  // Display routes only: actual SDK execution/model proof remains the fixture model.
  const model = { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, contextWindow: 200000, maxTokens: 8192 };
  let activeSessionId = fixture.binding.sessionId;
  await page.route("**/api/models**", route => route.fulfill({ json: { ok: true, cwd: "/workspace/studio", current: model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"], models: [model] } }));
  await page.route(/\/api\/model(?:\?.*)?$/, route => route.fulfill({ json: { ok: true, sessionId: activeSessionId, cwd: "/workspace/studio", model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"] } }));
  await page.goto(`${sdkApp.listenerReceipt.origin}/?sessionId=${activeSessionId}`);
  await expect(page.locator("#prompt")).toBeVisible();
  await page.locator("#sessionButton").click();
  const created = page.waitForResponse(response => response.url().endsWith("/api/sessions/new") && response.request().method() === "POST");
  await page.locator("#sessionNewButton").click();
  const response = await created; expect(response.ok()).toBe(true);
  const payload = await response.json(); activeSessionId = payload.sessionId;
  await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === activeSessionId);
  await expect(page.locator("#sessionNewButton")).toBeEnabled();
  await expect(page.locator("#emptyCwdChooser")).toBeVisible();
  await expect(page.locator("#statusTitle")).toHaveText("New session");
  if (await page.locator("#sessionDrawer").isVisible()) await page.locator("#sessionCloseButton").evaluate((button: HTMLButtonElement) => button.click());
  await page.locator("#statusTitle").click();
  await page.locator("#statusTitle input").fill("Launch research workspace");
  await page.locator("#statusTitle input").press("Enter");
  await page.locator("#modelSettingsButton").click();
  await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
  await page.mouse.click(5, 5);
  await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}.messageTimestamp{visibility:hidden!important}" });
  // Named adaptation: seed the actual UI-created/renamed session, not the abandoned starter or a pre-created substitute.
  await fixture.seedVisual(payload);
  await page.locator("#prompt").fill("Summarize the launch decisions and supporting evidence.");
  await page.locator("#primaryButton").click();
  await expect(page.locator("#stopButton")).toBeHidden();
  await page.locator("#prompt").fill("/compact Preserve launch decisions and evidence");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.system.compaction")).toContainText("Context compacted");
  await page.evaluate(() => { const messages = document.querySelector("#messages"); if (messages) messages.scrollTop = messages.scrollHeight; });
  await page.locator("#modelSettingsButton").click();
  await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
  await expect(page.locator("#modelSettingsPopover")).toBeVisible();
  await expect(page.locator(".modelPickerChoice")).toContainText("anthropic/claude-sonnet-4");
  await expect(page).toHaveScreenshot(`sdk-capability-models-context-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  await page.unroute("**/api/models**"); await page.unroute(/\/api\/model(?:\?.*)?$/);
  await fixture.drainAndVerify();
});

test.describe("native summarized branch retries", () => {
  test.use({ sdkRuntimePreset: "branchSummaryRetry" });
  test("shows actual summarization retries without invented metadata", async ({ page, sdkApp }) => {
    // base-43c9045c0832: approved real branch navigation replaces mock-only summary-retry fill/click.
    const fixture = await ScriptedProviderPage.prepareCompaction(sdkApp, page, "branchSummaryRetry");
    await page.goto(`${sdkApp.listenerReceipt.origin}/?sessionId=${fixture.binding.sessionId}`);
    await fixture.startSummary();
    const card = page.locator(".toolCard.runtimeErrorCard").last();
    await expect(card).toContainText("retrying summary");
    await expect(card).toContainText("attempt 2/3");
    await expect(card).toContainText("retrying branch summary");
    await fixture.drainAndVerify();
  });
});
