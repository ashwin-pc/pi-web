import { shape, el, listState } from "./dom.js";
import type { FileEntry, FilesApi, GitMarks } from "./api.js";
import type { GitFileStatus } from "../git/types.js";
import { baseName, fileKind, formatFileSize, isWithin, joinPath, parentPath, relativePath } from "./fileKinds.js";
import { attachSwipe } from "./swipe.js";
import type { FileChange, ViewerFile } from "./viewer.js";

type Folder = { entries?: FileEntry[]; omitted?: number; error?: string; loading?: boolean; all?: boolean };
type Repository = { root: string; branch: string; ahead: number; behind: number; changes: Map<string, GitFileStatus>; changedFolders: Set<string>; newFolders: string[] };

const rowLimit = 1_000;
export const changeLetters: Record<string, string> = { modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U", conflicted: "!", staged: "M" };

export type BrowseView = {
  folder(): string;
  sessionFolder(): string;
  /** Show a folder. "" is the session's folder. */
  open(path: string): Promise<void>;
  refresh(): Promise<void>;
  setColumns(on: boolean): void;
  setQuery(query: string): void;
  select(path: string | undefined): void;
  /** The list is on screen again. A browser forgets the scroll position of what it hides. */
  reveal(): void;
  /** Uncommitted changes in the session's folder: undefined until known. */
  hasChanges(): boolean | undefined;
  changeOf(path: string): FileChange | undefined;
  sequence(): ViewerFile[];
  reset(): void;
};

/** Files of the whole machine, as a tree below one folder or as one column per folder, with what git says about them. */
export function createBrowseView(options: {
  container: HTMLElement;
  api: FilesApi;
  onOpen: (file: ViewerFile, opener: HTMLElement) => void;
  /** The folder changed, or more is known about it. */
  onUpdate: () => void;
}): BrowseView {
  const { container, api, onOpen, onUpdate } = options;
  const folders = new Map<string, Folder>();
  const repositories = new Map<string, Repository>();
  const branches = new Map<string, string>();
  const ignored = new Set<string>();
  const expanded = new Set<string>();
  let current = "";
  let sessionFolder = "";
  let columns = false;
  let selected: string | undefined;
  let query = "";
  let found: { entries: FileEntry[]; complete: boolean } | undefined;
  let findError = "";
  let findTimer: number | undefined;
  let finds = 0;
  let generation = 0;
  let shown: ViewerFile[] = [];
  const columnTops = new Map<string, number>();
  let columnsLeft = 0;
  /** The folder whose column was brought into view. After that, the reader decides what is in view. */
  let revealed: string | undefined;

  function repositoryOf(path: string) {
    let best: Repository | undefined;
    for (const repository of repositories.values()) if (isWithin(repository.root, path) && (!best || repository.root.length > best.root.length)) best = repository;
    return best;
  }
  function statusOf(path: string): GitFileStatus | undefined {
    const repository = repositoryOf(path);
    if (!repository) return undefined;
    const relative = relativePath(repository.root, path);
    const change = repository.changes.get(relative);
    if (change) return change;
    // Git reports an untracked folder once, for everything in it.
    return repository.newFolders.some((folder) => isWithin(folder, relative))
      ? { path: relative, indexStatus: "?", worktreeStatus: "?", label: "untracked", staged: false } : undefined;
  }
  function folderChanged(path: string) {
    const repository = repositoryOf(path);
    if (!repository) return false;
    const relative = relativePath(repository.root, path);
    return relative === "." ? repository.changes.size > 0 || repository.newFolders.length > 0 : repository.changedFolders.has(relative) || repository.newFolders.some((folder) => isWithin(folder, relative));
  }
  function isIgnored(path: string) {
    for (let step = path; step.length > 1; step = parentPath(step)) {
      if (ignored.has(step)) return true;
      if (branches.has(step) || !step.includes("/")) return false;
    }
    return false;
  }

  function addMarks(folder: string, marks: GitMarks) {
    for (const entry of folders.get(folder)?.entries || []) { ignored.delete(entry.path); branches.delete(entry.path); }
    for (const name of marks.ignored) ignored.add(joinPath(folder, name));
    for (const [name, branch] of Object.entries(marks.repositories)) branches.set(joinPath(folder, name), branch);
    if (!marks.repo) return;
    const changes = new Map<string, GitFileStatus>();
    const changedFolders = new Set<string>();
    const newFolders: string[] = [];
    for (const file of marks.files) {
      const isFolder = file.path.endsWith("/");
      const path = isFolder ? file.path.slice(0, -1) : file.path;
      if (isFolder) newFolders.push(path); else changes.set(path, file);
      for (let parent = parentPath(path); parent; parent = parentPath(parent)) changedFolders.add(parent);
    }
    repositories.set(marks.repo.root, { ...marks.repo, changes, changedFolders, newFolders });
  }

  async function load(path: string, force = false) {
    const known = folders.get(path);
    if (known?.loading || known?.entries && !force) return;
    const started = generation;
    if (known) known.loading = true; else folders.set(path, { loading: true });
    render();
    try {
      const listing = await api.list(path);
      if (started !== generation) return;
      const absolute = listing.path.startsWith("/") ? listing.path : listing.root ? listing.path ? joinPath(listing.root, listing.path) : listing.root : path;
      const entries = listing.entries.filter((entry) => entry.name !== ".git").map((entry) => ({ ...entry, path: entry.path.startsWith("/") || !listing.root ? entry.path : joinPath(listing.root, entry.path) }));
      if (absolute !== path) {
        folders.delete(path);
        if (current === path) { current = absolute; revealed = undefined; }
      }
      if (!path) sessionFolder = absolute;
      folders.set(absolute, { entries, omitted: listing.omitted, all: known?.all });
      render(); onUpdate();
      // Git can be slow in a large repository, so the names never wait for it.
      const marks = await api.marks(absolute).catch(() => undefined);
      if (started !== generation || !marks) return;
      addMarks(absolute, marks);
      render(); onUpdate();
    } catch (error) {
      if (started !== generation) return;
      folders.set(path, { error: error instanceof Error ? error.message : String(error) });
      render(); onUpdate();
    }
  }

  function ancestors(path: string) {
    if (!path.startsWith("/")) return [path];
    const list = ["/"];
    let step = "";
    for (const part of path.split("/").filter(Boolean)) list.push(step += `/${part}`);
    return list;
  }

  function viewerFile(entry: FileEntry): ViewerFile { return { name: entry.name, path: entry.path, change: changeOf(entry.path) }; }
  function changeOf(path: string): FileChange | undefined {
    const file = statusOf(path);
    const root = file && repositoryOf(path)?.root;
    return file && root ? { root, file } : undefined;
  }

  function row(entry: FileEntry, depth: number, inColumn: boolean) {
    const isFolder = entry.kind === "directory";
    const open = isFolder && !inColumn && expanded.has(entry.path);
    const change = isFolder ? undefined : statusOf(entry.path);
    const button = el("button", `filesRow fileTreeFile${isFolder ? " fileTreeDirectory" : ""}`,
      !inColumn && shape("chevron", `filesChevron${open ? " open" : ""}${isFolder ? "" : " none"}`),
      shape(isFolder ? "folder" : fileKind(entry.name), "filesKind"),
      el("span", `filesName${change ? ` gitName gitName--${change.label}` : ""}`, entry.name));
    const branch = branches.get(entry.path);
    if (branch !== undefined) button.append(el("span", "filesBranch", shape("branch"), el("span", "", branch || "repository")));
    if (isFolder && folderChanged(entry.path)) { const dot = el("span", "filesChanged"); dot.title = "Has uncommitted changes"; button.append(dot); }
    if (change) { const letter = el("span", `gitLetter gitLetter--${change.label}`, changeLetters[change.label] || "M"); letter.title = change.label; button.append(letter); }
    if (isFolder && inColumn) button.append(shape("chevron", "filesColumnArrow"));
    button.title = entry.path;
    button.dataset.path = entry.path;
    button.style.setProperty("--depth", String(depth));
    button.classList.toggle("ignored", isIgnored(entry.path));
    if (isFolder && !inColumn) button.setAttribute("aria-expanded", String(open));
    const inPath = inColumn && isFolder && entry.path !== "/" && isWithin(entry.path, current);
    button.classList.toggle("selected", inPath || !isFolder && entry.path === selected);
    if (!isFolder) {
      if (entry.size !== undefined) button.title += `\n${formatFileSize(entry.size)}`;
      const file = viewerFile(entry);
      shown.push(file);
      button.addEventListener("click", () => onOpen(file, button));
    } else if (inColumn) button.addEventListener("click", () => void openFolder(entry.path));
    else button.addEventListener("click", () => {
      if (expanded.has(entry.path)) expanded.delete(entry.path);
      else { expanded.add(entry.path); void load(entry.path); }
      render();
    });
    return button;
  }

  function rows(path: string, depth: number, inColumn: boolean): HTMLElement[] {
    const folder = folders.get(path);
    const nested = (state: HTMLElement) => { state.style.setProperty("--depth", String(depth)); if (depth) state.classList.add("filesState--nested"); return state; };
    if (folder?.error) return [nested(listState("error", depth ? folder.error : "Couldn’t open this folder", depth ? "" : folder.error))];
    if (!folder?.entries) return [nested(listState("loading", "Loading…"))];
    if (!folder.entries.length) return [nested(listState("empty", "Empty folder"))];
    const entries = folder.all ? folder.entries : folder.entries.slice(0, rowLimit);
    const list = entries.flatMap((entry) => [row(entry, depth, inColumn), ...(entry.kind === "directory" && !inColumn && expanded.has(entry.path) ? rows(entry.path, depth + 1, false) : [])]);
    if (entries.length < folder.entries.length) {
      const more = el("button", "filesMore", `Show ${folder.entries.length - entries.length} more`);
      more.addEventListener("click", () => { folder.all = true; render(); });
      list.push(more);
    } else if (folder.omitted) list.push(el("div", "filesNote", `${folder.omitted} more are not shown. Search to find one.`));
    return list;
  }

  function render() {
    const active = document.activeElement instanceof HTMLElement && container.contains(document.activeElement) ? document.activeElement.dataset.path : undefined;
    shown = [];
    container.classList.toggle("filesList--columns", columns && !query);
    if (query) {
      if (findError) container.replaceChildren(listState("error", "Couldn’t search", findError));
      else if (!found) container.replaceChildren(listState("loading", "Searching…"));
      else container.replaceChildren(...found.entries.map((entry) => {
        const button = row(entry, 0, true);
        button.append(el("span", "filesMeta filesWhere", relativePath(current, parentPath(entry.path))));
        return button;
      }), !found.entries.length ? listState("empty", "No file with this name", `Below ${baseName(current)}`) : !found.complete ? el("div", "filesNote", "There are more. Type more of the name, or open a smaller folder.") : "");
    } else if (columns) {
      const path = ancestors(current);
      container.replaceChildren(...path.map((folder) => {
        const column = el("div", "filesColumn", ...rows(folder, 0, true));
        column.dataset.folder = folder;
        return column;
      }));
      placeColumns();
    } else container.replaceChildren(...rows(current, 0, false));
    if (active) focusPath(active);
  }
  /** Puts every column back where it was, and shows the last one when the folder is new. */
  function placeColumns() {
    if (!columns || query || !container.clientWidth) return;
    for (const column of container.querySelectorAll<HTMLElement>(".filesColumn")) {
      const top = columnTops.get(column.dataset.folder!);
      if (top !== undefined) column.scrollTop = top;
      else {
        const open = column.querySelector<HTMLElement>(".selected");
        if (open) column.scrollTop = open.offsetTop - column.clientHeight / 2;
      }
    }
    if (revealed === current) container.scrollLeft = columnsLeft;
    else { container.scrollLeft = container.scrollWidth; columnsLeft = container.scrollLeft; revealed = current; }
  }
  container.addEventListener("scroll", (event) => {
    if (!container.clientWidth) return;
    if (event.target === container) columnsLeft = container.scrollLeft;
    else if (event.target instanceof HTMLElement && event.target.dataset.folder) columnTops.set(event.target.dataset.folder, event.target.scrollTop);
  }, { capture: true, passive: true });
  function focusPath(path: string) {
    [...container.querySelectorAll<HTMLElement>("[data-path]")].find((item) => item.dataset.path === path)?.focus({ preventScroll: true });
  }

  async function openFolder(path: string) {
    query = ""; found = undefined;
    const from = current;
    current = path;
    render(); onUpdate();
    await Promise.all([load(path), ...(columns ? ancestors(path).map((folder) => load(folder)) : [])]);
    // Going up keeps the place: the folder that was open is the focused row.
    if (from && from !== current && isWithin(current, from) && container.contains(document.activeElement)) focusPath(from);
  }

  container.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLElement)) return;
    const item = event.target.closest<HTMLElement>("[data-path]");
    if (!item) return;
    const list = [...(item.closest(".filesColumn") || container).querySelectorAll<HTMLElement>("[data-path]")];
    const move = (target?: HTMLElement | null) => { if (target) { target.focus({ preventScroll: true }); target.scrollIntoView({ block: "nearest", inline: "nearest" }); } };
    const path = item.dataset.path!;
    const isFolder = item.classList.contains("fileTreeDirectory");
    if (event.key === "ArrowDown") move(list[list.indexOf(item) + 1]);
    else if (event.key === "ArrowUp") move(list[list.indexOf(item) - 1]);
    else if (event.key === "ArrowRight") {
      if (!isFolder) return;
      if (columns) void openFolder(path).then(() => move(container.querySelector<HTMLElement>(".filesColumn:last-child [data-path]")));
      else if (!expanded.has(path)) item.click(); else move(list[list.indexOf(item) + 1]);
    } else if (event.key === "ArrowLeft") {
      if (columns) { const parent = parentPath(path); if (parent !== "/" && parent !== path) void openFolder(parentPath(parent)).then(() => focusPath(parent)); }
      else if (isFolder && expanded.has(path)) item.click(); else focusPath(parentPath(path));
    } else return;
    event.preventDefault();
  });
  attachSwipe(container, {
    target: (event) => columns && !query && event.target instanceof Element ? event.target.closest<HTMLElement>(".filesColumn:last-child") : null,
    directions: () => current !== "/" && current.startsWith("/") ? [1] : [],
    onSwipe: () => void openFolder(parentPath(current)),
  });

  return {
    folder: () => current,
    sessionFolder: () => sessionFolder,
    open: openFolder,
    async refresh() {
      const visible = new Set([current, ...(columns ? ancestors(current) : [...expanded].filter((path) => isWithin(current, path)))]);
      for (const path of [...folders.keys()]) if (!visible.has(path)) folders.delete(path);
      await Promise.all([...visible].map((path) => load(path, true)));
    },
    setColumns(on) { if (columns === on) return; columns = on; revealed = undefined; render(); if (on) for (const folder of ancestors(current)) void load(folder); },
    setQuery(next) {
      if (query === next) return;
      query = next; found = undefined; findError = "";
      const request = ++finds;
      window.clearTimeout(findTimer);
      render();
      if (!query) return;
      findTimer = window.setTimeout(async () => {
        try { const result = await api.find(current, query); if (request === finds) found = result; }
        catch (error) { if (request === finds) findError = error instanceof Error ? error.message : String(error); }
        if (request === finds) render();
      }, 180);
    },
    select(path) { if (selected !== path) { selected = path; render(); } },
    reveal: placeColumns,
    hasChanges: () => repositories.size && sessionFolder ? folderChanged(sessionFolder) : undefined,
    changeOf,
    sequence: () => shown,
    reset() {
      generation += 1; finds += 1;
      for (const map of [folders, repositories, branches, ignored, expanded, columnTops]) map.clear();
      revealed = undefined;
      current = ""; sessionFolder = ""; selected = undefined; query = ""; found = undefined;
      container.replaceChildren();
    },
  };
}
