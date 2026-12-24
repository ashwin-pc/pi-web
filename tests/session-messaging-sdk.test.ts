import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { agentMessage } from "../server/session/agentMessages.js";
import { PiSessionHandle } from "../server/session/piHandle.js";
import { LocalSessionService } from "../server/session/service.js";
import type { PiWebSession } from "../server/types.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-peer-sdk-"));
  const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  await loader.reload();
  const runtime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
  await runtime.setRuntimeApiKey("openai", "offline-test-key");
  const model = runtime.getAvailableSnapshot().find(model => model.provider === "openai")!;
  const { session } = await createAgentSession({ cwd, agentDir: cwd, resourceLoader: loader, modelRuntime: runtime, model, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.create(cwd, join(cwd, "sessions")) });
  const requests: unknown[][] = [];
  let finish!: (aborted?: boolean) => void;
  // Offline provider fixture, not a production hook or a real model request.
  session.agent.streamFunction = (_model, context) => {
    requests.push(context.messages);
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
  return { session, runtime, cwd, requests, finish: (aborted = false) => finish(aborted) };
}
it("a rejected Pi edit restores the original leaf and lets the same staged draft be sent after auth repair", async () => {
  const { session, runtime, cwd, requests, finish } = await fixture();
  const running = session.prompt("original question");
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  finish(); await running;
  const service = new LocalSessionService({
    modelRuntime: runtime, sessionFactory: { create: async () => ({ session: session as unknown as PiWebSession }), list: async () => [] },
    additionalExtensionPaths: () => [], globalCwd: () => cwd, clientCount: () => 0,
    sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => undefined },
  });
  try {
    const { sessionId } = await service.initialize();
    const before = session.sessionManager.getLeafId();
    const original = await service.messages(sessionId);
    const editTarget = original.find(message => message.role === 'user')!.editTarget!;
    expect(editTarget.effect).toBe('branch');
    const input = { editTarget, message: 'corrected question', attachments: [], mode: 'steer', clientMessageId: 'rejected' };
    // Keep the SDK's actual prompt validation and session navigation. Only
    // the isolated auth lookup is unavailable, not the provider transport.
    const configured = vi.spyOn(runtime, 'hasConfiguredAuth').mockReturnValue(false);
    const check = vi.spyOn(runtime, 'checkAuth').mockResolvedValue(undefined);
    try {
      await expect(service.prompt(sessionId, input)).rejects.toThrow(/API key|authentication/i);
      expect(check).toHaveBeenCalled();
      expect(requests).toHaveLength(1);
      expect(session.sessionManager.getLeafId()).toBe(before);
      expect(await service.messages(sessionId)).toEqual(original);
    } finally { configured.mockRestore(); check.mockRestore(); }
    await expect(service.prompt(sessionId, { ...input, clientMessageId: 'retry' })).resolves.toMatchObject({ admission: 'confirmed' });
    await vi.waitFor(() => expect(session.isIdle).toBe(true));
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1])).toContain('corrected question');
    expect(JSON.stringify(requests[1])).not.toContain('original question');
    expect(session.sessionManager.getEntry(before!)).toBeDefined();
  } finally { await service.disposeAll(); }
});

const notice = { customType: "agent-message", content: [{ type: "text" as const, text: "Peer heads-up" }], display: true, details: { deliveryId: "notice-1" } };

describe("real SDK peer-message boundaries (offline provider)", () => {
  it("core leaves the public SDK context and stream hooks untouched", async () => {
    const { session } = await fixture();
    const transform = session.agent.transformContext;
    const stream = session.agent.streamFunction;
    const entries = session.sessionManager.getBranch();
    new PiSessionHandle(session as unknown as PiWebSession);
    expect(session.agent.transformContext).toBe(transform);
    expect(session.agent.streamFunction).toBe(stream);
    expect(session.sessionManager.getBranch()).toEqual(entries);
  });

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
    const message = agentMessage("parent-session", { deliveryId: "question-id", label: "question", message: "Which branch?", wake: true });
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
});
