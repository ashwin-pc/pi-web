import { expect, test, type Page } from "@playwright/test";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";

test.beforeEach(async ({ context }) => {
  await context.clearCookies();
  await context.request.post("/api/mock/reset", { data: {} });
});

async function openSecurity(page: Page) {
  await page.goto("/");
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await page.locator("#sessionButton").click();
  await openSessionDrawerFooterAction(page, "Preferences");
  await page.locator("#settingsNavAccess").click();
  return page.locator("#securitySettings");
}

test("public sign-in reuses the entry video and respects reduced motion", async ({ browser }, testInfo) => {
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL as string,
    serviceWorkers: "block",
    extraHTTPHeaders: {},
  });
  const page = await context.newPage();
  try {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/api/auth/login");
    await expect(page).toHaveTitle("Pi Web");
    await expect(page.getByRole("heading", { name: "Pi Web", exact: true })).toBeVisible();
    const animation = page.locator(".avatarAnimation");
    await expect(animation).toBeVisible();
    await expect.poll(() => animation.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await expect(animation).toBeHidden();
    await expect(page.locator(".avatarStill")).toBeVisible();
    expect((await context.request.get("/api/state")).status()).toBe(401);
    expect((await context.request.get("/api/extensions/status?sessionId=mock-current")).status()).toBe(401);
    expect((await context.request.get("/api/session/context?sessionId=mock-current")).status()).toBe(401);
  } finally {
    await context.close();
  }
});

test("Preferences search reveals named Security controls without performing their actions", async ({ page }) => {
  let existingToken = false;
  await page.route("**/api/auth/security", async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), apiTokens: existingToken ? [{ id: "search-token", name: "Existing automation", createdAt: Date.now(), expiresAt: Date.now() + 86_400_000 }] : [] } });
  });
  const mutations: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/auth/") && request.method() !== "GET") mutations.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  for (const viewport of [{ width: 1280, height: 800 }, { width: 412, height: 960 }]) {
    await page.setViewportSize(viewport);
    for (existingToken of [false, true]) {
      const security = await openSecurity(page);
      const search = page.locator("#settingsSearchInput");
      for (const [query, label, view] of [
        ["token lifetime", "Token lifetime in days", "API tokens"],
        ["token name", "Token name", "API tokens"],
        ["passkey name", "Passkey name", "Passkeys"],
        ["new password", "New password (12+ characters)", "Password"],
        ["sign out all devices", "Sign out all devices", "overview"],
        ["create API token", "Create API token", "API tokens"],
      ]) {
        if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
        await search.fill(query);
        const result = page.locator(".settingsSearchResult").filter({ has: page.getByText(label, { exact: true }) });
        await expect(result).toHaveCount(1);
        await result.click();
        await expect(security.getByLabel(label, { exact: true }).or(security.getByRole("button", { name: label, exact: true }))).toBeFocused();
        await expect(page.locator(".settingsSearchHighlight")).toHaveAccessibleName(label);
        if (view === "overview") await expect(security.locator(".securityOverview")).toBeVisible();
        else await expect(security.locator(".securityDetail h4")).toHaveText(view);
        await expect(page.getByRole("dialog")).toHaveCount(0);
        expect(mutations).toEqual([]);
      }
      // A panel-only match has no named control: focus its heading, never Revoke.
      if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
      await search.fill("API tokens");
      await page.locator(".settingsSearchResult").filter({ has: page.getByText("API tokens", { exact: true }) }).click();
      await expect(security.locator(".securityDetail h4")).toBeFocused();
      if (existingToken) {
        if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
        await search.fill("revoke existing automation");
        await page.locator(".settingsSearchResult").filter({ has: page.getByText("Revoke: Existing automation", { exact: true }) }).click();
        await expect(security.locator(".securityRow", { hasText: "Existing automation" }).getByRole("button", { name: "Revoke", exact: true })).toBeFocused();
        expect(mutations).toEqual([]);
      }
      // Searching the destructive action only focuses it. Its confirmation is unchanged.
      if (!await page.locator("#settingsNavigation").isVisible()) await page.locator("#settingsBackButton").click();
      await search.fill("sign out all devices");
      await search.press("Enter");
      const signOut = security.getByRole("button", { name: "Sign out all devices", exact: true });
      await expect(signOut).toBeFocused();
      expect(mutations).toEqual([]);
      await signOut.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      expect(mutations).toEqual([]);
    }
  }
});

test("short-landscape Security search keeps the Preferences header and Close fully visible", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 412 });
  await page.route("**/api/auth/security", async route => {
    const response = await route.fetch();
    const state = await response.json();
    await route.fulfill({ json: { ...state, sessions: [...state.sessions, ...Array.from({ length: 5 }, (_, index) => ({ ...state.sessions[0], id: `review-device-${index}`, current: false, device: `Review device ${index + 1}` }))] } });
  });
  const security = await openSecurity(page);
  await page.locator("#settingsSearchInput").fill("sign out all devices");
  await page.locator("#settingsSearchInput").press("Enter");
  await expect(security.getByRole("button", { name: "Sign out all devices", exact: true })).toBeFocused();
  await expect(security.getByRole("button", { name: "Sign out all devices", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".settingsHeader")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#settingsCloseButton")).toBeInViewport({ ratio: 1 });
  expect(await page.locator("#settingsContent").evaluate(content => {
    const scrolled: string[] = [];
    for (let node = content.parentElement; node; node = node.parentElement) if (node.scrollTop) scrolled.push(node.id || node.tagName);
    return scrolled;
  })).toEqual([]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Security search excludes controls hidden by policy or unavailable authentication", async ({ page }) => {
  await page.route("**/api/auth/security", async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), policy: "open" } });
  });
  await openSecurity(page);
  for (const query of ["password", "passkey name", "sign-in methods"]) {
    await page.locator("#settingsSearchInput").fill(query);
    await expect(page.locator(".settingsSearchResult").filter({ hasText: "Security ›" })).toHaveCount(0);
  }
  await page.unroute("**/api/auth/security");
  await page.route("**/api/auth/security", route => route.fulfill({ status: 403, json: { error: "Security unavailable" } }));
  await openSecurity(page);
  for (const query of ["password", "passkey", "API tokens", "sign out all devices"]) {
    await page.locator("#settingsSearchInput").fill(query);
    await expect(page.locator(".settingsSearchResult").filter({ hasText: "Security ›" })).toHaveCount(0);
  }
});

test("old saved and query tokens are purged and never replayed", async ({ page }) => {
  const authorizations: Array<string | undefined> = [];
  page.on("request", request => authorizations.push(request.headers().authorization));
  await page.addInitScript(() => localStorage.setItem("pi-web-token", "piw_old_saved_secret"));
  await page.goto("/?token=https%3A%2F%2Fqr-content.example%2Fclaim");
  await expect(page.locator("#prompt")).toBeVisible();
  expect(new URL(page.url()).hostname).toBe("127.0.0.1");
  expect(await page.evaluate(() => localStorage.getItem("pi-web-token"))).toBeNull();
  expect(authorizations.filter(Boolean)).toEqual([]);
  await expect(page.locator("#tokenOverlay, #tokenScanButton, #tokenInput")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /set token/i })).toHaveCount(0);
});

test("security keeps open-policy warning, responsive focus, and native confirmation styling", async ({ page }) => {
  const security = await openSecurity(page);
  await page.route("**/api/auth/security", async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), policy: "open" } });
  });
  await openSecurity(page);
  await expect(security.locator(".securityBanner")).toContainText("Authentication is off");
  await page.unroute("**/api/auth/security");
  await openSecurity(page);
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--accent", "#8fb6ff");
    document.documentElement.style.setProperty("--panel", "#141820");
  });
  await expect(security.getByRole("link", { name: "Sign in again for security changes" })).toHaveCSS("color", "rgb(143, 182, 255)");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    if (width <= 640) await page.locator("#settingsNavAccess").click();
    await security.getByRole("button", { name: "Authentication policy & reauthentication", exact: true }).click();
    await security.getByRole("button", { name: "‹ Security", exact: true }).click();
    await expect(page.locator(width > 640 ? "#settingsPageAccessTitle" : "#settingsMobileTitle")).toBeFocused();
  }
  await security.getByRole("button", { name: "Sign out all devices", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCSS("background-color", "rgb(20, 24, 32)");
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

for (const failure of ["http", "network"] as const) {
  test(`logout reports ${failure} failure without claiming revocation`, async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#prompt")).toBeVisible();
    await page.route("**/api/auth/logout", route =>
      failure === "http"
        ? route.fulfill({ status: 500, json: { error: "store unavailable" } })
        : route.abort("failed"));
    await page.locator("#prompt").fill("/logout");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    await expect(page.getByText(/Logout failed; your server session may still be active/)).toBeVisible();
    expect((await page.context().cookies()).some(cookie => cookie.name === "pi_web_session")).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem("pi-web-token"))).toBeNull();
  });
}

test("mobile Security confirms revocation, reports failure, and returns to explicit login", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const security = await openSecurity(page);
  await expect(page.locator("#settingsMobileTitle")).toHaveText("Security");
  let requests = 0;
  let fail = true;
  await page.route("**/api/auth/sessions", async route => {
    if (route.request().method() !== "DELETE") return route.continue();
    requests++;
    expect(route.request().postDataJSON()).toEqual({ revokeApiTokens: !fail });
    if (fail) await route.fulfill({ status: 503, json: { error: "Temporary store unavailable" } });
    else await route.continue();
  });
  const revoke = security.getByRole("button", { name: "Sign out all devices", exact: true });
  await revoke.click();
  const dialog = page.getByRole("dialog");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(requests).toBe(0);
  await revoke.click();
  await dialog.getByRole("checkbox").uncheck();
  await dialog.getByRole("button", { name: "Confirm and sign out", exact: true }).click();
  await expect(security.locator(".securityFeedback")).toHaveText("Temporary store unavailable");
  fail = false;
  await revoke.click();
  await expect(dialog.getByRole("checkbox")).toBeChecked();
  await dialog.getByRole("button", { name: "Confirm and sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/api\/auth\/login$/);
  expect(requests).toBe(2);
  expect((await page.request.get("/api/state", { headers: { "x-test-user": "" } })).status()).toBe(401);
  await page.getByText("Other ways to sign in").click();
  await page.getByRole("button", { name: "Continue with trusted proxy" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("#prompt")).toBeVisible();
});

test("API-token access is read-only for security and secrets are shown once and revocable", async ({ page, browser }) => {
  const security = await openSecurity(page);
  const tokenName = `Playwright ${Date.now()}`;
  await security.locator(".securityRow", { hasText: "API tokens" }).getByRole("button", { name: "Manage" }).click();
  await security.getByPlaceholder("Token name").fill(tokenName);
  await security.getByRole("button", { name: "Create API token" }).click();
  const secret = await security.locator(".securitySecret code").innerText();
  expect(secret).toMatch(/^piw_/);
  await expect(security.getByText("shown once", { exact: false })).toBeVisible();

  const bearer = await browser.newContext({ baseURL: page.url(), extraHTTPHeaders: { authorization: `Bearer ${secret}` } });
  try {
    expect((await bearer.request.get("/api/auth/security")).status()).toBe(200);
    expect((await bearer.request.post("/api/auth/tokens", { data: {} })).status()).toBe(403);
  } finally {
    await bearer.close();
  }

  await security.getByRole("button", { name: "‹ Security", exact: true }).click();
  await security.locator(".securityRow", { hasText: "API tokens" }).getByRole("button", { name: "Manage" }).click();
  await expect(security.locator(".securitySecret code")).toHaveCount(0);
  const tokenRow = security.locator(".securityRow", { hasText: tokenName });
  await tokenRow.getByRole("button", { name: "Revoke" }).click();
  await expect(tokenRow).toHaveCount(0);
});

test("add-device grants support cancellation and one-time redemption", async ({ page, browser }) => {
  const security = await openSecurity(page);
  await security.getByRole("button", { name: "＋ Connect a device", exact: true }).click();
  await security.getByRole("button", { name: "Create add-device link" }).click();
  const link = security.getByLabel("Add-device link");
  await expect(link).toHaveValue(/\/api\/auth\/device\?grant=/);
  await expect(link).not.toHaveValue(/[?&]token=/);
  await expect(security.getByRole("img", { name: "Add device QR code" })).toBeVisible();
  await security.locator(".deviceGrantOutput").getByRole("button", { name: "Cancel grant" }).click();
  await expect(link).toHaveCount(0);

  await security.getByRole("button", { name: "Create add-device link" }).click();
  const redeemUrl = await security.getByLabel("Add-device link").inputValue();
  const added = await browser.newContext();
  const addedPage = await added.newPage();
  try {
    await addedPage.goto(redeemUrl);
    await addedPage.getByRole("button", { name: "Continue" }).click();
    await expect(addedPage).toHaveURL(/\/$/);
    await expect(addedPage.locator("#prompt")).toBeVisible();
  } finally {
    await added.close();
  }
});
