import { expect, test, type Page } from "@playwright/test";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";

const select = (page: Page) => page.locator("#settingHelperModelSelect");
const saved = async (page: Page) => (await (await page.request.get("/api/settings")).json()).settings.helper;

async function openHelperModel(page: Page, models: unknown[]) {
  // The Preferences list of models; the composer's own picker asks with a query and is left alone.
  await page.route("**/api/models", route => route.fulfill({ json: { ok: true, models } }));
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
  await page.locator("#settingsNavHelperModel").click();
  await expect(select(page)).toBeVisible();
}
const summary = (page: Page) => page.locator("#settingsNavHelperModel .settingsNavSummary");
async function backToList(page: Page) {
  if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", { data: { helper: { model: null } } });
});

test("the helper model is chosen in Preferences, kept across a reload, and cleared again", async ({ page }) => {
  const models = [{ provider: "mock", id: "small", name: "Mock Small" }, { provider: "mock", id: "large" }];
  await openHelperModel(page, models);
  // Nothing chosen means each session's own model.
  await expect(select(page).locator("option")).toHaveText(["Each session's own model", "Mock Small", "mock/large"]);
  await expect(select(page)).toHaveValue("");
  expect(await saved(page)).toEqual({});

  await select(page).selectOption("mock:small");
  await expect.poll(() => saved(page)).toEqual({ model: { provider: "mock", id: "small" } });
  // The list of pages says what is chosen, without opening the page.
  await backToList(page);
  await expect(summary(page)).toHaveText("Mock Small");

  await openHelperModel(page, models);
  await expect(select(page)).toHaveValue("mock:small");

  await select(page).selectOption("");
  await expect.poll(() => saved(page)).toEqual({});
  await backToList(page);
  await expect(summary(page)).toHaveText("Each session's own model");
});

test("the list of models is asked for again each time Preferences opens", async ({ page }) => {
  await openHelperModel(page, [{ provider: "mock", id: "small", name: "Mock Small" }]);
  await expect(select(page).locator("option")).toHaveText(["Each session's own model", "Mock Small"]);
  // A provider signed in since the last look appears without a reload.
  await page.locator("#settingsCloseButton").click();
  await page.unroute("**/api/models");
  await page.route("**/api/models", route => route.fulfill({ json: { ok: true, models: [{ provider: "mock", id: "small", name: "Mock Small" }, { provider: "new", id: "arrival", name: "New Arrival" }] } }));
  await openSessionDrawerFooterAction(page, "Preferences");
  await expect(select(page).locator("option")).toHaveText(["Each session's own model", "Mock Small", "New Arrival"]);
});

test("a chosen model that is no longer offered stays shown, and says so", async ({ page }) => {
  await page.request.patch("/api/settings", { data: { helper: { model: { provider: "gone", id: "retired" } } } });
  await openHelperModel(page, [{ provider: "mock", id: "small", name: "Mock Small" }]);
  await expect(select(page)).toHaveValue("gone:retired");
  await expect(select(page).locator("option")).toHaveText(["Each session's own model", "gone/retired (not available)", "Mock Small"]);
  // The row fits the page it is on.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
