import { expect, type Locator, type Page, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

async function clickMessageAction(page: Page, message: Locator, buttonName: string, menuLabel: string) {
  const width = page.viewportSize()?.width || 0;
  if (width <= 700) {
    await message.scrollIntoViewIfNeeded();
    const box = await message.boundingBox();
    if (!box) throw new Error("Message is not visible");
    const viewport = page.viewportSize();
    const visibleTop = Math.max(0, box.y);
    const visibleBottom = Math.min(viewport?.height || box.y + box.height, box.y + box.height);
    await page.mouse.move(box.x + box.width / 2, (visibleTop + visibleBottom) / 2);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    const menu = page.locator(".messageActionMenu");
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: menuLabel, exact: true }).click();
    return;
  }

  await message.hover();
  await message.getByRole("button", { name: buttonName }).click();
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const hiddenInlineAction = target.closest<HTMLButtonElement>(".messageActionButton");
      if (!hiddenInlineAction || hiddenInlineAction.getClientRects().length > 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  });

  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", {
    data: {
      appearance: { density: "comfortable", accentColor: "#e2b15f", loadingAnimation: "fireworks" },
      composer: { queueMode: "steer", expanded: false },
      defaults: { model: null, thinkingLevel: null },
    },
  });
});

test.describe("message actions", () => {
  test("copies user and assistant messages", async ({ page }) => {
    await page.addInitScript(() => {
      let copied = "";
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => { copied = text; (window as any).__copiedText = text; },
          readText: async () => copied,
        },
      });
    });

    await page.goto("/");

    const user = page.locator(".message.user", { hasText: "Can you add image attachments?" }).first();
    await clickMessageAction(page, user, "Copy user message", "Copy");
    await expect.poll(() => page.evaluate(() => (window as any).__copiedText)).toBe("Can you add image attachments?");

    const assistant = page.locator(".message.assistant", { hasText: "Image attachment support" }).first();
    await clickMessageAction(page, assistant, "Copy assistant message", "Copy");
    await expect.poll(() => page.evaluate(() => (window as any).__copiedText)).toContain("## Image attachment support");
  });

  test("edits and reruns user messages via tree navigation", async ({ page }) => {
    await page.goto("/");

    const user = page.locator(".message.user", { hasText: "Can you add image attachments?" }).first();
    await clickMessageAction(page, user, "Edit message from here", "Edit");

    await expect(page.locator("#prompt")).toHaveValue("Can you add image attachments?");
    await expect(page.locator(".message.system", { hasText: "Loaded an earlier prompt" })).toHaveCount(0);
    await expect(page.locator(".composerEditNotice")).toContainText("Send starts a new branch");
    await expect(page.locator(".message.assistant", { hasText: "Image attachment support" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel edit" }).click();

    await page.request.post("/api/mock/reset");
    await page.reload();

    const rerunUser = page.locator(".message.user", { hasText: "Can you add image attachments?" }).first();
    await clickMessageAction(page, rerunUser, "Rerun message from here", "Rerun");

    await expect(page.locator(".message.user", { hasText: "Can you add image attachments?" })).toHaveCount(1);
    await expect(page.locator(".message.assistant", { hasText: "Mock response" })).toBeVisible();
  });

  test("Pi edit follows only its conversation on session switches; keyboard actions respect edit mode", async ({ page }) => {
    await seedSessionUiState(page, { pinnedSessions: [{ id: "mock-current" }, { id: "mock-older" }] });
    await page.goto("/?sessionId=mock-current");
    const prompt = page.locator("#prompt");
    const cancel = page.getByRole("button", { name: "Cancel edit" });
    const tab = (id: string) => page.locator(`.sessionBarTab[data-session-id="${id}"] .sessionBarTabOpen`);
    const user = page.locator(".message.user", { hasText: "Can you add image attachments?" }).first();
    await expect(user).toBeVisible();
    await prompt.fill("Original unsent draft");
    await clickMessageAction(page, user, "Edit message from here", "Edit");
    await prompt.fill("Local correction");
    // CSS hiding alone does not disable the shortcuts or palette.
    for (const selector of ['#attachButton', '#queueToggle']) {
      await expect(page.locator(selector)).toBeHidden();
      expect.soft(await page.locator(selector).evaluate((button: HTMLButtonElement) => button.hidden || button.disabled)).toBe(true);
    }
    await tab("mock-older").click();
    await expect(page.locator("#messages")).toContainText("Resumed older session.");
    await expect(cancel).toBeHidden();
    await expect(prompt).toHaveValue("");
    await prompt.fill("Another draft");
    await tab("mock-current").click();
    await expect(prompt).toHaveValue("Local correction");
    await expect(page.locator(".message.assistant", { hasText: "Image attachment support" })).toBeVisible();
    await cancel.click();
    await expect(prompt).toHaveValue("Original unsent draft");
    await expect(page.locator("#attachButton")).toBeVisible();
    await tab("mock-older").click();
    await expect(prompt).toHaveValue("Another draft");
  });

  test("a changed Pi branch rejects a staged edit without navigating or losing the draft", async ({ page }) => {
    await page.goto("/?sessionId=mock-current");
    const user = page.locator(".message.user", { hasText: "Can you add image attachments?" }).first();
    await expect(user).toBeVisible();
    const prompt = page.locator("#prompt");
    await prompt.fill("Draft to keep");
    const tree = async () => (await page.request.get("/api/session/tree?sessionId=mock-current")).json();
    const before = await tree();
    const writes: string[] = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (path === "/api/session/tree/navigate" || path.startsWith("/api/prompt")) writes.push(path);
    });
    await clickMessageAction(page, user, "Edit message from here", "Edit");
    await expect(prompt).toHaveValue("Can you add image attachments?");
    await prompt.fill("Staged correction");
    expect(await tree()).toEqual(before);
    expect(writes).toEqual([]);
    // Another viewer explicitly switched branches before this editor submitted.
    expect((await page.request.post("/api/session/tree/navigate", { data: { sessionId: "mock-current", targetId: "mock-a-alt" } })).ok()).toBe(true);
    await expect(page.locator("#messages")).toContainText("Use a bottom sheet");
    const moved = await tree();
    const receipt = page.waitForResponse("**/api/prompt/edit");
    await page.locator("#primaryButton").click();
    expect((await receipt).status()).toBe(409);
    await expect(page.locator(".composerEditNotice")).toContainText("The conversation changed");
    await expect(prompt).toHaveValue("Staged correction");
    expect(writes).toEqual(["/api/prompt/edit"]);
    expect(await tree()).toEqual(moved);
    await page.getByRole("button", { name: "Cancel edit" }).click();
    await expect(prompt).toHaveValue("Draft to keep");
  });

  test("Rerun reports committed navigation without using a rejected DTO", async ({ page }) => {
      // Synthetic frontend route fault; not SDK lifecycle/transport evidence.
      await page.goto("/?sessionId=mock-current");
      await expect(page.locator("#messages")).toContainText("Can you add image attachments?");
      await page.locator("#prompt").fill("Keep the current draft");
      const before = await (await page.request.get("/api/session/tree?sessionId=mock-current")).json();
      let committedLeaf: unknown; let promptPosts = 0;
      page.on("request", request => { if (new URL(request.url()).pathname === "/api/prompt" && request.method() === "POST") promptPosts++; });
      await page.route("**/api/session/tree/navigate", async route => {
        const response = await route.fetch(); const body: Record<string, unknown> = await response.json();
        const after = await (await page.request.get("/api/session/tree?sessionId=mock-current")).json(); committedLeaf = after.leafId;
        const state = body.state;
        await route.fulfill({ response, json: { ...body, state: { ...(state && typeof state === "object" ? state : {}), sessionId: "unexpected-session" } } });
      });
      const user = page.locator(".message.user", { hasText: "Can you add image attachments?" }).first();
      const returned = page.waitForResponse("**/api/session/tree/navigate");
      await clickMessageAction(page, user, "Rerun message from here", "Rerun");
      await (await returned).finished();
      expect(committedLeaf).not.toBeUndefined(); expect(committedLeaf).not.toEqual(before.leafId);
      await expect(page.locator(".message.system", { hasText: "Server navigation completed, but its result could not be applied" })).toBeVisible();
      await expect(page.locator("#prompt")).toHaveValue("Keep the current draft"); expect(promptPosts).toBe(0);
  });

  test("continues from an assistant message by moving the active tree position", async ({ page }) => {
    await page.goto("/");

    await page.locator("#prompt").fill("branch followup");
    await page.locator("#primaryButton").click();
    await expect(page.locator(".message.user", { hasText: "branch followup" })).toBeVisible();
    await expect(page.locator(".message.assistant", { hasText: "Mock response" })).toBeVisible();

    const firstAssistant = page.locator(".message.assistant", { hasText: "Image attachment support" }).first();
    await clickMessageAction(page, firstAssistant, "Continue from this assistant message", "Continue");

    await expect(page.locator(".message.user", { hasText: "branch followup" })).toHaveCount(0);
  });
});
