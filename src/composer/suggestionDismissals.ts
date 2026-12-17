const storageKey = "pi-web-composer-suggestions-dismissed";

export function createSuggestionDismissals(storage: Pick<Storage, "getItem" | "setItem">) {
  let entries = new Map<string, string>();
  try {
    const stored: unknown = JSON.parse(storage.getItem(storageKey) || "[]");
    if (Array.isArray(stored)) {
      entries = new Map(stored.filter((item): item is [string, string] =>
        Array.isArray(item) && item.length === 2 && item.every(value => typeof value === "string")));
    }
  } catch { /* Memory fallback. */ }
  function save() {
    entries = new Map([...entries].slice(-200));
    try { storage.setItem(storageKey, JSON.stringify([...entries])); } catch { /* Memory fallback. */ }
  }
  return {
    has(sessionId: string, entryKey: string) { return entries.get(sessionId) === entryKey; },
    dismiss(sessionId: string, entryKey: string) {
      entries.delete(sessionId);
      entries.set(sessionId, entryKey);
      save();
    },
    forget(sessionId: string) {
      entries.delete(sessionId);
      save();
    },
  };
}
