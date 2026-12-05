import { describe, expect, it } from "vitest";
import type { PiWebContribution } from "../src/extensions.js";
import { websiteStoryPlan, websiteStoryRichHtml, registerWebsiteStoryUi } from "./fixtures/scriptedProviderWebsiteStory.js";

// ROOTLESS data/component call spies only, not SDK/session/tool/event producers.
const actualIdShape = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
function capture() {
  const entries = new Map<string, PiWebContribution>();
  registerWebsiteStoryUi({ web: { contribute: (key: string, spec: PiWebContribution | undefined) => {
    if (!spec || entries.has(key)) throw new Error("Unexpected website component registration"); entries.set(key, spec);
  } } }, actualIdShape);
  return entries;
}
describe("approved website story data and public UI ROOTLESS", () => {
  it("retains original text/input while declaring only the two approved owned-relative tool paths", () => {
    expect(Object.isFrozen(websiteStoryPlan)).toBe(true);
    expect(websiteStoryPlan).toEqual({
      input: "Create the launch brief story from the interview and research notes.",
      intro: "## Launch brief ready\n\nI synthesized **14 customer interviews** and the latest market notes into one focused launch story.",
      final: "### Recommended direction\n\n- **Lead with faster handoffs** — the clearest repeated customer outcome.\n- **Support it with proof** — three interview moments are ready to quote.\n- **Keep the launch focused** — one audience, one promise, one next step.\n\n[Open the visual launch brief](/api/artifacts/launch-brief.html)",
      readPath: "research/interview-notes.md",
      readText: "14 interview summaries, 38 tagged observations, and 6 supporting market notes.",
      writePath: "deliverables/spring-launch-brief.html",
      writeText: "Concise launch brief and visual summary",
    });
    for (const path of [websiteStoryPlan.readPath, websiteStoryPlan.writePath]) {
      expect(path.startsWith("/")).toBe(false); expect(path.split("/")).not.toContain("..");
    }
  });
  it("keeps the original rich HTML presentation separate from the bytes the real builtin must write", () => {
    expect(websiteStoryRichHtml).not.toBe(websiteStoryPlan.writeText);
    expect(websiteStoryRichHtml.startsWith("<!doctype html><style>*{box-sizing:border-box}")).toBe(true);
    for (const original of ['<main class="brief">', "Spring launch · research brief", "Make every handoff feel effortless.", "A launch direction grounded in 14 customer conversations and six market notes.", "<strong>11/14</strong>", "<strong>3×</strong>", "<strong>1</strong>", "@media(max-width:520px)", "Lead with faster handoffs. Prove it with customer evidence. End with one simple next step."]) expect(websiteStoryRichHtml).toContain(original);
    expect(websiteStoryRichHtml.match(/<div class="card">/g)).toHaveLength(3);
    expect(websiteStoryRichHtml.endsWith("</section></main>")).toBe(true);
    expect(websiteStoryPlan.writeText).not.toContain("<html");
  });
  it("registers the original Decisions panel and explicit launcher, and renders three original records/status", async () => {
    const entries = capture(); expect([...entries.keys()]).toEqual(["website-launch-board", "website-launch-board-launcher"]);
    expect(entries.get("website-launch-board-launcher")).toEqual({ slot: "fab", kind: "static", title: "Launch decisions", label: "Decisions", icon: "list-checks", opens: "website-launch-board" });
    const panel = entries.get("website-launch-board");
    if (panel?.slot !== "panel" || panel.kind !== "rendered") throw new Error("Website Decisions panel missing");
    expect(panel.title).toBe("Launch decisions"); expect(panel.label).toBe("Decisions"); expect(panel.icon).toBe("list-checks");
    const view = await panel.render(); expect(view.title).toBe("Launch decisions");
    expect(view.html?.match(/<li class="launchDecision">/g)).toHaveLength(3);
    for (const original of [".launchBoardSummary", "Research synthesized · owners aligned", "Lead with faster team handoffs", "Use the interview proof points", "Ship the one-page visual brief", "Owner: Maya", "Owner: Research", "Owner: Studio", "#positioning", "#evidence", "#deliverable", 'role="status">3 decisions ready for launch', 'data-web-panel-action="approve">Approve brief']) expect(view.html).toContain(original);
    const approved = await panel.render({ action: "approve" }); expect(approved.html).toContain("Launch brief approved for handoff.");
    expect((await panel.render()).html).toContain("3 decisions ready for launch"); // Pure view response; no persisted approval/store.
  });
  it("refuses malformed session identity or missing public bridge rather than injecting UI state", () => {
    for (const id of ["mock-current", "website-launch", "", `${actualIdShape}?x`]) expect(() => registerWebsiteStoryUi({ web: { contribute() {} } }, id)).toThrow();
    for (const ui of [undefined, null, {}, { web: {} }, { web: { contribute: true } }]) expect(() => registerWebsiteStoryUi(ui, actualIdShape)).toThrow();
  });
});
