import { prefersReducedReorderMotion } from "../components/reorderMotion.js";

export interface WindowSwipeOptions {
  /** False while the layout scrolls sideways itself, or while a row is being dragged. */
  enabled(): boolean;
  /** The window one step before (-1) or after (1) the one showing, if there is one. */
  neighbour(step: -1 | 1): string | undefined;
  /** Mark the window a release would turn to, or clear the mark. */
  preview(target: string | undefined): void;
  /** Turn to this window. */
  choose(target: string): void;
}

/**
 * Cards and List show one window, so a sideways touch swipe on the content turns to the
 * neighbouring window. The content follows the finger and the destination is previewed
 * before release. The outer 24 pixels of the screen are left to the system's back gesture.
 * Returns a function that removes the gesture.
 */
export function attachWindowSwipe(container: HTMLElement, options: WindowSwipeOptions) {
  let swipe: { id: number; x: number; y: number; dx: number; section?: HTMLElement } | undefined;
  let suppressClickUntil = 0;
  const reduced = prefersReducedReorderMotion();
  const showing = () => [...container.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")].find(node => !node.hidden);
  const neighbour = (dx: number) => options.neighbour(dx < 0 ? 1 : -1);
  const threshold = () => Math.min(96, container.clientWidth * .22);
  const settle = (animate: boolean) => {
    const section = swipe?.section; swipe = undefined; options.preview(undefined);
    if (!section) return;
    section.style.transition = animate && !reduced ? "transform .16s ease,opacity .16s ease" : "";
    section.style.transform = ""; section.style.opacity = "";
    if (animate) setTimeout(() => { section.style.transition = ""; }, 180);
  };
  const down = (event: PointerEvent) => {
    if (!event.isPrimary) { settle(true); return; }
    if (!options.enabled() || event.pointerType !== "touch" || swipe) return;
    if (event.target instanceof Element && event.target.closest(".sessionLaneDragHandle,.sessionLaneDrawerActions,.sessionLaneDrawerHeadAction")) return;
    if (event.clientX < 24 || event.clientX > window.innerWidth - 24) return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0 };
  };
  const move = (event: PointerEvent) => {
    if (swipe?.id !== event.pointerId) return;
    const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y;
    if (!swipe.section) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { swipe = undefined; return; }
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      const section = showing();
      if (!section || !options.enabled()) { swipe = undefined; return; }
      swipe.section = section;
    }
    swipe.dx = dx;
    const target = neighbour(dx);
    // With no window on that side the content resists instead of following.
    const offset = target ? dx : dx * .2;
    if (!reduced) { swipe.section.style.transform = `translateX(${offset}px)`; swipe.section.style.opacity = String(Math.max(.4, 1 - Math.abs(offset) / container.clientWidth)); }
    options.preview(Math.abs(dx) > threshold() ? target : undefined);
  };
  const up = (event: PointerEvent) => {
    if (swipe?.id !== event.pointerId) return;
    if (!swipe.section) { swipe = undefined; return; }
    // Use the last move: a touch release can report a stale position.
    const dx = swipe.dx; const target = Math.abs(dx) > threshold() ? neighbour(dx) : undefined;
    suppressClickUntil = performance.now() + 400;
    if (!target) { settle(true); return; }
    settle(false); options.choose(target);
    if (!reduced) showing()?.animate([{ transform: `translateX(${dx < 0 ? 48 : -48}px)`, opacity: .4 }, { transform: "none", opacity: 1 }], { duration: 170, easing: "cubic-bezier(.2,.8,.2,1)" });
  };
  const cancel = (event: PointerEvent) => { if (swipe?.id === event.pointerId) settle(true); };
  // The release of a swipe must not also open the row under the finger.
  const click = (event: MouseEvent) => { if (performance.now() < suppressClickUntil) { event.preventDefault(); event.stopPropagation(); } };
  container.addEventListener("pointerdown", down);
  container.addEventListener("click", click, true);
  window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", cancel);
  return () => {
    settle(false);
    container.removeEventListener("pointerdown", down); container.removeEventListener("click", click, true);
    window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel);
  };
}
