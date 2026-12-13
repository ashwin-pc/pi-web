import { describe, expect, it } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { renderNumberedDiff, renderUnifiedPatch, setDiffLayout } from "../src/components/diff.js";
import { createContextMeter } from "../src/composer/contextMeter.js";
import { createModelSettings, modelSummaryParts, thinkingLevelFill } from "../src/models/modelSettings.js";
import type { AppElements } from "../src/app/elements.js";
import type { AppState } from "../src/app/types.js";

class MockElement {
  className = "";
  textContent = "";
  title = "";
  hidden = false;
  disabled = false;
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  style = { values: new Map<string, string>(), setProperty: (key: string, value: string) => this.style.values.set(key, value) };
  children: unknown[] = [];
  selectedOptions: Array<{ textContent?: string | null; dataset?: Record<string, string> }> = [];
  append(...nodes: unknown[]) {
    this.children.push(...nodes);
    this.textContent += nodes.map((node) => typeof node === "object" && node && "textContent" in node ? String(node.textContent || "") : String(node)).join("");
  }
  appendChild(node: unknown) { this.append(node); return node; }
  replaceChildren(...nodes: unknown[]) {
    this.children = [];
    this.textContent = "";
    this.append(...nodes);
  }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  addEventListener() {}
}

globalThis.document = {
  createElement: () => new MockElement(),
  createElementNS: () => new MockElement(),
  createTextNode: (text: string) => ({ textContent: text }),
  addEventListener: () => undefined,
} as unknown as Document;

function mockContextMeter(compacting: boolean) {
  const contextMeterEl = new MockElement();
  const contextMeterLabelEl = new MockElement();
  const contextMeterPopoverEl = new MockElement();
  const controller = createContextMeter({
    elements: {
      contextMeterEl,
      contextMeterLabelEl,
      contextMeterPopoverEl,
    } as unknown as AppElements,
  });
  return { controller, contextMeterEl, contextMeterLabelEl, compacting };
}

// Minimal textContent-only DOM adapter: exercises the existing public renderer, not a browser/golden substitute.
class NumberedDiffElement {
  className = "";
  children: NumberedDiffElement[] = [];
  private text = "";
  constructor(readonly tagName: string) {}
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(""); }
  set textContent(value: string) { this.text = value; this.children = []; }
  set innerHTML(_value: string) { throw new Error("Numbered diff must not insert raw HTML"); }
  append(...nodes: NumberedDiffElement[]) { this.children.push(...nodes); }
  classList = { toggle: (name: string, enabled: boolean) => {
    const names = new Set(this.className.split(/\s+/).filter(Boolean)); if (enabled) names.add(name); else names.delete(name); this.className = [...names].join(" ");
  } };
  get outerHTML(): string {
    const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    return `<${this.tagName} class="${escape(this.className)}">${escape(this.text)}${this.children.map(child => child.outerHTML).join("")}</${this.tagName}>`;
  }
}
function numberedDiff(diff: string, stacked = false): NumberedDiffElement {
  const original = globalThis.document;
  globalThis.document = { createElement: (tag: string) => new NumberedDiffElement(tag) } as unknown as Document;
  try { return renderNumberedDiff(diff, { stacked }) as unknown as NumberedDiffElement; }
  finally { globalThis.document = original; }
}
function numberedRows(element: NumberedDiffElement) {
  return element.children[0]!.children.map(row => ({
    kind: row.className, oldNumber: row.children[0]!.textContent, oldText: row.children[1]!.textContent,
    newNumber: row.children[2]!.textContent, newText: row.children[3]!.textContent,
  }));
}
function changedWords(cell: NumberedDiffElement, side: "del" | "add") {
  return cell.children.filter(span => span.className === `diffWord diffWord--${side}`).map(span => span.textContent);
}

describe("public numbered diff rendering — grouped rows", () => {
  const grouped = "-1 const answer = 41;\n-2 console.log(answer);\n+1 const answer = 42;\n+2 console.info(answer);";
  it("renders the two corresponding changed rows and their real gutters, without a final newline", () => {
    const element = numberedDiff(grouped);
    expect(numberedRows(element)).toEqual([
      { kind: "diffLine diffLine--changed", oldNumber: "1", oldText: "const answer = 41;", newNumber: "1", newText: "const answer = 42;" },
      { kind: "diffLine diffLine--changed", oldNumber: "2", oldText: "console.log(answer);", newNumber: "2", newText: "console.info(answer);" },
    ]);
    const rows = element.children[0]!.children;
    expect(changedWords(rows[0]!.children[1]!, "del")).toEqual(["41"]);
    expect(changedWords(rows[0]!.children[3]!, "add")).toEqual(["42"]);
    expect(changedWords(rows[1]!.children[1]!, "del")).toEqual(["log"]);
    expect(changedWords(rows[1]!.children[3]!, "add")).toEqual(["info"]);
  });
  it("preserves distinct old/new line numbers and surplus deletions in order", () => {
    expect(numberedRows(numberedDiff("-41 old first\n-42 old second\n+101 new first"))).toEqual([
      { kind: "diffLine diffLine--changed", oldNumber: "41", oldText: "old first", newNumber: "101", newText: "new first" },
      { kind: "diffLine diffLine--del", oldNumber: "42", oldText: "old second", newNumber: "", newText: "" },
    ]);
  });
  it("preserves surplus additions and pure runs", () => {
    expect(numberedRows(numberedDiff("-4 old\n+8 new\n+9 extra"))).toEqual([
      { kind: "diffLine diffLine--changed", oldNumber: "4", oldText: "old", newNumber: "8", newText: "new" },
      { kind: "diffLine diffLine--add", oldNumber: "", oldText: "", newNumber: "9", newText: "extra" },
    ]);
    expect(numberedRows(numberedDiff("-7 gone\n-8 also gone")).map(row => [row.kind, row.oldNumber, row.newNumber])).toEqual([["diffLine diffLine--del", "7", ""], ["diffLine diffLine--del", "8", ""]]);
    expect(numberedRows(numberedDiff("+5 added\n+6 also added")).map(row => [row.kind, row.oldNumber, row.newNumber])).toEqual([["diffLine diffLine--add", "", "5"], ["diffLine diffLine--add", "", "6"]]);
  });
  it("never pairs across context or an unparsed hunk boundary", () => {
    expect(numberedRows(numberedDiff("-1 old\n 2 unchanged\n+3 new")).map(row => [row.kind, row.oldText, row.newText])).toEqual([
      ["diffLine diffLine--del", "old", ""], ["diffLine diffLine--same", "unchanged", "unchanged"], ["diffLine diffLine--add", "", "new"],
    ]);
    expect(numberedRows(numberedDiff("-1 old\n@@ -10 +20 @@\n+20 new")).map(row => [row.kind, row.oldNumber, row.newNumber])).toEqual([["diffLine diffLine--del", "1", ""], ["diffLine diffLine--add", "", "20"]]);
  });
  it("keeps legacy interleaved -/+ replacements equivalent to the corresponding grouped form", () => {
    const interleaved = "-1 const answer = 41;\n+1 const answer = 42;\n-2 console.log(answer);\n+2 console.info(answer);";
    expect(numberedDiff(interleaved).outerHTML).toBe(numberedDiff(grouped).outerHTML);
  });
  it("escapes HTML through textContent while retaining actual intraline spans", () => {
    const oldText = '<img src=x onerror="bad()"> & old'; const newText = '<script>bad()</script> & new';
    const element = numberedDiff(`-1 ${oldText}\n+1 ${newText}`); const row = element.children[0]!.children[0]!;
    expect(row.children[1]!.textContent).toBe(oldText); expect(row.children[3]!.textContent).toBe(newText);
    expect(element.outerHTML).toContain("&lt;"); expect(element.outerHTML).toContain("&gt;"); expect(element.outerHTML).toContain("&amp;");
    expect(element.outerHTML).not.toContain("<img"); expect(element.outerHTML).not.toContain("<script");
    expect(row.children[1]!.children.every(span => span.tagName === "span")).toBe(true);
    expect(changedWords(row.children[1]!, "del").length).toBeGreaterThan(0); expect(changedWords(row.children[3]!, "add").length).toBeGreaterThan(0);
  });
  it("retains the public stacked/side-by-side layout controls without changing rows", () => {
    const element = numberedDiff(grouped, true); const rows = numberedRows(element);
    expect(element.className).toContain("diffContainer--stacked"); expect(element.className).not.toContain("diffContainer--sideBySide");
    setDiffLayout(element as unknown as HTMLElement, false);
    expect(element.className).toContain("diffContainer--sideBySide"); expect(element.className).not.toContain("diffContainer--stacked");
    expect(numberedRows(element)).toEqual(rows);
  });
});


describe("complete SDK numbered diff context coordinates", () => {
  // Source-shaped policy input, not a generated SDK result or fixture oracle.
  const hero = [" 1 .sessionList { overflow-y: auto; }", " 2 ", " 3 .sessionItem {", "-4   min-height: 40px;",
    "+4   height: auto;", "+5   min-height: 0;", "+6 }", "+7 ", "+8 @media (max-width: 700px) {",
    "+9   .sessionDrawer { width: 100vw; }", " 5 }"].join("\n");
  it("keeps the actual five-line OLD footer while displaying NEW line10 after one deletion and six additions", () => {
    const rows = numberedRows(numberedDiff(hero));
    expect(rows.at(-1)).toEqual({ kind: "diffLine diffLine--same", oldNumber: "5", oldText: "}", newNumber: "10", newText: "}" });
    expect(rows.filter(row => row.kind === "diffLine diffLine--add").map(row => row.newNumber)).toEqual(["5", "6", "7", "8", "9"]);
    expect(rows.find(row => row.kind === "diffLine diffLine--changed")).toMatchObject({ oldNumber: "4", newNumber: "4" });
  });
  it.each([
    { diff: "-1 old\n-2 removed\n+1 replacement\n 3 tail", old: "3", next: "2" },
    { diff: "+1 first\n+2 second\n 1 tail", old: "1", next: "3" },
    { diff: "-1 first\n-2 second\n 3 tail", old: "3", next: "1" },
    { diff: "-1 old\n+1 replacement\n 2 tail", old: "2", next: "2" },
  ])("preserves the complete-stream net change in context: $old → $next", ({ diff, old, next }) => {
    expect(numberedRows(numberedDiff(diff)).at(-1)).toMatchObject({ oldNumber: old, newNumber: next, oldText: "tail", newText: "tail" });
  });
  it("accumulates multiple change runs across omitted UNCHANGED context without fake line0", () => {
    const rows = numberedRows(numberedDiff("-1 old\n+1 new\n+2 extra\n 2 near\n    ...\n 20 far\n-21 removed\n-22 removed too\n+22 replacement\n 23 tail"));
    expect(rows.filter(row => row.kind === "diffLine diffLine--same").map(row => [row.oldNumber, row.newNumber])).toEqual([
      ["2", "3"], ["", ""], ["20", "21"], ["23", "23"],
    ]);
    expect(rows.find(row => row.oldText === "..." && row.newText === "...")).toMatchObject({ oldNumber: "", newNumber: "" });
  });
  it("keeps leading and trailing SDK omission markers blank", () => {
    const rows = numberedRows(numberedDiff("    ...\n 40 unchanged\n+41 inserted\n    ..."));
    expect(rows[0]).toMatchObject({ oldNumber: "", newNumber: "" });
    expect(rows[1]).toMatchObject({ oldNumber: "40", newNumber: "40" });
    expect(rows.at(-1)).toMatchObject({ oldNumber: "", newNumber: "" });
  });
  it("keeps grouped and interleaved changes equivalent including the translated context", () => {
    const grouped = "-1 old a\n-2 old b\n+1 new a\n+2 new b\n+3 extra\n 3 tail";
    const interleaved = "-1 old a\n+1 new a\n-2 old b\n+2 new b\n+3 extra\n 3 tail";
    expect(numberedDiff(grouped).outerHTML).toBe(numberedDiff(interleaved).outerHTML);
    expect(numberedRows(numberedDiff(grouped)).at(-1)).toMatchObject({ oldNumber: "3", newNumber: "4" });
  });
  it("preserves OLD context coordinates and identical rows under the existing stacked layout", () => {
    const stacked = numberedDiff(hero, true);
    expect(stacked.className).toContain("diffContainer--stacked");
    expect(numberedRows(stacked)).toEqual(numberedRows(numberedDiff(hero)));
    expect(numberedRows(stacked).at(-1)).toMatchObject({ oldNumber: "5", newNumber: "10" });
  });
  it("leaves the separate unified-patch hunk coordinates independent of numbered-stream delta", () => {
    const original = globalThis.document;
    globalThis.document = { createElement: (tag: string) => new NumberedDiffElement(tag) } as unknown as Document;
    let rendered: NumberedDiffElement;
    try {
      rendered = renderUnifiedPatch("diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -4,2 +9,3 @@\n-old\n+new\n+extra\n tail\n@@ -20 +30 @@\n end") as unknown as NumberedDiffElement;
    } finally { globalThis.document = original; }
    const wrapper = new NumberedDiffElement("div");
    wrapper.append(rendered.children[0]!.children[1]!); // Actual unified renderer's table, not constructed rows.
    const rows = numberedRows(wrapper);
    expect(rows.find(row => row.oldText === "tail")).toMatchObject({ oldNumber: "5", newNumber: "11" });
    expect(rows.find(row => row.oldText === "end")).toMatchObject({ oldNumber: "20", newNumber: "30" });
  });
});

describe("context meter compaction polish", () => {
  it("shows a compacting label and class while compaction is running", () => {
    const { controller, contextMeterEl, contextMeterLabelEl, compacting } = mockContextMeter(true);

    controller.update({ stats: { contextUsage: { tokens: 82_000, contextWindow: 100_000 } }, isCompacting: compacting });

    expect(contextMeterEl.className).toContain("compacting");
    expect(contextMeterEl.title).toBe("Compacting context…");
    expect(contextMeterEl.attributes.get("aria-label")).toBe("Compacting context…");
    expect(contextMeterLabelEl.textContent).toBe("compacting");
  });

  it("uses the normal ctx percentage label when not compacting", () => {
    const { controller, contextMeterEl, contextMeterLabelEl, compacting } = mockContextMeter(false);

    controller.update({ stats: { contextUsage: { tokens: 82_000, contextWindow: 100_000 } }, isCompacting: compacting });

    expect(contextMeterEl.className).toBe("contextMeter warning");
    expect(contextMeterLabelEl.textContent).toBe("ctx 82%");
  });
});

describe("model settings summary", () => {
  it("splits provider/model labels for the compact summary", () => {
    expect(modelSummaryParts("aws-bedrock/us.anthropic.claude-3-7-sonnet (Claude 3.7 Sonnet)")).toEqual({
      fullLabel: "aws-bedrock/us.anthropic.claude-3-7-sonnet (Claude 3.7 Sonnet)",
      model: "Claude 3.7 Sonnet",
      provider: "aws-bedrock",
      id: "us.anthropic.claude-3-7-sonnet",
      name: "Claude 3.7 Sonnet",
    });
    expect(modelSummaryParts("mock/model")).toEqual({ fullLabel: "mock/model", model: "model", provider: "mock", id: "model", name: "" });
    expect(modelSummaryParts("custom/model (preview)", { provider: "custom", id: "model (preview)" })).toEqual({
      fullLabel: "custom/model (preview)",
      model: "model (preview)",
      provider: "custom",
      id: "model (preview)",
      name: "",
    });
  });

  it("uses the selected model option instead of deriving a No model label", () => {
    const modelSettingsLabel = new MockElement();
    const modelSettingsThinking = new MockElement();
    const modelSettingsButton = new MockElement();
    const modelSelectEl = new MockElement();
    modelSelectEl.selectedOptions = [{ textContent: "aws-bedrock/us.anthropic.claude-3-7-sonnet", dataset: { provider: "aws-bedrock", modelId: "us.anthropic.claude-3-7-sonnet" } }];
    const controller = createModelSettings({
      state: { currentModelDisplay: "", currentModelKey: "", currentThinkingLevel: "off" } as AppState,
      elements: {
        modelSettingsLabel,
        modelSettingsThinking,
        modelSettingsButton,
        modelSelectEl,
        thinkingSelectEl: { value: "off" },
      } as unknown as AppElements,
      api: { headers: () => ({}) } as any,
      updateMeta: () => undefined,
      addMessage: () => undefined,
    });

    controller.updateSummary();

    expect(modelSettingsLabel.title).toBe("aws-bedrock/us.anthropic.claude-3-7-sonnet");
    expect(modelSettingsLabel.children).toMatchObject([
      { className: "modelSettingsModelName", textContent: "us.anthropic.claude-3-7-sonnet" },
    ]);
  });

  it("stores dynamic thinking fill from the API-provided option order", () => {
    const modelSettingsThinking = new MockElement();
    const controller = createModelSettings({
      state: { currentModelDisplay: "mock/model", currentModelKey: "", currentThinkingLevel: "balanced" } as AppState,
      elements: {
        modelSettingsLabel: new MockElement(),
        modelSettingsThinking,
        modelSettingsButton: new MockElement(),
        modelSelectEl: new MockElement(),
        thinkingSelectEl: {
          value: "balanced",
          options: [{ value: "off" }, { value: "short" }, { value: "balanced" }, { value: "deep" }],
        },
      } as unknown as AppElements,
      api: { headers: () => ({}) } as any,
      updateMeta: () => undefined,
      addMessage: () => undefined,
    });

    controller.updateSummary();

    expect(modelSettingsThinking.dataset.thinkingLevel).toBe("balanced");
    expect(modelSettingsThinking.dataset.thinkingActive).toBe("true");
    expect(modelSettingsThinking.style.values.get("--thinking-fill")).toBe("67%");
  });

  it("calculates thinking fill without hard-coded level names", () => {
    expect(thinkingLevelFill("off", ["off", "minimal", "low", "medium", "high", "xhigh"])).toBe(0);
    expect(thinkingLevelFill("minimal", ["off", "minimal", "low", "medium", "high", "xhigh"])).toBeCloseTo(1 / 5);
    expect(thinkingLevelFill("xhigh", ["off", "minimal", "low", "medium", "high", "xhigh"])).toBe(1);
    expect(thinkingLevelFill("balanced", ["none", "short", "balanced", "deep"])).toBeCloseTo(2 / 3);
  });

  it("leaves the model label empty when no model information is available", () => {
    const modelSettingsLabel = new MockElement();
    const controller = createModelSettings({
      state: { currentModelDisplay: "", currentModelKey: "", currentThinkingLevel: "off" } as AppState,
      elements: {
        modelSettingsLabel,
        modelSettingsThinking: new MockElement(),
        modelSettingsButton: new MockElement(),
        modelSelectEl: new MockElement(),
        thinkingSelectEl: { value: "off" },
      } as unknown as AppElements,
      api: { headers: () => ({}) } as any,
      updateMeta: () => undefined,
      addMessage: () => undefined,
    });

    controller.updateSummary();

    expect(modelSettingsLabel.textContent).toBe("");
  });
});

describe("git status colors", () => {
  const css = readFileSync(new URL("../src/git/git.css", import.meta.url), "utf8");

  it("keeps git status badges on their legacy semantic colors", () => {
    expect(css).toContain(".gitStatusBadge { flex: 0 0 auto; min-width: 14px; text-align: center; color: #7dd3fc;");
    expect(css).toContain(".gitStatusBadge.modified, .gitStatusBadge.renamed { color: #7dd3fc; }");
    expect(css).toContain(".gitStatusBadge.untracked, .gitStatusBadge.added, .gitDiffLine.add { color: #86efac; }");
  });
});

describe("tool card expand chevrons", () => {
  const css = readFileSync(new URL("../src/styles/toolCards.css", import.meta.url), "utf8");
  const toolCardsTs = readFileSync(new URL("../src/tools/toolCards.ts", import.meta.url), "utf8");
  const messagesTs = readFileSync(new URL("../src/messages/messageList.ts", import.meta.url), "utf8");

  it("renders one metallic CSS chevron while preserving expanded state semantics", () => {
    expect(css).toContain(".toolCardExpandToggle::before,\n.toolCardCollapseToggle::before {");
    expect(css).toContain("background: linear-gradient(90deg, #7e6a43, #d8c18d 50%, #7e6a43);");
    expect(css).toContain('.toolCardCollapseToggle[aria-expanded="true"]::before { transform: rotate(180deg); }');
    expect(toolCardsTs).toContain('toggle.textContent = "";');
    expect(messagesTs).toContain('toggle.textContent = "";');
  });

  it("keeps error disclosure operable outside compact density", () => {
    expect(css).toContain(".toolCard--error:not(.runtimeErrorCard) .toolCardExpandToggle");
    expect(css).toContain("display: inline-flex;");
    expect(toolCardsTs).toContain('!card.classList.contains("toolCard--error")');
    const presentationTs = readFileSync(new URL("../src/messages/presentation.ts", import.meta.url), "utf8");
    expect(toolCardsTs).toContain("createActivityHeader");
    expect(presentationTs).toContain('toggle.type = "button"');
  });
});

describe("connected transcript and header styling", () => {
  const toolCss = readFileSync(new URL("../src/styles/toolCards.css", import.meta.url), "utf8");
  const messagesCss = readFileSync(new URL("../src/styles/messages.css", import.meta.url), "utf8");
  const entryAnimationTs = readFileSync(new URL("../src/messages/entryAnimation.ts", import.meta.url), "utf8");
  const statusCss = readFileSync(new URL("../src/styles/statusBar.css", import.meta.url), "utf8");

  it("uses the midnight and champagne treatment for adjacent tool cards", () => {
    expect(toolCss).toContain(".toolCard--success { background: #15201e; }");
    expect(toolCss).toContain(".toolCard--thinking { background: #171b25; }");
    expect(toolCss).toContain("--tool-stitch-metal: #c7a86d;");
    expect(toolCss).toContain("width: 60px;");
  });

  it("uses the selected folio flip for tool and thinking card entrances", () => {
    expect(toolCss).toContain("animation: toolCardFolioFlip .55s");
    expect(toolCss).toContain("transform: perspective(800px) rotateX(-62deg)");
    expect(toolCss).toContain("transform: perspective(800px) rotateX(4deg)");
    expect(toolCss).toContain("animation-name: toolCardFolioFlipCompact;");
    expect(toolCss).toContain("transform: perspective(700px) rotateX(-78deg)");
    expect(toolCss).toContain(".toolCard--folioPending { opacity: 0; }");
    expect(toolCss).toContain("@media (prefers-reduced-motion: reduce)");
    expect(entryAnimationTs).toContain("window.requestAnimationFrame(() => {");
    expect(entryAnimationTs).toContain('card.classList.add("toolCard--folioEnter")');
  });

  it("smoothly settles tool results and completed thinking states", () => {
    expect(toolCss).toContain(".toolCard--stateChanging .toolCardHeader {");
    expect(toolCss).toContain("animation: toolCardStateSettle .42s");
    expect(toolCss).toContain("@keyframes toolCardStateIcon");
    expect(toolCss).toContain("@keyframes toolCardStateContent");
    expect(entryAnimationTs).toContain("export function playToolCardStateTransition");
    expect(entryAnimationTs).toContain('card.classList.add("toolCard--stateChanging")');
  });

  it("frames artifacts with compact sticky chrome and no nested vertical scroller", () => {
    expect(messagesCss).toContain("border: 1px solid color-mix(in srgb, #c7a86d 30%, var(--border));");
    expect(messagesCss).toContain("overflow: clip;");
    expect(messagesCss).toContain("position: sticky;\n  top: 0;\n  z-index: 3;");
    expect(messagesCss).toContain("height: 29px;\n  min-height: 29px;");
    expect(messagesCss).toContain(".artifactPreviewContent { padding: 12px; max-height: 70vh; overflow: clip; }");
    expect(messagesCss).toContain("repeating-linear-gradient(\n      90deg,");
  });

  it("moves transcript fades outside the scroller and keeps phone previews flush", () => {
    expect(messagesCss).toContain(".app::before,\n.app::after {");
    expect(messagesCss).toContain("border-top: 8px solid transparent;");
    expect(messagesCss).not.toContain("mask-image: linear-gradient(to bottom, transparent 0%, black 36px");
    expect(messagesCss).toContain(".message.assistant > .body > .artifactPreview {");
    expect(messagesCss).toContain("border-right: 0;\n    border-left: 0;");
  });

  it("lets the session title use free header space before truncating", () => {
    expect(statusCss).toContain(".statusTitle {\n  flex: 1 1 auto;\n  min-width: 0;");
    expect(statusCss).not.toContain("max-width: 240px;");
    expect(statusCss).not.toContain("max-width: 28vw;");
  });
});

describe("configurable accent color", () => {
  const baseCss = readFileSync(new URL("../src/styles/base.css", import.meta.url), "utf8");
  const composerCss = readFileSync(new URL("../src/styles/composer.css", import.meta.url), "utf8");
  const sessionsCss = readFileSync(new URL("../src/styles/sessions.css", import.meta.url), "utf8");
  const settingsHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const settingsTs = readFileSync(new URL("../src/settings/settings.ts", import.meta.url), "utf8");

  it("keeps the accent setting to one row with a preview/save popover", () => {
    expect(baseCss).toContain("--accent: #e2b15f;");
    expect(settingsHtml).toContain('id="settingAccentMenuButton"');
    expect(settingsHtml).toContain('id="settingAccentPopover" class="settingsAccentPopover"');
    expect(settingsHtml).toContain('class="settingsAccentSwatch"');
    expect(settingsHtml).toContain('Antique Gold');
    expect(settingsHtml).toContain('Nocturne Sky');
    expect(settingsHtml).toContain('Velvet Orchid');
    expect(settingsHtml).toContain('Palladium');
    expect(settingsHtml).toContain('Slate Smoke');
    expect(settingsHtml).toContain('class="settingsAccentSwatchLabel"');
    expect(settingsHtml).toContain('id="settingAccentColorInput" type="text"');
    expect(settingsHtml).toContain('id="settingAccentPreviewButton" type="button"');
    expect(settingsHtml).toContain('id="settingAccentCancelButton" type="button"');
    expect(settingsHtml).toContain('id="settingAccentApplyButton" type="button"');
    expect(settingsTs).toContain('setDocumentAccent(accentColor)');
    expect(settingsTs).toContain('querySelectorAll<HTMLButtonElement>(".settingsAccentSwatch")');
    expect(settingsTs).toContain("previewAccentColor(button.dataset.accentColor)");
    expect(settingsTs).toContain("closeAccentPopover({ restorePreview: true");
    expect(settingsTs).toContain("Save accent");
  });

  it("routes primary accent UI through the configurable token", () => {
    expect(composerCss).toContain(".primaryAction {\n  border-color: #a98d59;\n  border-bottom-width: 1px;\n  background-color: #24342e;");
    expect(composerCss).toContain("repeating-linear-gradient(");
    expect(composerCss).toContain(".dangerAction {\n  border-color: #9f5f67;\n  border-bottom-width: 1px;\n  background-color: #48262b;");
    expect(composerCss).toContain(".composer .dangerAction:focus-visible {\n  box-shadow:");
    expect(composerCss).toContain(".composer textarea:focus-visible {\n  box-shadow:");
    expect(composerCss).toContain(".contextMeter.active .contextMeterFill { background: var(--accent); }");
    expect(composerCss).toContain("--thinking-accent: var(--accent);");
    expect(sessionsCss).toContain(".sessionUnreadDot {");
    expect(sessionsCss).toContain("background: var(--accent);");
    expect(sessionsCss).toContain('.sessionBarTab:is(.active,.return-target),\n:is(.sessionLaneDrawer,.sessionLaneDrawerBackdrop)[data-layout="list"] .sessionLaneDrawerCard:is(.current,.return-target) {\n  border-top-color: var(--accent);');
  });

  it("keeps bucket colors prominent on marked session tabs", () => {
    expect(sessionsCss).toContain("background: color-mix(in srgb, var(--session-tab-accent) 30%, transparent);");
    expect(sessionsCss).toContain("background: color-mix(in srgb, var(--session-tab-accent) 38%, transparent);");
    expect(sessionsCss).toContain("background: color-mix(in srgb, var(--session-tab-accent) 24%, #1f1f1f);");
  });

  it("offers selectable running session tab loading animations", () => {
    expect(settingsHtml).toContain('id="settingLoadingAnimationSelect"');
    expect(settingsHtml).toContain('<option value="fireworks">Micro fireworks</option>');
    expect(settingsHtml).toContain('<option value="glow">Ember glow</option>');
    expect(settingsHtml).toContain('<option value="pulse">Pulse</option>');
    expect(settingsTs).toContain('document.documentElement.dataset.loadingAnimation');
    expect(settingsTs).toContain('patchSettings({ appearance: { loadingAnimation: elements.settingLoadingAnimationSelect.value } })');
    expect(sessionsCss).toContain("/* Running session tab loading animations */");
    expect(sessionsCss).toContain("@keyframes sessionBarRunFireworkSpark");
    expect(sessionsCss).toContain("@keyframes sessionBarRunPulse");
    expect(sessionsCss).toContain("@keyframes sessionBarRunFlame");
    expect(sessionsCss).toContain(':root[data-loading-animation="fireworks"] .sessionActivity.running .sessionBarTabSpark');
    expect(sessionsCss).toContain(':root[data-loading-animation="pulse"] .sessionActivity.running::before');
    expect(sessionsCss).toContain(':root[data-loading-animation="glow"] .sessionActivity.running::after');
    expect(sessionsCss).not.toContain("linear-gradient(\n    60deg,");
  });
});

describe("new session empty state", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/styles/folderPicker.css", import.meta.url), "utf8");
  const sessionsTs = readFileSync(new URL("../src/sessions/sessionDrawer.ts", import.meta.url), "utf8");

  it("shows and replays the restored new-chat animation after transcript loading", () => {
    expect(statSync(new URL("../public/avatars/current-pi/new-session.apng", import.meta.url)).size).toBeGreaterThan(0);
    expect(html).toContain('class="newChatLoadingAnimation"');
    expect(html).not.toContain('src="/avatars/current-pi/new-session.apng"');
    expect(html).toContain('id="identityNewSessionMedia"');
    expect(readFileSync(new URL("../public/new-chat-animation.css", import.meta.url), "utf8")).not.toContain("mask-image:");
    expect(html).toContain('href="/new-chat-animation.css"');
    expect(sessionsTs).toContain("function finishTranscriptLoading()");
    expect(sessionsTs).toContain("#identityNewSessionAnimation");
    expect(sessionsTs).toContain("URL.createObjectURL(blob)");
    expect(sessionsTs).toContain("const download = fetch(canonicalUrl)");
    expect(sessionsTs).toContain("current !== animation");
    expect(sessionsTs).not.toContain("?replay=");
  });

  it("makes the working directory a compact accessible control", () => {
    expect(html).toContain('class="emptyCwdButton" aria-label="Change working directory"');
    expect(html).toContain('class="emptyCwdPath"');
    expect(css).toContain("text-overflow: ellipsis;");
    expect(css).toContain("max-width: min(330px, 65vw);");
  });
});

describe("slash command compact styling", () => {
  const css = readFileSync(new URL("../src/styles/composer.css", import.meta.url), "utf8");

  it("keeps slash command rows compact", () => {
    expect(css).toContain("max-height: min(280px, 42vh)");
    expect(css).toContain("min-height: 30px");
    expect(css).toContain("padding: 5px 8px");
  });

  it("hides slash command descriptions until the active or hovered row", () => {
    expect(css).toContain(".slashCommandDescription {\n  display: none;");
    expect(css).toContain(".slashCommandItem.active .slashCommandDescription,\n.slashCommandItem:hover .slashCommandDescription { display: block; }");
  });

  it("uses the configurable accent for context usage over 50%", () => {
    expect(css).toContain(".contextMeter.active .contextMeterFill { background: var(--accent); }");
  });

  it("renders a dynamic clipped brain overlay for thinking level", () => {
    expect(css).toContain("--thinking-fill: 0%;");
    expect(css).toContain("--thinking-accent: var(--accent);");
    expect(css).toContain(".modelSettingsThinkingIcon::before {");
    expect(css).toContain("height: var(--thinking-fill, 0%)");
    expect(css).toContain(".modelSettingsThinkingIconFill {");
    expect(css).toContain("clip-path: inset(calc(100% - var(--thinking-fill, 0%)) 0 0 0)");
    expect(css).not.toContain('data-thinking-level="low"');
    expect(css).not.toContain('data-thinking-level="xhigh"');
    expect(css).toContain(".modelSettingsThinkingText { display: none; }");
  });

  it("animates the context meter while compacting with reduced-motion support", () => {
    expect(css).toContain(".contextMeter.compacting .contextMeterFill {");
    expect(css).not.toMatch(/\.contextMeter\.compacting \.contextMeterFill \{[^}]*width:\s*100%/s);
    expect(css).toContain("animation: contextMeterPulse 1.25s ease-in-out infinite");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("compact inactive composer styling", () => {
  const css = readFileSync(new URL("../src/styles/composer.css", import.meta.url), "utf8");
  const compactSelector = ".composer.compactInactive:not(:has(#prompt:focus)):not(.expanded)";

  it("collapses the inactive empty composer into a single floating bar", () => {
    expect(css).toContain(`${compactSelector} {`);
    expect(css).toContain("grid-template-columns: minmax(0, 1fr) auto");
    expect(css).toContain("isolation: isolate;");
    expect(css).toContain("background: linear-gradient(180deg, #1b1b1b, #111 58%, #0d0d0d);");
    expect(css).toContain(`${compactSelector}::before {`);
    expect(css).toContain("radial-gradient(ellipse at center, rgba(255,255,255,.07)");
    expect(css).toContain("border-radius: 999px");
    expect(css).toContain(`${compactSelector} textarea {`);
    expect(css).toContain("height: 38px");
  });

  it("keeps model, thinking, attachment, and active stop controls available", () => {
    expect(css).toContain(`${compactSelector} .modelSettingsButton {`);
    expect(css).toContain("width: fit-content;");
    expect(css).toContain("display: inline-flex;");
    expect(css).toContain("justify-content: flex-start;");
    expect(css).toContain(".modelSettingsModelName,");
    expect(css).toContain(".modelSettingsCurrent {");
    expect(css).toContain(".modelSettingsCurrentValue {");
    expect(css).toContain(`${compactSelector} #attachButton,\n${compactSelector} .composerCaptureButton,\n${compactSelector} .composerCaptureCancel,\n${compactSelector} #stopButton,\n${compactSelector}:not([data-capture-chrome="settling"]) #primaryButton {`);
    expect(css).not.toContain(`${compactSelector} #stopButton {\n  display: none !important;`);
  });

  it("keeps compact model settings popover within the viewport", () => {
    expect(css).toContain(".composer .modelSettingsPopover {\n  position: fixed;");
    expect(css).toContain("width: min(960px, calc(100vw - var(--app-layout-left-width, 0px) - var(--app-layout-right-width, 0px) - 32px));");
    expect(css).toContain("transform: translateX(-50%);");
  });

  it("preserves model label width and thinking icon in compact mobile layout", () => {
    const responsiveCss = readFileSync(new URL("../src/styles/responsive.css", import.meta.url), "utf8");
    expect(responsiveCss).toContain(`${compactSelector} .modelControl {\n    flex: 0 1 auto;\n    width: fit-content;\n    max-width: clamp(104px, 34vw, 170px);\n  }`);
    expect(responsiveCss).toContain(".modelSettingsThinking {\n    display: inline-flex;\n  }");
    expect(responsiveCss).toContain(".modelSettingsThinkingText {");
  });

  it("keeps send available while hiding nonessential inactive controls until focus", () => {
    expect(css).toContain(`${compactSelector} .expandButton,\n${compactSelector} #queueToggle,\n${compactSelector} #primaryButton:disabled {\n  display: none !important;\n}`);
    expect(css).not.toMatch(/#primaryButton\s*\{\s*display:\s*none/);
  });

  it("sets or restores the compact inactive state during composer initialization", () => {
    const composer = readFileSync(new URL("../src/composer/composer.ts", import.meta.url), "utf8");
    expect(composer).toContain("function updateCompactInactive()");
    expect(composer).toContain("applyCompactInactive(unfocused && !elements.promptEl.value.trim());");
    expect(composer).toContain("if (restoreFocus) applyCompactInactive(false);\n    else updateCompactInactive();");
  });

  it("routes compact actions through press handlers before focus expands the composer", () => {
    const composer = readFileSync(new URL("../src/composer/composer.ts", import.meta.url), "utf8");
    const compactInteractions = readFileSync(new URL("../src/composer/compactInteractions.ts", import.meta.url), "utf8");
    expect(composer).toContain("bindCompactInactiveAction(elements.attachButton");
    expect(composer).toContain("bindCompactInactiveAction(elements.stopButton");
    expect(compactInteractions).toContain("target.addEventListener(\"pointerdown\", handlePress)");
    expect(compactInteractions).toContain("target.addEventListener(\"mousedown\", handlePress)");
    expect(compactInteractions).toContain("target.addEventListener(\"touchstart\", handlePress, { passive: false })");
  });
});
