import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";

// Synthetic frontend route faults, not SDK transport or runtime evidence.
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { pinnedSessions: [{ id: "mock-current" }, { id: "mock-older" }] });
  await page.goto("/?sessionId=mock-current");
  await expect(page.locator("#messages")).toContainText("Can you add image attachments?");
});

for (const nextView of ["overview", "same-session return"] as const) {
  test(`a held rollback cannot overwrite a newer ${nextView}`, async ({ page }) => {
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    let captured!: () => void; const seen = new Promise<void>(resolve => { captured = resolve; });
    let delivered!: () => void; const done = new Promise<void>(resolve => { delivered = resolve; });
    await page.route(url => url.pathname === "/api/state" && url.searchParams.get("sessionId") === "mock-current", async route => {
      const response = await route.fetch(); captured(); await gate;
      await route.fulfill({ response }); delivered();
    });
    await page.route("**/api/sessions/open", async route => {
      if (route.request().postDataJSON()?.sessionId !== "mock-older") return route.continue();
      const response = await route.fetch(); const body: Record<string, unknown> = await response.json();
      await route.fulfill({ response, json: { ...body, sessionId: "unexpected-session" } });
    });
    try {
      await page.locator('.sessionBarTab[data-session-id="mock-older"] .sessionBarTabOpen').click(); await seen;
      if (nextView === "overview") await openAllLaneOverview(page);
      else {
        await page.locator('.sessionBarTab[data-session-id="mock-current"] .sessionBarTabOpen').click();
        await expect(page.locator("#messages")).toContainText("Can you add image attachments?");
        await page.locator("#prompt").fill("A newer draft must survive");
      }
      const chosenUrl = page.url(); release(); await done;
      await expect(page).toHaveURL(chosenUrl);
      if (nextView === "overview") await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
      else await expect(page.locator("#prompt")).toHaveValue("A newer draft must survive");
      await expect(page.getByText("Unable to load session", { exact: false })).toHaveCount(0);
    } finally { release(); await page.unrouteAll({ behavior: "wait" }); }
  });
}

for (const origin of ["conversation", "overview"] as const) {
  test(`owned wrong-session response restores the ${origin} origin with feedback`, async ({ page }) => {
    await page.locator("#prompt").fill("Keep this draft on the current session");
    if (origin === "overview") await openAllLaneOverview(page);
    const originalUrl = page.url();
    let targetReads = 0;
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/session-ui-state/read" && request.postDataJSON()?.sessionId === "mock-older") targetReads++;
    });
    await page.route("**/api/sessions/open", async route => {
      if (route.request().postDataJSON()?.sessionId !== "mock-older") return route.continue();
      const response = await route.fetch();
      const body: Record<string, unknown> = await response.json();
      await route.fulfill({ response, json: { ...body, sessionId: "unexpected-session" } });
    });
    if (origin === "overview") {
      await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click();
    } else {
      await page.locator('.sessionBarTab[data-session-id="mock-older"] .sessionBarTabOpen').click();
    }
    // Visible feedback is a positive completion barrier for the failed open.
    await expect(page.getByText("Unable to load session", { exact: false })).toBeVisible();
    await expect(page).toHaveURL(originalUrl);
    if (origin === "conversation") {
      await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
      await expect(page.locator("#messages")).toContainText("Can you add image attachments?");
      await expect(page.locator("#prompt")).toHaveValue("Keep this draft on the current session");
    } else {
      await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
    }
    expect(targetReads).toBe(0);
  });
}
