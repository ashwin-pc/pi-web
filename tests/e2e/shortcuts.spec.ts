import { openAllLaneOverview } from "./helpers/sessionOverview.js";
import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

async function openShortcutTestApp(page: Page, pinnedSessions: Array<{ id: string }> = []) {
  await page.goto("about:blank");
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", { data: { composer: { expanded: false } } });
  if (pinnedSessions.length > 0) {
    await seedSessionUiState(page, { pinnedSessions });
  }
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
}

async function seedPinnedSessions(page: Page) {
  await openShortcutTestApp(page, [{ id: "mock-current" }, { id: "mock-older" }]);
  await expect(page.locator(".sessionBarTab.laned")).toHaveCount(2);
}

async function trackNextKeyDefault(page: Page) {
  await page.evaluate(() => {
    const target = window as Window & { shortcutDefaultPrevented?: boolean };
    target.shortcutDefaultPrevented = false;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.key.startsWith("Arrow")) return;
      target.shortcutDefaultPrevented = event.defaultPrevented;
      window.removeEventListener("keydown", onKeyDown);
    };
    window.addEventListener("keydown", onKeyDown);
  });
}

test.beforeEach(async ({ page }) => {
  await openShortcutTestApp(page);
});

test.describe("keyboard shortcuts", () => {
  test("ctrl/cmd+b toggles the session drawer", async ({ page }) => {
    await expect(page.locator("#sessionDrawer")).toBeHidden();

    await page.keyboard.press("Control+B");
    await expect(page.locator("#sessionDrawer")).toBeVisible();

    await page.keyboard.press("Control+B");
    await expect(page.locator("#sessionDrawer")).toBeHidden();
  });

  test("ctrl/cmd+/ shows and hides keyboard shortcut help", async ({ page }) => {
    await page.locator("#prompt").focus();

    await page.keyboard.press("Control+/");

    const dialog = page.locator(".shortcutHelp");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("Keyboard shortcuts");
    await expect(dialog.getByRole("heading", { level: 3 })).toHaveText(["Composer", "Comments", "Sessions", "Panels", "App"]);
    // Recording keys belong to a dictation extension; without one, none are listed.
    await expect(dialog.locator(".shortcutHelpRow")).toHaveCount(27);
    await expect(dialog).not.toContainText("Cancel recording");
    await expect(dialog).toContainText("Comment on selection");
    await expect(dialog).toContainText("Keep in or remove from window");
    // No window is special, so none has a key of its own.
    await expect(dialog).not.toContainText("Park session");
    await expect(dialog).not.toContainText("Bookmark session");
    await expect(dialog.locator(".shortcutHelpRow").filter({ hasText: "Focus composer" }).locator("kbd").last()).toHaveText(".");
    await expect(dialog).toContainText("Change folder of a new session");
    const previous = dialog.locator(".shortcutHelpRow").filter({ hasText: "Previous session in lane" });
    const next = dialog.locator(".shortcutHelpRow").filter({ hasText: "Next session in lane" });
    // Every key that runs an action is listed on its one row.
    await expect(previous.locator(".shortcutKeys").first().locator("kbd").last()).toHaveText("←");
    await expect(previous.locator(".shortcutKeys").last().locator("kbd")).toHaveText(["["]);
    await expect(next.locator(".shortcutKeys").first().locator("kbd").last()).toHaveText("→");
    await expect(next.locator(".shortcutKeys").last().locator("kbd")).toHaveText(["]"]);
    await expect(dialog.locator(".shortcutHelpRow").filter({ hasText: "Stop response" })).toContainText("in composer");

    await page.keyboard.press("Control+/");
    await expect(dialog).toBeHidden();
  });

  test("shortcut help filters by action or key and fits the viewport", async ({ page }) => {
    await page.locator("#prompt").focus();
    await page.keyboard.press("Control+/");
    const dialog = page.locator(".shortcutHelp");
    const filter = dialog.getByRole("searchbox", { name: "Filter shortcuts" });
    await expect(filter).toBeFocused();

    await page.keyboard.type("comment");
    await expect(dialog.locator(".shortcutHelpRow:visible")).toHaveText([/^Comment on selection/, /^Save open comment/]);
    await expect(dialog.getByRole("heading", { level: 3 }).filter({ visible: true })).toHaveText(["Comments"]);

    await filter.fill("F2");
    await expect(dialog.locator(".shortcutHelpRow:visible")).toHaveText([/^Rename session/]);
    await filter.fill("no such shortcut");
    await expect(dialog.locator(".shortcutHelpRow:visible")).toHaveCount(0);
    await expect(dialog.locator(".shortcutHelpEmpty")).toBeVisible();

    await filter.fill("");
    await expect(dialog.locator(".shortcutHelpRow:visible")).toHaveCount(27);
    const overflow = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const clipped = Array.from(element.querySelectorAll<HTMLElement>("header > *, footer > *, .shortcutHelpKeys"))
        .filter((child) => child.getBoundingClientRect().right > rect.right + 0.5 || child.getBoundingClientRect().left < rect.left - 0.5).length;
      return { inside: rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight, clipped };
    });
    expect(overflow).toEqual({ inside: true, clipped: 0 });
  });

  test("question mark opens shortcut help only while not typing", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.focus();
    await page.keyboard.press("?");
    await expect(prompt).toHaveValue("?");
    await expect(page.locator(".shortcutHelp")).toBeHidden();

    await page.locator("#statusTitle").focus();
    await page.keyboard.press("?");
    await expect(page.locator(".shortcutHelp")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".shortcutHelp")).toBeHidden();
  });

  test("single-key shortcuts can be turned off and stay off after a reload", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await page.locator("#statusTitle").focus();
    await page.keyboard.press("Control+/");
    const dialog = page.locator(".shortcutHelp");
    await dialog.getByLabel("Single-key shortcuts").uncheck();
    await expect(dialog.locator(".shortcutHelpRow").filter({ hasText: "Focus composer" })).toHaveCSS("opacity", "0.4");
    await expect(dialog.locator(".shortcutHelpRow").filter({ hasText: "Send prompt" })).toHaveCSS("opacity", "1");
    await page.keyboard.press("Control+/");

    await page.reload();
    await expect(page.locator("#connectionStatus")).toBeHidden();
    await prompt.blur();
    await page.locator("#statusTitle").focus();
    await page.keyboard.press(".");
    await page.keyboard.press("g");
    await expect(prompt).not.toBeFocused();
    await expect(page.locator("#filesPanel")).toBeHidden();
    // Shortcuts with a modifier are unaffected.
    await page.keyboard.press("Control+B");
    await expect(page.locator("#sessionDrawer")).toBeVisible();
    await page.keyboard.press("Control+B");

    await page.keyboard.press("Control+/");
    await expect(dialog.getByLabel("Single-key shortcuts")).not.toBeChecked();
    await dialog.getByLabel("Single-key shortcuts").check();
    await page.keyboard.press("Control+/");
    await page.locator("#statusTitle").focus();
    await page.keyboard.press(".");
    await expect(prompt).toBeFocused();
  });

  test("ctrl/cmd+shift+arrows cycle pinned sessions with guards and wraparound", async ({ page }) => {
    await seedPinnedSessions(page);
    const prompt = page.locator("#prompt");

    await prompt.focus();
    await trackNextKeyDefault(page);
    await page.keyboard.press("Control+Shift+ArrowRight");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    expect(await page.evaluate(() => (window as Window & { shortcutDefaultPrevented?: boolean }).shortcutDefaultPrevented)).toBe(false);

    await page.keyboard.press("Control+/");
    await expect(page.locator(".shortcutHelp")).toBeVisible();
    await page.keyboard.press("Control+Shift+ArrowRight");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(page.locator(".shortcutHelp")).toBeVisible();
    await page.keyboard.press("Control+/");
    await expect(page.locator(".shortcutHelp")).toBeHidden();
    await expect(prompt).toBeFocused();

    const cyclePinned = async (key: "ArrowLeft" | "ArrowRight") => {
      const previousSessionId = new URL(page.url()).searchParams.get("sessionId");
      await page.locator("#statusTitle").dispatchEvent("keydown", {
        key,
        code: key,
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        shiftKey: true,
      });
      // The URL records navigation intent synchronously, not hydration completion.
      // Observe the selected target before checking the optimistic title below.
      await expect.poll(() => new URL(page.url()).searchParams.get("sessionId")).not.toBe(previousSessionId);
    };

    await trackNextKeyDefault(page);
    await cyclePinned("ArrowRight");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    expect(await page.evaluate(() => (window as Window & { shortcutDefaultPrevented?: boolean }).shortcutDefaultPrevented)).toBe(true);

    await cyclePinned("ArrowRight");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");

    await cyclePinned("ArrowLeft");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await cyclePinned("ArrowLeft");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");

    await page.keyboard.press("Control+Shift+O");
    await expect(page.locator("#statusTitle")).toHaveText("New session");
    await cyclePinned("ArrowRight");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");

    await page.keyboard.press("Control+Shift+O");
    await expect(page.locator("#statusTitle")).toHaveText("New session");
    await cyclePinned("ArrowLeft");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  });

  test("ctrl/cmd+shift+arrows cycle sessions in the focused lane", async ({ page }) => {
    await page.goto("about:blank");
    await page.request.post("/api/mock/reset");
    await seedSessionUiState(page, { lanes: [
      { sessionId: "mock-current", lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-older", lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" },
    ] });
    await page.goto("/");
    await openAllLaneOverview(page);
    await page.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    await expect(page.locator("#statusTitle")).toBeHidden();
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerItem').click();

    await page.keyboard.press("Control+Shift+ArrowRight");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  });

  test("ctrl/cmd+shift+p keeps the current session in the window in front, or removes it", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await expect(page.locator(".sessionBarTab.temporary")).toContainText("Current mock session");
    await prompt.focus();

    await page.keyboard.press("Control+Shift+P");
    await expect(page.locator(".sessionBarTab.laned")).toContainText("Current mock session");

    await page.keyboard.press("Control+Shift+P");
    await expect(page.locator(".sessionBarTab.temporary")).toContainText("Current mock session");
  });

  test("no key moves the current session to a particular window", async ({ page }) => {
    // Ctrl/Cmd+Shift+K used to park and Ctrl/Cmd+Shift+B to bookmark. Parked and Bookmarks are ordinary windows now.
    const lanes = async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.lanes;
    const before = await lanes();
    await page.locator("#prompt").focus();
    await page.keyboard.press("Control+Shift+K");
    await page.keyboard.press("Control+Shift+B");
    await page.keyboard.press("Control+Shift+P");
    await expect(page.locator(".sessionBarTab.laned")).toContainText("Current mock session");
    await expect(page.locator(".sessionNoteEditorBackdrop")).toHaveCount(0);
    // The write follows the tab bar, so wait for it before comparing.
    await expect.poll(async () => (await lanes()).find((entry: { sessionId: string }) => entry.sessionId === "mock-current")?.lane).toBe("pinned");
    expect((await lanes()).filter((entry: { sessionId: string }) => entry.sessionId !== "mock-current")).toEqual(before);
  });

  test("ctrl/cmd+shift+o opens a new session", async ({ page }) => {
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await page.locator("#prompt").focus();

    await page.keyboard.press("Control+Shift+O");

    await expect(page.locator("#statusTitle")).toHaveText("New session");
  });

  test("period focuses the composer without replacing normal input", async ({ page }) => {
    const prompt = page.locator("#prompt");
    const statusTitle = page.locator("#statusTitle");
    await statusTitle.focus();

    await page.keyboard.press("Control+/");
    await expect(page.locator(".shortcutHelp")).toBeVisible();
    await page.keyboard.press(".");
    await expect(page.locator(".shortcutHelp")).toBeVisible();
    await expect(prompt).not.toBeFocused();
    await page.keyboard.press("Control+/");
    await expect(statusTitle).toBeFocused();
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));

    await page.keyboard.press(".");
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue("");

    await page.keyboard.press(".");
    await expect(prompt).toHaveValue(".");
  });

  test("ctrl/cmd+enter sends the prompt", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.fill("Sent with a shortcut");

    await page.keyboard.press("Control+Enter");

    await expect(page.locator(".message.user").last()).toContainText("Sent with a shortcut");
  });

  test("escape in the prompt stops the running session", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.fill("slow running task");
    await page.locator("#primaryButton").click();
    await expect(page.locator("#stopButton")).toBeVisible();

    await prompt.focus();
    await page.keyboard.press("Escape");
    await expect(page.locator("#stopButton")).toBeHidden({ timeout: 3000 });
  });

  test("ctrl/cmd+enter sends a ready prompt when the composer is not focused", async ({ page }) => {
    const prompt = page.locator("#prompt");
    const sent = page.locator(".message.user").filter({ hasText: "Sent without focus" });
    const prompts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/prompt") prompts.push(request.postData() || "");
    });

    // Nothing to send: the key is left alone.
    await prompt.blur();
    await page.keyboard.press("Control+Enter");
    await expect(page.locator("#primaryButton")).toBeDisabled();
    expect(prompts).toEqual([]);

    await prompt.fill("Sent without focus");
    await prompt.blur();
    await expect(prompt).not.toBeFocused();
    await page.keyboard.press("Control+Enter");
    await expect(sent).toHaveCount(1);
    await expect(prompt).toHaveValue("");
    expect(prompts).toHaveLength(1);
  });

  test("ctrl/cmd+enter sends rather than activating a focused control", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.fill("Sent from the title");
    // The session title starts a rename on Enter; the send chord is not Enter.
    await page.locator("#statusTitle").focus();
    await page.keyboard.press("Control+Enter");
    await expect(page.locator(".message.user").filter({ hasText: "Sent from the title" })).toHaveCount(1);
    await expect(page.locator(".statusTitleInput")).toHaveCount(0);
    await expect(prompt).toHaveValue("");
  });

  test("ctrl/cmd+enter in a comment sends the comment with the draft instead of only saving it", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.fill("Overall instruction");
    await prompt.blur();
    const paragraph = page.locator(".message.assistant .body p").filter({ hasText: "Image attachment support" }).first();
    await paragraph.scrollIntoViewIfNeeded();
    await paragraph.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await page.keyboard.press(".");
    const comment = page.getByRole("textbox", { name: "Question for quote 1" });
    await expect(comment).toBeFocused();
    await comment.fill("Why is this enabled?");

    await page.keyboard.press("Control+Enter");
    const sent = page.locator(".message.user").last();
    await expect(sent).toContainText("Overall instruction");
    await expect(sent).toContainText("Why is this enabled?");
    await expect(prompt).toHaveValue("");
  });

  test("ctrl/cmd+enter does not send from an unrelated text field", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.fill("Stay in the composer");
    await page.keyboard.press("Control+B");
    const search = page.getByRole("searchbox", { name: "Search sessions" });
    await search.focus();
    await page.keyboard.press("Control+Enter");
    await expect(prompt).toHaveValue("Stay in the composer");
    await expect(page.locator(".message.user").filter({ hasText: "Stay in the composer" })).toHaveCount(0);
  });

  test("ctrl/cmd+period stops the running session from outside the composer", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.fill("slow running task");
    await page.locator("#primaryButton").click();
    await expect(page.locator("#stopButton")).toBeVisible();
    await expect(page.locator("#stopButton")).toHaveAttribute("title", /\((Ctrl\+\.|⌘\.)\)$/);

    await prompt.blur();
    await page.locator("#statusTitle").focus();
    await page.keyboard.press("Control+.");
    await expect(page.locator("#stopButton")).toBeHidden({ timeout: 3000 });
  });

  test("ctrl/cmd+d opens the folder picker on a new session, and only there", async ({ page }) => {
    const picker = page.getByRole("dialog", { name: "Folder" });
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await page.locator("#prompt").focus();

    // Not a new session: the key is not ours and nothing changes.
    await page.keyboard.press("Control+D");
    await expect(picker).toHaveCount(0);
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");

    await page.keyboard.press("Control+Shift+O");
    await expect(page.locator("#statusTitle")).toHaveText("New session");
    await expect(page.getByRole("button", { name: "Change working directory" })).toHaveAttribute("title", /\((Ctrl\+D|⌘D)\)$/);
    await page.keyboard.press("Control+D");
    await expect(picker).toBeVisible();
    // A key opened it, so typing filters at once, on touch screens too.
    await expect(page.getByRole("searchbox", { name: "Search saved folders" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(page.locator("#statusTitle")).toHaveText("New session");
  });

  test("single keys open panels, the overview and a slash command, but never while typing", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.focus();
    await page.keyboard.type("gfti");
    await expect(prompt).toHaveValue("gfti");
    await expect(page.locator("#filesPanel")).toBeHidden();
    await prompt.fill("");

    const idle = async () => { await prompt.blur(); await page.locator("#statusTitle").focus(); };
    await idle();
    await page.keyboard.press("g");
    await expect(page.locator('#filesPanel[data-files-lens="changes"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#filesPanel")).toBeHidden();

    await idle();
    await page.keyboard.press("f");
    await expect(page.locator("#filesPanel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#filesPanel")).toBeHidden();

    await idle();
    await page.keyboard.press("t");
    await expect(page.locator(".conversationTreePanel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".conversationTreePanel")).toBeHidden();

    await idle();
    await page.keyboard.press("i");
    await expect(page.getByRole("heading", { name: "Session details" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Session details" })).toBeHidden();

    await idle();
    await page.keyboard.press("/");
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue("/");
    await expect(page.locator("#slashCommands")).toBeVisible();
    await page.keyboard.press("Escape");
    await prompt.fill("");

    await idle();
    await page.keyboard.press("o");
    await expect(page.locator("body")).toHaveAttribute("data-main-view", "overview");
  });

  test("Escape closes the launcher before its first animation frame", async ({ page }) => {
    const toggle = page.locator(".actionLauncherToggle");
    await toggle.evaluate((button: HTMLButtonElement) => {
      button.click();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return new Promise<void>(done => requestAnimationFrame(() => done()));
    });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".actionLauncher.open")).toHaveCount(0);
    await expect(page.locator("#actionLauncherMenu")).toBeHidden();
  });

  test("single keys do nothing while a menu is open", async ({ page }) => {
    await seedPinnedSessions(page);
    const prompt = page.locator("#prompt");
    await prompt.blur();
    await page.locator(".actionLauncherToggle").click();
    const menu = page.locator("#actionLauncherMenu");
    await expect(menu).toBeVisible();

    // A digit would switch session and a letter would open a panel behind the menu.
    await page.keyboard.press("2");
    await page.keyboard.press("g");
    await page.keyboard.press(".");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(page.locator("#filesPanel")).toBeHidden();
    await expect(prompt).not.toBeFocused();
    await expect(menu).toBeVisible();

    // Chords are unaffected, and single keys return once the menu has closed.
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await prompt.blur();
    await page.locator("#statusTitle").focus();
    await page.keyboard.press("2");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  });

  test("brackets and digits move between sessions in the lane", async ({ page }) => {
    await seedPinnedSessions(page);
    const idle = async () => { await page.locator("#prompt").blur(); await page.locator("#statusTitle").focus(); };
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");

    await idle();
    await page.keyboard.press("]");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await idle();
    await page.keyboard.press("[");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await idle();
    await page.keyboard.press("2");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await idle();
    await page.keyboard.press("1");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    // No third session in the lane: the key does nothing.
    await idle();
    await page.keyboard.press("3");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    // On a layout where digits need Shift (French AZERTY), the key still types "2".
    await page.locator("#statusTitle").dispatchEvent("keydown", { key: "2", code: "Digit2", shiftKey: true, bubbles: true, cancelable: true });
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  });

  test("F2 renames the session and model shortcuts work while typing", async ({ page }) => {
    const prompt = page.locator("#prompt");
    await prompt.focus();
    await page.keyboard.press("F2");
    await expect(page.locator(".statusTitleInput")).toBeFocused();
    await page.keyboard.press("Escape");

    await prompt.focus();
    const thinking = page.locator("#modelSettingsThinking");
    await expect(thinking).toHaveText("medium");
    await page.keyboard.press("Control+Shift+L");
    await expect(thinking).toHaveText("high");
    // The level is saved before it can be changed again.
    await expect(page.locator("#thinkingSelect")).toBeEnabled();
    await page.keyboard.press("Control+Shift+L");
    await expect(thinking).toHaveText("off");

    await expect(page.locator("#modelSettingsButton")).toBeEnabled();
    await page.keyboard.press("Control+Shift+M");
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Search models or providers" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#modelSettingsPopover")).toBeHidden();
  });

  test("controls show their shortcut in the tooltip", async ({ page }) => {
    await expect(page.locator("#sessionButton")).toHaveAttribute("title", /^Sessions \((Ctrl\+B|⌘B)\)$/);
    await expect(page.locator("#sessionButton")).toHaveAttribute("aria-keyshortcuts", "Control+b");
    await expect(page.locator("#attachButton")).toHaveAttribute("title", /^Attach files \((Ctrl\+U|⌘U)\)$/);
    await page.locator("#prompt").fill("ready");
    await expect(page.locator("#primaryButton")).toHaveAttribute("title", /^Send \((Ctrl\+Enter|⌘Enter)\)$/);
    // Accessible names stay free of key hints.
    await expect(page.locator("#primaryButton")).toHaveAccessibleName("Send");

    await page.keyboard.press("Control+B");
    const shortcuts = page.getByRole("button", { name: "Keyboard shortcuts", exact: true });
    await expect(shortcuts).toBeVisible();
    await shortcuts.click();
    await expect(page.locator(".shortcutHelp")).toBeVisible();
  });
});
