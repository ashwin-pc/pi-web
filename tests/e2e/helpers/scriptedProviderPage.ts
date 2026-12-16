import { expect, type Page } from "@playwright/test";
import { type Binding, type Scenario } from "../../fixtures/scriptedProviderControl.js";
import { ScriptedProviderHostApp, record } from "../../fixtures/scriptedProviderHostApp.js";
import { openCommandInput, openMarkdown, openQuotes } from "./scriptedProviderContentPage.js";
import {
  prepareCompaction,
  prepareNativeTools,
  prepareTerminateFixture,
} from "./scriptedProviderLifecyclePage.js";
import {
  openMessageActions,
  openProviderError,
  openRoles,
  openSessionDefaults,
} from "./scriptedProviderSessionsPage.js";

export type ScriptedBrowserSettings =
  | "stop"
  | "markdown"
  | "reset-only"
  | "quotes"
  | "attachment-preview"
  | "session-defaults"
  | "visual";

/** Normal browser APIs only: inherited context retains the maintained project's device/SW settings. */
export class ScriptedProviderPage {
  static prepareCompaction = prepareCompaction;
  static prepareTerminateFixture = prepareTerminateFixture;
  static prepareNativeTools = prepareNativeTools;
  static openSessionDefaults = openSessionDefaults;
  static openRoles = openRoles;
  static openProviderError = openProviderError;
  static openMessageActions = openMessageActions;
  static openCommandInput = openCommandInput;
  static openMarkdown = openMarkdown;
  static openQuotes = openQuotes;
  recordFailure(error: Error): void {
    this.errors.push(error);
  }
  private readonly errors: Error[] = [];
  get failures(): readonly Error[] {
    return this.errors;
  }
  private closePromise?: Promise<void>;
  private helloSessionId?: string;
  private readonly helloListeners = new Set<() => void>();

  private constructor(
    readonly app: ScriptedProviderHostApp,
    readonly page: Page,
    readonly binding: Binding,
    readonly older?: Binding,
    ownsAdditionalSession?: (sessionId: string) => boolean,
  ) {
    const allowedSessions = new Set([binding.sessionId, ...(older ? [older.sessionId] : [])]);
    page.on("crash", () => {
      this.errors.push(new Error("Owned browser page crashed"));
    });
    page.on("websocket", (socket) => {
      const url = new URL(socket.url());
      if (url.origin.replace(/^ws/, "http") !== app.origin || url.pathname !== "/ws") return;
      socket.on("socketerror", () => {
        this.errors.push(new Error("Owned browser WebSocket failed"));
      });
      socket.on("framereceived", (frame) => {
        try {
          const text =
            typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
          if (text.length > 128 * 1024) throw new Error("Browser wire decoded UTF16 frame bound");
          const wire = record(JSON.parse(text));
          if (wire.type !== "hello") return;
          if (
            typeof wire.sessionId !== "string" ||
            (!allowedSessions.has(wire.sessionId) && !ownsAdditionalSession?.(wire.sessionId))
          )
            throw new Error("Browser hello actual-session mismatch");
          this.helloSessionId = wire.sessionId;
          for (const notify of this.helloListeners) notify();
        } catch {
          this.errors.push(new Error("Owned browser hello observation failed"));
        }
      });
    });
  }

  static async open(
    app: ScriptedProviderHostApp,
    page: Page,
    scenario: Scenario,
    settings: ScriptedBrowserSettings,
  ): Promise<ScriptedProviderPage> {
    return this.openWith(app, page, settings, async () => ({
      binding: await app.create(scenario),
    }));
  }

  static async openWith(
    app: ScriptedProviderHostApp,
    page: Page,
    settings: ScriptedBrowserSettings,
    prepare: () => Promise<{
      binding: Binding;
      older?: Binding;
      ownsAdditionalSession?: (sessionId: string) => boolean;
      beforeNavigate?: (owner: ScriptedProviderPage) => Promise<void>;
    }>,
    navigate = true,
  ): Promise<ScriptedProviderPage> {
    let owner: ScriptedProviderPage | undefined;
    let earlyClose: Promise<void> | undefined;
    app.registerBrowserClient({
      close: () => (owner ? owner.close() : (earlyClose ??= page.context().close())),
    });
    // Standard configured trusted-external synthetic identity, not a token/profile/cookie import.
    await page.context().setExtraHTTPHeaders({
      "x-pi-web-test-client-intent": "playwright-test",
      ...app.browserHeaders,
    });
    const origin = app.origin;
    if (settings !== "reset-only") {
      const response = await page.request.patch(`${origin}/api/settings`, {
        headers: app.mutationHeaders,
        data:
          settings === "session-defaults"
            ? { defaults: { pinNewSessions: false, model: null, thinkingLevel: null } }
            : settings === "stop"
              ? { composer: { queueMode: "steer" } }
              : {
                  appearance: {
                    density: "comfortable",
                    accentColor: "#e2b15f",
                    loadingAnimation: "fireworks",
                  },
                  composer: { queueMode: "steer", expanded: false },
                  ...(settings === "markdown" || settings === "visual"
                    ? {
                        defaults: {
                          model: null,
                          thinkingLevel: null,
                          ...(settings === "visual" ? { pinNewSessions: false } : {}),
                        },
                      }
                    : {}),
                },
      });
      expect(response.status()).toBe(200);
      await response.dispose();
    }
    const { binding, older, ownsAdditionalSession, beforeNavigate } = await prepare();
    owner = new ScriptedProviderPage(app, page, binding, older, ownsAdditionalSession);
    await beforeNavigate?.(owner);
    const target = new URL("/", origin);
    target.searchParams.set("sessionId", binding.sessionId);
    if (navigate) {
      await page.goto(target.href);
      expect(new URL(page.url()).searchParams.get("sessionId")).toBe(binding.sessionId);
      await owner.waitHello();
    }
    // One canonical owner of the original send-stop beforeEach line 7; both Stop cases invoke it.
    if (settings === "stop") await expect(page.locator("#connectionStatus")).toBeHidden();
    expect((await app.state(binding.sessionId)).sessionId).toBe(binding.sessionId);
    return owner;
  }

  async waitHello(): Promise<void> {
    if (this.helloSessionId === this.binding.sessionId) return;
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        this.helloListeners.delete(inspect);
        if (this.failures.length) reject(new AggregateError(this.failures, "Browser wire failure"));
        else resolve();
      };
      const inspect = () => {
        if (this.helloSessionId === this.binding.sessionId) finish();
      };
      const timer = setTimeout(() => {
        this.helloListeners.delete(inspect);
        reject(new Error("Actual browser hello deadline exceeded"));
      }, this.app.remainingWork());
      this.helloListeners.add(inspect);
      inspect();
    });
  }

  /** Idempotent rejected closure is retained by the canonical host's client settlement fence. */
  close(): Promise<void> {
    return (this.closePromise ??= (async () => {
      try {
        await this.page.context().close();
      } catch (cause) {
        this.errors.push(new Error("Owned browser context close failed", { cause }));
      }
      if (this.failures.length)
        throw new AggregateError(this.failures, "Owned browser client failures");
    })());
  }
}
