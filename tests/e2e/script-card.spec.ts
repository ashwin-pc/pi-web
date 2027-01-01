import { expect, test, type Page } from "@playwright/test";
import { useTranscriptDensity } from "./helpers/transcriptDensity.js";

const oneLineScript = 'const a = await tools.read({path:"a.txt"}); await tools.bash({command:"sleep 1; echo \'done; really\'"}); const b = await tools.read({path:"b.txt"}); const reversed = await tools.mcp__text__reverse({text:"abc"}); text({a,b,reversed}); text("plain words; not JSON");';

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", {
    data: { appearance: { density: "comfortable", accentColor: "#e2b15f", loadingAnimation: "fireworks" }, composer: { queueMode: "steer", expanded: false }, defaults: { model: null, thinkingLevel: null } },
  });
  await page.addInitScript(() => {
    (window as any).__copied = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { (window as any).__copied.push(text); } } });
  });
});

async function send(page: Page, text: string) {
  await page.locator("#prompt").fill(text);
  await page.locator("#primaryButton").click();
}

const card = (page: Page) => page.locator('.toolCard[data-tool-name="codemode"]').last();
const section = (page: Page, name: string) => card(page).locator(`.scriptCardSection[data-section="${name}"]`);

/** What the card says, without the parts that differ between a live run and a reload by design. */
async function cardText(page: Page) {
  return (await card(page).innerText()).replace(/\s+/g, " ").trim();
}

test("shows a script as code, its calls as a list and its output formatted, live and after a reload", async ({ page }) => {
  await page.goto("/");
  await send(page, "codemode script");

  // While it runs: a list with a running call, never the raw JSON of the update.
  await expect(section(page, "calls").locator(".scriptCall--running")).toHaveCount(1);
  await expect(section(page, "calls").locator(".scriptCardTitle")).toHaveText(/Calls · \d of \d done/i);
  await expect(card(page).locator(".toolCardPartialLabel")).toHaveCount(0);
  await expect(card(page).locator(".toolCardSubtitle")).toHaveText(/\d calls?, 1 running/);

  await expect(page.locator(".message.assistant").last()).toContainText("The script finished.");
  await expect(card(page).locator(".toolCardName")).toHaveText("codemode");
  await expect(card(page).locator(".toolCardSubtitle")).toHaveText("4 calls · 1.1 s");

  // The one-line script is broken after each top-level statement; a semicolon inside a string is left alone.
  const script = section(page, "script");
  await expect(script.locator(".scriptCardTitle")).toHaveText(/Script · 6 lines/i);
  await expect(script.locator(".scriptCardNote")).toHaveText("line breaks added");
  await expect(script.locator("code")).toHaveText([
    'const a = await tools.read({path:"a.txt"});',
    'await tools.bash({command:"sleep 1; echo \'done; really\'"});',
    'const b = await tools.read({path:"b.txt"});',
    'const reversed = await tools.mcp__text__reverse({text:"abc"});',
    "text({a,b,reversed});",
    'text("plain words; not JSON");',
  ].join("\n"));
  await expect(script.locator("code .hljs-keyword").first()).toHaveText("const");
  await expect(script.locator(".scriptCardGutter")).toHaveCount(0); // added breaks would make line numbers wrong

  // Copy gives the script exactly as the model wrote it.
  await script.getByRole("button", { name: "Copy script" }).click();
  await expect(script.getByRole("button", { name: "Copy script" })).toHaveText("Copied");
  expect(await page.evaluate(() => (window as any).__copied)).toEqual([oneLineScript]);

  const rows = section(page, "calls").locator(".scriptCall");
  await expect(section(page, "calls").locator(".scriptCardTitle")).toHaveText(/Calls · 4/i);
  await expect(rows.locator(".scriptCallName")).toHaveText(["read", "bash", "read", "mcp__text__reverse"]);
  await expect(rows.locator(".scriptCallArgs")).toHaveText(["a.txt", "sleep 1; echo 'done; really'", "b.txt", "abc"]);
  await expect(rows.locator(".scriptCallTime")).toHaveText(["4 ms", "1.0 s", "2 ms", "3 ms"]);
  await expect(rows.first().locator(".scriptCallIcon")).toHaveAttribute("aria-label", "done");

  // A row opens to the call's full arguments.
  await rows.nth(1).locator("summary").click();
  await expect(rows.nth(1).locator(".scriptCallFull")).toContainText('"command": "sleep 1; echo \'done; really\'"');

  // Output: Pi's preamble is gone, each printed value is its own block, JSON is indented.
  const output = section(page, "output");
  await expect(output).not.toContainText("Script completed");
  await expect(output).not.toContainText("==> text");
  await expect(output.locator(".scriptCardPartLabel")).toHaveText(["1 of 2", "2 of 2"]);
  await expect(output.locator("code").first()).toContainText('"a": "alpha\\n"');
  await expect(output.locator("code").first().locator(".hljs-attr").first()).toHaveText('"a"');
  await expect(output.locator("code").nth(1)).toHaveText("plain words; not JSON");

  // Nothing sticks out sideways, on any screen size.
  expect(await card(page).evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // The saved transcript draws the same card.
  await rows.nth(1).locator("summary").click();
  const live = await cardText(page);
  await page.reload();
  await expect(card(page).locator(".toolCardSubtitle")).toHaveText("4 calls · 1.1 s");
  expect((await cardText(page)).replace("Copied", "Copy")).toBe(live.replace("Copied", "Copy"));
});

test("rows and code the reader opened stay open when the run ends and the transcript is rebuilt", async ({ page }) => {
  await page.goto("/");
  await send(page, "codemode script multiline");
  // Open the first call and the whole script while the script is still running. The rows are redrawn
  // with every live update, so act inside the page, in one step, the moment the slow call is running.
  await section(page, "calls").locator(".scriptCall--running .scriptCallName", { hasText: "bash" }).waitFor();
  const stillRunning = await card(page).evaluate((element) => {
    element.querySelector<HTMLElement>(".scriptCall summary")!.click();
    element.querySelector<HTMLElement>(".scriptCardMore")!.click();
    return element.classList.contains("toolCard--running") && !(element.dataset.activityKey ?? "").startsWith("history:");
  });
  expect(stillRunning).toBe(true);

  await expect(page.locator(".message.assistant").last()).toContainText("The script finished.");
  await expect(card(page).locator(".toolCardSubtitle")).toHaveText("4 calls · 1.1 s");
  // The finished card is a new element built from the saved transcript.
  await expect.poll(() => card(page).getAttribute("data-activity-key")).toMatch(/^history:/);
  await expect(section(page, "calls").locator(".scriptCall").first()).toHaveAttribute("open", "");
  await expect(section(page, "calls").locator(".scriptCall[open]")).toHaveCount(1);
  await expect(section(page, "script").getByRole("button", { name: "Show fewer lines" })).toBeVisible();

  // Closing is remembered the same way.
  await section(page, "calls").locator(".scriptCall").first().locator("summary").click();
  await send(page, "plain follow-up");
  await expect(page.locator(".message.assistant").last()).toContainText("Mock response");
  await expect(section(page, "calls").locator(".scriptCall[open]")).toHaveCount(0);
});

test("a failed script names the failed call and keeps its error readable", async ({ page }) => {
  await page.goto("/");
  await send(page, "codemode script failure");
  await expect(page.locator(".message.assistant").last()).toContainText("The script failed");

  await expect(card(page)).toHaveClass(/toolCard--error/);
  await expect(card(page).locator(".toolCardName")).toHaveText("codemode");
  // The folded title line leads with what failed and why.
  await expect(card(page).locator(".toolCardSubtitle")).toHaveText("read missing.txt: ENOENT: no such file or directory, open 'missing.txt' · 3 calls, 1 failed · 1.1 s");

  // Failures stay one terse row until opened.
  await expect(section(page, "calls")).toBeHidden();
  await card(page).locator(".toolCardExpandToggle").click();
  const failed = section(page, "calls").locator(".scriptCall--error");
  await expect(failed).toHaveCount(1);
  await expect(failed).toHaveAttribute("open", "");
  await expect(failed.locator(".scriptCallError")).toHaveText("ENOENT: no such file or directory, open 'missing.txt'");
  await expect(section(page, "output").locator("code")).toContainText("Script error:");
  await expect(section(page, "script").locator("code")).toContainText("tools.read");
});

test("a long script written on several lines keeps its own lines and opens on request", async ({ page }) => {
  await page.goto("/");
  await send(page, "codemode script multiline");
  await expect(page.locator(".message.assistant").last()).toContainText("The script finished.");

  const script = section(page, "script");
  await expect(script.locator(".scriptCardTitle")).toHaveText(/Script · 22 lines/i);
  await expect(script.locator(".scriptCardNote")).toHaveCount(0);
  const wide = (page.viewportSize()?.width ?? 0) > 600;
  // Line numbers match the script's own lines; narrow screens wrap the code and drop them.
  if (wide) await expect(script.locator(".scriptCardGutter")).toHaveText(/^1\n2\n3[\s\S]*\n22$/);
  else await expect(script.locator(".scriptCardGutter")).toBeHidden();

  // Only the block scrolls, so a swipe over the folded preview is not caught by the code inside it.
  expect(await script.locator("code").evaluate((code) => getComputedStyle(code).overflowY)).toBe("visible");
  expect(await script.locator(".scriptCardPre").evaluate((pre) => getComputedStyle(pre).overflowY)).toBe("hidden");
  const more = script.getByRole("button", { name: "Show all 22 lines" });
  const collapsed = await script.locator(".scriptCardPre").evaluate((element) => element.getBoundingClientRect().height);
  await more.click();
  await expect(script.getByRole("button", { name: "Show fewer lines" })).toHaveAttribute("aria-expanded", "true");
  expect(await script.locator(".scriptCardPre").evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(collapsed * 1.4);
});

test("a call stays on one compact line however long its tool name and arguments are", async ({ page }) => {
  await page.goto("/");
  await send(page, "codemode script long arguments");
  await expect(page.locator(".message.assistant").last()).toContainText("The script finished.");
  const rows = section(page, "calls").locator(".scriptCallSummary");
  await expect(rows).toHaveCount(6);
  const measured = await rows.evaluateAll((list) => list.map((row) => {
    const name = row.querySelector<HTMLElement>(".scriptCallName")!, args = row.querySelector<HTMLElement>(".scriptCallArgs")!;
    return { height: Math.round(row.getBoundingClientRect().height), argsWidth: args.clientWidth, argsCut: args.scrollWidth > args.clientWidth, nameShare: name.clientWidth / row.clientWidth };
  }));
  // Dense on every screen, touch included: one line, never taller.
  expect(measured.map((row) => row.height)).toEqual([26, 26, 26, 26, 26, 26]);
  // Long arguments are cut with an ellipsis, and a long tool name never takes the whole row from them.
  if ((page.viewportSize()?.width ?? 0) <= 800) expect(measured[4]!.argsCut).toBe(true);
  expect(measured[5]!.nameShare).toBeLessThan(0.6);
  expect(measured[5]!.argsWidth).toBeGreaterThan(20);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // The row still opens to everything.
  await rows.nth(5).click();
  await expect(section(page, "calls").locator(".scriptCall").nth(5).locator(".scriptCallFull")).toContainText('"query": "authentication bypass in session restore path"');
});

test("compact density folds the card to its summary line and opens to the same sections", async ({ page }) => {
  await useTranscriptDensity(page, "compact");
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
  await send(page, "codemode script");
  await expect(page.locator(".message.assistant").last()).toContainText("The script finished.");

  await expect(card(page).locator(".toolCardSubtitle")).toHaveText("4 calls · 1.1 s");
  await expect(section(page, "script")).toBeHidden();
  await card(page).locator(".toolCardExpandToggle").click();
  await expect(section(page, "script").locator("code")).toContainText("tools.read");
  await expect(section(page, "calls").locator(".scriptCall")).toHaveCount(4);
  await expect(section(page, "output").locator("code").first()).toContainText('"reversed"');
});
