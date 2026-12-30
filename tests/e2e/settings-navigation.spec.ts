import { expect, test } from "@playwright/test";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test("Preferences has focused pages and Security; System opens a distinct status card", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop");
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("pi-web.layout.panel-width.settings", "380px"));
  await openSessionDrawerFooterAction(page, "Preferences");
  const panel = page.locator("#settingsPanel");
  await expect(panel).toHaveAttribute("data-scope", "preferences");
  await expect(panel.getByRole("heading", { name: "Preferences" })).toBeVisible();
  await expect(page.locator("#settingsNavAccess")).toBeVisible();
  await expect(page.locator("#settingsNavWorkspaceTrust")).toBeVisible();
  await expect(page.locator("#settingsPageAppearance")).toBeVisible();
  await page.locator("#settingsNavNotifications").click();
  await expect(page.locator("#settingRunNotificationsCheckbox")).toBeVisible();
  await expect(page.locator("#settingsNavNotifications")).toHaveAttribute("aria-current", "page");
  const panelBox = await panel.boundingBox();
  expect(panelBox?.width).toBeGreaterThanOrEqual(680);
  const navigationBox = await page.locator("#settingsNavigation").boundingBox();
  const contentBox = await page.locator("#settingsContent").boundingBox();
  expect(navigationBox?.x).toBeLessThan(contentBox?.x ?? 0);
  await page.locator("#settingsCloseButton").click();
  await openSessionDrawerFooterAction(page, "System");
  await expect(page.getByRole("dialog", { name: "System status" })).toBeVisible();
  await expect(panel).toBeHidden();
  await expect(page.locator("#systemStatusCard input")).toHaveCount(0);
  await page.locator('[data-status-item="diagnostics"] > summary').click();
  await expect(page.locator("#openDebugDiagnosticsButton")).toBeVisible();
});

test("every built-in Preferences section is covered by search or an explicit destination", async ({ page }) => {
  await page.route("**/api/auth/security", route => route.fulfill({ json: {
    mode: "passkey", policy: "authenticated", methods: ["passkey"], identity: { id: "owner" },
    passkeys: [], sessions: [], apiTokens: [], deviceGrants: [],
  } }));
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  await expect(page.locator("#securitySettings")).not.toHaveAttribute("aria-busy", "true");
  const pages = await page.locator("#settingsNavigation [data-settings-page-target]").evaluateAll(buttons => buttons.map(button => ({
    id: (button as HTMLElement).dataset.settingsPageTarget!,
    title: button.querySelector(".settingsNavTitle")!.textContent!.trim(),
  })).filter(page => !page.id.startsWith("extension:")));
  expect(pages.map(page => page.id).sort()).toEqual(["access", "appearance", "buckets", "composer", "helper-model", "identity", "new-sessions", "notifications", "workspace-trust"]);
  for (const { id, title } of pages) {
    await page.evaluate(id => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "preferences", page: id } })), id);
    const destination = page.locator('[data-settings-page="' + id + '"]');
    await expect(destination).toBeVisible();
    if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
    await page.locator("#settingsSearchInput").fill(title);
    const results = page.locator("#settingsSearchResults .settingsSearchResult");
    await expect(results.first(), title + " must contribute a search destination").toBeVisible();
    if (id === "access") {
      // Security indexes its detached panels explicitly, rather than scraping them.
      await expect(page.locator('#settingsSearchResults .settingsSearchResult[data-settings-result^="security:"]').first()).toBeVisible();
      continue;
    }
    if (id === "workspace-trust") {
      // The empty trust list still has an explicit destination.
      await expect(page.locator("#workspaceExtensionTrustSettings")).toHaveAttribute("data-settings-search-label", "Workspace trust");
    }
    const resultIds = await results.evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.settingsResult));
    const sections = await destination.locator(".settingsSection").evaluateAll(sections => sections.map(section => ({
      title: section.querySelector("h4")?.textContent?.trim() || "Untitled section",
      ids: Array.from(section.querySelectorAll<HTMLElement>("[data-settings-search-id]"), row => row.dataset.settingsSearchId),
    })));
    for (const section of sections) {
      expect(section.ids.some(id => resultIds.includes(id)), title + " › " + section.title + " must contribute at least one search result").toBe(true);
    }
    await page.locator("#settingsSearchInput").fill("");
  }
});

test("global Buckets page reorders, renames, persists, and propagates to bucket controls", async ({ page }, testInfo) => {
  const selectSettingsPage = async (selector: string) => {
    if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
    await page.locator(selector).click();
  };
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsSearchInput").fill("global sessions organization");
  await expect(page.locator("#settingsSearchResults")).toContainText("Bucket names and order");
  await expect(page.locator(".settingsSearchResult").first()).toContainText("Buckets › Session organization");
  await expect(page.locator("#settingsNavNewSessions")).toBeHidden();
  await page.locator("#settingsSearchInput").press("Enter");
  await expect(page.locator("#settingsPageBuckets")).toBeVisible();
  await expect(page.locator("#settingsPageBuckets")).toContainText("across all sessions");
  if (testInfo.project.name === "mobile") await page.locator("#settingsBackButton").click();
  await page.locator("#settingsSearchInput").fill("");
  if (testInfo.project.name === "mobile") await page.locator("#settingsNavBuckets").click();

  const rows = page.locator(".settingsBucketNameRow");
  await expect(rows).toHaveCount(8);
  await expect(rows.locator(".settingsBucketNameSwatch")).toHaveCount(8);
  await expect(rows.locator(".settingsBucketNameDefault")).toHaveText(["Blue", "Purple", "Yellow", "Red", "Green", "Orange", "Cyan", "Pink"]);
  const cyan = page.getByRole("textbox", { name: "Cyan bucket name" });
  await expect(cyan).toHaveAttribute("maxlength", "40");
  await expect(cyan).toHaveAttribute("placeholder", "Cyan");

  await cyan.fill("  Builds  ");
  await cyan.press("Tab");
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.bucketLabels).toEqual({ cyan: "Builds" });
  await expect(cyan).toHaveValue("Builds");

  // The focusable handle supports complete keyboard reordering and custom accessible labels.
  const cyanHandle = page.getByRole("button", { name: "Reorder Builds bucket" });
  await cyanHandle.focus();
  await page.keyboard.press("Space");
  for (let index = 0; index < 6; index += 1) await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Space");
  await expect(cyanHandle).toBeFocused();
  await expect(rows.locator(".settingsBucketNameDefault")).toHaveText(["Cyan", "Blue", "Purple", "Yellow", "Red", "Green", "Orange", "Pink"]);
  await selectSettingsPage("#settingsNavNewSessions");
  await expect(page.locator("#settingsPageNewSessions #settingBucketNames")).toHaveCount(0);
  await expect(page.locator("#settingDefaultBucketColorSelect option")).toHaveText(["No default bucket", "Builds", "Blue", "Purple", "Yellow", "Red", "Green", "Orange", "Pink"]);
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.bucketOrder)
    .toEqual(["cyan", "blue", "purple", "yellow", "red", "green", "orange", "pink"]);

  await page.locator("#settingsCloseButton").click();
  await page.locator("#sessionButton").click();
  await expect(page.getByRole("button", { name: "Mark multiple sessions Builds" })).toBeVisible();
  await expect(page.locator(".sessionBucketFilter").first()).toHaveClass(/marker-cyan/);
  await page.keyboard.press("Escape");
  await page.reload();
  await openSessionDrawerFooterAction(page, "Preferences");
  await expect(page.locator("#settingsNavBuckets .settingsNavSummary")).toHaveText("1 custom · Custom order");
  await page.locator("#settingsNavBuckets").click();
  await expect(page.getByRole("textbox", { name: "Cyan bucket name" })).toHaveValue("Builds");
  await expect(rows.locator(".settingsBucketNameDefault").first()).toHaveText("Cyan");
  await expect(page.getByRole("button", { name: "Reorder Builds bucket" })).toBeVisible();
  await expect(page.locator(".settingsBucketOrderButton")).toHaveCount(0);

  await page.getByRole("textbox", { name: "Cyan bucket name" }).fill("");
  await page.getByRole("textbox", { name: "Cyan bucket name" }).press("Tab");
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.bucketLabels).toEqual({});
  await page.locator("#settingsCloseButton").click();
  await page.locator("#sessionButton").click();
  await expect(page.getByRole("button", { name: "Mark multiple sessions Cyan" })).toBeVisible();
});

test("bucket rename preserves a label written concurrently outside the open settings page", async ({ page }) => {
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavBuckets").click();
  const cyan = page.getByRole("textbox", { name: "Cyan bucket name" });
  await expect(cyan).toBeVisible();

  // Another writer updates a different label after Settings has captured its state.
  await seedSessionUiState(page, { bucketLabels: { purple: "Research" } });
  await cyan.fill("Builds");
  await cyan.press("Tab");
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.bucketLabels)
    .toEqual({ purple: "Research", cyan: "Builds" });

  await page.reload();
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavBuckets").click();
  await expect(page.getByRole("textbox", { name: "Purple bucket name" })).toHaveValue("Research");
  await expect(page.getByRole("textbox", { name: "Cyan bucket name" })).toHaveValue("Builds");
});

test("bucket handles reorder with mouse and touch pointers, persist, and cancel safely", async ({ page, context }, testInfo) => {
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavBuckets").click();
  const blueHandle = page.getByRole("button", { name: "Reorder Blue bucket" });
  const orangeRow = page.locator('[data-bucket-color="orange"]');

  // Escape restores the pre-pickup order.
  await blueHandle.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(page.locator(".settingsBucketNameDefault").first()).toHaveText("Blue");
  await expect(blueHandle).toBeFocused();

  const start = await blueHandle.boundingBox();
  const target = await orangeRow.boundingBox();
  expect(start).not.toBeNull();
  expect(target).not.toBeNull();
  const x = start!.x + start!.width / 2;
  const y = start!.y + start!.height / 2;
  const endY = target!.y + 2;
  if (testInfo.project.name === "mobile") {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: endY, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, endY, { steps: 8 });
    await page.mouse.up();
  }
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.bucketOrder)
    .toEqual(["purple", "yellow", "red", "green", "blue", "orange", "cyan", "pink"]);
  await page.reload();
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavBuckets").click();
  await expect(page.locator(".settingsBucketNameDefault")).toHaveText(["Purple", "Yellow", "Red", "Green", "Blue", "Orange", "Cyan", "Pink"]);
});

test("reorder motion honors reduced-motion preferences", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavBuckets").click();
  await expect(page.locator(".settingsBucketNameRow").first()).toHaveCSS("transition-duration", "0s");
  await page.locator("#settingsCloseButton").click();
  await expect(page.locator(".sessionBarTab").first()).toHaveCSS("transition-duration", "0s");
});

test("mobile header Preferences opens the category list", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile");
  await page.goto("/");
  await page.locator("#settingsButton").evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.locator("#settingsPanel")).toBeVisible();
  await expect(page.locator("#settingsNavigation")).toBeVisible();
  await expect(page.locator("#settingsContent")).toBeHidden();
  await expect(page.locator("#settingsBackButton")).toBeHidden();
});

test("mobile settings drills into one page and Escape returns before closing", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile");
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");

  const panel = page.locator("#settingsPanel");
  await expect(panel).toBeVisible();
  await expect(page.locator("#settingsNavigation")).toBeVisible();
  await expect(page.locator("#settingsContent")).toBeHidden();
  await expect(page.locator("#settingsBackButton")).toBeHidden();

  await page.locator("#settingsNavBuckets").click();
  await expect(page.locator("#settingsNavigation")).toBeHidden();
  await expect(page.locator("#settingsContent")).toBeVisible();
  await expect(page.locator("#settingsBackButton")).toBeVisible();
  await expect(page.locator("#settingsBackButton")).toHaveAttribute("aria-label", "Back to preferences categories");
  await expect(page.locator("#settingsMobileTitle")).toHaveText("Buckets");
  await expect(page.locator("#settingsPageBuckets")).toContainText("across all sessions");
  await expect(page.getByRole("group", { name: "Bucket names and display order" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.locator("#settingsNavigation")).toBeVisible();
  await expect(page.locator("#settingsContent")).toBeHidden();
  await expect(panel).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});
