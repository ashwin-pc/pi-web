import { describe, expect, it } from "vitest";
import type { PiWebContribution } from "../src/extensions.js";
import { registerRecommendedAddonCore, recommendedAddonScenes, recommendedAddonTurn, assertRecommendedAddonRegistry, recommendedAddonMember, assertRecommendedAddonContext, type RecommendedAddonRegistry } from "./fixtures/scriptedProviderRecommendedAddons.js";

// ROOTLESS validator records only. Not a runtime SDK/session/startup/event producer.
const identity = { provider: "fixture-provider", model: "fixture-model", api: "fixture-api", extensionPath: "/owned/provider.ts" };
function records(): RecommendedAddonRegistry {
  const startups = Array.from({ length: 6 }, (_, index) => ({ version: 1 as const, nonce: "owned-nonce", sessionId: `${String(index + 1).padStart(8, "0")}-bbbb-cccc-dddd-eeeeeeeeeeee`, reason: index === 0 ? "startup" : "new", cwd: "/owned/workspace", previousSessionFile: index === 0 ? null : "/owned/agent/sessions/0.jsonl", sessionFile: `/owned/agent/sessions/${index}.jsonl`, observedName: null, ...identity }));
  return { nonce: "owned-nonce", cwd: "/owned/workspace", sessionRoot: "/owned/agent/sessions", startups };
}
describe("recommended add-ons finite six-role contracts ROOTLESS", () => {
  it("declares exact five-scene order with only two prompted roles and no starter work", () => {
    expect(recommendedAddonScenes).toEqual(["artifact-reference", "notepad", "github", "recap", "git-footer"]);
    expect(recommendedAddonTurn(1)).toEqual({ input: "Create an HTML artifact for the launch brief.", final: "Here is an HTML artifact:\n\n[Interactive preview](/api/artifacts/preview.html)" });
    expect(recommendedAddonTurn(4)).toEqual({ input: "Summarize the launch decision.", final: "The launch direction prioritizes faster handoffs backed by customer evidence." });
    for (const index of [0, 2, 3, 5]) expect(recommendedAddonTurn(index)).toBeNull();
    for (const index of [-1, 6, NaN, 1.5]) expect(() => recommendedAddonTurn(index)).toThrow();
  });
  it("joins six distinct bounded startup files and rejects foreign or unregistered IDs", () => {
    const registry = records(); expect(() => assertRecommendedAddonRegistry(registry, identity)).not.toThrow();
    registry.startups.forEach((row, index) => expect(recommendedAddonMember(registry, identity, row.sessionId)).toBe(index));
    // Every original reset authority is the same actual starter, not the prior scene.
    const linear = registry.startups.map((row, index) => index > 1 ? { ...row, previousSessionFile: registry.startups[index - 1]!.sessionFile } : row);
    expect(() => assertRecommendedAddonRegistry({ ...registry, startups: linear }, identity)).toThrow();
    expect(() => recommendedAddonMember(registry, identity, "ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee")).toThrow();
    expect(() => assertRecommendedAddonRegistry({ ...registry, startups: [...registry.startups, registry.startups[0]!] }, identity)).toThrow();
    for (const patch of [{ nonce: "foreign" }, { sessionId: registry.startups[0]!.sessionId }, { cwd: "/foreign" }, { previousSessionFile: null }, { sessionFile: "/foreign/1.jsonl" }, { observedName: "Already named" }, { reason: "resume" }, { provider: "presentation-only-claude" }]) {
      const startups = registry.startups.map((row, index) => index === 1 ? { ...row, ...patch } : row);
      expect(() => assertRecommendedAddonRegistry({ ...registry, startups }, identity)).toThrow();
    }
  });
  it("requires one genuine user per prompted role and refuses every model call from empty roles", () => {
    for (const index of [1, 4]) {
      const turn = recommendedAddonTurn(index)!; const user = { role: "user" as const, content: turn.input, timestamp: 1 };
      expect(() => assertRecommendedAddonContext([user], index, 1)).not.toThrow();
      expect(() => assertRecommendedAddonContext([user, user], index, 1)).toThrow();
      expect(() => assertRecommendedAddonContext([{ ...user, content: "foreign" }], index, 1)).toThrow();
      expect(() => assertRecommendedAddonContext([user], index, 2)).toThrow();
    }
    for (const index of [0, 2, 3, 5]) expect(() => assertRecommendedAddonContext([], index, 1)).toThrow();
  });
  // A function-call spy for declarative component contracts, not SDK/web state or an event producer.
  function contributions() {
    const captured = new Map<string, PiWebContribution>();
    registerRecommendedAddonCore({ web: { contribute: (key: string, spec: PiWebContribution | undefined) => {
      if (!spec || captured.has(key)) throw new Error("Unexpected component registration"); captured.set(key, spec);
    } } }, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    return captured;
  }
  it("registers all five UI components with explicit Notepad launcher and exact initial records", async () => {
    const entries = contributions();
    expect([...entries.keys()].sort()).toEqual(["artifact-reference", "github", "global-notepad", "global-notepad-launcher", "local-git-footer", "website-recap-preview"]);
    const launcher = entries.get("global-notepad-launcher");
    expect(launcher).toEqual({ slot: "fab", kind: "static", title: "Global notepad", label: "Notepad", icon: "notebook-pen", opens: "global-notepad" });
    const panel = entries.get("global-notepad");
    if (panel?.slot !== "panel" || panel.kind !== "rendered") throw new Error("Notepad component missing");
    const view = await panel.render(); expect(view.title).toBe("Global notepad");
    for (const literal of [".gnp li.gnpPinned", 'class="gnpQuickAdd"', 'maxlength="2000"', 'id="gnp-entry-n-plan"', 'id="gnp-entry-n-note"', 'id="gnp-entry-n-decision"', "Review the launch checklist with the team", "Customer research notes are ready for handoff", "Use the compact composer for phone layouts", "due 2026-06-12", "Notes &amp; decisions", 'data-web-panel-action="filter"']) expect(view.html).toContain(literal);
    expect(view.html?.indexOf('id="gnp-entry-n-note"')).toBeLessThan(view.html!.indexOf('id="gnp-entry-n-decision"'));
    expect(view.html).not.toContain("source session");
  });
  it("renders original finite GitHub issue and pull-request tables without executing Git or gh", async () => {
    const git = contributions().get("github");
    if (git?.slot !== "git-tab" || git.kind !== "rendered") throw new Error("GitHub component missing");
    expect(git.title).toBe("GitHub issues and pull requests for example/studio");
    const issues = await git.render(); expect(issues.title).toBe("GitHub");
    for (const literal of [".ghPanel", "@media (max-width:760px)", "example/studio", "remote origin · fetched with gh", "Open issues", "#184", "#179", "Clarify keyboard shortcuts in onboarding", "Keep attachment drafts after reconnecting", "assigned @lee", "documentation", "reliability", 'class="ghTab active"']) expect(issues.html).toContain(literal);
    const prs = await git.render({ action: "tab", payload: { tab: "prs" } });
    for (const literal of ["Open pull requests", "#192", "Improve compact composer controls", "composer-controls → main", "review required", "@alex"]) expect(prs.html).toContain(literal);
    expect(() => git.render({ action: "attach-context", payload: { kind: "issue", number: 184 } })).toThrow();
  });
  it("retains actual selected-session Reference markup and refuses foreign/query/wrong-kind contexts", async () => {
    const reference = contributions().get("artifact-reference");
    if (reference?.slot !== "artifact-action" || reference.kind !== "rendered") throw new Error("Reference component missing");
    const path = "/api/session-artifacts/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/preview.html";
    const context = { path, name: "preview.html", kind: "html" };
    const view = await reference.render({ context });
    expect(view.markdown).toContain("**Markdown link:**"); expect(view.markdown).toContain(`](${path})`);
    for (const patch of [{ path: path.replace("aaaaaaaa", "ffffffff") }, { path: `${path}?download=1` }, { path: "/api/artifacts/preview.html" }, { kind: "image" }, { name: "other.html" }]) expect(() => reference.render({ context: { ...context, ...patch } })).toThrow();
  });
});
