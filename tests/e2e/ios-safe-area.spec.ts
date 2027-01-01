import { devices, expect, test, type BrowserContextOptions, type Locator, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

// CI keeps its Chromium install; the same maintained assertions can also run
// locally with PI_WEB_IOS_WEBKIT=1 after `npx playwright install webkit`.
test.use({ browserName: process.env.PI_WEB_IOS_WEBKIT === "1" ? "webkit" : "chromium" });
test.beforeEach(async ({}, info) => { test.skip(info.project.name !== "desktop", "This spec owns its device matrix"); });

type Insets = { top: number; right: number; bottom: number; left: number };
const none: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
const screens: { name: string; options: BrowserContextOptions; insets: Insets; ios?: boolean }[] = [
  { name: "iPhone portrait", options: devices["iPhone 15 Pro"], insets: { ...none, top: 59, bottom: 34 }, ios: true },
  { name: "iPhone landscape", options: devices["iPhone 15 Pro landscape"], insets: { top: 0, right: 59, bottom: 21, left: 59 }, ios: true },
  { name: "Android phone", options: devices["Pixel 5"], insets: none },
  { name: "Android phone full height", options: { ...devices["Pixel 5"], viewport: { width: 393, height: 851 } }, insets: none },
  { name: "inner landscape", options: { viewport: { width: 832, height: 750 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }, insets: { ...none, left: 24, right: 24 } },
  { name: "inner portrait", options: { viewport: { width: 750, height: 832 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }, insets: { ...none, top: 24, bottom: 20 } },
  { name: "cover portrait", options: { viewport: { width: 411, height: 960 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }, insets: { ...none, top: 24, bottom: 20 } },
  { name: "cover landscape", options: { viewport: { width: 960, height: 411 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }, insets: { ...none, left: 24, right: 24, bottom: 20 } },
  { name: "desktop", options: { viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false }, insets: none },
];

async function open(page: Page) {
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", { data: { appearance: { density: "comfortable" }, composer: { expanded: false } } });
  await seedSessionUiState(page, { lanes: ["mock-current", "mock-older"].map(sessionId => ({ sessionId, lane: "pinned", since: "2026-01-01T00:00:00.000Z" })) });
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  await expect(page.locator("#connectionStatus")).toBeHidden();
}

async function emulateIOSFontSupport(page: Page) {
  const guarded = await page.evaluate(() => {
    const blocks: string[] = [];
    const read = (rules: CSSRuleList) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSSupportsRule && rule.conditionText.includes("-webkit-touch-callout")) {
          for (const child of Array.from(rule.cssRules)) {
            if (!(child instanceof CSSMediaRule) || !child.conditionText.includes("pointer: coarse")) throw new Error("iOS text rules must also require a coarse pointer");
            blocks.push(child.cssText);
          }
        } else if ("cssRules" in rule) read((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) read(sheet.cssRules);
    return { supported: CSS.supports("-webkit-touch-callout", "none"), blocks };
  });
  expect(guarded.blocks.length).toBeGreaterThan(0);
  expect(guarded.blocks.join("\n")).toMatch(/textarea[\s\S]*font-size: 16px/);
  expect(guarded.blocks.join("\n")).toMatch(/#prompt[\s\S]*line-height: 22.5px/);
  if (!guarded.supported) {
    // Chromium cannot emulate this WebKit feature. First prove its native
    // branch stays unchanged, then activate only the production guarded rules.
    await expect(page.locator("#prompt")).toHaveCSS("font-size", "15px");
    const nativeFields = await page.evaluateHandle(() => Array.from(document.querySelectorAll("input, textarea, select")).map(element => ({ element, font: Number.parseFloat(getComputedStyle(element).fontSize) })));
    await page.addStyleTag({ content: guarded.blocks.join("\n") });
    const shrunk = await nativeFields.evaluate(fields => fields.filter(field => field.element.isConnected && Number.parseFloat(getComputedStyle(field.element).fontSize) < field.font).map(field => ({ id: field.element.id, before: field.font, after: getComputedStyle(field.element).fontSize })));
    await nativeFields.dispose();
    expect(shrunk).toEqual([]);
  }
}

async function emulateInsets(page: Page, insets: Insets) {
  // env() is zero in headless browsers. Only override the production hook:
  // neither this stylesheet nor the test adds any padding of its own.
  await page.evaluate(insets => {
    for (const [edge, size] of Object.entries(insets)) document.documentElement.style.setProperty(`--safe-${edge}`, `${size}px`);
  }, insets);
}

async function inside(locator: Locator, insets: Insets) {
  await expect(locator).toBeVisible();
  const viewport = locator.page().viewportSize()!;
  // Visible popovers can still be completing their opening or dock transition.
  // Retry the same final bounds rather than retrying the whole test.
  await expect(async () => {
    const box = await locator.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(insets.left - 1);
    expect(box!.y).toBeGreaterThanOrEqual(insets.top - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width - insets.right + 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height - insets.bottom + 1);
  }).toPass({ timeout: 5_000 });
}

for (const screen of screens) {
  test(`${screen.name}: text stays readable and chrome stays outside safe insets`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ ...screen.options, baseURL, serviceWorkers: "block", extraHTTPHeaders: { "x-pi-web-test-client-intent": "ios-safe-area" } });
    const page = await context.newPage();
    try {
      await open(page);
      const ios = Boolean(screen.ios);
      if (ios) await emulateIOSFontSupport(page);
      const meta = await page.locator('meta[name="viewport"]').getAttribute("content");
      expect(meta).toContain("viewport-fit=cover");
      expect(meta).toContain("interactive-widget=resizes-content");
      expect(meta).not.toMatch(/maximum-scale|user-scalable/);
      await expect(page.locator("#prompt")).toHaveCSS("font-size", ios ? "16px" : "15px");
      const idleHeight = await page.locator("#promptForm").evaluate(el => el.getBoundingClientRect().height);
      await page.locator("#prompt").fill("A short message");
      await emulateInsets(page, screen.insets);
      await inside(page.locator("#sessionButton"), screen.insets);
      await inside(page.locator("#zenButton"), screen.insets);
      await inside(page.locator("#primaryButton"), screen.insets);
      await inside(page.locator(".sessionBarTab").first(), screen.insets);
      await expect(page.locator("#prompt")).toHaveCSS("line-height", "22.5px");
      expect(idleHeight).toBeLessThanOrEqual(100);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      await page.locator("#sessionButton").click();
      await inside(page.locator("#sessionCloseButton"), screen.insets);
      await inside(page.locator(".sessionDrawerSearch"), screen.insets);
      await expect(page.locator(".sessionDrawerSearch")).toHaveCSS("font-size", ios ? "16px" : "12px");
      await page.locator('.sessionItem[data-session-id="mock-older"] .sessionItemActionsBtn').click();
      await inside(page.locator(".sessionActionsMenu"), screen.insets);
      await page.keyboard.press("Escape");
      await page.locator("#sessionCloseButton").click();

      await page.evaluate(() => document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "preferences", page: "identity" } })));
      await inside(page.locator("#settingsCloseButton"), screen.insets);
      await expect(page.locator("#identityName")).toBeVisible();
      if (ios) {
        const fonts = await page.locator('#settingsPanel input:not([type="checkbox"]):not([type="range"]):not([type="color"]):not([type="file"]), #settingsPanel textarea, #settingsPanel select').evaluateAll(inputs => inputs.map(input => ({ id: input.id, font: Number.parseFloat(getComputedStyle(input).fontSize) })));
        expect(fonts.length).toBeGreaterThan(5);
        expect(fonts.filter(input => input.font < 16)).toEqual([]);
      } else {
        // These are origin/main's compact Chromium sizes, including on Android.
        await expect(page.locator("#settingsSearchInput")).toHaveCSS("font-size", "12px");
        await expect(page.locator("#settingAccentColorInput")).toHaveCSS("font-size", "12px");
        expect(await page.locator("#identityName").evaluate(input => Number.parseFloat(getComputedStyle(input).fontSize))).toBeCloseTo(13.3333, 2);
      }
      await page.locator("#settingsCloseButton").click();
      await page.locator("#statusTitle").click();
      await expect(page.locator(".statusTitleInput")).toHaveCSS("font-size", ios ? "16px" : "12px");
      await page.keyboard.press("Escape");

      await page.keyboard.press("Control+k");
      await page.locator(".commandPaletteInput").fill("Conversation tree");
      await page.getByRole("option", { name: /^Conversation tree/ }).click();
      const tree = page.locator(".conversationTreePanel");
      const width = page.viewportSize()!.width;
      const horizontal = width <= 700 ? 12 : 16;
      const vertical = width >= 1025 ? 16 : 0;
      const gutters = { top: vertical, right: horizontal, bottom: vertical, left: horizontal };
      for (const edge of ["top", "right", "bottom", "left"] as const) {
        await expect(tree).toHaveCSS(`padding-${edge}`, `${Math.max(gutters[edge], screen.insets[edge])}px`);
      }
      await inside(tree.locator(".conversationTreeCloseButton"), screen.insets);
    } finally { await context.close(); }
  });
}

test("citation dialogs preserve native zero-inset sizing and still honor cutouts", async ({ browser, baseURL }) => {
  for (const height of [727, 851]) {
    const context = await browser.newContext({ ...devices["Pixel 5"], viewport: { width: 393, height }, baseURL, serviceWorkers: "block", extraHTTPHeaders: { "x-pi-web-test-client-intent": "ios-safe-area" } });
    const page = await context.newPage();
    try {
      await page.route("**/api/session/reference?*", route => route.fulfill({ json: { entries: [{ text: "Saved before compaction.", truncated: false }] } }));
      await open(page);
      await page.goto("/?sessionId=mock-current&entryId=gone-entry");
      const dialog = page.locator(".citationQuoteDialog");
      await expect(dialog).toBeVisible();
      const nativeWidth = await dialog.evaluate(element => {
        const native = document.createElement("dialog");
        Object.assign(native.style, { width: "min(560px, calc(100vw - 28px))", padding: "0", borderWidth: "1px", fontSize: getComputedStyle(element).fontSize });
        document.body.append(native);
        native.showModal();
        const width = native.getBoundingClientRect().width;
        native.close();
        native.remove();
        return width;
      });
      await expect(dialog).toHaveCSS("width", `${nativeWidth}px`);
      const insets = { ...none, left: 59, right: 59, bottom: 21 };
      await emulateInsets(page, insets);
      await expect(dialog).toHaveCSS("width", `${Math.min(nativeWidth, 393 - insets.left - insets.right)}px`);
      await inside(dialog, insets);
    } finally { await context.close(); }
  }
});

test("floating model and action search controls fit a short landscape safe box", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ ...devices["iPhone 15 Pro landscape"], baseURL, serviceWorkers: "block", extraHTTPHeaders: { "x-pi-web-test-client-intent": "ios-safe-area" } });
  const page = await context.newPage();
  const insets = { top: 0, right: 59, bottom: 21, left: 59 };
  try {
    await open(page);
    await emulateIOSFontSupport(page);
    await emulateInsets(page, insets);
    await page.locator("#prompt").focus();
    await page.locator("#modelSettingsButton").click();
    await inside(page.locator("#modelSettingsPopover"), insets);
    await page.locator("#modelSettingsButton").click();
    await page.keyboard.press("Control+k");
    await inside(page.locator(".commandPalette"), insets);
    // The hint must remain visible inside the dialog, not be hidden by a clip.
    const hint = page.locator(".commandPaletteHint");
    await inside(hint, insets);
    const hintBox = await hint.boundingBox();
    const dialogBox = await page.locator(".commandPalette").boundingBox();
    expect(hintBox!.y + hintBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height);
    await expect(page.locator(".commandPalette input")).toHaveCSS("font-size", "16px");
    await page.keyboard.press("Escape");
    await page.locator("#prompt").focus();
    await page.keyboard.press("Control+Shift+e");
    await expect(page.locator("#promptForm")).toHaveClass(/expanded/);
    await expect(page.locator("#promptForm")).toHaveCSS("bottom", `${insets.bottom}px`);
    await inside(page.locator("#primaryButton"), insets);
    // Exercise the real keyboard-overlay rule now present on main. Its lift
    // and the editor's safe gutter must compose, with the normal 16px fallback.
    await expect(page.locator("html")).toHaveClass(/chatKeyboardCapable/);
    const lift = 60;
    await page.evaluate(lift => document.documentElement.style.setProperty("--chat-lift", `${lift}px`), lift);
    for (const bottom of [insets.bottom, 0]) {
      await emulateInsets(page, { ...insets, bottom });
      const offset = Math.max(16, bottom) + lift;
      await expect(page.locator("#promptForm")).toHaveCSS("bottom", `${offset}px`);
      await inside(page.locator("#primaryButton"), { ...insets, bottom: offset });
    }
  } finally { await context.close(); }
});

test("linked quote input and floating editor respect landscape cutouts", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ ...devices["iPhone 15 Pro landscape"], baseURL, serviceWorkers: "block", extraHTTPHeaders: { "x-pi-web-test-client-intent": "ios-safe-area" } });
  const page = await context.newPage();
  const insets = { top: 0, right: 59, bottom: 21, left: 59 };
  try {
    await open(page);
    await emulateIOSFontSupport(page);
    await emulateInsets(page, insets);
    const paragraph = page.locator(".message.assistant .body p").filter({ hasText: "Image attachment support" }).first();
    await paragraph.scrollIntoViewIfNeeded();
    await paragraph.evaluate(paragraph => {
      const range = document.createRange(); range.selectNodeContents(paragraph);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
      paragraph.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    });
    const reply = page.getByRole("button", { name: "Reply", exact: true });
    await inside(reply, insets);
    await reply.click();
    const input = page.getByRole("textbox", { name: "Question for quote 1" });
    await expect(input).toHaveCSS("font-size", "16px");
    await inside(page.locator(".quoteFootnote.open"), insets);
    await inside(page.getByRole("button", { name: "Confirm question" }), insets);
  } finally { await context.close(); }
});
