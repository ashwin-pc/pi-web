import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ScriptedProviderHostApp, record, rows } from "./fixtures/scriptedProviderHostApp.js";
import { type Binding, plans } from "./fixtures/scriptedProviderControl.js";

// Source-authored migration candidates, NOT equivalence certificates. Legacy bodies remain.
// Startup/retirement are hooks, not an expanded legacy 5s body deadline.
describe("pinned API execution bindings through the public SDK provider", () => {
  let app: ScriptedProviderHostApp | undefined;
  let root: Binding;
  beforeEach(async () => {
    app = await ScriptedProviderHostApp.start();
    root = await app.prepareInitial("legacyAbort");
  }, 70_000);
  afterEach(async ({ task }) => {
    try { await app?.close(); }
    finally { if (task.result?.state === "fail") console.error(app?.failureDiagnostics()); app = undefined; }
  }, 70_000);

  it("base-5774285dab83: legacy default-session abort preserves its immediate first state", async () => {
    if (!app) throw new Error("Missing owned host");
    const wire = await app.observePrefix(root);
    // Same unscoped legacy input. A real causal transport prefix replaces only
    // the old arbitrary 100ms setup; it never polls away the post-202 predicate.
    const prompt = app.request("/api/prompt", { message: plans.legacyAbort.input }, 202);
    await prompt;
    await wire.prefix();
    const legacyAbort = await app.request("/api/abort", {}, 202);
    expect(legacyAbort.ok).toBe(true);
    expect(legacyAbort).not.toHaveProperty("idle");
    expect(legacyAbort).not.toHaveProperty("pendingMessageCount");
    // IMMEDIATE FIRST state read after 202: no marker/idle/poll between these.
    const state = await app.get("/api/state");
    expect(state.isStreaming).toBe(false);
    const settled = await app.request("/api/abort", { waitFor: "idle" }, 200);
    expect(settled).toMatchObject({ ok: true, idle: true });
    // Additional SDK causality, not owners of the legacy HTTP/body assertions.
    await app.control.waitMarker(root.sessionId, 1, "aborted");
    expect(app.control.has(root.sessionId, 1, "done")).toBe(false);
    expect(app.control.attempts().map(item => ({ sessionId: item.sessionId, admitted: item.admitted, outcome: item.outcome })))
      .toEqual([{ sessionId: root.sessionId, admitted: 1, outcome: "aborted" }]);
  });

});

// Both old Mock catalog roles had history. Seed ordinary SDK history in hooks,
// never in the 5s legacy bodies or by synthesizing session storage.
describe("pinned history-bearing API routing bindings", () => {
  let app: ScriptedProviderHostApp | undefined;
  let root: Binding;
  let older: Binding;
  async function seed(binding: Binding): Promise<void> {
    if (!app) throw new Error("Missing owned host");
    expect(await app.prompt(binding)).toMatchObject({ ok: true, admission: "confirmed" });
    await app.control.waitMarker(binding.sessionId, 1, "done");
    await app.idle(binding.sessionId, true); // SDK flags + exact normal settled status, not transport done alone
    const items = rows((await app.messages(binding.sessionId)).messages);
    expect(items.filter(item => item.role === "user").map(item => item.text)).toEqual([plans[binding.scenario].input]);
    const assistants = items.filter(item => item.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]?.text).toBe(plans[binding.scenario].final);
    expect(record(assistants[0]?.raw).stopReason).toBe("stop");
  }
  beforeEach(async () => {
    app = await ScriptedProviderHostApp.start();
    root = await app.prepareInitial("routingRoot");
    await seed(root);
    older = await app.create("routingOlder");
    await seed(older);
  }, 70_000);
  afterEach(async ({ task }) => {
    try { await app?.close(); }
    finally { if (task.result?.state === "fail") console.error(app?.failureDiagnostics()); app = undefined; }
  }, 70_000);
  function exactRoutingAttempts(): void {
    if (!app) throw new Error("Missing owned host");
    expect(app.control.attempts().map(item => ({ sessionId: item.sessionId, admitted: item.admitted, outcome: item.outcome }))).toEqual([
      { sessionId: root.sessionId, admitted: 1, outcome: "done" }, // setup only
      { sessionId: older.sessionId, admitted: 1, outcome: "done" }, // setup only
      { sessionId: root.sessionId, admitted: 2, outcome: "aborted" }, // actual old task
    ]);
    expect(app.control.has(root.sessionId, 2, "context")).toBe(true);
    expect(app.control.has(root.sessionId, 2, "done")).toBe(false);
  }

  it("base-2b1d0bfce395: opening another allocated session leaves the default SDK task running", async () => {
    if (!app) throw new Error("Missing owned host");
    const wire = await app.observePrefix(root);
    await app.request("/api/prompt", { message: plans.legacyAbort.input }, 202);
    await wire.prefix();
    const opened = await app.request("/api/sessions/open", { id: older.sessionId });
    expect(opened.sessionId).toBe(older.sessionId);
    const sessions = rows((await app.get("/api/sessions")).sessions);
    const current = sessions.find(item => item.id === root.sessionId);
    const other = sessions.find(item => item.id === older.sessionId);
    if (!current || !other) throw new Error("Exact allocated session missing");
    expect((current.runtime as Record<string, unknown>).isRunning).toBe(true);
    expect(other.isCurrent).toBe(false);
    expect((other.runtime as Record<string, unknown>).isRunning).toBe(false);
    const defaultState = await app.get("/api/state");
    expect(defaultState.sessionId).toBe(root.sessionId);
    const olderState = await app.state(older.sessionId);
    expect(olderState.sessionId).toBe(older.sessionId);
    await app.abort(root.sessionId);
    await app.control.waitMarker(root.sessionId, 2, "aborted");
    exactRoutingAttempts();
  });

  it("base-cf3cb8f13ce3: explicit prompt routing ignores the separately opened session", async () => {
    if (!app) throw new Error("Missing owned host");
    await app.request("/api/sessions/open", { sessionId: older.sessionId });
    const wire = await app.observePrefix(root);
    const prompt = await app.request("/api/prompt", { sessionId: root.sessionId, message: plans.legacyAbort.input }, 202);
    expect(prompt.sessionId).toBe(root.sessionId);
    await wire.prefix();
    const sessions = rows((await app.get("/api/sessions")).sessions);
    const current = sessions.find(item => item.id === root.sessionId);
    const other = sessions.find(item => item.id === older.sessionId);
    if (!current || !other) throw new Error("Exact allocated session missing");
    expect((current.runtime as Record<string, unknown>).isRunning).toBe(true);
    expect(current.isCurrent).toBe(false);
    expect(other.isCurrent).toBe(false);
    await app.abort(root.sessionId);
    await app.control.waitMarker(root.sessionId, 2, "aborted");
    exactRoutingAttempts();
  });
});
