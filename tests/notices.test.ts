import { describe, expect, it } from "vitest";
import { noticeSegments, parseNotice, parseNotices, placeNotices, type SessionNotice } from "../src/messages/notices.js";
import { maxSessionNotices, maxSessionNoticeText, SessionNotices } from "../server/session/notices.js";

const notice = (id: string, order: number, afterEntryId?: string): SessionNotice => ({ id, order, kind: "notice", level: "info", text: id, ...(afterEntryId ? { afterEntryId } : {}) });

describe("notices kept with a session", () => {
  it("numbers notices in the order they were said and trims what it keeps", () => {
    const notices = new SessionNotices();
    expect(notices.add({ id: "a", kind: "command", text: "/mcp" })).toMatchObject({ id: "a", order: 1, kind: "command", level: "info", text: "/mcp" });
    expect(notices.add({ id: "b", kind: "notice", level: "warning", text: "careful", afterEntryId: "e1" })).toMatchObject({ order: 2, level: "warning", afterEntryId: "e1" });
    expect(notices.add({ id: "c", kind: "notice", level: "loud", text: "x" })?.level).toBe("info");
    expect(notices.add({ id: "d", kind: "notice", text: "  \n" })).toBeUndefined();
    expect(notices.add({ id: "e", kind: "notice", text: "x".repeat(maxSessionNoticeText + 5) })?.text).toHaveLength(maxSessionNoticeText + 1);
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
