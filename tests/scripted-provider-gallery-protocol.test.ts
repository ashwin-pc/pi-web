import { describe, expect, it } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { API, MODEL, PROVIDER, maximumRequests, isClosedCommandScenario, inputForRequest } from "./fixtures/scriptedProviderControl.js";
import { isFinalOnlyPresentationScenario } from "./fixtures/scripted-model-provider.js";
import { galleryPlans, galleryInput, galleryReplyText, galleryContextReply, assertGalleryAdmission, assertGalleryAssistant, assertGalleryUpload, galleryUploadBytes, assertGalleryResources, isGalleryScenario, type GalleryScenario, type GalleryInputReceipt, type GalleryReply } from "./fixtures/scriptedProviderGallery.js";
import { imageArtifactFiles, assertImageArtifactContext, assertImageArtifactResponse, assertReportArtifactResponse } from "./fixtures/scriptedProviderImageArtifact.js";
import { attachmentReport } from "./fixtures/scriptedProviderAttachments.js";

// ROOTLESS data validators. These literals never become SDK callbacks or public receipts.
const identity = { provider: PROVIDER, model: MODEL, api: API };
const id = "11111111-1111-4111-8111-111111111111";
const origin = "http://127.0.0.1:12345";
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const context = (value: unknown[]) => value as TranscriptContext["messages"];
function inputs(scenario: GalleryScenario, second: "idle" | "steer" = "steer"): GalleryInputReceipt[] {
  return [1, 2].map<GalleryInputReceipt>(sequence => ({ version: 1, nonce: "unit-nonce", sessionId: id, sequence, source: "interactive", mode: sequence === 1 ? "idle" : second, text: galleryInput(scenario, sequence) }));
}
const assistant = (scenario: GalleryScenario, kind: GalleryReply) => ({ role: "assistant", ...identity, stopReason: "stop", content: [{ type: "text", text: galleryReplyText(scenario, kind) }] });

describe("finite gallery protocol ROOTLESS", () => {
  it.each(["galleryComposer", "galleryPanning"] as const)("%s keeps input and callback ordinals distinct and final-only", scenario => {
    expect(isGalleryScenario(scenario)).toBe(true); expect(isClosedCommandScenario(scenario)).toBe(true);
    expect(maximumRequests(scenario)).toBe(2); expect(isFinalOnlyPresentationScenario(scenario)).toBe(true);
    expect(() => inputForRequest(scenario, 1)).toThrow();
    expect(galleryInput(scenario, 1)).toBe("show artifact");
    expect(galleryInput(scenario, 2)).toBe(scenario === "galleryComposer" ? "show markdown artifact" : "show video artifact");
    expect(galleryReplyText(scenario, "combined")).toBe(`${galleryPlans[scenario].final}\n\n${galleryPlans[scenario].secondFinal}`);
    for (const bad of [0, 3, NaN, 1.5]) expect(() => galleryInput(scenario, bad)).toThrow();
  });
  it.each(["galleryComposer", "galleryPanning"] as const)("%s accepts only coalesced or split natural contexts", scenario => {
    const admitted = inputs(scenario); const first = user(galleryInput(scenario, 1)); const second = user(galleryInput(scenario, 2)); const prior = assistant(scenario, "image");
    const check = (messages: unknown[], request: number, receipts = admitted) => galleryContextReply(context(messages), scenario, request, receipts, identity);
    expect(check([first], 1, admitted.slice(0, 1))).toBe("image");
    expect(check([first, second], 1)).toBe("combined");
    expect(check([first, prior, second], 2)).toBe("second");
    expect(check([first, prior, second], 2, inputs(scenario, "idle"))).toBe("second");
    expect(() => check([first, second], 1, inputs(scenario, "idle"))).toThrow();
    expect(() => check([first, second], 1, admitted.slice(0, 1))).toThrow();
    for (const messages of [[], [second, first], [first, second, second], [first, prior], [first, assistant(scenario, "combined"), second], [first, { ...prior, api: "foreign" }, second], [first, { ...prior, provider: "anthropic" }, second], [first, { ...prior, stopReason: "aborted" }, second]]) {
      expect(() => check(messages, 2)).toThrow();
    }
    expect(() => check([first], 3)).toThrow();
    expect(() => check([{ ...first, content: [...first.content, { type: "image", data: "forbidden", mimeType: "image/png" }] }], 1)).toThrow();
    expect(() => check([first, user("composer.png")], 1)).toThrow();
    expect(() => assertGalleryAssistant({ ...prior, content: [...prior.content, { type: "image", data: "forbidden" }] }, scenario, "image", identity)).toThrow();
    expect(() => assertImageArtifactContext([first, second], 1)).toThrow(); // single-prompt guard was NOT widened
  });
  it("accepts only genuine interactive idle/steer admission states, not followUp or third inputs", () => {
    const scenario = "galleryComposer"; const first = galleryInput(scenario, 1); const second = galleryInput(scenario, 2);
    expect(() => assertGalleryAdmission(scenario, 1, first, "interactive", undefined, true, false, false)).not.toThrow();
    expect(() => assertGalleryAdmission(scenario, 2, second, "interactive", "steer", false, false, false)).not.toThrow(); // early steering, before callback lease
    expect(() => assertGalleryAdmission(scenario, 2, second, "interactive", "steer", false, true, false)).not.toThrow();
    expect(() => assertGalleryAdmission(scenario, 2, second, "interactive", undefined, true, false, true)).not.toThrow();
    for (const mode of ["followUp", "other", null]) expect(() => assertGalleryAdmission(scenario, 2, second, "interactive", mode, false, true, false)).toThrow();
    expect(() => assertGalleryAdmission(scenario, 2, second, "interactive", undefined, true, false, false)).toThrow();
    expect(() => assertGalleryAdmission(scenario, 1, first, "extension", undefined, true, false, false)).toThrow();
    expect(() => assertGalleryAdmission(scenario, 3, second, "interactive", undefined, true, false, true)).toThrow();
  });
  it("keeps all duplicate native observations, bounded positive PNG/report proof and original empty WEBM", () => {
    expect(() => assertGalleryResources("galleryComposer", ["png", "report", "png", "report"])).not.toThrow();
    expect(() => assertGalleryResources("galleryPanning", ["png", "png", "png"])).not.toThrow();
    for (const resources of [[], ["png"], ["report"], ["png", "report", "html"], Array(9).fill("png")]) expect(() => assertGalleryResources("galleryComposer", resources)).toThrow();
    expect(() => assertGalleryResources("galleryPanning", ["png", "report"])).toThrow();
    expect(imageArtifactFiles()).toHaveLength(8);
    expect(imageArtifactFiles().find(file => file.name === "e2e-video-artifact.webm")!.bytes.length).toBe(0);
    const report = { policy: "ActualSessionScopedReportBody" as const, method: "GET", url: `${origin}/api/session-artifacts/${id}/report.md`, status: 200, mediaType: "text/markdown", bytes: Buffer.from(attachmentReport) };
    expect(() => assertReportArtifactResponse(origin, id, report)).not.toThrow();
    expect(() => assertReportArtifactResponse(origin, id, { ...report, bytes: Buffer.from([]) })).toThrow();
    expect(() => assertReportArtifactResponse(origin, id, { ...report, url: `${origin}/api/artifacts/report.md` })).toThrow();
    expect(() => assertImageArtifactResponse(origin, id, `${origin}/api/session-artifacts/${id}/e2e-test.png`, 200, "image/png", galleryUploadBytes())).not.toThrow();
    expect(() => assertImageArtifactResponse(origin, id, `${origin}/api/artifacts/e2e-test.png`, 200, "image/png", galleryUploadBytes())).toThrow();
  });
  it("requires the exact real composer upload descriptor without SDK markup or alternate paths", () => {
    const workspace = "/owned/workspace";
    const file = { type: "file", id, name: "composer.png", mediaType: "image/png", bytes: galleryUploadBytes().length, path: `${workspace}/.pi/web/attachments/${id}/composer.png`, contentUrl: `/api/attachments/${id}/composer.png` };
    expect(() => assertGalleryUpload(workspace, file)).not.toThrow();
    for (const patch of [{ name: "tiny.png" }, { mediaType: "text/plain" }, { path: "/foreign/composer.png" }, { bytes: 0 }, { data: "pixels" }, { contentUrl: "https://foreign/image.png" }]) expect(() => assertGalleryUpload(workspace, { ...file, ...patch })).toThrow();
    expect(isGalleryScenario("htmlRetention")).toBe(false); expect(isGalleryScenario("__proto__")).toBe(false);
  });
});
