import "../styles/composerSuggestions.css";
import { composerAllowsSuggestions, orderedSuggestions, type Suggestion, type SuggestionMessage } from "./suggestionLogic.js";
import { createSuggestionDismissals } from "./suggestionDismissals.js";
import { createSuggestionLifecycle } from "./suggestionLifecycle.js";
import { createSuggestionView } from "./suggestionView.js";

type Contribution = { key: string };
export function createComposerSuggestions(options: {
  form: HTMLFormElement;
  prompt: HTMLTextAreaElement;
  transcript: HTMLElement;
  headers: () => Record<string, string>;
}) {
  const { prompt } = options;
  const lifecycle = createSuggestionLifecycle();
  // Access storage inside the store's try/catch, including restricted contexts.
  const dismissed = createSuggestionDismissals({
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
  });
  let contributions: Contribution[] = [];
  const answers = new Map<string, Suggestion[]>();
  const pulls = new Map<string, AbortController>();
  let chosen: string | undefined;
  let undoVisible = false;
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  const view = createSuggestionView({
    ...options,
    choose(value) {
      chosen = value;
      prompt.value = value;
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
      if (!matchMedia("(pointer: coarse)").matches) {
        prompt.focus();
        prompt.setSelectionRange(value.length, value.length);
      }
      render();
    },
    dismiss() {
      const restoreFocus = view.hasFocus();
      dismissed.dismiss(lifecycle.sessionId, lifecycle.entryKey);
      undoVisible = true;
      clearTimeout(undoTimer);
      undoTimer = setTimeout(() => { undoVisible = false; render(); }, 5000);
      render();
      if (restoreFocus) view.focusUndo();
    },
    undo() {
      forget();
      render();
    },
  });
  function forget() {
    dismissed.forget(lifecycle.sessionId);
    undoVisible = false;
    clearTimeout(undoTimer);
    chosen = undefined;
  }
  function render() {
    const chips = orderedSuggestions(contributions.map(item => answers.get(item.key) || []));
    const visible = lifecycle.conversation && !!lifecycle.sessionId && lifecycle.loaded && !lifecycle.running
      && composerAllowsSuggestions(prompt.value, chosen)
      && (undoVisible || (!dismissed.has(lifecycle.sessionId, lifecycle.entryKey) && chips.length > 0));
    view.render({ visible, conversation: lifecycle.conversation, loaded: lifecycle.loaded, chips, chosen, undoVisible });
  }
  function apply(effect: { clear: boolean; pull: string[] }) {
    if (effect.clear) {
      for (const controller of pulls.values()) controller.abort();
      pulls.clear();
      answers.clear();
    }
    for (const key of effect.pull) void pull(key);
    render();
  }
  async function pull(key: string) {
    pulls.get(key)?.abort();
    const controller = new AbortController();
    pulls.set(key, controller);
    try {
      const response = await fetch("/api/web-contributions/invoke", {
        method: "POST",
        headers: { ...options.headers(), "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ sessionId: lifecycle.sessionId, slot: "composer-suggestion", key, event: { action: "suggest" } }),
      });
      const data = response.ok ? await response.json() : {};
      if (!controller.signal.aborted && pulls.get(key) === controller) {
        answers.set(key, Array.isArray(data.suggestions) ? data.suggestions.filter((item: Suggestion) => typeof item?.label === "string" && typeof item?.prompt === "string").slice(0, 2) : []);
        render();
      }
    } catch { /* Unavailable sources quietly offer nothing. */ }
    finally { if (pulls.get(key) === controller) pulls.delete(key); }
  }
  prompt.addEventListener("input", () => {
    if (prompt.value !== chosen) chosen = undefined;
    render();
  });
  return {
    show(id: string, isConversation: boolean) {
      const effect = lifecycle.show(id, isConversation);
      if (effect.sessionChanged) {
        contributions = [];
        undoVisible = false;
        chosen = undefined;
        clearTimeout(undoTimer);
      }
      apply(effect);
    },
    transcript(id: string, messages: SuggestionMessage[], afterObservedRun = false) {
      const effect = lifecycle.transcript(id, messages, afterObservedRun);
      if (effect.entryChanged) {
        undoVisible = false;
        clearTimeout(undoTimer);
      }
      apply(effect);
    },
    running(value: boolean) {
      const effect = lifecycle.setRunning(value);
      if (effect.clear) forget();
      apply(effect);
    },
    contributions(next: Contribution[]) {
      contributions = next;
      const keys = new Set(next.map(item => item.key));
      for (const key of answers.keys()) if (!keys.has(key)) answers.delete(key);
      for (const [key, controller] of pulls) {
        if (!keys.has(key)) {
          controller.abort();
          pulls.delete(key);
        }
      }
      apply(lifecycle.contributions([...keys]));
    },
    update(key: string) { apply(lifecycle.update(key)); },
  };
}
