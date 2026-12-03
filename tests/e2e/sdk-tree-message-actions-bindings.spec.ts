import { test, expect } from "./helpers/scriptedProviderTest.js";
import type { Locator, Page } from "@playwright/test";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Original device branches and the 650ms native pointer hold are preserved.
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
  // openMessageActions performs the exact original markdown settings patch and
  // genuine settled SDK seed before navigation, replacing mock/reset only.
});

test.describe("message actions", () => {
  test("base-f6f13dee9d5d message-actions:72-90 edits and reruns user messages via tree navigation", async ({ sdkApp: app, page }) => {
    const { binding } = await ScriptedProviderPage.openMessageActions(app, page, "messageRerun");

    const user = page.locator(".message.user", { hasText: "Can you add image attachments?" }).first();
    await clickMessageAction(page, user, "Edit message from here", "Edit");

    await expect(page.locator("#prompt")).toHaveValue("Can you add image attachments?");
    await expect(page.locator(".message.system", { hasText: "Loaded an earlier prompt" })).toBeVisible();

    // Restore the captured actual seed-assistant position through the public
    // SDK tree API on this SAME session; no injected history or guessed IDs.
    await app.resetMessageActions(binding);
    await page.reload();

    const rerunUser = page.locator(".message.user", { hasText: "Can you add image attachments?" }).first();
    await clickMessageAction(page, rerunUser, "Rerun message from here", "Rerun");

    await expect(page.locator(".message.user", { hasText: "Can you add image attachments?" })).toHaveCount(1);
    await expect(page.locator(".message.assistant", { hasText: "Mock response" })).toBeVisible();

    await app.messageActionsDrain(binding, "rerun");
  });

  test("base-7a6341d0a4ea message-actions:91-104 continues from an assistant message by moving the active tree position", async ({ sdkApp: app, page }) => {
    const { binding } = await ScriptedProviderPage.openMessageActions(app, page, "messageContinue");

    await page.locator("#prompt").fill("branch followup");
    await page.locator("#primaryButton").click();
    await expect(page.locator(".message.user", { hasText: "branch followup" })).toBeVisible();
    await expect(page.locator(".message.assistant", { hasText: "Mock response" })).toBeVisible();

    const firstAssistant = page.locator(".message.assistant", { hasText: "Image attachment support" }).first();
    await clickMessageAction(page, firstAssistant, "Continue from this assistant message", "Continue");

    await expect(page.locator(".message.user", { hasText: "branch followup" })).toHaveCount(0);

    // Continue navigates to a genuine existing assistant entry; it does not
    // submit another prompt or require an invented third provider callback.
    await app.messageActionsDrain(binding, "continue");
  });
});
