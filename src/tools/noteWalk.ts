import { iconElement } from "../app/icons.js";
import { trackHorizontalSwipe } from "./horizontalSwipe.js";

/**
 * Notes shown one at a time inside an action's answer: a stepper in the
 * answer's header and one line under it for the current note. An answer with
 * many notes is therefore no taller than an answer with one.
 *
 * What a note is about (a quote in an argument, a call in a run) is the
 * caller's business: it is told which note is current and marks it.
 */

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
 * stepping moves nothing. With `quoted`, each note leads with what it is
 * about; a long lead is cut short, and is a button that shows it `whole`.
 */
function renderNotes(walk: HTMLElement, notes: readonly string[], lead: (index: number) => string, { quoted, whole }: { quoted: boolean; whole: boolean }) {
  walk.replaceChildren(...notes.map((text, index) => {
    const note = document.createElement("span");
    note.className = "toolCardWalkNote";
    const quote = quoted ? lead(index) : "";
    if (quote) {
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
    note.append(text);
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
  const shown = header.querySelector<HTMLElement>(":scope > .toolCardActionResultHint");
  // A hint that says something about the answer itself stays.
  if (shown?.dataset.keep) return undefined;
  const hint = shown ?? Object.assign(document.createElement("span"), { className: "toolCardActionResultHint" });
  hint.textContent = "swipe the note to step";
  if (!hint.isConnected) header.insertBefore(hint, before);
  return hint;
}

export type NoteWalk = {
  /** Go to a note. `scroll` is false when the reader did not step, such as on a redraw. */
  show: (index: number, scroll?: boolean) => void;
};

/** Where the reader is in an answer's notes. The caller keeps it across redraws. */
export type NoteWalkState = {
  /** The note on show. */
  current: number;
  /** Whether leads that were cut short are shown whole. */
  whole?: boolean;
};

/**
 * Add the notes to an answer. `state` is where the reader is; the caller
 * keeps it across redraws. `mark` makes one note's subject the current one on
 * the page. `lead` says in words what a note is about, and is shown before
 * the note while `outOfSight` says that subject is not on screen.
 */
export function attachNoteWalk(result: HTMLElement, options: {
  notes: readonly string[];
  state: NoteWalkState;
  mark: (index: number, scroll: boolean) => void;
  lead: (index: number) => string;
  outOfSight: () => boolean;
}): NoteWalk | undefined {
  const header = result.querySelector(":scope > .toolCardActionResultHeader");
  const count = options.notes.length;
  if (!header || !count) return undefined;
  const { state } = options;
  const stepper = createStepper();
  const walk = document.createElement("div");
  walk.className = "toolCardWalk";
  walk.setAttribute("role", "status");
  walk.title = "Next note";
  let drawn: { quoted: boolean; whole: boolean } | undefined;

  const show = (index: number, scroll = true) => {
    state.current = Math.max(0, Math.min(count - 1, index));
    const quoted = options.outOfSight();
    const whole = Boolean(state.whole);
    if (drawn?.quoted !== quoted || drawn.whole !== whole) {
      drawn = { quoted, whole };
      renderNotes(walk, options.notes, options.lead, drawn);
    }
    [...walk.children].forEach((note, at) => at === state.current ? note.setAttribute("aria-current", "true") : note.removeAttribute("aria-current"));
    stepper.counter.textContent = `${state.current + 1}/${count}`;
    // Not `disabled`: a button that disables itself under the keyboard drops focus to the page.
    stepper.previous.setAttribute("aria-disabled", String(state.current === 0));
    stepper.next.setAttribute("aria-disabled", String(state.current === count - 1));
    options.mark(state.current, scroll);
  };

  stepper.previous.addEventListener("click", () => show(state.current - 1));
  stepper.next.addEventListener("click", () => show(state.current + 1));
  result.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    show(state.current + (event.key === "ArrowRight" ? 1 : -1));
  });
  // The whole line is a target: a press goes to the next note, and after the last one to the first.
  walk.addEventListener("click", (event) => {
    if (walk.dataset.swiped || getSelection()?.toString()) return;
    if (event.target instanceof Element && event.target.closest(".toolCardWalkQuote")) {
      state.whole = !state.whole;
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
  return { show };
}
