import type { ScriptedControlQueryView } from "./scriptedProviderControl.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import type { PiWebUi } from "../../src/extensions.js";
import { serializeAttachmentMarkup } from "../../server/shared/attachments.js";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";

export function githubReferenceBootstrap(control: ScriptedControlQueryView): boolean {
  control.assertRoot(); if (!existsSync(join(control.root, "github-reference-bootstrap.json"))) return false;
  assertGithubBootstrap(control.read("github-reference-bootstrap.json"), control.nonce); return true;
}
export const githubReference = Object.freeze({ type: "reference" as const, id: "github:ashwin-pc/pi-web:issue:123", label: "GitHub issue #123", title: "Fix the mobile composer", reference: { provider: "github" as const, repository: "ashwin-pc/pi-web", resource: "issue" as const, number: 123, url: "https://github.com/ashwin-pc/pi-web/issues/123" } });
export const githubPrompt = "Please implement this.";
export const githubReferencePlan = Object.freeze({ input: serializeAttachmentMarkup(githubPrompt, [githubReference]), final: "Reference received." });
export const githubDescriptor = Object.freeze({ version: 1, key: "github", slot: "git-tab", kind: "rendered", title: "GitHub issues", label: "GitHub" });
export interface GithubBootstrap { readonly version: 1; readonly nonce: string; readonly preset: "githubReference" }
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
export function assertGithubBootstrap(value: unknown, nonce: string): asserts value is GithubBootstrap {
  if (!object(value) || Object.keys(value).sort().join(",") !== "nonce,preset,version" || value.version !== 1 || value.nonce !== nonce || value.preset !== "githubReference") throw new Error("Finite GitHub startup selection refused");
}
/** Public pi-web bridge only; no SDK private field or fallback renderer. */
export function registerGithubReference(ui: unknown): void {
  if (!object(ui) || !object(ui.web) || typeof ui.web.contribute !== "function") throw new Error("Public pi-web contribution API unavailable");
  const web = ui.web as unknown as Pick<PiWebUi, "contribute">;
  web.contribute("github", { slot: "git-tab", kind: "rendered", title: "GitHub issues", label: "GitHub", render: () => ({ html: "<p>Reference fixture</p>" }) });
}
export function assertGithubDescriptor(value: unknown): void {
  if (!Array.isArray(value) || value.length !== 1 || !object(value[0])) throw new Error("Actual GitHub contribution descriptor refused");
  const descriptor = value[0];
  if (Object.keys(descriptor).length !== Object.keys(githubDescriptor).length || Object.entries(githubDescriptor).some(([key, expected]) => descriptor[key] !== expected)) throw new Error("Actual GitHub contribution descriptor refused");
}
export function assertGithubContext(messages: TranscriptContext["messages"], request: number, providerRetries: unknown): void {
  messages.filter(item => item.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter(item => item.role !== "system");
  if (request !== 1 || providerRetries !== 0 || turns.length !== 1 || turns[0]?.role !== "user") throw new Error("GitHub sole actual user/callback refused");
  const content = turns[0].content;
  if (typeof content === "string" ? content !== githubReferencePlan.input : JSON.stringify(content) !== JSON.stringify([{ type: "text", text: githubReferencePlan.input }])) throw new Error("Canonical SDK reference input refused");
}
export function assertGithubUser(value: unknown): void {
  if (!object(value) || value.role !== "user" || value.text !== githubPrompt || JSON.stringify(value.attachments) !== JSON.stringify([githubReference]) || !object(value.raw)
    || value.raw.role !== "user" || JSON.stringify(value.raw.content) !== JSON.stringify([{ type: "text", text: githubReferencePlan.input }])) throw new Error("Persisted/projected GitHub reference refused");
}
