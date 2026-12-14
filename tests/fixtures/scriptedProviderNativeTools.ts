import type { ScriptedControlQueryView } from "./scriptedProviderControl.js";
import { constants, existsSync, openSync, closeSync, fstatSync, lstatSync, readSync, realpathSync, mkdirSync, writeFileSync, type Stats } from "node:fs";
import { dirname, join } from "node:path";
import type { TranscriptContext, TextContent, ToolCall } from "@earendil-works/pi-ai";
import { assertBuiltinReadTools } from "./scriptedProviderMarkdown.js";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
import { defaultsId, assertSessionDefaultsStartup, type SessionDefaultsStartup } from "./scriptedProviderSessionDefaults.js";
function nativeQuerySessionId(value: string): string {
  try { return defaultsId(value); } catch { throw new Error("Invalid actual session ID"); }
}
export function nativeToolNewRegistry(control: ScriptedControlQueryView): { plan: NativeNewPlan; root: SessionDefaultsStartup; created?: SessionDefaultsStartup } | undefined {
  control.assertRoot(); if (!existsSync(join(control.root, "native-new-plan.json"))) return undefined;
  const raw = control.read("native-new-plan.json");
  if (!object(raw) || raw.version !== 1 || raw.nonce !== control.nonce || !isNativeToolScenario(raw.scenario) || typeof raw.rootId !== "string" || typeof raw.cwd !== "string" || raw.cwd !== join(dirname(control.root), "workspace") || raw.sessionRoot !== join(dirname(control.root), "agent/sessions")) throw new Error("Native New plan identity refused");
  const plan = raw as unknown as NativeNewPlan; const root = control.read(`${nativeQuerySessionId(plan.rootId)}.sdk-start.json`); assertSessionDefaultsStartup(root, control.nonce);
  control.assertRoot(); const created = existsSync(join(control.root, "native-new-created.json")) ? control.read("native-new-created.json") : undefined;
  if (created !== undefined) assertSessionDefaultsStartup(created, control.nonce);
  assertNativeNew(plan, root, created as SessionDefaultsStartup | undefined); return { plan, root, ...(created ? { created: created as SessionDefaultsStartup } : {}) };
}
export function nativeToolEnd(control: ScriptedControlQueryView, sessionId: string, ordinal: 1 | 2): NativeToolEndReceipt {
  const value = control.read(`${nativeQuerySessionId(sessionId)}.native-tool-${ordinal}.json`);
  if (!object(value) || value.version !== 1 || value.nonce !== control.nonce || value.sessionId !== sessionId || value.ordinal !== ordinal || !object(value.call)) throw new Error("Native tool receipt refused"); return value as unknown as NativeToolEndReceipt;
}
export const nativeToolPaths = Object.freeze({ read: "src/native/read.txt", edit: "src/native/example.ts", showcase: "src/native/style.css" });
export const nativeReadText = "file contents here";
export const nativeEditBefore = "const answer = 41;\nconsole.log(answer);";
export const nativeEditAfter = "const answer = 42;\nconsole.info(answer);";
export const nativeCssBefore = ".sessionList { overflow-y: auto; }\n\n.sessionItem {\n  min-height: 40px;\n}";
export const nativeCssAfter = ".sessionList { overflow-y: auto; }\n\n.sessionItem {\n  height: auto;\n  min-height: 0;\n}\n\n@media (max-width: 700px) {\n  .sessionDrawer { width: 100vw; }\n}";
const intro = "## Mobile-first coding UI\n\nI reviewed the session drawer, checked the CSS, and tightened the responsive layout.\n\n```ts\nawait runVisualRegression({ projects: [\"mobile\", \"desktop\"] });\n```";
const middle = "The global button height was constraining session rows, so I patched the drawer-specific styles.";
const imageFinal = "Visual snapshots now cover the polished desktop and mobile states.\n\n![pi-web workflow](/api/artifacts/e2e-test.jpg)";
export const nativeToolPlans = Object.freeze({
  nativeTool: Object.freeze({ kind: "tool", input: "use tool", final: "Done reading.", requests: 2 }),
  nativePending: Object.freeze({ kind: "pending", input: "pending tool refresh", final: "Done reading.", requests: 2 }),
  nativeTreeEdit: Object.freeze({ kind: "treeEdit", input: "edit diff", final: "Done editing.", requests: 2 }),
  nativeEdit: Object.freeze({ kind: "edit", input: "edit diff", final: "Done editing.", requests: 2 }),
  nativeFlat: Object.freeze({ kind: "flat", input: "flat edit", final: "Done editing.", requests: 2 }),
  nativeApiShowcase: Object.freeze({ kind: "apiShowcase", input: "showcase", final: imageFinal, requests: 2 }),
  nativeActivity: Object.freeze({ kind: "activity", input: "progress demo", final: "Done reading.", requests: 2 }),
  nativeVisualTool: Object.freeze({ kind: "visualTool", input: "Inspect the research brief with the read tool.", final: "Done reading.", requests: 4 }),
  nativeHero: Object.freeze({ kind: "hero", input: "showcase", final: imageFinal, requests: 3 }),
  nativeDiffReview: Object.freeze({ kind: "diffReview", input: "edit diff", final: "Done editing.", requests: 2 }),
});
export type NativeToolScenario = keyof typeof nativeToolPlans;
export type NativeToolKind = typeof nativeToolPlans[NativeToolScenario]["kind"];
export function isNativeToolScenario(value: unknown): value is NativeToolScenario { return typeof value === "string" && Object.hasOwn(nativeToolPlans, value); }
export function nativeToolScenario(kind: NativeToolKind): NativeToolScenario {
  const key = (Object.keys(nativeToolPlans) as NativeToolScenario[]).find(key => nativeToolPlans[key].kind === kind);
  if (!key) throw new Error("Unknown finite native tool kind"); return key;
}
export function nativeToolPath(kind: NativeToolKind): string { nativeToolScenario(kind); return kind === "hero" || kind === "apiShowcase" ? nativeToolPaths.showcase : ["treeEdit", "edit", "flat", "diffReview"].includes(kind) ? nativeToolPaths.edit : nativeToolPaths.read; }
export function nativeToolNeedsNew(kind: NativeToolKind): boolean { return kind === "hero" || kind === "diffReview" || kind === "visualTool"; }
export function nativeToolNewName(kind: NativeToolKind): string { return kind === "visualTool" ? "Launch research workspace" : kind === "hero" ? "showcase" : kind === "diffReview" ? "edit diff" : "Current mock session"; }
export function nativeToolInput(kind: NativeToolKind, sequence = 1): string {
  if (sequence !== 1 && !(kind === "visualTool" && sequence === 2)) throw new Error("Native input cardinality refused");
  return sequence === 2 ? "Show progress while checking the final evidence file." : nativeToolPlans[nativeToolScenario(kind)].input;
}
export function nativeToolRequest(scenario: NativeToolScenario, request: number): number {
  if (!Number.isSafeInteger(request) || request < 1 || request > nativeToolPlans[scenario].requests) throw new Error("Native callback bound refused"); return request;
}
export interface NativeCall { readonly ordinal: 1 | 2; readonly modelRequest: number; readonly name: "read" | "edit"; readonly id: string; readonly args: ToolCall["arguments"] }
export function nativeToolCalls(kind: NativeToolKind, request: number, sessionId: string): readonly NativeCall[] {
  nativeToolRequest(nativeToolScenario(kind), request);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)) throw new Error("Native actual session ID refused");
  const path = nativeToolPath(kind);
  const read = (ordinal: 1 | 2): NativeCall => ({ ordinal, modelRequest: request, name: "read", id: kind === "apiShowcase" ? "call-showcase-read" : `native-read-${sessionId}-${ordinal}`, args: { path } });
  const edit = (ordinal: 1 | 2): NativeCall => {
    const oldText = kind === "hero" || kind === "apiShowcase" ? ".sessionItem {\n  min-height: 40px;\n}" : nativeEditBefore;
    const newText = kind === "hero" || kind === "apiShowcase" ? nativeCssAfter.slice(nativeCssAfter.indexOf(".sessionItem")) : nativeEditAfter;
    return { ordinal, modelRequest: request, name: "edit", id: kind === "apiShowcase" ? "call-showcase-edit" : `native-edit-${sessionId}-${ordinal}`, args: kind === "flat" ? { path, oldText, newText } : { path, edits: [{ oldText, newText }] } };
  };
  if (kind === "apiShowcase") return request === 1 ? [read(1), edit(2)] : [];
  if (kind === "hero") return request === 1 ? [read(1)] : request === 2 ? [edit(2)] : [];
  if (kind === "visualTool") return request === 1 ? [read(1)] : request === 3 ? [read(2)] : [];
  return request === 1 ? [["treeEdit", "edit", "flat", "diffReview"].includes(kind) ? edit(1) : read(1)] : [];
}
export function nativeToolContent(kind: NativeToolKind, request: number, id: string): readonly (TextContent | ToolCall)[] {
  const calls = nativeToolCalls(kind, request, id); const text = (value: string): TextContent => ({ type: "text", text: value }); const tool = (call: NativeCall): ToolCall => ({ type: "toolCall", id: call.id, name: call.name, arguments: call.args });
  if (kind === "apiShowcase" && request === 1) return [text(intro), tool(calls[0]!), text(middle), tool(calls[1]!)];
  if (kind === "hero") return request === 1 ? [text(intro), tool(calls[0]!)] : request === 2 ? [text(middle), tool(calls[0]!)] : [text(imageFinal)];
  if (calls.length) return calls[0]!.name === "read" ? [text("Let me check that for you. "), tool(calls[0]!)] : [tool(calls[0]!)];
  return [text(nativeToolPlans[nativeToolScenario(kind)].final)];
}
export function nativeToolNames(kind: NativeToolKind): readonly string[] { return kind === "hero" || kind === "apiShowcase" ? ["read", "edit"] : ["treeEdit", "edit", "flat", "diffReview"].includes(kind) ? ["edit"] : ["read"]; }
export function assertNativeToolLoadout(kind: NativeToolKind, active: readonly string[], infos: readonly unknown[]): void {
  if (JSON.stringify([...active].sort()) !== JSON.stringify([...nativeToolNames(kind)].sort())) throw new Error("Native active builtin set refused");
  if (active.includes("read")) assertBuiltinReadTools(["read"], infos);
  if (active.includes("edit")) {
    const edits = infos.filter(value => object(value) && value.name === "edit"); const info = edits[0];
    if (edits.length !== 1 || !object(info) || !object(info.sourceInfo) || info.sourceInfo.source !== "builtin" || info.sourceInfo.path !== "<builtin:edit>" || !object(info.parameters) || info.parameters.type !== "object" || !object(info.parameters.properties)
      || Object.keys(info.parameters.properties).sort().join(",") !== "edits,path" || !object(info.parameters.properties.path) || info.parameters.properties.path.type !== "string" || !object(info.parameters.properties.edits) || info.parameters.properties.edits.type !== "array"
      || !object(info.parameters.properties.edits.items) || !object(info.parameters.properties.edits.items.properties) || !object(info.parameters.properties.edits.items.properties.oldText) || info.parameters.properties.edits.items.properties.oldText.type !== "string" || !object(info.parameters.properties.edits.items.properties.newText) || info.parameters.properties.edits.items.properties.newText.type !== "string"
      || JSON.stringify(info.parameters.properties.edits.items.required) !== JSON.stringify(["oldText", "newText"]) || JSON.stringify(info.parameters.required) !== JSON.stringify(["path", "edits"])) throw new Error("Stock native edit source/schema refused");
  }
}
export function assertNativeToolCall(kind: NativeToolKind, sessionId: string, name: string, id: string, args: unknown): NativeCall {
  const calls = Array.from({ length: nativeToolPlans[nativeToolScenario(kind)].requests }, (_, index) => nativeToolCalls(kind, index + 1, sessionId)).flat();
  const call = calls.find(call => call.name === name && call.id === id); if (!call) throw new Error("Unknown native actual tool call");
  const prepared = kind === "flat" ? { path: call.args.path, edits: [{ oldText: call.args.oldText, newText: call.args.newText }] } : call.args;
  if (JSON.stringify(args) !== JSON.stringify(call.args) && JSON.stringify(args) !== JSON.stringify(prepared)) throw new Error("Native exact raw/prepared args refused"); return call;
}
/** One 80ms phase per paced callback: before final text, or after tool-call introductory text. */
export function nativeToolPacing(kind: NativeToolKind, hasCalls: boolean): { readonly beforeContent: 0 | 80; readonly afterText: 0 | 80 } {
  const paced = !["hero", "apiShowcase", "edit", "flat", "treeEdit", "diffReview"].includes(kind);
  return { beforeContent: paced && !hasCalls ? 80 : 0, afterText: paced && hasCalls ? 80 : 0 };
}
export function nativeToolDelay(kind: NativeToolKind, call: NativeCall): number { return kind === "apiShowcase" || kind === "hero" ? 0 : call.name === "edit" ? 80 : kind === "activity" || kind === "visualTool" && call.ordinal === 2 ? 15_000 : kind === "pending" ? 3000 : 150; }
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
export function assertNativeToolResult(kind: NativeToolKind, call: NativeCall, value: unknown): void {
  if (!object(value) || !Array.isArray(value.content) || value.content.length !== 1 || !object(value.content[0]) || value.content[0].type !== "text") throw new Error("Actual native result shape refused");
  const text = value.content[0].text;
  if (call.name === "read") {
    // API-only observed native read states; empty is preserved verbatim, not proof of pre/post CSS.
    // Final edited bytes/FD ownership are proved independently after native completion.
    const allowed = kind === "hero" ? [nativeCssBefore] : kind === "apiShowcase" ? [nativeCssBefore, nativeCssAfter, ""] : [nativeReadText];
    if (!allowed.includes(text as string)) throw new Error("Actual native read bytes refused");
  } else if (text !== `Successfully replaced 1 block(s) in ${nativeToolPath(kind)}.` || !object(value.details) || typeof value.details.diff !== "string" || !value.details.diff || !Number.isSafeInteger(value.details.firstChangedLine) || Number(value.details.firstChangedLine) < 1) throw new Error("Actual generated native edit result refused");
}
export function assertNativeToolContext(messages: TranscriptContext["messages"], kind: NativeToolKind, request: number, id: string, identity: { provider: string; model: string; api: string }): void {
  nativeToolRequest(nativeToolScenario(kind), request); messages.filter(row => row.role === "system").forEach(assertImageArtifactSystem);
  const rows = messages.filter(row => row.role !== "system"); let cursor = 0;
  const user = (sequence: number) => { const row = rows[cursor++]; const input = nativeToolInput(kind, sequence); if (row?.role !== "user" || (typeof row.content === "string" ? row.content !== input : JSON.stringify(row.content) !== JSON.stringify([{ type: "text", text: input }]))) throw new Error("Native exact real user refused"); };
  for (let prior = 1; prior < request; prior++) {
    if (prior === 1 || kind === "visualTool" && prior === 3) user(prior === 1 ? 1 : 2);
    const assistant = rows[cursor++]; const calls = nativeToolCalls(kind, prior, id);
    if (assistant?.role !== "assistant" || assistant.provider !== identity.provider || assistant.model !== identity.model || assistant.api !== identity.api || assistant.stopReason !== (calls.length ? "toolUse" : "stop") || JSON.stringify(assistant.content) !== JSON.stringify(nativeToolContent(kind, prior, id))) throw new Error("Native prior assistant/context refused");
    for (const call of calls) { const result = rows[cursor++]; if (result?.role !== "toolResult" || result.toolCallId !== call.id || result.toolName !== call.name || result.isError !== false) throw new Error("Native real tool result linkage refused"); assertNativeToolResult(kind, call, result); }
  }
  if (request === 1 || kind === "visualTool" && request === 3) user(request === 1 ? 1 : 2);
  if (cursor !== rows.length) throw new Error("Native context unexpected history/user/tool cardinality");
}
export interface NativeToolEndReceipt { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly ordinal: 1 | 2; readonly call: NativeCall; readonly result: unknown }
export interface NativeNewPlan { readonly version: 1; readonly nonce: string; readonly scenario: NativeToolScenario; readonly rootId: string; readonly cwd: string; readonly sessionRoot: string }
export function assertNativeNew(plan: NativeNewPlan, root: SessionDefaultsStartup, created?: SessionDefaultsStartup): void {
  if (plan.version !== 1 || root.previousSessionFile !== null || !isNativeToolScenario(plan.scenario) || !nativeToolNeedsNew(nativeToolPlans[plan.scenario].kind)) throw new Error("Native New plan refused");
  for (const [index, row] of [root, ...(created ? [created] : [])].entries()) {
    assertSessionDefaultsStartup(row, plan.nonce);
    if (row.sessionId !== (index === 0 ? plan.rootId : created!.sessionId) || row.cwd !== plan.cwd || !row.sessionFile?.startsWith(plan.sessionRoot + "/") || row.reason !== (index === 0 ? "startup" : "new") || index === 1 && (row.sessionId === root.sessionId || row.previousSessionFile !== root.sessionFile || row.observedName !== null || row.provider !== root.provider || row.model !== root.model || row.api !== root.api || row.extensionPath !== root.extensionPath)) throw new Error("Native New actual startup lineage refused");
  }
}
export function nativeToolFileModeAllowed(kind: NativeToolKind, phase: "before" | "after" | "either", mode: number): boolean {
  if (!Number.isSafeInteger(mode) || mode < 0 || mode > 0o177777 || !["before", "after", "either"].includes(phase)) return false;
  nativeToolScenario(kind);
  const permissions = mode & 0o7777;
  return permissions === 0o600 || permissions === 0o644 && phase !== "before" && ["treeEdit", "edit", "flat", "diffReview", "apiShowcase", "hero"].includes(kind);
}
export interface NativeOwnership { readonly directories: readonly string[]; readonly path: string; readonly initialFile: string }
function key(s: Stats): string { return `${s.dev}:${s.ino}:${s.uid}:${s.mode & 0o7777}:${s.nlink}:${s.mtimeMs}:${s.ctimeMs}`; }
export function inspectNativeToolFile(workspace: string, uid: number, kind: NativeToolKind, phase: "before" | "after" | "either", expected?: NativeOwnership): NativeOwnership {
  const directories: string[] = [];
  for (const path of [workspace, join(workspace, "src"), join(workspace, "src", "native")]) {
    const stat = lstatSync(path); if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || stat.dev !== lstatSync(workspace).dev || (stat.mode & 0o7777) !== 0o700 || realpathSync(path) !== path) throw new Error("Native owned directory refused");
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
    try { if (key(fstatSync(fd)) !== key(stat) || key(lstatSync(path)) !== key(stat)) throw new Error("Native parent FD changed"); directories.push(`${stat.dev}:${stat.ino}:${stat.uid}:${stat.mode & 0o7777}:${stat.nlink}`); } finally { closeSync(fd); }
  }
  if (expected && JSON.stringify(expected.directories) !== JSON.stringify(directories)) throw new Error("Native parent lineage changed");
  const path = nativeToolPath(kind); if (expected && expected.path !== path) throw new Error("Native file path identity refused"); const file = join(workspace, path); const before = lstatSync(file); const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd); const first = key(stat);
    if (!stat.isFile() || before.isSymbolicLink() || key(before) !== first || stat.uid !== uid || stat.nlink !== 1 || !nativeToolFileModeAllowed(kind, phase, stat.mode) || stat.size > 16384 || stat.dev !== lstatSync(workspace).dev) throw new Error("Native owned regular file refused");
    const bytes = Buffer.alloc(stat.size); let offset = 0; while (offset < bytes.length) { const count = readSync(fd, bytes, offset, bytes.length - offset, offset); if (!count) throw new Error("Native FD read truncated"); offset += count; }
    const edit = ["treeEdit", "edit", "flat", "diffReview", "apiShowcase", "hero"].includes(kind);
    const pre = kind === "hero" || kind === "apiShowcase" ? nativeCssBefore : edit ? nativeEditBefore : nativeReadText;
    const post = kind === "hero" || kind === "apiShowcase" ? nativeCssAfter : edit ? nativeEditAfter : nativeReadText;
    if (!(phase === "before" ? [pre] : phase === "after" ? [post] : [pre, post]).some(text => bytes.equals(Buffer.from(text))) || key(fstatSync(fd)) !== first || fstatSync(fd).size !== bytes.length || key(lstatSync(file)) !== first) throw new Error("Native exact per-phase file bytes refused");
    if (expected && !edit && expected.initialFile !== first) throw new Error("Native immutable read inode changed");
    return Object.freeze({ directories: Object.freeze(directories), path, initialFile: first });
  } finally { closeSync(fd); }
}
export function prepareNativeToolFile(workspace: string, uid: number, kind: NativeToolKind): NativeOwnership {
  mkdirSync(join(workspace, "src"), { mode: 0o700 }); mkdirSync(join(workspace, "src", "native"), { mode: 0o700 });
  const text = kind === "hero" || kind === "apiShowcase" ? nativeCssBefore : ["treeEdit", "edit", "flat", "diffReview"].includes(kind) ? nativeEditBefore : nativeReadText;
  if (Buffer.byteLength(text) > 16384) throw new Error("Native input file size refused");
  writeFileSync(join(workspace, nativeToolPath(kind)), text, { flag: "wx", mode: 0o600 });
  return inspectNativeToolFile(workspace, uid, kind, "before");
}
