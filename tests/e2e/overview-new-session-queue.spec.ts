import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

test("a fresh New after navigation does not coalesce with an obsolete New still awaiting trust", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  const originalPinNew = (await (await page.request.get("/api/settings")).json()).settings.defaults.pinNewSessions as boolean;
  await page.request.patch("/api/settings", { data: { defaults: { pinNewSessions: false } } });
  await seedSessionUiState(page, { lanes: [
    { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
    { sessionId: "mock-older", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
  ] });
  let release!: () => void, entered!: () => void, blockedId = "", creations = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const held = new Promise<void>(resolve => { entered = resolve; });
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/sessions/new") creations++; });
  await page.route("**/api/extensions/workspace-trust?*", async route => {
    const id = new URL(route.request().url()).searchParams.get("sessionId") || "";
    if (id && id !== "mock-current" && id !== "mock-older") {
      blockedId ||= id;
      if (id === blockedId) { const response = await route.fetch(); entered(); await gate; await route.fulfill({ response }); return; }
    }
    await route.continue();
  });
  const read = (id: string) => page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === id);
  try {
    const initialRead = read("mock-current");
    await page.goto("/?sessionId=mock-current"); await (await initialRead).finished();
    const firstModels = page.waitForResponse(response => new URL(response.url()).pathname === "/api/models" && !["mock-current", "mock-older"].includes(new URL(response.url()).searchParams.get("sessionId") || ""));
    await page.keyboard.press("Control+Shift+O");
    await (await firstModels).finished(); await held;
    await expect(page.locator("#statusTitle")).toHaveText("New session");
    expect(creations).toBe(1);
    const backRead = read("mock-current");
    await page.locator("#statusTitle").dispatchEvent("keydown", { key: "ArrowRight", code: "ArrowRight", bubbles: true, cancelable: true, ctrlKey: true, shiftKey: true });
    await (await backRead).finished();
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    // The first New's real required trust response remains held, but A is now
    // genuinely hydrated. This second intent must not reuse the obsolete promise.
    await page.keyboard.press("Control+Shift+O");
    await expect.poll(() => creations).toBe(2);
    await expect(page.locator("#statusTitle")).toHaveText("New session");
    await expect(page).toHaveURL(url => !!url.searchParams.get("sessionId") && url.searchParams.get("sessionId") !== blockedId && url.searchParams.get("sessionId") !== "mock-current");
    release(); await page.unrouteAll({ behavior: "wait" });
    await expect(page.locator("#statusTitle")).toHaveText("New session");
  } finally {
    release(); await page.unrouteAll({ behavior: "wait" });
    await page.request.patch("/api/settings", { data: { defaults: { pinNewSessions: originalPinNew } } });
  }
});
