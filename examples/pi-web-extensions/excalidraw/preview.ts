import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { PiWebArtifactConnect, PiWebArtifactContext, PiWebArtifactPreviewView, PiWebJson } from "@ashwin-pc/pi-web/extensions";
import { MAX_PNG_BYTES, artifactRelative, readDiagram, readPrefs, resolvePreviewSource, savePng, writePrefs, type Scene } from "./store.js";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Pinned CDN builds. Excalidraw is built with ?external=react,react-dom and an
 * import map points every bare React import at one copy.
 */
const EXCALIDRAW = "0.18.1";
const REACT = "19.1.1";
const IMPORTS = {
  "react": `https://esm.sh/react@${REACT}`,
  "react/jsx-runtime": `https://esm.sh/react@${REACT}/jsx-runtime`,
  "react-dom": `https://esm.sh/react-dom@${REACT}?external=react`,
  "react-dom/client": `https://esm.sh/react-dom@${REACT}/client?external=react`,
};
const LIBS = {
  react: "react",
  reactDom: "react-dom/client",
  excalidraw: `https://esm.sh/@excalidraw/excalidraw@${EXCALIDRAW}?external=react,react-dom`,
  mermaid: "https://esm.sh/@excalidraw/mermaid-to-excalidraw@2.2.2?external=react,react-dom",
  assets: `https://esm.sh/@excalidraw/excalidraw@${EXCALIDRAW}/dist/prod/`,
  css: `https://esm.sh/@excalidraw/excalidraw@${EXCALIDRAW}/dist/prod/index.css`,
};
/**
 * A scene travels inside the preview page while the page stays within this
 * many characters; otherwise it loads over the bridge. Core caps preview HTML
 * at 1,000,000 characters, and escaping for <script> can grow the scene's JSON
 * (each "<" becomes six characters), so the check is on the finished page.
 */
const PAGE_LIMIT = 900_000;
const CHUNK = 45_000;

const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** JSON that is safe inside a <script> element. */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

let runtime: Promise<string> | undefined;
const runtimeSource = () => (runtime ??= readFile(join(here, "runtime.js"), "utf8"));

function page(body: string, boot?: unknown, script = "") {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<link rel="stylesheet" href="${esc(LIBS.css)}">
<script type="importmap">${scriptJson({ imports: IMPORTS })}</script>
<style>
  html,body,#root{margin:0;height:100%;overflow:hidden}
  body{font:13px system-ui,sans-serif;background:Canvas;color:CanvasText}
  #pi-loading{position:absolute;inset:0;display:grid;place-items:center;padding:24px;text-align:center;color:GrayText}
  .pi-status{font:12px/1 system-ui,sans-serif;padding:6px 8px;border-radius:6px;white-space:nowrap;color:#868e96;
    max-width:min(40vw,260px);overflow:hidden;text-overflow:ellipsis;align-self:center;pointer-events:none}
  /* Excalidraw's mobile layout drops renderTopRightUI; show the overlay copy above its bottom bar instead. */
  .pi-status--overlay{display:none;position:fixed;left:50%;transform:translateX(-50%);bottom:calc(68px + env(safe-area-inset-bottom));
    max-width:70vw;background:var(--island-bg-color,#232329);z-index:5}
  body:has(.excalidraw--mobile) .pi-status--overlay{display:block}
  .excalidraw--mobile .pi-status:not(.pi-status--overlay){display:none}
  .pi-error{max-width:560px;margin:48px auto;padding:20px;border:1px solid #8884;border-radius:12px}
  .pi-error h2{margin:0 0 8px;font-size:15px}
</style></head><body>${body}
${boot === undefined ? "" : `<script id="pi-boot" type="application/json">${scriptJson(boot)}</script>`}
${script ? `<script type="module">${script.replace(/<\/script/gi, "<\\/script")}</script>` : ""}
</body></html>`;
}

const errorPage = (title: string, detail: string) =>
  page(`<div class="pi-error"><h2>${esc(title)}</h2><p>${esc(detail)}</p></div>`);

/**
 * Read-only preview. Only pi's tool changes a diagram. The bridge carries
 * three things, none of which change the diagram file:
 *   load   the scene, in chunks, when it is too big to embed in the page
 *   png    the picture the browser drew, cached for the tool's read with image:true
 *   prefs  the viewer's theme choice
 */
export function excalidrawPreview(getCwd: () => string) {
  const render = async (artifact: PiWebArtifactContext): Promise<PiWebArtifactPreviewView> => {
    try {
      const diagram = await readDiagram(await resolvePreviewSource(getCwd(), artifact.path));
      const boot = {
        name: diagram.relative.split("/").at(-1),
        title: diagram.scene.piWeb?.title,
        fileHash: diagram.hash,
        scene: diagram.scene as Scene | null,
        // pi-web itself is dark, so the canvas starts dark until the user picks otherwise.
        theme: (await readPrefs()).theme ?? "dark",
        libs: LIBS,
      };
      const body = `<div id="root"></div><div id="pi-loading">Loading…</div>`;
      const script = await runtimeSource();
      let html = page(body, boot, script);
      if (html.length > PAGE_LIMIT) html = page(body, { ...boot, scene: null }, script);
      return { html, artifactBridge: true };
    } catch (error) {
      return { html: errorPage("Cannot show this diagram", error instanceof Error ? error.message : String(error)) };
    }
  };

  const connect: PiWebArtifactConnect = async (artifact, { source, signal }) => {
    const file = { path: source, relative: artifactRelative(artifact.path), url: artifact.path };
    const uploads = new Map<string, { total: number; parts: Buffer[]; size: number }>();
    let loading: { token: string; bytes: Buffer; hash: string } | undefined;
    signal.addEventListener("abort", () => { uploads.clear(); loading = undefined; }, { once: true });

    /** The browser's picture of the diagram, sent in base64 chunks (bridge messages are capped at 64 KiB). */
    const png = async (payload: Record<string, any>): Promise<PiWebJson> => {
      const { upload, index, total, data, fileHash } = payload;
      if (typeof upload !== "string" || !Number.isInteger(index) || !Number.isInteger(total) || total < 1 || total > 400 || typeof data !== "string")
        throw new Error("Invalid upload");
      if (index === 0) { uploads.clear(); uploads.set(upload, { total, parts: [], size: 0 }); }
      const entry = uploads.get(upload);
      if (!entry || entry.total !== total || entry.parts.length !== index) throw new Error("Upload out of order");
      const bytes = Buffer.from(data, "base64");
      entry.size += bytes.length;
      if (entry.size > MAX_PNG_BYTES) { uploads.delete(upload); throw new Error("Picture too large"); }
      entry.parts.push(bytes);
      if (index < total - 1) return { received: index + 1 };
      uploads.delete(upload);
      if (typeof fileHash !== "string") throw new Error("Missing file hash");
      await savePng(source, Buffer.concat(entry.parts), fileHash);
      return { saved: true };
    };

    const load = async (payload: Record<string, any>) => {
      const index = Number(payload.index ?? 0);
      if (index === 0) {
        const diagram = await readDiagram(file);
        loading = { token: diagram.hash.slice(0, 16), bytes: Buffer.from(diagram.text), hash: diagram.hash };
      } else if (!loading || payload.token !== loading.token) throw new Error("Load expired; start again");
      const { token, bytes, hash } = loading!;
      const total = Math.max(1, Math.ceil(bytes.length / CHUNK));
      if (!Number.isInteger(index) || index < 0 || index >= total) throw new Error("Invalid chunk");
      if (index === total - 1) loading = undefined;
      return { token, index, total, fileHash: hash, data: bytes.subarray(index * CHUNK, (index + 1) * CHUNK).toString("base64") };
    };

    return {
      async request({ command, payload }, { signal: requestSignal }): Promise<PiWebJson> {
        requestSignal.throwIfAborted();
        const body = (payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {}) as Record<string, any>;
        if (command === "png") return png(body);
        if (command === "load") return load(body);
        if (command === "prefs") {
          if (body.theme !== "light" && body.theme !== "dark") throw new Error("Invalid theme");
          await writePrefs({ theme: body.theme });
          return { saved: true };
        }
        throw new Error(`Unknown command: ${command}`);
      },
    };
  };

  return {
    slot: "artifact-preview" as const,
    kind: "rendered" as const,
    title: "Excalidraw diagram",
    label: "Excalidraw",
    match: { kinds: ["file" as const], extensions: [".excalidraw"] },
    render: (event?: { context?: unknown }) => render(event?.context as PiWebArtifactContext),
    connect,
  };
}
