import { describe, expect, it } from "vitest";
import { ICON_NAMES } from "../server/shared/iconNames.js";
import { arrangeTitleBarItems, normalizeTitleBarItem, readTitleBarDescriptor } from "../server/shared/titleBarItems.js";

describe("title bar items", () => {
  it("works out how an item is drawn from what it shows", () => {
    // Text, with or without an icon, is a status item on the right.
    expect(normalizeTitleBarItem({ title: "Git branch", icon: "git-branch", view: { text: "main" } }))
      .toEqual({ title: "Git branch", icon: "git-branch", view: { text: "main", tone: "neutral", type: "status" }, region: "right", priority: 0 });
    // An icon and no text is a button.
    expect(normalizeTitleBarItem({ title: "Notes", icon: "notebook-pen", opens: "notes", region: "left", priority: 5 }))
      .toEqual({ title: "Notes", icon: "notebook-pen", view: { tone: "neutral", type: "action" }, region: "left", priority: 5 });
    // A search box is asked for by name and goes to the centre.
    expect(normalizeTitleBarItem({ title: "Search", view: { type: "search", text: "Search…" }, effect: { type: "open-command-palette" } }))
      .toEqual({ title: "Search", view: { text: "Search…", tone: "neutral", type: "search" }, region: "center", priority: 0 });
  });

  it("accepts every icon pi-web ships", () => {
    expect(ICON_NAMES.length).toBeGreaterThan(40);
    for (const icon of ICON_NAMES) expect(normalizeTitleBarItem({ title: "Any", icon, view: { text: "x" } }).icon).toBe(icon);
  });

  it("shortens run-time text instead of rejecting it", () => {
    const item = normalizeTitleBarItem({ title: "Git branch", view: { text: "feat/\nan-extremely-long-branch-name-that-keeps-going-and-going" } });
    expect(item.view.text).toBe("feat/ an-extremely-long-branch-name-that");
    expect(item.view.text).toHaveLength(40);
  });

  it("rejects an item that could not work, saying what to change", () => {
    const bad = (spec: Record<string, unknown>) => () => normalizeTitleBarItem(spec);
    expect(bad({ view: { text: "x" } })).toThrow("requires a title");
    expect(bad({ title: "Empty" })).toThrow("needs view.text or an icon");
    expect(bad({ title: "Empty", view: { text: "  " } })).toThrow("needs view.text or an icon");
    expect(bad({ title: "Icon", icon: "no-such-icon", view: { text: "x" } })).toThrow('unknown icon "no-such-icon"');
    expect(bad({ title: "Button", icon: "flag" })).toThrow("icon-only title bar item needs opens, invoke or effect");
    expect(bad({ title: "Search", view: { type: "search" }, opens: "x" })).toThrow("needs view.text as its placeholder");
    expect(bad({ title: "Search", view: { type: "search", text: "Search" } })).toThrow("search box needs opens, invoke or effect");
    expect(bad({ title: "Type", view: { type: "status", text: "x" } })).toThrow('view.type can only be "search"');
    expect(bad({ title: "Tone", view: { text: "x", tone: "loud" } })).toThrow('unknown tone "loud"');
    expect(bad({ title: "Region", view: { text: "x" }, region: "top" })).toThrow('unknown region "top"');
    expect(bad({ title: "Priority", view: { text: "x" }, priority: "high" })).toThrow("priority must be a number");
    expect(bad({ title: "Clicks", view: { text: "x" }, opens: "a", effect: { type: "open-command-palette" } })).toThrow("one of opens, invoke and effect");
  });

  it("re-reads what the server sent and skips anything malformed", () => {
    expect(readTitleBarDescriptor({ key: "a", title: "A", view: { text: "x", tone: "success", type: "status" }, region: "left", priority: 2, invokes: true }))
      .toEqual({ key: "a", title: "A", view: { text: "x", tone: "success", type: "status" }, region: "left", priority: 2, invokes: true });
    // Unknown values fall back; nothing unexpected is carried through.
    expect(readTitleBarDescriptor({ key: "b", title: "B", icon: "no-such-icon", view: { text: "x", tone: "loud", type: "status" }, region: "top", priority: "1", effect: { type: "run-shell" }, extra: 1 }))
      .toEqual({ key: "b", title: "B", view: { text: "x", tone: "neutral", type: "status" }, region: "right", priority: 0, invokes: false });
    for (const broken of [undefined, {}, { key: "c" }, { key: "c", view: { type: "status" } }, { key: "c", view: { type: "action" } }, { key: "c", view: { type: "banner", text: "x" } }]) {
      expect(readTitleBarDescriptor(broken)).toBeUndefined();
    }
  });

  it("arranges items the same way however they were registered", () => {
    const item = (key: string, region: "left" | "center" | "right", priority = 0) => ({ key, region, priority });
    const items = [item("device", "right", 5), item("ci", "left", 20), item("search", "center"), item("notes", "right", 25), item("branch", "left", 30), item("queue", "right", 5)];
    const expected = { left: ["branch", "ci"], centre: "search", right: ["notes", "device", "queue"] };
    for (const order of [items, [...items].reverse()]) {
      const arranged = arrangeTitleBarItems(order);
      expect({ left: arranged.left.map((entry) => entry.key), centre: arranged.centre?.key, right: arranged.right.map((entry) => entry.key) }).toEqual(expected);
    }
    // The centre holds one item: the highest priority that asked for it. The other joins the right region.
    const contested = arrangeTitleBarItems([item("search", "center"), item("title", "center", 9), item("notes", "right", 25)]);
    expect(contested.centre?.key).toBe("title");
    expect(contested.right.map((entry) => entry.key)).toEqual(["notes", "search"]);
    expect(arrangeTitleBarItems([]).centre).toBeUndefined();
  });
});
