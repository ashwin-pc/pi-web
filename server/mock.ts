import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { PiWebSettingsRegistration } from "../src/extensions.js";
import type { PiWebSession, PiWebSessionInfo } from "./types.js";
import { projectCommittedMessage } from "./session/projection.js";
import { mapPiEvent } from "./session/piEventMap.js";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import websiteWorkflowExtension from "./fixtures/websiteWorkflowExtension.js";
import recommendedAddonsExtension from "./fixtures/recommendedAddonsExtension.js";

export const streamingMarkdownFixtureBlocks = [
  [
    "# Streaming renderer benchmark\n\n",
    "This deliberately long response mixes **strong emphasis**, _italics_, `inline code`, and a [reference link][guide] while syntax arrives in incomplete fragments. ",
    "The renderer must keep ordinary prose readable, preserve punctuation, and avoid executing unsafe markup.\n\n",
    Array.from({ length: 18 }, (_, index) => `Paragraph ${index + 1} explains a realistic implementation detail with enough repeated prose to exercise incremental parsing, layout, selection stability, and scrolling under sustained output. The value \`${index * 17}\` is deterministic.`).join("\n\n"),
    "\n\n## Comparison table\n\n| Mode | Update policy | Expected result |\n|---|---:|---|\n| Plain text | every delta | correct final text |\n| Batched markdown | bounded cadence | equivalent rendered DOM |\n\n",
    "```ts\nexport function accumulate(chunks: string[]) {\n  return chunks.reduce((text, chunk) => text + chunk, \"\");\n}\n\nconst unsafe = \"<script>window.__streamingUnsafe = true</script>\";\n```\n\n",
    "> A block quote can start before its closing reference definition appears.\n\n",
    "<script>window.__streamingUnsafe = true</script><img src=x onerror=\"window.__streamingUnsafe = true\">\n\n",
    "[guide]: https://example.com/streaming \"Streaming guide\"\n",
  ].join(""),
  [
    "## After the tool call\n\n",
    "The second content block verifies independent content indexes and finalization after interleaving. The earlier selection should survive while this tail changes.\n\n",
    "```mermaid\ngraph LR\n  Delta --> Batch\n  Batch --> Markdown\n```\n\n",
    "```html-preview\n<style>body{font:14px system-ui}.ok{color:green}</style><p class=\"ok\">Sandboxed preview</p><script>document.body.dataset.ready='yes'</script>\n```\n\n",
    Array.from({ length: 12 }, (_, index) => `- Item ${index + 1}: a paced or bursty fragment with **formatting ${index + 1}** and [the shared reference][guide].`).join("\n"),
    "\n\nFinal line confirms every pending batch is flushed before settlement.\n\n[guide]: https://example.com/streaming\n",
  ].join(""),
] as const;

function streamingFixtureChunks(text: string, large = false) {
  const widths = large ? [97, 211, 53, 389, 144, 610] : [1, 2, 5, 3, 13, 8, 21, 34, 7, 55];
  const chunks: string[] = [];
  for (let offset = 0, index = 0; offset < text.length; index += 1) {
    const width = widths[index % widths.length]!;
    chunks.push(text.slice(offset, offset + width));
    offset += width;
  }
  return chunks;
}

function largeStreamingMarkdownFixtureBlocks() {
  const prose = Array.from({ length: 320 }, (_, index) => `Stress paragraph ${index + 1} carries realistic prose about rendering, reconciliation, layout, and responsiveness. It includes deterministic value ${index * 31}, **emphasis**, and a [late reference][stress-ref].`).join("\n\n");
  const code = Array.from({ length: 900 }, (_, index) => `const benchmarkValue${index} = ${index} * 31;`).join("\n");
  const table = Array.from({ length: 420 }, (_, index) => `| Row ${index + 1} | ${index * 7} | deterministic table payload |`).join("\n");
  return [
    `${streamingMarkdownFixtureBlocks[0]}\n\n## Large prose stress\n\n${prose}\n\n[stress-ref]: https://example.com/stress\n`,
    `${streamingMarkdownFixtureBlocks[1]}\n\n## Large code and table stress\n\n\`\`\`ts\n${code}\n\`\`\`\n\n| Entry | Value | Note |\n|---|---:|---|\n${table}\n`,
  ] as const;
}

interface MockSessionOptions {
  piCwd: string;
  broadcast(value: unknown): void;
  isCurrentSession(session: PiWebSession): boolean;
  currentState(): unknown;
}

export function createMockHarness(options: MockSessionOptions) {
  const { piCwd, broadcast, isCurrentSession, currentState } = options;
  const mockModel = { provider: "mock", id: "model", name: "Mock Model", reasoning: true, contextWindow: 128000, maxTokens: 4096 };

  function initialMockSessions(): PiWebSessionInfo[] {
    return [
      {
        id: "mock-current",
        path: join(piCwd, ".mock-sessions/current.jsonl"),
        name: "Current mock session",
        firstMessage: "Can you add image attachments?",
        created: new Date("2026-05-01T10:00:00Z"),
        modified: new Date("2026-05-07T10:00:00Z"),
        messageCount: 2,
        allMessagesText: "Can you add image attachments?",
        cwd: piCwd,
      },
      {
        id: "mock-older",
        path: join(piCwd, ".mock-sessions/older.jsonl"),
        name: "Older mock session",
        firstMessage: "Review the mobile composer layout",
        created: new Date("2026-05-01T09:00:00Z"),
        modified: new Date("2026-05-06T09:00:00Z"),
        messageCount: 4,
        allMessagesText: "Review the mobile composer layout",
        cwd: piCwd,
      },
    ];
  }

  const mockSessions: PiWebSessionInfo[] = initialMockSessions();
  const mockLifecycle = new Map<string, { shutdowns: number; disposes: number }>();
  let mockGeneration = 0;
  let websiteWorkflowExtensionEnabled = false;
  let recommendedAddonsExtensionEnabled = false;
  let settingsSchemas: PiWebSettingsRegistration[] = [];

  function setSettingsSchemas(schemas: unknown) {
    settingsSchemas = Array.isArray(schemas) ? schemas.slice(0, 64) : [];
  }

  function setWebsiteWorkflowExtensionEnabled(enabled: boolean) {
    websiteWorkflowExtensionEnabled = enabled;
  }

  function setRecommendedAddonsExtensionEnabled(enabled: boolean) {
    recommendedAddonsExtensionEnabled = enabled;
  }

  function lifecycleFor(id: string) {
    let stats = mockLifecycle.get(id);
    if (!stats) {
      stats = { shutdowns: 0, disposes: 0 };
      mockLifecycle.set(id, stats);
    }
    return stats;
  }

  function resetMockSessions() {
    mockGeneration += 1;
    mockSessions.splice(0, mockSessions.length, ...initialMockSessions());
    mockLifecycle.clear();
  }

  function getMockLifecycle() {
    return Array.from(mockLifecycle.entries()).map(([sessionId, stats]) => ({ sessionId, ...stats }));
  }

  function initialMessages(path: string): unknown[] {
    return path === mockSessions[1].path
      ? [
        { role: "user", content: "Review the mobile composer layout", timestamp: "2026-05-06T09:00:00Z" },
        { role: "assistant", content: "Resumed older session.", usage: { input: 4200, output: 320, cacheRead: 1200, cacheWrite: 0, cost: { total: 0.018 } }, timestamp: "2026-05-06T09:01:00Z" },
      ]
      : [
        { role: "user", content: "Can you add image attachments?", timestamp: "2026-05-07T10:00:00Z" },
        { role: "assistant", content: ("## Image attachment support\n\nImage attachment support is **enabled**.\n\n- Upload images\n- Preview images\n\n```ts\nconst enabled = true;\n```\n\n").repeat(18), usage: { input: 18600, output: 3400, cacheRead: 9200, cacheWrite: 800, cost: { total: 0.092 } }, timestamp: "2026-05-07T10:01:00Z" },
      ];
  }

  function textFromMockContent(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map((part) => {
      if (!part || typeof part !== "object") return "";
      const value = part as Record<string, unknown>;
      return value.type === "text" && typeof value.text === "string" ? value.text : "";
    }).filter(Boolean).join("\n");
  }

  function createInitialEntries(path: string) {
    const deepTreeDepth = Number(process.env.PI_WEB_MOCK_DEEP_TREE_DEPTH || 0);
    if (deepTreeDepth > 0 && path === mockSessions[0].path) {
      return Array.from({ length: deepTreeDepth }, (_, index): any => ({
        type: "message",
        id: `mock-deep-${index}`,
        parentId: index === 0 ? null : `mock-deep-${index - 1}`,
        timestamp: new Date(Date.UTC(2026, 4, 7, 10, 0, index)).toISOString(),
        message: { role: index % 2 === 0 ? "user" : "assistant", content: `Deep mock entry ${index}` },
      }));
    }
    const [first, second] = initialMessages(path) as Array<Record<string, unknown>>;
    const entries: any[] = [
      { type: "message", id: "mock-u1", parentId: null, timestamp: String(first.timestamp), message: first },
      { type: "message", id: "mock-a1", parentId: "mock-u1", timestamp: String(second.timestamp), message: second },
    ];
    if (path === mockSessions[0].path) {
      entries.push(
        { type: "message", id: "mock-u-alt", parentId: "mock-u1", timestamp: "2026-05-07T10:02:00Z", message: { role: "user", content: "Actually, make the attachment picker mobile-first.", timestamp: "2026-05-07T10:02:00Z" } },
        { type: "message", id: "mock-a-alt", parentId: "mock-u-alt", timestamp: "2026-05-07T10:03:00Z", message: { role: "assistant", content: "Use a bottom sheet with large tap targets for image actions.", timestamp: "2026-05-07T10:03:00Z" } },
      );
    }
    return entries;
  }

  function createMockSession(path = mockSessions[0].path, sessionCwd = mockSessions.find(info => info.path === path)?.cwd || piCwd): PiWebSession {
    let mockEntries = createInitialEntries(path);
    let mockLeafId: string | null = "mock-a1";
    let entrySequence = 2;
    const labelsById = new Map<string, string>();
    const mockMessages: unknown[] = [];

    function entryById(id: string) {
      return mockEntries.find((entry) => entry.id === id);
    }

    function getBranch(fromId = mockLeafId): any[] {
      if (!fromId) return [];
      const branch = [];
      let current: string | null = fromId;
      while (current) {
        const entry = entryById(current);
        if (!entry) break;
        branch.unshift(entry);
        current = entry.parentId;
      }
      return branch;
    }

    function syncMessagesToLeaf() {
      mockMessages.length = 0;
      mockMessages.push(...getBranch().filter((entry) => entry.type === "message").map((entry) => entry.message));
    }

    function buildTree(parentId: string | null): any[] {
      type MockTreeNode = { entry: any; label?: string; children: MockTreeNode[] };
      const childrenByParent = new Map<string | null, any[]>();
      for (const entry of mockEntries) {
        const key = typeof entry.parentId === "string" ? entry.parentId : null;
        const siblings = childrenByParent.get(key) || [];
        siblings.push(entry);
        childrenByParent.set(key, siblings);
      }
      const roots: MockTreeNode[] = (childrenByParent.get(parentId) || []).map((entry) => ({ entry, label: labelsById.get(entry.id), children: [] }));
      const stack = [...roots];
      while (stack.length > 0) {
        const node = stack.pop()!;
        node.children = (childrenByParent.get(node.entry.id) || []).map((entry) => ({ entry, label: labelsById.get(entry.id), children: [] }));
        for (const child of node.children) stack.push(child);
      }
      return roots;
    }

    function appendMockMessage(message: Record<string, unknown>) {
      const timestamp = String(message.timestamp || new Date().toISOString());
      message.timestamp = timestamp;
      const id = `mock-e${++entrySequence}`;
      mockEntries.push({ type: "message", id, parentId: mockLeafId, timestamp, message });
      mockLeafId = id;
      syncMessagesToLeaf();
      return id;
    }

    function resetMockEntries(nextPath: string) {
      mockEntries = createInitialEntries(nextPath);
      mockLeafId = "mock-a1";
      entrySequence = 2;
      labelsById.clear();
      syncMessagesToLeaf();
    }

    syncMessagesToLeaf();
    let mockSession: PiWebSession;
    const extensionHandlers = new Map<string, Array<(event: any, ctx: any) => unknown>>();
    let extensionContext: any;
    let compactionAbortRequested = false;
    let runtimeStartedAt: string | undefined;
    let runtimeLastActivityAt: string | undefined;
    const steeringQueue: string[] = [];
    const followUpQueue: string[] = [];

    function broadcastQueueUpdate() {
      broadcastPiEvent({ type: "queue_update", steering: [...steeringQueue], followUp: [...followUpQueue] });
    }

    function deliverQueuedMessage(queue: string[]) {
      const message = queue.shift();
      if (!message) return;
      appendMockMessage({ role: "user", content: message, timestamp: new Date().toISOString() });
      broadcastQueueUpdate();
      broadcastPiEvent({ type: "message_end", message: mockMessages.at(-1) });
    }

    function setRuntimeStartedAt(startedAt = new Date().toISOString(), lastActivityAt = startedAt) {
      runtimeStartedAt = startedAt;
      runtimeLastActivityAt = lastActivityAt;
      (mockSession as any).runtimeStartedAt = runtimeStartedAt;
      (mockSession as any).runtimeLastActivityAt = runtimeLastActivityAt;
    }

    function markRuntimeActivity(activityAt = new Date().toISOString()) {
      runtimeLastActivityAt = activityAt;
      (mockSession as any).runtimeLastActivityAt = runtimeLastActivityAt;
      return runtimeLastActivityAt;
    }

    function clearRuntimeTimestamps() {
      runtimeStartedAt = undefined;
      runtimeLastActivityAt = undefined;
      delete (mockSession as any).runtimeStartedAt;
      delete (mockSession as any).runtimeLastActivityAt;
    }

    function broadcastPiEvent(input: Record<string, unknown>, activityAt?: string | false) {
      const lastActivityAt = activityAt === false ? runtimeLastActivityAt : markRuntimeActivity(activityAt || new Date().toISOString());
      const event = lastActivityAt ? { ...input, lastActivityAt } : input;
      // Mirror the SDK-owned in-flight message so opening overview mid-stream
      // can seed its prefix without retaining a second global preview cache.
      const agentState = mockSession.agent.state;
      if (input.type === "message_start") agentState.streamingMessage = input.message;
      if (input.type === "message_update") {
        const update = input.assistantMessageEvent as { type?: string; delta?: string; content?: string; thinking?: string; contentIndex?: number; partial?: unknown } | undefined;
        if (input.message || update?.partial) agentState.streamingMessage = input.message || update?.partial;
        else if (update) {
          const current = agentState.streamingMessage as { role?: string; content?: Array<Record<string, unknown>> } | undefined;
          if (current?.role === "assistant") {
            const index = update.contentIndex ?? 0; const thinking = update.type?.startsWith("thinking_");
            const key = thinking ? "thinking" : "text";
            if (Number.isSafeInteger(index) && index >= 0 && index < 64) {
              current.content ??= []; const part = current.content[index] ??= { type: thinking ? "thinking" : "text", [key]: "" };
              if (update.type?.endsWith("_delta")) part[key] = String(part[key] || "") + (update.delta || "");
              if (update.type?.endsWith("_end")) part[key] = update.content ?? update.thinking ?? part[key];
            }
          }
        }
      }
      if (input.type === "message_end" || input.type === "agent_settled") agentState.streamingMessage = undefined;
      const mapped = mapPiEvent(event as unknown as AgentSessionEvent);
      const committedMessage = input.type === "message_end" ? projectCommittedMessage(mockSession, input.message) : undefined;
      if (mapped.kind === "event") broadcast({
        type: "agent_event",
        sessionId: mockSession.sessionId,
        sessionFile: mockSession.sessionFile,
        event: mapped.event,
      });
      else if (mapped.kind === "entry") broadcast({ type: "committed_message", sessionId: mockSession.sessionId, sessionFile: mockSession.sessionFile, entryId: mapped.entryId, parentId: mapped.parentId, kind: mapped.entryKind });
      broadcastRuntimeChanged();
      if (committedMessage) broadcast({
        type: "committed_message",
        sessionId: mockSession.sessionId,
        sessionFile: mockSession.sessionFile,
        message: committedMessage,
      });
    }

    async function runMockCompaction(customInstructions?: string, slow = false) {
      mockSession.isCompacting = true;
      setRuntimeStartedAt();
      compactionAbortRequested = false;
      broadcastPiEvent({ type: "compaction_start", reason: "manual", startedAt: runtimeStartedAt }, runtimeStartedAt);
      if (isCurrentSession(mockSession)) broadcast({ type: "state_changed", ...currentState() as object });
      const deadline = Date.now() + (slow ? 5_000 : 1_000);
      while (!compactionAbortRequested && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      mockSession.isCompacting = false;
      clearRuntimeTimestamps();
      if (compactionAbortRequested) {
        broadcastPiEvent({ type: "compaction_end", reason: "manual", aborted: true, willRetry: false }, false);
        if (isCurrentSession(mockSession)) broadcast({ type: "state_changed", ...currentState() as object });
        return undefined;
      }
      const result = {
        tokensBefore: 12345,
        summary: customInstructions?.includes("launch decisions and evidence")
          ? "Launch decisions and supporting evidence retained for the next phase."
          : customInstructions ? `Mock compacted context summary. Instructions: ${customInstructions}` : "Mock compacted context summary.",
      };
      appendMockMessage({ role: "compactionSummary", content: result.summary, tokensBefore: result.tokensBefore, summary: result.summary, timestamp: new Date().toISOString() } as any);
      broadcastPiEvent({ type: "compaction_end", reason: "manual", result, aborted: false, willRetry: false }, false);
      if (isCurrentSession(mockSession)) broadcast({ type: "state_changed", ...currentState() as object });
      return result;
    }

    const mockSessionManager = {
      newSession() {
        mockSession.sessionId = `mock-${randomUUID()}`;
        mockSession.sessionFile = join(sessionCwd, `.mock-sessions/${mockSession.sessionId}.jsonl`);
        // Rename reads/writes this index. Without a record, a new-session rename
        // succeeds optimistically in the browser but returns "New session".
        mockSessions.push({
          id: mockSession.sessionId, path: mockSession.sessionFile, name: "",
          created: new Date(), modified: new Date(), messageCount: 0,
          firstMessage: "", allMessagesText: "", cwd: sessionCwd,
        });
        mockEntries = [];
        mockLeafId = null;
        labelsById.clear();
        syncMessagesToLeaf();
      },
      setSessionFile(path: string) {
        mockSession.sessionFile = path;
        mockSession.sessionId = mockSessions.find((info) => info.path === path)?.id || "mock-opened";
        resetMockEntries(path);
      },
      buildSessionContext() { return { messages: mockMessages }; },
      getCwd() { return sessionCwd; },
      getSessionDir() { return join(piCwd, ".mock-sessions"); },
      getLeafId() { return mockLeafId; },
      getEntry(id: string) { return entryById(id); },
      getBranch,
      getTree() { return buildTree(null); },
      getLabel(id: string) { return labelsById.get(id); },
      branch(entryId: string) {
        if (!entryById(entryId)) throw new Error("Entry not found");
        mockLeafId = entryId;
        syncMessagesToLeaf();
      },
      resetLeaf() {
        mockLeafId = null;
        syncMessagesToLeaf();
      },
      appendLabelChange(targetId: string, label: string | undefined) {
        if (label) labelsById.set(targetId, label);
        else labelsById.delete(targetId);
        return `mock-label-${Date.now()}`;
      },
    };

    function broadcastRuntimeChanged() {
      broadcast({
        type: "session_runtime_changed",
        sessionId: mockSession.sessionId,
        sessionFile: mockSession.sessionFile,
        runtime: {
          loaded: true,
          isRunning: Boolean(mockSession.isStreaming) || Boolean(mockSession.isRetrying) || Boolean(mockSession.isCompacting),
          isStreaming: Boolean(mockSession.isStreaming),
          isRetrying: Boolean(mockSession.isRetrying),
          isCompacting: Boolean(mockSession.isCompacting),
          startedAt: runtimeStartedAt,
          lastActivityAt: runtimeLastActivityAt,
          pendingMessageCount: 0,
        },
      });
    }

    function isMockAssistantFailure(message: any) {
      return message?.role === "assistant" && (message.stopReason === "error" || typeof message.errorMessage === "string");
    }

    function isMockAssistantAborted(message: any) {
      return message?.role === "assistant" && message.stopReason === "aborted";
    }

    function isMockIncompleteToolResult(message: any) {
      return message?.role === "toolResult";
    }

    function branchBeforeTrailingMockMessages(predicate: (message: any) => boolean) {
      let removed = false;
      while (mockLeafId) {
        const entry = entryById(mockLeafId);
        if (!entry || entry.type !== "message" || !predicate(entry.message)) break;
        mockLeafId = typeof entry.parentId === "string" ? entry.parentId : null;
        removed = true;
      }
      if (removed) syncMessagesToLeaf();
      return removed;
    }

    async function runMockRetryFromFailure() {
      const lastMessage = mockMessages[mockMessages.length - 1];
      if (isMockAssistantFailure(lastMessage)) branchBeforeTrailingMockMessages(isMockAssistantFailure);
      else if (isMockAssistantAborted(lastMessage)) branchBeforeTrailingMockMessages(isMockAssistantAborted);
      else if (!isMockIncompleteToolResult(lastMessage)) throw new Error("There is no failed or incomplete response to retry.");
      mockSession.isStreaming = true;
      setRuntimeStartedAt();
      broadcastPiEvent({ type: "agent_start", startedAt: runtimeStartedAt }, runtimeStartedAt);
      broadcastPiEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: new Date().toISOString() } });
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (!mockSession.isStreaming) return;
      const recovered = { role: "assistant", content: isMockIncompleteToolResult(lastMessage) || isMockAssistantAborted(lastMessage) ? "Completed after manual continue." : "Recovered after manual continue.", timestamp: new Date().toISOString() };
      appendMockMessage(recovered);
      broadcastPiEvent({ type: "message_end", message: recovered });
      mockSession.isStreaming = false;
      clearRuntimeTimestamps();
      broadcastPiEvent({ type: "agent_end", messages: [recovered], willRetry: false }, false);
      broadcastPiEvent({ type: "agent_settled" }, false);
      if (isCurrentSession(mockSession)) broadcast({ type: "state_changed", ...currentState() as object });
    }

    mockSession = {
      sessionId: mockSessions.find((info) => info.path === path)?.id || "mock-current",
      sessionFile: path,
      isStreaming: false,
      isRetrying: false,
      model: mockModel,
      thinkingLevel: "medium",
      systemPrompt: "Mock effective Pi system prompt.",
      messages: mockMessages,
      agent: { state: { messages: mockMessages } },
      sessionManager: mockSessionManager,
      modelRuntime: {
        getAvailableSnapshot: () => [mockModel],
        getModel: (provider: string, id: string) => provider === mockModel.provider && id === mockModel.id ? mockModel : undefined,
      },
      extensionRunner: {
        getRegisteredCommands: () => [{
          invocationName: "mock-extension",
          description: "Mock extension command",
          sourceInfo: { path: "<mock-extension>", source: "mock", scope: "temporary", origin: "top-level" },
        }],
        hasHandlers: (eventType: string) => eventType === "session_shutdown" || Boolean(extensionHandlers.get(eventType)?.length),
        emit: async (event: { type?: string }) => {
          if (event?.type === "session_shutdown") lifecycleFor(mockSession.sessionId).shutdowns += 1;
          if (event?.type && extensionContext) {
            for (const handler of extensionHandlers.get(event.type) || []) await handler(event, extensionContext);
          }
          return undefined;
        },
      } as any,
      bindExtensions: async ({ uiContext }: { uiContext: any }) => {
        extensionHandlers.clear();
        const api = {
          on(eventType: string, handler: (event: any, ctx: any) => unknown) {
            const handlers = extensionHandlers.get(eventType) || [];
            handlers.push(handler);
            extensionHandlers.set(eventType, handlers);
          },
          registerTool() {},
          exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
          getSessionName: () => mockSessions.find((info) => info.path === mockSession.sessionFile)?.name,
        };
        if (websiteWorkflowExtensionEnabled) websiteWorkflowExtension(api as any);
        if (recommendedAddonsExtensionEnabled) recommendedAddonsExtension(api as any, piCwd);
        for (const schema of settingsSchemas) await uiContext.web.registerSettings(schema);
        extensionContext = { cwd: piCwd, ui: uiContext, sessionManager: mockSessionManager };
        for (const handler of extensionHandlers.get("session_start") || []) {
          await handler({ type: "session_start", reason: "resume" }, extensionContext);
        }
      },
      promptTemplates: [{
        name: "mock-prompt",
        description: "Mock prompt template",
        sourceInfo: { path: "<mock-prompt>", source: "mock", scope: "temporary", origin: "top-level" },
      }],
      resourceLoader: {
        getSkills: () => ({ skills: [{
          name: "mock-skill",
          description: "Mock skill",
          filePath: "/mock/SKILL.md",
          sourceInfo: { path: "<mock-skill>", source: "mock", scope: "temporary", origin: "top-level" },
        }], diagnostics: [{ type: "warning", message: "Mock skill diagnostic", path: "/mock/SKILL.md" }] }),
        getPrompts: () => ({ prompts: [], diagnostics: [] }),
        getStatus: () => ({ state: "degraded", cwd: piCwd, attempt: 1, timeoutMs: 0, fetchTimeoutMs: 0, extensionCount: 1, errors: [{ path: "/mock/broken.ts", error: "Mock extension error" }], message: "Mock extension loaded with one load error" }),
        getExtensions: () => ({ extensions: [{ path: "/mock/extension.ts", resolvedPath: "/mock/extension.ts", sourceInfo: { path: "<mock-extension>", source: "mock" }, tools: new Map([["mock-tool", {}]]), commands: new Map([["mock-command", {}]]), handlers: new Map(), flags: new Map(), shortcuts: new Map() }], errors: [{ path: "/mock/broken.ts", error: "Mock extension error" }] }),
        getAgentsFiles: () => ({ agentsFiles: [{ path: "/mock/AGENTS.md", content: "not exposed" }] }),
        getSystemPrompt: () => "Mock effective Pi system prompt.",
        getSystemPromptSource: () => ({ path: "/mock/SYSTEM.md" }),
        getAppendSystemPrompt: () => [],
        getAppendSystemPromptSources: () => [{ path: "/mock/APPEND.md" }],
      },
      getActiveToolNames: () => ["read", "mock-tool"],
      getAllTools: () => [
        { name: "read", description: "Read files", sourceInfo: { path: "<built-in>", source: "built-in" } },
        { name: "mock-tool", description: "Mock tool", sourceInfo: { path: "<mock-extension>", source: "mock" } },
        { name: "mock-disabled", description: "Disabled mock tool", sourceInfo: { path: "<mock-extension>", source: "mock" } },
      ],
      getAvailableThinkingLevels: () => ["off", "low", "medium", "high"],
      getSteeringMessages: () => steeringQueue,
      getFollowUpMessages: () => followUpQueue,
      get sessionName() { return mockSessions.find((info) => info.path === mockSession.sessionFile)?.name; },
      getContextUsage: () => {
        const lastAssistant = [...mockMessages].reverse().find((message: any) => message?.role === "assistant" && message?.usage) as any;
        const tokens = Number(lastAssistant?.usage?.input || 0) || null;
        const contextWindow = mockModel.contextWindow;
        return { tokens, contextWindow, percent: tokens === null ? null : Math.round((tokens / contextWindow) * 1000) / 10 };
      },
      // The mock is its own harness: it accounts for the usage it invents.
      getSessionStats: () => {
        const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
        let cost = 0;
        for (const message of mockMessages as any[]) {
          if (message?.role !== "assistant" || !message.usage) continue;
          tokens.input += Number(message.usage.input || 0);
          tokens.output += Number(message.usage.output || 0);
          tokens.cacheRead += Number(message.usage.cacheRead || 0);
          tokens.cacheWrite += Number(message.usage.cacheWrite || 0);
          cost += Number(message.usage.cost?.total || 0);
        }
        tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
        return { tokens, cost };
      },
      setSessionName: (name: string) => {
        const info = mockSessions.find((item) => item.path === mockSession.sessionFile);
        if (info) info.name = name.trim();
        broadcastPiEvent({ type: "session_info_changed", name: name.trim() || undefined });
        if (isCurrentSession(mockSession)) broadcast({ type: "state_changed", ...currentState() as object });
      },
      setModel: async (model: unknown) => { mockSession.model = model as typeof mockModel; },
      setThinkingLevel: (level: string) => { mockSession.thinkingLevel = level; },
      reload: async () => undefined,
      navigateTree: async (targetId: string, navigateOptions?: { summarize?: boolean; customInstructions?: string; label?: string }) => {
        const target = entryById(targetId);
        if (!target) throw new Error("Entry not found");
        const oldLeafId = mockLeafId;
        let nextLeafId: string | null = targetId;
        let editorText: string | undefined;
        if (target.type === "message" && target.message.role === "user") {
          nextLeafId = target.parentId;
          editorText = textFromMockContent(target.message.content);
        }

        if (navigateOptions?.summarize && oldLeafId && oldLeafId !== targetId) {
          const timestamp = new Date().toISOString();
          const id = `mock-summary-${Date.now()}`;
          mockEntries.push({
            type: "branch_summary",
            id,
            parentId: nextLeafId,
            timestamp,
            fromId: oldLeafId,
            summary: navigateOptions.customInstructions ? `Mock branch summary focused on: ${navigateOptions.customInstructions}` : "Mock branch summary of the branch you left.",
          } as any);
          mockLeafId = id;
          if (navigateOptions.label) labelsById.set(id, navigateOptions.label);
        } else {
          mockLeafId = nextLeafId;
          if (navigateOptions?.label) labelsById.set(targetId, navigateOptions.label);
        }
        syncMessagesToLeaf();
        return { editorText, cancelled: false };
      },
      compact: async (customInstructions?: string) => runMockCompaction(customInstructions),
      executeBash: async (command: string, onChunk?: (chunk: string) => void, options?: { excludeFromContext?: boolean }) => {
        const output = `Mock bash output: ${command}\n`;
        onChunk?.(output);
        const result = { output, exitCode: 0, cancelled: false, truncated: false };
        appendMockMessage({ role: "bashExecution", command, ...result, excludeFromContext: Boolean(options?.excludeFromContext), timestamp: new Date().toISOString() });
        return result;
      },
      prompt: async (message: string, promptOptions?: { images?: unknown[]; streamingBehavior?: string; preflightResult?: (disposition: "handled" | "queued" | "started") => void }) => {
        const extensionCommand = /^\/mock-extension(?:\s+(.*))?$/.exec(message.trim());
        if (extensionCommand) {
          // An extension command: not a message to the model. It answers through the extension UI.
          const ui = extensionContext?.ui;
          const variant = (extensionCommand[1] || "").trim();
          if (variant === "warn") ui?.notify("mcp.json: server \"scripted\" has no command or url and was skipped.", "warning");
          else if (variant === "error") ui?.notify("MCP server \"text\" failed to start: spawn node ENOENT", "error");
          else if (variant === "login") {
            ui?.notify("Sign in to MCP server \"github\" in your browser:\nhttps://github.com/login/oauth/authorize?client_id=mock&state=abc123.", "info");
            const pasted = await ui?.input("Waiting for sign-in to \"github\". If the browser cannot reach this machine, paste the URL it was redirected to.", "http://127.0.0.1:8912/callback?code=…");
            ui?.notify(pasted ? "Signed in to MCP server \"github\" (12 tools)." : "Sign-in cancelled.", "info");
          } else ui?.notify("text: connected, 2 tools (direct)\nscripted: connected, 2 tools (codemode)", "info");
          promptOptions?.preflightResult?.("handled");
          return;
        }
        promptOptions?.preflightResult?.(mockSession.isStreaming && promptOptions?.streamingBehavior ? "queued" : "started");
        if (mockSession.isStreaming && promptOptions?.streamingBehavior) {
          (promptOptions.streamingBehavior === "followUp" ? followUpQueue : steeringQueue).push(message);
          broadcastQueueUpdate();
          return;
        }
        const runGeneration = mockGeneration;
        const isCurrentMockRun = () => runGeneration === mockGeneration;
        const waitForMockRun = async (ms: number) => {
          const deadline = Date.now() + ms;
          while (Date.now() < deadline) {
            if (!isCurrentMockRun() || (!mockSession.isStreaming && !mockSession.isRetrying && !mockSession.isCompacting)) return false;
            await new Promise((resolve) => setTimeout(resolve, Math.min(50, Math.max(0, deadline - Date.now()))));
          }
          return isCurrentMockRun() && Boolean(mockSession.isStreaming || mockSession.isRetrying || mockSession.isCompacting);
        };
        appendMockMessage({ role: "user", content: message, timestamp: new Date().toISOString() });
        broadcastPiEvent({ type: "message_end", message: mockMessages.at(-1) });
        const withCompaction = /compact|compaction/i.test(message);
        if (withCompaction) {
          await runMockCompaction(undefined, /slow/i.test(message));
          return;
        }
        const slow = /slow|running/i.test(message);
        const withWebsiteWork = /launch brief story/i.test(message);
        const withShowcase = !withWebsiteWork && /showcase/i.test(message);
        const withProviderError = /provider error|assistant error|usage limit/i.test(message);
        const withRetryFailure = /retry failure|retry exhausted|throttle failure/i.test(message);
        const withRetrySuccess = !withRetryFailure && /retry demo|retry success|throttle retry/i.test(message);
        const withScript = /codemode script/i.test(message);
        const withInterruptedTool = /incomplete tool|interrupted tool|timed out tool|timeout after tool/i.test(message);
        const withAbortedAssistant = /aborted assistant|interrupted assistant/i.test(message);
        const withThinking = /thinking card|explain your reasoning/i.test(message);
        const withSummaryRetry = /summary retry/i.test(message);
        const withFlatEditTool = /flat edit/i.test(message);
        const withMalformedEditTool = /malformed edit/i.test(message);
        const withEditTool = !withShowcase && !withFlatEditTool && !withMalformedEditTool && /edit diff/i.test(message);
        const withProgressDemo = /progress demo|stuck progress|show progress/i.test(message);
        const withQuietRuntime = /quiet runtime/i.test(message);
        const withLateToolTimestamp = /late tool timestamp/i.test(message);
        const withoutAgentEnd = /missing agent end|no agent end/i.test(message);
        const withStaleRuntimeAfterEnd = /stale runtime after end/i.test(message);
        const withPendingToolRefresh = /pending tool refresh/i.test(message) || withProgressDemo;
        const withLiveMessageKinds = /live message kinds/i.test(message);
        const withStreamingMarkdownBenchmark = /streaming markdown benchmark/i.test(message);
        const withStreamingMarkdownBoundaries = /streaming markdown boundaries/i.test(message);
        const withStreamingMarkdownAdjacent = /streaming markdown adjacent indexes/i.test(message);
        const withStreamingReveal = /streaming reveal fixture/i.test(message);
        const withStreamingRevealRapid = /streaming reveal rapid/i.test(message);
        const withStreamingRevealReference = /streaming reveal reference/i.test(message);
        const withStreamingRevealDuplicate = /streaming reveal duplicate/i.test(message);
        const streamingMarkdownBursty = withStreamingMarkdownBenchmark && /bursty/i.test(message);
        const streamingMarkdownInteractionPause = withStreamingMarkdownBenchmark && /interaction pause/i.test(message);
        const withTools = !withStreamingMarkdownBenchmark && !withStreamingMarkdownBoundaries && !withStreamingMarkdownAdjacent && !withStreamingReveal && !withStreamingRevealRapid && !withStreamingRevealReference && !withStreamingRevealDuplicate && !withShowcase && !withEditTool && !withMalformedEditTool && !withInterruptedTool && !withScript && (/tool|interleav/i.test(message) || withProgressDemo || withLateToolTimestamp);
        mockSession.isStreaming = true;
        if (withQuietRuntime) {
          setRuntimeStartedAt(new Date(Date.now() - 45_000).toISOString(), new Date(Date.now() - 31_000).toISOString());
        } else {
          setRuntimeStartedAt();
        }
        broadcastPiEvent({ type: "agent_start", startedAt: runtimeStartedAt }, runtimeLastActivityAt || runtimeStartedAt);
        broadcastPiEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: new Date().toISOString() } }, withQuietRuntime ? false : undefined);
        if (withSummaryRetry) {
          broadcastPiEvent({ type: "summarization_retry_scheduled", attempt: 2, maxAttempts: 3, delayMs: 500, errorMessage: "summary provider busy" });
          if (!(await waitForMockRun(800))) return;
          broadcastPiEvent({ type: "summarization_retry_attempt_start", source: "branchSummary" });
          if (!(await waitForMockRun(500))) return;
          broadcastPiEvent({ type: "summarization_retry_finished" });
        }
        if (withLiveMessageKinds) {
          // Let the browser apply agent_start before exercising interleaved
          // committed messages; this keeps the scenario deterministic on CI.
          if (!(await waitForMockRun(150))) return;
          if (!(await waitForMockRun(500))) return;
          const timestamp = new Date().toISOString();
          const visibleCustom = { role: "custom", customType: "probe", content: "hello from an extension", details: { source: "mock-extension", workers: [{ sessionId: "mock-worker-1", name: "mock worker", status: "ok" }] }, display: true, timestamp };
          appendMockMessage(visibleCustom);
          broadcastPiEvent({ type: "message_end", message: visibleCustom });
          if (!(await waitForMockRun(500))) return;
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "streamed prefix" } });
          const hiddenCustom = { role: "custom", customType: "probe-hidden", content: "hidden extension message", details: { source: "mock-extension" }, display: false, timestamp };
          appendMockMessage(hiddenCustom);
          broadcastPiEvent({ type: "message_end", message: hiddenCustom });
          const unknownMessage = { role: "futureKind", content: "future message content", timestamp };
          appendMockMessage(unknownMessage);
          broadcastPiEvent({ type: "message_end", message: unknownMessage });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "streamed suffix" } });
        }
        if (withQuietRuntime || withLiveMessageKinds) {
          if (!(await waitForMockRun(60_000))) return;
        } else if (slow && !(await waitForMockRun(/queue demo|prepare a redirect/i.test(message) ? 2_500 : 750))) return;
        if (withProviderError) {
          appendMockMessage({
            role: "assistant",
            content: [],
            stopReason: "error",
            errorMessage: "Codex error: {\"type\":\"error\",\"error\":{\"type\":\"usage_limit_reached\",\"message\":\"The usage limit has been reached\",\"resets_in_seconds\":120},\"status_code\":429}",
            timestamp: new Date().toISOString(),
          });
        } else if (withRetryFailure || withRetrySuccess) {
          const retryDelayMs = /screenshot/i.test(message) ? 5_000 : 1_500;
          const throttleRaw = "Throttling error: 429: {\"_events\":{\"close\":[null,null],\"error\":[null,null]},\"_readableState\":{\"highWaterMark\":65536}}";
          const throttledMessage = {
            role: "assistant",
            content: [],
            stopReason: "error",
            errorMessage: throttleRaw,
            timestamp: new Date().toISOString(),
          };
          appendMockMessage(throttledMessage);
          broadcastPiEvent({ type: "message_end", message: throttledMessage });
          mockSession.isStreaming = false;
          mockSession.isRetrying = true;
          broadcastPiEvent({ type: "agent_end", messages: [throttledMessage], willRetry: true });
          broadcastPiEvent({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: retryDelayMs, errorMessage: throttleRaw });
          if (!(await waitForMockRun(retryDelayMs))) return;
          mockSession.isRetrying = false;
          mockSession.isStreaming = true;
          broadcastPiEvent({ type: "agent_start", startedAt: runtimeStartedAt }, runtimeLastActivityAt || runtimeStartedAt);
          broadcastPiEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: new Date().toISOString() } });
          if (withRetryFailure) {
            const unavailableRaw = "Service unavailable: 503: {\"socket\":true,\"_readableState\":{\"highWaterMark\":65536}}";
            broadcastPiEvent({ type: "auto_retry_end", success: false, attempt: 3, maxAttempts: 3, finalError: unavailableRaw });
            const failedMessage = {
              role: "assistant",
              content: [],
              stopReason: "error",
              errorMessage: unavailableRaw,
              timestamp: new Date().toISOString(),
            };
            appendMockMessage(failedMessage);
            broadcastPiEvent({ type: "message_end", message: failedMessage });
          } else {
            broadcastPiEvent({ type: "auto_retry_end", success: true, attempt: 1, maxAttempts: 3 });
            const recoveredMessage = { role: "assistant", content: "Recovered after retry.", timestamp: new Date().toISOString() };
            appendMockMessage(recoveredMessage);
            broadcastPiEvent({ type: "message_end", message: recoveredMessage });
          }
        } else if (withStreamingRevealRapid) {
          // The 120ms gap is deliberately longer than the 75ms batch window
          // but shorter than the 350ms reveal: it exercises an update while
          // the first chunk's fade is still in progress.
          const chunks = ["Rapid", " update"];
          const content = chunks.join("");
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: chunks[0] } });
          if (!(await waitForMockRun(120))) return;
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: chunks[1] } });
          if (!(await waitForMockRun(420))) return;
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content } });
          appendMockMessage({ role: "assistant", content, timestamp: new Date().toISOString() });
        } else if (withStreamingRevealDuplicate) {
          // The growing first paragraph must not be traded for the later,
          // exact duplicate paragraph when the block boundary arrives.
          const chunks = ["Hello", " more\n\nHello"];
          const content = chunks.join("");
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: chunks[0] } });
          if (!(await waitForMockRun(120))) return;
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: chunks[1] } });
          if (!(await waitForMockRun(420))) return;
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content } });
          appendMockMessage({ role: "assistant", content, timestamp: new Date().toISOString() });
        } else if (withStreamingRevealReference) {
          // A reference definition inserts an anchor before an already-live
          // strong sibling. Keep the gap inside the 350ms reveal window.
          const chunks = ["[link][guide] **steady** tail", "\n\n[guide]: https://example.com"];
          const content = chunks.join("");
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: chunks[0] } });
          if (!(await waitForMockRun(120))) return;
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: chunks[1] } });
          if (!(await waitForMockRun(420))) return;
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content } });
          appendMockMessage({ role: "assistant", content, timestamp: new Date().toISOString() });
        } else if (withStreamingReveal) {
          // Long pauses leave each live prefix observable independently. The
          // bold delimiter closure specifically exercises reconciliation of a
          // previously settled prefix when Markdown changes its parent node.
          const chunks = ["Hello ", "**bold", "** world", "\n\nFinal tail."];
          const content = chunks.join("");
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
          for (const chunk of chunks) {
            broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: chunk } });
            if (!(await waitForMockRun(420))) return;
          }
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content } });
          appendMockMessage({ role: "assistant", content, timestamp: new Date().toISOString() });
        } else if (withStreamingMarkdownAdjacent) {
          const adjacent = ["## Adjacent block zero\n\nFirst independent buffer.", "## Adjacent block one\n\nSecond independent buffer."];
          for (let contentIndex = 0; contentIndex < adjacent.length; contentIndex += 1) {
            broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex } });
            broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex, delta: adjacent[contentIndex] } });
            broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex, content: adjacent[contentIndex] } });
          }
          appendMockMessage({ role: "assistant", content: adjacent.map((text) => ({ type: "text", text })), timestamp: new Date().toISOString() });
        } else if (withStreamingMarkdownBoundaries) {
          const first = "## First round without text_end\n\nA pending **Markdown prefix** must flush at message_end.";
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: first } });
          if (!(await waitForMockRun(10))) return;
          const firstMessage = { role: "assistant", content: first, timestamp: new Date().toISOString() };
          appendMockMessage(firstMessage);
          broadcastPiEvent({ type: "message_end", message: firstMessage });
          broadcastPiEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: new Date().toISOString() } });
          const second = "## Second round\n\nThis must render in a distinct assistant message.";
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: second } });
          if (!(await waitForMockRun(10))) return;
          const secondMessage = { role: "assistant", content: second, timestamp: new Date().toISOString() };
          appendMockMessage(secondMessage);
          broadcastPiEvent({ type: "message_end", message: secondMessage });
          broadcastPiEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: new Date().toISOString() } });
          const errorPrefix = "Pending text immediately before an error boundary.";
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: errorPrefix } });
          if (!(await waitForMockRun(10))) return;
          const errorMessage = { role: "assistant", content: errorPrefix, stopReason: "error", errorMessage: "Synthetic boundary error", timestamp: new Date().toISOString() };
          appendMockMessage(errorMessage);
          broadcastPiEvent({ type: "message_end", message: errorMessage });
        } else if (withStreamingMarkdownBenchmark) {
          const toolCallId = "call-streaming-benchmark";
          const largeStress = /large stress/i.test(message);
          const fixtureBlocks = largeStress ? largeStreamingMarkdownFixtureBlocks() : streamingMarkdownFixtureBlocks;
          const streamBlock = async (text: string, contentIndex: number) => {
            broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex } });
            const chunks = streamingFixtureChunks(text, largeStress);
            for (let index = 0; index < chunks.length; index += 1) {
              broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex, delta: chunks[index] } });
              const shouldYield = streamingMarkdownBursty ? (index + 1) % 24 === 0 : true;
              if (shouldYield && !(await waitForMockRun(streamingMarkdownBursty ? 12 : 4))) return false;
            }
            if (streamingMarkdownInteractionPause && contentIndex === 0 && !(await waitForMockRun(600))) return false;
            broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex, content: text } });
            return true;
          };
          if (!(await streamBlock(fixtureBlocks[0], 0))) return;
          broadcastPiEvent({ type: "tool_execution_start", toolName: "read", toolCallId, args: { path: "/benchmark/reference.md" } });
          if (!(await waitForMockRun(streamingMarkdownBursty ? 12 : 40))) return;
          broadcastPiEvent({ type: "tool_execution_end", toolName: "read", toolCallId, isError: false, result: "benchmark reference contents" });
          if (streamingMarkdownInteractionPause && !(await waitForMockRun(600))) return;
          if (!(await streamBlock(fixtureBlocks[1], 2))) return;
          const timestamp = new Date().toISOString();
          appendMockMessage({ role: "assistant", content: [
            { type: "text", text: fixtureBlocks[0] },
            { type: "toolCall", id: toolCallId, toolName: "read", arguments: { path: "/benchmark/reference.md" } },
            { type: "text", text: fixtureBlocks[1] },
          ], timestamp });
          appendMockMessage({ role: "toolResult", toolCallId, toolName: "read", content: "benchmark reference contents", timestamp });
        } else if (message.includes("transcript image benchmark")) {
          const toolCallId = "call-transcript-image";
          // Valid one-pixel PNG with trailing padding: reproducible large-image
          // transport fixture without committing a megabyte binary asset.
          const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6zAAAAABJRU5ErkJggg==", "base64");
          const image = { type: "image", mimeType: "image/png", data: Buffer.concat([png, Buffer.alloc(1024 * 1024)]).toString("base64") };
          const timestamp = new Date().toISOString();
          appendMockMessage({ role: "user", content: [{ type: "text", text: "Image transport fixture" }, image], timestamp });
          appendMockMessage({ role: "assistant", content: [{ type: "toolCall", id: toolCallId, toolName: "read", arguments: { path: "/mock/image.png" } }], timestamp });
          broadcastPiEvent({ type: "tool_execution_start", toolName: "read", toolCallId, args: { path: "/mock/image.png" } });
          broadcastPiEvent({ type: "tool_execution_end", toolName: "read", toolCallId, isError: false, result: { content: [image] } });
          appendMockMessage({ role: "toolResult", toolCallId, toolName: "read", content: [image], timestamp });
          appendMockMessage({ role: "assistant", content: "Image transport fixture complete.", timestamp });
        } else if (withScript) {
          // A script that calls other tools from inside one tool call, as Pi's codemode reports it.
          const failing = /failure/i.test(message);
          const toolCallId = `call-script-${entrySequence}`;
          const code = /multiline/i.test(message)
            ? ["// @options: { \"timeoutMs\": 60000 }", "const files = [\"a.txt\", \"b.txt\"];", "const texts = [];", "for (const path of files) {", "  texts.push(await tools.read({ path }));", "}",
              ...Array.from({ length: 14 }, (_, index) => `const step${index + 1} = texts.length + ${index + 1};`), "const listing = await tools.bash({ command: \"ls\" });", "text({ texts, listing: listing.output });"].join("\n")
            : 'const a = await tools.read({path:"a.txt"}); await tools.bash({command:"sleep 1; echo \'done; really\'"}); const b = await tools.read({path:"b.txt"}); const reversed = await tools.mcp__text__reverse({text:"abc"}); text({a,b,reversed}); text("plain words; not JSON");';
          const plan: Array<{ name: string; args: Record<string, string>; durationMs: number; error?: string }> = [
            { name: "read", args: { path: "a.txt" }, durationMs: 4 },
            { name: "bash", args: { command: "sleep 1; echo 'done; really'" }, durationMs: 1012 },
            { name: "read", args: { path: failing ? "missing.txt" : "b.txt" }, durationMs: 2, ...(failing ? { error: "ENOENT: no such file or directory, open 'missing.txt'" } : {}) },
            ...(failing ? [] : [{ name: "mcp__text__reverse", args: { text: "abc" }, durationMs: 3 }]),
            // Arguments far longer than any row, to exercise the one-line summary.
            ...(/long arguments/i.test(message) ? [
              { name: "bash", args: { command: `rg --files-with-matches --glob '*.ts' --glob '!node_modules' "createAgentSession|SessionManager" server src tests examples | sort | xargs wc -l | tail -n 40` }, durationMs: 212 },
              { name: "mcp__tracker__search_issues_by_severity_and_status", args: { query: "authentication bypass in session restore path", severity: "critical", status: "open", limit: "50" }, durationMs: 1480 },
            ] : []),
          ];
          const calls: Array<Record<string, unknown>> = [];
          const snapshot = () => ({ calls: calls.map((call) => ({ ...call })) });
          const assistantMessage = { role: "assistant", content: [{ type: "toolCall", id: toolCallId, toolName: "codemode", arguments: { code } }], stopReason: "toolUse", timestamp: new Date().toISOString() };
          appendMockMessage(assistantMessage);
          broadcastPiEvent({ type: "message_end", message: assistantMessage });
          broadcastPiEvent({ type: "tool_execution_start", toolName: "codemode", toolCallId, args: { code } });
          for (const [index, step] of plan.entries()) {
            const call: Record<string, unknown> = { id: `${toolCallId}/${index + 1}`, name: step.name, args: JSON.stringify(step.args), status: "running" };
            calls.push(call);
            broadcastPiEvent({ type: "tool_execution_update", toolName: "codemode", toolCallId, args: { code }, partialResult: { content: [], details: snapshot() } });
            // An extension may speak in the middle of a run, for example from a tool hook.
            if (step.name === "bash" && /with notice/i.test(message)) extensionContext?.ui?.notify("Heads up: bash ran outside the sandbox.", "warning");
            if (!(await waitForMockRun(step.name === "bash" ? 700 : 60))) return;
            Object.assign(call, { status: step.error ? "error" : "ok", durationMs: step.durationMs, ...(step.error ? { error: step.error } : {}) });
            broadcastPiEvent({ type: "tool_execution_update", toolName: "codemode", toolCallId, args: { code }, partialResult: { content: [], details: snapshot() } });
          }
          const printed = failing
            ? [{ type: "text", text: "Script error:\nError: ENOENT: no such file or directory, open 'missing.txt'\n    at <anonymous>:1:140" }]
            : [{ type: "text", text: `==> text 1/2 <==\n${JSON.stringify({ a: "alpha\n", b: "beta\n", reversed: { content: [{ type: "text", text: "cba" }] } })}` }, { type: "text", text: "==> text 2/2 <==\nplain words; not JSON" }];
          const content = [{ type: "text", text: `Script ${failing ? "failed" : "completed"}\nWall time 1.1 seconds\nOutput:\n` }, ...printed];
          broadcastPiEvent({ type: "tool_execution_end", toolName: "codemode", toolCallId, isError: failing, result: { content, details: snapshot() } });
          appendMockMessage({ role: "toolResult", toolCallId, toolName: "codemode", content, details: snapshot(), isError: failing, timestamp: new Date().toISOString() });
          appendMockMessage({ role: "assistant", content: failing ? "The script failed on the third call." : "The script finished.", timestamp: new Date().toISOString() });
        } else if (withInterruptedTool) {
          const toolCallId = "call-incomplete-read";
          const assistantMessage = { role: "assistant", content: [
            { type: "text", text: "I need to inspect a file first." },
            { type: "toolCall", id: toolCallId, toolName: "read", arguments: { path: "/some/file" } },
          ], stopReason: "toolUse", timestamp: new Date().toISOString() };
          appendMockMessage(assistantMessage);
          broadcastPiEvent({ type: "message_end", message: assistantMessage });
          broadcastPiEvent({ type: "tool_execution_start", toolName: "read", toolCallId, args: { path: "/some/file" } });
          if (!(await waitForMockRun(80))) return;
          broadcastPiEvent({ type: "tool_execution_end", toolName: "read", toolCallId, isError: false, result: "file contents here" });
          appendMockMessage({ role: "toolResult", toolCallId, toolName: "read", content: "file contents here", timestamp: new Date().toISOString() });
        } else if (withAbortedAssistant) {
          const abortedMessage = { role: "assistant", content: "Partial response before interruption.", stopReason: "aborted", timestamp: new Date().toISOString() };
          appendMockMessage(abortedMessage);
          broadcastPiEvent({ type: "message_end", message: abortedMessage });
        } else if (withThinking) {
          const thinkingHeading = "**Inspecting request**\n\n";
          const longThinking = /long thinking/i.test(message);
          const thinkingBody = longThinking
            ? Array.from({ length: 40 }, (_, line) => `First I will inspect the request and decide what to answer, line ${line + 1}.`).join("\n")
            : "First I will inspect the request and decide what to answer.";
          const thinking = `${thinkingHeading}${thinkingBody}`;
          const finalText = "Final answer after thinking.";
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: thinkingHeading } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: thinkingBody } });
          if (!(await waitForMockRun(800))) return;
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: thinking } });
          // Long thinking keeps the run going after the thinking ends, like an agent moving on to a tool call.
          if (longThinking && !(await waitForMockRun(15_000))) return;
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 1 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: finalText } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 1, content: finalText } });
          appendMockMessage({ role: "assistant", content: [
            { type: "thinking", thinking },
            { type: "text", text: finalText },
          ], timestamp: new Date().toISOString() });
        } else if (withWebsiteWork) {
          const timestamp = "2026-05-07T10:15:00.000Z";
          appendMockMessage({ role: "assistant", content: [
            { type: "text", text: "## Launch brief ready\n\nI synthesized **14 customer interviews** and the latest market notes into one focused launch story." },
            { type: "toolCall", id: "call-launch-read", toolName: "read", arguments: { path: "/workspace/launch-plan/research/interview-notes.md" } },
            { type: "toolCall", id: "call-launch-write", toolName: "write", arguments: { path: "/workspace/launch-plan/deliverables/spring-launch-brief.html", content: "Concise launch brief and visual summary" } },
            { type: "text", text: "### Recommended direction\n\n- **Lead with faster handoffs** — the clearest repeated customer outcome.\n- **Support it with proof** — three interview moments are ready to quote.\n- **Keep the launch focused** — one audience, one promise, one next step.\n\n[Open the visual launch brief](/api/artifacts/launch-brief.html)" },
          ], usage: { input: 12840, output: 960, cacheRead: 6800, cacheWrite: 0, cost: { total: 0.047 } }, timestamp });
          appendMockMessage({ role: "toolResult", toolCallId: "call-launch-read", toolName: "read", content: "14 interview summaries, 38 tagged observations, and 6 supporting market notes.", timestamp });
          appendMockMessage({ role: "toolResult", toolCallId: "call-launch-write", toolName: "write", content: "Visual launch brief saved to /workspace/launch-plan/deliverables/spring-launch-brief.html", timestamp });
        } else if (withShowcase) {
          const showcasePath = "/workspace/pi-web/src/style.css";
          const editArgs = { path: showcasePath, edits: [{ oldText: ".sessionItem {\n  min-height: 40px;\n}", newText: ".sessionItem {\n  height: auto;\n  min-height: 0;\n}\n\n@media (max-width: 700px) {\n  .sessionDrawer { width: 100vw; }\n}" }] };
          const editDetails = { diff: " 118 .sessionList { overflow-y: auto; }\n 119 \n 120 .sessionItem {\n-121   min-height: 40px;\n+121   height: auto;\n+122   min-height: 0;\n 123 }\n+124 \n+125 @media (max-width: 700px) {\n+126   .sessionDrawer { width: 100vw; }\n+127 }", firstChangedLine: 121 };
          appendMockMessage({ role: "assistant", content: [
            { type: "text", text: "## Mobile-first coding UI\n\nI reviewed the session drawer, checked the CSS, and tightened the responsive layout.\n\n```ts\nawait runVisualRegression({ projects: [\"mobile\", \"desktop\"] });\n```" },
            { type: "toolCall", id: "call-showcase-read", toolName: "read", arguments: { path: showcasePath } },
            { type: "text", text: "The global button height was constraining session rows, so I patched the drawer-specific styles." },
            { type: "toolCall", id: "call-showcase-edit", toolName: "edit", arguments: editArgs },
            { type: "text", text: "Visual snapshots now cover the polished desktop and mobile states.\n\n![pi-web workflow](/api/artifacts/e2e-test.jpg)" },
          ], timestamp: new Date().toISOString() });
          appendMockMessage({ role: "toolResult", toolCallId: "call-showcase-read", toolName: "read", content: "session drawer CSS and responsive composer styles", timestamp: new Date().toISOString() });
          appendMockMessage({ role: "toolResult", toolCallId: "call-showcase-edit", toolName: "edit", toolArgs: editArgs, content: `Successfully replaced 1 block(s) in ${showcasePath}.`, details: editDetails, timestamp: new Date().toISOString() });
        } else if (withEditTool || withFlatEditTool || withMalformedEditTool) {
          const editArgs = withMalformedEditTool
            ? { path: "/some/file.ts", edits: [{ newText: "const answer = 42;" }, { oldText: "console.log(answer);" }] }
            : withFlatEditTool
              ? { path: "/some/file.ts", oldText: "const answer = 41;\nconsole.log(answer);", newText: "const answer = 42;\nconsole.info(answer);" }
              : { path: "/some/file.ts", edits: [{ oldText: "const answer = 41;\nconsole.log(answer);", newText: "const answer = 42;\nconsole.info(answer);" }] };
          const editDetails = { diff: " 38 export function run() {\n 39   const ready = true;\n 40 \n-41   const answer = 41;\n+41   const answer = 42;\n-42   console.log(answer);\n+42   console.info(answer);\n 43 }", firstChangedLine: 41 };
          broadcastPiEvent({ type: "tool_execution_start", toolName: "edit", toolCallId: "call-edit", args: editArgs });
          if (!(await waitForMockRun(80))) return;
          broadcastPiEvent({ type: "tool_execution_end", toolName: "edit", toolCallId: "call-edit", isError: false, result: { content: [{ type: "text", text: "Successfully replaced 1 block(s) in /some/file.ts." }], details: editDetails } });
          appendMockMessage({ role: "assistant", content: [{ type: "toolCall", id: "call-edit", toolName: "edit", arguments: editArgs }], timestamp: new Date().toISOString() });
          appendMockMessage({ role: "toolResult", toolCallId: "call-edit", toolName: "edit", toolArgs: editArgs, content: "Successfully replaced 1 block(s) in /some/file.ts.", details: editDetails, timestamp: new Date().toISOString() });
        } else if (withTools) {
          const toolCallId = withPendingToolRefresh ? `call-pending-${Date.now()}` : "call-1";
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Let me check that for you. " } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "Let me check that for you. " } });
          if (!(await waitForMockRun(80))) return;
          const toolStartedAt = new Date().toISOString();
          if (withPendingToolRefresh) {
            appendMockMessage({ role: "assistant", content: [
              { type: "text", text: "Let me check that for you. " },
              { type: "toolCall", id: toolCallId, toolName: "read", arguments: { path: "/some/file" }, startedAt: toolStartedAt },
            ], timestamp: new Date().toISOString() });
          }
          const startEvent = { type: "tool_execution_start", toolName: "read", toolCallId, args: { path: "/some/file" }, ...(withLateToolTimestamp ? {} : { startedAt: toolStartedAt }) };
          broadcastPiEvent(startEvent);
          if (withLateToolTimestamp && !(await waitForMockRun(1_100))) return;
          if (withPendingToolRefresh || withLateToolTimestamp) {
            broadcastPiEvent({ type: "tool_execution_update", toolName: "read", toolCallId, args: { path: "/some/file" }, startedAt: toolStartedAt, partialResult: { content: [{ type: "text", text: "Opening /some/file…\nRead header block.\nWaiting for more output…" }] } });
          }
          if (!(await waitForMockRun(withProgressDemo ? 15_000 : withPendingToolRefresh || withLateToolTimestamp ? 3_000 : 150))) return;
          broadcastPiEvent({ type: "tool_execution_end", toolName: "read", toolCallId, startedAt: toolStartedAt, isError: false, result: "file contents here" });
          if (!(await waitForMockRun(80))) return;
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 1 } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Done reading." } });
          broadcastPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 1, content: "Done reading." } });
          if (!(await waitForMockRun(80))) return;
          if (!withPendingToolRefresh) {
            appendMockMessage({ role: "assistant", content: [
              { type: "text", text: "Let me check that for you. " },
              { type: "toolCall", id: toolCallId, toolName: "read", arguments: { path: "/some/file" }, startedAt: toolStartedAt },
              { type: "text", text: "Done reading." },
            ], timestamp: new Date().toISOString() });
          }
          appendMockMessage({ role: "toolResult", toolCallId, toolName: "read", content: "file contents here", timestamp: new Date().toISOString() });
        } else if (/long markdown artifact/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Here is a long markdown artifact:\n\n[Long artifact report](/api/artifacts/long-report.md)", timestamp: new Date().toISOString() });
        } else if (/inline markdown artifact/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "The [Artifact report](/api/artifacts/report.md) has the details.", timestamp: new Date().toISOString() });
        } else if (/markdown artifact/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Here is a markdown artifact:\n\n[Artifact report](/api/artifacts/report.md)", timestamp: new Date().toISOString() });
        } else if (/html artifact/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Here is an HTML artifact:\n\n[Interactive preview](/api/artifacts/preview.html)", timestamp: new Date().toISOString() });
        } else if (/video artifact/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Here is a video artifact:\n\n[e2e-video-artifact.webm](/api/artifacts/e2e-video-artifact.webm)", timestamp: new Date().toISOString() });
        } else if (/audio artifact/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Here is an audio artifact:\n\n[e2e-audio-artifact.mp3](/api/artifacts/e2e-audio-artifact.mp3)", timestamp: new Date().toISOString() });
        } else if (/gcode artifact/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Here is a G-code artifact:\n\n[e2e-toolpath.gcode](/api/artifacts/e2e-toolpath.gcode)", timestamp: new Date().toISOString() });
        } else if (/artifact/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Here is a screenshot:\n\n![e2e-test](/api/artifacts/e2e-test.png)", timestamp: new Date().toISOString() });
        } else if (/stable html preview/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Stable previews:\n\n```html-preview\n<style>html,body{margin:0}.full{box-sizing:border-box;width:100%;padding:12px;background:#eef}</style><div class=\"full\">Full-width preview</div>\n```\n\n```html-preview\nBare preview text\n```", timestamp: new Date().toISOString() });
        } else if (/html preview/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Interactive result:\n\n```html-preview\n<style>body{margin:8px}.widget{display:inline-block;width:240px;background:#eef;padding:8px}#more{height:180px}</style><div class=\"widget\"><button onclick=\"more.hidden=!more.hidden\">Toggle</button><span id=\"ran\">waiting</span><div id=\"more\" hidden></div></div><script>ran.textContent='script ran'</script>\n```", timestamp: new Date().toISOString() });
        } else if (/invalid mermaid/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Here is an invalid Mermaid diagram:\n\n```mermaid\ngraph TD\n  A --> B\n  A -->\n```", timestamp: new Date().toISOString() });
        } else if (/mermaid/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Here is a Mermaid diagram:\n\n```mermaid\ngraph TD\n  A[Default dark node] --> B[Pastel node]\n  style B fill:#dbeafe\n```", timestamp: new Date().toISOString() });
        } else if (/help me prepare the launch brief/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "The launch brief is ready for review. Would you like me to check accessibility before we share it?", timestamp: new Date().toISOString() });
        } else if (/summarize the launch decision/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "The launch direction prioritizes faster handoffs backed by customer evidence.", timestamp: new Date().toISOString() });
        } else if (/markdown/i.test(message)) {
          appendMockMessage({ role: "assistant", content: "Here is **bold** markdown.\n\n- one\n- two\n\n```ts\nconst answer = 42;\n```", timestamp: new Date().toISOString() });
        } else {
          appendMockMessage({ role: "assistant", content: `Mock response${promptOptions?.images?.length ? " with image" : ""}.`, timestamp: new Date().toISOString() });
        }
        while (steeringQueue.length) deliverQueuedMessage(steeringQueue);
        mockSession.isStreaming = false;
        mockSession.isRetrying = false;
        clearRuntimeTimestamps();
        if (!withoutAgentEnd) {
          broadcastPiEvent({ type: "agent_end", messages: [...mockMessages], willRetry: false }, false);
          broadcastPiEvent({ type: "agent_settled" }, false);
        } else {
          broadcastRuntimeChanged();
        }
        while (followUpQueue.length) deliverQueuedMessage(followUpQueue);
        if (isCurrentSession(mockSession)) broadcast({ type: "state_changed", ...currentState() as object });
        if (withStaleRuntimeAfterEnd) {
          broadcast({
            type: "session_runtime_changed",
            sessionId: mockSession.sessionId,
            sessionFile: mockSession.sessionFile,
            runtime: {
              loaded: true,
              isRunning: true,
              isStreaming: true,
              isCompacting: false,
              pendingMessageCount: 0,
            },
          });
        }
      },
      retryFromFailure: async () => runMockRetryFromFailure(),
      abort: async () => { mockSession.isStreaming = false; mockSession.isRetrying = false; clearRuntimeTimestamps(); broadcastRuntimeChanged(); },
      abortCompaction: () => { compactionAbortRequested = true; },
      clearQueue: () => undefined,
      subscribe: () => undefined,
    };
    (mockSession as any).dispose = () => { lifecycleFor(mockSession.sessionId).disposes += 1; };
    return mockSession;
  }

  return { mockSessions, createMockSession, resetMockSessions, getMockLifecycle, setWebsiteWorkflowExtensionEnabled, setRecommendedAddonsExtensionEnabled, setSettingsSchemas };
}
