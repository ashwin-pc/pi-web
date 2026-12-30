import { attachNoteWalk, type NoteWalkState } from "./noteWalk.js";

/**
 * Notes on quotes from one argument of a tool call (the `annotations` of a
 * `tool-action` answer). The quotes are marked in the argument where the card
 * already shows it, and the answer shows one note at a time (noteWalk.ts).
 *
 * Nothing here knows a tool or an argument by name.
 */

export type ToolAnnotations = { arg: string; items: Array<{ start: number; end: number; note: string }> };

const maxItems = 200;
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
export function attachAnnotations(card: HTMLElement, result: HTMLElement, annotations: ToolAnnotations, state: NoteWalkState) {
  detachAnnotations(card);
  const value = result.querySelector(":scope > .toolCardActionResultHeader") ? argumentValue(card, annotations.arg) : null;
  // Marks are placed last, so none is left behind without a controller to clear it.
  const marks = value ? markQuotes(value, annotations.items) : undefined;
  if (!value || !marks) return;
  const controller = new AbortController();
  const { signal } = controller;
  attached.set(card, controller);
  const text = value.textContent ?? "";
  const walk = attachNoteWalk(result, {
    notes: annotations.items.map((item) => item.note),
    state,
    lead: (index) => text.slice(annotations.items[index].start, annotations.items[index].end),
    // With the argument out of sight (folded, or a density without an Arguments row) each note leads with its quote.
    // A folded <details> keeps its content laid out but not drawn, which offsetParent does not see.
    outOfSight: () => typeof value.checkVisibility === "function" ? !value.checkVisibility() : value.offsetParent === null,
    mark: (current, scroll) => {
      marks.forEach((spans, at) => spans.forEach((span) => at === current ? span.setAttribute("aria-current", "true") : span.removeAttribute("aria-current")));
      if (scroll && marks[current][0]) reveal(marks[current][0], card);
    },
  });
  if (!walk) return;
  value.addEventListener("click", (event) => {
    const mark = event.target instanceof Element ? event.target.closest<HTMLElement>(".toolCardMark") : null;
    if (mark && !getSelection()?.toString()) walk.show(Number(mark.dataset.note));
  }, { signal });
  card.querySelector(":scope > .toolCardDetails")?.addEventListener("toggle", () => walk.show(state.current, false), { signal });
}
