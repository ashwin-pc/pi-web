import type { ComposerContextAttachment } from "../app/types.js";
import { revealImageOpener } from "../components/imageActions.js";
import { initChangesView } from "../git/changesView.js";
import { attachResizeHandle } from "../layout/resizeHandle.js";
import { panelOverlayModeQuery } from "../layout/responsive.js";
import type { RightPanelManager } from "../layout/rightPanel.js";
import { createFilesApi } from "./api.js";
import { createBrowseView } from "./browseView.js";
import { el, iconButton, shape } from "./dom.js";
import type { GitCommit } from "../git/types.js";
import { artifactRootPath, baseName, isWithin, joinPath, parentPath, relativePath } from "./fileKinds.js";
import { createSessionView, type SessionScope } from "./sessionView.js";
import { fileFromPath, initFileViewer, type FileOrigin, type StandaloneImage, type ViewerFile, type ViewerMode } from "./viewer.js";

/** What the list shows: what this session made, everything on the machine, or what git sees as changed. */
export type FilesLens = "session" | "browse" | "changes";
const lenses: readonly FilesLens[] = ["session", "browse", "changes"];
type FilesView = "list" | "viewer";
type FilesHistory = { lens: FilesLens; view: FilesView; from: "list" | "conversation"; file?: ViewerFile; mode?: ViewerMode; id?: string; commit?: GitCommit; repo?: string };

const historyKey = "piWebArtifactView";
const lensKey = "pi-web.files.lens";
const thumbnailsKey = "pi-web.files.thumbnails";
const swipedKey = "pi-web.files.swiped";
const columnsKey = "pi-web.files.columns";
const listWidthKey = "pi-web.files.tree-width";
const columnsWidthKey = "pi-web.files.columns-width";
const rememberedSessions = 100;
/** Below this width the list and the viewer take turns. */
const splitWidth = 640;

function stored(key: string) { try { return localStorage.getItem(key); } catch { return null; } }
function store(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* Storage is optional. */ } }
function storedLenses(): Array<[string, FilesLens]> {
  try {
    const value = JSON.parse(stored(lensKey) || "[]");
    return Array.isArray(value) ? value.filter((item) => Array.isArray(item) && typeof item[0] === "string" && lenses.includes(item[1])) : [];
  } catch { return []; }
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export type FilesPanelController = {
  isOpen(): boolean;
  sessionChanged(): void;
  /** The agent stopped working, so files and changes may be different now. */
  workFinished(): void;
  openArtifact(url: string, opener?: HTMLElement): void;
  openImage(source: string, name: string, opener?: HTMLElement): void;
  openLens(lens: FilesLens): void;
  /** Open the panel on this view, or close it when it is already there. */
  toggleLens(lens: FilesLens): void;
  setExtensionTabs(tabs: unknown): void;
  updateExtensionTab(key: string): void;
};

export function initFilesPanel(options: {
  button: HTMLButtonElement; panel: HTMLElement; rightPanels: RightPanelManager;
  apiHeaders: () => HeadersInit; getSessionId: () => string; onError: (error: unknown) => void;
  onShowMessage: (origin: FileOrigin) => void;
  onComposerContext: (context: ComposerContextAttachment) => void;
}): FilesPanelController {
  const { button, panel, rightPanels, apiHeaders, getSessionId, onError, onShowMessage } = options;
  const find = <T extends HTMLElement>(id: string) => panel.querySelector<T>(`#${id}`)!;
  const explorer = panel.querySelector<HTMLElement>(".filesExplorer")!;
  const body = panel.querySelector<HTMLElement>(".filesPanelBody")!;
  const subBar = find("filesSubBar");
  const layoutToggle = find<HTMLButtonElement>("filesLayoutToggle");
  const findButton = find<HTMLButtonElement>("filesFindButton");
  const lists: Record<FilesLens, HTMLElement> = { session: find("filesSession"), browse: find("filesTree"), changes: find("gitPrimaryPane") };
  const lensButtons: Record<FilesLens, HTMLButtonElement> = { session: find("filesSessionLens"), browse: find("filesBrowseLens"), changes: find("filesChangesLens") };
  const subBars: Record<FilesLens, HTMLElement> = { session: find("filesScopes"), browse: find("filesPlaces"), changes: find("gitTabs") };
  const listNames: Record<FilesLens, string> = { session: "Files from this session", browse: "Files on this machine", changes: "Changed files" };
  const scroll: Record<FilesLens, number> = { session: 0, browse: 0, changes: 0 };
  const loaded: Record<FilesLens, boolean> = { session: false, browse: false, changes: false };

  let lens: FilesLens = "session";
  let lensChosen = false;
  let view: FilesView = "list";
  let session: string | undefined;
  let searching = false;
  /** Whether going back in the browser's history closes the viewer. */
  let ownsHistory = false;
  /** Next and previous follow the list the file was chosen from, or the conversation it was opened from. */
  let stepsThrough: "list" | "conversation" = "list";
  let thumbnails = stored(thumbnailsKey) === "on";
  let columns = stored(columnsKey) === "on";
  let previewOpener: HTMLElement | undefined;
  let opening = false;

  const api = createFilesApi(apiHeaders, getSessionId);
  const stacked = () => panel.dataset.filesLayout === "stacked";

  const viewer = initFileViewer({
    panel, apiHeaders, getSessionId, urlFor, displayPath,
    onBack: leaveViewer,
    onStep: step,
    stepName: (direction) => { const { items, index } = neighbours(); return index < 0 ? "" : items[(index + direction + items.length) % items.length]!.name; },
    onSwiped,
    onMode: () => writeHistory(),
    onLink: followLink,
    onOrigin: showOrigin,
    onOpenPath: (path) => presentFile(fileFromPath(path), "source"),
    onSaved: () => void refreshMarks(),
    onError,
  });
  const sessionView = createSessionView({
    container: lists.session, scroller: explorer, api, getSessionId,
    onOpen: (file) => openFromList(file),
    onOrigin: showOrigin,
    onSwiped,
    swipeHint: () => stored(swipedKey) || !window.matchMedia("(pointer: coarse)").matches ? "" : "Swipe a file to the left to see its message. In a file, swipe for the next one.",
    onLoad: () => { describeShown(); renderBars(); suggestNewest(); },
  });
  const browseView = createBrowseView({
    container: lists.browse, api,
    onOpen: (file) => openFromList(file),
    onUpdate: () => { describeShown(); renderBars(); },
  });
  const changesView = initChangesView({
    panel, apiHeaders, getSessionId,
    onOpenFile: ({ file, root }, automatic) => {
      if (automatic) {
        // Nobody asked for the first change. It may stand next to the list, but not cover the list or a diff or commit that was chosen.
        const shown = viewer.shown();
        if (lens !== "changes" || stacked() || shown?.kind === "commit" || shown?.kind === "file" && shown.mode === "diff") return;
      }
      openFromList({ ...fileFromPath(joinPath(root, file.path)), change: { root, file } }, "diff", automatic);
    },
    onOpenCommit: (details, isUpdate) => {
      const shown = viewer.shown();
      if (isUpdate && !(shown?.kind === "commit" && shown.details.commit.hash === details.commit.hash)) return;
      if (isUpdate) { viewer.showCommit(details); return; }
      if (stacked() && view === "list") newPlace();
      stepsThrough = "list";
      present(() => viewer.showCommit(details));
      if (stacked()) viewer.focus();
    },
    onUpdate: renderBars,
    onExtensionView: (open) => panel.toggleAttribute("data-files-extension", open),
    onComposerContext: (context) => { handle.close(false); options.onComposerContext(context); },
  });

  function onSwiped() { store(swipedKey, "yes"); explorer.querySelector(".filesHint")?.remove(); }

  // Files -----------------------------------------------------------------

  function urlFor(file: ViewerFile) {
    return file.url || `/api/files/raw?${new URLSearchParams({ sessionId: getSessionId(), path: file.path || "" })}`;
  }
  /** An artifact keeps its own address, also when it is found by browsing: extensions recognize it, and it works outside this panel. */
  function artifactUrl(path: string) {
    const artifacts = joinPath(sessionFolder(), artifactRootPath);
    if (!sessionFolder() || path === artifacts || !isWithin(artifacts, path)) return undefined;
    return `/api/session-artifacts/${encodeURIComponent(getSessionId())}/${relativePath(artifacts, path).split("/").map(encodeURIComponent).join("/")}`;
  }
  function displayPath(path: string) { return relativePath(sessionFolder(), path); }
  function sessionFolder() { return browseView.sessionFolder() || sessionView.folder(); }
  /** Add what the lists know about a file: the message it came from, and what git says. */
  function describe(file: ViewerFile): ViewerFile {
    const known = sessionView.find(file);
    const path = file.path || known?.path;
    const url = file.url || known?.url || (path ? artifactUrl(path) : undefined);
    const origin = file.origin || known?.origin;
    return { ...file, ...(path ? { path } : {}), ...(origin ? { origin } : {}), ...(url ? { url } : {}), change: file.change || (path ? browseView.changeOf(path) : undefined) };
  }
  function describeShown() {
    const shown = viewer.shown();
    if (shown?.kind !== "file") return;
    const { path, origin } = describe(shown.file);
    // While a diff is on screen its change stays, even when the list no longer has it.
    viewer.describe({ path, origin, change: shown.mode === "diff" || !browseView.sessionFolder() || !path ? shown.file.change : browseView.changeOf(path) });
    select();
  }
  /** The newest file is what a reader most likely came for. It fills an empty viewer next to the list, and covers nothing. */
  function suggestNewest() {
    if (panel.hidden || lens !== "session" || stacked() || viewer.shown() || sessionView.scope() !== "session" || !sessionView.count()) return;
    const newest = sessionView.sequence()[0];
    if (newest) openFromList(newest, undefined, true);
  }
  function select() {
    const shown = viewer.shown();
    const file = shown?.kind === "file" ? shown.file : undefined;
    sessionView.select(file);
    browseView.select(file?.path);
    if (file?.change) changesView.select(file.change);
  }

  // Browser history -------------------------------------------------------

  // Pasted images are looked up by id: the browser limits the size of a history entry.
  const images = new Map<string, StandaloneImage>();
  const imagePrefix = `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  function imageId(image: StandaloneImage) {
    for (const [id, known] of images) if (known.src === image.src && known.name === image.name) return id;
    const id = `${imagePrefix}-${images.size.toString(36)}${Date.now().toString(36)}`;
    images.set(id, image);
    if (images.size > 32) images.delete(images.keys().next().value!);
    return id;
  }
  function historyState(): FilesHistory {
    const shown = viewer.shown();
    return {
      lens, view, from: stepsThrough,
      ...(shown?.kind === "file" ? { file: { name: shown.file.name, path: shown.file.path, url: shown.file.url, change: shown.file.change }, mode: shown.mode } : {}),
      ...(shown?.kind === "image" ? { id: imageId(shown.image) } : {}),
      ...(shown?.kind === "commit" ? { commit: shown.details.commit, repo: shown.details.repo } : {}),
    };
  }
  function readHistory(value: unknown): FilesHistory | undefined {
    const state = record(record(value)[historyKey]);
    if (!lenses.includes(state.lens as FilesLens) || state.view !== "list" && state.view !== "viewer") return undefined;
    const file = record(state.file);
    const url = typeof file.url === "string" && /^\/api\/(?:artifacts|session-artifacts)\//.test(file.url) ? file.url : undefined;
    const path = typeof file.path === "string" ? file.path : undefined;
    return {
      lens: state.lens as FilesLens, view: state.view, from: state.from === "conversation" ? "conversation" : "list",
      ...(typeof file.name === "string" && (url || path) ? { file: { name: file.name, path, url, change: file.change as ViewerFile["change"] }, mode: state.mode as ViewerMode } : {}),
      ...(typeof state.id === "string" ? { id: state.id } : {}),
      ...(typeof record(state.commit).hash === "string" ? { commit: state.commit as GitCommit, repo: typeof state.repo === "string" ? state.repo : undefined } : {}),
    };
  }
  function writeHistory() {
    if (!panel.hidden) history.replaceState({ ...record(history.state), [historyKey]: historyState() }, "");
  }
  function restore(state: FilesHistory) {
    showLens(state.lens, false);
    stepsThrough = state.from;
    if (state.file) {
      const shown = viewer.shown();
      const same = shown?.kind === "file" && shown.file.name === state.file.name && shown.file.path === state.file.path && shown.file.url === state.file.url && shown.mode === state.mode;
      if (!same || state.view === "viewer") viewer.showFile(describe(state.file), state.mode);
    } else if (state.id) {
      const image = images.get(state.id);
      if (image) viewer.showImage(image); else viewer.showError("Image", "This image is no longer available after the page was reloaded.");
    }
    if (state.commit && state.view === "viewer") {
      viewer.showCommit({ commit: state.commit, repo: state.repo, loading: true });
      changesView.reopenCommit(state.commit, state.repo);
    }
    const leaving = stacked() && view === "viewer";
    setView(state.view === "viewer" && (state.file || state.id || state.commit) ? "viewer" : "list");
    ownsHistory = state.view === "viewer";
    select(); updateSteps();
    if (view === "viewer" && stacked()) viewer.focus(); else if (leaving) focusList();
  }

  // Viewer ----------------------------------------------------------------

  function setView(next: FilesView) {
    // A small screen hides the list behind a file, and the browser forgets how far it was scrolled.
    if (stacked() && view === "list" && next === "viewer") scroll[lens] = explorer.scrollTop;
    const returns = stacked() && view === "viewer" && next === "list";
    view = next;
    panel.dataset.filesView = next;
    if (returns) explorer.scrollTop = scroll[lens];
  }
  /** After a file, the reader is back at its row. */
  function focusList() {
    const row = lists[lens].querySelector<HTMLElement>("button.selected, .selected button") || lists[lens].querySelector<HTMLElement>("button");
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  }
  /** Whatever opens next is a new place in the browser's history. Back returns to what is on screen now. */
  function newPlace() {
    writeHistory();
    history.pushState(history.state, "");
    ownsHistory = true;
  }
  function present(show: () => void) {
    show();
    setView("viewer");
    writeHistory();
    select(); updateSteps();
  }
  function presentFile(file: ViewerFile, mode?: ViewerMode) { present(() => viewer.showFile(describe(file), mode)); }
  function openFromList(file: ViewerFile, mode?: ViewerMode, automatic = false) {
    // Next to the list, choosing a file does not go anywhere new.
    if (stacked() && view === "list") newPlace();
    stepsThrough = "list";
    presentFile(file, mode);
    if (automatic) { setView("list"); writeHistory(); }
    else if (stacked()) viewer.focus();
  }
  function artifactFile(value: string): ViewerFile | undefined {
    let url: URL;
    try { url = new URL(value, location.href); } catch { return undefined; }
    const path = url.origin === location.origin ? /^\/api\/(?:artifacts|session-artifacts\/[^/]+)\/(.+)$/.exec(url.pathname)?.[1] : undefined;
    if (!path) return undefined;
    try {
      const parts = path.split("/").map(decodeURIComponent);
      return parts.some((part) => !part || part === "." || part === ".." || /[/\\\0]/.test(part)) ? undefined : { name: parts.at(-1)!, url: url.pathname };
    } catch { return undefined; }
  }
  function followLink(url: string) {
    const file = artifactFile(url);
    if (!file) return false;
    newPlace();
    stepsThrough = "conversation";
    presentFile(file);
    return true;
  }
  function leaveViewer() {
    if (ownsHistory) { ownsHistory = false; history.back(); return; }
    setView("list");
    writeHistory();
    focusList();
  }

  /** What the conversation shows, in its order: cards, images, and links to artifacts. */
  function conversationPreviews() {
    const items = [...document.querySelectorAll<HTMLElement>("#messages :is(.artifactPreview[data-artifact-path], img[data-image-preview], .imageFrame > img, a[href^='/api/artifacts/'], a[href^='/api/session-artifacts/'])")]
      // A card stands for its link. Links inside the card belong to what it shows.
      .filter((element) => !(element instanceof HTMLAnchorElement && element.closest(".artifactPreview")))
      .map((element) => element instanceof HTMLImageElement ? { url: element.currentSrc || element.src, name: element.alt || "Image" }
        : element instanceof HTMLAnchorElement ? { url: element.getAttribute("href") || "", name: element.textContent?.trim() || "Artifact" }
          : { url: element.dataset.artifactPath || "", name: element.dataset.artifactName || "Artifact" })
      .filter((item) => item.url);
    return [...new Map(items.map((item) => [addressOf(item.url), item])).values()];
  }
  function addressOf(value: string) {
    const url = new URL(value, location.href);
    return url.origin === location.origin && url.pathname.startsWith("/api/") ? url.pathname : value;
  }
  function neighbours(): { items: Array<{ open: () => void; key: string; name: string }>; index: number } {
    const shown = viewer.shown();
    if (stepsThrough === "conversation") {
      const key = shown?.kind === "image" ? addressOf(shown.image.src) : shown?.kind === "file" && shown.file.url ? addressOf(shown.file.url) : "";
      const items = conversationPreviews().map((item) => ({ name: artifactFile(item.url)?.name || item.name, key: addressOf(item.url), open: () => {
        const file = artifactFile(item.url);
        if (file) viewer.showFile(describe(file)); else viewer.showImage({ src: item.url, name: item.name });
      } }));
      return { items, index: items.findIndex((item) => item.key === key) };
    }
    const mode = shown?.kind === "file" ? shown.mode : undefined;
    const files = lens === "changes"
      ? changesView.sequence().map(({ file, root }): ViewerFile => ({ ...fileFromPath(joinPath(root, file.path)), change: { root, file } }))
      : lens === "session" ? sessionView.sequence() : browseView.sequence();
    const items = files.map((file) => ({ name: file.name, key: file.path || "", open: () => viewer.showFile(describe(file), lens === "changes" ? mode : undefined) }));
    return { items, index: shown?.kind === "file" ? items.findIndex((item) => item.key === shown.file.path) : -1 };
  }
  function step(direction: -1 | 1) {
    const { items, index } = neighbours();
    if (items.length < 2 || index < 0) return;
    items[(index + direction + items.length) % items.length]!.open();
    writeHistory();
    select(); updateSteps();
    explorer.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }
  function updateSteps() {
    const { items, index } = neighbours();
    viewer.updateSteps(items.length > 1 && index >= 0);
  }

  function showOrigin(origin: FileOrigin) {
    // The conversation is under the panel here. Its message becomes a new entry in the
    // browser's history first, so that Back returns to the file.
    onShowMessage(origin);
    if (window.matchMedia(panelOverlayModeQuery).matches) handle.close(false);
  }

  // Lists -----------------------------------------------------------------

  function showLens(next: FilesLens, remember = true) {
    if (remember) {
      lensChosen = true;
      const id = getSessionId();
      if (id) store(lensKey, JSON.stringify([[id, next], ...storedLenses().filter(([known]) => known !== id)].slice(0, rememberedSessions)));
    }
    if (next !== lens) { if (explorer.clientHeight) scroll[lens] = explorer.scrollTop; closeSearch(); }
    lens = next;
    panel.dataset.filesLens = next;
    for (const name of lenses) {
      lists[name].hidden = name !== next;
      lensButtons[name].setAttribute("aria-pressed", String(name === next));
    }
    explorer.setAttribute("aria-label", listNames[next]);
    panel.toggleAttribute("data-files-columns", next === "browse" && columns);
    explorer.scrollTop = scroll[next];
    if (next === "browse") browseView.reveal();
    renderBars();
    if (!panel.hidden) loadLens();
    changesView.setActive(!panel.hidden && next === "changes" && Boolean(getSessionId()));
    updateSteps();
  }
  function loadLens(force = false) {
    if (!getSessionId()) { lists[lens].replaceChildren(el("div", "filesNote", "Session context is unavailable. Open a conversation to browse its files.")); return; }
    if (loaded[lens] && !force) return;
    const first = !loaded[lens];
    loaded[lens] = true;
    if (lens === "session") void sessionView.load();
    else if (lens === "browse") void (first ? browseView.open("") : browseView.refresh());
    else if (force) void changesView.refresh();
  }
  /** Session when it has something to show, otherwise Browse; and after that what was chosen last. */
  async function chooseLens() {
    const id = getSessionId();
    const first = id ? sessionView.load() : undefined;
    loaded.session = Boolean(id);
    const remembered = storedLenses().find(([known]) => known === id)?.[1];
    if (remembered) { showLens(remembered, false); lensChosen = true; }
    else showLens("session", false);
    if (!first) return;
    await first;
    if (id !== getSessionId() || panel.hidden) return;
    if (!lensChosen && lens === "session" && view === "list" && sessionView.count() === 0) showLens("browse", false);
  }
  async function refreshMarks() { if (loaded.browse) await browseView.refresh(); }

  function setLensCount(name: FilesLens, text: string, title: string) {
    const count = lensButtons[name].querySelector<HTMLElement>(".filesLensCount")!;
    count.textContent = text;
    lensButtons[name].title = title;
  }
  function renderBars() {
    const artifacts = sessionView.count();
    const changes = changesView.count();
    setLensCount("session", artifacts ? String(artifacts) : "", artifacts === undefined ? "Files from this session" : `${artifacts} file${artifacts === 1 ? "" : "s"} linked in this session`);
    setLensCount("changes", changes ? String(changes) : changes === undefined && browseView.hasChanges() ? "•" : "", changes === undefined ? "Uncommitted changes and history" : `${changes} changed file${changes === 1 ? "" : "s"}`);
    layoutToggle.hidden = lens === "changes";
    const pressed = lens === "session" ? thumbnails : columns;
    layoutToggle.setAttribute("aria-pressed", String(pressed));
    layoutToggle.title = lens === "session" ? "Thumbnails" : "Columns";
    layoutToggle.setAttribute("aria-label", layoutToggle.title);
    layoutToggle.replaceChildren(shape(lens === "session" ? "grid" : "columns"));
    for (const name of lenses) subBars[name].hidden = searching || name !== lens;
    for (const item of subBars.session.querySelectorAll<HTMLButtonElement>("button")) item.setAttribute("aria-pressed", String(item.dataset.scope === sessionView.scope()));
    renderPlaces();
  }

  const crumbs = el("nav", "filesCrumbs");
  crumbs.setAttribute("aria-label", "Folder");
  const upButton = iconButton("up", "Up one folder", () => void browseView.open(parentPath(browseView.folder())));
  subBars.browse.append(upButton, iconButton("home", "Home folder", () => void browseView.open("~")), iconButton("place", "Session’s folder", () => void browseView.open(browseView.sessionFolder())), crumbs);
  let crumbsFor: string | undefined;
  function renderPlaces() {
    const folder = browseView.folder();
    if (crumbsFor === folder) return;
    crumbsFor = folder;
    upButton.disabled = !folder.startsWith("/") || folder === "/";
    const parts = folder.split("/").filter(Boolean);
    const crumb = (label: string, path: string) => {
      const item = el("button", "", label);
      item.title = path;
      if (path === folder) item.setAttribute("aria-current", "true");
      item.addEventListener("click", () => void browseView.open(path));
      return item;
    };
    crumbs.replaceChildren(...(folder.startsWith("/") ? [crumb("/", "/")] : []), ...parts.flatMap((part, index) => [
      ...(index ? [el("span", "", "/")] : []), crumb(part, `${folder.startsWith("/") ? "/" : ""}${parts.slice(0, index + 1).join("/")}`)]));
    crumbs.scrollLeft = crumbs.scrollWidth;
  }

  const search = el("input", "filesSearch");
  search.type = "search";
  search.autocomplete = "off";
  search.spellcheck = false;
  const searchRow = el("div", "filesSearchRow", shape("search"), search, iconButton("close", "Close search", () => { closeSearch(); findButton.focus(); }));
  searchRow.hidden = true;
  subBar.append(searchRow);
  function applySearch(value: string) {
    sessionView.setQuery(lens === "session" ? value : "");
    // A path is a place to go to, not a name to look for.
    browseView.setQuery(lens === "browse" && !/^[/~]/.test(value) ? value : "");
    changesView.setQuery(lens === "changes" ? value : "");
    updateSteps();
  }
  function openSearch() {
    searching = true;
    searchRow.hidden = false;
    search.placeholder = lens === "session" ? "Find a file by name" : lens === "browse" ? `Find below ${baseName(browseView.folder())}, or go to a /path` : "Find a changed file or a commit";
    search.setAttribute("aria-label", search.placeholder);
    findButton.setAttribute("aria-pressed", "true");
    renderBars();
    search.focus();
  }
  function closeSearch() {
    if (!searching) return;
    searching = false;
    searchRow.hidden = true;
    search.value = "";
    findButton.setAttribute("aria-pressed", "false");
    applySearch("");
    renderBars();
  }
  async function goTo(path: string) {
    try { const listing = await api.list(path); closeSearch(); await browseView.open(listing.path); return; }
    catch { /* Not a folder that can be listed, so it may be a file in one. */ }
    const folder = await api.list(parentPath(path)).catch(() => undefined);
    closeSearch();
    if (folder) await browseView.open(folder.path);
    // The viewer opens it, or says why it cannot.
    openFromList(fileFromPath(folder ? joinPath(folder.path, baseName(path)) : path));
  }
  search.addEventListener("input", () => applySearch(search.value.trim()));
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeSearch(); findButton.focus(); }
    else if (event.key === "Enter" && lens === "browse" && /^[/~]/.test(search.value.trim())) { event.preventDefault(); void goTo(search.value.trim()); }
    else if (event.key === "ArrowDown") { event.preventDefault(); explorer.querySelector<HTMLElement>("button.filesRow, button.filesCard")?.focus(); }
  });

  // Panel -----------------------------------------------------------------

  function refresh() {
    loaded.session = true;
    void sessionView.load();
    if (loaded.browse && lens !== "browse") void browseView.refresh();
    if (lens !== "session") loadLens(true);
    if (!viewer.shown() || viewer.shown()?.kind === "file" && !panelHasUnsavedText()) viewer.reload();
  }
  function panelHasUnsavedText() { return !find<HTMLButtonElement>("fileSaveButton").hidden && !find<HTMLButtonElement>("fileSaveButton").disabled; }

  function sessionChanged() {
    const next = getSessionId();
    if (next === session) return false;
    session = next;
    for (const name of lenses) { loaded[name] = false; scroll[name] = 0; }
    lensChosen = false; ownsHistory = false;
    closeSearch();
    sessionView.setScope("session");
    sessionView.reset(); browseView.reset(); changesView.reset();
    viewer.sessionChanged(); viewer.clear();
    crumbsFor = undefined;
    setView("list");
    if (!panel.hidden && !opening) void chooseLens();
    return true;
  }

  const handle = rightPanels.register({
    id: "files", side: "right", panel, trigger: button, closeButton: find("filesCloseButton"), width: "860px", minWidth: 360, maxWidth: 10_000,
    onEscape: () => {
      if (searching) { closeSearch(); return true; }
      if (!stacked() || view !== "viewer") return false;
      leaveViewer();
      return true;
    },
    onClose: () => { viewer.suspend(); changesView.setActive(false); queueMicrotask(() => { previewOpener = undefined; }); },
    focusOnClose: () => {
      const opener = previewOpener;
      previewOpener = undefined;
      if (opener?.isConnected && !opener.closest("[hidden]")) return revealImageOpener(opener);
      // The Files button is not shown on every screen. The launcher that has the same action is.
      return button.getClientRects().length ? button : document.querySelector<HTMLElement>(".actionLauncherToggle") || button;
    },
    onBeforeOpen: () => { if (!previewOpener?.isConnected) previewOpener = undefined; },
    onOpen: () => {
      measure();
      const changed = sessionChanged();
      ownsHistory = false;
      if (opening) return;
      viewer.resume();
      if (changed) { /* The new session has chosen its view already. */ }
      else if (!lensChosen) void chooseLens();
      else {
        showLens(lens, false);
        if (getSessionId()) { loaded.session = true; void sessionView.load(); }
      }
    },
  });

  function measure() {
    const width = panel.clientWidth;
    if (!width) return;
    const next = width < splitWidth ? "stacked" : "split";
    if (panel.dataset.filesLayout === next) return;
    panel.dataset.filesLayout = next;
    updateSteps();
  }
  panel.dataset.filesLayout = "split";
  new ResizeObserver(measure).observe(panel);

  // The divider between the list and the viewer. Columns need more room, so they have their own width.
  const divider = find("filesTreeResize");
  const collapse = find<HTMLButtonElement>("filesTreeCollapse");
  const widthOf = () => panel.hasAttribute("data-files-columns") ? { property: "--files-columns-width", key: columnsWidthKey } : { property: "--files-tree-width", key: listWidthKey };
  for (const [property, key] of [["--files-tree-width", listWidthKey], ["--files-columns-width", columnsWidthKey]] as const) {
    const width = Number(stored(key));
    if (width >= 150 && width <= 1_600) panel.style.setProperty(property, `${width}px`);
  }
  function setCollapsed(collapsed: boolean) {
    panel.classList.toggle("filesPanel--treeCollapsed", collapsed);
    collapse.replaceChildren(shape(collapsed ? "chevron" : "back"));
    collapse.title = collapsed ? "Show the list" : "Hide the list";
    collapse.setAttribute("aria-label", collapse.title);
  }
  setCollapsed(false);
  collapse.addEventListener("click", (event) => { event.stopPropagation(); setCollapsed(!panel.classList.contains("filesPanel--treeCollapsed")); });
  const maxWidth = () => Math.max(150, body.getBoundingClientRect().width - 180);
  const setWidth = (value: number) => { const width = Math.round(Math.max(150, Math.min(maxWidth(), value))); panel.style.setProperty(widthOf().property, `${width}px`); return width; };
  attachResizeHandle(divider, {
    isOwnControl: (target) => collapse.contains(target),
    start: () => {
      if (stacked()) return undefined;
      let width: number | undefined;
      return {
        move(event) {
          const wanted = event.clientX - body.getBoundingClientRect().left;
          setCollapsed(wanted < 80);
          if (wanted < 80) return "Hide list";
          width = setWidth(wanted);
          return `${width}px`;
        },
        end() { if (width && !panel.classList.contains("filesPanel--treeCollapsed")) store(widthOf().key, String(width)); },
      };
    },
    nudge: (direction, large) => {
      if (panel.classList.contains("filesPanel--treeCollapsed")) { if (direction > 0) setCollapsed(false); return; }
      store(widthOf().key, String(setWidth(explorer.getBoundingClientRect().width + direction * (large ? 64 : 16))));
    },
  });

  for (const name of lenses) lensButtons[name].addEventListener("click", () => {
    const wasViewing = stacked() && view === "viewer";
    showLens(name);
    if (wasViewing) { setView("list"); ownsHistory = false; }
    writeHistory();
  });
  for (const item of subBars.session.querySelectorAll<HTMLButtonElement>("button")) item.addEventListener("click", () => { sessionView.setScope(item.dataset.scope as SessionScope); renderBars(); updateSteps(); });
  layoutToggle.addEventListener("click", () => {
    if (lens === "session") { thumbnails = !thumbnails; store(thumbnailsKey, thumbnails ? "on" : "off"); sessionView.setThumbnails(thumbnails); }
    else { columns = !columns; store(columnsKey, columns ? "on" : "off"); browseView.setColumns(columns); panel.toggleAttribute("data-files-columns", columns); }
    renderBars();
  });
  findButton.append(shape("search"));
  findButton.addEventListener("click", () => { if (searching) { closeSearch(); findButton.focus(); } else openSearch(); });
  find("filesRefreshButton").append(shape("refresh"));
  find("filesRefreshButton").addEventListener("click", refresh);
  find("filesCloseButton").replaceChildren(shape("close"));
  sessionView.setThumbnails(thumbnails);
  browseView.setColumns(columns);
  setView("list");
  showLens("session", false);

  window.addEventListener("popstate", (event) => {
    if (panel.hidden) return;
    const state = readHistory(event.state);
    if (!state) { if (stacked() && view === "viewer") setView("list"); return; }
    lensChosen = true;
    restore(state);
  });

  function openPreview(opener: HTMLElement | undefined, show: () => void) {
    const wasOpen = handle.isOpen();
    if (!wasOpen) previewOpener = opener || (document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
    opening = true;
    try {
      if (wasOpen) newPlace(); else handle.open();
      if (!wasOpen && !lensChosen || lens !== "session") showLens("session", false);
      if (!loaded.session) loadLens();
      stepsThrough = "conversation";
      show();
      // The panel's own entry in the history leads back to the conversation.
      if (!wasOpen) ownsHistory = true;
    } finally { opening = false; }
    requestAnimationFrame(() => { if (!panel.hidden && view === "viewer") viewer.focus(); });
  }

  function openLens(next: FilesLens) {
    handle.open();
    showLens(next);
    if (stacked()) setView("list");
    writeHistory();
  }

  return {
    isOpen: handle.isOpen,
    sessionChanged() { sessionChanged(); },
    workFinished() {
      if (panel.hidden || !getSessionId()) { loaded.session = false; return; }
      void sessionView.load();
      if (loaded.browse) void browseView.refresh();
      if (lens === "changes") void changesView.refresh();
    },
    openArtifact(url, opener) { openPreview(opener, () => { const file = artifactFile(url); if (file) presentFile(file); }); },
    openImage(src, name, opener) {
      openPreview(opener, () => present(() => viewer.showImage({ src, name })));
    },
    openLens,
    toggleLens(next) { if (handle.isOpen() && lens === next) handle.close(); else openLens(next); },
    setExtensionTabs: (tabs) => changesView.setExtensionTabs(tabs),
    updateExtensionTab: (key) => changesView.updateExtensionTab(key),
  };
}

