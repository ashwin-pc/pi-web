import { strict as assert } from "node:assert";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export interface CodexPeer { pid: number; directory: string }
export interface PeerObservation { direction: "client" | "server" | "control" | "fixture-error"; message: Record<string, any> }
export type PeerControl = {
  action: "appendUnknownTurn" | "configure" | "accept" | "reject" | "release" | "emit" | "raw" | "text" | "thinking" | "tool" | "approval" | "complete" | "activity" | "error" | "exit";
  [key: string]: unknown;
};

const sequences = new Map<string, number>();

export async function readObserved(peer: CodexPeer): Promise<PeerObservation[]> {
  const text = await readFile(join(peer.directory, "observed.jsonl"), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line) as PeerObservation]; }
    catch { return []; } // An append may be in progress. The next read includes the complete line.
  });
}

/** Stop must not strand a hidden approval RPC even if the interrupt fails. */
export async function assertApprovalCancelledBeforeStop(peer: CodexPeer, requestId: string, turnId: string): Promise<void> {
  const requests = (await readObserved(peer)).filter(row => row.direction === 'client').map(row => row.message);
  const replies = requests.filter(message => message.id === requestId);
  const interrupts = requests.filter(message => message.method === 'turn/interrupt' && message.params.turnId === turnId);
  assert.equal(replies.length, 1);
  assert.deepEqual(replies[0].result, { decision: 'cancel' });
  assert.equal(interrupts.length, 1);
  assert.ok(requests.indexOf(replies[0]) < requests.indexOf(interrupts[0]));
}

export async function waitObserved(
  peer: CodexPeer,
  predicate: (record: PeerObservation) => boolean,
  timeoutMs = 10_000,
): Promise<PeerObservation> {
  const deadline = Date.now() + timeoutMs;
  do {
    const records = await readObserved(peer);
    const error = records.find((record) => record.direction === "fixture-error");
    if (error) throw new Error(`Codex peer fixture error: ${JSON.stringify(error.message)}`);
    const value = records.find(predicate);
    if (value) return value;
    await delay(10);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for native peer observation (${peer.pid})`);
}

/** Locate by native identity/request, never by whichever process happened to start last. */
export async function findPeer(
  root: string,
  matches: (record: PeerObservation) => boolean = (record) => record.direction === "client" && record.message.method === "initialize",
  timeoutMs = 10_000,
): Promise<CodexPeer> {
  const deadline = Date.now() + timeoutMs;
  do {
    for (const name of await readdir(join(root, "peers")).catch(() => [])) {
      const directory = join(root, "peers", name);
      try {
        if (await readFile(join(directory, "closed.json")).then(() => true, () => false)) continue;
        const peer = JSON.parse(await readFile(join(directory, "ready.json"), "utf8")) as CodexPeer;
        process.kill(peer.pid, 0); // Check only this fixture PID; a killed peer may have no close marker.
        if ((await readObserved(peer)).some(matches)) return peer;
      } catch { /* A newly launched process may not have written readiness yet. */ }
    }
    await delay(10);
  } while (Date.now() < deadline);
  throw new Error("Timed out locating the Codex native peer");
}

export function peerForThread(root: string, threadId: string, timeoutMs?: number): Promise<CodexPeer> {
  return findPeer(root, (record) =>
    (record.direction === "server" && record.message.method === "thread/started" && record.message.params?.thread?.id === threadId)
    || (record.direction === "client" && record.message.method === "thread/resume" && record.message.params?.threadId === threadId), timeoutMs);
}

/** Atomic command files avoid partial reads. The journal acknowledges the peer's command,
 * not delivery of its stdout: wait for adapter state/events before acting on a notification. */
export async function controlPeer(peer: CodexPeer, command: PeerControl): Promise<void> {
  const directory = join(peer.directory, "commands");
  await mkdir(directory, { recursive: true });
  const next = (sequences.get(directory) ?? Math.max(0, ...(await readdir(directory)).map((name) => Number.parseInt(name, 10) || 0))) + 1;
  sequences.set(directory, next);
  const file = `${String(next).padStart(8, "0")}.json`;
  const temporary = join(directory, `${file}.${process.pid}.tmp`);
  await writeFile(temporary, JSON.stringify(command));
  await rename(temporary, join(directory, file));
  if (command.action === "exit") return;
  await waitObserved(peer, (record) => record.direction === "control" && record.message.file === file);
}

export async function acceptedTurn(peer: CodexPeer, afterTurnId?: string): Promise<{ threadId: string; turnId: string }> {
  const record = await waitObserved(peer, (value) => value.direction === "server" && value.message.method === "turn/started" && value.message.params.turn.id !== afterTurnId);
  return { threadId: record.message.params.threadId as string, turnId: record.message.params.turn.id as string };
}
