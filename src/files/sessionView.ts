import { el, listState, shape } from "./dom.js";
import type { ArtifactFile, FilesApi, FolderArtifacts, SessionArtifacts } from "./api.js";
import { artifactRootPath, fileExtension, fileKind, formatFileSize, parentPath, shortAge } from "./fileKinds.js";
import { attachSwipe } from "./swipe.js";
import type { FileOrigin, ViewerFile } from "./viewer.js";

export type SessionScope = "session" | "folder";
export type SessionView = {
  /** How many files the session's replies link, once known. */
  count(): number | undefined;
  /** The session's folder, once known. */
  folder(): string;
  load(): Promise<void>;
  setScope(scope: SessionScope): void;
  scope(): SessionScope;
  setThumbnails(on: boolean): void;
  setQuery(query: string): void;
  select(file: ViewerFile | undefined): void;
  /** What is known about a file that was opened somewhere else. */
  find(file: ViewerFile): ViewerFile | undefined;
  /** The files on screen, in order. */
  sequence(): ViewerFile[];
  reset(): void;
};

function sameUrl(left: string, right: string) {
  return new URL(left, location.href).pathname === new URL(right, location.href).pathname;
}

/** What the session made, under the request that led to it. */
export function createSessionView(options: {
  container: HTMLElement;
  scroller: HTMLElement;
  api: FilesApi;
  getSessionId: () => string;
  onOpen: (file: ViewerFile, opener: HTMLElement) => void;
  onOrigin: (origin: FileOrigin) => void;
  onLoad: () => void;
  /** One line that explains the gestures, while the reader has not used them. */
  swipeHint: () => string;
  onSwiped: () => void;
}): SessionView {
  const { container, scroller, api, getSessionId, onOpen, onOrigin, onLoad, swipeHint, onSwiped } = options;
  let scope: SessionScope = "session";
  let thumbnails = false;
  let query = "";
  let session: SessionArtifacts | undefined;
  let folder: FolderArtifacts | undefined;
  let failure: Partial<Record<SessionScope, string>> = {};
  let selected: ViewerFile | undefined;
  const openTurns = new Set<string>();
  let shown: ViewerFile[] = [];
  let loads = 0;
  let folderLoads = 0;
  let queryTimer: number | undefined;

  const matches = (file: ArtifactFile) => !query || file.name.toLowerCase().includes(query.toLowerCase());
  function viewerFile(file: ArtifactFile, sessionId: string, ask?: string): ViewerFile {
    return { name: file.name, path: file.path, url: file.url, ...(file.entryId ? { origin: { sessionId, entryId: file.entryId, ask, at: file.at } } : {}) };
  }
  function isSelected(file: ViewerFile) {
    return Boolean(selected && (selected.path ? selected.path === file.path : selected.url && file.url && sameUrl(selected.url, file.url)));
  }

  // Large previews load when they come near the visible part of the list.
  let observer: IntersectionObserver | undefined;
  const waiting = new WeakMap<Element, () => void>();
  function whenVisible(element: Element, load: () => void) {
    observer ??= new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) { observer?.unobserve(entry.target); waiting.get(entry.target)?.(); waiting.delete(entry.target); }
    }, { root: scroller, rootMargin: "240px 0px" });
    waiting.set(element, load);
    observer.observe(element);
  }

  /** The folder inside the artifacts folder. Many artifacts are called index.html or review.md. */
  function folderOf(file: ArtifactFile) {
    return parentPath(file.path.split(`/${artifactRootPath}/`).at(-1)!).replace(/^\/.*/, "");
  }

  /** Reports often share a name, so their card shows how they begin. */
  async function showExcerpt(file: ArtifactFile, visual: HTMLElement) {
    const text = await fetch(file.url).then((response) => response.ok ? response.text() : "").catch(() => "");
    const lines = text.slice(0, 4_000).split(/\r?\n/).map((line) => line.replace(/^\s*(?:#{1,6}|[-*>])\s+/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "").trim()).filter(Boolean);
    if (!lines.length || !visual.isConnected) return;
    visual.classList.add("filesThumb--excerpt");
    visual.replaceChildren(el("strong", "", lines[0]), el("span", "", lines.slice(1).join(" ").slice(0, 180)));
  }

  function thumbnail(file: ArtifactFile) {
    const kind = fileKind(file.name);
    const visual = el("span", `filesThumb filesThumb--${kind}`);
    if (kind === "image") {
      const image = el("img"); image.alt = ""; image.decoding = "async";
      whenVisible(visual, () => { image.src = file.url; });
      image.addEventListener("error", () => image.replaceWith(shape("image")), { once: true });
      visual.append(image);
    } else if (kind === "html") {
      const frame = el("iframe");
      frame.title = `Thumbnail of ${file.name}`; frame.tabIndex = -1; frame.inert = true;
      frame.setAttribute("aria-hidden", "true"); frame.setAttribute("sandbox", "allow-scripts");
      whenVisible(visual, () => { frame.src = file.url; });
      visual.append(frame);
    } else if (kind === "video") {
      const video = el("video"); video.muted = true; video.playsInline = true; video.preload = "metadata";
      whenVisible(visual, () => { video.src = file.url; });
      visual.append(video, shape("video", "filesThumbPlay"));
    } else {
      visual.append(shape(kind), el("span", "", fileExtension(file.name).toUpperCase()));
      if (kind === "markdown") whenVisible(visual, () => void showExcerpt(file, visual));
    }
    return visual;
  }

  function fileElement(file: ArtifactFile, sessionId: string, ask?: string) {
    const item = viewerFile(file, sessionId, ask);
    shown.push(item);
    const kind = fileKind(file.name);
    const details = [file.path, formatFileSize(file.size), `Changed ${new Date(file.modified).toLocaleString()}`].join("\n");
    if (thumbnails) {
      const card = el("button", "filesCard", thumbnail(file), el("span", "filesName", file.name));
      card.title = details;
      card.dataset.artifactPath = file.path;
      card.classList.toggle("selected", isSelected(item));
      card.addEventListener("click", () => onOpen(item, card));
      return card;
    }
    // The row is one button. The jump is a second one on top of it, because a button cannot hold another.
    const open = el("button", "filesRow", shape(kind, `filesKind filesKind--${kind}`), el("span", "filesName", file.name), el("span", "filesFolder", folderOf(file)),
      el("span", "filesMeta", kind === "file" || kind === "markdown" ? fileExtension(file.name) || "file" : kind === "html" ? "page" : kind));
    open.title = details;
    open.dataset.artifactPath = file.path;
    open.addEventListener("click", () => onOpen(item, open));
    const row = el("div", "filesRowGroup", open);
    row.classList.toggle("selected", isSelected(item));
    if (item.origin) {
      const { origin } = item;
      const jump = el("button", "filesRowJump", shape("message"));
      jump.title = "Show in conversation";
      jump.setAttribute("aria-label", `Show ${file.name} in conversation`);
      jump.addEventListener("click", () => onOrigin(origin));
      row.append(jump);
    }
    return row;
  }
  function files(items: ArtifactFile[], sessionId: string, ask?: string) {
    return el("div", thumbnails ? "filesCards" : "filesRows", ...items.map((file) => fileElement(file, sessionId, ask)));
  }

  function heading(text: string, meta: string, origin?: FileOrigin) {
    const title = el("span", "filesGroupTitle", text);
    if (!origin) return el("div", "filesGroupHeading", title, el("span", "filesMeta", meta));
    const button = el("button", "filesGroupHeading", title, el("span", "filesMeta", meta));
    button.title = `Show in conversation\n“${text}”`;
    button.setAttribute("aria-label", `Show in conversation: ${text}`);
    button.addEventListener("click", () => onOrigin(origin));
    return button;
  }

  function renderSession(data: SessionArtifacts) {
    const groups = data.turns.flatMap((turn) => {
      const linked = turn.linked.filter(matches);
      const working = turn.working.filter(matches);
      if (!linked.length && !working.length) return [];
      const key = turn.askEntryId || "start";
      const first = [...linked, ...working][0]!;
      const ask = turn.ask || "Before the first request";
      const group = el("section", "filesGroup", heading(ask, shortAge(first.at || turn.at), { sessionId: data.sessionId, entryId: turn.askEntryId || first.entryId!, ask }));
      if (linked.length) group.append(files(linked, data.sessionId, turn.ask));
      if (working.length) {
        // A search looks everywhere, so what it finds is not hidden behind the count.
        const open = Boolean(query) || openTurns.has(key) || working.some((file) => isSelected(viewerFile(file, data.sessionId)));
        if (!query) {
          const toggle = el("button", "filesMore", shape("chevron", open ? "open" : ""), `${working.length} working file${working.length === 1 ? "" : "s"}`);
          toggle.title = "Files the agent used on the way and did not link in a reply";
          toggle.setAttribute("aria-expanded", String(open));
          toggle.addEventListener("click", () => {
            if (open) openTurns.delete(key); else openTurns.add(key);
            render();
            container.querySelector<HTMLElement>(`[data-turn="${CSS.escape(key)}"] .filesMore`)?.focus();
          });
          group.append(toggle);
        }
        if (open) group.append(files(working, data.sessionId, turn.ask));
      }
      group.dataset.turn = key;
      return [group];
    });
    const hint = query || thumbnails ? "" : swipeHint();
    if (groups.length) return hint ? [...groups, el("div", "filesNote filesHint", hint)] : groups;
    return [query ? listState("empty", "No file with this name", "All sessions here also looks through the other sessions in this folder.") : listState("empty", "No artifacts yet", "Images, pages, reports and videos this session makes appear here.")];
  }

  function renderFolder(data: FolderArtifacts) {
    const groups: HTMLElement[] = data.sessions.map((item) => el("section", "filesGroup",
      heading(item.title, item.sessionId === getSessionId() ? "this session" : shortAge(item.at), { sessionId: item.sessionId, entryId: item.linked[0]!.entryId!, ask: item.title }),
      files(item.linked, item.sessionId)));
    if (data.unlinked.length) groups.push(el("section", "filesGroup", heading("Not linked from any session", String(data.unlinkedTotal)), files(data.unlinked, getSessionId()),
      data.unlinkedTotal > data.unlinked.length && el("div", "filesNote", `Showing the newest ${data.unlinked.length}. Search to find an older one.`)));
    return groups.length ? groups : [listState("empty", query ? "No file with this name" : "No artifacts in this folder yet")];
  }

  function render() {
    observer?.disconnect(); observer = undefined;
    shown = [];
    const data = scope === "session" ? session : folder;
    container.classList.toggle("filesList--cards", thumbnails);
    container.replaceChildren(...(failure[scope] ? [listState("error", "Couldn’t load artifacts", failure[scope])]
      : !data ? [listState("loading", scope === "session" ? "Loading artifacts…" : "Looking through this folder’s sessions…")]
        : scope === "session" ? renderSession(data as SessionArtifacts) : renderFolder(data as FolderArtifacts)));
  }

  async function loadFolder() {
    const load = ++folderLoads;
    try { const data = await api.folderArtifacts(query); if (load !== folderLoads) return; folder = data; failure.folder = undefined; }
    catch (error) { if (load !== folderLoads) return; failure.folder = error instanceof Error ? error.message : String(error); }
    if (scope === "folder") render();
    onLoad();
  }
  async function load() {
    const load = ++loads;
    if (scope === "folder") void loadFolder();
    try { const data = await api.artifacts(); if (load !== loads) return; session = data; failure.session = undefined; }
    catch (error) { if (load !== loads) return; failure.session = error instanceof Error ? error.message : String(error); }
    if (scope === "session") render();
    onLoad();
  }

  attachSwipe(container, {
    target: (event) => event.target instanceof Element && event.target.closest(".filesRowGroup")?.querySelector(".filesRowJump") ? event.target.closest<HTMLElement>(".filesRowGroup") : null,
    directions: () => [-1],
    onSwipe: (_direction, row) => { onSwiped(); row.querySelector<HTMLButtonElement>(".filesRowJump")?.click(); },
  });

  render();
  return {
    count: () => session?.turns.reduce((total, turn) => total + turn.linked.length, 0),
    folder: () => session?.cwd || "",
    load,
    setScope(next) {
      if (scope === next) return;
      scope = next;
      render();
      if (next === "folder") void loadFolder();
    },
    scope: () => scope,
    setThumbnails(on) { if (thumbnails !== on) { thumbnails = on; render(); } },
    setQuery(next) {
      if (query === next) return;
      query = next;
      if (scope === "session") { folder = undefined; render(); return; }
      // The folder can hold thousands of files, so the server searches it.
      window.clearTimeout(queryTimer);
      queryTimer = window.setTimeout(() => void loadFolder(), 180);
    },
    select(file) {
      selected = file;
      for (const element of container.querySelectorAll<HTMLElement>("[data-artifact-path]")) {
        const item = shown.find((candidate) => candidate.path === element.dataset.artifactPath);
        (element.closest(".filesRowGroup") || element).classList.toggle("selected", Boolean(item && isSelected(item)));
      }
    },
    find(file) {
      const match = (candidate: ArtifactFile) => file.path ? candidate.path === file.path : Boolean(file.url && sameUrl(file.url, candidate.url));
      for (const turn of session?.turns || []) for (const item of [...turn.linked, ...turn.working]) if (match(item)) return viewerFile(item, session!.sessionId, turn.ask);
      for (const group of folder?.sessions || []) for (const item of group.linked) if (match(item)) return viewerFile(item, group.sessionId);
      return undefined;
    },
    sequence: () => shown,
    reset() {
      loads += 1; folderLoads += 1;
      session = undefined; folder = undefined; failure = {}; selected = undefined; openTurns.clear();
      render();
    },
  };
}

