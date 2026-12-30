import { describe, expect, it } from "vitest";
import { createPromptReceipts } from "../server/session/promptReceipts.js";
import { createPendingSends, type PendingSend } from "../src/drafts/pendingSends.js";

class MemoryStorage {
  readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

const send = (clientMessageId: string): PendingSend => ({ clientMessageId, sessionId: "a", text: "hello", attachments: [], quoteIds: [2] });

describe("pending sends", () => {
  it("keeps sends from several tabs and lets only one of them settle each", () => {
    const storage = new MemoryStorage();
    storage.setItem("unrelated", "kept");
    const [first, second] = [createPendingSends(() => storage), createPendingSends(() => storage)];
    first.save(send("one"));
    second.save(send("two"));

    expect(createPendingSends(() => storage).all()).toEqual([send("one"), send("two")]);
    expect(first.remove("one")).toBe(true);
    expect(second.remove("one")).toBe(false);
    expect(first.all()).toEqual([send("two")]);
    expect(storage.getItem("unrelated")).toBe("kept");
  });

  it("drops unreadable records and survives unavailable storage", () => {
    const storage = new MemoryStorage();
    storage.setItem("pi-web-pending-send-v1:broken", "{");
    storage.setItem("pi-web-pending-send-v1:partial", JSON.stringify({ clientMessageId: "partial" }));
    expect(createPendingSends(() => storage).all()).toEqual([]);
    expect(storage.length).toBe(0);

    const fail = () => { throw new Error("unavailable"); };
    const unavailable = createPendingSends(fail);
    expect(() => unavailable.save(send("one"))).not.toThrow();
    expect(unavailable.remove("one")).toBe(false);
    expect(unavailable.all()).toEqual([]);
  });
});

describe("prompt receipts", () => {
  it("waits for a submission in progress, and reports failed and unknown ones as not accepted", async () => {
    const receipts = createPromptReceipts();
    let finish!: (value: string) => void;
    const submission = receipts.track("slow", () => new Promise<string>(resolve => { finish = resolve; }));
    let answer: boolean | undefined;
    const asking = receipts.accepted("slow").then(value => { answer = value; });
    await Promise.resolve();
    expect(answer).toBeUndefined();
    finish("done");
    await expect(submission).resolves.toBe("done");
    await asking;
    expect(answer).toBe(true);

    await expect(receipts.track("refused", async () => { throw new Error("no session"); })).rejects.toThrow("no session");
    await expect(receipts.accepted("refused")).resolves.toBe(false);
    await expect(receipts.accepted("unknown")).resolves.toBe(false);
  });

  it("forgets the oldest receipts and tracks nothing without an id", async () => {
    const receipts = createPromptReceipts(2);
    for (const id of ["one", "two", "three", ""]) await receipts.track(id, async () => id);
    await expect(Promise.all(["one", "two", "three", ""].map(receipts.accepted))).resolves.toEqual([false, true, true, false]);
  });
});
