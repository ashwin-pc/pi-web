import { expect,type Page,type Response } from "@playwright/test";
import { quoteAttachments,quotePlans,type Binding,type MessageActionsScenario,type QuoteScenario,type RuntimeScenario,type Scenario } from "../../fixtures/scriptedProviderControl.js";
import { ScriptedProviderHostApp,record } from "../../fixtures/scriptedProviderHostApp.js";
import { seedSessionUiState } from "./sessionUiState.js";

import { isMarkdownScenario,type MarkdownScenario } from "../../fixtures/scriptedProviderMarkdown.js";


import { nativeToolPaths } from "../../fixtures/scriptedProviderNativeTools.js";
import { isNextFourScenario,type NextFourScenario } from "../../fixtures/scriptedProviderNextFour.js";
import type { SessionDefaultsScenario } from "../../fixtures/scriptedProviderSessionDefaults.js";

export type LegacyBrowserSettings = "stop" | "markdown" | "reset-only" | "quotes" | "attachment-preview" | "session-defaults" | "visual";

/** Normal browser APIs only: inherited context retains the maintained project's device/SW settings. */
export class ScriptedProviderPage {
  private readonly failures: Error[] = [];
  private closePromise?: Promise<void>;
  private helloSessionId?: string;
  private readonly helloListeners = new Set<() => void>();

  private constructor(readonly app: ScriptedProviderHostApp, readonly page: Page, readonly binding: Binding, readonly older?: Binding, ownsAdditionalSession?: (sessionId: string) => boolean) {
    const allowedSessions = new Set([binding.sessionId, ...(older ? [older.sessionId] : [])]);
    page.on("crash", () => { this.failures.push(new Error("Owned browser page crashed")); });
    page.on("websocket", socket => {
      const url = new URL(socket.url());
      if (url.origin.replace(/^ws/, "http") !== app.listenerReceipt.origin || url.pathname !== "/ws") return;
      socket.on("socketerror", () => { this.failures.push(new Error("Owned browser WebSocket failed")); });
      socket.on("framereceived", frame => {
        try {
          const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
          if (text.length > 128 * 1024) throw new Error("Browser wire decoded UTF16 frame bound");
          const wire = record(JSON.parse(text));
          if (wire.type !== "hello") return;
          if (typeof wire.sessionId !== "string" || (!allowedSessions.has(wire.sessionId) && !ownsAdditionalSession?.(wire.sessionId))) throw new Error("Browser hello actual-session mismatch");
          this.helloSessionId = wire.sessionId;
          for (const notify of this.helloListeners) notify();
        } catch { this.failures.push(new Error("Owned browser hello observation failed")); }
      });
    });
  }

  static async open(app: ScriptedProviderHostApp, page: Page, scenario: Scenario, settings: LegacyBrowserSettings): Promise<ScriptedProviderPage> {
    return this.openWith(app, page, settings, async () => ({ binding: await app.create(scenario) }));
  }

  static async openSessionDefaults(app: ScriptedProviderHostApp, page: Page, scenario: SessionDefaultsScenario): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    if (scenario !== "sessionDefaultsPin" && scenario !== "sessionDefaultsReuse") throw new Error("Unknown finite session-defaults profile");
    const creations: unknown[] = [];
    const started: Promise<void>[] = [];
    const failures: unknown[] = [];
    const limit = scenario === "sessionDefaultsPin" ? 2 : 3;
    const owner = await this.openWith(app, page, "session-defaults", async () => {
      const binding = await app.prepareSessionDefaults(scenario);
      return { binding, ownsAdditionalSession: sessionId => app.isSessionDefaultsOwnedSession(binding, sessionId),
        beforeNavigate: async () => {
          page.on("response", response => {
            const url = new URL(response.url());
            if (url.origin !== app.listenerReceipt.origin || url.pathname !== "/api/sessions/new" || response.request().method() !== "POST" || !response.ok()) return;
            if (creations.length >= limit) { failures.push(new Error("Finite session-defaults creation response bound")); return; }
            const slot = creations.length; creations.push(undefined);
            // Passive parsing only: never hold/replace a response or join before
            // the original New/reuse/pin oracles have finished.
            started.push((async () => { creations[slot] = await response.json(); })().catch(error => { failures.push(error); }));
          });
        } };
    });
    return { owner, binding: owner.binding, drainAndVerify: async () => {
      await Promise.all([...started]);
      if (failures.length) throw new AggregateError(failures, "Session-defaults passive creation observation failed");
      if (creations.length !== limit) throw new Error("Session-defaults creation response count mismatch");
      for (const payload of creations) await app.recordSessionDefaultsResponse(owner.binding, payload);
      await app.sessionDefaultsDrain(owner.binding);
    } };
  }
  static async prepareCompaction(app: ScriptedProviderHostApp, page: Page, scenario: "compactionSummary" | "branchSummaryRetry"): Promise<{
    binding: Binding; tokensBefore(): number; startSummary(): Promise<void>; observedEvents(): Record<string, unknown>[]; drainAndVerify(): Promise<void>;
  }> {
    const events: Record<string, unknown>[] = [];
    const failures: unknown[] = [];
    const owner = await this.openWith(app, page, scenario === "compactionSummary" ? "markdown" : "reset-only", async () => {
      const prepared = await app.prepareCompactionHistory(scenario);
      return { ...prepared, beforeNavigate: async () => {
        page.on("websocket", socket => {
          const url = new URL(socket.url());
          if (url.origin.replace(/^ws/, "http") !== app.listenerReceipt.origin || url.pathname !== "/ws") return;
          socket.on("framereceived", frame => {
            try {
              const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
              if (text.length > 131072 || Buffer.byteLength(text) > 131072) throw new Error("Native summary frame bound");
              const wire = record(JSON.parse(text));
              if (wire.type !== "agent_event") return;
              const event = record(wire.event);
              if (!["compaction_start", "compaction_end", "auto_retry_start", "auto_retry_end"].includes(String(event.type))) return;
              if (wire.sessionId !== prepared.binding.sessionId || events.length >= 8) throw new Error("Native summary event scope/count refused");
              events.push(event);
            } catch (error) { if (failures.length < 8) failures.push(error); }
          });
        });
      } };
    }, false);
    const active = owner.binding;
    return {
      binding: active,
      tokensBefore: () => app.compactionTokensBefore(active),
      startSummary: async () => {
        await owner.waitHello();
        app.startBranchSummary(active);
      },
      observedEvents: () => [...events],
      drainAndVerify: async () => {
        const errors = [...failures, ...owner.failures];
        try { await app.compactionDrain(owner.binding, events); } catch (error) { errors.push(error); }
        if (errors.length) throw new AggregateError(errors, "Native summary browser/source verification failed", { cause: errors[0] });
      },
    };
  }
  static async prepareTerminateFixture(app: ScriptedProviderHostApp, page: Page): Promise<{ target: string; drainAndVerify(): Promise<void> }> {
    let manualCount = 0; let failed = false; const responses: Response[] = [];
    const owner = await this.openWith(app, page, "reset-only", async () => {
      const binding = await app.prepareInitial("incompleteTerminate", "current");
      return { binding, beforeNavigate: async () => {
        page.on("request", request => {
          const url = new URL(request.url()); if (url.pathname !== "/api/session/retry") return;
          try {
            const body = record(request.postDataJSON()); manualCount++;
            if (manualCount !== 1 || request.method() !== "POST" || url.origin !== app.listenerReceipt.origin || url.search || url.hash
              || Object.keys(body).join(",") !== "sessionId" || body.sessionId !== binding.sessionId) throw new Error("Terminate manual request refused");
          } catch { failed = true; }
        });
        page.on("response", response => {
          if (new URL(response.url()).pathname !== "/api/session/retry") return;
          if (responses.length) failed = true; else responses.push(response);
        });
        page.on("requestfailed", request => { if (new URL(request.url()).pathname === "/api/session/retry") failed = true; });
      } };
    }, false);
    const target = new URL("/", app.listenerReceipt.origin); target.searchParams.set("sessionId", owner.binding.sessionId);
    return { target: target.href, drainAndVerify: async () => {
      await app.terminateFixtureDrain(owner.binding); // Only AFTER all original UI oracles.
      if (failed || owner.failures.length || manualCount !== 1 || responses.length !== 1) throw new Error("Terminate browser lifecycle refused");
      const response = responses[0]!; const body = record(await response.json());
      if (response.status() !== 202 || body.ok !== true) throw new Error("Terminate public Continue response refused");
      if (failed || owner.failures.length || manualCount !== 1 || responses.length !== 1) throw new Error("Terminate browser observation changed");
    } };
  }

  static async prepareNativeTools(app: ScriptedProviderHostApp, page: Page, kind: "tool" | "pending" | "edit"): Promise<{
    binding: Binding; readPath: string; editPath: string; drainAndVerify(): Promise<void>;
  }> {
    const owner = await this.openWith(app, page, "markdown", async () => {
      const prepared = await app.prepareNativeToolScenario(kind);
      return { binding: prepared.binding };
    }, false);
    return {
      binding: owner.binding, readPath: nativeToolPaths.read, editPath: nativeToolPaths.edit,
      drainAndVerify: async () => {
        const errors: unknown[] = [...owner.failures];
        try { await app.nativeToolDrain(owner.binding); } catch (error) { errors.push(error); }
        if (errors.length) throw new AggregateError(errors, "Native tools browser/source verification failed", { cause: errors[0] });
      },
    };
  }
  static async openNextFour(app: ScriptedProviderHostApp, page: Page, scenario: NextFourScenario): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    if (!isNextFourScenario(scenario)) throw new Error("Unknown finite next-four profile");
    const settings = scenario === "whitespaceReload" || scenario === "whitespaceShell" ? "markdown" : "reset-only";
    // prepareNextFour owns the empty SDK session and closed preprompt resource
    // guard. No prompt route or settlement observer supersedes the old bodies.
    const owner = await this.openWith(app, page, settings, async () => ({ binding: await app.prepareNextFour(scenario) }));
    return { owner, binding: owner.binding, drainAndVerify: () => app.nextFourDrain(owner.binding) };
  }

  static async openProviderError(app: ScriptedProviderHostApp, page: Page, density: "compact" | "comfortable"): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    if (density !== "compact" && density !== "comfortable") throw new Error("Unknown provider error density");
    const owner = await this.openWith(app, page, "markdown", async () => ({
      binding: await app.create("providerErrorTree"),
      beforeNavigate: async () => {
        if (density === "compact") {
          const response = await page.request.patch(`${app.listenerReceipt.origin}/api/settings`, { headers: app.mutationHeaders, data: { appearance: { density: "compact" } } });
          expect(response.status()).toBe(200); await response.dispose();
        }
      },
    }));
    return { owner, binding: owner.binding, drainAndVerify: () => app.providerErrorTreeDrain(owner.binding) };
  }
  static async openMessageActions(app: ScriptedProviderHostApp, page: Page, scenario: MessageActionsScenario): Promise<{ owner: ScriptedProviderPage; binding: Binding }> {
    const owner = await this.openWith(app, page, "markdown", async () => ({ binding: await app.prepareMessageActions(scenario) }));
    return { owner, binding: owner.binding };
  }

  static async openMarkdown(app: ScriptedProviderHostApp, page: Page, scenario: MarkdownScenario): Promise<ScriptedProviderPage> {
    if (!isMarkdownScenario(scenario)) throw new Error("Unknown finite rich Markdown profile");
    return this.openWith(app, page, "reset-only", async () => ({ binding: await app.prepareMarkdown(scenario) }));
  }

  static async openQuotes(app: ScriptedProviderHostApp, page: Page, profile: QuoteScenario): Promise<{
    owner: ScriptedProviderPage; binding: Binding; seedAssistantEntryId: string; drainAndVerify(): Promise<void>;
  }> {
    let seedAssistantEntryId = ""; let drain: (() => Promise<void>) | undefined;
    const owner = await this.openWith(app, page, "quotes", async () => {
      const prepared = await app.prepareQuotes(profile); seedAssistantEntryId = prepared.seedAssistantEntryId;
      return { binding: prepared.binding, beforeNavigate: async (current: ScriptedProviderPage) => { drain = await current.observeQuotes(profile); } };
    });
    return Object.freeze({ owner, binding: owner.binding, seedAssistantEntryId, drainAndVerify: async () => {
      if (!drain) throw new Error("Quote observation not installed"); await drain();
    } });
  }

  private async observeQuotes(profile: QuoteScenario): Promise<() => Promise<void>> {
    // Capture original pointerup selection READ ONLY, before the app's bubbling
    // handler wraps ranges. No event injection, focus/DOM mutation or body await.
    await this.page.addInitScript(() => {
      const state: { selections: Array<{ sessionId: string | null; sourceMessageId: string; startOffset: number; endOffset: number; quote: string; bodyText: string }>; invalid: boolean } = { selections: [], invalid: false };
      (globalThis as unknown as { __scriptedQuoteCapture: typeof state }).__scriptedQuoteCapture = state;
      document.addEventListener("pointerup", event => {
        try {
          if (!(event.target instanceof Element) || event.target.closest("[data-quote-reply-ui]") || !event.target.closest(".message.assistant > .body")) return;
          const selection = getSelection(); if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
          const range = selection.getRangeAt(0); if (range.startContainer.nodeType !== Node.TEXT_NODE || range.endContainer.nodeType !== Node.TEXT_NODE) return;
          const body = range.startContainer.parentElement?.closest<HTMLElement>(".message.assistant > .body");
          if (!body || body !== range.endContainer.parentElement?.closest(".message.assistant > .body")) return;
          const sourceMessageId = body.closest<HTMLElement>(".message.assistant")?.dataset.entryId;
          if (!sourceMessageId || !Array.from(range.getClientRects()).some(rect => rect.width && rect.height)) { state.invalid = true; return; }
          const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); let bodyText = ""; let startOffset = -1; let endOffset = -1;
          while (walker.nextNode()) {
            const node = walker.currentNode as Text; if (node.parentElement?.closest("[data-quote-reply-ui]")) continue;
            if (node === range.startContainer) startOffset = bodyText.length + range.startOffset;
            if (node === range.endContainer) endOffset = bodyText.length + range.endOffset;
            bodyText += node.data;
          }
          const item = { sessionId: new URL(location.href).searchParams.get("sessionId"), sourceMessageId, startOffset, endOffset,
            quote: selection.toString().replace(/\s+/g, " ").trim(), bodyText };
          if (!state.selections.some(old => old.sourceMessageId === item.sourceMessageId && old.startOffset === item.startOffset && old.endOffset === item.endOffset)) {
            if (state.selections.length >= 2 || bodyText.length > 16384) state.invalid = true; else state.selections.push(item);
          }
        } catch { state.invalid = true; }
      }, true);
    });
    const wires: Array<{ message: string; attachments: unknown }> = [];
    const pending = new Set<Promise<void>>();
    await this.page.route(`${this.app.listenerReceipt.origin}/api/prompt`, async route => {
      let finish!: () => void;
      const observation = new Promise<void>(resolve => { finish = resolve; });
      pending.add(observation); // Register synchronously, before any capture/metadata await.
      try {
        try {
          const request = route.request(); const payload = record(request.postDataJSON());
          if (request.method() !== "POST" || payload.sessionId !== this.binding.sessionId || typeof payload.message !== "string") throw new Error("Foreign quote request");
          const attachments = payload.attachments;
          if (Array.isArray(attachments) && attachments.length) {
            const captured = await this.page.evaluate(() => (globalThis as unknown as { __scriptedQuoteCapture: { selections: unknown[]; invalid: boolean } }).__scriptedQuoteCapture);
            if (!captured || captured.invalid) throw new Error("Original quote selection unavailable");
            await this.app.prepareQuoteSubmission(this.binding, captured.selections);
            const expected = quoteAttachments(profile, this.binding.sessionId, this.app.control.quoteSources(this.binding.sessionId), this.app.control.quoteSelections(this.binding.sessionId));
            if (payload.message !== quotePlans[profile].wireMessage || JSON.stringify(attachments) !== JSON.stringify(expected)) throw new Error("Outgoing quote wire metadata mismatch");
          } else if (profile !== "quotePairs" || wires.length !== 0 || payload.message !== "Create another response") throw new Error("Unexpected plain quote request");
          if (wires.length >= quotePlans[profile].requests - 1) throw new Error("Repeated quote submission");
          wires.push({ message: payload.message, attachments });
        } catch { this.failures.push(new Error("Owned quote request/selection observation failed")); }
        // Observation only: NEVER fulfill/replace/abort the actual normal request.
        try { await route.continue(); }
        catch (error) { this.failures.push(new Error("Owned quote request continuation failed")); throw error; }
      } finally {
        // Capture/continuation failures are sticky before this work can be retired.
        pending.delete(observation);
        finish();
      }
    });
    return async () => {
      // Called after the original UI oracles. Join only work already started;
      // never poll for another request or manufacture an extra timing window.
      const started = [...pending];
      if (started.length) await Promise.all(started);
      if (this.failures.length || wires.length !== quotePlans[profile].requests - 1) {
        throw new Error(`Quote wire observation incomplete: failures=${this.failures.length}, wires=${wires.length}, pending=${pending.size}`);
      }
      await this.app.quoteDrain(this.binding);
    };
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

  private static async openWith(app: ScriptedProviderHostApp, page: Page, settings: LegacyBrowserSettings, prepare: () => Promise<{ binding: Binding; older?: Binding; ownsAdditionalSession?: (sessionId: string) => boolean; beforeNavigate?: (owner: ScriptedProviderPage) => Promise<void> }>, navigate = true): Promise<ScriptedProviderPage> {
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
      const response = await page.request.patch(`${origin}/api/settings`, { headers: app.mutationHeaders, data: settings === "session-defaults"
        ? { defaults: { pinNewSessions: false, model: null, thinkingLevel: null } }
        : settings === "stop"
        ? { composer: { queueMode: "steer" } }
        : {
          appearance: { density: "comfortable", accentColor: "#e2b15f", loadingAnimation: "fireworks" },
          composer: { queueMode: "steer", expanded: false },
          ...(settings === "markdown" || settings === "visual" ? { defaults: { model: null, thinkingLevel: null, ...(settings === "visual" ? { pinNewSessions: false } : {}) } } : {}),
        } });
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
