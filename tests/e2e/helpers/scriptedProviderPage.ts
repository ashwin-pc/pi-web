import { expect, type Page } from "@playwright/test";
import { ScriptedProviderHostApp, record } from "../../fixtures/scriptedProviderHostApp.js";
import type { Binding, Scenario, RuntimeScenario } from "../../fixtures/scriptedProviderControl.js";
import { seedSessionUiState } from "./sessionUiState.js";

export type LegacyBrowserSettings = "stop" | "markdown" | "reset-only";

/** Normal browser APIs only: inherited context retains the maintained project's device/SW settings. */
export class ScriptedProviderPage {
  private readonly failures: Error[] = [];
  private closePromise?: Promise<void>;
  private helloSessionId?: string;
  private readonly helloListeners = new Set<() => void>();

  private constructor(readonly app: ScriptedProviderHostApp, readonly page: Page, readonly binding: Binding, readonly older?: Binding) {
    const allowedSessions = new Set([binding.sessionId, ...(older ? [older.sessionId] : [])]);
    page.on("crash", () => { this.failures.push(new Error("Owned browser page crashed")); });
    page.on("websocket", socket => {
      const url = new URL(socket.url());
      if (url.origin.replace(/^ws/, "http") !== app.listenerReceipt.origin || url.pathname !== "/ws") return;
      socket.on("socketerror", () => { this.failures.push(new Error("Owned browser WebSocket failed")); });
      socket.on("framereceived", frame => {
        try {
          const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
          if (text.length > 128 * 1024) throw new Error("Browser wire frame bound");
          const wire = record(JSON.parse(text));
          if (wire.type !== "hello") return;
          if (typeof wire.sessionId !== "string" || !allowedSessions.has(wire.sessionId)) throw new Error("Browser hello actual-session mismatch");
          this.helloSessionId = wire.sessionId;
          for (const notify of this.helloListeners) notify();
        } catch { this.failures.push(new Error("Owned browser hello observation failed")); }
      });
    });
  }

  static async open(app: ScriptedProviderHostApp, page: Page, scenario: Scenario, settings: LegacyBrowserSettings): Promise<ScriptedProviderPage> {
    return this.openWith(app, page, settings, async () => ({ binding: scenario === "streamFollow" ? await app.prepareStreamFollow() : await app.create(scenario) }));
  }

  static async openRoles(app: ScriptedProviderHostApp, page: Page, scenario: RuntimeScenario, settings: LegacyBrowserSettings, pins: "none" | "current" | "both" = "both"):
    Promise<Readonly<{ owner: ScriptedProviderPage; current: Binding; older: Binding }>> {
    if (pins !== "none" && pins !== "current" && pins !== "both") throw new Error("Unknown finite runtime pin setup");
    const owner = await this.openWith(app, page, settings, async () => {
      const roles = await app.prepareRuntimeRoles(scenario);
      // none mirrors the old reset's initialized empty pins; never hide a duplicate tab in DOM.
      await seedSessionUiState(page, { pinnedSessions: pins === "none" ? [] : [{ id: roles.current.sessionId }, ...(pins === "both" ? [{ id: roles.older.sessionId }] : [])] },
        { ownedOrigin: app.listenerReceipt.origin, mutationHeaders: app.mutationHeaders });
      return { binding: roles.current, older: roles.older };
    });
    if (!owner.older) throw new Error("Actual older role binding missing");
    return Object.freeze({ owner, current: owner.binding, older: owner.older });
  }

  private static async openWith(app: ScriptedProviderHostApp, page: Page, settings: LegacyBrowserSettings, prepare: () => Promise<{ binding: Binding; older?: Binding }>): Promise<ScriptedProviderPage> {
    let owner: ScriptedProviderPage | undefined;
    let earlyClose: Promise<void> | undefined;
    app.registerBrowserClient({ close: () => owner ? owner.close() : (earlyClose ??= page.context().close()) });
    // Standard configured trusted-external synthetic identity, not a token/profile/cookie import.
    await page.context().setExtraHTTPHeaders({
      "x-pi-web-test-client-intent": "playwright-test",
      ...app.browserHeaders,
    });
    const origin = app.listenerReceipt.origin;
    if (settings !== "reset-only") {
      const response = await page.request.patch(`${origin}/api/settings`, { headers: app.mutationHeaders, data: settings === "stop"
        ? { composer: { queueMode: "steer" } }
        : {
          appearance: { density: "comfortable", accentColor: "#e2b15f", loadingAnimation: "fireworks" },
          composer: { queueMode: "steer", expanded: false },
          defaults: { model: null, thinkingLevel: null },
        } });
      expect(response.status()).toBe(200);
      await response.dispose();
    }
    const { binding, older } = await prepare();
    owner = new ScriptedProviderPage(app, page, binding, older);
    const target = new URL("/", origin);
    target.searchParams.set("sessionId", binding.sessionId);
    await page.goto(target.href);
    expect(new URL(page.url()).searchParams.get("sessionId")).toBe(binding.sessionId);
    await owner.waitHello();
    // One canonical owner of the original send-stop beforeEach line 7; both Stop cases invoke it.
    if (settings === "stop") await expect(page.locator("#connectionStatus")).toBeHidden();
    expect((await app.state(binding.sessionId)).sessionId).toBe(binding.sessionId);
    return owner;
  }

  private async waitHello(): Promise<void> {
    if (this.helloSessionId === this.binding.sessionId) return;
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer); this.helloListeners.delete(inspect);
        if (this.failures.length) reject(new AggregateError(this.failures, "Browser wire failure")); else resolve();
      };
      const inspect = () => { if (this.helloSessionId === this.binding.sessionId) finish(); };
      const timer = setTimeout(() => {
        this.helloListeners.delete(inspect); reject(new Error("Actual browser hello deadline exceeded"));
      }, this.app.remainingWork());
      this.helloListeners.add(inspect); inspect();
    });
  }

  /** Idempotent rejected closure is retained by the canonical host's client settlement fence. */
  close(): Promise<void> {
    return this.closePromise ??= (async () => {
      try { await this.page.context().close(); }
      catch (cause) { this.failures.push(new Error("Owned browser context close failed", { cause })); }
      if (this.failures.length) throw new AggregateError(this.failures, "Owned browser client failures");
    })();
  }
}
