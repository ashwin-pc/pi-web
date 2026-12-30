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
