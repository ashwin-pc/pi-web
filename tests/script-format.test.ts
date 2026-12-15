import { describe, expect, it } from "vitest";
import { callSummary, callsSummary, formatCallCost, formatCallDuration, nestedCallsOf, scriptFailureCause, scriptForDisplay, scriptOutput, scriptWallTimeSeconds, type NestedCall } from "../src/tools/scriptFormat.js";

const header = "Script completed\nWall time 6.1 seconds\nOutput:\n";

describe("calls a tool made to other tools", () => {
  const live = { content: [], details: { calls: [
    { id: "c/1", name: "read", args: "{\"path\":\"a.txt\"}", status: "ok", durationMs: 3.6 },
    { id: "c/2", name: "bash", args: "{\"command\":\"sleep 6", status: "running" },
  ] } };

  it("reads Pi's live list, parsing complete arguments and keeping shortened ones as text", () => {
    expect(nestedCallsOf(live)).toEqual([
      { id: "c/1", name: "read", status: "ok", args: { path: "a.txt" }, durationMs: 3.6 },
      { id: "c/2", name: "bash", status: "running", args: "{\"command\":\"sleep 6" },
    ]);
  });

  it("reads the list saved with a transcript message, from either record Pi keeps", () => {
    const calls = [{ id: "c/1", name: "read", status: "error", arguments: { path: "x" }, durationMs: 2, error: "ENOENT" }];
    const expected = [{ id: "c/1", name: "read", status: "error", args: { path: "x" }, durationMs: 2, error: "ENOENT" }];
    expect(nestedCallsOf({ role: "toolResult", raw: { nestedCalls: { calls, complete: true } } })).toEqual(expected);
    expect(nestedCallsOf({ role: "toolResult", details: { calls } })).toEqual(expected);
  });

  it("tells a script that called nothing from a result that records no calls", () => {
    expect(nestedCallsOf({ details: { calls: [] } })).toEqual([]);
    expect(nestedCallsOf({ content: [{ type: "text", text: "plain" }] })).toBeUndefined();
    expect(nestedCallsOf("text")).toBeUndefined();
  });

  it("summarizes a call in one line", () => {
    expect(callSummary({ path: "src/a.ts" })).toBe("src/a.ts");
    expect(callSummary({ command: "ls\n -la", timeout: 5 })).toBe("ls -la (+1 more)");
    expect(callSummary({ text: "abc" })).toBe("abc");
    expect(callSummary({ limit: 5, offset: 2 })).toBe("limit: 5, offset: 2");
    expect(callSummary("{\"command\":\"sleep 6")).toBe("{\"command\":\"sleep 6");
    expect(callSummary({})).toBe("");
  });

  it("words the title line for a running and a finished script", () => {
    const [done, running] = nestedCallsOf(live)!;
    expect(callsSummary([], true)).toBe("starting");
    expect(callsSummary([done!, running!], true)).toBe("2 calls, 1 running");
    expect(callsSummary([done!], true)).toBe("1 call so far");
    expect(callsSummary([], false)).toBe("no tool calls");
    expect(callsSummary([done!, { ...done!, status: "error" }], false)).toBe("2 calls, 1 failed");
  });

  it("formats durations and costs", () => {
    expect([0.4, 4, 999, 6010, 61_500].map(formatCallDuration)).toEqual(["1 ms", "4 ms", "999 ms", "6.0 s", "1m 02s"]);
    expect(formatCallDuration(undefined)).toBe("");
    expect([0.25, 0.0004].map(formatCallCost)).toEqual(["$0.25", "$0.00040"]);
  });
});

describe("a script, as shown", () => {
  const oneLine = 'const a = await tools.read({path:"a.txt"}); await tools.bash({command:"sleep 1; echo \'done; really\'"}); for (let i = 0; i < 2; i++) { text(i); } text(`${a};${[1, 2].join(";")}`);';

  it("breaks a one-line script after each top-level statement and nowhere else", () => {
    const shown = scriptForDisplay(oneLine);
    expect(shown.reformatted).toBe(true);
    expect(shown.text.split("\n")).toEqual([
      'const a = await tools.read({path:"a.txt"});',
      'await tools.bash({command:"sleep 1; echo \'done; really\'"});',
      "for (let i = 0; i < 2; i++) { text(i); }",
      "text(`${a};${[1, 2].join(\";\")}`);",
    ]);
    // Only whitespace between statements differs from what the model wrote.
    expect(shown.text.replace(/\s+/g, "")).toBe(oneLine.replace(/\s+/g, ""));
    expect(shown.lines).toBe(4);
  });

  it("starts a new line after a block that ends a statement, keeping try/catch and if/else together", () => {
    const code = 'let n; try { n = await tools.read({path:"nope.txt"}); } catch (e) { n = String(e); } finally { text("x"); } if (n) { text(n); } else { text("none"); } const o = {a: 1}; text(o);';
    expect(scriptForDisplay(code).text.split("\n")).toEqual([
      "let n;",
      'try { n = await tools.read({path:"nope.txt"}); } catch (e) { n = String(e); } finally { text("x"); }',
      'if (n) { text(n); } else { text("none"); }',
      "const o = {a: 1};",
      "text(o);",
    ]);
  });

  it("shows a script as written when it already has lines or is short", () => {
    const multi = "const a = 1;\nconst b = 2;\n";
    expect(scriptForDisplay(multi)).toEqual({ text: "const a = 1;\nconst b = 2;", reformatted: false, lines: 2 });
    expect(scriptForDisplay("text(1); text(2);").reformatted).toBe(false);
    expect(scriptForDisplay("")).toEqual({ text: "", reformatted: false, lines: 0 });
  });

  it.each([
    ["a regular expression", `const parts = input.split(/;|,/); const first = parts[0]; const second = parts[1]; text({ first, second, parts });`],
    ["a regular expression after a keyword", `function f(x) { return /a;b/.test(x); } const one = f("a;b"); const two = f("zz"); text({ one, two, three: 3 });`],
    ["a line comment", `const a = await tools.read({ path: "a.txt" }); // then; stop here; const b = 1; text({ a, b: "unreachable" });`],
    ["unbalanced brackets", `const a = await tools.read({ path: "a.txt" }; const b = await tools.read({ path: "b.txt" }); text({ a, b });`],
    ["an unfinished string", `const a = await tools.read({ path: "a.txt }); const b = await tools.read({ path: 'b.txt' }); text({ a, b });`],
  ])("leaves a script with %s as written", (_name, code) => {
    expect(scriptForDisplay(code)).toEqual({ text: code, reformatted: false, lines: 1 });
  });

  it("treats a slash after a value as division", () => {
    const code = `const total = (await tools.count({ path: "a.txt" })) / 2; const half = total / 2; text({ total, half, note: "ok" });`;
    expect(scriptForDisplay(code).text.split("\n")).toHaveLength(3);
  });

  it("shows a very long one-line script as written", () => {
    const code = `const rows = [${"1,".repeat(12_000)}1]; text(rows.length); text("done");`;
    expect(scriptForDisplay(code)).toEqual({ text: code, reformatted: false, lines: 1 });
  });
});

describe("what a script printed", () => {
  it("drops Pi's preamble, separates printed values and indents JSON", () => {
    const result = { content: [
      { type: "text", text: header },
      { type: "text", text: "==> text 1/2 <==\n{\"a\":\"alpha\\n\",\"n\":[1,2]}" },
      { type: "text", text: "==> text 2/2 <==\nplain words; not JSON" },
    ], details: { calls: [], fullOutputPath: "/tmp/full.txt" } };
    expect(scriptOutput(result)).toEqual({
      parts: [{ text: "{\n  \"a\": \"alpha\\n\",\n  \"n\": [\n    1,\n    2\n  ]\n}", language: "json" }, { text: "plain words; not JSON" }],
      wallTimeSeconds: 6.1,
      fullOutputPath: "/tmp/full.txt",
    });
  });

  it("reads the run time alone, from a live result and from a saved message", () => {
    expect(scriptWallTimeSeconds({ content: [{ type: "text", text: header }, { type: "text", text: "{}" }] })).toBe(6.1);
    expect(scriptWallTimeSeconds({ role: "toolResult", text: `${header}\nplain` })).toBe(6.1);
    expect(scriptWallTimeSeconds({ raw: { content: [{ type: "text", text: header }] } })).toBe(6.1);
    expect(scriptWallTimeSeconds({ content: [{ type: "text", text: "no header here" }] })).toBeUndefined();
    expect(scriptWallTimeSeconds(undefined)).toBeUndefined();
  });

  it("reads the same output from a saved transcript message, where the values are joined", () => {
    const text = `${header}\n==> text 1/2 <==\n{"a":1}\n==> text 2/2 <==\nsecond`;
    expect(scriptOutput({ role: "toolResult", text }).parts).toEqual([{ text: "{\n  \"a\": 1\n}", language: "json" }, { text: "second" }]);
    const raw = { content: [{ type: "text", text: header }, { type: "text", text: "{\"a\":1}" }] };
    expect(scriptOutput({ role: "toolResult", text: "ignored when the parts are available", raw })).toEqual({ parts: [{ text: "{\n  \"a\": 1\n}", language: "json" }], wallTimeSeconds: 6.1 });
  });

  it("keeps a script error and text that only resembles JSON as written", () => {
    const failed = { content: [{ type: "text", text: "Script failed\nWall time 0.2 seconds\nOutput:\n" }, { type: "text", text: "Script error:\nError: boom\n    at <anonymous>:1:5" }] };
    expect(scriptOutput(failed)).toEqual({ parts: [{ text: "Script error:\nError: boom\n    at <anonymous>:1:5" }], wallTimeSeconds: 0.2 });
    expect(scriptOutput({ content: [{ type: "text", text: "{not json}" }] }).parts).toEqual([{ text: "{not json}" }]);
    expect(scriptOutput({ content: [{ type: "text", text: header }] }).parts).toEqual([]);
    expect(scriptOutput(undefined)).toEqual({ parts: [] });
  });
});

describe("why a script failed, in one line", () => {
  const failedResult = (error: string) => ({ content: [{ type: "text", text: "Script failed\nWall time 0.2 seconds\nOutput:\n" }, { type: "text", text: `Script error:\n${error}` }] });
  const call = (name: string, args: unknown, error?: string): NestedCall => ({ id: name, name, args, status: error ? "error" : "ok", ...(error ? { error } : {}) });

  it("names the call that stopped the script and its error", () => {
    const calls = [call("read", { path: "a.txt" }), call("read", { path: "missing.txt" }, "ENOENT: no such file or directory, open 'missing.txt'\n  more")];
    expect(scriptFailureCause(calls, failedResult("Error: ENOENT: no such file or directory, open 'missing.txt'\n    at <anonymous>:1:140")))
      .toBe("read missing.txt: ENOENT: no such file or directory, open 'missing.txt'");
  });

  it("gives the script's own error when a failed call was caught and something else stopped it", () => {
    const calls = [call("read", { path: "missing.txt" }, "ENOENT: no such file")];
    expect(scriptFailureCause(calls, failedResult("TypeError: cannot read property 'x' of undefined\n    at <anonymous>:3:1"))).toBe("TypeError: cannot read property 'x' of undefined");
    expect(scriptFailureCause([], failedResult("SyntaxError: unexpected token"))).toBe("SyntaxError: unexpected token");
  });

  it("falls back to the last failed call, and to nothing, when the result gives no script error", () => {
    expect(scriptFailureCause([call("bash", { command: "false" }, "exit code 1")], { content: [] })).toBe("bash false: exit code 1");
    expect(scriptFailureCause([call("read", { path: "a" })], { content: [] })).toBe("");
  });
});
