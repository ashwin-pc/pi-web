import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import type { Page } from "@playwright/test";

// Original configureVariant observer. Casts are erased; actual frames/clocks
// and the original 75ms batching option remain untouched.
async function configureVariant(page: Page, variant: "plain" | "batched") {
  await page.addInitScript((enabled) => {
    const observed = globalThis as typeof globalThis & {
      __PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__?: { streamingMarkdown?: boolean; streamingBatchMs?: number };
      __streamFirstDeltaAt?: number;
    };
    observed.__PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__ = { streamingMarkdown: enabled, streamingBatchMs: 75 };
    const NativeWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = class extends NativeWebSocket {
      constructor(...args: any[]) {
        super(...args as [string | URL, (string | string[])?]);
        this.addEventListener("message", (event) => {
          try {
            const raw = String(event.data);
            JSON.parse(raw);
            if (raw.includes('"message_update"') && raw.includes('"text_delta"')) observed.__streamFirstDeltaAt ??= performance.now();
          } catch { /* non-JSON frame */ }
        });
      }
    } as typeof WebSocket;
  }, variant === "batched");
}

test("base-9aa1982f49b5 streaming-markdown:219-253 live prefixes stay sanitized and resolve late references before settlement", async ({ sdkApp: app, page }) => {
  // Original downstream delivery hold, not a provider/SDK producer gate.
  let release = () => {};
  let interceptions = 0;
  await page.routeWebSocket("**/ws?*", (socket) => {
    interceptions++;
    const server = socket.connectToServer();
    const buffered: (string | Buffer)[] = [];
    let held = false;
    let released = false;
    release = () => {
      released = true;
      for (const message of buffered.splice(0)) socket.send(message);
    };
    server.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (!released && frame.type === "agent_event" && frame.event?.assistantMessageEvent?.type === "text_end" && frame.event.assistantMessageEvent.contentIndex === 0) held = true;
      if (held && !released) buffered.push(message);
      else socket.send(message);
    });
  });
  await configureVariant(page, "batched");
  const fixture = await ScriptedProviderPage.prepareSanitizedStream(app, page);
  const target = new URL("/", app.listenerReceipt.origin);
  target.searchParams.set("sessionId", fixture.binding.sessionId);
  await page.goto(target.href);
  await page.locator("#prompt").fill("streaming markdown benchmark paced interaction pause");
  await page.locator("#primaryButton").click();
  expect(interceptions).toBeGreaterThan(0);
  const live = page.locator(".message.assistant .body.markdownBody:not([data-markdown-rendered])").first();
  await expect(live.locator("table")).toBeVisible({ timeout: 15_000 });
  await expect(live.locator("code.language-ts")).toContainText("accumulate");
  await expect(live.locator('a[href="https://example.com/streaming"]')).toHaveText("reference link");
  await expect(live.locator("script")).toHaveCount(0);
  expect(await page.evaluate(() => (globalThis as typeof globalThis & { __streamingUnsafe?: boolean }).__streamingUnsafe)).not.toBe(true);
  release();
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 20_000 });
  await fixture.drainAndVerify();
});
