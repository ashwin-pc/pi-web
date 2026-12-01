import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
const overview = (page: import("@playwright/test").Page) => page.getByRole("dialog", { name: "Session overview", exact: true });
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.goto("/");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: new Date().toISOString() }, { sessionId: "mock-older", lane: "parked", since: new Date().toISOString() }] });
  await expect(page.getByRole("button", { name: "Session overview", exact: true })).toBeVisible();
});
test("one launcher, accessible modes/filters, keyboard tabs, persistent empty custom window and cross-client inspector move", async ({ page, context }) => {
  await expect(page.locator(".sessionLayersButton")).toHaveCount(0);
  const draft = page.getByRole("textbox", { name: "Ask pi…" }); await draft.fill("Keep my draft");
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  const dialog = overview(page); await expect(dialog).toBeVisible();
  for (const name of ["Show read", "Cards", "List", "Create lane", "Close session overview", "Recents and unassigned sessions"]) {
    const button = dialog.getByRole("button", { name, exact: true }); await expect(button).toHaveAttribute("title", name); expect((await button.textContent())?.trim()).toBe("");
  }
  await dialog.getByRole("button", { name: "List", exact: true }).click(); await expect(dialog.getByRole("button", { name: "List", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("button", { name: "Cards", exact: true })).toHaveAttribute("aria-pressed", "false");
  await dialog.getByRole("tab", { name: "Pinned", exact: true }).focus(); await page.keyboard.press("ArrowRight");
  await expect(overview(page).getByRole("tab", { name: "Parked", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home"); await expect(overview(page).getByRole("tab", { name: "All lanes", exact: true })).toHaveAttribute("aria-selected", "true");
  const name = `Window ${test.info().project.name} ${Date.now()}`;
  await overview(page).getByRole("button", { name: "Create lane", exact: true }).click();
  await page.getByRole("textbox", { name: "Create lane", exact: true }).fill(name); await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(overview(page).getByRole("tab", { name, exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(overview(page).locator(".sessionLaneDrawerSection:visible .sessionLaneDrawerEmpty")).toContainText("No unread or active sessions");
  expect(await page.locator(".sessionBarTab.active").getAttribute("data-session-id")).toBe("mock-current");
  const state = await (await page.request.get("/api/session-ui-state")).json(); expect(state.sessionUiState.version).toBe(4);
  const custom = state.sessionUiState.laneDefinitions.find((lane: { name: string }) => lane.name === name); expect(custom.id).toMatch(/^lane-/);
  const other = await context.newPage(); await other.goto("/");
  // Same-origin pages share the explicitly persisted open-overview preference.
  await expect(overview(other)).toBeVisible(); await expect(overview(other).getByRole("tab", { name, exact: true })).toBeVisible();
  await overview(page).getByRole("tab", { name: "Parked", exact: true }).click(); await overview(page).getByRole("button", { name: "Show read", exact: true }).click();
  await overview(page).locator('[data-session-id="mock-older"] .sessionLaneDrawerActions').click();
  await page.getByRole("dialog", { name: "Actions for Older mock session" }).getByRole("button", { name: `Move to ${name}`, exact: true }).click();
  await overview(other).getByRole("tab", { name, exact: true }).click(); await overview(other).getByRole("button", { name: "Show read", exact: true }).click();
  await expect(overview(other).locator(`.sessionLaneDrawerCard[data-session-id="mock-older"]`)).toBeVisible();
  const latest = (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState;
  for (const patch of [{ lanes: [] }, { pinnedSessions: [{ id: "mock-older" }] }]) {
    const rejected = await page.request.patch("/api/session-ui-state", { data: { expectedRevision: latest.revision, ...patch } }); expect(rejected.status()).toBe(409); expect((await rejected.json()).error).toContain("lane_schema_upgrade_required");
  }
  const preserved = (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState; expect(preserved.lanes).toEqual(latest.lanes); expect(preserved.laneDefinitions).toEqual(latest.laneDefinitions);
  await overview(page).getByRole("button", { name: "Close session overview", exact: true }).click(); await expect(draft).toHaveValue("Keep my draft");
  await page.reload(); await page.getByRole("button", { name: "Session overview", exact: true }).click(); await expect(overview(page).getByRole("tab", { name, exact: true })).toBeVisible();
  await overview(page).getByRole("button", { name: "Recents and unassigned sessions", exact: true }).click(); await expect(page.locator(".sessionDrawer")).toBeVisible();
  await other.close();
});
test("Create lane modal traps focus, retains invalid names and restores the correct dialog layer", async ({ page }) => {
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  const create = overview(page).getByRole("button", { name: "Create lane", exact: true }); await create.click();
  const editor = page.getByRole("dialog", { name: "Create lane", exact: true }); const input = editor.getByRole("textbox");
  await expect(input).toBeFocused(); await page.keyboard.press("Shift+Tab"); await expect(editor.getByRole("button", { name: "Save", exact: true })).toBeFocused();
  await page.keyboard.press("Tab"); await expect(input).toBeFocused(); await page.keyboard.press("Tab"); await expect(editor.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await page.keyboard.press("Tab"); await expect(editor.getByRole("button", { name: "Save", exact: true })).toBeFocused(); await page.keyboard.press("Tab"); await expect(input).toBeFocused();
  const invalid = "x".repeat(41); await input.fill(invalid); await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeVisible(); await expect(input).toHaveValue(invalid); await expect(input).toBeFocused(); await expect(input).toHaveAttribute("aria-invalid", "true"); await expect(editor.getByRole("alert")).toContainText("1–40");
  await page.screenshot({ animations: "disabled", path: `.pi/web/artifacts/create-lane-validation-${test.info().project.name}.png` });
  await page.keyboard.press("Escape"); await expect(editor).toHaveCount(0); await expect(overview(page)).toBeVisible(); await expect(create).toBeFocused();
  await create.click(); await editor.getByRole("button", { name: "Cancel", exact: true }).click(); await expect(create).toBeFocused();
  await create.click(); await input.fill(invalid); await editor.getByRole("button", { name: "Save", exact: true }).click();
  const name = `Keyboard ${test.info().project.name}`; await input.fill(name); await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toHaveCount(0); await expect(overview(page).getByRole("tab", { name, exact: true })).toBeFocused();
  await page.keyboard.press("Escape"); await expect(overview(page)).toHaveCount(0); await expect(page.getByRole("button", { name: "Session overview", exact: true })).toBeFocused();
  // An authoritative parent rebuild must not steal input focus; cancel repairs a disconnected opener.
  await page.getByRole("button", { name: "Session overview", exact: true }).click(); await create.click(); await input.fill("Keep typed name");
  const state = (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState;
  await seedSessionUiState(page, { laneDefinitions: [...state.laneDefinitions, { id: `lane-${randomUUID()}`, name: "Remote window" }] });
  await expect(overview(page).getByRole("tab", { name: "Remote window", exact: true })).toBeAttached(); await expect(input).toBeFocused(); await expect(input).toHaveValue("Keep typed name");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click(); await expect(overview(page).locator('.sessionOverviewTabs [aria-selected="true"]')).toBeFocused();
});
test("many named windows remain keyboard reachable in a real narrow tab strip", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const current = (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState;
  const additions = Array.from({ length: 8 }, (_, index) => ({ id: `lane-${randomUUID()}`, name: `Research window ${index}` }));
  await seedSessionUiState(page, { laneDefinitions: [...current.laneDefinitions, ...additions] });
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  const first = overview(page).getByRole("tab", { name: "Pinned", exact: true }); await first.focus(); await page.keyboard.press("End");
  const last = overview(page).getByRole("tab", { name: additions.at(-1)!.name, exact: true }); await expect(last).toBeFocused(); await expect(last).toHaveAttribute("aria-selected", "true");
  const box = (await last.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(await page.locator(".sessionLaneDrawer").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ animations: "disabled", path: `.pi/web/artifacts/overview-window-overflow-${test.info().project.name}.png` });
});
test("native inward/outward touch pinches are scoped, cancelled gestures don't fire, images and scrolling stay native", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  const points = (x: number, y: number, spread: number) => [{ x: x - spread / 2, y, id: 1 }, { x: x + spread / 2, y, id: 2 }];
  const pinch = async (selector: string, from: number, to: number, cancel = false) => {
    const box = await page.locator(selector).boundingBox(); expect(box).toBeTruthy(); const x = box!.x + box!.width / 2; const y = box!.y + Math.min(100, box!.height / 2);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(x, y, from) });
    for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(x, y, from + (to - from) * i / 6) });
    await cdp.send("Input.dispatchTouchEvent", { type: cancel ? "touchCancel" : "touchEnd", touchPoints: [] });
  };
  await pinch("#messages", 140, 50); await expect(overview(page)).toBeVisible();
  await pinch(".sessionLaneDrawerBody", 50, 150); await expect(overview(page)).toHaveCount(0);
  await pinch("#messages", 140, 130, true); await expect(overview(page)).toHaveCount(0);
  await page.locator("#messages").evaluate(el => { const image = document.createElement("img"); image.id = "pinch-image"; image.src = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='100'/>"; el.prepend(image); });
  await pinch("#pinch-image", 100, 30); await expect(overview(page)).toHaveCount(0);
  const native = await page.locator("#messages").evaluate(el => { const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120 }); el.dispatchEvent(event); return !event.defaultPrevented; }); expect(native).toBe(true);
});
