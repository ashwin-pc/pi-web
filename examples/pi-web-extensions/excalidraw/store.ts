import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Storage model
 *
 *   .pi/web/artifacts/excalidraw/<name>.excalidraw   the diagram; only pi's tool writes it
 *   <state>/<sha(file path)>.png                     a cache: the last picture a browser drew,
 *                                                    for the tool's read with image:true
 *   <state>/prefs.json                               the viewer's theme choice
 *
 * The preview is read-only. Deleting the state directory loses nothing but
 * the cached picture and the theme choice.
 */

export const EXTENSION = ".excalidraw";
export const MAX_SCENE_BYTES = 20 * 1024 * 1024;
export const MAX_PNG_BYTES = 8 * 1024 * 1024;

export type Scene = {
  type?: string;
  version?: number;
  source?: string;
  elements: Record<string, any>[];
  appState?: Record<string, any>;
  files?: Record<string, any>;
  piWeb?: { title?: string; mermaid?: string };
};

export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export function stateDir() {
  const base = process.env.PI_WEB_EXCALIDRAW_STATE_DIR
    || join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "excalidraw-state");
  return resolve(base.startsWith("~/") ? join(homedir(), base.slice(2)) : base);
}

/**
 * Cache key for a diagram's picture. The same file can be spelled two ways:
 * core hands the preview a path that is not passed through realpath, while the
 * tool's path is. Canonicalize, so a symlinked workspace or file shares one key.
 */
async function pictureBase(source: string) {
  const canonical = await realpath(source).catch(() => resolve(source));
  return join(stateDir(), sha256(canonical).slice(0, 40));
}

async function atomicWrite(path: string, data: string | Buffer) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, data, { mode: 0o600 });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Artifact paths (same containment rules as the 3d-modeling example)

function safeRelativePath(input: string) {
  const rel = input.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!rel || rel.includes("\0") || isAbsolute(rel) || rel.split("/").some((part) => part === ".." || part === "." || !part))
    throw new Error(`Unsafe artifact path: ${input}`);
  return rel;
}

function contained(root: string, candidate: string, message: string) {
  const rel = relative(root, candidate);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) throw new Error(message);
}

async function artifactRoot(cwd: string) {
  const root = join(cwd, ".pi", "web", "artifacts");
  await mkdir(root, { recursive: true });
  return realpath(root);
}

export function urlFor(rel: string) {
  return `/api/artifacts/${rel.split("/").map(encodeURIComponent).join("/")}`;
}

/** Accepts "auth-flow", "excalidraw/auth-flow.excalidraw" or an /api/artifacts/... URL. */
export function relativeFromName(input: string) {
  let value = input.trim().split(/[?#]/, 1)[0];
  if (value.startsWith("/api/artifacts/")) value = decodeURIComponent(value.slice("/api/artifacts/".length));
  else if (value.startsWith("/api/session-artifacts/")) {
    const rest = value.slice("/api/session-artifacts/".length);
    value = decodeURIComponent(rest.slice(rest.indexOf("/") + 1));
  } else if (value.startsWith(".pi/web/artifacts/")) value = value.slice(".pi/web/artifacts/".length);
  if (!value.includes("/")) value = `excalidraw/${value}`;
  if (!value.toLowerCase().endsWith(EXTENSION)) value += EXTENSION;
  const rel = safeRelativePath(value);
  const leaf = rel.split("/").at(-1)!;
  if (!/^[\w.-]+$/.test(leaf)) throw new Error(`Diagram file names may use letters, digits, '.', '_' and '-' only: ${leaf}`);
  return rel;
}

export async function resolveRead(cwd: string, rel: string) {
  const root = await artifactRoot(cwd);
  const candidate = resolve(root, safeRelativePath(rel));
  contained(root, candidate, "Diagram escapes the artifact directory.");
  let actual: string;
  try { actual = await realpath(candidate); } catch { throw new Error(`No diagram at ${rel}. Use action "list" to see existing diagrams.`); }
  contained(root, actual, "Diagram symlink escapes the artifact directory.");
  const stat = await lstat(actual);
  if (!stat.isFile()) throw new Error(`${rel} is not a file.`);
  if (stat.size > MAX_SCENE_BYTES) throw new Error(`${rel} is too large (${Math.ceil(stat.size / 1048576)} MB).`);
  return { path: actual, relative: rel, url: urlFor(rel) };
}

export async function resolveWrite(cwd: string, rel: string) {
  const root = await artifactRoot(cwd);
  const clean = safeRelativePath(rel);
  contained(root, resolve(root, clean), "Diagram escapes the artifact directory.");
  let parent = root;
  for (const part of clean.split("/").slice(0, -1)) {
    const next = join(parent, part);
    try { await mkdir(next); } catch (error: any) { if (error.code !== "EEXIST") throw error; }
    parent = await realpath(next);
    contained(root, parent, "Diagram folder escapes the artifact directory.");
  }
  return { path: join(parent, clean.split("/").at(-1)!), relative: clean, url: urlFor(clean) };
}

/** "/api/artifacts/a/b.excalidraw" or "/api/session-artifacts/<id>/a/b.excalidraw" -> "a/b.excalidraw". */
export function artifactRelative(urlPath: string) {
  const clean = urlPath.split(/[?#]/, 1)[0];
  let encoded: string | undefined;
  if (clean.startsWith("/api/artifacts/")) encoded = clean.slice("/api/artifacts/".length);
  else if (clean.startsWith("/api/session-artifacts/")) {
    const rest = clean.slice("/api/session-artifacts/".length);
    const slash = rest.indexOf("/");
    if (slash >= 0) encoded = rest.slice(slash + 1);
  }
  if (!encoded) throw new Error("Only pi-web artifact URLs can be previewed.");
  try { return safeRelativePath(decodeURIComponent(encoded)); }
  catch (error) { if (error instanceof URIError) throw new Error("The artifact URL is malformed."); throw error; }
}

/** Resolve the artifact a preview was opened for (render has no core-bound source path). */
export async function resolvePreviewSource(cwd: string, urlPath: string) {
  return resolveRead(cwd, artifactRelative(urlPath));
}

// ---------------------------------------------------------------------------
// Scenes

export function parseScene(text: string, label: string): Scene {
  let value: any;
  try { value = JSON.parse(text); } catch { throw new Error(`${label} is not valid JSON.`); }
  if (!value || typeof value !== "object" || !Array.isArray(value.elements)) throw new Error(`${label} has no "elements" array.`);
  return value as Scene;
}

export function newScene(input: { title?: string; elements?: any[]; mermaid?: string; appState?: Record<string, any>; files?: Record<string, any> }): Scene {
  return {
    type: "excalidraw",
    version: 2,
    source: "pi-web excalidraw extension",
    elements: input.elements ?? [],
    appState: { viewBackgroundColor: "#ffffff", ...(input.appState ?? {}) },
    files: input.files ?? {},
    piWeb: {
      ...(input.title ? { title: input.title } : {}),
      ...(input.mermaid ? { mermaid: input.mermaid } : {}),
    },
  };
}

export type Diagram = { path: string; relative: string; url: string; text: string; hash: string; scene: Scene };

export async function readDiagram(file: { path: string; relative: string; url: string }): Promise<Diagram> {
  const text = await readFile(file.path, "utf8");
  return { ...file, text, hash: sha256(text), scene: parseScene(text, file.relative) };
}

export async function writeSource(path: string, scene: Scene) {
  const text = JSON.stringify({ ...scene, elements: scene.elements.filter((element) => !element?.isDeleted) }, null, 2);
  if (Buffer.byteLength(text) > MAX_SCENE_BYTES) throw new Error("Diagram is too large.");
  await atomicWrite(path, text + "\n");
  return text;
}

/** Cache the picture a browser drew of the file whose contents hash to fileHash. */
export async function savePng(source: string, png: Buffer, fileHash: string) {
  if (png.length > MAX_PNG_BYTES) throw new Error("Picture is too large.");
  if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("Not a PNG.");
  const base = await pictureBase(source);
  await atomicWrite(`${base}.png`, png);
  await atomicWrite(`${base}.png.json`, JSON.stringify({ fileHash, savedAt: new Date().toISOString() }));
}

/** The last picture a browser drew, and whether it shows the file as it is now. */
export async function readPng(source: string, fileHash: string) {
  try {
    const base = await pictureBase(source);
    const meta = JSON.parse(await readFile(`${base}.png.json`, "utf8"));
    const png = await readFile(`${base}.png`);
    return { png, current: meta.fileHash === fileHash, savedAt: String(meta.savedAt || "") };
  } catch {
    return undefined;
  }
}

export type Prefs = { theme?: "light" | "dark" };

/** Viewer preferences shared by every diagram (the preview frame has no storage of its own). */
export async function readPrefs(): Promise<Prefs> {
  try {
    const value = JSON.parse(await readFile(join(stateDir(), "prefs.json"), "utf8"));
    return { theme: value.theme === "light" || value.theme === "dark" ? value.theme : undefined };
  } catch {
    return {};
  }
}

export async function writePrefs(prefs: Prefs) {
  await atomicWrite(join(stateDir(), "prefs.json"), JSON.stringify({ ...(await readPrefs()), ...prefs }));
}

export async function listDiagrams(cwd: string) {
  const root = await artifactRoot(cwd);
  const found: string[] = [];
  async function walk(dir: string, prefix: string, depth: number) {
    if (depth > 4 || found.length >= 200) return;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(dir, entry.name), rel, depth + 1);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(EXTENSION)) found.push(rel);
    }
  }
  await walk(root, "", 0);
  return found.sort();
}
