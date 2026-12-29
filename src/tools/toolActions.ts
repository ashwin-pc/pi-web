import type { ApiHeaders } from "../app/api.js";
import { iconElement, isIconName, type IconName } from "../app/icons.js";
import type { MarkdownRenderer } from "../markdown/render.js";
import { attachAnnotations, detachAnnotations, parseToolAnnotations, type ToolAnnotations } from "./toolAnnotations.js";

/**
 * Extension actions on tool cards (the `tool-action` slot). An action is a
 * quiet button in the card's Arguments row; its answer is Markdown shown inside
 * the card, under the arguments it describes, and it may carry notes on quotes
 * from one argument (see toolAnnotations.ts).
 *
 * The transcript is redrawn from history whenever it changes, so an answer
 * belongs to the tool call, not to the card element that happened to show it.
 */

type ToolAction = { key: string; title: string; label?: string; icon?: IconName; tools?: string[] };
type ToolCall = { toolCallId: string; toolName: string };
type Answer = {
  actionKey: string;
  title: string;
  status: "loading" | "done" | "error";
  text: string;
  annotations?: ToolAnnotations;
  /** The note on show, kept so a redrawn or reopened answer is where the reader left it. */
  current: number;
  controller?: AbortController;
};
type Host = { headers: ApiHeaders; getSessionId: () => string; markdown: MarkdownRenderer };

/** A card shows at most this many actions; later registrations are left out. */
export const maxToolActionsPerCard = 4;
const maxAnswers = 100;
const swipeHideDistance = 96;
const systemEdge = 24;
const swipeLearnedKey = "pi-web.tool-action.swipe-learned";

/** The swipe is named in the answer's header on touch screens until it has been used once. */
function swipeHintWanted() {
  try {
    return matchMedia("(pointer: coarse)").matches && localStorage.getItem(swipeLearnedKey) !== "1";
  } catch { return false; }
}
function swipeLearned() {
  try { localStorage.setItem(swipeLearnedKey, "1"); } catch { /* storage is optional */ }
}

let host: Host | undefined;
let actions: ToolAction[] = [];
let published = "[]";
const calls = new WeakMap<HTMLElement, ToolCall>();
/** Every answer asked for, by tool call and action, so a hidden answer comes back without a request. */
const answers = new Map<string, Answer>();
/** The one answer a tool call shows, if any: tool call to action key. */
const openAnswers = new Map<string, string>();

export function parseToolActions(value: unknown): ToolAction[] {
  if (!Array.isArray(value)) return [];
  const parsed: ToolAction[] = [];
  for (const raw of value) {
    const entry = raw && typeof raw === "object" ? raw as Record<string, any> : {};
    if (entry.kind !== "rendered" || typeof entry.key !== "string" || !entry.key) continue;
    const label = typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : undefined;
    const title = typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : label || entry.key;
    const icon = typeof entry.icon === "string" && isIconName(entry.icon) ? entry.icon : undefined;
    const tools = Array.isArray(entry.match?.tools) ? entry.match.tools.filter((tool: unknown): tool is string => typeof tool === "string") : undefined;
    // A button needs something to show: its icon, else its label, else its title.
    parsed.push({ key: entry.key, title, label: label ?? (icon ? undefined : title), icon, tools });
  }
  return parsed;
}

export function toolActionsFor(list: readonly ToolAction[], toolName: string) {
  return list.filter((action) => !action.tools?.length || action.tools.includes(toolName)).slice(0, maxToolActionsPerCard);
}

/** Replace the published actions and redraw the buttons on every card already on screen. */
export function setToolActions(value: unknown, from: Host) {
  host = from;
  const next = parseToolActions(value);
  const signature = JSON.stringify(next);
  if (signature === published) return;
  published = signature;
  actions = next;
  document.querySelectorAll<HTMLElement>(".toolCard").forEach(refreshToolActions);
}

/** Tell the card which tool call it shows. Cards without a tool call id get no actions. */
export function describeToolCall(card: HTMLElement, call: { toolCallId?: unknown; toolName: string }) {
  if (typeof call.toolCallId !== "string" || !call.toolCallId) return;
  calls.set(card, { toolCallId: call.toolCallId, toolName: call.toolName });
  card.dataset.toolCallId = call.toolCallId;
  refreshToolActions(card);
}

const callId = (sessionId: string, toolCallId: string) => `${sessionId}\0${toolCallId}`;
const answerId = (call: string, actionKey: string) => `${call}\0${actionKey}`;

function actionButton(card: HTMLElement, call: ToolCall, action: ToolAction) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "toolCardAction";
  button.dataset.actionKey = action.key;
  button.title = action.title;
  button.setAttribute("aria-label", action.title);
  button.setAttribute("aria-pressed", "false");
  if (action.icon) button.append(iconElement(action.icon));
  if (action.label) {
    const label = document.createElement("span");
    label.textContent = action.label;
    button.append(label);
  }
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    toggle(card, call, action);
  });
  return button;
}

/** Draw, or redraw, the action buttons and any open answer for one card. Safe to call repeatedly. */
export function refreshToolActions(card: HTMLElement) {
  card.querySelectorAll(":scope > .toolCardHeader > .toolCardActions, :scope > .toolCardDetails > .toolCardActions").forEach((node) => node.remove());
  const call = calls.get(card);
  const matching = call ? toolActionsFor(actions, call.toolName) : [];
  const summary = matching.length ? card.querySelector<HTMLElement>(":scope > .toolCardDetails > .toolCardSummary") : null;
  // Where the Arguments row exists and is shown, it carries the buttons and the header's copy is hidden.
  card.classList.toggle("toolCard--argumentActions", Boolean(summary));
  if (!call || !matching.length) {
    card.querySelector(":scope > .toolCardActionResult")?.remove();
    card.classList.remove("toolCard--answerBesideArgs");
    return;
  }
  const group = () => {
    const container = document.createElement("span");
    container.className = "toolCardActions";
    container.setAttribute("role", "group");
    container.setAttribute("aria-label", "Tool call actions");
    container.append(...matching.map((action) => actionButton(card, call, action)));
    return container;
  };
  if (summary) {
    // The group lies over the Arguments row as the <summary>'s sibling. It is
    // not placed inside it: a <summary> is itself a button, and a button
    // inside a button is not reachable with a screen reader. An invisible
    // copy of the label leads the group, so the buttons start exactly where
    // the label ends, whatever its text, font or size.
    const overlay = group();
    const spacer = document.createElement("span");
    spacer.className = "toolCardActionsSpacer";
    spacer.setAttribute("aria-hidden", "true");
    spacer.textContent = summary.textContent;
    overlay.prepend(spacer);
    summary.insertAdjacentElement("afterend", overlay);
  }
  // Comfortable density shows no Arguments row, and some cards have none at
  // all, so the same buttons also sit in the header; the stylesheet shows
  // exactly one of the two groups.
  const header = card.querySelector<HTMLElement>(":scope > .toolCardHeader");
  header?.insertBefore(group(), header.querySelector(".toolCardProgress, .toolCardExpandToggle"));
  renderAnswer(card);
}

/** The transcript's card for a tool call. Session previews draw cards for the same call; those are not ours. */
function currentCard(toolCallId: string) {
  return [...document.querySelectorAll<HTMLElement>(`.toolCard[data-tool-call-id="${CSS.escape(toolCallId)}"]`)].find((card) => calls.has(card));
}

function remember(key: string, answer: Answer) {
  answers.delete(key);
  answers.set(key, answer);
  // Oldest first. An answer on screen is asked for again if it was dropped.
  for (const oldest of answers.keys()) {
    if (answers.size <= maxAnswers) break;
    answers.get(oldest)?.controller?.abort();
    answers.delete(oldest);
  }
}

/** The element that scrolls the transcript, found from the card. */
function scroller(card: HTMLElement) {
  for (let node = card.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return document.scrollingElement as HTMLElement | null;
}

/**
 * Nothing moves when an answer opens in view, so a second tap lands where the
 * first did. The transcript scrolls only when the top of the answer would
 * otherwise be off screen, and then only far enough to show it.
 */
function revealIfHidden(card: HTMLElement, result: HTMLElement) {
  const view = scroller(card)?.getBoundingClientRect();
  const header = result.firstElementChild?.getBoundingClientRect();
  if (!view || !header) return;
  const clearance = Number.parseFloat(getComputedStyle(result).scrollMarginBottom) || 0;
  if (header.top >= view.top && header.bottom <= view.bottom - clearance) return;
  result.firstElementChild!.scrollIntoView({ block: "nearest" });
}

function toggle(card: HTMLElement, call: ToolCall, action: ToolAction) {
  if (!host) return;
  const id = callId(host.getSessionId(), call.toolCallId);
  if (openAnswers.get(id) === action.key) return hide(card, id);
  // Only one answer shows at a time; an answer still loading for another action is dropped.
  hide(card, id, false);
  // A folded card shows only its header, so an answer opened from there needs the card open.
  if (card.classList.contains("toolCard--compactCollapsed")) card.querySelector<HTMLElement>(":scope > .toolCardHeader .toolCardExpandToggle")?.click();
  if (answers.get(answerId(id, action.key))?.status === "done") {
    openAnswers.set(id, action.key);
    renderAnswer(card, true);
    return;
  }
  void ask(card, call, action);
}

function hide(card: HTMLElement, id: string, restoreFocus = true) {
  const actionKey = openAnswers.get(id);
  if (!actionKey) return;
  openAnswers.delete(id);
  const answer = answers.get(answerId(id, actionKey));
  if (answer && answer.status !== "done") {
    answer.controller?.abort();
    answers.delete(answerId(id, actionKey));
  }
  renderAnswer(card);
  if (!restoreFocus) return;
  // Continue from the button that opened the answer. With the Arguments row
  // folded its buttons are hidden, so fall back to the row, then to the card's toggle.
  const visible = (node: HTMLElement | null): node is HTMLElement => Boolean(node && node.offsetParent !== null);
  const target = [...card.querySelectorAll<HTMLElement>(`.toolCardActions [data-action-key="${CSS.escape(actionKey)}"]`)].find(visible)
    ?? [":scope > .toolCardDetails > .toolCardSummary", ":scope > .toolCardHeader .toolCardExpandToggle"]
      .map((selector) => card.querySelector<HTMLElement>(selector)).find(visible);
  target?.focus({ preventScroll: true });
}

async function ask(card: HTMLElement, call: ToolCall, action: ToolAction) {
  if (!host) return;
  const sessionId = host.getSessionId();
  const id = callId(sessionId, call.toolCallId);
  const key = answerId(id, action.key);
  answers.get(key)?.controller?.abort();
  const controller = new AbortController();
  const answer: Answer = { actionKey: action.key, title: action.label || action.title, status: "loading", text: "", current: 0, controller };
  remember(key, answer);
  openAnswers.set(id, action.key);
  renderAnswer(card, true);
  try {
    const response = await fetch("/api/web-contributions/invoke", {
      method: "POST",
      headers: host.headers(),
      signal: controller.signal,
      body: JSON.stringify({
        sessionId, slot: "tool-action", key: action.key,
        // The call is named by id only; the server reads the call itself from the session.
        event: { context: { toolCallId: call.toolCallId } },
      }),
    });
    const data = await response.json().catch(() => ({}));
    const annotations = parseToolAnnotations(data.annotations);
    const markdown = typeof data.markdown === "string" ? data.markdown : "";
    if (!response.ok || !data.ok || (!markdown && !annotations)) throw new Error(data.error || response.statusText || "No answer");
    answer.status = "done";
    answer.text = markdown;
    answer.annotations = annotations;
  } catch (error) {
    if (controller.signal.aborted) return;
    answer.status = "error";
    answer.text = error instanceof Error ? error.message : String(error);
  }
  answer.controller = undefined;
  if (answers.get(key) !== answer || host.getSessionId() !== sessionId) return;
  // The card may have been redrawn while the answer was on its way.
  const shown = currentCard(call.toolCallId);
  if (shown) renderAnswer(shown);
}

function iconButton(name: IconName, title: string, onClick: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "toolCardAction";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.append(iconElement(name));
  button.addEventListener("click", onClick);
  return button;
}

/**
 * Draw the card's answer, or remove it. The card stays where it is on screen:
 * the browser may otherwise keep content further down in place instead, which
 * moves the button out from under the finger that pressed it.
 */
function renderAnswer(card: HTMLElement, reveal = false) {
  const call = calls.get(card);
  const showing = Boolean(host && call && openAnswers.has(callId(host.getSessionId(), call.toolCallId)));
  // Most cards never show an answer. They are redrawn without measuring, so a
  // long transcript is not laid out once per card when the actions change.
  if (!showing && !card.querySelector(":scope > .toolCardActionResult")) {
    drawAnswer(card);
    return;
  }
  const top = card.getBoundingClientRect().top;
  const result = drawAnswer(card);
  card.classList.toggle("toolCard--answerBesideArgs", Boolean(result && card.querySelector(":scope > .toolCardDetails")));
  const moved = card.getBoundingClientRect().top - top;
  if (Math.abs(moved) >= 1) {
    const view = scroller(card);
    if (view) view.scrollTop += moved;
  }
  if (result && reveal) revealIfHidden(card, result);
}

function drawAnswer(card: HTMLElement) {
  const previous = card.querySelector(":scope > .toolCardActionResult");
  // The answer is rebuilt when it arrives; keyboard focus inside it must not fall to the page.
  const hadFocus = Boolean(previous?.contains(document.activeElement));
  previous?.remove();
  detachAnnotations(card);
  const call = calls.get(card);
  const id = host && call ? callId(host.getSessionId(), call.toolCallId) : "";
  const openKey = id ? openAnswers.get(id) : undefined;
  const answer = openKey ? answers.get(answerId(id, openKey)) : undefined;
  const shown = answer && toolActionsFor(actions, call!.toolName).some((action) => action.key === answer.actionKey) ? answer : undefined;
  for (const button of card.querySelectorAll<HTMLElement>(".toolCardActions .toolCardAction")) {
    const mine = button.dataset.actionKey === shown?.actionKey;
    button.setAttribute("aria-pressed", String(mine));
    if (mine && shown?.status === "loading") button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
  }
  if (!shown || !call) return undefined;

  const result = document.createElement("div");
  result.className = "toolCardActionResult";
  result.dataset.status = shown.status;
  result.setAttribute("role", "region");
  result.setAttribute("aria-label", shown.title);
  const header = document.createElement("div");
  header.className = "toolCardActionResultHeader";
  const title = document.createElement("span");
  title.className = "toolCardActionResultTitle";
  title.textContent = shown.title;
  header.append(title);
  if (swipeHintWanted()) header.append(Object.assign(document.createElement("span"), { className: "toolCardActionResultHint", textContent: "swipe left to hide" }));
  const action = toolActionsFor(actions, call.toolName).find((entry) => entry.key === shown.actionKey);
  if (shown.status === "error" && action) header.append(iconButton("rotate-ccw", "Try again", () => void ask(card, call, action)));
  header.append(iconButton("x", "Hide", () => hide(card, id)));

  const body = document.createElement("div");
  body.className = "toolCardActionResultBody";
  if (shown.status === "loading") {
    body.setAttribute("role", "status");
    body.setAttribute("aria-label", "Working");
    for (let line = 0; line < 3; line += 1) body.append(Object.assign(document.createElement("span"), { className: "toolCardActionResultPending" }));
  } else if (shown.status === "error") {
    body.setAttribute("role", "alert");
    body.textContent = shown.text;
  } else {
    body.classList.add("markdownBody");
    host!.markdown.renderAssistantMarkdown(body, shown.text);
  }
  // An answer may be notes alone.
  result.append(header, ...(shown.status === "done" && !shown.text ? [] : [body]));
  attachSwipeToHide(result, () => { swipeLearned(); hide(card, id); });
  (card.querySelector(":scope > .toolCardDetails") ?? card.querySelector(":scope > .toolCardHeader"))?.insertAdjacentElement("afterend", result);
  if (shown.status === "done" && shown.annotations) attachAnnotations(card, result, shown.annotations, shown);
  if (hadFocus) header.querySelector<HTMLElement>(":scope > .toolCardAction:last-child")?.focus({ preventScroll: true });
  return result;
}

/**
 * A touch swipe to the left hides the answer; it follows the finger and
 * springs back when released early. The Hide button does the same, and a
 * hidden answer is kept, so its action button brings it straight back. The
 * outer edge of the screen is left to the system's back gesture.
 */
function attachSwipeToHide(result: HTMLElement, hideAnswer: () => void) {
  let swipe: { id: number; x: number; y: number; dx: number; active: boolean } | undefined;
  const settle = () => {
    result.style.transition = "transform .16s ease, opacity .16s ease";
    result.style.transform = "";
    result.style.opacity = "";
    window.setTimeout(() => { result.style.transition = ""; }, 180);
  };
  result.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    if (event.clientX < systemEdge || event.clientX > window.innerWidth - systemEdge) return;
    if (event.target instanceof Element && event.target.closest("button, a, input, summary, pre, table, .toolCardWalk")) return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, active: false };
  });
  result.addEventListener("pointermove", (event) => {
    if (!swipe || event.pointerId !== swipe.id) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (!swipe.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe = undefined; return; }
      if (dx > -10) return;
      swipe.active = true;
      result.setPointerCapture?.(event.pointerId);
    }
    swipe.dx = Math.min(0, dx);
    result.style.transform = `translateX(${swipe.dx}px)`;
    result.style.opacity = String(Math.max(.25, 1 + swipe.dx / (swipeHideDistance * 2.5)));
  });
  const end = (event: PointerEvent) => {
    if (!swipe || event.pointerId !== swipe.id) return;
    const { dx, active } = swipe;
    swipe = undefined;
    if (!active) return;
    if (event.type === "pointerup" && dx <= -swipeHideDistance) hideAnswer();
    else settle();
  };
  result.addEventListener("pointerup", end);
  result.addEventListener("pointercancel", end);
}
