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
  const originalHandle = await page.getByRole("button", { name: "Reorder Cyan bucket" }).elementHandle();
  const firstRow = page.locator(".settingsBucketNameRow").first();
  const live = page.locator("#settingBucketNames [aria-live=polite]");
  let firstRowTop = 0;
  try {
    await cyan.fill("Builds"); await cyan.press("Tab"); await saved; await handle.focus();
    firstRowTop = await firstRow.evaluate(row => row.getBoundingClientRect().top);
    await page.keyboard.press("Space");
    await expect(handle).toHaveAttribute("aria-pressed", "true");
  } finally { release(); }
  await expect(page.locator("#settingsStatus")).toContainText("Bucket names saved");
  await expect(page.locator("#settingsNavBuckets .settingsNavSummary")).toHaveText("1 custom");
  await expect(page.locator('#settingDefaultBucketColorSelect option[value="cyan"]')).toHaveText("Builds");
  await expect(handle).toBeFocused(); await expect(handle).toHaveAttribute("aria-pressed", "true");
  expect(await handle.evaluate((element, original) => element === original, originalHandle)).toBe(true);
  await expect(live).toHaveText("Builds bucket picked up.");
  // Clip visually, rather than hide from assistive technology or clear the announcement.
  await expect(live).toHaveCSS("position", "absolute");
  await expect(live).toHaveCSS("clip-path", "inset(50%)");
  expect(await firstRow.evaluate(row => row.getBoundingClientRect().top)).toBeCloseTo(firstRowTop, 1);
  for (let index = 0; index < 6; index++) await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Space"); await expect(page.locator("#settingsStatus")).toContainText("Bucket order saved");
  await expect(handle).toBeFocused(); await expect(page.locator(".settingsBucketNameDefault").first()).toHaveText("Cyan");
  await expect(live).toHaveText("Builds bucket dropped.");
  await expect(live).toHaveCSS("clip-path", "inset(50%)");
  expect(await firstRow.evaluate(row => row.getBoundingClientRect().top)).toBeCloseTo(firstRowTop, 1);
  await expect(page.locator("#settingsNavBuckets .settingsNavSummary")).toHaveText("1 custom · Custom order");
  await expect(page.locator("#settingDefaultBucketColorSelect option").nth(1)).toHaveText("Builds");
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.bucketOrder)
    .toEqual(["cyan", "blue", "purple", "yellow", "red", "green", "orange", "pink"]);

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

test("clean focused bucket input follows remote canonical changes without becoming a draft", async ({ page }) => {
  const frames: string[] = [];
  page.on("websocket", socket => socket.on("framereceived", frame => frames.push(String(frame.payload))));
  await page.goto("/"); await openSessionDrawerFooterAction(page, "Preferences"); await page.locator("#settingsNavBuckets").click();
  const cyan = page.getByRole("textbox", { name: "Cyan bucket name" });
  const original = await cyan.elementHandle();
  await cyan.focus();
  const remoteOrder = ["cyan", "blue", "purple", "yellow", "red", "green", "orange", "pink"];
  await seedSessionUiState(page, { bucketLabels: { cyan: "Remote clean" }, bucketOrder: remoteOrder });
  await expect(cyan).toHaveValue("Remote clean"); await expect(cyan).toBeFocused();
  expect(await cyan.evaluate((element, old) => element === old, original)).toBe(true);
  await expect(page.getByRole("button", { name: "Reorder Remote clean bucket" })).toBeVisible();
  await expect(page.locator(".settingsBucketNameDefault").first()).toHaveText("Cyan");
  await cyan.evaluate(input => input.setSelectionRange(2, 4));
  await seedSessionUiState(page, { bucketLabels: { cyan: "Remote clean", purple: "Other update" } });
  await expect(page.getByRole("textbox", { name: "Purple bucket name" })).toHaveValue("Other update");
  expect(await cyan.evaluate(input => [input.selectionStart, input.selectionEnd])).toEqual([2, 4]);
  await cyan.fill("Local draft");
  await seedSessionUiState(page, { bucketLabels: { cyan: "Remote dirty" }, bucketOrder: [...remoteOrder].reverse() });
  await expect.poll(() => frames.some(frame => frame.includes("Remote dirty"))).toBe(true);
  await expect(cyan).toHaveValue("Local draft"); await expect(cyan).toBeFocused();
  await cyan.press("Tab");
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.bucketLabels.cyan).toBe("Local draft");
});

test("default-name commit normalizes the editor before a late acknowledgement", async ({ page }) => {
  await seedSessionUiState(page, { bucketLabels: { cyan: "Custom before default" } });
  await page.goto("/"); await openSessionDrawerFooterAction(page, "Preferences"); await page.locator("#settingsNavBuckets").click();
  let release!: () => void; let accepted!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const saved = new Promise<void>(resolve => { accepted = resolve; });
  let intercepted = false;
  await page.route("**/api/session-ui-state", async route => {
    if (!intercepted && route.request().method() === "PATCH" && route.request().postDataJSON()?.bucketLabels) {
      intercepted = true; const response = await route.fetch(); accepted(); await gate; await route.fulfill({ response });
    } else await route.continue();
  });
  const cyan = page.getByRole("textbox", { name: "Cyan bucket name" }); const original = await cyan.elementHandle();
  try {
    await cyan.fill("Cyan"); await cyan.press("Tab"); await saved; await cyan.focus();
    await expect(cyan).toHaveValue("");
  } finally { release(); }
  await expect(page.locator("#settingsStatus")).toContainText("Bucket names saved");
  await expect(page.locator("#settingsNavBuckets .settingsNavSummary")).toHaveText("Names and display order");
  await expect(page.locator('#settingDefaultBucketColorSelect option[value="cyan"]')).toHaveText("Cyan");
  await expect(cyan).toBeFocused();
  expect(await cyan.evaluate((element, old) => element === old, original)).toBe(true);
  await seedSessionUiState(page, { bucketLabels: { cyan: "After default" } });
  await expect(cyan).toHaveValue("After default"); await expect(cyan).toBeFocused();
});

test("default bucket select retains option identity until canonical changes can flush on blur", async ({ page }, testInfo) => {
  await page.goto("/"); await openSessionDrawerFooterAction(page, "Preferences"); await page.locator("#settingsNavBuckets").click();
  let release!: () => void; let accepted!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const saved = new Promise<void>(resolve => { accepted = resolve; });
  let intercepted = false;
  await page.route("**/api/session-ui-state", async route => {
    if (!intercepted && route.request().method() === "PATCH" && route.request().postDataJSON()?.bucketLabels?.cyan === "Builds") {
      intercepted = true; const response = await route.fetch(); accepted(); await gate; await route.fulfill({ response });
    } else await route.continue();
  });
  const select = page.locator("#settingDefaultBucketColorSelect");
  let option: Awaited<ReturnType<typeof select.elementHandle>> = null;
  try {
    await page.getByRole("textbox", { name: "Cyan bucket name" }).fill("Builds");
    await page.getByRole("textbox", { name: "Cyan bucket name" }).press("Tab"); await saved;
    if (testInfo.project.name === "mobile") await page.locator("#settingsBackButton").click();
    await page.locator("#settingsNavNewSessions").click();
    await expect(select.locator('option[value="cyan"]')).toHaveText("Builds");
    await select.focus();
    option = await select.locator('option[value="cyan"]').elementHandle();
  } finally { release(); }
  await expect(page.locator("#settingsStatus")).toContainText("Bucket names saved");
  expect(await select.locator('option[value="cyan"]').evaluate((element, old) => element === old, option)).toBe(true);
  const selectedValue = await select.inputValue(); await select.focus();
  const remoteOrder = ["cyan", "blue", "purple", "yellow", "red", "green", "orange", "pink"];
  await seedSessionUiState(page, { bucketLabels: { cyan: "Remote option" }, bucketOrder: remoteOrder });
  await expect(page.getByRole("textbox", { name: "Cyan bucket name", includeHidden: true })).toHaveValue("Remote option");
  await expect(select).toBeFocused(); await expect(select).toHaveValue(selectedValue);
  expect(await select.locator('option[value="cyan"]').evaluate((element, old) => element === old, option)).toBe(true);
  await expect(select.locator('option[value="cyan"]')).toHaveText("Builds");
  await select.press("Tab");
  await expect(select.locator('option[value="cyan"]')).toHaveText("Remote option");
  await expect(select.locator("option").nth(1)).toHaveAttribute("value", "cyan");
  await expect(select).toHaveValue(selectedValue);
});

test("bucket controls enable with canonical rows after delayed preference startup", async ({ page }) => {
  let release!: () => void; let requested!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const reading = new Promise<void>(resolve => { requested = resolve; });
  await page.route("**/api/state*", async route => {
    const response = await route.fetch(); const data = await response.json();
    delete data.sessionUiState;
    await route.fulfill({ response, json: data });
  });
  await page.route("**/api/session-ui-state", async route => {
    if (route.request().method() === "GET") { requested(); await gate; await route.continue(); }
    else await route.continue();
  });
  await page.goto("/"); await reading;
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavBuckets").click();
  const cyan = page.getByRole("textbox", { name: "Cyan bucket name" });
  try {
    await expect(cyan).toBeDisabled();
    await expect(page.getByRole("button", { name: "Reorder Cyan bucket" })).toBeDisabled();
    await seedSessionUiState(page, { bucketLabels: { cyan: "Startup label" }, bucketOrder: ["cyan", "blue", "purple", "yellow", "red", "green", "orange", "pink"] });
  } finally { release(); }
  await expect(cyan).toBeEnabled(); await expect(cyan).toHaveValue("Startup label");
  await expect(page.getByRole("button", { name: "Reorder Startup label bucket" })).toBeEnabled();
  await expect(page.locator(".settingsBucketNameDefault").first()).toHaveText("Cyan");
});

test("bucket reconciliation preserves dirty input and releases keyboard ownership on Tab", async ({ page }) => {
  const frames: string[] = [];
  page.on("websocket", socket => socket.on("framereceived", frame => frames.push(String(frame.payload))));
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavBuckets").click();
  const cyan = page.getByRole("textbox", { name: "Cyan bucket name" });
  await cyan.fill("Uncommitted edit");
  await seedSessionUiState(page, { bucketLabels: { purple: "Remote while typing" } });
  await expect.poll(() => frames.some(frame => frame.includes("Remote while typing"))).toBe(true);
  await expect(cyan).toHaveValue("Uncommitted edit");
  await expect(cyan).toBeFocused();
  await cyan.press("Tab");
  await expect(page.getByRole("textbox", { name: "Purple bucket name" })).toHaveValue("Remote while typing");
  const handle = page.getByRole("button", { name: "Reorder Uncommitted edit bucket" });
  for (const key of ["Tab", "Shift+Tab"]) {
    await handle.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press(key);
    await expect(handle).not.toHaveAttribute("aria-pressed", "true");
    await expect(handle).not.toBeFocused();
    await expect(page.locator(".settingsBucketNameDefault")).toHaveText(["Blue", "Purple", "Yellow", "Red", "Green", "Orange", "Cyan", "Pink"]);
  }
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

test("pointer settling cannot clear a newer keyboard gesture", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavBuckets").click();
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  const handle = page.getByRole("button", { name: "Reorder Blue bucket" });
  const row = page.locator('[data-bucket-color="blue"]');
  const rect = await handle.boundingBox(); expect(rect).not.toBeNull();
  await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2);
  await page.mouse.down(); await page.mouse.up();
  await expect(row).toHaveClass(/isSettling/);
  await page.clock.runFor(90);
  await handle.focus(); await page.keyboard.press("Space");
  await expect(row).not.toHaveClass(/isSettling/);
  await page.keyboard.press("ArrowDown");
  await expect(handle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".settingsBucketNameDefault").nth(1)).toHaveText("Blue");
  await page.clock.runFor(180);
  await expect(handle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".settingsBucketNameDefault").nth(1)).toHaveText("Blue");
  await page.keyboard.press("Escape");
  // A different row also accepts a real pointer pickup before the old deadline.
  const restored = await handle.boundingBox(); expect(restored).not.toBeNull();
  await page.mouse.move(restored!.x + restored!.width / 2, restored!.y + restored!.height / 2);
  await page.mouse.down(); await page.mouse.up();
  await expect(row).toHaveClass(/isSettling/);
  await page.clock.runFor(90);
  const purple = page.getByRole("button", { name: "Reorder Purple bucket" });
  const start = await purple.boundingBox(); const target = await page.locator('[data-bucket-color="orange"]').boundingBox();
  expect(start).not.toBeNull(); expect(target).not.toBeNull();
  const x = start!.x + start!.width / 2;
  await page.mouse.move(x, start!.y + start!.height / 2); await page.mouse.down();
  await expect(page.locator('[data-bucket-color="purple"]')).toHaveClass(/isDragging/);
  await page.clock.runFor(100);
  await page.mouse.move(x, target!.y + 2); await page.clock.runFor(16);
  await expect(page.locator('[data-bucket-color="purple"]')).toHaveClass(/isDragging/);
  await page.mouse.up(); await page.clock.runFor(180);
  await expect.poll(async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.bucketOrder)
    .toEqual(["blue", "yellow", "red", "green", "purple", "orange", "cyan", "pink"]);
  // Losing pointer capture cancels ownership and flushes current canonical UI.
  const current = await purple.boundingBox(); expect(current).not.toBeNull();
  await page.mouse.move(current!.x + current!.width / 2, current!.y + current!.height / 2);
  await page.mouse.down(); await purple.dispatchEvent("lostpointercapture");
  await expect(page.locator('[data-bucket-color="purple"]')).not.toHaveClass(/isDragging/);
  await page.mouse.up();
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
