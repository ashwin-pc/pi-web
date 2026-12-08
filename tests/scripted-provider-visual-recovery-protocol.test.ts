import { describe, expect, it } from "vitest";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, lstatSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertNativeSessionFileStat, assertPrivateRecoveryInputStat, assertNativeSourceStableStat, assertNativeSourceHashes,
  assertNativeSourceIdentity, assertNativeSourceUnchanged, assertNativeSourceAppendIdentity, assertNativeFreshHeader,
  assertNativeEntryBase, assertNativeSourceKeys, isNativeSourceEntryId, isNativeSourceTimestamp, decodeNativeSourceUtf8,
  parseNativeSourceLine, parseNativeSessionJsonl, withNativeSessionSource, withPrivateRecoveryInput,
  type NativeSourceRoot, type NativeSourceIdentity } from "./fixtures/scriptedProviderNativeSource.js";
import { sanitizedFixtureStack } from "./helpers/fixtureDiagnostics.js";
import { visualName } from "./fixtures/scriptedProviderVisual.js";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { API, MODEL, PROVIDER, inputForRequest, maximumRequests, requestOrdinalForScenario, isClosedCommandScenario, type ScriptedControlQueryView } from "./fixtures/scriptedProviderControl.js";
import { sdkRetrySettings } from "./fixtures/scriptedProviderRetry.js";
import { isVisualAllocationScenario, isVisualScenario } from "./fixtures/scriptedProviderVisual.js";
import { isFinalOnlyPresentationScenario } from "./fixtures/scripted-model-provider.js";
import { visualRecoveryInputs, visualRecoveryRequest, visualRecoveryError, recoveryContent, recoverySystemDigest, recoveryNodeMessage, visualRecoveryHookDiagnostic, assertRecoveryStableStat, assertRecoveryHashes, assertRecoveryHeader, assertRecoveryFileStat, assertRecoveryPreset, assertRecoveryInput, assertRecoveryAcquire, assertVisualRecoveryContext, assertRecoveryAssistant, captureVisualRecovery, assertRecoverySnapshot, assertRecoveryNodes, assertRecoveryWire, type RecoveryNode, type RecoveryWire } from "./fixtures/scriptedProviderVisualRecovery.js";

// ROOTLESS SYNTHETIC SCHEMA EXAMPLES ONLY. Not AgentSession/history/event evidence.
const identity = { provider: PROVIDER, model: MODEL, api: API };
const sessionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const user = (index: number) => ({ role: "user", content: [{ type: "text", text: visualRecoveryInputs[index] }] });
const assistant = (request: number) => ({ role: "assistant", ...identity, stopReason: request < 3 ? "stop" : "error", content: recoveryContent(request), ...(request < 3 ? {} : { errorMessage: visualRecoveryError(request) }) });
const context = (request: number) => [user(0), ...(request > 1 ? [assistant(1), user(1)] : []), ...(request > 2 ? [assistant(2), user(2)] : [])] as TranscriptContext["messages"];
function syntheticSystem() {
  return { role: "system", timestamp: 1, content: "Synthetic public system example only.", sections: { synthetic: "Schema test", removed: null },
    toolsAdded: [{ name: "synthetic", description: "Schema only", parameters: { type: "object", properties: { flag: { type: "boolean" } } } }], toolsRemoved: [{ name: "old-synthetic" }] };
}
function source() {
  const entries: Record<string, unknown>[] = []; let previous: string | null = null;
  const add = (type: string, extra: Record<string, unknown> = {}) => {
    // Pinned SDK generateId uses randomUUID().slice(0,8); these are schema examples.
    const id = (entries.length + 1).toString(16).padStart(8, "0");
    entries.push({ id, parentId: previous, type, timestamp: "2026-01-01T00:00:00.000Z", ...extra }); previous = id; return id;
  };
  add("model_change", { provider: PROVIDER, modelId: MODEL }); add("thinking_level_change", { thinkingLevel: "off" }); add("session_info", { name: visualName });
  add("message", { message: syntheticSystem() });
  add("message", { message: user(0) }); add("message", { message: assistant(1) });
  add("message", { message: user(1) }); add("message", { message: assistant(2) }); add("message", { message: user(2) });
  for (let request = 3; request <= 6; request++) {
    const id = add("message", { message: assistant(request) });
    if (request < 6) add("context_edit", { targetId: id, replacement: null });
  }
  return { entries, leafId: previous! };
}
function evidence() { const value = source(); return { version: 1 as const, family: "visualRecovery" as const, nonce: "synthetic-nonce", sessionId, request: 6 as const, source: "agent_end:getEntries" as const, ...captureVisualRecovery(value.entries, value.leafId, identity) }; }
function wire(): RecoveryWire[] {
  const rows: RecoveryWire[] = [];
  for (let request = 1; request <= 6; request++) {
    rows.push({ sessionId, event: { type: "message_end", message: assistant(request) } });
    if (request >= 3 && request < 6) rows.push({ sessionId, event: { type: "auto_retry_start", source: "agent", attempt: request - 2, maxAttempts: 3, delayMs: 1500, errorMessage: visualRecoveryError(request) } });
  }
  rows.push({ sessionId, event: { type: "auto_retry_end", source: "agent", success: false, attempt: 3, finalError: visualRecoveryError(6) } }); return rows;
}
describe("finite visual recovery ROOTLESS schema", () => {
  it("has a separate allocation, closed six-callback profile and unchanged public retry policy", () => {
    expect(isVisualAllocationScenario("visualRecovery")).toBe(true); expect(isVisualScenario("visualRecovery")).toBe(false);
    expect(isClosedCommandScenario("visualRecovery")).toBe(true); expect(isFinalOnlyPresentationScenario("visualRecovery")).toBe(false);
    expect(maximumRequests("visualRecovery")).toBe(6);
    expect(() => assertRecoveryPreset("visualRecovery", "visualRecovery")).not.toThrow();
    for (const preset of ["standard", "retryErrors", "branchSummaryRetry", "githubReference", "recommendedAddons", "websiteStory"] as const) expect(() => assertRecoveryPreset("visualRecovery", preset)).toThrow();
    for (const scenario of ["retryErrors", "visualQueue", "visualMermaid", "compactionVisual", "foreign"]) expect(() => assertRecoveryPreset(scenario, "visualRecovery")).toThrow();
    expect(() => assertRecoveryPreset("visualQueue", "standard")).not.toThrow();
    for (let request = 1; request <= 6; request++) { expect(requestOrdinalForScenario("visualRecovery", request)).toBe(request); expect(inputForRequest("visualRecovery", request)).toBe(visualRecoveryInputs[Math.min(request, 3) - 1]); }
    for (const value of [0, -1, 7, 1.5, NaN]) expect(() => visualRecoveryRequest(value)).toThrow();
    expect(sdkRetrySettings("visualRecovery")).toEqual(sdkRetrySettings("retryErrors"));
    expect(sdkRetrySettings("retryErrors")).toEqual({ enabled: true, maxRetries: 3, baseDelayMs: 1500, maxAgentDelayMs: 1500, provider: { maxRetries: 0 } });
    for (const preset of ["standard", "githubReference", "recommendedAddons", "websiteStory"] as const) expect(sdkRetrySettings(preset)).toEqual({ enabled: false, maxRetries: 0, provider: { maxRetries: 0 } });
    expect(sdkRetrySettings("branchSummaryRetry")).toEqual({ enabled: true, maxRetries: 3, baseDelayMs: 400, maxAgentDelayMs: 800, provider: { maxRetries: 0 } });
  });
  it("admits exactly three interactive idle inputs, not queued, repeated or foreign input", () => {
    for (let sequence = 1; sequence <= 3; sequence++) expect(() => assertRecoveryInput(visualRecoveryInputs[sequence - 1]!, "interactive", undefined, true, false, sequence)).not.toThrow();
    for (const [text, source, mode, idle, busy, sequence] of [["different", "interactive", undefined, true, false, 1], [visualRecoveryInputs[0], "rpc", undefined, true, false, 1], [visualRecoveryInputs[0], "interactive", "steer", false, true, 1], [visualRecoveryInputs[0], "interactive", undefined, false, false, 1], [visualRecoveryInputs[0], "interactive", undefined, true, true, 1], [visualRecoveryInputs[0], "interactive", undefined, true, false, 4]] as const) expect(() => assertRecoveryInput(text, source, mode, idle, busy, sequence)).toThrow();
  });
  it("requires the admitted input and correct prior completion for each natural callback", () => {
    for (let request = 1; request <= 6; request++) {
      const good = { binding: () => ({ scenario: "visualRecovery" }), has: (_id: string, ordinal: number, marker: string) => marker === "input" ? ordinal <= 3 : ordinal === request - 1 && marker === (request <= 3 ? "done" : "error") } as unknown as ScriptedControlQueryView;
      expect(() => assertRecoveryAcquire(good, sessionId, request)).not.toThrow();
      expect(() => assertRecoveryAcquire({ ...good, has: () => false }, sessionId, request)).toThrow();
      expect(() => assertRecoveryAcquire({ ...good, binding: () => ({ scenario: "retryErrors" }) } as unknown as ScriptedControlQueryView, sessionId, request)).toThrow();
    }
  });
  it("validates exact projected three-user context and genuine thinking parts", () => {
    for (let request = 1; request <= 6; request++) expect(() => assertVisualRecoveryContext(context(request), request, identity, 0)).not.toThrow();
    for (const bad of [[], [...context(6), user(2)], [...context(6), assistant(3)], [user(0), { ...assistant(1), provider: "anthropic" }, user(1)], [user(0), { ...assistant(1), api: "foreign" }, user(1)], [user(0), { ...assistant(1), model: "foreign" }, user(1)]]) expect(() => assertVisualRecoveryContext(bad as TranscriptContext["messages"], 2, identity, 0)).toThrow();
    expect(() => assertVisualRecoveryContext(context(6), 6, identity, 1)).toThrow();
    expect(() => assertVisualRecoveryContext([{ role: "system", content: "x", privateField: "forbidden" }, ...context(1)] as unknown as TranscriptContext["messages"], 1, identity, 0)).toThrow();
    expect(() => assertRecoveryAssistant({ ...assistant(2), content: [{ type: "text", text: "forged thinking" }] }, 2, identity)).toThrow();
    expect(() => assertRecoveryAssistant({ ...assistant(6), errorMessage: {} }, 6, identity)).toThrow();
  });
  it("copies actual tuple fields, proves a complete linear branch and exact omission targets", () => {
    const value = evidence(); expect(() => assertRecoverySnapshot(value, value.nonce, sessionId, identity)).not.toThrow();
    expect(Buffer.byteLength(JSON.stringify(value))).toBeLessThanOrEqual(4096); // Existing receipt bound, never raised.
    for (const patch of [{ nonce: "foreign" }, { sessionId: "foreign" }, { family: "retryErrors" }, { source: "invented" }, { request: 7 }, { leafId: value.nodes[0]![0] }]) expect(() => assertRecoverySnapshot({ ...value, ...patch }, value.nonce, sessionId, identity)).toThrow();
    const editIndex = value.nodes.findIndex(node => node[2] === "context_edit");
    for (const payload of [["foreign", null], [(value.nodes[editIndex]![3] as unknown[])[0], {}], []]) {
      const nodes = value.nodes.map((node, index) => index === editIndex ? [node[0], node[1], node[2], payload, node[4]] as RecoveryNode : node);
      expect(() => assertRecoveryNodes(nodes, value.leafId, identity)).toThrow();
    }
    expect(() => assertRecoveryNodes(value.nodes.filter((_, index) => index !== editIndex), value.leafId, identity)).toThrow();
    expect(() => assertRecoveryNodes([...value.nodes, value.nodes[0]!], value.leafId, identity)).toThrow();
    const branched = value.nodes.map((node, index) => index === 5 ? [node[0], value.nodes[0]![0], node[2], node[3], node[4]] as RecoveryNode : node);
    expect(() => assertRecoveryNodes(branched, value.leafId, identity)).toThrow();
    const oldRetry = { ...value, family: undefined, request: 4 };
    expect(() => assertRecoverySnapshot(oldRetry, value.nonce, sessionId, identity)).toThrow();
    const actual = source(); actual.entries[0] = { ...actual.entries[0], type: "custom" };
    expect(() => captureVisualRecovery(actual.entries, actual.leafId, identity)).toThrow();
  });
  it("validates raw bookkeeping before selection and retains its actual payload/timestamp", () => {
    const value = source(); const selected = captureVisualRecovery(value.entries, value.leafId, identity);
    expect(selected.nodes[0]![3]).toEqual([PROVIDER, MODEL]);
    expect(selected.nodes[1]![3]).toEqual(["off"]);
    expect(selected.nodes[2]![3]).toEqual([visualName]);
    expect(selected.nodes[0]![4]).toBe(value.entries[0]!.timestamp);
    for (const [index, patches] of [[0, [{ provider: undefined }, { modelId: undefined }, { provider: "foreign" }, { modelId: "foreign" }, { extra: "foreign" }]], [1, [{ thinkingLevel: undefined }, { thinkingLevel: "medium" }, { extra: "foreign" }]], [2, [{ name: "foreign" }, { name: "" }, { name: null }, { extra: "foreign" }]]] as const) {
      for (const patch of patches) {
        const entries = value.entries.map((entry, i) => i === index ? { ...entry, ...patch } : entry);
        expect(() => captureVisualRecovery(entries, value.leafId, identity)).toThrow();
      }
    }
    const optionalName = value.entries.map((entry, index) => index === 2 ? { ...entry, name: undefined } : entry);
    expect(captureVisualRecovery(optionalName, value.leafId, identity).nodes[2]![3]).toEqual([null]);
    for (const bad of [undefined, "", "not-a-time", "2026-02-30T00:00:00.000Z"]) {
      const entries = value.entries.map((entry, index) => index === 0 ? { ...entry, timestamp: bad } : entry);
      expect(() => captureVisualRecovery(entries, value.leafId, identity)).toThrow();
    }
    const changed = selected.nodes.map((node, index) => index === 0 ? [node[0], node[1], node[2], ["foreign", MODEL], node[4]] as RecoveryNode : node);
    expect(() => assertRecoveryNodes(changed, selected.leafId, identity)).toThrow();
    const changedTimestamp = selected.nodes.map((node, index) => index === 0 ? [node[0], node[1], node[2], node[3], "2026-01-02T00:00:00.000Z"] as RecoveryNode : node);
    expect(changedTimestamp).not.toEqual(selected.nodes); // Valid schema, but physical/public exact comparison detects the actual-field change.
  });
  it("validates fresh ordinary New header version, owned cwd, timestamp and no fork parent", () => {
    const header = { type: "session", version: 3, id: sessionId, timestamp: "2026-01-01T00:00:00.000Z", cwd: "/owned/workspace" };
    expect(() => assertRecoveryHeader(header, sessionId, header.cwd)).not.toThrow();
    for (const patch of [{ type: "foreign" }, { version: undefined }, { version: 2 }, { id: "foreign" }, { timestamp: undefined }, { timestamp: "bad" }, { cwd: undefined }, { cwd: "/workspace/studio" }, { parentSession: "/foreign/session.jsonl" }, { parentSession: null }, { extra: "foreign" }]) expect(() => assertRecoveryHeader({ ...header, ...patch }, sessionId, header.cwd)).toThrow();
  });
  it("keeps the post-Reload final browser drain so a forbidden HTTP retry cannot hide behind unchanged SDK counts", () => {
    // Source contract only: no HTTP request or model callback is executed here.
    const spec = readFileSync(new URL("./e2e/sdk-simple-recovery-visual-bindings.spec.ts", import.meta.url), "utf8");
    const tail = spec.slice(spec.indexOf("await page.reload()"));
    expect(tail).toContain("await fixture.drainAndVerify()");
    expect(tail).not.toContain("await app.visualDrain(");
    const page = readFileSync(new URL("./e2e/helpers/scriptedProviderPage.ts", import.meta.url), "utf8");
    const prepare = page.slice(page.indexOf("static async prepareVisual("), page.indexOf("static async openScreenshots("));
    expect(prepare).toContain('pathname === "/api/session/retry" && !failures.length');
    expect(prepare).toContain('failures.push(new Error("Recovery visual case must not manually continue"))');
    const drain = prepare.slice(prepare.indexOf("drainAndVerify: async () =>"));
    expect(drain).toContain('if (!joined || failures.length || responses.length !== 1 || owner.failures.length)');
    expect(drain.indexOf('if (!joined || failures.length || responses.length !== 1 || owner.failures.length)')).toBeLessThan(drain.indexOf("await app.visualDrain(owner.binding)"));
    expect(drain.slice(drain.indexOf("await app.visualDrain(owner.binding)"))).toContain("failures.length || owner.failures.length");
    expect(prepare).toContain("collecting = false"); // Wire array remains frozen and is revalidated, not recollected on Reload.
  });
  it("accepts only bounded owned SDK regular files in their legitimate modes", () => {
    const stat = { dev: 1n, ino: 2n, uid: 501n, nlink: 1n, size: 100n, mode: 0o600n, isFile: () => true, isSymbolicLink: () => false };
    expect(() => assertRecoveryFileStat(stat, 501, 1)).not.toThrow();
    expect(() => assertRecoveryFileStat({ ...stat, mode: 0o644n }, 501, 1)).not.toThrow();
    for (const patch of [{ dev: 2n }, { uid: 0n }, { nlink: 2n }, { size: 0n }, { size: 131073n }, { mode: 0o666n }, { mode: 0o4600n }, { isFile: () => false }, { isSymbolicLink: () => true }]) expect(() => assertRecoveryFileStat({ ...stat, ...patch }, 501, 1)).toThrow();
  });
  it("requires the complete stable FD tuple and matching raw-byte hashes, not atime stability", () => {
    // Synthetic stat/hash schema examples, NOT an executed FD read or hash.
    const stat = { dev: 1n, ino: 2n, uid: 501n, gid: 20n, nlink: 1n, size: 100n, mode: 0o100600n,
      mtimeNs: 10n, ctimeNs: 11n, atimeNs: 12n, isFile: () => true, isSymbolicLink: () => false };
    expect(() => assertRecoveryStableStat(stat, { ...stat })).not.toThrow();
    expect(() => assertRecoveryStableStat(stat, { ...stat, atimeNs: 99n })).not.toThrow();
    for (const patch of [{ dev: 2n }, { ino: 3n }, { uid: 0n }, { gid: 21n }, { nlink: 2n }, { size: 101n }, { mode: 0o100644n }, { mtimeNs: 20n }, { ctimeNs: 21n }, { isFile: () => false }, { isSymbolicLink: () => true }]) expect(() => assertRecoveryStableStat(stat, { ...stat, ...patch })).toThrow();
    const readable644 = { ...stat, mode: 0o100644n };
    expect(() => assertRecoveryFileStat(readable644, 501, 1)).not.toThrow();
    expect(() => assertRecoveryStableStat(readable644, { ...readable644 })).not.toThrow();
    expect(() => assertRecoveryHashes("a".repeat(64), "a".repeat(64))).not.toThrow();
    for (const pair of [["a".repeat(64), "b".repeat(64)], ["", ""], ["UNAVAILABLE", "UNAVAILABLE"]]) expect(() => assertRecoveryHashes(pair[0]!, pair[1]!)).toThrow();
  });
  it("retains a native-shaped system source node and real parent graph without exporting its content", () => {
    const raw = source(); const value = captureVisualRecovery(raw.entries, raw.leafId, identity);
    const system = value.nodes.find(node => Array.isArray(node[3]) && node[3][0] === "system")!;
    const firstUser = value.nodes.find(node => Array.isArray(node[3]) && node[3][0] === "user")!;
    expect(firstUser[1]).toBe(system[0]);
    expect(system[3]).toEqual(["system", recoverySystemDigest(syntheticSystem())]);
    expect(JSON.stringify(value)).not.toContain(syntheticSystem().content);
    expect(() => recoveryNodeMessage(system)).toThrow();
    expect(() => assertRecoveryNodes(value.nodes.filter(node => node !== system), value.leafId, identity)).toThrow();
    const dangling = value.nodes.map(node => node === firstUser ? [node[0], "deadbeef", node[2], node[3], node[4]] as RecoveryNode : node);
    expect(() => assertRecoveryNodes(dangling, value.leafId, identity)).toThrow();
    const corrupt = value.nodes.map(node => node === system ? [node[0], node[1], node[2], ["system", "not-a-digest"], node[4]] as RecoveryNode : node);
    expect(() => assertRecoveryNodes(corrupt, value.leafId, identity)).toThrow();
    const changed = value.nodes.map(node => node === system ? [node[0], node[1], node[2], ["system", "a".repeat(64)], node[4]] as RecoveryNode : node);
    expect(changed).not.toEqual(captureVisualRecovery(raw.entries, raw.leafId, identity).nodes); // Physical recomputation, not selected digest shape alone, proves equality.
  });
  it("digests all actual validated system meaning and rejects malformed or non-JSON private data safely", () => {
    const original = syntheticSystem(); const digest = recoverySystemDigest(original);
    for (const patch of [{ content: "Changed synthetic instructions" }, { sections: { synthetic: "Changed", removed: null } }, { timestamp: 2 },
      { toolsAdded: [{ ...original.toolsAdded[0]!, description: "Changed" }] }, { toolsRemoved: [{ name: "different" }] }]) expect(recoverySystemDigest({ ...original, ...patch })).not.toBe(digest);
    expect(recoverySystemDigest({ ...original, toolsRemoved: undefined })).toBe(recoverySystemDigest({ role: original.role, timestamp: original.timestamp, content: original.content, sections: original.sections, toolsAdded: original.toolsAdded }));
    for (const patch of [{ role: "foreign" }, { timestamp: "1" }, { timestamp: NaN }, { unknown: "private" }, { sections: [] }, { sections: { x: 4 } }, { toolsAdded: [{}] },
      { toolsRemoved: [{ name: "x", extra: "private" }] }, { toolsAdded: [{ name: "x", description: 2, parameters: {} }] }, { content: [{ type: "image", text: "private" }] }, { content: [{ type: "text", text: "x", extra: "private" }] },
      { content: "x".repeat(131073) }, { content: "界".repeat(50000) }]) expect(() => recoverySystemDigest({ ...original, ...patch })).toThrow();
    const cycle: Record<string, unknown> = {}; cycle.self = cycle;
    for (const parameters of [{ cycle }, { large: 1n }, { fn: () => "private" }]) expect(() => recoverySystemDigest({ ...original, toolsAdded: [{ name: "x", description: "Synthetic", parameters }] })).toThrow();
    const raw = source(); const index = raw.entries.findIndex(entry => (entry.message as Record<string, unknown> | undefined)?.role === "system");
    for (const patch of [{ message: { ...original, unknown: "private" } }, { timestamp: undefined }, { extra: "private" }]) expect(() => captureVisualRecovery(raw.entries.map((entry, i) => i === index ? { ...entry, ...patch } : entry), raw.leafId, identity)).toThrow();
  });
  it("retains bounded prospective hook stage and safe first-cause callsites through the existing stderr projection", () => {
    const cause = new Error("Synthetic PRIVATE system instructions must not be logged");
    cause.stack = "Error: private\n    at /synthetic/tests/fixtures/scripted-model-provider.ts:10:2";
    const error = new Error("PRIVATE payload", { cause }); error.stack = "Error: private\n    at /synthetic/tests/fixtures/scriptedProviderControl.ts:20:3";
    const diagnostic = visualRecoveryHookDiagnostic(error, "publish");
    expect(diagnostic.length).toBeLessThanOrEqual(2048); expect(Buffer.byteLength(diagnostic)).toBeLessThanOrEqual(2048);
    expect(diagnostic).not.toContain("PRIVATE"); expect(diagnostic).toContain("stage publish"); expect(diagnostic).toContain(":10:2");
    expect(sanitizedFixtureStack(diagnostic)).toContain("stage publish");
    expect(sanitizedFixtureStack(diagnostic)).toContain(":10:2");
  });
  it("requires native event owner, ordering, actual error bytes and unchanged delays", () => {
    const value = wire(); expect(() => assertRecoveryWire(value, sessionId, identity)).not.toThrow();
    expect(() => assertRecoveryWire(value, "foreign", identity)).toThrow();
    expect(() => assertRecoveryWire([...value, value[0]!], sessionId, identity)).toThrow();
    expect(() => assertRecoveryWire(value.slice(1), sessionId, identity)).toThrow();
    const index = value.findIndex(row => row.event.type === "auto_retry_start");
    for (const patch of [{ source: "branchSummary" }, { delayMs: 10 }, { attempt: 0 }, { maxAttempts: 1 }, { errorMessage: "foreign" }]) expect(() => assertRecoveryWire(value.map((row, i) => i === index ? { ...row, event: { ...row.event, ...patch } } : row), sessionId, identity)).toThrow();
  });
});

// Common rootless contracts: synthetic schema plus isolated private TEMP file
// mechanics. No AgentSession/native SDK history/process/signal evidence.
describe("shared fixed native source contract", () => {
  const stat = { dev: 1n, ino: 2n, uid: 501n, gid: 20n, nlink: 1n, mode: 0o100600n, size: 100n,
    mtimeNs: 100000000000000001n, ctimeNs: 100000000000000002n, atimeNs: 100000000000000003n,
    isFile: () => true, isSymbolicLink: () => false };
  function serial(): NativeSourceIdentity {
    return { path: "/owned/agent/sessions/native.jsonl", type: "regular", dev: "1", ino: "9007199254740993", uid: "501", gid: "20", nlink: "1", mode: String(0o100600), size: "100", mtimeNs: "100000000000000001", ctimeNs: "100000000000000002" };
  }
  function unitRoot(test: (root: NativeSourceRoot, session: string, input: string) => void) {
    const path = realpathSync(mkdtempSync(join(tmpdir(), "native-source-unit-")));
    // Retain every allocated unit root on success AND failure as private role
    // evidence. No cleanup exception, deletion helper or extra evidence store.
    mkdirSync(join(path, "agent/sessions"), { recursive: true, mode: 0o700 });
    mkdirSync(join(path, "workspace"), { mode: 0o700 });
    const rootStat = lstatSync(path);
    const root = { path, dev: rootStat.dev, ino: rootStat.ino, uid: rootStat.uid, mode: rootStat.mode & 0o7777 };
    const session = join(path, "agent/sessions/unit.jsonl"); const input = join(path, "workspace/unit.txt");
    writeFileSync(session, "unit source\n", { mode: 0o600, flag: "wx" });
    writeFileSync(input, "unit input\n", { mode: 0o600, flag: "wx" });
    test(root, session, input);
  }

  it("has fixed native600/644 versus input600 and rejects nonregular/link/owner/size/mode changes", () => {
    expect(() => assertNativeSessionFileStat(stat, 501, 1)).not.toThrow();
    expect(() => assertNativeSessionFileStat({ ...stat, mode: 0o100644n }, 501, 1)).not.toThrow();
    expect(() => assertPrivateRecoveryInputStat(stat, 501, 1)).not.toThrow();
    expect(() => assertPrivateRecoveryInputStat({ ...stat, mode: 0o100644n }, 501, 1)).toThrow();
    for (const patch of [{ dev: 3n }, { uid: 502n }, { nlink: 2n }, { mode: 0o104600n }, { size: 0n }, { size: 131073n }, { isFile: () => false }, { isSymbolicLink: () => true }])
      expect(() => assertNativeSessionFileStat({ ...stat, ...patch }, 501, 1)).toThrow();
  });

  it("requires gid/full mode/single-nanosecond identity while observing atime separately", () => {
    expect(() => assertNativeSourceStableStat(stat, { ...stat, atimeNs: stat.atimeNs + 1n })).not.toThrow();
    for (const patch of [{ gid: 21n }, { nlink: 2n }, { mode: 0o100644n }, { mtimeNs: stat.mtimeNs + 1n }, { ctimeNs: stat.ctimeNs + 1n }])
      expect(() => assertNativeSourceStableStat(stat, { ...stat, ...patch })).toThrow();
    expect(() => assertNativeSourceHashes("a".repeat(64), "b".repeat(64))).toThrow(); // synthetic values, not measured hashes
    expect(() => assertNativeSourceHashes("UNAVAILABLE", "UNAVAILABLE")).toThrow();
  });

  it("serializes full native identity exactly and rejects rounded/missing/noncanonical fields", () => {
    const value = serial();
    expect(() => assertNativeSourceIdentity(value)).not.toThrow();
    expect(JSON.parse(JSON.stringify(value))).toEqual(value);
    for (const patch of [{ gid: undefined }, { ino: 9007199254740992 }, { ino: "9e15" }, { uid: "0501" }, { mode: "384" }, { mtimeNs: "-0" }, { ctimeNs: undefined }, { atimeNs: "1" }, { size: "131073" }])
      expect(() => assertNativeSourceIdentity({ ...value, ...patch })).toThrow();
    expect(() => assertNativeSourceIdentity({ ...value, mtimeNs: "-1" })).not.toThrow();
  });

  it("separates immutable stages from append identity without authorizing suffix bytes", () => {
    const before = serial();
    expect(() => assertNativeSourceUnchanged(before, { ...before })).not.toThrow();
    for (const patch of [{ gid: "21" }, { size: "101" }, { mtimeNs: "100000000000000002" }, { ctimeNs: "100000000000000003" }])
      expect(() => assertNativeSourceUnchanged(before, { ...before, ...patch })).toThrow();
    expect(() => assertNativeSourceAppendIdentity(before, { ...before, size: "101", mtimeNs: "-1", ctimeNs: "99" })).not.toThrow();
    for (const patch of [{ path: "/owned/agent/sessions/other.jsonl" }, { ino: "3" }, { gid: "21" }, { nlink: "2" }, { mode: String(0o100644) }, { size: "99" }])
      expect(() => assertNativeSourceAppendIdentity(before, { ...before, ...patch })).toThrow();
  });

  it("keeps pinned fresh header and native8hex/ISO base without accepting alias IDs", () => {
    const timestamp = "2026-01-01T00:00:00.000Z";
    const header = { type: "session", version: 3, id: sessionId, cwd: "/owned/workspace", timestamp };
    expect(() => assertNativeFreshHeader(header, sessionId, header.cwd)).not.toThrow();
    for (const patch of [{ parentSession: null }, { parentSession: "/foreign" }, { extra: true }, { version: 2 }, { timestamp: "not-a-time" }])
      expect(() => assertNativeFreshHeader({ ...header, ...patch }, sessionId, header.cwd)).toThrow();
    const entry = { type: "message", id: "deadbeef", parentId: null, timestamp };
    expect(() => assertNativeEntryBase(entry)).not.toThrow();
    for (const patch of [{ id: "user" }, { id: sessionId }, { parentId: "assistant" }, { timestamp: "2026-01-01" }, { type: 3 }])
      expect(() => assertNativeEntryBase({ ...entry, ...patch })).toThrow();
    expect(isNativeSourceEntryId("DEADBEEF")).toBe(false);
    expect(isNativeSourceTimestamp("2026-02-30T00:00:00.000Z")).toBe(false);
    expect(() => assertNativeSourceKeys({ ...entry, foreign: 1 }, ["type", "id", "parentId", "timestamp"])).toThrow();
  });

  it("preserves raw BOM interpretation separately and never exposes JSON/UTF8 payload failures", () => {
    const bytes = Buffer.from('\uFEFF{"type":"session"}\n\n');
    expect(decodeNativeSourceUtf8(bytes).startsWith("\uFEFF")).toBe(true);
    expect(parseNativeSessionJsonl(bytes)).toEqual([{ type: "session" }]);
    expect(bytes[0]).toBe(0xef);
    for (const fail of [() => parseNativeSourceLine('{"PRIVATE_UNIT_SENTINEL":', 2), () => decodeNativeSourceUtf8(Uint8Array.from([0xff]))]) {
      let caught: unknown;
      try { fail(); } catch (error) { caught = error; }
      expect(caught).toBeInstanceOf(Error);
      expect(String(caught)).not.toContain("PRIVATE_UNIT_SENTINEL");
      expect(Object.hasOwn(caught as object, "cause")).toBe(false);
    }
  });

  it("observes actual isolated TEMP file identity/two hashes and fixed scope without SDK work", () => unitRoot((root, session, input) => {
    const observed = withNativeSessionSource({ root, path: session }, source => source);
    expect(decodeNativeSourceUtf8(observed.bytes)).toBe("unit source\n");
    expect(observed.identity.path).toBe(session);
    expect(observed.evidence.firstSha256).toBe(observed.evidence.secondSha256);
    expect(observed.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(observed.evidence.opened).not.toBe("UNAVAILABLE");
    expect(observed.evidence.atimeNs.opened).toMatch(/^-?\d+$/);
    expect(() => JSON.stringify(observed.identity)).not.toThrow();
    expect(withPrivateRecoveryInput({ root, path: input }, source => decodeNativeSourceUtf8(source.bytes))).toBe("unit input\n");
    expect(() => withNativeSessionSource({ root, path: input }, () => undefined)).toThrow();
    expect(() => withPrivateRecoveryInput({ root, path: session }, () => undefined)).toThrow();
    expect(() => withNativeSessionSource({ root, path: session }, () => Promise.resolve())).toThrow();
  }));

  it("rejects a symlink ancestor before observing its named leaf", () => unitRoot((root, session) => {
    const link = join(root.path, "agent/sessions/link");
    symlinkSync(join(root.path, "workspace"), link, "dir");
    let caught: unknown;
    try { withNativeSessionSource({ root, path: join(link, "unit.txt") }, () => undefined); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('"before":"UNAVAILABLE"');
    expect((caught as Error).message).toContain('"named":"UNAVAILABLE"');
    expect(String((caught as Error).cause)).toContain("ancestor identity");
    expect((caught as Error).message).not.toContain("unit input");
    expect(session).toContain("/agent/sessions/");
  }));

  it("retains actual validation first cause and full available private observations, not source bytes", () => unitRoot((root, session) => {
    const primary = new Error("Synthetic safe validation cause");
    let caught: unknown;
    try { withNativeSessionSource({ root, path: session }, () => { throw primary; }); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).cause).toBe(primary);
    const message = (caught as Error).message;
    expect(message).toContain("Recovery private FD observation failed:");
    expect(message).toContain(session);
    expect(message).toContain('"gid":'); expect(message).toContain('"mtimeNs":'); expect(message).toContain('"ctimeNs":');
    expect(message).not.toContain("unit source");
    expect(message).not.toContain('"bytes":');
  }));

  it("keeps case parsing inside the FD collector with sanitized syntax cause", () => unitRoot((root, session) => {
    writeFileSync(session, '{"PRIVATE_UNIT_SENTINEL":', { flag: "w" });
    let caught: unknown;
    try { withNativeSessionSource({ root, path: session }, source => parseNativeSessionJsonl(source.bytes)); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    expect(String(caught)).not.toContain("PRIVATE_UNIT_SENTINEL");
    expect((caught as Error).cause).toBeInstanceOf(Error);
    expect(String((caught as Error).cause)).toContain("line 1");
    expect(String((caught as Error).cause)).not.toContain("PRIVATE_UNIT_SENTINEL");
    expect(Object.hasOwn((caught as Error).cause as object, "cause")).toBe(false);
  }));

  it("retains explicit EOF probes and single-close/ordered-close handling (source contract only)", () => {
    const code = readFileSync(new URL("./fixtures/scriptedProviderNativeSource.ts", import.meta.url), "utf8");
    expect(code).toContain("readSync(fd!, Buffer.alloc(1), 0, 1, bytes.length)");
    expect(code).toContain("const bytes = readWhole(); firstHash =");
    expect(code).toContain("const second = readWhole(); secondHash =");
    expect(code).toContain("const closing = fd; fd = undefined;");
    expect(code).toContain('new AggregateError([primary, error], "Recovery reader primary/FD close failures", { cause: primary })');
  });
});
