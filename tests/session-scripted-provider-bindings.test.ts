import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectPrefix } from "./fixtures/scriptedAssertions.js";
import { gate, text, type Script } from "./fixtures/scriptedModel.js";
type Binding = { sessionId: string };
const plans = {
  legacyAbort: {
    input: "slow background task",
    final: "Prefix \u2014 **\u96ea\ud83d\ude42**\nTail complete.",
  },
  routingRoot: {
    input: "Can you add image attachments?",
    final: "Current routing setup complete.",
    secondInput: "slow background task",
    secondFinal: "Prefix \u2014 **\u96ea\ud83d\ude42**\nTail complete.",
  },
  routingOlder: {
    input: "Review the mobile composer layout",
    final: "Older routing setup complete.",
  },
};
import { ScriptedHost, record, rows } from "./fixtures/scriptedHost.js";

describe("pinned API execution bindings through the public SDK provider", () => {
  let app: ScriptedHost | undefined;
  let root: Binding;
  beforeEach(async () => {
    app = await ScriptedHost.start();
    root = {
      sessionId: await app.initial({
        input: plans.legacyAbort.input,
        name: "Fixture abort",
        turns: [
          [text("Prefix — "), gate("stop"), text("**雪🙂**\nTail complete.")],
        ],
      }),
    };
  }, 70_000);
  afterEach(async ({ task }) => {
    try {
      await app?.close();
    } finally {
      if (task.result?.state === "fail") console.error(app?.diagnostics());
      app = undefined;
    }
  }, 70_000);

  it("legacy default-session abort preserves its immediate first state", async () => {
    if (!app) throw new Error("Missing owned host");
    const wire = await app.wire(root.sessionId);

    const prompt = app.request(
      "/api/prompt",
      { message: plans.legacyAbort.input },
      202,
    );
    await prompt;
    await expectPrefix(wire, root.sessionId);
    const legacyAbort = await app.request("/api/abort", {}, 202);
    expect(legacyAbort.ok).toBe(true);
    expect(legacyAbort).not.toHaveProperty("idle");
    expect(legacyAbort).not.toHaveProperty("pendingMessageCount");
    // IMMEDIATE FIRST state read after 202: no marker/idle/poll between these.
    const state = await app.get("/api/state");
    expect(state.isStreaming).toBe(false);
    const settled = await app.request("/api/abort", { waitFor: "idle" }, 200);
    expect(settled).toMatchObject({ ok: true, idle: true });

    await app.wait(
      "response",
      root.sessionId,
      (row) => row.stopReason === "aborted",
    );
    expect(app.requests()).toHaveLength(1);
    expect(app.log("response", root.sessionId)).toMatchObject([
      { stopReason: "aborted", signalAborted: true },
    ]);
  });
});

describe("pinned history-bearing API routing bindings", () => {
  let app: ScriptedHost | undefined;
  let root: Binding;
  let older: Binding;
  async function seed(binding: Binding, input: string, final: string) {
    if (!app) throw new Error("Missing host");
    expect(await app.prompt(binding.sessionId, input)).toMatchObject({
      ok: true,
      admission: "confirmed",
    });
    await app.idle(binding.sessionId);
    const messages = rows(
      (await app.messages(binding.sessionId)).messages,
    ).filter((row) => row.role !== "system");
    expect(messages.map((row) => row.text)).toEqual([input, final]);
    expect(record(messages[1]!.raw).stopReason).toBe("stop");
  }
  beforeEach(async () => {
    app = await ScriptedHost.start();
    root = {
      sessionId: await app.initial({
        name: "Current mock session",
        turns: [
          [text(plans.routingRoot.final)],
          [text("Prefix — "), gate("stop"), text("**雪🙂**\nTail complete.")],
        ],
      }),
    };
    await seed(root, plans.routingRoot.input, plans.routingRoot.final);
    older = {
      sessionId: await app.create({
        name: "Older mock session",
        turns: [[text(plans.routingOlder.final)]],
      }),
    };
    await seed(older, plans.routingOlder.input, plans.routingOlder.final);
  }, 70_000);
  afterEach(async ({ task }) => {
    try {
      await app?.close();
    } finally {
      if (task.result?.state === "fail") console.error(app?.diagnostics());
      app = undefined;
    }
  }, 70_000);
  function exactRoutingAttempts() {
    if (!app) throw new Error("Missing host");
    expect(app.requests().map((row) => row.sessionId)).toEqual([
      root.sessionId,
      older.sessionId,
      root.sessionId,
    ]);
    expect(
      app.log("response", root.sessionId).map((row) => row.stopReason),
    ).toEqual(["stop", "aborted"]);
    expect(
      app
        .requests(root.sessionId)[1]!
        .messages.filter((row) => row.role !== "system"),
    ).toMatchObject([
      {
        role: "user",
        content: [{ type: "text", text: plans.routingRoot.input }],
      },
      {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: plans.routingRoot.final }],
      },
      {
        role: "user",
        content: [{ type: "text", text: plans.legacyAbort.input }],
      },
    ]);
  }

  it("opening another allocated session leaves the default SDK task running", async () => {
    if (!app) throw new Error("Missing owned host");
    const wire = await app.wire(root.sessionId);
    await app.request("/api/prompt", { message: plans.legacyAbort.input }, 202);
    await expectPrefix(wire, root.sessionId);
    const opened = await app.request("/api/sessions/open", {
      id: older.sessionId,
    });
    expect(opened.sessionId).toBe(older.sessionId);
    const sessions = rows((await app.get("/api/sessions")).sessions);
    const current = sessions.find((item) => item.id === root.sessionId);
    const other = sessions.find((item) => item.id === older.sessionId);
    if (!current || !other) throw new Error("Exact allocated session missing");
    expect((current.runtime as Record<string, unknown>).isRunning).toBe(true);
    expect(other.isCurrent).toBe(false);
    expect((other.runtime as Record<string, unknown>).isRunning).toBe(false);
    const defaultState = await app.get("/api/state");
    expect(defaultState.sessionId).toBe(root.sessionId);
    const olderState = await app.state(older.sessionId);
    expect(olderState.sessionId).toBe(older.sessionId);
    await app.abort(root.sessionId);
    await app.wait(
      "response",
      root.sessionId,
      (row) => row.turn === 1 && row.stopReason === "aborted",
    );
    exactRoutingAttempts();
  });

  it("explicit prompt routing ignores the separately opened session", async () => {
    if (!app) throw new Error("Missing owned host");
    await app.request("/api/sessions/open", { sessionId: older.sessionId });
    const wire = await app.wire(root.sessionId);
    const prompt = await app.request(
      "/api/prompt",
      { sessionId: root.sessionId, message: plans.legacyAbort.input },
      202,
    );
    expect(prompt.sessionId).toBe(root.sessionId);
    await expectPrefix(wire, root.sessionId);
    const sessions = rows((await app.get("/api/sessions")).sessions);
    const current = sessions.find((item) => item.id === root.sessionId);
    const other = sessions.find((item) => item.id === older.sessionId);
    if (!current || !other) throw new Error("Exact allocated session missing");
    expect((current.runtime as Record<string, unknown>).isRunning).toBe(true);
    expect(current.isCurrent).toBe(false);
    expect(other.isCurrent).toBe(false);
    await app.abort(root.sessionId);
    await app.wait(
      "response",
      root.sessionId,
      (row) => row.turn === 1 && row.stopReason === "aborted",
    );
    exactRoutingAttempts();
  });
});
