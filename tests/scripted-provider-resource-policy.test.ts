import { isAbsolute,join,resolve } from "node:path";
import { describe,expect,it } from "vitest";
import { assertScriptedBundledResources,assertScriptedContextAncestors,executablePermissionMask,executableRefusalDetails,observerTargetAllowed,observerToolCandidates,parseRootHandles,resolveObserverToolPath,rootHandleObserverArguments,scriptedHostLaunchPaths,type RoleRootReceipt } from "./fixtures/scriptedProviderHostApp.js";
import { fixtureDisabledBuiltinExtensions } from "./fixtures/scriptedProviderRuntime.js";
import { scriptedProjectRoot } from "./fixtures/scriptedProviderSourceEvidence.js";
import { sanitizedFixtureStack } from "./helpers/fixtureDiagnostics.js";

// Pure policy units: synthetic observations only; no executable probing.
const source = { root: scriptedProjectRoot };
const role: RoleRootReceipt = { path: resolve("/owned-temp/role"), dev: 1, ino: 10, uid: 501, mode: 0o700 };
const workspace: RoleRootReceipt = { ...role, path: join(role.path, "workspace"), ino: 11 };
const physical = { canonicalPath: workspace.path, isDirectory: true, isSymbolicLink: false };

describe("scripted Host actual resource scope and launch policy (rootless)", () => {
  it("disables only the three application-default builtins through normal isolated SDK settings", () => {
    expect(fixtureDisabledBuiltinExtensions).toEqual(["-builtin:codemode", "-builtin:tool-search", "-builtin:mcp"]);
    expect(Object.isFrozen(fixtureDisabledBuiltinExtensions)).toBe(true);
    expect(fixtureDisabledBuiltinExtensions.some(value => value.includes("*"))).toBe(false);
  });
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
  it("requests both PID and FD fields required by the root-handle parser", () => {
    expect(rootHandleObserverArguments("/owned/private-role")).toEqual(["-nP", "-a", "+D", "/owned/private-role", "-F", "pf"]);
    const result = { status: 0, signal: null, stdout: "p123\nf7\n", stderr: "" };
    expect(parseRootHandles(result)).toEqual({ empty: false, files: [{ pid: 123, fd: "7" }] });
    expect(() => parseRootHandles({ ...result, stdout: "p123\n" })).toThrow("Missing mandatory lsof file record");
    expect(parseRootHandles({ ...result, status: 1, stdout: "" })).toEqual({ empty: true, files: [] });
    for (const path of ["", "relative-role", "/owned/\0role", `/${"x".repeat(4096)}`]) expect(() => rootHandleObserverArguments(path)).toThrow("Invalid owned observer root");
  });
  it("relaxes write bits only for the exact already-running Node path", () => {
    const node = "/trusted/runtime/bin/node";
    expect(executablePermissionMask(node, node)).toBe(0o6000n);
    for (const path of ["/trusted/runtime/bin/other-node", "/usr/bin/python3", "/usr/bin/pgrep", "/usr/sbin/lsof"]) {
      expect(executablePermissionMask(path, node)).toBe(0o6022n);
      expect(0o100777n & executablePermissionMask(path, node)).toBe(0o22n);
    }
    for (const mode of [0o100755n, 0o100775n, 0o100757n, 0o100777n]) expect(mode & executablePermissionMask(node, node)).toBe(0n);
    for (const path of ["", "node", "relative/node", "/trusted/\0node"]) {
      expect(() => executablePermissionMask(path, node)).toThrow("Canonical executable paths required");
      expect(() => executablePermissionMask(node, path)).toThrow("Canonical executable paths required");
    }
  });
  it("retains set-ID refusal and type/size/execute diagnostics for the trusted current runtime", () => {
    const mask = executablePermissionMask("/trusted/node", "/trusted/node");
    for (const [mode, forbidden] of [[0o104777n, "4000"], [0o102777n, "2000"]] as const) {
      expect(executableRefusalDetails({ size: 100n, mode }, mask)).toContain(`forbiddenBitsOctal=${forbidden}`);
    }
    const writable = executableRefusalDetails({ size: 167772161n, mode: 0o100777n }, mask);
    expect(writable).toContain("permissionOctal=0777; forbiddenBitsOctal=0000");
    expect(writable).toContain("sizeBytes=167772161; limitBytes=167772160");
    expect(executableRefusalDetails({ size: 100n, mode: 0o100666n }, mask)).toContain("hasExecuteBit; expected=true, actual=false");
    expect(executableRefusalDetails({ size: 100n, mode: 0o040777n }, mask)).toContain("regularFile; expected=true, actual=false");
    expect(executableRefusalDetails({ size: 100n, mode: 0o120777n }, mask)).toContain("symbolicLink; expected=false, actual=true");
  });
  it("projects each executable refusal fact from synthetic stat values without admitting or probing a binary", () => {
    const valid = { size: 126891984n, mode: 0o100755n };
    const text = executableRefusalDetails(valid);
    expect(text).toContain("regularFile; expected=true, actual=true");
    expect(text).toContain("symbolicLink; expected=false, actual=false");
    expect(text).toContain("sizeBytes=126891984; limitBytes=167772160");
    expect(text).toContain("hasExecuteBit; expected=true, actual=true");
    expect(text).toContain("permissionOctal=0755; forbiddenBitsOctal=0000");
    expect(executableRefusalDetails({ ...valid, mode: 0o040755n })).toContain("regularFile; expected=true, actual=false");
    expect(executableRefusalDetails({ ...valid, mode: 0o120755n })).toContain("symbolicLink; expected=false, actual=true");
    expect(executableRefusalDetails({ ...valid, mode: 0o100644n })).toContain("hasExecuteBit; expected=true, actual=false");
    for (const [mode, forbidden] of [[0o100775n, "0020"], [0o100757n, "0002"], [0o104755n, "4000"], [0o102755n, "2000"]] as const) {
      expect(executableRefusalDetails({ ...valid, mode })).toContain(`forbiddenBitsOctal=${forbidden}`);
    }
    for (const size of [0n, 1n, 167772160n, 167772161n]) {
      expect(executableRefusalDetails({ ...valid, size })).toContain(`sizeBytes=${size}; limitBytes=167772160`);
    }
  });
  it("keeps refusal details scalar/bounded and visible through canonical failure formatting", () => {
    const facts = { size: 167772161n, mode: 0o100775n, path: "/private/secret-node", env: "PRIVATE_TOKEN=secret", prompt: "private prompt" };
    const details = executableRefusalDetails(facts);
    const error = new Error(`Executable type/size/mode refused; ${details}`);
    expect(error.message.startsWith("Executable type/size/mode refused;")).toBe(true);
    expect(Buffer.byteLength(error.message)).toBeLessThan(512);
    const publicText = sanitizedFixtureStack(error.toString());
    for (const value of ["sizeBytes=167772161", "limitBytes=167772160", "permissionOctal=0775", "forbiddenBitsOctal=0020"]) expect(publicText).toContain(value);
    for (const privateValue of [facts.path, facts.env, facts.prompt, "secret"]) expect(details + publicText).not.toContain(privateValue);
    const excessive = executableRefusalDetails({ size: 10n ** 30n, mode: 0o100755n });
    expect(excessive).toContain("sizeBytes=out-of-range"); expect(Buffer.byteLength(excessive)).toBeLessThan(512);
  });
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
