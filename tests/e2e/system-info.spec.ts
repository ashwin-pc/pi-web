import { expect, test } from "@playwright/test";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test("system information is available from the session drawer", async ({ page }) => {
  await page.goto("/");

  const response = await page.request.get("/api/system-info");
  expect(response.ok()).toBe(true);
  const payload = await response.json();
  expect(payload).toMatchObject({
    ok: true,
    system: {
      piWeb: { version: expect.any(String), nodeVersion: expect.stringMatching(/^v/) },
      pi: { version: expect.any(String), agentDirectory: expect.any(String) },
      host: {
        hostname: expect.any(String),
        architecture: expect.any(String),
        logicalCpuCount: expect.any(Number),
        totalMemoryBytes: expect.any(Number),
      },
    },
  });

  await page.locator("#sessionButton").click();
  const systemEntry = page.locator("#sessionDrawerInfoButton");
  await expect(systemEntry).toHaveAccessibleName(/^System: (Connected|Extension issue)$/);
  await expect(systemEntry).toHaveAttribute("title", /^System: (Connected|Extension issue)$/);
  await expect(systemEntry).toHaveAttribute("data-status", /^(connected|extension-issue)$/);
  await expect(systemEntry.locator(".systemStatusIcon svg")).toHaveCount(1);
  await systemEntry.click();
  await expect(systemEntry).toHaveAttribute("aria-expanded", "true");
  const panel = page.locator("#systemInfoPanel");
  if (!await panel.isVisible()) await page.locator("#settingsNavOverview").click();
  await expect(panel).toBeVisible();
  await expect(page.locator("#sessionDrawer")).toBeHidden();
  await expect(page.locator("#settingsPanel")).toHaveAttribute("data-scope", "system");
  await expect(panel.getByRole("heading", { name: "System information" })).toBeVisible();
  await expect(panel.getByRole("heading", { name: "pi", exact: true })).toBeVisible();
  await expect(panel.getByRole("heading", { name: "pi-web runtime" })).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Host machine" })).toBeVisible();
  await expect(panel).toContainText("Agent directory");
  await expect(panel).toContainText("Operating system");
  await expect(panel.getByRole("button", { name: "Copy system report" })).toBeVisible();
  await page.locator("#settingsCloseButton").click();
  await expect(systemEntry).toHaveAttribute("aria-expanded", "false");
});

test("system entry exposes extension failures with icon and text", async ({ page }) => {
  await page.route("**/api/extensions/status?*", route => route.fulfill({ json: { ok: true, status: { state: "degraded", attempt: 1, extensionCount: 1, errors: [{ path: "broken.ts", error: "boom" }], message: "Extension failed" } } }));
  await page.goto("/");
  await page.locator("#sessionButton").click();
  const systemEntry = page.locator("#sessionDrawerInfoButton");
  await expect(systemEntry).toHaveText("System");
  await expect(systemEntry).toHaveAccessibleName("System: Extension issue");
  await expect(systemEntry).toHaveAttribute("title", "System: Extension issue");
  await expect(systemEntry).toHaveAttribute("data-status", "extension-issue");
  await expect(systemEntry.locator(".systemStatusIcon svg")).toHaveCount(1);
});

for (const delayedBootstrap of [false, true]) {
test(`renders an interactive system-info contribution and reports invocation failures${delayedBootstrap ? " during bootstrap refresh overlap" : ""}`, async ({ page }) => {
  await page.request.post("/api/mock/state", { data: {
    webContributions: [{ version: 1, key: "runtime-tools", slot: "system-info", kind: "rendered", title: "Runtime tools", label: "Tools" }],
  } });
  const invocations: any[] = [];
  await page.route("**/api/web-contributions/invoke", async (route) => {
    const input = route.request().postDataJSON();
    invocations.push(input);
    if (input.event?.action === "explode") {
      await route.fulfill({ status: 500, json: { ok: false, error: "Probe failed" } });
      return;
    }
    await route.fulfill({ json: {
      ok: true,
      title: "Runtime tools",
      html: `<form><input name="query" value=""><input type="checkbox" name="scope" value="host" checked><input type="checkbox" name="scope" value="process" checked><button type="submit" data-web-action="run" data-web-payload='{"depth":2}'>Run probe</button></form><button data-web-action="explode">Fail probe</button>`,
    } });
  });

  let releaseBootstrap = () => {};
  if (delayedBootstrap) {
    const bootstrapReleased = new Promise<void>(resolve => { releaseBootstrap = resolve; });
    let systemInfoReads = 0;
    await page.route("**/api/system-info", async route => {
      const isBootstrap = ++systemInfoReads === 1;
      const response = await route.fetch();
      if (isBootstrap) await bootstrapReleased;
      await route.fulfill({ response });
    });
  }

  try {
  await page.goto("/");
  await openSessionDrawerFooterAction(page, "System");
  const panel = page.locator("#systemInfoPanel");
  if (!await panel.isVisible()) await page.locator("#settingsNavOverview").click();
  await expect(panel.getByRole("heading", { name: "Runtime tools" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Run probe" })).toBeVisible();
  if (delayedBootstrap) {
    // Let the trigger refresh render first, then complete the real startup fetch.
    // Both refreshes legitimately invoke the contribution without an action event.
    await expect.poll(() => invocations.filter(input => !input.event).length).toBe(1);
    releaseBootstrap();
    await expect.poll(() => invocations.filter(input => !input.event).length).toBe(2);
    await expect(panel.locator(".systemInfoExtensionBody")).not.toHaveAttribute("aria-busy", "true");
  }
  expect(invocations.some(input => !input.event)).toBe(true);

  await panel.locator('input[name="query"]').fill("disk usage");
  await panel.getByRole("button", { name: "Run probe" }).click();
  await expect.poll(() => invocations.filter(input => input.event?.action === "run").length).toBe(1);
  const runInvocation = {
    sessionId: "mock-current", slot: "system-info", key: "runtime-tools",
    event: { action: "run", payload: { depth: 2 }, fields: { query: "disk usage", scope: ["host", "process"] } },
  };
  expect(invocations.filter(input => input.event)).toEqual([runInvocation]);

  await panel.getByRole("button", { name: "Fail probe" }).click();
  await expect(panel.locator(".systemInfoError")).toHaveText("Probe failed");
  await expect(panel.locator(".systemInfoExtensionBody")).not.toHaveAttribute("aria-busy", "true");
  // Assert the complete ordered action sequence: no duplicates or unexpected actions.
  expect(invocations.filter(input => input.event)).toEqual([
    runInvocation,
    { sessionId: "mock-current", slot: "system-info", key: "runtime-tools", event: { action: "explode" } },
  ]);
  // Include passive invocations that arrived after the initial render as well.
  for (const input of invocations.filter(input => !input.event)) {
    expect(input).toEqual({ sessionId: "mock-current", slot: "system-info", key: "runtime-tools" });
  }
  } finally {
    // Resolve even if navigation or an assertion failed while the response was held.
    releaseBootstrap();
  }
});
}

test("settings lives in the drawer and the FAB contains session actions only", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop");
  await page.goto("/");

  // Deliberately change the real button font; canvas constants cannot model this.
  await page.addStyleTag({ content: ".actionLauncherItem { font: 700 16px Georgia, serif; }" });
  await page.locator(".actionLauncherToggle").click();
  const launcher = page.locator(".actionLauncherMenu");
  await expect(launcher.getByRole("menuitem", { name: "Settings" })).toHaveCount(0);
  await expect(launcher.getByRole("menuitem", { name: "Session details" })).toBeVisible();
  await expect(launcher.getByRole("menuitem", { name: "Git" })).toBeVisible();
  await expect(launcher.getByRole("menuitem", { name: "File explorer" })).toBeVisible();
  await expect(launcher.getByRole("menuitem", { name: "Conversation tree" })).toBeVisible();
  await expect(launcher.getByRole("menuitem", { name: "New session" })).toBeVisible();
  // The staggered scale animation can make an incorrectly sorted menu look sorted.
  await launcher.getByRole("menuitem").first().evaluate(async (item) => {
    await Promise.all(Array.from(item.parentElement!.querySelectorAll("button"), (button) =>
      Promise.all(button.getAnimations().map((animation) => animation.finished))));
  });
  const widths = await launcher.getByRole("menuitem").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().width));
  expect(widths).toEqual([...widths].sort((a, b) => a - b));
  await expect(page.locator(".actionLauncherToggle")).toHaveAttribute("aria-label", "Close session actions");
  await page.locator(".actionLauncherToggle").click();

  await openSessionDrawerFooterAction(page, "Preferences");
  await expect(page.locator("#settingsPanel")).toBeVisible();
  await expect(page.locator("#sessionDrawer")).toBeHidden();
});
