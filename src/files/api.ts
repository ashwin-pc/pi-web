import type { GitFileStatus } from "../git/types.js";

export type ArtifactFile = { name: string; path: string; url: string; size: number; modified: string; entryId?: string; at?: string };
export type ArtifactTurn = { askEntryId?: string; ask: string; at: string; linked: ArtifactFile[]; working: ArtifactFile[] };
export type SessionArtifacts = { sessionId: string; cwd: string; turns: ArtifactTurn[] };
export type FolderArtifacts = {
  sessions: Array<{ sessionId: string; title: string; at: string; linked: ArtifactFile[] }>;
  unlinked: ArtifactFile[];
  unlinkedTotal: number;
};
export type FileEntry = { name: string; path: string; kind: "file" | "directory" | "symlink"; size?: number; modified?: string };
export type DirectoryListing = { path: string; root?: string; entries: FileEntry[]; omitted?: number };
export type FoundFiles = { entries: FileEntry[]; complete: boolean };
export type GitMarks = {
  repo?: { root: string; branch: string; ahead: number; behind: number };
  files: GitFileStatus[];
  ignored: string[];
  repositories: Record<string, string>;
};

export class FilesRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function createFilesApi(headers: () => HeadersInit, getSessionId: () => string) {
  async function get<T>(route: string, params: Record<string, string>): Promise<T> {
    const sessionId = getSessionId();
    if (!sessionId) throw new Error("Session context is unavailable. Open a conversation to browse its files.");
    const response = await fetch(`/api/files/${route}?${new URLSearchParams({ sessionId, ...params })}`, { headers: headers() });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new FilesRequestError(data.error || response.statusText, response.status);
    return data as T;
  }
  return {
    artifacts: () => get<SessionArtifacts>("artifacts", {}),
    folderArtifacts: (q: string) => get<FolderArtifacts>("artifacts", { scope: "folder", ...(q ? { q } : {}) }),
    list: (path: string) => get<DirectoryListing>("tree", { path, hidden: "1" }),
    marks: (path: string) => get<GitMarks>("git", { path }),
    find: (path: string, q: string) => get<FoundFiles>("find", { path, q }),
  };
}
export type FilesApi = ReturnType<typeof createFilesApi>;
