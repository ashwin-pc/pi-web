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
  await page.locator("#settingsNavNewSessions").click();
  await expect(select(page)).toBeVisible();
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

  await openHelperModel(page, models);
  await expect(select(page)).toHaveValue("mock:small");

  await select(page).selectOption("");
  await expect.poll(() => saved(page)).toEqual({});
});

test("a chosen model that is no longer offered stays shown, and says so", async ({ page }) => {
  await page.request.patch("/api/settings", { data: { helper: { model: { provider: "gone", id: "retired" } } } });
  await openHelperModel(page, [{ provider: "mock", id: "small", name: "Mock Small" }]);
  await expect(select(page)).toHaveValue("gone:retired");
  await expect(select(page).locator("option")).toHaveText(["Each session's own model", "gone/retired (not available)", "Mock Small"]);
  // The row fits the page it is on.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
