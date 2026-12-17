import { newestEntryKey, type SuggestionMessage } from "./suggestionLogic.js";

type Effect = { pull: string[]; clear: boolean; sessionChanged?: boolean; entryChanged?: boolean };

/** Source scheduling is independent of DOM, network requests, and suggestion policy. */
export function createSuggestionLifecycle() {
  let sessionId = "";
  let loaded = false;
  let running = false;
  let conversation = true;
  let entryKey = "";
  let sources: string[] = [];
  const pending = new Set<string>();

  function effect(clear = false): Effect {
    const pull = loaded && !running && conversation ? [...pending] : [];
    for (const key of pull) pending.delete(key);
    return { pull, clear };
  }
  function refreshAll() {
    for (const key of sources) pending.add(key);
  }
  return {
    get sessionId() { return sessionId; },
    get entryKey() { return entryKey; },
    get loaded() { return loaded; },
    get running() { return running; },
    get conversation() { return conversation; },
    show(id: string, isConversation: boolean): Effect {
      const sessionChanged = sessionId !== id;
      const reopened = !conversation && isConversation;
      conversation = isConversation;
      if (sessionChanged) {
        sessionId = id;
        loaded = false;
        running = false;
        entryKey = "";
        sources = [];
        pending.clear();
      } else if (reopened && loaded) {
        refreshAll();
      }
      return { ...effect(sessionChanged), sessionChanged };
    },
    transcript(id: string, messages: SuggestionMessage[], afterObservedRun = false): Effect {
      if (id !== sessionId) return { pull: [], clear: false };
      const key = newestEntryKey(messages);
      const entryChanged = key !== entryKey;
      const fresh = !loaded || (entryChanged && !running && !afterObservedRun);
      entryKey = key;
      loaded = true;
      if (fresh) refreshAll();
      return { ...effect(fresh), entryChanged };
    },
    setRunning(value: boolean): Effect {
      if (value === running) return effect();
      running = value;
      if (value) pending.clear();
      return effect(value);
    },
    contributions(keys: string[]): Effect {
      const previous = new Set(sources);
      sources = keys;
      for (const key of pending) if (!sources.includes(key)) pending.delete(key);
      for (const key of sources) if (!previous.has(key)) pending.add(key);
      return effect();
    },
    update(key: string): Effect {
      if (sources.includes(key)) pending.add(key);
      return effect();
    },
  };
}
