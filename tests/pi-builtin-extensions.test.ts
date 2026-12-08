import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { PiSessionFactory } from "../server/session/piFactory.js";
import { mapPiEvent } from "../server/session/piEventMap.js";

const textServer = fileURLToPath(new URL("./fixtures/mcp-text-server.mjs", import.meta.url));
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.unstubAllEnvs(); });

/** A real Pi session through pi-web's factory: real loader, real built-in extensions, no model calls. */
async function realSession(agentFiles: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-web-builtins-"));
  const agentDir = join(root, "agent"); const cwd = join(root, "workspace");
  await mkdir(agentDir); await mkdir(cwd);
  for (const [name, value] of Object.entries(agentFiles)) await writeFile(join(agentDir, name), JSON.stringify(value));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  await modelRuntime.setRuntimeApiKey("openai", "offline-test-key");
  const factory = new PiSessionFactory({
    noSession: true, modelRuntime, additionalExtensionPaths: () => [], sessionCwd: (manager) => manager.getCwd(), rememberCwd() {},
    readSession: async () => { throw new Error("not used"); },
  });
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const { session } = await factory.create({ cwd });
  info.mockRestore();
  const raw = session as any;
  cleanups.push(async () => { raw.dispose?.(); await rm(root, { recursive: true, force: true }); });
  return { raw, loader: factory.loaderFor(session)! };
}

describe("Pi's built-in extensions in pi-web sessions", () => {
  it("loads them without changing an unconfigured session's tools or prompt", async () => {
    const { raw, loader } = await realSession();
    const extensions = loader.getExtensions();
    expect(extensions.errors).toEqual([]);
    expect(extensions.extensions.map((extension) => extension.path)).toEqual(expect.arrayContaining(["builtin:codemode", "builtin:tool-search", "builtin:mcp"]));
    // Registered, so a setting or an MCP server can turn them on, but not handed to the model.
    expect(raw.getAllTools().map((tool: { name: string }) => tool.name)).toEqual(expect.arrayContaining(["codemode", "tool_search"]));
    expect([...raw.getActiveToolNames()].sort()).toEqual(["bash", "edit", "read", "sessions_read", "write"]);
    // The model sees exactly what it sees in a session with all three turned off.
    const without = (await realSession({ "settings.json": { extensions: ["-builtin:codemode", "-builtin:tool-search", "-builtin:mcp"] } })).raw;
    const sameWorkspace = (prompt: string) => prompt.replace(/pi-web-builtins-\w+/g, "ROOT");
    expect(sameWorkspace(raw.systemPrompt)).toBe(sameWorkspace(without.systemPrompt));
    expect([...raw.getActiveToolNames()].sort()).toEqual([...without.getActiveToolNames()].sort());
  });

  it("follows Pi's own settings for turning one off", async () => {
    const { loader } = await realSession({ "settings.json": { extensions: ["-builtin:mcp"] } });
    const paths = loader.getExtensions().extensions.map((extension) => extension.path);
    expect(paths).toContain("builtin:codemode");
    expect(paths).not.toContain("builtin:mcp");
  });

  it("runs a tool from a server in mcp.json through the real agent loop", async () => {
    const { raw } = await realSession({ "mcp.json": { mcpServers: { text: { command: process.execPath, args: [textServer], exposure: "direct" } } } });
    await raw.bindExtensions({}); // session_start connects the configured servers
    await vi.waitFor(() => expect(raw.getActiveToolNames()).toContain("mcp__text__reverse"), { timeout: 10_000 });
    let turn = 0;
    raw.agent.streamFunction = () => {
      turn++;
      const stream = createAssistantMessageEventStream();
      const model = raw.model;
      const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
      const base = { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), usage };
      const message = turn === 1
        ? { ...base, content: [{ type: "toolCall", id: "call-1", name: "mcp__text__reverse", arguments: { text: "abc" } }], stopReason: "toolUse" }
        : { ...base, content: [{ type: "text", text: "done" }], stopReason: "stop" };
      queueMicrotask(() => stream.push({ type: "done", reason: message.stopReason, message } as any));
      return stream;
    };
    const wire: string[] = [];
    raw.subscribe((event: any) => { const mapped = mapPiEvent(event); if (mapped.kind === "event" && mapped.event.type.startsWith("tool_execution")) wire.push(`${mapped.event.type}:${(mapped.event as any).toolName}`); });
    await raw.prompt("reverse abc");
    const result = raw.messages.find((message: any) => message.role === "toolResult");
    expect(result).toMatchObject({ toolName: "mcp__text__reverse", isError: false, content: [{ type: "text", text: "cba" }] });
    expect(wire).toEqual(expect.arrayContaining(["tool_execution_start:mcp__text__reverse", "tool_execution_end:mcp__text__reverse"]));
  }, 30_000);
});
