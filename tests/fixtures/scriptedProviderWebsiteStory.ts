import type { PiWebContributionEvent, PiWebContributionView, PiWebUi } from "../../src/extensions.js";

/** Approved owned-relative paths; SDK itself must execute/read/write and return the results. */
export const websiteStoryPlan = Object.freeze({
  input: "Create the launch brief story from the interview and research notes.",
  intro: "## Launch brief ready\n\nI synthesized **14 customer interviews** and the latest market notes into one focused launch story.",
  final: "### Recommended direction\n\n- **Lead with faster handoffs** — the clearest repeated customer outcome.\n- **Support it with proof** — three interview moments are ready to quote.\n- **Keep the launch focused** — one audience, one promise, one next step.\n\n[Open the visual launch brief](/api/artifacts/launch-brief.html)",
  readPath: "research/interview-notes.md",
  readText: "14 interview summaries, 38 tagged observations, and 6 supporting market notes.",
  writePath: "deliverables/spring-launch-brief.html",
  writeText: "Concise launch brief and visual summary",
});

/** Original browser route fixture ONLY, not the bytes produced by the native write. */
export const websiteStoryRichHtml = `<!doctype html><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;padding:28px;background:#0d1015;color:#f6f2e8;font:15px system-ui}.brief{max-width:760px;margin:auto}.eyebrow{color:#e2b15f;font-size:11px;font-weight:750;letter-spacing:.16em;text-transform:uppercase}h1{margin:8px 0 6px;font-size:34px;line-height:1.05}p{margin:0;color:#aeb4bf;line-height:1.5}.signal{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:24px 0}.card{min-height:112px;padding:15px;border:1px solid #343a45;border-radius:14px;background:#161a21}.card strong{display:block;margin-bottom:9px;color:#e2b15f;font-size:24px}.card span{color:#c8cdd5;font-size:12px;line-height:1.4}.direction{padding:17px;border-left:3px solid #e2b15f;border-radius:4px 14px 14px 4px;background:#191a1c}.direction b{display:block;margin-bottom:5px}@media(max-width:520px){body{padding:20px}.signal{grid-template-columns:1fr 1fr}.signal .card:last-child{grid-column:1/-1}h1{font-size:29px}}</style><main class="brief"><div class="eyebrow">Spring launch · research brief</div><h1>Make every handoff feel effortless.</h1><p>A launch direction grounded in 14 customer conversations and six market notes.</p><section class="signal"><div class="card"><strong>11/14</strong><span>called team handoffs their biggest source of delay</span></div><div class="card"><strong>3×</strong><span>more confidence when progress stayed visible</span></div><div class="card"><strong>1</strong><span>clear promise across the launch story</span></div></section><section class="direction"><b>Recommended direction</b><p>Lead with faster handoffs. Prove it with customer evidence. End with one simple next step.</p></section></main>`;

function renderWebsiteLaunchBoard(event?: PiWebContributionEvent): PiWebContributionView {
  const status = event?.action === "approve" ? "Launch brief approved for handoff." : "3 decisions ready for launch";
  return {
    title: "Launch decisions",
    html: `<style>
      .launchBoard { display: grid; gap: 14px; font-size: 13.5px; }
      .launchBoardSummary { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px; border: 1px solid color-mix(in srgb, var(--accent) 42%, var(--border)); border-radius: 12px; background: color-mix(in srgb, var(--accent) 8%, var(--panel-2)); }
      .launchBoardSummary strong { display: block; margin-bottom: 3px; color: var(--text); }
      .launchBoardSummary span, .launchDecisionMeta { color: var(--muted); font-size: 11.5px; }
      .launchDecisionList { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
      .launchDecision { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px; padding: 11px; border: 1px solid var(--border); border-radius: 11px; background: color-mix(in srgb, var(--panel-2) 62%, transparent); }
      .launchDecisionIcon { display: grid; place-items: center; width: 25px; height: 25px; border-radius: 8px; background: color-mix(in srgb, var(--accent) 16%, var(--panel-2)); color: var(--accent); font-weight: 700; }
      .launchDecisionTitle { margin-bottom: 4px; color: var(--text); font-weight: 650; line-height: 1.35; }
      .launchDecisionMeta { display: flex; flex-wrap: wrap; gap: 6px; }
      .launchDecisionTag { color: var(--accent); }
      .launchBoardActions { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      .launchBoardStatus { color: var(--muted); font-size: 12px; }
    </style>
    <div class="launchBoard">
      <div class="launchBoardSummary">
        <div><strong>Spring launch brief</strong><span>Research synthesized · owners aligned</span></div>
        <span>Ready</span>
      </div>
      <ul class="launchDecisionList">
        <li class="launchDecision"><span class="launchDecisionIcon">1</span><div><div class="launchDecisionTitle">Lead with faster team handoffs</div><div class="launchDecisionMeta"><span>Owner: Maya</span><span class="launchDecisionTag">#positioning</span></div></div></li>
        <li class="launchDecision"><span class="launchDecisionIcon">2</span><div><div class="launchDecisionTitle">Use the interview proof points</div><div class="launchDecisionMeta"><span>Owner: Research</span><span class="launchDecisionTag">#evidence</span></div></div></li>
        <li class="launchDecision"><span class="launchDecisionIcon">3</span><div><div class="launchDecisionTitle">Ship the one-page visual brief</div><div class="launchDecisionMeta"><span>Owner: Studio</span><span class="launchDecisionTag">#deliverable</span></div></div></li>
      </ul>
      <div class="launchBoardActions"><span class="launchBoardStatus" role="status">${status}</span><button class="webPanelButton" type="button" data-web-panel-action="approve">Approve brief</button></div>
    </div>`,
  };
}

/** Registration only: ownership is independently joined by the real SDK startup harness. */
export function registerWebsiteStoryUi(ui: unknown, actualSessionId: string): void {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(actualSessionId)) throw new Error("Website story actual session ID refused");
  if (!ui || typeof ui !== "object" || !("web" in ui) || !ui.web || typeof ui.web !== "object" || !("contribute" in ui.web) || typeof ui.web.contribute !== "function") throw new Error("Public website story contribution bridge unavailable");
  const web = ui.web as unknown as Pick<PiWebUi, "contribute">;
  web.contribute("website-launch-board", {
    slot: "panel", kind: "rendered", title: "Launch decisions", label: "Decisions", icon: "list-checks", render: renderWebsiteLaunchBoard,
  });
  web.contribute("website-launch-board-launcher", {
    slot: "fab", kind: "static", title: "Launch decisions", label: "Decisions", icon: "list-checks", opens: "website-launch-board",
  });
}
