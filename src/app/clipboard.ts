/**
 * Put text on the clipboard. Uses the async clipboard where the browser allows
 * it and a hidden text area otherwise, then gives focus back to where it was.
 */
export async function copyTextToClipboard(text: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to the textarea-based fallback.
    }
  }

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  try {
    document.body.append(textarea);
    textarea.select();
    if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
  } finally {
    textarea.remove();
    if (previousFocus?.isConnected) try { previousFocus.focus({ preventScroll: true }); } catch { previousFocus.focus(); }
  }
}
