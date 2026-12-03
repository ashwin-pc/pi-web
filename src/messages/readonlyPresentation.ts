import type { PublicPresentation } from "../../server/shared/publicPresentation.js";
import { renderCustomMessageReport } from "./customMessageReports.js";
import { createActivityHeader, createMessagePresentation, createRuntimePresentation } from "./presentation.js";
import { renderStandaloneMarkdown } from "../markdown/render.js";
/** Passive capability adapter over the same report/prose/runtime factories as main. */
export function renderReadonlyPresentation(plan: PublicPresentation, text: string, ownerSessionId: string, entryId?: string): HTMLElement {
  const markdown = (body: HTMLElement, value: string) => renderStandaloneMarkdown(body, value, { mode: "passive", sessionId: ownerSessionId });
  if (plan.kind === "custom") {
    return renderCustomMessageReport({ isError: plan.error }, { data: plan.report, readonly: true, entryId, markdown: { renderAssistantMarkdown: markdown } })!;
  }
  if (plan.kind === "runtime-error") {
    const card = createRuntimePresentation(plan.status);
    const { header } = createActivityHeader(plan.title, plan.subtitle, { readonly: true }); card.append(header);
    if (plan.technicalDetails) { const body = document.createElement("pre"); body.className = "toolCardBody"; body.textContent = plan.technicalDetails; card.append(body); }
    return card;
  }
  const { element, body } = createMessagePresentation(plan.role, plan.extraClass, entryId); body.textContent = text; return element;
}
