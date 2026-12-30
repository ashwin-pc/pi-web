import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { mapConcurrent } from "./concurrency.js";

const editableLimit = 5 * 1024 * 1024;
const listingLimit = 5_000;
const hiddenDirectories = new Set([".git", "node_modules", "dist", "build", "coverage", ".cache", ".next", "target", "vendor"]);

export class WorkspaceFileError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function normalizedRelativePath(value: unknown) {
  const path = String(value ?? "").replaceAll("\\", "/").replace(/^\.\//, "");
  if (isAbsolute(path) || path.split("/").some((part) => part === "..")) throw new WorkspaceFileError("Path must remain inside the workspace");
  return path === "." ? "" : path;
}

function isContained(root: string, target: string) {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

async function workspaceRoot(cwd: string) {
  return realpath(cwd);
}

export async function existingWorkspacePath(cwd: string, pathValue: unknown) {
  const root = await workspaceRoot(cwd);
  const path = normalizedRelativePath(pathValue);
  const lexical = resolve(root, path);
  if (!isContained(root, lexical)) throw new WorkspaceFileError("Path must remain inside the workspace");
  let target: string;
  try { target = await realpath(lexical); } catch { throw new WorkspaceFileError("File not found", 404); }
  if (!isContained(root, target)) throw new WorkspaceFileError("Symlink resolves outside the workspace", 403);
  return { root, path, target };
}

export type ReadablePath = { path: string; target: string; editable: boolean };

/**
 * A path that may be read. A relative path stays inside the workspace, as before.
 * An absolute path, or one from the home folder (`~`), may be anywhere on the
 * machine: whoever is signed in can already ask the agent to read it. Only files
 * whose real location is inside the workspace are `editable`.
 */
export async function readablePath(cwd: string, pathValue: unknown): Promise<ReadablePath> {
  const value = String(pathValue ?? "");
  if (value.includes("\0")) throw new WorkspaceFileError("Invalid path");
  const expanded = value === "~" || value.startsWith("~/") ? join(homedir(), value.slice(1)) : value;
  if (!isAbsolute(expanded)) return { ...await existingWorkspacePath(cwd, value), editable: true };
  const path = resolve(expanded);
  const root = await workspaceRoot(cwd);
  try {
    const target = await realpath(path);
    return { path, target, editable: isContained(root, target) };
  } catch (error) { throw fileError(error); }
}

/** Reports what the file system refused in words a user can act on. */
export function fileError(error: unknown): unknown {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return new WorkspaceFileError("File not found", 404);
  if (code === "EACCES" || code === "EPERM") return new WorkspaceFileError("You don’t have permission to open this", 403);
  return error;
}

/**
 * Up to one byte more than `limit`, so that the caller can tell when there is more.
 * Bounded, because the size of a file in /proc says nothing about what a read returns.
 * Only regular files, opened without waiting: a named pipe would hold one of the few
 * threads that all file access shares until somebody writes to it.
 */
export async function readAtMost(target: string, limit: number) {
  const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK).catch((error) => { throw fileError(error); });
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new WorkspaceFileError("Path is not a file");
    const { size } = info;
    const buffer = Buffer.allocUnsafe(Math.min(limit, Math.max(size, 64 * 1024)) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    return buffer.subarray(0, length);
  } finally { await handle.close(); }
}

function revision(data: Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

function looksBinary(data: Buffer) {
  const sample = data.subarray(0, Math.min(data.length, 8_192));
  return sample.includes(0);
}

function languageFor(path: string) {
  const name = basename(path).toLowerCase();
  if (["package.json", "tsconfig.json", "composer.json"].includes(name)) return "json";
  return ({
    ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript",
    ".ts": "typescript", ".tsx": "typescript", ".json": "json", ".html": "html", ".htm": "html",
    ".css": "css", ".scss": "css", ".md": "markdown", ".markdown": "markdown", ".py": "python",
    ".rs": "rust", ".java": "java", ".sql": "sql",
  } as Record<string, string>)[extname(name)] || "text";
}

export async function listWorkspaceDirectory(cwd: string, pathValue: unknown, showHidden = false, limit = listingLimit) {
  const { path, target } = await readablePath(cwd, pathValue);
  const info = await stat(target);
  if (!info.isDirectory()) throw new WorkspaceFileError("Path is not a directory");
  const entries = (await readdir(target, { withFileTypes: true }).catch((error) => { throw fileError(error); }))
    .filter((entry) => showHidden || !hiddenDirectories.has(entry.name))
    // In the order of the list, so that a folder that is cut off shows its beginning.
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  const root = isAbsolute(path) ? undefined : await workspaceRoot(cwd);
  const items = await mapConcurrent(entries.slice(0, limit), 64, async (entry) => {
    const fullPath = join(target, entry.name);
    const link = entry.isSymbolicLink();
    let kind: "file" | "directory" | "symlink" = link ? "symlink" : entry.isDirectory() ? "directory" : "file";
    let size: number | undefined;
    let modified: string | undefined;
    try {
      const resolved = link ? await realpath(fullPath) : fullPath;
      const itemInfo = await stat(resolved);
      if (link && (!root || isContained(root, resolved))) kind = itemInfo.isDirectory() ? "directory" : "symlink";
      size = itemInfo.isFile() ? itemInfo.size : undefined;
      modified = itemInfo.mtime.toISOString();
    } catch { /* Broken or inaccessible link remains visible. */ }
    return { name: entry.name, path: path ? join(path, entry.name) : entry.name, kind, ...(size === undefined ? {} : { size }), ...(modified ? { modified } : {}) };
  });
  items.sort((a, b) => (a.kind === "directory" ? 0 : 1) - (b.kind === "directory" ? 0 : 1) || a.name.localeCompare(b.name));
  return { ok: true as const, path, ...(root ? { root } : {}), entries: items, ...(entries.length > items.length ? { omitted: entries.length - items.length } : {}) };
}

const findSkipped = new Set([".git", "node_modules"]);
const findLimits = { matches: 200, directories: 20_000, milliseconds: 3_000 };

/** Files below a folder whose name contains the text, nearest folders first. Bounded, because the folder can be `/`. */
export async function findFiles(cwd: string, pathValue: unknown, queryValue: unknown, limits = findLimits) {
  const { path, target } = await readablePath(cwd, pathValue);
  const query = String(queryValue ?? "").trim().toLowerCase();
  const entries: Array<{ name: string; path: string; kind: "file" }> = [];
  const deadline = Date.now() + limits.milliseconds;
  let level = query ? [""] : [];
  let visited = 0;
  let complete = true;
  while (level.length && complete) {
    const next: string[] = [];
    await mapConcurrent(level, 32, async (directory) => {
      if (entries.length >= limits.matches || visited >= limits.directories || Date.now() > deadline) { complete = false; return; }
      visited += 1;
      for (const entry of await readdir(join(target, directory), { withFileTypes: true }).catch(() => [])) {
        const child = directory ? `${directory}/${entry.name}` : entry.name;
        if (entry.isDirectory()) { if (!findSkipped.has(entry.name)) next.push(child); }
        else if (entry.name.toLowerCase().includes(query)) entries.push({ name: entry.name, path: path ? join(path, child) : child, kind: "file" });
      }
    });
    level = next.sort();
  }
  return { ok: true as const, path, entries: entries.slice(0, limits.matches), complete: complete && entries.length <= limits.matches };
}

const imageTypes: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".bmp": "image/bmp",
};

export async function readWorkspaceImage(cwd: string, pathValue: unknown) {
  const { path, target } = await readablePath(cwd, pathValue);
  const extension = extname(path).toLowerCase();
  const mimeType = imageTypes[extension];
  if (!mimeType) throw new WorkspaceFileError("Path is not a supported image", 415);
  const info = await stat(target);
  if (!info.isFile()) throw new WorkspaceFileError("Path is not a file");
  if (info.size > 25 * 1024 * 1024) throw new WorkspaceFileError("Image is too large to preview", 413);
  const data = await readFile(target);
  const valid = extension === ".png" ? data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : extension === ".jpg" || extension === ".jpeg" ? data[0] === 0xff && data[1] === 0xd8
    : extension === ".gif" ? data.subarray(0, 3).toString("ascii") === "GIF"
    : extension === ".webp" ? data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP"
    : extension === ".bmp" ? data.subarray(0, 2).toString("ascii") === "BM"
    : extension === ".svg" ? /<svg[\s>]/i.test(data.subarray(0, 4096).toString("utf8"))
    : false;
  if (!valid) throw new WorkspaceFileError("File has an image extension but does not contain valid image data", 415);
  return { path, mimeType, data };
}

export async function readWorkspaceFile(cwd: string, pathValue: unknown) {
  const { path, target, editable } = await readablePath(cwd, pathValue);
  const info = await stat(target);
  if (!info.isFile()) throw new WorkspaceFileError("Path is not a file");
  const data = info.size > editableLimit ? undefined : await readAtMost(target, editableLimit);
  if (!data || data.length > editableLimit) throw new WorkspaceFileError(`File is too large to ${editable ? "edit" : "show"} (maximum ${editableLimit / 1024 / 1024} MB)`, 413);
  if (looksBinary(data)) throw new WorkspaceFileError(editable ? "Binary files cannot be edited" : "This is a binary file", 415);
  return { ok: true as const, path, content: data.toString("utf8"), size: data.length, revision: revision(data), language: languageFor(path), readOnly: !editable };
}

export async function writeWorkspaceFile(cwd: string, pathValue: unknown, contentValue: unknown, expectedRevision: unknown) {
  const { path, target, editable } = await readablePath(cwd, pathValue);
  if (!editable) throw new WorkspaceFileError("Only files in the session’s folder can be edited", 403);
  const info = await lstat(target);
  if (!info.isFile()) throw new WorkspaceFileError("Path is not a regular file");
  const current = await readFile(target);
  if (typeof expectedRevision !== "string" || revision(current) !== expectedRevision) throw new WorkspaceFileError("File changed on disk", 409);
  if (typeof contentValue !== "string") throw new WorkspaceFileError("content must be a string");
  const data = Buffer.from(contentValue, "utf8");
  if (data.length > editableLimit) throw new WorkspaceFileError("File is too large", 413);
  const temporary = join(dirname(target), `.${basename(target)}.pi-web-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, data, { mode: info.mode });
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  return { ok: true as const, path, size: data.length, revision: revision(data) };
}
