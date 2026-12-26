import type { AppElements } from "./elements.js";
import { focusIfKeyboardFriendly } from "./focus.js";
import { setIcon } from "./icons.js";
import { keycaps } from "./shortcutHelp.js";
import { isEditableTarget } from "./shortcuts.js";
import { panelPaneModeQuery } from "../layout/responsive.js";
import type { AppPanelSide, RightPanelManager } from "../layout/rightPanel.js";

/** Set on the body while zen mode is on; `styles/zenMode.css` does the hiding. */
export const zenModeClass = "zenMode";
const storageKey = "pi-web.zen-mode";
/** How long the leave control spells out how to leave after zen mode turns on. */
const announceMs = 4000;
/** How long it does so again when the user seems to be looking for the way out. */
const remindMs = 2600;
/** A pointer this close to the top edge is looking for the header that is not there. */
const topEdgePx = 56;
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
  let announceUntil = 0;
  // The same words where a keyboard user is looking: at the bottom, where the composer just was.
  const noticeEl = document.createElement("div");
  noticeEl.className = "zenNotice";
  noticeEl.setAttribute("role", "status");
  zenExitButton.after(noticeEl);

  const canEnter = () => emptyCwdChooserEl.hidden;

  /**
   * Name the mode and spell out the way back for a moment, beside the control
   * that is always there. Z is one key away from an accident, so a user who did
   * not mean to be here must be able to read what happened and how to undo it.
   */
  function announce(duration = announceMs, nearComposer = false) {
    const touchFirst = window.matchMedia(touchFirstQuery).matches;
    const words = () => {
      const name = document.createElement("span");
      name.className = "zenExitHintName";
      name.textContent = "Zen mode";
      // A touch screen has no Esc: the control itself, or the pinch that otherwise steps back to the overview.
      return touchFirst ? [name, "Tap or pinch in to leave"] : [name, keycaps(["Esc"]), "to leave"];
    };
    hintEl?.replaceChildren(...words());
    zenExitButton.classList.add("announcing");
    // On a touch screen the way in was a tap in the corner, so the eye is already there.
    if (nearComposer && !touchFirst) {
      noticeEl.replaceChildren(...words());
      noticeEl.classList.add("on");
    }
    // A reminder may extend the time the words stay, never cut it short.
    announceUntil = Math.max(announceUntil, performance.now() + duration);
    window.clearTimeout(announceTimer);
    announceTimer = window.setTimeout(endAnnouncement, announceUntil - performance.now());
  }

  function endAnnouncement() {
    window.clearTimeout(announceTimer);
    announceUntil = 0;
    zenExitButton.classList.remove("announcing");
    noticeEl.classList.remove("on");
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
   * Hiding the header moves the transcript up, hiding the composer makes it
   * taller, and a panel that closes or reopens beside it changes its width and
   * so rewraps its text. Keep the reader's place through all of it: the latest
   * message stays in view when they were following it, and otherwise what was
   * at the top of the view stays where it was on screen.
   */
  function keepReadingPlace(change: () => void) {
    const following = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight <= 4;
    const top = messagesEl.getBoundingClientRect().top;
    const reachesIntoView = (block: Element) => block.getBoundingClientRect().bottom > top + 1;
    // The smallest block that reaches into view: what is above it may rewrap to any height.
    const anchor = following ? undefined
      : Array.from(messagesEl.querySelectorAll(".message .body > *")).find(reachesIntoView)
        ?? Array.from(messagesEl.querySelectorAll(".message")).find(reachesIntoView);
    // The point of that block to hold still. For a block that starts above the view it is the share of
    // its height that has scrolled past, because a tall paragraph rewraps too and its top says little.
    const pointOf = (block: Element, share: number) => {
      const box = block.getBoundingClientRect();
      return box.top + box.height * share;
    };
    const box = anchor?.getBoundingClientRect();
    const share = box && box.height > 0 ? Math.max(0, (top - box.top) / box.height) : 0;
    const point = anchor ? pointOf(anchor, share) : 0;
    change();
    if (following) messagesEl.scrollTop = messagesEl.scrollHeight;
    else if (anchor?.isConnected) messagesEl.scrollTop += pointOf(anchor, share) - point;
    else messagesEl.scrollTop += messagesEl.getBoundingClientRect().top - top;
  }

  /** `fromControl`: the user pressed zen mode's own button, so they meant it and are looking at its corner. */
  function set(next: boolean, fromControl = false) {
    if (next === active || (next && !canEnter())) return;
    if (next) {
      promptHadFocus = document.activeElement === promptEl;
      // Not every engine takes focus off an element that stops being rendered; typing must not reach a
      // composer nobody can see. Done before the mode is on: a blur can fire the prompt's `change`,
      // which the listener below would otherwise take for the composer being used.
      if (promptHadFocus) promptEl.blur();
    }
    active = next;
    store(active);
    // The control that was used disappears. Keyboard focus is carried to the one that takes its
    // place; focus left behind by a mouse click is not, or Space, pressed to read on, would press it.
    const focused = document.activeElement;
    const keyboardOnControl = (focused === zenButton || focused === zenExitButton) && focused.matches(":focus-visible");
    keepReadingPlace(() => {
      if (active) closePanels();
      document.body.classList.toggle(zenModeClass, active);
      zenExitButton.hidden = !active;
      zenButton.setAttribute("aria-pressed", String(active));
      if (!active) restorePanels();
    });
    if (active) {
      // Entered any other way, the user may not have meant it and is not looking at the corner.
      announce(announceMs, !fromControl);
      if (keyboardOnControl) zenExitButton.focus({ preventScroll: true });
      return;
    }
    endAnnouncement();
    showPinchProgress(0);
    // Return the caret only to where it was taken from, so that Z can turn zen mode straight back on.
    if (promptHadFocus) focusIfKeyboardFriendly(promptEl);
    else if (keyboardOnControl) zenButton.focus({ preventScroll: true });
  }

  function showPinchProgress(fraction: number) {
    const pinching = active && fraction > 0;
    zenExitButton.classList.toggle("pinching", pinching);
    if (pinching) zenExitButton.style.setProperty("--zen-pinch", fraction.toFixed(3));
    else zenExitButton.style.removeProperty("--zen-pinch");
  }

  // Two signs that the user is looking for a way out, each answered by showing it again:
  // typing that nothing received, and a mouse at the top edge where the header was.
  // On the window, so that a key some shortcut did handle has already been marked as handled.
  window.addEventListener("keydown", (event) => {
    if (!active || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    // One printable character, other than Space, which scrolls the transcript.
    if ([...event.key].length !== 1 || event.key === " " || isEditableTarget(event.target)) return;
    if (zenExitButton.offsetParent) announce(remindMs, true);
  });
  window.addEventListener("pointermove", (event) => {
    if (!active || event.pointerType !== "mouse" || zenExitButton.classList.contains("announcing")) return;
    const top = messagesEl.getBoundingClientRect().top;
    if (event.clientY >= top && event.clientY - top < topEdgePx && zenExitButton.offsetParent) announce(remindMs);
  }, { passive: true });

  // Zen mode hides the composer and the session title, so a click or a change on them does not
  // come from a pointer: code is operating them for the user (a shortcut, the action search, an
  // extension). They are about to be used and must be seen first. Filling or focusing the
  // composer reaches the same place through its `onReveal`.
  const leave = () => set(false);
  for (const kind of ["click", "change"]) elements.formEl.addEventListener(kind, leave, true);
  elements.statusTitleEl.addEventListener("click", leave, true);

  zenButton.addEventListener("click", () => set(!active, true));
  zenExitButton.addEventListener("click", () => set(false, true));
  // An empty session shows the new-session view, which is nothing without its composer.
  new MutationObserver(() => { if (active && !canEnter()) set(false); })
    .observe(emptyCwdChooserEl, { attributes: true, attributeFilter: ["hidden"] });

  setIcon(zenButton, "expand");
  if (exitIconEl) setIcon(exitIconEl, "shrink");
  if (readStored()) set(true);

  return {
    isActive: () => active,
    canEnter,
    set: (next) => set(next),
    toggle: () => set(!active),
    showPinchProgress,
  };
}
