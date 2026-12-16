import { existsSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "ws";
import {
  API,
  MODEL,
  PROVIDER,
  inputForRequest,
  isQueueScenario,
  plans,
  queuePlans,
  sessionKey,
  type Binding,
  type QueueInputReceipt,
} from "./scriptedProviderControl.js";

import { record, rows } from "./scriptedHostHttp.js";
import type { ScriptedProviderHostApp } from "./scriptedProviderHostApp.js";

export class ScriptedHostStreams {
  constructor(private readonly host: ScriptedProviderHostApp) {}
  readonly sockets: Array<{
    socket: WebSocket;
    closed: Promise<void>;
    isClosed(): boolean;
    failure(): Error | undefined;
  }> = [];
  async observePrefix(
    binding: Binding,
    capture?: (wire: Record<string, unknown>) => void,
  ): Promise<{
    close(): void;
    prefix(): Promise<{
      sessionId: string;
      text: string;
      deltas: number;
      cumulativePartial: false;
    }>;
  }> {
    if (binding.scenario !== "apiEventStream") await this.host.preflight(binding);
    const ticket = await this.host.request("/api/ws-ticket", {}, 201);
    if (typeof ticket.ticket !== "string" || ticket.ticket.length > 512)
      throw new Error("Invalid normal WS ticket");
    const url = new URL("/ws", this.host.origin);
    url.protocol = "ws:";
    url.searchParams.set("ticket", ticket.ticket);
    url.searchParams.set("sessionId", binding.sessionId);
    url.searchParams.set("clientId", "scripted-fixture-client");
    const socket = new WebSocket(url, {
      headers: {
        Origin: this.host.origin,
        "x-pi-web-client-id": "scripted-fixture-client",
        "x-scripted-fixture-user": "synthetic-owner",
      },
      maxPayload: 128 * 1024,
      handshakeTimeout: this.host.budget.remaining("work"),
    });
    let closed = false;
    let hello = false;
    let failure: Error | undefined;
    let text = "";
    let deltas = 0;
    let count = 0;
    let prefix:
      { sessionId: string; text: string; deltas: number; cumulativePartial: false } | undefined;
    const changed = new Set<() => void>();
    const notify = () => {
      for (const listener of changed) listener();
    };
    const close = new Promise<void>((resolve) =>
      socket.once("close", () => {
        closed = true;
        notify();
        resolve();
      }),
    );
    this.sockets.push({ socket, closed: close, isClosed: () => closed, failure: () => failure });
    socket.on("error", () => {
      failure ??= new Error("Owned WS transport failed");
      notify();
    });
    socket.on("message", (data, binary) => {
      try {
        this.host.budget.remaining(this.host.closing ? "cleanup" : "work");
        if (binary || !Buffer.isBuffer(data) || data.length > 128 * 1024 || ++count > 512)
          throw new Error("Owned WS receipt bound exceeded");
        const wire = record(JSON.parse(data.toString("utf8")));
        capture?.(wire); // retain every native wire event, including user/system starts
        if (wire.type === "hello") {
          if (wire.sessionId !== binding.sessionId) throw new Error("Wrong actual-session hello");
          hello = true;
          notify();
          return;
        }
        if (!hello || wire.type !== "agent_event" || wire.sessionId !== binding.sessionId) return;
        const event = record(wire.event);
        if (event.type !== "message_update") return;
        const delta = record(event.assistantMessageEvent);
        if (delta.type !== "text_delta") return;
        if (
          Object.hasOwn(delta, "partial") ||
          typeof delta.delta !== "string" ||
          delta.delta.length + text.length > 512
        )
          throw new Error("Unexpected Main mapped delta shape");
        text += delta.delta;
        deltas++;
        if (text === "Prefix — ")
          prefix = { sessionId: binding.sessionId, text, deltas, cumulativePartial: false };
        notify();
      } catch {
        failure ??= new Error("Owned actual wire observation failed");
        notify();
      }
    });
    const until = (condition: () => boolean): Promise<void> => {
      const remaining = this.host.budget.remaining("work");
      return new Promise((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer);
          changed.delete(inspect);
          error ? reject(error) : resolve();
        };
        const inspect = () => {
          if (failure) finish(failure);
          else if (condition()) finish();
          else if (closed) finish(new Error("Owned WS closed before checkpoint"));
        };
        const timer = setTimeout(
          () => finish(new Error("Actual wire checkpoint deadline exceeded")),
          remaining,
        );
        changed.add(inspect);
        inspect();
      });
    };
    if (binding.scenario === "apiEventStream") {
      socket.once("open", notify);
      await until(() => socket.readyState === WebSocket.OPEN); // original open checkpoint only
    } else await until(() => hello); // existing prefix callers retain their hello checkpoint
    return {
      close: () => socket.close(),
      prefix: async () => {
        await until(() => prefix !== undefined);
        if (!prefix) throw new Error("Missing actual prefix receipt");
        return prefix;
      },
    };
  }
  requireQueueInputs(binding: Binding): readonly QueueInputReceipt[] {
    const canonical = this.host.control.binding(binding.sessionId);
    if (
      !isQueueScenario(canonical.scenario) ||
      canonical.scenario !== binding.scenario ||
      canonical.nonce !== binding.nonce ||
      canonical.name !== binding.name ||
      existsSync(
        join(this.host.control.root, `${sessionKey(binding.sessionId)}.1.model.release.json`),
      ) ||
      !this.host.control.has(binding.sessionId, 1, "held") ||
      this.host.control.has(binding.sessionId, 1, "done") ||
      this.host.control.has(binding.sessionId, 1, "error") ||
      this.host.control.has(binding.sessionId, 1, "aborted")
    )
      throw new Error("Queue initial request not held");
    const inputs = this.host.control.queueInputs(binding.sessionId);
    if (inputs.length !== queuePlans[canonical.scenario].inputs.length)
      throw new Error("Incomplete finite queued admissions");
    return inputs;
  }
  async queueDrain(
    binding: Binding,
  ): Promise<{ requests: number; inputs: readonly QueueInputReceipt[]; pendingMessageCount: 0 }> {
    await this.host.preflight(binding);
    if (!isQueueScenario(binding.scenario)) throw new Error("Not a finite queue plan");
    const plan = queuePlans[binding.scenario];
    const requests = plan.inputs.length + 1;
    await this.host.control.waitMarker(binding.sessionId, requests, "done");
    const state = await this.host.idle(binding.sessionId, true);
    const queue = record(state.queue);
    if (
      !Array.isArray(queue.steering) ||
      !Array.isArray(queue.followUp) ||
      queue.steering.length !== 0 ||
      queue.followUp.length !== 0
    )
      throw new Error("SDK queue did not naturally drain");
    const inputs = this.host.control.queueInputs(binding.sessionId);
    if (inputs.length !== plan.inputs.length)
      throw new Error("Incomplete queued admissions after drain");
    const attempts = this.host.control.attempts();
    if (
      attempts.length !== requests ||
      attempts.some(
        (item, index) =>
          item.sessionId !== binding.sessionId ||
          item.attempt !== index + 1 ||
          item.admitted !== index + 1 ||
          item.outcome !== "done",
      )
    )
      throw new Error("Unexpected natural queue attempts");
    for (let request = 1; request <= requests; request++) {
      if (
        !this.host.control.has(binding.sessionId, request, "request") ||
        !this.host.control.has(binding.sessionId, request, "done") ||
        this.host.control.has(binding.sessionId, request, "error") ||
        this.host.control.has(binding.sessionId, request, "aborted") ||
        (request > 1 && !this.host.control.has(binding.sessionId, request, "context"))
      )
        throw new Error("Incomplete natural queue context/completion");
    }
    const messages = rows((await this.host.messages(binding.sessionId)).messages);
    const turns = messages.filter((item) => item.role === "user" || item.role === "assistant");
    if (turns.length !== requests * 2) throw new Error("Unexpected stored queue history length");
    for (let index = 0; index < turns.length; index++) {
      const item = turns[index]!;
      if (index % 2 === 0) {
        if (item.role !== "user" || item.text !== inputForRequest(binding.scenario, index / 2 + 1))
          throw new Error("Unexpected stored queue user order");
      } else {
        const raw = record(item.raw);
        if (
          item.role !== "assistant" ||
          item.text !== plans[binding.scenario].final ||
          raw.stopReason !== "stop" ||
          raw.provider !== PROVIDER ||
          raw.model !== MODEL ||
          raw.api !== API
        )
          throw new Error("Unexpected stored queue assistant");
      }
    }
    // Public scoped queue arrays are empty and settled idle additionally covers
    // the SDK pending-count runtime predicate; this is not an abort receipt.
    return { requests, inputs, pendingMessageCount: 0 };
  }

  async close(): Promise<void> {
    const results = await Promise.allSettled(
      this.sockets.map(async (item) => {
        item.socket.close();
        await Promise.race([
          item.closed,
          new Promise<void>((resolve) =>
            setTimeout(() => {
              item.socket.terminate();
              resolve();
            }, 1000),
          ),
        ]);
        if (item.failure()) throw item.failure();
      }),
    );
    const errors = results.filter((item) => item.status === "rejected");
    if (errors.length)
      throw new AggregateError(
        errors.map((item) => item.reason),
        "WebSocket cleanup failed",
      );
  }
}
