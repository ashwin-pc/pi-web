import { expect, test, type Page } from "@playwright/test";

const explain = { version: 1, key: "fixture.explain-run", slot: "activity-action", kind: "rendered", title: "Explain", icon: "sparkles" };
const cardAction = { version: 1, key: "fixture.explain", slot: "tool-action", kind: "rendered", title: "Explain", icon: "sparkles", match: { tools: ["bash"] } };
const calls = [
  { role: "toolResult", toolName: "bash", toolCallId: "bash-1", text: "ahead 31, behind 2", toolArgs: { command: "git fetch -q origin" } },
  { role: "toolResult", toolName: "read", toolCallId: "read-1", text: "contents", toolArgs: { path: "README.md" } },
  { role: "toolResult", toolName: "bash", toolCallId: "bash-2", text: "EXIT=0", toolArgs: { command: "npm run build" } },
];
const messages = [
  { role: "user", entryId: "u1", text: "Make it live." },
  ...calls,
  { role: "assistant", entryId: "a1", text: "It is live." },
  { role: "user", entryId: "u2", text: "Check the tree." },
  { role: "toolResult", toolName: "bash", toolCallId: "bash-3", text: "nothing to commit", toolArgs: { command: "git status --short" } },
  { role: "assistant", entryId: "a2", text: "The tree is clean." },
];
const notes = [
  { toolCallId: "bash-1", note: "Checks for new commits: local main lacks 2." },
  { toolCallId: "read-1", note: "Reads the project's introduction to find the build command, which the next step runs." },
  { toolCallId: "bash-2", note: "Builds the app successfully." },
];
const noted = { ok: true, label: "Explain", markdown: "The app is rebuilt on the latest code.\n\n*Changes:* the built files are replaced.", annotations: { calls: notes } };

const runs = (page: Page) => page.locator("#messages > .activitySummary");
const button = (run: ReturnType<typeof runs>) => run.locator(":scope > .activitySummaryHeader > .toolCardActions .toolCardAction");
const answer = (run: ReturnType<typeof runs>) => run.locator(":scope > .toolCardActionResult");
const note = (run: ReturnType<typeof runs>) => answer(run).locator('.toolCardWalkNote[aria-current="true"]');
const count = (run: ReturnType<typeof runs>) => answer(run).locator(".toolCardWalkCount");

/** Fix the density and the transcript, publish the actions, and record what each action is asked about. */
async function open(page: Page, options: { density?: string; contributions?: unknown[]; transcript?: () => unknown[]; reply?: (context: any) => object } = {}) {
  const asked: Array<{ slot: string; key: string; context: any }> = [];
  await page.request.post("/api/mock/reset");
  await page.route("**/api/settings", route => route.request().method() === "GET"
    ? route.fulfill({ json: { settings: { appearance: { density: options.density ?? "minimal" } } } })
    : route.continue());
  await page.route("**/api/messages?*", route => route.fulfill({ json: { ok: true, messages: options.transcript?.() ?? messages } }));
  await page.route("**/api/web-contributions/invoke", async route => {
    const body = route.request().postDataJSON();
    if (body.slot !== "activity-action" && body.slot !== "tool-action") return route.fallback();
    asked.push({ slot: body.slot, key: body.key, context: body.event.context });
    const reply = options.reply?.(body.event.context) ?? noted;
    await route.fulfill({ status: "error" in reply ? 500 : 200, json: reply });
  });
  await page.request.post("/api/mock/state", { data: { webContributions: options.contributions ?? [explain] } });
  await page.goto("/");
  await expect(page.locator("#messages .message.assistant").last()).toBeVisible();
  return asked;
}

test("an action on a folded run answers under its row, with one note per call", async ({ page }) => {
  const asked = await open(page);
  await expect(runs(page)).toHaveCount(2);
  const run = runs(page).first();
  await expect(run).toHaveClass(/activitySummary--collapsed/);
  // The button follows the run's label, and the row keeps its height.
  const [label, first, plain] = [(await run.locator(".activitySummaryToggle").boundingBox())!, (await button(run).boundingBox())!, (await run.locator(".activitySummaryHeader").boundingBox())!];
  await expect(button(run)).toHaveAccessibleName("Explain");
  // The group says what the button acts on, so it is not mistaken for a card's own Explain.
  await expect(run.getByRole("group", { name: "Actions on this run of 3 tool calls" })).toBeVisible();
  expect(first.x).toBeGreaterThanOrEqual(label.x + label.width);
  expect(first.x - (label.x + label.width)).toBeLessThan(16);
  expect(asked).toHaveLength(0);
  expect(plain.height).toBe(label.height);

  await button(run).click();
  await expect(answer(run)).toHaveAttribute("data-status", "done");
  // The browser names the run's calls by id only, in order; the server reads them from the session.
  expect(asked).toEqual([{ slot: "activity-action", key: "fixture.explain-run", context: { toolCallIds: ["bash-1", "read-1", "bash-2"] } }]);
  await expect(answer(run).locator(".toolCardActionResultBody")).toContainText("The app is rebuilt on the latest code.");
  await expect(button(run)).toHaveAttribute("aria-pressed", "true");
  // The run stays folded. Its calls are not on screen, so each note leads with its call.
  await expect(run).toHaveClass(/activitySummary--collapsed/);
  await expect(count(run)).toHaveText("1/3");
  // The lead is what the call's own card says in its title line.
  await expect(note(run).locator("code")).toContainText("bash git fetch -q origin");
  await expect(note(run)).toContainText(notes[0].note);
  // Stepping moves nothing: the line is as tall as its tallest note.
  const height = (await answer(run).boundingBox())!.height;
  await answer(run).getByRole("button", { name: "Next note" }).click();
  await expect(count(run)).toHaveText("2/3");
  await expect(note(run).locator("code")).toContainText("read");
  expect((await answer(run).boundingBox())!.height).toBeCloseTo(height, 1);
  // The other run has its own button and no answer.
  await expect(button(runs(page).nth(1))).toHaveAttribute("aria-pressed", "false");
  await expect(answer(runs(page).nth(1))).toHaveCount(0);

  // Unfolded, the call is marked in the run's list and the note drops its lead.
  await run.locator(".activitySummaryToggle").click();
  await expect(run.locator('.toolCard[data-tool-call-id="read-1"]')).toHaveClass(/toolCard--noted/);
  await expect(run.locator(".toolCard--noted")).toHaveCount(1);
  await expect(note(run).locator("code")).toHaveCount(0);
  await expect(note(run)).toHaveText(notes[1].note);
  await answer(run).getByRole("button", { name: "Next note" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(run.locator('.toolCard[data-tool-call-id="bash-2"]')).toHaveClass(/toolCard--noted/);
  await expect(run.locator(".toolCard--noted")).toHaveCount(1);
  // The answer sits between the row and the calls, so it is the same place folded or unfolded.
  const [panel, firstCard] = [(await answer(run).boundingBox())!, (await run.locator(".toolCard").first().boundingBox())!];
  expect(panel.y + panel.height).toBeLessThanOrEqual(firstCard.y + 0.5);
  await run.locator(".activitySummaryToggle").click();
  await expect(note(run).locator("code")).toContainText("bash npm run build");

  // The button hides the answer and takes the mark off; choosing it again shows the kept answer at the same note.
  await button(run).click();
  await expect(answer(run)).toHaveCount(0);
  await expect(run.locator(".toolCard--noted")).toHaveCount(0);
  await button(run).click();
  await expect(count(run)).toHaveText("3/3");
  await expect(answer(run)).toHaveAttribute("data-entering", "true");
  await answer(run).getByRole("button", { name: "Hide" }).click();
  await expect(button(run)).toBeFocused();
  expect(asked).toHaveLength(1);
  // Nothing is wider than the page.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("an answer survives a redraw, and is marked out of date when its run gains a call", async ({ page }) => {
  let transcript: unknown[] = messages;
  const asked = await open(page, { transcript: () => transcript });
  const run = runs(page).first();
  await button(run).click();
  await answer(run).getByRole("button", { name: "Next note" }).click();
  await expect(count(run)).toHaveText("2/3");
  const redraw = async () => {
    const before = await run.elementHandle();
    const refetched = page.waitForResponse(response => response.url().includes("/api/messages?"));
    await page.request.post("/api/mock/event", { data: { type: "state_changed", sessionId: "mock-current" } });
    await refetched;
    await expect.poll(() => before!.evaluate(node => node.isConnected)).toBe(false);
  };
  // History is redrawn as new elements; the answer and its place belong to the run.
  // It eases in when the reader opens it, not each time it is redrawn.
  // Keyboard focus stays on the control that had it, so the arrow keys still step.
  await answer(run).getByRole("button", { name: "Next note" }).focus();
  await redraw();
  await expect(count(run)).toHaveText("2/3");
  await expect(answer(run).getByRole("button", { name: "Next note" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(count(run)).toHaveText("1/3");
  await page.keyboard.press("ArrowRight");
  await expect(answer(run)).not.toHaveAttribute("data-entering");
  await expect(answer(run).getByText("out of date")).toHaveCount(0);
  await expect(answer(run).getByRole("button", { name: "Ask again" })).toHaveCount(0);

  // The run gains a call. The answer stays, says it is out of date, and can be asked again.
  transcript = [...messages.slice(0, 4), { role: "toolResult", toolName: "bash", toolCallId: "bash-new", text: "ok", toolArgs: { command: "npm test" } }, ...messages.slice(4)];
  await redraw();
  await expect(run.locator(".activitySummaryToggle")).toContainText("4 tools");
  await expect(answer(run).locator(".toolCardActionResultHint")).toHaveText("out of date");
  await expect(count(run)).toHaveText("2/3");
  await answer(run).getByRole("button", { name: "Ask again" }).click();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1].context).toEqual({ toolCallIds: ["bash-1", "read-1", "bash-2", "bash-new"] });
  await expect(answer(run)).toHaveAttribute("data-status", "done");
  await expect(answer(run).getByText("out of date")).toHaveCount(0);
  await expect(count(run)).toHaveText("1/3");
});

test("an answer asked for while a call was still running is out of date once that call has finished", async ({ page }) => {
  const asked = await open(page, { reply: () => ({ ok: true, markdown: "The tests are still running." }) });
  // The agent starts a call: a new run with one call that has no result yet.
  const live = { toolCallId: "bash-live", toolName: "bash", args: { command: "npm test" } };
  const agent = (event: object) => page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event } });
  await agent({ type: "tool_execution_start", ...live });
  const run = runs(page).last();
  await expect(run.locator('.toolCard[data-tool-call-id="bash-live"]')).toHaveClass(/toolCard--running/);
  await button(run).click();
  await expect(answer(run)).toHaveAttribute("data-status", "done");
  await expect(answer(run).getByText("out of date")).toHaveCount(0);
  // The call finishes. The run holds the same calls, but the answer was written without the result.
  await agent({ type: "tool_execution_end", ...live, isError: false, result: { content: [{ type: "text", text: "12 passed" }] } });
  await expect(run.locator('.toolCard[data-tool-call-id="bash-live"]')).not.toHaveClass(/toolCard--running/);
  await expect(answer(run).locator(".toolCardActionResultHint")).toHaveText("out of date");
  await answer(run).getByRole("button", { name: "Ask again" }).click();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked.map(entry => entry.context)).toEqual([{ toolCallIds: ["bash-live"] }, { toolCallIds: ["bash-live"] }]);
  await expect(answer(run).getByText("out of date")).toHaveCount(0);
});

test("a failure can be tried again, an answer may be Markdown alone, and notes for calls outside the run are left out", async ({ page }) => {
  let reply: object = { ok: false, error: "The helper model did not answer in 30 seconds." };
  const asked = await open(page, { reply: () => reply });
  const run = runs(page).first();
  await button(run).click();
  await expect(answer(run)).toHaveAttribute("data-status", "error");
  await expect(answer(run).getByRole("alert")).toHaveText("The helper model did not answer in 30 seconds.");
  reply = { ok: true, markdown: "The app is rebuilt." };
  await answer(run).getByRole("button", { name: "Try again" }).click();
  await expect(answer(run)).toHaveAttribute("data-status", "done");
  await expect(answer(run).locator(".toolCardWalk, .toolCardWalkStepper")).toHaveCount(0);
  expect(asked).toHaveLength(2);
  // The second run is asked on its own, and shows only the note for a call it holds.
  reply = { ok: true, annotations: { calls: [{ toolCallId: "bash-1", note: "Not in this run." }, { toolCallId: "bash-3", note: "Shows that nothing is uncommitted." }] } };
  const second = runs(page).nth(1);
  await button(second).click();
  await expect(note(second)).toContainText("Shows that nothing is uncommitted.");
  await expect(answer(second).locator(".toolCardWalkNote")).toHaveCount(1);
  await expect(answer(second).locator(".toolCardWalkStepper")).toHaveCount(0);
  expect(asked[2].context).toEqual({ toolCallIds: ["bash-3"] });
});

test("only minimal density folds calls into runs, and a card's own action still works inside a run", async ({ page }) => {
  // Compact density has no runs, so there is nowhere for the action to go.
  await open(page, { density: "compact", contributions: [explain, cardAction] });
  await expect(runs(page)).toHaveCount(0);
  await expect(page.locator(".activitySummaryHeader .toolCardAction")).toHaveCount(0);

  const asked = await open(page, { contributions: [explain, cardAction], reply: context => "toolCallId" in context ? { ok: true, markdown: "Fetches quietly." } : noted });
  const run = runs(page).first();
  await run.locator(".activitySummaryToggle").click();
  const card = run.locator('.toolCard[data-tool-call-id="bash-1"]');
  await card.locator(".toolCardExpandToggle").click();
  await card.locator(".toolCardActions .toolCardAction:visible").click();
  await expect(card.locator(":scope > .toolCardActionResult")).toContainText("Fetches quietly.");
  await button(run).click();
  await expect(answer(run)).toHaveAttribute("data-status", "done");
  // Each keeps its own answer.
  await expect(card.locator(":scope > .toolCardActionResult")).toContainText("Fetches quietly.");
  expect(asked.map(entry => entry.slot)).toEqual(["tool-action", "activity-action"]);
});

test("in a long unfolded run the answer stays on screen while stepping brings each marked call into view", async ({ page }) => {
  const long = Array.from({ length: 30 }, (_, index) => ({ role: "toolResult", toolName: "bash", toolCallId: `long-${index}`, text: "ok", toolArgs: { command: `gh pr checks ${300 + index}` } }));
  const transcript = [messages[0], ...long, { role: "assistant", entryId: "a1", text: "Done. ".repeat(80) }];
  const reply = { ok: true, markdown: "Thirty pull requests are checked.", annotations: { calls: long.map((call, index) => ({ toolCallId: call.toolCallId, note: `Lists the checks of pull request ${300 + index}.` })) } };
  await open(page, { transcript: () => transcript, reply: () => reply });
  const run = runs(page).first();
  // The hard case for a button: the end of a transcript, where the browser would rather keep what is below in place.
  await button(run).evaluate(node => node.scrollIntoView({ block: "end" }));
  const before = await button(run).boundingBox();
  await button(run).click();
  await expect(count(run)).toHaveText("1/30");
  expect(await button(run).boundingBox()).toEqual(before);

  await run.locator(".activitySummaryToggle").click();
  const next = answer(run).getByRole("button", { name: "Next note" });
  await next.focus();
  for (let step = 1; step < 30; step += 1) await page.keyboard.press("ArrowRight");
  await expect(count(run)).toHaveText("30/30");
  const marked = run.locator('.toolCard[data-tool-call-id="long-29"]');
  await expect(marked).toHaveClass(/toolCard--noted/);
  // The marked call is in view, under the answer and clear of the composer; the answer and its stepper are still on screen.
  const [view, panel, card, composer] = [(await page.locator("#messages").boundingBox())!, (await answer(run).boundingBox())!, (await marked.boundingBox())!, (await page.locator("#promptForm").boundingBox())!];
  expect(panel.y).toBeGreaterThanOrEqual(view.y - 0.5);
  expect(card.y).toBeGreaterThanOrEqual(panel.y + panel.height - 0.5);
  expect(card.y + card.height).toBeLessThanOrEqual(composer.y + 0.5);
  await expect(next).toBeFocused();
  // Going back to the first call scrolls up to it, and the answer is still there.
  for (let step = 1; step < 30; step += 1) await page.keyboard.press("ArrowLeft");
  await expect(run.locator('.toolCard[data-tool-call-id="long-0"]')).toHaveClass(/toolCard--noted/);
  const first = (await run.locator('.toolCard[data-tool-call-id="long-0"]').boundingBox())!;
  expect(first.y).toBeGreaterThanOrEqual((await answer(run).boundingBox())!.y + (await answer(run).boundingBox())!.height - 0.5);
  await expect(answer(run)).toBeInViewport();
});
