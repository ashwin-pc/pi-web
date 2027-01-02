import { beforeAll, describe, expect, it, vi } from "vitest";
import { createPromptReceipts } from "../server/session/promptReceipts.js";
import { createPendingSends, type PendingSend } from "../src/drafts/pendingSends.js";
import { createSendRecovery, putInFront } from "../src/drafts/sendRecovery.js";
import { createSessionDraftStore } from "../src/drafts/sessionDraftStore.js";

class MemoryStorage {
  readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

beforeAll(() => {
  vi.stubGlobal("window", {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => undefined,
  });
});

const file = { type: "file" as const, id: "file-1", name: "notes.txt", mediaType: "text/plain", bytes: 5, path: "/tmp/notes.txt", contentUrl: "/api/attachments/file-1" };
const message = { clientMessageId: "one", sessionId: "a", text: "hello", attachments: [file], quoteIds: [2] };
const send = (clientMessageId: string): PendingSend => ({ ...message, clientMessageId, sentAt: 1 });

describe("pending sends", () => {
  it("keeps the sends of several tabs apart from each other and from other data", () => {
    const storage = new MemoryStorage();
    storage.setItem("unrelated", "kept");
    const [first, second] = [createPendingSends(() => storage), createPendingSends(() => storage)];
    first.save(send("one"));
    second.save(send("two"));

    expect(createPendingSends(() => storage).all()).toEqual([send("one"), send("two")]);
    first.remove("one");
    expect(second.get("one")).toBeUndefined();
    expect(first.all()).toEqual([send("two")]);
    expect(storage.getItem("unrelated")).toBe("kept");
  });

  it("drops unreadable records and survives unavailable storage", () => {
    const storage = new MemoryStorage();
    storage.setItem("pi-web-pending-send-v1:broken", "{");
    storage.setItem("pi-web-pending-send-v1:partial", JSON.stringify({ clientMessageId: "partial" }));
    expect(createPendingSends(() => storage).all()).toEqual([]);
    expect(storage.length).toBe(0);

    const unavailable = createPendingSends(() => { throw new Error("unavailable"); });
    expect(() => { unavailable.save(send("one")); unavailable.remove("one"); }).not.toThrow();
    expect(unavailable.get("one")).toBeUndefined();
    expect(unavailable.all()).toEqual([]);
  });
});

/** A browser: storage and locks are shared by its tabs, and the server answers all of them. */
function browser({ withLocks = true } = {}) {
  const storage = new MemoryStorage();
  const held = new Map<string, Promise<unknown>>();
  const locks = { request: (name: string, use: () => unknown) => {
    const turn = (held.get(name) ?? Promise.resolve()).then(use);
    held.set(name, turn.catch(() => undefined));
    return turn;
  } } as unknown as LockManager;
  let answer: () => Promise<Response> = async () => { throw new TypeError("offline"); };
  vi.stubGlobal("fetch", vi.fn(() => answer()));
  return {
    pendingSends: createPendingSends(() => storage),
    serverSays(accepted: boolean | undefined) {
      answer = async () => { if (accepted === undefined) throw new TypeError("offline"); return Response.json({ ok: true, accepted }); };
    },
    /** A page that is gone no longer holds its locks. */
    closePages() { held.clear(); },
    openPage() {
      const drafts = createSessionDraftStore(storage);
      const confirm = vi.fn();
      const recovery = createSendRecovery({
        pendingSends: createPendingSends(() => storage), drafts, headers: () => ({}), confirm, locks: withLocks ? locks : undefined,
        restore: (unsent, newerDraft) => {
          const draft = drafts.get(unsent.sessionId);
          drafts.update(unsent.sessionId, {
            text: newerDraft === "keep-both" ? putInFront(unsent.text, draft.text) : draft.text || unsent.text,
            attachments: [...unsent.attachments, ...draft.attachments],
          }, true);
        },
      });
      recovery.withdraw();
      return { drafts, recovery, confirm };
    },
  };
}
const never = () => new Promise<Response>(() => undefined);
const offline = async () => { throw new TypeError("Failed to fetch"); };

describe("send recovery", () => {
  it("forgets a send the server answered, and restores one it refused", async () => {
    const tabs = browser();
    const page = tabs.openPage();
    await page.recovery.track(message, async () => new Response());
    expect(page.drafts.get("a").text).toBe("");
    await expect(page.recovery.track(message, async () => new Response("no session", { status: 404 }))).rejects.toThrow("no session");
    expect(page.drafts.get("a")).toMatchObject({ text: "hello", attachments: [file] });
    expect(tabs.pendingSends.all()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([['{"submitted":false}', true], ['{"submitted":"false"}', false], ['Gateway error', false]] as const)(
    "restores later sends without losing the distinction between refusal and uncertainty: %s",
    async (body, notSubmitted) => {
      const tabs = browser();
      const page = tabs.openPage();
      const sent = page.recovery.track(message, async () => new Response(body, { status: 409 }));
      await expect(sent).rejects.toMatchObject({ message: body, notSubmitted });
      expect(page.drafts.get("a")).toMatchObject({ text: "hello", attachments: [file] });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each([[true, ""], [false, "hello"]])("asks when only the answer was lost: accepted=%s", async (accepted, text) => {
    const tabs = browser();
    tabs.serverSays(accepted);
    const page = tabs.openPage();
    const tracked = page.recovery.track(message, offline);
    if (accepted) await tracked; else await expect(tracked).rejects.toThrow("Failed to fetch");
    expect(page.drafts.get("a").text).toBe(text);
    expect(tabs.pendingSends.all()).toEqual([]);
  });

  it.each([true, false])("settles a send whose page is gone: accepted=%s", async (accepted) => {
    const tabs = browser();
    void tabs.openPage().recovery.track(message, never);
    tabs.closePages();
    tabs.serverSays(accepted);
    const next = tabs.openPage();
    await next.recovery.settle();
    expect(next.drafts.get("a").text).toBe(accepted ? "" : "hello");
    expect(next.confirm).toHaveBeenCalledTimes(accepted ? 1 : 0);
    expect(tabs.pendingSends.all()).toEqual([]);
  });

  it.each([true, false])("leaves a send alone while the page that sent it is waiting: web locks=%s", async (withLocks) => {
    vi.useFakeTimers();
    try {
      const tabs = browser({ withLocks });
      const first = tabs.openPage();
      let answer!: (response: Response) => void;
      const sending = first.recovery.track(message, () => new Promise((resolve) => { answer = resolve; }));
      // The server has not seen the message yet, so asking now would give the wrong answer.
      tabs.serverSays(false);
      const second = tabs.openPage();
      const settling = second.recovery.settle();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(fetch).not.toHaveBeenCalled();
      expect(second.drafts.get("a").text).toBe("");

      answer(new Response());
      await sending;
      await vi.advanceTimersByTimeAsync(120_000);
      await settling;
      expect(fetch).not.toHaveBeenCalled();
      expect(second.drafts.get("a").text).toBe("");
    } finally { vi.useRealTimers(); }
  });

  it("without web locks, settles at once when the sending page said it was leaving, and later when it crashed", async () => {
    vi.useFakeTimers();
    try {
      const tabs = browser({ withLocks: false });
      const first = tabs.openPage();
      void first.recovery.track(message, never);
      first.recovery.leave();
      tabs.serverSays(false);
      const next = tabs.openPage();
      await next.recovery.settle();
      expect(next.drafts.get("a").text).toBe("hello");

      next.drafts.discard("a");
      void tabs.openPage().recovery.track(message, never);
      const later = tabs.openPage();
      const settling = later.recovery.settle();
      await vi.advanceTimersByTimeAsync(110_000);
      expect(later.drafts.get("a").text).toBe("");
      await vi.advanceTimersByTimeAsync(10_000);
      await settling;
      expect(later.drafts.get("a").text).toBe("hello");
    } finally { vi.useRealTimers(); }
  });

  it("does not restore a send that turns out to be settled once the server has answered", async () => {
    const tabs = browser();
    void tabs.openPage().recovery.track(message, never);
    tabs.closePages();
    const next = tabs.openPage();
    vi.stubGlobal("fetch", async () => {
      tabs.pendingSends.remove(message.clientMessageId);
      return Response.json({ ok: true, accepted: false });
    });
    await next.recovery.settle();
    expect(next.drafts.get("a").text).toBe("");
  });

  it("lets only one of several pages restore an abandoned send", async () => {
    const tabs = browser();
    void tabs.openPage().recovery.track({ ...message, attachments: [] }, never);
    tabs.closePages();
    tabs.serverSays(false);
    const pages = [tabs.openPage(), tabs.openPage()];
    await Promise.all(pages.map(({ recovery }) => recovery.settle()));
    expect(tabs.openPage().drafts.get("a").text).toBe("hello");
  });

  it.each([true, false])("parts restored text from a newer draft once the server can be asked: accepted=%s", async (accepted) => {
    const tabs = browser();
    void tabs.openPage().recovery.track(message, never);
    tabs.closePages();
    const offlinePage = tabs.openPage();
    offlinePage.drafts.update("a", { text: "newer" }, true);
    await offlinePage.recovery.settle();
    expect(offlinePage.drafts.get("a").text).toBe("hello\n\nnewer");

    tabs.serverSays(accepted);
    const next = tabs.openPage();
    expect(next.drafts.get("a")).toMatchObject({ text: "newer", attachments: [] });
    await next.recovery.settle();
    expect(next.drafts.get("a").text).toBe(accepted ? "newer" : "hello\n\nnewer");
    expect(tabs.pendingSends.all()).toEqual([]);
  });

  it("keeps restored text that the user has edited", async () => {
    const tabs = browser();
    const page = tabs.openPage();
    await expect(page.recovery.track(message, offline)).rejects.toThrow();
    page.drafts.update("a", { text: "hello, edited" }, true);
    tabs.serverSays(true);
    const next = tabs.openPage();
    await next.recovery.settle();
    expect(next.drafts.get("a").text).toBe("hello, edited");
    expect(tabs.pendingSends.all()).toEqual([]);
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

  it("takes back an acceptance when the agent turns the prompt down afterwards", async () => {
    const receipts = createPromptReceipts();
    await receipts.track("one", async () => undefined);
    await expect(receipts.accepted("one")).resolves.toBe(true);
    receipts.reject("one");
    receipts.reject("unknown");
    await expect(receipts.accepted("one")).resolves.toBe(false);
    await expect(receipts.accepted("unknown")).resolves.toBe(false);
  });

  it("forgets the oldest receipts and tracks nothing without an id", async () => {
    const receipts = createPromptReceipts(2);
    for (const id of ["one", "two", "three", ""]) await receipts.track(id, async () => id);
    await expect(Promise.all(["one", "two", "three", ""].map(receipts.accepted))).resolves.toEqual([false, true, true, false]);
  });
});
