import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

const chrome = ["#statusBar", "#promptForm", "#sessionBar"];

async function openApp(page: Page) {
  await page.goto("about:blank");
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", { data: { composer: { expanded: false } } });
  await seedSessionUiState(page, { pinnedSessions: [{ id: "mock-current" }, { id: "mock-older" }] });
  await page.goto("/?sessionId=mock-current");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await expect(page.locator(".sessionBarTab.pinned")).toHaveCount(2);
}

/** Single keys only run while the user is not typing. */
async function leaveComposer(page: Page) {
  await page.locator("#prompt").blur();
}

async function expectZen(page: Page, on: boolean) {
  await expect(page.locator("body")).toHaveClass(on ? /(^|\s)zenMode(\s|$)/ : /^(?!.*\bzenMode\b)/);
  for (const selector of chrome) {
    if (on) await expect(page.locator(selector)).toBeHidden();
    else await expect(page.locator(selector)).toBeVisible();
  }
  const leave = page.getByRole("button", { name: "Leave zen mode", exact: true });
  if (on) await expect(leave).toBeVisible();
  else await expect(leave).toBeHidden();
  await expect(page.locator("#messages")).toBeVisible();
}

/** Two fingers on the transcript, `from` pixels apart, brought to each of `spreads` in turn. */
async function pinch(page: Page, cdp: CDPSession, from: number, spreads: number[], release = true) {
  const box = (await page.locator("#messages").boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + Math.min(160, box.height / 2);
  const points = (spread: number) => [{ x: x - spread / 2, y, id: 1 }, { x: x + spread / 2, y, id: 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(from) });
  for (const spread of spreads) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(spread) });
    await page.waitForTimeout(20);
  }
  if (release) await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

const pinchIn = (page: Page, cdp: CDPSession) => pinch(page, cdp, 140, [125, 110, 95, 80, 65, 50]);

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test.describe("zen mode", () => {
  test("the header control leaves only the transcript, and the control that takes its corner brings everything back", async ({ page }) => {
    const enter = page.getByRole("button", { name: "Zen mode", exact: true });
    await expect(enter).toHaveAttribute("title", "Zen mode (Z)");
    const corner = (await enter.boundingBox())!;
    await enter.click();
    await expectZen(page, true);
    // The click leaves no button focused, so the reading keys read: Space does not press the way out.
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    await expectZen(page, true);

    const leave = page.getByRole("button", { name: "Leave zen mode", exact: true });
    await expect(leave).toHaveAttribute("title", "Leave zen mode (Esc)");
    // It says how to leave for a moment, then shrinks to the icon alone.
    await expect(leave).toHaveClass(/announcing/);
    await expect(leave.locator(".zenExitHint")).toHaveText(/^Zen mode(Esc|Tap or pinch in )to leave$/);
    // The way in was a click in this corner, so nothing is added elsewhere.
    await expect(page.locator(".zenNotice")).not.toHaveClass(/on/);
    await expect(leave).not.toHaveClass(/announcing/, { timeout: 8000 });
    await page.mouse.move(0, 200);
    await expect.poll(async () => (await leave.boundingBox())!.width).toBe(24);
    // Keyboard focus keeps to the icon, so the words never sit on the transcript for long.
    await leave.focus();
    await page.waitForTimeout(350);
    expect((await leave.boundingBox())!.width).toBe(24);
    const box = (await leave.boundingBox())!;
    expect(Math.abs(box.x + box.width - (corner.x + corner.width))).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y - corner.y)).toBeLessThanOrEqual(1);

    // The transcript has the whole height, and nothing scrolls sideways.
    const viewport = page.viewportSize()!;
    const messages = (await page.locator("#messages").boundingBox())!;
    expect(messages.y + messages.height).toBeGreaterThanOrEqual(viewport.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await leave.click();
    await expectZen(page, false);
    await expect(enter).toHaveAttribute("aria-pressed", "false");

    // From the keyboard, focus follows the control: Enter on the header button, then Enter again on the one in its place.
    await page.locator("#sessionButton").focus();
    await page.keyboard.press("Shift+Tab");
    await enter.focus();
    await page.keyboard.press("Enter");
    await expectZen(page, true);
    await expect(leave).toBeFocused();
    await page.keyboard.press("Enter");
    await expectZen(page, false);
    await expect(enter).toBeFocused();
  });

  test("Z turns it on and off, Esc leaves, and neither key acts while typing", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.focus();
    await page.keyboard.type("z");
    await expect(prompt).toHaveValue("z");
    await expectZen(page, false);
    await prompt.fill("");

    await leaveComposer(page);
    await page.keyboard.press("z");
    await expectZen(page, true);
    await page.keyboard.press("z");
    await expectZen(page, false);
    await page.keyboard.press("z");
    await expectZen(page, true);
    await page.keyboard.press("Escape");
    await expectZen(page, false);
  });

  test("a user who is looking for the way out is shown it again", async ({ page }) => {
    // Zen mode's own buttons were used a moment ago and one still has keyboard focus.
    await page.getByRole("button", { name: "Zen mode", exact: true }).click();
    await page.getByRole("button", { name: "Leave zen mode", exact: true }).click();
    await expectZen(page, false);
    await leaveComposer(page);
    await page.mouse.move(100, 300);
    // An accidental Z: the control names the mode and the key that undoes it.
    await page.keyboard.press("z");
    const entered = Date.now();
    await expectZen(page, true);
    const leave = page.locator("#zenExitButton");
    await expect(leave).toHaveClass(/announcing/);
    await expect(leave.locator(".zenExitHintName")).toHaveText("Zen mode");
    // From the keyboard the eye is at the bottom, where the composer was: the same words appear there, clear of the edge.
    const touchFirst = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
    const notice = page.locator(".zenNotice");
    if (!touchFirst) {
      await expect(notice).toHaveClass(/on/);
      await expect(notice).toHaveText("Zen modeEscto leave");
      const box = (await notice.boundingBox())!;
      const viewport = page.viewportSize()!;
      expect(box.y).toBeGreaterThan(viewport.height * 0.6);
      expect(box.y + box.height).toBeLessThan(viewport.height - 40);
      expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(2);
    }
    // Typing on does not cut the explanation short: it gets its full four seconds.
    await page.keyboard.type("ebra", { delay: 60 });
    await expect(leave).not.toHaveClass(/announcing/, { timeout: 8000 });
    expect(Date.now() - entered).toBeGreaterThanOrEqual(3900);
    await expect(notice).not.toHaveClass(/on/);

    // Reading keys and keys that do something are not a sign of being lost.
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Control+c");
    await expect(leave).not.toHaveClass(/announcing/);

    // Typing that nothing receives is.
    await page.keyboard.press("e");
    await expect(leave).toHaveClass(/announcing/);
    if (!touchFirst) await expect(notice).toHaveClass(/on/);
    await expect(leave).not.toHaveClass(/announcing/, { timeout: 8000 });

    // So is a mouse at the top edge, where the header was.
    await page.mouse.move(120, 300);
    await expect(leave).not.toHaveClass(/announcing/);
    await page.mouse.move(120, (await page.locator("#messages").boundingBox())!.y + 12);
    await expect(leave).toHaveClass(/announcing/);
    await expect(notice).not.toHaveClass(/on/);

    await page.keyboard.press("z");
    await expectZen(page, false);
  });

  test("Esc closes a panel that was opened over the transcript before it leaves zen mode", async ({ page }) => {
    await leaveComposer(page);
    await page.keyboard.press("z");
    await expectZen(page, true);

    await page.keyboard.press("g");
    await expect(page.locator("#gitPanel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#gitPanel")).toBeHidden();
    await expectZen(page, true);

    // Preferences and the conversation tree close themselves before the shortcut handler sees the key.
    await page.keyboard.press("Control+K");
    await page.keyboard.type("Preferences");
    await page.keyboard.press("Enter");
    await expect(page.locator("#settingsPanel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#settingsPanel")).toBeHidden();
    await expectZen(page, true);

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("t");
    await expect(page.locator(".conversationTreePanel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".conversationTreePanel")).toBeHidden();
    await expectZen(page, true);

    // So does the toolbar of a text selection, which Esc clears.
    await page.locator("#messages .message.assistant .body p").first().evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await expect.poll(() => page.evaluate(() => getSelection()!.toString().length)).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await expectZen(page, true);
    await page.evaluate(() => getSelection()!.removeAllRanges());

    await page.keyboard.press("Escape");
    await expectZen(page, false);
  });

  test("the action search turns it on while typing, and leaving returns the caret to the composer", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.focus();
    await page.keyboard.press("Control+K");
    await page.keyboard.type("zen");
    const option = page.locator(".commandPalette").getByRole("option").first();
    await expect(option).toContainText("Zen mode");
    await expect(option.locator("kbd").last()).toHaveText("Z");
    await page.keyboard.press("Enter");
    await expectZen(page, true);

    await page.keyboard.press("Escape");
    await expectZen(page, false);
    // A touch screen would raise its keyboard, so the caret is only returned where there is a real one.
    if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) return;
    await expect(prompt).toBeFocused();
  });

  test("anything that needs the composer or the session title leaves zen mode, however it was started", async ({ page }) => {
    const prompt = page.locator("#prompt");
    const enterZen = async () => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press("z");
      await expectZen(page, true);
    };

    // Keys.
    await enterZen();
    await page.keyboard.press(".");
    await expectZen(page, false);
    await expect(prompt).toBeFocused();

    await enterZen();
    await page.keyboard.press("Control+Shift+M");
    await expectZen(page, false);
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();
    await page.keyboard.press("Escape");

    await enterZen();
    await page.keyboard.press("Control+Shift+E");
    await expectZen(page, false);
    await expect(page.locator("#promptForm")).toHaveClass(/expanded/);
    await page.keyboard.press("Control+Shift+E");

    await enterZen();
    await page.keyboard.press("F2");
    await expectZen(page, false);
    await expect(page.locator(".statusTitleInput")).toBeFocused();
    await page.keyboard.press("Escape");

    // A button in the transcript: Edit loads the message into the composer, which must be there to receive it.
    await enterZen();
    const user = page.locator(".message.user", { hasText: "Can you add image attachments?" }).first();
    if ((page.viewportSize()?.width ?? 0) <= 700) {
      await user.scrollIntoViewIfNeeded();
      const box = (await user.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(650);
      await page.mouse.up();
      await page.locator(".messageActionMenu").getByRole("menuitem", { name: "Edit", exact: true }).click();
    } else {
      await user.hover();
      await user.getByRole("button", { name: "Edit message from here" }).click();
    }
    await expectZen(page, false);
    await expect(prompt).toBeVisible();
    await expect(prompt).toHaveValue("Can you add image attachments?");
    await expect(page.locator(".message.system", { hasText: "Loaded an earlier prompt" })).toBeVisible();
  });

  test("it stays on across a reload and another session, and an empty session ends it", async ({ page }) => {
    await leaveComposer(page);
    await page.keyboard.press("z");
    await expectZen(page, true);

    await page.reload();
    await expect(page.locator("#connectionStatus")).toBeHidden();
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expectZen(page, true);

    await leaveComposer(page);
    await page.keyboard.press("]");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await expect(page.locator("#messages .message").first()).toBeVisible();
    await expectZen(page, true);

    await page.keyboard.press("Control+Shift+O");
    await expect(page.locator("#emptyCwdChooser")).toBeVisible();
    await expectZen(page, false);
    // There is nothing to read in an empty session, so there is no way in either.
    await expect(page.getByRole("button", { name: "Zen mode", exact: true })).toBeHidden();
    await leaveComposer(page);
    await page.keyboard.press("z");
    await expectZen(page, false);
    await page.reload();
    await expect(page.locator("#connectionStatus")).toBeHidden();
    await expect(page.locator("#statusBar")).toBeVisible();
  });

  test("the overview keeps its own controls and returns to zen mode", async ({ page }) => {
    await leaveComposer(page);
    await page.keyboard.press("z");
    await expectZen(page, true);

    await page.keyboard.press("o");
    await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
    await expect(page.locator("#statusBar")).toBeVisible();
    await expect(page.getByRole("button", { name: "Leave zen mode", exact: true })).toBeHidden();
    await expect(page.getByRole("button", { name: "Zen mode", exact: true })).toBeHidden();

    await page.keyboard.press("Escape");
    await expect(page.getByRole("region", { name: "Session overview", exact: true })).toHaveCount(0);
    await expectZen(page, true);
  });

  test("the reader keeps their place: the same line mid-transcript, the latest message at the end", async ({ page }) => {
    const messages = page.locator("#messages");
    await expect.poll(() => messages.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(400);
    await leaveComposer(page);

    // Mid-transcript: the line under the reader's eyes does not move.
    await messages.evaluate((element) => { element.scrollTop = Math.round((element.scrollHeight - element.clientHeight) / 2); });
    const markLine = () => messages.evaluate((element) => {
      const top = element.getBoundingClientRect().top + 60;
      const line = Array.from(element.querySelectorAll<HTMLElement>("p, li, h1, h2, h3, pre")).find((node) => node.getBoundingClientRect().top >= top)!;
      line.dataset.zenProbe = "1";
      return line.getBoundingClientRect().top;
    });
    const lineTop = () => page.locator("[data-zen-probe]").evaluate((element) => element.getBoundingClientRect().top);
    const before = await markLine();
    await page.keyboard.press("z");
    await expectZen(page, true);
    expect(Math.abs(await lineTop() - before)).toBeLessThanOrEqual(1);
    await page.keyboard.press("z");
    await expectZen(page, false);
    expect(Math.abs(await lineTop() - before)).toBeLessThanOrEqual(1);

    // At the end: the latest message stays in view both ways, with no "jump to latest".
    const fromEnd = () => messages.evaluate((element) => Math.round(element.scrollHeight - element.scrollTop - element.clientHeight));
    await messages.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(page.locator(".jumpToLatestButton")).toBeHidden();
    await page.keyboard.press("z");
    await expectZen(page, true);
    expect(await fromEnd()).toBeLessThanOrEqual(1);
    await page.keyboard.press("z");
    await expectZen(page, false);
    expect(await fromEnd()).toBeLessThanOrEqual(1);
    await expect(page.locator(".jumpToLatestButton")).toBeHidden();

    // Scrolled away in zen mode, "jump to latest" sits just above the bottom edge.
    await page.keyboard.press("z");
    await messages.evaluate((element) => { element.scrollTop = 0; });
    const jump = page.locator(".jumpToLatestButton");
    await expect(jump).toBeVisible();
    const box = (await jump.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(box.y).toBeGreaterThan(viewport.height / 2);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  });

  test("a docked sessions drawer is put away and comes back", async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) < 1025, "Panels dock beside the conversation only at pane width.");
    await page.keyboard.press("Control+B");
    await expect(page.locator("#sessionDrawer")).toBeVisible();

    await page.getByRole("button", { name: "Zen mode", exact: true }).click();
    await expectZen(page, true);
    await expect(page.locator("#sessionDrawer")).toBeHidden();
    const messages = (await page.locator("#messages").boundingBox())!;
    expect(messages.x).toBeLessThanOrEqual(1);

    await page.getByRole("button", { name: "Leave zen mode", exact: true }).click();
    await expectZen(page, false);
    await expect(page.locator("#sessionDrawer")).toBeVisible();
  });

  test("the reader keeps their place when a docked panel changes the transcript's width", async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) < 1025, "Panels dock beside the conversation only at pane width.");
    await page.keyboard.press("Control+B");
    await expect(page.locator("#sessionDrawer")).toBeVisible();
    const messages = page.locator("#messages");
    // Chromium would hold the view still by itself (scroll anchoring); Safari does not, so do without it here.
    await messages.evaluate((element) => { element.style.overflowAnchor = "none"; });
    // A long paragraph near the start, which takes fewer lines once the drawer is gone and the transcript is wider.
    await messages.locator(".message.assistant .body").first().evaluate((body) => {
      const paragraph = document.createElement("p");
      paragraph.textContent = "The transcript rewraps when its width changes. ".repeat(60);
      body.prepend(paragraph);
    });
    const height = () => messages.evaluate((element) => element.scrollHeight);
    const narrow = await height();

    await messages.evaluate((element) => { element.scrollTop = Math.round((element.scrollHeight - element.clientHeight) / 2); });
    const markTopBlock = () => messages.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      const block = Array.from(element.querySelectorAll<HTMLElement>(".message .body > *")).find((node) => node.getBoundingClientRect().bottom > top + 1)!;
      block.dataset.zenProbe = "1";
      return block.getBoundingClientRect().top;
    });
    const blockTop = () => page.locator("[data-zen-probe]").evaluate((element) => element.getBoundingClientRect().top);
    const before = await markTopBlock();

    await page.getByRole("button", { name: "Zen mode", exact: true }).click();
    await expectZen(page, true);
    // The transcript really did rewrap, and the block at the top of the view did not move.
    expect(await height()).toBeLessThan(narrow - 100);
    expect(Math.abs(await blockTop() - before)).toBeLessThanOrEqual(1);

    await page.getByRole("button", { name: "Leave zen mode", exact: true }).click();
    await expectZen(page, false);
    await expect(page.locator("#sessionDrawer")).toBeVisible();
    expect(await height()).toBeGreaterThan(narrow - 60);
    expect(Math.abs(await blockTop() - before)).toBeLessThanOrEqual(1);

    // Inside the long paragraph itself, which starts above the view: the text at the top edge stays there,
    // although the paragraph's own height changes. The share of it that has scrolled past is what is kept.
    await messages.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      const box = element.querySelector(".message.assistant .body > p")!.getBoundingClientRect();
      element.scrollTop += box.top - top + box.height * 0.6;
    });
    // Measured at the same height on screen throughout: the top edge of the view as it is now, with the header showing.
    const edge = await messages.evaluate((element) => element.getBoundingClientRect().top);
    const pastTopEdge = () => messages.evaluate((element, y) => {
      const box = element.querySelector(".message.assistant .body > p")!.getBoundingClientRect();
      return { share: (y - box.top) / box.height, height: box.height };
    }, edge);
    const inside = await pastTopEdge();
    expect(inside.share).toBeGreaterThan(0.5);
    await page.getByRole("button", { name: "Zen mode", exact: true }).click();
    await expectZen(page, true);
    const wide = await pastTopEdge();
    expect(wide.height).toBeLessThan(inside.height - 40);
    expect(Math.abs(wide.share - inside.share)).toBeLessThan(0.02);
    await page.getByRole("button", { name: "Leave zen mode", exact: true }).click();
    await expectZen(page, false);
    expect(Math.abs((await pastTopEdge()).share - inside.share)).toBeLessThan(0.02);

    // Following the latest message, it is still in view after the panel has come back.
    const fromEnd = () => messages.evaluate((element) => Math.round(element.scrollHeight - element.scrollTop - element.clientHeight));
    await messages.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await page.getByRole("button", { name: "Zen mode", exact: true }).click();
    await expectZen(page, true);
    expect(await fromEnd()).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "Leave zen mode", exact: true }).click();
    await expectZen(page, false);
    expect(await fromEnd()).toBeLessThanOrEqual(1);
  });

  test("pinching in steps back one level: out of zen mode, then to the overview", async ({ page, context }) => {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    await leaveComposer(page);
    await page.keyboard.press("z");
    await expectZen(page, true);

    // Part of the way, the leave control lights up to show the pinch is being followed; letting go changes nothing.
    const leave = page.locator("#zenExitButton");
    await pinch(page, cdp, 140, [136, 130, 124], false);
    await expect(leave).toHaveClass(/pinching/);
    const progress = Number(await leave.evaluate((element) => element.style.getPropertyValue("--zen-pinch")));
    expect(progress).toBeGreaterThan(0.3);
    expect(progress).toBeLessThan(1);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(leave).not.toHaveClass(/pinching/);
    await expectZen(page, true);

    await pinchIn(page, cdp);
    await expectZen(page, false);
    await expect(leave).not.toHaveClass(/pinching/);
    await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);

    await pinchIn(page, cdp);
    await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
    await cdp.detach();
  });

  test("a connection problem brings the header back for as long as it lasts", async ({ page }) => {
    await leaveComposer(page);
    await page.keyboard.press("z");
    await expectZen(page, true);

    const setBadge = (visible: boolean) => page.evaluate((visible) => {
      const badge = document.querySelector<HTMLElement>("#connectionStatus")!;
      badge.className = visible ? "connectionStatus offline" : "connectionStatus";
      badge.textContent = visible ? "Live updates unavailable" : "";
      badge.hidden = !visible;
    }, visible);
    await setBadge(true);
    await expect(page.locator("#statusBar")).toBeVisible();
    await expect(page.locator("#connectionStatus")).toBeVisible();
    // Still zen mode: one way out, in the transcript's corner, and no composer.
    await expect(page.getByRole("button", { name: "Leave zen mode", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Zen mode", exact: true })).toBeHidden();
    await expect(page.locator("#promptForm")).toBeHidden();

    await setBadge(false);
    await expectZen(page, true);
  });

  test("shortcut help lists both keys in one row", async ({ page }) => {
    await leaveComposer(page);
    await page.keyboard.press("?");
    const row = page.locator(".shortcutHelp .shortcutHelpRow").filter({ hasText: "Zen mode" });
    await expect(row).toBeVisible();
    await expect(row.locator("kbd")).toHaveText(["Z", "Esc"]);
    await expect(row).toContainText("to leave");
  });
});
