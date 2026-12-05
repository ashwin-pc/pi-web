import { describe, expect, it } from "vitest";
import { artifactPlan, assertArtifactInput, assertArtifactContext, imageArtifactFiles } from "./fixtures/scriptedProviderImageArtifact.js";
import { inputForRequest, maximumRequests, isClosedCommandScenario } from "./fixtures/scriptedProviderControl.js";
import { isFinalOnlyPresentationScenario } from "./fixtures/scripted-model-provider.js";
import { inlineArtifactCandidate, inlineArtifactNames, inlineArtifactLimit, assertInlineArtifactRoute, assertAudioDownloadBody, assertAudioDownloadBytes, type InlineArtifactKind } from "./fixtures/scriptedProviderInlineMedia.js";

// ROOTLESS component validator inputs only; no SDK/history/browser/native-download producer.
const origin = "http://127.0.0.1:12345"; const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const kinds: readonly InlineArtifactKind[] = ["markdown", "image", "video", "audio"];
const audioUrl = `${origin}/api/session-artifacts/${id}/e2e-audio-artifact.mp3`;
describe("inline four finite original artifact contracts ROOTLESS", () => {
  it("reuses the existing image/report plans and adds only exact original audio/video transports", () => {
    const expected = [
      ["imageArtifact", "show artifact", "Here is a screenshot:\n\n![e2e-test](/api/artifacts/e2e-test.png)"],
      ["reportArtifact", "show markdown artifact", "Here is a markdown artifact:\n\n[Artifact report](/api/artifacts/report.md)"],
      ["videoArtifact", "show video artifact", "Here is a video artifact:\n\n[e2e-video-artifact.webm](/api/artifacts/e2e-video-artifact.webm)"],
      ["audioArtifact", "show audio artifact", "Here is an audio artifact:\n\n[e2e-audio-artifact.mp3](/api/artifacts/e2e-audio-artifact.mp3)"],
    ] as const;
    for (const [scenario, input, final] of expected) {
      expect(artifactPlan(scenario)).toEqual({ input, final }); expect(inputForRequest(scenario, 1)).toBe(input);
      expect(maximumRequests(scenario)).toBe(1); expect(isClosedCommandScenario(scenario)).toBe(true); expect(isFinalOnlyPresentationScenario(scenario)).toBe(true);
      expect(() => inputForRequest(scenario, 2)).toThrow();
      expect(() => assertArtifactInput(scenario, input, "interactive", undefined)).not.toThrow();
      for (const source of ["rpc", "extension"]) expect(() => assertArtifactInput(scenario, input, source, undefined)).toThrow();
      expect(() => assertArtifactInput(scenario, input, "interactive", "steer")).toThrow();
    }
  });
  it("requires sole actual interactive input context, not tool/image/prior/repeated user context", () => {
    for (const scenario of ["videoArtifact", "audioArtifact"] as const) {
      const user = { role: "user", content: [{ type: "text", text: artifactPlan(scenario).input }] };
      expect(() => assertArtifactContext(scenario, [user], 1)).not.toThrow();
      for (const context of [[], [user, user], [user, { role: "assistant", content: "prior" }], [{ role: "toolResult", content: user.content }], [{ ...user, content: [{ type: "text", text: "foreign" }] }]]) expect(() => assertArtifactContext(scenario, context, 1)).toThrow();
      expect(() => assertArtifactContext(scenario, [user], 2)).toThrow();
    }
  });
  it("positively accepts exact actual SID routes and selects aliases only for refusal", () => {
    for (const kind of kinds) {
      const path = `/api/session-artifacts/${id}/${inlineArtifactNames[kind]}`; const url = `${origin}${path}`;
      expect(inlineArtifactCandidate(path)).toBe(true); expect(() => assertInlineArtifactRoute(origin, id, kind, url, "GET")).not.toThrow();
      for (const bad of [`${url}?download=1`, `${url}?`, `${url}#x`, url.replace(origin, "http://foreign.invalid"), url.replace(id, "bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee"), `${origin}/unknown/${inlineArtifactNames[kind]}`, `${origin}/api/artifacts/${inlineArtifactNames[kind]}`]) expect(() => assertInlineArtifactRoute(origin, id, kind, bad, "GET")).toThrow();
      expect(() => assertInlineArtifactRoute(origin, id, kind, url, "POST")).toThrow();
      expect(inlineArtifactCandidate(`/unknown/${inlineArtifactNames[kind]}`)).toBe(true);
    }
    const encoded = `/api/session-artifacts/${id}/%65%32e-audio-artifact.mp3`;
    expect(inlineArtifactCandidate(encoded)).toBe(true); expect(() => assertInlineArtifactRoute(origin, id, "audio", `${origin}${encoded}`, "GET")).toThrow();
    expect(inlineArtifactCandidate("/assets/main.js")).toBe(false);
    expect(inlineArtifactLimit("image")).toBe(4); expect(inlineArtifactLimit("markdown")).toBe(8);
    expect(() => inlineArtifactLimit("other" as InlineArtifactKind)).toThrow();
  });
  it("requires exact native audio fetch 200/MIME/three bytes, never empty or a playback claim", () => {
    expect(() => assertAudioDownloadBody(origin, id, audioUrl, "GET", 200, "audio/mpeg", Buffer.from("MP3"))).not.toThrow();
    for (const status of [206, 404, 416]) expect(() => assertAudioDownloadBody(origin, id, audioUrl, "GET", status, "audio/mpeg", Buffer.from("MP3"))).toThrow();
    expect(() => assertAudioDownloadBody(origin, id, audioUrl, "GET", 200, "video/webm", Buffer.from("MP3"))).toThrow();
    for (const bytes of [Buffer.from([]), Buffer.from("MP"), Buffer.from("MP3x"), Buffer.from("mp3")]) expect(() => assertAudioDownloadBytes(bytes)).toThrow();
  });
  it("retains all original eight files, including empty WEBM and exactly three-byte MP3", () => {
    const files = imageArtifactFiles(); expect(files).toHaveLength(8);
    expect(files.find(item => item.name === "e2e-video-artifact.webm")?.bytes).toEqual(Buffer.from([]));
    expect(files.find(item => item.name === "e2e-audio-artifact.mp3")?.bytes).toEqual(Buffer.from("MP3"));
  });
});
