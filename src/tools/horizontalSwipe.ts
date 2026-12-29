/**
 * One horizontal touch swipe on an element: it starts once the finger has
 * clearly moved sideways, the element then keeps the pointer, and the caller
 * is told how far the finger is and how the gesture ended. Each caller keeps
 * only its own distance and its own motion.
 */

/** The outer edge of the screen is left to the system's back gesture. */
const systemEdge = 24;
const startDistance = 10;

export type HorizontalSwipe = {
  /** "left" starts only on a leftward drag; "both" on either. */
  directions: "left" | "both";
  /** Whether a touch that lands here may start a swipe at all. */
  accept?: (event: PointerEvent) => boolean;
  /** The finger moved. `dx` is negative to the left. */
  move: (dx: number) => void;
  /** The swipe is over. `released` is false when the system took the gesture away. */
  end: (dx: number, released: boolean) => void;
};

export function trackHorizontalSwipe(element: HTMLElement, swipe: HorizontalSwipe) {
  let current: { id: number; x: number; y: number; dx: number; active: boolean } | undefined;
  element.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    if (event.clientX < systemEdge || event.clientX > window.innerWidth - systemEdge) return;
    if (swipe.accept && !swipe.accept(event)) return;
    current = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, active: false };
  });
  element.addEventListener("pointermove", (event) => {
    if (!current || event.pointerId !== current.id) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.active) {
      // A mostly vertical drag is the page scrolling.
      if (Math.abs(dy) > startDistance && Math.abs(dy) > Math.abs(dx)) { current = undefined; return; }
      if (swipe.directions === "left" ? dx > -startDistance : Math.abs(dx) < startDistance) return;
      current.active = true;
      element.setPointerCapture?.(event.pointerId);
    }
    current.dx = swipe.directions === "left" ? Math.min(0, dx) : dx;
    swipe.move(current.dx);
  });
  const end = (event: PointerEvent) => {
    if (!current || event.pointerId !== current.id) return;
    const { dx, active } = current;
    current = undefined;
    if (active) swipe.end(dx, event.type === "pointerup");
  };
  element.addEventListener("pointerup", end);
  element.addEventListener("pointercancel", end);
}
