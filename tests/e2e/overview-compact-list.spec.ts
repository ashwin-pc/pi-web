import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [
    { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
    { sessionId: "mock-older", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
    { sessionId: "remote-session", lane: "parked", since: "2026-01-01T00:00:00.000Z" },
  ], sessionNotes: [{ sessionId: "mock-older", note: "A long multi-line note\nthat must never become a second list row", updatedAt: new Date().toISOString() }] });
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
});

for (const width of [320, 390, 768]) test(`compact list is one row and does not hydrate at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  const requests: string[] = [];
  page.on("request", request => { if (request.url().includes("/response-previews?")) requests.push(request.url()); });
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.getByRole("button", { name: "Show read", exact: true }).click();
  await page.keyboard.press("Escape");
  requests.length = 0;
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Show read", exact: true })).toHaveAttribute("aria-pressed", "true");
  const drawer = page.locator(".sessionLaneDrawer");
  await expect(drawer).toHaveAttribute("data-layout", "list");
  await expect(drawer.locator(".sessionLaneDrawerPreview, .sessionLaneDrawerItemNote")).toHaveCount(0);
  const rows = drawer.locator(".sessionLaneDrawerCard:visible");
  await expect(rows).toHaveCount(3);
  for (const row of await rows.all()) {
    const title = row.locator(".sessionLaneDrawerItemTitle");
    await title.evaluate(node => { node.textContent = "A very long session title that must remain one line with an ellipsis rather than wrapping ".repeat(4); });
    expect(await title.evaluate(node => {
      const style = getComputedStyle(node);
      return style.whiteSpace === "nowrap" && style.textOverflow === "ellipsis" && node.clientWidth > 40 && node.scrollWidth > node.clientWidth;
    })).toBe(true);
    expect((await row.boundingBox())!.height).toBeLessThanOrEqual(46);
    expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  // Observer frames, scrolling and filter patches must not start hydration.
  await drawer.locator(".sessionLaneDrawerBody").evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.getByRole("searchbox", { name: "Search lanes" }).fill("mock");
  await page.getByRole("searchbox", { name: "Search lanes" }).fill("");
  await page.waitForTimeout(250);
  expect(requests).toEqual([]);
  const hydration = page.waitForRequest(request => request.url().includes("/response-previews?"));
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await hydration;
  await expect(drawer.locator(".sessionLaneDrawerPreview")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Cards", exact: true })).toBeFocused();
});

test("late card hydration cannot paint or restart fetching in list mode", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let captured!: () => void;
  const started = new Promise<void>(resolve => { captured = resolve; });
  let requests = 0;
  await page.route("**/api/sessions/response-previews?*", async route => {
    requests++; captured(); await gate;
    try { await route.fulfill({ json: { previews: {} } }); } catch { /* Mode switch aborts the old request. */ }
  });
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await page.getByRole("button", { name: "Show read", exact: true }).click();
  await started;
  await page.getByRole("button", { name: "List", exact: true }).click();
  const before = requests;
  release();
  await page.locator(".sessionLaneDrawerBody").evaluate(node => { node.dispatchEvent(new Event("scroll")); });
  await page.waitForTimeout(250);
  expect(requests).toBe(before);
  await expect(page.locator(".sessionLaneDrawerPreview")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "List", exact: true })).toBeFocused();
});

test("keyboard overview has no perimeter outline and controls retain visible focus", async ({ page }) => {
  const opener = page.getByRole("button", { name: "Session overview", exact: true });
  await opener.focus(); await page.keyboard.press("Enter");
  const drawer = page.locator(".sessionLaneDrawer");
  await expect(drawer).toBeFocused();
  expect(await drawer.evaluate(node => getComputedStyle(node).outlineStyle)).toBe("none");
  await page.keyboard.press("Tab");
  const first = page.getByRole("button", { name: "Recents and unassigned sessions", exact: true });
  await expect(first).toBeFocused();
  expect(await first.evaluate(node => getComputedStyle(node).outlineStyle)).toBe("solid");
  await page.keyboard.press("Escape"); await expect(opener).toBeFocused();
});
