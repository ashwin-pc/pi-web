import { expect, test } from "@playwright/test";
import type { MessageDto } from "../../server/session/dto.js";
import { nextRealtimeHello } from "./helpers/realtimeReady.js";

const original = "[pi-web-dispatch:12345678-1234-1234-1234-123456789abc]\n\n[pi-web orchestrated worker] Full instructions.\n\nTASK: Run the isolated checks.";
const committed = {
  role: "user", entryId: "live-task-entry", text: original,
  presentation: { layout: "brief", label: "Assigned task", preview: "Run the isolated checks.", body: "Run the isolated checks.", sourceSessionId: "mock-older" },
} satisfies MessageDto;

test("live annotated commit replaces its raw bubble in place without disturbing streaming or replay", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  const hello = nextRealtimeHello(page);
  await page.goto("/");
  await hello;
  // A realtime hello can precede initial transcript hydration. Start counting
  // only once the actual app is ready, not while its bootstrap GET is pending.
  await page.locator("#prompt").fill("fixture readiness");
  await expect(page.locator("#primaryButton")).toBeEnabled();
  await page.locator("#prompt").fill("");
  let transcriptFetches = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/messages") transcriptFetches++; });
  const publish = async (data: Record<string, unknown>) => {
    expect((await page.request.post("/api/mock/event", { data })).ok()).toBe(true);
  };
  const event = (event: Record<string, unknown>) => publish({ type: "agent_event", sessionId: "mock-current", event });
  await event({ type: "agent_start" });
  await event({ type: "message_end", message: { role: "user", content: [{ type: "text", text: original }] } });
  await expect(page.locator(".message.user").filter({ hasText: original })).toHaveCount(1);
  await expect(page.locator(".customMessageReport--brief")).toHaveCount(0);
  await event({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
  await event({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Streaming prefix" } });
  const assistant = page.locator(".message.assistant").last();
  await expect(assistant).toContainText("Streaming prefix");
  await assistant.evaluate(element => { element.dataset.liveIdentity = "retained"; });
  await publish({ type: "committed_message", sessionId: "mock-current", message: committed });
  const brief = page.locator('.customMessageReport--brief[data-entry-id="live-task-entry"]');
  await expect(brief).toHaveCount(1);
  await expect(page.locator(".message.user").filter({ hasText: original })).toHaveCount(0);
  await expect(assistant).toHaveAttribute("data-live-identity", "retained");
  expect(await brief.evaluate(element => Boolean(element.nextElementSibling?.classList.contains("assistant")))).toBe(true);
  await publish({ type: "committed_message", sessionId: "mock-current", message: committed });
  await expect(brief).toHaveCount(1);
  await publish({ type: "committed_message", sessionId: "mock-current", replay: true, message: committed });
  await expect(brief).toHaveCount(1);
  await event({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: " and suffix" } });
  await expect(assistant).toContainText("Streaming prefix and suffix");
  await expect(assistant).toHaveAttribute("data-live-identity", "retained");
  // Identical-looking unannotated text is still a normal user message.
  await event({ type: "message_end", message: { role: "user", content: [{ type: "text", text: original }] } });
  await publish({ type: "committed_message", sessionId: "mock-current", message: { role: "user", entryId: "ordinary-live", text: original } });
  await expect(page.locator(".message.user").filter({ hasText: original })).toHaveCount(1);
  await expect(brief).toHaveCount(1);
  expect(transcriptFetches).toBe(0);
});

test("ambiguous identical early prompts use canonical hydration rather than guessing", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  let canonical: MessageDto[] = [];
  await page.route("**/api/messages?*", route => route.fulfill({ json: { messages: canonical } }));
  const hello = nextRealtimeHello(page);
  await page.goto("/");
  await hello;
  const raw = { type: "agent_event", sessionId: "mock-current", event: {
    type: "message_end", message: { role: "user", content: [{ type: "text", text: original }] },
  } };
  await page.request.post("/api/mock/event", { data: raw });
  await page.request.post("/api/mock/event", { data: raw });
  await expect(page.locator(".message.user").filter({ hasText: original })).toHaveCount(2);
  canonical = [{ role: "user", entryId: "ordinary-earlier", text: original }, committed];
  const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/messages");
  await page.request.post("/api/mock/event", { data: { type: "committed_message", sessionId: "mock-current", message: committed } });
  await refreshed;
  await expect(page.locator('.customMessageReport--brief[data-entry-id="live-task-entry"]')).toHaveCount(1);
  await expect(page.locator('.message.user[data-entry-id="ordinary-earlier"]')).toHaveCount(1);
});
