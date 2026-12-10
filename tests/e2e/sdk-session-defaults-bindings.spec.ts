import type { Page } from "@playwright/test";
import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Original new-session-defaults.spec.ts:6–26, 58–91. No hydration or
// provider-settlement helper is inserted into the original action sequences.
async function activeSessionId(page: Page) {
  const tab = page.locator(".sessionBarTab.active");
  await expect(tab).toHaveCount(1);
  const id = await tab.getAttribute("data-session-id");
  if (!id) throw new Error("The active session tab has no session id");
  return id;
}

/** Header New is deliberately invoked through the DOM: it is visually hidden on compact layouts. */
async function clickHeaderNew(page: Page) {
  await page.locator("#newSessionHeaderButton").evaluate((button: HTMLButtonElement) => button.click());
}

async function createNewSession(page: Page) {
  const before = await activeSessionId(page);
  const created = page.waitForResponse((response) => response.url().endsWith("/api/sessions/new") && response.request().method() === "POST" && response.ok());
  await clickHeaderNew(page);
  await created;
  await expect.poll(() => activeSessionId(page)).not.toBe(before);
  return activeSessionId(page);
}

async function openNewSessionSettings(page: Page) {
  await page.locator("#settingsButton").evaluate((button: HTMLButtonElement) => button.click());
  await page.locator("#settingsNavNewSessions").evaluate((button: HTMLButtonElement) => button.click());
  const checkbox = page.locator("#settingPinNewSessionsCheckbox");
  await expect(checkbox).toBeVisible();
  return checkbox;
}

async function setPinNewSessions(page: Page, enabled: boolean) {
  const checkbox = await openNewSessionSettings(page);
  if (await checkbox.isChecked() !== enabled) {
    const saved = page.waitForResponse((response) => response.url().endsWith("/api/settings") && response.request().method() === "PATCH" && response.ok());
    await checkbox.click();
    await saved;
  }
  await expect(checkbox).toBeChecked({ checked: enabled });
  await page.locator("#settingsCloseButton").evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.locator("#settingsPanel")).toBeHidden();
}

async function expectPinned(page: Page, sessionId: string, pinned = true) {
  const tab = page.locator(`.sessionBarTab[data-session-id="${sessionId}"]`);
  if (pinned) await expect(tab).toHaveClass(/\bpinned\b/);
  else await expect(tab).not.toHaveClass(/\bpinned\b/);
}

async function expectLane(page: Page, appOrigin: string, sessionId: string, lane: "pinned" | undefined) {
  await expect.poll(async () => {
    const value = await (await page.request.get(`${appOrigin}/api/session-ui-state`)).json();
    return value.sessionUiState.lanes.find((entry: { sessionId: string }) => entry.sessionId === sessionId)?.lane;
  }).toBe(lane);
}

// Original failure-path defaults restoration, through the owned normal API.
// Fresh prepareSessionDefaults + the Page setup replace only mock/reset/goto.
test.afterEach(async ({ sdkApp: app, page }) => {
  const response = await page.request.patch(`${app.listenerReceipt.origin}/api/settings`, {
    headers: app.mutationHeaders,
    data: { defaults: { pinNewSessions: false, model: null, thinkingLevel: null } },
  });
  expect(response.ok()).toBe(true);
  await response.dispose();
});

test("base-60c245ae2ea7 new-session-defaults:153-170 persists the opt-in preference and pins only newly created sessions", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openSessionDefaults(app, page, "sessionDefaultsPin");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await setPinNewSessions(page, true);
  await page.reload();
  await expect(await openNewSessionSettings(page)).toBeChecked();
  await page.locator("#settingsCloseButton").evaluate((button: HTMLButtonElement) => button.click());

  const pinnedId = await createNewSession(page);
  await expectPinned(page, pinnedId);
  await page.locator("#prompt").fill("leave the pinned tab nonempty");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.user")).toContainText("leave the pinned tab nonempty");

  await setPinNewSessions(page, false);
  const unpinnedId = await createNewSession(page);
  await expectPinned(page, unpinnedId, false);
  await expectPinned(page, pinnedId);
  await fixture.drainAndVerify();
});

test("base-81eeabd6eada new-session-defaults:382-418 keeps working tabs pinned while an empty latest tab is reused until explicitly unpinned", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openSessionDefaults(app, page, "sessionDefaultsReuse");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await setPinNewSessions(page, true);
  const a = await createNewSession(page);
  await page.locator("#prompt").fill("A is now work in progress");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.user")).toContainText("A is now work in progress");

  const b = await createNewSession(page);
  await expectPinned(page, a);
  await expectPinned(page, b);

  // Let the restored state/connection settle before proving empty B reuses
  // without another create request.
  await page.reload();
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await expect.poll(() => activeSessionId(page)).toBe(b);
  let newPosts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/sessions/new") && request.method() === "POST") newPosts += 1;
  });
  await clickHeaderNew(page);
  await expect.poll(() => activeSessionId(page)).toBe(b);
  await page.waitForTimeout(150);
  expect(newPosts).toBe(0);

  await page.locator(`.sessionBarTab[data-session-id="${b}"] .sessionBarTabAction`).click();
  await expectPinned(page, b, false);
  await page.locator("#prompt").fill("B is deliberately unpinned work");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.user")).toContainText("B is deliberately unpinned work");

  const c = await createNewSession(page);
  await expectPinned(page, a);
  await expectLane(page, app.listenerReceipt.origin, b, undefined);
  await expectPinned(page, c);
  await fixture.drainAndVerify();
});
