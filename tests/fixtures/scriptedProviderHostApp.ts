import type { TranscriptContext } from "@earendil-works/pi-ai";
import { spawn,spawnSync,type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync,constants,existsSync,fstatSync,lstatSync,mkdirSync,mkdtempSync,openSync,readSync,readdirSync,readlinkSync,realpathSync,symlinkSync,writeFileSync,type BigIntStats } from "node:fs";
import { tmpdir } from "node:os";
import { dirname,isAbsolute,join } from "node:path";
import { setImmediate as nextImmediate } from "node:timers/promises";
import WebSocket from "ws";
import { entryRole } from "../../server/session/projection.js";
import type { FileMessageAttachment } from "../../server/shared/attachments.js";
import { fixtureChannels,fixtureMismatch } from "../helpers/fixtureDiagnostics.js";
import { assertAttachmentDescriptor,attachmentBytes,attachmentPlans,attachmentReport,attachmentReportOutput,isAttachmentScenario } from "./scriptedProviderAttachments.js";
import { assertEstimatedSummaryUsage,assertSummarySeedOwner,branchInputB,branchReplyA,branchRetryFailure,compactionPlans,compactionSeedFinal,compactionSeedInput,compactionSummaryText,inspectSummaryFiles,isCompactionScenario,prepareSummaryFiles,summaryReadCallId,summaryReadIndexes,summaryReadMarker,summaryReadText,type CompactionScenario,type SummaryFileIdentity } from "./scriptedProviderCompaction.js";
import { API,MODEL,PROVIDER,ScriptedControl,TOOLS,assertQuoteInput,inputForRequest,inspectOwnedAttachment,isClosedCommandScenario,isMessageActionsScenario,isQueueScenario,isQuoteScenario,isRuntimeScenario,plans,providerTreeError,queuePlans,quoteAttachments,quotePlans,quoteSelectionFromSnapshot,scriptedModelsConfig,seededPlan,sessionKey,streamFollowSeed,type Binding,type MessageActionsScenario,type QueueInputReceipt,type QuoteScenario,type QuoteSelection,type RoleName,type RuntimeScenario,type Scenario } from "./scriptedProviderControl.js";
import { assertCustomMessageHistory } from "./scriptedProviderCustomMessage.js";
import { assertImageArtifactSystem,inspectImageArtifacts,prepareImageArtifacts,type ImageArtifactOwnership } from "./scriptedProviderImageArtifact.js";
import { isMarkdownScenario,markdownRead,markdownToolCallId,streamingMarkdownFixtureBlocks,type MarkdownScenario } from "./scriptedProviderMarkdown.js";
import { assertNativeFreshHeader,parseNativeSessionJsonl,withNativeSessionSource } from "./scriptedProviderNativeSource.js";
import { assertNativeToolContext,assertNativeToolResult,inspectNativeToolFile,isNativeToolScenario,nativeToolCalls,nativeToolContent,nativeToolEnd,nativeToolNames,nativeToolPath,nativeToolPlans,nativeToolScenario,prepareNativeToolFile,type NativeOwnership,type NativeToolKind } from "./scriptedProviderNativeTools.js";
import { assertNextFourResourceClosure,isNextFourScenario,nextFourPlans,nextFourText,type NextFourScenario } from "./scriptedProviderNextFour.js";
import { fixtureDisabledBuiltinExtensions,sdkRetrySettings,type SdkRuntimePreset } from "./scriptedProviderRuntime.js";
import { assertSessionDefaultsHistory,assertSessionDefaultsName,assertSessionDefaultsResponse,assertSessionDefaultsStartup,isSessionDefaultsScenario,sessionDefaultsMember,sessionDefaultsPlans,type SessionDefaultsRegistry,type SessionDefaultsScenario } from "./scriptedProviderSessionDefaults.js";
import { scriptedProjectRoot } from "./scriptedProviderSourceEvidence.js";
import { assertTerminateEntries,assertTerminateMessages } from "./scriptedProviderTerminate.js";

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
  constructor(private readonly now: () => number = Date.now) {
    const start = now(); this.workDeadline = start + 35_000; this.deadline = start + 55_000;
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



    privateFile(join(this.root, "npm-user"), ""); privateFile(join(this.root, "npm-global"), "");
    privateFile(join(this.root, "gitconfig"), "[core]\n hooksPath = /dev/null\n fsmonitor = false\n");
    privateFile(join(this.root, "inert.cjs"), "// Owned inert CommonJS role; no ambient preload.\n");
    privateFile(join(this.root, "agent/auth.json"), "{}");
    privateFile(join(this.root, "agent/models.json"), JSON.stringify(scriptedModelsConfig()));
    privateFile(join(this.root, "agent/settings.json"), JSON.stringify({ defaultProvider: PROVIDER, defaultModel: MODEL, enabledModels: [`${PROVIDER}/${MODEL}`], defaultThinkingLevel: "off", defaultTools: [], cacheWarming: "off", compaction: { enabled: false }, retry, packages: [], extensions: [this.extensionPath, ...fixtureDisabledBuiltinExtensions], skills: [], prompts: [], themes: [], defaultProjectTrust: "never", enableInstallTelemetry: false, enableAnalytics: false }));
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
  static async start(expectedNodeSha?: string, runtimePreset: SdkRuntimePreset = "standard"): Promise<ScriptedProviderHostApp> {
    const budget = new ScriptedLifecycleBudget();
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
    if (this.runtimePreset === "branchSummaryRetry" || scenario === "branchSummaryRetry") throw new Error("Summary retry uses only its actual initial SDK session");
    ;
    ;
    if (this.owned.size >= 8) throw new Error("Owned fixture session bound exceeded");
    const created = await this.request("/api/sessions/new", { cwd: join(this.root, "workspace") });
    const id = sessionKey(String(created.sessionId)); this.owned.add(id);
    return this.prepare(id, scenario, role);
  }
  /** Independently bind the sole startup SDK receipt, never a session-list/default guess. */
  async terminateFixtureDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "incompleteTerminate" || binding.role !== "current") throw new Error("Terminate proof binding refused");
    await this.control.waitMarker(binding.sessionId, 2, "native-sdk-ended");
    const state = await this.idle(binding.sessionId, true); await this.preflight(binding);
    const attempts = this.control.attempts(); const queue = record(state.queue); const id = binding.sessionId;
    if (this.owned.size !== 1 || this.control.loadedSessions().length !== 1 || attempts.length !== 2
      || attempts.some((item, index) => item.sessionId !== id || item.admitted !== index + 1 || item.outcome !== "done")
      || !Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length
      || !this.control.has(id, 1, "input") || this.control.has(id, 2, "input") || !this.control.has(id, 2, "tool-result")
      || [1, 2].some(n => !this.control.has(id, n, "context") || !this.control.has(id, n, "native-sdk-ended") || this.control.has(id, n, "error") || this.control.has(id, n, "aborted"))) throw new Error("Terminate callback/queue closure refused");
    const identity = { provider: PROVIDER, model: MODEL, api: API, name: binding.name };
    const history = rows((await this.messages(id)).messages);
    history.filter(item => item.role === "system").forEach(item => assertImageArtifactSystem(item.raw));
    assertTerminateMessages(history.map(item => item.raw), id, "complete", identity);
    if (state.sessionId !== id || state.cwd !== join(this.root, "workspace") || typeof state.sessionFile !== "string"
      || record(state.stats).conversationMessages !== history.length) throw new Error("Terminate persisted owner refused");
    withNativeSessionSource({ root: this.roleRoot, path: state.sessionFile }, source => {
      const entries = parseNativeSessionJsonl(source.bytes);
      assertNativeFreshHeader(entries[0], id, String(state.cwd));
      assertTerminateEntries(entries.slice(1), id, "complete", identity);
      const native = entries.slice(1).map(record).filter(item => item.type === "message").map(item => item.message);
      if (JSON.stringify(native) !== JSON.stringify(history.map(item => item.raw))) throw new Error("Terminate native/projected history disagrees");
    });
  }
  async prepareInitial(scenario: Scenario, role?: RoleName): Promise<Binding> {
    if ((scenario === "branchSummaryRetry") !== (this.runtimePreset === "branchSummaryRetry")) throw new Error("Native summary retry preset/profile mismatch");
    ;
    ;
    ;
    const loaded = this.control.loadedSessions();
    if (loaded.length !== 1 || this.control.attempts().length !== 0 || this.owned.size !== 1) throw new Error("Initial SDK root no longer sole/unprompted");
    const id = sessionKey(loaded[0]!.sessionId);
    if (!this.owned.has(id) || (await this.get("/api/state")).sessionId !== id) throw new Error("Unscoped default differs from startup SDK root");
    return this.prepare(id, scenario, role);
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

    return { binding, ...(this.compactionPreparation.older ? { older: this.compactionPreparation.older } : {}) };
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
      await this.control.waitMarker(binding.sessionId, plan.callbacks, "done");
      await this.preflight(binding); const state = await this.idle(binding.sessionId, true); const queue = record(state.queue);
      if (!Array.isArray(queue.steering) || !Array.isArray(queue.followUp) || queue.steering.length || queue.followUp.length) throw new Error("Summary native queues not empty");

      const attempts = this.control.attempts();
      if (attempts.length !== plan.callbacks || attempts.some((attempt, index) => attempt.admitted !== index + 1 || (index < plan.preparation ? attempt.sessionId !== binding.sessionId || attempt.ownerSessionId !== undefined || attempt.outcome !== "done"
        : attempt.ownerSessionId !== binding.sessionId || attempt.sessionId === binding.sessionId || attempt.outcome !== (scenario === "branchSummaryRetry" && index < 4 ? "error" : "done")))) throw new Error("Actual model/summary routing/callback accounting refused");
      const summaryAttempts = attempts.slice(plan.preparation);
      if (new Set(summaryAttempts.map(attempt => attempt.sessionId)).size !== 1) throw new Error("SDK retry changed its native summary routing operation");
      const history = rows((await this.messages(binding.sessionId)).messages); const branch = rows((await this.get(`/api/messages?sessionId=${binding.sessionId}&scope=branch`)).messages);
      const tree = await this.get(`/api/session/tree?sessionId=${binding.sessionId}`); const nodes = rows(tree.nodes);
      const snapshots = branch.map(row => record(row.raw)); snapshots.filter(row => row.role === "system").forEach(assertImageArtifactSystem);
      const users = snapshots.filter(row => row.role === "user"); const assistants = snapshots.filter(row => row.role === "assistant"); const results = snapshots.filter(row => row.role === "toolResult");
      const expectedUsers = scenario === "branchSummaryRetry" ? [compactionPlans.branchSummaryRetry.input] : [compactionSeedInput, ...([])];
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
        if (results.length !== 8 || assistants.length !== (2)) throw new Error("Summary real eligible history cardinality refused");
        for (const index of summaryReadIndexes) if (results[index]?.toolCallId !== summaryReadCallId(binding.sessionId, index) || results[index]?.isError !== false
          || JSON.stringify(results[index]?.content) !== JSON.stringify([{ type: "text", text: summaryReadText(index) }]) || !this.control.has(binding.sessionId, 1, summaryReadMarker(index, "end"))) throw new Error("Summary native read content/receipt refused");
        if (JSON.stringify(assistants[1]?.content) !== JSON.stringify([{ type: "text", text: compactionSeedFinal }])) throw new Error("Summary genuine final text refused");
        const lifecycle = events.filter(event => event.type === "compaction_start" || event.type === "compaction_end"); const end = lifecycle[1];
        if (events.length !== 2 || lifecycle.length !== 2 || lifecycle[0]?.type !== "compaction_start" || lifecycle[0].reason !== "manual" || end?.type !== "compaction_end" || end.reason !== "manual" || end.willRetry !== false || end.aborted !== (false)) throw new Error("Actual native compaction lifecycle refused");
        const compactNodes = nodes.filter(node => node.type === "compaction");
        {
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
      if (prepared.older) await this.verifySeededOlder(binding, prepared.older);
    } catch (error) { throw new AggregateError([error], "Native compaction/summary post-oracle proof failed", { cause: error }); }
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
  private nativeToolPreparation?: { kind: NativeToolKind; root: Binding; older?: Binding; roles?: { older: Binding; release: Binding; git: Binding }; ownership: NativeOwnership; artifacts?: ImageArtifactOwnership; joined?: string };
  async prepareNativeToolScenario(kind: NativeToolKind): Promise<{ binding: Binding; older?: Binding; roles?: { older: Binding; release: Binding; git: Binding } }> {
    if (this.nativeToolPreparation || this.runtimePreset !== "standard" || !this.rootMatches()) throw new Error("Native finite preparation refused");
    const scenario = nativeToolScenario(kind); const root = await this.prepareInitial(scenario, "current");
    const workspace = join(this.root, "workspace");
    const artifacts = ["hero", "apiShowcase", "visualTool", "diffReview"].includes(kind) ? prepareImageArtifacts(workspace, this.roleRoot.uid, "visual") : undefined;
    const ownership = prepareNativeToolFile(workspace, this.roleRoot.uid, kind);
    let older: Binding | undefined; let roles: { older: Binding; release: Binding; git: Binding } | undefined;


    if (older || roles) await this.request("/api/sessions/open", { sessionId: root.sessionId, cwd: workspace });
    this.nativeToolPreparation = { kind, root, ownership, ...(artifacts ? { artifacts } : {}), ...(older ? { older } : {}), ...(roles ? { roles } : {}) };
    for (const binding of [root, ...(older ? [older] : []), ...(roles ? Object.values(roles) : [])]) {
      await this.preflight(binding);
      if (binding !== older && rows((await this.messages(binding.sessionId)).messages).some(row => row.role !== "system")) throw new Error("Native role not actually empty");
    }
    if (this.control.attempts().length) throw new Error("Native preparation manufactured model work");
    return { binding: root, ...(older ? { older } : {}), ...(roles ? { roles } : {}) };
  }
  isNativeToolOwnedSession(root: Binding, id: string): boolean {
    const prepared = this.nativeToolPreparation; if (!prepared || prepared.root.sessionId !== root.sessionId || root.nonce !== this.control.nonce) return false;
    const known = [root, ...(prepared.older ? [prepared.older] : []), ...(prepared.roles ? Object.values(prepared.roles) : [])];
    if (!known.some(row => row.sessionId === id)) return false;
    const startup = this.control.read(`${sessionKey(id)}.sdk-start.json`); assertSessionDefaultsStartup(startup, this.control.nonce);
    const loaded = this.control.loaded(id);
    if (startup.cwd !== join(this.root, "workspace") || !startup.sessionFile?.startsWith(`${join(this.root, "agent/sessions")}/`) || startup.extensionPath !== this.extensionPath || loaded.extensionPath !== startup.extensionPath || startup.provider !== PROVIDER || startup.model !== MODEL || startup.api !== API) throw new Error("Native actual session/source ownership refused");
    this.owned.add(id); return true;
  }
  /** Approved API-only async boundary; no HTTP reads, callback invocation or pre-oracle full drain. */
  async nativeApiCompletion(binding: Binding): Promise<void> {
    const prepared = this.nativeToolPreparation;
    const id = sessionKey(binding.sessionId);
    if (!prepared || prepared.kind !== "apiShowcase" || prepared.root !== binding || prepared.older || prepared.roles || prepared.joined
      || binding.scenario !== "nativeApiShowcase" || binding.role !== "current" || binding.nonce !== this.control.nonce
      || this.runtimePreset !== "standard" || !this.rootMatches() || this.owned.size !== 1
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
    const { kind } = prepared; const current = root; const scenario = nativeToolScenario(kind); const count = nativeToolPlans[scenario].requests;
    // The finite visual read completes under the existing single 15s marker wait, not idle's 10s cap.
    // Its already-required real SDK agent_end owns completion; all other marker/idle paths stay unchanged.
    await this.control.waitMarker(current.sessionId, count, "done");
    const state = await this.idle(current.sessionId, true); await this.preflight(current);
    const queue = record(state.queue); if (!Array.isArray(queue.steering) || queue.steering.length || !Array.isArray(queue.followUp) || queue.followUp.length) throw new Error("Native final queues not empty");
    const attempts = this.control.attempts();
    const aborted = this.control.has(current.sessionId, 1, "native-sdk-aborted");
    const all = rows((await this.messages(current.sessionId)).messages); all.filter(row => row.role === "system").forEach(row => assertImageArtifactSystem(row.raw)); const turns = all.filter(row => row.role !== "system");
    if (aborted) {
      throw new Error("Native cancellation receipts refused");
    } else {
      if (attempts.length !== count || attempts.some((row, index) => row.sessionId !== current.sessionId || row.admitted !== index + 1 || row.outcome !== "done") || !this.control.has(current.sessionId, count, "native-sdk-ended")) throw new Error("Native actual callback/end cardinality refused");
      for (let request = 1; request <= count; request++) if (!this.control.has(current.sessionId, request, "context") || !this.control.has(current.sessionId, request, "done")) throw new Error("Native actual model context/completion missing");
      if (!this.control.has(current.sessionId, 1, "input") || this.control.has(current.sessionId, 2, "input")) throw new Error("Native exact input cardinality refused");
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
    const empty = [ ...(current.sessionId !== root.sessionId ? [root] : []), ...(prepared.older ? [prepared.older] : []), ...(prepared.roles ? Object.values(prepared.roles) : []) ];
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
  async prepareNextFour(scenario: NextFourScenario): Promise<Binding> {
    return this.prepareNextFourSession(scenario, false);
  }
  private async prepareNextFourSession(scenario: NextFourScenario, initial: boolean): Promise<Binding> {
    if (!isNextFourScenario(scenario) || this.nextFourFile || !this.rootMatches()) throw new Error("Next-four preparation refused");
    const binding = initial ? await this.prepareInitial(scenario, undefined) : await this.create(scenario);
    ;
    await this.preflight(binding); // Public commands/resources closed BEFORE browser navigation/Send.
    if (rows((await this.messages(binding.sessionId)).messages).length !== 0 || this.control.attempts().length !== 0) throw new Error("Next-four session was not empty");
    return binding;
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
    if (messages.map(item => item.role).join(",") !== ("user,assistant")
      || messages[0]?.text !== nextFourPlans[scenario].wireInput) throw new Error("Unexpected next-four stored history");
    const entries = messages.map(item => item.entryId);
    if (entries.some(id => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) || new Set(entries).size !== messages.length) throw new Error("Missing next-four public history entry identity");
    const rawUser = record(messages[0]?.raw);
    if (JSON.stringify(rawUser.content) !== JSON.stringify([{ type: "text", text: nextFourPlans[scenario].wireInput }])) throw new Error("Next-four stored user source mismatch");
    for (let request = 1; request <= count; request++) {
      const assistant = messages[1]; const raw = record(assistant?.raw);
      const expectedContent: unknown[] = [{ type: "text", text: nextFourText(scenario, request) }];
      ;
      if (raw.role !== "assistant" || raw.provider !== PROVIDER || raw.model !== MODEL || raw.api !== API
        || raw.stopReason !== ("stop") || JSON.stringify(raw.content) !== JSON.stringify(expectedContent)) throw new Error("Actual next-four assistant/context mismatch");
    }
    ;

  }
  private markdownFile?: { readonly dev: number; readonly ino: number; readonly uid: number };
  async prepareMarkdown(scenario: MarkdownScenario): Promise<Binding> {
    if (!isMarkdownScenario(scenario) || this.markdownFile || !this.rootMatches()) throw new Error("Owned seeded Markdown preparation refused");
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
    if (!isMarkdownScenario(binding.scenario)) throw new Error("Not a finite seeded rich Markdown plan");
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
    const final = isQuoteScenario(binding.scenario) || isMarkdownScenario(binding.scenario) || isMessageActionsScenario(binding.scenario) ? streamFollowSeed.final : seededPlan(binding.scenario)?.seedFinal ?? plans[binding.scenario].final;
    if (users.length !== 1 || users[0]?.text !== inputForRequest(binding.scenario, 1) || assistants.length !== 1
      || assistants[0]?.text !== final || record(assistants[0]?.raw).stopReason !== "stop") throw new Error("Actual settled SDK history setup mismatch");
  }

  async verifyMinimalWorkers(binding: Binding): Promise<void> {
    const status = await this.get(`/api/sessions/${sessionKey(binding.sessionId)}/status`);
    if (status.sessionId !== binding.sessionId || !Array.isArray(status.trackedWorkers) || status.trackedWorkers.length !== 0 || status.pendingWakeups !== 0
      || status.state !== "idle" || status.settled !== true) throw new Error("Minimal actual empty dependency/worker status refused");
  }

  async minimalThinkingDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "apiEventApproved") throw new Error("Wrong minimal thinking binding");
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
  private async prepare(id: string, scenario: Scenario, role?: RoleName): Promise<Binding> {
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
    } else if (state.sessionName !== binding.name) throw new Error(fixtureMismatch("Canonical scoped name", true, state.sessionName === binding.name));
    const context = await this.get(`/api/session/context?sessionId=${id}`); const resources = record(context.resources); const tools = record(context.tools);
    const active = tools.activeNames;
    const nativeTools = isNativeToolScenario(binding.scenario) && this.control.has(id, 1, "input") ? nativeToolNames(nativeToolPlans[binding.scenario].kind) : undefined;
    const expectedTools = nativeTools ?? (isCompactionScenario(binding.scenario) && binding.scenario !== "branchSummaryRetry" && binding.role === "current" && this.control.has(id, 1, "input") ? ["read"] : ((isMarkdownScenario(binding.scenario)) && this.control.has(id, 2, "input")) ? ["read"] : [...TOOLS]);
    if (context.sessionId !== id || !Array.isArray(active) || active.length !== expectedTools.length || !expectedTools.every(tool => active.includes(tool))) throw new Error([
      fixtureMismatch("Actual active tools count", expectedTools.length, Array.isArray(active) ? active.length : -1),
      fixtureMismatch("Actual active tools membership", true, Array.isArray(active) && expectedTools.every(tool => active.includes(tool))),
      fixtureMismatch("Actual context session", true, context.sessionId === id),
    ].join("; "));
    if (nativeTools) for (const name of nativeTools) {
      const configured = rows(tools.configured).filter(tool => tool.name === name);
      if (configured.length !== 1 || record(configured[0]?.sourceInfo).source !== "builtin" || record(configured[0]?.sourceInfo).path !== `builtin:${name}`) throw new Error("Native tool builtin HTTP provenance refused");
    }

    if ((isMarkdownScenario(binding.scenario) && this.control.has(id, 2, "input"))) {
      const read = rows(tools.configured).filter(tool => tool.name === "read");
      if (read.length !== 1 || record(read[0]?.sourceInfo).source !== "builtin" || record(read[0]?.sourceInfo).path !== "builtin:read") throw new Error("Actual builtin read provenance mismatch");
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
