import { expect, test, type Page } from "@playwright/test";
import { assistantPreview, applyPreviewEvent, type PreviewEvent, type ResponsePreview } from "../../server/shared/responsePreview.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

const card = (page: Page, id: string) => page.locator(`.sessionLaneDrawerCard[data-session-id="${id}"]`);
async function open(page: Page) { await page.getByRole("button", { name: "Session overview", exact: true }).click(); await expect(page.getByRole("dialog", { name: "Session overview", exact: true })).toBeVisible(); }
async function readFilter(page: Page, enabled = true) { const button = page.getByRole("button", { name: "Show read", exact: true }); if ((await button.getAttribute("aria-pressed") === "true") !== enabled) await button.click(); }
const controlledPublications = new WeakMap<Page, Map<string, Record<string, unknown>>>();
async function snapshot(page: Page, id: string, text: string, replay = false, published = false) {
  let preview: Record<string, unknown> = { status: "ready", text, truncated: false };
  if (published) {
    // Control both channels: later viewport hydration must expose exactly the
    // same publication as the synthetic socket event, never stale server data.
    let values = controlledPublications.get(page);
    if (!values) {
      values = new Map(); controlledPublications.set(page, values);
      await page.route("**/api/sessions/response-previews?*", async route => {
        const response = await route.fetch(); const body = await response.json();
        for (const sessionId of new URL(route.request().url()).searchParams.getAll("id")) {
          const value = values!.get(sessionId); if (value) body.previews[sessionId] = value;
        }
        await route.fulfill({ response, json: body });
      });
    }
    const { previews } = await (await page.request.get(`/api/sessions/response-previews?id=${encodeURIComponent(id)}`)).json();
    const previous = values.get(id) || previews[id];
    preview = { ...preview, generation: previous.generation, revision: Number(previous.revision) + 1 };
    values.set(id, preview);
  }
  await page.request.post("/api/mock/event", { data: { type: "session_response_preview", sessionId: id, preview, replay } });
}
test.afterEach(async ({ page }) => {
  if (controlledPublications.has(page)) await page.unrouteAll({ behavior: "wait" });
});
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [
    { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
    { sessionId: "mock-older", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
    { sessionId: "remote-session", lane: "parked", since: "2026-01-01T00:00:00.000Z" },
  ], sessionUnreadStates: [{ sessionId: "mock-older", unreadAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] });
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
});

test("keeps the selected read anchor, hides other idle read sessions, and patches previews without consuming unread", async ({ page }) => {
  await page.locator("#prompt").fill("preserved draft");
  await open(page);
  const overview = page.getByRole("dialog", { name: "Session overview", exact: true });
  await expect.poll(async () => {
    const box = await overview.boundingBox(); const viewport = page.viewportSize()!;
    return box && Math.abs(box.x) < 1 && Math.abs(box.y) < 1 && Math.abs(box.width - viewport.width) < 1 && Math.abs(box.height - viewport.height) < 1;
  }).toBe(true);
  await expect(page.getByRole("button", { name: "Show read", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(card(page, "mock-current")).toBeVisible();
  await expect(card(page, "mock-current").locator(".sessionLaneDrawerStatus")).toHaveText("Read");
  await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  await expect(card(page, "remote-session")).toBeHidden();
  await page.getByRole("tab", { name: "Pinned", exact: true }).click();
  await expect(card(page, "mock-older")).toBeVisible();
  await snapshot(page, "mock-older", "Latest answer, not the opening prompt");
  await expect(card(page, "mock-older").locator(".sessionLaneDrawerPreview")).toContainText("Latest answer, not the opening prompt");
  await expect(card(page, "mock-older")).toHaveClass(/unread/);
  await page.screenshot({ path: `.pi/web/artifacts/overview-default-unread-${page.viewportSize()?.width}.png` });
  await readFilter(page);
  await expect(card(page, "mock-current")).toBeVisible();
  await expect(card(page, "mock-current").locator(".sessionLaneDrawerPreview")).not.toContainText("Preview unavailable");
  const search = page.getByRole("searchbox", { name: "Search lanes" }); await search.fill("latest");
  await expect(card(page, "mock-current")).toBeHidden();
  await snapshot(page, "mock-older", "Latest answer grows while streaming");
  await expect(search).toBeFocused(); await expect(search).toHaveValue("latest");
  await expect(card(page, "mock-older").locator(".sessionLaneDrawerPreview")).toContainText("Latest answer grows while streaming");
  await search.clear(); await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  await expect(page.locator('.sessionLaneDrawerSection[data-lane="parked"]')).toBeVisible();
  await page.getByRole("button", { name: "Close session overview" }).click();
  await expect(page.locator("#prompt")).toHaveValue("preserved draft");
  const ui = await (await page.request.get("/api/session-ui-state")).json();
  expect(ui.sessionUiState.sessionUnreadStates.some((entry: { sessionId: string }) => entry.sessionId === "mock-older")).toBe(true);
});

test("read waiting parents stay actionable across overview layouts and worker settlement", async ({ page }) => {
  const runtime = (isRunning: boolean, pendingMessageCount = 0) => ({
    loaded: true, isRunning, isStreaming: isRunning, isRetrying: false, isCompacting: false, pendingMessageCount,
  });
  const event = async (data: object) => { await page.request.post("/api/mock/event", { data }); };
  await event({ type: "settlement_dependencies_changed", sessionId: "mock-current", childIds: ["remote-session"] });
  await event({ type: "session_runtime_changed", sessionId: "remote-session", runtime: runtime(true) });
  await open(page);
  const parent = card(page, "mock-current");
  const status = parent.locator(".sessionLaneDrawerStatus");
  await expect(parent).toBeVisible();
  await expect(status).toHaveText("Waiting on workers");
  await expect(status).toHaveAttribute("title", /Waiting on 1 spawned session/);
  // A running unpinned worker must not leak into the pinned scope.
  await expect(card(page, "remote-session")).toBeHidden();
  for (const layout of ["list", "cards"]) {
    await page.getByRole("button", { name: layout === "cards" ? "Cards" : "List", exact: true }).click();
    await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-layout", layout);
    await expect(parent).toBeVisible();
    await expect(status).toHaveText(layout === "list" ? "Waiting" : "Waiting on workers");
    await expect(status).toHaveAttribute("aria-label", /Waiting on 1 spawned session/);
    await readFilter(page);
    await readFilter(page, false);
    await expect(parent).toBeVisible();
  }
  // Queued work still blocks settlement even when the worker is no longer streaming.
  await event({ type: "session_runtime_changed", sessionId: "remote-session", runtime: runtime(false, 1) });
  await expect(status).toHaveText("Waiting on workers");
  // Parent wake runs before final completion: it remains actionable, now Running.
  await event({ type: "session_runtime_changed", sessionId: "mock-current", runtime: runtime(true) });
  await event({ type: "session_runtime_changed", sessionId: "remote-session", runtime: runtime(false) });
  await event({ type: "settlement_dependencies_changed", sessionId: "mock-current", childIds: [] });
  await expect(status).toHaveText("Running");
  await expect(parent).toBeVisible();
  await event({ type: "session_runtime_changed", sessionId: "mock-current", runtime: runtime(false) });
  await expect(parent).toBeVisible();
  await expect(status).toHaveText("Read");
  await readFilter(page);
  await expect(parent).toBeVisible();
  await expect(status).toHaveText("Read");
  await expect(status).toHaveAttribute("title", "");
  await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  await expect(card(page, "remote-session")).toBeVisible();
});

test("real socket reconnect rehydrates without losing drawer search, scroll or layout", async ({ page }) => {
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    const sockets: WebSocket[] = [];
    (window as unknown as { overviewSockets: WebSocket[] }).overviewSockets = sockets;
    window.WebSocket = class extends Native { constructor(...args: ConstructorParameters<typeof WebSocket>) { super(...args); sockets.push(this); } };
  });
  await page.reload(); await expect(page.locator("#connectionStatus")).toBeHidden();
  await open(page); await readFilter(page);
  await expect(card(page, "mock-current").locator(".sessionLaneDrawerPreview")).not.toContainText("Preview unavailable");
  await page.getByRole("button", { name: "List", exact: true }).click();
  const search = page.getByRole("searchbox"); await search.fill("mock");
  const body = page.locator(".sessionLaneDrawerBody");
  const scroll = await body.evaluate((node) => { node.style.maxHeight = "80px"; node.scrollTop = 25; return node.scrollTop; }); expect(scroll).toBeGreaterThan(0);
  const requests: string[] = [];
  page.on("request", request => { if (request.url().includes("/response-previews?")) requests.push(request.url()); });
  await page.evaluate(() => (window as unknown as { overviewSockets: WebSocket[] }).overviewSockets.at(-1)!.close());
  await expect.poll(() => page.evaluate(() => (window as unknown as { overviewSockets: WebSocket[] }).overviewSockets.length)).toBeGreaterThan(1);
  await expect(search).toBeFocused(); await expect(search).toHaveValue("mock");
  expect(requests).toEqual([]);
  await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-layout", "list");
  expect(await body.evaluate((node) => node.scrollTop)).toBe(scroll);
});

test("two background sessions stream concurrently in one drawer over the shared socket", async ({ page }) => {
  await page.request.post("/api/sessions/open", { data: { sessionId: "mock-older", cwd: "." }, headers: { "x-pi-web-client-id": "overview-background" } });
  await open(page);
  await Promise.all(["mock-current", "mock-older"].map((sessionId) => page.request.post("/api/prompt", { data: { sessionId, message: "slow tool progress demo overview" }, headers: { "x-pi-web-client-id": "overview-background" } })));
  for (const id of ["mock-current", "mock-older"]) {
    await expect(card(page, id)).toHaveClass(/running/);
    await expect(card(page, id).locator(".sessionLaneDrawerPreview")).toContainText("Let me check", { timeout: 8000 });
  }
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
});

test("filtered lane actions preserve hidden pinned entries", async ({ page }) => {
  await open(page); await page.getByRole("searchbox").fill("Older");
  await card(page, "mock-older").getByRole("button", { name: "Session actions", exact: true }).click();
  await page.getByRole("button", { name: "Move to Bookmarks", exact: true }).click();
  await expect(card(page, "mock-older")).toBeHidden();
  await expect.poll(async () => {
    const { sessionUiState } = await (await page.request.get("/api/session-ui-state")).json();
    return sessionUiState.lanes.map((entry: { sessionId: string; lane: string }) => `${entry.sessionId}:${entry.lane}`).sort();
  }).toEqual(["mock-current:pinned", "mock-older:bookmarks", "remote-session:parked"]);
});

test("a stale hydration response and replay cannot clobber a newer live snapshot", async ({ page }) => {
  let release!: () => void; const gate = new Promise<void>((done) => { release = done; }); let seen!: () => void; const captured = new Promise<void>((done) => { seen = done; });
  await page.route("**/api/sessions/response-previews?*", async (route) => { const response = await route.fetch(); seen(); await gate; await route.fulfill({ response }); });
  await open(page); await captured;
  await snapshot(page, "mock-older", "New authoritative text");
  await expect(card(page, "mock-older").locator(".sessionLaneDrawerPreview")).toContainText("New authoritative text");
  release(); await snapshot(page, "mock-older", "Stale replay", true);
  await expect(card(page, "mock-older").locator(".sessionLaneDrawerPreview")).toContainText("New authoritative text");
  await page.getByRole("button", { name: "Close session overview" }).click();
  await page.unroute("**/api/sessions/response-previews?*"); await open(page);
  await expect(card(page, "mock-older").locator(".sessionLaneDrawerPreview")).not.toContainText("New authoritative text");
});

test("sync-required reconciles previews and keeps search, layout and focus", async ({ page }) => {
  await open(page); await readFilter(page);
  await snapshot(page, "mock-current", "temporary stale text");
  await expect(card(page, "mock-current").locator(".sessionLaneDrawerPreview")).toContainText("temporary stale text");
  await page.getByRole("button", { name: "List", exact: true }).click();
  const search = page.getByRole("searchbox"); await search.fill("mock");
  const requests: string[] = [];
  page.on("request", request => { if (request.url().includes("/response-previews?")) requests.push(request.url()); });
  await page.request.post("/api/mock/event", { data: { type: "sync_required", latestSeq: 0 } });
  await expect(page.locator(".sessionLaneDrawerPreview")).toHaveCount(0);
  expect(requests).toEqual([]);
  await expect(search).toBeFocused(); await expect(search).toHaveValue("mock");
  await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-layout", "list");
});

test("real background streaming updates a visible card while selection and drafts stay untouched", async ({ page }) => {
  await page.locator('.sessionBarTab[data-session-id="mock-older"]').click();
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  await page.locator("#prompt").fill("older draft"); await open(page); await readFilter(page);
  await page.request.post("/api/prompt", { data: { sessionId: "mock-current", message: "slow tool pending tool refresh overview stream" }, headers: { "x-pi-web-client-id": "overview-test" } });
  await expect(card(page, "mock-current")).toHaveClass(/running/);
  await expect(card(page, "mock-current").locator(".sessionLaneDrawerPreview")).toContainText("Let me check", { timeout: 8000 });
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  await page.getByRole("button", { name: "Close session overview" }).click();
  await expect(page.locator("#prompt")).toHaveValue("older draft");
});

test("keyboard session actions own focus and Escape dismisses only the topmost dialog", async ({ page }) => {
  await open(page); await readFilter(page);
  const actions = card(page, "mock-current").getByRole("button", { name: "Session actions", exact: true });
  await actions.focus(); await page.keyboard.press("Enter");
  const inspector = page.getByRole("dialog", { name: "Actions for Current mock session" });
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole("button", { name: "Remove from lanes", exact: true })).toBeFocused();
  await page.keyboard.press("Shift+Tab"); await expect(inspector.getByRole("button", { name: "Remove", exact: true })).toBeFocused();
  await page.keyboard.press("Tab"); await expect(inspector.getByRole("button", { name: "Remove from lanes", exact: true })).toBeFocused();
  await page.keyboard.press("Escape"); await expect(inspector).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Session overview", exact: true })).toBeVisible(); await expect(actions).toBeFocused();
  await page.keyboard.press("Escape"); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
});

test("completion while covered does not automatically mark the current conversation read", async ({ page }) => {
  await page.locator("#prompt").fill("slow tool pending tool refresh overview completion"); await page.locator("#primaryButton").click();
  await expect(page.locator("#stopButton")).toBeVisible(); await open(page);
  const readRequests: string[] = [];
  page.on("request", (request) => { if (request.url().endsWith("/api/session-ui-state/read")) readRequests.push(request.url()); });
  await expect(card(page, "mock-current")).toBeVisible();
  await expect(card(page, "mock-current")).not.toHaveClass(/running/, { timeout: 10000 });
  await expect(card(page, "mock-current")).toHaveClass(/unread/);
  expect(readRequests).toHaveLength(0);
});

test("trackpad zoom is captured only inside non-media conversation targets", async ({ page }) => {
  const dispatch = async (target: string, deltaY: number, ctrlKey: boolean) => page.locator(target).evaluate((node, args) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...args }); node.dispatchEvent(event); return event.defaultPrevented;
  }, { deltaY, ctrlKey });
  expect(await dispatch("#prompt", 100, true)).toBe(false);
  expect(await dispatch("#messages", 100, false)).toBe(false);
  expect(await dispatch("#messages", 30, true)).toBe(true); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  expect(await dispatch("#messages", 60, true)).toBe(true); await expect(page.getByRole("dialog", { name: "Session overview", exact: true })).toBeVisible();
});

test("touch pinch threshold/cancel and media exclusion leave ordinary scrolling native", async ({ page }) => {
  const gesture = async (kind: "small" | "pinch" | "cancel" | "single" | "image") => page.evaluate((kind) => {
    const messages = document.querySelector("#messages")!;
    let target: Element = messages;
    if (kind === "image") { target = document.createElement("img"); messages.append(target); }
    const touches = (gap: number) => [new Touch({ identifier: 1, target, clientX: 100, clientY: 200 }), new Touch({ identifier: 2, target, clientX: 100 + gap, clientY: 200 })];
    const send = (type: string, gap: number, single = false) => { const list = touches(gap); const event = new TouchEvent(type, { bubbles: true, cancelable: true, touches: single ? list.slice(0, 1) : list }); target.dispatchEvent(event); return event.defaultPrevented; };
    const prevented = send("touchstart", 200, kind === "single");
    if (kind === "cancel") send("touchcancel", 200);
    send("touchmove", kind === "small" ? 180 : 130, kind === "single");
    send("touchend", 130); return prevented;
  }, kind);
  expect(await gesture("small")).toBe(true); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await gesture("cancel"); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  expect(await gesture("single")).toBe(false); expect(await gesture("image")).toBe(false);
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await gesture("pinch"); await expect(page.getByRole("dialog", { name: "Session overview", exact: true })).toBeVisible();
});

test("real mobile touch preserves native scroll and image zoom but opens overview for conversation pinch", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Native touch/zoom arbitration is exercised on the mobile project");
  const cdp = await page.context().newCDPSession(page);
  const messages = page.locator("#messages"); await messages.evaluate((node) => { node.scrollTop = 0; });
  const bounds = (await messages.boundingBox())!; const x = bounds.x + bounds.width / 2; const y = bounds.y + Math.min(300, bounds.height - 40);
  const send = async (type: string, points: Array<{ x: number; y: number; id: number }>) => { await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points }); await page.evaluate(() => new Promise(requestAnimationFrame)); };
  await send("touchStart", [{ x, y, id: 1 }]);
  for (let i = 1; i <= 6; i++) await send("touchMove", [{ x, y: y - i * 25, id: 1 }]);
  await send("touchEnd", []); await expect.poll(() => messages.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await send("touchStart", [{ x: x - 80, y, id: 1 }, { x: x + 80, y, id: 2 }]);
  await send("touchMove", [{ x: x - 40, y, id: 1 }, { x: x + 40, y, id: 2 }]); await send("touchEnd", []);
  await expect(page.getByRole("dialog", { name: "Session overview", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close session overview" }).click();
  await messages.evaluate((node) => {
    const image = document.createElement("img"); image.id = "overview-zoom-image"; image.width = 180; image.height = 180;
    image.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><rect width="180" height="180" fill="gold"/></svg>';
    node.prepend(image); node.scrollTop = 0;
  });
  const image = (await page.locator("#overview-zoom-image").boundingBox())!; const ix = image.x + 90; const iy = image.y + 90;
  await send("touchStart", [{ x: ix - 20, y: iy, id: 1 }, { x: ix + 20, y: iy, id: 2 }]);
  for (let i = 1; i <= 6; i++) await send("touchMove", [{ x: ix - 20 - i * 10, y: iy, id: 1 }, { x: ix + 20 + i * 10, y: iy, id: 2 }]);
  await send("touchEnd", []);
  await expect.poll(() => page.evaluate(() => window.visualViewport?.scale || 1)).toBeGreaterThan(1.1);
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
});

test("visible previews reuse message, thinking and tool presentation with passive markdown and useful multiline tails", async ({ page }) => {
  const projected = assistantPreview([
    { role: "user", entryId: "u", content: "Inspect the deployment\nCheck permissions before publishing." },
    { role: "assistant", entryId: "a", content: [{ type: "thinking", thinking: "**Inspecting request**\n\nChecking the deployment safely." }, { type: "text", text: "Checking **deployment** files.\n\n- configuration\n- permissions" }, { type: "toolCall", id: "read-1", name: "read", arguments: { secret: "never copied" } }] },
    { role: "toolResult", toolCallId: "read-1", toolName: "read", isError: true, content: [{ type: "text", text: "Permission denied\nRetry with the authorized account." }] },
    { role: "assistant", entryId: "answer", content: "Deployment is **blocked**.\n\nUse the authorized account, then retry.\n\n[Report](/api/artifacts/report.md) ![private image](https://passive.invalid/image.png)" },
  ]);
  const userOnly = assistantPreview([{ role: "user", entryId: "pending-user", content: "Please inspect the latest changes.\nNo assistant response has arrived yet." }]);
  await page.route("**/api/sessions/response-previews?*", route => {
    const ids = new URL(route.request().url()).searchParams.getAll("id");
    return route.fulfill({ json: { previews: Object.fromEntries(ids.map(id => [id, id === "mock-current" ? projected : userOnly])) } });
  });
  const mediaRequests: string[] = []; page.on("request", request => { if (request.url().includes("passive.invalid")) mediaRequests.push(request.url()); });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 800 });
    await open(page); await readFilter(page);
    const first = card(page, "mock-current"); const second = card(page, "mock-older");
    await expect(first.locator(".toolCard--thinking")).toContainText("Checking the deployment safely.");
    await expect(first.locator(".toolCard--error")).toContainText("Permission denied");
    await expect(first.locator(".toolCard")).toHaveCount(2); // paired result is not a duplicate card
    await expect(first.locator(".message.assistant strong").last()).toHaveText("blocked");
    await expect(second.locator(".message.user .body")).toContainText("No assistant response has arrived yet.");
    await expect(first.locator(".sessionLaneDrawerPreview")).toHaveAttribute("data-owner-session-id", "mock-current");
    await expect(first.locator(".sessionLaneDrawerPreview a,.sessionLaneDrawerPreview button,.sessionLaneDrawerPreview img,.sessionLaneDrawerPreview iframe")).toHaveCount(0);
    const bounds = await Promise.all([first.boundingBox(), second.boundingBox()]);
    expect(Math.abs(bounds[0]!.y - bounds[1]!.y)).toBeLessThan(1);
    expect(bounds[1]!.x).toBeGreaterThan(bounds[0]!.x + bounds[0]!.width);
    expect(await first.locator(".sessionLaneDrawerPreview").evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(8);
    await page.screenshot({ animations: "disabled", path: `.pi/web/artifacts/overview-shared-transcript-${width}.png` });
    await page.getByRole("button", { name: "Close session overview" }).click();
  }
  expect(mediaRequests).toEqual([]);
});

test("only viewport cards hydrate, scrolled-in cards refresh, hidden cards stop live retention and close aborts loads", async ({ page }) => {
  const ids = Array.from({ length: 40 }, (_, i) => `preview-session-${i}`);
  const now = new Date().toISOString();
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: now }, ...ids.map(sessionId => ({ sessionId, lane: "pinned" as const, since: now }))], sessionUnreadStates: ids.map(sessionId => ({ sessionId, unreadAt: now, updatedAt: now })) });
  await page.reload(); await expect(page.locator("#connectionStatus")).toBeHidden();
  const batches: string[][] = [];
  await page.route("**/api/sessions/response-previews?*", async route => {
    const batch = new URL(route.request().url()).searchParams.getAll("id"); batches.push(batch);
    await route.fulfill({ json: { previews: Object.fromEntries(batch.map(id => [id, assistantPreview([{ role: "user", content: `Recent message for ${id}\nsecond line` }])])) } });
  });
  const messages: string[] = []; page.on("request", request => { if (new URL(request.url()).pathname === "/api/messages") messages.push(request.url()); });
  await open(page); await expect(card(page, ids[0]).locator(".message.user")).toContainText(ids[0]);
  expect(batches.flat()).not.toContain(ids.at(-1)); expect(batches.every(batch => batch.length <= 32)).toBe(true);
  await card(page, ids.at(-1)!).scrollIntoViewIfNeeded();
  await expect(card(page, ids.at(-1)!).locator(".message.user")).toContainText(ids.at(-1)!);
  await expect.poll(() => batches.flat().includes(ids.at(-1)!)).toBe(true);
  await snapshot(page, ids[0], "offscreen update must not be retained");
  await card(page, ids[0]).scrollIntoViewIfNeeded();
  await expect(card(page, ids[0]).locator(".sessionLaneDrawerPreview")).not.toContainText("offscreen update must not be retained");
  const search = page.getByRole("searchbox"); await search.fill(ids.at(-1)!);
  await expect(card(page, ids[0])).toBeHidden();
  await snapshot(page, ids[0], "hidden update must not be retained");
  await search.clear(); await card(page, ids[0]).scrollIntoViewIfNeeded();
  await expect(card(page, ids[0]).locator(".sessionLaneDrawerPreview")).not.toContainText("hidden update must not be retained");
  await page.getByRole("button", { name: "Close session overview" }).click();
  expect(messages).toEqual([]); // never hydrate full transcripts or open sessions for preview
});

test("live or hydrated preview layout is deferred during a held reorder and catches up on release", async ({ page }) => {
  await open(page); await readFilter(page);
  await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  const current = card(page, "mock-current"); const preview = current.locator(".sessionLaneDrawerPreview");
  await expect(preview).toHaveAttribute("data-status", "ready");
  await expect(page.locator(".sessionLaneDrawer")).toHaveCSS("transform", "none");
  const handle = current.locator(".sessionLaneDragHandle"); await expect(handle).toBeEnabled();
  const heading = page.locator('.sessionLaneDrawerSection[data-lane="bookmarks"] .sessionLaneDrawerHeading');
  const before = (await heading.boundingBox())!; const start = (await handle.boundingBox())!;
  const pointer = { pointerId: 91, pointerType: "mouse", isPrimary: true, button: 0 };
  await handle.dispatchEvent("pointerdown", { ...pointer, clientX: start.x + 4, clientY: start.y + 4 });
  await snapshot(page, "mock-current", "New message during held reorder\nThe latest projection should appear after release.", false, true);
  await page.waitForTimeout(180); // cover the projection's 100ms paint coalescing window
  await expect(preview).not.toContainText("New message during held reorder");
  expect(Math.abs((await heading.boundingBox())!.y - before.y)).toBeLessThan(1);
  await page.evaluate(id => window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: id, pointerType: "mouse", bubbles: true })), pointer.pointerId);
  await expect(preview).toContainText("New message during held reorder");
  await expect(page.locator(".sessionInspector")).toHaveCount(0);
});

test("delayed viewport hydration preserves held drop geometry and paints after a successful drop", async ({ page }) => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/sessions/response-previews?*", async route => {
    await gate;
    const ids = new URL(route.request().url()).searchParams.getAll("id");
    await route.fulfill({ json: { previews: Object.fromEntries(ids.map(id => [id, assistantPreview([{ role: "assistant", content: "Hydrated message during held reorder\nMultiple useful recent lines\nTool activity remains bounded\nRelease paints the latest." }])])) } });
  });
  await open(page); await readFilter(page); await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  const current = card(page, "mock-current"); const preview = current.locator(".sessionLaneDrawerPreview");
  await expect(preview).toHaveText("Loading messages…");
  await expect(page.locator(".sessionLaneDrawer")).toHaveCSS("transform", "none");
  const handle = current.locator(".sessionLaneDragHandle"); const start = (await handle.boundingBox())!;
  const destination = page.locator('.sessionLaneDrawerSection[data-lane="bookmarks"]'); const before = (await destination.boundingBox())!;
  const pointer = { pointerId: 95, pointerType: "mouse", isPrimary: true, button: 0 };
  await handle.dispatchEvent("pointerdown", { ...pointer, clientX: start.x + 4, clientY: start.y + 4 });
  const hydrated = page.waitForResponse(response => response.url().includes("/api/sessions/response-previews")); release(); await hydrated;
  await page.waitForTimeout(180);
  await expect(preview).toHaveText("Loading messages…");
  expect(Math.abs((await destination.boundingBox())!.y - before.y)).toBeLessThan(1);
  await page.locator("body").dispatchEvent("pointermove", { ...pointer, clientX: before.x + 20, clientY: before.y + before.height / 2 });
  await expect(destination.locator(".sessionLaneDrawerDropSlot")).toHaveCount(1);
  await page.locator("body").dispatchEvent("pointerup", { ...pointer, clientX: before.x + 20, clientY: before.y + before.height / 2 });
  await expect.poll(async () => {
    const { sessionUiState } = await (await page.request.get("/api/session-ui-state")).json();
    return sessionUiState.lanes.find((entry: { sessionId: string }) => entry.sessionId === "mock-current").lane;
  }).toBe("bookmarks");
  // The authoritative lane patch rebuilds the drawer; wait for that settlement
  // before scrolling a phone drop that may land outside the lazy viewport.
  await expect(page.locator(".sessionLaneDrawerCard.settling")).toHaveCount(0);
  await expect(page.locator(".sessionLaneDrawer")).toHaveCSS("transform", "none");
  await destination.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]').scrollIntoViewIfNeeded();
  await expect(destination.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerPreview')).toContainText("Hydrated message during held reorder");
});

test("lost capture, blur, filtering and close cannot leave drawer preview paints deferred", async ({ page }) => {
  await open(page); await readFilter(page); await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  const current = card(page, "mock-current"); const preview = current.locator(".sessionLaneDrawerPreview");
  await expect(preview).toHaveAttribute("data-status", "ready");
  for (const mode of ["lostpointercapture", "blur", "filter"]) {
    const handle = current.locator(".sessionLaneDragHandle"); const rect = (await handle.boundingBox())!;
    await handle.dispatchEvent("pointerdown", { pointerId: 92, pointerType: "mouse", isPrimary: true, button: 0, clientX: rect.x + 4, clientY: rect.y + 4 });
    await snapshot(page, "mock-current", `Latest after ${mode}`, false, true); await page.waitForTimeout(180);
    await expect(preview).not.toContainText(`Latest after ${mode}`);
    if (mode === "lostpointercapture") await handle.dispatchEvent("lostpointercapture", { pointerId: 92 });
    else if (mode === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    else await page.getByRole("searchbox").fill("Current");
    await expect(preview).toContainText(`Latest after ${mode}`);
    await expect(current).not.toHaveClass(/reorder-pressed|dragging/);
    if (mode === "filter") await page.getByRole("searchbox").clear();
  }
  const handle = current.locator(".sessionLaneDragHandle"); const rect = (await handle.boundingBox())!;
  await handle.dispatchEvent("pointerdown", { pointerId: 93, pointerType: "mouse", isPrimary: true, button: 0, clientX: rect.x + 4, clientY: rect.y + 4 });
  await page.getByRole("button", { name: "Close session overview" }).click();
  await open(page); await readFilter(page);
  await snapshot(page, "mock-current", "Fresh live message after close and reopen", false, true);
  await expect(card(page, "mock-current").locator(".sessionLaneDrawerPreview")).toContainText("Fresh live message after close and reopen");
});

test("a remote lane mutation cancels a held reorder instead of persisting its stale DOM order", async ({ page }) => {
  await open(page); await readFilter(page); await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  const handle = card(page, "mock-current").locator(".sessionLaneDragHandle"); const rect = (await handle.boundingBox())!;
  await handle.dispatchEvent("pointerdown", { pointerId: 94, pointerType: "mouse", isPrimary: true, button: 0, clientX: rect.x + 4, clientY: rect.y + 4 });
  await seedSessionUiState(page, { lanes: [
    { sessionId: "mock-current", lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" },
    { sessionId: "mock-older", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
    { sessionId: "remote-session", lane: "parked", since: "2026-01-01T00:00:00.000Z" },
  ] });
  await expect(page.locator('.sessionLaneDrawerSection[data-lane="bookmarks"] .sessionLaneDrawerCard[data-session-id="mock-current"]')).toBeVisible();
  await expect(card(page, "mock-current")).not.toHaveClass(/reorder-pressed|dragging/);
  await page.locator("body").dispatchEvent("pointerup", { pointerId: 94, pointerType: "mouse", isPrimary: true, button: 0 });
  const { sessionUiState } = await (await page.request.get("/api/session-ui-state")).json();
  expect(sessionUiState.lanes.find((entry: { sessionId: string }) => entry.sessionId === "mock-current").lane).toBe("bookmarks");
});

test("remote order wins an immediate pointer release before deferred drawer paint", async ({ page }) => {
  await open(page); await readFilter(page); await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  const current = card(page, "mock-current"); await expect(current.locator(".sessionLaneDrawerPreview")).toHaveAttribute("data-status", "ready");
  await expect(page.locator(".sessionLaneDrawer")).toHaveCSS("transform", "none");
  await page.waitForTimeout(220); // drain startup hydration paints before controlling the clock
  const handle = current.locator(".sessionLaneDragHandle"); const rect = (await handle.boundingBox())!;
  const pointer = { pointerId: 96, pointerType: "mouse", isPrimary: true, button: 0, clientX: rect.x + 4, clientY: rect.y + 40 };
  await handle.dispatchEvent("pointerdown", { ...pointer, clientY: rect.y + 4 });
  await page.locator("body").dispatchEvent("pointermove", pointer); await expect(current).toHaveClass(/dragging/);
  await page.evaluate(() => {
    const native = window.setTimeout; const held: Array<() => void> = []; let serial = 1_000_000;
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      if (timeout === 100 && typeof handler === "function") { held.push(() => handler(...args)); return ++serial; }
      return native.call(window, handler, timeout, ...args);
    }) as typeof window.setTimeout;
    (window as unknown as { resumeOverviewPaints: () => void }).resumeOverviewPaints = () => { window.setTimeout = native; held.splice(0).forEach(callback => callback()); };
  });
  try {
    await seedSessionUiState(page, { lanes: [
      { sessionId: "mock-older", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" },
      { sessionId: "remote-session", lane: "parked", since: "2026-01-01T00:00:00.000Z" },
    ] });
    // The bar proves the authoritative state was applied, while drawer paint is
    // deliberately held. Releasing now must cancel, never commit the old DOM.
    await expect.poll(() => page.locator(".sessionBarTab.laned").first().getAttribute("data-session-id")).toBe("mock-older");
    await expect(current).toHaveClass(/dragging/);
    await page.locator("body").dispatchEvent("pointerup", pointer);
    await expect(current).not.toHaveClass(/dragging|reorder-pressed/);
    const { sessionUiState } = await (await page.request.get("/api/session-ui-state")).json();
    expect(sessionUiState.lanes.map((entry: { sessionId: string }) => entry.sessionId)).toEqual(["mock-older", "mock-current", "remote-session"]);
  } finally {
    await page.evaluate(() => (window as unknown as { resumeOverviewPaints: () => void }).resumeOverviewPaints());
  }
  await expect(page.locator('.sessionLaneDrawerSection[data-lane="pinned"] .sessionLaneDrawerCard').first()).toHaveAttribute("data-session-id", "mock-older");
});

test("loading, network error, genuinely empty and unavailable previews stay distinct", async ({ page }) => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let phase = 0;
  await page.route("**/api/sessions/response-previews?*", async route => {
    if (phase === 0) { await gate; await route.fulfill({ status: 503, body: "offline" }); return; }
    const ids = new URL(route.request().url()).searchParams.getAll("id");
    await route.fulfill({ json: { previews: Object.fromEntries(ids.map(id => [id, { status: phase === 1 ? "empty" : "unavailable" }])) } });
  });
  await open(page); const preview = card(page, "mock-older").locator(".sessionLaneDrawerPreview");
  await expect(preview).toHaveText("Loading messages…"); release();
  await expect(preview).toHaveText("Could not load messages");
  phase = 1; await page.request.post("/api/mock/event", { data: { type: "sync_required", latestSeq: 0 } });
  await expect(preview).toHaveText("No messages yet");
  phase = 2; await page.request.post("/api/mock/event", { data: { type: "sync_required", latestSeq: 0 } });
  await expect(preview).toHaveText("Preview unavailable");
});

test("real live thinking appears in the compact canonical card before assistant prose", async ({ page }) => {
  await page.locator("#prompt").fill("untouched draft"); await open(page);
  await page.request.post("/api/prompt", { data: { sessionId: "mock-current", message: "thinking card overview progress" }, headers: { "x-pi-web-client-id": "overview-thinking" } });
  const current = card(page, "mock-current");
  await expect(current.locator(".toolCard--thinking")).toContainText("Inspecting request");
  const promptMessage = current.locator(".message.user").filter({ hasText: "thinking card overview progress" });
  await expect(promptMessage).toHaveCount(1);
  await expect(current.locator(".message.assistant").last()).toContainText("Final answer after thinking.");
  await page.getByRole("button", { name: "Close session overview" }).click();
  await expect(page.locator("#prompt")).toHaveValue("untouched draft");
});

test("full session and preview share minimal defaults through the same ordered event sequence", async ({ page }) => {
  let history: unknown[] = [{ role: "assistant", raw: { role: "assistant", content: [{ type: "thinking", thinking: "Saved initial reasoning. ".repeat(100) }] } }];
  let projected: ResponsePreview = assistantPreview(history);
  await page.route("**/api/settings", route => route.request().method() === "GET" ? route.fulfill({ json: { settings: { appearance: { density: "minimal" } } } }) : route.continue());
  await page.route("**/api/messages?*", route => route.fulfill({ json: { messages: history } }));
  await page.route("**/api/sessions/response-previews?*", route => {
    const ids = new URL(route.request().url()).searchParams.getAll("id");
    return route.fulfill({ json: { previews: Object.fromEntries(ids.map(id => [id, projected])) } });
  });
  await page.reload(); await expect(page.locator("#connectionStatus")).toBeHidden();
  await open(page); await readFilter(page);
  const preview = card(page, "mock-current").locator(".sessionLaneDrawerPreview");
  const states = (root: import("@playwright/test").Locator) => root.locator(".activitySummary").evaluateAll(groups => groups.map(group => ({
    label: group.querySelector(".activitySummaryToggle")!.firstElementChild!.textContent,
    collapsed: group.classList.contains("activitySummary--collapsed"), hidden: (group.querySelector(".activitySummaryBody") as HTMLElement).hidden,
    cards: [...group.querySelectorAll<HTMLElement>(".toolCard")].map(card => ({
      collapsed: card.classList.contains("toolCard--compactCollapsed"), streaming: card.classList.contains("toolCard--thinkingStreaming"),
      bodyVisible: [...card.querySelectorAll<HTMLElement>(".toolCardBody")].some(body => body.getClientRects().length > 0 && body.getBoundingClientRect().height > 0),
      contentVisibility: getComputedStyle(card).contentVisibility,
      details: [...card.querySelectorAll<HTMLDetailsElement>("details")].map(details => details.open),
    })),
  })));
  const send = async (event: PreviewEvent) => {
    projected = applyPreviewEvent(projected, event) ?? projected;
    await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event } });
    await page.request.post("/api/mock/event", { data: { type: "session_response_preview", sessionId: "mock-current", preview: projected } });
    await expect(preview).toHaveAttribute("data-preview", JSON.stringify(projected));
  };
  const parity = async (collapsed: boolean[]) => {
    await expect.poll(async () => (await states(page.locator("#messages"))).map(group => group.collapsed)).toEqual(collapsed);
    await expect.poll(async () => {
      const full = await states(page.locator("#messages")); const bounded = await states(preview);
      return bounded.length > 0 && JSON.stringify(bounded) === JSON.stringify(full.slice(-bounded.length));
    }).toBe(true);
  };
  const capture = async (phase: string) => {
    for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.screenshot({ path: `.pi/web/artifacts/minimal-lifecycle-${phase}-${viewport.width}.png` });
      // Evidence only: expose the real underlying full-session DOM without
      // changing disclosure state, selection, filters or transcript controllers.
      const backdrop = page.locator(".sessionLaneDrawerBackdrop");
      await backdrop.evaluate(node => { (node as HTMLElement).style.visibility = "hidden"; });
      try { await page.screenshot({ path: `.pi/web/artifacts/minimal-lifecycle-${phase}-full-${viewport.width}.png` }); }
      finally { await backdrop.evaluate(node => { (node as HTMLElement).style.visibility = ""; }); }
    }
  };
  await parity([true]); await capture("saved-default");
  expect((await states(preview)).flatMap(group => group.cards).every(card => card.collapsed && !card.bodyVisible)).toBe(true);
  await page.getByRole("button", { name: "Close session overview" }).click();
  history = []; projected = assistantPreview([]);
  await page.reload(); await expect(page.locator("#connectionStatus")).toBeHidden();
  await open(page); await readFilter(page);
  await send({ type: "agent_start" });
  await send({ type: "message_start", message: { role: "assistant", content: [] } });
  await send({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
  await parity([false]);
  await send({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Inspect the lifecycle before answering. ".repeat(50) } });
  await parity([false]);
  expect((await states(preview)).flatMap(group => group.cards).every(card => card.collapsed && !card.bodyVisible)).toBe(true);
  await capture("thinking");
  await send({ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0 } });
  await parity([false]); // Full-session streaming-tail rule keeps the last evidence open.
  await send({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 1 } });
  await parity([true]); // Explicit zero-text boundary survives bounded projection before prose arrives.
  await send({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "The next assistant prose closes preceding evidence." } });
  await parity([true]); await capture("after-prose");
  await send({ type: "message_end", message: { role: "assistant", content: [{ type: "thinking", thinking: "Inspect lifecycle" }, { type: "text", text: "The next assistant prose closes preceding evidence." }] } });
  await send({ type: "tool_execution_start", toolCallId: "parity-tool", toolName: "bash" }); await parity([true, false]);
  await send({ type: "tool_execution_end", toolCallId: "parity-tool", toolName: "bash", result: "Completed output" }); await parity([true, false]);
  await send({ type: "message_start", message: { role: "assistant", content: [] } }); await parity([true, false]);
  await send({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } }); await parity([true, true]);
  await send({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Verified tool output." } }); await parity([true, true]);
  await send({ type: "tool_execution_start", toolCallId: "user-boundary-tool", toolName: "read" }); await parity([true, true, false]);
  await send({ type: "tool_execution_end", toolCallId: "user-boundary-tool", toolName: "read", result: "Completed before next user" }); await parity([true, true, false]);
  await send({ type: "message_end", message: { role: "user", content: "Next user request" } }); await parity([true, true, true]);
  await capture("after-user");
  await send({ type: "tool_execution_start", toolCallId: "parity-error", toolName: "read" }); await parity([true, true, true, false]);
  await send({ type: "tool_execution_end", toolCallId: "parity-error", toolName: "read", isError: true, result: "Permission denied" });
  await parity([true, true, true]);
  await expect(preview.locator(".toolCard--error")).toHaveCount(1);
  await expect(page.locator("#messages .toolCard--error")).toHaveCount(1);
  await send({ type: "agent_settled" });
  // The last-N projection may have dropped an older group. Remaining groups
  // retain canonical collapse metadata; errors are never forced into summaries.
  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.screenshot({ path: `.pi/web/artifacts/lifecycle-${viewport.width}.png` });
  }
});

test("overview uniformly scales canonical minimal transcripts without changing full sessions", async ({ page }) => {
  let active = true;
  await page.route("**/api/sessions/response-previews?*", async route => {
    const ids = new URL(route.request().url()).searchParams.getAll("id");
    let preview = assistantPreview([{ role: "assistant", content: "Layout verified.\n```ts\nconst compact = true;\n```" }]);
    preview = applyPreviewEvent(preview, { type: "agent_start" })!;
    preview = applyPreviewEvent(preview, { type: "message_start", message: { role: "assistant", content: [] } })!;
    preview = applyPreviewEvent(preview, { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Inspect the failing layout and preserve the current conversation preference." } })!;
    preview = applyPreviewEvent(preview, { type: "tool_execution_start", toolCallId: "compact-check", toolName: "bash" })!;
    if (!active) {
      preview = applyPreviewEvent(preview, { type: "tool_execution_end", toolCallId: "compact-check", toolName: "bash", result: "Typecheck passed." })!;
      preview = applyPreviewEvent(preview, { type: "agent_settled" })!;
    }
    await route.fulfill({ json: { previews: Object.fromEntries(ids.map(id => [id, preview])) } });
  });
  const fullStyle = () => page.locator("#messages .message.assistant").first().evaluate(node => {
    const css = getComputedStyle(node); return { font: css.fontSize, line: css.lineHeight, padding: css.padding };
  });
  for (const density of ["comfortable", "compact", "minimal"]) {
    await page.evaluate(value => { document.documentElement.dataset.density = value; }, density);
    const before = await fullStyle();
    await open(page);
    const preview = card(page, "mock-older").locator(".sessionLaneDrawerPreview");
    const source = preview.locator(".sessionPreviewTranscript");
    await expect(source).toHaveAttribute("data-transcript-density", "minimal");
    await expect(preview.locator(".activitySummaryToggle")).toContainText("1 tool · 1 thinking");
    await expect(preview.locator(".activitySummaryStatus")).toHaveText("running");
    expect(await source.evaluate(node => getComputedStyle(node).fontSize)).toBe(before.font);
    const parity = await source.evaluate(surface => {
      const reference = surface.cloneNode(true) as HTMLElement;
      reference.className = "compactReference";
      Object.assign(reference.style, { position: "fixed", left: "-10000px", top: "0", width: `${surface.offsetWidth}px`, display: "flex", flexDirection: "column" });
      document.body.append(reference);
      const checks = [".message.assistant", ".activitySummary", ".activitySummaryHeader", ".activitySummaryToggle", ".activitySummaryStatus", "code"].map(selector => {
        const node = surface.querySelector<HTMLElement>(selector)!; const normal = reference.querySelector<HTMLElement>(selector)!;
        const css = getComputedStyle(node); const base = getComputedStyle(normal); const rect = node.getBoundingClientRect();
        return { normalMetrics: ["fontSize", "lineHeight", "padding", "borderRadius"].every(key => css[key as keyof CSSStyleDeclaration] === base[key as keyof CSSStyleDeclaration]), widthRatio: rect.width / normal.getBoundingClientRect().width, heightRatio: rect.height / normal.getBoundingClientRect().height };
      });
      reference.remove(); return checks;
    });
    for (const check of parity) {
      expect(check.normalMetrics).toBe(true);
      expect(check.widthRatio).toBeCloseTo(.5, 1);
      expect(check.heightRatio).toBeCloseTo(.5, 1);
    }
    expect(await preview.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(await fullStyle()).toEqual(before);
    await expect(page.locator("html")).toHaveAttribute("data-density", density);
    await page.getByRole("button", { name: "Close session overview" }).click();
    expect(await fullStyle()).toEqual(before);
  }
  active = false; await open(page);
  const summary = card(page, "mock-older").locator(".activitySummary");
  await expect(summary).toHaveClass(/activitySummary--collapsed/);
  await expect(summary.locator(".activitySummaryToggle")).toHaveText("1 tool · 1 thinking");
  await expect(summary.locator(".activitySummaryBody")).toBeHidden();
  await expect(summary.locator("button")).toHaveCount(0);
});

test("compact canonical overview retains accessible bucket filters, Recents and lane tabs", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 }); await open(page);
  const drawer = page.locator(".sessionLaneDrawer");
  await expect(drawer.locator(":scope > footer")).toHaveCount(0);
  await expect(drawer.locator(":scope > header").getByRole("button", { name: "Close session overview" })).toBeVisible();
  await expect(drawer.locator(".sessionLaneDrawerBucketFilters")).toBeHidden();
  const search = page.getByRole("searchbox", { name: "Search lanes" });
  await search.fill("no-session-matches-this-filter");
  await page.getByRole("button", { name: "List", exact: true }).focus();
  await page.keyboard.press("Tab");
  const summary = drawer.locator(".sessionOverviewBuckets summary");
  await expect(summary).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(drawer.locator(".sessionLaneDrawerBucketFilters")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeVisible();
  await expect(drawer.locator(".sessionLaneDrawerBucketFilters")).toBeHidden();
  await expect(summary).toBeFocused();
  await search.clear();
  await summary.click();
  await page.getByRole("button", { name: "Show Blue bucket", exact: true }).click();
  await expect(drawer.locator(".sessionOverviewBuckets summary")).toHaveClass(/selected/);
  await drawer.locator(".sessionOverviewBuckets summary").click();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(card(page, "mock-older")).toBeVisible();
  await page.getByRole("button", { name: "Recents and unassigned sessions", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page.locator("#sessionDrawer")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#sessionDrawer")).toBeHidden();
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await expect(drawer.getByRole("tab", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(drawer.locator(":scope > footer")).toHaveCount(0);
  await expect(drawer.locator(".sessionLaneDrawerBucketFilters")).toBeHidden();
  await page.getByRole("button", { name: "Close session overview" }).click();
  await open(page);
  await card(page, "mock-older").locator(".sessionLaneDrawerItem").click();
  await expect(drawer).toHaveCount(0);
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
});

test("single cards retain grid slots on initial load, filtering and read toggles", async ({ page }) => {
  const widths = new Map<number, number>();
  const waitForVisiblePreviews = () => expect.poll(() => page.locator(".sessionLaneDrawerBody").evaluate(body => {
    const bounds = body.getBoundingClientRect();
    const visible = [...body.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")].filter(card => { const rect = card.getBoundingClientRect(); return rect.bottom > bounds.top && rect.top < bounds.bottom && rect.width > 0; });
    return visible.length > 0 && visible.every(card => card.querySelector<HTMLElement>(".sessionLaneDrawerPreview")?.dataset.status === "ready");
  })).toBe(true);
  const viewports = [{ width: 320, height: 568, columns: 2 }, { width: 390, height: 844, columns: 2 }, { width: 768, height: 1024, columns: 4 }, { width: 1280, height: 800, columns: 6 }];
  await seedSessionUiState(page, { lanes: ["mock-current", "mock-older", "remote-session", ...Array.from({ length: 5 }, (_, i) => `grid-slot-${i}`)].map(sessionId => ({ sessionId, lane: "pinned", since: new Date().toISOString() })) });
  await page.route("**/api/sessions/response-previews?*", route => {
    const ids = new URL(route.request().url()).searchParams.getAll("id");
    return route.fulfill({ json: { previews: Object.fromEntries(ids.map(id => [id, assistantPreview([{ role: "user", content: "Verify session cards keep their track width when filtering." }, { role: "assistant", content: "Verified the responsive grid. Empty tracks remain in place, and card proportions do not change." }])])) } });
  });
  await page.reload(); await expect(page.locator("#connectionStatus")).toBeHidden();
  for (const viewport of viewports) {
    await page.setViewportSize(viewport); await open(page); await readFilter(page);
    const older = card(page, "mock-older"); const baseline = (await older.boundingBox())!;
    widths.set(viewport.width, baseline.width);
    await expect(page.locator(".sessionLaneDrawerCard:visible")).toHaveCount(8);
    await waitForVisiblePreviews();
    await page.screenshot({ path: `.pi/web/artifacts/grid-many-${viewport.width}.png` });
    const assertSingle = async () => {
      await expect(page.locator(".sessionLaneDrawerCard:visible")).toHaveCount(1);
      const box = (await older.boundingBox())!;
      expect(box.width).toBeCloseTo(baseline.width, 1);
      expect(box.width / box.height).toBeCloseTo(2 / 3, 2);
      const columns = await older.locator("..").evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length);
      expect(columns).toBe(viewport.columns);
    };
    await readFilter(page, false);
    await expect(page.locator(".sessionLaneDrawerCard:visible")).toHaveCount(2);
    await expect(card(page, "mock-current")).toBeVisible();
    expect((await older.boundingBox())!.width).toBeCloseTo(baseline.width, 1);
    await page.getByRole("searchbox", { name: "Search lanes" }).fill("Older"); await assertSingle();
    await readFilter(page); await assertSingle();
    await waitForVisiblePreviews();
    await page.screenshot({ path: `.pi/web/artifacts/single-card-filtered-${viewport.width}.png` });
    await page.getByRole("searchbox", { name: "Search lanes" }).clear();
    await page.getByRole("button", { name: "Close session overview" }).click();
  }
  const now = new Date().toISOString();
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-older", lane: "pinned", since: now }] });
  await page.reload(); await expect(page.locator("#connectionStatus")).toBeHidden();
  for (const viewport of viewports) {
    await page.setViewportSize(viewport); await open(page); await readFilter(page);
    await expect(page.locator(".sessionLaneDrawerCard:visible")).toHaveCount(1);
    const box = (await card(page, "mock-older").boundingBox())!;
    expect(box.width).toBeCloseTo(widths.get(viewport.width)!, 1);
    expect(box.width / box.height).toBeCloseTo(2 / 3, 2);
    await waitForVisiblePreviews();
    await page.screenshot({ path: `.pi/web/artifacts/single-card-initial-${viewport.width}.png` });
    await page.getByRole("button", { name: "Close session overview" }).click();
  }
});

test("short preview content starts at the top and list cards keep natural sizing", async ({ page }) => {
  await page.route("**/api/sessions/response-previews?*", route => {
    const ids = new URL(route.request().url()).searchParams.getAll("id");
    return route.fulfill({ json: { previews: Object.fromEntries(ids.map(id => [id, assistantPreview([{ role: "assistant", content: "Short latest answer." }])])) } });
  });
  await page.setViewportSize({ width: 320, height: 568 }); await open(page);
  const first = card(page, "mock-older"); const preview = first.locator(".sessionLaneDrawerPreview");
  await expect(preview).toContainText("Short latest answer.");
  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => preview.evaluate(node => {
      const bounds = node.getBoundingClientRect(); const source = node.querySelector(".sessionPreviewTranscript")!.getBoundingClientRect();
      return source.height < bounds.height && Math.abs(source.top - bounds.top) < 1 && source.bottom <= bounds.bottom && node.scrollHeight <= node.clientHeight + 1;
    })).toBe(true);
  }
  await page.getByRole("button", { name: "List", exact: true }).click();
  expect(await first.evaluate(node => getComputedStyle(node).aspectRatio)).toBe("auto");
});

test("overview whole cards keep a 2:3 ratio with bounded latest previews", async ({ page }) => {
  const ids = Array.from({ length: 20 }, (_, i) => `geometry-session-${i}`);
  const now = new Date().toISOString();
  await seedSessionUiState(page, { lanes: ids.map(sessionId => ({ sessionId, lane: "pinned", since: now })), sessionUnreadStates: ids.map(sessionId => ({ sessionId, unreadAt: now, updatedAt: now })), sessionNotes: ids.map(sessionId => ({ sessionId, note: "A long session note that wraps across several lines and must not displace actionable status", updatedAt: now })) });
  await page.reload(); await expect(page.locator("#connectionStatus")).toBeHidden();
  const batches: string[] = [];
  await page.route("**/api/sessions/response-previews?*", async route => {
    const batch = new URL(route.request().url()).searchParams.getAll("id"); batches.push(...batch);
    await route.fulfill({ json: { previews: Object.fromEntries(batch.map(id => [id, assistantPreview([
      { role: "user", content: `Recent ${id}\n${"long user text ".repeat(20)}` },
      { role: "assistant", content: [{ type: "thinking", thinking: "thinking ".repeat(20) }, { type: "toolCall", id: "geometry-tool", name: "bash", arguments: { command: "tool command ".repeat(20) } }, { type: "text", text: "long answer ".repeat(40) + "\nLATEST_VISIBLE_END" }] },
    ])])) } });
  });
  await page.setViewportSize({ width: 320, height: 568 }); await open(page); await readFilter(page);
  await expect(card(page, ids[1]).locator(".sessionLaneDrawerPreview")).toContainText("long answer");
  expect(batches).not.toContain(ids.at(-1));
  // Geometry fixture: long titles/notes must not displace the transcript.
  await page.locator(".sessionLaneDrawerItemTitle").evaluateAll(titles => titles.forEach(title => { title.textContent = "A long session title that wraps onto two lines"; }));
  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(async () => page.locator(".sessionLaneDrawerBody").evaluate(body => {
      const section = body.querySelector<HTMLElement>(".sessionLaneDrawerSection")!;
      const cards = [...section.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")].slice(0, 4).map(node => node.getBoundingClientRect());
      const columns = getComputedStyle(section).gridTemplateColumns.split(" ").length;
      return cards.length === 4 && cards.every(r => Math.abs(r.width / r.height - 2 / 3) < .005) && columns === (innerWidth >= 1200 ? 6 : innerWidth >= 700 ? 4 : 2) && cards[1].left > cards[0].right && body.scrollWidth <= body.clientWidth && (innerWidth < 1200 || cards[0].width <= 380);
    })).toBe(true);
    const first = card(page, ids[1]);
    expect(await first.locator(".sessionLaneDrawerPreview").evaluate(preview => {
      const bounds = preview.getBoundingClientRect();
      const source = preview.querySelector<HTMLElement>(".sessionPreviewTranscript")!;
      const latest = source.querySelectorAll(".markdownBody p");
      const end = latest[latest.length - 1].getBoundingClientRect();
      return Math.abs(source.getBoundingClientRect().width - bounds.width) < 1 && preview.scrollWidth <= preview.clientWidth + 1 && preview.scrollHeight <= preview.clientHeight + 1 && end.bottom <= bounds.bottom + 1 && end.bottom > bounds.top;
    })).toBe(true);
    await expect.poll(() => first.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      const status = node.querySelector(".sessionLaneDrawerStatus")!.getBoundingClientRect();
      return status.top >= bounds.top && status.bottom <= bounds.bottom && status.right <= bounds.right;
    })).toBe(true);
    if (viewport.width === 320) {
      const title = first.locator(".sessionLaneDrawerItemTitle");
      const iconHeight = (await first.locator(".sessionLaneDragHandle").boundingBox())!.height;
      expect((await title.boundingBox())!.height).toBeLessThanOrEqual(iconHeight);
      expect((await page.locator(".sessionLaneDrawerBody").boundingBox())!.y).toBeLessThanOrEqual(140);
      await expect(first.locator(".sessionLaneDrawerItemNote")).toBeHidden();
      expect((await first.locator(".sessionLaneDrawerPreview").boundingBox())!.height).toBeGreaterThan(140);
    }
    await page.screenshot({ path: `.pi/web/artifacts/overview-bounded-${viewport.width}x${viewport.height}.png` });
  }
  await card(page, ids.at(-1)!).scrollIntoViewIfNeeded();
  await expect(card(page, ids.at(-1)!).locator(".sessionLaneDrawerPreview")).toContainText("long answer");
  expect(batches).toContain(ids.at(-1));
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 844 }]) {
  test(`cards/list fit ${viewport.width}px viewport without overflow`, async ({ page }) => {
    await page.setViewportSize(viewport); await open(page); await readFilter(page);
    await snapshot(page, "mock-older", "unbroken-".repeat(100));
    await expect(card(page, "mock-older").locator(".sessionLaneDrawerPreview")).toContainText("unbroken-".repeat(100));
    for (const layout of ["cards", "list"]) {
      await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-layout", layout);
      expect(await page.locator(".sessionLaneDrawer").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.screenshot({ path: `.pi/web/artifacts/overview-${viewport.width}-${layout}.png` });
      await page.getByRole("button", { name: layout === "cards" ? "List" : "Cards", exact: true }).click();
    }
  });
}
