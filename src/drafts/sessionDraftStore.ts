import type { FileAttachment } from "../app/types.js";

export type StoredQuoteDraft = {
  id: number;
  quote: string;
  question: string;
  editing?: boolean;
  sourceMessageId?: string;
  startOffset: number;
  endOffset: number;
};

export type EditTarget = import('../../server/session/views.js').EditTarget;

export type SessionDraft = {
  editing?: { target: EditTarget; previousText: string; error?: string };
  /** Recovery only; never automatically submitted. */
  pendingSubmission?: { id: string; text: string; restored?: boolean };
  text: string;
  attachments: FileAttachment[];
  quoteReplies: StoredQuoteDraft[];
};

type StoredState = { version: 1; sessions: Record<string, Partial<SessionDraft>> };

const storageKey = "pi-web-session-drafts-v1";
/** Debounce window for non-immediate updates; e2e tests stretch this exact value. */
export const sessionDraftPersistDelayMs = 120;
const legacyTextKey = "pi-web-composer-draft";
const legacyAttachmentsKey = "pi-web-composer-attachments-v1";
const legacyQuotesKey = "pi-web-quote-reply-drafts-v1";
const emptyDraft = (): SessionDraft => ({ text: "", attachments: [], quoteReplies: [] });

function validAttachment(item: unknown): item is FileAttachment {
  if (!item || typeof item !== "object") return false;
  const value = item as Partial<FileAttachment>;
  return typeof value.id === "string" && typeof value.name === "string"
    && typeof value.mediaType === "string" && typeof value.bytes === "number"
    && typeof value.path === "string" && typeof value.contentUrl === "string";
}

function validQuote(item: unknown): item is StoredQuoteDraft {
  if (!item || typeof item !== "object") return false;
  const value = item as Partial<StoredQuoteDraft>;
  return Number.isSafeInteger(value.id) && typeof value.quote === "string"
    && typeof value.question === "string"
    && (value.editing === undefined || typeof value.editing === "boolean")
    && (value.sourceMessageId === undefined || typeof value.sourceMessageId === "string")
    && Number.isSafeInteger(value.startOffset) && Number.isSafeInteger(value.endOffset);
}

export type SessionDraftStore = ReturnType<typeof createSessionDraftStore>;

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const editStorageKey = "pi-web-staged-edits-v1";
function tabStorage(): DraftStorage | undefined {
  try { return typeof sessionStorage === "undefined" ? undefined : sessionStorage; } catch { return undefined; }
}

export function createSessionDraftStore(storage: DraftStorage = localStorage, editStorage: DraftStorage | undefined = tabStorage()) {
  const sessions = new Map<string, SessionDraft>();
  // Only staged edits are tab-local. Ordinary drafts retain their shared storage.
  const edits = new Map<string, { text: string; editing: NonNullable<SessionDraft["editing"]> }>();
  function persistEdits() {
    try { editStorage?.setItem(editStorageKey, JSON.stringify(Object.fromEntries(edits))); } catch { /* In-memory ownership remains safe when storage is unavailable. */ }
  }
  const dirtyFields = new Map<string, Set<keyof SessionDraft>>();
  let timer: number | undefined;
  let storageAvailable = true;
  let initialSessionAttached = false;
  let malformedStoredState: string | undefined;
  /** The last record parsed by get(), so checking every tab for a draft parses it once. */
  let parsedState: { raw: string | null; value: Partial<StoredState> | null } | undefined;
  /** Called with the session whose draft changed, or undefined when another browser tab wrote drafts. */
  let changeListener: ((sessionId?: string) => void) | undefined;
  const malformedLegacy = new Map<string, string>();
  const migratedLegacy = new Set<string>();
  const legacyText = safeGet(legacyTextKey);

  function safeGet(key: string) {
    try { return storage.getItem(key); } catch { storageAvailable = false; return null; }
  }

  // Shared storage is never an authority for destructive send mode.
  function normalize(value: Partial<SessionDraft> | undefined, allowEdit = false): SessionDraft {
    return {
      ...(allowEdit && value?.editing && typeof value.editing.target?.sessionId === "string" && typeof value.editing.target.reference === "string" && typeof value.editing.previousText === "string" ? { editing: value.editing } : {}),
      text: typeof value?.text === "string" ? value.text : "",
      attachments: Array.isArray(value?.attachments) ? value.attachments.filter(validAttachment) : [],
      quoteReplies: Array.isArray(value?.quoteReplies) ? value.quoteReplies.filter(validQuote) : [],
      ...(value?.pendingSubmission && typeof value.pendingSubmission.id === 'string' && value.pendingSubmission.id.length <= 128 && typeof value.pendingSubmission.text === 'string' ? { pendingSubmission: { id: value.pendingSubmission.id, text: value.pendingSubmission.text, restored: value.pendingSubmission.restored === true } } : {}),
    };
  }

  const initialStoredState = safeGet(storageKey);
  try {
    if (initialStoredState) {
      const parsed = JSON.parse(initialStoredState) as Partial<StoredState>;
      if (parsed.version === 1 && parsed.sessions && typeof parsed.sessions === "object") {
        for (const [id, draft] of Object.entries(parsed.sessions)) if (id) sessions.set(id, normalize(draft));
      } else malformedStoredState = initialStoredState;
    }
  } catch { malformedStoredState = initialStoredState || undefined; }

  try {
    const saved: unknown = JSON.parse(editStorage?.getItem(editStorageKey) || "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      for (const [id, value] of Object.entries(saved)) {
        const draft = normalize(value, true);
        if (id && draft.editing?.target.sessionId === id) edits.set(id, { text: draft.text, editing: draft.editing });
      }
    }
  } catch { /* Keep serving in-memory edits. */ }

  // Session-owned legacy records can be imported immediately. The old global
  // text is deliberately attached only when the initial active session is known.
  const legacyQuotes = safeGet(legacyQuotesKey);
  try {
    const parsed: unknown = JSON.parse(legacyQuotes || "{}");
    const entries = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? Object.entries(parsed as Record<string, unknown>)
      : undefined;
    const valid = entries?.every(([id, quotes]) => Boolean(id) && Array.isArray(quotes) && quotes.every(validQuote));
    if (!entries || !valid) {
      if (legacyQuotes) malformedLegacy.set(legacyQuotesKey, legacyQuotes);
    } else {
      for (const [id, value] of entries) {
        const quotes = value as StoredQuoteDraft[];
        const draft = sessions.get(id) || emptyDraft();
        if (!draft.quoteReplies.length) draft.quoteReplies = quotes;
        sessions.set(id, draft);
        const fields = dirtyFields.get(id) || new Set<keyof SessionDraft>();
        fields.add("quoteReplies");
        dirtyFields.set(id, fields);
      }
      if (legacyQuotes) migratedLegacy.add(legacyQuotesKey);
    }
  } catch { if (legacyQuotes) malformedLegacy.set(legacyQuotesKey, legacyQuotes); }
  const legacyAttachments = safeGet(legacyAttachmentsKey);
  try {
    const parsed = JSON.parse(legacyAttachments || "null") as { sessionId?: unknown; attachments?: unknown } | null;
    if (parsed && typeof parsed.sessionId === "string" && parsed.sessionId && Array.isArray(parsed.attachments) && parsed.attachments.every(validAttachment)) {
      const draft = sessions.get(parsed.sessionId) || emptyDraft();
      if (!draft.attachments.length) draft.attachments = parsed.attachments;
      sessions.set(parsed.sessionId, draft);
      const fields = dirtyFields.get(parsed.sessionId) || new Set<keyof SessionDraft>();
      fields.add("attachments");
      dirtyFields.set(parsed.sessionId, fields);
      migratedLegacy.add(legacyAttachmentsKey);
    } else if (legacyAttachments) malformedLegacy.set(legacyAttachmentsKey, legacyAttachments);
  } catch { if (legacyAttachments) malformedLegacy.set(legacyAttachmentsKey, legacyAttachments); }

  function attachInitialSession(sessionId: string) {
    if (initialSessionAttached || !sessionId) return;
    initialSessionAttached = true;
    if (legacyText) {
      const draft = sessions.get(sessionId) || emptyDraft();
      if (!draft.text && !draft.pendingSubmission) draft.text = legacyText;
      sessions.set(sessionId, draft);
      const fields = dirtyFields.get(sessionId) || new Set<keyof SessionDraft>();
      fields.add("text");
      dirtyFields.set(sessionId, fields);
      migratedLegacy.add(legacyTextKey);
    }
    flush();
  }

  function get(sessionId: string): SessionDraft {
    if (!dirtyFields.has(sessionId) && storageAvailable && !malformedStoredState) {
      try {
        const raw = storage.getItem(storageKey);
        if (!parsedState || parsedState.raw !== raw) parsedState = { raw, value: JSON.parse(raw || "null") as Partial<StoredState> | null };
        const latest = parsedState.value;
        if (latest?.version === 1 && latest.sessions && typeof latest.sessions === "object") {
          const external = latest.sessions[sessionId];
          if (external) sessions.set(sessionId, normalize(external));
          // Empty drafts are not stored, so a missing record was sent or cleared in another tab.
          else sessions.delete(sessionId);
        }
      } catch { /* Keep serving the in-memory store. */ }
    }
    return { ...normalize(sessions.get(sessionId)), ...edits.get(sessionId) };
  }

  function update(sessionId: string, patch: Partial<SessionDraft>, immediate = false) {
    if (!sessionId) return;
    const current = normalize({ ...get(sessionId), ...patch }, true);
    if (current.editing) {
      edits.set(sessionId, { text: current.text, editing: current.editing });
      if ("text" in patch || "editing" in patch) persistEdits();
    } else if (edits.delete(sessionId)) persistEdits();
    sessions.set(sessionId, current);
    const fields = dirtyFields.get(sessionId) || new Set<keyof SessionDraft>();
    for (const field of Object.keys(patch) as Array<keyof SessionDraft>) fields.add(field);
    dirtyFields.set(sessionId, fields);
    if (immediate) flush(); else schedule();
    changeListener?.(sessionId);
  }

  function discard(sessionId: string, fields: Array<keyof SessionDraft> = ["text", "attachments", "quoteReplies"]) {
    if (!sessionId) return;
    const draft = get(sessionId);
    for (const field of fields) {
      if (field === "text") draft.text = "";
      else if (field === 'pendingSubmission') delete draft.pendingSubmission;
      else if (field === 'editing') delete draft.editing;
      else draft[field] = [];
    }
    const patch: Partial<SessionDraft> = {};
    for (const field of fields) Object.assign(patch, { [field]: draft[field] });
    update(sessionId, patch, true);
  }

  function schedule() {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = window.setTimeout(flush, sessionDraftPersistDelayMs);
  }

  function flush() {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    if (!storageAvailable) return;
    try {
      // Retain sessions written by another tab since this store was created;
      // explicitly-owned in-memory updates win for the sessions they touched.
      const latest = malformedStoredState
        ? null
        : JSON.parse(storage.getItem(storageKey) || "null") as Partial<StoredState> | null;
      const external = latest?.version === 1 && latest.sessions && typeof latest.sessions === "object" ? latest.sessions : {};
      const record: Record<string, Partial<SessionDraft>> = { ...external };
      for (const [id, fields] of dirtyFields) {
        const current = sessions.get(id)!;
        const merged = normalize(external[id]);
        for (const field of fields) {
          if (field === "text") { if (!current.editing) merged.text = current.text; }
          else if (field === "attachments") merged.attachments = current.attachments;
          else if (field === 'pendingSubmission') { if (current.pendingSubmission) merged.pendingSubmission = current.pendingSubmission; else delete merged.pendingSubmission; }
          else if (field === "quoteReplies") merged.quoteReplies = current.quoteReplies;
        }
        // Drop fully-empty drafts so sent/discarded sessions do not accumulate forever.
        if (!merged.text && !merged.attachments.length && !merged.quoteReplies.length && !merged.pendingSubmission) delete record[id];
        else record[id] = merged;
      }
      if (malformedStoredState) {
        storage.setItem(`${storageKey}-malformed-backup`, malformedStoredState);
        malformedStoredState = undefined;
      }
      storage.setItem(storageKey, JSON.stringify({ version: 1, sessions: record } satisfies StoredState));
      dirtyFields.clear();
      for (const [key, raw] of malformedLegacy) storage.setItem(`${key}-malformed-backup`, raw);
      for (const key of migratedLegacy) storage.removeItem(key);
      malformedLegacy.clear();
      migratedLegacy.clear();
    } catch { storageAvailable = false; }
  }

  window.addEventListener("pagehide", flush);
  function stageEdit(sessionId: string, target: EditTarget, text: string) {
    if (target.sessionId !== sessionId) throw new Error("This edit belongs to another session.");
    const previous = get(sessionId);
    update(sessionId, { text, editing: { target, previousText: previous.editing?.previousText ?? previous.text } }, true);
  }
  function cancelEdit(sessionId: string) {
    const editing = get(sessionId).editing;
    if (editing) update(sessionId, { text: editing.previousText, editing: undefined }, true);
  }
  // Fires only for writes made by other tabs. A null key means storage was cleared.
  window.addEventListener("storage", (event) => {
    if (event.key === storageKey || event.key === null) changeListener?.();
  });
  return { attachInitialSession, get, update, discard, flush, stageEdit, cancelEdit, onChange(listener: (sessionId?: string) => void) { changeListener = listener; } };
}
