import { describe, expect, it } from "vitest";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { assertScriptedBundledResources, assertScriptedContextAncestors, scriptedHostLaunchPaths, type RoleRootReceipt } from "./fixtures/scriptedProviderHostApp.js";
import { scriptedProjectRoot, type SourceSnapshot } from "./fixtures/scriptedProviderSourceEvidence.js";

// Rootless policy units: explicit synthetic filesystem observations, no app,
// process, files, ambient HOME probes or canonical provider-root allocations.
const source = { root: scriptedProjectRoot };
const role: RoleRootReceipt = { path: resolve("/owned-temp/role"), dev: 1, ino: 10, uid: 501, mode: 0o700 };
const workspace: RoleRootReceipt = { ...role, path: join(role.path, "workspace"), ino: 11 };
const physical = { canonicalPath: workspace.path, isDirectory: true, isSymbolicLink: false };
function bundle(): SourceSnapshot {
  return { root: scriptedProjectRoot, head: "0".repeat(40), digest: "0".repeat(64), entries: [
    { path: "AGENTS.md", mode: "0600", bytes: 1, sha256: "d1f334f3a45e27d49b1d0d72a9d2e1032f48f00ceada451d6a361dd1397bfd0e" },
    { path: ".pi/extensions/auto-session-name.ts", mode: "0600", bytes: 1, sha256: "a06a1f5f652288307214d7b01b36588b6647b988ca9ad434832f2070e0edbff6" },
  ] };
}

describe("scripted Host actual resource scope and launch policy (rootless)", () => {
  it("launches from the owned workspace while entrypoints/config remain absolute trusted source paths", () => {
    const launch = scriptedHostLaunchPaths(scriptedProjectRoot, role, workspace, physical);
    expect(launch).toEqual({ cwd: workspace.path, server: join(scriptedProjectRoot, "server.ts"),
      loader: join(scriptedProjectRoot, "node_modules/tsx/dist/loader.mjs"), tsconfig: join(scriptedProjectRoot, "tsconfig.json") });
    expect(Object.values(launch).every(isAbsolute)).toBe(true);
    expect(launch.cwd).not.toBe(scriptedProjectRoot);
    expect(() => scriptedHostLaunchPaths(resolve("/foreign-source"), role, workspace, physical)).toThrow("Owned workspace launch identity refused");
  });
  it("unrelated checkout ancestors are not execution context ONLY when actual cwd is elsewhere", () => {
    const checkout = resolve("/checkout-home/project"); const resources = new Set([join(dirname(checkout), ".pi")]);
    const exists = (path: string) => resources.has(path);
    expect(() => assertScriptedContextAncestors(workspace.path, { root: checkout }, exists)).not.toThrow();
    expect(() => assertScriptedContextAncestors(checkout, { root: checkout }, exists)).toThrow("Unknown context/resource ancestor");
  });
  it("rejects EVERY unknown context/resource name on actual workspace ancestry, including case variants", () => {
    for (const name of ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD", ".agents", ".pi"]) {
      const resources = new Set([join(role.path, name)]);
      expect(() => assertScriptedContextAncestors(workspace.path, source, path => resources.has(path))).toThrow("Unknown context/resource ancestor");
    }
  });
  it("keeps actual temporary ancestry and private-agent context fail closed without a HOME/CI exemption", () => {
    const temporaryResource = join(dirname(role.path), ".agents");
    expect(() => assertScriptedContextAncestors(workspace.path, source, path => path === temporaryResource)).toThrow();
    const agent = join(role.path, "agent");
    expect(() => assertScriptedContextAncestors(agent, source, path => path === join(agent, "AGENTS.override.md"))).toThrow();
  });
  it("rejects foreign/non-owned/nonprivate/nonphysical workspace metadata before launch", () => {
    for (const bad of [{ ...workspace, path: join(role.path, "other") }, { ...workspace, mode: 0o755 },
      { ...workspace, uid: 0 }, { ...workspace, dev: 2 }, { ...workspace, ino: NaN }]) {
      expect(() => scriptedHostLaunchPaths(scriptedProjectRoot, role, bad, physical)).toThrow();
    }
    for (const bad of [{ ...physical, isDirectory: false }, { ...physical, isSymbolicLink: true }, { ...physical, canonicalPath: resolve("/aliased/workspace") }]) {
      expect(() => scriptedHostLaunchPaths(scriptedProjectRoot, role, workspace, bad)).toThrow();
    }
  });
  it("still requires BOTH exact source instruction/extension hashes", () => {
    expect(() => assertScriptedBundledResources(bundle(), ["auto-session-name.ts"])).not.toThrow();
    for (const index of [0, 1]) {
      const original = bundle(); const changed = { ...original, entries: original.entries.map((entry, i) => i === index ? { ...entry, sha256: "f".repeat(64) } : entry) };
      expect(() => assertScriptedBundledResources(changed, ["auto-session-name.ts"])).toThrow("Known source instruction/extension admission changed");
    }
    expect(() => assertScriptedBundledResources({ ...bundle(), entries: [] }, ["auto-session-name.ts"])).toThrow();
  });
  it("does not widen bundled resource membership or directory names", () => {
    const original = bundle(); const changed = { ...original, entries: [...original.entries, { path: ".pi/extensions/unknown.ts", mode: "0600", bytes: 1, sha256: "f".repeat(64) }] };
    expect(() => assertScriptedBundledResources(changed, ["auto-session-name.ts"])).toThrow("Unexpected bundled source resource");
    expect(() => assertScriptedBundledResources(bundle(), ["auto-session-name.ts", "unknown.ts"])).toThrow("Unexpected bundled source resource");
  });
  it("reports only the fixed candidate basename/depth, never the resource path/content", () => {
    expect(() => assertScriptedContextAncestors(workspace.path, source, path => path === join(workspace.path, ".pi")))
      .toThrow("Unknown context/resource ancestor; refusing app allocation (.pi; depth=0)");
  });
});
