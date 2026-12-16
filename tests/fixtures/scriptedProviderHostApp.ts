import { setImmediate as nextImmediate } from "node:timers/promises";
import { ScriptedHostSessions } from "./scriptedHostSessions.js";
import {
  ScriptedControl,
  inputForRequest,
  sessionKey,
  type Binding,
} from "./scriptedProviderControl.js";
import { type SdkRuntimePreset } from "./scriptedProviderRuntime.js";

import { ScriptedHostAttachments } from "./scriptedHostAttachments.js";
import { ScriptedHostCompaction } from "./scriptedHostCompaction.js";
import { ScriptedHostDefaults } from "./scriptedHostDefaults.js";
import { ScriptedHostHistory } from "./scriptedHostHistory.js";
import {
  record,
  scriptedBrowserHeaders,
  scriptedMutationHeaders,
  settleScriptedClient,
  type ScriptedOwnedClient,
} from "./scriptedHostHttp.js";
import { ScriptedHostLifecycle } from "./scriptedHostLifecycle.js";
import { ScriptedHostMarkdown } from "./scriptedHostMarkdown.js";
import { ScriptedHostNativeTools } from "./scriptedHostNativeTools.js";
import { ScriptedHostProcess, ScriptedLifecycleBudget } from "./scriptedHostProcess.js";
import { ScriptedHostStreams } from "./scriptedHostStreams.js";
export {
  record,
  rows,
  scriptedBrowserHeaders,
  scriptedMutationHeaders,
  settleScriptedClient,
} from "./scriptedHostHttp.js";

export class ScriptedProviderHostApp {
  private readonly sessions = new ScriptedHostSessions(this);
  create = this.sessions.create.bind(this.sessions);
  prepareInitial = this.sessions.prepareInitial.bind(this.sessions);
  prepareRuntimeRoles = this.sessions.prepareRuntimeRoles.bind(this.sessions);
  prepareSeededOlder = this.sessions.prepareSeededOlder.bind(this.sessions);
  verifySeededOlder = this.sessions.verifySeededOlder.bind(this.sessions);
  prepare = this.sessions.prepare.bind(this.sessions);
  preflight = this.sessions.preflight.bind(this.sessions);
  readonly control: ScriptedControl;
  readonly root: string;
  readonly extensionPath: string;
  readonly owned = new Set<string>();
  readonly browserHeaders = scriptedBrowserHeaders;
  private readonly browserClients: ScriptedOwnedClient[] = [];
  private closePromise?: Promise<void>;
  get origin(): string {
    return this.process.origin;
  }
  get pid(): number | undefined {
    return this.process.child.pid;
  }
  get budget(): ScriptedLifecycleBudget {
    return this.process.budget;
  }
  get closing(): boolean {
    return this.closePromise !== undefined;
  }
  get mutationHeaders(): Readonly<Record<string, string>> {
    return scriptedMutationHeaders(this.origin);
  }
  readonly runtimePreset: SdkRuntimePreset;
  private constructor(
    private readonly process: ScriptedHostProcess,
    preset: SdkRuntimePreset,
  ) {
    this.control = process.control;
    this.root = process.root;
    this.extensionPath = process.extensionPath;
    this.runtimePreset = preset;
    for (const loaded of this.control.loadedSessions()) this.owned.add(loaded.sessionId);
  }
  static async start(preset: SdkRuntimePreset = "standard"): Promise<ScriptedProviderHostApp> {
    const process = await ScriptedHostProcess.start(new ScriptedLifecycleBudget(), preset);
    return new ScriptedProviderHostApp(process, preset);
  }
  registerBrowserClient(client: ScriptedOwnedClient): void {
    this.browserClients.push(client);
  }
  remainingWork(): number {
    return this.budget.remaining("work");
  }
  failureDiagnostics(): string {
    return this.process.diagnostics();
  }
  async request(
    path: string,
    body?: Record<string, unknown>,
    expectedStatus = 200,
    phase: "work" | "cleanup" = "work",
  ): Promise<Record<string, unknown>> {
    const response = await fetch(this.origin + path, {
      method: body ? "POST" : "GET",
      headers: { ...this.mutationHeaders, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(this.budget.remaining(phase)),
    });
    if (response.status !== expectedStatus)
      throw new Error(
        "API " +
          path +
          ": expected " +
          expectedStatus +
          ", received " +
          response.status +
          " " +
          (await response.text()),
      );
    return record(await response.json());
  }
  get(path: string): Promise<Record<string, unknown>> {
    return this.request(path);
  }
  state(id: string): Promise<Record<string, unknown>> {
    return this.get("/api/state?sessionId=" + sessionKey(id));
  }
  messages(id: string): Promise<Record<string, unknown>> {
    return this.get("/api/messages?sessionId=" + sessionKey(id));
  }
  private readonly defaults = new ScriptedHostDefaults(this);
  prepareSessionDefaults = this.defaults.prepareSessionDefaults.bind(this.defaults);
  defaultsRegistry = this.defaults.defaultsRegistry.bind(this.defaults);
  isSessionDefaultsOwnedSession = this.defaults.isSessionDefaultsOwnedSession.bind(this.defaults);
  syncSessionDefaultsOwnership = this.defaults.syncSessionDefaultsOwnership.bind(this.defaults);
  recordSessionDefaultsResponse = this.defaults.recordSessionDefaultsResponse.bind(this.defaults);
  sessionDefaultsDrain = this.defaults.sessionDefaultsDrain.bind(this.defaults);
  private readonly attachments = new ScriptedHostAttachments(this);
  prepareAttachmentApi = this.attachments.prepareAttachmentApi.bind(this.attachments);
  attachmentApiFetch = this.attachments.attachmentApiFetch.bind(this.attachments);
  assertOwnedUploadDirectory = this.attachments.assertOwnedUploadDirectory.bind(this.attachments);
  attachmentApiDrain = this.attachments.attachmentApiDrain.bind(this.attachments);
  private readonly compaction = new ScriptedHostCompaction(this);
  prepareCompactionHistory = this.compaction.prepareCompactionHistory.bind(this.compaction);
  compactionTokensBefore = this.compaction.compactionTokensBefore.bind(this.compaction);
  startBranchSummary = this.compaction.startBranchSummary.bind(this.compaction);
  compactionDrain = this.compaction.compactionDrain.bind(this.compaction);
  private readonly history = new ScriptedHostHistory(this);
  prepareMessageActions = this.history.prepareMessageActions.bind(this.history);
  resetMessageActions = this.history.resetMessageActions.bind(this.history);
  messageActionsDrain = this.history.messageActionsDrain.bind(this.history);
  providerErrorTreeDrain = this.history.providerErrorTreeDrain.bind(this.history);
  prepareQuotes = this.history.prepareQuotes.bind(this.history);
  quoteSourceEntries = this.history.quoteSourceEntries.bind(this.history);
  prepareQuoteSubmission = this.history.prepareQuoteSubmission.bind(this.history);
  quoteDrain = this.history.quoteDrain.bind(this.history);
  seedHistory = this.history.seedHistory.bind(this.history);
  private readonly nativeTools = new ScriptedHostNativeTools(this);
  prepareNativeToolScenario = this.nativeTools.prepareNativeToolScenario.bind(this.nativeTools);
  isNativeToolOwnedSession = this.nativeTools.isNativeToolOwnedSession.bind(this.nativeTools);
  nativeApiCompletion = this.nativeTools.nativeApiCompletion.bind(this.nativeTools);
  nativeToolDrain = this.nativeTools.nativeToolDrain.bind(this.nativeTools);
  private readonly markdown = new ScriptedHostMarkdown(this);
  customMessageDrain = this.markdown.customMessageDrain.bind(this.markdown);
  prepareCommandInput = this.markdown.prepareCommandInput.bind(this.markdown);
  prepareCommandInputSession = this.markdown.prepareCommandInputSession.bind(this.markdown);
  commandInputDrain = this.markdown.commandInputDrain.bind(this.markdown);
  prepareMarkdown = this.markdown.prepareMarkdown.bind(this.markdown);
  verifyMarkdownFile = this.markdown.verifyMarkdownFile.bind(this.markdown);
  verifyOwnedReadFile = this.markdown.verifyOwnedReadFile.bind(this.markdown);
  markdownDrain = this.markdown.markdownDrain.bind(this.markdown);
  private readonly lifecycle = new ScriptedHostLifecycle(this);
  terminateFixtureDrain = this.lifecycle.terminateFixtureDrain.bind(this.lifecycle);
  prepareEventStream = this.lifecycle.prepareEventStream.bind(this.lifecycle);
  apiEventStreamFetch = this.lifecycle.apiEventStreamFetch.bind(this.lifecycle);
  apiEventStreamDrain = this.lifecycle.apiEventStreamDrain.bind(this.lifecycle);
  verifyMinimalWorkers = this.lifecycle.verifyMinimalWorkers.bind(this.lifecycle);
  minimalThinkingDrain = this.lifecycle.minimalThinkingDrain.bind(this.lifecycle);
  private readonly streams = new ScriptedHostStreams(this);
  observePrefix = this.streams.observePrefix.bind(this.streams);
  requireQueueInputs = this.streams.requireQueueInputs.bind(this.streams);
  queueDrain = this.streams.queueDrain.bind(this.streams);
  async prompt(binding: Binding, second = false): Promise<Record<string, unknown>> {
    await this.preflight(binding);
    return this.request("/api/prompt", {
      sessionId: binding.sessionId,
      message: inputForRequest(binding.scenario, second ? 2 : 1),
      waitFor: "admission",
    });
  }
  async idle(id: string, requireSettlement = false): Promise<Record<string, unknown>> {
    const deadline = Date.now() + this.budget.remaining("work");
    do {
      const state = await this.state(id);
      if (
        state.isStreaming === false &&
        state.isRetrying === false &&
        state.isCompacting === false
      ) {
        if (!requireSettlement) return state;
        const status = await this.get(`/api/sessions/${sessionKey(id)}/status`);
        if (status.sessionId !== id) throw new Error("Wrong actual-session settlement receipt");
        if (status.state === "idle" && status.settled === true && status.pendingWakeups === 0)
          return state;
      }
      await nextImmediate();
    } while (Date.now() < deadline);
    throw new Error("Normal API idle deadline exceeded");
  }
  abort(id: string, phase: "work" | "cleanup" = "work"): Promise<Record<string, unknown>> {
    return this.request("/api/abort", { sessionId: sessionKey(id), waitFor: "idle" }, 200, phase);
  }
  close(): Promise<void> {
    return (this.closePromise ??= this.dispose());
  }
  private async dispose(): Promise<void> {
    const errors: unknown[] = [];
    const collect = async (run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (error) {
        errors.push(error);
      }
    };
    await Promise.all(
      this.browserClients.map((client) => collect(() => settleScriptedClient(client))),
    );
    try {
      this.syncSessionDefaultsOwnership();
    } catch (error) {
      errors.push(error);
    }
    await Promise.all(
      [...this.owned].map((id) =>
        collect(async () => {
          if (this.process.child.exitCode !== null || this.process.child.signalCode !== null)
            return;
          const reply = await this.abort(id, "cleanup");
          if (reply.idle !== true || reply.pendingMessageCount !== 0)
            throw new Error("SDK session did not become idle during teardown");
        }),
      ),
    );
    await collect(() => this.streams.close());
    await collect(() => this.process.stop());
    if (errors.length) throw new AggregateError(errors, "SDK fixture cleanup failed");
  }
}
export async function withScriptedHost<T>(
  run: (app: ScriptedProviderHostApp) => Promise<T>,
): Promise<T> {
  const app = await ScriptedProviderHostApp.start();
  let result: { value: T } | undefined;
  const errors: unknown[] = [];
  try {
    const value = await run(app);
    app.budget.remaining("work");
    result = { value };
  } catch (error) {
    errors.push(error);
  }
  try {
    await app.close();
  } catch (error) {
    errors.push(error);
  }
  if (errors.length) {
    console.error(app.failureDiagnostics());
    throw new AggregateError(errors, "Fixture behavior/cleanup failures", { cause: errors[0] });
  }
  if (!result) throw new Error("Fixture callback produced no outcome");
  return result.value;
}
