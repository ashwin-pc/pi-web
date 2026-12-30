import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", {
    data: { appearance: { density: "comfortable", accentColor: "#e2b15f", loadingAnimation: "fireworks" }, composer: { queueMode: "steer", expanded: false }, defaults: { model: null, thinkingLevel: null } },
  });
});

async function send(page: Page, text: string) {
  await page.locator("#prompt").fill(text);
  await page.keyboard.press("Escape"); // close the slash-command menu, which would otherwise take the click
  await page.locator("#primaryButton").click();
}

async function settled(page: Page) {
  await expect(page.locator("#stopButton")).toBeHidden();
}

const notices = (page: Page) => page.locator("#messages .message.notice");
/** The transcript as roles and notice kinds, in page order, from the fixture's last message on. */
async function order(page: Page) {
  return page.locator("#messages > .message").evaluateAll((nodes) => {
    const labels = nodes.map((node) => node.classList.contains("notice--command") ? "command" : node.classList.contains("notice") ? "notice" : node.classList.contains("user") ? `user:${(node.querySelector(".body")?.textContent || "").trim()}` : node.classList.contains("assistant") ? "assistant" : "other");
    return labels.slice(labels.lastIndexOf("user:before the command"));
  });
}

test("an extension command's answer stays where it was said, through later turns and a reload", async ({ page }) => {
  await page.goto("/");
  await send(page, "before the command");
  await expect(page.locator(".message.assistant").last()).toContainText("Mock response");
  await settled(page);

  await send(page, "/mock-extension");
  await expect(notices(page)).toHaveText(["› /mock-extension×", "text: connected, 2 tools (direct)\nscripted: connected, 2 tools (codemode)×"]);
  // An extension command is not a message to the model: no user bubble is drawn for it.
  await expect(page.locator(".message.user", { hasText: "/mock-extension" })).toHaveCount(0);
  await settled(page);
  await expect(notices(page)).toHaveCount(2);

  await send(page, "after the command");
  await expect(page.locator(".message.user").last()).toContainText("after the command");
  await expect(page.locator(".message.assistant").last()).toContainText("Mock response");
  await settled(page);
  const expected = ["user:before the command", "assistant", "command", "notice", "user:after the command", "assistant"];
  await expect.poll(() => order(page)).toEqual(expected);

  await page.reload();
  await expect(notices(page)).toHaveCount(2);
  await expect.poll(() => order(page)).toEqual(expected);

  // Dense in every density, and the dismiss control sits inside its own line.
  const geometry = () => notices(page).evaluateAll((list) => list.map((notice) => {
    const box = notice.getBoundingClientRect(), dismiss = notice.querySelector(".noticeDismiss")!.getBoundingClientRect();
    return { height: Math.round(box.height), inside: dismiss.top >= box.top && dismiss.bottom <= box.bottom, dismiss: `${Math.round(dismiss.width)}x${Math.round(dismiss.height)}` };
  }));
  const comfortable = await geometry();
  expect(comfortable.map((notice) => notice.inside)).toEqual([true, true]);
  expect(comfortable.map((notice) => notice.dismiss)).toEqual(["18x18", "18x18"]);
  expect(comfortable[0]!.height).toBeLessThanOrEqual(24);
  await page.request.patch("/api/settings", { data: { appearance: { density: "compact" } } });
  await page.reload();
  await expect(notices(page)).toHaveCount(2);
  expect(await geometry()).toEqual(comfortable);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("warnings and errors are marked, and a web address in a notice is a safe link", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => { dialogs.push(dialog.type()); await dialog.dismiss(); });
  await page.goto("/");
  await send(page, "/mock-extension warn");
  await expect(notices(page).nth(1)).toHaveClass(/notice--warning/);
  await expect(notices(page).nth(1)).toHaveAttribute("role", "status");
  await settled(page);
  await send(page, "/mock-extension error");
  await expect(notices(page).nth(3)).toHaveClass(/notice--error/);
  await expect(notices(page).nth(3)).toHaveAttribute("role", "alert");
  await settled(page);

  await send(page, "/mock-extension login");
  const link = notices(page).locator("a");
  await expect(link).toHaveText("https://github.com/login/oauth/authorize?client_id=mock&state=abc123");
  await expect(link).toHaveAttribute("href", "https://github.com/login/oauth/authorize?client_id=mock&state=abc123");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  // The sentence's full stop is not part of the address.
  await expect(notices(page).nth(5)).toContainText("state=abc123.");

  const panel = page.getByRole("region", { name: "Agent questions and approvals" });
  const callback = panel.getByRole("textbox", { name: /Waiting for sign-in to "github"/ });
  await expect(callback).toHaveValue("");
  await callback.fill("http://127.0.0.1:8912/callback?code=abc");
  await expect(notices(page)).toHaveCount(6);
  await panel.getByRole("button", { name: "Submit answer", exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(notices(page).last()).toContainText('Signed in to MCP server "github" (12 tools).');
  await expect(notices(page)).toHaveCount(7);
  expect(dialogs).toEqual([]);
});

test("a notice said in the middle of a run survives the rebuild that ends the run", async ({ page }) => {
  await page.goto("/");
  await send(page, "codemode script with notice");
  await expect(notices(page)).toHaveText(["Heads up: bash ran outside the sandbox.×"]);
  await expect(page.locator(".message.assistant").last()).toContainText("The script finished.");
  await settled(page);
  // The finished run rebuilt the transcript from the saved session.
  await expect.poll(() => page.locator('.toolCard[data-tool-name="codemode"]').last().getAttribute("data-activity-key")).toMatch(/^history:/);
  await expect(notices(page)).toHaveCount(1);
  await expect(notices(page)).toHaveClass(/notice--warning/);
});

test("dismissing a notice removes it in every browser and it does not come back", async ({ page, browser }) => {
  await page.goto("/");
  await send(page, "/mock-extension");
  await expect(notices(page)).toHaveCount(2);
  await settled(page);

  const other = await (await browser.newContext({ viewport: page.viewportSize() ?? undefined })).newPage();
  await other.goto(page.url());
  await expect(notices(other)).toHaveCount(2);

  await notices(page).nth(1).getByRole("button", { name: "Dismiss this notice" }).click();
  await expect(notices(page)).toHaveText(["› /mock-extension×"]);
  await expect(notices(other)).toHaveText(["› /mock-extension×"]);

  // A notice said now reaches the other browser live.
  await send(page, "/mock-extension warn");
  await expect(notices(other)).toHaveCount(3);
  await page.reload();
  await expect(notices(page)).toHaveCount(3);
  await other.context().close();
});

test("a notice the server no longer has is removed by the next rebuild, even when none is left", async ({ page }) => {
  await page.goto("/");
  await send(page, "/mock-extension");
  await expect(notices(page)).toHaveCount(2);
  await settled(page);

  // What an open tab sees after a server restart: the session's messages, and no notices.
  await page.route("**/api/messages*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), notices: [] } });
  });
  await send(page, "after the restart");
  await expect(page.locator(".message.assistant").last()).toContainText("Mock response.");
  await settled(page);
  await expect(notices(page)).toHaveCount(0);
});

test("a notice that arrives while a rebuild is being fetched is kept", async ({ page, browser }) => {
  await page.goto("/");
  await send(page, "before the command");
  await settled(page);
  const other = await (await browser.newContext({ viewport: page.viewportSize() ?? undefined })).newPage();
  await other.goto(page.url());
  await expect(other.locator(".message.user").last()).toContainText("before the command");

  // Hold the other browser's rebuilds. Each carries the notices the server had when it was asked.
  let held = 0;
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await other.route("**/api/messages*", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    held += 1;
    await gate;
    await route.fulfill({ response, body });
  });
  await send(other, "a turn that ends in a rebuild");
  await expect.poll(() => held).toBeGreaterThan(0);

  await send(page, "/mock-extension warn");
  await expect(notices(other)).toHaveCount(2);
  release();
  await expect(other.locator(".message.assistant").last()).toContainText("Mock response.");
  await settled(other);
  await other.waitForTimeout(500);
  await expect(notices(other)).toHaveCount(2);
  await other.context().close();
});
