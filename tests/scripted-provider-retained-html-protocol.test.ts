import { describe, expect, it } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { API, MODEL, PROVIDER, isClosedCommandScenario, maximumRequests } from "./fixtures/scriptedProviderControl.js";
import { galleryPlans, galleryInput, galleryReplyText, galleryContextReply, assertGalleryResources, retainedHtmlRequestKind, retainedHtmlPathCandidate, assertRetainedHtmlCheckpoint, type GalleryInputReceipt } from "./fixtures/scriptedProviderGallery.js";
import { htmlArtifactPlan, imageArtifactPlan, imageArtifactFiles, assertHtmlArtifactResponse } from "./fixtures/scriptedProviderImageArtifact.js";

// ROOTLESS finite records only; no SDK/session/event/network/history producer.
const scenario = "galleryRetainedHtml";
const id = "11111111-1111-4111-8111-111111111111";
const origin = "http://127.0.0.1:12345";
const scoped = `${origin}/api/session-artifacts/${id}/preview.html`;
const legacy = `${origin}/api/artifacts/preview.html`;
const identity = { provider: PROVIDER, model: MODEL, api: API };
const first = { role: "user", content: [{ type: "text", text: "show html artifact" }], timestamp: 1 };
const second = { role: "user", content: [{ type: "text", text: "show artifact" }], timestamp: 2 };
const prior = { role: "assistant", ...identity, stopReason: "stop", content: [{ type: "text", text: htmlArtifactPlan.final }] };
const admissions: GalleryInputReceipt[] = [
  { version: 1, nonce: "finite", sessionId: id, sequence: 1, text: first.content[0]!.text, source: "interactive", mode: "idle" },
  { version: 1, nonce: "finite", sessionId: id, sequence: 2, text: second.content[0]!.text, source: "interactive", mode: "steer" },
];
const context = (records: unknown[]) => records as TranscriptContext["messages"];

describe("retained HTML finite route/context contract ROOTLESS", () => {
  it("uses exactly canonical HTML then image literals and one-or-two genuine context branches", () => {
    expect(galleryPlans[scenario]).toEqual({ input: htmlArtifactPlan.input, secondInput: imageArtifactPlan.input, final: htmlArtifactPlan.final, secondFinal: imageArtifactPlan.final });
    expect(isClosedCommandScenario(scenario)).toBe(true); expect(maximumRequests(scenario)).toBe(2);
    expect(galleryInput(scenario, 1)).toBe("show html artifact"); expect(galleryInput(scenario, 2)).toBe("show artifact");
    expect(galleryContextReply(context([first]), scenario, 1, admissions.slice(0, 1), identity)).toBe("first");
    expect(galleryContextReply(context([first, second]), scenario, 1, admissions, identity)).toBe("combined");
    expect(galleryContextReply(context([first, prior, second]), scenario, 2, admissions, identity)).toBe("second");
    expect(galleryReplyText(scenario, "combined")).toBe(`${htmlArtifactPlan.final}\n\n${imageArtifactPlan.final}`);
    for (const records of [[second, first], [first, second, second], [first, { ...prior, api: "foreign" }, second], [first, { role: "toolResult" }, second]]) expect(() => galleryContextReply(context(records), scenario, 2, admissions, identity)).toThrow();
    expect(() => galleryContextReply(context([first, second]), scenario, 1, [admissions[0]!, { ...admissions[1]!, mode: "idle" }], identity)).toThrow();
    expect(() => galleryInput(scenario, 3)).toThrow();
  });
  it("counts ONLY exact owned scoped or legacy native GET HTML fetch/document requests", () => {
    expect(retainedHtmlPathCandidate("/api/artifacts/%70review.html")).toBe(true);
    expect(retainedHtmlPathCandidate("/other/preview.html")).toBe(true);
    expect(retainedHtmlPathCandidate("/api/artifacts/report.md")).toBe(false);
    expect(() => retainedHtmlRequestKind(origin, id, `${origin}/api/artifacts/%70review.html`, "GET", "document")).toThrow();
    for (const url of [scoped, legacy]) for (const type of ["fetch", "document"] as const) expect(retainedHtmlRequestKind(origin, id, url, "GET", type)).toBe(type);
    for (const url of [`${legacy}?sessionId=${id}`, `${scoped}?`, `${legacy}#x`, scoped.replace(id, "22222222-2222-4222-8222-222222222222"), `${origin}/other/preview.html`, legacy.replace(origin, "https://example.com")]) expect(() => retainedHtmlRequestKind(origin, id, url, "GET", "document")).toThrow();
    for (const type of ["xhr", "other", "image", "unknown"]) expect(() => retainedHtmlRequestKind(origin, id, scoped, "GET", type)).toThrow();
    expect(() => retainedHtmlRequestKind(origin, id, scoped, "POST", "fetch")).toThrow();
    expect(() => retainedHtmlRequestKind(origin, "mock-current", legacy, "GET", "document")).toThrow();
  });
  it("refuses vacuous no-reload equality and any actual new request after the checkpoint", () => {
    expect(() => assertRetainedHtmlCheckpoint(2, 2)).not.toThrow();
    for (const pair of [[0, 0], [1, 2], [2, 1], [-1, -1], [NaN, NaN], [1.5, 1.5]]) expect(() => assertRetainedHtmlCheckpoint(pair[0]!, pair[1]!)).toThrow();
  });
  it("requires positive inline-fetch AND PNG byte evidence without claiming document completion", () => {
    expect(() => assertGalleryResources(scenario, ["html-fetch", "html-document", "png", "png"])).not.toThrow();
    expect(() => assertGalleryResources(scenario, ["html-fetch", "png"])).not.toThrow(); // Doc counter is separate, not a completed-body claim.
    for (const resources of [[], ["png"], ["html-document", "png"], ["html-fetch"], ["html-fetch", "png", "report"], Array(9).fill("png")]) expect(() => assertGalleryResources(scenario, resources)).toThrow();
    expect(() => assertGalleryResources("galleryComposer", ["png", "report", "html-document"])).toThrow();
    expect(() => assertGalleryResources("galleryPanning", ["png", "html-fetch"])).toThrow();
  });
  it("keeps inline HTML full exact actual-SID bytes separate from counted legacy documents", () => {
    const bytes = imageArtifactFiles().find(file => file.name === "preview.html")!.bytes;
    const proof = { policy: "ActualSessionScopedHtmlBody" as const, url: scoped, method: "GET", status: 200, mediaType: "text/html; charset=utf-8", bytes };
    expect(() => assertHtmlArtifactResponse(origin, id, proof)).not.toThrow();
    for (const patch of [{ url: legacy }, { status: 304 }, { mediaType: "text/plain" }, { bytes: Buffer.from("substitute") }]) expect(() => assertHtmlArtifactResponse(origin, id, { ...proof, ...patch })).toThrow();
  });
});
