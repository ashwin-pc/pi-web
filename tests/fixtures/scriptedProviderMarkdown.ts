import type { Binding } from "./scriptedProviderControl.js";

import type { ScriptedControlQueryView } from "./scriptedProviderControl.js";
export function benchmarkFirst(control: ScriptedControlQueryView, sessionId: string, next = false): number {
  if (control.binding(sessionId).scenario !== "markdownBenchmark") throw new Error("Not the finite benchmark owner");
  let first = 1;
  while (first <= 63 && control.has(sessionId, first, "input")) first += 2;
  const current = next ? first : first - 2;
  benchmarkTrial(current); if (current % 2 !== 1) throw new Error("Benchmark first callback required");
  return current;
}
/** Finite data copied byte-for-byte from server/mock.ts's non-stress rich fixture. */
export const streamingMarkdownFixtureBlocks = Object.freeze([
  [
    "# Streaming renderer benchmark\n\n",
    "This deliberately long response mixes **strong emphasis**, _italics_, `inline code`, and a [reference link][guide] while syntax arrives in incomplete fragments. ",
    "The renderer must keep ordinary prose readable, preserve punctuation, and avoid executing unsafe markup.\n\n",
    Array.from({ length: 18 }, (_, index) => `Paragraph ${index + 1} explains a realistic implementation detail with enough repeated prose to exercise incremental parsing, layout, selection stability, and scrolling under sustained output. The value \`${index * 17}\` is deterministic.`).join("\n\n"),
    "\n\n## Comparison table\n\n| Mode | Update policy | Expected result |\n|---|---:|---|\n| Plain text | every delta | correct final text |\n| Batched markdown | bounded cadence | equivalent rendered DOM |\n\n",
    "```ts\nexport function accumulate(chunks: string[]) {\n  return chunks.reduce((text, chunk) => text + chunk, \"\");\n}\n\nconst unsafe = \"<script>window.__streamingUnsafe = true</script>\";\n```\n\n",
    "> A block quote can start before its closing reference definition appears.\n\n",
    "<script>window.__streamingUnsafe = true</script><img src=x onerror=\"window.__streamingUnsafe = true\">\n\n",
    "[guide]: https://example.com/streaming \"Streaming guide\"\n",
  ].join(""),
  [
    "## After the tool call\n\n",
    "The second content block verifies independent content indexes and finalization after interleaving. The earlier selection should survive while this tail changes.\n\n",
    "```mermaid\ngraph LR\n  Delta --> Batch\n  Batch --> Markdown\n```\n\n",
    "```html-preview\n<style>body{font:14px system-ui}.ok{color:green}</style><p class=\"ok\">Sandboxed preview</p><script>document.body.dataset.ready='yes'</script>\n```\n\n",
    Array.from({ length: 12 }, (_, index) => `- Item ${index + 1}: a paced or bursty fragment with **formatting ${index + 1}** and [the shared reference][guide].`).join("\n"),
    "\n\nFinal line confirms every pending batch is flushed before settlement.\n\n[guide]: https://example.com/streaming\n",
  ].join(""),
] as const);
export const markdownPlans = Object.freeze({
  markdownCorePaced: Object.freeze({ input: "streaming markdown benchmark paced ", wireInput: "streaming markdown benchmark paced", bursty: false }),
  markdownCoreBursty: Object.freeze({ input: "streaming markdown benchmark bursty ", wireInput: "streaming markdown benchmark bursty", bursty: true }),
  markdownBenchmark: Object.freeze({ input: "streaming markdown benchmark paced ", wireInput: "streaming markdown benchmark paced", bursty: false }),
  markdownSelectionPaced: Object.freeze({ input: "streaming markdown benchmark paced", wireInput: "streaming markdown benchmark paced", bursty: false }),
});
export type MarkdownScenario = keyof typeof markdownPlans;
/** User-approved observer allowance ONLY for the actual closed benchmark binding.
 * Same finite ceiling is applied independently to decoded UTF16 units and UTF8 bytes.
 * No caller maximum, env/URL switch or new Control/prototype capability field. */
export const markdownFrameBounds = Object.freeze({ ordinary: 131072, benchmark: 262144 } as const);
export function markdownFrameBound(binding: Readonly<Binding>): 131072 | 262144 {
  return binding.scenario === "markdownBenchmark" ? markdownFrameBounds.benchmark : markdownFrameBounds.ordinary;
}
export function isMarkdownScenario(value: unknown): value is MarkdownScenario { return typeof value === "string" && Object.hasOwn(markdownPlans, value); }
export const markdownRead = Object.freeze({ path: "src/demo.ts", contents: "benchmark reference contents" });
export function benchmarkTrial(request: number): { trial: number; first: number; block: 0 | 1; bursty: boolean; input: string } {
  if (!Number.isSafeInteger(request) || request < 1 || request > 64) throw new Error("Benchmark actual callback cap64 exceeded");
  const trial = Math.floor((request - 1) / 2); const bursty = Math.floor(trial / 2) % 2 === 1;
  return { trial, first: trial * 2 + 1, block: (request % 2 === 1 ? 0 : 1), bursty,
    input: `streaming markdown benchmark ${bursty ? "bursty large stress" : "paced"}` };
}
/** Exact original stress data; pure transport data, never imported from server/mock. */
export const benchmarkStressBlocks = Object.freeze((() => {
  const prose = Array.from({ length: 320 }, (_, index) => `Stress paragraph ${index + 1} carries realistic prose about rendering, reconciliation, layout, and responsiveness. It includes deterministic value ${index * 31}, **emphasis**, and a [late reference][stress-ref].`).join("\n\n");
  const code = Array.from({ length: 900 }, (_, index) => `const benchmarkValue${index} = ${index} * 31;`).join("\n");
  const table = Array.from({ length: 420 }, (_, index) => `| Row ${index + 1} | ${index * 7} | deterministic table payload |`).join("\n");
  return [
    `${streamingMarkdownFixtureBlocks[0]}\n\n## Large prose stress\n\n${prose}\n\n[stress-ref]: https://example.com/stress\n`,
    `${streamingMarkdownFixtureBlocks[1]}\n\n## Large code and table stress\n\n\`\`\`ts\n${code}\n\`\`\`\n\n| Entry | Value | Note |\n|---|---:|---|\n${table}\n`,
  ] as const;
})());
export const benchmarkWidths = Object.freeze([97, 211, 53, 389, 144, 610] as const);
export function markdownResponse(scenario: MarkdownScenario, request: number): string {
  if (scenario === "markdownBenchmark") { const trial = benchmarkTrial(request); return (trial.bursty ? benchmarkStressBlocks : streamingMarkdownFixtureBlocks)[trial.block]; }
  if (request !== 2 && request !== 3) throw new Error("Invalid Markdown body response ordinal");
  return streamingMarkdownFixtureBlocks[request === 2 ? 0 : 1];
}
export const markdownWidths = Object.freeze([1, 2, 5, 3, 13, 8, 21, 34, 7, 55] as const);
function splitMarkdown(text: string, widths: readonly number[]): readonly string[] {
  const values: string[] = [];
  for (let offset = 0, index = 0; offset < text.length; index++) {
    const width = widths[index % widths.length]!;
    values.push(text.slice(offset, offset + width)); offset += width;
  }
  return Object.freeze(values);
}
const chunks = streamingMarkdownFixtureBlocks.map(text => splitMarkdown(text, markdownWidths));
const stressChunks = benchmarkStressBlocks.map(text => splitMarkdown(text, benchmarkWidths));
export function markdownResponseChunks(scenario: MarkdownScenario, request: number): readonly string[] {
  if (scenario !== "markdownBenchmark") return markdownChunks(request === 2 ? 0 : 1);
  const trial = benchmarkTrial(request);
  return trial.bursty ? stressChunks[trial.block]! : chunks[trial.block]!;
}
export function markdownChunks(block: number): readonly string[] {
  if (block !== 0 && block !== 1) throw new Error("Invalid finite Markdown block");
  return chunks[block]!;
}
export function markdownChunkDelay(scenario: MarkdownScenario, block: number, index: number): number {
  if (!isMarkdownScenario(scenario) || !Number.isSafeInteger(index) || index < 0 || index >= markdownChunks(block).length) throw new Error("Invalid finite Markdown chunk");
  return markdownPlans[scenario].bursty ? (index + 1) % 24 === 0 ? 12 : 0 : 4;
}
export function markdownResponseDelay(scenario: MarkdownScenario, request: number, index: number): number {
  if (scenario !== "markdownBenchmark") return markdownChunkDelay(scenario, request === 2 ? 0 : 1, index);
  const trial = benchmarkTrial(request);
  if (!Number.isSafeInteger(index) || index < 0 || index >= markdownResponseChunks(scenario, request).length) throw new Error("Invalid finite benchmark chunk index");
  return trial.bursty ? (index + 1) % 24 === 0 ? 12 : 0 : 4;
}
export function markdownBoundaryDelay(scenario: MarkdownScenario, request = 2): number {
  if (!isMarkdownScenario(scenario)) throw new Error("Invalid finite Markdown profile");
  return (scenario === "markdownBenchmark" ? benchmarkTrial(request).bursty : markdownPlans[scenario].bursty) ? 12 : 40;
}
function object(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
export function markdownToolCallId(sessionId: string): string {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)) throw new Error("Invalid actual Markdown session");
  return `markdown-read-${sessionId}`;
}
export function assertMarkdownReadCall(scenario: unknown, sessionId: string, name: string, callId: string, args: unknown): void {
  if (!isMarkdownScenario(scenario) || name !== "read" || callId !== markdownToolCallId(sessionId)
    || !object(args) || Object.keys(args).length !== 1 || args.path !== markdownRead.path) throw new Error("Finite builtin read call refused");
}
export function assertMarkdownReadPhase(state: { input: boolean; done: boolean; claimed: boolean; error: boolean; aborted: boolean }): void {
  if (!state.input || !state.done || state.claimed || state.error || state.aborted) throw new Error("Native read admission refused");
}
/** Public SDK ToolInfo metadata, not a name-only builtin assertion. */
export function assertBuiltinReadTools(active: readonly string[], infos: readonly unknown[]): void {
  const reads = infos.filter(value => object(value) && value.name === "read");
  if (active.length !== 1 || active[0] !== "read" || reads.length !== 1) throw new Error("Wrong builtin read loadout");
  const info = reads[0];
  if (!object(info) || !object(info.sourceInfo) || info.sourceInfo.source !== "builtin" || info.sourceInfo.path !== "<builtin:read>"
    || !object(info.parameters) || info.parameters.type !== "object" || !object(info.parameters.properties)
    || JSON.stringify(Object.keys(info.parameters.properties).sort()) !== JSON.stringify(["limit", "offset", "path"])
    || !object(info.parameters.properties.path) || info.parameters.properties.path.type !== "string"
    || !object(info.parameters.properties.offset) || info.parameters.properties.offset.type !== "number"
    || !object(info.parameters.properties.limit) || info.parameters.properties.limit.type !== "number"
    || JSON.stringify(info.parameters.required) !== JSON.stringify(["path"])) throw new Error("Builtin read provenance/schema refused");
}
