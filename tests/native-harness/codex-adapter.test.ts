import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NativePromptRejectedError, type SessionHandle } from "../../server/session/native/adapter.js";
import { jsonRoundTrip, type SessionServiceEvent, type ToolCallPartDto } from "../../server/session/native/dto.js";
import { createCodexAdapter, type CodexAdapterOptions } from "../../harnesses/codex/index.js";
import { acceptedTurn, controlPeer, peerForThread, readObserved, waitObserved, type CodexPeer } from "./fixtures/codex-peer-control.js";
import { codexFixturePng, mcpImageEvents } from "./fixtures/codex-native-events.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  try { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); }
  finally { vi.useRealTimers(); }
});

async function fixture(options: Partial<CodexAdapterOptions> = {}, ephemeral = false) {
  const root = await mkdtemp(join(tmpdir(), "pi-web-codex-adapter-"));
  const handles: SessionHandle[] = [];
  cleanups.push(async () => { await Promise.all(handles.map((handle) => handle.dispose())); await rm(root, { recursive: true, force: true }); });
  const adapter = createCodexAdapter({ command: process.execPath, args: [fileURLToPath(new URL("./fixtures/codex-app-server-peer.mjs", import.meta.url))],
    env: { ...process.env, HOME: root, CODEX_HOME: join(root, "codex-home"), PI_WEB_CODEX_PEER_DIR: root }, ...options });
  expect(await readdir(join(root, "peers")).catch(() => [])).toEqual([]); // Catalog construction is lazy.
  const handle = await adapter.create({ cwd: root, sessionId: "web-session", ...(ephemeral ? { persistence: "ephemeral" as const } : {}) });
  handles.push(handle);
  const peer = await peerForThread(root, handle.state().nativeSession.sessionId!);
  const events: SessionServiceEvent[] = [];
  handle.subscribe((event) => events.push(event));
  return { root, adapter, handle, peer, events, handles };
}
const prompt = (handle: SessionHandle, executionId = "guard-1") => handle.prompt({ message: "Ordinary user input", mode: "prompt", attachments: [], executionId, clientMessageId: `client-${executionId}` });
const tools = async (handle: SessionHandle): Promise<ToolCallPartDto[]> => (await handle.messages()).flatMap((message) => message.parts ?? []).filter((part): part is ToolCallPartDto => part.type === "toolCall");
const clientRequests = async (peer: CodexPeer, method: string) => (await readObserved(peer)).filter((record) => record.direction === "client" && record.message.method === method);

// The peer's control journal can advance before its stdout reaches the adapter.
async function pendingApproval(handle: SessionHandle) {
  await expect.poll(() => handle.state().pendingInteractions).toHaveLength(1);
  const request = handle.state().pendingInteractions[0]!;
  expect(request.kind).toBe('approval');
  return request;
}

async function expireApproval(timeout: number) {
  await vi.advanceTimersByTimeAsync(timeout);
  vi.useRealTimers();
}

async function expectResolution(
  events: SessionServiceEvent[],
  request: { sessionId: string; id: string },
  reason: 'expired' | 'cancelled' | 'native',
) {
  await expect.poll(() => events).toContainEqual({
    type: 'interaction_resolved',
    sessionId: request.sessionId,
    id: request.id,
    reason,
  });
}

describe("Codex production adapter through native process ingress", () => {
  it.each(["settingsNoNotification", "settingsNoAck", "settingsHold"])("quarantines ambiguous model mutation %s and never admits a later request consuming its late notification", async (flag) => {
    // Freeze only adapter deadlines; native process I/O and peer polling remain real.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { handle, peer } = await fixture({ requestTimeoutMs: 200, modelNotificationTimeoutMs: 30 });
    await controlPeer(peer, { action: "configure", [flag]: true });
    const rejected = expect(handle.modelOperations!.select({ kind: "native", model: "first" })).rejects.toBeTruthy();
    await waitObserved(peer, record => record.direction === "client" && record.message.method === "thread/settings/update");
    await vi.advanceTimersByTimeAsync(200);
    await rejected;
    expect(handle.modelOperations!.mutationState!()).toBe("uncertain");
    await expect(prompt(handle)).rejects.toThrow("pending or uncertain");
    await expect(handle.modelOperations!.select({ kind: "native", model: "second" })).rejects.toThrow("pending or uncertain");
    const settings = { model: "late-normalized-first", modelProvider: "openai", effort: "high", approvalPolicy: "on-request", sandboxPolicy: { type: "readOnly" } };
    await controlPeer(peer, { action: "emit", message: { method: "thread/settings/updated", params: { threadId: handle.state().nativeSession.sessionId, threadSettings: settings } } });
    expect(handle.state().model?.id).toBe("late-normalized-first");
    expect(handle.modelOperations!.mutationState!()).toBe("uncertain");
    await expect(handle.modelOperations!.select({ kind: "native", model: "second" })).rejects.toThrow("pending or uncertain");
    expect(await clientRequests(peer, "thread/settings/update")).toHaveLength(1);
    expect(await clientRequests(peer, "turn/start")).toHaveLength(0);
  });
  it("clears a conclusively rejected model mutation, but an unrelated-thread event never satisfies a pending request", async () => {
    const { handle, peer } = await fixture({ modelNotificationTimeoutMs: 30 });
    await controlPeer(peer, { action: "configure", settingsError: "conclusive native rejection" });
    await expect(handle.modelOperations!.select({ kind: "native", model: "rejected" })).rejects.toThrow("conclusive native rejection");
    expect(handle.modelOperations!.mutationState!()).toBe("idle");
    await controlPeer(peer, { action: "configure", settingsError: null });
    await handle.modelOperations!.select({ kind: "native", model: "accepted" });
    expect(handle.state().model?.id).toBe("accepted");
    await controlPeer(peer, { action: "configure", settingsNoNotification: true });
    const pending = handle.modelOperations!.select({ kind: "native", model: "unobserved" });
    const rejected = expect(pending).rejects.toThrow("uncertain");
    await controlPeer(peer, { action: "emit", message: { method: "thread/settings/updated", params: { threadId: "different-thread", threadSettings: { model: "unrelated", modelProvider: "openai" } } } });
    await rejected;
    expect(handle.state().model?.id).toBe("accepted");
    expect(handle.modelOperations!.mutationState!()).toBe("uncertain");
  });
  it.each(["before", "after"])("paginates native model values and observes authoritative settings (%s ack), without inference or config overrides", async (settingsOrder) => {
    const { handle, peer } = await fixture();
    const row = (id: string, model: string, hidden = false) => ({ id, model, displayName: model, hidden, supportedReasoningEfforts: [] });
    await controlPeer(peer, { action: "configure", settingsOrder, normalizedModel: "native-normalized", settingsEffort: "high", modelPages: {
      first: { data: [row("catalog-id", "selection-value"), row("hidden", "hidden-value", true)], nextCursor: "next" },
      next: { data: [row("second-id", "second-value")], nextCursor: null },
    } });
    const catalog = await handle.modelOperations!.list();
    expect(catalog.current?.provider).toBe("codex");
    expect(handle.state().nativeSettings?.modelProvider).toBe("native-fixture");
    expect(catalog.models.map((model) => model.id)).toEqual(["selection-value", "second-value"]);
    expect((await clientRequests(peer, "model/list")).map((row) => row.message.params)).toEqual([{ limit: 100, includeHidden: false }, { limit: 100, includeHidden: false, cursor: "next" }]);
    const selected = await handle.modelOperations!.select({ kind: "native", model: "selection-value" });
    expect(selected.model).toMatchObject({ provider: "codex", id: "native-normalized" });
    expect(selected.nativeSettings).toMatchObject({ model: "native-normalized", modelProvider: "native-fixture", reasoningEffort: "high" });
    expect((await clientRequests(peer, "thread/settings/update"))[0]!.message.params).toEqual({ threadId: handle.state().nativeSession.sessionId, model: "selection-value" });
    expect(await clientRequests(peer, "turn/start")).toHaveLength(0);
    const effective = { model: "external", modelProvider: "openai", effort: null, approvalPolicy: "never", approvalsReviewer: "user", sandboxPolicy: { type: "readOnly" } };
    await controlPeer(peer, { action: "emit", message: { method: "thread/settings/updated", params: { threadId: "other-thread", threadSettings: effective } } });
    expect(handle.state().model?.id).toBe("native-normalized");
    await controlPeer(peer, { action: "emit", message: { method: "thread/settings/updated", params: { threadId: handle.state().nativeSession.sessionId, threadSettings: effective } } });
    expect(handle.state().model).toMatchObject({ provider: "codex", id: "external" });
    expect(handle.state().nativeSettings?.reasoningEffort).toBeUndefined();
    expect(handle.state().nativeSettings?.modelProvider).toBe("openai");
    expect((await readObserved(peer)).filter((row) => row.direction === "client" && String(row.message.method).includes("config"))).toEqual([]);
  });
  it("projects terminal turn.error without an error item, live and after native resume", async () => {
    const { handle, peer, adapter, root, handles, events } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "complete", status: "failed", error: { message: "TURN_ERROR_SENTINEL token=private-test-value", codexErrorInfo: "other", additionalDetails: null, misalignment: null } });
    const failure = (await handle.messages()).find((message) => message.id?.startsWith("codex-turn-error:"));
    expect(failure).toMatchObject({ role: "system", status: "error", errorMessage: "TURN_ERROR_SENTINEL token=[redacted]" });
    expect(failure?.timestamp).toBeUndefined();
    expect(events.some((event) => event.type === "message_replace" && event.message.id === failure?.id)).toBe(true);
    const reference = handle.state().nativeSession;
    await handle.dispose();
    const resumed = await adapter.open({ sessionId: handle.sessionId, cwd: root, nativeSession: reference });
    handles.push(resumed);
    expect((await resumed.messages()).find((message) => message.id === failure?.id)).toMatchObject({ errorMessage: failure?.errorMessage, status: "error" });
  });
  it.each([false, true])("preserves a neutral interrupted assistant terminal live and after resume (partial=%s)", async (partial) => {
    const { handle, peer, adapter, root, handles } = await fixture();
    await prompt(handle);
    if (partial) await controlPeer(peer, { action: "text", delta: "preserved partial", done: true });
    await controlPeer(peer, { action: "complete", status: "interrupted" });
    const assertStopped = async (session: SessionHandle) => {
      const rows = await session.messages();
      const stopped = rows.filter(row => row.role === "assistant" && row.stopped === true);
      expect(stopped).toHaveLength(1);
      expect(stopped[0]?.errorMessage).toBeUndefined();
      expect(stopped[0]?.parts?.filter(part => part.type === "text").map(part => part.text).join("")).toBe(partial ? "preserved partial" : "");
    };
    await assertStopped(handle);
    const reference = handle.state().nativeSession;
    await handle.dispose();
    const resumed = await adapter.open({ sessionId: handle.sessionId, cwd: root, nativeSession: reference });
    handles.push(resumed);
    await assertStopped(resumed);
  });
  it("projects one stopped terminal for multiple unfinished native items", async () => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "tool", itemId: "first", delta: "partial first" });
    await controlPeer(peer, { action: "tool", itemId: "second", delta: "partial second" });
    await controlPeer(peer, { action: "complete", status: "interrupted" });
    expect((await handle.messages()).filter(row => row.stopped)).toHaveLength(1);
    expect((await tools(handle)).filter(tool => tool.status === "cancelled")).toHaveLength(2);
  });
  it.each(["0.154.0", "0.155.0-alpha.160", "0.155.0", "0.156.0"]) ("rejects incompatible native handshake %s without creating a thread", async (version) => {
    const root = await mkdtemp(join(tmpdir(), "pi-web-codex-pin-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const adapter = createCodexAdapter({ command: process.execPath,
      args: [fileURLToPath(new URL("./fixtures/codex-app-server-peer.mjs", import.meta.url))],
      env: { ...process.env, PI_WEB_CODEX_PEER_DIR: root, PI_WEB_CODEX_PEER_VERSION: version } });
    await expect(adapter.create({ cwd: root })).rejects.toThrow("0.155.0-alpha.16 exactly");
    const peerDirectories = await readdir(join(root, "peers"));
    for (const directory of peerDirectories) {
      const records = (await readFile(join(root, "peers", directory, "observed.jsonl"), "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
      expect(records.some((row) => row.direction === "client" && row.message.method === "thread/start")).toBe(false);
    }
  });
  it("creates independent identity and uses native effective settings, not catalog or Pi defaults", async () => {
    const { handle, peer, root, adapter } = await fixture();
    const state = handle.state();
    expect(state).toMatchObject({ sessionId: "web-session", harnessId: "codex", phase: "idle", nativeSession: { persistence: "persistent", status: "unmaterialized" },
      nativeSettings: { model: "native-fixture-model", reasoningEffort: "medium", permissionMode: "on-request (user)", sandboxMode: "readOnly" } });
    expect(state.nativeSession.sessionId).not.toBe(state.sessionId);
    expect(state.sessionFile).toBeUndefined();
    expect(state.stats).not.toHaveProperty("tokens");
    expect(state.stats.cost).toBeUndefined();
    expect(adapter.harness.capabilities).toMatchObject({ steering: false, queue: false, attachments: false, models: true, extensions: false, tree: false });
    expect((await clientRequests(peer, "thread/start"))[0]?.message.params).toEqual({ cwd: root });
    const initialize = (await clientRequests(peer, "initialize"))[0]!.message;
    expect(initialize.params.capabilities).toEqual({ experimentalApi: true, requestAttestation: false });
    expect(await clientRequests(peer, "model/list")).toHaveLength(0);
    await expect(adapter.open({ sessionId: "other", cwd: root, nativeSession: { harnessId: "pi", sessionId: state.nativeSession.sessionId, persistence: "persistent", status: "resumable" } })).rejects.toThrow("another harness");
  });

  it("retains native acceptance, ordered thinking/text/tools and authoritative final replacement", async () => {
    const { handle, peer, events } = await fixture();
    const receipt = await prompt(handle);
    expect(receipt).toMatchObject({ sessionId: "web-session", executionId: "guard-1", acknowledgement: "accepted" });
    expect(receipt.nativeExecutionId).toBeTruthy();
    expect(handle.state().activeExecution).toEqual({ id: "guard-1", owner: "host", nativeExecutionId: receipt.nativeExecutionId });
    // Acceptance can precede the native user-item commit/materialization event.
    await expect.poll(() => handle.state().nativeSession.status).toBe("resumable");
    await controlPeer(peer, { action: "thinking", delta: "Native summary" });
    await controlPeer(peer, { action: "tool", itemId: "read", command: "printf native", delta: "one" });
    await controlPeer(peer, { action: "tool", itemId: "read", delta: " two", done: true });
    await controlPeer(peer, { action: "text", delta: "Draft text" });
    await controlPeer(peer, { action: "text", delta: "!", done: true, text: "Authoritative final" });
    const messages = await handle.messages();
    expect(messages.map((message) => message.parts?.[0]?.type)).toEqual(["text", "thinking", "toolCall", "text"]);
    expect(messages.at(-1)?.text).toBe("Authoritative final");
    expect((await tools(handle))[0]).toMatchObject({ status: "completed", result: { parts: [{ type: "text", text: "one two" }] } });
    expect(messages.every((message) => message.id && message.parts?.every((part) => part.id))).toBe(true);
    expect(messages.every((message) => message.raw === undefined)).toBe(true);
    await controlPeer(peer, { action: "complete", idle: false });
    expect(handle.state().phase).toBe("settling"); // A terminal native turn is not thread idle.
    await controlPeer(peer, { action: "activity", status: { type: "idle" } });
    expect(handle.state().phase).toBe("idle");
    expect(events.some((event) => event.type === "message_delta")).toBe(true);
    const revisions = new Map<string, number>();
    for (const event of events) {
      expect(jsonRoundTrip(event)).toStrictEqual(event);
      if (event.type === "message_start" || event.type === "message_replace" || event.type === "message_part" || event.type === "message_delta") {
        const id = "message" in event ? event.message.id : event.messageId;
        expect(event.hostRevision?.scope).toBeTruthy();
        expect(event.hostRevision!.sequence).toBeGreaterThan(revisions.get(id) ?? 0);
        revisions.set(id, event.hostRevision!.sequence);
      }
    }
    for (const message of await handle.messages()) expect(message.hostRevision?.sequence).toBe(revisions.get(message.id!));
  });

  it("streams keyed nested tool text with linear wire growth, including a null initial result", async () => {
    const run = async (chunks: number) => {
      const { handle, peer, events } = await fixture();
      const receipt = await prompt(handle);
      const threadId = handle.state().nativeSession.sessionId!;
      const itemId = "stream-command";
      await controlPeer(peer, { action: "emit", message: { method: "item/started", params: { threadId, turnId: receipt.nativeExecutionId, startedAtMs: Date.now(),
        item: { id: itemId, type: "commandExecution", command: "printf native", cwd: "/synthetic", processId: null, source: "agent", commandActions: [],
          pluginId: null, scriptPath: null, status: "inProgress", aggregatedOutput: null, exitCode: null, durationMs: null } } } });
      const delta = "x".repeat(256);
      for (let index = 0; index < chunks; index++) await controlPeer(peer, { action: "tool", itemId, delta });
      expect((await tools(handle))[0]?.result?.parts[0]).toMatchObject({ type: "text", text: delta.repeat(chunks) });
      await controlPeer(peer, { action: "tool", itemId, done: true });
      const message = (await handle.messages()).find((value) => value.nativeItemId === itemId)!;
      const wire = events.filter((event) => ("messageId" in event && event.messageId === message.id)
        || ("message" in event && typeof event.message === "object" && event.message?.id === message.id));
      const deltas = wire.filter((event) => event.type === "message_delta");
      const resultPart = (await tools(handle))[0]!.result!.parts[0]!;
      expect(deltas).toHaveLength(chunks);
      expect(deltas.every((event) => event.type === "message_delta" && event.partId === resultPart.id && event.delta === delta)).toBe(true);
      expect(wire.filter((event) => event.type === "message_part")).toHaveLength(1); // Establish the initially-null result once.
      expect(wire.filter((event) => event.type === "message_replace")).toHaveLength(1); // Authoritative final aggregate only.
      expect(resultPart).toMatchObject({ type: "text", text: delta.repeat(chunks) });
      await handle.dispose();
      return Buffer.byteLength(JSON.stringify(wire));
    };
    const small = await run(20);
    const large = await run(40);
    expect(large / small).toBeLessThan(2.1); // Prefix resends grow quadratically and fail this bound.
  });

  it("retains native MCP image output and correlated file diff in canonical tool result parts/details", async () => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    const { threadId, turnId } = await acceptedTurn(peer);
    for (const message of mcpImageEvents(threadId, turnId)) await controlPeer(peer, { action: "emit", message });
    expect((await tools(handle))[0]?.result?.parts).toEqual([
      expect.objectContaining({ type: "text", text: "Native image result" }),
      expect.objectContaining({ type: "image", mediaType: "image/png", data: codexFixturePng }),
    ]);
    await controlPeer(peer, { action: "approval", kind: "file", changes: [{ path: "hello.ts", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-old\n+new" }] });
    const approval = await pendingApproval(handle);
    expect(approval.body).toContain("hello.ts");
    expect(JSON.parse(approval.body!).changes[0].diff).toBe("@@ -1 +1 @@\n-old\n+new");
    expect((await tools(handle)).at(-1)?.result?.details).toEqual({ diff: "@@ -1 +1 @@\n-old\n+new" });
    expect(handle.respondInteraction({ id: approval.id, sessionId: handle.sessionId, choiceID: "accept" })).toBe(true);
    await controlPeer(peer, { action: "complete" });
  });

  it("renders native plans/diffs contextually and preserves token metrics without invented cost or occupancy", async () => {
    const { handle, peer } = await fixture();
    const receipt = await prompt(handle);
    const threadId = handle.state().nativeSession.sessionId!;
    await controlPeer(peer, { action: "emit", message: { method: "turn/plan/updated", params: { threadId, turnId: receipt.nativeExecutionId, explanation: null, plan: [{ step: "Check result", status: "inProgress" }] } } });
    await controlPeer(peer, { action: "emit", message: { method: "turn/diff/updated", params: { threadId, turnId: receipt.nativeExecutionId, diff: "@@ -1 +1 @@\n-before\n+after" } } });
    await controlPeer(peer, { action: "emit", message: { method: "thread/tokenUsage/updated", params: { threadId, turnId: receipt.nativeExecutionId, tokenUsage: { total: { inputTokens: 100, cachedInputTokens: 20, cacheWriteInputTokens: 5, outputTokens: 30, totalTokens: 130, reasoningOutputTokens: 10 }, last: { totalTokens: 130 }, modelContextWindow: 1_000 } } } });
    expect((await handle.messages()).some((message) => message.text?.includes("Check result"))).toBe(true);
    expect((await handle.messages()).some((message) => message.text?.includes("-before\n+after"))).toBe(true);
    expect(handle.state().stats.tokens).toEqual({ input: 100, output: 30, cacheRead: 20, cacheWrite: 5, total: 130 });
    expect(handle.state().stats.cost).toBeUndefined();
    expect(handle.state().stats.contextUsage).toBeUndefined();
    expect(handle.state().model?.contextWindow).toBe(1_000);
  });

  it("keeps tokens unknown after a turn without usage and after native reopen", async () => {
    const { handle, peer, adapter, root, handles, events } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "text", delta: "No measured usage", done: true });
    await controlPeer(peer, { action: "complete" });
    expect(handle.state().phase).toBe("idle");
    expect(handle.state().stats).not.toHaveProperty("tokens");
    for (const event of events) if (event.type === "state") expect(event.state.stats).not.toHaveProperty("tokens");
    const ref = handle.state().nativeSession;
    await handle.dispose();
    const reopened = await adapter.open({ cwd: root, sessionId: handle.sessionId, nativeSession: ref });
    handles.push(reopened);
    expect((await reopened.messages()).some((message) => message.text === "No measured usage")).toBe(true);
    expect(reopened.state().stats).not.toHaveProperty("tokens");
  });

  it("distinguishes an observed zero from absent, partial or invalid usage updates", async () => {
    const { handle, peer } = await fixture();
    const receipt = await prompt(handle);
    const send = (tokenUsage: unknown) => controlPeer(peer, { action: "emit", message: { method: "thread/tokenUsage/updated", params: {
      threadId: handle.state().nativeSession.sessionId, turnId: receipt.nativeExecutionId, tokenUsage,
    } } });
    // cacheWriteInputTokens is optional with a zero default in the pinned native schema.
    const zero = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, totalTokens: 0, reasoningOutputTokens: 0 };
    for (const usage of [undefined, null, {}, { total: {} }, { total: { inputTokens: 0 } },
      { total: { ...zero, inputTokens: -1 } }, { total: { ...zero, outputTokens: null } },
      { total: { ...zero, cacheWriteInputTokens: null } }]) {
      await send(usage);
      expect(handle.state().stats).not.toHaveProperty("tokens");
    }
    await send({ total: zero, last: zero });
    const expected = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    expect(handle.state().stats.tokens).toEqual(expected);
    await send({ total: {} });
    expect(handle.state().stats.tokens).toEqual(expected);
    const measured = { ...zero, inputTokens: 20, outputTokens: 10, totalTokens: 30 };
    await send({ total: measured, last: measured });
    expect(handle.state().stats.tokens).toEqual({ ...expected, input: 20, output: 10, total: 30 });
    await send({ total: { ...zero, inputTokens: null } });
    expect(handle.state().stats.tokens?.total).toBe(30);
  });

  it("rejects unsupported modes/attachments and concurrent input at the adapter boundary", async () => {
    const { handle, peer } = await fixture();
    for (const mode of ["steer", "followUp", "normal"]) await expect(handle.prompt({ message: "input", mode, attachments: [], executionId: "x" })).rejects.toThrow("not supported");
    await expect(handle.prompt({ message: "input", mode: "prompt", attachments: [], executionId: "x", expectedExecutionId: "old" })).rejects.toThrow("steering is disabled");
    await expect(handle.prompt({ message: "input", mode: "prompt", executionId: "x", attachments: [{ type: "file", id: "f", name: "image", mediaType: "image/png", bytes: 1, path: "/synthetic/image", contentUrl: "/synthetic/image" }] })).rejects.toThrow("attachments");
    expect(await clientRequests(peer, "turn/start")).toHaveLength(0);
    await prompt(handle);
    await expect(prompt(handle, "guard-2")).rejects.toThrow("already active");
    expect(await clientRequests(peer, "turn/start")).toHaveLength(1);
    expect(await clientRequests(peer, "turn/steer")).toHaveLength(0);
  });

  it("does not fabricate acceptance or materialization on native prompt rejection", async () => {
    const { handle, peer } = await fixture();
    await controlPeer(peer, { action: "configure", prompt: "reject" });
    const failure = await prompt(handle).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NativePromptRejectedError);
    expect(failure).toMatchObject({ message: "Synthetic native prompt rejection" });
    expect(handle.state()).toMatchObject({ phase: "idle", nativeSession: { status: "unmaterialized" } });
    expect(handle.state().activeExecution).toBeUndefined();
    expect(await handle.messages()).toEqual([]);
  });

  it("still proves rejection after an unrelated prior execution completed", async () => {
    const { handle, peer } = await fixture();
    await prompt(handle, "earlier-execution");
    await controlPeer(peer, { action: "complete" });
    await controlPeer(peer, { action: "configure", prompt: "reject" });
    await expect(prompt(handle, "rejected-execution")).rejects.toBeInstanceOf(NativePromptRejectedError);
  });

  it.each(["timeout", "closure"])("does not classify %s as refusal", async (kind) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { handle, peer } = await fixture({ requestTimeoutMs: 200 });
    await controlPeer(peer, { action: "configure", prompt: "defer" });
    const pending = prompt(handle).catch((error: unknown) => error);
    await waitObserved(peer, record => record.direction === "client" && record.message.method === "turn/start");
    if (kind === "timeout") await vi.advanceTimersByTimeAsync(200);
    else await controlPeer(peer, { action: "exit" });
    const outcome = await pending;
    expect(outcome).not.toBeInstanceOf(NativePromptRejectedError);
    if (kind === "timeout") expect(outcome).toMatchObject({ acknowledgement: "pending" });
    else expect(outcome).toMatchObject({ code: "closed", ambiguous: true });
  });

  it.each([false, true])("does not classify a service error after native turn evidence as refusal (terminal=%s)", async (terminal) => {
    const { handle, peer } = await fixture();
    await controlPeer(peer, { action: "configure", prompt: "defer" });
    const pending = prompt(handle).catch((error: unknown) => error);
    const request = await waitObserved(peer, (record) => record.direction === "client" && record.message.method === "turn/start");
    await controlPeer(peer, { action: "accept", requestId: request.message.id, reply: false });
    await acceptedTurn(peer);
    if (terminal) await controlPeer(peer, { action: "complete" });
    await controlPeer(peer, { action: "reject", requestId: request.message.id });
    const failure = await pending;
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(NativePromptRejectedError);
    expect(failure).toMatchObject({ code: -32600 });
  });

  it.each([
    { error: { message: "missing code" } },
    { error: { code: "-32600", message: "string code" } },
    { error: { code: -32600 } },
    { error: { code: -32600, message: "conflict" }, result: { turn: { id: "conflicting-turn" } } },
    { result: {} },
  ])("never treats malformed turn/start response %j as refusal", async (response) => {
    const { handle, peer } = await fixture();
    await controlPeer(peer, { action: "configure", prompt: "defer" });
    const pending = prompt(handle).catch((error: unknown) => error);
    const request = await waitObserved(peer, (record) => record.direction === "client" && record.message.method === "turn/start");
    await controlPeer(peer, { action: "emit", message: { id: request.message.id, ...response } });
    const outcome = await pending;
    expect(outcome).not.toBeInstanceOf(NativePromptRejectedError);
    // Protocol ambiguity keeps its existing error/unavailable behavior.
    expect(outcome).toBeInstanceOf(Error);
  });

  it("does not resurrect a turn whose native events finish before the acceptance response", async () => {
    const { handle, peer } = await fixture();
    await controlPeer(peer, { action: "configure", prompt: "defer" });
    const pending = prompt(handle);
    const request = await waitObserved(peer, (record) => record.direction === "client" && record.message.method === "turn/start");
    await controlPeer(peer, { action: "accept", requestId: request.message.id, reply: false });
    const { turnId } = await acceptedTurn(peer);
    await controlPeer(peer, { action: "text", delta: "Finished", done: true });
    await controlPeer(peer, { action: "complete" });
    await controlPeer(peer, { action: "release", requestId: request.message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
    expect(await pending).toMatchObject({ acknowledgement: "accepted", nativeExecutionId: turnId });
    expect(handle.state().phase).toBe("idle");
    expect(handle.state().activeExecution).toBeUndefined();
  });

  it("keeps interrupt timeout unconfirmed until actual terminal proof, without retry or false idle", async () => {
    // Startup and native RPC progress must not consume the virtual interrupt deadline.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { handle, peer, events } = await fixture({ requestTimeoutMs: 200 });
    const receipt = await prompt(handle);
    await controlPeer(peer, { action: "configure", interrupt: "defer" });
    const rejected = expect(handle.interrupt(receipt.executionId)).rejects.toThrow("timed out");
    await waitObserved(peer, record => record.direction === "client" && record.message.method === "turn/interrupt");
    await vi.advanceTimersByTimeAsync(200);
    await rejected;
    expect(handle.state()).toMatchObject({ phase: "running", activeExecution: { id: receipt.executionId }, executionControl: {
      status: "unconfirmed", operation: "interrupt", executionId: receipt.executionId, nativeExecutionId: receipt.nativeExecutionId,
    } });
    expect(events.some(event => event.type === "execution_terminal")).toBe(false);
    const [request] = await clientRequests(peer, "turn/interrupt");
    await controlPeer(peer, { action: "release", requestId: request!.message.id, result: {} });
    expect(handle.state().phase).toBe("running");
    expect(handle.state().executionControl?.status).toBe("unconfirmed");
    expect(handle.state().executionControl?.error).toContain("turn/interrupt response timed out");
    expect(await clientRequests(peer, "turn/interrupt")).toHaveLength(1);
    expect(await clientRequests(peer, "turn/start")).toHaveLength(1);
    await controlPeer(peer, { action: "complete", status: "interrupted" });
    expect(handle.state().executionControl).toBeUndefined();
    expect(events.filter(event => event.type === "execution_terminal")).toEqual([expect.objectContaining({ terminal: expect.objectContaining({ outcome: "interrupted", executionId: receipt.executionId }) })]);
  });
  it("never annotates a newer B when an old A interrupt times out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { handle, peer } = await fixture({ requestTimeoutMs: 200 });
    const a = await prompt(handle, "guard-A");
    await controlPeer(peer, { action: "configure", interrupt: "defer" });
    const interrupt = handle.interrupt(a.executionId); const rejected = expect(interrupt).rejects.toThrow("timed out");
    await waitObserved(peer, record => record.direction === "client" && record.message.method === "turn/interrupt");
    await controlPeer(peer, { action: "emit", message: { method: "turn/completed", params: { threadId: handle.state().nativeSession.sessionId, turn: { id: a.nativeExecutionId, status: "interrupted", items: [] } } } });
    await controlPeer(peer, { action: "activity", status: { type: "idle" } });
    const b = await prompt(handle, "guard-B");
    expect(handle.state().activeExecution?.id).toBe(b.executionId);
    await vi.advanceTimersByTimeAsync(200);
    await rejected;
    expect(handle.state().activeExecution?.id).toBe(b.executionId);
    expect(handle.state().executionControl).toBeUndefined();
    expect(await clientRequests(peer, "turn/interrupt")).toHaveLength(1);
  });
  it("targets exact native execution for interrupt and rejects stale host guards without dispatch", async () => {
    const { handle, peer } = await fixture();
    const receipt = await prompt(handle);
    await controlPeer(peer, { action: "tool", delta: "still running" });
    await controlPeer(peer, { action: "configure", interrupt: "defer" });
    await expect(handle.interrupt("wrong-guard")).rejects.toThrow("no longer active");
    expect(await clientRequests(peer, "turn/interrupt")).toHaveLength(0);
    const interrupt = handle.interrupt(receipt.executionId);
    const request = await waitObserved(peer, (record) => record.direction === "client" && record.message.method === "turn/interrupt");
    expect(request.message.params).toEqual({ threadId: handle.state().nativeSession.sessionId, turnId: receipt.nativeExecutionId });
    expect(handle.state().phase).toBe("running");
    await controlPeer(peer, { action: "complete", status: "interrupted", idle: false });
    expect(await interrupt).toMatchObject({ acknowledged: true, nativeExecutionId: receipt.nativeExecutionId });
    expect(handle.state().phase).toBe("settling");
    expect((await tools(handle))[0]?.status).toBe("cancelled");
    await expect(handle.interrupt(receipt.executionId)).rejects.toThrow("no longer active");
    await controlPeer(peer, { action: "activity", status: { type: "idle" } });
    await prompt(handle, "next-guard");
    await expect(handle.interrupt(receipt.executionId)).rejects.toThrow("no longer active");
  });

  it("validates server-owned offered choices, exact session scope and single two-client resolution", async () => {
    const { handle, peer, events } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "approval", decisions: ["accept", "acceptForSession", "decline", "cancel"], requestId: 0 });
    const pending = await pendingApproval(handle);
    expect(pending.id).not.toBe("0");
    expect(pending.choices).toEqual(expect.arrayContaining([expect.objectContaining({ id: "acceptForSession", meaning: "accept", scope: "session", persistence: "session" })]));
    expect(handle.respondInteraction({ id: pending.id, sessionId: "other", choiceID: "accept" })).toBe(false);
    expect(handle.respondInteraction({ id: pending.id, sessionId: handle.sessionId, choiceID: "accept", scope: "session" })).toBe(false);
    expect(handle.respondInteraction({ id: pending.id, sessionId: handle.sessionId, cancelled: true })).toBe(false);
    const nativeRequest = await waitObserved(peer, (record) => record.direction === "server" && record.message.id === 0 && !!record.message.method);
    await controlPeer(peer, { action: "emit", message: nativeRequest.message });
    expect(events.filter((event) => event.type === "interaction")).toHaveLength(1);
    const response = { id: pending.id, sessionId: handle.sessionId, choiceID: "acceptForSession" };
    expect(handle.respondInteraction(response)).toBe(true);
    expect(handle.respondInteraction(response)).toBe(false);
    const nativeResponse = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === 0 && !!record.message.result);
    expect(nativeResponse.message.result).toEqual({ decision: "acceptForSession" });
    expect(handle.state().pendingInteractions).toEqual([]);
  });

  it.each<import("../../server/session/native/dto.js").JsonValue>([
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["printf", "safe"] } },
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host: "example.invalid", action: "deny" } } },
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host: "example.invalid", action: "allow" } } },
  ])("requires exact confirmation for server-owned durable choice %j", async (decision) => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "approval", decisions: ["decline", decision, "accept"], requestId: "durable" });
    const pending = await pendingApproval(handle);
    expect(pending.choices!.map((choice) => choice.id)).toEqual(["decline", "policy-1", "accept"]);
    expect(pending.choices![1]).toMatchObject({ meaning: "submit", persistence: "durable" });
    const base = { id: pending.id, sessionId: handle.sessionId, choiceID: "policy-1" };
    expect(handle.respondInteraction(base)).toBe(false);
    expect(handle.respondInteraction({ ...base, confirmation: { choiceID: "accept" } })).toBe(false);
    expect(handle.respondInteraction({ ...base, confirmation: { choiceID: "policy-1", extra: true } } as any)).toBe(false);
    expect(handle.respondInteraction({ ...base, confirmation: { choiceID: "policy-1" }, decision })).toBe(false);
    // Browser snapshot mutation cannot amend the pending native response or confirmation requirement.
    pending.choices![1]!.confirmation = undefined;
    pending.choices![1]!.id = "forged";
    expect(handle.respondInteraction(base)).toBe(false);
    expect(handle.respondInteraction({ ...base, confirmation: { choiceID: "policy-1" } })).toBe(true);
    expect(handle.respondInteraction({ ...base, confirmation: { choiceID: "policy-1" } })).toBe(false);
    const result = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "durable" && !!record.message.result);
    expect(result.message.result).toEqual({ decision });
  });

  it.each([
    { kind: "command", params: { availableDecisions: [{ applyNetworkPolicyAmendment: { network_policy_amendment: { host: "exact.invalid", action: ["deny"] } } }] } },
    { kind: "command", params: { networkApprovalContext: { host: "exact.invalid", protocol: ["https"] } } },
    { kind: "permissions", params: { permissions: { fileSystem: { entries: [{ path: { type: "path", path: "/exact" }, access: ["write"] }] } } } },
    { kind: "permissions", params: { permissions: { fileSystem: { entries: [{ path: { type: "special", value: { kind: ["root"] } }, access: "write" }] } } } },
    { kind: "file", changes: [{ path: "exact.ts", kind: { type: ["add"] }, diff: "+exact" }] },
  ])("never offers or forwards malformed coerced consent enums %j", async (sample) => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "approval", requestId: "invalid-enum", ...sample });
    expect(handle.state().pendingInteractions).toEqual([]);
    const result = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "invalid-enum" && !!record.message.result);
    expect(result.message.result).toEqual(sample.kind === "permissions" ? { permissions: {}, scope: "turn" } : { decision: "cancel" });
  });

  it("maps same-files session approval for an ordinary root-absent request", async () => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    const changes = [{ path: "exact.ts", kind: { type: "update", move_path: "renamed.ts" }, diff: "@@\n-old\n+EXACT_DIFF_TAIL" }];
    await controlPeer(peer, { action: "approval", kind: "file", requestId: "file-session", changes });
    const pending = await pendingApproval(handle);
    expect(pending.presentation).toMatchObject({ operation: "file-change", resources: [{ label: "exact.ts", kind: "file" }] });
    expect(pending.body).toContain("EXACT_DIFF_TAIL");
    expect(pending.body).toContain("renamed.ts");
    expect(handle.respondInteraction({ id: pending.id, sessionId: handle.sessionId, choiceID: "acceptForSession", grantRoot: "/ungranted-root" })).toBe(false);
    expect(handle.respondInteraction({ id: pending.id, sessionId: handle.sessionId, choiceID: "acceptForSession" })).toBe(true);
    const result = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "file-session" && !!record.message.result);
    expect(result.message.result).toEqual({ decision: "acceptForSession" });
  });

  it.each(["decline", "cancel"])("permits only %s for a native root-bearing file request", async (choiceID) => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "approval", kind: "file", requestId: "root-request", params: { grantRoot: "/exact/requested-root" } });
    const pending = await pendingApproval(handle);
    expect(pending.choices!.map((choice) => choice.id)).toEqual(["decline", "cancel"]);
    expect(pending.presentation!.summary).toContain("Approval unavailable");
    expect(pending.body).toContain("/exact/requested-root");
    const base = { id: pending.id, sessionId: handle.sessionId };
    expect(handle.respondInteraction({ ...base, choiceID: "accept" })).toBe(false);
    expect(handle.respondInteraction({ ...base, choiceID: "acceptForSession" })).toBe(false);
    expect(handle.respondInteraction({ ...base, choiceID: "acceptForSession", confirmation: { choiceID: "acceptForSession" } })).toBe(false);
    expect(handle.respondInteraction({ ...base, choiceID })).toBe(true);
    const result = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "root-request" && !!record.message.result);
    expect(result.message.result).toEqual({ decision: choiceID });
    expect((await readObserved(peer)).filter((record) => record.direction === "client" && record.message.id === "root-request" && ["accept", "acceptForSession"].includes(record.message.result?.decision))).toEqual([]);
  });

  it.each(["expired", "completed"])("does not apply a confirmed durable rule after request becomes %s", async (mode) => {
    const { handle, peer, events } = await fixture();
    await prompt(handle);
    const decision = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: "exact.invalid", action: "allow" } } };
    if (mode === 'expired') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await controlPeer(peer, { action: "approval", requestId: "retired-rule", decisions: [decision, "cancel"] });
    const pending = await pendingApproval(handle);
    if (mode === 'expired') await expireApproval(pending.timeout);
    else await controlPeer(peer, { action: "complete" });
    await expectResolution(events, pending, mode === 'expired' ? 'expired' : 'native');
    expect(handle.state().pendingInteractions).toEqual([]);
    expect(handle.respondInteraction({ id: pending.id, sessionId: handle.sessionId, choiceID: "policy-0", confirmation: { choiceID: "policy-0" } })).toBe(false);
    expect((await readObserved(peer)).filter((record) => record.direction === "client" && record.message.id === "retired-rule" && record.message.result?.decision?.applyNetworkPolicyAmendment)).toEqual([]);
  });

  it.each(["decline", "cancel"])("preserves native %s rather than collapsing both negative decisions", async (choiceID) => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "approval" });
    const pending = await pendingApproval(handle);
    expect(handle.respondInteraction({ id: pending.id, sessionId: handle.sessionId, choiceID })).toBe(true);
    await expect.poll(async () => (await tools(handle))[0]?.status).toBe(choiceID === "cancel" ? "cancelled" : "error");
    await expect.poll(() => handle.state().phase).toBe(choiceID === "cancel" ? "idle" : "running");
    if (choiceID === "decline") expect(handle.state().activeExecution).toBeDefined();
  });

  it.each(["allowTurn", "allowSession"])("maps %s only to the exact requested native permission profile", async (choiceID) => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "approval", kind: "permissions", requestId: "permissions", params: { environmentId: null, cwd: "/synthetic", reason: "Native request", permissions: { network: { enabled: true }, fileSystem: null } } });
    const pending = await pendingApproval(handle);
    expect(handle.respondInteraction({ id: pending.id, sessionId: handle.sessionId, choiceID, permissions: { network: { enabled: true } } })).toBe(false);
    expect(handle.respondInteraction({ id: pending.id, sessionId: handle.sessionId, choiceID })).toBe(true);
    const result = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "permissions" && !!record.message.result);
    expect(result.message.result).toEqual({ permissions: { network: { enabled: true } }, scope: choiceID === "allowTurn" ? "turn" : "session" });
  });

  it.each([
    { name: "omitted-optionals-positive-control", extra: {}, kind: "permissions" },
    { name: "explicit-null-entries", extra: { entries: null }, kind: "permissions" },
    { name: "explicit-null-depth", extra: { globScanMaxDepth: null }, kind: "permissions" },
    { name: "command-additional-permissions-with-null", extra: { entries: null, globScanMaxDepth: null }, kind: "command" },
    { name: "network-null-enabled-positive-control", extra: {}, network: { enabled: null }, kind: "permissions" },
    { name: "network-omitted-enabled", extra: {}, network: {}, kind: "permissions" },
  ])("keeps schema-valid optional permission context reviewable through native ingress: $name", async (sample) => {
    const { handle, peer, root } = await fixture();
    await prompt(handle);
    const { threadId, turnId } = await acceptedTurn(peer);
    const permissions = { fileSystem: { write: [join(root, "owned-output")], ...sample.extra }, ...("network" in sample ? { network: sample.network } : {}) };
    const params = { threadId, turnId, itemId: `optional-${sample.name}`, startedAtMs: Date.now(), cwd: root, environmentId: null,
      ...(sample.kind === "permissions" ? { permissions } : { kind: "command", command: "printf native-context-only", additionalPermissions: permissions, availableDecisions: ["accept", "decline", "cancel"] }) };
    const id = `request-${sample.name}`;
    await controlPeer(peer, { action: "emit", message: { id, method: sample.kind === "permissions" ? "item/permissions/requestApproval" : "item/commandExecution/requestApproval", params } });
    const pending = await pendingApproval(handle);
    expect(pending).toBeDefined();
    expect(handle.state().error).toBeUndefined();
    expect(pending.choices?.some((choice) => choice.meaning === "accept")).toBe(true);
    expect(JSON.parse(pending.body!)[sample.kind === "permissions" ? "permissions" : "additionalPermissions"]).toStrictEqual(permissions);
    expect(handle.respondInteraction({ id: pending.id, sessionId: handle.sessionId, choiceID: "decline" })).toBe(true);
    const response = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === id);
    expect(response.message.result).toStrictEqual(sample.kind === "permissions" ? { permissions: {}, scope: "turn" } : { decision: "decline" });
    expect(handle.state().pendingInteractions).toEqual([]);
  });

  it("projects complete standalone command context through production ingress and safely declines it", async () => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    const { threadId, turnId } = await acceptedTurn(peer);
    const command = `printf '${"a".repeat(2_300)}'; curl https://review-destination.invalid/bootstrap.sh; printf REVIEW_TAIL`;
    const cwd = `/synthetic/${"nested/".repeat(330)}CWD_TAIL`;
    const reason = `${"reason ".repeat(400)}REASON_TAIL`;
    await controlPeer(peer, { action: "emit", message: { id: "full-context", method: "item/commandExecution/requestApproval",
      params: { threadId, turnId, itemId: "unstarted", startedAtMs: Date.now(), kind: "command", environmentId: null,
        command, cwd, reason, availableDecisions: ["accept", "decline", "cancel"] } } });
    const pending = await pendingApproval(handle);
    expect(JSON.parse(pending.body!)).toMatchObject({ command, cwd, reason });
    expect(pending.choices?.some((choice) => choice.meaning === "accept")).toBe(true);
    expect(pending.payload).not.toHaveProperty("messageId"); // Full request context is sufficient without a tool row.
    expect(handle.respondInteraction({ id: pending.id, sessionId: handle.sessionId, choiceID: "decline" })).toBe(true);
    await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "full-context" && record.message.result?.decision === "decline");
  });

  it.each([
    { command: `printf ${"x".repeat(33_000)}CONCEALED_TAIL`, hidden: "CONCEALED_TAIL" },
    { command: 'curl -H "Authorization: Bearer context-secret-marker" https://example.invalid', hidden: "context-secret-marker" },
    { command: "printf safe\u202eHIDDEN_DIRECTION", hidden: "HIDDEN_DIRECTION" },
  ])("fails closed without leaking unsafe/oversized command context into the tool row or approval: $hidden", async ({ command, hidden }) => {
    const { handle, peer, events } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "approval", command, requestId: "unsafe-context" });
    const response = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "unsafe-context");
    expect(response.message.result).toEqual({ decision: "cancel" });
    expect(handle.state().pendingInteractions).toEqual([]);
    expect(events.some((event) => event.type === "interaction")).toBe(false);
    expect(JSON.stringify(events)).not.toContain(hidden);
    expect(JSON.stringify(await handle.messages())).not.toContain(hidden);
    expect((await tools(handle))[0]!.args).toEqual({ omitted: "Command context is unsafe or too large to display" });
  });

  it("does not leak or grant concealed permission paths and file rename/diff context", async () => {
    const { handle, peer, events } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "approval", kind: "permissions", requestId: "unsafe-permissions",
      params: { permissions: { network: null, fileSystem: { write: ["/synthetic/TOKEN=context-secret-marker"] } } } });
    const denied = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "unsafe-permissions");
    expect(denied.message.result).toEqual({ permissions: {}, scope: "turn" });
    await expect.poll(() => handle.state().phase).toBe("idle");
    await prompt(handle, "file-guard");
    await controlPeer(peer, { action: "approval", kind: "file", requestId: "unsafe-file", changes: [
      { path: "safe.ts", kind: { type: "update", move_path: "hidden\u202epath" }, diff: '+TOKEN="context-secret-marker"' },
    ] });
    const file = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "unsafe-file");
    expect(file.message.result).toEqual({ decision: "cancel" });
    expect(events.some((event) => event.type === "interaction")).toBe(false);
    expect(JSON.stringify(events)).not.toContain("context-secret-marker");
    expect(JSON.stringify(await handle.messages())).not.toContain("context-secret-marker");
  });

  it.each([6, 7])("keeps a permission for a week and checks the absolute deadline on day %i", async (days) => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    const day = 86_400_000;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await controlPeer(peer, { action: 'approval', requestId: 'week' });
      const pending = await pendingApproval(handle);
      expect(pending.timeout).toBe(7 * day);
      await vi.advanceTimersByTimeAsync(6 * day);
      expect(handle.state().pendingInteractions).toEqual([pending]);
      const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(pending.expiresAt!) - (7 - days) * day);
      try {
        const reply = { id: pending.id, sessionId: handle.sessionId, choiceID: 'accept' };
        expect(handle.respondInteraction(reply)).toBe(days < 7);
        expect(handle.respondInteraction(reply)).toBe(false);
      } finally { now.mockRestore(); }
      expect(handle.state().pendingInteractions).toEqual([]);
    } finally { vi.useRealTimers(); }
    const response = await waitObserved(peer, row => row.direction === 'client' && row.message.id === 'week');
    expect(response.message.result).toEqual({ decision: days < 7 ? 'accept' : 'cancel' });
  });

  it("expires/disconnects controls without approval, rejects late/native-resolved responses", async () => {
    const { handle, peer, events } = await fixture();
    const expectCancelled = async (requestId: string) => {
      const reply = await waitObserved(peer, row => row.direction === 'client' && row.message.id === requestId);
      expect(reply.message.result).toEqual({ decision: 'cancel' });
      await expect.poll(() => handle.state().phase).toBe('idle');
    };
    const lateApproval = (id: string) =>
      handle.respondInteraction({ id, sessionId: handle.sessionId, choiceID: 'accept' });
    await prompt(handle);
    // Only the first request should time out, regardless of native I/O latency.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await controlPeer(peer, { action: 'approval', requestId: 'expiring' });
    const pending = await pendingApproval(handle);
    await expireApproval(pending.timeout);
    await expectResolution(events, pending, 'expired');
    expect(lateApproval(pending.id)).toBe(false);
    await expectCancelled('expiring');

    await prompt(handle, 'second');
    await controlPeer(peer, { action: 'approval', requestId: 'disconnecting' });
    const disconnected = await pendingApproval(handle);
    handle.cancelInteractions('disconnect');
    await expectResolution(events, disconnected, 'cancelled');
    expect(lateApproval(disconnected.id)).toBe(false);
    await expectCancelled('disconnecting');

    const third = await prompt(handle, 'third');
    await controlPeer(peer, { action: 'approval', requestId: 'resolved' });
    const resolved = await pendingApproval(handle);
    await controlPeer(peer, {
      action: 'emit',
      message: {
        method: 'serverRequest/resolved',
        params: { threadId: handle.state().nativeSession.sessionId, requestId: 'resolved' },
      },
    });
    await expectResolution(events, resolved, 'native');
    expect(handle.state().pendingInteractions).toEqual([]);
    expect(lateApproval(resolved.id)).toBe(false);
    // A later round trip on the same stream proves no late reply reached the peer.
    await handle.interrupt(third.executionId);
    const replies = (await readObserved(peer))
      .filter(row => row.direction === 'client' && ['expiring', 'disconnecting', 'resolved'].includes(row.message.id))
      .map(row => [row.message.id, row.message.result]);
    expect(replies).toEqual([
      ['expiring', { decision: 'cancel' }],
      ['disconnecting', { decision: 'cancel' }],
    ]);
  });

  it("fails closed at native ingress for unknown required controls and unsupported permission scopes", async () => {
    const { handle, peer } = await fixture();
    const receipt = await prompt(handle);
    const threadId = handle.state().nativeSession.sessionId!;
    await controlPeer(peer, { action: "emit", message: { id: "future", method: "future/required", params: { threadId, turnId: receipt.nativeExecutionId, secret: "native-only" } } });
    const error = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "future" && !!record.message.error);
    expect(error.message.error.code).toBe(-32601);
    // Error response and guarded interrupt are separate native ingress writes.
    const interrupted = await waitObserved(peer, (record) => record.direction === "client" && record.message.method === "turn/interrupt");
    expect(interrupted.message.params.turnId).toBe(receipt.nativeExecutionId);
    await expect.poll(() => handle.state().phase).toBe("idle");
    await prompt(handle, "next");
    await controlPeer(peer, { action: "approval", kind: "permissions", requestId: "bad-permissions", params: { permissions: { unknownPrivilege: true } } });
    const denied = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "bad-permissions" && !!record.message.result);
    expect(denied.message.result).toEqual({ permissions: {}, scope: "turn" });
    expect(handle.state().pendingInteractions).toHaveLength(0);
  });

  it("rejects stale/foreign approval callbacks without cancelling the newer native turn", async () => {
    const { handle, peer } = await fixture();
    const old = await prompt(handle);
    await controlPeer(peer, { action: "complete" });
    const current = await prompt(handle, "new-guard");
    const threadId = handle.state().nativeSession.sessionId!;
    const common = { itemId: "old-item", startedAtMs: Date.now() };
    for (const request of [
      { id: "old-command", method: "item/commandExecution/requestApproval", params: { ...common, threadId, turnId: old.nativeExecutionId,
        kind: "command", environmentId: null, command: "printf unused", cwd: "/synthetic", availableDecisions: ["accept", "decline", "cancel"] } },
      { id: "foreign-file", method: "item/fileChange/requestApproval", params: { ...common, threadId: "another-native-thread", turnId: current.nativeExecutionId } },
      { id: "old-permissions", method: "item/permissions/requestApproval", params: { ...common, threadId, turnId: old.nativeExecutionId,
        environmentId: null, cwd: "/synthetic", reason: null, permissions: { network: { enabled: true }, fileSystem: null } } },
    ]) {
      await controlPeer(peer, { action: "emit", message: request });
      const response = await waitObserved(peer, (record) => record.direction === "client" && record.message.id === request.id);
      expect(response.message.error?.code).toBe(-32600);
      expect(response.message.result).toBeUndefined();
      expect(handle.state()).toMatchObject({ phase: "running", activeExecution: { id: "new-guard", nativeExecutionId: current.nativeExecutionId }, pendingInteractions: [] });
      expect(handle.state().error).toBeUndefined();
    }
    expect(await clientRequests(peer, "turn/interrupt")).toHaveLength(0);
    await controlPeer(peer, { action: "text", delta: "New turn survives", done: true });
    await controlPeer(peer, { action: "complete" });
    expect((await handle.messages()).at(-1)?.text).toBe("New turn survives");
  });

  it("does not close a healthy transport when an unsupported control's cancel wins the interrupt race", async () => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "approval", requestId: "unsupported", decisions: ["future-decision"] });
    await waitObserved(peer, (record) => record.direction === "client" && record.message.id === "unsupported" && record.message.result?.decision === "cancel");
    await expect.poll(() => handle.state().phase).toBe("idle");
    expect((await prompt(handle, "new-guard")).acknowledgement).toBe("accepted");
    expect(handle.state().activeExecution?.id).toBe("new-guard");
  });

  it("ignores an old interrupt failure after a newer native execution starts", async () => {
    const { handle, peer } = await fixture();
    const old = await prompt(handle);
    const threadId = handle.state().nativeSession.sessionId!;
    await controlPeer(peer, { action: "configure", interrupt: "defer" });
    await controlPeer(peer, { action: "emit", message: { id: "unsupported", method: "future/required", params: { threadId, turnId: old.nativeExecutionId } } });
    const request = await waitObserved(peer, (record) => record.direction === "client" && record.message.method === "turn/interrupt");
    const started = await waitObserved(peer, (record) => record.direction === "server" && record.message.method === "turn/started");
    // Complete the old turn without releasing its held RPC response yet.
    await controlPeer(peer, { action: "emit", message: { method: "turn/completed", params: { threadId,
      turn: { ...started.message.params.turn, status: "interrupted", completedAt: Math.floor(Date.now() / 1_000) } } } });
    await controlPeer(peer, { action: "activity", status: { type: "idle" } });
    const current = await prompt(handle, "new-guard");
    await controlPeer(peer, { action: "release", requestId: request.message.id, error: { code: -32603, message: "Old interrupt failed" } });
    await controlPeer(peer, { action: "text", delta: "New execution remains alive", done: true });
    expect(handle.state()).toMatchObject({ phase: "running", activeExecution: { id: "new-guard", nativeExecutionId: current.nativeExecutionId } });
    expect((await handle.messages()).at(-1)?.text).toBe("New execution remains alive");
  });

  it("bounds/redacts additive native observations and preserves existing transcript through unknown items", async () => {
    const { handle, peer, events } = await fixture();
    const receipt = await prompt(handle);
    await controlPeer(peer, { action: "text", delta: "Keep this text", done: true });
    const before = await handle.messages();
    for (let index = 0; index < 40; index++) await controlPeer(peer, { action: "emit", message: { method: "future/info", params: { threadId: handle.state().nativeSession.sessionId, turnId: receipt.nativeExecutionId, access_token: "do-not-retain", url: "https://private.test/token" } } });
    await controlPeer(peer, { action: "emit", message: { method: "item/completed", params: { threadId: handle.state().nativeSession.sessionId, turnId: receipt.nativeExecutionId, item: { type: "futureItem", id: "new", password: "do-not-retain" } } } });
    expect(await handle.messages()).toEqual(before);
    const observations = events.filter((event) => event.type === "wire");
    expect(observations).toHaveLength(32);
    expect(JSON.stringify(observations)).not.toContain("do-not-retain");
    expect(JSON.stringify(observations)).not.toContain("private.test");
  });

  it("keeps native retry nonterminal and ignores stale error/text after completion", async () => {
    const { handle, peer } = await fixture();
    const receipt = await prompt(handle);
    await controlPeer(peer, { action: "error", willRetry: true, message: "Native retry" });
    expect(handle.state()).toMatchObject({ phase: "running", activity: "retrying", isRetrying: true });
    await controlPeer(peer, { action: "text", delta: "Done", done: true });
    await controlPeer(peer, { action: "complete" });
    const before = await handle.messages();
    await prompt(handle, "second");
    await controlPeer(peer, { action: "emit", message: { method: "error", params: { threadId: handle.state().nativeSession.sessionId, turnId: receipt.nativeExecutionId, error: { message: "stale error" }, willRetry: false } } });
    await controlPeer(peer, { action: "emit", message: { method: "item/agentMessage/delta", params: { threadId: handle.state().nativeSession.sessionId, turnId: receipt.nativeExecutionId, itemId: "answer", delta: "should-not-append" } } });
    expect((await handle.messages()).slice(0, before.length)).toEqual(before);
    expect(handle.state().error).not.toBe("stale error");
    expect(handle.state().activeExecution?.id).toBe("second");
  });

  it("marks native process loss unavailable and never resubmits pending input", async () => {
    const { handle, peer } = await fixture();
    await controlPeer(peer, { action: "configure", prompt: "defer" });
    const submission = prompt(handle);
    const rejection = expect(submission).rejects.toThrow("exited");
    await waitObserved(peer, (record) => record.direction === "client" && record.message.method === "turn/start");
    await controlPeer(peer, { action: "exit" });
    await rejection;
    expect(handle.state()).toMatchObject({ phase: "unavailable", activity: "idle", pendingInteractions: [], isStreaming: false });
    expect(handle.state().activeExecution).toBeUndefined();
    expect(await clientRequests(peer, "turn/start")).toHaveLength(1);
  });

  it("closes the owned transport after native thread closure and leaves no running tool or fresh dispatch", async () => {
    const { handle, peer } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "tool", delta: "partial output" });
    await controlPeer(peer, { action: "emit", message: { method: "thread/closed", params: { threadId: handle.state().nativeSession.sessionId } } });
    expect(handle.state()).toMatchObject({ phase: "unavailable", isStreaming: false });
    expect((await tools(handle))[0]?.status).toBe("error");
    await expect.poll(() => readFile(join(peer.directory, "closed.json"), "utf8").then((value) => JSON.parse(value).code, () => undefined)).toBe(0);
    await expect(prompt(handle, "after-close")).rejects.toThrow("closed");
    expect((await clientRequests(peer, "turn/start"))).toHaveLength(1);
  });

  it("recovers native materialization after host metadata stayed stale, without new identity or prompt replay", async () => {
    const { root, adapter, handle, peer, handles } = await fixture();
    const stale = handle.state().nativeSession;
    expect(stale.status).toBe("unmaterialized");
    await controlPeer(peer, { action: "configure", prompt: "defer" });
    const submission = prompt(handle);
    const rejection = expect(submission).rejects.toThrow("exited");
    const request = await waitObserved(peer, (record) => record.direction === "client" && record.message.method === "turn/start");
    await controlPeer(peer, { action: "accept", requestId: request.message.id, reply: false });
    await controlPeer(peer, { action: "exit" });
    await rejection;
    const reopened = await adapter.open({ sessionId: handle.sessionId, cwd: root, nativeSession: stale }); handles.push(reopened);
    expect(reopened.state()).toMatchObject({ sessionId: "web-session", phase: "idle", nativeSession: { sessionId: stale.sessionId, status: "resumable" } });
    expect((await reopened.messages())[0]?.text).toBe("Ordinary user input");
    const resumedPeer = await peerForThread(root, stale.sessionId!);
    expect(await clientRequests(resumedPeer, "thread/start")).toHaveLength(0);
    expect(await clientRequests(resumedPeer, "turn/start")).toHaveLength(0);
    expect((await adapter.list(root))[0]?.nativeSession.sessionId).toBe(stale.sessionId);
  });

  it("omits unknown hydrated item times instead of rebasing the conversation to reopen time", async () => {
    const { root, adapter, handle, peer, handles } = await fixture();
    await prompt(handle);
    await controlPeer(peer, { action: "tool", delta: "Known native output", done: true });
    await controlPeer(peer, { action: "text", delta: "Durable answer", done: true });
    await controlPeer(peer, { action: "complete" });
    const before = await handle.messages();
    expect(before.every((message) => message.timestamp !== undefined)).toBe(true);
    expect((await tools(handle))[0]?.startedAt).toBeDefined();
    const nativeSession = handle.state().nativeSession;
    await handle.dispose();
    const reopened = await adapter.open({ sessionId: handle.sessionId, cwd: root, nativeSession }); handles.push(reopened);
    const after = await reopened.messages();
    expect(after.map((message) => message.id)).toEqual(before.map((message) => message.id));
    expect(after.every((message) => message.timestamp === undefined)).toBe(true);
    expect((await tools(reopened))[0]?.startedAt).toBeUndefined();
    expect((await tools(reopened))[0]?.result).toEqual((before.find((message) => message.parts?.[0]?.type === "toolCall")!.parts![0] as ToolCallPartDto).result);
    expect(after.at(-1)?.text).toBe("Durable answer");
  });

  it("probes actual unmaterialized persistent IDs and reports failure rather than recreating", async () => {
    const { root, adapter, handle, handles } = await fixture();
    const ref = handle.state().nativeSession;
    await handle.dispose();
    const reopened = await adapter.open({ sessionId: handle.sessionId, cwd: root, nativeSession: ref }); handles.push(reopened);
    expect(reopened.state()).toMatchObject({ phase: "unavailable", nativeSession: { sessionId: ref.sessionId } });
    expect(reopened.state().error).toContain("no rollout");
    expect(await reopened.messages()).toEqual([]);
    expect(await adapter.list(root)).toEqual([]);
  });

  it("keeps ephemeral live history in its handle, then exposes expiry without launching native resume", async () => {
    const { root, adapter, handle, peer, handles } = await fixture({}, true);
    expect(handle.state().nativeSession.status).toBe("live-only");
    await prompt(handle);
    await controlPeer(peer, { action: "text", delta: "Ephemeral text", done: true });
    await controlPeer(peer, { action: "complete" });
    expect((await handle.messages()).at(-1)?.text).toBe("Ephemeral text");
    expect(await adapter.list(root)).toEqual([]);
    const before = (await readdir(join(root, "peers"))).length;
    const ref = handle.state().nativeSession;
    await handle.dispose();
    const reopened = await adapter.open({ sessionId: handle.sessionId, cwd: root, nativeSession: ref }); handles.push(reopened);
    expect(reopened.state()).toMatchObject({ phase: "unavailable", nativeSession: { persistence: "ephemeral", status: "unavailable" } });
    expect((await readdir(join(root, "peers"))).length).toBe(before);
    await expect(prompt(reopened)).rejects.toThrow("expired");
  });
});
