import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: ["mock-current", "mock-older"].map(sessionId => ({ sessionId, lane: "pinned", since: "2026-01-01T00:00:00.000Z" })) });
  await page.goto("/?sessionId=mock-current");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.waitForLoadState("networkidle");
});

for (const mode of ["pinch", "ambiguous-pinch", "click", "tap"] as const) test(`${mode}: session transition starts in the triggering input turn`, async ({ page, context }) => {
  await page.getByRole("button", { name: /^Session overview — / }).click();
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await page.evaluate(async () => { await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))); });
  await page.evaluate(() => {
    const trace = { moves: [] as { delta: number; time: number }[], click: 0, contactEnd: 0, transition: 0, applied: 0 };
    (window as unknown as { latencyTrace: typeof trace }).latencyTrace = trace;
    let initial = 0;
    const gap = (event: TouchEvent) => Math.hypot(event.touches[0].clientX - event.touches[1].clientX, event.touches[0].clientY - event.touches[1].clientY);
    document.addEventListener("touchstart", event => { if (event.touches.length === 2) initial = gap(event); }, true);
    document.addEventListener("touchmove", event => { if (event.touches.length === 2) trace.moves.push({ delta: gap(event) - initial, time: performance.now() }); }, true);
    document.addEventListener("click", () => { trace.click = performance.now(); }, true);
    document.addEventListener("touchend", () => { trace.contactEnd = performance.now(); }, true);
    const native = document.startViewTransition.bind(document);
    document.startViewTransition = ((update: () => void) => {
      trace.transition = performance.now();
      return native(() => { trace.applied = performance.now(); update(); });
    }) as typeof document.startViewTransition;
  });
  if (mode === "click") {
    await page.locator('.sessionLaneDrawerItem').first().click();
  } else if (mode === "tap") {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    const box = (await page.locator('.sessionLaneDrawerItem').first().boundingBox())!;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + Math.min(40, box.height / 2), id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  } else {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    const box = (await page.locator(".sessionLaneDrawerBody").boundingBox())!;
    const x = box.x + box.width / 2, y = Math.min(box.y + 100, (await page.evaluate(() => innerHeight)) - 70);
    const points = (spread: number, shift = 0) => [{ x: x - spread / 2, y: y + shift, id: 1 }, { x: x + spread / 2, y: y + shift, id: 2 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(50) });
    if (mode === "ambiguous-pinch") {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(50, 25) });
      await page.waitForTimeout(40);
    }
    for (const spread of [52, 60, 62]) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(spread, mode === "ambiguous-pinch" ? 25 : 0) });
      await page.waitForTimeout(40);
    }
    // Start after 12px outward travel, before either the old 24px boundary
    // or touchend. This distinguishes earlier action from faster animation.
    expect(await page.evaluate(() => (window as unknown as { latencyTrace: { transition: number } }).latencyTrace.transition)).toBeGreaterThan(0);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  }
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  const trace = await page.evaluate(() => (window as unknown as { latencyTrace: { moves: { delta: number; time: number }[]; click: number; contactEnd: number; transition: number; applied: number } }).latencyTrace);
  console.log(JSON.stringify({ mode, trace, firstClearToTransition: trace.transition - (trace.moves.find(move => move.delta > 1)?.time ?? trace.click), thresholdTravel: mode === "pinch" || mode === "ambiguous-pinch" ? 12 : undefined, thresholdToTransition: trace.transition - (trace.moves.find(move => move.delta >= 12)?.time ?? trace.click), snapshotDelay: trace.applied - trace.transition, touchEndToTransition: trace.contactEnd ? trace.transition - trace.contactEnd : undefined }));
  expect(trace.transition).toBeGreaterThan(0);
  const trigger = mode === "click" || mode === "tap" ? trace.click : trace.moves.find(move => move.delta >= 12)!.time;
  if (mode === "tap") expect(trace.transition - trace.contactEnd).toBeLessThan(100);
  // The action must begin in the threshold-crossing input turn, not touchend
  // or a timer. Native snapshot preparation is measured separately above.
  expect(trace.transition - trigger).toBeGreaterThanOrEqual(0);
  expect(trace.transition - trigger).toBeLessThan(30);
});
