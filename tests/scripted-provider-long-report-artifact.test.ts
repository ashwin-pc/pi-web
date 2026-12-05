import { describe, expect, it } from "vitest";
import { plans, inputForRequest, maximumRequests, isClosedCommandScenario, isScenario } from "./fixtures/scriptedProviderControl.js";
import { artifactPlans, artifactPlan, isArtifactScenario, longReportArtifactPlan, imageArtifactFiles,
  assertArtifactInput, assertArtifactContext, assertLongReportArtifactResources, assertLongReportArtifactResponse,
  longReportArtifactRouteFacts, assertReportArtifactResources, assertReportArtifactResponse, reportArtifactRouteFacts,
  htmlArtifactPlan, htmlArtifactRouteFacts, assertHtmlArtifactResponse,
  assertReportFamilyMember, assertReportFamilyResources, reportFamilyResponseLimit, type ReportFamilyMode, type ReportFamilyResource,
} from "./fixtures/scriptedProviderImageArtifact.js";

// Rootless finite data/policy only. No filesystem, browser, SDK session or process allocation.
describe("closed single-prompt long report artifact", () => {
  const input = "show long markdown artifact";
  const final = "Here is a long markdown artifact:\n\n[Long artifact report](/api/artifacts/long-report.md)";
  const origin = "http://127.0.0.1:12345";
  const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const url = `${origin}/api/session-artifacts/${id}/long-report.md`;
  const longBytes = () => imageArtifactFiles().find(file => file.name === "long-report.md")!.bytes;
  const proof = () => ({ policy: "ActualSessionScopedLongReportBody" as const, method: "GET", url,
    status: 200, mediaType: "text/markdown; charset=utf-8", bytes: longBytes() });

  it("retains the long member with the original input/final and ordinal1 only", () => {
    expect(Object.keys(artifactPlans).sort()).toEqual(["audioArtifact", "htmlArtifact", "imageArtifact", "longReportArtifact", "reportArtifact", "videoArtifact"]);
    expect(longReportArtifactPlan).toEqual({ input, final });
    expect(Object.isFrozen(longReportArtifactPlan)).toBe(true);
    expect(plans.longReportArtifact).toBe(longReportArtifactPlan);
    expect(artifactPlan("longReportArtifact")).toBe(longReportArtifactPlan);
    expect(isScenario("longReportArtifact")).toBe(true);
    expect(isArtifactScenario("longReportArtifact")).toBe(true);
    expect(isClosedCommandScenario("longReportArtifact")).toBe(true);
    expect(maximumRequests("longReportArtifact")).toBe(1);
    expect(inputForRequest("longReportArtifact", 1)).toBe(input);
    for (const request of [0, 2, -1, 1.5, NaN]) expect(() => inputForRequest("longReportArtifact", request)).toThrow();
    for (const name of ["longReport", "long-report", "report", "constructor", undefined, {}, null]) expect(isArtifactScenario(name)).toBe(false);
    expect(() => artifactPlan("longReport" as never)).toThrow();
  });

  it("adds exact inline HTML input/context/ordinal without aliasing fenced or nested HTML", () => {
    const input = "show html artifact";
    expect(htmlArtifactPlan).toEqual({ input, final: "Here is an HTML artifact:\n\n[Interactive preview](/api/artifacts/preview.html)" });
    expect(plans.htmlArtifact).toBe(htmlArtifactPlan); expect(isClosedCommandScenario("htmlArtifact")).toBe(true);
    expect(maximumRequests("htmlArtifact")).toBe(1); expect(inputForRequest("htmlArtifact", 1)).toBe(input);
    for (const request of [0, 2, NaN]) expect(() => inputForRequest("htmlArtifact", request)).toThrow();
    expect(() => assertArtifactInput("htmlArtifact", input, "interactive", undefined)).not.toThrow();
    for (const wrong of ["please return html preview", "show markdown artifact", input + " "]) expect(() => assertArtifactInput("htmlArtifact", wrong, "interactive", undefined)).toThrow();
    expect(() => assertArtifactInput("htmlArtifact", input, "rpc", undefined)).toThrow();
    expect(() => assertArtifactInput("htmlArtifact", input, "interactive", "steer")).toThrow();
    const user = { role: "user", content: input };
    const system = { role: "system", timestamp: 1, content: "synthetic" };
    expect(() => assertArtifactContext("htmlArtifact", [system, user], 1)).not.toThrow();
    for (const history of [[], [user, user], [{ role: "assistant", content: "prior" }, user], [{ role: "user", content: [{ type: "image", data: "foreign" }] }]]) expect(() => assertArtifactContext("htmlArtifact", history, 1)).toThrow();
    expect(() => assertArtifactContext("htmlArtifact", [user], 2)).toThrow();
  });

  it("requires completed scoped inline HTML bytes and keeps nested A headers-only distinct", () => {
    const url = `${origin}/api/session-artifacts/${id}/preview.html`;
    const bytes = imageArtifactFiles().find(file => file.name === "preview.html")!.bytes;
    const proof = { policy: "ActualSessionScopedHtmlBody" as const, method: "GET", url, status: 200, mediaType: "text/html; charset=utf-8", bytes };
    expect(() => assertHtmlArtifactResponse(origin, id, proof)).not.toThrow();
    expect(htmlArtifactRouteFacts(origin, id, url)).toEqual({ policy: "ActualSessionScopedHtmlBody", actualSessionScoped: true, appWorkspaceUnscoped: false, routeMatches: true });
    for (const wrong of [`${origin}/api/artifacts/preview.html`, url + "?", url + "?sessionId=" + id, url.replace(id, "mock-current"), url.replace(id, "bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee"), url.replace("12345", "12346"), url.replace("preview.html", "report.md")]) expect(() => assertHtmlArtifactResponse(origin, id, { ...proof, url: wrong })).toThrow();
    for (const bad of [{ method: "POST" }, { status: 404 }, { mediaType: "text/markdown" }, { bytes: Buffer.from("substituted") }, { bytes: undefined }, { policy: "AppWorkspaceUnscopedHtmlHeaders" }]) expect(() => assertHtmlArtifactResponse(origin, id, { ...proof, ...bad } as never)).toThrow();
    const nested = { policy: "AppWorkspaceUnscopedHtmlHeaders" as const, method: "GET", url: `${origin}/api/artifacts/preview.html`, status: 200, mediaType: "text/html" };
    expect(() => assertReportArtifactResponse(origin, id, nested)).not.toThrow();
    expect(() => assertReportArtifactResponse(origin, id, { ...nested, bytes } as never)).toThrow();
    expect(() => assertReportArtifactResponse(origin, id, proof as never)).toThrow();
    expect(() => assertReportFamilyResources("html-artifact", [])).toThrow();
    expect(() => assertReportFamilyResources("html-artifact", ["inline-html"])).not.toThrow();
    expect(() => assertReportFamilyResources("html-artifact", ["inline-html", "html"])).toThrow();
  });

  it("requires exact interactive text and rejects alternate source, queue, short alias and whitespace", () => {
    expect(() => assertArtifactInput("longReportArtifact", input, "interactive", undefined)).not.toThrow();
    for (const text of ["show markdown artifact", "show artifact", ` ${input}`, `${input}\n`, `${input} `]) {
      expect(() => assertArtifactInput("longReportArtifact", text, "interactive", undefined)).toThrow();
    }
    for (const source of ["rpc", "extension", "unknown"]) expect(() => assertArtifactInput("longReportArtifact", input, source, undefined)).toThrow();
    for (const behavior of ["steer", "followUp", null]) expect(() => assertArtifactInput("longReportArtifact", input, "interactive", behavior)).toThrow();
    expect(() => assertArtifactInput("reportArtifact", input, "interactive", undefined)).toThrow();
    expect(() => assertArtifactInput("imageArtifact", input, "interactive", undefined)).toThrow();
  });

  it("validates real public system shape plus one first text user; no image, prior assistant, tool or extra user", () => {
    const system = { role: "system", timestamp: 1, content: "synthetic public metadata", sections: { fixture: "synthetic" }, toolsAdded: [], toolsRemoved: [] };
    const user = { role: "user", content: [{ type: "text", text: input }] };
    expect(() => assertArtifactContext("longReportArtifact", [system, user], 1)).not.toThrow();
    expect(() => assertArtifactContext("longReportArtifact", [{ role: "user", content: input }], 1)).not.toThrow();
    const badHistories = [[], [user, user], [{ role: "assistant", content: "prior" }, user], [user, { role: "toolResult", content: "foreign" }],
      [{ role: "user", content: [{ type: "text", text: input }, { type: "image", data: "foreign" }] }],
      [{ role: "user", content: "show markdown artifact" }], [{ ...system, source: "foreign" }, user], [{ ...system, timestamp: NaN }, user]];
    for (const history of badHistories) expect(() => assertArtifactContext("longReportArtifact", history, 1)).toThrow();
    expect(() => assertArtifactContext("longReportArtifact", [user], 2)).toThrow();
    expect(() => assertArtifactContext("reportArtifact", [user], 1)).toThrow();
  });

  it("uses the unchanged canonical80-section eight-file bytes for every retained long response", () => {
    const files = imageArtifactFiles();
    expect(files).toHaveLength(8);
    const body = longBytes().toString();
    expect(body.startsWith("# Long artifact report\n\n## Section 1\n")).toBe(true);
    expect(body.match(/^## Section /gm)).toHaveLength(80);
    expect(body.endsWith("## Section 80\n\nLong artifact content stays in the conversation scrollbar.\n")).toBe(true);
    expect(() => assertLongReportArtifactResponse(origin, id, proof())).not.toThrow();
    expect(longReportArtifactRouteFacts(origin, id, url)).toEqual({ policy: "ActualSessionScopedLongReportBody", actualSessionScoped: true, appWorkspaceUnscoped: false, routeMatches: true });
    const changed = longBytes(); changed[changed.length - 1] = 0;
    for (const bytes of [changed, new Uint8Array(), files.find(file => file.name === "report.md")!.bytes, files.find(file => file.name === "preview.html")!.bytes]) {
      expect(() => assertLongReportArtifactResponse(origin, id, { ...proof(), bytes })).toThrow();
    }
    expect(() => assertLongReportArtifactResponse(origin, id, { ...proof(), bytes: undefined } as never)).toThrow();
    // Later retained responses are not skipped/deduplicated after the first passes.
    assertLongReportArtifactResponse(origin, id, proof());
    expect(() => assertLongReportArtifactResponse(origin, id, { ...proof(), bytes: changed })).toThrow();
  });

  it("rejects short/html/foreign/query routes and nonGET/status/MIME/unknown policy", () => {
    for (const foreign of [url.replace("long-report.md", "report.md"), url.replace("long-report.md", "preview.html"),
      url.replace(id, "mock-current"), url.replace(id, "bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee"), url.replace("12345", "12346"),
      `${origin}/api/artifacts/long-report.md`, url + "?", url + "?sessionId=" + id, url + "#report"]) {
      expect(() => assertLongReportArtifactResponse(origin, id, { ...proof(), url: foreign })).toThrow();
    }
    expect(() => assertLongReportArtifactResponse(origin, "mock-current", proof())).toThrow();
    for (const bad of [{ status: 404 }, { status: 202 }, { method: "POST" }, { method: "HEAD" }, { mediaType: "text/html" },
      { mediaType: "" }, { policy: "ActualSessionScopedReportBody" }, { policy: "AppWorkspaceUnscopedHtmlHeaders" }, { policy: "skip-body" }]) {
      expect(() => assertLongReportArtifactResponse(origin, id, { ...proof(), ...bad } as never)).toThrow();
    }
    expect(() => assertReportArtifactResponse(origin, id, proof() as never)).toThrow("Unknown");
    expect(() => reportArtifactRouteFacts("long-report" as never, origin, id, url)).toThrow();
  });

  it("separates the history handle budget from existing response limits and byte policies", () => {
    expect(reportFamilyResponseLimit("report-history")).toBe(32);
    for (const mode of ["report", "report-and-html", "long-report", "html-artifact"] as const) expect(reportFamilyResponseLimit(mode)).toBe(8);
    expect(() => reportFamilyResponseLimit("unknown" as never)).toThrow();
    expect(() => assertReportFamilyResources("report-history", ["report", "report"])).not.toThrow();
    expect(() => assertReportFamilyResources("report-history", [])).toThrow();
    for (const resource of ["html", "inline-html", "long-report"] as const) expect(() => assertReportFamilyMember("report-history", resource)).toThrow();
  });

  it("uses one closed selected-mode eligibility rule for every known member and rejects unknown modes", () => {
    for (const mode of ["report", "report-history", "report-and-html", "long-report", "html-artifact"] as const) {
      for (const resource of ["report", "html", "long-report", "inline-html"] as const) {
        const allowed = mode === "report" || mode === "report-history" ? resource === "report"
          : mode === "report-and-html" ? resource === "report" || resource === "html"
          : mode === "html-artifact" ? resource === "inline-html" : resource === "long-report";
        if (allowed) expect(() => assertReportFamilyMember(mode, resource)).not.toThrow();
        else expect(() => assertReportFamilyMember(mode, resource)).toThrow();
      }
      expect(() => assertReportFamilyMember(mode, "unknown" as never)).toThrow();
    }
    for (const unknown of ["unknown", "constructor", "__proto__", undefined, null]) {
      expect(() => assertReportFamilyMember(unknown as never, "report")).toThrow();
      expect(() => assertReportFamilyResources(unknown as never, [])).toThrow();
    }
  });

  it("denies late known foreign rows before any proof operation while retaining valid duplicate rows", async () => {
    const cases: Array<{ mode: ReportFamilyMode; initial: ReportFamilyResource[]; late: ReportFamilyResource }> = [
      { mode: "report-history", initial: ["report"], late: "inline-html" },
      { mode: "html-artifact", initial: ["inline-html"], late: "html" },
      { mode: "report-and-html", initial: ["report", "html"], late: "inline-html" },
      { mode: "long-report", initial: ["long-report"], late: "report" },
      { mode: "long-report", initial: ["long-report"], late: "html" },
      { mode: "report", initial: ["report"], late: "long-report" },
      { mode: "report-and-html", initial: ["report", "html"], late: "long-report" },
    ];
    for (const { mode, initial, late } of cases) {
      const live = [...initial]; const proofOperations: ReportFamilyResource[] = [];
      assertReportFamilyResources(mode, live);
      const append = Promise.resolve().then(() => { live.push(late); });
      const consume = async () => {
        for (const resource of live) {
          assertReportFamilyMember(mode, resource); // Must precede headers OR body work.
          proofOperations.push(resource);
          await Promise.resolve();
        }
      };
      await expect(consume()).rejects.toThrow("Foreign");
      await append;
      expect(live).toEqual([...initial, late]);
      expect(proofOperations).toEqual(initial);
    }
    const live: ReportFamilyResource[] = ["long-report"];
    const append = Promise.resolve().then(() => { live.push("long-report"); });
    const consumed: ReportFamilyResource[] = [];
    assertReportFamilyResources("long-report", live);
    for (const resource of live) {
      assertReportFamilyMember("long-report", resource);
      consumed.push(resource);
      await Promise.resolve();
    }
    await append;
    expect(consumed).toEqual(["long-report", "long-report"]);
  });

  it("models late overflow refusal after a yielded body even when the retained rows are otherwise eligible", async () => {
    for (const mode of ["long-report", "report-history"] as const) {
      const limit = reportFamilyResponseLimit(mode);
      const member = mode === "long-report" ? "long-report" : "report";
      const live: ReportFamilyResource[] = Array.from({ length: limit }, () => member);
      let overflow = false;
      assertReportFamilyResources(mode, live);
      const late = Promise.resolve().then(() => { overflow = true; });
      const consume = async () => {
        for (const resource of live) {
          if (overflow) throw new Error("Finite report response observation bound");
          assertReportFamilyMember(mode, resource);
          await Promise.resolve();
          if (overflow) throw new Error("Finite report response observation bound");
        }
        if (overflow) throw new Error("Finite report response observation bound");
      };
      await expect(consume()).rejects.toThrow("bound");
      await late;
      expect(live).toHaveLength(limit); // Overflow never retains a response beyond the selected budget.
    }
  });

  it("requires actual long responses only; existing short/HTML policies cannot accept a long alias", () => {
    expect(() => assertLongReportArtifactResources(["long-report"])).not.toThrow();
    expect(() => assertLongReportArtifactResources(["long-report", "long-report"])).not.toThrow();
    for (const resources of [[], ["report"], ["html"], ["long-report", "report"], ["long-report", "html"], ["png"], ["unknown"]]) {
      expect(() => assertLongReportArtifactResources(resources as never)).toThrow();
    }
    expect(() => assertReportArtifactResources("long-report" as never, ["report"])).toThrow();
    expect(() => assertReportArtifactResources("report", ["long-report"] as never)).toThrow();
    expect(() => assertReportArtifactResources("report-and-html", ["report", "html", "long-report"] as never)).toThrow();
  });
});
