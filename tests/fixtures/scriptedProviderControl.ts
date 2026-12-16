import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedControlAttachments } from "./scriptedControlAttachments.js";
import { ScriptedControlDefaults } from "./scriptedControlDefaults.js";
import { ScriptedControlQueue } from "./scriptedControlQueue.js";
import { ScriptedControlQuotes } from "./scriptedControlQuotes.js";
import { ScriptedControlRecords } from "./scriptedControlRecords.js";
import { isAttachmentScenario } from "./scriptedProviderAttachments.js";
import {
  isNativeToolScenario,
  nativeToolCalls,
  nativeToolPlans,
} from "./scriptedProviderNativeTools.js";
import {
  Binding,
  Gate,
  Marker,
  RoleName,
  Scenario,
  checkSignal,
  expectedBindingName,
  gateKey,
  inputForRequest,
  isQueueScenario,
  isQuoteScenario,
  isRoleName,
  isScenario,
  markerNames,
  maximumRequests,
  object,
  ordinal,
  queuePlans,
  quoteInputText,
  quotePlans,
  requestOrdinalForScenario,
  seededPlan,
  sessionKey,
} from "./scriptedProviderPlans.js";
import {
  isSessionDefaultsScenario,
  sessionDefaultsInput,
  sessionDefaultsMember,
} from "./scriptedProviderSessionDefaults.js";

import { setTimeout as delay } from "node:timers/promises";
import { ScriptedJournal } from "./scriptedControlJournal.js";
export * from "./scriptedProviderPlans.js";
export class ScriptedControl extends ScriptedJournal {
  static create(parent: string, deadline = Date.now() + 55_000): ScriptedControl {
    const root = join(parent, "control");
    mkdirSync(root);
    const nonce = randomUUID();
    writeFileSync(join(root, "manifest.json"), JSON.stringify({ version: 1, nonce, deadline }));
    return new ScriptedControl(root, nonce);
  }
  private readonly records = new ScriptedControlRecords(this);
  beginAttempt = this.records.beginAttempt.bind(this.records);
  finishAttempt = this.records.finishAttempt.bind(this.records);
  attempts = this.records.attempts.bind(this.records);
  summaryProof = this.records.summaryProof.bind(this.records);
  loaded = this.records.loaded.bind(this.records);
  recordStartupCommands = this.records.recordStartupCommands.bind(this.records);
  requireStartupCommands = this.records.requireStartupCommands.bind(this.records);
  recordNativeToolEnd = this.records.recordNativeToolEnd.bind(this.records);
  loadedSessions = this.records.loadedSessions.bind(this.records);
  private readonly defaults = new ScriptedControlDefaults(this);
  configureSessionDefaults = this.defaults.configureSessionDefaults.bind(this.defaults);
  sessionDefaultsRegistry = this.defaults.sessionDefaultsRegistry.bind(this.defaults);
  recordSessionDefaultsStartup = this.defaults.recordSessionDefaultsStartup.bind(this.defaults);
  joinSessionDefaultsResponse = this.defaults.joinSessionDefaultsResponse.bind(this.defaults);
  requireSessionDefaultsJoins = this.defaults.requireSessionDefaultsJoins.bind(this.defaults);
  private readonly quotes = new ScriptedControlQuotes(this);
  quoteSources = this.quotes.quoteSources.bind(this.quotes);
  recordQuoteSource = this.quotes.recordQuoteSource.bind(this.quotes);
  recordQuoteSelections = this.quotes.recordQuoteSelections.bind(this.quotes);
  quoteSelections = this.quotes.quoteSelections.bind(this.quotes);
  admitQuotedInput = this.quotes.admitQuotedInput.bind(this.quotes);
  private readonly attachments = new ScriptedControlAttachments(this);
  attachmentInputReceipt = this.attachments.attachmentInputReceipt.bind(this.attachments);
  admitAttachmentInput = this.attachments.admitAttachmentInput.bind(this.attachments);
  private readonly queue = new ScriptedControlQueue(this);
  queueInputs = this.queue.queueInputs.bind(this.queue);
  admitQueueInput = this.queue.admitQueueInput.bind(this.queue);

  readonly active = new Map<string, symbol>();
  readonly next = new Map<string, number>();
  readonly sessions = new Set<string>();
  attemptedCalls = 0;
  admitSession(id: string): string {
    sessionKey(id);
    if (!this.sessions.has(id) && this.sessions.size >= 16)
      throw new Error("Fixture session bound exceeded");
    this.sessions.add(id);
    return id;
  }
  remaining(cap = 15_000, at = Date.now()): number {
    const remaining = Math.min(cap, this.deadline - at);
    if (remaining <= 0) throw new Error("Fixture shared deadline exhausted");
    return remaining;
  }
  bind(sessionId: string, scenario: Scenario, role?: RoleName): Binding {
    this.admitSession(sessionId);
    if (!isScenario(scenario)) throw new Error("Unknown scenario");
    if (role !== undefined && (!isRoleName(role) || isSessionDefaultsScenario(scenario)))
      throw new Error("Unknown finite role");
    const value: Binding = Object.freeze({
      version: 1,
      nonce: this.nonce,
      sessionId,
      scenario,
      name: expectedBindingName(this, sessionId, scenario, role),
      ...(role === undefined ? {} : { role }),
    });
    this.write(`${sessionId}.binding.json`, value);
    return value;
  }
  binding(sessionId: string): Binding {
    const value = this.read(`${this.admitSession(sessionId)}.binding.json`);
    if (
      !object(value) ||
      value.version !== 1 ||
      value.nonce !== this.nonce ||
      value.sessionId !== sessionId ||
      !isScenario(value.scenario) ||
      (value.role !== undefined &&
        (!isRoleName(value.role) || isSessionDefaultsScenario(value.scenario))) ||
      typeof value.name !== "string" ||
      value.name !==
        expectedBindingName(
          this,
          sessionId,
          value.scenario,
          isRoleName(value.role) ? value.role : undefined,
        )
    )
      throw new Error("Invalid session binding");
    return Object.freeze({
      version: 1,
      nonce: this.nonce,
      sessionId,
      scenario: value.scenario,
      name: value.name,
      ...(isRoleName(value.role) ? { role: value.role } : {}),
    });
  }
  expectedInput(sessionId: string, request: number): string {
    const binding = this.binding(sessionId);

    if (isSessionDefaultsScenario(binding.scenario)) {
      if (request !== 1) throw new Error("One defaults callback per prompted role");
      const registry = this.sessionDefaultsRegistry();
      if (!registry) throw new Error("Missing defaults registry");
      return sessionDefaultsInput(
        binding.scenario,
        sessionDefaultsMember(registry, sessionId).index,
      );
    }
    if (isAttachmentScenario(binding.scenario))
      return this.attachmentInputReceipt(sessionId, request).text;
    if (isQuoteScenario(binding.scenario) && request === quotePlans[binding.scenario].requests)
      return quoteInputText(
        binding.scenario,
        sessionId,
        this.quoteSources(sessionId),
        this.quoteSelections(sessionId),
      );
    return inputForRequest(binding.scenario, request);
  }
  requestOrdinal(sessionId: string, request: number): number {
    if (request === 1 || request === 2) return ordinal(request);
    return requestOrdinalForScenario(this.binding(sessionId).scenario, request);
  }
  mark(sessionId: string, request: number, marker: Marker): void {
    this.admitSession(sessionId);
    if (!markerNames.includes(marker)) throw new Error("Invalid marker");
    this.write(
      `${sessionKey(sessionId)}.${this.requestOrdinal(sessionId, request)}.${marker}.json`,
      { version: 1, nonce: this.nonce, ordinal: request, marker },
    );
  }
  has(sessionId: string, request: number, marker: Marker): boolean {
    if (!markerNames.includes(marker)) throw new Error("Invalid marker");
    const key = `${sessionKey(sessionId)}.${this.requestOrdinal(sessionId, request)}.${marker}.json`;
    if (!existsSync(this.path(key))) return false;
    const value = this.read(key);
    if (
      !object(value) ||
      value.version !== 1 ||
      value.nonce !== this.nonce ||
      value.ordinal !== request ||
      value.marker !== marker
    )
      throw new Error("Invalid marker receipt");
    return true;
  }
  busy(sessionId: string): boolean {
    return this.active.has(sessionKey(sessionId));
  }
  acquire(sessionId: string): { readonly request: number; release(): void } {
    sessionKey(sessionId);
    if (this.active.has(sessionId)) throw new Error("Overlapping fixture request");
    const binding = this.binding(sessionId);
    const request = this.next.get(sessionId) ?? 1;
    const maximum = maximumRequests(binding.scenario);

    if (request > maximum) throw new Error("Fixture ordinal exhausted");
    if (
      seededPlan(binding.scenario) &&
      request === 2 &&
      (!this.has(sessionId, 1, "done") ||
        !this.has(sessionId, 2, "input") ||
        this.has(sessionId, 1, "error") ||
        this.has(sessionId, 1, "aborted"))
    )
      throw new Error("Routing seed incomplete/unadmitted followup");
    if (
      isQuoteScenario(binding.scenario) &&
      (!this.has(sessionId, request, "input") ||
        (request > 1 &&
          (!this.has(sessionId, request - 1, "done") ||
            this.has(sessionId, request - 1, "error") ||
            this.has(sessionId, request - 1, "aborted"))))
    )
      throw new Error("Quote request not admitted after completed history");

    if (
      isQueueScenario(binding.scenario) &&
      request > 1 &&
      (this.queueInputs(sessionId).length < request - 1 ||
        !this.has(sessionId, request - 1, "done") ||
        this.has(sessionId, request - 1, "error") ||
        this.has(sessionId, request - 1, "aborted"))
    )
      throw new Error("Queue continuation not naturally admitted");
    if (isNativeToolScenario(binding.scenario) && request > 1) {
      const kind = nativeToolPlans[binding.scenario].kind;
      if (
        !this.has(sessionId, request - 1, "done") ||
        this.has(sessionId, request - 1, "error") ||
        this.has(sessionId, request - 1, "aborted") ||
        nativeToolCalls(kind, request - 1, sessionId).some(
          (call) => !this.has(sessionId, call.ordinal, "sdk-tool-end"),
        )
      )
        throw new Error("Native continuation lacks real completed model/tool/input");
    }
    const owner = Symbol();
    this.active.set(sessionId, owner);
    try {
      this.mark(sessionId, request, "request");
      this.next.set(sessionId, request + 1);
    } catch (error) {
      this.active.delete(sessionId);
      throw error;
    } // Existing key refuses cold replay.
    return {
      request,
      release: () => {
        if (this.active.get(sessionId) === owner) this.active.delete(sessionId);
      },
    };
  }
  assertGatePhase(
    sessionId: string,
    request: number,
    gate: Gate,
    operation: "wait" | "release",
  ): void {
    const scenario = this.binding(sessionId).scenario;

    if (gate !== "finish") return;
    if (scenario !== "streamFollow" || request !== 2) throw new Error("Gate not in immutable plan");
    if (
      !this.has(sessionId, 2, "held") ||
      !this.has(sessionId, 2, "request") ||
      !this.has(sessionId, 2, "context") ||
      !this.has(sessionId, 2, "prefix") ||
      !existsSync(this.path(`${sessionId}.2.model.release.json`)) ||
      this.has(sessionId, 2, "done") ||
      this.has(sessionId, 2, "error") ||
      this.has(sessionId, 2, "aborted")
    )
      throw new Error("Gate is early or retired");
  }
  release(sessionId: string, request: number, candidate: unknown): void {
    const gate = gateKey(candidate);
    const binding = this.binding(sessionId);
    const seeded = seededPlan(binding.scenario);
    const controlled = false;
    this.assertGatePhase(sessionId, request, gate, "release");
    const permitted = controlled
      ? request === 1 && (gate === "model" || gate === "finish")
      : gate === "finish"
        ? binding.scenario === "streamFollow" && request === 2
        : gate === "tool"
          ? request === 1 && binding.scenario === "tool"
          : seeded
            ? request === 2
            : request === 1 &&
              ([
                "stream",
                "abort",
                "legacyAbort",
                "slowTask",
                "thinkingCard",
                "quietRuntime",
              ].includes(binding.scenario) ||
                isQueueScenario(binding.scenario));
    if (!permitted) throw new Error("Gate not in immutable plan");
    if (
      isQueueScenario(binding.scenario) &&
      this.queueInputs(sessionId).length !== queuePlans[binding.scenario].inputs.length
    )
      throw new Error("Queued inputs not fully admitted before release");
    const ready =
      gate === "finish"
        ? "prefix"
        : gate === "tool"
          ? "tool-partial"
          : binding.scenario === "thinkingCard"
            ? "thinking-prefix"
            : binding.scenario === "quietRuntime" ||
                isQueueScenario(binding.scenario) ||
                seeded?.gate === "before-final"
              ? "held"
              : "prefix";
    if (
      !this.has(sessionId, request, ready) ||
      this.has(sessionId, request, "aborted") ||
      this.has(sessionId, request, "error") ||
      this.has(sessionId, request, gate === "tool" ? "sdk-tool-end" : "done")
    )
      throw new Error("Gate is early or retired");
    this.write(`${sessionId}.${request}.${gate}.release.json`, {
      version: 1,
      nonce: this.nonce,
      ordinal: request,
      marker: gate,
    });
  }

  async waitGate(
    sessionId: string,
    request: number,
    gate: Gate,
    signal?: AbortSignal,
  ): Promise<void> {
    gateKey(gate);
    this.assertGatePhase(sessionId, request, gate, "wait");
    const key =
      sessionKey(sessionId) +
      "." +
      this.requestOrdinal(sessionId, request) +
      "." +
      gate +
      ".release.json";
    await this.wait(() => {
      if (!existsSync(this.path(key))) return false;
      const value = this.read(key);
      if (
        !object(value) ||
        value.nonce !== this.nonce ||
        value.ordinal !== request ||
        value.marker !== gate
      )
        throw new Error("Invalid gate release");
      return true;
    }, signal);
  }
  async waitMarker(
    sessionId: string,
    request: number,
    marker: Marker,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.wait(() => this.has(sessionId, request, marker), signal);
  }
  private async wait(predicate: () => boolean, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + this.remaining(15_000);
    for (;;) {
      checkSignal(signal);
      if (predicate()) return;
      if (Date.now() >= deadline) throw new Error("Fixture marker/gate deadline exceeded");
      await delay(20, undefined, { signal });
    }
  }
}

export type ScriptedControlQueryView = Readonly<Pick<ScriptedControl, "read" | "nonce">>;
