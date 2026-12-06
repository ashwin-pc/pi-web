import type { ScriptedControlQueryView } from "./scriptedProviderControl.js";
import { githubReferenceBootstrap } from "./scriptedProviderGithubReference.js";
import { createHash } from "node:crypto";
import type { ToolCall } from "@earendil-works/pi-ai";
import { constants, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { websiteStoryPlan as plan } from "./scriptedProviderWebsiteStory.js";
import { assertImageArtifactIdentity, assertImageArtifactSystem, type ImageArtifactIdentity } from "./scriptedProviderImageArtifact.js";
import { assertSessionDefaultsStartup, type SessionDefaultsStartup } from "./scriptedProviderSessionDefaults.js";
import { assertBuiltinReadTools } from "./scriptedProviderMarkdown.js";

export function websiteStoryBootstrap(control: ScriptedControlQueryView): boolean {
  control.assertRoot(); if (!existsSync(join(control.root, "website-bootstrap.json"))) return false;
  assertWebsiteBootstrap(control.read("website-bootstrap.json"), control.nonce);
  if (githubReferenceBootstrap(control) || control.recommendedAddonsBootstrap()) throw new Error("Website conflicting finite startup presets"); return true;
}
export function websiteStoryStartups(control: ScriptedControlQueryView): readonly SessionDefaultsStartup[] {
  if (!websiteStoryBootstrap(control)) throw new Error("Website startup preset missing");
  const rows: SessionDefaultsStartup[] = [];
  for (let index = 0; index < 2; index++) {
    const key = `website-startup-${index}.json`; control.assertRoot(); if (!existsSync(join(control.root, key))) continue;
    const row = control.read(key); assertSessionDefaultsStartup(row, control.nonce);
    if (rows.length !== index || JSON.stringify(row) !== JSON.stringify(control.read(`${row.sessionId}.sdk-start.json`))) throw new Error("Website actual startup receipt disagreement"); rows.push(row);
  }
  if (rows.length) { const loaded = control.loaded(rows[0]!.sessionId); assertWebsiteStartups(rows, control.nonce, join(dirname(control.root), "workspace"), join(dirname(control.root), "agent/sessions"), { provider: loaded.provider, model: loaded.model, api: loaded.api, extensionPath: loaded.extensionPath }); }
  return Object.freeze(rows);
}
export function websiteOutput(control: ScriptedControlQueryView, sessionId: string): WebsiteOwnership {
  const value = control.read("website-output.json");
  if (!object(value) || value.version !== 1 || value.nonce !== control.nonce || value.sessionId !== sessionId || websiteStoryStartups(control)[0]?.sessionId !== sessionId
    || !object(value.ownership) || !Array.isArray(value.ownership.directories) || !object(value.ownership.read) || !object(value.ownership.write)) throw new Error("Website native output receipt refused");
  return value.ownership as unknown as WebsiteOwnership;
}
export interface WebsiteBootstrap { readonly version: 1; readonly nonce: string; readonly preset: "websiteStory" }
export interface WebsiteFileIdentity extends ImageArtifactIdentity { readonly mode: number }
export interface WebsiteOwnership { readonly directories: readonly ImageArtifactIdentity[]; readonly read: WebsiteFileIdentity; readonly write?: WebsiteFileIdentity }
export interface WebsiteOutputReceipt { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly ownership: WebsiteOwnership }
export const websiteNames = Object.freeze({ current: "Launch brief from customer research", older: "Customer evidence library" });
export function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
export function assertWebsiteBootstrap(value: unknown, nonce: string): void {
  if (!object(value) || Object.keys(value).sort().join(",") !== "nonce,preset,version" || value.version !== 1 || value.nonce !== nonce || value.preset !== "websiteStory") throw new Error("Website startup authority refused");
}
export function assertWebsiteStartups(rows: readonly SessionDefaultsStartup[], nonce: string, cwd: string, sessionRoot: string, identity: { provider: string; model: string; api: string; extensionPath: string }): void {
  if (!rows.length || rows.length > 2) throw new Error("Website actual two-role startup bound");
  for (const [index, row] of rows.entries()) {
    assertSessionDefaultsStartup(row, nonce);
    if (row.cwd !== cwd || !row.sessionFile?.startsWith(`${sessionRoot}/`) || row.sessionFile.includes("/../") || row.observedName !== null
      || row.reason !== (index ? "new" : "startup") || row.previousSessionFile !== (index ? rows[0]!.sessionFile : null)
      || row.provider !== identity.provider || row.model !== identity.model || row.api !== identity.api || row.extensionPath !== identity.extensionPath) throw new Error("Website actual startup lineage/source refused");
  }
  if (new Set(rows.map(row => row.sessionId)).size !== rows.length || new Set(rows.map(row => row.sessionFile)).size !== rows.length) throw new Error("Website roles must have unique actual SDK identities");
}
export function assertWebsiteTools(active: readonly string[], infos: readonly unknown[]): void {
  if (active.length !== 2 || !active.includes("read") || !active.includes("write")) throw new Error("Website builtin loadout refused");
  assertBuiltinReadTools(["read"], infos);
  const writes = infos.filter(value => object(value) && value.name === "write"); const info = writes[0];
  if (writes.length !== 1 || !object(info) || !object(info.sourceInfo) || info.sourceInfo.source !== "builtin" || info.sourceInfo.path !== "<builtin:write>"
    || !object(info.parameters) || info.parameters.type !== "object" || !object(info.parameters.properties)
    || Object.keys(info.parameters.properties).sort().join(",") !== "content,path"
    || !object(info.parameters.properties.path) || info.parameters.properties.path.type !== "string"
    || !object(info.parameters.properties.content) || info.parameters.properties.content.type !== "string"
    || JSON.stringify(info.parameters.required) !== JSON.stringify(["path", "content"])) throw new Error("Website builtin write provenance/schema refused");
}
export function websiteCalls(sessionId: string): readonly ToolCall[] {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)) throw new Error("Website actual session ID refused");
  return [{ type: "toolCall" as const, id: `website-read-${sessionId}`, name: "read", arguments: { path: plan.readPath } },
    { type: "toolCall" as const, id: `website-write-${sessionId}`, name: "write", arguments: { path: plan.writePath, content: plan.writeText } }];
}
export function assertWebsiteCall(sessionId: string, name: string, id: string, args: unknown): 1 | 2 {
  const index = name === "read" ? 0 : name === "write" ? 1 : -1; const call = websiteCalls(sessionId)[index];
  if (!call || id !== call.id || !object(args) || Object.keys(args).sort().join(",") !== Object.keys(call.arguments).sort().join(",")
    || Object.entries(call.arguments).some(([key, value]) => args[key] !== value)) throw new Error("Website exact native tool call refused");
  return index === 0 ? 1 : 2;
}
export function websiteToolMarker(ordinal: 1 | 2, phase: "start" | "admitted" | "end") {
  const names = ordinal === 1 ? { start: "website-read-start", admitted: "website-read-admitted", end: "website-read-end" } as const
    : ordinal === 2 ? { start: "website-write-start", admitted: "website-write-admitted", end: "website-write-end" } as const : undefined;
  if (!names || !Object.hasOwn(names, phase)) throw new Error("Website finite tool marker refused"); return names[phase];
}
export function websiteResult(name: string): string {
  if (name === "read") return plan.readText; if (name === "write") return `Successfully wrote to ${plan.writePath}`; throw new Error("Website unknown tool result");
}
export function assertWebsiteResult(sessionId: string, name: string, id: string, content: unknown, isError: unknown): void {
  const call = websiteCalls(sessionId).find(value => value.name === name);
  if (!call || call.id !== id || isError !== false || JSON.stringify(content) !== JSON.stringify([{ type: "text", text: websiteResult(name) }])) throw new Error("Website actual builtin result refused");
}
type Identity = { provider: string; model: string; api: string };
export function assertWebsiteAssistant(value: unknown, sessionId: string, request: number, identity: Identity): void {
  const content = request === 1 ? [{ type: "text", text: plan.intro }, ...websiteCalls(sessionId)] : [{ type: "text", text: plan.final }];
  if ((request !== 1 && request !== 2) || !object(value) || value.role !== "assistant" || value.provider !== identity.provider || value.model !== identity.model || value.api !== identity.api
    || value.stopReason !== (request === 1 ? "toolUse" : "stop") || value.errorMessage !== undefined || JSON.stringify(value.content) !== JSON.stringify(content)) throw new Error("Website actual assistant source/parts refused");
}
export function assertWebsiteContext(messages: readonly unknown[], sessionId: string, request: number, identity: Identity): void {
  if (messages.some(value => !object(value))) throw new Error("Website context record refused");
  const rows = messages as Record<string, unknown>[];
  rows.filter(row => row.role === "system").forEach(assertImageArtifactSystem);
  const turns = rows.filter(row => row.role !== "system"); const user = turns[0];
  if ((request !== 1 && request !== 2) || turns.length !== (request === 1 ? 1 : 4) || user?.role !== "user"
    || JSON.stringify(typeof user.content === "string" ? [{ type: "text", text: user.content }] : user.content) !== JSON.stringify([{ type: "text", text: plan.input }])) throw new Error("Website unseeded single user context refused");
  if (request === 1) return;
  assertWebsiteAssistant(turns[1], sessionId, 1, identity);
  for (const [index, name] of ["read", "write"].entries()) {
    const row = turns[index + 2];
    if (row?.role !== "toolResult" || row.toolName !== name || typeof row.toolCallId !== "string") throw new Error("Website SDK continuation missing real tool result");
    assertWebsiteResult(sessionId, name, row.toolCallId, row.content, row.isError);
  }
}
export function assertWebsiteHistory(messages: readonly Record<string, unknown>[], sessionId: string, older: boolean, identity: Identity): void {
  const ids = new Set<unknown>();
  for (const row of messages) {
    if (typeof row.entryId !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(row.entryId) || ids.has(row.entryId)) throw new Error("Website real history entry identity refused"); ids.add(row.entryId);
    if (row.role === "system") assertImageArtifactSystem(row.raw);
  }
  const turns = messages.filter(row => row.role !== "system");
  if (older) { if (turns.length) throw new Error("Website older role gained conversation"); return; }
  if (turns.length !== 5) throw new Error("Website native five-message conversation refused");
  assertWebsiteContext(messages.slice(0, messages.indexOf(turns[4]!)).map(row => row.raw), sessionId, 2, identity);
  assertWebsiteAssistant(turns[4]!.raw, sessionId, 2, identity);
}
export function assertWebsiteTree(sessionId: string, messages: readonly Record<string, unknown>[], tree: unknown): void {
  if (!object(tree) || tree.sessionId !== sessionId || !Array.isArray(tree.nodes) || tree.nodes.length > 64) throw new Error("Website native tree refused");
  const nodes = tree.nodes;
  if (nodes.some(node => !object(node) || typeof node.id !== "string" || !["message", "session_info", "model_change", "thinking_level_change"].includes(String(node.type)))
    || new Set(nodes.map(node => node.id)).size !== nodes.length || nodes.filter(node => node.type === "message").length !== messages.length) throw new Error("Website tree hidden conversation refused");
  for (const row of messages) if (!nodes.some(node => node.id === row.entryId && node.parentId === row.parentEntryId && node.role === row.role && node.type === "message" && node.isOnActivePath === true)) throw new Error("Website native persisted parent/entry join refused");
  if (!nodes.some(node => node.id === tree.leafId && node.isCurrentLeaf === true && node.isOnActivePath === true) || nodes.filter(node => node.isCurrentLeaf === true).length !== 1
    || messages.some(row => row.role === "assistant") && tree.leafId !== messages.at(-1)?.entryId) throw new Error("Website native leaf refused");
}
function directories(workspace: string, uid: number): ImageArtifactIdentity[] {
  const rows: ImageArtifactIdentity[] = [];
  for (const path of [workspace, join(workspace, "research"), join(workspace, "deliverables")]) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path || stat.uid !== uid || (stat.mode & 0o777) !== 0o700 || rows.length && stat.dev !== rows[0]!.dev) throw new Error("Website owned directory refused");
    rows.push({ dev: stat.dev, ino: stat.ino, uid, size: 0, sha256: "directory" });
  }
  return rows;
}
export function assertWebsiteFileMode(mode: number, output: boolean): void {
  // Native fsWriteFile uses the inherited umask. Never chmod/preseed/override the SDK output.
  if (!Number.isSafeInteger(mode) || mode < 0 || (output ? ![0o600, 0o644].includes(mode & 0o7777) : (mode & 0o777) !== 0o600)) throw new Error("Website secure file permissions refused");
}
function file(path: string, text: string, uid: number, dev: number, output: boolean): WebsiteFileIdentity {
  const before = lstatSync(path); const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd); const expected = Buffer.from(text); assertWebsiteFileMode(opened.mode, output);
    if (!opened.isFile() || before.isSymbolicLink() || realpathSync(path) !== path || opened.uid !== uid || opened.dev !== dev || opened.nlink !== 1 || opened.ino !== before.ino || opened.dev !== before.dev
      || opened.size !== expected.length) throw new Error("Website owned native file refused");
    const bytes = Buffer.alloc(expected.length); let offset = 0;
    while (offset < bytes.length) { const count = readSync(fd, bytes, offset, bytes.length - offset, offset); if (!count) throw new Error("Website truncated file"); offset += count; }
    const after = fstatSync(fd); const named = lstatSync(path);
    if (!bytes.equals(expected) || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || after.mode !== opened.mode || after.uid !== uid || after.nlink !== 1
      || named.isSymbolicLink() || named.ino !== opened.ino || named.dev !== opened.dev || named.size !== opened.size || named.mode !== opened.mode || named.uid !== uid || named.nlink !== 1) throw new Error("Website file changed during FD read");
    return { dev, ino: opened.ino, uid, size: opened.size, sha256: createHash("sha256").update(bytes).digest("hex"), mode: opened.mode };
  } finally { closeSync(fd); }
}
export function inspectWebsiteFiles(workspace: string, uid: number, output: boolean, expected?: WebsiteOwnership): WebsiteOwnership {
  const parents = directories(workspace, uid);
  if (readdirSync(join(workspace, "research")).join(",") !== "interview-notes.md" || readdirSync(join(workspace, "deliverables")).join(",") !== (output ? "spring-launch-brief.html" : "")) throw new Error("Website closed owned file set refused");
  const read = file(join(workspace, plan.readPath), plan.readText, uid, parents[0]!.dev, false);
  const write = output ? file(join(workspace, plan.writePath), plan.writeText, uid, parents[0]!.dev, true) : undefined;
  directories(workspace, uid).forEach((row, index) => assertImageArtifactIdentity(row, parents[index]!));
  if (expected) {
    if (expected.directories.length !== parents.length) throw new Error("Website directory ownership count refused");
    parents.forEach((row, index) => assertImageArtifactIdentity(row, expected.directories[index]!)); assertImageArtifactIdentity(read, expected.read);
    if (read.mode !== expected.read.mode) throw new Error("Website input permissions changed");
    if (expected.write) { if (!write || write.mode !== expected.write.mode) throw new Error("Website native output disappeared/permissions changed"); assertImageArtifactIdentity(write, expected.write); }
  }
  return Object.freeze({ directories: Object.freeze(parents), read, ...(write ? { write } : {}) });
}
export function prepareWebsiteFiles(workspace: string, uid: number): WebsiteOwnership {
  const root = lstatSync(workspace);
  if (!root.isDirectory() || root.isSymbolicLink() || realpathSync(workspace) !== workspace || root.uid !== uid || (root.mode & 0o777) !== 0o700) throw new Error("Website workspace refused");
  mkdirSync(join(workspace, "research"), { mode: 0o700 }); mkdirSync(join(workspace, "deliverables"), { mode: 0o700 });
  writeFileSync(join(workspace, plan.readPath), plan.readText, { flag: "wx", mode: 0o600 });
  return inspectWebsiteFiles(workspace, uid, false); // No output file: only the genuine SDK write may create it.
}
