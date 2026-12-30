import { createActivityHeader, createToolErrorSummary, createToolPresentation, createRuntimePresentation } from "../messages/presentation.js";
import hljs from "highlight.js/lib/common";
import { renderEditDiff } from "../components/editDiff.js";
import { textFromRawContent } from "../messages/content.js";
import { createSessionRefChip, sessionRefsFromDetails } from "../app/sessionRefs.js";
import { playToolCardEntry, playToolCardStateTransition } from "../messages/entryAnimation.js";
import type { ApiHeaders } from "../app/api.js";
import { isCompactDensity } from "../app/appearance.js";
import { activityCardVisibilityRestoredEvent, setActivityCardMetadata } from "../messages/activitySummary.js";
import { toolErrorPresentation as errorRowPresentation } from "../../server/shared/errorPresentation.js";
export { toolErrorPresentation as errorRowPresentation } from "../../server/shared/errorPresentation.js";
import { scopeArtifactUrl } from "../artifacts/url.js";
import { fetchSameOriginAttachmentImage } from "../messages/attachmentImageFetch.js";
import { nestedCallsOf, scriptFailureCause, scriptWallTimeSeconds, type NestedCall } from "./scriptFormat.js";
import { renderCalls, renderOutput, renderScript, scriptSubtitle, scriptToolName } from "./scriptCard.js";
import { describeToolCall, refreshToolActions } from "./toolActions.js";

export type RuntimeErrorPresentation = { title: string; subtitle?: string; technicalDetails?: string };

export type ToolCards = {
  addToolCard: (toolName: string, args: Record<string, unknown>, startedAt?: string | number | Date) => HTMLDivElement;
  updateToolCard: (card: HTMLDivElement, toolName: string, isError: boolean, result?: unknown) => void;
  addToolHistoryCard: (toolName: string, isError: boolean, result: unknown, args?: Record<string, unknown>) => void;
  addRuntimeErrorCard: (presentation: RuntimeErrorPresentation) => HTMLDivElement;
  startTool: (toolCallId: string | undefined, toolName: string, args: Record<string, unknown>, startedAt?: string | number | Date) => void;
  updateToolProgress: (toolCallId: string | undefined, toolName: string, partialResult?: unknown, args?: Record<string, unknown>, startedAt?: string | number | Date) => void;
  endTool: (toolCallId: string | undefined, toolName: string, isError: boolean, result?: unknown) => void;
  checkpoint: () => { restore: () => void };
  clearActiveToolCards: () => void;
};

function toolSubtitle(args: Record<string, unknown>): string {
  if (!args) return "";
  const order = ["path", "command", "pattern", "query", "url"];
  for (const key of order) {
    if (typeof args[key] === "string") return args[key] as string;
  }
  if (Array.isArray(args.files) && args.files.length === 1 && typeof args.files[0]?.path === 'string') return args.files[0].path;
  // CLI-backed tools expose argv rather than a shell command. Preserve token
  // boundaries without implying that this display string can be executed.
  if (Array.isArray(args.args) && args.args.length > 0 && args.args.every((arg) => typeof arg === "string")) {
    return args.args.map((arg: string) => !arg || /\s|["'\\]/.test(arg) ? JSON.stringify(arg) : arg).join(" ");
  }
  for (const val of Object.values(args)) {
    if (typeof val === "string") return val;
  }
  return "";
}

function updateCompactToggle(toggle: HTMLButtonElement, collapsed: boolean) {
  toggle.textContent = "";
  toggle.setAttribute("aria-label", collapsed ? "Show tool details" : "Hide tool details");
  toggle.title = collapsed ? "Show tool details" : "Hide tool details";
  toggle.setAttribute("aria-expanded", String(!collapsed));
}

const pendingCardDetails = new WeakMap<HTMLDivElement, Array<() => void>>();
let densityObserver: MutationObserver | undefined;

function detailsAreHidden(card: HTMLDivElement) {
  return card.classList.contains("toolCard--compactCollapsed") &&
    (isCompactDensity() || (card.classList.contains("toolCard--error") && !card.classList.contains("runtimeErrorCard")));
}

function initializeCardDetails(card: HTMLDivElement) {
  const pending = pendingCardDetails.get(card);
  pendingCardDetails.delete(card);
  pending?.forEach((render) => render());
}

function renderWhenVisible(card: HTMLDivElement, render: () => void) {
  if (!detailsAreHidden(card)) {
    initializeCardDetails(card);
    render();
    return;
  }
  const pending = pendingCardDetails.get(card) || [];
  pending.push(render);
  pendingCardDetails.set(card, pending);
}

function setCompactCollapsed(card: HTMLDivElement, collapsed: boolean) {
  card.classList.toggle("toolCard--compactCollapsed", collapsed);
  if (!detailsAreHidden(card)) initializeCardDetails(card);
  const toggle = card.querySelector<HTMLButtonElement>(".toolCardExpandToggle");
  if (toggle) updateCompactToggle(toggle, collapsed);
}

function formatArgValue(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

const maxHighlightLength = 2000;

function setHighlightedText(code: HTMLElement, text: string, language?: string) {
  code.className = "hljs";
  if (language && text.length <= maxHighlightLength && hljs.getLanguage(language)) {
    code.innerHTML = hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } else code.textContent = text;
}

function argumentLanguage(key: string, value: unknown, args: Record<string, unknown>) {
  if (typeof value !== "string") return "json";
  if (key === "command") return "bash";
  if (key !== "content" || typeof args.path !== "string") return undefined;
  const extension = args.path.split(".").pop()?.toLowerCase();
  const languages: Record<string, string> = { ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", json: "json", py: "python", sh: "bash", css: "css", html: "xml", xml: "xml", md: "markdown", rs: "rust", sql: "sql", yml: "yaml", yaml: "yaml" };
  return extension ? languages[extension] : undefined;
}

function appendHighlightedCode(parent: HTMLElement, text: string, language?: string) {
  const pre = document.createElement("pre");
  pre.className = "toolCardArgCode";
  const code = document.createElement("code");
  setHighlightedText(code, text, language);
  pre.append(code);
  parent.append(pre);
}

function addToolArgsDetails(card: HTMLDivElement, args?: Record<string, unknown>) {
  if (!args || Object.keys(args).length === 0) return;

  const details = document.createElement("details");
  details.className = "toolCardDetails";
  details.open = true;

  const summary = document.createElement("summary");
  summary.className = "toolCardSummary";
  summary.textContent = "Arguments";

  const argsEl = document.createElement("div");
  argsEl.className = "toolCardArgs";

  for (const [key, value] of Object.entries(args)) {
    const row = document.createElement("div");
    row.className = "toolCardArgRow";

    const keyEl = document.createElement("div");
    keyEl.className = "toolCardArgKey";
    keyEl.textContent = key;

    const valueEl = document.createElement("div");
    valueEl.className = "toolCardArgValue";
    const text = formatArgValue(value);
    if (text.includes("\n")) appendHighlightedCode(valueEl, text, argumentLanguage(key, value, args));
    else valueEl.textContent = text;

    row.append(keyEl, valueEl);
    argsEl.append(row);
  }

  details.append(summary, argsEl);
  card.append(details);
  refreshToolActions(card);
}

/**
 * Render links to sessions that a tool result explicitly references via
 * structured `details`. Generic: no tool name is special-cased and no result
 * text is parsed. Safe to call repeatedly for the same card.
 */
function addToolSessionChips(card: HTMLDivElement, result: unknown, openSession?: (sessionId: string) => void) {
  const record = result && typeof result === "object" ? result as Record<string, unknown> : {};
  const details = record.details ?? (record.raw as Record<string, unknown> | undefined)?.details;
  const refs = sessionRefsFromDetails(details);
  setActivityCardMetadata(card, { refs });
  const header = card.querySelector<HTMLElement>(".toolCardHeader");
  if (!header) return;
  // Reconcile rather than append: the live path updates a card that may already
  // carry chips from an earlier partial result.
  for (const existing of header.querySelectorAll(".customCardSessionChip")) existing.remove();
  if (!refs.length) return;
  const toggle = header.querySelector(".toolCardExpandToggle");
  for (const ref of refs) {
    header.insertBefore(createSessionRefChip(ref, { openSession }), toggle || null);
  }
}

function addCardHeader(card: HTMLDivElement, title: string, subtitleText = "") {
  card.addEventListener(activityCardVisibilityRestoredEvent, () => {
    if (!detailsAreHidden(card)) initializeCardDetails(card);
  });
  densityObserver ??= new MutationObserver(() => {
    document.querySelectorAll<HTMLDivElement>(".toolCard").forEach((existing) => {
      if (pendingCardDetails.has(existing) && !detailsAreHidden(existing)) initializeCardDetails(existing);
    });
  });
  densityObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-density"] });
  const { header, label, toggle } = createActivityHeader(title, subtitleText);
  if (subtitleText) {
    label.addEventListener("click", (event) => {
      if (isCompactDensity()) return;
      event.stopPropagation();
      label.classList.toggle("expanded");
    });
  }

  const expandToggle = toggle!;
  updateCompactToggle(expandToggle, true);
  expandToggle.addEventListener("click", (event) => {
    event.stopPropagation();
    setCompactCollapsed(card, !card.classList.contains("toolCard--compactCollapsed"));
  });

  header.addEventListener("click", (event) => {
    const target = event.target instanceof HTMLElement ? event.target : undefined;
    if ((!isCompactDensity() && !card.classList.contains("toolCard--error")) || target?.closest("button, a, input, summary")) return;
    // Expanded friendly errors are readable/selectable prose, not a disclosure
    // target. Keep collapsed row clicks and the explicit toggle unchanged.
    if (!card.classList.contains("toolCard--compactCollapsed") && target?.closest(".toolCardErrorSummary")) return;
    setCompactCollapsed(card, !card.classList.contains("toolCard--compactCollapsed"));
  });

  card.append(header);
}

function addToolHeader(card: HTMLDivElement, toolName: string, args?: Record<string, unknown>) {
  if (toolName === scriptToolName && typeof args?.code === "string") {
    // The title line summarizes the run; the script itself is shown as code below it.
    const code = args.code;
    addCardHeader(card, toolName, scriptSubtitle([], true));
    renderWhenVisible(card, () => renderScript(card, code));
    return;
  }
  const subtitle = args ? toolSubtitle(args) : '';
  // Some tools include the target in their title. Keep the title intact.
  addCardHeader(card, toolName, toolName === subtitle || toolName.endsWith(` ${subtitle}`) ? '' : subtitle);
  renderWhenVisible(card, () => addToolArgsDetails(card, args));
}

const latestCalls = new WeakMap<HTMLDivElement, { calls: NestedCall[]; running: boolean }>();
const callsRenderQueued = new WeakSet<HTMLDivElement>();

/**
 * Show the calls a tool made to other tools. Live updates arrive many times a
 * second; a card whose details are hidden keeps only the latest list and draws
 * it once, when it is opened.
 */
function showNestedCalls(card: HTMLDivElement, calls: NestedCall[], running: boolean) {
  latestCalls.set(card, { calls, running });
  if (card.dataset.toolName === scriptToolName) setCardPresentation(card, scriptToolName, scriptSubtitle(calls, running));
  if (callsRenderQueued.has(card)) return;
  callsRenderQueued.add(card);
  renderWhenVisible(card, () => {
    callsRenderQueued.delete(card);
    const latest = latestCalls.get(card);
    if (latest) renderCalls(card, latest.calls, latest.running);
  });
}

/** A finished script: its calls, what it printed, and how it went, in the title line. */
function showScriptResult(card: HTMLDivElement, result: unknown, isError: boolean) {
  const calls = nestedCallsOf(result) ?? latestCalls.get(card)?.calls ?? [];
  latestCalls.set(card, { calls, running: false });
  // Read the run time now: the title line must be right even while the details stay closed.
  const summary = scriptSubtitle(calls, false, scriptWallTimeSeconds(result));
  // A failed card stays folded to this line, so the line leads with what failed and why.
  setCardPresentation(card, scriptToolName, isError ? `${scriptFailureCause(calls, result) || "script failed"} · ${summary}` : summary);
  renderWhenVisible(card, () => {
    callsRenderQueued.delete(card);
    renderCalls(card, calls, false);
    renderOutput(card, result);
  });
}

function addBashHeader(card: HTMLDivElement, result: unknown, args?: Record<string, unknown>) {
  const value = result && typeof result === "object" ? result as Record<string, unknown> : {};
  const command = typeof args?.command === "string" ? args.command : typeof value.command === "string" ? value.command : "";
  const context = value.excludeFromContext ? "not in agent context" : "in agent context";
  addCardHeader(card, "bash", command ? `${command} · ${context}` : context);
  renderWhenVisible(card, () => addToolArgsDetails(card, args));
}

function highlightToolResult(pre: HTMLPreElement, text: string) {
  const code = document.createElement("code");
  code.classList.add("hljs");
  // Tool output is logs/plain text, not source with a known language.
  setHighlightedText(code, text);
  pre.append(code);
}

function shouldCollapseToolResult(text: string) {
  return text.length > 600 || text.split("\n").length > 10;
}

function setCardPresentation(card: HTMLDivElement, titleText: string, subtitleText: string) {
  const label = card.querySelector<HTMLElement>(".toolCardLabel");
  if (!label) return;
  let subtitle = label.querySelector<HTMLElement>(".toolCardSubtitle");
  if (!subtitle) {
    subtitle = document.createElement("span");
    subtitle.className = "toolCardSubtitle";
    label.append(subtitle);
  }
  const name = label.querySelector<HTMLElement>(".toolCardName");
  if (name) name.textContent = titleText;
  subtitle.textContent = subtitleText;
  subtitle.hidden = !subtitleText;
}

function addErrorResult(card: HTMLDivElement, result: unknown) {
  const presentation = errorRowPresentation(result);
  // A failure describes the result, not the tool. Keep both in the existing
  // single header row, with full error text available to assistive technology.
  const summary = createToolErrorSummary(presentation.title, presentation.subtitle);
  const header = card.querySelector(".toolCardHeader");
  header?.insertBefore(summary, header.querySelector(".toolCardExpandToggle"));
  renderWhenVisible(card, () => addToolResultBody(card, presentation.technicalDetails));
}

function addToolResultBody(card: HTMLDivElement, result: string) {
  const truncated = result.length > 2000 ? result.slice(0, 2000) + "\n…" : result;
  const collapsible = shouldCollapseToolResult(truncated);
  const body = document.createElement("pre");
  body.className = `toolCardBody${collapsible ? " collapsed" : ""}`;
  highlightToolResult(body, truncated);
  card.append(body);
  if (collapsible) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "toolCardCollapseToggle";
    const setCollapsed = (collapsed: boolean) => {
      body.classList.toggle("collapsed", collapsed);
      toggle.textContent = "";
      toggle.setAttribute("aria-label", collapsed ? "Show more" : "Show less");
      toggle.title = collapsed ? "Show more" : "Show less";
      toggle.setAttribute("aria-expanded", String(!collapsed));
    };
    setCollapsed(true);
    body.addEventListener("click", () => setCollapsed(!body.classList.contains("collapsed")));
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      setCollapsed(!body.classList.contains("collapsed"));
    });
    card.append(toggle);
  }
}

function parseJsonLikeResult(result: unknown): unknown {
  if (typeof result !== "string") return result;
  const trimmed = result.trim();
  if (!((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]")))) return result;
  try {
    return JSON.parse(trimmed);
  } catch {
    return result;
  }
}

export function textFromToolResult(result: unknown): string {
  result = parseJsonLikeResult(result);
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return result == null ? "" : String(result);
  const value = result as Record<string, unknown>;
  if (typeof value.output === "string") {
    const sections: string[] = [];
    const output = value.output.replace(/\s+$/, "");
    sections.push(output || "(no output)");
    if (value.cancelled) sections.push("Command cancelled.");
    else if (typeof value.exitCode === "number" && value.exitCode !== 0) sections.push(`Command exited with code ${value.exitCode}`);
    if (value.truncated) sections.push(typeof value.fullOutputPath === "string" ? `Output truncated. Full output: ${value.fullOutputPath}` : "Output truncated.");
    return sections.join("\n\n");
  }
  if (typeof value.text === "string") return value.text;
  const raw = value.raw && typeof value.raw === "object" ? value.raw as Record<string, unknown> : undefined;
  return textFromRawContent(value.content) || textFromRawContent(raw?.content) || textFromRawContent(value.raw) || JSON.stringify(result, null, 2);
}

type ToolImage = { src: string; alt: string; needsAuth?: boolean };

function isExplicitAbsoluteUrl(url: string) {
  return /^[a-z][a-z0-9+.-]*:/i.test(url);
}

export function collectToolImages(result: unknown, sessionId = ""): ToolImage[] {
  result = parseJsonLikeResult(result);
  const images: ToolImage[] = [];
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const obj = value as Record<string, unknown>;
    if (obj.type === "image") {
      const source = obj.source && typeof obj.source === "object" ? obj.source as Record<string, unknown> : undefined;
      const mimeType = [obj.mimeType, obj.mediaType, obj.mime_type, source?.media_type].find((v): v is string => typeof v === "string") || "image/png";
      const alt = typeof obj.name === "string" ? obj.name : "tool result image";
      const data = typeof obj.data === "string" ? obj.data : typeof source?.data === "string" ? source.data : undefined;
      const url = typeof obj.imageUrl === "string" ? obj.imageUrl : typeof obj.url === "string" ? obj.url : typeof source?.url === "string" ? source.url : undefined;
      if (data) images.push({ src: `data:${mimeType};base64,${data}`, alt });
      else if (url) {
        const src = scopeArtifactUrl(url, sessionId);
        images.push({ src, alt, needsAuth: !isExplicitAbsoluteUrl(src) });
      }
      else if (typeof obj.path === "string") {
        const marker = "/.pi/web/artifacts/";
        const normalized = obj.path.replaceAll("\\", "/");
        const artifactPath = normalized.includes(marker) ? normalized.slice(normalized.indexOf(marker) + marker.length) : normalized.replace(/^\/+/, "");
        const src = scopeArtifactUrl(`/api/artifacts/${artifactPath.split("/").map(encodeURIComponent).join("/")}`, sessionId);
        images.push({ src, alt, needsAuth: true });
      }
    } else if (obj.type === "image_url" && obj.image_url && typeof obj.image_url === "object") {
      const imageUrl = obj.image_url as Record<string, unknown>;
      if (typeof imageUrl.url === "string") {
        const src = scopeArtifactUrl(imageUrl.url, sessionId);
        images.push({ src, alt: "tool result image", needsAuth: !isExplicitAbsoluteUrl(src) });
      }
    }
    visit(obj.content);
    visit(obj.raw);
    visit(obj.source);
  };
  visit(result);
  return images;
}

function addToolImagePreviews(card: HTMLDivElement, result: unknown, apiHeaders?: ApiHeaders, sessionId = "") {
  const images = collectToolImages(result, sessionId);
  if (images.length === 0) return;
  const wrap = document.createElement("div");
  wrap.className = "toolCardImage";
  for (const image of images) {
    const img = document.createElement("img");
    img.alt = image.alt;
    const request = apiHeaders ? fetchSameOriginAttachmentImage(image.src, apiHeaders) : undefined;
    if (request) {
      void request
        .then((res) => res.ok ? res.blob() : Promise.reject(new Error(res.statusText)))
        .then((blob) => {
          const objectUrl = URL.createObjectURL(blob);
          img.src = objectUrl;
          img.addEventListener("load", () => URL.revokeObjectURL(objectUrl), { once: true });
        })
        .catch(() => { img.alt = `${image.alt} (failed to load)`; });
    } else if (image.needsAuth && apiHeaders) img.alt = `${image.alt} (failed to load)`;
    else img.src = image.src;
    wrap.append(img);
  }
  card.append(wrap);
}

const toolQuietNoticeMs = 30_000;
const toolQuietWarnMs = 120_000;

function runningToolKey(toolCallId: string | undefined, toolName: string) {
  return toolCallId || toolName;
}

function formatToolDuration(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function parseToolTimestamp(value: string | number | Date | undefined) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function latestPartialText(text: string) {
  const maxPartialOutputLength = 4000;
  return text.length > maxPartialOutputLength ? `…\n${text.slice(-maxPartialOutputLength)}` : text;
}

function removePartialToolOutput(card: HTMLDivElement) {
  card.querySelector(".toolCardPartialLabel")?.remove();
  card.querySelector(".toolCardPartialBody")?.remove();
}

function finalizePartialToolOutput(card: HTMLDivElement) {
  card.querySelector(".toolCardPartialLabel")?.remove();
  card.querySelector(".toolCardPartialBody")?.classList.remove("toolCardPartialBody");
}

export function createToolCards(messagesEl: HTMLDivElement, scrollToBottom: () => void = () => {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}, apiHeaders?: ApiHeaders, openSession?: (sessionId: string) => void, onTranscriptChanged: () => void = () => {}, getSessionId: () => string = () => ""): ToolCards {
  const activeToolCards = new Map<string, HTMLDivElement>();
  const knownToolStartedAts = new Map<string, number>();
  const runningToolStates = new WeakMap<HTMLDivElement, { startedAt?: number; lastActivityAt: number; timer: number }>();

  function updateRunningToolProgress(card: HTMLDivElement) {
    const state = runningToolStates.get(card);
    const progress = card.querySelector<HTMLElement>(".toolCardProgress");
    if (!state || !progress) return;

    const now = Date.now();
    const quietFor = now - state.lastActivityAt;
    const quiet = quietFor >= toolQuietNoticeMs;
    const stale = quietFor >= toolQuietWarnMs;
    const hasPartialOutput = Boolean(card.querySelector<HTMLElement>(".toolCardPartialBody")?.textContent?.trim());
    const elapsedText = state.startedAt ? ` ${formatToolDuration(now - state.startedAt)}` : "";
    progress.textContent = `running${elapsedText}${quiet ? ` · ${hasPartialOutput ? "no output" : "no result"} ${formatToolDuration(quietFor)}` : ""}`;
    progress.title = state.startedAt
      ? `Still waiting for ${card.dataset.toolName || "tool"} to finish. Last tool update ${formatToolDuration(quietFor)} ago.`
      : `Still waiting for ${card.dataset.toolName || "tool"} to finish. Original start time unavailable.`;
    progress.classList.toggle("quiet", quiet);
    progress.classList.toggle("stale", stale);
    card.classList.toggle("toolCard--quiet", quiet);
    card.classList.toggle("toolCard--stale", stale);
  }

  function startRunningToolProgress(card: HTMLDivElement, startedAt?: number) {
    const header = card.querySelector<HTMLElement>(".toolCardHeader");
    if (!header) return;
    const progress = document.createElement("span");
    progress.className = "toolCardProgress";
    const toggle = header.querySelector(".toolCardExpandToggle");
    header.insertBefore(progress, toggle || null);

    const now = Date.now();
    const timer = window.setInterval(() => updateRunningToolProgress(card), 1000);
    runningToolStates.set(card, { startedAt, lastActivityAt: now, timer });
    updateRunningToolProgress(card);
  }

  function setRunningToolStartedAt(card: HTMLDivElement, startedAt?: number) {
    if (!startedAt) return;
    const state = runningToolStates.get(card);
    if (!state || state.startedAt) return;
    state.startedAt = startedAt;
    updateRunningToolProgress(card);
  }

  function stopRunningToolProgress(card: HTMLDivElement) {
    const state = runningToolStates.get(card);
    if (state) window.clearInterval(state.timer);
    runningToolStates.delete(card);
    card.querySelector(".toolCardProgress")?.remove();
    card.classList.remove("toolCard--quiet", "toolCard--stale");
  }

  function updatePartialToolOutput(card: HTMLDivElement, partialResult: unknown) {
    const resultStr = textFromToolResult(partialResult);
    if (!resultStr.trim()) return;

    let label = card.querySelector<HTMLElement>(".toolCardPartialLabel");
    if (!label) {
      label = document.createElement("div");
      label.className = "toolCardPartialLabel";
      label.textContent = "Partial output";
      card.append(label);
    }

    let body = card.querySelector<HTMLPreElement>(".toolCardPartialBody");
    if (!body) {
      body = document.createElement("pre");
      body.className = "toolCardBody toolCardPartialBody";
      card.append(body);
    }
    body.textContent = latestPartialText(resultStr);
    body.scrollTop = body.scrollHeight;
  }

  function noteToolActivity(card: HTMLDivElement, partialResult?: unknown) {
    const state = runningToolStates.get(card);
    if (state) state.lastActivityAt = Date.now();
    // A list of calls to other tools is drawn as a list, never as its raw JSON.
    const calls = partialResult === undefined ? undefined : nestedCallsOf(partialResult);
    if (calls) showNestedCalls(card, calls, true);
    else if (partialResult !== undefined) updatePartialToolOutput(card, partialResult);
    updateRunningToolProgress(card);
    scrollToBottom();
  }

  function addToolCard(toolName: string, args: Record<string, unknown>, startedAt?: string | number | Date): HTMLDivElement {
    const card = createToolPresentation("running");
    addToolHeader(card, toolName, args);
    if (toolName === "edit") renderWhenVisible(card, () => renderEditDiff(card, args));
    card.dataset.toolName = toolName;
    startRunningToolProgress(card, parseToolTimestamp(startedAt));
    messagesEl.append(card);
    onTranscriptChanged();
    scrollToBottom();
    playToolCardEntry(card);
    return card;
  }

  function updateToolCard(card: HTMLDivElement, toolName: string, isError: boolean, result?: unknown) {
    stopRunningToolProgress(card);
    card.classList.remove("toolCard--running");
    card.classList.add(isError ? "toolCard--error" : "toolCard--success");

    card.querySelector(".toolCardBadge")?.remove();

    const sessionId = getSessionId();
    if (toolName === scriptToolName) {
      removePartialToolOutput(card);
      showScriptResult(card, result, isError);
      renderWhenVisible(card, () => addToolImagePreviews(card, result, apiHeaders, sessionId));
      playToolCardStateTransition(card);
      addToolSessionChips(card, result, openSession);
      onTranscriptChanged();
      scrollToBottom();
      return;
    }
    if (isError) {
      removePartialToolOutput(card);
      addErrorResult(card, result);
    }
    const finalCalls = nestedCallsOf(result);
    if (finalCalls?.length) showNestedCalls(card, finalCalls, false);
    renderWhenVisible(card, () => {
      if (toolName === "edit" && !isError) renderEditDiff(card, {}, result);
      const resultStr = isError ? "" : textFromToolResult(result);
      if (resultStr && card.dataset.toolName !== "edit") {
        removePartialToolOutput(card);
        addToolResultBody(card, resultStr);
      } else if (!isError) finalizePartialToolOutput(card);
      addToolImagePreviews(card, result, apiHeaders, sessionId);
    });
    playToolCardStateTransition(card);
    addToolSessionChips(card, result, openSession);
    onTranscriptChanged();
    scrollToBottom();
  }

  function addToolHistoryCard(toolName: string, isError: boolean, result: unknown, args?: Record<string, unknown>) {
    const card = createToolPresentation(isError ? "error" : "success");
    if (toolName === "bash") addBashHeader(card, result, args);
    else addToolHeader(card, toolName, args);
    card.dataset.toolName = toolName;
    const sessionId = getSessionId();
    const isScript = toolName === scriptToolName && typeof args?.code === "string";
    if (isScript) showScriptResult(card, result, isError);
    else if (isError) addErrorResult(card, result);
    const savedCalls = isScript ? undefined : nestedCallsOf(result);
    const record = result && typeof result === 'object' ? result as Record<string, unknown> : {};
    renderWhenVisible(card, () => {
      if (!isError && !isScript) {
        if (record.toolDiff || (toolName === 'edit' && args)) renderEditDiff(card, args ?? {}, result);
        const diffOnly = (record.toolDiff as { format?: string } | undefined)?.format === 'edit'
          && Array.isArray(record.content) && record.content.length === 1;
        if (!(toolName === 'edit' || diffOnly) || !card.querySelector('.diffContainer')) {
          const resultStr = textFromToolResult(result);
          if (resultStr) addToolResultBody(card, resultStr);
        }
      }
      if (savedCalls?.length) renderCalls(card, savedCalls, false);
      addToolImagePreviews(card, result, apiHeaders, sessionId);
    });
    addToolSessionChips(card, result, openSession);
    const raw = record.raw && typeof record.raw === "object" ? record.raw as Record<string, unknown> : {};
    const id = record.toolCallId || raw.toolCallId || record.entryId;
    if (typeof id === "string") setActivityCardMetadata(card, { key: `tool:${id}` });
    // A shell command the user ran has no tool call, so it gets no actions.
    describeToolCall(card, { toolCallId: record.toolCallId || raw.toolCallId, toolName });
    messagesEl.append(card);
    onTranscriptChanged();
  }

  function addRuntimeErrorCard(presentation: RuntimeErrorPresentation) {
    const card = createRuntimePresentation();
    addCardHeader(card, presentation.title, presentation.subtitle);
    // Realtime mutates/expands these small error cards directly; their body must
    // exist immediately so retries update it rather than leaving a stale callback.
    if (presentation.technicalDetails) addToolResultBody(card, presentation.technicalDetails);
    messagesEl.append(card);
    onTranscriptChanged();
    return card;
  }

  function startedAtForCard(cardKey: string, startedAt?: string | number | Date) {
    const parsed = parseToolTimestamp(startedAt);
    if (parsed) knownToolStartedAts.set(cardKey, parsed);
    return knownToolStartedAts.get(cardKey);
  }

  function startTool(toolCallId: string | undefined, toolName: string, args: Record<string, unknown>, startedAt?: string | number | Date) {
    const cardKey = runningToolKey(toolCallId, toolName);
    const knownStartedAt = startedAtForCard(cardKey, startedAt);
    const existing = activeToolCards.get(cardKey);
    if (existing?.isConnected) {
      setRunningToolStartedAt(existing, knownStartedAt);
      return;
    }
    const card = addToolCard(toolName, args, knownStartedAt);
    if (toolCallId) setActivityCardMetadata(card, { key: `tool:${toolCallId}` });
    describeToolCall(card, { toolCallId, toolName });
    activeToolCards.set(cardKey, card);
  }

  function updateToolProgress(toolCallId: string | undefined, toolName: string, partialResult?: unknown, args: Record<string, unknown> = {}, startedAt?: string | number | Date) {
    const cardKey = runningToolKey(toolCallId, toolName);
    const knownStartedAt = startedAtForCard(cardKey, startedAt);
    let card = activeToolCards.get(cardKey);
    if (!card?.isConnected && Object.keys(args).length > 0) {
      card = addToolCard(toolName, args, knownStartedAt);
      if (toolCallId) setActivityCardMetadata(card, { key: `tool:${toolCallId}` });
      describeToolCall(card, { toolCallId, toolName });
      activeToolCards.set(cardKey, card);
    }
    if (!card?.isConnected) return;
    setRunningToolStartedAt(card, knownStartedAt);
    noteToolActivity(card, partialResult);
  }

  function endTool(toolCallId: string | undefined, toolName: string, isError: boolean, result?: unknown) {
    const cardKey = runningToolKey(toolCallId, toolName);
    const card = activeToolCards.get(cardKey);
    if (!card) return;
    updateToolCard(card, toolName, isError, result);
    activeToolCards.delete(cardKey);
    knownToolStartedAts.delete(cardKey);
  }

  function clearActiveToolCards() {
    for (const card of activeToolCards.values()) stopRunningToolProgress(card);
    activeToolCards.clear();
  }

  return {
    addToolCard,
    updateToolCard,
    addToolHistoryCard,
    addRuntimeErrorCard,
    startTool,
    updateToolProgress,
    endTool,
    checkpoint() {
      const saved = new Map(activeToolCards);
      const starts = new Map(knownToolStartedAts);
      return { restore() {
        clearActiveToolCards();
        saved.forEach((card, key) => {
          activeToolCards.set(key, card);
          startRunningToolProgress(card, starts.get(key));
        });
        knownToolStartedAts.clear();
        starts.forEach((value, key) => knownToolStartedAts.set(key, value));
      } };
    },
    clearActiveToolCards,
  };
}
