import { copyFile, link, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompletionDelivery, type CompletionMessage } from "../../examples/pi-web-extensions/session-orchestrator/delivery.js";

const directories: string[] = [];
afterEach(async () => {
  // Only modeled queues and synchronous public SDK appends exist in these
  // fixtures; no AgentSession/provider/background appender can outlive them.
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })));
  // Never clear the process registry: reload/rematerialization must retain it.
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "pi-web-delivery-alias-"));
  directories.push(directory);
  const sessionId = randomUUID();
  const file = join(directory, `2026-01-01_${sessionId}.jsonl`);
  const alias = join(directory, `2026-01-02_${sessionId}.jsonl`);
  await writeFile(file, JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: new Date().toISOString(), cwd: directory }) + "\n");
  // Windows file symlinks can require privileges; a hard link proves the same
  // physical-file alias property without depending on those privileges.
  if (process.platform === "win32") await link(file, alias);
  else await symlink(file, alias);
  const first = SessionManager.open(file);
  const second = SessionManager.open(alias);
  const deliveryId = randomUUID();
  const input = { deliveryId, message: { customType: "session-orchestrator", content: "immutable report", display: true, details: { deliveryId } } };
  const parent = (manager: SessionManager) => ({ sessionId: manager.getSessionId(), sessionFile: manager.getSessionFile() });
  return { file, alias, first, second, input, parent };
}

describe("logical session delivery ownership across public SDK path aliases", () => {
  it("holds one unconfirmed claim across alias rematerialization and saves only one real SDK copy", async () => {
    const f = await fixture();
    const a = await stat(f.file); const b = await stat(f.alias);
    expect([a.dev, a.ino]).toEqual([b.dev, b.ino]);
    expect(f.first.getSessionId()).toBe(f.second.getSessionId());
    expect(f.first.getSessionFile()).not.toBe(f.second.getSessionFile());
    const queueA: CompletionMessage[] = []; const queueB: CompletionMessage[] = [];
    const first = await new CompletionDelivery().deliver(f.parent(f.first), f.input, message => queueA.push(message), () => true);
    // New helper and real SDK manager model same-process rematerialization;
    // the first unconfirmed native submission can still append later.
    const second = await new CompletionDelivery().deliver(f.parent(f.second), f.input, message => queueB.push(message), () => true);
    for (const [manager, queue] of [[f.first, queueA], [f.second, queueB]] as const) {
      for (const message of queue) manager.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
    }
    const saved = (await readFile(f.file, "utf8")).trim().split("\n").map(line => JSON.parse(line))
      .filter(entry => entry.type === "custom_message" && entry.details?.deliveryId === f.input.deliveryId);
    console.log("delivery-alias-evidence", JSON.stringify({ sameSessionId: true, differentPublicPaths: true, samePhysicalFile: true, firstState: first.state, secondState: second.state, firstQueued: queueA.length, secondQueued: queueB.length, savedCopies: saved.length }));
    expect([first.state, second.state]).toEqual(["pending", "pending"]);
    expect([queueA.length, queueB.length, saved.length]).toEqual([1, 0, 1]);
    const afterAck = vi.fn();
    expect((await new CompletionDelivery().deliver(f.parent(f.second), f.input, afterAck, () => true)).state).toBe("saved");
    expect(afterAck).not.toHaveBeenCalled();
  });

  it("rejects changed immutable payload through an alias instead of submitting again", async () => {
    const f = await fixture(); const first = vi.fn(); const second = vi.fn();
    await new CompletionDelivery().deliver(f.parent(f.first), f.input, first, () => true);
    await expect(new CompletionDelivery().deliver(f.parent(f.second), { ...f.input, message: { ...f.input.message, content: "changed payload" } }, second, () => true)).rejects.toThrow(/immutable delivery payload mismatch/i);
    expect(first).toHaveBeenCalledOnce(); expect(second).not.toHaveBeenCalled();
  });

  it("fails closed for different copied files carrying the same session UUID", async () => {
    const f = await fixture(); const copy = `${f.file}.copy.jsonl`;
    await copyFile(f.file, copy);
    const manager = SessionManager.open(copy);
    expect(manager.getSessionId()).toBe(f.first.getSessionId());
    expect((await stat(copy)).ino).not.toBe((await stat(f.file)).ino);
    const first = vi.fn(); const second = vi.fn();
    await new CompletionDelivery().deliver(f.parent(f.first), f.input, first, () => true);
    expect((await new CompletionDelivery().deliver(f.parent(manager), f.input, second, () => true)).state).toBe("pending");
    await expect(new CompletionDelivery().deliver(f.parent(manager), { ...f.input, message: { ...f.input.message, content: "different copy payload" } }, second, () => true)).rejects.toThrow(/immutable delivery payload mismatch/i);
    expect(first).toHaveBeenCalledOnce(); expect(second).not.toHaveBeenCalled();
  });

  it("allows independent session UUIDs to submit the same delivery ID separately", async () => {
    const a = await fixture(); const b = await fixture(); const sendA = vi.fn(); const sendB = vi.fn();
    expect(a.first.getSessionId()).not.toBe(b.first.getSessionId());
    await new CompletionDelivery().deliver(a.parent(a.first), a.input, sendA, () => true);
    await new CompletionDelivery().deliver(b.parent(b.first), a.input, sendB, () => true);
    expect(sendA).toHaveBeenCalledOnce(); expect(sendB).toHaveBeenCalledOnce();
  });
});
