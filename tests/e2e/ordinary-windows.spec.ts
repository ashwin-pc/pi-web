import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

const since = "2026-01-01T00:00:00.000Z";
const lanes = [
  ...["mock-current", "window-second"].map(sessionId => ({ sessionId, lane: "pinned", since })),
  { sessionId: "mock-older", lane: "parked", since },
  { sessionId: "bookmark-one", lane: "bookmarks", since },
];
type Definition = { id: string; name: string; icon?: string };
const state = async (page: Page) => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState as { revision: number; laneDefinitions: Definition[]; lanes: { sessionId: string; lane: string }[] };
const launcher = (page: Page) => page.locator(".sessionOverviewButton");
async function openBoard(page: Page) {
  await page.getByRole("button", { name: /^Session overview — / }).click();
  await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Board", exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes });
  await page.goto("/");
  await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-current"]')).toBeVisible();
});

test("a starter window is edited like any other: its name and its icon", async ({ page }) => {
  // Until it is given one, each starter window shows its own icon.
  await expect(launcher(page).locator("svg")).toHaveAttribute("data-window-icon", "pin");
  await openBoard(page);
  await page.getByRole("button", { name: "Edit window: Parked", exact: true }).click();
  const name = page.getByRole("textbox", { name: "Window name" });
  await expect(name).toHaveValue("Parked");
  // The editor focuses its name on the first animation frame. Moving focus
  // before that frame can send the next arrow key back to the text field.
  await expect(name).toBeFocused();
  const icons = page.getByRole("radiogroup", { name: "Icon" });
  await expect(icons.getByRole("radio", { name: "Pause", exact: true })).toHaveAttribute("aria-checked", "true");
  // The icon choices are one radio group: arrow keys move the selection.
  await icons.getByRole("radio", { name: "Pause", exact: true }).focus(); await page.keyboard.press("ArrowRight");
  await expect(icons.getByRole("radio", { name: "Bookmark", exact: true })).toHaveAttribute("aria-checked", "true");
  // The icons are a grid of eight columns: Down moves one row, and stops at the last row.
  await page.keyboard.press("ArrowDown"); await expect(icons.getByRole("radio", { name: "Flask", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown");
  await expect(icons.getByRole("radio", { name: "Wrench", exact: true })).toHaveAttribute("aria-checked", "true");
  await icons.getByRole("radio", { name: "Rocket", exact: true }).click();
  // The name field shows the chosen icon in front of the name, as the tab will.
  await expect(page.locator(".windowEditorName svg")).toHaveCount(1);
  await expect(page.locator(".windowEditorIconName")).toHaveText("Rocket");
  await name.fill("Later"); await name.press("Enter");

  const tab = page.getByRole("tab", { name: "Later", exact: true });
  await expect(tab.locator("svg")).toHaveAttribute("data-window-icon", "rocket");
  await expect(page.locator('.sessionLaneDrawerSection[data-lane="parked"] .sessionLaneDrawerHeading svg')).toHaveAttribute("data-window-icon", "rocket");
  await expect.poll(async () => (await state(page)).laneDefinitions).toEqual([{ id: "pinned", name: "Pinned" }, { id: "parked", name: "Later", icon: "rocket" }, { id: "bookmarks", name: "Bookmarks" }]);
  // The session keeps its place, and the window's icon follows it into the session bar and the inspector.
  expect((await state(page)).lanes.find(entry => entry.sessionId === "mock-older")?.lane).toBe("parked");
  await tab.click();
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Later");
  await expect(launcher(page).locator("svg")).toHaveAttribute("data-window-icon", "rocket");
  await page.reload();
  await expect(launcher(page).locator("svg")).toHaveAttribute("data-window-icon", "rocket");
  await page.locator('.sessionBarTab[data-session-id="mock-older"]').click({ button: "right" });
  await page.getByRole("button", { name: "Window: Later", exact: true }).click();
  await expect(page.getByRole("option", { name: "Later", exact: true }).locator("svg").first()).toHaveAttribute("data-window-icon", "rocket");
  await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
  // Changing only the icon, with the name kept, reaches the overview button as well.
  await openBoard(page);
  await page.getByRole("button", { name: "Edit window: Later", exact: true }).click();
  await page.getByRole("radio", { name: "Star", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Later");
  await expect(launcher(page).locator("svg")).toHaveAttribute("data-window-icon", "star");
});

test("a starter window is deleted like any other, and one window always remains", async ({ page }) => {
  await openBoard(page);
  // Pinned is in front and holds the open session.
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete window: Pinned", exact: true }).click();
  await expect(page.locator(".sessionLaneDrawerSection")).toHaveCount(2);
  await expect.poll(async () => (await state(page)).laneDefinitions.map(lane => lane.id)).toEqual(["parked", "bookmarks"]);
  // Its sessions are in no window now; nothing was deleted. The first window comes forward.
  expect((await state(page)).lanes.map(entry => entry.sessionId)).toEqual(["mock-older", "bookmark-one"]);
  await expect(page.getByRole("tab", { name: "Parked", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(launcher(page)).toHaveAttribute("aria-label", "Session overview — Parked");

  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete window: Bookmarks", exact: true }).click();
  await expect(page.locator(".sessionLaneDrawerSection")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Delete window: Parked", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Edit window: Parked", exact: true })).toBeEnabled();

  // Closing returns to the conversation, which is a loose tab that can be kept in the remaining window.
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  const keep = page.locator('.sessionBarTab.temporary[data-session-id="mock-current"]').getByRole("button", { name: "Keep in Parked: Current mock session", exact: true });
  await keep.click();
  await expect.poll(async () => (await state(page)).lanes.find(entry => entry.sessionId === "mock-current")?.lane).toBe("parked");
  await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-current"]').getByRole("button", { name: "Remove from Parked: Current mock session", exact: true })).toBeVisible();
});

test("no window is special: no parking note, no stale badge, and the setting only says whether new sessions are kept", async ({ page }) => {
  // A session parked long ago is not marked, and moving one into Parked asks for nothing.
  await seedSessionUiState(page, { lanes: [...lanes.filter(entry => entry.sessionId !== "mock-older"), { sessionId: "mock-older", lane: "parked", since: "2020-01-01T00:00:00.000Z" }] });
  await page.reload();
  await page.locator("#sessionButton").click();
  const older = page.locator(".sessionItem").filter({ hasText: "Older mock session" });
  await expect(older).toBeVisible(); await expect(older).not.toContainText("stale");
  await expect(older.locator(".sessionItemWindowIcon")).toHaveAttribute("title", "In Parked");
  const current = page.locator(".sessionItem").filter({ hasText: "Current mock session" });
  await current.locator(".sessionItemActionsBtn").click(); await page.locator(".sessionActionsMenuItem", { hasText: "Move to window" }).click(); await page.getByRole("option", { name: "Parked", exact: true }).click();
  await expect.poll(async () => (await state(page)).lanes.find(entry => entry.sessionId === "mock-current")?.lane).toBe("parked");
  await expect(page.locator(".sessionNoteEditorBackdrop")).toHaveCount(0);
  await expect(page.locator("label", { has: page.locator("#settingPinNewSessionsCheckbox") })).toContainText("Keep new sessions in the window");
});

test("the Recents filter returns to all windows when the window it points at is deleted", async ({ page }) => {
  await page.locator("#sessionButton").click();
  await page.locator(".sessionColorFilterButton").click();
  await page.getByRole("menuitem", { name: "Window: All windows", exact: true }).click();
  await page.getByRole("option", { name: "Bookmarks", exact: true }).click();
  await expect(page.locator(".sessionItem")).toHaveCount(0);
  // The window is deleted elsewhere, for example in another tab.
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await state(page);
    const response = await page.request.patch("/api/session-ui-state", { data: { expectedRevision: current.revision, laneSchemaVersion: 5, laneDefinitions: current.laneDefinitions.filter(lane => lane.id !== "bookmarks") } });
    if (response.status() !== 409) { expect(response.status()).toBe(200); break; }
  }
  await expect(page.locator(".sessionItem").filter({ hasText: "Current mock session" })).toBeVisible();
  await page.locator(".sessionColorFilterButton").click();
  await page.getByRole("menuitem", { name: "Window: All windows", exact: true }).click();
  await expect(page.locator(".windowPickerName")).toHaveText(["All windows", "Pinned", "Parked"]);
  await expect(page.getByRole("option", { name: "All windows", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("against a server still on the previous version, an edit it would refuse is explained instead of sent", async ({ page }) => {
  // Such a server answers with format version 4 and rejects a renamed or deleted starter window.
  // Every snapshot the page receives, over HTTP or the socket, is made to look like that server's.
  const asPrevious = (text: string) => text.replaceAll('"sessionUiState":{"version":5,', '"sessionUiState":{"version":4,');
  await page.route("**/api/**", async route => {
    const response = await route.fetch();
    if (!(response.headers()["content-type"] || "").includes("json")) return route.fulfill({ response });
    await route.fulfill({ response, body: asPrevious(await response.text()) });
  });
  await page.routeWebSocket(/.*/, socket => {
    const server = socket.connectToServer();
    server.onMessage(message => socket.send(typeof message === "string" ? asPrevious(message) : message));
    socket.onMessage(message => server.send(message));
  });
  const writes: unknown[] = []; page.on("request", request => { if (request.method() === "PATCH" && request.url().endsWith("/api/session-ui-state") && "laneDefinitions" in (request.postDataJSON() ?? {})) writes.push(request.postDataJSON()); });
  await page.reload();
  await expect(page.locator('.sessionBarTab.laned[data-session-id="mock-current"]')).toBeVisible();
  await openBoard(page);
  await page.getByRole("button", { name: "Edit window: Parked", exact: true }).click();
  // It stores no icons, so none is offered.
  await expect(page.getByRole("radiogroup", { name: "Icon" })).toHaveCount(0);
  const name = page.getByRole("textbox", { name: "Window name" }); await name.fill("Later"); await name.press("Enter");
  const notice = page.locator(".overviewNavigationError");
  await page.getByRole("tab", { name: "Pinned", exact: true }).focus();
  await page.keyboard.press("Control+Shift+ArrowRight");
  await expect(page.getByRole("tablist", { name: "Windows", exact: true }).getByRole("tab").first()).toHaveAccessibleName("Pinned");
  await expect(notice).toContainText("once the pi-web server is restarted");
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete window: Pinned", exact: true }).click();
  await expect(notice).toContainText("once the pi-web server is restarted");
  await expect(page.getByRole("tab", { name: "Parked", exact: true })).toBeVisible();
  await expect(page.locator(".sessionLaneDrawerSection")).toHaveCount(3);
  expect(writes).toEqual([]);
  expect((await state(page)).laneDefinitions.map(lane => lane.name)).toEqual(["Pinned", "Parked", "Bookmarks"]);
});

test("a tab on the previous version cannot change a window list it cannot read", async ({ page }) => {
  // The open page may write too (read markers), so a plain revision conflict is retried; a refusal is not.
  const patch = async (data: Record<string, unknown>) => {
    for (let attempt = 0; ; attempt++) {
      const response = await page.request.patch("/api/session-ui-state", { data: { expectedRevision: (await state(page)).revision, ...data } });
      const refused = response.status() === 409 && (await response.text()).includes("lane_schema_upgrade_required");
      if (response.status() !== 409 || refused || attempt >= 4) return { status: response.status(), refused };
    }
  };
  const definitions = (await state(page)).laneDefinitions;
  const moved = lanes.map(entry => entry.sessionId === "mock-older" ? { ...entry, lane: "bookmarks" } : entry);
  // It may still move sessions while the three starter windows are untouched, but never edit the list.
  expect((await patch({ laneSchemaVersion: 4, lanes: moved })).status).toBe(200);
  expect((await patch({ laneSchemaVersion: 4, laneDefinitions: definitions })).refused).toBe(true);
  // Reordering the starter windows also exceeds v4's exact first-three ordering contract.
  const reordered = [definitions[1], definitions[0], ...definitions.slice(2)];
  expect((await patch({ laneSchemaVersion: 5, laneDefinitions: reordered })).status).toBe(200);
  expect((await patch({ laneSchemaVersion: 4, lanes })).refused).toBe(true);
  expect((await patch({ pinnedSessions: [{ id: "mock-current" }] })).refused).toBe(true);
  expect((await patch({ laneSchemaVersion: 5, pinnedSessions: [{ id: "mock-current" }] })).refused).toBe(true);
  // A refreshed client speaks v5 and can write again; legacy callers must upgrade or restore the starter layout.
  expect((await patch({ laneSchemaVersion: 5, lanes: moved })).status).toBe(200);
  expect((await patch({ laneSchemaVersion: 5, laneDefinitions: definitions })).status).toBe(200);
  expect((await patch({ pinnedSessions: [{ id: "mock-current" }] })).status).toBe(200);
  // Once a starter window is renamed, that tab must be reloaded before it writes anything about windows.
  expect((await patch({ laneSchemaVersion: 5, laneDefinitions: definitions.map(lane => lane.id === "pinned" ? { ...lane, name: "Main" } : lane) })).status).toBe(200);
  expect((await patch({ laneSchemaVersion: 4, lanes })).refused).toBe(true);
  expect((await state(page)).lanes.find(entry => entry.sessionId === "mock-older")?.lane).toBe("bookmarks");
  expect((await patch({ laneSchemaVersion: 5, lanes })).status).toBe(200);
});
