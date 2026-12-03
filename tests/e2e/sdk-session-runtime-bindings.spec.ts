import type { Page } from "@playwright/test";
import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { shouldCloseSessionDrawerAfterSwitch } from "./helpers/sessionDrawer.js";
import { plans, seededPlan } from "../fixtures/scriptedProviderControl.js";
import { record, rows } from "../fixtures/scriptedProviderHostApp.js";

// Additive replacements; original tests remain. Shared openRoles owns the sole
// startup root receipt, independent older allocation, both completed SDK seed
// histories, immutable role names, original settings and revisioned pin setup.
// Old body input is root ordinal2; no fake runtime clocks or visible-prefix gate.

// Retained session-bar:1412–1423 / session-switch-runtime:9–17 helper.
// The conditional force-close/catch is an ORIGINAL legacy drawer exception;
// all actual Send, Stop, selection and tab actions remain unforced.
async function switchToOlder(page: Page) {
  await page.locator("#sessionButton").click();
  await expect(page.locator("#sessionDrawer")).toBeVisible();
  await page.locator(".sessionItem").filter({ hasText: "Older mock session" }).locator(".sessionItemNavBtn").click();
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  if (await page.locator("#sessionDrawer").isVisible()) await page.locator("#sessionCloseButton").click({ force: true }).catch(() => undefined);
  await expect(page.locator("#sessionDrawer")).toBeHidden();
}

// Original normal background helper: open THEN prompt, not a duplicate app.prompt.
// Only the fixture-role ID becomes the immutable actual startup root ID captured
// BEFORE allocating older or switching the active browser to older.
async function promptCurrentInBackground(page: Page, currentId: string, message: string) {
  await page.evaluate(async ({ promptMessage, sessionId }) => {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-pi-web-client-id": "background-prompt-test",
    };
    const openRes = await fetch("/api/sessions/open", {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionId, cwd: "." }),
    });
    await openRes.json();
    await fetch("/api/prompt", {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionId, message: promptMessage }),
    });
  }, { promptMessage: message, sessionId: currentId });
}

/** Supplemental SDK accounting only; invoked AFTER every original body oracle. */
async function finishRoles(
  roles: Awaited<ReturnType<typeof ScriptedProviderPage.openRoles>>,
  outcome: "done" | "aborted",
) {
  const { current, older, owner } = roles;
  const app = owner.app;
  const seeded = seededPlan(current.scenario);
  if (!seeded) throw new Error("Expected finite seeded runtime plan");
  await app.control.waitMarker(current.sessionId, 2, outcome);
  await app.idle(current.sessionId, true);
  await app.idle(older.sessionId, true);
  expect(app.control.has(current.sessionId, 2, "context")).toBe(true);
  expect(current.sessionId).not.toBe(older.sessionId);
  expect(app.control.attempts().map(item => ({ sessionId: item.sessionId, admitted: item.admitted, outcome: item.outcome })))
    .toEqual([
      { sessionId: current.sessionId, admitted: 1, outcome: "done" },
      { sessionId: older.sessionId, admitted: 1, outcome: "done" },
      { sessionId: current.sessionId, admitted: 2, outcome },
    ]);
  const currentMessages = rows((await app.messages(current.sessionId)).messages);
  const olderMessages = rows((await app.messages(older.sessionId)).messages);
  expect(currentMessages.filter(message => message.role === "user").map(message => message.text))
    .toEqual([seeded.seedInput, seeded.bodyInput]);
  expect(olderMessages.filter(message => message.role === "user").map(message => message.text))
    .toEqual([plans.routingOlder.input]);
  expect(olderMessages.filter(message => message.role === "assistant").map(message => message.text))
    .toEqual([plans.routingOlder.final]);
  const assistants = currentMessages.filter(message => message.role === "assistant");
  if (outcome === "done") {
    expect(assistants.map(message => message.text)).toEqual([seeded.seedFinal, seeded.bodyFinal]);
    expect(record(assistants.at(-1)?.raw).content).toEqual([{ type: "text", text: seeded.bodyFinal }]);
  } else {
    // Held BEFORE final text: no body final may appear after cleanup cancellation.
    expect(app.control.has(current.sessionId, 2, "done")).toBe(false);
    expect(assistants[0]?.text).toBe(seeded.seedFinal);
    expect(assistants.some(message => record(message.raw).stopReason === "aborted")).toBe(true);
    for (const assistant of assistants) {
      expect(rows(record(assistant.raw).content).some(block => typeof block.text === "string" && block.text.includes(seeded.bodyFinal))).toBe(false);
    }
  }
}

test("base-360eeb6666df session-bar:1393-1410 running session tab gets the running class and loses it after the session ends", async ({ sdkApp: app, page }) => {
  const roles = await ScriptedProviderPage.openRoles(app, page, "slowBackground", "reset-only", "current");
  const { current } = roles;

  await expect(page.locator("#sessionBar")).toBeVisible();

  // Start a slow task so the session is running while we can check.
  await page.locator("#prompt").fill("slow background task");
  await page.locator("#primaryButton").click();

  // The running tab should get the .running class without needing to open the
  // drawer — session_runtime_changed events now drive the bar directly.
  const tab = page.locator(".sessionBarTab").filter({ hasText: "Current mock session" });
  await expect(tab).toHaveClass(/\brunning\b/, { timeout: 3000 });

  // Start the ORIGINAL terminal observer before supplemental readiness/release.
  await Promise.all([
    expect(tab).not.toHaveClass(/\brunning\b/, { timeout: 5000 }),
    (async () => {
      await app.control.waitMarker(current.sessionId, 2, "held");
      app.control.release(current.sessionId, 2, "model");
    })(),
  ]);

  await finishRoles(roles, "done");
});

test("base-05bbe5d10a86 session-bar:1443-1466 running class appears on a background session without opening the drawer", async ({ sdkApp: app, page }) => {
  const roles = await ScriptedProviderPage.openRoles(app, page, "slowBackground", "reset-only", "both");
  const { current } = roles;

  await switchToOlder(page);
  const currentTab = page.locator(".sessionBarTab").filter({ hasText: "Current mock session" });
  await seedSessionUiState(page, {
    sessionUnreadStates: [{ sessionId: current.sessionId, unreadAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
  }, { ownedOrigin: app.listenerReceipt.origin, mutationHeaders: app.mutationHeaders });
  await expect(currentTab).toHaveClass(/\bunread\b/);

  await promptCurrentInBackground(page, current.sessionId, "slow background task");

  await expect(currentTab).toHaveClass(/\brunning\b/, { timeout: 4000 });
  await expect(currentTab).not.toHaveClass(/\bunread\b/);
  // Preserve the original 6000ms observer START before causal wait/release.
  await Promise.all([
    expect(currentTab).not.toHaveClass(/\brunning\b/, { timeout: 6000 }),
    (async () => {
      await app.control.waitMarker(current.sessionId, 2, "held");
      app.control.release(current.sessionId, 2, "model");
    })(),
  ]);
  await expect(currentTab).toHaveClass(/\bunread\b/);

  await finishRoles(roles, "done");
});

test("base-58db17fcd2ed session-switch-runtime:44-56 switching into a streaming session synchronizes the composer runtime", async ({ sdkApp: app, page }) => {
  const roles = await ScriptedProviderPage.openRoles(app, page, "quietBackground", "reset-only", "both");
  const { current } = roles;
  // Exact original session-switch hook observer, after pinning/navigation.
  await expect(page.locator("#connectionStatus")).toBeHidden();

  await switchToOlder(page);
  await promptCurrentInBackground(page, current.sessionId, "slow quiet runtime background task");

  const currentTab = page.locator(".sessionBarTab").filter({ hasText: "Current mock session" });
  await expect(currentTab).toHaveClass(/\brunning\b/, { timeout: 4_000 });
  await expect(page.locator("#stopButton")).toBeHidden();

  await currentTab.click();
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#stopButton")).toBeVisible();
  await expect(page.locator("#runtimeStatus")).toContainText("Running");

  // Presentation-only cleanup AFTER every old oracle, not UI Stop-click proof.
  await app.control.waitMarker(current.sessionId, 2, "held");
  expect(await app.abort(current.sessionId)).toMatchObject({ ok: true, idle: true, pendingMessageCount: 0 });
  await finishRoles(roles, "aborted");
});

test("base-357d61fd8471 session-switch-runtime:58-70 switching away from a streaming session clears the composer runtime", async ({ sdkApp: app, page }) => {
  const roles = await ScriptedProviderPage.openRoles(app, page, "quietForeground", "reset-only", "both");
  const { current } = roles;
  await expect(page.locator("#connectionStatus")).toBeHidden();

  await page.locator("#prompt").fill("slow quiet runtime foreground task");
  await page.locator("#primaryButton").click();
  await expect(page.locator("#stopButton")).toBeVisible();

  await switchToOlder(page);
  await expect(page.locator("#stopButton")).toBeHidden();
  await expect(page.locator("#runtimeStatus")).toBeHidden();

  const currentTab = page.locator(".sessionBarTab").filter({ hasText: "Current mock session" });
  await currentTab.click();
  await expect(page.locator("#stopButton")).toBeVisible();

  await app.control.waitMarker(current.sessionId, 2, "held");
  expect(await app.abort(current.sessionId)).toMatchObject({ ok: true, idle: true, pendingMessageCount: 0 });
  await finishRoles(roles, "aborted");
});

test("base-8462e2919c96 pi-web:995-1012 shows a spinner for a background running session", async ({ sdkApp: app, page }) => {
  // Original pi-web reset has initialized empty pins: both real histories are
  // still seeded, but no older pinned tab duplicates the original global text target.
  const roles = await ScriptedProviderPage.openRoles(app, page, "quietBackground", "markdown", "none");
  const { current } = roles;

  await page.locator("#prompt").fill("slow quiet runtime background task");
  await page.locator("#primaryButton").click();
  await page.locator("#sessionButton").click();
  await expect(page.locator(".sessionItem", { hasText: "Current mock session" }).locator(".sessionSpinner")).toBeVisible();

  await page.getByText("Older mock session").click();
  const closesAfterSwitch = await shouldCloseSessionDrawerAfterSwitch(page);
  if (closesAfterSwitch) {
    await expect(page.locator("#sessionDrawer")).toBeHidden();
    await page.locator("#sessionButton").click();
  } else {
    await expect(page.locator("#sessionDrawer")).toBeVisible();
  }
  await expect(page.locator(".sessionItem", { hasText: "Current mock session" }).locator(".sessionSpinner")).toBeVisible();
  await expect(page.locator(".sessionItem", { hasText: "Older mock session" }).locator(".sessionSpinner")).toHaveCount(0);

  await app.control.waitMarker(current.sessionId, 2, "held");
  expect(await app.abort(current.sessionId)).toMatchObject({ ok: true, idle: true, pendingMessageCount: 0 });
  await finishRoles(roles, "aborted");
});
