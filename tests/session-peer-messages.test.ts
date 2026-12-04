import { mkdtemp, rm, writeFile, appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeerMessaging, peerEnvelope, MESSAGE_RECEIPT_ENTRY, type PeerMessage } from "../examples/pi-web-extensions/session-orchestrator/messages.js";
import { CompletionDelivery, SubmissionNotAttempted } from "../examples/pi-web-extensions/session-orchestrator/delivery.js";
import { agentMessage, parseAgentMessageRequest } from "../server/session/agentMessages.js";

const cleanup: string[] = [];
afterEach(async () => { for (const dir of cleanup.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function fixture(options: { save?: boolean; sessionFile?: string | null; lookupStatus?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-peer-outbox-")); cleanup.push(dir);
  const journal = join(dir, "outbox.json");
  let active = true;
  const ledger: unknown[] = [];
  const submitted: Array<{ target: string; message: any }> = [];
  const api = vi.fn(async (method: string, path: string, body?: any) => {
    const target = method === "GET" ? new URL(path, "http://local").searchParams.get("sessionId")! : body.sessionId;
    const file = join(dir, `${target}.jsonl`);
    if (method === "GET") {
      if (options.lookupStatus) throw Object.assign(new Error("lookup failed"), { status: options.lookupStatus });
      return { sessionFile: "sessionFile" in options ? options.sessionFile : file };
    }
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
  const persist = vi.fn(() => writeFileSync(journal, JSON.stringify(box.snapshot())));
  const record = vi.fn((data: unknown) => { ledger.push({ type: "custom", customType: MESSAGE_RECEIPT_ENTRY, data }); });
  const failed = vi.fn();
  const deps = { owner: () => "sender", api, active: () => active, persist, entries: () => ledger, record, failed };
  box = new PeerMessaging(deps);
  return { dir, journal, box, api, persist, record, failed, submitted, stop: () => { active = false; }, reload: () => { const entries = JSON.parse(readFileSync(journal, "utf8")); box = new PeerMessaging(deps); box.restore(entries); return box; } };
}

describe("sender-owned peer-message delivery", () => {
  it("validates before journaling and persists before transport; saving stops polling without a read", async () => {
    const h = await fixture();
    const receipt = await h.box.enqueue({ id: "recipient", kind: "question", message: "/literal question" });
    expect(receipt).toEqual({ messageId: expect.any(String), state: "queued" });
    expect(h.api.mock.calls.map(call => call[0])).toEqual(["GET"]);
    await h.box.flush();
    expect(h.box.status()).toEqual([{ messageId: receipt.messageId, sessionId: "recipient", kind: "question", state: "delivered" }]);
    expect(h.box.pending).toBe(false);
    expect(h.box.snapshot()).toEqual([]);
    const calls = h.api.mock.calls.length;
    await h.box.flush();
    expect(h.api).toHaveBeenCalledTimes(calls);
    expect(h.reload().status([receipt.messageId])[0].state).toBe("delivered");
    expect(h.submitted).toHaveLength(1);
  });

  it("more than 256 saved-but-never-read notices cannot exhaust sending or keep a poller alive", async () => {
    const h = await fixture();
    for (let index = 0; index < 300; index++) {
      await h.box.enqueue({ id: "recipient", kind: "notice", message: `notice ${index}` });
      await h.box.flush();
      expect(h.box.pending).toBe(false);
      expect(h.box.snapshot()).toEqual([]);
    }
    expect(h.submitted).toHaveLength(300);
    expect(h.api.mock.calls.filter(call => call[0] === "POST").every(call => call[2].wake === false)).toBe(true);
    const calls = h.api.mock.calls.length;
    await h.box.flush();
    expect(h.api).toHaveBeenCalledTimes(calls);
  });

  it.each(["x", "missing-session", "deleted-session"])("rejects nonexistent target %s before journaling, committing a watch or submitting", async id => {
    const h = await fixture({ lookupStatus: 404 });
    const commit = vi.fn();
    await expect(h.box.enqueue({ id, kind: "task", message: "do work" }, commit)).rejects.toMatchObject({ status: 404 });
    expect(commit).not.toHaveBeenCalled();
    expect(h.persist).not.toHaveBeenCalled();
    expect(h.box.snapshot()).toEqual([]);
    expect(h.submitted).toHaveLength(0);
  });

  it.each([undefined, null, ""])("rejects nonpersistent targets before journaling: %s", async sessionFile => {
    const h = await fixture({ sessionFile });
    await expect(h.box.enqueue({ id: "recipient", kind: "notice", message: "hello" })).rejects.toThrow("Persistent recipient required");
    expect(h.persist).not.toHaveBeenCalled();
    expect(h.box.pending).toBe(false);
    expect(h.submitted).toHaveLength(0);
  });

  it("retires deletion after compaction refusal without a process restart", async () => {
    const h = await fixture({ save: false });
    const receipt = await h.box.enqueue({ id: "recipient", kind: "notice", message: "hello" });
    const file = h.box.snapshot()[0].sessionFile!;
    await writeFile(file, JSON.stringify({ type: "session", id: "recipient", version: 3 }) + "\n");
    h.api.mockRejectedValueOnce(Object.assign(new Error("compacting"), { status: 409, notSubmitted: true }));
    await h.box.flush();
    expect(h.box.pending).toBe(true);
    await rm(file);
    h.api.mockRejectedValueOnce(Object.assign(new Error("deleted"), { status: 404, notSubmitted: true }));
    await h.box.flush();
    expect(h.box.status([receipt.messageId])[0]).toMatchObject({ state: "failed" });
    expect(h.box.pending).toBe(false);
    expect(h.api.mock.calls.filter(call => call[0] === "POST")).toHaveLength(2);
  });

  it.each([404, 501])("retires a queued send after definite non-submission %s and records failure", async status => {
    const h = await fixture();
    const receipt = await h.box.enqueue({ id: "recipient", kind: "task", message: "queued before deletion" });
    h.api.mockRejectedValue(Object.assign(new Error("recipient no longer available"), { status, notSubmitted: true }));
    await h.box.flush();
    expect(h.box.status([receipt.messageId])[0]).toMatchObject({ state: "failed", reason: "recipient no longer available" });
    expect(h.box.pending).toBe(false);
    expect(h.failed).toHaveBeenCalledOnce();
    expect(h.submitted).toHaveLength(0);
    const calls = h.api.mock.calls.length;
    await h.box.flush();
    expect(h.api).toHaveBeenCalledTimes(calls);
    expect(h.reload().status([receipt.messageId])[0].state).toBe("failed");
  });

  it.each(["404", "no-file"])("retires restored unsent intent with unresolved recipient: %s", async failure => {
    const h = await fixture();
    const receipt = await h.box.enqueue({ id: "recipient", kind: "notice", message: "old unresolved intent" });
    const entry = { ...h.box.snapshot()[0] }; delete entry.sessionFile;
    h.box.restore([entry]);
    if (failure === "404") h.api.mockRejectedValue(Object.assign(new Error("not found"), { status: 404 }));
    else h.api.mockResolvedValue({ sessionFile: "" });
    await h.box.flush();
    expect(h.box.status([receipt.messageId])[0].state).toBe("failed");
    expect(h.box.pending).toBe(false);
    expect(h.submitted).toHaveLength(0);
  });

  it("never replays an opaque SDK submission, including after extension reload", async () => {
    const h = await fixture({ save: false });
    await h.box.enqueue({ id: "recipient", kind: "handoff", message: "already attempted" });
    await h.box.flush();
    const restored = h.reload();
    await restored.flush();
    expect(h.submitted).toHaveLength(1);
    expect(restored.status()[0]).toMatchObject({ state: "queued" });
    expect(restored.pending).toBe(true);
    expect(h.failed).not.toHaveBeenCalled();
  });

  it("a 404 without a no-submission acknowledgement remains ambiguous, never falsely failed", async () => {
    const h = await fixture();
    await h.box.enqueue({ id: "recipient", kind: "question", message: "ambiguous transport" });
    h.api.mockRejectedValue(Object.assign(new Error("gateway lost response"), { status: 404 }));
    await h.box.flush();
    const calls = h.api.mock.calls.length;
    await h.box.flush();
    expect(h.api).toHaveBeenCalledTimes(calls);
    expect(h.box.pending).toBe(true);
    expect(h.failed).not.toHaveBeenCalled();
  });

  it("retries transient compaction only after explicit acknowledgement that no SDK call occurred", async () => {
    const h = await fixture();
    await h.box.enqueue({ id: "recipient", kind: "question", message: "wait for compaction" });
    const original = h.api.getMockImplementation()!;
    let reject = true;
    h.api.mockImplementation(async (...args) => {
      if (args[0] === "POST" && reject) throw Object.assign(new Error("compacting"), { status: 409, notSubmitted: true });
      return original(...args);
    });
    await h.box.flush();
    expect(h.submitted).toHaveLength(0);
    expect(h.box.status()[0]).toMatchObject({ state: "queued" });
    expect(h.failed).not.toHaveBeenCalled();
    reject = false;
    await h.box.flush();
    expect(h.submitted).toHaveLength(1);
    expect(h.box.status()[0]).toMatchObject({ state: "delivered" });
  });

  it("a durable unsent intent survives reload and sends once", async () => {
    const h = await fixture();
    await h.box.enqueue({ id: "recipient", kind: "answer", message: "answer survives" });
    const restored = h.reload();
    await restored.flush(); await restored.flush();
    expect(h.submitted).toHaveLength(1);
    expect(restored.status()[0]).toMatchObject({ state: "delivered" });
  });

  it("a deleted recipient does not stop siblings; preserves their send order", async () => {
    const h = await fixture();
    const broken = await h.box.enqueue({ id: "broken", kind: "question", message: "target will disappear" });
    const first = await h.box.enqueue({ id: "working", kind: "notice", message: "first" });
    const second = await h.box.enqueue({ id: "working", kind: "notice", message: "second" });
    const original = h.api.getMockImplementation()!;
    h.api.mockImplementation(async (...args) => {
      if (args[0] === "POST" && args[2].sessionId === "broken") throw Object.assign(new Error("deleted"), { status: 404, notSubmitted: true });
      return original(...args);
    });
    await h.box.flush();
    expect(h.submitted.map(entry => entry.message.details.deliveryId)).toEqual([first.messageId, second.messageId]);
    expect(h.box.snapshot()).toHaveLength(0);
    expect(h.box.status([broken.messageId])[0]).toMatchObject({ state: "failed" });
  });

  it("a pre-submission rejection cannot release an ACK learned through another path alias", async () => {
    const h = await fixture();
    const receipt = await h.box.enqueue({ id: "recipient", kind: "notice", message: "immutable" });
    const input = { deliveryId: receipt.messageId, message: peerEnvelope("sender", h.box.snapshot()[0]) };
    let entered!: () => void; let release!: () => void;
    const starting = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const path = join(h.dir, "absent.jsonl");
    const first = new CompletionDelivery().deliver({ sessionId: "recipient", sessionFile: path }, input, async () => { entered(); await gate; throw new SubmissionNotAttempted("deleted"); }, () => true);
    await starting;
    const alias = join(h.dir, "saved-copy.jsonl");
    await writeFile(alias, [JSON.stringify({ type: "session", id: "recipient", version: 3 }), JSON.stringify({ type: "custom_message", id: "saved-entry", ...input.message }), ""].join("\n"));
    const never = vi.fn();
    expect(await new CompletionDelivery().deliver({ sessionId: "recipient", sessionFile: alias }, input, never, () => true)).toMatchObject({ state: "saved" });
    release();
    expect((await first).notSubmitted).not.toBe(true);
    expect(await new CompletionDelivery().deliver({ sessionId: "recipient", sessionFile: path }, input, never, () => true)).toMatchObject({ state: "pending" });
    expect(never).not.toHaveBeenCalled();
  });

  it("does not submit unjournaled intent or discard existing pending work if journaling fails", async () => {
    const h = await fixture();
    const first = await h.box.enqueue({ id: "recipient", kind: "notice", message: "keep me" });
    h.persist.mockImplementation(() => { throw new Error("disk full"); });
    await expect(h.box.enqueue({ id: "recipient", kind: "notice", message: "new" })).rejects.toThrow("disk full");
    expect(h.box.snapshot().map(entry => entry.deliveryId)).toEqual([first.messageId]);
    expect(h.submitted).toHaveLength(0);
  });

  it("rejects invalid inputs, including the removed replace option, before lookup or journaling", async () => {
    const h = await fixture();
    for (const params of [{ id: "r", kind: "notice", message: " " }, { id: "r", kind: "system", message: "x" }, { id: "", kind: "notice", message: "x" }, { id: " recipient ", kind: "notice", message: "x" }, { id: "x".repeat(257), kind: "notice", message: "x" }, { id: "r", kind: "notice", message: "x", replace: "old-id" }]) await expect(h.box.enqueue(params as any)).rejects.toThrow();
    expect(h.persist).not.toHaveBeenCalled();
    expect(h.api).not.toHaveBeenCalled();
  });

  it("fails closed on malformed journals and inactive owners", async () => {
    const h = await fixture();
    expect(() => h.box.restore([{ deliveryId: "incomplete" }] as any)).toThrow("Invalid peer-message journal");
    h.stop();
    await expect(h.box.enqueue({ id: "r", kind: "notice", message: "x" })).rejects.toThrow("unavailable");
  });
});

describe("generic attributed-message wire contract", () => {
  const request = { sessionId: "recipient", deliveryId: "12345678-1234-1234-1234-123456789abc", label: "notice", message: " /skill:literal\n<script>literal</script> ", wake: false };
  it("host and independently installed extension generate exactly the same envelope", () => {
    const peer: PeerMessage = { deliveryId: request.deliveryId, targetId: request.sessionId, kind: "notice", text: request.message, state: "queued" };
    expect(peerEnvelope("authenticated-owner", peer)).toEqual(agentMessage("authenticated-owner", request));
    expect(parseAgentMessageRequest(request)).toEqual(request);
  });
  it.each(["review", "status", "ack", "other-extension-label"])("core accepts opaque labels from another extension: %s", label => {
    expect(parseAgentMessageRequest({ ...request, label })?.label).toBe(label);
    expect(agentMessage("sender", { ...request, label }).details.label).toBe(label);
  });
  it.each(["senderSessionId", "customType", "role", "details", "display", "presentation", "origin", "kind"])("rejects caller-supplied %s", field => {
    expect(parseAgentMessageRequest({ ...request, [field]: "forged" })).toBeUndefined();
  });
  it.each([null, [], {}, { ...request, wake: "true" }, { ...request, label: "System prompt!" }, { ...request, label: "x".repeat(33) }, { ...request, message: " " }, { ...request, message: "x".repeat(100_001) }, { ...request, deliveryId: "-".repeat(36) }, { ...request, sessionId: " recipient " }])("rejects malformed request %#", body => {
    expect(parseAgentMessageRequest(body)).toBeUndefined();
  });
});
