import { assertQuietObservations, type QuietHello, type QuietEvent } from "../../fixtures/scriptedProviderQuietElapsed.js";
import { expect, type Page, type Response, type Request, type Download } from "@playwright/test";
import { assertInlineArtifactRoute, inlineArtifactCandidate, inlineArtifactLimit, assertAudioDownloadBody, assertAudioDownloadBytes, type InlineArtifactKind } from "../../fixtures/scriptedProviderInlineMedia.js";
import { ScriptedProviderHostApp, record } from "../../fixtures/scriptedProviderHostApp.js";
import { assertRetryWire, type RetryWire } from "../../fixtures/scriptedProviderRetry.js";
import { API, MODEL, PROVIDER, quotePlans, quoteAttachments, type QuoteScenario, type Binding, type Scenario, type RuntimeScenario, type MessageActionsScenario } from "../../fixtures/scriptedProviderControl.js";
import { assertGalleryResources, retainedHtmlRequestKind, retainedHtmlPathCandidate } from "../../fixtures/scriptedProviderGallery.js";
import type { CompactionScenario } from "../../fixtures/scriptedProviderCompaction.js";
import { seedSessionUiState } from "./sessionUiState.js";

import { assertRecoveryWire, type RecoveryWire } from "../../fixtures/scriptedProviderVisualRecovery.js";
import { isMarkdownScenario, type MarkdownScenario } from "../../fixtures/scriptedProviderMarkdown.js";

import { isRevealScenario, assertRevealMappedEvents, assertControlledRevealLifecycle, type RevealScenario, type ControlledRevealKind } from "../../fixtures/scriptedProviderReveal.js";

import { attachmentPlans, isAttachmentScenario, type AttachmentBrowserScenario } from "../../fixtures/scriptedProviderAttachments.js";
import { isNextFourScenario, nextFourChunks, sanitizedMappedEvent, assertSanitizedMappedEvents, assertRunningTimerObservations, type RunningTimerRefresh, type NextFourScenario } from "../../fixtures/scriptedProviderNextFour.js";
import { assertImageArtifactResponse, assertReportArtifactResponse, assertReportFamilyResources, assertReportFamilyMember, reportFamilyResponseLimit, reportArtifactRouteFacts, assertLongReportArtifactResponse, longReportArtifactRouteFacts, assertHtmlArtifactResponse, htmlArtifactRouteFacts, type ReportFamilyMode, type ReportFamilyProofPolicy, type ReportFamilyResource, type ReportArtifactResources } from "../../fixtures/scriptedProviderImageArtifact.js";
import type { SessionDefaultsScenario } from "../../fixtures/scriptedProviderSessionDefaults.js";
import { nativeToolPaths, type NativeToolKind } from "../../fixtures/scriptedProviderNativeTools.js";

export type LegacyBrowserSettings = "stop" | "markdown" | "reset-only" | "quotes" | "attachment-preview" | "session-defaults" | "visual";

interface NativeCompactionBrowserErrorObservation { receivedAt: number; name: string; message: string; stack?: string }

interface NativeCompactionHttpRow {
  method: string; pathname: string; status: number; querySessionId: string | null;
  requestStartedAtBrowserEpoch?: number; responseObservedAtNodeEpoch: number; cachedBodyReadObservedAtNodeEpoch?: number;
  requestPayload?: string | null; responseText?: string; bodyState: "resolved" | "rejected";
}
export interface NativeCompactionHttpObservation {
  readonly observedResponses: number; readonly overflow: boolean;
  readonly rows: readonly Readonly<NativeCompactionHttpRow>[]; readonly errors: readonly unknown[];
}

interface NativeCompactionDomRow {
  kind: "initial" | "mutation"; order: number; batch: number; batchIndex: number;
  oldValue: string | null; currentClassAtCallback: string | null;
  browserDateNow: number; browserPerformanceNow: number; browserTimeOrigin: number; urlSessionId: string | null;
}
interface NativeCompactionDomTrace {
  version: 1; installed: boolean; unavailable: boolean; overflow: boolean; invalid: boolean; pagehide: boolean;
  rows: NativeCompactionDomRow[];
}
export interface NativeCompactionDomObservation {
  readonly available: boolean; readonly trace?: Readonly<Omit<NativeCompactionDomTrace, "rows">> & { readonly rows: readonly Readonly<NativeCompactionDomRow>[] };
  readonly errors: readonly unknown[];
}

export interface NativeSubmitFailureObservation {
  observedResponses: number;
  responses: Array<{ pathname: string; status: number; method: string; requestPayload?: string | null; responseText?: string }>;
  errors: unknown[];
}

interface ReportReceiveRow {
  index: number; resource: ReportFamilyResource; status: number;
  mime: "markdown" | "html" | "other" | "missing"; get: boolean;
  policy: ReportFamilyProofPolicy; routeMatches: boolean; actualSessionScoped: boolean; appWorkspaceUnscoped: boolean;
  finishedObserved: boolean; failedObserved: boolean;
  body: "not-started" | "pending" | "resolved" | "rejected" | "not-required-by-contract";
}
interface ReportReceiveLedger {
  phase: "observing" | "host-drain" | "resource-check" | "body-read" | "byte-check" | "header-check" | "done";
  observedCapped: number; responseLimit: number; overflow: boolean; currentAwait: number | null; lastCompleted: number | null;
  rows: ReportReceiveRow[];
}
const reportReceiveLedgers = new WeakMap<Page, ReportReceiveLedger>();
/** Snapshot before OUR close, not necessarily before Playwright timeout closure.
 * False lifecycle flags mean NOT OBSERVED; HTML header proof claims no body completion.
 * Fresh closed scalar data only, no native handles. */
export function reportReceiveBeforeClose(page: Page): ReportReceiveLedger | undefined {
  const ledger = reportReceiveLedgers.get(page);
  return ledger ? { ...ledger, rows: ledger.rows.map(row => ({ ...row })) } : undefined;
}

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
    return this.openWith(app, page, settings, async () => ({ binding: scenario === "streamFollow" ? await app.prepareStreamFollow() : await app.create(scenario) }));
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

  static async openGithubReference(app: ScriptedProviderHostApp, page: Page): Promise<{ owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void> }> {
    const owner = await this.openWith(app, page, "reset-only", async () => ({ binding: await app.prepareGithubReference() }));
    return { owner, binding: owner.binding, drainAndVerify: async () => {
      await app.githubReferenceDrain(owner.binding);
      if (owner.failures.length) throw new AggregateError(owner.failures, "GitHub actual browser ownership failures", { cause: owner.failures[0] });
    } };
  }
  static async prepareCompaction(app: ScriptedProviderHostApp, page: Page, scenario: CompactionScenario): Promise<{
    readonly binding: Binding; readonly older?: Binding; seedVisual(newResponse: unknown): Promise<void>; tokensBefore(): number; startSummary(): Promise<void>; observedEvents(): readonly Record<string, unknown>[]; observedRuntimeFrames(): readonly { receivedAt: number; wire: Record<string, unknown> }[]; observedBrowserErrors(): readonly NativeCompactionBrowserErrorObservation[]; observeHttpFailure(): Promise<NativeCompactionHttpObservation>; observeDomTrace(): Promise<NativeCompactionDomObservation>; drainAndVerify(): Promise<void>;
  }> {
    const events: Record<string, unknown>[] = []; const failures: unknown[] = []; let active: Binding;
    const runtimeFrames: { receivedAt: number; wire: Record<string, unknown> }[] = [];
    const browserErrors: NativeCompactionBrowserErrorObservation[] = [];
    type HttpBody = { ok: true; text: string } | { ok: false };
    const httpRecords: Array<{ row: Omit<NativeCompactionHttpRow, "responseText" | "bodyState">; body: Promise<HttpBody> }> = [];
    const httpErrors: unknown[] = [];
    let httpObserved = 0, httpOverflow = false;
    let domObservation: Promise<NativeCompactionDomObservation> | undefined;
    const observeDomTrace = () => {
      if (scenario !== "compactionAnimation") return Promise.reject(new Error("DOM trace is scoped to animation only"));
      return domObservation ??= page.evaluate(() => {
        const value = (globalThis as typeof globalThis & {
          __piw_sdk_compaction_class_trace_66c5ac44?: NativeCompactionDomTrace;
        }).__piw_sdk_compaction_class_trace_66c5ac44;
        if (!value) return undefined;
        return { version: value.version, installed: value.installed, unavailable: value.unavailable,
          overflow: value.overflow, invalid: value.invalid, pagehide: value.pagehide, rows: value.rows.map(row => ({ ...row })) };
      }).then(trace => {
        const errors: unknown[] = [];
        if (!trace) return { available: false, errors: [new Error("Animation own DOM trace unavailable")] };
        if (trace.version !== 1 || !trace.installed || trace.unavailable || trace.overflow || trace.invalid)
          errors.push(new Error("Animation own DOM observer not installed/unavailable/overflow/invalid"));
        const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
        if (trace.rows.length < 1 || trace.rows.length > 64 || trace.rows[0]?.kind !== "initial"
          || trace.rows.some((row, index) => row.order !== index || row.kind !== (index === 0 ? "initial" : "mutation")
            || !Number.isSafeInteger(row.batch) || row.batch < 0 || !Number.isSafeInteger(row.batchIndex) || row.batchIndex < 0
            || [row.browserDateNow, row.browserPerformanceNow, row.browserTimeOrigin].some(clock => !Number.isFinite(clock))
            || (row.urlSessionId !== null && !uuid.test(row.urlSessionId))
            || [row.oldValue, row.currentClassAtCallback].some(text => text !== null
              && (typeof text !== "string" || text.length > 4096 || Buffer.byteLength(text, "utf8") > 4096))))
          errors.push(new Error("Animation own DOM trace shape/value bound invalid"));
        return { available: true, trace, errors };
      });
    };
    const owner = await this.openWith(app, page, scenario === "compactionVisual" ? "visual" : scenario === "compactionSummary" ? "markdown" : "reset-only", async () => {
      const prepared = await app.prepareCompactionHistory(scenario); active = prepared.binding;
      return { ...prepared, ...(scenario === "compactionVisual" ? { ownsAdditionalSession: (id: string) => app.isVisualOwnedSession(prepared.binding, id) } : {}), beforeNavigate: async () => {
        if (scenario === "compactionAnimation") await page.addInitScript(() => {
          if (window !== window.top) return;
          const trace: NativeCompactionDomTrace = { version: 1, installed: false, unavailable: false,
            overflow: false, invalid: false, pagehide: false, rows: [] };
          Object.defineProperty(globalThis, "__piw_sdk_compaction_class_trace_66c5ac44", { value: trace });
          let observer: MutationObserver | undefined;
          let batch = 0;
          const encoder = new TextEncoder();
          const append = (kind: "initial" | "mutation", oldValue: string | null, currentClassAtCallback: string | null, batchIndex: number) => {
            if (trace.rows.length >= 64) { trace.overflow = true; observer?.disconnect(); return; }
            const urlSessionId = new URL(location.href).searchParams.get("sessionId");
            if ((urlSessionId !== null && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(urlSessionId))
              || [oldValue, currentClassAtCallback].some(text => text !== null && (text.length > 4096 || encoder.encode(text).length > 4096))) {
              trace.invalid = true; observer?.disconnect(); return;
            }
            trace.rows.push({ kind, order: trace.rows.length, batch, batchIndex, oldValue, currentClassAtCallback,
              browserDateNow: Date.now(), browserPerformanceNow: performance.now(), browserTimeOrigin: performance.timeOrigin, urlSessionId });
          };
          document.addEventListener("DOMContentLoaded", () => {
            const target = document.getElementById("contextMeter");
            if (!target) { trace.unavailable = true; return; }
            observer = new MutationObserver(records => {
              batch += 1;
              for (let index = 0; index < records.length; index++) {
                const mutation = records[index]!;
                if (mutation.target !== target || mutation.type !== "attributes" || mutation.attributeName !== "class") {
                  trace.invalid = true; observer?.disconnect(); return;
                }
                append("mutation", mutation.oldValue, target.getAttribute("class"), index);
                if (trace.overflow || trace.invalid) return;
              }
            });
            observer.observe(target, { attributes: true, attributeFilter: ["class"], attributeOldValue: true });
            trace.installed = true;
            append("initial", null, target.getAttribute("class"), 0);
          }, { once: true });
          addEventListener("pagehide", () => { observer?.disconnect(); trace.pagehide = true; }, { once: true });
        });
        if (scenario === "compactionAnimation") page.on("pageerror", error => {
          if (browserErrors.length >= 8) { if (failures.length < 8) failures.push(new Error("Native animation browser error observation count bound")); return; }
          if ([error.name, error.message, error.stack ?? ""].some(text => text.length > 131072 || Buffer.byteLength(text) > 131072)) {
            if (failures.length < 8) failures.push(new Error("Native animation browser error observation value bound")); return;
          }
          browserErrors.push({ receivedAt: Date.now(), name: error.name, message: error.message, stack: error.stack });
          if (failures.length < 8) failures.push(error);
        });
        if (scenario === "compactionAnimation") page.on("response", response => {
          const url = new URL(response.url());
          const request = response.request();
          const method = request.method();
          if (url.origin !== app.listenerReceipt.origin || !((method === "GET" && (url.pathname === "/api/state" || url.pathname === "/api/sessions"))
            || (method === "POST" && url.pathname === "/api/sessions/open"))) return;
          httpObserved += 1;
          if (httpRecords.length >= 16) {
            if (!httpOverflow) httpErrors.push(new Error("Animation existing HTTP observation count bound exceeded"));
            httpOverflow = true;
            return;
          }
          const row: Omit<NativeCompactionHttpRow, "responseText" | "bodyState"> = {
            method, pathname: url.pathname, status: response.status(), querySessionId: url.searchParams.get("sessionId"),
            responseObservedAtNodeEpoch: Date.now(),
          };
          let requestBytes = 0, requestUnits = 0;
          try {
            row.requestStartedAtBrowserEpoch = request.timing().startTime;
            if (method === "POST") {
              const payload = request.postData();
              if (payload !== null) {
                const bytes = Buffer.byteLength(payload, "utf8");
                if (payload.length > 131072 || bytes > 131072) throw new Error("Animation existing HTTP request payload bound exceeded");
                requestUnits = payload.length; requestBytes = bytes;
              }
              row.requestPayload = payload;
            }
          } catch (error) { httpErrors.push(error); }
          let body: Promise<HttpBody>;
          try {
            // Start only a cached read of this original response. Both handlers
            // are attached now; no body await or extra HTTP request in the UI flow.
            body = response.text().then(text => {
              row.cachedBodyReadObservedAtNodeEpoch = Date.now(); // Node cached-body callback, NOT application JSON/apply time.
              const bytes = Buffer.byteLength(text, "utf8");
              if (text.length > 131072 || bytes > 131072 || text.length + requestUnits > 131072 || bytes + requestBytes > 131072)
                throw new Error("Animation existing HTTP response/record content bound exceeded");
              return text;
            }).then<HttpBody, HttpBody>(text => ({ ok: true, text }), error => {
              row.cachedBodyReadObservedAtNodeEpoch ??= Date.now();
              httpErrors.push(error); return { ok: false };
            });
          } catch (error) {
            row.cachedBodyReadObservedAtNodeEpoch = Date.now();
            httpErrors.push(error); body = Promise.resolve<HttpBody>({ ok: false });
          }
          httpRecords.push({ row, body });
        });
        page.on("websocket", socket => {
          const url = new URL(socket.url()); if (url.origin.replace(/^ws/, "http") !== app.listenerReceipt.origin || url.pathname !== "/ws") return;
          socket.on("framereceived", frame => {
            try {
              const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
              if (text.length > 131072 || Buffer.byteLength(text) > 131072) throw new Error("Native summary frame bound");
              const wire = record(JSON.parse(text));
              if (scenario === "compactionAnimation" && ["hello", "state_changed", "session_runtime_changed", "session_stats_changed", "agent_event"].includes(String(wire.type))) {
                if (runtimeFrames.length >= 64) throw new Error("Native summary diagnostic observation count bound");
                runtimeFrames.push({ receivedAt: Date.now(), wire }); // Observer time, never an SDK timestamp.
              }
              if (wire.type !== "agent_event") return;
              const event = record(wire.event);
              if (!["compaction_start", "compaction_end", "auto_retry_start", "auto_retry_end"].includes(String(event.type))) return;
              if (wire.sessionId !== active.sessionId || events.length >= 8) throw new Error("Native summary event scope/count refused");
              events.push(event); // Passive exact native projection; no event injection or UI gate.
            } catch (error) { if (failures.length < 8) failures.push(error); }
          });
        });
      } };
    }, false);
    return { get binding() { return active; }, ...(owner.older ? { older: owner.older } : {}),
      seedVisual: async payload => { active = await app.seedCompactionVisual(owner.binding, payload); },
      tokensBefore: () => app.compactionTokensBefore(active), startSummary: async () => {
        await owner.waitHello();
        app.startBranchSummary(active);
      },
      observedEvents: () => [...events], // Existing passive records only; never emit or query SDK state.
      observedRuntimeFrames: () => [...runtimeFrames],
      observedBrowserErrors: () => [...browserErrors],
      observeDomTrace,
      observeHttpFailure: async () => {
        const rows: NativeCompactionHttpRow[] = [];
        for (let index = 0; index < httpRecords.length; index++) {
          const { row, body } = httpRecords[index]!;
          const result = await body;
          rows.push(result.ok ? { ...row, bodyState: "resolved", responseText: result.text } : { ...row, bodyState: "rejected" });
        }
        return { observedResponses: httpObserved, overflow: httpOverflow, rows, errors: [...httpErrors] };
      },
      drainAndVerify: async () => {
        const errors = [...failures, ...owner.failures];
        try { await app.compactionDrain(active, events); } catch (error) { errors.push(error); }
        // HTTP bodies are not awaited on success. Read only our DOM trace once
        // after the original oracle; passive failures/overflow remain failures.
        if (scenario === "compactionAnimation") {
          errors.push(...httpErrors);
          try { errors.push(...(await observeDomTrace()).errors); } catch (error) { errors.push(error); }
        }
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
  static async openRetryErrors(app: ScriptedProviderHostApp, page: Page): Promise<{ owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void> }> {
    const observed: RetryWire[] = []; const responses: Response[] = []; let failed = false; let manualCount = 0;
    const push = (row: RetryWire) => { if (observed.length >= 16) failed = true; else observed.push(row); };
    const owner = await this.openWith(app, page, "reset-only", async () => {
      const binding = await app.prepareRetryErrors();
      return { binding, beforeNavigate: async () => {
        page.on("websocket", socket => {
          const url = new URL(socket.url()); if (url.origin.replace(/^ws/, "http") !== app.listenerReceipt.origin || url.pathname !== "/ws") return;
          socket.on("framereceived", frame => {
            try {
              const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
              if (text.length > 128 * 1024) throw new Error("Retry native frame bound");
              const wire = record(JSON.parse(text)); if (wire.type !== "agent_event" || wire.sessionId !== binding.sessionId) return;
              const event = record(wire.event);
              if (event.type === "auto_retry_start" || event.type === "auto_retry_end") push({ kind: "retry", value: event });
              else if (event.type === "message_end" && record(event.message).role === "assistant") push({ kind: "assistant", value: event.message });
            } catch { failed = true; }
          });
        });
        page.on("request", request => {
          const url = new URL(request.url()); if (url.pathname !== "/api/session/retry") return;
          try {
            const body = record(request.postDataJSON()); manualCount++;
            if (url.origin !== app.listenerReceipt.origin || url.search || url.hash || request.method() !== "POST" || Object.keys(body).join(",") !== "sessionId" || body.sessionId !== binding.sessionId || manualCount !== 1) throw new Error("Retry manual request identity refused");
            push({ kind: "manual", value: true }); // Local observation of the actual request, NOT an emitted SDK event.
          } catch { failed = true; }
        });
        page.on("response", response => {
          if (new URL(response.url()).pathname !== "/api/session/retry") return;
          if (responses.length >= 1) failed = true; else responses.push(response);
        });
        page.on("requestfailed", request => { if (new URL(request.url()).pathname === "/api/session/retry") failed = true; });
      } };
    });
    return { owner, binding: owner.binding, drainAndVerify: async () => {
      // Entire proof is after the unchanged Reload/Retry/recovery UI oracles.
      await app.retryErrorsDrain(owner.binding);
      if (failed || owner.failures.length || manualCount !== 1 || responses.length !== 1) throw new Error("Retry actual browser lifecycle observation failed");
      const response = responses[0]!; const url = new URL(response.url()); const body = record(await response.json());
      if (url.origin !== app.listenerReceipt.origin || url.search || url.hash || response.request().method() !== "POST" || response.status() !== 202 || body.ok !== true || body.sessionId !== owner.binding.sessionId) throw new Error("Retry normal continuation response refused");
      if (failed || owner.failures.length || responses.length !== 1) throw new Error("Retry live observation changed");
      assertRetryWire(observed, { provider: PROVIDER, model: MODEL, api: API });
    } };
  }
  static async openMinimal(app: ScriptedProviderHostApp, page: Page, kind: "scroll" | "thinking"): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    if (kind !== "scroll" && kind !== "thinking") throw new Error("Unknown finite minimal profile");
    const owner = await this.openWith(app, page, "reset-only", async () => {
      const binding = kind === "scroll" ? await app.prepareMinimalScroll() : await app.prepareMinimalThinking();
      // Original reset boundary: fresh real app/SDK state and actual empty workers,
      // never a synthetic settlement_dependencies_changed event.
      await page.waitForTimeout(50);
      const response = await page.request.patch(`${app.listenerReceipt.origin}/api/settings`, { headers: app.mutationHeaders, data: { appearance: { density: "minimal" } } });
      expect(response.status()).toBe(200); await response.dispose();
      await page.route("**/api/settings", route => route.request().method() === "GET"
        ? route.fulfill({ json: { settings: { appearance: { density: "minimal" } } } }) : route.continue());
      return { binding, beforeNavigate: async () => { if (kind === "thinking") await page.emulateMedia({ reducedMotion: "reduce" }); } };
    });
    return { owner, binding: owner.binding, drainAndVerify: async () => {
      if (owner.failures.length) throw new Error("Minimal browser observation failed");
      if (kind === "scroll") await app.minimalScrollDrain(owner.binding);
      else await app.minimalThinkingDrain(owner.binding);
    } };
  }
  static async openGallery(app: ScriptedProviderHostApp, page: Page, kind: "composer" | "panning" | "retained-html"): Promise<{
    owner: ScriptedProviderPage; binding: Binding; htmlRequestCount(): number; drainAndVerify(): Promise<void>;
  }> {
    if (kind !== "composer" && kind !== "panning" && kind !== "retained-html") throw new Error("Unknown finite gallery profile");
    const scenario = kind === "composer" ? "galleryComposer" : kind === "panning" ? "galleryPanning" : "galleryRetainedHtml";
    const responses: Array<{ resource: "png" | "report" | "html-fetch" | "html-document"; response: Response }> = []; const uploads: Response[] = [];
    let overflow = false; let failed = false; let htmlRequests = 0;
    const owner = await this.openWith(app, page, "markdown", async () => {
      const binding = await app.prepareGallery(scenario);
      return { binding, beforeNavigate: async () => {
        if (kind === "retained-html") page.on("request", request => {
          if (!retainedHtmlPathCandidate(new URL(request.url()).pathname)) return;
          try {
            retainedHtmlRequestKind(app.listenerReceipt.origin, binding.sessionId, request.url(), request.method(), request.resourceType());
            htmlRequests++;
            if (!Number.isSafeInteger(htmlRequests)) failed = true;
          } catch { failed = true; }
        });
        page.on("requestfailed", request => {
          const path = new URL(request.url()).pathname;
          if (path.endsWith("/e2e-test.png") || path.endsWith("/report.md") || path === "/api/attachments" && request.method() === "POST") failed = true;
          if (kind === "retained-html" && retainedHtmlPathCandidate(path)) {
            try {
              // A native document attempt is only counted, not asserted loaded.
              if (retainedHtmlRequestKind(app.listenerReceipt.origin, binding.sessionId, request.url(), request.method(), request.resourceType()) === "fetch") failed = true;
            } catch { failed = true; }
          }
        });
        page.on("response", response => {
          const url = new URL(response.url());
          if (url.pathname === "/api/attachments" && response.request().method() === "POST") {
            if (uploads.length >= 1) { overflow = true; return; }
            uploads.push(response); return; // Actual upload, never synthesized or sent to the model.
          }
          let resource: "png" | "report" | "html-fetch" | "html-document" | undefined = url.pathname.endsWith("/e2e-test.png") ? "png" : url.pathname.endsWith("/report.md") ? "report" : undefined;
          if (kind === "retained-html" && retainedHtmlPathCandidate(url.pathname)) {
            try {
              const type = retainedHtmlRequestKind(app.listenerReceipt.origin, binding.sessionId, response.url(), response.request().method(), response.request().resourceType());
              resource = type === "fetch" ? "html-fetch" : "html-document";
            } catch { failed = true; return; }
          }
          if (!resource) return; // Empty WEBM: DOM/navigation oracle only; no media-transfer claim.
          if (responses.length >= 8) { overflow = true; return; }
          responses.push({ resource, response }); // Retain every native match, including repeats.
        });
      } };
    });
    return { owner, binding: owner.binding, htmlRequestCount: () => htmlRequests, drainAndVerify: async () => {
      if (overflow || failed || owner.failures.length || uploads.length !== (kind === "composer" ? 1 : 0)) throw new Error("Gallery receive/upload bound failed");
      const uploaded: unknown[] = [];
      for (const response of uploads) {
        const url = new URL(response.url()); const request = response.request();
        if (url.origin !== app.listenerReceipt.origin || url.pathname !== "/api/attachments" || url.hash || response.status() !== 201 || request.method() !== "POST"
          || [...url.searchParams.keys()].sort().join(",") !== "mediaType,name,sessionId" || url.searchParams.get("sessionId") !== owner.binding.sessionId
          || url.searchParams.get("name") !== "composer.png" || url.searchParams.get("mediaType") !== "image/png") throw new Error("Gallery native upload route/source refused");
        uploaded.push(record(await response.json()).attachment);
      }
      await app.galleryDrain(owner.binding, uploaded);
      const assertMembers = () => {
        if (overflow || failed) throw new Error("Gallery native resource overflow/failure");
        assertGalleryResources(scenario, responses.map(item => item.resource));
      };
      assertMembers();
      for (const { resource, response } of responses) {
        assertMembers();
        if (resource === "html-document") {
          // Exact native route/type was checked above. This is request-count
          // evidence ONLY, not Doc200, completed transfer or cancellation-success.
          continue;
        }
        if (response.request().method() !== "GET") throw new Error("Gallery artifacts require native GET");
        const url = new URL(response.url()); const filename = resource === "png" ? "e2e-test.png" : resource === "html-fetch" ? "preview.html" : "report.md";
        if (url.origin !== app.listenerReceipt.origin || url.search || url.hash || url.pathname !== `/api/session-artifacts/${owner.binding.sessionId}/${filename}`) throw new Error("Gallery native scoped resource route refused");
        const media = (response.headers()["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
        if (response.status() !== 200 || media !== (resource === "png" ? "image/png" : resource === "html-fetch" ? "text/html" : "text/markdown")) throw new Error("Gallery native artifact headers refused");
        const bytes = await response.body();
        if (resource === "png") assertImageArtifactResponse(app.listenerReceipt.origin, owner.binding.sessionId, response.url(), response.status(), response.headers()["content-type"] ?? "", bytes);
        else if (resource === "html-fetch") assertHtmlArtifactResponse(app.listenerReceipt.origin, owner.binding.sessionId, { policy: "ActualSessionScopedHtmlBody", method: "GET", url: response.url(), status: response.status(), mediaType: response.headers()["content-type"] ?? "", bytes });
        else assertReportArtifactResponse(app.listenerReceipt.origin, owner.binding.sessionId, { policy: "ActualSessionScopedReportBody", method: "GET", url: response.url(), status: response.status(), mediaType: response.headers()["content-type"] ?? "", bytes });
        assertMembers();
      }
      if (overflow || failed || owner.failures.length || uploads.length !== uploaded.length) throw new Error("Gallery live receive ledger changed");
      assertMembers();
    } };
  }
  static async openInlineArtifact(app: ScriptedProviderHostApp, page: Page, kind: InlineArtifactKind): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(download?: Download): Promise<void>;
  }> {
    const responses: Response[] = []; const requests: Request[] = []; let failed = false; let primary: unknown;
    const fail = (cause: unknown) => { if (!failed) primary = cause; failed = true; };
    const limit = inlineArtifactLimit(kind);
    const owner = await this.openWith(app, page, "markdown", async () => {
      const binding = kind === "markdown" ? await app.prepareReportArtifact() : kind === "image" ? await app.prepareImageArtifact()
        : kind === "video" ? await app.prepareVideoArtifact() : await app.prepareAudioArtifact();
      const inspect = (request: Request) => {
        assertInlineArtifactRoute(app.listenerReceipt.origin, binding.sessionId, kind, request.url(), request.method());
        if ((kind === "audio" || kind === "video") && !["media", "fetch"].includes(request.resourceType())) throw new Error("Unexpected inline media request kind");
      };
      return { binding, beforeNavigate: async () => {
        page.on("request", request => {
          if (!inlineArtifactCandidate(new URL(request.url()).pathname)) return;
          try { inspect(request); if (requests.length >= limit) throw new Error("Inline request cap"); requests.push(request); } catch (error) { fail(error); }
        });
        page.on("response", response => {
          if (!inlineArtifactCandidate(new URL(response.url()).pathname)) return;
          try { inspect(response.request()); if (responses.length >= limit) throw new Error("Inline response cap"); responses.push(response); } catch (error) { fail(error); }
        });
        page.on("requestfailed", request => {
          if (!inlineArtifactCandidate(new URL(request.url()).pathname)) return;
          try { inspect(request); if (kind === "markdown" || kind === "image" || request.resourceType() === "fetch") fail(new Error(`Inline native ${kind}/${request.resourceType()} request failed: ${request.failure()?.errorText ?? "unknown failure"}`)); }
          catch (error) { fail(error); }
          // Native media preload cancellation is only an observation, never completed bytes/status evidence.
        });
      } };
    });
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(page.locator("#connectionStatus")).toBeHidden();
    return { owner, binding: owner.binding, drainAndVerify: async download => {
      if (kind === "markdown") await app.reportArtifactDrain(owner.binding);
      else if (kind === "image") await app.imageArtifactDrain(owner.binding);
      else if (kind === "video") await app.videoArtifactDrain(owner.binding);
      else await app.audioArtifactDrain(owner.binding);
      const live = () => {
        if (failed || owner.failures.length || requests.length > limit || responses.length > limit) {
          throw new Error(`Inline passive route/receive failure (${kind}; requests=${requests.length}, responses=${responses.length}, ownerFailures=${owner.failures.length})`, { cause: failed ? primary : owner.failures[0] });
        }
      };
      live();
      if (kind === "audio") {
        if (!download || !download.url().startsWith(`blob:${app.listenerReceipt.origin}/`) || download.suggestedFilename() !== "e2e-audio-artifact.mp3" || await download.failure() !== null) throw new Error("Actual native audio blob download refused");
        const stream = await download.createReadStream(); if (!stream) throw new Error("Native download stream missing");
        const chunks: Buffer[] = []; let length = 0;
        for await (const chunk of stream) { const bytes = Buffer.from(chunk); length += bytes.length; if (length > 3) throw new Error("Native download exceeds canonical three bytes"); chunks.push(bytes); }
        assertAudioDownloadBytes(Buffer.concat(chunks)); live();
      } else if (download) throw new Error("Unexpected inline download");
      let completed = 0; live();
      for (let index = 0; index < responses.length; index++) {
        live(); const response = responses[index]!; const request = response.request();
        assertInlineArtifactRoute(app.listenerReceipt.origin, owner.binding.sessionId, kind, response.url(), request.method());
        if (kind === "video" || kind === "audio") {
          if (!["media", "fetch"].includes(request.resourceType())) throw new Error("Inline media live membership refused");
          if (request.resourceType() === "media") continue; // No preload body/status/decoder/playback assertion.
          if (kind !== "audio") throw new Error("Unexpected video fetch");
          const bytes = await response.body(); live();
          assertAudioDownloadBody(app.listenerReceipt.origin, owner.binding.sessionId, response.url(), request.method(), response.status(), response.headers()["content-type"] ?? "", bytes); completed++;
        } else {
          const bytes = await response.body(); live();
          if (kind === "image") assertImageArtifactResponse(app.listenerReceipt.origin, owner.binding.sessionId, response.url(), response.status(), response.headers()["content-type"] ?? "", bytes);
          else assertReportArtifactResponse(app.listenerReceipt.origin, owner.binding.sessionId, { policy: "ActualSessionScopedReportBody", method: "GET", url: response.url(), status: response.status(), mediaType: response.headers()["content-type"] ?? "", bytes });
          completed++;
        }
      }
      live(); if (kind !== "video" && completed === 0) throw new Error("Positive native inline fetch/PNG/report proof missing");
      live();
    } };
  }
  static async openImageArtifact(app: ScriptedProviderHostApp, page: Page): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    const responses: Response[] = []; let overflow = false;
    const owner = await this.openWith(app, page, "markdown", async () => ({
      binding: await app.prepareImageArtifact(), beforeNavigate: async () => {
        page.on("response", response => {
          const url = new URL(response.url());
          if (!url.pathname.endsWith("/e2e-test.png")) return;
          if (responses.length >= 4) { overflow = true; return; }
          responses.push(response); // Passive only. No body join/wait before old UI oracles.
        });
      },
    }));
    return { owner, binding: owner.binding, drainAndVerify: async () => {
      await app.imageArtifactDrain(owner.binding);
      if (overflow || responses.length === 0) throw new Error("Missing/bounded actual browser PNG observation");
      for (const response of responses) {
        if (response.request().method() !== "GET") throw new Error("Image artifact must be a native GET");
        assertImageArtifactResponse(app.listenerReceipt.origin, owner.binding.sessionId, response.url(), response.status(),
          response.headers()["content-type"] ?? "", await response.body());
      }
    } };
  }

  static async openReportArtifact(app: ScriptedProviderHostApp, page: Page, expectedResources: ReportArtifactResources): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    if (expectedResources !== "report" && expectedResources !== "report-and-html") throw new Error("Unknown finite report resource expectation");
    return this.openReportFamily(app, page, expectedResources);
  }

  static async openReportHistoryArtifact(app: ScriptedProviderHostApp, page: Page): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    return this.openReportFamily(app, page, "report-history");
  }

  static async openLongReportArtifact(app: ScriptedProviderHostApp, page: Page): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    return this.openReportFamily(app, page, "long-report");
  }

  static async openHtmlArtifact(app: ScriptedProviderHostApp, page: Page): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    return this.openReportFamily(app, page, "html-artifact");
  }

  private static async openReportFamily(app: ScriptedProviderHostApp, page: Page, expectedResources: ReportFamilyMode): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    const responseLimit = reportFamilyResponseLimit(expectedResources);
    const responses: Array<{ resource: ReportFamilyResource; response: Response; row: ReportReceiveRow }> = []; let overflow = false;
    const ledger: ReportReceiveLedger = { phase: "observing", observedCapped: 0, responseLimit, overflow: false, currentAwait: null, lastCompleted: null, rows: [] };
    reportReceiveLedgers.set(page, ledger);
    const requests = new WeakMap<Request, ReportReceiveRow>();
    const owner = await this.openWith(app, page, "markdown", async () => {
      const binding = expectedResources === "html-artifact" ? await app.prepareHtmlArtifact()
        : expectedResources === "long-report" ? await app.prepareLongReportArtifact() : await app.prepareReportArtifact();
      return { binding, beforeNavigate: async () => {
        page.on("requestfinished", request => { const row = requests.get(request); if (row) row.finishedObserved = true; });
        page.on("requestfailed", request => { const row = requests.get(request); if (row) row.failedObserved = true; });
        page.on("response", response => {
          const url = new URL(response.url());
          const resource = url.pathname.endsWith("/long-report.md") ? "long-report" : url.pathname.endsWith("/report.md") ? "report"
            : url.pathname.endsWith("/preview.html") ? (expectedResources === "html-artifact" ? "inline-html"
              : expectedResources === "report-and-html" || expectedResources === "long-report" ? "html" : undefined) : undefined;
          if (!resource) return;
          ledger.observedCapped = Math.min(responseLimit + 1, ledger.observedCapped + 1);
          if (responses.length >= responseLimit) { overflow = true; ledger.overflow = true; return; }
          const media = (response.headers()["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
          const status = response.status(); const request = response.request();
          const route = resource === "inline-html" ? htmlArtifactRouteFacts(app.listenerReceipt.origin, binding.sessionId, response.url())
            : resource === "long-report" ? longReportArtifactRouteFacts(app.listenerReceipt.origin, binding.sessionId, response.url())
            : reportArtifactRouteFacts(resource, app.listenerReceipt.origin, binding.sessionId, response.url());
          const row: ReportReceiveRow = { index: responses.length, resource, status: Number.isInteger(status) && status >= 0 && status <= 599 ? status : -1,
            mime: media === "text/markdown" ? "markdown" : media === "text/html" ? "html" : media ? "other" : "missing",
            get: request.method() === "GET", ...route,
            finishedObserved: false, failedObserved: false, body: resource === "html" ? "not-required-by-contract" : "not-started" };
          ledger.rows.push(row); requests.set(request, row);
          responses.push({ resource, response, row }); // No body read before original UI oracles.
        });
      } };
    });
    return { owner, binding: owner.binding, drainAndVerify: async () => {
      ledger.phase = "host-drain";
      if (expectedResources === "html-artifact") await app.htmlArtifactDrain(owner.binding);
      else if (expectedResources === "long-report") await app.longReportArtifactDrain(owner.binding);
      else await app.reportArtifactDrain(owner.binding);
      ledger.phase = "resource-check";
      if (overflow) throw new Error("Finite report response observation bound");
      assertReportFamilyResources(expectedResources, responses.map(item => item.resource));
      for (const { resource, response, row } of responses) {
        if (overflow) throw new Error("Finite report response observation bound");
        assertReportFamilyMember(expectedResources, resource); // Live rows may append across body awaits.
        const method = response.request().method();
        if (resource !== "html" && method !== "GET") throw new Error("Report artifact must be a native GET");
        const url = response.url(); const status = response.status(); const media = response.headers()["content-type"] ?? "";
        if (resource === "html") {
          ledger.phase = "header-check";
          try {
            assertReportArtifactResponse(app.listenerReceipt.origin, owner.binding.sessionId,
              { policy: "AppWorkspaceUnscopedHtmlHeaders", method, url, status, mediaType: media });
          } catch (cause) { throw new Error(`Report header check failed; resource=html; index=${row.index}; status=${row.status}`, { cause }); }
          // Original iframe sandbox -> Back does not require a completed HTML body.
          // Host drain above proves only cooperative same-workspace owned file integrity.
          continue;
        }
        if (!row.routeMatches) throw new Error(`Finite artifact route refused before body join; resource=${resource}; policy=${row.policy}`);
        // Full bodies (including inline HTML) are joined only after old UI oracles.
        ledger.phase = "body-read"; ledger.currentAwait = row.index; row.body = "pending";
        let bytes: Awaited<ReturnType<Response["body"]>>;
        try { bytes = await response.body(); row.body = "resolved"; ledger.lastCompleted = row.index; ledger.currentAwait = null; }
        catch (cause) { row.body = "rejected"; ledger.currentAwait = null; throw new Error(`Report body read failed; resource=${resource}; index=${row.index}; status=${row.status}`, { cause }); }
        if (overflow) throw new Error("Finite report response observation bound");
        assertReportFamilyMember(expectedResources, resource);
        ledger.phase = "byte-check";
        if (resource === "inline-html") assertHtmlArtifactResponse(app.listenerReceipt.origin, owner.binding.sessionId,
          { policy: "ActualSessionScopedHtmlBody", method, url, status, mediaType: media, bytes });
        else if (resource === "long-report") assertLongReportArtifactResponse(app.listenerReceipt.origin, owner.binding.sessionId,
          { policy: "ActualSessionScopedLongReportBody", method, url, status, mediaType: media, bytes });
        else assertReportArtifactResponse(app.listenerReceipt.origin, owner.binding.sessionId,
          { policy: "ActualSessionScopedReportBody", method, url, status, mediaType: media, bytes });
      }
      if (overflow) throw new Error("Finite report response observation bound");
      assertReportFamilyResources(expectedResources, responses.map(item => item.resource));
      ledger.phase = "done"; // Proof checkpoint only; not a claim about later page traffic.
    } };
  }

  static async prepareRecommendedAddons(app: ScriptedProviderHostApp, page: Page): Promise<{
    binding: Binding; drainAndVerify(sceneSessionIds: readonly string[]): Promise<void>;
  }> {
    type BodyCapture = { ok: true; bytes: Buffer } | { ok: false; error: unknown };
    const responses: Array<{ response: Response; sessionId: string; body: Promise<BodyCapture> }> = [];
    const failures: unknown[] = [];
    const limit = reportFamilyResponseLimit("html-artifact");
    let overflow = false;
    const candidate = (url: URL) => {
      let path: string;
      try { path = decodeURIComponent(url.pathname); } catch { return /\/api\/(?:session-artifacts|artifacts)\//.test(url.pathname); }
      return /\/api\/(?:session-artifacts\/[^/]+|artifacts)\//.test(path) && /\.html$/i.test(path);
    };
    const validate = (binding: Binding, response: Response, sessionId: string) => {
      if (!app.isRecommendedAddonsOwnedSession(binding, sessionId)
        || !htmlArtifactRouteFacts(app.listenerReceipt.origin, sessionId, response.url()).routeMatches
        || response.request().method() !== "GET" || response.status() !== 200
        || (response.headers()["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() !== "text/html")
        throw new Error("Recommended add-ons actual scoped HTML route/owner/headers refused");
    };
    const owner = await this.openWith(app, page, "visual", async () => {
      const binding = await app.prepareRecommendedAddons();
      return { binding, ownsAdditionalSession: id => app.isRecommendedAddonsOwnedSession(binding, id), beforeNavigate: async () => {
        page.on("requestfailed", request => {
          if (candidate(new URL(request.url()))) failures.push(new Error("Recommended add-ons selected HTML request failed"));
        });
        page.on("response", response => {
          const url = new URL(response.url());
          if (!candidate(url)) return;
          if (responses.length >= limit) { overflow = true; return; }
          const match = /^\/api\/session-artifacts\/([^/]+)\/preview\.html$/.exec(url.pathname);
          const sessionId = match?.[1] ?? "";
          let body: Promise<BodyCapture>;
          try {
            validate(binding, response, sessionId);
            // Capture the existing native body while its document still owns the
            // protocol resource. Never await or gate any original UI action here.
            body = response.body().then<BodyCapture, BodyCapture>(
              bytes => ({ ok: true, bytes }), error => ({ ok: false, error }),
            );
          } catch (error) {
            failures.push(error);
            body = Promise.resolve({ ok: false, error });
          }
          responses.push({ response, sessionId, body }); // Join/verify only after all five scenes finish.
        });
      } };
    }, false);
    const check = () => {
      if (overflow || owner.failures.length || failures.length) {
        const errors = [...owner.failures, ...failures];
        throw new AggregateError(errors,
          `Recommended add-ons native HTML observation failed/bounded; owner=${owner.failures.length}; collector=${failures.length}; responses=${responses.length}; overflow=${overflow}`,
          { cause: errors[0] });
      }
    };
    return { binding: owner.binding, drainAndVerify: async sceneSessionIds => {
      check();
      await app.recommendedAddonsDrain(owner.binding, sceneSessionIds);
      check();
      if (!responses.length) throw new Error("Recommended add-ons missing positive actual HTML response");
      for (let index = 0; index < responses.length; index++) {
        const { response, sessionId, body } = responses[index]!;
        check(); validate(owner.binding, response, sessionId);
        const captured = await body;
        check(); validate(owner.binding, response, sessionId);
        if (!captured.ok) throw new Error(`Recommended add-ons native HTML body capture failed (row=${index}, type=${response.request().resourceType()}, status=${response.status()})`, { cause: captured.error });
        assertHtmlArtifactResponse(app.listenerReceipt.origin, sessionId, {
          policy: "ActualSessionScopedHtmlBody", method: response.request().method(), url: response.url(),
          status: response.status(), mediaType: response.headers()["content-type"] ?? "", bytes: captured.bytes,
        });
      }
      check();
      for (const { response, sessionId } of responses) validate(owner.binding, response, sessionId);
    } };
  }

  static async prepareNativeTools(app: ScriptedProviderHostApp, page: Page, kind: NativeToolKind): Promise<{
    binding: Binding; older?: Binding; release?: Binding; git?: Binding;
    readPath: string; editPath: string; observeSubmitFailure(): Promise<NativeSubmitFailureObservation>; drainAndVerify(): Promise<void>;
  }> {
    const visual = kind === "visualTool" || kind === "hero" || kind === "diffReview";
    const responses: Response[] = [];
    const promptResponses: Response[] = [];
    let observedPromptResponses = 0;
    const failures: unknown[] = [];
    let release: Binding | undefined, git: Binding | undefined;
    const owner = await this.openWith(app, page, visual ? "visual" : kind === "activity" ? "reset-only" : "markdown", async () => {
      const prepared = await app.prepareNativeToolScenario(kind);
      release = prepared.roles?.release; git = prepared.roles?.git;
      return { binding: prepared.binding, older: prepared.older ?? prepared.roles?.older,
        ownsAdditionalSession: id => app.isNativeToolOwnedSession(prepared.binding, id),
        beforeNavigate: async () => {
          page.on("response", response => {
            const url = new URL(response.url());
            if (visual && url.origin === app.listenerReceipt.origin && url.pathname === "/api/prompt" && response.request().method() === "POST") {
              observedPromptResponses += 1;
              if (observedPromptResponses === 3) failures.push(new Error("Native submit observation response bound exceeded"));
              if (promptResponses.length < 2) promptResponses.push(response); // Handles only, never pre-oracle body reads.
              return;
            }
            if (url.origin !== app.listenerReceipt.origin || url.pathname !== "/api/sessions/new" || response.request().method() !== "POST") return;
            if (!visual || !response.ok() || responses.length >= 1) { failures.push(new Error("Native tools actual New response status/count refused")); return; }
            responses.push(response); // Original helpers own the wait/actions; join only post-oracle.
          });
        },
      };
    }, false);
    return { binding: owner.binding, older: owner.older, release, git,
      readPath: nativeToolPaths.read, editPath: nativeToolPaths.edit,
      observeSubmitFailure: async () => {
        // Failure-only caller: inspect only responses already observed from the
        // original requests. Zero responses does not prove no request was sent.
        const captured = [...promptResponses];
        const result: NativeSubmitFailureObservation = { observedResponses: observedPromptResponses, responses: [], errors: [] };
        if (observedPromptResponses > 2) result.errors.push(new Error("Native submit observation response bound exceeded"));
        const bounded = (value: string, field: string) => {
          if (value.length > 131072 || Buffer.byteLength(value, "utf8") > 131072)
            throw new Error(`Native submit observation ${field} exceeds UTF16/UTF8 bound`);
          return value;
        };
        for (const response of captured) {
          const request = response.request();
          const row: NativeSubmitFailureObservation["responses"][number] = {
            pathname: new URL(response.url()).pathname, status: response.status(), method: request.method(),
          };
          result.responses.push(row);
          try {
            const payload = request.postData();
            row.requestPayload = payload === null ? null : bounded(payload, "request payload");
          } catch (error) { result.errors.push(error); }
          try { row.responseText = bounded(await response.text(), "response body"); }
          catch (error) { result.errors.push(error); }
        }
        return result;
      },
      drainAndVerify: async () => {
        const check = () => {
          const errors = [...owner.failures, ...failures];
          if (errors.length) throw new AggregateError(errors, "Native tools browser ownership/New observation failed", { cause: errors[0] });
        };
        check();
        if (responses.length !== (visual ? 1 : 0)) throw new Error("Native tools actual New response join missing");
        for (const response of responses) {
          const payload: unknown = await response.json();
          check();
          await app.recordNativeToolNew(owner.binding, payload);
        }
        await app.nativeToolDrain(owner.binding);
        check();
      },
    };
  }

  static async prepareWebsiteStory(app: ScriptedProviderHostApp, page: Page): Promise<{
    binding: Binding; older: Binding; drainAndVerify(): Promise<void>;
  }> {
    // Original global setup precedes tablet skip; the copied helper owns the
    // sole navigation/real UI renames. One owner admits exactly two real roles.
    const owner = await this.openWith(app, page, "visual", async () => {
      const { binding, older } = await app.prepareWebsiteStory();
      return { binding, older, ownsAdditionalSession: id => app.isWebsiteStoryOwnedSession(binding, id) };
    }, false);
    if (!owner.older) throw new Error("Website story actual older role missing");
    const older = owner.older;
    return { binding: owner.binding, older, drainAndVerify: async () => {
      if (owner.failures.length) throw new AggregateError(owner.failures, "Website story browser ownership failed", { cause: owner.failures[0] });
      await app.websiteStoryDrain(owner.binding, older);
    } };
  }

  static async prepareVisual(app: ScriptedProviderHostApp, page: Page, kind: "mermaid" | "quote" | "queues" | "recovery"): Promise<{
    binding: Binding; bindNewSession(): Promise<void>; drainAndVerify(): Promise<void>;
  }> {
    if (kind !== "mermaid" && kind !== "quote" && kind !== "queues" && kind !== "recovery") throw new Error("Unknown finite visual profile");
    const scenario = kind === "mermaid" ? "visualMermaid" : kind === "quote" ? "visualQuote" : kind === "recovery" ? "visualRecovery" : "visualQueue";
    const responses: unknown[] = []; const pending: Promise<void>[] = []; const failures: unknown[] = []; let joined = false;
    const observed: RecoveryWire[] = []; let collecting = true;
    const owner = await this.openWith(app, page, "visual", async () => {
      const binding = await app.prepareVisual(scenario);
      return { binding, ownsAdditionalSession: id => app.isVisualOwnedSession(binding, id), beforeNavigate: async () => {
        if (kind === "recovery") {
          page.on("websocket", socket => {
            const url = new URL(socket.url()); if (url.origin.replace(/^ws/, "http") !== app.listenerReceipt.origin || url.pathname !== "/ws") return;
            socket.on("framereceived", frame => {
              if (!collecting) return;
              try {
                const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
                if (Buffer.byteLength(text) > 128 * 1024) throw new Error("Recovery native frame bound");
                const wire = record(JSON.parse(text)); if (wire.type !== "agent_event") return;
                const event = record(wire.event);
                if (event.type !== "auto_retry_start" && event.type !== "auto_retry_end" && !(event.type === "message_end" && record(event.message).role === "assistant")) return;
                if (observed.length >= 10 || typeof wire.sessionId !== "string") throw new Error("Recovery native observation bound/owner");
                observed.push({ sessionId: wire.sessionId, event });
              } catch (error) { if (!failures.length) failures.push(error); }
            });
          });
          page.on("request", request => {
            if (new URL(request.url()).pathname === "/api/session/retry" && !failures.length) failures.push(new Error("Recovery visual case must not manually continue"));
          });
        }
        page.on("response", response => {
          const url = new URL(response.url());
          if (url.origin !== app.listenerReceipt.origin || url.pathname !== "/api/sessions/new" || response.request().method() !== "POST") return;
          if (!response.ok() || url.search || responses.length !== 0) { failures.push(new Error("Visual actual New response bound/status")); return; }
          responses.push(undefined);
          pending.push(response.json().then(value => { responses[0] = value; }).catch(error => { failures.push(error); }));
        });
      } };
    }, false);
    return { binding: owner.binding, bindNewSession: async () => {
      await Promise.all([...pending]);
      if (joined || failures.length || responses.length !== 1 || owner.failures.length) throw new Error("Visual actual New ownership observation incomplete");
      await app.bindVisualNewSession(owner.binding, responses[0]); joined = true;
    }, drainAndVerify: async () => {
      if (!joined || failures.length || responses.length !== 1 || owner.failures.length) throw new Error("Visual ownership changed");
      await app.visualDrain(owner.binding);
      if (kind === "recovery") {
        const created = app.control.visualRegistry()?.created?.sessionId;
        if (!created || failures.length || owner.failures.length) throw new Error("Recovery actual browser source observation");
        assertRecoveryWire(observed, created, { provider: PROVIDER, model: MODEL, api: API }); collecting = false;
      }
    } };
  }
  static async openScreenshots(app: ScriptedProviderHostApp, page: Page): Promise<{
    binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    // The original native fetch('/api/messages') resolves the initial session.
    // Bind that real initial SDK session rather than rewriting the fetch/route.
    const owner = await this.openWith(app, page, "reset-only", async () => ({ binding: await app.prepareScreenshots() }));
    return { binding: owner.binding, drainAndVerify: async () => {
      if (owner.failures.length) throw new AggregateError(owner.failures, "Screenshots browser ownership failed", { cause: owner.failures[0] });
      await app.nextFourDrain(owner.binding);
    } };
  }

  static async prepareQuietElapsed(app: ScriptedProviderHostApp, page: Page): Promise<{
    binding: Binding; older: Binding; drainAndVerify(): Promise<void>;
  }> {
    const hellos: QuietHello[] = []; const events: QuietEvent[] = []; const failures: unknown[] = [];
    let inputRequest: Request | undefined; let stopRequest: Request | undefined; let inputs = 0; let stops = 0;
    // Original global reset/settings, then body-level desktop skip. No prompt or navigation here.
    const owner = await this.openWith(app, page, "markdown", async () => {
      const { binding, older } = await app.prepareQuietElapsed();
      return { binding, older, beforeNavigate: async () => {
        page.on("request", request => {
          const url = new URL(request.url());
          if (url.origin !== app.listenerReceipt.origin || request.method() !== "POST") return;
          try {
            if (url.pathname === "/api/prompt") {
              const body = record(request.postDataJSON()); inputs++;
              if (inputs !== 1 || body.sessionId !== binding.sessionId || body.message !== "quiet runtime") throw new Error("Quiet one original native prompt refused");
              inputRequest = request; // Native network epoch is joined after the original oracle, not callback-delivery time.
            } else if (url.pathname === "/api/abort") {
              const body = record(request.postDataJSON()); stops++;
              if (stops !== 1 || body.sessionId !== binding.sessionId) throw new Error("Quiet original native Stop refused");
              stopRequest = request;
            }
          } catch (error) { failures.push(error); }
        });
        page.on("websocket", socket => {
          const url = new URL(socket.url());
          if (url.origin.replace(/^ws/, "http") !== app.listenerReceipt.origin || url.pathname !== "/ws") return;
          socket.on("framereceived", frame => {
            try {
              const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
              if (text.length > 128 * 1024) throw new Error("Quiet native frame bound");
              const wire = record(JSON.parse(text)); const receivedAt = Date.now();
              if (wire.type === "hello") {
                if (hellos.length >= 4) throw new Error("Quiet original navigation hello bound");
                hellos.push({ receivedAt, payload: wire });
              } else if (wire.type === "agent_event" && wire.sessionId === binding.sessionId) {
                if (events.length >= 16) throw new Error("Quiet native event bound");
                events.push({ receivedAt, payload: wire });
              }
            } catch (error) { failures.push(error); }
          });
        });
      } };
    }, false);
    if (!owner.older) throw new Error("Quiet actual older role missing");
    const older = owner.older;
    return { binding: owner.binding, older, drainAndVerify: async () => {
      await app.quietElapsedDrain(owner.binding, older);
      const errors: unknown[] = [...owner.failures, ...failures];
      if (inputs !== 1 || stops !== 1 || !inputRequest || !stopRequest || owner.helloSessionId !== owner.binding.sessionId) {
        errors.push(new Error(`Quiet native browser ownership/input/Stop mismatch (inputs=${inputs}, stops=${stops}, inputRequest=${!!inputRequest}, stopRequest=${!!stopRequest}, currentHello=${owner.helloSessionId === owner.binding.sessionId})`));
      }
      // Public browser/network epoch timestamps, NOT Node request-callback delivery times.
      // These completed native requests can be read without any added action or wait.
      const inputAt = inputRequest?.timing().startTime; const stopAt = stopRequest?.timing().startTime;
      if (typeof inputAt !== "number" || !Number.isFinite(inputAt) || inputAt <= 0 || typeof stopAt !== "number" || !Number.isFinite(stopAt) || stopAt <= 0) {
        errors.push(new Error("Quiet native HTTP request start epochs unavailable after original Stop oracle"));
      }
      if (errors.length) throw new AggregateError(errors, "Quiet native browser ownership/input/Stop observation failed", { cause: errors[0] });
      assertQuietObservations(owner.binding.sessionId, older.sessionId, inputAt!, stopAt!, hellos, events);
    } };
  }

  static async prepareRunningTimer(app: ScriptedProviderHostApp, page: Page): Promise<{
    binding: Binding; older: Binding; drainAndVerify(): Promise<void>;
  }> {
    // Original global reset/settings precede the body-level desktop skip.
    // No navigation: the original body owns goto/reload/role switches.
    const events: unknown[] = [];
    const refreshes: RunningTimerRefresh[] = [];
    const pending: Promise<void>[] = [];
    const failures: unknown[] = [];
    const phases = new WeakMap<Request, "reload" | "return">();
    let currentVisits = 0;
    const owner = await this.openWith(app, page, "markdown", async () => {
      const { binding, older } = await app.prepareRunningTimer();
      return { binding, older, beforeNavigate: async () => {
        page.on("request", request => {
          const url = new URL(request.url());
          if (url.origin !== app.listenerReceipt.origin) return;
          if (request.isNavigationRequest() && request.frame() === page.mainFrame()
            && url.pathname === "/" && url.searchParams.get("sessionId") === binding.sessionId) currentVisits += 1;
          if (url.pathname === "/api/messages" && request.method() === "GET"
            && url.searchParams.get("sessionId") === binding.sessionId) {
            if (currentVisits === 2) phases.set(request, "reload");
            else if (currentVisits === 3) phases.set(request, "return");
          }
        });
        page.on("response", response => {
          const phase = phases.get(response.request());
          if (!phase) return;
          if (!response.ok() || refreshes.length >= 16) { failures.push(new Error("Running timer native refresh status/count")); return; }
          const row: RunningTimerRefresh = { phase, sessionId: new URL(response.url()).searchParams.get("sessionId") || "", payload: undefined };
          const slot = refreshes.length;
          refreshes.push(row);
          // Passive parse only; never joined until after every original oracle.
          pending.push(response.json().then(payload => { refreshes[slot] = { ...row, payload }; }).catch(error => { failures.push(error); }));
        });
        page.on("websocket", socket => {
          const url = new URL(socket.url());
          if (url.origin.replace(/^ws/, "http") !== app.listenerReceipt.origin || url.pathname !== "/ws") return;
          socket.on("framereceived", frame => {
            try {
              const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
              if (text.length > 128 * 1024) throw new Error("Running timer frame bound");
              const wire = record(JSON.parse(text));
              if (wire.type !== "agent_event" || wire.sessionId !== binding.sessionId) return;
              const event = record(wire.event);
              if (event.toolName !== "read" || (event.type !== "tool_execution_start" && event.type !== "tool_execution_end")) return;
              if (events.length >= 2) throw new Error("Running timer native tool event bound");
              events.push(wire); // Full native envelope, not a reconstructed event.
            } catch (error) { failures.push(error); }
          });
        });
      } };
    }, false);
    if (!owner.older) throw new Error("Running timer actual older role missing");
    const older = owner.older;
    return { binding: owner.binding, older, drainAndVerify: async () => {
      await app.runningTimerDrain(owner.binding, older);
      await Promise.all([...pending]);
      if (owner.failures.length || failures.length) {
        const errors = [...owner.failures, ...failures];
        throw new AggregateError(errors, `Running timer browser ownership/observation failed (events=${events.length}, refreshes=${refreshes.length})`, { cause: errors[0] });
      }
      const history = record(await app.messages(owner.binding.sessionId));
      if (!Array.isArray(history.messages)) throw new Error("Running timer final native history missing");
      const assistant = history.messages.map(record).find(message => message.role === "assistant");
      if (typeof assistant?.entryId !== "string") throw new Error("Running timer actual assistant entry missing");
      assertRunningTimerObservations(owner.binding.sessionId, assistant.entryId, events, refreshes,
        { provider: PROVIDER, model: MODEL, api: API });
    } };
  }

  static async prepareSanitizedStream(app: ScriptedProviderHostApp, page: Page): Promise<{ binding: Binding; drainAndVerify(): Promise<void> }> {
    const events: unknown[] = []; const failures: unknown[] = [];
    const limit = nextFourChunks("sanitizedPaced", 1).length + nextFourChunks("sanitizedPaced", 2).length + 6;
    const owner = await this.openWith(app, page, "reset-only", async () => {
      const binding = await app.prepareNextFour("sanitizedPaced");
      return { binding, beforeNavigate: async () => {
        page.on("websocket", socket => {
          const url = new URL(socket.url());
          if (url.origin.replace(/^ws/, "http") !== app.listenerReceipt.origin || url.pathname !== "/ws") return;
          socket.on("framereceived", frame => {
            try {
              const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
              if (text.length > 128 * 1024) throw new Error("Sanitized actual frame bound");
              const wire = record(JSON.parse(text)); if (wire.type !== "agent_event") return;
              const event = sanitizedMappedEvent(wire.event);
              if (!event) return;
              if (wire.sessionId !== binding.sessionId || events.length >= limit) throw new Error("Sanitized actual frame identity/count refused");
              events.push(event);
            } catch (error) { if (!failures.length) failures.push(error); }
          });
        });
      } };
    }, false);
    return { binding: owner.binding, drainAndVerify: async () => {
      if (owner.failures.length || failures.length) {
        const errors = [...owner.failures, ...failures];
        throw new AggregateError(errors, `Sanitized browser observation failed; owner=${owner.failures.length}; collector=${failures.length}`, { cause: errors[0] });
      }
      await app.nextFourDrain(owner.binding);
      assertSanitizedMappedEvents(events, owner.binding.sessionId);
    } };
  }
  static async prepareCompactTool(app: ScriptedProviderHostApp, page: Page): Promise<{
    owner: ScriptedProviderPage; binding: Binding; url: string; drainAndVerify(): Promise<void>;
  }> {
    // Original beforeEach settings precede the body's settingsLoaded listener; native goto stays in the body.
    const owner = await this.openWith(app, page, "markdown", async () => ({ binding: await app.prepareCompactTool() }), false);
    const target = new URL("/", app.listenerReceipt.origin); target.searchParams.set("sessionId", owner.binding.sessionId);
    return { owner, binding: owner.binding, url: target.href, drainAndVerify: async () => {
      await app.nextFourDrain(owner.binding);
      if (owner.helloSessionId !== owner.binding.sessionId || owner.failures.length) throw new AggregateError(owner.failures, "Compact actual browser/session ownership failed", { cause: owner.failures[0] });
    } };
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

  static async openAttachments(app: ScriptedProviderHostApp, page: Page, scenario: AttachmentBrowserScenario): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    if (!isAttachmentScenario(scenario) || scenario === ("attachmentApiInvalidPng" as string)) throw new Error("Unknown browser attachment profile");
    const uploads: unknown[] = []; const pending: Promise<void>[] = []; const errors: unknown[] = [];
    const owner = await this.openWith(app, page, attachmentPlans[scenario].title ? "markdown" : "attachment-preview", async () => ({
      binding: await app.prepareAttachments(scenario), beforeNavigate: async (current: ScriptedProviderPage) => {
        page.on("response", response => {
          const url = new URL(response.url());
          if (url.origin !== app.listenerReceipt.origin || url.pathname !== "/api/attachments" || response.request().method() !== "POST" || url.searchParams.get("sessionId") !== current.binding.sessionId) return;
          if (pending.length >= (scenario === "attachmentOnly" ? 2 : 1)) { errors.push(new Error("Finite upload response count exceeded")); return; }
          // Passive response observation, never awaited by original upload/Send/second-Send observers.
          const slot = uploads.length; uploads.push(undefined);
          pending.push((async () => { if (response.status() !== 201) throw new Error("Actual upload was not201"); uploads[slot] = record(await response.json()).attachment; })().catch(error => { errors.push(error); }));
        });
      },
    }));
    if (attachmentPlans[scenario].title) {
      await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
      await expect(page.locator("#connectionStatus")).toBeHidden();
    }
    return { owner, binding: owner.binding, drainAndVerify: async () => {
      await Promise.all(pending); if (errors.length) throw new AggregateError(errors, "Actual upload observation failed");
      await app.attachmentBrowserDrain(owner.binding, uploads);
    } };
  }

  static async prepareControlledReveal(app: ScriptedProviderHostApp, page: Page, kind: ControlledRevealKind): Promise<{
    binding: Binding; start(): Promise<void>; release(phase: "model" | "finish"): Promise<void>; drainAndVerify(): Promise<void>;
  }> {
    let verifyReceive: (() => void) | undefined;
    const lifecycle: unknown[] = [];
    const failures: unknown[] = [];
    const owner = await this.openWith(app, page, "reset-only", async () => {
      const binding = await app.prepareControlledReveal(kind);
      if (!isRevealScenario(binding.scenario)) throw new Error("Unknown controlled reveal profile");
      const scenario = binding.scenario;
      return { binding, beforeNavigate: async current => {
        verifyReceive = current.observeReveal(scenario); // Existing assistant-only eight-event projection.
        page.on("websocket", socket => {
          const url = new URL(socket.url());
          if (url.origin.replace(/^ws/, "http") !== app.listenerReceipt.origin || url.pathname !== "/ws") return;
          socket.on("framereceived", frame => {
            try {
              const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
              if (text.length > 128 * 1024) throw new Error("Controlled reveal native frame bound");
              const wire = record(JSON.parse(text));
              if (wire.type !== "agent_event" || wire.sessionId !== binding.sessionId) return;
              const event = record(wire.event);
              const user = (event.type === "message_start" || event.type === "message_end") && record(event.message).role === "user";
              if (!user && event.type !== "agent_start" && event.type !== "agent_end" && event.type !== "agent_settled") return;
              if (lifecycle.length >= 5) throw new Error("Controlled reveal user/lifecycle projection bound");
              lifecycle.push(wire); // Native user frames are retained, never intercepted or suppressed.
            } catch (cause) { failures.push(cause); }
          });
        });
      } };
    }, false);
    return { binding: owner.binding,
      start: () => app.startControlledReveal(owner.binding),
      release: phase => app.releaseControlledReveal(owner.binding, phase),
      drainAndVerify: async () => {
        await app.controlledRevealDrain(owner.binding);
        if (!verifyReceive) throw new Error("Missing controlled reveal native receive observation");
        if (failures.length) throw new AggregateError(failures, "Controlled reveal native lifecycle observation failed", { cause: failures[0] });
        verifyReceive();
        assertControlledRevealLifecycle(owner.binding.scenario, lifecycle.map(value => record(record(value).event)));
      },
    };
  }

  static async openReveal(app: ScriptedProviderHostApp, page: Page, scenario: RevealScenario): Promise<{
    owner: ScriptedProviderPage; binding: Binding; drainAndVerify(): Promise<void>;
  }> {
    if (!isRevealScenario(scenario)) throw new Error("Unknown finite reveal profile");
    let verifyReceive: (() => void) | undefined;
    const owner = await this.openWith(app, page, "reset-only", async () => ({ binding: await app.create(scenario),
      beforeNavigate: async (current: ScriptedProviderPage) => { verifyReceive = current.observeReveal(scenario); },
    }));
    return { owner, binding: owner.binding, drainAndVerify: async () => {
      await app.revealDrain(owner.binding);
      if (!verifyReceive) throw new Error("Missing bounded reveal receive observation");
      verifyReceive();
    } };
  }
  private observeReveal(scenario: RevealScenario): () => void {
    const received: unknown[] = [];
    this.page.on("websocket", socket => {
      const url = new URL(socket.url());
      if (url.origin.replace(/^ws/, "http") !== this.app.listenerReceipt.origin || url.pathname !== "/ws") return;
      socket.on("framereceived", frame => {
        try {
          const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
          if (text.length > 128 * 1024) throw new Error("Reveal frame bound");
          const wire = record(JSON.parse(text));
          if (wire.type !== "agent_event" || wire.sessionId !== this.binding.sessionId) return;
          const event = record(wire.event);
          if (event.type === "message_update") received.push(record(event.assistantMessageEvent));
          else if (event.type === "message_start" && record(event.message).role === "assistant") received.push({ type: "message_start", role: "assistant" });
          else if (event.type === "message_end" && record(event.message).role === "assistant") {
            const message = record(event.message);
            received.push({ type: "message_end", role: "assistant", content: message.content, stopReason: message.stopReason });
          }
          if (received.length > 8) throw new Error("Finite reveal receive bound");
        } catch (cause) { this.failures.push(new Error("Actual reveal mapped receive observation failed", { cause })); }
      });
    });
    // Read-only actual frames; no clock, interception, producer release or replacement event.
    return () => { if (this.failures.length) throw new AggregateError(this.failures, "Reveal browser observation failed", { cause: this.failures[0] }); assertRevealMappedEvents(scenario, received); };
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
