import { describe, expect, it } from "vitest";
import { isAbsolute, join, resolve } from "node:path";
import { assertScriptedBundledResources, assertScriptedContextAncestors, observerToolCandidates, observerTargetAllowed, resolveObserverToolPath, scriptedHostLaunchPaths, type RoleRootReceipt } from "./fixtures/scriptedProviderHostApp.js";
import { scriptedProjectRoot } from "./fixtures/scriptedProviderSourceEvidence.js";

// Pure policy units: synthetic observations only; no executable probing.
const source = { root: scriptedProjectRoot };
const role: RoleRootReceipt = { path: resolve("/owned-temp/role"), dev: 1, ino: 10, uid: 501, mode: 0o700 };
const workspace: RoleRootReceipt = { ...role, path: join(role.path, "workspace"), ino: 11 };
const physical = { canonicalPath: workspace.path, isDirectory: true, isSymbolicLink: false };

describe("scripted Host actual resource scope and launch policy (rootless)", () => {
  it("launches from the owned workspace with absolute checkout entrypoints", () => {
    const launch = scriptedHostLaunchPaths(scriptedProjectRoot, role, workspace, physical);
    expect(launch).toEqual({ cwd: workspace.path, server: join(scriptedProjectRoot, "server.ts"),
      loader: join(scriptedProjectRoot, "node_modules/tsx/dist/loader.mjs"), tsconfig: join(scriptedProjectRoot, "tsconfig.json") });
    expect(Object.values(launch).every(isAbsolute)).toBe(true);
    expect(() => scriptedHostLaunchPaths(resolve("/foreign-source"), role, workspace, physical)).toThrow();
  });
  it("allows harmless .agents/.pi directory names, not auto-loaded resources", () => {
    const cwd = "/tmp/.agents/checkouts/clean/workspace";
    expect(() => assertScriptedContextAncestors(cwd, path => path === "/tmp/.agents" || path === "/tmp/.pi")).not.toThrow();
    for (const resource of ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD", ".agents/skills", ".pi/extensions", ".pi/web/extensions", ".pi/skills", ".pi/prompts", ".pi/themes", ".pi/settings.json", ".pi/SYSTEM.md", ".pi/APPEND_SYSTEM.md"]) {
      expect(() => assertScriptedContextAncestors(cwd, path => path === join("/tmp", resource))).toThrow("Unknown context/resource ancestor");
    }
  });
  it("does not exempt checkout or private-agent context, and ignores unrelated paths", () => {
    expect(() => assertScriptedContextAncestors(source.root, path => path === join(source.root, "AGENTS.md"))).toThrow();
    expect(() => assertScriptedContextAncestors(workspace.path, path => path === "/unrelated/.agents/skills")).not.toThrow();
    const agent = join(role.path, "agent");
    expect(() => assertScriptedContextAncestors(agent, path => path === join(agent, "AGENTS.override.md"))).toThrow();
  });
  it("rejects foreign/nonprivate/nonphysical workspace metadata", () => {
    for (const bad of [{ ...workspace, path: join(role.path, "other") }, { ...workspace, mode: 0o755 },
      { ...workspace, uid: 0 }, { ...workspace, dev: 2 }, { ...workspace, ino: NaN }]) {
      expect(() => scriptedHostLaunchPaths(scriptedProjectRoot, role, bad, physical)).toThrow();
    }
    for (const bad of [{ ...physical, isDirectory: false }, { ...physical, isSymbolicLink: true }, { ...physical, canonicalPath: resolve("/aliased/workspace") }]) {
      expect(() => scriptedHostLaunchPaths(scriptedProjectRoot, role, workspace, bad)).toThrow();
    }
  });
  it("keeps bundled extension membership without pinning source bytes", () => {
    expect(() => assertScriptedBundledResources(["auto-session-name.ts"])).not.toThrow();
    expect(() => assertScriptedBundledResources([])).toThrow();
    expect(() => assertScriptedBundledResources(["auto-session-name.ts", "unknown.ts"])).toThrow();
  });
  it("reports only resource kind/depth, not private paths", () => {
    expect(() => assertScriptedContextAncestors(workspace.path, path => path === join(workspace.path, ".agents/skills")))
      .toThrow("Unknown context/resource ancestor; refusing app allocation (.agents/skills; depth=0)");
  });
});

describe("trusted observer installation policy (no execution)", () => {
  it("supports both normal Linux lsof layouts and Darwin's system installation", () => {
    expect(observerToolCandidates("lsof", "linux")).toEqual(["/usr/bin/lsof", "/usr/sbin/lsof"]);
    expect(observerToolCandidates("lsof", "darwin")).toEqual(["/usr/sbin/lsof"]);
    for (const path of observerToolCandidates("lsof", "linux")) expect(observerTargetAllowed("lsof", "linux", path)).toBe(true);
    expect(observerTargetAllowed("lsof", "darwin", "/usr/sbin/lsof")).toBe(true);
    expect(() => observerToolCandidates("lsof", "win32" as never)).toThrow("Unsupported observer platform");
  });
  it("resolves only safe absolute candidates and explains missing/denied installations", () => {
    expect(resolveObserverToolPath("lsof", "linux", path => path === "/usr/sbin/lsof" ? path : undefined)).toBe("/usr/sbin/lsof");
    expect(resolveObserverToolPath("lsof", "linux", () => "/usr/sbin/lsof")).toBe("/usr/sbin/lsof");
    expect(resolveObserverToolPath("lsof", "darwin", path => path)).toBe("/usr/sbin/lsof");
    expect(() => resolveObserverToolPath("lsof", "linux", () => undefined)).toThrow("checked /usr/bin/lsof, /usr/sbin/lsof. Install lsof");
    expect(() => resolveObserverToolPath("lsof", "linux", () => "/tmp/foreign-lsof")).toThrow("outside trusted system installations");
    const denied = new Error("EACCES");
    expect(() => resolveObserverToolPath("lsof", "linux", () => { throw denied; })).toThrow(denied);
  });
  it("refuses relative/PATH/CWD and foreign canonical symlink targets", () => {
    for (const path of ["lsof", "./lsof", "/tmp/lsof", "/usr/local/bin/lsof", "/usr/bin/../sbin/lsof", "/usr/bin/lsof/evil", "/usr/sbin/lsof2"]) {
      expect(observerTargetAllowed("lsof", "linux", path)).toBe(false);
    }
    expect(observerTargetAllowed("lsof", "darwin", "/usr/bin/lsof")).toBe(false);
    expect(observerTargetAllowed("pgrep", "linux", "/usr/sbin/lsof")).toBe(false);
    expect(observerTargetAllowed("python", "linux", "/usr/bin/python3.12")).toBe(true);
    expect(observerTargetAllowed("python", "linux", "/tmp/python3.12")).toBe(false);
  });
});
