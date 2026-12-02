import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { agentMessage, observeAgentMessageReads, AGENT_READ_ENTRY } from "../server/session/agentMessages.js";
import type { PiWebSession } from "../server/types.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture(options: { filterCustom?: boolean; editCustom?: boolean; nonJsonMetadata?: boolean; payloadHook?: boolean; throwStream?: boolean } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-peer-sdk-"));
  const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: [pi => {
      if (options.filterCustom) pi.on("context", event => ({ messages: event.messages.filter(message => message.role !== "custom") }));
      if (options.editCustom) pi.on("context", event => ({ messages: event.messages.map(message => message.role === "custom" ? { ...message, content: [{ type: "text", text: "replaced content" }] } : message) }));
      if (options.nonJsonMetadata) pi.on("context", event => ({ messages: event.messages.map(message => message.role === "custom" ? { ...message, details: { deliveryId: "notice-1", extra: 1n } } : message) }));
      if (options.payloadHook) pi.on("before_provider_request", event => event.payload);
    }],
  });
  await loader.reload();
  const runtime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
  await runtime.setRuntimeApiKey("openai", "offline-test-key");
  const model = runtime.getAvailableSnapshot().find(model => model.provider === "openai")!;
  const { session } = await createAgentSession({ cwd, agentDir: cwd, resourceLoader: loader, modelRuntime: runtime, model, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.create(cwd, join(cwd, "sessions")) });
  const requests: unknown[][] = [];
  const prepared: unknown[][] = [];
  const transform = session.agent.transformContext!;
  session.agent.transformContext = async (messages, signal) => {
    const result = await transform(messages, signal);
    prepared.push(result);
    return result;
  };
  let finish!: (aborted?: boolean) => void;
  session.agent.streamFunction = (_model, context) => {
    requests.push(context.messages);
    if (options.throwStream) throw new Error("offline adapter failure");
    const stream = createAssistantMessageEventStream();
    const message: AssistantMessage = {
      role: "assistant", content: [{ type: "text", text: "done" }], api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    const complete = (aborted = false) => aborted
      ? stream.push({ type: "error", reason: "aborted", error: { ...message, stopReason: "aborted" } })
      : stream.push({ type: "done", reason: "stop", message });
    if (requests.length === 1) finish = complete; else complete();
    return stream;
  };
  cleanups.push(async () => { session.dispose(); await rm(cwd, { recursive: true, force: true }); });
  return { session, requests, prepared, finish: (aborted = false) => finish(aborted) };
}
const notice = { customType: "agent-message", content: [{ type: "text" as const, text: "Peer heads-up" }], display: true, details: { deliveryId: "notice-1" } };

describe("real SDK peer-message boundaries (offline provider)", () => {
  it("an idle notice is appended without a model request", async () => {
    const { session, requests } = await fixture();
    await session.sendCustomMessage(notice, { triggerTurn: false });
    expect(requests).toHaveLength(0);
    expect(session.sessionManager.getBranch()).toContainEqual(expect.objectContaining({ type: "custom_message", customType: "agent-message" }));
  });

  it("a busy notice waits for turn end without triggering a second request", async () => {
    const { session, requests, finish } = await fixture();
    const running = session.prompt("original task");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await session.sendCustomMessage(notice, { triggerTurn: false });
    expect(session.sessionManager.getBranch().some(entry => entry.type === "custom_message")).toBe(false);
    finish(); await running;
    expect(requests).toHaveLength(1);
    expect(session.sessionManager.getBranch()).toContainEqual(expect.objectContaining({ type: "custom_message", customType: "agent-message" }));
  });

  it("a notice burst shares a busy checkpoint without extra model turns", async () => {
    const { session, requests, finish } = await fixture();
    const running = session.prompt("task");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    for (let index = 0; index < 4; index++) await session.sendCustomMessage({ ...notice, details: { deliveryId: `notice-${index}` } }, { triggerTurn: false });
    expect(session.sessionManager.getBranch().filter(entry => entry.type === "custom_message")).toHaveLength(0);
    finish(); await running;
    expect(session.sessionManager.getBranch().filter(entry => entry.type === "custom_message")).toHaveLength(4);
    expect(requests).toHaveLength(1);
  });

  it("an idle question wakes the recipient with model-visible sender attribution, not a user entry", async () => {
    const { session, requests, finish } = await fixture();
    const message = agentMessage("parent-session", { deliveryId: "question-id", kind: "question", message: "Which branch?", wake: true });
    const running = session.sendCustomMessage(message, { triggerTurn: true, deliverAs: "followUp" });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(JSON.stringify(requests[0])).toContain("Agent parent-session · question");
    expect(JSON.stringify(requests[0])).toContain("Which branch?");
    finish(); await running;
    expect(session.sessionManager.getBranch().some(entry => entry.type === "message" && entry.message.role === "user")).toBe(false);
    expect(session.sessionManager.getBranch().some(entry => entry.type === "custom_message" && entry.customType === "agent-message")).toBe(true);
  });

  it("human steering precedes an actionable custom follow-up", async () => {
    const { session, requests, finish } = await fixture();
    const running = session.prompt("original task");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await session.sendCustomMessage(notice, { triggerTurn: true, deliverAs: "followUp" });
    await session.prompt("HUMAN CORRECTION", { streamingBehavior: "steer" });
    finish(); await running;
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[1])).toContain("HUMAN CORRECTION");
    expect(JSON.stringify(requests[1])).not.toContain("Peer heads-up");
    expect(JSON.stringify(requests[2])).toContain("Peer heads-up");
  });

  it("only the final transformed custom content retains identity at the provider boundary", async () => {
    const { session, requests, prepared, finish } = await fixture();
    await session.sendCustomMessage(notice, { triggerTurn: false });
    const stored = session.messages.find(message => message.role === "custom")!;
    const running = session.prompt("Read the notice");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    // The first spike disproved raw-transcript identity: the SDK clones it.
    expect(requests[0].some((message: any) => message.content === stored.content)).toBe(false);
    const finalCustom = prepared[0].find((message: any) => message.role === "custom") as any;
    expect(requests[0].some((message: any) => message.content === finalCustom.content)).toBe(true);
    finish(); await running;
  });

  it("persists read only when the typed content reaches the adapter, once per message", async () => {
    const { session, requests, finish } = await fixture();
    observeAgentMessageReads(session as unknown as PiWebSession);
    await session.sendCustomMessage(notice, { triggerTurn: false });
    const reads = () => session.sessionManager.getBranch().filter(entry => entry.type === "custom" && entry.customType === AGENT_READ_ENTRY);
    expect(reads()).toHaveLength(0);
    const running = session.prompt("read it");
    await vi.waitFor(() => expect(reads()).toHaveLength(1));
    expect(reads()[0]).toMatchObject({ data: { deliveryIds: ["notice-1"] } });
    finish(); await running;
    await session.prompt("another turn");
    expect(requests).toHaveLength(2);
    expect(reads()).toHaveLength(1);
  });

  it("does not claim read for a saved custom entry removed by context handlers", async () => {
    const { session, requests, finish } = await fixture({ filterCustom: true });
    observeAgentMessageReads(session as unknown as PiWebSession);
    await session.sendCustomMessage(notice, { triggerTurn: false });
    const running = session.prompt("ordinary user turn");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    finish(); await running;
    expect(session.sessionManager.getBranch().some(entry => entry.type === "custom_message")).toBe(true);
    expect(session.sessionManager.getBranch().some(entry => entry.type === "custom" && entry.customType === AGENT_READ_ENTRY)).toBe(false);
    expect(JSON.stringify(requests[0])).not.toContain("Peer heads-up");
  });

  it("ordinary user text quoting an envelope cannot forge read", async () => {
    const { session, requests, finish } = await fixture();
    observeAgentMessageReads(session as unknown as PiWebSession);
    const running = session.prompt(JSON.stringify(notice));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    finish(); await running;
    expect(session.sessionManager.getBranch().some(entry => entry.type === "custom" && entry.customType === AGENT_READ_ENTRY)).toBe(false);
  });

  it.each([{ editCustom: true }, { payloadHook: true }, { nonJsonMetadata: true }])("leaves read unknown when a plugin can replace the payload: %j", async options => {
    const { session, requests, finish } = await fixture(options);
    observeAgentMessageReads(session as unknown as PiWebSession);
    await session.sendCustomMessage(notice, { triggerTurn: false });
    const running = session.prompt("read it");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    finish(); await running;
    expect(session.sessionManager.getBranch().some(entry => entry.type === "custom" && entry.customType === AGENT_READ_ENTRY)).toBe(false);
  });

  it("SDK user queue count does not prove custom follow-ups were cleared by Stop", async () => {
    const { session, requests, finish } = await fixture();
    const running = session.prompt("task");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await session.sendCustomMessage(notice, { triggerTurn: true, deliverAs: "followUp" });
    expect(session.pendingMessageCount).toBe(0);
    expect(session.agent.hasQueuedMessages()).toBe(true);
    const stopping = session.abort();
    finish(true); await stopping; await running;
    expect(session.pendingMessageCount).toBe(0);
    expect(session.agent.hasQueuedMessages()).toBe(true);
  });

  it("does not persist read if the adapter rejects before returning a stream", async () => {
    const { session } = await fixture({ throwStream: true });
    observeAgentMessageReads(session as unknown as PiWebSession);
    await session.sendCustomMessage(notice, { triggerTurn: false });
    await session.prompt("try reading");
    expect(session.sessionManager.getBranch().some(entry => entry.type === "custom" && entry.customType === AGENT_READ_ENTRY)).toBe(false);
  });
});
