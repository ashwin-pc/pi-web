import { existsSync, opendirSync } from "node:fs";
import { assertCommandInputStartupCommands } from "./scriptedProviderCommandInput.js";
import {
  assertSummaryProof,
  compactionPlans,
  isCompactionScenario,
  type SummaryProof,
} from "./scriptedProviderCompaction.js";
import { isNativeToolScenario, type NativeCall } from "./scriptedProviderNativeTools.js";
import {
  API,
  AttemptOutcome,
  AttemptReceipt,
  LoadedReceipt,
  MODEL,
  PROVIDER,
  attemptNumber,
  object,
  sessionKey,
} from "./scriptedProviderPlans.js";

import type { ScriptedControl } from "./scriptedProviderControl.js";
export class ScriptedControlRecords {
  constructor(private readonly control: ScriptedControl) {}
  beginAttempt(candidate: unknown): AttemptReceipt {
    this.control.attemptedCalls = Math.min(65, this.control.attemptedCalls + 1); // before guards, including root/writer failures
    this.control.assertRoot();
    const sessionId =
      typeof candidate === "string" &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(candidate)
        ? candidate
        : null;
    for (let attempt = 1; attempt <= 64; attempt++) {
      const receipt: AttemptReceipt = {
        version: 1,
        nonce: this.control.nonce,
        attempt,
        sessionId,
        outcome: "started",
        admitted: null,
      };
      try {
        this.control.write(`attempt-${attempt}.json`, receipt);
        return receipt;
      } catch (error) {
        if (!object(error) || error.code !== "EEXIST") throw error;
      }
    }
    throw new Error("Fixture attempt budget exhausted");
  }
  finishAttempt(
    started: AttemptReceipt,
    outcome: Exclude<AttemptOutcome, "started">,
    admitted?: number,
    ownerSessionId?: string,
  ): void {
    const receipt: AttemptReceipt = {
      version: 1,
      nonce: this.control.nonce,
      attempt: started.attempt,
      sessionId: started.sessionId,
      ...(ownerSessionId === undefined ? {} : { ownerSessionId }),
      outcome,
      admitted:
        admitted === undefined
          ? null
          : this.control.requestOrdinal(ownerSessionId ?? started.sessionId ?? "", admitted),
    };
    this.control.write(`attempt-${attemptNumber(started.attempt)}.finished.json`, receipt);
  }
  attempts(): readonly AttemptReceipt[] {
    const result: AttemptReceipt[] = [];
    for (let attempt = 1; attempt <= 64; attempt++) {
      const key = `attempt-${attempt}.json`;
      if (!existsSync(this.control.path(key))) break;
      const finish = `attempt-${attempt}.finished.json`;
      const value = this.control.read(existsSync(this.control.path(finish)) ? finish : key);
      if (
        !object(value) ||
        value.version !== 1 ||
        value.nonce !== this.control.nonce ||
        value.attempt !== attempt ||
        (value.sessionId !== null &&
          (typeof value.sessionId !== "string" ||
            sessionKey(value.sessionId) !== value.sessionId)) ||
        (value.admitted !== null &&
          (typeof value.admitted !== "number" ||
            this.control.requestOrdinal(
              (value.ownerSessionId ?? value.sessionId) as string,
              value.admitted,
            ) !== value.admitted)) ||
        (value.outcome !== "started" &&
          value.outcome !== "done" &&
          value.outcome !== "error" &&
          value.outcome !== "aborted" &&
          value.outcome !== "refused")
      )
        throw new Error("Invalid attempt receipt");
      if (
        value.ownerSessionId !== undefined &&
        (typeof value.ownerSessionId !== "string" ||
          value.ownerSessionId === value.sessionId ||
          !isCompactionScenario(this.control.binding(value.ownerSessionId).scenario) ||
          !this.summaryProof(value.ownerSessionId))
      )
        throw new Error("Invalid native summary owner join");
      result.push({
        version: 1,
        nonce: this.control.nonce,
        attempt,
        sessionId: value.sessionId,
        ...(value.ownerSessionId === undefined
          ? {}
          : { ownerSessionId: value.ownerSessionId as string }),
        outcome: value.outcome,
        admitted: value.admitted,
      });
    }
    return Object.freeze(result);
  }
  summaryProof(ownerSessionId: string, value?: SummaryProof): SummaryProof | undefined {
    const binding = this.control.binding(ownerSessionId);
    if (!isCompactionScenario(binding.scenario) || binding.role !== "current")
      throw new Error("Summary proof owner/profile refused");
    const key = `${sessionKey(ownerSessionId)}.summary-proof.json`;
    if (value !== undefined) {
      assertSummaryProof(value, this.control.nonce, ownerSessionId, binding.scenario);
      if (!this.control.has(ownerSessionId, compactionPlans[binding.scenario].preparation, "done"))
        throw new Error("Summary proof precedes real setup completion");
      this.control.write(key, value);
    }
    if (!existsSync(this.control.path(key))) return undefined;
    const stored = this.control.read(key);
    assertSummaryProof(stored, this.control.nonce, ownerSessionId, binding.scenario);
    return stored;
  }
  loaded(sessionId: string, extensionPath?: string): LoadedReceipt {
    this.control.admitSession(sessionId);
    if (extensionPath !== undefined)
      this.control.write(`${sessionId}.loaded.json`, {
        version: 1,
        nonce: this.control.nonce,
        sessionId,
        provider: PROVIDER,
        model: MODEL,
        api: API,
        extensionPath,
      });
    const value = this.control.read(`${sessionId}.loaded.json`);
    if (
      !object(value) ||
      value.version !== 1 ||
      value.nonce !== this.control.nonce ||
      value.sessionId !== sessionId ||
      value.provider !== PROVIDER ||
      value.model !== MODEL ||
      value.api !== API ||
      typeof value.extensionPath !== "string" ||
      value.extensionPath.length > 512
    )
      throw new Error("Invalid loaded-provider receipt");
    return Object.freeze({
      version: 1,
      nonce: this.control.nonce,
      sessionId,
      provider: PROVIDER,
      model: MODEL,
      api: API,
      extensionPath: value.extensionPath,
    });
  }
  recordStartupCommands(sessionId: string, commands: unknown): void {
    this.control.admitSession(sessionId);
    this.control.write(`${sessionId}.startup-commands.json`, {
      version: 1,
      nonce: this.control.nonce,
      sessionId,
      source: "session_start:getCommands",
      available: Array.isArray(commands),
      excludedBuiltinsAbsent:
        Array.isArray(commands) &&
        commands.every((command) => object(command) && command.name !== "mcp"),
    });
  }
  requireStartupCommands(sessionId: string): void {
    assertCommandInputStartupCommands(
      this.control.read(`${sessionId}.startup-commands.json`),
      this.control.nonce,
      sessionId,
    );
  }
  recordNativeToolEnd(sessionId: string, call: NativeCall, result: unknown): void {
    const binding = this.control.binding(sessionId);
    if (!isNativeToolScenario(binding.scenario)) throw new Error("Not native tool session");
    this.control.write(`${sessionId}.native-tool-${call.ordinal}.json`, {
      version: 1,
      nonce: this.control.nonce,
      sessionId,
      ordinal: call.ordinal,
      call,
      result,
    });
  }
  loadedSessions(): readonly LoadedReceipt[] {
    this.control.assertRoot();
    const directory = opendirSync(this.control.root);
    const result: LoadedReceipt[] = [];
    let count = 0;
    try {
      for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
        if (++count > 1024) throw new Error("Control journal count bound exceeded");
        if (
          entry.name.length === 36 + ".loaded.json".length &&
          entry.name.endsWith(".loaded.json")
        ) {
          if (result.length >= 16) throw new Error("Loaded session bound exceeded");
          const id = sessionKey(entry.name.slice(0, -".loaded.json".length));
          if (this.control.has(id, 1, "loaded")) result.push(this.loaded(id));
        }
      }
    } finally {
      directory.closeSync();
    }
    return Object.freeze(result);
  }
}
