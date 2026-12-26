import type { AppElements } from "./elements.js";
import { focusIfKeyboardFriendly } from "./focus.js";
import { setIcon } from "./icons.js";
import { panelPaneModeQuery } from "../layout/responsive.js";
import type { AppPanelSide, RightPanelManager } from "../layout/rightPanel.js";

/** Set on the body while zen mode is on; `styles/zenMode.css` does the hiding. */
export const zenModeClass = "zenMode";
const storageKey = "pi-web.zen-mode";
/** How long the leave control spells out how to leave after zen mode turns on. */
const announceMs = 2600;
const panelSides: AppPanelSide[] = ["left", "right"];
/** True where the main way in is a finger, which has a pinch and no Esc key. */
const touchFirstQuery = "(pointer: coarse)";

export type ZenModeController = {
  isActive: () => boolean;
  /** False while there is nothing to read: a session with no messages needs its composer. */
  canEnter: () => boolean;
  set: (active: boolean) => void;
  toggle: () => void;
  /** Light the leave control as an inward pinch closes on it: 0 is at rest, 1 is about to leave. */
  showPinchProgress: (fraction: number) => void;
};

function readStored() {
  try { return sessionStorage.getItem(storageKey) === "1"; } catch { return false; }
}

function store(active: boolean) {
  try {
    if (active) sessionStorage.setItem(storageKey, "1");
    else sessionStorage.removeItem(storageKey);
  } catch { /* Zen mode still works for this page load. */ }
}

/**
 * Zen mode leaves only the transcript on screen: the header, the composer and
 * its docks, the session tabs and any side panel are put away until it ends.
 *
 * It is a mode of this browser tab, kept across a reload and across switching
 * sessions. The overview is unaffected (the styles apply to the conversation
 * only), and an empty session ends it, because that view is its composer.
 */
export function createZenMode(options: {
  elements: AppElements;
  rightPanels: RightPanelManager;
}): ZenModeController {
  const { elements, rightPanels } = options;
  const { zenButton, zenExitButton, messagesEl, promptEl, emptyCwdChooserEl } = elements;
  const hintEl = zenExitButton.querySelector<HTMLElement>(".zenExitHint");
  const exitIconEl = zenExitButton.querySelector<HTMLElement>(".zenExitIcon");
  let active = false;
  /** Panels that zen mode closed, to put back when it ends. */
  let closedPanels: Array<{ side: AppPanelSide; id: string }> = [];
  let promptHadFocus = false;
  let announceTimer: number | undefined;

  const canEnter = () => emptyCwdChooserEl.hidden;

  /** Spell out the way back for a moment, beside the control that is always there. */
  function announce() {
    // A touch screen has no Esc; its gesture is the pinch that otherwise steps back to the overview.
    if (hintEl) hintEl.textContent = window.matchMedia(touchFirstQuery).matches ? "Pinch in to leave" : "Esc to leave";
    window.clearTimeout(announceTimer);
    zenExitButton.classList.add("announcing");
    announceTimer = window.setTimeout(() => zenExitButton.classList.remove("announcing"), announceMs);
  }

  function closePanels() {
    closedPanels = panelSides.flatMap((side) => {
      const id = rightPanels.activeId(side);
      return id ? [{ side, id }] : [];
    });
    for (let remaining = panelSides.length; remaining > 0 && rightPanels.activeId(); remaining -= 1) rightPanels.closeActive();
  }

  function restorePanels() {
    const panels = closedPanels;
    closedPanels = [];
    // Below the pane width a panel covers the conversation the user is returning to.
    if (!window.matchMedia(panelPaneModeQuery).matches) return;
    // A panel opened during zen mode is the newer choice; leave its side alone.
    for (const { side, id } of panels) if (!rightPanels.activeId(side)) rightPanels.open(id);
  }

  /**
   * Hiding the header moves the transcript up and hiding the composer makes it
   * taller. Keep the reader's place: the latest message stays in view when they
   * were following it, and otherwise the same line stays under their eyes.
   */
  function keepReadingPlace(change: () => void) {
    const following = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight <= 4;
    const top = messagesEl.getBoundingClientRect().top;
    change();
    if (following) messagesEl.scrollTop = messagesEl.scrollHeight;
    else messagesEl.scrollTop += messagesEl.getBoundingClientRect().top - top;
  }

  function set(next: boolean) {
    if (next === active || (next && !canEnter())) return;
    active = next;
    store(active);
    // The control that was used disappears; carry keyboard focus to the one that takes its place.
    const focusedControl = document.activeElement === zenButton || document.activeElement === zenExitButton;
    if (active) {
      promptHadFocus = document.activeElement === promptEl;
      closePanels();
    }
    keepReadingPlace(() => {
      document.body.classList.toggle(zenModeClass, active);
      zenExitButton.hidden = !active;
      zenButton.setAttribute("aria-pressed", String(active));
    });
    if (active) {
      announce();
      if (focusedControl) zenExitButton.focus({ preventScroll: true });
      return;
    }
    window.clearTimeout(announceTimer);
    zenExitButton.classList.remove("announcing");
    showPinchProgress(0);
    restorePanels();
    // Return the caret only to where it was taken from, so that Z can turn zen mode straight back on.
    if (promptHadFocus) focusIfKeyboardFriendly(promptEl);
    else if (focusedControl) zenButton.focus({ preventScroll: true });
  }

  function showPinchProgress(fraction: number) {
    const pinching = active && fraction > 0;
    zenExitButton.classList.toggle("pinching", pinching);
    if (pinching) zenExitButton.style.setProperty("--zen-pinch", fraction.toFixed(3));
    else zenExitButton.style.removeProperty("--zen-pinch");
  }

  zenButton.addEventListener("click", () => set(!active));
  zenExitButton.addEventListener("click", () => set(false));
  // An empty session shows the new-session view, which is nothing without its composer.
  new MutationObserver(() => { if (active && !canEnter()) set(false); })
    .observe(emptyCwdChooserEl, { attributes: true, attributeFilter: ["hidden"] });

  setIcon(zenButton, "expand");
  if (exitIconEl) setIcon(exitIconEl, "shrink");
  if (readStored()) set(true);

  return {
    isActive: () => active,
    canEnter,
    set,
    toggle: () => set(!active),
    showPinchProgress,
  };
}
