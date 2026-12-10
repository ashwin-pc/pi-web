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
  markdownSelectionPaced: Object.freeze({ input: "streaming markdown benchmark paced", wireInput: "streaming markdown benchmark paced", bursty: false }),
});
export type MarkdownScenario = keyof typeof markdownPlans;
export function isMarkdownScenario(value: unknown): value is MarkdownScenario { return typeof value === "string" && Object.hasOwn(markdownPlans, value); }
export const markdownRead = Object.freeze({ path: "src/demo.ts", contents: "benchmark reference contents" });
export function markdownResponse(scenario: MarkdownScenario, request: number): string {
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
export function markdownResponseChunks(scenario: MarkdownScenario, request: number): readonly string[] {
  return markdownChunks(request === 2 ? 0 : 1);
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
  return markdownChunkDelay(scenario, request === 2 ? 0 : 1, index);
}
export function markdownBoundaryDelay(scenario: MarkdownScenario, request = 2): number {
  if (!isMarkdownScenario(scenario)) throw new Error("Invalid finite Markdown profile");
  return markdownPlans[scenario].bursty ? 12 : 40;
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
