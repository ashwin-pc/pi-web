import type { Readable } from "node:stream";
import { fixtureChannels } from "./fixtureDiagnostics.js";

const CAP = 8 * 1024;
const MARKERS = ["EADDRINUSE", "ERR_MODULE_NOT_FOUND"] as const;
type Marker = typeof MARKERS[number];
type Network = "ECONNREFUSED" | "ECONNRESET" | "EADDRINUSE" | "EADDRNOTAVAIL" | "OTHER";
type ErrorKind = "TYPE_ERROR" | "CODED_ERROR" | "ERROR" | "OTHER";
type Signal = "SIGTERM" | "SIGKILL" | "SIGINT" | "SIGABRT" | "SIGSEGV" | "OTHER";

// Structural child view permits pure fake streams in tests; no process methods.
export interface ReadinessChild {
  readonly stdout?: Pick<Readable, "on"> | null;
  readonly stderr?: Pick<Readable, "on"> | null;
  readonly exitCode: unknown;
  readonly signalCode: unknown;
}
type StreamCapture = {
  tail: Buffer; bytes: number; chunks: number; unknownChunks: number; markers: Set<Marker>;
};
type Capture = {
  stdout: StreamCapture; stderr: StreamCapture;
  stdoutAvailable: boolean; stderrAvailable: boolean;
  portsDistinct: boolean | "UNKNOWN";
  lastHttpStatus: number | null; httpObservations: number;
  lastNetworkCode: Network | null; lastErrorKind: ErrorKind | null; networkObservations: number;
};
const captures = new WeakMap<ReadinessChild, Capture>();

/** Internal nonnegative counters saturate rather than lose numeric precision. */
export function saturatingReadinessAdd(a: number, b: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, a + b);
}
function empty(): StreamCapture {
  return { tail: Buffer.alloc(0), bytes: 0, chunks: 0, unknownChunks: 0, markers: new Set() };
}
function append(stream: StreamCapture, chunk: unknown): void {
  stream.chunks = saturatingReadinessAdd(stream.chunks, 1);
  const bytes = Buffer.isBuffer(chunk) ? chunk
    : typeof chunk === "string" ? Buffer.from(chunk.slice(-CAP), "utf8") : undefined;
  if (!bytes) {
    stream.unknownChunks = saturatingReadinessAdd(stream.unknownChunks, 1);
    return;
  }
  const observedBytes = typeof chunk === "string" ? Buffer.byteLength(chunk, "utf8") : bytes.length;
  stream.bytes = saturatingReadinessAdd(stream.bytes, observedBytes);
  // Never join nonadjacent data across a discarded portion of a large chunk.
  const truncatedInput = observedBytes > bytes.length || bytes.length > CAP;
  const window = truncatedInput ? bytes.subarray(-CAP) : Buffer.concat([stream.tail, bytes]);
  const text = window.toString("utf8");
  for (const marker of MARKERS) if (text.includes(marker)) stream.markers.add(marker);
  // Copy: an8KiB tail must not retain a large caller/concatenation allocation.
  stream.tail = Buffer.from(window.subarray(Math.max(0, window.length - CAP)));
}
function port(value: number): boolean { return Number.isInteger(value) && value > 0 && value <= 65535; }

/** Once per child/stream; no process/error/exit handler, probe or cleanup. */
export function captureSupervisorReadiness(child: ReadinessChild, ports?: { publicPort: number; childPort: number }): void {
  let capture = captures.get(child);
  if (!capture) {
    capture = { stdout: empty(), stderr: empty(), stdoutAvailable: Boolean(child.stdout),
      stderrAvailable: Boolean(child.stderr), portsDistinct: "UNKNOWN", lastHttpStatus: null,
      httpObservations: 0, lastNetworkCode: null, lastErrorKind: null, networkObservations: 0 };
    captures.set(child, capture);
    const owned = capture;
    child.stdout?.on("data", (chunk: unknown) => append(owned.stdout, chunk));
    child.stderr?.on("data", (chunk: unknown) => append(owned.stderr, chunk));
  }
  if (ports && port(ports.publicPort) && port(ports.childPort)) capture.portsDistinct = ports.publicPort !== ports.childPort;
}
function state(child: ReadinessChild): Capture {
  captureSupervisorReadiness(child);
  const capture = captures.get(child);
  if (!capture) throw new Error("READINESS_CAPTURE_UNAVAILABLE");
  return capture;
}
export function recordReadinessHttp(child: ReadinessChild, status: number): void {
  const capture = state(child);
  capture.httpObservations = saturatingReadinessAdd(capture.httpObservations, 1);
  capture.lastHttpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}
export function recordReadinessError(child: ReadinessChild, error: unknown, code: string | undefined): void {
  const capture = state(child);
  capture.networkObservations = saturatingReadinessAdd(capture.networkObservations, 1);
  capture.lastNetworkCode = code === "ECONNREFUSED" || code === "ECONNRESET"
    || code === "EADDRINUSE" || code === "EADDRNOTAVAIL" ? code : "OTHER";
  capture.lastErrorKind = error instanceof TypeError ? "TYPE_ERROR"
    : error instanceof Error && "code" in error ? "CODED_ERROR"
    : error instanceof Error ? "ERROR" : "OTHER";
}
function signal(value: unknown): Signal | null {
  if (value === null) return null;
  return value === "SIGTERM" || value === "SIGKILL" || value === "SIGINT"
    || value === "SIGABRT" || value === "SIGSEGV" ? value : "OTHER";
}
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}
function streamSummary(stream: StreamCapture) {
  return { bytesObserved: stream.bytes, chunksObserved: stream.chunks, unknownChunks: stream.unknownChunks,
    retainedBytes: stream.tail.length, droppedBytes: Math.max(0, stream.bytes - stream.tail.length),
    tokenMarkersObserved: MARKERS.filter(marker => stream.markers.has(marker)) };
}
/** Closed metadata only: no tail, raw errors, body, headers, paths or cause. */
export function readinessSnapshot(child: ReadinessChild) {
  const capture = state(child);
  return { diagnostic: "SUPERVISOR_READINESS_V1" as const,
    portsDistinct: capture.portsDistinct, exitCode: count(child.exitCode), signal: signal(child.signalCode),
    lastHttpStatus: capture.lastHttpStatus, httpObservations: capture.httpObservations,
    lastNetworkCode: capture.lastNetworkCode, lastErrorKind: capture.lastErrorKind,
    networkObservations: capture.networkObservations,
    stdoutAvailable: capture.stdoutAvailable, stderrAvailable: capture.stderrAvailable,
    stdout: streamSummary(capture.stdout), stderr: streamSummary(capture.stderr) };
}
export function readinessSummary(child: ReadinessChild): string {
  const summary = JSON.stringify(readinessSnapshot(child));
  const capture = state(child);
  const metadata = Buffer.byteLength(summary, "utf8") <= 2048 ? summary : '{"diagnostic":"SUMMARY_OVERFLOW"}';
  return `${metadata}\n${fixtureChannels(capture.stdout.tail.toString("utf8"), capture.stderr.tail.toString("utf8"))}`;
}
