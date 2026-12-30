import type { ComposerContextAttachment } from "../app/types.js";
import { fetchGitCommit, fetchGitLog, fetchGitRepos, fetchGitStatus, syncGit } from "./api.js";
import { renderGraphView } from "./graphView.js";
import { renderStatusView } from "./statusView.js";
import type { GitCommit, GitCommitFile, GitFileStatus, GitPrimaryView, GitRepo, GitStatusResponse } from "./types.js";

type GitExtensionTab = { key: string; title: string; label: string };
type GitExtensionTabView = { key: string; loading: boolean; html?: string; error?: string };
export type ChangedFile = { file: GitFileStatus; root: string };

export type ChangesView = {
  setActive(active: boolean): void;
  refresh(): Promise<void>;
  setQuery(query: string): void;
  /** Read the details of a commit that is on screen again, and show the history beside it. */
  reopenCommit(commit: GitCommit, repo?: string): void;
  /** Changed files of all repositories, once known. */
  count(): number | undefined;
  select(file: ChangedFile | undefined): void;
  sequence(): ChangedFile[];
  reset(): void;
  setExtensionTabs(tabs: unknown): void;
  updateExtensionTab(key: string): void;
};

/**
 * Uncommitted changes and history of the repositories in the session's folder,
 * and the tabs that extensions add to them. It draws only the list. The Files
 * panel shows a file or a commit in the same viewer as every other file.
 */
export function initChangesView(options: {
  panel: HTMLElement;
  apiHeaders: () => HeadersInit;
  getSessionId: () => string;
  /** `automatic`: nobody chose this file; it is only the first one. */
  onOpenFile: (change: ChangedFile, automatic: boolean) => void;
  onOpenCommit: (details: { commit: GitCommit; repo?: string; files?: GitCommitFile[]; diff?: string; loading?: boolean }, isUpdate: boolean) => void;
  onUpdate: () => void;
  onExtensionView: (open: boolean) => void;
  onComposerContext: (context: ComposerContextAttachment) => void;
}): ChangesView {
  const { panel, apiHeaders, getSessionId, onOpenFile, onOpenCommit, onUpdate, onExtensionView, onComposerContext } = options;
  const primary = panel.querySelector<HTMLElement>("#gitPrimaryPane")!;
  const statusTab = panel.querySelector<HTMLButtonElement>("#gitStatusTab")!;
  const graphTab = panel.querySelector<HTMLButtonElement>("#gitGraphTab")!;
  const tabsContainer = statusTab.parentElement!;

  let active = false;
  let view: GitPrimaryView = "status";
  let loading = false;
  let error = "";
  let query = "";
  let repos: GitRepo[] = [];
  let repoCwd = "";
  let statuses: Record<string, GitStatusResponse | undefined> = {};
  let loaded = false;
  let selected: ChangedFile | undefined;
  let historyRepo: GitRepo | undefined;
  let commits: GitCommit[] | undefined;
  let selectedCommit: GitCommit | undefined;
  let syncingRepo: string | undefined;
  let refreshes = 0;
  let commitLoads = 0;
  let extensionTabs: GitExtensionTab[] = [];
  let extensionTabView: GitExtensionTabView | undefined;
  let extensionRequestGeneration = 0;
  const collapsed = new Set<string>();

  const message = (value: unknown) => value instanceof Error ? value.message : String(value);
  const repoKey = () => repoCwd ? `pi-web.git.selectedRepo:${repoCwd}` : "pi-web.git.selectedRepo";
  function storedRepo() { try { return localStorage.getItem(repoKey()); } catch { return undefined; } }
  function extensionKey() { return view.startsWith("extension:") ? view.slice("extension:".length) : undefined; }
  const rootOf = (repo: GitRepo) => statuses[repo.path]?.root || repo.root;
  const matches = (file: GitFileStatus) => !query || file.path.toLowerCase().includes(query.toLowerCase());
  function filteredStatuses() {
    if (!query) return statuses;
    return Object.fromEntries(Object.entries(statuses).map(([path, status]) => [path, status && { ...status, files: status.files.filter(matches) }]));
  }
  function sequence(): ChangedFile[] {
    return repos.flatMap((repo) => [...statuses[repo.path]?.files || []].filter(matches).sort((a, b) => a.path.localeCompare(b.path)).map((file) => ({ file, root: rootOf(repo) })));
  }
  const isSelected = (file: GitFileStatus, root: string) => selected?.file.path === file.path && selected.root === root;

  async function refresh() {
    const request = ++refreshes;
    loading = true; error = "";
    render();
    try {
      const list = await fetchGitRepos(apiHeaders(), getSessionId());
      if (request !== refreshes) return;
      repos = list.repos; repoCwd = list.cwd;
      historyRepo = repos.find((repo) => repo.path === (historyRepo?.path || storedRepo())) || repos.find((repo) => repo.isCurrent) || repos[0];
      const entries = await Promise.all(repos.map(async (repo) => [repo.path, await fetchGitStatus(apiHeaders(), repo.path, true, getSessionId())] as const));
      if (request !== refreshes) return;
      statuses = Object.fromEntries(entries);
      loaded = true;
      const files = sequence();
      const again = selected && files.find((item) => isSelected(item.file, item.root));
      selected = again || files[0];
      if (view === "graph") await loadHistory(); else commits = undefined;
      if (request !== refreshes) return;
      if (active && view === "status" && selected) onOpenFile(selected, true);
    } catch (caught) {
      if (request === refreshes) error = message(caught);
    } finally {
      if (request === refreshes) { loading = false; render(); onUpdate(); }
    }
  }

  async function loadHistory() {
    const repo = historyRepo;
    if (!repo) { commits = []; return; }
    try {
      const log = await fetchGitLog(apiHeaders(), repo.path, getSessionId());
      if (repo === historyRepo) commits = log.commits || [];
    } catch (caught) { if (repo === historyRepo) { commits = []; error = message(caught); } }
  }

  async function selectCommit(commit: GitCommit, again?: { repo?: string }) {
    const request = ++commitLoads;
    const repo = again ? again.repo : historyRepo?.path;
    selectedCommit = commit;
    render();
    onOpenCommit({ commit, repo, loading: true }, Boolean(again));
    try {
      const details = await fetchGitCommit(apiHeaders(), commit.hash, repo, getSessionId());
      if (request === commitLoads) onOpenCommit({ commit, repo, files: details.files, diff: details.diff }, true);
    } catch (caught) { if (request === commitLoads) onOpenCommit({ commit, repo, diff: message(caught) }, true); }
  }

  async function runRebase(repo: GitRepo) {
    syncingRepo = repo.path; error = "";
    render();
    try { await syncGit(apiHeaders(), repo.path, getSessionId()); await refresh(); }
    catch (caught) { error = message(caught); }
    finally { syncingRepo = undefined; render(); }
  }

  function setView(next: GitPrimaryView) {
    view = next;
    error = "";
    render();
    if (next === "graph" && !commits && loaded) void loadHistory().then(render);
  }

  function parsePayload(value: string | undefined) {
    if (!value) return undefined;
    try { return JSON.parse(value); } catch { return value; }
  }

  async function loadExtensionTab(key: string, event?: { action?: string; payload?: unknown }) {
    const generation = ++extensionRequestGeneration;
    view = `extension:${key}`;
    if (!event) extensionTabView = { key, loading: true };
    primary.setAttribute("aria-busy", "true");
    render();
    try {
      const repo = historyRepo;
      const res = await fetch("/api/web-contributions/invoke", {
        method: "POST",
        headers: apiHeaders(),
        body: JSON.stringify({
          sessionId: getSessionId(), slot: "git-tab", key,
          event: { ...event, context: repo && { path: repo.path, root: repo.root, branch: repo.branch } },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || res.statusText);
      if (generation !== extensionRequestGeneration || extensionKey() !== key) return;
      if (data.composerContext && typeof data.composerContext === "object") onComposerContext(data.composerContext as ComposerContextAttachment);
      if (typeof data.html === "string" && data.html) extensionTabView = { key, loading: false, html: data.html };
      else if (!data.composerContext) throw new Error("Git tab returned no content");
    } catch (caught) {
      if (generation === extensionRequestGeneration && extensionKey() === key) extensionTabView = { key, loading: false, error: message(caught) };
    } finally {
      if (generation === extensionRequestGeneration) { primary.removeAttribute("aria-busy"); render(); }
    }
  }

  function renderTabs() {
    statusTab.classList.toggle("active", view === "status");
    graphTab.classList.toggle("active", view === "graph");
    for (const tab of [statusTab, graphTab]) tab.setAttribute("aria-pressed", String(tab.classList.contains("active")));
    tabsContainer.querySelectorAll(".gitExtensionTab").forEach((button) => button.remove());
    for (const tab of extensionTabs) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `gitTab gitExtensionTab${extensionKey() === tab.key ? " active" : ""}`;
      button.setAttribute("aria-pressed", String(extensionKey() === tab.key));
      button.title = tab.title;
      button.textContent = tab.label;
      button.addEventListener("click", () => void loadExtensionTab(tab.key));
      tabsContainer.append(button);
    }
  }

  function renderRepoPicker() {
    const select = document.createElement("select");
    select.className = "gitRepoSelect";
    select.setAttribute("aria-label", "Repository");
    for (const repo of repos) {
      const option = document.createElement("option");
      option.value = repo.path;
      option.textContent = `${repo.path === "." ? repo.root.split("/").filter(Boolean).at(-1) || "." : repo.path} · ${repo.branch || "detached"}`;
      option.selected = repo === historyRepo;
      select.append(option);
    }
    select.addEventListener("change", () => {
      historyRepo = repos.find((repo) => repo.path === select.value);
      if (historyRepo) try { localStorage.setItem(repoKey(), historyRepo.path); } catch { /* Storage is optional. */ }
      commits = undefined; selectedCommit = undefined;
      render();
      void loadHistory().then(render);
    });
    return select;
  }

  function note(text: string, className = "gitEmpty") {
    const element = document.createElement("div");
    element.className = className;
    element.textContent = text;
    return element;
  }

  function render() {
    renderTabs();
    const key = extensionKey();
    primary.classList.toggle("gitExtensionContent", Boolean(key));
    onExtensionView(Boolean(key));
    if (key) {
      if (extensionTabView?.key !== key || extensionTabView.loading) primary.replaceChildren(note("Loading…"));
      else if (extensionTabView.error) primary.replaceChildren(note(extensionTabView.error, "gitExtensionError"));
      else primary.innerHTML = extensionTabView.html || "";
      return;
    }
    if (error) { primary.replaceChildren(note(error, "gitExtensionError")); return; }
    if (!loaded) { primary.replaceChildren(note(loading ? "Loading Git data…" : "")); return; }
    if (!repos.length) { primary.replaceChildren(note("No Git repositories found in the session’s folder or one level down.")); return; }
    if (view === "graph") {
      const list = document.createElement("div");
      if (!commits) list.append(note("Loading history…"));
      else renderGraphView({
        container: list, selectedHash: selectedCommit?.hash, onSelectCommit: (commit) => void selectCommit(commit),
        // A filtered graph has no lines to follow, so a search removes the parents.
        commits: query ? commits.filter((commit) => `${commit.subject} ${commit.shortHash} ${commit.author}`.toLowerCase().includes(query.toLowerCase())).map((commit) => ({ ...commit, parents: [] })) : commits,
      });
      primary.replaceChildren(...(repos.length > 1 ? [renderRepoPicker()] : []), list);
      return;
    }
    renderStatusView({
      container: primary, repos, statusesByRepo: filteredStatuses(), collapsed, syncingRepo,
      isSelected: (file, repo) => isSelected(file, rootOf(repo)),
      onSelectFile: (file, repo) => {
        selected = { file, root: rootOf(repo) };
        // History and the extension tabs follow the repository that is being looked at.
        if (historyRepo !== repo) { historyRepo = repo; commits = undefined; selectedCommit = undefined; }
        onOpenFile(selected, false);
        render();
      },
      onRebase: (repo) => void runRebase(repo),
    });
  }

  function invokeAction(event: Event) {
    const key = extensionKey();
    const target = key && event.target instanceof Element ? event.target.closest<HTMLElement>("[data-web-action], [data-web-git-tab-action]") : undefined;
    if (!key || !target || !primary.contains(target)) return;
    event.preventDefault();
    void loadExtensionTab(key, {
      action: target.dataset.webAction || target.dataset.webGitTabAction || "",
      payload: parsePayload(target.dataset.webPayload || target.dataset.webGitTabPayload),
    });
  }
  primary.addEventListener("click", invokeAction);
  primary.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") invokeAction(event); });
  statusTab.addEventListener("click", () => setView("status"));
  graphTab.addEventListener("click", () => setView("graph"));

  return {
    setActive(next) {
      if (active === next) return;
      active = next;
      if (next) void refresh();
    },
    refresh: () => extensionKey() ? loadExtensionTab(extensionKey()!) : refresh(),
    setQuery(next) { if (query !== next) { query = next; render(); } },
    reopenCommit(commit, repo) { if (view !== "graph") setView("graph"); void selectCommit(commit, { repo }); },
    count: () => loaded ? repos.reduce((total, repo) => total + (statuses[repo.path]?.files.length || 0), 0) : undefined,
    select(change) { if (change && !isSelected(change.file, change.root)) { selected = change; render(); } },
    sequence,
    reset() {
      refreshes += 1; commitLoads += 1; extensionRequestGeneration += 1;
      repos = []; statuses = {}; commits = undefined; selected = undefined; selectedCommit = undefined; historyRepo = undefined;
      loaded = false; loading = false; error = "";
      collapsed.clear();
      if (extensionKey()) { view = "status"; extensionTabView = undefined; }
      render();
      if (active) void refresh();
    },
    setExtensionTabs(tabs) {
      extensionTabs = !Array.isArray(tabs) ? [] : tabs.flatMap((raw: { key?: unknown; title?: unknown; label?: unknown }): GitExtensionTab[] => {
        if (typeof raw?.key !== "string" || !raw.key) return [];
        const title = typeof raw.title === "string" && raw.title.trim() || raw.key;
        return [{ key: raw.key, title, label: typeof raw.label === "string" && raw.label.trim() || title }];
      });
      if (extensionKey() && !extensionTabs.some((tab) => tab.key === extensionKey())) { extensionTabView = undefined; view = "status"; render(); }
      else renderTabs();
    },
    updateExtensionTab(key) { if (active && extensionKey() === key) void loadExtensionTab(key); },
  };
}
