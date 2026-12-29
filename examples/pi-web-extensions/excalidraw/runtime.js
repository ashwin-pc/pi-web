// Browser runtime for the Excalidraw artifact preview.
// Runs inside pi-web's sandboxed, opaque-origin preview iframe. It loads
// Excalidraw from esm.sh (pinned) and shows the scene read-only: pan, zoom
// and theme, but no editing. Only pi's tool changes a diagram. The private
// preview bridge carries large scenes in, and a picture of the diagram and
// the theme choice out.
//
// Boot data comes from <script id="pi-boot" type="application/json">:
//   { name, title, fileHash, theme, scene | null, libs: { excalidraw, mermaid, react, reactDom, assets, css } }

const boot = JSON.parse(document.getElementById("pi-boot").textContent);
document.documentElement.style.colorScheme = boot.theme === "light" ? "light" : "dark";
const statusEl = document.getElementById("pi-loading");
const setLoading = (text) => { if (statusEl) statusEl.textContent = text; };

// ---------------------------------------------------------------------------
// Bridge client. Requests wait until the host reports the connection ready.

const bridge = (() => {
  let port;
  let state = "none";
  let seq = 0;
  const pending = new Map();
  const waiters = [];
  addEventListener("message", (event) => {
    if (event.source !== window.parent || event.data?.type !== "pi-artifact-bridge" || port || !event.ports[0]) return;
    port = event.ports[0];
    state = "connecting";
    port.onmessage = ({ data }) => {
      if (data?.type === "closed") { state = "closed"; failAll("Preview closed"); return; }
      try {
        if (data?.type === "connection-state") {
          state = data.state;
          if (state !== "ready") failAll(state === "disconnected" ? "OUTCOME_UNKNOWN" : "Preview needs to be reopened");
          else while (waiters.length) waiters.shift()();
        } else if (data?.type === "response") {
          pending.get(data.id)?.resolve(data.result);
          pending.delete(data.id);
        } else if (data?.type === "error") {
          pending.get(data.id)?.reject(new Error(data.error?.message || data.error?.code || "Request failed"));
          pending.delete(data.id);
        }
      } finally {
        port.postMessage({ type: "ack" });
      }
    };
    port.start();
    port.postMessage({ type: "ready" });
  });
  function failAll(message) {
    for (const [, entry] of pending) entry.reject(new Error(message));
    pending.clear();
  }
  async function ready() {
    if (state === "ready") return;
    if (state === "closed" || state === "reopen-required") throw new Error("Preview needs to be reopened");
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(port ? "Preview connection is not ready" : "Preview connection is unavailable")), 15000);
      waiters.push(() => { clearTimeout(timer); resolve(); });
    });
  }
  async function request(command, payload) {
    await ready();
    const id = `r${++seq}`;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      port.postMessage({ type: "request", id, command, payload });
    });
  }
  return { request, get state() { return state; } };
})();

// ---------------------------------------------------------------------------
// Chunked transfer helpers. Bridge messages are capped at 64 KiB of JSON, so
// bytes travel as base64 slices of 45,000 bytes (60,000 characters).

const CHUNK = 45000;
const toBase64 = (bytes) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function uploadPng(bytes, fileHash) {
  const total = Math.max(1, Math.ceil(bytes.length / CHUNK));
  // crypto.randomUUID needs a secure context, which an opaque-origin frame is not.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
  let result;
  for (let index = 0; index < total; index++) {
    result = await bridge.request("png", {
      upload: id, index, total, data: toBase64(bytes.subarray(index * CHUNK, (index + 1) * CHUNK)),
      ...(index === total - 1 ? { fileHash } : {}),
    });
  }
  return result;
}

async function download() {
  const first = await bridge.request("load", { index: 0 });
  const parts = [fromBase64(first.data)];
  for (let index = 1; index < first.total; index++) parts.push(fromBase64((await bridge.request("load", { index, token: first.token })).data));
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return { scene: JSON.parse(new TextDecoder().decode(bytes)), fileHash: first.fileHash };
}

// ---------------------------------------------------------------------------
// Libraries

setLoading("Loading Excalidraw…");
window.EXCALIDRAW_ASSET_PATH = boot.libs.assets;
const [React, ReactDOMClient, Ex] = await Promise.all([
  import(boot.libs.react),
  import(boot.libs.reactDom),
  import(boot.libs.excalidraw),
]).catch((error) => {
  setLoading(`Could not load Excalidraw from esm.sh. Check the browser's network access. (${error.message})`);
  throw error;
});
const h = React.createElement;

// ---------------------------------------------------------------------------
// Scene preparation: convert pi's shorthand (and Mermaid) into full elements.

const isFull = (element) => typeof element?.version === "number" && typeof element?.seed === "number";

const box = (element) => element && typeof element.x === "number" && typeof element.y === "number"
  ? { x: element.x, y: element.y, w: element.width ?? 100, h: element.height ?? 100, type: element.type } : undefined;

/** Where the ray from a box's centre toward a point leaves the box, plus a small gap. */
function edgePoint(b, toward, gap = 6) {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const dx = toward.x - cx, dy = toward.y - cy;
  const length = Math.hypot(dx, dy);
  if (!length) return { x: cx, y: cy };
  const rx = b.w / 2, ry = b.h / 2;
  const scale = b.type === "ellipse" ? 1 / Math.hypot(dx / rx, dy / ry)
    : b.type === "diamond" ? 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry)
    : Math.min(dx ? rx / Math.abs(dx) : Infinity, dy ? ry / Math.abs(dy) : Infinity);
  return { x: cx + dx * scale + (dx / length) * gap, y: cy + dy * scale + (dy / length) * gap };
}

/**
 * Arrows that name both ends but give no geometry are drawn straight between
 * the two shapes, so the agent does not have to compute coordinates.
 */
function routeArrows(skeleton, full) {
  const byId = new Map([...full, ...skeleton].filter((e) => e?.id).map((e) => [e.id, e]));
  return skeleton.map((element) => {
    if ((element.type !== "arrow" && element.type !== "line") || element.points || element.width !== undefined || element.height !== undefined) return element;
    const from = box(byId.get(element.start?.id)), to = box(byId.get(element.end?.id));
    if (!from || !to) return element;
    const a = edgePoint(from, { x: to.x + to.w / 2, y: to.y + to.h / 2 });
    const b = edgePoint(to, { x: from.x + from.w / 2, y: from.y + from.h / 2 });
    return { ...element, x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y, points: [[0, 0], [b.x - a.x, b.y - a.y]] };
  });
}

/** The converter only binds within its own batch; bind new arrows to existing full shapes here. */
function bindToExisting(converted, skeleton, full) {
  const fullById = new Map(full.map((e) => [e.id, e]));
  const wanted = new Map(skeleton.filter((e) => e.type === "arrow" && e.id).map((e) => [e.id, e]));
  for (const arrow of converted) {
    const source = wanted.get(arrow.id);
    if (!source) continue;
    for (const [end, key] of [["start", "startBinding"], ["end", "endBinding"]]) {
      const target = fullById.get(source[end]?.id);
      if (!target || arrow[key]) continue;
      arrow[key] = { elementId: target.id, focus: 0, gap: 6 };
      target.boundElements = [...(target.boundElements || []), { id: arrow.id, type: "arrow" }];
    }
  }
}

async function prepare(scene) {
  const elements = Array.isArray(scene.elements) ? scene.elements : [];
  const full = elements.filter(isFull);
  const skeleton = elements.filter((element) => !isFull(element));
  let files = { ...(scene.files || {}) };
  let converted = [];
  let mermaidError;
  if (scene.piWeb?.mermaid) {
    setLoading("Converting Mermaid…");
    try {
      const { parseMermaidToExcalidraw } = await import(boot.libs.mermaid);
      const result = await parseMermaidToExcalidraw(scene.piWeb.mermaid, { themeVariables: { fontSize: "16px" } });
      converted.push(...Ex.convertToExcalidrawElements(result.elements, { regenerateIds: false }));
      files = { ...files, ...(result.files || {}) };
    } catch (error) {
      mermaidError = error?.message || String(error);
    }
  }
  if (skeleton.length) {
    // Arrows that point at existing full shapes would make the converter fail to find them.
    const fullIds = new Set(full.map((e) => e.id));
    const routed = routeArrows(skeleton, full).map((e) => {
      if (e.type !== "arrow") return e;
      const copy = { ...e };
      if (fullIds.has(copy.start?.id)) delete copy.start;
      if (fullIds.has(copy.end?.id)) delete copy.end;
      return copy;
    });
    const batch = Ex.convertToExcalidrawElements(routed, { regenerateIds: false });
    bindToExisting(batch, skeleton, full);
    converted.push(...batch);
  }
  const restored = Ex.restoreElements([...full, ...converted], null, { refreshDimensions: true, repairBindings: true });
  return {
    elements: restored,
    files,
    appState: scene.appState || {},
    mermaidError,
  };
}

// ---------------------------------------------------------------------------
// App

/** A quiet line telling the user the canvas is view-only and how to change it. */
function ViewOnly({ overlay }) {
  return h("div", {
    className: `pi-status${overlay ? " pi-status--overlay" : ""}`,
    title: "This diagram is view-only. Ask pi in chat to change it.",
  }, "View only · ask pi to change it");
}

let theme = boot.theme === "light" ? "light" : "dark";
let fileHash = boot.fileHash;
let api;

/** Give pi a picture of the diagram, so the tool's read with image:true can check the layout. */
async function snapshot() {
  try {
    const elements = api.getSceneElements();
    if (!elements.length) return;
    const appState = api.getAppState();
    const blob = await Ex.exportToBlob({
      elements,
      appState: { ...appState, exportBackground: true, exportWithDarkMode: false, viewBackgroundColor: appState.viewBackgroundColor || "#ffffff" },
      files: api.getFiles(),
      mimeType: "image/png",
      maxWidthOrHeight: 1600,
      exportPadding: 24,
    });
    await uploadPng(new Uint8Array(await blob.arrayBuffer()), fileHash);
  } catch { /* the picture is a convenience; the diagram shows without it */ }
}

/**
 * Text is measured when the scene is converted, which can happen before
 * Excalidraw's fonts have loaded; the fallback font is narrower, so the last
 * letters were cut off. Measure again once the fonts are in.
 */
async function remeasureText() {
  try {
    const families = new Set(api.getSceneElements().filter((e) => e.type === "text").map((e) => e.fontFamily));
    if (!families.size) return;
    await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 4000))]);
    const elements = Ex.restoreElements(api.getSceneElementsIncludingDeleted(), null, { refreshDimensions: true, repairBindings: true });
    api.updateScene({ elements, captureUpdate: Ex.CaptureUpdateAction?.NEVER });
  } catch { /* keep the first measurement */ }
}

/**
 * Show the whole diagram in the area the viewer chrome leaves free, and never
 * zoom a small diagram past 100%.
 */
function fit() {
  const elements = api?.getSceneElements() ?? [];
  if (!elements.length) return;
  // .App-toolbar-container is the visible top palette, if any. The bottom
  // areas are full-height wrappers in the DOM, so use fixed visual heights.
  const mobile = !!document.querySelector(".excalidraw--mobile");
  const toolbar = document.querySelector(".App-toolbar-container")?.getBoundingClientRect().bottom ?? 16;
  const top = Math.min(toolbar, innerHeight / 3) + 8;
  const bottom = mobile ? 104 : 64; // mobile: bottom bar plus the view-only line
  api.scrollToContent(elements, { fitToViewport: true, viewportZoomFactor: 0.92, maxZoom: 1, canvasOffsets: { top, bottom, left: 16, right: 16 } });
}

// Frames are often resized just after they mount (expanding into a panel,
// rotating a phone). Keep the diagram fitted until the user takes control.
let userMovedView = false;
for (const type of ["pointerdown", "wheel", "keydown"]) addEventListener(type, () => { userMovedView = true; }, { capture: true, passive: true });
let refit;
addEventListener("resize", () => {
  if (userMovedView) return;
  clearTimeout(refit);
  refit = setTimeout(fit, 120);
});

async function start() {
  let scene = boot.scene;
  if (!scene) {
    setLoading("Loading diagram…");
    const loaded = await download();
    scene = loaded.scene;
    fileHash = loaded.fileHash;
  }
  const prepared = await prepare(scene);
  const { MainMenu } = Ex;
  const menu = h(MainMenu, null,
    h(MainMenu.Item, { onSelect: () => fit() }, "Fit diagram"),
    h(MainMenu.DefaultItems.ToggleTheme),
    h(MainMenu.Separator),
    h(MainMenu.DefaultItems.Help),
  );
  const app = h(React.Fragment, null,
    h(Ex.Excalidraw, {
      initialData: {
        elements: prepared.elements,
        files: prepared.files,
        appState: { ...prepared.appState, theme, collaborators: new Map() },
        scrollToContent: true,
      },
      // As a prop, view mode cannot be switched off from the canvas.
      viewModeEnabled: true,
      excalidrawAPI: (value) => {
        api = value;
        requestAnimationFrame(async () => {
          fit();
          // Excalidraw picks its mobile or desktop layout after the first
          // paint, which changes the chrome; fit again once it has settled.
          setTimeout(() => { if (!userMovedView) fit(); }, 400);
          await remeasureText();
          void snapshot();
        });
      },
      onChange: (_elements, appState) => {
        if (appState.theme === theme) return;
        theme = appState.theme;
        bridge.request("prefs", { theme }).catch(() => {});
      },
      name: boot.title || boot.name,
      UIOptions: {
        canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, clearCanvas: false, changeViewBackgroundColor: false },
      },
      // Desktop layout: next to the top-right controls. The mobile layout has
      // no such slot, so the overlay copy below takes over there (see CSS).
      renderTopRightUI: () => h(ViewOnly),
    }, menu),
    h(ViewOnly, { overlay: true }),
  );
  document.getElementById("pi-loading")?.remove();
  ReactDOMClient.createRoot(document.getElementById("root")).render(app);
  if (prepared.mermaidError) setTimeout(() => alertMermaid(prepared.mermaidError), 0);
}

/** A Mermaid source that failed to convert: say so where the diagram would be. */
function alertMermaid(message) {
  const note = document.createElement("div");
  note.className = "pi-error";
  note.style.cssText = "position:fixed;left:50%;top:40%;transform:translate(-50%,-50%);background:Canvas;z-index:6";
  note.textContent = `The Mermaid source could not be converted: ${message}`;
  document.body.append(note);
}

start().catch((error) => setLoading(`Could not open this diagram: ${error?.message || error}`));
