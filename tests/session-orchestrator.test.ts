import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, existsSync, appendFileSync } from "node:fs";

// Real JSONL fixtures, synchronous I/O adapters to make fake timer polling deterministic.
vi.mock("node:fs/promises", async () => {
  const fs = await import("node:fs");
  return {
    stat: async (path: string) => fs.statSync(path),
    open: async (path: string) => {
      const fd = fs.openSync(path, "r");
      return { stat: async () => fs.fstatSync(fd), readFile: async () => fs.readFileSync(fd), close: async () => fs.closeSync(fd) };
    },
  };
});
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wrapRegisteredTool } from "@earendil-works/pi-coding-agent";
import { SavedReceiptReader } from "../examples/pi-web-extensions/session-orchestrator/delivery.js";
import { agentMessage } from "../server/session/agentMessages.js";
import sessionOrchestrator, {
  admissionConfirmed,
  workerReport,
  formatWorkerReport,
  normalizeBedrockId,
  parseToken,
  resolveModel,
} from "../examples/pi-web-extensions/session-orchestrator.js";

// ---------------------------------------------------------------------------
// Pure resolution helpers (Amendment 6 ordering)
// ---------------------------------------------------------------------------

describe("prompt admission confirmation", () => {
  it.each([
    [{ ok: true, admission: "confirmed" }, true],
    [{ admission: "confirmed" }, true],
    [{ accepted: true }, false],
    [{ admission: "unknown", accepted: true }, false],
    [{ admission: "unknown", accepted: false }, false],
    [{ admission: "accepted" }, false],
    [{ admission: "invalid", accepted: true }, false],
    [{ admission: null, accepted: true }, false],
    [{}, false], [null, false], [undefined, false],
  ])("requires explicit confirmation from %j", (receipt, expected) => {
    expect(admissionConfirmed(receipt as any)).toBe(expected);
  });
});

describe("model token parsing", () => {
  it("splits on the first colon so ids may contain colons", () => {
    expect(parseToken("amazon-bedrock:amazon.nova-2-lite-v1:0")).toEqual({
      provider: "amazon-bedrock",
      id: "amazon.nova-2-lite-v1:0",
    });
  });

  it("returns null when there is no provider separator", () => {
    expect(parseToken("nova-2-lite")).toBeNull();
  });

  it("normalizes a bedrock id to its base", () => {
    expect(normalizeBedrockId("us.anthropic.claude-x-v1:0")).toBe("us.anthropic.claude-x-v1");
  });
});

describe("resolveModel", () => {
  const registry = [
    { provider: "anthropic", id: "fast-1" },
    { provider: "amazon-bedrock", id: "us.anthropic.claude-x-v1:0" },
  ];

  it("prefers an exact provider/id match without substituting", () => {
    const result = resolveModel("anthropic:fast-1", registry, "us.");
    expect(result?.match).toEqual({ provider: "anthropic", id: "fast-1" });
    expect(result?.substituted).toBe(false);
  });

  it("falls back to the parent region prefix only after an exact miss, and reports it", () => {
    const result = resolveModel("amazon-bedrock:anthropic.claude-x-v1:0", registry, "us.");
    expect(result?.match).toEqual({ provider: "amazon-bedrock", id: "us.anthropic.claude-x-v1:0" });
    expect(result?.substituted).toBe(true);
  });

  it("does not substitute when the parent has no region prefix", () => {
    expect(resolveModel("amazon-bedrock:anthropic.claude-x-v1:0", registry, "")).toBeNull();
  });

  it("never replaces an explicit configured region prefix", () => {
    expect(resolveModel("amazon-bedrock:eu.anthropic.claude-x-v1:0", registry, "us.")).toBeNull();
  });

  it("never picks an arbitrary candidate from another provider", () => {
    expect(resolveModel("openai:missing-1", registry, "us.")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// spawn: create-unprompted -> resolve -> dispatch or delete
// ---------------------------------------------------------------------------

type Call = { method: string; path: string; body?: any };

const FAST = { name: "Fast", model: "anthropic:fast-1", description: "Cheap scouting." };
const SMART = { name: "Smart", model: "anthropic:smart-1", description: "Hard implementation work." };

const registry = [
  { provider: "anthropic", id: "fast-1", name: "Fast One" },
  { provider: "anthropic", id: "smart-1", name: "Smart One" },
];

let calls: Call[];
let tools: Map<string, any>;
let handlers: Map<string, (event: any, ctx: any) => any>;
let activated = false;
let realFetch: typeof globalThis.fetch;
let stateDir: string;
let branch: any[];
let entrySequence: number;
let workerMessages: Map<string, any[]>;
let historyMessages: Map<string, any[]>;
function transcriptRoute(url: unknown) { return String(url).startsWith("/api/messages"); }
let saved: Map<string, any>;
let completionPending = false;
let queuedMessages: any[] = [];
let sendFailure: ((message: any) => void) | undefined;
function saveQueued() {
  if (completionPending) return;
  for (const message of queuedMessages.splice(0)) {
    const body = { sessionId: "parent-1", deliveryId: message.details.deliveryId, message };
    saved.set(body.deliveryId, body);
    const path = `${stateDir}.jsonl`;
    if (!existsSync(path)) writeFileSync(path, JSON.stringify({ type: "session", version: 3, id: "parent-1", cwd: "/repo" }) + "\n");
    appendFileSync(path, JSON.stringify({ type: "custom_message", id: `saved-${body.deliveryId}`, ...message }) + "\n");
  }
}
const originalAdvance = vi.advanceTimersByTimeAsync.bind(vi);

function makeExtension(options: { wakeupFails?: boolean } = {}) {
  tools = new Map();
  handlers = new Map();
  activated = false;
  const pi: any = {
    registerTool: (tool: any) => tools.set(tool.name, tool),
    on: (event: string, handler: any) => handlers.set(event, handler),
    sendMessage: vi.fn((message: any, deliveryOptions: any) => {
      if (message.customType === "message-delivery") {
        expect(deliveryOptions).toEqual({ triggerTurn: false, deliverAs: "followUp" });
        calls.push({ method: "INPROCESS", path: "pi.sendMessage.notification", body: { message, deliveryOptions } });
        return;
      }
      expect(deliveryOptions).toEqual({ triggerTurn: true, deliverAs: "steer" });
      calls.push({ method: "INPROCESS", path: "pi.sendMessage", body: { sessionId: "parent-1", deliveryId: message.details.deliveryId, message } });
      if (options.wakeupFails) throw new Error("wakeup unavailable");
      sendFailure?.(message);
      queuedMessages.push(message);
      saveQueued();
    }),
    sendUserMessage: options.wakeupFails
      ? vi.fn(() => { throw new Error("user-message unavailable"); })
      : vi.fn(),
    appendEntry: vi.fn((customType: string, data: any) => { branch.push({ type: "custom", id: `entry-${entrySequence++}`, customType, data }); }),
  };
  sessionOrchestrator(pi);
  return pi;
}

function makeCtx(options: {
  categories?: any[];
  defaultCategory?: string;
  worker?: boolean;
  parentModelId?: string;
} = {}) {
  if (options.worker) branch = options.worker
    ? [{ type: "message", message: { role: "user", content: [{ type: "text", text: "[pi-web orchestrated worker] You are a worker session spawned by session parent-1 to do one task." }] } }]
    : [];
  return {
    sessionManager: {
      getBranch: () => branch,
      getSessionId: () => "parent-1",
      getSessionFile: () => `${stateDir}.jsonl`,
      getCwd: () => "/repo",
    },
    ui: {
      web: {
        createApiClient: vi.fn(() => ({
          request: (method: string, path: string, options?: { body?: unknown }) => globalThis.fetch(path, {
            method, ...(options?.body === undefined ? {} : { body: JSON.stringify(options.body) }),
          }),
          dispose: vi.fn(),
        })),
        registerSettings: vi.fn(async () => ({ registered: true, migrated: false, usedBackup: false })),
        getSettings: vi.fn(async () => ({
          schemaVersion: 1,
          values: {
            categories: options.categories ?? [],
            defaultCategory: options.defaultCategory ?? "",
          },
        })),
        reportSettlementDependencies: vi.fn(),
      },
    },
    __parentModelId: options.parentModelId ?? "fast-1",
  };
}

/** Route pi-web API calls; `models` is the worker session's registry. */
function stubFetch(options: {
  models?: any[];
  parentModelId?: string;
  newChatFails?: boolean;
  promptFails?: boolean;
  promptFailureStatus?: number;
  wakeupPromptFails?: boolean;
  deleteFails?: boolean;
} = {}) {
  let created = 0;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    const method = String(init.method || "GET");
    const path = String(url).replace(/^https?:\/\/[^/]+/, "");
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });

    let payload: any = { ok: true };
    if (path === "/api/new-chat") {
      created += 1;
      payload = options.newChatFails ? { ok: false, error: "boom" } : { ok: true, sessionId: `worker-${created}` };
    } else if (path.startsWith("/api/models")) {
      payload = { ok: true, models: options.models ?? registry };
    } else if (path.startsWith("/api/state")) {
      payload = { ok: true, model: { provider: "anthropic", id: options.parentModelId ?? "fast-1" } };
    } else if (path.startsWith("/api/session/reference")) {
      payload = { ok: true, source: "active branch", entries: [{ entryId: "e1", text: "[assistant] done" }], truncated: false };
    } else if (transcriptRoute(path)) {
      const query = new URL(path, "http://local").searchParams;
      const id = query.get("sessionId")!;
      const messages = (query.get("scope") === "branch" ? historyMessages.get(id) : undefined) || workerMessages.get(id) || [];
      payload = { ok: true, messages };
    } else if (path === "/api/abort") {
      payload = { ok: true, idle: true, pendingMessageCount: 0 };
    } else if (path === "/api/prompt" && (options.promptFails || (options.wakeupPromptFails && body?.sessionId === "parent-1"))) {
      payload = { ok: false, error: "prompt failed", status: options.promptFailureStatus ?? 400 };
    } else if (path === "/api/prompt") {
      workerMessages.set(body.sessionId, [{ role: "user", text: body.message, entryId: "prompt-entry" }]);
      payload = { ok: true, admission: "confirmed" };
    } else if (path === "/api/sessions/delete" && options.deleteFails) {
      payload = { ok: false, error: "delete failed" };
    }
    return { ok: payload.ok !== false, status: payload.ok === false ? payload.status ?? 500 : 200, json: async () => payload } as any;
  }) as any;
}

/** One action of the single `sessions` tool, called the way the tests called the former separate tools. */
function action(name: string) {
  return { execute: (toolCallId: string, params: Record<string, unknown> = {}, ...rest: unknown[]) => tools.get("sessions").execute(toolCallId, { action: name, ...params }, ...rest) };
}

function pathsFor(method: string) {
  return calls.filter((call) => call.method === method).map((call) => call.path);
}

async function activate(ctx: any) {
  activated = true;
  await handlers.get("session_start")?.({}, ctx);
  // Ignore activation traffic (settings registration, ledger re-arm) so each
  // test asserts only on its own spawn flow.
  calls.length = 0;
}

function serializedSpawnDefinition() {
  const { name, description, parameters } = tools.get("sessions");
  return JSON.stringify({ name, description, parameters });
}

async function spawn(ctx: any, params: Record<string, unknown>): Promise<any> {
  // The tool is rebuilt from config on session_start, which also opens the HTTP client, so activate first.
  if (!activated) await activate(ctx);
  const tool = tools.get("sessions");
  const wrapped = wrapRegisteredTool({ definition: tool } as any, { createToolContext: () => ctx } as any);
  // Model the agent's conversion of a thrown tool failure to a tool result.
  try {
    return await wrapped.execute("call-1", { action: "spawn", ...params } as any, undefined);
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: String((error as Error).message) }] };
  }
}

function resultText(result: any) {
  return String(result?.content?.[0]?.text || "");
}

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), "orchestrator-test-"));
  vi.stubEnv("PI_WEB_ORCHESTRATOR_STATE_DIR", stateDir);
  branch = [];
  entrySequence = 0;
  workerMessages = new Map();
  historyMessages = new Map();
  saved = new Map();
  completionPending = false;
  queuedMessages = [];
  sendFailure = undefined;
  calls = [];
  realFetch = globalThis.fetch;
  stubFetch();
  makeExtension();
});

afterEach(() => {
  // Clears the background poll timer started by a successful spawn.
  handlers.get("session_shutdown")?.({}, makeCtx());
  globalThis.fetch = realFetch;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(stateDir, { recursive: true, force: true });
  rmSync(`${stateDir}.jsonl`, { force: true });
});

describe("issue 190 quick fixes", () => {
  it("throws spawn refusals through the SDK wrapper rather than returning isError", async () => {
    const ctx = makeCtx({ worker: true });
    await activate(ctx);
    const tool = wrapRegisteredTool({ definition: tools.get("sessions") } as any, { createToolContext: () => ctx } as any);
    await expect(tool.execute("refusal", { action: "spawn", name: "nested", task: "work" } as any, undefined)).rejects.toThrow(/depth cap/);
    expect(calls).toHaveLength(0);
  });

  it("asks for four short labelled outcome lines before report details", async () => {
    await spawn(makeCtx(), { name: "labels", task: "work" });
    const request = calls.find((call) => call.path === "/api/prompt")?.body;
    const prompt = request.message;
    expect(prompt).toMatch(/Lead your final report.*Outcome:.*Changed:.*Verified:.*Blocked:/);
    expect(prompt).toContain("[pi-web orchestrated worker]");
    expect(prompt).toContain("TASK: work");
    expect(request.presentation).toEqual({ label: "Assigned task", body: "work" });
    expect(prompt).toMatch(/^\[pi-web-dispatch:[a-f0-9-]{36}\]\n\n/);
    expect(request.waitFor).toBe("admission");
  });

  it.each(["actual task\n", "  actual task \t "])("normalizes only spawn presentation's trailing whitespace for %j", async task => {
    await spawn(makeCtx(), { name: "whitespace", task });
    const request = calls.find(call => call.path === "/api/prompt")?.body;
    expect(request.presentation).toEqual({ label: "Assigned task", body: task.trimEnd() });
    expect(request.message.endsWith(`TASK: ${task}`)).toBe(true);
    expect(request.message).toMatch(/^\[pi-web-dispatch:[a-f0-9-]{36}\]\n\n\[pi-web orchestrated worker\]/);
    expect(request.message.trim()).toContain(request.presentation.body);
    expect(request.waitFor).toBe("admission");
  });

  it("omits optional presentation for long tasks without changing dispatch or admission", async () => {
    const task = "x".repeat(100_001) + " \n";
    await spawn(makeCtx(), { name: "long assignment", task });
    const request = calls.find(call => call.path === "/api/prompt")?.body;
    expect(request.presentation).toBeUndefined();
    expect(request.message).toContain(`[pi-web orchestrated worker]`);
    expect(request.message.endsWith(`TASK: ${task}`)).toBe(true);
    expect(request.waitFor).toBe("admission");
  });

  it("does not mistake old assistant prose followed by tool activity for a finished report", () => {
    const old = { role: "assistant", text: "Done yesterday" };
    expect(workerReport([old, { role: "toolResult", text: "build started" }])).toMatchObject({ outcome: "interrupted", text: "build started" });
    expect(workerReport([old, { role: "assistant", text: "Checking", toolCalls: [{ toolName: "bash" }] }]).outcome).toBe("interrupted");
    expect(workerReport([{ role: "assistant", text: "Stopped", isError: true, raw: { stopReason: "aborted" } }]).outcome).toBe("interrupted");
    expect(workerReport([{ role: "assistant", text: "Bad credentials", isError: true }]).outcome).toBe("failed");
    expect(workerReport([{ role: "assistant", text: "All checks pass", entryId: "final-1" }])).toMatchObject({ outcome: "finished", entryId: "final-1" });
    expect(workerReport(null).outcome).toBe("report unavailable");
    expect(workerReport([]).outcome).toBe("interrupted");
  });

  it("ignores trailing metadata while retaining the terminal assistant's exact entry link", () => {
    const assistant = { role: "assistant", text: "Outcome: complete\n" + "details ".repeat(500) + "Verified: passes", entryId: "real-final" };
    const metadata = ["custom", "system", "compactionSummary"].map((role) => ({ role, text: "metadata", entryId: `${role}-entry` }));
    for (const trailing of [...metadata.map((entry) => [entry]), metadata]) {
      const summary = workerReport([assistant, ...trailing]);
      expect(summary).toMatchObject({ outcome: "finished", entryId: "real-final" });
      const output = formatWorkerReport(summary, "worker-123");
      expect(output).toContain("&entryId=real-final.");
      expect(output).not.toContain("&entryId=custom-entry");
    }
    for (const role of ["user", "toolResult", "bashExecution"]) {
      expect(workerReport([assistant, { role, text: "new activity" }, ...metadata])).toMatchObject({ outcome: "interrupted", text: "new activity" });
    }
  });

  it("prioritizes terminal assistant errors over partial tool calls, but preserves explicit aborts", () => {
    const message = {
      role: "assistant", text: "[API Error] stream ended unexpectedly", isError: true,
      raw: { stopReason: "error" },
      toolCalls: [{ id: "partial-call", toolName: "bash", args: {} }],
    };
    expect(workerReport([message])).toMatchObject({ outcome: "failed", isError: true });
    expect(workerReport([{ ...message, isError: false }])).toMatchObject({ outcome: "failed", isError: true });
    expect(workerReport([{ ...message, raw: {} }])).toMatchObject({ outcome: "failed", isError: true });
    expect(workerReport([{ ...message, raw: { stopReason: "aborted" } }])).toMatchObject({ outcome: "interrupted", isError: false });
    expect(workerReport([{ role: "toolResult", text: "command failed", isError: true }])).toMatchObject({ outcome: "interrupted", isError: false });
  });

  it("keeps labelled head and evidence tail inside 2000 chars with exact final-entry link", () => {
    const head = "Outcome: fixed\nChanged: src/a.ts\nVerified: tests pass\nBlocked: none\n";
    const text = head + "middle ".repeat(700) + "TAIL: concrete evidence";
    const report = workerReport([{ role: "assistant", text, entryId: "final-123" }]);
    const output = formatWorkerReport(report, "worker-123");
    expect(output.length).toBeLessThanOrEqual(2000);
    expect(output.startsWith(head)).toBe(true);
    expect(output).toContain("TAIL: concrete evidence");
    expect(output).toMatch(/Report truncated, full final message: \/\?sessionId=worker-123&entryId=final-123\.$/);
    expect(formatWorkerReport(workerReport([{ role: "assistant", text: head }]), "worker-123")).toBe(head.trim());
  });

});

describe("sessions tool surface", () => {
  it("requests explicit scoped cross-session access and disposes it at shutdown", async () => {
    const ctx = makeCtx();
    await activate(ctx);
    expect(ctx.ui.web.createApiClient).toHaveBeenCalledWith({
      name: "session-orchestrator", sessionIds: "all",
      scopes: ["sessions.read", "sessions.create", "sessions.write", "sessions.delete", "sessions.message"],
    });
    const client = ctx.ui.web.createApiClient.mock.results[0].value;
    handlers.get("session_shutdown")?.({}, ctx);
    expect(client.dispose).toHaveBeenCalledOnce();
  });

  it("fails clearly on older hosts without falling back to browser tokens", async () => {
    const ctx: any = makeCtx();
    delete ctx.ui.web.createApiClient;
    const result = await spawn(ctx, { name: "worker", task: "read" });
    expect(resultText(result)).toContain("scoped extension HTTP API");
    expect(calls).toEqual([]);
  });

  it("registers one tool whose action names the verb, from load and again once settings are read", async () => {
    expect([...tools.keys()]).toEqual(["sessions"]);
    const atLoad = tools.get("sessions");
    await activate(makeCtx({ categories: [FAST], defaultCategory: "Fast" }));
    expect([...tools.keys()]).toEqual(["sessions"]);
    expect(tools.get("sessions")).not.toBe(atLoad);
    const parameters = tools.get("sessions").parameters;
    expect(parameters.required).toEqual(["action"]);
    expect(parameters.properties.action.anyOf.map((option: any) => option.const)).toEqual(["spawn", "status", "read", "send", "prompt", "abort"]);
    expect(Object.keys(parameters.properties).sort()).toEqual(["action", "category", "cwd", "id", "ids", "interrupt", "kind", "message", "messageIds", "name", "tail", "task"]);
    for (const verb of ["spawn", "status", "read", "send", "prompt", "abort"]) expect(tools.get("sessions").description).toContain(`• ${verb} (`);
  });

  it("reads another session through the scoped client, without watching or changing it", async () => {
    await activate(makeCtx());
    const result = await action("read").execute("read", { id: "/?sessionId=worker-9", tail: 5 });
    expect(calls).toEqual([{ method: "GET", path: "/api/session/reference?sessionId=worker-9&tail=5", body: undefined }]);
    expect(resultText(result)).toBe("Read-only session /?sessionId=worker-9 (active branch).\n/?sessionId=worker-9&entryId=e1\n[assistant] done");
    expect(result.details).toMatchObject({ sessionId: "worker-9", sessionRefs: [{ sessionId: "worker-9" }] });
    expect(resultText(await action("status").execute("status", {}))).toContain("No tracked workers");
  });

  it("rejects an unknown action and an action that lacks what it needs, before doing anything", async () => {
    await activate(makeCtx());
    const run = (params: Record<string, unknown>) => tools.get("sessions").execute("call", params, undefined, undefined, makeCtx());
    await expect(run({ action: "delete", id: "worker-1" })).rejects.toThrow(/action must be one of spawn, status, read, send, prompt, abort/);
    await expect(run({ id: "worker-1" })).rejects.toThrow(/action must be one of/);
    await expect(run({ action: "constructor" })).rejects.toThrow(/action must be one of/);
    await expect(run({ action: "spawn", task: "work" })).rejects.toThrow(/spawn: name/);
    await expect(run({ action: "spawn", name: "worker" })).rejects.toThrow(/nonblank/);
    await expect(run({ action: "prompt", message: "continue" })).rejects.toThrow(/prompt: id/);
    await expect(run({ action: "abort" })).rejects.toThrow(/abort: id/);
    await expect(run({ action: "read" })).rejects.toThrow(/read: id/);
    await expect(run({ action: "send", id: "peer", message: "hello" })).rejects.toThrow(/send: kind must be one of task, question, answer, handoff, notice/);
    await expect(run({ action: "send", kind: "notice", message: "hello" })).rejects.toThrow(/send: id/);
    await expect(run({ action: "send", id: "peer", kind: "notice" })).rejects.toThrow(/send: message/);
    await expect(run({ action: "status", ids: "worker-1" })).rejects.toThrow(/status: ids and messageIds/);
    expect(calls).toEqual([]);
  });

  it("takes a category name rather than a model id", async () => {
    await activate(makeCtx());
    const properties = tools.get("sessions").parameters?.properties ?? {};
    expect(Object.keys(properties)).toContain("category");
    expect(Object.keys(properties)).not.toContain("model");
  });

  it("lists category names and prose in its description but never the model mapping", async () => {
    const ctx = makeCtx({ categories: [FAST, SMART], defaultCategory: "Fast" });
    await handlers.get("session_start")?.({}, ctx);

    const description = tools.get("sessions").description as string;
    expect(description).toContain("Fast");
    expect(description).toContain("Cheap scouting.");
    expect(description).toContain("Smart");
    // The category -> model mapping stays private to the config.
    expect(description).not.toContain("anthropic:fast-1");
    expect(description).not.toContain("smart-1");
  });

  it("describes the session default when nothing is configured", async () => {
    await handlers.get("session_start")?.({}, makeCtx());
    expect(tools.get("sessions").description as string).toMatch(/no categories/i);
  });

  it("keeps the complete tool definition stable when only a category model changes", async () => {
    await activate(makeCtx({ categories: [FAST, SMART], defaultCategory: "Fast" }));
    const before = serializedSpawnDefinition();

    await activate(makeCtx({
      categories: [{ ...FAST, model: "openai:private-replacement" }, SMART],
      defaultCategory: "Fast",
    }));

    expect(serializedSpawnDefinition()).toBe(before);
  });

  it("changes the complete tool definition when a category name changes", async () => {
    await activate(makeCtx({ categories: [FAST, SMART], defaultCategory: "Smart" }));
    const before = serializedSpawnDefinition();

    await activate(makeCtx({ categories: [{ ...FAST, name: "Quick" }, SMART], defaultCategory: "Smart" }));

    expect(serializedSpawnDefinition()).not.toBe(before);
  });

  it("changes the complete tool definition when category routing prose changes", async () => {
    await activate(makeCtx({ categories: [FAST, SMART], defaultCategory: "Fast" }));
    const before = serializedSpawnDefinition();

    await activate(makeCtx({
      categories: [{ ...FAST, description: "Use for fast, bounded repository searches." }, SMART],
      defaultCategory: "Fast",
    }));

    expect(serializedSpawnDefinition()).not.toBe(before);
  });

  it("changes the complete tool definition when the default category changes", async () => {
    await activate(makeCtx({ categories: [FAST, SMART], defaultCategory: "Fast" }));
    const before = serializedSpawnDefinition();

    await activate(makeCtx({ categories: [FAST, SMART], defaultCategory: "Smart" }));

    expect(serializedSpawnDefinition()).not.toBe(before);
  });

  it("re-registers a byte-identical tool definition for identical config", async () => {
    const config = { categories: [FAST, SMART], defaultCategory: "Fast" };
    await activate(makeCtx(config));
    const before = serializedSpawnDefinition();

    await activate(makeCtx(config));

    expect(serializedSpawnDefinition()).toBe(before);
  });
});

describe("spawn fail-closed resolution", () => {
  it("dispatches on an exact category match after setting the model", async () => {
    const ctx = makeCtx({ categories: [FAST, SMART], defaultCategory: "Fast" });
    const result = await spawn(ctx, { name: "scout", task: "look around", category: "Smart" });

    expect(result.isError).toBeFalsy();
    expect(pathsFor("POST")).toContain("/api/new-chat");
    const modelCall = calls.find((call) => call.path === "/api/model");
    expect(modelCall?.body).toMatchObject({ sessionId: "worker-1", provider: "anthropic", id: "smart-1" });
    // Task dispatched only after the model was pinned.
    expect(calls.findIndex((c) => c.path === "/api/model")).toBeLessThan(calls.findIndex((c) => c.path === "/api/prompt"));
    expect(pathsFor("POST")).not.toContain("/api/sessions/delete");
    expect(ctx.ui.web.reportSettlementDependencies).toHaveBeenLastCalledWith({ sessionIds: ["worker-1"] });
  });

  it("keeps the last declaration across shutdown for atomic reload or idle handoff", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    await spawn(ctx, { name: "scout", task: "look around" });
    const callsBeforeShutdown = ctx.ui.web.reportSettlementDependencies.mock.calls.length;

    await handlers.get("session_shutdown")?.({}, ctx);

    expect(ctx.ui.web.reportSettlementDependencies).toHaveBeenLastCalledWith({ sessionIds: ["worker-1"] });
    expect(ctx.ui.web.reportSettlementDependencies).toHaveBeenCalledTimes(callsBeforeShutdown);
  });

  it("returns only the category name after a successful spawn and keeps the model mapping private", async () => {
    const ctx = makeCtx({ categories: [FAST, SMART], defaultCategory: "Fast" });
    const result = await spawn(ctx, { name: "builder", task: "implement it", category: "Smart" });

    const visibleResult = `${resultText(result)}\n${JSON.stringify(result.details)}`;
    expect(result.details.sessions).toEqual([{ sessionId: "worker-1", name: "builder" }]);
    expect(visibleResult).toContain("Smart");
    expect(visibleResult).not.toContain("anthropic");
    expect(visibleResult).not.toContain("smart-1");
  });

  it("does not expose an extension version marker in spawn result text or details", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    const result = await spawn(ctx, { name: "scout", task: "look around" });

    expect(`${resultText(result)}\n${JSON.stringify(result.details)}`).not.toMatch(/\[ext\s/i);
  });

  it("reports status by category without exposing the concrete model id", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    await spawn(ctx, { name: "scout", task: "look around", category: "Fast" });

    const result = await action("status").execute("status-1", {});
    const visibleResult = `${resultText(result)}\n${JSON.stringify(result.details)}`;
    expect(visibleResult).toContain('category "Fast"');
    expect(visibleResult).not.toContain("anthropic");
    expect(visibleResult).not.toContain("fast-1");
  });

  it("uses the configured default when category is omitted", async () => {
    const ctx = makeCtx({ categories: [FAST, SMART], defaultCategory: "Smart" });
    const result = await spawn(ctx, { name: "scout", task: "look around" });

    expect(result.isError).toBeFalsy();
    expect(calls.find((call) => call.path === "/api/model")?.body).toMatchObject({ id: "smart-1" });
  });

  it("errors without creating a session when the category is unknown", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    const result = await spawn(ctx, { name: "scout", task: "look around", category: "Ghost" });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("Fast"); // menu-on-miss
    expect(calls).toHaveLength(0); // nothing created, nothing dispatched
  });

  it("rejects an explicit category when the category config is empty", async () => {
    const ctx = makeCtx();
    const result = await spawn(ctx, { name: "scout", task: "look around", category: "Ghost" });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(/none configured/i);
    expect(calls).toHaveLength(0);
  });

  it("rejects an explicit category when getSettings is unavailable", async () => {
    const ctx = makeCtx();
    delete (ctx.ui.web as any).getSettings;
    await activate(ctx);

    const result = await spawn(ctx, { name: "scout", task: "look around", category: "Ghost" });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(/settings are unavailable/i);
    expect(calls).toHaveLength(0);
  });

  it("errors without creating a session when no default is configured", async () => {
    const ctx = makeCtx({ categories: [FAST] });
    const result = await spawn(ctx, { name: "scout", task: "look around" });

    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("deletes the unprompted session and dispatches nothing when the model is unavailable", async () => {
    stubFetch({ models: [{ provider: "anthropic", id: "something-else" }] });
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    const result = await spawn(ctx, { name: "scout", task: "look around", category: "Fast" });

    expect(result.isError).toBe(true);
    expect(pathsFor("POST")).toContain("/api/new-chat");
    expect(calls.find((call) => call.path === "/api/sessions/delete")?.body).toMatchObject({ sessionId: "worker-1" });
    expect(pathsFor("POST")).not.toContain("/api/prompt"); // no LLM work happened
    expect(resultText(result)).toMatch(/deleted/i);
    const visibleResult = `${resultText(result)}\n${JSON.stringify(result.details)}`;
    expect(visibleResult).toContain("Fast");
    expect(visibleResult).not.toContain("anthropic");
    expect(visibleResult).not.toContain("fast-1");
    expect(visibleResult).not.toContain("something-else");
  });

  it("reports that a session may remain when cleanup after resolution failure also fails", async () => {
    stubFetch({ models: [], deleteFails: true });
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    const result = await spawn(ctx, { name: "scout", task: "look around", category: "Fast" });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(/may remain/i);
    expect(resultText(result)).toMatch(/please remove it/i);
    expect(resultText(result)).not.toMatch(/no orphan/i);
    // Failed tools expose the cleanup warning through the thrown error text.
  });

  it("adds the parent's region prefix to an unprefixed configured model", async () => {
    stubFetch({ models: [{ provider: "amazon-bedrock", id: "us.anthropic.claude-x-v1:0" }], parentModelId: "us.anthropic.other-v1:0" });
    const category = { name: "Bedrock", model: "amazon-bedrock:anthropic.claude-x-v1:0", description: "Region-prefixed profile." };
    const ctx = makeCtx({ categories: [category], defaultCategory: "Bedrock", parentModelId: "us.anthropic.other-v1:0" });

    const result = await spawn(ctx, { name: "scout", task: "look around", category: "Bedrock" });

    expect(result.isError).toBeFalsy();
    expect(calls.find((call) => call.path === "/api/model")?.body).toMatchObject({ id: "us.anthropic.claude-x-v1:0" });
    expect(resultText(result)).toMatch(/substituted/i);
  });

  it("fails closed rather than replacing an explicit configured region", async () => {
    stubFetch({ models: [{ provider: "amazon-bedrock", id: "us.anthropic.claude-x-v1:0" }], parentModelId: "us.anthropic.other-v1:0" });
    const category = { name: "EU", model: "amazon-bedrock:eu.anthropic.claude-x-v1:0", description: "EU residency." };
    const ctx = makeCtx({ categories: [category], defaultCategory: "EU" });

    const result = await spawn(ctx, { name: "scout", task: "look around", category: "EU" });

    expect(result.isError).toBe(true);
    expect(pathsFor("POST")).not.toContain("/api/model");
    expect(pathsFor("POST")).not.toContain("/api/prompt");
    expect(pathsFor("POST")).toContain("/api/sessions/delete");
  });

  it("leaves the worker on the session default when no categories are configured", async () => {
    const ctx = makeCtx();
    const result = await spawn(ctx, { name: "scout", task: "look around" });

    expect(result.isError).toBeFalsy();
    expect(pathsFor("POST")).toContain("/api/new-chat");
    expect(pathsFor("POST")).not.toContain("/api/model"); // virtual default: never pins a model
    expect(pathsFor("POST")).toContain("/api/prompt");
  });

  it("records the parent as the spawned session's origin", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    await spawn(ctx, { name: "scout", task: "look around" });

    expect(calls.find((call) => call.path === "/api/new-chat")?.body).toMatchObject({
      cwd: "/repo",
      origin: { sessionId: "parent-1", kind: "spawn" },
    });
  });

  it("passes an explicit cwd through to the worker", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    await spawn(ctx, { name: "scout", task: "look around", cwd: "/other/tree" });

    expect(calls.find((call) => call.path === "/api/new-chat")?.body).toMatchObject({ cwd: "/other/tree" });
  });

  it("sends the worker a self-contained task carrying the worker marker", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    await spawn(ctx, { name: "scout", task: "inspect the drawer", category: "Fast" });

    const prompt = String(calls.find((call) => call.path === "/api/prompt")?.body?.message || "");
    expect(prompt).toContain("[pi-web orchestrated worker]");
    expect(prompt).toContain("inspect the drawer");
    expect(prompt).toContain("parent-1");
  });

  it("refuses to spawn from a worker session (depth cap)", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast", worker: true });
    const result = await spawn(ctx, { name: "sub", task: "nested work" });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(/depth cap/i);
    expect(calls).toHaveLength(0);
  });

  it("surfaces a creation failure without dispatching work", async () => {
    stubFetch({ newChatFails: true });
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    const result = await spawn(ctx, { name: "scout", task: "look around" });

    expect(result.isError).toBe(true);
    expect(pathsFor("POST")).not.toContain("/api/prompt");
  });

  it("deletes the worker and leaves it untracked when task dispatch fails", async () => {
    stubFetch({ promptFails: true });
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    const result = await spawn(ctx, { name: "scout", task: "look around", category: "Fast" });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(/failed to confirm task admission/i);
    expect(calls.filter((call) => call.path === "/api/prompt")).toHaveLength(1);
    expect(calls.find((call) => call.path === "/api/sessions/delete")?.body).toEqual({ sessionId: "worker-1" });
    const status = await action("status").execute("status-1", {});
    expect(resultText(status)).toMatch(/no tracked workers/i);
  });

  it("caps the number of concurrently tracked workers", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    for (let i = 0; i < 4; i += 1) {
      const result = await spawn(ctx, { name: `worker-${i}`, task: "work" });
      expect(result.isError).toBeFalsy();
    }
    const overflow = await spawn(ctx, { name: "worker-5", task: "work" });
    expect(overflow.isError).toBe(true);
    expect(resultText(overflow)).toMatch(/cap/i);
  });

  it("reserves spawn slots before awaits so concurrent calls cannot exceed the cap", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    await activate(ctx);
    const results = await Promise.all(Array.from({ length: 6 }, (_, index) =>
      spawn(ctx, { name: `worker-${index}`, task: "work" }),
    ));

    expect(results.filter((result) => !result.isError)).toHaveLength(4);
    expect(results.filter((result) => result.isError)).toHaveLength(2);
    expect(calls.filter((call) => call.path === "/api/new-chat")).toHaveLength(4);
  });

  it("does not charge prompt watches against the spawn cap", async () => {
    const ctx = makeCtx({ categories: [FAST], defaultCategory: "Fast" });
    await activate(ctx);
    for (let i = 0; i < 4; i += 1) {
      await action("prompt").execute("prompt", { id: `existing-${i}`, message: "continue" });
    }

    const result = await spawn(ctx, { name: "new worker", task: "work" });

    expect(result.isError).toBeFalsy();
    expect(pathsFor("POST")).toContain("/api/new-chat");
  });
});

function finalReply(id = "worker-1", text = "Verified: all checks pass") {
  workerMessages.get(id)!.push({ role: "assistant", text, entryId: `final-${workerMessages.get(id)!.length}` });
}
function journal() { const path = join(stateDir, "parent-1.json"); return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { version: 1, watches: [], pending: [] }; }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
async function restart(ctx: any) {
  handlers.get("session_shutdown")?.({}, ctx);
  const pi = makeExtension();
  await activate(ctx);
  await vi.advanceTimersByTimeAsync(0);
  return pi;
}

describe("issue 190 durable delivery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(vi, "advanceTimersByTimeAsync").mockImplementation(async ms => {
      saveQueued();
      return originalAdvance(ms);
    });
  });

  it("does not acknowledge VOID SDK sends; closes only on exact saved-file receipt", async () => {
    const pi = makeExtension();
    const ctx = makeCtx();
    await spawn(ctx, { name: "work", task: "task" });
    finalReply();
    completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    expect(pi.sendMessage).toHaveBeenCalledOnce();
    expect(journal().pending).toHaveLength(1);
    expect(journal().watches).toHaveLength(1);
    const first = journal().pending[0];
    await vi.advanceTimersByTimeAsync(2500);
    const submissions = calls.filter((c) => c.path === "pi.sendMessage");
    expect(submissions).toHaveLength(1); // Polling verifies, never resubmits in-process.
    expect(saved.size).toBe(0);
    completionPending = false;
    await vi.advanceTimersByTimeAsync(2500);
    expect([...saved.keys()]).toEqual([first.deliveryId]);
    expect(journal().watches).toHaveLength(0);
    expect(journal().pending).toHaveLength(0);
  });

  it("recovers busy-parent pending delivery across restart before any parent assistant", async () => {
    const ctx = makeCtx();
    await spawn(ctx, { name: "work", task: "task" });
    finalReply(); completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    const before = journal().pending[0];
    expect(branch.some((e) => e.message?.role === "assistant")).toBe(false);
    const pi = await restart(ctx);
    expect(journal().pending[0]).toEqual(before);
    completionPending = false;
    await vi.advanceTimersByTimeAsync(2500);
    expect(saved.size).toBe(1);
    expect(saved.has(before.deliveryId)).toBe(true);
    expect(pi.sendMessage).not.toHaveBeenCalled();
  });

  it.each(["read unavailable", "session identity uncertain"])("isolates persisted saved-read failures (%s) from other deliveries and worker observation", async reason => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = makeCtx();
    completionPending = true;
    await spawn(ctx, { name: "blocked", task: "old task" }); finalReply();
    await vi.advanceTimersByTimeAsync(7500);
    const blocked = journal().pending[0];
    await spawn(ctx, { name: "other pending", task: "task" }); finalReply("worker-2");
    await vi.advanceTimersByTimeAsync(7500);
    const other = journal().pending[1];
    expect(other).toBeDefined();
    await action("prompt").execute("renew", { id: "worker-1", message: "new task" });
    const renewed = journal().watches.find((w: any) => w.id === "worker-1").watchId;
    await spawn(ctx, { name: "new completion", task: "task" }); finalReply("worker-3", "NEW COMPLETION");
    await spawn(ctx, { name: "lost worker", task: "task" });
    const fetch = globalThis.fetch;
    let failing = true;
    const read = SavedReceiptReader.prototype.read;
    vi.spyOn(SavedReceiptReader.prototype, "read").mockImplementation(function(this: SavedReceiptReader, parent, input) {
      if (input.deliveryId === blocked.deliveryId && failing) return Promise.reject(new Error(reason + "x".repeat(2000)));
      return read.call(this, parent, input);
    });
    const blockedQueue = queuedMessages.filter(m => m.details.deliveryId === blocked.deliveryId);
    queuedMessages = queuedMessages.filter(m => m.details.deliveryId !== blocked.deliveryId);
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url) === "/api/state?sessionId=worker-1") {
        return { ok: true, status: 200, json: async () => ({ runtime: { isRunning: true } }) };
      }
      if (String(url) === "/api/state?sessionId=worker-4") {
        return { ok: false, status: 404, json: async () => ({ ok: false, error: "session not found" }) };
      }
      return fetch(url, init);
    }) as any;
    completionPending = false;
    await restart(ctx);
    await vi.advanceTimersByTimeAsync(15000);
    expect(saved.has(other.deliveryId)).toBe(true);
    expect([...saved.values()].some((body) => body.message.content.includes("NEW COMPLETION"))).toBe(true);
    expect([...saved.values()].some((body) => body.message.content.includes('Lost track of worker "lost worker"'))).toBe(true);
    expect(journal().pending).toEqual([blocked]);
    expect(journal().watches.map((w: any) => w.watchId)).toEqual([renewed]);
    expect(calls.filter(c => c.path === "pi.sendMessage" && c.body.deliveryId === blocked.deliveryId)).toHaveLength(0); // reload cannot retry
    const deliveryErrors = errors.mock.calls.filter(([message]) => String(message).includes("completion delivery failed"));
    expect(deliveryErrors.length).toBeGreaterThan(0);
    for (const args of deliveryErrors) expect(args.join(" ").length).toBeLessThan(700);
    failing = false;
    queuedMessages.push(...blockedQueue);
    await vi.advanceTimersByTimeAsync(2500);
    expect(saved.has(blocked.deliveryId)).toBe(true);
    expect(journal().pending).toEqual([]);
    expect(journal().watches.map((w: any) => w.watchId)).toEqual([renewed]);
  });

  it("does not classify saved-receipt journal failures as delivery failures", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = makeCtx();
    await spawn(ctx, { name: "work", task: "task" }); finalReply();
    completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    const read = SavedReceiptReader.prototype.read;
    vi.spyOn(SavedReceiptReader.prototype, "read").mockImplementation(async function(this: SavedReceiptReader, parent, input) {
      const receipt = await read.call(this, parent, input);
      if (receipt.state === "saved") {
        const invalid = join(stateDir, "not-a-directory"); writeFileSync(invalid, "file");
        vi.stubEnv("PI_WEB_ORCHESTRATOR_STATE_DIR", invalid);
      }
      return receipt;
    });
    completionPending = false;
    await vi.advanceTimersByTimeAsync(2500);
    expect(saved.size).toBe(1);
    expect(errors).toHaveBeenCalledWith("[session-orchestrator] durable completion retry pending", expect.any(Error));
    expect(errors.mock.calls.some(([message]) => String(message).includes("completion delivery failed"))).toBe(false);
  });

  it("continues other deliveries and lost-worker observation after an attempted send throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = makeCtx(); await spawn(ctx, { name: "blocked send", task: "task" }); finalReply();
    sendFailure = () => { throw new Error("ambiguous send failure"); };
    await vi.advanceTimersByTimeAsync(7500);
    const blocked = journal().pending[0];
    sendFailure = undefined;
    await spawn(ctx, { name: "healthy", task: "task" }); finalReply("worker-2", "HEALTHY RESULT");
    await action("prompt").execute("lost", { id: "lost-session", message: "task" });
    const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => String(url) === "/api/state?sessionId=lost-session"
      ? { ok: false, status: 404, json: async () => ({ ok: false, error: "not found" }) }
      : fetch(url, init)) as any;
    await vi.advanceTimersByTimeAsync(10000);
    expect(journal().pending).toEqual([blocked]);
    expect([...saved.values()].some(body => body.message.content.includes("HEALTHY RESULT"))).toBe(true);
    expect([...saved.values()].some(body => body.message.content.includes("Lost track of worker"))).toBe(true);
    expect(calls.filter(c => c.path === "pi.sendMessage" && c.body.deliveryId === blocked.deliveryId)).toHaveLength(1);
  });

  it("shares reload and timer completion claims", async () => {
    const ctx = makeCtx();
    await spawn(ctx, { name: "work", task: "task" }); finalReply();
    await restart(ctx);
    const held = deferred<any>();
    const fetch = globalThis.fetch;
    let heldOnce = false;
    globalThis.fetch = (async (url: any, init: any) => {
      if (transcriptRoute(url) && !heldOnce) { heldOnce = true; return held.promise; }
      return fetch(url, init);
    }) as any;
    await vi.advanceTimersByTimeAsync(2500);
    await vi.advanceTimersByTimeAsync(10000);
    expect(saved.size).toBe(0);
    held.resolve({ ok: true, json: async () => ({ messages: workerMessages.get("worker-1") }) });
    await vi.advanceTimersByTimeAsync(7500);
    expect(saved.size).toBe(1);
  });

  it("renews generation while an older transcript fetch is inflight", async () => {
    const ctx = makeCtx();
    await spawn(ctx, { name: "work", task: "task" }); finalReply("worker-1", "OLD RESULT");
    await vi.advanceTimersByTimeAsync(5000);
    const oldId = journal().watches[0].watchId;
    const oldMessages = workerMessages.get("worker-1");
    const held = deferred<any>(); const fetch = globalThis.fetch;
    let hold = true;
    globalThis.fetch = (async (url: any, init: any) => transcriptRoute(url) && hold ? held.promise : fetch(url, init)) as any;
    await vi.advanceTimersByTimeAsync(2500);
    await action("prompt").execute("follow", { id: "worker-1", message: "new task" });
    const newId = journal().watches[0].watchId;
    expect(newId).not.toBe(oldId);
    hold = false;
    held.resolve({ ok: true, json: async () => ({ messages: oldMessages }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(saved.size).toBe(0);
    expect(journal().watches[0].watchId).toBe(newId);
    finalReply("worker-1", "NEW RESULT");
    await vi.advanceTimersByTimeAsync(7500);
    expect([...saved.values()][0].message.content).toContain("NEW RESULT");
    expect([...saved.values()][0].message.content).not.toContain("OLD RESULT");
  });

  it("keeps a new watch when an old frozen completion is saved after reprompt", async () => {
    const ctx = makeCtx();
    await spawn(ctx, { name: "work", task: "task" }); finalReply(); completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    const old = journal().pending[0];
    await action("prompt").execute("follow", { id: "worker-1", message: "new task" });
    const renewed = journal().watches[0].watchId;
    await restart(ctx);
    expect(journal().pending[0]).toEqual(old);
    completionPending = false;
    await vi.advanceTimersByTimeAsync(2500);
    expect(journal().watches[0].watchId).toBe(renewed);
  });

  it("rejects admission without replacing an existing task watch", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" });
    const old = journal().watches[0];
    stubFetch({ promptFails: true });
    await expect(action("prompt").execute("follow", { id: "worker-1", message: "rejected" })).rejects.toThrow(/prompt failed/);
    expect(journal().watches[0]).toEqual(old);
    expect(journal().pending).toHaveLength(0);
  });

  it.each([1, null, undefined])("retains the previous watch before interrupt redirect when SDK user queue count is %s", async pendingMessageCount => {
    const ctx = makeCtx(); await spawn(ctx, { name: "existing", task: "old task" });
    const before = journal(); calls.length = 0;
    const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => String(url) === "/api/abort"
      ? { ok: true, json: async () => ({ ok: true, idle: true, pendingMessageCount }) } : fetch(url, init)) as any;
    const result = await action("prompt").execute("redirect", { id: "worker-1", message: "replacement", interrupt: true });
    expect(result.isError).not.toBe(true);
    expect(result.details).toMatchObject({ dispatched: false, watchRetained: true });
    expect(resultText(result)).toContain("ordinary user prompt can consume queued input");
    expect(journal()).toEqual(before);
    expect(calls.some(c => c.path === "/api/prompt")).toBe(false);
  });

  it.each(["spawn", "prompt"])("returns non-error for deferred %s admission; waits for actual marker without automatic resend", async kind => {
    const ctx = makeCtx(); await activate(ctx);
    let attempts = 0; let dispatched: any;
    const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url) !== "/api/prompt") return fetch(url, init);
      attempts++; dispatched = JSON.parse(init.body);
      // SDK agent_settled may return before consuming the deferred prompt.
      workerMessages.set(dispatched.sessionId, [{ role: "assistant", text: "OLD RESULT", entryId: "old" }]);
      return { ok: true, status: 202, json: async () => ({ ok: true, admission: "unknown" }) };
    }) as any;
    const result = kind === "spawn" ? await spawn(ctx, { name: "deferred", task: "same task" })
      : await action("prompt").execute("deferred", { id: "worker-1", message: "same task" });
    expect(result.isError).not.toBe(true);
    expect(result.details).toMatchObject({ admission: "unknown", admissionPending: true, doNotResend: true });
    expect(resultText(result)).toContain("DO NOT RESEND");
    expect(journal().watches[0].admissionPending).toBe(true);
    await vi.advanceTimersByTimeAsync(15000);
    expect(saved.size).toBe(0);
    expect(journal().watches[0].admissionPending).toBe(true);
    workerMessages.get(dispatched.sessionId)!.push({ role: "user", text: dispatched.message, entryId: "actual-deferred-task" });
    finalReply(dispatched.sessionId, "NEW RESULT");
    await vi.advanceTimersByTimeAsync(2500);
    expect(journal().watches[0].admissionPending).toBe(false);
    await vi.advanceTimersByTimeAsync(7500);
    expect([...saved.values()][0].message.content).toContain("NEW RESULT");
    expect([...saved.values()][0].message.content).not.toContain("OLD RESULT");
    expect(attempts).toBe(1);
    expect(calls.some(c => c.path === "/api/sessions/delete")).toBe(false);
  });

  it.each(["spawn", "prompt"])("retains %s dispatch intent on malformed receipts and post-dispatch failure", async kind => {
    const ctx = makeCtx(); await activate(ctx);
    let attempts = 0; const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url) !== "/api/prompt") return fetch(url, init);
      attempts++;
      if (kind === "prompt") throw new Error("connection lost after possible enqueue");
      return { ok: true, json: async () => ({ ok: true, admission: "invalid", accepted: true }) };
    }) as any;
    const result = kind === "spawn" ? await spawn(ctx, { name: "uncertain", task: "same task" })
      : await action("prompt").execute("uncertain", { id: "worker-1", message: "same task" });
    expect(result.isError).not.toBe(true);
    expect(result.details).toMatchObject({ admissionPending: true, doNotResend: true });
    expect(journal().watches[0].admissionPending).toBe(true);
    await vi.advanceTimersByTimeAsync(15000);
    expect(attempts).toBe(1);
  });

  it.each([
    { status: 202, receipt: { ok: true, admission: "unknown", accepted: false } },
    { status: 200, receipt: { ok: true } },
    { status: 200, receipt: { ok: true, accepted: true } },
    { status: 503, receipt: { ok: false, error: "uncertain after dispatch" } },
  ])("never restores a previous task watch for uncertain follow-up receipt %j", async ({ status, receipt }) => {
    const ctx = makeCtx(); await spawn(ctx, { name: "existing", task: "old task" });
    const old = journal().watches[0]; const fetch = globalThis.fetch;
    let attempts = 0;
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url) !== "/api/prompt") return fetch(url, init);
      attempts++;
      return { ok: status < 400, status, json: async () => receipt };
    }) as any;
    const result = await action("prompt").execute("follow", { id: "worker-1", message: "new task" });
    expect(result.isError).not.toBe(true);
    expect(resultText(result)).toContain("DO NOT RESEND");
    expect(journal().watches[0]).toMatchObject({ admissionPending: true });
    expect(journal().watches[0].watchId).not.toBe(old.watchId);
    await vi.advanceTimersByTimeAsync(7500);
    expect(attempts).toBe(1);
  });

  it("waits for a slow abort before redirecting, not a 500ms sleep", async () => {
    const ctx = makeCtx(); await activate(ctx);
    const held = deferred<any>(); const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => String(url) === "/api/abort" ? held.promise : fetch(url, init)) as any;
    const redirect = action("prompt").execute("redirect", { id: "worker-1", message: "correct", interrupt: true });
    await vi.advanceTimersByTimeAsync(10000);
    expect(calls.some((c) => c.path === "/api/prompt")).toBe(false);
    held.resolve({ ok: true, json: async () => ({ ok: true, idle: true, pendingMessageCount: 0 }) });
    await redirect;
    expect(calls.find((c) => c.path === "/api/prompt")?.body.waitFor).toBe("admission");
  });

  it("never treats a queued task's previous reply as the new result", async () => {
    const ctx = makeCtx(); await activate(ctx);
    const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => {
      const response = await fetch(url, init);
      if (String(url) === "/api/prompt") workerMessages.set("worker-1", [{ role: "assistant", text: "OLD RESULT", entryId: "old" }]);
      return response;
    }) as any;
    await action("prompt").execute("follow", { id: "worker-1", message: "queued task" });
    await vi.advanceTimersByTimeAsync(20000);
    expect(saved.size).toBe(0);
    const dispatchId = journal().watches[0].dispatchId;
    workerMessages.get("worker-1")!.push({ role: "user", text: `[pi-web-dispatch:${dispatchId}]`, entryId: "actual-task" });
    finalReply("worker-1", "NEW RESULT");
    await vi.advanceTimersByTimeAsync(7500);
    expect([...saved.values()][0].message.content).toContain("NEW RESULT");
  });

  it("requires stable idle transcript, including after reload", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" });
    for (let i = 0; i < 5; i++) { finalReply("worker-1", `progress ${i}`); await vi.advanceTimersByTimeAsync(2500); }
    expect(saved.size).toBe(0);
    await restart(ctx);
    expect(saved.size).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(saved.size).toBe(1);
  });

  it("fails closed before task dispatch when its durable intent cannot be written", async () => {
    const ctx = makeCtx(); await activate(ctx);
    const invalid = join(stateDir, "not-a-directory"); writeFileSync(invalid, "file");
    vi.stubEnv("PI_WEB_ORCHESTRATOR_STATE_DIR", invalid);
    const result = await spawn(ctx, { name: "unpersistable", task: "task" });
    expect(resultText(result)).toContain("no task was sent");
    expect(calls.some((c) => c.path === "/api/prompt")).toBe(false);
    expect(calls.some((c) => c.path === "/api/sessions/delete")).toBe(true);
  });

  it("restores the old watch if follow-up intent persistence fails before send", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" });
    const old = journal().watches[0];
    const invalid = join(stateDir, "not-a-directory"); writeFileSync(invalid, "file");
    vi.stubEnv("PI_WEB_ORCHESTRATOR_STATE_DIR", invalid);
    const prompts = calls.filter((c) => c.path === "/api/prompt").length;
    await expect(action("prompt").execute("follow", { id: "worker-1", message: "not sent" })).rejects.toThrow();
    vi.stubEnv("PI_WEB_ORCHESTRATOR_STATE_DIR", stateDir);
    expect(journal().watches[0]).toEqual(old);
    expect(calls.filter((c) => c.path === "/api/prompt")).toHaveLength(prompts);
  });

  it("fails closed on journal write failure before completion submission", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" }); finalReply();
    const invalid = join(stateDir, "not-a-directory"); writeFileSync(invalid, "file");
    vi.stubEnv("PI_WEB_ORCHESTRATOR_STATE_DIR", invalid);
    await vi.advanceTimersByTimeAsync(7500);
    expect(saved.size).toBe(0);
    expect(calls.some((c) => c.path === "pi.sendMessage")).toBe(false);
    expect(readdirSync(stateDir).some((f) => f.endsWith(".tmp"))).toBe(false);
  });

  it.each(["spawn", "prompt"])("journals %s intent before ambiguous admission and recovers its marker after reload", async (kind) => {
    const ctx = makeCtx(); await activate(ctx);
    const held = deferred<any>(); const fetch = globalThis.fetch;
    let dispatched: any;
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url) === "/api/prompt") {
        dispatched = JSON.parse(init.body);
        workerMessages.set(dispatched.sessionId, [{ role: "user", text: dispatched.message, entryId: "actual-prompt" }, { role: "assistant", text: "NEW RESULT", entryId: "actual-final" }]);
        return held.promise;
      }
      return fetch(url, init);
    }) as any;
    const operation = kind === "spawn" ? spawn(ctx, { name: "ambiguous", task: "task" }) : action("prompt").execute("follow", { id: "worker-1", message: "task" });
    const settled = Promise.resolve(operation).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(journal().watches[0]).toMatchObject({ dispatchId: dispatched.message.match(/^\[pi-web-dispatch:([^\]]+)\]/)[1], admissionPending: true });
    await restart(ctx);
    held.resolve({ ok: true, json: async () => ({ admission: "confirmed" }) });
    await settled;
    await vi.advanceTimersByTimeAsync(5000);
    expect(saved.size).toBe(1);
    expect([...saved.values()][0].message.content).toContain("NEW RESULT");
  });

  it.each([408, 500, 502, 503, 504])("preserves ambiguous HTTP %s admission without cleanup or retransmission", async (status) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubFetch({ promptFails: true, promptFailureStatus: status });
    const ctx = makeCtx();
    const result = await spawn(ctx, { name: "ambiguous", task: "task" });
    expect(resultText(result)).toContain("DO NOT RESEND");
    expect(result.isError).not.toBe(true);
    const intent = journal().watches[0];
    expect(intent.admissionPending).toBe(true);
    expect(calls.some((c) => c.path === "/api/sessions/delete")).toBe(false);
    await restart(ctx);
    await vi.advanceTimersByTimeAsync(10000);
    expect(journal().watches[0].watchId).toBe(intent.watchId);
    expect(calls.some((c) => c.path === "/api/prompt")).toBe(false);
    expect(saved.size).toBe(0);
  });

  it("retains ambiguous admission on timeout without resending or deleting the worker", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = makeCtx(); await activate(ctx);
    const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => { if (String(url) === "/api/prompt") throw new Error("admission timeout"); return fetch(url, init); }) as any;
    const result = await spawn(ctx, { name: "ambiguous", task: "task" });
    expect(resultText(result)).toContain("DO NOT RESEND");
    expect(result.isError).not.toBe(true);
    expect(journal().watches[0].admissionPending).toBe(true);
    expect(calls.some((c) => c.path === "/api/sessions/delete")).toBe(false);
    await restart(ctx);
    await vi.advanceTimersByTimeAsync(15000);
    expect(saved.size).toBe(0);
    expect(journal().watches).toHaveLength(1);
  });

  it("serializes abort with follow-up and fences a stale abort across reload", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" });
    const held = deferred<any>(); const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => String(url) === "/api/abort" ? held.promise : fetch(url, init)) as any;
    const abort = action("abort").execute("abort", { id: "worker-1" });
    const rejected = expect(abort).rejects.toThrow(/replaced/);
    await vi.advanceTimersByTimeAsync(0);
    await restart(ctx);
    await action("prompt").execute("follow", { id: "worker-1", message: "new assignment" });
    const renewed = journal();
    held.resolve({ ok: true, json: async () => ({ idle: true, pendingMessageCount: 0 }) });
    await rejected;
    expect(journal()).toEqual(renewed);
  });

  it("queues follow-up behind slow abort in the same runtime", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" });
    const held = deferred<any>(); const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => String(url) === "/api/abort" ? held.promise : fetch(url, init)) as any;
    const before = calls.filter((c) => c.path === "/api/prompt").length;
    const abort = action("abort").execute("abort", { id: "worker-1" });
    const follow = action("prompt").execute("follow", { id: "worker-1", message: "new assignment" });
    await vi.advanceTimersByTimeAsync(10000);
    expect(calls.filter((c) => c.path === "/api/prompt")).toHaveLength(before);
    held.resolve({ ok: true, json: async () => ({ idle: true, pendingMessageCount: 0 }) });
    await Promise.all([abort, follow]);
    expect(journal().watches).toHaveLength(1);
  });

  it.each(["", " \t\n", null, undefined])("rejects blank/nonstring input %j before interrupt or intent", async (message) => {
    const ctx = makeCtx(); await spawn(ctx, { name: "existing", task: "old task" });
    const before = readFileSync(join(stateDir, "parent-1.json"), "utf8");
    calls.length = 0;
    await expect(action("prompt").execute("command", { id: "worker-1", message, interrupt: true })).rejects.toThrow(/nonblank/);
    expect(calls).toEqual([]);
    expect(readFileSync(join(stateDir, "parent-1.json"), "utf8")).toBe(before);
    expect((await spawn(ctx, { name: "blank", task: message })).isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it.each(["plain text", "/src/foo.ts fails, fix it", "/unknown literal task", "/skill:unknown literal task", "/help explain this", "  /template literal text", "/my-ext-command\targs", "/skill:foo\targs", "/my-ext-command foo", "/template args", "/template\targs", "/skill:foo", "literal task\n", "  literal task \t "])("dispatches literal %j after extension prefix with exact payload", async (message) => {
    const ctx = makeCtx(); await spawn(ctx, { name: "existing", task: "old task" });
    calls.length = 0;
    await action("prompt").execute("literal", { id: "worker-1", message, interrupt: true });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/abort", "POST /api/prompt",
    ]);
    const body = calls[1].body;
    expect(body).toMatchObject({ sessionId: "worker-1", mode: "steer", waitFor: "admission" });
    expect(body.presentation).toEqual({ label: "Session prompt", body: message.trimEnd() });
    expect(body.message.trim()).toContain(body.presentation.body);
    expect(body).not.toHaveProperty("dispatchId");
    expect(body.message).toBe(`[pi-web-dispatch:${journal().watches[0].dispatchId}]\n\n${message}`);
    expect(workerMessages.get("worker-1")![0].text).toBe(body.message);
    expect(journal().watches[0].admissionPending).toBe(false);
  });

  it.each([100_000, 100_001])("keeps non-first prompt payload and admission unchanged at %s characters", async length => {
    await spawn(makeCtx(), { name: "existing", task: "old task" });
    calls.length = 0;
    const message = "x".repeat(length);
    await tools.get("sessions_prompt").execute("follow-up", { id: "worker-1", message });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual(["POST /api/prompt"]);
    const body = calls[0].body;
    expect(body).toMatchObject({ sessionId: "worker-1", mode: "steer", waitFor: "admission" });
    expect(body.message).toBe(`[pi-web-dispatch:${journal().watches[0].dispatchId}]\n\n${message}`);
    if (length <= 100_000) expect(body.presentation).toEqual({ label: "Session prompt", body: message });
    else expect(body).not.toHaveProperty("presentation");
    expect(journal().watches[0].admissionPending).toBe(false);
  });

  it.each([400, 409, 422, 403])("preserves prior watch on definitive admission rejection %s", async status => {
    const ctx = makeCtx(); await spawn(ctx, { name: "existing", task: "old task" });
    const before = readFileSync(join(stateDir, "parent-1.json"), "utf8");
    stubFetch({ promptFails: true, promptFailureStatus: status }); calls.length = 0;
    await expect(action("prompt").execute("literal", { id: "worker-1", message: "/template literal", interrupt: true })).rejects.toThrow();
    expect(calls.map(c => c.path)).toEqual(["/api/abort", "/api/prompt"]);
    expect(readFileSync(join(stateDir, "parent-1.json"), "utf8")).toBe(before);
  });

  it.each([true, false])("never asks core to parse tracked SDK command text (interrupt=%s)", async interrupt => {
    const ctx = makeCtx(); await spawn(ctx, { name: "existing", task: "old task" }); calls.length = 0;
    await action("prompt").execute("literal", { id: "worker-1", message: "/skill:foo", interrupt });
    expect(calls.map(c => c.path)).toEqual(interrupt ? ["/api/abort", "/api/prompt"] : ["/api/prompt"]);
    expect(calls.at(-1)!.body.message).toMatch(/^\[pi-web-dispatch:[^\]]+\]\n\n\/skill:foo$/);
  });

  it("cannot dispatch after a stale abort returns following runtime replacement", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "existing", task: "old task" });
    const held = deferred<any>(); const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => String(url) === "/api/abort" ? held.promise : fetch(url, init)) as any;
    calls.length = 0;
    const pending = action("prompt").execute("stale-validation", { id: "worker-1", message: "new task", interrupt: true });
    const rejected = expect(pending).rejects.toThrow(/replaced/);
    await vi.advanceTimersByTimeAsync(0);
    await restart(ctx);
    const before = readFileSync(join(stateDir, "parent-1.json"), "utf8");
    calls.length = 0;
    held.resolve({ ok: true, json: async () => ({ ok: true, idle: true, pendingMessageCount: 0 }) });
    await rejected;
    expect(calls).toEqual([]);
    expect(readFileSync(join(stateDir, "parent-1.json"), "utf8")).toBe(before);
  });

  it("restores the old watch on definitive send rejection after successful validation", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "existing", task: "old task" });
    const before = readFileSync(join(stateDir, "parent-1.json"), "utf8");
    stubFetch({ promptFails: true, promptFailureStatus: 400 }); calls.length = 0;
    await expect(action("prompt").execute("stale", { id: "worker-1", message: "/new-command args" })).rejects.toThrow(/400/);
    expect(calls.map((call) => call.path)).toEqual(["/api/prompt"]);
    expect(readFileSync(join(stateDir, "parent-1.json"), "utf8")).toBe(before);
  });

  it("delivers an immutable pending batch on the active branch after navigation", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" }); finalReply(); completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    const original = journal().pending[0];
    branch = [];
    completionPending = false;
    await vi.advanceTimersByTimeAsync(2500);
    expect(saved.size).toBe(1);
    expect([...saved.values()][0]).toEqual({ sessionId: "parent-1", deliveryId: original.deliveryId, message: original.message });
    expect(journal().pending).toHaveLength(0);
    expect(branch.some((entry: any) => entry.customType === "orchestrator-dispatch-anchor")).toBe(false);
  });

  it("recovers pending obligations on another branch without returning to the original", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" }); finalReply(); completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    branch = []; await restart(ctx);
    completionPending = false;
    await vi.advanceTimersByTimeAsync(2500);
    expect(saved.size).toBe(1);
    expect(journal().watches).toHaveLength(0);
    expect(journal().pending).toHaveLength(0);
  });

  it("retains pending recovery records across navigation without quarantine warnings", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" }); finalReply(); completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    const original = journal();
    branch = []; // SessionManager never flushed this exceptional manually invoked parent.
    await restart(ctx);
    expect(journal().watches.map((w: any) => w.watchId)).toEqual(original.watches.map((w: any) => w.watchId));
    expect(journal().pending).toEqual(original.pending);
    const status = await action("status").execute("status", {});
    expect(resultText(status)).not.toMatch(/Recovery warning|quarantined/);
    completionPending = false;
    await vi.advanceTimersByTimeAsync(10000);
    expect(saved.size).toBe(1);
  });

  it("reports legacy task attribution as unavailable rather than using old prose", async () => {
    const ctx = makeCtx();
    branch.push({ type: "custom", id: "legacy", customType: "orchestrator-watch", data: { childId: "legacy-worker", name: "legacy", spawned: false } });
    workerMessages.set("legacy-worker", [{ role: "assistant", text: "OLD RESULT" }]);
    await activate(ctx);
    await vi.advanceTimersByTimeAsync(5000);
    const report = [...saved.values()][0].message.content;
    expect(report).toContain("Task attribution unavailable");
    expect(report).not.toContain("OLD RESULT");
    expect(report).not.toContain("finished");
    expect(journal().watches).toHaveLength(0);
    expect(ctx.ui.web.reportSettlementDependencies).toHaveBeenLastCalledWith({ sessionIds: [] });
  });

  it("bounds stable idle missing-marker attribution rather than waiting silently forever", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" });
    workerMessages.set("worker-1", [{ role: "assistant", text: "unattributed terminal", entryId: "old" }]);
    await vi.advanceTimersByTimeAsync(20000);
    expect(saved.size).toBe(0);
    expect(journal().watches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(saved.size).toBe(1);
    const report = [...saved.values()][0].message.content;
    expect(report).toContain("Task attribution unavailable");
    expect(report).not.toContain("unattributed terminal");
    expect(journal().watches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10000);
    expect(saved.size).toBe(1);
  });

  it("reads the legitimate final from attribution history after context compaction", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "long worker", task: "long task" });
    finalReply("worker-1", "LEGITIMATE COMPACTED TASK RESULT");
    historyMessages.set("worker-1", [...workerMessages.get("worker-1")!]);
    workerMessages.set("worker-1", [{ role: "compactionSummary", text: "marker omitted" }, { role: "assistant", text: "unrelated projected reply" }]);
    await vi.advanceTimersByTimeAsync(7500);
    expect(saved.size).toBe(1);
    expect([...saved.values()][0].message.content).toContain("LEGITIMATE COMPACTED TASK RESULT");
    expect([...saved.values()][0].message.content).not.toContain("unrelated projected reply");
    expect(calls.some((c) => c.path.startsWith("/api/messages?") && c.path.includes("scope=branch"))).toBe(true);
  });

  it("keeps healthy status output and retains immutable pending ownership on re-dispatch", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = makeCtx(); await spawn(ctx, { name: "old", task: "task" }); finalReply(); completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    branch = []; await restart(ctx);
    const status = resultText(await action("status").execute("status", { ids: ["healthy-worker"] }));
    expect(status).toContain("healthy-worker");
    expect(status).not.toContain("Recovery warning");
    await action("prompt").execute("follow", { id: "worker-1", message: "replacement" });
    expect(journal().watches).toHaveLength(1); // Only the current assignment is watched.
    expect(journal().pending).toHaveLength(1); // Its predecessor is owned independently by this immutable batch.
    const updated = resultText(await action("status").execute("status", { ids: ["healthy-worker"] }));
    expect(updated).toContain("healthy-worker");
    expect(updated).not.toContain("Recovery warning");
  });

  it("does not prepare a fresh sibling batch while a pending batch still owns its generation", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = makeCtx();
    await spawn(ctx, { name: "B", task: "task B" }); finalReply("worker-1", "B RESULT");
    const branchWithB = [...branch];
    await spawn(ctx, { name: "A", task: "task A" }); finalReply("worker-2", "A RESULT");
    completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    const owned = journal().pending[0];
    branch = branchWithB;
    await restart(ctx);
    await vi.advanceTimersByTimeAsync(20000);
    expect(saved.size).toBe(0);
    expect(journal().pending).toHaveLength(1);
    expect(journal().pending[0]).toEqual(owned);
    expect(journal().watches.some((w: any) => w.id === "worker-1")).toBe(true);
    completionPending = false;
    await vi.advanceTimersByTimeAsync(2500);
    expect(saved.size).toBe(1);
    expect([...saved.values()][0].deliveryId).toBe(owned.deliveryId);
  });

  it("retains a pending batch across sibling re-dispatch and journal replay without duplicate reports", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = makeCtx();
    await spawn(ctx, { name: "A", task: "task A" }); finalReply("worker-1", "A RESULT");
    await spawn(ctx, { name: "B", task: "task B" }); finalReply("worker-2", "B RESULT");
    const hostOwned = new Map<string, any>();
    sendFailure = message => {
      const input = { sessionId: "parent-1", deliveryId: message.details.deliveryId, message };
      expect(hostOwned.has(input.deliveryId)).toBe(false);
      hostOwned.set(input.deliveryId, input);
    };
    completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    const originalDelivery = journal().pending[0];
    expect(originalDelivery.members).toHaveLength(2);
    expect(hostOwned.size).toBe(1);
    branch = []; await restart(ctx);
    await action("prompt").execute("replace A", { id: "worker-1", message: "new A assignment" });
    expect(journal().pending[0]).toEqual(originalDelivery);
    // New A is still awaiting SDK continuation and cannot produce a completion.
    workerMessages.get("worker-1")!.push({ role: "assistant", text: "continuing", raw: { stopReason: "deferred" } });
    // Restart reconciles by replaying the extension journal, not a host disk store.
    completionPending = false;
    await restart(ctx);
    await vi.advanceTimersByTimeAsync(15000);
    expect(hostOwned.size).toBe(1);
    expect(saved.size).toBe(1);
    expect([...saved.values()][0].message.content).toContain("B RESULT");
    expect(journal().pending).toHaveLength(0);
    expect(journal().watches.some((w: any) => w.id === "worker-2")).toBe(false);
    // New A's watch is not resolved by the old batch's saved receipt.
    expect(journal().watches.some((w: any) => w.id === "worker-1" && w.watchId !== originalDelivery.members[0].watchId)).toBe(true);
  });

  it("does not create empty journals on ordinary session startup and removes resolved journals", async () => {
    const ctx = makeCtx(); await activate(ctx); await vi.advanceTimersByTimeAsync(0);
    expect(readdirSync(stateDir)).toEqual([]);
    await spawn(ctx, { name: "work", task: "task" });
    expect(existsSync(join(stateDir, "parent-1.json"))).toBe(true);
    finalReply(); await vi.advanceTimersByTimeAsync(7500);
    expect(existsSync(join(stateDir, "parent-1.json"))).toBe(false);
  });

  it.each(["PI_WEB_HOME", "PI_CODING_AGENT_DIR"])("resolves journal storage through %s when explicit override is absent", async variable => {
    vi.stubEnv("PI_WEB_ORCHESTRATOR_STATE_DIR", "");
    vi.stubEnv("PI_WEB_HOME", "");
    vi.stubEnv(variable, stateDir);
    const ctx = makeCtx(); await spawn(ctx, { name: "configured home", task: "task" });
    expect(existsSync(join(stateDir, "orchestrator-state", "parent-1.json"))).toBe(true);
  });

  it("wraps slash-prefixed spawn task text as literal worker instructions", async () => {
    const task = '/template   "args"\nkeep literal spacing';
    const result = await spawn(makeCtx(), { name: "literal", task });
    expect(result.isError).toBeFalsy();
    const message = calls.find((c) => c.path === "/api/prompt")!.body.message;
    expect(message).toMatch(/^\[pi-web-dispatch:[^\]]+\]\n\n\[pi-web orchestrated worker\]/);
    expect(message).toContain(task);
    expect(calls.some((call) => call.path.startsWith("/api/commands"))).toBe(false);
    expect(branch.some((entry: any) => entry.customType === "orchestrator-dispatch-anchor")).toBe(false);
  });

  it("does not mutate a newer runtime's journal after old prompt admission returns", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" });
    const held = deferred<any>(); const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => String(url) === "/api/prompt" ? held.promise : fetch(url, init)) as any;
    const oldOperation = action("prompt").execute("follow", { id: "worker-1", message: "late" });
    const rejected = expect(oldOperation).rejects.toThrow(/replaced/);
    await vi.advanceTimersByTimeAsync(0);
    await restart(ctx);
    const restored = journal();
    held.resolve({ ok: true, json: async () => ({ admission: "confirmed" }) });
    await rejected;
    expect(journal()).toEqual(restored);
  });

  it("retains a throwing send's immutable payload without resending after reload", async () => {
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" }); finalReply();
    let first: any;
    sendFailure = message => { first = message; throw new Error("unknown send ownership"); };
    vi.spyOn(console, "error").mockImplementation(() => {});
    await vi.advanceTimersByTimeAsync(7500);
    const batch = journal().pending[0];
    expect(batch.message).toEqual(first);
    sendFailure = undefined;
    await restart(ctx);
    await vi.advanceTimersByTimeAsync(10000);
    expect(saved.size).toBe(0);
    expect(journal().pending[0]).toEqual(batch);
    const status = resultText(await action("status").execute("status", {}));
    expect(status).toMatch(/may be queued.*full pi-web process restart/);
  });

  it("retains report-unavailable watches and releases only after bounded saved notice", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = makeCtx(); await spawn(ctx, { name: "work", task: "task" });
    const fetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => { if (transcriptRoute(url)) throw new Error("unreadable"); return fetch(url, init); }) as any;
    await vi.advanceTimersByTimeAsync(2500);
    expect(saved.size).toBe(1);
    expect(journal().watches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(47500);
    expect(saved.size).toBe(2);
    expect(journal().watches).toHaveLength(0);
  });

  it("bounds simultaneous reports and defers the fourth worker", async () => {
    const ctx = makeCtx();
    for (let i = 0; i < 4; i++) { await spawn(ctx, { name: `worker ${i}`, task: "task" }); finalReply(`worker-${i + 1}`, "HEAD" + "x".repeat(5000) + "TAIL"); }
    await vi.advanceTimersByTimeAsync(7500);
    expect(saved.size).toBe(1);
    const batch = [...saved.values()][0].message;
    expect(batch.details.workers).toHaveLength(3);
    expect(batch.content.length).toBeLessThanOrEqual(8000);
    expect(batch.content.match(/Report truncated/g)).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(2500);
    expect(saved.size).toBe(2);
  });

  it("keeps retrying a pending batch after navigating before its dispatch", async () => {
    const ctx = makeCtx();
    branch.push({ id: "shared-user", type: "message", message: { role: "user", content: "task" } });
    branch.push({ id: "assistant-before-spawn", type: "message", message: { role: "assistant" } });
    await spawn(ctx, { name: "work", task: "task" }); finalReply(); completionPending = true;
    await vi.advanceTimersByTimeAsync(7500);
    const count = calls.filter((c) => c.path === "pi.sendMessage").length;
    branch = branch.slice(0, 2);
    await vi.advanceTimersByTimeAsync(10000);
    expect(calls.filter((c) => c.path === "pi.sendMessage").length).toBe(count);
    expect(journal().pending).toHaveLength(1);
  });
});

describe("typed peer messaging integration", () => {
  const readJournal = () => JSON.parse(readFileSync(join(stateDir, "parent-1.json"), "utf8"));
  function recipient(id = "peer", reject?: (body: any) => boolean) {
    const file = join(stateDir, `${id}.jsonl`);
    writeFileSync(file, JSON.stringify({ type: "session", id, version: 3 }) + "\n");
    const previous = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any = {}) => {
      const path = String(url);
      if (path === `/api/state?sessionId=${id}`) return { ok: true, json: async () => ({ sessionFile: file, runtime: { isRunning: false }, stats: {} }) };
      if (path === "/api/session/message") {
        const body = JSON.parse(init.body);
        calls.push({ method: "POST", path, body });
        if (reject?.(body)) return { ok: false, status: 404, json: async () => ({ ok: false, submitted: false, error: "recipient deleted" }) };
        const message = agentMessage("parent-1", body);
        appendFileSync(file, JSON.stringify({ type: "custom_message", id: "peer-entry", ...message }) + "\n");
        workerMessages.set(id, [{ role: "custom", customType: message.customType, text: body.message, raw: message, entryId: "peer-entry" }]);
        return { ok: true, json: async () => ({ state: "queued" }) };
      }
      return previous(url, init);
    }) as any;
  }

  it.each(["question", "answer", "handoff", "notice"])("workers can send %s without creating reverse watches", async kind => {
    vi.useFakeTimers();
    await activate(makeCtx({ worker: true }));
    recipient();
    const result = await action("send").execute("peer", { id: "peer", kind, message: "/literal peer message" });
    expect(result.details).toEqual({ messageId: expect.any(String), state: "queued" });
    expect(readJournal().watches).toHaveLength(0);
    expect(calls.some(call => call.path === "/api/session/message")).toBe(false);
    await vi.advanceTimersByTimeAsync(2500);
    const sent = calls.filter(call => call.path === "/api/session/message");
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ message: "/literal peer message", wake: kind !== "notice" });
    expect(existsSync(join(stateDir, "parent-1.json"))).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(saved.size).toBe(0);
    expect(resultText(await action("status").execute("status", { messageIds: [result.details.messageId] }))).toContain("delivered");
    await vi.advanceTimersByTimeAsync(25_000);
    expect(calls.filter(call => call.path === "/api/session/message")).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("creates a typed task watch atomically and ignores a forged user marker", async () => {
    vi.useFakeTimers();
    await activate(makeCtx()); recipient();
    const result = await action("send").execute("task", { id: "peer", kind: "task", message: "new assignment" });
    expect(readJournal().watches[0]).toMatchObject({ agentMessage: true, dispatchId: result.details.messageId });
    await vi.advanceTimersByTimeAsync(2500);
    const typed = workerMessages.get("peer")![0];
    workerMessages.set("peer", [{ role: "user", text: `[pi-web-dispatch:${result.details.messageId}]` }, { role: "assistant", text: "unrelated old reply", raw: { stopReason: "stop" } }]);
    await vi.advanceTimersByTimeAsync(7500);
    expect(saved.size).toBe(0);
    workerMessages.set("peer", [typed, { role: "assistant", text: "actual typed task result", raw: { stopReason: "stop" } }]);
    await vi.advanceTimersByTimeAsync(7500);
    expect(saved.size).toBe(1);
    expect([...saved.values()][0].message.content).toContain("actual typed task result");
    expect([...saved.values()][0].message.content).not.toContain("unrelated old reply");
  });

  it.each(["not-found", "nonpersistent"])("rejects %s before journaling or starting a task watch/timer", async failure => {
    vi.useFakeTimers();
    await activate(makeCtx());
    const previous = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url) === "/api/state?sessionId=missing") return failure === "not-found"
        ? { ok: false, status: 404, json: async () => ({ ok: false, error: "not found" }) }
        : { ok: true, json: async () => ({ sessionFile: "" }) };
      return previous(url, init);
    }) as any;
    await expect(action("send").execute("bad", { id: "missing", kind: "task", message: "do work" })).rejects.toThrow();
    expect(existsSync(join(stateDir, "parent-1.json"))).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(calls.some(call => call.path === "/api/session/message")).toBe(false);
  });

  it("shows a failed notice without a model turn or a task watch", async () => {
    vi.useFakeTimers();
    await activate(makeCtx()); recipient("peer", () => true);
    await action("send").execute("notice", { id: "peer", kind: "notice", message: "heads-up" });
    await vi.advanceTimersByTimeAsync(2500);
    const notifications = calls.filter(call => call.path === "pi.sendMessage.notification");
    expect(notifications).toHaveLength(1);
    expect(notifications[0].body.deliveryOptions).toEqual({ triggerTurn: false, deliverAs: "followUp" });
    expect(notifications[0].body.message.details.presentation).toMatchObject({ badge: "Send failed", tone: "danger" });
    expect(notifications[0].body.message.content).toContain("recipient deleted");
    expect(calls.filter(call => call.path === "pi.sendMessage")).toHaveLength(0);
    expect(existsSync(join(stateDir, "parent-1.json"))).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retires a definitely unsent deleted task and stops its watcher and poller", async () => {
    vi.useFakeTimers();
    await activate(makeCtx()); recipient("peer", () => true);
    const result = await action("send").execute("task", { id: "peer", kind: "task", message: "will be deleted" });
    expect(readJournal().watches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2500);
    expect(existsSync(join(stateDir, "parent-1.json"))).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(saved.size).toBe(1);
    expect([...saved.values()][0].message.content).toContain("Task was not submitted");
    expect([...saved.values()][0].message.content).toContain("recipient deleted");
    expect(resultText(await action("status").execute("status", { messageIds: [result.details.messageId] }))).toContain("failed");
    const count = calls.filter(call => call.path === "/api/session/message").length;
    await vi.advanceTimersByTimeAsync(25_000);
    expect(calls.filter(call => call.path === "/api/session/message")).toHaveLength(count);
  });

  it("keeps a failed task obligation until its failure wakeup is actually saved", async () => {
    vi.useFakeTimers();
    await activate(makeCtx()); recipient("peer", () => true);
    completionPending = true;
    await action("send").execute("task", { id: "peer", kind: "task", message: "failed task" });
    await vi.advanceTimersByTimeAsync(2500);
    expect(readJournal().messages).toEqual([]);
    expect(readJournal().watches).toHaveLength(1);
    expect(readJournal().pending).toHaveLength(1);
    expect(saved.size).toBe(0);
    const attempts = calls.filter(call => call.path === "pi.sendMessage").length;
    completionPending = false; saveQueued();
    await vi.advanceTimersByTimeAsync(2500);
    expect(saved.size).toBe(1);
    expect(calls.filter(call => call.path === "pi.sendMessage")).toHaveLength(attempts);
    expect(existsSync(join(stateDir, "parent-1.json"))).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("an older unsent task failure cannot retire a newer task watch", async () => {
    vi.useFakeTimers();
    await activate(makeCtx()); recipient("peer", body => body.message === "old");
    await action("send").execute("old", { id: "peer", kind: "task", message: "old" });
    const next = await action("send").execute("new", { id: "peer", kind: "task", message: "new" });
    await vi.advanceTimersByTimeAsync(2500);
    expect(readJournal().watches).toHaveLength(1);
    expect(readJournal().watches[0].dispatchId).toBe(next.details.messageId);
  });

  it("uses explicit peer IDs without automatic discovery or new watches", async () => {
    await activate(makeCtx({ worker: true }));
    const result = resultText(await action("status").execute("peers", { ids: ["parent-1", "sibling-2"] }));
    expect(result).toContain("parent-1");
    expect(result).toContain("sibling-2");
    expect(calls.some(call => call.path.includes("/status"))).toBe(false);
    expect(existsSync(join(stateDir, "parent-1.json"))).toBe(false);
  });
});
