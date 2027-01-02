import type { AppState, FileAttachment } from "../app/types.js";
import type { SessionDraftStore } from "../drafts/sessionDraftStore.js";
import { PromptSubmissionError } from "../drafts/sendRecovery.js";

/** First-send recovery is durable, session-owned, and never automatically replayed. */
export function createPendingSubmission(options: {
  drafts: SessionDraftStore;
  receipt: (sessionId: string) => AppState["sessionsById"][string]["creationSubmission"];
  prompt: () => { sessionId: string; text: string };
  clearPrompt: () => void;
  messageId: () => string;
  confirm?: (sessionId: string, text: string, quoteIds: number[]) => void;
}) {
  const { drafts, receipt } = options;

  // A switch back to a session is not a reload: this page still owns the POST.
  const inFlight = new Set<string>();

  // A receipt and the HTTP response can arrive in either order, including
  // while another session owns the editor. Settle only the matching snapshot.
  function complete(sessionId: string, id: string, outcome: "accepted" | "rejected") {
    const draft = drafts.get(sessionId), pending = draft.pendingSubmission;
    if (pending?.id !== id) return;
    const prompt = options.prompt();
    const current = prompt.sessionId === sessionId;
    const clearRecovered = outcome === "accepted" && pending.restored && draft.text === pending.text
      && (!current || prompt.text === pending.text);
    drafts.update(sessionId, {
      pendingSubmission: undefined,
      ...(clearRecovered ? {
        text: "",
        attachments: draft.attachments.filter(({ id }) => !pending.attachments?.some((item) => item.id === id)),
      } : {}),
    }, true);
    if (clearRecovered && current) options.clearPrompt();
    return pending;
  }

  function reconcile() {
    const { sessionId } = options.prompt();
    if (!sessionId) return;
    const submission = receipt(sessionId);
    if (submission?.status !== "accepted") return;
    const pending = complete(sessionId, submission.id, "accepted");
    if (pending) options.confirm?.(sessionId, pending.text, pending.quoteIds || []);
  }

  function persistText(sessionId: string, text: string, immediate: boolean) {
    const pending = drafts.get(sessionId).pendingSubmission;
    drafts.update(sessionId, { text, ...(pending?.restored ? { pendingSubmission: { ...pending, restored: false } } : {}) }, immediate);
  }

  function restore(sessionId: string) {
    const draft = drafts.get(sessionId);
    const pending = draft.pendingSubmission;
    const accepted = receipt(sessionId);
    if (pending && !inFlight.has(pending.id) && !draft.text && !(accepted?.id === pending.id && accepted.status === "accepted")) {
      const attachments = [...(pending.attachments || []), ...draft.attachments.filter(({ id }) => !pending.attachments?.some((attachment) => attachment.id === id))];
      drafts.update(sessionId, { text: pending.text, attachments, pendingSubmission: { ...pending, restored: true } }, true);
      return drafts.get(sessionId);
    }
    return draft;
  }

  function begin(sessionId: string, text: string, creationRevision: number | undefined, attachments: FileAttachment[] = [], quoteIds: number[] = []) {
    if (creationRevision === undefined) return options.messageId();
    const recovery = drafts.get(sessionId).pendingSubmission;
    const unchanged = recovery?.restored && recovery.text === text
      && JSON.stringify((recovery.attachments || []).map(({ id }) => id)) === JSON.stringify(attachments.map(({ id }) => id))
      && JSON.stringify(recovery.quoteIds || []) === JSON.stringify(quoteIds);
    const id = unchanged ? recovery.id : options.messageId();
    drafts.update(sessionId, { pendingSubmission: { id, text, attachments, quoteIds, restored: false } }, true);
    return id;
  }

  function accepted(sessionId: string, id: string, creationRevision: number | undefined) {
    const submission = receipt(sessionId);
    if (creationRevision === undefined || submission?.id !== id || submission.status !== "accepted") return false;
    complete(sessionId, id, "accepted");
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

  async function submit(sessionId: string, id: string, post: () => Promise<Response>) {
    inFlight.add(id);
    try {
      const response = await post();
      if (!response.ok) {
        const error = new PromptSubmissionError(await response.text());
        if (error.notSubmitted) complete(sessionId, id, "rejected");
        throw error;
      }
      complete(sessionId, id, "accepted");
    } finally {
      inFlight.delete(id);
    }
  }

  return { reconcile, persistText, restore, begin, complete, accepted, recover, submit };
}
