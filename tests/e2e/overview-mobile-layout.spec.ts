import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";

for (const width of [390, 1280]) test(`overview Options discloses only secondary controls ${width}`, async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Explicit phone and desktop cases");
  await page.setViewportSize({ width, height: 844 });
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" }] });
  await seedOverviewHistory(page, { lane: "pinned", layout: "cards", showRead: true });
  await page.goto("/");
  const drawer = page.getByRole("region", { name: "Session overview", exact: true });
  const options = drawer.getByRole("button", { name: "Options", exact: true, includeHidden: true });
  const search = drawer.getByRole("searchbox", { name: "Search lanes" });
  const secondary = drawer.getByRole("button", { name: "Show read", exact: true, includeHidden: true });
  const create = drawer.getByRole("button", { name: "Create window", exact: true, includeHidden: true });
  await expect(drawer).toBeVisible();
  await expect(search).toBeVisible();
  await expect(drawer.getByRole("tab", { name: "Pinned", exact: true })).toBeVisible();
  await expect(page.locator("#statusBar > #sessionButton")).toBeVisible();
  if (width === 390) {
    await expect(options).toHaveAttribute("aria-expanded", "false");
    await expect(options).toHaveAttribute("title", "Options");
    await expect(options.locator("svg")).toBeVisible();
    const bounds = (await options.boundingBox())!;
    expect(bounds.width).toBeGreaterThanOrEqual(44); expect(bounds.height).toBeGreaterThanOrEqual(44);
    await expect(secondary).toBeHidden();
    await expect(create).toBeHidden();
    for (const name of ["Recents", "Close session overview"]) {
      const control = drawer.getByRole("button", { name, exact: true });
      await expect(control).toHaveAttribute("title", name);
      await expect(control.locator("svg")).toBeVisible();
      await expect(control.locator("span")).toBeHidden();
      const target = (await control.boundingBox())!;
      expect(target.width).toBeGreaterThanOrEqual(44); expect(target.height).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: ".pi/web/artifacts/overview-toolbar-icons-390.png" });
    await options.focus(); await options.press("Enter");
    await expect(options).toHaveAttribute("aria-expanded", "true");
    await expect(secondary).toBeVisible(); await expect(create).toBeVisible();
    await expect(drawer.getByRole("slider", { name: "Preview size" })).toBeVisible();
    await page.screenshot({ path: ".pi/web/artifacts/overview-options-only-open-390.png" });
    await options.press("Enter");
    await expect(options).toHaveAttribute("aria-expanded", "false");
    await expect(secondary).toBeHidden(); await expect(create).toBeHidden();
    await expect(search).toBeVisible(); await search.fill("mock");
    await expect(drawer.locator(".sessionLaneDrawerCard")).toBeVisible();
  } else {
    await expect(options).toBeHidden();
    for (const control of await drawer.locator(".sessionOverviewHeaderAction").all()) {
      await expect(control.locator("span")).toBeVisible(); await expect(control.locator("svg")).toBeHidden();
    }
    await expect(secondary).toBeVisible(); await expect(create).toBeVisible();
  }
});
