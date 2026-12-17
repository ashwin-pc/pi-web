import type { Suggestion } from "./suggestionLogic.js";

type SuggestionViewState = {
  visible: boolean;
  conversation: boolean;
  loaded: boolean;
  chips: Suggestion[];
  chosen?: string;
  undoVisible: boolean;
};

/** Owns strip DOM, focus preservation, and touch gestures only. */
export function createSuggestionView(options: {
  form: HTMLFormElement;
  transcript: HTMLElement;
  choose: (prompt: string) => void;
  dismiss: () => void;
  undo: () => void;
}) {
  const { form, transcript } = options;
  const section = document.createElement("section");
  section.id = "composerSuggestions";
  section.hidden = true;
  section.setAttribute("aria-label", "Suggested prompts");
  form.before(section);
  function render(state: SuggestionViewState) {
    const { visible, conversation, loaded, chips, chosen, undoVisible } = state;
    const focused = document.activeElement;
    const restoreFocus = focused instanceof HTMLElement && section.contains(focused);
    const focusKey = restoreFocus ? focused.dataset.suggestionFocus : undefined;
    const wasVisible = !section.hidden;
    const visibilityChanged = wasVisible !== visible;
    const following = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 48;
    section.hidden = !visible;
    section.inert = !conversation;
    section.replaceChildren();
    if (visible && undoVisible) {
      const label = document.createElement("span");
      label.textContent = "Hidden until this session changes";
      const undo = document.createElement("button");
      undo.type = "button";
      undo.textContent = "Undo";
      undo.dataset.suggestionFocus = "undo";
      undo.onclick = options.undo;
      section.append(label, undo);
    } else if (visible) {
      const row = document.createElement("div");
      row.className = "composerSuggestionChips";
      for (const chip of chips) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "composerSuggestionChip";
        button.textContent = chip.label;
        button.title = chip.label;
        button.dataset.suggestionFocus = `chip:${chip.prompt}`;
        button.setAttribute("aria-pressed", String(chosen === chip.prompt));
        button.onclick = () => {
          if (suppressClick) { suppressClick = false; return; }
          options.choose(chip.prompt);
        };
        row.append(button);
      }
      const close = document.createElement("button");
      close.type = "button";
      close.className = "composerSuggestionsClose";
      close.textContent = "×";
      close.setAttribute("aria-label", "Hide suggestions");
      close.onclick = options.dismiss;
      close.dataset.suggestionFocus = "close";
      section.append(row, close);
    }
    if (restoreFocus && visible) {
      const buttons = [...section.querySelectorAll<HTMLButtonElement>("button")];
      // Preserve identity across source updates, and keep keyboard dismissal
      // usable when the previously focused suggestion was withdrawn.
      const target = buttons.find(button => button.dataset.suggestionFocus === focusKey)
        ?? buttons.find(button => button.dataset.suggestionFocus === "close")
        ?? buttons[0];
      target?.focus({ preventScroll: true });
    }
    if (loaded) section.dataset.ready = "true"; else delete section.dataset.ready;
    requestAnimationFrame(() => {
      section.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
      // Only compensate for a row entering/leaving layout. Background metadata
      // renders of an already-hidden strip must not move a growing transcript.
      if (visibilityChanged && following) transcript.scrollTop = transcript.scrollHeight;
    });
  }
  section.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      options.dismiss();
    }
  });
  let swipe: { x: number; y: number; abandoned: boolean } | undefined;
  let suppressClick = false;
  section.addEventListener("pointerdown", event => {
    if (event.pointerType !== "touch") return;
    suppressClick = false;
    swipe = { x: event.clientX, y: event.clientY, abandoned: false };
  });
  section.addEventListener("pointermove", event => {
    if (!swipe || swipe.abandoned) return;
    const dx = Math.abs(event.clientX - swipe.x);
    const dy = event.clientY - swipe.y;
    if (dx > 8 && dx >= Math.abs(dy)) {
      swipe.abandoned = true;
      return;
    }
    if (dy > 6) {
      suppressClick = true;
      try { section.setPointerCapture(event.pointerId); } catch { /* Synthetic or cancelled pointer. */ }
    }
  });
  section.addEventListener("pointerup", event => {
    if (swipe) {
      const dx = Math.abs(event.clientX - swipe.x);
      const dy = event.clientY - swipe.y;
      if (dx > 8 && dx >= Math.abs(dy)) swipe.abandoned = true;
      if (dy > 6 && !swipe.abandoned) suppressClick = true;
      if (!swipe.abandoned && dy >= 22) options.dismiss();
    }
    swipe = undefined;
  });
  section.addEventListener("pointercancel", () => { swipe = undefined; });
  section.addEventListener("click", event => {
    if (suppressClick) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClick = false;
    }
  }, true);
  const resize = new ResizeObserver(() => {
    section.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  resize.observe(section);
  return {
    render,
    hasFocus: () => section.contains(document.activeElement),
    focusUndo: () => section.querySelector<HTMLButtonElement>("button")?.focus(),
  };
}
