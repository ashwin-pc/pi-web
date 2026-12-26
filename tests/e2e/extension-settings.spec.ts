import { expect, test } from "@playwright/test";
import type { WebSettingsSchema } from "../../src/app/types.js";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";

const schemas: WebSettingsSchema[] = [
  { id: "suggested-reply.settings", title: "Suggested reply", schemaVersion: 1, placement: { page: "composer" }, fields: [{ key: "model", type: "text", label: "Model for suggestions", default: "fast" }] },
  { id: "dictation.settings", title: "Dictation", schemaVersion: 1, placement: { page: "composer" }, fields: [{ key: "enabled", type: "toggle", label: "Enable dictation", default: true }] },
  { id: "recap.settings", title: "Recap", schemaVersion: 1, fields: [{ key: "hours", type: "number", label: "Catch up after hours", default: 4 }] },
  { id: "workers.categories", title: "Worker categories", schemaVersion: 1, placement: { page: "new-sessions" }, fields: [{ key: "categories", type: "list", label: "Categories", itemFields: [{ key: "name", type: "text", label: "Category name" }, { key: "model", type: "text", label: "Worker model" }, { key: "enabled", type: "toggle", label: "Category enabled", default: true }] }, { key: "model", type: "select", label: "Default category", optionsFromField: "categories.model" }] },
];
const retained: WebSettingsSchema = { id: "unloaded.settings", title: "Unloaded example", schemaVersion: 1, fields: [{ key: "value", type: "text", label: "Retained value" }] };

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset", { data: { settingsSchemas: [...schemas, retained] } });
  const settings = await (await page.request.get("/api/settings")).json();
  for (const schema of schemas) {
    const existing = settings.settings.extensions?.[schema.id];
    if (existing) await page.request.post(`/api/settings/extensions/${schema.id}/reset`, { data: { expectedRevision: existing.revision } });
  }
  const response = await page.request.patch("/api/settings/extensions/unloaded.settings", { data: { values: { value: "keep me" }, expectedRevision: settings.settings.extensions?.[retained.id]?.revision ?? 0 } });
  expect(response.ok()).toBe(true);
  await page.request.post("/api/mock/reset", { data: { settingsSchemas: schemas } });
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
});

test("places ordered extension sections after core settings and saves through the existing API", async ({ page }) => {
  await page.locator("#settingsNavComposer").click();
  const sections = page.locator("#settingsPageComposer > .settingsSection");
  await expect(sections.locator("h4")).toHaveText(["Behavior", "Dictation", "Suggested reply"]);
  const dictation = page.locator('[data-extension-settings-id="dictation.settings"]');
  await expect(dictation.getByRole("checkbox", { name: "Enable dictation", exact: true })).toBeChecked();
  const suggested = page.locator('[data-extension-settings-id="suggested-reply.settings"]');
  await suggested.getByRole("textbox", { name: "Model for suggestions" }).fill("smart");
  const saving = page.waitForResponse(response => response.request().method() === "PATCH" && response.url().includes("/api/settings/extensions/"));
  await suggested.getByRole("button", { name: "Save", exact: true }).click();
  const saved = await saving;
  expect(saved.url()).toContain("suggested-reply.settings");
  expect(saved.ok(), await saved.text()).toBe(true);
  await expect.poll(async () => (await (await page.request.get("/api/settings")).json()).settings.extensions?.[schemas[0].id]?.values.model).toBe("smart");
  await expect(suggested.locator(".extSettingsSourceTag")).toHaveText("suggested-reply");
  await expect(suggested.locator(".extSettingsSourceTag")).toHaveAccessibleName("suggested-reply, health unavailable. Open System status, Extensions");
  const scrollTop = await page.locator("#settingsContent").evaluate(node => node.scrollTop);
  await suggested.locator(".extSettingsSourceTag").click();
  await expect(page.locator('#systemStatusCard [data-status-item="extensions"]')).toBeVisible();
  await expect(page.locator("#systemStatusExtensionLinks").getByRole("button", { name: "unloaded.settings · Not loaded › Settings", exact: true })).toBeVisible();
  await page.locator("#systemStatusClose").click();
  await expect(suggested.locator(".extSettingsSourceTag")).toBeFocused();
  expect(await page.locator("#settingsContent").evaluate(node => node.scrollTop)).toBe(scrollTop);
});

test("keeps older extensions in own entries and retains unloaded data with reset", async ({ page }) => {
  const entries = page.locator("#extensionSettingsNavigation .settingsNavTitle");
  await expect(entries).toHaveText(["Recap", "Not loaded"]);
  await expect(page.locator('[data-settings-page-target="extensions"]')).toHaveCount(0);
  await page.locator('[data-settings-page-target="extension:recap.settings"]').click();
  await expect(page.getByRole("spinbutton", { name: "Catch up after hours" })).toBeVisible();
  if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
  await page.locator('[data-settings-page-target="extension:not-loaded"]').click();
  const retainedSection = page.locator('[data-extension-settings-id="unloaded.settings"]');
  await expect(retainedSection).toContainText("1 value retained");
  await expect(retainedSection.locator("input, select, textarea")).toHaveCount(0);
  await expect(retainedSection.locator(".extSettingsSourceTag")).toContainText("Not loaded");
  await retainedSection.getByRole("button", { name: "Reset", exact: true }).click();
  await expect.poll(async () => (await (await page.request.get("/api/settings")).json()).settings.extensions?.[retained.id]).toBeUndefined();
  await expect(page.locator('[data-settings-page-target="extension:not-loaded"]')).toHaveCount(0);
});

test("search finds individual controls, shows their location, and jumps with keyboard focus and highlight", async ({ page }) => {
  const search = page.locator("#settingsSearchInput");
  await search.fill("loading animation");
  const builtIn = page.locator(".settingsSearchResult").filter({ hasText: "Loading animation" });
  await expect(builtIn).toContainText("Appearance › Interface");
  await search.press("ArrowDown");
  await expect(builtIn).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#settingLoadingAnimationSelect")).toBeFocused();
  await expect(page.locator(".settingsSearchHighlight")).toContainText("Loading animation");
  if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
  await search.fill("model for suggestions");
  await expect(page.locator(".settingsSearchResult")).toHaveCount(1);
  await expect(page.locator(".settingsSearchResult")).toContainText("Composer › Suggested reply");
  await search.press("Enter");
  await expect(page.locator("#settingsPageComposer")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Model for suggestions" })).toBeFocused();
  await expect(page.locator(".settingsSearchHighlight")).toContainText("Model for suggestions");
  if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
  await search.fill("");
  await page.locator("#settingsNavNewSessions").click();
  const workers = page.locator('[data-extension-settings-id="workers.categories"]');
  await workers.getByRole("button", { name: "+ Add category", exact: true }).click();
  await workers.getByRole("textbox", { name: "Category name", exact: true }).fill("Fast workers");
  await workers.getByRole("textbox", { name: "Worker model", exact: true }).fill("fast");
  await workers.locator(".extAccHead").click();
  await expect(workers.getByRole("textbox", { name: "Worker model", exact: true })).toHaveCount(0);
  if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
  await search.fill("worker model");
  await expect(page.locator(".settingsSearchResult").first()).toContainText("Worker model");
  await search.press("Enter");
  await expect(page.locator("#settingsPageNewSessions")).toBeVisible();
  await expect(workers.getByRole("textbox", { name: "Worker model", exact: true })).toBeFocused();
  await expect(page.locator(".settingsSearchHighlight")).toContainText("Worker model");
  await expect(page.locator(".settingsSearchHighlight")).not.toContainText("Category name");
  if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
  await search.fill("cyan bucket name");
  await expect(page.locator(".settingsSearchResult")).toContainText("Cyan bucket name");
  await search.press("Enter");
  await expect(page.getByRole("textbox", { name: "Cyan bucket name", exact: true })).toBeFocused();
});

test("list-field search distinguishes item fields from default references with the same key", async ({ page }) => {
  // The shared fixture's top-level reference and nested item field both use "model".
  await page.locator("#settingsNavNewSessions").click();
  const section = page.locator('[data-extension-settings-id="workers.categories"]');
  await section.getByRole("button", { name: "+ Add category", exact: true }).click();
  await section.getByRole("textbox", { name: "Category name", exact: true }).fill("Fast workers");
  await section.getByRole("textbox", { name: "Worker model", exact: true }).fill("fast");
  await section.locator(".extAccHead").click();
  await expect(section.getByRole("textbox", { name: "Worker model", exact: true })).toHaveCount(0);
  const search = page.locator("#settingsSearchInput");
  if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
  await search.fill("worker model");
  const itemResult = page.locator(".settingsSearchResult").filter({ has: page.getByText("Worker model", { exact: true }) });
  await expect(itemResult).toHaveCount(1);
  await itemResult.click();
  await expect(section.getByRole("textbox", { name: "Worker model", exact: true })).toBeFocused();
  await expect(page.locator(".settingsSearchHighlight")).toContainText("Worker model");
  await expect(section.locator(".extAccStar")).not.toHaveClass(/\bon\b/);
  if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
  await search.fill("default category");
  await expect(page.locator(".settingsSearchResult")).toHaveCount(1);
  await search.press("Enter");
  await expect(section.locator(".extAccStar")).toBeFocused();
  await expect(section.locator(".extAccStar")).toHaveClass(/settingsSearchHighlight/);
  await expect(section.locator(".extAccStar")).not.toHaveClass(/\bon\b/);
});

test("list-field search falls back to its group without creating an item", async ({ page }) => {
  await page.locator("#settingsSearchInput").fill("worker model");
  await page.locator("#settingsSearchInput").press("Enter");
  await expect(page.locator(".settingsSearchHighlight")).toContainText("Categories");
  await expect(page.locator('[data-extension-settings-id="workers.categories"] .extAccRow')).toHaveCount(0);
});

test("search finds Workspace trust even without trusted workspaces", async ({ page }) => {
  await page.locator("#settingsSearchInput").fill("workspace trust");
  const result = page.locator(".settingsSearchResult").filter({ hasText: "Workspace trust" });
  await expect(result.first()).toBeVisible();
  await result.first().click();
  await expect(page.locator("#settingsPageWorkspaceTrust")).toBeVisible();
  await expect(page.locator("#workspaceExtensionTrustSettings")).toHaveClass(/settingsSearchHighlight/);
});

test("list controls name their field and row, including default stars", async ({ page }) => {
  await page.locator("#settingsNavNewSessions").click();
  const section = page.locator('[data-extension-settings-id="workers.categories"]');
  await section.getByRole("button", { name: "+ Add category", exact: true }).click();
  await section.getByRole("textbox", { name: "Category name", exact: true }).fill("fast");
  await section.getByRole("textbox", { name: "Worker model", exact: true }).fill("fast");
  await section.getByRole("button", { name: "Save", exact: true }).click();
  await expect(section.getByRole("button", { name: "Edit Categories: fast", exact: true })).toBeVisible();
  await expect(section.getByRole("button", { name: "Make default Default category: fast", exact: true })).toHaveCount(2);
  await expect(section.getByRole("button", { name: "Delete Categories item: fast", exact: true })).toBeVisible();
});

test("editing a list title updates its header and action labels without redrawing on blur", async ({ page }) => {
  await page.locator("#settingsNavNewSessions").click();
  const section = page.locator('[data-extension-settings-id="workers.categories"]');
  await section.getByRole("button", { name: "+ Add category", exact: true }).click();
  const title = section.getByRole("textbox", { name: "Category name", exact: true });
  const header = section.locator(".extAccName");
  await expect(header).toHaveText("(unnamed)");
  await title.evaluate(node => { node.dataset.blurIdentity = "original"; });
  for (const value of ["Fast workers", "Renamed workers", ""]) {
    await title.fill(value);
    await title.press("Tab");
    const name = value || "(unnamed)";
    await expect(header).toHaveText(name);
    await expect(section.getByRole("button", { name: "Edit Categories: " + name, exact: true })).toBeVisible();
    await expect(section.getByRole("button", { name: "Make default Default category: " + name, exact: true })).toHaveCount(2);
    await expect(section.getByRole("button", { name: "Delete Categories item: " + name, exact: true })).toBeVisible();
    await expect(title).toHaveAttribute("data-blur-identity", "original");
  }
});

test("narrow pages hint swipe-back, follow the finger, and never commit a cancelled swipe", async ({ page, context }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator("#settingsNavComposer").click();
  await expect(page.locator(".settingsSwipeHint")).toBeVisible();
  const box = (await page.locator("#settingsContent").boundingBox())!;
  const x = box.x + 40;
  const y = box.y + 12;
  const cdp = await context.newCDPSession(page);
  const start = async () => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + 150, y, id: 1 }] });
    await expect(page.locator("#settingsContent")).toHaveCSS("transform", /matrix\(1, 0, 0, 1, 150, 0\)/);
  };
  await start();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  await expect(page.locator("#settingsContent")).toBeVisible();
  await expect(page.locator("#settingsNavigation")).toBeHidden();
  await expect(page.locator("#settingsContent")).toHaveCSS("transform", "none");
  await start();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(page.locator("#settingsNavigation")).toBeVisible();
});

test("schema updates preserve a focused draft on placed sections", async ({ page }) => {
  await page.locator("#settingsNavComposer").click();
  const input = page.getByRole("textbox", { name: "Model for suggestions" });
  await input.fill("unfinished draft");
  await page.request.post("/api/mock/event", { data: { type: "web_settings_schemas_changed", webSettingsSchemas: schemas } });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("unfinished draft");
});
