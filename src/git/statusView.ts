import { createElement, GitPullRequestArrow } from "lucide";
import type { GitFileStatus, GitRepo, GitStatusResponse } from "./types.js";

function statusCode(file: GitFileStatus) {
  if (file.label === "untracked") return "U";
  if (file.label === "modified") return "M";
  if (file.label === "added") return "A";
  if (file.label === "deleted") return "D";
  if (file.label === "renamed") return "R";
  if (file.label === "conflicted") return "!";
  return `${file.indexStatus || " "}${file.worktreeStatus || " "}`.trim() || file.label[0].toUpperCase();
}

function baseName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}

function repoDisplayName(repo: GitRepo) {
  return baseName(repo.root || repo.path) || "Repository";
}

function span(className: string, text: string) {
  const element = document.createElement("span");
  element.className = className;
  element.textContent = text;
  return element;
}

function repoCounts(repo: GitRepo, status?: GitStatusResponse) {
  return {
    branch: status?.branch || repo.branch || "detached",
    upstream: status?.upstream || repo.upstream,
    ahead: status?.ahead ?? repo.ahead,
    behind: status?.behind ?? repo.behind,
    dirtyCount: status?.files.length ?? repo.dirtyCount,
  };
}

function createRebaseButton(repo: GitRepo, status: GitStatusResponse | undefined, syncingRepo: string | undefined, onRebase: (repo: GitRepo) => void) {
  const counts = repoCounts(repo, status);
  if (!counts.upstream || !counts.behind) return undefined;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "gitRebaseButton";
  button.title = "Fetch and rebase onto upstream";
  button.setAttribute("aria-label", `Fetch and rebase ${repoDisplayName(repo)} onto upstream`);
  button.disabled = syncingRepo === repo.path;
  button.append(createElement(GitPullRequestArrow, { "aria-hidden": "true" }));
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onRebase(repo);
  });
  return button;
}

function createFileRow(file: GitFileStatus, repo: GitRepo, selected: boolean, onSelectFile: (file: GitFileStatus, repo: GitRepo) => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `filesRow gitFileItem${selected ? " selected" : ""}`;
  button.title = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
  const folder = file.path.split("/").slice(0, -1).join("/");
  button.append(span(`gitFilePath gitName gitName--${file.label}`, baseName(file.path)), span("gitFileFolder", file.oldPath ? `from ${file.oldPath}` : folder));
  if (file.additions !== undefined) button.append(span("gitAdditions", `+${file.additions}`), span("gitDeletions", `−${file.deletions || 0}`));
  button.append(span(`gitStatusBadge ${file.label}`, statusCode(file)));
  button.addEventListener("click", () => onSelectFile(file, repo));
  return button;
}

function createRepository(options: {
  repo: GitRepo;
  status?: GitStatusResponse;
  isSelected: (file: GitFileStatus, repo: GitRepo) => boolean;
  collapsed: Set<string>;
  syncingRepo?: string;
  onSelectFile: (file: GitFileStatus, repo: GitRepo) => void;
  onRebase: (repo: GitRepo) => void;
}) {
  const { repo, status, isSelected, collapsed, syncingRepo, onSelectFile, onRebase } = options;
  const files = [...status?.files || []].sort((a, b) => a.path.localeCompare(b.path));
  const counts = repoCounts(repo, status);
  const details = document.createElement("details");
  details.className = "gitRepoChangesAccordion";
  details.open = files.length > 0 && !collapsed.has(repo.path);
  details.addEventListener("toggle", () => { if (details.open) collapsed.delete(repo.path); else if (files.length) collapsed.add(repo.path); });

  const summary = document.createElement("summary");
  const name = span("gitRepoName", repoDisplayName(repo));
  name.title = repo.root || repo.path;
  summary.append(span("gitRepoDisclosure", "›"), name);
  const branch = span("gitRepoBranch", counts.branch);
  if (counts.upstream) branch.title = `Tracks ${counts.upstream}`;
  summary.append(branch);
  if (counts.ahead) summary.append(span("gitRepoMetaItem", `↑${counts.ahead}`));
  if (counts.behind) summary.append(span("gitRepoMetaItem", `↓${counts.behind}`));
  summary.append(span("gitRepoCount", !status ? "Loading…" : counts.dirtyCount ? `${counts.dirtyCount} changed` : "clean"));
  const rebase = createRebaseButton(repo, status, syncingRepo, onRebase);
  if (rebase) summary.append(rebase);
  details.append(summary, ...files.map((file) => createFileRow(file, repo, isSelected(file, repo), onSelectFile)));
  return details;
}

export function renderStatusView(options: {
  container: HTMLElement;
  repos: GitRepo[];
  statusesByRepo: Record<string, GitStatusResponse | undefined>;
  isSelected: (file: GitFileStatus, repo: GitRepo) => boolean;
  collapsed: Set<string>;
  syncingRepo?: string;
  onSelectFile: (file: GitFileStatus, repo: GitRepo) => void;
  onRebase: (repo: GitRepo) => void;
}) {
  const { container, repos, statusesByRepo, ...rest } = options;
  container.replaceChildren(...repos.map((repo) => createRepository({ repo, status: statusesByRepo[repo.path], ...rest })));
}
