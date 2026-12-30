import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyEdits, summarize } from "../examples/pi-web-extensions/excalidraw/scene.js";
import { readPng, relativeFromName, resolveRead, sha256 } from "../examples/pi-web-extensions/excalidraw/store.js";
import { registerExcalidrawTool } from "../examples/pi-web-extensions/excalidraw/tool.js";
import { excalidrawPreview } from "../examples/pi-web-extensions/excalidraw/preview.js";
import excalidrawExtension from "../examples/pi-web-extensions/excalidraw/index.js";

let cwd: string;
let state: string;
const previous = process.env.PI_WEB_EXCALIDRAW_STATE_DIR;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "excalidraw-cwd-"));
  state = await mkdtemp(join(tmpdir(), "excalidraw-state-"));
  process.env.PI_WEB_EXCALIDRAW_STATE_DIR = state;
});
afterEach(async () => {
  if (previous === undefined) delete process.env.PI_WEB_EXCALIDRAW_STATE_DIR; else process.env.PI_WEB_EXCALIDRAW_STATE_DIR = previous;
  await rm(cwd, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

function tool() {
  let definition: any;
  registerExcalidrawTool({ registerTool: (value: any) => { definition = value; } } as any);
  const run = async (params: Record<string, unknown>) => definition.execute("call", params, undefined, undefined, { cwd });
  return { run, definition };
}
const text = (result: any) => result.content.find((part: any) => part.type === "text").text as string;

const shapes = [
  { type: "rectangle", id: "web", x: 0, y: 0, width: 180, height: 70, label: { text: "Web app" } },
  { type: "rectangle", id: "api", x: 300, y: 0, width: 180, height: 70, label: { text: "API" } },
  { type: "arrow", id: "a1", start: { id: "web" }, end: { id: "api" } },
];

describe("excalidraw names", () => {
  it("maps short names, paths and artifact URLs to one file", () => {
    expect(relativeFromName("auth-flow")).toBe("excalidraw/auth-flow.excalidraw");
    expect(relativeFromName("excalidraw/auth-flow.excalidraw")).toBe("excalidraw/auth-flow.excalidraw");
    expect(relativeFromName("/api/artifacts/excalidraw/auth-flow.excalidraw")).toBe("excalidraw/auth-flow.excalidraw");
    expect(relativeFromName("/api/session-artifacts/abc/excalidraw/auth-flow.excalidraw")).toBe("excalidraw/auth-flow.excalidraw");
  });
  it("rejects paths that leave the artifact directory", () => {
    expect(() => relativeFromName("../secrets")).toThrow(/Unsafe/);
    expect(() => relativeFromName("excalidraw/../../x")).toThrow(/Unsafe/);
    expect(() => relativeFromName("bad name")).toThrow(/letters/);
  });
});

describe("excalidraw tool", () => {
  it("creates a diagram and returns a link the chat can preview", async () => {
    const { run } = tool();
    const result = await run({ action: "create", name: "flow", title: "Flow", elements: shapes });
    expect(result.details.url).toBe("/api/artifacts/excalidraw/flow.excalidraw");
    expect(text(result)).toContain("[flow.excalidraw](/api/artifacts/excalidraw/flow.excalidraw)");
    const saved = JSON.parse(await readFile(join(cwd, ".pi/web/artifacts/excalidraw/flow.excalidraw"), "utf8"));
    expect(saved).toMatchObject({ type: "excalidraw", version: 2, piWeb: { title: "Flow" } });
    expect(saved.elements).toHaveLength(3);
    await expect(run({ action: "create", name: "flow", elements: shapes })).rejects.toThrow(/already exists/);
  });

  it("reads a compact summary with labels and bindings", async () => {
    const { run } = tool();
    await run({ action: "create", name: "flow", elements: shapes });
    const out = text(await run({ action: "read", name: "flow" }));
    expect(out).toContain(`rectangle web "Web app"  at 0,0  size 180x70`);
    expect(out).toContain("arrow a1  web -> api");
  });

  it("applies remove, patch and add in order", async () => {
    const { run } = tool();
    await run({ action: "create", name: "flow", elements: shapes });
    const result = await run({ action: "update", name: "flow",
      remove: ["a1"], patch: [{ id: "api", label: "Gateway", backgroundColor: "#b2f2bb" }],
      add: [{ type: "ellipse", id: "db", x: 600, y: 0, width: 160, height: 70, label: { text: "DB" } }] });
    expect(text(result)).toContain("Removed 1 element(s).");
    const out = text(await run({ action: "read", name: "flow" }));
    expect(out).toContain(`rectangle api "Gateway"`);
    expect(out).toContain("fill #b2f2bb");
    expect(out).toContain(`ellipse db "DB"`);
    expect(out).not.toContain("arrow a1");
    await expect(run({ action: "update", name: "flow", add: [{ type: "text", id: "db", x: 0, y: 0, text: "dup" }] })).rejects.toThrow(/already exists/);
  });

  it("keeps embedded image files when update replaces the elements", async () => {
    const { run } = tool();
    await run({ action: "create", name: "pic", elements: shapes });
    const path = join(cwd, ".pi/web/artifacts/excalidraw/pic.excalidraw");
    const scene = JSON.parse(await readFile(path, "utf8"));
    const image = { type: "image", id: "img", x: 0, y: 0, width: 10, height: 10, fileId: "f1" };
    scene.elements.push(image);
    scene.files = { f1: { id: "f1", mimeType: "image/png", dataURL: "data:image/png;base64,AAAA" }, unused: { id: "unused" } };
    await writeFile(path, JSON.stringify(scene));
    await run({ action: "update", name: "pic", elements: [image, shapes[0]] });
    const after = JSON.parse(await readFile(path, "utf8"));
    expect(Object.keys(after.files)).toEqual(["f1"]);
  });

  it("stores Mermaid for the browser to convert", async () => {
    const { run } = tool();
    await run({ action: "create", name: "m", mermaid: "flowchart LR\n A --> B" });
    const out = text(await run({ action: "read", name: "m" }));
    expect(out).toContain("Defined by Mermaid");
    expect(out).toContain("A --> B");
    await expect(run({ action: "create", name: "bad", mermaid: "x", elements: shapes })).rejects.toThrow(/either/);
  });

  it("lists diagrams", async () => {
    const { run } = tool();
    await run({ action: "create", name: "one", elements: shapes });
    await run({ action: "create", name: "nested/two", elements: shapes });
    expect(text(await run({ action: "list" }))).toBe("- excalidraw/one.excalidraw\n- nested/two.excalidraw");
  });
});

describe("excalidraw preview (read-only)", () => {
  async function open() {
    const { run } = tool();
    await run({ action: "create", name: "flow", elements: shapes });
    const preview = excalidrawPreview(() => cwd);
    const artifact = { name: "flow.excalidraw", path: "/api/artifacts/excalidraw/flow.excalidraw", kind: "file" as const };
    const view = await preview.render({ context: artifact });
    const file = await resolveRead(cwd, "excalidraw/flow.excalidraw");
    const connection = await preview.connect(artifact, { source: file.path, signal: new AbortController().signal, emit: () => true });
    const request = (command: string, payload: any) => connection.request({ command, payload }, { signal: new AbortController().signal }) as Promise<any>;
    return { view, file, request, run };
  }

  it("embeds the file's scene in view mode and asks for the bridge", async () => {
    const { view, file } = await open();
    expect(view.artifactBridge).toBe(true);
    expect(view.html).toContain(`"theme":"dark"`);
    expect(view.html).toContain(`"id":"web"`);
    expect(view.html).toContain(`"fileHash":"${sha256(await readFile(file.path, "utf8"))}"`);
    expect(view.html).toContain("viewModeEnabled: true");
  });

  it("has no command that writes the diagram", async () => {
    const { request, file } = await open();
    const before = await readFile(file.path, "utf8");
    for (const command of ["put", "save", "revert"]) await expect(request(command, {})).rejects.toThrow(/Unknown command/);
    expect(await readFile(file.path, "utf8")).toBe(before);
  });

  it("loads a large scene in chunks", async () => {
    const { request, run } = await open();
    await run({ action: "update", name: "flow", add: [{ type: "text", id: "big", x: 0, y: 0, text: "x".repeat(100_000) }] });
    const first = await request("load", { index: 0 });
    expect(first.total).toBeGreaterThan(1);
    let bytes = Buffer.from(first.data, "base64");
    for (let index = 1; index < first.total; index++) bytes = Buffer.concat([bytes, Buffer.from((await request("load", { index, token: first.token })).data, "base64")]);
    expect(JSON.parse(bytes.toString()).elements.find((e: any) => e.id === "big").text).toHaveLength(100_000);
    await expect(request("load", { index: 1, token: "stale" })).rejects.toThrow(/expired/);
  });

  it("caches the browser's picture for read with image:true, tied to the file version", async () => {
    const { request, file, run } = await open();
    const fileHash = sha256(await readFile(file.path, "utf8"));
    const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(16)]);
    await expect(request("png", { upload: "p", index: 1, total: 2, data: "" })).rejects.toThrow(/order/);
    await request("png", { upload: "p", index: 0, total: 1, data: png.toString("base64"), fileHash });
    expect((await readPng(file.path, fileHash))?.current).toBe(true);
    const read = await run({ action: "read", name: "flow", image: true });
    expect(read.content.some((part: any) => part.type === "image" && part.mimeType === "image/png")).toBe(true);
    expect(text(read)).toContain("Picture attached.");
    await run({ action: "update", name: "flow", title: "Changed" });
    expect(text(await run({ action: "read", name: "flow", image: true }))).toContain("older version");
    await expect(request("png", { upload: "q", index: 0, total: 1, data: Buffer.from("nope").toString("base64"), fileHash })).rejects.toThrow(/PNG/);
  });

  it("finds the picture when core's source path goes through a symlink", async () => {
    const { run } = tool();
    await run({ action: "create", name: "flow", elements: shapes });
    // Core gives connect() a path built from the workspace as spelled, not its realpath.
    const link = join(state, "workspace-link");
    await symlink(cwd, link);
    const source = join(link, ".pi/web/artifacts/excalidraw/flow.excalidraw");
    const artifact = { name: "flow.excalidraw", path: "/api/artifacts/excalidraw/flow.excalidraw", kind: "file" as const };
    const connection = await excalidrawPreview(() => cwd).connect(artifact, { source, signal: new AbortController().signal, emit: () => true });
    const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(16)]);
    const fileHash = sha256(await readFile(source, "utf8"));
    await connection.request({ command: "png", payload: { upload: "p", index: 0, total: 1, data: png.toString("base64"), fileHash } }, { signal: new AbortController().signal });
    const read = await run({ action: "read", name: "flow", image: true });
    expect(text(read)).toContain("Picture attached.");
    expect(read.content.some((part: any) => part.type === "image")).toBe(true);
  });

  it("moves a scene out of the page when escaping would push the page past core's cap", async () => {
    const { run } = tool();
    // 180,000 "<" characters: small as a file, about six times bigger once escaped for <script>.
    await run({ action: "create", name: "angles", elements: [{ type: "text", id: "t", x: 0, y: 0, text: "<".repeat(180_000) }] });
    const view = await excalidrawPreview(() => cwd).render({ context: { name: "angles.excalidraw", path: "/api/artifacts/excalidraw/angles.excalidraw", kind: "file" } });
    expect(view.html.length).toBeLessThan(1_000_000);
    expect(view.html).toContain(`"scene":null`);
    expect(view.html).toContain("</html>");
  });

  it("remembers the theme for later previews", async () => {
    const { request } = await open();
    await request("prefs", { theme: "light" });
    const view = await excalidrawPreview(() => cwd).render({ context: { name: "flow.excalidraw", path: "/api/artifacts/excalidraw/flow.excalidraw", kind: "file" } });
    expect(view.html).toContain(`"theme":"light"`);
    await expect(request("prefs", { theme: "neon" })).rejects.toThrow(/theme/);
  });

  it("shows an error page for files outside the artifact directory", async () => {
    const view = await excalidrawPreview(() => cwd).render({ context: { name: "x.excalidraw", path: "/api/artifacts/../x.excalidraw", kind: "file" } });
    expect(view.html).toContain("Cannot show this diagram");
    expect(view.artifactBridge).toBeUndefined();
  });
});

describe("excalidraw extension wiring", () => {
  it("registers the tool and the preview only", () => {
    const handlers: Record<string, (event: unknown, ctx: unknown) => void> = {};
    const tools: string[] = [];
    excalidrawExtension({ registerTool: (t: any) => tools.push(t.name), on: (name: string, fn: any) => { handlers[name] = fn; } } as any);
    const contributions: Record<string, any> = {};
    const actions: string[] = [];
    handlers.session_start({}, { cwd, ui: { web: {
      capabilities: { slots: ["artifact-preview", "artifact-action"], kinds: ["rendered"] },
      contribute: (key: string, value: unknown) => { contributions[key] = value; },
      setArtifactAction: (key: string) => { actions.push(key); },
    } } });
    expect(tools).toEqual(["excalidraw"]);
    expect(Object.keys(contributions)).toEqual(["excalidraw.preview"]);
    expect(contributions["excalidraw.preview"].match.extensions).toEqual([".excalidraw"]);
    expect(actions).toEqual([]);
  });
});

describe("scene helpers", () => {
  it("folds bound text into its container and skips deleted elements", () => {
    const lines = summarize({ elements: [
      { type: "rectangle", id: "r", x: 0, y: 0, width: 10, height: 10, version: 1, seed: 1 },
      { type: "text", id: "t", containerId: "r", text: "Inside", x: 0, y: 0, version: 1, seed: 1 },
      { type: "ellipse", id: "gone", isDeleted: true },
    ] });
    expect(lines).toEqual([`rectangle r "Inside"  at 0,0  size 10x10`]);
  });
  it("removes text that lived inside a removed shape", () => {
    const { scene } = applyEdits({ elements: [
      { type: "rectangle", id: "r" }, { type: "text", id: "t", containerId: "r" }, { type: "text", id: "keep" },
    ] }, { remove: ["r"] });
    expect(scene.elements.map((e) => e.id)).toEqual(["keep"]);
  });
});
