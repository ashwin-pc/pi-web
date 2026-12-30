/** Touches that start this close to the side of the screen belong to the browser's own back gesture. */
const EDGE = 24;
const DECIDE = 10;
const TRIGGER = 56;

export type SwipeOptions = {
  /** The element that follows the finger, or nothing when the touch did not start on something that can be swiped. */
  target: (event: TouchEvent) => HTMLElement | null | undefined;
  /** Directions that lead somewhere: -1 for a swipe to the left, 1 for one to the right. */
  directions?: (element: HTMLElement) => readonly number[];
  onSwipe: (direction: -1 | 1, element: HTMLElement) => void;
};

function scrollsSideways(from: EventTarget | null, until: HTMLElement) {
  // A bar beside the content moves the content, and has nothing of its own to scroll.
  if (!(from instanceof Element) || !until.contains(from)) return false;
  for (let node = from instanceof Element ? from : null; node && node !== until.parentElement; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

/**
 * A sideways swipe with the finger. The element follows the finger, returns when
 * it is let go early, and acts past a threshold. Vertical movement stays
 * scrolling, and content that scrolls sideways keeps its own gesture.
 */
export function attachSwipe(host: HTMLElement, options: SwipeOptions) {
  let active: { element: HTMLElement; x: number; y: number; moving: boolean; dx: number; directions: readonly number[] } | undefined;
  const finish = (act: boolean) => {
    const swipe = active;
    active = undefined;
    if (!swipe) return;
    swipe.element.style.transform = "";
    swipe.element.classList.remove("filesSwiping", "filesSwipeReady");
    const direction = swipe.dx < 0 ? -1 : 1;
    if (act && swipe.moving && Math.abs(swipe.dx) >= TRIGGER && swipe.directions.includes(direction)) options.onSwipe(direction, swipe.element);
  };
  host.addEventListener("touchstart", (event) => {
    if (event.touches.length !== 1) { finish(false); return; }
    const { clientX: x, clientY: y } = event.touches[0]!;
    if (x < EDGE || x > window.innerWidth - EDGE) return;
    const element = options.target(event);
    if (!element || scrollsSideways(event.target, element)) return;
    active = { element, x, y, moving: false, dx: 0, directions: options.directions?.(element) ?? [-1, 1] };
  }, { passive: true });
  host.addEventListener("touchmove", (event) => {
    if (!active) return;
    const dx = event.touches[0]!.clientX - active.x;
    const dy = event.touches[0]!.clientY - active.y;
    if (!active.moving) {
      if (Math.abs(dy) > DECIDE && Math.abs(dy) >= Math.abs(dx)) { active = undefined; return; }
      if (Math.abs(dx) < DECIDE) return;
      active.moving = true;
      active.element.classList.add("filesSwiping");
    }
    if (event.cancelable) event.preventDefault();
    const allowed = active.directions.includes(dx < 0 ? -1 : 1);
    active.dx = dx;
    active.element.style.transform = `translateX(${dx * (allowed ? .6 : .12)}px)`;
    active.element.classList.toggle("filesSwipeReady", allowed && Math.abs(dx) >= TRIGGER);
  }, { passive: false });
  host.addEventListener("touchend", () => finish(true));
  host.addEventListener("touchcancel", () => finish(false));
}
