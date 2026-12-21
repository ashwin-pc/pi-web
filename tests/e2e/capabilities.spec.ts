import { expect, test } from "@playwright/test";

const limitedCapabilities = {
  harness: "limited",
  queue: false,
  steering: false,
  followUp: false,
  thinkingLevel: false,
  tree: false,
  compaction: false,
  retry: false,
  bash: false,
  extensions: false,
  interactions: false,
};

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test("hides harness-specific controls when capabilities are absent", async ({ page }) => {
  await page.request.post("/api/mock/state", { data: { capabilities: limitedCapabilities, queue: undefined, thinkingLevel: undefined, thinkingLevels: undefined } });
  await page.goto("/");
  await expect(page.locator("#queueToggle")).toBeHidden();
  await expect(page.locator("#conversationTreeButton")).toBeHidden();
  await page.locator("#modelSettingsButton").click();
  await expect(page.locator("#thinkingSelect")).toBeHidden();
  await expect(page.locator("#extensionFooter")).toBeEmpty();
  await page.locator("#prompt").fill("/");
  await expect(page.locator("#slashCommands")).toBeVisible();
  await expect(page.locator(".slashCommandItem", { hasText: "/compact" })).toHaveCount(0);
});

test("keyboard shortcuts and the action search respect absent capabilities", async ({ page }) => {
  await page.request.post("/api/mock/state", { data: { capabilities: limitedCapabilities, queue: undefined, thinkingLevel: undefined, thinkingLevels: undefined } });
  const treeRequests: string[] = [];
  page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/session/tree") treeRequests.push(request.url()); });
  await page.goto("/");
  await expect(page.locator("#conversationTreeButton")).toBeHidden();

  // The key for a control this session does not have does nothing.
  await page.locator("#prompt").blur();
  await page.keyboard.press("t");
  await page.keyboard.press("Control+Shift+L");
  await expect(page.locator(".conversationTreePanel")).toBeHidden();
  expect(treeRequests).toEqual([]);

  // The action search lists those actions as unavailable rather than running them.
  await page.keyboard.press("Control+K");
  const palette = page.locator(".commandPalette");
  for (const action of ["Conversation tree", "Cycle reasoning level", "Switch queue mode"]) {
    await page.locator(".commandPaletteInput").fill(action);
    await expect(palette.getByRole("option").first()).toContainText(action);
    await expect(palette.getByRole("option").first()).toHaveAttribute("aria-disabled", "true");
  }
  await page.locator(".commandPaletteInput").fill("Conversation tree");
  await page.keyboard.press("Enter");
  await expect(palette).toBeVisible();
  expect(treeRequests).toEqual([]);
});
