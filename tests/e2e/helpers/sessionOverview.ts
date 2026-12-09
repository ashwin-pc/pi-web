import { expect, type Page } from "@playwright/test";
/** Secondary controls are always visible on desktop and disclosed on phones. */
export async function showOverviewOptions(page: Page) {
  const options = page.getByRole("button", { name: "Options", exact: true, includeHidden: true });
  await expect(options).toBeAttached();
  if (await options.isVisible() && await options.getAttribute("aria-expanded") === "false") await options.click();
}
/** Legacy lane-board scenarios now enter the one canonical overview. */
export async function openAllLaneOverview(page: Page) {
  const overview = page.getByRole("region", { name: "Session overview", exact: true });
  if (!await overview.isVisible()) await page.getByRole("button", { name: /^Session overview — / }).click();
  await expect(overview).toBeVisible();
  await page.getByRole("tab", { name: "Pinned", exact: true }).click();
  await showOverviewOptions(page);
  const read = page.getByRole("button", { name: "Show read", exact: true }); if (await read.getAttribute("aria-pressed") !== "true") await read.click();
  await page.getByRole("button", { name: "List", exact: true }).click();
}
