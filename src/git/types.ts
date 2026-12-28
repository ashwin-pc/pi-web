export type GitExtensionPrimaryView = `extension:${string}`;
export type GitPrimaryView = "status" | "graph" | GitExtensionPrimaryView;

export type GitFileLabel = "modified" | "added" | "deleted" | "renamed" | "untracked" | "staged" | "conflicted";

export type GitFileStatus = {
  path: string;
  oldPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  label: GitFileLabel;
  staged: boolean;
  /** Changed lines, when git counts them: not for a binary or an untracked file. */
  additions?: number;
  deletions?: number;
};

export type GitCommit = {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  date: string;
  refs: string[];
  subject: string;
};

export type GitRepo = {
  path: string;
  root: string;
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  dirtyCount: number;
  isCurrent: boolean;
};

export type GitReposResponse = { ok: true; cwd: string; depth: number; repos: GitRepo[] };

export type GitStatusResponse = {
  ok: true;
  isRepo: boolean;
  root?: string;
  branch?: string;
  upstream?: string;
  defaultRemoteBranch?: string;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
  diffStats: {
    staged: { files: number; additions: number; deletions: number };
    unstaged: { files: number; additions: number; deletions: number };
  };
};

export type GitLogResponse = { ok: true; isRepo: boolean; commits: GitCommit[] };
export type GitDiffResponse = { ok: true; path: string; staged: boolean; diff: string };
export type GitCommitFile = { path: string; status: string; additions?: number; deletions?: number };
export type GitCommitDetailsResponse = { ok: true; commit: GitCommit; files: GitCommitFile[]; diff: string };
export type GitSyncResponse = { ok: true; output: string; status: GitStatusResponse };
