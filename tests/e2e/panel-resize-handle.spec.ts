import { expect, test, type Locator, type Page } from "@playwright/test";
import { openLauncherAction } from "./helpers/actionLauncher";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer";

const leftHandle = (page: Page) => page.locator(".appPanelResizeHandle--left");
const rightHandle = (page: Page) => page.locator(".appPanelResizeHandle--right");

async function width(locator: Locator) {
  return (await locator.boundingBox())!.width;
}

/** Where a locator's box sits relative to a vertical line, in CSS pixels. */
async function spanFrom(locator: Locator, line: number) {
  const box = (await locator.boundingBox())!;
  return { start: box.x - line, end: box.x + box.width - line };
}

async function firstChatWord(page: Page) {
  return page.evaluate(() => {
    const paragraph = [...document.querySelectorAll<HTMLElement>("#messages p")]
      .find((candidate) => candidate.getBoundingClientRect().top > 80 && candidate.textContent!.trim().length > 12)!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const rect = range.getClientRects()[0];
    return { x: rect.left, y: rect.top + rect.height / 2, text: paragraph.textContent!.trim() };
  });
}

test.describe("panel resize handle", () => {
  test("is not shown where panels are full-screen overlays", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "desktop", "Overlay layouts only");
    await page.goto("/");
    await page.locator("#sessionButton").click();
    await expect(page.locator("#sessionDrawer")).toBeVisible();
    await expect(leftHandle(page)).toBeHidden();
  });

  test.describe("split panes", () => {
    test.beforeEach(async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "desktop", "Desktop split-pane behavior");
      await page.goto("/");
    });

    test("grabs only the separation line, so chat text next to it can be selected", async ({ page }) => {
      await page.locator("#sessionButton").click();
      const drawer = page.locator("#sessionDrawer");
      const handle = leftHandle(page);
      await expect(handle).toBeVisible();

      const border = (await drawer.boundingBox())!.x + await width(drawer);
      const zone = await spanFrom(handle, border);
      // The border is the last pixel of the drawer. The zone is that pixel plus a few on the chat side,
      // and nothing further into the drawer, where the list's scrollbar and row buttons end.
      expect(zone.start).toBe(-1);
      expect(zone.end).toBeGreaterThanOrEqual(3);
      expect(zone.end).toBeLessThanOrEqual(6);

      const word = await firstChatWord(page);
      expect(word.x - border, "chat text starts clear of the grab zone").toBeGreaterThan(zone.end);

      // A selection can start on the first character of a chat line.
      await page.mouse.move(word.x + 1, word.y);
      await page.mouse.down();
      await page.mouse.move(word.x + 90, word.y, { steps: 4 });
      await page.mouse.up();
      const selected = await page.evaluate(() => getSelection()!.toString());
      expect(selected.length).toBeGreaterThan(3);
      expect(word.text.startsWith(selected)).toBe(true);
      expect(await width(drawer), "selecting did not resize the drawer").toBe(border);

      // A selection dragged back across the line does not light the handle up.
      await page.mouse.move(word.x + 90, word.y);
      await page.mouse.down();
      await page.mouse.move(border, word.y, { steps: 6 });
      await page.waitForTimeout(200);
      await expect(handle).toHaveAttribute("data-resize-state", "rest");
      await page.mouse.up();
    });

    test("lights up on hover, floods while dragging, and reads out the width", async ({ page }) => {
      await page.locator("#sessionButton").click();
      const drawer = page.locator("#sessionDrawer");
      const handle = leftHandle(page);
      const readout = handle.locator(".resizeHandleReadout");
      const before = await width(drawer);
      await expect(handle).toHaveAttribute("data-resize-state", "rest");

      await page.mouse.move(before, 300);
      await page.mouse.move(before, 302);
      await expect(handle).toHaveAttribute("data-resize-state", "hover");
      await expect(readout).toBeHidden();

      await page.mouse.down();
      await page.mouse.move(before + 48, 310, { steps: 4 });
      await expect(handle).toHaveAttribute("data-resize-state", "drag");
      await expect(readout).toHaveText(`${before + 48}px`);
      await page.mouse.up();

      expect(await width(drawer)).toBe(before + 48);
      await expect(readout).toBeHidden();
      await expect(handle).toHaveAttribute("aria-valuenow", String(before + 48));
      expect(await page.evaluate(() => localStorage.getItem("pi-web.layout.panel-width.sessions"))).toBe(`${before + 48}px`);

      await page.mouse.move(before + 400, 310);
      await expect(handle).toHaveAttribute("data-resize-state", "rest");
    });

    test("names what releasing will do when the drag would close the panel", async ({ page }) => {
      await page.locator("#sessionButton").click();
      const drawer = page.locator("#sessionDrawer");
      const handle = leftHandle(page);
      const edge = await width(drawer);
      await page.mouse.move(edge, 300);
      await page.mouse.down();
      await page.mouse.move(20, 300, { steps: 6 });
      await expect(handle.locator(".resizeHandleReadout")).toHaveText("Close");
      await page.mouse.up();
      await expect(drawer).toBeHidden();
      await expect(handle).toBeHidden();
    });

    test("resizes a panel that clips its own overflow, such as Preferences", async ({ page }) => {
      await openSessionDrawerFooterAction(page, "Preferences");
      const panel = page.locator("#settingsPanel");
      await expect(panel).toBeVisible();
      // Give Preferences room: beside an open drawer it is pinned at its minimum width.
      const drawer = page.locator("#sessionDrawer");
      if (await drawer.isVisible()) await page.locator("#sessionCloseButton").click();
      await expect(drawer).toBeHidden();

      const handle = rightHandle(page);
      await expect(handle).toBeVisible();
      await expect(handle).toHaveAttribute("aria-controls", "settingsPanel");
      const box = (await panel.boundingBox())!;
      const zone = await spanFrom(handle, box.x);
      // The border is the first pixel of the panel. Nothing reaches left of it, onto the chat's scrollbar.
      expect(zone.start).toBe(0);
      expect(zone.end).toBeLessThanOrEqual(6);

      await page.mouse.move(box.x + 1, 400);
      await page.mouse.move(box.x + 1, 402);
      await expect(handle).toHaveAttribute("data-resize-state", "hover");
      await page.mouse.down();
      await page.mouse.move(box.x + 81, 410, { steps: 4 });
      await expect(handle.locator(".resizeHandleReadout")).toHaveText(`${box.width - 80}px`);
      await page.mouse.up();
      expect(await width(panel)).toBe(box.width - 80);
    });

    test("on a touch screen the wider zone stays out of the panels", async ({ browser }, testInfo) => {
      const context = await browser.newContext({
        baseURL: testInfo.project.use.baseURL,
        viewport: { width: 1280, height: 800 },
        hasTouch: true,
        isMobile: true,
        serviceWorkers: "block",
      });
      try {
        context.setDefaultTimeout(8_000);
        const touchPage = await context.newPage();
        await touchPage.goto("/");
        expect(await touchPage.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);

        await touchPage.locator("#sessionButton").tap();
        const drawer = touchPage.locator("#sessionDrawer");
        await expect(leftHandle(touchPage)).toBeVisible();
        const border = (await drawer.boundingBox())!.x + await width(drawer);
        const leftZone = await spanFrom(leftHandle(touchPage), border);
        expect(leftZone.start).toBe(-1);
        expect(leftZone.end).toBeGreaterThanOrEqual(10);
        expect(leftZone.end).toBeLessThan(14);

        // The last pixels of a row's action button, right against the border, still open its menu.
        const actions = touchPage.locator('#sessionDrawer button[title="Session actions"]').first();
        const actionsBox = (await actions.boundingBox())!;
        await touchPage.touchscreen.tap(actionsBox.x + actionsBox.width - 2, actionsBox.y + actionsBox.height / 2);
        await expect(touchPage.locator(".sessionActionsMenu")).toBeVisible();
        await touchPage.keyboard.press("Escape");

        // A chat control that reaches into the zone wins over it: a tap on the covered part still works.
        const menuButton = (await touchPage.locator("#sessionButton").boundingBox())!;
        expect(menuButton.x - border, "the menu button starts inside the touch zone").toBeLessThan(leftZone.end);
        await touchPage.touchscreen.tap(menuButton.x + 2, menuButton.y + menuButton.height / 2);
        await expect(drawer).toBeHidden();

        await openLauncherAction(touchPage, "Files");
        const panel = touchPage.locator("#filesPanel");
        await expect(rightHandle(touchPage)).toBeVisible();
        const rightZone = await spanFrom(rightHandle(touchPage), (await panel.boundingBox())!.x);
        expect(rightZone.start).toBeLessThanOrEqual(-10);
        expect(rightZone.end).toBeLessThanOrEqual(6);

        // A tap just inside the first tree row reaches the row.
        const row = touchPage.locator("#filesTree .fileTreeDirectory").first();
        const rowBox = (await row.locator("svg").first().boundingBox())!;
        expect(rowBox.x - (await panel.boundingBox())!.x).toBeGreaterThanOrEqual(rightZone.end);
        await touchPage.touchscreen.tap(rowBox.x + 2, rowBox.y + rowBox.height / 2);
        await expect(touchPage.locator("#filesTree .fileTreeDirectory").first()).toHaveAttribute("aria-expanded", "true");
      } finally {
        await context.close();
      }
    });

    test("can be driven from the keyboard", async ({ page }) => {
      await page.locator("#sessionButton").click();
      const drawer = page.locator("#sessionDrawer");
      const handle = leftHandle(page);
      const before = await width(drawer);

      await handle.focus();
      await page.keyboard.press("ArrowRight");
      await expect(handle).toHaveAttribute("data-resize-state", "focus");
      await expect.poll(() => width(drawer)).toBe(before + 16);
      await page.keyboard.press("Shift+ArrowLeft");
      await expect.poll(() => width(drawer)).toBe(before - 48);
      await expect(handle).toHaveAttribute("aria-valuenow", String(before - 48));

      await page.keyboard.press("Enter");
      await expect(drawer).toHaveClass(/appSidePanel--maximized/);
      await expect(handle).toHaveAttribute("aria-valuetext", "Maximized");
      await page.keyboard.press("Enter");
      await expect(drawer).not.toHaveClass(/appSidePanel--maximized/);
      await expect.poll(() => width(drawer)).toBe(before - 48);
    });

    test("the Files tree divider is the same handle and stays clear of the panel edge", async ({ page }) => {
      await openLauncherAction(page, "Files");
      const panel = page.locator("#filesPanel");
      const divider = page.locator("#filesTreeResize");
      await expect(divider).toHaveClass(/resizeHandle/);

      const box = (await divider.boundingBox())!;
      await page.mouse.move(box.x + 2, box.y + 60);
      await page.mouse.move(box.x + 2, box.y + 62);
      await expect(divider).toHaveAttribute("data-resize-state", "hover");
      await page.mouse.down();
      await page.mouse.move(box.x + 42, box.y + 70, { steps: 4 });
      await expect(divider).toHaveAttribute("data-resize-state", "drag");
      await expect(divider.locator(".resizeHandleReadout")).toHaveText(/^\d+px$/);
      await page.mouse.up();

      // Collapsed, the divider sits beside the panel's own handle. Its button must not end up underneath it.
      await page.locator("#filesTreeCollapse").click();
      await expect(panel).toHaveClass(/filesPanel--treeCollapsed/);
      const button = await spanFrom(page.locator("#filesTreeCollapse"), (await panel.boundingBox())!.x);
      const panelZone = await spanFrom(rightHandle(page), (await panel.boundingBox())!.x);
      expect(button.start).toBeGreaterThanOrEqual(panelZone.end);
      await page.locator("#filesTreeCollapse").click();
      await expect(panel).not.toHaveClass(/filesPanel--treeCollapsed/);

      await divider.focus();
      const tree = page.locator(".filesExplorer");
      const before = await width(tree);
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => width(tree)).toBe(before + 16);
    });
  });
});
