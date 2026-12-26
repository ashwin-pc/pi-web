import { isolatedAuthEnv as baseAuthEnv } from "./auth-isolation.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import WebSocket from "ws";
import { AuthStore } from "../server/auth/kernel.js";
import { mintStoredApiToken } from "./auth-fixture.js";

const nativeFetch = globalThis.fetch;
function apiFetch(input: string | URL | Request, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  const method = (init.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method) && !headers.has("x-pi-web-client-id")) {
    headers.set("x-pi-web-test-client-intent", "api-test");
  }
  return nativeFetch(input, { ...init, headers });
}
const fetch = apiFetch;

async function mockWebSocket(baseUrl: string, query = "", options: { autoPong?: boolean } = {}): Promise<WebSocket> {
  const origin = new URL(baseUrl).origin;
  const response = await fetch(`${baseUrl}/api/ws-ticket`, { method: "POST" });
  if (!response.ok) throw new Error(`Could not mint mock WebSocket ticket: ${response.status}`);
  const { ticket } = await response.json() as { ticket: string };
  const suffix = query ? `&${query}` : "";
  return new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws?ticket=${encodeURIComponent(ticket)}${suffix}`, { origin, ...options });
}

function rawGet(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode || 0,
        body: Buffer.concat(chunks).toString(),
        headers: res.headers,
      }));
    });
    req.on("error", reject);
    req.end();
  });
}

function rawPost(port: number, path: string, body: Buffer, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "POST", headers: { "x-pi-web-test-client-intent": "api-test", ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    for (let offset = 0; offset < body.length; offset += 8_192) req.write(body.subarray(offset, offset + 8_192));
    req.end();
  });
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  if (!address || typeof address === "string") throw new Error("Could not allocate port");
  return address.port;
}

function execFilePromise(file: string, args: string[], cwd: string) {
  return new Promise<void>((resolve, reject) => {
    execFile(file, args, { cwd }, (error) => error ? reject(error) : resolve());
  });
}

async function initGitRepo(path: string) {
  await mkdir(path, { recursive: true });
  await execFilePromise("git", ["init"], path);
}

async function waitForServer(baseUrl: string) {
  // Cold server imports compete with the full runner's production build.
  const deadline = Date.now() + 60_000;
  let lastFailure = "No response";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/state`, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) return;
      lastFailure = `HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`;
    } catch (error) {
      lastFailure = String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not start: ${baseUrl}; last failure: ${lastFailure}`);
}

async function waitForCondition(predicate: () => Promise<boolean> | boolean, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for condition");
}

async function stopOwnedChild(child: ChildProcess) {
  const running = () => child.exitCode === null && child.signalCode === null;
  const waitForExit = (timeoutMs: number) =>
    new Promise<void>((resolve) => {
      if (!running()) return resolve();
      const done = () => {
        clearTimeout(timer);
        child.off("exit", done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      child.once("exit", done);
    });
  if (!running()) return;
  child.kill();
  await waitForExit(2_000);
  if (!running()) return;
  child.kill("SIGKILL");
  await waitForExit(1_000);
}

// API-only suites do not need a Vite optimizer for every ephemeral port.
// PI_WEB_DEV=0 alone cannot override an inherited NODE_ENV=development.
// Frontend/HMR integration remains covered by the browser suites.
function isolatedAuthEnv(): NodeJS.ProcessEnv {
  return { ...baseAuthEnv(), NODE_ENV: "test" };
}

describe("pi-web mock API", () => {
  let child: ChildProcess;
  let baseUrl: string;
  let settingsDir: string;

  beforeAll(async () => {
    settingsDir = await mkdtemp(join(tmpdir(), "pi-web-api-settings-"));
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: { ...isolatedAuthEnv(), PI_WEB_MOCK: "1", PI_WEB_DEV: "0", HOST: "127.0.0.1", PORT: String(port), PI_WEB_SETTINGS_FILE: join(settingsDir, "settings.json"), PI_WEB_SESSION_UI_STATE_FILE: join(settingsDir, "session-ui-state.json") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr?.on("data", (data) => process.stderr.write(data));
    await waitForServer(baseUrl);
  }, 70_000);

  afterAll(async () => {
    child?.kill();
    if (settingsDir) await rm(settingsDir, { recursive: true, force: true });
  });

  it("serves one-shot per-session preview cuts without a second live channel or activation", async () => {
    const before = await (await fetch(`${baseUrl}/api/mock/live-sessions`)).json();
    const response = await fetch(`${baseUrl}/api/sessions/response-previews?id=mock-current&id=mock-older`);
    expect(response.status).toBe(200); expect(Buffer.byteLength(await response.clone().text())).toBeLessThanOrEqual(1024 * 1024 + 16 * 1024);
    const seeds = await response.json();
    expect(seeds.previews["mock-current"].status).toBe("ready");
    expect(Number.isSafeInteger(seeds.watermarks["mock-current"])).toBe(true);
    expect(seeds.previews["mock-current"]).not.toHaveProperty("generation");
    for (const query of ["", "id=../bad", "id=mock-current&id=mock-current", Array.from({ length: 33 }, (_, i) => `id=s${i}`).join("&")]) expect((await fetch(`${baseUrl}/api/sessions/response-previews?${query}`)).status).toBe(400);
    const after = await (await fetch(`${baseUrl}/api/mock/live-sessions`)).json(); expect(after).toEqual(before);
    expect((await fetch(`${baseUrl}/api/sessions/response-previews/subscription`, { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("returns state, models, messages, and sessions", async () => {
    const state = await (await fetch(`${baseUrl}/api/state`)).json();
    expect(state.sessionId).toBe("mock-current");
    expect(state.model.provider).toBe("mock");

    const models = await (await fetch(`${baseUrl}/api/models`)).json();
    expect(models.models).toHaveLength(1);
    expect(models.thinkingLevels).toContain("medium");

    const messages = await (await fetch(`${baseUrl}/api/messages`)).json();
    expect(messages.messages[0].text).toContain("image attachments");

    const sessions = await (await fetch(`${baseUrl}/api/sessions`)).json();
    expect(sessions.sessions).toHaveLength(2);
    expect(sessions.sessions.every((item: any) => item.isCurrent === false)).toBe(true);

    const lifecycle = await (await fetch(`${baseUrl}/api/session/lifecycle`)).json();
    expect(lifecycle).toMatchObject({ ok: true, liveSessions: [expect.objectContaining({ sessionId: "mock-current", leases: [] })] });
  });

  it("prevents successful JSON API responses from being cached", async () => {
    const response = await fetch(`${baseUrl}/api/state`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(JSON.parse(await response.text())).toMatchObject({ sessionId: "mock-current", model: { provider: "mock" } });
  });

  it("prevents JSON API errors from being cached without changing their status or body", async () => {
    const response = await fetch(`${baseUrl}/api/unknown-route`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(JSON.parse(await response.text())).toEqual({ ok: false, error: "Unknown API route" });
  });

  it("requires explicit same-origin browser intent for open-policy mutations", async () => {
    const body = JSON.stringify({ defaults: { thinkingLevel: "high" } });
    const missingOrigin = await nativeFetch(`${baseUrl}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-pi-web-client-id": "browser" },
      body,
    });
    expect(missingOrigin.status).toBe(403);
    const crossSite = await nativeFetch(`${baseUrl}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: "https://other.example.test", "x-pi-web-client-id": "browser" },
      body,
    });
    expect(crossSite.status).toBe(403);
    expect((await fetch(`${baseUrl}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body,
    })).status).toBe(200);
  });

  it("deletes a requested session and its independent note", async () => {
    try {
      const beforeSeed = (await (await fetch(`${baseUrl}/api/session-ui-state`)).json()).sessionUiState;
      const seedUiState = await fetch(`${baseUrl}/api/session-ui-state`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedRevision: beforeSeed.revision,
          sessionNotes: [{ sessionId: "mock-older", note: "Delete with session", updatedAt: "2026-01-01T00:00:00.000Z" }],
        }),
      });
      expect(seedUiState.status).toBe(200);

      const deleteRes = await fetch(`${baseUrl}/api/sessions/delete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: "mock-older" }),
      });
      expect(deleteRes.status).toBe(200);
      const deleted = await deleteRes.json();
      expect(deleted).toMatchObject({ ok: true, id: "mock-older", disposition: "deleted" });

      const sessions = await (await fetch(`${baseUrl}/api/sessions`)).json();
      expect(sessions.sessions.map((item: any) => item.id)).toEqual(["mock-current"]);

      const uiState = await (await fetch(`${baseUrl}/api/session-ui-state`)).json();
      expect(uiState.sessionUiState.sessionNotes).toEqual([]);
    } finally {
      await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    }
  });

  it("creates folders from the directory picker API", async () => {
    const parent = await mkdtemp(join(tmpdir(), "pi-web-picker-"));
    try {
      const res = await fetch(`${baseUrl}/api/fs/dirs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ parent, name: "new-project" }),
      });
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.path).toBe(join(parent, "new-project"));
      expect(data.parent).toBe(parent);

      const listed = await (await fetch(`${baseUrl}/api/fs/dirs?path=${encodeURIComponent(parent)}`)).json();
      expect(listed.dirs.some((dir: any) => dir.name === "new-project")).toBe(true);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("returns the current effective session context without resource file contents", async () => {
    const response = await fetch(`${baseUrl}/api/session/context?sessionId=mock-current`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      ok: true,
      sessionId: "mock-current",
      systemPrompt: "Mock effective Pi system prompt.",
      tools: {
        activeNames: ["read", "mock-tool"],
        configured: expect.arrayContaining([expect.objectContaining({ name: "mock-tool", callCount: 0 })]),
        callsByName: {},
      },
      resources: {
        skills: [expect.objectContaining({ name: "mock-skill", filePath: "/mock/SKILL.md" })],
        extensions: [expect.objectContaining({ path: "/mock/extension.ts", contributions: expect.objectContaining({ tools: 1, commands: 1 }) })],
        contextFiles: ["/mock/AGENTS.md"],
        systemPromptSource: "/mock/SYSTEM.md",
        appendSystemPromptSources: ["/mock/APPEND.md"],
        diagnostics: expect.arrayContaining([expect.objectContaining({ message: "Mock skill diagnostic" }), expect.objectContaining({ error: "Mock extension error" })]),
      },
    });
    expect(body.provenance).toEqual({
      encoding: "utf-16",
      spans: [{ start: 0, end: 32, source: { kind: "system-prompt", label: "System prompt", path: "/mock/SYSTEM.md" }, confidence: "exact" }],
      coverage: { exact: 32, derived: 0, unknown: 0, total: 32 },
    });
    expect(Date.parse(body.capturedAt)).not.toBeNaN();
    expect(JSON.stringify(body)).not.toContain("not exposed");
  });

  it("returns loaded extension paths through status and reload without source metadata", async () => {
    for (const response of [
      await fetch(`${baseUrl}/api/extensions/status?sessionId=mock-current`),
      await fetch(`${baseUrl}/api/extensions/reload`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: "mock-current" }) }),
    ]) {
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.status.loadedExtensions).toEqual([{ path: "/mock/extension.ts" }]);
      expect(body.status.errors).toEqual([{ path: "/mock/broken.ts", error: "Mock extension error" }]);
      expect(body.status.extensionCount).toBe(1);
      expect(JSON.stringify(body)).not.toContain("resolvedPath");
      expect(JSON.stringify(body)).not.toContain("sourceInfo");
    }
  });

  it("returns and navigates the conversation tree", async () => {
    const tree = await (await fetch(`${baseUrl}/api/session/tree`)).json();
    expect(tree.sessionId).toBe("mock-current");
    expect(tree.leafId).toBe("mock-a1");
    expect(tree.entryCount).toBeGreaterThanOrEqual(4);
    expect(tree.branchPointCount).toBeGreaterThanOrEqual(1);

    const navigateRes = await fetch(`${baseUrl}/api/session/tree/navigate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-current", targetId: "mock-u1" }),
    });
    expect(navigateRes.status).toBe(200);
    const navigate = await navigateRes.json();
    expect(navigate.editorText).toContain("image attachments");
    expect(navigate.leafId).toBeNull();

    const messages = await (await fetch(`${baseUrl}/api/messages`)).json();
    expect(messages.messages).toHaveLength(0);

    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
  });

  it("routes mock agent events through contract shapes and event-before-runtime order", async () => {
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    const ws = await mockWebSocket(baseUrl, "sessionId=mock-current");
    await once(ws, "open");
    const events: any[] = [];
    ws.on("message", (data) => events.push(JSON.parse(String(data))));
    await fetch(`${baseUrl}/api/prompt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-current", message: "thinking card", mode: "steer", attachments: [] }),
    });
    await waitForCondition(() => events.some((event) => event.type === "agent_event" && event.event?.type === "agent_settled"));
    await waitForCondition(() => events.some((event) => event.type === "session-settled" && event.sessionId === "mock-current"));
    expect(events.find((event) => event.type === "session-settled")?.status).toMatchObject({
      sessionId: "mock-current",
      state: "idle",
      pendingWakeups: 0,
      settled: true,
    });
    const lifecycle = events.filter((event) => event.type === "agent_event" || event.type === "session_runtime_changed");
    for (let index = 0; index < lifecycle.length; index += 1) {
      if (lifecycle[index].type === "agent_event") expect(lifecycle[index + 1]?.type).toBe("session_runtime_changed");
    }
    const deltas = events.filter((event) => event.type === "agent_event" && event.event?.type === "message_update");
    for (const event of deltas) {
      expect(event.event.assistantMessageEvent).toHaveProperty("contentIndex");
      expect(event.event.assistantMessageEvent).not.toHaveProperty("partial");
    }
    const assistantLifecycle = events
      .filter((event) => event.type === "agent_event" && (event.event?.type === "message_start" || event.event?.type === "message_update"))
      .map((event) => event.event.type === "message_start" ? "message_start" : `${event.event.assistantMessageEvent.type}:${event.event.assistantMessageEvent.contentIndex}`);
    expect(assistantLifecycle).toEqual([
      "message_start", "thinking_start:0", "thinking_delta:0", "thinking_delta:0", "thinking_end:0",
      "text_start:1", "text_delta:1", "text_end:1",
    ]);
    expect(events.find((event) => event.type === "agent_event" && event.event?.type === "agent_end")?.event).toMatchObject({ aborted: false, willRetry: false });
    ws.close();
  });

  it("bounds mock event request bodies before broadcast and replay", async () => {
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    const port = Number(new URL(baseUrl).port);
    const live = await mockWebSocket(baseUrl, "sessionId=mock-current");
    const liveEvents: any[] = [];
    live.on("message", (data) => liveEvents.push(JSON.parse(String(data))));
    await once(live, "open");
    await waitForCondition(() => liveEvents.some((event) => event.type === "hello"));

    const ordinary = { type: "web_contribution_updated", sessionId: "mock-current", key: "notes", testMarker: "ordinary" };
    const accepted = await fetch(`${baseUrl}/api/mock/event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ordinary),
    });
    expect(accepted.status).toBe(200);
    await waitForCondition(() => liveEvents.some((event) => event.testMarker === "ordinary"));
    const ordinarySeq = liveEvents.find((event) => event.testMarker === "ordinary").seq;
    liveEvents.length = 0;

    const declaredBody = Buffer.from(JSON.stringify({ ...ordinary, testMarker: "oversized-declared", payload: "x".repeat(64 * 1024) }));
    const streamedBody = Buffer.from(JSON.stringify({ ...ordinary, testMarker: "oversized-streamed", payload: "x".repeat(64 * 1024) }));
    const declared = await rawPost(port, "/api/mock/event", declaredBody, {
      "content-type": "application/json",
      "content-length": String(declaredBody.length),
      origin: baseUrl,
      "x-pi-web-client-id": "mock-event-bounds",
    });
    const streamed = await rawPost(port, "/api/mock/event", streamedBody, {
      "content-type": "application/json",
      "transfer-encoding": "chunked",
      origin: baseUrl,
      "x-pi-web-client-id": "mock-event-bounds",
    });
    expect([declared.status, streamed.status]).toEqual([413, 413]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(liveEvents.some((event) => String(event.testMarker).startsWith("oversized-"))).toBe(false);
    live.close();

    const replay = await mockWebSocket(baseUrl, `sessionId=mock-current&lastSeq=${ordinarySeq - 1}`);
    const replayEvents: any[] = [];
    replay.on("message", (data) => replayEvents.push(JSON.parse(String(data))));
    await once(replay, "open");
    await waitForCondition(() => replayEvents.some((event) => event.testMarker === "ordinary" && event.replay === true));
    expect(replayEvents.some((event) => String(event.testMarker).startsWith("oversized-"))).toBe(false);
    replay.close();
  });

  it("returns the tree navigation response and emits its terminal runtime event", async () => {
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    const ws = await mockWebSocket(baseUrl, "sessionId=mock-current");
    await once(ws, "open");
    const runtimeEvents: any[] = [];
    ws.on("message", (data) => {
      const event = JSON.parse(String(data));
      if (event.type === "session_runtime_changed") runtimeEvents.push(event);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    runtimeEvents.length = 0;
    const response = await fetch(`${baseUrl}/api/session/tree/navigate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-current", targetId: "mock-u1" }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).leafId).toBeNull();
    await waitForCondition(() => runtimeEvents.length >= 2);
    ws.close();
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
  });

  it("returns a very deep conversation tree without overflowing the stack", async () => {
    const port = await freePort();
    const deepChild = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: { ...isolatedAuthEnv(), PI_WEB_MOCK: "1", PI_WEB_DEV: "0", PI_WEB_MOCK_DEEP_TREE_DEPTH: "2500", HOST: "127.0.0.1", PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    deepChild.stderr?.on("data", (data) => process.stderr.write(data));
    try {
      const deepBaseUrl = `http://127.0.0.1:${port}`;
      await waitForServer(deepBaseUrl);
      const res = await fetch(`${deepBaseUrl}/api/session/tree`);
      expect(res.status).toBe(200);
      const tree = await res.json();
      expect(tree.ok).toBe(true);
      expect(tree.entryCount).toBe(2500);
      expect(tree.nodes[0].id).toBe("mock-deep-0");
    } finally {
      deepChild.kill();
    }
  }, 25_000);

  it("uses a deterministic synthetic path in showcase tool calls and results", async () => {
    const response = await fetch(`${baseUrl}/api/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "showcase" }),
    });
    expect(response.status).toBe(202);

    const { messages } = await (await fetch(`${baseUrl}/api/messages`)).json();
    const assistant = messages.findLast((message: any) => message.toolCalls?.some((call: any) => call.id === "call-showcase-read"));
    expect(assistant.toolCalls).toEqual([
      expect.objectContaining({ id: "call-showcase-read", args: { path: "/workspace/pi-web/src/style.css" } }),
      expect.objectContaining({ id: "call-showcase-edit", args: expect.objectContaining({ path: "/workspace/pi-web/src/style.css" }) }),
    ]);
    for (const toolCallId of ["call-showcase-read", "call-showcase-edit"]) {
      expect(messages.findLast((message: any) => message.toolCallId === toolCallId).toolArgs.path).toBe("/workspace/pi-web/src/style.css");
    }
    expect(messages.findLast((message: any) => message.toolCallId === "call-showcase-edit").text)
      .toBe("Successfully replaced 1 block(s) in /workspace/pi-web/src/style.css.");
  });

  it("uploads generic attachments and keeps their bytes out of agent context", async () => {
    const upload = await fetch(`${baseUrl}/api/attachments?name=tiny.png&mediaType=image%2Fpng`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: Buffer.from("png"),
    });
    expect(upload.status).toBe(201);
    const { attachment } = await upload.json();

    const res = await fetch(`${baseUrl}/api/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "describe this", attachments: [attachment] }),
    });
    expect(res.status).toBe(202);

    const messages = await (await fetch(`${baseUrl}/api/messages`)).json();
    expect(messages.messages.at(-2)).toMatchObject({
      text: "describe this",
      attachments: [{ name: "tiny.png", mediaType: "image/png", bytes: 3 }],
    });
    expect(messages.messages.at(-1).text).toBe("Mock response.");

    const content = await fetch(`${baseUrl}${attachment.contentUrl}`);
    expect(content.status).toBe(200);
    expect(Buffer.from(await content.arrayBuffer()).toString()).toBe("png");

    await rm(dirname(attachment.path), { recursive: true, force: true });
    const missing = await fetch(`${baseUrl}${attachment.contentUrl}`);
    expect(missing.status).toBe(410);
  });

  it("persists and returns settings", async () => {
    const initial = await (await fetch(`${baseUrl}/api/settings`)).json();
    expect(initial.settings.composer.queueMode).toBe("steer");
    expect(initial.settings.appearance.accentColor).toBe("#e2b15f");
    expect(initial.settings.appearance.loadingAnimation).toBe("fireworks");

    const patchedRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        appearance: { density: "compact", accentColor: "#ff00aa", loadingAnimation: "pulse" },
        composer: { queueMode: "followUp", expanded: true },
        defaults: { model: { provider: "mock", id: "model" }, thinkingLevel: "low" },
      }),
    });
    expect(patchedRes.status).toBe(200);
    const patched = await patchedRes.json();
    expect(patched.settings).toMatchObject({
      appearance: { density: "compact", accentColor: "#ff00aa", loadingAnimation: "pulse" },
      composer: { queueMode: "followUp", expanded: true },
      defaults: { model: { provider: "mock", id: "model" }, thinkingLevel: "low" },
    });

    const current = await (await fetch(`${baseUrl}/api/settings`)).json();
    expect(current.settings.composer.queueMode).toBe("followUp");
    expect(current.settings.appearance.accentColor).toBe("#ff00aa");
    expect(current.settings.appearance.loadingAnimation).toBe("pulse");
  });

  it("keeps chat reads and prompts available without fabricating UI state when its storage is unreadable", async () => {
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    const file = join(settingsDir, "session-ui-state.json");
    const historyFile = `${file}.history.json`;
    const baseline = await readFile(file, "utf8");
    const history = await readFile(historyFile, "utf8");
    const before = (await (await fetch(`${baseUrl}/api/session-ui-state`)).json()).sessionUiState;
    expect(before.initialized).toBe(true);
    await rm(historyFile);
    await mkdir(historyFile);
    await writeFile(join(historyFile, "keep"), "block history replacement");
    try {
      // A failed write invalidates the in-process cache; the next read now sees
      // damaged history and must fail closed rather than supplying revision zero.
      const attempted = await fetch(`${baseUrl}/api/session-ui-state`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: before.revision, lanes: [] }) });
      expect(attempted.ok).toBe(false);
      const { readdir } = await import("node:fs/promises");
      const backups = (await readdir(settingsDir)).filter((name) => name.startsWith("session-ui-state.json.bak-")).sort();
      const snapshotBackups = await Promise.all(backups.map((name) => readFile(join(settingsDir, name), "utf8")));
      const unavailable = await fetch(`${baseUrl}/api/session-ui-state`);
      expect(unavailable.status).toBe(503);
      const refused = await fetch(`${baseUrl}/api/session-ui-state`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: before.revision, lanes: [] }) });
      expect(refused.status).toBe(503);
      for (const action of ["read", "unread"]) {
        const targeted = await fetch(`${baseUrl}/api/session-ui-state/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: "mock-older" }) });
        expect(targeted.status).toBe(503);
      }
      const stateResponse = await fetch(`${baseUrl}/api/state`);
      expect(stateResponse.status).toBe(200);
      const state = await stateResponse.json();
      expect(state).toMatchObject({ ok: true, sessionId: "mock-current", sessionUiStateAvailability: "unavailable", sessionUiStateWarning: expect.any(String) });
      expect(Object.hasOwn(state, "sessionUiState")).toBe(false);
      const listResponse = await fetch(`${baseUrl}/api/sessions`);
      expect(listResponse.status).toBe(200);
      const listed = await listResponse.json();
      expect(listed).toMatchObject({ ok: true, sessionUiStateAvailability: "unavailable", sessionUiStateWarning: expect.any(String) });
      expect(Object.hasOwn(listed, "sessionUiState")).toBe(false);
      expect(listed.sessions.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining(["mock-current", "mock-older"]));
      expect(listed.sessions.every((item: { unread?: boolean }) => !Object.hasOwn(item, "unread"))).toBe(true);
      const prompt = await fetch(`${baseUrl}/api/prompt`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "synthetic healthy chat while preferences unavailable" }) });
      expect(prompt.status).toBe(202);
      const messages = await (await fetch(`${baseUrl}/api/messages`)).json();
      expect(messages.messages.map((item: { text?: string }) => item.text)).toContain("synthetic healthy chat while preferences unavailable");
      expect(await readFile(file, "utf8")).toBe(baseline);
      expect(await readFile(join(historyFile, "keep"), "utf8")).toBe("block history replacement");
      expect((await readdir(settingsDir)).filter((name) => name.startsWith("session-ui-state.json.bak-")).sort()).toEqual(backups);
      expect(await Promise.all(backups.map((name) => readFile(join(settingsDir, name), "utf8")))).toEqual(snapshotBackups);
    } finally {
      await rm(historyFile, { recursive: true });
      await writeFile(historyFile, history);
      await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    }
  });

  it("persists and returns server session UI state", async () => {
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    const initial = await (await fetch(`${baseUrl}/api/session-ui-state`)).json();
    expect(initial.sessionUiState.revision).toEqual(expect.any(Number));
    expect(initial.sessionUiState.lanes).toEqual([]);
    expect(initial.sessionUiState.sessionNotes).toEqual([]);
    expect(initial.sessionUiState.pinnedFolders).toEqual([]);
    expect(initial.sessionUiState.sessionUnreadStates).toEqual([]);
    expect(initial.sessionUiState.selectedMarkerColor).toBe("blue");
    expect(initial.sessionUiState.allowedMarkerColors).toEqual([]);

    const patchedRes = await fetch(`${baseUrl}/api/session-ui-state`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedRevision: initial.sessionUiState.revision,
        pinnedSessions: [{ id: "mock-current", cwd: "." }],
        sessionNotes: [{ sessionId: "mock-current", note: "  Keep after unpin  ", updatedAt: "2026-01-01T00:00:00.000Z" }],
        pinnedFolders: ["/tmp/pi-web", "/tmp/pi-web", ""],
        sessionMarkers: [{ sessionId: "mock-older", color: "green", updatedAt: "2026-01-01T00:00:00.000Z" }],
        sessionUnreadStates: [{ sessionId: "mock-older", unreadAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
        selectedMarkerColor: "green",
        allowedMarkerColors: ["green", "yellow", "green", "invalid"],
      }),
    });
    expect(patchedRes.status).toBe(200);
    const patched = await patchedRes.json();
    expect(patched.sessionUiState.revision).toBeGreaterThan(initial.sessionUiState.revision);
    expect(patched.sessionUiState).toMatchObject({
      lanes: [{ sessionId: "mock-current", lane: "pinned", cwd: ".", since: expect.any(String) }],
      sessionNotes: [{ sessionId: "mock-current", note: "Keep after unpin", updatedAt: "2026-01-01T00:00:00.000Z" }],
      pinnedFolders: ["/tmp/pi-web"],
      sessionMarkers: [{ sessionId: "mock-older", color: "green" }],
      sessionUnreadStates: [{ sessionId: "mock-older", unreadAt: "2026-01-01T00:00:00.000Z" }],
      selectedMarkerColor: "green",
      allowedMarkerColors: ["green", "yellow"],
    });

    const readRes = await fetch(`${baseUrl}/api/session-ui-state/read`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-older" }),
    });
    expect(readRes.status).toBe(200);
    const read = await readRes.json();
    expect(read.sessionUiState.revision).toBeGreaterThan(patched.sessionUiState.revision);
    expect(read.sessionUiState.sessionUnreadStates).toEqual([]);

    const unreadRes = await fetch(`${baseUrl}/api/session-ui-state/unread`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-older" }),
    });
    expect(unreadRes.status).toBe(200);
    const unread = await unreadRes.json();
    expect(unread.sessionUiState.revision).toBeGreaterThan(read.sessionUiState.revision);
    expect(unread.sessionUiState.sessionUnreadStates).toEqual([
      expect.objectContaining({ sessionId: "mock-older", unreadAt: expect.any(String) }),
    ]);

    const current = await (await fetch(`${baseUrl}/api/session-ui-state`)).json();
    expect(current.sessionUiState.selectedMarkerColor).toBe("green");
    expect(current.sessionUiState.allowedMarkerColors).toEqual(["green", "yellow"]);
    expect(current.sessionUiState.sessionNotes).toEqual([
      expect.objectContaining({ sessionId: "mock-current", note: "Keep after unpin" }),
    ]);
    expect(current.sessionUiState.sessionUnreadStates).toEqual([
      expect.objectContaining({ sessionId: "mock-older", unreadAt: expect.any(String) }),
    ]);
  });

  it("rejects unversioned/malformed/stale PATCH, allows current-revision clear, and preserves targeted unread", async () => {
    const initial = (await (await fetch(`${baseUrl}/api/session-ui-state`)).json()).sessionUiState;
    const lanes = Array.from({ length: 5 }, (_, index) => ({ sessionId: `cas-${index}`, lane: "pinned", since: "2026-01-01T00:00:00.000Z" }));
    const patch = async (body: unknown) => fetch(`${baseUrl}/api/session-ui-state`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      expect((await patch({ lanes })).status).toBe(428);
      expect((await patch({ expectedRevision: "0", lanes })).status).toBe(400);
      const seeded = await patch({ expectedRevision: initial.revision, lanes });
      expect(seeded.status).toBe(200);
      const current = (await seeded.json()).sessionUiState;
      const invalid = await patch({ expectedRevision: current.revision, sessionNotes: [{ sessionId: "cas-0", note: "keep", updatedAt: "not-a-timestamp" }] });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({ error: "Invalid session UI state payload" });
      expect((await (await fetch(`${baseUrl}/api/session-ui-state`)).json()).sessionUiState.revision).toBe(current.revision);
      const stale = await patch({ expectedRevision: initial.revision, lanes: [], force: true });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ revision: current.revision });
      expect((await (await fetch(`${baseUrl}/api/session-ui-state`)).json()).sessionUiState.lanes).toHaveLength(5);
      const unread = await fetch(`${baseUrl}/api/session-ui-state/unread`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: "cas-0" }) });
      expect(unread.status).toBe(200);
      const next = (await unread.json()).sessionUiState;
      expect((await patch({ expectedRevision: current.revision, lanes: [] })).status).toBe(409);
      const cleared = await patch({ expectedRevision: next.revision, lanes: [] });
      expect(cleared.status).toBe(200);
      expect((await cleared.json()).sessionUiState.sessionUnreadStates).toEqual(next.sessionUnreadStates);
    } finally {
      const current = (await (await fetch(`${baseUrl}/api/session-ui-state`)).json()).sessionUiState;
      expect((await patch({ expectedRevision: current.revision, lanes: initial.lanes, sessionUnreadStates: initial.sessionUnreadStates })).status).toBe(200);
    }
  });

  it("returns created/deleted/cleared session IDs when post-effect UI metadata persistence fails", async () => {
    const file = join(settingsDir, "session-ui-state.json");
    const historyPath = `${file}.history.json`;
    const post = async (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const withFailedUiWrites = async <T>(operation: () => Promise<T>) => {
      const history = await readFile(historyPath, "utf8");
      await rm(historyPath);
      await mkdir(historyPath);
      await writeFile(join(historyPath, "keep"), "block atomic history replacement");
      try { return await operation(); }
      finally { await rm(historyPath, { recursive: true }); await writeFile(historyPath, history); }
    };
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    await fetch(`${baseUrl}/api/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ defaults: { sessionBucketColor: "red" } }) });
    try {
      const created = await withFailedUiWrites(() => post("/api/sessions/new", {}));
      expect(created.status).toBe(200);
      const createdBody = await created.json();
      expect(createdBody.sessionId).toEqual(expect.any(String));
      expect(createdBody.sessionUiStateWarning).toEqual(expect.any(String));

      const deleted = await withFailedUiWrites(() => post("/api/sessions/delete", { sessionId: "mock-older" }));
      expect(deleted.status).toBe(200);
      expect(await deleted.json()).toMatchObject({ ok: true, id: "mock-older", sessionUiStateWarning: expect.any(String) });

      const current = (await (await fetch(`${baseUrl}/api/session-ui-state`)).json()).sessionUiState;
      expect((await fetch(`${baseUrl}/api/session-ui-state`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: current.revision, lanes: [{ sessionId: "mock-current", lane: "pinned", since: "2025-01-01T00:00:00.000Z" }] }) })).status).toBe(200);
      const cleared = await withFailedUiWrites(() => post("/api/command", { sessionId: "mock-current", command: "/clear" }));
      expect(cleared.status).toBe(200);
      const clearBody = await cleared.json();
      expect(clearBody.state.sessionId).toEqual(expect.any(String));
      expect(clearBody.sessionUiStateWarning).toEqual(expect.any(String));
    } finally {
      await fetch(`${baseUrl}/api/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ defaults: { sessionBucketColor: null } }) });
      await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    }
  });

  it("lists each mock session once after switching to a second known cwd and resetting", async () => {
    const alternateCwd = await mkdtemp(join(settingsDir, "alternate-cwd-"));
    const post = async (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await post("/api/mock/reset", {});
    const createdResponse = await post("/api/sessions/new", {});
    expect(createdResponse.status).toBe(200);
    const created = await createdResponse.json();
    const switched = await post("/api/session/cwd", { sessionId: created.sessionId, cwd: alternateCwd });
    expect(switched.status).toBe(200);
    expect((await switched.json()).sessionId).not.toBe(created.sessionId);
    expect((await post("/api/mock/reset", {})).status).toBe(200);
    const listedResponse = await fetch(`${baseUrl}/api/sessions?cwd=${encodeURIComponent(alternateCwd)}`);
    expect(listedResponse.status).toBe(200);
    const listed = await listedResponse.json();
    const ids = listed.sessions.map((item: { id: string }) => item.id);
    expect(ids).toEqual(expect.arrayContaining(["mock-current", "mock-older"]));
    expect(ids.filter((id: string) => id === "mock-current")).toHaveLength(1);
    expect(ids.filter((id: string) => id === "mock-older")).toHaveLength(1);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(["pinned", "lane-12345678-1234-4123-8123-123456789abc", null])("preserves cwd replacement placement (%s) and exact order", async (lane) => {
    const post = async (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await post("/api/mock/reset", {});
    const previous = await (await post("/api/sessions/new", {})).json();
    const current = (await (await fetch(`${baseUrl}/api/session-ui-state`)).json()).sessionUiState;
    const since = "2025-01-01T00:00:00.000Z";
    const lanes = [
      { sessionId: "mock-older", lane: "pinned", since },
      ...(lane ? [{ sessionId: previous.sessionId, lane, since }] : []),
      { sessionId: "mock-current", lane: "pinned", since },
    ];
    const patch = await fetch(`${baseUrl}/api/session-ui-state`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: current.revision, laneSchemaVersion: 4, laneDefinitions: [...current.laneDefinitions.filter((item: { id: string }) => !item.id.startsWith("lane-")), { id: "lane-12345678-1234-4123-8123-123456789abc", name: "Work" }], lanes }) });
    expect(patch.status).toBe(200);
    const replacement = await (await post("/api/session/cwd", { sessionId: previous.sessionId, cwd: previous.cwd })).json();
    expect(replacement.sessionId).not.toBe(previous.sessionId);
    const expected = lanes.map(item => item.sessionId === previous.sessionId ? { ...item, sessionId: replacement.sessionId, cwd: replacement.cwd } : item);
    expect(replacement.sessionUiState.lanes).toEqual(expected);
    // Independent clients read the same committed placement, without a pin PATCH.
    const persisted = (await (await fetch(`${baseUrl}/api/session-ui-state`)).json()).sessionUiState;
    expect(persisted.lanes).toEqual(expected);
  });

  it("reports a failed default bucket after cwd replacement without hiding the new chat", async () => {
    const file = join(settingsDir, "session-ui-state.json");
    const historyPath = `${file}.history.json`;
    const post = async (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await post("/api/mock/reset", {});
    await fetch(`${baseUrl}/api/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ defaults: { sessionBucketColor: "red" } }) });
    try {
      const empty = await post("/api/sessions/new", {});
      expect(empty.status).toBe(200);
      const previous = await empty.json();
      // The mock factory projects its fixed cwd regardless of requested cwd.
      // Replacing at that cwd still exercises the new-session warning hand-off.
      const cwd = previous.cwd as string;
      const current = (await (await fetch(`${baseUrl}/api/session-ui-state`)).json()).sessionUiState;
      expect((await fetch(`${baseUrl}/api/session-ui-state`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: current.revision, lanes: [{ sessionId: previous.sessionId, lane: "pinned", since: "2025-01-01T00:00:00.000Z" }] }) })).status).toBe(200);
      const primary = await readFile(file, "utf8");
      const history = await readFile(historyPath, "utf8");
      await rm(historyPath);
      await mkdir(historyPath);
      await writeFile(join(historyPath, "keep"), "block persisted revision");
      try {
        const response = await post("/api/session/cwd", { sessionId: previous.sessionId, cwd });
        expect(response.status).toBe(200);
        const replacement = await response.json();
        expect(replacement).toMatchObject({ ok: true, cwd, sessionId: expect.any(String), sessionUiStateWarning: expect.any(String) });
        expect(replacement.sessionId).not.toBe(previous.sessionId);
        expect(Object.hasOwn(replacement, "sessionUiState")).toBe(false);
        expect(await readFile(file, "utf8")).toBe(primary);
        expect(await readFile(join(historyPath, "keep"), "utf8")).toBe("block persisted revision");
        const prompt = await post("/api/prompt", { sessionId: replacement.sessionId, message: "synthetic cwd replacement prompt" });
        expect(prompt.status).toBe(202);
        const messages = await (await fetch(`${baseUrl}/api/messages?sessionId=${encodeURIComponent(replacement.sessionId)}`)).json();
        expect(messages.messages.map((message: { text?: string }) => message.text)).toContain("synthetic cwd replacement prompt");
      } finally {
        await rm(historyPath, { recursive: true });
        await writeFile(historyPath, history);
      }
    } finally {
      await fetch(`${baseUrl}/api/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ defaults: { sessionBucketColor: null } }) });
      await post("/api/mock/reset", {});
    }
  });

  it("applies saved defaults to new sessions", async () => {
    try {
      await fetch(`${baseUrl}/api/settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaults: { model: { provider: "mock", id: "model" }, thinkingLevel: "high", sessionBucketColor: "red" } }),
      });

      const newRes = await fetch(`${baseUrl}/api/sessions/new`, { method: "POST" });
      expect(newRes.status).toBe(200);
      const data = await newRes.json();
      expect(data.model.provider).toBe("mock");
      expect(data.thinkingLevel).toBe("high");

      const uiState = await (await fetch(`${baseUrl}/api/session-ui-state`)).json();
      expect(uiState.sessionUiState.sessionMarkers).toEqual(expect.arrayContaining([
        expect.objectContaining({ sessionId: data.sessionId, color: "red" }),
      ]));
    } finally {
      await fetch(`${baseUrl}/api/settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaults: { sessionBucketColor: null } }),
      });
      await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    }
  });

  it("renames and clears the current session without duplicate state broadcasts", async () => {
    const ws = await mockWebSocket(baseUrl, "sessionId=mock-current");
    await once(ws, "open");
    const events: any[] = [];
    ws.on("message", (data) => events.push(JSON.parse(String(data))));

    const rename = async (name: string) => fetch(`${baseUrl}/api/session/name`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-current", name }),
    });
    expect((await rename("Renamed mock session")).status).toBe(200);
    await waitForCondition(() => events.some((event) => event.type === "state_changed"));
    events.length = 0;
    const clearRes = await rename("");
    expect(clearRes.status).toBe(200);
    expect((await clearRes.json()).sessionName).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events.filter((event) => event.type === "state_changed")).toHaveLength(1);
    ws.close();

    const state = await (await fetch(`${baseUrl}/api/state`)).json();
    expect(state.sessionName).toBeUndefined();
  });

  it("clears queued mock prompt correlations on reset", async () => {
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    const ws = await mockWebSocket(baseUrl, "sessionId=mock-current");
    await once(ws, "open");
    const events: any[] = [];
    ws.on("message", (data) => events.push(JSON.parse(String(data))));
    const headers = { "content-type": "application/json", "x-pi-web-client-id": "correlation-client" };

    await fetch(`${baseUrl}/api/prompt`, {
      method: "POST", headers,
      body: JSON.stringify({ message: "slow correlation run", clientMessageId: "first-message" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fetch(`${baseUrl}/api/prompt`, {
      method: "POST", headers,
      body: JSON.stringify({ message: "queued before reset", mode: "followUp", clientMessageId: "stale-message" }),
    });
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    events.length = 0;
    await fetch(`${baseUrl}/api/prompt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "after correlation reset" }),
    });
    await waitForCondition(() => events.some((event) => event.type === "agent_event" && event.event?.type === "message_end" && event.event?.message?.content === "after correlation reset"));
    const nextUserEvent = events.find((event) => event.type === "agent_event" && event.event?.message?.content === "after correlation reset");
    expect(nextUserEvent).not.toHaveProperty("clientMessageId");
    expect(nextUserEvent).not.toHaveProperty("sourceClientId");
    ws.close();
  });

  it("removes validation and custom-message HTTP authority without bypassing browser intent", async () => {
    for (const path of ["/api/prompt/validate", "/api/session/completion"]) {
      const body = JSON.stringify({ sessionId: "mock-current", message: { customType: "forged", content: "no" } });
      const denied = await nativeFetch(`${baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body });
      expect(denied.status).toBe(403);
      const removed = await fetch(`${baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body });
      expect(removed.status).toBe(404);
    }
    expect((await fetch(`${baseUrl}/api/session/history?dispatchId=anything`)).status).toBe(404);
  });

  it("rejects empty prompts", async () => {
    const res = await fetch(`${baseUrl}/api/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "" }),
    });
    expect(res.status).toBe(400);
  });

  it("executes supported slash commands", async () => {
    const reloadRes = await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/reload" }),
    });
    expect(reloadRes.status).toBe(200);
    expect((await reloadRes.json()).message).toContain("Reloaded");

    const modelListRes = await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/model" }),
    });
    expect(modelListRes.status).toBe(200);
    expect((await modelListRes.json()).message).toContain("mock/model");

    const thinkingRes = await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/thinking low" }),
    });
    expect(thinkingRes.status).toBe(200);
    const thinking = await thinkingRes.json();
    expect(thinking.message).toContain("low");
    expect(thinking.state.thinkingLevel).toBe("low");

    const invalidRes = await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/does-not-exist" }),
    });
    expect(invalidRes.status).toBe(500);
  });

  it("executes shell commands in the requested session cwd", async () => {
    const res = await fetch(`${baseUrl}/api/shell`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-current", command: "printf shell-ok" }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.output).toContain("Mock bash output: printf shell-ok");
    expect(data.exitCode).toBe(0);
    expect(data.cwd).toBeTruthy();

    const excludedRes = await fetch(`${baseUrl}/api/shell`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-current", command: "printf no-context", excludeFromContext: true }),
    });
    expect(excludedRes.status).toBe(200);
    expect((await excludedRes.json()).excludeFromContext).toBe(true);

    const messages = await (await fetch(`${baseUrl}/api/messages?sessionId=mock-current`)).json();
    expect(messages.messages.some((message: any) => message.role === "bashExecution" && message.command === "printf shell-ok")).toBe(true);
    expect(messages.messages.some((message: any) => message.role === "bashExecution" && message.command === "printf no-context" && message.excludeFromContext === true)).toBe(true);
  });

  it("keeps background sessions running when another session is opened", async () => {
    const promptRes = await fetch(`${baseUrl}/api/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "slow background task" }),
    });
    expect(promptRes.status).toBe(202);

    const openRes = await fetch(`${baseUrl}/api/sessions/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "mock-older" }),
    });
    expect(openRes.status).toBe(200);
    expect((await openRes.json()).sessionId).toBe("mock-older");

    const sessions = await (await fetch(`${baseUrl}/api/sessions`)).json();
    const current = sessions.sessions.find((item: any) => item.id === "mock-current");
    const older = sessions.sessions.find((item: any) => item.id === "mock-older");
    expect(current.runtime.isRunning).toBe(true);
    expect(older.isCurrent).toBe(false);
    expect(older.runtime.isRunning).toBe(false);

    const defaultState = await (await fetch(`${baseUrl}/api/state`)).json();
    expect(defaultState.sessionId).toBe("mock-current");
    const olderState = await (await fetch(`${baseUrl}/api/state?sessionId=mock-older`)).json();
    expect(olderState.sessionId).toBe("mock-older");
  });

  it("routes prompts to the requested session id without relying on a server-active session", async () => {
    const openRes = await fetch(`${baseUrl}/api/sessions/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-older" }),
    });
    expect(openRes.status).toBe(200);

    const promptRes = await fetch(`${baseUrl}/api/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-current", message: "slow background task" }),
    });
    expect(promptRes.status).toBe(202);
    expect((await promptRes.json()).sessionId).toBe("mock-current");

    const sessions = await (await fetch(`${baseUrl}/api/sessions`)).json();
    const current = sessions.sessions.find((item: any) => item.id === "mock-current");
    const older = sessions.sessions.find((item: any) => item.id === "mock-older");
    expect(current.runtime.isRunning).toBe(true);
    expect(current.isCurrent).toBe(false);
    expect(older.isCurrent).toBe(false);
  });

  it("exposes the current session's derived settlement status", async () => {
    const sessions = await (await fetch(`${baseUrl}/api/sessions`)).json();
    const runtime = sessions.sessions.find((item: any) => item.id === "mock-current").runtime;
    const response = await fetch(`${baseUrl}/api/sessions/mock-current/status`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      sessionId: "mock-current",
      state: runtime.isRunning || runtime.pendingMessageCount > 0 ? "running" : "idle",
      trackedWorkers: [],
      pendingWakeups: 0,
      settled: !runtime.isRunning && runtime.pendingMessageCount === 0,
    });
  });

  it("preserves missing-session status codes across session routes", async () => {
    const missing = "does-not-exist";
    const cases: Array<[string, RequestInit, number]> = [
      [`/api/state?sessionId=${missing}`, {}, 404],
      [`/api/sessions/${missing}/status`, {}, 404],
      ["/api/state?sessionId=%20", {}, 404],
      [`/api/messages?sessionId=${missing}`, {}, 404],
      ["/api/sessions/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: missing }) }, 404],
      ["/api/session/cwd", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: missing, cwd: "/tmp" }) }, 404],
      ["/api/web-contributions/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: missing, slot: "panel", key: "notes" }) }, 404],
      ["/api/web-header-action/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: missing, key: "recap" }) }, 404],
      ["/api/web-git-tab/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: missing, key: "status" }) }, 404],
      [`/api/session/tree?sessionId=${missing}`, {}, 404],
      ["/api/session/tree/navigate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: missing, targetId: "" }) }, 404],
      ["/api/session/tree/navigate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: "mock-current", targetId: "" }) }, 400],
      ["/api/session/name", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: missing, name: "" }) }, 404],
    ];
    for (const [path, init, status] of cases) expect((await fetch(`${baseUrl}${path}`, init)).status, path).toBe(status);
  });

  it("creates and opens sessions through validated session APIs", async () => {
    const currentState = await (await fetch(`${baseUrl}/api/state`)).json();
    const newRes = await fetch(`${baseUrl}/api/sessions/new`, { method: "POST" });
    expect(newRes.status).toBe(200);
    const created = await newRes.json();
    expect(created.sessionId).toMatch(/^mock-/);
    expect(created.cwd).toBe(currentState.cwd);

    const unknownSourceRes = await fetch(`${baseUrl}/api/sessions/new`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "missing-source" }),
    });
    expect(unknownSourceRes.status).toBe(200);
    expect((await unknownSourceRes.json()).cwd).toBe(currentState.cwd);

    const openRes = await fetch(`${baseUrl}/api/sessions/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "mock-older" }),
    });
    expect(openRes.status).toBe(200);
    expect((await openRes.json()).sessionId).toBe("mock-older");

    const invalid = await fetch(`${baseUrl}/api/sessions/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "/tmp/not-allowed.jsonl" }),
    });
    expect(invalid.status).toBe(400);
  });
});

describe("git repo discovery API", () => {
  let child: ChildProcess;
  let baseUrl: string;
  let workspace: string;

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "pi-web-git-repos-"));
    await initGitRepo(join(workspace, "repo-a"));
    await writeFile(join(workspace, "repo-a", "a.txt"), "a\n");
    await initGitRepo(join(workspace, "repo-b"));
    await writeFile(join(workspace, "repo-b", "b.txt"), "b\n");
    await initGitRepo(join(workspace, "parent", "nested-repo"));
    await initGitRepo(join(workspace, "node_modules", "stray-repo"));

    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: { ...isolatedAuthEnv(), PI_WEB_MOCK: "1", PI_WEB_DEV: "0", HOST: "127.0.0.1", PORT: String(port), PI_WEB_CWD: workspace },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr?.on("data", (data) => process.stderr.write(data));
    await waitForServer(baseUrl);
  }, 70_000);

  afterAll(async () => {
    child?.kill();
    await rm(workspace, { recursive: true, force: true });
  });

  it("discovers only the current folder and direct child repos by default", async () => {
    const res = await fetch(`${baseUrl}/api/git/repos`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.depth).toBe(1);
    expect(data.repos.map((repo: any) => repo.path).sort()).toEqual(["repo-a", "repo-b"]);
  });

  it("runs git status in the selected repo and rejects paths outside the workspace", async () => {
    const statusRes = await fetch(`${baseUrl}/api/git/status?repo=repo-b`);
    expect(statusRes.status).toBe(200);
    const status = await statusRes.json();
    expect(status.isRepo).toBe(true);
    expect(status.files.map((file: any) => file.path)).toContain("b.txt");
    expect(status.files.map((file: any) => file.path)).not.toContain("a.txt");

    const invalid = await fetch(`${baseUrl}/api/git/status?repo=../repo-b`);
    expect(invalid.status).toBe(400);
  });
});

describe("artifact serving", () => {
  let child: ChildProcess;
  let baseUrl: string;
  let artifactDir: string;
  let legacyArtifactDir: string;
  let unrelatedCwd: string;

  beforeAll(async () => {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    artifactDir = join(process.cwd(), ".pi", "web", "artifacts");
    legacyArtifactDir = join(process.cwd(), ".pi-web-uploads", "artifacts");
    unrelatedCwd = await mkdtemp(join(tmpdir(), "pi-web-unrelated-artifacts-"));
    await mkdir(artifactDir, { recursive: true });
    await mkdir(legacyArtifactDir, { recursive: true });
    await mkdir(join(unrelatedCwd, ".pi", "web", "artifacts"), { recursive: true });
    await writeFile(join(artifactDir, "test.png"), Buffer.from("PNG"));
    await writeFile(join(artifactDir, "test.webm"), Buffer.from("WEBM"));
    await writeFile(join(artifactDir, "test.mp3"), Buffer.from("MP3"));
    await mkdir(join(artifactDir, "image-edits", "run-1"), { recursive: true });
    await writeFile(join(artifactDir, "image-edits", "run-1", "output.png"), Buffer.from("NESTED"));
    await writeFile(join(legacyArtifactDir, "legacy.png"), Buffer.from("LEGACY"));
    await writeFile(join(unrelatedCwd, ".pi", "web", "artifacts", "unrelated.txt"), "UNRELATED");

    child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: { ...isolatedAuthEnv(), PI_WEB_MOCK: "1", PI_WEB_DEV: "0", HOST: "127.0.0.1", PORT: String(port), PI_WEB_CWD: process.cwd() },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr?.on("data", (data) => process.stderr.write(data));
    await waitForServer(baseUrl);
  }, 70_000);

  afterAll(async () => {
    child?.kill();
    await rm(join(artifactDir, "test.png"), { force: true });
    await rm(join(artifactDir, "test.webm"), { force: true });
    await rm(join(artifactDir, "test.mp3"), { force: true });
    await rm(join(artifactDir, "e2e-test.png"), { force: true });
    await rm(join(artifactDir, "image-edits"), { recursive: true, force: true });
    await rm(join(legacyArtifactDir, "legacy.png"), { force: true });
    await rm(unrelatedCwd, { recursive: true, force: true });
  });

  it("serves an artifact file without authentication", async () => {
    const res = await fetch(`${baseUrl}/api/artifacts/test.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/png");
    const body = await res.arrayBuffer();
    expect(Buffer.from(body).toString()).toBe("PNG");
  });

  it("serves artifacts from nested folders", async () => {
    const res = await fetch(`${baseUrl}/api/artifacts/image-edits/run-1/output.png`);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("NESTED");
  });

  it("keeps session-scoped artifact URLs and their relative assets on the same session route", async () => {
    const documentUrl = new URL(`${baseUrl}/api/session-artifacts/mock-current/image-edits/run-1/index.html`);
    expect(new URL("./output.png", documentUrl).pathname).toBe("/api/session-artifacts/mock-current/image-edits/run-1/output.png");

    const asset = await fetch(new URL("./output.png", documentUrl));
    expect(asset.status).toBe(200);
    expect(Buffer.from(await asset.arrayBuffer()).toString()).toBe("NESTED");

    const unknownSession = await fetch(`${baseUrl}/api/session-artifacts/unknown-session/test.png`);
    expect(unknownSession.status).toBe(404);
  });

  it("serves preview media with the correct MIME type, byte ranges, and a session preference", async () => {
    const audio = await fetch(`${baseUrl}/api/artifacts/test.mp3`);
    expect(audio.status).toBe(200);
    expect(audio.headers.get("content-type")).toBe("audio/mpeg");

    const video = await fetch(`${baseUrl}/api/artifacts/test.webm?sessionId=unknown-session`, { headers: { range: "bytes=1-2" } });
    expect(video.status).toBe(206);
    expect(video.headers.get("content-type")).toBe("video/webm");
    expect(video.headers.get("accept-ranges")).toBe("bytes");
    expect(video.headers.get("content-range")).toBe("bytes 1-2/4");
    expect(Buffer.from(await video.arrayBuffer()).toString()).toBe("EB");
  });

  it("serves legacy artifacts as a read-only fallback", async () => {
    const res = await fetch(`${baseUrl}/api/artifacts/legacy.png`);
    expect(res.status).toBe(200);
    const body = await res.arrayBuffer();
    expect(Buffer.from(body).toString()).toBe("LEGACY");
  });

  it("does not resolve session-less artifacts from unrelated known workspaces", async () => {
    const created = await fetch(`${baseUrl}/api/sessions/new`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd: unrelatedCwd }),
    });
    expect(created.status).toBe(200);
    await created.json();

    const unscoped = await fetch(`${baseUrl}/api/artifacts/unrelated.txt`);
    expect(unscoped.status).toBe(404);

    const queried = await fetch(`${baseUrl}/api/artifacts/test.png?sessionId=mock-current`);
    expect(queried.status).toBe(200);
    expect(await queried.text()).toBe("PNG");
  });

  it("protects artifacts and diagnostics with the same stored API-token gate", async () => {
    const port = await freePort();
    const authEnv = isolatedAuthEnv();
    const minted = await mintStoredApiToken(new AuthStore(authEnv.PI_WEB_AUTH_STORE!), "artifact gate");
    const tokenChild = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: {
        ...authEnv,
        PI_WEB_MOCK: "1",
        PI_WEB_DEV: "0",
        HOST: "127.0.0.1",
        PORT: String(port),
        PI_WEB_AUTH_POLICY: "authenticated",
        PI_WEB_CWD: process.cwd(),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const tokenBaseUrl = `http://127.0.0.1:${port}`;
    try {
      await waitForCondition(async () =>
        fetch(`${tokenBaseUrl}/api/state`).then(response => response.status === 401).catch(() => false),
      15_000);
      expect((await fetch(`${tokenBaseUrl}/api/artifacts/test.png`)).status).toBe(401);
      expect((await fetch(`${tokenBaseUrl}/api/artifacts/test.png`, {
        headers: { authorization: `Bearer ${minted.secret}` },
      })).status).toBe(200);
      expect((await fetch(`${tokenBaseUrl}/api/session/lifecycle`)).status).toBe(401);
      const diagnostics = await fetch(`${tokenBaseUrl}/api/session/lifecycle`, {
        headers: { authorization: `Bearer ${minted.secret}` },
      });
      expect(diagnostics.status).toBe(200);
      expect(await diagnostics.json()).toMatchObject({ ok: true, liveSessions: expect.any(Array) });
      const validate = (authorization?: string) => nativeFetch(`${tokenBaseUrl}/api/abort`, {
        method: "POST", headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
        body: JSON.stringify({ sessionId: "mock-current", waitFor: "idle" }),
      });
      expect((await validate()).status).toBe(401);
      expect((await validate("Bearer retired-legacy-token")).status).toBe(401);
      const validation = await validate(`Bearer ${minted.secret}`);
      expect(validation.status).toBe(200); // Originless named API clients remain supported.
      expect(await validation.json()).toMatchObject({ ok: true, idle: true });
      await new AuthStore(authEnv.PI_WEB_AUTH_STORE!).update(state => {
        state.apiTokens.find(token => token.id === minted.id)!.revokedAt = Date.now();
      });
      expect((await validate(`Bearer ${minted.secret}`)).status).toBe(401);
    } finally {
      tokenChild.kill();
    }
  }, 25_000);

  it("returns 404 for missing artifacts", async () => {
    const res = await fetch(`${baseUrl}/api/artifacts/does-not-exist.png`);
    expect(res.status).toBe(404);
  });

  it("rejects path traversal attempts", async () => {
    const port = Number(baseUrl.split(":").at(-1));
    // Use raw HTTP to bypass URL normalization that would happen with fetch
    for (const path of [
      "/api/artifacts/..%2fserver.ts",
      "/api/artifacts/..%2F..%2Fserver.ts",
      "/api/artifacts/%2e%2e%2fserver.ts",
    ]) {
      const res = await rawGet(port, path);
      expect(res.status, `expected 400 for traversal: ${path}`).toBe(400);
    }
  });
});

describe("additional API coverage", () => {
  let child: ChildProcess;
  let baseUrl: string;

  beforeAll(async () => {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: { ...isolatedAuthEnv(), PI_WEB_MOCK: "1", PI_WEB_DEV: "0", HOST: "127.0.0.1", PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr?.on("data", (data) => process.stderr.write(data));
    await waitForServer(baseUrl);
  }, 70_000);

  afterAll(() => {
    child?.kill();
  });

  it("state omits retired legacy-token metadata", async () => {
    const state = await (await fetch(`${baseUrl}/api/state`)).json();
    expect(state).not.toHaveProperty("tokenRequired");
  });

  it("offers explicit prompt admission and awaited idle receipts without changing legacy 202", async () => {
    const admitted = await fetch(`${baseUrl}/api/prompt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "slow admission receipt", waitFor: "admission" }),
    });
    expect(admitted.status).toBe(200);
    const receipt = await admitted.json();
    expect(receipt).toMatchObject({ ok: true, admission: "confirmed" });
    expect(receipt).not.toHaveProperty("accepted");
    const messages = await (await fetch(`${baseUrl}/api/messages`)).json();
    expect(JSON.stringify(messages)).not.toContain("pi-web-dispatch");
    const branch = await fetch(`${baseUrl}/api/messages?scope=branch`);
    expect(branch.status).toBe(200);
    expect(await branch.json()).toMatchObject({ ok: true, messages: expect.any(Array) });
    for (const query of ["scope=all", "scope=", "scope=branch&scope=branch"]) {
      expect((await fetch(`${baseUrl}/api/messages?${query}`)).status).toBe(400);
    }
    const idle = await fetch(`${baseUrl}/api/abort`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ waitFor: "idle" }),
    });
    expect(idle.status).toBe(200);
    expect(await idle.json()).toMatchObject({ ok: true, idle: true, pendingMessageCount: null });
    const invalid = await fetch(`${baseUrl}/api/prompt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "must not submit", waitFor: "invalid" }),
    });
    expect(invalid.status).toBe(400);
  });

  it("aborts the current session via POST /api/abort", async () => {
    // Start a slow prompt so the session is streaming
    void fetch(`${baseUrl}/api/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "slow background task" }),
    });

    // Allow the mock to begin streaming
    await new Promise((r) => setTimeout(r, 100));

    const abortRes = await fetch(`${baseUrl}/api/abort`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(abortRes.status).toBe(202);
    const legacyAbort = await abortRes.json();
    expect(legacyAbort.ok).toBe(true);
    expect(legacyAbort).not.toHaveProperty("idle");
    expect(legacyAbort).not.toHaveProperty("pendingMessageCount");

    const state = await (await fetch(`${baseUrl}/api/state`)).json();
    expect(state.isStreaming).toBe(false);
    // Legacy 202 and the SDK streaming flag do not prove that the detached
    // prompt operation has settled. Finish cleanup before later model mutations.
    const settled = await fetch(`${baseUrl}/api/abort`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ waitFor: "idle" }),
    });
    expect(settled.status).toBe(200);
    expect(await settled.json()).toMatchObject({ ok: true, idle: true });
  });

  it("switches model via POST /api/model", async () => {
    const res = await fetch(`${baseUrl}/api/model`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "mock", id: "model", thinkingLevel: "high" }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.model.provider).toBe("mock");
    expect(data.model.id).toBe("model");
    expect(data.thinkingLevel).toBe("high");
  });

  it("rejects /api/model with missing provider or id", async () => {
    const noProvider = await fetch(`${baseUrl}/api/model`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "model" }),
    });
    expect(noProvider.status).toBe(400);

    const noId = await fetch(`${baseUrl}/api/model`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "mock" }),
    });
    expect(noId.status).toBe(400);

    const notFound = await fetch(`${baseUrl}/api/model`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "mock", id: "does-not-exist" }),
    });
    expect(notFound.status).toBe(404);
  });

  it("returns messages for a non-current session via ?sessionId query param", async () => {
    // Open older session to make it non-current first
    await fetch(`${baseUrl}/api/sessions/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "mock-older" }),
    });

    const res = await fetch(`${baseUrl}/api/messages?sessionId=mock-current`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data.messages)).toBe(true);
    // mock-current has initial messages about image attachments
    expect(data.messages.some((m: any) => /image attachments/i.test(m.text))).toBe(true);
  });

  it("references large transcript images and serves authenticated session-scoped bytes lazily", async () => {
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    try {
      expect((await fetch(`${baseUrl}/api/prompt`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: "mock-current", message: "transcript image benchmark" }),
      })).status).toBe(202);
      await waitForCondition(async () => {
        const result = await (await fetch(`${baseUrl}/api/messages?sessionId=mock-current`)).json();
        return result.messages.some((message: any) => message.text === "Image transport fixture complete.");
      });
      const referencedResponse = await fetch(`${baseUrl}/api/messages?sessionId=mock-current`, { headers: { "accept-encoding": "identity" } });
      const referencedText = await referencedResponse.text();
      const referenced = JSON.parse(referencedText);
      const images = referenced.messages.flatMap((message: any) => Array.isArray(message.raw?.content) ? message.raw.content.filter((block: any) => block.type === "image") : []);
      expect(images).toHaveLength(2);
      expect(images.every((image: any) => !Object.hasOwn(image, "data") && image.imageUrl.startsWith("/api/messages/image?"))).toBe(true);
      const inlineResponse = await fetch(`${baseUrl}/api/messages?sessionId=mock-current&images=inline`, { headers: { "accept-encoding": "identity" } });
      const inlineText = await inlineResponse.text();
      const inline = JSON.parse(inlineText);
      const inlineImages = inline.messages.flatMap((message: any) => Array.isArray(message.raw?.content) ? message.raw.content.filter((block: any) => block.type === "image") : []);
      expect(inlineText.length - referencedText.length).toBeGreaterThan(2_700_000);
      for (let index = 0; index < images.length; index++) {
        const imageResponse = await fetch(`${baseUrl}${images[index].imageUrl}`);
        expect(imageResponse.status).toBe(200);
        expect(imageResponse.headers.get("content-type")).toBe("image/png");
        expect(imageResponse.headers.get("cache-control")).toBe("no-store");
        expect(imageResponse.headers.get("x-content-type-options")).toBe("nosniff");
        expect(Buffer.from(await imageResponse.arrayBuffer()).equals(Buffer.from(inlineImages[index].data, "base64"))).toBe(true);
        const wrongSession = new URL(images[index].imageUrl, baseUrl);
        wrongSession.searchParams.set("sessionId", "mock-older");
        expect((await fetch(wrongSession)).status).toBe(404);
      }
      const zipped = await fetch(`${baseUrl}/api/messages?sessionId=mock-current`, { headers: { "accept-encoding": "gzip" } });
      expect(zipped.headers.get("content-encoding")).toBe("gzip");
      expect(zipped.headers.get("vary")).toContain("Accept-Encoding");
      expect(await zipped.json()).toEqual(referenced);
      console.log(`API transcript payload: before inline=${Buffer.byteLength(inlineText)} bytes; after references=${Buffer.byteLength(referencedText)} bytes; gzip=${zipped.headers.get("content-length")} bytes`);
      await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
      expect((await fetch(`${baseUrl}${images[0].imageUrl}`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/messages/image`)).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/messages/image?sessionId=missing&imageId=invalid`)).status).toBe(404);
    } finally {
      await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
    }
  }, 30_000);

  it("returns 404 for unknown sessionId in /api/messages", async () => {
    const res = await fetch(`${baseUrl}/api/messages?sessionId=does-not-exist`);
    expect(res.status).toBe(404);
  });

  it("lists slash commands from web and pi resources", async () => {
    const res = await fetch(`${baseUrl}/api/commands`);
    expect(res.status).toBe(200);
    const data = await res.json();
    const names = data.commands.map((command: any) => command.name);
    expect(names).toContain("reload");
    expect(names).toContain("compact");
    expect(names).toContain("clear");
    expect(names).not.toContain("new-chat");
    expect(names).toContain("mock-extension");
    expect(names).toContain("mock-prompt");
    expect(names).toContain("skill:mock-skill");
  });

  it("executes /help slash command", async () => {
    const res = await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/help" }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.message).toContain("/reload");
    expect(data.message).toContain("/thinking");
    expect(data.message).toContain("/abort");
  });

  it("executes /model <provider/id> slash command to switch model", async () => {
    const res = await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/model mock/model" }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.message).toContain("mock/model");
    expect(data.state.model.provider).toBe("mock");
  });

  it("executes /thinking without args to show current level", async () => {
    const res = await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/thinking" }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.message).toContain("Thinking level:");
    expect(data.message).toContain("Available:");
  });

  it("executes /new slash command to create a fresh session", async () => {
    const stateBefore = await (await fetch(`${baseUrl}/api/state`)).json();
    const res = await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/new" }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.message).toContain("New session");
    // Session id should have changed
    expect(data.state.sessionId).not.toBe(stateBefore.sessionId);
  });

  it("executes /abort slash command", async () => {
    const res = await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/abort" }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).message).toContain("Aborted");
  });
});

describe("Live session lifecycle", () => {
  let child: ChildProcess;
  let baseUrl: string;
  let settingsDir: string;

  beforeAll(async () => {
    settingsDir = await mkdtemp(join(tmpdir(), "pi-web-lifecycle-settings-"));
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: {
        ...isolatedAuthEnv(),
        PI_WEB_MOCK: "1",
        PI_WEB_DEV: "0",
        HOST: "127.0.0.1",
        PORT: String(port),
        PI_WEB_SESSION_IDLE_GRACE_MS: "120",
        PI_WEB_VIEWER_LEASE_GRACE_MS: "80",
        PI_WEB_WS_HEARTBEAT_MS: "50",
        PI_WEB_WS_MAX_MISSED_HEARTBEATS: "1",
        PI_WEB_SETTINGS_FILE: join(settingsDir, "settings.json"),
        PI_WEB_SESSION_UI_STATE_FILE: join(settingsDir, "session-ui-state.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr?.on("data", (data) => process.stderr.write(data));
    await waitForServer(baseUrl);
  }, 20_000);

  afterAll(async () => {
    child?.kill();
    if (settingsDir) await rm(settingsDir, { recursive: true, force: true });
  });

  async function reset() {
    await fetch(`${baseUrl}/api/mock/reset`, { method: "POST" });
  }

  async function lifecycleState() {
    return (await (await fetch(`${baseUrl}/api/mock/live-sessions`)).json()) as {
      liveSessions: Array<{ sessionId: string; viewerLeases: number }>;
      viewerLeases: Array<{ clientId: string; sockets: number }>;
      lifecycle: Array<{ sessionId: string; shutdowns: number; disposes: number }>;
    };
  }

  it("disposes an idle session after its viewer lease is released", async () => {
    await reset();
    const res = await fetch(`${baseUrl}/api/sessions/open`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-pi-web-client-id": "lease-test" },
      body: JSON.stringify({ sessionId: "mock-older", clientId: "lease-test" }),
    });
    expect(res.status).toBe(200);

    const leased = await lifecycleState();
    expect(leased.liveSessions.some((item) => item.sessionId === "mock-older" && item.viewerLeases === 1)).toBe(true);

    await waitForCondition(async () => {
      const state = await lifecycleState();
      const olderLive = state.liveSessions.some((item) => item.sessionId === "mock-older");
      const lifecycle = state.lifecycle.find((item) => item.sessionId === "mock-older");
      return !olderLive && Boolean(lifecycle && lifecycle.shutdowns >= 1 && lifecycle.disposes >= 1);
    }, 3_000);

    const state = await lifecycleState();
    expect(state.liveSessions.some((item) => item.sessionId === "mock-current")).toBe(true);
  }, 10_000);

  it("terminates stale WebSockets with missed heartbeats and releases their session lease", async () => {
    await reset();
    const opened = await fetch(`${baseUrl}/api/sessions/open`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-pi-web-client-id": "heartbeat-test" },
      body: JSON.stringify({ sessionId: "mock-older", clientId: "heartbeat-test" }),
    });
    expect(opened.status).toBe(200);

    let replyToPings = true;
    let acknowledgedPings = 0;
    const ws = await mockWebSocket(baseUrl, "sessionId=mock-older&clientId=heartbeat-test", { autoPong: false });
    const closed = new Promise<void>((resolve) => ws.once("close", resolve));
    ws.on("ping", () => {
      if (!replyToPings) return;
      acknowledgedPings += 1;
      ws.pong();
    });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.on("message", (data) => {
          const msg = JSON.parse(String(data));
          if (msg.type === "hello") resolve();
        });
        ws.on("error", reject);
      });
      await waitForCondition(() => acknowledgedPings >= 2);

      const leased = await lifecycleState();
      expect(leased.liveSessions.some((item) => item.sessionId === "mock-older" && item.viewerLeases === 1)).toBe(true);
      expect(leased.viewerLeases.some((item) => item.clientId === "heartbeat-test" && item.sockets === 1)).toBe(true);

      replyToPings = false;
      let expiryTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          closed,
          new Promise<void>((_resolve, reject) => {
            expiryTimeout = setTimeout(() => reject(new Error("WebSocket was not closed by heartbeat")), 3_000);
          }),
        ]);
      } finally {
        if (expiryTimeout) clearTimeout(expiryTimeout);
      }

      await waitForCondition(async () => {
        const state = await lifecycleState();
        const olderLive = state.liveSessions.some((item) => item.sessionId === "mock-older");
        const lifecycle = state.lifecycle.find((item) => item.sessionId === "mock-older");
        return !olderLive && Boolean(lifecycle && lifecycle.shutdowns >= 1 && lifecycle.disposes >= 1);
      }, 3_000);
    } finally {
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.terminate();
    }
  }, 10_000);
});

describe("session cookie transport security", () => {
  it.each([
    {
      label: "keeps the default loopback launch usable over plain HTTP",
      declareOrigin: false,
      requestHost: undefined,
      proxyPeers: undefined,
      secure: false,
    },
    {
      label: "defaults to Secure for a public request Host when the origin is absent",
      declareOrigin: false,
      requestHost: "pi.example.test",
      proxyPeers: undefined,
      secure: true,
    },
    {
      label: "stays Secure when a trusted proxy rewrites Host to loopback",
      declareOrigin: false,
      requestHost: undefined,
      proxyPeers: "127.0.0.1",
      secure: true,
    },
    {
      label: "permits non-Secure cookies for an explicitly declared HTTP loopback origin",
      declareOrigin: true,
      requestHost: undefined,
      proxyPeers: undefined,
      secure: false,
    },
    {
      label: "permits an explicit HTTP hostname without a silent sign-in loop",
      declareOrigin: "lan",
      requestHost: "devbox",
      proxyPeers: undefined,
      secure: false,
    },
  ])("$label", async ({ declareOrigin, requestHost, proxyPeers, secure }) => {
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const env = isolatedAuthEnv();
    const fixtureHome = env.PI_WEB_HOME!;
    delete env.PI_WEB_AUTH_ORIGIN;
    if (declareOrigin)
      env.PI_WEB_AUTH_ORIGIN = declareOrigin === "lan"
        ? `http://devbox:${port}`
        : origin;
    const store = new AuthStore(env.PI_WEB_AUTH_STORE!);
    await store.update((state) => {
      state.config = { policy: "authenticated", methods: ["external"] };
    });
    const child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: {
        ...env,
        PI_WEB_MOCK: "1",
        PI_WEB_DEV: "0",
        HOST: "127.0.0.1",
        PORT: String(port),
        PI_WEB_AUTH_MODE: "external",
        PI_WEB_AUTH_POLICY: "authenticated",
        PI_WEB_AUTH_TRUSTED_HEADER: "x-test-user",
        // Trusted-header identity needs an allowed hostname (DNS rebinding
        // defence). This case tests cookie flags, not hostname policy.
        ...(requestHost === "pi.example.test" ? { PI_WEB_ALLOWED_HOSTS: "pi.example.test" } : {}),
        ...(proxyPeers ? { PI_WEB_AUTH_PROXY_PEERS: proxyPeers } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const headers = {
      ...(requestHost ? { host: requestHost } : {}),
      "x-test-user": "cookie-owner",
      "x-pi-web-client-id": "synthetic-cookie-client",
    };
    try {
      await waitForCondition(async () => {
        try {
          return (await rawGet(port, "/api/state", headers)).status === 200;
        } catch {
          return false;
        }
      }, 15_000);
      const response = await rawGet(port, "/api/state", headers);
      expect(response.status).toBe(200);
      if (requestHost) {
        const rebinding = await rawGet(port, "/api/state", { ...headers, host: "attacker.example" });
        expect(rebinding.status).toBe(403);
        expect(rebinding.headers["set-cookie"]).toBeUndefined();
      }
      const setCookie = response.headers["set-cookie"]?.join("; ") || "";
      expect(setCookie).toContain("pi_web_session=");
      if (secure) expect(setCookie).toMatch(/;\s*Secure(?:;|$)/i);
      else expect(setCookie).not.toMatch(/;\s*Secure(?:;|$)/i);
    } finally {
      await stopOwnedChild(child);
      await rm(fixtureHome, { recursive: true, force: true });
    }
  }, 25_000);
});

describe("WebSocket authentication", () => {
  it("revokes a browser-session socket on sign-out-all and permits a fresh authenticated reconnect", async () => {
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const authEnv = isolatedAuthEnv();
    await new AuthStore(authEnv.PI_WEB_AUTH_STORE!).update((state) => {
      state.config = { policy: "authenticated", methods: ["external"] };
    });
    const child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: {
        ...authEnv,
        PI_WEB_MOCK: "1",
        PI_WEB_DEV: "0",
        HOST: "127.0.0.1",
        PORT: String(port),
        PI_WEB_AUTH_MODE: "external",
        PI_WEB_AUTH_POLICY: "authenticated",
        PI_WEB_AUTH_ORIGIN: origin,
        PI_WEB_AUTH_TRUSTED_HEADER: "x-test-user",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const authenticate = async () => {
      const response = await fetch(`${origin}/api/state`, {
        headers: {
          "x-test-user": "socket-owner",
          "x-pi-web-client-id": "browser",
        },
      });
      expect(response.status).toBe(200);
      return response.headers.get("set-cookie")!.split(";")[0];
    };
    const openSocket = async (cookie: string) => {
      const ticketResponse = await fetch(`${origin}/api/ws-ticket`, {
        method: "POST",
        headers: {
          cookie,
          origin,
          "x-pi-web-client-id": "browser",
        },
      });
      expect(ticketResponse.status).toBe(201);
      const { ticket } = await ticketResponse.json() as { ticket: string };
      return new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(
          `${origin.replace("http:", "ws:")}/ws?ticket=${encodeURIComponent(ticket)}`,
          { origin, headers: { cookie } },
        );
        ws.once("message", () => resolve(ws));
        ws.once("error", reject);
      });
    };
    try {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        try {
          const ready = await fetch(`${origin}/api/state`, {
            headers: {
              "x-test-user": "socket-owner",
              "x-pi-web-client-id": "browser",
            },
          });
          if (ready.ok) break;
        } catch { /* retry */ }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const cookie = await authenticate();
      const ws = await openSocket(cookie);
      const closed = new Promise<number>((resolve) =>
        ws.once("close", (code) => resolve(code)),
      );
      const revoke = await fetch(`${origin}/api/auth/sessions`, {
        method: "DELETE",
        headers: {
          cookie,
          origin,
          "content-type": "application/json",
          "x-pi-web-client-id": "browser",
        },
        body: "{}",
      });
      expect(revoke.status).toBe(200);
      await expect(Promise.race([
        closed,
        new Promise<number>((_resolve, reject) => setTimeout(() => reject(new Error("Socket was not revoked")), 10_000)),
      ])).resolves.toBe(1008);

      const reconnected = await openSocket(await authenticate());
      reconnected.close();
    } finally {
      await stopOwnedChild(child);
      await rm(authEnv.PI_WEB_HOME!, { recursive: true, force: true });
    }
  }, 25_000);

  it("requires a stored API token and accepts its Bearer exchange without an Origin header", async () => {
    const port = await freePort();
    const authEnv = isolatedAuthEnv();
    const minted = await mintStoredApiToken(new AuthStore(authEnv.PI_WEB_AUTH_STORE!), "websocket");
    const tokenChild = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: {
        ...authEnv,
        PI_WEB_MOCK: "1",
        PI_WEB_DEV: "0",
        HOST: "127.0.0.1",
        PORT: String(port),
        PI_WEB_AUTH_POLICY: "authenticated",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const base = `http://127.0.0.1:${port}`;
    try {
      await waitForCondition(async () =>
        fetch(`${base}/api/state`).then(response => response.status === 401).catch(() => false),
      15_000);
      await expect(new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        ws.on("unexpected-response", (_request, response) => {
          expect(response.statusCode).toBe(401);
          ws.terminate();
          resolve();
        });
        ws.on("open", () => {
          ws.terminate();
          reject(new Error("WebSocket should have been rejected"));
        });
        ws.on("error", reject);
      })).resolves.toBeUndefined();

      const ticketResponse = await fetch(`${base}/api/ws-ticket`, {
        method: "POST",
        headers: { authorization: `Bearer ${minted.secret}` },
      });
      expect(ticketResponse.status).toBe(201);
      const { ticket } = await ticketResponse.json() as { ticket: string };
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${encodeURIComponent(ticket)}`, {
          origin: base,
        });
        ws.on("message", data => {
          expect(JSON.parse(String(data)).type).toBe("hello");
          ws.close();
          resolve();
        });
        ws.on("error", reject);
      });
    } finally {
      tokenChild.kill();
    }
  }, 25_000);

  it("requires a ticket and sends session info for an open-policy mock WebSocket", async () => {
    const port = await freePort();
    const noTokenChild = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: { ...isolatedAuthEnv(), PI_WEB_MOCK: "1", PI_WEB_DEV: "0", HOST: "127.0.0.1", PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      await waitForServer(`http://127.0.0.1:${port}`);
      await expect(new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });
        ws.on("unexpected-response", (_req, response) => {
          expect(response.statusCode).toBe(401);
          ws.terminate();
          resolve();
        });
        ws.on("open", () => reject(new Error("WebSocket without a ticket should be rejected")));
        ws.on("error", reject);
      })).resolves.toBeUndefined();

      const ws = await mockWebSocket(`http://127.0.0.1:${port}`);
      await new Promise<void>((resolve, reject) => {
        ws.on("message", (data) => {
          const msg = JSON.parse(String(data));
          expect(msg.type).toBe("hello");
          expect(msg.sessionId).toBeTruthy();
          expect(msg.model).toBeTruthy();
          ws.close();
          resolve();
        });
        ws.on("error", reject);
      });
    } finally {
      noTokenChild.kill();
    }
  }, 25_000);
});
