import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createPromptPresentationStore } from "../server/session/promptPresentationStore.js";
import { preparePromptPresentation } from "../server/session/promptPresentation.js";
import { isolatedAuthEnv } from "./auth-isolation.js";
import { AuthStore } from "../server/auth/kernel.js";
import { mintStoredApiToken } from "./auth-fixture.js";

/** Real HTTP app, real SDK, trusted test extension, no provider calls or ambient
 * credentials. This is intentionally not PI_WEB_MOCK: it exercises the actual
 * bridge grant, authentication, route, service and custom-message ingestion path.
 */
describe("typed peer-message HTTP integration", () => {
  let child: ChildProcess;
  let dir: string;
  let home: string;
  let base: string;
  let output = "";
  let sessionId: string;
  let token: string | undefined;
  async function request(path: string, body?: unknown) {
    return fetch(base + path, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }), signal: AbortSignal.timeout(5000) });
  }
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "pi-web-peer-http-"));
    const env = isolatedAuthEnv(); home = env.PI_WEB_HOME!;
    // Never let a missing test command fall through to a real authenticated model.
    for (const key of Object.keys(env)) if (key.endsWith("_API_KEY") || key.endsWith("_TOKEN") || key.startsWith("AWS_") || key === "GOOGLE_APPLICATION_CREDENTIALS") delete env[key];
    const agent = join(dir, "agent");
    await mkdir(join(agent, "extensions"), { recursive: true });
    await writeFile(join(agent, "extensions", "peer-probe.ts"), `
      import { writeFileSync } from "node:fs";
      export default function(pi) {
        const whitespaceInputs = [];
        pi.on("input", event => {
          if (event.text.startsWith("[pi-web-dispatch:12345678-1234-1234-1234-123456789abc]")) {
            whitespaceInputs.push(event.text);
            return { action: "handled" };
          }
        });
        pi.registerCommand("presentation-noop", { description: "Offline handled prompt", handler: async () => {} });
        pi.registerCommand("presentation-probe", { description: "Presentation transport probe", handler: async (_args, ctx) => {
          const client = ctx.ui.web.createApiClient({ name: "presentation-probe", scopes: ["sessions.write"] });
          try {
            const presentation = { label: "Assigned task", body: "/presentation-noop" };
            const response = await client.request("POST", "/api/prompt", { body: { message: "/presentation-noop", presentation, waitFor: "admission" } });
            const forged = await client.request("POST", "/api/prompt", { body: { message: "/presentation-noop", presentation: { ...presentation, sourceSessionId: "forged" } } });
            const mismatch = await client.request("POST", "/api/prompt", { body: { message: "/presentation-noop", presentation: { ...presentation, body: "unrelated harmless text" } } });
            const preview = await client.request("POST", "/api/prompt", { body: { message: "/presentation-noop", presentation: { ...presentation, preview: "forged preview" } } });
            const whitespace = [];
            for (const task of ["whitespace-probe-task\\n", "  whitespace-probe-task \\t "]) {
              const message = "[pi-web-dispatch:12345678-1234-1234-1234-123456789abc]\\n\\n" + task;
              const trimmed = await client.request("POST", "/api/prompt", { body: { message, presentation: { label: "Assigned task", body: task.trimEnd() }, mode: "steer", waitFor: "admission" } });
              const invalid = await client.request("POST", "/api/prompt", { body: { message, presentation: { label: "Assigned task", body: task }, mode: "steer", waitFor: "admission" } });
              whitespace.push({ status: trimmed.status, admission: (await trimmed.json()).admission, sdkInput: whitespaceInputs.at(-1), expectedInput: message.trim(), invalidStatus: invalid.status });
            }
            writeFileSync(process.env.PRESENTATION_PROBE_RESULT, JSON.stringify({ status: response.status, body: await response.json(), forgedStatus: forged.status, mismatchStatus: mismatch.status, previewStatus: preview.status, whitespace, whitespaceInputCount: whitespaceInputs.length }));
          } catch (error) { writeFileSync(process.env.PRESENTATION_PROBE_RESULT, JSON.stringify({ error: String(error) })); }
          finally { client.dispose(); }
        } });
        pi.registerCommand("peer-probe", { description: "Offline transport integration probe", handler: async (_args, ctx) => {
          let client;
          try {
            client = ctx.ui.web.createApiClient({ name: "test-probe", scopes: ["sessions.message"] });
            const response = await client.request("POST", "/api/session/message", { body: {
              deliveryId: "12345678-1234-1234-1234-123456789abc", label: "notice", message: "/literal heads-up", wake: false
            } });
            writeFileSync(process.env.PEER_PROBE_RESULT, JSON.stringify({ status: response.status, body: await response.json() }));
          } catch (error) { writeFileSync(process.env.PEER_PROBE_RESULT, JSON.stringify({ error: String(error) })); }
          finally { client?.dispose(); }
        } });
      }
    `);
    const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
    const address = listener.address(); if (!address || typeof address === "string") throw new Error("no test port");
    const port = address.port; await new Promise<void>(resolve => listener.close(() => resolve()));
    base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      env: { ...env, NODE_ENV: "test", PI_WEB_MOCK: "0", PI_WEB_DEV: "0", PI_OFFLINE: "1", HOME: dir, PI_CODING_AGENT_DIR: agent, PI_WEB_CWD: dir, HOST: "127.0.0.1", PORT: String(port), PI_WEB_SESSION_UI_STATE_FILE: join(dir, "ui-state.json"), PEER_PROBE_RESULT: join(dir, "result.json"), PRESENTATION_PROBE_RESULT: join(dir, "presentation.json") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", data => { output = (output + data).slice(-10_000); });
    child.stderr?.on("data", data => { output = (output + data).slice(-10_000); });
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try { const response = await request("/api/state"); if (response.ok) { sessionId = (await response.json()).sessionId; token = (await mintStoredApiToken(new AuthStore(env.PI_WEB_AUTH_STORE!), "peer-http-fixture")).secret; return; } } catch {}
      if (child.exitCode !== null) throw new Error(`Test app exited: ${output}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Test app startup timeout: ${output}`);
  }, 70_000);
  afterAll(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit"); child.kill("SIGTERM");
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2000))]);
      if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; }
    }
    if (dir) await rm(dir, { recursive: true, force: true });
    if (home) await rm(home, { recursive: true, force: true });
  });

  it("ordinary API-token callers cannot attach prompt provenance", async () => {
    const response = await request("/api/prompt", { sessionId, message: "must not run", presentation: { label: "Assigned task", body: "must not run" } });
    expect(response.status).toBe(403);
    expect((await (await request(`/api/messages?sessionId=${sessionId}`)).json()).messages.some((message: any) => message.text === "must not run")).toBe(false);
  });

  it("accepts bounded presentation only from a scoped extension and rejects JSON sender fields", async () => {
    expect((await request("/api/prompt", { sessionId, message: "/presentation-probe" })).status).toBe(202);
    let result: any;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try { result = JSON.parse(await readFile(join(dir, "presentation.json"), "utf8")); break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    expect(result).toMatchObject({ status: 200, body: { admission: "confirmed" }, forgedStatus: 400, mismatchStatus: 400, previewStatus: 400, whitespaceInputCount: 2 });
    expect(result.whitespace).toHaveLength(2);
    for (const receipt of result.whitespace) {
      expect(receipt).toMatchObject({ status: 200, admission: "confirmed", invalidStatus: 400 });
      expect(receipt.sdkInput).toBe(receipt.expectedInput);
      expect(receipt.sdkInput).toMatch(/^\[pi-web-dispatch:12345678-1234-1234-1234-123456789abc\]\n\n/);
    }
  });

  it("server-only metadata is absent from UI-state GET and live broadcasts without revision or backup churn", async () => {
    const initial = (await (await request("/api/session-ui-state")).json()).sessionUiState;
    const ticketResponse = await request("/api/ws-ticket", {});
    expect(ticketResponse.status).toBe(201);
    const { ticket } = await ticketResponse.json();
    const ws = new WebSocket(`${base.replace(/^http/, "ws")}/ws?ticket=${encodeURIComponent(ticket)}`, { origin: base });
    const messages: any[] = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    try {
      await once(ws, "open");
      await vi.waitFor(() => expect(messages.some(message => message.type === "hello")).toBe(true));
      const snapshot = async () => Promise.all((await readdir(dir)).filter(name => name === "ui-state.json" || name.startsWith("ui-state.json.bak-") || name === "ui-state.json.history.json").sort().map(async name => [name, await readFile(join(dir, name), "utf8")]));
      const before = await snapshot();
      const store = createPromptPresentationStore(join(dir, "ui-state.json.prompt-presentations"));
      const record = { ...preparePromptPresentation("retention-only", { label: "Task", body: "retention-only", sourceSessionId: sessionId })!.descriptor, sessionId, entryId: "retention-test" };
      await store.save(record);
      const after = (await (await request("/api/session-ui-state")).json()).sessionUiState;
      expect(after).toEqual(initial);
      expect(after).not.toHaveProperty("promptPresentations");
      expect(await snapshot()).toEqual(before);
      expect(messages.filter(message => message.type === "session_ui_state_changed")).toHaveLength(0);
      const patched = await fetch(base + "/api/session-ui-state", { method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: after.revision, promptPresentations: [] }), signal: AbortSignal.timeout(5000) });
      expect(patched.status).toBe(200);
      await vi.waitFor(() => expect(messages.some(message => message.type === "session_ui_state_changed")).toBe(true));
      for (const message of messages) if (message.sessionUiState) expect(message.sessionUiState).not.toHaveProperty("promptPresentations");
      expect(JSON.stringify(messages)).not.toContain("retention-only");
      expect(await store.read(sessionId)).toEqual([record]);
    } finally { ws.terminate(); }
  });

  it("ordinary API-token callers cannot impersonate agents", async () => {
    const response = await request("/api/session/message", { sessionId, deliveryId: "12345678-1234-1234-1234-123456789abc", label: "notice", message: "forged", wake: false, senderSessionId: "another-agent" });
    expect(response.status).toBe(403);
  });

  it("a server-bound scoped client sends a typed idle notice without starting a model turn", async () => {
    const commands = await (await request(`/api/commands?sessionId=${sessionId}`)).json();
    expect(JSON.stringify(commands)).toContain("peer-probe");
    const response = await request("/api/prompt", { sessionId, message: "/peer-probe" });
    expect(response.status).toBe(202);
    let result: any;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try { result = JSON.parse(await readFile(join(dir, "result.json"), "utf8")); break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    expect(result).toMatchObject({ status: 202, body: { state: "queued", messageId: "12345678-1234-1234-1234-123456789abc" } });
    const { messages } = await (await request(`/api/messages?sessionId=${sessionId}&scope=branch`)).json();
    expect(messages).toContainEqual(expect.objectContaining({ role: "custom", customType: "agent-message", details: expect.objectContaining({ senderSessionId: sessionId, presentation: expect.objectContaining({ badge: "Notice" }) }), raw: expect.objectContaining({ content: expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining(`[Agent ${sessionId} · notice`) })]) }) }));
    expect(messages.filter((message: any) => message.role === "assistant")).toHaveLength(0);
    const state = await (await request(`/api/state?sessionId=${sessionId}`)).json();
    expect(state.runtime.isRunning).toBe(false);
  });
});
