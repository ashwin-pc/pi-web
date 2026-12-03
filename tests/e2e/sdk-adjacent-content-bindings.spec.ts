import { test, expect, exactAttempt, sentOnce } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { record } from "../fixtures/scriptedProviderHostApp.js";

// Preserve the original configureVariant("batched") hook before navigation,
// including its passive observation of real WebSocket text-delta frames.
// This observer never intercepts, replaces or synthesizes an agent event.
test("base-6f1b444b474c streaming-markdown:205-218 adjacent content indexes retain distinct assistant bodies without a tool boundary", async ({ sdkApp: app, page }) => {
  await page.addInitScript((enabled) => {
    const observed = globalThis as typeof globalThis & {
      __PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__?: { streamingMarkdown?: boolean; streamingBatchMs?: number };
      __streamFirstDeltaAt?: number;
    };
    observed.__PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__ = { streamingMarkdown: enabled, streamingBatchMs: 75 };
    const NativeWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = class extends NativeWebSocket {
      constructor(...args: [string | URL, (string | string[])?]) {
        super(...args);
        this.addEventListener("message", (event) => {
          try {
            const raw = String(event.data);
            JSON.parse(raw);
            if (raw.includes('"message_update"') && raw.includes('"text_delta"')) observed.__streamFirstDeltaAt ??= performance.now();
          } catch { /* non-JSON frame */ }
        });
      }
    } as typeof WebSocket;
  }, true);
  // Canonical fresh SDK isolation replaces mock/reset; no seed is required by
  // this case's actual oracles, and no readiness gate postpones its observer.
  const owner = await ScriptedProviderPage.open(app, page, "markdownAdjacent", "reset-only");
  await page.locator("#prompt").fill("streaming markdown adjacent indexes");
  await page.locator("#primaryButton").click();
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 10_000 });
  const blocks = page.locator("#messages > .message.assistant").filter({ hasText: /Adjacent block (zero|one)/ });
  await expect(blocks).toHaveCount(2);
  await expect(blocks.nth(0)).toContainText("First independent buffer");
  await expect(blocks.nth(0)).not.toContainText("Second independent buffer");
  await expect(blocks.nth(1)).toContainText("Second independent buffer");

  // Additional scoped SDK proof follows every original UI oracle. Exactly one
  // assistant owns two separate text parts, not two fabricated messages or a
  // concatenated single part, and there is no tool-call/result boundary.
  await app.control.waitMarker(owner.binding.sessionId, 1, "done");
  await app.idle(owner.binding.sessionId, true);
  const messages = await sentOnce(app, owner.binding);
  const assistants = messages.filter(message => message.role === "assistant");
  expect(assistants).toHaveLength(1);
  expect(record(assistants[0]?.raw).content).toEqual([
    { type: "text", text: "## Adjacent block zero\n\nFirst independent buffer." },
    { type: "text", text: "## Adjacent block one\n\nSecond independent buffer." },
  ]);
  expect(messages.some(message => message.role === "toolResult")).toBe(false);
  exactAttempt(app, owner.binding, "done");
});
