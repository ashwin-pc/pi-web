import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { fixtureChannels, fixtureMismatch, sanitizedFixtureStack } from "./helpers/fixtureDiagnostics.js";
import { scriptedProjectRoot } from "./fixtures/scriptedProviderSourceEvidence.js";

describe("public fixture diagnostic projection", () => {
  it("retains error class/code and actionable aliased stack sites, never message payload", () => {
    const result = sanitizedFixtureStack(`TypeError: private prompt Authorization: Bearer secret\n    at handler (${join(scriptedProjectRoot, "server/session/service.ts")}:123:4)\n    at ${join(scriptedProjectRoot, "server.ts")}:42:9\n    at run (/home/private-user/config-secret.ts:9:2)\n    at processTicksAndRejections (node:internal/process/task_queues:95:5)\nError: EACCES private-path`);
    expect(result).toContain("TypeError: private [private payload omitted:");
    expect(result).toContain("<project>/server/session/service.ts:123:4");
    expect(result).toContain("<project>/server.ts:42:9");
    expect(result).toContain("<external>:9:2");
    expect(result).toContain("node:internal/process/task_queues:95:5");
    expect(result).toContain("Error [EACCES]: EACCES");
    for (const secret of ["private prompt", "Authorization", "secret", "private-user", scriptedProjectRoot, "handler"]) expect(result).not.toContain(secret);
  });
  it("drops unstructured stdout, env, credentials, raw context, URLs and source excerpts", () => {
    const raw = 'cookie=private-cookie\nTOKEN=private-env\n{"messages":["private-prompt"]}\nhttps://user:password@host/path\nBearer piw_private\nthrow new Error("private-source")';
    const result = fixtureChannels(raw, raw);
    for (const secret of ["private-cookie", "private-env", "private-prompt", "password", "piw_private", "private-source"]) expect(result).not.toContain(secret);
    expect(result).toContain("stdout (sanitized)"); expect(result).toContain("stderr (sanitized)");
  });
  it("bounds large/partial captures and refuses private/artifact/dependency path names", () => {
    const raw = `Error: ${"secret".repeat(10000)}\n` + [".pi/web/artifacts/prompt.ts", "node_modules/private-package/index.js", "tests/../private.ts"].map(path => `    at run (${join(scriptedProjectRoot, path)}:1:2)`).join("\n");
    const result = sanitizedFixtureStack(raw);
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(8192);
    expect(result).not.toContain("secret"); expect(result).not.toContain("private-package"); expect(result).not.toContain("prompt.ts");
    expect(result).not.toContain("private.ts");
    expect(sanitizedFixtureStack("arbitrary private prose")).toContain("prose redacted");
  });
  it("preserves ordinary failure causes and scalar expectations alongside redacted secrets", () => {
    const result = sanitizedFixtureStack("Error: address already in use EADDRINUSE /private/owned/socket\nError: session not found\nError: expected201 got500 token=private-token\nError: missing API_KEY=private-key\nError: failed {\"prompt\":\"private-prompt\"}\n    at serve (/private/owned/server.ts:12:3)");
    for (const cause of ["address already in use", "EADDRINUSE", "session not found", "expected201 got500", "<external>:12:3"]) expect(result).toContain(cause);
    for (const secret of ["/private/owned", "private-token", "private-key", "private-prompt"]) expect(result).not.toContain(secret);
    expect(result).toContain("structured payload omitted");
  });
  it("formats expected/actual scalar metadata without DTO serialization", () => {
    expect(fixtureMismatch("HTTP status", 200, 500)).toBe("HTTP status; expected=200, actual=500");
  });
});
