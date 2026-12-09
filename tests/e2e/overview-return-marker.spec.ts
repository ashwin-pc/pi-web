import { showOverviewOptions } from "./helpers/sessionOverview.js";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";
const stamp = "2026-01-01T00:00:00.000Z";
async function currentClientId(page: Page) {
  await page.locator("#openDebugDiagnosticsButton").evaluate((button: HTMLButtonElement) => button.click());
  const report = JSON.parse(await page.locator(".debugDiagnostics textarea").inputValue());
  await page.locator(".debugDiagnostics [data-close]").click();
  return report.session.id;
}
async function familiarStyle(node: Locator) {
  return node.evaluate(el => {
    const style = getComputedStyle(el);
    return { color: style.color, background: style.backgroundColor, shadow: style.boxShadow, borderTop: style.borderTopColor, borderLeft: style.borderLeftColor, opacity: style.opacity };
  });
}
async function cardParity(card: Locator) {
  return card.evaluate(el => {
    const read = () => { const s = getComputedStyle(el); return { color: s.color, background: s.backgroundColor, shadow: s.boxShadow, top: s.borderTopColor, left: s.borderLeftColor, height: el.getBoundingClientRect().height }; };
    const returned = read();
    // CSS-reference comparison only, in one no-paint task; this never changes application identity.
    el.classList.remove("return-target"); el.classList.add("current"); const familiar = read();
    el.classList.remove("current"); const unselectedHeight = el.getBoundingClientRect().height;
    el.classList.add("return-target");
    return { returned, familiar, unselectedHeight };
  });
}
for (const mode of ["Cards", "List"]) test(`${mode} uses familiar highlights for an inactive return reference without reading background completion`, async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: stamp }, { sessionId: "mock-older", lane: "pinned", since: stamp }], sessionMarkers: [{ sessionId: "mock-current", color: "purple", updatedAt: stamp }] });
  await page.goto("/?sessionId=mock-current"); await page.waitForLoadState("networkidle");
  const oldTabStyle = await familiarStyle(page.locator('.sessionBarTab.active[data-session-id="mock-current"]'));
  const requests: string[] = []; page.on("request", request => requests.push(new URL(request.url()).pathname));
  await page.getByRole("button", { name: /^Session overview — / }).click(); await showOverviewOptions(page); await page.getByRole("button", { name: mode, exact: true }).click();
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]'); const tab = page.locator('.sessionBarTab[data-session-id="mock-current"]');
  await expect(card).toBeVisible(); await expect(card).toHaveClass(/return-target/); await expect(tab).toHaveClass(/return-target/);
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]')).toBeHidden();
  await expect(page.getByRole("button", { name: "Show read", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(card.locator(".sessionLaneDrawerItem")).toHaveAttribute("aria-description", "The session you will return to");
  await expect(card.locator(".sessionLaneDrawerItem")).toHaveAttribute("title", /The session you will return to/);
  await expect(page.locator('.sessionLaneDrawerCard.current,.sessionBarTab.active,.sessionLaneDrawer [aria-current="page"],.sessionBarTabOpen[aria-current="page"]')).toHaveCount(0);
  expect(await currentClientId(page)).toBe(""); expect(await familiarStyle(tab)).toEqual(oldTabStyle);
  const parity = await cardParity(card); expect(parity.returned).toEqual(parity.familiar); expect(parity.returned.height).toBe(parity.unselectedHeight);
  for (const type of ["agent_start", "agent_end", "agent_settled"]) await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type } } });
  const unread = async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((entry: { sessionId: string }) => entry.sessionId);
  await expect.poll(unread).toContain("mock-current"); await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Unread");
  await expect(card).toHaveClass(/return-target/); expect(await currentClientId(page)).toBe("");
  await page.request.post("/api/mock/event", { data: { type: "settlement_dependencies_changed", sessionId: "mock-current", childIds: ["remote-session"] } });
  await page.request.post("/api/mock/event", { data: { type: "session_runtime_changed", sessionId: "remote-session", runtime: { loaded: true, isRunning: false, isStreaming: false, isRetrying: false, isCompacting: false, pendingMessageCount: 1 } } });
  await expect(card.locator(".auroraRibbon")).toHaveCount(1);
  const waitingParity = await cardParity(card); expect(waitingParity.returned).toEqual(waitingParity.familiar);
  expect(requests.filter(path => ["/api/state", "/api/messages", "/api/sessions/open", "/api/session-ui-state/read"].includes(path))).toEqual([]);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await expect.poll(unread).not.toContain("mock-current");
  expect(await currentClientId(page)).toBe("mock-current");
});

test("an unlaned return tab is display-only and selection uses canonical open", async ({ page }) => {
  await page.request.post("/api/mock/reset"); await seedSessionUiState(page, { lanes: [{ sessionId: "mock-older", lane: "pinned", since: stamp }] });
  await page.goto("/?sessionId=mock-current"); await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Session overview — / }).click();
  const tab = page.locator('.sessionBarTab.temporary[data-session-id="mock-current"]'); await expect(tab).toHaveClass(/return-target/); await expect(tab).not.toHaveClass(/\bactive\b/);
  await expect(tab.locator(".sessionBarTabOpen")).not.toHaveAttribute("aria-current"); await expect(tab.locator(".sessionBarTabAction")).toBeDisabled(); expect(await currentClientId(page)).toBe("");
  const lanes = async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.lanes.map((entry: { sessionId: string }) => entry.sessionId);
  expect(await lanes()).not.toContain("mock-current");
  const opened = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON()?.sessionId === "mock-current");
  await tab.locator(".sessionBarTabOpen").click(); await opened; expect(await currentClientId(page)).toBe("mock-current"); expect(await lanes()).not.toContain("mock-current");
});

test("a missing return reference creates no phantom marker or invalid open", async ({ page }) => {
  await page.request.post("/api/mock/reset"); await seedSessionUiState(page, { lanes: [{ sessionId: "missing-return", lane: "pinned", since: stamp }, { sessionId: "mock-current", lane: "pinned", since: stamp }] });
  await seedOverviewHistory(page, { showRead: false }, "missing-return");
  const opened: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/sessions/open")) opened.push(request.postDataJSON().sessionId); });
  const metadata = page.waitForResponse(response => new URL(response.url()).pathname === "/api/sessions");
  await page.goto("/"); await (await metadata).finished();
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="missing-return"]')).toHaveCount(1);
  await expect(page.locator(".return-target")).toHaveCount(0);
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="missing-return"]')).toBeHidden(); expect(await currentClientId(page)).toBe("");
  await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await expect(page.locator("#messages")).toBeVisible(); expect(opened).toEqual(["mock-current"]);
});
