import { expect, type Page, test } from "@playwright/test";
import { sessionDraftPersistDelayMs } from "../../src/drafts/sessionDraftStore.js";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", {
    data: {
      appearance: { density: "comfortable", accentColor: "#e2b15f", loadingAnimation: "fireworks" },
      composer: { queueMode: "steer", expanded: false },
    },
  });
});

async function switchSession(page: Page, sessionName: string) {
  const drawer = page.locator("#sessionDrawer");
  const target = page.locator(".sessionItem").filter({ hasText: sessionName }).locator(".sessionItemNavBtn");
  if (!await target.isVisible()) {
    await expect(drawer).toBeHidden();
    await page.locator("#sessionButton").click();
  }
  await expect(target).toBeAttached();
  await target.evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.locator("#statusTitle")).toHaveText(sessionName);
}

async function deferQuoteTransition(page: Page) {
  await page.evaluate(() => {
    document.documentElement.dataset.quoteTransitionRejections = "0";
    window.addEventListener("unhandledrejection", () => {
      document.documentElement.dataset.quoteTransitionRejections = String(Number(document.documentElement.dataset.quoteTransitionRejections) + 1);
    });
    Object.defineProperty(document, "startViewTransition", { value: (update: () => void) => {
      let finish!: () => void;
      let readyResolve!: () => void;
      let readyReject!: (error: Error) => void;
      const finished = new Promise<void>((resolve) => { finish = resolve; });
      const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
      document.addEventListener("release-quote-transition", () => { update(); readyResolve(); finish(); }, { once: true });
      return { finished, ready, skipTransition() { readyReject(new Error("Transition skipped")); } };
    } });
  });
}

async function delayQuoteDraftPersistence(page: Page) {
  await page.evaluate((debounceMs) => {
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
      nativeSetTimeout(handler, timeout === debounceMs ? 1_000 : timeout, ...args)) as typeof window.setTimeout;
  }, sessionDraftPersistDelayMs);
}

async function selectAssistantExcerpt(page: Page, text: string) {
  const paragraph = page.locator(".message.assistant .body p").filter({ hasText: text }).first();
  await paragraph.scrollIntoViewIfNeeded();
  await paragraph.evaluate((paragraph: HTMLElement, selectedText: string) => {
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    let node: Text | null = null;
    let start = -1;
    while (walker.nextNode()) {
      const candidate = walker.currentNode as Text;
      start = candidate.data.indexOf(selectedText);
      if (start >= 0) {
        node = candidate;
        break;
      }
    }
    if (!node) throw new Error(`Could not find ${selectedText}`);
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + selectedText.length);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    paragraph.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  }, text);
}

test("phone linked reply summary stays above the focused translated composer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await selectAssistantExcerpt(page, "Image attachment support");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Explain this detail");
  await page.getByRole("button", { name: "Confirm question" }).click();
  await page.locator("#prompt").focus();
  // Exercise the containing block created even by a zero-distance translate,
  // then a real keyboard lift, without requiring a platform virtual keyboard.
  await page.evaluate(() => {
    document.documentElement.classList.add("chatKeyboardOverlay");
    const composer = document.querySelector<HTMLElement>(".composer")!;
    composer.style.transition = "none";
    composer.style.translate = "0 calc(-1 * var(--chat-lift))";
    document.documentElement.style.setProperty("--chat-lift", "0px");
    document.querySelector<HTMLButtonElement>(".quoteReplySummaryButton")!.click();
  });
  const popover = page.locator(".quoteReplySummaryPopover");
  await expect(popover).toBeVisible();
  await page.locator("#prompt").focus();
  for (const lift of [0, 240]) {
    await page.evaluate((lift) => document.documentElement.style.setProperty("--chat-lift", `${lift}px`), lift);
    await expect(page.locator("#prompt")).toBeFocused();
    const summary = await page.locator(".quoteReplySummaryButton").boundingBox();
    const bounds = await popover.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(summary!.y);
    expect(summary!.y - bounds!.y - bounds!.height).toBeLessThanOrEqual(8);
  }
});

test("period replies to a live selection without waiting for the toolbar", async ({ page }) => {
  await page.goto("/");
  await page.locator("#prompt").blur();
  await selectAssistantExcerpt(page, "Image attachment support");
  await page.keyboard.press(".");
  const input = page.getByRole("textbox", { name: "Question for quote 1" });
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill("First line");
  await input.press("Shift+Enter");
  await input.press(".");
  await expect(input).toHaveValue("First line\n.");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(input).toBeVisible();
});

test("period shortcut ignores editable targets, composition, repeats and modifiers", async ({ page }) => {
  await page.goto("/");
  // Shift is not in this list: "." needs Shift on some keyboard layouts (French
  // AZERTY), and on the others Shift+. types ">" and so is a different key.
  for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { repeat: true }, { keyCode: 229 }]) {
    await selectAssistantExcerpt(page, "Image attachment support");
    await page.locator("body").dispatchEvent("keydown", { key: ".", ...options });
    await expect(page.locator(".quoteFootnote")).toHaveCount(0);
  }
  for (const tag of ["input", "textarea", "div"]) {
    await page.evaluate((tag) => {
      const element = document.createElement(tag);
      if (tag === "div") element.contentEditable = "true";
      element.id = "shortcut-editable";
      document.body.append(element);
      element.focus();
    }, tag);
    await selectAssistantExcerpt(page, "Image attachment support");
    await page.locator("#shortcut-editable").dispatchEvent("keydown", { key: "." });
    await expect(page.locator(".quoteFootnote")).toHaveCount(0);
    await page.locator("#shortcut-editable").evaluate((element) => element.remove());
  }
  await page.evaluate(() => getSelection()?.removeAllRanges());
  await page.keyboard.press(".");
  await expect(page.locator(".quoteFootnote")).toHaveCount(0);
});

test("period replies on a keyboard layout that needs Shift to type it", async ({ page }) => {
  await page.goto("/");
  await page.locator("#prompt").blur();
  await selectAssistantExcerpt(page, "Image attachment support");
  await page.locator("body").dispatchEvent("keydown", { key: ".", shiftKey: true, bubbles: true, cancelable: true });
  await expect(page.getByRole("textbox", { name: "Question for quote 1" })).toBeVisible();
});

test("keeps one reply action tethered to the highlighted text and dismisses it with Escape", async ({ page }) => {
  await page.goto("/");
  await selectAssistantExcerpt(page, "Image attachment support");

  const action = page.locator(".quoteSelectionToolbar");
  await expect(action).toBeVisible();
  // selectionchange deliberately performs a delayed placement pass (longer on
  // touch); measure only after that canonical pass has replaced the first one.
  await page.waitForTimeout(350);
  await action.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  const geometry = await page.evaluate(() => {
    const range = getSelection()!.getRangeAt(0);
    const selectionRect = Array.from(range.getClientRects()).at(-1)!;
    const actionElement = document.querySelector<HTMLElement>(".quoteSelectionToolbar")!;
    const actionRect = actionElement.getBoundingClientRect();
    const rangeElement = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE ? range.commonAncestorContainer as Element : range.commonAncestorContainer.parentElement!;
    const block = rangeElement.closest("p, li, blockquote, pre, td, th")!;
    const blockRange = document.createRange();
    blockRange.selectNodeContents(block);
    const overlapsText = Array.from(blockRange.getClientRects()).some((rect) => actionRect.left < rect.right && actionRect.right > rect.left && actionRect.top < rect.bottom && actionRect.bottom > rect.top);
    return {
      placement: actionElement.dataset.placement,
      buttonCount: actionElement.querySelectorAll("button").length,
      overlapsText,
      selection: { left: selectionRect.left, top: selectionRect.top, right: selectionRect.right, bottom: selectionRect.bottom },
      action: { left: actionRect.left, top: actionRect.top, right: actionRect.right, bottom: actionRect.bottom },
    };
  });

  expect(geometry.buttonCount).toBe(1);
  expect(geometry.overlapsText).toBe(false);
  if (geometry.placement === "right") {
    expect(geometry.action.left - geometry.selection.right).toBeGreaterThanOrEqual(6);
    expect(geometry.action.left - geometry.selection.right).toBeLessThanOrEqual(120);
    const selectionCenter = (geometry.selection.top + geometry.selection.bottom) / 2;
    const actionCenter = (geometry.action.top + geometry.action.bottom) / 2;
    expect(Math.abs(actionCenter - selectionCenter)).toBeLessThanOrEqual(2);
  } else if (geometry.placement === "left") {
    expect(geometry.selection.left - geometry.action.right).toBeGreaterThanOrEqual(6);
  } else if (geometry.placement === "above") {
    expect(geometry.selection.top - geometry.action.bottom).toBeGreaterThanOrEqual(6);
    expect(geometry.selection.top - geometry.action.bottom).toBeLessThanOrEqual(10);
  } else {
    expect(geometry.action.top - geometry.selection.bottom).toBeGreaterThanOrEqual(6);
    expect(geometry.action.top - geometry.selection.bottom).toBeLessThanOrEqual(10);
  }

  await page.keyboard.press("Escape");
  await expect(action).toBeHidden();
  await expect.poll(() => page.evaluate(() => getSelection()?.isCollapsed)).toBe(true);
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`comment editor grows and read-only popups dismiss outside (${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await selectAssistantExcerpt(page, "Image attachment support");
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Question for quote 1" });
    await expect(input).toBeVisible();
    await expect(input).toHaveCSS("min-height", "68px");
    await input.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    const initial = await input.boundingBox();
    expect(initial!.height).toBeGreaterThanOrEqual(64);
    const text = Array.from({ length: 8 }, (_, i) => `Question line ${i}: explain this in more detail.`).join("\n");
    await input.fill(text);
    const grown = await input.boundingBox();
    expect(grown!.height).toBeGreaterThan(initial!.height);
    await page.locator("#statusTitle").click();
    await expect(input).toBeVisible(); // Outside presses never discard an active edit.
    await page.getByRole("button", { name: "Confirm question" }).click();
    const pin = page.locator(".quoteReplyPin");
    await pin.click();
    const note = page.locator(".quoteFootnote.open");
    await expect(note).toContainText("Question line 0");
    await note.locator(".quoteFootnoteQuestion").click();
    await expect(note).toBeVisible();
    await page.locator("#statusTitle").click();
    await expect(note).toHaveCount(0);
    await pin.click();
    await page.getByRole("button", { name: "Edit question" }).click();
    await expect(input).toHaveValue(text);
    expect((await input.boundingBox())!.height).toBeGreaterThan(initial!.height);
    await input.fill("Short again");
    expect((await input.boundingBox())!.height).toBeLessThan(grown!.height);
    await input.press("Enter");
    await page.locator("#primaryButton").click();
    await expect(page.locator(".message.user").last()).toContainText("Short again");
    await expect(page.locator(".quoteReplyPin.submitted")).toHaveCount(1);
    await page.locator(".quoteReplyMark").evaluate((mark) => mark.scrollIntoView({ block: "center" }));
    await pin.click();
    await expect(page.locator(".quoteFootnote.open")).toBeVisible();
    await page.locator("#statusTitle").click();
    await expect(page.locator(".quoteFootnote.open")).toHaveCount(0);
  });

  test(`sends pending comments directly from the collapsed composer (${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.locator("#connectionStatus")).toBeHidden();
    await selectAssistantExcerpt(page, "Image attachment support");
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const question = page.getByRole("textbox", { name: "Question for quote 1" });
    await question.fill("Explain this attachment support");
    await question.press("Enter");
    await page.locator("#prompt").blur();
    const composer = page.locator("#promptForm");
    const send = page.locator("#primaryButton");
    await expect(composer).toHaveClass(/compactInactive/);
    await expect(page.locator("#prompt")).toHaveValue("");
    await expect(send).toBeVisible();
    await expect(send).toBeEnabled();
    const bounds = await send.boundingBox();
    const shell = await composer.boundingBox();
    expect(bounds!.width).toBe(44);
    expect(bounds!.height).toBe(44);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(shell!.x + shell!.width);
    expect(shell!.height).toBeLessThanOrEqual(54);
    await send.click();
    await expect(page.locator(".message.user").last()).toContainText("Explain this attachment support");
    await expect(send).toBeDisabled();
  });

  test(`quote editing hides footer chrome without losing the draft (${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.routeWebSocket("**/ws**", () => {});
    await page.route("**/api/state**", async (route) => {
      const response = await route.fetch();
      const state = await response.json();
      state.webContributions = [{ version: 1, key: "test-footer", slot: "footer", kind: "static",
        view: { kind: "text", lines: ["Preserved extension footer"] } }];
      await route.fulfill({ response, json: state });
    });
    await page.goto("/");
    const composer = page.locator(".composer");
    const tabs = page.locator("#sessionBar");
    const footer = page.locator("#extensionFooter");
    await expect(footer).toBeVisible();
    await page.locator("#prompt").fill("Preserved main composer draft");
    await expect(tabs).toBeVisible();
    await page.locator("#prompt").blur();
    await selectAssistantExcerpt(page, "Image attachment support");
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Question for quote 1" });
    await expect(input).toBeVisible();
    await expect(composer).toBeHidden();
    await expect(footer).toBeHidden();
    await expect(tabs).toBeVisible();
    await input.fill("A linked question");
    await input.press("Enter");
    await expect(composer).toBeVisible();
    await expect(tabs).toBeVisible();
    await expect(page.locator("#prompt")).toHaveValue("Preserved main composer draft");

    await page.locator(".quoteReplyPin").click();
    await expect(composer).toBeVisible(); // Reading a saved comment is not editing.
    await page.getByRole("button", { name: "Edit question" }).click();
    await expect(composer).toBeHidden();
    await expect(footer).toBeHidden();
    await expect(tabs).toBeVisible();
    await page.locator(".quoteReplyPin").click(); // Close the editor.
    await expect(composer).toBeVisible();
    await expect(tabs).toBeVisible();
    await page.locator(".quoteReplyPin").click();
    await expect(composer).toBeHidden();
    await page.getByRole("button", { name: "Remove quote" }).first().click();
    await expect(composer).toBeVisible();
    await expect(tabs).toBeVisible();
    await expect(page.locator("#prompt")).toHaveValue("Preserved main composer draft");
    await expect(footer).toBeVisible();
    await expect(footer).toHaveText("Preserved extension footer");
  });
}

for (const mode of ["animated", "reduced", "unsupported"] as const) {
  test(`quote editor transition progressively enhances ${mode} browsers`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: mode === "reduced" ? "reduce" : "no-preference" });
    await page.goto("/");
    await page.evaluate((mode) => {
      document.documentElement.dataset.quoteTransitionCalls = "0";
      if (mode === "unsupported") {
        Object.defineProperty(document, "startViewTransition", { value: undefined });
      } else {
        // A synchronous implementation makes gating independent of browser support.
        Object.defineProperty(document, "startViewTransition", { value: (update: () => void) => {
          document.documentElement.dataset.quoteTransitionCalls = String(Number(document.documentElement.dataset.quoteTransitionCalls) + 1);
          update();
          return { finished: Promise.resolve(), ready: Promise.resolve(), skipTransition() {} };
        } });
      }
    }, mode);
    await selectAssistantExcerpt(page, "Image attachment support");
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Question for quote 1" })).toBeVisible();
    await expect(page.locator(".composer")).toBeHidden();
    await expect(page.locator("#sessionBar")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-quote-transition-calls", mode === "animated" ? "1" : "0");
    await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
  });
}

for (const action of ["Confirm question", "Remove quote"] as const) {
  for (const returnToSource of [false, true]) {
    test(`discards deferred ${action} after transcript teardown (return=${returnToSource})`, async ({ page }) => {
      const destinationDraft = [{ id: 7, quote: "Resumed older session.", question: "Keep destination", sourceMessageId: "destination-entry", startOffset: 0, endOffset: 22 }];
      await page.addInitScript((draft) => localStorage.setItem("pi-web-session-drafts-v1", JSON.stringify({ version: 1, sessions: {
        "mock-older": { text: "", attachments: [], quoteReplies: draft },
      } })), destinationDraft);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.goto("/");
      await selectAssistantExcerpt(page, "Image attachment support");
      await page.getByRole("button", { name: "Reply", exact: true }).click();
      await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Preserve source");
      await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
      await deferQuoteTransition(page);
      await page.getByRole("button", { name: action }).first().click();
      await expect(page.locator("html")).toHaveClass(/quoteReplyTransition/);
      await switchSession(page, "Older mock session");
      if (returnToSource) await switchSession(page, "Current mock session");
      await page.evaluate(() => document.dispatchEvent(new Event("release-quote-transition")));
      await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
      await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-drafts-v1") || "{}").sessions?.["mock-older"]?.quoteReplies)).toEqual(destinationDraft);
      await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-drafts-v1") || "{}").sessions?.["mock-current"]?.quoteReplies?.[0]?.question)).toBe("Preserve source");
    });
  }
}

for (const destination of ["overview", "new session", "failed open"] as const) test(`pending quote removal cannot cross ${destination} ownership teardown`, async ({ page }) => {
  const destinationDraft = [{ id: 7, quote: "Resumed older session.", question: "Keep destination", sourceMessageId: "destination-entry", startOffset: 0, endOffset: 22 }];
  await page.addInitScript(draft => localStorage.setItem("pi-web-session-drafts-v1", JSON.stringify({ version: 1, sessions: { "mock-older": { text: "", attachments: [], quoteReplies: draft } } })), destinationDraft);
  await page.emulateMedia({ reducedMotion: "no-preference" }); await page.goto("/"); await page.waitForLoadState("networkidle");
  await selectAssistantExcerpt(page, "Image attachment support"); await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Preserve navigation source");
  await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/); await deferQuoteTransition(page);
  await page.getByRole("button", { name: "Remove quote", exact: true }).first().click(); await expect(page.locator("html")).toHaveClass(/quoteReplyTransition/);
  if (destination === "overview") {
    await page.getByRole("button", { name: /^Session overview — / }).click(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await expect(page.locator("#messages")).toBeHidden();
  } else if (destination === "new session") {
    await page.locator("#newSessionHeaderButton").evaluate((button: HTMLButtonElement) => button.click()); await expect(page).toHaveURL(url => Boolean(url.searchParams.get("sessionId")) && url.searchParams.get("sessionId") !== "mock-current");
  } else {
    await page.route("**/api/sessions/open", route => route.fulfill({ status: 503, body: "controlled quote navigation failure" }));
    await page.locator("#sessionButton").click(); await page.locator(".sessionItem").filter({ hasText: "Older mock session" }).locator(".sessionItemNavBtn").evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.locator("#messages")).toContainText("controlled quote navigation failure"); await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  }
  await page.evaluate(() => document.dispatchEvent(new Event("release-quote-transition"))); await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-drafts-v1") || "{}").sessions?.["mock-current"]?.quoteReplies?.[0]?.question)).toBe("Preserve navigation source");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-drafts-v1") || "{}").sessions?.["mock-older"]?.quoteReplies)).toEqual(destinationDraft);
  await expect(page.locator("html")).toHaveAttribute("data-quote-transition-rejections", "0");
});

for (const action of ["Reply", "Confirm question", "Remove quote"] as const) {
  test(`preserves deferred ${action} during same-session transcript refresh`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    await selectAssistantExcerpt(page, "Image attachment support");
    if (action !== "Reply") {
      await page.getByRole("button", { name: "Reply", exact: true }).click();
      await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Preserve this action");
      await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
    }
    await deferQuoteTransition(page);
    await page.getByRole("button", { name: action, exact: true }).first().click();
    await page.locator(".message.assistant").first().evaluate((message) => { message.dataset.beforeRefresh = "true"; });
    // Appearance changes perform a fresh same-session refreshMessages().
    await page.locator("#settingDensitySelect").evaluate((select: HTMLSelectElement) => {
      select.value = "compact";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect(page.locator('[data-before-refresh="true"]')).toHaveCount(0);
    await page.evaluate(() => document.dispatchEvent(new Event("release-quote-transition")));
    await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
    await expect(page.locator(".quoteReplyMark")).toHaveCount(action === "Remove quote" ? 0 : 1);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-drafts-v1") || "{}").sessions?.["mock-current"]?.quoteReplies?.length || 0)).toBe(action === "Remove quote" ? 0 : 1);
    if (action === "Confirm question") await expect(page.locator(".quoteFootnoteQuestion")).toHaveText("Preserve this action");
  });
}

test("applies rapid editor actions in order and only once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await selectAssistantExcerpt(page, "Image attachment support");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Confirm then remove");
  await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
  await deferQuoteTransition(page);
  await page.locator(".quoteFootnote").evaluate((note) => {
    note.querySelector<HTMLButtonElement>(".quoteFootnoteConfirm")!.click();
    note.querySelector<HTMLButtonElement>(".quoteFootnoteRemove")!.click();
  });
  await page.evaluate(() => document.dispatchEvent(new Event("release-quote-transition")));
  await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
  await expect(page.locator(".quoteReplyMark")).toHaveCount(0);
  await expect(page.locator(".composer")).toBeVisible();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await expect(page.locator("html")).toHaveAttribute("data-quote-transition-rejections", "0");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-drafts-v1") || "{}").sessions?.["mock-current"]?.quoteReplies?.length || 0)).toBe(0);
});

test("opens and edits saved comments synchronously without a deferred transition", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await selectAssistantExcerpt(page, "Image attachment support");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Saved comment");
  await page.getByRole("button", { name: "Confirm question" }).click();
  await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
  await page.evaluate(() => {
    document.documentElement.dataset.deferredDomActionCalls = "0";
    Object.defineProperty(document, "startViewTransition", { value: () => {
      document.documentElement.dataset.deferredDomActionCalls = "1";
      return { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition() {} };
    } });
  });
  await page.locator(".quoteReplyPin").click();
  await expect(page.locator(".quoteFootnote.open .quoteFootnoteQuestion")).toHaveText("Saved comment");
  await page.getByRole("button", { name: "Edit question" }).click();
  await expect(page.getByRole("textbox", { name: "Question for quote 1" })).toBeVisible();
  await expect(page.locator(".composer")).toBeHidden();
  await expect(page.locator("html")).toHaveAttribute("data-deferred-dom-action-calls", "0");
});

test("migrates legacy composer and session quote drafts", async ({ page }) => {
  const quote = [{ id: 4, quote: "Image attachment support", question: "Migrated question", sourceMessageId: "assistant-entry", startOffset: 0, endOffset: 24 }];
  await page.addInitScript((legacyQuote) => {
    localStorage.setItem("pi-web-composer-draft", "Migrated composer text");
    localStorage.setItem("pi-web-quote-reply-drafts-v1", JSON.stringify({ "mock-current": legacyQuote }));
  }, quote);
  await page.goto("/");

  await expect(page.locator("#prompt")).toHaveValue("Migrated composer text");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("pi-web-session-drafts-v1"))).toContain("Migrated question");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("pi-web-composer-draft"))).toBeNull();
});

test("restores unfinished quote replies and composer text after reload", async ({ page }) => {
  await page.goto("/");
  await selectAssistantExcerpt(page, "Image attachment support");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill("How should this work offline?");
  await page.getByRole("button", { name: "Confirm question" }).click();
  await page.locator("#prompt").fill("Please compare the tradeoffs.");

  await page.reload();

  await expect(page.locator("#prompt")).toHaveValue("Please compare the tradeoffs.");
  await expect(page.locator(".quoteReplyMark")).toHaveCount(1);
  await expect(page.locator(".quoteReplySummaryButton")).toContainText("1 linked reply");
  await page.locator(".quoteReplyMark").evaluate((mark) => mark.scrollIntoView({ block: "center" }));
  await page.locator(".quoteReplyPin").click();
  await expect(page.locator(".quoteFootnote.open .quoteFootnoteQuestion")).toHaveText("How should this work offline?");
});

test("retries a source-session quote draft until its body renders without duplicates", async ({ page }) => {
  const quote = { id: 7, quote: "Later source body", question: "Restored later", sourceMessageId: "later-entry", startOffset: 0, endOffset: 17 };
  await page.addInitScript((draft) => localStorage.setItem("pi-web-session-drafts-v1", JSON.stringify({
    version: 1,
    sessions: { "mock-current": { text: "", attachments: [], quoteReplies: [draft] } },
  })), quote);
  await page.route("**/api/messages?*", (route) => route.fulfill({ json: { messages: [
    { role: "assistant", text: "Earlier body", entryId: "earlier-entry" },
    { role: "assistant", text: "Later source body", entryId: "later-entry" },
  ] } }));

  await page.goto("/");
  await expect(page.locator('.message.assistant[data-entry-id="later-entry"]')).toContainText("Later source body");
  await expect(page.locator(".quoteReplyMark")).toHaveCount(1);
  await expect(page.locator(".quoteFootnoteQuestion")).toHaveText("Restored later");
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await expect(page.locator(".quoteReplyMark")).toHaveCount(1);
  await expect(page.locator(".quoteFootnote")).toHaveCount(1);
});

test("keeps composer text per session across fast switches and reload", async ({ page }) => {
  await page.goto("/");
  await page.locator("#prompt").fill("Current session draft");
  await switchSession(page, "Older mock session");
  await expect(page.locator("#prompt")).toHaveValue("");
  await page.locator("#prompt").fill("Older session draft");

  await switchSession(page, "Current mock session");
  await expect(page.locator("#prompt")).toHaveValue("Current session draft");
  await switchSession(page, "Older mock session");
  await expect(page.locator("#prompt")).toHaveValue("Older session draft");
  await expect(page).toHaveURL(/sessionId=mock-older/);

  await page.reload();
  await expect(page.locator("#prompt")).toHaveValue("Older session draft");
});

test("a failed send restores only its captured session after switching", async ({ page }) => {
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/prompt", async (route) => {
    await delayed;
    await route.fulfill({ status: 500, body: "delayed failure" });
  });
  await page.goto("/");
  await page.locator("#prompt").fill("Session A submission");
  await page.locator("#primaryButton").click();
  await switchSession(page, "Older mock session");
  await page.locator("#prompt").fill("Session B draft");
  release();
  await expect(page.locator("#prompt")).toHaveValue("Session B draft");
  await switchSession(page, "Current mock session");
  await expect(page.locator("#prompt")).toHaveValue("Session A submission");
});

test("an upload completion remains owned by the session where it started", async ({ page }) => {
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/attachments?**", async (route) => {
    await delayed;
    await route.fulfill({ json: { attachment: { type: "file", id: "delayed-file", name: "delayed.png", mediaType: "image/png", bytes: 3, path: "/tmp/delayed.png", contentUrl: "/api/attachments/delayed-file" } } });
  });
  await page.goto("/");
  await page.locator("#imageInput").setInputFiles({ name: "delayed.png", mimeType: "image/png", buffer: Buffer.from([1, 2, 3]) });
  await switchSession(page, "Older mock session");
  release();
  await expect(page.locator(".attachmentChip")).toHaveCount(0);
  await switchSession(page, "Current mock session");
  await expect(page.locator(".attachmentChip")).toContainText("delayed.png");
});

test("restores an outgoing quote draft after switching sessions before its debounce fires", async ({ page }) => {
  await page.goto("/");
  await selectAssistantExcerpt(page, "Image attachment support");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await delayQuoteDraftPersistence(page);
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Preserve this outgoing draft");

  await switchSession(page, "Older mock session");
  await switchSession(page, "Current mock session");

  await page.locator(".quoteReplyMark").evaluate((mark) => mark.scrollIntoView({ block: "center" }));
  await expect(page.locator(".quoteFootnote.editing.open textarea")).toHaveValue("Preserve this outgoing draft");
  await expect(page.locator(".quoteFootnote")).not.toHaveClass(/saved/);
});

test("a successful in-flight quote send cannot commit into the destination session", async ({ page }) => {
  const destinationDraft = [{ id: 7, quote: "Resumed older session.", question: "Keep destination", sourceMessageId: "destination-entry", startOffset: 0, endOffset: 22 }];
  await page.addInitScript((draft) => localStorage.setItem("pi-web-session-drafts-v1", JSON.stringify({ version: 1, sessions: {
    "mock-older": { text: "", attachments: [], quoteReplies: draft },
  } })), destinationDraft);
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/prompt", async (route) => { await delayed; await route.fulfill({ json: { ok: true } }); });
  await page.goto("/");
  await selectAssistantExcerpt(page, "Image attachment support");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Send from A");
  await page.getByRole("button", { name: "Confirm question" }).click();
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await switchSession(page, "Older mock session");
  release();

  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-drafts-v1") || "{}").sessions?.["mock-older"]?.quoteReplies)).toEqual(destinationDraft);
});

test("does not delete destination quote drafts during a fast session switch", async ({ page }) => {
  const destinationDraft = [{
    id: 7,
    quote: "Resumed older session.",
    question: "Keep the destination draft",
    sourceMessageId: "destination-entry",
    startOffset: 0,
    endOffset: 22,
  }];
  await page.addInitScript((draft) => localStorage.setItem("pi-web-session-drafts-v1", JSON.stringify({
    version: 1,
    sessions: { "mock-older": { text: "", attachments: [], quoteReplies: draft } },
  })), destinationDraft);
  await page.goto("/");
  await selectAssistantExcerpt(page, "Image attachment support");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await delayQuoteDraftPersistence(page);
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Pending source edit");

  await switchSession(page, "Older mock session");
  await page.waitForTimeout(1_100);

  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web-session-drafts-v1") || "{}").sessions?.["mock-older"]?.quoteReplies)).toEqual(destinationDraft);
});

test("sent quote replies do not come back when the page reloads before the answer", async ({ page }) => {
  let received!: () => void;
  const reachedServer = new Promise<void>((resolve) => { received = resolve; });
  await page.route("**/api/prompt", async (route) => { await route.fetch(); received(); });
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await selectAssistantExcerpt(page, "Image attachment support");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const question = page.getByRole("textbox", { name: "Question for quote 1" });
  await question.fill("Explain this attachment support");
  await question.press("Enter");
  await expect(page.locator("#primaryButton")).toBeEnabled();
  await page.locator("#primaryButton").click();
  await reachedServer;
  await page.reload();

  await expect(page.locator(".message.user").last()).toContainText("Explain this attachment support");
  await expect(page.locator(".quoteReplySummaryButton")).toBeHidden();
  await expect(page.locator("#primaryButton")).toBeDisabled();
  await page.reload();
  await expect(page.locator(".message.user").last()).toContainText("Explain this attachment support");
  await expect(page.locator(".quoteReplySummaryButton")).toBeHidden();
});

test("links questions to multiple assistant responses and sends structured quote pairs", async ({ page }) => {
  await page.goto("/");
  await page.locator("#prompt").fill("Create another response");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.assistant", { hasText: "Mock response" })).toBeVisible();

  await selectAssistantExcerpt(page, "Image attachment support");
  await expect(page.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const firstQuestion = page.getByRole("textbox", { name: "Question for quote 1" });
  await expect(firstQuestion).toBeFocused();
  if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches || innerWidth <= 760)) {
    const animation = await page.locator(".quoteFootnoteEntering").evaluate((note) => {
      const style = getComputedStyle(note);
      return {
        names: style.animationName,
        delays: style.animationDelay,
        durations: style.animationDuration,
      };
    });
    expect(animation).toEqual({
      names: "quoteFootnoteInputIn, quoteFootnoteAttention",
      delays: "0.32s, 0.5s",
      durations: "0.46s, 0.78s",
    });
  }
  await firstQuestion.fill("How should this behave on mobile?");
  await page.getByRole("button", { name: "Confirm question" }).click();

  await selectAssistantExcerpt(page, "Mock response");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByRole("textbox", { name: "Question for quote 2" }).fill("What should happen next?");
  await page.getByRole("button", { name: "Confirm question" }).click();

  await expect(page.locator(".quoteFootnote:visible")).toHaveCount(0);
  await expect(page.locator(".quoteReplySummaryButton")).toContainText("2 linked replies");
  await page.locator(".quoteReplyPin").first().click();
  await expect(page.locator(".quoteFootnoteQuestion").first()).toHaveText("How should this behave on mobile?");

  const promptRequest = page.waitForRequest((request) => request.url().endsWith("/api/prompt") && request.method() === "POST");
  await page.locator("#prompt").fill("Keep the answer concise.");
  await page.locator("#primaryButton").click();
  const payload = (await promptRequest).postDataJSON();

  expect(payload.message).toBe("Keep the answer concise.");
  expect(payload.attachments).toEqual(expect.arrayContaining([
    expect.objectContaining({
      type: "quote-reply",
      label: "Excerpt 1",
      quote: "Image attachment support",
      question: "How should this behave on mobile?",
      source: expect.objectContaining({ messageId: expect.any(String), startOffset: expect.any(Number), endOffset: expect.any(Number) }),
    }),
    expect.objectContaining({
      type: "quote-reply",
      label: "Excerpt 2",
      quote: "Mock response",
      question: "What should happen next?",
      source: expect.objectContaining({ messageId: expect.any(String), startOffset: expect.any(Number), endOffset: expect.any(Number) }),
    }),
  ]));
  await expect(page.locator(".message.user .submittedQuoteDetails").last()).toContainText("2 linked excerpts");
  await expect(page.locator(".quoteReplySummaryButton")).toBeHidden();

  await page.reload();
  await expect(page.locator(".message.user .submittedQuoteDetails").last()).toContainText("2 linked excerpts");
  await expect(page.locator(".quoteReplyMark")).toHaveCount(2);
  await expect(page.locator(".quoteReplyPin.submitted")).toHaveCount(2);
  await page.locator(".quoteReplyMark").first().evaluate((mark) => mark.scrollIntoView({ block: "center" }));
  await page.locator(".quoteReplyPin.submitted").first().click();
  await expect(page.locator(".quoteFootnote.open .quoteFootnoteQuestion")).toHaveText("How should this behave on mobile?");
});
