import { iconElement } from "../app/icons.js";

export interface NotePopoverOptions {
  /** The note of this session, if it has one. */
  note(sessionId: string): string | undefined;
}

/**
 * A row whose session has a note carries a note icon right after its title, and the note opens
 * in a popover so that no row grows. With a mouse, resting on the icon shows the note and leaving
 * hides it. A click, or a tap on a touch screen, keeps it open until the next press elsewhere,
 * and that press only dismisses the note.
 *
 * The icon sits inside the row's open button, which cannot contain a second button. It is
 * therefore matched by pointer position instead of by event target, and a keyboard activation,
 * which has no position, always opens the session. The overview repeats the note in the row's
 * accessible description for assistive technology.
 */
export function createNotePopover(options: NotePopoverOptions) {
  let drawer: HTMLElement | undefined;
  let popover: HTMLElement | undefined;
  let open: { card: HTMLElement; pinned: boolean; title: string; note: string } | undefined;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  // The control whose press dismissed a kept-open note. Every new press replaces or clears it.
  let dismissed: EventTarget | null | undefined;
  // A press on a row's title and its release on the row's padding are one click on the row's button.
  const controlOf = (target: EventTarget | null) => target instanceof Element ? target.closest("button,a,input,summary,[role=tab]") ?? target : target;
  const iconOf = (card: HTMLElement | undefined) => card?.querySelector<HTMLElement>(".sessionLaneDrawerNoteIcon") ?? undefined;
  const openerOf = (card: HTMLElement) => card.querySelector<HTMLElement>(".sessionLaneDrawerItem");
  function overIcon(card: HTMLElement | undefined, x: number, y: number, slop: number) {
    const icon = iconOf(card);
    if (!icon?.firstChild) return false;
    const rect = icon.getBoundingClientRect();
    return rect.width > 0 && x >= rect.left - slop && x <= rect.right + slop && y >= rect.top - slop && y <= rect.bottom + slop;
  }
  function cancelShow() { if (showTimer !== undefined) clearTimeout(showTimer); showTimer = undefined; }
  function cancelHide() { if (hideTimer !== undefined) clearTimeout(hideTimer); hideTimer = undefined; }
  /** Returns whether a note was showing. */
  function close() {
    cancelShow(); cancelHide();
    if (!open) return false;
    iconOf(open.card)?.classList.remove("open");
    // The row's own tooltip was set aside so that it could not cover the note.
    const opener = openerOf(open.card); if (opener && !opener.title) opener.title = open.title;
    open = undefined;
    if (popover) popover.hidden = true;
    return true;
  }
  function show(card: HTMLElement, pinned: boolean) {
    const note = options.note(card.dataset.sessionId!); const icon = iconOf(card); const opener = openerOf(card);
    if (!note || !icon || !opener || !drawer || !popover) return;
    close();
    open = { card, pinned, title: opener.title, note }; opener.title = ""; icon.classList.add("open");
    const label = document.createElement("small"); label.textContent = "Note";
    popover.replaceChildren(label, note); popover.hidden = false; popover.style.left = popover.style.top = "0px";
    const bounds = drawer.getBoundingClientRect(), anchor = icon.getBoundingClientRect(), width = popover.offsetWidth, height = popover.offsetHeight;
    const below = anchor.bottom - bounds.top + 5;
    popover.style.left = `${Math.max(8, Math.min(bounds.width - width - 8, anchor.left - bounds.left + anchor.width / 2 - width / 2))}px`;
    // Below the icon, or above it when the window strip would be covered.
    popover.style.top = `${below + height > bounds.height - 34 ? Math.max(8, anchor.top - bounds.top - height - 5) : below}px`;
  }
  function hideSoon() { if (open && !open.pinned && hideTimer === undefined) hideTimer = setTimeout(close, 160); }
  return {
    close,
    /** Create the popover in a freshly built overview. Call before the overview adds its own backdrop listeners. */
    mount(nextDrawer: HTMLElement, backdrop: HTMLElement) {
      close();
      drawer = nextDrawer;
      popover = document.createElement("div"); popover.className = "sessionOverviewNote"; popover.setAttribute("role", "tooltip"); popover.hidden = true;
      popover.addEventListener("pointerenter", cancelHide);
      popover.addEventListener("pointerleave", hideSoon);
      drawer.append(popover);
      // The note is anchored to a row, so it goes when the list or a board column scrolls under it.
      drawer.addEventListener("scroll", event => { if (!(event.target instanceof Node && popover?.contains(event.target))) close(); }, { capture: true, passive: true });
      backdrop.addEventListener("pointerdown", event => {
        dismissed = undefined;
        // A kept-open note closes on the next press anywhere else. A press on a note icon is left to its click.
        if (!open?.pinned || event.target instanceof Element && event.target.closest(".sessionOverviewNote") || overIcon(open.card, event.clientX, event.clientY, 6)) return;
        close();
        const pressed = event.target instanceof Element ? event.target.closest<HTMLElement>(".sessionLaneDrawerCard") ?? undefined : undefined;
        if (!overIcon(pressed, event.clientX, event.clientY, 6)) dismissed = controlOf(event.target);
      }, true);
      backdrop.addEventListener("click", event => {
        // The click of the press that dismissed a note does nothing else, however long the press was held,
        // so it cannot open a session by accident. A click on another control, or one from the keyboard
        // (which has no press and reports detail 0), goes through.
        const swallow = dismissed !== undefined && event.detail !== 0 && controlOf(event.target) === dismissed;
        dismissed = undefined;
        if (swallow) { event.preventDefault(); event.stopImmediatePropagation(); }
      }, true);
    },
    /** Give a row its icon slot and its pointer handling. */
    attach(card: HTMLElement) {
      const icon = document.createElement("span"); icon.className = "sessionLaneDrawerNoteIcon"; icon.setAttribute("aria-hidden", "true");
      card.querySelector(".sessionLaneDrawerItemTitle")!.after(icon);
      card.addEventListener("click", event => {
        // A keyboard activation (detail 0) always opens the session, whatever position the browser reports for it.
        if (event.detail === 0 || !overIcon(card, event.clientX, event.clientY, 6)) return;
        event.preventDefault(); event.stopPropagation();
        if (open?.card === card && open.pinned) close(); else show(card, true);
      }, true);
      card.addEventListener("pointermove", event => {
        if (event.pointerType !== "mouse" || open?.pinned) return;
        if (overIcon(card, event.clientX, event.clientY, 2)) {
          cancelHide();
          if (open?.card !== card && showTimer === undefined) showTimer = setTimeout(() => { showTimer = undefined; if (card.isConnected && !card.hidden) show(card, false); }, 120);
        } else {
          cancelShow();
          if (open?.card === card) hideSoon();
        }
      });
      card.addEventListener("pointerleave", event => {
        if (event.pointerType !== "mouse") return;
        cancelShow();
        if (open?.card === card) hideSoon();
      });
    },
    /** Show or remove the row's icon. Call after the row's title tooltip was set. */
    render(card: HTMLElement, note: string | undefined) {
      const icon = iconOf(card);
      if (icon && Boolean(note) !== Boolean(icon.firstChild)) icon.replaceChildren(...(note ? [iconElement("sticky-note")] : []));
      if (open?.card !== card) return;
      const opener = openerOf(card);
      if (card.hidden || !note || !opener) close();
      // The note was edited elsewhere while it was showing.
      else if (note !== open.note) show(card, open.pinned);
      else { open.title = opener.title; opener.title = ""; }
    },
    /** Close the note if its row is no longer on screen. */
    sync() { if (open && (!open.card.isConnected || open.card.closest<HTMLElement>(".sessionLaneDrawerSection")?.hidden !== false)) close(); },
  };
}
