import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { openLauncherAction } from "./helpers/actionLauncher.js";
import type { Page } from "@playwright/test";

test.use({ sdkRuntimePreset: "recommendedAddons" });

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
  // Preserve the original whole-New boundary, including drawer focus restoration.
  await expect(page.locator("#sessionNewButton")).toBeEnabled();
  await expect(page.locator("#emptyCwdChooser")).toBeVisible();
  await expect(page.locator("#statusTitle")).toHaveText("New session");
  if (await page.locator("#sessionDrawer").isVisible()) {
    await page.locator("#sessionCloseButton").evaluate((button: HTMLButtonElement) => button.click());
  }
  return sessionId as string;
}

async function prepareRecommendedAddons(page: Page, projectName: string, origin: string, rootSessionId: string) {
  await page.setViewportSize(projectName === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
  // Original reset/extension authority is the prepared genuine SDK runtime.
  // Original model routes below are APPROVED UI PRESENTATION ONLY.
  const model = { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, contextWindow: 200000, maxTokens: 8192 };
  let activeSessionId = rootSessionId;
  await page.route("**/api/models**", (route) => route.fulfill({ json: {
    ok: true, cwd: "/workspace/studio", current: model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"], models: [model],
  } }));
  await page.route(/\/api\/model(?:\?.*)?$/, (route) => route.fulfill({ json: {
    ok: true, sessionId: activeSessionId, cwd: "/workspace/studio", model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"],
  } }));
  const target = new URL("/", origin);
  target.searchParams.set("sessionId", rootSessionId);
  await page.goto(target.href);
  await expect(page.locator("#prompt")).toBeVisible();
  activeSessionId = await startEmptySession(page);
  await page.locator("#statusTitle").click();
  await page.locator("#statusTitle input").fill("Studio launch planning");
  const renamed = page.waitForResponse((response) => response.url().endsWith("/api/session/name") && response.request().method() === "POST");
  await page.locator("#statusTitle input").press("Enter");
  const renameResponse = await renamed;
  expect(renameResponse.ok()).toBe(true);
  expect(await renameResponse.json()).toMatchObject({ sessionId: activeSessionId, sessionTitle: "Studio launch planning" });
  await expect(page.locator("#statusTitle")).toHaveText("Studio launch planning");
  await page.locator("#modelSettingsButton").click();
  await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
  await page.mouse.click(5, 5);
  await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
  await expect(page.locator('#headerActions .webHeaderActionButton[title="Session recap preview"]')).toBeVisible();
  await expect(page.locator('.webFooterEntry[data-footer-key="local-git-footer"]')).toContainText("main");
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}.messageTimestamp{visibility:hidden!important}" });
  return activeSessionId;
}

// Original deterministic Git routes are presentation only, NOT native Git/GH execution.
async function mockGitApi(page: Page) {
  const commit = {
    hash: "debd35dbb8ba41a56c3e6b22dbf7ed93a310443a", shortHash: "debd35d", parents: ["3179eff"], author: "Ashwin Pc",
    date: "2026-05-07T09:58:54.000Z", refs: ["HEAD -> main", "origin/main"], subject: "Improve showcase artifact image",
  };
  const diff = [
    "diff --git a/src/git/diffView.ts b/src/git/diffView.ts", "index 1111111..2222222 100644", "--- a/src/git/diffView.ts", "+++ b/src/git/diffView.ts", "@@ -1,5 +1,7 @@",
    "-import { renderUnifiedPatch } from \"../components/diff.js\";", "+import { Columns2, createElement, Rows2 } from \"lucide\";", "+import { renderUnifiedPatch, setDiffLayout } from \"../components/diff.js\";", " import type { GitFileStatus } from \"./types.js\";", " ",
    " export function renderUnifiedDiff(diff: string) {", "-  return renderUnifiedPatch(diff, { stacked: true });", "+  return renderUnifiedPatch(diff, { stacked: window.matchMedia(\"(max-width: 700px)\").matches });", " }",
    "diff --git a/src/git/commitView.ts b/src/git/commitView.ts", "index 3333333..4444444 100644", "--- a/src/git/commitView.ts", "+++ b/src/git/commitView.ts", "@@ -20,6 +20,10 @@ export function renderCommitView(options) {", "   container.append(card);", " ",
    "+  const filesTitle = document.createElement(\"h3\");", "+  filesTitle.textContent = `Changed files (${files.length})`;", "+  container.append(filesTitle, renderUnifiedDiff(diff));", "+", "   return container;", " }",
  ].join("\n");
  await page.route("**/api/git/repos", (route) => route.fulfill({ json: {
    ok: true, cwd: "/Users/ashwin/projects/pi-web", depth: 1,
    repos: [{ path: ".", root: "/Users/ashwin/projects/pi-web", branch: "main", upstream: "origin/main", ahead: 0, behind: 0, dirtyCount: 2, isCurrent: true }],
  } }));
  await page.route("**/api/git/status?**", (route) => route.fulfill({ json: {
    ok: true, isRepo: true, root: "/Users/ashwin/projects/pi-web", branch: "main", upstream: "origin/main", defaultRemoteBranch: "origin/main", ahead: 0, behind: 0,
    files: [{ path: "src/git/diffView.ts", indexStatus: " ", worktreeStatus: "M", label: "modified", staged: false }, { path: "src/git/commitView.ts", indexStatus: " ", worktreeStatus: "M", label: "modified", staged: false }],
  } }));
  await page.route("**/api/git/log?**", (route) => route.fulfill({ json: { ok: true, isRepo: true, commits: [commit,
    { ...commit, hash: "3179eff000000000000000000000000000000000", shortHash: "3179eff", parents: [], refs: [], subject: "Use downloaded showcase image fixture" }],
  } }));
  await page.route("**/api/git/commit?**", (route) => route.fulfill({ json: { ok: true, commit,
    files: [{ path: "src/git/diffView.ts", status: "M", additions: 4, deletions: 2 }, { path: "src/git/commitView.ts", status: "M", additions: 4, deletions: 0 }], diff,
  } }));
  await page.route("**/api/git/diff?**", (route) => route.fulfill({ json: { ok: true, path: "src/git/diffView.ts", staged: false, diff } }));
}

test("base-a21a70e8dd78 visual:527-601 focused recommended add-ons", async ({ sdkApp: app, page }, testInfo) => {
  // Original global setup, before the original tablet body skip.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const fixture = await ScriptedProviderPage.prepareRecommendedAddons(app, page);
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
  const project = testInfo.project.name;
  const sceneSessionIds: string[] = [];
  for (const scene of ["artifact-reference", "notepad", "github", "recap", "git-footer"] as const) {
    const sessionId = await prepareRecommendedAddons(page, project, app.listenerReceipt.origin, fixture.binding.sessionId);
    sceneSessionIds.push(sessionId);
    if (scene === "notepad") await openLauncherAction(page, "Notepad");
    if (scene === "github") {
      await mockGitApi(page); await openLauncherAction(page, "Session details"); await page.locator("#sessionInfoGit").click(); await page.locator(".gitExtensionTab", { hasText: "GitHub" }).click();
    }
    if (scene === "recap") {
      await sendPrompt(page, "Summarize the launch decision.");
      await expect(page.locator("#stopButton")).toBeHidden();
      await page.locator("#modelSettingsButton").click();
      await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
      await expect(page.locator("#modelSettingsPopover")).toBeHidden();
      await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
      await page.locator('#headerActions .webHeaderActionButton[title="Session recap preview"]').click();
      await expect(page.locator(".webHeaderActionPopoverBody")).toBeVisible({ timeout: 8_000 });
      await expect(page.locator(".webHeaderActionPopoverBody")).toContainText("faster handoffs");
    }
    if (scene === "artifact-reference") {
      const accepted = page.waitForResponse((response) => response.url().endsWith("/api/prompt") && response.request().method() === "POST");
      await sendPrompt(page, "Create an HTML artifact for the launch brief.");
      await accepted;
      if (project === "mobile") await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
      await page.locator("#prompt").focus();
      await expect(page.locator(".artifactPreview--html")).toBeVisible();
      await expect(page.locator("#stopButton")).toBeHidden();
      const reference = page.getByRole("button", { name: "Reference" });
      await expect(reference).toHaveAttribute("title", "Copy an artifact reference");
      await expect(reference.locator("xpath=ancestor::div[contains(concat(' ',normalize-space(@class),' '),' artifactPreview ')][1]")).toHaveAttribute("data-artifact-name", "preview.html");
      await reference.click();
      const result = page.locator(".artifactPreviewActionResult");
      await expect.poll(async () => await result.count() || await page.getByRole("button", { name: "Failed" }).count()).toBeGreaterThan(0);
      const failed = page.getByRole("button", { name: "Failed" });
      if (await failed.count()) throw new Error(`Artifact reference failed: ${await failed.getAttribute("title")}`);
      await expect(result).toContainText("Markdown link");
      const scopedPrefix = `/api/session-artifacts/${encodeURIComponent(sessionId)}/`;
      await expect(result).toContainText(`${scopedPrefix}preview.html`);
      // Original provenance assertion precedes original screenshot-only UUID normalization.
      await result.evaluate((element, prefix) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let text: Node | null;
        while ((text = walker.nextNode())) text.textContent = text.textContent?.replaceAll(prefix, "/api/session-artifacts/s/") || "";
      }, scopedPrefix);
    }
    if (scene === "artifact-reference") {
      await page.locator("#modelSettingsButton").click();
      await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
      await expect(page.locator("#modelSettingsPopover")).toBeHidden();
      await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
      await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
      await page.locator(".artifactPreview--html").evaluate((element) => {
        element.scrollIntoView({ block: "start" });
        const messages = document.querySelector("#messages");
        const message = element.closest(".message");
        if (messages && message) messages.scrollTop -= parseFloat(getComputedStyle(message).getPropertyValue("--message-inline-padding")) || 0;
      });
      await page.mouse.move(0, 0);
    }
    if (scene === "git-footer") {
      const footer = page.locator('.webFooterEntry[data-footer-key="local-git-footer"]');
      await expect(footer).toContainText("↑2");
      await expect(footer.locator('[aria-label="dirty (~1 ?1)"]')).toContainText("● (~1 ?1)");
    }
    await expect(page).toHaveScreenshot(`addon-${scene}-${project}.png`, { fullPage: true, animations: "disabled", scale: project === "mobile" ? "device" : "css" });
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
  await fixture.drainAndVerify(sceneSessionIds);
});
