import { describe, expect, it } from "vitest";
import { formatSessionRead, parseSessionTarget, readSession, readTail, sessionReferencePath } from "../examples/pi-web-extensions/session-orchestrator/read.js";
import { maxReferenceTail, parseReferenceTail, parseSessionReference, sessionReferenceHref } from "../server/shared/sessionReference.js";

function text(result: { content: Array<{ type: string; text?: string }> }) {
  return result.content.find((part) => part.type === "text")?.text || "";
}

function reader(paths: string[] = []) {
  return async (path: string) => {
    paths.push(path);
    const entryId = new URL(path, "http://local").searchParams.get("entryId");
    return {
      ok: true,
      source: "saved history (may include alternate branches)",
      entries: [{ entryId: entryId || "entry-1", text: "[assistant] line one\n  → read(path: notes)" }],
      truncated: false,
    };
  };
}

describe("the sessions tool's read action", () => {
  it("asks pi-web for a tail of 20 by default and never more than 200", async () => {
    const paths: string[] = [];
    await readSession(reader(paths), { id: "session-1", tail: 999 });
    const result = await readSession(reader(paths), { id: "session-1" });
    expect(paths).toEqual([
      "/api/session/reference?sessionId=session-1&tail=200",
      "/api/session/reference?sessionId=session-1&tail=20",
    ]);
    expect(text(result)).toBe("Read-only session /?sessionId=session-1 (saved history (may include alternate branches)).\n/?sessionId=session-1&entryId=entry-1\n[assistant] line one\n  → read(path: notes)");
    expect(result.details).toEqual({ sessionId: "session-1", href: "/?sessionId=session-1", sessionRefs: [{ sessionId: "session-1" }] });
    expect([readTail(undefined), readTail(0), readTail(Number.NaN), readTail("7"), readTail(-3), readTail(7.9), readTail(201)]).toEqual([20, 20, 20, 20, 1, 7, 200]);
  });

  it("accepts a copied link and treats an entry link as one exact entry", async () => {
    const paths: string[] = [];
    const result = await readSession(reader(paths), { id: "https://example.invalid/?sessionId=session-1&entryId=entry-9&token=secret", tail: 7 });
    expect(paths).toEqual(["/api/session/reference?sessionId=session-1&entryId=entry-9"]);
    expect(text(result)).toContain("/?sessionId=session-1&entryId=entry-9");
    expect(result.details).toMatchObject({ sessionId: "session-1", entryId: "entry-9", href: "/?sessionId=session-1&entryId=entry-9", sessionRefs: [{ sessionId: "session-1", entryId: "entry-9" }] });
  });

  it("says when earlier text was left out", async () => {
    const result = await readSession(async () => ({ source: "active branch", entries: [{ text: "[user] hi" }], truncated: true }), { id: "session-1" });
    expect(text(result)).toBe("Read-only session /?sessionId=session-1 (active branch).\n[user] hi\n… Earlier or longer saved text was omitted.");
    expect(result.details).toMatchObject({ truncated: true });
    expect(formatSessionRead({ sessionId: "s" }, {}).text).toBe("Read-only session /?sessionId=s (saved history).");
  });

  it("rejects what is not a session, and passes a failed read on", async () => {
    const paths: string[] = [];
    for (const id of ["not a session", "", undefined, 7, "//evil.example/?sessionId=a", "https://example.invalid/other?sessionId=a", "/?sessionId=a&sessionId=b", "/?sessionId=a#x", "ftp://example.invalid/?sessionId=a"]) {
      await expect(readSession(reader(paths), { id })).rejects.toThrow("sessions read: id");
    }
    expect(paths).toEqual([]);
    await expect(readSession(async () => { throw new Error("GET /api/session/reference failed (404): Session not found"); }, { id: "session-1" })).rejects.toThrow("Session not found");
  });

  it("reads references by the same rules as pi-web itself", () => {
    const inputs = [
      "session-1", "/?sessionId=session-1", "/?sessionId=session-1&entryId=e1", "https://host.example/?sessionId=session-1&entryId=e1&x=y",
      "/?sessionId=bad id", "/other?sessionId=a", "/?sessionId=a&entryId=b&entryId=c", "/?entryId=b", "x".repeat(101), " session-1 ", "/?sessionId=a\\b",
    ];
    for (const input of inputs) {
      const core = parseSessionReference(input) ?? (/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(input.trim()) ? { sessionId: input.trim() } : undefined);
      expect(parseSessionTarget(input), input).toEqual(core);
    }
    // The tails the extension asks for are tails pi-web accepts.
    for (const asked of [undefined, 0, 1, 7.9, 200, 999]) expect(parseReferenceTail(String(readTail(asked)))).toBe(readTail(asked));
    expect(["0", "201", "1.5", "-1", "020", "", "many", undefined, null, 5].map(parseReferenceTail)).toEqual(Array(10).fill(undefined));
    expect(["1", "20", "200"].map(parseReferenceTail)).toEqual([1, 20, maxReferenceTail]);
    expect(sessionReferencePath({ sessionId: "a:b", entryId: "c.d" }, 20)).toBe("/api/session/reference?sessionId=a%3Ab&entryId=c.d");
    expect(sessionReferenceHref({ sessionId: "a:b", entryId: "c.d" })).toBe("/?sessionId=a%3Ab&entryId=c.d");
  });
});
