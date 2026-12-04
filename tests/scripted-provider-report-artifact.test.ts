import { describe, expect, it } from "vitest";
import { plans, inputForRequest, maximumRequests, isClosedCommandScenario } from "./fixtures/scriptedProviderControl.js";
import { attachmentReportInput, attachmentReportOutput } from "./fixtures/scriptedProviderAttachments.js";
import { artifactPlan, isArtifactScenario, assertArtifactInput, assertArtifactContext, imageArtifactFiles,
  assertImageArtifactInput, assertImageArtifactContext, assertImageArtifactResponse, assertReportArtifactResponse, assertReportArtifactResources } from "./fixtures/scriptedProviderImageArtifact.js";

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
  it("validates exact existing report/HTML bytes, native scoped actual SID, HTTP status and MIME", () => {
    const origin = "http://127.0.0.1:12345"; const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    expect(() => assertReportArtifactResponse("png" as never, origin, id, "", 200, "image/png", new Uint8Array())).toThrow();
    for (const resource of ["report", "html"] as const) {
      const name = resource === "report" ? "report.md" : "preview.html";
      const mime = resource === "report" ? "text/markdown" : "text/html";
      const bytes = imageArtifactFiles().find(file => file.name === name)!.bytes;
      const url = `${origin}/api/session-artifacts/${id}/${name}`;
      expect(() => assertReportArtifactResponse(resource, origin, id, url, 200, `${mime}; charset=utf-8`, bytes)).not.toThrow();
      for (const foreign of [url.replace(id, "mock-current"), url.replace("12345", "12346"), url + "?sessionId=foreign", `${origin}/api/artifacts/${name}`]) {
        expect(() => assertReportArtifactResponse(resource, origin, id, foreign, 200, mime, bytes)).toThrow();
      }
      expect(() => assertReportArtifactResponse(resource, origin, id, url, 404, mime, bytes)).toThrow();
      expect(() => assertReportArtifactResponse(resource, origin, id, url, 200, "image/png", bytes)).toThrow();
      expect(() => assertReportArtifactResponse(resource, origin, id, url, 200, mime, Buffer.from("substituted"))).toThrow();
      expect(() => assertImageArtifactResponse(origin, id, url, 200, mime, bytes)).toThrow();
    }
  });
});
