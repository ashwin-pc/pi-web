import type { ApiClient } from "../app/api.js";
import { focusIfKeyboardFriendly } from "../app/focus.js";
import { capturedTextInsertion, createComposerCapture } from "../composer/composerCapture.js";

/** Reattach capture ownership without rebinding the retained editor's listeners. */
export function createQuoteReplyCapture(options: {
  note: HTMLElement;
  api: ApiClient;
  getSessionId: () => string;
  getRevision: () => number;
  isEditable: () => boolean;
  onError: (message: string) => void;
  onInsert: () => void;
}) {
  const { note } = options;
  const input = note.querySelector<HTMLTextAreaElement>("textarea")!;
  const editor = note.querySelector<HTMLElement>(".quoteFootnoteEditor")!;
  let controls = editor.querySelector<HTMLElement>(".quoteCaptureControls");
  if (!controls) {
    controls = document.createElement("div");
    controls.className = "quoteCaptureControls";
    const actions = document.createElement("div");
    actions.className = "quoteFootnoteActions";
    actions.append(controls, editor.querySelector(".quoteFootnoteConfirm")!, editor.querySelector(".quoteFootnoteRemove")!);
    editor.append(actions);
  }
  return createComposerCapture({
    container: controls, prompt: input, visualHost: editor, api: options.api,
    getSessionId: options.getSessionId, getRevision: options.getRevision,
    onError: options.onError,
    insertText(text, placement, snapshot) {
      if (!options.isEditable() || !note.isConnected) return false;
      const insertion = capturedTextInsertion({ text, placement, snapshot, current: {
        sessionId: options.getSessionId(), revision: options.getRevision(), value: input.value,
        selectionStart: input.selectionStart, selectionEnd: input.selectionEnd,
      } });
      if (!insertion) return false;
      note.classList.remove("saved");
      note.classList.add("editing", "open");
      input.value = insertion.value;
      input.setSelectionRange(insertion.cursor, insertion.cursor);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      focusIfKeyboardFriendly(input, { preventScroll: true });
      options.onInsert();
      return true;
    },
  });
}
