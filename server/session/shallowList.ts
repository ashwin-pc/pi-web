import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { SessionInfoDto } from "./dto.js";
import { userMessageText } from "./title.js";

/** What the files alone tell. The service adds the title, because it also knows the sessions that are open. */
export type ShallowSessionInfo = Omit<SessionInfoDto, "title">;

const HEAD_BYTES = 32 * 1024;
const TAIL_BYTES = 8 * 1024;
// Pi writes the system prompt into the file before the first user message, and
// that one entry is often larger than the whole head. The head therefore grows,
// one step at a time, until it holds a user message, and stops at this limit.
// The limit keeps the work bounded for a file that has no user message at all.
// In a corpus of 3,999 real sessions the furthest first user message ended 146 KB in.
const FIRST_MESSAGE_LIMIT_BYTES = 1024 * 1024;
const GROW_BYTES = 64 * 1024;

function parseLines(text: string) {
  const entries: any[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line)); } catch { /* a bounded read may end mid-entry */ }
  }
  return entries;
}

function firstUserMessage(entries: any[]): string | undefined {
  for (const entry of entries) {
    const text = entry?.type === "message" ? userMessageText(entry.message) : "";
    if (text) return text;
  }
  return undefined;
}

function filenameMetadata(name: string) {
  const match = name.match(/^(.+)_([^_]+)\.jsonl$/);
  if (!match) return undefined;
  const encoded = match[1];
  const iso = encoded.replace(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,
    "$1T$2:$3:$4.$5Z",
  );
  const created = new Date(iso);
  if (Number.isNaN(created.getTime())) return undefined;
  return { id: match[2], created };
}

export interface ShallowListMetrics { files: number; bytesRead: number }

const SCAN_CONCURRENCY = 16;

/** Run `fn` over `items` with at most `limit` in-flight at once. */
async function mapConcurrent<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = index++;
      if (i >= items.length) break;
      results[i] = await fn(items[i]);
    }
  }));
  return results;
}

/**
 * The entries in the head and in the tail of a session file. With `untilFirstMessage`
 * the head keeps growing while it holds no user message, up to FIRST_MESSAGE_LIMIT_BYTES.
 */
async function boundedEntries(path: string, size: number, options: { untilFirstMessage?: boolean; metrics?: ShallowListMetrics } = {}) {
  const handle = await open(path, "r");
  try {
    const read = async (position: number, length: number) => {
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      if (options.metrics) options.metrics.bytesRead += bytesRead;
      return buffer.subarray(0, bytesRead);
    };
    const head: any[] = [];
    // The bytes after the last line break: an entry that the next read may complete.
    let partial: Buffer = Buffer.alloc(0);
    let headEnd = 0;
    const growHead = async (length: number) => {
      const chunk = await read(headEnd, length);
      headEnd += chunk.length;
      const data = Buffer.concat([partial, chunk]);
      const lineEnd = data.lastIndexOf(0x0a) + 1;
      head.push(...parseLines(data.subarray(0, lineEnd).toString("utf8")));
      partial = data.subarray(lineEnd);
      return chunk.length > 0;
    };
    await growHead(Math.min(size, HEAD_BYTES));
    const limit = Math.min(size, FIRST_MESSAGE_LIMIT_BYTES);
    while (options.untilFirstMessage && headEnd < limit && !firstUserMessage(head)) {
      if (!await growHead(Math.min(GROW_BYTES, limit - headEnd))) break;
    }
    // A file that ends without a line break still has a complete last entry.
    if (headEnd >= size) return { head: head.concat(parseLines(partial.toString("utf8"))), tail: [] };

    const tailSize = Math.min(size - headEnd, TAIL_BYTES);
    const tail = (await read(size - tailSize, tailSize)).toString("utf8");
    // Deliberately drop any entry straddling the head/tail boundary, including
    // contiguous reads; bounded metadata projection tolerates that loss.
    return { head, tail: parseLines(tail.slice(tail.indexOf("\n") + 1)) };
  } finally { await handle.close(); }
}

export async function shallowSessionCwd(path: string, options: { strict?: boolean } = {}): Promise<string | undefined> {
  try {
    const fileStat = await stat(path);
    const header = (await boundedEntries(path, fileStat.size)).head.find((entry) => entry?.type === "session");
    if (typeof header?.cwd === "string" && header.cwd) return header.cwd;
    if (options.strict) throw new Error("Invalid session header: missing working directory");
    return undefined;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (options.strict && code !== "ENOENT" && code !== "ENOTDIR") throw error;
    return undefined;
  }
}

// Stat-gated cache for the session-list scan (issue #112: message_end-driven
// refetches rescanned ~1,223 JSONLs / ~40MB on the main thread each time).
// Session files are append-only, so head+tail bytes are unchanged iff the file
// size is unchanged; `mtimeMs` adds redundancy against a same-size rewrite
// within git's "racily clean" mtime granularity.
//
// The cached DTO is a pure function of (filename, head+tail bytes, file stat), so
// it stays valid while size and mtime are unchanged. Entries whose path is no
// longer in the current readdir are evicted, bounding each directory's map to its
// live file set. `metrics.bytesRead` counts only actual boundedContents reads (0
// on hits).
//
// The cache is INSTANCE-OWNED, not module-global: each ShallowLister owns its own
// directory->map so concurrent scans of different cwds (service.list() runs one
// per known cwd via Promise.all) never touch each other's maps, and tests get
// fresh, isolated state with no reset hook. When the service is hosted per-runtime
// (PR #43 Stage 3), the cache lifecycle rides along for free.
interface CachedEntry { size: number; mtimeMs: number; dto: ShallowSessionInfo }

export interface ShallowLister {
  list(cwd: string, directory: string, metrics?: ShallowListMetrics): Promise<ShallowSessionInfo[]>;
}

export function createShallowLister(): ShallowLister {
  // directory -> (absolute file path -> entry). Owned by this instance.
  const cache = new Map<string, Map<string, CachedEntry>>();

  return {
    async list(cwd, directory, metrics) {
      let names: string[];
      try { names = await readdir(directory); } catch { return []; }
      const jsonlNames = names.filter((name) => name.endsWith(".jsonl"));

      // Eviction only ever touches THIS directory's entries.
      let dirCache = cache.get(directory);
      if (!dirCache) { dirCache = new Map(); cache.set(directory, dirCache); }
      const seen = new Set(jsonlNames.map((name) => join(directory, name)));
      for (const key of dirCache.keys()) if (!seen.has(key)) dirCache.delete(key);

      const results = await mapConcurrent(jsonlNames, SCAN_CONCURRENCY, async (name) => {
        const metadata = filenameMetadata(name);
        if (!metadata) return undefined;
        const path = join(directory, name);
        try {
          const fileStat = await stat(path);
          if (!fileStat.isFile()) return undefined;
          if (metrics) metrics.files += 1;
          const cached = dirCache.get(path);
          if (cached && cached.size === fileStat.size && cached.mtimeMs === fileStat.mtimeMs) {
            return cached.dto;
          }
          const { head, tail } = await boundedEntries(path, fileStat.size, { untilFirstMessage: true, metrics });
          const header = head.find((entry) => entry?.type === "session");
          if (header?.id && header.id !== metadata.id) return undefined;
          let sessionName: string | undefined;
          for (const entry of [...head, ...tail]) {
            if (entry?.type === "session_info") sessionName = typeof entry.name === "string" && entry.name ? entry.name : undefined;
          }
          const result: ShallowSessionInfo = {
            id: metadata.id,
            path,
            name: sessionName,
            // Only the head can hold the first message. A user message in the tail is a later one.
            firstMessage: firstUserMessage(head),
            created: metadata.created.toISOString(),
            modified: fileStat.mtime.toISOString(),
            cwd: typeof header?.cwd === "string" && header.cwd ? header.cwd : cwd,
            isCurrent: false as const,
          };
          // Freeze cached DTOs: they are shared references across calls. Today every
          // consumer spreads copies, but a future in-place mutation would silently
          // corrupt the cache; freezing makes that a loud error in dev.
          dirCache.set(path, { size: fileStat.size, mtimeMs: fileStat.mtimeMs, dto: Object.freeze(result) });
          return result;
        } catch { return undefined; }
      });
      return results.filter((value): value is ShallowSessionInfo => value !== undefined);
    },
  };
}
