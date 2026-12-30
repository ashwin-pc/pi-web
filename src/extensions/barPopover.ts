import type { MarkdownRenderer } from "../markdown/render.js";
import { leftUnder } from "./anchoredMenu.js";
import { safeAreaBounds } from "../app/safeArea.js";

/** What the popover shows. `html` is an extension's own markup, trusted like a panel's. */
export type BarPopoverContent = { text: string } | { markdown: string } | { html: string };

/**
 * The control a popover opens under. A function is asked again whenever the
 * popover is placed, for a control that can move or go away while it is open;
 * returning nothing closes the popover.
 */
export type BarPopoverAnchor = HTMLElement | (() => HTMLElement | undefined);

export type BarPopover = {
  /** Who the popover belongs to now, such as "header-action:recap". */
  owner: () => string | undefined;
  /**
   * Show the popover for `owner`, replacing whatever it showed. With an
   * `anchor` it opens under that control, follows it when the window is
   * resized, and closes on Escape or a click elsewhere; without one it keeps
   * the status bar's fixed corner.
   */
  show: (owner: string, label: string, content: BarPopoverContent, anchor?: BarPopoverAnchor) => HTMLElement;
  /** Place an anchored popover again; it closes if its control is gone. */
  reposition: () => void;
  /** Dim what it shows while its owner waits for an answer that will replace it. */
  busy: (waiting: boolean) => void;
  close: () => void;
  /**
   * Called after the popover is shown and after it closes, with who it
   * belongs to now, so each bar can mark the control that owns it.
   */
  onChange: (listener: (owner: string | undefined) => void) => void;
};

const EDGE = 8;
const WIDTH = 420;

/**
 * The one dismissible popover that status bar actions and title bar items
 * share: opening it for one closes it for the other.
 */
export function createBarPopover(markdown: MarkdownRenderer): BarPopover {
  let element: HTMLDivElement | undefined;
  let owner: string | undefined;
  let anchor: BarPopoverAnchor | undefined;
  let pending = 0;
  const listeners = new Set<(owner: string | undefined) => void>();

  /** The anchor as it is now, if it is still on screen. */
  function anchorElement() {
    const current = typeof anchor === "function" ? anchor() : anchor;
    return current?.isConnected && current.getClientRects().length ? current : undefined;
  }

  function onPointerDown(event: PointerEvent) {
    const target = event.target;
    if (!(target instanceof Node) || element?.contains(target) || anchorElement()?.contains(target)) return;
    close();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const focus = anchorElement();
    event.preventDefault();
    event.stopPropagation();
    close();
    focus?.focus({ preventScroll: true });
  }

  function onResize() {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(reposition);
  }

  function stopListening() {
    cancelAnimationFrame(pending);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onResize);
  }

  function close() {
    if (!element && !owner) return;
    // Closing it from inside (its × or one of its own controls) hands focus back to its control.
    const focus = element?.contains(document.activeElement) ? anchorElement() : undefined;
    element?.remove();
    element = undefined;
    owner = undefined;
    anchor = undefined;
    stopListening();
    for (const listener of listeners) listener(undefined);
    focus?.focus({ preventScroll: true });
  }

  /** Under its control, lined up with it, and never past a window edge. */
  function place(popover: HTMLElement, control: HTMLElement) {
    const bounds = safeAreaBounds(EDGE);
    const width = Math.min(WIDTH, bounds.right - bounds.left);
    popover.style.width = `${width}px`;
    // From a control in the title bar, the popover hangs from the bar's edge.
    const top = Math.max(safeAreaBounds().top, Math.round((control.closest(".titleBar") ?? control).getBoundingClientRect().bottom + 4));
    popover.style.top = `${top}px`;
    popover.style.left = `${leftUnder(control, width)}px`;
    popover.style.right = "auto";
    popover.style.maxHeight = `${Math.max(0, Math.min(420, bounds.bottom - top))}px`;
  }

  function reposition() {
    if (!element || !anchor) return;
    const control = anchorElement();
    if (control) place(element, control);
    else close();
  }

  function show(nextOwner: string, label: string, content: BarPopoverContent, nextAnchor?: BarPopoverAnchor) {
    // Content that replaces what the user was working in keeps the keyboard in
    // it, on the same control when the new content has one.
    const focused = element?.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
    const focusedAction = focused?.dataset.webAction;
    element?.remove();
    stopListening();
    owner = nextOwner;
    anchor = nextAnchor;
    element = document.createElement("div");
    element.className = "webHeaderActionPopover";
    const header = document.createElement("div");
    header.className = "webHeaderActionPopoverHeader";
    const title = document.createElement("strong");
    title.textContent = label;
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "iconButton";
    closeButton.textContent = "×";
    closeButton.setAttribute("aria-label", "Close");
    closeButton.addEventListener("click", close);
    header.append(title, closeButton);
    const body = document.createElement("div");
    body.className = "webHeaderActionPopoverBody markdownBody";
    if ("markdown" in content) markdown.renderAssistantMarkdown(body, content.markdown);
    else if ("html" in content) {
      body.classList.add("barPopoverHtml");
      body.innerHTML = content.html;
    } else body.textContent = content.text;
    element.append(header, body);
    const control = anchorElement();
    const bar = control?.closest(".titleBar");
    if (control) {
      place(element, control);
      document.addEventListener("pointerdown", onPointerDown, true);
      document.addEventListener("keydown", onKeyDown, true);
      window.addEventListener("resize", onResize);
    }
    // Straight after the title bar in the document, so Tab goes from the item
    // into its popover and on into the app, with nothing trapped.
    if (bar) bar.after(element);
    else document.body.append(element);
    if (focused) {
      const same = focusedAction ? Array.from(body.querySelectorAll<HTMLElement>("[data-web-action]")).find((candidate) => candidate.dataset.webAction === focusedAction) : undefined;
      (same ?? body.querySelector<HTMLElement>("button, input, select, textarea, a[href]") ?? closeButton).focus({ preventScroll: true });
    }
    for (const listener of listeners) listener(owner);
    return body;
  }

  function busy(waiting: boolean) {
    if (waiting) element?.setAttribute("aria-busy", "true");
    else element?.removeAttribute("aria-busy");
  }

  return { owner: () => owner, show, reposition, busy, close, onChange: (listener) => { listeners.add(listener); } };
}
