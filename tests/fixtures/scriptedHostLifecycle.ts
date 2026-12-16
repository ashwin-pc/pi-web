import { join } from "node:path";
import {
  API,
  MODEL,
  PROVIDER,
  plans,
  sessionKey,
  type Binding,
} from "./scriptedProviderControl.js";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
import {
  assertNativeFreshHeader,
  parseNativeSessionJsonl,
  withNativeSessionSource,
} from "./scriptedProviderNativeSource.js";
import { assertTerminateEntries, assertTerminateMessages } from "./scriptedProviderTerminate.js";

import { record, rows } from "./scriptedHostHttp.js";
import type { ScriptedProviderHostApp } from "./scriptedProviderHostApp.js";

export class ScriptedHostLifecycle {
  constructor(private readonly host: ScriptedProviderHostApp) {}
  async terminateFixtureDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "incompleteTerminate" || binding.role !== "current")
      throw new Error("Terminate proof binding refused");
    await this.host.control.waitMarker(binding.sessionId, 2, "native-sdk-ended");
    const state = await this.host.idle(binding.sessionId, true);
    await this.host.preflight(binding);
    const attempts = this.host.control.attempts();
    const queue = record(state.queue);
    const id = binding.sessionId;
    if (
      this.host.owned.size !== 1 ||
      this.host.control.loadedSessions().length !== 1 ||
      attempts.length !== 2 ||
      attempts.some(
        (item, index) =>
          item.sessionId !== id || item.admitted !== index + 1 || item.outcome !== "done",
      ) ||
      !Array.isArray(queue.steering) ||
      queue.steering.length ||
      !Array.isArray(queue.followUp) ||
      queue.followUp.length ||
      !this.host.control.has(id, 1, "input") ||
      this.host.control.has(id, 2, "input") ||
      !this.host.control.has(id, 2, "tool-result") ||
      [1, 2].some(
        (n) =>
          !this.host.control.has(id, n, "context") ||
          !this.host.control.has(id, n, "native-sdk-ended") ||
          this.host.control.has(id, n, "error") ||
          this.host.control.has(id, n, "aborted"),
      )
    )
      throw new Error("Terminate callback/queue closure refused");
    const identity = { provider: PROVIDER, model: MODEL, api: API, name: binding.name };
    const history = rows((await this.host.messages(id)).messages);
    history
      .filter((item) => item.role === "system")
      .forEach((item) => assertImageArtifactSystem(item.raw));
    assertTerminateMessages(
      history.map((item) => item.raw),
      id,
      "complete",
      identity,
    );
    if (
      state.sessionId !== id ||
      state.cwd !== join(this.host.root, "workspace") ||
      typeof state.sessionFile !== "string" ||
      record(state.stats).conversationMessages !== history.length
    )
      throw new Error("Terminate persisted owner refused");
    withNativeSessionSource({ path: state.sessionFile }, (source) => {
      const entries = parseNativeSessionJsonl(source.bytes);
      assertNativeFreshHeader(entries[0], id, String(state.cwd));
      assertTerminateEntries(entries.slice(1), id, "complete", identity);
      const native = entries
        .slice(1)
        .map(record)
        .filter((item) => item.type === "message")
        .map((item) => item.message);
      if (JSON.stringify(native) !== JSON.stringify(history.map((item) => item.raw)))
        throw new Error("Terminate native/projected history disagrees");
    });
  }
  apiEventStreamPrompted = false;
  async prepareEventStream(): Promise<Binding> {
    const binding = await this.host.create("apiEventStream");
    await this.host.preflight(binding);
    await this.verifyMinimalWorkers(binding);
    if (
      rows((await this.host.messages(binding.sessionId)).messages).some(
        (item) => item.role !== "system",
      ) ||
      this.host.control.attempts().length
    )
      throw new Error("API event initial history not empty");
    return binding;
  }
  async apiEventStreamFetch(binding: Binding, init: RequestInit): Promise<Response> {
    const canonical = this.host.control.binding(binding.sessionId);
    if (
      this.host.closing ||
      this.apiEventStreamPrompted ||
      canonical.scenario !== "apiEventStream" ||
      binding.scenario !== canonical.scenario ||
      binding.nonce !== canonical.nonce ||
      binding.name !== canonical.name ||
      Object.keys(init).some((key) => !["method", "headers", "body", "signal"].includes(key)) ||
      init.method !== "POST" ||
      init.body !==
        JSON.stringify({
          sessionId: binding.sessionId,
          message: "thinking card",
          mode: "steer",
          attachments: [],
        })
    )
      throw new Error("Exact owned API event prompt required");
    init.signal?.throwIfAborted();
    this.apiEventStreamPrompted = true;
    const headers = new Headers(init.headers);
    headers.set("Origin", this.host.origin);
    headers.set("x-pi-web-client-id", "scripted-fixture-client");
    headers.set("x-scripted-fixture-user", "synthetic-owner");
    headers.set("x-pi-web-test-client-intent", "api-test");
    const workSignal = AbortSignal.timeout(this.host.remainingWork());
    return fetch(new URL("/api/prompt", this.host.origin), {
      ...init,
      headers,
      redirect: "error",
      signal: init.signal ? AbortSignal.any([init.signal, workSignal]) : workSignal,
    });
  }
  async apiEventStreamDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "apiEventStream" || !this.apiEventStreamPrompted)
      throw new Error("API event proof phase refused");
    await this.minimalThinkingDrain(binding);
    const canonical = this.host.control.binding(binding.sessionId);
    if (canonical.nonce !== binding.nonce || canonical.name !== binding.name)
      throw new Error("API event canonical nonce changed");
    const state = await this.host.idle(binding.sessionId, true);
    const queue = record(state.queue);
    if (
      !Array.isArray(queue.steering) ||
      !Array.isArray(queue.followUp) ||
      queue.steering.length ||
      queue.followUp.length
    )
      throw new Error("API event queues not empty");
    const all = rows((await this.host.messages(binding.sessionId)).messages);
    const messages = all.filter((item) => item.role !== "system");
    const tree = await this.host.get(`/api/session/tree?sessionId=${binding.sessionId}`);
    const nodes = rows(tree.nodes);
    const user = nodes.find((item) => item.id === messages[0]?.entryId);
    const assistant = nodes.find((item) => item.id === messages[1]?.entryId);
    if (
      tree.sessionId !== binding.sessionId ||
      !user ||
      !assistant ||
      user.isOnActivePath !== true ||
      assistant.isOnActivePath !== true ||
      tree.leafId !== assistant.id
    )
      throw new Error("API event actual tree/history mismatch");
    let parent = assistant.parentId;
    const seen = new Set<unknown>();
    while (parent !== user.id) {
      if (typeof parent !== "string" || seen.has(parent) || seen.size >= nodes.length)
        throw new Error("API event actual user ancestry missing");
      seen.add(parent);
      const node = nodes.find((item) => item.id === parent);
      const message = all.find((item) => item.entryId === parent);
      if (!node || node.isOnActivePath !== true) throw new Error("API event foreign ancestor");
      if (node.type === "message") {
        if (!message || message.role !== "system" || message.parentEntryId !== node.parentId)
          throw new Error("API event unexpected conversation ancestor");
        assertImageArtifactSystem(message.raw);
      } else if (
        !["session_info", "model_change", "thinking_level_change"].includes(String(node.type))
      )
        throw new Error("API event unknown SDK metadata ancestor");
      parent = node.parentId;
    }
  }
  async verifyMinimalWorkers(binding: Binding): Promise<void> {
    const status = await this.host.get(`/api/sessions/${sessionKey(binding.sessionId)}/status`);
    if (
      status.sessionId !== binding.sessionId ||
      !Array.isArray(status.trackedWorkers) ||
      status.trackedWorkers.length !== 0 ||
      status.pendingWakeups !== 0 ||
      status.state !== "idle" ||
      status.settled !== true
    )
      throw new Error("Minimal actual empty dependency/worker status refused");
  }
  async minimalThinkingDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "apiEventStream") throw new Error("Wrong minimal thinking binding");
    // AFTER the last original live oracle: allow original800ms to finish normally.
    // No abort-first cleanup, gate release or extra browser settlement wait.
    await this.host.control.waitMarker(binding.sessionId, 1, "done");
    await this.host.idle(binding.sessionId, true);
    await this.host.preflight(binding);
    await this.verifyMinimalWorkers(binding);
    const attempts = this.host.control.attempts();
    if (
      attempts.length !== 1 ||
      attempts[0]?.sessionId !== binding.sessionId ||
      attempts[0].admitted !== 1 ||
      attempts[0].outcome !== "done"
    )
      throw new Error("Automatic thinking callback accounting refused");
    for (const marker of ["input", "context", "thinking-prefix", "done"] as const)
      if (!this.host.control.has(binding.sessionId, 1, marker))
        throw new Error("Automatic thinking receipt missing");
    for (const marker of ["error", "aborted", "held"] as const)
      if (this.host.control.has(binding.sessionId, 1, marker))
        throw new Error("Automatic thinking unexpectedly held/failed");
    if (this.host.control.has(binding.sessionId, 2, "input"))
      throw new Error("Automatic thinking extra input refused");
    const all = rows((await this.host.messages(binding.sessionId)).messages);
    all
      .filter((item) => item.role === "system")
      .forEach((item) => assertImageArtifactSystem(item.raw));
    const messages = all.filter((item) => item.role !== "system");
    const user = record(messages[0]?.raw);
    const assistant = record(messages[1]?.raw);
    const plan = plans[binding.scenario];
    if (
      messages.map((item) => item.role).join(",") !== "user,assistant" ||
      user.role !== "user" ||
      JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: plan.input }]) ||
      assistant.role !== "assistant" ||
      assistant.provider !== PROVIDER ||
      assistant.model !== MODEL ||
      assistant.api !== API ||
      assistant.stopReason !== "stop" ||
      JSON.stringify(assistant.content) !==
        JSON.stringify([
          { type: "thinking", thinking: plan.heading + plan.body },
          { type: "text", text: plan.final },
        ])
    )
      throw new Error("Automatic thinking native history/source mismatch");
    const ids = messages.map((item) => item.entryId);
    if (
      ids.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) ||
      new Set(ids).size !== 2
    )
      throw new Error("Automatic thinking actual entry identity missing");
  }
}
