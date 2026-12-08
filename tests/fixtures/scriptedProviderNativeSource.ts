import { constants, openSync, closeSync, lstatSync, fstatSync, readSync, realpathSync, type BigIntStats } from "node:fs";
import { isAbsolute, normalize, dirname, relative, join, sep } from "node:path";
import { createHash } from "node:crypto";

export interface NativeSourceRoot { readonly path: string; readonly dev: number; readonly ino: number; readonly uid: number; readonly mode: number }
export interface NativeSourceTuple {
  readonly dev: string; readonly ino: string; readonly type: "regular";
  readonly uid: string; readonly gid: string; readonly nlink: string; readonly mode: string; readonly size: string;
  readonly mtimeNs: string; readonly ctimeNs: string;
}
export interface NativeSourceIdentity extends NativeSourceTuple { readonly path: string }
export interface NativeSourceFileStat {
  readonly dev: bigint; readonly ino: bigint; readonly uid: bigint; readonly nlink: bigint; readonly size: bigint; readonly mode: bigint;
  isFile(): boolean; isSymbolicLink(): boolean;
}
export interface NativeSourceStableStat extends NativeSourceFileStat {
  readonly gid: bigint; readonly mtimeNs: bigint; readonly ctimeNs: bigint; readonly atimeNs: bigint;
}
type EvidenceTuple = Readonly<Record<keyof NativeSourceTuple, string>>;
export interface NativeSourceReadEvidence {
  readonly path: string;
  readonly before: EvidenceTuple | "UNAVAILABLE"; readonly opened: EvidenceTuple | "UNAVAILABLE";
  readonly after: EvidenceTuple | "UNAVAILABLE"; readonly named: EvidenceTuple | "UNAVAILABLE";
  readonly atimeNs: Readonly<Record<"before" | "opened" | "after" | "named", string>>;
  readonly firstSha256: string; readonly secondSha256: string;
  readonly diagnosticFailures: readonly string[];
}
export interface NativeSourceObservation {
  readonly identity: NativeSourceIdentity; readonly bytes: Buffer; readonly sha256: string; readonly evidence: NativeSourceReadEvidence;
}
export interface NativeSourceRequest { readonly root: NativeSourceRoot; readonly path: string }
const maximumBytes = 131072n;
const unsigned = /^(?:0|[1-9][0-9]*)$/;
const signed = /^(?:0|-?[1-9][0-9]*)$/;
const stableFields = ["dev", "ino", "uid", "gid", "nlink", "mode", "size", "mtimeNs", "ctimeNs"] as const;
const identityFields = ["path", "dev", "ino", "type", "uid", "gid", "nlink", "mode", "size", "mtimeNs", "ctimeNs"] as const;
function refuse(reason: string): never { throw new Error(`Recovery native source ${reason}`); }
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function canonicalPath(value: unknown): value is string {
  return typeof value === "string" && value.length <= 512 && !/[\p{Cc}]/u.test(value) && isAbsolute(value) && normalize(value) === value;
}
function safeRootNumber(value: number) { return Number.isSafeInteger(value) && value >= 0; }
function assertFile(value: NativeSourceFileStat, uid: number, dev: number, input: boolean): void {
  if (!safeRootNumber(uid) || !safeRootNumber(dev) || !value.isFile() || value.isSymbolicLink()
    || [value.dev, value.ino, value.uid, value.nlink, value.size, value.mode].some(field => typeof field !== "bigint")
    || value.uid !== BigInt(uid) || value.dev !== BigInt(dev) || value.nlink !== 1n || value.size <= 0n || value.size > maximumBytes
    || !(input ? [0o600n] : [0o600n, 0o644n]).includes(value.mode & 0o7777n)) refuse("file bounds");
}
export function assertNativeSessionFileStat(value: NativeSourceFileStat, uid: number, dev: number): void { assertFile(value, uid, dev, false); }
export function assertPrivateRecoveryInputStat(value: NativeSourceFileStat, uid: number, dev: number): void { assertFile(value, uid, dev, true); }
export function assertNativeSourceStableStat(a: NativeSourceStableStat, b: NativeSourceStableStat): void {
  if (!a.isFile() || a.isSymbolicLink() || !b.isFile() || b.isSymbolicLink() || a.nlink !== 1n || b.nlink !== 1n
    || stableFields.some(key => typeof a[key] !== "bigint" || typeof b[key] !== "bigint" || a[key] !== b[key])
    || typeof a.atimeNs !== "bigint" || typeof b.atimeNs !== "bigint") refuse("full stable file tuple mismatch");
  // atime is observed separately, never an unchanged-read requirement.
}
export function assertNativeSourceHashes(first: string, second: string): void {
  if (!/^[a-f0-9]{64}$/.test(first) || !/^[a-f0-9]{64}$/.test(second) || first !== second) refuse("same-FD byte hash mismatch");
}
export function assertNativeSourceIdentity(value: unknown): asserts value is NativeSourceIdentity {
  if (!object(value) || Object.keys(value).length !== identityFields.length || identityFields.some(key => !Object.hasOwn(value, key))
    || !canonicalPath(value.path) || value.type !== "regular") refuse("serialized identity shape");
  for (const key of stableFields) if (typeof value[key] !== "string" || !(key === "mtimeNs" || key === "ctimeNs" ? signed : unsigned).test(value[key] as string)) refuse("serialized native field");
  const mode = BigInt(value.mode as string); const size = BigInt(value.size as string);
  if (value.nlink !== "1" || (mode & 0o170000n) !== 0o100000n || ![0o600n, 0o644n].includes(mode & 0o7777n)
    || size < 1n || size > maximumBytes) refuse("serialized identity policy");
}
export function assertNativeSourceUnchanged(a: NativeSourceIdentity, b: NativeSourceIdentity): void {
  assertNativeSourceIdentity(a); assertNativeSourceIdentity(b);
  if (identityFields.some(key => a[key] !== b[key])) refuse("cross-stage stable identity mismatch");
}
export function assertNativeSourceAppendIdentity(a: NativeSourceIdentity, b: NativeSourceIdentity): void {
  assertNativeSourceIdentity(a); assertNativeSourceIdentity(b);
  if (["path", "dev", "ino", "type", "uid", "gid", "nlink", "mode"].some(key => a[key as keyof NativeSourceIdentity] !== b[key as keyof NativeSourceIdentity])
    || BigInt(b.size) < BigInt(a.size)) refuse("append identity mismatch");
  // Caller must ALSO prove the exact old byte prefix and case-specific suffix.
}

export function isNativeSourceTimestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
// Pinned fixture admission policy, not a universal SDK-ID format. The SDK's rare
// collision UUID fallback remains fail-closed, as it already was in family09.
export function isNativeSourceEntryId(value: unknown): value is string { return typeof value === "string" && /^[a-f0-9]{8}$/.test(value); }
export function assertNativeSourceKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) refuse("unknown entry field");
}
export function assertNativeFreshHeader(value: unknown, sessionId: string, cwd: string): void {
  if (!object(value)) refuse("header object");
  assertNativeSourceKeys(value, ["type", "version", "id", "timestamp", "cwd", "parentSession"]);
  if (value.type !== "session" || value.version !== 3 || value.id !== sessionId || value.cwd !== cwd
    || !isNativeSourceTimestamp(value.timestamp) || value.parentSession !== undefined) refuse("header source/lineage");
}
export interface NativeEntryBase extends Record<string, unknown> { id: string; parentId: string | null; type: string; timestamp: string }
export function assertNativeEntryBase(value: unknown): asserts value is NativeEntryBase {
  if (!object(value) || !isNativeSourceEntryId(value.id) || !(value.parentId === null || isNativeSourceEntryId(value.parentId))
    || typeof value.type !== "string" || !isNativeSourceTimestamp(value.timestamp)) refuse("entry identity/timestamp");
}
export function decodeNativeSourceUtf8(bytes: Uint8Array): string {
  if (bytes.byteLength > Number(maximumBytes)) refuse("UTF-8 byte bound");
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error("Recovery SDK source UTF-8 decoding failed"); } // No content-bearing cause.
}
export function parseNativeSourceLine(line: string, lineNumber: number): unknown {
  if (!Number.isSafeInteger(lineNumber) || lineNumber < 1 || lineNumber > 131073) refuse("JSON line number");
  if (Buffer.byteLength(line, "utf8") > Number(maximumBytes)) refuse("JSON line bound");
  try { return JSON.parse(line) as unknown; }
  catch { throw new Error(`Recovery SDK source JSON decoding failed at line ${lineNumber}`); } // Never retain SyntaxError excerpts.
}
export function parseNativeSessionJsonl(bytes: Uint8Array): readonly unknown[] {
  const text = decodeNativeSourceUtf8(bytes);
  // Match family09's previous default TextDecoder BOM interpretation/trimEnd.
  // This is a parsing view only; bytes, hashes and physical prefix stay exact.
  return (text.startsWith("\uFEFF") ? text.slice(1) : text).trimEnd().split("\n").map((line, index) => parseNativeSourceLine(line, index + 1));
}

/** Fixed top-down owned-root admission. Never inspect personal parent dirs. */
function admitPath(request: NativeSourceRequest, input: boolean): void {
  const { root, path } = request;
  if (!canonicalPath(root.path) || root.mode !== 0o700 || ![root.dev, root.ino, root.uid].every(safeRootNumber)
    || !canonicalPath(path) || !path.startsWith(join(root.path, input ? "workspace" : "agent/sessions") + sep)) refuse("path scope");
  const role = lstatSync(root.path, { bigint: true });
  if (!role.isDirectory() || role.isSymbolicLink() || role.dev !== BigInt(root.dev) || role.ino !== BigInt(root.ino)
    || role.uid !== BigInt(root.uid) || (role.mode & 0o7777n) !== 0o700n || realpathSync(root.path) !== root.path) refuse("root identity");
  let directory = root.path;
  for (const part of relative(root.path, dirname(path)).split(sep).filter(Boolean)) {
    directory = join(directory, part);
    const stat = lstatSync(directory, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== BigInt(root.uid) || stat.dev !== BigInt(root.dev)
      || (stat.mode & 0o022n) !== 0n || realpathSync(directory) !== directory) refuse("ancestor identity");
  }
}

function withNativeFile<T>(request: NativeSourceRequest, input: boolean, validate: (source: NativeSourceObservation) => T): T {
  let before: BigIntStats | undefined; let opened: BigIntStats | undefined; let after: BigIntStats | undefined; let named: BigIntStats | undefined;
  let firstHash: string | undefined; let secondHash: string | undefined; let fd: number | undefined;
  let failed = false; let primary: unknown; let result!: T;
  const diagnosticFailures: string[] = [];
  const tuple = (value: BigIntStats | undefined, stage: string): EvidenceTuple | "UNAVAILABLE" => {
    if (!value) return "UNAVAILABLE";
    const fields: Record<string, string> = {};
    for (const key of stableFields) {
      try { fields[key] = typeof value[key] === "bigint" ? String(value[key]) : "UNAVAILABLE"; }
      catch { fields[key] = "UNAVAILABLE"; }
      if (fields[key] === "UNAVAILABLE") diagnosticFailures.push(`${stage}.${key}:UNAVAILABLE`);
    }
    try { fields.type = value.isSymbolicLink() ? "symlink" : value.isFile() ? "regular" : "nonregular"; }
    catch { fields.type = "UNAVAILABLE"; diagnosticFailures.push(`${stage}.type:UNAVAILABLE`); }
    return Object.freeze(fields) as EvidenceTuple;
  };
  const atime = (value: BigIntStats | undefined, stage: string): string => {
    try { if (typeof value?.atimeNs === "bigint") return String(value.atimeNs); } catch { /* fixed marker below */ }
    if (value) diagnosticFailures.push(`${stage}.atimeNs:UNAVAILABLE`);
    return "UNAVAILABLE";
  };
  const evidence = (): NativeSourceReadEvidence => {
    const tuples = { before: tuple(before, "before"), opened: tuple(opened, "opened"), after: tuple(after, "after"), named: tuple(named, "named") };
    const atimes = { before: atime(before, "before"), opened: atime(opened, "opened"), after: atime(after, "after"), named: atime(named, "named") };
    return Object.freeze({ path: request.path, ...tuples, atimeNs: Object.freeze(atimes), firstSha256: firstHash ?? "UNAVAILABLE", secondSha256: secondHash ?? "UNAVAILABLE", diagnosticFailures: Object.freeze([...diagnosticFailures]) });
  };
  try {
    admitPath(request, input);
    before = lstatSync(request.path, { bigint: true });
    assertFile(before, request.root.uid, request.root.dev, input);
    if (realpathSync(request.path) !== request.path) refuse("canonical file path");
    fd = openSync(request.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    opened = fstatSync(fd, { bigint: true });
    assertFile(opened, request.root.uid, request.root.dev, input);
    assertNativeSourceStableStat(before, opened);
    const readWhole = (): Buffer => {
      const bytes = Buffer.alloc(Number(opened!.size)); let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd!, bytes, offset, bytes.length - offset, offset);
        if (!count) refuse("file truncated");
        offset += count;
      }
      if (readSync(fd!, Buffer.alloc(1), 0, 1, bytes.length) !== 0) refuse("file grew beyond observed bound");
      return bytes;
    };
    const bytes = readWhole(); firstHash = createHash("sha256").update(bytes).digest("hex");
    const second = readWhole(); secondHash = createHash("sha256").update(second).digest("hex");
    after = fstatSync(fd, { bigint: true });
    admitPath(request, input); // Re-admit before inspecting the named leaf.
    named = lstatSync(request.path, { bigint: true });
    assertFile(after, request.root.uid, request.root.dev, input); assertFile(named, request.root.uid, request.root.dev, input);
    assertNativeSourceStableStat(opened, after); assertNativeSourceStableStat(after, named);
    if (realpathSync(request.path) !== request.path) refuse("canonical file changed");
    assertNativeSourceHashes(firstHash, secondHash);
    const observed = evidence();
    if (observed.opened === "UNAVAILABLE") refuse("missing opened identity");
    const identity = Object.freeze({ path: request.path, ...observed.opened });
    assertNativeSourceIdentity(identity);
    // Trusted synchronous fixture callback, NOT a security sandbox. It must not
    // mutate source bytes; no FD is exposed and no asynchronous work is owned.
    result = validate(Object.freeze({ identity, bytes, sha256: firstHash, evidence: observed }));
    if (result !== null && (typeof result === "object" || typeof result === "function") && typeof (result as { then?: unknown }).then === "function") refuse("validation must be synchronous");
  } catch (error) {
    // A family callback must use the safe parser, but never let a remaining
    // native JSON SyntaxError leak source excerpts through the private cause.
    failed = true; primary = error instanceof SyntaxError ? new Error("Recovery SDK source JSON decoding failed") : error;
    if (fd !== undefined && !after) try { after = fstatSync(fd, { bigint: true }); } catch { diagnosticFailures.push("after:UNAVAILABLE"); }
    if (!named) try { admitPath(request, input); named = lstatSync(request.path, { bigint: true }); } catch { diagnosticFailures.push("named:UNAVAILABLE"); }
  } finally {
    if (fd !== undefined) {
      const closing = fd; fd = undefined; // Exactly one close attempt, even if it throws.
      try { closeSync(closing); } catch (error) {
        primary = failed ? new AggregateError([primary, error], "Recovery reader primary/FD close failures", { cause: primary }) : error;
        failed = true;
      }
    }
  }
  if (failed) throw new Error(`Recovery private FD observation failed: ${JSON.stringify(evidence())}`, { cause: primary });
  return result;
}

export function withNativeSessionSource<T>(request: NativeSourceRequest, validate: (source: NativeSourceObservation) => T): T {
  return withNativeFile(request, false, validate);
}
export function withPrivateRecoveryInput<T>(request: NativeSourceRequest, validate: (source: NativeSourceObservation) => T): T {
  return withNativeFile(request, true, validate);
}
