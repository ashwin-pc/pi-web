import { describe, expect, it } from "vitest";
import { assistantErrorBody, assistantErrorPresentation, assistantErrorStatusCode, cleanThinkingText, formatThinkingText, imagesFromRawContent, isRetryableAssistantError, messageText, normalizeAssistantError, textFromRawContent, thinkingFromRawContent, thinkingTextSegments } from "../src/messages/content.js";

describe("message content helpers", () => {
  it("maps lazy user transcript image references to authenticated attachment URLs", () => {
    const imageUrl = "/api/messages/image?sessionId=session-1&imageId=image-1";
    expect(imagesFromRawContent([
      { type: "text", text: "look at this" },
      { type: "image", mimeType: "image/png", imageUrl },
    ])).toEqual([{ data: undefined, mimeType: "image/png", contentUrl: imageUrl }]);
    expect(imagesFromRawContent([{ type: "image", mimeType: "image/jpeg", data: "embedded" }]))
      .toEqual([{ data: "embedded", mimeType: "image/jpeg" }]);
    expect(imagesFromRawContent(null)).toEqual([]);
  });

  it("keeps thinking out of text bubbles and extracts it for thinking cards", () => {
    const content = [
      { type: "thinking", thinking: "  consider the options  " },
      { type: "text", text: "Final answer" },
      { type: "thinking", text: "alternative thinking" },
      { type: "toolCall", toolName: "read" },
    ];

    expect(textFromRawContent(content)).toBe("Final answer");
    expect(thinkingFromRawContent(content)).toEqual(["consider the options", "alternative thinking"]);
  });

  it("formats model-specific standalone bold thinking headings without touching other asterisks", () => {
    const text = "**Planning next step**\n\nKeep *literal* inline emphasis and 2 * 3.";
    expect(formatThinkingText(text)).toBe("Planning next step\n\nKeep *literal* inline emphasis and 2 * 3.");
    expect(thinkingTextSegments(text)[0]).toEqual({ type: "heading", text: "Planning next step" });
    expect(formatThinkingText("- **bullet stays markdown-ish**\nnot **a heading** inline"))
      .toBe("- **bullet stays markdown-ish**\nnot **a heading** inline");
  });

  it("strips provider empty HTML comments from thinking display text", () => {
    const text = "**Testing UI clipping and overflow**\n\n<!-- -->\n\n**Running UI density and spacing tests**\n\n<!---->";
    expect(cleanThinkingText(text)).toBe("**Testing UI clipping and overflow**\n\n**Running UI density and spacing tests**");
    expect(formatThinkingText(text)).toBe("Testing UI clipping and overflow\n\nRunning UI density and spacing tests");
    expect(cleanThinkingText("Keep <!-- note --> inline")).toBe("Keep <!-- note --> inline");
  });

  it("shows friendly stop-reason text for truncated assistant messages", () => {
    expect(messageText({ role: "assistant", raw: { content: "Partial", stopReason: "length" } })).toBe(
      "Partial\n\nResponse stopped because the model hit its output length limit.",
    );
  });

  it("prefers assistant errors over stop-reason text", () => {
    expect(messageText({ role: "assistant", raw: { content: "Partial", stopReason: "length", errorMessage: "Provider exploded" } })).toBe(
      "Provider exploded",
    );
  });

  it("normalizes retryable provider errors without serialized transport dumps", () => {
    const raw = "Throttling error: 429: {\"_events\":{\"close\":[null,null]},\"_readableState\":{\"highWaterMark\":65536}}";
    expect(normalizeAssistantError(raw)).toBe("Throttling error (429)");
    expect(assistantErrorBody(raw)).toBe("Throttling error (429)");
    expect(messageText({ role: "assistant", raw: { stopReason: "error", errorMessage: raw } })).toBe("Throttling error (429)");
  });

  it("normalizes overloaded and unavailable retry errors", () => {
    expect(normalizeAssistantError("Service unavailable: 503: {\"socket\":true}")).toBe("Service unavailable (503)");
    expect(normalizeAssistantError("529 overloaded_error: Overloaded")).toBe("Overloaded (529)");
  });

  it("detects retryable assistant HTTP errors", () => {
    expect(assistantErrorStatusCode("Service unavailable: 503: {\"socket\":true}")).toBe("503");
    expect(isRetryableAssistantError("Throttling error: 429: {}")).toBe(true);
    expect(isRetryableAssistantError("usage_limit_reached")).toBe(false);
  });
});

// Synthetic parser/presentation cases, not SDK/provider execution evidence.
describe("typed provider diagnostic presentation boundary", () => {
  const envelope = { type: "error", error: { type: "quota_policy", message: "Provider diagnostic" }, status_code: 429 };

  it.each([400, 429, 503, 599])("recognizes complete typed envelopes without matching their message/type (%i)", status_code => {
    const raw = JSON.stringify({ ...envelope, error: { type: "another_policy", message: "A different diagnostic" }, status_code });
    for (const input of [raw, `Codex error: ${raw}`]) {
      expect(assistantErrorPresentation(input)).toEqual({ kind: "provider-diagnostic", text: "Error: A different diagnostic", body: input });
      expect(normalizeAssistantError(input)).toBe("Error: A different diagnostic");
      expect(assistantErrorBody(input)).toBe(input);
    }
  });

  it("does not classify untyped structured generic diagnostics as provider cards", () => {
    const raw = '{"error":{"message":"provider unavailable","requestId":"r1"}}';
    expect(assistantErrorPresentation(raw)).toEqual({ kind: "generic", text: "Error: provider unavailable", body: raw });
  });

  it.each([
    { ...envelope, type: "other" },
    { ...envelope, error: null },
    { ...envelope, error: [] },
    { ...envelope, error: { message: "Diagnostic without typed declaration" } },
    { ...envelope, error: { type: "", message: "Diagnostic" } },
    { ...envelope, error: { type: 7, message: "Diagnostic" } },
    { ...envelope, error: { type: "policy", message: "" } },
    { ...envelope, error: { type: "policy", message: null } },
    { ...envelope, status_code: undefined },
    { ...envelope, status_code: "429" },
    { ...envelope, status_code: 429.5 },
    { ...envelope, status_code: 399 },
    { ...envelope, status_code: 600 },
    null, [], [envelope], { unknown: true },
  ])("keeps partial/wrong-type/unknown JSON generic (%j)", value => {
    expect(assistantErrorPresentation(JSON.stringify(value)).kind).toBe("generic");
  });

  it("rejects malformed/trailing/nonfinite envelopes and bare prefixes as provider selectors", () => {
    const raw = JSON.stringify(envelope);
    for (const input of [raw.slice(0, -1), `${raw} trailing`, `Codex error: ${raw} trailing`, "Codex error: plain diagnostic",
      '{"type":"error","error":{"type":"policy","message":"Diagnostic"},"status_code":1e999}']) {
      expect(assistantErrorPresentation(input).kind).toBe("generic");
    }
  });

  it("preserves empty fallback, HTTP normalization and existing text/body caps", () => {
    for (const input of [undefined, null, "", "  "]) {
      expect(assistantErrorPresentation(input, "fallback")).toEqual({ kind: "generic", text: "", body: "fallback" });
      expect(normalizeAssistantError(input)).toBe("");
      expect(assistantErrorBody(input, "fallback")).toBe("fallback");
    }
    expect(assistantErrorPresentation("Service unavailable: 503: {}"))
      .toEqual({ kind: "generic", text: "Service unavailable (503)", body: "Service unavailable (503)" });
    const long = "x".repeat(2100);
    expect(assistantErrorPresentation(long)).toEqual({ kind: "generic", text: `${long.slice(0, 179)}…`, body: `${long.slice(0, 1999)}…` });
  });
});
