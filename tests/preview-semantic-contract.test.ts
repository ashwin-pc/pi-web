import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { savedResponsePreview, PREVIEW_SCAN_BYTES } from "../server/session/responsePreview.js";
import { publicRuntimePresentation } from "../server/shared/publicPresentation.js";
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function cold(messages: unknown[]) { const dir = await mkdtemp(join(tmpdir(), "semantic-context-")); dirs.push(dir); const file = join(dir, "session.jsonl"); await writeFile(file, messages.map((message, index) => JSON.stringify({ type: "message", id: `entry-${index}`, parentId: index ? `entry-${index - 1}` : null, message })).join("\n")); return savedResponsePreview(file); }
import { assistantPreview, projectMessage } from "../server/shared/responsePreview.js";
import { applyPreviewEvent } from "../server/shared/previewFold.js";
import { messagePresentation, presentationMessage, terminalFailureOwnsFinalAssistantError, transcriptRuntimeState } from "../server/shared/transcriptPresentation.js";
import { publicPresentation } from "../server/shared/publicPresentation.js";
import { publicTerminalFailurePresentation } from "../server/shared/publicFailure.js";
import { retryPresentation, retryFailureInfo, terminalFailurePresentation, incompleteResponsePresentation } from "../server/shared/runtimePresentation.js";
const context = { streaming: false, retrying: false, settled: true };
const failure = { role: "assistant", content: "", errorMessage: "429 Rate limited", stopReason: "error" };
describe("bounded preview semantic contract", () => {
  it.each([
    { role: "custom", customType: "orchestrator", content: "Worker finished", details: { presentation: { kind: "expandable-report", label: "Orchestration", preview: "Scout completed", tone: "accent" }, workers: [{ sessionId: "worker", name: "Scout", status: "completed" }] } },
    { role: "custom", customType: "worker", content: "", isError: true, details: { sessions: [{ sessionId: "worker", name: "Scout", status: "error" }] } },
    { role: "system", content: "Failed", isError: true }, { role: "user", content: "Failed", isError: true },
    { role: "unknown", text: "Unrecognized but visible", originalRole: "adapter-note" }, { role: "futureRole", content: "Future extension text" },
    { role: "compactionSummary", summary: "Compacted context", tokensBefore: 4200 }, failure,
  ])("retains canonical default presentation for $role", raw => {
    const expected = publicPresentation(messagePresentation(presentationMessage(raw)), text => text);
    expect(projectMessage(raw)?.presentation).toEqual(expected); // Standalone/raw presentation remains intact.
    const preview = assistantPreview([raw]); expect(preview.status).toBe("ready");
    const runtime = transcriptRuntimeState([raw], context);
    if (runtime.terminalFailure) {
      expect(preview.runtimeStatus).toEqual(publicTerminalFailurePresentation(runtime.terminalFailure));
      if (preview.status === "ready") expect(preview.messages?.filter(message => message.presentation?.kind === "runtime-error")).toHaveLength(0);
    } else if (preview.status === "ready") expect(preview.messages?.[0].presentation).toEqual(expected);
  });
  it.each([
    { label: "generic", errorMessage: "429 Rate limited", secrets: [] },
    { label: "typed", errorMessage: 'Codex error: {"type":"error","error":{"type":"usage_limit_reached","message":"The usage limit has been reached"},"status_code":429}', secrets: [] },
    { label: "opaque", errorMessage: JSON.stringify({ signature: "PRIVATE_SIGNATURE", technical: { token: "PRIVATE_TOKEN" } }), secrets: ["PRIVATE_SIGNATURE", "PRIVATE_TOKEN"] },
  ])("gives the final $label failure exactly one canonical recovery owner", ({ errorMessage, secrets }) => {
    const raw = { role: "assistant", isError: true, text: errorMessage, raw: { role: "assistant", stopReason: "error", errorMessage } };
    const messages = [presentationMessage(raw)]; const runtime = transcriptRuntimeState(messages, context);
    expect(terminalFailureOwnsFinalAssistantError(messages, 0, runtime)).toBe(true);
    expect(projectMessage(raw)?.presentation?.kind).toBe("runtime-error");
    const preview = assistantPreview([raw]);
    expect(preview).toMatchObject({ status: "ready", messages: [] });
    expect(preview.runtimeStatus).toEqual(publicTerminalFailurePresentation(runtime.terminalFailure!));
    expect(preview.runtimeStatus?.title).toBe(terminalFailurePresentation(runtime.terminalFailure!).title);
    expect(preview.runtimeStatus).not.toHaveProperty("expand"); expect(preview.runtimeStatus).not.toHaveProperty("explanation");
    for (const secret of secrets) expect(JSON.stringify(preview)).not.toContain(secret);
  });
  it("normalizes an absent error flag but preserves explicitly non-error prose", () => {
    const raw = { role: "assistant", content: [{ type: "text", text: "Visible final prose" }], stopReason: "error", errorMessage: "429 Rate limited" };
    const normalized = presentationMessage(raw); const normalizedRuntime = transcriptRuntimeState([normalized], context);
    expect(normalized).toMatchObject({ role: "assistant", isError: true });
    expect(terminalFailureOwnsFinalAssistantError([normalized], 0, normalizedRuntime)).toBe(true);
    const explicit = presentationMessage({ ...raw, isError: false }); const explicitRuntime = transcriptRuntimeState([explicit], context);
    expect(explicit).toMatchObject({ role: "assistant", isError: false }); expect(explicitRuntime.terminalFailure).toBeDefined();
    expect(terminalFailureOwnsFinalAssistantError([explicit], 0, explicitRuntime)).toBe(false);
    const preview = assistantPreview([explicit]);
    expect(preview.runtimeStatus).toBeDefined();
    if (preview.status === "ready") expect(preview.messages?.some(message => message.text.includes("Visible final prose"))).toBe(true);
  });
  it("keeps one recovery owner when hidden bookkeeping follows a lone error", () => {
    const hidden = { role: "custom", display: false, content: "PRIVATE_BOOKKEEPING" };
    const messages = [failure, hidden].map(presentationMessage); const runtime = transcriptRuntimeState(messages, context);
    expect(terminalFailureOwnsFinalAssistantError(messages, 0, runtime)).toBe(true);
    expect(terminalFailureOwnsFinalAssistantError(messages, 1, runtime)).toBe(false);
    const preview = assistantPreview([failure, hidden]);
    expect(preview).toMatchObject({ status: "ready", messages: [] }); expect(preview.runtimeStatus).toBeDefined();
    expect(JSON.stringify(preview)).not.toContain("PRIVATE_BOOKKEEPING");
  });
  it("retains historical and unsettled inline errors rather than claiming their ownership", () => {
    const messages = [presentationMessage(failure)];
    for (const runtime of [{ ...context, streaming: true }, { ...context, settled: false }]) {
      expect(terminalFailureOwnsFinalAssistantError(messages, 0, transcriptRuntimeState(messages, runtime))).toBe(false);
      const preview = assistantPreview([failure], false, runtime);
      expect(preview.runtimeStatus).toBeUndefined();
      if (preview.status === "ready") expect(preview.messages?.filter(message => message.presentation?.kind === "runtime-error")).toHaveLength(1);
    }
    const recovered = assistantPreview([failure, { role: "assistant", content: "Recovered", stopReason: "stop" }]);
    expect(recovered.runtimeStatus).toBeUndefined();
    if (recovered.status === "ready") expect(recovered.messages?.filter(message => message.presentation?.kind === "runtime-error")).toHaveLength(1);
  });
  it("leaves counted, incomplete, and uncertain recovery paths distinct", () => {
    const counted = [presentationMessage(failure), presentationMessage(failure)]; const countedRuntime = transcriptRuntimeState(counted, context);
    expect(countedRuntime.terminalFailure?.attempts).toBe(2);
    expect(terminalFailureOwnsFinalAssistantError(counted, 1, countedRuntime)).toBe(false);
    const aborted = presentationMessage({ ...failure, stopReason: "aborted" }); const abortedRuntime = transcriptRuntimeState([aborted], context);
    expect(abortedRuntime.incomplete?.reason).toBe("aborted");
    expect(terminalFailureOwnsFinalAssistantError([aborted], 0, abortedRuntime)).toBe(false);
    const uncertain = assistantPreview([failure, failure], true, { ...context, sourceComplete: false });
    expect(uncertain).toMatchObject({ uncertain: true }); expect(uncertain.runtimeStatus).toBeUndefined();
    if (uncertain.status === "ready") expect(uncertain.messages?.filter(message => message.presentation?.kind === "runtime-error")).toHaveLength(1);
  });
  it("keeps hidden customs invisible, and bounds report text/labels/refs without leaking details, args, signatures or data URLs", () => {
    const raw = { role: "custom", customType: "orchestrator", content: "Visible ".repeat(2000), raw: { signature: "SECRET_SIGNATURE" }, details: { secret: "SECRET_DETAILS", arguments: { secret: "SECRET_ARGS" }, presentation: { kind: "expandable-report", label: "L".repeat(1000), preview: "data:image/png;base64,SECRET_MEDIA" }, workers: Array.from({ length: 40 }, (_, i) => ({ sessionId: `worker-${i}`, name: "Name".repeat(100), status: "error", private: "SECRET_REFS" })) } };
    const preview = assistantPreview([raw]); const wire = JSON.stringify(preview);
    for (const secret of ["SECRET_SIGNATURE", "SECRET_DETAILS", "SECRET_ARGS", "SECRET_MEDIA", "SECRET_REFS", "data:image"]) expect(wire).not.toContain(secret);
    if (preview.status === "ready") { const presentation = preview.messages?.[0].presentation; expect(presentation?.kind).toBe("custom"); if (presentation?.kind === "custom") { expect(presentation.report.text.length).toBeLessThanOrEqual(1024); expect(presentation.report.label.length).toBeLessThanOrEqual(80); expect(presentation.report.refs).toHaveLength(8); } }
    expect(assistantPreview([{ role: "custom", display: false, content: "SECRET_HIDDEN", details: raw.details }])).toMatchObject({ status: "empty" });
  });
  it("aggregates trailing retries once before transport cutoff and preserves recovered history semantics", () => {
    const input = [{ role: "user", content: "Start" }, ...Array.from({ length: 12 }, () => failure)];
    const expected = transcriptRuntimeState(input, context); const preview = assistantPreview(input);
    expect(expected.terminalFailure?.attempts).toBe(12);
    expect(preview.runtimeStatus).toEqual(publicTerminalFailurePresentation(expected.terminalFailure!));
    if (preview.status === "ready") expect(preview.messages?.filter(message => message.presentation?.kind === "runtime-error")).toHaveLength(0);
    const recovered = assistantPreview([...input, { role: "assistant", content: "Recovered" }]);
    expect(recovered.runtimeStatus).toBeUndefined(); if (recovered.status === "ready") expect(recovered.messages?.filter(message => message.presentation?.kind === "runtime-error")).toHaveLength(1);
  });
  it("uses explicit streaming/retrying/settled context instead of inferring terminal state from a clipped result", () => {
    const source = [{ role: "assistant", content: [{ type: "toolCall", id: "call", name: "read" }] }, { role: "toolResult", toolCallId: "call", toolName: "read", content: "Done" }];
    const expected = transcriptRuntimeState(source, context); expect(assistantPreview(source).runtimeStatus).toEqual(incompleteResponsePresentation(expected.incomplete!));
    expect(assistantPreview(source, true).runtimeStatus).toEqual(incompleteResponsePresentation(expected.incomplete!));
    expect(assistantPreview(source.slice(-1), true)).toMatchObject({ uncertain: true });
    expect(assistantPreview(source.slice(-1), true).runtimeStatus).toBeUndefined();
    for (const runtime of [{ ...context, streaming: true }, { ...context, retrying: true }, { ...context, settled: false }]) expect(assistantPreview(source, false, runtime).runtimeStatus).toBeUndefined();
    const aborted = [{ role: "assistant", content: "Partial", stopReason: "aborted" }]; expect(assistantPreview(aborted).runtimeStatus?.title).toBe("response incomplete");
  });
  it("classifies 70 retry errors before both loaded retention and cold four-message retention", async () => {
    const messages = Array.from({ length: 70 }, () => failure);
    for (const preview of [assistantPreview(messages), await cold(messages)]) {
      expect(preview.runtimeStatus?.subtitle).toContain("failed after 70 attempts");
      expect(preview.uncertain).not.toBe(true);
      if (preview.status === "ready") expect(preview.messages?.filter(message => message.presentation?.kind === "runtime-error")).toHaveLength(0);
    }
  });
  it("resolves paired call/prose outside four or 64 retained messages before asserting incompletion", async () => {
    const source = [{ role: "assistant", content: [{ type: "toolCall", id: "call", name: "read" }, { type: "text", text: "Already wrote the final answer" }] }, ...Array.from({ length: 70 }, () => ({ role: "system", content: "Intervening notice" })), { role: "toolResult", toolCallId: "call", toolName: "read", content: "Done" }];
    for (const preview of [assistantPreview(source), await cold(source)]) expect(preview.runtimeStatus).toBeUndefined();
  });
  it("marks byte-budget-exhausted retry and unmatched-tool context uncertain rather than guessing", async () => {
    const retry = await cold([{ role: "user", content: "x".repeat(PREVIEW_SCAN_BYTES) }, ...Array.from({ length: 70 }, () => failure)]);
    expect(retry).toMatchObject({ status: "ready", incomplete: true, uncertain: true }); expect(retry.runtimeStatus).toBeUndefined();
    const tool = await cold([{ role: "assistant", content: "x".repeat(PREVIEW_SCAN_BYTES) }, { role: "toolResult", toolCallId: "missing", toolName: "read", content: "Done" }]);
    expect(tool).toMatchObject({ status: "ready", incomplete: true, uncertain: true }); expect(tool.runtimeStatus).toBeUndefined();
  });
  it("qualifies recovered retry runs at an unresolved left boundary instead of claiming exact attempts", () => {
    const preview = assistantPreview([failure, failure, { role: "assistant", content: "Recovered answer" }], true);
    expect(preview).toMatchObject({ uncertain: true }); expect(JSON.stringify(preview)).not.toContain("retried 2 attempts");
    expect(JSON.stringify(preview)).toContain("earlier retry attempts unavailable");
  });
  it("normalizes hidden custom visibility before loaded/cold abort and terminal classification", async () => {
    const hidden = { role: "custom", display: false, content: "PRIVATE_BOOKKEEPING" };
    for (const source of [[{ role: "assistant", content: "Partial", stopReason: "aborted" }], [failure, failure, failure]]) {
      const expected = assistantPreview(source).runtimeStatus;
      expect(assistantPreview([...source, hidden]).runtimeStatus).toEqual(expected);
      expect((await cold([...source, hidden])).runtimeStatus).toEqual(expected);
      expect(JSON.stringify(assistantPreview([...source, hidden]))).not.toContain("PRIVATE_BOOKKEEPING");
    }
  });
  it("bounds and scrubs every public runtime-status field, including recovered/live technical details", () => {
    const value = publicRuntimePresentation({ title: "t".repeat(1000), subtitle: "s".repeat(2000), technicalDetails: "d".repeat(2000), status: "success", ...({ secret: "PRIVATE" } as object) }, text => text.replace(/d/g, "X"));
    expect(value.title).toHaveLength(80); expect(value.subtitle).toHaveLength(1024); expect(value.technicalDetails).toHaveLength(1024); expect(value.technicalDetails).not.toContain("d"); expect(JSON.stringify(value)).not.toContain("PRIVATE");
    for (const success of [true, false]) {
      const preview = applyPreviewEvent(undefined, { type: "auto_retry_end", success, attempt: 1, errorMessage: "data:text/plain;base64,SECRET_MEDIA", finalError: "data:text/plain;base64,SECRET_MEDIA" });
      expect(JSON.stringify(preview)).not.toContain("SECRET_MEDIA"); expect(JSON.stringify(preview)).not.toContain("data:");
    }
  });
  it("updates one transient retry presentation instead of duplicating committed error cards", () => {
    const failure = { role: "assistant", content: [], errorMessage: "429 Rate limited", stopReason: "error" };
    let preview = applyPreviewEvent(undefined, { type: "message_end", message: failure });
    preview = applyPreviewEvent(preview, { type: "auto_retry_start", attempt: 1, maxAttempts: 3, errorMessage: "429 Rate limited" });
    expect(preview?.runtimeStatus?.title).toBe("retrying assistant request");
    expect(preview?.status === "ready" && preview.messages?.filter(message => message.presentation?.kind === "runtime-error")).toEqual([]);
    // Also cover the opposite order: the canonical committed DTO is deferred.
    preview = applyPreviewEvent(preview, { type: "message_end", message: { ...failure, entryId: "deferred" } });
    expect(preview?.runtimeStatus?.title).toBe("retrying assistant request");
    expect(preview?.status === "ready" && preview.messages?.filter(message => message.presentation?.kind === "runtime-error")).toEqual([]);
    const seeded = assistantPreview([failure], false, { streaming: false, retrying: true, settled: false });
    expect(seeded.runtimeStatus?.title).toBe("retrying assistant request"); expect(seeded.status === "ready" && seeded.messages).toEqual([]);
  });
  it("shares live retry text/status policy without carrying provider payloads or changing after the next prompt", () => {
    let preview = applyPreviewEvent(undefined, { type: "agent_start" });
    const event = { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 1000, errorMessage: "429 Rate limited" };
    preview = applyPreviewEvent(preview, event); expect(preview?.runtimeStatus).toEqual(retryPresentation(retryFailureInfo(event), "start"));
    preview = applyPreviewEvent(preview, { type: "auto_retry_end", success: true, attempt: 1, maxAttempts: 3 }); expect(preview?.runtimeStatus?.title).toBe("retry recovered");
    preview = applyPreviewEvent(preview, { type: "agent_start" }); expect(preview?.runtimeStatus).toBeUndefined();
  });
  it("preserves canonical safe tool-error headers without serializing original/technical fallback", () => {
    const raw = { role: "toolResult", toolName: "read", isError: true, content: [{ type: "text", text: "Read failed" }], details: { error: { type: "PermissionError", code: "EACCES", message: "Could not read file", suggestion: "Check permissions", technical: { signature: "SECRET_TECH" } }, signature: "SECRET_SIGNATURE" } };
    const preview = assistantPreview([raw]);
    if (preview.status === "ready") expect(preview.messages?.[0].parts?.[0]).toMatchObject({ title: "Could not read file", subtitle: "Check permissions", status: "error" });
    expect(JSON.stringify(preview)).not.toMatch(/SECRET_TECH|SECRET_SIGNATURE|Original result/);
    if (preview.status === "ready") expect(preview.messages?.[0].parts?.[0]).not.toHaveProperty("technicalDetails");
    for (const details of [
      { private: "SECRET_PRIVATE", signature: "SECRET_SIGNATURE" },
      { error: { message: { private: "SECRET_NESTED" }, technical: "SECRET_TECH" } },
      { error: { message: "data:text/plain;base64,SECRET_MEDIA", suggestion: "https://user:SECRET_PASSWORD@host.test/private?signature=SECRET_QUERY" } },
    ]) {
      const hostile = assistantPreview([{ role: "toolResult", toolName: "read", isError: true, details }]);
      expect(JSON.stringify(hostile)).not.toMatch(/SECRET_|https:\/\/|data:/);
      if (hostile.status === "ready") { const part = hostile.messages?.[0].parts?.[0]; expect(part?.type).toBe("tool"); expect(part?.title).toBeTruthy(); }
    }
    const live = applyPreviewEvent(undefined, { type: "tool_execution_end", toolName: "read", toolCallId: "call", isError: true, result: raw });
    if (live?.status === "ready") expect(live.messages?.[0].parts?.[0]).toMatchObject({ title: "Could not read file", subtitle: "Check permissions" });
  });
  it("preserves safe tool worker refs, pairing and statuses with no tool argument serialization", () => {
    const preview = assistantPreview([{ role: "assistant", content: [{ type: "toolCall", id: "call", name: "sessions_spawn", arguments: { prompt: "SECRET_PROMPT" } }] }, { role: "toolResult", toolName: "sessions_spawn", toolCallId: "call", content: "Spawned Scout", details: { workers: [{ sessionId: "worker", name: "Scout", status: "running" }], private: "SECRET_DETAILS" } }], false, { ...context, streaming: true, settled: false });
    expect(JSON.stringify(preview)).not.toMatch(/SECRET_PROMPT|SECRET_DETAILS/);
    if (preview.status === "ready") expect(preview.messages?.at(-1)?.parts?.[0]).toMatchObject({ type: "tool", status: "success", refs: [{ sessionId: "worker", name: "Scout", status: "running" }] });
  });
});
