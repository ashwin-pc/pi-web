import { open, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { artifactDirForCwd, isValidArtifactPath } from "../shared/artifacts.js";
import { mapConcurrent } from "../shared/concurrency.js";
import { userMessageText } from "./title.js";

/**
 * Which artifacts a session made, and which message each one came from.
 *
 * Nothing records this when a file is written. The saved conversation already
 * holds it: a reply links the artifacts it shows, and tool calls name the files
 * they write. So the answer is read from the session file, also for sessions
 * that are older than this feature.
 */

/** `linked`: a reply links the file. `working`: only a tool call names it. */
type Mention = { linked: boolean; entryId: string; at: string; turn: number; order: number; sessionId?: string };
type Turn = { entryId?: string; ask: string; at: string };

export type ArtifactFile = {
  name: string;
  /** Absolute path on this machine. */
  path: string;
  url: string;
  size: number;
  modified: string;
  /** The message that links the file, or whose tool call names it. */
  entryId?: string;
  at?: string;
};
export type ArtifactTurn = { askEntryId?: string; ask: string; at: string; linked: ArtifactFile[]; working: ArtifactFile[] };
export type SessionArtifacts = { ok: true; scope: "session"; sessionId: string; cwd: string; turns: ArtifactTurn[] };
export type FolderArtifacts = {
  ok: true;
  scope: "folder";
  sessions: Array<{ sessionId: string; title: string; at: string; linked: ArtifactFile[] }>;
  /** Files that no session of this folder links, newest first, up to a limit. */
  unlinked: ArtifactFile[];
  unlinkedTotal: number;
};

const LINK = /\/api\/(?:artifacts|session-artifacts\/([A-Za-z0-9._-]+))\/([A-Za-z0-9._%/-]+)/g;
const ARTIFACTS_FOLDER = ".pi/web/artifacts/";
const PATH_REST = /[A-Za-z0-9._%/-]+/y;
const PATH_START = /[\s"'\\=(`<[]/;
/** The longest path Linux accepts. A longer run of characters before the folder is not a path. */
const PATH_LIMIT = 4096;
const ATTACHMENT_DATA = /\n\n~~~(?:json )?pi-web-attachments/;
const ASK_LENGTH = 160;
const CHUNK_BYTES = 1024 * 1024;
const GUARD_BYTES = 256;
/** Pi writes who a message is from before what it says, so the start of a line tells whether the rest matters. */
const LINE_START_BYTES = 4096;
/** File systems keep time in steps, some of them of two seconds. */
const TIMESTAMP_DOUBT_MS = 2_000;
/** A longer line is left out, so that one message with many images cannot fill the memory. */
const LINE_LIMIT_BYTES = 32 * 1024 * 1024;
const UNLINKED_LIMIT = 200;
const FILE_CONCURRENCY = 32;

function artifactPath(raw: string) {
  if (raw.length > PATH_LIMIT) return undefined;
  let path = raw.replace(/[.,;:]+$/, "");
  try { path = decodeURIComponent(path); } catch { return undefined; }
  return isValidArtifactPath(path) ? path : undefined;
}

/**
 * Files named by their path, with the folder in front of the artifacts folder.
 * It starts from the fixed part of the path: a pattern that begins with "any
 * characters" takes quadratic time on a long text without spaces, such as
 * base64, and this runs on the server's only thread.
 */
export function* filePaths(text: string): Generator<{ folder: string; path: string }> {
  // Nothing is looked at twice: each path starts after the end of the last one.
  let from = 0;
  for (let at = text.indexOf(ARTIFACTS_FOLDER); at >= 0; at = text.indexOf(ARTIFACTS_FOLDER, from)) {
    let start = at;
    while (start > from && at - start < PATH_LIMIT && !PATH_START.test(text[start - 1]!)) start -= 1;
    PATH_REST.lastIndex = at + ARTIFACTS_FOLDER.length;
    const path = PATH_REST.exec(text)?.[0] ?? "";
    from = at + ARTIFACTS_FOLDER.length + path.length;
    if (path) yield { folder: text.slice(start, at), path };
  }
}

/** What the user asked, without the attachment data that pi-web adds to the message. */
function askText(message: { role?: unknown; content?: unknown }) {
  const text = typeof message.content === "string" ? message.content
    : Array.isArray(message.content) ? message.content.flatMap((part) => part?.type === "text" ? [String(part.text ?? "")] : []).join("\n") : "";
  return userMessageText({ role: "user", content: text.split(ATTACHMENT_DATA)[0] });
}

/** Collects mentions entry by entry, so an open session and a growing file can both continue where they stopped. */
export class ArtifactMentions {
  readonly mentions = new Map<string, Mention>();
  readonly turns: Turn[] = [{ ask: "", at: "" }];
  private order = 0;

  constructor(private cwd: string) {}

  add(entry: any) {
    if (entry?.type === "session" && typeof entry.cwd === "string" && entry.cwd) { this.cwd = entry.cwd; return; }
    if (entry?.type !== "message") return;
    const { message } = entry;
    const at = typeof entry.timestamp === "string" ? entry.timestamp : "";
    if (message?.role === "user") {
      const text = askText(message) || "A request with attachments";
      this.turns.push({ entryId: entry.id, ask: text.length > ASK_LENGTH ? `${text.slice(0, ASK_LENGTH - 1)}…` : text, at });
      return;
    }
    if (message?.role !== "assistant" || typeof entry.id !== "string") return;
    const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content : [];
    for (const part of parts) {
      if (part?.type === "text" && typeof part.text === "string") {
        for (const [, sessionId, path] of part.text.matchAll(LINK)) this.mention(path, true, entry.id, at, sessionId);
        for (const { folder, path } of filePaths(part.text)) if (this.ownFolder(folder)) this.mention(path, false, entry.id, at);
      } else if (part?.type === "toolCall") {
        const text = JSON.stringify(part.arguments ?? {});
        for (const [, sessionId, path] of text.matchAll(LINK)) this.mention(path, false, entry.id, at, sessionId);
        for (const { folder, path } of filePaths(text)) if (this.ownFolder(folder)) this.mention(path, false, entry.id, at);
      }
    }
  }

  /**
   * A request too long to keep, usually because of its images. What follows it
   * still belongs to it, so its id and the start of its text are read from the
   * start of the line. Pi writes the text before the images.
   */
  addLongRequest(start: string) {
    const field = (name: string) => new RegExp(`"${name}":("(?:[^"\\\\]|\\\\.)*)("?)`).exec(start);
    const value = (match: RegExpExecArray | null) => {
      try { return match ? String(JSON.parse(`${match[1]!.replace(/\\(?:u[0-9a-fA-F]{0,3})?$/, "")}"`)) : ""; } catch { return ""; }
    };
    const id = value(field("id"));
    this.add({ type: "message", ...(id ? { id } : {}), timestamp: value(field("timestamp")), message: { role: "user", content: value(field("text")) } });
  }

  /** An absolute path in another folder names that folder's artifacts, not this one's. */
  private ownFolder(folder: string) {
    return !folder.startsWith("/") || resolve(folder) === resolve(this.cwd);
  }

  private mention(raw: string, linked: boolean, entryId: string, at: string, sessionId?: string) {
    const path = artifactPath(raw);
    if (!path) return;
    const key = sessionId ? `${sessionId}/${path}` : path;
    const previous = this.mentions.get(key);
    // The newest link wins. Naming a linked file again later does not move it away from the reply that shows it.
    if (previous?.linked && !linked) return;
    this.mentions.set(key, { linked, entryId, at, turn: this.turns.length - 1, order: this.order++, ...(sessionId ? { sessionId } : {}) });
  }
}

type Scan = { inode: number; size: number; modified: number; settled: boolean; offset: number; head: Buffer; tail: Buffer; found: ArtifactMentions };

function mayMatter(line: Buffer) {
  return line.includes('"role":"assistant"') || line.includes('"role":"user"') || line.includes('"type":"session"');
}

/**
 * Reads session files and remembers the result. Pi appends to these files, so a
 * later call reads only what was added. When pi migrates a session it writes the
 * same file again. That changes the header at the start, so the start is
 * compared, and also the bytes before the last position. A file that is newer
 * but not longer was not appended to either. All of these are read again.
 */
export class ArtifactIndex {
  private readonly scans = new Map<string, Scan>();
  private readonly pending = new Map<string, Promise<ArtifactMentions>>();

  read(file: string, cwd: string): Promise<ArtifactMentions> {
    const running = this.pending.get(file);
    if (running) return running;
    const request = this.scan(file, cwd).finally(() => this.pending.delete(file));
    this.pending.set(file, request);
    return request;
  }

  private async scan(file: string, cwd: string) {
    const handle = await open(file, "r");
    try {
      const started = Date.now();
      const { size, ino, mtimeMs } = await handle.stat();
      let scan = this.scans.get(file);
      if (scan && scan.settled && size === scan.size && mtimeMs === scan.modified && ino === scan.inode) return scan.found;
      const bytesAt = async (position: number, length: number) => {
        const bytes = Buffer.alloc(length);
        return bytes.subarray(0, (await handle.read(bytes, 0, length, position)).bytesRead);
      };
      const continues = scan && scan.inode === ino && size > scan.size
        && (await bytesAt(0, scan.head.length)).equals(scan.head) && (await bytesAt(scan.offset - scan.tail.length, scan.tail.length)).equals(scan.tail);
      if (!scan || !continues) scan = { inode: ino, size: 0, modified: 0, settled: false, offset: 0, head: Buffer.alloc(0), tail: Buffer.alloc(0), found: new ArtifactMentions(cwd) };
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, Math.max(1, size - scan.offset)));
      let partial: Buffer[] = [];
      let partialBytes = 0;
      let skipping = false;
      let position = scan.offset;
      while (position < size) {
        const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, size - position), position);
        if (!bytesRead) break;
        const data = chunk.subarray(0, bytesRead);
        let start = 0;
        for (let end = data.indexOf(0x0a); end >= 0; end = data.indexOf(0x0a, start)) {
          const line = data.subarray(start, end);
          if (!skipping) this.addLine(scan.found, partial.length ? Buffer.concat([...partial, line]) : line);
          partial = []; partialBytes = 0; skipping = false;
          start = end + 1;
          scan.offset = position + start;
        }
        // An unfinished last line stays unread, so that the next call sees it whole.
        if (start < bytesRead && !skipping) {
          const piece = data.subarray(start);
          partialBytes += piece.length;
          // The output of a tool can be a line of many megabytes. It is read past, not kept.
          const tooLong = partialBytes > LINE_LIMIT_BYTES;
          const lineStart = (partial[0] ?? piece).subarray(0, LINE_START_BYTES);
          if (tooLong && lineStart.includes('"role":"user"')) scan.found.addLongRequest(lineStart.toString("utf8"));
          skipping = tooLong || !partial.length && piece.length >= LINE_START_BYTES && !mayMatter(piece.subarray(0, LINE_START_BYTES));
          if (skipping) partial = []; else partial.push(Buffer.from(piece));
        }
        position += bytesRead;
      }
      const guard = Math.min(GUARD_BYTES, scan.offset);
      // A file that changed just before it was read can change again with the same time stamp.
      const settled = started - mtimeMs > TIMESTAMP_DOUBT_MS;
      Object.assign(scan, { size, modified: mtimeMs, settled, head: await bytesAt(0, guard), tail: await bytesAt(scan.offset - guard, guard) });
      this.scans.set(file, scan);
      return scan.found;
    } finally { await handle.close(); }
  }

  private addLine(found: ArtifactMentions, line: Buffer) {
    // Most of a session file is tool output. Only the lines that can matter are parsed.
    if (!mayMatter(line) || line.includes('"role":"assistant"') && !line.includes("artifacts/")) return;
    try { found.add(JSON.parse(line.toString("utf8"))); } catch { /* A damaged line has no artifacts to offer. */ }
  }
}

export function artifactUrl(sessionId: string, path: string) {
  return `/api/session-artifacts/${encodeURIComponent(sessionId)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

async function artifactFile(cwd: string, sessionId: string, path: string, mention?: Mention): Promise<ArtifactFile | undefined> {
  const file = join(artifactDirForCwd(cwd), path);
  try {
    const info = await stat(file);
    if (!info.isFile()) return undefined;
    return {
      name: path.split("/").at(-1)!, path: file, url: artifactUrl(sessionId, path), size: info.size, modified: info.mtime.toISOString(),
      ...(mention ? { entryId: mention.entryId, at: mention.at } : {}),
    };
  } catch { return undefined; }
}

type CwdForSession = (sessionId: string) => Promise<string>;

/** Mentions whose file still exists, in the order they were made. */
async function existingFiles(found: ArtifactMentions, sessionId: string, cwd: string, cwdFor: CwdForSession, linkedOnly = false) {
  const all = [...found.mentions].filter(([, mention]) => mention.linked || !linkedOnly).sort(([, a], [, b]) => a.order - b.order);
  const files = await mapConcurrent(all, FILE_CONCURRENCY, async ([key, mention]) => {
    const owner = mention.sessionId || sessionId;
    const path = mention.sessionId ? key.slice(mention.sessionId.length + 1) : key;
    const folder = owner === sessionId ? cwd : await cwdFor(owner).catch(() => undefined);
    const file = folder ? await artifactFile(folder, owner, path, mention) : undefined;
    return file && { file, mention };
  });
  // One file can be linked both with and without its session's id.
  const unique = new Map(files.flatMap((item) => item ? [[item.file.path, item] as const] : []).sort(([, a], [, b]) => Number(a.mention.linked) - Number(b.mention.linked)));
  return [...unique.values()].sort((a, b) => a.mention.order - b.mention.order);
}

export async function sessionArtifacts(found: ArtifactMentions, sessionId: string, cwd: string, cwdFor: CwdForSession): Promise<SessionArtifacts> {
  const turns = new Map<number, ArtifactTurn>();
  for (const { file, mention } of await existingFiles(found, sessionId, cwd, cwdFor)) {
    let turn = turns.get(mention.turn);
    if (!turn) {
      const { entryId, ask, at } = found.turns[mention.turn]!;
      turn = { ...(entryId ? { askEntryId: entryId } : {}), ask, at: at || mention.at, linked: [], working: [] };
      turns.set(mention.turn, turn);
    }
    turn[mention.linked ? "linked" : "working"].push(file);
  }
  return { ok: true, scope: "session", sessionId, cwd, turns: [...turns].sort(([a], [b]) => b - a).map(([, turn]) => turn) };
}

async function walkArtifacts(root: string, directory = ""): Promise<string[]> {
  const entries = await readdir(join(root, directory), { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(entries.map((entry) => {
    const path = directory ? `${directory}/${entry.name}` : entry.name;
    if (!isValidArtifactPath(path)) return [];
    return entry.isDirectory() ? walkArtifacts(root, path) : entry.isFile() ? [path] : [];
  }));
  return nested.flat();
}

export async function folderArtifacts(options: {
  sessionId: string;
  cwd: string;
  sessions: Array<{ id: string; path: string; title: string; modified: string }>;
  cwdFor: CwdForSession;
  query?: string;
} & ({ index: ArtifactIndex; readMentions?: never } | {
  index?: never;
  /** Host-owned lookup for mixed harnesses; must not start cold agent processes. */
  readMentions: (sessionId: string, cwd: string) => Promise<ArtifactMentions>;
})): Promise<FolderArtifacts> {
  const { sessionId, cwd, cwdFor } = options;
  const query = (options.query || "").trim().toLowerCase();
  const matches = (name: string) => !query || name.toLowerCase().includes(query);
  const linkedPaths = new Set<string>();
  const groups = await mapConcurrent(options.sessions, 8, async (session) => {
    const found = await (options.readMentions ? options.readMentions(session.id, cwd) : options.index.read(session.path, cwd)).catch(() => undefined);
    if (!found) return undefined;
    const files = (await existingFiles(found, session.id, cwd, cwdFor, true)).map(({ file }) => file).reverse();
    for (const file of files) linkedPaths.add(file.path);
    const linked = files.filter((file) => matches(file.name));
    return linked.length ? { sessionId: session.id, title: session.title, at: linked[0]!.at || session.modified, linked } : undefined;
  });
  const root = artifactDirForCwd(cwd);
  const loose = (await walkArtifacts(root)).filter((path) => matches(path) && !linkedPaths.has(join(root, path)));
  const unlinked = (await mapConcurrent(loose, FILE_CONCURRENCY, (path) => artifactFile(cwd, sessionId, path)))
    .flatMap((file) => file ? [file] : []).sort((a, b) => b.modified.localeCompare(a.modified));
  return {
    ok: true,
    scope: "folder",
    sessions: groups.flatMap((group) => group ? [group] : []).sort((a, b) => b.at.localeCompare(a.at)),
    unlinked: unlinked.slice(0, UNLINKED_LIMIT),
    unlinkedTotal: unlinked.length,
  };
}
