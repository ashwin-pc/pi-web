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
  test("stages a first-message edit without navigating, then reruns via tree navigation", async ({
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

    const editNavigations: string[] = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/session/tree/navigate")
        editNavigations.push(request.url());
    });
    const user = page
      .locator(".message.user", { hasText: "Can you add image attachments?" })
      .first();
    await clickMessageAction(page, user, "Edit message from here", "Edit");

    await expect(page.locator("#prompt")).toHaveValue(
      "Can you add image attachments?",
    );
    await expect(page.locator(".composerEditNotice")).toContainText(
      "Send starts a new branch",
    );
    await expect(page.getByRole("button", { name: "Cancel edit" })).toBeVisible();
    await expect(
      page.locator(".message.system", { hasText: "Loaded an earlier prompt" }),
    ).toHaveCount(0);
    expect(rows((await app.messages(id)).messages)).toEqual(seedRows);
    expect((await app.get(`/api/session/tree?sessionId=${id}`)).leafId).toBe(
      seedAssistant!.entryId,
    );
    expect(app.requests(id)).toHaveLength(1);
    expect(editNavigations).toEqual([]);
    await page.getByRole("button", { name: "Cancel edit" }).click();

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

  test("middle-message edit persists as a draft and branches only on Send", async ({
    sdkApp: app,
    page,
  }) => {
    const script = {
      ...examples.messageRerun,
      turns: [
        ...examples.messageRerun.turns,
        ...examples.messageRerun.turns,
      ],
    };
    const id = await app.create(script);
    await app.prompt(id, seedInput);
    await app.idle(id);
    await app.prompt(id, "Original middle prompt");
    await app.idle(id);
    await app.prompt(id, "Old suffix prompt");
    await app.idle(id);
    const original = rows((await app.messages(id)).messages);
    const oldLeaf = (await app.get(`/api/session/tree?sessionId=${id}`)).leafId;
    await openScriptedPage(app, page, script, pageSettings.markdown, id);
    const navigationRequests: string[] = [];
    const editRequests: Record<string, unknown>[] = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (path === "/api/session/tree/navigate") navigationRequests.push(path);
      if (path === "/api/prompt/edit") editRequests.push(request.postDataJSON());
    });
    const prompt = page.locator("#prompt");
    await prompt.fill("Previously unsent draft");
    const middle = page.locator(".message.user", { hasText: "Original middle prompt" });
    await clickMessageAction(page, middle, "Edit message from here", "Edit");
    await expect(page.locator(".composerEditNotice")).toContainText("Send starts a new branch");
    await expect(page.getByRole("button", { name: "Cancel edit" })).toBeVisible();
    await prompt.fill("Revised middle prompt");
    await page.reload();
    await expect(prompt).toHaveValue("Revised middle prompt");
    await expect(page.locator(".composerEditNotice")).toContainText("Send starts a new branch");
    await expect(page.locator(".message.system", { hasText: "Loaded an earlier prompt" })).toHaveCount(0);
    await expect(page.locator(".message.user", { hasText: "Old suffix prompt" })).toBeVisible();
    expect(rows((await app.messages(id)).messages)).toEqual(original);
    expect((await app.get(`/api/session/tree?sessionId=${id}`)).leafId).toBe(oldLeaf);
    expect(app.requests(id)).toHaveLength(3);
    expect(navigationRequests).toEqual([]);
    expect(editRequests).toEqual([]);
    await page.getByRole("button", { name: "Cancel edit" }).click();
    await expect(prompt).toHaveValue("Previously unsent draft");
    await expect(page.locator(".composerEditNotice")).toBeHidden();
    expect(rows((await app.messages(id)).messages)).toEqual(original);
    expect((await app.get(`/api/session/tree?sessionId=${id}`)).leafId).toBe(oldLeaf);
    expect(app.requests(id)).toHaveLength(3);

    await clickMessageAction(page, middle, "Edit message from here", "Edit");
    await prompt.fill("Revised middle prompt");
    const submitted = page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/prompt/edit" &&
      response.request().method() === "POST",
    );
    await page.locator("#primaryButton").click();
    expect((await submitted).ok()).toBe(true);
    await app.idle(id);
    expect(editRequests).toHaveLength(1);
    expect(editRequests[0]).toMatchObject({ message: "Revised middle prompt" });
    expect(app.requests(id)).toHaveLength(4);
    const nextContext = app.requests(id)[3]!.messages.filter(row => row.role !== "system");
    expect(nextContext).toMatchObject([
      { role: "user", content: [{ type: "text", text: seedInput }] },
      { role: "assistant", content: [{ type: "text", text: seedReply }] },
      { role: "user", content: [{ type: "text", text: "Revised middle prompt" }] },
    ]);
    expect(nextContext).toHaveLength(3);
    const branched = rows((await app.messages(id)).messages).filter(row => row.role !== "system");
    expect(branched.map(row => row.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(branched.slice(0, 2)).toEqual(original.filter(row => row.role !== "system").slice(0, 2));
    await expect(page.locator(".message.user", { hasText: "Old suffix prompt" })).toHaveCount(0);
    await expect(page.locator(".message.user", { hasText: "Revised middle prompt" })).toBeVisible();

    // The original suffix is retained in the real Pi tree, not overwritten.
    await app.request("/api/session/tree/navigate", { sessionId: id, targetId: oldLeaf });
    await page.reload();
    expect(rows((await app.messages(id)).messages)).toEqual(original);
    expect((await app.get(`/api/session/tree?sessionId=${id}`)).leafId).toBe(oldLeaf);
    await expect(page.locator(".message.user", { hasText: "Old suffix prompt" })).toBeVisible();
    await expect(page.locator(".message.user", { hasText: "Revised middle prompt" })).toHaveCount(0);
    expect(app.requests(id)).toHaveLength(4);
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
