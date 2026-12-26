import { iconElement } from "../app/icons.js";

/**
 * First-use cues for the overview's touch gestures. A touch screen has no hover hint, so each
 * gesture is named once, in a quiet line above the window strip, until it is used or dismissed.
 */
export type OverviewHint = "drag" | "swipe";
const storageKey = "pi-web.session-overview.hints.v1";
const wording: Record<OverviewHint, string> = {
  drag: "Hold a grip, then drag to a column or a window tab",
  swipe: "Swipe sideways to change window",
};
function seenHints(): string[] {
  try { const value = JSON.parse(localStorage.getItem(storageKey) || "[]"); return Array.isArray(value) ? value.filter(item => typeof item === "string") : []; } catch { return []; }
}
function markSeen(hint: OverviewHint) {
  try { localStorage.setItem(storageKey, JSON.stringify([...new Set([...seenHints(), hint])])); } catch { /* Optional browser-local state. */ }
}

export function createOverviewHints() {
  let line: HTMLElement | undefined;
  let shown: OverviewHint | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A cue that timed out is not offered again until the overview is opened again.
  const expired = new Set<OverviewHint>();
  function show(hint: OverviewHint | undefined) {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined; shown = hint;
    if (hint) timer = setTimeout(() => { if (shown === hint) { expired.add(hint); show(undefined); } }, 12_000);
    render();
  }
  function render() {
    if (!line) return;
    line.hidden = !shown; line.replaceChildren();
    if (!shown) return;
    const hint = shown;
    const text = document.createElement("span"); text.className = "sessionOverviewNoticeText"; text.textContent = wording[hint];
    const dismiss = document.createElement("button"); dismiss.type = "button"; dismiss.className = "sessionOverviewNoticeDismiss";
    dismiss.title = "Dismiss"; dismiss.setAttribute("aria-label", "Dismiss"); dismiss.append(iconElement("x"));
    dismiss.addEventListener("click", () => { markSeen(hint); if (shown === hint) show(undefined); });
    line.append(text, dismiss);
  }
  return {
    /** Draw into this element from now on. The overview rebuilds its DOM and mounts again. */
    mount(element: HTMLElement) { line = element; render(); },
    /** Name this gesture on a touch screen, unless it was used, dismissed or already timed out. */
    offer(hint: OverviewHint | undefined) {
      if (!(navigator.maxTouchPoints > 0) || hint === shown) return;
      if (!hint || expired.has(hint) || seenHints().includes(hint)) { if (shown) show(undefined); return; }
      show(hint);
    },
    /** The gesture was performed, so its cue is no longer needed. */
    used(hint: OverviewHint) { markSeen(hint); if (shown === hint) show(undefined); },
    /** The overview closed. */
    hide() { expired.clear(); show(undefined); },
  };
}
