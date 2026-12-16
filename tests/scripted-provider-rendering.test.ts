import { type AssistantMessageEvent } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { fixtureInputGuard } from "./fixtures/scripted-model-provider.js";
import { plans, TOOLS } from "./fixtures/scriptedProviderControl.js";
import { context, model, scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";
const fixture = scriptedUnitFixtures();
describe("finite HTML/Mermaid transport UNIT payloads (not renderer proof)", () => {
  it.each([
    [
      "htmlInteractive",
      "please return html preview",
      'Interactive result:\n\n```html-preview\n<style>body{margin:8px}.widget{display:inline-block;width:240px;background:#eef;padding:8px}#more{height:180px}</style><div class="widget"><button onclick="more.hidden=!more.hidden">Toggle</button><span id="ran">waiting</span><div id="more" hidden></div></div><script>ran.textContent=\'script ran\'</script>\n```',
    ],
    [
      "htmlStable",
      "please return stable html preview",
      'Stable previews:\n\n```html-preview\n<style>html,body{margin:0}.full{box-sizing:border-box;width:100%;padding:12px;background:#eef}</style><div class="full">Full-width preview</div>\n```\n\n```html-preview\nBare preview text\n```',
    ],
    [
      "mermaidValid",
      "please return mermaid",
      "Here is a Mermaid diagram:\n\n```mermaid\ngraph TD\n  A[Default dark node] --> B[Pastel node]\n  style B fill:#dbeafe\n```",
    ],
    [
      "mermaidInvalid",
      "please return invalid mermaid",
      "Here is an invalid Mermaid diagram:\n\n```mermaid\ngraph TD\n  A --> B\n  A -->\n```",
    ],
  ] as const)(
    "%s retains exact pinned input/output through the canonical text transport",
    async (scenario, input, expected) => {
      const f = fixture(scenario, false);
      const pi = {
        getActiveTools: () => [...TOOLS],
        getSessionName: () => f.control.binding(f.id).name,
      };
      const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
      expect(
        fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text: `${input}!` }, ctx),
      ).toEqual({ action: "handled" });
      expect(f.control.has(f.id, 1, "input")).toBe(false);
      expect(plans[scenario].input).toBe(input);
      expect(
        fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text: input }, ctx),
      ).toEqual({ action: "continue" });
      const stream = f.stream(model, context(scenario), { sessionId: f.id });
      const events: AssistantMessageEvent[] = [];
      for await (const event of stream) events.push(event);
      const final = await stream.result();
      expect(final.stopReason).toBe("stop");
      expect(final.content).toEqual([{ type: "text", text: expected }]);
      expect(events.map((event) => event.type)).toEqual([
        "start",
        "text_start",
        "text_delta",
        "text_end",
        "done",
      ]);
      expect(
        f.control.attempts().map((item) => ({ admitted: item.admitted, outcome: item.outcome })),
      ).toEqual([{ admitted: 1, outcome: "done" }]);
      expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
      expect(() => f.control.release(f.id, 1, "model")).toThrow("Gate not in immutable plan");
    },
  );
});
