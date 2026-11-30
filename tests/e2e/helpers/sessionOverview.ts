import { expect, type Page } from "@playwright/test";
/** Legacy lane-board scenarios now enter the one canonical overview. */
export async function openAllLaneOverview(page: Page) {
  const overview = page.getByRole("dialog", { name: "Session overview", exact: true });
  if (!await overview.isVisible()) await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await expect(overview).toBeVisible();
  await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  const read = page.getByRole("button", { name: "Show read", exact: true }); if (await read.getAttribute("aria-pressed") !== "true") await read.click();
  await page.getByRole("button", { name: "List", exact: true }).click();
}
