import type { AppState, FileAttachment } from "../app/types.js";
import type { SessionDraftStore } from "../drafts/sessionDraftStore.js";

/** First-send recovery is durable, session-owned, and never automatically replayed. */
export function createPendingSubmission(options: {
  drafts: SessionDraftStore;
  receipt: (sessionId: string) => AppState["sessionsById"][string]["creationSubmission"];
  prompt: () => { sessionId: string; text: string };
  clearPrompt: () => void;
  messageId: () => string;
}) {
  const { drafts, receipt } = options;

  function reconcile() {
    const prompt = options.prompt();
    if (!prompt.sessionId) return;
    const draft = drafts.get(prompt.sessionId), pending = draft.pendingSubmission;
    const accepted = receipt(prompt.sessionId);
    if (!pending || accepted?.id !== pending.id || accepted.status !== "accepted") return;
    const clearRecovered = pending.restored && draft.text === pending.text && prompt.text === pending.text;
    drafts.update(prompt.sessionId, { pendingSubmission: undefined, ...(clearRecovered ? { text: "" } : {}) }, true);
    if (clearRecovered) options.clearPrompt();
  }

  function persistText(sessionId: string, text: string, immediate: boolean) {
    const pending = drafts.get(sessionId).pendingSubmission;
    drafts.update(sessionId, { text, ...(pending?.restored ? { pendingSubmission: { ...pending, restored: false } } : {}) }, immediate);
  }

  function restore(sessionId: string) {
    const draft = drafts.get(sessionId);
    if (draft.pendingSubmission && !draft.text && receipt(sessionId)?.status !== "accepted") {
      drafts.update(sessionId, { text: draft.pendingSubmission.text, pendingSubmission: { ...draft.pendingSubmission, restored: true } }, true);
      return drafts.get(sessionId);
    }
    return draft;
  }

  function begin(sessionId: string, text: string, creationRevision: number | undefined) {
    const recovery = drafts.get(sessionId).pendingSubmission;
    const id = creationRevision !== undefined && recovery?.restored && recovery.text === text ? recovery.id : options.messageId();
    if (creationRevision !== undefined) drafts.update(sessionId, { pendingSubmission: { id, text, restored: false } }, true);
    return id;
  }

  function complete(sessionId: string, id: string) {
    if (drafts.get(sessionId).pendingSubmission?.id === id) drafts.update(sessionId, { pendingSubmission: undefined }, true);
  }

  function accepted(sessionId: string, id: string, creationRevision: number | undefined) {
    const submission = receipt(sessionId);
    if (creationRevision === undefined || submission?.id !== id || submission.status !== "accepted") return false;
    drafts.update(sessionId, { pendingSubmission: undefined }, true);
    return true;
  }

  function recover(sessionId: string, id: string, text: string, attachments: FileAttachment[]) {
    const failedDraft = drafts.get(sessionId);
    if (failedDraft.pendingSubmission?.id === id && !failedDraft.text) {
      drafts.update(sessionId, { pendingSubmission: { ...failedDraft.pendingSubmission, restored: true } }, true);
    }
    const restoredAttachments = [...attachments, ...failedDraft.attachments.filter((attachment) => !attachments.some(({ id }) => id === attachment.id))];
    drafts.update(sessionId, { text: failedDraft.text || text, attachments: restoredAttachments }, true);
    return restoredAttachments;
  }

  return { reconcile, persistText, restore, begin, complete, accepted, recover };
}
