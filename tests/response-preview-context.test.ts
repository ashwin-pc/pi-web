import { expect, it } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { assistantPreview, type ResponsePreview } from "../server/shared/responsePreview.js";
import { ResponsePreviewReader, savedResponsePreview, PREVIEW_SCAN_BYTES } from "../server/session/responsePreview.js";
import type { PiWebSession } from "../server/types.js";

function semantic(value: ResponsePreview) {
  const { completedKeys: _keys, ...rest } = value;
  return rest.status === "ready" ? { ...rest, messages: rest.messages?.map(({ id: _id, ...message }) => message) } : rest;
}
async function compare(manager: SessionManager) {
  const root = await mkdtemp(join(tmpdir(), "preview-sdk-context-"));
  try {
    const file = join(root, "session.jsonl");
    await writeFile(file, [manager.getHeader(), ...manager.getEntries()].filter(Boolean).map(entry => JSON.stringify(entry)).join("\n") + "\n");
    const projected = manager.buildSessionProjection();
    expect(manager.buildSessionContext().messages).toEqual(projected.messages);
    expect(manager.getBranch().at(-1)?.id).toBe(manager.getLeafId());
    const value = { sessionId: "actual-context", sessionFile: file, messages: projected.messages, agent: { state: { messages: projected.messages } }, sessionManager: manager, isStreaming: false, isRetrying: false } as unknown as PiWebSession;
    const reader = new ResponsePreviewReader({ loaded: () => value, locate: async () => ({ path: file }) });
    const loaded = (await reader.read(["actual-context"], { latest: () => 0, interval: () => "clean" })).previews["actual-context"];
    const cold = await savedResponsePreview(file); reader.dispose();
    return { loaded, cold, canonical: assistantPreview(projected.messages) };
  } finally { await rm(root, { recursive: true, force: true }); }
}
const append = (manager: SessionManager, message: object) => manager.appendMessage(message as any);

it("real SDK branch_summary is visible in both loaded and cold projections, not an old adjacent branch", async () => {
  const manager = SessionManager.inMemory();
  const old = append(manager, { role: "assistant", content: "OLD RESPONSE", timestamp: 1 });
  const discarded = append(manager, { role: "assistant", content: "DISCARDED SIBLING", timestamp: 1 });
  const summary = manager.branchWithSummary(old, "LATEST BRANCH SUMMARY");
  const result = await compare(manager);
  expect(semantic(result.cold)).toEqual(semantic(result.canonical)); expect(semantic(result.loaded)).toEqual(semantic(result.canonical));
  expect(JSON.stringify(result.cold)).toContain("LATEST BRANCH SUMMARY"); expect(JSON.stringify(result.loaded)).not.toContain("No visible text");
  expect(result.cold.completedKeys).toContain(`${summary}:0`); expect(result.cold.completedKeys).not.toContain(`${discarded}:0`);
});
it("real SDK compaction checkpoint/summary ordinals and kept range do not pair a discarded tool call", async () => {
  const manager = SessionManager.inMemory();
  append(manager, { role: "system", content: "CHECKPOINT SYSTEM", timestamp: 1 });
  const discarded = append(manager, { role: "assistant", content: [{ type: "toolCall", id: "old|call", name: "read" }, { type: "toolCall", id: "x".repeat(1025), name: "discarded-unsupported" }, { type: "text", text: "DISCARDED OLD ANSWER" }], timestamp: 1 });
  const kept = append(manager, { role: "user", content: "KEPT REQUEST", timestamp: 1 });
  const summary = manager.appendCompaction("LATEST COMPACTION SUMMARY", kept, 4200);
  append(manager, { role: "toolResult", toolCallId: "old|call", toolName: "read", content: "late result", isError: false, timestamp: 1 });
  const result = await compare(manager);
  expect(semantic(result.cold)).toEqual(semantic(result.canonical)); expect(semantic(result.loaded)).toEqual(semantic(result.canonical));
  expect(JSON.stringify(result.cold)).toContain("LATEST COMPACTION SUMMARY"); expect(JSON.stringify(result.cold)).not.toContain("DISCARDED OLD ANSWER");
  for (const preview of [result.cold, result.loaded]) {
    expect(preview.completedKeys).toEqual(expect.arrayContaining([`${summary}:0`, `${summary}:1`]));
    expect(preview.completedKeys).not.toContain(`${discarded}:0`); expect(preview.runtimeStatus?.title).toBe("response incomplete");
  }
});
it("real SDK summary-only compaction uses its self firstKept sentinel without false uncertainty", async () => {
  const manager = SessionManager.inMemory(); append(manager, { role: "system", content: "SYSTEM CHECKPOINT", timestamp: 1 });
  append(manager, { role: "assistant", content: "DISCARDED RESPONSE", timestamp: 1 });
  const summary = manager.appendCompaction("ONLY SUMMARY", null, 2000);
  const result = await compare(manager);
  expect(semantic(result.cold)).toEqual(semantic(result.canonical)); expect(semantic(result.loaded)).toEqual(semantic(result.canonical));
  expect(result.cold.uncertain).not.toBe(true); expect(result.cold.completedKeys).toEqual([`${summary}:0`, `${summary}:1`]);
});
it("real context_edit replacements/removal follow canonical projection; arbitrary custom.summary stays private", async () => {
  const manager = SessionManager.inMemory(); append(manager, { role: "user", content: "REQUEST", timestamp: 1 });
  const response = append(manager, { role: "assistant", content: "OLD RESPONSE", timestamp: 1 });
  manager.appendContextEdit(response, { content: "EDITED RESPONSE" });
  manager.appendCustomMessageEntry("internal", "PRIVATE HIDDEN", false, { summary: "PRIVATE TECHNICAL SUMMARY" });
  let result = await compare(manager);
  expect(semantic(result.cold)).toEqual(semantic(result.canonical)); expect(semantic(result.loaded)).toEqual(semantic(result.canonical));
  expect(JSON.stringify(result.cold)).toContain("EDITED RESPONSE"); expect(JSON.stringify(result.cold)).not.toMatch(/OLD RESPONSE|PRIVATE/);
  manager.appendContextEdit(response, null); result = await compare(manager);
  expect(semantic(result.cold)).toEqual(semantic(result.canonical)); expect(semantic(result.loaded)).toEqual(semantic(result.canonical));
  expect(JSON.stringify(result.cold)).not.toContain("EDITED RESPONSE");
  expect(JSON.stringify(assistantPreview([{ role: "custom", customType: "orchestrator", content: "visible", summary: "PRIVATE TECHNICAL SUMMARY" }]))).not.toContain("PRIVATE TECHNICAL SUMMARY");
});
it("missing compaction kept ancestry beyond the byte cut yields a useful explicitly uncertain canonical tail", async () => {
  const manager = SessionManager.inMemory(); append(manager, { role: "system", content: "CHECKPOINT", timestamp: 1 });
  const kept = append(manager, { role: "user", content: "OLD KEPT REQUEST", timestamp: 1 });
  manager.appendCustomEntry("filler", { blob: "x".repeat(PREVIEW_SCAN_BYTES) });
  const summary = manager.appendCompaction("BOUNDED SUMMARY", kept, 9000);
  append(manager, { role: "assistant", content: "USEFUL CURRENT TAIL", timestamp: 1 });
  const result = await compare(manager);
  expect(result.cold).toMatchObject({ status: "ready", incomplete: true, uncertain: true, text: "USEFUL CURRENT TAIL" });
  expect(JSON.stringify(result.cold)).toContain("BOUNDED SUMMARY"); expect(JSON.stringify(result.cold)).not.toContain("OLD KEPT REQUEST");
  expect(result.cold.completedKeys).toEqual(expect.arrayContaining([`${summary}:0`, `${summary}:1`]));
});
it("context-edit targets outside the 256-entry branch budget cannot fabricate older context", async () => {
  const manager = SessionManager.inMemory(); const target = append(manager, { role: "user", content: "OLD REQUEST", timestamp: 1 });
  for (let i = 0; i < 300; i++) manager.appendCustomEntry("metadata", { index: i });
  manager.appendContextEdit(target, { content: "EDITED OUTSIDE BUDGET" });
  append(manager, { role: "assistant", content: "USEFUL CURRENT TAIL", timestamp: 1 });
  const result = await compare(manager);
  expect(result.cold).toMatchObject({ status: "ready", incomplete: true, uncertain: true, text: "USEFUL CURRENT TAIL" });
  expect(JSON.stringify(result.cold)).not.toContain("EDITED OUTSIDE BUDGET"); expect(JSON.stringify(result.loaded)).toContain("EDITED OUTSIDE BUDGET");
});
