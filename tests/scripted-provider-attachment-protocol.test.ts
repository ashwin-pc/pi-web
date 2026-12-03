import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { API, MODEL, PROVIDER, maximumRequests, inputForRequest, type Binding } from "./fixtures/scriptedProviderControl.js";
import { ScriptedProviderHostApp } from "./fixtures/scriptedProviderHostApp.js";
import { assertAttachmentContext } from "./fixtures/scripted-model-provider.js";
import { attachmentPlans, attachmentBytes, attachmentPngBase64, attachmentReport, attachmentInput, parseAttachmentInput, assertAttachmentDescriptor, assertAttachmentAdmission, attachmentReportInput, attachmentReportOutput, type AttachmentScenario } from "./fixtures/scriptedProviderAttachments.js";

// Synthetic ROOTLESS protocol data, NOT actual uploads, SDK history, images or filesystem identity proof.
const workspace = "/owned/role/workspace";
const id = "33333333-3333-4333-8333-333333333333";
const profiles = Object.keys(attachmentPlans) as AttachmentScenario[];
function file(scenario: AttachmentScenario) {
  const plan = attachmentPlans[scenario];
  return { type: "file" as const, id, name: plan.name, mediaType: plan.mime, bytes: attachmentBytes(scenario).length,
    path: `${workspace}/.pi/web/attachments/${id}/${plan.name}`, contentUrl: `/api/attachments/${id}/${plan.name}` };
}
function context(values: unknown[]): TranscriptContext["messages"] { return values as TranscriptContext["messages"]; }
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const mock = { role: "assistant", api: API, provider: PROVIDER, model: MODEL, content: [{ type: "text", text: "Mock response." }], stopReason: "stop", timestamp: 2 };

describe("finite owned file-pointer protocol ROOTLESS", () => {
  it.each(profiles)("%s accepts only the exact normalized v2 file pointer", scenario => {
    const descriptor = file(scenario); const text = attachmentInput(scenario, descriptor);
    expect(() => assertAttachmentDescriptor(scenario, workspace, descriptor)).not.toThrow();
    expect(parseAttachmentInput(scenario, workspace, text)).toEqual(descriptor);
    expect(text).toContain("~~~json pi-web-attachments-v2");
    expect(text).not.toContain("contentUrl"); expect(text).not.toContain(attachmentPngBase64);
    expect(Object.isFrozen(attachmentPlans[scenario])).toBe(true);
    expect(() => assertAttachmentContext(context([user(text)]), scenario, 1, text)).not.toThrow();
  });
  it("retains API invalid3-byte png, exact valid browser PNG, notes and exact report helper source", () => {
    expect(attachmentBytes("attachmentApiInvalidPng")).toEqual(Buffer.from("png"));
    expect(attachmentBytes("attachmentApiInvalidPng").length).toBe(3);
    expect(attachmentBytes("attachmentDrop")).toEqual(Buffer.from("notes"));
    expect(attachmentBytes("attachmentOnly")).toEqual(Buffer.from(attachmentPngBase64, "base64"));
    const helper = readFileSync(new URL("./e2e/helpers/artifacts.ts", import.meta.url), "utf8");
    expect(helper).toContain(JSON.stringify(attachmentReport));
    const old = readFileSync(new URL("./e2e/attachment-preview.spec.ts", import.meta.url), "utf8");
    expect(old).toContain(attachmentPngBase64);
  });
  it("requires exact target workspace not suffix-only/foreign path, UUID and contentURL", () => {
    const descriptor = file("attachmentApiInvalidPng");
    for (const patch of [{ path: descriptor.path.replace(workspace, "/foreign") }, { path: descriptor.path.replace("/.pi/", "/../.pi/") },
      { id: "mock-current" }, { contentUrl: "blob:fake" }, { path: "/some/file.ts" }]) {
      expect(() => assertAttachmentDescriptor("attachmentApiInvalidPng", workspace, { ...descriptor, ...patch })).toThrow();
    }
  });
  it("refuses wrong name/MIME/byte count/type and unknown inline descriptor fields", () => {
    for (const scenario of profiles) for (const patch of [{ name: "other.png" }, { mediaType: "application/octet-stream" }, { bytes: 0 }, { bytes: 1 },
      { type: "reference" }, { data: attachmentPngBase64 }, { content: "png" }, { extra: true }]) {
      expect(() => assertAttachmentDescriptor(scenario, workspace, { ...file(scenario), ...patch })).toThrow();
    }
  });
  it("rejects v1/noncanonical/fake image/extra object/envelope/bytes payloads", () => {
    const scenario = "attachmentApiInvalidPng"; const descriptor = file(scenario); const text = attachmentInput(scenario, descriptor);
    const changes = [text.replace("version\":2", "version\":1"), text.replace("attachments-v2", "attachments-v1"), text + "\n",
      text.replace('"type":"file"', '"type":"image"'), text.replace('"bytes":3', '"bytes":4'), text.replace('"name":"tiny.png"', '"name":"foreign.png"'),
      text.replace('"version":2', '"version":2,"extra":true'), text.replace('"type":"file"', `"data":"${attachmentPngBase64}","type":"file"`),
      text.replace("describe this", "describe this ")];
    for (const value of changes) expect(() => parseAttachmentInput(scenario, workspace, value)).toThrow();
    expect(() => parseAttachmentInput(scenario, workspace, "describe this")).toThrow();
  });
  it("attachment-only codec uses real service default instruction, not a UI fill or image part", () => {
    const text = attachmentInput("attachmentOnly", file("attachmentOnly"));
    expect(text.startsWith("Please review the attached file.\n\n")).toBe(true);
    expect(parseAttachmentInput("attachmentOnly", workspace, text).name).toBe("tiny.png");
    // png occurs legitimately in filename/MIME, so no blanket !includes('png') privacy oracle.
    expect(attachmentInput("attachmentApiInvalidPng", file("attachmentApiInvalidPng"))).toContain("png");
  });
  it("two-turn report continuation validates exact completed SDK pointer history and plain report input", () => {
    for (const scenario of profiles.filter(value => attachmentPlans[value].requests === 2)) {
      const first = attachmentInput(scenario, file(scenario));
      expect(() => assertAttachmentContext(context([user(first), mock, user(attachmentReportInput)]), scenario, 2, first)).not.toThrow();
      expect(inputForRequest(scenario, 2)).toBe("show markdown artifact");
      expect(attachmentReportOutput).toBe("Here is a markdown artifact:\n\n[Artifact report](/api/artifacts/report.md)");
    }
  });
  it("rejects wrong/foreign pointer context, raw image parts, extra turns and substituted prior assistant", () => {
    const scenario = "attachmentPreviewHi"; const first = attachmentInput(scenario, file(scenario));
    for (const values of [[user("Hi")], [...context([user(first)]), user("extra")], [{ role: "user", content: [{ type: "text", text: first }, { type: "image", data: attachmentPngBase64, mimeType: "image/png" }] }]]) {
      expect(() => assertAttachmentContext(context(values), scenario, 1, first)).toThrow();
    }
    for (const patch of [{ model: "other" }, { api: "other" }, { provider: "other" }, { stopReason: "error" }, { content: [{ type: "text", text: "fake" }] }]) {
      expect(() => assertAttachmentContext(context([user(first), { ...mock, ...patch }, user(attachmentReportInput)]), scenario, 2, first)).toThrow();
    }
    expect(() => assertAttachmentContext(context([user(first), mock, user("other")]), scenario, 2, first)).toThrow();
  });
  it("finite one/two callback bounds do not admit arbitrary first prompts/third requests or widen past profiles", () => {
    for (const scenario of profiles) {
      expect(maximumRequests(scenario)).toBe(attachmentPlans[scenario].requests);
      expect(() => inputForRequest(scenario, 1)).toThrow();
      expect(() => inputForRequest(scenario, 3)).toThrow();
      if (attachmentPlans[scenario].requests === 1) expect(() => inputForRequest(scenario, 2)).toThrow();
    }
    expect(() => assertAttachmentAdmission("attachmentPreviewHi", 2, "steer", false, true, false)).not.toThrow();
    expect(() => assertAttachmentAdmission("attachmentPreviewHi", 2, undefined, true, false, true)).not.toThrow();
    for (const [request, mode, idle, busy, done] of [[1, "steer", false, true, false], [1, undefined, false, false, false], [2, "followUp", false, true, false], [2, "steer", true, false, true], [2, undefined, true, false, false], [3, undefined, true, false, true]] as const) {
      expect(() => assertAttachmentAdmission("attachmentPreviewHi", request, mode, idle, busy, done)).toThrow();
    }
    expect(() => assertAttachmentAdmission("attachmentDrop", 2, "steer", false, true, true)).toThrow();
    expect(maximumRequests("plain")).toBe(1); expect(maximumRequests("queueThree")).toBe(4); expect(maximumRequests("streamFollow")).toBe(2);
  });
  it("Current mock session is a finite NAME policy only on the four original pi-web hook profiles", () => {
    expect(profiles.filter(value => attachmentPlans[value].title)).toEqual(["attachmentDrop", "attachmentCorrelation", "attachmentOnly", "attachmentNavigation"]);
    expect(profiles).toHaveLength(7);
  });
});

// Exercise the existing request method without allocating a host, SDK root or socket.
// Synthetic ownership fields/fetch below prove cancellation/admission only, NOT real root identity.
const apiBinding: Binding = { version: 1, nonce: "rootless-nonce", sessionId: id, scenario: "attachmentApiInvalidPng", name: "Fixture attachmentApiInvalidPng" };
function rootlessApiOwner(flags: { closePromise?: Promise<void>; exitObserved?: boolean; closeObserved?: boolean } = {}) {
  const state = { sessionId: id, stage: 0, authorizedDelete: false };
  const rootMatches = vi.fn(() => true);
  const host = {
    ...flags, attachmentApiState: state, rootMatches,
    attachmentApiFetch: ScriptedProviderHostApp.prototype.attachmentApiFetch,
    control: { binding: () => apiBinding },
    listenerReceipt: { origin: "http://127.0.0.1:9876" },
    remainingWork: () => 1_000,
  } as unknown as ScriptedProviderHostApp;
  return { host, state, rootMatches };
}
const uploadInit = () => ({ method: "POST", headers: { "content-type": "application/octet-stream" }, body: Buffer.from("png") });
const uploadPath = "/api/attachments?name=tiny.png&mediaType=image%2Fpng";

describe("finite attachment API cancellation/admission ROOTLESS", () => {
  it("forwards a combined native caller/work signal and returns the untouched Response", async () => {
    const { host, state } = rootlessApiOwner();
    const controller = new AbortController();
    const response = new Response("synthetic", { status: 201 });
    let forwarded: AbortSignal | null | undefined;
    const request = vi.fn((_target: unknown, init: RequestInit) => { forwarded = init.signal; return Promise.resolve(response); });
    vi.stubGlobal("fetch", request);
    try {
      expect(await host.attachmentApiFetch(apiBinding, uploadPath, { ...uploadInit(), signal: controller.signal })).toBe(response);
      expect(state.stage).toBe(1);
      expect(request).toHaveBeenCalledTimes(1);
      expect(forwarded).toBeInstanceOf(AbortSignal);
      expect(forwarded).not.toBe(controller.signal);
      if (!forwarded) throw new Error("Missing native forwarded signal");
      const reason = new Error("synthetic runner cancellation");
      controller.abort(reason);
      expect(forwarded.aborted).toBe(true);
      expect(forwarded.reason).toBe(reason);
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects an already-aborted caller before root observation, stage admission or fetch", async () => {
    const { host, state, rootMatches } = rootlessApiOwner();
    const controller = new AbortController(); const reason = new Error("synthetic timeout");
    controller.abort(reason);
    const request = vi.fn(); vi.stubGlobal("fetch", request);
    try {
      await expect(host.attachmentApiFetch(apiBinding, uploadPath, { ...uploadInit(), signal: controller.signal })).rejects.toBe(reason);
      expect(state.stage).toBe(0);
      expect(rootMatches).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects new requests as soon as canonical close starts or the owned process exits", async () => {
    const request = vi.fn(); vi.stubGlobal("fetch", request);
    try {
      for (const flags of [{ closePromise: Promise.resolve() }, { exitObserved: true }, { closeObserved: true }]) {
        const { host, state, rootMatches } = rootlessApiOwner(flags);
        await expect(host.attachmentApiFetch(apiBinding, uploadPath, uploadInit())).rejects.toThrow("admission closed");
        expect(state.stage).toBe(0);
        expect(rootMatches).not.toHaveBeenCalled();
      }
      expect(request).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
