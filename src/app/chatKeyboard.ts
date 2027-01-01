/** Chromium's keyboard overlay setting is document-wide. Only the chat
 * prompt opts in; search and other editors retain viewport resizing. */
export function initChatKeyboardOverlay() {
  const keyboard = (navigator as Navigator & {
    virtualKeyboard?: { overlaysContent: boolean };
  }).virtualKeyboard;
  if (!keyboard || !navigator.maxTouchPoints || window !== window.top) return;

  const root = document.documentElement;
  root.classList.add("chatKeyboardCapable");
  const syncOverlay = () => {
    const active = document.activeElement?.id === "prompt";
    if (keyboard.overlaysContent !== active) keyboard.overlaysContent = active;
    root.classList.toggle("chatKeyboardOverlay", keyboard.overlaysContent);
  };
  document.addEventListener("focus", syncOverlay, true);
  document.addEventListener("focusout", () => queueMicrotask(syncOverlay));
  syncOverlay();
}
