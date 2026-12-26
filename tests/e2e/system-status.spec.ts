import { expect, test, type Page } from "@playwright/test";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";

const item = (page: Page, name: string) => page.locator(`[data-status-item="${name}"]`);

test.beforeEach(async ({ page }) => { await page.request.post("/api/mock/reset"); });

async function toggleDevices(page: Page) {
  // Native toggle is queued asynchronously. Let its polling listener run before
  // advancing the controlled clock, rather than racing the interval's start.
  await item(page, "devices").evaluate(node => new Promise<void>(resolve => {
    node.addEventListener("toggle", () => resolve(), { once: true });
    (node as HTMLDetailsElement).open = !(node as HTMLDetailsElement).open;
  }));
}

test("System status keeps focus, expansion state, and live status; closing returns to its chip", async ({ page }) => {
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "System");
  const card = page.getByRole("dialog", { name: "System status" });
  await expect(card).toBeVisible();
  await expect(page.locator("#systemStatusTitle")).toBeFocused();
  await expect(card.locator("input,select,textarea,nav")).toHaveCount(0);
  const summary = item(page, "extensions").locator("summary");
  await summary.click();
  await expect(summary).toBeFocused();
  await expect(item(page, "extensions")).toHaveAttribute("open", "");
  await page.locator("#prompt").evaluate((input: HTMLElement) => input.focus());
  expect(await card.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.locator("#systemStatusClose").focus();
  await page.keyboard.press("Tab");
  expect(await card.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(card).not.toBeVisible();
  await expect(page.locator("#sessionDrawerInfoButton")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(item(page, "extensions")).toHaveAttribute("open", "");
});

test("explicit status destinations replace expanded content and reveal their summary after revisiting", async ({ page }) => {
  if (page.viewportSize()!.width <= 640) await page.setViewportSize({ width: 412, height: 960 });
  await page.request.post("/api/mock/reset", { data: { settingsSchemas: [
    { id: "demo.tools", title: "Demo tools", schemaVersion: 1, placement: { page: "composer" }, fields: [{ key: "enabled", type: "toggle", label: "Enable tools", default: true }] },
  ] } });
  await page.route("**/__supervisor/status", route => route.fulfill({ json: { ok: true, runtimeProtocol: 1, childGeneration: 4, childPid: 1234 } }));
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "System");
  await item(page, "server").locator("summary").click();
  await page.locator("#restartServerButton").click();
  await page.getByRole("dialog", { name: "Restart pi-web server?" }).getByRole("button", { name: "Cancel" }).click();
  await page.locator("#systemStatusClose").click();
  await page.locator("#sessionCloseButton").click();
  await openSessionDrawerFooterAction(page, "Preferences");
  await expect(page.getByRole("complementary", { name: "Preferences", exact: true })).toBeVisible();
  await page.locator("#settingsNavComposer").click();
  const section = page.locator('[data-extension-settings-id="demo.tools"]');
  await section.locator(".extSettingsSourceTag").click();
  const body = page.locator(".systemStatusBody");
  const expectRevealed = async (id: string) => {
    await expect.poll(() => item(page, id).locator("summary").evaluate(node => {
      const summary = node.getBoundingClientRect();
      const body = node.closest(".systemStatusBody")!.getBoundingClientRect();
      return summary.top >= body.top - 1 && summary.bottom <= body.bottom + 1;
    })).toBe(true);
    await expect(page.locator("#systemStatusCard details[open]")).toHaveCount(1);
  };
  await expectRevealed("extensions");
  await page.locator("#systemStatusExtensionLinks").getByRole("button", { name: "Demo tools › Settings" }).click();
  if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
  await page.locator("#settingsSearchInput").fill("restart");
  await page.getByRole("button", { name: /Server version and runtime.*System status/ }).click();
  await expectRevealed("server");
  await body.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.locator("#systemStatusClose").click();
  await page.evaluate(() => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system", page: "server" } })));
  await expectRevealed("server");
});

test("short-landscape status destinations keep the header and Close fully visible", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 412 });
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "System");
  const card = page.locator("#systemStatusCard");
  const body = card.locator(".systemStatusBody");
  for (const id of ["server", "extensions", "diagnostics", "devices", "connection", "server"]) {
    await page.evaluate(id => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system", page: id } })), id);
    if (id === "server") await expect(page.locator("#systemInfoPanel")).toContainText("Host machine");
    const summary = item(page, id).locator("summary");
    await expect(summary).toBeFocused();
    await expect.poll(() => summary.evaluate(node => {
      const summary = node.getBoundingClientRect();
      const body = node.closest(".systemStatusBody")!.getBoundingClientRect();
      return summary.top >= body.top - 1 && summary.bottom <= body.bottom + 1;
    })).toBe(true);
    await expect(card.locator(".systemStatusHeader")).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#systemStatusClose")).toBeInViewport({ ratio: 1 });
    expect(await card.evaluate(node => node.scrollTop)).toBe(0);
    await body.evaluate(node => { node.scrollTop = node.scrollHeight; });
  }
});

test("Reload extensions stays focused while busy and prevents duplicate reloads", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  await page.route("**/api/extensions/reload", async route => {
    requests++;
    await pending;
    await route.fulfill({ json: { ok: true, status: { state: "ready", attempt: 2, extensionCount: 0, errors: [], message: "Ready" } } });
  });
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "System");
  await item(page, "extensions").locator("summary").click();
  const reload = page.locator("#extensionReloadButton");
  await reload.click();
  await expect(reload).toHaveAttribute("aria-busy", "true");
  await expect(reload).toBeFocused();
  await page.keyboard.press("Enter");
  release();
  await expect(reload).toHaveAttribute("aria-busy", "false");
  await expect(reload).toBeFocused();
  expect(requests).toBe(1);
});

test("Devices polls both endpoints only while expanded and stops on collapse or close", async ({ page }) => {
  const requests = { security: 0, connections: 0 };
  await page.route("**/api/auth/security", route => {
    requests.security++;
    return route.fulfill({ json: { sessions: [] } });
  });
  await page.route("**/api/connected-clients", route => {
    requests.connections++;
    return route.fulfill({ json: { clients: [] } });
  });
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await openSessionDrawerFooterAction(page, "System");
  const devices = item(page, "devices");
  await expect(devices).not.toHaveAttribute("open", "");
  await expect.poll(() => requests).toEqual({ security: 1, connections: 1 });
  await expect(devices.locator("[data-status-value]")).toHaveText("0 connections");
  await page.clock.runFor(36_000);
  expect(requests).toEqual({ security: 1, connections: 1 });

  await toggleDevices(page);
  await expect(devices).toHaveAttribute("open", "");
  await page.clock.runFor(24_000);
  await expect.poll(() => requests).toEqual({ security: 3, connections: 3 });
  await toggleDevices(page);
  await expect(devices).not.toHaveAttribute("open", "");
  await page.clock.runFor(36_000);
  expect(requests).toEqual({ security: 3, connections: 3 });

  await toggleDevices(page);
  await page.clock.runFor(12_000);
  await expect.poll(() => requests).toEqual({ security: 4, connections: 4 });
  await page.locator("#systemStatusClose").click();
  await page.clock.runFor(36_000);
  expect(requests).toEqual({ security: 4, connections: 4 });
});

test("reopening on another item still applies the fetch made on open", async ({ page }) => {
  let available = true;
  await page.route("**/api/auth/security", route => route.fulfill(available ? { json: { sessions: [] } } : { status: 503, json: {} }));
  await page.route("**/api/connected-clients", route => route.fulfill({ json: { clients: [] } }));
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  await openSessionDrawerFooterAction(page, "System");
  const devices = item(page, "devices");
  await expect(devices.locator("[data-status-value]")).toHaveText("0 connections");
  // Leave Devices expanded, close, then reopen straight to another item. That collapses Devices
  // after the fetch on open has started; its response must still fill the Devices line.
  await toggleDevices(page);
  await page.locator("#systemStatusClose").click();
  available = false;
  await page.evaluate(() => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system", page: "server" } })));
  await expect(item(page, "server")).toHaveAttribute("open", "");
  await expect(devices).not.toHaveAttribute("open", "");
  await expect(devices.locator("[data-status-value]")).toHaveText("Unavailable");
  // A reopening that overtakes the queued close event keeps the card marked as open.
  await expect(page.locator("#sessionDrawerInfoButton")).toHaveAttribute("aria-expanded", "true");
});

test("Devices ignores in-flight responses after collapsing or closing", async ({ page }) => {
  let pending: Promise<void> | undefined;
  let release!: () => void;
  let requests = 0;
  await page.route("**/api/auth/security", async route => {
    requests++;
    const held = pending;
    if (held) await held;
    await route.fulfill(held ? { status: 503, json: {} } : { json: { sessions: [] } });
  });
  await page.route("**/api/connected-clients", async route => {
    if (pending) await pending;
    await route.fulfill({ json: { clients: [] } });
  });
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  for (const boundary of ["collapse", "close"] as const) {
    const beforeOpen = requests;
    await openSessionDrawerFooterAction(page, "System");
    await expect.poll(() => requests).toBe(beforeOpen + 1);
    const devices = item(page, "devices");
    await expect(devices.locator("[data-status-value]")).toHaveText("0 connections");
    if (!await devices.evaluate(node => (node as HTMLDetailsElement).open)) await toggleDevices(page);
    const before = requests;
    pending = new Promise<void>(resolve => { release = resolve; });
    await page.clock.runFor(12_000);
    await expect.poll(() => requests).toBe(before + 1);
    if (boundary === "collapse") await toggleDevices(page);
    else await page.locator("#systemStatusClose").click();
    const response = page.waitForResponse(response => response.url().endsWith("/api/auth/security") && response.status() === 503);
    release();
    await (await response).finished();
    await page.clock.runFor(100);
    await expect(devices.locator("[data-status-value]")).toHaveText("0 connections");
    pending = undefined;
    if (boundary === "collapse") await page.locator("#systemStatusClose").click();
  }
});

test("Preferences search restores its field, or its heading when the field disappears", async ({ page }) => {
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "Preferences");
  const search = page.locator("#settingsSearchInput");
  const heading = page.locator(page.viewportSize()!.width <= 640 ? "#settingsMobileTitle" : ".settingsDesktopTitle");
  await search.fill("connected devices");
  const result = page.getByRole("button", { name: /Connected devices.*System status/ });
  await result.click();
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  await expect(page.locator("#sessionDrawer")).toBeHidden();
  await result.click();
  await search.evaluate(node => node.remove());
  await page.locator("#systemStatusClose").click();
  await expect(heading).toBeFocused();
  await expect(page.locator("#sessionDrawer")).toBeHidden();
});

test("status restores its actual origin, or the chip if that origin disappears with Preferences closed", async ({ page }) => {
  await page.goto("/");
  await page.locator("#sessionButton").click();
  await page.locator(".sessionDrawerFooter").evaluate(footer => {
    const origin = document.createElement("button");
    origin.id = "statusFocusOrigin";
    origin.textContent = "Open status for focus test";
    origin.addEventListener("click", () => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system" } })));
    footer.append(origin);
  });
  const origin = page.locator("#statusFocusOrigin");
  await origin.click();
  await page.locator("#systemStatusClose").click();
  await expect(origin).toBeFocused();
  await origin.click();
  await origin.evaluate(node => node.remove());
  await page.locator("#systemStatusClose").click();
  await expect(page.locator("#sessionDrawerInfoButton")).toBeFocused();
  await expect(page.locator("#settingsPanel")).toBeHidden();
});

test("the command palette opens System status rather than a Preferences scope", async ({ page }) => {
  await page.goto("/");
  await page.locator("#prompt").focus();
  await page.keyboard.press("Control+K");
  const palette = page.locator(".commandPalette");
  await palette.getByRole("combobox", { name: "Search actions and sessions" }).fill("System status");
  await palette.getByRole("option", { name: /^System status/ }).click();
  await expect(page.locator("#systemStatusCard")).toBeVisible();
  await expect(page.locator("#settingsPanel")).toBeHidden();
  await expect(page.locator("#systemStatusTitle")).toBeFocused();
});

test("runtime fetching follows Server expansion and every real reopen", async ({ page }) => {
  let snapshots = 0;
  await page.route("**/api/system-info", route => { snapshots++; return route.continue(); });
  await page.goto("/");
  await page.locator("#prompt").waitFor();
  expect(snapshots).toBe(0);
  await openSessionDrawerFooterAction(page, "System");
  expect(snapshots).toBe(0);
  await item(page, "server").locator("summary").click();
  await expect.poll(() => snapshots).toBe(1);
  await expect(page.locator("#systemInfoPanel")).toContainText("Host machine");
  await page.locator("#systemStatusClose").click();
  await page.locator("#sessionDrawerInfoButton").click();
  await expect.poll(() => snapshots).toBe(2);
  await item(page, "server").locator("summary").click();
  await expect(item(page, "server")).not.toHaveAttribute("open", "");
  expect(snapshots).toBe(2);
});

test("legacy events and search route to status items while Security stays in Preferences", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system", page: "extension-health" } })));
  await expect(item(page, "extensions")).toHaveAttribute("open", "");
  await page.locator("#systemStatusClose").click();
  await page.evaluate(() => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system", page: "security" } })));
  await expect(page.locator("#settingsPanel")).toHaveAttribute("data-scope", "preferences");
  await expect(page.locator("#securitySettings")).toBeVisible();
  if (page.viewportSize()!.width <= 640) await page.locator("#settingsBackButton").click();
  await page.locator("#settingsSearchInput").fill("sessions");
  await expect(page.locator("#settingsSearchResults")).toContainText("Settings");
  await expect(page.locator("#settingsSearchResults")).toContainText("System status · Not a setting");
  await page.locator("#settingsSearchInput").fill("connected");
  await expect(page.locator("#settingsSearchResults")).toContainText("System status · Not a setting");
  await page.getByRole("button", { name: /Connected devices.*System status/ }).click();
  await expect(item(page, "devices")).toHaveAttribute("open", "");
  await item(page, "devices").getByRole("button", { name: "Preferences › Security" }).click();
  await expect(page.locator("#securitySettings")).toBeVisible();
});

test("extension inventory is separate from settings links and attributes errors by exact path", async ({ page }) => {
  await page.request.post("/api/mock/reset", { data: { settingsSchemas: [
    { id: "demo.tools", title: "Demo tools", schemaVersion: 1, placement: { page: "composer" }, fields: [{ key: "enabled", type: "toggle", label: "Enable tools", default: true }] },
    { id: "demo.other", title: "Demo other settings", schemaVersion: 1, fields: [{ key: "enabled", type: "toggle", label: "Enable other", default: true }] },
  ] } });
  await page.route("**/api/extensions/status?*", route => route.fulfill({ json: { ok: true, status: { state: "degraded", attempt: 2, extensionCount: 2, loadedExtensions: [{ path: "/extensions/other.ts" }, { path: "/unrelated/other.ts" }], errors: [{ path: "/extensions/broken.ts", error: "Load failed" }], runtimeErrors: [{ path: "/extensions/other.ts", event: "session_start", error: "Runtime failed", timestamp: "2026-01-15T12:00:00Z" }], message: "Some extensions failed" } } }));
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "System");
  await item(page, "extensions").locator("summary").click();
  await expect(item(page, "extensions")).toContainText("2 loaded · Degraded");
  const inventory = page.locator("#systemStatusExtensionInventory li");
  await expect(inventory).toHaveText(["other · Runtime error", "other · Loaded", "broken · Failed to load"]);
  await expect(inventory.nth(0)).toHaveAttribute("title", "/extensions/other.ts");
  await expect(inventory.nth(1)).toHaveAttribute("title", "/unrelated/other.ts");
  await expect(page.locator("#systemStatusExtensionLinks button")).toContainText(["Demo other settings › Settings", "Demo tools › Settings"]);
  await expect(page.locator("#systemStatusExtensionInventory button")).toHaveCount(0);
  await expect(item(page, "extensions")).toContainText("/extensions/broken.ts: Load failed");
  await expect(item(page, "extensions")).toContainText("Runtime failed");
  const link = item(page, "extensions").getByRole("button", { name: "Demo tools › Settings" });
  await expect(link).toBeVisible();
  await link.click();
  const section = page.locator('[data-extension-settings-id="demo.tools"]');
  await expect(section).toBeVisible();
  await expect(section).toHaveClass(/settingsSearchHighlight/);
  await section.locator(".extSettingsSourceTag").click();
  await expect(item(page, "extensions")).toHaveAttribute("open", "");
});

test("mock inventory includes extensions without settings and older servers retain usable status", async ({ page }) => {
  const response = await page.request.get("/api/extensions/status?sessionId=mock-current");
  expect(response.ok()).toBe(true);
  expect((await response.json()).status.loadedExtensions).toEqual([{ path: "/mock/extension.ts" }]);
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "System");
  await item(page, "extensions").locator("summary").click();
  await expect(page.locator("#systemStatusExtensionInventory li")).toHaveText(["extension · Loaded", "broken · Failed to load"]);
  await expect(page.locator("#systemStatusExtensionInventoryHint")).toBeHidden();
  await page.locator("#systemStatusClose").click();
  await page.route("**/api/extensions/status?*", route => route.fulfill({ json: { ok: true, status: { state: "ready", attempt: 1, extensionCount: 2, errors: [], message: "Ready" } } }));
  await page.locator("#sessionDrawerInfoButton").click();
  await expect(page.locator("#systemStatusExtensionInventoryHint")).toHaveText("Loaded extension inventory unavailable from this server.");
  await expect(page.locator("#systemStatusExtensionInventory li")).toHaveCount(0);
  await expect(item(page, "extensions")).toContainText("2 loaded · Ready");
  await expect(page.locator("#extensionReloadButton")).toBeEnabled();
});

for (const viewport of [{ width: 412, height: 960 }, { width: 750, height: 832 }, { width: 960, height: 412 }]) {
  test(`touch status dismissal follows the finger, snaps back and cancels at ${viewport.width} × ${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await openSessionDrawerFooterAction(page, "System");
    const card = page.locator("#systemStatusCard");
    const header = card.locator(".systemStatusHeader");
    await expect(header).toHaveCSS("touch-action", "pan-x");
    await header.evaluate(node => {
      let captures = 0;
      node.setPointerCapture = () => { captures++; };
      const emit = (type: string, x: number, y: number, pointerId = 7) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, pointerType: "touch", isPrimary: true, clientX: x, clientY: y }));
      const card = node.parentElement!;
      const check = (condition: boolean, message: string) => { if (!condition) throw new Error(message); };
      for (const x of [10, innerWidth - 10]) {
        emit("pointerdown", x, 50); emit("pointermove", x, 150); emit("pointerup", x, 150);
        check(card.style.transform === "" && captures === 0, "Edge pointers must stay with the browser");
      }
      emit("pointerdown", 100, 50);
      check(captures === 0, "Pointerdown must not capture");
      emit("pointermove", 150, 52); emit("pointermove", 150, 150); emit("pointerup", 150, 150);
      check(card.style.transform === "" && captures === 0, "Horizontal movement must not capture or dismiss");
      emit("pointerdown", 100, 50);
      emit("pointerdown", 200, 250, 8);
      emit("pointermove", 100, 90);
      check(card.style.transform === "translateY(40px)" && captures === 1, "A second pointer must not replace the active drag");
      emit("pointercancel", 100, 90);
      emit("pointerdown", 100, 50); emit("pointermove", 100, 150);
      emit("lostpointercapture", 100, 150); emit("pointerup", 100, 150);
      check(card.style.transform === "", "Lost capture must cancel without dismissal");
    });
    await expect(card).toBeVisible();
    const drag = async (distance: number, cancelled = false) => header.evaluate((node, { distance, cancelled }) => {
      const emit = (type: string, y: number) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: 100, clientY: y }));
      // Synthetic pointers cannot be captured, so isolate only that browser API.
      node.setPointerCapture = () => {};
      emit("pointerdown", 50);
      emit("pointermove", 50 + distance);
      const transform = node.parentElement!.style.transform;
      emit(cancelled ? "pointercancel" : "pointerup", 50 + distance);
      return transform;
    }, { distance, cancelled });
    expect(await drag(30)).toBe("translateY(30px)");
    await expect(card).toBeVisible();
    expect(await drag(100, true)).toBe("translateY(100px)");
    await expect(card).toBeVisible();
    await expect(card).toHaveCSS("transform", "none");
    await item(page, "server").locator("summary").click();
    await expect(page.locator("#systemInfoPanel")).toContainText("Host machine");
    await expect(page.locator("#systemStatusClose")).toBeInViewport();
    expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await drag(100);
    await expect(card).not.toBeVisible();
    await expect(page.locator("#sessionDrawerInfoButton")).toBeFocused();
  });
}
