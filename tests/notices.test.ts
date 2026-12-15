import { describe, expect, it } from "vitest";
import { createNoticeCache, noticeSegments, parseNotice, parseNotices, placeNotices, type SessionNotice } from "../src/messages/notices.js";
import { maxSessionNotices, maxSessionNoticeText, SessionNoticeBook, SessionNotices, type SessionNoticeEvent } from "../server/session/notices.js";

const notice = (id: string, order: number, afterEntryId?: string): SessionNotice => ({ id, order, kind: "notice", level: "info", text: id, ...(afterEntryId ? { afterEntryId } : {}) });

describe("notices kept with a session", () => {
  it("numbers notices in the order they were said and trims what it keeps", () => {
    const notices = new SessionNotices();
    expect(notices.add({ id: "a", kind: "command", text: "/mcp" })).toMatchObject({ added: true, notice: { id: "a", order: 1, kind: "command", level: "info", text: "/mcp" } });
    expect(notices.add({ id: "b", kind: "notice", level: "warning", text: "careful", afterEntryId: "e1" })?.notice).toMatchObject({ order: 2, level: "warning", afterEntryId: "e1" });
    expect(notices.add({ id: "c", kind: "notice", level: "loud", text: "x" })?.notice.level).toBe("info");
    expect(notices.add({ id: "d", kind: "notice", text: "  \n" })).toBeUndefined();
    expect(notices.add({ id: "e", kind: "notice", text: "x".repeat(maxSessionNoticeText + 5) })?.notice.text).toHaveLength(maxSessionNoticeText + 1);
    expect(notices.list().map((item) => item.id)).toEqual(["a", "b", "c", "e"]);
  });

  it("keeps the most recent notices of a long-lived session and forgets a dismissed one", () => {
    const notices = new SessionNotices();
    for (let index = 0; index < maxSessionNotices + 3; index++) notices.add({ id: `n${index}`, kind: "notice", text: String(index) });
    const kept = notices.list();
    expect(kept).toHaveLength(maxSessionNotices);
    expect(kept[0]!.id).toBe("n3");
    expect(notices.dismiss("n3")).toBe(true);
    expect(notices.dismiss("n3")).toBe(false);
    expect(notices.list()[0]!.id).toBe("n4");
    // The list handed out is a copy.
    notices.list()[0]!.text = "changed";
    expect(notices.list()[0]!.text).toBe("4");
  });

  it("keeps one notice when the same thing is said again in the same place", () => {
    const notices = new SessionNotices();
    const ping = { kind: "notice" as const, level: "warning", text: "context is 80% full", afterEntryId: "e1" };
    expect(notices.add({ id: "a", ...ping })).toMatchObject({ added: true, notice: { id: "a" } });
    expect(notices.add({ id: "b", ...ping })).toMatchObject({ added: false, notice: { id: "a" } });
    expect(notices.list()).toHaveLength(1);
    // A different level, text or place is a different notice.
    expect(notices.add({ id: "c", ...ping, level: "error" })?.added).toBe(true);
    expect(notices.add({ id: "d", ...ping, level: "error", afterEntryId: "e2" })?.added).toBe(true);
    // Said again after something else: the earlier one is not the latest, so this one is kept.
    expect(notices.add({ id: "e", ...ping })?.added).toBe(true);
    // A command run twice in a row shows twice, because its answer sits between the two lines.
    notices.add({ id: "f", kind: "command", text: "/mcp", afterEntryId: "e2" });
    notices.add({ id: "g", kind: "notice", text: "connected", afterEntryId: "e2" });
    expect(notices.add({ id: "h", kind: "command", text: "/mcp", afterEntryId: "e2" })?.added).toBe(true);
    expect(notices.add({ id: "i", kind: "notice", text: "connected", afterEntryId: "e2" })?.added).toBe(true);
    // Once dismissed, saying it again shows it again.
    notices.dismiss("i");
    notices.dismiss("h");
    expect(notices.add({ id: "j", kind: "notice", text: "connected", afterEntryId: "e2" })?.added).toBe(false);
    notices.dismiss("g");
    expect(notices.add({ id: "k", kind: "notice", text: "connected", afterEntryId: "e2" })?.added).toBe(true);
  });
});

describe("the notices of every loaded session", () => {
  function book() {
    const events: SessionNoticeEvent[] = [];
    let next = 0;
    return { events, book: new SessionNoticeBook((event) => events.push(event), () => `n${++next}`) };
  }
  const a = { sessionId: "a", sessionFile: "/tmp/a.jsonl" };
  const b = { sessionId: "b" };

  it("keeps each session's notices apart and tells browsers about each new one", () => {
    const { book: notices, events } = book();
    const first = notices.add(a, { kind: "notice", text: "one" }, "e1");
    notices.add(b, { kind: "notice", level: "error", text: "other" });
    expect(notices.list("a")).toMatchObject([{ id: first!.id, order: 1, text: "one", afterEntryId: "e1" }]);
    expect(notices.list("b")).toMatchObject([{ order: 1, level: "error", text: "other" }]);
    expect(notices.list("b")[0]).not.toHaveProperty("afterEntryId");
    expect(notices.list("missing")).toEqual([]);
    expect(events).toEqual([
      { type: "session_notice", sessionId: "a", sessionFile: "/tmp/a.jsonl", notice: notices.list("a")[0] },
      { type: "session_notice", sessionId: "b", notice: notices.list("b")[0] },
    ]);
  });

  it("does not announce a repeat or an empty notice", () => {
    const { book: notices, events } = book();
    const first = notices.add(a, { kind: "notice", text: "saved" }, "e1");
    expect(notices.add(a, { kind: "notice", text: "saved" }, "e1")).toEqual(first);
    expect(notices.add(a, { kind: "notice", text: " " }, "e1")).toBeUndefined();
    expect(notices.list("a")).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it("removes a dismissed notice for every browser, once, and forgets a dropped session", () => {
    const { book: notices, events } = book();
    const one = notices.add(a, { kind: "notice", text: "one" })!;
    notices.add(a, { kind: "notice", text: "two" });
    expect(notices.dismiss(a, one.id)).toBe(true);
    expect(notices.dismiss(a, one.id)).toBe(false);
    expect(notices.dismiss(b, one.id)).toBe(false);
    expect(events.filter((event) => event.type === "session_notice_removed")).toEqual([{ type: "session_notice_removed", sessionId: "a", sessionFile: "/tmp/a.jsonl", id: one.id }]);
    expect(notices.list("a").map((notice) => notice.text)).toEqual(["two"]);
    notices.drop("a");
    expect(notices.list("a")).toEqual([]);
  });
});

describe("one browser's view of a session's notices", () => {
  it("keeps a notice that arrived while a rebuild's snapshot was being fetched", () => {
    const cache = createNoticeCache();
    const startedAt = cache.clock();
    expect(cache.add(notice("live", 2), "s")).toBe(true);
    expect(cache.reconcile("s", [notice("old", 1, "e1")], startedAt)).toEqual({ placed: [notice("old", 1, "e1")], newer: [notice("live", 2)] });
    // The next rebuild began after it arrived, so the server's word on it is final.
    expect(cache.reconcile("s", [notice("old", 1, "e1"), notice("live", 2, "e1")], cache.clock()).newer).toEqual([]);
  });

  it("drops what the server no longer has, even when the server has nothing left", () => {
    const cache = createNoticeCache();
    cache.add(notice("a", 7), "s");
    cache.reconcile("s", [notice("a", 7), notice("b", 8)], cache.clock());
    // After a server restart the snapshot is empty and numbering starts again.
    expect(cache.reconcile("s", [], cache.clock())).toEqual({ placed: [], newer: [] });
    expect(cache.add(notice("c", 1), "s")).toBe(true);
    expect(cache.reconcile("s", [notice("c", 1)], cache.clock())).toEqual({ placed: [notice("c", 1)], newer: [] });
  });

  it("drops the newest notice when it was dismissed elsewhere and the removal was missed", () => {
    const cache = createNoticeCache();
    cache.reconcile("s", [notice("a", 1), notice("b", 2)], cache.clock());
    expect(cache.reconcile("s", [notice("a", 1)], cache.clock())).toEqual({ placed: [notice("a", 1)], newer: [] });
  });

  it("does not bring back a dismissed notice from an older snapshot, or accept it again", () => {
    const cache = createNoticeCache();
    cache.reconcile("s", [notice("a", 1), notice("b", 2)], cache.clock());
    expect(cache.remove("a", "other")).toBe(false);
    expect(cache.remove("a", "s")).toBe(true);
    expect(cache.reconcile("s", [notice("a", 1), notice("b", 2)], cache.clock()).placed).toEqual([notice("b", 2)]);
    expect(cache.add(notice("a", 1), "s")).toBe(false);
    expect(cache.add(notice("b", 2), "s")).toBe(false);
  });

  it("starts over when another session comes on screen", () => {
    const cache = createNoticeCache();
    cache.add(notice("a", 1), "s");
    cache.remove("a", "s");
    expect(cache.reconcile("t", [], cache.clock())).toEqual({ placed: [], newer: [] });
    expect(cache.sessionId()).toBe("t");
    // Back on the first session nothing is remembered: the server's snapshot decides.
    expect(cache.reconcile("s", [notice("a", 1)], cache.clock()).placed).toEqual([notice("a", 1)]);
  });
});

describe("where notices go in a transcript", () => {
  const messages = [{ entryId: "e1" }, { entryId: "e2" }, { entryId: "e2" }, {}, { entryId: "e3" }];

  it("puts each notice after the last message of its entry, in the order said", () => {
    const placed = placeNotices([notice("late", 5, "e2"), notice("top", 1), notice("early", 2, "e2"), notice("end", 9, "e3")], messages);
    expect(placed.top.map((item) => item.id)).toEqual(["top"]);
    expect([...placed.afterIndex].map(([index, items]) => [index, items.map((item) => item.id)])).toEqual([[2, ["early", "late"]], [4, ["end"]]]);
  });

  it("leaves out a notice whose entry is not in this transcript", () => {
    const placed = placeNotices([notice("other-branch", 1, "gone")], messages);
    expect(placed.top).toEqual([]);
    expect(placed.afterIndex.size).toBe(0);
  });

  it("accepts only well-formed notices from the wire", () => {
    expect(parseNotice({ id: "a", order: 3, kind: "command", level: "error", text: "/x", afterEntryId: "e1", extra: 1 })).toEqual({ id: "a", order: 3, kind: "command", level: "error", text: "/x", afterEntryId: "e1" });
    expect(parseNotice({ id: "a", text: "t", kind: "banner", level: "loud" })).toEqual({ id: "a", order: 0, kind: "notice", level: "info", text: "t" });
    expect(parseNotices([{ id: "", text: "t" }, { id: "a" }, null, "x", { id: "ok", text: "t" }]).map((item) => item.id)).toEqual(["ok"]);
    expect(parseNotices(undefined)).toEqual([]);
  });
});

describe("a notice's text", () => {
  it("makes web addresses links and leaves everything else as text", () => {
    expect(noticeSegments('Sign in to MCP server "github" in your browser:\nhttps://github.com/login/oauth/authorize?client_id=abc&state=x.\nThen come back.')).toEqual([
      { text: 'Sign in to MCP server "github" in your browser:\n' },
      { text: "https://github.com/login/oauth/authorize?client_id=abc&state=x", href: "https://github.com/login/oauth/authorize?client_id=abc&state=x" },
      { text: ".\nThen come back." },
    ]);
    expect(noticeSegments("see (https://example.com/a), ok")).toEqual([{ text: "see (" }, { text: "https://example.com/a", href: "https://example.com/a" }, { text: "), ok" }]);
    expect(noticeSegments("wiki https://en.wikipedia.org/wiki/Pi_(letter) done")[1]).toEqual({ text: "https://en.wikipedia.org/wiki/Pi_(letter)", href: "https://en.wikipedia.org/wiki/Pi_(letter)" });
  });

  it("never links markup, scripts or other schemes", () => {
    const text = '<a href="javascript:alert(1)">x</a> javascript:alert(1) file:///etc/passwd ftp://x.test data:text/html,hi';
    expect(noticeSegments(text)).toEqual([{ text }]);
    expect(noticeSegments("http://")).toEqual([{ text: "http://" }]);
    expect(noticeSegments("")).toEqual([]);
  });
});
