import type { TranscriptContext } from "@earendil-works/pi-ai";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { assertMarkdownContext } from "./fixtures/scripted-model-provider.js";
import {
  API,
  MODEL,
  PROVIDER,
  inputForRequest,
  maximumRequests,
  requestOrdinalForScenario,
  streamFollowSeed,
  type Scenario,
} from "./fixtures/scriptedProviderControl.js";
import {
  assertBuiltinReadTools,
  assertMarkdownReadCall,
  assertMarkdownReadPhase,
  markdownBoundaryDelay,
  markdownChunkDelay,
  markdownChunks,
  markdownPlans,
  markdownRead,
  markdownToolCallId,
  markdownWidths,
  streamingMarkdownFixtureBlocks,
} from "./fixtures/scriptedProviderMarkdown.js";

// ROOTLESS synthetic protocol data: NOT claimed native SDK execution/history or builtin provenance evidence.
const id = "22222222-2222-4222-8222-222222222222";
function info() {
  return {
    name: "read",
    sourceInfo: { source: "builtin", path: "builtin:read" },
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        offset: { type: "number" },
        limit: { type: "number" },
      },
      required: ["path"],
    },
  };
}
function context(request: number, scenario: Scenario): TranscriptContext["messages"] {
  const assistant = (content: unknown[], stopReason: string) => ({
    role: "assistant",
    api: API,
    model: MODEL,
    provider: PROVIDER,
    content,
    stopReason,
    timestamp: 1,
  });
  const turns = [
    { role: "user", content: streamFollowSeed.input, timestamp: 1 },
    assistant([{ type: "text", text: streamFollowSeed.final }], "stop"),
    { role: "user", content: inputForRequest(scenario, 2), timestamp: 2 },
    assistant(
      [
        { type: "text", text: streamingMarkdownFixtureBlocks[0] },
        {
          type: "toolCall",
          id: markdownToolCallId(id),
          name: "read",
          arguments: { path: markdownRead.path },
        },
      ],
      "toolUse",
    ),
    {
      role: "toolResult",
      toolName: "read",
      toolCallId: markdownToolCallId(id),
      isError: false,
      content: [{ type: "text", text: markdownRead.contents }],
      timestamp: 3,
    },
  ];
  return turns.slice(
    0,
    request === 1 ? 1 : request === 2 ? 3 : 5,
  ) as unknown as TranscriptContext["messages"];
}

describe("finite rich Markdown protocol ROOTLESS (no owners, tools or SDK runs)", () => {
  it.each(["markdownCorePaced", "markdownCoreBursty", "markdownSelectionPaced"] as const)(
    "%s has one seed, one body user and only three callbacks",
    (scenario) => {
      expect(inputForRequest(scenario, 1)).toBe(streamFollowSeed.input);
      expect(inputForRequest(scenario, 2)).toBe(inputForRequest(scenario, 3));
      expect(maximumRequests(scenario)).toBe(3);
      expect(requestOrdinalForScenario(scenario, 3)).toBe(3);
      expect(() => requestOrdinalForScenario(scenario, 4)).toThrow();
      expect(() => inputForRequest(scenario, 4)).toThrow();
      expect(Object.isFrozen(markdownPlans[scenario])).toBe(true);
    },
  );
  it("keeps original UI literals separate from the explicit existing composer wire mapping", () => {
    expect(markdownPlans.markdownCorePaced.input).toBe("streaming markdown benchmark paced ");
    expect(markdownPlans.markdownCoreBursty.input).toBe("streaming markdown benchmark bursty ");
    for (const scenario of ["markdownCorePaced", "markdownCoreBursty"] as const) {
      expect(markdownPlans[scenario].input).toBe(`${markdownPlans[scenario].wireInput} `);
      expect(inputForRequest(scenario, 2)).toBe(markdownPlans[scenario].wireInput);
      expect(inputForRequest(scenario, 2)).not.toBe(markdownPlans[scenario].input);
    }
    expect(markdownPlans.markdownSelectionPaced.input).toBe("streaming markdown benchmark paced");
    expect(markdownPlans.markdownSelectionPaced.input).toBe(
      markdownPlans.markdownSelectionPaced.wireInput,
    );
  });
  it("payload initializer is exactly the original non-stress source, without importing mock lifecycle", () => {
    const old = readFileSync(new URL("../server/mock.ts", import.meta.url), "utf8");
    const current = readFileSync(
      new URL("./fixtures/scriptedProviderMarkdown.ts", import.meta.url),
      "utf8",
    );
    const initializer = (source: string): unknown => {
      const file = ts.createSourceFile("fixture.ts", source, ts.ScriptTarget.Latest, true);
      const declaration = file.statements
        .filter(ts.isVariableStatement)
        .flatMap((statement) => [...statement.declarationList.declarations])
        .find((item) => item.name.getText(file) === "streamingMarkdownFixtureBlocks");
      if (!declaration?.initializer) throw new Error("Missing Markdown fixture data");
      // Evaluate only this trusted repository data initializer, not mock startup.
      const script = ts.transpileModule(`return ${declaration.initializer.getText(file)}`, {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
      }).outputText;
      return new Function(script)();
    };
    expect(initializer(current)).toEqual(initializer(old));
    expect(
      streamingMarkdownFixtureBlocks[0].length + streamingMarkdownFixtureBlocks[1].length,
    ).toBeGreaterThan(5_000);
    expect(markdownRead).toEqual({ path: "src/demo.ts", contents: "benchmark reference contents" });
    expect(markdownRead.contents.endsWith("\n")).toBe(false);
  });
  it("each fixed block resets the exact UTF16 width cycle and concatenates without coalescing", () => {
    expect(markdownWidths).toEqual([1, 2, 5, 3, 13, 8, 21, 34, 7, 55]);
    for (const block of [0, 1] as const) {
      const chunks = markdownChunks(block);
      let offset = 0;
      for (const [index, chunk] of chunks.entries()) {
        const width = markdownWidths[index % markdownWidths.length]!;
        expect(chunk).toBe(streamingMarkdownFixtureBlocks[block].slice(offset, offset + width));
        offset += width;
      }
      expect(chunks.join("")).toBe(streamingMarkdownFixtureBlocks[block]);
      expect(chunks[0]?.length).toBe(1);
      expect(Object.isFrozen(chunks)).toBe(true);
    }
  });
  it("paces EVERY chunk including last and bursts ONLY every24th; boundary remains40/12", () => {
    for (const block of [0, 1] as const)
      for (const [index] of markdownChunks(block).entries()) {
        expect(markdownChunkDelay("markdownCorePaced", block, index)).toBe(4);
        expect(markdownChunkDelay("markdownSelectionPaced", block, index)).toBe(4);
        expect(markdownChunkDelay("markdownCoreBursty", block, index)).toBe(
          (index + 1) % 24 === 0 ? 12 : 0,
        );
      }
    expect(markdownBoundaryDelay("markdownCorePaced")).toBe(40);
    expect(markdownBoundaryDelay("markdownSelectionPaced")).toBe(40);
    expect(markdownBoundaryDelay("markdownCoreBursty")).toBe(12);
  });
  it("rejects arbitrary blocks/chunks/profiles instead of accepting a cadence service", () => {
    for (const block of [-1, 2, NaN, 0.5]) expect(() => markdownChunks(block)).toThrow();
    for (const index of [-1, NaN, 0.5, markdownChunks(0).length])
      expect(() => markdownChunkDelay("markdownCorePaced", 0, index)).toThrow();
    expect(() => markdownBoundaryDelay("plain" as never)).toThrow();
  });
  it("accepts only the public builtin read provenance/schema and read-only loadout", () => {
    expect(() => assertBuiltinReadTools(["read"], [info()])).not.toThrow();
    expect(() =>
      assertBuiltinReadTools(
        ["read"],
        [
          {
            ...info(),
            futureField: true,
            description: "Updated SDK help",
            sourceInfo: { source: "builtin", path: "new-sdk-location" },
            parameters: {
              ...info().parameters,
              properties: { ...info().parameters.properties, future: {} },
            },
          },
        ],
      ),
    ).not.toThrow();
    const bad = [
      [],
      [info(), info()],
      [{ ...info(), sourceInfo: { source: "extension", path: "builtin:read" } }],
      [{ ...info(), parameters: { type: "object" } }],
      [
        {
          ...info(),
          parameters: {
            ...info().parameters,
            properties: { ...info().parameters.properties, path: { type: "number" } },
          },
        },
      ],
      [{ ...info(), parameters: { ...info().parameters, required: [] } }],
    ];
    for (const value of bad) expect(() => assertBuiltinReadTools(["read"], value)).toThrow();
    for (const active of [[], ["fixture_echo"], ["read", "fixture_fail"], ["read", "read"]])
      expect(() => assertBuiltinReadTools(active, [info()])).toThrow();
  });
  it("finite native call rejects wrong identity/path/name and offset/limit/extra arguments", () => {
    expect(() =>
      assertMarkdownReadCall("markdownCorePaced", id, "read", markdownToolCallId(id), {
        path: markdownRead.path,
      }),
    ).not.toThrow();
    for (const args of [
      null,
      {},
      { path: "/benchmark/reference.md" },
      { path: "../src/demo.ts" },
      { path: markdownRead.path, offset: 1 },
      { path: markdownRead.path, limit: 1 },
      { path: markdownRead.path, extra: true },
    ]) {
      expect(() =>
        assertMarkdownReadCall("markdownCorePaced", id, "read", markdownToolCallId(id), args),
      ).toThrow();
    }
    const phase = { input: true, done: true, claimed: false, error: false, aborted: false };
    expect(() => assertMarkdownReadPhase(phase)).not.toThrow();
    for (const change of [
      { input: false },
      { done: false },
      { claimed: true },
      { error: true },
      { aborted: true },
    ]) {
      expect(() => assertMarkdownReadPhase({ ...phase, ...change })).toThrow();
    }
    expect(() =>
      assertMarkdownReadCall("plain", id, "read", markdownToolCallId(id), {
        path: markdownRead.path,
      }),
    ).toThrow();
    expect(() =>
      assertMarkdownReadCall("markdownCorePaced", id, "fixture_echo", markdownToolCallId(id), {
        path: markdownRead.path,
      }),
    ).toThrow();
    expect(() =>
      assertMarkdownReadCall("markdownCorePaced", id, "read", "call-streaming-benchmark", {
        path: markdownRead.path,
      }),
    ).toThrow();
  });
  it("validates seed/body/actual-tool-result continuation without a fabricated third user", () => {
    for (const scenario of Object.keys(markdownPlans) as Array<keyof typeof markdownPlans>)
      for (const request of [1, 2, 3]) {
        expect(() =>
          assertMarkdownContext(context(request, scenario), request, scenario, id),
        ).not.toThrow();
      }
  });
  it("refuses substituted seed, pre-read content/model/stop, tool identity/error/result and extra turns", () => {
    const mutate = (change: (turns: any[]) => void) => {
      const turns = JSON.parse(JSON.stringify(context(3, "markdownCorePaced"))) as any[];
      change(turns);
      expect(() => assertMarkdownContext(turns, 3, "markdownCorePaced", id)).toThrow();
    };
    mutate((turns) => {
      turns[1].content[0].text = "fake seed";
    });
    mutate((turns) => {
      turns[3].model = "other";
    });
    mutate((turns) => {
      turns[3].stopReason = "stop";
    });
    mutate((turns) => {
      turns[3].content[0].text = "partial";
    });
    mutate((turns) => {
      turns[3].content[1].arguments.offset = 1;
    });
    mutate((turns) => {
      turns[4].toolCallId = "foreign";
    });
    mutate((turns) => {
      turns[4].isError = true;
    });
    mutate((turns) => {
      turns[4].content[0].text += "\n";
    });
    mutate((turns) => {
      turns.push({ role: "user", content: "fabricated input3" });
    });
    expect(() =>
      assertMarkdownContext(context(3, "markdownCorePaced"), 4, "markdownCorePaced", id),
    ).toThrow();
  });
  it("does not widen old default/tool/seed/quote/queue request bounds", () => {
    for (const scenario of [
      "plain",
      "markdownAdjacent",
      "quoteEditor",
      "quoteCollapsed",
      "streamFollow",
      "tool",
      "toolError",
    ] as const) {
      expect(maximumRequests(scenario)).toBe(
        scenario === "plain" || scenario === "markdownAdjacent" ? 1 : 2,
      );
      expect(() => requestOrdinalForScenario(scenario, 3)).toThrow();
    }
    expect(maximumRequests("quotePairs")).toBe(3);
    expect(maximumRequests("queueThree")).toBe(4);
  });
});
