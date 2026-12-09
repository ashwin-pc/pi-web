import { expect, test } from "@playwright/test";
import type { MessageDto } from "../../server/session/dto.js";
import { nextRealtimeHello } from "./helpers/realtimeReady.js";

const original = "[pi-web-dispatch:12345678-1234-1234-1234-123456789abc]\n\n[pi-web orchestrated worker] Full instructions.\n\nTASK: Run the isolated checks.";
const presentation = { layout: "brief" as const, label: "Assigned task", preview: "Run the isolated checks.", body: "Run the isolated checks.", sourceSessionId: "mock-older" };
const committed = { role: "user", entryId: "live-task-entry", text: original, presentation } satisfies MessageDto;

test("trusted host metadata renders a brief first, without a transient user bubble or committed-user reconciliation", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  const hello = nextRealtimeHello(page);
  await page.goto("/");
  await hello;
  // WebSocket hello does not mean the initial transcript has mounted yet.
  await expect(page.locator(".message.user").filter({ hasText: "Can you add image attachments?" })).toHaveCount(1);
  let transcriptFetches = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/messages") transcriptFetches++; });
  const publish = async (data: Record<string, unknown>) => {
    expect((await page.request.post("/api/mock/event", { data })).ok()).toBe(true);
  };
  const event = (event: Record<string, unknown>) => publish({ type: "agent_event", sessionId: "mock-current", event });
  await page.evaluate(() => {
    const state = window as typeof window & { rawUserInsertions?: number };
    state.rawUserInsertions = 0;
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node instanceof Element) state.rawUserInsertions! += Number(node.matches(".message.user")) + node.querySelectorAll(".message.user").length;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await event({ type: "agent_start" });
  await event({ type: "message_end", presentation, message: { role: "user", content: [{ type: "text", text: original }] } });
  const brief = page.locator(".customMessageReport--brief");
  await expect(brief).toHaveCount(1);
  await expect(brief.locator(".customMessageReportPreview")).toHaveText(presentation.preview);
  expect(await page.evaluate(() => (window as typeof window & { rawUserInsertions?: number }).rawUserInsertions)).toBe(0);
  await brief.evaluate(element => { element.dataset.liveIdentity = "first-render"; });
  await brief.locator(".customMessageReportToggle").click();
  await expect(brief.locator(".customMessageReportBody")).toContainText(presentation.body);
  await brief.locator(".customMessageReportTechnical summary").click();
  await expect(brief.locator(".customMessageReportTechnical pre")).toHaveText(original);
  await event({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
  await event({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Streaming prefix" } });
  const assistant = page.locator(".message.assistant").last();
  await expect(assistant).toContainText("Streaming prefix");
  await assistant.evaluate(element => { element.dataset.liveIdentity = "retained"; });
  await publish({ type: "committed_message", sessionId: "mock-current", message: committed });
  await publish({ type: "committed_message", sessionId: "mock-current", message: committed });
  await expect(brief).toHaveCount(1);
  await expect(brief).toHaveAttribute("data-live-identity", "first-render");
  await expect(assistant).toHaveAttribute("data-live-identity", "retained");
  expect(await brief.evaluate(element => Boolean(element.nextElementSibling?.classList.contains("assistant")))).toBe(true);
  await event({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: " and suffix" } });
  await expect(assistant).toContainText("Streaming prefix and suffix");
  await expect(assistant).toHaveAttribute("data-live-identity", "retained");
  expect(transcriptFetches).toBe(0);
});

test("literal prefixes and SDK message presentation properties remain ordinary user bubbles", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  const hello = nextRealtimeHello(page);
  await page.goto("/");
  await hello;
  await expect(page.locator(".message.user").filter({ hasText: "Can you add image attachments?" })).toHaveCount(1);
  let transcriptFetches = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/messages") transcriptFetches++; });
  for (const message of [
    { role: "user", content: [{ type: "text", text: original }] },
    { role: "user", content: [{ type: "text", text: original }], presentation },
  ]) {
    await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "message_end", message } } });
  }
  await expect(page.locator(".message.user").filter({ hasText: original })).toHaveCount(2);
  await page.request.post("/api/mock/event", { data: { type: "committed_message", sessionId: "mock-current", message: committed } });
  await expect(page.locator(".message.user").filter({ hasText: original })).toHaveCount(2);
  await expect(page.locator(".customMessageReport--brief")).toHaveCount(0);
  // A text excerpt must not hide non-text content, even in a host-annotated frame.
  await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: {
    type: "message_end", presentation, message: { role: "user", content: [
      { type: "text", text: original }, { type: "image", mimeType: "image/png", data: "fixture" },
    ] },
  } } });
  await expect(page.locator(".message.user").filter({ hasText: original })).toHaveCount(3);
  await expect(page.locator(".customMessageReport--brief")).toHaveCount(0);
  expect(transcriptFetches).toBe(0);
});
