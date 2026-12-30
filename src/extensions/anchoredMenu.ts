import { iconElement, type IconName } from "../app/icons.js";
import { safeAreaBounds } from "../app/safeArea.js";

export type MenuEntry = {
  label: string;
  /** Quieter text after the label, such as what the label is a value of. */
  detail?: string;
  icon?: IconName;
  /** Colours the label; one of the title bar tones. */
  tone?: string;
  /** Set to draw the entry as a choice, ticked when true. */
  checked?: boolean;
  /** Listed and readable, but a click does nothing. */
  disabled?: boolean;
  run?: () => void;
};

/** An open menu. It stays open while what it hangs from is redrawn; its owner keeps it up to date. */
export type AnchoredMenu = {
  /** The control the menu hangs from now. */
  anchor: () => HTMLElement;
  /** Hang it from another control, when the first one was redrawn or moved. */
  setAnchor: (anchor: HTMLElement) => void;
  /** Replace its rows, keeping the keyboard on the same row. */
  setEntries: (entries: MenuEntry[]) => void;
  /** Place it under its control again. */
  reposition: () => void;
  close: (focusAnchor?: boolean) => void;
};

const EDGE = 8;
let active: AnchoredMenu | undefined;

/**
 * The left edge for something `width` wide that hangs under `control`. In the
 * title bar the control's region decides which edges line up: left edges in
 * the left region, right edges in the right region, centres in the centre.
 * Deciding by region, not by where the control happens to be, keeps an open
 * popover from flipping sides as the window is resized. It never passes a
 * window edge.
 */
export function leftUnder(control: HTMLElement, width: number) {
  const rect = control.getBoundingClientRect();
  const region = control.closest(".titleBarRegion");
  const align = region?.classList.contains("titleBarRegion--right") ? "end"
    : region?.classList.contains("titleBarRegion--centre") ? "middle"
    : region ? "start"
    : rect.left + rect.width / 2 < window.innerWidth / 2 ? "start" : "end";
  const left = align === "start" ? rect.left : align === "end" ? rect.right - width : rect.left + (rect.width - width) / 2;
  const bounds = safeAreaBounds(EDGE);
  return Math.round(Math.max(bounds.left, Math.min(left, bounds.right - width)));
}

/** The menu that is open, if any. */
export function activeAnchoredMenu() {
  return active;
}

export function closeAnchoredMenu() {
  active?.close();
}

/**
 * A menu that drops from a control: one at a time, arrow keys to move, Escape
 * to close and return to the control, and a click anywhere else to dismiss.
 * It follows its control when the window is resized, and closes if the
 * control goes away.
 */
export function openAnchoredMenu(control: HTMLElement, entries: MenuEntry[], options: { label: string; heading?: string; onClose?: () => void }): AnchoredMenu {
  active?.close();
  let anchor = control;
  let signature = "";
  let buttons: HTMLButtonElement[] = [];
  let pending = 0;
  const menu = document.createElement("div");
  menu.className = "anchoredMenu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", options.label);

  function setEntries(next: MenuEntry[]) {
    // Compared without the handlers, which are new on every redraw.
    const nextSignature = JSON.stringify(next.map(({ run: _run, ...shown }) => shown));
    if (nextSignature === signature) {
      next.forEach((entry, index) => { handlers[index] = entry; });
      return;
    }
    signature = nextSignature;
    const focused = buttons.indexOf(document.activeElement as HTMLButtonElement);
    handlers.length = 0;
    handlers.push(...next);
    const marks = next.some((entry) => entry.icon || entry.checked !== undefined);
    buttons = next.map((entry, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "anchoredMenuItem";
      button.tabIndex = -1;
      button.setAttribute("role", entry.checked === undefined ? "menuitem" : "menuitemradio");
      if (entry.checked !== undefined) button.setAttribute("aria-checked", String(entry.checked));
      if (entry.disabled) button.setAttribute("aria-disabled", "true");
      if (entry.tone) button.dataset.tone = entry.tone;
      // The whole text, for a row too long to show it.
      button.title = entry.detail ? `${entry.label} (${entry.detail})` : entry.label;
      if (marks) {
        const mark = document.createElement("span");
        mark.className = "anchoredMenuMark";
        const icon = entry.checked ? "check" : entry.checked === undefined ? entry.icon : undefined;
        if (icon) mark.append(iconElement(icon));
        button.append(mark);
      }
      const label = document.createElement("span");
      label.className = "anchoredMenuLabel";
      label.textContent = entry.label;
      button.append(label);
      if (entry.detail) {
        const detail = document.createElement("span");
        detail.className = "anchoredMenuDetail";
        detail.textContent = entry.detail;
        button.append(detail);
      }
      button.addEventListener("click", () => {
        const current = handlers[index];
        if (!current || current.disabled) return;
        // Focus goes back to the control first, so it is never left on nothing;
        // whatever the entry opens can take it from there.
        close(true);
        current.run?.();
      });
      return button;
    });
    menu.replaceChildren(...(heading ? [heading] : []), ...buttons);
    if (focused >= 0) buttons[Math.min(focused, buttons.length - 1)]?.focus({ preventScroll: true });
  }
  const handlers: MenuEntry[] = [];
  let heading: HTMLElement | undefined;
  if (options.heading) {
    heading = document.createElement("div");
    heading.className = "anchoredMenuHeading";
    heading.setAttribute("role", "presentation");
    heading.textContent = options.heading;
  }

  function reposition() {
    if (!anchor.isConnected || !anchor.getClientRects().length) return close();
    // From a control in the title bar, the menu hangs from the bar's edge.
    const bounds = safeAreaBounds(EDGE);
    const top = Math.max(safeAreaBounds().top, Math.round((anchor.closest(".titleBar") ?? anchor).getBoundingClientRect().bottom + 4));
    menu.style.maxWidth = `${Math.max(0, bounds.right - bounds.left)}px`;
    menu.style.top = `${top}px`;
    menu.style.left = `${leftUnder(anchor, menu.offsetWidth)}px`;
    menu.style.maxHeight = `${Math.max(0, bounds.bottom - top)}px`;
  }

  function mark(control: HTMLElement, open: boolean) {
    control.setAttribute("aria-expanded", String(open));
    control.classList.toggle("active", open);
  }

  function setAnchor(next: HTMLElement) {
    if (next === anchor) return;
    mark(anchor, false);
    anchor = next;
    mark(anchor, true);
  }

  function close(focusAnchor = false) {
    if (active !== handle) return;
    active = undefined;
    cancelAnimationFrame(pending);
    menu.remove();
    mark(anchor, false);
    document.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("resize", onResize);
    if (focusAnchor && anchor.isConnected) anchor.focus({ preventScroll: true });
    options.onClose?.();
  }
  function onPointerDown(event: PointerEvent) {
    const target = event.target;
    // A press on the anchor is left to the anchor, which toggles the menu.
    if (target instanceof Node && (menu.contains(target) || anchor.contains(target))) return;
    close();
  }
  function onResize() {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(reposition);
  }

  menu.addEventListener("keydown", (event) => {
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const last = buttons.length - 1;
    if (event.key === "ArrowDown") buttons[index >= last ? 0 : index + 1]?.focus();
    else if (event.key === "ArrowUp") buttons[index <= 0 ? last : index - 1]?.focus();
    else if (event.key === "Home") buttons[0]?.focus();
    else if (event.key === "End") buttons[last]?.focus();
    else if (event.key === "Escape") close(true);
    else if (event.key === "Tab") { close(true); return; }
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  const handle: AnchoredMenu = { anchor: () => anchor, setAnchor, setEntries, reposition, close };
  active = handle;
  setEntries(entries);
  document.body.append(menu);
  mark(anchor, true);
  reposition();
  document.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("resize", onResize);
  (buttons.find((button) => button.getAttribute("aria-checked") === "true") ?? buttons[0])?.focus({ preventScroll: true });
  return handle;
}
