import { expect, test, type Page } from "@playwright/test";

// Chrome's own DevTools emulation of the macOS overlay: the traffic lights
// cover 85px at the top-left, Chrome's app menu covers 100px at the
// top-right, and the strip is 40px tall.
const MAC = { left: 85, right: 100, height: 40 };

type Corner = { left: number; right: number; height: number };

// Real Window Controls Overlay needs an installed app window, which Playwright
// cannot open, so the page gets the same navigator API with a controllable
// geometry. Everything after that runs the shipped code path.
async function installOverlay(page: Page, corner: Corner) {
  await page.addInitScript(({ left, right, height }) => {
    const overlay = new EventTarget() as EventTarget & { visible: boolean; getTitlebarAreaRect(): DOMRect };
    let visible = true;
    Object.defineProperty(overlay, "visible", { get: () => visible });
    overlay.getTitlebarAreaRect = () => visible ? new DOMRect(left, 0, innerWidth - left - right, height) : new DOMRect(0, 0, 0, 0);
    Object.defineProperty(navigator, "windowControlsOverlay", { value: overlay, configurable: true });
    (window as unknown as { setOverlayVisible(next: boolean): void }).setOverlayVisible = next => {
      visible = next;
      overlay.dispatchEvent(new Event("geometrychange"));
    };
  }, corner);
}

// Title bar items as the server publishes them, in the order the extensions
// happened to register. The row must not depend on that order.
const titleBarItem = (key: string, item: Record<string, unknown>) => ({ version: 1, key, slot: "title-bar", kind: "static", priority: 0, invokes: false, ...item });
const SEARCH = titleBarItem("command-bar.search", {
  title: "Search actions and sessions", view: { text: "Search actions and sessions", tone: "neutral", type: "search" }, region: "center", effect: { type: "open-command-palette" },
});
const ITEMS = [
  titleBarItem("device", { title: "Device", icon: "smartphone", view: { text: "Fold 6 connected", tone: "neutral", type: "status" }, region: "right", priority: 5 }),
  titleBarItem("record", { title: "Record", icon: "mic", view: { tone: "neutral", type: "action" }, region: "right", priority: 15, invokes: true }),
  titleBarItem("branch", { title: "Git branch", icon: "git-branch", view: { text: "feat/title-bar-row", tone: "neutral", type: "status" }, region: "left", priority: 30, invokes: true }),
  SEARCH,
  titleBarItem("notes.open", { title: "Notes", icon: "notebook-pen", view: { tone: "neutral", type: "action" }, region: "right", priority: 25, opens: "notes" }),
  titleBarItem("ci", { title: "CI", icon: "flag", view: { text: "CI passing", tone: "success", type: "status" }, region: "left", priority: 20, opens: "notes" }),
  titleBarItem("queue", { title: "Queue", view: { text: "3 queued", tone: "warning", type: "status" }, region: "right", priority: 10 }),
  { version: 1, key: "notes", slot: "panel", kind: "rendered", title: "Notes", label: "Notes", icon: "notebook-pen" },
];

/** Answer extension calls: the branch item explains itself, and the notes panel renders. */
async function answerExtensions(page: Page) {
  const invocations: any[] = [];
  await page.route("**/api/web-contributions/invoke", async (route) => {
    const input = route.request().postDataJSON();
    invocations.push(input);
    if (input.slot === "title-bar") await route.fulfill({ json: { ok: true, label: "Git branch", markdown: "**3** commits ahead" } });
    else await route.fulfill({ json: { ok: true, title: "Notes", html: "<p>Notes panel</p>" } });
  });
  return invocations;
}

/** Change what the extensions contribute while the app is open, as a running extension does. */
async function contribute(page: Page, webContributions: unknown[]) {
  await page.request.post("/api/mock/state", { data: { webContributions } });
  await page.request.post("/api/mock/event", { data: { type: "web_contributions_changed", sessionId: "mock-current", webContributions } });
}

/** The sample items with one item's view changed. */
const withView = (key: string, view: Record<string, unknown>) => ITEMS.map((item: any) => item.key === key ? { ...item, view: { ...item.view, ...view } } : item);

/** The keys showing in each region, left to right; "…" is a region's overflow button. */
async function regions(page: Page) {
  return page.evaluate(() => Object.fromEntries(["Left", "Centre", "Right"].map((name) => [
    name.toLowerCase(),
    Array.from(document.getElementById(`titleBar${name}`)!.children as HTMLCollectionOf<HTMLElement>)
      .filter((element) => !element.hidden).map((element) => element.dataset.key || "…"),
  ])) as Record<"left" | "centre" | "right", string[]>);
}

const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;

async function openApp(page: Page, webContributions?: unknown[]) {
  await page.goto("about:blank");
  await page.request.post("/api/mock/reset");
  if (webContributions) await page.request.post("/api/mock/state", { data: { webContributions } });
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
}

/**
 * Visible controls that reach into the title bar strip without being part of
 * the title bar, and title bar controls that reach into a covered corner.
 */
async function controlsInTheWay(page: Page, corner: Corner) {
  return page.evaluate(({ left, right, height }) => {
    const found: string[] = [];
    const titleBar = document.getElementById("titleBar")!;
    for (const element of document.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [role=button], [role=tab], h2, .statusTitle, .titleBarItem")) {
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(element).visibility === "hidden" || box.top >= height) continue;
      const name = element.id || element.className || element.tagName;
      if (!titleBar.contains(element)) {
        const hit = document.elementFromPoint(box.left + box.width / 2, Math.max(box.top, 0) + 1);
        if (hit && (hit === element || element.contains(hit))) found.push(`${name} in the title bar strip`);
      } else if (box.left < left || box.right > innerWidth - right) found.push(`${name} under a window button`);
    }
    return found;
  }, corner);
}

/**
 * Everything pinned to the window (fixed surfaces, modal dialogs, their
 * backdrops and scrims) that reaches into the title bar strip without being
 * part of the title bar.
 */
async function pinnedInTheStrip(page: Page, height: number) {
  return page.evaluate((height) => {
    const titleBar = document.getElementById("titleBar")!;
    const found: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>("body *")) {
      if (titleBar.contains(element)) continue;
      const style = getComputedStyle(element);
      const modal = element instanceof HTMLDialogElement && element.matches(":modal");
      if (style.position !== "fixed" && !modal) continue;
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || box.top >= height - 0.5 || box.bottom <= 0.5) continue;
      // The palette opened from the title bar is in the strip on purpose; the quote layer is invisible.
      if (element.classList.contains("commandPalette--anchored") || element.classList.contains("quoteReplyLayer")) continue;
      found.push(`${element.tagName.toLowerCase()}.${String(element.className).trim().split(/\s+/).slice(0, 2).join(".")} at ${Math.round(box.top)}`);
      if (modal && Number.parseFloat(getComputedStyle(element, "::backdrop").top) < height) found.push(`${element.className}::backdrop`);
    }
    const scrim = document.querySelector(".modelControl");
    if (scrim) {
      const style = getComputedStyle(scrim, "::after");
      if (style.visibility !== "hidden" && Number(style.opacity) > 0 && Number.parseFloat(style.top) < height) found.push(".modelControl::after");
    }
    return found;
  }, height);
}

const appRegion = (page: Page, selector: string) => page.locator(selector).first().evaluate(element => getComputedStyle(element).getPropertyValue("-webkit-app-region"));

test.describe("window controls overlay", () => {
  test.beforeEach(async ({}, info) => {
    test.skip(info.project.name !== "desktop", "Installed desktop app windows only");
  });

  test("the manifest asks for the overlay and keeps standalone as the fallback", async ({ request }) => {
    const manifest = await (await request.get("/manifest.webmanifest")).json();
    expect(manifest.display_override).toEqual(["window-controls-overlay"]);
    expect(manifest.display).toBe("standalone");
  });

  test("a browser tab has no title bar row and keeps today's layout", async ({ page }) => {
    await openApp(page, ITEMS);
    await expect(page.locator("html")).not.toHaveClass(/windowControlsOverlay/);
    await expect(page.locator("#titleBar")).toBeHidden();
    await expect(page.locator(".titleBarItem").first()).toBeHidden();
    // The colour a browser gives its own toolbar or title bar is the one the page declares.
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#1a1a1a");
    const status = (await page.locator("#statusBar").boundingBox())!;
    expect(status.y).toBe(0);
    expect(status.height).toBe(24);
    // No title bar field, so the palette opens in the middle as before.
    await page.keyboard.press("Control+K");
    await expect(page.locator(".commandPalette")).toBeVisible();
    await expect(page.locator(".commandPalette")).not.toHaveClass(/commandPalette--anchored/);
    // Items that are not on screen are not offered in the action search either.
    await page.keyboard.type("git branch");
    await expect(page.locator(".commandPalette").getByRole("option", { name: /Git branch/ })).toHaveCount(0);
  });

  test("the strip is one surface: the browser paints its corners in the title bar's colour, and no line stops short of them", async ({ page }) => {
    await installOverlay(page, MAC);
    await openApp(page);
    await expect(page.locator("html")).toHaveClass(/windowControlsOverlay/);
    // The browser fills the corners under the window buttons with the theme colour; the page cannot draw there.
    const titleBar = await page.locator("#titleBar").evaluate(element => {
      const style = getComputedStyle(element);
      return { colour: style.backgroundColor, borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth], shadow: style.boxShadow };
    });
    // Whole sRGB steps, so that the page and the browser paint the very same colour.
    expect(titleBar.colour).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
    const hex = `#${titleBar.colour.match(/\d+/g)!.map(channel => Number(channel).toString(16).padStart(2, "0")).join("")}`;
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", hex);
    // A line along the title bar's edge would end where the browser's corners begin.
    expect(titleBar.borders).toEqual(["0px", "0px", "0px", "0px"]);
    expect(titleBar.shadow).toBe("none");

    // Switched off, the window has the browser's own title bar again, in the colour the page declares.
    await page.evaluate(() => (window as unknown as { setOverlayVisible(next: boolean): void }).setOverlayVisible(false));
    await expect(page.locator("html")).not.toHaveClass(/windowControlsOverlay/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#1a1a1a");
    await page.evaluate(() => (window as unknown as { setOverlayVisible(next: boolean): void }).setOverlayVisible(true));
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", hex);
  });

  test("the title bar gets its own row and the app keeps its layout below it", async ({ page }) => {
    await installOverlay(page, MAC);
    await openApp(page);
    await expect(page.locator("html")).toHaveClass(/windowControlsOverlay/);
    const titleBar = (await page.locator("#titleBar").boundingBox())!;
    expect(titleBar).toEqual({ x: 0, y: 0, width: 1280, height: MAC.height });
    expect(await appRegion(page, "#titleBar")).toBe("drag");

    // The status bar is unchanged, just one row lower; the app fills the rest.
    const status = (await page.locator("#statusBar").boundingBox())!;
    expect(status.y).toBe(MAC.height);
    expect(status.height).toBe(24);
    const app = (await page.locator(".app").boundingBox())!;
    expect(app.y + app.height).toBe(800);
    expect(await appRegion(page, "#statusBar")).toBe("none");
    expect(await controlsInTheWay(page, MAC)).toEqual([]);
  });

  test("side panels and full-window panels open below the title bar", async ({ page }) => {
    await installOverlay(page, MAC);
    await openApp(page);
    await page.locator("#sessionButton").click();
    await expect(page.locator("#sessionDrawer")).toBeVisible();
    await page.evaluate(() => {
      const tree = document.getElementById("conversationTreeButton")!;
      tree.hidden = false;
      tree.click();
    });
    await expect(page.locator(".conversationTreePanel")).toBeVisible();
    for (const selector of ["#sessionDrawer", ".conversationTreePanel", ".appPanelResizeHandle--right"]) {
      const box = (await page.locator(selector).boundingBox())!;
      expect(box.y, selector).toBe(MAC.height);
      expect(box.y + box.height, selector).toBe(800);
    }
    expect(await controlsInTheWay(page, MAC)).toEqual([]);

    // In a narrow window a panel fills the window below the title bar.
    await page.setViewportSize({ width: 800, height: 800 });
    const fullWindow = page.locator(".appSidePanel:visible").first();
    await expect.poll(async () => (await fullWindow.boundingBox())?.width).toBe(800);
    expect((await fullWindow.boundingBox())!.y).toBe(MAC.height);
    expect(await controlsInTheWay(page, MAC)).toEqual([]);
  });

  // Every surface that is pinned to the window, opened one at a time.
  const press = (keys: string) => async (page: Page) => { await page.locator("#prompt").blur(); await page.keyboard.press(keys); };
  const click = (id: string) => async (page: Page) => {
    await page.evaluate((id) => { const button = document.getElementById(id)!; button.hidden = false; button.click(); }, id);
  };
  const surfaces: Array<[string, string, Array<(page: Page) => Promise<void>>]> = [
    ["the sessions drawer", "#sessionDrawer", [click("sessionButton")]],
    ["the conversation tree", ".conversationTreePanel", [click("conversationTreeButton")]],
    ["a maximized panel", ".conversationTreePanel.appSidePanel--maximized", [click("conversationTreeButton"), async (page) => { await page.evaluate(() => document.querySelector(".conversationTreePanel")!.classList.add("appSidePanel--maximized")); }]],
    ["preferences", "#settingsPanel", [click("settingsButton")]],
    ["files", "#filesPanel", [click("filesButton")]],
    ["changes", '#filesPanel[data-files-lens="changes"]', [press("g")]],
    ["session details", "#sessionInfoPanel", [press("i")]],
    ["the expanded composer", ".composer.expanded", [async (page) => { await page.locator("#prompt").focus(); await page.keyboard.press("Control+Shift+E"); }]],
    ["the model picker", "#modelSettingsPopover", [async (page) => { await page.locator("#prompt").focus(); await page.keyboard.press("Control+Shift+M"); }]],
    ["the session overview", ".sessionLaneDrawer", [press("o")]],
    ["shortcut help", ".shortcutHelp", [press("Shift+?")]],
    ["the action search", ".commandPalette", [press("Control+K")]],
    ["the system status card", "#systemStatusCard", [click("sessionButton"), click("sessionDrawerInfoButton")]],
    ["zen mode", "#zenExitButton", [click("zenButton")]],
    ["the folder picker", ".folderPicker", [async (page) => {
      await page.locator("#prompt").fill("/clear");
      await page.locator("#primaryButton").click();
      await page.getByRole("button", { name: "Change working directory" }).click();
    }]],
  ];
  for (const width of [1280, 600]) {
    for (const [name, selector, steps] of surfaces) {
      test(`${name} opens below the title bar in a ${width}px window`, async ({ page }) => {
        await installOverlay(page, MAC);
        await page.setViewportSize({ width, height: 800 });
        await openApp(page);
        for (const step of steps) await step(page);
        const surface = page.locator(selector).first();
        await expect(surface).toBeVisible();
        expect((await surface.boundingBox())!.y).toBeGreaterThanOrEqual(MAC.height);
        await expect.poll(() => pinnedInTheStrip(page, MAC.height)).toEqual([]);
      });
    }
  }

  test("what a script places next to a control stays below the title bar in a short window", async ({ page }) => {
    await installOverlay(page, MAC);
    await page.setViewportSize({ width: 1280, height: 500 });
    await openApp(page);

    // The system status card grows upwards from the bottom as its sections open.
    await page.evaluate(() => document.getElementById("sessionButton")!.click());
    await page.locator("#sessionDrawerInfoButton").click();
    const card = page.locator("#systemStatusCard");
    await expect(card).toBeVisible();
    for (const section of ["server", "extensions", "devices"]) {
      await card.locator(`details[data-status-item="${section}"] > summary`).click();
      await expect.poll(async () => (await card.boundingBox())!.y, section).toBeGreaterThanOrEqual(MAC.height);
    }
    expect((await card.boundingBox())!.y + (await card.boundingBox())!.height).toBeLessThanOrEqual(500);
    await page.keyboard.press("Escape");

    // The session inspector opens above the pointer when there is no room below it.
    await page.setViewportSize({ width: 1280, height: 300 });
    const row = page.locator(".sessionItem").first();
    await row.click({ button: "right" });
    const inspector = page.locator(".sessionInspector");
    await expect(inspector).toBeVisible();
    await expect.poll(async () => (await inspector.boundingBox())!.y).toBeGreaterThanOrEqual(MAC.height);
    expect(await pinnedInTheStrip(page, MAC.height)).toEqual([]);
  });

  test("dialogs centre in the space below the title bar", async ({ page }) => {
    await installOverlay(page, MAC);
    await page.setViewportSize({ width: 600, height: 600 });
    await openApp(page);
    await page.locator("#prompt").blur();
    await page.keyboard.press("Shift+?");
    const help = page.locator(".shortcutHelp");
    await expect(help).toBeVisible();
    const box = (await help.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(MAC.height);
    expect(box.y + box.height).toBeLessThanOrEqual(600);
    await page.keyboard.press("Escape");

    await page.keyboard.press("Control+K");
    const palette = (await page.locator(".commandPalette").boundingBox())!;
    expect(palette.y).toBeGreaterThanOrEqual(MAC.height);
    expect(palette.y + palette.height).toBeLessThanOrEqual(600);
  });

  test("switching the overlay off removes the row and gives the app the whole window", async ({ page }) => {
    await installOverlay(page, MAC);
    await openApp(page);
    await expect(page.locator("#titleBar")).toBeVisible();
    await page.evaluate(() => (window as unknown as { setOverlayVisible(next: boolean): void }).setOverlayVisible(false));
    await expect(page.locator("html")).not.toHaveClass(/windowControlsOverlay/);
    await expect(page.locator("#titleBar")).toBeHidden();
    await expect.poll(async () => (await page.locator("#statusBar").boundingBox())!.y).toBe(0);
    const app = (await page.locator(".app").boundingBox())!;
    expect(app.height).toBe(800);
  });

  test("without a search field in the title bar, Ctrl+K opens the palette in the middle", async ({ page }) => {
    await installOverlay(page, MAC);
    await openApp(page);
    await page.keyboard.press("Control+K");
    await expect(page.locator(".commandPalette")).toBeVisible();
    await expect(page.locator(".commandPalette")).not.toHaveClass(/commandPalette--anchored/);
  });

  test("a contributed search box opens the palette in its place", async ({ page }) => {
    await installOverlay(page, MAC);
    await openApp(page, [SEARCH]);
    const field = page.locator("#titleBarCentre .titleBarSearch");
    const palette = page.locator(".commandPalette");
    await expect(field).toBeVisible();
    await expect(field).toContainText("Search actions and sessions");
    await expect(field.locator(".titleBarSearchKeys kbd")).toHaveText([/^(Ctrl|⌘)$/, "K"]);
    expect(await appRegion(page, "#titleBarCentre .titleBarSearch")).toBe("no-drag");
    const fieldBox = (await field.boundingBox())!;

    await page.keyboard.press("Control+K");
    await expect(palette).toBeVisible();
    await expect(palette).toHaveClass(/commandPalette--anchored/);
    await expect(field).toHaveAttribute("aria-expanded", "true");
    await expect(palette.getByRole("combobox")).toBeFocused();
    // The search row takes the box's place; the palette stays clear of both corners.
    const row = (await palette.locator(".commandPaletteField").boundingBox())!;
    expect(Math.abs(row.y + row.height / 2 - (fieldBox.y + fieldBox.height / 2))).toBeLessThanOrEqual(1);
    const paletteBox = (await palette.boundingBox())!;
    expect(paletteBox.x).toBeGreaterThanOrEqual(MAC.left);
    expect(paletteBox.x + paletteBox.width).toBeLessThanOrEqual(1280 - MAC.right);
    expect(await appRegion(page, ".commandPalette")).toBe("no-drag");

    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    await expect(field).toHaveAttribute("aria-expanded", "false");

    await field.click();
    await expect(palette).toHaveClass(/commandPalette--anchored/);
    await expect(palette.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("new session");
    await expect(palette.getByRole("option").first()).toContainText("New session");

    // Resizing the window while it is open keeps it between the window buttons.
    await page.setViewportSize({ width: 600, height: 800 });
    await expect.poll(async () => {
      const resized = (await palette.boundingBox())!;
      return resized.x >= MAC.left && resized.x + resized.width <= 600 - MAC.right;
    }).toBe(true);
  });
});

test.describe("title bar regions", () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "Installed desktop app windows only");
    await installOverlay(page, MAC);
  });

  test("items sit in the region they asked for, by priority, whatever order they registered in", async ({ page }) => {
    await openApp(page, ITEMS);
    expect(await regions(page)).toEqual({
      left: ["branch", "ci"],
      centre: ["command-bar.search"],
      right: ["notes.open", "record", "queue", "device"],
    });
    // The other way round gives the same bar.
    await openApp(page, [...ITEMS].reverse());
    expect((await regions(page)).right).toEqual(["notes.open", "record", "queue", "device"]);

    // Text makes a status item, an icon alone makes a button, and tones colour the text.
    await expect(page.locator('#titleBar [data-key="branch"]')).toHaveText("feat/title-bar-row");
    await expect(page.locator('#titleBar [data-key="ci"]')).toHaveAttribute("data-tone", "success");
    await expect(page.locator('#titleBar [data-key="notes.open"]')).toHaveText("");
    await expect(page.locator('#titleBar [data-key="notes.open"]')).toHaveAttribute("aria-label", "Notes");
    // Plain text is part of the bar and moves the window; buttons take clicks.
    expect(await appRegion(page, '#titleBar span[data-key="queue"]')).toBe("none");
    expect(await appRegion(page, '#titleBar button[data-key="branch"]')).toBe("no-drag");
    expect(await controlsInTheWay(page, MAC)).toEqual([]);
  });

  test("the three regions keep to their own space and the centre never moves", async ({ page }) => {
    const middle = (width: number) => (MAC.left + width - MAC.right) / 2;
    const measure = async () => {
      const [left, centre, right] = [await box(page, "#titleBarLeft"), await box(page, "#titleBarCentre"), await box(page, "#titleBarRight")];
      return { left, centre, right };
    };
    await openApp(page, ITEMS);
    const full = await measure();
    // Midway between the window buttons, with left and right the same width.
    expect(Math.abs(full.centre.x + full.centre.width / 2 - middle(1280))).toBeLessThanOrEqual(1);
    expect(Math.abs(full.left.width - full.right.width)).toBeLessThanOrEqual(1);
    expect(full.left.x).toBeGreaterThanOrEqual(MAC.left);
    expect(full.right.x + full.right.width).toBeLessThanOrEqual(1280 - MAC.right);
    // Space between the regions, which stays empty and drags the window.
    expect(full.centre.x - (full.left.x + full.left.width)).toBeGreaterThanOrEqual(24);
    expect(full.right.x - (full.centre.x + full.centre.width)).toBeGreaterThanOrEqual(24);

    // With nothing on either side, the centre is exactly where it was.
    await openApp(page, [SEARCH]);
    expect((await measure()).centre).toEqual(full.centre);

    // In a narrower window the regions shrink together and the centre stays in the middle.
    for (const width of [1000, 720, 560]) {
      await page.setViewportSize({ width, height: 800 });
      await openApp(page, ITEMS);
      const narrow = await measure();
      expect(Math.abs(narrow.centre.x + narrow.centre.width / 2 - middle(width)), `centre at ${width}`).toBeLessThanOrEqual(1);
      expect(narrow.centre.x - (narrow.left.x + narrow.left.width), `left gap at ${width}`).toBeGreaterThanOrEqual(24);
      expect(narrow.right.x - (narrow.centre.x + narrow.centre.width), `right gap at ${width}`).toBeGreaterThanOrEqual(24);
      expect(await controlsInTheWay(page, MAC), `corners at ${width}`).toEqual([]);
    }
  });

  test("the centre's width comes from the window alone, and an item too wide for it joins the right region", async ({ page }) => {
    const where = (text: string) => titleBarItem("where", { title: "Workspace", view: { text, tone: "neutral", type: "status" }, region: "center", priority: 50, invokes: true });
    const others = ITEMS.filter((item) => item !== SEARCH);
    // Where the centre is, left to right; its height follows what is in it.
    const centre = async () => { const { x, width } = await box(page, "#titleBarCentre"); return { x, width }; };
    await openApp(page, [SEARCH]);
    const withSearch = await centre();

    // A short status sits in the middle of the same centre.
    await openApp(page, [...others, where("Main")]);
    expect(await centre()).toEqual(withSearch);
    expect((await regions(page)).centre).toEqual(["where"]);
    const item = await box(page, '#titleBar [data-key="where"]');
    expect(Math.abs(item.x + item.width / 2 - (withSearch.x + withSearch.width / 2))).toBeLessThanOrEqual(1);

    // With nothing in it at all, the centre still keeps its place.
    await openApp(page, others);
    expect(await centre()).toEqual(withSearch);

    // In a narrow window the centre is one button wide for everyone. The status
    // no longer fits it, so it joins the right region, whole and ahead of the
    // lower priorities; the centre does not grow to hold it.
    await page.setViewportSize({ width: 640, height: 800 });
    await openApp(page, [SEARCH]);
    const narrow = await centre();
    expect(narrow.width).toBe(28);
    await openApp(page, [...others, where("Main")]);
    expect(await centre()).toEqual(narrow);
    expect((await regions(page)).centre).toEqual([]);
    expect((await regions(page)).right[0]).toBe("where");
    await expect(page.locator('#titleBar [data-key="where"]')).toHaveText("Main");
    // Widening the window gives it its place in the centre back.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(async () => (await regions(page)).centre).toEqual(["where"]);
    expect(await centre()).toEqual(withSearch);

    // The longest text an item can have, in a narrow Windows window: the centre
    // stays put, both sides keep their room, and the item is in the right
    // region's overflow menu, uncut.
    const WINDOWS = { left: 0, right: 238, height: 33 };
    const long = "W".repeat(40);
    await installOverlay(page, WINDOWS);
    await page.setViewportSize({ width: 600, height: 800 });
    await openApp(page, [SEARCH]);
    const windows = await centre();
    await openApp(page, [...others, where(long)]);
    expect(await centre()).toEqual(windows);
    expect((await box(page, "#titleBarLeft")).width).toBeGreaterThan(100);
    expect((await box(page, "#titleBarRight")).width).toBeGreaterThan(100);
    await page.locator('#titleBar [data-more="right"]').click();
    await expect(page.getByRole("menu", { name: "More title bar items" }).getByRole("menuitem").first()).toHaveText(`${long}Workspace`);
    expect(await controlsInTheWay(page, WINDOWS)).toEqual([]);
  });

  test("an item too long for its region moves whole into the overflow menu, where all of it can be read", async ({ page }) => {
    const long = `feature/${"long-branch-name-".repeat(2)}0042`.slice(0, 40);
    await page.setViewportSize({ width: 620, height: 800 });
    await openApp(page, [SEARCH, titleBarItem("branch", { title: "Git branch", icon: "git-branch", view: { text: long, tone: "neutral", type: "status" }, region: "left" })]);
    // It is not shortened to fit; it leaves, and the region shows only the overflow button.
    expect((await regions(page)).left).toEqual(["…"]);
    await page.locator('#titleBar [data-more="left"]').click();
    const row = page.getByRole("menu", { name: "More title bar items" }).getByRole("menuitem");
    await expect(row.locator(".anchoredMenuLabel")).toHaveText(long);
    expect(await row.locator(".anchoredMenuLabel").evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(true);
    // Whatever a row cannot show is in its tooltip.
    await expect(row).toHaveAttribute("title", `${long} (Git branch)`);
  });

  test("on Windows the centre is midway between the window buttons, which are all on the right", async ({ page }) => {
    const WINDOWS = { left: 0, right: 238, height: 33 };
    await installOverlay(page, WINDOWS);
    await openApp(page, ITEMS);
    const [left, centre, right] = [await box(page, "#titleBarLeft"), await box(page, "#titleBarCentre"), await box(page, "#titleBarRight")];
    // 119px left of the window's middle, so that left and right get equal room.
    expect(Math.abs(centre.x + centre.width / 2 - (1280 - WINDOWS.right) / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(left.width - right.width)).toBeLessThanOrEqual(1);
    expect(right.x + right.width).toBeLessThanOrEqual(1280 - WINDOWS.right);
    expect(await controlsInTheWay(page, WINDOWS)).toEqual([]);
  });

  test("a region that runs out of room moves its lowest-priority items into its own menu", async ({ page }) => {
    await answerExtensions(page);
    // Narrow enough that each side clearly has too little room, on any platform's font.
    await page.setViewportSize({ width: 600, height: 800 });
    await openApp(page, ITEMS);
    expect(await regions(page)).toEqual({
      left: ["branch", "…"],
      centre: ["command-bar.search"],
      right: ["notes.open", "record", "queue", "…"],
    });
    // Items keep their whole text or leave; none is squeezed.
    await expect(page.locator('#titleBar [data-key="branch"]')).toHaveText("feat/title-bar-row");
    expect(await page.locator('#titleBar [data-key="branch"] .titleBarItemText').evaluate((text) => text.scrollWidth <= text.clientWidth)).toBe(true);

    // The right menu lists the status that no longer fits. It can be read but does nothing.
    const rightMore = page.locator('#titleBar [data-more="right"]');
    await rightMore.click();
    const menu = page.getByRole("menu", { name: "More title bar items" });
    await expect(menu.getByRole("menuitem")).toHaveText(["Fold 6 connectedDevice"]);
    await expect(menu.getByRole("menuitem")).toHaveAttribute("aria-disabled", "true");
    await expect(rightMore).toHaveAttribute("aria-expanded", "true");
    expect((await menu.boundingBox())!.y).toBeGreaterThanOrEqual(MAC.height);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(rightMore).toBeFocused();

    // The left menu holds CI, which still does what it did in the bar.
    await page.locator('#titleBar [data-more="left"]').click();
    await menu.getByRole("menuitem", { name: "CI passing" }).click();
    await expect(menu).toBeHidden();
    await expect(page.locator("#webExtensionPanel")).toContainText("Notes panel");

    // A wider window puts everything back.
    await page.setViewportSize({ width: 1440, height: 800 });
    await expect.poll(() => regions(page)).toEqual({
      left: ["branch", "ci"],
      centre: ["command-bar.search"],
      right: ["notes.open", "record", "queue", "device"],
    });
  });

  test("a click shows the extension's answer under the item, or opens its panel", async ({ page }) => {
    const invocations = await answerExtensions(page);
    await openApp(page, ITEMS);
    const branch = page.locator('#titleBar [data-key="branch"]');
    const popover = page.locator(".webHeaderActionPopover");

    await branch.click();
    await expect(popover).toContainText("3 commits ahead");
    expect(invocations.at(-1)).toMatchObject({ slot: "title-bar", key: "branch" });
    await expect(branch).toHaveClass(/active/);
    // Under the bar, lined up with the item that opened it.
    const [popoverBox, branchBox] = [(await popover.boundingBox())!, (await branch.boundingBox())!];
    expect(popoverBox.y).toBeGreaterThanOrEqual(MAC.height);
    expect(Math.abs(popoverBox.x - branchBox.x)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(branch).not.toHaveClass(/active/);
    await expect(branch).toBeFocused();

    // A click elsewhere dismisses it too.
    await branch.click();
    await expect(popover).toBeVisible();
    await page.locator("#messages").click({ position: { x: 300, y: 300 } });
    await expect(popover).toHaveCount(0);

    // An icon button opens its panel.
    await page.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(page.locator("#webExtensionPanel")).toContainText("Notes panel");
  });

  test("an open popover follows its item as the window changes, and goes when the title bar goes", async ({ page }) => {
    await answerExtensions(page);
    await page.setViewportSize({ width: 1440, height: 800 });
    await openApp(page, ITEMS);
    const popover = page.locator(".webHeaderActionPopover");
    await page.locator('#titleBar [data-key="record"]').click();
    await expect(popover).toContainText("3 commits ahead");

    // Narrower: it moves with its item and stays inside the window.
    await page.setViewportSize({ width: 600, height: 800 });
    await expect.poll(async () => {
      const placed = (await popover.boundingBox())!;
      return placed.x >= 0 && placed.x + placed.width <= 600;
    }).toBe(true);
    await expect(popover).toContainText("3 commits ahead");
    await expect(page.locator('#titleBar [data-key="record"]')).toHaveClass(/active/);

    // The overlay is switched off: the row is gone, and nothing is left hanging from it.
    await page.evaluate(() => (window as unknown as { setOverlayVisible(next: boolean): void }).setOverlayVisible(false));
    await expect(page.locator("#titleBar")).toBeHidden();
    await expect(popover).toHaveCount(0);
  });

  test("an open popover stays on its item's side of the bar as the window is resized", async ({ page }) => {
    // On Windows the right region straddles the window's middle at some widths.
    const WINDOWS = { left: 0, right: 238, height: 33 };
    await installOverlay(page, WINDOWS);
    await answerExtensions(page);
    await page.setViewportSize({ width: 712, height: 800 });
    await openApp(page, ITEMS);
    const record = page.locator('#titleBar [data-key="record"]');
    const popover = page.locator(".webHeaderActionPopover");
    await record.click();
    await expect(popover).toContainText("3 commits ahead");
    // In the right region the right edges line up, or the popover rests against
    // the window's left edge when that would push it out. It never swaps sides.
    const drift = async () => {
      const [placed, item] = [(await popover.boundingBox())!, (await record.boundingBox())!];
      return Math.round(placed.x - Math.max(8, item.x + item.width - placed.width)) || 0;
    };
    expect(await drift()).toBe(0);
    for (const width of [713, 720, 760, 1100]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(drift, `width ${width}`).toBe(0);
    }
  });

  test("what is open stays open, with the keyboard in it, while other items change", async ({ page }) => {
    await answerExtensions(page);
    await page.setViewportSize({ width: 600, height: 800 });
    await openApp(page, ITEMS);
    await page.locator('#titleBar [data-more="right"]').click();
    const menu = page.getByRole("menu", { name: "More title bar items" });
    const row = menu.getByRole("menuitem");
    await expect(row).toHaveText(["Fold 6 connectedDevice"]);
    await expect(row).toBeFocused();

    // Another extension updates its item: the menu is untouched.
    await contribute(page, withView("ci", { text: "CI failing", tone: "danger" }));
    await expect(page.locator('#titleBar [data-key="ci"]')).toHaveAttribute("data-tone", "danger");
    await expect(menu).toBeVisible();
    await expect(row).toBeFocused();

    // An item inside the menu updates: its row changes in place.
    await contribute(page, withView("device", { text: "Fold 6 asleep" }));
    await expect(row).toHaveText(["Fold 6 asleepDevice"]);
    await expect(row).toBeFocused();

    // It closes only when its side has nothing hidden any more.
    await page.setViewportSize({ width: 1440, height: 800 });
    await expect(menu).toBeHidden();

    // A popover is the same: it stays while other items change, and goes with its own item.
    const popover = page.locator(".webHeaderActionPopover");
    await page.locator('#titleBar [data-key="branch"]').click();
    await expect(popover).toContainText("3 commits ahead");
    await contribute(page, withView("ci", { text: "CI passing", tone: "success" }));
    await expect(page.locator('#titleBar [data-key="ci"]')).toHaveAttribute("data-tone", "success");
    await expect(popover).toContainText("3 commits ahead");
    await expect(page.locator('#titleBar [data-key="branch"]')).toHaveClass(/active/);
    await contribute(page, ITEMS.filter((item: any) => item.key !== "branch"));
    await expect(popover).toHaveCount(0);
  });

  test("an answer can ask pi-web to open the action search", async ({ page }) => {
    await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({ json: { ok: true, label: "Record", effects: [{ type: "open-command-palette" }] } }));
    await openApp(page, ITEMS);
    await page.locator('#titleBar [data-key="record"]').click();
    await expect(page.locator(".commandPalette")).toBeVisible();
    await expect(page.locator(".webHeaderActionPopover")).toHaveCount(0);
  });

  test("a slow extension gets a loading popover, and a failing one shows its error", async ({ page }) => {
    let fail = false;
    await page.route("**/api/web-contributions/invoke", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      if (fail) await route.fulfill({ status: 500, json: { ok: false, error: "Title bar item returned no result" } });
      else await route.fulfill({ json: { ok: true, label: "Git branch", markdown: "**3** commits ahead" } });
    });
    await openApp(page, ITEMS);
    const branch = page.locator('#titleBar [data-key="branch"]');
    const popover = page.locator(".webHeaderActionPopover");
    await branch.click();
    await expect(branch).toHaveAttribute("aria-busy", "true");
    await expect(popover).toContainText("Loading…");
    await expect(popover).toContainText("3 commits ahead");
    await expect(branch).not.toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Escape");

    fail = true;
    await branch.click();
    await expect(popover).toContainText("Title bar item returned no result");
  });

  test("an answer for an item that has gone is dropped, not shown somewhere else", async ({ page }) => {
    let answered = 0;
    await page.route("**/api/web-contributions/invoke", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      answered += 1;
      await route.fulfill({ json: { ok: true, label: "Record", markdown: "Recording started" } });
    });
    await openApp(page, ITEMS);
    await page.locator('#titleBar [data-key="record"]').click();
    // The extension withdraws the item before it has answered, and before "Loading…" is due.
    await contribute(page, ITEMS.filter((item: any) => item.key !== "record"));
    await expect(page.locator('#titleBar [data-key="record"]')).toHaveCount(0);
    await expect.poll(() => answered).toBe(1);
    await page.waitForTimeout(200);
    await expect(page.locator(".webHeaderActionPopover")).toHaveCount(0);
  });

  test("dismissing the loading popover drops the answer it was waiting for", async ({ page }) => {
    let answered = 0;
    await page.route("**/api/web-contributions/invoke", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      answered += 1;
      await route.fulfill({ json: { ok: true, label: "Git branch", markdown: "**3** commits ahead" } });
    });
    await openApp(page, ITEMS);
    const branch = page.locator('#titleBar [data-key="branch"]');
    const popover = page.locator(".webHeaderActionPopover");
    await branch.click();
    await expect(popover).toContainText("Loading…");
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect.poll(() => answered).toBe(1);
    await page.waitForTimeout(200);
    await expect(popover).toHaveCount(0);
    await expect(branch).not.toHaveAttribute("aria-busy", "true");
    await expect(branch).not.toHaveClass(/active/);
  });

  test("an item can offer a menu of choices and is told which one was picked", async ({ page }) => {
    const events: any[] = [];
    let current = "main";
    await page.route("**/api/web-contributions/invoke", async (route) => {
      const input = route.request().postDataJSON();
      events.push(input.event);
      if (input.event?.action === "pick") {
        current = input.event.payload.value;
        await route.fulfill({ json: { ok: true, label: "Git branch" } });
      } else await route.fulfill({ json: { ok: true, label: "Git branch", menu: ["main", "dev", "feat/x"].map((name) => ({ label: name, value: name, checked: name === current })) } });
    });
    await openApp(page, ITEMS);
    const branch = page.locator('#titleBar [data-key="branch"]');
    const menu = page.getByRole("menu", { name: "Git branch" });

    await branch.click();
    await expect(menu.getByRole("menuitemradio")).toHaveText(["main", "dev", "feat/x"]);
    await expect(menu.getByRole("menuitemradio", { name: "main" })).toHaveAttribute("aria-checked", "true");
    // A quick answer goes straight to the menu, with no popover in between.
    await expect(page.locator(".webHeaderActionPopover")).toHaveCount(0);
    await expect(branch).toHaveAttribute("aria-expanded", "true");
    // Under the bar, lined up with the item.
    const [menuBox, branchBox] = [(await menu.boundingBox())!, (await branch.boundingBox())!];
    expect(menuBox.y).toBeGreaterThanOrEqual(MAC.height);
    expect(Math.abs(menuBox.x - branchBox.x)).toBeLessThanOrEqual(1);

    // The current choice has focus; the arrow keys and Enter pick another.
    await expect(menu.getByRole("menuitemradio", { name: "main" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(menu).toBeHidden();
    expect(events.at(-1)).toEqual({ action: "pick", payload: { value: "dev" } });

    // Opening it again shows the new choice; a second click on the item closes it.
    await branch.click();
    await expect(menu.getByRole("menuitemradio", { name: "dev" })).toHaveAttribute("aria-checked", "true");
    await branch.click();
    await expect(menu).toBeHidden();
    await branch.click();
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(branch).toBeFocused();
  });

  test("an item can show its extension's own HTML, whose controls call the extension back", async ({ page }) => {
    const events: any[] = [];
    let reruns = 0;
    await page.route("**/api/web-contributions/invoke", async (route) => {
      const input = route.request().postDataJSON();
      events.push(input.event);
      if (input.event?.action === "rerun") reruns += 1;
      if (input.event?.action === "done") return route.fulfill({ json: { ok: true, label: "Builds" } });
      await route.fulfill({ json: { ok: true, label: "Builds", html: `<h4>Last builds</h4><p>Re-runs: <b id="reruns">${reruns}</b></p>
        <form data-web-action="note"><input name="note" aria-label="Note">
        <button type="button" data-web-action="rerun" data-web-payload='{"build":482}'>Re-run</button>
        <button type="button" data-web-action="done">Done</button></form>` } });
    });
    await openApp(page, ITEMS);
    const record = page.locator('#titleBar [data-key="record"]');
    const popover = page.locator(".webHeaderActionPopover");

    await record.click();
    await expect(popover.locator("strong")).toHaveText("Builds");
    await expect(popover.locator("h4")).toHaveText("Last builds");
    expect(events.at(-1)).toBeUndefined();
    // Under the bar, and inside the window although the item is near its right edge.
    const popoverBox = (await popover.boundingBox())!;
    expect(popoverBox.y).toBeGreaterThanOrEqual(MAC.height);
    expect(popoverBox.x + popoverBox.width).toBeLessThanOrEqual(1280);

    // A form's own action runs on submit only: clicking into its field calls nothing.
    await popover.getByLabel("Note").click();
    await expect(popover.getByLabel("Note")).toBeFocused();
    expect(events).toHaveLength(1);

    // A control with data-web-action calls the handler with its payload and the form's fields,
    // and the answer replaces what the popover shows.
    await popover.getByLabel("Note").fill("flaky");
    await popover.getByRole("button", { name: "Re-run" }).click();
    await expect(popover.locator("#reruns")).toHaveText("1");
    expect(events.at(-1)).toEqual({ action: "rerun", payload: { build: 482 }, fields: { note: "flaky" } });

    // Submitting the form is an action too.
    await popover.getByLabel("Note").fill("typed");
    await page.keyboard.press("Enter");
    await expect.poll(() => events.at(-1)).toEqual({ action: "note", fields: { note: "typed" } });

    // An answer with nothing in it closes the popover.
    await popover.getByRole("button", { name: "Done" }).click();
    await expect(popover).toHaveCount(0);
    await expect(record).not.toHaveClass(/active/);
  });

  test("an open menu of choices stays open while items change, its own item included", async ({ page }) => {
    await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({ json: { ok: true, label: "Git branch", menu: [{ label: "main", value: "main" }, { label: "dev", value: "dev" }] } }));
    await openApp(page, ITEMS);
    const branch = page.locator('#titleBar [data-key="branch"]');
    const menu = page.getByRole("menu", { name: "Git branch" });
    await branch.click();
    await expect(menu.getByRole("menuitem", { name: "main" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: "dev" })).toBeFocused();

    // Another extension's item changes.
    await contribute(page, withView("ci", { text: "CI failing", tone: "danger" }));
    await expect(page.locator('#titleBar [data-key="ci"]')).toHaveText("CI failing");
    await expect(menu.getByRole("menuitem", { name: "dev" })).toBeFocused();

    // The item the menu hangs from is redrawn with new text: the menu moves to the new control.
    await contribute(page, withView("branch", { text: "dev" }));
    await expect(branch).toHaveText("dev");
    await expect(menu.getByRole("menuitem", { name: "dev" })).toBeFocused();
    await expect(branch).toHaveAttribute("aria-expanded", "true");
    expect(Math.abs((await menu.boundingBox())!.x - (await branch.boundingBox())!.x)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await expect(branch).toBeFocused();

    // It goes when its item goes.
    await branch.click();
    await expect(menu).toBeVisible();
    await contribute(page, ITEMS.filter((item: any) => item.key !== "branch"));
    await expect(menu).toBeHidden();
  });

  test("a slow pick or action gets something to look at, and keeps what was typed", async ({ page }) => {
    let delay = 0;
    await page.route("**/api/web-contributions/invoke", async (route) => {
      const input = route.request().postDataJSON();
      if (input.event && delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (input.key === "branch") {
        if (input.event?.action === "pick") return route.fulfill({ json: { ok: true, label: "Git branch", markdown: "Switched to dev" } });
        return route.fulfill({ json: { ok: true, label: "Git branch", menu: [{ label: "main", value: "main" }, { label: "dev", value: "dev" }] } });
      }
      if (input.event?.action === "save") return route.fulfill({ json: { ok: true, label: "Builds", html: "<p>Saved</p>" } });
      await route.fulfill({ json: { ok: true, label: "Builds", html: '<form data-web-action="save"><input name="note" aria-label="Note" required><button>Save</button></form>' } });
    });
    await openApp(page, ITEMS);
    const popover = page.locator(".webHeaderActionPopover");
    delay = 900;

    // A pick closes its menu, so a slow one gets the loading popover.
    await page.locator('#titleBar [data-key="branch"]').click();
    await page.getByRole("menuitem", { name: "dev" }).click();
    await expect(popover).toContainText("Loading…");
    await expect(popover).toContainText("Switched to dev");
    await page.keyboard.press("Escape");

    // The browser checks a form before it is sent: an empty required field calls nothing.
    await page.locator('#titleBar [data-key="record"]').click();
    await popover.getByRole("button", { name: "Save" }).click();
    await expect(popover.getByLabel("Note")).toBeVisible();
    await expect(popover).not.toHaveAttribute("aria-busy", "true");

    // A slow action keeps the extension's HTML up, dimmed, with what was typed still in it.
    await popover.getByLabel("Note").fill("flaky on Linux");
    await popover.getByRole("button", { name: "Save" }).click();
    await expect(popover).toHaveAttribute("aria-busy", "true");
    await expect(popover.getByLabel("Note")).toHaveValue("flaky on Linux");
    await expect(popover).toContainText("Saved");
    await expect(popover).not.toHaveAttribute("aria-busy", "true");
  });

  test("closing the popover drops the answer to an action still on its way", async ({ page }) => {
    let answered = 0;
    await page.route("**/api/web-contributions/invoke", async (route) => {
      const event = route.request().postDataJSON().event;
      if (event?.action === "rerun") {
        await new Promise((resolve) => setTimeout(resolve, 700));
        answered += 1;
        return route.fulfill({ json: { ok: true, label: "Builds", html: "<p>Re-run started</p>", effects: [{ type: "open-command-palette" }] } });
      }
      await route.fulfill({ json: { ok: true, label: "Builds", html: '<button data-web-action="rerun">Re-run</button>' } });
    });
    await openApp(page, ITEMS);
    const popover = page.locator(".webHeaderActionPopover");
    await page.locator('#titleBar [data-key="record"]').click();
    await popover.getByRole("button", { name: "Re-run" }).click();
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect.poll(() => answered).toBe(1);
    await page.waitForTimeout(200);
    // Neither the popover nor anything the late answer asked for appears.
    await expect(popover).toHaveCount(0);
    await expect(page.locator(".commandPalette")).toBeHidden();
  });

  test("the keyboard goes from an item into what it opened, and back to the item afterwards", async ({ page }) => {
    await page.route("**/api/web-contributions/invoke", async (route) => {
      const input = route.request().postDataJSON();
      if (input.key === "branch") {
        if (input.event?.action === "pick") await route.fulfill({ json: { ok: true, label: "Git branch" } });
        else await route.fulfill({ json: { ok: true, label: "Git branch", menu: [{ label: "main", value: "main" }, { label: "dev", value: "dev" }] } });
      } else if (input.event?.action === "done") await route.fulfill({ json: { ok: true, label: "Builds" } });
      else await route.fulfill({ json: { ok: true, label: "Builds", html: '<input name="note" aria-label="Note"><button data-web-action="done">Done</button>' } });
    });
    await openApp(page, ITEMS);
    const record = page.locator('#titleBar [data-key="record"]');
    const branch = page.locator('#titleBar [data-key="branch"]');
    const popover = page.locator(".webHeaderActionPopover");

    // Enter opens the item's HTML; Tab goes straight into it, not through the rest of the app.
    await record.focus();
    await page.keyboard.press("Enter");
    await expect(popover).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(popover.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(popover.getByLabel("Note")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(popover.getByRole("button", { name: "Done" })).toBeFocused();
    // The control that closes it hands the keyboard back to the item.
    await page.keyboard.press("Enter");
    await expect(popover).toHaveCount(0);
    await expect(record).toBeFocused();

    // Picking from a menu does the same.
    await branch.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "main" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(branch).toBeFocused();
  });

  test("the row is one tab stop, and the arrow keys move along it", async ({ page }) => {
    await openApp(page, ITEMS);
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.key);
    const tabStops = () => page.locator('#titleBar button.titleBarItem[tabindex="0"]').count();
    expect(await tabStops()).toBe(1);

    await page.locator('#titleBar [data-key="branch"]').focus();
    const visited: Array<string | undefined> = [];
    for (let step = 0; step < 5; step += 1) {
      await page.keyboard.press("ArrowRight");
      visited.push(await focused());
    }
    // Left, then centre, then right; plain text is skipped, and the end does not wrap.
    expect(visited).toEqual(["ci", "command-bar.search", "notes.open", "record", "record"]);
    expect(await tabStops()).toBe(1);
    await page.keyboard.press("ArrowLeft");
    expect(await focused()).toBe("notes.open");
    await page.keyboard.press("Home");
    expect(await focused()).toBe("branch");
    await page.keyboard.press("End");
    expect(await focused()).toBe("record");
  });

  test("every clickable item can be run from the action search", async ({ page }) => {
    await answerExtensions(page);
    await openApp(page, ITEMS);
    const palette = page.locator(".commandPalette");
    await page.keyboard.press("Control+K");
    await page.keyboard.type("title bar");
    // Display-only text has nothing to run, and the search box is the palette itself.
    const found = palette.getByRole("option");
    await expect(found).toHaveCount(4);
    for (const name of [/^Git branch: feat\/title-bar-row/, /^CI passing/, /^Notes/, /^Record/]) await expect(found.filter({ hasText: name })).toHaveCount(1);
    await page.keyboard.type(" notes");
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(page.locator("#webExtensionPanel")).toContainText("Notes panel");

    // An item in the centre is listed like any other.
    await openApp(page, [titleBarItem("where", { title: "Workspace", view: { text: "Main", tone: "neutral", type: "status" }, region: "center", invokes: true })]);
    await page.keyboard.press("Control+K");
    await page.keyboard.type("workspace");
    await expect(palette.getByRole("option", { name: /^Workspace: Main/ })).toHaveCount(1);
  });
});

test.describe("bar actions in the status bar", () => {
  test.beforeEach(async ({}, info) => {
    test.skip(info.project.name !== "desktop", "The contract does not depend on the viewport");
  });

  test("a header action is called and shown the same way as a title bar item", async ({ page }) => {
    let answer: Record<string, unknown> = { ok: true, label: "Recap", markdown: "**3** things happened" };
    let delay = 0;
    await page.route("**/api/web-contributions/invoke", async (route) => {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      await route.fulfill({ json: answer });
    });
    await openApp(page, [
      { version: 1, key: "recap", slot: "header-action", kind: "rendered", title: "Session recap", label: "Recap", icon: "notebook-pen" },
      { version: 1, key: "other", slot: "header-action", kind: "rendered", title: "Other", icon: "no-such-icon" },
      { version: 1, key: "star", slot: "header-action", kind: "rendered", title: "Star", icon: "star" },
    ]);
    const recap = page.locator('#headerActions [data-key="recap"]');
    const popover = page.locator(".webHeaderActionPopover");
    // Any icon pi-web ships; a name it does not know falls back to a star.
    const drawing = (key: string) => page.locator(`#headerActions [data-key="${key}"] svg`).innerHTML();
    expect(await drawing("recap")).toContain("M13.4 2H6a2 2 0 0 0-2 2v16");
    expect(await drawing("other")).toBe(await drawing("star"));
    expect(await drawing("recap")).not.toBe(await drawing("star"));

    await recap.click();
    await expect(popover).toContainText("3 things happened");
    await expect(recap).toHaveClass(/active/);
    // It keeps the status bar's corner, and stays until it is closed.
    const placed = (await popover.boundingBox())!;
    expect(Math.round(placed.x + placed.width)).toBe(1280 - 8);
    await page.locator("#messages").click({ position: { x: 200, y: 300 } });
    await expect(popover).toBeVisible();
    await recap.click();
    await expect(popover).toHaveCount(0);
    await expect(recap).not.toHaveClass(/active/);

    // A slow handler gets the loading popover, and closing it drops the answer.
    delay = 900;
    await recap.click();
    await expect(recap).toHaveAttribute("aria-busy", "true");
    await expect(popover).toContainText("Loading…");
    await popover.getByRole("button", { name: "Close" }).click();
    await page.waitForTimeout(1100);
    await expect(popover).toHaveCount(0);

    // An answer can open the action search here too.
    delay = 0;
    answer = { ok: true, label: "Recap", effects: [{ type: "open-command-palette" }] };
    await recap.click();
    await expect(page.locator(".commandPalette")).toBeVisible();
  });

  test("a header action can answer with a menu or its own HTML, like a title bar item", async ({ page }) => {
    const events: any[] = [];
    await page.route("**/api/web-contributions/invoke", async (route) => {
      const input = route.request().postDataJSON();
      events.push(input.event);
      if (input.key === "model") {
        if (input.event?.action === "pick") return route.fulfill({ json: { ok: true, label: "Model" } });
        return route.fulfill({ json: { ok: true, label: "Model", menu: [{ label: "Fast", value: "fast", checked: true }, { label: "Careful", value: "careful", checked: false }] } });
      }
      if (input.event?.action === "save") return route.fulfill({ json: { ok: true, label: "Note", html: "<p>Saved</p>" } });
      await route.fulfill({ json: { ok: true, label: "Note", html: '<form data-web-action="save"><input name="note" aria-label="Note"><button>Save</button></form>' } });
    });
    await openApp(page, [
      { version: 1, key: "model", slot: "header-action", kind: "rendered", title: "Model", icon: "brain" },
      { version: 1, key: "note", slot: "header-action", kind: "rendered", title: "Note", icon: "pencil" },
    ]);
    const model = page.locator('#headerActions [data-key="model"]');
    const menu = page.getByRole("menu", { name: "Model" });
    const popover = page.locator(".webHeaderActionPopover");

    // A menu of choices drops from the button, and a pick is handed back.
    await model.click();
    await expect(menu.getByRole("menuitemradio")).toHaveText(["Fast", "Careful"]);
    const [menuBox, buttonBox] = [(await menu.boundingBox())!, (await model.boundingBox())!];
    expect(menuBox.y).toBeGreaterThanOrEqual(buttonBox.y + buttonBox.height);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(1280);
    await menu.getByRole("menuitemradio", { name: "Careful" }).click();
    await expect(menu).toBeHidden();
    expect(events.at(-1)).toEqual({ action: "pick", payload: { value: "careful" } });
    await expect(model).toBeFocused();

    // Its own HTML, whose form calls the extension back.
    await page.locator('#headerActions [data-key="note"]').click();
    await popover.getByLabel("Note").fill("remember");
    await popover.getByRole("button", { name: "Save" }).click();
    await expect(popover).toContainText("Saved");
    expect(events.at(-1)).toEqual({ action: "save", fields: { note: "remember" } });
  });
});

