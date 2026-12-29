import type { ComposerContextAttachment } from "../app/types.js";
import { revealImageOpener } from "../components/imageActions.js";
import { initChangesView } from "../git/changesView.js";
import { panelOverlayModeQuery } from "../layout/responsive.js";
import type { RightPanelManager } from "../layout/rightPanel.js";
import { createFilesApi } from "./api.js";
import { createBrowseView } from "./browseView.js";
import { addressOf, artifactFile, conversationPreviews } from "./conversationFiles.js";
import { el, iconButton, shape } from "./dom.js";
import { artifactRootPath, baseName, isWithin, joinPath, parentPath, relativePath } from "./fileKinds.js";
import { createImageRegistry, lenses, placeOf, readPlace, sameFile, withPlace, type FilesLens, type FilesPlace, type FilesView, type StepsThrough } from "./filesHistory.js";
import { createFilesLayout } from "./filesLayout.js";
import { createPlacesBar } from "./placesBar.js";
import { createSessionView, type SessionScope } from "./sessionView.js";
import { stored, store } from "./storage.js";
import { fileFromPath, initFileViewer, type FileOrigin, type FileViewer, type ViewerFile, type ViewerMode } from "./viewer.js";

export type { FilesLens };

const lensKey = "pi-web.files.lens";
const thumbnailsKey = "pi-web.files.thumbnails";
const swipedKey = "pi-web.files.swiped";
const columnsKey = "pi-web.files.columns";
const rememberedSessions = 100;

function storedLenses(): Array<[string, FilesLens]> {
  try {
    const value = JSON.parse(stored(lensKey) || "[]");
    return Array.isArray(value) ? value.filter((item) => Array.isArray(item) && typeof item[0] === "string" && lenses.includes(item[1])) : [];
  } catch { return []; }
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
  let stepsThrough: StepsThrough = "list";
  let thumbnails = stored(thumbnailsKey) === "on";
  let columns = stored(columnsKey) === "on";
  let previewOpener: HTMLElement | undefined;
  let opening = false;

  const api = createFilesApi(apiHeaders, getSessionId);

  const images = createImageRegistry();
  const layout = createFilesLayout({
    panel, explorer, divider: find("filesTreeResize"), viewer: find("artifactBrowserPreview"), toggle: find("filesTreeCollapse"),
    onShowList: () => { setView("list"); ownsHistory = false; writeHistory(); focusList(); },
    onChange: () => updateSteps(),
  });
  const { stacked } = layout;

  const viewer: FileViewer = initFileViewer({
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
      setStepsThrough("list");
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

  function writeHistory() {
    if (!panel.hidden) history.replaceState(withPlace(history.state, placeOf({ lens, view, from: stepsThrough }, viewer.shown(), images)), "");
  }
  function restore(state: FilesPlace) {
    showLens(state.lens, false);
    setStepsThrough(state.from);
    if (state.file) {
      if (state.view === "viewer" || !sameFile(viewer.shown(), state)) viewer.showFile(describe(state.file), state.mode);
    } else if (state.image) {
      const image = images.get(state.image);
      if (image) viewer.showImage(image); else viewer.showError("Image", "This image is no longer available after the page was reloaded.");
    }
    if (state.commit && state.view === "viewer") {
      viewer.showCommit({ commit: state.commit, repo: state.repo, loading: true });
      changesView.reopenCommit(state.commit, state.repo);
    }
    const leaving = stacked() && view === "viewer";
    setView(state.view === "viewer" && (state.file || state.image || state.commit) ? "viewer" : "list");
    ownsHistory = state.view === "viewer";
    select(); updateSteps();
    if (view === "viewer" && stacked()) viewer.focus(); else if (leaving) focusList();
  }

  // Viewer ----------------------------------------------------------------

  function setStepsThrough(next: StepsThrough) {
    stepsThrough = next;
    // A file from the conversation leads back to it, so its header also has a way to the list.
    panel.dataset.filesFrom = next;
  }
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
    setStepsThrough("list");
    presentFile(file, mode);
    if (automatic) { setView("list"); writeHistory(); }
    else if (stacked()) viewer.focus();
  }
  function followLink(url: string) {
    const file = artifactFile(url);
    if (!file) return false;
    newPlace();
    setStepsThrough("conversation");
    presentFile(file);
    return true;
  }
  function leaveViewer() {
    if (ownsHistory) { ownsHistory = false; history.back(); return; }
    setView("list");
    writeHistory();
    focusList();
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
    places.render();
  }

  const places = createPlacesBar(subBars.browse, { open: (path) => void browseView.open(path), folder: () => browseView.folder(), sessionFolder: () => browseView.sessionFolder() });

  const search = el("input", "filesSearch");
  search.type = "search";
  search.autocomplete = "off";
  search.spellcheck = false;
  const searchRow = el("div", "filesSearchRow", shape("search"), search, iconButton("close", "Close search", () => { closeSearch(); findButton.focus(); }));
  searchRow.hidden = true;
  subBar.prepend(searchRow);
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
  function panelHasUnsavedText() { return !find<HTMLButtonElement>("fileSaveButton").hidden; }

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
      layout.measure();
      const changed = sessionChanged();
      ownsHistory = false;
      if (opening) return;
      viewer.resume();
      // Without a file there would be nothing at all to see.
      if (!viewer.shown()) layout.setListHidden(false);
      if (changed) { /* The new session has chosen its view already. */ }
      else if (!lensChosen) void chooseLens();
      else {
        showLens(lens, false);
        if (getSessionId()) { loaded.session = true; void sessionView.load(); }
      }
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
    const state = readPlace(event.state);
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
      setStepsThrough("conversation");
      show();
      // The panel's own entry in the history leads back to the conversation.
      if (!wasOpen) ownsHistory = true;
    } finally { opening = false; }
    requestAnimationFrame(() => { if (!panel.hidden && view === "viewer") viewer.focus(); });
  }

  function openLens(next: FilesLens) {
    layout.setListHidden(false);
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
    toggleLens(next) { if (handle.isOpen() && lens === next && (stacked() || !layout.listHidden())) handle.close(); else openLens(next); },
    setExtensionTabs: (tabs) => changesView.setExtensionTabs(tabs),
    updateExtensionTab: (key) => changesView.updateExtensionTab(key),
  };
}

