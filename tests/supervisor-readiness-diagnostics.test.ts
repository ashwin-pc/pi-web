import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  captureSupervisorReadiness, readinessSnapshot, readinessSummary,
  recordReadinessError, recordReadinessHttp, saturatingReadinessAdd,
} from "./helpers/supervisorReadinessDiagnostics.js";

function fakeChild() {
  return { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as unknown, signalCode: null as unknown };
}

describe("bounded supervisor readiness diagnostics", () => {
  it("prints sanitized cause and stack from the same captured streams on failure", () => {
    const child = fakeChild(); captureSupervisorReadiness(child);
    child.stdout.emit("data", Buffer.from("Error: session not found\n"));
    child.stderr.emit("data", Buffer.from("Error: address already in use EADDRINUSE token=private-token\n    at serve (/private/owned/supervisor.ts:42:3)\n"));
    const summary = readinessSummary(child);
    expect(summary).toContain("session not found");
    expect(summary).toContain("address already in use");
    expect(summary).toContain("EADDRINUSE");
    expect(summary).toContain("<external>:42:3");
    expect(summary).not.toContain("private-token"); expect(summary).not.toContain("/private/owned");
    expect(Buffer.byteLength(summary)).toBeLessThanOrEqual(18_500);
  });
  it("starts with unknown observations and no fabricated readiness", () => {
    const child = fakeChild();
    expect(readinessSnapshot(child)).toMatchObject({
      portsDistinct: "UNKNOWN", exitCode: null, signal: null,
      lastHttpStatus: null, httpObservations: 0, lastNetworkCode: null, networkObservations: 0,
      stdout: { bytesObserved: 0, chunksObserved: 0, retainedBytes: 0, droppedBytes: 0, tokenMarkersObserved: [] },
    });
  });

  it("bounds both private byte tails and records discarded byte counts", () => {
    const child = fakeChild();
    captureSupervisorReadiness(child);
    child.stdout.emit("data", Buffer.alloc(20_000, 65));
    child.stderr.emit("data", Buffer.alloc(30_000, 66));
    const value = readinessSnapshot(child);
    expect(value.stdout).toMatchObject({ bytesObserved: 20_000, chunksObserved: 1, retainedBytes: 8192, droppedBytes: 11808 });
    expect(value.stderr).toMatchObject({ bytesObserved: 30_000, chunksObserved: 1, retainedBytes: 8192, droppedBytes: 21808 });
  });

  it("counts UTF8 bytes rather than code units and bounds string retention", () => {
    const child = fakeChild();
    captureSupervisorReadiness(child);
    const text = "雪".repeat(10_000);
    child.stdout.emit("data", text);
    expect(readinessSnapshot(child).stdout).toMatchObject({ bytesObserved: 30_000, retainedBytes: 8192, droppedBytes: 21808 });
  });

  it("recognizes closed markers across adjacent data boundaries", () => {
    const child = fakeChild();
    captureSupervisorReadiness(child);
    child.stderr.emit("data", Buffer.from("ERR_MODULE_"));
    child.stderr.emit("data", Buffer.from("NOT_FOUND EADDR"));
    child.stderr.emit("data", Buffer.from("INUSE"));
    expect(readinessSnapshot(child).stderr.tokenMarkersObserved).toEqual(["EADDRINUSE", "ERR_MODULE_NOT_FOUND"]);
  });

  it("does not join a marker across discarded bytes in an oversized chunk", () => {
    const child = fakeChild();
    captureSupervisorReadiness(child);
    child.stderr.emit("data", Buffer.from("ERR_MODULE_"));
    child.stderr.emit("data", Buffer.from("x".repeat(20_000) + "NOT_FOUND"));
    expect(readinessSnapshot(child).stderr.tokenMarkersObserved).toEqual([]);
  });

  it("copies retained bytes instead of retaining a mutable caller buffer", () => {
    const child = fakeChild();
    captureSupervisorReadiness(child);
    const chunk = Buffer.from("EADDR");
    child.stderr.emit("data", chunk);
    chunk.fill(120);
    child.stderr.emit("data", Buffer.from("INUSE"));
    expect(readinessSnapshot(child).stderr.tokenMarkersObserved).toEqual(["EADDRINUSE"]);
  });

  it("registers one diagnostic listener per stream despite repeated calls", () => {
    const child = fakeChild();
    captureSupervisorReadiness(child);
    captureSupervisorReadiness(child);
    readinessSummary(child);
    recordReadinessHttp(child, 503);
    expect(child.stdout.listenerCount("data")).toBe(1);
    expect(child.stderr.listenerCount("data")).toBe(1);
    child.stdout.emit("data", Buffer.from("abc"));
    expect(readinessSnapshot(child).stdout).toMatchObject({ chunksObserved: 1, bytesObserved: 3 });
  });

  it("supports unavailable pipes without creating streams or listeners", () => {
    const child = { exitCode: null, signalCode: null };
    expect(readinessSnapshot(child)).toMatchObject({ stdoutAvailable: false, stderrAvailable: false });
    const nullPipes = { ...child, stdout: null, stderr: null };
    expect(readinessSnapshot(nullPipes)).toMatchObject({ stdoutAvailable: false, stderrAvailable: false });
  });

  it("counts unknown chunk types without stringifying their payload", () => {
    const child = fakeChild();
    captureSupervisorReadiness(child);
    child.stdout.emit("data", { secret: "opaque-unknown-chunk" });
    expect(readinessSnapshot(child).stdout).toMatchObject({ chunksObserved: 1, unknownChunks: 1, bytesObserved: 0 });
    expect(readinessSummary(child)).not.toContain("opaque-unknown-chunk");
  });

  it("saturates counts at the safe-integer ceiling", () => {
    expect(saturatingReadinessAdd(Number.MAX_SAFE_INTEGER - 2, 10)).toBe(Number.MAX_SAFE_INTEGER);
    expect(saturatingReadinessAdd(Number.MAX_SAFE_INTEGER, 1)).toBe(Number.MAX_SAFE_INTEGER);
    expect(saturatingReadinessAdd(2, 3)).toBe(5);
  });

  it("reports only whether existing numeric ports are distinct", () => {
    const distinct = fakeChild();
    captureSupervisorReadiness(distinct, { publicPort: 12345, childPort: 23456 });
    expect(readinessSnapshot(distinct).portsDistinct).toBe(true);
    expect(readinessSummary(distinct)).not.toContain("12345");
    const same = fakeChild();
    captureSupervisorReadiness(same, { publicPort: 12345, childPort: 12345 });
    expect(readinessSnapshot(same).portsDistinct).toBe(false);
    const invalid = fakeChild();
    captureSupervisorReadiness(invalid, { publicPort: NaN, childPort: 0 });
    expect(readinessSnapshot(invalid).portsDistinct).toBe("UNKNOWN");
  });

  it("retains last HTTP and network observations independently", () => {
    const child = fakeChild();
    recordReadinessHttp(child, 401);
    recordReadinessError(child, new TypeError("fetch failed"), "ECONNREFUSED");
    recordReadinessHttp(child, 503);
    recordReadinessError(child, new TypeError("fetch failed"), "ECONNRESET");
    expect(readinessSnapshot(child)).toMatchObject({ lastHttpStatus: 503, httpObservations: 2,
      lastNetworkCode: "ECONNRESET", lastErrorKind: "TYPE_ERROR", networkObservations: 2 });
  });

  it("keeps only valid numeric HTTP status or null", () => {
    const child = fakeChild();
    for (const value of [NaN, Infinity, 0, 99, 600, 200.5]) {
      recordReadinessHttp(child, value);
      expect(readinessSnapshot(child).lastHttpStatus).toBeNull();
    }
    recordReadinessHttp(child, 200);
    expect(readinessSnapshot(child)).toMatchObject({ lastHttpStatus: 200, httpObservations: 7 });
  });

  it("uses a closed network enum without broadening the polling retry policy", () => {
    const child = fakeChild();
    for (const code of ["ECONNREFUSED", "ECONNRESET", "EADDRINUSE", "EADDRNOTAVAIL"] as const) {
      recordReadinessError(child, Object.assign(new Error("ignored"), { code }), code);
      expect(readinessSnapshot(child)).toMatchObject({ lastNetworkCode: code, lastErrorKind: "CODED_ERROR" });
    }
    recordReadinessError(child, { message: "private payload" }, "private-code");
    expect(readinessSnapshot(child)).toMatchObject({ lastNetworkCode: "OTHER", lastErrorKind: "OTHER" });
    expect(readinessSummary(child)).not.toContain("private-code");
    expect(readinessSummary(child)).not.toContain("private payload");
  });

  it("closes exit and signal metadata without formatting arbitrary values", () => {
    const child = fakeChild();
    child.exitCode = 2;
    child.signalCode = "SIGTERM";
    expect(readinessSnapshot(child)).toMatchObject({ exitCode: 2, signal: "SIGTERM" });
    child.exitCode = "private-exit";
    child.signalCode = "private-signal";
    expect(readinessSnapshot(child)).toMatchObject({ exitCode: null, signal: "OTHER" });
    expect(readinessSummary(child)).not.toContain("private-exit");
    expect(readinessSummary(child)).not.toContain("private-signal");
  });

  it("never exports captured raw secrets, bodies, paths, env or error causes", () => {
    const child = fakeChild();
    captureSupervisorReadiness(child);
    const privateText = "Bearer opaque-secret cookie=private-cookie /private/hidden.env TOKEN=private-env body=private-body";
    child.stdout.emit("data", Buffer.from(privateText));
    child.stderr.emit("data", Buffer.from("ERR_MODULE_NOT_FOUND " + privateText));
    recordReadinessError(child, new Error(privateText, { cause: new Error(privateText) }), "private-errno");
    const summary = readinessSummary(child);
    for (const secret of ["opaque-secret", "private-cookie", "/private/hidden.env", "private-env", "private-body", "private-errno"]) {
      expect(summary).not.toContain(secret);
    }
    expect(readinessSnapshot(child).stderr.tokenMarkersObserved).toEqual(["ERR_MODULE_NOT_FOUND"]);
    expect(Object.keys(readinessSnapshot(child).stdout).sort()).toEqual([
      "bytesObserved", "chunksObserved", "droppedBytes", "retainedBytes", "tokenMarkersObserved", "unknownChunks",
    ]);
    expect(Buffer.byteLength(summary, "utf8")).toBeLessThanOrEqual(2048);
  });
});
