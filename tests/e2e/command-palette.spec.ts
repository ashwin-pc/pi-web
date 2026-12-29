import { expect, test, type Page } from "@playwright/test";

async function openApp(page: Page) {
  await page.goto("about:blank");
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", { data: { composer: { expanded: false } } });
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test.describe("command palette", () => {
  test("ctrl/cmd+k lists every action with its keys and returns focus on close", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.focus();
    await page.keyboard.press("Control+K");

    const palette = page.locator(".commandPalette");
    const field = palette.getByRole("combobox", { name: "Search actions and sessions" });
    await expect(palette).toBeVisible();
    await expect(field).toBeFocused();
    await expect(palette.locator(".commandPaletteGroup")).toContainText(["Composer", "Sessions", "Panels", "App"]);
    // Actions that cannot run now are listed last, apart from the rest.
    await expect(palette.locator(".commandPaletteGroup").last()).toHaveText("Not available right now");
    const stop = palette.getByRole("option", { name: /^Stop response/ });
    await expect(stop).toHaveAttribute("aria-disabled", "true");
    const newSession = palette.getByRole("option", { name: /^New session/ }).first();
    await expect(newSession).not.toHaveAttribute("aria-disabled", "true");
    await expect(newSession.locator("kbd").last()).toHaveText("O");
    // Sessions only appear once the user searches.
    await expect(palette.getByRole("option", { name: /Older mock session/ })).toHaveCount(0);

    const box = await palette.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);

    await page.keyboard.press("Control+K");
    await expect(palette).toBeHidden();
    await expect(prompt).toBeFocused();

    await page.keyboard.press("Control+K");
    await expect(palette).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    await expect(prompt).toBeFocused();
  });

  test("typing filters, arrows choose and Enter runs the action", async ({ page }) => {
    await page.locator("#prompt").focus();
    await page.keyboard.press("Control+K");
    const palette = page.locator(".commandPalette");

    await page.keyboard.type("git");
    const options = palette.getByRole("option");
    await expect(options.first()).toContainText("Git");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(page.locator('#filesPanel[data-files-lens="changes"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#filesPanel")).toBeHidden();

    await page.keyboard.press("Control+K");
    await page.keyboard.type("session");
    await expect(options.nth(1)).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(options.first()).toHaveAttribute("aria-selected", "false");
    await page.keyboard.press("ArrowUp");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");

    await page.locator(".commandPaletteInput").fill("nothing like this");
    await expect(palette.locator(".commandPaletteEmpty")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(palette).toBeVisible();
  });

  test("an unavailable action does not run", async ({ page }) => {
    await page.locator("#prompt").focus();
    await page.keyboard.press("Control+K");
    const palette = page.locator(".commandPalette");
    await page.keyboard.type("stop response");
    await expect(palette.getByRole("option").first()).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    await expect(palette).toBeVisible();
  });

  test("searching finds a session by name and opens it", async ({ page }) => {
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await page.locator("#prompt").focus();
    await page.keyboard.press("Control+K");
    const palette = page.locator(".commandPalette");

    await page.keyboard.type("older");
    const session = palette.getByRole("option", { name: /Older mock session/ });
    await expect(session).toBeVisible();
    await expect(session).toContainText("Go to session");
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  });

  test("a clicked action runs, and acts on the text that was selected", async ({ page }) => {
    const paragraph = page.locator(".message.assistant .body p").filter({ hasText: "Image attachment support" }).first();
    await paragraph.scrollIntoViewIfNeeded();
    await page.locator("#prompt").blur();
    await paragraph.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });

    await page.keyboard.press("Control+K");
    const palette = page.locator(".commandPalette");
    await page.locator(".commandPaletteInput").fill("comment on selection");
    await palette.getByRole("option", { name: /^Comment on selection/ }).click();
    await expect(palette).toBeHidden();
    await expect(page.locator(".quoteFootnote textarea")).toBeFocused();
  });

  test("shortcut help hands over to the palette, and the palette to shortcut help", async ({ page }) => {
    await page.locator("#prompt").focus();
    await page.keyboard.press("Control+/");
    const help = page.locator(".shortcutHelp");
    const palette = page.locator(".commandPalette");
    await help.getByRole("button", { name: /Search actions/ }).click();
    await expect(help).toBeHidden();
    await expect(palette).toBeVisible();

    await page.keyboard.press("Control+/");
    await expect(palette).toBeHidden();
    await expect(help).toBeVisible();
    await page.keyboard.press("Control+K");
    await expect(help).toBeHidden();
    await expect(palette).toBeVisible();
  });

  test("reached by taps alone: drawer, shortcut help, search, then an action that brings the composer forward", async ({ page }) => {
    await page.locator("#prompt").blur();
    await page.locator("#sessionButton").click();
    const drawer = page.locator("#sessionDrawer");
    await expect(drawer).toBeVisible();
    await drawer.getByRole("button", { name: "Keyboard shortcuts", exact: true }).click();
    await page.locator(".shortcutHelp").getByRole("button", { name: /Search actions/ }).click();
    const palette = page.locator(".commandPalette");
    await expect(palette).toBeVisible();

    await page.locator(".commandPaletteInput").fill("focus composer");
    await palette.getByRole("option", { name: /^Focus composer/ }).click();
    await expect(palette).toBeHidden();
    await expect(page.locator("#prompt")).toBeFocused();
    // Where the drawer covers the conversation, it must get out of the composer's way.
    if (await page.evaluate(() => window.matchMedia("(max-width: 1024px)").matches)) {
      await expect(drawer).toBeHidden();
      const reachable = await page.locator("#prompt").evaluate((prompt) => {
        const box = prompt.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return top === prompt || prompt.contains(top);
      });
      expect(reachable).toBe(true);
    }
  });

  test("the launcher offers the search, and pressing and holding the launcher opens it directly", async ({ page }) => {
    await page.locator("#prompt").blur();
    const toggle = page.locator(".actionLauncherToggle");
    const palette = page.locator(".commandPalette");

    await toggle.click();
    await page.locator(".actionLauncherItem", { hasText: "Search actions" }).click();
    await expect(palette).toBeVisible();
    await palette.getByRole("button", { name: "Close search" }).click();
    await expect(palette).toBeHidden();

    const hold = async (ms: number, slideAway = false) => {
      const box = (await toggle.boundingBox())!;
      const point = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, bubbles: true, button: 0, pointerId: 7, pointerType: "touch", isPrimary: true };
      await toggle.dispatchEvent("pointerdown", point);
      await page.waitForTimeout(ms);
      if (slideAway) await toggle.dispatchEvent("pointermove", { ...point, clientX: point.clientX - 120 });
      await toggle.dispatchEvent("pointerup", point);
      await toggle.dispatchEvent("click", { bubbles: true, detail: 1 });
    };

    // A completed hold opens the search and not the menu.
    await hold(650);
    await expect(palette).toBeVisible();
    await expect(page.locator(".actionLauncher")).not.toHaveClass(/open/);
    await palette.getByRole("button", { name: "Close search" }).click();

    // Sliding off the launcher cancels the hold; the tap then behaves as a tap.
    await hold(650, true);
    await expect(palette).toBeHidden();
    await expect(page.locator(".actionLauncher")).toHaveClass(/open/);
  });
});
