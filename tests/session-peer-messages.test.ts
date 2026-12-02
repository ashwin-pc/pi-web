import { mkdtemp, rm, writeFile, appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeerMessaging, peerEnvelope, type PeerMessage } from "../examples/pi-web-extensions/session-orchestrator/messages.js";
import { CompletionDelivery, SubmissionNotAttempted } from "../examples/pi-web-extensions/session-orchestrator/delivery.js";
import { agentMessage, parseAgentMessageRequest, AGENT_READ_ENTRY } from "../server/session/agentMessages.js";

const cleanup: string[] = [];
afterEach(async () => { for (const dir of cleanup.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function fixture(options: { save?: boolean; failTarget?: string } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-peer-outbox-")); cleanup.push(dir);
  const journal = join(dir, "outbox.json");
  let active = true;
  const submitted: Array<{ target: string; message: any }> = [];
  const api = vi.fn(async (method: string, path: string, body?: any) => {
    const target = method === "GET" ? new URL(path, "http://local").searchParams.get("sessionId")! : body.sessionId;
    if (target === options.failTarget) throw new Error("recipient unavailable");
    const file = join(dir, `${target}.jsonl`);
    if (method === "GET") return { sessionFile: file };
    expect(JSON.parse(await readFile(journal, "utf8")).some((entry: PeerMessage) => entry.deliveryId === body.deliveryId)).toBe(true);
    const message = agentMessage("sender", body);
    submitted.push({ target, message });
    if (options.save !== false) {
      let existing = ""; try { existing = await readFile(file, "utf8"); } catch {}
      if (!existing) await writeFile(file, JSON.stringify({ type: "session", id: target, version: 3 }) + "\n");
      await appendFile(file, JSON.stringify({ type: "custom_message", id: `entry-${body.deliveryId}`, ...message }) + "\n");
    }
    return { ok: true, state: "queued" };
  });
  let box!: PeerMessaging;
  const persist = vi.fn(() => {
    // Main extension uses fsync/rename; this harness checks ordering with a
    // synchronous mirror while the target transcript uses real async I/O.
    writeFileSync(journal, JSON.stringify(box.snapshot()));
  });
  const deps = { owner: () => "sender", api, active: () => active, persist };
  box = new PeerMessaging(deps);
  return { dir, journal, box, api, persist, submitted, stop: () => { active = false; }, reload: () => { const entries = JSON.parse(readFileSync(journal, "utf8")); box = new PeerMessaging(deps); box.restore(entries); return box; } };
}

describe("sender-owned peer-message delivery", () => {
  it("persists queued intent before transport and distinguishes saved delivery from read", async () => {
    const h = await fixture();
    const receipt = h.box.enqueue({ id: "recipient", kind: "question", message: "/literal question" });
    expect(receipt).toMatchObject({ state: "queued", replaceable: true });
    expect(h.api).not.toHaveBeenCalled();
    await h.box.flush();
    expect(h.box.status()).toEqual([expect.objectContaining({ state: "delivered", replaceable: false })]);
    expect(h.submitted).toHaveLength(1);
    await appendFile(join(h.dir, "recipient.jsonl"), JSON.stringify({ type: "custom", id: "read-entry", customType: AGENT_READ_ENTRY, data: { deliveryIds: [receipt.messageId] } }) + "\n");
    await h.box.flush();
    expect(h.box.status()).toEqual([expect.objectContaining({ state: "read" })]);
    expect(h.submitted).toHaveLength(1);
  });

  it("replaces an unsubmitted intent without submitting the old payload", async () => {
    const h = await fixture();
    const old = h.box.enqueue({ id: "recipient", kind: "notice", message: "obsolete" });
    const next = h.box.enqueue({ id: "recipient", kind: "notice", message: "current", replace: old.messageId });
    expect(h.box.status([old.messageId])[0]).toMatchObject({ supersededBy: next.messageId, replaceable: false });
    await h.box.flush();
    expect(h.submitted).toHaveLength(1);
    expect(JSON.stringify(h.submitted[0])).toContain("current");
    expect(JSON.stringify(h.submitted[0])).not.toContain("obsolete");
    expect(h.api.mock.calls.find(call => call[0] === "POST")![2]).toMatchObject({ wake: false });
  });

  it("never replaces/replays an opaque SDK submission, including after extension reload", async () => {
    const h = await fixture({ save: false });
    const old = h.box.enqueue({ id: "recipient", kind: "handoff", message: "already attempted" });
    await h.box.flush();
    expect(h.box.status()[0]).toMatchObject({ state: "queued", replaceable: false });
    expect(() => h.box.enqueue({ id: "recipient", kind: "handoff", message: "new", replace: old.messageId })).toThrow("unsubmitted");
    const replacement = h.reload();
    await replacement.flush();
    expect(h.submitted).toHaveLength(1);
    expect(replacement.status()[0]).toMatchObject({ state: "queued", replaceable: false });
  });

  it("retries only an explicit host acknowledgement that no SDK call was attempted", async () => {
    const h = await fixture();
    h.box.enqueue({ id: "recipient", kind: "question", message: "wait for compaction" });
    const original = h.api.getMockImplementation()!;
    let reject = true;
    h.api.mockImplementation(async (...args) => {
      if (args[0] === "POST" && reject) throw Object.assign(new Error("compacting"), { notSubmitted: true });
      return original(...args);
    });
    await h.box.flush();
    expect(h.submitted).toHaveLength(0);
    expect(h.box.status()[0]).toMatchObject({ state: "queued", replaceable: true });
    reject = false;
    await h.box.flush();
    expect(h.submitted).toHaveLength(1);
    expect(h.box.status()[0]).toMatchObject({ state: "delivered", replaceable: false });
  });

  it("enforces capacity without dropping unread intent and allows replacement at capacity", async () => {
    const h = await fixture();
    const first = h.box.enqueue({ id: "recipient", kind: "notice", message: "first" });
    for (let index = 1; index < 256; index++) h.box.enqueue({ id: "recipient", kind: "notice", message: String(index) });
    expect(() => h.box.enqueue({ id: "recipient", kind: "notice", message: "overflow" })).toThrow("256");
    h.box.enqueue({ id: "recipient", kind: "notice", message: "replacement", replace: first.messageId });
    expect(h.box.snapshot().filter(entry => !entry.supersededBy)).toHaveLength(256);
    expect(h.api).not.toHaveBeenCalled();
  });

  it("a durable unsent intent survives reload and sends once", async () => {
    const h = await fixture();
    h.box.enqueue({ id: "recipient", kind: "answer", message: "answer survives" });
    const restored = h.reload();
    await restored.flush(); await restored.flush();
    expect(h.submitted).toHaveLength(1);
    expect(restored.status()[0]).toMatchObject({ state: "delivered" });
  });

  it("one unavailable recipient does not block another; preserves per-target order", async () => {
    const h = await fixture({ failTarget: "broken" });
    h.box.enqueue({ id: "broken", kind: "question", message: "bad target" });
    const first = h.box.enqueue({ id: "working", kind: "notice", message: "first" });
    const second = h.box.enqueue({ id: "working", kind: "notice", message: "second" });
    await h.box.flush();
    expect(h.submitted.map(entry => entry.message.details.deliveryId)).toEqual([first.messageId, second.messageId]);
    expect(h.box.status()[0]).toMatchObject({ state: "queued" });
  });

  it("a pre-submission rejection cannot release an ACK learned through another path alias", async () => {
    const h = await fixture();
    const receipt = h.box.enqueue({ id: "recipient", kind: "notice", message: "immutable" });
    const entry = h.box.snapshot()[0];
    const input = { deliveryId: receipt.messageId, message: peerEnvelope("sender", entry) };
    let entered!: () => void; let release!: () => void;
    const starting = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const path = join(h.dir, "absent.jsonl");
    const first = new CompletionDelivery().deliver({ sessionId: "recipient", sessionFile: path }, input, async () => { entered(); await gate; throw new SubmissionNotAttempted("compacting"); }, () => true);
    await starting;
    const alias = join(h.dir, "saved-copy.jsonl");
    await writeFile(alias, [JSON.stringify({ type: "session", id: "recipient", version: 3 }), JSON.stringify({ type: "custom_message", id: "saved-entry", ...input.message }), ""].join("\n"));
    const never = vi.fn();
    expect(await new CompletionDelivery().deliver({ sessionId: "recipient", sessionFile: alias }, input, never, () => true)).toMatchObject({ state: "saved" });
    release(); await first;
    expect(await new CompletionDelivery().deliver({ sessionId: "recipient", sessionFile: path }, input, never, () => true)).toMatchObject({ state: "pending" });
    expect(never).not.toHaveBeenCalled();
  });

  it("does not submit if journaling fails; rolls back replacement", async () => {
    const h = await fixture();
    const first = h.box.enqueue({ id: "recipient", kind: "notice", message: "keep me" });
    h.persist.mockImplementation(() => { throw new Error("disk full"); });
    expect(() => h.box.enqueue({ id: "recipient", kind: "notice", message: "lost", replace: first.messageId })).toThrow("disk full");
    expect(h.box.status()).toEqual([expect.objectContaining({ messageId: first.messageId, replaceable: true })]);
    expect(h.api).not.toHaveBeenCalled();
  });

  it("rejects blank/unknown messages and cross-target or cross-kind replacement", async () => {
    const h = await fixture();
    for (const params of [{ id: "r", kind: "notice", message: " " }, { id: "r", kind: "system", message: "x" }, { id: "", kind: "notice", message: "x" }, { id: " recipient ", kind: "notice", message: "x" }, { id: "x".repeat(257), kind: "notice", message: "x" }]) expect(() => h.box.enqueue(params as any)).toThrow();
    const old = h.box.enqueue({ id: "r", kind: "notice", message: "original" });
    expect(() => h.box.enqueue({ id: "other", kind: "notice", message: "x", replace: old.messageId })).toThrow();
    expect(() => h.box.enqueue({ id: "r", kind: "task", message: "x", replace: old.messageId })).toThrow();
    expect(h.api).not.toHaveBeenCalled();
  });

  it("fails closed on malformed journals and inactive owners", async () => {
    const h = await fixture();
    expect(() => h.box.restore([{ deliveryId: "incomplete" }] as any)).toThrow("Invalid peer-message journal");
    h.stop();
    expect(() => h.box.enqueue({ id: "r", kind: "notice", message: "x" })).toThrow("unavailable");
  });
});

describe("fixed typed-message wire contract", () => {
  const request = { sessionId: "recipient", deliveryId: "12345678-1234-1234-1234-123456789abc", kind: "notice" as const, message: " /skill:literal\n<script>literal</script> ", wake: false };
  it("host and independently installed extension generate exactly the same envelope", () => {
    const peer: PeerMessage = { deliveryId: request.deliveryId, targetId: request.sessionId, kind: request.kind, text: request.message, state: "queued" };
    expect(peerEnvelope("authenticated-owner", peer)).toEqual(agentMessage("authenticated-owner", request));
    expect(parseAgentMessageRequest(request)).toEqual(request);
  });
  it.each(["senderSessionId", "customType", "role", "details", "display", "presentation", "origin"])("rejects caller-supplied %s", field => {
    expect(parseAgentMessageRequest({ ...request, [field]: "forged" })).toBeUndefined();
  });
  it.each([null, [], {}, { ...request, wake: "true" }, { ...request, kind: "system" }, { ...request, message: " " }, { ...request, message: "x".repeat(100_001) }, { ...request, deliveryId: "-".repeat(36) }, { ...request, sessionId: " recipient " }])("rejects malformed request %#", body => {
    expect(parseAgentMessageRequest(body)).toBeUndefined();
  });
});
