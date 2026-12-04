import { describe, expect, it } from "vitest";
import { plans, inputForRequest, maximumRequests, isClosedCommandScenario } from "./fixtures/scriptedProviderControl.js";
import { attachmentReportInput, attachmentReportOutput } from "./fixtures/scriptedProviderAttachments.js";
import { artifactPlan, isArtifactScenario, assertArtifactInput, assertArtifactContext, imageArtifactFiles,
  assertImageArtifactInput, assertImageArtifactContext, assertImageArtifactResponse, assertReportArtifactResponse, assertReportArtifactResources, reportArtifactRouteFacts } from "./fixtures/scriptedProviderImageArtifact.js";

// Rootless finite policy/data only: no filesystem, app, SDK or browser allocations.
describe("single-prompt owned report artifact", () => {
  it("discriminates exactly two profiles without relaxing existing image literals or callback bounds", () => {
    expect(plans.reportArtifact).toBe(artifactPlan("reportArtifact"));
    expect(artifactPlan("reportArtifact")).toEqual({ input: attachmentReportInput, final: attachmentReportOutput });
    expect(inputForRequest("reportArtifact", 1)).toBe("show markdown artifact");
    expect(maximumRequests("reportArtifact")).toBe(1); expect(maximumRequests("imageArtifact")).toBe(1);
    expect(isClosedCommandScenario("reportArtifact")).toBe(true);
    expect(isClosedCommandScenario("plain")).toBe(false); expect(isClosedCommandScenario("report")).toBe(false);
    for (const request of [0, 2, -1, 1.5, NaN]) expect(() => inputForRequest("reportArtifact", request)).toThrow();
    for (const scenario of ["plain", "attachmentNavigation", "report", "longReport", "constructor", null, {}]) expect(isArtifactScenario(scenario)).toBe(false);
    expect(() => artifactPlan("arbitrary" as never)).toThrow();
    expect(() => assertArtifactInput("reportArtifact", "show markdown artifact", "interactive", undefined)).not.toThrow();
    for (const text of ["show artifact", "photo and report", " show markdown artifact", "show markdown artifact\n"]) expect(() => assertArtifactInput("reportArtifact", text, "interactive", undefined)).toThrow();
    for (const source of ["rpc", "extension", "unknown"]) expect(() => assertArtifactInput("reportArtifact", attachmentReportInput, source, undefined)).toThrow();
    expect(() => assertArtifactInput("reportArtifact", attachmentReportInput, "interactive", "followUp")).toThrow();
    expect(() => assertImageArtifactInput(attachmentReportInput, "interactive", undefined)).toThrow();
  });
  it("requires one exact first user, permits only validated SDK system metadata and rejects upload/two-turn histories", () => {
    const user = { role: "user", content: [{ type: "text", text: attachmentReportInput }] };
    const system = { role: "system", content: "synthetic", timestamp: 1, toolsAdded: [], toolsRemoved: [] };
    expect(() => assertArtifactContext("reportArtifact", [system, user], 1)).not.toThrow();
    expect(() => assertImageArtifactContext([system, user], 1)).toThrow();
    for (const history of [[], [user, user], [{ role: "user", content: "photo and report" }, { role: "assistant", content: "Mock response." }, user],
      [user, { role: "toolResult", content: "report" }], [{ role: "user", content: [{ type: "image", data: "foreign" }] }], [{ ...system, foreign: true }, user]]) {
      expect(() => assertArtifactContext("reportArtifact", history, 1)).toThrow();
    }
    expect(() => assertArtifactContext("reportArtifact", [user], 2)).toThrow();
  });
  it("requires report evidence in both profiles and HTML only for navigation without requiring a PNG", () => {
    expect(() => assertReportArtifactResources("report", ["report"])).not.toThrow();
    expect(() => assertReportArtifactResources("report-and-html", ["report", "html", "report"])).not.toThrow();
    expect(() => assertReportArtifactResources("report", [])).toThrow();
    expect(() => assertReportArtifactResources("report-and-html", ["report"])).toThrow();
    expect(() => assertReportArtifactResources("report-and-html", ["html"])).toThrow();
    expect(() => assertReportArtifactResources("report", ["png" as never])).toThrow();
    expect(() => assertReportArtifactResources("arbitrary" as never, ["report"])).toThrow();
  });
  it("preserves actual-session report GET/header/full-byte proof for every retained response", () => {
    const origin = "http://127.0.0.1:12345"; const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const bytes = imageArtifactFiles().find(file => file.name === "report.md")!.bytes;
    const url = `${origin}/api/session-artifacts/${id}/report.md`;
    const proof = { policy: "ActualSessionScopedReportBody" as const, method: "GET", url, status: 200, mediaType: "text/markdown; charset=utf-8", bytes };
    expect(() => assertReportArtifactResponse(origin, id, proof)).not.toThrow();
    expect(reportArtifactRouteFacts("report", origin, id, url)).toEqual({ policy: "ActualSessionScopedReportBody", actualSessionScoped: true, appWorkspaceUnscoped: false, routeMatches: true });
    for (const foreign of [url.replace(id, "mock-current"), url.replace(id, "bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee"), url.replace("12345", "12346"), url + "?sessionId=foreign", `${origin}/api/artifacts/report.md`]) {
      expect(() => assertReportArtifactResponse(origin, id, { ...proof, url: foreign })).toThrow();
    }
    for (const bad of [{ status: 404 }, { method: "POST" }, { mediaType: "text/html" }, { bytes: Buffer.from("substituted") }, { bytes: new Uint8Array() }]) {
      expect(() => assertReportArtifactResponse(origin, id, { ...proof, ...bad })).toThrow();
    }
    expect(() => assertReportArtifactResponse(origin, id, { ...proof, bytes: undefined } as never)).toThrow();
    // Repeated reports are not deduplicated: a later changed body must still fail.
    assertReportArtifactResponse(origin, id, proof);
    expect(() => assertReportArtifactResponse(origin, id, { ...proof, bytes: Buffer.from("changed later report") })).toThrow();
    expect(() => assertImageArtifactResponse(origin, id, url, 200, proof.mediaType, bytes)).toThrow();
  });
  it("admits only exact app-workspace HTML headers and never claims completed HTML body bytes", () => {
    const origin = "http://127.0.0.1:12345"; const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const url = `${origin}/api/artifacts/preview.html`;
    const proof = { policy: "AppWorkspaceUnscopedHtmlHeaders" as const, method: "GET", url, status: 200, mediaType: "text/html; charset=utf-8" };
    expect(() => assertReportArtifactResponse(origin, id, proof)).not.toThrow();
    expect(reportArtifactRouteFacts("html", origin, id, url)).toEqual({ policy: "AppWorkspaceUnscopedHtmlHeaders", actualSessionScoped: false, appWorkspaceUnscoped: true, routeMatches: true });
    const scoped = `${origin}/api/session-artifacts/${id}/preview.html`;
    expect(reportArtifactRouteFacts("html", origin, id, scoped)).toEqual({ policy: "AppWorkspaceUnscopedHtmlHeaders", actualSessionScoped: true, appWorkspaceUnscoped: false, routeMatches: false });
    for (const foreign of [scoped, scoped.replace(id, "mock-current"), url + "?", url + "?sessionId=" + id, url + "#preview", url.replace("12345", "12346"), `${origin}/api/artifacts/report.md`, `${origin}/api/artifacts/other.html`, `${origin}/preview.html`]) {
      expect(() => assertReportArtifactResponse(origin, id, { ...proof, url: foreign })).toThrow();
    }
    for (const bad of [{ status: 404 }, { status: 500 }, { method: "POST" }, { method: "HEAD" }, { mediaType: "text/markdown" }, { mediaType: "" }]) {
      expect(() => assertReportArtifactResponse(origin, id, { ...proof, ...bad })).toThrow();
    }
    expect(() => assertReportArtifactResponse(origin, id, { ...proof, bytes: imageArtifactFiles().find(file => file.name === "preview.html")!.bytes } as never)).toThrow("not part");
    expect(() => assertReportArtifactResponse(origin, id, { ...proof, policy: "skip-body" } as never)).toThrow("Unknown");
    expect(() => reportArtifactRouteFacts("other" as never, origin, id, url)).toThrow();
    expect(() => assertReportArtifactResponse(origin, id, { ...proof, policy: "ActualSessionScopedReportBody" } as never)).toThrow();
  });
});
