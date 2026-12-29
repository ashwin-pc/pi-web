import type { ApiHeaders } from "../app/api.js";
import { iconElement, isIconName, type IconName } from "../app/icons.js";
import type { MarkdownRenderer } from "../markdown/render.js";
import { trackHorizontalSwipe } from "./horizontalSwipe.js";
import type { NoteWalkState } from "./noteWalk.js";

/**
 * An extension action's button and its answer, for anything in the transcript
 * that can be asked about: one tool call (`tool-action`) or a run of them
 * (`activity-action`). What is asked about is a subject. This module keeps
 * the answers, asks the extension, and draws the answer; the subject says
 * where its buttons and its answer go.
 *
 * The transcript is redrawn from history whenever it changes, so an answer
 * belongs to its subject's id, not to the element that happened to show it.
 */

export type Action = { key: string; title: string; label?: string; icon?: IconName; tools?: string[] };
export type ActionHost = { headers: ApiHeaders; getSessionId: () => string; markdown: MarkdownRenderer };

export type ActionSubject = {
  slot: "tool-action" | "activity-action";
  /** Names the subject within its session and slot. */
  id: string;
  /** What the extension is asked about. Ids only: pi-web reads the rest from the session. */
  context: Record<string, unknown>;
  /** Changes whenever an answer about the subject would: an answer asked for under another version is out of date. */
  version: string;
  /** The answer is drawn as a child of this element, which holds still while it opens. */
  element: HTMLElement;
  /** The actions offered on this subject now. */
  actions: readonly Action[];
  /** Names the subject's group of buttons, so two buttons called "Explain" can be told apart. */
  actionsLabel: string;
  /** Every button of this subject on the page. */
  buttons: () => HTMLElement[];
  /** Put the answer where it belongs inside `element`. */
  place: (result: HTMLElement) => void;
  /** The same subject as the page shows it now; its element may have been redrawn. */
  current: () => ActionSubject | undefined;
  /** Keep the notes of a response this subject can show, or nothing. */
  parseNotes: (value: unknown) => unknown;
  attachNotes: (result: HTMLElement, notes: unknown, state: NoteWalkState) => void;
  detachNotes: () => void;
  /** Called before an answer opens, for a subject that is folded away. */
  beforeOpen?: () => void;
  /** Called after the answer is drawn or removed. */
  drawn?: (result: HTMLElement | undefined) => void;
  /** Where focus goes after hiding when none of the subject's buttons is on screen. */
  focusFallback?: () => HTMLElement | undefined;
};

type Answer = {
  actionKey: string;
  title: string;
  status: "loading" | "done" | "error";
  text: string;
  notes?: unknown;
  /** The subject's version when it was asked about. */
  asked: string;
  controller?: AbortController;
  // Where the reader is in the notes, kept so a redrawn or reopened answer is where they left it.
} & NoteWalkState;

const maxAnswers = 100;
const swipeHideDistance = 96;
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

let host: ActionHost | undefined;
/** Every answer asked for, by subject and action, so a hidden answer comes back without a request. */
const answers = new Map<string, Answer>();
/** The one answer a subject shows, if any: subject to action key. */
const openAnswers = new Map<string, string>();

/**
 * The control inside an answer that holds keyboard focus. A redraw replaces
 * the answer, and often the whole subject, so the control is given focus
 * again by name; without this, focus falls to the page and the arrow keys
 * stop stepping. Focus the reader moved elsewhere is left where they put it.
 */
let focused: { subject: string; label: string } | undefined;
function watchFocus() {
  document.addEventListener("focusin", (event) => {
    const control = event.target instanceof Element ? event.target.closest("button") : null;
    const result = control?.closest<HTMLElement>(".toolCardActionResult");
    const label = control?.getAttribute("aria-label");
    focused = result?.dataset.subject && label ? { subject: result.dataset.subject, label } : undefined;
  });
  // A press anywhere else is the reader leaving. Losing focus alone is not: a redraw moves and
  // replaces elements, which drops focus without the reader having done anything.
  document.addEventListener("pointerdown", (event) => {
    const result = event.target instanceof Element ? event.target.closest<HTMLElement>(".toolCardActionResult") : null;
    if (focused && result?.dataset.subject !== focused.subject) focused = undefined;
  }, true);
}

export function setActionHost(from: ActionHost) {
  if (!host) watchFocus();
  host = from;
}

export function parseActions(value: unknown): Action[] {
  if (!Array.isArray(value)) return [];
  const parsed: Action[] = [];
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

const subjectId = (sessionId: string, subject: ActionSubject) => `${sessionId}\0${subject.slot}\0${subject.id}`;
const answerId = (subject: string, actionKey: string) => `${subject}\0${actionKey}`;

export function actionButton(subject: ActionSubject, action: Action) {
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
    toggle(subject, action);
  });
  return button;
}

/** A group of action buttons for one subject. */
export function actionGroup(subject: ActionSubject) {
  const container = document.createElement("span");
  container.className = "toolCardActions";
  container.setAttribute("role", "group");
  container.setAttribute("aria-label", subject.actionsLabel);
  container.append(...subject.actions.map((action) => actionButton(subject, action)));
  return container;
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

/** The element that scrolls the transcript, found from the subject. */
function scroller(element: HTMLElement) {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return document.scrollingElement as HTMLElement | null;
}

/**
 * Nothing moves when an answer opens in view, so a second tap lands where the
 * first did. The transcript scrolls only when the top of the answer would
 * otherwise be off screen, and then only far enough to show it.
 */
function revealIfHidden(element: HTMLElement, result: HTMLElement) {
  const view = scroller(element)?.getBoundingClientRect();
  const header = result.firstElementChild?.getBoundingClientRect();
  if (!view || !header) return;
  const clearance = Number.parseFloat(getComputedStyle(result).scrollMarginBottom) || 0;
  if (header.top >= view.top && header.bottom <= view.bottom - clearance) return;
  result.firstElementChild!.scrollIntoView({ block: "nearest" });
}

function toggle(subject: ActionSubject, action: Action) {
  if (!host) return;
  const id = subjectId(host.getSessionId(), subject);
  if (openAnswers.get(id) === action.key) return hide(subject);
  // Only one answer shows at a time; an answer still loading for another action is dropped.
  hide(subject, false);
  subject.beforeOpen?.();
  if (answers.get(answerId(id, action.key))?.status === "done") {
    openAnswers.set(id, action.key);
    renderAnswer(subject, true);
    return;
  }
  void ask(subject, action);
}

function hide(subject: ActionSubject, restoreFocus = true) {
  if (!host) return;
  const id = subjectId(host.getSessionId(), subject);
  const actionKey = openAnswers.get(id);
  if (!actionKey) return;
  openAnswers.delete(id);
  const answer = answers.get(answerId(id, actionKey));
  if (answer && answer.status !== "done") {
    answer.controller?.abort();
    answers.delete(answerId(id, actionKey));
  }
  renderAnswer(subject);
  if (!restoreFocus) return;
  // Continue from the button that opened the answer, or from the subject's own fallback.
  const visible = (node: HTMLElement | undefined): node is HTMLElement => Boolean(node && node.offsetParent !== null);
  const target = subject.buttons().filter((button) => button.dataset.actionKey === actionKey).find(visible) ?? subject.focusFallback?.();
  target?.focus({ preventScroll: true });
}

async function ask(subject: ActionSubject, action: Action) {
  if (!host) return;
  const sessionId = host.getSessionId();
  const id = subjectId(sessionId, subject);
  const key = answerId(id, action.key);
  answers.get(key)?.controller?.abort();
  const controller = new AbortController();
  const answer: Answer = { actionKey: action.key, title: action.label || action.title, status: "loading", text: "", asked: subject.version, current: 0, controller };
  remember(key, answer);
  openAnswers.set(id, action.key);
  renderAnswer(subject, true);
  try {
    const response = await fetch("/api/web-contributions/invoke", {
      method: "POST",
      headers: host.headers(),
      signal: controller.signal,
      body: JSON.stringify({ sessionId, slot: subject.slot, key: action.key, event: { context: subject.context } }),
    });
    const data = await response.json().catch(() => ({}));
    const notes = subject.parseNotes(data.annotations);
    const markdown = typeof data.markdown === "string" ? data.markdown : "";
    if (!response.ok || !data.ok || (!markdown && !notes)) throw new Error(data.error || response.statusText || "No answer");
    answer.status = "done";
    answer.text = markdown;
    answer.notes = notes;
  } catch (error) {
    if (controller.signal.aborted) return;
    answer.status = "error";
    answer.text = error instanceof Error ? error.message : String(error);
  }
  answer.controller = undefined;
  if (answers.get(key) !== answer || host.getSessionId() !== sessionId) return;
  // The subject may have been redrawn while the answer was on its way.
  const shown = subject.current();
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

const shownResult = (subject: ActionSubject) => subject.element.querySelector<HTMLElement>(":scope > .toolCardActionResult");

/**
 * Draw the subject's answer, or remove it. The subject stays where it is on
 * screen: the browser may otherwise keep content further down in place
 * instead, which moves the button out from under the finger that pressed it.
 */
export function renderAnswer(subject: ActionSubject, reveal = false) {
  const showing = Boolean(host && openAnswers.has(subjectId(host.getSessionId(), subject)));
  // Most subjects never show an answer. They are redrawn without measuring, so
  // a long transcript is not laid out once per subject when the actions change.
  if (!showing && !shownResult(subject)) {
    drawAnswer(subject);
    return;
  }
  const top = subject.element.getBoundingClientRect().top;
  const result = drawAnswer(subject);
  // The answer eases in when the reader opens it, not each time the transcript is redrawn around it.
  if (result && reveal) result.dataset.entering = "true";
  subject.drawn?.(result);
  const moved = subject.element.getBoundingClientRect().top - top;
  if (Math.abs(moved) >= 1) {
    const view = scroller(subject.element);
    if (view) view.scrollTop += moved;
  }
  if (result && reveal) revealIfHidden(subject.element, result);
}

/** Take a subject's answer off the page without forgetting it, for a subject that is going away. */
export function removeAnswerElement(subject: ActionSubject) {
  shownResult(subject)?.remove();
  subject.detachNotes();
}

function drawAnswer(subject: ActionSubject) {
  const previous = shownResult(subject);
  const id = host ? subjectId(host.getSessionId(), subject) : "";
  // The answer is rebuilt when it arrives or is redrawn; keyboard focus inside it must not fall to the page.
  const inPlace = Boolean(previous?.contains(document.activeElement));
  const lost = inPlace || !document.activeElement || document.activeElement === document.body;
  const refocus = lost && focused?.subject === id ? focused.label : undefined;
  previous?.remove();
  subject.detachNotes();
  const openKey = id ? openAnswers.get(id) : undefined;
  const answer = openKey ? answers.get(answerId(id, openKey)) : undefined;
  const action = answer ? subject.actions.find((entry) => entry.key === answer.actionKey) : undefined;
  const shown = action ? answer : undefined;
  for (const button of subject.buttons()) {
    const mine = button.dataset.actionKey === shown?.actionKey;
    button.setAttribute("aria-pressed", String(mine));
    if (mine && shown?.status === "loading") button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
  }
  if (!shown || !action) return undefined;

  const result = document.createElement("div");
  result.className = "toolCardActionResult";
  result.dataset.status = shown.status;
  result.dataset.subject = id;
  result.setAttribute("role", "region");
  result.setAttribute("aria-label", shown.title);
  const header = document.createElement("div");
  header.className = "toolCardActionResultHeader";
  const title = document.createElement("span");
  title.className = "toolCardActionResultTitle";
  title.textContent = shown.title;
  header.append(title);
  // What was asked about has changed since, such as a run that gained actions.
  const stale = shown.status === "done" && shown.asked !== subject.version;
  const hint = (text: string) => Object.assign(document.createElement("span"), { className: "toolCardActionResultHint", textContent: text });
  if (stale) {
    const outOfDate = hint("out of date");
    outOfDate.dataset.keep = "true";
    header.append(outOfDate);
  } else if (swipeHintWanted()) header.append(hint("swipe left to hide"));
  if (shown.status === "error" || stale) header.append(iconButton("rotate-ccw", stale ? "Ask again" : "Try again", () => void ask(subject, action)));
  header.append(iconButton("x", "Hide", () => hide(subject)));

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
  attachSwipeToHide(result, () => { swipeLearned(); hide(subject); });
  subject.place(result);
  if (shown.status === "done" && shown.notes) subject.attachNotes(result, shown.notes, shown);
  // The same control if the new answer has it. An answer rebuilt in place that no longer has it
  // gives focus to the one every answer has, Hide. A redrawn answer may get its notes a moment
  // later, when its card has drawn its arguments, so it waits for the control to come back.
  // The same control if the new answer has it. An answer rebuilt in place that no longer has it
  // gives focus to the one every answer has, Hide. A redrawn answer may get its notes a moment
  // later, when its card has drawn its arguments, so it waits for the control to come back.
  const target = refocus ? [...result.querySelectorAll<HTMLElement>("button")].find((button) => button.getAttribute("aria-label") === refocus)
    ?? (inPlace ? header.querySelector<HTMLElement>(":scope > .toolCardAction:last-child") : null) : null;
  // A redraw builds its cards before it puts them on the page, and only an element on the page takes focus.
  if (target && result.isConnected) target.focus({ preventScroll: true });
  else if (target) requestAnimationFrame(() => { if (target.isConnected && (!document.activeElement || document.activeElement === document.body)) target.focus({ preventScroll: true }); });
  return result;
}

/**
 * A touch swipe to the left hides the answer; it follows the finger and
 * springs back when released early. The Hide button does the same, and a
 * hidden answer is kept, so its action button brings it straight back.
 */
function attachSwipeToHide(result: HTMLElement, hideAnswer: () => void) {
  const settle = () => {
    result.style.transition = "transform .16s ease, opacity .16s ease";
    result.style.transform = "";
    result.style.opacity = "";
    window.setTimeout(() => { result.style.transition = ""; }, 180);
  };
  trackHorizontalSwipe(result, {
    directions: "left",
    // Controls, and the note line, which has a swipe of its own, are not handles for this one.
    accept: (event) => !(event.target instanceof Element && event.target.closest("button, a, input, summary, pre, table, .toolCardWalk")),
    move: (dx) => {
      result.style.transform = `translateX(${dx}px)`;
      result.style.opacity = String(Math.max(.25, 1 + dx / (swipeHideDistance * 2.5)));
    },
    end: (dx, released) => {
      if (released && dx <= -swipeHideDistance) hideAnswer();
      else settle();
    },
  });
}
