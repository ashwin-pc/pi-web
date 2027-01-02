import { expect, test } from "@playwright/test";
import { ensureMarkdownPreviewArtifact, ensurePreviewArtifact } from "./helpers/artifacts.js";
import { isStacked, leaveViewer } from "./helpers/filesPanel.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openSessionDrawerFooterAction, shouldCloseSessionDrawerAfterSwitch } from "./helpers/sessionDrawer.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// playwright.config.ts starts the mock server with PI_WEB_CWD=$PWD.
const fixtureCwd = process.cwd();

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", {
    data: {
      appearance: { density: "comfortable", accentColor: "#e2b15f", loadingAnimation: "fireworks" },
      composer: { queueMode: "steer", expanded: false },
      defaults: { model: null, thinkingLevel: null },
    },
  });
});

test.describe("composer layout", () => {
  test("status header shows current session title and path", async ({ page }) => {
    await page.goto("/");

    await expect(page.locator("#statusBar")).toBeVisible();
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(page.locator("#statusPath")).toHaveText(fixtureCwd);
  });

  test("running activity badge keeps the header within the viewport", async ({ page }) => {
    await page.goto("/");

    const readLayout = () =>
      page.locator("#statusBar").evaluate((bar) => {
        const rect = bar.getBoundingClientRect();
        const visibleActions = Array.from(bar.querySelectorAll<HTMLElement>("#headerActions .statusBarButton, #newSessionHeaderButton"))
          .map((element) => element.getBoundingClientRect())
          .filter((actionRect) => actionRect.width > 0);
        const lastActionRect = visibleActions.at(-1);
        return {
          scrollWidth: bar.scrollWidth,
          clientWidth: bar.clientWidth,
          right: rect.right,
          lastActionRight: lastActionRect?.right || 0,
          viewportWidth: window.innerWidth,
        };
      });
    const expectActionsAtRight = (layout: Awaited<ReturnType<typeof readLayout>>) => {
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
      expect(layout.right).toBeLessThanOrEqual(layout.viewportWidth + 1);
      if (layout.lastActionRight) {
        expect(layout.lastActionRight).toBeLessThanOrEqual(layout.viewportWidth + 1);
        expect(layout.lastActionRight).toBeGreaterThanOrEqual(layout.right - 12);
      }
    };

    expectActionsAtRight(await readLayout());

    await page.locator("#activityStatus").evaluate((el) => {
      el.hidden = false;
      el.className = "activityStatus running";
      el.textContent = "Running 12m 34s · tool: bash · no updates 45s";
    });

    expectActionsAtRight(await readLayout());
  });

  test("shows transient WebSocket reconnect state outside the chat", async ({ page }) => {
    let messagesRequestCount = 0;
    await page.route("**/api/messages**", async (route) => {
      messagesRequestCount += 1;
      await route.continue();
    });

    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(0);
    await page.addInitScript(() => {
      const NativeWebSocket = window.WebSocket;
      const fakeSockets: any[] = [];
      (window as any).__piWebSockets = fakeSockets;
      (window as any).__piWebSocketAutoOpen = true;

      class FakeWebSocket extends EventTarget {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSING = 2;
        static readonly CLOSED = 3;
        readonly url: string;
        readonly protocol = "";
        readonly extensions = "";
        binaryType: BinaryType = "blob";
        bufferedAmount = 0;
        readyState = FakeWebSocket.CONNECTING;
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(url: string | URL, protocols?: string | string[]) {
          super();
          const parsed = new URL(String(url), location.href);
          if (parsed.pathname !== "/ws") {
            return protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
          }

          this.url = parsed.href;
          fakeSockets.push(this);
          queueMicrotask(() => {
            if (this.readyState !== FakeWebSocket.CONNECTING) return;
            if ((window as any).__piWebSocketAutoOpen) this.emitOpen();
            // A stalled handshake stays CONNECTING; reopening a CLOSED fake
            // socket leaves a real reconnect timer pending and is not realistic.
          });
        }

        send() {}
        close() { this.emitClose(); }
        emitOpen() {
          this.readyState = FakeWebSocket.OPEN;
          const event = new Event("open");
          this.dispatchEvent(event);
          this.onopen?.(event);
        }
        emitClose() {
          if (this.readyState === FakeWebSocket.CLOSED) return;
          this.readyState = FakeWebSocket.CLOSED;
          const event = new CloseEvent("close");
          this.dispatchEvent(event);
          this.onclose?.(event);
        }
      }

      (window as any).WebSocket = FakeWebSocket as any;
    });

    await page.goto("/");
    await expect.poll(() => page.evaluate(() => (window as any).__piWebSockets.at(-1)?.readyState)).toBe(1);
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(page.locator("#connectionStatus")).toBeHidden();

    await page.evaluate(() => (window as any).__piWebSockets.at(-1).emitClose());
    // Advance only to the reconnect timer, then wait for asynchronous ticket
    // issuance before crossing the UI's 2.5s warning threshold.
    await page.clock.runFor(1500);
    await expect.poll(() => page.evaluate(() => (window as any).__piWebSockets.length)).toBe(2);
    await expect.poll(() => page.evaluate(() => (window as any).__piWebSockets.at(-1)?.readyState)).toBe(1);
    await page.clock.runFor(1001);
    await expect(page.locator("#connectionStatus")).toBeHidden();
    await expect(page.locator(".message.system", { hasText: "Disconnected" })).toHaveCount(0);
    expect(messagesRequestCount).toBe(1);

    await page.evaluate(() => {
      (window as any).__piWebSocketAutoOpen = false;
      (window as any).__piWebSockets.at(-1).emitClose();
    });
    await page.clock.runFor(2501);
    await expect.poll(() => page.evaluate(() => (window as any).__piWebSockets.length)).toBe(3);
    await expect.poll(() => page.evaluate(() => (window as any).__piWebSockets.at(-1)?.readyState)).toBe(0);
    await expect(page.locator("#connectionStatus")).toHaveText("Live updates reconnecting…");
    await expect(page.locator(".message.system", { hasText: "Disconnected" })).toHaveCount(0);

    await page.clock.runFor(12_500);
    await expect(page.locator("#connectionStatus")).toHaveText("Live updates unavailable");

    await page.evaluate(() => {
      (window as any).__piWebSocketAutoOpen = true;
      (window as any).__piWebSockets.at(-1).emitOpen();
    });
    await expect(page.locator("#connectionStatus")).toHaveText("Reconnected");
    expect(messagesRequestCount).toBe(1);
    await page.clock.runFor(1_500);
    await expect(page.locator("#connectionStatus")).toBeHidden();
  });

  test("connection warning badges refresh the page by click and keyboard", async ({ page }) => {
    await page.addInitScript(() => {
      const Native = window.WebSocket;
      (window as any).__connectionReady = new Promise<void>(resolve => {
        window.WebSocket = class extends Native {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            if (new URL(String(url), location.href).pathname === "/ws") this.addEventListener("open", () => queueMicrotask(resolve));
          }
        };
      });
    });
    await page.goto("/");

    const showWarning = async (kind: "offline" | "syncRequired", text: string) => {
      // Initial WS open clears warning UI; wait for it instead of racing DOM injection.
      await page.evaluate(() => (window as any).__connectionReady);
      await page.evaluate(({ kind, text }) => {
        const badge = document.querySelector<HTMLElement>("#connectionStatus")!;
        badge.className = `connectionStatus ${kind}`;
        badge.textContent = text;
        badge.hidden = false;
      }, { kind, text });
    };

    await showWarning("offline", "Live updates unavailable");
    const clickReload = page.waitForEvent("framenavigated");
    await page.locator("#connectionStatus").click();
    await clickReload;
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");

    await showWarning("syncRequired", "Sync needed");
    const keyboardReload = page.waitForEvent("framenavigated");
    await page.locator("#connectionStatus").press("Enter");
    await keyboardReload;
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  });

  test("restores unsent composer draft after page refresh", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("draft survives refresh");

    await page.reload();

    await expect(page.locator("#prompt")).toHaveValue("draft survives refresh");
  });

  test("persists composer controls after page refresh", async ({ page }) => {
    await page.goto("/");

    await page.locator("#prompt").focus();
    await page.locator("#queueToggle").click();
    await page.locator("#promptForm").hover();
    await page.locator("#expandButton").click();
    await expect(page.locator("#promptForm")).toHaveClass(/expanded/);

    await page.reload();

    await expect(page.locator("#queueToggle")).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#promptForm")).toHaveClass(/expanded/);
  });

  test("keeps send disabled until initial messages and websocket are ready", async ({ page }) => {
    let releaseMessages!: () => void;
    const messagesGate = new Promise<void>((resolve) => { releaseMessages = resolve; });
    let heldMessages = false;
    await page.route("**/api/messages**", async (route) => {
      if (!heldMessages) {
        heldMessages = true;
        await messagesGate;
      }
      await route.continue();
    });

    await page.addInitScript(() => {
      const NativeWebSocket = window.WebSocket;
      const fakeSockets: any[] = [];
      (window as any).__piWebSockets = fakeSockets;

      class FakeWebSocket extends EventTarget {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSING = 2;
        static readonly CLOSED = 3;
        readonly url: string;
        readonly protocol = "";
        readonly extensions = "";
        binaryType: BinaryType = "blob";
        bufferedAmount = 0;
        readyState = FakeWebSocket.CONNECTING;
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(url: string | URL, protocols?: string | string[]) {
          super();
          const parsed = new URL(String(url), location.href);
          if (parsed.pathname !== "/ws") {
            return protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
          }
          this.url = parsed.href;
          fakeSockets.push(this);
        }

        send() {}
        close() { this.emitClose(); }
        emitOpen() {
          this.readyState = FakeWebSocket.OPEN;
          const event = new Event("open");
          this.dispatchEvent(event);
          this.onopen?.(event);
        }
        emitClose() {
          if (this.readyState === FakeWebSocket.CLOSED) return;
          this.readyState = FakeWebSocket.CLOSED;
          const event = new CloseEvent("close");
          this.dispatchEvent(event);
          this.onclose?.(event);
        }
      }

      (window as any).WebSocket = FakeWebSocket as any;
    });

    await page.goto("/");
    await page.locator("#prompt").fill("hello");
    await expect(page.locator("#primaryButton")).toBeDisabled();

    releaseMessages();
    await expect(page.locator("#primaryButton")).toBeDisabled();
    await page.waitForFunction(() => (window as any).__piWebSockets.length > 0);
    await page.evaluate(() => (window as any).__piWebSockets.at(-1).emitOpen());

    await expect(page.locator("#primaryButton")).toBeEnabled();
  });

  test("renames the current session from the status title", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");

    await page.locator("#statusTitle").click();
    await page.locator("#statusTitle input").fill("Renamed from title");
    await page.locator("#statusTitle input").press("Enter");

    await expect(page.locator("#statusTitle")).toHaveText("Renamed from title");
    const sessions = await (await page.request.get("/api/sessions")).json();
    expect(sessions.sessions.find((item: any) => item.id === "mock-current").name).toBe("Renamed from title");
  });

  test("shows the title the server sends, the same in the header, the tab and the session list", async ({ page }) => {
    // A name and a first message that differ from the title: only the title may be shown.
    await page.route((url) => url.pathname === "/api/sessions", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const session of body.sessions) {
        if (session.id === "mock-older") Object.assign(session, { name: "A name the client must not show", firstMessage: "A first message the client must not show", title: "Title from the server" });
      }
      await route.fulfill({ response, json: body });
    });
    await page.goto("/");
    const header = page.locator("#statusTitle");
    const tab = page.locator('.sessionBarTab[data-session-id="mock-current"] .sessionBarTabLabel');
    const row = (id: string) => page.locator(`.sessionItem[data-session-id="${id}"] .sessionItemTitle`);
    await expect(header).toHaveText("Current mock session");
    await page.locator("#sessionButton").click();
    await expect(row("mock-older")).toHaveText("Title from the server");
    for (const place of [header, tab, row("mock-current")]) await expect(place).toHaveText("Current mock session");

    // A rename made elsewhere reaches every place without this page working the title out.
    await page.request.post("/api/session/name", { data: { sessionId: "mock-current", name: "Renamed elsewhere" } });
    for (const place of [header, tab, row("mock-current")]) await expect(place).toHaveText("Renamed elsewhere");

    // Without a name, the title is the first user message, and it is still one title.
    await page.request.post("/api/session/name", { data: { sessionId: "mock-current", name: "" } });
    for (const place of [header, tab, row("mock-current")]) await expect(place).toHaveText("Can you add image attachments?");
    const sessions = await (await page.request.get("/api/sessions")).json();
    expect(sessions.sessions.find((item: any) => item.id === "mock-current")).toMatchObject({ title: "Can you add image attachments?" });
  });

  test("new session resets status title", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");

    await page.locator("#sessionButton").click();
    await page.locator("#sessionNewButton").click();

    await expect(page.locator("#statusTitle")).toHaveText("New session");
  });

  test("uses the URL session id as the active tab session", async ({ page, context }) => {
    await page.goto("/?sessionId=mock-older");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");

    const other = await context.newPage();
    await other.goto("/?sessionId=mock-current");
    await expect(other.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");

    await page.evaluate(() => history.replaceState({
      ...history.state,
      piWebArtifactView: { view: "preview", entry: { name: "older.html", path: ".pi/web/artifacts/older.html", kind: "file" } },
      piWebWorkspaceView: { view: "editor" },
    }, ""));
    await page.locator("#sessionButton").click();
    await page.locator(".sessionItem", { hasText: "Current mock session" }).locator(".sessionItemNavBtn").click();
    await expect(page).toHaveURL(/sessionId=mock-current/);
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect.poll(() => page.evaluate(() => ({ artifact: history.state.piWebArtifactView, workspace: history.state.piWebWorkspaceView }))).toEqual({ artifact: undefined, workspace: undefined });

    await page.goBack();
    await expect(page).toHaveURL(/sessionId=mock-older/);
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await expect.poll(() => page.evaluate(() => history.state.piWebArtifactView?.entry?.name)).toBe("older.html");
    await page.goForward();
    await expect(page).toHaveURL(/sessionId=mock-current/);
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect.poll(() => page.evaluate(() => history.state.piWebArtifactView)).toBeUndefined();
    await expect(other.locator("#statusTitle")).toHaveText("Current mock session");
    await other.close();
  });

  test("switching sessions ignores stale drawer list refreshes", async ({ page }) => {
    let releaseStaleSessionsResponse!: () => void;
    const staleSessionsResponseReleased = new Promise<void>((resolve) => {
      releaseStaleSessionsResponse = resolve;
    });
    let sessionsRequestCount = 0;

    await page.route("**/api/sessions**", async (route) => {
      if (route.request().method() !== "GET" || new URL(route.request().url()).pathname !== "/api/sessions") {
        await route.continue();
        return;
      }

      sessionsRequestCount += 1;
      if (sessionsRequestCount === 1) {
        await route.continue();
        return;
      }

      await staleSessionsResponseReleased;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sessions: [
            {
              id: "mock-current",
              name: "Current mock session",
              title: "Current mock session",
              firstMessage: "Can you add image attachments?",
              created: "2026-05-01T10:00:00.000Z",
              modified: "2026-05-07T10:00:00.000Z",
              messageCount: 2,
              isCurrent: true,
            },
            {
              id: "mock-older",
              name: "Older mock session",
              title: "Older mock session",
              firstMessage: "Review the mobile composer layout",
              created: "2026-05-01T09:00:00.000Z",
              modified: "2026-05-06T09:00:00.000Z",
              messageCount: 4,
              isCurrent: false,
            },
          ],
        }),
      });
    });

    await page.goto("/");
    await page.locator("#sessionButton").click();
    await page.getByText("Older mock session").click();
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");

    releaseStaleSessionsResponse();
    await page.waitForTimeout(100);
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  });

  test("composer controls fit without horizontal overflow", async ({ page }) => {
    await page.goto("/");
    const composer = page.locator("#promptForm");
    await expect(composer).toBeVisible();
    await expect(page.locator("#sessionButton")).toBeVisible();
    await expect(page.locator("#attachButton")).toBeVisible();
    await expect(composer).toHaveClass(/compactInactive/);
    await expect(page.locator("#prompt")).toHaveValue("");
    await expect(page.locator("#primaryButton")).toBeHidden();
    await expect(page.locator("#primaryButton")).toBeDisabled();

    await page.locator("#prompt").focus();
    await expect(page.locator("#primaryButton")).toBeVisible();

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);

    await expect.poll(async () => {
      const composerBox = await composer.boundingBox();
      const sendBox = await page.locator("#primaryButton").boundingBox();
      if (!composerBox || !sendBox) return false;
      return sendBox.x + sendBox.width <= composerBox.x + composerBox.width + 1;
    }).toBe(true);
  });

  test("composer action row is flush, 44px tall, and has rounded bottom corners", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").focus();

    const footerBox = await page.locator(".composerFooter").boundingBox();
    const textAreaBox = await page.locator("#prompt").boundingBox();
    const modelSettingsBox = await page.locator("#modelSettingsButton").boundingBox();
    const sendBox = await page.locator("#primaryButton").boundingBox();
    expect(footerBox).toBeTruthy();
    expect(textAreaBox).toBeTruthy();
    expect(modelSettingsBox).toBeTruthy();
    expect(sendBox).toBeTruthy();

    expect(footerBox!.height).toBeCloseTo(44, 1);
    expect(footerBox!.y).toBeCloseTo(textAreaBox!.y + textAreaBox!.height, 1);
    expect(modelSettingsBox!.height).toBeCloseTo(44, 1);
    expect(sendBox!.height).toBeCloseTo(44, 1);

    const modelRadius = await page.locator("#modelSettingsButton").evaluate((el) => getComputedStyle(el).borderBottomLeftRadius);
    const sendRadius = await page.locator("#primaryButton").evaluate((el) => getComputedStyle(el).borderBottomRightRadius);
    expect(modelRadius).toBe("15px");
    expect(sendRadius).toBe("15px");
  });

  test("composer focus ring is inset instead of clipped", async ({ page }) => {
    await page.goto("/");
    await page.locator("#modelSettingsButton").focus();
    const styles = await page.locator("#modelSettingsButton").evaluate((el) => getComputedStyle(el));
    expect(styles.outlineStyle).toBe("none");
    expect(styles.boxShadow).toContain("inset");
  });

  test("accent color setting previews in one row and saves explicitly", async ({ page }) => {
    await page.goto("/");

    const readAccentStyles = () => page.evaluate(() => {
      let dot = document.querySelector<HTMLElement>("#accentTestUnreadDot");
      if (!dot) {
        dot = document.createElement("span");
        dot.id = "accentTestUnreadDot";
        dot.className = "sessionUnreadDot";
        dot.style.position = "fixed";
        dot.style.left = "8px";
        dot.style.bottom = "8px";
        document.body.append(dot);
      }
      const prompt = document.querySelector<HTMLElement>("#prompt")!;
      prompt.focus();
      return {
        rootAccent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
        buttonBackground: getComputedStyle(document.querySelector<HTMLElement>("#primaryButton")!).backgroundColor,
        promptFocusBorder: getComputedStyle(prompt).borderBottomColor,
        unreadDotBackground: getComputedStyle(dot).backgroundColor,
      };
    });

    const openSettings = async () => {
      if (!await page.locator("#settingsPanel").isVisible()) {
        await page.locator("#prompt").blur();
        if (await page.locator("#sessionDrawer").isVisible()) await page.locator("#sessionCloseButton").click();
        await openSessionDrawerFooterAction(page, "Preferences");
        await expect(page.locator("#settingsPanel")).toBeVisible();
      }
      if (!await page.locator("#settingAccentMenuButton").isVisible()) await page.locator("#settingsNavAppearance").click();
    };

    const before = await readAccentStyles();
    expect(before.rootAccent).toBe("#e2b15f");
    expect(before.promptFocusBorder).toBe("rgb(226, 177, 95)");
    expect(before.unreadDotBackground).toBe("rgb(226, 177, 95)");

    await openSettings();
    await expect(page.locator("#settingAccentMenuButton")).toBeVisible();
    await expect(page.locator("#settingAccentMenuName")).toHaveText("Antique Gold");
    await expect(page.locator("#settingAccentMenuValue")).toHaveText("#e2b15f");
    await expect(page.locator("#settingAccentPopover")).toBeHidden();

    await page.locator("#settingAccentMenuButton").click();
    await expect(page.locator("#settingAccentPopover")).toBeVisible();
    await expect(page.locator("#settingAccentColorInput")).toHaveValue("#e2b15f");
    await expect(page.locator('.settingsAccentSwatch[data-accent-color="#e2b15f"]')).toHaveAttribute("aria-checked", "true");

    await page.locator('.settingsAccentSwatch[data-accent-color="#d98adf"]').click();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#d98adf");
    await expect(page.locator("#settingAccentMenuName")).toHaveText("Velvet Orchid");
    await expect(page.locator('.settingsAccentSwatch[data-accent-color="#d98adf"]')).toHaveAttribute("aria-checked", "true");
    const preview = await readAccentStyles();
    expect(preview.buttonBackground).toBe(before.buttonBackground);
    expect(preview.buttonBackground).toBe("rgb(36, 52, 46)");
    expect(preview.promptFocusBorder).toBe("rgb(217, 138, 223)");
    expect(preview.unreadDotBackground).toBe("rgb(217, 138, 223)");

    await page.locator("#settingAccentCancelButton").click();
    await expect(page.locator("#settingAccentPopover")).toBeHidden();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#e2b15f");
    await expect(page.locator("#settingAccentMenuName")).toHaveText("Antique Gold");

    await page.locator("#settingAccentMenuButton").click();
    await page.locator('.settingsAccentSwatch[data-accent-color="#d98adf"]').click();
    await page.locator("#settingAccentApplyButton").click();
    await expect(page.locator("#settingAccentPopover")).toBeHidden();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#d98adf");
    await expect(page.locator("#settingAccentMenuValue")).toHaveText("#d98adf");

    await page.reload();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#d98adf");

    await openSettings();
    await page.locator("#settingAccentMenuButton").click();
    await page.locator("#settingAccentColorInput").fill("#ff00aa");
    await page.locator("#settingAccentApplyButton").click();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#ff00aa");
    const custom = await readAccentStyles();
    expect(custom.buttonBackground).toBe(before.buttonBackground);
    expect(custom.buttonBackground).toBe(preview.buttonBackground);
    expect(custom.promptFocusBorder).toBe("rgb(255, 0, 170)");
    expect(custom.unreadDotBackground).toBe("rgb(255, 0, 170)");
  });

  test("loading animation setting defaults to fireworks and persists", async ({ page }) => {
    await page.goto("/");

    const openSettings = async () => {
      if (!await page.locator("#settingsPanel").isVisible()) {
        await page.locator("#prompt").blur();
        if (await page.locator("#sessionDrawer").isVisible()) await page.locator("#sessionCloseButton").click();
        await openSessionDrawerFooterAction(page, "Preferences");
        await expect(page.locator("#settingsPanel")).toBeVisible();
      }
      if (!await page.locator("#settingLoadingAnimationSelect").isVisible()) await page.locator("#settingsNavAppearance").click();
    };

    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.loadingAnimation)).toBe("fireworks");
    await openSettings();
    await expect(page.locator("#settingLoadingAnimationSelect")).toHaveValue("fireworks");

    await page.locator("#settingLoadingAnimationSelect").selectOption("pulse");
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.loadingAnimation)).toBe("pulse");
    const settings = await (await page.request.get("/api/settings")).json();
    expect(settings.settings.appearance.loadingAnimation).toBe("pulse");

    await page.reload();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.loadingAnimation)).toBe("pulse");
    await openSettings();
    await expect(page.locator("#settingLoadingAnimationSelect")).toHaveValue("pulse");
  });

  test("context meter shows known usage details without low-usage label", async ({ page }) => {
    await page.goto("/");

    const meter = page.locator("#contextMeter");
    await expect(meter).toBeVisible();
    await expect(meter).toHaveClass(/normal/);
    await expect(page.locator("#contextMeterLabel")).toHaveText("");

    const percent = await meter.evaluate((el) => getComputedStyle(el).getPropertyValue("--context-percent").trim());
    expect(percent).toBe("14.5%");

    await meter.click();
    const popover = page.locator("#contextMeterPopover");
    await expect(popover).toBeVisible();
    await expect(popover).toContainText("Context usage");
    await expect(popover).toContainText("19k / 128k tokens · 15%");
    await expect(popover).toContainText("Input");
    await expect(popover).toContainText("Cache read");
  });

  test("context meter unknown state is subtle and unlabeled", async ({ page }) => {
    await page.goto("/");
    await page.locator("#sessionButton").click();
    await page.locator("#sessionNewButton").click();

    const meter = page.locator("#contextMeter");
    await expect(meter).toHaveClass(/unknown/);
    await expect(page.locator("#contextMeterLabel")).toHaveText("");
    await expect(meter).toHaveCSS("height", "2px");

    await meter.click();
    await expect(page.locator("#contextMeterPopover")).toContainText("Usage will appear after the next model response.");
  });

  test("context meter sits above rounded composer without covering focus ring on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const compactMeterBox = await page.locator("#contextMeter").boundingBox();
    const compactComposerBox = await page.locator("#promptForm").boundingBox();
    expect(compactMeterBox).toBeTruthy();
    expect(compactComposerBox).toBeTruthy();
    expect(compactMeterBox!.y + compactMeterBox!.height).toBeLessThanOrEqual(compactComposerBox!.y + 1);

    await page.locator("#prompt").focus();
    const meterBox = await page.locator("#contextMeter").boundingBox();
    const composerBox = await page.locator("#promptForm").boundingBox();
    const textareaBox = await page.locator("#prompt").boundingBox();
    expect(meterBox).toBeTruthy();
    expect(composerBox).toBeTruthy();
    expect(textareaBox).toBeTruthy();

    expect(meterBox!.y + meterBox!.height).toBeLessThanOrEqual(composerBox!.y + 1);
    expect(textareaBox!.y).toBeCloseTo(composerBox!.y + 1, 2);

    const textareaRadius = await page.locator("#prompt").evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
    const trackRadius = await page.locator(".contextMeterTrack").evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
    expect(textareaRadius).toBe("15px");
    expect(trackRadius).toBe("999px");
  });

  test("model settings popover changes reasoning level explicitly", async ({ page }) => {
    await page.goto("/");

    await expect(page.locator("#modelSettingsButton")).toContainText("Mock Model");
    await expect(page.locator("#modelSettingsButton")).toHaveAttribute("title", /mock\/model/);
    await expect(page.locator("#modelSettingsThinking")).toContainText("medium");
    await expect(page.locator("#modelSettingsThinking")).not.toContainText("reasoning");

    await page.locator("#modelSettingsButton").click();
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();
    await expect(page.locator("#modelSelect")).toHaveValue("mock/model");
    await expect(page.locator("#thinkingSelect")).toHaveValue("medium");

    await page.locator("#thinkingSelect").selectOption("off");
    await expect(page.locator("#modelSettingsButton")).toHaveAttribute("data-thinking-level", "off");
    await expect(page.locator("#modelSettingsThinking")).toContainText("off");

    const state = await (await page.request.get("/api/state")).json();
    expect(state.thinkingLevel).toBe("off");
  });

  test("touchscreen taps toggle the picker once and do not swallow keyboard activation", async ({ page, context }) => {
    test.skip(!context.browser() || !page.viewportSize(), "Requires browser context");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const button = page.locator("#modelSettingsButton");
    await button.dispatchEvent("pointerdown", { pointerType: "touch", bubbles: true });
    // Pointer-enabled browsers must not handle a compatibility touchstart twice.
    await button.dispatchEvent("touchstart", { bubbles: true });
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#modelSettingsPopover")).toBeHidden();
    await page.keyboard.press("Enter");
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();
  });

  test("model selection closes the picker without activating the mobile search field", async ({ page }) => {
    const models = [
      { provider: "mock", id: "model", name: "Mock Model", reasoning: true, contextWindow: 128000, maxTokens: 4096 },
      { provider: "mock", id: "other", name: "Other Mock Model", reasoning: true, contextWindow: 128000, maxTokens: 4096 },
    ];
    let current = models[0];
    await page.route("**/api/models**", async (route) => {
      await route.fulfill({
        json: { ok: true, cwd: process.cwd(), current, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"], models },
      });
    });
    await page.route("**/api/model", async (route) => {
      const body = route.request().postDataJSON() as { provider?: string; id?: string; thinkingLevel?: string };
      current = models.find((model) => model.provider === body.provider && model.id === body.id) || current;
      await route.fulfill({
        json: { ok: true, sessionId: "mock-current", cwd: process.cwd(), model: current, thinkingLevel: body.thinkingLevel || "medium", thinkingLevels: ["off", "low", "medium", "high"] },
      });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);

    await page.locator("#modelSettingsButton").click();
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();
    await expect(page.locator("#modelSelect")).toHaveValue("mock/model");

    const search = page.getByRole("searchbox", { name: "Search models or providers" });
    await search.fill("mock other");
    await expect(page.locator(".modelPickerChoice")).toHaveCount(1);
    await page.getByRole("button", { name: "Favorite mock/other", exact: true }).click();
    await expect(page.locator(".modelPickerHeading").first()).toHaveText("★ Favorites");
    await page.locator(".modelPickerChoice").click();
    await expect(page.locator("#modelSettingsPopover")).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).not.toBe("Search models or providers");
    await expect(page.locator("#modelSelect")).toHaveValue("mock/other");
    await expect(page.locator("#modelSettingsButton")).toContainText("Other Mock Model");
    await expect(page.locator("#modelSettingsButton")).toHaveAttribute("title", /mock\/other/);
    await expect(page.locator("#modelSettingsButton")).toBeEnabled();

    await page.locator("#modelSettingsButton").click();
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();
    await search.fill("mock other");
    await page.locator(".modelPickerChoice").click();
    await expect(page.locator("#modelSettingsPopover")).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).not.toBe("Search models or providers");
    await page.reload();
    await page.locator("#modelSettingsButton").click();
    await expect(page.locator(".modelPickerChoice").first()).toContainText("mock/other");
    await expect(page.getByRole("button", { name: "Unfavorite mock/other", exact: true })).toBeVisible();
  });

  test("model picker refreshes its catalog on open and keeps search and filters", async ({ page }) => {
    const oldModel = { provider: "openai-codex", id: "gpt-6-sol", name: "Sol 6" };
    const newModel = { provider: "openai-codex", id: "gpt-6.1-sol", name: "Sol 6.1" };
    let refreshes = 0;
    await page.route("**/api/models**", route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("refresh") === "1") refreshes++;
      return route.fulfill({ json: {
        current: oldModel, models: url.searchParams.get("refresh") === "1" ? [oldModel, newModel] : [oldModel],
        thinkingLevel: "off", thinkingLevels: ["off"],
      } });
    });
    await page.goto("/");
    await page.locator("#modelSettingsButton").click();
    const search = page.getByRole("searchbox", { name: "Search models or providers" });
    await search.fill("6.1");
    await expect(page.locator(".modelPickerChoice")).toHaveCount(1);
    await expect(page.locator(".modelPickerChoice")).toContainText("gpt-6.1-sol");
    await expect(search).toHaveValue("6.1");
    expect(refreshes).toBeGreaterThan(0);
    if (page.viewportSize()!.width <= 700) {
      const filters = page.getByRole("button", { name: "Filter models", exact: true });
      await expect(filters).toHaveAttribute("aria-expanded", "false");
      await filters.click();
      await expect(filters).toHaveAttribute("aria-expanded", "true");
    }
    await page.getByRole("button", { name: "Refresh models" }).click();
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();
    await expect(search).toHaveValue("6.1");
  });

  test("model picker handles a 500-model catalog with bounded pages and full-catalog search", async ({ page }) => {
    const models = Array.from({ length: 500 }, (_, i) => ({
      provider: `provider-${Math.floor(i / 50)}`,
      id: `model-${String(i).padStart(3, "0")}`,
      name: `Model ${String(i).padStart(3, "0")}`,
    }));
    await page.route("**/api/models**", route => route.fulfill({
      json: { current: models[0], models, thinkingLevel: "off", thinkingLevels: ["off"] },
    }));
    await page.goto("/");
    await page.locator("#modelSettingsButton").click();
    const choices = page.locator(".modelPickerChoice");
    const search = page.getByRole("searchbox", { name: "Search models or providers" });
    const providers = page.getByRole("combobox", { name: "Filter by provider" });
    await expect(choices).toHaveCount(40);
    await expect(page.locator(".modelPickerPagination")).toContainText("1–40 of 500");
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page.locator(".modelPickerPagination")).toContainText("41–80 of 500");
    await expect(choices.first()).toBeFocused();
    if (page.viewportSize()!.width <= 700) {
      const filters = page.getByRole("button", { name: "Filter models", exact: true });
      await expect(filters).toHaveAttribute("aria-expanded", "false");
      await filters.click();
      await expect(filters).toHaveAttribute("aria-expanded", "true");
    }
    await providers.selectOption("provider-9");
    await expect(page.locator(".modelPickerPagination")).toContainText("1–40 of 50");
    await expect(choices.first()).toContainText("provider-9");
    await providers.selectOption("");
    await search.fill("model-499");
    await expect(choices).toHaveCount(1);
    await expect(choices).toContainText("provider-9/model-499");
    await expect(page.locator(".modelPickerPagination")).toBeHidden();
    await page.getByRole("button", { name: "Favorite provider-9/model-499", exact: true }).click();
    await search.fill("");
    await page.getByRole("button", { name: "★ Favorites only", exact: true }).click();
    await expect(choices).toHaveCount(1);
    await expect(choices).toContainText("model-499");
    await page.getByRole("button", { name: "Unfavorite provider-9/model-499", exact: true }).click();
    await expect(choices).toHaveCount(0);
    await expect(page.getByRole("button", { name: "★ Favorites only", exact: true })).toBeFocused();
    await expect(page.locator(".modelPicker [role=status]")).toContainText("No favorites yet");
  });

  test("model picker uses one unobstructed scroll owner and exposes every row and pagination", async ({ page }) => {
    const models = Array.from({ length: 81 }, (_, i) => ({ provider: "mock", id: `model-${String(i).padStart(3, "0")}`, name: `Model ${i}` }));
    await page.route("**/api/models**", route => route.fulfill({
      json: { current: models[0], models, thinkingLevel: "off", thinkingLevels: ["off"] },
    }));
    for (const viewport of [{ width: 390, height: 568 }, { width: 768, height: 1024 }, { width: 1440, height: 600 }, { width: 1440, height: 1000 }]) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await page.locator("#modelSettingsButton").click();
      const popup = page.locator("#modelSettingsPopover");
      await expect(popup).toBeVisible();
      await expect(page.locator(".modelPickerChoice")).toHaveCount(40);
      const scrollOwners = await popup.evaluate(root => [root, ...root.querySelectorAll("*")]
        .filter(el => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)
        .map(el => el.className));
      const ownerClass = viewport.width <= 700 ? 'modelPickerList' : 'modelSettingsPopover';
      expect(scrollOwners).toEqual([ownerClass]);
      const scrollOwner = page.locator(`.${ownerClass}`);
      const bounds = (await popup.boundingBox())!;
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
      // Phones scroll only the results; wider layouts scroll the popover.
      // The final row must be physically visible, not merely inside the viewport.
      await page.locator(".modelPickerChoice").first().hover();
      await page.mouse.wheel(0, 10000);
      await expect.poll(() => scrollOwner.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 2)).toBe(true);
      const last = page.locator(".modelPickerChoice").last();
      await expect(last).toBeInViewport();
      await expect.poll(() => last.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
      })).toBe(true);
      const next = page.getByRole("button", { name: "Next", exact: true });
      await expect(next).toBeInViewport();
      await next.click();
      await expect(page.locator(".modelPickerPagination")).toContainText("41–80 of 81");
      await expect(page.locator(".modelPickerChoice").first()).toBeFocused();
      await next.click();
      await expect(page.locator(".modelPickerChoice")).toHaveCount(1);
      await expect(page.locator(".modelPickerChoice")).toContainText("mock/model-080");
    }
  });

  test("desktop model picker uses a readable list without overlapping the right panel", async ({ page }) => {
    const models = ["one", "two", "three"].map(id => ({ provider: "mock", id, name: `Model ${id}` }));
    await page.route("**/api/models**", route => route.fulfill({
      json: { current: models[0], models, thinkingLevel: "off", thinkingLevels: ["off"] },
    }));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/");
    await page.locator("#modelSettingsButton").click();
    const popup = page.locator("#modelSettingsPopover");
    await expect(popup).toBeVisible();
    expect((await popup.boundingBox())!.width).toBeGreaterThan(800);
    const choices = page.locator(".modelPickerChoice");
    await expect(choices).toHaveCount(3);
    const first = (await choices.nth(0).boundingBox())!;
    const second = (await choices.nth(1).boundingBox())!;
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
    const name = (await choices.first().locator("strong").boundingBox())!;
    const detail = (await choices.first().locator("small").boundingBox())!;
    expect(detail.x).toBeGreaterThan(name.x + name.width);
    await page.keyboard.press("Escape");
    await page.locator(".actionLauncherToggle").click();
    await page.getByRole("menuitem", { name: "Session details" }).click();
    const panel = page.locator("#sessionInfoPanel");
    await expect(panel).toBeVisible();
    await page.locator("#modelSettingsButton").click();
    await expect(popup).toBeVisible();
    const bounds = (await popup.boundingBox())!;
    const panelBounds = (await panel.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(16);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(panelBounds.x - 15);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
  });

  test("model picker connects to its trigger with a view transition in both composer layouts", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    for (const draft of ["", "An active composer draft"]) {
      await page.goto("/");
      await expect(page.locator("#modelSettingsLabel")).not.toBeEmpty();
      if (draft) {
        await page.locator("#prompt").fill(draft);
        await expect(page.locator("#primaryButton")).toBeEnabled();
        await page.locator("#prompt").blur();
      }
      const button = page.locator("#modelSettingsButton");
      const origin = (await button.boundingBox())!;
      await button.evaluate(element => (element as HTMLButtonElement).click());
      await expect(page.locator("html")).toHaveAttribute("data-model-transition", "true");
      await expect(page.locator("#modelSettingsPopover")).toBeVisible();
      await expect(page.locator("html")).not.toHaveAttribute("data-model-transition");
      await page.keyboard.press("Escape");
      await expect(page.locator("html")).toHaveAttribute("data-model-transition", "true");
      await expect(page.locator("html")).not.toHaveAttribute("data-model-transition");
      await expect(page.locator("#modelSettingsPopover")).toBeHidden();
      await expect(button).toBeFocused();
      if (!draft) {
        await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
        const returned = (await button.boundingBox())!;
        expect(Math.abs(returned.x - origin.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(returned.width - origin.width)).toBeLessThanOrEqual(1);
      }
    }
  });

  test("opening the model picker preserves the composer footer widths", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(page.locator("#modelSettingsLabel")).not.toBeEmpty();
    await page.locator("#prompt").fill("Draft to keep the composer active");
    await expect(page.locator("#primaryButton")).toBeEnabled();
    await page.locator("#prompt").blur();
    const controls = page.locator(".modelControl");
    const footer = page.locator(".composerFooter");
    const before = (await controls.boundingBox())!;
    const footerBefore = (await footer.boundingBox())!;
    await page.locator("#modelSettingsButton").click();
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();
    const after = (await controls.boundingBox())!;
    const footerAfter = (await footer.boundingBox())!;
    expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(footerAfter.width - footerBefore.width)).toBeLessThanOrEqual(1);
  });

  test("model picker keeps reasoning reachable around results and long model details readable", async ({ page }) => {
    const current = {
      provider: "a-very-long-provider-name-for-an-enterprise-model-deployment",
      id: "a-very-long-model-id-with-region-and-version-information",
      name: "A descriptive model name that should remain readable without clipping",
    };
    await page.route("**/api/models**", route => route.fulfill({
      json: { current, models: [current], thinkingLevel: "off", thinkingLevels: ["off"] },
    }));
    await page.goto("/");
    await page.locator("#modelSettingsButton").click();
    const summary = page.locator(".modelSettingsCurrent");
    const picker = page.locator(".modelPicker");
    await expect(picker).toBeVisible();
    const summaryBox = (await summary.boundingBox())!;
    const pickerBox = (await picker.boundingBox())!;
    const reasoningBox = (await page.locator("#thinkingSelect").boundingBox())!;
    const phone = page.viewportSize()!.width <= 700;
    if (phone) {
      expect(summaryBox.y + summaryBox.height).toBeLessThanOrEqual(pickerBox.y);
      expect(pickerBox.y + pickerBox.height).toBeLessThanOrEqual(reasoningBox.y);
      const name = summary.locator('[data-model-summary-value="name"]');
      await expect(name).toHaveText(current.name);
      const truncation = await name.evaluate(el => {
        const style = getComputedStyle(el);
        return { whiteSpace: style.whiteSpace, overflow: style.overflow, textOverflow: style.textOverflow };
      });
      expect(truncation).toEqual({ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
    } else {
      expect(summaryBox.y + summaryBox.height).toBeLessThanOrEqual(reasoningBox.y);
      expect(reasoningBox.y + reasoningBox.height).toBeLessThanOrEqual(pickerBox.y);
    }
    await expect(page.locator('#thinkingSelect')).toBeInViewport();
    await expect(page.locator('.modelPickerChoice strong')).toHaveText(current.name);
    const summaryValues = phone ? '.modelSettingsCurrentValue:not([data-model-summary-value="name"])' : '.modelSettingsCurrentValue';
    for (const selector of [summaryValues, ".modelPickerChoice strong", ".modelPickerChoice small"]) {
      const readable = await page.locator(selector).evaluateAll(elements => elements.every(element => {
        const style = getComputedStyle(element);
        return style.whiteSpace === "normal" && element.scrollWidth <= element.clientWidth + 1;
      }));
      expect(readable).toBe(true);
    }
  });

  test("model settings popover is not clipped on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    await page.locator("#modelSettingsButton").click();
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();

    const composerOverflow = await page.locator("#promptForm").evaluate((el) => getComputedStyle(el).overflow);
    expect(composerOverflow).toBe("visible");

    const popoverBox = await page.locator("#modelSettingsPopover").boundingBox();
    expect(popoverBox).toBeTruthy();
    expect(popoverBox!.x).toBeGreaterThanOrEqual(0);
    expect(popoverBox!.y).toBeGreaterThanOrEqual(0);
    expect(popoverBox!.x + popoverBox!.width).toBeLessThanOrEqual(390);
    expect(popoverBox!.y + popoverBox!.height).toBeLessThanOrEqual(844);
  });

  test("composer expands to fullscreen editor", async ({ page }) => {
    await page.goto("/");
    const composer = page.locator("#promptForm");
    await page.locator("#prompt").focus();
    const before = await composer.boundingBox();
    expect(before).toBeTruthy();

    await composer.hover();
    await page.locator("#expandButton").click();

    await expect(composer).toHaveClass(/expanded/);
    const after = await composer.boundingBox();
    expect(after).toBeTruthy();
    expect(after!.height).toBeGreaterThan(before!.height * 2);

    await page.locator("#expandButton").click();
    await expect(composer).not.toHaveClass(/expanded/);
  });
});

test.describe("sessions drawer", () => {
  test("session rows keep title and metadata on one line", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.locator("#sessionButton").click();

    const drawer = page.locator("#sessionDrawer");
    await expect(drawer).toBeVisible();

    const drawerBox = await drawer.boundingBox();
    expect(drawerBox).toBeTruthy();
    expect(drawerBox!.width).toBeLessThanOrEqual(390);

    const items = page.locator(".sessionItem");
    await expect(items).toHaveCount(2);

    for (let i = 0; i < 2; i += 1) {
      const item = items.nth(i);
      const itemBox = await item.boundingBox();
      const titleBox = await item.locator(".sessionItemTitle").boundingBox();
      const metaBox = await item.locator(".sessionItemMeta").boundingBox();
      expect(itemBox).toBeTruthy();
      expect(titleBox).toBeTruthy();
      expect(metaBox).toBeTruthy();

      expect(itemBox!.height).toBeCloseTo(32, 1);
      expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(metaBox!.x + 1);
      expect(Math.abs((titleBox!.y + titleBox!.height / 2) - (metaBox!.y + metaBox!.height / 2))).toBeLessThanOrEqual(2);
    }

    const firstBox = await items.nth(0).boundingBox();
    const secondBox = await items.nth(1).boundingBox();
    expect(firstBox).toBeTruthy();
    expect(secondBox).toBeTruthy();
    expect(firstBox!.y + firstBox!.height).toBeLessThanOrEqual(secondBox!.y);
  });

  test("shows a spinner for a background running session", async ({ page }) => {
    await page.goto("/");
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
  });

  test("desktop session view uses the full width without side panels", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto("/");

    const appBox = await page.locator(".app").boundingBox();
    expect(appBox).toBeTruthy();
    expect(appBox!.x).toBeCloseTo(0, 1);
    expect(appBox!.width).toBeCloseTo(1600, 1);
  });

  test("desktop push mode uses the full space beside the drawer", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto("/");
    await page.locator("#sessionButton").click();

    const drawerBox = await page.locator("#sessionDrawer").boundingBox();
    const appBox = await page.locator(".app").boundingBox();
    expect(drawerBox).toBeTruthy();
    expect(appBox).toBeTruthy();
    expect(drawerBox!.x + drawerBox!.width).toBeCloseTo(appBox!.x, 1);
    expect(appBox!.x + appBox!.width).toBeCloseTo(1600, 1);
  });

  test("includes browser-remembered cwds when listing sessions", async ({ page }) => {
    const rememberedCwd = "/Users/ashwin/projects/remembered";
    await page.addInitScript((cwd) => {
      localStorage.setItem("pi-web-known-session-cwds", JSON.stringify([cwd]));
    }, rememberedCwd);

    let sessionsUrl = "";
    await page.route("**/api/sessions?**", async (route) => {
      sessionsUrl = route.request().url();
      await route.continue();
    });

    await page.goto("/");
    await page.locator("#sessionButton").click();
    await expect.poll(() => sessionsUrl).toContain("/api/sessions?");
    expect(new URL(sessionsUrl).searchParams.getAll("cwd")).toContain(rememberedCwd);
  });

  test("pinned folders stay first and folder labels disambiguate on one row", async ({ page }) => {
    const pinnedCwd = "/Users/ashwin/projects/pi";
    const projectCwd = "/Users/ashwin/projects/pi-web";
    const archiveCwd = "/Users/ashwin/archive/pi-web";
    await seedSessionUiState(page, { pinnedFolders: [pinnedCwd] });

    await page.route(/\/api\/sessions(?:\?.*)?$/, async (route) => {
      await route.fulfill({
        json: {
          ok: true,
          sessions: [
            { id: "archive", name: "Archive session", title: "Archive session", created: "2026-01-03T00:00:00.000Z", modified: "2026-01-03T00:00:00.000Z", messageCount: 1, cwd: archiveCwd, isCurrent: false, unread: false },
            { id: "project", name: "Project session", title: "Project session", created: "2026-01-02T00:00:00.000Z", modified: "2026-01-02T00:00:00.000Z", messageCount: 1, cwd: projectCwd, isCurrent: false, unread: false },
            { id: "pinned", name: "Pinned session", title: "Pinned session", created: "2026-01-01T00:00:00.000Z", modified: "2026-01-01T00:00:00.000Z", messageCount: 1, cwd: pinnedCwd, isCurrent: false, unread: false },
          ],
        },
      });
    });

    await page.goto("/");
    await page.locator("#sessionButton").click();

    const headers = page.locator(".sessionFolderHeader");
    await expect(headers).toHaveCount(3);
    await expect(headers.locator(".sessionFolderPath")).toHaveCount(0);
    await expect(headers.nth(0).locator(".sessionFolderName")).toHaveText("projects/pi");
    await expect(headers.nth(1).locator(".sessionFolderName")).toHaveText("archive/pi-web");
    await expect(headers.nth(2).locator(".sessionFolderName")).toHaveText("projects/pi-web");
    await expect(headers.nth(0).locator(".sessionFolderPinButton")).toHaveAttribute("aria-pressed", "true");

    await headers.nth(2).locator(".sessionFolderPinButton").click();
    await expect(headers.nth(0).locator(".sessionFolderName")).toHaveText("projects/pi");
    await expect(headers.nth(1).locator(".sessionFolderName")).toHaveText("projects/pi-web");
    await expect(headers.nth(2).locator(".sessionFolderName")).toHaveText("archive/pi-web");

    const uiState = await (await page.request.get("/api/session-ui-state")).json();
    expect(uiState.sessionUiState.pinnedFolders).toEqual([pinnedCwd, projectCwd]);
  });

  test("opens, lists sessions, resumes an older session, and creates new session", async ({ page }) => {
    await page.goto("/");
    await page.locator("#sessionButton").click();
    await expect(page.locator("#sessionDrawer")).toBeVisible();
    const drawer = page.locator("#sessionDrawer");
    await expect(page.locator("#sessionNewButton")).toBeVisible();
    await expect(drawer.getByText("Current mock session")).toBeVisible();
    await expect(drawer.getByText("Older mock session")).toBeVisible();

    await drawer.getByText("Older mock session").click();
    const closesAfterSwitch = await shouldCloseSessionDrawerAfterSwitch(page);
    if (closesAfterSwitch) await expect(page.locator("#sessionDrawer")).toBeHidden();
    else await expect(page.locator("#sessionDrawer")).toBeVisible();
    await expect(page.getByText("Resumed older session.")).toBeVisible();

    if (closesAfterSwitch) await page.locator("#sessionButton").click();
    await page.locator("#sessionNewButton").click();
    if (closesAfterSwitch) await expect(page.locator("#sessionDrawer")).toBeHidden();
    else await expect(page.locator("#sessionDrawer")).toBeVisible();
    const emptyState = page.locator(".emptyCwdChooser", { hasText: "Working directory" });
    await expect(emptyState).toBeVisible();
    const animation = emptyState.locator("#identityNewSessionAnimation");
    await expect(animation).toBeVisible();
    await expect.poll(() => animation.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    const cwdButton = emptyState.getByRole("button", { name: "Change working directory" });
    await expect(cwdButton.locator(".emptyCwdPath")).toHaveText(fixtureCwd);
    const trailingSpace = await cwdButton.evaluate((button) => {
      const buttonRect = button.getBoundingClientRect();
      const chevronRect = button.querySelector(".emptyControlChevron")!.getBoundingClientRect();
      return buttonRect.right - chevronRect.right;
    });
    expect(trailingSpace).toBeLessThan(16);
  });

  test("deletes a non-current session from the row actions menu", async ({ page }) => {
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto("/");
    await page.locator("#sessionButton").click();

    const drawer = page.locator("#sessionDrawer");
    const olderRow = drawer.locator(".sessionItem", { hasText: "Older mock session" });
    await expect(olderRow).toBeVisible();

    await olderRow.locator(".sessionItemActionsBtn").click();
    const menu = page.locator(".sessionActionsMenu");
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    await expect(drawer.getByText("Older mock session")).toHaveCount(0);
    await expect(drawer.getByText("Current mock session")).toBeVisible();
    await expect(page.locator(".message.system", { hasText: /Session (deleted|moved to trash)/ })).toBeVisible();
  });
});

test.describe("slash commands", () => {
  test("runs slash commands from the composer", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("/reload");
    await page.locator("#primaryButton").click();
    await expect(page.locator(".message.system", { hasText: "› /reload" })).toBeVisible();
    await expect(page.locator(".message.system", { hasText: "Reloaded pi resources" })).toBeVisible();

    await page.locator("#prompt").fill("/thinking low");
    await page.locator("#primaryButton").click();
    await expect(page.locator(".message.system", { hasText: "Thinking level set to low" })).toBeVisible();
  });

  test("sends leading-whitespace slash input as a normal prompt", async ({ page }) => {
    let promptBody: any;
    await page.route("**/api/prompt", async (route) => {
      promptBody = route.request().postDataJSON();
      await route.continue();
    });

    await page.goto("/");
    await page.locator("#prompt").fill(" /reload");
    await expect(page.locator("#slashCommands")).toBeHidden();
    await page.locator("#primaryButton").click();

    await expect.poll(() => promptBody?.message).toBe("/reload");
    await expect(page.locator(".message.user", { hasText: "/reload" })).toBeVisible();
    await expect(page.locator(".message.system", { hasText: "› /reload" })).toHaveCount(0);
    await expect(page.locator(".message.system", { hasText: "Reloaded pi resources" })).toHaveCount(0);
  });

  test("sends leading-whitespace shell escape input as a normal prompt", async ({ page }) => {
    let promptBody: any;
    await page.route("**/api/prompt", async (route) => {
      promptBody = route.request().postDataJSON();
      await route.continue();
    });

    await page.goto("/");
    await page.locator("#prompt").fill(" !echo hi");
    await page.locator("#primaryButton").click();

    await expect.poll(() => promptBody?.message).toBe("!echo hi");
    await expect(page.locator(".message.user", { hasText: "!echo hi" })).toBeVisible();
    await expect(page.locator(".message.system", { hasText: "› !echo hi" })).toHaveCount(0);
  });
});

test.describe("attachments and prompt", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(page.locator("#connectionStatus")).toBeHidden();
  });

  test("shows floating attachment micro-pills above focused and blurred composers", async ({ page }) => {
    await page.setViewportSize({ width: 411, height: 903 });
    const attachments = page.locator("#attachments");
    await expect(attachments).toHaveCSS("display", "none");

    const file = {
      name: "tiny.png",
      mimeType: "image/png",
      buffer: VALID_PNG,
    };
    await page.locator("#imageInput").setInputFiles(file);
    await page.locator("#prompt").focus();
    const chip = page.locator(".attachmentChip");
    await expect(chip).toBeVisible();
    await expect.poll(async () => {
      const pill = await attachments.boundingBox();
      const form = await page.locator("#promptForm").boundingBox();
      return Boolean(pill && form && pill.y < form.y);
    }).toBe(true);
    const pillBox = (await attachments.boundingBox())!;
    const fabBox = (await page.locator(".actionLauncherToggle").boundingBox())!;
    expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(fabBox.x);
    await expect(page.locator(".removeAttachment")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

    const composerImage = chip.locator("img");
    await composerImage.click();
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
    await expect(page.locator("#artifactBrowserPreviewOpen")).toHaveAttribute("href", /^blob:/);
    await leaveViewer(page);
    await expect(page.locator("#filesPanel")).toBeHidden();
    await expect(composerImage).toBeFocused();
    await page.goForward();
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
    await page.goBack();
    await expect(page.locator("#filesPanel")).toBeHidden();

    await page.locator("#prompt").focus();
    await page.locator("#prompt").blur();
    await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
    await expect(page.locator(".attachmentChip")).toBeVisible();
    await expect.poll(async () => {
      const pill = await attachments.boundingBox();
      const form = await page.locator("#promptForm").boundingBox();
      return Boolean(pill && form && pill.y < form.y);
    }).toBe(true);
  });

  test("supports dragging, dropping, and submitting generic attachments", async ({ page }) => {
    const dataTransfer = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["notes"], "dropped.txt", { type: "text/plain" }));
      return transfer;
    });

    await page.locator("#promptForm").dispatchEvent("dragenter", { dataTransfer });
    await expect(page.locator("#promptForm")).toHaveClass(/dragOver/);
    await page.locator("#promptForm").dispatchEvent("drop", { dataTransfer });

    await expect(page.locator(".attachmentChip")).toContainText("dropped.txt");
    await expect(page.locator("#primaryButton")).toBeEnabled();
    await page.locator("#prompt").fill("summarize this");
    await page.locator("#primaryButton").click();
    await expect(page.locator(".message.user .messageAttachmentPreview")).toHaveText("TXT");
    await expect(page.locator(".message.user .messageAttachmentCount")).toHaveText("1 attached");
  });

  test("reconciles an attachment prompt without briefly duplicating its server-enriched message", async ({ page }) => {
    const file = {
      name: "tiny.png",
      mimeType: "image/png",
      buffer: VALID_PNG,
    };
    await page.locator("#imageInput").setInputFiles(file);
    await page.locator("#prompt").fill("slow image correlation");
    await page.locator("#primaryButton").click();

    await expect(page.locator("#stopButton")).toBeVisible();
    await expect(page.locator(".message.user", { hasText: "slow image correlation" })).toHaveCount(1);
    await expect(page.locator(".message.user .messageAttachmentImage")).toHaveCount(1);
    await expect(page.locator(".message.user .messageAttachmentCount")).toHaveText("1 attached");
    await expect(page.locator("#messages")).not.toContainText("pi-web-attachments-v1");
    await expect(page.locator("#stopButton")).toBeHidden({ timeout: 5000 });
    await expect(page.locator(".message.user", { hasText: "slow image correlation" })).toHaveCount(1);
  });

  test("restores uploaded attachment drafts after the page is reloaded", async ({ page }) => {
    const file = {
      name: "android-picker.png",
      mimeType: "image/png",
      buffer: VALID_PNG,
    };
    await page.locator("#imageInput").setInputFiles(file);
    await expect(page.locator(".attachmentChip")).toContainText("android-picker.png");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("pi-web-session-drafts-v1"))).toContain("android-picker.png");

    await page.reload();

    await expect(page.locator(".attachmentChip")).toContainText("android-picker.png");
    await expect(page.locator("#primaryButton")).toBeEnabled();
  });

  test("keeps a copyable attachment lifecycle report across reloads", async ({ page }) => {
    await page.locator("#imageInput").setInputFiles({ name: "debug.png", mimeType: "image/png", buffer: VALID_PNG });
    await expect(page.locator(".attachmentChip")).toContainText("debug.png");
    await page.reload();
    await openSessionDrawerFooterAction(page, "System");
    await page.locator('[data-status-item="diagnostics"] > summary').click();
    await page.locator("#openDebugDiagnosticsButton").click();

    const report = page.locator(".debugDiagnostics textarea");
    await expect(report).toHaveValue(/attachment-picker-change/);
    await expect(report).toHaveValue(/attachment-upload-complete/);
    await expect(report).toHaveValue(/page-hide/);
    await expect(report).toHaveValue(/composer-draft-restored/);
  });

  test("supports attachment-only prompts and attachment removal", async ({ page }) => {
    const file = {
      name: "tiny.png",
      mimeType: "image/png",
      buffer: VALID_PNG,
    };
    await page.locator("#imageInput").setInputFiles(file);
    await page.locator("#prompt").focus();
    await expect(page.locator(".attachmentChip")).toBeVisible();
    await expect(page.locator("#primaryButton")).toBeEnabled();

    await page.locator(".removeAttachment").click();
    await expect(page.locator(".attachmentChip")).toHaveCount(0);
    await expect(page.locator("#primaryButton")).toBeDisabled();

    await page.locator("#imageInput").setInputFiles(file);
    await page.locator("#prompt").focus();
    await expect(page.locator(".attachmentChip")).toBeVisible();
    await page.locator("#primaryButton").click();
    await expect(page.locator(".message.user .messageAttachmentImage")).toBeVisible();
    await expect(page.locator(".message.user .messageAttachmentCount")).toHaveText("1 attached");
    await page.locator(".message.user .messageAttachmentImage").click();
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
    await leaveViewer(page);
    await expect(page.getByText("Mock response.").first()).toBeVisible();
  });
});

test.describe("tool cards", () => {
  test("renders tool results as tool cards instead of tool bubbles", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("use tool");
    await page.locator("#primaryButton").click();

    const card = page.locator(".toolCard.toolCard--success").last();
    await expect(card).toBeVisible();
    await expect(card.locator(".toolCardName")).toHaveText("read");
    await expect(card.locator(".toolCardSubtitle")).toHaveText("/some/file");
    await expect(card.locator(".toolCardBody")).toContainText("file contents here");
    await expect(page.locator(".toolCard--running")).toHaveCount(0);
    await expect(page.locator(".message.tool")).toHaveCount(0);
  });

  test("restores pending tool calls after refresh", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("pending tool refresh");
    await page.locator("#primaryButton").click();

    const liveCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
    await expect(liveCard).toBeVisible();
    await expect(liveCard.locator(".toolCardSubtitle")).toHaveText("/some/file");

    await page.reload();

    const restoredCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
    await expect(restoredCard).toBeVisible();
    await expect(restoredCard.locator(".toolCardSubtitle")).toHaveText("/some/file");
    await expect(page.locator(".message.tool")).toHaveCount(0);
  });

  test("adds elapsed time when a running tool timestamp arrives after the card", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Timer regression is covered once on desktop.");

    await page.goto("/");
    await page.locator("#prompt").fill("late tool timestamp");
    await page.locator("#primaryButton").click();

    const liveCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
    await expect(liveCard).toBeVisible();
    await expect(liveCard.locator(".toolCardProgress")).toContainText(/running [1-9]s|running \d+m/, { timeout: 3000 });
    await expect(page.locator(".toolCard--running")).toHaveCount(0, { timeout: 6000 });
  });

  test("keeps running elapsed timers when returning to a running session", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Timer regression is covered once on desktop.");

    await page.goto("/");
    await page.locator("#prompt").fill("progress demo");
    await page.locator("#primaryButton").click();

    const liveCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
    await expect(liveCard).toBeVisible();

    await page.waitForTimeout(2200);
    await expect(liveCard.locator(".toolCardProgress")).toContainText(/running [2-9]s|running \d+m/);

    await page.reload();
    const reloadedCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
    await expect(reloadedCard).toBeVisible();
    await expect(reloadedCard.locator(".toolCardProgress")).toContainText(/running [2-9]s|running \d+m/);

    await page.goto("/?sessionId=mock-older");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");

    await page.goto("/?sessionId=mock-current");
    const restoredCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
    await expect(restoredCard).toBeVisible();
    await expect(restoredCard.locator(".toolCardProgress")).toContainText(/running [2-9]s|running \d+m/);
  });

  test("keeps quiet activity elapsed when returning to a running session", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Timer regression is covered once on desktop.");

    const quietPattern = /no updates (3[0-9]|4[0-9]|5[0-9])s|no updates \d+m/;

    await page.goto("/");
    await page.locator("#prompt").fill("quiet runtime");
    await page.locator("#primaryButton").click();

    await expect(page.locator("#runtimeStatus")).toContainText(quietPattern);

    await page.reload();
    await expect(page.locator("#runtimeStatus")).toContainText(quietPattern);

    await page.goto("/?sessionId=mock-older");
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");

    await page.goto("/?sessionId=mock-current");
    await expect(page.locator("#runtimeStatus")).toContainText(quietPattern);

    await page.locator("#stopButton").click();
    await expect(page.locator("#runtimeStatus")).toBeHidden();
  });

  test("compact density keeps tool calls to one row until expanded", async ({ page }) => {
    const settingsLoaded = page.waitForResponse((response) => response.url().includes("/api/settings") && response.ok());
    await page.goto("/");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await settingsLoaded;
    await page.evaluate(() => { document.documentElement.dataset.density = "compact"; });
    await page.locator("#prompt").fill("use tool");
    await page.locator("#primaryButton").click();
    await expect(page.locator(".message.assistant", { hasText: "Let me check that for you." }).last()).toBeVisible();
    await expect(page.locator(".message.assistant", { hasText: "Done reading." }).last()).toBeVisible();

    const card = page.locator(".toolCard.toolCard--success").last();
    await expect(card).toBeVisible();
    await expect(card).toHaveClass(/toolCard--compactCollapsed/);
    await expect(card.locator(".toolCardExpandToggle")).toHaveAttribute("aria-expanded", "false");
    await expect(card.locator(".toolCardBody")).toBeHidden();

    const collapsedHeight = await card.evaluate((el) => el.getBoundingClientRect().height);
    expect(collapsedHeight).toBeLessThanOrEqual(32);

    await card.locator(".toolCardExpandToggle").click();
    await expect(card).not.toHaveClass(/toolCard--compactCollapsed/);
    await expect(card.locator(".toolCardBody")).toBeVisible();
    await expect(card.locator(".toolCardArgKey")).toContainText("path");
    await expect(card.locator(".toolCardArgValue")).toContainText("/some/file");
    await expect(card.locator(".toolCardExpandToggle")).toHaveAttribute("aria-expanded", "true");

    const expandedHeight = await card.evaluate((el) => el.getBoundingClientRect().height);
    expect(expandedHeight).toBeGreaterThan(collapsedHeight);
  });

  test("renders edit tool calls as a responsive intraline diff with an icon layout toggle", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("edit diff");
    await page.locator("#primaryButton").click();

    const card = page.locator(".toolCard.toolCard--success", { hasText: "edit" }).last();
    await expect(card).toBeVisible();
    await expect(card.locator(".toolCardName")).toHaveText("edit");
    await expect(card.locator(".toolCardSubtitle")).toHaveText("/some/file.ts");
    const startsStacked = (page.viewportSize()?.width || 0) <= 700;
    await expect(card.locator(".diffContainer")).toHaveClass(startsStacked ? /diffContainer--stacked/ : /diffContainer--sideBySide/);
    await expect(card.locator(".diffLayoutToggle")).toHaveAttribute("aria-label", startsStacked ? "Switch to side-by-side diff view" : "Switch to top/bottom diff view");
    await expect(card.locator(".diffLayoutToggle svg")).toHaveCount(1);
    await expect(card.locator(".diffLine--changed")).toHaveCount(2);
    await expect(card.locator(".diffWord--del", { hasText: "41" })).toBeVisible();
    await expect(card.locator(".diffWord--add", { hasText: "42" })).toBeVisible();
    await expect(card.locator(".diffWord--del", { hasText: "log" })).toBeVisible();
    await expect(card.locator(".diffWord--add", { hasText: "info" })).toBeVisible();
    await expect(card.locator(".toolCardBody")).toHaveCount(0);

    await card.locator(".diffLayoutToggle").click();
    await expect(card.locator(".diffContainer")).toHaveClass(startsStacked ? /diffContainer--sideBySide/ : /diffContainer--stacked/);
    await expect(card.locator(".diffLayoutToggle")).toHaveAttribute("aria-label", startsStacked ? "Switch to top/bottom diff view" : "Switch to side-by-side diff view");
  });

  test("renders edit diffs for flat oldText/newText args", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("flat edit");
    await page.locator("#primaryButton").click();

    const card = page.locator(".toolCard.toolCard--success", { hasText: "edit" }).last();
    await expect(card).toBeVisible();
    await expect(card.locator(".toolCardName")).toHaveText("edit");
    await expect(card.locator(".toolCardSubtitle")).toHaveText("/some/file.ts");
    await expect(card.locator(".diffContainer")).toBeVisible();
    await expect(card.locator(".diffLine--changed")).toHaveCount(2);
    await expect(card.locator(".diffWord--del", { hasText: "41" })).toBeVisible();
    await expect(card.locator(".diffWord--add", { hasText: "42" })).toBeVisible();
    await expect(card.locator(".toolCardBody")).toHaveCount(0);
  });

  test("does not crash when edit tool args omit oldText or newText", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto("/");
    await page.locator("#prompt").fill("malformed edit");
    await page.locator("#primaryButton").click();

    const card = page.locator(".toolCard.toolCard--success", { hasText: "edit" }).last();
    await expect(card).toBeVisible();
    await expect(card.locator(".diffContainer")).toBeVisible();
    expect(errors).not.toContain("Cannot read properties of undefined (reading 'split')");
  });
});

test.describe("assistant markdown rendering", () => {
  test("renders normal assistant responses as markdown", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("please return markdown");
    await page.locator("#primaryButton").click();

    const latestAssistant = page.locator(".message.assistant", { hasText: "Here is" }).last();
    await expect(latestAssistant.locator(".markdownBody strong")).toHaveText("bold");
    await expect(latestAssistant.locator(".markdownBody li")).toHaveText(["one", "two"]);
    await expect(latestAssistant.locator(".markdownBody pre code")).toContainText("const answer = 42;");
    await expect(latestAssistant.locator(".body")).not.toContainText("**bold**");
  });

  test("renders sandboxed interactive HTML previews with sizing and a source toggle", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("please return html preview");
    await page.locator("#primaryButton").click();

    const assistant = page.locator(".message.assistant", { hasText: "Interactive result" }).last();
    const preview = assistant.locator(".htmlPreview");
    const frame = preview.locator("iframe");
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(frame.contentFrame().locator("#ran")).toHaveText("script ran");
    await expect.poll(() => preview.evaluate((element) => element.getBoundingClientRect().width)).toBeLessThan(300);
    await expect(preview).toHaveClass(/htmlPreview--compact/);

    const initialHeight = await frame.evaluate((element) => element.getBoundingClientRect().height);
    await frame.contentFrame().getByRole("button", { name: "Toggle" }).click();
    await expect.poll(() => frame.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(initialHeight + 100);
    await expect(preview).not.toHaveClass(/htmlPreview--compact/);

    await preview.getByRole("button", { name: "Show HTML source" }).click();
    await expect(preview.locator("pre code.language-html")).toBeVisible();
    await preview.getByRole("button", { name: "Show interactive preview" }).click();
    await expect(frame).toBeVisible();
  });

  test("keeps full-width and bare-text HTML previews from collapsing", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("please return stable html preview");
    await page.locator("#primaryButton").click();

    const assistant = page.locator(".message.assistant", { hasText: "Stable previews" }).last();
    const previews = assistant.locator(".htmlPreview");
    await expect(previews).toHaveCount(2);
    await expect(previews.nth(0).locator("iframe").contentFrame().getByText("Full-width preview")).toBeVisible();
    await expect(previews.nth(1).locator("iframe").contentFrame().getByText("Bare preview text")).toBeVisible();

    const width = (index: number) => previews.nth(index).evaluate((element) => element.getBoundingClientRect().width);
    const initialFullWidth = await width(0);
    const initialBareWidth = await width(1);
    expect(initialFullWidth).toBeGreaterThan(250);
    expect(initialBareWidth).toBeGreaterThan(100);

    await page.waitForTimeout(3_000);
    expect(await width(0)).toBeGreaterThanOrEqual(initialFullWidth - 2);
    expect(await width(1)).toBeGreaterThanOrEqual(initialBareWidth - 2);
  });

  test("renders Mermaid code fences as diagrams", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("please return mermaid");
    await page.locator("#primaryButton").click();

    const latestAssistant = page.locator(".message.assistant", { hasText: "Here is a Mermaid diagram" }).last();
    const diagram = latestAssistant.locator(".mermaidDiagram > svg");
    await expect(diagram).toBeVisible({ timeout: 10_000 });
    await expect(latestAssistant.locator("pre > code.language-mermaid")).toHaveCount(0);
    await expect(latestAssistant.getByRole("button", { name: "Open diagram viewer" })).toBeVisible();

    const labelColor = async (text: string) => diagram.locator("g.node", { hasText: text }).locator(".label").evaluate((label) => {
      const content = label.querySelector("text, p");
      if (!content) throw new Error("Mermaid node has no label content");
      const style = getComputedStyle(content);
      return content instanceof SVGElement ? style.fill : style.color;
    });
    expect(await labelColor("Default dark node")).toBe("rgb(242, 242, 242)");
    expect(await labelColor("Pastel node")).toBe("rgb(17, 24, 39)");
  });

  test("shows Mermaid rendering errors alongside the source", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("please return invalid mermaid");
    await page.locator("#primaryButton").click();

    const latestAssistant = page.locator(".message.assistant", { hasText: "Here is an invalid Mermaid diagram" }).last();
    const diagram = latestAssistant.locator(".mermaidDiagram--error");
    await expect(diagram).toBeVisible({ timeout: 10_000 });
    await expect(diagram.getByRole("alert")).toContainText("Diagram couldn't be rendered:");
    await expect(diagram.locator("pre > code.language-mermaid")).toContainText("A -->");
    await expect(diagram.locator(":scope > svg")).toHaveCount(0);
  });

  test("opens and operates the full-screen Mermaid viewer", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("please return mermaid");
    await page.locator("#primaryButton").click();

    const latestAssistant = page.locator(".message.assistant", { hasText: "Here is a Mermaid diagram" }).last();
    const trigger = latestAssistant.getByRole("button", { name: "Open diagram viewer" });
    await expect(trigger).toBeVisible({ timeout: 10_000 });
    await trigger.click();

    const viewer = page.getByRole("dialog", { name: "Diagram viewer" });
    const canvas = viewer.locator(".diagramViewerCanvas");
    const layer = viewer.locator(".diagramViewerLayer");
    const zoom = viewer.locator(".diagramViewerZoom");
    await expect(viewer).toBeVisible();
    await expect(latestAssistant.locator(".mermaidDiagram > svg")).toHaveCount(0);
    await expect(layer.locator(":scope > svg")).toHaveCount(1);
    await expect(zoom).toHaveText("100%");

    const viewerBox = await viewer.boundingBox();
    expect(viewerBox?.width).toBe(page.viewportSize()?.width);
    expect(viewerBox?.height).toBe(page.viewportSize()?.height);

    await viewer.getByRole("button", { name: "Zoom in" }).click();
    await expect(zoom).toHaveText("125%");
    await viewer.getByRole("button", { name: "Zoom out" }).click();
    await expect(zoom).toHaveText("100%");

    const canvasBox = await canvas.boundingBox();
    if (!canvasBox) throw new Error("Diagram canvas has no bounds");
    await canvas.dispatchEvent("wheel", {
      deltaY: -120,
      clientX: canvasBox.x + canvasBox.width / 2,
      clientY: canvasBox.y + canvasBox.height / 2,
    });
    await expect(zoom).not.toHaveText("100%");
    await viewer.getByRole("button", { name: "Fit diagram" }).click();
    await expect(zoom).toHaveText("100%");
    await viewer.getByRole("button", { name: "Zoom in" }).click();
    await viewer.getByRole("button", { name: "Zoom in" }).click();

    const transformBeforePan = await layer.evaluate((element) => getComputedStyle(element).transform);
    await canvas.dispatchEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 200, clientY: 200 });
    await canvas.dispatchEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientX: 230, clientY: 220 });
    await canvas.dispatchEvent("pointerup", { pointerId: 1, pointerType: "mouse", clientX: 230, clientY: 220 });
    await expect.poll(() => layer.evaluate((element) => getComputedStyle(element).transform)).not.toBe(transformBeforePan);

    await canvas.dispatchEvent("pointerdown", { pointerId: 11, pointerType: "touch", clientX: 200, clientY: 300 });
    await canvas.dispatchEvent("pointerdown", { pointerId: 12, pointerType: "touch", clientX: 300, clientY: 300 });
    await canvas.dispatchEvent("pointermove", { pointerId: 12, pointerType: "touch", clientX: 400, clientY: 300 });
    await canvas.dispatchEvent("pointerup", { pointerId: 11, pointerType: "touch", clientX: 200, clientY: 300 });
    await canvas.dispatchEvent("pointerup", { pointerId: 12, pointerType: "touch", clientX: 400, clientY: 300 });
    await expect(zoom).not.toHaveText("100%");

    await page.keyboard.press("0");
    await expect(zoom).toHaveText("100%");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(latestAssistant.locator(".mermaidDiagram > svg")).toHaveCount(1);
    await expect(trigger).toBeFocused();
  });

  test("renders the latest long assistant message expanded and preserves manual collapse", async ({ page }) => {
    await page.goto("/");
    const longMessage = page.locator(".message.assistant.collapsible").first();
    await expect(longMessage).toBeVisible();
    await expect(longMessage).not.toHaveClass(/collapsed/);

    const toggle = longMessage.locator(".messageToggle");
    await expect(toggle).toHaveText("Show less");
    let toggleStyles = await toggle.evaluate((el) => getComputedStyle(el));
    expect(toggleStyles.borderTopStyle).toBe("none");
    await toggle.hover();
    toggleStyles = await toggle.evaluate((el) => getComputedStyle(el));
    expect(toggleStyles.borderTopStyle).toBe("none");

    await expect(longMessage.locator(".body.markdownBody")).toHaveAttribute("data-markdown-rendered", "true");
    await expect(longMessage.locator(".markdownBody h2").first()).toHaveText("Image attachment support");
    await expect(longMessage.locator(".markdownBody strong").first()).toHaveText("enabled");
    await expect(longMessage.locator(".body")).not.toContainText("**enabled**");

    await toggle.evaluate((el: HTMLButtonElement) => el.click());
    await expect(longMessage).toHaveClass(/collapsed/);
    await expect(toggle).toHaveText("Show more");

    await toggle.evaluate((el: HTMLButtonElement) => el.click());
    await expect(longMessage).not.toHaveClass(/collapsed/);
    await expect(toggle).toHaveText("Show less");
    await expect(longMessage.locator(".markdownBody pre code").first()).toContainText("const enabled = true;");
  });
});

test.describe("code block copy button", () => {
  test("copy button appears on hover and switches to check icon on click", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("please return markdown");
    await page.locator("#primaryButton").click();

    const pre = page.locator(".message.assistant .markdownBody pre").last();
    await expect(pre).toBeVisible();

    const copyBtn = pre.locator(".copyCode");

    // move mouse away so no hover state bleeds in
    await page.mouse.move(0, 0);
    await expect(copyBtn).toBeHidden();

    await pre.hover();
    await copyBtn.evaluate((el) => (el as HTMLElement).focus());
    await expect(copyBtn).toBeVisible();

    // before click: copy state
    await expect(copyBtn).toHaveAttribute("data-icon", "copy");

    await copyBtn.click();

    // after click: check state
    await expect(copyBtn).toHaveAttribute("data-icon", "check");
  });

  test("copy button reverts to copy icon after timeout", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("please return markdown");
    await page.locator("#primaryButton").click();

    const pre = page.locator(".message.assistant .markdownBody pre").last();
    await pre.hover();
    const copyBtn = pre.locator(".copyCode");
    await copyBtn.evaluate((el) => (el as HTMLElement).focus());
    // This test exercises the timer, not hover visibility (covered above). On
    // touch projects Playwright may clear synthetic hover before the click.
    await copyBtn.click({ force: true });
    await expect(copyBtn).toHaveAttribute("data-icon", "check");

    await page.waitForTimeout(2000);
    await expect(pre.locator(".copyCode")).toHaveAttribute("data-icon", "copy");
  });
});

// Minimal valid 1x1 transparent PNG
const VALID_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test.describe("context compaction", () => {
  test("shows context meter compaction progress and handles cancellation", async ({ page }) => {
    let abortRequested = false;
    await page.route("**/api/compaction/abort", async (route) => {
      abortRequested = true;
      await route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ ok: true, sessionId: "mock-current" }) });
    });
    await page.addInitScript(() => {
      const fakeSockets: any[] = [];
      (window as any).__piWebSockets = fakeSockets;
      class FakeWebSocket extends EventTarget {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSING = 2;
        static readonly CLOSED = 3;
        readyState = FakeWebSocket.OPEN;
        onopen: ((event: Event) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onclose: ((event: Event) => void) | null = null;
        constructor() {
          super();
          fakeSockets.push(this);
          queueMicrotask(() => {
            const event = new Event("open");
            this.dispatchEvent(event);
            this.onopen?.(event);
          });
        }
        send() {}
        close() {
          this.readyState = FakeWebSocket.CLOSED;
          const event = new Event("close");
          this.dispatchEvent(event);
          this.onclose?.(event);
        }
        emit(value: unknown) {
          const event = new MessageEvent("message", { data: JSON.stringify(value) });
          this.dispatchEvent(event);
          this.onmessage?.(event);
        }
      }
      (window as any).WebSocket = FakeWebSocket as any;
    });

    await page.goto("/");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await page.evaluate(() => (window as any).__piWebSockets.at(-1).emit({ type: "agent_event", event: { type: "compaction_start", reason: "manual" } }));

    await expect(page.locator("#contextMeter")).toHaveClass(/compacting/);
    await expect(page.locator("#contextMeterLabel")).toHaveText("compacting");
    await expect(page.locator(".message.system.compaction")).toHaveCount(0);

    expect(abortRequested).toBe(false);
    await page.evaluate(() => (window as any).__piWebSockets.at(-1).emit({ type: "agent_event", event: { type: "compaction_end", reason: "manual", aborted: true } }));
    const compaction = page.locator(".message.system.compaction").last();
    await expect(compaction).toContainText("Compaction cancelled.");
    await expect(page.locator("#contextMeter")).not.toHaveClass(/compacting/);
  });

  test("renders completed compaction summaries", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await page.locator("#prompt").fill("compact context");
    await page.locator("#primaryButton").click();

    const compaction = page.locator(".message.system.compaction").last();
    await expect(compaction).toContainText("Context compacted from 12,345 tokens.");
    await expect(compaction).toContainText("Mock compacted context summary.");
  });
});

test.describe("image rendering", () => {
  test.beforeAll(async () => {
    const artifactDir = join(process.cwd(), ".pi", "web", "artifacts");
    await mkdir(artifactDir, { recursive: true });
    await writeFile(join(artifactDir, "e2e-test.png"), VALID_PNG);
    await ensureMarkdownPreviewArtifact();
    await writeFile(join(artifactDir, "long-report.md"), `# Long artifact report\n\n${Array.from({ length: 80 }, (_, index) => `## Section ${index + 1}\n\nLong artifact content stays in the conversation scrollbar.`).join("\n\n")}\n`);
    await ensurePreviewArtifact();
    await writeFile(join(artifactDir, "e2e-video-artifact.webm"), Buffer.from([]));
    await writeFile(join(artifactDir, "e2e-audio-artifact.mp3"), Buffer.from("MP3"));
    await writeFile(join(artifactDir, "e2e-toolpath.gcode"), "G1 X0 Y0\nG1 X10 Y10 E1\n");
    await writeFile(join(artifactDir, "preview-brief.pdf"), "%PDF-1.1\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n");
  });

  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(page.locator("#connectionStatus")).toBeHidden();
  });

  test("renders markdown artifact links inline", async ({ page }) => {
    const artifactRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/session-artifacts/mock-current/report.md")) artifactRequests.push(request.url());
    });
    await page.locator("#prompt").fill("show markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const preview = page.locator(".artifactPreview--markdown").last();
    await expect(preview.locator(".artifactPreviewTitle")).toHaveText("Artifact report");
    await expect(preview.locator(".artifactPreviewContent h1")).toHaveText("Artifact report");
    await expect(preview.locator(".artifactPreviewContent strong")).toHaveText("markdown");
    await expect(preview.locator(".artifactPreviewContent pre code")).toContainText("const preview = true;");
    await expect(page.locator(".artifactPreview--markdown")).toHaveCount(1);
    await expect(page.locator('p > a[href="/api/session-artifacts/mock-current/report.md"]')).toHaveCount(1);
    await expect(preview.locator('.artifactPreviewContent a[href="/api/artifacts/report.md"]')).toHaveText("Self reference");
    await expect.poll(() => artifactRequests.length).toBeGreaterThan(0);
  });

  test("standalone markdown previews retain artifact session provenance", async ({ page }) => {
    const requested: string[] = [];
    await page.route(/\/api\/session-artifacts\/producer-session\/nested\/report%20one\.md\?download=1$/, async (route) => {
      requested.push(route.request().url());
      await route.fulfill({
        contentType: "text/markdown",
        body: [
          "# Scoped report",
          "![Nested image](/api/artifacts/nested/image%20one.png)",
          "![Already scoped](/api/session-artifacts/producer-session/nested/already%20scoped.png)",
          "![External](https://cdn.example/api/artifacts/external.png)",
        ].join("\n\n"),
      });
    });
    await page.route(/\/api\/session-artifacts\/producer-session\/nested\/image%20one\.png$/, async (route) => {
      requested.push(route.request().url());
      await route.fulfill({ contentType: "image/png", body: VALID_PNG });
    });
    await page.route(/\/api\/session-artifacts\/producer-session\/nested\/already%20scoped\.png$/, async (route) => {
      requested.push(route.request().url());
      await route.fulfill({ contentType: "image/png", body: VALID_PNG });
    });
    await page.route("https://cdn.example/api/artifacts/external.png", async (route) => {
      requested.push(route.request().url());
      await route.fulfill({ contentType: "image/png", body: VALID_PNG });
    });

    const scoped = "/api/session-artifacts/producer-session/nested/report%20one.md?download=1";
    await page.goto(`/artifact-preview.html?src=${encodeURIComponent(scoped)}`);
    await expect(page.locator("#artifactPreviewBody h1")).toHaveText("Scoped report");
    await expect(page.locator("#artifactPreviewRaw")).toHaveAttribute("href", scoped);
    const images = page.locator("#artifactPreviewBody img");
    await expect(images.nth(0)).toHaveAttribute(
      "src",
      "/api/session-artifacts/producer-session/nested/image%20one.png",
    );
    await expect(images.nth(1)).toHaveAttribute(
      "src",
      "/api/session-artifacts/producer-session/nested/already%20scoped.png",
    );
    await expect(images.nth(2)).toHaveAttribute("src", "https://cdn.example/api/artifacts/external.png");
    await expect.poll(() => requested.length).toBe(4);

    const queried = "/api/artifacts/nested/report%20one.md?sessionId=query-producer";
    const normalized = "/api/session-artifacts/query-producer/nested/report%20one.md";
    await page.route(/\/api\/session-artifacts\/query-producer\/nested\/report%20one\.md$/, (route) => {
      requested.push(route.request().url());
      return route.fulfill({ contentType: "text/markdown", body: "# Query-scoped report" });
    });
    await page.goto(`/artifact-preview.html?src=${encodeURIComponent(queried)}`);
    await expect(page.locator("#artifactPreviewBody h1")).toHaveText("Query-scoped report");
    await expect(page.locator("#artifactPreviewRaw")).toHaveAttribute("href", normalized);
  });

  test("renders html-preview fences inside inline markdown artifact cards", async ({ page }) => {
    await page.route("**/api/session-artifacts/mock-current/report.md", (route) => route.fulfill({
      contentType: "text/markdown",
      body: '# Preview reproduction\n\n```html-preview\n<div id="repro">Interactive artifact</div>\n```\n',
    }));
    await page.locator("#prompt").fill("show markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    const content = page.locator(".artifactPreview--markdown").last().locator(".artifactPreviewContent");
    await expect(content.locator("h1")).toHaveText("Preview reproduction");
    await expect(content.locator("iframe.htmlPreviewFrame")).toHaveCount(1);
    await expect(content.frameLocator("iframe.htmlPreviewFrame").locator("#repro")).toHaveText("Interactive artifact");
  });

  test("expands long artifacts in the chat flow without trapping the wheel", async ({ page }) => {
    await page.locator("#prompt").fill("show long markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const messages = page.locator("#messages");
    const preview = page.locator(".artifactPreview--markdown").last();
    const content = preview.locator(".artifactPreviewContent");
    const expand = preview.locator(".artifactPreviewExpand");
    await expect(content.locator("h1")).toHaveText("Long artifact report");
    await expect(expand).toBeVisible();
    await expect(expand).toHaveText("⌄ Show more");

    await messages.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const chatScrollBefore = await messages.evaluate((element) => element.scrollTop);
    await content.hover({ force: true });
    await page.mouse.wheel(0, -240);
    await expect.poll(() => messages.evaluate((element) => element.scrollTop)).toBeLessThan(chatScrollBefore);
    expect(await content.evaluate((element) => element.scrollTop)).toBe(0);

    await expand.click();
    await expect(preview).toHaveClass(/artifactPreview--expanded/);
    await expect(expand).toHaveText("⌃ Show less");
    const expandedSize = await content.evaluate((element) => ({ clientHeight: element.clientHeight, scrollHeight: element.scrollHeight }));
    expect(expandedSize.clientHeight).toBeGreaterThan(0);
    expect(Math.abs(expandedSize.scrollHeight - expandedSize.clientHeight)).toBeLessThanOrEqual(1);

    const header = preview.locator(".artifactPreviewHeader");
    await header.evaluate((element) => element.scrollIntoView({ block: "start" }));
    const pinnedGeometry = await header.evaluate((element) => {
      const messages = document.querySelector<HTMLElement>("#messages")!;
      return { headerTop: element.getBoundingClientRect().top, scrollportTop: messages.getBoundingClientRect().top + messages.clientTop };
    });
    expect(Math.abs(pinnedGeometry.headerTop - pinnedGeometry.scrollportTop)).toBeLessThanOrEqual(1);

    await expand.click();
    await expect(preview).not.toHaveClass(/artifactPreview--expanded/);
    await expect(expand).toHaveText("⌄ Show more");
  });

  test("shows the artifact title as a caption above a frame that holds only the content", async ({ page }) => {
    await page.locator("#prompt").fill("show markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const preview = page.locator(".artifactPreview--markdown").last();
    const header = preview.locator(".artifactPreviewHeader");
    await expect(preview.locator(".artifactPreviewContent h1")).toHaveText("Artifact report");
    await expect(preview.locator(".artifactPreviewTitle")).toHaveText("Artifact report");

    // No title bar: nothing is painted behind the caption and no line closes it off.
    const chrome = await header.evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, image: style.backgroundImage, line: style.borderBottomWidth };
    });
    expect(chrome).toEqual({ background: "rgba(0, 0, 0, 0)", image: "none", line: "0px" });

    // The frame starts where the caption ends.
    const geometry = await preview.evaluate((card) => {
      const cardRect = card.getBoundingClientRect();
      const headerRect = card.querySelector(".artifactPreviewHeader")!.getBoundingClientRect();
      const frame = getComputedStyle(card, "::after");
      return { frameTop: cardRect.top + parseFloat(frame.top), headerBottom: headerRect.bottom, frameLine: frame.borderTopWidth };
    });
    expect(Math.abs(geometry.frameTop - geometry.headerBottom)).toBeLessThanOrEqual(1);
    expect(geometry.frameLine).toBe("1px");

    // The caption already names the artifact, so a paragraph holding only its link is not shown twice.
    const lonelyLink = page.locator(".message.assistant").last().locator('p > a[href="/api/session-artifacts/mock-current/report.md"]');
    await expect(lonelyLink).toHaveCount(1);
    await expect(lonelyLink).toBeHidden();
    // The caption keeps a real link, so opening in a new tab and copying the address still work.
    const newTab = preview.getByRole("link", { name: "Open in new tab" });
    await expect(newTab).toBeVisible();
    await expect(newTab).toHaveAttribute("href", "/api/session-artifacts/mock-current/report.md");
    await expect(newTab).toHaveAttribute("target", "_blank");
    // A long-press on the icon lands on its SVG. It must reach the link, not open the message's own menu.
    const claimedByMessage = await newTab.locator("svg").evaluate((icon) => !icon.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    expect(claimedByMessage).toBe(false);

    await page.locator("#prompt").fill("show inline markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    const inlineMessage = page.locator(".message.assistant", { hasText: "has the details." }).last();
    await expect(inlineMessage.locator(".artifactPreviewTitle")).toHaveText("Artifact report");
    await expect(inlineMessage.locator("p > a", { hasText: "Artifact report" })).toBeVisible();
  });

  test("minimizes an artifact to its compact sticky header", async ({ page }) => {
    await page.locator("#prompt").fill("show markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const preview = page.locator(".artifactPreview--markdown").last();
    const disclosure = preview.locator(".artifactPreviewDisclosure");
    await expect(preview.locator(".artifactPreviewContent h1")).toHaveText("Artifact report");
    await disclosure.click();
    await expect(preview).toHaveClass(/artifactPreview--minimized/);
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(preview.locator(".artifactPreviewContent")).toBeHidden();
    expect(await preview.evaluate((card) => getComputedStyle(card, "::after").display)).toBe("none");

    await preview.locator(".artifactPreviewTitle").click();
    await expect(preview).not.toHaveClass(/artifactPreview--minimized/);
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(preview.locator(".artifactPreviewContent")).toBeVisible();
  });

  test("keeps artifact headers at tool-row height when extension actions are present", async ({ page }) => {
    await page.request.post("/api/mock/state", { data: {
      webContributions: [{
        version: 1,
        key: "artifact-download",
        slot: "artifact-action",
        kind: "rendered",
        title: "Download artifact",
        label: "Download",
        match: { kinds: ["markdown"] },
      }],
    } });
    await page.reload();
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await page.locator("#prompt").fill("show markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const preview = page.locator(".artifactPreview--markdown").last();
    const header = preview.locator(".artifactPreviewHeader");
    await expect(preview.getByRole("button", { name: "Download artifact" })).toHaveCount(1);
    await expect(preview.locator(".artifactPreviewContent h1")).toHaveText("Artifact report");
    expect((await header.boundingBox())?.height).toBeLessThanOrEqual(30);
  });

  test("keeps top-level artifact cards flush on phones", async ({ page }) => {
    test.skip((page.viewportSize()?.width || 0) > 700, "Phone-only geometry");
    await page.locator("html").evaluate((root) => root.setAttribute("data-density", "compact"));
    await page.locator("#prompt").fill("show markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const preview = page.locator(".artifactPreview--markdown").last();
    await expect(preview.locator(".artifactPreviewContent h1")).toHaveText("Artifact report");
    const geometry = await preview.evaluate((card) => {
      const cardRect = card.getBoundingClientRect();
      const messageRect = card.closest(".message.assistant")!.getBoundingClientRect();
      const transcript = card.closest(".messages") as HTMLElement;
      return {
        cardLeft: cardRect.left,
        cardRight: cardRect.right,
        messageLeft: messageRect.left,
        messageRight: messageRect.right,
        transcriptClientWidth: transcript.clientWidth,
        transcriptScrollWidth: transcript.scrollWidth,
      };
    });
    expect(Math.abs(geometry.cardLeft - geometry.messageLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.cardRight - geometry.messageRight)).toBeLessThanOrEqual(1);
    expect(geometry.transcriptScrollWidth).toBe(geometry.transcriptClientWidth);
  });

  test("opens artifacts in the responsive Artifacts panel", async ({ page }) => {
    await page.locator("#prompt").fill("show markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const panel = page.locator("#filesPanel");
    const open = page.locator(".artifactPreview--markdown").last().getByRole("button", { name: "Open in Artifacts panel" });
    await expect(panel).toBeHidden();
    await open.click();

    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-files-lens", "session");
    await expect(panel).toHaveAttribute("data-files-view", "viewer");
    await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("report.md");
    await expect(page.locator("#artifactBrowserPreviewBody h1")).toHaveText("Artifact report");
    const width = (await panel.boundingBox())?.width || 0;
    const viewportWidth = page.viewportSize()?.width || 0;
    if (viewportWidth <= 1024) expect(Math.abs(width - viewportWidth)).toBeLessThanOrEqual(1);
    else expect(width).toBeLessThan(viewportWidth);

    // A second open is a distinct preview navigation: Back returns to the
    // previous preview before returning to the originally closed drawer.
    await open.evaluate((button: HTMLButtonElement) => button.click());
    await page.goBack();
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-files-view", "viewer");
    await page.goBack();
    await expect(panel).toBeHidden();

    await page.goForward();
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-files-view", "viewer");
    await leaveViewer(page);
    await expect(panel).toBeHidden();

    // If the panel was already open elsewhere, the preview owns only one new
    // entry and Back restores that prior panel location instead of closing it.
    await page.locator("#filesButton").evaluate((button: HTMLButtonElement) => button.click());
    await expect(panel).toBeVisible();
    if (await isStacked(page)) await page.getByRole("button", { name: "Show the list" }).click();
    await page.locator("#filesBrowseLens").click();
    await expect(panel).toHaveAttribute("data-files-lens", "browse");
    await open.evaluate((button: HTMLButtonElement) => button.click());
    await expect(panel).toHaveAttribute("data-files-view", "viewer");
    await page.goBack();
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-files-lens", "browse");
  });

  test("renders html artifact links in a sandboxed iframe", async ({ page }) => {
    await page.locator("#prompt").fill("show html artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const preview = page.locator(".artifactPreview--html").last();
    await expect(preview.locator(".artifactPreviewTitle")).toHaveText("Interactive preview");
    const frame = preview.locator("iframe.artifactPreviewFrame");
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(frame).not.toHaveAttribute("sandbox", /allow-same-origin/);
    await expect(frame).toHaveAttribute("srcdoc", /HTML artifact/);
    await expect(frame).not.toHaveAttribute("src");
    await expect(frame).toHaveCSS("pointer-events", "none");
    const shield = preview.locator(".artifactPreviewShield");
    await expect(shield).toBeVisible();
    await shield.click();
    await expect(preview).toHaveClass(/artifactPreview--interactive/);
    await expect(frame).toHaveCSS("pointer-events", "auto");
    await page.mouse.move(0, 0);
    await expect(preview).not.toHaveClass(/artifactPreview--interactive/);
    await expect(frame).toHaveCSS("pointer-events", "none");
    const artifactFrame = frame.contentFrame();
    await expect(artifactFrame.locator("#script-status")).toHaveText("script ran");
    await expect(artifactFrame.locator("#sandbox-status")).toContainText("parent blocked");
    await expect(artifactFrame.locator("#sandbox-status")).toContainText("localStorage blocked");
    await expect(artifactFrame.locator("#sandbox-status")).toContainText(/cookies (empty|blocked)/);
  });

  test("renders contributed artifact previews inline exactly once", async ({ page }) => {
    await page.route("**/api/web-contributions/invoke", async (route) => {
      const request = route.request().postDataJSON();
      expect(request).toMatchObject({
        slot: "artifact-preview",
        key: "gcode-preview",
        event: { context: { name: "e2e-toolpath.gcode", path: "/api/session-artifacts/mock-current/e2e-toolpath.gcode", kind: "file" } },
      });
      await route.fulfill({ json: { ok: true, html: "<!doctype html><p id='toolpath'>Toolpath ready</p>" } });
    });
    await page.request.post("/api/mock/state", { data: {
      webContributions: [{
        version: 1,
        key: "gcode-preview",
        slot: "artifact-preview",
        kind: "rendered",
        title: "G-code preview",
        match: { kinds: ["file"], extensions: [".gcode"] },
      }],
    } });
    await page.reload();
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");

    await page.locator("#prompt").fill("show gcode artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const preview = page.locator(".artifactPreview--file");
    await expect(preview).toHaveCount(1);
    await expect(preview.locator(".artifactPreviewTitle")).toHaveText("e2e-toolpath.gcode");
    const frame = preview.locator("iframe.artifactPreviewFrame");
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(frame).not.toHaveAttribute("sandbox", /allow-same-origin/);
    await expect(frame.contentFrame().locator("#toolpath")).toHaveText("Toolpath ready");
    await expect(preview.locator(".artifactPreview .artifactPreview")).toHaveCount(0);
  });

  test("renders video artifact links inline", async ({ page }) => {
    await page.locator("#prompt").fill("show video artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const preview = page.locator(".artifactPreview--video").last();
    await expect(preview.locator(".artifactPreviewTitle")).toHaveText("e2e-video-artifact.webm");
    const video = preview.locator("video.artifactPreviewVideo");
    await expect(video).toBeVisible();
    await expect(video.locator("source")).toHaveAttribute("src", "/api/session-artifacts/mock-current/e2e-video-artifact.webm");
    await expect(video.locator("source")).toHaveAttribute("type", "video/webm");
  });

  test("renders audio artifact links inline", async ({ page }) => {
    await page.locator("#prompt").fill("show audio artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

    const preview = page.locator(".artifactPreview--audio").last();
    await expect(preview.locator(".artifactPreviewTitle")).toHaveText("e2e-audio-artifact.mp3");
    const audio = preview.locator("audio.artifactPreviewAudio");
    await expect(audio).toBeVisible();
    await expect(audio.locator("source")).toHaveAttribute("src", "/api/session-artifacts/mock-current/e2e-audio-artifact.mp3");
    await expect(audio.locator("source")).toHaveAttribute("type", "audio/mpeg");

    const downloadStarted = page.waitForEvent("download");
    await preview.getByRole("button", { name: "Download artifact" }).click();
    expect((await downloadStarted).suggestedFilename()).toBe("e2e-audio-artifact.mp3");
  });

  test("image actions appear on hover with preview, download and open buttons", async ({ page }) => {
    const artifactRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/session-artifacts/mock-current/e2e-test.png")) artifactRequests.push(request.url());
    });
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#primaryButton").click();

    const frame = page.locator(".message.assistant .imageFrame").last();
    await expect(frame).toBeVisible();
    await expect(frame.locator("img")).toHaveAttribute("src", "/api/session-artifacts/mock-current/e2e-test.png");
    await expect.poll(() => artifactRequests.length).toBeGreaterThan(0);

    // move mouse away so no hover state bleeds in
    await page.mouse.move(0, 0);
    const actions = frame.locator(".imageActions");
    await expect(actions).toBeHidden();

    await frame.hover();
    await expect(actions).toBeVisible();

    await expect(frame.locator('[title="Preview"]')).toBeVisible();
    await expect(frame.locator('[title="Download"]')).toBeVisible();
    await expect(frame.locator('[title="Open in new tab"]')).toBeVisible();
  });

  test("preview button opens shared preview with image", async ({ page }) => {
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#primaryButton").click();

    const frame = page.locator(".message.assistant .imageFrame").last();
    await expect(frame).toBeVisible();
    await frame.hover();
    await frame.locator('[title="Preview"]').click();

    const preview = page.locator("#artifactBrowserPreview");
    await expect(preview).toBeVisible();
    await expect(preview.locator(".artifactBrowserPreviewBody--image img")).toBeVisible();
  });

  test("shared image preview closes with its back control", async ({ page }) => {
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#primaryButton").click();

    const frame = page.locator(".message.assistant .imageFrame").last();
    await expect(frame).toBeVisible();
    await frame.hover();
    await frame.locator('[title="Preview"]').click();

    const preview = page.locator("#artifactBrowserPreview");
    await expect(preview).toBeVisible();
    await leaveViewer(page);
    await expect(preview).toBeHidden();
  });

  test("closing the image viewer restores focus to its opener", async ({ page }) => {
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#primaryButton").click();

    const frame = page.locator(".message.assistant .imageFrame").last();
    await frame.hover();
    const button = frame.locator("[title='Preview']");
    await button.click();
    await expect(page.locator("#artifactBrowserPreviewBack:focus, #artifactBrowserPreview:focus")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#artifactBrowserPreview")).toBeHidden();
    await expect(button).toBeFocused();
  });

  test("navigates session images, Markdown, HTML, video, PDF and extension previews in the same panel", async ({ page }) => {
    await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({ json: { ok: true, html: "<!doctype html><p id='toolpath'>Toolpath ready</p>" } }));
    await page.request.post("/api/mock/state", { data: {
      webContributions: [{ version: 1, key: "gcode-preview", slot: "artifact-preview", kind: "rendered", title: "G-code preview", match: { kinds: ["file"], extensions: [".gcode"] } }],
    } });
    await page.reload();
    for (const [prompt, selector] of [
      ["show artifact", ".message.assistant .imageFrame"],
      ["show markdown artifact", ".artifactPreview--markdown"],
      ["show html artifact", ".artifactPreview--html"],
      ["show video artifact", ".artifactPreview--video"],
      ["show gcode artifact", ".artifactPreview--file"],
    ] as const) {
      await page.locator("#prompt").fill(prompt);
      await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
      await expect(page.locator(selector).last()).toBeVisible();
    }
    // A PDF is still an ordinary file link, not a virtual artifact object.
    await page.locator("#messages").evaluate((messages) => {
      const link = document.createElement("a");
      link.href = "/api/artifacts/preview-brief.pdf";
      link.textContent = "Preview PDF";
      messages.append(link);
    });
    await page.locator(".message.assistant .imageFrame").first().hover();
    await page.locator(".message.assistant .imageFrame [title='Preview']").first().click();
    const panel = page.locator("#filesPanel");
    await expect(panel).toBeVisible();
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
    const next = page.getByRole("button", { name: "Next preview" });
    const previous = page.getByRole("button", { name: "Previous preview" });
    await next.click();
    await expect(page.locator("#artifactBrowserPreviewBody h1")).toHaveText("Artifact report");
    await page.locator("#filesCloseButton").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("report.md"); // outside preview focus
    expect(await page.locator("#prompt").evaluate((input) => {
      const key = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
      input.dispatchEvent(key);
      return key.defaultPrevented;
    })).toBe(false); // composer retains native cursor movement, even behind a mobile pane
    await next.focus();
    await page.keyboard.press("ArrowRight");
    const htmlFrame = page.locator("#artifactBrowserPreviewBody iframe");
    await expect(htmlFrame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("preview.html");
    await htmlFrame.contentFrame().locator("body").click({ position: { x: 5, y: 5 } });
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("preview.html"); // iframe owns its keys
    await next.click();
    const video = page.locator("#artifactBrowserPreviewBody video");
    await expect(video).toHaveAttribute("controls", "");
    expect(await video.evaluate((element) => !element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true })))).toBe(false);
    await next.click();
    await expect(page.locator("#artifactBrowserPreviewBody iframe")).toHaveAttribute("srcdoc", /Toolpath ready/);
    await next.click();
    await expect(page.locator("#artifactBrowserPreviewBody iframe")).toHaveAttribute("src", "/api/artifacts/preview-brief.pdf");
    await next.click();
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
    await previous.click();
    await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("preview-brief.pdf");
    // Stepping through files is not a journey: Back returns to the conversation at once.
    await page.goBack();
    await expect(panel).toBeHidden();
  });

  test("navigates a session attachment blob and a file-backed preview without substituting its source", async ({ page }) => {
    await page.locator("#imageInput").setInputFiles({ name: "session-photo.png", mimeType: "image/png", buffer: VALID_PNG });
    await page.locator("#prompt").fill("photo and report");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    await expect(page.locator(".message.user .messageAttachmentImage")).toBeVisible();
    await page.locator("#prompt").fill("show markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    await expect(page.locator(".artifactPreview--markdown")).toBeVisible();
    await page.locator(".message.user .messageAttachmentImage").click();
    const source = await page.locator("#artifactBrowserPreviewOpen").getAttribute("href");
    expect(source).toMatch(/^blob:/);
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toHaveAttribute("src", source!);
    await page.getByRole("button", { name: "Next preview" }).click();
    await expect(page.locator("#artifactBrowserPreviewBody h1")).toHaveText("Artifact report");
    await page.goBack();
    await expect(page.locator("#filesPanel")).toBeHidden();
    await page.goForward();
    await expect(page.locator("#artifactBrowserPreviewBody h1")).toHaveText("Artifact report");
    await page.getByRole("button", { name: "Previous preview" }).click();
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toHaveAttribute("src", source!);
  });

  test("Markdown preview artifact links navigate the panel without recursive cards or hijacking other links", async ({ page }) => {
    await page.locator("#prompt").fill("show markdown artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    await page.locator(".artifactPreview--markdown").getByRole("button", { name: "Open in Artifacts panel" }).click();
    const body = page.locator("#artifactBrowserPreviewBody");
    await expect(body.locator("h1")).toHaveText("Artifact report");
    await expect(body.locator(".artifactPreview")).toHaveCount(0);
    await expect(body.getByRole("link", { name: "External docs" })).toHaveAttribute("href", "https://example.com/");
    const link = body.getByRole("link", { name: "Open HTML" });
    await link.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("report.md");
    await link.click();
    await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("preview.html");
    await expect(body.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
    await page.goBack();
    await expect(body.locator("h1")).toHaveText("Artifact report");
    await expect(body.locator(".artifactPreview")).toHaveCount(0);
  });

  test("Escape closes only the topmost layer and restores the image opener", async ({ page }) => {
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    const opener = page.locator(".message.assistant .imageFrame [title='Preview']").last();
    await page.locator(".message.assistant .imageFrame").last().hover();
    await opener.click();
    await expect(page.locator("#artifactBrowserPreviewBack:focus, #artifactBrowserPreview:focus")).toBeVisible();
    await page.evaluate(() => { const dialog = document.createElement("dialog"); dialog.id = "nested-preview-dialog"; dialog.innerHTML = "<button>Close</button>"; document.body.append(dialog); dialog.showModal(); });
    await page.keyboard.press("Escape");
    await expect(page.locator("#nested-preview-dialog")).not.toHaveAttribute("open", "");
    await expect(page.locator("#filesPanel")).toBeVisible();
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#filesPanel")).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test("composer-only preview disables stepping even with session artifacts", async ({ page }) => {
    await page.setViewportSize({ width: 411, height: 903 });
    for (const prompt of ["show artifact", "show markdown artifact"]) {
      await page.locator("#prompt").fill(prompt);
      await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    }
    await page.locator("#imageInput").setInputFiles({ name: "composer.png", mimeType: "image/png", buffer: VALID_PNG });
    await page.locator("#prompt").focus();
    await page.locator(".attachmentChip img").click();
    await expect(page.locator("#filesPanel")).toBeVisible();
    await expect(page.locator("button[aria-label='Previous preview']")).toBeDisabled();
    await expect(page.locator("button[aria-label='Next preview']")).toBeDisabled();
  });

  test("reopening for a different preview never requests retained HTML", async ({ page }) => {
    let htmlRequests = 0;
    page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/artifacts/preview.html") htmlRequests++; });
    for (const prompt of ["show html artifact", "show artifact"]) {
      await page.locator("#prompt").fill(prompt);
      await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    }
    const html = page.locator(".artifactPreview--html").last();
    await html.getByRole("button", { name: "Open in Artifacts panel" }).click();
    await expect(page.locator("#artifactBrowserPreviewBody iframe")).toBeVisible();
    await leaveViewer(page);
    await expect(page.locator("#filesPanel")).toBeHidden();
    const before = htmlRequests;
    const image = page.locator(".message.assistant .imageFrame").last();
    await image.hover(); await image.locator("[title='Preview']").click();
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
    expect(htmlRequests).toBe(before);
  });

  test("Escape dismisses the session inspector above the preview panel first", async ({ page }) => {
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    const frame = page.locator(".message.assistant .imageFrame").last();
    await frame.hover(); await frame.locator("[title='Preview']").click();
    await page.locator(".sessionBarTab").first().evaluate((tab) => tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    await expect(page.locator(".sessionInspector")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".sessionInspector")).toHaveCount(0);
    await expect(page.locator("#filesPanel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#filesPanel")).toBeHidden();
  });

  test("external artifact-shaped image URLs remain external", async ({ page }) => {
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    const frame = page.locator(".message.assistant .imageFrame").last();
    await frame.locator("img").evaluate((img: HTMLImageElement) => { img.src = "https://cdn.example/api/artifacts/photo.png"; });
    await frame.hover();
    await frame.locator("[title='Preview']").click();
    await expect(page.locator("#artifactBrowserPreviewOpen")).toHaveAttribute("href", "https://cdn.example/api/artifacts/photo.png");
  });

  test("image history works when crypto.randomUUID is unavailable", async ({ page }) => {
    await page.evaluate(() => Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true }));
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    const frame = page.locator(".message.assistant .imageFrame").last();
    await frame.locator("img").evaluate((img: HTMLImageElement, data) => { img.src = data; }, `data:image/png;base64,${VALID_PNG.toString("base64")}`);
    await frame.hover(); await frame.locator("[title='Preview']").click();
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
    const id = await page.evaluate(() => history.state.piWebArtifactView.id as string);
    expect(id).toMatch(/^img-[a-z0-9]+-[a-z0-9]+-[a-z0-9]+$/);
    await page.goBack();
    await expect(page.locator("#filesPanel")).toBeHidden();
    await page.goForward();
    await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
    expect(await page.evaluate(() => history.state.piWebArtifactView.id)).toBe(id);
  });

  test("transient image history stores only an ID and survives Back without serializing pixels", async ({ page }) => {
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    const frame = page.locator(".message.assistant .imageFrame").last();
    await frame.locator("img").evaluate((img: HTMLImageElement) => {
      img.src = `data:image/png;base64,${"A".repeat(2_100_000)}`;
    });
    await frame.hover();
    await frame.locator("[title='Preview']").click();
    expect(await page.evaluate(() => JSON.stringify(history.state).length)).toBeLessThan(2000);
    await page.goBack();
    await page.goForward();
    await expect(page.locator("#artifactBrowserPreviewTitle")).toBeVisible();
  });

  test("mouse panning uses cumulative motion only on images; zoom resets when navigating", async ({ page }) => {
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    await page.locator("#prompt").fill("show video artifact");
    await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    await page.locator(".message.assistant .imageFrame").last().hover();
    await page.locator(".message.assistant .imageFrame [title='Preview']").last().click();
    const image = page.locator("#artifactBrowserPreviewBody > img");
    await image.evaluate((node) => { node.style.width = "100%"; node.style.height = "100%"; });
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect(page.getByRole("button", { name: "Reset zoom" })).toHaveText("125%");
    const box = (await image.boundingBox())!;
    await image.evaluate((node) => { node.addEventListener("click", (event) => { (window as any).__previewDragSuppressed = event.defaultPrevented; }, { once: true }); });
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(box.x + box.width / 2 + i, box.y + box.height / 2);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => (window as any).__previewDragSuppressed)).toBe(true);
    await page.getByRole("button", { name: "Next preview" }).click();
    await expect(page.locator("#artifactBrowserPreviewBody video")).toBeVisible();
    await expect(page.locator("#artifactBrowserPreviewBody img")).toHaveCount(0);
    await page.getByRole("button", { name: "Previous preview" }).click();
    await expect(page.getByRole("button", { name: "Reset zoom" })).toHaveText("100%");
  });

  test("image is constrained and does not overflow the message", async ({ page }) => {
    await page.locator("#prompt").fill("show artifact");
    await page.locator("#primaryButton").click();

    const img = page.locator(".message.assistant .imageFrame img").last();
    await expect(img).toBeVisible();

    const imgBox = await img.boundingBox();
    const msgBox = await page.locator(".message.assistant").last().boundingBox();
    expect(imgBox).toBeTruthy();
    expect(msgBox).toBeTruthy();
    expect(imgBox!.width).toBeLessThanOrEqual(msgBox!.width + 1);
  });
});
