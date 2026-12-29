import { iconElement } from "../app/icons.js";
import { trackHorizontalSwipe } from "./horizontalSwipe.js";

/**
 * Notes on quotes from one argument of a tool call (the `annotations` of a
 * `tool-action` answer). The quotes are marked in the argument where the card
 * already shows it, and the answer shows one note at a time, so an answer
 * with many notes is no taller than an answer with one.
 *
 * Nothing here knows a tool or an argument by name.
 */

export type ToolAnnotations = { arg: string; items: Array<{ start: number; end: number; note: string }> };

const maxItems = 200;
const maxQuoteShown = 48;
const swipeStepDistance = 32;
const stepLearnedKey = "pi-web.tool-action.step-learned";

/** On touch screens the answer's header names the swipe on the note until it has been used once. */
function stepHintWanted() {
  try {
    return matchMedia("(pointer: coarse)").matches && localStorage.getItem(stepLearnedKey) !== "1";
  } catch { return false; }
}
function stepLearned() {
  try { localStorage.setItem(stepLearnedKey, "1"); } catch { /* storage is optional */ }
}

/** The server's positions, kept only where they are in order and do not overlap. */
export function parseToolAnnotations(value: unknown): ToolAnnotations | undefined {
  const source = value && typeof value === "object" ? value as { arg?: unknown; items?: unknown } : undefined;
  if (typeof source?.arg !== "string" || !source.arg || !Array.isArray(source.items)) return undefined;
  const items: ToolAnnotations["items"] = [];
  let from = 0;
  for (const raw of source.items.slice(0, maxItems)) {
    const { start, end, note } = (raw && typeof raw === "object" ? raw : {}) as { start?: unknown; end?: unknown; note?: unknown };
    if (!Number.isInteger(start) || !Number.isInteger(end) || typeof note !== "string" || !note) continue;
    if ((start as number) < from || (end as number) <= (start as number)) continue;
    items.push({ start: start as number, end: end as number, note });
    from = end as number;
  }
  return items.length ? { arg: source.arg, items } : undefined;
}

/** Where the card shows one argument's value, found by the argument's key. */
function argumentValue(card: HTMLElement, arg: string) {
  for (const row of card.querySelectorAll<HTMLElement>(":scope > .toolCardDetails .toolCardArgRow")) {
    if (row.querySelector(".toolCardArgKey")?.textContent === arg) return row.querySelector<HTMLElement>(".toolCardArgValue");
  }
  return null;
}

/**
 * Wrap each quote where it stands. A value may be plain text or highlighted
 * code, so a quote can cross several elements; it then gets one mark in each.
 * The text itself is not changed.
 */
function markQuotes(value: HTMLElement, items: ToolAnnotations["items"]) {
  if (items[items.length - 1].end > (value.textContent ?? "").length) return undefined;
  const texts: Array<{ node: Text; start: number }> = [];
  const walker = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    texts.push({ node, start: offset });
    offset += node.data.length;
  }
  const marks: HTMLElement[][] = items.map(() => []);
  for (const { node, start } of texts) {
    const end = start + node.data.length;
    // Last quote first: wrapping splits the text node, and what is left of it is the part before.
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (item.end <= start || item.start >= end) continue;
      const range = document.createRange();
      range.setStart(node, Math.max(item.start, start) - start);
      range.setEnd(node, Math.min(item.end, end) - start);
      const mark = document.createElement("span");
      mark.className = "toolCardMark";
      mark.dataset.note = String(index);
      range.surroundContents(mark);
      marks[index].push(mark);
    }
  }
  return marks;
}

function clearMarks(card: HTMLElement) {
  // Only where markQuotes puts them: in this card's own arguments.
  for (const mark of card.querySelectorAll(":scope > .toolCardDetails .toolCardArgValue .toolCardMark")) {
    const parent = mark.parentNode;
    mark.replaceWith(...mark.childNodes);
    parent?.normalize();
  }
}

/** Bring a mark into view inside the card's own scrolling boxes. The transcript is never scrolled. */
function reveal(mark: HTMLElement, card: HTMLElement) {
  for (let box = mark.parentElement; box && box !== card; box = box.parentElement) {
    if (box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth) continue;
    const view = box.getBoundingClientRect();
    const at = mark.getBoundingClientRect();
    if (at.top < view.top || at.bottom > view.bottom) box.scrollTop += at.top - view.top - box.clientHeight / 3;
    if (at.left < view.left || at.right > view.right) box.scrollLeft += at.left - view.left - 24;
  }
}

function stepButton(title: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "toolCardAction";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.append(iconElement("chevron-right"));
  return button;
}

/** Previous, a counter such as "3/17", next. */
function createStepper() {
  const previous = stepButton("Previous note");
  const next = stepButton("Next note");
  const counter = document.createElement("span");
  counter.className = "toolCardWalkCount";
  const element = document.createElement("span");
  element.className = "toolCardWalkStepper";
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Notes");
  element.append(previous, counter, next);
  return { element, previous, next, counter };
}

/**
 * Fill the note line with every note. They lie on top of each other and only
 * the current one shows, so the line is as tall as the tallest note and
 * stepping moves nothing. With `quoted`, each note leads with its quote; a
 * long quote is cut short, and is a button that shows it `whole`.
 */
function renderNotes(walk: HTMLElement, items: ToolAnnotations["items"], text: string, { quoted, whole }: { quoted: boolean; whole: boolean }) {
  walk.replaceChildren(...items.map((item) => {
    const note = document.createElement("span");
    note.className = "toolCardWalkNote";
    if (quoted) {
      const quote = text.slice(item.start, item.end);
      const long = quote.length > maxQuoteShown;
      const code = Object.assign(document.createElement("code"), { textContent: long && !whole ? `${quote.slice(0, maxQuoteShown)}…` : quote });
      if (long) {
        // There is nowhere else to read the quote, so a cut one opens in place.
        const reveal = document.createElement("button");
        reveal.type = "button";
        reveal.className = "toolCardWalkQuote";
        reveal.title = whole ? "Shorten long quotes" : "Show the whole quote";
        reveal.setAttribute("aria-label", reveal.title);
        reveal.setAttribute("aria-expanded", String(whole));
        reveal.append(code);
        note.append(reveal, " ");
      } else note.append(code, " ");
    }
    note.append(item.note);
    return note;
  }));
}

/**
 * On a touch screen the note line follows the finger: left for the next note,
 * right for the one before. Past either end there is nowhere to go, so the
 * line resists.
 */
function attachSwipeToStep(walk: HTMLElement, canStep: (by: 1 | -1) => boolean, step: (by: 1 | -1) => void) {
  trackHorizontalSwipe(walk, {
    directions: "both",
    move: (dx) => {
      walk.style.transition = "none";
      walk.style.transform = `translateX(${Math.max(-40, Math.min(40, dx * (canStep(dx < 0 ? 1 : -1) ? .5 : .15)))}px)`;
      walk.style.opacity = String(Math.max(.4, 1 - Math.abs(dx) / 160));
    },
    end: (dx, released) => {
      walk.style.transition = "";
      walk.style.transform = "";
      walk.style.opacity = "";
      // The tap that ends a swipe is not a press on the line.
      walk.dataset.swiped = "true";
      if (released && Math.abs(dx) >= swipeStepDistance) step(dx < 0 ? 1 : -1);
    },
  });
  walk.addEventListener("pointerdown", () => { delete walk.dataset.swiped; }, { capture: true });
}

/**
 * The header may name the swipe that hides the answer. Over the note a swipe
 * steps, so on a touch screen that one is named first, until it has been used.
 */
function nameStepSwipe(header: Element, before: Element) {
  if (!stepHintWanted()) return undefined;
  const hint = header.querySelector<HTMLElement>(":scope > .toolCardActionResultHint") ?? Object.assign(document.createElement("span"), { className: "toolCardActionResultHint" });
  hint.textContent = "swipe the note to step";
  if (!hint.isConnected) header.insertBefore(hint, before);
  return hint;
}

const attached = new WeakMap<HTMLElement, AbortController>();

/** Take the marks off a card and stop listening on it. */
export function detachAnnotations(card: HTMLElement) {
  const controller = attached.get(card);
  if (!controller) return;
  controller.abort();
  attached.delete(card);
  clearMarks(card);
}

/**
 * Mark the quotes in the card's argument and add the notes to the answer:
 * a stepper in its header and one line under it for the current note. Does
 * nothing when the card does not hold that argument's text. `state.current`
 * is the note on show; it is kept by the caller across redraws.
 */
export function attachAnnotations(card: HTMLElement, result: HTMLElement, annotations: ToolAnnotations, state: { current: number }) {
  detachAnnotations(card);
  const header = result.querySelector(":scope > .toolCardActionResultHeader");
  const value = header ? argumentValue(card, annotations.arg) : null;
  // Marks are placed last, so none is left behind without a controller to clear it.
  const marks = value ? markQuotes(value, annotations.items) : undefined;
  if (!header || !value || !marks) return;
  const controller = new AbortController();
  const { signal } = controller;
  attached.set(card, controller);
  const text = value.textContent ?? "";
  const count = annotations.items.length;
  const stepper = createStepper();
  const walk = document.createElement("div");
  walk.className = "toolCardWalk";
  walk.setAttribute("role", "status");
  walk.title = "Next note";
  // With the argument out of sight (folded, or a density without an Arguments row) each note leads with its quote.
  // A folded <details> keeps its content laid out but not drawn, which offsetParent does not see.
  const outOfSight = () => typeof value.checkVisibility === "function" ? !value.checkVisibility() : value.offsetParent === null;
  let drawn: { quoted: boolean; whole: boolean } | undefined;
  let whole = false;

  const show = (index: number, scroll = true) => {
    state.current = Math.max(0, Math.min(count - 1, index));
    const quoted = outOfSight();
    if (drawn?.quoted !== quoted || drawn.whole !== whole) {
      drawn = { quoted, whole };
      renderNotes(walk, annotations.items, text, drawn);
    }
    const current = (node: Element, on: boolean) => on ? node.setAttribute("aria-current", "true") : node.removeAttribute("aria-current");
    marks.forEach((spans, at) => spans.forEach((span) => current(span, at === state.current)));
    [...walk.children].forEach((note, at) => current(note, at === state.current));
    stepper.counter.textContent = `${state.current + 1}/${count}`;
    // Not `disabled`: a button that disables itself under the keyboard drops focus to the page.
    stepper.previous.setAttribute("aria-disabled", String(state.current === 0));
    stepper.next.setAttribute("aria-disabled", String(state.current === count - 1));
    if (scroll && marks[state.current][0]) reveal(marks[state.current][0], card);
  };
  const selecting = () => Boolean(getSelection()?.toString());

  stepper.previous.addEventListener("click", () => show(state.current - 1));
  stepper.next.addEventListener("click", () => show(state.current + 1));
  result.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    show(state.current + (event.key === "ArrowRight" ? 1 : -1));
  });
  value.addEventListener("click", (event) => {
    const mark = event.target instanceof Element ? event.target.closest<HTMLElement>(".toolCardMark") : null;
    if (mark && !selecting()) show(Number(mark.dataset.note));
  }, { signal });
  card.querySelector(":scope > .toolCardDetails")?.addEventListener("toggle", () => show(state.current, false), { signal });
  // The whole line is a target: a press goes to the next note, and after the last one to the first.
  walk.addEventListener("click", (event) => {
    if (walk.dataset.swiped || selecting()) return;
    if (event.target instanceof Element && event.target.closest(".toolCardWalkQuote")) {
      whole = !whole;
      show(state.current, false);
      walk.querySelector<HTMLElement>('.toolCardWalkNote[aria-current="true"] .toolCardWalkQuote')?.focus({ preventScroll: true });
      return;
    }
    show(state.current === count - 1 ? 0 : state.current + 1);
  });

  // One note needs no stepper, and has nowhere to swipe to.
  if (count > 1) {
    header.insertBefore(stepper.element, header.lastElementChild);
    const hint = nameStepSwipe(header, stepper.element);
    attachSwipeToStep(walk, (by) => by > 0 ? state.current < count - 1 : state.current > 0, (by) => {
      show(state.current + by);
      stepLearned();
      hint?.remove();
    });
  }
  header.insertAdjacentElement("afterend", walk);
  show(state.current, false);
}
