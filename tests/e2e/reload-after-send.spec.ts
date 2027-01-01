import { expect, test, type Page } from "@playwright/test";

const message = "Remember this exact message";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
});

async function sendWithAttachment(page: Page) {
  await page.locator("#imageInput").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
  await expect(page.locator("#attachments")).toContainText("notes.txt");
  await page.locator("#prompt").fill(message);
  await expect(page.locator("#primaryButton")).toBeEnabled();
  await page.locator("#primaryButton").click();
}

test("a message the server received does not come back when the page reloads before the answer", async ({ page }) => {
  // The server gets the message, but the page is reloaded before it hears back.
  let received!: () => void;
  const reachedServer = new Promise<void>(resolve => { received = resolve; });
  await page.route("**/api/prompt", async route => {
    await route.fetch();
    received();
  });
  await sendWithAttachment(page);
  await reachedServer;
  await page.reload();

  await expect(page.locator(".message.user", { hasText: message })).toHaveCount(1);
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("pi-web-pending-send")))).toEqual([]);
  await expect(page.locator("#prompt")).toHaveValue("");
  await expect(page.locator("#attachments")).not.toContainText("notes.txt");
  // Nothing is waiting to come back on a later visit either.
  await page.reload();
  await expect(page.locator(".message.user", { hasText: message })).toHaveCount(1);
  await expect(page.locator("#prompt")).toHaveValue("");
});

test("a message the server never received comes back after a reload", async ({ page }) => {
  let held!: () => void;
  const requested = new Promise<void>(resolve => { held = resolve; });
  await page.route("**/api/prompt", () => { held(); });
  await sendWithAttachment(page);
  await requested;
  await page.reload();

  await expect(page.locator("#prompt")).toHaveValue(message);
  await expect(page.locator("#attachments")).toContainText("notes.txt");
  await expect(page.locator(".message.user", { hasText: message })).toHaveCount(0);
});

test("text written while the server is asked is kept after the message that was never received", async ({ page }) => {
  let held!: () => void;
  const requested = new Promise<void>(resolve => { held = resolve; });
  await page.route("**/api/prompt", () => { held(); });
  let answer!: () => void;
  const asked = new Promise<void>(resolve => { answer = resolve; });
  await page.route("**/api/prompt/receipt?**", async route => { await asked; await route.continue(); });
  await page.locator("#prompt").fill(message);
  await expect(page.locator("#primaryButton")).toBeEnabled();
  await page.locator("#primaryButton").click();
  await requested;
  await page.reload();

  await expect(page.locator("#connectionStatus")).toBeHidden();
  await expect(page.locator("#prompt")).toHaveValue("");
  await page.locator("#prompt").fill("Something new");
  answer();
  await expect(page.locator("#prompt")).toHaveValue(`${message}\n\nSomething new`);
});

test("reloading again before the server has answered still does not bring the message back", async ({ page }) => {
  let received!: () => void;
  const reachedServer = new Promise<void>(resolve => { received = resolve; });
  await page.route("**/api/prompt", async route => {
    await route.fetch();
    received();
  });
  let holding = true;
  await page.route("**/api/prompt/receipt?**", async route => { if (!holding) await route.continue(); });
  await page.locator("#prompt").fill(message);
  await expect(page.locator("#primaryButton")).toBeEnabled();
  await page.locator("#primaryButton").click();
  await reachedServer;
  await page.reload();
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await expect(page.locator("#prompt")).toHaveValue("");
  holding = false;
  const secondQuestion = page.waitForResponse(response => response.url().includes("/api/prompt/receipt?"));
  await page.reload();

  expect(await (await secondQuestion).json()).toEqual({ ok: true, accepted: true });
  await expect(page.locator(".message.user", { hasText: message })).toHaveCount(1);
  await expect(page.locator("#prompt")).toHaveValue("");
});

test("a send that fails while the page stays open restores the message", async ({ page }) => {
  await page.route("**/api/prompt", route => route.abort());
  await sendWithAttachment(page);
  await expect(page.locator("#prompt")).toHaveValue(message);
  await expect(page.locator("#attachments")).toContainText("notes.txt");
  await page.reload();
  await expect(page.locator("#prompt")).toHaveValue(message);
});

test("a message is not restored when only the server's answer was lost", async ({ page }) => {
  await page.route("**/api/prompt", async route => { await route.fetch(); await route.abort(); });
  const asked = page.waitForResponse(response => response.url().includes("/api/prompt/receipt?"));
  await sendWithAttachment(page);
  expect(await (await asked).json()).toEqual({ ok: true, accepted: true });
  await expect(page.locator(".message.assistant", { hasText: "Mock response" })).toBeVisible();
  await expect(page.locator(".message.user", { hasText: message })).toHaveCount(1);
  await expect(page.locator("#prompt")).toHaveValue("");
  await expect(page.locator("#attachments")).not.toContainText("notes.txt");
});

// Safari cancels requests as soon as a reload starts, before the page goes away.
// The page then restores the text while it cannot reach the server to ask.
for (const received of [true, false]) {
  test(`text restored while the server could not be asked is ${received ? "taken back if it was" : "kept if it was not"} received`, async ({ page }) => {
    await page.route("**/api/prompt", async route => { if (received) await route.fetch(); await route.abort(); });
    await page.route("**/api/prompt/receipt?**", route => route.abort(), { times: 1 });
    await sendWithAttachment(page);
    await expect(page.locator("#prompt")).toHaveValue(message);
    const asked = page.waitForResponse(response => response.url().includes("/api/prompt/receipt?"));
    await page.reload();

    expect(await (await asked).json()).toEqual({ ok: true, accepted: received });
    await expect(page.locator("#connectionStatus")).toBeHidden();
    await expect(page.locator(".message.user", { hasText: message })).toHaveCount(received ? 1 : 0);
    await expect(page.locator("#prompt")).toHaveValue(received ? "" : message);
    if (received) await expect(page.locator("#attachments")).not.toContainText("notes.txt");
    else await expect(page.locator("#attachments")).toContainText("notes.txt");
  });
}

// Web Locks need a secure context, so they are missing on plain HTTP addresses.
for (const received of [true, false]) {
  test(`without web locks, a reload settles a message that was ${received ? "" : "not "}received`, async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));
    await page.reload();
    await expect(page.locator("#connectionStatus")).toBeHidden();
    let requested!: () => void;
    const sending = new Promise<void>(resolve => { requested = resolve; });
    await page.route("**/api/prompt", async route => { if (received) await route.fetch(); requested(); });
    await sendWithAttachment(page);
    await sending;
    await page.reload();

    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("pi-web-pending-send")))).toEqual([]);
    await expect(page.locator("#prompt")).toHaveValue(received ? "" : message);
    await expect(page.locator(".message.user", { hasText: message })).toHaveCount(received ? 1 : 0);
  });
}

for (const locks of ["with", "without"]) {
  test(`a second tab leaves a message alone while the first is still sending it (${locks} web locks)`, async ({ page, context }) => {
    if (locks === "without") {
      await context.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));
      await page.reload();
      await expect(page.locator("#connectionStatus")).toBeHidden();
    }
    let requested!: () => void;
    const sending = new Promise<void>(resolve => { requested = resolve; });
    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/prompt", async route => { requested(); await released; await route.continue(); });
    await sendWithAttachment(page);
    await sending;

    // A second tab can load the shared draft before the normal input debounce
    // fires. Submitted files must already be out of that draft at dispatch.
    const draft = await page.evaluate(() => {
      const record = JSON.parse(localStorage.getItem("pi-web-session-drafts-v1") || "{}");
      return record.sessions?.["mock-current"];
    });
    expect(draft?.attachments ?? []).toEqual([]);
    const second = await context.newPage();
    await second.goto("/");
    await expect(second.locator("#connectionStatus")).toBeHidden();
    await expect(second.locator("#attachments")).not.toContainText("notes.txt");
    release();
    await expect(second.locator(".message.user", { hasText: message })).toHaveCount(1);
    await expect(second.locator("#prompt")).toHaveValue("");

    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("pi-web-pending-send")))).toEqual([]);
    for (const tab of [page, second]) {
      await tab.reload();
      await expect(tab.locator("#connectionStatus")).toBeHidden();
      await expect(tab.locator("#prompt")).toHaveValue("");
      await expect(tab.locator("#attachments")).not.toContainText("notes.txt");
    }
  });
}
