import { afterEach, expect, it, vi } from "vitest";
import { renderSessionActivity } from "../src/sessions/sessionActivity.js";
afterEach(() => vi.unstubAllGlobals());
it("waiting count changes refresh the ribbon description even with identical names", () => {
  const children: Array<{ title?: string; remove(): void; setAttribute(name: string, value: string): void }> = [];
  const host = { classList: { add() {}, toggle() {} }, dataset: {} as Record<string, string>,
    querySelectorAll: () => [...children], append: (node: typeof children[number]) => children.push(node) };
  vi.stubGlobal("document", { createElement: () => {
    const node = { title: "", className: "", aria: "", remove() { children.splice(children.indexOf(node), 1); }, setAttribute(_name: string, value: string) { node.aria = value; } }; return node;
  } });
  renderSessionActivity(host as unknown as HTMLElement, { kind: "waiting", waiting: { count: 1, names: ["worker"] } });
  expect(children[0].title).toContain("1 spawned session:");
  renderSessionActivity(host as unknown as HTMLElement, { kind: "waiting", waiting: { count: 2, names: ["worker"] } });
  expect(children).toHaveLength(1); expect(children[0].title).toContain("2 spawned sessions:");
});
