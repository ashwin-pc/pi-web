import { expect, test, type Page } from "@playwright/test";

const explain = { version: 1, key: "fixture.explain", slot: "tool-action", kind: "rendered", title: "Explain", icon: "sparkles", match: { tools: ["bash"] } };
const inspect = { version: 1, key: "fixture.inspect", slot: "tool-action", kind: "rendered", title: "Inspect command", label: "Inspect command", icon: "search" };
const improve = { version: 1, key: "fixture.improve", slot: "tool-action", kind: "rendered", title: "Suggest improvements", label: "Suggest improvements", icon: "sparkles" };
const command = "git status --short && npm test";
const messages = [
  { role: "user", entryId: "u1", text: "Is the tree clean?" },
  // A call without arguments has no Arguments row in any density.
  { role: "toolResult", toolName: "status", toolCallId: "status-1", text: "idle", toolArgs: {} },
  { role: "toolResult", toolName: "read", toolCallId: "read-1", text: "contents", toolArgs: { path: "README.md" } },
  { role: "toolResult", toolName: "bash", toolCallId: "bash-1", text: "nothing to commit", toolArgs: { command } },
  { role: "assistant", entryId: "a1", text: "The tree is clean." },
];
const bash = (page: Page) => page.locator('.toolCard[data-tool-call-id="bash-1"]');
const read = (page: Page) => page.locator('.toolCard[data-tool-call-id="read-1"]');
const status = (page: Page) => page.locator('.toolCard[data-tool-call-id="status-1"]');
const actions = (card: ReturnType<typeof bash>) => card.locator(".toolCardActions .toolCardAction:visible");
const answer = (card: ReturnType<typeof bash>) => card.locator(".toolCardActionResult");

/** Fix the density and the transcript, publish the actions, and count the calls made to each action. */
async function open(page: Page, options: { density?: string; contributions?: unknown[]; transcript?: unknown[]; reply?: (key: string, call: number) => Promise<object> | object } = {}) {
  const calls: Array<{ key: string; context: any }> = [];
  // Density is global on the shared mock server; pin it for this page.
  await page.route("**/api/settings", route => route.request().method() === "GET"
    ? route.fulfill({ json: { settings: { appearance: { density: options.density ?? "compact" } } } })
    : route.continue());
  await page.route("**/api/messages?*", route => route.fulfill({ json: { ok: true, messages: options.transcript ?? messages } }));
  await page.route("**/api/web-contributions/invoke", async route => {
    const body = route.request().postDataJSON();
    if (body.slot !== "tool-action") return route.fallback();
    calls.push({ key: body.key, context: body.event.context });
    const reply = await (options.reply?.(body.key, calls.length) ?? { ok: true, markdown: `Checks the tree, then runs the **tests** (${body.key}).` });
    await route.fulfill({ status: "error" in reply ? 500 : 200, json: reply });
  });
  await page.request.post("/api/mock/state", { data: { webContributions: options.contributions ?? [explain] } });
  await page.goto("/");
  await expect(bash(page)).toBeVisible();
  if ((options.density ?? "compact") !== "comfortable") await bash(page).locator(".toolCardExpandToggle").click();
  return calls;
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test("an action answers inside the card of a matching tool call, and its button toggles the kept answer", async ({ page }) => {
  const calls = await open(page);
  // Only the matching tool gets the button, and a collapsed card shows none.
  await read(page).locator(".toolCardExpandToggle").click();
  await expect(read(page).locator(".toolCardSummary")).toBeVisible();
  await expect(read(page).locator(".toolCardAction")).toHaveCount(0);
  const button = actions(bash(page));
  await expect(button).toHaveCount(1);
  await expect(button).toHaveAttribute("title", "Explain");
  await expect(button).toHaveAccessibleName("Explain");
  // Icon-only: no text, and the row keeps its height.
  await expect(button).toHaveText("");
  await expect(button.locator("svg")).toBeVisible();
  expect(calls).toHaveLength(0);

  await button.click();
  await expect(answer(bash(page))).toHaveAttribute("data-status", "done");
  await expect(answer(bash(page)).locator(".toolCardActionResultTitle")).toHaveText("Explain");
  await expect(answer(bash(page)).locator("strong")).toHaveText("tests");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  // The browser names the call by id only; the server reads the call from the session.
  expect(calls).toEqual([{ key: "fixture.explain", context: { toolCallId: "bash-1" } }]);
  // The button lies over the Arguments row without being part of it: pressing it
  // does not fold the row, and the row's own button holds no other button.
  await expect(bash(page).locator(".toolCardArgs")).toBeVisible();
  await expect(bash(page).locator(".toolCardSummary button")).toHaveCount(0);
  // It starts where the label ends, and the row keeps the height it has without buttons.
  const [label, group, plain] = await Promise.all([
    bash(page).locator(".toolCardSummary").evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect().toJSON(); }),
    bash(page).locator(".toolCardDetails > .toolCardActions").boundingBox(),
    read(page).locator(".toolCardSummary").boundingBox(),
  ]);
  const first = (await button.boundingBox())!;
  expect(first.x).toBeGreaterThanOrEqual(label.right);
  expect(first.x - label.right).toBeLessThan(16);
  expect(group!.height).toBe(plain!.height);
  // The label still folds the row, which hides the buttons with the arguments.
  await bash(page).locator(".toolCardDetails > .toolCardSummary").click();
  await expect(bash(page).locator(".toolCardArgs")).toBeHidden();
  await expect(button).toBeHidden();
  await bash(page).locator(".toolCardDetails > .toolCardSummary").click();
  await expect(button).toBeVisible();

  // The button hides the answer; choosing it again shows the kept answer with no new call.
  await button.click();
  await expect(answer(bash(page))).toHaveCount(0);
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await button.click();
  await expect(answer(bash(page))).toHaveAttribute("data-status", "done");
  await answer(bash(page)).getByRole("button", { name: "Hide" }).click();
  await expect(answer(bash(page))).toHaveCount(0);
  await expect(button).toBeFocused();
  expect(calls).toHaveLength(1);
});

test("the button holds still when the answer opens, and an open answer survives a redraw", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  // A card with a long command and output, followed by more transcript, so the page scrolls.
  const longCommand = Array.from({ length: 14 }, (_, index) => `gh pr checks ${300 + index} 2>&1 | rg -v "pass" | cut -c1-120`).join("; ");
  const transcript = [
    messages[0],
    { ...messages.find(message => message.toolCallId === "bash-1"), text: "ok\n".repeat(12), toolArgs: { command: longCommand } },
    { role: "assistant", entryId: "a1", text: "Done. ".repeat(60) },
  ];
  const calls = await open(page, { transcript, reply: async key => { await gate; return { ok: true, markdown: `Answer from ${key}.\n\n1. One\n2. Two\n3. Three` }; } });
  const button = actions(bash(page));
  // The hard case: the button at the top of a transcript scrolled to its end, where
  // the browser would rather keep the content below the new answer in place.
  await button.evaluate(node => node.scrollIntoView({ block: "start" }));
  const before = await button.boundingBox();
  await button.click();
  await expect(answer(bash(page))).toHaveAttribute("data-status", "loading");
  await expect(button).toHaveAttribute("aria-busy", "true");
  // A second press at the same point must reach the same button.
  expect(await button.boundingBox()).toEqual(before);
  release();
  await expect(answer(bash(page))).toHaveAttribute("data-status", "done");
  expect(await button.boundingBox()).toEqual(before);

  // History is redrawn as new card elements; the answer belongs to the tool call.
  const first = await bash(page).elementHandle();
  const refetched = page.waitForResponse(response => response.url().includes("/api/messages?"));
  await page.request.post("/api/mock/event", { data: { type: "state_changed", sessionId: "mock-current" } });
  await refetched;
  await expect.poll(() => first!.evaluate(node => node.isConnected)).toBe(false);
  await expect(answer(bash(page))).toContainText("Answer from fixture.explain.");
  await expect(actions(bash(page))).toHaveAttribute("aria-pressed", "true");
  expect(calls).toHaveLength(1);
});

test("hiding while loading cancels, a failure can be retried, and each action keeps its own answer", async ({ page }) => {
  let fail = true;
  let release: (() => void) | undefined;
  const calls = await open(page, {
    contributions: [explain, { ...inspect, label: "Inspect" }],
    reply: async (key, call) => {
      if (call === 1) await new Promise<void>(resolve => { release = resolve; });
      if (key === "fixture.explain" && fail) return { ok: false, error: "The model did not answer in 30 seconds." };
      return { ok: true, markdown: `Answer from ${key}.` };
    },
  });
  const [explainButton, inspectButton] = [actions(bash(page)).nth(0), actions(bash(page)).nth(1)];
  await expect(inspectButton).toHaveText("Inspect");

  await explainButton.click();
  await expect(answer(bash(page))).toHaveAttribute("data-status", "loading");
  await answer(bash(page)).getByRole("button", { name: "Hide" }).click();
  await expect(answer(bash(page))).toHaveCount(0);
  release?.();

  await explainButton.click();
  await expect(answer(bash(page))).toHaveAttribute("data-status", "error");
  await expect(answer(bash(page)).getByRole("alert")).toHaveText("The model did not answer in 30 seconds.");
  fail = false;
  await answer(bash(page)).getByRole("button", { name: "Try again" }).click();
  await expect(answer(bash(page))).toContainText("Answer from fixture.explain.");

  // Another action replaces the answer on screen; both stay kept.
  await inspectButton.click();
  await expect(answer(bash(page))).toContainText("Answer from fixture.inspect.");
  await expect(explainButton).toHaveAttribute("aria-pressed", "false");
  const made = calls.length;
  await explainButton.click();
  await expect(answer(bash(page))).toContainText("Answer from fixture.explain.");
  await inspectButton.click();
  await expect(answer(bash(page))).toContainText("Answer from fixture.inspect.");
  expect(calls).toHaveLength(made);
});

test("several labelled actions stay inside the card, and the answer never widens the page", async ({ page }) => {
  await open(page, {
    contributions: [{ ...explain, label: "Explain command" }, inspect, improve],
    reply: () => ({ ok: true, markdown: `| ${Array.from({ length: 8 }, (_, index) => `Column ${index}`).join(" | ")} |\n|${" --- |".repeat(8)}\n| ${Array.from({ length: 8 }, () => "value").join(" | ")} |\n\n\`\`\`\n${"x".repeat(300)}\n\`\`\`` }),
  });
  for (const density of ["compact", "comfortable"]) {
    if (density === "comfortable") {
      await page.evaluate(() => { document.documentElement.dataset.density = "comfortable"; });
    }
    const card = await bash(page).boundingBox();
    await expect(actions(bash(page))).toHaveCount(3);
    for (const box of await actions(bash(page)).evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().toJSON()))) {
      expect(box.left).toBeGreaterThanOrEqual(card!.x);
      expect(box.right).toBeLessThanOrEqual(card!.x + card!.width + 0.5);
      expect(box.width).toBeGreaterThan(16);
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.density = "compact"; });
  await actions(bash(page)).first().click();
  await expect(answer(bash(page))).toHaveAttribute("data-status", "done");
  // A wide table scrolls inside the answer. A heading may wrap between its two words, never inside one.
  expect(await answer(bash(page)).locator("th").first().evaluate(cell => cell.getBoundingClientRect().height)).toBeLessThan(60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const box = await answer(bash(page)).boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 0.5);
});

test("comfortable density, which has no Arguments row, offers the action in the card header", async ({ page }) => {
  const calls = await open(page, { density: "comfortable" });
  await expect(bash(page).locator(".toolCardSummary")).toBeHidden();
  const button = bash(page).locator(".toolCardHeader .toolCardAction");
  await expect(button).toBeVisible();
  await expect(read(page).locator(".toolCardAction")).toHaveCount(0);
  await button.click();
  await expect(answer(bash(page))).toHaveAttribute("data-status", "done");
  expect(calls).toHaveLength(1);
  const [card, shown] = [await bash(page).boundingBox(), await answer(bash(page)).boundingBox()];
  expect(shown!.width).toBeCloseTo(card!.width, 0);
});

test("keyboard: the button is reachable, and focus stays in the card after hiding", async ({ page, isMobile }) => {
  test.skip(isMobile, "Keyboard focus order is a desktop concern.");
  await open(page);
  const button = actions(bash(page));
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(answer(bash(page))).toHaveAttribute("data-status", "done");
  await answer(bash(page)).getByRole("button", { name: "Hide" }).focus();
  await page.keyboard.press("Enter");
  await expect(answer(bash(page))).toHaveCount(0);
  await expect(button).toBeFocused();
  // With the Arguments row folded no action button is on screen, so focus falls back to that row.
  await page.keyboard.press("Enter");
  await expect(answer(bash(page))).toHaveAttribute("data-status", "done");
  await bash(page).locator(".toolCardDetails > .toolCardSummary").click();
  await expect(button).toBeHidden();
  await answer(bash(page)).getByRole("button", { name: "Hide" }).focus();
  await page.keyboard.press("Enter");
  await expect(answer(bash(page))).toHaveCount(0);
  await expect(bash(page).locator(".toolCardDetails > .toolCardSummary")).toBeFocused();
});

test("a card without an Arguments row offers the action in its header, and opening the answer unfolds the card", async ({ page }) => {
  const calls = await open(page, { contributions: [{ ...inspect, label: "Inspect" }] });
  await expect(status(page).locator(".toolCardSummary")).toHaveCount(0);
  await expect(status(page)).toHaveClass(/toolCard--compactCollapsed/);
  const button = status(page).locator(".toolCardHeader .toolCardAction");
  await expect(button).toBeVisible();
  // A card that has the row keeps its header clear.
  await expect(bash(page).locator(".toolCardHeader .toolCardAction")).toBeHidden();
  await button.click();
  await expect(answer(status(page))).toBeVisible();
  await expect(answer(status(page))).toContainText("fixture.inspect");
  await expect(status(page)).not.toHaveClass(/toolCard--compactCollapsed/);
  expect(calls).toEqual([{ key: "fixture.inspect", context: { toolCallId: "status-1" } }]);
});

test("on a touch screen a swipe to the left hides the answer, and a short one springs back", async ({ page, context, hasTouch }) => {
  test.skip(!hasTouch, "Touch gesture.");
  await open(page);
  await actions(bash(page)).click();
  await expect(answer(bash(page))).toHaveAttribute("data-status", "done");
  const cdp = await context.newCDPSession(page);
  const swipe = async (distance: number) => {
    const box = (await answer(bash(page)).locator(".toolCardActionResultBody").boundingBox())!;
    const [x, y] = [box.x + box.width - 40, box.y + box.height / 2];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= 8; step += 1) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - distance * step / 8, y }] });
    const moved = await answer(bash(page)).evaluate(node => new DOMMatrix(getComputedStyle(node).transform).m41);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    return moved;
  };
  // The gesture is named until it has been used once.
  await expect(answer(bash(page)).locator(".toolCardActionResultHint")).toHaveText("swipe left to hide");
  // The answer follows the finger, and returns when released early.
  expect(await swipe(50)).toBeLessThan(-30);
  await expect(answer(bash(page))).toHaveAttribute("data-status", "done");
  await expect.poll(() => answer(bash(page)).evaluate(node => getComputedStyle(node).transform)).toMatch(/none|matrix\(1, 0, 0, 1, 0, 0\)/);
  await swipe(160);
  await expect(answer(bash(page))).toHaveCount(0);
  await expect(actions(bash(page))).toHaveAttribute("aria-pressed", "false");
  await actions(bash(page)).click();
  await expect(answer(bash(page))).toHaveAttribute("data-status", "done");
  await expect(answer(bash(page)).locator(".toolCardActionResultHint")).toHaveCount(0);
});
