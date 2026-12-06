import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { openLauncherAction } from "./helpers/actionLauncher.js";
import type { Page } from "@playwright/test";

async function openConversationTree(page: Page) {
  await openLauncherAction(page, "Conversation tree");
  const panel = page.locator(".conversationTreePanel");
  await expect(panel).toBeVisible();
  return panel;
}

async function navigate(app: Parameters<typeof ScriptedProviderPage.prepareNativeTools>[0], page: Page, sessionId: string) {
  const target = new URL("/", app.listenerReceipt.origin);
  target.searchParams.set("sessionId", sessionId);
  await page.goto(target.href);
}

test("base-cf8b2e75ef68 pi-web:1348-1361 renders tool results as tool cards instead of tool bubbles", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.prepareNativeTools(app, page, "tool");
  await navigate(app, page, fixture.binding.sessionId);
  await page.locator("#prompt").fill("use tool");
  await page.locator("#primaryButton").click();

  const card = page.locator(".toolCard.toolCard--success").last();
  await expect(card).toBeVisible();
  await expect(card.locator(".toolCardName")).toHaveText("read");
  await expect(card.locator(".toolCardSubtitle")).toHaveText(fixture.readPath);
  await expect(card.locator(".toolCardBody")).toContainText("file contents here");
  await expect(page.locator(".toolCard--running")).toHaveCount(0);
  await expect(page.locator(".message.tool")).toHaveCount(0);
  await fixture.drainAndVerify();
});

test("base-3cd59d9af811 pi-web:1362-1378 restores pending tool calls after refresh", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.prepareNativeTools(app, page, "pending");
  await navigate(app, page, fixture.binding.sessionId);
  await page.locator("#prompt").fill("pending tool refresh");
  await page.locator("#primaryButton").click();

  const liveCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
  await expect(liveCard).toBeVisible();
  await expect(liveCard.locator(".toolCardSubtitle")).toHaveText(fixture.readPath);

  await page.reload();

  const restoredCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
  await expect(restoredCard).toBeVisible();
  await expect(restoredCard.locator(".toolCardSubtitle")).toHaveText(fixture.readPath);
  await expect(page.locator(".message.tool")).toHaveCount(0);
  await fixture.drainAndVerify();
});

test("base-abef0253c455 conversation-tree:44-59 filters tool entries out of the default tree and shows them in all entries", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.prepareNativeTools(app, page, "treeEdit");
  await navigate(app, page, fixture.binding.sessionId);
  await page.locator("#prompt").fill("edit diff");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".toolCard", { hasText: "edit" }).last()).toBeVisible();

  const panel = await openConversationTree(page);
  await expect(panel).not.toContainText(`Tool call: edit ${fixture.editPath}`);
  await expect(panel).not.toContainText("Tool result: edit");
  await expect(panel.getByRole("treeitem", { name: /edit diff/i })).toBeVisible();

  await panel.locator(".conversationTreeFilter").selectOption("all");
  await expect(panel).toContainText(`Tool call: edit ${fixture.editPath}`);
  await expect(panel).toContainText("Tool result: edit");
  await fixture.drainAndVerify();
});

test("base-902e839c86d8 pi-web:1474-1498 renders edit tool calls as a responsive intraline diff with an icon layout toggle", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.prepareNativeTools(app, page, "edit");
  await navigate(app, page, fixture.binding.sessionId);
  await page.locator("#prompt").fill("edit diff");
  await page.locator("#primaryButton").click();

  const card = page.locator(".toolCard.toolCard--success", { hasText: "edit" }).last();
  await expect(card).toBeVisible();
  await expect(card.locator(".toolCardName")).toHaveText("edit");
  await expect(card.locator(".toolCardSubtitle")).toHaveText(fixture.editPath);
  const startsStacked = (page.viewportSize()?.width || 0) <= 700;
  await expect(card.locator(".diffContainer")).toHaveClass(startsStacked ? /diffContainer--stacked/ : /diffContainer--sideBySide/);
  await expect(card.locator(".diffLayoutToggle")).toHaveAttribute("aria-label", startsStacked ? "Switch to side-by-side diff view" : "Switch to top/bottom diff view");
  await expect(card.locator(".diffLayoutToggle svg")).toHaveCount(1);
  await expect(card.locator(".diffLine--changed")).toHaveCount(2);
  await expect(card.locator(".diffWord--del", { hasText: "41" })).toBeVisible();
  await expect(card.locator(".diffWord--add", { hasText: "42" })).toBeVisible();
  await expect(card.locator(".diffWord--del", { hasText: "log" })).toBeVisible();
  await expect(card.locator(".diffWord--add", { hasText: "info" })).toBeVisible();
  await expect(card.locator(".toolCardBody")).toHaveCount(0);

  await card.locator(".diffLayoutToggle").click();
  await expect(card.locator(".diffContainer")).toHaveClass(startsStacked ? /diffContainer--sideBySide/ : /diffContainer--stacked/);
  await expect(card.locator(".diffLayoutToggle")).toHaveAttribute("aria-label", startsStacked ? "Switch to top/bottom diff view" : "Switch to side-by-side diff view");
  await fixture.drainAndVerify();
});

test("base-0626a37c1e7d pi-web:1499-1514 renders edit diffs for flat oldText/newText args", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.prepareNativeTools(app, page, "flat");
  await navigate(app, page, fixture.binding.sessionId);
  await page.locator("#prompt").fill("flat edit");
  await page.locator("#primaryButton").click();

  const card = page.locator(".toolCard.toolCard--success", { hasText: "edit" }).last();
  await expect(card).toBeVisible();
  await expect(card.locator(".toolCardName")).toHaveText("edit");
  await expect(card.locator(".toolCardSubtitle")).toHaveText(fixture.editPath);
  await expect(card.locator(".diffContainer")).toBeVisible();
  await expect(card.locator(".diffLine--changed")).toHaveCount(2);
  await expect(card.locator(".diffWord--del", { hasText: "41" })).toBeVisible();
  await expect(card.locator(".diffWord--add", { hasText: "42" })).toBeVisible();
  await expect(card.locator(".toolCardBody")).toHaveCount(0);
  await fixture.drainAndVerify();
});
