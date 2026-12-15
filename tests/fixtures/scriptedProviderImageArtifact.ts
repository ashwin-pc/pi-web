import { createHash } from "node:crypto";
import { closeSync,constants,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,readSync,realpathSync,writeFileSync } from "node:fs";
import { join } from "node:path";
type OwnedArtifactFiles = "visual";
function ownedArtifactFiles(profile: OwnedArtifactFiles) {
  if (profile !== "visual") throw new Error("Unknown finite owned file profile");
  const source = new URL("./showcase-artifact.jpg", import.meta.url); const before = lstatSync(source);
  if (!before.isFile() || before.isSymbolicLink() || before.size > 1024 * 1024 || before.nlink !== 1) throw new Error("Original visual JPG source refused");
  const bytes = readFileSync(source); const after = lstatSync(source);
  if (bytes.length !== before.size || after.dev !== before.dev || after.ino !== before.ino || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error("Original visual JPG changed");
  return [{ name: "e2e-test.jpg", bytes }];
}
export interface ImageArtifactIdentity { readonly dev: number; readonly ino: number; readonly uid: number; readonly size: number; readonly sha256: string }
export interface ImageArtifactOwnership { readonly directories: readonly ImageArtifactIdentity[]; readonly files: readonly ImageArtifactIdentity[] }
export function assertImageArtifactIdentity(actual: ImageArtifactIdentity, expected: ImageArtifactIdentity): void {
  if (["dev", "ino", "uid", "size", "sha256"].some(key => actual[key as keyof ImageArtifactIdentity] !== expected[key as keyof ImageArtifactIdentity])) throw new Error("Original image artifact identity/bytes changed");
}
function directories(workspace: string, uid: number): ImageArtifactIdentity[] {
  const result: ImageArtifactIdentity[] = [];
  for (const path of [workspace, join(workspace, ".pi"), join(workspace, ".pi/web"), join(workspace, ".pi/web/artifacts")]) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path || stat.uid !== uid || (stat.mode & 0o022) !== 0
      || (result.length && stat.dev !== result[0]!.dev)) throw new Error("Owned image artifact ancestor refused");
    // Directory size changes with file insertion; only stable physical identity is retained.
    result.push({ dev: stat.dev, ino: stat.ino, uid: stat.uid, size: 0, sha256: "directory" });
  }
  return result;
}
export function inspectImageArtifacts(workspace: string, uid: number, expected?: ImageArtifactOwnership, profile: OwnedArtifactFiles = "visual"): ImageArtifactOwnership {
  const parents = directories(workspace, uid); const files: ImageArtifactIdentity[] = [];
  for (const item of ownedArtifactFiles(profile)) {
    const path = join(workspace, ".pi/web/artifacts", item.name); const before = lstatSync(path);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || before.isSymbolicLink() || realpathSync(path) !== path || opened.uid !== uid || opened.dev !== parents[0]!.dev || opened.nlink !== 1
        || (opened.mode & 0o777) !== 0o600 || opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== item.bytes.length) throw new Error("Owned image artifact file refused");
      const bytes = Buffer.alloc(item.bytes.length); let offset = 0;
      while (offset < bytes.length) { const count = readSync(fd, bytes, offset, bytes.length - offset, offset); if (!count) throw new Error("Truncated image artifact"); offset += count; }
      const after = fstatSync(fd); const named = lstatSync(path);
      if (!bytes.equals(item.bytes) || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs
        || after.mode !== opened.mode || after.uid !== opened.uid || after.nlink !== 1
        || named.isSymbolicLink() || named.ino !== opened.ino || named.dev !== opened.dev || named.nlink !== 1 || named.mode !== opened.mode || named.uid !== uid || named.size !== opened.size) throw new Error("Image artifact changed during observation");
      files.push({ dev: opened.dev, ino: opened.ino, uid, size: opened.size, sha256: createHash("sha256").update(bytes).digest("hex") });
    } finally { closeSync(fd); }
  }
  const afterParents = directories(workspace, uid);
  parents.forEach((value, index) => assertImageArtifactIdentity(afterParents[index]!, value));
  if (expected) {
    if (expected.directories.length !== parents.length || expected.files.length !== files.length) throw new Error("Image artifact ownership cardinality changed");
    parents.forEach((value, index) => assertImageArtifactIdentity(value, expected.directories[index]!));
    files.forEach((value, index) => assertImageArtifactIdentity(value, expected.files[index]!));
  }
  return Object.freeze({ directories: Object.freeze(parents), files: Object.freeze(files) });
}
export function prepareImageArtifacts(workspace: string, uid: number, profile: OwnedArtifactFiles = "visual"): ImageArtifactOwnership {
  const parent = lstatSync(workspace);
  if (!parent.isDirectory() || parent.isSymbolicLink() || realpathSync(workspace) !== workspace || parent.uid !== uid || (parent.mode & 0o777) !== 0o700) throw new Error("Owned image workspace refused");
  for (const path of [join(workspace, ".pi"), join(workspace, ".pi/web")]) {
    try { mkdirSync(path, { mode: 0o700 }); } catch (error) { if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error; }
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path || stat.uid !== uid || stat.dev !== parent.dev || (stat.mode & 0o022) !== 0) throw new Error("Owned image setup ancestor refused");
  }
  // Composer's real UI upload will add a UUID child, not mutate the already
  // captured .pi/web directory by creating its attachments sibling later.
  mkdirSync(join(workspace, ".pi/web/artifacts"), { mode: 0o700 }); // Exclusive, never adopt an existing artifact directory.
  for (const item of ownedArtifactFiles(profile)) writeFileSync(join(workspace, ".pi/web/artifacts", item.name), item.bytes, { flag: "wx", mode: 0o600 });
  return inspectImageArtifacts(workspace, uid, undefined, profile);
}
/** Public SDK SystemMessage shape only; resource closure supplies instruction provenance. */
export function assertImageArtifactSystem(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Image artifact system metadata refused");
  const raw = value as Record<string, unknown>;
  if (raw.role !== "system" || typeof raw.timestamp !== "number" || !Number.isFinite(raw.timestamp)
    || Object.keys(raw).some(key => !["role", "content", "sections", "toolsAdded", "toolsRemoved", "timestamp"].includes(key))) throw new Error("Image artifact system source shape refused");
  if (typeof raw.content !== "string" && (!Array.isArray(raw.content) || raw.content.some(part => !part || typeof part !== "object" || part.type !== "text" || typeof part.text !== "string"))) throw new Error("Image artifact system content refused");
  if (raw.sections !== undefined && (!raw.sections || typeof raw.sections !== "object" || Array.isArray(raw.sections)
    || Object.values(raw.sections).some(item => item !== null && typeof item !== "string"))) throw new Error("Image artifact system sections refused");
  for (const field of ["toolsAdded", "toolsRemoved"] as const) {
    const tools = raw[field];
    if (tools !== undefined && (!Array.isArray(tools) || tools.length > 32 || tools.some(tool => !tool || typeof tool !== "object" || typeof tool.name !== "string"))) throw new Error("Image artifact system tool provenance refused");
  }
}
