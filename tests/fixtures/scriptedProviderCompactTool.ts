import { constants, openSync, closeSync, fstatSync, lstatSync, readSync, realpathSync, type Stats } from "node:fs";
import { join } from "node:path";
export const compactToolRead = Object.freeze({ path: "src/some/file", contents: "file contents here" });
export const compactToolPlan = Object.freeze({ uiInput: "use tool", wireInput: "use tool", input: "use tool", final: "Done reading.", requests: 2 });
export interface CompactToolIdentity { readonly directories: readonly string[]; readonly file: string }
function identity(stat: Stats): string { return [stat.dev, stat.ino, stat.uid, stat.mode & 0o7777, stat.nlink, stat.size, stat.mtimeMs, stat.ctimeMs].join(":"); }
/** Fixed owned path only. Cooperative FD stability proof, not a filesystem sandbox/atomic SDK-read claim. */
export function inspectCompactToolFile(workspace: string, uid: number, expected?: CompactToolIdentity): CompactToolIdentity {
  const paths = [workspace, join(workspace, "src"), join(workspace, "src", "some")];
  const handles: { path: string; fd: number; key: string }[] = [];
  let primary: unknown;
  try {
    for (const path of paths) {
      const before = lstatSync(path);
      if (!before.isDirectory() || before.isSymbolicLink() || before.uid !== uid || (before.mode & 0o7777) !== 0o700 || realpathSync(path) !== path) throw new Error("Compact owned directory refused");
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
      handles.push({ path, fd, key: identity(before) }); const opened = fstatSync(fd);
      if (!opened.isDirectory() || identity(opened) !== identity(before) || opened.dev !== fstatSync(handles[0]!.fd).dev) throw new Error("Compact owned directory FD mismatch");
    }
    const path = join(workspace, compactToolRead.path); const before = lstatSync(path);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let filePrimary: unknown;
    try {
      const opened = fstatSync(fd); const key = identity(opened);
      if (!opened.isFile() || before.isSymbolicLink() || identity(before) !== key || opened.uid !== uid || opened.dev !== fstatSync(handles[0]!.fd).dev || opened.nlink !== 1
        || (opened.mode & 0o7777) !== 0o600 || opened.size !== Buffer.byteLength(compactToolRead.contents)) throw new Error("Compact owned read file refused");
      const bytes = Buffer.alloc(opened.size); let offset = 0;
      while (offset < bytes.length) { const count = readSync(fd, bytes, offset, bytes.length - offset, offset); if (!count) throw new Error("Compact read truncated"); offset += count; }
      if (!bytes.equals(Buffer.from(compactToolRead.contents)) || identity(fstatSync(fd)) !== key || identity(lstatSync(path)) !== key) throw new Error("Compact read bytes/identity changed");
      for (const handle of handles) if (identity(fstatSync(handle.fd)) !== handle.key || identity(lstatSync(handle.path)) !== handle.key || realpathSync(handle.path) !== handle.path) throw new Error("Compact read parent changed");
      const result = Object.freeze({ directories: Object.freeze(handles.map(handle => handle.key)), file: key });
      if (expected && (expected.file !== result.file || JSON.stringify(expected.directories) !== JSON.stringify(result.directories))) throw new Error("Compact read ownership changed");
      return result;
    } catch (error) { filePrimary = error; throw error; }
    finally { try { closeSync(fd); } catch (cleanup) { throw new AggregateError(filePrimary === undefined ? [cleanup] : [filePrimary, cleanup], "Compact file FD cleanup failed", { cause: filePrimary ?? cleanup }); } }
  } catch (error) { primary = error; throw error; }
  finally {
    const cleanup: unknown[] = [];
    for (const handle of handles.reverse()) { try { closeSync(handle.fd); } catch (error) { cleanup.push(error); } }
    if (cleanup.length) throw new AggregateError(primary === undefined ? cleanup : [primary, ...cleanup], "Compact directory FD cleanup failed", { cause: primary ?? cleanup[0] });
  }
}
