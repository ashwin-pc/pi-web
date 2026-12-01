import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";
async function boot(page: Page) {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" }, { sessionId: "mock-older", lane: "parked", since: "2026-01-01T00:00:00.000Z" }] });
  await page.route(/\/api\/messages(?:\?|$)/, async route => {
    const id = new URL(route.request().url()).searchParams.get("sessionId");
    await route.fulfill({ json: { messages: [{ role: "assistant", entryId: id === "mock-older" ? "old-a1" : "current-a1", text: id === "mock-older" ? "Older answer" : "[Older citation](/?sessionId=mock-older&entryId=old-a1)" }] } });
  });
  await page.goto("/?sessionId=mock-current"); await page.waitForLoadState("networkidle");
}
async function panelFixtures(page: Page) {
  await page.route("**/api/files/tree**", route => {
    const path = new URL(route.request().url()).searchParams.get("path") || "";
    return route.fulfill({ json: { ok: true, path, entries: [{ name: path ? "report.md" : "README.md", path: path ? `${path}/report.md` : "README.md", kind: "file", size: 5 }] } });
  });
  await page.route("**/api/files/read**", route => route.fulfill({ json: { ok: true, path: "README.md", content: "# Workspace", language: "markdown", revision: "fixture-1" } }));
  await page.route("**/api/session-artifacts/**", route => route.fulfill({ contentType: "text/markdown", body: "# Scoped artifact" }));
}

test("failed citation traversal restores origin identity rather than the destination citation", async ({ page }) => {
  await boot(page); await panelFixtures(page);
  await page.evaluate(() => {
    const a = { ...history.state, piWebSessionId: "mock-current", piWebMainView: { kind: "conversation" } };
    history.pushState({ ...a, piWebSessionId: "mock-older", piWebPanels: ["files"], piWebArtifactView: { view: "gallery" }, piWebWorkspaceView: { view: "editor" }, producerExtension: "keep" }, "", "?sessionId=mock-older&entryId=old-a1");
    history.pushState(a, "", "?sessionId=mock-current");
  });
  await page.route("**/api/sessions/open", route => route.fulfill({ status: 503, body: "controlled citation open failure" }));
  const reads: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) reads.push(request.url()); });
  await page.goBack(); await expect(page.locator("#messages")).toContainText("controlled citation open failure");
  await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === "mock-current" && !url.searchParams.has("entryId"));
  expect(await page.evaluate(() => history.state)).toMatchObject({ piWebSessionId: "mock-current", piWebMainView: { kind: "conversation" }, piWebPanels: ["files"], producerExtension: "keep" });
  expect(await page.evaluate(() => [history.state.piWebArtifactView, history.state.piWebWorkspaceView])).toEqual([undefined, undefined]);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session"); expect(reads).toEqual([]);
  await page.locator("#prompt").fill("ready checkpoint stays usable");
  await expect(page.locator("#primaryButton")).toBeEnabled();
});

for (const fail of [false, true]) test(`citation with a newer artifact/workspace panel obeys canonical scope rules (failure=${fail})`, async ({ page }) => {
  await boot(page); await panelFixtures(page);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route("**/api/sessions/open", async route => {
    const response = fail ? undefined : await route.fetch(); entered(); await gate;
    if (fail) await route.fulfill({ status: 503, body: "controlled citation failure" }); else await route.fulfill({ response });
  });
  try {
    await page.getByRole("link", { name: "Older citation" }).click(); await held;
    await page.locator("#filesButton").evaluate((button: HTMLButtonElement) => button.click());
    await page.locator('.fileTreeFile[title="README.md"]').click();
    await expect(page.locator(".fileTab.active")).toContainText("README.md");
    if (await page.locator("#fileBackButton").isVisible()) await page.locator("#fileBackButton").click();
    await page.locator("#filesArtifactsScope").click(); await page.getByRole("button", { name: "Preview report.md", exact: true }).click();
    const before = await page.evaluate(() => ({ panels: history.state.piWebPanels, artifact: history.state.piWebArtifactView, workspace: history.state.piWebWorkspaceView }));
    expect(before.artifact).toBeDefined(); expect(before.workspace).toBeDefined();
    const read = fail ? undefined : page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === "mock-older");
    release();
    if (fail) {
      await expect(page.locator("#messages")).toContainText("controlled citation failure");
      await expect(page).toHaveURL(url => url.searchParams.get("sessionId") === "mock-current" && !url.searchParams.has("entryId"));
      expect(await page.evaluate(() => [history.state.piWebArtifactView, history.state.piWebWorkspaceView])).toEqual([undefined, undefined]);
    } else {
      await read; await expect(page).toHaveURL(/sessionId=mock-older&entryId=old-a1/);
      expect(await page.evaluate(() => ({ panels: history.state.piWebPanels, artifact: history.state.piWebArtifactView, workspace: history.state.piWebWorkspaceView }))).toEqual(before);
    }
    expect(await page.evaluate(() => history.state.piWebPanels)).toEqual(before.panels);
  } finally { release(); }
});

for (const destination of ["overview", "other session", "ABA"] as const) test(`late CWD response cannot steal ${destination} navigation`, async ({ page }) => {
  await page.request.post("/api/mock/reset");
  const created = await (await page.request.post("/api/sessions/new", { data: {} })).json();
  const originId = created.sessionId as string;
  await seedSessionUiState(page, { lanes: [{ sessionId: originId, lane: "pinned", since: "2026-01-01T00:00:00.000Z" }, { sessionId: "mock-older", lane: "parked", since: "2026-01-01T00:00:00.000Z" }] });
  await page.goto(`/?sessionId=${encodeURIComponent(originId)}`); await page.waitForLoadState("networkidle"); await openAllLaneOverview(page);
  const opened = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === originId);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await opened;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route("**/api/session/cwd", async route => {
    const response = await route.fetch(); const data = await response.json();
    (data.state || data).sessionTitle = "STALE CWD RESPONSE";
    entered(); await gate; await route.fulfill({ json: data });
  });
  try {
    await page.locator('#emptyCwdChooser button[aria-label="Change working directory"]').evaluate((button: HTMLButtonElement) => button.click());
    const browse = page.getByRole("button", { name: "Browse folders", exact: true }); if (await browse.isVisible()) await browse.click();
    await page.locator(".folderPickerSelect").click(); await held;
    await page.goBack(); await expect(page.locator("body")).toHaveAttribute("data-main-view", "overview");
    if (destination !== "overview") {
      const id = destination === "ABA" ? originId : "mock-older";
      const read = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === id);
      if (destination === "ABA") await page.goForward();
      else await page.locator(`.sessionLaneDrawerCard[data-session-id="${id}"] .sessionLaneDrawerItem`).evaluate((button: HTMLButtonElement) => button.click());
      await read;
    }
    const before = await page.evaluate(() => ({ state: history.state, url: location.href }));
    const late: string[] = []; page.on("request", request => { const path = new URL(request.url()).pathname; if (["/api/models", "/api/messages", "/api/state"].includes(path)) late.push(path); });
    release(); await expect(page.getByRole("dialog", { name: "Folder", exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => ({ state: history.state, url: location.href }))).toEqual(before); expect(late).toEqual([]);
    if (destination === "overview") { await expect(page.locator("body")).toHaveAttribute("data-main-view", "overview"); await expect(page.locator("#messages")).toBeHidden(); }
    else await expect(page.locator("#statusTitle")).not.toContainText("STALE CWD RESPONSE");
  } finally { release(); }
});
