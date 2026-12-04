import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { LocalSessionService } from "../server/session/service.js";
import { agentMessage } from "../server/session/agentMessages.js";
import type { PiWebSession } from "../server/types.js";

it("reads original custom-message text from real SDK live and saved entries without provider calls", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-custom-reference-"));
  const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
  let service: LocalSessionService | undefined;
  try {
    await loader.reload();
    const runtime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
    await runtime.setRuntimeApiKey("openai", "offline-test-key");
    const model = runtime.getAvailableSnapshot().find(model => model.provider === "openai")!;
    const manager = SessionManager.create(cwd, join(cwd, "sessions"));
    // Seed an established conversation: the SDK intentionally defers disk writes
    // in an entirely new session until its first assistant entry.
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "Existing reply" }], api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as AssistantMessage);
    ({ session } = await createAgentSession({ cwd, agentDir: cwd, resourceLoader: loader, modelRuntime: runtime, model, settingsManager: SettingsManager.inMemory(), sessionManager: manager }));
    const stream = vi.fn(() => { throw new Error("Unexpected provider call"); });
    session.agent.streamFunction = stream;
    const message = agentMessage("source-session", { deliveryId: "12345678-1234-1234-1234-123456789abc", label: "notice", message: " /literal heads-up\n\nKeep the original text. ", wake: false });
    await session.sendCustomMessage(message, { triggerTurn: false, deliverAs: "followUp" });
    const entry = manager.getBranch().at(-1)!;
    expect(entry.type).toBe("custom_message");
    const expected = `[custom] ${message.content[0].text}`;
    const genericText = `Generic report ${"x".repeat(500)}`;
    const genericId = manager.appendCustomMessageEntry("opaque-extension-type", genericText, true, { private: "DO NOT EXPOSE", presentation: { kind: "expandable-report", body: "UI ONLY" } });
    const hiddenId = manager.appendCustomMessageEntry("opaque-hidden", "HIDDEN TEXT", false, { private: "DO NOT EXPOSE" });
    const sessionId = manager.getSessionId();
    const path = manager.getSessionFile()!;
    const before = await readFile(path, "utf8");
    const create = vi.fn(async () => ({ session: session as unknown as PiWebSession }));
    service = new LocalSessionService({ modelRuntime: runtime, sessionFactory: { create, list: async () => [{ id: sessionId, path, cwd, name: "", firstMessage: "", allMessagesText: "", created: new Date(), modified: new Date(), messageCount: 4 }] }, additionalExtensionPaths: () => [], sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => undefined }, globalCwd: () => cwd, clientCount: () => 0 });
    for (const live of [false, true]) {
      if (live) await service.initialize();
      const tail = await service.readSession({ sessionId }, 20);
      expect(tail.entries).toContainEqual({ entryId: entry.id, text: expected, truncated: false });
      expect(tail.entries).toContainEqual({ entryId: genericId, text: `[custom] ${genericText.slice(0, 399)}…`, truncated: true });
      expect(tail.entries.some(entry => entry.entryId === hiddenId)).toBe(false);
      expect(JSON.stringify(tail)).not.toMatch(/UI ONLY|DO NOT EXPOSE|HIDDEN TEXT/);
      const exact = await service.readSession({ sessionId, entryId: entry.id }, 20);
      expect(exact.entries).toEqual([{ entryId: entry.id, text: expected, truncated: false }]);
      const genericExact = await service.readSession({ sessionId, entryId: genericId }, 20);
      expect(genericExact.entries).toEqual([{ entryId: genericId, text: `[custom] ${genericText}`, truncated: false }]);
      await expect(service.readSession({ sessionId, entryId: hiddenId }, 20)).rejects.toThrow("Referenced entry has no readable text");
    }
    expect(stream).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1); // cold reads never open a runtime
    expect(await readFile(path, "utf8")).toBe(before);
  } finally {
    if (service) await service.disposeAll();
    else session?.dispose();
    await rm(cwd, { recursive: true, force: true });
  }
});
