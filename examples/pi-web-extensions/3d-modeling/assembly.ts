import { constants, type BigIntStats } from "node:fs";
import { open, realpath, lstat } from "node:fs/promises";
import path from "node:path";

export class AssemblyError extends Error {}
export const ASSEMBLY_LIMIT = 128 * 1048576;
export const MANIFEST_LIMIT = 65536;
type Vec3 = [number, number, number];
export interface AssemblyPart {
  id: string; name: string; src: string; color: string;
  assembled: { translation: Vec3; rotation: [number, number, number, number] };
  explode: Vec3;
  group?: string;
  interval: [number, number];
}
export interface AssemblyGroup { id: string; name: string; parent?: string; explode: Vec3; interval: [number, number] }
export interface AssemblyManifest { format: "pi-assembly"; version: 1; units: "mm" | "cm" | "m" | "in"; upAxis: "z" | "y"; parts: AssemblyPart[]; groups?: AssemblyGroup[] }
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AssemblyError("Expected an assembly object.");
  return value as Record<string, unknown>;
};
function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new AssemblyError("Unknown assembly field.");
}
function vector(value: unknown, length: number): number[] {
  if (!Array.isArray(value) || value.length !== length || value.some((n) => typeof n !== "number" || !Number.isFinite(n) || Math.abs(n) > 1e6)) throw new AssemblyError("Invalid assembly transform.");
  return value;
}
function interval(value: unknown): [number, number] {
  const result = vector(value === undefined ? [0, 1] : value, 2) as [number, number];
  if (result[0] < 0 || result[0] >= result[1] || result[1] > 1) throw new AssemblyError("Invalid explosion stage.");
  return result;
}
export function parseAssembly(value: unknown): AssemblyManifest {
  const m = object(value);
  keys(m, ["format", "version", "units", "upAxis", "parts", "groups"]);
  if (m.format !== "pi-assembly" || m.version !== 1 || !["mm", "cm", "m", "in"].includes(String(m.units)) || !["z", "y"].includes(String(m.upAxis))) throw new AssemblyError("Unsupported assembly format, version, units or up axis.");
  if (!Array.isArray(m.parts) || !m.parts.length || m.parts.length > 64) throw new AssemblyError("Assembly must list 1–64 parts.");
  const ids = new Set<string>();
  const groups = new Map<string, AssemblyGroup>();
  if (m.groups !== undefined) {
    if (!Array.isArray(m.groups) || m.groups.length > 64) throw new AssemblyError("Explosion must list at most 64 groups.");
    for (const raw of m.groups) {
      const g = object(raw); keys(g, ["id", "name", "parent", "explode", "interval"]);
      if (typeof g.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(g.id) || ids.has(g.id)) throw new AssemblyError("Invalid or duplicate group id.");
      if (g.parent !== undefined && typeof g.parent !== "string") throw new AssemblyError("Invalid group parent.");
      if (typeof g.name !== "string" || !g.name.trim() || g.name.length > 120) throw new AssemblyError("Invalid group name.");
      if (g.interval === undefined) throw new AssemblyError("Group interval is required.");
      ids.add(g.id);
      groups.set(g.id, { id: g.id, name: g.name, ...(g.parent === undefined ? {} : { parent: g.parent as string }), explode: vector(g.explode, 3) as Vec3, interval: interval(g.interval) });
    }
    for (const group of groups.values()) {
      const seen = new Set<string>(); let current: AssemblyGroup | undefined = group;
      while (current) {
        if (seen.has(current.id)) throw new AssemblyError("Explosion group cycle.");
        seen.add(current.id);
        if (seen.size > 16) throw new AssemblyError("Explosion hierarchy exceeds depth 16.");
        if (current.parent !== undefined && !groups.has(current.parent)) throw new AssemblyError("Missing explosion parent.");
        current = current.parent === undefined ? undefined : groups.get(current.parent);
      }
    }
  }
  const parts: AssemblyPart[] = m.parts.map((value) => {
    const p = object(value);
    keys(p, ["id", "name", "src", "color", "assembled", "explode", "group", "interval"]);
    if (typeof p.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(p.id) || ids.has(p.id)) throw new AssemblyError("Invalid or duplicate part id.");
    ids.add(p.id);
    if (typeof p.name !== "string" || !p.name.trim() || p.name.length > 120) throw new AssemblyError("Invalid part name.");
    // Intentionally no URL decoding: percent, colon, backslash, dot segments,
    // absolute paths and URLs cannot name a resource, even when encoded twice.
    if (typeof p.src !== "string" || p.src.length > 240 || !p.src.split("/").every((segment) => /^[A-Za-z0-9_-][A-Za-z0-9_. -]*$/.test(segment)) || !p.src.toLowerCase().endsWith(".stl")) throw new AssemblyError("Part resources must be plain manifest-relative STL paths.");
    if (typeof p.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(p.color)) throw new AssemblyError("Part color must be #rrggbb.");
    const a = p.assembled === undefined ? {} : object(p.assembled);
    keys(a, ["translation", "rotation"]);
    const translation = vector(a.translation ?? [0, 0, 0], 3) as Vec3;
    const rotation = vector(a.rotation ?? [0, 0, 0, 1], 4) as [number, number, number, number];
    if (Math.abs(Math.hypot(...rotation) - 1) > 1e-6) throw new AssemblyError("Assembly rotations must be unit quaternions [x,y,z,w].");
    const explode = vector(p.explode ?? [0, 0, 0], 3) as Vec3;
    if (p.group !== undefined && (typeof p.group !== "string" || !groups.has(p.group))) throw new AssemblyError("Missing explosion group.");
    return { id: p.id, name: p.name, src: p.src, color: p.color, assembled: { translation, rotation }, explode, interval: interval(p.interval), ...(p.group === undefined ? {} : { group: p.group as string }) };
  });
  return { format: "pi-assembly", version: 1, units: m.units as AssemblyManifest["units"], upAxis: m.upAxis as "z" | "y", parts, ...(m.groups === undefined ? {} : { groups: [...groups.values()] }) };
}
const inside = (root: string, file: string) => file.startsWith(root + path.sep);
const identity = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;

/** Trusted extension derivation, not a general child-file capability. cwd is
 * captured from the registering session. Never resolve the browser artifact URL.
 * Each listed resource is snapshotted through an open descriptor; symlinks in
 * every descendant component are rejected. Concurrent hostile local filesystem
 * writers are outside the trusted-extension threat model, as for core streams. */
export async function deriveAssembly(cwd: string, source: string, destination: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const root = await realpath(path.join(cwd, ".pi/web/artifacts"));
  const selected = await realpath(source);
  // Core may supply a noncanonical spelling through a workspace/root alias.
  // Compare canonical containment; resource symlinks are checked separately below.
  if (!inside(root, selected)) throw new AssemblyError("Assembly source is outside this session's canonical artifacts.");
  const directory = path.dirname(selected);
  const handles: Awaited<ReturnType<typeof open>>[] = [];
  try {
    const manifestFile = await open(selected, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    handles.push(manifestFile);
    const before = await manifestFile.stat({ bigint: true });
    if (!before.isFile() || before.size > MANIFEST_LIMIT) throw new AssemblyError("Assembly manifest exceeds 64 KiB.");
    const manifestBytes = Buffer.alloc(MANIFEST_LIMIT + 1);
    let manifestSize = 0;
    while (manifestSize < manifestBytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await manifestFile.read(manifestBytes, manifestSize, manifestBytes.length - manifestSize, manifestSize);
      if (!bytesRead) break;
      manifestSize += bytesRead;
    }
    if (manifestSize > MANIFEST_LIMIT || BigInt(manifestSize) !== before.size) throw new AssemblyError("Assembly manifest changed or exceeds 64 KiB.");
    let value: unknown;
    try { value = JSON.parse(manifestBytes.subarray(0, manifestSize).toString("utf8")); }
    catch { throw new AssemblyError("Invalid assembly JSON. Check JSON syntax (quoted keys, commas and brackets)."); }
    const manifest = parseAssembly(value);
    let total = 0;
    const snapshots: { handle: Awaited<ReturnType<typeof open>>; stat: BigIntStats; size: number; id: string }[] = [];
    for (const part of manifest.parts) {
      signal.throwIfAborted();
      let file = directory;
      const components = part.src.split("/");
      for (const [index, component] of components.entries()) {
        file = path.join(file, component);
        const stat = await lstat(file).catch(() => { throw new AssemblyError(`Missing assembly part: ${part.id}`); });
        if (stat.isSymbolicLink()) throw new AssemblyError(`Symlink assembly part is not allowed: ${part.id}`);
        if (index === components.length - 1 ? !stat.isFile() : !stat.isDirectory()) throw new AssemblyError(`Assembly part must be a regular file in ordinary directories: ${part.id}`);
      }
      if (!inside(directory, await realpath(file))) throw new AssemblyError("Assembly resource escaped its directory.");
      // O_NONBLOCK prevents a replaced FIFO from hanging open between lstat
      // and descriptor validation. The descriptor must still be a regular file.
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      handles.push(handle);
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile() || !stat.size || stat.size > ASSEMBLY_LIMIT) throw new AssemblyError(`Invalid or oversized assembly part: ${part.id}`);
      total += Number(stat.size);
      if (total > ASSEMBLY_LIMIT - MANIFEST_LIMIT - 4) throw new AssemblyError("Assembly resources exceed the aggregate 128 MiB budget.");
      snapshots.push({ handle, stat, size: Number(stat.size), id: part.id });
    }
    const metadata = Buffer.from(JSON.stringify({ ...manifest, parts: manifest.parts.map((part, i) => ({ ...part, size: snapshots[i].size })) }));
    if (metadata.length > MANIFEST_LIMIT) throw new AssemblyError("Assembly metadata exceeds 64 KiB.");
    const output = await open(destination, "wx");
    handles.push(output);
    const header = Buffer.alloc(4); header.writeUInt32LE(metadata.length);
    await output.writeFile(header); await output.writeFile(metadata);
    const buffer = Buffer.alloc(1024 * 1024);
    for (const snapshot of snapshots) {
      let position = 0;
      while (position < snapshot.size) {
        signal.throwIfAborted();
        const { bytesRead } = await snapshot.handle.read(buffer, 0, Math.min(buffer.length, snapshot.size - position), position);
        if (!bytesRead) throw new AssemblyError(`Assembly part changed: ${snapshot.id}`);
        await output.writeFile(buffer.subarray(0, bytesRead));
        position += bytesRead;
      }
      if (identity(snapshot.stat) !== identity(await snapshot.handle.stat({ bigint: true }))) throw new AssemblyError(`Assembly part changed: ${snapshot.id}`);
    }
    if (identity(before) !== identity(await manifestFile.stat({ bigint: true }))) throw new AssemblyError("Assembly manifest changed; reopen the preview.");
    signal.throwIfAborted();
  } finally {
    await Promise.all(handles.map((handle) => handle.close()));
  }
}
