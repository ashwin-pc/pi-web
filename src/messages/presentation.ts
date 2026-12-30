import { cleanThinkingText, thinkingTextSegments } from "./content.js";

/** Presentation only. Ownership, streaming policy, actions, media and scrolling stay in controllers. */
export function createMessagePresentation(role: string, extraClass = "", entryId?: string) {
  const element = document.createElement("div");
  element.className = `message ${role} ${extraClass}`.trim();
  if (entryId) element.dataset.entryId = entryId;
  const body = document.createElement("div"); body.className = "body";
  element.append(body);
  return { element, body };
}

export function createActivityHeader(title: string, subtitleText = "", options: { readonly?: boolean; emptySubtitle?: boolean } = {}) {
  const header = document.createElement("div"); header.className = "toolCardHeader";
  const icon = document.createElement("span"); icon.className = "toolCardIcon"; icon.setAttribute("aria-hidden", "true");
  const label = document.createElement("span"); label.className = "toolCardLabel";
  const name = document.createElement("span"); name.className = "toolCardName"; name.textContent = title; label.append(name);
  const subtitle = document.createElement("span"); subtitle.className = "toolCardSubtitle"; subtitle.textContent = subtitleText;
  if (subtitleText || options.emptySubtitle) label.append(subtitle);
  header.append(icon, label);
  let toggle: HTMLButtonElement | undefined;
  if (!options.readonly) {
    toggle = document.createElement("button"); toggle.type = "button"; toggle.className = "toolCardExpandToggle"; header.append(toggle);
  }
  return { header, label, subtitle, toggle };
}

/** Error text shares the invocation's single row; truncation is visual only. */
export function createToolErrorSummary(title: string, subtitle = "") {
  const summary = document.createElement("span");
  summary.className = "toolCardErrorSummary";
  summary.textContent = [title, subtitle].filter(Boolean).join(" · ");
  summary.title = summary.textContent;
  return summary;
}

export function createToolPresentation(status: "running" | "success" | "error" | "unknown") {
  const element = document.createElement("div"); element.className = `toolCard toolCard--${status} toolCard--compactCollapsed`;
  return element;
}

export function createRuntimePresentation(status: "running" | "success" | "error" = "error") {
  const element = createToolPresentation(status); element.classList.add("runtimeErrorCard"); return element;
}

export function renderThinkingBody(body: HTMLElement, text: string) {
  body.replaceChildren();
  for (const segment of thinkingTextSegments(text)) {
    if (segment.type === "heading") {
      const heading = document.createElement("strong"); heading.className = "toolCardThinkingHeading"; heading.textContent = segment.text; body.append(heading);
    } else body.append(document.createTextNode(segment.text));
  }
}

/** Whether a finished thinking body is long enough to start clipped. Judged on the text as displayed. */
export function thinkingBodyCollapses(text: string) {
  const displayText = cleanThinkingText(text);
  return displayText.length > 1200 || displayText.split("\n").length > 16;
}

export function createThinkingPresentation(text: string, streaming: boolean, readonly = false) {
  const element = document.createElement("div"); element.className = `toolCard toolCard--thinking toolCard--compactCollapsed${streaming ? " toolCard--thinkingStreaming" : ""}`;
  element.classList.toggle("toolCard--thinkingEmpty", !text.trim());
  const { header, toggle } = createActivityHeader("thinking", "", { readonly, emptySubtitle: true });
  const body = document.createElement("pre");
  body.className = `toolCardBody${!readonly && !streaming && thinkingBodyCollapses(text) ? " collapsed" : ""}`;
  renderThinkingBody(body, text); element.append(header, body);
  return { element, header, body, toggle };
}
