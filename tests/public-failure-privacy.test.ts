import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assistantPreview } from "../server/shared/responsePreview.js";
import { applyPreviewEvent } from "../server/shared/previewFold.js";
import { savedResponsePreview } from "../server/session/responsePreview.js";
import { publicFailureInfo, publicFailureReason } from "../server/shared/publicFailure.js";
import { retryPresentation, retryFailureInfo } from "../server/shared/runtimePresentation.js";
import { messageTextWithOrigin, normalizeAssistantError } from "../server/shared/transcriptContent.js";
import { assistantParts, messagePresentation, presentationMessage } from "../server/shared/transcriptPresentation.js";
it("sanitizes generated stop diagnostics before retention while preserving authored/full-view prose", () => {
  const message = { role: "assistant", isError: false, raw: { role: "assistant", content: [{ type: "text", text: "Visible prose" }], stopReason: '{"privateToken":"STOP_SECRET_MARKER"}' } };
  const trusted = messageTextWithOrigin(message);
  expect(trusted.text).toContain("STOP_SECRET_MARKER");
  for (const input of [message, { ...message, text: trusted.text }]) {
    const wire = JSON.stringify(assistantPreview([input]));
    expect(wire).toContain("Visible prose"); expect(wire).toContain("Response stopped unexpectedly."); expect(wire).not.toContain("STOP_SECRET_MARKER");
  }
});
it("sanitizes data URI metadata in whole saved and live payloads, not only body text", () => {
  const name = "data:text/plain;base64,METADATA_SECRET_MARKER";
  const message = { role: "assistant", content: [{ type: "toolCall", id: name, name, arguments: {} }] };
  const snapshot = assistantPreview([message]);
  const live = applyPreviewEvent(snapshot, { type: "tool_execution_start", toolName: name, toolCallId: name });
  for (const preview of [snapshot, live]) { const wire = JSON.stringify(preview); expect(wire).not.toContain("METADATA_SECRET_MARKER"); expect(wire).not.toContain("data:text"); }
});
it("preserves composite and long opaque provider tool pairing without prefix collisions", () => {
  const ids = ["call_123|fc_456", `${"call_prefix+/=".repeat(40)}A`, `${"call_prefix+/=".repeat(40)}B`];
  const calls = { role: "assistant", content: ids.map(id => ({ type: "toolCall", id, name: "read", arguments: {} })) };
  const results = ids.map((id, index) => ({ role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text: `result${index}` }], isError: false }));
  const snapshot = assistantPreview([calls, ...results]);
  expect(snapshot.status).toBe("ready");
  if (snapshot.status !== "ready") return;
  const retained = snapshot.messages?.flatMap(message => message.parts || []).filter(part => part.type === "tool") || [];
  for (const id of ids) expect(retained.filter(part => part.type === "tool" && part.id === id).every(part => part.type === "tool" && part.status === "success")).toBe(true);
  let live = applyPreviewEvent(undefined, { type: "message_start", message: calls });
  for (const id of ids) live = applyPreviewEvent(live, { type: "tool_execution_end", toolCallId: id, toolName: "read", isError: false, result: "done" });
  if (live?.status !== "ready") throw new Error("live preview unavailable");
  for (const id of ids) expect(live.messages?.flatMap(message => message.parts || []).find(part => part.type === "tool" && part.id === id)).toMatchObject({ status: "success" });
  expect(new Set(retained.map(part => part.type === "tool" ? part.id : "")).size).toBe(3);
  const overbudget = { ...calls, content: [{ type: "toolCall", id: "x".repeat(1025), name: "read" }] };
  expect(assistantPreview([overbudget])).toMatchObject({ status: "unavailable" });
  expect(applyPreviewEvent(live, { type: "tool_execution_end", toolCallId: "x".repeat(1025) })).toMatchObject({ status: "unavailable" });
});
it("does not erase rejected identity context with later text/thinking/tool deltas; new turn and authoritative source reset", () => {
  let preview = applyPreviewEvent(undefined, { type: "tool_execution_start", toolCallId: "x".repeat(1025), toolName: "bash" });
  for (const event of [
    { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "continuation" } },
    { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 2, delta: "thinking continuation" } },
    { type: "tool_execution_end", toolCallId: "supported|id", toolName: "read", result: "data:text/plain;base64,PRIVATE_REJECTED" },
  ]) { preview = applyPreviewEvent(preview, event); expect(preview).toMatchObject({ status: "unavailable", uncertain: true }); }
  expect(JSON.stringify(preview)).not.toContain("PRIVATE_REJECTED"); expect(Buffer.byteLength(JSON.stringify(preview))).toBeLessThan(32768);
  preview = applyPreviewEvent(preview, { type: "agent_start" });
  preview = applyPreviewEvent(preview, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "valid new turn" } });
  expect(preview).toMatchObject({ status: "ready", text: "valid new turn" }); expect(preview?.uncertain).not.toBe(true);
  expect(assistantPreview([{ role: "assistant", content: "authoritative supported source" }])).toMatchObject({ status: "ready", text: "authoritative supported source" });
});
const opaque = [
  JSON.stringify({ signature: "PRIVATE_SIGNATURE", technical: { token: "PRIVATE_TOKEN" } }),
  JSON.stringify([{ signature: "PRIVATE_SIGNATURE" }, "PRIVATE_TOKEN"]),
  '"PRIVATE_TOKEN"', 'true', '42', 'null',
  '{"signature":"PRIVATE_SIGNATURE","token":"PRIVATE_TOKEN"',
  '[{"signature":"PRIVATE_SIGNATURE","token":"PRIVATE_TOKEN"',
  '"signature":"PRIVATE_SIGNATURE","token":"PRIVATE_TOKEN"',
  'Error: {"signature":"PRIVATE_SIGNATURE","token":"PRIVATE_TOKEN"}',
  'Codex error: {"signature":"PRIVATE_SIGNATURE","token":"PRIVATE_TOKEN"}',
  'ProviderError: {"signature":"PRIVATE_SIGNATURE","token":"PRIVATE_TOKEN"',
  '{"padding":"' + "x".repeat(18000) + '","signature":"PRIVATE_SIGNATURE","token":"PRIVATE_TOKEN"}',
];
const privateMarkers = /PRIVATE[_ ]SIGNATURE|PRIVATE[_ ]TOKEN/;
const error = (errorMessage: unknown) => ({ role: "assistant", content: [], stopReason: "error", errorMessage });
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function cold(messages: unknown[]) { const dir = await mkdtemp(join(tmpdir(), "public-failure-")); dirs.push(dir); const file = join(dir, "session.jsonl"); await writeFile(file, messages.map((message, index) => JSON.stringify({ type: "message", id: `id-${index}`, parentId: index ? `id-${index - 1}` : null, message })).join("\n")); return savedResponsePreview(file); }
describe("public error allowlist across every duplicate text channel", () => {
  it.each(opaque.map((raw, index) => ({ raw, index })))("classifies opaque payload before truncation (case $index)", ({ raw }) => {
    expect(publicFailureReason(raw)).toBe("Assistant error (details omitted)");
    const preview = assistantPreview([error(raw)]); const wire = JSON.stringify(preview);
    expect(wire).not.toMatch(privateMarkers); expect(wire).not.toMatch(/rawReason|publicSubtitle|publicTechnicalDetails/);
    // The lone final error is owned by the recovery status, not repeated as a transcript row.
    expect(preview).toMatchObject({ status: "ready", text: "Assistant error (details omitted)", messages: [], runtimeStatus: { status: "error", subtitle: "Assistant error (details omitted)" } });
    let live = applyPreviewEvent(undefined, { type: "message_start", message: error(raw) });
    expect(JSON.stringify(live)).not.toMatch(privateMarkers);
    live = applyPreviewEvent(live, { type: "message_end", message: error(raw) }); expect(JSON.stringify(live)).not.toMatch(privateMarkers);
    for (const event of [
      { type: "auto_retry_start", attempt: 2, maxAttempts: 5, delayMs: 1200, errorMessage: raw },
      { type: "auto_retry_end", attempt: 2, maxAttempts: 5, success: true, errorMessage: raw },
      { type: "auto_retry_end", attempt: 5, maxAttempts: 5, success: false, finalError: raw },
    ]) {
      const value = applyPreviewEvent(live, event); expect(JSON.stringify(value)).not.toMatch(privateMarkers);
      expect(value?.runtimeStatus?.subtitle).toContain(event.type === "auto_retry_start" ? "attempt 2/5" : event.success ? "attempt 2/5" : "attempt 5/5");
      if (event.type === "auto_retry_start") expect(value?.runtimeStatus?.subtitle).toContain("in 1s");
    }
    for (const value of [assistantPreview([{ role: "toolResult", toolName: "read", isError: true, content: raw }]), applyPreviewEvent(undefined, { type: "tool_execution_end", toolName: "read", isError: true, result: raw })]) expect(JSON.stringify(value)).not.toMatch(privateMarkers);
  });
  it.each(["assistant", "user", "system", "unknown", "future-role", "branchSummary", "custom"])("protects error-derived fallback provenance for every role: %s", async role => {
    for (const raw of opaque) for (const content of [undefined, [], [{ type: "thinking", thinking: "ignored metadata-only part" }]]) {
      const source = { role, isError: true, display: true, customType: "orchestrator", errorMessage: raw, content, details: { workers: [{ sessionId: "safe-worker", name: "Scout" }], private: "PRIVATE_TOKEN" } };
      for (const preview of [assistantPreview([source]), await cold([source]), applyPreviewEvent(undefined, { type: "message_start", message: source }), applyPreviewEvent(undefined, { type: "message_end", message: source })]) {
        const serialized = JSON.stringify(preview); expect(serialized).not.toMatch(privateMarkers); expect(serialized).not.toMatch(/errorFallback|rawReason/);
      }
    }
  });
  it("mirrors actual precomputed/error/content selection for mixed DTO wrappers and raw committed inputs", async () => {
    const raw = opaque[0]; const explicit = "Explicit visible content";
    for (const role of ["user", "system", "unknown"]) {
      for (const text of [undefined, "", raw, normalizeAssistantError(raw), "[tool call: read]"]) {
        const wrapper = { role, text, isError: true, raw: { role, content: [{ type: "text", text: explicit }], errorMessage: raw } };
        expect(messageTextWithOrigin(wrapper)).toMatchObject({ origin: "error" });
        expect(JSON.stringify(messagePresentation(presentationMessage(wrapper)))).toMatch(privateMarkers);
        for (const value of [assistantPreview([wrapper]), await cold([wrapper]), applyPreviewEvent(undefined, { type: "message_start", message: wrapper }), applyPreviewEvent(undefined, { type: "message_end", message: wrapper })]) expect(JSON.stringify(value)).not.toMatch(privateMarkers);
        const committed = { role, text, isError: true, content: [{ type: "text", text: explicit }], errorMessage: raw };
        const projected = assistantPreview([committed]); expect(JSON.stringify(projected)).toContain(explicit); expect(JSON.stringify(projected)).not.toMatch(privateMarkers);
      }
      const wrapper = { role, text: explicit, isError: true, raw: { role, content: [{ type: "text", text: explicit }], errorMessage: raw } };
      expect(messageTextWithOrigin(wrapper)).toMatchObject({ text: explicit, origin: "precomputed" });
      expect(JSON.stringify(assistantPreview([wrapper]))).toContain(explicit); expect(JSON.stringify(assistantPreview([wrapper]))).not.toMatch(privateMarkers);
    }
  });
  it("tracks diagnostic provenance on assistant fallback and appended suffix parts without changing trusted parts", async () => {
    const raw = '{"signature":"PRIVATE_SIGNATURE","technical":{"token":"PRIVATE_TOKEN"}}';
    for (const [reason, prefix] of [[raw, '{"signature":'], ["https://user:PRIVATE_TOKEN@host.test/private", "https://user:"], ["data:text/plain;base64,PRIVATE_TOKEN", "data:text/plain;base64,"]]) for (const content of [[], [{ type: "text", text: prefix }], [{ type: "thinking", thinking: "Visible thought", signature: "PRIVATE_TOKEN" }, { type: "text", text: prefix }]]) {
      const source = { role: "assistant", isError: false, text: "", raw: { role: "assistant", content, errorMessage: reason } };
      const trusted = assistantParts(presentationMessage(source));
      expect(trusted.some(part => part.kind === "text" && privateMarkers.test(part.text))).toBe(true);
      expect(trusted.some(part => part.kind === "text" && part.errorFallback !== undefined)).toBe(true);
      for (const preview of [assistantPreview([source]), await cold([source]), applyPreviewEvent(undefined, { type: "message_start", message: source }), applyPreviewEvent(undefined, { type: "message_end", message: source }), applyPreviewEvent(undefined, { type: "message_update", assistantMessageEvent: { type: "text_delta", partial: source } })]) {
        expect(JSON.stringify(preview)).not.toMatch(privateMarkers); expect(JSON.stringify(preview)).not.toMatch(/errorFallback|errorReason|rawReason/);
      }
    }
    const visible = '{"authored":"visible content"}';
    const explicit = { role: "assistant", isError: false, text: visible, raw: { role: "assistant", content: [{ type: "text", text: visible }], errorMessage: raw } };
    expect(JSON.stringify(assistantPreview([explicit]))).toContain("visible content"); expect(JSON.stringify(assistantPreview([explicit]))).not.toMatch(privateMarkers);
    const ordinary = { role: "assistant", isError: false, text: "", raw: { role: "assistant", content: [{ type: "text", text: "Visible prefix" }], errorMessage: "Visible prefix plus safe diagnostic" } };
    const expected = assistantParts(presentationMessage(ordinary)).flatMap(part => part.kind === "text" ? [part.text] : []);
    const preview = assistantPreview([ordinary]); expect(preview.status).toBe("ready"); if (preview.status === "ready") expect(preview.messages?.[0].parts?.map(part => part.text)).toEqual(expected);
  });
  it("keeps authored precomputed content and scrubs long canonical precomputed diagnostics", () => {
    const authored = '{"authored":"visible content"}';
    const explicit = { role: "user", text: authored, raw: { role: "user", content: [{ type: "text", text: authored }], errorMessage: authored } };
    expect(messageTextWithOrigin(explicit)).toMatchObject({ text: authored, origin: "precomputed" });
    expect(JSON.stringify(assistantPreview([explicit]))).toContain("visible content");
    const raw = opaque.at(-1)!;
    const diagnostic = { role: "system", text: normalizeAssistantError(raw), raw: { role: "system", content: [{ type: "text", text: "Explicit visible content" }], errorMessage: raw } };
    expect(messageTextWithOrigin(diagnostic).origin).toBe("error");
    expect(assistantPreview([diagnostic])).toMatchObject({ status: "ready", text: "Assistant error (details omitted)" });
  });
  it("keeps nonrendered logical records in cold classification context without exposing their diagnostics", async () => {
    const source = [{ role: "assistant", content: "Partial", stopReason: "aborted" }, { role: "custom", display: true, content: [], errorMessage: opaque[0] }];
    const loaded = assistantPreview(source); const saved = await cold(source);
    expect(saved.runtimeStatus).toEqual(loaded.runtimeStatus); expect(saved.runtimeStatus).toBeUndefined();
    expect(JSON.stringify(saved)).not.toMatch(privateMarkers); expect(JSON.stringify(loaded)).not.toMatch(privateMarkers);
  });
  it("preserves explicit user/custom content, mixed parts and refs-only reports instead of treating visible content as a fallback", () => {
    const raw = opaque[0];
    for (const role of ["user", "system", "unknown", "custom"]) {
      const source = { role, isError: true, display: true, customType: "orchestrator", content: [{ type: "text", text: '{"visible":"explicit user content"}' }, { type: "thinking", thinking: "not prose" }], errorMessage: raw, details: { workers: [{ sessionId: "safe-worker", name: "Scout" }], private: "PRIVATE_TOKEN" } };
      const preview = assistantPreview([source]); expect(JSON.stringify(preview)).toContain("explicit user content"); expect(JSON.stringify(preview)).not.toMatch(privateMarkers);
    }
    const refs = assistantPreview([{ role: "custom", display: true, customType: "orchestrator", content: [], errorMessage: raw, details: { workers: [{ sessionId: "safe-worker", name: "Scout" }] } }]);
    expect(JSON.stringify(refs)).not.toMatch(privateMarkers); expect(JSON.stringify(refs)).toContain("safe-worker");
  });
  it("selects tool/bash output fallbacks before sanitization, including empty/blank/raw content", async () => {
    const raw = opaque[0];
    const cases = [] as Record<string, unknown>[];
    for (const role of ["toolResult", "bashExecution"]) for (const content of [undefined, [], "", "   ", [{ type: "text", text: "  " }]]) {
      cases.push({ role, toolName: "read", ...(role === "toolResult" ? { isError: true } : { exitCode: 1 }), content, output: raw });
      cases.push({ role, toolName: "read", raw: { role, ...(role === "toolResult" ? { isError: true } : { exitCode: 1 }), content, output: raw } });
    }
    for (const source of cases) {
      for (const preview of [assistantPreview([source]), await cold([source]), applyPreviewEvent(undefined, { type: "message_start", message: source }), applyPreviewEvent(undefined, { type: "message_end", message: source }), applyPreviewEvent(undefined, { type: "tool_execution_end", toolName: "read", isError: true, result: source }), applyPreviewEvent(undefined, { type: "tool_execution_update", toolName: "read", partialResult: source })]) expect(JSON.stringify(preview)).not.toMatch(privateMarkers);
    }
  });
  it("never stringifies unknown object/array metadata as an error reason", () => {
    for (const raw of [{ signature: "PRIVATE_SIGNATURE", technical: { token: "PRIVATE_TOKEN" } }, [{ token: "PRIVATE_TOKEN" }], { error: { message: { signature: "PRIVATE_SIGNATURE" } } }]) {
      expect(JSON.stringify(assistantPreview([error(raw)]))).not.toMatch(privateMarkers);
      expect(JSON.stringify(applyPreviewEvent(undefined, { type: "auto_retry_start", attempt: 1, errorMessage: raw }))).not.toMatch(privateMarkers);
    }
  });
  it("keeps known human-message fields and finite status labels but never object/array/primitive fallback", () => {
    expect(publicFailureReason('{"error":{"message":"Service unavailable"},"signature":"PRIVATE_SIGNATURE"}')).toBe("Error: Service unavailable");
    expect(publicFailureReason({ error: { message: { token: "PRIVATE_TOKEN" } } })).toBe("Assistant error (details omitted)");
    expect(publicFailureReason('PRIVATE_SIGNATURE: 429 {"token":"PRIVATE_TOKEN"}')).toBe("Throttling error (429)");
    expect(publicFailureReason('Error: {"error":{"message":"https://user:PRIVATE_TOKEN@host.test/private"}}')).not.toMatch(privateMarkers);
  });
  it("protects real cold reads and exact retry aggregation/top-level compatibility text", async () => {
    for (const raw of opaque) expect(JSON.stringify(await cold([error(raw)]))).not.toMatch(privateMarkers);
    const raw = 'PRIVATE_SIGNATURE: 429 {"token":"PRIVATE_TOKEN"}';
    for (const messages of [Array.from({ length: 70 }, () => error(raw)), [...Array.from({ length: 70 }, () => error(raw)), { role: "assistant", content: "Recovered" }]]) {
      for (const preview of [assistantPreview(messages), await cold(messages)]) {
        expect(JSON.stringify(preview)).not.toMatch(privateMarkers);
        expect(JSON.stringify(preview)).toContain(messages.length === 70 ? "failed after 70 attempts" : "retried 70 attempts");
      }
    }
  });
  it("does not change trusted main diagnostics and feeds safe fields through the same formatter", () => {
    const raw = opaque[0]; const trusted = messagePresentation(presentationMessage(error(raw)));
    expect(JSON.stringify(trusted)).toMatch(privateMarkers);
    const original = retryFailureInfo({ errorMessage: raw, attempt: 2, maxAttempts: 5, delayMs: 1200 });
    const safe = publicFailureInfo(original); expect(JSON.stringify(safe)).not.toMatch(privateMarkers); expect(safe).not.toHaveProperty("raw"); expect(safe).not.toHaveProperty("body");
    expect(retryPresentation(safe, "start").subtitle).toBe("Assistant error (details omitted) · retrying (attempt 2/5) in 1s…");
  });
});
