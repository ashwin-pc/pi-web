import { iconElement } from "../app/icons.js";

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
const systemEdge = 24;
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
  for (const mark of card.querySelectorAll(".toolCardMark")) {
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
  const value = argumentValue(card, annotations.arg);
  const marks = value ? markQuotes(value, annotations.items) : undefined;
  if (!value || !marks) return;
  const controller = new AbortController();
  const { signal } = controller;
  attached.set(card, controller);
  const text = value.textContent ?? "";
  const count = annotations.items.length;

  const previous = stepButton("Previous note");
  const next = stepButton("Next note");
  const counter = document.createElement("span");
  counter.className = "toolCardWalkCount";
  const stepper = document.createElement("span");
  stepper.className = "toolCardWalkStepper";
  stepper.setAttribute("role", "group");
  stepper.setAttribute("aria-label", "Notes");
  stepper.append(previous, counter, next);
  // The notes lie on top of each other and only the current one shows, so
  // the line is as tall as the tallest note and stepping moves nothing.
  const walk = document.createElement("div");
  walk.className = "toolCardWalk";
  walk.setAttribute("role", "status");
  walk.title = "Next note";
  let quoted: boolean | undefined;
  /** Long quotes are cut short until the reader asks for them whole. */
  let whole = false;
  const drawNotes = (force = false) => {
    // With the argument out of sight (folded, or a density without an Arguments row) each note leads with its quote.
    // A folded <details> keeps its content laid out but not drawn, which offsetParent does not see.
    const hidden = typeof value.checkVisibility === "function" ? !value.checkVisibility() : value.offsetParent === null;
    if (hidden === quoted && !force) return;
    quoted = hidden;
    walk.replaceChildren(...annotations.items.map((item) => {
      const note = document.createElement("span");
      note.className = "toolCardWalkNote";
      if (hidden) {
        const quote = text.slice(item.start, item.end);
        const code = Object.assign(document.createElement("code"), { textContent: quote.length > maxQuoteShown && !whole ? `${quote.slice(0, maxQuoteShown)}…` : quote });
        if (quote.length > maxQuoteShown) {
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
  };
  const show = (index: number, scroll = true) => {
    state.current = Math.max(0, Math.min(count - 1, index));
    drawNotes();
    marks.forEach((spans, at) => spans.forEach((span) => {
      if (at === state.current) span.setAttribute("aria-current", "true");
      else span.removeAttribute("aria-current");
    }));
    [...walk.children].forEach((note, at) => {
      if (at === state.current) note.setAttribute("aria-current", "true");
      else note.removeAttribute("aria-current");
    });
    counter.textContent = `${state.current + 1}/${count}`;
    // Not `disabled`: a button that disables itself under the keyboard drops focus to the page.
    previous.setAttribute("aria-disabled", String(state.current === 0));
    next.setAttribute("aria-disabled", String(state.current === count - 1));
    if (scroll && marks[state.current][0]) reveal(marks[state.current][0], card);
  };
  const selecting = () => Boolean(getSelection()?.toString());

  previous.addEventListener("click", () => show(state.current - 1));
  next.addEventListener("click", () => show(state.current + 1));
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

  // The whole line is a target: a tap goes to the next note, and after the last one to the first.
  let swiped = false;
  walk.addEventListener("click", (event) => {
    if (swiped || selecting()) return;
    if (event.target instanceof Element && event.target.closest(".toolCardWalkQuote")) {
      whole = !whole;
      drawNotes(true);
      show(state.current, false);
      walk.querySelector<HTMLElement>('.toolCardWalkNote[aria-current="true"] .toolCardWalkQuote')?.focus({ preventScroll: true });
      return;
    }
    show(state.current === count - 1 ? 0 : state.current + 1);
  });
  // On a touch screen the line also follows the finger: left for the next note, right for the one before.
  let hint: HTMLElement | undefined;
  let swipe: { id: number; x: number; y: number; dx: number; active: boolean } | undefined;
  const settle = () => { walk.style.transition = ""; walk.style.transform = ""; walk.style.opacity = ""; };
  walk.addEventListener("pointerdown", (event) => {
    swiped = false;
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    if (event.clientX < systemEdge || event.clientX > window.innerWidth - systemEdge) return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, active: false };
  });
  walk.addEventListener("pointermove", (event) => {
    if (!swipe || event.pointerId !== swipe.id) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (!swipe.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe = undefined; return; }
      if (Math.abs(dx) < 10) return;
      swipe.active = true;
      walk.style.transition = "none";
      walk.setPointerCapture?.(event.pointerId);
    }
    swipe.dx = dx;
    // Past either end there is nowhere to go, so the line resists.
    const open = dx < 0 ? state.current < count - 1 : state.current > 0;
    walk.style.transform = `translateX(${Math.max(-40, Math.min(40, dx * (open ? .5 : .15)))}px)`;
    walk.style.opacity = String(Math.max(.4, 1 - Math.abs(dx) / 160));
  });
  const end = (event: PointerEvent) => {
    if (!swipe || event.pointerId !== swipe.id) return;
    const { dx, active } = swipe;
    swipe = undefined;
    if (!active) return;
    swiped = true;
    settle();
    if (event.type !== "pointerup" || Math.abs(dx) < swipeStepDistance) return;
    show(state.current + (dx < 0 ? 1 : -1));
    stepLearned();
    hint?.remove();
  };
  walk.addEventListener("pointerup", end);
  walk.addEventListener("pointercancel", end);

  const header = result.querySelector(":scope > .toolCardActionResultHeader");
  // One note needs no stepper.
  if (count > 1) header?.insertBefore(stepper, header.lastElementChild);
  // The header may name the swipe that hides the answer. Over the note a swipe steps, so that one is named first.
  if (count > 1 && stepHintWanted()) {
    hint = header?.querySelector<HTMLElement>(":scope > .toolCardActionResultHint") ?? Object.assign(document.createElement("span"), { className: "toolCardActionResultHint" });
    hint.textContent = "swipe the note to step";
    if (!hint.isConnected) header?.insertBefore(hint, stepper);
  }
  header?.insertAdjacentElement("afterend", walk);
  show(state.current, false);
}
