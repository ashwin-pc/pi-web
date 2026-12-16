import type { Page } from "@playwright/test";
import { text, gate } from "../fixtures/scriptedModel.js";
import { seedInput } from "../fixtures/scriptedData.js";
import { ScriptedHost, record, rows } from "../fixtures/scriptedHost.js";
import { openScriptedPage } from "./helpers/scriptedPage.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

async function switchToOlder(page: Page) {
  await page.locator("#sessionButton").click();
  await expect(page.locator("#sessionDrawer")).toBeVisible();
  await page
    .locator(".sessionItem")
    .filter({ hasText: "Older mock session" })
    .locator(".sessionItemNavBtn")
    .click();
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  if (await page.locator("#sessionDrawer").isVisible())
    await page
      .locator("#sessionCloseButton")
      .click({ force: true })
      .catch(() => undefined);
  await expect(page.locator("#sessionDrawer")).toBeHidden();
}

async function promptCurrentInBackground(
  page: Page,
  currentId: string,
  message: string,
) {
  await page.evaluate(
    async ({ promptMessage, sessionId }) => {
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
    },
    { promptMessage: message, sessionId: currentId },
  );
}

async function openRoles(app: ScriptedHost, page: Page, bodyInput: string) {
  const currentScript = {
    input: bodyInput,
    name: "Current mock session",
    turns: [[text("Current routing setup complete.")], [gate("model"), text()]],
  };
  const current = { sessionId: await app.initial(currentScript) };
  await app.prompt(current.sessionId, seedInput);
  await app.idle(current.sessionId);
  const older = {
    sessionId: await app.create({
      input: "Review the mobile composer layout",
      name: "Older mock session",
      turns: [[text("Older routing setup complete.")]],
    }),
  };
  await app.prompt(older.sessionId, "Review the mobile composer layout");
  await app.idle(older.sessionId);
  await app.request("/api/sessions/open", {
    sessionId: current.sessionId,
    cwd: app.root + "/workspace",
  });
  await seedSessionUiState(
    page,
    { pinnedSessions: [{ id: current.sessionId }, { id: older.sessionId }] },
    { ownedOrigin: app.origin, mutationHeaders: app.headers },
  );
  await openScriptedPage(
    app,
    page,
    currentScript,
    undefined,
    current.sessionId,
  );
  return { app, current, older, bodyInput };
}
async function finishRoles(
  roles: Awaited<ReturnType<typeof openRoles>>,
  outcome: "done" | "aborted",
) {
  const { app, current, older, bodyInput } = roles;
  await app.idle(current.sessionId);
  await app.idle(older.sessionId);
  expect(current.sessionId).not.toBe(older.sessionId);
  expect(app.requests().map((row) => row.sessionId)).toEqual([
    current.sessionId,
    older.sessionId,
    current.sessionId,
  ]);
  expect(
    app.log("response", current.sessionId).map((row) => row.stopReason),
  ).toEqual(["stop", outcome === "done" ? "stop" : "aborted"]);
  const context = app
    .requests(current.sessionId)[1]!
    .messages.filter((row) => row.role !== "system");
  expect(context).toMatchObject([
    { role: "user", content: [{ type: "text", text: seedInput }] },
    {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: "Current routing setup complete." }],
    },
    { role: "user", content: [{ type: "text", text: bodyInput }] },
  ]);
  const currentRows = rows((await app.messages(current.sessionId)).messages),
    olderRows = rows((await app.messages(older.sessionId)).messages);
  expect(
    olderRows.filter((row) => row.role !== "system").map((row) => row.text),
  ).toEqual([
    "Review the mobile composer layout",
    "Older routing setup complete.",
  ]);
  expect(
    currentRows.filter((row) => row.role === "user").map((row) => row.text),
  ).toEqual([seedInput, bodyInput]);
  const assistants = currentRows.filter((row) => row.role === "assistant");
  expect(assistants[0]!.text).toBe("Current routing setup complete.");
  expect(record(assistants[1]!.raw)).toMatchObject({
    stopReason: outcome === "done" ? "stop" : "aborted",
    content:
      outcome === "done" ? [{ type: "text", text: "Mock response." }] : [],
  });
}

test("running class appears on a background session without opening the drawer", async ({
  sdkApp: app,
  page,
}) => {
  const roles = await openRoles(app, page, "slow background task");
  const { current } = roles;

  await switchToOlder(page);
  const currentTab = page
    .locator(".sessionBarTab")
    .filter({ hasText: "Current mock session" });
  await seedSessionUiState(
    page,
    {
      sessionUnreadStates: [
        {
          sessionId: current.sessionId,
          unreadAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    },
    { ownedOrigin: app.origin, mutationHeaders: app.headers },
  );
  await expect(currentTab).toHaveClass(/\bunread\b/);

  await promptCurrentInBackground(
    page,
    current.sessionId,
    "slow background task",
  );

  await expect(currentTab).toHaveClass(/\brunning\b/, { timeout: 4000 });
  await expect(currentTab).not.toHaveClass(/\bunread\b/);

  await Promise.all([
    expect(currentTab).not.toHaveClass(/\brunning\b/, { timeout: 6000 }),
    (async () => {
      await app.wait("hold", current.sessionId);
      app.release("model");
    })(),
  ]);
  await expect(currentTab).toHaveClass(/\bunread\b/);

  await finishRoles(roles, "done");
});

test("switching into a streaming session synchronizes the composer runtime", async ({
  sdkApp: app,
  page,
}) => {
  const roles = await openRoles(
    app,
    page,
    "slow quiet runtime background task",
  );
  const { current } = roles;

  await expect(page.locator("#connectionStatus")).toBeHidden();

  await switchToOlder(page);
  await promptCurrentInBackground(
    page,
    current.sessionId,
    "slow quiet runtime background task",
  );

  const currentTab = page
    .locator(".sessionBarTab")
    .filter({ hasText: "Current mock session" });
  await expect(currentTab).toHaveClass(/\brunning\b/, { timeout: 4_000 });
  await expect(page.locator("#stopButton")).toBeHidden();

  await currentTab.click();
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#stopButton")).toBeVisible();
  await expect(page.locator("#runtimeStatus")).toContainText("Running");

  // Presentation-only cleanup AFTER every UI oracle, not UI Stop-click proof.
  await app.wait("hold", current.sessionId);
  expect(await app.abort(current.sessionId)).toMatchObject({
    ok: true,
    idle: true,
    pendingMessageCount: 0,
  });
  await finishRoles(roles, "aborted");
});
