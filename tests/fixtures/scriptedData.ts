// Stable synthetic payloads; the SDK, not these values, executes the tests.
export const seedInput = "Can you add image attachments?" as const;
export const seedReply =
  "## Image attachment support\n\nImage attachment support is **enabled**.\n\n- Upload images\n- Preview images\n\n```ts\nconst enabled = true;\n```\n\n".repeat(
    18,
  );
/** Finite data copied byte-for-byte from server/mock.ts's non-stress rich fixture. */
export const markdownBlocks = Object.freeze([
  [
    "# Streaming renderer benchmark\n\n",
    "This deliberately long response mixes **strong emphasis**, _italics_, `inline code`, and a [reference link][guide] while syntax arrives in incomplete fragments. ",
    "The renderer must keep ordinary prose readable, preserve punctuation, and avoid executing unsafe markup.\n\n",
    Array.from(
      { length: 18 },
      (_, index) =>
        `Paragraph ${index + 1} explains a realistic implementation detail with enough repeated prose to exercise incremental parsing, layout, selection stability, and scrolling under sustained output. The value \`${index * 17}\` is deterministic.`,
    ).join("\n\n"),
    "\n\n## Comparison table\n\n| Mode | Update policy | Expected result |\n|---|---:|---|\n| Plain text | every delta | correct final text |\n| Batched markdown | bounded cadence | equivalent rendered DOM |\n\n",
    '```ts\nexport function accumulate(chunks: string[]) {\n  return chunks.reduce((text, chunk) => text + chunk, "");\n}\n\nconst unsafe = "<script>window.__streamingUnsafe = true</script>";\n```\n\n',
    "> A block quote can start before its closing reference definition appears.\n\n",
    '<script>window.__streamingUnsafe = true</script><img src=x onerror="window.__streamingUnsafe = true">\n\n',
    '[guide]: https://example.com/streaming "Streaming guide"\n',
  ].join(""),
  [
    "## After the tool call\n\n",
    "The second content block verifies independent content indexes and finalization after interleaving. The earlier selection should survive while this tail changes.\n\n",
    "```mermaid\ngraph LR\n  Delta --> Batch\n  Batch --> Markdown\n```\n\n",
    "```html-preview\n<style>body{font:14px system-ui}.ok{color:green}</style><p class=\"ok\">Sandboxed preview</p><script>document.body.dataset.ready='yes'</script>\n```\n\n",
    Array.from(
      { length: 12 },
      (_, index) =>
        `- Item ${index + 1}: a paced or bursty fragment with **formatting ${index + 1}** and [the shared reference][guide].`,
    ).join("\n"),
    "\n\nFinal line confirms every pending batch is flushed before settlement.\n\n[guide]: https://example.com/streaming\n",
  ].join(""),
] as const);
export const nativeRead = "file contents here" as const;
export const editBefore = "const answer = 41;\nconsole.log(answer);" as const;
export const editAfter = "const answer = 42;\nconsole.info(answer);" as const;
export const cssBefore =
  ".sessionList { overflow-y: auto; }\n\n.sessionItem {\n  min-height: 40px;\n}" as const;
export const cssAfter =
  ".sessionList { overflow-y: auto; }\n\n.sessionItem {\n  height: auto;\n  min-height: 0;\n}\n\n@media (max-width: 700px) {\n  .sessionDrawer { width: 100vw; }\n}" as const;

export function chunks(value: string): string[] {
  const widths = [1, 2, 5, 3, 13, 8, 21, 34, 7, 55];
  const result: string[] = [];
  for (let offset = 0, index = 0; offset < value.length; index++) {
    const width = widths[index % widths.length]!;
    result.push(value.slice(offset, offset + width));
    offset += width;
  }
  return result;
}
