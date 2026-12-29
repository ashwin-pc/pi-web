import type { IncomingMessage, ServerResponse } from "node:http";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { extname } from "node:path";
import { gitAnnotations } from "../shared/gitAnnotations.js";
import { fileError, findFiles, listWorkspaceDirectory, readablePath, readWorkspaceFile, readWorkspaceImage, WorkspaceFileError, writeWorkspaceFile } from "../shared/workspaceFiles.js";

type FilesRouteDependencies = {
  cwdForSession(sessionId: string | null): Promise<string>;
  artifacts: { artifacts(sessionId: string): Promise<unknown>; folderArtifacts(sessionId: string, query?: string): Promise<unknown> };
  readBody(req: IncomingMessage): Promise<unknown>;
  serveFile(req: IncomingMessage, res: ServerResponse, file: string, headers: Record<string, string>): void;
};

type FilesRequest = { req: IncomingMessage; res: ServerResponse; url: URL; path: string; sessionId: string | null; deps: FilesRouteDependencies };
/** Answers with JSON when it returns a value. A route that writes its own response returns nothing. */
type FilesRoute = (request: FilesRequest) => Promise<object | void>;

function send(res: ServerResponse, status: number, value: unknown) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  res.end(body);
}

/** What went wrong decides the status: the file system's refusals, this module's own, and those of a session. */
function sendError(res: ServerResponse, error: unknown) {
  const cause = fileError(error);
  const status = Number((cause as { status?: unknown } | undefined)?.status);
  send(res, status >= 400 && status < 600 ? status : 500, { ok: false, error: cause instanceof Error ? cause.message : String(cause) });
}

/**
 * For every file that is sent as it is. It can come from anywhere on the machine, and
 * pages and SVGs can hold scripts. Opened in a tab, those would run with pi-web's origin
 * and the user's session, so the browser is told to give the file no origin at all, to
 * trust the type it is sent with, and not to let another site embed it.
 */
function fileHeaders(sandbox: "sandbox" | "sandbox allow-scripts" | undefined): Record<string, string> {
  return {
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    ...(sandbox ? { "content-security-policy": sandbox } : {}),
  };
}

const routes: Record<string, FilesRoute> = {
  "GET /api/files/tree": async ({ url, path, sessionId, deps }) => listWorkspaceDirectory(await deps.cwdForSession(sessionId), path, url.searchParams.get("hidden") === "1"),

  "GET /api/files/git": async ({ path, sessionId, deps }) => {
    const cwd = await deps.cwdForSession(sessionId);
    const { target } = await readablePath(cwd, path);
    return gitAnnotations(target, await listWorkspaceDirectory(cwd, path, true));
  },

  "GET /api/files/find": async ({ url, path, sessionId, deps }) => findFiles(await deps.cwdForSession(sessionId), path, url.searchParams.get("q")),

  "GET /api/files/artifacts": async ({ url, sessionId, deps }) => await (url.searchParams.get("scope") === "folder"
    ? deps.artifacts.folderArtifacts(sessionId || "", url.searchParams.get("q") || "")
    : deps.artifacts.artifacts(sessionId || "")) as object,

  "GET /api/files/raw": async ({ req, res, path: requested, sessionId, deps }) => {
    const { path, target } = await readablePath(await deps.cwdForSession(sessionId), requested);
    if (!(await stat(target)).isFile()) throw new WorkspaceFileError("Path is not a file");
    await access(target, constants.R_OK);
    // A page may run its own scripts, without an origin. The browser's PDF viewer does not
    // start inside a sandbox; a PDF runs no page script.
    deps.serveFile(req, res, target, fileHeaders(extname(path).toLowerCase() === ".pdf" ? undefined : "sandbox allow-scripts"));
  },

  "GET /api/files/read": async ({ path, sessionId, deps }) => readWorkspaceFile(await deps.cwdForSession(sessionId), path),

  "GET /api/files/image": async ({ res, path, sessionId, deps }) => {
    const image = await readWorkspaceImage(await deps.cwdForSession(sessionId), path);
    res.writeHead(200, { "content-type": image.mimeType, "content-length": image.data.length, "cache-control": "no-store", ...fileHeaders("sandbox") });
    res.end(image.data);
  },

  "PUT /api/files/write": async ({ req, deps }) => {
    const body = await deps.readBody(req) as { sessionId?: unknown; path?: unknown; content?: unknown; expectedRevision?: unknown };
    return writeWorkspaceFile(await deps.cwdForSession(typeof body.sessionId === "string" ? body.sessionId : null), body.path, body.content, body.expectedRevision);
  },
};

/** The routes of the Files panel. Returns false for any other request. */
export async function handleFilesRoute(req: IncomingMessage, res: ServerResponse, url: URL, deps: FilesRouteDependencies): Promise<boolean> {
  const route = url.pathname.startsWith("/api/files/") ? routes[`${req.method} ${url.pathname}`] : undefined;
  if (!route) return false;
  try {
    const answer = await route({ req, res, url, deps, path: url.searchParams.get("path") || "", sessionId: url.searchParams.get("sessionId") });
    if (answer) send(res, 200, answer);
  } catch (error) { sendError(res, error); }
  return true;
}
