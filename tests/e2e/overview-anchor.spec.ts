import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

type Point = { x: number; y: number };
type Trace = { direction: string; bounds: { left: number; top: number; width: number; height: number }; oldOrigin?: string; liveFrames?: Array<{ transform?: unknown; transformOrigin?: unknown }>; cardAtFirstFrame?: Point; finished?: boolean };
const point = (origin: string): Point => { const [x, y] = origin.split(" ").map(parseFloat); return { x, y }; };
const center = async (page: Page, id: string) => page.locator(`.sessionLaneDrawerCard[data-session-id="${id}"]`).evaluate(node => { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
const records = (page: Page) => page.evaluate(() => (window as typeof window & { anchorRecords: Trace[] }).anchorRecords);
async function finished(page: Page, count: number) { await expect.poll(async () => (await records(page))[count - 1]?.finished).toBe(true); }
async function open(page: Page) { await page.getByRole("button", { name: "Session overview", exact: true }).click(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); }
function near(actual: Point, expected: Point) { expect(actual.x).toBeCloseTo(expected.x, 0); expect(actual.y).toBeCloseTo(expected.y, 0); }
function projected(record: Trace) { const p = point(record.oldOrigin!); return { x: record.bounds.left + p.x, y: record.bounds.top + p.y }; }
async function observe(page: Page) {
  await page.evaluate(() => {
    const state = window as typeof window & { anchorRecords: Trace[] }; state.anchorRecords = [];
    const native = document.startViewTransition.bind(document);
    document.startViewTransition = ((update: () => void) => {
      const direction = document.documentElement.dataset.overviewDirection!;
      const source = document.querySelector(direction === "overview" ? "#messages" : ".sessionLaneDrawerBackdrop")!;
      const r = source.getBoundingClientRect(); const record: Trace = { direction, bounds: { left: r.left, top: r.top, width: r.width, height: r.height } }; state.anchorRecords.push(record);
      const transition = native(update);
      void transition.ready.then(() => {
        record.oldOrigin = getComputedStyle(document.documentElement, `::view-transition-old(${direction === "overview" ? "overview-conversation" : "overview-panel"})`).transformOrigin;
        const incoming = document.getAnimations().find(animation => animation.id === "overview-focus-incoming");
        record.liveFrames = (incoming?.effect as KeyframeEffect)?.getKeyframes().map(frame => ({ transform: frame.transform, transformOrigin: frame.transformOrigin }));
        const current = document.querySelector<HTMLElement>(".sessionLaneDrawerCard.current");
        if (current && !current.hidden) { const box = current.getBoundingClientRect(); record.cardAtFirstFrame = { x: box.left + box.width / 2, y: box.top + box.height / 2 }; }
      }, () => {});
      void transition.finished.then(() => { record.finished = true; }, () => { record.finished = true; });
      return transition;
    }) as typeof document.startViewTransition;
  });
}
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  const now = new Date().toISOString();
  await seedSessionUiState(page, { lanes: ["mock-current", "mock-older"].map(sessionId => ({ sessionId, lane: "pinned", since: now })), sessionUnreadStates: [{ sessionId: "mock-older", unreadAt: now, updatedAt: now }], sessionMarkers: [{ sessionId: "mock-current", color: "purple", updatedAt: now }] });
  await page.goto("/"); await expect(page.locator("#connectionStatus")).toBeHidden(); await page.emulateMedia({ reducedMotion: "no-preference" }); await observe(page);
});

test("outgoing current-card zoom anchors unequal surfaces while incoming geometry stays fixed", async ({ page }) => {
  await open(page); await finished(page, 1);
  const current = await center(page, "mock-current"); const opened = (await records(page))[0];
  near(projected(opened), current); near(opened.cardAtFirstFrame!, current);
  for (const frame of opened.liveFrames!) { expect(frame.transform).toBeUndefined(); expect(frame.transformOrigin).toBeUndefined(); }
  await page.keyboard.press("Escape"); await finished(page, 2);
  const closed = (await records(page))[1]; near(projected(closed), current);
  for (const frame of closed.liveFrames!) expect(frame.transform).toBeUndefined();
});

for (const mode of ["Cards", "List"]) test(`${mode}: selection anchors the clicked noncurrent item rather than the previous current card`, async ({ page }) => {
  await open(page); await finished(page, 1); await page.getByRole("button", { name: mode, exact: true }).click();
  const current = await center(page, "mock-current"), clicked = await center(page, "mock-older"); expect(clicked).not.toEqual(current);
  await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click(); await finished(page, 2);
  const closed = (await records(page))[1]; near(projected(closed), clicked);
  for (const frame of closed.liveFrames!) expect(frame.transform).toBeUndefined();
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  await open(page); await finished(page, 3); const reopened = (await records(page))[2]; near(projected(reopened), await center(page, "mock-older"));
});

test("filtered, missing-lane and offscreen current items use fresh surface-center fallback", async ({ page }) => {
  let count = 0;
  for (const kind of ["filtered", "missing", "offscreen"]) {
    await open(page); await finished(page, ++count);
    if (kind === "filtered") await page.getByRole("searchbox", { name: "Search lanes" }).fill("nothing-matches-this");
    if (kind === "missing") { await page.getByRole("searchbox", { name: "Search lanes" }).clear(); await page.getByRole("tab", { name: "Parked", exact: true }).click(); }
    if (kind === "offscreen") {
      await page.getByRole("tab", { name: "Pinned", exact: true }).click();
      await page.locator(".sessionLaneDrawerBody").evaluate(body => { body.style.maxHeight = "20px"; });
    }
    await page.keyboard.press("Escape"); await finished(page, ++count); const closed = (await records(page))[count - 1];
    near(point(closed.oldOrigin!), { x: closed.bounds.width / 2, y: closed.bounds.height / 2 });
    for (const frame of closed.liveFrames!) { expect(frame.transform).toBeUndefined(); expect(frame.transformOrigin).toBeUndefined(); }
  }
});

test("fresh selected-card scroll anchors the real far card; restored overview remains animation-free", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); const now = new Date().toISOString();
  const ids = Array.from({ length: 24 }, (_, i) => `anchor-far-${i}`);
  await seedSessionUiState(page, { lanes: [...ids, "mock-current"].map(sessionId => ({ sessionId, lane: "pinned", since: now })), sessionUnreadStates: ids.map(sessionId => ({ sessionId, unreadAt: now })) });
  await page.reload(); await expect(page.locator("#connectionStatus")).toBeHidden(); await observe(page);
  await open(page); await finished(page, 1);
  expect(await page.locator(".sessionLaneDrawerBody").evaluate(body => body.scrollTop)).toBeGreaterThan(0);
  const current = await center(page, "mock-current"), opened = (await records(page))[0]; near(projected(opened), current); near(opened.cardAtFirstFrame!, current);
  await page.reload(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await expect(page.locator("html")).not.toHaveClass(/overviewFocusTransition/);
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]')).toBeInViewport();
});

test("current Cards border is inset, marker-independent, focus-distinct and follows selection without grid changes", async ({ page }) => {
  await open(page); await finished(page, 1);
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
  const other = page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]');
  const before = await card.boundingBox();
  const currentStyle = await card.evaluate(node => { const css = getComputedStyle(node, "::after"); return { content: css.content, width: css.borderTopWidth, color: css.borderTopColor, pointer: css.pointerEvents, position: css.position }; });
  expect(currentStyle.content).toBe('""'); expect(currentStyle.width).toBe("2px"); expect(currentStyle.pointer).toBe("none"); expect(currentStyle.position).toBe("absolute");
  expect(await other.evaluate(node => getComputedStyle(node, "::after").content)).toBe("none");
  await page.keyboard.press("Tab"); await card.locator(".sessionLaneDrawerItem").focus();
  expect(await card.locator(".sessionLaneDrawerItem").evaluate(node => getComputedStyle(node).outlineOffset)).toBe("-5px"); expect(await card.boundingBox()).toEqual(before);
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
  await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Unread");
  expect(await card.evaluate(node => getComputedStyle(node, "::after").borderTopColor)).toBe(currentStyle.color); expect(await card.boundingBox()).toEqual(before);
  await other.locator(".sessionLaneDrawerItem").click(); await finished(page, 2); await open(page); await finished(page, 3);
  await expect(other).toHaveClass(/current/); await expect(card).not.toHaveClass(/current/);
  expect(await other.evaluate(node => getComputedStyle(node, "::after").borderTopWidth)).toBe("2px");
  await page.getByRole("button", { name: "List", exact: true }).click();
  expect(await other.evaluate(node => getComputedStyle(node, "::after").content)).toBe("none");
  expect(await other.evaluate(node => getComputedStyle(node).borderLeftWidth)).toBe("2px");
});
