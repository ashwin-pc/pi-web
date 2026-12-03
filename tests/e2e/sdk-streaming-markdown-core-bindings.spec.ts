import { test, expect } from "./helpers/scriptedProviderTest.js";
import type { Page } from "@playwright/test";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { streamingMarkdownFixtureBlocks } from "../fixtures/scriptedProviderMarkdown.js";

type Variant = "plain" | "batched";
type Profile = "paced" | "bursty";
type BrowserMetrics = {
  elapsedMs: number;
  firstDomMutationMs: number | null;
  firstReceivedDeltaMs: number | null;
  firstAssistantOutputMs: number | null;
  firstFormattedContentMs: number | null;
  lastMutationMs: number | null;
  mutationCallbacks: number;
  mutationRecords: number;
  addedNodes: number;
  characterDataRecords: number;
  markdownSnapshots: number;
  maxFrameGapMs: number;
  p95FrameGapMs: number;
  longTasks: { duration: number; startTime: number }[];
};

declare global {
  var __PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__: Window["__PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__"];
  var __streamFirstDeltaAt: Window["__streamFirstDeltaAt"];
  interface Window {
    __PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__?: { streamingMarkdown?: boolean; streamingBatchMs?: number };
    __streamFirstDeltaAt?: number;
    __streamBench?: {
      start: number;
      firstMutation: number | null;
      firstAssistant: number | null;
      firstFormatted: number | null;
      lastMutation: number | null;
      callbacks: number;
      records: number;
      addedNodes: number;
      characterData: number;
      markdownSnapshots: number;
      frames: number[];
      longTasks: { duration: number; startTime: number }[];
      stop(): BrowserMetrics;
    };
  }
}

// Original browser-only helpers: observe actual SDK frames/DOM, never replace
// transport or fabricate lifecycle state. Configure before the owned navigation.
async function configureVariant(page: Page, variant: Variant) {
  await page.addInitScript((enabled) => {
    globalThis.__PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__ = { streamingMarkdown: enabled, streamingBatchMs: 75 };
    const NativeWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = class extends NativeWebSocket {
      constructor(...args: [string | URL, (string | string[])?]) {
        super(...args);
        this.addEventListener("message", (event) => {
          try {
            const raw = String(event.data);
            JSON.parse(raw);
            if (raw.includes('"message_update"') && raw.includes('"text_delta"')) globalThis.__streamFirstDeltaAt ??= performance.now();
          } catch { /* non-JSON frame */ }
        });
      }
    } as typeof WebSocket;
  }, variant === "batched");
}

async function startMetrics(page: Page) {
  await page.evaluate(() => {
    const root = document.querySelector("#messages");
    if (!root) throw new Error("messages root missing");
    globalThis.__streamFirstDeltaAt = undefined;
    const existingAssistantBodies = new Set(document.querySelectorAll(".message.assistant .body"));
    const state = {
      start: performance.now(), firstMutation: null as number | null, firstAssistant: null as number | null,
      firstFormatted: null as number | null, lastMutation: null as number | null,
      callbacks: 0, records: 0, addedNodes: 0, characterData: 0, markdownSnapshots: 0,
      frames: [] as number[], longTasks: [] as { duration: number; startTime: number }[], stopped: false,
    };
    const mutations = new MutationObserver((records) => {
      const now = performance.now();
      state.firstMutation ??= now;
      state.lastMutation = now;
      state.callbacks += 1;
      state.records += records.length;
      state.addedNodes += records.reduce((sum, record) => sum + record.addedNodes.length, 0);
      state.characterData += records.filter((record) => record.type === "characterData").length;
      if (document.querySelector(".message.assistant .body.markdownBody:not([data-markdown-rendered])")) state.markdownSnapshots += 1;
      const liveAssistant = Array.from(document.querySelectorAll<HTMLElement>(".message.assistant .body")).find((body) => !existingAssistantBodies.has(body));
      if (liveAssistant?.textContent?.trim()) state.firstAssistant ??= now;
      if (liveAssistant?.querySelector("h1,h2,strong,pre,table,a")) state.firstFormatted ??= now;
    });
    mutations.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "data-markdown-rendered"] });
    let previous = performance.now();
    const frame = (now: number) => { state.frames.push(now - previous); previous = now; if (!state.stopped) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    const longTaskObserver = typeof PerformanceObserver === "function" ? new PerformanceObserver((list) => {
      state.longTasks.push(...list.getEntries().map((entry) => ({ duration: entry.duration, startTime: entry.startTime })));
    }) : null;
    try { longTaskObserver?.observe({ type: "longtask", buffered: true }); } catch { /* unsupported */ }
    window.__streamBench = { ...state, stop: () => {
      state.stopped = true; mutations.disconnect(); longTaskObserver?.disconnect();
      const sortedFrames = [...state.frames].sort((a, b) => a - b);
      return {
        elapsedMs: performance.now() - state.start,
        firstDomMutationMs: state.firstMutation === null ? null : state.firstMutation - state.start,
        firstReceivedDeltaMs: globalThis.__streamFirstDeltaAt === undefined ? null : globalThis.__streamFirstDeltaAt - state.start,
        firstAssistantOutputMs: state.firstAssistant === null ? null : state.firstAssistant - state.start,
        firstFormattedContentMs: state.firstFormatted === null ? null : state.firstFormatted - state.start,
        lastMutationMs: state.lastMutation === null ? null : state.lastMutation - state.start,
        mutationCallbacks: state.callbacks, mutationRecords: state.records, addedNodes: state.addedNodes,
        characterDataRecords: state.characterData, markdownSnapshots: state.markdownSnapshots,
        maxFrameGapMs: sortedFrames.at(-1) || 0,
        p95FrameGapMs: sortedFrames[Math.floor(sortedFrames.length * 0.95)] || 0,
        longTasks: state.longTasks.filter((entry) => entry.startTime >= state.start),
      };
    } };
  });
}

async function runStream(page: Page, profile: Profile, suffix = "") {
  await expect(page.locator("#prompt")).toBeVisible();
  await startMetrics(page);
  await page.locator("#prompt").fill(`streaming markdown benchmark ${profile} ${suffix}`);
  await page.locator("#primaryButton").click();
  await expect(page.locator("#stopButton")).toBeVisible();
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 20_000 });
  await expect(page.locator(".message.assistant", { hasText: "Final line confirms" })).toBeVisible();
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return page.evaluate(() => window.__streamBench!.stop());
}

async function assertFinalConversation(page: Page) {
  const joined = (await page.locator(".message.assistant .body").allTextContents()).join("\n");
  expect(joined).toContain("This deliberately long response mixes strong emphasis");
  expect(joined).toContain("Final line confirms every pending batch is flushed before settlement.");
  expect(joined).toContain("Item 12: a paced or bursty fragment");
  expect(streamingMarkdownFixtureBlocks[0].length + streamingMarkdownFixtureBlocks[1].length).toBeGreaterThan(5_000);
  await expect(page.locator(".message.assistant h1", { hasText: "Streaming renderer benchmark" })).toHaveCount(1);
  expect(await page.locator(".message.assistant table").count()).toBeGreaterThanOrEqual(1);
  await expect(page.locator(".message.assistant pre code.language-ts", { hasText: "accumulate" })).toHaveCount(1);
  const benchmarkMessages = page.locator("#messages > .message.assistant").filter({ hasText: /Streaming renderer benchmark|After the tool call/ });
  await expect(benchmarkMessages).toHaveCount(2);
  await expect(benchmarkMessages.nth(0)).toContainText("Streaming renderer benchmark");
  await expect(benchmarkMessages.nth(1)).toContainText("After the tool call");
  await expect(page.locator(".toolCard", { hasText: "read" })).toBeVisible();
  const diagram = page.locator(".message.assistant .mermaidDiagram");
  await diagram.scrollIntoViewIfNeeded();
  await expect(diagram.locator(":scope > svg")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".message.assistant .htmlPreview iframe").contentFrame().locator(".ok")).toHaveText("Sandboxed preview");
  expect(await page.evaluate(() => (globalThis as typeof globalThis & { __streamingUnsafe?: boolean }).__streamingUnsafe)).not.toBe(true);
  await expect(page.locator(".message.assistant script")).toHaveCount(0);
}

for (const variant of ["plain", "batched"] as const) {
  for (const profile of ["paced", "bursty"] as const) {
    test(`base-4f9d0e440eb9 streaming-markdown:155-168 ${variant} ${profile} stream settles to the complete rich markdown transcript`, async ({ sdkApp: app, page }) => {
      await configureVariant(page, variant);
      const owner = await ScriptedProviderPage.openMarkdown(app, page, profile === "paced" ? "markdownCorePaced" : "markdownCoreBursty");
      const metrics = await runStream(page, profile);
      await assertFinalConversation(page);
      expect(metrics.mutationCallbacks).toBeGreaterThan(0);
      expect(metrics.elapsedMs).toBeLessThan(20_000);
      if (variant === "batched") expect(metrics.markdownSnapshots).toBeGreaterThan(0);
      else expect(metrics.markdownSnapshots).toBe(0);
      // Only after every original UI/performance oracle: actual SDK/tool proof.
      await app.markdownDrain(owner.binding);
    });
  }
}

test("base-a37bab7dbbd7 streaming-markdown:169-203 batched streaming preserves scroll-away intent and a selection in stable content", async ({ sdkApp: app, page }) => {
  await configureVariant(page, "batched");
  const owner = await ScriptedProviderPage.openMarkdown(app, page, "markdownSelectionPaced");
  await page.locator("#prompt").fill("streaming markdown benchmark paced");
  await page.locator("#primaryButton").click();
  const stableText = page.locator(".message.assistant p", { hasText: "This deliberately long response" });
  await expect(stableText).toContainText("avoid executing unsafe markup", { timeout: 10_000 });
  const messages = page.locator("#messages");
  // Preserve real viewport movement and the original tall-viewport bounds.
  await expect.poll(() => messages.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(200);
  await expect(page.locator("#stopButton")).toBeVisible();
  await messages.hover();
  await page.mouse.wheel(0, -600);
  await expect.poll(() => messages.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeGreaterThan(48);
  await stableText.evaluate((element) => {
    const node = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    if (!node) throw new Error("selection text missing");
    const range = document.createRange(); range.setStart(node, 0); range.setEnd(node, Math.min(24, node.textContent?.length || 0));
    const selection = getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
    (globalThis as typeof globalThis & { __selectedStableParagraph?: Element }).__selectedStableParagraph = element;
  });
  const selected = await page.evaluate(() => getSelection()?.toString() || "");
  await expect(page.locator(".message.assistant", { hasText: "Paragraph 8 explains" })).toBeVisible({ timeout: 10_000 });
  expect(await page.evaluate(() => ({
    text: getSelection()?.toString() || "",
    sameNode: (globalThis as typeof globalThis & { __selectedStableParagraph?: Element }).__selectedStableParagraph?.isConnected === true,
  }))).toEqual({ text: selected, sameNode: true });
  await expect(page.locator(".jumpToLatestButton")).toBeVisible();
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 20_000 });
  await app.markdownDrain(owner.binding);
});
