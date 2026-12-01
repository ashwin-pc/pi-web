/**
 * Structured session references contributed by extensions.
 *
 * Any extension-provided `details` payload (custom messages, tool results) may
 * reference other sessions so pi-web can render links to them. The contract is
 * deliberately explicit and generic: a reference LIST (`sessionRefs`, `sessions`
 * or `workers`) means "surface links to these sessions". A bare `sessionId`
 * field is treated as incidental metadata, not a link request, so tools that
 * merely echo the session they acted on do not sprout chips.
 *
 * Core stays generic here: no extension or tool name is special-cased.
 */

import type { SessionRef } from "../../server/shared/sessionRefs.js";
export { sessionRefsFromDetails, maxSessionRefs, maxSessionRefLabel, type SessionRef } from "../../server/shared/sessionRefs.js";

/** Shared presentation for a session-reference chip. */
export function sessionRefChipText(ref: SessionRef): string {
  const icon = ref.status === "error" ? "⚠" : ref.status === "aborted" ? "⏹" : "↗";
  return `${icon} ${ref.name || ref.sessionId.slice(-8)}`;
}

export function sessionRefChipClass(ref: SessionRef): string {
  return `customCardSessionChip${ref.status === "error" ? " status-error" : ref.status === "aborted" ? " status-aborted" : ""}`;
}

export function sessionRefHref(ref: SessionRef): string {
  return `/?sessionId=${encodeURIComponent(ref.sessionId)}`;
}

/**
 * Build a chip linking to a referenced session.
 *
 * The chip is a real anchor, so middle-click / cmd-click / "open in new tab" and
 * keyboard activation all behave normally. When an in-app opener is supplied, a
 * plain left click switches session in place instead of reloading the whole app —
 * a full document navigation costs a complete app restart (state, models and
 * transcript refetch) for what should be an instant switch.
 */
export function createSessionRefPresentation(ref: SessionRef, readonly = true): HTMLSpanElement | HTMLAnchorElement {
  const chip = document.createElement(readonly ? "span" : "a");
  chip.className = sessionRefChipClass(ref); chip.textContent = sessionRefChipText(ref);
  if (chip instanceof HTMLAnchorElement) { chip.href = sessionRefHref(ref); chip.title = `Open session ${ref.sessionId}`; }
  return chip;
}

export function createSessionRefChip(
  ref: SessionRef,
  options: { className?: string; openSession?: (sessionId: string) => void } = {},
): HTMLAnchorElement {
  const chip = createSessionRefPresentation(ref, false) as HTMLAnchorElement;
  if (options.className) chip.className = options.className;
  const { openSession } = options;
  if (openSession) {
    chip.addEventListener("click", (event) => {
      // Leave modified clicks and non-primary buttons to the browser.
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      openSession(ref.sessionId);
    });
  }
  return chip;
}
