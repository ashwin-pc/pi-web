import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import type { PiEvent } from "../src/app/types.js";
import { createRealtime, shouldRefreshSessionsForPiEvent } from "../src/realtime/realtime.js";

describe("session refresh fanout contract", () => {
  it("refreshes once at terminal reconciliation points, not for every persisted message", () => {
    expect(shouldRefreshSessionsForPiEvent({ type: "agent_settled" } as any)).toBe(true);
    expect(shouldRefreshSessionsForPiEvent({ type: "compaction_end", willRetry: false } as any)).toBe(true);
    expect(shouldRefreshSessionsForPiEvent({ type: "compaction_end", willRetry: true } as any)).toBe(false);
    for (const type of ["message_end", "agent_end", "session_info_changed"]) {
      expect(shouldRefreshSessionsForPiEvent({ type } as any)).toBe(false);
    }
  });

  it("coalesces a turn and patches rename/delete without snapshots", async () => {
    const source = await readFile(new URL("../src/realtime/realtime.ts", import.meta.url), "utf8");
    expect(source).toContain("if (sessionRefreshTimer !== undefined) return;");
    expect(source).toContain("if (sessionRefreshInFlight) {\n      sessionRefreshQueued = true;");
    expect(source).toContain("sessions.removeSession(String(data.sessionId || \"\"))");
    expect(source).toContain("sessions.updateSessionName(String(data.sessionId || \"\"), String(data.event.name || \"\"))");
    expect(source).not.toMatch(/session_deleted[\s\S]{0,100}scheduleSessionRefresh/);
  });
});

// Frontend consumer seams only: no SDK instance, native callback or history DTO.
function compactionConsumer(refresh: () => Promise<void> = async () => {}) {
  const body = { textContent: "" };
  const node = {
    isConnected: true,
    className: "",
    querySelector: (selector: string) => selector === ".body" ? body : null,
  } as unknown as HTMLDivElement;
  const state = { currentSessionId: "current", sessionsById: {} } satisfies Pick<Parameters<typeof createRealtime>[0]["state"], "currentSessionId" | "sessionsById">;
  let navigation = 0;
  const patchRuntime = vi.fn();
  const scrollToBottom = vi.fn();
  const refreshMessages = vi.fn(refresh);
  const markSessionRead = vi.fn(async () => {});
  const sessions = {
    markSessionRead,
    navigationGeneration: () => navigation,
  } satisfies Pick<Parameters<typeof createRealtime>[0]["sessions"], "markSessionRead" | "navigationGeneration">;
  const addMessage = vi.fn((_role: "system", _text: string, _extraClass?: string) => node);
  // Only the compaction branch is exercised; unrelated controller seams are inert.
  const controller = createRealtime({
    state,
    sessionState: { patchRuntime },
    messages: { scrollToBottom },
    sessions,
    status: { refreshSessionTitle: vi.fn() },
    refreshMessages,
    addMessage,
  } as unknown as Parameters<typeof createRealtime>[0]);
  return { controller, state, patchRuntime, scrollToBottom, refreshMessages, markSessionRead, addMessage, body, node, advanceNavigation: () => { navigation += 1; } };
}

const completedCompaction: PiEvent = { type: "compaction_end", reason: "manual", result: {} };

describe("compaction completion publication contract", () => {
  it("ends activity before the existing refresh without publishing a provisional historical card", async () => {
    let resolve!: () => void;
    const request = new Promise<void>(done => { resolve = done; });
    const consumer = compactionConsumer(() => request);
    consumer.controller.handlePiEvent(completedCompaction);
    expect(consumer.patchRuntime).toHaveBeenCalledWith("current", { isCompacting: false, isRetrying: false }, { kind: "end" });
    expect(consumer.refreshMessages).toHaveBeenCalledOnce();
    expect(consumer.patchRuntime.mock.invocationCallOrder[0]!).toBeLessThan(consumer.refreshMessages.mock.invocationCallOrder[0]!);
    expect(consumer.addMessage).not.toHaveBeenCalled();
    expect(consumer.scrollToBottom).toHaveBeenCalledOnce();
    expect(consumer.markSessionRead).not.toHaveBeenCalled();
    resolve();
    await request;
    expect(consumer.markSessionRead).toHaveBeenCalledOnce();
    expect(consumer.addMessage).not.toHaveBeenCalled();
  });

  it("does not turn a resolved no-apply refresh into a historical card or a new request", async () => {
    const request = Promise.resolve();
    const consumer = compactionConsumer(() => request);
    consumer.controller.handlePiEvent(completedCompaction);
    consumer.state.currentSessionId = "other";
    await request;
    expect(consumer.refreshMessages).toHaveBeenCalledOnce();
    expect(consumer.addMessage).not.toHaveBeenCalled();
    expect(consumer.patchRuntime).toHaveBeenCalledTimes(1);
    expect(consumer.patchRuntime).toHaveBeenCalledWith("current", { isCompacting: false, isRetrying: false }, { kind: "end" });
  });

  it("does not mark read after the navigation generation changes with the same session ID", async () => {
    let resolve!: () => void;
    const request = new Promise<void>(done => { resolve = done; });
    const consumer = compactionConsumer(() => request);
    consumer.controller.handlePiEvent(completedCompaction); // public void handler starts the real async reconciliation
    consumer.advanceNavigation(); // overview/another open invalidates this generation without requiring a different SID
    resolve();
    await request;
    expect(consumer.refreshMessages).toHaveBeenCalledOnce();
    expect(consumer.markSessionRead).not.toHaveBeenCalled();
    expect(consumer.addMessage).not.toHaveBeenCalled();
    expect(consumer.patchRuntime).toHaveBeenCalledTimes(1);
    expect(consumer.scrollToBottom).toHaveBeenCalledOnce();
  });

  it("keeps ended activity and existing error feedback when the refresh fails", async () => {
    const error = new Error("controlled history refresh failure");
    const request = Promise.reject(error);
    const consumer = compactionConsumer(() => request);
    consumer.controller.handlePiEvent(completedCompaction);
    await request.catch(() => undefined);
    expect(consumer.patchRuntime).toHaveBeenCalledWith("current", { isCompacting: false, isRetrying: false }, { kind: "end" });
    expect(consumer.addMessage).toHaveBeenCalledTimes(1);
    expect(consumer.addMessage).toHaveBeenCalledWith("system", error.message, "error");
    expect(consumer.markSessionRead).not.toHaveBeenCalled();
    expect(consumer.refreshMessages).toHaveBeenCalledOnce();
  });

  it.each([
    { event: { type: "compaction_end", reason: "manual", aborted: true }, text: "Compaction cancelled.", className: "message system compaction" },
    { event: { type: "compaction_end", reason: "manual", errorMessage: "controlled compaction failure" }, text: "Compaction failed: controlled compaction failure", className: "message system compaction error" },
    { event: { type: "compaction_end", reason: "manual", aborted: true, errorMessage: "controlled compaction failure" }, text: "Compaction cancelled.", className: "message system compaction" },
  ])("preserves nonpersisted terminal feedback: $text", ({ event, text, className }) => {
    const consumer = compactionConsumer();
    consumer.controller.handlePiEvent(event as PiEvent);
    expect(consumer.body.textContent).toBe(text);
    expect(consumer.node.className).toBe(className);
    expect(consumer.addMessage).toHaveBeenCalledOnce();
    expect(consumer.scrollToBottom).toHaveBeenCalledOnce();
    expect(consumer.refreshMessages).not.toHaveBeenCalled();
    expect(consumer.patchRuntime).toHaveBeenCalledWith("current", { isCompacting: false, isRetrying: false }, { kind: "end" });
  });

  it("preserves retry progress instead of publishing completion or refreshing", () => {
    const consumer = compactionConsumer();
    consumer.controller.handlePiEvent({ ...completedCompaction, willRetry: true });
    expect(consumer.patchRuntime).toHaveBeenCalledWith("current", { isCompacting: false, isRetrying: true }, { kind: "progress", label: "waiting to retry", lastActivityAt: undefined });
    expect(consumer.addMessage).not.toHaveBeenCalled();
    expect(consumer.refreshMessages).not.toHaveBeenCalled();
    expect(consumer.scrollToBottom).not.toHaveBeenCalled();
  });

  it("does not add a replay GET or a synthetic successful historical card", () => {
    const consumer = compactionConsumer();
    consumer.controller.handlePiEvent(completedCompaction, true);
    expect(consumer.patchRuntime).toHaveBeenCalledWith("current", { isCompacting: false, isRetrying: false }, { kind: "end" });
    expect(consumer.addMessage).not.toHaveBeenCalled();
    expect(consumer.refreshMessages).not.toHaveBeenCalled();
    expect(consumer.markSessionRead).not.toHaveBeenCalled();
    expect(consumer.scrollToBottom).toHaveBeenCalledOnce();
  });

  it("retains canonical refresh invalidation and session routing rather than inventing an applied certificate", async () => {
    const source = await readFile(new URL("../src/messages/messageList.ts", import.meta.url), "utf8");
    expect(source).toContain("if (refreshId !== refreshSerial || mutationAtStart !== mutationSerial) return;");
    const realtime = await readFile(new URL("../src/realtime/realtime.ts", import.meta.url), "utf8");
    expect(realtime).toContain("if (appliesToCurrentSession) handlePiEvent(data.event, isReplay, data);");
    expect(realtime).toContain('if (isReplay && appliesToCurrentSession) {');
    expect(realtime).toContain('messages.appendCommittedMessage(committed, {');
  });

});
