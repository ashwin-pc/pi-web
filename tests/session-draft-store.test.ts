import { beforeAll, describe, expect, it, vi } from "vitest";
import { createSessionDraftStore } from "../src/drafts/sessionDraftStore.js";

class MemoryStorage {
  readonly values = new Map<string, string>();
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

const quote = { id: 3, quote: "excerpt", question: "why?", sourceMessageId: "message", startOffset: 1, endOffset: 8 };
const attachment = { type: "file" as const, id: "file-1", name: "draft.png", mediaType: "image/png", bytes: 12, path: "/tmp/draft.png", contentUrl: "/api/attachments/file-1" };

describe("session draft store", () => {
  it("binds each visible composer text and target through another tab edits, cancellation and reload", () => {
    const shared = new MemoryStorage(), tabA = new MemoryStorage(), tabB = new MemoryStorage();
    const a = createSessionDraftStore(shared, tabA);
    a.update("session", { text: "A unsent draft" }, true);
    const b = createSessionDraftStore(shared, tabB);
    b.stageEdit("session", { sessionId: "session", reference: "B-target" }, "B replacement");
    expect(a.get("session")).toMatchObject({ text: "A unsent draft" });
    expect(a.get("session").editing).toBeUndefined();
    a.stageEdit("session", { sessionId: "session", reference: "A-target" }, "A replacement");
    b.cancelEdit("session");
    expect(a.get("session")).toMatchObject({ text: "A replacement", editing: { target: { reference: "A-target" }, previousText: "A unsent draft" } });
    const reloadA = createSessionDraftStore(shared, tabA);
    expect(reloadA.get("session")).toMatchObject({ text: "A replacement", editing: { target: { reference: "A-target" }, previousText: "A unsent draft" } });
    reloadA.cancelEdit("session");
    expect(reloadA.get("session").text).toBe("A unsent draft");
    expect(reloadA.get("session").editing).toBeUndefined();
  });
  it("keeps replacement ownership and the unsent draft through reload and cancellation", () => {
    const storage = new MemoryStorage(), tab = new MemoryStorage(), store = createSessionDraftStore(storage, tab);
    store.update("a", { text: "unsent" }, true);
    store.stageEdit("a", { sessionId: "a", reference: "opaque" }, "original");
    const reopened = createSessionDraftStore(storage, tab);
    expect(reopened.get("a")).toMatchObject({ text: "original", editing: { target: { sessionId: "a", reference: "opaque" }, previousText: "unsent" } });
    expect(reopened.get("b").editing).toBeUndefined();
    reopened.update("a", { text: "revised" }, true);
    reopened.cancelEdit("a");
    expect(reopened.get("a").text).toBe("unsent");
    expect(reopened.get("a").editing).toBeUndefined();
  });
  it("keeps ordinary drafts shared and never stores staged edit semantics in shared storage", () => {
    const shared = new MemoryStorage(), a = createSessionDraftStore(shared, new MemoryStorage()), b = createSessionDraftStore(shared, new MemoryStorage());
    a.update("a", { text: "Shared draft" }, true);
    expect(b.get("a").text).toBe("Shared draft");
    a.stageEdit("a", { sessionId: "a", reference: "private-target" }, "Private replacement");
    expect(b.get("a").text).toBe("Shared draft");
    expect(b.get("a").editing).toBeUndefined();
    expect(shared.getItem("pi-web-session-drafts-v1")).not.toContain("private-target");
    b.update("a", { text: "Other tab normal draft" }, true);
    expect(a.get("a").text).toBe("Private replacement");
    a.update("a", { text: "Still private" }, true);
    expect(b.get("a").text).toBe("Other tab normal draft");
    a.cancelEdit("a");
    expect(a.get("a").text).toBe("Shared draft");
    b.update("a", { text: "Shared again" }, true);
    expect(a.get("a").text).toBe("Shared again");
  });
  it('never enables destructive Send from shared storage or rewrites tab edits while typing an ordinary draft', () => {
    const shared = new MemoryStorage(), tab = new MemoryStorage();
    shared.setItem('pi-web-session-drafts-v1', JSON.stringify({ version: 1, sessions: { a: {
      text: 'ordinary', editing: { target: { sessionId: 'a', reference: 'untrusted' }, previousText: 'earlier' },
    } } }));
    const store = createSessionDraftStore(shared, tab);
    expect(store.get('a').editing).toBeUndefined();
    store.update('a', { text:'ordinary typing' }, true);
    expect(tab.values.size).toBe(0);
  });
  it("keeps edit ownership in memory when sessionStorage is absent or throws", () => {
    for (const tab of [undefined, { getItem() { throw new Error("unavailable"); }, setItem() { throw new Error("unavailable"); }, removeItem() {} }]) {
      const shared = new MemoryStorage(), store = createSessionDraftStore(shared, tab);
      store.update("a", { text: "Unsent" }, true);
      store.stageEdit("a", { sessionId: "a", reference: "owned" }, "Replacement");
      const other = createSessionDraftStore(shared, undefined);
      other.update("a", { text: "External" }, true);
      expect(store.get("a").editing?.target.reference).toBe("owned");
      expect(store.get("a").text).toBe("Replacement");
      store.cancelEdit("a");
      expect(store.get("a").text).toBe("Unsent");
    }
  });
  it("rejects edit targets owned by another session without changing the draft", () => {
    const store = createSessionDraftStore(new MemoryStorage());
    store.update("a", { text: "safe" }, true);
    expect(() => store.stageEdit("a", { sessionId: "b", reference: "opaque" }, "wrong")).toThrow();
    expect(store.get("a").text).toBe("safe");
  });
  it('retains native recovery without text, then clears only its receipt field without overwriting another tab', () => {
    const storage = new MemoryStorage(), first = createSessionDraftStore(storage), other = createSessionDraftStore(storage);
    first.update('native', { pendingSubmission: { id: 'owned', text: 'recover this' } });
    other.update('native', { text: 'a newer editor draft' }, true);
    other.update('unrelated', { text: 'other tab stays intact' }, true);
    first.flush();
    const reopened = createSessionDraftStore(storage);
    expect(reopened.get('native')).toMatchObject({ text: 'a newer editor draft', pendingSubmission: { id: 'owned', text: 'recover this' } });
    reopened.update('native', { pendingSubmission: undefined }, true);
    expect(reopened.get('native').text).toBe('a newer editor draft');
    expect(reopened.get('native').pendingSubmission).toBeUndefined();
    expect(reopened.get('unrelated').text).toBe('other tab stays intact');
    reopened.update('pending-only', { pendingSubmission: { id: 'pending', text: 'not automatically sent' } }, true);
    expect(createSessionDraftStore(storage).get('pending-only').pendingSubmission?.text).toBe('not automatically sent');
  });
  it("migrates global text once and session-owned attachments and quotes", () => {
    const storage = new MemoryStorage();
    storage.setItem("pi-web-composer-draft", "legacy text");
    storage.setItem("pi-web-composer-attachments-v1", JSON.stringify({ sessionId: "b", attachments: [attachment] }));
    storage.setItem("pi-web-quote-reply-drafts-v1", JSON.stringify({ b: [quote] }));

    const store = createSessionDraftStore(storage);
    store.attachInitialSession("a");

    expect(store.get("a").text).toBe("legacy text");
    expect(store.get("b")).toMatchObject({ attachments: [attachment], quoteReplies: [quote] });
    expect(storage.getItem("pi-web-composer-draft")).toBeNull();
    expect(storage.getItem("pi-web-composer-attachments-v1")).toBeNull();
    expect(storage.getItem("pi-web-quote-reply-drafts-v1")).toBeNull();
  });

  it.each([
    "null",
    "[]",
    JSON.stringify({ "session-a": "invalid" }),
    JSON.stringify({ "session-a": [{ ...quote, id: "invalid" }] }),
  ])("preserves structurally invalid legacy quote records through initialization and flush: %s", (legacyValue) => {
    const storage = new MemoryStorage();
    storage.setItem("pi-web-quote-reply-drafts-v1", legacyValue);

    const store = createSessionDraftStore(storage);
    store.attachInitialSession("a");
    store.update("a", { text: "safe edit" }, true);

    expect(storage.getItem("pi-web-quote-reply-drafts-v1")).toBe(legacyValue);
    expect(storage.getItem("pi-web-quote-reply-drafts-v1-malformed-backup")).toBe(legacyValue);
  });

  it("preserves an entire legacy attachment record when any element is invalid", () => {
    const storage = new MemoryStorage();
    const legacyValue = JSON.stringify({ sessionId: "b", attachments: [attachment, { ...attachment, bytes: "invalid" }] });
    storage.setItem("pi-web-composer-attachments-v1", legacyValue);

    const store = createSessionDraftStore(storage);
    store.attachInitialSession("a");
    store.update("a", { text: "safe edit" }, true);

    expect(store.get("b").attachments).toEqual([]);
    expect(storage.getItem("pi-web-composer-attachments-v1")).toBe(legacyValue);
    expect(storage.getItem("pi-web-composer-attachments-v1-malformed-backup")).toBe(legacyValue);
  });

  it("preserves malformed legacy records through initialization and flush", () => {
    const storage = new MemoryStorage();
    storage.setItem("pi-web-composer-attachments-v1", "{broken attachment");
    storage.setItem("pi-web-quote-reply-drafts-v1", "{broken quote");

    const store = createSessionDraftStore(storage);
    store.attachInitialSession("a");
    store.update("a", { text: "safe edit" }, true);

    expect(storage.getItem("pi-web-composer-attachments-v1")).toBe("{broken attachment");
    expect(storage.getItem("pi-web-quote-reply-drafts-v1")).toBe("{broken quote");
    expect(store.get("a").text).toBe("safe edit");
  });

  it("flushes only explicitly dirty sessions and retains newer other-tab data", () => {
    const storage = new MemoryStorage();
    storage.setItem("pi-web-session-drafts-v1", JSON.stringify({ version: 1, sessions: {
      a: { text: "old a" }, b: { text: "old b" },
    } }));
    const store = createSessionDraftStore(storage);

    storage.setItem("pi-web-session-drafts-v1", JSON.stringify({ version: 1, sessions: {
      a: { text: "old a" }, b: { text: "new b" },
    } }));
    store.update("a", { text: "new a" }, true);

    const persisted = JSON.parse(storage.getItem("pi-web-session-drafts-v1")!);
    expect(persisted.sessions.a.text).toBe("new a");
    expect(persisted.sessions.b.text).toBe("new b");
  });

  it("refreshes a clean cached session before a field-scoped update", () => {
    const storage = new MemoryStorage();
    storage.setItem("pi-web-session-drafts-v1", JSON.stringify({ version: 1, sessions: {
      a: { text: "old", attachments: [], quoteReplies: [] },
    } }));
    const store = createSessionDraftStore(storage);

    storage.setItem("pi-web-session-drafts-v1", JSON.stringify({ version: 1, sessions: {
      a: { text: "other-tab text", attachments: [], quoteReplies: [quote] },
    } }));
    expect(store.get("a")).toMatchObject({ text: "other-tab text", quoteReplies: [quote] });
    store.update("a", { attachments: [attachment] }, true);

    expect(JSON.parse(storage.getItem("pi-web-session-drafts-v1")!).sessions.a).toMatchObject({
      text: "other-tab text", attachments: [attachment], quoteReplies: [quote],
    });
  });

  it("backs up malformed unified state and resumes persistence", () => {
    const storage = new MemoryStorage();
    storage.setItem("pi-web-session-drafts-v1", "{broken unified state");
    const store = createSessionDraftStore(storage);

    store.update("a", { text: "recoverable" }, true);

    expect(storage.getItem("pi-web-session-drafts-v1-malformed-backup")).toBe("{broken unified state");
    expect(JSON.parse(storage.getItem("pi-web-session-drafts-v1")!).sessions.a.text).toBe("recoverable");
  });

  it("removes fully-empty drafts instead of accumulating one record per visited session", () => {
    const storage = new MemoryStorage();
    const store = createSessionDraftStore(storage);
    store.update("a", { text: "sent later" }, true);
    store.update("b", { text: "kept" }, true);
    store.discard("a");

    const persisted = JSON.parse(storage.getItem("pi-web-session-drafts-v1")!);
    expect(Object.keys(persisted.sessions)).toEqual(["b"]);
    expect(store.get("a")).toEqual({ text: "", attachments: [], quoteReplies: [] });
  });

  it("forgets a clean draft that another tab sent or cleared", () => {
    const storage = new MemoryStorage();
    const store = createSessionDraftStore(storage);
    store.update("a", { text: "sent elsewhere" }, true);
    store.update("b", { text: "kept" }, true);

    createSessionDraftStore(storage).discard("a");

    expect(store.get("a").text).toBe("");
    expect(store.get("b").text).toBe("kept");
  });

  it("reports which session's draft changed", () => {
    const store = createSessionDraftStore(new MemoryStorage());
    const changed: Array<string | undefined> = [];
    store.onChange((sessionId) => changed.push(sessionId));
    store.update("a", { text: "draft" }, true);
    store.discard("a");
    expect(changed).toEqual(["a", "a"]);
  });

  it("keeps updates bound to their explicit session owner", () => {
    const storage = new MemoryStorage();
    const store = createSessionDraftStore(storage);
    store.update("a", { text: "draft a", attachments: [attachment] }, true);
    store.update("b", { text: "draft b", quoteReplies: [quote] }, true);

    expect(store.get("a")).toMatchObject({ text: "draft a", attachments: [attachment], quoteReplies: [] });
    expect(store.get("b")).toMatchObject({ text: "draft b", attachments: [], quoteReplies: [quote] });
  });
});
