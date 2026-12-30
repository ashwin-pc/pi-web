import { describe, expect, it } from "vitest";
import { findReadAdmission } from "../../examples/pi-web-harnesses/codex/admission.js";

const user = (id: string, clientId?: unknown, text = "same text") => ({
  id,
  type: "userMessage",
  clientId,
  content: [{ type: "text", text }],
});
const turn = (id: string, ...items: unknown[]) => ({
  id,
  items,
  itemsView: "full",
});
const read = (...turns: unknown[]) => ({ thread: { id: "thread", turns } });

describe("Codex authoritative admission evidence", () => {
  it("returns exact native ID evidence and first native prompt text only", () => {
    expect(
      findReadAdmission(
        read(turn("native-turn", user("native-item", "client"))),
        "thread",
        "client",
      ),
    ).toEqual({
      clientMessageId: "client",
      nativeExecutionId: "native-turn",
      firstMessage: "same text",
    });
    expect(
      findReadAdmission(
        read(
          turn("older", user("u1", "other")),
          turn("newer", user("u2", "client")),
        ),
        "thread",
        "client",
      ),
    ).toEqual({ clientMessageId: "client", nativeExecutionId: "newer" });
  });
  it("never infers identity from matching text, missing IDs or another thread", () => {
    for (const clientId of [undefined, null, 1, "other", "client-suffix"]) {
      expect(
        findReadAdmission(
          read(turn("turn", user("u", clientId))),
          "thread",
          "client",
        ),
      ).toBeUndefined();
    }
    expect(
      findReadAdmission(
        read(turn("turn", user("u", "client"))),
        "another-thread",
        "client",
      ),
    ).toBeUndefined();
    expect(
      findReadAdmission(read(turn("turn", user("u", ""))), "thread", ""),
    ).toBeUndefined();
  });
  it("does not choose between duplicate client IDs or duplicate native identities", () => {
    expect(
      findReadAdmission(
        read(turn("a", user("u1", "client")), turn("b", user("u2", "client"))),
        "thread",
        "client",
      ),
    ).toBeUndefined();
    expect(
      findReadAdmission(
        read(turn("a", user("u", "client"), user("u", "client"))),
        "thread",
        "client",
      ),
    ).toBeUndefined();
    expect(
      findReadAdmission(
        read(turn("a", user("u", "client")), turn("a")),
        "thread",
        "client",
      ),
    ).toBeUndefined();
  });
  it("does not expose evidence from partial or malformed native history", () => {
    const valid = read(turn("a", user("u", "client")));
    expect(
      findReadAdmission(
        { ...valid, turnsBackwardsCursor: "more" },
        "thread",
        "client",
      ),
    ).toBeUndefined();
    expect(
      findReadAdmission(
        read({ id: "a", itemsView: "summary", items: [user("u", "client")] }),
        "thread",
        "client",
      ),
    ).toBeUndefined();
    expect(
      findReadAdmission(
        read(turn("a", user("u", "client")), { id: "b" }),
        "thread",
        "client",
      ),
    ).toBeUndefined();
  });
});
