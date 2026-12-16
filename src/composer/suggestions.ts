import "../styles/composerSuggestions.css";
import { catchUpSuggestion, composerAllowsSuggestions, newestEntryKey, orderedSuggestions, type Suggestion, type SuggestionMessage } from "./suggestionLogic.js";

type Contribution = { key: string };
const storageKey = "pi-web-composer-suggestions-dismissed";
export function createComposerSuggestions(options: {
  form: HTMLFormElement; prompt: HTMLTextAreaElement; transcript: HTMLElement;
  headers: () => Record<string, string>; getHours: () => number;
}) {
  const { form, prompt, transcript } = options;
  const section = document.createElement("section");
  section.id = "composerSuggestions";
  section.hidden = true;
  section.setAttribute("aria-label", "Suggested prompts");
  form.before(section);
  let sessionId = "", loaded = false, running = false, conversation = true;
  let messages: SuggestionMessage[] = [], entryKey = "", chosen: string | undefined;
  let runTimestamp = 0;
  let contributions: Contribution[] = [];
  const answers = new Map<string, Suggestion[]>(), pulls = new Map<string, AbortController>(), pending = new Set<string>();
  let dismissed = new Map<string, string>();
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) || "[]");
    if (Array.isArray(stored)) dismissed = new Map(stored.filter((item): item is [string, string] => Array.isArray(item) && item.length === 2 && item.every(value => typeof value === "string")));
  } catch { /* Memory fallback. */ }
  let undoTimer: ReturnType<typeof setTimeout> | undefined, undoVisible = false;
  function save() {
    dismissed = new Map([...dismissed].slice(-200));
    try { localStorage.setItem(storageKey, JSON.stringify([...dismissed])); } catch { /* Memory fallback. */ }
  }
  function cancel() { for (const pull of pulls.values()) pull.abort(); pulls.clear(); }
  function forget() { dismissed.delete(sessionId); save(); undoVisible = false; clearTimeout(undoTimer); chosen = undefined; }
  function edges() {
    const row = section.querySelector<HTMLElement>(".composerSuggestionChips");
    if (!row) return;
    section.classList.toggle("fadeStart", row.scrollLeft > 1);
    section.classList.toggle("fadeEnd", row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
  }
  function render() {
    const focused = document.activeElement;
    const restoreFocus = focused instanceof HTMLElement && section.contains(focused);
    const focusKey = restoreFocus ? focused.dataset.suggestionFocus : undefined;
    const following = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 48;
    const chips = orderedSuggestions(catchUpSuggestion(messages, options.getHours()), contributions.map(item => answers.get(item.key) || []));
    const visible = conversation && !!sessionId && loaded && !running && composerAllowsSuggestions(prompt.value, chosen)
      && (undoVisible || (dismissed.get(sessionId) !== entryKey && chips.length > 0));
    section.hidden = !visible;
    section.inert = !conversation;
    section.replaceChildren();
    if (visible && undoVisible) {
      const label = document.createElement("span"); label.textContent = "Hidden until this session changes";
      const undo = document.createElement("button"); undo.type = "button"; undo.textContent = "Undo";
      undo.dataset.suggestionFocus = "undo";
      undo.onclick = () => { forget(); render(); };
      section.append(label, undo);
    } else if (visible) {
      const row = document.createElement("div"); row.className = "composerSuggestionChips";
      for (const chip of chips) {
        const button = document.createElement("button"); button.type = "button";
        button.className = "composerSuggestionChip"; button.textContent = chip.label; button.title = chip.label;
        button.dataset.suggestionFocus = `chip:${chip.prompt}`;
        button.setAttribute("aria-pressed", String(chosen === chip.prompt));
        button.onclick = () => {
          if (suppressClick) { suppressClick = false; return; }
          chosen = chip.prompt; prompt.value = chip.prompt;
          prompt.dispatchEvent(new Event("input", { bubbles: true }));
          if (!matchMedia("(pointer: coarse)").matches) { prompt.focus(); prompt.setSelectionRange(prompt.value.length, prompt.value.length); }
          render();
        };
        row.append(button);
      }
      const close = document.createElement("button"); close.type = "button"; close.className = "composerSuggestionsClose";
      close.textContent = "×"; close.setAttribute("aria-label", "Hide suggestions"); close.onclick = dismiss;
      close.dataset.suggestionFocus = "close";
      row.addEventListener("scroll", edges); section.append(row, close);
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
      edges();
      if (following) transcript.scrollTop = transcript.scrollHeight;
    });
  }
  function dismiss() {
    const restoreFocus = section.contains(document.activeElement);
    dismissed.delete(sessionId); dismissed.set(sessionId, entryKey); save(); undoVisible = true;
    clearTimeout(undoTimer); undoTimer = setTimeout(() => { undoVisible = false; render(); }, 5000);
    render(); if (restoreFocus) section.querySelector<HTMLButtonElement>("button")?.focus();
  }
  async function pull(key: string) {
    if (!loaded || running || !conversation) { pending.add(key); return; }
    pending.delete(key); pulls.get(key)?.abort();
    const controller = new AbortController(); pulls.set(key, controller);
    try {
      const response = await fetch("/api/web-contributions/invoke", {
        method: "POST", headers: { ...options.headers(), "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ sessionId, slot: "composer-suggestion", key, event: { action: "suggest" } }),
      });
      const data = response.ok ? await response.json() : {};
      if (!controller.signal.aborted && pulls.get(key) === controller) {
        answers.set(key, Array.isArray(data.suggestions) ? data.suggestions.filter((item: Suggestion) => typeof item?.label === "string" && typeof item?.prompt === "string").slice(0, 2) : []);
        render();
      }
    } catch { /* Unavailable sources quietly offer nothing. */ }
    finally { if (pulls.get(key) === controller) pulls.delete(key); }
  }
  prompt.addEventListener("input", () => { if (prompt.value !== chosen) chosen = undefined; render(); });
  section.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); dismiss(); } });
  let swipe: { x: number; y: number; active: boolean; abandoned: boolean; delta: number } | undefined;
  let suppressClick = false;
  section.addEventListener("pointerdown", event => {
    if (event.pointerType !== "touch") return;
    suppressClick = false; swipe = { x: event.clientX, y: event.clientY, active: false, abandoned: false, delta: 0 };
  });
  section.addEventListener("pointermove", event => {
    if (!swipe || swipe.abandoned) return;
    const dx = Math.abs(event.clientX - swipe.x), dy = event.clientY - swipe.y;
    if (dx > 8 && dx >= Math.abs(dy)) { swipe.abandoned = true; return; }
    swipe.delta = dy;
    if (dy > 6) {
      swipe.active = true; suppressClick = true;
      try { section.setPointerCapture(event.pointerId); } catch { /* Synthetic or cancelled pointer. */ }
    }
  });
  section.addEventListener("pointerup", event => {
    if (swipe) {
      const dx = Math.abs(event.clientX - swipe.x), dy = event.clientY - swipe.y;
      if (dx > 8 && dx >= Math.abs(dy)) swipe.abandoned = true;
      if (dy > 6 && !swipe.abandoned) suppressClick = true;
      if (!swipe.abandoned && dy >= 22) dismiss();
    }
    swipe = undefined;
  });
  section.addEventListener("pointercancel", () => { swipe = undefined; });
  section.addEventListener("click", event => { if (suppressClick) { event.preventDefault(); event.stopImmediatePropagation(); suppressClick = false; } }, true);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) render(); });
  const resize = new ResizeObserver(() => { section.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" }); edges(); });
  resize.observe(section);
  return {
    refresh: render,
    show(id: string, isConversation: boolean) {
      const reopened = !conversation && isConversation;
      conversation = isConversation;
      if (sessionId !== id) {
        cancel(); sessionId = id; loaded = false; running = false; messages = []; entryKey = ""; chosen = undefined;
        answers.clear(); pending.clear(); contributions = []; undoVisible = false; runTimestamp = 0; clearTimeout(undoTimer);
      } else if (reopened && loaded && !running) {
        for (const source of contributions) void pull(source.key);
      }
      render();
    },
    transcript(id: string, next: SuggestionMessage[], afterObservedRun = false) {
      if (id !== sessionId) return;
      const key = newestEntryKey(next), fresh = !loaded || (key !== entryKey && !running && !afterObservedRun);
      if (!running && key !== entryKey && !afterObservedRun) runTimestamp = 0;
      // Only the reconciliation requested by the completed turn belongs to it.
      // A later unrelated reload must not consume a lingering suppression flag.
      if (runTimestamp && (afterObservedRun || key === entryKey)) {
        next = next.length ? [...next.slice(0, -1), { ...next.at(-1), timestamp: runTimestamp }] : next;
      }
      if (key !== entryKey) { undoVisible = false; clearTimeout(undoTimer); }
      messages = next; entryKey = key; loaded = true;
      if (fresh && !running) { answers.clear(); cancel(); for (const source of contributions) void pull(source.key); }
      render();
    },
    running(value: boolean) {
      if (value === running) return;
      running = value;
      if (value) { cancel(); answers.clear(); pending.clear(); forget(); }
      else {
        runTimestamp = Date.now();
        if (messages.length) messages = [...messages.slice(0, -1), { ...messages.at(-1), timestamp: runTimestamp }];
        for (const key of [...pending]) void pull(key);
      }
      render();
    },
    contributions(next: Contribution[]) {
      const previous = new Set(contributions.map(item => item.key)); contributions = next;
      for (const key of answers.keys()) if (!next.some(item => item.key === key)) answers.delete(key);
      for (const [key, controller] of pulls) if (!next.some(item => item.key === key)) { controller.abort(); pulls.delete(key); }
      for (const key of pending) if (!next.some(item => item.key === key)) pending.delete(key);
      for (const item of next) if (!previous.has(item.key)) void pull(item.key);
      render();
    },
    update(key: string) { if (contributions.some(item => item.key === key)) void pull(key); },
  };
}
