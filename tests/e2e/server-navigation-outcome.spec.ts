import { expect, test } from "@playwright/test";
import { openLauncherAction } from "./helpers/actionLauncher.js";
import { unappliedServerNavigation } from "../../src/app/conversationNavigation.js";

// Synthetic frontend route fault; the mock server still executes its real POST.
test("reports a committed server leaf when its response cannot be applied", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.goto("/?sessionId=mock-current");
  await expect(page.locator("#messages")).toContainText("Can you add image attachments?");
  await page.locator("#prompt").fill("Do not overwrite this draft");
  const before = await (await page.request.get("/api/session/tree?sessionId=mock-current")).json();
  let committedLeaf: unknown;
  await page.route("**/api/session/tree/navigate", async route => {
    const response = await route.fetch();
    const body: Record<string, unknown> = await response.json();
    const after = await (await page.request.get("/api/session/tree?sessionId=mock-current")).json();
    committedLeaf = after.leafId;
    const state = body.state;
    await route.fulfill({ response, json: { ...body, state: { ...(state && typeof state === "object" ? state : {}), sessionId: "unexpected-session" } } });
  });
  await openLauncherAction(page, "Conversation tree");
  const panel = page.locator(".conversationTreePanel");
  await panel.getByRole("treeitem", { name: /Actually, make the attachment picker mobile-first/i }).click();
  const returned = page.waitForResponse("**/api/session/tree/navigate");
  await panel.getByRole("button", { name: "Edit from here" }).click();
  await (await returned).finished();
  // The route's independent server read happened before delivering the bad DTO.
  // Establish that mutation receipt even if the subsequent UI assertion fails.
  expect(committedLeaf).not.toBeUndefined(); expect(committedLeaf).not.toEqual(before.leafId);
  await expect(panel.getByText(unappliedServerNavigation, { exact: true })).toBeVisible();
  await expect(page.locator("#prompt")).toHaveValue("Do not overwrite this draft");
  await expect(page.locator("#messages .message.system", { hasText: "Loaded an earlier prompt" })).toHaveCount(0);
});
