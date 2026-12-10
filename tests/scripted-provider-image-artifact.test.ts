import { describe, expect, it } from "vitest";
import { attachmentPngBase64, attachmentReport } from "./fixtures/scriptedProviderAttachments.js";
import { plans, inputForRequest, isClosedCommandScenario } from "./fixtures/scriptedProviderControl.js";
import { assertNextFourStartupCommands } from "./fixtures/scriptedProviderNextFour.js";
import { imageArtifactPlan, imageArtifactFiles, assertImageArtifactInput, assertImageArtifactContext, assertImageArtifactSystem, assertImageArtifactIdentity, assertImageArtifactResponse } from "./fixtures/scriptedProviderImageArtifact.js";

// Rootless finite-data/policy tests. No files, process, SDK session, browser or model calls.
describe("owned image artifact finite profile", () => {
  it("uses one exact plain-text profile and only request ordinal1", () => {
    expect(plans.imageArtifact).toBe(imageArtifactPlan);
    expect(Object.keys(plans).filter(isClosedCommandScenario).sort()).toEqual([
      "apiEventApproved", "audioArtifact", "branchSummaryRetry", "collapsePaced", "compactTool", "compactionAnimation", "compactionSummary", "compactionVisual", "customMessageCard", "galleryComposer", "galleryPanning", "galleryRetainedHtml", "githubReference", "htmlArtifact", "imageArtifact", "incompleteTerminate", "interleavingRead", "longReportArtifact", "minimalScrollAutomatic", "nativeActivity", "nativeApiShowcase", "nativeDiffReview", "nativeEdit", "nativeFlat", "nativeHero", "nativePending", "nativeTool", "nativeTreeEdit", "nativeVisualTool", "recommendedAddons", "reportArtifact", "retryErrors", "revealSettledSelection", "revealSplitAcute", "revealSplitFamily", "revealSplitSurrogate", "runningTimerRead", "sanitizedPaced", "sessionDefaultsPin", "sessionDefaultsReuse", "thinkingCardAutomatic", "videoArtifact", "visualMermaid", "visualQueue", "visualQuote", "visualRecovery", "websiteStory", "whitespaceReload", "whitespaceShell",
    ]);
    for (const value of ["plain", "markdown", "unknown", "imageArtifactOther", "constructor", null, undefined, {}]) expect(isClosedCommandScenario(value)).toBe(false);
    // Eligibility does not substitute for the real per-session startup receipt.
    const nonce = "owned-nonce"; const sessionId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const receipt = { version: 1, nonce, sessionId, source: "session_start:getCommands", available: true, empty: true };
    expect(() => assertNextFourStartupCommands(receipt, nonce, sessionId)).not.toThrow();
    for (const bad of [undefined, { ...receipt, nonce: "foreign" }, { ...receipt, sessionId: "foreign" }, { ...receipt, source: "input" },
      { ...receipt, available: false }, { ...receipt, empty: false }]) expect(() => assertNextFourStartupCommands(bad, nonce, sessionId)).toThrow();
    expect(imageArtifactPlan).toEqual({ input: "show artifact", final: "Here is a screenshot:\n\n![e2e-test](/api/artifacts/e2e-test.png)" });
    expect(inputForRequest("imageArtifact", 1)).toBe("show artifact");
    for (const request of [0, 2, -1, 1.5, NaN]) expect(() => inputForRequest("imageArtifact", request)).toThrow();
  });
  it("accepts only the exact interactive input, not pointer/upload/queued/RPC sources", () => {
    expect(() => assertImageArtifactInput("show artifact", "interactive", undefined)).not.toThrow();
    for (const text of ["photo and report", "show markdown artifact", " show artifact", "show artifact ", "show artifact\n"]) expect(() => assertImageArtifactInput(text, "interactive", undefined)).toThrow();
    for (const source of ["rpc", "extension", "foreign"]) expect(() => assertImageArtifactInput("show artifact", source, undefined)).toThrow();
    for (const behavior of ["steer", "followUp", null]) expect(() => assertImageArtifactInput("show artifact", "interactive", behavior)).toThrow();
  });
  it("permits public SDK system metadata but exactly one non-system user and no prior/tool/image context", () => {
    const system = { role: "system", content: "synthetic system metadata", timestamp: 1, sections: { test: "synthetic" }, toolsAdded: [], toolsRemoved: [] };
    const user = { role: "user", content: [{ type: "text", text: "show artifact" }] };
    expect(() => assertImageArtifactContext([system, user], 1)).not.toThrow();
    expect(() => assertImageArtifactContext([{ role: "user", content: "show artifact" }], 1)).not.toThrow();
    for (const messages of [[], [user, user], [user, { role: "assistant", content: "prior" }], [{ role: "toolResult", content: "show artifact" }],
      [{ role: "user", content: [{ type: "image", data: attachmentPngBase64 }] }], [{ role: "user", content: "different" }]]) {
      expect(() => assertImageArtifactContext(messages, 1)).toThrow();
    }
    expect(() => assertImageArtifactContext([user], 2)).toThrow();
    expect(() => assertImageArtifactSystem({ ...system, rawPrivateField: "not public SDK metadata" })).toThrow();
    expect(() => assertImageArtifactSystem({ ...system, content: [{ type: "image", data: "foreign" }] })).toThrow();
  });
  it("reproduces all eight original beforeAll files, not only the consumed PNG", () => {
    const files = imageArtifactFiles();
    expect(files.map(file => file.name)).toEqual(["e2e-test.png", "report.md", "long-report.md", "preview.html", "e2e-video-artifact.webm", "e2e-audio-artifact.mp3", "e2e-toolpath.gcode", "preview-brief.pdf"]);
    expect(files[0]!.bytes).toEqual(Buffer.from(attachmentPngBase64, "base64"));
    expect(files[1]!.bytes.toString()).toBe(attachmentReport);
    const long = files[2]!.bytes.toString();
    expect(long).toBe(`# Long artifact report\n\n${Array.from({ length: 80 }, (_, index) => `## Section ${index + 1}\n\nLong artifact content stays in the conversation scrollbar.`).join("\n\n")}\n`);
    expect(files[3]!.bytes.toString()).toContain('<p id="script-status">script did not run</p>');
    expect(files[3]!.bytes.toString()).toContain('localStorage.getItem("sandbox-probe")');
    expect(files[4]!.bytes.length).toBe(0); expect(files[5]!.bytes.toString()).toBe("MP3");
    expect(files[6]!.bytes.toString()).toBe("G1 X0 Y0\nG1 X10 Y10 E1\n");
    expect(files[7]!.bytes.toString()).toBe("%PDF-1.1\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n");
    files[0]!.bytes.fill(0); expect(imageArtifactFiles()[0]!.bytes).toEqual(Buffer.from(attachmentPngBase64, "base64"));
  });
  it("rejects changed original ownership/identity/hash/length receipts", () => {
    const original = { uid: 501, dev: 1, ino: 8, size: 70, sha256: "a".repeat(64) };
    expect(() => assertImageArtifactIdentity({ ...original }, original)).not.toThrow();
    for (const changed of [{ uid: 0 }, { dev: 2 }, { ino: 9 }, { size: 71 }, { sha256: "b".repeat(64) }]) {
      expect(() => assertImageArtifactIdentity({ ...original, ...changed }, original)).toThrow();
    }
  });
  it("requires actual scoped SID, normal200 PNG MIME and the exact original bytes", () => {
    const origin = "http://127.0.0.1:12345"; const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const url = `${origin}/api/session-artifacts/${id}/e2e-test.png`; const bytes = Buffer.from(attachmentPngBase64, "base64");
    expect(() => assertImageArtifactResponse(origin, id, url, 200, "image/png", bytes)).not.toThrow();
    for (const foreign of [`${origin}/api/artifacts/e2e-test.png`, `${origin}/api/session-artifacts/mock-current/e2e-test.png`, url + "?sessionId=foreign", url.replace("aaaaaaaa", "bbbbbbbb"), url.replace("12345", "12346")]) {
      expect(() => assertImageArtifactResponse(origin, id, foreign, 200, "image/png", bytes)).toThrow();
    }
    expect(() => assertImageArtifactResponse(origin, "mock-current", url, 200, "image/png", bytes)).toThrow();
    expect(() => assertImageArtifactResponse(origin, id, url, 404, "image/png", bytes)).toThrow();
    expect(() => assertImageArtifactResponse(origin, id, url, 200, "text/html", bytes)).toThrow();
    expect(() => assertImageArtifactResponse(origin, id, url, 200, "image/png", Buffer.from("invalid"))).toThrow();
  });
});
