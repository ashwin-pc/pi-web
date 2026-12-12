import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parsePromptPresentationRecord, type PromptPresentationRecord } from "./promptPresentation.js";

export const MAX_PROMPT_PRESENTATIONS_PER_SESSION = 256;

/** Cosmetic metadata only. Independent of SDK files and shared UI-state revisions,
 * backups and broadcasts. Queues live only while a session has pending file work. */
export function createPromptPresentationStore(directory: string) {
  const root = resolve(directory);
  const queues = new Map<string, Promise<void>>();
  function fileFor(sessionId: string) {
    const name = createHash("sha256").update(sessionId).digest("hex");
    const file = join(root, `${name}.json`);
    if (dirname(file) !== root) throw new Error("Invalid prompt presentation path");
    return file;
  }
  function serialized<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const key = fileFor(sessionId);
    const result = (queues.get(key) || Promise.resolve()).then(operation);
    const settled = result.then(() => undefined, () => undefined);
    queues.set(key, settled);
    void settled.then(() => { if (queues.get(key) === settled) queues.delete(key); });
    return result;
  }
  async function load(sessionId: string): Promise<PromptPresentationRecord[]> {
    try {
      const data = JSON.parse(await readFile(fileFor(sessionId), "utf8"));
      if (data?.version !== 1 || data.sessionId !== sessionId || !Array.isArray(data.records) || data.records.length > MAX_PROMPT_PRESENTATIONS_PER_SESSION) return [];
      const records = data.records.map(parsePromptPresentationRecord);
      if (records.some((record: PromptPresentationRecord | undefined) => !record || record.sessionId !== sessionId)) return [];
      return records as PromptPresentationRecord[];
    } catch { return []; } // Missing, corrupt or unreadable cosmetic data is ordinary rendering.
  }
  return {
    directory: root,
    read: (sessionId: string) => serialized(sessionId, () => load(sessionId)),
    save: (value: PromptPresentationRecord) => serialized(value.sessionId, async () => {
      const record = parsePromptPresentationRecord(value);
      if (!record) throw new Error("Invalid prompt presentation record");
      const records = [...(await load(record.sessionId)).filter(item => item.entryId !== record.entryId), record].slice(-MAX_PROMPT_PRESENTATIONS_PER_SESSION);
      const file = fileFor(record.sessionId);
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await mkdir(root, { recursive: true, mode: 0o700 });
        await writeFile(temp, `${JSON.stringify({ version: 1, sessionId: record.sessionId, records })}\n`, { flag: "wx", mode: 0o600 });
        await rename(temp, file);
      } finally { await rm(temp, { force: true }).catch(() => undefined); }
    }),
    remove: (sessionId: string) => serialized(sessionId, () => rm(fileFor(sessionId), { force: true })),
  };
}
