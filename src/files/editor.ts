import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { vscodeDark } from "@uiw/codemirror-theme-vscode/esm/dark.js";
import { baseName } from "./fileKinds.js";
import { el } from "./dom.js";

/** Text as the server read it. Without a revision it cannot be saved. */
export type SourceText = { content: string; language: string; revision?: string; readOnly: boolean };
type OpenDocument = { key: string; sessionId: string; revision?: string; readOnly: boolean; saved: string; view: EditorView; wrap: Compartment; host: HTMLElement };

async function languageExtension(language: string) {
  switch (language) {
    case "javascript": case "typescript": return (await import("@codemirror/lang-javascript")).javascript({ typescript: language === "typescript", jsx: true });
    case "json": return (await import("@codemirror/lang-json")).json();
    case "html": return (await import("@codemirror/lang-html")).html();
    case "css": return (await import("@codemirror/lang-css")).css();
    case "markdown": return (await import("@codemirror/lang-markdown")).markdown();
    case "python": return (await import("@codemirror/lang-python")).python();
    case "rust": return (await import("@codemirror/lang-rust")).rust();
    case "java": return (await import("@codemirror/lang-java")).java();
    case "sql": return (await import("@codemirror/lang-sql")).sql();
    default: return [];
  }
}

const fontKey = "pi-web.files.editor-font-size";
const wrapKey = "pi-web.files.editor-line-wrap";
const minFont = 11;
const maxFont = 22;
function stored(key: string) { try { return localStorage.getItem(key); } catch { return null; } }
function store(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* Storage is optional. */ } }

export type FileEditor = {
  open(key: string, sessionId: string, load: () => Promise<SourceText>, isCurrent: () => boolean): Promise<void>;
  hide(): void;
  save(): Promise<void>;
  /** The text on screen, when it differs from the saved file. */
  unsavedText(key: string): string | undefined;
  isDirty(key?: string): boolean;
  isReadOnly(key: string): boolean;
  /** Forget the files that were opened but not changed. */
  forgetUnchanged(): void;
};

/**
 * The text editor of the viewer. A file that was only looked at is dropped when
 * the next one opens. A file with unsaved changes stays open, also when another
 * session is selected, and the tabs appear so that it can be found again.
 */
export function createFileEditor(options: {
  panel: HTMLElement;
  host: HTMLElement;
  tabs: HTMLElement;
  wrapButton: HTMLButtonElement;
  smallerButton: HTMLButtonElement;
  largerButton: HTMLButtonElement;
  write: (document: { path: string; sessionId: string; content: string; expectedRevision: string }) => Promise<string>;
  onSelect: (key: string) => void;
  onChange: () => void;
}): FileEditor {
  const { panel, host, tabs, wrapButton, smallerButton, largerButton, write, onSelect, onChange } = options;
  const documents = new Map<string, OpenDocument>();
  let active = "";
  let fontSize = (() => {
    const value = Number(stored(fontKey));
    return value >= minFont && value <= maxFont ? value : window.matchMedia("(max-width: 640px)").matches ? 14 : 13;
  })();
  let lineWrap = stored(wrapKey) !== "off";

  const dirty = (doc: OpenDocument) => doc.view.state.doc.toString() !== doc.saved;

  function renderTabs() {
    const kept = [...documents.values()].filter((doc) => doc.key === active || dirty(doc));
    tabs.hidden = kept.length < 2;
    tabs.replaceChildren(...(kept.length < 2 ? [] : kept.map((doc) => {
      const label = el("button", "fileTabLabel", `${baseName(doc.key)}${dirty(doc) ? " •" : ""}`);
      label.title = doc.key;
      label.addEventListener("click", () => onSelect(doc.key));
      const close = el("button", "fileTabClose", "×");
      close.title = `Close ${doc.key}`;
      close.setAttribute("aria-label", close.title);
      close.addEventListener("click", () => discard(doc));
      return el("div", `fileTab${doc.key === active ? " active" : ""}`, label, close);
    })));
  }
  function changed() { renderTabs(); onChange(); }

  function remove(doc: OpenDocument) { doc.view.destroy(); doc.host.remove(); documents.delete(doc.key); }
  function discard(doc: OpenDocument) {
    if (dirty(doc) && !confirm(`Discard unsaved changes to ${doc.key}?`)) return;
    const wasActive = doc.key === active;
    remove(doc);
    const next = [...documents.keys()].at(-1);
    if (wasActive) active = "";
    if (wasActive && next) onSelect(next);
    changed();
  }
  function forgetUnchanged(except = "") {
    for (const doc of [...documents.values()]) if (doc.key !== except && !dirty(doc)) remove(doc);
  }

  function show(doc: OpenDocument) {
    active = doc.key;
    forgetUnchanged(doc.key);
    for (const other of documents.values()) other.host.hidden = other !== doc;
    changed();
    // Opening a file must not bring up the keyboard of a touch screen.
    if (!doc.readOnly && window.matchMedia("(hover: hover) and (pointer: fine)").matches && panel.dataset.filesLayout === "stacked") doc.view.focus();
  }

  async function open(key: string, sessionId: string, load: () => Promise<SourceText>, isCurrent: () => boolean) {
    const known = documents.get(key);
    if (known && dirty(known)) { show(known); return; }
    const text = await load();
    if (!isCurrent()) return;
    if (known) remove(known);
    const language = new Compartment();
    const wrap = new Compartment();
    const docHost = el("div", "fileEditorHost");
    host.append(docHost);
    const view = new EditorView({
      parent: docHost,
      state: EditorState.create({ doc: text.content, extensions: [
        lineNumbers(), history(), drawSelection(), highlightActiveLine(), bracketMatching(), highlightSelectionMatches(), vscodeDark,
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab, { key: "Mod-s", preventDefault: true, run: () => { void save(); return true; } }]),
        language.of([]), wrap.of(lineWrap ? EditorView.lineWrapping : []),
        text.readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: "0" })] : [],
        EditorView.updateListener.of((update) => { if (update.docChanged) changed(); }),
      ] }),
    });
    const doc: OpenDocument = { key, sessionId, revision: text.revision, readOnly: text.readOnly, saved: text.content, view, wrap, host: docHost };
    documents.set(key, doc);
    show(doc);
    const extension = await languageExtension(text.language);
    if (documents.get(key) === doc) view.dispatch({ effects: language.reconfigure(extension) });
  }

  async function save() {
    const doc = documents.get(active);
    if (!doc || doc.readOnly || !doc.revision || !dirty(doc)) return;
    const content = doc.view.state.doc.toString();
    doc.revision = await write({ path: doc.key, sessionId: doc.sessionId, content, expectedRevision: doc.revision });
    doc.saved = content;
    changed();
  }

  function applyFont(value: number, persist = true) {
    fontSize = Math.round(Math.min(maxFont, Math.max(minFont, value)) * 10) / 10;
    panel.style.setProperty("--file-editor-font-size", `${fontSize}px`);
    smallerButton.disabled = fontSize <= minFont;
    largerButton.disabled = fontSize >= maxFont;
    for (const doc of documents.values()) doc.view.requestMeasure();
    if (persist) store(fontKey, String(fontSize));
  }
  applyFont(fontSize, false);
  smallerButton.addEventListener("click", () => applyFont(Math.ceil(fontSize) - 1));
  largerButton.addEventListener("click", () => applyFont(Math.floor(fontSize) + 1));
  wrapButton.setAttribute("aria-pressed", String(lineWrap));
  wrapButton.addEventListener("click", () => {
    lineWrap = !lineWrap;
    wrapButton.setAttribute("aria-pressed", String(lineWrap));
    store(wrapKey, lineWrap ? "on" : "off");
    for (const doc of documents.values()) doc.view.dispatch({ effects: doc.wrap.reconfigure(lineWrap ? EditorView.lineWrapping : []) });
  });

  // Two fingers change the text size.
  const fingers = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; font: number } | undefined;
  const distance = () => { const [a, b] = [...fingers.values()]; return a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0; };
  host.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch") return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (fingers.size === 2) pinch = { distance: distance(), font: fontSize };
  });
  host.addEventListener("pointermove", (event) => {
    if (!fingers.has(event.pointerId)) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!pinch?.distance || fingers.size < 2) return;
    event.preventDefault();
    applyFont(pinch.font * distance() / pinch.distance, false);
  }, { passive: false });
  const lift = (event: PointerEvent) => {
    if (!fingers.delete(event.pointerId) || fingers.size >= 2 || !pinch) return;
    pinch = undefined;
    applyFont(fontSize);
  };
  host.addEventListener("pointerup", lift);
  host.addEventListener("pointercancel", lift);
  window.addEventListener("beforeunload", (event) => { if ([...documents.values()].some(dirty)) event.preventDefault(); });

  return {
    open, save,
    hide() { active = ""; forgetUnchanged(); for (const doc of documents.values()) doc.host.hidden = true; renderTabs(); },
    unsavedText(key) { const doc = documents.get(key); return doc && dirty(doc) ? doc.view.state.doc.toString() : undefined; },
    isDirty(key) { return key === undefined ? [...documents.values()].some(dirty) : Boolean(documents.get(key) && dirty(documents.get(key)!)); },
    isReadOnly(key) { return documents.get(key)?.readOnly ?? false; },
    forgetUnchanged() { forgetUnchanged(active); },
  };
}
