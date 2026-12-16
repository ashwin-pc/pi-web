import { afterEach, beforeEach, expect, it } from "vitest";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { observe, readObservations } from "./fixtures/scriptedModel.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "script-log-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("retains ordered, unmodified request/context records", () => {
  const request = {
    type: "request",
    sessionId: "session",
    messages: [{ role: "user", content: "雪🙂" }],
  };
  expect(readObservations(root)).toEqual([]);
  observe(root, request);
  observe(root, { type: "response", sessionId: "session", stopReason: "stop" });
  expect(readObservations(root)).toEqual([
    request,
    { type: "response", sessionId: "session", stopReason: "stop" },
  ]);
});

it("waits for the newline before exposing a concurrently appended record", () => {
  observe(root, { type: "request", sessionId: "session" });
  appendFileSync(join(root, "requests.jsonl"), '{"type":"response",');
  expect(readObservations(root)).toEqual([
    { type: "request", sessionId: "session" },
  ]);
  appendFileSync(join(root, "requests.jsonl"), '"sessionId":"session"}\n');
  expect(readObservations(root)).toEqual([
    { type: "request", sessionId: "session" },
    { type: "response", sessionId: "session" },
  ]);
});
