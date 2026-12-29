import type { PiWebExtensionAPI } from "@ashwin-pc/pi-web/extensions";
import { Type } from "typebox";
import { applyEdits, summarize } from "./scene.js";
import { listDiagrams, newScene, parseScene, readDiagram, readPng, relativeFromName, resolveRead, resolveWrite, writeSource } from "./store.js";
import { access } from "node:fs/promises";

const DESCRIPTION = `Create, read and update Excalidraw diagrams that the user sees as live previews in pi-web chat.

Files live in .pi/web/artifacts/excalidraw/. After create or update, put the returned Markdown link in your reply (for example [auth-flow.excalidraw](/api/artifacts/excalidraw/auth-flow.excalidraw)); pi-web renders it as an Excalidraw canvas the user can pan and zoom. The preview is read-only: only this tool changes a diagram, so when the user wants a change, make it with update.

Two ways to describe a diagram:
1. mermaid: Mermaid source (flowchart, sequenceDiagram, classDiagram). Layout is automatic, so prefer this for flows and graphs.
2. elements: Excalidraw element shorthand, for free-form layouts. Coordinates are pixels, x grows right and y grows down. Give every element you will refer to an id.
   - Shapes: {"type":"rectangle"|"ellipse"|"diamond","id":"api","x":0,"y":0,"width":180,"height":70,"label":{"text":"API"},"backgroundColor":"#a5d8ff","fillStyle":"solid"}
   - Text: {"type":"text","x":0,"y":-60,"text":"Title","fontSize":28}
   - Arrows: {"type":"arrow","start":{"id":"api"},"end":{"id":"db"},"label":{"text":"query"}}. With start and end ids and no coordinates, the arrow is drawn straight between the two shapes and stays attached when they move. Give x, y and points ([[0,0],[dx,dy],...] relative to x,y) only for a custom route. Optional: "strokeStyle":"dashed"|"dotted", "endArrowhead":"arrow"|"triangle"|"dot"|"bar"|null, "startArrowhead".
   - Lines: {"type":"line","x":0,"y":0,"points":[[0,0],[200,0]]}
   - Frames group a section: {"type":"frame","id":"f1","name":"Backend","children":["api","db"]}
   - Common styling: strokeColor, backgroundColor, fillStyle ("solid","hachure","cross-hatch"), strokeWidth (1,2,4), roughness (0 crisp, 1 sketchy), roundness ({"type":3} rounds corners), opacity (0-100).
   - Pleasant fills: #a5d8ff blue, #b2f2bb green, #ffec99 yellow, #ffc9c9 red, #d0bfff violet, #e9ecef grey. Leave at least 100px between connected shapes, and 160px or more when the arrow has a label.

update edits in this order: remove (ids), patch ([{"id":"api","backgroundColor":"#b2f2bb","label":"New text"}], shallow merge), add (new elements, same shorthand; arrows may bind to existing ids). Passing elements or mermaid to update replaces the whole diagram.

read returns one line per element (type, id, label, position, size, bindings). Set raw:true for full JSON (needed to pass user-made elements back through elements). Set image:true to also get the picture the user's browser last rendered, to check layout. The picture exists only after the preview has been opened.`;

const element = Type.Record(Type.String(), Type.Unknown());

export function registerExcalidrawTool(pi: PiWebExtensionAPI) {
  pi.registerTool({
    name: "excalidraw",
    label: "Excalidraw",
    description: DESCRIPTION,
    promptSnippet: "excalidraw: create and edit Excalidraw diagrams the user sees as live previews in chat",
    promptGuidelines: [
      "Use the excalidraw tool when the user asks for an Excalidraw, whiteboard, sketch or hand-drawn diagram, or a diagram they can pan and zoom; then include the returned artifact link in your reply.",
    ],
    parameters: Type.Object({
      action: Type.Union([Type.Literal("create"), Type.Literal("update"), Type.Literal("read"), Type.Literal("list")]),
      name: Type.Optional(Type.String({ description: "Diagram name like \"auth-flow\", or a path or /api/artifacts URL ending in .excalidraw. Required except for list." })),
      title: Type.Optional(Type.String({ description: "create/update: human title shown in the viewer." })),
      mermaid: Type.Optional(Type.String({ description: "create/update: Mermaid source; replaces the diagram. Converted to Excalidraw in the browser." })),
      elements: Type.Optional(Type.Array(element, { description: "create/update: complete element list (shorthand or full Excalidraw elements); replaces the diagram." })),
      add: Type.Optional(Type.Array(element, { description: "update: elements to append." })),
      patch: Type.Optional(Type.Array(element, { description: "update: [{id, ...properties}] merged into existing elements. label (or text for text elements) changes words." })),
      remove: Type.Optional(Type.Array(Type.String(), { description: "update: ids of elements to delete." })),
      background: Type.Optional(Type.String({ description: "create/update: canvas colour, for example #ffffff." })),
      overwrite: Type.Optional(Type.Boolean({ description: "create: replace an existing diagram with the same name." })),
      raw: Type.Optional(Type.Boolean({ description: "read: include full scene JSON." })),
      image: Type.Optional(Type.Boolean({ description: "read: include the last picture rendered in the user's browser." })),
    }),
    async execute(_id, params, _signal, _update, ctx) {
      const cwd = ctx.cwd;
      if (params.action === "list") {
        const found = await listDiagrams(cwd);
        const text = found.length ? found.map((rel) => `- ${rel}`).join("\n") : "No diagrams yet.";
        return { content: [{ type: "text", text }], details: { diagrams: found } };
      }
      if (!params.name) throw new Error("name is required.");
      const rel = relativeFromName(params.name);

      if (params.action === "create") {
        if (params.elements && params.mermaid) throw new Error("Pass either elements or mermaid, not both.");
        if (!params.elements?.length && !params.mermaid) throw new Error("create needs elements or mermaid.");
        const target = await resolveWrite(cwd, rel);
        const exists = await access(target.path).then(() => true, () => false);
        if (exists && !params.overwrite) throw new Error(`${rel} already exists. Use update, or set overwrite:true.`);
        const scene = newScene({ title: params.title, elements: params.elements, mermaid: params.mermaid,
          appState: params.background ? { viewBackgroundColor: params.background } : undefined });
        await writeSource(target.path, scene);
        return written("Created", target.relative, target.url, scene);
      }

      const file = await resolveRead(cwd, rel);
      const current = await readDiagram(file);

      if (params.action === "read") {
        const lines = summarize(current.scene);
        const png = params.image ? await readPng(file.path, current.hash) : undefined;
        const header = [
          `${file.relative}: ${lines.length} element line(s). Link: [${file.relative.split("/").at(-1)}](${file.url})`,
          current.scene.piWeb?.mermaid ? "Defined by Mermaid; it has not been opened in a browser yet, so there are no element positions." : "",
          params.image ? (png ? (png.current ? "Picture attached." : "Picture attached, but it shows an older version of the file; open the new preview to refresh it.") : "No picture yet: the preview has not been opened in a browser.") : "",
        ].filter(Boolean);
        const body = [...header, "", ...lines];
        if (current.scene.piWeb?.mermaid) body.push("", "Mermaid:", current.scene.piWeb.mermaid);
        if (params.raw) body.push("", "Scene JSON:", truncate(JSON.stringify(current.scene)));
        const content: any[] = [{ type: "text", text: body.join("\n") }];
        if (png) content.push({ type: "image", data: png.png.toString("base64"), mimeType: "image/png" });
        return { content, details: { url: file.url, relative: file.relative } };
      }

      // update
      const replaces = params.elements !== undefined || params.mermaid !== undefined;
      if (params.elements && params.mermaid) throw new Error("Pass either elements or mermaid, not both.");
      let scene = replaces
        ? newScene({ title: params.title ?? current.scene.piWeb?.title, elements: params.elements, mermaid: params.mermaid,
          appState: { ...(current.scene.appState ?? {}) }, files: referencedFiles(current.scene.files, params.elements) })
        : parseScene(current.text, file.relative);
      const notes: string[] = [];
      if (params.add || params.patch || params.remove) {
        const result = applyEdits(scene, { add: params.add, patch: params.patch, remove: params.remove });
        scene = result.scene;
        notes.push(...result.notes);
      } else if (!replaces && !params.title && !params.background) {
        throw new Error("update needs elements, mermaid, add, patch, remove, title or background.");
      }
      if (params.title) scene.piWeb = { ...(scene.piWeb ?? {}), title: params.title };
      if (params.background) scene.appState = { ...(scene.appState ?? {}), viewBackgroundColor: params.background };
      scene.type ??= "excalidraw";
      scene.version ??= 2;
      await writeSource(file.path, scene);
      return written("Updated", file.relative, file.url, scene, notes);
    },
  });
}

/**
 * Image data lives in the scene's files, keyed by each image element's fileId.
 * Keep the files that replacement elements still point at, so passing back the
 * elements from read with raw:true does not drop embedded images.
 */
function referencedFiles(files: Record<string, any> | undefined, elements: Record<string, any>[] | undefined) {
  const ids = new Set((elements ?? []).map((element) => element?.fileId).filter((id) => typeof id === "string"));
  return Object.fromEntries(Object.entries(files ?? {}).filter(([id]) => ids.has(id)));
}

function truncate(text: string, max = 60_000) {
  return text.length <= max ? text : `${text.slice(0, max)}\n[Truncated at ${max} characters.]`;
}

function written(verb: string, relative: string, url: string, scene: ReturnType<typeof newScene>, notes: string[] = []) {
  const name = relative.split("/").at(-1);
  const link = `[${name}](${url})`;
  const text = [
    `${verb} ${relative}. Include this link in your reply so the user sees the diagram: ${link}`,
    ...notes,
    scene.piWeb?.mermaid ? "Mermaid is converted when the preview opens." : `${scene.elements.length} element(s).`,
    "Arrows and Mermaid layouts are drawn when the preview opens; after the user has seen it, read with image:true shows how it looks.",
  ].join("\n");
  return { content: [{ type: "text" as const, text }], details: { url, relative, link } };
}
