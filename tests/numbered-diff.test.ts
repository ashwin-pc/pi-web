import { describe, expect, it } from "vitest";
import { renderNumberedDiff, renderUnifiedPatch, setDiffLayout } from "../src/components/diff.js";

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
