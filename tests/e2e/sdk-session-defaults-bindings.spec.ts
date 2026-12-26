import type { Page, Request } from "@playwright/test";
import { openScriptedPage, pageSettings } from "./helpers/scriptedPage.js";
import { text, PROVIDER, MODEL } from "../fixtures/scriptedModel.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";

async function activeSessionId(page: Page) {
  const tab = page.locator(".sessionBarTab.active");
  await expect(tab).toHaveCount(1);
  const id = await tab.getAttribute("data-session-id");
  if (!id) throw new Error("The active session tab has no session id");
  return id;
}

/** Header New is deliberately invoked through the DOM: it is visually hidden on compact layouts. */
async function clickHeaderNew(page: Page) {
  await page
    .locator("#newSessionHeaderButton")
    .evaluate((button: HTMLButtonElement) => button.click());
}

async function createNewSession(page: Page) {
  const before = await activeSessionId(page);
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/sessions/new") &&
      response.request().method() === "POST" &&
      response.ok(),
  );
  await clickHeaderNew(page);
  await created;
  await expect.poll(() => activeSessionId(page)).not.toBe(before);
  return activeSessionId(page);
}

async function openNewSessionSettings(page: Page) {
  await page
    .locator("#settingsButton")
    .evaluate((button: HTMLButtonElement) => button.click());
  await page
    .locator("#settingsNavNewSessions")
    .evaluate((button: HTMLButtonElement) => button.click());
  const checkbox = page.locator("#settingPinNewSessionsCheckbox");
  await expect(checkbox).toBeVisible();
  return checkbox;
}

async function setPinNewSessions(page: Page, enabled: boolean) {
  const checkbox = await openNewSessionSettings(page);
  if ((await checkbox.isChecked()) !== enabled) {
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/settings") &&
        response.request().method() === "PATCH" &&
        response.ok(),
    );
    await checkbox.click();
    await saved;
  }
  await expect(checkbox).toBeChecked({ checked: enabled });
  await page
    .locator("#settingsCloseButton")
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.locator("#settingsPanel")).toBeHidden();
}

async function expectPinned(page: Page, sessionId: string, pinned = true) {
  const tab = page.locator(`.sessionBarTab[data-session-id="${sessionId}"]`);
  if (pinned) await expect(tab).toHaveClass(/\blaned\b/);
  else await expect(tab).not.toHaveClass(/\blaned\b/);
}

async function expectLane(
  page: Page,
  appOrigin: string,
  sessionId: string,
  lane: "pinned" | undefined,
) {
  await expect
    .poll(async () => {
      const value = await (
        await page.request.get(`${appOrigin}/api/session-ui-state`)
      ).json();
      return value.sessionUiState.lanes.find(
        (entry: { sessionId: string }) => entry.sessionId === sessionId,
      )?.lane;
    })
    .toBe(lane);
}

// Original failure-path defaults restoration, through the owned normal API.
// Fresh prepareSessionDefaults + the Page setup replace only mock/reset/goto.
test.afterEach(async ({ sdkApp: app, page }) => {
  const response = await page.request.patch(`${app.origin}/api/settings`, {
    headers: app.headers,
    data: {
      defaults: { pinNewSessions: false, model: null, thinkingLevel: null },
    },
  });
  expect(response.ok()).toBe(true);
  await response.dispose();
});

test("keeps working tabs pinned while an empty latest tab is reused until explicitly unpinned", async ({
  sdkApp: app,
  page,
}, info) => {
  const script = { name: "Default root", turns: [[text()]] };
  app.inputs({
    "A is now work in progress": { name: "Working A", turns: [[text()]] },
    "B is deliberately unpinned work": { name: "Working B", turns: [[text()]] },
  });
  const root = await app.initial(script);
  await openScriptedPage(app, page, script, pageSettings.sessionDefaults, root);
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await setPinNewSessions(page, true);
  const a = await createNewSession(page);
  await page.locator("#prompt").fill("A is now work in progress");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.user")).toContainText(
    "A is now work in progress",
  );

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
    if (
      request.url().endsWith("/api/sessions/new") &&
      request.method() === "POST"
    )
      newPosts += 1;
  });
  await clickHeaderNew(page);
  await expect.poll(() => activeSessionId(page)).toBe(b);
  await page.waitForTimeout(150);
  expect(newPosts).toBe(0);

  const unpin = page
    .locator(`.sessionBarTab[data-session-id="${b}"]`)
    .getByRole("button", { name: /^Remove from Pinned:/ });
  await expect(unpin).toHaveAttribute("title", "Remove from Pinned");
  const writes: unknown[] = [];
  const observeWrite = (request: Request) => {
    if (
      new URL(request.url()).pathname === "/api/session-ui-state" &&
      request.method() === "PATCH"
    )
      writes.push(request.postDataJSON());
  };
  page.on("request", observeWrite);
  const committed = page.waitForResponse(
    (response) => {
      if (
        new URL(response.url()).pathname !== "/api/session-ui-state" ||
        response.request().method() !== "PATCH" ||
        !response.ok()
      )
        return false;
      const body = response.request().postDataJSON();
      return (
        Array.isArray(body.lanes) &&
        !body.lanes.some(
          (entry: { sessionId: string }) => entry.sessionId === b,
        )
      );
    },
    { timeout: 5000 },
  );
  void committed.catch(() => undefined);
  try {
    await unpin.click();
    // Keep the original five-second UI oracle immediately after the click;
    // the causative write is checked in parallel, not used to delay that clock.
    await Promise.all([
      expectPinned(page, b, false),
      committed.then(async (response) => {
        const value = await response.json();
        expect(
          value.sessionUiState.lanes.some(
            (entry: { sessionId: string }) => entry.sessionId === b,
          ),
        ).toBe(false);
      }),
    ]);
  } catch (error) {
    try {
      const response = await page.request.get(
        `${app.origin}/api/session-ui-state`,
        { headers: app.headers, timeout: 2000 },
      );
      await info.attach("unpin-ui-state.json", {
        contentType: "application/json",
        body: Buffer.from(
          JSON.stringify({
            sessionId: b,
            writes,
            status: response.status(),
            server: await response.json(),
          }),
        ),
      });
    } catch (diagnostic) {
      console.error("Unpin diagnostic read failed", diagnostic);
    }
    throw error;
  } finally {
    page.off("request", observeWrite);
  }
  await page.locator("#prompt").fill("B is deliberately unpinned work");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.user")).toContainText(
    "B is deliberately unpinned work",
  );

  const c = await createNewSession(page);
  await expectPinned(page, a);
  await expectLane(page, app.origin, b, undefined);
  await expectPinned(page, c);
  await app.idle(a);
  await app.idle(b);
  await app.idle(c);
  expect(
    app
      .requests()
      .map((row) => row.sessionId)
      .sort(),
  ).toEqual([a, b].sort());
  const starts = app.log("session_start");
  expect(starts).toHaveLength(4);
  expect(new Set(starts.map((row) => row.sessionFile)).size).toBe(4);
  for (const id of [a, b, c]) {
    const start = starts.find((row) => row.sessionId === id);
    expect(start).toMatchObject({
      model: { provider: PROVIDER, id: MODEL },
      thinking: "off",
    });
    expect(start?.name ?? null).toBeNull();
    expect((await app.state(id)).sessionFile).toBe(start!.sessionFile);
  }
  expect(
    app.requests(a)[0]!.messages.filter((row) => row.role === "user"),
  ).toMatchObject([
    { content: [{ type: "text", text: "A is now work in progress" }] },
  ]);
  expect(
    app.requests(b)[0]!.messages.filter((row) => row.role === "user"),
  ).toMatchObject([
    { content: [{ type: "text", text: "B is deliberately unpinned work" }] },
  ]);
});
