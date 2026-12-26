import { expect, test, type Page } from "@playwright/test";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";

const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const android = "Mozilla/5.0 (Linux; Android 15; Pixel Fold) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const firefox = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const owner = { id: "owner", displayName: "Owner" };

async function openSecurity(page: Page) {
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavAccess").click();
  return page.locator("#securitySettings");
}
const devices = (page: Page) => page.locator("#securitySettings .securityGroup").filter({ has: page.locator(".deviceTable") });
/** The page asks who is connected again when it becomes visible; this is that event without waiting for the timer. */
const refreshConnected = (page: Page) => page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test("signed-in devices show what each has on screen, in one line each, and can be signed out", async ({ page }, testInfo) => {
  const now = Date.now();
  const sessions = [
    { id: "mac", identity: owner, method: "passkey", device: mac, createdAt: now, lastSeenAt: now - 60_000, expiresAt: now + 86_400_000, current: true },
    { id: "fold", identity: owner, method: "grant", device: android, createdAt: now, lastSeenAt: now - 120_000, expiresAt: now + 86_400_000, current: false },
    { id: "linux", identity: owner, method: "password", device: firefox, createdAt: now, lastSeenAt: now - 2 * 3_600_000, expiresAt: now + 86_400_000, current: false },
  ];
  const client = (clientId: string, extra: object) => ({ clientId, userAgent: mac, connectedAt: now, activeAt: now, session: null, thisTab: false, ...extra });
  let clients = [
    client("here", { loginId: "mac", thisTab: true, session: { id: "mock-current", title: "Current mock session" } }),
    client("fold-1", { loginId: "fold", userAgent: android, session: { id: "mock-older", title: "Older mock session" } }),
    client("script", { tokenId: "t1", userAgent: "node" }),
  ];
  const deleted: string[] = [];
  await page.route("**/api/auth/security", route => route.fulfill({ json: {
    mode: "passkey", policy: "authenticated", methods: ["passkey"], identity: owner, passkeys: [{ id: "primary", name: "Primary", createdAt: now }],
    sessions: sessions.filter(session => !deleted.includes(session.id)), apiTokens: [{ id: "t1", name: "agent", createdAt: now, expiresAt: now + 86_400_000 }], deviceGrants: [],
  } }));
  await page.route("**/api/connected-clients", route => route.fulfill({ json: { ok: true, clients } }));
  await page.route("**/api/auth/sessions/*", route => { deleted.push(new URL(route.request().url()).pathname.split("/").pop()!); return route.fulfill({ json: { ok: true } }); });
  await page.goto("/?sessionId=mock-current");
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  const security = await openSecurity(page);
  const group = devices(page);
  await expect(group.locator("h4")).toHaveText(/^Devices\s*2 of 3 connected$/);
  const rows = group.locator(".deviceItem");
  await expect(rows).toHaveCount(3);

  // This device: tagged, connected, and its own session is plain text.
  await expect(rows.nth(0)).toHaveClass(/\bconnected\b/);
  await expect(rows.nth(0).locator(".deviceName")).toHaveText("Mac · Chrome");
  await expect(rows.nth(0).locator(".securityPill")).toBeVisible();
  await expect(rows.nth(0).locator(".deviceStatus:visible")).toHaveText("Current mock session");
  await expect(rows.nth(0).locator(".deviceOpen")).toBeHidden();
  // Another connected device: its session is a link. A device that is not connected: when it was last here.
  await expect(rows.nth(1).getByRole("button", { name: "Older mock session", exact: true })).toBeVisible();
  // That link opens a session; it is not a setting. Search must not offer it, because its text and
  // target change in place whenever the connected list refreshes. (On phones the search field is on
  // the category list, behind this page; the index is the same code.)
  if (testInfo.project.name !== "mobile") {
    const search = page.locator("#settingsSearchInput");
    await search.fill("sign out");
    await expect(page.locator("#settingsSearchResults .settingsSearchResult").first()).toBeVisible();
    await search.fill("Older mock session");
    await expect(page.locator("#settingsSearchEmpty")).toBeVisible();
    await expect(page.locator("#settingsSearchResults .settingsSearchResult", { hasText: "Older mock session" })).toHaveCount(0);
    await search.fill("");
    await expect(page.locator("#settingsSearchResults")).toBeHidden();
  }
  await expect(rows.nth(1).locator(".securityPill")).toBeHidden();
  await expect(rows.nth(2)).not.toHaveClass(/\bconnected\b/);
  await expect(rows.nth(2).locator(".deviceStatus:visible")).toHaveText(/2h ago$/);
  await expect(security.locator(".securityRow", { hasText: "API tokens" }).locator("small")).toHaveText("1 active · 1 connected");

  // One line per device, columns aligned, nothing wider than the page.
  const boxes = await rows.evaluateAll(items => items.map(item => ({ height: item.getBoundingClientRect().height, status: Math.round(item.querySelector<HTMLElement>(".deviceStatus:not([hidden])")!.getBoundingClientRect().left) })));
  expect(Math.max(...boxes.map(box => box.height))).toBeLessThanOrEqual(40);
  expect(new Set(boxes.map(box => box.status)).size).toBe(1);
  expect(await page.locator("#settingsContent").evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

  // A refresh updates rows in place: focus stays where it was.
  const linuxSignOut = rows.nth(2).getByRole("button", { name: "Sign out Linux · Firefox", exact: true });
  await linuxSignOut.focus();
  clients = [...clients, client("linux-1", { loginId: "linux", userAgent: firefox, session: { id: "mock-older", title: "Older mock session" } })];
  await refreshConnected(page);
  await expect(group.locator("h4")).toHaveText(/3 of 3 connected$/);
  await expect(rows.nth(2).getByRole("button", { name: "Older mock session", exact: true })).toBeVisible();
  await expect(linuxSignOut).toBeFocused();

  // Connected is said in words, not only shown by colour, and the full title is in the link's tooltip.
  await expect(rows.nth(1).locator(".deviceWho")).toContainText(", connected");
  await expect(rows.nth(1).getByRole("button", { name: "Older mock session", exact: true })).toHaveAttribute("title", "Older mock session · open here");

  // A device that disconnects while its session link has focus keeps focus in its row.
  await rows.nth(2).getByRole("button", { name: "Older mock session", exact: true }).focus();
  clients = clients.filter(entry => entry.clientId !== "linux-1");
  await refreshConnected(page);
  await expect(rows.nth(2).locator(".deviceStatus:visible")).toHaveText(/2h ago$/);
  await expect(rows.nth(2).locator(".deviceWho")).toContainText(", not connected");
  await expect(linuxSignOut).toBeFocused();

  // Sign out asks first, and Cancel changes nothing.
  await linuxSignOut.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toHaveText("Sign out Linux · Firefox?");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(rows).toHaveCount(3);
  expect(deleted).toEqual([]);
  await expect(linuxSignOut).toBeFocused();
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(rows).toHaveCount(2);
  expect(deleted).toEqual(["linux"]);

  // Another device's session opens here and leaves Settings.
  await rows.nth(1).getByRole("button", { name: "Older mock session", exact: true }).click();
  await expect(page.locator("#settingsPanel")).toBeHidden();
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
});

test("with sign-in off the same table lists live connections, without sign out", async ({ page, context }) => {
  await page.goto("/?sessionId=mock-current");
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  const remote = await context.newPage();
  await remote.goto("/?sessionId=mock-older");
  await expect(remote.locator("#statusTitle")).toHaveText("Older mock session");
  await openSecurity(page);
  const group = devices(page);
  await expect(group.locator("h4")).toHaveText(/^Connected now\s*2 connections$/);
  const rows = group.locator(".deviceItem");
  await expect(rows).toHaveCount(2);
  await expect(group.locator(".deviceSignOut")).toHaveCount(0);
  const self = rows.filter({ has: page.locator(".securityPill:visible") });
  await expect(self).toHaveCount(1);
  await expect(self.locator(".deviceStatus:visible")).toHaveText("Current mock session");
  await expect(rows.getByRole("button", { name: "Older mock session", exact: true })).toBeVisible();

  // A connection that goes away leaves the list on the next refresh.
  await remote.close();
  await expect.poll(async () => { await refreshConnected(page); return rows.count(); }).toBe(1);
  await expect(group.locator("h4")).toHaveText(/1 connection$/);
});

test("the device list still works when the connected state cannot be read", async ({ page }) => {
  const now = Date.now();
  await page.route("**/api/auth/security", route => route.fulfill({ json: {
    mode: "passkey", policy: "authenticated", methods: ["passkey"], identity: owner, passkeys: [], apiTokens: [], deviceGrants: [],
    sessions: [{ id: "mac", identity: owner, method: "passkey", device: mac, createdAt: now, lastSeenAt: now, expiresAt: now + 86_400_000, current: true }, { id: "fold", identity: owner, method: "grant", device: android, createdAt: now, lastSeenAt: now - 3 * 3_600_000, expiresAt: now + 86_400_000, current: false }],
  } }));
  await page.route("**/api/connected-clients", route => route.fulfill({ status: 500, json: { ok: false, error: "unavailable" } }));
  await page.goto("/?sessionId=mock-current");
  await openSecurity(page);
  const group = devices(page);
  await expect(group.locator("h4")).toHaveText(/^Devices\s*2$/);
  await expect(group.locator(".deviceItem")).toHaveCount(2);
  await expect(group.locator(".deviceItem").nth(1).locator(".deviceStatus:visible")).toHaveText(/3h ago$/);
  await expect(group.getByRole("button", { name: "Sign out Android · Chrome", exact: true })).toBeVisible();
  await expect(page.locator("#securitySettings .securityFeedback")).toBeEmpty();
});
