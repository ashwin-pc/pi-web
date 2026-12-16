import type { Locator, Page } from "@playwright/test";
import { openScriptedPage, pageSettings } from "./helpers/scriptedPage.js";
import { examples } from "../fixtures/scriptedExamples.js";
import { seedInput, seedReply } from "../fixtures/scriptedData.js";
import { rows, record } from "../fixtures/scriptedHost.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";

async function clickMessageAction(
  page: Page,
  message: Locator,
  buttonName: string,
  menuLabel: string,
) {
  const width = page.viewportSize()?.width || 0;
  if (width <= 700) {
    await message.scrollIntoViewIfNeeded();
    const box = await message.boundingBox();
    if (!box) throw new Error("Message is not visible");
    const viewport = page.viewportSize();
    const visibleTop = Math.max(0, box.y);
    const visibleBottom = Math.min(
      viewport?.height || box.y + box.height,
      box.y + box.height,
    );
    await page.mouse.move(
      box.x + box.width / 2,
      (visibleTop + visibleBottom) / 2,
    );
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
    document.addEventListener(
      "click",
      (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        const hiddenInlineAction = target.closest<HTMLButtonElement>(
          ".messageActionButton",
        );
        if (
          !hiddenInlineAction ||
          hiddenInlineAction.getClientRects().length > 0
        )
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
  });
});

test.describe("message actions", () => {
  test("edits and reruns user messages via tree navigation", async ({
    sdkApp: app,
    page,
  }) => {
    const id = await app.create(examples.messageRerun);
    await app.prompt(id, seedInput);
    await app.idle(id);
    const seedRows = rows((await app.messages(id)).messages);
    const seedAssistant = seedRows.find((row) => row.role === "assistant");
    expect(seedAssistant?.entryId).toEqual(expect.any(String));
    const binding = await openScriptedPage(
      app,
      page,
      examples.messageRerun,
      pageSettings.markdown,
      id,
    );

    const user = page
      .locator(".message.user", { hasText: "Can you add image attachments?" })
      .first();
    await clickMessageAction(page, user, "Edit message from here", "Edit");

    await expect(page.locator("#prompt")).toHaveValue(
      "Can you add image attachments?",
    );
    await expect(
      page.locator(".message.system", { hasText: "Loaded an earlier prompt" }),
    ).toBeVisible();

    // Restore the captured actual seed-assistant position through the public
    // SDK tree API on this SAME session; no injected history or guessed IDs.
    await app.request("/api/session/tree/navigate", {
      sessionId: id,
      targetId: seedAssistant!.entryId,
    });
    await page.reload();

    const rerunUser = page
      .locator(".message.user", { hasText: "Can you add image attachments?" })
      .first();
    await clickMessageAction(
      page,
      rerunUser,
      "Rerun message from here",
      "Rerun",
    );

    await expect(
      page.locator(".message.user", {
        hasText: "Can you add image attachments?",
      }),
    ).toHaveCount(1);
    await expect(
      page.locator(".message.assistant", { hasText: "Mock response" }),
    ).toBeVisible();

    await app.idle(id);
    expect(app.requests(id)).toHaveLength(2);
    expect(
      app.requests(id)[1]!.messages.filter((row) => row.role !== "system"),
    ).toMatchObject([
      { role: "user", content: [{ type: "text", text: seedInput }] },
    ]);
    const active = rows((await app.messages(id)).messages).filter(
      (row) => row.role !== "system",
    );
    expect(active.map((row) => row.role)).toEqual(["user", "assistant"]);
    expect(record(active[1]!.raw)).toMatchObject({
      stopReason: "stop",
      content: [{ type: "text", text: "Mock response." }],
    });
  });

  test("continues from an assistant message by moving the active tree position", async ({
    sdkApp: app,
    page,
  }) => {
    const id = await app.create(examples.messageContinue);
    await app.prompt(id, seedInput);
    await app.idle(id);
    const seedRows = rows((await app.messages(id)).messages);
    const seedAssistant = seedRows.find((row) => row.role === "assistant");
    expect(seedAssistant?.entryId).toEqual(expect.any(String));
    const binding = await openScriptedPage(
      app,
      page,
      examples.messageContinue,
      pageSettings.markdown,
      id,
    );

    await page.locator("#prompt").fill("branch followup");
    await page.locator("#primaryButton").click();
    await expect(
      page.locator(".message.user", { hasText: "branch followup" }),
    ).toBeVisible();
    await expect(
      page.locator(".message.assistant", { hasText: "Mock response" }),
    ).toBeVisible();

    const firstAssistant = page
      .locator(".message.assistant", { hasText: "Image attachment support" })
      .first();
    await clickMessageAction(
      page,
      firstAssistant,
      "Continue from this assistant message",
      "Continue",
    );

    await expect(
      page.locator(".message.user", { hasText: "branch followup" }),
    ).toHaveCount(0);

    // Continue navigates to a genuine existing assistant entry; it does not
    // submit another prompt or require an invented third provider callback.
    await app.idle(id);
    expect(app.requests(id)).toHaveLength(2);
    const active = rows((await app.messages(id)).messages).filter(
      (row) => row.role !== "system",
    );
    expect(active.map((row) => row.role)).toEqual(["user", "assistant"]);
    expect(active[1]!.entryId).toBe(seedAssistant!.entryId);
    expect(record(active[1]!.raw).content).toEqual([
      { type: "text", text: seedReply },
    ]);
    expect((await app.get(`/api/session/tree?sessionId=${id}`)).leafId).toBe(
      seedAssistant!.entryId,
    );
  });
});
