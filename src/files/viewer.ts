import { matchingArtifactPreview, mountArtifactPreview } from "../extensions/artifactPreviews.js";
import { fetchGitDiff } from "../git/api.js";
import { renderChange } from "../git/diffView.js";
import type { GitCommit, GitCommitFile, GitFileStatus } from "../git/types.js";
import { renderCommitView } from "../git/commitView.js";
import { renderArtifactMarkdown } from "../markdown/artifact.js";
import { el, shape } from "./dom.js";
import { createFileEditor, type SourceText } from "./editor.js";
import { baseName, fileKind, hasSource, mediaMimeType, parentPath, shortAge } from "./fileKinds.js";
import { mountImagePreview } from "./imagePreview.js";
import { attachSwipe } from "./swipe.js";

/** The message a file came from. */
export type FileOrigin = { sessionId: string; entryId: string; ask?: string; at?: string };
/** What git says about a file. `root` is the repository, and the path in `file` starts there. */
export type FileChange = { root: string; file: GitFileStatus };
export type ViewerFile = {
  name: string;
  /** Absolute on this machine. An artifact that was opened by its link has only a URL. */
  path?: string;
  url?: string;
  origin?: FileOrigin;
  change?: FileChange;
};
export type ViewerMode = "preview" | "source" | "diff";
/** A pasted image, or one from another site. It has no file. */
export type StandaloneImage = { src: string; name: string };
export type CommitDetails = { commit: GitCommit; repo?: string; files?: GitCommitFile[]; diff?: string; loading?: boolean };
export type Shown =
  | { kind: "file"; file: ViewerFile; mode: ViewerMode }
  | { kind: "image"; image: StandaloneImage }
  | { kind: "commit"; details: CommitDetails };

export type FileViewer = {
  showFile(file: ViewerFile, mode?: ViewerMode): void;
  showImage(image: StandaloneImage): void;
  showCommit(details: CommitDetails): void;
  showError(title: string, message: string): void;
  clear(): void;
  shown(): Shown | undefined;
  /** Learn something about the file on screen (where it came from, that it changed) without loading it again. */
  describe(details: Pick<ViewerFile, "origin" | "change" | "path">): void;
  reload(): void;
  /** The panel closed: stop media and unload pages. `resume` shows the file again. */
  suspend(): void;
  resume(): void;
  updateSteps(available: boolean): void;
  focus(): void;
  sessionChanged(): void;
};

const modeLabels: Record<ViewerMode, string> = { preview: "Preview", source: "Source", diff: "Diff" };

export function initFileViewer(options: {
  panel: HTMLElement;
  apiHeaders: () => HeadersInit;
  getSessionId: () => string;
  /** Where the browser can load the file from. */
  urlFor: (file: ViewerFile) => string;
  /** Shorter form of a path, for the header. */
  displayPath: (path: string) => string;
  onBack: () => void;
  onStep: (direction: -1 | 1) => void;
  /** The name of the file that a step leads to. */
  stepName: (direction: -1 | 1) => string;
  /** The reader knows the gesture now. */
  onSwiped: () => void;
  onMode: (mode: ViewerMode) => void;
  onLink: (url: string) => boolean;
  onOrigin: (origin: FileOrigin) => void;
  onOpenPath: (path: string) => void;
  onSaved: () => void;
  onError: (error: unknown) => void;
}): FileViewer {
  const { panel, apiHeaders, getSessionId, urlFor, displayPath } = options;
  const find = <T extends HTMLElement>(id: string) => panel.querySelector<T>(`#${id}`)!;
  const viewer = find("artifactBrowserPreview");
  const back = find<HTMLButtonElement>("artifactBrowserPreviewBack");
  const title = find("artifactBrowserPreviewTitle");
  const modes = find("filesViewerModes");
  const saveButton = find<HTMLButtonElement>("fileSaveButton");
  const body = find("artifactBrowserPreviewBody");
  const editorHost = find("fileEditor");
  const foot = find("filesViewerFoot");
  const note = find("filesViewerNote");
  const openLink = find<HTMLAnchorElement>("artifactBrowserPreviewOpen");
  const download = find<HTMLAnchorElement>("artifactBrowserPreviewDownload");
  const previous = find<HTMLButtonElement>("filesViewerPrevious");
  const next = find<HTMLButtonElement>("filesViewerNext");
  const editorControls = find("filesEditorControls");

  let current: Shown | undefined;
  let generation = 0;
  let suspended = false;
  let disposeImage: (() => void) | undefined;
  let status = "";

  const editor = createFileEditor({
    panel, host: editorHost, tabs: find("fileTabs"),
    wrapButton: find("fileWrapToggle"), smallerButton: find("fileFontSmaller"), largerButton: find("fileFontLarger"),
    async write(document) {
      const response = await fetch("/api/files/write", { method: "PUT", headers: apiHeaders(), body: JSON.stringify(document) });
      return (await responseJson(response)).revision as string;
    },
    onSelect: (key) => options.onOpenPath(key),
    onChange: () => renderEditorState(),
  });

  async function responseJson(response: Response) {
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || response.statusText);
    return data;
  }
  function keyOf(file: ViewerFile) { return file.path || urlFor(file); }

  function modesFor(file: ViewerFile): ViewerMode[] {
    const kind = fileKind(file.name);
    if (file.change?.file.label === "deleted") return ["diff"];
    return [
      ...(kind !== "file" || matchingArtifactPreview(file.name, kind) && file.url ? ["preview" as const] : []),
      ...(hasSource(file.name) ? ["source" as const] : []),
      ...(file.change ? ["diff" as const] : []),
    ];
  }

  function stop() {
    generation += 1;
    disposeImage?.(); disposeImage = undefined;
    body.querySelectorAll<HTMLMediaElement>("video, audio").forEach((media) => media.pause());
    body.replaceChildren();
    body.hidden = false;
    editorHost.hidden = true;
    body.scrollTop = 0;
    status = "";
  }
  function setBody(kind: string, ...children: Node[]) {
    body.className = `artifactBrowserPreviewBody artifactBrowserPreviewBody--${kind}`;
    body.replaceChildren(...children);
  }
  function loading() { setBody("loading", el("span", "filesSpinner"), el("span", "", "Loading…")); }
  function failed(message: string, heading = "Preview unavailable") { setBody("error", el("strong", "", heading), el("span", "", message)); }

  async function readText(file: ViewerFile): Promise<SourceText> {
    // The URL says which session's folder the file is in. A file with the same name here must not stand in for it.
    if (!file.path) {
      const response = await fetch(urlFor(file), { headers: apiHeaders() });
      if (!response.ok) throw new Error(`The file could not be read (${response.status})`);
      return { content: await response.text(), language: fileKind(file.name) === "file" ? "text" : fileKind(file.name), readOnly: true };
    }
    const query = new URLSearchParams({ sessionId: getSessionId(), path: file.path });
    const data = await responseJson(await fetch(`/api/files/read?${query}`, { headers: apiHeaders() }));
    return { content: String(data.content || ""), language: String(data.language || "text"), revision: data.revision, readOnly: Boolean(data.readOnly) };
  }

  async function renderPreview(file: ViewerFile, isCurrent: () => boolean) {
    const kind = fileKind(file.name);
    const url = urlFor(file);
    if (kind === "image") {
      disposeImage = mountImagePreview(body, url, file.name, () => { if (isCurrent()) failed("The image could not be loaded."); });
    } else if (kind === "html" || kind === "pdf") {
      const frame = document.createElement("iframe");
      frame.src = url;
      frame.title = `${kind === "html" ? "Interactive preview" : "Preview"} of ${file.name}`;
      if (kind === "html") frame.setAttribute("sandbox", "allow-scripts");
      setBody(kind, frame);
    } else if (kind === "video" || kind === "audio") {
      const media = document.createElement(kind);
      media.controls = true;
      media.preload = "metadata";
      if (media instanceof HTMLVideoElement) media.playsInline = true;
      const source = document.createElement("source");
      source.src = url;
      source.type = mediaMimeType(file.name);
      media.append(source);
      setBody(kind, media);
    } else if (kind === "markdown") {
      loading();
      const text = editor.unsavedText(keyOf(file)) ?? (await readText(file)).content;
      if (!isCurrent()) return;
      setBody("markdown");
      renderArtifactMarkdown(body, text);
    } else {
      loading();
      if (await mountArtifactPreview(body, { name: file.name, path: url, kind }, { title: `Interactive preview of ${file.name}`, layout: "panel", isCurrent }) && isCurrent()) {
        body.className = "artifactBrowserPreviewBody artifactBrowserPreviewBody--extension";
      }
    }
  }

  async function renderDiff(change: FileChange, isCurrent: () => boolean) {
    loading();
    const { file, root } = change;
    const data = await fetchGitDiff(apiHeaders(), file.path, file.staged && file.worktreeStatus === " ", { root }, getSessionId());
    if (!isCurrent()) return;
    setBody("diff");
    renderChange({ container: body, file, root, diff: data.diff, apiHeaders, sessionId: getSessionId() });
  }

  function render() {
    stop();
    renderHeader();
    renderFoot();
    viewer.dataset.artifactKind = current?.kind === "file" ? fileKind(current.file.name) : current?.kind ?? "";
    if (!current) { editor.hide(); setBody("empty", el("span", "", "Choose a file")); return; }
    const started = generation;
    const isCurrent = () => started === generation;
    if (current.kind === "image") {
      disposeImage = mountImagePreview(body, current.image.src, current.image.name, () => { if (isCurrent()) failed("The image could not be loaded."); });
      return;
    }
    if (current.kind === "commit") {
      setBody("commit");
      renderCommitView({ container: body, ...current.details });
      return;
    }
    const { file, mode } = current;
    const report = (error: unknown) => { if (isCurrent()) { body.hidden = false; editorHost.hidden = true; failed(error instanceof Error ? error.message : String(error), mode === "preview" ? undefined : "This file can’t be shown"); renderEditorState(); } };
    if (mode === "diff" && file.change) { void renderDiff(file.change, isCurrent).catch(report); return; }
    if (mode === "source") {
      loading();
      void editor.open(keyOf(file), getSessionId(), () => readText(file), isCurrent).then(() => {
        if (!isCurrent()) return;
        body.hidden = true;
        editorHost.hidden = false;
        renderEditorState();
      }).catch(report);
      return;
    }
    void renderPreview(file, isCurrent).catch(report);
  }

  function renderHeader() {
    const name = current?.kind === "file" ? current.file.name : current?.kind === "image" ? current.image.name : current?.kind === "commit" ? current.details.commit.subject : "";
    title.textContent = name;
    title.title = current?.kind === "file" ? current.file.path || name : name;
    const available = current?.kind === "file" ? modesFor(current.file) : [];
    const mode = current?.kind === "file" ? current.mode : undefined;
    modes.hidden = available.length < 2;
    modes.replaceChildren(...(available.length < 2 ? [] : available.map((item) => {
      const button = el("button", "", modeLabels[item]);
      button.setAttribute("aria-pressed", String(item === mode));
      button.addEventListener("click", () => {
        if (current?.kind !== "file" || current.mode === item) return;
        current = { ...current, mode: item };
        render();
        options.onMode(item);
        modes.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      });
      return button;
    })));
    const url = current?.kind === "file" && current.file.change?.file.label !== "deleted" ? urlFor(current.file) : current?.kind === "image" ? current.image.src : "";
    for (const link of [openLink, download]) {
      link.hidden = !url;
      if (url) link.href = url; else link.removeAttribute("href");
    }
    download.download = name;
    renderEditorState();
  }

  function renderEditorState() {
    const editing = current?.kind === "file" && current.mode === "source" && !editorHost.hidden;
    const key = current?.kind === "file" ? keyOf(current.file) : "";
    editorControls.hidden = !editing;
    saveButton.hidden = !editing || editor.isReadOnly(key);
    saveButton.disabled = !editor.isDirty(key);
    if (editor.isDirty(key)) status = "";
    renderFoot();
  }

  /** Beside the name: the message a file came from, or else its folder. */
  function renderFoot() {
    const file = current?.kind === "file" ? current.file : undefined;
    const readOnly = file && current?.kind === "file" && current.mode === "source" && !editorHost.hidden && editor.isReadOnly(keyOf(file));
    note.textContent = status || (readOnly ? "View only" : "");
    note.title = readOnly && !status ? "Only files in the session’s folder can be edited" : "";
    note.classList.toggle("filesViewerNote--status", Boolean(status));
    foot.replaceChildren();
    if (current?.kind === "commit") { foot.append(el("span", "filesViewerPath", current.details.commit.shortHash)); return; }
    if (file?.origin) {
      const { origin } = file;
      const button = el("button", "filesOrigin", shape("message"),
        el("span", "filesOriginAsk", [shortAge(origin.at), origin.ask && `“${origin.ask}”`].filter(Boolean).join(" · ") || "Linked in a reply"));
      button.title = `Show in conversation${origin.ask ? `\n“${origin.ask}”` : ""}`;
      button.setAttribute("aria-label", `Show in conversation: ${origin.ask || file.name}`);
      button.addEventListener("click", () => options.onOrigin(origin));
      foot.append(button);
    } else if (file?.path) {
      const folder = parentPath(displayPath(file.path));
      const path = el("span", "filesViewerPath", folder);
      path.title = file.path;
      foot.append(path);
    }
  }

  async function save() {
    try {
      await editor.save();
      if (!editor.isDirty(current?.kind === "file" ? keyOf(current.file) : "")) { status = "Saved"; renderFoot(); options.onSaved(); }
    } catch (error) { status = "Not saved"; renderFoot(); options.onError(error); }
  }

  function showFile(file: ViewerFile, mode?: ViewerMode) {
    const available = modesFor(file);
    current = { kind: "file", file, mode: mode && available.includes(mode) ? mode : available[0] ?? "source" };
    suspended = false;
    render();
  }

  saveButton.addEventListener("click", () => void save());
  // Runs before the editor's own handler, so that saving from the keyboard also reports its result.
  editorHost.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "s") { event.preventDefault(); event.stopPropagation(); void save(); }
  }, { capture: true });
  back.addEventListener("click", () => options.onBack());
  previous.addEventListener("click", () => options.onStep(-1));
  next.addEventListener("click", () => options.onStep(1));
  viewer.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    // Links, pages, the editor and other controls keep their own arrow keys.
    if (![viewer, back, previous, next].includes(event.target as HTMLElement)) return;
    event.preventDefault();
    options.onStep(event.key === "ArrowLeft" ? -1 : 1);
  });
  // A link from one artifact to another opens here. All other links stay ordinary links.
  body.addEventListener("click", (event) => {
    if (!body.classList.contains("artifactBrowserPreviewBody--markdown") || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!link || link.hasAttribute("download")) return;
    const url = new URL(link.href, location.href);
    if (url.origin === location.origin && /^\/api\/(?:session-)?artifacts\//.test(url.pathname) && options.onLink(url.href)) event.preventDefault();
  });
  const content = panel.querySelector<HTMLElement>(".filesViewerContent")!;
  attachSwipe(viewer, {
    // A page or a PDF keeps every touch for itself. The bars above and below it swipe for every kind of file.
    target: (event) => {
      if (next.disabled || !(event.target instanceof Element)) return null;
      // A zoomed image moves under the finger instead.
      if (event.target.closest(".artifactImageZoom, input") || content.contains(event.target) && body.querySelector('img[data-zoomed="true"]')) return null;
      content.dataset.previous = options.stepName(-1);
      content.dataset.next = options.stepName(1);
      return content;
    },
    onSwipe: (direction) => { options.onSwiped(); options.onStep(direction < 0 ? 1 : -1); },
  });

  render();
  return {
    showFile,
    showImage(image) { current = { kind: "image", image }; suspended = false; render(); },
    showCommit(details) { current = { kind: "commit", details }; suspended = false; render(); },
    showError(heading, message) { current = undefined; render(); title.textContent = heading; failed(message); },
    clear() { current = undefined; render(); },
    shown: () => current,
    describe(details) {
      if (current?.kind !== "file") return;
      const { change } = current.file;
      current = { ...current, file: { ...current.file, ...details } };
      if (Boolean(change) !== Boolean(details.change)) renderHeader(); else renderFoot();
    },
    reload: render,
    suspend() { suspended = true; stop(); },
    resume() { if (suspended) { suspended = false; render(); } },
    updateSteps(available) { previous.disabled = next.disabled = !available; },
    focus() { (back.getClientRects().length ? back : viewer).focus({ preventScroll: true }); },
    sessionChanged() { editor.forgetUnchanged(); },
  };
}

export function fileFromPath(path: string): ViewerFile { return { name: baseName(path), path }; }
