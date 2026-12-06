import { test, expect } from "./helpers/scriptedProviderTest.js";
import type { Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { streamingMarkdownFixtureBlocks } from "../fixtures/scriptedProviderMarkdown.js";

// Same two original manual gates, declared before SDK fixture startup so OFF
// remains a true diagnostic skip rather than an unrequested SDK allocation.
test.skip(process.env.PI_WEB_STREAMING_MARKDOWN_BENCHMARK !== "1", "manual diagnostic benchmark");
test.skip(({ browserName }) => browserName !== "chromium", "Chromium metrics benchmark");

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
async function configureBenchmark(page: Page) {
  await page.addInitScript(() => {
    globalThis.__PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__ = { streamingMarkdown: !location.search.includes("streamBaseline=1"), streamingBatchMs: 75 };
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
  });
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

test("base-3d511e0cfecf streaming-markdown:277-319 diagnostic alternating A/B browser benchmark", async ({ sdkApp: app, page }, testInfo) => {
  await configureBenchmark(page);
  // One initial SDK session and Page owner for ALL trials. No seed/warmup user.
  const owner = await ScriptedProviderPage.prepareMarkdownBenchmark(app, page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const trials: Array<Record<string, unknown>> = [];
  const repeats = Math.max(2, Number(process.env.PI_WEB_STREAMING_MARKDOWN_REPEATS || 6));
  for (let index = 0; index < repeats * 2; index += 1) {
    const variant: Variant = index % 2 === 0 ? "plain" : "batched";
    const profile: Profile = Math.floor(index / 2) % 2 === 0 ? "paced" : "bursty";
    const stress = profile === "bursty";
    // Genuine public navigation to the captured metadata leaf, summarize:false.
    // Previous trials remain stored on prior real branches; only active context resets.
    await app.markdownBenchmarkReset(owner.binding, index);
    const target = new URL("/", app.listenerReceipt.origin);
    target.searchParams.set("streamBaseline", variant === "plain" ? "1" : "0"); target.searchParams.set("sessionId", owner.binding.sessionId);
    await page.goto(target.href);
    const before = await cdp.send("Performance.getMetrics");
    const metrics = await runStream(page, profile, stress ? "large stress" : "");
    const after = await cdp.send("Performance.getMetrics");
    const values = (response: typeof before) => Object.fromEntries(response.metrics.map(({ name, value }) => [name, value]));
    const a = values(after); const b = values(before);
    const costs = Object.fromEntries(["TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration"].map((name) => [name, (a[name] || 0) - (b[name] || 0)]));
    trials.push({ index, variant, profile, stress, ...metrics, browserCostsSeconds: costs });
    await assertFinalConversation(page);
    // Native proof stays OUTSIDE CDP interval and after original trial oracles.
    // The last trial's proof is deferred until the ORIGINAL final count oracle.
    if (index + 1 < repeats * 2) {
      await app.markdownBenchmarkTrialProof(owner.binding, index);
      owner.assertMarkdownBenchmarkObservation();
    }
  }
  const outputDir = resolve(".pi/web/artifacts/streaming-markdown");
  await mkdir(outputDir, { recursive: true });
  const rawResults = JSON.stringify({ generatedAt: new Date().toISOString(), repeats, trials }, null, 2);
  await writeFile(resolve(outputDir, "raw-results.json"), rawResults);
  expect(trials).toHaveLength(repeats * 2);
  if (trials.length) await app.markdownBenchmarkTrialProof(owner.binding, trials.length - 1);
  owner.assertMarkdownBenchmarkObservation();
  await app.markdownBenchmarkFinalProof(owner.binding, trials.length);
  // Preserve each project's actual metrics after all original oracles/proofs;
  // the original shared raw-results path may be overwritten by another project.
  await testInfo.attach("sdk-markdown-benchmark-raw-results", { body: Buffer.from(rawResults), contentType: "application/json" });
});
