import type { PiWebUi } from "../../src/extensions.js";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { assertImageArtifactSystem, htmlArtifactPlan } from "./scriptedProviderImageArtifact.js";
import { assertSessionDefaultsStartup, defaultsId, type SessionDefaultsStartup } from "./scriptedProviderSessionDefaults.js";

// Finite fixture presentation and validators; no add-on filesystem store or native/remote execution.
export const recommendedAddonScenes = Object.freeze(["artifact-reference", "notepad", "github", "recap", "git-footer"] as const);
export const recommendedAddonTurns = Object.freeze([
  null,
  Object.freeze({ input: "Create an HTML artifact for the launch brief.", final: htmlArtifactPlan.final }),
  null,
  null,
  Object.freeze({ input: "Summarize the launch decision.", final: "The launch direction prioritizes faster handoffs backed by customer evidence." }),
  null,
] as const);
export function recommendedAddonTurn(index: number): { readonly input: string; readonly final: string } | null {
  if (!Number.isSafeInteger(index) || index < 0 || index > 5) throw new Error("Finite recommended add-ons role refused");
  return recommendedAddonTurns[index]!;
}
export interface RecommendedAddonRegistry {
  readonly nonce: string;
  readonly cwd: string;
  readonly sessionRoot: string;
  readonly startups: readonly SessionDefaultsStartup[];
}
export interface RecommendedAddonIdentity { readonly provider: string; readonly model: string; readonly api: string; readonly extensionPath: string }
/** Validate actual SDK startup receipts, never enumerate guessed UUIDs or abandoned session lists. */
export function assertRecommendedAddonRegistry(registry: RecommendedAddonRegistry, identity: RecommendedAddonIdentity): void {
  if (!registry.cwd.startsWith("/") || !registry.sessionRoot.startsWith("/") || registry.startups.length < 1 || registry.startups.length > 6) throw new Error("Recommended add-ons finite root bound refused");
  const ids = new Set<string>(); const files = new Set<string>();
  for (let index = 0; index < registry.startups.length; index++) {
    const row = registry.startups[index]!; assertSessionDefaultsStartup(row, registry.nonce);
    if (ids.has(row.sessionId) || row.sessionFile === null || files.has(row.sessionFile) || !row.sessionFile.startsWith(`${registry.sessionRoot}/`)
      || row.cwd !== registry.cwd || row.provider !== identity.provider || row.model !== identity.model || row.api !== identity.api || row.extensionPath !== identity.extensionPath
      || row.observedName !== null || row.reason !== (index === 0 ? "startup" : "new") || row.previousSessionFile !== (index === 0 ? null : registry.startups[0]!.sessionFile)) throw new Error("Recommended add-ons actual startup lineage refused");
    ids.add(row.sessionId); files.add(row.sessionFile);
  }
}
export function recommendedAddonMember(registry: RecommendedAddonRegistry, identity: RecommendedAddonIdentity, sessionId: string): number {
  assertRecommendedAddonRegistry(registry, identity); defaultsId(sessionId);
  const index = registry.startups.findIndex(row => row.sessionId === sessionId);
  if (index < 0) throw new Error("Unregistered recommended add-ons session"); return index;
}
export function assertRecommendedAddonContext(messages: TranscriptContext["messages"], index: number, request: number): void {
  const turn = recommendedAddonTurn(index);
  if (!turn || request !== 1) throw new Error("Empty recommended add-ons role cannot invoke a model");
  messages.filter(row => row.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter(row => row.role !== "system"); const user = turns[0];
  if (turns.length !== 1 || user?.role !== "user" || (typeof user.content === "string" ? user.content !== turn.input
    : JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: turn.input }]))) throw new Error("Recommended add-ons sole exact real user refused");
}
function escapeAddonHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]!));
}
const notepadStyles = `
<style>
.gnp { display: grid; gap: 14px; font-size: 13.5px; }
.gnp form { margin: 0; }
.gnp .gnpQuickAdd { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 8px; }
.gnp .gnpQuickAdd input[type="text"], .gnp input[type="text"], .gnp input[type="date"], .gnp select, .gnp textarea {
  box-sizing: border-box; width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 9px;
  background: color-mix(in srgb, var(--panel-2) 82%, black); color: var(--text); font: inherit;
}
.gnp .gnpQuickAdd input:focus, .gnp input:focus, .gnp select:focus, .gnp textarea:focus { outline: none; border-color: var(--accent); }
.gnp h3 { margin: 6px 0 0; font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
.gnp ul { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.gnp li { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 8px; align-items: start; padding: 8px 10px; border: 1px solid var(--border); border-radius: 10px; background: color-mix(in srgb, var(--panel-2) 55%, transparent); }
.gnp li.gnpPinned { border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); }
.gnp li.gnpDeepLinked { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 28%, transparent); }
.gnp li.gnpClosed .gnpText { color: var(--muted); text-decoration: line-through; }
.gnp .gnpText { overflow-wrap: anywhere; }
.gnp .gnpMeta { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 3px; font-size: 11.5px; color: var(--muted); }
.gnp .gnpMeta a { color: inherit; text-decoration: underline dotted; }
.gnp .gnpDueSoon { color: #fbbf24; }
.gnp .gnpOverdue { color: var(--danger); }
.gnp .gnpTag { color: var(--accent); }
.gnp .gnpRowActions { display: flex; gap: 4px; }
.gnp .gnpIconButton { min-width: 26px; padding: 3px 6px; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--muted); font: inherit; cursor: pointer; }
.gnp .gnpIconButton:hover { border-color: var(--border); background: var(--panel-2); color: var(--text); }
.gnp .gnpCheck { margin-top: 3px; accent-color: var(--accent); }
.gnp details { border: 1px dashed var(--border); border-radius: 10px; padding: 6px 10px; }
.gnp details summary { cursor: pointer; color: var(--muted); font-size: 12px; }
.gnp .gnpEmpty { padding: 18px 4px; color: var(--muted); text-align: center; }
.gnp .gnpEditGrid { display: grid; gap: 8px; }
.gnp .gnpStatus { min-height: 16px; font-size: 12px; color: var(--muted); }
</style>`;
function noteRelativeTime(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "now";
  const minutes = Math.floor(ms / 60_000); if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60); if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24); return days < 30 ? `${days}d ago` : iso.slice(0, 10);
}
function recommendedNotepadHtml(): string {
  // Original three initial records: pinned task plus two notes/decisions. No store is opened.
  const entries = [
    { id: "n-plan", text: "Review the launch checklist with the team", kind: "task", pinned: true, tags: ["launch"], due: "2026-06-12", created: "2026-06-01T09:00:00Z", updated: "2026-06-01T09:00:00Z", by: "user" },
    { id: "n-note", text: "Customer research notes are ready for handoff", kind: "note", pinned: false, tags: ["research"], due: undefined, created: "2026-06-01T09:10:00Z", updated: "2026-06-01T09:10:00Z", by: "user" },
    { id: "n-decision", text: "Use the compact composer for phone layouts", kind: "decision", pinned: false, tags: ["mobile"], due: undefined, created: "2026-06-01T09:05:00Z", updated: "2026-06-01T09:05:00Z", by: "agent" },
  ];
  const now = new Date(); const pad = (value: number) => String(value).padStart(2, "0");
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const row = (entry: typeof entries[number]) => {
    const payload = escapeAddonHtml(JSON.stringify({ id: entry.id }));
    const dueClass = entry.due && entry.due < today ? "gnpOverdue" : entry.due === today ? "gnpDueSoon" : "";
    return `<li id="gnp-entry-${escapeAddonHtml(entry.id)}" class="${entry.pinned ? "gnpPinned" : ""}  ">
    ${entry.kind === "task" ? `<input class="gnpCheck" type="checkbox"  data-web-panel-action="done" data-web-panel-payload='${payload}' aria-label="Mark done">` : `<span aria-hidden="true">${entry.kind === "decision" ? "⚖️" : "🗒"}</span>`}
    <div>
      <div class="gnpText">${escapeAddonHtml(entry.text)}</div>
      <div class="gnpMeta">
        ${entry.due ? `<span class="${dueClass}">due ${escapeAddonHtml(entry.due)}</span>` : ""}
        ${entry.tags.map(tag => `<span class="gnpTag">#${escapeAddonHtml(tag)}</span>`).join("")}
        <span title="${escapeAddonHtml(entry.created)}">${entry.by === "agent" ? "🤖 agent" : "👤 you"} · ${escapeAddonHtml(noteRelativeTime(entry.updated))}</span>
      </div>
    </div>
    <div class="gnpRowActions">
      <button class="gnpIconButton" type="button" data-web-panel-action="${entry.pinned ? "unpin" : "pin"}" data-web-panel-payload='${payload}' title="${entry.pinned ? "Unpin" : "Pin as important"}">${entry.pinned ? "📌" : "📍"}</button>
      <button class="gnpIconButton" type="button" data-web-panel-action="edit-form" data-web-panel-payload='${payload}' title="Edit">✎</button>
      <button class="gnpIconButton" type="button" data-web-panel-action="drop" data-web-panel-payload='${payload}' title="Drop (archive without completing)">✕</button>
    </div>
  </li>`;
  };
  const section = (title: string, pinned: boolean) => `<h3>${escapeAddonHtml(title)}</h3><ul>${entries.filter(entry => entry.pinned === pinned).map(row).join("")}</ul>`;
  return `${notepadStyles}
  <div class="gnp">
    <form class="gnpQuickAdd" data-web-panel-action="add">
      <input type="text" name="text" placeholder="Add a task or note…" maxlength="2000" autofocus>
      <select name="kind" aria-label="Kind">
        <option value="task">Task</option>
        <option value="note">Note</option>
        <option value="decision">Decision</option>
      </select>
      <button class="webPanelButton" type="submit" data-web-panel-action="add">Add</button>
    </form>
    <form class="gnpQuickAdd" data-web-panel-action="filter">
      <input type="text" name="query" placeholder="Filter by text or #tag…" value="">
      <button class="webPanelButton" type="submit" data-web-panel-action="filter">Filter</button>
      <button class="webPanelButton" type="button" data-web-panel-action="view">Refresh</button>
    </form>
    <div class="gnpStatus" role="status"></div>
    
    ${section("📌 Pinned", true)}
    
    ${section("🗒 Notes & decisions", false)}
    
  </div>`;
}
const githubStyles = `<style>
    .ghPanel { --ghPanePad:12px; display:flex; flex-direction:column; gap:8px; min-height:100%; min-width:0; max-width:100%; font-size:13px; line-height:1.32; }
    .ghPanel, .ghPanel * { box-sizing:border-box; }
    .ghTop { display:flex; justify-content:space-between; gap:8px; align-items:flex-start; min-width:0; }
    .ghRepo { min-width:0; }
    .ghRepoName { font-weight:700; color:var(--text); overflow-wrap:anywhere; word-break:break-word; }
    .ghRepoMeta { color:var(--muted); font-size:11px; margin-top:1px; }
    .ghOpenLink { color:var(--accent); text-decoration:none; font-size:11px; white-space:nowrap; }
    .ghPanel button { border:1px solid var(--border); border-radius:7px; background:color-mix(in srgb, var(--panel) 82%, var(--text) 8%); color:var(--text); cursor:pointer; font:inherit; }
    .ghPanel button:hover { border-color:color-mix(in srgb, var(--accent) 55%, var(--border)); }
    .ghTabs { display:grid; grid-template-columns:1fr 1fr; gap:5px; min-width:0; }
    .ghTab { padding:6px 8px; color:var(--muted); min-width:0; white-space:normal; }
    .ghTab.active { color:var(--text); border-color:color-mix(in srgb, var(--accent) 60%, var(--border)); background:color-mix(in srgb, var(--accent) 14%, transparent); }
    .ghToolbar { display:flex; justify-content:space-between; align-items:center; gap:8px; color:var(--muted); font-size:11px; min-width:0; }
    .ghToolbar > span { min-width:0; overflow-wrap:anywhere; }
    .ghRefresh, .ghBack { padding:4px 7px; color:var(--muted); }
    .ghTableWrap { margin:0 calc(-1 * var(--ghPanePad)); border-top:1px solid var(--border); border-bottom:1px solid var(--border); overflow:hidden; min-width:0; }
    .ghTable { width:100%; table-layout:fixed; border-collapse:collapse; border-spacing:0; }
    .ghTable th, .ghTable td { min-width:0; padding:6px 8px; border-bottom:1px solid var(--border); vertical-align:top; text-align:left; white-space:normal; overflow-wrap:anywhere; word-break:break-word; }
    .ghTable th:first-child, .ghTable td:first-child { padding-left:var(--ghPanePad); }
    .ghTable th:last-child, .ghTable td:last-child { padding-right:var(--ghPanePad); }
    .ghTable tbody tr:last-child td { border-bottom:0; }
    .ghTable thead th { color:var(--muted); font-size:10px; font-weight:650; letter-spacing:.06em; text-transform:uppercase; background:color-mix(in srgb, var(--panel) 88%, var(--text) 4%); }
    .ghRow { cursor:pointer; }
    .ghRow:hover td { background:var(--panel-2); }
    .ghColNumber { width:48px; }
    .ghColWho { width:84px; }
    .ghColUpdated { width:68px; }
    .ghNumberCell { color:var(--muted); font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:11px; }
    .ghPanel .ghNumberButton { border:0; background:transparent; border-radius:4px; padding:1px 2px; color:var(--accent); font-family:inherit; font-size:inherit; }
    .ghPanel .ghNumberButton:hover { border:0; background:color-mix(in srgb, var(--accent) 14%, transparent); text-decoration:underline; }
    .ghTitleCell { width:auto; }
    .ghWhoCell, .ghUpdatedCell { color:var(--muted); font-size:11px; }
    .ghRowTitle { display:block; max-width:100%; font-weight:650; color:var(--text); overflow-wrap:anywhere; word-break:break-word; }
    .ghRowSub { margin-top:2px; display:flex; flex-wrap:wrap; gap:3px 5px; min-width:0; color:var(--muted); font-size:10px; }
    .ghRowSub > span, .ghDetailMeta > span { min-width:0; max-width:100%; overflow-wrap:anywhere; word-break:break-word; }
    .ghDetailMeta { display:flex; flex-wrap:wrap; gap:4px 6px; min-width:0; color:var(--muted); font-size:11px; }
    .ghPill { display:inline-flex; align-items:center; max-width:100%; border:1px solid var(--border); border-radius:999px; padding:0 5px; font-size:10px; color:var(--muted); white-space:normal; overflow-wrap:anywhere; }
    .ghPill.draft { color:#fde68a; border-color:color-mix(in srgb, #facc15 45%, transparent); }
    .ghPill.review { color:#bfdbfe; border-color:color-mix(in srgb, #60a5fa 45%, transparent); }
    .ghLabel { color:#c4b5fd; border-color:color-mix(in srgb, #a78bfa 45%, transparent); }
    .ghEmpty, .ghError { border:1px dashed var(--border); border-radius:9px; padding:10px; color:var(--muted); }
    .ghError { color:var(--danger); border-color:color-mix(in srgb, var(--danger) 45%, transparent); background:color-mix(in srgb, var(--danger) 8%, transparent); }
    .ghDetail { display:flex; flex-direction:column; gap:9px; min-width:0; }
    .ghDetailHeader { display:flex; flex-direction:column; gap:5px; min-width:0; }
    .ghDetailTitle { margin:0; font-size:16px; line-height:1.25; overflow-wrap:anywhere; word-break:break-word; }
    .ghDetailActions { display:flex; justify-content:space-between; gap:8px; align-items:center; min-width:0; }
    .ghBody, .ghComment { overflow-wrap:anywhere; border:1px solid var(--border); border-radius:9px; padding:9px; background:color-mix(in srgb, var(--panel) 90%, var(--text) 5%); }
    .ghBody.empty { color:var(--muted); font-style:italic; white-space:pre-wrap; }
    .ghComments { display:flex; flex-direction:column; gap:6px; min-width:0; }
    .ghComments h3 { margin:4px 0 0; font-size:13px; }
    .ghCommentHeader { color:var(--muted); font-size:11px; margin-bottom:4px; }
    .ghCommentBody { min-width:0; }
    .ghMarkdown { color:var(--text); white-space:normal; }
    .ghMarkdown > :first-child { margin-top:0; }
    .ghMarkdown > :last-child { margin-bottom:0; }
    .ghMarkdown p, .ghMarkdown ul, .ghMarkdown ol, .ghMarkdown pre, .ghMarkdown blockquote, .ghMarkdown table { margin:0 0 8px; }
    .ghMarkdown h1, .ghMarkdown h2, .ghMarkdown h3, .ghMarkdown h4, .ghMarkdown h5, .ghMarkdown h6 { margin:10px 0 6px; line-height:1.2; }
    .ghMarkdown h1 { font-size:18px; }
    .ghMarkdown h2 { font-size:16px; }
    .ghMarkdown h3 { font-size:14px; }
    .ghMarkdown ul, .ghMarkdown ol { padding-left:20px; }
    .ghMarkdown li + li { margin-top:2px; }
    .ghMarkdown blockquote { padding-left:10px; border-left:3px solid var(--border); color:var(--muted); }
    .ghMarkdown pre { max-width:100%; overflow:auto; white-space:pre; padding:8px; border-radius:8px; background:color-mix(in srgb, var(--panel) 84%, black); }
    .ghMarkdown code { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:.92em; overflow-wrap:anywhere; }
    .ghMarkdown :not(pre) > code { padding:1px 4px; border-radius:4px; background:color-mix(in srgb, var(--panel) 82%, var(--text) 8%); }
    .ghMarkdown pre code { padding:0; background:transparent; white-space:pre; overflow-wrap:normal; }
    .ghMarkdown table { display:block; max-width:100%; overflow:auto; border-collapse:collapse; }
    .ghMarkdown th, .ghMarkdown td { border:1px solid var(--border); padding:4px 6px; }
    .ghMarkdown img { max-width:100%; height:auto; }
    .ghMarkdown a { color:var(--accent); }
    .ghMarkdownFallback { white-space:pre-wrap; overflow-wrap:anywhere; }
    @media (max-width:760px) {
      .ghPanel { --ghPanePad:10px; }
      .ghDetailActions { flex-wrap:wrap; }
    }
  </style>`;
function githubRelativeTime(value: string): string {
  const then = Date.parse(value); if (!Number.isFinite(then)) return "";
  const seconds = Math.max(1, Math.floor((Date.now() - then) / 1000));
  for (const [unit, suffix] of [[365 * 24 * 60 * 60, "y"], [30 * 24 * 60 * 60, "mo"], [7 * 24 * 60 * 60, "w"], [24 * 60 * 60, "d"], [60 * 60, "h"], [60, "m"]] as const) {
    if (seconds >= unit) return `${Math.floor(seconds / unit)}${suffix} ago`;
  }
  return `${seconds}s ago`;
}
function recommendedGithubHtml(tab: "issues" | "prs"): string {
  const payload = (value: Record<string, unknown>) => escapeAddonHtml(JSON.stringify(value));
  const updated = githubRelativeTime("2099-01-01T00:00:00Z");
  const issue = (number: number, title: string, author: string, label: string, assignee?: string) => {
    const action = payload({ kind: "issue", number, tab: "issues" });
    const sub = `${assignee ? `<span>assigned @${escapeAddonHtml(assignee)}</span>` : ""}<span class="ghPill ghLabel">${escapeAddonHtml(label)}</span>`;
    return `<tr class="ghRow" role="button" tabindex="0" data-web-git-tab-action="open" data-web-git-tab-payload="${action}">
    <td class="ghNumberCell"><button type="button" class="ghNumberButton" title="Add issue #${number} to composer context" aria-label="Add issue #${number} to composer context" data-web-git-tab-action="attach-context" data-web-git-tab-payload="${action}">#${number}</button></td>
    <td class="ghTitleCell"><span class="ghRowTitle">${escapeAddonHtml(title)}</span><div class="ghRowSub">${sub}</div></td>
    <td class="ghWhoCell">@${escapeAddonHtml(author)}</td>
    <td class="ghUpdatedCell">${escapeAddonHtml(updated)}</td>
  </tr>`;
  };
  const prPayload = payload({ kind: "pr", number: 192, tab: "prs" });
  const pr = `<tr class="ghRow" role="button" tabindex="0" data-web-git-tab-action="open" data-web-git-tab-payload="${prPayload}">
    <td class="ghNumberCell"><button type="button" class="ghNumberButton" title="Add pull request #192 to composer context" aria-label="Add pull request #192 to composer context" data-web-git-tab-action="attach-context" data-web-git-tab-payload="${prPayload}">#192</button></td>
    <td class="ghTitleCell"><span class="ghRowTitle">Improve compact composer controls</span><div class="ghRowSub"><span>composer-controls → main</span><span class="ghPill review">review required</span></div></td>
    <td class="ghWhoCell">@alex</td>
    <td class="ghUpdatedCell">${escapeAddonHtml(updated)}</td>
  </tr>`;
  const tabButton = (key: "prs" | "issues", label: string, count: number) => `<button type="button" class="ghTab${key === tab ? " active" : ""}" data-web-git-tab-action="tab" data-web-git-tab-payload="${payload({ tab: key })}">${escapeAddonHtml(label)} <span class="ghCount">${count}</span></button>`;
  const body = `<div class="ghToolbar">
      <span>${tab === "prs" ? "Open pull requests" : "Open issues"}</span>
      <button type="button" class="ghRefresh" data-web-git-tab-action="tab" data-web-git-tab-payload="${payload({ tab })}">Refresh</button>
    </div>
    
    <div class="ghTableWrap"><table class="ghTable"><thead><tr>
    <th class="ghColNumber" scope="col">#</th>
    <th scope="col">${tab === "prs" ? "Pull request" : "Issue"}</th>
    <th class="ghColWho" scope="col">Author</th>
    <th class="ghColUpdated" scope="col">Updated</th>
  </tr></thead><tbody>${tab === "prs" ? pr : issue(184, "Clarify keyboard shortcuts in onboarding", "sam", "documentation", "lee") + issue(179, "Keep attachment drafts after reconnecting", "morgan", "reliability")}</tbody></table></div>`;
  return `${githubStyles}<div class="ghPanel">
    <div class="ghTop">
      <div class="ghRepo">
        <div class="ghRepoName">example/studio</div>
        <div class="ghRepoMeta">remote origin · fetched with gh</div>
      </div>
      <a class="ghOpenLink" href="https://github.com/example/studio" target="_blank" rel="noreferrer">Open GitHub ↗</a>
    </div>
    <div class="ghTabs" role="tablist" aria-label="GitHub views">
      ${tabButton("prs", "Pull requests", 1)}
      ${tabButton("issues", "Issues", 2)}
    </div>
    ${body}
  </div>`;
}
function markdownText(value: string): string {
  return value.replace(/([\\`*_[\]{}()<>#+.!|~-])/g, "\\$1");
}
/** Five fixture UI components via the genuine public bridge; called by the existing session_start hook. */
export function registerRecommendedAddonCore(ui: unknown, sessionId: string): void {
  defaultsId(sessionId);
  if (!ui || typeof ui !== "object" || !("web" in ui) || !ui.web || typeof ui.web !== "object" || !("contribute" in ui.web) || typeof ui.web.contribute !== "function") throw new Error("Public recommended add-ons bridge unavailable");
  const web = ui.web as unknown as Pick<PiWebUi, "contribute">;
  web.contribute("website-recap-preview", { slot: "header-action", kind: "rendered", icon: "scroll-text", title: "Session recap preview", label: "Recap",
    render: () => ({ markdown: "**Launch direction:** faster handoffs, grounded in customer evidence.\n\n**Now:** final accessibility review before sharing." }) });
  web.contribute("artifact-reference", { slot: "artifact-action", kind: "rendered", title: "Copy an artifact reference", label: "Reference", render: event => {
    const context = event?.context;
    const path = `/api/session-artifacts/${encodeURIComponent(sessionId)}/preview.html`;
    if (!context || context.name !== "preview.html" || context.kind !== "html" || context.path !== path) throw new Error("Actual selected artifact reference provenance refused");
    const destination = encodeURI(path).replace(/#/g, "%23").replace(/\?/g, "%3F").replace(/\(/g, "%28").replace(/\)/g, "%29");
    const link = `[${markdownText(context.name)}](${destination})`;
    return { markdown: `**Artifact:** ${markdownText(context.name)} (${markdownText(context.kind)})\n\n**API path:** ${markdownText(path)}\n\n**Markdown link:**\n\n    ${link}` };
  } });
  web.contribute("global-notepad", { slot: "panel", kind: "rendered", title: "Global notepad", label: "Notepad", icon: "notebook-pen", render: () => ({ title: "Global notepad", html: recommendedNotepadHtml() }) });
  web.contribute("global-notepad-launcher", { slot: "fab", kind: "static", title: "Global notepad", label: "Notepad", icon: "notebook-pen", opens: "global-notepad" });
  web.contribute("github", { slot: "git-tab", kind: "rendered", title: "GitHub issues and pull requests for example/studio", label: "GitHub", render: event => {
    let tab: "issues" | "prs" = "issues";
    if (event?.action) {
      if (event.action !== "tab" || !event.payload || typeof event.payload !== "object" || !("tab" in event.payload) || (event.payload.tab !== "issues" && event.payload.tab !== "prs")) throw new Error("Only finite GitHub fixture views are supported");
      tab = event.payload.tab;
    }
    return { title: "GitHub", html: recommendedGithubHtml(tab) };
  } });
  const details = "origin/main: 2 ahead, 0 behind. Last fetched local ref; counts may be stale. Automatic fetch disabled; no network fetching. Never pulls or changes working files.";
  web.contribute("local-git-footer", { slot: "footer", kind: "static", view: { kind: "html", html: `<div style="display:flex;justify-content:space-between;gap:16px;align-items:center;font:12px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;color:#93a4b8"><span>🌿 <strong style="color:#e7edf5">main</strong> <span title="${details}" aria-label="${details}">↑2</span></span><span title="dirty (~1 ?1)" aria-label="dirty (~1 ?1)" style="color:#facc15">● (~1 ?1)</span></div>` } });
}
