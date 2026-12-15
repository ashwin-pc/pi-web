/**
 * Notices on the page: drawing one, adding one that arrives live, dismissing
 * one, and choosing which to draw when the transcript is rebuilt. The rules
 * for what is kept live in `createNoticeCache`; this adds the elements.
 */
import type { ApiHeaders } from "../app/api.js";
import { createNoticeCache, noticeSegments, type SessionNotice } from "./notices.js";
import { createMessagePresentation } from "./presentation.js";

export type NoticeViewOptions = {
  messagesEl: HTMLElement;
  headers?: ApiHeaders;
  /** The session on screen; a notice for another session is ignored. */
  currentSessionId: () => string;
  /** A notice was appended at the end of the transcript. */
  onAppended: () => void;
  onError: (message: string) => void;
};

export function createNoticeView({ messagesEl, headers, currentSessionId, onAppended, onError }: NoticeViewOptions) {
  const cache = createNoticeCache();

  function remove(noticeId: string, sessionId: string) {
    if (!cache.remove(noticeId, sessionId)) return;
    messagesEl.querySelector(`[data-notice-id="${CSS.escape(noticeId)}"]`)?.remove();
  }

  function dismiss(notice: SessionNotice, button: HTMLButtonElement) {
    const sessionId = cache.sessionId();
    button.disabled = true;
    void fetch("/api/notices/dismiss", { method: "POST", headers: headers?.() ?? { "content-type": "application/json" }, body: JSON.stringify({ sessionId, id: notice.id }) })
      .then(async (response) => { if (!response.ok) throw new Error(await response.text()); })
      .then(() => remove(notice.id, sessionId), (error) => {
        button.disabled = false;
        onError(`Could not dismiss the notice. ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  function element(notice: SessionNotice) {
    const { element: node, body } = createMessagePresentation("system", `notice notice--${notice.kind} notice--${notice.level}`);
    node.dataset.noticeId = notice.id;
    if (notice.kind === "command") body.textContent = `› ${notice.text}`;
    else {
      for (const segment of noticeSegments(notice.text)) {
        if (!segment.href) { body.append(segment.text); continue; }
        const link = document.createElement("a");
        link.href = segment.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = segment.text;
        body.append(link);
      }
      if (notice.level !== "info") node.setAttribute("role", notice.level === "error" ? "alert" : "status");
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "noticeDismiss";
    button.textContent = "×";
    button.title = "Dismiss";
    button.setAttribute("aria-label", notice.kind === "command" ? "Dismiss this command line" : "Dismiss this notice");
    button.addEventListener("click", () => dismiss(notice, button));
    node.append(button);
    return node;
  }

  return {
    element,
    remove,
    clock: cache.clock,
    reconcile: cache.reconcile,
    /** A notice that arrives live. It goes at the end for now; a later rebuild puts it after the entry it names. */
    add(notice: SessionNotice, sessionId: string) {
      if (!sessionId || sessionId !== currentSessionId() || !cache.add(notice, sessionId)) return;
      messagesEl.append(element(notice));
      onAppended();
    },
  };
}
