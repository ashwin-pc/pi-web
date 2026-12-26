import { describe, expect, it } from "vitest";
import { sessionTitle, userMessageText } from "../server/session/title.js";

describe("session title", () => {
  it("prefers the name, then the first user message, then the untitled label", () => {
    expect(sessionTitle("Named", "First prompt")).toBe("Named");
    expect(sessionTitle("  ", "First prompt")).toBe("First prompt");
    expect(sessionTitle(undefined, "First prompt")).toBe("First prompt");
    expect(sessionTitle(undefined, undefined)).toBe("New session");
    expect(sessionTitle("", "   ")).toBe("New session");
  });

  it("cuts a long first message to 80 characters and never cuts a name", () => {
    const long = "word ".repeat(40).trim();
    const title = sessionTitle(undefined, long);
    expect(title).toHaveLength(80);
    expect(title.endsWith("…")).toBe(true);
    expect(sessionTitle(long, "First prompt")).toBe(long);
  });

  it("reads only the text of a user message, on one line", () => {
    expect(userMessageText({ role: "user", content: " First\n  prompt " })).toBe("First prompt");
    expect(userMessageText({ role: "user", content: [{ type: "text", text: "One" }, { type: "image", data: "" }, { type: "text", text: "two" }] })).toBe("One two");
    expect(userMessageText({ role: "user", content: [{ type: "image", data: "" }] })).toBe("");
    expect(userMessageText({ role: "system", content: "You are an agent" })).toBe("");
    expect(userMessageText({ role: "assistant", content: "Hello" })).toBe("");
    expect(userMessageText(undefined)).toBe("");
  });
});
