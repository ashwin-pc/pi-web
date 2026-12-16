import { expect, type Locator, type Page, test } from "@playwright/test";

const fixture = `# Review the rendering pipeline

A paragraph with **inline emphasis** and \`inline_code()\` for review.

| Stage | Policy | Result |
|---|---|---|
| Batch | bounded cadence | equivalent DOM |

\`\`\`ts
const render = () => updateMarkdown();
\`\`\`

\`\`\`mermaid
graph LR
  Delta --> Batch
  Batch --> Markdown
\`\`\`

[Artifact report](/api/artifacts/report.md)

${Array.from({ length: 8 }, () => "Additional context makes the transcript scrollable.").join("\n\n")}`;
const question = "Could we make this configurable?\nPlease explain the default behavior.\nInclude a retry example and the accessibility implications.\nFinally, compare the tradeoffs.";

async function selectText(page: Page, target: Locator, text: string) {
  await target.scrollIntoViewIfNeeded();
  await page.locator("#prompt").blur();
  await target.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const start = element.textContent!.indexOf(text);
    if (start < 0) throw new Error(`Missing selectable text: ${text}`);
    const range = document.createRange();
    let offset = 0;
    let started = false;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const end = offset + node.length;
      if (!started && start < end) { range.setStart(node, start - offset); started = true; }
      if (started && start + text.length <= end) { range.setEnd(node, start + text.length - offset); break; }
      offset = end;
    }
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }, text);
}

async function quoteAnchorGeometry(mark: Locator) {
  return mark.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const fragments = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    const last = fragments.at(-1);
    if (!last) throw new Error("Quote selection has no visible text fragments");
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop || 0;
    const bottom = top + (viewport?.height || innerHeight);
    return {
      fragments: fragments.length,
      lastTop: last.top,
      // The pin belongs to the selection's final text fragment, not the top
      // of the mark's union bounding box. Keep its 20px box inside 12px edges.
      expectedY: Math.max(top + 12, Math.min(bottom - 32, last.top - 18)),
    };
  });
}

async function expectPinAtQuoteAnchor(page: Page, mark: Locator) {
  await expect.poll(async () => {
    const anchor = await quoteAnchorGeometry(mark);
    const pin = await page.locator(".quoteReplyPin").boundingBox();
    return pin ? Math.abs(pin.y - anchor.expectedY) : Infinity;
  }).toBeLessThan(2);
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", { data: { composer: { expanded: false } } });
  // Own this fixture instead of depending on a report.md left by another test
  // (CI shards run in separate workspaces and can encounter this suite first).
  await page.route(/\/api\/(?:session-artifacts\/[^/]+|artifacts)\/report\.md(?:\?.*)?$/, (route) => route.fulfill({
    contentType: "text/markdown",
    body: "# Artifact report\n\nThis markdown artifact renders inline.\n",
  }));
  await page.route("**/api/messages?*", (route) => route.fulfill({ json: { messages: [
    { role: "assistant", text: fixture, entryId: "quote-layout-source" },
  ] } }));
  await page.goto("/");
});

for (const surface of ["table", "Mermaid", "inline code", "code block", "inline artifact"] as const) {
  test(`multiline ${surface} comments live outside the source and preserve layout`, async ({ page }) => {
    let target: Locator;
    let text: string;
    if (surface === "table") { target = page.locator("td").filter({ hasText: "bounded cadence" }); text = "bounded cadence"; }
    else if (surface === "Mermaid") {
      await page.locator(".mermaidDiagram").scrollIntoViewIfNeeded();
      target = page.locator(".mermaidDiagram .nodeLabel").filter({ hasText: /^Batch$/ }); text = "Batch";
    } else if (surface === "inline code") { target = page.locator(".message.assistant p code").first(); text = "inline_code()"; }
    else if (surface === "code block") { target = page.locator("pre code").first(); text = "updateMarkdown()"; }
    else { target = page.locator(".artifactPreviewContent p").first(); text = "artifact renders inline"; }
    await expect(target).toBeVisible();
    const originalCells = await page.locator("tr").last().locator("td").count();
    await selectText(page, target, text);
    await page.keyboard.press(".");
    const input = page.getByRole("textbox", { name: "Question for quote 1" });
    await expect(input).toBeVisible();
    await input.fill(question);
    const note = page.locator(".quoteFootnote.open");
    expect(await note.evaluate((el) => el.parentElement?.className)).toBe("quoteReplyLayer");
    expect((await input.boundingBox())!.width).toBeGreaterThan(180);
    expect((await input.boundingBox())!.height).toBeGreaterThan(68);
    expect(await page.locator("tr").last().locator("td").count()).toBe(originalCells);
    expect(await page.locator("table .quoteFootnote, svg .quoteFootnote, table .quoteReplyPin, svg .quoteReplyPin").count()).toBe(0);
    await page.getByRole("button", { name: "Confirm question" }).click();
    await expect(input).toBeHidden();
    const mark = page.locator(".quoteReplyMark");
    await mark.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.locator(".quoteReplyPin").click();
    await expect(note).toBeVisible();
    await expect(note.locator(".quoteFootnoteQuestion")).toHaveText(question);
    await expect(note.locator(".quoteFootnoteQuestion")).toHaveCSS("white-space", "pre-wrap");
    await expectPinAtQuoteAnchor(page, mark);
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: Math.max(360, viewport.width - 70), height: viewport.height });
    await expect.poll(async () => {
      const b = await note.boundingBox();
      return !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= page.viewportSize()!.width && b.y + b.height <= page.viewportSize()!.height;
    }).toBe(true);
    await expectPinAtQuoteAnchor(page, mark);
    await page.locator("#messages").evaluate((el) => { el.scrollTop += 45; });
    await expectPinAtQuoteAnchor(page, mark);
    await page.locator("#statusTitle").click();
    await expect(note).toHaveCount(0);
    await page.reload();
    // Lazy Mermaid/artifact content must be ready before its offsets can restore.
    if (surface === "Mermaid") await page.locator(".mermaidDiagram").scrollIntoViewIfNeeded();
    if (surface === "inline artifact") await page.locator(".artifactPreview--markdown").scrollIntoViewIfNeeded();
    if (surface === "code block") {
      await page.locator(".message.assistant pre code").first().scrollIntoViewIfNeeded();
      await expect(page.locator(".message.assistant pre code").first()).toHaveAttribute("data-highlighted", "true");
    }
    await expect.poll(async () => {
      const mark = page.locator(".quoteReplyMark");
      if (await mark.count() !== 1) return false;
      await mark.evaluate((el) => el.scrollIntoView({ block: "center" }));
      return page.locator(".quoteReplyPin").isVisible();
    }).toBe(true);
    await page.locator(".quoteReplyPin").click();
    await expect(page.locator(".quoteFootnote.open .quoteFootnoteQuestion")).toHaveText(question);
  });
}

test("quote pins track the last fragment when a single-line selection wraps, scrolls and clamps", async ({ page }) => {
  const context = Array.from({ length: 24 }, () => "Additional context makes the transcript scrollable.").join("\n\n");
  await page.route("**/api/messages?*", (route) => route.fulfill({ json: { messages: [
    { role: "assistant", text: `${context}\n\nbounded cadence\n\n${context}`, entryId: "wrapped-quote-source" },
  ] } }));
  await page.reload();
  const target = page.locator(".message.assistant p").filter({ hasText: /^bounded cadence$/ });
  // Character-relative fixture sizing makes this one line at 30ch and two at
  // 8ch on every platform, rather than relying on a particular system font.
  await target.evaluate((element: HTMLElement) => {
    element.style.fontFamily = "monospace";
    element.style.width = "30ch";
  });
  await selectText(page, target, "bounded cadence");
  await page.keyboard.press(".");
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill(question);
  await page.getByRole("button", { name: "Confirm question" }).click();
  const mark = page.locator(".quoteReplyMark");
  await mark.evaluate((element) => element.scrollIntoView({ block: "center" }));
  expect((await quoteAnchorGeometry(mark)).fragments).toBe(1);
  await expectPinAtQuoteAnchor(page, mark);

  await target.evaluate((element: HTMLElement) => { element.style.width = "8ch"; });
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: Math.max(360, viewport.width - 70), height: viewport.height });
  expect((await quoteAnchorGeometry(mark)).fragments).toBeGreaterThan(1);
  await expectPinAtQuoteAnchor(page, mark);
  const scrollBefore = await page.locator("#messages").evaluate((element) => element.scrollTop);
  await page.locator("#messages").evaluate((element) => { element.scrollTop += 45; });
  expect(await page.locator("#messages").evaluate((element) => element.scrollTop)).toBe(scrollBefore + 45);
  await expectPinAtQuoteAnchor(page, mark);

  const { lastTop } = await quoteAnchorGeometry(mark);
  // Model an offset visual viewport whose safe top clips the normal pin
  // position, while the final text fragment itself is still visible.
  await page.evaluate((lastTop) => {
    Object.defineProperty(window.visualViewport!, "offsetTop", { configurable: true, value: lastTop - 17 });
    window.visualViewport!.dispatchEvent(new Event("scroll"));
  }, lastTop);
  await expect(page.locator(".quoteReplyPin")).toBeVisible();
  expect((await quoteAnchorGeometry(mark)).expectedY).toBe(lastTop - 5);
  await expectPinAtQuoteAnchor(page, mark);
});

test("an active code comment survives asynchronous source replacement", async ({ page }) => {
  const code = page.locator(".message.assistant pre code").first();
  await selectText(page, code, "updateMarkdown()");
  await page.keyboard.press(".");
  const input = page.getByRole("textbox", { name: "Question for quote 1" });
  await input.fill(question);
  await input.focus();
  await code.evaluate((el) => { el.textContent = el.textContent; });
  await expect(page.locator(".quoteReplyMark")).toHaveCount(1);
  await expect(input).toHaveValue(question);
  await expect(input).toBeFocused();
  await expect(page.locator(".quoteFootnote.editing.open")).toHaveCount(1);
});

test("quote editor fits an offset visual viewport when the keyboard opens", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await selectText(page, page.locator("td").filter({ hasText: "bounded cadence" }), "bounded cadence");
  await page.keyboard.press(".");
  const input = page.getByRole("textbox", { name: "Question for quote 1" });
  await input.fill(Array.from({ length: 18 }, () => question).join("\n"));
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    // Model a mobile keyboard without resizing the larger layout viewport.
    for (const [key, value] of Object.entries({ height: 300, width: 350, offsetTop: 80, offsetLeft: 20 })) {
      Object.defineProperty(viewport, key, { configurable: true, value });
    }
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
  });
  const note = page.locator(".quoteFootnote.open");
  await expect.poll(async () => {
    const b = await note.boundingBox();
    return !!b && b.x >= 32 && b.y >= 92 && b.x + b.width <= 358 && b.y + b.height <= 368;
  }).toBe(true);
  await expect(input).toBeFocused();
  const confirm = page.getByRole("button", { name: "Confirm question" });
  await expect(confirm).toBeInViewport();
  await confirm.click();
  await expect(input).toBeHidden();
});

for (const panel of ["session", "preferences"] as const) {
  test(`unfinished quote editor stays below the full-screen ${panel} panel`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await selectText(page, page.locator("td").filter({ hasText: "bounded cadence" }), "bounded cadence");
    await page.keyboard.press(".");
    const input = page.getByRole("textbox", { name: "Question for quote 1" });
    await input.fill(question);
    if (panel === "session") await page.locator("#sessionButton").click();
    else await page.locator("#settingsButton").evaluate((button: HTMLButtonElement) => button.click());
    const overlay = page.locator(panel === "session" ? "#sessionDrawer" : "#settingsPanel");
    await expect(overlay).toBeVisible();
    // The portal must neither paint nor intercept clicks above the panel.
    const note = page.locator(".quoteFootnote.editing.open");
    await expect.poll(() => note.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      return !!top?.closest(".appSidePanel");
    })).toBe(true);
    await expect(input).toHaveValue(question);
  });
}

test("short transcript bands retain a usable quote editor", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 360 });
  await selectText(page, page.locator("td").filter({ hasText: "bounded cadence" }), "bounded cadence");
  await page.keyboard.press(".");
  const input = page.getByRole("textbox", { name: "Question for quote 1" });
  await input.fill(question);
  await page.locator("#messages").evaluate((element: HTMLElement) => {
    element.style.height = "72px";
    element.style.alignSelf = "start";
  });
  await expect.poll(async () => (await input.boundingBox())?.height || 0).toBeGreaterThan(68);
  const confirm = page.getByRole("button", { name: "Confirm question" });
  await expect.poll(() => confirm.evaluate((element) => {
    const b = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
  })).toBe(true);
  await confirm.click();
  await expect(input).toBeHidden();
});

test("bottom-anchored editors and saved notes remain above the composer", async ({ page }) => {
  await selectText(page, page.locator(".message.assistant > .body > p").last(), "Additional context makes the transcript scrollable.");
  await page.keyboard.press(".");
  const input = page.getByRole("textbox", { name: "Question for quote 1" });
  await input.fill(question);
  const mark = page.locator(".quoteReplyMark");
  await mark.evaluate((element) => element.scrollIntoView({ block: "end" }));
  const note = page.locator(".quoteFootnote.open");
  const confirm = page.getByRole("button", { name: "Confirm question" });
  await expect.poll(() => confirm.evaluate((element) => {
    const b = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
  })).toBe(true);
  await confirm.click();
  await expect(input).toBeHidden();
  await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
  await mark.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.locator(".quoteReplyPin").click();
  await expect(note).toBeVisible();
  await expect.poll(async () => {
    const [n, transcript] = await Promise.all([note.boundingBox(), page.locator("#messages").boundingBox()]);
    return !!n && !!transcript && n.y >= transcript.y && n.y + n.height <= transcript.y + transcript.height;
  }).toBe(true);
  const edit = page.getByRole("button", { name: "Edit question" });
  expect(await edit.evaluate((element) => {
    const b = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
  })).toBe(true);
  await edit.click();
  await expect(input).toBeFocused();
});

test("quote summary stacks above transcript portals and dismisses outside", async ({ page }) => {
  await selectText(page, page.locator("td").filter({ hasText: "bounded cadence" }), "bounded cadence");
  await page.keyboard.press(".");
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill(question);
  await page.getByRole("button", { name: "Confirm question" }).click();
  await expect(page.locator(".quoteFootnote.editing")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
  const pin = page.locator(".quoteReplyPin");
  await expect(pin).toBeVisible();
  await page.locator(".quoteReplySummaryButton").click();
  await expect(page.locator(".quoteReplySummaryPopover")).toBeVisible();
  expect(await page.locator(".quoteReplySummaryPopover").evaluate((popover) => {
    const pin = document.querySelector<HTMLElement>(".quoteReplyPin")!;
    const row = popover.querySelector("button")!.getBoundingClientRect();
    const saved = pin.style.cssText;
    // Force geometric overlap to test stacking, regardless of source scrolling.
    pin.style.left = `${row.left + row.width / 2 - 10}px`;
    pin.style.top = `${row.top + row.height / 2 - 10}px`;
    const top = document.elementFromPoint(row.left + row.width / 2, row.top + row.height / 2);
    pin.style.cssText = saved;
    return !!top && popover.contains(top);
  })).toBe(true);
  await page.locator("#messages").click({ position: { x: 5, y: 5 } });
  await expect(page.locator(".quoteReplySummaryPopover")).toBeHidden();
  await expect(pin).toBeVisible();
});

for (const overlay of ["context", "slash commands", "jump button", "workspace trust"] as const) {
  test(`${overlay} stacks above quote pins`, async ({ page }) => {
    await selectText(page, page.locator("td").filter({ hasText: "bounded cadence" }), "bounded cadence");
    await page.keyboard.press(".");
    await page.getByRole("textbox", { name: "Question for quote 1" }).fill(question);
    await page.getByRole("button", { name: "Confirm question" }).click();
    await expect(page.locator(".quoteFootnote.editing")).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveClass(/quoteReplyTransition/);
    let target: Locator;
    if (overlay === "context") {
      await page.locator("#contextMeter").click();
      target = page.locator("#contextMeterPopover");
    } else if (overlay === "slash commands") {
      await page.locator("#prompt").fill("/");
      target = page.locator("#slashCommands");
    } else {
      target = page.locator(overlay === "jump button" ? ".jumpToLatestButton" : "#workspaceExtensionTrustNotice");
      // Exercise the real component's CSS independently of streaming/trust
      // setup: this test owns presentation, not those components' state machines.
      await target.evaluate((element: HTMLElement) => { element.hidden = false; });
    }
    await expect(target).toBeVisible();
    expect(await target.evaluate((element) => {
      const pin = document.querySelector<HTMLElement>(".quoteReplyPin")!;
      const bounds = element.getBoundingClientRect();
      const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2;
      const saved = pin.style.cssText;
      pin.hidden = false;
      pin.style.left = `${x - 10}px`;
      pin.style.top = `${y - 10}px`;
      const top = document.elementFromPoint(x, y);
      pin.style.cssText = saved;
      return !!top && element.contains(top);
    })).toBe(true);
  });
}

test("selected-quote shortcut is documented and blocked by shortcut help", async ({ page }) => {
  await page.keyboard.press("Control+/");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Reply to selected assistant text");
  await selectText(page, page.locator("td").filter({ hasText: "bounded cadence" }), "bounded cadence");
  await page.locator("body").dispatchEvent("keydown", { key: "." });
  await expect(page.locator(".quoteFootnote")).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test("unresolved old quote does not rescan during another message's streaming", async ({ page }) => {
  await selectText(page, page.locator("td").filter({ hasText: "bounded cadence" }), "bounded cadence");
  await page.keyboard.press(".");
  await page.getByRole("textbox", { name: "Question for quote 1" }).fill(question);
  await page.locator(".message.assistant > .body").evaluate((body) => {
    const original = body.querySelectorAll.bind(body);
    body.querySelectorAll = ((selector: string) => {
      body.dataset.quoteScans = String(Number(body.dataset.quoteScans || 0) + 1);
      return original(selector);
    }) as typeof body.querySelectorAll;
    body.textContent = "The original quote is no longer present.";
  });
  const source = page.locator('.message.assistant[data-entry-id="quote-layout-source"] > .body');
  await expect.poll(() => source.getAttribute("data-quote-scans")).not.toBeNull();
  await source.evaluate((body) => { body.dataset.quoteScans = "0"; });
  await page.evaluate(async () => {
    const message = document.createElement("div");
    message.className = "message assistant";
    message.dataset.entryId = "unrelated-stream";
    const body = document.createElement("div");
    body.className = "body";
    message.append(body);
    document.querySelector("#messages")!.append(message);
    for (let index = 0; index < 8; index++) {
      body.append(document.createTextNode("next chunk "));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  });
  await expect(source).toHaveAttribute("data-quote-scans", "0");
});

test("right artifact panel remains a separate, non-commentable surface", async ({ page }) => {
  await page.locator(".artifactPreview--markdown").scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Open in Artifacts panel" }).click();
  const paragraph = page.locator("#artifactBrowserPreviewBody p").first();
  await expect(paragraph).toBeVisible();
  await selectText(page, paragraph, "markdown");
  await paragraph.dispatchEvent("pointerup");
  await expect(page.locator(".quoteSelectionToolbar")).toBeHidden();
  await page.keyboard.press(".");
  await expect(page.locator(".quoteFootnote")).toHaveCount(0);
});
