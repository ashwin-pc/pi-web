import { expect, test } from "@playwright/test";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test("desktop Preferences and System use scoped navigation and focused pages", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop");
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("pi-web.layout.panel-width.settings", "380px"));
  await openSessionDrawerFooterAction(page, "Preferences");

  const panel = page.locator("#settingsPanel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-scope", "preferences");
  await expect(panel.getByRole("heading", { name: "Preferences" })).toBeVisible();
  await expect(page.locator("#settingsNavigation")).toBeVisible();
  await expect(page.locator("#settingsNavDiagnostics")).toBeHidden();
  await expect(page.locator("#settingsNavAccess")).toBeHidden();
  await expect(page.locator("#settingsNavExtensions")).toBeVisible();
  await expect(page.locator("#settingsNavBuckets")).toBeVisible();
  await expect(page.locator("#settingsPageAppearance")).toBeVisible();
  await expect(page.locator("#settingsPageNotifications")).toBeHidden();
  await expect(page.locator("#settingsNavAppearance")).toHaveAttribute("aria-current", "page");

  await page.locator("#settingsNavNotifications").click();
  await expect(page.locator("#settingsPageAppearance")).toBeHidden();
  await expect(page.locator("#settingsPageNotifications")).toBeVisible();
  await expect(page.locator("#settingRunNotificationsCheckbox")).toBeVisible();
  await expect(page.locator("#settingsNavNotifications")).toHaveAttribute("aria-current", "page");

  await page.locator("#settingsCloseButton").click();
  await openSessionDrawerFooterAction(page, "System");
  await expect(panel).toHaveAttribute("data-scope", "system");
  await expect(panel.locator(".settingsDesktopTitle")).toBeVisible();
  await expect(page.locator("#settingsNavAppearance")).toBeHidden();
  await expect(page.locator("#settingsNavBuckets")).toBeHidden();
  await expect(page.locator("#settingsNavExtensions")).toBeHidden();
  await expect(page.locator("#settingsNavExtensionHealth")).toBeVisible();
  await page.locator("#settingsSearchInput").fill("debug report");
  await expect(page.locator("#settingsNavDiagnostics")).toBeVisible();
  await page.locator("#settingsSearchInput").press("Enter");
  await expect(page.locator("#settingsPageDiagnostics")).toBeVisible();
  await expect(page.locator("#openDebugDiagnosticsButton")).toBeVisible();

  const panelBox = await panel.boundingBox();
  const navigationBox = await page.locator("#settingsNavigation").boundingBox();
  const contentBox = await page.locator("#settingsContent").boundingBox();
  expect(panelBox?.width).toBeGreaterThanOrEqual(680);
  expect(navigationBox?.x).toBeLessThan(contentBox?.x ?? 0);
});

test("global Buckets page reorders, renames, persists, and propagates to bucket controls", async ({ page }, testInfo) => {
  const selectSettingsPage = async (selector: string) => {
    if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
    await page.locator(selector).click();
  };
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsSearchInput").fill("global sessions organization");
  await expect(page.locator("#settingsNavBuckets")).toBeVisible();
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

test("bucket owners survive delayed rename acknowledgements and reconcile remote state after cancel or blur", async ({ page }) => {
  const frames: string[] = [];
  page.on("websocket", socket => socket.on("framereceived", frame => frames.push(String(frame.payload))));
  await page.goto("/"); await openSessionDrawerFooterAction(page, "Preferences"); await page.locator("#settingsNavBuckets").click();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let accepted!: () => void; const saved = new Promise<void>(resolve => { accepted = resolve; }); let intercepted = false;
  await page.route("**/api/session-ui-state", async route => {
    if (!intercepted && route.request().method() === "PATCH" && route.request().postDataJSON()?.bucketLabels?.cyan === "Builds") {
      intercepted = true; const response = await route.fetch(); accepted(); await gate; await route.fulfill({ response });
    } else await route.continue();
  });
  const cyan = page.getByRole("textbox", { name: "Cyan bucket name" }); const handle = page.getByRole("button", { name: "Reorder Builds bucket" });
  try {
    await cyan.fill("Builds"); await cyan.press("Tab"); await saved; await handle.focus(); await page.keyboard.press("Space");
    await expect(handle).toHaveAttribute("aria-pressed", "true");
  } finally { release(); }
  await expect(page.locator("#settingsStatus")).toContainText("Bucket names saved");
  await expect(handle).toBeFocused(); await expect(handle).toHaveAttribute("aria-pressed", "true");
  for (let index = 0; index < 6; index++) await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Space"); await expect(page.locator("#settingsStatus")).toContainText("Bucket order saved");
  await expect(handle).toBeFocused(); await expect(page.locator(".settingsBucketNameDefault").first()).toHaveText("Cyan");

  const noOpOrder = ["pink", "blue", "purple", "yellow", "red", "green", "orange", "cyan"];
  await page.keyboard.press("Space");
  await seedSessionUiState(page, { bucketLabels: { cyan: "Builds", purple: "Remote no-op drop" }, bucketOrder: noOpOrder });
  await expect.poll(() => frames.some(frame => frame.includes("Remote no-op drop"))).toBe(true);
  await page.keyboard.press("Space");
  await expect.poll(() => page.locator(".settingsBucketNameRow").evaluateAll(rows => rows.map(row => row.getAttribute("data-bucket-color")))).toEqual(noOpOrder);
  await expect(handle).toBeFocused(); await expect(handle).not.toHaveAttribute("aria-pressed", "true");

  const remoteOrder = ["pink", "purple", "yellow", "red", "green", "orange", "cyan", "blue"];
  await page.keyboard.press("Space"); await page.keyboard.press("ArrowUp");
  await seedSessionUiState(page, { bucketLabels: { cyan: "Builds", purple: "Remote while grabbed" }, bucketOrder: remoteOrder });
  await expect.poll(() => frames.some(frame => frame.includes("Remote while grabbed"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Purple bucket name" })).toHaveValue("Remote while grabbed");
  await expect.poll(() => page.locator(".settingsBucketNameRow").evaluateAll(rows => rows.map(row => row.getAttribute("data-bucket-color")))).toEqual(remoteOrder);
  await expect(handle).toBeFocused(); await expect(handle).not.toHaveAttribute("aria-pressed", "true"); await expect(page.locator("#settingsPanel")).toBeVisible();

  const blurOrder = [...remoteOrder].reverse();
  await page.keyboard.press("Space"); await page.keyboard.press("ArrowUp");
  await seedSessionUiState(page, { bucketLabels: { cyan: "Builds", purple: "Remote after blur" }, bucketOrder: blurOrder });
  await expect.poll(() => frames.some(frame => frame.includes("Remote after blur"))).toBe(true);
  await page.locator("#settingsCloseButton").focus();
  await expect(page.getByRole("textbox", { name: "Purple bucket name" })).toHaveValue("Remote after blur");
  await expect.poll(() => page.locator(".settingsBucketNameRow").evaluateAll(rows => rows.map(row => row.getAttribute("data-bucket-color")))).toEqual(blurOrder);
  await expect(page.locator("#settingsCloseButton")).toBeFocused(); await expect(handle).not.toHaveAttribute("aria-pressed", "true");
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
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavBuckets").click();
  // Retained row controllers read the current preference at gesture start.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const row = page.locator(".settingsBucketNameRow").first();
  await expect(row).toHaveCSS("transition-duration", "0s");
  const rect = await row.locator(".settingsBucketDragHandle").boundingBox(); expect(rect).not.toBeNull();
  await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2); await page.mouse.down();
  await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2 + 20);
  await expect.poll(() => row.evaluate(element => element.style.transform)).toContain("translateY");
  expect(await row.evaluate(element => element.style.transform)).not.toContain("scale"); await page.mouse.up();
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
