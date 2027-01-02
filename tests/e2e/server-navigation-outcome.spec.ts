import { expect, test } from "@playwright/test";
import { openLauncherAction } from "./helpers/actionLauncher.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { unappliedServerNavigation } from "../../src/app/conversationNavigation.js";

// Synthetic frontend route fault; the mock server still executes its real POST.
test("reports a committed server leaf when its response cannot be applied", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.goto("/?sessionId=mock-current");
  await expect(page.locator("#messages")).toContainText("Can you add image attachments?");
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
  await expect(panel.getByRole("treeitem", { name: /Actually, make the attachment picker mobile-first/i })).toBeVisible();
  // Draft after the panel opens: on the mobile viewport a taller composer shows
  // "Jump to latest", which covers this launcher item (unrelated to this case).
  await page.locator("#prompt").fill("Do not overwrite this draft");
  // An explicit Continue still commits navigation from the panel; Edit is local.
  await panel.getByRole("treeitem", { name: /Use a bottom sheet/i }).click();
  const returned = page.waitForResponse("**/api/session/tree/navigate");
  await panel.getByRole("button", { name: "Continue from here" }).click();
  await (await returned).finished();
  // The route's independent server read happened before delivering the bad DTO.
  // Establish that mutation receipt even if the subsequent UI assertion fails.
  expect(committedLeaf).not.toBeUndefined(); expect(committedLeaf).not.toEqual(before.leafId);
  await expect(panel.getByText(unappliedServerNavigation, { exact: true })).toBeVisible();
  await expect(page.locator("#prompt")).toHaveValue("Do not overwrite this draft");
  await expect(page.locator("#messages .message.system", { hasText: "Loaded an earlier prompt" })).toHaveCount(0);
});

test("tree actions are usable again after leaving the session mid-navigation", async ({ page }, testInfo) => {
  // On the mobile and tablet viewports the open tree panel covers the session bar.
  test.skip(testInfo.project.name !== "desktop", "the session bar is not reachable while the tree panel is open");
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { pinnedSessions: [{ id: "mock-current" }, { id: "mock-older" }] });
  await page.goto("/?sessionId=mock-current");
  await expect(page.locator("#messages")).toContainText("Can you add image attachments?");
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let captured!: () => void; const seen = new Promise<void>(resolve => { captured = resolve; });
  let delivered!: () => void; const done = new Promise<void>(resolve => { delivered = resolve; });
  await page.route("**/api/session/tree/navigate", async route => {
    const response = await route.fetch(); captured(); await gate;
    await route.fulfill({ response }); delivered();
  });
  try {
    await openLauncherAction(page, "Conversation tree");
    const panel = page.locator(".conversationTreePanel");
    await panel.getByRole("treeitem", { name: /Actually, make the attachment picker mobile-first/i }).click();
    const action = panel.getByRole("button", { name: "Summarize & jump", exact: true });
    await action.click(); await seen;
    await expect(panel).toHaveClass(/loading/); await expect(action).toBeDisabled();
    await page.locator('.sessionBarTab[data-session-id="mock-older"] .sessionBarTabOpen').click();
    await expect(page.locator("#statusTitle")).not.toHaveText("Current mock session");
    release(); await done;
    await expect(panel).not.toHaveClass(/loading/);
    await expect(action).toBeEnabled();
  } finally { release(); await page.unrouteAll({ behavior: "wait" }); }
});
