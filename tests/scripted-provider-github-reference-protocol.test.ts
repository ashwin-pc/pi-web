import { describe, expect, it } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { sdkRetrySettings } from "./fixtures/scriptedProviderRetry.js";
import { inputForRequest, maximumRequests, isClosedCommandScenario } from "./fixtures/scriptedProviderControl.js";
import { isFinalOnlyPresentationScenario } from "./fixtures/scripted-model-provider.js";
import { assertGithubBootstrap, assertGithubContext, assertGithubDescriptor, assertGithubUser, registerGithubReference, githubDescriptor, githubPrompt, githubReference, githubReferencePlan } from "./fixtures/scriptedProviderGithubReference.js";

// ROOTLESS component validator inputs only; not a loaded SDK, session or event producer.
const canonical = 'Please implement this.\n\n~~~json pi-web-attachments-v2\n{"version":2,"attachments":[{"type":"reference","id":"github:ashwin-pc/pi-web:issue:123","label":"GitHub issue #123","title":"Fix the mobile composer","reference":{"provider":"github","repository":"ashwin-pc/pi-web","resource":"issue","number":123,"url":"https://github.com/ashwin-pc/pi-web/issues/123"}}]}\n~~~';
const user = { role: "user" as const, content: [{ type: "text" as const, text: canonical }], timestamp: 1 };
describe("GitHub reference finite public contracts ROOTLESS", () => {
  it("extends the explicit startup selection without changing standard or retry settings", () => {
    expect(sdkRetrySettings("githubReference")).toEqual({ enabled: false, maxRetries: 0, provider: { maxRetries: 0 } });
    expect(sdkRetrySettings("standard")).toEqual({ enabled: false, maxRetries: 0, provider: { maxRetries: 0 } });
    expect(sdkRetrySettings("retryErrors")).toEqual({ enabled: true, maxRetries: 3, baseDelayMs: 1500, maxAgentDelayMs: 1500, provider: { maxRetries: 0 } });
    expect(() => assertGithubBootstrap({ version: 1, nonce: "owned", preset: "githubReference" }, "owned")).not.toThrow();
    for (const value of [{ version: 1, nonce: "foreign", preset: "githubReference" }, { version: 1, nonce: "owned", preset: "standard" }, { version: 1, nonce: "owned", preset: "githubReference", extra: true }]) expect(() => assertGithubBootstrap(value, "owned")).toThrow();
  });
  it("requires exactly the real registration descriptor and refuses a missing public bridge", () => {
    expect(() => assertGithubDescriptor([{ label: "GitHub", title: "GitHub issues", kind: "rendered", slot: "git-tab", key: "github", version: 1 }])).not.toThrow();
    for (const value of [[], [githubDescriptor, githubDescriptor], [{ ...githubDescriptor, key: "foreign" }], [{ ...githubDescriptor, slot: "panel" }], [{ ...githubDescriptor, extra: true }]]) expect(() => assertGithubDescriptor(value)).toThrow();
    for (const ui of [undefined, {}, { web: {} }, { web: { contribute: true } }]) expect(() => registerGithubReference(ui)).toThrow();
  });
  it("requires one actual original user with canonical fenced attachment bytes", () => {
    expect(githubReferencePlan.input).toBe(canonical); expect(inputForRequest("githubReference", 1)).toBe(canonical);
    expect(maximumRequests("githubReference")).toBe(1); expect(isClosedCommandScenario("githubReference")).toBe(true); expect(isFinalOnlyPresentationScenario("githubReference")).toBe(true);
    expect(() => assertGithubContext([user] as TranscriptContext["messages"], 1, 0)).not.toThrow();
    for (const turns of [[], [user, user], [{ ...user, content: githubPrompt }], [{ ...user, content: canonical.replace("issue:123", "issue:124") }], [{ role: "assistant", content: [] }]]) expect(() => assertGithubContext(turns as unknown as TranscriptContext["messages"], 1, 0)).toThrow();
    for (const request of [0, 2, NaN]) { expect(() => inputForRequest("githubReference", request)).toThrow(); expect(() => assertGithubContext([user] as TranscriptContext["messages"], request, 0)).toThrow(); }
    expect(() => assertGithubContext([user] as TranscriptContext["messages"], 1, undefined)).toThrow();
  });
  it("joins persisted raw user bytes to the exact projected reference rather than an external execution claim", () => {
    const row = { role: "user", text: githubPrompt, attachments: [githubReference], raw: user };
    expect(() => assertGithubUser(row)).not.toThrow();
    for (const patch of [{ text: "foreign" }, { attachments: [] }, { attachments: [{ ...githubReference, reference: { ...githubReference.reference, number: 124 } }] }, { raw: { ...user, content: [{ type: "text", text: githubPrompt }] } }]) expect(() => assertGithubUser({ ...row, ...patch })).toThrow();
  });
});
