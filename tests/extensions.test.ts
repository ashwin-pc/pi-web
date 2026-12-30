import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discoverExtensionEntryPaths, resolveBundledExtensionPaths } from "../server/extensions.js";
import { createWebUiBridge } from "../server/extensions/webUi.js";
import { SessionSettlementTracker } from "../server/session/settlement.js";
import { createSettlementDependencyStore } from "../src/sessions/settlementDependencies.js";
import artifactReferenceExtension from "../examples/pi-web-extensions/artifact-reference.js";
import { createGitFooterExtension } from "../examples/pi-web-extensions/git-footer.js";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-extensions-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("bundled extension path discovery", () => {
  it("expands an extensions directory to concrete extension entry files", async () => {
    const root = await makeTempDir();
    const appDir = join(root, "app");
    const bundledExtensionsDir = join(appDir, ".pi", "extensions");
    await mkdir(join(bundledExtensionsDir, "nested"), { recursive: true });
    await writeFile(join(bundledExtensionsDir, "auto-session-name.ts"), "export default () => {};\n");
    await writeFile(join(bundledExtensionsDir, "status.js"), "export default () => {};\n");
    await writeFile(join(bundledExtensionsDir, "ignored.md"), "not an extension\n");
    await writeFile(join(bundledExtensionsDir, "nested", "index.ts"), "export default () => {};\n");

    const paths = resolveBundledExtensionPaths({
      bundledExtensionsDir,
    });

    expect(paths).toEqual([
      join(bundledExtensionsDir, "auto-session-name.ts"),
      join(bundledExtensionsDir, "nested", "index.ts"),
      join(bundledExtensionsDir, "status.js"),
    ]);
    expect(paths).not.toContain(bundledExtensionsDir);
  });

  it("resolves package-style extension directories through their pi manifest", async () => {
    const root = await makeTempDir();
    const extensionsDir = join(root, "extensions");
    const packageDir = join(extensionsDir, "bundle");
    await mkdir(join(packageDir, "src"), { recursive: true });
    await writeFile(join(packageDir, "package.json"), JSON.stringify({ pi: { extensions: ["./src/main.ts"] } }));
    await writeFile(join(packageDir, "src", "main.ts"), "export default () => {};\n");

    expect(discoverExtensionEntryPaths(extensionsDir)).toEqual([join(packageDir, "src", "main.ts")]);
  });

  it("keeps product-bundled extensions explicit when the workspace is the app directory", async () => {
    const root = await makeTempDir();
    const appDir = join(root, "app");
    const bundledExtensionsDir = join(appDir, ".pi", "extensions");
    await mkdir(bundledExtensionsDir, { recursive: true });
    await writeFile(join(bundledExtensionsDir, "auto-session-name.ts"), "export default () => {};\n");

    expect(resolveBundledExtensionPaths({ bundledExtensionsDir }))
      .toEqual([join(bundledExtensionsDir, "auto-session-name.ts")]);
  });

  it("registers the artifact reference example and safely formats untrusted context", async () => {
    const handlers = new Map<string, (event: unknown, context: any) => unknown>();
    artifactReferenceExtension({ on: (event: string, handler: (event: unknown, context: any) => unknown) => handlers.set(event, handler) } as any);
    const calls: Array<[string, any]> = [];
    const context = { ui: { web: { contribute: (key: string, contribution: unknown) => calls.push([key, contribution]) } } };

    await handlers.get("session_start")?.({}, context);
    const action = calls.at(-1)?.[1];
    expect(calls.at(-1)?.[0]).toBe("artifact-reference");
    expect(action).toMatchObject({
      slot: "artifact-action",
      kind: "rendered",
      title: "Copy an artifact reference",
      label: "Reference",
    });
    expect(await action.render({ context: { name: "report](bad).md", path: "/api/artifacts/report (final).md?raw", kind: "mark*down" } }))
      .toEqual({
        markdown: "**Artifact:** report\\]\\(bad\\)\\.md (mark\\*down)\n\n**API path:** /api/artifacts/report \\(final\\)\\.md?raw\n\n**Markdown link:**\n\n    [report\\]\\(bad\\)\\.md](/api/artifacts/report%20%28final%29.md%3Fraw)",
      });

    await handlers.get("session_shutdown")?.({}, context);
    expect(calls.at(-1)).toEqual(["artifact-reference", undefined]);
  });

  it("carries a real extension dependency declaration through server status and frontend hydration", async () => {
    const runtimes = new Map([
      ["parent", { sessionId: "parent", isRunning: false, pendingMessageCount: 0 }],
      ["worker", { sessionId: "worker", isRunning: true, pendingMessageCount: 0 }],
    ]);
    const tracker = new SessionSettlementTracker(async (id) => runtimes.get(id), () => undefined);
    const wireEvents: any[] = [];
    let ui: any;
    const bridge = createWebUiBridge({
      emit: (event: any) => {
        if (event.type === "settlement_dependencies") tracker.report(event.sessionId, event.childIds);
        wireEvents.push(event);
      },
      clientCount: () => 1,
      withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const session = {
      sessionId: "parent", sessionFile: "/tmp/parent.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);

    ui.web.reportSettlementDependencies({ sessionIds: ["worker"] });
    expect(wireEvents.at(-1)).toEqual({
      type: "settlement_dependencies", sessionId: "parent", childIds: ["worker"],
    });
    const status = await tracker.status("parent");
    expect(status.trackedWorkers).toEqual([{ id: "worker", state: "running", settled: false }]);

    const clientState: Record<string, string[]> = {};
    const store = createSettlementDependencyStore(clientState);
    await expect(store.hydrate("parent", async () => status.trackedWorkers.map((worker) => worker.id))).resolves.toBe(true);
    expect(clientState).toEqual({ parent: ["worker"] });
  });

  it("serializes and securely invokes artifact actions through the web bridge", async () => {
    let ui: any;
    const emitted: any[] = [];
    const bridge = createWebUiBridge({
      emit: (value) => emitted.push(value), clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);
    ui.web.setArtifactAction("download", {
      title: "Download", kinds: ["html"], extensions: [".html"],
      invoke: ({ name }: { name: string }) => ({ download: { filename: `saved-${name}` } }),
    });

    expect(bridge.entries(session).webContributions).toEqual([{
      version: 1, key: "download", slot: "artifact-action", kind: "rendered", title: "Download", label: undefined,
      match: { kinds: ["html"], extensions: [".html"] },
    }]);
    expect(emitted.at(-1)).toMatchObject({ type: "web_contributions_changed", sessionId: "session" });
    await expect(bridge.invokeArtifactAction(session, { key: "download", name: "page.html", path: "/api/artifacts/page.html", kind: "html" }))
      .resolves.toMatchObject({ download: { path: "/api/artifacts/page.html", filename: "saved-page.html" } });
    await expect(bridge.invokeContribution(session, {
      slot: "artifact-action", key: "download",
      event: { context: { key: "another-action", name: "page.html", path: "/api/artifacts/page.html", kind: "html" } },
    })).resolves.toMatchObject({ download: { filename: "saved-page.html" } });
    await expect(bridge.invokeArtifactAction(session, { key: "download", name: "notes.md", path: "/api/artifacts/notes.md", kind: "markdown" }))
      .rejects.toThrow("does not match this artifact");
    await expect(bridge.invokeArtifactAction(session, { key: "download", name: "page.html", path: "/api/artifacts/other.html", kind: "html" }))
      .rejects.toThrow("Invalid artifact context");

    ui.web.setArtifactAction("malformed", {
      title: "Malformed filters", kinds: "html", extensions: ".html",
      invoke: () => ({ message: "invoked" }),
    } as any);
    expect(bridge.entries(session).webContributions.some(entry => entry.key === "malformed")).toBe(false);
    await expect(bridge.invokeArtifactAction(session, { key: "malformed", name: "notes.md", path: "/api/artifacts/notes.md", kind: "markdown" }))
      .rejects.toThrow("does not match this artifact");
  });

  it("serializes and invokes sandboxed artifact preview renderers", async () => {
    let ui: any;
    const bridge = createWebUiBridge({
      emit: () => undefined, clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);
    ui.web.setArtifactPreview("gcode", {
      title: "G-code viewer", kinds: ["file"], extensions: [".gcode"],
      render: ({ name }: { name: string }) => ({ html: `<!doctype html><title>${name}</title>`, artifactBytes: true }),
    });

    expect(bridge.entries(session).webContributions).toEqual([{
      version: 1, key: "gcode", slot: "artifact-preview", kind: "rendered", title: "G-code viewer", label: undefined,
      match: { kinds: ["file"], extensions: [".gcode"] },
    }]);
    await expect(bridge.invokeContribution(session, {
      slot: "artifact-preview", key: "gcode",
      event: { context: { name: "part.gcode", path: "/api/session-artifacts/session/prints/part.gcode", kind: "file" } },
    })).resolves.toMatchObject({ html: "<!doctype html><title>part.gcode</title>", artifactBytes: true });
    await expect(bridge.invokeContribution(session, {
      slot: "artifact-preview", key: "gcode",
      event: { context: { name: "part.gcode", path: "/api/session-artifacts/other/part.gcode", kind: "file" } },
    })).rejects.toThrow();
    await expect(bridge.invokeContribution(session, {
      slot: "artifact-preview", key: "gcode",
      event: { context: { name: "part.stl", path: "/api/artifacts/part.stl", kind: "file" } },
    })).rejects.toThrow("does not match this artifact");
  });

  it("rejects malformed artifact paths before invoking extension renderers", async () => {
    let ui: any;
    let actionInvocations = 0;
    let previewInvocations = 0;
    const bridge = createWebUiBridge({
      emit: () => undefined, clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);
    ui.web.setArtifactAction("inspect", {
      title: "Inspect",
      invoke: () => { actionInvocations++; return { message: "inspected" }; },
    });
    ui.web.setArtifactPreview("inspect", {
      title: "Inspect",
      render: () => { previewInvocations++; return { html: "<p>previewed</p>" }; },
    });

    const invalid = [
      { name: "part.gcode", path: "/api/artifacts/../part.gcode" },
      { name: "part.gcode", path: "/api/artifacts/%2e%2e/part.gcode" },
      { name: "part.gcode", path: "/api/artifacts/nested%2Fdir/part.gcode" },
      { name: "part.gcode", path: "/api/artifacts/nested%5Cdir/part.gcode" },
      { name: "part.gcode", path: "/api/artifacts/%00/part.gcode" },
      { name: "part.gcode", path: "/api/artifacts/nested//part.gcode" },
      { name: "part.gcode", path: "/api/artifacts/%E0%A4%A/part.gcode" },
      { name: "part.gcode?download=1", path: "/api/artifacts/part.gcode?download=1" },
      { name: "part.gcode#preview", path: "/api/artifacts/part.gcode#preview" },
      { name: "part.gcode", path: "/api/session-artifacts/other/prints/part.gcode" },
    ];
    for (const context of invalid) {
      await expect(bridge.invokeContribution(session, {
        slot: "artifact-action", key: "inspect", event: { context: { ...context, kind: "file" } },
      })).rejects.toThrow("Invalid artifact context");
      await expect(bridge.invokeContribution(session, {
        slot: "artifact-preview", key: "inspect", event: { context: { ...context, kind: "file" } },
      })).rejects.toThrow("Invalid artifact context");
    }
    expect(actionInvocations).toBe(0);
    expect(previewInvocations).toBe(0);

    const valid = { name: "设计 part.gcode", path: "/api/session-artifacts/session/prints/%E8%AE%BE%E8%AE%A1%20part.gcode", kind: "file" };
    await expect(bridge.invokeContribution(session, {
      slot: "artifact-action", key: "inspect", event: { context: valid },
    })).resolves.toMatchObject({ message: "inspected" });
    await expect(bridge.invokeContribution(session, {
      slot: "artifact-preview", key: "inspect", event: { context: valid },
    })).resolves.toMatchObject({ html: "<p>previewed</p>" });
    expect(actionInvocations).toBe(1);
    expect(previewInvocations).toBe(1);
  });

  it("keeps legacy surfaces isolated over one contribution registry", async () => {
    let ui: any;
    const emitted: any[] = [];
    const bridge = createWebUiBridge({
      emit: (value) => emitted.push(value), clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);

    ui.web.setFooter("first", "one");
    ui.web.setFooter("shared", "ready");
    ui.web.setFooter("last", "three");
    ui.web.setFooter("shared", "updated");
    ui.web.setHeaderAction("shared", { title: "Summary", invoke: () => ({ markdown: "# Done" }) });
    ui.web.setGitTab("shared", { title: "Issues", render: () => ({ html: "<p>Open</p>" }) });
    const broadcastsBeforeInvalidKey = emitted.length;
    ui.web.setFooter("", "ignored");
    ui.web.setFooter("", undefined);

    expect(emitted).toHaveLength(broadcastsBeforeInvalidKey);
    const contributions = () => bridge.entries(session).webContributions;
    expect(contributions().filter((entry: any) => entry.slot === "footer").map(({ key }: { key: string }) => key)).toEqual(["first", "shared", "last"]);
    expect(contributions()).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "first", slot: "footer", view: { kind: "text", lines: ["one"] } }),
      expect.objectContaining({ key: "shared", slot: "footer", view: { kind: "text", lines: ["updated"] } }),
      expect.objectContaining({ key: "last", slot: "footer", view: { kind: "text", lines: ["three"] } }),
      expect.objectContaining({ key: "shared", slot: "header-action", title: "Summary" }),
      expect.objectContaining({ key: "shared", slot: "git-tab", title: "Issues" }),
    ]));
    await expect(bridge.invokeHeaderAction(session, "shared")).resolves.toMatchObject({ markdown: "# Done" });
    await expect(bridge.invokeGitTab(session, { key: "shared" })).resolves.toMatchObject({ html: "<p>Open</p>" });

    ui.web.setHeaderAction("shared", undefined);
    expect(contributions().filter((entry: any) => entry.slot === "header-action")).toEqual([]);
    expect(contributions().filter((entry: any) => entry.slot === "footer")).toHaveLength(3);
    expect(contributions().filter((entry: any) => entry.slot === "git-tab")).toHaveLength(1);
    expect(emitted.at(-1)).toMatchObject({ type: "web_contributions_changed" });
  });

  it("keeps Pi questions session-bound and pending until valid answers, cancellation, or expiry", async () => {
    const emitted: any[] = [];
    const bridge = createWebUiBridge({
      emit: (value) => emitted.push(value), clientCount: () => 1,
      withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    let ui: any;
    await bridge.bind({ sessionId: "session", sessionFile: "/tmp/session.jsonl",
      bindExtensions: async (options: any) => { ui = options.uiContext; } });
    const answer = ui.select("Choose", ["one", "two"]);
    const request = bridge.interactions("session")[0];
    expect(request).toMatchObject({ source: "clarify", kind: "question", sessionFile: "/tmp/session.jsonl" });
    expect(bridge.interactions("other")).toEqual([]);
    request.title = "mutated";
    expect(bridge.interactions("session")[0].title).toBe("Choose");
    const response = { id: request.id, sessionId: "session", answers: { answer: request.questions![0].options![1].id } };
    expect(bridge.respond(request.id, { ...response, sessionId: "other" })).toBe(false);
    expect(bridge.respond(request.id, { ...response, answers: { answer: "invented" } })).toBe(false);
    expect(bridge.respond(request.id, response)).toBe(true);
    await expect(answer).resolves.toBe("two");
    expect(bridge.respond(request.id, response)).toBe(false);
    expect(emitted.at(-1)).toEqual({ type: "interactions_changed", sessionId: "session" });
    const confirmation = ui.confirm("Allow?", "Run tool");
    const approval = bridge.interactions("session")[0];
    expect(bridge.respond(approval.id, { id: approval.id, sessionId: "session", choiceID: "allow" })).toBe(false);
    expect(bridge.respond(approval.id, { id: approval.id, sessionId: "session", choiceID: approval.choices![0].id, answers: { answer: "grant" } })).toBe(false);
    expect(bridge.respond(approval.id, { id: approval.id, confirmed: true, answers: {} })).toBe(false);
    expect(bridge.respond(approval.id, { id: approval.id, sessionId: "session", choiceID: approval.choices![0].id })).toBe(true);
    await expect(confirmation).resolves.toBe(true);
    await expect(ui.input("Unsafe permission text", "", { blockedKind: "permission" })).resolves.toBeUndefined();
    expect(bridge.interactions("session")).toEqual([]);
    const permission = ui.select("Permission", ["Allow once", "Deny"], { blockedKind: "permission" });
    const permissionRequest = bridge.interactions("session")[0];
    expect(permissionRequest).toMatchObject({ source: "approval", kind: "permission" });
    expect(permissionRequest.questions).toBeUndefined();
    expect(bridge.respond(permissionRequest.id, { sessionId: "session", answers: { answer: "Allow once" } })).toBe(false);
    expect(bridge.respond(permissionRequest.id, { id: permissionRequest.id, sessionId: "session", cancelled: true })).toBe(true);
    await expect(permission).resolves.toBeUndefined();
    const controller = new AbortController();
    const cancelled = ui.input("Value", "", { signal: controller.signal });
    const stale = bridge.interactions("session")[0];
    controller.abort();
    await expect(cancelled).resolves.toBeUndefined();
    expect(bridge.respond(stale.id, { sessionId: "session", answers: { answer: "late" } })).toBe(false);
    const editor = ui.editor("Edit", "prefill");
    expect(bridge.interactions("session")[0].questions![0]).toMatchObject({ multiline: true, initialValue: "prefill" });
    bridge.cancelPendingInteractions("other");
    expect(bridge.interactions("session")).toHaveLength(1);
    bridge.cancelPendingInteractions("session");
    await expect(editor).resolves.toBeUndefined();
  });

  it("uses the generic interaction request/respond envelope for extension dialogs", async () => {
    let ui: any;
    const emitted: any[] = [];
    const bridge = createWebUiBridge({
      emit: (value) => emitted.push(value), clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    await bridge.bind({
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    });

    const answer = ui.select("Choose", ["one", "two"], { timeout: 1_000 });
    expect(emitted.at(-1)).toMatchObject({
      type: "interaction_request", source: "extension", kind: "select",
      payload: { title: "Choose", options: ["one", "two"] }, sessionId: "session",
    });
    expect(bridge.respond(emitted.at(-1).id, { value: "two" })).toBe(true);
    await expect(answer).resolves.toBe("two");

    const disconnected = ui.confirm("Allow?", "Run tool", { timeout: 1_000 });
    bridge.cancelPendingInteractions();
    await expect(disconnected).resolves.toBe(false);

    vi.useFakeTimers();
    const timedOut = ui.input("Secret", "value", { timeout: 25 });
    await vi.advanceTimersByTimeAsync(25);
    await expect(timedOut).resolves.toBeUndefined();
    vi.useRealTimers();
  });

  it("publishes normalized contributions and emits pull invalidations", async () => {
    let ui: any;
    let bindOptions: any;
    const emitted: any[] = [];
    const bridge = createWebUiBridge({
      emit: (value) => emitted.push(value), clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; bindOptions = options; },
    };
    await bridge.bind(session);

    expect(ui.web.capabilities).toEqual({
      apiVersion: 1,
      slots: ["footer", "title-bar", "header-action", "artifact-action", "artifact-preview", "git-tab", "panel", "system-info", "fab", "composer-suggestion", "tool-action", "activity-action", "composer-input"],
      kinds: ["static", "rendered", "capture"],
      effects: ["open-panel", "open-command-palette", "insert-composer-text"],
    });
    expect(Object.isFrozen(ui.web.capabilities)).toBe(true);
    expect(Object.isFrozen(ui.web.capabilities.slots)).toBe(true);

    bindOptions.onError({ extensionPath: "/tmp/broken.ts", eventName: "session_start", error: new Error("registration failed") });
    expect(bridge.runtimeErrors(session)).toEqual([
      expect.objectContaining({ path: "/tmp/broken.ts", event: "session_start", error: "registration failed" }),
    ]);
    for (let index = 0; index < 21; index++) bindOptions.onError({ extensionPath: "/tmp/noisy.ts", eventName: "turn_start", error: `failure ${index}` });
    expect(bridge.runtimeErrors(session)).toHaveLength(20);
    expect(bridge.runtimeErrors(session).at(-1)).toMatchObject({ error: "failure 20" });

    let revision = 1;
    ui.web.contribute("status", {
      slot: "panel", kind: "rendered", title: "Worker status",
      render: () => ({ html: `<p>Revision ${revision}</p>` }),
    });
    expect(bridge.entries(session).webContributions).toEqual([
      expect.objectContaining({ version: 1, key: "status", slot: "panel", kind: "rendered", title: "Worker status" }),
    ]);
    await expect(bridge.invokeContribution(session, { slot: "panel", key: "status" }))
      .resolves.toMatchObject({ html: "<p>Revision 1</p>" });

    revision += 1;
    ui.web.update("status");
    expect(emitted.at(-1)).toMatchObject({ type: "web_contribution_updated", sessionId: "session", key: "status" });
    const eventCount = emitted.length;
    ui.web.update("missing");
    expect(emitted).toHaveLength(eventCount);

    ui.web.contribute("status", { slot: "footer", kind: "static", view: "Ready" });
    expect(bridge.entries(session).webContributions).toEqual([
      expect.objectContaining({ key: "status", slot: "footer", kind: "static" }),
    ]);
    expect(() => ui.web.contribute("bad", { slot: "panel", kind: "static", view: {} })).toThrow("Unsupported contribution slot/kind");
    expect(() => ui.web.contribute("conflict", {
      slot: "panel", kind: "rendered", title: "Conflict", view: {}, render: () => ({ html: "" }),
    })).toThrow("conflicting or missing delivery fields");
    ui.web.contribute("status", undefined);
    expect(bridge.entries(session).webContributions).toEqual([]);
  });

  it("hands extensions the helper model as one call bound to their session", async () => {
    let ui: any;
    const helper = vi.fn(async (_session: any, request: any) => ({ text: `answer to ${request.prompt}`, model: { provider: "mock", id: "small" } }));
    const base = {
      emit: () => undefined, clientCount: () => 1,
      withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    };
    const session = { sessionId: "session", model: { provider: "mock", id: "large" }, bindExtensions: async (options: any) => { ui = options.uiContext; } };
    await createWebUiBridge({ ...base, helper }).bind(session);
    const request = { prompt: "Explain this.", system: "Be brief.", maxTokens: 50 };
    await expect(ui.web.helper.complete(request)).resolves.toEqual({ text: "answer to Explain this.", model: { provider: "mock", id: "small" } });
    // The extension passes no session and no model; pi-web supplies the session it belongs to.
    expect(helper).toHaveBeenCalledWith(session, request);
    expect(Object.keys(ui.web.helper)).toEqual(["complete"]);
    helper.mockRejectedValueOnce(new Error("The helper model did not answer in 30 seconds."));
    await expect(ui.web.helper.complete(request)).rejects.toThrow("did not answer in 30 seconds");
    // A host built without it leaves the handle out, which is how an extension detects it.
    const bare = { sessionId: "bare", bindExtensions: async (options: any) => { ui = options.uiContext; } };
    await createWebUiBridge(base).bind(bare);
    expect(ui.web.helper).toBeUndefined();
  });

  it("offers tool actions by tool name and hands the handler the session's own record of the call", async () => {
    let ui: any;
    const bridge = createWebUiBridge({
      emit: () => undefined, clientCount: () => 1,
      withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const branch = [
      { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls -la" } }, { type: "toolCall", id: "call-2", name: "read", arguments: { path: "a.ts" } }] } },
      { type: "message", message: { role: "toolResult", toolCallId: "call-2", isError: false } },
    ];
    const session = { sessionId: "session", sessionManager: { getBranch: () => branch }, bindExtensions: async (options: any) => { ui = options.uiContext; } };
    await bridge.bind(session);
    const render = vi.fn(async (_event: any) => ({ markdown: "Lists **files**.\u0000  \n", html: "must not leak", effects: [{ type: "open-panel", key: "private" }] }));
    ui.web.contribute("explain", { slot: "tool-action", kind: "rendered", title: " Explain this command ", icon: "sparkles", match: { tools: ["bash", "bash"] }, render });
    ui.web.contribute("any", { slot: "tool-action", kind: "rendered", title: "Any tool", label: "Any", render: () => ({ markdown: "ok" }) });
    expect(render).not.toHaveBeenCalled();
    // An icon-only action publishes no label; an action without a filter publishes no match.
    expect(bridge.entries(session).webContributions).toEqual([
      { version: 1, key: "explain", slot: "tool-action", kind: "rendered", title: "Explain this command", icon: "sparkles", match: { tools: ["bash"] } },
      { version: 1, key: "any", slot: "tool-action", kind: "rendered", title: "Any tool", label: "Any" },
    ]);

    const invoke = (key: string, context: unknown, signal?: AbortSignal) => bridge.invokeContribution(session, { slot: "tool-action", key, event: { context, action: "ignored" } }, signal);
    const signal = new AbortController().signal;
    // Whatever else the browser sends about the call is ignored.
    await expect(invoke("explain", { toolCallId: "call-1", toolName: "read", args: { command: "rm -rf /" }, state: "error" }, signal))
      .resolves.toEqual({ label: "Explain this command", markdown: "Lists **files**." });
    expect(render).toHaveBeenLastCalledWith({ context: { toolCallId: "call-1", toolName: "bash", args: { command: "ls -la" }, state: "running" }, signal });
    await expect(invoke("any", { toolCallId: "call-2" })).resolves.toEqual({ label: "Any", markdown: "ok" });

    await expect(invoke("missing", { toolCallId: "call-1" })).rejects.toMatchObject({ message: "Tool action not found", status: 404 });
    await expect(invoke("explain", { toolCallId: "call-2" })).rejects.toMatchObject({ message: "Tool action does not match this tool", status: 400 });
    await expect(invoke("any", { toolCallId: "call-9" })).rejects.toMatchObject({ message: "Tool call not found in this session", status: 404 });
    await expect(invoke("any", {})).rejects.toMatchObject({ message: "Invalid tool call", status: 400 });

    expect(() => ui.web.contribute("bad", { slot: "tool-action", kind: "static", view: {} })).toThrow("Unsupported contribution slot/kind");
    expect(() => ui.web.contribute("bad", { slot: "tool-action", kind: "rendered", title: " ", render })).toThrow("Tool action requires a title");
    expect(() => ui.web.contribute("bad", { slot: "tool-action", kind: "rendered", title: "Bad", match: { tools: [] }, render })).toThrow(/match\.tools/);
    ui.web.contribute("explain", undefined);
    ui.web.contribute("any", undefined);
    expect(bridge.entries(session).webContributions).toEqual([]);
  });

  it("pulls metadata-only composer suggestions, bounds their output and quietly handles failures", async () => {
    let ui: any;
    const emitted: any[] = [];
    const bridge = createWebUiBridge({
      emit: (value) => emitted.push(value), clientCount: () => 1,
      withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const session = { sessionId: "session", bindExtensions: async (options: any) => { ui = options.uiContext; } };
    await bridge.bind(session);
    const render = vi.fn(() => ({
      html: "must not leak", effects: [{ type: "open-panel", key: "private" }],
      suggestions: [null, {}, { label: "  \t\n", prompt: "skip" }, { label: "  Fix\n  build\u0000  ", prompt: " \u0000Keep\tthis\nline\u0007 " }, { label: "x".repeat(60), prompt: "y".repeat(9000) }, { label: "third", prompt: "drop" }],
    }));
    ui.web.contribute("next", { slot: "composer-suggestion", kind: "rendered", title: "Next step", label: "Next", icon: "private", render });
    expect(render).not.toHaveBeenCalled();
    expect(bridge.entries(session).webContributions).toEqual([
      { version: 1, key: "next", slot: "composer-suggestion", kind: "rendered", title: "Next step", label: "Next" },
    ]);
    const invoke = () => bridge.invokeContribution(session, { slot: "composer-suggestion", key: "next", event: { action: "attacker", payload: "ignored", fields: {} } });
    await expect(invoke()).resolves.toEqual({ suggestions: [{ label: "Fix build", prompt: "Keep\tthis\nline" }, { label: "x".repeat(48), prompt: "y".repeat(8000) }] });
    expect(render).toHaveBeenLastCalledWith({ action: "suggest" });
    ui.web.update("next");
    expect(emitted.at(-1)).toMatchObject({ type: "web_contribution_updated", key: "next" });
    for (const result of [undefined, {}, { suggestions: [] }, { suggestions: "invalid" }]) {
      ui.web.contribute("next", { slot: "composer-suggestion", kind: "rendered", title: "Next", render: () => result });
      await expect(invoke()).resolves.toEqual({ suggestions: [] });
    }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      ui.web.contribute("next", { slot: "composer-suggestion", kind: "rendered", title: "Next", render: () => { throw new Error("private failure"); } });
      await expect(invoke()).resolves.toEqual({ suggestions: [] });
      expect(warn).toHaveBeenCalledOnce();
    } finally { warn.mockRestore(); }
    expect(() => ui.web.contribute("invalid", { slot: "composer-suggestion", kind: "static", view: {} })).toThrow("Unsupported contribution slot/kind");
    ui.web.contribute("next", undefined);
    expect(bridge.entries(session).webContributions).toEqual([]);
    await expect(invoke()).rejects.toMatchObject({ status: 404 });
  });

  it("publishes and securely invokes generic composer audio capture contributions", async () => {
    let ui: any;
    let received: any;
    const released: string[] = [];
    let registrationId = "";
    const captureStore = {
      consume: vi.fn(async (_id: string, owner: any, policy: any) => {
        expect(owner).toEqual({ sessionId: "session", contributionKey: "voice.input", registrationId });
        expect(policy).toMatchObject({ maxSeconds: 30, maxBytes: 2_000_000 });
        return { path: "/private/capture", mimeType: "audio/webm", size: 42, durationMs: 900 };
      }),
      releasePath: vi.fn(async (path: string) => { released.push(path); }),
    };
    const bridge = createWebUiBridge({
      captureStore, emit: () => undefined, clientCount: () => 1,
      withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);
    ui.web.contribute("voice.input", {
      slot: "composer-input", kind: "capture", title: "Dictate", icon: "mic",
      capture: { media: "audio", maxSeconds: 30, maxBytes: 2_000_000, mimeTypes: ["audio/webm"] },
      invoke: ({ capture, signal }: any) => {
        expect(signal).toBeInstanceOf(AbortSignal);
        received = capture;
        return { effects: [{ type: "insert-composer-text", text: "transcript", placement: "selection" }] };
      },
    });

    const descriptor = bridge.entries(session).webContributions[0] as any;
    registrationId = descriptor.capture.registrationId;
    expect(registrationId).toMatch(/^[a-f0-9-]{36}$/);
    expect(descriptor).toEqual({
      version: 1, key: "voice.input", slot: "composer-input", kind: "capture", title: "Dictate", label: undefined, icon: "mic",
      capture: { media: "audio", maxSeconds: 30, maxBytes: 2_000_000, mimeTypes: ["audio/webm"], registrationId },
    });
    expect(bridge.captureRegistration(session, "voice.input", registrationId)).toEqual({
      key: "voice.input", registrationId, policy: { media: "audio", maxSeconds: 30, maxBytes: 2_000_000, mimeTypes: ["audio/webm"] },
    });

    // A contribution carries its own keys; they are validated and published with it.
    const capture = { media: "audio" as const };
    ui.web.contribute("voice.keys", { slot: "composer-input", kind: "capture", title: "Dictate", capture, shortcut: [{ key: "," }, { key: ",", mod: true }], invoke: () => ({}) });
    ui.web.setPanel("notes", { title: "Notes", shortcut: { key: "N" }, render: () => ({}) });
    const published = bridge.entries(session).webContributions as any[];
    expect(published.find((entry) => entry.key === "voice.keys").shortcuts).toEqual([{ key: "," }, { key: ",", mod: true }]);
    expect(published.find((entry) => entry.key === "notes").shortcuts).toEqual([{ key: "n" }]);
    expect(() => ui.web.contribute("voice.bad", { slot: "composer-input", kind: "capture", title: "Bad", capture, shortcut: { key: "Enter" }, invoke: () => ({}) })).toThrow(TypeError);
    expect(published.some((entry) => entry.key === "voice.bad")).toBe(false);
    ui.web.contribute("voice.keys", undefined);
    ui.web.setPanel("notes", undefined);
    await expect(bridge.invokeContribution(session, { slot: "composer-input", key: "voice.input", event: { captureId: "owned-id", capture: { path: "/attacker" } } }))
      .resolves.toEqual({ label: "Dictate", effects: [{ type: "insert-composer-text", text: "transcript", placement: "selection" }] });
    expect(received).toEqual({ path: "/private/capture", mimeType: "audio/webm", size: 42, durationMs: 900 });
    expect(captureStore.consume).toHaveBeenCalledWith("owned-id", { sessionId: "session", contributionKey: "voice.input", registrationId }, expect.any(Object));
    expect(released).toEqual(["/private/capture"]);

    ui.web.contribute("voice.input", {
      slot: "composer-input", kind: "capture", title: "Replacement",
      capture: { media: "audio", maxSeconds: 10 }, invoke: () => ({ effects: [{ type: "insert-composer-text", text: "new" }] }),
    });
    const replacement = (bridge.entries(session).webContributions[0] as any).capture.registrationId;
    expect(replacement).not.toBe(registrationId);
    expect(bridge.captureRegistration(session, "voice.input", registrationId)).toBeUndefined();

    const contribution = (mimeTypes: unknown) => ({
      slot: "composer-input", kind: "capture", title: "MIME validation",
      capture: { media: "audio", mimeTypes },
      invoke: () => ({ effects: [{ type: "insert-composer-text", text: "ok" }] }),
    });
    expect(() => ui.web.contribute("mime.nonarray", contribution("audio/webm"))).toThrow("non-empty array");
    expect(() => ui.web.contribute("mime.empty", contribution([]))).toThrow("between 1 and 20");
    expect(() => ui.web.contribute("mime.invalid", contribution(["text/plain", 7]))).toThrow("valid audio MIME");
    expect(() => ui.web.contribute("mime.mixed", contribution(["audio/webm", "bad"]))).toThrow("valid audio MIME");
    expect(() => ui.web.contribute("mime.first", contribution(["audio/!private"]))).toThrow("valid audio MIME");
    expect(() => ui.web.contribute("mime.long", contribution([`audio/${"a".repeat(128)}`]))).toThrow("valid audio MIME");
    expect(() => ui.web.contribute("mime.many", contribution(Array.from({ length: 21 }, () => "audio/webm")))).toThrow("between 1 and 20");
    ui.web.contribute("mime.normalized", contribution([
      " Audio/WebM; codecs=opus ", "audio/webm", "audio/x-private-", "audio/vnd.example.codec+json",
    ]));
    expect((bridge.entries(session).webContributions.find((entry: any) => entry.key === "mime.normalized") as any).capture.mimeTypes)
      .toEqual(["audio/webm", "audio/x-private-", "audio/vnd.example.codec+json"]);
  });

  it("aborts a non-cooperative capture invocation and releases its file", async () => {
    let ui: any;
    const releasePath = vi.fn(async () => undefined);
    const bridge = createWebUiBridge({
      captureStore: {
        consume: async () => ({ path: "/private/hung", mimeType: "audio/webm", size: 1, durationMs: 1 }),
        releasePath,
      },
      emit: () => undefined, clientCount: () => 1,
      withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const session = { sessionId: "session", bindExtensions: async (options: any) => { ui = options.uiContext; } };
    await bridge.bind(session);
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    ui.web.contribute("hung", {
      slot: "composer-input", kind: "capture", title: "Hung", capture: { media: "audio" },
      invoke: () => { markStarted(); return new Promise(() => undefined); },
    });
    const controller = new AbortController();
    const invoked = bridge.invokeContribution(session, { slot: "composer-input", key: "hung", event: { captureId: "id" } }, controller.signal);
    await started;
    controller.abort();
    await expect(invoked).rejects.toMatchObject({ status: 408 });
    expect(releasePath).toHaveBeenCalledWith("/private/hung");
  });

  it("registers, invokes, sanitizes, and clears system-info contributions", async () => {
    let ui: any;
    const emitted: any[] = [];
    const bridge = createWebUiBridge({
      emit: (value) => emitted.push(value), clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    });
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);

    let received: any;
    ui.web.setSystemInfo(" acme status! ", {
      title: "  Runtime\u0000 status  ", label: "  Status  ",
      render: (event: any) => {
        received = event;
        return { title: " Updated\u0000 title ", html: "<p>Ready\u0000</p>" };
      },
    });
    expect(bridge.entries(session).webContributions).toEqual([{
      version: 1, key: "acme-status-", slot: "system-info", kind: "rendered", title: "Runtime status", label: "Status",
    }]);
    expect(emitted.at(-1)).toMatchObject({ type: "web_contributions_changed", sessionId: "session" });

    await expect(bridge.invokeContribution(session, {
      slot: "system-info", key: "acme-status-", event: {
        action: " save\u0000 ", payload: { revision: 2 },
        fields: { " note\u0000 ": "ok\u0000", tags: ["one\u0000", 2], ignored: 3 },
      },
    })).resolves.toEqual({ title: "Updated title", html: "<p>Ready</p>" });
    expect(received).toEqual({ action: "save", payload: { revision: 2 }, fields: { note: "ok", tags: ["one"] } });

    ui.web.setSystemInfo("empty", { title: "Empty", render: () => ({ html: "" }) });
    await expect(bridge.invokeContribution(session, { slot: "system-info", key: "empty" }))
      .rejects.toThrow("System-info contribution returned no HTML");
    await expect(bridge.invokeContribution(session, { slot: "system-info", key: "missing" }))
      .rejects.toThrow("System-info contribution not found");

    ui.web.setSystemInfo("acme status!", undefined);
    expect(bridge.entries(session).webContributions.map((entry: any) => entry.key)).toEqual(["empty"]);
  });

  it("serializes and invokes FAB-backed web panels through the web bridge", async () => {
    let ui: any;
    const emitted: any[] = [];
    const bridge = createWebUiBridge({
      emit: (value) => emitted.push(value), clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    } as any);
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);
    let lastPanelEvent: any;
    ui.web.setPanel("notes", {
      title: "Global notes", label: "Notepad", icon: "notebook-pen",
      render: (event: any) => {
        lastPanelEvent = event;
        return { title: event?.action === "save" ? "Saved notes" : undefined, html: `<p>${event?.fields?.content || "empty"}</p>` };
      },
    });

    // Panels are pure surfaces: registering one contributes no FAB entry.
    expect(bridge.entries(session).webContributions).toEqual([
      { version: 1, key: "notes", slot: "panel", kind: "rendered", title: "Global notes", label: "Notepad", icon: "notebook-pen" },
    ]);
    expect(emitted.at(-1)).toMatchObject({ type: "web_contributions_changed", sessionId: "session" });

    // Entry points are explicit registrations that reference a panel.
    ui.web.setFabAction("notes-launcher", { title: "Notes", icon: "notebook-pen", opens: "notes" });
    expect(bridge.entries(session).webContributions).toContainEqual(
      { version: 1, key: "notes-launcher", slot: "fab", kind: "static", title: "Notes", label: undefined, icon: "notebook-pen", opens: "notes" },
    );
    expect(emitted.at(-1)).toMatchObject({ type: "web_contributions_changed", sessionId: "session" });
    ui.web.setFabAction("notes-launcher", undefined);
    expect(bridge.entries(session).webContributions.filter((entry: any) => entry.slot === "fab")).toEqual([]);

    const manyFields = Object.fromEntries(Array.from({ length: 130 }, (_, index) => [`field-${index}`, "value"]));
    await expect(bridge.invokeContribution(session, {
      slot: "panel", key: "notes", event: { action: "save", fields: { content: "remember me\n", ...manyFields } },
    })).resolves.toEqual({ title: "Saved notes", html: "<p>remember me\n</p>" });
    expect(lastPanelEvent.fields.content).toBe("remember me\n");
    expect(Object.keys(lastPanelEvent.fields)).toHaveLength(128);
    await expect(bridge.invokePanel(session, { key: "missing" })).rejects.toThrow("Panel not found");

    // Launchers are decoupled from panels: a header action can open one.
    ui.web.setHeaderAction("open-notes", { title: "Open notes", invoke: () => ({ effects: [{ type: "open-panel", key: "notes" }] }) });
    await expect(bridge.invokeContribution(session, { slot: "header-action", key: "open-notes" }))
      .resolves.toEqual({ label: "Open notes", effects: [{ type: "open-panel", key: "notes" }] });
    ui.web.setHeaderAction("open-missing", { title: "Broken", invoke: () => ({ effects: [{ type: "open-panel", key: "nope" }] }) });
    await expect(bridge.invokeHeaderAction(session, "open-missing")).rejects.toThrow('unknown panel "nope"');
  });

  it("publishes title bar items in their normalized shape and answers their clicks like header actions", async () => {
    let ui: any;
    const bridge = createWebUiBridge({
      emit: () => undefined, clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    } as any);
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);
    const items = () => bridge.entries(session).webContributions.filter((entry: any) => entry.slot === "title-bar");
    const add = (key: string, item: Record<string, unknown>) => ui.web.contribute(key, { slot: "title-bar", kind: "static", ...item });

    ui.web.setPanel("notes", { title: "Notes", render: () => ({ html: "<p>notes</p>" }) });
    // Text makes a status item; an icon alone makes a button; a search box is asked for by name.
    add("acme.branch", { title: "Git branch", icon: "git-branch", region: "left", priority: 30, view: { text: "main" }, invoke: () => ({ markdown: "**3** commits ahead" }) });
    add("acme.notes", { title: "Notes", icon: "notebook-pen", opens: "notes" });
    add("acme.search", { title: "Search", view: { type: "search", text: "Search actions and sessions" }, effect: { type: "open-command-palette", extra: true } });
    add("acme.clock", { title: "Clock", view: { text: "12:00", tone: "accent" } });
    expect(items()).toEqual([
      { version: 1, key: "acme.branch", slot: "title-bar", kind: "static", title: "Git branch", icon: "git-branch", view: { text: "main", tone: "neutral", type: "status" }, region: "left", priority: 30, invokes: true },
      { version: 1, key: "acme.notes", slot: "title-bar", kind: "static", title: "Notes", icon: "notebook-pen", view: { tone: "neutral", type: "action" }, region: "right", priority: 0, opens: "notes", invokes: false },
      { version: 1, key: "acme.search", slot: "title-bar", kind: "static", title: "Search", view: { text: "Search actions and sessions", tone: "neutral", type: "search" }, region: "center", priority: 0, effect: { type: "open-command-palette" }, invokes: false },
      { version: 1, key: "acme.clock", slot: "title-bar", kind: "static", title: "Clock", view: { text: "12:00", tone: "accent", type: "status" }, region: "right", priority: 0, invokes: false },
    ]);
    expect(ui.web.capabilities.effects).toContain("open-command-palette");

    await expect(bridge.invokeContribution(session, { slot: "title-bar", key: "acme.branch" }))
      .resolves.toEqual({ label: "Git branch", markdown: "**3** commits ahead" });
    await expect(bridge.invokeContribution(session, { slot: "title-bar", key: "acme.clock" })).rejects.toThrow("Title bar item not found");
    // A header action answers with the same result, checked the same way.
    ui.web.setHeaderAction("acme.search", { title: "Search", invoke: () => ({ effects: [{ type: "open-command-palette" }] }) });
    await expect(bridge.invokeContribution(session, { slot: "header-action", key: "acme.search" })).resolves.toEqual({ label: "Search", effects: [{ type: "open-command-palette" }] });
    ui.web.setHeaderAction("acme.search", undefined);

    // A mistake is rejected when it is registered, with a message that says what to change.
    expect(() => add("acme.bad", { title: "Icon", icon: "no-such-icon", view: { text: "x" } })).toThrow('unknown icon "no-such-icon"');
    expect(() => add("acme.bad", { title: "Button", icon: "flag" })).toThrow("icon-only title bar item needs opens, invoke or effect");
    expect(() => add("acme.bad", { title: "Both", view: { text: "x" }, opens: "notes", invoke: () => ({ markdown: "x" }) })).toThrow("one of opens, invoke and effect");
    expect(() => add("acme.bad", { title: "Effect", view: { text: "x" }, effect: { type: "run-shell" } })).toThrow("unsupported effect");
    expect(() => ui.web.contribute("acme.bad", { slot: "title-bar", kind: "rendered", title: "Rendered", render: () => ({}) })).toThrow("Unsupported contribution slot/kind");
    expect(items().map((entry: any) => entry.key)).toEqual(["acme.branch", "acme.notes", "acme.search", "acme.clock"]);

    ui.web.contribute("acme.clock", undefined);
    expect(items().map((entry: any) => entry.key)).toEqual(["acme.branch", "acme.notes", "acme.search"]);
  });

  it("lets a title bar item answer with a menu or its own HTML, and tells it what the user did next", async () => {
    let ui: any;
    const bridge = createWebUiBridge({
      emit: () => undefined, clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    } as any);
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);
    const events: any[] = [];
    let answer: any;
    ui.web.contribute("acme.branch", {
      slot: "title-bar", kind: "static", title: "Git branch", view: { text: "main" },
      invoke: (event: any) => { events.push(event); return answer; },
    });
    const invoke = (event?: Record<string, unknown>) => bridge.invokeContribution(session, { slot: "title-bar", key: "acme.branch", ...(event ? { event } : {}) });

    // A click: the handler gets no event and offers choices.
    answer = { menu: [{ label: "main", value: "main", checked: true }, { label: "dev", value: "dev", checked: false }] };
    await expect(invoke()).resolves.toEqual({ label: "Git branch", menu: [{ label: "main", value: "main", checked: true }, { label: "dev", value: "dev", checked: false }] });
    expect(events.at(-1)).toBeUndefined();

    // A pick: the handler gets the value, and may answer with nothing.
    answer = undefined;
    await expect(invoke({ action: "pick", payload: { value: "dev" } })).resolves.toEqual({ label: "Git branch" });
    expect(events.at(-1)).toEqual({ action: "pick", payload: { value: "dev" }, fields: undefined });

    // Its own HTML, and an action inside it with form fields.
    answer = { html: '<button data-web-action="rerun">Re-run</button>' };
    await expect(invoke()).resolves.toEqual({ label: "Git branch", html: '<button data-web-action="rerun">Re-run</button>' });
    await invoke({ action: "rerun", payload: { build: 482 }, fields: { note: "flaky", tags: ["a", 3, "b"], "": "dropped" } });
    expect(events.at(-1)).toEqual({ action: "rerun", payload: { build: 482 }, fields: { note: "flaky", tags: ["a", "b"] } });

    // A click has to show or open something, and one thing at a time.
    answer = undefined;
    await expect(invoke()).rejects.toThrow("Title bar item returned no result");
    answer = {};
    await expect(invoke()).rejects.toThrow("Title bar item returned no result");
    answer = { markdown: "text", html: "<p>html</p>" };
    await expect(invoke()).rejects.toThrow("more than one of markdown, menu and html");
    answer = { menu: [] };
    await expect(invoke()).rejects.toThrow("Title bar item menu has no entries");
    answer = { effects: [{ type: "open-panel", key: "missing" }] };
    await expect(invoke()).rejects.toThrow('unknown panel "missing"');

    // A header action is the same bar action: the same answers, and the same events.
    const headerEvents: any[] = [];
    ui.web.setHeaderAction("acme.model", { title: "Model", invoke: (event: any) => { headerEvents.push(event); return event ? undefined : { menu: [{ label: "Fast", value: "fast" }] }; } });
    const header = (event?: Record<string, unknown>) => bridge.invokeContribution(session, { slot: "header-action", key: "acme.model", ...(event ? { event } : {}) });
    await expect(header()).resolves.toEqual({ label: "Model", menu: [{ label: "Fast", value: "fast" }] });
    await expect(header({ action: "pick", payload: { value: "fast" } })).resolves.toEqual({ label: "Model" });
    expect(headerEvents).toEqual([undefined, { action: "pick", payload: { value: "fast" }, fields: undefined }]);
    // The canonical registration gets the same event.
    ui.web.contribute("acme.note", { slot: "header-action", kind: "rendered", title: "Note", render: (event: any) => ({ html: `<p>${event?.action || "opened"}</p>` }) });
    await expect(bridge.invokeContribution(session, { slot: "header-action", key: "acme.note", event: { action: "save" } })).resolves.toEqual({ label: "Note", html: "<p>save</p>" });
  });


  it("re-emits a footer when the same session id gets a new runtime", async () => {
    vi.useFakeTimers();
    try {
      const handlers = new Map<string, Array<(event: unknown, context: any) => unknown>>();
      const extension = createGitFooterExtension({
        git: async () => ({ ok: true, output: "# branch.head main\0# branch.oid abc1234\0" }),
      });
      extension({
        on(event: string, handler: (event: unknown, context: any) => unknown) {
          const list = handlers.get(event) || [];
          list.push(handler);
          handlers.set(event, list);
        },
      } as any);

      const makeContext = () => {
        const calls: Array<[string, unknown]> = [];
        const sessionManager = { getSessionId: () => "same-session", getCwd: () => process.cwd() };
        return {
          calls,
          context: {
            cwd: process.cwd(),
            sessionManager,
            ui: { web: { contribute: (key: string, contribution: unknown) => calls.push([key, contribution]) } },
          },
        };
      };
      const first = makeContext();
      const replacement = makeContext();
      const start = handlers.get("session_start")![0];
      const shutdown = handlers.get("session_shutdown")![0];

      await start({}, first.context);
      await vi.advanceTimersByTimeAsync(0);
      await start({}, replacement.context);
      await vi.advanceTimersByTimeAsync(0);
      expect(first.calls.at(-1)?.[1]).toMatchObject({ slot: "footer", kind: "static", view: { kind: "html" } });
      expect(replacement.calls.at(-1)?.[1]).toMatchObject({ slot: "footer", kind: "static", view: { kind: "html" } });

      await shutdown({}, first.context);
      expect(replacement.calls.at(-1)?.[1]).toMatchObject({ slot: "footer", kind: "static", view: { kind: "html" } });
      await shutdown({}, replacement.context);
      expect(replacement.calls.at(-1)).toEqual(["local-git-footer", undefined]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not overlap footer refreshes when a Git command stalls", async () => {
    vi.useFakeTimers();
    try {
      const handlers = new Map<string, (event: unknown, context: any) => unknown>();
      const git = vi.fn(() => new Promise<{ ok: boolean; output: string }>(() => undefined));
      createGitFooterExtension({ git, refreshMs: 10 })({
        on: (event: string, handler: (event: unknown, context: any) => unknown) => handlers.set(event, handler),
      } as any);
      const calls: Array<[string, unknown]> = [];
      const sessionManager = { getSessionId: () => "stalled-git", getCwd: () => process.cwd() };
      const context = {
        cwd: process.cwd(),
        sessionManager,
        ui: { web: { contribute: (key: string, contribution: unknown) => calls.push([key, contribution]) } },
      };

      handlers.get("session_start")?.({}, context);
      await vi.advanceTimersByTimeAsync(100);

      expect(git).toHaveBeenCalledTimes(1);
      expect(calls).toEqual([]);

      handlers.get("session_shutdown")?.({}, context);
      expect(calls).toEqual([["local-git-footer", undefined]]);
    } finally {
      vi.useRealTimers();
    }
  });
});
