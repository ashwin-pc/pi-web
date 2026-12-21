import { expect, test, type Page } from "@playwright/test";
const suggestedPrompt = "Inspect the next open task and suggest a small next step.";
const suggestedLabel = "Next step";

const strip = (page: Page) => page.locator("#composerSuggestions");
const chips = (page: Page) => strip(page).locator(".composerSuggestionChip");
const contribution = (key: string) => ({ version: 1, key, slot: "composer-suggestion", kind: "rendered", title: key });
async function update(page: Page, key: string) {
  await page.request.post("/api/mock/event", { data: { type: "web_contribution_updated", sessionId: "mock-current", key } });
}
async function recentTranscript(page: Page) {
  await page.route("**/api/messages**", route => route.fulfill({ json: { ok: true, messages: [{ entryId: "recent", role: "assistant", text: "Ready.", timestamp: Date.now() }] } }));
}
async function offerSuggestion(page: Page) {
  await page.request.post("/api/mock/state", { data: { webContributions: [contribution("fixture")] } });
  await page.route("**/api/web-contributions/invoke", route => route.fulfill({ json: {
    ok: true, suggestions: [{ label: suggestedLabel, prompt: suggestedPrompt }],
  } }));
}
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test("a contributed prompt fills, never sends, hides for custom input, and remembers dismissal", async ({ page }) => {
  await offerSuggestion(page);
  let sent = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/prompt") sent++; });
  await page.goto("/");
  await expect(chips(page)).toHaveText([suggestedLabel]);
  await chips(page).click();
  await expect(page.locator("#prompt")).toHaveValue(suggestedPrompt);
  await expect(chips(page)).toHaveAttribute("aria-pressed", "true");
  expect(sent).toBe(0);
  await page.locator("#prompt").fill("My own prompt");
  await expect(strip(page)).toBeHidden();
  await page.locator("#prompt").fill("");
  await expect(chips(page)).toHaveAttribute("aria-pressed", "false");
  await strip(page).getByRole("button", { name: "Hide suggestions" }).click();
  await expect(strip(page)).toContainText("Hidden until this session changes");
  await strip(page).getByRole("button", { name: "Undo" }).click();
  await expect(chips(page)).toHaveText([suggestedLabel]);
  await strip(page).getByRole("button", { name: "Hide suggestions" }).click();
  await page.reload();
  await expect(strip(page)).toHaveAttribute("data-ready", "true");
  await expect(strip(page)).toBeHidden();
});

test("absent sources have no layout row", async ({ page }) => {
  await recentTranscript(page);
  await page.goto("/");
  await expect(strip(page)).toHaveAttribute("data-ready", "true");
  await expect(strip(page)).toBeHidden();
  expect(await strip(page).evaluate(element => element.getBoundingClientRect().height)).toBe(0);
});

test("hidden strip rerenders do not repin a growing transcript", async ({ page }) => {
  await recentTranscript(page);
  await page.goto("/");
  await expect(strip(page)).toHaveAttribute("data-ready", "true");
  await expect(strip(page)).toBeHidden();
  const scrollTop = await page.evaluate(async () => {
    // Flush startup frames, then recreate a short transcript growing in the
    // same frame as a no-op strip render (for example a metadata refresh).
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const transcript = document.querySelector<HTMLElement>("#messages")!;
    transcript.scrollTop = 0;
    document.querySelector<HTMLTextAreaElement>("#prompt")!
      .dispatchEvent(new Event("input", { bubbles: true }));
    const content = document.createElement("div");
    content.style.height = `${transcript.clientHeight * 3}px`;
    content.style.flex = "none";
    transcript.append(content);
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return { top: transcript.scrollTop, overflows: transcript.scrollHeight > transcript.clientHeight };
  });
  expect(scrollTop.overflows).toBe(true);
  expect(scrollTop.top).toBe(0);
});

test("empty sources have no layout row", async ({ page }) => {
  await page.request.post("/api/mock/state", { data: { webContributions: [contribution("empty")] } });
  let pulls = 0;
  await page.route("**/api/web-contributions/invoke", route => {
    pulls++;
    return route.fulfill({ json: { ok: true, suggestions: [] } });
  });
  await page.goto("/");
  await expect.poll(() => pulls).toBe(1);
  await expect(strip(page)).toBeHidden();
  expect(await strip(page).evaluate(element => element.getBoundingClientRect().height)).toBe(0);
});

test("sources are ordered, capped per source, and pulled once", async ({ page }) => {
  await page.request.post("/api/mock/state", { data: { webContributions: [contribution("one"), contribution("two"), contribution("empty")] } });
  const pulls: string[] = [];
  await page.route("**/api/web-contributions/invoke", route => {
    const input = route.request().postDataJSON(); pulls.push(input.key);
    expect(input.event).toEqual({ action: "suggest" });
    const labels = input.key === "one" ? ["First"] : input.key === "two" ? ["Second", "Third", "Excluded"] : [];
    return route.fulfill({ json: { ok: true, suggestions: labels.map(label => ({ label, prompt: label })) } });
  });
  await page.goto("/");
  await expect(chips(page)).toHaveText(["First", "Second", "Third"]);
  expect(pulls.sort()).toEqual(["empty", "one", "two"]);
});

test("dynamic updates add, replace, and remove suggestions without reloading", async ({ page }) => {
  await recentTranscript(page);
  await page.request.post("/api/mock/state", { data: { webContributions: [contribution("dynamic")] } });
  let labels: string[] = [], pulls = 0;
  await page.route("**/api/web-contributions/invoke", route => {
    pulls++; return route.fulfill({ json: { ok: true, suggestions: labels.map(label => ({ label, prompt: label })) } });
  });
  await page.goto("/");
  await expect.poll(() => pulls).toBe(1);
  await expect(strip(page)).toBeHidden();
  labels = ["Fix build"]; await update(page, "dynamic");
  await expect(chips(page)).toHaveText(labels);
  labels = ["Run checks", "Inspect output"]; await update(page, "dynamic");
  await expect(chips(page)).toHaveText(labels);
  labels = []; await update(page, "dynamic");
  await expect.poll(() => pulls).toBe(4);
  await expect(strip(page)).toBeHidden();
  labels = ["Return"]; await update(page, "dynamic");
  await expect(chips(page)).toHaveText(labels);
  await page.request.post("/api/mock/state", { data: { webContributions: [] } });
  await page.request.post("/api/mock/event", { data: { type: "web_contributions_changed", sessionId: "mock-current" } });
  await expect(strip(page)).toBeHidden();
});

test("during turns only explicitly invalidated sources return, over repeated turns", async ({ page }) => {
  await recentTranscript(page);
  await page.request.post("/api/mock/state", { data: { webContributions: [contribution("a"), contribution("b")] } });
  const pulls: string[] = [];
  await page.route("**/api/web-contributions/invoke", route => {
    const { key } = route.request().postDataJSON(); pulls.push(key);
    return route.fulfill({ json: { ok: true, suggestions: [{ label: key, prompt: key }] } });
  });
  await page.goto("/");
  await expect(chips(page)).toHaveText(["a", "b"]);
  for (const key of ["a", "b"]) {
    await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "agent_start" } } });
    await expect(strip(page)).toBeHidden();
    const count = pulls.length;
    await update(page, key);
    await page.waitForTimeout(100);
    expect(pulls.length).toBe(count);
    await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "agent_end", messages: [] } } });
    await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "agent_settled" } } });
    await expect(chips(page)).toHaveText([key]);
    expect(pulls.length).toBe(count + 1);
  }
});

test("aborted compaction does not suppress a later unobserved transcript change", async ({ page }) => {
  let entryId = "before-compaction", label = "Before compaction", pulls = 0;
  await page.route("**/api/messages**", route => route.fulfill({ json: {
    ok: true, messages: [{ entryId, role: "assistant", text: "Ready.", timestamp: Date.now() }],
  } }));
  await page.request.post("/api/mock/state", { data: { webContributions: [contribution("compaction")] } });
  await page.route("**/api/web-contributions/invoke", route => {
    pulls++;
    return route.fulfill({ json: { ok: true, suggestions: [{ label, prompt: label }] } });
  });
  await page.goto("/");
  await expect(chips(page)).toHaveText([label]);
  expect(pulls).toBe(1);
  await page.request.post("/api/mock/event", { data: {
    type: "agent_event", sessionId: "mock-current", event: { type: "compaction_start", reason: "manual" },
  } });
  await expect(strip(page)).toBeHidden();
  await page.request.post("/api/mock/event", { data: {
    type: "agent_event", sessionId: "mock-current", event: { type: "compaction_end", reason: "manual", aborted: true },
  } });
  await expect(page.locator("#messages")).toContainText("Compaction cancelled.");
  expect(pulls).toBe(1);
  entryId = "changed-on-another-device";
  label = "After external change";
  await page.request.post("/api/mock/event", { data: {
    type: "state_changed", sessionId: "mock-current", sourceClientId: "another-device",
  } });
  await expect(chips(page)).toHaveText([label]);
  expect(pulls).toBe(2);
});

test("keyboard selection and Escape dismissal preserve usable focus", async ({ page }) => {
  test.skip(test.info().project.name === "mobile", "Touch avoids keyboard focus");
  await offerSuggestion(page);
  await page.goto("/");
  await chips(page).focus(); await page.keyboard.press("Enter");
  await expect(page.locator("#prompt")).toHaveValue(suggestedPrompt);
  await chips(page).focus(); await page.keyboard.press("Escape");
  await expect(strip(page).getByRole("button", { name: "Undo" })).toBeFocused();
});

test("source updates preserve strip focus by prompt and keep Escape usable", async ({ page }) => {
  await recentTranscript(page);
  await page.request.post("/api/mock/state", { data: { webContributions: [contribution("focus")] } });
  let label = "Initial suggestion", offer = true;
  await page.route("**/api/web-contributions/invoke", route => route.fulfill({ json: {
    ok: true, suggestions: offer ? [{ label, prompt: "Stable prompt identity" }] : [],
  } }));
  await page.goto("/");
  await expect(chips(page)).toHaveText([label]);
  await chips(page).focus();
  label = "Renamed suggestion";
  await update(page, "focus");
  await expect(chips(page)).toHaveText([label]);
  await expect(chips(page)).toBeFocused();
  await strip(page).getByRole("button", { name: "Hide suggestions" }).focus();
  label = "Updated again";
  await update(page, "focus");
  await expect(chips(page)).toHaveText([label]);
  await expect(strip(page).getByRole("button", { name: "Hide suggestions" })).toBeFocused();
  await page.keyboard.press("Escape");
  const undo = strip(page).getByRole("button", { name: "Undo" });
  await expect(undo).toBeFocused();
  const previousUndo = await undo.elementHandle();
  await update(page, "focus");
  await expect.poll(() => previousUndo!.evaluate(element => element.isConnected)).toBe(false);
  await expect(undo).toBeFocused();
  await undo.click();
  await page.locator("#prompt").focus();
  label = "No stolen focus";
  await update(page, "focus");
  await expect(chips(page)).toHaveText([label]);
  await expect(page.locator("#prompt")).toBeFocused();
  await chips(page).focus();
  offer = false;
  await update(page, "focus");
  await expect(strip(page)).toBeHidden();
});

test("touch downward drag dismisses only after threshold and never selects", async ({ page }) => {
  await offerSuggestion(page);
  await page.goto("/");
  await expect(chips(page)).toBeVisible();
  for (const distance of [12, 40]) {
    await chips(page).evaluate((element, dy) => {
      element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientX: 30, clientY: 10 }));
      element.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "touch", clientX: 30, clientY: 10 + dy }));
      element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", clientX: 30, clientY: 10 + dy }));
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }, distance);
    await expect(page.locator("#prompt")).toHaveValue("");
    if (distance === 12) await expect(chips(page)).toBeVisible();
    else await expect(strip(page)).toContainText("Hidden until this session changes");
  }
});

test("short suggestion and adjacent close stay compact in every density without masks", async ({ page }) => {
  await offerSuggestion(page);
  await page.goto("/");
  await expect(chips(page)).toHaveText([suggestedLabel]);
  for (const density of ["minimal", "compact", "comfortable"]) {
    await page.locator("html").evaluate((element, value) => { element.dataset.density = value; }, density);
    const geometry = await strip(page).evaluate(element => {
      const chip = element.querySelector(".composerSuggestionChip")!.getBoundingClientRect();
      const close = element.querySelector(".composerSuggestionsClose")!.getBoundingClientRect();
      const row = element.querySelector(".composerSuggestionChips")!;
      return {
        chipHeight: chip.height, closeHeight: close.height,
        gap: close.left - chip.right, rowWidth: row.getBoundingClientRect().width, chipWidth: chip.width,
        mask: getComputedStyle(row).maskImage,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    const expectedHeight = density === "comfortable" ? 28 : 24;
    expect(geometry.chipHeight).toBe(expectedHeight);
    expect(geometry.closeHeight).toBe(expectedHeight);
    expect(geometry.gap).toBeCloseTo(8, 0);
    expect(geometry.rowWidth).toBeCloseTo(geometry.chipWidth, 0);
    expect(geometry.mask).toBe("none");
    expect(geometry.overflow).toBe(false);
  }
});

test("long labels scroll without masks or page overflow and keep close reachable", async ({ page }) => {
  await page.request.post("/api/mock/state", { data: { webContributions: [contribution("a"), contribution("b"), contribution("c")] } });
  await page.route("**/api/web-contributions/invoke", route => {
    const { key } = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, suggestions: [1, 2].map(n => ({ label: `${key}${n} ${"long label ".repeat(8)}`, prompt: `${key}${n}` })) } });
  });
  await page.goto("/");
  await expect(chips(page)).toHaveCount(6);
  const row = strip(page).locator(".composerSuggestionChips");
  await expect.poll(() => row.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  for (const end of [false, true, false]) {
    await row.evaluate((element, atEnd) => { element.scrollLeft = atEnd ? element.scrollWidth : 0; }, end);
    expect(await row.evaluate(element => getComputedStyle(element).maskImage)).toBe("none");
    expect(await row.evaluate(element => element.scrollLeft > 0)).toBe(end);
    await expect(strip(page).getByRole("button", { name: "Hide suggestions" })).toBeInViewport();
  }
  await chips(page).last().click();
  const geometry = await strip(page).evaluate(async element => {
    // The click replaces the chip row. suggestionView reveals the selection in
    // its next animation frame; measure that first rendered layout, not the reset scrollLeft.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const section = element.getBoundingClientRect();
    const row = element.querySelector(".composerSuggestionChips")!.getBoundingClientRect();
    const last = element.querySelector('[aria-pressed="true"]')!.getBoundingClientRect();
    const close = element.querySelector(".composerSuggestionsClose")!.getBoundingClientRect();
    return {
      height: section.height,
      fits: last.left >= row.left - 1 && last.right <= row.right + 1,
      closeFits: close.left >= row.right && close.right <= section.right + 1,
      overflow: document.documentElement.scrollWidth > innerWidth,
      mask: getComputedStyle(element.querySelector(".composerSuggestionChips")!).maskImage,
    };
  });
  expect(geometry.height).toBeLessThanOrEqual(34);
  expect(geometry.fits).toBe(true);
  expect(geometry.closeFits).toBe(true);
  expect(geometry.overflow).toBe(false);
  expect(geometry.mask).toBe("none");
});
