import { EventEmitter } from "node:events";
import type { Page } from "@playwright/test";
import { seedSessionUiState } from "./e2e/helpers/sessionUiState.js";
import { createHash, randomUUID } from "node:crypto";
import { getCurrentTest } from "@vitest/runner";
import { chmodSync, closeSync, constants, fstatSync, fsyncSync, openSync, readSync, existsSync, lstatSync, mkdirSync, readlinkSync, readdirSync, readFileSync, renameSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type TestContext } from "vitest";
import { normalizeContext, Type, type Api, type Model, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import { scriptedControlFromEnvironment, createScriptedControlLookup, fixtureModelState, assertFixtureModel, assertFixtureTools, fixtureInputGuard, assertRoutingContext, assertSeededContext, assertQueuedContext, assertGenericMarkdownContext, makeScriptedStream, registerScriptedProvider, type ScriptedRegistrationAPI } from "./fixtures/scripted-model-provider.js";
import { API, MODEL, PROVIDER, scriptedModelsConfig, scriptedProviderMetadataConfig, syntheticProviderMetadata, ScriptedControl, scriptedWaitObservation, TOOLS, plans, seededPlan, inputForRequest, queuePlans, streamFollowSeed, roleNames, sessionKey, type Scenario } from "./fixtures/scriptedProviderControl.js";
import { scriptedProjectRoot } from "./fixtures/scriptedProviderSourceEvidence.js";
import { scriptedBrowserHeaders, scriptedMutationHeaders, measureCurrentNode, scriptedTempParent, parseKernelIdentity, groupObserverArguments, parseGroupObservation, parseRootHandles, retirementHolderDetails, type ObserverResult, ScriptedStartupLineClassifier, ScriptedStartupDiagnostics, captureScriptedStartupDiagnostics, type StartupFailureMetadata, createScriptedNodeBin, type RoleRootReceipt, parseOwnedListener, assertLiveListenerActor, controlledTerminationConfirmed, clientSettlementConfirmed, settleScriptedClient, ScriptedChildOwner, ScriptedChildAdmission, attachScriptedChildObservers, ScriptedLifecycleBudget, retirementConfirmed, type ProcessStartIdentity } from "./fixtures/scriptedProviderHostApp.js";

const roots: string[] = []; // ONLY the eight independent helper roots; never canonical provider fixtures.
// Fixed once: even empty/partial opt-in is controlled and may NEVER downgrade.
const retentionControlled = process.env.PI_WEB_SCRIPTED_DIAGNOSTIC_PARENT !== undefined || process.env.PI_WEB_SCRIPTED_RETENTION_SOURCE_SHA256 !== undefined;
const retentionVersion = "scripted-fixture-retention-v1";
const retentionFile = join(scriptedProjectRoot, "tests/scripted-model-provider.test.ts");
const canonicalUnitCaseCount = 146; // Exact C prefix140 +5holder-detail tests +1collected-graph guard; fixed authored graph, not a dynamic quota.
type DiagnosticDirectory = Readonly<{ path: string; dev: number; ino: number; uid: number; mode: number }>;
type PhysicalRoot = { path: string | null; dev: number | null; ino: number | null; uid: number | null; mode: number | null };
type RetentionControl = Readonly<{ state: "unavailable" }> | Readonly<{ state: "available"; nonce: string; sessionId: string; scenario: Scenario }>;
type RetentionRoot = { waitObservation?: object; waitObservationUnavailable?: boolean; allocationId: string; ordinal: number; physical: PhysicalRoot; parent: DiagnosticDirectory | null; control: RetentionControl; reason?: string; disposition: "removed" | "retained" | "quarantined" };
type QuietPhaseLabel = "held-await-continuation-reached" | "abort-call-returned";
type QuietPhaseTrace = { readonly taskHash: string; readonly allocationId: string; armedAt: string | null; armedMono: bigint | null;
  events: Array<{ label: QuietPhaseLabel; at: string; elapsedNs: string }>; unavailable: boolean; overflow: boolean; active: boolean };
type RetentionTask = { quietPhase?: QuietPhaseTrace; readonly actual: TestContext["task"]; readonly id: string; readonly hash: string; readonly name: string; readonly suite: string; readonly startedAt: string; readonly startedMono: bigint; readonly roots: RetentionRoot[]; state: "pass" | "fail" | "unknown"; finalized: boolean; reason?: string };
type DiagnosticPublication = { file: string; publication: "unpublished" | "created-unverified" | "complete"; bytes: number; reason?: string };
const retentionStage = { waitObservationStage: scriptedWaitObservation.createStage(), initialized: false, sourceRef: { sha256: "UNKNOWN", file: retentionFile }, tmpParent: null as DiagnosticDirectory | null,
  directory: null as DiagnosticDirectory | null, startedAt: new Date().toISOString(), startedMono: process.hrtime.bigint(), tasks: [] as RetentionTask[], allocations: [] as RetentionRoot[], tasksSeen: 0, finalized: 0,
  allocationAttempts: 0, returnedPaths: 0, verifiedReceipts: 0, metadataBytes: 0, reason: undefined as string | undefined, emergencyLogged: false };
let activeRetentionTask: RetentionTask | undefined;
let waitProgressBytes = 0; // ONE combined quiet+wait4KiB stage budget, separate from retention-v1.
function phaseElapsed(start: bigint): string {
  const elapsed = String(process.hrtime.bigint() - start);
  if (!/^(?:0|[1-9][0-9]{0,23})$/.test(elapsed)) throw new Error("Phase clock unavailable");
  return elapsed;
}
function armQuietRuntimePhase(task: RetentionTask | undefined, root: RetentionRoot): (label: QuietPhaseLabel) => void {
  let trace: QuietPhaseTrace | undefined;
  try {
    if (!task || task.quietPhase) { if (task?.quietPhase) task.quietPhase.unavailable = true; return () => undefined; }
    trace = { taskHash: task.hash, allocationId: root.allocationId, armedAt: null, armedMono: null, events: [], unavailable: false, overflow: false, active: true };
    task.quietPhase = trace; // Permanently linked to the actual creation-captured task AND allocation, before first checkpoint.
    if (task.finalized || !task.roots.includes(root) || !/^[a-f0-9]{64}$/.test(trace.taskHash) || trace.allocationId !== `${trace.taskHash}-${root.ordinal}` || (root.ordinal !== 1 && root.ordinal !== 2)) throw new Error("Phase association unavailable");
    trace.armedMono = process.hrtime.bigint(); trace.armedAt = new Date().toISOString();
  } catch { if (trace) trace.unavailable = true; }
  const original = trace;
  return label => {
    try {
      if (!original?.active) return;
      if (label !== "held-await-continuation-reached" && label !== "abort-call-returned") { original.unavailable = true; return; }
      if (original.events.length >= 8) { original.overflow = true; return; }
      if (original.armedMono === null) { original.unavailable = true; return; }
      original.events.push({ label, at: new Date().toISOString(), elapsedNs: phaseElapsed(original.armedMono) });
    } catch { if (original) original.unavailable = true; }
  };
}
function emitControlWaitProgress(context: TestContext): void {
  let task: RetentionTask | undefined;
  try {
    task = retentionStage.tasks.find(candidate => candidate.actual === context.task); if (!task) return;
    // Freeze ALL captured roots/owners before any snapshot. No late callback can migrate to a later task.
    for (const root of task.roots) scriptedWaitObservation.freeze(root.waitObservation);
    const trace = task.quietPhase; if (trace) trace.active = false;
    if (context.task.result?.state !== "fail" || task.roots.length === 0) return;
    const at = new Date().toISOString();
    const quiet = trace ? { taskHash: trace.taskHash, allocationId: trace.allocationId, armedAt: trace.armedAt, events: [...trace.events],
      snapshot: { at, elapsedNs: trace.armedMono === null ? null : phaseElapsed(trace.armedMono) }, complete: !trace.unavailable && !trace.overflow,
      unavailable: trace.unavailable, overflow: trace.overflow } : undefined;
    const text = scriptedWaitObservation.encode(true, { taskHash: task.hash, cutoff: at,
      roots: task.roots.map(root => {
        const snapshot = scriptedWaitObservation.snapshot(root.waitObservation);
        return snapshot && root.waitObservationUnavailable ? { ...snapshot, unavailable: true } : snapshot;
      }), quiet }, 4096 - waitProgressBytes);
    if (text !== undefined) { waitProgressBytes += Buffer.byteLength(text) + 1; console.error(text); }
  } catch { if (task?.quietPhase) task.quietPhase.unavailable = true; } // absent/malformed/over-budget payload is UNKNOWN
  finally {
    if (task) for (const root of task.roots) { scriptedWaitObservation.freeze(root.waitObservation); scriptedWaitObservation.release(root.waitObservation); }
  } // no fallback I/O, v1 counter changes or retention-health mutation
}
function retentionProblem(reason: string, task?: RetentionTask, root?: RetentionRoot): void {
  retentionStage.reason ??= reason; if (task) task.reason ??= reason; if (root) root.reason ??= reason;
}
function retentionLog(value: Record<string, unknown>, emergency = false): void {
  try {
    const text = retentionControlled
      ? `[scripted-fixture-retention] ${JSON.stringify({ version: retentionVersion, sourceRef: retentionStage.sourceRef, ...value })}`
      : `[scripted-fixture-retention-UNSEALED] ${JSON.stringify({ mode: "UNSEALED", ...value })}`;
    const bytes = Buffer.byteLength(text) + 1;
    if (retentionStage.metadataBytes + bytes > 2_097_152 - (emergency ? 0 : 24_576)) {
      retentionProblem("metadata-budget-exceeded");
      if (!retentionStage.emergencyLogged) { retentionStage.emergencyLogged = true; retentionLog({ kind: retentionControlled ? "stage-final" : "observer-unavailable-unsealed", health: { complete: false, reason: "metadata-budget-exceeded" } }, true); }
      return;
    }
    retentionStage.metadataBytes += bytes; console.error(text);
  } catch { retentionProblem("status-unavailable"); }
}
function initializeRetention(): void {
  if (retentionStage.initialized) return;
  retentionStage.initialized = true;
  try {
    if (!retentionControlled) { retentionStage.tmpParent = retentionParentDirectory(realpathSync(tmpdir())); return; }
    const sha = process.env.PI_WEB_SCRIPTED_RETENTION_SOURCE_SHA256;
    if (!sha || !/^[a-f0-9]{64}$/.test(sha)) throw new Error("Source seal unavailable");
    retentionStage.sourceRef = Object.freeze({ sha256: sha, file: retentionFile });
    retentionStage.tmpParent = diagnosticDirectory(realpathSync(tmpdir()));
    const requested = process.env.PI_WEB_SCRIPTED_DIAGNOSTIC_PARENT;
    if (requested !== join(retentionStage.tmpParent.path, "held-gate-diagnostics")) throw new Error("Retention destination unavailable");
    retentionStage.directory = diagnosticDirectory(requested);
  } catch (error) { retentionProblem(`admission-${diagnosticErrorCode(error)}`); }
}
function rootMatches(root: RetentionRoot): void {
  if (!root.parent || !root.physical.path || root.physical.dev === null || root.physical.ino === null || root.physical.uid === null || root.physical.mode === null) throw new Error("Original root identity unavailable");
  revalidateRetentionParent(root.parent);
  const current = diagnosticDirectory(root.physical.path);
  if (dirname(current.path) !== root.parent.path || current.dev !== root.physical.dev || current.ino !== root.physical.ino
    || current.uid !== root.physical.uid || current.mode !== root.physical.mode) throw new Error("Original outer root changed");
}
function beginCanonicalAllocation(task: RetentionTask | undefined): RetentionRoot {
  retentionStage.allocationAttempts++;
  const ordinal = (task?.roots.length ?? 0) + 1;
  const root: RetentionRoot = { allocationId: `${task?.hash ?? "UNKNOWN"}-${ordinal}`, ordinal,
    physical: { path: null, dev: null, ino: null, uid: null, mode: null }, parent: null, control: Object.freeze({ state: "unavailable" }), disposition: "quarantined" };
  try {
    // Consistency only: origin relies on the reviewed original142 plus9 additive-case synchronous-allocation topology, NOT async-local tracking.
    if (!task || task.finalized || getCurrentTest() !== task.actual || task.actual.file.filepath !== retentionFile) throw new Error("Origin task unavailable");
    if (task.roots.length >= 2 || retentionStage.allocations.length >= 96) throw new Error("Allocation accounting overflow");
    task.roots.push(root); retentionStage.allocations.push(root);
  } catch (error) { retentionProblem(`allocation-accounting-${diagnosticErrorCode(error)}`, task, root); }
  return root; // untracked overflow is NEVER placed in generic roots[] or deleted
}
function observeCanonicalAllocation(task: RetentionTask | undefined, root: RetentionRoot, path: string, parent: string): void {
  root.physical.path = path; retentionStage.returnedPaths++;
  try {
    root.physical = diagnosticDirectory(path); root.parent = retentionParentDirectory(parent);
    const originalParent = root.parent;
    if (!retentionStage.tmpParent || dirname(path) !== parent || originalParent.path !== retentionStage.tmpParent.path
      || originalParent.dev !== retentionStage.tmpParent.dev || originalParent.ino !== retentionStage.tmpParent.ino || originalParent.uid !== retentionStage.tmpParent.uid || originalParent.mode !== retentionStage.tmpParent.mode) throw new Error("Allocation parent unknown");
  } catch (error) { retentionProblem(`allocation-measurement-${diagnosticErrorCode(error)}`, task, root); }
  if (retentionControlled) retentionLog({ kind: "allocation", taskId: task?.id ?? "UNKNOWN", taskHash: task?.hash ?? "UNKNOWN", root: { allocationId: root.allocationId, ordinal: root.ordinal,
    physical: root.physical, parent: root.parent, measurementUnknown: root.reason !== undefined, reason: root.reason } });
  else if (root.reason) retentionLog({ kind: "allocation-unknown-unsealed", path: root.physical.path, reason: root.reason });
}
function measuredDirectory(path: string, privateOwned: boolean): DiagnosticDirectory {
  const stat = lstatSync(path);
  if (path.length > 512 || /[\p{Cc}]/u.test(path) || realpathSync(path) !== path || !stat.isDirectory() || stat.isSymbolicLink()
    || (privateOwned && (stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o700))
    || ![stat.dev, stat.ino, stat.uid].every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error("Directory measurement refused");
  return Object.freeze({ path, dev: stat.dev, ino: stat.ino, uid: stat.uid, mode: stat.mode & 0o7777 });
}
function diagnosticDirectory(path: string): DiagnosticDirectory { return measuredDirectory(path, true); }
function retentionParentDirectory(path: string): DiagnosticDirectory { return measuredDirectory(path, retentionControlled); }
function revalidateRetentionParent(expected: DiagnosticDirectory): void {
  const actual = retentionParentDirectory(expected.path);
  if (actual.dev !== expected.dev || actual.ino !== expected.ino || actual.uid !== expected.uid || actual.mode !== expected.mode) throw new Error("Original parent changed");
}
function revalidateDiagnosticDirectory(expected: DiagnosticDirectory): void {
  const actual = diagnosticDirectory(expected.path);
  if (actual.dev !== expected.dev || actual.ino !== expected.ino || actual.uid !== expected.uid) throw new Error("Diagnostic directory changed");
}
function diagnosticErrorCode(error: unknown): string {
  const code: unknown = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" && ["ENOENT", "EEXIST", "EACCES", "EPERM", "EIO", "ENOSPC"].includes(code) ? code : "UNKNOWN";
}
beforeEach(context => {
  const previous = activeRetentionTask; activeRetentionTask = undefined;
  try {
    initializeRetention(); retentionStage.tasksSeen++;
    const id = context.task.id; const name = context.task.name; const suite = context.task.suite?.name ?? "ROOT";
    if (Buffer.byteLength(id) > 1024 || Buffer.byteLength(name) > 2048 || Buffer.byteLength(suite) > 2048) throw new Error("Task metadata bound");
    const hash = createHash("sha256").update(id, "utf8").digest("hex");
    const task: RetentionTask = { actual: context.task, id, hash, name, suite, roots: [], state: "unknown",
      startedAt: new Date().toISOString(), startedMono: process.hrtime.bigint(), finalized: false };
    try {
      if (previous || retentionStage.tasksSeen > canonicalUnitCaseCount || retentionStage.tasks.some(prior => prior.id === id || prior.hash === hash)
        || context.task.file.filepath !== retentionFile || context.task.concurrent || (context.task.repeats ?? 0) !== 0 || (context.task.result?.retryCount ?? 0) !== 0
        || (retentionControlled && process.env.PI_WEB_SCRIPTED_RETENTION_SOURCE_SHA256 !== retentionStage.sourceRef.sha256)) throw new Error("Finite task topology changed");
      if (retentionStage.tmpParent) revalidateRetentionParent(retentionStage.tmpParent);
      if (retentionStage.directory) revalidateDiagnosticDirectory(retentionStage.directory);
    } catch (error) { retentionProblem(`task-association-${diagnosticErrorCode(error)}`, task); }
    if (retentionStage.tasks.length < canonicalUnitCaseCount) retentionStage.tasks.push(task); else retentionProblem("task-cap-exceeded", task);
    activeRetentionTask = task;
  } catch { retentionProblem("task-observer-unavailable"); }
});
function publishRetentionLeaf(file: string, payload: unknown): DiagnosticPublication {
  const result: DiagnosticPublication = { file, publication: "unpublished", bytes: 0 }; let fd: number | undefined;
  try {
    const encoded = Buffer.from(JSON.stringify(payload)); result.bytes = encoded.length;
    if (!/^(?:task-[a-f0-9]{64}|stage-health)\.json$/.test(file) || encoded.length > 16_384
      || retentionStage.metadataBytes + encoded.length > 2_097_152 - (file === "stage-health.json" ? 8192 : 24_576)) throw new Error("Retention metadata bound");
    retentionStage.metadataBytes += encoded.length;
    const directory = retentionStage.directory; const parent = retentionStage.tmpParent;
    if (!directory || !parent) throw new Error("Retention destination unavailable");
    revalidateDiagnosticDirectory(parent); revalidateDiagnosticDirectory(directory);
    const path = join(directory.path, file);
    fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); result.publication = "created-unverified";
    writeFileSync(fd, encoded); fsyncSync(fd);
    const stat = fstatSync(fd); const named = lstatSync(path); const observed = Buffer.alloc(encoded.length);
    if (!stat.isFile() || stat.uid !== directory.uid || (stat.mode & 0o7777) !== 0o600 || stat.nlink !== 1 || stat.size !== encoded.length || !named.isFile() || named.isSymbolicLink()
      || stat.dev !== named.dev || stat.ino !== named.ino || stat.uid !== named.uid || stat.mode !== named.mode || stat.size !== named.size || named.nlink !== 1
      || readSync(fd, observed, 0, observed.length, 0) !== observed.length || !observed.equals(encoded)) throw new Error("Retention publication unverified");
    const closingFile = fd; fd = undefined; closeSync(closingFile);
    fd = openSync(directory.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const directoryStat = fstatSync(fd);
    if (!directoryStat.isDirectory() || directoryStat.dev !== directory.dev || directoryStat.ino !== directory.ino || directoryStat.uid !== directory.uid
      || (directoryStat.mode & 0o7777) !== directory.mode) throw new Error("Retention directory FD changed");
    fsyncSync(fd); const closingDirectory = fd; fd = undefined; closeSync(closingDirectory);
    revalidateDiagnosticDirectory(parent); revalidateDiagnosticDirectory(directory); result.publication = "complete";
  } catch (error) { result.reason = `receipt-${diagnosticErrorCode(error)}`; retentionProblem(result.reason); }
  finally { if (fd !== undefined) { try { closeSync(fd); } catch (error) { result.reason = `${result.reason ?? "receipt"}-close-${diagnosticErrorCode(error)}`; retentionProblem(result.reason); } } }
  return result;
}
function retentionHealth(task?: RetentionTask): { complete: boolean; reason?: string } {
  const reason = task?.reason ?? retentionStage.reason;
  return reason ? { complete: false, reason } : { complete: true };
}
function finalRootTuples(allocations: readonly RetentionRoot[]): Array<[string, RetentionRoot["disposition"], string | null]> {
  return allocations.map((root): [string, RetentionRoot["disposition"], string | null] => [root.allocationId, root.disposition, root.reason ?? null]);
}
function finalizeRetentionTask(context: TestContext): void {
  const task = retentionStage.tasks.find(candidate => candidate.actual === context.task);
  if (!task || task.finalized) { retentionProblem("task-finalization-unknown"); return; }
  task.state = context.task.result?.state === "pass" ? "pass" : context.task.result?.state === "fail" ? "fail" : "unknown";
  if (task.state === "unknown") retentionProblem("task-state-unknown", task);
  for (const root of task.roots) {
    try { rootMatches(root); } catch (error) { retentionProblem(`cleanup-identity-${diagnosticErrorCode(error)}`, task, root); }
  }
  const receiptRoots = task.roots.map(root => ({ allocationId: root.allocationId, ordinal: root.ordinal, physical: root.physical, parent: root.parent, control: root.control,
    retention: retentionHealth(task).complete ? task.state === "pass" ? "cleanup-eligible" : "retained" : "quarantined", ...(root.reason ? { reason: root.reason } : {}) }));
  if (task.roots.length || task.reason) {
    const publication = retentionControlled ? publishRetentionLeaf(`task-${task.hash}.json`, { version: retentionVersion, kind: "task-receipt", sourceRef: retentionStage.sourceRef,
      task: { id: task.id, hash: task.hash, name: task.name, suite: task.suite, state: task.state }, tmpParent: retentionStage.tmpParent,
      roots: receiptRoots, health: retentionHealth(task), interval: { taskStartedAt: task.startedAt, beforeCleanupAt: new Date().toISOString(), elapsedNs: String(process.hrtime.bigint() - task.startedMono) } }) : undefined;
    if (publication?.publication === "complete") retentionStage.verifiedReceipts++;
    for (const root of task.roots) {
      if ((retentionControlled && publication?.publication !== "complete") || !retentionHealth(task).complete) { root.disposition = "quarantined"; root.reason ??= publication?.reason ?? task.reason ?? retentionStage.reason; continue; }
      if (task.state === "fail") { root.disposition = "retained"; continue; }
      try {
        rootMatches(root); rmSync(root.physical.path!, { recursive: true, force: true });
        revalidateRetentionParent(root.parent!);
        try { lstatSync(root.physical.path!); throw new Error("Cleanup path still present"); }
        catch (error) { if (diagnosticErrorCode(error) !== "ENOENT") throw error; }
        root.disposition = "removed";
      } catch (error) { retentionProblem(`cleanup-${diagnosticErrorCode(error)}`, task, root); root.disposition = "quarantined"; }
    }
    if (retentionControlled) retentionLog({ kind: "task-final", taskId: task.id, taskHash: task.hash, publication, roots: finalRootTuples(task.roots), health: retentionHealth(task) });
    else if (task.state !== "pass" || !retentionHealth(task).complete) retentionLog({ kind: "task-final-unsealed", taskId: task.id,
      roots: task.roots.map(root => ({ path: root.physical.path, disposition: root.disposition, reason: root.reason })), health: retentionHealth(task) });
  }
  task.finalized = true; retentionStage.finalized++;
}
afterEach(context => {
  emitControlWaitProgress(context); // separately caught observer; failure cannot skip original retention/finally
  try { finalizeRetentionTask(context); }
  catch { retentionProblem("task-observer-unavailable"); }
  finally {
    try { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); }
    catch (error) { retentionProblem("unrelated-cleanup-error"); throw error; } // original cleanup error, not an observer error
    finally { activeRetentionTask = undefined; vi.unstubAllEnvs(); }
  }
});
afterAll(() => {
  if (!retentionControlled) {
    if (retentionStage.reason) retentionLog({ kind: "observer-unavailable-unsealed", health: retentionHealth() }, true);
    return; // ordinary output is never a v1 health artifact, archive claim or retirement proof
  }
  try {
    if (retentionStage.tasksSeen !== canonicalUnitCaseCount || retentionStage.finalized !== canonicalUnitCaseCount || retentionStage.allocations.length !== retentionStage.allocationAttempts
      || retentionStage.returnedPaths !== retentionStage.allocationAttempts) retentionProblem("stage-accounting-incomplete");
    const counts = { tasksSeen: retentionStage.tasksSeen, tasksFinalized: retentionStage.finalized, allocationAttempts: retentionStage.allocationAttempts,
      returnedPaths: retentionStage.returnedPaths, registeredRoots: retentionStage.allocations.length, verifiedTaskReceipts: retentionStage.verifiedReceipts,
      removedRoots: retentionStage.allocations.filter(root => root.disposition === "removed").length,
      retainedRoots: retentionStage.allocations.filter(root => root.disposition === "retained").length,
      quarantinedRoots: retentionStage.allocations.filter(root => root.disposition === "quarantined").length, metadataBytesBeforeStageHealth: retentionStage.metadataBytes };
    const publication = publishRetentionLeaf("stage-health.json", { version: retentionVersion, kind: "stage-health", sourceRef: retentionStage.sourceRef,
      tmpParent: retentionStage.tmpParent, health: retentionHealth(), counts, roots: finalRootTuples(retentionStage.allocations),
      interval: { stageStartedAt: retentionStage.startedAt, finalizedAt: new Date().toISOString(), elapsedNs: String(process.hrtime.bigint() - retentionStage.startedMono) } });
    retentionLog({ kind: "stage-final", publication, health: retentionHealth(), counts }, true); // AFTER_HOOKS, never worker retirement
  } catch { retentionProblem("stage-observer-unavailable"); retentionLog({ kind: "stage-final", health: retentionHealth() }, true); }
});
function fixture(scenario: Scenario = "plain", admit = true) {
  const task = activeRetentionTask; const parent = scriptedTempParent(); const record = beginCanonicalAllocation(task);
  let allocated: string;
  try { allocated = mkdtempSync(join(parent, "spu-")); }
  catch (error) {
    retentionProblem("allocation-return-unknown", task, record);
    retentionLog({ kind: "allocation", taskId: task?.id ?? "UNKNOWN", taskHash: task?.hash ?? "UNKNOWN", root: { allocationId: record.allocationId, ordinal: record.ordinal,
      physical: record.physical, parent: record.parent, measurementUnknown: true, reason: record.reason } });
    throw error; // unchanged original allocation error; unknown physical directory is never discovered/adopted
  }
  observeCanonicalAllocation(task, record, allocated, parent);
  const root = realpathSync(allocated);
  const control = ScriptedControl.create(root); const id = randomUUID(); control.bind(id, scenario);
  record.control = Object.freeze({ state: "available", nonce: control.nonce, sessionId: id, scenario });
  try {
    if (!task || !task.roots.includes(record) || !record.parent || record.physical.path !== root || record.physical.dev === null || record.physical.ino === null || record.physical.uid === null
      || record.physical.mode !== 0o700 || dirname(control.root) !== root || control.identity.uid !== record.physical.uid) throw new Error("Wait observation association unavailable");
    record.waitObservation = scriptedWaitObservation.register(retentionStage.waitObservationStage, record.allocationId,
      { root: control.root, nonce: control.nonce, dev: control.identity.dev, ino: control.identity.ino, uid: control.identity.uid });
    record.waitObservationUnavailable = !scriptedWaitObservation.bind(record.waitObservation, control);
  } catch { record.waitObservationUnavailable = true; }
  const bindWaitObservationOwner = (owner: ScriptedControl): void => {
    try { if (!scriptedWaitObservation.bind(record.waitObservation, owner)) record.waitObservationUnavailable = true; }
    catch { record.waitObservationUnavailable = true; }
  };
  if (admit) control.mark(id, 1, "input");
  return { root, control, id, stream: makeScriptedStream(control), armQuietRuntimePhase: () => armQuietRuntimePhase(task, record), bindWaitObservationOwner };
}
const model: Model<Api> = { provider: PROVIDER, id: MODEL, api: API, name: "Fixture", baseUrl: "https://scripted.invalid", input: ["text"], reasoning: false, contextWindow: 200_000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
function context(scenario: Scenario = "plain") {
  return normalizeContext({ messages: [{ role: "user", content: plans[scenario].input, timestamp: 1 }], tools: TOOLS.map(name => ({ name, description: "Synthetic", parameters: Type.Object({ value: Type.Literal("synthetic") }) })) });
}

// These are fixture UNIT tests. Direct calls/stubbed public registration are NOT SDK conformance.
describe("scripted transport unit protocol (not SDK loop conformance)", () => {
  it("registers a public provider and only the two pure tools through a typed public API pick", () => {
    const { control } = fixture();
    const providers: string[] = []; const tools: string[] = []; const events: string[] = [];
    const api: ScriptedRegistrationAPI = {
      registerProvider(name, config) { providers.push(name); expect(config.api).toBe(API); },
      registerTool(tool) { tools.push(tool.name); },
      on(event: string) { events.push(event); return () => undefined; },
      setActiveTools() {}, getActiveTools: () => [...TOOLS], getSessionName: () => "Fixture plain",
    };
    registerScriptedProvider(api, control);
    expect(providers).toEqual([PROVIDER]); expect(tools).toEqual([...TOOLS]);
    expect(events).toContain("input"); expect(events).toContain("session_start");
  });
  it("balances text events, retains mutable partial semantics and emits one terminal", async () => {
    const f = fixture(); const stream = f.stream(model, context(), { sessionId: f.id }); const events: AssistantMessageEvent[] = [];
    for await (const event of stream) events.push(event);
    expect(events.map(event => event.type)).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
    const final = await stream.result(); expect(final.stopReason).toBe("stop"); expect(final.content).toEqual([{ type: "text", text: plans.plain.final }]);
    expect(final.usage.totalTokens).toBe(0); expect(final.usage.cost.total).toBe(0);
    const first = events[0]; if (first?.type !== "start") throw new Error("Missing start"); expect(first.partial).toBe(final);
    // Do NOT assert historical empty blocks from a live mutable partial after completion.
    expect(f.control.busy(f.id)).toBe(false);
  });
  it("honors onPayload replacement and does not invent an HTTP response", async () => {
    const f = fixture(); const onResponse = vi.fn();
    const final = await f.stream(model, context(), { sessionId: f.id, onPayload: () => ({ text: "Replacement" }), onResponse }).result();
    expect(final.content).toEqual([{ type: "text", text: "Replacement" }]); expect(onResponse).not.toHaveBeenCalled();
  });
  it("refuses a malformed replacement without leaking arbitrary hook data", async () => {
    const f = fixture(); const result = await f.stream(model, context(), { sessionId: f.id, onPayload: () => ({ secret: "not-exported" }) }).result();
    expect(result.stopReason).toBe("error"); expect(result.errorMessage).toBe("fixture request refused");
  });
  it.each(["provider", "id", "api"] as const)("refuses wrong %s before request consumption", async key => {
    const f = fixture(); expect(() => assertFixtureModel({ ...model, [key]: "wrong" })).toThrow();
    expect((await f.stream({ ...model, [key]: "wrong" }, context(), { sessionId: f.id }).result()).stopReason).toBe("error");
    expect(f.control.has(f.id, 1, "request")).toBe(false);
  });
  it("refuses actual wrong active tools", async () => {
    const f = fixture(); expect(() => assertFixtureTools(["bash"])).toThrow();
    const wrong = normalizeContext({ messages: [{ role: "user", content: plans.plain.input, timestamp: 1 }], tools: [] });
    expect((await f.stream(model, wrong, { sessionId: f.id }).result()).stopReason).toBe("error"); expect(f.control.has(f.id, 1, "request")).toBe(false);
  });
  it("pre-aborted signals do not invoke the payload hook or consume an ordinal", async () => {
    const f = fixture(); const controller = new AbortController(); controller.abort(); const hook = vi.fn();
    expect((await f.stream(model, context(), { sessionId: f.id, signal: controller.signal, onPayload: hook }).result()).stopReason).toBe("aborted");
    expect(hook).not.toHaveBeenCalled(); expect(f.control.has(f.id, 1, "request")).toBe(false);
  });
  it("abort interrupts a held payload hook and exact-owner finally releases the lease", async () => {
    const f = fixture(); const controller = new AbortController();
    const stream = f.stream(model, context(), { sessionId: f.id, signal: controller.signal, onPayload: () => new Promise(() => undefined) });
    expect(f.control.busy(f.id)).toBe(true); controller.abort();
    expect((await stream.result()).stopReason).toBe("aborted"); expect(f.control.busy(f.id)).toBe(false);
  });
  it("counts a refused extra invocation independently of admitted ordinals", async () => {
    const f = fixture(); await f.stream(model, context(), { sessionId: f.id }).result();
    expect((await f.stream(model, context(), { sessionId: f.id }).result()).stopReason).toBe("error");
    expect(f.control.attempts().map(item => [item.sessionId, item.admitted, item.outcome])).toEqual([[f.id, 1, "done"], [f.id, null, "refused"]]);
    expect(f.control.has(f.id, 2, "request")).toBe(false); expect(f.control.attemptedCalls).toBe(2);
  });
  it("counts wrong-model and unknown-session invocations before admission", async () => {
    const f = fixture(); await f.stream({ ...model, api: "wrong" }, context(), { sessionId: f.id }).result();
    await f.stream(model, context(), { sessionId: "not-an-owned-session" }).result();
    expect(f.control.attempts().map(item => [item.sessionId, item.admitted, item.outcome])).toEqual([[f.id, null, "refused"], [null, null, "refused"]]);
  });
  it("late hook resolution after abort cannot resume or overwrite the terminal", async () => {
    const f = fixture(); const controller = new AbortController(); let resolveHook: (value: unknown) => void = () => { throw new Error("Hook not installed"); };
    const stream = f.stream(model, context(), { sessionId: f.id, signal: controller.signal, onPayload: () => new Promise(resolve => { resolveHook = resolve; }) });
    controller.abort(); const final = await stream.result(); resolveHook({ text: "forbidden late tail" }); await Promise.resolve();
    const events: AssistantMessageEvent[] = []; for await (const event of stream) events.push(event);
    expect(events.map(event => event.type)).toEqual(["error"]); expect(final.stopReason).toBe("aborted"); expect(final.content).toEqual([]);
    expect(f.control.has(f.id, 1, "done")).toBe(false); expect(f.control.busy(f.id)).toBe(false); expect(f.control.attempts()[0]?.outcome).toBe("aborted");
  });
  it("refuses synchronous reentry without consuming the owner's ordinal", async () => {
    const f = fixture("stream"); const first = f.stream(model, context("stream"), { sessionId: f.id });
    const overlap = f.stream(model, context("stream"), { sessionId: f.id });
    expect((await overlap.result()).stopReason).toBe("error");
    await f.control.waitMarker(f.id, 1, "prefix"); f.control.release(f.id, 1, "model"); expect((await first.result()).stopReason).toBe("stop");
    expect(f.control.has(f.id, 2, "request")).toBe(false);
    expect(f.control.attempts().map(item => item.outcome)).toEqual(["done", "refused"]);
  });
  it("gates Unicode tail on explicit release, not pacing", async () => {
    const f = fixture("stream"); const stream = f.stream(model, context("stream"), { sessionId: f.id });
    await f.control.waitMarker(f.id, 1, "prefix"); expect(f.control.has(f.id, 1, "done")).toBe(false);
    f.control.release(f.id, 1, "model"); expect((await stream.result()).content).toEqual([{ type: "text", text: plans.stream.final }]);
  });
  it.each(["legacyAbort", "slowTask"] as const)("legacy finite %s input retains the real model gate", async scenario => {
    const f = fixture(scenario); const controller = new AbortController();
    const stream = f.stream(model, context(scenario), { sessionId: f.id, signal: controller.signal });
    await f.control.waitMarker(f.id, 1, "prefix");
    expect(f.control.has(f.id, 1, "done")).toBe(false);
    controller.abort();
    expect((await stream.result()).content).toEqual([{ type: "text", text: "Prefix — " }]);
    expect(f.control.attempts().map(item => item.outcome)).toEqual(["aborted"]);
  });
  it("legacy markdown plan emits the exact pinned mock payload through model transport", async () => {
    // Pure finite context records, not an SDK/history producer. Keep the existing
    // unit/task/root cardinality; validate negatives before the existing transport unit.
    const user = { role: "user", content: [{ type: "text", text: "please return markdown" }], timestamp: 1 };
    expect(() => assertGenericMarkdownContext(context("markdown").messages, 1)).not.toThrow();
    expect(() => assertGenericMarkdownContext([{ role: "user", content: "please return markdown", timestamp: 1 }], 1)).not.toThrow();
    const invalid: unknown[][] = [[], [user, user], [user, { role: "assistant", content: [] }],
      [user, { role: "toolResult", content: [] }], [{ ...user, content: " please return markdown" }],
      [{ ...user, content: "please return markdown " }], [{ ...user, content: "different" }],
      [{ ...user, content: [...user.content, { type: "image", data: "invalid", mimeType: "image/png" }] }],
      [{ ...user, content: [{ type: "text", text: "please return " }, { type: "text", text: "markdown" }] }]];
    for (const records of invalid) expect(() => assertGenericMarkdownContext(records as Parameters<typeof assertGenericMarkdownContext>[0], 1)).toThrow();
    for (const ordinal of [0, 2, NaN, 1.5]) expect(() => assertGenericMarkdownContext(context("markdown").messages, ordinal)).toThrow();
    const f = fixture("markdown");
    const final = await f.stream(model, context("markdown"), { sessionId: f.id }).result();
    expect(final.stopReason).toBe("stop");
    expect(final.content).toEqual([{ type: "text", text: "Here is **bold** markdown.\n\n- one\n- two\n\n```ts\nconst answer = 42;\n```" }]);
    expect(f.control.attempts().map(item => item.outcome)).toEqual(["done"]);
    expect(f.control.has(f.id, 1, "context")).toBe(true);
  });
  it("cancels a held gate without tail or successful terminal", async () => {
    const f = fixture("abort"); const controller = new AbortController(); const stream = f.stream(model, context("abort"), { sessionId: f.id, signal: controller.signal });
    await f.control.waitMarker(f.id, 1, "prefix"); controller.abort(); const result = await stream.result();
    expect(result.stopReason).toBe("aborted"); expect(result.content).toEqual([{ type: "text", text: "Prefix — " }]);
    expect(f.control.has(f.id, 1, "done")).toBe(false); expect(() => f.control.release(f.id, 1, "model")).toThrow();
  });
  it("refuses exhausted ordinals and cold controller replay", async () => {
    const f = fixture(); await f.stream(model, context(), { sessionId: f.id }).result(); expect(() => f.control.acquire(f.id)).toThrow();
    const cold = new ScriptedControl(f.control.root, f.control.nonce, f.control.identity); expect(() => cold.acquire(f.id)).toThrow(); expect(cold.busy(f.id)).toBe(false);
  });
  it("isolates receipt-writer failure to that root", async () => {
    const bad = fixture(); const good = fixture();
    writeFileSync(join(bad.control.root, `${bad.id}.1.request.json`), "occupied", { flag: "wx", mode: 0o600 });
    expect((await bad.stream(model, context(), { sessionId: bad.id }).result()).stopReason).toBe("error");
    expect(bad.control.busy(bad.id)).toBe(false); expect((await good.stream(model, context(), { sessionId: good.id }).result()).stopReason).toBe("stop");
  });
});

describe("runtime-family finite role/held transport UNIT guards (not UI/SDK lifecycle)", () => {
  it.each([["slowBackground", "slow background task"], ["quietBackground", "slow quiet runtime background task"], ["quietForeground", "slow quiet runtime foreground task"]] as const)("%s admits exact seeded context then holds BEFORE body text at ordinal2", async (scenario, bodyInput) => {
    const f = fixture(scenario, false); const plan = seededPlan(scenario); if (!plan) throw new Error("Missing finite seeded plan");
    expect(plan.bodyInput).toBe(bodyInput); expect(plan.bodyFinal).toBe("Mock response.");
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => f.control.binding(f.id).name };
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
    const admit = (value: string) => fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text: value }, ctx);
    expect(admit(plan.bodyInput)).toEqual({ action: "handled" }); expect(f.control.has(f.id, 1, "input")).toBe(false);
    expect(admit(plan.seedInput)).toEqual({ action: "continue" });
    const seedContext = normalizeContext({ messages: [{ role: "user", content: plan.seedInput, timestamp: 1 }], tools: TOOLS.map(name => ({ name, description: "Synthetic", parameters: Type.Object({ value: Type.Literal("synthetic") }) })) });
    const seed = await f.stream(model, seedContext, { sessionId: f.id }).result();
    expect(seed.stopReason).toBe("stop"); expect(seed.content).toEqual([{ type: "text", text: plan.seedFinal }]);
    expect(() => f.control.release(f.id, 1, "model")).toThrow("Gate not in immutable plan");
    expect(admit(`${plan.bodyInput}!`)).toEqual({ action: "handled" }); expect(f.control.has(f.id, 2, "input")).toBe(false);
    expect(admit(plan.bodyInput)).toEqual({ action: "continue" });
    const messages = [...seedContext.messages, seed, { role: "user" as const, content: plan.bodyInput, timestamp: 2 }];
    expect(() => assertSeededContext([...seedContext.messages, { ...seed, stopReason: "aborted" }, messages.at(-1)!], 2, scenario)).toThrow();
    expect(() => assertSeededContext([...seedContext.messages, { ...seed, api: "wrong" }, messages.at(-1)!], 2, scenario)).toThrow();
    const stream = f.stream(model, normalizeContext({ messages }), { sessionId: f.id });
    await f.control.waitMarker(f.id, 2, "held");
    expect(f.control.has(f.id, 2, "context")).toBe(true); expect(f.control.has(f.id, 2, "prefix")).toBe(false); expect(f.control.has(f.id, 2, "done")).toBe(false);
    f.control.release(f.id, 2, "model"); const events: AssistantMessageEvent[] = []; for await (const event of stream) events.push(event);
    expect(events.map(event => event.type)).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
    expect((await stream.result()).content).toEqual([{ type: "text", text: "Mock response." }]);
    expect(f.control.attempts().map(item => [item.admitted, item.outcome])).toEqual([[1, "done"], [2, "done"]]);
    expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
  });
  it("quietRuntime holds one actual request before text and aborts without a fabricated prefix/final", async () => {
    expect(plans.quietRuntime.input).toBe("quiet runtime");
    const f = fixture("quietRuntime"); const controller = new AbortController(); const stream = f.stream(model, context("quietRuntime"), { sessionId: f.id, signal: controller.signal });
    const recordPhase = f.armQuietRuntimePhase();
    await f.control.waitMarker(f.id, 1, "held"); recordPhase("held-await-continuation-reached"); expect(f.control.has(f.id, 1, "prefix")).toBe(false);
    controller.abort(); recordPhase("abort-call-returned"); const final = await stream.result(); const events: AssistantMessageEvent[] = []; for await (const event of stream) events.push(event);
    expect(events.map(event => event.type)).toEqual(["start", "error"]); expect(final.stopReason).toBe("aborted"); expect(final.content).toEqual([]);
    expect(f.control.attempts().map(item => [item.admitted, item.outcome])).toEqual([[1, "aborted"]]);
  });
  it("budgetRegression is one immediate exact ordinary final with no held gate", async () => {
    const f = fixture("budgetRegression"); const final = await f.stream(model, context("budgetRegression"), { sessionId: f.id }).result();
    expect(plans.budgetRegression.input).toBe("budget regression"); expect(final.content).toEqual([{ type: "text", text: "Mock response." }]);
    expect(f.control.has(f.id, 1, "held")).toBe(false); expect(() => f.control.release(f.id, 1, "model")).toThrow("Gate not in immutable plan");
    expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
    expect(inputForRequest("tool", 1)).toBe(inputForRequest("tool", 2)); // actual tool loop still has ONE user input
  });
  it("finite role labels are bound once, verified on read/input and do not change default callers", () => {
    const f = fixture("plain", false); expect(f.control.binding(f.id).name).toBe("Fixture plain");
    const id = randomUUID(); const bound = f.control.bind(id, "quietRuntime", "current");
    expect(bound.name).toBe("Current mock session"); expect(f.control.binding(id)).toEqual(bound);
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => id } };
    const input = { type: "input" as const, source: "rpc" as const, text: plans.quietRuntime.input };
    expect(fixtureInputGuard({ getActiveTools: () => [...TOOLS], getSessionName: () => "Fixture quietRuntime" }, f.control, input, ctx)).toEqual({ action: "handled" });
    expect(fixtureInputGuard({ getActiveTools: () => [...TOOLS], getSessionName: () => roleNames.current }, f.control, input, ctx)).toEqual({ action: "continue" });
    const older = f.control.bind(randomUUID(), "routingOlder", "older"); expect(older.name).toBe("Older mock session");
    expect(() => Reflect.apply(f.control.bind, f.control, [randomUUID(), "plain", "arbitrary"])).toThrow("Unknown finite role");
    writeFileSync(join(f.control.root, `${id}.binding.json`), JSON.stringify({ ...bound, name: "Fixture quietRuntime" }));
    expect(() => f.control.binding(id)).toThrow("Invalid session binding");
  });
});

describe("owned browser metadata header/CAS UNIT compatibility (no browser)", () => {
  function metadataPage(initialized = false, conflicts = 0) {
    let revision = 7;
    const get = vi.fn(async (_url: string, _options?: unknown) => ({ ok: () => true, status: () => 200, json: async () => ({ sessionUiState: { revision: revision++, initialized } }) }));
    const patch = vi.fn(async (_url: string, _options?: unknown) => ({ status: () => conflicts-- > 0 ? 409 : 200, ok: () => true, text: async () => "ok" }));
    return { page: { request: { get, patch } } as unknown as Page, get, patch };
  }
  it("browser-global identity has NO client-id override; normal helper mutations retain explicit origin/intent", () => {
    expect(scriptedBrowserHeaders).toEqual({ "x-scripted-fixture-user": "synthetic-owner" });
    const headers = scriptedMutationHeaders("http://127.0.0.1:12345");
    expect(headers).toMatchObject({ Origin: "http://127.0.0.1:12345", "x-pi-web-client-id": "scripted-fixture-client", "x-pi-web-test-client-intent": "playwright-test" });
    expect(() => scriptedMutationHeaders("http://example.com")).toThrow("Owned mutation origin refused");
  });
  it("legacy relative GET/PATCH CAS retains all revision/initialize semantics without added headers", async () => {
    const f = metadataPage(); const fields = { pinnedSessions: [{ id: "legacy-role" }] };
    await seedSessionUiState(f.page, fields);
    expect(f.get.mock.calls).toEqual([["/api/session-ui-state"]]);
    expect(f.patch.mock.calls).toEqual([["/api/session-ui-state", { data: { ...fields, expectedRevision: 7, initialize: true } }]]);
  });
  it("owned-origin branch uses same CAS loop and explicit authenticated mutation headers", async () => {
    const f = metadataPage(true, 1); const origin = "http://127.0.0.1:12345"; const headers = scriptedMutationHeaders(origin);
    await seedSessionUiState(f.page, { pinnedSessions: [] }, { ownedOrigin: origin, mutationHeaders: headers });
    expect(f.get.mock.calls).toEqual([[`${origin}/api/session-ui-state`, { headers }], [`${origin}/api/session-ui-state`, { headers }]]);
    expect(f.patch.mock.calls).toEqual([
      [`${origin}/api/session-ui-state`, { headers, data: { pinnedSessions: [], expectedRevision: 7 } }],
      [`${origin}/api/session-ui-state`, { headers, data: { pinnedSessions: [], expectedRevision: 8 } }],
    ]);
  });
  it("owned empty pins commits initialized metadata before navigation without forcing an initialized store", async () => {
    const f = metadataPage(false); const origin = "http://127.0.0.1:12345"; const headers = scriptedMutationHeaders(origin);
    await seedSessionUiState(f.page, { pinnedSessions: [] }, { ownedOrigin: origin, mutationHeaders: headers });
    expect(f.patch.mock.calls).toEqual([[`${origin}/api/session-ui-state`, { headers, data: { pinnedSessions: [], expectedRevision: 7, initialize: true } }]]);
  });
  it("four conflicts still throw rather than retrying or weakening the original CAS guard", async () => {
    const f = metadataPage(false, 4);
    await expect(seedSessionUiState(f.page, {})).rejects.toThrow("four consecutive revision conflicts in isolated mock fixture");
    expect(f.get).toHaveBeenCalledTimes(4); expect(f.patch).toHaveBeenCalledTimes(4);
  });
});

describe("finite HTML/Mermaid transport UNIT payloads (not renderer proof)", () => {
  it.each([
    ["htmlInteractive", "please return html preview", "Interactive result:\n\n```html-preview\n<style>body{margin:8px}.widget{display:inline-block;width:240px;background:#eef;padding:8px}#more{height:180px}</style><div class=\"widget\"><button onclick=\"more.hidden=!more.hidden\">Toggle</button><span id=\"ran\">waiting</span><div id=\"more\" hidden></div></div><script>ran.textContent='script ran'</script>\n```"],
    ["htmlStable", "please return stable html preview", "Stable previews:\n\n```html-preview\n<style>html,body{margin:0}.full{box-sizing:border-box;width:100%;padding:12px;background:#eef}</style><div class=\"full\">Full-width preview</div>\n```\n\n```html-preview\nBare preview text\n```"],
    ["mermaidValid", "please return mermaid", "Here is a Mermaid diagram:\n\n```mermaid\ngraph TD\n  A[Default dark node] --> B[Pastel node]\n  style B fill:#dbeafe\n```"],
    ["mermaidInvalid", "please return invalid mermaid", "Here is an invalid Mermaid diagram:\n\n```mermaid\ngraph TD\n  A --> B\n  A -->\n```"],
  ] as const)("%s retains exact pinned input/output through the canonical text transport", async (scenario, input, expected) => {
    const f = fixture(scenario, false);
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => f.control.binding(f.id).name };
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
    expect(fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text: `${input}!` }, ctx)).toEqual({ action: "handled" });
    expect(f.control.has(f.id, 1, "input")).toBe(false);
    expect(plans[scenario].input).toBe(input);
    expect(fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text: input }, ctx)).toEqual({ action: "continue" });
    const stream = f.stream(model, context(scenario), { sessionId: f.id }); const events: AssistantMessageEvent[] = [];
    for await (const event of stream) events.push(event);
    const final = await stream.result(); expect(final.stopReason).toBe("stop"); expect(final.content).toEqual([{ type: "text", text: expected }]);
    expect(events.map(event => event.type)).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
    expect(f.control.attempts().map(item => ({ admitted: item.admitted, outcome: item.outcome }))).toEqual([{ admitted: 1, outcome: "done" }]);
    expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
    expect(() => f.control.release(f.id, 1, "model")).toThrow("Gate not in immutable plan");
  });
});

describe("thinking-card public transport UNIT guards (not SDK lifecycle)", () => {
  it("holds after two thinking deltas, preserves mutable partial and exact final block order", async () => {
    const f = fixture("thinkingCard"); const stream = f.stream(model, context("thinkingCard"), { sessionId: f.id });
    const events: AssistantMessageEvent[] = []; let thoughtDeltas = 0;
    for await (const event of stream) {
      events.push(event);
      if (event.type === "thinking_delta" && ++thoughtDeltas === 2) {
        expect(event.partial.content).toEqual([{ type: "thinking", thinking: plans.thinkingCard.heading + plans.thinkingCard.body }]);
        expect(f.control.has(f.id, 1, "thinking-prefix")).toBe(true);
        expect(f.control.has(f.id, 1, "done")).toBe(false);
        f.control.release(f.id, 1, "model");
      }
    }
    expect(events.map(event => event.type)).toEqual(["start", "thinking_start", "thinking_delta", "thinking_delta", "thinking_end", "text_start", "text_delta", "text_end", "done"]);
    expect(events.filter(event => event.type === "thinking_delta").map(event => event.delta)).toEqual([plans.thinkingCard.heading, plans.thinkingCard.body]);
    expect(events.filter(event => event.type === "thinking_start" || event.type === "thinking_delta" || event.type === "thinking_end").map(event => event.contentIndex)).toEqual([0, 0, 0, 0]);
    expect(events.filter(event => event.type === "text_start" || event.type === "text_delta" || event.type === "text_end").map(event => event.contentIndex)).toEqual([1, 1, 1]);
    const final = await stream.result(); expect(final.stopReason).toBe("stop");
    expect(final.content).toEqual([{ type: "thinking", thinking: "**Inspecting request**\n\nFirst I will inspect the request and decide what to answer." }, { type: "text", text: "Final answer after thinking." }]);
    const start = events[0]; if (start?.type !== "start") throw new Error("Missing actual transport start");
    expect(start.partial).toBe(final); expect(f.control.attempts().map(item => item.outcome)).toEqual(["done"]);
  });
  it("refuses early/wrong-ordinal/tool gates and closes open thinking on genuine abort without final text", async () => {
    const f = fixture("thinkingCard");
    expect(() => f.control.release(f.id, 1, "model")).toThrow("early or retired");
    expect(() => f.control.release(f.id, 2, "model")).toThrow("Gate not in immutable plan");
    expect(() => f.control.release(f.id, 1, "tool")).toThrow("Gate not in immutable plan");
    const controller = new AbortController(); const stream = f.stream(model, context("thinkingCard"), { sessionId: f.id, signal: controller.signal });
    await f.control.waitMarker(f.id, 1, "thinking-prefix"); controller.abort();
    const final = await stream.result(); const events: AssistantMessageEvent[] = []; for await (const event of stream) events.push(event);
    expect(events.map(event => event.type)).toEqual(["start", "thinking_start", "thinking_delta", "thinking_delta", "thinking_end", "error"]);
    expect(final.stopReason).toBe("aborted");
    expect(final.content).toEqual([{ type: "thinking", thinking: plans.thinkingCard.heading + plans.thinkingCard.body }]);
    expect(f.control.has(f.id, 1, "done")).toBe(false); expect(f.control.busy(f.id)).toBe(false);
    expect(f.control.attempts().map(item => item.outcome)).toEqual(["aborted"]);
    expect(() => f.control.release(f.id, 1, "model")).toThrow("early or retired");
  });
});

// Host injection isolates these pure tests; production always uses actual globalThis.
describe("guarded host-owner registry UNIT protocol (not SDK loader execution)", () => {
  const slotKey = Symbol.for("pi-web.owned-scripted-control.v1");
  const ownerKey = Symbol.for("pi-web.owned-scripted-control-owner.v1");
  function environment(control: ScriptedControl): void {
    vi.stubEnv("PI_WEB_SCRIPTED_PROVIDER", "owned-fixture-v1"); vi.stubEnv("PI_WEB_SCRIPTED_ROOT", control.root); vi.stubEnv("PI_WEB_SCRIPTED_NONCE", control.nonce);
    vi.stubEnv("PI_WEB_SCRIPTED_DEV", String(control.identity.dev)); vi.stubEnv("PI_WEB_SCRIPTED_INO", String(control.identity.ino)); vi.stubEnv("PI_WEB_SCRIPTED_UID", String(control.identity.uid));
  }
  function admitted() {
    const f = fixture("routingRoot", false); environment(f.control); const host = {};
    const lookup = createScriptedControlLookup(host); const owner = lookup();
    f.bindWaitObservationOwner(owner); // ORIGINAL admitted lookup reference, not an extra lookup or cold owner
    return { ...f, host, lookup, owner };
  }
  function slot(host: object): unknown { return Object.getOwnPropertyDescriptor(host, slotKey)?.value; }
  function install(host: object, value: unknown): void { Object.defineProperty(host, slotKey, { value, writable: false, configurable: false, enumerable: false }); }
  function envelope(f: ReturnType<typeof admitted>, owner: unknown): object {
    return Object.freeze({ version: "owned-scripted-control-v1", root: f.owner.root, nonce: f.owner.nonce, ...f.owner.identity, deadline: f.owner.deadline, owner });
  }
  function journalSnapshot(root: string) {
    return readdirSync(root).filter(name => name !== "manifest.json").sort().map(name => [name, readFileSync(join(root, name), "utf8")]);
  }
  function rejectWithoutMutation(f: ReturnType<typeof admitted>, host: object, expected?: string): void {
    const originalSlot = slot(f.host); const examinedSlot = slot(host); const receipts = journalSnapshot(f.owner.root);
    expect(createScriptedControlLookup(host)).toThrow(expected);
    expect(slot(f.host)).toBe(originalSlot); expect(slot(host)).toBe(examinedSlot); expect(journalSnapshot(f.owner.root)).toEqual(receipts);
  }
  function registration(owner: ScriptedControl) {
    let captured: Parameters<ScriptedRegistrationAPI["registerProvider"]>[1] | undefined;
    const api: ScriptedRegistrationAPI = { registerProvider(_name, config) { captured = config; }, registerTool() {}, on() { return () => undefined; }, setActiveTools() {}, getActiveTools: () => [...TOOLS], getSessionName: () => undefined };
    registerScriptedProvider(api, owner);
    return {
      input(id: string, value: string) {
        return fixtureInputGuard({ getActiveTools: () => [...TOOLS], getSessionName: () => owner.binding(id).name }, owner,
          { type: "input", source: "rpc", text: value }, { model, isIdle: () => true, sessionManager: { getSessionId: () => id } });
      },
      stream(...args: Parameters<ReturnType<typeof makeScriptedStream>>) {
        if (!captured?.streamSimple) throw new Error("Public stream registration missing");
        return captured.streamSimple(...args);
      },
    };
  }
  it("independent environment lookup/registration wrappers retain ONE owner across root1, older1 and root2", async () => {
    const f = admitted(); const lookupA = createScriptedControlLookup(f.host); const lookupB = createScriptedControlLookup(f.host);
    const a = lookupA(); const first = registration(a);
    expect(first.input(f.id, plans.routingRoot.input)).toEqual({ action: "continue" });
    const seed = await first.stream(model, context("routingRoot"), { sessionId: f.id }).result();
    expect(seed.stopReason).toBe("stop");
    const b = lookupB(); expect(b).toBe(a); expect(b.attemptedCalls).toBe(1);
    const older = randomUUID(); b.bind(older, "routingOlder"); const second = registration(b);
    expect(second.input(older, plans.routingOlder.input)).toEqual({ action: "continue" });
    expect((await second.stream(model, context("routingOlder"), { sessionId: older }).result()).stopReason).toBe("stop");
    const cold = new ScriptedControl(a.root, a.nonce, a.identity);
    expect(() => cold.acquire(f.id)).toThrow(); // NEW owner still cannot adopt root's ordinal progression
    expect(cold.has(f.id, 2, "request")).toBe(false);
    expect(first.input(f.id, plans.routingRoot.secondInput)).toEqual({ action: "continue" });
    const retained = normalizeContext({ messages: [...context("routingRoot").messages, seed, { role: "user", content: plans.routingRoot.secondInput, timestamp: 2 }] });
    const controller = new AbortController(); const stream = second.stream(model, retained, { sessionId: f.id, signal: controller.signal });
    await b.waitMarker(f.id, 2, "prefix"); expect(b.has(f.id, 2, "context")).toBe(true); controller.abort();
    expect((await stream.result()).stopReason).toBe("aborted");
    expect(a.attemptedCalls).toBe(3);
    expect(a.attempts().map(item => ({ sessionId: item.sessionId, admitted: item.admitted, outcome: item.outcome }))).toEqual([
      { sessionId: f.id, admitted: 1, outcome: "done" }, { sessionId: older, admitted: 1, outcome: "done" }, { sessionId: f.id, admitted: 2, outcome: "aborted" },
    ]);
  });
  it("a second lookup retains the exact busy authority and cannot overlap its held lease", async () => {
    const f = admitted(); const held = f.owner.acquire(f.id); const b = createScriptedControlLookup(f.host)();
    expect(b).toBe(f.owner); expect(b.busy(f.id)).toBe(true); expect(() => b.acquire(f.id)).toThrow("Overlapping fixture request");
    held.release(); expect(b.busy(f.id)).toBe(false);
  });
  it.each(["PI_WEB_SCRIPTED_NONCE", "PI_WEB_SCRIPTED_DEV", "PI_WEB_SCRIPTED_INO", "PI_WEB_SCRIPTED_UID"] as const)("revalidates exact %s on cached hits without replacing owner or receipts", key => {
    const f = admitted(); const before = slot(f.host); const files = readdirSync(f.owner.root).sort();
    vi.stubEnv(key, key === "PI_WEB_SCRIPTED_NONCE" ? randomUUID() : String(Number(process.env[key]) + 1));
    expect(f.lookup).toThrow(); expect(slot(f.host)).toBe(before); expect(readdirSync(f.owner.root).sort()).toEqual(files);
  });
  it("rejects changed opt-in and a second valid root without resetting the original slot", () => {
    const f = admitted(); const before = slot(f.host);
    vi.stubEnv("PI_WEB_SCRIPTED_PROVIDER", ""); expect(f.lookup).toThrow("Fixture opt-in missing");
    const other = fixture(); environment(other.control); expect(f.lookup).toThrow("registry identity mismatch"); expect(slot(f.host)).toBe(before);
  });
  it("rejects physical root replacement and retains the original slot", () => {
    const f = admitted(); const before = slot(f.host);
    renameSync(f.owner.root, `${f.owner.root}.retired`); mkdirSync(f.owner.root, { mode: 0o700 });
    expect(f.lookup).toThrow("root identity/mode mismatch"); expect(slot(f.host)).toBe(before);
  });
  it("rejects changed root mode on cached lookup", () => {
    const f = admitted(); const before = slot(f.host);
    // Only this owned UNIT temp directory, never maintained source or user resources.
    try { chmodSync(f.owner.root, 0o755); expect(f.lookup).toThrow("root identity/mode mismatch"); expect(slot(f.host)).toBe(before); }
    finally { chmodSync(f.owner.root, 0o700); }
  });
  it.each(["version", "nonce", "dev", "ino", "uid", "deadline"] as const)("revalidates manifest %s on every cached hit", key => {
    const f = admitted(); const before = slot(f.host);
    const manifest: Record<string, unknown> = { version: 1, nonce: f.owner.nonce, ...f.owner.identity, deadline: f.owner.deadline };
    manifest[key] = key === "nonce" ? randomUUID() : Number(manifest[key]) + 1;
    writeFileSync(join(f.owner.root, "manifest.json"), JSON.stringify(manifest));
    expect(f.lookup).toThrow("Control admission expired/changed"); expect(slot(f.host)).toBe(before);
  });
  it("rejects expired initial admission without installing a slot", () => {
    const f = fixture(); environment(f.control); const host = {};
    writeFileSync(join(f.control.root, "manifest.json"), JSON.stringify({ version: 1, nonce: f.control.nonce, ...f.control.identity, deadline: Date.now() - 1 }));
    expect(createScriptedControlLookup(host)).toThrow("Control admission expired/changed"); expect(slot(host)).toBeUndefined();
  });
  it("rejects expiry on a genuine cached hit without resetting its owner", () => {
    const f = admitted(); const before = slot(f.host); const now = vi.spyOn(Date, "now").mockReturnValue(f.owner.deadline + 1);
    try { expect(f.lookup).toThrow("Control admission expired/changed"); expect(slot(f.host)).toBe(before); }
    finally { now.mockRestore(); }
  });
  it.each(["unknown-version", "accessor", "mutable", "inherited"] as const)("rejects %s host-slot shape without executing getters", variant => {
    const f = admitted(); const host = {}; const spy = vi.fn();
    if (variant === "accessor") Object.defineProperty(host, slotKey, { get: spy });
    else if (variant === "mutable") Object.defineProperty(host, slotKey, { value: slot(f.host), writable: true });
    else if (variant === "inherited") Object.setPrototypeOf(host, { [slotKey]: slot(f.host) });
    else install(host, Object.freeze({ version: "unknown" }));
    expect(createScriptedControlLookup(host)).toThrow(); expect(spy).not.toHaveBeenCalled();
  });
  it("rejects valid outer slot with plain fake owner/no-op admission without calling it", () => {
    const f = admitted(); const spy = vi.fn(); const fake = { root: f.owner.root, nonce: f.owner.nonce, identity: f.owner.identity, deadline: f.owner.deadline, assertAdmission: spy };
    const host = {}; install(host, envelope(f, fake)); const before = slot(host);
    rejectWithoutMutation(f, host); expect(spy).not.toHaveBeenCalled(); expect(slot(host)).toBe(before);
  });
  it.each(["root", "identity", "assertAdmission", "owner-protocol"] as const)("rejects inner owner %s accessor before getter execution", key => {
    const f = admitted(); const spy = vi.fn(); const descriptors = Object.getOwnPropertyDescriptors(f.owner);
    const selected = key === "owner-protocol" ? ownerKey : key;
    // Clone the original descriptors without invoking the malicious getter.
    const fake = Object.create(Object.getPrototypeOf(f.owner));
    for (const entry of Reflect.ownKeys(descriptors)) if (entry !== selected) Object.defineProperty(fake, entry, Object.getOwnPropertyDescriptor(descriptors, entry)!.value);
    Object.defineProperty(fake, selected, { get: spy });
    const host = {}; install(host, envelope(f, fake)); rejectWithoutMutation(f, host); expect(spy).not.toHaveBeenCalled();
  });
  it("rejects unsupported inner owner protocol versions without invoking a verifier", () => {
    const f = admitted(); const spy = vi.fn(); const fake = Object.create(Object.getPrototypeOf(f.owner));
    const descriptors = Object.getOwnPropertyDescriptors(f.owner);
    for (const key of Reflect.ownKeys(descriptors)) if (key !== ownerKey) Object.defineProperty(fake, key, Object.getOwnPropertyDescriptor(descriptors, key)!.value);
    Object.defineProperty(fake, ownerKey, { value: Object.freeze({ version: "unknown", verify: spy }) });
    const host = {}; install(host, envelope(f, fake)); rejectWithoutMutation(f, host, "protocol version/verifier"); expect(spy).not.toHaveBeenCalled();
  });
  it("rejects copied genuine protocol on a distinct same-prototype owner", () => {
    const f = admitted(); const fake = Object.create(Object.getPrototypeOf(f.owner), Object.getOwnPropertyDescriptors(f.owner));
    const host = {}; install(host, envelope(f, fake)); const before = slot(host);
    rejectWithoutMutation(f, host, "Copied/replaced scripted owner protocol"); expect(slot(host)).toBe(before);
  });
  it("rejects inherited owner/identity data and inherited protocol rather than reading fallback fields", () => {
    const f = admitted();
    const descriptors = Object.getOwnPropertyDescriptors(f.owner);
    const inheritedIdentity = Object.create(Object.getPrototypeOf(f.owner));
    const inheritedProtocol = Object.create(Object.create(Object.getPrototypeOf(f.owner), { [ownerKey]: Object.getOwnPropertyDescriptor(f.owner, ownerKey)! }));
    for (const key of Reflect.ownKeys(descriptors)) {
      const descriptor = Object.getOwnPropertyDescriptor(descriptors, key)!.value as PropertyDescriptor;
      if (key !== "identity") Object.defineProperty(inheritedIdentity, key, descriptor);
      if (key !== ownerKey) Object.defineProperty(inheritedProtocol, key, descriptor);
    }
    Object.defineProperty(inheritedIdentity, "identity", { value: Object.freeze(Object.create(f.owner.identity)) });
    for (const fake of [Object.create(f.owner), inheritedIdentity, inheritedProtocol]) {
      const host = {}; install(host, envelope(f, fake)); rejectWithoutMutation(f, host);
    }
  });
  it.each(["read", "constructor", "assertRoot"] as const)("rejects genuine owner own DATA %s shadow BEFORE replacement execution", key => {
    const f = admitted(); const before = slot(f.host); const files = readdirSync(f.owner.root).sort(); const spy = vi.fn(() => ({ version: 1, nonce: f.owner.nonce, ...f.owner.identity, deadline: f.owner.deadline }));
    Object.defineProperty(f.owner, key, { value: spy });
    writeFileSync(join(f.owner.root, "manifest.json"), JSON.stringify({ version: 99, nonce: f.owner.nonce, ...f.owner.identity, deadline: f.owner.deadline }));
    rejectWithoutMutation(f, f.host, "Shadowed scripted owner method protocol"); expect(spy).not.toHaveBeenCalled();
    expect(slot(f.host)).toBe(before); expect(readdirSync(f.owner.root).sort()).toEqual(files);
  });
  it("rejects original prototype method replacement before invoking it", () => {
    const f = admitted(); const prototype: object = Object.getPrototypeOf(f.owner); const original = Object.getOwnPropertyDescriptor(prototype, "read")!; const spy = vi.fn();
    try { Object.defineProperty(prototype, "read", { ...original, value: spy }); rejectWithoutMutation(f, f.host, "Changed scripted owner method protocol"); expect(spy).not.toHaveBeenCalled(); }
    finally { Object.defineProperty(prototype, "read", original); }
  });
});

describe("finite routing history transport UNIT guards (not SDK lifecycle)", () => {
  it("completes root seed then admits only the exact held ordinal2 with retained seed context", async () => {
    const f = fixture("routingRoot");
    const seed = await f.stream(model, context("routingRoot"), { sessionId: f.id }).result();
    expect(seed.stopReason).toBe("stop");
    expect(f.control.has(f.id, 1, "prefix")).toBe(false);
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => "Fixture routingRoot" };
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
    const input = { type: "input" as const, source: "rpc" as const, text: plans.routingRoot.secondInput };
    expect(fixtureInputGuard(pi, f.control, { ...input, text: "wrong" }, ctx)).toEqual({ action: "handled" });
    expect(fixtureInputGuard(pi, f.control, input, ctx)).toEqual({ action: "continue" });
    const retained = normalizeContext({ messages: [
      ...context("routingRoot").messages, seed,
      { role: "user", content: plans.routingRoot.secondInput, timestamp: 2 },
    ] });
    const controller = new AbortController();
    const stream = f.stream(model, retained, { sessionId: f.id, signal: controller.signal });
    await f.control.waitMarker(f.id, 2, "prefix");
    expect(f.control.has(f.id, 2, "context")).toBe(true);
    expect(() => f.control.release(f.id, 1, "model")).toThrow("Gate not in immutable plan");
    controller.abort();
    expect((await stream.result()).stopReason).toBe("aborted");
    expect(f.control.attempts().map(item => ({ admitted: item.admitted, outcome: item.outcome }))).toEqual([
      { admitted: 1, outcome: "done" }, { admitted: 2, outcome: "aborted" },
    ]);
    expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
  });
  it("refuses root followup admission and lease before completed seed", () => {
    const f = fixture("routingRoot");
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => "Fixture routingRoot" };
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
    expect(fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text: plans.routingRoot.secondInput }, ctx)).toEqual({ action: "handled" });
    const first = f.control.acquire(f.id); first.release();
    expect(() => f.control.acquire(f.id)).toThrow("Routing seed incomplete/unadmitted followup");
    expect(f.control.has(f.id, 2, "input")).toBe(false);
    expect(f.control.has(f.id, 2, "request")).toBe(false);
  });
  it("rejects absent, altered, unfinished or foreign retained root seed context", async () => {
    const f = fixture("routingRoot");
    const seed = await f.stream(model, context("routingRoot"), { sessionId: f.id }).result();
    const first = { role: "user" as const, content: plans.routingRoot.input, timestamp: 1 };
    const last = { role: "user" as const, content: plans.routingRoot.secondInput, timestamp: 2 };
    expect(() => assertRoutingContext([first, seed, last], 2)).not.toThrow();
    expect(() => assertRoutingContext([last], 2)).toThrow();
    expect(() => assertRoutingContext([{ ...first, content: "wrong seed" }, seed, last], 2)).toThrow();
    expect(() => assertRoutingContext([first, { ...seed, stopReason: "aborted" }, last], 2)).toThrow();
    expect(() => assertRoutingContext([first, { ...seed, model: "foreign" }, last], 2)).toThrow();
    expect(() => assertRoutingContext([first, { ...seed, content: [{ type: "text", text: "invented answer" }] }, last], 2)).toThrow();
    expect(() => assertRoutingContext([first, seed, { ...last, content: "wrong task" }], 2)).toThrow();
    expect(() => assertRoutingContext([first, seed, last], 3)).toThrow();
  });
  it("older history seed is finite, completed and strictly single-turn", async () => {
    const f = fixture("routingOlder");
    const result = await f.stream(model, context("routingOlder"), { sessionId: f.id }).result();
    expect(result.stopReason).toBe("stop");
    expect(result.content).toEqual([{ type: "text", text: plans.routingOlder.final }]);
    expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
    expect(() => f.control.release(f.id, 1, "model")).toThrow("Gate not in immutable plan");
  });
});

describe("control ownership/refusal unit faults", () => {
  it("public input guard handles unnamed, unbound, wrong-model/tool, overlapping and replay inputs BEFORE auto-name", () => {
    const f = fixture("plain", false);
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => "Fixture plain" };
    const input = { type: "input" as const, source: "rpc" as const, text: plans.plain.input };
    expect(fixtureInputGuard({ ...pi, getSessionName: () => undefined }, f.control, input, ctx)).toEqual({ action: "handled" });
    expect(fixtureInputGuard(pi, f.control, input, { ...ctx, sessionManager: { getSessionId: () => randomUUID() } })).toEqual({ action: "handled" });
    expect(fixtureInputGuard(pi, f.control, input, { ...ctx, model: { ...model, api: "wrong" } })).toEqual({ action: "handled" });
    expect(fixtureInputGuard({ ...pi, getActiveTools: () => ["bash"] }, f.control, input, ctx)).toEqual({ action: "handled" });
    expect(fixtureInputGuard(pi, f.control, input, { ...ctx, isIdle: () => false })).toEqual({ action: "handled" });
    expect(f.control.has(f.id, 1, "request")).toBe(false);
    expect(fixtureInputGuard(pi, f.control, input, ctx)).toEqual({ action: "continue" });
    expect(fixtureInputGuard(pi, f.control, input, ctx)).toEqual({ action: "handled" });
  });
  it("requires exact explicit extension opt-in before any registration", () => {
    vi.stubEnv("PI_WEB_SCRIPTED_PROVIDER", "");
    expect(() => scriptedControlFromEnvironment()).toThrow("Fixture opt-in missing");
  });
  it("rejects traversal/non-session keys and an unbound actual UUID", () => {
    const f = fixture(); expect(() => sessionKey("../escape")).toThrow(); expect(() => f.control.binding(randomUUID())).toThrow();
    expect(() => f.control.bind(f.id, "plain")).toThrow();
  });
  it("rejects nonce and physical root identity mismatch without adopting metadata", () => {
    const f = fixture(); expect(() => new ScriptedControl(f.control.root, randomUUID(), f.control.identity)).toThrow();
    expect(() => new ScriptedControl(f.control.root, f.control.nonce, { ...f.control.identity, ino: 1 })).toThrow();
  });
  it("rejects a symlinked manifest and oversize controls before JSON parsing", () => {
    const f = fixture(); const manifest = join(f.control.root, "manifest.json"); unlinkSync(manifest);
    const target = join(f.root, "oversize.json"); writeFileSync(target, "x".repeat(4097), { mode: 0o600 }); symlinkSync(target, manifest);
    expect(() => new ScriptedControl(f.control.root, f.control.nonce, f.control.identity)).toThrow("Invalid control file");
    unlinkSync(manifest); writeFileSync(manifest, "x".repeat(4097), { mode: 0o600 }); expect(() => new ScriptedControl(f.control.root, f.control.nonce, f.control.identity)).toThrow("Invalid control file");
  });
  it("an old owner's repeated release cannot release a new owner", () => {
    const f = fixture("twoTurn"); const first = f.control.acquire(f.id); first.release();
    const second = f.control.acquire(f.id); first.release(); expect(f.control.busy(f.id)).toBe(true);
    second.release(); expect(f.control.busy(f.id)).toBe(false);
  });
  it("rejects unknown and terminal gate values at the runtime boundary", () => {
    const f = fixture("stream"); f.control.mark(f.id, 1, "prefix");
    expect(() => f.control.release(f.id, 1, "other")).toThrow("Unknown fixture gate");
    f.control.mark(f.id, 1, "done"); expect(() => f.control.release(f.id, 1, "model")).toThrow("retired");
  });
  it("rejects early, duplicate, foreign-plan and invalid-ordinal gate releases", () => {
    const f = fixture("stream"); expect(() => f.control.release(f.id, 1, "model")).toThrow(); expect(() => f.control.release(f.id, 1, "tool")).toThrow();
    f.control.mark(f.id, 1, "prefix"); f.control.release(f.id, 1, "model"); expect(() => f.control.release(f.id, 1, "model")).toThrow(); expect(() => f.control.release(f.id, 3, "model")).toThrow();
  });
});

describe("child-owner and shared-budget UNIT faults (not app execution)", () => {
  const admitted: ProcessStartIdentity = { pid: 123, pgid: 123, uid: 501, started: "known synthetic start" };
  it("exit before close irrevocably prevents every later signal; retirement/fence stays unknown", async () => {
    const retained = fixture();
    const signals: NodeJS.Signals[] = []; const state: { exitCode: number | null; signalCode: NodeJS.Signals | null } = { exitCode: null, signalCode: null };
    const owner = new ScriptedChildOwner(admitted, state, { current: () => admitted, rootMatches: () => true, signal: (_pgid, signal) => { signals.push(signal); } });
    await new ScriptedChildAdmission().publish(owner, () => undefined);
    owner.signal("SIGTERM"); owner.exited();
    expect(() => owner.signal("SIGKILL")).toThrow("revoked"); expect(signals).toEqual(["SIGTERM"]);
    expect(retirementConfirmed({ exited: true, closed: false, groupEmpty: false, roleHandlesEmpty: false, rootMatches: true })).toBe(false);
    expect(existsSync(retained.root)).toBe(true);
    // No root deletion exists in this owner: unobserved pipe/group retirement keeps the root retained.
  });
  it("bare process/group identity grants no signal authority before publication acknowledgement", () => {
    const signal = vi.fn(); const owner = new ScriptedChildOwner(admitted, { exitCode: null, signalCode: null }, { current: () => admitted, rootMatches: () => true, signal });
    expect(() => owner.signal("SIGTERM")).toThrow("Unpublished"); expect(signal).not.toHaveBeenCalled();
  });
  it("publication failure retains the exact private cause, revokes the live candidate and retains its root", async () => {
    const retained = fixture(); const signal = vi.fn(); const admission = new ScriptedChildAdmission();
    const state = { exitCode: null, signalCode: null };
    const candidate = new ScriptedChildOwner(admitted, state, { current: () => admitted, rootMatches: () => true, signal });
    const cause = new Error("synthetic publication failure");
    await expect(admission.publish(candidate, () => { throw cause; })).rejects.toBe(cause);
    expect(state).toEqual({ exitCode: null, signalCode: null }); expect(admission.owner).toBeUndefined();
    expect(() => candidate.signal("SIGTERM")).toThrow("revoked"); expect(() => candidate.signal("SIGKILL")).toThrow("revoked"); expect(signal).not.toHaveBeenCalled();
    expect(existsSync(retained.root)).toBe(true);
    expect(retirementConfirmed({ exited: false, closed: false, groupEmpty: false, roleHandlesEmpty: false, rootMatches: true })).toBe(false);
  });
  it("exit during pending publication makes a later successful ACK incapable of restoring rights", async () => {
    const retained = fixture(); const signal = vi.fn(); const admission = new ScriptedChildAdmission();
    const candidate = new ScriptedChildOwner(admitted, { exitCode: null, signalCode: null }, { current: () => admitted, rootMatches: () => true, signal });
    let acknowledge: () => void = () => undefined;
    const publication = admission.publish(candidate, () => new Promise<void>(resolve => { acknowledge = resolve; }));
    expect(admission.owner).toBeUndefined(); expect(() => candidate.signal("SIGTERM")).toThrow("Unpublished");
    admission.exited(); acknowledge(); await expect(publication).rejects.toThrow("Late admission");
    expect(admission.owner).toBeUndefined(); expect(() => candidate.signal("SIGKILL")).toThrow("revoked"); expect(signal).not.toHaveBeenCalled();
    expect(existsSync(retained.root)).toBe(true);
    expect(retirementConfirmed({ exited: true, closed: false, groupEmpty: false, roleHandlesEmpty: false, rootMatches: true })).toBe(false);
  });
  it("exit before candidate creation prevents publication or later installation", async () => {
    const admission = new ScriptedChildAdmission(); admission.exited(); const publication = vi.fn(); const signal = vi.fn();
    const candidate = new ScriptedChildOwner(admitted, { exitCode: null, signalCode: null }, { current: () => admitted, rootMatches: () => true, signal });
    await expect(admission.publish(candidate, publication)).rejects.toThrow("closed");
    expect(publication).not.toHaveBeenCalled(); expect(() => candidate.signal("SIGTERM")).toThrow("revoked"); expect(signal).not.toHaveBeenCalled();
  });
  it("expired readiness budget plus error/no PID still has all observers and preserves both private causes", () => {
    const retained = fixture(); const child = new EventEmitter(); const admission = new ScriptedChildAdmission();
    const state: { pid: number | undefined } = { pid: undefined }; const failures: Error[] = []; let closed = false;
    let now = 0; const budget = new ScriptedLifecycleBudget(() => now); now = 35_000; let budgetCause: unknown;
    attachScriptedChildObservers(child, {
      error: cause => { admission.fail(); failures.push(new Error("Owned child process error", { cause })); },
      exit: () => admission.exited(), close: () => { closed = true; }, message: () => undefined,
    });
    for (const event of ["error", "exit", "close", "message"]) expect(child.listenerCount(event)).toBe(1);
    try { budget.remaining("work"); } catch (cause) { budgetCause = cause; admission.fail(); failures.push(new Error("Readiness budget setup failed", { cause })); }
    const spawnCause = new Error("synthetic spawn failure"); expect(() => child.emit("error", spawnCause)).not.toThrow();
    expect(failures).toHaveLength(2); expect(failures[0]?.cause).toBe(budgetCause); expect(budgetCause).toBeInstanceOf(Error); expect(failures[1]?.cause).toBe(spawnCause);
    expect(state.pid).toBeUndefined(); expect(admission.owner).toBeUndefined(); expect(closed).toBe(false); expect(existsSync(retained.root)).toBe(true);
    expect(retirementConfirmed({ exited: false, closed, groupEmpty: false, roleHandlesEmpty: false, rootMatches: true })).toBe(false);
  });
  it("ChildProcess exit state also revokes signals before an exit callback is delivered", () => {
    const signals: string[] = [];
    const owner = new ScriptedChildOwner(admitted, { exitCode: 0, signalCode: null }, { current: () => admitted, rootMatches: () => true, signal: () => { signals.push("unexpected"); } });
    expect(() => owner.signal("SIGTERM")).toThrow("revoked"); expect(signals).toEqual([]);
  });
  it("changed process start or root identity denies group signalling", async () => {
    const signal = vi.fn();
    const changed = new ScriptedChildOwner(admitted, { exitCode: null, signalCode: null }, { current: () => ({ ...admitted, started: "reused PID" }), rootMatches: () => true, signal });
    await new ScriptedChildAdmission().publish(changed, () => undefined);
    expect(() => changed.signal("SIGTERM")).toThrow("uncertain");
    const badRoot = new ScriptedChildOwner(admitted, { exitCode: null, signalCode: null }, { current: () => admitted, rootMatches: () => false, signal });
    await new ScriptedChildAdmission().publish(badRoot, () => undefined);
    expect(() => badRoot.signal("SIGTERM")).toThrow("Role identity"); expect(signal).not.toHaveBeenCalled();
  });
  it("leader exit plus pipe close is insufficient without group/role-handle retirement", () => {
    expect(retirementConfirmed({ exited: true, closed: true, groupEmpty: false, roleHandlesEmpty: true, rootMatches: true })).toBe(false);
    expect(retirementConfirmed({ exited: true, closed: true, groupEmpty: true, roleHandlesEmpty: false, rootMatches: true })).toBe(false);
    expect(retirementConfirmed({ exited: true, closed: true, groupEmpty: true, roleHandlesEmpty: true, rootMatches: true })).toBe(true);
  });
  it("shared budget arithmetic does not multiply the cleanup allowance by eight", () => {
    let now = 0; const budget = new ScriptedLifecycleBudget(() => now); now = 34_000;
    expect(budget.remaining("work")).toBe(1000); now = 35_000;
    expect(() => budget.remaining("work")).toThrow();
    expect(Array.from({ length: 8 }, () => budget.remaining("cleanup"))).toEqual(Array(8).fill(10_000));
    now = 54_000; expect(budget.remaining("cleanup")).toBe(1000);
    now = 55_000; expect(() => budget.remaining("cleanup")).toThrow("not cancelled");
  });
});

describe("owned Node-only PATH filesystem UNIT tier (no child execution)", () => {
  function ownedRoot(): RoleRootReceipt {
    const path = realpathSync(mkdtempSync(join(scriptedTempParent(), "spu-"))); roots.push(path); const value = lstatSync(path);
    return { path, dev: value.dev, ino: value.ino, uid: value.uid, mode: value.mode & 0o7777 };
  }
  it("creates an exclusive0700 bin with only the known Node link and no global Node-bin PATH entry", () => {
    const expectedNode = realpathSync(process.execPath); const node = measureCurrentNode();
    const root = ownedRoot(); const result = createScriptedNodeBin(root, node);
    expect(lstatSync(result.bin).mode & 0o7777).toBe(0o700); expect(readdirSync(result.bin)).toEqual(["node"]);
    expect(lstatSync(join(result.bin, "node")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(result.bin, "node"))).toBe(expectedNode);
    expect(result.path.split(":")).toEqual([join(root.path, "bin"), "/usr/bin", "/bin"]);
    expect(result.path.split(":").filter(entry => entry !== "/usr/bin" && entry !== "/bin")).not.toContain(dirname(expectedNode));
  });
  it("refuses changed root identity before creating any bin", () => {
    const root = ownedRoot();
    const retained = ownedRoot(); renameSync(root.path, join(retained.path, "original")); mkdirSync(root.path, { mode: 0o700 });
    const node = measureCurrentNode(); expect(() => createScriptedNodeBin(root, node)).toThrow("root identity");
    expect(existsSync(join(root.path, "bin"))).toBe(false);
  });
  it("refuses a preexisting bin without adopting or populating it", () => {
    const root = ownedRoot(); const bin = join(root.path, "bin"); mkdirSync(bin, { mode: 0o700 });
    const node = measureCurrentNode(); expect(() => createScriptedNodeBin(root, node)).toThrow(); expect(readdirSync(bin)).toEqual([]);
  });
});

describe("bounded private startup diagnostics UNIT tier (no app/SDK/process execution)", () => {
  function rootReceipt(): RoleRootReceipt {
    const path = realpathSync(mkdtempSync(join(scriptedTempParent(), "spu-"))); roots.push(path); const value = lstatSync(path);
    return { path, dev: value.dev, ino: value.ino, uid: value.uid, mode: value.mode & 0o7777 };
  }
  const metadata: StartupFailureMetadata = { reason: "CLI_SETUP_FAILED", phase: "ready-classifier", observedFailureAt: "2000-01-01T00:00:00.000Z",
    listenerObserved: true, registrationFailure: false, diagnosticBoundExceeded: false, loadedReceiptsCount: 0, attemptsCount: "unknown",
    pidIdentityStatus: "admitted", exitObserved: false, closeObserved: false };
  it("caps each raw channel before copying, keeping exact binary head/ring-tail and truncation counts", () => {
    const diagnostics = new ScriptedStartupDiagnostics(); const bytes = Buffer.alloc(65_537);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
    for (const channel of ["stdout", "stderr"] as const) {
      diagnostics.observe(channel, bytes.subarray(0, 100)); diagnostics.observe(channel, bytes.subarray(100, 7000));
      diagnostics.observe(channel, bytes.subarray(7000, 65_500)); diagnostics.observe(channel, bytes.subarray(65_500));
    }
    const snapshot = diagnostics.snapshot();
    for (const channel of [snapshot.stdout, snapshot.stderr]) {
      expect(channel.observedBytes).toBe(bytes.length); expect(channel.observedChunks).toBe(4); expect(channel.truncated).toBe(true); expect(channel.counterSaturated).toBe(false);
      expect(channel.keptHeadBytes + channel.keptTailBytes).toBe(8192);
      expect(Buffer.from(channel.headBase64, "base64")).toEqual(bytes.subarray(0, 4096)); expect(Buffer.from(channel.tailBase64, "base64")).toEqual(bytes.subarray(-4096));
    }
    expect(snapshot.rawCapacityBytes).toBe(16_384); expect(snapshot.totalKeptBytes).toBe(16_384); expect(snapshot.totalObservedBytes).toBe(bytes.length * 2); expect(snapshot.totalObservedChunks).toBe(8);
  });
  it("retains split nonASCII/invalid UTF8 bytes without decoding, overlap or manufactured tail", () => {
    const diagnostics = new ScriptedStartupDiagnostics(); diagnostics.observe("stdout", Buffer.from([0xc3])); diagnostics.observe("stdout", Buffer.from([0xa9, 0xff, 0]));
    const snapshot = diagnostics.snapshot(); expect(Buffer.from(snapshot.stdout.headBase64, "base64")).toEqual(Buffer.from([0xc3, 0xa9, 0xff, 0]));
    expect(snapshot.stdout.keptTailBytes).toBe(0); expect(snapshot.stdout.truncated).toBe(false); expect(snapshot.stderr.observedBytes).toBe(0);
  });
  it("writes only the fixed exclusive0600 private leaf with exact failure flags/reason and separate capture time", () => {
    const root = rootReceipt(); const primary = new Error("synthetic setup failure"); const diagnostics = new ScriptedStartupDiagnostics(); diagnostics.observe("stderr", Buffer.from([0xff]));
    expect(captureScriptedStartupDiagnostics(primary, root, diagnostics, metadata, new ScriptedLifecycleBudget(() => 0), true)).toBe(primary);
    const leaf = join(root.path, "startup-diagnostics.json"); expect(lstatSync(leaf).mode & 0o7777).toBe(0o600); expect(readdirSync(root.path)).toEqual(["startup-diagnostics.json"]);
    const saved: unknown = JSON.parse(readFileSync(leaf, "utf8")); expect(saved).toMatchObject({ version: 1, ...metadata, capturedAt: expect.any(String), channels: { stderr: { headBase64: "/w==" } } });
  });
  it("a diagnostic publication collision preserves primary/cause and DOES NOT revoke valid process signal authority", async () => {
    const root = rootReceipt(); const leaf = join(root.path, "startup-diagnostics.json"); writeFileSync(leaf, "owned sentinel", { flag: "wx", mode: 0o600 });
    const identity: ProcessStartIdentity = { pid: 123, pgid: 123, uid: root.uid, started: "synthetic start" }; const signal = vi.fn();
    const owner = new ScriptedChildOwner(identity, { exitCode: null, signalCode: null }, { current: () => identity, rootMatches: () => true, signal });
    const admission = new ScriptedChildAdmission(); await admission.publish(owner, () => undefined);
    const primary = new Error("synthetic original failure"); const result = captureScriptedStartupDiagnostics(primary, root, new ScriptedStartupDiagnostics(), metadata, new ScriptedLifecycleBudget(() => 0), true);
    if (!(result instanceof AggregateError)) throw new Error("Expected private capture failure aggregate");
    expect(result.errors[0]).toBe(primary); expect(result.errors[1]).toMatchObject({ code: "EEXIST" }); expect(readFileSync(leaf, "utf8")).toBe("owned sentinel");
    expect(admission.owner).toBe(owner); owner.signal("SIGTERM"); expect(signal).toHaveBeenCalledTimes(1); expect(signal).toHaveBeenCalledWith(123, "SIGTERM");
  });
  it("refuses changed role identity or missing admitted identity without creating a capture leaf", () => {
    const root = rootReceipt(); const primary = new Error("synthetic failure"); const diagnostics = new ScriptedStartupDiagnostics();
    for (const result of [captureScriptedStartupDiagnostics(primary, { ...root, ino: root.ino + 1 }, diagnostics, metadata, new ScriptedLifecycleBudget(() => 0), true),
      captureScriptedStartupDiagnostics(primary, root, diagnostics, metadata, new ScriptedLifecycleBudget(() => 0), false)]) {
      if (!(result instanceof AggregateError)) throw new Error("Expected unknown private capture"); expect(result.errors[0]).toBe(primary);
    }
    expect(readdirSync(root.path)).toEqual([]);
  });
});

describe("portable executable/temp/kernel-observer UNIT contracts (no tool execution)", () => {
  const result = (stdout: string, status = 0): ObserverResult => ({ stdout, status, stderr: "", signal: null });
  it("measures current Node independently of an optional expected pin, refusing mismatches without spawning", () => {
    const expectedPath = realpathSync(process.execPath); const node = measureCurrentNode();
    expect(node.path).toBe(expectedPath); expect(node.sha256).toMatch(/^[a-f0-9]{64}$/); expect(node.size).toBeGreaterThan(0); expect(node.size).toBeLessThanOrEqual(160 * 1024 * 1024);
    expect(node.expectedPin).toBe("not-requested"); expect(node.version).toBe(process.version); expect(node.platform).toBe(process.platform); expect(node.arch).toBe(process.arch);
    expect(measureCurrentNode(node.sha256).expectedPin).toBe("matched");
    const wrong = (node.sha256[0] === "0" ? "1" : "0") + node.sha256.slice(1);
    expect(() => measureCurrentNode(wrong)).toThrow("digest mismatch"); expect(() => measureCurrentNode("manual-not-a-digest")).toThrow("Invalid expected");
  });
  it("canonicalizes a controlled temp alias without adopting or changing existing directories", () => {
    const expectedParent = realpathSync(tmpdir()); expect(scriptedTempParent()).toBe(expectedParent);
    const root = realpathSync(mkdtempSync(join(expectedParent, "spu-"))); roots.push(root);
    const actual = join(root, "actual"); mkdirSync(actual, { mode: 0o700 }); const alias = join(root, "alias"); symlinkSync(actual, alias, "dir");
    const before = lstatSync(actual); vi.stubEnv("TMPDIR", alias);
    expect(scriptedTempParent()).toBe(realpathSync(actual)); expect(lstatSync(actual).mode).toBe(before.mode); expect(readlinkSync(alias)).toBe(actual);
  });
  it("parses kernel birth identities on both platforms without assuming self PID equals PGID", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const started = platform === "darwin" ? "darwin:1796173023:153368" : "linux:123456789";
      const row = { state: "present", platform, pid: 123, ppid: 100, pgid: 99, uid: 501, started };
      expect(parseKernelIdentity(result(JSON.stringify(row)), 123, platform)).toEqual({ pid: 123, ppid: 100, pgid: 99, uid: 501, started });
      expect(() => parseKernelIdentity(result(JSON.stringify({ ...row, started: "wallclock-or-uptime" })), 123, platform)).toThrow();
      expect(() => parseKernelIdentity(result(JSON.stringify(row)), 124, platform)).toThrow("scope mismatch");
    }
  });
  it("distinguishes explicit process-gone from denial, unsupported helpers, and incomplete output", () => {
    expect(parseKernelIdentity(result(JSON.stringify({ state: "absent", reason: "process-gone", platform: "linux", pid: 123 })), 123, "linux")).toBeUndefined();
    for (const output of [result("", 126), { ...result(""), signal: "SIGKILL" as const }, { ...result(""), error: new Error("synthetic denial") },
      result(JSON.stringify({ state: "absent", reason: "permission-denied", platform: "linux", pid: 123 })), result(JSON.stringify({ state: "unknown" }))]) {
      expect(() => parseKernelIdentity(output, 123, "linux")).toThrow();
    }
  });
  it("uses platform-correct numeric PGID selectors and rejects commandline or denied results", () => {
    expect(groupObserverArguments("darwin", 99)).toEqual(["-a", "-g", "99"]); expect(groupObserverArguments("linux", 99)).toEqual(["-g", "99"]);
    expect(parseGroupObservation(result("123\n124\n"))).toEqual([123, 124]); expect(parseGroupObservation(result("", 1))).toEqual([]);
    for (const output of [result("123 commandline\n"), result("", 126), { ...result("", 1), stderr: "denied" }, result(""), result("123\n", 1)]) expect(() => parseGroupObservation(output)).toThrow();
  });
  it("accepts mandatory p/f records and partial status1 presence, never errors as empty", () => {
    for (const status of [0, 1]) expect(parseRootHandles(result("p123\nf7\n", status))).toEqual({ empty: false, files: [{ pid: 123, fd: "7" }] });
    expect(parseRootHandles(result("p123\nfcwd\nf8\n"))).toEqual({ empty: false, files: [{ pid: 123, fd: "cwd" }, { pid: 123, fd: "8" }] });
    expect(parseRootHandles(result("", 1))).toEqual({ empty: true, files: [] });
    for (const output of [result("p123\n", 1), result("f7\n", 1), result("p123\nfNOFD\n", 1), result("", 126), result(""),
      { ...result("", 1), stderr: "permission denied" }, { ...result("", 1), signal: "SIGKILL" as const }]) expect(() => parseRootHandles(output)).toThrow();
  });
  it("reports absent model without weakening the original guard", () => { expect(() => assertFixtureModel(undefined)).toThrow("Wrong fixture model/API: absent-model"); });
  it("reports present unexpected model without dumping model fields", () => { expect(() => assertFixtureModel({ ...model, id: "wrong" })).toThrow("Wrong fixture model/API: unexpected-model"); });
});

describe("bounded startup line and callback-phase UNIT diagnostics (not actual SDK callbacks)", () => {
  it("does not mistake normal loader timeout configuration, ready zero errors or no-model advisory for failure", () => {
    const value = new ScriptedStartupLineClassifier();
    value.feed("stdout", Buffer.from("[extensions] load started attempt=1 timeoutMs=8000 fetchTimeoutMs=3000\n[extensions] ready attempt=1 durationMs=152 extensions=2 errors=0\npi-web listening on http://127.0.0.1:0\n"));
    value.feed("stderr", Buffer.from("No models available.\n")); value.flush(); expect(value.registrationFailure).toBe(false); expect(value.listenerObserved).toBe(true);
  });
  it.each(["[extensions] failed path=fixture", "[extensions] load failed reason=fixture", "[extensions] extension-free fallback failed reason=fixture",
    "[extensions] continuing without extensions reason=fixture", "Extension fetch timed out after 3000ms", "Error: fixture", "UnhandledPromiseRejection: fixture"])("recognizes actual failure split across chunks: %s", line => {
    const value = new ScriptedStartupLineClassifier(); const bytes = Buffer.from(line + "\n");
    for (const byte of bytes) value.feed("stderr", Buffer.from([byte])); expect(value.registrationFailure).toBe(true);
  });
  it("keeps channels separate, decodes split UTF8 only after line completion and flushes pending final records", () => {
    const value = new ScriptedStartupLineClassifier();
    value.feed("stdout", Buffer.from("[extensions] load sta")); value.feed("stderr", Buffer.from("Error"));
    value.feed("stdout", Buffer.from("rted timeoutMs=8000 雪🙂\n")); value.feed("stderr", Buffer.from(": failure 雪🙂"));
    expect(value.registrationFailure).toBe(false); value.flush(); expect(value.registrationFailure).toBe(true); value.flush();
    const unicode = new ScriptedStartupLineClassifier(); const bytes = Buffer.from("雪🙂 [extensions] load started timeoutMs=8000\n");
    for (const byte of bytes) unicode.feed("stdout", Buffer.from([byte])); unicode.flush(); expect(unicode.registrationFailure).toBe(false); expect(unicode.observedBytes).toBe(bytes.length);
  });
  it("fails closed on current-line or aggregate-byte overflow before copying an oversized chunk", () => {
    const line = new ScriptedStartupLineClassifier(); line.feed("stdout", Buffer.alloc(8192, 120)); expect(() => line.feed("stdout", Buffer.from("x"))).toThrow("line bound"); expect(() => line.flush()).toThrow("UNKNOWN");
    const total = new ScriptedStartupLineClassifier(); const complete = Buffer.alloc(8192, 10);
    for (let i = 0; i < 32; i++) total.feed(i % 2 ? "stdout" : "stderr", complete);
    expect(total.observedBytes).toBe(256 * 1024); expect(() => total.feed("stderr", Buffer.from("x"))).toThrow("byte bound"); expect(() => total.flush()).toThrow("UNKNOWN");
    const huge = new ScriptedStartupLineClassifier(); expect(() => huge.feed("stdout", Buffer.alloc(256 * 1024 + 1))).toThrow("byte bound"); expect(huge.observedBytes).toBe(0);
  });
  it("shares the strict model predicate and keeps diagnostic phase markers distinct from loaded/dispatch", () => {
    expect(fixtureModelState(undefined)).toBe("absent"); expect(fixtureModelState(model)).toBe("expected"); expect(fixtureModelState({ ...model, api: "wrong" })).toBe("unexpected");
    for (const current of [undefined, { ...model, id: "wrong" }]) {
      const f = fixture(); f.control.mark(f.id, 1, "session-start-entered"); f.control.mark(f.id, 1, `startup-model-${fixtureModelState(current)}`); f.control.mark(f.id, 1, "startup-tools-verified");
      expect(() => assertFixtureModel(current)).toThrow("Wrong fixture model/API");
      expect(f.control.has(f.id, 1, "session-start-entered")).toBe(true); expect(f.control.has(f.id, 1, "loaded")).toBe(false); expect(f.control.loadedSessions()).toEqual([]); expect(f.control.attempts()).toEqual([]);
    }
  });
  it("refuses unknown markers on write and read instead of silently accepting arbitrary startup states", () => {
    const f = fixture();
    // @ts-expect-error intentional runtime boundary fault, not a fake SDK context
    expect(() => f.control.mark(f.id, 1, "startup-unknown")).toThrow("Invalid marker");
    // @ts-expect-error intentional runtime boundary fault
    expect(() => f.control.has(f.id, 1, "startup-unknown")).toThrow("Invalid marker");
  });
});

describe("canonical synthetic metadata and controlled Option C UNIT tier", () => {
  it("derives private models.json and public registration from one isolated metadata definition", () => {
    const config = scriptedModelsConfig(); const metadata = scriptedProviderMetadataConfig(); const f = fixture();
    const registrations: Array<Parameters<ScriptedRegistrationAPI["registerProvider"]>[1]> = [];
    const api: ScriptedRegistrationAPI = {
      registerProvider(name, value) { expect(name).toBe(PROVIDER); registrations.push(value); }, registerTool() {},
      on() { return () => undefined; }, setActiveTools() {}, getActiveTools: () => [...TOOLS], getSessionName: () => "Fixture plain",
    };
    registerScriptedProvider(api, f.control);
    const registered = registrations[0]; if (!registered) throw new Error("Missing public registration");
    const { streamSimple, ...registrationMetadata } = registered;
    expect(typeof streamSimple).toBe("function"); expect(registrationMetadata).toEqual(config.providers[PROVIDER]); expect(metadata).toEqual(registrationMetadata);
    expect(Object.keys(config.providers)).toEqual([PROVIDER]); expect(metadata.api).toBe(API); expect(metadata.api).not.toBe("openai-completions");
    expect(metadata.baseUrl).toBe("https://scripted.invalid"); expect(metadata.apiKey).toBe("synthetic-not-a-credential"); expect(metadata.apiKey.startsWith("!")).toBe(false);
    expect(metadata.models).toEqual([{ id: MODEL, name: "Finite synthetic fixture", reasoning: false, input: ["text"], contextWindow: 200_000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }]);
    expect(Object.isFrozen(syntheticProviderMetadata)).toBe(true); expect(Object.isFrozen(syntheticProviderMetadata.model)).toBe(true); expect(Object.isFrozen(syntheticProviderMetadata.model.input)).toBe(true); expect(Object.isFrozen(syntheticProviderMetadata.model.cost)).toBe(true);
    metadata.models[0].input.push("image"); metadata.models[0].cost.input = 7;
    expect(scriptedProviderMetadataConfig()).toEqual(config.providers[PROVIDER]); expect(f.control.loadedSessions()).toEqual([]); expect(f.control.attempts()).toEqual([]);
    expect(() => assertFixtureModel(undefined)).toThrow("absent-model");
  });
  const listener = "p123\0\nf13\0tIPv4\0PTCP\0n127.0.0.1:52995\0TST=LISTEN\0TQR=0\0TQS=0\0\n";
  const observation = (stdout = listener): ObserverResult => ({ status: 0, signal: null, stderr: "", stdout });
  it("rejects foreign/ambiguous/wildcard/IPv6/non-TCP/non-listen/invalid-port/unsupported kernel records", () => {
    for (const stdout of [listener.replace("p123", "p124"), listener + "f14\0tIPv4\0PTCP\0n127.0.0.1:53010\0TST=LISTEN\0\n",
      listener.replace("127.0.0.1", "*"), listener.replace("tIPv4", "tIPv6"), listener.replace("PTCP", "PUDP"), listener.replace("TST=LISTEN", "TST=ESTABLISHED"),
      listener.replace(":52995", ":65536"), listener.replace("f13", "fcwd"), listener.replace("TQR=0", "TXX=0"), listener.replaceAll("\0", " "), listener.replace("TST=LISTEN\0", "")]) {
      expect(() => parseOwnedListener(observation(stdout), 123)).toThrow();
    }
    for (const value of [{ ...observation(""), status: 1 }, { ...observation(), status: 126 }, { ...observation(), status: 1 }, { ...observation(), stderr: "denied" }, { ...observation(), signal: "SIGKILL" as const }]) expect(() => parseOwnedListener(value, 123)).toThrow();
  });
  it("refuses expired/reused listener actors or changed roots without any OS query", () => {
    const admitted: ProcessStartIdentity = { pid: 123, ppid: 100, pgid: 123, uid: 501, started: "darwin:1000:1" };
    const state = { exitCode: null, signalCode: null };
    expect(() => assertLiveListenerActor(admitted, { ...admitted }, state, true)).not.toThrow();
    for (const current of [undefined, { ...admitted, started: "darwin:1001:1" }, { ...admitted, uid: 502 }, { ...admitted, ppid: 101 }, { ...admitted, pgid: 124 }]) expect(() => assertLiveListenerActor(admitted, current, state, true)).toThrow();
    expect(() => assertLiveListenerActor(admitted, admitted, state, false)).toThrow(); expect(() => assertLiveListenerActor(admitted, admitted, { exitCode: null, signalCode: "SIGTERM" }, true)).toThrow();
  });
  it("a sticky WS error followed by fulfilled observed close still refuses source fencing and retains the same Error", () => {
    const failure = new Error("synthetic sticky wire failure"); const failures = [failure]; const errors: unknown[] = [...failures];
    const closed = true; const closures: Array<{ status: "fulfilled" | "rejected" }> = [{ status: "fulfilled" }];
    const physicallyRetired = retirementConfirmed({ exited: true, closed, groupEmpty: true, roleHandlesEmpty: true, rootMatches: true });
    expect(physicallyRetired).toBe(true); expect(clientSettlementConfirmed(closures, failures)).toBe(false);
    expect(physicallyRetired && clientSettlementConfirmed(closures, failures)).toBe(false); expect(errors[0]).toBe(failure); expect(failures[0]).toBe(failure);
    expect(clientSettlementConfirmed(closures, [])).toBe(true); expect(clientSettlementConfirmed([{ status: "rejected" }], [])).toBe(false);
  });
  it("requires explicitly requested controlled SIGTERM, never exit0, wrong signal, forced kill or spontaneous death", () => {
    expect(controlledTerminationConfirmed(true, false, null, "SIGTERM")).toBe(true);
    expect(controlledTerminationConfirmed(false, false, null, "SIGTERM")).toBe(false); expect(controlledTerminationConfirmed(true, true, null, "SIGTERM")).toBe(false);
    expect(controlledTerminationConfirmed(true, false, 0, null)).toBe(false); expect(controlledTerminationConfirmed(true, false, 1, null)).toBe(false); expect(controlledTerminationConfirmed(true, false, null, "SIGKILL")).toBe(false);
  });
});

describe("registered external client settlement UNIT tier (no browser/app)", () => {
  it("accepts fulfilled closure without retained failures", async () => {
    const close = vi.fn(async () => {});
    await expect(settleScriptedClient({ close })).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledTimes(1);
  });
  it("retains the exact asynchronous close rejection", async () => {
    const original = new Error("synthetic close failure");
    await expect(settleScriptedClient({ close: async () => { throw original; } })).rejects.toBe(original);
  });
  it("retains a synchronous close throw without revoking signal authority", async () => {
    const original = new Error("synthetic synchronous close failure");
    const signal = vi.fn(() => true);
    const identity = { pid: 42, ppid: 1, pgid: 42, uid: 501, started: "linux:1" };
    const owner = new ScriptedChildOwner(identity, { exitCode: null, signalCode: null }, { rootMatches: () => true, current: () => identity, signal });
    owner.acknowledgePublication();
    await expect(settleScriptedClient({ close: () => { throw original; } })).rejects.toBe(original);
    owner.signal("SIGTERM");
    expect(signal).toHaveBeenCalledTimes(1);
  });
  it("rejects fulfilled close with its original retained transport failure", async () => {
    const original = new Error("synthetic retained transport failure");
    const result = await Promise.allSettled([settleScriptedClient({ close: async () => {}, failure: () => original })]);
    expect(result).toEqual([{ status: "rejected", reason: original }]);
    expect(clientSettlementConfirmed(result, [])).toBe(false);
  });
});

describe("owned-listener schema UNIT tier", () => {
  it("validates exact owned PID and actual allocated loopback origin from kernel fields (Option C replaces proposed IPC schema)", () => {
    const stdout = "p123\0\nf13\0tIPv4\0PTCP\0n127.0.0.1:12345\0TST=LISTEN\0TQR=0\0TQS=0\0\n";
    const result: ObserverResult = { stdout, stderr: "", status: 0, signal: null };
    expect(parseOwnedListener(result, 123)).toEqual({ pid: 123, fd: 13, origin: "http://127.0.0.1:12345" });
    expect(() => parseOwnedListener(result, 124)).toThrow(); expect(() => parseOwnedListener({ ...result, stdout: stdout.replace(":12345", ":0") }, 123)).toThrow();
  });
});

// Additive UNIT guards only: manually drive provider callbacks, not an SDK queue implementation.
describe("finite queue admissions and continuation UNIT protocol", () => {
  it.each(["queueSteer", "queueRefresh", "queueFollowUp", "queueThree"] as const)("%s keeps queued input admissions separate from natural2/4 model callbacks", async scenario => {
    const f = fixture(scenario, false); const plan = queuePlans[scenario];
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => f.control.binding(f.id).name };
    let idle = true; const ctx = { model, isIdle: () => idle, sessionManager: { getSessionId: () => f.id } };
    expect(fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text: plans[scenario].input }, ctx)).toEqual({ action: "continue" });
    const initial = context(scenario); const history = [...initial.messages];
    const first = f.stream(model, initial, { sessionId: f.id }); idle = false;
    await f.control.waitMarker(f.id, 1, "held");
    expect(() => f.control.release(f.id, 1, "model")).toThrow("Queued inputs not fully admitted before release");
    for (const text of plan.inputs) expect(fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text, streamingBehavior: plan.mode }, ctx)).toEqual({ action: "continue" });
    expect(f.control.queueInputs(f.id).map(item => [item.sequence, item.mode, item.text])).toEqual(plan.inputs.map((text, index) => [index + 1, plan.mode, text]));
    expect(f.control.has(f.id, 1, "prefix")).toBe(false); expect(f.control.has(f.id, 1, "done")).toBe(false);
    f.control.release(f.id, 1, "model"); let last = await first.result();
    expect(last.stopReason).toBe("stop"); expect(last.content).toEqual([{ type: "text", text: "Mock response." }]);
    for (let index = 0; index < plan.inputs.length; index++) {
      history.push(last, { role: "user", content: plan.inputs[index]!, timestamp: index + 2 });
      // Automatic SDK delivery does not rerun the input hook. SAME production
      // transport validates already-admitted receipts and the actual context.
      const next = normalizeContext({ messages: history });
      expect(() => assertQueuedContext(next.messages, index + 2, scenario)).not.toThrow();
      last = await f.stream(model, next, { sessionId: f.id }).result();
      expect(last.stopReason).toBe("stop"); expect(last.content).toEqual([{ type: "text", text: "Mock response." }]);
      expect(f.control.has(f.id, index + 2, "context")).toBe(true); expect(f.control.has(f.id, index + 2, "input")).toBe(false);
    }
    expect(f.control.attempts().map(item => [item.admitted, item.outcome])).toEqual(Array.from({ length: plan.inputs.length + 1 }, (_, index) => [index + 1, "done"]));
    expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
    const cold = new ScriptedControl(f.control.root, f.control.nonce, f.control.identity);
    expect(() => cold.acquire(f.id)).toThrow(); expect(cold.busy(f.id)).toBe(false);
  });
  it("refuses wrong/bare/busy/order/replayed/image/model/name/tools inputs; abort does not admit a continuation", async () => {
    const f = fixture("queueThree", false); const plan = queuePlans.queueThree; let idle = true;
    const ctx = { model, isIdle: () => idle, sessionManager: { getSessionId: () => f.id } };
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => f.control.binding(f.id).name };
    const initial = { type: "input" as const, source: "rpc" as const, text: plans.queueThree.input };
    const queued = { ...initial, text: plan.inputs[0]!, streamingBehavior: plan.mode };
    expect(fixtureInputGuard(pi, f.control, queued, ctx)).toEqual({ action: "handled" });
    expect(fixtureInputGuard(pi, f.control, initial, ctx)).toEqual({ action: "continue" });
    expect(fixtureInputGuard(pi, f.control, initial, ctx)).toEqual({ action: "handled" });
    expect(() => f.control.admitQueueInput(f.id, queued.text, plan.mode)).toThrow();
    const controller = new AbortController(); const first = f.stream(model, context("queueThree"), { sessionId: f.id, signal: controller.signal }); idle = false;
    await f.control.waitMarker(f.id, 1, "held");
    expect(() => f.control.acquire(f.id)).toThrow("Overlapping fixture request");
    for (const event of [{ ...queued, streamingBehavior: "followUp" as const }, { ...queued, text: plan.inputs[1]! }, { ...queued, streamingBehavior: undefined },
      { ...queued, images: [{ type: "image" as const, data: "synthetic", mimeType: "image/png" }] }]) {
      expect(fixtureInputGuard(pi, f.control, event, ctx)).toEqual({ action: "handled" });
    }
    expect(fixtureInputGuard({ ...pi, getSessionName: () => "wrong" }, f.control, queued, ctx)).toEqual({ action: "handled" });
    expect(fixtureInputGuard({ ...pi, getActiveTools: () => [] }, f.control, queued, ctx)).toEqual({ action: "handled" });
    expect(fixtureInputGuard(pi, f.control, queued, { ...ctx, model: { ...model, api: "wrong" } })).toEqual({ action: "handled" });
    expect(fixtureInputGuard(pi, f.control, queued, { ...ctx, isIdle: () => true })).toEqual({ action: "handled" });
    expect(f.control.queueInputs(f.id)).toEqual([]);
    for (const text of plan.inputs) expect(fixtureInputGuard(pi, f.control, { ...queued, text }, ctx)).toEqual({ action: "continue" });
    expect(fixtureInputGuard(pi, f.control, queued, ctx)).toEqual({ action: "handled" });
    controller.abort(); expect((await first.result()).stopReason).toBe("aborted");
    expect(() => f.control.acquire(f.id)).toThrow("Queue continuation not naturally admitted");
    expect(f.control.queueInputs(f.id)).toHaveLength(3); // Abort is NOT clearQueue.
  });
  it("strict queued contexts reject wrong assistant identity/terminal/user order and extra turns", () => {
    const initial = context("queueSteer");
    const assistant = { role: "assistant" as const, api: API, provider: PROVIDER, model: MODEL, timestamp: 1,
      content: [{ type: "text" as const, text: "Mock response." }], stopReason: "stop" as const,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const user = { role: "user" as const, content: queuePlans.queueSteer.inputs[0]!, timestamp: 2 };
    expect(() => assertQueuedContext([...initial.messages, assistant, user], 2, "queueSteer")).not.toThrow();
    for (const bad of [{ ...assistant, api: "wrong" }, { ...assistant, stopReason: "aborted" as const }, { ...assistant, content: [{ type: "text" as const, text: "wrong" }] }])
      expect(() => assertQueuedContext([...initial.messages, bad, user], 2, "queueSteer")).toThrow();
    expect(() => assertQueuedContext([...initial.messages, assistant, { ...user, content: "arbitrary" }], 2, "queueSteer")).toThrow();
    expect(() => assertQueuedContext([...initial.messages, assistant, user, user], 2, "queueSteer")).toThrow();
    expect(() => assertQueuedContext([...initial.messages, assistant, user], 2, "plain")).toThrow();
  });
  it("reads queued admission nonce/sequence/mode/text fail closed, never as retryable absence", () => {
    const f = fixture("queueSteer"); const value = { version: 1, nonce: f.control.nonce, sessionId: f.id, sequence: 1, mode: "steer", text: queuePlans.queueSteer.inputs[0] };
    const path = join(f.control.root, `${f.id}.queue-input-1.json`);
    for (const bad of [{ ...value, nonce: "wrong" }, { ...value, sequence: 2 }, { ...value, mode: "followUp" }, { ...value, text: "wrong" }]) {
      writeFileSync(path, JSON.stringify(bad), { mode: 0o600 }); expect(() => f.control.queueInputs(f.id)).toThrow("Invalid queued input admission");
    }
  });
  it("ordinals3/4 belong only to queueThree; old/default/two-input bounds stay closed", () => {
    const three = fixture("queueThree"); const single = fixture("queueSteer");
    three.control.mark(three.id, 3, "context"); three.control.mark(three.id, 4, "context");
    expect(three.control.has(three.id, 4, "context")).toBe(true);
    expect(() => single.control.mark(single.id, 3, "context")).toThrow(); expect(() => three.control.mark(three.id, 5, "context")).toThrow();
    expect(() => inputForRequest("plain", 3)).toThrow(); expect(() => inputForRequest("queueSteer", 3)).toThrow();
    expect(inputForRequest("queueThree", 4)).toBe("third queued steer"); expect(() => inputForRequest("queueThree", 5)).toThrow();
    const admitted = three.control.beginAttempt(three.id); three.control.finishAttempt(admitted, "done", 4);
    expect(three.control.attempts()[0]?.admitted).toBe(4);
    expect(() => single.control.finishAttempt(single.control.beginAttempt(single.id), "done", 3)).toThrow();
  });
});

describe("finite stream-follow real-history transport UNIT subset", () => {
  it("completes exact long seed1 then holds body2 before text with retained SDK-shaped context", async () => {
    const f = fixture("streamFollow", false); const plan = seededPlan("streamFollow"); if (!plan) throw new Error("Missing stream-follow seed");
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => f.control.binding(f.id).name };
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
    const admit = (text: string) => fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text }, ctx);
    expect(admit(plans.streamFollow.input)).toEqual({ action: "handled" }); expect(admit(streamFollowSeed.input)).toEqual({ action: "continue" });
    const seedContext = normalizeContext({ messages: [{ role: "user", content: streamFollowSeed.input, timestamp: 1 }],
      tools: TOOLS.map(name => ({ name, description: "Synthetic", parameters: Type.Object({ value: Type.Literal("synthetic") }) })) });
    const seed = await f.stream(model, seedContext, { sessionId: f.id }).result();
    expect(seed.stopReason).toBe("stop"); expect(streamFollowSeed.final.length).toBeGreaterThan(512);
    expect(seed.content).toEqual([{ type: "text", text: streamFollowSeed.final }]);
    expect(() => f.control.release(f.id, 1, "finish")).toThrow("Gate not in immutable plan");
    const ordinaryId = randomUUID(); f.control.bind(ordinaryId, "plain");
    expect(() => f.control.release(ordinaryId, 1, "finish")).toThrow("Gate not in immutable plan");
    expect(admit(plans.streamFollow.input)).toEqual({ action: "continue" });
    const body = f.stream(model, normalizeContext({ messages: [...seedContext.messages, seed, { role: "user", content: plans.streamFollow.input, timestamp: 2 }] }), { sessionId: f.id });
    await f.control.waitMarker(f.id, 2, "held"); expect(f.control.has(f.id, 2, "context")).toBe(true);
    expect(f.control.has(f.id, 2, "done")).toBe(false); expect(f.control.has(f.id, 2, "prefix")).toBe(false);
    expect(() => f.control.release(f.id, 2, "finish")).toThrow("Gate is early or retired");
    f.control.release(f.id, 2, "model"); await f.control.waitMarker(f.id, 2, "prefix");
    const events = body[Symbol.asyncIterator](); const types: string[] = [];
    for (let index = 0; index < 4; index++) {
      const event = await events.next(); if (event.done) throw new Error("Body completed before finish release");
      types.push(event.value.type);
    }
    expect(types).toEqual(["start", "text_start", "text_delta", "text_end"]);
    expect(f.control.has(f.id, 2, "done")).toBe(false); expect(f.control.busy(f.id)).toBe(true);
    expect(f.control.attempts().map(item => [item.admitted, item.outcome])).toEqual([[1, "done"], [null, "started"]]);
    f.control.release(f.id, 2, "finish"); expect((await body.result()).content).toEqual([{ type: "text", text: "Let me check that for you." }]);
    expect(f.control.attempts().map(item => [item.admitted, item.outcome])).toEqual([[1, "done"], [2, "done"]]);
    expect(() => f.control.release(f.id, 2, "finish")).toThrow("Gate is early or retired");

    // Reuse this SAME owned root, not a new allocation, to prove finish-phase
    // abort uses the canonical real Signal waiter and cannot record success.
    const abortedId = randomUUID(); f.control.bind(abortedId, "streamFollow");
    const abortedCtx = { ...ctx, sessionManager: { getSessionId: () => abortedId } };
    const admitAborted = (text: string) => fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text }, abortedCtx);
    expect(admitAborted(streamFollowSeed.input)).toEqual({ action: "continue" });
    const secondSeed = await f.stream(model, seedContext, { sessionId: abortedId }).result();
    expect(admitAborted(plans.streamFollow.input)).toEqual({ action: "continue" });
    const controller = new AbortController();
    const abortedBody = f.stream(model, normalizeContext({ messages: [...seedContext.messages, secondSeed, { role: "user", content: plans.streamFollow.input, timestamp: 2 }] }), { sessionId: abortedId, signal: controller.signal });
    await f.control.waitMarker(abortedId, 2, "held"); f.control.release(abortedId, 2, "model");
    await f.control.waitMarker(abortedId, 2, "prefix"); expect(f.control.has(abortedId, 2, "done")).toBe(false);
    controller.abort(); expect((await abortedBody.result()).stopReason).toBe("aborted");
    expect(f.control.has(abortedId, 2, "done")).toBe(false); expect(f.control.busy(abortedId)).toBe(false);
    expect(() => f.control.release(abortedId, 2, "finish")).toThrow("Gate is early or retired");
    expect(f.control.attempts().map(item => [item.admitted, item.outcome])).toEqual([[1, "done"], [2, "done"], [1, "done"], [2, "aborted"]]);
  });
});

// Synthetic observer DTO projection only, NOT real PID/FD/kernel/SDK evidence.
describe("retirement holder diagnostic projection v2", () => {
  it("matches the complete collected file topology to the independent fixed contract", (context: TestContext) => {
    const file = context.task.file;
    expect(file.filepath).toBe(retentionFile);
    const pending = [...file.tasks];
    let leaves = 0;
    while (pending.length) {
      const task = pending.pop()!;
      if (task.type === "test") leaves++;
      else if (task.type === "suite") pending.push(...task.tasks);
      else throw new Error("Unknown collected task kind");
    }
    expect(leaves).toBe(canonicalUnitCaseCount);
  });
  it("retains selected controller/child/other PID and fixed numeric/kind FD cells without raw extras", () => {
    const rows = [{ pid: 11, fd: "7", path: "PRIVATE" }, { pid: 11, fd: "cwd" },
      { pid: 22, fd: "rtd" }, { pid: 33, fd: "txt" }, { pid: 33, fd: "mem" }];
    const value = retirementHolderDetails(rows, 11, 22);
    expect(value).toMatchObject({ unavailable: false, totalRecords: 5, actorCount: 3, actorsTruncated: false });
    expect(value.actors).toEqual([
      { pid: 11, controller: true, child: false, recordCount: 2, recordsTruncated: false, fds: [[0, 7], [1, "NOT_CAPTURED"]] },
      { pid: 22, controller: false, child: true, recordCount: 1, recordsTruncated: false, fds: [[2, "NOT_CAPTURED"]] },
      { pid: 33, controller: false, child: false, recordCount: 2, recordsTruncated: false, fds: [[3, "NOT_CAPTURED"], [4, "NOT_CAPTURED"]] },
    ]);
    expect(JSON.stringify(value)).not.toContain("PRIVATE");
  });
  it("caps four actors/eight FD cells each while retaining actual totals and truncation", () => {
    const rows = Array.from({ length: 5 }, (_, actor) => Array.from({ length: 9 }, (_, fd) => ({ pid: actor + 1, fd: String(fd) }))).flat();
    const value = retirementHolderDetails(rows, 1, 2);
    expect(value).toMatchObject({ totalRecords: 45, actorCount: 5, actorsTruncated: true });
    expect(value.actors).toHaveLength(4);
    for (const actor of value.actors) {
      expect(actor.recordCount).toBe(9); expect(actor.recordsTruncated).toBe(true); expect(actor.fds).toHaveLength(8);
    }
    expect(value.actors.some(actor => actor.pid === 5)).toBe(false);
  });
  it("uses NOT_CAPTURED rather than zero/unknown raw labels and never custom conversion", () => {
    const label = { toString() { throw new Error("conversion forbidden"); } };
    const value = retirementHolderDetails([{ pid: 1, fd: label }, { pid: 1, fd: "99999999999" }, { pid: 1, fd: "unrecognized" }], undefined, NaN);
    expect(value.actors[0]).toMatchObject({ controller: "NOT_CAPTURED", child: "NOT_CAPTURED",
      fds: [[5, "NOT_CAPTURED"], [5, "NOT_CAPTURED"], [5, "NOT_CAPTURED"]] });
    expect(JSON.stringify(value)).not.toContain("unrecognized");
    expect(retirementHolderDetails([], 1, 2)).toMatchObject({ unavailable: false, totalRecords: 0, actorCount: 0 });
  });
  it("returns explicit unavailable detail for invalid/throwing input without replacing failure", () => {
    const throwing = { get pid() { throw new Error("controlled diagnostic read failure"); } };
    for (const rows of [undefined, null, {}, [null], [{ pid: -1, fd: "1" }], [throwing], Array(2049).fill({ pid: 1, fd: "1" })]) {
      expect(() => retirementHolderDetails(rows, 1, 2)).not.toThrow();
      expect(retirementHolderDetails(rows, 1, 2)).toMatchObject({ unavailable: true, totalRecords: "NOT_CAPTURED", actorCount: "NOT_CAPTURED", actors: [] });
    }
  });
  it("preserves the same retirement argument/evaluation and stays below the ASCII cause bound", () => {
    for (const closeObserved of [false, true]) {
      const closed = vi.fn(() => true); const root = vi.fn(() => true);
      const evidence = Object.freeze({ exited: true, closed: closeObserved && [1].every(closed), groupEmpty: true, roleHandlesEmpty: false, rootMatches: root() });
      const rows = Object.freeze(Array.from({ length: 2048 }, (_, i) => Object.freeze({ pid: i % 5 + 1, fd: "99999999999" })));
      const holders = retirementHolderDetails(rows, undefined, undefined);
      const cause = JSON.stringify({ v: 2, p: "retirement", ...evidence, groupCount: 0, closeObserved, holders });
      expect(retirementConfirmed(evidence)).toBe(false);
      expect(closed).toHaveBeenCalledTimes(closeObserved ? 1 : 0); expect(root).toHaveBeenCalledTimes(1);
      expect(evidence.roleHandlesEmpty).toBe(false); expect(rows).toHaveLength(2048);
      expect(cause.length).toBeLessThanOrEqual(2048); expect(Buffer.byteLength(cause, "utf8")).toBeLessThanOrEqual(2048);
      expect(cause).toMatch(/^[\x00-\x7f]*$/);
    }
  });
});
