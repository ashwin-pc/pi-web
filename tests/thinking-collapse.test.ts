import { describe, expect, it } from "vitest";
import { thinkingBodyCollapses } from "../src/messages/presentation.js";

describe("thinkingBodyCollapses", () => {
  it("clips thinking that is long as displayed", () => {
    expect(thinkingBodyCollapses(Array.from({ length: 17 }, (_, i) => `line ${i}`).join("\n"))).toBe(true);
    expect(thinkingBodyCollapses("x".repeat(1201))).toBe(true);
  });

  it("keeps short thinking open", () => {
    expect(thinkingBodyCollapses(Array.from({ length: 16 }, (_, i) => `line ${i}`).join("\n"))).toBe(false);
    expect(thinkingBodyCollapses("x".repeat(1200))).toBe(false);
  });

  it("judges the cleaned text, not the raw text", () => {
    // Eight short paragraphs split by three newlines are 22 raw lines but only 15 once blank runs are folded.
    const raw = Array.from({ length: 8 }, (_, i) => `paragraph ${i}`).join("\n\n\n");
    expect(raw.split("\n").length).toBeGreaterThan(16);
    expect(thinkingBodyCollapses(raw)).toBe(false);
  });
});
