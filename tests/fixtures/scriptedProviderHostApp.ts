import { isNativeToolScenario, nativeToolNames, nativeToolNewRegistry, nativeToolEnd, nativeToolPlans, nativeToolScenario, nativeToolPath, nativeToolNeedsNew, nativeToolCalls, nativeToolContent, nativeToolInput, assertNativeToolContext, assertNativeToolResult, inspectNativeToolFile, prepareNativeToolFile, type NativeToolKind, type NativeOwnership } from "./scriptedProviderNativeTools.js";
import { sdkBudgetLimits, assertQuietElapsedPlan, type SdkBudgetProfile } from "./scriptedProviderQuietElapsed.js";
import { entryRole } from "../../server/session/projection.js";
import { compactToolRead, inspectCompactToolFile, type CompactToolIdentity } from "./scriptedProviderCompactTool.js";
import { websiteStoryStartups, websiteOutput, websiteNames, websiteToolMarker, assertWebsiteStartups, assertWebsiteHistory, assertWebsiteTree, prepareWebsiteFiles, inspectWebsiteFiles, type WebsiteOwnership } from "./scriptedProviderWebsiteStoryRuntime.js";
import { assertCustomMessageHistory } from "./scriptedProviderCustomMessage.js";
import { recommendedAddonTurn, assertRecommendedAddonRegistry, type RecommendedAddonRegistry } from "./scriptedProviderRecommendedAddons.js";
import { assertRecommendedAddonContributions, assertRecommendedAddonHistory, assertRecommendedAddonTree } from "./recommendedAddonsRuntime.js";
import { githubReferenceBootstrap, assertGithubDescriptor, assertGithubUser, githubReferencePlan } from "./scriptedProviderGithubReference.js";
import { assertRecoveryHeader, assertRecoveryPreset, assertRecoverySnapshot, assertRecoveryAssistant, recoveryNodeMessage, captureVisualRecovery } from "./scriptedProviderVisualRecovery.js";
import { withNativeSessionSource, parseNativeSessionJsonl } from "./scriptedProviderNativeSource.js";
import { retrySnapshot, sdkRetrySettings, retryErrorPlan, assertRetryAssistant, type SdkRuntimePreset } from "./scriptedProviderRetry.js";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { isGalleryScenario, galleryContextReply, assertGalleryAssistant, type GalleryScenario } from "./scriptedProviderGallery.js";
import { visualInputs, visualQueuedInputs, isVisualScenario, isVisualAllocationScenario, assertVisualContext, type VisualScenario, type VisualAllocationScenario } from "./scriptedProviderVisual.js";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, openSync, closeSync, fstatSync, readSync, readlinkSync, type BigIntStats, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import WebSocket from "ws";
import { dirname, isAbsolute, join } from "node:path";
import { setImmediate as nextImmediate } from "node:timers/promises";
import { artifactPlan, type ArtifactScenario, prepareImageArtifacts, inspectImageArtifacts, assertImageArtifactSystem, type ImageArtifactOwnership } from "./scriptedProviderImageArtifact.js";
import { compactionPlans, isCompactionScenario, assertSummarySeedOwner, prepareSummaryFiles, inspectSummaryFiles, summaryReadIndexes, summaryReadMarker, summaryReadCallId, summaryReadText, compactionSeedInput, compactionSeedFinal, compactionSummaryText, branchInputB, branchReplyA, branchReplyB, compactionVisualReply, branchRetryFailure, assertEstimatedSummaryUsage, type CompactionScenario, type SummaryFileIdentity } from "./scriptedProviderCompaction.js";
import { isRevealScenario, isControlledRevealScenario, controlledRevealScenario, assertControlledRevealMessages, assertControlledRevealTree, revealPlans, revealFinal, type ControlledRevealKind, type ControlledRevealPhase, type ControlledRevealScenario } from "./scriptedProviderReveal.js";
import { isMarkdownScenario, markdownRead, markdownToolCallId, streamingMarkdownFixtureBlocks, benchmarkTrial, markdownResponse, type MarkdownScenario } from "./scriptedProviderMarkdown.js";
import { assertNextFourStartupCommands, isNextFourScenario, nextFourPlans, nextFourRead, nextFourText, nextFourToolCallId, assertNextFourResourceClosure, type NextFourScenario } from "./scriptedProviderNextFour.js";
import { assertSessionDefaultsStartup, isSessionDefaultsScenario, sessionDefaultsPlans, sessionDefaultsMember, assertSessionDefaultsName, assertSessionDefaultsResponse, assertSessionDefaultsHistory, type SessionDefaultsScenario, type SessionDefaultsRegistry } from "./scriptedProviderSessionDefaults.js";
import { attachmentPlans, isAttachmentScenario, attachmentBytes, attachmentReport, attachmentReportOutput, assertAttachmentDescriptor, type AttachmentBrowserScenario } from "./scriptedProviderAttachments.js";
import { inspectOwnedAttachment, inspectGalleryUpload } from "./scriptedProviderControl.js";
import type { FileMessageAttachment } from "../../server/shared/attachments.js";
import { API, MODEL, PROVIDER, TOOLS, isClosedCommandScenario, scriptedModelsConfig, ScriptedControl, plans, seededPlan, inputForRequest, isRuntimeScenario, isQueueScenario, isQuoteScenario, quotePlans, quoteAttachments, quoteSelectionFromSnapshot, assertQuoteInput, streamFollowSeed, queuePlans, sessionKey, providerTreeError, isMessageActionsScenario, type MessageActionsScenario, type QuoteScenario, type QuoteSelection, type QueueInputReceipt, type Binding, type Scenario, type RoleName, type RuntimeScenario } from "./scriptedProviderControl.js";
import { scriptedProjectRoot } from "./scriptedProviderSourceEvidence.js";
import { fixtureChannels, fixtureMismatch } from "../helpers/fixtureDiagnostics.js";

export interface ExecutableReceipt {
  readonly path: string; readonly sha256: string; readonly size: number; readonly mode: number; readonly uid: number;
  readonly dev: string; readonly ino: string; readonly mtimeNs: string; readonly ctimeNs: string;
  readonly expectedPin: "matched" | "not-requested";
}
export interface NodeReceipt extends ExecutableReceipt { readonly version: string; readonly platform: string; readonly arch: string }
function checkpoint(deadline: number): void { if (Date.now() >= deadline) throw new Error("Executable observation budget exhausted"); }
function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
/** Trust the caller's already-running Node runtime, not an arbitrary executable.
 * Identity/hash/change checks still apply; other binaries keep the strict mask.
 * This cooperative test harness is not a sandbox against concurrent hostile writers. */
export function executablePermissionMask(canonicalPath: string, canonicalCurrentNode: string): bigint {
  if (!isAbsolute(canonicalPath) || !isAbsolute(canonicalCurrentNode) || canonicalPath.includes("\0") || canonicalCurrentNode.includes("\0")) throw new Error("Canonical executable paths required");
  return canonicalPath === canonicalCurrentNode ? 0o6000n : 0o6022n;
}
/** Failure-only projection of the existing stat snapshot; no path, I/O or admission decision. */
export function executableRefusalDetails(stat: Pick<BigIntStats, "size" | "mode">, forbiddenMask = 0o6022n): string {
  const type = stat.mode & BigInt(constants.S_IFMT); const size = stat.size.toString();
  return [
    fixtureMismatch("regularFile", true, type === BigInt(constants.S_IFREG)),
    fixtureMismatch("symbolicLink", false, type === BigInt(constants.S_IFLNK)),
    `sizeBytes=${size.length <= 24 ? size : "out-of-range"}; limitBytes=167772160`,
    fixtureMismatch("hasExecuteBit", true, (stat.mode & 0o111n) !== 0n),
    `permissionOctal=${(stat.mode & 0o7777n).toString(8).padStart(4, "0")}; forbiddenBitsOctal=${(stat.mode & forbiddenMask).toString(8).padStart(4, "0")}`,
  ].join("; ");
}
function measureExecutable(path: string, expectedSha?: string, deadline = Infinity): ExecutableReceipt {
  if (expectedSha !== undefined && !/^[a-f0-9]{64}$/.test(expectedSha)) throw new Error("Invalid expected executable digest");
  checkpoint(deadline); const canonical = realpathSync(path); const before = lstatSync(canonical, { bigint: true });
  const forbiddenMask = executablePermissionMask(canonical, realpathSync(process.execPath));
  if (!before.isFile() || before.isSymbolicLink() || before.size < 1n || before.size > 160n * 1024n * 1024n
    || (before.mode & 0o111n) === 0n || (before.mode & forbiddenMask) !== 0n) throw new Error(`Executable type/size/mode refused; ${executableRefusalDetails(before, forbiddenMask)}`);
  const fd = openSync(canonical, constants.O_RDONLY | constants.O_NOFOLLOW); let failed = false; let primary: unknown;
  try {
    if (!sameFile(before, fstatSync(fd, { bigint: true }))) throw new Error("Executable FD identity changed");
    const hash = createHash("sha256"); const chunk = Buffer.alloc(65_536); let offset = 0; const size = Number(before.size);
    while (offset < size) {
      checkpoint(deadline); const count = readSync(fd, chunk, 0, Math.min(chunk.length, size - offset), offset);
      if (!count) throw new Error("Executable truncated during measurement"); hash.update(chunk.subarray(0, count)); offset += count;
    }
    if (readSync(fd, chunk, 0, 1, offset) !== 0 || !sameFile(before, fstatSync(fd, { bigint: true }))
      || !sameFile(before, lstatSync(canonical, { bigint: true })) || realpathSync(path) !== canonical) throw new Error("Executable changed during measurement");
    checkpoint(deadline); const sha256 = hash.digest("hex");
    if (expectedSha !== undefined && sha256 !== expectedSha) throw new Error("Expected executable digest mismatch");
    return Object.freeze({ path: canonical, sha256, size, mode: Number(before.mode & 0o7777n), uid: Number(before.uid), dev: String(before.dev), ino: String(before.ino),
      mtimeNs: String(before.mtimeNs), ctimeNs: String(before.ctimeNs), expectedPin: expectedSha === undefined ? "not-requested" : "matched" });
  } catch (cause) { failed = true; primary = cause; throw cause; }
  finally {
    try { closeSync(fd); } catch (cause) { if (failed) throw new AggregateError([primary, cause], "Executable observation/FD close failures"); throw cause; }
  }
}
export function measureCurrentNode(expectedSha?: string, deadline = Infinity): NodeReceipt {
  return Object.freeze({ ...measureExecutable(realpathSync(process.execPath), expectedSha, deadline), version: process.version, platform: process.platform, arch: process.arch });
}
function verifyExecutable(receipt: ExecutableReceipt, deadline = Infinity): void {
  const actual = measureExecutable(receipt.path, undefined, deadline);
  for (const key of ["path", "sha256", "size", "mode", "uid", "dev", "ino", "mtimeNs", "ctimeNs"] as const) if (actual[key] !== receipt[key]) throw new Error("Admitted executable changed");
}
export function scriptedTempParent(): string {
  if ((process.platform !== "darwin" && process.platform !== "linux") || !process.getuid || !process.geteuid || process.getuid() !== process.geteuid()) throw new Error("POSIX macOS/Linux identity required");
  const parent = realpathSync(tmpdir()); const value = lstatSync(parent);
  if (!value.isDirectory() || value.isSymbolicLink()) throw new Error("Canonical temp parent refused");
  assertScriptedContextAncestors(parent); return parent;
}
type ObserverPlatform = "darwin" | "linux";
export interface ObserverResult { readonly status: number | null; readonly signal: NodeJS.Signals | null; readonly stdout: string; readonly stderr: string; readonly error?: Error }
function observerText(result: ObserverResult, statuses: readonly number[]): string {
  if (result.error || result.signal !== null || result.status === null || !statuses.includes(result.status) || result.stderr !== "" || Buffer.byteLength(result.stdout) > 16_384) {
    throw new Error("Owned observer UNKNOWN", { cause: result.error ?? { status: result.status, signal: result.signal, stderr: result.stderr } });
  }
  return result.stdout;
}
function numericPid(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2147483647; }
export function parseKernelIdentity(result: ObserverResult, pid: number, platform: ObserverPlatform): (ProcessStartIdentity & { ppid: number }) | undefined {
  const data = record(JSON.parse(observerText(result, [0])));
  if (!numericPid(pid) || data.pid !== pid || data.platform !== platform) throw new Error("Kernel identity scope mismatch");
  if (data.state === "absent" && data.reason === "process-gone") return undefined;
  const birth = platform === "darwin" ? /^darwin:[1-9][0-9]{0,18}:[0-9]{1,6}$/ : /^linux:[1-9][0-9]{0,19}$/;
  if (data.state !== "present" || !numericPid(data.pgid) || typeof data.ppid !== "number" || !Number.isSafeInteger(data.ppid) || data.ppid < 0 || data.ppid > 2147483647
    || typeof data.uid !== "number" || !Number.isSafeInteger(data.uid) || data.uid < 0 || data.uid > 4294967295 || typeof data.started !== "string" || !birth.test(data.started)) throw new Error("Kernel identity UNKNOWN");
  return { pid, ppid: data.ppid, pgid: data.pgid, uid: data.uid, started: data.started };
}
export function groupObserverArguments(platform: ObserverPlatform, pgid: number): string[] {
  if (!numericPid(pgid)) throw new Error("Invalid scoped group");
  return platform === "darwin" ? ["-a", "-g", String(pgid)] : ["-g", String(pgid)];
}
export function parseGroupObservation(result: ObserverResult): number[] {
  const text = observerText(result, [0, 1]);
  if (result.status === 1 && text === "") return [];
  if (result.status !== 0 || !/^(?:[1-9][0-9]*\n)+$/.test(text)) throw new Error("Group observation UNKNOWN");
  const pids = text.trimEnd().split("\n").map(Number);
  if (pids.length > 2048 || pids.some(pid => !numericPid(pid)) || new Set(pids).size !== pids.length) throw new Error("Group observation bound/schema");
  return pids;
}
export function rootHandleObserverArguments(root: string): string[] {
  if (!isAbsolute(root) || root.includes("\0") || root.length > 4096) throw new Error("Invalid owned observer root");
  return ["-nP", "-a", "+D", root, "-F", "pf"];
}
export function parseRootHandles(result: ObserverResult): { empty: boolean; files: Array<{ pid: number; fd: string }> } {
  const text = observerText(result, [0, 1]);
  if (result.status === 1 && text === "") return { empty: true, files: [] };
  if (!text.endsWith("\n") || text === "") throw new Error("Role handle observation UNKNOWN");
  const files: Array<{ pid: number; fd: string }> = []; let pid: number | undefined; let hasFile = false;
  for (const line of text.slice(0, -1).split("\n")) {
    if (/^p[1-9][0-9]*$/.test(line)) {
      if (pid !== undefined && !hasFile) throw new Error("Missing mandatory lsof file field");
      pid = Number(line.slice(1)); if (!numericPid(pid)) throw new Error("Invalid lsof PID"); hasFile = false;
    } else if (/^f(?:[0-9]+|cwd|rtd|txt|mem)$/.test(line) && pid !== undefined) { files.push({ pid, fd: line.slice(1) }); hasFile = true; }
    else throw new Error("Unsupported lsof field; handles UNKNOWN");
    if (files.length > 2048) throw new Error("Role handle field bound");
  }
  if (!hasFile || !files.length) throw new Error("Missing mandatory lsof file record");
  // Status1 may be partial selection. Presence is not completeness; empty is only the separately calibrated signature.
  return { empty: false, files };
}
/** Failure-only projection of ALREADY parsed role selection, never signal authority.
 * FD tuples: numeric=0, cwd=1, rtd=2, txt=3, mem=4, unavailable=5. */
export function retirementHolderDetails(files: unknown, controllerPid: unknown, childPid: unknown) {
  const missing = { unavailable: true, totalRecords: "NOT_CAPTURED" as const, actorCount: "NOT_CAPTURED" as const,
    actorsTruncated: "NOT_CAPTURED" as const, actors: [] };
  type Actor = { pid: number; controller: boolean | "NOT_CAPTURED"; child: boolean | "NOT_CAPTURED";
    recordCount: number; recordsTruncated: boolean; fds: Array<[number, number | "NOT_CAPTURED"]> };
  try {
    if (!Array.isArray(files) || files.length > 2048) return missing;
    const seen = new Set<number>(); const actors: Actor[] = [];
    for (const value of files) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return missing;
      const row = value as { pid?: unknown; fd?: unknown }; const pid = row.pid;
      if (!numericPid(pid)) return missing;
      seen.add(pid);
      let actor = actors.find(item => item.pid === pid);
      if (!actor && actors.length < 4) {
        actor = { pid, controller: numericPid(controllerPid) ? pid === controllerPid : "NOT_CAPTURED",
          child: numericPid(childPid) ? pid === childPid : "NOT_CAPTURED",
          recordCount: 0, recordsTruncated: false, fds: [] };
        actors.push(actor);
      }
      if (!actor) continue;
      actor.recordCount++;
      if (actor.fds.length >= 8) { actor.recordsTruncated = true; continue; }
      const label = row.fd; let kind = 5; let fd: number | "NOT_CAPTURED" = "NOT_CAPTURED";
      if (typeof label === "string") {
        if (label.length <= 10 && /^[0-9]+$/.test(label)) {
          const number = Number(label);
          if (Number.isSafeInteger(number) && number <= 2147483647) { kind = 0; fd = number; }
        } else {
          const index = ["cwd", "rtd", "txt", "mem"].indexOf(label);
          if (index >= 0) kind = index + 1;
        }
      }
      actor.fds.push([kind, fd]);
    }
    return { unavailable: false, totalRecords: files.length, actorCount: seen.size,
      actorsTruncated: seen.size > actors.length, actors };
  } catch {
    // Diagnostic uncertainty must never replace the original retirement error.
    return missing;
  }
}
function observerPlatform(): ObserverPlatform {
  if (process.platform !== "darwin" && process.platform !== "linux") throw new Error("Unsupported observer platform"); return process.platform;
}
export type ObserverTool = "python" | "pgrep" | "lsof";
export function observerToolCandidates(tool: ObserverTool, platform: ObserverPlatform): readonly string[] {
  if (platform !== "darwin" && platform !== "linux") throw new Error("Unsupported observer platform");
  return tool === "python" ? (platform === "darwin" ? [
    "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/3.9/bin/python3.9",
    "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/Current/bin/python3",
  ] : ["/usr/bin/python3"]) : tool === "pgrep" ? ["/usr/bin/pgrep"] : platform === "darwin" ? ["/usr/sbin/lsof"] : ["/usr/bin/lsof", "/usr/sbin/lsof"];
}
/** Canonical targets only: never execute PATH, cwd, or an arbitrary symlink target. */
export function observerTargetAllowed(tool: ObserverTool, platform: ObserverPlatform, path: string): boolean {
  if (tool !== "python") return observerToolCandidates(tool, platform).includes(path);
  return platform === "linux" ? /^\/usr\/bin\/python3(?:\.[0-9]+)?$/.test(path)
    : /^\/Library\/Developer\/CommandLineTools\/Library\/Frameworks\/Python3\.framework\/Versions\/3\.[0-9]+\/bin\/python3(?:\.[0-9]+)?$/.test(path);
}
/** Resolver seam returns undefined only for absent files; permissions/errors fail closed. */
export function resolveObserverToolPath(tool: ObserverTool, platform: ObserverPlatform, resolve: (candidate: string) => string | undefined): string {
  const candidates = observerToolCandidates(tool, platform);
  for (const candidate of candidates) {
    const path = resolve(candidate);
    if (path === undefined) continue;
    if (!observerTargetAllowed(tool, platform, path)) throw new Error(`Observer ${tool} executable outside trusted system installations; expected ${candidates.join(" or ")}`);
    return path;
  }
  throw new Error(`Required ${tool} observer unavailable on ${platform}; checked ${candidates.join(", ")}. Install ${tool} with your system package manager (macOS Python: Xcode command line tools). Process/group/FD inspection is required; PATH overrides are not used.`);
}
function admitObserverTool(tool: ObserverTool, platform: ObserverPlatform, deadline: number): ExecutableReceipt {
  const path = resolveObserverToolPath(tool, platform, candidate => {
    try { return realpathSync(candidate); } catch (cause) {
      if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined; throw cause;
    }
  });
  const receipt = measureExecutable(path, undefined, deadline);
  if (receipt.path !== path || !observerTargetAllowed(tool, platform, receipt.path)) throw new Error("Observer canonical target changed during admission");
  if (receipt.uid !== 0) throw new Error("Observer executable must be public root-owned code"); return receipt;
}
// Fixed, private, isolated helper. No commands/names/environment are returned. Darwin ABI matches the reviewed public headers/probe.
const IDENTITY_SCRIPT = String.raw`import ctypes, errno, json, os, sys
class Gone(Exception): pass
def bounded(path, cap):
    try:
        fd=os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            data=os.read(fd, cap+1)
            if len(data)>cap: raise RuntimeError('BOUND')
            return data
        finally: os.close(fd)
    except OSError as error:
        if error.errno in (errno.ENOENT, errno.ESRCH):
            # The known Node caller must remain visible; missing/unsupported procfs is UNKNOWN, not gone.
            os.stat('/proc/'+str(os.getppid()))
            try: os.stat('/proc/'+str(target))
            except OSError as gone:
                if gone.errno in (errno.ENOENT, errno.ESRCH): raise Gone()
        raise
def linux_read():
    stat=bounded('/proc/'+str(target)+'/stat',4096)
    end=stat.rfind(b') ')
    if not stat.startswith(str(target).encode()+b' (') or end<0: raise RuntimeError('STAT')
    fields=stat[end+2:].split()
    if len(fields)<20 or len(fields[0])!=1: raise RuntimeError('STAT_FIELDS')
    ppid=int(fields[1]); pgid=int(fields[2]); ticks=int(fields[19])
    status=bounded('/proc/'+str(target)+'/status',16384)
    selected={}
    for line in status.splitlines():
        key, sep, value=line.partition(b':')
        if key in (b'Pid',b'PPid',b'Uid'):
            if key in selected: raise RuntimeError('DUPLICATE_STATUS')
            selected[key]=value.split()
    if selected.get(b'Pid')!=[str(target).encode()] or selected.get(b'PPid')!=[str(ppid).encode()] or len(selected.get(b'Uid',[]))!=4: raise RuntimeError('STATUS')
    uid=int(selected[b'Uid'][1])
    if ticks<1: raise RuntimeError('START')
    return dict(pid=target,ppid=ppid,pgid=pgid,uid=uid,started='linux:'+str(ticks))
def darwin_reader():
    class BsdInfo(ctypes.Structure):
        _fields_=[('pbi_flags',ctypes.c_uint32),('pbi_status',ctypes.c_uint32),('pbi_xstatus',ctypes.c_uint32),('pbi_pid',ctypes.c_uint32),('pbi_ppid',ctypes.c_uint32),('pbi_uid',ctypes.c_uint32),('pbi_gid',ctypes.c_uint32),('pbi_ruid',ctypes.c_uint32),('pbi_rgid',ctypes.c_uint32),('pbi_svuid',ctypes.c_uint32),('pbi_svgid',ctypes.c_uint32),('rfu_1',ctypes.c_uint32),('pbi_comm',ctypes.c_char*16),('pbi_name',ctypes.c_char*32),('pbi_nfiles',ctypes.c_uint32),('pbi_pgid',ctypes.c_uint32),('pbi_pjobc',ctypes.c_uint32),('e_tdev',ctypes.c_uint32),('e_tpgid',ctypes.c_uint32),('pbi_nice',ctypes.c_int32),('pbi_start_tvsec',ctypes.c_uint64),('pbi_start_tvusec',ctypes.c_uint64)]
    if ctypes.sizeof(BsdInfo)!=136 or [getattr(BsdInfo,k).offset for k in ['pbi_pid','pbi_ppid','pbi_uid','pbi_pgid','pbi_start_tvsec','pbi_start_tvusec']]!=[12,16,20,100,120,128]: raise RuntimeError('ABI')
    lib=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True); fn=lib.proc_pidinfo
    fn.argtypes=[ctypes.c_int,ctypes.c_int,ctypes.c_uint64,ctypes.c_void_p,ctypes.c_int]; fn.restype=ctypes.c_int
    def read():
        info=BsdInfo(); ctypes.set_errno(0); size=fn(target,3,0,ctypes.byref(info),ctypes.sizeof(info))
        if size!=ctypes.sizeof(info):
            if ctypes.get_errno()==errno.ESRCH: raise Gone()
            raise RuntimeError('LIBPROC_UNKNOWN')
        if info.pbi_pid!=target or info.pbi_start_tvsec<1 or info.pbi_start_tvusec>=1000000: raise RuntimeError('IDENTITY')
        return dict(pid=int(info.pbi_pid),ppid=int(info.pbi_ppid),pgid=int(info.pbi_pgid),uid=int(info.pbi_uid),started='darwin:'+str(info.pbi_start_tvsec)+':'+str(info.pbi_start_tvusec))
    return read
try:
    if len(sys.argv)!=2 or not sys.argv[1].isascii() or not sys.argv[1].isdigit(): raise RuntimeError('SCOPE')
    target=int(sys.argv[1])
    if target<1 or target>2147483647: raise RuntimeError('PID')
    read=darwin_reader() if sys.platform=='darwin' else linux_read if sys.platform=='linux' else None
    if read is None: raise RuntimeError('PLATFORM')
    a=read(); b=read()
    if a!=b: raise RuntimeError('UNSTABLE')
    result=dict(state='present',platform=sys.platform,**a)
except Gone:
    result=dict(state='absent',reason='process-gone',platform=sys.platform,pid=target)
except BaseException:
    result=dict(state='unknown',reason='observer-error')
encoded=json.dumps(result,separators=(',',':'))
if len(encoded.encode('ascii'))>4096: raise RuntimeError('OUTPUT_BOUND')
print(encoded)
`;

export interface OwnedListenerReceipt { readonly pid: number; readonly fd: number; readonly origin: string }
export function parseOwnedListener(result: ObserverResult, pid: number): OwnedListenerReceipt {
  const text = observerText(result, [0]);
  if (!numericPid(pid) || !text.endsWith("\0\n")) throw new Error("Listener framing/actor UNKNOWN");
  const records: Array<Map<string, string>> = []; let current: Map<string, string> | undefined; let processSeen = false;
  const fields = text.split("\0");
  if (fields.length > 128) throw new Error("Listener field bound");
  for (let index = 0; index < fields.length; index++) {
    let field = fields[index];
    if (field === "\n" && index === fields.length - 1) continue;
    if (!field || field === "\n") throw new Error("Unsupported empty listener field");
    if (field.startsWith("\n")) {
      field = field.slice(1); if (!field.startsWith("f")) throw new Error("Unsupported listener set boundary");
    }
    if (!/^[\x20-\x7e]+$/.test(field) || field.length > 256) throw new Error("Unsupported listener field framing");
    const tag = field[0]; const value = field.slice(1);
    if (tag === "p") {
      if (processSeen || value !== String(pid) || current) throw new Error("Foreign/duplicate listener PID"); processSeen = true;
    } else if (tag === "f") {
      if (!processSeen || !/^[0-9]{1,10}$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > 2147483647) throw new Error("Invalid listener FD");
      current = new Map([["f", value]]); records.push(current); if (records.length > 1) throw new Error("Ambiguous owned listeners");
    } else {
      if (!current || !tag || !["t", "P", "n", "T"].includes(tag)) throw new Error("Unknown listener field");
      const key = tag === "T" ? field.slice(0, 3) : tag;
      if (current.has(key)) throw new Error("Duplicate listener field");
      if (tag === "T" && !/^T(?:ST=LISTEN|QR=[0-9]{1,10}|QS=[0-9]{1,10})$/.test(field)) throw new Error("Unsupported TCP state/queue");
      current.set(key, tag === "T" ? field.slice(3) : value);
    }
  }
  const row = records[0];
  if (!processSeen || records.length !== 1 || !row || row.get("t") !== "IPv4" || row.get("P") !== "TCP" || row.get("TST") !== "=LISTEN") throw new Error("Expected one IPv4 TCP LISTEN socket");
  const address = row.get("n") ?? ""; const match = /^127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(address);
  if (!match || Number(match[1]) > 65535) throw new Error("Listener address/port refused");
  return Object.freeze({ pid, fd: Number(row.get("f")), origin: `http://${address}` });
}
export function assertLiveListenerActor(admitted: ProcessStartIdentity, current: ProcessStartIdentity | undefined,
  state: Pick<ChildProcess, "exitCode" | "signalCode">, rootMatches: boolean): void {
  if (!rootMatches || state.exitCode !== null || state.signalCode !== null || !current || !numericPid(admitted.pid)
    || !numericPid(admitted.ppid) || !Number.isSafeInteger(admitted.uid) || admitted.uid < 0 || !admitted.started || admitted.pid !== admitted.pgid || current.pid !== admitted.pid || current.ppid !== admitted.ppid || current.pgid !== admitted.pgid
    || current.uid !== admitted.uid || current.started !== admitted.started) throw new Error("Listener actor/root identity UNKNOWN");
}
export function controlledTerminationConfirmed(requested: boolean, forced: boolean, code: number | null, signal: NodeJS.Signals | null): boolean {
  return requested && !forced && code === null && signal === "SIGTERM";
}
/** Observed close does not erase an earlier sticky client/wire failure. */
export function clientSettlementConfirmed(closures: readonly { status: "fulfilled" | "rejected" }[], failures: readonly Error[]): boolean {
  return failures.length === 0 && closures.every(item => item.status === "fulfilled");
}
export interface ScriptedOwnedClient { close(): Promise<void>; failure?(): unknown }
/** Preserve original causes even when close fulfills after a retained transport failure. */
export async function settleScriptedClient(client: ScriptedOwnedClient): Promise<void> {
  const failures: unknown[] = [];
  try { await client.close(); } catch (cause) { failures.push(cause); }
  try { const retained = client.failure?.(); if (retained !== undefined && !failures.includes(retained)) failures.push(retained); }
  catch (cause) { if (!failures.includes(cause)) failures.push(cause); }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Owned client close/retained transport failures");
}
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
export function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Expected HTTP object"); return value;
}
export function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length > 512) throw new Error("Expected bounded HTTP array"); return value.map(record);
}
/** SAME fail-closed scanner for actual runtime discovery paths; callback is a rootless unit seam. */
export function assertScriptedContextAncestors(path: string, exists: (path: string) => boolean = existsSync): void {
  let depth = 0;
  for (let current = path;; current = dirname(current), depth++) {
    for (const name of ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD", ".agents/skills", ".pi/extensions", ".pi/web/extensions", ".pi/skills", ".pi/prompts", ".pi/themes", ".pi/settings.json", ".pi/SYSTEM.md", ".pi/APPEND_SYSTEM.md"]) {
      const candidate = join(current, name);
      if (!exists(candidate)) continue;
      throw new Error(`Unknown context/resource ancestor; refusing app allocation (${name}; depth=${depth})`);
    }
    if (dirname(current) === current) break;
  }
}
export function scriptedHostLaunchPaths(sourceRoot: string, role: RoleRootReceipt, workspace: RoleRootReceipt,
  physical: Readonly<{ canonicalPath: string; isDirectory: boolean; isSymbolicLink: boolean }>): Readonly<{ cwd: string; server: string; loader: string; tsconfig: string }> {
  if (sourceRoot !== scriptedProjectRoot || !isAbsolute(role.path) || !isAbsolute(workspace.path) || workspace.path !== join(role.path, "workspace") || workspace.mode !== 0o700 || role.mode !== 0o700
    || !physical || physical.isDirectory !== true || physical.isSymbolicLink !== false || physical.canonicalPath !== workspace.path
    || workspace.uid !== role.uid || workspace.dev !== role.dev || workspace.ino <= 0 || role.ino <= 0
    || ![role.dev, role.ino, role.uid, workspace.dev, workspace.ino, workspace.uid].every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error("Owned workspace launch identity refused");
  return Object.freeze({ cwd: workspace.path, server: join(sourceRoot, "server.ts"), loader: join(sourceRoot, "node_modules/tsx/dist/loader.mjs"), tsconfig: join(sourceRoot, "tsconfig.json") });
}
export function assertScriptedBundledResources(extensionNames: readonly string[]): void {
  if (extensionNames.join("\0") !== "auto-session-name.ts") throw new Error("Unexpected bundled source resource; expected only auto-session-name.ts");
}
/** Resource provenance remains physical and owned, independent of source content edits. */
function assertScriptedResourceFile(relative: string): void {
  const root = lstatSync(scriptedProjectRoot);
  if (!root.isDirectory() || root.isSymbolicLink() || realpathSync(scriptedProjectRoot) !== scriptedProjectRoot || root.uid !== process.getuid?.()) throw new Error("Resource checkout identity refused");
  let path = scriptedProjectRoot;
  const parts = relative.split("/");
  for (const [index, part] of parts.entries()) {
    path = join(path, part); const item = lstatSync(path);
    if (item.isSymbolicLink() || item.uid !== root.uid || item.dev !== root.dev || (item.mode & 0o022) !== 0
      || (index === parts.length - 1 ? !item.isFile() : !item.isDirectory())) throw new Error("Resource containment/ownership/type refused");
  }
}
function privateFile(path: string, contents: string): void { if (contents.length > 16_384) throw new Error("Role file bound"); writeFileSync(path, contents, { flag: "wx", mode: 0o600 }); }

export type BudgetPhase = "work" | "cleanup";
/** Fixed cooperative lifecycle, selected before construction. Not syscall preemption. */
export class ScriptedLifecycleBudget {
  readonly workDeadline: number;
  readonly deadline: number;
  constructor(private readonly now: () => number = Date.now, readonly profile: SdkBudgetProfile = "standard") {
    const limits = sdkBudgetLimits(profile); const start = now(); this.workDeadline = start + limits.work; this.deadline = start + limits.life;
  }
  remaining(phase: BudgetPhase, cap = 10_000): number {
    const remaining = Math.min(cap, (phase === "work" ? this.workDeadline : this.deadline) - this.now());
    if (remaining <= 0) throw new Error(`Fixture ${phase} budget exhausted; outstanding ownership not cancelled`);
    return Math.floor(remaining);
  }
}
type StartupChannel = "stdout" | "stderr";
/** Byte-bounded per-channel lines: scan completed lines once, never rescan a growing partial line. */
export class ScriptedStartupLineClassifier {
  private readonly channels = { stdout: { bytes: Buffer.alloc(8192), length: 0 }, stderr: { bytes: Buffer.alloc(8192), length: 0 } };
  private total = 0;
  private unknown = false;
  listenerObserved = false;
  registrationFailure = false;
  get observedBytes(): number { return this.total; }
  private inspect(channel: StartupChannel): void {
    const value = this.channels[channel]; const line = value.bytes.subarray(0, value.length).toString("utf8"); value.length = 0;
    if (channel === "stdout" && line.includes("pi-web listening on http://127.0.0.1:0")) this.listenerObserved = true;
    if (/Error:|UnhandledPromiseRejection/.test(line)
      || /\[extensions\]\s+(?:failed path=|load failed\b|extension-free fallback failed\b|continuing without extensions\b)/.test(line)
      || /Extension fetch timed out after\b/.test(line)) this.registrationFailure = true;
  }
  feed(channel: StartupChannel, chunk: Buffer): void {
    if (this.unknown) throw new Error("Startup classifier UNKNOWN");
    if (chunk.length > 256 * 1024 - this.total) { this.unknown = true; throw new Error("Child diagnostic byte bound exceeded; classifier UNKNOWN"); }
    this.total += chunk.length; const value = this.channels[channel]; let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset); const end = newline === -1 ? chunk.length : newline;
      const count = end - offset;
      if (count > 8192 - value.length) { this.unknown = true; throw new Error("Startup diagnostic line bound exceeded; classifier UNKNOWN"); }
      chunk.copy(value.bytes, value.length, offset, end); value.length += count;
      if (newline !== -1) { this.inspect(channel); offset = newline + 1; } else offset = end;
    }
  }
  flush(): void {
    if (this.unknown) throw new Error("Startup classifier UNKNOWN");
    for (const channel of ["stdout", "stderr"] as const) if (this.channels[channel].length) this.inspect(channel);
  }
}
export type StartupReason = "CLI_SETUP_FAILED" | "PROVIDER_DIAGNOSTICS_FAILED" | "READINESS_REJECTED" | "READINESS_BUDGET_FAILED" | "STARTUP_CATCH";
export interface StartupFailureMetadata {
  reason: StartupReason;
  phase: "ready-observer" | "ready-classifier" | "startup-catch";
  observedFailureAt: string;
  listenerObserved: boolean | "unknown";
  registrationFailure: boolean | "unknown";
  diagnosticBoundExceeded: boolean;
  loadedReceiptsCount: number | "unknown";
  attemptsCount: number | "unknown";
  pidIdentityStatus: "admitted" | "unknown";
  exitObserved: boolean;
  closeObserved: boolean;
}
/** Fixed 4KiB head + 4KiB non-overlapping ring tail per channel; no retained input chunks. */
export class ScriptedStartupDiagnostics {
  private readonly channels = {
    stdout: { head: Buffer.alloc(4096), tail: Buffer.alloc(4096), headLength: 0, tailLength: 0, tailOffset: 0, bytes: 0, chunks: 0, saturated: false },
    stderr: { head: Buffer.alloc(4096), tail: Buffer.alloc(4096), headLength: 0, tailLength: 0, tailOffset: 0, bytes: 0, chunks: 0, saturated: false },
  };
  observe(channel: StartupChannel, chunk: Buffer): void {
    const value = this.channels[channel];
    value.saturated ||= value.bytes > Number.MAX_SAFE_INTEGER - chunk.length || value.chunks === Number.MAX_SAFE_INTEGER;
    value.bytes = Math.min(Number.MAX_SAFE_INTEGER, value.bytes + chunk.length); value.chunks = Math.min(Number.MAX_SAFE_INTEGER, value.chunks + 1);
    const headCount = Math.min(chunk.length, 4096 - value.headLength);
    chunk.copy(value.head, value.headLength, 0, headCount); value.headLength += headCount;
    const remaining = chunk.length - headCount;
    if (remaining >= 4096) {
      chunk.copy(value.tail, 0, chunk.length - 4096, chunk.length); value.tailLength = 4096; value.tailOffset = 0;
    } else if (remaining > 0) {
      const first = Math.min(remaining, 4096 - value.tailOffset);
      chunk.copy(value.tail, value.tailOffset, headCount, headCount + first);
      chunk.copy(value.tail, 0, headCount + first, chunk.length);
      value.tailOffset = (value.tailOffset + remaining) % 4096; value.tailLength = Math.min(4096, value.tailLength + remaining);
    }
  }
  snapshot() {
    const channelSnapshot = (channel: StartupChannel) => {
      const value = this.channels[channel]; const tail = Buffer.alloc(value.tailLength);
      const start = value.tailLength === 4096 ? value.tailOffset : 0; const first = Math.min(value.tailLength, 4096 - start);
      value.tail.copy(tail, 0, start, start + first); value.tail.copy(tail, first, 0, value.tailLength - first);
      return { channel, observedBytes: value.bytes, observedChunks: value.chunks, counterSaturated: value.saturated,
        keptHeadBytes: value.headLength, keptTailBytes: value.tailLength, truncated: value.saturated || value.bytes > value.headLength + value.tailLength,
        headBase64: value.head.subarray(0, value.headLength).toString("base64"), tailBase64: tail.toString("base64") };
    };
    const stdout = channelSnapshot("stdout"); const stderr = channelSnapshot("stderr");
    return { rawCapacityBytes: 16_384, totalKeptBytes: stdout.keptHeadBytes + stdout.keptTailBytes + stderr.keptHeadBytes + stderr.keptTailBytes,
      truncated: stdout.truncated || stderr.truncated, totalObservedBytes: Math.min(Number.MAX_SAFE_INTEGER, stdout.observedBytes + stderr.observedBytes),
      totalObservedChunks: Math.min(Number.MAX_SAFE_INTEGER, stdout.observedChunks + stderr.observedChunks),
      totalCounterSaturated: stdout.counterSaturated || stderr.counterSaturated || stdout.observedBytes > Number.MAX_SAFE_INTEGER - stderr.observedBytes || stdout.observedChunks > Number.MAX_SAFE_INTEGER - stderr.observedChunks,
      stdout, stderr };
  }
}
/** Failure-only fixed private leaf. Diagnostic publication has NO process signal/admission authority. */
export function captureScriptedStartupDiagnostics(primary: unknown, root: RoleRootReceipt, diagnostics: ScriptedStartupDiagnostics,
  metadata: StartupFailureMetadata, budget: ScriptedLifecycleBudget, hasAdmittedIdentity: boolean): unknown {
  try {
    budget.remaining("cleanup");
    if (!hasAdmittedIdentity) throw new Error("Startup capture lacks acknowledged process identity; retained root");
    const value = lstatSync(root.path);
    if (!value.isDirectory() || value.isSymbolicLink() || realpathSync(root.path) !== root.path || value.dev !== root.dev || value.ino !== root.ino
      || value.uid !== root.uid || root.uid !== process.getuid?.() || root.mode !== 0o700 || (value.mode & 0o7777) !== root.mode) throw new Error("Startup capture root identity mismatch");
    const reasons: readonly StartupReason[] = ["CLI_SETUP_FAILED", "PROVIDER_DIAGNOSTICS_FAILED", "READINESS_REJECTED", "READINESS_BUDGET_FAILED", "STARTUP_CATCH"];
    if (!reasons.includes(metadata.reason) || !["ready-observer", "ready-classifier", "startup-catch"].includes(metadata.phase)
      || typeof metadata.observedFailureAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(metadata.observedFailureAt)
      || ![metadata.listenerObserved, metadata.registrationFailure].every(flag => typeof flag === "boolean" || flag === "unknown")
      || ![metadata.diagnosticBoundExceeded, metadata.exitObserved, metadata.closeObserved].every(flag => typeof flag === "boolean")
      || ![metadata.loadedReceiptsCount, metadata.attemptsCount].every(count => count === "unknown" || (typeof count === "number" && Number.isSafeInteger(count) && count >= 0))
      || !["admitted", "unknown"].includes(metadata.pidIdentityStatus)) throw new Error("Invalid bounded startup metadata");
    // Explicit primitive fields only: no Error/object walking, env, prompt, headers, or arbitrary metadata serialization.
    const contents = JSON.stringify({ version: 1, capturedAt: new Date().toISOString(), observedFailureAt: metadata.observedFailureAt,
      reason: metadata.reason, phase: metadata.phase, catchPhase: "startup-catch", listenerObserved: metadata.listenerObserved, registrationFailure: metadata.registrationFailure,
      diagnosticBoundExceeded: metadata.diagnosticBoundExceeded, loadedReceiptsCount: metadata.loadedReceiptsCount, attemptsCount: metadata.attemptsCount,
      pidIdentityStatus: metadata.pidIdentityStatus, exitObserved: metadata.exitObserved, closeObserved: metadata.closeObserved, channels: diagnostics.snapshot() });
    if (Buffer.byteLength(contents, "utf8") > 32_768) throw new Error("Private startup diagnostics byte bound");
    budget.remaining("cleanup");
    // Separate explicit32KiB contract; generic privateFile's16KiB bound is unchanged. Base64 is PRIVATE, not redaction.
    const leaf = join(root.path, "startup-diagnostics.json");
    writeFileSync(leaf, contents, { flag: "wx", mode: 0o600 });
    const written = lstatSync(leaf);
    if (!written.isFile() || written.isSymbolicLink() || written.uid !== root.uid || (written.mode & 0o7777) !== 0o600) throw new Error("Private startup diagnostics file identity/mode mismatch");
    budget.remaining("cleanup"); return primary;
  } catch (cause) { return new AggregateError([primary, cause], "Startup failure and private diagnostic capture UNKNOWN; root retained"); }
}

export interface ProcessStartIdentity { readonly pid: number; readonly ppid?: number; readonly pgid: number; readonly uid: number; readonly started: string }
export interface RoleRootReceipt { readonly path: string; readonly dev: number; readonly ino: number; readonly uid: number; readonly mode: number }
/** Sole bin creator: only the independently measured current interpreter, never its installation directory. */
export function createScriptedNodeBin(root: RoleRootReceipt, node: NodeReceipt): { bin: string; path: string } {
  const verifyRoot = () => {
    const value = lstatSync(root.path);
    if (!value.isDirectory() || value.isSymbolicLink() || realpathSync(root.path) !== root.path
      || value.dev !== root.dev || value.ino !== root.ino || value.uid !== root.uid
      || root.uid !== process.getuid?.() || root.mode !== 0o700 || (value.mode & 0o7777) !== root.mode) throw new Error("Owned bin root identity mismatch");
  };
  verifyRoot();
  if (node.path !== realpathSync(process.execPath)) throw new Error("Not the admitted current interpreter");
  const bin = join(root.path, "bin"); mkdirSync(bin, { mode: 0o700 }); // exclusive; never adopt a preexisting leaf
  verifyRoot();
  const value = lstatSync(bin);
  if (!value.isDirectory() || value.isSymbolicLink() || value.uid !== root.uid || value.dev !== root.dev || (value.mode & 0o7777) !== 0o700) throw new Error("Owned bin identity/mode mismatch");
  // Explicit known-public-executable exception, not arbitrary source/link escape permission.
  symlinkSync(node.path, join(bin, "node"));
  if (readlinkSync(join(bin, "node")) !== node.path || readdirSync(bin).join("\0") !== "node") throw new Error("Node-only bin verification failed");
  verifyRoot(); return { bin, path: `${bin}:/usr/bin:/bin` };
}
export interface ChildOwnerControls {
  current(pid: number): ProcessStartIdentity | undefined;
  rootMatches(): boolean;
  signal(pgid: number, signal: NodeJS.Signals): void;
}
/** Process ownership only: typed fault controls are NOT a fake SDK/session/engine. */
export class ScriptedChildOwner {
  private revoked = false;
  private acknowledged = false;
  readonly admitted: ProcessStartIdentity;
  constructor(admitted: ProcessStartIdentity, private readonly state: Pick<ChildProcess, "exitCode" | "signalCode">, private readonly controls: ChildOwnerControls) {
    if (!Number.isSafeInteger(admitted.pid) || admitted.pid <= 0 || admitted.pid !== admitted.pgid || !Number.isSafeInteger(admitted.uid) || (admitted.ppid !== undefined && (!Number.isSafeInteger(admitted.ppid) || admitted.ppid < 0 || admitted.ppid > 2147483647)) || !admitted.started || admitted.started.length > 80) throw new Error("Invalid owned process admission");
    this.admitted = Object.freeze({ ...admitted });
  }
  exited(): void { this.revoked = true; }
  get signalRevoked(): boolean { return this.revoked || this.state.exitCode !== null || this.state.signalCode !== null; }
  acknowledgePublication(): void {
    if (this.signalRevoked) throw new Error("Admission acknowledgement after exit refused");
    this.acknowledged = true;
  }
  signal(signal: NodeJS.Signals): void {
    if (this.signalRevoked) throw new Error("Leader exited; numeric PID/PGID signal authority revoked");
    if (!this.acknowledged) throw new Error("Unpublished admission has no signal authority");
    if (!this.controls.rootMatches()) throw new Error("Role identity changed; signal refused");
    const current = this.controls.current(this.admitted.pid);
    if (!current || current.pid !== this.admitted.pid || current.pgid !== this.admitted.pgid || current.uid !== this.admitted.uid || current.ppid !== this.admitted.ppid || current.started !== this.admitted.started) throw new Error("Current process identity uncertain; signal refused");
    if (this.revoked || this.state.exitCode !== null || this.state.signalCode !== null) throw new Error("Leader exited during signal admission");
    this.controls.signal(this.admitted.pgid, signal); // cooperative check, not an OS race-proof lease
  }
}
/** One pending/publication boundary; exit is shared even when no installed owner exists. */
export class ScriptedChildAdmission {
  private pending?: ScriptedChildOwner;
  private installed?: ScriptedChildOwner;
  private exitObserved = false;
  private failed = false;
  get owner(): ScriptedChildOwner | undefined { return this.installed; }
  exited(): void { this.exitObserved = true; this.pending?.exited(); this.installed?.exited(); }
  fail(): void { this.failed = true; this.pending?.exited(); this.installed?.exited(); this.pending = undefined; this.installed = undefined; }
  async publish(candidate: ScriptedChildOwner, publication: () => void | Promise<void>): Promise<void> {
    try {
      if (this.pending || this.installed || this.failed || this.exitObserved) { candidate.exited(); throw new Error("Admission already closed or uncertain"); }
      this.pending = candidate;
      if (candidate.signalRevoked) throw new Error("Candidate exited before publication");
      await publication();
      if (this.failed || this.exitObserved || candidate.signalRevoked || this.pending !== candidate) throw new Error("Late admission acknowledgement refused");
      candidate.acknowledgePublication(); this.installed = candidate; this.pending = undefined;
    } catch (cause) { candidate.exited(); this.fail(); throw cause; }
  }
}
export interface ScriptedChildEventSource {
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "exit" | "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "message", listener: (message: unknown) => void): unknown;
}
export interface ScriptedChildObservers {
  error(error: Error): void;
  exit(code: number | null, signal: NodeJS.Signals | null): void;
  close(code: number | null, signal: NodeJS.Signals | null): void;
  message(value: unknown): void;
}
/** No budget, timer, Promise executor, receipt I/O or process probe may precede these registrations. */
export function attachScriptedChildObservers(child: ScriptedChildEventSource, observers: ScriptedChildObservers): void {
  child.on("error", observers.error); child.on("exit", observers.exit);
  child.on("close", observers.close); child.on("message", observers.message);
}

export interface RetirementEvidence { readonly exited: boolean; readonly closed: boolean; readonly groupEmpty: boolean; readonly roleHandlesEmpty: boolean; readonly rootMatches: boolean }
export function retirementConfirmed(value: RetirementEvidence): boolean { return value.exited && value.closed && value.groupEmpty && value.roleHandlesEmpty && value.rootMatches; }

/** Sole owner of the app lifecycle. Normal CLI only, never a factory override. */
export const scriptedBrowserHeaders = Object.freeze({ "x-scripted-fixture-user": "synthetic-owner" });
export function scriptedMutationHeaders(origin: string): Readonly<Record<string, string>> {
  const value = new URL(origin);
  if (value.origin !== origin || value.protocol !== "http:" || value.hostname !== "127.0.0.1" || !value.port || value.username || value.password) throw new Error("Owned mutation origin refused");
  return Object.freeze({ ...scriptedBrowserHeaders, "x-pi-web-test-client-intent": "playwright-test", "x-pi-web-client-id": "scripted-fixture-client", Origin: origin });
}

export class ScriptedProviderHostApp {
  readonly control: ScriptedControl;
  readonly root: string;
  readonly extensionPath = join(scriptedProjectRoot, "tests/fixtures/scripted-model-provider.ts");
  readonly owned = new Set<string>();
  readonly browserHeaders = scriptedBrowserHeaders;
  get mutationHeaders(): Readonly<Record<string, string>> { return scriptedMutationHeaders(this.listenerReceipt.origin); }
  private readonly browserClients: ScriptedOwnedClient[] = [];
  registerBrowserClient(client: ScriptedOwnedClient): void {
    if (this.closePromise || this.exitObserved || this.closeObserved || !this.owner || this.browserClients.length >= 2
      || !client || typeof client.close !== "function" || (client.failure !== undefined && typeof client.failure !== "function")
      || this.browserClients.includes(client)) throw new Error("Browser client admission closed/bounded/invalid");
    this.browserClients.push(client);
  }
  remainingWork(): number { return this.budget.remaining("work"); }
  /** Failure-only formatting; does not consume HTTP bodies or change request ordering. */
  failureDiagnostics(): string {
    const snapshot = this.startupDiagnostics.snapshot();
    const text = (channel: typeof snapshot.stdout) => Buffer.from(channel.headBase64, "base64").toString("utf8")
      + (channel.truncated ? "\n[omitted]\n" : "") + Buffer.from(channel.tailBase64, "base64").toString("utf8");
    return fixtureChannels(text(snapshot.stdout), text(snapshot.stderr));
  }
  private readonly child: ChildProcess;
  private readonly closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  private readonly ready: Promise<OwnedListenerReceipt>;
  private tryStartup?: () => void;
  private startupCheckQueued = false;
  private terminationRequested = false;
  private forcedTermination = false;
  private origin = "";
  private observedListener?: OwnedListenerReceipt;
  get listenerReceipt(): OwnedListenerReceipt { if (!this.observedListener) throw new Error("No owned listener receipt"); return this.observedListener; }
  private closePromise?: Promise<void>;
  private exitObserved = false;
  private closeObserved = false;
  private readonly exited: Promise<void>;
  private readonly admission = new ScriptedChildAdmission();
  private get owner(): ScriptedChildOwner | undefined { return this.admission.owner; }
  readonly roleRoot: RoleRootReceipt;
  retirement: "unknown" | "confirmed" = "unknown";
  private cancelReady?: () => void;
  private readonly sockets: Array<{ socket: WebSocket; closed: Promise<void>; isClosed(): boolean; failure(): Error | undefined }> = [];
  private readonly startupDiagnostics = new ScriptedStartupDiagnostics(); // fixed buffers allocated PRE-spawn
  private readonly startupClassifier = new ScriptedStartupLineClassifier(); // same pre-spawn ownership
  private classifierUnknown = false;
  private startupFailure?: StartupFailureMetadata;
  private pipeObserversInstalled = false;
  private startupLoadedCount: number | "unknown" = "unknown";
  private startupAttemptCount: number | "unknown" = "unknown";
  private diagnosticsBytes = 0;
  private listenerObserved = false;
  private registrationFailure = false;
  private readonly failures: Error[] = [];
  private readonly node: NodeReceipt;
  private readonly platform: ObserverPlatform;
  private readonly tools: Record<ObserverTool, ExecutableReceipt>;
  private readonly observerEnv: Readonly<Record<string, string>>;
  private fdObservable = false;
  private groupObservable = false;
  private constructor(readonly budget: ScriptedLifecycleBudget, expectedNodeSha?: string, readonly runtimePreset: SdkRuntimePreset = "standard") {
    const retry = sdkRetrySettings(runtimePreset);
    budget.remaining("work"); const tempParent = scriptedTempParent();
    assertScriptedBundledResources(readdirSync(join(scriptedProjectRoot, ".pi/extensions")));
    assertScriptedResourceFile(".pi/extensions/auto-session-name.ts");
    assertScriptedResourceFile("tests/fixtures/scripted-model-provider.ts");
    this.node = measureCurrentNode(expectedNodeSha, budget.workDeadline); this.platform = observerPlatform();
    budget.remaining("work");
    this.root = realpathSync(mkdtempSync(join(tempParent, "spf-")));
    const rootStat = lstatSync(this.root);
    this.roleRoot = Object.freeze({ path: this.root, dev: rootStat.dev, ino: rootStat.ino, uid: rootStat.uid, mode: rootStat.mode & 0o7777 });
    if (this.roleRoot.mode !== 0o700 || this.roleRoot.uid !== process.getuid?.()) throw new Error("Private role root identity/mode mismatch");
    const roles = ["home", "agent", "workspace", "web", "auth", "ui", "settings", "bindings", "push", "notes", "xdg", "cache", "config", "state", "data", "tmp", "codex", "claude", "gemini"];
    for (const role of roles) mkdirSync(join(this.root, role), { mode: 0o700 });
    this.control = ScriptedControl.create(this.root, budget.workDeadline);
    if (runtimePreset === "githubReference") this.control.configureGithubReference();
    if (runtimePreset === "recommendedAddons") this.control.configureRecommendedAddons();
    if (runtimePreset === "websiteStory") this.control.configureWebsiteStory();
    privateFile(join(this.root, "npm-user"), ""); privateFile(join(this.root, "npm-global"), "");
    privateFile(join(this.root, "gitconfig"), "[core]\n hooksPath = /dev/null\n fsmonitor = false\n");
    privateFile(join(this.root, "inert.cjs"), "// Owned inert CommonJS role; no ambient preload.\n");
    privateFile(join(this.root, "agent/auth.json"), "{}");
    privateFile(join(this.root, "agent/models.json"), JSON.stringify(scriptedModelsConfig()));
    privateFile(join(this.root, "agent/settings.json"), JSON.stringify({ defaultProvider: PROVIDER, defaultModel: MODEL, enabledModels: [`${PROVIDER}/${MODEL}`], defaultThinkingLevel: "off", defaultTools: [], cacheWarming: "off", compaction: { enabled: false }, retry, packages: [], extensions: [this.extensionPath], skills: [], prompts: [], themes: [], defaultProjectTrust: "never", enableInstallTelemetry: false, enableAnalytics: false }));
    const privateNodeBin = createScriptedNodeBin(this.roleRoot, this.node); // bin is deliberately absent from roles above
    this.tools = { python: admitObserverTool("python", this.platform, budget.workDeadline), pgrep: admitObserverTool("pgrep", this.platform, budget.workDeadline), lsof: admitObserverTool("lsof", this.platform, budget.workDeadline) };
    this.observerEnv = Object.freeze({ PATH: privateNodeBin.path, HOME: join(this.root, "home"), LC_ALL: "C", TMPDIR: join(this.root, "tmp") });
    privateFile(join(this.root, "tool-admission.json"), JSON.stringify({ version: 1, node: this.node, observers: this.tools, identityScriptSha256: createHash("sha256").update(IDENTITY_SCRIPT).digest("hex") }));
    this.preflightObservers(); // self/kernel/group/known-FD calibration BEFORE an application process can exist
    const env: Record<string, string> = {
      PATH: privateNodeBin.path, HOME: join(this.root, "home"), USER: "synthetic-fixture", LOGNAME: "synthetic-fixture", LANG: "en_US.UTF-8",
      TMPDIR: join(this.root, "tmp"), TMP: join(this.root, "tmp"), TEMP: join(this.root, "tmp"),
      XDG_CONFIG_HOME: join(this.root, "config"), XDG_CACHE_HOME: join(this.root, "cache"), XDG_DATA_HOME: join(this.root, "data"), XDG_STATE_HOME: join(this.root, "state"),
      CODEX_HOME: join(this.root, "codex"), CLAUDE_CONFIG_DIR: join(this.root, "claude"), GEMINI_CLI_HOME: join(this.root, "gemini"),
      NPM_CONFIG_USERCONFIG: join(this.root, "npm-user"), NPM_CONFIG_GLOBALCONFIG: join(this.root, "npm-global"), NPM_CONFIG_OFFLINE: "true", NPM_CONFIG_CACHE: join(this.root, "cache"),
      GIT_CONFIG_GLOBAL: join(this.root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0",
      NODE_ENV: "test", NODE_OPTIONS: `--require=${join(this.root, "inert.cjs")}`,
      PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0", PI_CODING_AGENT_DIR: join(this.root, "agent"), PI_WEB_HOME: join(this.root, "web"), PI_WEB_CWD: join(this.root, "workspace"),
      PI_WEB_DEV: "0", PI_WEB_MOCK: "0", HOST: "127.0.0.1", PORT: "0", PI_WEB_AUTH_MODE: "external", PI_WEB_AUTH_TRUSTED_HEADER: "x-scripted-fixture-user",
      PI_WEB_AUTH_STORE: join(this.root, "auth/store.json"), PI_WEB_SETTINGS_FILE: join(this.root, "settings/web.json"), PI_WEB_SESSION_UI_STATE_FILE: join(this.root, "ui/state.json"), PI_WEB_PUSH_FILE: join(this.root, "push/state.json"),
      PI_WEB_SCRIPTED_PROVIDER: "owned-fixture-v1", PI_WEB_SCRIPTED_ROOT: this.control.root, PI_WEB_SCRIPTED_NONCE: this.control.nonce,
      PI_WEB_SCRIPTED_DEV: String(this.control.identity.dev), PI_WEB_SCRIPTED_INO: String(this.control.identity.ino), PI_WEB_SCRIPTED_UID: String(this.control.identity.uid),
    };
    let resolveExit: () => void = () => undefined;
    let resolveClose: (receipt: { code: number | null; signal: NodeJS.Signals | null }) => void = () => undefined;
    let finishReady: (error?: Error, receipt?: OwnedListenerReceipt, reason?: StartupReason, phase?: StartupFailureMetadata["phase"]) => void = () => undefined;
    let readyTimer: ReturnType<typeof setTimeout> | undefined; let readyFinished = false;
    // Pure deferred setup is PRE-spawn. No post-spawn Promise executor can skip observer installation.
    this.exited = new Promise(resolve => { resolveExit = resolve; });
    this.closed = new Promise(resolve => { resolveClose = resolve; });
    this.ready = new Promise((resolve, reject) => {
      finishReady = (error, receipt, reason = "READINESS_REJECTED", phase = "ready-observer") => {
        if (readyFinished) return;
        this.observeStartupClassification(() => this.startupClassifier.flush()); // one settlement boundary, including owned kernel-listener success
        if (!error && !receipt && phase === "ready-classifier") {
          error = new Error("CLI setup failed before owned listener readiness", { cause: new Error(JSON.stringify({
            v: 1, p: "startupReady", reason: "CLI_SETUP_FAILED", phase: "ready-classifier",
            listenerObserved: this.pipeObserversInstalled && !this.classifierUnknown ? this.listenerObserved : "unknown",
            registrationFailure: this.pipeObserversInstalled && !this.classifierUnknown ? this.registrationFailure : "unknown",
            pipeObserversInstalled: this.pipeObserversInstalled, classifierUnknown: this.classifierUnknown,
            diagnosticBoundExceeded: this.diagnosticsBytes > 256 * 1024,
            loadedReceiptsCount: typeof this.startupLoadedCount === "number" && Number.isSafeInteger(this.startupLoadedCount)
              && this.startupLoadedCount >= 0 && this.startupLoadedCount <= 10000 ? this.startupLoadedCount : "NOT_CAPTURED",
            attemptsCount: typeof this.startupAttemptCount === "number" && Number.isSafeInteger(this.startupAttemptCount)
              && this.startupAttemptCount >= 0 && this.startupAttemptCount <= 10000 ? this.startupAttemptCount : "NOT_CAPTURED",
            pidIdentityStatus: this.owner ? "admitted" : "unknown",
            exitObserved: this.exitObserved, closeObserved: this.closeObserved,
          })) }); reason = "CLI_SETUP_FAILED";
        }
        if (!error && (this.classifierUnknown || this.registrationFailure || this.failures.length)) {
          error = new Error("CLI setup failed before readiness; not a capability RED"); reason = "CLI_SETUP_FAILED";
        }
        readyFinished = true;
        if (readyTimer) clearTimeout(readyTimer);
        if (error) {
          try { this.markStartupFailure(reason, phase); }
          catch (cause) { this.failures.push(new Error("Startup metadata observation UNKNOWN", { cause })); }
          reject(error); // diagnostics cannot prevent settlement of the original readiness failure
        } else if (receipt) resolve(receipt);
      };
    });
    void this.ready.catch(() => undefined); // real failure is retained/awaited; prevent a detached rejection
    this.cancelReady = () => finishReady(new Error("Readiness observation closed by lifecycle owner"));
    const observers: ScriptedChildObservers = {
      error: cause => {
        this.admission.fail();
        const error = new Error("Owned child process error", { cause }); this.failures.push(error); finishReady(error);
      },
      exit: (code, signal) => {
        this.exitObserved = true; this.admission.exited(); // pending AND installed candidates revoked before I/O
        try { if (!this.rootMatches()) throw new Error("Role identity changed"); privateFile(join(this.root, "process-exit.json"), JSON.stringify({ version: 1, pid: this.child.pid, code, signal })); }
        catch (cause) { this.failures.push(new Error("Exit receipt failed; role root retained", { cause })); }
        resolveExit(); finishReady(new Error("Owned child exited before readiness"));
      },
      close: (code, signal) => {
        this.closeObserved = true;
        try { if (!this.rootMatches()) throw new Error("Role identity changed"); privateFile(join(this.root, "process-close.json"), JSON.stringify({ version: 1, pid: this.child.pid, code, signal })); }
        catch (cause) { this.failures.push(new Error("Close receipt failed; role root retained", { cause })); }
        resolveClose({ code, signal }); finishReady(new Error("Owned child pipes closed before readiness"));
      },
      message: () => { const error = new Error("Unexpected child message; no IPC readiness contract"); this.failures.push(error); finishReady(error); },
    };
    const observe = (chunk: Buffer, stdout: boolean) => {
      this.startupDiagnostics.observe(stdout ? "stdout" : "stderr", chunk); // existing raw-byte capture unchanged
      this.diagnosticsBytes = Math.min(Number.MAX_SAFE_INTEGER, this.diagnosticsBytes + chunk.length);
      this.observeStartupClassification(() => this.startupClassifier.feed(stdout ? "stdout" : "stderr", chunk));
      this.scheduleStartupCheck();
    };
    this.tryStartup = () => {
      if (readyFinished || !this.owner || !this.listenerObserved) return;
      try {
        const receipt = this.ownedListener();
        this.observeStartupClassification(() => this.startupClassifier.flush());
        const loaded = this.control.loadedSessions(); this.startupLoadedCount = loaded.length;
        if (this.classifierUnknown || this.registrationFailure || this.failures.length || loaded.length !== 1 || loaded[0]?.extensionPath !== this.extensionPath
          || (this.startupAttemptCount = this.control.attempts().length) !== 0) throw new Error("Strict loaded/source/attempt startup guards failed");
        this.owned.add(sessionKey(loaded[0].sessionId)); // actual strict loaded SDK session, even if later authenticated bootstrap fails
        finishReady(undefined, receipt);
      } catch (cause) { finishReady(new Error("Owned listener/provider startup verification failed", { cause }), undefined, "CLI_SETUP_FAILED", "ready-classifier"); }
    };
    verifyExecutable(this.node, budget.workDeadline);
    budget.remaining("work");
    const workspacePath = join(this.root, "workspace"); const workspaceStat = lstatSync(workspacePath);
    if (!this.rootMatches()) throw new Error("Owned role directory changed before spawn");
    const launch = scriptedHostLaunchPaths(scriptedProjectRoot, this.roleRoot, { path: workspacePath, dev: workspaceStat.dev, ino: workspaceStat.ino, uid: workspaceStat.uid, mode: workspaceStat.mode & 0o7777 },
      { canonicalPath: realpathSync(workspacePath), isDirectory: workspaceStat.isDirectory(), isSymbolicLink: workspaceStat.isSymbolicLink() });
    assertScriptedContextAncestors(launch.cwd);
    assertScriptedContextAncestors(join(this.root, "agent"));
    // tsx otherwise discovers its config from cwd. Pin the same trusted source
    // config explicitly while executing from the owned resource workspace.
    env.TSX_TSCONFIG_PATH = launch.tsconfig;
    this.child = spawn("/usr/bin/env", ["-i", ...Object.entries(env).map(([key, value]) => `${key}=${value}`), this.node.path, "--import", launch.loader, launch.server], {
      cwd: launch.cwd, env: {}, detached: true, stdio: ["ignore", "pipe", "pipe"],
    });
    attachScriptedChildObservers(this.child, observers); // FIRST post-spawn operation: unconditional ownership observers
    this.child.stdout?.on("data", (chunk: Buffer) => observe(chunk, true)); this.child.stderr?.on("data", (chunk: Buffer) => observe(chunk, false));
    this.pipeObserversInstalled = this.child.stdout !== null && this.child.stderr !== null;
    try {
      readyTimer = setTimeout(() => finishReady(undefined, undefined, "READINESS_REJECTED", "ready-classifier"), budget.remaining("work", 15_000));
    } catch (cause) {
      this.admission.fail();
      const error = new Error("Readiness budget setup failed; child retained", { cause }); this.failures.push(error); finishReady(error, undefined, "READINESS_BUDGET_FAILED");
    }
  }
  private observeStartupClassification(observe: () => void): void {
    if (this.classifierUnknown) return;
    try { observe(); }
    catch (cause) { this.classifierUnknown = true; this.failures.push(new Error("Startup line classification UNKNOWN", { cause })); }
    this.listenerObserved = this.startupClassifier.listenerObserved; this.registrationFailure = this.startupClassifier.registrationFailure;
  }
  private markStartupFailure(reason: StartupReason, phase: StartupFailureMetadata["phase"]): void {
    if (this.startupFailure) return;
    const metadata: StartupFailureMetadata = { reason, phase, observedFailureAt: new Date().toISOString(),
      listenerObserved: this.pipeObserversInstalled && !this.classifierUnknown ? this.listenerObserved : "unknown",
      registrationFailure: this.pipeObserversInstalled && !this.classifierUnknown ? this.registrationFailure : "unknown",
      diagnosticBoundExceeded: this.diagnosticsBytes > 256 * 1024, loadedReceiptsCount: this.startupLoadedCount, attemptsCount: this.startupAttemptCount,
      pidIdentityStatus: this.owner ? "admitted" : "unknown", exitObserved: this.exitObserved, closeObserved: this.closeObserved };
    this.startupFailure = Object.freeze(metadata);
  }
  private captureStartupFailure(primary: unknown): unknown {
    this.markStartupFailure("STARTUP_CATCH", "startup-catch");
    if (!this.startupFailure) return new AggregateError([primary, new Error("Startup metadata UNKNOWN")], "Startup failure and private capture unavailable");
    return captureScriptedStartupDiagnostics(primary, this.roleRoot, this.startupDiagnostics, this.startupFailure, this.budget, this.owner !== undefined);
  }
  private async admit(): Promise<void> {
    if (this.failures.length) { this.admission.fail(); return; }
    try {
      this.budget.remaining("work");
      privateFile(join(this.root, "process-spawn.json"), JSON.stringify({ version: 1, pid: this.child.pid ?? null, roleRoot: this.roleRoot, startIdentity: "unobserved" }));
      const identity = this.processIdentity(this.child.pid ?? -1, "work");
      if (!identity || identity.uid !== this.roleRoot.uid || identity.ppid !== process.pid || identity.pgid !== identity.pid) throw new Error("Owned process start identity unavailable");
      if (!this.groupMembers(identity.pgid, "work").includes(identity.pid)) throw new Error("Owned detached group not observed");
      const candidate = new ScriptedChildOwner(identity, this.child, { current: pid => this.processIdentity(pid, "cleanup"), rootMatches: () => this.rootMatches(), signal: (pgid, signal) => process.kill(-pgid, signal) });
      await this.admission.publish(candidate, () => {
        if (!this.rootMatches()) throw new Error("Role identity changed before admission publication");
        privateFile(join(this.root, "process-admission.json"), JSON.stringify({ version: 1, ...identity, roleRoot: this.roleRoot }));
        this.budget.remaining("work");
      });
      this.budget.remaining("work"); this.scheduleStartupCheck();
    } catch (cause) {
      this.admission.fail();
      this.failures.push(new Error("Process admission uncertain; root quarantined, no signal authority", { cause }));
    }
  }
  static async start(expectedNodeSha?: string, runtimePreset: SdkRuntimePreset = "standard", budgetProfile: SdkBudgetProfile = "standard"): Promise<ScriptedProviderHostApp> {
    if (budgetProfile === "quietElapsed" && runtimePreset !== "standard") throw new Error("Quiet elapsed requires ordinary SDK runtime");
    const budget = new ScriptedLifecycleBudget(Date.now, budgetProfile);
    let app: ScriptedProviderHostApp | undefined;
    try {
      app = new ScriptedProviderHostApp(budget, expectedNodeSha, runtimePreset);
      await app.admit();
      if (!app.owner || app.failures.length) throw new Error("Owned child admission failed");
      const ready = await app.ready; app.observedListener = ready; app.origin = ready.origin;
      const state = await app.get("/api/state"); const id = sessionKey(String(state.sessionId)); app.owned.add(id);
      await app.control.waitMarker(id, 1, "loaded");
      if (app.control.attempts().length !== 0) throw new Error(fixtureMismatch("Unexpected startup provider invocation", 0, app.control.attempts().length));
      return app;
    } catch (primary) {
      const errors: unknown[] = [primary];
      if (app) {
        try { errors[0] = app.captureStartupFailure(primary); } // synchronous private publication; NEVER revokes an admitted owner
        catch (cause) { errors.push(new Error("Private startup capture UNKNOWN; cleanup still required", { cause })); }
        try { await app.close(); } catch (cleanup) { errors.push(cleanup); }
      }
      if (app) console.error(app.failureDiagnostics());
      if (errors.length > 1) throw new AggregateError(errors, "CLI startup and cleanup failures"); throw errors[0];
    }
  }
  private scheduleStartupCheck(): void {
    if (this.startupCheckQueued || !this.tryStartup || !this.owner || !this.listenerObserved) return;
    this.startupCheckQueued = true;
    // One event-driven check after observed progress; no polling, port guesses or sleep loop.
    setImmediate(() => { this.startupCheckQueued = false; this.tryStartup?.(); });
  }
  private ownedListener(): OwnedListenerReceipt {
    const owner = this.owner;
    if (!owner || owner.signalRevoked || this.exitObserved) throw new Error("No live admitted listener actor");
    assertLiveListenerActor(owner.admitted, this.processIdentity(owner.admitted.pid, "work"), this.child, this.rootMatches());
    const receipt = parseOwnedListener(this.probe("lsof", ["-nP", "-a", "-p", String(owner.admitted.pid), "-iTCP", "-sTCP:LISTEN", "-F0pftPnT"], "work"), owner.admitted.pid);
    assertLiveListenerActor(owner.admitted, this.processIdentity(owner.admitted.pid, "work"), this.child, this.rootMatches());
    if (owner.signalRevoked || this.exitObserved || this.owner !== owner) throw new Error("Listener actor exited/revoked during observation");
    privateFile(join(this.root, "owned-listener.json"), JSON.stringify({ version: 1, capturedAt: new Date().toISOString(), actor: owner.admitted, roleRoot: this.roleRoot, ...receipt }));
    return receipt;
  }
  private rootMatches(): boolean {
    try { const stat = lstatSync(this.root); return realpathSync(this.root) === this.roleRoot.path && stat.isDirectory() && stat.dev === this.roleRoot.dev && stat.ino === this.roleRoot.ino && stat.uid === this.roleRoot.uid && (stat.mode & 0o7777) === this.roleRoot.mode; } catch { return false; }
  }
  private probe(tool: ObserverTool, args: string[], phase: BudgetPhase): ObserverResult {
    const deadline = Date.now() + this.budget.remaining(phase, 2000); const executable = this.tools[tool];
    if (!this.rootMatches()) throw new Error("Observer role identity changed");
    verifyExecutable(executable, deadline);
    const timeout = Math.min(this.budget.remaining(phase, 2000), deadline - Date.now());
    if (timeout <= 0) throw new Error("Observer call budget exhausted before invocation");
    const result = spawnSync("/usr/bin/env", ["-i", ...Object.entries(this.observerEnv).map(([key, value]) => `${key}=${value}`), executable.path, ...args],
      { cwd: scriptedProjectRoot, env: {}, encoding: "utf8", timeout, maxBuffer: 16_384, stdio: ["ignore", "pipe", "pipe"] });
    this.budget.remaining(phase); checkpoint(deadline); return result;
  }
  private processIdentity(pid: number, phase: BudgetPhase): (ProcessStartIdentity & { ppid: number }) | undefined {
    if (!numericPid(pid) || (pid !== process.pid && pid !== this.child?.pid)) throw new Error("Identity observer requires current or owned child PID");
    return parseKernelIdentity(this.probe("python", ["-I", "-S", "-B", "-c", IDENTITY_SCRIPT, String(pid)], phase), pid, this.platform);
  }
  private groupMembers(pgid: number, phase: BudgetPhase): number[] {
    return parseGroupObservation(this.probe("pgrep", groupObserverArguments(this.platform, pgid), phase));
  }
  private rootHandles(phase: BudgetPhase) {
    return parseRootHandles(this.probe("lsof", rootHandleObserverArguments(this.root), phase));
  }
  private preflightObservers(): void {
    const self = this.processIdentity(process.pid, "work");
    if (!self || self.ppid !== process.ppid || self.uid !== process.getuid?.() || self.uid !== process.geteuid?.()) throw new Error("Current process kernel identity unavailable");
    if (!this.groupMembers(self.pgid, "work").includes(process.pid)) throw new Error("Current group observability unavailable");
    this.groupObservable = true;
    const sentinel = join(this.root, "observer-sentinel"); privateFile(sentinel, "owned FD sentinel\n");
    const fd = openSync(sentinel, constants.O_RDONLY | constants.O_NOFOLLOW); const errors: unknown[] = [];
    try {
      const opened = fstatSync(fd); const leaf = lstatSync(sentinel);
      if (!opened.isFile() || !leaf.isFile() || opened.dev !== this.roleRoot.dev || opened.dev !== leaf.dev || opened.ino !== leaf.ino || opened.uid !== this.roleRoot.uid
        || (opened.mode & 0o7777) !== 0o600 || opened.nlink !== 1) throw new Error("Owned FD sentinel identity/mode mismatch");
      const positive = this.rootHandles("work");
      if (positive.empty || !positive.files.some(file => file.pid === process.pid && file.fd === String(fd))) throw new Error("Known current-PID FD not observed");
    } catch (cause) { errors.push(cause); }
    finally { try { closeSync(fd); } catch (cause) { errors.push(cause); } }
    if (errors.length) throw new AggregateError(errors, "Owned FD positive preflight/close failed");
    if (!this.rootHandles("work").empty) throw new Error("Owned FD negative preflight not empty");
    this.fdObservable = true;
    privateFile(join(this.root, "observer-preflight.json"), JSON.stringify({ version: 1, self, groupObservable: true, knownFdPositive: true, exactNegative: true, contract: "cooperative-known-root-point-in-time" }));
  }
  private async observeWithin(observation: Promise<unknown>, cap: number): Promise<boolean> {
    const remaining = this.budget.remaining("cleanup", cap);
    // Timeout is only an observation boundary. It does not cancel or retire the underlying owner.
    return new Promise(resolve => { const timer = setTimeout(() => resolve(false), remaining); void observation.then(() => { clearTimeout(timer); resolve(true); }, () => { clearTimeout(timer); resolve(false); }); });
  }
  async request(path: string, body?: Record<string, unknown>, expectedStatus = 200, phase: BudgetPhase = "work"): Promise<Record<string, unknown>> {
    if (!this.origin || !path.startsWith("/api/") || path.length > 512) throw new Error("HTTP scope not ready");
    if (body) {
      const entries = Object.entries(body);
      const nativeSummaryNavigation = path === "/api/session/tree/navigate" && body.summarize === true && typeof body.targetId === "string" && this.runtimePreset === "branchSummaryRetry"
        && typeof body.sessionId === "string" && this.owned.has(body.sessionId) && this.control.binding(body.sessionId).scenario === "branchSummaryRetry"
        && this.compactionPreparation?.binding.sessionId === body.sessionId && this.compactionPreparation.binding.role === "current"
        && this.compactionPreparation.targetId === body.targetId && this.control.summaryProof(body.sessionId)?.targetId === body.targetId;
      if (entries.length > 12 || entries.some(([key, value]) => key.length > 64 || (nativeSummaryNavigation && key === "summarize" && value === true ? false : typeof value !== "string" || value.length > 2048))) throw new Error("HTTP request value bound");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.budget.remaining(phase));
    try {
    const response = await fetch(`${this.origin}${path}`, { method: body ? "POST" : "GET", headers: { Origin: this.origin, "x-pi-web-client-id": "scripted-fixture-client", "x-scripted-fixture-user": "synthetic-owner", ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: controller.signal, redirect: "error" });
    if (response.status !== expectedStatus) {
      const primary = new Error(fixtureMismatch("Normal API unexpected status", expectedStatus, response.status));
      try { await response.body?.cancel(); } catch (cleanup) { throw new AggregateError([primary, cleanup], "HTTP status/body cleanup failures"); }
      throw primary;
    }
    if (!response.body) throw new Error("Missing HTTP body");
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
    const bodyErrors: unknown[] = [];
    try { for (;;) { const next = await reader.read(); if (next.done) break; bytes += next.value.length; if (bytes > 2 * 1024 * 1024) throw new Error("HTTP body bound"); chunks.push(next.value); } } catch (primary) { bodyErrors.push(primary); }
    try { await reader.cancel(); } catch (cleanup) { bodyErrors.push(cleanup); }
    if (bodyErrors.length) throw new AggregateError(bodyErrors, "HTTP read/body cleanup failures");
    this.budget.remaining(phase);
    return record(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } finally { clearTimeout(timer); }
  }
  get(path: string): Promise<Record<string, unknown>> { return this.request(path); }
  state(id: string): Promise<Record<string, unknown>> { return this.get(`/api/state?sessionId=${sessionKey(id)}`); }
  messages(id: string): Promise<Record<string, unknown>> { return this.get(`/api/messages?sessionId=${sessionKey(id)}`); }
  async create(scenario: Scenario, role?: RoleName): Promise<Binding> {
    if (this.budget.profile === "quietElapsed" && (scenario !== "quietRuntime" || role !== "older" || this.owned.size !== 1 || this.control.loadedSessions().length !== 1 || this.control.attempts().length)) throw new Error("Quiet elapsed only permits its empty older allocation");
    if (this.runtimePreset === "branchSummaryRetry" || scenario === "branchSummaryRetry") throw new Error("Summary retry uses only its actual initial SDK session");
    if ((scenario === "websiteStory") !== (this.runtimePreset === "websiteStory") || scenario === "websiteStory" && (role !== "older" || this.owned.size !== 1 || websiteStoryStartups(this.control).length !== 1)) throw new Error("Website only permits its genuine older allocation");
    if (this.runtimePreset === "recommendedAddons" || scenario === "recommendedAddons") throw new Error("Recommended add-ons allocations must come from actual initial/public New startup");
    if (this.runtimePreset === "githubReference" || scenario === "githubReference") throw new Error("GitHub profile must use sole actual startup SDK root");
    assertRecoveryPreset(scenario, this.runtimePreset);
    if ((scenario === "retryErrors") !== (this.runtimePreset === "retryErrors")) throw new Error("SDK runtime preset/profile mismatch");
    if (this.owned.size >= 8) throw new Error("Owned fixture session bound exceeded");
    const created = await this.request("/api/sessions/new", { cwd: join(this.root, "workspace") });
    const id = sessionKey(String(created.sessionId)); this.owned.add(id);
    return this.prepare(id, scenario, role);
  }
  /** Independently bind the sole startup SDK receipt, never a session-list/default guess. */
  async prepareInitial(scenario: Scenario, role?: RoleName): Promise<Binding> {
    if (this.budget.profile === "quietElapsed" && (scenario !== "quietRuntime" || role !== "current")) throw new Error("Quiet elapsed only permits its original current startup");
    assertRecoveryPreset(scenario, this.runtimePreset);
    if ((scenario === "branchSummaryRetry") !== (this.runtimePreset === "branchSummaryRetry")) throw new Error("Native summary retry preset/profile mismatch");
    if ((scenario === "websiteStory") !== (this.runtimePreset === "websiteStory") || scenario === "websiteStory" && role !== "current") throw new Error("Website startup preset/current role mismatch");
    if ((scenario === "recommendedAddons") !== (this.runtimePreset === "recommendedAddons")) throw new Error("Recommended add-ons startup preset/profile mismatch");
    if ((scenario === "githubReference") !== (this.runtimePreset === "githubReference")) throw new Error("GitHub startup preset/profile mismatch");
    const loaded = this.control.loadedSessions();
    if (loaded.length !== 1 || this.control.attempts().length !== 0 || this.owned.size !== 1) throw new Error("Initial SDK root no longer sole/unprompted");
    const id = sessionKey(loaded[0]!.sessionId);
    if (!this.owned.has(id) || (await this.get("/api/state")).sessionId !== id) throw new Error("Unscoped default differs from startup SDK root");
    return this.prepare(id, scenario, role);
  }
  private visualPreparation?: Readonly<{ root: Binding; ownership: ImageArtifactOwnership; created?: Binding }>;
  async prepareVisual(scenario: VisualAllocationScenario): Promise<Binding> {
    assertRecoveryPreset(scenario, this.runtimePreset);
    if (!isVisualAllocationScenario(scenario) || this.visualPreparation || !this.rootMatches()) throw new Error("Visual preparation refused");
    const ownership = prepareImageArtifacts(join(this.root, "workspace"), this.roleRoot.uid, "visual");
    const root = await this.prepareInitial(scenario);
    this.control.configureVisual(scenario, root.sessionId, join(this.root, "workspace"));
    this.visualPreparation = Object.freeze({ root, ownership });
    if (rows((await this.messages(root.sessionId)).messages).length || this.control.attempts().length) throw new Error("Visual starter history is not empty");
    return root;
  }
  isVisualOwnedSession(root: Binding, id: string): boolean {
    const registry = this.control.visualRegistry();
    if (!registry || registry.plan.rootId !== root.sessionId || registry.plan.scenario !== root.scenario || root.nonce !== this.control.nonce) throw new Error("Visual root identity refused");
    if (id !== registry.root.sessionId && id !== registry.created?.sessionId) return false;
    const loaded = this.control.loaded(id);
    if (loaded.extensionPath !== this.extensionPath || loaded.provider !== PROVIDER || loaded.model !== MODEL || loaded.api !== API) throw new Error("Visual SDK startup not loaded");
    this.owned.add(id); return true;
  }
  async bindVisualNewSession(root: Binding, payload: unknown): Promise<void> {
    const prepared = this.visualPreparation; const registry = this.control.visualRegistry(); const value = record(payload); const model = record(value.model);
    if (!prepared || prepared.created || prepared.root.sessionId !== root.sessionId || !registry?.created || !this.isVisualOwnedSession(root, registry.created.sessionId)
      || value.ok !== true || value.sessionId !== registry.created.sessionId || value.cwd !== registry.plan.cwd || value.sessionFile !== registry.created.sessionFile
      || value.sessionName !== undefined && value.sessionName !== "" || model.provider !== PROVIDER || model.id !== MODEL || record(value.stats).conversationMessages !== 0) throw new Error("Real visual New response/startup join refused");
    const created = this.control.binding(registry.created.sessionId);
    await this.preflight(created);
    if (rows((await this.messages(created.sessionId)).messages).length || rows((await this.messages(root.sessionId)).messages).length || this.control.attempts().length) throw new Error("Visual New or starter history not empty");
    this.visualPreparation = Object.freeze({ ...prepared, created });
  }
  async visualDrain(root: Binding): Promise<void> {
    const prepared = this.visualPreparation; const binding = prepared?.created;
    if (binding?.scenario === "visualRecovery") {
      if (!prepared || prepared.root.sessionId !== root.sessionId || this.runtimePreset !== "visualRecovery") throw new Error("Recovery joined visual owner");
      const state = await this.idle(binding.sessionId, true); await this.preflight(root); await this.preflight(binding);
      const loaded = this.control.loadedSessions(); const queue = record(state.queue);
      if (loaded.length !== 2 || loaded.some(row => row.sessionId !== root.sessionId && row.sessionId !== binding.sessionId)
        || !Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length) throw new Error("Recovery owned sessions/queue closure");
      const attempts = this.control.attempts();
      if (attempts.length !== 6 || attempts.some((row, index) => row.sessionId !== binding.sessionId || row.admitted !== index + 1 || row.outcome !== (index < 2 ? "done" : "error"))) throw new Error("Recovery callback closure");
      for (let request = 1; request <= 6; request++) {
        if (!this.control.has(binding.sessionId, request, "context") || this.control.has(binding.sessionId, request, "aborted")
          || (request <= 3 ? !this.control.has(binding.sessionId, request, "input") : this.control.has(binding.sessionId, request, "input"))) throw new Error("Recovery input/context closure");
      }
      if (rows((await this.messages(root.sessionId)).messages).length || this.control.has(root.sessionId, 1, "input")) throw new Error("Recovery starter received history");
      const snapshot: unknown = this.control.read(`${binding.sessionId}.visual-recovery-sdk-6.json`);
      const identity = { provider: PROVIDER, model: MODEL, api: API };
      assertRecoverySnapshot(snapshot, this.control.nonce, binding.sessionId, identity);
      const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
      if (tree.sessionId !== binding.sessionId || tree.leafId !== snapshot.leafId || nodes.length !== snapshot.nodes.length) throw new Error("Recovery public tree/source leaf");
      for (const entry of snapshot.nodes) {
        const node = nodes.find(row => row.id === entry[0]);
        if (!node || node.parentId !== entry[1] || node.type !== entry[2] || node.timestamp !== entry[4] || node.isOnActivePath !== true) throw new Error("Recovery source/tree active branch join");
      }
      // System digest nodes remain in the full source graph/tree/physical proof.
      // Only user/assistant nodes correspond to the system-filtered conversation APIs.
      const sourceMessages = snapshot.nodes.filter(node => node[2] === "message" && Array.isArray(node[3]) && (node[3][0] === "user" || node[3][0] === "assistant"));
      const branch = rows((await this.get(`/api/messages?sessionId=${binding.sessionId}&scope=branch`)).messages).filter(row => row.role !== "system");
      const projected = rows((await this.messages(binding.sessionId)).messages).filter(row => row.role !== "system");
      const omitted = new Set(snapshot.nodes.filter(node => node[2] === "context_edit").map(node => (node[3] as unknown[])[0]));
      const visible = sourceMessages.filter(node => !omitted.has(node[0]));
      for (const [actual, expected] of [[branch, sourceMessages], [projected, visible]] as const) {
        if (actual.length !== expected.length) throw new Error("Recovery raw/projected cardinality");
        expected.forEach((entry, index) => {
          const row = actual[index]!; const raw = record(row.raw); const source = recoveryNodeMessage(entry);
          if (row.entryId !== entry[0] || row.parentEntryId !== entry[1] || raw.role !== source.role || JSON.stringify(raw.content) !== JSON.stringify(source.content)) throw new Error("Recovery actual message/source ID join");
          if (source.role === "assistant") assertRecoveryAssistant(raw, sourceMessages.slice(0, sourceMessages.indexOf(entry) + 1).filter(node => recoveryNodeMessage(node).role === "assistant").length, identity);
        });
      }
      if (projected.at(-1)?.entryId !== snapshot.leafId || projected.length !== 6) throw new Error("Recovery final projected error source");
      const startup = this.control.read(`${binding.sessionId}.sdk-start.json`); assertSessionDefaultsStartup(startup, this.control.nonce);
      if (!startup.sessionFile || state.sessionFile !== startup.sessionFile || state.sessionId !== binding.sessionId || startup.cwd !== join(this.root, "workspace")
        || !startup.sessionFile.startsWith(join(this.root, "agent/sessions") + "/") || startup.extensionPath !== this.extensionPath
        || startup.provider !== PROVIDER || startup.model !== MODEL || startup.api !== API) throw new Error("Recovery actual file/source identity");
      const file = startup.sessionFile;
      // roleRoot is this Host's canonical spf CASE root (constructor receipt),
      // not the outer runtime role. Existing source/actor joins remain above.
      withNativeSessionSource({ root: this.roleRoot, path: file }, source => {
        if (!this.rootMatches()) throw new Error("Recovery SDK file path/owner");
        const [header, ...entries] = parseNativeSessionJsonl(source.bytes);
        assertRecoveryHeader(header, binding.sessionId, join(this.root, "workspace"));
        const physical = captureVisualRecovery(entries, snapshot.leafId, identity);
        if (JSON.stringify(physical.nodes) !== JSON.stringify(snapshot.nodes)) throw new Error("Recovery physical/public source disagreement");
      });
      inspectImageArtifacts(join(this.root, "workspace"), this.roleRoot.uid, prepared.ownership, "visual"); return;
    }
    if (!prepared || !binding || !isVisualScenario(binding.scenario) || prepared.root.sessionId !== root.sessionId) throw new Error("No joined visual New session");
    const state = await this.idle(binding.sessionId, true); await this.preflight(root); await this.preflight(binding);
    const loaded = this.control.loadedSessions();
    if (loaded.length !== 2 || loaded.some(item => item.sessionId !== root.sessionId && item.sessionId !== binding.sessionId)) throw new Error("Visual allocation cardinality changed");
    const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Visual queues not drained");
    const attempts = this.control.attempts(); const count = attempts.length; const queued = binding.scenario === "visualQueue" ? this.control.visualQueuedInputs(binding.sessionId) : [];
    if (binding.scenario === "visualQueue" ? count < 2 || count > 3 || queued.length !== 2 : count !== 1) throw new Error("Visual finite callback/input accounting refused");
    if (attempts.some((item, index) => item.sessionId !== binding.sessionId || item.admitted !== index + 1 || item.outcome !== "done")
      || !this.control.has(binding.sessionId, 1, "input") || this.control.has(root.sessionId, 1, "input") || this.control.has(binding.sessionId, 2, "input")) throw new Error("Visual actual input/request accounting refused");
    if (rows((await this.messages(root.sessionId)).messages).length) throw new Error("Visual starter received history");
    const messages = rows((await this.messages(binding.sessionId)).messages).filter(item => item.role !== "system");
    const ids = messages.map(item => item.entryId);
    if (ids.some(id => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) || new Set(ids).size !== ids.length) throw new Error("Visual stored entry identities refused");
    const raw = messages.map(item => record(item.raw)); const users = raw.filter(item => item.role === "user");
    const inputs = [visualInputs[binding.scenario], ...(binding.scenario === "visualQueue" ? visualQueuedInputs : [])];
    if (users.length !== inputs.length || raw.length !== inputs.length + count || raw.at(-1)?.role !== "assistant") throw new Error("Visual complete history shape refused");
    let request = 0;
    for (const [index, item] of raw.entries()) if (item.role === "assistant") {
      request++;
      assertVisualContext(raw.slice(0, index) as unknown as TranscriptContext["messages"], binding.scenario, request, plans[binding.scenario].final,
        { provider: PROVIDER, model: MODEL, api: API }, queued.length);
      if (item.provider !== PROVIDER || item.model !== MODEL || item.api !== API || item.stopReason !== "stop" || JSON.stringify(item.content) !== JSON.stringify([{ type: "text", text: plans[binding.scenario].final }])
        || !this.control.has(binding.sessionId, request, "context") || !this.control.has(binding.sessionId, request, "done")) throw new Error("Visual stored assistant/source receipt mismatch");
    }
    inspectImageArtifacts(join(this.root, "workspace"), this.roleRoot.uid, prepared.ownership, "visual");
  }
  private websitePreparation?: Readonly<{ binding: Binding; older?: Binding; files: WebsiteOwnership; visual: ImageArtifactOwnership }>;
  async prepareWebsiteStory(): Promise<Readonly<{ binding: Binding; older: Binding }>> {
    if (this.runtimePreset !== "websiteStory" || this.websitePreparation) throw new Error("Website prepare once under its startup preset");
    const workspace = join(this.root, "workspace");
    const files = prepareWebsiteFiles(workspace, this.roleRoot.uid); const visual = prepareImageArtifacts(workspace, this.roleRoot.uid, "visual");
    const binding = await this.prepareInitial("websiteStory", "current");
    this.websitePreparation = Object.freeze({ binding, files, visual });
    const older = await this.create("websiteStory", "older");
    this.websitePreparation = Object.freeze({ binding, older, files, visual });
    for (const role of [binding, older]) {
      if (!this.isWebsiteStoryOwnedSession(binding, role.sessionId)) throw new Error("Website preparation startup join missing");
      assertWebsiteHistory(rows((await this.messages(role.sessionId)).messages), role.sessionId, true, { provider: PROVIDER, model: MODEL, api: API });
    }
    if (this.control.attempts().length) throw new Error("Website cannot preexecute the story");
    return Object.freeze({ binding, older });
  }
  isWebsiteStoryOwnedSession(binding: Binding, id: string): boolean {
    const prepared = this.websitePreparation; const starts = websiteStoryStartups(this.control); const canonical = this.control.binding(binding.sessionId);
    if (!prepared || prepared.binding !== binding || this.runtimePreset !== "websiteStory" || binding.scenario !== "websiteStory" || binding.role !== "current"
      || binding.nonce !== this.control.nonce || canonical.nonce !== binding.nonce || canonical.scenario !== binding.scenario || canonical.role !== binding.role
      || starts[0]?.sessionId !== binding.sessionId) throw new Error("Website root ownership refused");
    assertWebsiteStartups(starts, this.control.nonce, join(this.root, "workspace"), join(this.root, "agent/sessions"), { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.extensionPath });
    const row = starts.find(value => value.sessionId === id); if (!row) return false;
    if (!this.control.has(id, 1, "loaded") || this.control.loaded(id).extensionPath !== this.extensionPath) throw new Error("Website startup not loaded");
    this.owned.add(id); return true;
  }
  async websiteStoryDrain(binding: Binding, older: Binding): Promise<void> {
    const prepared = this.websitePreparation; const starts = websiteStoryStartups(this.control); const loaded = this.control.loadedSessions();
    if (!prepared || prepared.binding !== binding || prepared.older !== older || starts.length !== 2 || starts[1]?.sessionId !== older.sessionId
      || older.role !== "older" || older.scenario !== "websiteStory" || older.nonce !== this.control.nonce || loaded.length !== 2
      || loaded.some(row => !starts.some(start => start.sessionId === row.sessionId))) throw new Error("Website exact actual two-role allocation refused");
    await this.control.waitMarker(binding.sessionId, 2, "done");
    for (const role of [binding, older]) {
      if (!this.isWebsiteStoryOwnedSession(binding, role.sessionId)) throw new Error("Website unknown SDK role");
      await this.preflight(role); const state = await this.idle(role.sessionId, true); const queue = record(state.queue);
      if (state.sessionName !== websiteNames[role === binding ? "current" : "older"] || state.cwd !== join(this.root, "workspace")
        || state.sessionFile !== starts.find(row => row.sessionId === role.sessionId)?.sessionFile || !Array.isArray(queue.steering) || queue.steering.length
        || !Array.isArray(queue.followUp) || queue.followUp.length) throw new Error("Website actual rename/file/queue identity refused");
      const contributions = rows(state.webContributions);
      if (contributions.length !== 2 || !contributions.some(row => row.key === "website-launch-board" && row.slot === "panel" && row.kind === "rendered")
        || !contributions.some(row => row.key === "website-launch-board-launcher" && row.slot === "fab" && row.kind === "static")) throw new Error("Website actual static UI registration refused");
      const history = rows((await this.messages(role.sessionId)).messages); const branch = rows((await this.get(`/api/messages?sessionId=${role.sessionId}&scope=branch`)).messages);
      assertWebsiteHistory(history, role.sessionId, role === older, { provider: PROVIDER, model: MODEL, api: API });
      assertWebsiteHistory(branch, role.sessionId, role === older, { provider: PROVIDER, model: MODEL, api: API });
      if (record(state.stats).conversationMessages !== history.length || branch.length !== history.length
        || branch.some((row, index) => row.entryId !== history[index]?.entryId || row.parentEntryId !== history[index]?.parentEntryId || JSON.stringify(row.raw) !== JSON.stringify(history[index]?.raw))) throw new Error("Website raw/projected retained SDK history disagreement");
      assertWebsiteTree(role.sessionId, history, await this.get(`/api/session/tree?sessionId=${role.sessionId}`));
      if (this.control.has(role.sessionId, 1, "input") !== (role === binding) || this.control.has(role.sessionId, 2, "input")) throw new Error("Website exact one submitted input refused");
      for (const ordinal of [1, 2]) {
        for (const marker of ["request", "context", "done"] as const) if (this.control.has(role.sessionId, ordinal, marker) !== (role === binding)) throw new Error("Website actual callback/tool lifecycle evidence refused");
        if (this.control.has(role.sessionId, ordinal, "error") || this.control.has(role.sessionId, ordinal, "aborted")) throw new Error("Website failure/abort not permitted");
      }
      // Both genuine tools belong to callback 1; do not relabel the write as callback 2's tool.
      for (const tool of [1, 2] as const) for (const phase of ["start", "admitted", "end"] as const) {
        if (this.control.has(role.sessionId, 1, websiteToolMarker(tool, phase)) !== (role === binding)) throw new Error("Website actual first-assistant tool lifecycle refused");
      }
    }
    const attempts = this.control.attempts();
    if (attempts.length !== 2 || attempts.some((row, index) => row.attempt !== index + 1 || row.admitted !== index + 1 || row.sessionId !== binding.sessionId || row.outcome !== "done")) throw new Error("Website exact natural two callbacks refused");
    const workspace = join(this.root, "workspace");
    inspectWebsiteFiles(workspace, this.roleRoot.uid, true, prepared.files);
    inspectWebsiteFiles(workspace, this.roleRoot.uid, true, websiteOutput(this.control, binding.sessionId));
    inspectImageArtifacts(workspace, this.roleRoot.uid, prepared.visual, "visual");
  }
  private recommendedAddonsPreparation?: Readonly<{ root: Binding; ownership: ImageArtifactOwnership }>;
  async prepareRecommendedAddons(): Promise<Binding> {
    if (this.runtimePreset !== "recommendedAddons" || this.recommendedAddonsPreparation) throw new Error("Recommended add-ons startup preset required once");
    const root = await this.prepareInitial("recommendedAddons");
    const ownership = prepareImageArtifacts(join(this.root, "workspace"), this.roleRoot.uid, "visual");
    this.recommendedAddonsPreparation = Object.freeze({ root, ownership });
    const registry = this.recommendedAddonsRegistry(root);
    if (registry.startups.length !== 1 || this.control.attempts().length) throw new Error("Recommended add-ons starter must be sole/unprompted");
    assertRecommendedAddonHistory(rows((await this.messages(root.sessionId)).messages), 0, { provider: PROVIDER, model: MODEL, api: API, tools: TOOLS });
    return root;
  }
  private recommendedAddonsRegistry(root: Binding): RecommendedAddonRegistry {
    const registry = this.control.recommendedAddonsRegistry(); const canonical = this.control.binding(root.sessionId);
    if (!registry || this.runtimePreset !== "recommendedAddons" || root.scenario !== "recommendedAddons" || root.nonce !== this.control.nonce
      || canonical.nonce !== root.nonce || canonical.scenario !== root.scenario || canonical.name !== root.name
      || this.recommendedAddonsPreparation?.root !== root || registry.startups[0]?.sessionId !== root.sessionId) throw new Error("Recommended add-ons actual root authority refused");
    assertRecommendedAddonRegistry(registry, { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.extensionPath }); return registry;
  }
  isRecommendedAddonsOwnedSession(root: Binding, sessionId: string): boolean {
    const registry = this.recommendedAddonsRegistry(root); const startup = registry.startups.find(row => row.sessionId === sessionId);
    if (!startup) return false;
    if (!this.control.has(sessionId, 1, "loaded") || this.control.loaded(sessionId).extensionPath !== startup.extensionPath) throw new Error("Recommended add-ons actual startup not loaded");
    this.owned.add(sessionId); return true;
  }
  async recommendedAddonsDrain(root: Binding, sceneSessionIds: readonly string[]): Promise<void> {
    const registry = this.recommendedAddonsRegistry(root); const loaded = this.control.loadedSessions();
    if (registry.startups.length !== 6 || sceneSessionIds.length !== 5 || new Set(sceneSessionIds).size !== 5
      || sceneSessionIds.some((id, index) => id !== registry.startups[index + 1]?.sessionId)
      || loaded.length !== 6 || loaded.some(row => !registry.startups.some(startup => startup.sessionId === row.sessionId))) throw new Error("Recommended add-ons five actual New/SDK allocations disagree");
    const prompted: string[] = [];
    for (const [index, startup] of registry.startups.entries()) {
      if (!this.isRecommendedAddonsOwnedSession(root, startup.sessionId)) throw new Error("Recommended add-ons unowned scene");
      const turn = recommendedAddonTurn(index); const binding = this.control.binding(startup.sessionId);
      if (turn) { prompted.push(startup.sessionId); await this.control.waitMarker(startup.sessionId, 1, "done"); }
      await this.preflight(binding); const state = await this.idle(startup.sessionId, true); const queue = record(state.queue);
      assertRecommendedAddonContributions(state.webContributions);
      if (state.cwd !== registry.cwd || state.sessionFile !== startup.sessionFile || !Array.isArray(queue.steering) || queue.steering.length
        || !Array.isArray(queue.followUp) || queue.followUp.length) throw new Error("Recommended add-ons actual file/cwd/queue identity refused");
      const history = rows((await this.messages(startup.sessionId)).messages);
      const count = assertRecommendedAddonHistory(history, index, { provider: PROVIDER, model: MODEL, api: API, tools: TOOLS });
      const branch = rows((await this.get(`/api/messages?sessionId=${startup.sessionId}&scope=branch`)).messages);
      assertRecommendedAddonHistory(branch, index, { provider: PROVIDER, model: MODEL, api: API, tools: TOOLS });
      if (record(state.stats).conversationMessages !== count || branch.length !== history.length
        || branch.some((row, ordinal) => row.entryId !== history[ordinal]?.entryId || row.parentEntryId !== history[ordinal]?.parentEntryId || JSON.stringify(row.raw) !== JSON.stringify(history[ordinal]?.raw))) throw new Error("Recommended add-ons raw/projected SDK persistence disagreement");
      assertRecommendedAddonTree(startup.sessionId, history, await this.get(`/api/session/tree?sessionId=${startup.sessionId}`), index);
      if (this.control.has(startup.sessionId, 1, "input") !== !!turn || this.control.has(startup.sessionId, 1, "request") !== !!turn
        || this.control.has(startup.sessionId, 1, "context") !== !!turn || this.control.has(startup.sessionId, 1, "done") !== !!turn
        || this.control.has(startup.sessionId, 2, "input") || this.control.has(startup.sessionId, 1, "error") || this.control.has(startup.sessionId, 1, "aborted")) throw new Error("Recommended add-ons empty/prompted actual admission refused");
    }
    const attempts = this.control.attempts();
    if (prompted.length !== 2 || attempts.length !== 2 || attempts.some((attempt, index) => attempt.attempt !== index + 1 || attempt.sessionId !== prompted[index] || attempt.admitted !== 1 || attempt.outcome !== "done")) throw new Error("Recommended add-ons exact two actual callbacks refused");
    inspectImageArtifacts(join(this.root, "workspace"), this.roleRoot.uid, this.recommendedAddonsPreparation!.ownership, "visual");
  }
  async prepareSessionDefaults(scenario: SessionDefaultsScenario): Promise<Binding> {
    if (!isSessionDefaultsScenario(scenario)) throw new Error("Unknown defaults case");
    const root = await this.prepareInitial(scenario); // real named root; metadata, not invented conversation
    this.control.configureSessionDefaults(scenario, root.sessionId, join(this.root, "workspace"));
    await this.preflight(root);
    assertSessionDefaultsHistory(rows((await this.messages(root.sessionId)).messages), null, { provider: PROVIDER, model: MODEL, api: API });
    if (record((await this.state(root.sessionId)).stats).conversationMessages !== 0) throw new Error("Defaults root conversation not empty");
    return root;
  }
  private defaultsRegistry(root: Binding): SessionDefaultsRegistry {
    const registry = this.control.sessionDefaultsRegistry(); const canonical = this.control.binding(root.sessionId);
    if (!registry || !isSessionDefaultsScenario(root.scenario) || registry.plan.rootId !== root.sessionId || registry.plan.scenario !== root.scenario
      || canonical.nonce !== root.nonce || canonical.scenario !== root.scenario || canonical.name !== root.name || root.nonce !== this.control.nonce) throw new Error("Wrong defaults root ownership");
    return registry;
  }
  /** Actual bounded startup membership only, before browser hello; never UUID adoption. */
  isSessionDefaultsOwnedSession(root: Binding, id: string): boolean {
    const registry = this.defaultsRegistry(root);
    if (![registry.root.sessionId, ...registry.allocations.map(item => item.startup.sessionId)].includes(id)) return false;
    if (!this.control.has(id, 1, "loaded") || this.control.loaded(id).extensionPath !== sessionDefaultsMember(registry, id).startup.extensionPath) throw new Error("Defaults member lacks actual SDK loaded receipt");
    this.owned.add(id); return true;
  }
  /** Teardown may register startup-proven app sessions even when a UI assertion failed before hello. */
  syncSessionDefaultsOwnership(): void {
    if (this.websitePreparation) for (const row of websiteStoryStartups(this.control)) this.isWebsiteStoryOwnedSession(this.websitePreparation.binding, row.sessionId);
    if (this.recommendedAddonsPreparation) {
      const root = this.recommendedAddonsPreparation.root;
      for (const startup of this.recommendedAddonsRegistry(root).startups) this.isRecommendedAddonsOwnedSession(root, startup.sessionId);
    }
    const visual = this.control.visualRegistry();
    if (visual && this.visualPreparation) for (const startup of [visual.root, ...(visual.created ? [visual.created] : [])]) this.isVisualOwnedSession(this.visualPreparation.root, startup.sessionId);
    const registry = this.control.sessionDefaultsRegistry(); if (!registry) return;
    const errors: unknown[] = [];
    for (const startup of [registry.root, ...registry.allocations.map(item => item.startup)]) {
      try {
        if (!this.control.has(startup.sessionId, 1, "loaded") || this.control.loaded(startup.sessionId).extensionPath !== startup.extensionPath) throw new Error("Defaults cleanup membership not loaded");
        this.owned.add(startup.sessionId);
      } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "Defaults partial app-session registration failed");
  }
  async recordSessionDefaultsResponse(root: Binding, payload: unknown): Promise<void> {
    const registry = this.defaultsRegistry(root);
    const joined = assertSessionDefaultsResponse(registry, payload);
    if (!this.isSessionDefaultsOwnedSession(root, joined.sessionId)) throw new Error("Unowned actual New response");
    this.control.joinSessionDefaultsResponse(joined);
  }
  async sessionDefaultsDrain(root: Binding): Promise<void> {
    const registry = this.defaultsRegistry(root); this.control.requireSessionDefaultsJoins(); this.syncSessionDefaultsOwnership();
    const expected = sessionDefaultsPlans[registry.plan.scenario]; const loaded = this.control.loadedSessions();
    const ids = [registry.root.sessionId, ...registry.allocations.map(item => item.startup.sessionId)];
    if (loaded.length !== expected.allocations + 1 || loaded.some(item => !ids.includes(item.sessionId))) throw new Error("Extra/missing defaults actual SDK allocation");
    const promptedIds: string[] = [];
    for (const [index, startup] of [registry.root, ...registry.allocations.map(item => item.startup)].entries()) {
      const input = index === 0 ? null : expected.inputs[index - 1] ?? null;
      if (input !== null) { promptedIds.push(startup.sessionId); await this.control.waitMarker(startup.sessionId, 1, "done"); }
      const binding = this.control.binding(startup.sessionId); await this.preflight(binding);
      const state = await this.idle(startup.sessionId, true);
      const queue = isRecord(state.queue) ? state.queue : undefined; const stats = isRecord(state.stats) ? state.stats : undefined;
      // Validate the one actual SDK system update plus the two UI turns before
      // comparing raw SDK statistics. This is the existing single history GET,
      // reordered only within the supplemental post-oracle drain.
      const history = rows((await this.messages(startup.sessionId)).messages);
      const expectedConversations = assertSessionDefaultsHistory(history, input, { provider: PROVIDER, model: MODEL, api: API, tools: TOOLS });
      const conversations = stats?.conversationMessages;
      const cwdEqual = state.cwd === registry.plan.cwd; const fileEqual = (state.sessionFile || null) === startup.sessionFile;
      const steering = queue?.steering; const followUp = queue?.followUp;
      if (!cwdEqual || !fileEqual || conversations !== expectedConversations
        || !Array.isArray(steering) || !Array.isArray(followUp) || steering.length || followUp.length) {
        // Failure-only bounded classifications: never publish actual private paths,
        // session IDs, queue text or DTO contents. -1 means no bounded numeric count;
        // queue counts cap at513 to distinguish overflow without payload expansion.
        const boundedConversations = typeof conversations === "number" && Number.isSafeInteger(conversations) && conversations >= 0 && conversations <= 512;
        throw new Error([
          `Defaults drain ${registry.plan.scenario} role=${index}`,
          fixtureMismatch("cwd-equal", true, cwdEqual), fixtureMismatch("file-equal", true, fileEqual),
          fixtureMismatch("conversation-count", expectedConversations, boundedConversations ? conversations : -1),
          fixtureMismatch("steering-count-capped513", 0, Array.isArray(steering) ? Math.min(513, steering.length) : -1),
          fixtureMismatch("followUp-count-capped513", 0, Array.isArray(followUp) ? Math.min(513, followUp.length) : -1),
          `types cwdStr=${typeof state.cwd === "string"},cwdMissing=${state.cwd == null},fileStr=${typeof state.sessionFile === "string"},fileMissing=${state.sessionFile == null},fileOwned=${typeof state.sessionFile === "string" && state.sessionFile.startsWith(`${registry.plan.sessionRoot}/`)},statsObj=${stats !== undefined},convNum=${typeof conversations === "number"},convBounded=${boundedConversations},queueObj=${queue !== undefined},steerArr=${Array.isArray(steering)},followArr=${Array.isArray(followUp)}`,
        ].join("; "));
      }
      assertSessionDefaultsName(state.sessionName, registry.plan.scenario, index, input !== null);
      if (this.control.has(startup.sessionId, 1, "input") !== (input !== null) || this.control.has(startup.sessionId, 2, "input")
        || input !== null && !this.control.has(startup.sessionId, 1, "context")) throw new Error("Defaults blank/prompted phase mismatch");
    }
    const attempts = this.control.attempts();
    if (attempts.length !== promptedIds.length || promptedIds.some(id => attempts.filter(item => item.sessionId === id && item.admitted === 1 && item.outcome === "done").length !== 1)) throw new Error("Defaults per-session actual callback attribution mismatch");
    const ui = record((await this.get("/api/session-ui-state")).sessionUiState); const lanes = rows(ui.lanes);
    const first = registry.allocations[0]!.startup.sessionId; const last = registry.allocations.at(-1)!.startup.sessionId;
    if (lanes.find(item => item.sessionId === first)?.lane !== "pinned"
      || (registry.plan.scenario === "sessionDefaultsPin" ? lanes.some(item => item.sessionId === last)
        : lanes.find(item => item.sessionId === last)?.lane !== "pinned" || lanes.some(item => item.sessionId === registry.allocations[1]!.startup.sessionId))) throw new Error("Defaults final actual lane state mismatch");
    const defaults = record(record((await this.get("/api/settings")).settings).defaults);
    if (defaults.pinNewSessions !== (registry.plan.scenario === "sessionDefaultsReuse")) throw new Error("Defaults actual persisted preference mismatch");
  }
  async prepareRuntimeRoles(scenario: RuntimeScenario): Promise<Readonly<{ current: Binding; older: Binding }>> {
    if (!isRuntimeScenario(scenario)) throw new Error("Unknown finite runtime-role scenario");
    const current = await this.prepareInitial(scenario, "current");
    await this.seedHistory(current);
    const older = await this.prepareSeededOlder(current);
    return Object.freeze({ current, older });
  }
  private readonly attachmentReports = new Map<string, { readonly dev: number; readonly ino: number }>();
  private attachmentApiState?: { sessionId: string; stage: number; file?: FileMessageAttachment; authorizedDelete: boolean };
  async prepareAttachmentApi(): Promise<Binding> {
    if (this.attachmentApiState) throw new Error("One finite attachment API case only");
    const binding = await this.create("attachmentApiInvalidPng");
    this.attachmentApiState = { sessionId: binding.sessionId, stage: 0, authorizedDelete: false }; return binding;
  }
  async prepareAttachments(scenario: AttachmentBrowserScenario): Promise<Binding> {
    if (!isAttachmentScenario(scenario) || scenario === ("attachmentApiInvalidPng" as string)) throw new Error("Unknown browser pointer profile");
    const binding = await this.create(scenario);
    if (attachmentPlans[scenario].requests === 2) {
      // Authorized runtime web DATA, after allocation/resource preflight. Startup ancestor guards unchanged.
      const workspace = join(this.root, "workspace"); const artifacts = join(workspace, ".pi/web/artifacts");
      mkdirSync(artifacts, { recursive: true, mode: 0o700 });
      for (const path of [join(workspace, ".pi"), join(workspace, ".pi/web"), artifacts]) {
        const info = lstatSync(path);
        if (!this.rootMatches() || !info.isDirectory() || info.isSymbolicLink() || info.uid !== this.control.identity.uid || realpathSync(path) !== path) throw new Error("Owned report directory refused");
      }
      privateFile(join(artifacts, "report.md"), attachmentReport);
      const report = lstatSync(join(artifacts, "report.md"));
      this.attachmentReports.set(binding.sessionId, Object.freeze({ dev: report.dev, ino: report.ino }));
    }
    return binding;
  }
  async attachmentApiFetch(binding: Binding, path: string, init: RequestInit = {}): Promise<Response> {
    if (this.closePromise || this.exitObserved || this.closeObserved) throw new Error("Attachment API owner admission closed");
    const callerSignal = init.signal;
    if (callerSignal != null && !(callerSignal instanceof AbortSignal)) throw new Error("Attachment API cancellation signal refused");
    callerSignal?.throwIfAborted();
    const state = this.attachmentApiState;
    if (binding.scenario !== "attachmentApiInvalidPng" || !state || state.sessionId !== binding.sessionId || !this.rootMatches()) throw new Error("Finite attachment API owner refused");
    const canonical = this.control.binding(binding.sessionId);
    if (canonical.nonce !== binding.nonce || canonical.scenario !== binding.scenario || canonical.name !== binding.name) throw new Error("Canonical API binding changed");
    const target = new URL(path, this.listenerReceipt.origin); const method = init.method ?? "GET";
    if (Object.keys(init).some(key => !["method", "headers", "body", "signal"].includes(key)) || target.origin !== this.listenerReceipt.origin || target.hash) throw new Error("Finite attachment API scope refused");
    let body = init.body;
    if (state.stage === 0) {
      if (path !== "/api/attachments?name=tiny.png&mediaType=image%2Fpng" || method !== "POST" || !Buffer.isBuffer(body) || !body.equals(attachmentBytes("attachmentApiInvalidPng"))) throw new Error("Exact invalid PNG upload required");
      target.searchParams.set("sessionId", binding.sessionId);
    } else if (state.stage === 1) {
      if (path !== "/api/prompt" || method !== "POST" || typeof body !== "string") throw new Error("Exact pointer prompt required");
      const value = record(JSON.parse(body));
      if (Object.keys(value).sort().join(",") !== "attachments,message" || value.message !== "describe this" || !Array.isArray(value.attachments) || value.attachments.length !== 1) throw new Error("Finite pointer API body refused");
      const file = value.attachments[0]; assertAttachmentDescriptor("attachmentApiInvalidPng", join(this.root, "workspace"), file);
      state.file = file; body = JSON.stringify({ ...value, sessionId: binding.sessionId }); // No waitFor/admission inserted.
    } else if (state.stage === 2) {
      if (path !== "/api/messages" || method !== "GET" || body !== undefined) throw new Error("Original immediate messages GET required");
      target.searchParams.set("sessionId", binding.sessionId);
    } else if (state.stage === 3 || state.stage === 4) {
      if (!state.file || path !== state.file.contentUrl || method !== "GET" || body !== undefined || (state.stage === 4 && !state.authorizedDelete)) throw new Error("Exact uploaded content URL required");
    } else throw new Error("Finite attachment API request count exceeded");
    state.stage++;
    const headers = new Headers(init.headers);
    headers.set("Origin", this.listenerReceipt.origin); headers.set("x-pi-web-client-id", "scripted-fixture-client");
    headers.set("x-scripted-fixture-user", "synthetic-owner"); headers.set("x-pi-web-test-client-intent", "api-test");
    // RAW normal Response: no body consumption, status substitution, delay, preflight/idle or admission wait.
    const workSignal = AbortSignal.timeout(this.remainingWork());
    return fetch(target, { ...init, method, headers, body, redirect: "error", signal: callerSignal ? AbortSignal.any([callerSignal, workSignal]) : workSignal });
  }
  async assertOwnedUploadDirectory(binding: Binding, value: unknown): Promise<void> {
    const state = this.attachmentApiState;
    if (binding.scenario !== "attachmentApiInvalidPng" || !state || state.sessionId !== binding.sessionId || state.stage !== 4 || state.authorizedDelete) throw new Error("Intentional deletion phase refused");
    assertAttachmentDescriptor("attachmentApiInvalidPng", join(this.root, "workspace"), value);
    const receipt = this.control.attachmentInputReceipt(binding.sessionId, 1);
    if (!receipt.file || !receipt.physical || JSON.stringify(value) !== JSON.stringify(receipt.file) || JSON.stringify(value) !== JSON.stringify(state.file)) throw new Error("Actual upload descriptor changed");
    inspectOwnedAttachment(join(this.root, "workspace"), this.control.identity.uid, "attachmentApiInvalidPng", value, receipt.physical);
    const names = readdirSync(dirname(value.path));
    if (names.length !== 1 || names[0] !== value.name || !this.rootMatches()) throw new Error("Only the actual single-upload UUID directory may be removed");
    state.authorizedDelete = true; // Caller performs original bounded rm; NOT role/retention cleanup.
  }
  async attachmentApiDrain(binding: Binding): Promise<void> {
    const state = this.attachmentApiState;
    if (!state || state.sessionId !== binding.sessionId || state.stage !== 5 || !state.authorizedDelete || !state.file || existsSync(dirname(state.file.path))) throw new Error("Original upload deletion/410 sequence incomplete");
    await this.drainAttachments(binding, true);
  }
  async attachmentBrowserDrain(binding: Binding, uploads: readonly unknown[]): Promise<void> {
    if (!isAttachmentScenario(binding.scenario) || binding.scenario === "attachmentApiInvalidPng") throw new Error("Not a browser pointer profile");
    if (uploads.length !== (binding.scenario === "attachmentOnly" ? 2 : 1)) throw new Error("Unexpected actual upload response count");
    for (const value of uploads) { assertAttachmentDescriptor(binding.scenario, join(this.root, "workspace"), value); inspectOwnedAttachment(join(this.root, "workspace"), this.control.identity.uid, binding.scenario, value); }
    const receipt = this.control.attachmentInputReceipt(binding.sessionId, 1);
    if (JSON.stringify(receipt.file) !== JSON.stringify(uploads.at(-1))) throw new Error("Actual 201 upload/prompt correlation mismatch");
    await this.drainAttachments(binding, false);
  }
  private async drainAttachments(binding: Binding, deleted: boolean): Promise<void> {
    if (!isAttachmentScenario(binding.scenario)) throw new Error("Not a finite pointer profile");
    const count = attachmentPlans[binding.scenario].requests;
    await this.control.waitMarker(binding.sessionId, count, "done"); await this.preflight(binding);
    const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Pointer queue not naturally drained");
    const attempts = this.control.attempts();
    if (attempts.length !== count || attempts.some((item, index) => item.sessionId !== binding.sessionId || item.admitted !== index + 1 || item.outcome !== "done")) throw new Error("Unexpected pointer SDK callback accounting");
    const first = this.control.attachmentInputReceipt(binding.sessionId, 1);
    if (!first.file || !first.physical) throw new Error("Missing independently authenticated pointer");
    if (!deleted) inspectOwnedAttachment(join(this.root, "workspace"), this.control.identity.uid, binding.scenario, first.file, first.physical);
    const messages = rows((await this.messages(binding.sessionId)).messages).filter(item => item.role !== "system");
    if (messages.length !== count * 2) throw new Error("Unexpected pointer history count");
    for (let request = 1; request <= count; request++) {
      const input = this.control.attachmentInputReceipt(binding.sessionId, request); const user = messages[(request - 1) * 2]; const assistant = messages[(request - 1) * 2 + 1];
      const raw = record(user?.raw); const content = raw.content;
      const exact = typeof content === "string" ? content : Array.isArray(content) && content.length === 1 && record(content[0]).type === "text" ? record(content[0]).text : undefined;
      const output = record(assistant?.raw); const expected = request === 1 ? "Mock response." : attachmentReportOutput;
      if (user?.role !== "user" || assistant?.role !== "assistant" || exact !== input.text || user.text !== (request === 1 ? attachmentPlans[binding.scenario].input : "show markdown artifact")
        || JSON.stringify(user.attachments ?? []) !== JSON.stringify(request === 1 ? [first.file] : []) || output.stopReason !== "stop" || output.provider !== PROVIDER || output.model !== MODEL || output.api !== API
        || JSON.stringify(output.content) !== JSON.stringify([{ type: "text", text: expected }]) || !this.control.has(binding.sessionId, request, "input") || !this.control.has(binding.sessionId, request, "context")) throw new Error("Actual SDK canonical pointer/privacy/history mismatch");
    }
    if (count === 2) {
      const path = join(this.root, "workspace/.pi/web/artifacts/report.md"); const expected = this.attachmentReports.get(binding.sessionId); const file = lstatSync(path);
      if (!expected || !file.isFile() || file.isSymbolicLink() || realpathSync(path) !== path || file.dev !== expected.dev || file.ino !== expected.ino
        || file.uid !== this.control.identity.uid || file.nlink !== 1 || (file.mode & 0o777) !== 0o600 || file.size !== Buffer.byteLength(attachmentReport) || !this.rootMatches()) throw new Error("Original owned report source changed");
      const response = await fetch(`${this.listenerReceipt.origin}/api/session-artifacts/${binding.sessionId}/report.md`, { headers: { ...this.browserHeaders }, signal: AbortSignal.timeout(this.remainingWork()) });
      if (response.status !== 200 || await response.text() !== attachmentReport) throw new Error("Actual owned report serving/source mismatch");
    }
  }
  private compactionPreparation?: { binding: Binding; root?: Binding; older?: Binding; files?: readonly SummaryFileIdentity[]; targetId?: string; navigation?: Promise<Record<string, unknown>> };
  /** Genuine setup turns finish before the original page/body. This never compacts or summarizes. */
  async prepareCompactionHistory(scenario: CompactionScenario): Promise<{ binding: Binding; older?: Binding }> {
    if (!isCompactionScenario(scenario) || this.compactionPreparation || this.runtimePreset !== (scenario === "branchSummaryRetry" ? "branchSummaryRetry" : "standard")) throw new Error("Compaction finite setup/preset refused");
    if (scenario === "compactionVisual") {
      const root = await this.prepareVisual(scenario); this.compactionPreparation = { binding: root, root }; return { binding: root };
    }
    const binding = await this.prepareInitial(scenario, "current"); this.compactionPreparation = { binding };
    if (rows((await this.messages(binding.sessionId)).messages).some(row => row.role !== "system") || this.control.attempts().length) throw new Error("Compaction setup must start actually empty");
    if (scenario === "branchSummaryRetry") {
      const rootTree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); if (typeof rootTree.leafId !== "string") throw new Error("Actual metadata branch root missing");
      const first = await this.prompt(binding); if (first.ok !== true || first.admission !== "confirmed") throw new Error("Branch A admission refused");
      await this.control.waitMarker(binding.sessionId, 1, "done"); await this.idle(binding.sessionId, true);
      const firstTree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); if (typeof firstTree.leafId !== "string") throw new Error("Actual branch A leaf missing");
      this.compactionPreparation.targetId = firstTree.leafId;
      await this.request("/api/session/tree/navigate", { sessionId: binding.sessionId, targetId: rootTree.leafId });
      const second = await this.request("/api/prompt", { sessionId: binding.sessionId, message: branchInputB, waitFor: "admission" });
      if (second.ok !== true || second.admission !== "confirmed") throw new Error("Branch B admission refused");
    } else {
      assertSummarySeedOwner(this.control, binding.sessionId, join(this.root, "workspace"));
      this.compactionPreparation.files = prepareSummaryFiles(join(this.root, "workspace"), this.roleRoot.uid);
      const admitted = await this.prompt(binding); if (admitted.ok !== true || admitted.admission !== "confirmed") throw new Error("Actual eligible-history admission refused");
    }
    await this.control.waitMarker(binding.sessionId, 2, "done"); await this.idle(binding.sessionId, true);
    if (!this.control.summaryProof(binding.sessionId)) throw new Error("Native public preparation proof missing");
    if (scenario === "compactionAnimation") {
      const older = await this.prepareSeededOlder(binding); this.compactionPreparation.older = older;
      const currentAttempts = this.seededOlderCurrentAttempts(binding, older, 3);
      if (currentAttempts.length !== 2 || currentAttempts.some((attempt, index) => attempt.sessionId !== binding.sessionId || attempt.ownerSessionId !== undefined || attempt.admitted !== index + 1 || attempt.outcome !== "done")) throw new Error("Animation actual current seed/older setup accounting refused");
      await this.request("/api/sessions/open", { sessionId: binding.sessionId, cwd: join(this.root, "workspace") });
    }
    return { binding, ...(this.compactionPreparation.older ? { older: this.compactionPreparation.older } : {}) };
  }
  /** Original visual New/rename/model-picker actions happen first; only then seed that actual new session. */
  async seedCompactionVisual(root: Binding, newResponse: unknown): Promise<Binding> {
    const prepared = this.compactionPreparation;
    if (!prepared || prepared.root !== root || prepared.binding !== root || root.scenario !== "compactionVisual") throw new Error("Compaction visual allocation phase refused");
    await this.bindVisualNewSession(root, newResponse);
    const binding = this.visualPreparation?.created; if (!binding) throw new Error("Actual visual new binding missing");
    assertSummarySeedOwner(this.control, binding.sessionId, join(this.root, "workspace"));
    prepared.binding = binding; prepared.files = prepareSummaryFiles(join(this.root, "workspace"), this.roleRoot.uid);
    const admitted = await this.prompt(binding); if (admitted.ok !== true || admitted.admission !== "confirmed") throw new Error("Visual eligible history not admitted");
    await this.control.waitMarker(binding.sessionId, 2, "done"); await this.idle(binding.sessionId, true); return binding;
  }
  compactionTokensBefore(binding: Binding): number {
    if (this.compactionPreparation?.binding !== binding) throw new Error("Foreign compaction owner");
    const proof = this.control.summaryProof(binding.sessionId); if (!proof) throw new Error("Actual SDK token source missing"); return proof.tokensBefore;
  }
  startBranchSummary(binding: Binding): void {
    const prepared = this.compactionPreparation;
    if (!prepared || prepared.binding !== binding || binding.scenario !== "branchSummaryRetry" || !prepared.targetId || prepared.navigation) throw new Error("Real summarized navigation phase refused");
    const proof = this.control.summaryProof(binding.sessionId);
    if (!proof || proof.targetId !== prepared.targetId) throw new Error("Actual abandoned branch/target join missing");
    prepared.navigation = this.request("/api/session/tree/navigate", { sessionId: binding.sessionId, targetId: prepared.targetId, summarize: true });
    void prepared.navigation.catch(() => undefined); // Original retry UI observes the live operation; drain retains/rethrows its cause.
  }
  async compactionDrain(binding: Binding, events: readonly Record<string, unknown>[]): Promise<void> {
    try {
      const prepared = this.compactionPreparation;
      if (!prepared || prepared.binding !== binding || !isCompactionScenario(binding.scenario)) throw new Error("Foreign summary drain");
      const scenario = binding.scenario; const plan = compactionPlans[scenario]; const proof = this.control.summaryProof(binding.sessionId);
      if (!proof) throw new Error("Summary actual public proof absent");
      let navigationReceipt: Record<string, unknown> | undefined;
      if (scenario === "branchSummaryRetry") { if (!prepared.navigation) throw new Error("Native navigation never started"); navigationReceipt = await prepared.navigation; }
      await this.control.waitMarker(binding.sessionId, plan.callbacks, scenario === "compactionAnimation" ? "aborted" : "done");
      await this.preflight(binding); const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
      if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Summary native queues not empty");
      if (scenario === "compactionAnimation" && !prepared.older) throw new Error("Animation actual seeded older missing");
      const attempts = scenario === "compactionAnimation" ? this.seededOlderCurrentAttempts(binding, prepared.older!, 3) : this.control.attempts();
      if (attempts.length !== plan.callbacks || attempts.some((attempt, index) => attempt.admitted !== index + 1 || (index < plan.preparation ? attempt.sessionId !== binding.sessionId || attempt.ownerSessionId !== undefined || attempt.outcome !== "done"
        : attempt.ownerSessionId !== binding.sessionId || attempt.sessionId === binding.sessionId || attempt.outcome !== (scenario === "compactionAnimation" ? "aborted" : scenario === "branchSummaryRetry" && index < 4 ? "error" : "done")))) throw new Error("Actual model/summary routing/callback accounting refused");
      const summaryAttempts = attempts.slice(plan.preparation);
      if (new Set(summaryAttempts.map(attempt => attempt.sessionId)).size !== 1) throw new Error("SDK retry changed its native summary routing operation");
      const history = rows((await this.messages(binding.sessionId)).messages); const branch = rows((await this.get(`/api/messages?sessionId=${binding.sessionId}&scope=branch`)).messages);
      const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
      const snapshots = branch.map(row => record(row.raw)); snapshots.filter(row => row.role === "system").forEach(assertImageArtifactSystem);
      const users = snapshots.filter(row => row.role === "user"); const assistants = snapshots.filter(row => row.role === "assistant"); const results = snapshots.filter(row => row.role === "toolResult");
      const expectedUsers = scenario === "branchSummaryRetry" ? [compactionPlans.branchSummaryRetry.input] : [compactionSeedInput, ...(scenario === "compactionVisual" ? [compactionPlans.compactionVisual.input] : [])];
      if (users.length !== expectedUsers.length || users.some((row, index) => JSON.stringify(row.content) !== JSON.stringify([{ type: "text", text: expectedUsers[index] }]))) throw new Error("Summary native user/handled-input accounting refused");
      assistants.forEach(row => assertEstimatedSummaryUsage(row.usage));
      if (assistants.some(row => row.provider !== PROVIDER || row.model !== MODEL || row.api !== API || row.errorMessage !== undefined || !["stop", "toolUse"].includes(String(row.stopReason)))) throw new Error("Summary actual assistant source refused");
      for (const row of [...history, ...branch]) if (typeof row.entryId !== "string" || !nodes.some(node => node.id === row.entryId && node.isOnActivePath === true && (node.parentId ?? undefined) === row.parentEntryId)) throw new Error("Summary actual history/tree entry join refused");
      if (tree.sessionId !== binding.sessionId || !nodes.some(node => node.id === tree.leafId && node.isCurrentLeaf === true)) throw new Error("Summary actual leaf missing");
      if (scenario === "branchSummaryRetry") {
        if (results.length || assistants.length !== 1 || JSON.stringify(assistants[0]?.content) !== JSON.stringify([{ type: "text", text: branchReplyA }])
          || !nodes.some(node => node.id === proof.fromId && node.isOnActivePath === false)) throw new Error("Genuine abandoned branch not retained");
        const summaries = history.filter(row => record(row.raw).role === "branchSummary");
        if (summaries.length !== 1) throw new Error(fixtureMismatch("Actual projected SDK branch summary count", 1, summaries.length));
        const raw = record(summaries[0]!.raw);
        if (raw.fromId !== proof.fromId || typeof raw.summary !== "string" || !raw.summary.includes(compactionSummaryText)
          || summaries[0]?.parentEntryId !== proof.targetId || tree.leafId !== summaries[0]?.entryId) throw new Error("Actual persisted branch summary/target refused");
        const entry = record(navigationReceipt?.summaryEntry);
        if (navigationReceipt?.ok !== true || navigationReceipt.cancelled !== false || entry.type !== "branch_summary" || entry.id !== summaries[0]?.entryId
          || entry.parentId !== proof.targetId || entry.fromId !== proof.fromId || entry.summary !== raw.summary || entry.fromHook === true || record(navigationReceipt.state).sessionId !== binding.sessionId) throw new Error("Actual public SDK branch-summary entry receipt refused");
        assertEstimatedSummaryUsage(entry.usage);
        const retries = events.filter(event => event.type === "auto_retry_start" || event.type === "auto_retry_end");
        if (events.length !== 5 || retries.length !== 5 || retries[0]?.source !== "summarization" || retries[0].attempt !== 1 || retries[0].maxAttempts !== 3 || retries[0].delayMs !== 400
          || retries[0].errorMessage !== branchRetryFailure || retries[1]?.source !== "branchSummary" || retries[2]?.source !== "summarization" || retries[2].attempt !== 2 || retries[2].maxAttempts !== 3 || retries[2].delayMs !== 800
          || retries[2].errorMessage !== branchRetryFailure || retries[3]?.source !== "branchSummary" || retries[4]?.type !== "auto_retry_end" || retries[4].source !== "summarization" || retries[4].success !== true
          || [retries[1], retries[3]].some(event => ["attempt", "maxAttempts", "delayMs", "errorMessage"].some(key => event[key] !== undefined))) {
          // Failure-only, source-controlled primitive codes from the existing detached JSON ledger.
          const typeCode = (value: unknown) => ["undefined", "object", "boolean", "number", "string"].indexOf(typeof value);
          const enumCode = (value: unknown, allowed: readonly string[]) => typeof value === "string" ? allowed.indexOf(value) + 1 : 0;
          const numberCode = (value: unknown) => value === undefined ? -1 : typeof value !== "number" ? -2
            : !Number.isFinite(value) ? -3 : !Number.isInteger(value) ? -4 : value < 0 || value > 10000 ? -5 : value;
          const fields = ["type", "source", "attempt", "maxAttempts", "delayMs", "errorMessage", "success"] as const;
          throw new Error("Actual native summary retry sequence refused", { cause: new Error(JSON.stringify({
            v: 1, p: "branchRetry", n: events.length,
            r: events.slice(0, 5).map(event => [
              typeCode(event.type), enumCode(event.type, ["auto_retry_start", "auto_retry_end", "compaction_start", "compaction_end"]),
              typeCode(event.source), enumCode(event.source, ["summarization", "branchSummary"]),
              numberCode(event.attempt), numberCode(event.maxAttempts), numberCode(event.delayMs),
              typeCode(event.success), event.success === true ? 1 : event.success === false ? 0 : -1,
              typeCode(event.errorMessage), event.errorMessage === branchRetryFailure,
              fields.reduce((mask, field, index) => mask | (Object.hasOwn(event, field) ? 1 << index : 0), 0),
            ]),
          })) });
        }
      } else {
        if (!prepared.files) throw new Error("Summary input identity missing");
        assertSummarySeedOwner(this.control, binding.sessionId, join(this.root, "workspace"));
        inspectSummaryFiles(join(this.root, "workspace"), this.roleRoot.uid, prepared.files);
        if (results.length !== 8 || assistants.length !== (scenario === "compactionVisual" ? 3 : 2)) throw new Error("Summary real eligible history cardinality refused");
        for (const index of summaryReadIndexes) if (results[index]?.toolCallId !== summaryReadCallId(binding.sessionId, index) || results[index]?.isError !== false
          || JSON.stringify(results[index]?.content) !== JSON.stringify([{ type: "text", text: summaryReadText(index) }]) || !this.control.has(binding.sessionId, 1, summaryReadMarker(index, "end"))) throw new Error("Summary native read content/receipt refused");
        if (JSON.stringify(assistants[1]?.content) !== JSON.stringify([{ type: "text", text: compactionSeedFinal }]) || scenario === "compactionVisual" && JSON.stringify(assistants[2]?.content) !== JSON.stringify([{ type: "text", text: compactionVisualReply }])) throw new Error("Summary genuine final text refused");
        const lifecycle = events.filter(event => event.type === "compaction_start" || event.type === "compaction_end"); const end = lifecycle[1];
        if (events.length !== 2 || lifecycle.length !== 2 || lifecycle[0]?.type !== "compaction_start" || lifecycle[0].reason !== "manual" || end?.type !== "compaction_end" || end.reason !== "manual" || end.willRetry !== false || end.aborted !== (scenario === "compactionAnimation")) throw new Error("Actual native compaction lifecycle refused");
        const compactNodes = nodes.filter(node => node.type === "compaction");
        if (scenario === "compactionAnimation") {
          if (compactNodes.length || !this.control.has(binding.sessionId, 1, "summary-controller-error") || this.control.has(binding.sessionId, 1, "summary-controller-complete")) throw new Error("Aborted compaction fabricated a summary");
        } else {
          const result = record(end.result); assertEstimatedSummaryUsage(result.usage); const compacted = history.filter(row => record(row.raw).role === "compactionSummary"); const raw = record(compacted[0]?.raw);
          if (compactNodes.length !== 1 || compacted.length !== 1 || compactNodes[0]?.id !== compacted[0]?.entryId || tree.leafId !== compactNodes[0]?.id
            || result.tokensBefore !== proof.tokensBefore || result.firstKeptEntryId !== proof.targetId || raw.tokensBefore !== proof.tokensBefore || raw.summary !== result.summary
            || typeof raw.summary !== "string" || !raw.summary.includes(compactionSummaryText) || !nodes.some(node => node.id === proof.targetId)) throw new Error("Actual SDK compaction entry/count/kept boundary refused");
        }
      }
      const startup = this.control.read(`${binding.sessionId}.sdk-start.json`); assertSessionDefaultsStartup(startup, this.control.nonce);
      if (startup.sessionId !== binding.sessionId || startup.provider !== PROVIDER || startup.model !== MODEL || startup.api !== API || startup.extensionPath !== this.extensionPath
        || startup.reason !== (prepared.root ? "new" : "startup") || !prepared.root && startup.previousSessionFile !== null
        || state.cwd !== startup.cwd || state.sessionFile !== startup.sessionFile || record(state.stats).conversationMessages !== history.length) throw new Error("Summary native persistence source changed");
      const loaded = this.control.loadedSessions(); const expectedIds = [binding.sessionId, ...(prepared.root ? [prepared.root.sessionId] : []), ...(prepared.older ? [prepared.older.sessionId] : [])];
      if (loaded.length !== expectedIds.length || loaded.some(row => !expectedIds.includes(row.sessionId))) throw new Error("Summary actual SDK role cardinality changed");
      if (prepared.root) {
        const registry = this.control.visualRegistry();
        if (!registry?.created || registry.created.sessionId !== binding.sessionId || registry.root.sessionId !== prepared.root.sessionId || this.control.loadedSessions().length !== 2
          || rows((await this.messages(prepared.root.sessionId)).messages).some(row => row.role !== "system")) throw new Error("Compaction visual actual New lineage/starter refused");
      }
      if (prepared.older) await this.verifySeededOlder(binding, prepared.older);
    } catch (error) { throw new AggregateError([error], "Native compaction/summary post-oracle proof failed", { cause: error }); }
  }
  private controlledRevealBinding?: Binding;
  /** Non-navigating and unprompted: the original browser producer-start owns admission. */
  async prepareControlledReveal(kind: ControlledRevealKind): Promise<Binding> {
    if (this.runtimePreset !== "standard" || this.controlledRevealBinding) throw new Error("Controlled reveal requires one ordinary startup preparation");
    const binding = await this.prepareInitial(controlledRevealScenario(kind), "current");
    this.controlledRevealBinding = binding; this.controlledRevealOwner(binding);
    const history = rows((await this.messages(binding.sessionId)).messages);
    if (history.some(row => row.role !== "system") || this.control.attempts().length || this.control.has(binding.sessionId, 1, "input")) throw new Error("Controlled reveal must begin genuinely empty");
    history.forEach(row => assertImageArtifactSystem(row.raw)); return binding;
  }
  private controlledRevealOwner(binding: Binding): ControlledRevealScenario {
    const canonical = this.control.binding(binding.sessionId); const loaded = this.control.loadedSessions();
    if (this.runtimePreset !== "standard" || this.controlledRevealBinding !== binding || !isControlledRevealScenario(binding.scenario)
      || binding.role !== "current" || binding.nonce !== this.control.nonce || canonical.nonce !== binding.nonce || canonical.scenario !== binding.scenario
      || canonical.role !== binding.role || canonical.name !== binding.name || this.owned.size !== 1 || !this.owned.has(binding.sessionId)
      || loaded.length !== 1 || loaded[0]?.sessionId !== binding.sessionId) throw new Error("Controlled reveal actual sole current binding refused");
    const startup = this.control.read(`${sessionKey(binding.sessionId)}.sdk-start.json`); assertSessionDefaultsStartup(startup, this.control.nonce);
    if (startup.sessionId !== binding.sessionId || startup.reason !== "startup" || startup.previousSessionFile !== null || startup.observedName !== null
      || startup.cwd !== join(this.root, "workspace") || !startup.sessionFile?.startsWith(`${join(this.root, "agent/sessions")}/`)
      || startup.provider !== PROVIDER || startup.model !== MODEL || startup.api !== API || startup.extensionPath !== this.extensionPath) throw new Error("Controlled reveal actual SDK startup provenance refused");
    return binding.scenario;
  }
  async startControlledReveal(binding: Binding): Promise<void> {
    try {
      this.controlledRevealOwner(binding);
      if (this.control.attempts().length || this.control.has(binding.sessionId, 1, "input")) throw new Error("Controlled reveal cannot start twice");
      const admitted = await this.prompt(binding);
      if (admitted.ok !== true || admitted.admission !== "confirmed") throw new Error("Controlled reveal genuine user admission not confirmed");
      await this.control.waitMarker(binding.sessionId, 1, "prefix"); // ACK actual model publication, never DOM readiness.
    } catch (error) { throw new AggregateError([error], "Controlled reveal start failed"); }
  }
  async releaseControlledReveal(binding: Binding, phase: ControlledRevealPhase): Promise<void> {
    try {
      this.controlledRevealOwner(binding);
      if (phase !== "model" && phase !== "finish") throw new Error("Controlled reveal unknown publication phase");
      this.control.release(binding.sessionId, 1, phase);
      if (phase === "model") await this.control.waitMarker(binding.sessionId, 1, "reveal-continuation");
    } catch (error) { throw new AggregateError([error], "Controlled reveal publication release failed"); }
  }
  async controlledRevealDrain(binding: Binding): Promise<void> {
    try {
      const scenario = this.controlledRevealOwner(binding);
      await this.revealDrain(binding); // Canonical one-input/one-callback reveal provenance/queue/history proof.
      await this.control.waitMarker(binding.sessionId, 1, "reveal-sdk-ended");
      const history = rows((await this.messages(binding.sessionId)).messages);
      const branch = rows((await this.get(`/api/messages?sessionId=${binding.sessionId}&scope=branch`)).messages);
      const identity = { provider: PROVIDER, model: MODEL, api: API };
      assertControlledRevealMessages(history.map(row => row.raw), scenario, identity);
      assertControlledRevealMessages(branch.map(row => row.raw), scenario, identity);
      if (history.length !== branch.length || branch.some((row, index) => row.entryId !== history[index]?.entryId || row.parentEntryId !== history[index]?.parentEntryId || JSON.stringify(row.raw) !== JSON.stringify(history[index]?.raw))) throw new Error("Controlled reveal raw/projected SDK history disagrees");
      assertControlledRevealTree(binding.sessionId, history, await this.get(`/api/session/tree?sessionId=${binding.sessionId}`));
      const state = await this.idle(binding.sessionId, true); const startup = this.control.read(`${binding.sessionId}.sdk-start.json`); assertSessionDefaultsStartup(startup, this.control.nonce);
      if (state.cwd !== startup.cwd || state.sessionFile !== startup.sessionFile || record(state.stats).conversationMessages !== history.length
        || !this.control.has(binding.sessionId, 1, "prefix") || !this.control.has(binding.sessionId, 1, "reveal-continuation")
        || this.control.has(binding.sessionId, 2, "input") || this.control.has(binding.sessionId, 2, "request")) throw new Error("Controlled reveal native file/count/publication evidence refused");
    } catch (error) { throw new AggregateError([error], "Controlled reveal native drain failed"); }
  }
  async revealDrain(binding: Binding): Promise<void> {
    if (!isRevealScenario(binding.scenario)) throw new Error("Not a finite reveal profile");
    await this.control.waitMarker(binding.sessionId, 1, "done"); await this.preflight(binding);
    const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Reveal unexpectedly queued");
    const attempts = this.control.attempts();
    if (attempts.length !== 1 || attempts[0]?.sessionId !== binding.sessionId || attempts[0].admitted !== 1 || attempts[0].outcome !== "done"
      || !this.control.has(binding.sessionId, 1, "input") || !this.control.has(binding.sessionId, 1, "context")
      || this.control.has(binding.sessionId, 1, "error") || this.control.has(binding.sessionId, 1, "aborted")) throw new Error("Unexpected reveal callback/context accounting");
    const messages = rows((await this.messages(binding.sessionId)).messages).filter(item => item.role !== "system");
    const user = messages[0]; const assistant = messages[1]; const raw = record(assistant?.raw);
    if (messages.length !== 2 || user?.role !== "user" || user.text !== revealPlans[binding.scenario].input || assistant?.role !== "assistant"
      || typeof user.entryId !== "string" || typeof assistant.entryId !== "string" || assistant.parentEntryId !== user.entryId
      || raw.stopReason !== "stop" || raw.provider !== PROVIDER || raw.model !== MODEL || raw.api !== API
      || JSON.stringify(raw.content) !== JSON.stringify([{ type: "text", text: revealFinal(binding.scenario) }])
      || assistant.text !== revealFinal(binding.scenario)) throw new Error("Actual SDK reveal history/content mismatch");
  }
  private readonly messageActionSeeds = new Map<string, { readonly user: string; readonly assistant: string }>();
  private readonly messageActionResets = new Set<string>();
  async prepareMessageActions(scenario: MessageActionsScenario): Promise<Binding> {
    if (!isMessageActionsScenario(scenario) || this.messageActionSeeds.size >= 2) throw new Error("Finite message action preparation refused");
    const binding = await this.create(scenario); await this.seedHistory(binding);
    const messages = rows((await this.messages(binding.sessionId)).messages).filter(item => item.role !== "system");
    if (messages.length !== 2 || typeof messages[0]?.entryId !== "string" || typeof messages[1]?.entryId !== "string"
      || messages[1].parentEntryId !== messages[0].entryId) throw new Error("Missing actual public seed entry relationship");
    this.messageActionSeeds.set(binding.sessionId, Object.freeze({ user: messages[0].entryId, assistant: messages[1].entryId }));
    return binding;
  }
  async resetMessageActions(binding: Binding): Promise<void> {
    await this.preflight(binding);
    const seed = this.messageActionSeeds.get(binding.sessionId);
    if (binding.scenario !== "messageRerun" || !seed || this.messageActionResets.has(binding.sessionId)
      || this.control.attempts().length !== 1 || this.control.has(binding.sessionId, 2, "input")) throw new Error("Finite action reset refused");
    this.messageActionResets.add(binding.sessionId); // One normal navigation, never history mutation/deletion.
    const result = await this.request("/api/session/tree/navigate", { sessionId: binding.sessionId, targetId: seed.assistant });
    if (result.cancelled !== false || result.leafId !== seed.assistant || this.control.attempts().length !== 1) throw new Error("Actual seed branch restore failed");
    const active = rows((await this.messages(binding.sessionId)).messages).filter(item => item.role !== "system");
    if (active.length !== 2 || active[0]?.entryId !== seed.user || active[1]?.entryId !== seed.assistant
      || active[0]?.text !== streamFollowSeed.input || active[1]?.text !== streamFollowSeed.final) throw new Error("Restored actual seed branch mismatch");
    // Caller retains the ORIGINAL page.reload; same session/owner/hello authority.
  }
  async messageActionsDrain(binding: Binding, action: "rerun" | "continue"): Promise<void> {
    if (binding.scenario !== (action === "rerun" ? "messageRerun" : action === "continue" ? "messageContinue" : "INVALID")) throw new Error("Wrong finite action drain");
    await this.control.waitMarker(binding.sessionId, 2, "done"); await this.preflight(binding);
    const state = await this.idle(binding.sessionId, true); const seed = this.messageActionSeeds.get(binding.sessionId);
    if (!seed || (action === "rerun" && !this.messageActionResets.has(binding.sessionId))) throw new Error("Missing actual action seed/reset");
    const attempts = this.control.attempts();
    if (attempts.length !== 2 || attempts.some((item, index) => item.sessionId !== binding.sessionId || item.admitted !== index + 1 || item.outcome !== "done")
      || !this.control.has(binding.sessionId, 1, "input") || !this.control.has(binding.sessionId, 2, "input") || !this.control.has(binding.sessionId, 2, "context")) throw new Error("Unexpected message action callback/context accounting");
    const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Message action unexpectedly queued");
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    const user = nodes.find(item => item.id === seed.user); const assistant = nodes.find(item => item.id === seed.assistant);
    if (tree.sessionId !== binding.sessionId || !user || !assistant || assistant.parentId !== seed.user) throw new Error("Actual action source entries disappeared");
    const active = rows((await this.messages(binding.sessionId)).messages).filter(item => item.role !== "system");
    if (active.length !== 2 || active[0]?.role !== "user" || active[1]?.role !== "assistant" || active[0].text !== streamFollowSeed.input) throw new Error("Wrong active action branch");
    const raw = record(active[1].raw);
    if (raw.stopReason !== "stop" || raw.provider !== PROVIDER || raw.model !== MODEL || raw.api !== API) throw new Error("Wrong actual action assistant");
    if (action === "continue") {
      if (tree.leafId !== seed.assistant || active[0].entryId !== seed.user || active[1].entryId !== seed.assistant
        || active[1].text !== streamFollowSeed.final || !nodes.some(item => item.role === "user" && item.preview === plans.messageContinue.input && item.isOnActivePath === false)
        || !nodes.some(item => item.role === "assistant" && item.preview === "Mock response." && item.isOnActivePath === false)) throw new Error("Move-only continue branch mismatch");
    } else {
      if (active[0].entryId === seed.user || active[1].entryId === seed.assistant || active[1].text !== "Mock response."
        || tree.leafId !== active[1].entryId || assistant.isOnActivePath !== false
        || !nodes.some(item => item.id === active[1].entryId && item.parentId === active[0].entryId && item.isCurrentLeaf === true)) throw new Error("Actual rerun branch mismatch");
    }
  }
  async providerErrorTreeDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "providerErrorTree") throw new Error("Wrong provider error presentation profile");
    await this.control.waitMarker(binding.sessionId, 1, "error"); await this.preflight(binding);
    const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Provider presentation unexpectedly queued");
    const attempts = this.control.attempts();
    if (attempts.length !== 1 || attempts[0]?.sessionId !== binding.sessionId || attempts[0].admitted !== 1 || attempts[0].outcome !== "error"
      || !this.control.has(binding.sessionId, 1, "input") || this.control.has(binding.sessionId, 1, "done")) throw new Error("Unexpected provider error callback accounting");
    const messages = rows((await this.messages(binding.sessionId)).messages).filter(item => item.role !== "system");
    const user = messages[0]; const assistant = messages[1]; const raw = record(assistant?.raw);
    if (messages.length !== 2 || user?.role !== "user" || user.text !== plans.providerErrorTree.input || assistant?.role !== "assistant"
      || typeof user.entryId !== "string" || typeof assistant.entryId !== "string" || assistant.parentEntryId !== user.entryId
      || raw.stopReason !== "error" || raw.errorMessage !== providerTreeError || JSON.stringify(raw.content) !== "[]"
      || raw.provider !== PROVIDER || raw.model !== MODEL || raw.api !== API) throw new Error("Actual persisted provider error mismatch");
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    const node = nodes.find(item => item.id === assistant.entryId);
    if (tree.sessionId !== binding.sessionId || tree.leafId !== assistant.entryId || !node || node.parentId !== user.entryId
      || node.isCurrentLeaf !== true || node.isOnActivePath !== true || typeof node.preview !== "string" || !node.preview.includes("The usage limit has been reached")
      || !nodes.some(item => item.id === user.entryId && item.isOnActivePath === true)) throw new Error("Actual SDK provider error tree attribution mismatch");
  }
  private nextFourFile?: { readonly dev: number; readonly ino: number; readonly uid: number };
  private compactToolIdentity?: CompactToolIdentity;
  private artifactPreparation?: Readonly<{ scenario: ArtifactScenario | GalleryScenario; sessionId: string; ownership: ImageArtifactOwnership }>;
  prepareVideoArtifact(): Promise<Binding> { return this.prepareArtifact("videoArtifact"); }
  prepareAudioArtifact(): Promise<Binding> { return this.prepareArtifact("audioArtifact"); }
  prepareImageArtifact(): Promise<Binding> { return this.prepareArtifact("imageArtifact"); }
  prepareReportArtifact(): Promise<Binding> { return this.prepareArtifact("reportArtifact"); }
  prepareLongReportArtifact(): Promise<Binding> { return this.prepareArtifact("longReportArtifact"); }
  prepareHtmlArtifact(): Promise<Binding> { return this.prepareArtifact("htmlArtifact"); }
  private async githubRegistration(binding: Binding): Promise<void> {
    if (binding.scenario !== "githubReference" || this.runtimePreset !== "githubReference" || !githubReferenceBootstrap(this.control)) throw new Error("GitHub profile/startup selection refused");
    const startup = this.control.read(`${binding.sessionId}.sdk-start.json`); assertSessionDefaultsStartup(startup, this.control.nonce);
    const state = await this.state(binding.sessionId); const loaded = this.control.loaded(binding.sessionId);
    if (this.control.loadedSessions().length !== 1 || startup.sessionId !== binding.sessionId || startup.cwd !== join(this.root, "workspace") || state.cwd !== startup.cwd
      || state.sessionFile !== startup.sessionFile || !startup.sessionFile || !startup.sessionFile.startsWith(`${join(this.root, "agent", "sessions")}/`) || startup.reason !== "startup" || startup.previousSessionFile !== null || startup.extensionPath !== this.extensionPath || loaded.extensionPath !== startup.extensionPath
      || startup.provider !== PROVIDER || startup.model !== MODEL || startup.api !== API) throw new Error("GitHub actual SDK root/registration lineage refused");
    assertGithubDescriptor(state.webContributions);
  }
  async prepareGithubReference(): Promise<Binding> {
    if (this.runtimePreset !== "githubReference") throw new Error("GitHub requires selected startup preset");
    const binding = await this.prepareInitial("githubReference", "current"); await this.preflight(binding); await this.githubRegistration(binding);
    if (this.control.attempts().length || rows((await this.messages(binding.sessionId)).messages).some(item => item.role !== "system")) throw new Error("GitHub initial SDK conversation not empty");
    return binding;
  }
  async githubReferenceDrain(binding: Binding): Promise<void> {
    await this.control.waitMarker(binding.sessionId, 1, "done"); const state = await this.idle(binding.sessionId, true);
    await this.preflight(binding); await this.githubRegistration(binding);
    const queue = record(state.queue); const attempts = this.control.attempts();
    if (!Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length || attempts.length !== 1
      || attempts[0]?.sessionId !== binding.sessionId || attempts[0].admitted !== 1 || attempts[0].outcome !== "done"
      || !this.control.has(binding.sessionId, 1, "input") || !this.control.has(binding.sessionId, 1, "context") || this.control.has(binding.sessionId, 2, "input")) throw new Error("GitHub actual callback/input/queue accounting refused");
    const history = rows((await this.messages(binding.sessionId)).messages); history.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    const turns = history.filter(item => item.role !== "system"); if (turns.length !== 2) throw new Error("GitHub SDK conversation cardinality refused");
    assertGithubUser(turns[0]);
    const branch = rows((await this.get(`/api/messages?sessionId=${binding.sessionId}&scope=branch`)).messages).filter(item => item.role !== "system");
    if (branch.length !== 2 || branch.some((item, index) => item.entryId !== turns[index]?.entryId || JSON.stringify(item.raw) !== JSON.stringify(turns[index]?.raw))) throw new Error("GitHub retained/projected SDK history disagreement");
    const assistant = record(turns[1]?.raw);
    if (turns[1]?.role !== "assistant" || assistant.provider !== PROVIDER || assistant.model !== MODEL || assistant.api !== API || assistant.stopReason !== "stop" || assistant.errorMessage !== undefined
      || JSON.stringify(assistant.content) !== JSON.stringify([{ type: "text", text: githubReferencePlan.final }])) throw new Error("GitHub actual SDK completion source/bytes refused");
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    if (tree.sessionId !== binding.sessionId || tree.leafId !== turns[1]?.entryId) throw new Error("GitHub actual SDK leaf refused");
    for (const turn of turns) {
      const node = nodes.find(item => item.id === turn.entryId);
      if (typeof turn.entryId !== "string" || !node || node.parentId !== turn.parentEntryId || node.role !== turn.role || node.isOnActivePath !== true) throw new Error("GitHub actual SDK entry join refused");
    }
    let parent = turns[1]?.parentEntryId; const seen = new Set<unknown>();
    while (parent !== turns[0]?.entryId) {
      if (typeof parent !== "string" || seen.has(parent) || seen.size >= history.length) throw new Error("GitHub SDK user/completion ancestry refused"); seen.add(parent);
      const row = history.find(item => item.entryId === parent); const node = nodes.find(item => item.id === parent);
      if (row?.role !== "system" || !node || node.parentId !== row.parentEntryId) throw new Error("GitHub unexpected intervening SDK entry"); parent = node.parentId;
    }
  }
  async prepareRetryErrors(): Promise<Binding> {
    const binding = await this.create("retryErrors"); await this.preflight(binding);
    if (this.control.attempts().length || rows((await this.messages(binding.sessionId)).messages).some(item => item.role !== "system")) throw new Error("Retry profile must start with empty actual conversation");
    return binding;
  }
  async retryErrorsDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "retryErrors" || this.runtimePreset !== "retryErrors") throw new Error("Retry ownership/preset refused");
    await this.control.waitMarker(binding.sessionId, 5, "done"); const state = await this.idle(binding.sessionId, true); await this.preflight(binding);
    const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length) throw new Error("Retry queues not empty");
    const attempts = this.control.attempts();
    if (attempts.length !== 5 || attempts.some((item, index) => item.sessionId !== binding.sessionId || item.admitted !== index + 1 || item.outcome !== (index < 4 ? "error" : "done"))) throw new Error("Actual SDK retry/manual callback accounting refused");
    if (!this.control.has(binding.sessionId, 1, "input")) throw new Error("Retry original input missing");
    for (const request of [1, 2, 3, 4, 5]) {
      if (!this.control.has(binding.sessionId, request, "context") || this.control.has(binding.sessionId, request, "aborted") || request > 1 && this.control.has(binding.sessionId, request, "input")) throw new Error("Retry context/input/signal receipt refused");
    }
    const terminal = retrySnapshot(this.control, binding.sessionId, 4, { provider: PROVIDER, model: MODEL, api: API }); const recovered = retrySnapshot(this.control, binding.sessionId, 5, { provider: PROVIDER, model: MODEL, api: API });
    for (const previous of terminal.nodes) if (JSON.stringify(recovered.nodes.find(node => node.id === previous.id)) !== JSON.stringify(previous)) throw new Error("SDK retained retry entry changed across manual continuation");
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    if (tree.sessionId !== binding.sessionId || tree.leafId !== recovered.leafId || nodes.length !== recovered.nodes.length) throw new Error("Retry public tree/SDK snapshot disagreement");
    const failures = recovered.nodes.filter(node => node.role === "assistant").slice(0, 4);
    for (const entry of recovered.nodes) {
      const node = nodes.find(item => item.id === entry.id);
      if (!node || node.type !== entry.type || node.parentId !== entry.parentId || entry.role !== undefined && node.role !== entry.role) throw new Error("Retry actual public entry join refused");
    }
    if (nodes.find(node => node.id === terminal.leafId)?.isOnActivePath !== false || failures.slice(0, 3).some(entry => nodes.find(node => node.id === entry.id)?.isOnActivePath !== true)) throw new Error("Manual retry did not branch only the failed tail");
    const projected = rows((await this.messages(binding.sessionId)).messages); projected.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    const conversation = projected.filter(item => item.role !== "system");
    if (conversation.map(item => item.role).join(",") !== "user,assistant" || JSON.stringify(record(conversation[0]?.raw).content) !== JSON.stringify([{ type: "text", text: retryErrorPlan.input }])) throw new Error("Retry projected history/new-user omission refused");
    assertRetryAssistant(conversation[1]?.raw, 5, { provider: PROVIDER, model: MODEL, api: API });
    const user = recovered.nodes.find(node => node.role === "user");
    if (conversation[0]?.entryId !== user?.id || conversation[1]?.entryId !== recovered.leafId) throw new Error("Retry projection retained source IDs refused");
    const branch = rows((await this.get(`/api/messages?sessionId=${binding.sessionId}&scope=branch`)).messages).filter(item => item.role !== "system");
    if (branch.map(item => item.role).join(",") !== "user,assistant,assistant,assistant,assistant" || branch[0]?.entryId !== user?.id) throw new Error("Retry raw active branch lost failed attempts");
    for (let index = 0; index < 4; index++) {
      const ordinal = index === 3 ? 5 : index + 1;
      assertRetryAssistant(branch[index + 1]?.raw, ordinal, { provider: PROVIDER, model: MODEL, api: API });
      if (branch[index + 1]?.entryId !== (index === 3 ? recovered.leafId : failures[index]?.id)) throw new Error("Retry raw failed-entry/source ID mismatch");
    }
  }
  async customMessageDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "customMessageCard" || !this.owned.has(binding.sessionId)) throw new Error("Custom actual session ownership refused");
    await this.preflight(binding);
    const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length) throw new Error("Custom queues not empty");
    for (const marker of ["input", "custom-hook-entered", "custom-hook-returned", "custom-sdk-aborted"] as const) {
      if (!this.control.has(binding.sessionId, 1, marker)) throw new Error("Custom genuine hook or native SDK cancellation receipt missing");
    }
    const attempts = this.control.attempts();
    if (attempts.length > 1 || this.control.has(binding.sessionId, 2, "input") || this.control.has(binding.sessionId, 1, "done") || this.control.has(binding.sessionId, 1, "error")) throw new Error("Custom unexpected completion or extra input");
    const callback = attempts.length === 1;
    if (callback && (attempts[0]?.sessionId !== binding.sessionId || attempts[0].admitted !== 1 || attempts[0].outcome !== "aborted"
      || !this.control.has(binding.sessionId, 1, "context") || !this.control.has(binding.sessionId, 1, "custom-model-aborted") || !this.control.has(binding.sessionId, 1, "aborted"))) throw new Error("Custom callback started without genuine signal abort/context proof");
    if (!callback && this.control.has(binding.sessionId, 1, "request")) throw new Error("Custom callback admission without actual invocation");
    const all = rows((await this.messages(binding.sessionId)).messages);
    assertCustomMessageHistory(all, { provider: PROVIDER, model: MODEL, api: API }, callback);
    const turns = all.filter(item => item.role !== "system"); const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    if (tree.sessionId !== binding.sessionId || tree.leafId !== turns.at(-1)?.entryId) throw new Error("Custom actual tree leaf mismatch");
    for (let index = 1; index < turns.length; index++) {
      const current = turns[index]!; const node = nodes.find(item => item.id === current.entryId);
      if (!node || node.parentId !== current.parentEntryId) throw new Error("Custom actual SDK parent mismatch");
      let parent = node.parentId; const visited = new Set<unknown>();
      while (parent !== turns[index - 1]!.entryId) {
        if (typeof parent !== "string" || visited.has(parent) || visited.size >= all.length) throw new Error("Custom SDK ancestry missing");
        visited.add(parent);
        const system = all.find(item => item.role === "system" && item.entryId === parent); const ancestor = nodes.find(item => item.id === parent);
        if (!system || !ancestor || ancestor.parentId !== system.parentEntryId) throw new Error("Custom non-system ancestry refused");
        parent = ancestor.parentId;
      }
    }
    if (!nodes.some(item => item.id === turns[0]?.entryId)) throw new Error("Custom real user entry missing");
  }
  prepareGallery(scenario: GalleryScenario): Promise<Binding> {
    if (!isGalleryScenario(scenario)) throw new Error("Unknown finite gallery");
    return this.prepareArtifact(scenario);
  }
  private async prepareArtifact(scenario: ArtifactScenario | GalleryScenario): Promise<Binding> {
    if (!isGalleryScenario(scenario)) artifactPlan(scenario); // Closed discriminator, not caller-supplied text/files.
    if (this.artifactPreparation || !this.rootMatches()) throw new Error("Finite artifact preparation refused");
    const binding = await this.create(scenario, "current");
    const ownership = prepareImageArtifacts(join(this.root, "workspace"), this.roleRoot.uid, scenario === "galleryComposer" ? "gallery-composer" : "image");
    this.artifactPreparation = Object.freeze({ scenario, sessionId: binding.sessionId, ownership });
    await this.preflight(binding);
    inspectImageArtifacts(join(this.root, "workspace"), this.roleRoot.uid, ownership);
    const messages = rows((await this.messages(binding.sessionId)).messages);
    messages.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    if (messages.some(item => item.role !== "system") || this.control.attempts().length) throw new Error("Finite artifact session not empty");
    return binding;
  }
  async galleryDrain(binding: Binding, uploads: readonly unknown[]): Promise<void> {
    const prepared = this.artifactPreparation;
    if (!isGalleryScenario(binding.scenario) || binding.role !== "current" || !prepared || prepared.scenario !== binding.scenario || prepared.sessionId !== binding.sessionId || !this.rootMatches()) throw new Error("Gallery canonical ownership refused");
    const scenario = binding.scenario; const workspace = join(this.root, "workspace");
    if (uploads.length !== (scenario === "galleryComposer" ? 1 : 0)) throw new Error("Gallery upload cardinality refused");
    const uploadIdentity = uploads.length ? inspectGalleryUpload(workspace, this.roleRoot.uid, uploads[0]) : undefined;
    // Post-oracle drain follows the actual first context receipt, never forces
    // two callbacks when native early steering already produced one combined reply.
    await this.control.waitMarker(binding.sessionId, 2, "input"); await this.control.waitMarker(binding.sessionId, 1, "done");
    const first = this.control.galleryReply(binding.sessionId, 1); const count = first === "combined" ? 1 : 2;
    if (count === 2) await this.control.waitMarker(binding.sessionId, 2, "done");
    await this.preflight(binding); const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length) throw new Error("Gallery queues not drained");
    const inputs = this.control.galleryInputs(binding.sessionId);
    const attempts = this.control.attempts();
    if (inputs.length !== 2 || attempts.length !== count || attempts.some((item, index) => item.sessionId !== binding.sessionId || item.admitted !== index + 1 || item.outcome !== "done")) throw new Error("Gallery actual admission/callback accounting refused");
    for (const sequence of [1, 2]) if (!this.control.has(binding.sessionId, sequence, "input")) throw new Error("Gallery input hook receipt missing");
    const all = rows((await this.messages(binding.sessionId)).messages); all.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    const messages = all.filter(item => item.role !== "system"); const raw = messages.map(item => record(item.raw));
    if (messages.map(item => item.role).join(",") !== (first === "combined" ? "user,user,assistant" : "user,assistant,user,assistant")) throw new Error("Unapproved gallery complete history");
    let request = 0;
    for (const [index, item] of raw.entries()) if (item.role === "assistant") {
      request++;
      const kind = galleryContextReply(raw.slice(0, index) as unknown as TranscriptContext["messages"], scenario, request, inputs, { provider: PROVIDER, model: MODEL, api: API });
      if (this.control.galleryReply(binding.sessionId, request) !== kind || !this.control.has(binding.sessionId, request, "context") || !this.control.has(binding.sessionId, request, "done")) throw new Error("Gallery stored context/reply receipt mismatch");
      assertGalleryAssistant(item, scenario, kind, { provider: PROVIDER, model: MODEL, api: API });
    }
    const users = raw.filter(item => item.role === "user");
    if (request !== count || users.length !== 2 || users.some((item, index) => JSON.stringify(item.content) !== JSON.stringify([{ type: "text", text: inputs[index]!.text }]))) throw new Error("Gallery raw conversational source mismatch");
    const entries = messages.map(item => item.entryId);
    if (entries.some(id => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) || new Set(entries).size !== messages.length) throw new Error("Gallery public entry identity missing");
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    if (tree.sessionId !== binding.sessionId || tree.leafId !== entries.at(-1)) throw new Error("Gallery actual tree leaf refused");
    for (let index = 1; index < messages.length; index++) {
      const node = nodes.find(value => value.id === entries[index]);
      if (!node || node.parentId !== messages[index]!.parentEntryId) throw new Error("Gallery public parent receipt mismatch");
      let parent = node.parentId; const visited = new Set<unknown>();
      while (parent !== entries[index - 1]) {
        if (typeof parent !== "string" || visited.has(parent) || visited.size >= all.length) throw new Error("Gallery conversational ancestry missing");
        visited.add(parent); const system = all.find(item => item.entryId === parent && item.role === "system"); const ancestor = nodes.find(item => item.id === parent);
        if (!system || !ancestor || ancestor.parentId !== system.parentEntryId) throw new Error("Gallery non-system ancestry refused");
        parent = ancestor.parentId;
      }
    }
    inspectImageArtifacts(workspace, this.roleRoot.uid, prepared.ownership);
    if (uploadIdentity) inspectGalleryUpload(workspace, this.roleRoot.uid, uploads[0], uploadIdentity);
  }
  videoArtifactDrain(binding: Binding): Promise<void> { return this.artifactDrain("videoArtifact", binding); }
  audioArtifactDrain(binding: Binding): Promise<void> { return this.artifactDrain("audioArtifact", binding); }
  imageArtifactDrain(binding: Binding): Promise<void> { return this.artifactDrain("imageArtifact", binding); }
  reportArtifactDrain(binding: Binding): Promise<void> { return this.artifactDrain("reportArtifact", binding); }
  longReportArtifactDrain(binding: Binding): Promise<void> { return this.artifactDrain("longReportArtifact", binding); }
  htmlArtifactDrain(binding: Binding): Promise<void> { return this.artifactDrain("htmlArtifact", binding); }
  private async artifactDrain(scenario: ArtifactScenario, binding: Binding): Promise<void> {
    const plan = artifactPlan(scenario); const prepared = this.artifactPreparation;
    if (binding.scenario !== scenario || binding.role !== "current" || !prepared || prepared.scenario !== scenario
      || prepared.sessionId !== binding.sessionId || !this.rootMatches()) throw new Error("Finite artifact binding/ownership refused");
    await this.control.waitMarker(binding.sessionId, 1, "done"); await this.preflight(binding);
    const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length) throw new Error("Image artifact queues not empty");
    const attempts = this.control.attempts();
    if (attempts.length !== 1 || attempts[0]?.sessionId !== binding.sessionId || attempts[0].admitted !== 1 || attempts[0].outcome !== "done"
      || !this.control.has(binding.sessionId, 1, "input") || !this.control.has(binding.sessionId, 1, "context") || this.control.has(binding.sessionId, 2, "input")) throw new Error("Image artifact actual admission/context/attempt mismatch");
    const all = rows((await this.messages(binding.sessionId)).messages);
    all.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    const messages = all.filter(item => item.role !== "system");
    if (messages.map(item => item.role).join(",") !== "user,assistant" || messages[0]?.text !== plan.input || messages[1]?.text !== plan.final) throw new Error("Image artifact conversational history mismatch");
    const user = record(messages[0]?.raw); const assistant = record(messages[1]?.raw);
    if (user.role !== "user" || JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: plan.input }])
      || assistant.role !== "assistant" || assistant.provider !== PROVIDER || assistant.api !== API || assistant.model !== MODEL || assistant.stopReason !== "stop"
      || JSON.stringify(assistant.content) !== JSON.stringify([{ type: "text", text: plan.final }])) throw new Error("Image artifact actual model/source/text-only history mismatch");
    const entries = messages.map(item => item.entryId);
    if (entries.some(id => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) || new Set(entries).size !== 2) throw new Error("Image artifact public entry identity missing");
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    const assistantNode = nodes.find(node => node.id === entries[1]);
    if (tree.sessionId !== binding.sessionId || tree.leafId !== entries[1] || !assistantNode || assistantNode.parentId !== messages[1]?.parentEntryId) throw new Error("Image artifact actual assistant parent mismatch");
    // SDK system metadata may be persisted between conversational entries. Join
    // real public parents through only those validated system rows, never invent a direct edge.
    let parent = assistantNode.parentId; const visited = new Set<unknown>();
    while (parent !== entries[0]) {
      if (typeof parent !== "string" || visited.has(parent) || visited.size >= all.length) throw new Error("Image artifact user ancestry missing");
      visited.add(parent);
      const system = all.find(item => item.entryId === parent && item.role === "system"); const node = nodes.find(item => item.id === parent);
      if (!system || !node || node.parentId !== system.parentEntryId) throw new Error("Image artifact non-system ancestry refused");
      parent = node.parentId;
    }
    if (!nodes.some(node => node.id === entries[0])) throw new Error("Image artifact actual user entry missing");
    inspectImageArtifacts(join(this.root, "workspace"), this.roleRoot.uid, prepared.ownership);
  }
  async prepareQuietElapsed(): Promise<Readonly<{ binding: Binding; older: Binding }>> {
    if (this.budget.profile !== "quietElapsed" || this.runtimePreset !== "standard" || !this.rootMatches()) throw new Error("Quiet elapsed initial profile refused");
    const binding = await this.prepareInitial("quietRuntime", "current");
    const older = await this.create("quietRuntime", "older");
    if (binding.sessionId === older.sessionId || this.control.attempts().length
      || rows((await this.messages(binding.sessionId)).messages).length || rows((await this.messages(older.sessionId)).messages).length) throw new Error("Quiet elapsed requires genuinely empty SDK roles");
    this.control.prepareQuietElapsedPlan(binding.sessionId);
    return Object.freeze({ binding, older });
  }
  async quietElapsedDrain(binding: Binding, older: Binding): Promise<void> {
    if (this.budget.profile !== "quietElapsed" || binding.scenario !== "quietRuntime" || older.scenario !== "quietRuntime"
      || binding.role !== "current" || older.role !== "older" || binding.name !== "Current mock session" || older.name !== "Older mock session"
      || binding.sessionId === older.sessionId || this.control.loadedSessions().length !== 2) throw new Error("Quiet elapsed actual role ownership refused");
    assertQuietElapsedPlan(this.control.read("quiet-elapsed.json"), binding.nonce, binding.sessionId);
    await this.control.waitMarker(binding.sessionId, 1, "aborted");
    await this.preflight(binding); await this.preflight(older);
    for (const role of [binding, older]) {
      assertNextFourStartupCommands(this.control.read(`${role.sessionId}.startup-commands.json`), this.control.nonce, role.sessionId);
      const startup = this.control.read(`${role.sessionId}.sdk-start.json`); assertSessionDefaultsStartup(startup, this.control.nonce);
      const state = await this.idle(role.sessionId, true); const queue = record(state.queue);
      if (startup.sessionId !== role.sessionId || startup.cwd !== join(this.root, "workspace") || startup.sessionFile !== state.sessionFile
        || startup.provider !== PROVIDER || startup.model !== MODEL || startup.api !== API || startup.extensionPath !== this.extensionPath
        || !startup.sessionFile?.startsWith(`${join(this.root, "agent/sessions")}/`) || role === binding && (startup.reason !== "startup" || startup.previousSessionFile !== null)
        || !Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length) throw new Error("Quiet actual SDK startup/file/queues refused");
      const status = await this.get(`/api/sessions/${role.sessionId}/status`);
      if (status.sessionId !== role.sessionId || status.state !== "idle" || status.settled !== true || !Array.isArray(status.trackedWorkers)
        || status.trackedWorkers.length || status.pendingWakeups !== 0) throw new Error("Quiet native settled status refused");
    }
    const attempts = this.control.attempts();
    if (attempts.length !== 1 || attempts[0]?.sessionId !== binding.sessionId || attempts[0].admitted !== 1 || attempts[0].outcome !== "aborted"
      || !this.control.has(binding.sessionId, 1, "input") || !this.control.has(binding.sessionId, 1, "context") || !this.control.has(binding.sessionId, 1, "held")
      || this.control.has(binding.sessionId, 1, "done") || this.control.has(binding.sessionId, 1, "error") || this.control.has(binding.sessionId, 2, "input")) throw new Error("Quiet single real input/aborted callback refused");
    if (rows((await this.messages(older.sessionId)).messages).length) throw new Error("Quiet older history was not empty");
    const all = rows((await this.messages(binding.sessionId)).messages);
    all.filter(row => row.role === "system").forEach(row => assertImageArtifactSystem(row.raw));
    const turns = all.filter(row => row.role !== "system"); const user = turns[0]; const assistant = turns[1]; const raw = record(assistant?.raw);
    if (turns.length !== 2 || user?.role !== "user" || user.text !== "quiet runtime" || assistant?.role !== "assistant"
      || raw.provider !== PROVIDER || raw.model !== MODEL || raw.api !== API || raw.stopReason !== "aborted" || JSON.stringify(raw.content) !== "[]") throw new Error("Quiet genuine aborted history refused");
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    if (tree.sessionId !== binding.sessionId || tree.leafId !== assistant.entryId || typeof user.entryId !== "string" || typeof assistant.entryId !== "string"
      || user.entryId === assistant.entryId || !nodes.some(node => node.id === user.entryId && node.isOnActivePath === true)) throw new Error("Quiet actual SDK tree identity refused");
    const node = nodes.find(node => node.id === assistant.entryId);
    if (!node || node.parentId !== assistant.parentEntryId || node.isCurrentLeaf !== true || node.isOnActivePath !== true) throw new Error("Quiet actual SDK assistant tree refused");
    let parent = node.parentId; const seen = new Set<unknown>();
    while (parent !== user.entryId) {
      if (typeof parent !== "string" || seen.has(parent) || seen.size >= all.length) throw new Error("Quiet actual user ancestry refused"); seen.add(parent);
      const system = all.find(row => row.entryId === parent && row.role === "system"); const ancestor = nodes.find(row => row.id === parent);
      if (!system || !ancestor || ancestor.parentId !== system.parentEntryId) throw new Error("Quiet foreign ancestry refused"); parent = ancestor.parentId;
    }
  }
  async prepareRunningTimer(): Promise<Readonly<{ binding: Binding; older: Binding }>> {
    if (this.nextFourFile || !this.rootMatches()) throw new Error("Running timer preparation refused");
    const binding = await this.prepareInitial("runningTimerRead", "current");
    this.nextFourFile = this.prepareOwnedReadFile(nextFourRead("runningTimerRead")!);
    const older = await this.create("runningTimerRead", "older");
    if (binding.sessionId === older.sessionId || this.control.attempts().length
      || rows((await this.messages(binding.sessionId)).messages).length || rows((await this.messages(older.sessionId)).messages).length) throw new Error("Running timer requires distinct genuinely empty SDK roles");
    await this.preflight(binding); await this.preflight(older);
    return Object.freeze({ binding, older });
  }
  async runningTimerDrain(binding: Binding, older: Binding): Promise<void> {
    if (binding.scenario !== "runningTimerRead" || older.scenario !== "runningTimerRead" || binding.role !== "current" || older.role !== "older"
      || binding.name !== "Current mock session" || older.name !== "Older mock session" || binding.sessionId === older.sessionId) throw new Error("Running timer role ownership refused");
    await this.nextFourDrain(binding); // Natural completion only, after the final original timer oracle.
    await this.preflight(older);
    const state = await this.idle(older.sessionId, true); const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length
      || this.control.has(older.sessionId, 1, "input") || this.control.has(older.sessionId, 1, "request")
      || rows((await this.messages(older.sessionId)).messages).length) throw new Error("Empty older role gained fabricated or unexpected work");
  }
  private nativeToolPreparation?: { kind: NativeToolKind; root: Binding; older?: Binding; roles?: { older: Binding; release: Binding; git: Binding }; ownership: NativeOwnership; artifacts?: ImageArtifactOwnership; joined?: string };
  async prepareNativeToolScenario(kind: NativeToolKind): Promise<{ binding: Binding; older?: Binding; roles?: { older: Binding; release: Binding; git: Binding } }> {
    if (this.nativeToolPreparation || this.runtimePreset !== "standard" || !this.rootMatches()) throw new Error("Native finite preparation refused");
    const scenario = nativeToolScenario(kind); const root = await this.prepareInitial(scenario, "current");
    const workspace = join(this.root, "workspace");
    const artifacts = ["hero", "apiShowcase", "visualTool", "diffReview"].includes(kind) ? prepareImageArtifacts(workspace, this.roleRoot.uid, "visual") : undefined;
    const ownership = prepareNativeToolFile(workspace, this.roleRoot.uid, kind);
    let older: Binding | undefined; let roles: { older: Binding; release: Binding; git: Binding } | undefined;
    if (kind === "activity") older = await this.prepareSeededOlder(root);
    if (kind === "hero") roles = { older: await this.create(scenario, "older"), release: await this.create(scenario), git: await this.create(scenario) };
    if (older || roles) await this.request("/api/sessions/open", { sessionId: root.sessionId, cwd: workspace });
    if (nativeToolNeedsNew(kind)) this.control.configureNativeToolNew(scenario, root.sessionId, workspace);
    this.nativeToolPreparation = { kind, root, ownership, ...(artifacts ? { artifacts } : {}), ...(older ? { older } : {}), ...(roles ? { roles } : {}) };
    for (const binding of [root, ...(older ? [older] : []), ...(roles ? Object.values(roles) : [])]) {
      await this.preflight(binding);
      if (binding !== older && rows((await this.messages(binding.sessionId)).messages).some(row => row.role !== "system")) throw new Error("Native role not actually empty");
    }
    if (kind === "activity") {
      if (!older || this.seededOlderCurrentAttempts(root, older, 1).length || !this.control.has(older.sessionId, 1, "input") || !this.control.has(older.sessionId, 1, "done") || this.control.has(root.sessionId, 1, "input")) throw new Error("Native activity genuine older seed accounting refused");
    } else if (this.control.attempts().length) throw new Error("Native preparation manufactured model work");
    return { binding: root, ...(older ? { older } : {}), ...(roles ? { roles } : {}) };
  }
  isNativeToolOwnedSession(root: Binding, id: string): boolean {
    const prepared = this.nativeToolPreparation; if (!prepared || prepared.root.sessionId !== root.sessionId || root.nonce !== this.control.nonce) return false;
    const known = [root, ...(prepared.older ? [prepared.older] : []), ...(prepared.roles ? Object.values(prepared.roles) : [])];
    const registry = nativeToolNewRegistry(this.control);
    if (!known.some(row => row.sessionId === id) && registry?.created?.sessionId !== id) return false;
    const startup = this.control.read(`${sessionKey(id)}.sdk-start.json`); assertSessionDefaultsStartup(startup, this.control.nonce);
    const loaded = this.control.loaded(id);
    if (startup.cwd !== join(this.root, "workspace") || !startup.sessionFile?.startsWith(`${join(this.root, "agent/sessions")}/`) || startup.extensionPath !== this.extensionPath || loaded.extensionPath !== startup.extensionPath || startup.provider !== PROVIDER || startup.model !== MODEL || startup.api !== API) throw new Error("Native actual session/source ownership refused");
    this.owned.add(id); return true;
  }
  nativeToolCurrent(root: Binding): Binding {
    const prepared = this.nativeToolPreparation; if (!prepared || prepared.root.sessionId !== root.sessionId) throw new Error("Native root mismatch");
    if (!nativeToolNeedsNew(prepared.kind)) return root;
    const id = nativeToolNewRegistry(this.control)?.created?.sessionId; if (!id || !this.isNativeToolOwnedSession(root, id)) throw new Error("Actual public New not registered");
    return this.control.binding(id);
  }
  async recordNativeToolNew(root: Binding, payload: unknown): Promise<Binding> {
    const prepared = this.nativeToolPreparation; const value = record(payload); const current = this.nativeToolCurrent(root);
    const startup = nativeToolNewRegistry(this.control)?.created;
    if (!prepared || prepared.joined || !startup || value.ok !== true || value.sessionId !== current.sessionId || value.cwd !== startup.cwd || value.sessionFile !== startup.sessionFile
      || record(value.model).provider !== PROVIDER || record(value.model).id !== MODEL || record(value.stats).conversationMessages !== 0 || value.sessionName !== undefined && value.sessionName !== "") throw new Error("Native New response/startup join refused");
    prepared.joined = current.sessionId; return current;
  }
  /** Approved API-only async boundary; no HTTP reads, callback invocation or pre-oracle full drain. */
  async nativeApiCompletion(binding: Binding): Promise<void> {
    const prepared = this.nativeToolPreparation;
    const id = sessionKey(binding.sessionId);
    if (!prepared || prepared.kind !== "apiShowcase" || prepared.root !== binding || prepared.older || prepared.roles || prepared.joined
      || binding.scenario !== "nativeApiShowcase" || binding.role !== "current" || binding.nonce !== this.control.nonce
      || this.runtimePreset !== "standard" || this.budget.profile !== "standard" || !this.rootMatches() || this.owned.size !== 1
      || !this.owned.has(id) || !this.isNativeToolOwnedSession(binding, id)) throw new Error("Native API completion owner/profile refused");
    const loaded = this.control.loadedSessions(); const actual = this.control.binding(id);
    if (loaded.length !== 1 || loaded[0]?.sessionId !== id || actual.scenario !== binding.scenario || actual.role !== "current" || actual.name !== binding.name) throw new Error("Native API completion actual binding refused");
    // POST202 may precede input admission. Do not require a premature input/result snapshot.
    // The unchanged canonical wait is additionally bounded by the unchanged Vitest 5s body.
    await this.control.waitMarker(id, 2, "native-sdk-ended");
    if (!this.control.has(id, 1, "input") || !this.control.has(id, 2, "done") || this.control.has(id, 2, "error") || this.control.has(id, 2, "aborted")) throw new Error("Native API completion phase refused");
  }
  async nativeToolDrain(root: Binding): Promise<void> {
    const prepared = this.nativeToolPreparation; if (!prepared || prepared.root.sessionId !== root.sessionId || !this.rootMatches()) throw new Error("Native ownership unavailable");
    const { kind } = prepared; const current = this.nativeToolCurrent(root); const scenario = nativeToolScenario(kind); const count = nativeToolPlans[scenario].requests;
    if (nativeToolNeedsNew(kind) && prepared.joined !== current.sessionId) throw new Error("Native public New was not independently joined");
    // The visual read intentionally runs for 15s; let the existing SDK-settlement owner finish first.
    // Each kind still invokes idle once; the same marker waiter keeps its unchanged 15s cap.
    const settled = kind === "visualTool" ? await this.idle(current.sessionId, true) : undefined;
    if (kind !== "activity") await this.control.waitMarker(current.sessionId, count, "done");
    const state = settled ?? await this.idle(current.sessionId, true); await this.preflight(current);
    const queue = record(state.queue); if (!Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length) throw new Error("Native final queues not empty");
    const globalAttempts = this.control.attempts(); const olderSeed = kind === "activity" ? prepared.older : undefined;
    if (kind === "activity" && !olderSeed) throw new Error("Native activity exact older setup role missing");
    // Only the positively identified setup slot is separated; every other GLOBAL attempt remains accounted below.
    const attempts = olderSeed ? this.seededOlderCurrentAttempts(current, olderSeed, 1) : globalAttempts;
    if (olderSeed && attempts.some(attempt => attempt.ownerSessionId !== undefined)) throw new Error("Native activity current callbacks acquired foreign summary routing");
    const aborted = this.control.has(current.sessionId, 1, "native-sdk-aborted");
    const all = rows((await this.messages(current.sessionId)).messages); all.filter(row => row.role === "system").forEach(row => assertImageArtifactSystem(row.raw)); const turns = all.filter(row => row.role !== "system");
    if (aborted) {
      if (kind !== "activity" || attempts.length < 1 || attempts.length > count || attempts.some((row, index) => row.sessionId !== current.sessionId || row.admitted !== index + 1 || !["done", "aborted"].includes(row.outcome))
        || turns.filter(row => row.role === "user").length !== 1 || turns[0]?.role !== "user" || turns[0]?.text !== nativeToolInput(kind) || !this.control.has(current.sessionId, 1, "sdk-tool-start") || !this.control.has(current.sessionId, 1, "read-admitted")) throw new Error("Native cancellation receipts refused");
      const first = record(turns[1]?.raw);
      if (first.role !== "assistant" || first.provider !== PROVIDER || first.model !== MODEL || first.api !== API || JSON.stringify(first.content) !== JSON.stringify(nativeToolContent(kind, 1, current.sessionId))) throw new Error("Native canceled source assistant refused");
      if (turns.length < 2 || turns.length > 4 || turns.slice(2).some(row => row.role !== "toolResult" && !(row.role === "assistant" && record(row.raw).stopReason === "aborted"))) throw new Error("Native canceled history suffix refused");
      const call = nativeToolCalls(kind, 1, current.sessionId)[0]!;
      const toolRows = turns.filter(row => row.role === "toolResult"); if (toolRows.length > 1) throw new Error("Duplicate native canceled tool result");
      for (const row of toolRows) {
        const raw = record(row.raw); const receipt = nativeToolEnd(this.control, current.sessionId, call.ordinal); const observed = record(receipt.result);
        if (row.toolCallId !== call.id || raw.toolName !== call.name || raw.toolCallId !== call.id || record(row.toolArgs).path !== nativeToolPath(kind) || !this.control.has(current.sessionId, call.ordinal, "sdk-tool-end") || JSON.stringify(raw.content) !== JSON.stringify(observed.content) || JSON.stringify(raw.details) !== JSON.stringify(observed.details)
          || raw.isError !== false && !(raw.isError === true && this.control.has(current.sessionId, call.ordinal, "aborted"))) throw new Error("Native canceled persisted tool/end linkage refused");
        if (raw.isError === false) assertNativeToolResult(kind, call, receipt.result);
      }
      for (const row of turns.slice(2).filter(row => row.role === "assistant")) { const raw = record(row.raw); if (raw.provider !== PROVIDER || raw.model !== MODEL || raw.api !== API || !Array.isArray(raw.content) || raw.content.length) throw new Error("Native canceled SDK assistant source refused"); }
    } else {
      if (attempts.length !== count || attempts.some((row, index) => row.sessionId !== current.sessionId || row.admitted !== index + 1 || row.outcome !== "done") || !this.control.has(current.sessionId, count, "native-sdk-ended")) throw new Error("Native actual callback/end cardinality refused");
      for (let request = 1; request <= count; request++) if (!this.control.has(current.sessionId, request, "context") || !this.control.has(current.sessionId, request, "done")) throw new Error("Native actual model context/completion missing");
      if (!this.control.has(current.sessionId, 1, "input") || kind === "visualTool" && !this.control.has(current.sessionId, 2, "input") || kind !== "visualTool" && this.control.has(current.sessionId, 2, "input")) throw new Error("Native exact input cardinality refused");
      assertNativeToolContext(turns.slice(0, -1).map(row => row.raw) as TranscriptContext["messages"], kind, count, current.sessionId, { provider: PROVIDER, model: MODEL, api: API });
      const final = record(turns.at(-1)?.raw);
      if (final.role !== "assistant" || final.stopReason !== "stop" || final.provider !== PROVIDER || final.model !== MODEL || final.api !== API || JSON.stringify(final.content) !== JSON.stringify(nativeToolContent(kind, count, current.sessionId))) throw new Error("Native actual final assistant refused");
      for (let request = 1; request <= count; request++) for (const call of nativeToolCalls(kind, request, current.sessionId)) {
        if (!["sdk-tool-start", "read-admitted", "read-boundary", "sdk-tool-end"].every(marker => this.control.has(current.sessionId, call.ordinal, marker as "sdk-tool-start" | "read-admitted" | "read-boundary" | "sdk-tool-end"))) throw new Error("Native actual tool phases missing");
        const receipt = nativeToolEnd(this.control, current.sessionId, call.ordinal); const result = turns.find(row => row.role === "toolResult" && row.toolCallId === call.id);
        if (JSON.stringify(receipt.call) !== JSON.stringify(call) || !result || record(result.toolArgs).path !== nativeToolPath(kind)) throw new Error("Native tool source/argument receipt mismatch");
        assertNativeToolResult(kind, call, receipt.result); const raw = record(result.raw); const observed = record(receipt.result);
        if (raw.isError !== false || raw.toolName !== call.name || JSON.stringify(raw.content) !== JSON.stringify(observed.content) || JSON.stringify(raw.details) !== JSON.stringify(observed.details)) throw new Error("Native persisted result differs from SDK tool-end");
      }
    }
    const tree = await this.get(`/api/session/tree?sessionId=${current.sessionId}`); const nodes = rows(tree.nodes); const entries = turns.map(row => row.entryId);
    if (tree.sessionId !== current.sessionId || tree.leafId !== entries.at(-1) || entries.some(id => typeof id !== "string") || new Set(entries).size !== entries.length) throw new Error("Native actual tree identity refused");
    for (let index = 0; index < turns.length; index++) {
      const row = turns[index]!; const node = nodes.find(node => node.id === row.entryId);
      const projectedRole = entryRole({ type: "message", message: row.raw });
      if (!node || node.parentId !== row.parentEntryId || node.role !== projectedRole || node.isOnActivePath !== true) throw new Error([
        fixtureMismatch("Native actual tree node present", true, !!node),
        fixtureMismatch("Native actual tree parent", true, node?.parentId === row.parentEntryId),
        fixtureMismatch("Native canonical tree role", true, node?.role === projectedRole),
        fixtureMismatch("Native actual active path", true, node?.isOnActivePath === true),
      ].join("; "));
      if (!index) continue; let parent = node.parentId; const seen = new Set<unknown>();
      while (parent !== turns[index - 1]!.entryId) { if (typeof parent !== "string" || seen.has(parent) || seen.size >= all.length) throw new Error("Native actual ancestry refused"); seen.add(parent); const meta = all.find(row => row.entryId === parent && row.role === "system"); const ancestor = nodes.find(node => node.id === parent); if (!meta || !ancestor || meta.parentEntryId !== ancestor.parentId) throw new Error("Native unexpected ancestry"); parent = ancestor.parentId; }
    }
    inspectNativeToolFile(join(this.root, "workspace"), this.roleRoot.uid, kind, aborted ? "either" : ["hero", "apiShowcase", "edit", "flat", "treeEdit", "diffReview"].includes(kind) ? "after" : "before", prepared.ownership);
    if (prepared.artifacts) inspectImageArtifacts(join(this.root, "workspace"), this.roleRoot.uid, prepared.artifacts, "visual");
    if (olderSeed) {
      if (!this.isNativeToolOwnedSession(root, olderSeed.sessionId)) throw new Error("Native seeded older membership refused");
      await this.verifySeededOlder(current, olderSeed);
    }
    const empty = [ ...(current.sessionId !== root.sessionId ? [root] : []), ...(prepared.older && !olderSeed ? [prepared.older] : []), ...(prepared.roles ? Object.values(prepared.roles) : []) ];
    for (const binding of empty) {
      const emptyRows = rows((await this.messages(binding.sessionId)).messages); emptyRows.filter(row => row.role === "system").forEach(row => assertImageArtifactSystem(row.raw));
      if (!this.isNativeToolOwnedSession(root, binding.sessionId) || this.control.has(binding.sessionId, 1, "input") || emptyRows.some(row => row.role !== "system") || attempts.some(row => row.sessionId === binding.sessionId)) throw new Error("Native empty role gained work/history");
      const sourceState = await this.state(binding.sessionId); const startup = this.control.read(`${binding.sessionId}.sdk-start.json`); assertSessionDefaultsStartup(startup, this.control.nonce);
      if (sourceState.sessionId !== binding.sessionId || sourceState.sessionFile !== startup.sessionFile || sourceState.cwd !== join(this.root, "workspace") || record(sourceState.model).provider !== PROVIDER || record(sourceState.model).id !== MODEL) throw new Error("Native empty role actual source mismatch");
    }
  }
  private async prepareSeededOlder(current: Binding): Promise<Binding> {
    const older = await this.create("routingOlder", "older");
    if (older.sessionId === current.sessionId) throw new Error("Runtime roles must be distinct actual allocations");
    await this.seedHistory(older); return older;
  }
  private seededOlderCurrentAttempts(current: Binding, older: Binding, position: 1 | 3): ReturnType<ScriptedControl["attempts"]> {
    const all = this.control.attempts(); const setup = all[position - 1]; const canonical = this.control.binding(older.sessionId);
    if (current.nonce !== this.control.nonce || older.nonce !== this.control.nonce || older.sessionId === current.sessionId || older.scenario !== "routingOlder" || older.role !== "older" || canonical.scenario !== older.scenario || canonical.role !== older.role || canonical.name !== older.name
      || !setup || setup.attempt !== position || setup.sessionId !== older.sessionId || setup.ownerSessionId !== undefined || setup.admitted !== 1 || setup.outcome !== "done") throw new Error("Exact genuine older setup callback slot refused");
    // Keep EVERY other attempt, including foreign/unattributed/unfinished rows, for the caller's exact owner/routing checks.
    return [...all.slice(0, position - 1), ...all.slice(position)];
  }
  private async verifySeededOlder(current: Binding, olderSeed: Binding): Promise<void> {
      await this.preflight(olderSeed);
      const olderState = await this.idle(olderSeed.sessionId, true); const olderQueue = record(olderState.queue);
      const startup = this.control.read(`${olderSeed.sessionId}.sdk-start.json`); assertSessionDefaultsStartup(startup, this.control.nonce);
      const currentStartup = this.control.read(`${current.sessionId}.sdk-start.json`); assertSessionDefaultsStartup(currentStartup, this.control.nonce);
      const canonical = this.control.binding(olderSeed.sessionId); const loaded = this.control.loadedSessions();
      const loadedOlder = this.control.loaded(olderSeed.sessionId);
      if (!this.rootMatches() || current.nonce !== this.control.nonce || olderSeed.nonce !== this.control.nonce || olderSeed.sessionId === current.sessionId || canonical.scenario !== "routingOlder" || canonical.role !== "older" || canonical.name !== olderSeed.name
        || startup.cwd !== join(this.root, "workspace") || !startup.sessionFile?.startsWith(`${join(this.root, "agent/sessions")}/`) || startup.provider !== PROVIDER || startup.model !== MODEL || startup.api !== API || startup.extensionPath !== this.extensionPath || loadedOlder.extensionPath !== startup.extensionPath
        || loaded.length !== 2 || loaded.some(row => row.sessionId !== current.sessionId && row.sessionId !== olderSeed.sessionId)
        || startup.sessionId !== olderSeed.sessionId || startup.reason !== "new" || startup.previousSessionFile !== currentStartup.sessionFile || startup.sessionFile === currentStartup.sessionFile
        || olderState.sessionId !== olderSeed.sessionId || olderState.sessionName !== olderSeed.name || olderState.cwd !== startup.cwd || olderState.sessionFile !== startup.sessionFile
        || record(olderState.model).provider !== PROVIDER || record(olderState.model).id !== MODEL || !startup.sessionFile
        || !Array.isArray(olderQueue.steering) || olderQueue.steering.length || !Array.isArray(olderQueue.followUp) || olderQueue.followUp.length
        || !this.control.has(olderSeed.sessionId, 1, "input") || !this.control.has(olderSeed.sessionId, 1, "done") || this.control.has(olderSeed.sessionId, 1, "sdk-tool-start")) throw new Error("Seeded older SDK source/role/settlement refused");
      const olderAll = rows((await this.messages(olderSeed.sessionId)).messages); olderAll.filter(row => row.role === "system").forEach(row => assertImageArtifactSystem(row.raw));
      const olderTurns = olderAll.filter(row => row.role !== "system"); const user = record(olderTurns[0]?.raw); const assistant = record(olderTurns[1]?.raw);
      const input = inputForRequest("routingOlder", 1); const final = plans.routingOlder.final;
      if (olderTurns.length !== 2 || olderTurns[0]?.role !== "user" || olderTurns[0]?.text !== input || user.role !== "user"
        || (typeof user.content === "string" ? user.content !== input : JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: input }]))
        || olderTurns[1]?.role !== "assistant" || olderTurns[1]?.text !== final || assistant.role !== "assistant" || assistant.stopReason !== "stop"
        || assistant.provider !== PROVIDER || assistant.model !== MODEL || assistant.api !== API || JSON.stringify(assistant.content) !== JSON.stringify([{ type: "text", text: final }])
        || typeof user.timestamp !== "number" || !Number.isFinite(user.timestamp) || user.timestamp <= 0 || typeof assistant.timestamp !== "number" || !Number.isFinite(assistant.timestamp) || assistant.timestamp <= 0) throw new Error("Seeded older genuine user/assistant history refused");
      const olderTree = await this.get(`/api/session/tree?sessionId=${olderSeed.sessionId}`); const olderNodes = rows(olderTree.nodes);
      const olderIds = olderTurns.map(row => row.entryId);
      if (olderTree.sessionId !== olderSeed.sessionId || olderTree.leafId !== olderIds[1] || olderIds.some(id => typeof id !== "string") || new Set(olderIds).size !== 2) throw new Error("Seeded older tree identity refused");
      for (let index = 0; index < olderTurns.length; index++) {
        const row = olderTurns[index]!; const node = olderNodes.find(node => node.id === row.entryId);
        if (!node || node.parentId !== row.parentEntryId || node.role !== entryRole({ type: "message", message: row.raw }) || node.isOnActivePath !== true) throw new Error("Seeded older entry/active path refused");
        if (!index) continue; let parent = node.parentId; const seen = new Set<unknown>();
        while (parent !== olderIds[index - 1]) {
          if (typeof parent !== "string" || seen.has(parent) || seen.size >= olderAll.length) throw new Error("Seeded older ancestry refused");
          seen.add(parent); const meta = olderAll.find(row => row.entryId === parent && row.role === "system"); const ancestor = olderNodes.find(node => node.id === parent);
          if (!meta || !ancestor || meta.parentEntryId !== ancestor.parentId) throw new Error("Seeded older unexpected ancestry"); parent = ancestor.parentId;
        }
      }
      // Observe the naturally written SDK path after the original final oracle. This is not force-flush/fsync evidence.
      const sessionFile = startup.sessionFile; const before = lstatSync(sessionFile, { bigint: true });
      if (!this.rootMatches() || realpathSync(sessionFile) !== sessionFile || !before.isFile() || before.isSymbolicLink() || before.uid !== BigInt(this.roleRoot.uid) || before.dev !== BigInt(this.roleRoot.dev) || before.nlink !== 1n || before.size <= 0n
        || ![0o600n, 0o644n].includes(before.mode & 0o7777n)) throw new Error("Seeded older physical SDK file refused");
      const fd = openSync(sessionFile, constants.O_RDONLY | constants.O_NOFOLLOW); let primary: unknown;
      try {
        const opened = fstatSync(fd, { bigint: true }); const named = lstatSync(sessionFile, { bigint: true });
        if (!sameFile(before, opened) || !sameFile(opened, named) || opened.nlink !== 1n || named.nlink !== 1n || realpathSync(sessionFile) !== sessionFile) throw new Error("Seeded older SDK file FD changed");
      } catch (cause) { primary = cause; throw cause; }
      finally { try { closeSync(fd); } catch (cause) { if (primary) throw new AggregateError([primary, cause], "Seeded older file observation/close failed", { cause: primary }); throw cause; } }
  }
  prepareCompactTool(): Promise<Binding> {
    if (this.runtimePreset !== "standard") throw new Error("Compact tool requires the standard SDK runtime preset");
    return this.prepareNextFourSession("compactTool", true);
  }
  async prepareScreenshots(): Promise<Binding> {
    // Preserve the original native unscoped /api/messages dump: it addresses the initial SDK session.
    return this.prepareNextFourSession("interleavingRead", true);
  }
  async prepareNextFour(scenario: NextFourScenario): Promise<Binding> {
    return this.prepareNextFourSession(scenario, false);
  }
  private async prepareNextFourSession(scenario: NextFourScenario, initial: boolean): Promise<Binding> {
    if (!isNextFourScenario(scenario) || this.nextFourFile || !this.rootMatches()) throw new Error("Next-four preparation refused");
    const binding = initial ? await this.prepareInitial(scenario, scenario === "compactTool" ? "current" : undefined) : await this.create(scenario); // Empty actual SDK session: no seeded prompt/history.
    const read = nextFourRead(scenario);
    if (read) this.nextFourFile = this.prepareOwnedReadFile(read);
    await this.preflight(binding); // Public commands/resources closed BEFORE browser navigation/Send.
    if (rows((await this.messages(binding.sessionId)).messages).length !== 0 || this.control.attempts().length !== 0) throw new Error("Next-four session was not empty");
    return binding;
  }
  private prepareOwnedReadFile(read: { path: string; contents: string }): { readonly dev: number; readonly ino: number; readonly uid: number } {
    if (!this.rootMatches()) throw new Error("Owned read root refused");
    const workspace = join(this.root, "workspace"); const src = join(workspace, "src");
    mkdirSync(src, { mode: 0o700 });
    const parent = lstatSync(workspace); const directory = lstatSync(src);
    if (!directory.isDirectory() || directory.isSymbolicLink() || realpathSync(src) !== src || directory.uid !== parent.uid
      || directory.dev !== parent.dev || (directory.mode & 0o777) !== 0o700) throw new Error("Owned read directory refused");
    if (read === compactToolRead) mkdirSync(join(src, "some"), { mode: 0o700 });
    privateFile(join(workspace, read.path), read.contents);
    if (read === compactToolRead) this.compactToolIdentity = inspectCompactToolFile(workspace, this.roleRoot.uid);
    const file = lstatSync(join(workspace, read.path)); const identity = Object.freeze({ dev: file.dev, ino: file.ino, uid: file.uid });
    this.verifyOwnedReadFile(read, identity); return identity;
  }
  async nextFourDrain(binding: Binding): Promise<void> {
    if (!isNextFourScenario(binding.scenario)) throw new Error("Not a next-four binding");
    const scenario = binding.scenario; const count = nextFourPlans[scenario].requests;
    await this.control.waitMarker(binding.sessionId, count, "done"); await this.preflight(binding);
    const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Next-four unexpectedly queued");
    const attempts = this.control.attempts();
    if (attempts.length !== count || attempts.some((item, index) => item.sessionId !== binding.sessionId || item.admitted !== index + 1 || item.outcome !== "done")) throw new Error("Unexpected next-four callback accounting");
    if (!this.control.has(binding.sessionId, 1, "input") || this.control.has(binding.sessionId, 2, "input")) throw new Error("Next-four input/continuation admission mismatch");
    for (let request = 1; request <= count; request++) {
      if (!this.control.has(binding.sessionId, request, "context") || !this.control.has(binding.sessionId, request, "done")) throw new Error("Missing next-four actual context/completion");
    }
    const all = rows((await this.messages(binding.sessionId)).messages);
    const messages = all.filter(item => item.role !== "system");
    const read = nextFourRead(scenario);
    if (messages.map(item => item.role).join(",") !== (read ? "user,assistant,toolResult,assistant" : "user,assistant")
      || messages[0]?.text !== nextFourPlans[scenario].wireInput) throw new Error("Unexpected next-four stored history");
    const entries = messages.map(item => item.entryId);
    if (entries.some(id => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) || new Set(entries).size !== messages.length) throw new Error("Missing next-four public history entry identity");
    const rawUser = record(messages[0]?.raw);
    if (JSON.stringify(rawUser.content) !== JSON.stringify([{ type: "text", text: nextFourPlans[scenario].wireInput }])) throw new Error("Next-four stored user source mismatch");
    for (let request = 1; request <= count; request++) {
      const assistant = messages[read && request === 2 ? 3 : 1]; const raw = record(assistant?.raw);
      const expectedContent: unknown[] = [{ type: "text", text: nextFourText(scenario, request) }];
      if (read && request === 1) expectedContent.push({ type: "toolCall", id: nextFourToolCallId(binding.sessionId), name: "read", arguments: { path: read.path } });
      if (raw.role !== "assistant" || raw.provider !== PROVIDER || raw.model !== MODEL || raw.api !== API
        || raw.stopReason !== (read && request === 1 ? "toolUse" : "stop") || JSON.stringify(raw.content) !== JSON.stringify(expectedContent)) throw new Error("Actual next-four assistant/context mismatch");
    }
    if (read) {
      this.verifyOwnedReadFile(read, this.nextFourFile);
      for (const marker of ["read-admitted", "read-boundary", "sdk-tool-start", "sdk-tool-end"] as const) {
        if (!this.control.has(binding.sessionId, 1, marker)) throw new Error("Missing next-four builtin read lifecycle");
      }
      const result = record(messages[2]?.raw);
      if (result.toolName !== "read" || result.toolCallId !== nextFourToolCallId(binding.sessionId) || result.isError !== false
        || JSON.stringify(result.content) !== JSON.stringify([{ type: "text", text: read.contents }])) throw new Error("Stored next-four native result mismatch");
    }
    if (scenario === "compactTool") {
      if (binding.role !== "current" || binding.name !== "Current mock session" || this.control.loadedSessions().length !== 1 || record(messages[2]?.toolArgs).path !== compactToolRead.path) throw new Error("Compact sole current/source argument join refused");
      all.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
      const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
      if (tree.sessionId !== binding.sessionId || tree.leafId !== entries.at(-1)) throw new Error("Compact actual SDK tree leaf refused");
      for (let index = 0; index < messages.length; index++) {
        const row = messages[index]!; const node = nodes.find(item => item.id === row.entryId);
        if (!node || node.parentId !== row.parentEntryId || node.role !== row.role || node.isOnActivePath !== true) throw new Error("Compact actual SDK tree/message identity refused");
        if (index === 0) continue;
        let parent = node.parentId; const seen = new Set<unknown>();
        while (parent !== messages[index - 1]!.entryId) {
          if (typeof parent !== "string" || seen.has(parent) || seen.size >= all.length) throw new Error("Compact actual SDK ancestry refused"); seen.add(parent);
          const system = all.find(item => item.entryId === parent && item.role === "system"); const ancestor = nodes.find(item => item.id === parent);
          if (!system || !ancestor || ancestor.parentId !== system.parentEntryId) throw new Error("Compact non-system intervening entry refused"); parent = ancestor.parentId;
        }
      }
    }
  }
  private markdownFile?: { readonly dev: number; readonly ino: number; readonly uid: number };
  private benchmarkState?: { readonly sessionId: string; readonly metadataLeaf: string; completed: number; readonly retained: Set<string> };
  async prepareMarkdownBenchmark(): Promise<Binding> {
    if (this.benchmarkState || this.markdownFile) throw new Error("One benchmark session owner only");
    const binding = await this.prepareInitial("markdownBenchmark");
    this.markdownFile = this.prepareOwnedReadFile(markdownRead); this.verifyMarkdownFile();
    const initial = rows((await this.messages(binding.sessionId)).messages);
    initial.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    if (initial.some(item => item.role !== "system") || this.control.attempts().length) throw new Error("Benchmark must have no warmup conversation/callback");
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    const leaf = nodes.find(item => item.id === tree.leafId);
    if (tree.sessionId !== binding.sessionId || !leaf || typeof leaf.id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(leaf.id)
      || !["model_change", "thinking_level_change", "session_info"].includes(String(leaf.type)) || !leaf.isCurrentLeaf
      || nodes.some(item => item.type === "message" && item.role !== "system" || item.type === "compaction" || item.type === "branch_summary" || item.type === "custom_message")) throw new Error("Expected real pre-conversation metadata leaf");
    this.benchmarkState = { sessionId: binding.sessionId, metadataLeaf: leaf.id, completed: 0, retained: new Set(nodes.map(item => String(item.id))) };
    return binding;
  }
  async markdownBenchmarkReset(binding: Binding, trial: number): Promise<void> {
    const state = this.requireBenchmark(binding); benchmarkTrial(trial * 2 + 1);
    if (state.completed !== trial || this.control.attempts().length !== trial * 2) throw new Error("Benchmark reset trial accounting refused");
    // The public route maps an omitted summarize field to Boolean(undefined) === false.
    // Keep the canonical request helper's string-only body contract unchanged.
    await this.request("/api/session/tree/navigate", { sessionId: binding.sessionId, targetId: state.metadataLeaf });
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    if (tree.sessionId !== binding.sessionId || tree.leafId !== state.metadataLeaf || [...state.retained].some(id => !nodes.some(item => item.id === id))) throw new Error("Real benchmark branch reset lost metadata/prior branches");
    const active = rows((await this.messages(binding.sessionId)).messages);
    active.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    if (nodes.some(item => item.isOnActivePath && (item.type === "message" && item.role !== "system" || ["compaction", "branch_summary", "custom_message"].includes(String(item.type))))
      || active.some(item => item.role !== "system")) throw new Error("Benchmark active conversation not empty after real navigation");
    const current = await this.state(binding.sessionId); const queue = record(current.queue);
    if (current.isStreaming !== false || current.isRetrying !== false || current.isCompacting !== false || !Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Benchmark reset runtime/queue not idle");
  }
  private requireBenchmark(binding: Binding) {
    const state = this.benchmarkState; const canonical = this.control.binding(binding.sessionId); const loaded = this.control.loaded(binding.sessionId);
    if (!state || state.sessionId !== binding.sessionId || binding.scenario !== "markdownBenchmark" || canonical.scenario !== binding.scenario || canonical.nonce !== binding.nonce || canonical.name !== binding.name
      || loaded.provider !== PROVIDER || loaded.model !== MODEL || loaded.api !== API || loaded.extensionPath !== this.extensionPath) throw new Error("Benchmark actual source/model/nonce owner mismatch");
    this.verifyMarkdownFile(); return state;
  }
  async markdownBenchmarkTrialProof(binding: Binding, trial: number): Promise<void> {
    const state = this.requireBenchmark(binding); const plan = benchmarkTrial(trial * 2 + 1); const last = plan.first + 1;
    if (state.completed !== trial) throw new Error("Benchmark proof order refused");
    await this.control.waitMarker(binding.sessionId, last, "done"); const runtime = await this.idle(binding.sessionId, true); const queue = record(runtime.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Benchmark natural queues not empty");
    const attempts = this.control.attempts();
    if (attempts.length !== last || attempts.some((item, index) => item.sessionId !== binding.sessionId || item.admitted !== index + 1 || item.outcome !== "done")) throw new Error("Benchmark must have two natural successful callbacks per UI user");
    for (const request of [plan.first, last]) {
      for (const marker of ["context", "done"] as const) if (!this.control.has(binding.sessionId, request, marker)) throw new Error("Benchmark genuine context/completion receipt missing");
      for (const marker of ["error", "aborted", "held"] as const) if (this.control.has(binding.sessionId, request, marker)) throw new Error("Benchmark transport held/failed");
    }
    if (!this.control.has(binding.sessionId, plan.first, "input") || this.control.has(binding.sessionId, last, "input")) throw new Error("Benchmark must have exactly one actual admitted UI input per trial");
    for (const marker of ["sdk-tool-start", "read-admitted", "read-boundary", "sdk-tool-end"] as const) if (!this.control.has(binding.sessionId, plan.first, marker)) throw new Error("Benchmark real builtin read lifecycle missing");
    const all = rows((await this.messages(binding.sessionId)).messages); all.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    const messages = all.filter(item => item.role !== "system"); const raw = messages.map(item => record(item.raw));
    if (messages.map(item => item.role).join(",") !== "user,assistant,toolResult,assistant" || JSON.stringify(raw[0]?.content) !== JSON.stringify([{ type: "text", text: plan.input }])) throw new Error("Benchmark actual current branch conversation refused");
    const call = { type: "toolCall", id: markdownToolCallId(binding.sessionId), name: "read", arguments: { path: markdownRead.path } };
    for (const [index, request] of [[1, plan.first], [3, last]] as const) {
      const item = raw[index]; const content = [{ type: "text", text: markdownResponse("markdownBenchmark", request) }, ...(index === 1 ? [call] : [])];
      if (item?.provider !== PROVIDER || item.model !== MODEL || item.api !== API || item.stopReason !== (index === 1 ? "toolUse" : "stop") || JSON.stringify(item.content) !== JSON.stringify(content)) throw new Error("Benchmark real assistant source/content mismatch");
    }
    if (raw[2]?.toolName !== "read" || raw[2].toolCallId !== call.id || raw[2].isError !== false || JSON.stringify(raw[2].content) !== JSON.stringify([{ type: "text", text: markdownRead.contents }])) throw new Error("Benchmark real builtin read result mismatch");
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes); const ids = messages.map(item => item.entryId);
    if (tree.sessionId !== binding.sessionId || new Set(ids).size !== 4 || ids.some(id => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) || tree.leafId !== ids[3]
      || [...state.retained].some(id => !nodes.some(item => item.id === id))) throw new Error("Benchmark actual entry/retained-branch identities refused");
    for (let index = 0; index < ids.length; index++) {
      const node = nodes.find(item => item.id === ids[index]);
      if (!node || !node.isOnActivePath || index > 0 && node.parentId !== ids[index - 1]) throw new Error("Benchmark actual source tree chain refused");
    }
    let parent = nodes.find(item => item.id === ids[0])?.parentId; const seen = new Set<string>();
    while (parent !== state.metadataLeaf) {
      if (typeof parent !== "string" || seen.has(parent)) throw new Error("Benchmark source metadata ancestry missing"); seen.add(parent);
      const node = nodes.find(item => item.id === parent);
      if (!node || node.type === "message" && node.role !== "system" || ["compaction", "branch_summary", "custom_message"].includes(String(node.type))) throw new Error("Benchmark unrequested ancestor conversation"); parent = node.parentId;
    }
    for (const node of nodes) state.retained.add(String(node.id)); state.completed++;
  }
  async markdownBenchmarkFinalProof(binding: Binding, trials: number): Promise<void> {
    const state = this.requireBenchmark(binding);
    if (state.completed !== trials || this.control.attempts().length !== trials * 2) throw new Error("Benchmark final exact trial/callback count refused");
    await this.preflight(binding); await this.verifyMinimalWorkers(binding);
  }
  async prepareMarkdown(scenario: MarkdownScenario): Promise<Binding> {
    if (!isMarkdownScenario(scenario) || scenario === "markdownBenchmark" || this.markdownFile || !this.rootMatches()) throw new Error("Owned seeded Markdown preparation refused");
    const binding = await this.create(scenario);
    const workspace = join(this.root, "workspace"); const src = join(workspace, "src");
    mkdirSync(src, { mode: 0o700 }); // Exclusive fixed child; never adopt an existing directory.
    const parent = lstatSync(workspace); const directory = lstatSync(src);
    if (!this.rootMatches() || !directory.isDirectory() || directory.isSymbolicLink() || realpathSync(src) !== src
      || directory.uid !== parent.uid || directory.dev !== parent.dev || (directory.mode & 0o777) !== 0o700) throw new Error("Owned Markdown directory refused");
    // Explicit old /benchmark/reference.md -> owned src/demo.ts mapping. Exact old result bytes, NO newline.
    privateFile(join(workspace, markdownRead.path), markdownRead.contents);
    const file = lstatSync(join(workspace, markdownRead.path));
    this.markdownFile = Object.freeze({ dev: file.dev, ino: file.ino, uid: file.uid });
    this.verifyMarkdownFile();
    await this.seedHistory(binding);
    return binding;
  }
  private verifyMarkdownFile(): void { this.verifyOwnedReadFile(markdownRead, this.markdownFile); }
  private verifyOwnedReadFile(read: { path: string; contents: string }, expected: { readonly dev: number; readonly ino: number; readonly uid: number } | undefined): void {
    const workspace = join(this.root, "workspace"); const src = join(workspace, "src");
    if (!expected || !this.rootMatches()) throw new Error("Owned Markdown file unavailable");
    if (read === compactToolRead) {
      if (!this.compactToolIdentity) throw new Error("Compact directory ownership unavailable");
      inspectCompactToolFile(workspace, this.roleRoot.uid, this.compactToolIdentity);
    }
    const directory = lstatSync(src);
    if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== expected.uid || directory.dev !== expected.dev
      || (directory.mode & 0o777) !== 0o700 || realpathSync(src) !== src) throw new Error("Owned Markdown directory changed");
    const file = join(workspace, read.path); const before = lstatSync(file);
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || before.isSymbolicLink() || opened.dev !== expected.dev || opened.ino !== expected.ino || opened.uid !== expected.uid
        || before.dev !== opened.dev || before.ino !== opened.ino || opened.nlink !== 1 || (opened.mode & 0o777) !== 0o600
        || opened.size !== Buffer.byteLength(read.contents)) throw new Error("Owned Markdown file changed");
      const bytes = Buffer.alloc(opened.size); let offset = 0;
      while (offset < bytes.length) { const count = readSync(fd, bytes, offset, bytes.length - offset, offset); if (!count) throw new Error("Truncated Markdown file"); offset += count; }
      const after = fstatSync(fd);
      if (bytes.toString("utf8") !== read.contents || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) throw new Error("Owned Markdown bytes changed");
    } finally { closeSync(fd); }
  }
  async markdownDrain(binding: Binding): Promise<void> {
    if (!isMarkdownScenario(binding.scenario) || binding.scenario === "markdownBenchmark") throw new Error("Not a finite seeded rich Markdown plan");
    await this.control.waitMarker(binding.sessionId, 3, "done"); await this.preflight(binding);
    const state = await this.idle(binding.sessionId, true); this.verifyMarkdownFile();
    const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Markdown unexpectedly queued");
    const attempts = this.control.attempts();
    if (attempts.length !== 3 || attempts.some((item, index) => item.sessionId !== binding.sessionId || item.admitted !== index + 1 || item.outcome !== "done")) throw new Error("Unexpected Markdown callback accounting");
    for (const request of [1, 2, 3]) {
      if (!this.control.has(binding.sessionId, request, "done") || (request > 1 && !this.control.has(binding.sessionId, request, "context"))) throw new Error("Missing Markdown context/completion");
    }
    if (!this.control.has(binding.sessionId, 1, "input") || !this.control.has(binding.sessionId, 2, "input") || this.control.has(binding.sessionId, 3, "input")
      || !this.control.has(binding.sessionId, 2, "sdk-tool-start") || !this.control.has(binding.sessionId, 2, "sdk-tool-end")
      || !this.control.has(binding.sessionId, 2, "read-admitted") || !this.control.has(binding.sessionId, 2, "read-boundary")) throw new Error("Missing actual native read path");
    const messages = rows((await this.messages(binding.sessionId)).messages).filter(item => item.role !== "system");
    if (messages.length !== 6 || messages.map(item => item.role).join(",") !== "user,assistant,user,assistant,toolResult,assistant"
      || messages[0]?.text !== streamFollowSeed.input || messages[1]?.text !== streamFollowSeed.final
      || messages[2]?.text !== inputForRequest(binding.scenario, 2)) throw new Error("Unexpected stored Markdown history");
    const id = markdownToolCallId(binding.sessionId);
    const expectedContent = [
      [{ type: "text", text: streamFollowSeed.final }],
      [{ type: "text", text: streamingMarkdownFixtureBlocks[0] }, { type: "toolCall", id, name: "read", arguments: { path: markdownRead.path } }],
      [{ type: "text", text: streamingMarkdownFixtureBlocks[1] }],
    ];
    for (const [index, position] of [1, 3, 5].entries()) {
      const raw = record(messages[position]?.raw);
      if (raw.provider !== PROVIDER || raw.model !== MODEL || raw.api !== API || raw.stopReason !== (index === 1 ? "toolUse" : "stop")
        || JSON.stringify(raw.content) !== JSON.stringify(expectedContent[index])) throw new Error("Stored genuine Markdown assistant mismatch");
    }
    const result = record(messages[4]?.raw);
    if (result.toolCallId !== id || result.toolName !== "read" || result.isError !== false
      || JSON.stringify(result.content) !== JSON.stringify([{ type: "text", text: markdownRead.contents }])) throw new Error("Stored genuine read result mismatch");
  }
  async verifyMinimalWorkers(binding: Binding): Promise<void> {
    const status = await this.get(`/api/sessions/${sessionKey(binding.sessionId)}/status`);
    if (status.sessionId !== binding.sessionId || !Array.isArray(status.trackedWorkers) || status.trackedWorkers.length !== 0 || status.pendingWakeups !== 0
      || status.state !== "idle" || status.settled !== true) throw new Error("Minimal actual empty dependency/worker status refused");
  }
  async prepareMinimalScroll(): Promise<Binding> {
    if (this.nextFourFile || !this.rootMatches()) throw new Error("Minimal owned read preparation refused");
    const binding = await this.create("minimalScrollAutomatic");
    this.nextFourFile = this.prepareOwnedReadFile(nextFourRead("interleavingRead")!);
    if (rows((await this.messages(binding.sessionId)).messages).some(item => item.role !== "system") || this.control.attempts().length) throw new Error("Minimal pre-seed history not empty");
    await this.seedHistory(binding); await this.verifyMinimalWorkers(binding); return binding;
  }
  private apiEventApprovedPrompted = false;
  async prepareApiEventApproved(): Promise<Binding> {
    const binding = await this.create("apiEventApproved");
    await this.preflight(binding); await this.verifyMinimalWorkers(binding);
    if (rows((await this.messages(binding.sessionId)).messages).some(item => item.role !== "system") || this.control.attempts().length) throw new Error("API event initial history not empty");
    return binding;
  }
  async apiEventApprovedFetch(binding: Binding, init: RequestInit): Promise<Response> {
    const canonical = this.control.binding(binding.sessionId);
    if (this.closePromise || this.exitObserved || this.closeObserved || !this.rootMatches() || this.apiEventApprovedPrompted
      || canonical.scenario !== "apiEventApproved" || binding.scenario !== canonical.scenario || binding.nonce !== canonical.nonce || binding.name !== canonical.name
      || Object.keys(init).some(key => !["method", "headers", "body", "signal"].includes(key)) || init.method !== "POST"
      || init.body !== JSON.stringify({ sessionId: binding.sessionId, message: "thinking card", mode: "steer", attachments: [] })) throw new Error("Exact owned API event prompt required");
    init.signal?.throwIfAborted(); this.apiEventApprovedPrompted = true;
    const headers = new Headers(init.headers);
    headers.set("Origin", this.listenerReceipt.origin); headers.set("x-pi-web-client-id", "scripted-fixture-client");
    headers.set("x-scripted-fixture-user", "synthetic-owner"); headers.set("x-pi-web-test-client-intent", "api-test");
    const workSignal = AbortSignal.timeout(this.remainingWork());
    return fetch(new URL("/api/prompt", this.listenerReceipt.origin), { ...init, headers, redirect: "error", signal: init.signal ? AbortSignal.any([init.signal, workSignal]) : workSignal });
  }
  async apiEventApprovedDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "apiEventApproved" || !this.apiEventApprovedPrompted) throw new Error("API event proof phase refused");
    await this.minimalThinkingDrain(binding);
    const canonical = this.control.binding(binding.sessionId);
    if (canonical.nonce !== binding.nonce || canonical.name !== binding.name) throw new Error("API event canonical nonce changed");
    const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("API event queues not empty");
    const all = rows((await this.messages(binding.sessionId)).messages);
    const messages = all.filter(item => item.role !== "system");
    const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
    const user = nodes.find(item => item.id === messages[0]?.entryId); const assistant = nodes.find(item => item.id === messages[1]?.entryId);
    if (tree.sessionId !== binding.sessionId || !user || !assistant || user.isOnActivePath !== true || assistant.isOnActivePath !== true || tree.leafId !== assistant.id) throw new Error("API event actual tree/history mismatch");
    let parent = assistant.parentId; const seen = new Set<unknown>();
    while (parent !== user.id) {
      if (typeof parent !== "string" || seen.has(parent) || seen.size >= nodes.length) throw new Error("API event actual user ancestry missing"); seen.add(parent);
      const node = nodes.find(item => item.id === parent); const message = all.find(item => item.entryId === parent);
      if (!node || node.isOnActivePath !== true) throw new Error("API event foreign ancestor");
      if (node.type === "message") {
        if (!message || message.role !== "system" || message.parentEntryId !== node.parentId) throw new Error("API event unexpected conversation ancestor");
        assertImageArtifactSystem(message.raw);
      } else if (!["session_info", "model_change", "thinking_level_change"].includes(String(node.type))) throw new Error("API event unknown SDK metadata ancestor");
      parent = node.parentId;
    }
  }
  async prepareMinimalThinking(): Promise<Binding> {
    const binding = await this.create("thinkingCardAutomatic");
    await this.preflight(binding); await this.verifyMinimalWorkers(binding);
    if (rows((await this.messages(binding.sessionId)).messages).some(item => item.role !== "system") || this.control.attempts().length) throw new Error("Minimal thinking initial history not empty");
    return binding;
  }
  async minimalScrollDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "minimalScrollAutomatic") throw new Error("Wrong minimal scroll binding");
    await this.control.waitMarker(binding.sessionId, 3, "done"); await this.idle(binding.sessionId, true);
    await this.preflight(binding); await this.verifyMinimalWorkers(binding);
    const read = nextFourRead("interleavingRead")!; this.verifyOwnedReadFile(read, this.nextFourFile);
    const attempts = this.control.attempts();
    if (attempts.length !== 3 || attempts.some((item, index) => item.sessionId !== binding.sessionId || item.admitted !== index + 1 || item.outcome !== "done")) throw new Error("Minimal actual seed/read/continuation attempts refused");
    if (!this.control.has(binding.sessionId, 1, "input") || !this.control.has(binding.sessionId, 2, "input") || this.control.has(binding.sessionId, 3, "input")) throw new Error("Minimal seed/body input accounting refused");
    for (const request of [1, 2, 3]) {
      for (const marker of ["context", "done"] as const) if (!this.control.has(binding.sessionId, request, marker)) throw new Error("Minimal context/completion receipt missing");
      for (const marker of ["error", "aborted", "held"] as const) if (this.control.has(binding.sessionId, request, marker)) throw new Error("Minimal automatic run was held/failed");
    }
    for (const marker of ["sdk-tool-start", "read-admitted", "read-boundary", "sdk-tool-end"] as const) if (!this.control.has(binding.sessionId, 2, marker)) throw new Error("Minimal genuine builtin read lifecycle missing");
    const all = rows((await this.messages(binding.sessionId)).messages); all.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    const messages = all.filter(item => item.role !== "system");
    if (messages.map(item => item.role).join(",") !== "user,assistant,user,assistant,toolResult,assistant") throw new Error("Minimal actual SDK lifecycle shape refused");
    const raw = messages.map(item => record(item.raw)); const profile = plans.minimalScrollAutomatic;
    for (const [index, text] of [[0, streamFollowSeed.input], [2, profile.input]] as const) if (raw[index]?.role !== "user" || JSON.stringify(raw[index]?.content) !== JSON.stringify([{ type: "text", text }])) throw new Error("Minimal actual text-only user refused");
    const contents = [[{ type: "text", text: streamFollowSeed.final }], [{ type: "text", text: profile.prefix }, { type: "toolCall", id: nextFourToolCallId(binding.sessionId), name: "read", arguments: { path: read.path } }], [{ type: "text", text: profile.final }]];
    for (const [ordinal, index] of [1, 3, 5].entries()) {
      const item = raw[index];
      if (item?.role !== "assistant" || item.provider !== PROVIDER || item.model !== MODEL || item.api !== API || item.stopReason !== (ordinal === 1 ? "toolUse" : "stop") || JSON.stringify(item.content) !== JSON.stringify(contents[ordinal])) throw new Error("Minimal actual model history refused");
    }
    const result = raw[4];
    if (result?.role !== "toolResult" || result.toolName !== "read" || result.toolCallId !== nextFourToolCallId(binding.sessionId) || result.isError !== false || JSON.stringify(result.content) !== JSON.stringify([{ type: "text", text: read.contents }])) throw new Error("Minimal actual read result refused");
    const ids = messages.map(item => item.entryId);
    if (ids.some(id => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) || new Set(ids).size !== messages.length) throw new Error("Minimal actual public entry identities missing");
  }
  async minimalThinkingDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "thinkingCardAutomatic" && binding.scenario !== "apiEventApproved") throw new Error("Wrong minimal thinking binding");
    // AFTER the last original live oracle: allow original800ms to finish normally.
    // No abort-first cleanup, gate release or extra browser settlement wait.
    await this.control.waitMarker(binding.sessionId, 1, "done"); await this.idle(binding.sessionId, true);
    await this.preflight(binding); await this.verifyMinimalWorkers(binding);
    const attempts = this.control.attempts();
    if (attempts.length !== 1 || attempts[0]?.sessionId !== binding.sessionId || attempts[0].admitted !== 1 || attempts[0].outcome !== "done") throw new Error("Automatic thinking callback accounting refused");
    for (const marker of ["input", "context", "thinking-prefix", "done"] as const) if (!this.control.has(binding.sessionId, 1, marker)) throw new Error("Automatic thinking receipt missing");
    for (const marker of ["error", "aborted", "held"] as const) if (this.control.has(binding.sessionId, 1, marker)) throw new Error("Automatic thinking unexpectedly held/failed");
    if (this.control.has(binding.sessionId, 2, "input")) throw new Error("Automatic thinking extra input refused");
    const all = rows((await this.messages(binding.sessionId)).messages);
    all.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    const messages = all.filter(item => item.role !== "system"); const user = record(messages[0]?.raw); const assistant = record(messages[1]?.raw); const plan = plans[binding.scenario];
    if (messages.map(item => item.role).join(",") !== "user,assistant" || user.role !== "user" || JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: plan.input }])
      || assistant.role !== "assistant" || assistant.provider !== PROVIDER || assistant.model !== MODEL || assistant.api !== API || assistant.stopReason !== "stop"
      || JSON.stringify(assistant.content) !== JSON.stringify([{ type: "thinking", thinking: plan.heading + plan.body }, { type: "text", text: plan.final }])) throw new Error("Automatic thinking native history/source mismatch");
    const ids = messages.map(item => item.entryId);
    if (ids.some(id => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) || new Set(ids).size !== 2) throw new Error("Automatic thinking actual entry identity missing");
  }
  async prepareStreamFollow(): Promise<Binding> {
    const binding = await this.create("streamFollow");
    await this.seedHistory(binding); // Actual settled SDK history, before browser navigation.
    return binding;
  }
  async prepareQuotes(scenario: QuoteScenario): Promise<{ binding: Binding; seedAssistantEntryId: string }> {
    if (!isQuoteScenario(scenario)) throw new Error("Unknown finite quote profile");
    const binding = await this.create(scenario); await this.seedHistory(binding);
    const entries = await this.quoteSourceEntries(binding, 1);
    this.control.recordQuoteSource(binding.sessionId, 1, entries[0]!);
    return { binding, seedAssistantEntryId: entries[0]! };
  }
  private async quoteSourceEntries(binding: Binding, count: number): Promise<string[]> {
    if (!isQuoteScenario(binding.scenario) || (count !== 1 && !(binding.scenario === "quotePairs" && count === 2))) throw new Error("Invalid quote source count");
    await this.control.waitMarker(binding.sessionId, count, "done"); await this.idle(binding.sessionId, true);
    const messages = rows((await this.messages(binding.sessionId)).messages);
    const users = messages.filter(item => item.role === "user"); const assistants = messages.filter(item => item.role === "assistant");
    if (users.length !== count || assistants.length !== count || users[0]?.text !== streamFollowSeed.input
      || (count === 2 && users[1]?.text !== "Create another response")) throw new Error("Unexpected actual quote source history");
    const ids = assistants.map((item, index) => {
      const raw = record(item.raw);
      if (item.text !== (index === 0 ? streamFollowSeed.final : "Mock response.") || raw.stopReason !== "stop"
        || raw.provider !== PROVIDER || raw.model !== MODEL || raw.api !== API || typeof item.entryId !== "string"
        || !/^[a-zA-Z0-9-]{1,128}$/.test(item.entryId)) throw new Error("Missing actual public quote source entry");
      return item.entryId;
    });
    if (new Set(ids).size !== count) throw new Error("Repeated actual quote source entry");
    return ids;
  }
  async prepareQuoteSubmission(binding: Binding, snapshots: readonly unknown[]): Promise<void> {
    if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    const count = quotePlans[binding.scenario].questions.length; const ids = await this.quoteSourceEntries(binding, count);
    for (const [index, id] of ids.entries()) this.control.recordQuoteSource(binding.sessionId, index + 1, id);
    if (snapshots.length !== count) throw new Error("Unexpected original quote selections");
    const selected: QuoteSelection[] = snapshots.map((snapshot, index) => quoteSelectionFromSnapshot(binding.scenario as QuoteScenario, index, binding.sessionId, ids[index]!, snapshot));
    this.control.recordQuoteSelections(binding.sessionId, selected);
  }
  async quoteDrain(binding: Binding): Promise<void> {
    await this.preflight(binding); if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    const count = quotePlans[binding.scenario].requests;
    await this.control.waitMarker(binding.sessionId, count, "done"); const state = await this.idle(binding.sessionId, true);
    const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Quote submission unexpectedly queued");
    const attempts = this.control.attempts();
    if (attempts.length !== count || attempts.some((item, index) => item.sessionId !== binding.sessionId || item.admitted !== index + 1 || item.outcome !== "done")) throw new Error("Unexpected quote callback accounting");
    const expectedFinal = this.control.expectedInput(binding.sessionId, count);
    assertQuoteInput(expectedFinal, binding.scenario, binding.sessionId, this.control.quoteSources(binding.sessionId), this.control.quoteSelections(binding.sessionId));
    const admitted = this.control.read(`${binding.sessionId}.quote-input-${count}.json`);
    if (!isRecord(admitted) || admitted.version !== 1 || admitted.nonce !== binding.nonce || admitted.sessionId !== binding.sessionId || admitted.request !== count || admitted.text !== expectedFinal) throw new Error("Missing canonical quote input admission receipt");
    const messages = rows((await this.messages(binding.sessionId)).messages); const users = messages.filter(item => item.role === "user"); const assistants = messages.filter(item => item.role === "assistant");
    if (users.length !== count || assistants.length !== count) throw new Error("Unexpected stored quote turn count");
    if (this.control.quoteSources(binding.sessionId).some(source => assistants[source.request - 1]?.entryId !== source.entryId)) throw new Error("Stored quote source identity changed");
    for (let request = 1; request <= count; request++) {
      const rawUser = record(users[request - 1]?.raw); const content = rawUser.content;
      const actual = typeof content === "string" ? content : rows(content).map(item => item.type === "text" ? String(item.text) : "INVALID").join("");
      const rawAssistant = record(assistants[request - 1]?.raw);
      if (actual !== this.control.expectedInput(binding.sessionId, request) || assistants[request - 1]?.text !== (request === 1 ? streamFollowSeed.final : "Mock response.")
        || rawAssistant.stopReason !== "stop" || rawAssistant.provider !== PROVIDER || rawAssistant.model !== MODEL || rawAssistant.api !== API
        || !this.control.has(binding.sessionId, request, "done") || (request > 1 && !this.control.has(binding.sessionId, request, "context"))) throw new Error("Stored canonical quote/context mismatch");
    }
    const attachments = quoteAttachments(binding.scenario, binding.sessionId, this.control.quoteSources(binding.sessionId), this.control.quoteSelections(binding.sessionId));
    if (JSON.stringify(users.at(-1)?.attachments) !== JSON.stringify(attachments)) throw new Error("Stored quote attachment projection mismatch");
  }
  private async seedHistory(binding: Binding): Promise<void> {
    const admitted = await this.prompt(binding);
    if (admitted.ok !== true || admitted.admission !== "confirmed") throw new Error("History setup not admitted");
    await this.control.waitMarker(binding.sessionId, 1, "done");
    await this.idle(binding.sessionId, true);
    const items = rows((await this.messages(binding.sessionId)).messages);
    const users = items.filter(item => item.role === "user"); const assistants = items.filter(item => item.role === "assistant");
    const final = binding.scenario === "minimalScrollAutomatic" || isQuoteScenario(binding.scenario) || isMarkdownScenario(binding.scenario) || isMessageActionsScenario(binding.scenario) ? streamFollowSeed.final : seededPlan(binding.scenario)?.seedFinal ?? plans[binding.scenario].final;
    if (users.length !== 1 || users[0]?.text !== inputForRequest(binding.scenario, 1) || assistants.length !== 1
      || assistants[0]?.text !== final || record(assistants[0]?.raw).stopReason !== "stop") throw new Error("Actual settled SDK history setup mismatch");
  }
  private async prepare(id: string, scenario: Scenario, role?: RoleName): Promise<Binding> {
    if (this.budget.profile === "quietElapsed" && (scenario !== "quietRuntime" || role !== "current" && role !== "older")) throw new Error("Quiet budget is closed to the elapsed role pair");
    const binding = this.control.bind(id, scenario, role);
    // Exactly one naming authority, normal API, before any model prompt (including bundled auto-name).
    await this.request("/api/session/name", { sessionId: id, name: binding.name });
    await this.control.waitMarker(id, 1, "loaded");
    const models = await this.get(`/api/models?sessionId=${id}`);
    if (!rows(models.models).some(model => model.provider === PROVIDER && model.id === MODEL)) throw new Error("Synthetic model unavailable; no prompt permitted");
    await this.request("/api/model", { sessionId: id, provider: PROVIDER, id: MODEL, thinkingLevel: "off" });
    await this.preflight(binding); return binding;
  }
  private async preflight(binding: Binding): Promise<void> {
    const id = binding.sessionId; const canonical = this.control.binding(id);
    if (canonical.nonce !== binding.nonce || canonical.scenario !== binding.scenario || canonical.name !== binding.name || canonical.role !== binding.role) throw new Error("Canonical immutable binding mismatch");
    const state = await this.state(id); const model = record(state.model);
    if (state.sessionId !== id || model.provider !== PROVIDER || model.id !== MODEL) throw new Error([
      fixtureMismatch("Canonical scoped session", true, state.sessionId === id),
      fixtureMismatch("Canonical provider/model", true, model.provider === PROVIDER && model.id === MODEL),
    ].join("; "));
    if (isSessionDefaultsScenario(binding.scenario)) {
      const registry = this.control.sessionDefaultsRegistry();
      if (registry) assertSessionDefaultsName(state.sessionName, binding.scenario, sessionDefaultsMember(registry, id).index, this.control.has(id, 1, "input"));
      else if (state.sessionName !== "Current mock session" || binding.name !== "Current mock session") throw new Error([
        fixtureMismatch("Defaults initial root state name", true, state.sessionName === "Current mock session"),
        fixtureMismatch("Defaults initial root binding name", true, binding.name === "Current mock session"),
      ].join("; "));
    } else if (binding.scenario === "websiteStory") {
      if (binding.role !== "current" && binding.role !== "older") throw new Error("Website finite role missing");
      const renamed = websiteNames[binding.role];
      if (state.sessionName !== renamed && (state.sessionName !== binding.name || this.control.has(id, 1, "input"))) throw new Error("Website original rename lifecycle refused");
    } else if (state.sessionName !== binding.name) throw new Error(fixtureMismatch("Canonical scoped name", true, state.sessionName === binding.name));
    const context = await this.get(`/api/session/context?sessionId=${id}`); const resources = record(context.resources); const tools = record(context.tools);
    const active = tools.activeNames;
    const minimal = binding.scenario === "minimalScrollAutomatic";
    const nextRead = minimal ? nextFourRead("interleavingRead") : isNextFourScenario(binding.scenario) ? nextFourRead(binding.scenario) : undefined;
    const nativeTools = isNativeToolScenario(binding.scenario) && this.control.has(id, 1, "input") ? nativeToolNames(nativeToolPlans[binding.scenario].kind) : undefined;
    const expectedTools = nativeTools ?? (isCompactionScenario(binding.scenario) && binding.scenario !== "branchSummaryRetry" && binding.role === "current" && this.control.has(id, 1, "input") ? ["read"] : binding.scenario === "websiteStory" ? ["read", "write"] : ((isMarkdownScenario(binding.scenario) || minimal) && this.control.has(id, binding.scenario === "markdownBenchmark" ? 1 : 2, "input")) || (!minimal && nextRead && this.control.has(id, 1, "input")) ? ["read"] : [...TOOLS]);
    if (context.sessionId !== id || !Array.isArray(active) || active.length !== expectedTools.length || !expectedTools.every(tool => active.includes(tool))) throw new Error([
      fixtureMismatch("Actual active tools count", expectedTools.length, Array.isArray(active) ? active.length : -1),
      fixtureMismatch("Actual active tools membership", true, Array.isArray(active) && expectedTools.every(tool => active.includes(tool))),
      fixtureMismatch("Actual context session", true, context.sessionId === id),
    ].join("; "));
    if (nativeTools) for (const name of nativeTools) {
      const configured = rows(tools.configured).filter(tool => tool.name === name);
      if (configured.length !== 1 || record(configured[0]?.sourceInfo).source !== "builtin" || record(configured[0]?.sourceInfo).path !== `<builtin:${name}>`) throw new Error("Native tool builtin HTTP provenance refused");
    }
    if (binding.scenario === "websiteStory") for (const name of ["read", "write"]) {
      // The HTTP DTO intentionally omits schemas. Those are checked through real SDK getAllTools at startup/input/execution.
      const entries = rows(tools.configured).filter(tool => tool.name === name);
      if (entries.length !== 1 || record(entries[0]?.sourceInfo).source !== "builtin" || record(entries[0]?.sourceInfo).path !== `<builtin:${name}>`) throw new Error("Website native builtin HTTP provenance refused");
    }
    if ((isMarkdownScenario(binding.scenario) && this.control.has(id, binding.scenario === "markdownBenchmark" ? 1 : 2, "input")) || nextRead) {
      const read = rows(tools.configured).filter(tool => tool.name === "read");
      if (read.length !== 1 || record(read[0]?.sourceInfo).source !== "builtin" || record(read[0]?.sourceInfo).path !== "<builtin:read>") throw new Error("Actual builtin read provenance mismatch");
    }
    if (!rows(resources.extensions).some(extension => extension.path === this.extensionPath || extension.resolvedPath === this.extensionPath)
      || !Array.isArray(resources.diagnostics) || resources.diagnostics.length !== 0 || !this.control.has(id, 1, "loaded")) throw new Error(fixtureMismatch("Provider extension diagnostics failed; no prompt permitted (diagnostic count)", 0, Array.isArray(resources.diagnostics) ? resources.diagnostics.length : -1));
    // ModelDto deliberately has no API field. Verify the session_start public SDK observation,
    // frozen source/registration and canonical HTTP selection together; don't invent a DTO alias.
    const loaded = this.control.loaded(id);
    if (loaded.api !== API || loaded.model !== MODEL || loaded.provider !== PROVIDER || loaded.extensionPath !== this.extensionPath) throw new Error("Loaded SDK model/API/source identity mismatch");
    if (isClosedCommandScenario(binding.scenario)) {
      this.control.requireStartupCommands(id);
      const commands = await this.get(`/api/commands?sessionId=${id}`);
      assertNextFourResourceClosure(resources, commands, { provider: this.extensionPath, bundled: join(scriptedProjectRoot, ".pi/extensions/auto-session-name.ts") });
    }
  }
  async observePrefix(binding: Binding, capture?: (wire: Record<string, unknown>) => void): Promise<{ close(): void; prefix(): Promise<{ sessionId: string; text: string; deltas: number; cumulativePartial: false }> }> {
    if (binding.scenario !== "apiEventApproved") await this.preflight(binding);
    const ticket = await this.request("/api/ws-ticket", {}, 201);
    if (typeof ticket.ticket !== "string" || ticket.ticket.length > 512) throw new Error("Invalid normal WS ticket");
    const url = new URL("/ws", this.origin); url.protocol = "ws:";
    url.searchParams.set("ticket", ticket.ticket); url.searchParams.set("sessionId", binding.sessionId); url.searchParams.set("clientId", "scripted-fixture-client");
    const socket = new WebSocket(url, { headers: { Origin: this.origin, "x-pi-web-client-id": "scripted-fixture-client", "x-scripted-fixture-user": "synthetic-owner" }, maxPayload: 128 * 1024, handshakeTimeout: this.budget.remaining("work") });
    let closed = false; let hello = false; let failure: Error | undefined; let text = ""; let deltas = 0; let count = 0;
    let prefix: { sessionId: string; text: string; deltas: number; cumulativePartial: false } | undefined;
    const changed = new Set<() => void>();
    const notify = () => { for (const listener of changed) listener(); };
    const close = new Promise<void>(resolve => socket.once("close", () => { closed = true; notify(); resolve(); }));
    this.sockets.push({ socket, closed: close, isClosed: () => closed, failure: () => failure });
    socket.on("error", () => { failure ??= new Error("Owned WS transport failed"); notify(); });
    socket.on("message", (data, binary) => {
      try {
        this.budget.remaining(this.closePromise ? "cleanup" : "work");
        if (binary || !Buffer.isBuffer(data) || data.length > 128 * 1024 || ++count > 512) throw new Error("Owned WS receipt bound exceeded");
        const wire = record(JSON.parse(data.toString("utf8")));
        capture?.(wire); // retain every native wire event, including user/system starts
        if (wire.type === "hello") { if (wire.sessionId !== binding.sessionId) throw new Error("Wrong actual-session hello"); hello = true; notify(); return; }
        if (!hello || wire.type !== "agent_event" || wire.sessionId !== binding.sessionId) return;
        const event = record(wire.event);
        if (event.type !== "message_update") return;
        const delta = record(event.assistantMessageEvent);
        if (delta.type !== "text_delta") return;
        if (Object.hasOwn(delta, "partial") || typeof delta.delta !== "string" || delta.delta.length + text.length > 512) throw new Error("Unexpected Main mapped delta shape");
        text += delta.delta; deltas++;
        if (text === "Prefix — ") prefix = { sessionId: binding.sessionId, text, deltas, cumulativePartial: false };
        notify();
      } catch { failure ??= new Error("Owned actual wire observation failed"); notify(); }
    });
    const until = (condition: () => boolean): Promise<void> => {
      const remaining = this.budget.remaining("work");
      return new Promise((resolve, reject) => {
        const finish = (error?: Error) => { clearTimeout(timer); changed.delete(inspect); error ? reject(error) : resolve(); };
        const inspect = () => { if (failure) finish(failure); else if (condition()) finish(); else if (closed) finish(new Error("Owned WS closed before checkpoint")); };
        const timer = setTimeout(() => finish(new Error("Actual wire checkpoint deadline exceeded")), remaining);
        changed.add(inspect); inspect();
      });
    };
    if (binding.scenario === "apiEventApproved") {
      socket.once("open", notify);
      await until(() => socket.readyState === WebSocket.OPEN); // original open checkpoint only
    } else await until(() => hello); // existing prefix callers retain their hello checkpoint
    return { close: () => socket.close(), prefix: async () => { await until(() => prefix !== undefined); if (!prefix) throw new Error("Missing actual prefix receipt"); return prefix; } };
  }
  /** Check input-hook admissions while initial gate is still CLOSED, not delivery. */
  requireQueueInputs(binding: Binding): readonly QueueInputReceipt[] {
    const canonical = this.control.binding(binding.sessionId);
    if (!isQueueScenario(canonical.scenario) || canonical.scenario !== binding.scenario || canonical.nonce !== binding.nonce || canonical.name !== binding.name
      || existsSync(join(this.control.root, `${sessionKey(binding.sessionId)}.1.model.release.json`))
      || !this.control.has(binding.sessionId, 1, "held") || this.control.has(binding.sessionId, 1, "done")
      || this.control.has(binding.sessionId, 1, "error") || this.control.has(binding.sessionId, 1, "aborted")) throw new Error("Queue initial request not held");
    const inputs = this.control.queueInputs(binding.sessionId);
    if (inputs.length !== queuePlans[canonical.scenario].inputs.length) throw new Error("Incomplete finite queued admissions");
    return inputs;
  }
  /** Supplemental natural completion after old UI oracles; NEVER abort/clearQueue. */
  async queueDrain(binding: Binding): Promise<{ requests: number; inputs: readonly QueueInputReceipt[]; pendingMessageCount: 0 }> {
    await this.preflight(binding);
    if (!isQueueScenario(binding.scenario)) throw new Error("Not a finite queue plan");
    const plan = queuePlans[binding.scenario]; const requests = plan.inputs.length + 1;
    await this.control.waitMarker(binding.sessionId, requests, "done");
    const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
    if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length !== 0 || queue.followUp.length !== 0) throw new Error("SDK queue did not naturally drain");
    const inputs = this.control.queueInputs(binding.sessionId);
    if (inputs.length !== plan.inputs.length) throw new Error("Incomplete queued admissions after drain");
    const attempts = this.control.attempts();
    if (attempts.length !== requests || attempts.some((item, index) => item.sessionId !== binding.sessionId || item.attempt !== index + 1 || item.admitted !== index + 1 || item.outcome !== "done")) throw new Error("Unexpected natural queue attempts");
    for (let request = 1; request <= requests; request++) {
      if (!this.control.has(binding.sessionId, request, "request") || !this.control.has(binding.sessionId, request, "done")
        || this.control.has(binding.sessionId, request, "error") || this.control.has(binding.sessionId, request, "aborted")
        || (request > 1 && !this.control.has(binding.sessionId, request, "context"))) throw new Error("Incomplete natural queue context/completion");
    }
    const messages = rows((await this.messages(binding.sessionId)).messages);
    const turns = messages.filter(item => item.role === "user" || item.role === "assistant");
    if (turns.length !== requests * 2) throw new Error("Unexpected stored queue history length");
    for (let index = 0; index < turns.length; index++) {
      const item = turns[index]!;
      if (index % 2 === 0) {
        if (item.role !== "user" || item.text !== inputForRequest(binding.scenario, index / 2 + 1)) throw new Error("Unexpected stored queue user order");
      } else {
        const raw = record(item.raw);
        if (item.role !== "assistant" || item.text !== plans[binding.scenario].final || raw.stopReason !== "stop"
          || raw.provider !== PROVIDER || raw.model !== MODEL || raw.api !== API) throw new Error("Unexpected stored queue assistant");
      }
    }
    // Public scoped queue arrays are empty and settled idle additionally covers
    // the SDK pending-count runtime predicate; this is not an abort receipt.
    return { requests, inputs, pendingMessageCount: 0 };
  }
  async prompt(binding: Binding, second = false): Promise<Record<string, unknown>> {
    await this.preflight(binding);
    return this.request("/api/prompt", { sessionId: binding.sessionId, message: inputForRequest(binding.scenario, second ? 2 : 1), waitFor: "admission" });
  }
  async idle(id: string, requireSettlement = false): Promise<Record<string, unknown>> {
    const deadline = Date.now() + this.budget.remaining("work");
    do {
      const state = await this.state(id);
      if (state.isStreaming === false && state.isRetrying === false && state.isCompacting === false) {
        if (!requireSettlement) return state;
        const status = await this.get(`/api/sessions/${sessionKey(id)}/status`);
        if (status.sessionId !== id) throw new Error("Wrong actual-session settlement receipt");
        if (status.state === "idle" && status.settled === true && status.pendingWakeups === 0) return state;
      }
      await nextImmediate();
    } while (Date.now() < deadline);
    throw new Error("Normal API idle deadline exceeded");
  }
  abort(id: string, phase: BudgetPhase = "work"): Promise<Record<string, unknown>> { return this.request("/api/abort", { sessionId: sessionKey(id), waitFor: "idle" }, 200, phase); }
  close(): Promise<void> { return this.closePromise ??= this.dispose(); }
  private async dispose(): Promise<void> {
    this.cancelReady?.();
    const errors: unknown[] = [...this.failures];
    // Close every admitted browser context BEFORE SDK drain and process retirement.
    // A rejected idempotent close remains a cleanup failure, never confirmed retirement.
    const browsers = await Promise.allSettled(this.browserClients.map(client => settleScriptedClient(client)));
    for (const browser of browsers) if (browser.status === "rejected") errors.push(browser.reason);
    try { this.syncSessionDefaultsOwnership(); } catch (error) { errors.push(error); }
    // Concurrent independent aborts share ONE remaining budget. Fetch cancellation is not SDK idle.
    const drains = await Promise.allSettled([...this.owned].map(async id => {
      if (!this.origin || this.exitObserved) throw new Error("Owned SDK drain unobserved; quarantine");
      const reply = await this.abort(id, "cleanup");
      if (reply.idle !== true || reply.pendingMessageCount !== 0) throw new Error("Owned SDK idle drain not confirmed");
    }));
    for (const drain of drains) if (drain.status === "rejected") errors.push(drain.reason);
    const socketClosures = await Promise.allSettled(this.sockets.map(async owned => {
      if (!owned.isClosed()) owned.socket.close();
      if (!owned.isClosed() && !await this.observeWithin(owned.closed, 2000)) {
        owned.socket.terminate(); // only this fixture's client socket; failure, not graceful closure
        if (!await this.observeWithin(owned.closed, 1000)) throw new Error("Owned WS handle drain UNKNOWN");
        throw new Error("Owned WS required forced closure");
      }
    }));
    for (const closure of socketClosures) if (closure.status === "rejected") errors.push(closure.reason);
    const socketFailures: Error[] = [];
    for (const owned of this.sockets) { const failure = owned.failure(); if (failure) socketFailures.push(failure); }
    errors.push(...socketFailures); // capture once; preserve the same actual Error objects through retirement
    try {
      const owner = this.owner; // stable reference; admission.fail/exit also irrevocably revoke this capability
      if (!owner) throw new Error("No admitted process identity; root quarantined without signals");
      if (!this.exitObserved) {
        this.budget.remaining("cleanup"); owner.signal("SIGTERM"); this.terminationRequested = true;
        try { privateFile(join(this.root, "controlled-termination.json"), JSON.stringify({ version: 1, pid: owner.admitted.pid, requested: "SIGTERM", mode: "controlled-termination-not-disposal" })); }
        catch (cause) { errors.push(new Error("Controlled termination receipt failed", { cause })); }
        if (!await this.observeWithin(this.exited, 5000) && !this.exitObserved) {
          owner.signal("SIGKILL"); this.forcedTermination = true; errors.push(new Error("Forced owned process retirement; not controlled SIGTERM"));
        }
      }
      // No signalling is allowed after exit, including when inherited pipes keep close pending.
      if (!this.closeObserved && !await this.observeWithin(this.closed, 5000)) throw new Error("Owned close/drain UNKNOWN; retained role root");
    } catch (error) { errors.push(error); }
    let controlled = false;
    if (this.closeObserved) {
      const exit = await this.closed;
      controlled = controlledTerminationConfirmed(this.terminationRequested, this.forcedTermination, exit.code, exit.signal);
      if (!controlled) errors.push(new Error("Owned CLI did not complete requested controlled SIGTERM termination"));
    }
    try {
      if (!controlled || drains.some(item => item.status === "rejected") || !clientSettlementConfirmed([...browsers, ...socketClosures], socketFailures)) throw new Error("Controlled termination/API/client settlement unconfirmed; no retirement confirmation");
      if (!this.owner || !this.exitObserved || !this.closeObserved || !this.rootMatches()) throw new Error("Writer retirement UNKNOWN; no retirement confirmation");
      if (!this.groupObservable || !this.fdObservable) throw new Error("Retirement observers not calibrated; UNKNOWN");
      const group = this.groupMembers(this.owner.admitted.pgid, "cleanup");
      const handles = this.rootHandles("cleanup");
      const retirementEvidence = { exited: this.exitObserved, closed: this.closeObserved && this.sockets.every(owned => owned.isClosed()), groupEmpty: group.length === 0, roleHandlesEmpty: handles.empty, rootMatches: this.rootMatches() };
      if (!retirementConfirmed(retirementEvidence)) throw new Error("Exact owned group/role handles not confirmed empty; quarantine", { cause: new Error(JSON.stringify({
        v: 2, p: "retirement", exited: retirementEvidence.exited, closed: retirementEvidence.closed,
        groupEmpty: retirementEvidence.groupEmpty, roleHandlesEmpty: retirementEvidence.roleHandlesEmpty,
        rootMatches: retirementEvidence.rootMatches, groupCount: group.length, closeObserved: this.closeObserved,
        holders: retirementHolderDetails(handles.files, process.pid, this.owner?.admitted.pid),
      })) });
      this.retirement = "confirmed";
      this.budget.remaining("cleanup");
    } catch (error) { errors.push(error); }
    // Unknown retirement is a failed standalone case; the owned root remains retained.
    if (this.retirement !== "confirmed") errors.push(new Error(`Quarantine: retirement=${this.retirement}; role root retained`));
    for (const failure of this.failures) if (!errors.includes(failure)) errors.push(failure);
    if (errors.length) {
      console.error(this.failureDiagnostics());
      throw new AggregateError(errors, "Fixture cleanup failures; retained <owned-root>", { cause: errors[0] });
    }
  }
}

export async function withScriptedHost<T>(run: (app: ScriptedProviderHostApp) => Promise<T>): Promise<T> {
  const app = await ScriptedProviderHostApp.start(); let result: { value: T } | undefined; const errors: unknown[] = [];
  try { const value = await run(app); app.budget.remaining("work"); result = { value }; } catch (error) { errors.push(error); }
  try { await app.close(); } catch (error) { errors.push(error); }
  if (errors.length) { console.error(app.failureDiagnostics()); throw new AggregateError(errors, "Fixture behavior/cleanup failures", { cause: errors[0] }); }
  if (!result) throw new Error("Fixture callback produced no outcome");
  return result.value;
}
