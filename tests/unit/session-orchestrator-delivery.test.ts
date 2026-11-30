import { appendFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import fs, { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { AgentSession, createAgentSession, DefaultResourceLoader, ModelRuntime, parseSessionEntries, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompletionDelivery, SavedReceiptReader, CLAIM_CAPACITY, type CompletionInput, type CompletionMessage } from "../../examples/pi-web-extensions/session-orchestrator/delivery.js";
import { PiSessionHandle as HostSessionHandle } from "../../server/session/piHandle.js";

// Test-only adapter keeps the real-SDK regression inventory at the new boundary.
type PiWebSession = {
  sessionId: string;
  sessionFile: string;
  sessionManager: { getSessionFile?: () => string | undefined; [key: string]: any };
  sendCustomMessage?: (message: CompletionMessage, options?: { triggerTurn: boolean; deliverAs: "steer" }) => Promise<void>;
  abort: () => Promise<void>;
  dispose?: () => void;
  [key: string]: any;
};
class CompletionDeferredError extends Error {}
class CompletionNotAdmittedError extends Error {
  constructor(cause: Error) { super(cause.message, { cause }); }
}
class PiSessionHandle {
  constructor(private raw: PiWebSession) {}
  sendCompletion(message: CompletionMessage) { return this.raw.sendCustomMessage!(message, { triggerTurn: true, deliverAs: "steer" }); }
  async dispose(_reason: string) { await this.raw.abort(); this.raw.dispose?.(); }
}
const coordinators = new Map<string, CompletionDelivery>();
class CompletionOutbox<T extends PiWebSession> {
  constructor(private send: (raw: T, message: CompletionMessage) => unknown, private errors: (...args: any[]) => void, _unused?: (raw: T) => unknown) {}
  async deliver(raw: T, input: CompletionInput) {
    const path = raw.sessionManager?.getSessionFile ? raw.sessionManager.getSessionFile() : raw.sessionFile;
    const key = path || raw.sessionId;
    let coordinator = coordinators.get(key);
    if (!coordinator) coordinators.set(key, coordinator = new CompletionDelivery());
    const normalized = { ...input, message: { ...input.message, details: { ...input.message.details, deliveryId: input.deliveryId } } };
    const result = await coordinator.deliver({ sessionId: raw.sessionId, sessionFile: path }, normalized, async message => {
      try { await this.send(raw, message); } catch (error) { this.errors("send failed", error); }
    }, () => true);
    if (result.reason?.match(/identity uncertain|replaced or truncated/)) throw Object.assign(new Error(result.reason), { status: 503 });
    return result;
  }
}

// Count actual JSONL bytes returned by both the old whole-file path and the
// incremental FileHandle path. Wall-clock-only checks miss event-loop work.
const io = vi.hoisted(() => ({ path: "", bytes: 0 }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      const result = await fs.readFile(...args);
      if (args[0] === io.path) io.bytes += Buffer.byteLength(result);
      return result;
    },
    open: async (...args: Parameters<typeof fs.open>) => {
      const file = await fs.open(...args);
      if (args[0] === io.path) {
        const readFile = file.readFile.bind(file);
        file.readFile = (async (...parameters: any[]) => {
          const result = await (readFile as any)(...parameters);
          io.bytes += Buffer.byteLength(result);
          return result;
        }) as typeof file.readFile;
        const read = file.read.bind(file);
        file.read = (async (...parameters: any[]) => {
          const result = await (read as any)(...parameters);
          io.bytes += result.bytesRead;
          return result;
        }) as typeof file.read;
      }
      return file;
    },
  };
});

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const input: CompletionInput = { deliveryId: "worker:task-1:finished", message: { customType: "worker-wakeup", content: "Outcome: done", display: true, details: { workers: [] } } };
// Logical tests must not rely on filenames to isolate process-global claims.
// Keep the delivery ID stable within each test, including reload/replay steps.
// Never clear the shared registry to obtain isolation.
beforeEach(() => { input.deliveryId = `worker:${randomUUID()}:finished`; });
const header = `${JSON.stringify({ type: "session", version: 3, id: "parent", cwd: "/tmp" })}\n`;
function record(id = "saved", nested = false) {
  const message = { ...input.message, details: { ...input.message.details, deliveryId: input.deliveryId } };
  return JSON.stringify(nested ? { type: "message", id, message: { role: "custom", ...message } } : { type: "custom_message", id, ...message });
}
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "pi-web-completion-")); directories.push(directory);
  const path = join(directory, "parent.jsonl"); await writeFile(path, header);
  return runtime(path);
}
function runtime(path: string) {
  const queue: CompletionMessage[] = [];
  // A restarted SDK SessionManager loads persisted entries into memory.
  const entries: any[] = parseSessionEntries(readFileSync(path, "utf8"));
  const errors = vi.fn();
  const raw = {
    sessionId: "parent", sessionFile: path, isStreaming: false, isIdle: true, pendingMessageCount: 0,
    agent: { state: { messages: [] as unknown[] } }, sessionManager: { getEntries: () => entries },
    abort: vi.fn(async () => {}), subscribe: () => () => {}, dispose: vi.fn(),
    sendCustomMessage: vi.fn(async (message: CompletionMessage) => { queue.push(message); }),
  } as unknown as PiWebSession;
  const makeOutbox = () => new CompletionOutbox<PiWebSession>((value, message) => new PiSessionHandle(value).sendCompletion(message), errors, value => new PiSessionHandle(value));
  async function consume(persist = true) {
    for (const message of queue.splice(0)) {
      const entry = { type: "custom_message", id: `saved-${entries.filter(entry => entry.type === "custom_message").length}`, ...message };
      entries.push(entry); raw.agent.state.messages.push({ role: "custom", ...message });
      if (persist) await appendFile(path, `${JSON.stringify(entry)}\n`);
    }
  }
  return { raw, entries, path, errors, makeOutbox, consume, queue };
}

describe("runtime completion ownership and disk receipts", () => {
  it("reads zero JSONL bytes on unchanged queued polls on a 64 MiB parent", async () => {
    const f = await fixture();
    const row = `${JSON.stringify({ type: "custom", id: "old", data: "x".repeat(64 * 1024) })}\n`;
    await appendFile(f.path, row.repeat(1024));
    io.path = f.path; io.bytes = 0;
    await f.makeOutbox().deliver(f.raw, input);
    const initialBytes = io.bytes;
    await vi.waitFor(() => expect(f.queue).toHaveLength(1));
    io.bytes = 0;
    for (let poll = 0; poll < 5; poll++) expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    console.log(`receipt-perf: initial-read=${initialBytes} queued-poll-read=${io.bytes}`);
    expect(io.bytes).toBe(0);
    expect(initialBytes).toBeLessThanOrEqual(Buffer.byteLength(header + row.repeat(1024))); // one cached full scan
    // A failed SDK write can leave exactly this memory-only candidate.
    f.entries.push(JSON.parse(record()));
    for (let poll = 0; poll < 5; poll++) expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    expect(io.bytes).toBe(0);
    const appended = `${row}${record("appended")}\n`;
    await appendFile(f.path, appended); io.bytes = 0;
    const receipts = await Promise.all(Array.from({ length: 8 }, () => f.makeOutbox().deliver(f.raw, input)));
    expect(receipts.every(receipt => receipt.entryId === "appended")).toBe(true);
    expect(io.bytes).toBe(Buffer.byteLength(header + row.repeat(1024) + appended)); // one rescan after change
    console.log(`receipt-perf: parent=${Buffer.byteLength(header + row.repeat(1024))} queued+memory-only-polls=0 appended-read=${io.bytes}`);
  });
  it("caches an unchanged full scan and handles split UTF-8 records", async () => {
    const f = await fixture(); f.entries.push(JSON.parse(record()));
    await appendFile(f.path, `${JSON.stringify({ type: "custom", id: "old", data: "x".repeat(1024 * 1024) })}\n`);
    io.path = f.path; io.bytes = 0;
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    expect(io.bytes).toBeGreaterThan(1024 * 1024);
    io.bytes = 0;
    for (let poll = 0; poll < 5; poll++) expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    expect(io.bytes).toBe(0);
    const bytes = Buffer.from(`${JSON.stringify({ type: "custom", data: "👋" })}\n${record()}\n`);
    const split = bytes.indexOf(Buffer.from("👋")) + 2;
    await appendFile(f.path, bytes.subarray(0, split));
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    expect(io.bytes).toBeGreaterThanOrEqual(split);
    await appendFile(f.path, bytes.subarray(split));
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("saved");
    expect(io.bytes).toBeGreaterThanOrEqual(bytes.length);
    expect(f.raw.sendCustomMessage).toHaveBeenCalledOnce(); // Full saved absence allows initial send, never retry.
  });
  it("never sends from unknown partial-record absence and only ACKs a later complete line", async () => {
    const f = await fixture(); await appendFile(f.path, '{"broken":');
    await f.makeOutbox().deliver(f.raw, input);
    expect(f.queue).toHaveLength(0); // Partial JSONL cannot prove saved absence.
    f.entries.push(JSON.parse(record()));
    const suffix = record("invalid-suffix");
    await appendFile(f.path, suffix.slice(0, 30));
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    await appendFile(f.path, `${suffix.slice(30)}\n`);
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    await appendFile(f.path, `${record("valid-next-record")}\n`);
    expect(await f.makeOutbox().deliver(f.raw, input)).toMatchObject({ state: "saved", entryId: "valid-next-record" });
  });
  it.each(["truncate", "replace", "wrong-session"])("fails closed on file changes after a pending claim (%s)", async change => {
    const f = await fixture(); await appendFile(f.path, `${JSON.stringify({ type: "custom", id: "padding", data: "padding".repeat(100) })}\n`);
    await f.makeOutbox().deliver(f.raw, input);
    await vi.waitFor(() => expect(f.queue).toHaveLength(1));
    f.entries.push(JSON.parse(record()));
    if (change === "truncate") await writeFile(f.path, header);
    else if (change === "replace") { const replacement = `${f.path}.new`; await writeFile(replacement, `${header}${record()}\n`); await rename(replacement, f.path); }
    else {
      // A fresh file appearing after an absent-file snapshot must match the SDK session.
      const absent = await fixture(); await rm(absent.path);
      await absent.makeOutbox().deliver(absent.raw, input);
      absent.entries.push(JSON.parse(record()));
      await writeFile(absent.path, `${header.replace("parent", "wrong")}${record()}\n`);
      await expect(absent.makeOutbox().deliver(absent.raw, input)).rejects.toMatchObject({ status: 503 });
      return;
    }
    await expect(f.makeOutbox().deliver(f.raw, input)).rejects.toMatchObject({ status: 503 });
    expect(f.raw.sendCustomMessage).toHaveBeenCalledOnce();
  });
  it("deduplicates concurrent requests and reload without a second durable payload store", async () => {
    const f = await fixture();
    const receipts = await Promise.all(Array.from({ length: 8 }, () => f.makeOutbox().deliver(f.raw, input)));
    expect(receipts.every(receipt => receipt.state === "pending")).toBe(true);
    await vi.waitFor(() => expect(f.raw.sendCustomMessage).toHaveBeenCalledOnce());
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    await f.consume();
    expect(await f.makeOutbox().deliver(f.raw, input)).toMatchObject({ state: "saved", entryId: "saved-0" });
    expect(await readdir(join(f.path, ".."))).toEqual(["parent.jsonl"]);
  });
  it("reconciles journal resubmission after saved-before-ack restart across branches", async () => {
    const f = await fixture(); await f.makeOutbox().deliver(f.raw, input);
    await vi.waitFor(() => expect(f.queue).toHaveLength(1)); await f.consume();
    const replacement = runtime(f.path);
    expect((await replacement.makeOutbox().deliver(replacement.raw, input)).state).toBe("saved");
    expect(replacement.raw.sendCustomMessage).not.toHaveBeenCalled();
  });
  it("does not release invisible custom queues using idle or USER count", async () => {
    const f = await fixture(); await f.makeOutbox().deliver(f.raw, input);
    await vi.waitFor(() => expect(f.queue).toHaveLength(1)); f.queue.splice(0);
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    expect(f.raw.sendCustomMessage).toHaveBeenCalledOnce();
    await new PiSessionHandle(f.raw).dispose("replace");
    const replacement = runtime(f.path); await replacement.makeOutbox().deliver(replacement.raw, input);
    expect(replacement.queue).toHaveLength(0); // Same PROCESS replacement cannot retry.
  });
  it.each(["unknown", "enqueue", "memory", "disk"])("preserves ambiguous rejection ownership (%s)", async mode => {
    const f = await fixture();
    f.raw.sendCustomMessage = vi.fn(async message => {
      if (mode === "enqueue") f.queue.push(message);
      if (mode === "memory") f.entries.push({ type: "custom_message", id: "memory", ...message });
      if (mode === "disk") { f.entries.push(JSON.parse(record())); await appendFile(f.path, `${record()}\n`); }
      throw new Error("send rejected");
    });
    await f.makeOutbox().deliver(f.raw, input); await vi.waitFor(() => expect(f.errors).toHaveBeenCalled());
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe(mode === "disk" ? "saved" : "pending");
    expect(f.raw.sendCustomMessage).toHaveBeenCalledOnce();
  });
  it("does not release even a classified rejection when newly appended disk evidence exists", async () => {
    const f = await fixture();
    const send = vi.fn(async () => { await appendFile(f.path, `${record()}\n`); throw new CompletionNotAdmittedError(new Error("busy")); });
    const outbox = new CompletionOutbox<PiWebSession>(send, f.errors, value => new PiSessionHandle(value));
    await outbox.deliver(f.raw, input);
    await vi.waitFor(() => expect(f.errors).toHaveBeenCalled());
    await outbox.deliver(f.raw, input);
    expect(send).toHaveBeenCalledOnce();
  });
  it("never retries a rejection when the runtime later becomes idle", async () => {
    const f = await fixture();
    Object.defineProperty(f.raw, "isIdle", { configurable: true, value: false });
    const send = vi.fn(async () => { throw new CompletionNotAdmittedError(new Error("busy")); });
    const outbox = new CompletionOutbox<PiWebSession>(send, f.errors, value => new PiSessionHandle(value));
    await outbox.deliver(f.raw, input);
    await vi.waitFor(() => expect(f.errors).toHaveBeenCalledOnce());
    expect((await outbox.deliver(f.raw, input)).state).toBe("pending");
    expect(send).toHaveBeenCalledOnce();
    Object.defineProperty(f.raw, "isIdle", { configurable: true, value: true });
    expect((await outbox.deliver(f.raw, input)).state).toBe("pending");
    await outbox.deliver(f.raw, input);
    expect(send).toHaveBeenCalledOnce();
    expect(f.errors).toHaveBeenCalledOnce();
  });
  it("retains even a typed pre-invocation refusal until full process restart", async () => {
    const f = await fixture(); let refuse = true;
    const outbox = new CompletionOutbox<PiWebSession>(async (value, message) => {
      if (refuse) throw new CompletionDeferredError("navigating");
      await value.sendCustomMessage!(message);
    }, f.errors, value => new PiSessionHandle(value));
    await outbox.deliver(f.raw, input); await vi.waitFor(() => expect(f.errors).toHaveBeenCalled());
    expect(f.raw.sendCustomMessage).not.toHaveBeenCalled(); refuse = false;
    await outbox.deliver(f.raw, input); expect(f.queue).toHaveLength(0);
  });
  it.each(["absent", "memory", "agent", "disk", "uncertain"])("replaced prompt rejection retains unknown ownership (%s)", async mode => {
    const f = await fixture(); const cwd = join(f.path, "..");
    const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true }); await loader.reload();
    const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
    const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.open(f.path), resourceLoader: loader });
    const raw = session as unknown as PiWebSession;
    const handle = new PiSessionHandle(raw);
    // SDK send is intact, but a replaced public agent.prompt is UNKNOWN even
    // when no admission is visible. No runtime replacement may release its claim.
    const prompt = vi.spyOn(session.agent, "prompt").mockImplementationOnce(async () => {
      const message = { ...input.message, details: { ...input.message.details, deliveryId: input.deliveryId } };
      if (mode === "memory") vi.spyOn(session.sessionManager, "getEntries").mockReturnValue([{ type: "custom_message", id: "memory-only", ...message } as any]);
      if (mode === "agent") session.agent.state.messages.push({ role: "custom", ...message, timestamp: Date.now() });
      if (mode === "disk") { session.sessionManager.appendCustomMessageEntry(message.customType, message.content, message.display, message.details); await appendFile(f.path, `${record()}\n`); }
      if (mode === "uncertain") { await rm(f.path); await mkdir(f.path); }
      throw new Error("immediate rejection");
    });
    prompt.mockImplementationOnce(async () => { await appendFile(f.path, `${record()}\n`); });
    const outbox = new CompletionOutbox<PiWebSession>((_value, message) => "sendCompletion" in handle
      ? handle.sendCompletion(message)
      : raw.sendCustomMessage!(message, { triggerTurn: true, deliverAs: "steer" }), f.errors, value => new PiSessionHandle(value));
    await outbox.deliver(raw, input); await vi.waitFor(() => expect(f.errors).toHaveBeenCalled());
    expect(session.isIdle).toBe(true);
    if (mode === "uncertain") { await rm(f.path, { recursive: true }); await writeFile(f.path, header); }
    if (mode === "uncertain") await expect(outbox.deliver(raw, input)).rejects.toBeDefined();
    else {
      await outbox.deliver(raw, input);
      expect((await outbox.deliver(raw, input)).state).toBe(mode === "disk" ? "saved" : "pending");
    }
    expect(prompt).toHaveBeenCalledOnce();
    session.dispose();
  });
  it.each(["instance-prompt", "prototype-prompt", "instance-send", "prototype-send"])("keeps one invisible queued copy after replacement enqueue-then-reject (%s)", async replacement => {
    const f = await fixture(); const cwd = join(f.path, "..");
    const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true }); await loader.reload();
    const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
    const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.open(f.path), resourceLoader: loader });
    const raw = session as unknown as PiWebSession;
    const enqueueThenReject = vi.fn(async (message: any) => {
      session.agent.steer({ role: "custom", ...message, timestamp: Date.now() });
      throw new Error("rejected after invisible enqueue");
    });
    const override = replacement === "prototype-send" ? vi.spyOn(AgentSession.prototype, "sendCustomMessage")
      : replacement === "instance-send" ? vi.spyOn(session, "sendCustomMessage")
      : replacement === "prototype-prompt" ? vi.spyOn(Object.getPrototypeOf(session.agent), "prompt")
      : vi.spyOn(session.agent, "prompt");
    override.mockImplementation(enqueueThenReject);
    try {
      const outbox = new CompletionOutbox<PiWebSession>((_value, message) => new PiSessionHandle(raw).sendCompletion(message), f.errors, value => new PiSessionHandle(value));
      await outbox.deliver(raw, input);
      await vi.waitFor(() => expect(f.errors).toHaveBeenCalled());
      expect(session.isIdle).toBe(true); expect(session.pendingMessageCount).toBe(0);
      expect(session.agent.state.messages).toEqual([]);
      expect(session.sessionManager.getEntries().some((entry: any) => entry.details?.deliveryId === input.deliveryId)).toBe(false);
      expect((await outbox.deliver(raw, input)).state).toBe("pending");
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(enqueueThenReject).toHaveBeenCalledOnce();
      expect(session.agent.peekQueuedMessages()).toHaveLength(1);
      expect(f.errors.mock.calls[0][1].constructor.name).toBe("Error");
    } finally { override.mockRestore(); session.dispose(); }
  });

  it("keeps a real busy SDK's submission claimed when the independent run settles", async () => {
    const f = await fixture(); const cwd = join(f.path, "..");
    const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true }); await loader.reload();
    const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
    const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.open(f.path), resourceLoader: loader });
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    // Public transform hook holds an independent raw agent run. Throwing after
    // release makes this offline; neither SDK send nor agent.prompt is stubbed.
    session.agent.transformContext = async () => { await gate; throw new Error("offline test provider"); };
    const independent = session.agent.prompt("independent raw SDK run");
    await vi.waitFor(() => expect(session.agent.state.isStreaming).toBe(true));
    const raw = session as unknown as PiWebSession;
    const handle = new PiSessionHandle(raw);
    const outbox = new CompletionOutbox<PiWebSession>((_value, message) => "sendCompletion" in handle
      ? handle.sendCompletion(message)
      : raw.sendCustomMessage!(message, { triggerTurn: true, deliverAs: "steer" }), f.errors, value => new PiSessionHandle(value));
    // An independent SDK run may still be appending its initial metadata;
    // wait for a stable disk observation before expecting our first attempt.
    await vi.waitFor(async () => {
      await outbox.deliver(raw, input);
      expect(session.agent.peekQueuedMessages().length + f.errors.mock.calls.length).toBeGreaterThan(0);
    });
    release(); await independent;
    await outbox.deliver(raw, input);
    expect((await outbox.deliver(raw, input)).state).toBe("pending");
    expect(session.sessionManager.getEntries().filter((entry: any) => entry.details?.deliveryId === input.deliveryId)).toHaveLength(0);
    session.dispose();
  });
  it("does not retry a missing-API refusal when the API becomes available", async () => {
    const f = await fixture(); const send = f.raw.sendCustomMessage; f.raw.sendCustomMessage = undefined;
    const outbox = f.makeOutbox(); await outbox.deliver(f.raw, input);
    await vi.waitFor(() => expect(f.errors).toHaveBeenCalled());
    f.raw.sendCustomMessage = send; await outbox.deliver(f.raw, input);
    expect(f.queue).toHaveLength(0);
  });
  it("keeps payloads immutable while pending AND after saved/reopen", async () => {
    const f = await fixture(); await f.makeOutbox().deliver(f.raw, input);
    const changed = { ...input, message: { ...input.message, content: "changed" } };
    await expect(f.makeOutbox().deliver(f.raw, changed)).rejects.toThrow(/payload mismatch/);
    await vi.waitFor(() => expect(f.queue).toHaveLength(1)); await f.consume();
    await expect(f.makeOutbox().deliver(f.raw, changed)).rejects.toThrow(/payload mismatch/);
    const replacement = runtime(f.path);
    await expect(replacement.makeOutbox().deliver(replacement.raw, changed)).rejects.toThrow(/payload mismatch/);
    expect((await replacement.makeOutbox().deliver(replacement.raw, input)).state).toBe("saved");
  });
  it.each([false, true])("acknowledges SDK-decoded complete disk entries without an assistant (nested=%s)", async nested => {
    const f = await fixture(); f.entries.push(JSON.parse(record("disk", nested))); await appendFile(f.path, `${record("disk", nested)}\n`);
    expect(await f.makeOutbox().deliver(f.raw, input)).toMatchObject({ state: "saved", entryId: "disk" });
    expect(f.raw.sendCustomMessage).not.toHaveBeenCalled();
  });
  it("never repairs a nonterminated final record", async () => {
    const f = await fixture(); f.entries.push(JSON.parse(record())); await appendFile(f.path, record()); const before = await readFile(f.path, "utf8");
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    expect(await readFile(f.path, "utf8")).toBe(before);
    await appendFile(f.path, "\n"); expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("saved");
  });
  it("treats missing files as pending, identity/read uncertainty as unverified", async () => {
    const f = await fixture(); await rm(f.path);
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("pending");
    const other = await fixture(); await writeFile(other.path, header.replace("parent", "wrong"));
    await expect(other.makeOutbox().deliver(other.raw, input)).rejects.toMatchObject({ status: 503 });
    expect(other.raw.sendCustomMessage).not.toHaveBeenCalled();
    await rm(other.path); await mkdir(other.path);
    await expect(other.makeOutbox().deliver(other.raw, input)).rejects.toBeDefined();
    expect(other.raw.sendCustomMessage).not.toHaveBeenCalled();
  });
  it.each([false, true])("requires real SessionManager disk persistence, including failed writes (firstFlushFailure=%s)", async firstFlushFailure => {
    const f = await fixture(); const manager = SessionManager.create(join(f.path, ".."), join(f.path, ".."));
    const path = manager.getSessionFile()!;
    const raw = { ...f.raw, sessionId: manager.getSessionId(), sessionFile: path, sessionManager: manager } as unknown as PiWebSession;
    raw.sendCustomMessage = vi.fn(async message => { manager.appendCustomMessageEntry(message.customType, message.content, message.display, message.details); });
    const outbox = f.makeOutbox(); await outbox.deliver(raw, input); await vi.waitFor(() => expect(raw.sendCustomMessage).toHaveBeenCalledOnce());
    expect((await outbox.deliver(raw, input)).state).toBe("pending");
    const assistant = { role: "assistant", content: [], timestamp: Date.now(), stopReason: "stop" } as any;
    if (firstFlushFailure) {
      await mkdir(path);
      expect(() => manager.appendMessage(assistant)).toThrow();
      expect(manager.getEntries().some(entry => entry.type === "message" && entry.message.role === "assistant")).toBe(true);
      await expect(outbox.deliver(raw, input)).rejects.toBeDefined();
    } else {
      manager.appendMessage(assistant);
      expect((await outbox.deliver(raw, input)).state).toBe("saved");
      // Once flushed, failed appends also leave entries in SDK memory.
      const second = { ...input, deliveryId: "second" }; await rm(path); await mkdir(path);
      expect(() => manager.appendCustomMessageEntry(input.message.customType, input.message.content, true, { ...input.message.details, deliveryId: second.deliveryId })).toThrow();
      expect(manager.getEntries().some((entry: any) => entry.details?.deliveryId === second.deliveryId)).toBe(true);
      await expect(outbox.deliver(raw, second)).rejects.toBeDefined();
    }
  });
  it("never acknowledges a new SDK append joined to a previous partial failed write", async () => {
    const f = await fixture(); const manager = SessionManager.create(join(f.path, ".."), join(f.path, ".."));
    const path = manager.getSessionFile()!;
    manager.appendMessage({ role: "assistant", content: [], timestamp: Date.now(), stopReason: "stop" } as any);
    const append = fs.appendFileSync;
    const injected = vi.spyOn(fs, "appendFileSync").mockImplementationOnce((file, data) => {
      append(file, Buffer.from(data as string).subarray(0, 30));
      throw new Error("partial SDK write");
    });
    syncBuiltinESMExports();
    try {
      expect(() => manager.appendCustomMessageEntry("old", "failed write", true, { deliveryId: "old" })).toThrow("partial SDK write");
    } finally { injected.mockRestore(); syncBuiltinESMExports(); }
    expect(readFileSync(path).at(-1)).not.toBe(10);
    const raw = { ...f.raw, sessionId: manager.getSessionId(), sessionFile: path, sessionManager: manager } as unknown as PiWebSession;
    raw.sendCustomMessage = vi.fn(async message => { manager.appendCustomMessageEntry(message.customType, message.content, message.display, message.details); });
    const outbox = f.makeOutbox();
    expect((await outbox.deliver(raw, input)).state).toBe("pending");
    expect(raw.sendCustomMessage).not.toHaveBeenCalled(); // Partial write makes absence UNKNOWN.
    manager.appendCustomMessageEntry(input.message.customType, input.message.content, true, { ...input.message.details, deliveryId: input.deliveryId });
    const disk = readFileSync(path, "utf8");
    expect(parseSessionEntries(disk).filter((entry: any) => entry.details?.deliveryId === input.deliveryId)).toHaveLength(0);
    expect(manager.getEntries().filter((entry: any) => entry.details?.deliveryId === input.deliveryId)).toHaveLength(1);
    for (let poll = 0; poll < 3; poll++) expect((await outbox.deliver(raw, input)).state).toBe("pending");
    expect(readFileSync(path, "utf8")).toBe(disk); // receipts must not repair the joined line
  });
  it("never acknowledges an in-memory SessionManager even with an assistant", async () => {
    const f = await fixture(); await rm(f.path);
    const manager = SessionManager.inMemory();
    manager.appendMessage({ role: "assistant", content: [], timestamp: Date.now(), stopReason: "stop" } as any);
    manager.appendCustomMessageEntry(input.message.customType, input.message.content, input.message.display, { ...input.message.details, deliveryId: input.deliveryId });
    const raw = { ...f.raw, sessionId: manager.getSessionId(), sessionManager: manager } as unknown as PiWebSession;
    expect((await f.makeOutbox().deliver(raw, input)).state).toBe("pending");
    expect(f.raw.sendCustomMessage).not.toHaveBeenCalled();
  });
  it("survives real SDK reload with the same invisible custom queue and process claim", async () => {
    const f = await fixture(); const cwd = join(f.path, "..");
    const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true }); await loader.reload();
    const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
    const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.open(f.path), resourceLoader: loader });
    const agent = session.agent;
    const overridden = vi.spyOn(session, "sendCustomMessage").mockImplementation(async message => {
      agent.steer({ role: "custom", ...message, timestamp: Date.now() });
      throw new Error("enqueue then reject");
    });
    try {
      await f.makeOutbox().deliver(session as unknown as PiWebSession, input);
      expect(session.isIdle).toBe(true); expect(session.pendingMessageCount).toBe(0);
      expect(agent.peekQueuedMessages()).toHaveLength(1);
      await session.reload();
      expect(session.agent).toBe(agent);
      expect(agent.peekQueuedMessages()).toHaveLength(1);
      // A newly constructed extension helper, not just the old instance.
      vi.resetModules();
      const { CompletionDelivery: ReloadedDelivery } = await import("../../examples/pi-web-extensions/session-orchestrator/delivery.js");
      const replacement = new ReloadedDelivery();
      const send = vi.fn((message: CompletionMessage) => session.sendCustomMessage(message, { triggerTurn: true, deliverAs: "steer" }));
      await replacement.deliver({ sessionId: session.sessionId, sessionFile: session.sessionFile }, { ...input, message: { ...input.message, details: { ...input.message.details, deliveryId: input.deliveryId } } }, send, () => true);
      expect(send).not.toHaveBeenCalled();
      expect(agent.peekQueuedMessages()).toHaveLength(1);
      expect(overridden).toHaveBeenCalledOnce();
    } finally { overridden.mockRestore(); await session.abort(); session.dispose(); }
  });

  it("snapshots the journal payload and parent identity before awaiting saved evidence", async () => {
    const f = await fixture(); let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const reader = new SavedReceiptReader(); const read = reader.read.bind(reader);
    vi.spyOn(reader, "read").mockImplementation(async (parent, batch) => { await gate; return read(parent, batch); });
    const batch = structuredClone(input); const parent = { sessionId: "parent", sessionFile: f.path };
    const send = vi.fn(); const task = new CompletionDelivery(reader).deliver(parent, batch, send, () => true);
    batch.message.content = "changed after await";
    (batch.message.details.workers as unknown[]).push("changed");
    parent.sessionId = "changed"; parent.sessionFile = "not-the-parent";
    release(); await task;
    expect(send).toHaveBeenCalledExactlyOnceWith(input.message);
  });

  it.each(["{}", "null", '{"type":"message","id":"bad","message":{}}', "{bad"])("never proves saved absence from malformed JSONL record %s", async record => {
    const f = await fixture(); await appendFile(f.path, record + "\n"); const send = vi.fn();
    const result = await new CompletionDelivery().deliver({ sessionId: "parent", sessionFile: f.path }, input, send, () => true);
    expect(result.state).toBe("pending"); expect(send).not.toHaveBeenCalled();
  });

  it("never invokes send on read failure and does not release an existing claim after transient read failure", async () => {
    const f = await fixture(); const parent = { sessionId: "parent", sessionFile: f.path };
    const reader = new SavedReceiptReader(); const observe = vi.spyOn(reader, "read");
    const coordinator = new CompletionDelivery(reader); const send = vi.fn();
    observe.mockRejectedValueOnce(new Error("read unavailable"));
    await expect(coordinator.deliver(parent, input, send, () => true)).rejects.toThrow("read unavailable");
    expect(send).not.toHaveBeenCalled();
    await coordinator.deliver(parent, input, send, () => true);
    expect(send).toHaveBeenCalledOnce();
    observe.mockRejectedValueOnce(new Error("temporarily unreadable"));
    await expect(coordinator.deliver(parent, input, send, () => true)).rejects.toThrow("temporarily unreadable");
    await coordinator.deliver(parent, input, send, () => true);
    expect(send).toHaveBeenCalledOnce();
  });

  it("keeps an acknowledged process claim if an old journal reappears after saved data disappears", async () => {
    const f = await fixture(); await f.makeOutbox().deliver(f.raw, input); await f.consume();
    expect((await f.makeOutbox().deliver(f.raw, input)).state).toBe("saved");
    await rm(f.path);
    const send = vi.fn();
    const replay = { ...input, message: { ...input.message, details: { ...input.message.details, deliveryId: input.deliveryId } } };
    const receipt = await new CompletionDelivery().deliver({ sessionId: "parent", sessionFile: f.path }, replay, send, () => true);
    expect(receipt.state).toBe("pending"); expect(send).not.toHaveBeenCalled();
  });

  it("fences an old generation whose saved-file observation resumes after shutdown", async () => {
    const f = await fixture(); let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const reader = new SavedReceiptReader(); const read = reader.read.bind(reader);
    vi.spyOn(reader, "read").mockImplementation(async (parent, batch) => { await gate; return read(parent, batch); });
    const coordinator = new CompletionDelivery(reader); const send = vi.fn(); let active = true;
    const task = coordinator.deliver({ sessionId: "parent", sessionFile: f.path }, input, send, () => active);
    active = false; release(); await task;
    expect(send).not.toHaveBeenCalled();
    await new CompletionDelivery().deliver({ sessionId: "parent", sessionFile: f.path }, input, send, () => true);
    expect(send).toHaveBeenCalledOnce();
  });

  it("fails closed at process claim capacity without evicting acknowledged claims", async () => {
    const f = await fixture();
    const registry = (globalThis as any)[Symbol.for("pi-web.session-orchestrator.delivery-claims.v1")].claims as Map<string, string>;
    const owned: string[] = [];
    // These filler keys have no SDK/runtime and belong only to this fixture.
    // Remove only these keys; never clear production or another test's claims.
    try {
      while (registry.size < CLAIM_CAPACITY) { const key = `capacity-fixture:${f.path}:${owned.length}`; owned.push(key); registry.set(key, "fixture"); }
      const send = vi.fn();
      await expect(new CompletionDelivery().deliver({ sessionId: "parent", sessionFile: f.path }, input, send, () => true)).rejects.toThrow(/capacity.*full pi-web process restart/i);
      expect(send).not.toHaveBeenCalled();
      expect(registry.size).toBe(CLAIM_CAPACITY);
    } finally { for (const key of owned) registry.delete(key); }
  });

  it("retries only in a genuinely new process after the old process has exited", async () => {
    const f = await fixture();
    const moduleUrl = new URL("../../examples/pi-web-extensions/session-orchestrator/delivery.ts", import.meta.url).href;
    const batch = { ...input, message: { ...input.message, details: { ...input.message.details, deliveryId: input.deliveryId } } };
    const program = (save: boolean) => `
      import { CompletionDelivery } from ${JSON.stringify(moduleUrl)};
      import { appendFileSync } from 'node:fs';
      const batch = ${JSON.stringify(batch)};
      let sends = 0;
      const coordinator = new CompletionDelivery();
      const parent = { sessionId: 'parent', sessionFile: ${JSON.stringify(f.path)} };
      const send = message => { sends++; ${save ? `appendFileSync(parent.sessionFile, JSON.stringify({ type: 'custom_message', id: 'after-restart', ...message }) + '\\n');` : ""} };
      const first = await coordinator.deliver(parent, batch, send, () => true);
      await new CompletionDelivery().deliver(parent, batch, send, () => true);
      console.log(JSON.stringify({ sends, state: first.state }));
    `;
    const run = (save: boolean) => JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", program(save)], { encoding: "utf8" }).trim());
    // execFileSync returns only after the old sender has really exited.
    expect(run(false)).toEqual({ sends: 1, state: "pending" });
    expect(run(true)).toEqual({ sends: 1, state: "saved" });
    expect(run(true)).toEqual({ sends: 0, state: "saved" });
  });

  it("settles abort before disposing a delayed persistence hook", async () => {
    const f = await fixture(); let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    // This one host-lifecycle assertion remains at the real host boundary;
    // all saved-receipt/claim tests above exercise extension-owned code.
    f.raw.abort = vi.fn(() => pending); const handle = new HostSessionHandle(f.raw as any);
    const disposal = handle.dispose("replace"); await Promise.resolve(); expect((f.raw as any).dispose).not.toHaveBeenCalled();
    finish(); await disposal; expect((f.raw as any).dispose).toHaveBeenCalledOnce();
  });
});
