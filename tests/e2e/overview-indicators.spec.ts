import { test, expect } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
test("overview shares tab status animations/precedence and aligns title/icons at narrow widths", async ({ page }) => {
  await page.request.post("/api/mock/reset"); await page.goto("/");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: new Date().toISOString() }], sessionUnreadStates: [] });
  await page.request.post("/api/session/name", { data: { sessionId: "mock-current", name: "An extremely long session title which must remain centered between the drag handle and menu without pushing the header down" } });
  const runtime = (running: boolean, queued = 0) => ({ loaded: true, isRunning: running, isStreaming: running, isRetrying: false, isCompacting: false, pendingMessageCount: queued });
  const event = async (data: object) => { await page.request.post("/api/mock/event", { data }); };
  await event({ type: "settlement_dependencies_changed", sessionId: "mock-current", childIds: ["remote-session"] });
  await event({ type: "session_runtime_changed", sessionId: "remote-session", runtime: runtime(false, 1) });
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]'); const tab = page.locator('.sessionBarTab[data-session-id="mock-current"]');
  await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Waiting on workers"); await expect(card.locator(".auroraRibbon")).toHaveCount(1); await expect(tab.locator(".auroraRibbon")).toHaveCount(1); await expect(card).not.toHaveClass(/\bunread\b/);
  expect(await card.locator(".auroraRibbon").evaluate(el => getComputedStyle(el).animationName)).toBe(await tab.locator(".auroraRibbon").evaluate(el => getComputedStyle(el).animationName));
  await event({ type: "session_runtime_changed", sessionId: "mock-current", runtime: runtime(true) });
  await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Running"); await expect(card.locator(".auroraRibbon")).toHaveCount(0); await expect(card.locator(".sessionBarTabSpark")).toHaveCount(12); await expect(card).not.toHaveClass(/\bunread\b/);
  await expect(tab.locator(".sessionBarTabSpark")).toHaveCount(12);
  for (const animation of ["fireworks", "pulse", "glow"]) {
    await page.locator("html").evaluate((el, name) => { el.dataset.loadingAnimation = name; }, animation);
    const styles = async (selector: string) => page.locator(selector).evaluate(el => ({ before: getComputedStyle(el, "::before").animationName, after: getComputedStyle(el, "::after").animationName, spark: getComputedStyle(el.querySelector(".sessionBarTabSpark")!).animationName }));
    expect(await styles('.sessionLaneDrawerCard[data-session-id="mock-current"]')).toEqual(await styles('.sessionBarTab[data-session-id="mock-current"]'));
  }
  for (const width of [320, 390]) for (const mode of ["Cards", "List"]) {
    await page.setViewportSize({ width, height: 844 }); await page.getByRole("button", { name: mode, exact: true }).click();
    const boxes = await Promise.all([".sessionLaneDrawerItemTitle", ".sessionLaneDragHandle", ".sessionLaneDrawerActions"].map(selector => card.locator(selector).boundingBox()));
    const center = (box: typeof boxes[number]) => box!.y + box!.height / 2;
    expect(Math.abs(center(boxes[0]) - center(boxes[1]))).toBeLessThanOrEqual(1);
    expect(Math.abs(center(boxes[0]) - center(boxes[2]))).toBeLessThanOrEqual(1);
    expect(await page.locator(".sessionLaneDrawer").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ animations: "disabled", path: `.pi/web/artifacts/overview-indicators-${width}-${mode.toLowerCase()}.png` });
  }
  await page.emulateMedia({ reducedMotion: "reduce" }); expect(await card.evaluate(el => getComputedStyle(el, "::before").animationName)).toBe("none");
  await event({ type: "session_runtime_changed", sessionId: "mock-current", runtime: runtime(false) });
  await expect(card.locator(".auroraRibbon")).toHaveCount(1); expect(await card.locator(".auroraRibbon").evaluate(el => getComputedStyle(el).animationName)).toBe("none");
});

test("list waiting indicator stays on the right edge for queued and running workers", async ({ page }) => {
  await page.request.post("/api/mock/reset"); await page.goto("/");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: new Date().toISOString() }], sessionUnreadStates: [] });
  await page.request.post("/api/session/name", { data: { sessionId: "mock-current", name: "An extremely long session title which must remain centered between the drag handle and menu without pushing the header down" } });
  const runtime = (running: boolean, queued = 0) => ({ loaded: true, isRunning: running, isStreaming: running, isRetrying: false, isCompacting: false, pendingMessageCount: queued });
  const event = async (data: object) => { await page.request.post("/api/mock/event", { data }); };
  await event({ type: "settlement_dependencies_changed", sessionId: "mock-current", childIds: ["remote-session"] });
  await event({ type: "session_runtime_changed", sessionId: "remote-session", runtime: runtime(false, 1) });
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]'); const tab = page.locator('.sessionBarTab[data-session-id="mock-current"]');
  await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Waiting on workers"); await expect(card.locator(".auroraRibbon")).toHaveCount(1); await expect(tab.locator(".auroraRibbon")).toHaveCount(1); await expect(card).not.toHaveClass(/\bunread\b/);
  expect(await card.locator(".auroraRibbon").evaluate(el => getComputedStyle(el).animationName)).toBe(await tab.locator(".auroraRibbon").evaluate(el => getComputedStyle(el).animationName));
  // A queued (not yet running) worker still owns the canonical waiting state.
  const ribbonStyle = async () => card.locator(".auroraRibbon").evaluate(el => {
    const style = getComputedStyle(el);
    const frames = el.getAnimations()[0] as CSSAnimation | undefined;
    return { height: style.height, width: style.width, mask: style.maskImage, animation: style.animationName,
      frames: frames?.effect?.getKeyframes().map(frame => [frame.backgroundPositionX, frame.backgroundPositionY]) };
  });
  const cardsWaitingStyle = await ribbonStyle();
  expect(cardsWaitingStyle.height).toBe("14px");
  expect(cardsWaitingStyle.mask).toContain("linear-gradient");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole("button", { name: "List", exact: true }).click();
    const listStyle = await ribbonStyle();
    expect(listStyle.width).toBe("44px"); expect(listStyle.height).toBe("44px");
    expect(listStyle.mask).toContain("90deg");
    expect(await card.locator(".auroraRibbon").evaluate(el => getComputedStyle(el).backgroundSize)).toBe("100% 180%, 42% 220%, 76% 260%");
    const rowBox = (await card.boundingBox())!;
    const ribbonBox = (await card.locator(".auroraRibbon").boundingBox())!;
    expect(ribbonBox.x + ribbonBox.width).toBe(rowBox.x + rowBox.width);
    expect(ribbonBox.y).toBe(rowBox.y);
    expect(ribbonBox.height).toBe(rowBox.height - 1);
    expect(ribbonBox.width).toBe(44);
    expect(listStyle.animation).toBe("sessionListAuroraDrift");
    expect(listStyle.frames).toHaveLength(2);
    await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Waiting");
    await expect(card.locator(".sessionLaneDrawerStatus")).toHaveAttribute("aria-label", /Waiting on 1 spawned session/);
    const height = (await card.boundingBox())!.height;
    await event({ type: "session_runtime_changed", sessionId: "remote-session", runtime: runtime(true) });
    await expect(card.locator(".auroraRibbon")).toHaveCount(1);
    expect((await card.boundingBox())!.height).toBe(height);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect((await ribbonStyle()).animation).toBe("none");
    expect((await card.boundingBox())!.height).toBe(height);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await event({ type: "session_runtime_changed", sessionId: "remote-session", runtime: runtime(false, 1) });
  }
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  const restored = await ribbonStyle();
  expect(restored.height).toBe(cardsWaitingStyle.height);
  expect(restored.mask).toBe(cardsWaitingStyle.mask);
  expect(restored.animation).toBe(cardsWaitingStyle.animation);
});


test("list uses the exact tab color cascade for markers, selection and activity", async ({ page }) => {
  await page.request.post("/api/mock/reset"); await page.goto("/");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: new Date().toISOString() }] });
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await page.getByRole("button", { name: "List", exact: true }).click();
  const results = await page.evaluate(() => {
    const drawer = document.querySelector(".sessionLaneDrawer")!;
    const bar = document.querySelector(".sessionBar")!;
    const failures: string[] = [];
    for (const marked of [false, true]) for (const selected of [false, true]) for (const activity of ["", "running", "waiting", "unread"]) {
      const row = document.createElement("div"), tab = document.createElement("div");
      const shared = `${marked ? "marked marker-purple" : ""} ${activity}`;
      row.className = `sessionLaneDrawerCard ${shared} ${selected ? "current" : ""}`;
      tab.className = `sessionBarTab ${shared} ${selected ? "active" : ""}`;
      drawer.append(row); bar.append(tab);
      for (const property of ["color", "backgroundColor"] as const) {
        if (getComputedStyle(row)[property] !== getComputedStyle(tab)[property]) failures.push(`${shared}/${selected}/${property}: ${getComputedStyle(row)[property]} != ${getComputedStyle(tab)[property]}`);
      }
      row.remove(); tab.remove();
    }
    return failures;
  });
  expect(results).toEqual([]);
  const row = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
  await page.getByRole("button", { name: "Show read", exact: true }).click();
  for (const color of ["purple", "green", undefined]) {
    await seedSessionUiState(page, { sessionMarkers: color ? [{ sessionId: "mock-current", color, updatedAt: new Date().toISOString() }] : [] });
    await expect(row).toHaveClass(color ? new RegExp(`\\bmarked\\b.*marker-${color}`) : /sessionLaneDrawerCard/);
    await expect.poll(() => row.evaluate(el => Array.from(el.classList).filter(name => name.startsWith("marker-")))).toEqual(color ? [`marker-${color}`] : []);
    await expect(row.locator(".sessionLaneDrawerBucket")).toHaveCount(0);
    const open = row.locator(".sessionLaneDrawerItem");
    await expect(open).toHaveAttribute("title", color ? new RegExp(`${color} marker`, "i") : /^(?!.* marker)/);
    const tab = page.locator('.sessionBarTab[data-session-id="mock-current"]');
    for (const property of ["color", "backgroundColor"] as const) {
      await expect.poll(async () => (await row.evaluate((el, key) => getComputedStyle(el)[key], property)) === (await tab.evaluate((el, key) => getComputedStyle(el)[key], property))).toBe(true);
    }
    await open.hover();
    expect(await open.evaluate(el => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    await open.focus();
    expect(await open.evaluate(el => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  }
});
