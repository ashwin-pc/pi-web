import { createSessionRefChip, createSessionRefPresentation } from "../app/sessionRefs.js";
import { customMessageReportData, type CustomMessageReportInput, type CustomMessageReportData } from "../../server/shared/customMessageReports.js";
export { customMessageReportData, type CustomMessageReportInput, type CustomMessageReportData, type CustomMessageReportTone } from "../../server/shared/customMessageReports.js";
import type { MarkdownRenderer } from "../markdown/render.js";

let reportId = 0;

export type RenderCustomMessageReportOptions = {
  markdown: Pick<MarkdownRenderer, "renderAssistantMarkdown">;
  /** Stateless preclassified data; main passes its trusted full report, preview a bounded report. */
  data?: CustomMessageReportData;
  readonly?: boolean;
  openSession?: (sessionId: string) => void;
  getSessionName?: (sessionId: string) => string | undefined;
  entryId?: string;
  expanded?: boolean;
  onExpandedChange?: (entryId: string | undefined, expanded: boolean) => void;
};

/** Minimal-mode compact rendering for every displayable custom message. */
export function renderCustomMessageReport(
  message: CustomMessageReportInput,
  options: RenderCustomMessageReportOptions,
): HTMLDivElement | undefined {
  const data = options.data ?? customMessageReportData(message);
  if (!data) return undefined;
  const expanded = Boolean(options.expanded);
  const brief = data.layout === "brief";
  const source = brief ? data.refs[0] : data.badge && data.refs.length === 1 ? data.refs[0] : undefined;
  const card = document.createElement("div");
  const typeClass = data.customType.replace(/[^a-zA-Z0-9_-]+/g, "-");
  const error = data.error || message.isError;
  card.className = `message custom customCard customMessageReport customMessageReport--${data.tone}${expanded ? "" : " collapsed"}${typeClass ? ` custom--${typeClass}` : ""}${error ? " error" : ""}`;
  if (brief) card.classList.add("customMessageReport--brief");
  else if (data.badge) card.classList.add("customMessageReport--badged");
  card.dataset.sessionRefs = data.refs.map(ref => ref.sessionId).join(",");
  if (options.entryId) card.dataset.notificationKey = options.entryId;

  const header = document.createElement("div");
  header.className = "customMessageReportHeader";
  const bodyId = `custom-message-report-${++reportId}`;
  const toggle = document.createElement(options.readonly ? "div" : "button");
  if (toggle instanceof HTMLButtonElement) toggle.type = "button";
  toggle.className = "customMessageReportToggle";
  if (!options.readonly) {
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.setAttribute("aria-controls", bodyId);
    toggle.setAttribute("aria-label", `${expanded ? "Hide" : "Show"} full ${data.label} report`);
  }
  const label = document.createElement("strong");
  label.className = "customMessageReportLabel";
  label.textContent = brief ? data.label : data.badge || data.label;
  label.title = data.label;
  const preview = document.createElement("span");
  preview.className = "customMessageReportPreview";
  preview.textContent = data.preview || "No report summary";
  toggle.append(label, preview);
  if (!options.readonly) toggle.addEventListener("click", () => {
    const nowExpanded = !card.classList.toggle("collapsed");
    toggle.setAttribute("aria-expanded", String(nowExpanded));
    toggle.setAttribute("aria-label", `${nowExpanded ? "Hide" : "Show"} full ${data.label} report`);
    options.onExpandedChange?.(options.entryId, nowExpanded);
  });
  if (brief || data.badge) {
    toggle.replaceChildren();
    header.append(brief ? label : toggle);
    if (!options.readonly) preview.addEventListener("click", () => toggle.click());
  }
  if (source) {
    const link = options.readonly ? createSessionRefPresentation(source) : createSessionRefChip(source, { openSession: options.openSession });
    link.className = "customMessageReportSender";
    link.textContent = source.name || options.getSessionName?.(source.sessionId)?.slice(0, 60) || source.sessionId.slice(-8);
    header.append(link);
  }
  if (brief) header.append(toggle);
  else if (data.badge) header.append(label, preview);
  else header.append(toggle);
  card.append(header);
  if (brief) card.append(preview);

  const body = document.createElement("div");
  body.id = bodyId;
  body.className = "body customMessageReportBody";
  if (data.text) options.markdown.renderAssistantMarkdown(body, data.text);
  if (brief && data.technical) {
    const technical = document.createElement("details");
    technical.className = "customMessageReportTechnical";
    const summary = document.createElement("summary");
    summary.textContent = "Technical details";
    const text = document.createElement("pre");
    text.textContent = data.technical;
    technical.append(summary, text);
    body.append(technical);
  }
  if (data.refs.length) {
    const links = document.createElement("nav");
    links.className = "customMessageReportLinks";
    links.setAttribute("aria-label", "Referenced sessions");
    data.refs.forEach(ref => {
      const link = options.readonly ? createSessionRefPresentation(ref) : createSessionRefChip(ref, { openSession: options.openSession });
      link.className = `customMessageReportSessionLink${ref.status === "error" ? " status-error" : ref.status === "aborted" ? " status-aborted" : ""}`;
      if (!options.readonly) link.textContent = data.refs.length === 1 ? "Open session ↗" : `Open ${ref.name || ref.sessionId.slice(-8)} ↗`;
      links.append(link);
    });
    body.prepend(links);
  }
  card.append(body);
  return card;
}
