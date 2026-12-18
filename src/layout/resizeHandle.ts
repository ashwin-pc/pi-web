/**
 * The one resize handle used for every draggable edge: the side panels and the
 * Files tree divider. It owns the interaction (hover intent, pointer capture,
 * keyboard, the readout chip) and exposes its state as `data-resize-state`, so
 * the look lives in `styles/resizeHandle.css` and is the same everywhere.
 *
 * The element itself is the grab zone. Keep it narrow and on the separation
 * line: anything wider steals clicks and text selections from its neighbours.
 * Where the zone still lies over a control, such as a button that reaches the
 * edge of the chat, the control wins: the handle stays dark there and passes
 * the click on.
 */

export type ResizeHandleState = "rest" | "hover" | "drag" | "focus";

export type ResizeHandleDrag = {
  /** Called on every pointer move. Return the text for the readout chip, or nothing to hide it. */
  move: (event: PointerEvent) => string | void;
  /** Called once, on pointerup or pointercancel. */
  end: (event: PointerEvent) => void;
};

export type ResizeHandleOptions = {
  /** Start a drag. Return undefined to refuse, for example when the layout cannot be resized. */
  start: (event: PointerEvent) => ResizeHandleDrag | undefined;
  /** Arrow keys. Direction -1 moves the edge toward the left of the screen, 1 toward the right. Shift sets `large`. */
  nudge?: (direction: -1 | 1, large: boolean) => void;
  /** Double-click, or Enter while focused. */
  activate?: () => void;
  /** Controls inside the handle that keep their own pointer behaviour, such as a collapse button. */
  isOwnControl?: (target: Element) => boolean;
};

export type ResizeHandleController = {
  element: HTMLElement;
  state: () => ResizeHandleState;
};

/**
 * How long the pointer must rest on the handle before it lights up. Crossing
 * the line on the way to something else stays dark.
 */
export const resizeHoverIntentMs = 80;

const controlSelector = [
  "a[href]", "button", "input", "select", "textarea", "summary", "label",
  '[role="button"]', '[role="tab"]', '[role="menuitem"]', '[role="option"]', '[role="checkbox"]', '[role="switch"]',
  '[contenteditable=""]', '[contenteditable="true"]',
].join(",");

function matchesFocusVisible(element: HTMLElement) {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
}

export function attachResizeHandle(element: HTMLElement, options: ResizeHandleOptions): ResizeHandleController {
  let state: ResizeHandleState = "rest";
  let hoverTimer: number | undefined;
  let dragging = false;
  let yieldedTo: HTMLElement | undefined;

  const grip = document.createElement("span");
  grip.className = "resizeHandleGrip";
  grip.setAttribute("aria-hidden", "true");
  const readout = document.createElement("span");
  readout.className = "resizeHandleReadout";
  readout.setAttribute("aria-hidden", "true");
  readout.hidden = true;
  element.classList.add("resizeHandle");
  element.append(grip, readout);
  if (options.nudge && !element.hasAttribute("tabindex")) element.tabIndex = 0;

  function setState(next: ResizeHandleState) {
    state = next;
    element.dataset.resizeState = next;
  }

  function idleState(): ResizeHandleState {
    return document.activeElement === element && matchesFocusVisible(element) ? "focus" : "rest";
  }

  function clearHoverTimer() {
    if (hoverTimer === undefined) return;
    window.clearTimeout(hoverTimer);
    hoverTimer = undefined;
  }

  function isOwnControl(target: EventTarget | null) {
    return target instanceof Element && target !== element && Boolean(options.isOwnControl?.(target));
  }

  /** A control the zone lies over at this point. The handle's own content does not count. */
  function controlBeneath(event: MouseEvent) {
    const beneath = document.elementsFromPoint(event.clientX, event.clientY).find((candidate) => !element.contains(candidate));
    return beneath?.closest<HTMLElement>(controlSelector) ?? undefined;
  }

  /** The spotlight and the readout follow the pointer along the line. */
  function trackPointer(event: PointerEvent) {
    element.style.setProperty("--resize-y", `${Math.round(event.clientY - element.getBoundingClientRect().top)}px`);
  }

  function armHover(event: PointerEvent) {
    if (dragging) return;
    // Over a control the handle looks like the control, not like a handle.
    const control = isOwnControl(event.target) ? undefined : controlBeneath(event);
    element.style.cursor = control ? getComputedStyle(control).cursor : "";
    if (control) {
      clearHoverTimer();
      if (state === "hover") setState(idleState());
      return;
    }
    if (hoverTimer !== undefined || state === "hover") return;
    // A button already held means a text selection or another drag is passing
    // through. Touch has no hover; a touch lights the handle when it presses.
    if (event.pointerType === "touch" || event.buttons !== 0 || isOwnControl(event.target)) return;
    hoverTimer = window.setTimeout(() => {
      hoverTimer = undefined;
      if (!dragging) setState("hover");
    }, resizeHoverIntentMs);
  }

  function setReadout(text: string | void) {
    readout.textContent = text || "";
    readout.hidden = !text;
  }

  setState("rest");

  element.addEventListener("pointerenter", (event) => {
    trackPointer(event);
    armHover(event);
  });
  element.addEventListener("pointermove", (event) => {
    trackPointer(event);
    // Covers a selection that ended while the pointer was still on the handle.
    armHover(event);
  });
  element.addEventListener("pointerleave", () => {
    clearHoverTimer();
    if (!dragging) setState(idleState());
  });

  element.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || dragging || isOwnControl(event.target)) return;
    yieldedTo = controlBeneath(event);
    if (yieldedTo) return;
    const drag = options.start(event);
    if (!drag) return;
    event.preventDefault();
    clearHoverTimer();
    dragging = true;
    const pointerId = event.pointerId;
    try {
      element.setPointerCapture(pointerId);
    } catch {
      // The window listeners below still follow the drag without capture.
    }
    trackPointer(event);
    setState("drag");
    document.body.classList.add("resizeHandleDragging");

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      trackPointer(moveEvent);
      setReadout(drag.move(moveEvent));
    };
    const onEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      try {
        element.releasePointerCapture(pointerId);
      } catch {
        // Capture may already be gone, for example after pointercancel.
      }
      dragging = false;
      document.body.classList.remove("resizeHandleDragging");
      setReadout();
      drag.end(endEvent);
      // The edge may have moved away from the pointer, or the handle may be gone.
      const rect = element.getBoundingClientRect();
      const stillOver = endEvent.pointerType !== "touch"
        && endEvent.clientX >= rect.left && endEvent.clientX <= rect.right
        && endEvent.clientY >= rect.top && endEvent.clientY <= rect.bottom;
      setState(stillOver ? "hover" : idleState());
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  });

  // The press landed on a control under the zone: hand it the click it was meant to get.
  element.addEventListener("click", (event) => {
    const control = yieldedTo;
    yieldedTo = undefined;
    if (!control || isOwnControl(event.target) || controlBeneath(event) !== control) return;
    control.click();
  });

  element.addEventListener("dblclick", (event) => {
    if (isOwnControl(event.target) || controlBeneath(event)) return;
    options.activate?.();
  });

  element.addEventListener("focus", () => {
    if (dragging || !matchesFocusVisible(element)) return;
    element.style.setProperty("--resize-y", `${Math.round(element.getBoundingClientRect().height / 2)}px`);
    setState("focus");
  });
  element.addEventListener("blur", () => {
    if (!dragging && state === "focus") setState("rest");
  });
  element.addEventListener("keydown", (event) => {
    if (event.target !== element || event.altKey || event.ctrlKey || event.metaKey) return;
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && options.nudge) {
      event.preventDefault();
      options.nudge(event.key === "ArrowLeft" ? -1 : 1, event.shiftKey);
      if (!dragging) setState("focus");
    } else if (event.key === "Enter" && options.activate) {
      event.preventDefault();
      options.activate();
    }
  });

  return { element, state: () => state };
}
