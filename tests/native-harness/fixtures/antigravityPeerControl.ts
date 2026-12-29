import { randomUUID } from 'node:crypto';
import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Synthetic wire/control payloads only. Never read native profiles or execute agy. */
export interface AntigravityPeerJournalEntry {
  sequence: number;
  pid: number;
  event: string;
  [key: string]: unknown;
}
export interface AntigravityPeerReady { pid: number; directory: string; mode: string }
export type AntigravityPeerCommand =
  | { action: 'configure'; values: { protocolVersion?: number; cancelBehavior?: 'terminal' | 'hold' | 'ignore' | 'end_turn'; text?: string; emitThought?: boolean; duplicateSessionId?: string | null } }
  | { action: 'emitUpdate'; update: Record<string, unknown>; sessionId?: string }
  | { action: 'emitFrame'; frame: Record<string, unknown> }
  | { action: 'requestForm'; id: string | number; requestedSchema: Record<string, unknown>; sessionId?: string; toolCallId?: string; message?: string; mode?: string }
  | { action: 'raw'; data: string }
  | { action: 'requestPermission'; id?: string | number; sessionId?: string; toolCall?: Record<string, unknown>; options?: Array<{ optionId: string; name: string; kind: string }> }
  | { action: 'respondPrompt'; stopReason?: string; error?: { code: number; message: string } }
  | { action: 'exit'; code?: number; abrupt?: boolean };
export const antigravityPeerPath = fileURLToPath(new URL('./antigravity-acp-peer.mjs', import.meta.url));

const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
async function optionalRead(path: string): Promise<string | undefined> {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}
export async function readAntigravityPeerJournal(directory: string): Promise<AntigravityPeerJournalEntry[]> {
  const text = await optionalRead(join(directory, 'journal.jsonl')) ?? '';
  // An append can be observed mid-line; only complete records are receipt evidence.
  const lines = text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean);
  return lines.map((line) => JSON.parse(line) as AntigravityPeerJournalEntry);
}
export async function waitAntigravityPeerJournal(
  directory: string,
  predicate: (entry: AntigravityPeerJournalEntry) => boolean,
  options: { timeoutMs?: number; afterSequence?: number } = {},
): Promise<AntigravityPeerJournalEntry> {
  const deadline = Date.now() + (options.timeoutMs ?? 5000);
  do {
    const entries = await readAntigravityPeerJournal(directory);
    const match = entries.find((entry) => entry.sequence > (options.afterSequence ?? 0) && predicate(entry));
    if (match) return match;
    const closed = entries.find((entry) => entry.event === 'closed');
    if (closed) throw new Error(`Synthetic ACP peer closed before receipt: ${JSON.stringify(closed)}`);
    await delay(5);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for synthetic ACP journal receipt in ${directory}`);
}
export async function waitAntigravityPeerReady(
  root: string,
  options: { pid?: number; excludePids?: number[]; timeoutMs?: number } = {},
): Promise<AntigravityPeerReady> {
  const deadline = Date.now() + (options.timeoutMs ?? 5000);
  do {
    let names: string[] = [];
    try { names = await readdir(join(root, 'peers')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    for (const name of names.sort()) {
      const pid = Number(name);
      if (!Number.isSafeInteger(pid) || (options.pid !== undefined && pid !== options.pid) || options.excludePids?.includes(pid)) continue;
      const text = await optionalRead(join(root, 'peers', name, 'ready.json'));
      if (text) return JSON.parse(text) as AntigravityPeerReady;
    }
    await delay(5);
  } while (Date.now() < deadline);
  throw new Error(`Timed out discovering synthetic ACP peer in ${root}`);
}
/** Publish once, then await ACK. Polls evidence only; never retries the action. */
export async function commandAntigravityPeer(
  directory: string,
  command: AntigravityPeerCommand,
  options: { commandId?: string; timeoutMs?: number } = {},
): Promise<AntigravityPeerJournalEntry> {
  const commandId = options.commandId ?? randomUUID();
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(commandId)) throw new Error('Invalid synthetic command ID');
  const commands = join(directory, 'commands');
  const destination = join(commands, `${commandId}.json`);
  const data = JSON.stringify({ ...command, commandId });
  if (Buffer.byteLength(data) > 256 * 1024) throw new Error('Synthetic command exceeds limit');
  if (await optionalRead(destination) !== undefined) throw new Error('Synthetic command ID already published');
  const temporary = join(commands, `.${commandId}-${randomUUID()}.tmp`);
  await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
  await rename(temporary, destination);
  return waitAntigravityPeerJournal(directory, (entry) => entry.event === 'command_ack' && entry.commandId === commandId, options);
}
