import { describe, expect, it } from "vitest";
import { promptMessageReportData } from "../server/shared/customMessageReports.js";
import { messagePresentation } from "../server/shared/transcriptPresentation.js";
import { publicPresentation } from "../server/shared/publicPresentation.js";
import type { MessageDto } from "../server/session/dto.js";
import type { PromptPresentation } from "../server/session/promptPresentation.js";

const original = "[pi-web-dispatch:12345678-1234-1234-1234-123456789abc]\n\nWorker bootstrap instructions.\n\nTASK: Run the isolated tests.";
const annotation = { layout: "brief" as const, label: "Assigned task", preview: "Run the isolated tests.", body: "Run the isolated tests.", sourceSessionId: "parent-session" } satisfies PromptPresentation;
const user = { role: "user" as const, text: original, raw: { role: "user", content: original } };

describe("explicit prompt presentation", () => {
  it("changes only the display plan, retaining the model-facing text and raw message", () => {
    const message = { ...user, presentation: annotation };
    const before = JSON.stringify(message);
    const plan = messagePresentation(message as MessageDto);
    expect(plan).toMatchObject({ kind: "custom", report: { layout: "brief", label: "Assigned task", text: annotation.body, technical: original, refs: [{ sessionId: "parent-session" }] } });
    expect(JSON.stringify(message)).toBe(before);
  });

  it("never classifies literal user markers or arbitrary raw properties", () => {
    expect(messagePresentation(user)).toMatchObject({ kind: "prose", role: "user", text: original });
    expect(messagePresentation({ ...user, raw: { ...user.raw, presentation: annotation } })).toMatchObject({ kind: "prose", role: "user", text: original });
  });

  it.each([
    undefined,
    { ...annotation, layout: "unknown" },
    { ...annotation, sourceSessionId: "javascript:alert(1)" },
    { ...annotation, body: "" },
    { ...annotation, body: "x".repeat(100_001) },
    { ...annotation, label: "x".repeat(81) },
  ])("falls back for missing or invalid annotation", presentation => {
    expect(promptMessageReportData({ ...user, presentation })).toBeUndefined();
  });

  it("keeps all technical text at the limit and excludes it from public preview serialization", () => {
    const message = { ...user, text: "x".repeat(100_000 - original.length) + original, presentation: annotation };
    const report = promptMessageReportData(message)!;
    expect(report.technical).toBe(message.text);
    const view = publicPresentation(messagePresentation(message as MessageDto), value => value);
    expect(view).toMatchObject({ kind: "custom", report: { layout: "brief", text: annotation.body } });
    expect(JSON.stringify(view)).not.toContain("technical");
    expect(JSON.stringify(view)).not.toContain("Worker bootstrap");
  });

  it("keeps oversized prompts in the ordinary full-text view", () => {
    const text = original + "x".repeat(100_001 - original.length);
    const message = { ...user, text, raw: { role: "user", content: text }, presentation: annotation };
    expect(promptMessageReportData(message)).toBeUndefined();
    expect(messagePresentation(message)).toMatchObject({ kind: "prose", role: "user", text });
  });
});
