export type OverviewAnchor = { x: number; y: number };

/** One viewport point, projected into each independent surface's local bounds. */
export function overviewTransformOrigin(anchor: OverviewAnchor | undefined, bounds: Pick<DOMRect, "left" | "top" | "width" | "height">) {
  return anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y) && bounds.width > 0 && bounds.height > 0
    ? `${anchor.x - bounds.left}px ${anchor.y - bounds.top}px`
    : "50% 50%";
}

/** Visual-only exchange: neither selection nor hydration is owned by this helper. */
export function createOverviewTransition(messages: HTMLElement, navigationOwner: () => unknown = () => undefined) {
  let active: ViewTransition | undefined;
  let pending: (() => void) | undefined;
  let release: (() => void) | undefined;
  let generation = 0;

  function flush() { pending?.(); }

  function run(direction: "overview" | "session", update: () => void, getAnchor?: () => OverviewAnchor | undefined) {
    // A second intent must observe the previous synchronous DOM update, not an
    // asynchronously scheduled snapshot callback. Never replay it afterwards.
    flush();
    const token = ++generation;
    const owner = navigationOwner();
    active?.skipTransition();
    release?.();
    active = undefined;
    release = undefined;
    if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      update();
      return;
    }
    const root = document.documentElement;
    const source = direction === "overview" ? messages : document.querySelector<HTMLElement>(".sessionLaneDrawerBackdrop");
    if (!source) { update(); return; }
    // Read only after prior animation cleanup; retained outgoing snapshot bounds
    // need not match the incoming overview/conversation geometry.
    const outgoingBounds = source.getBoundingClientRect();
    const closingAnchor = direction === "session" ? getAnchor?.() : undefined;
    const originProperty = "--overview-outgoing-origin";
    const previousOrigin = root.style.getPropertyValue(originProperty);
    const previousOriginPriority = root.style.getPropertyPriority(originProperty);
    const saved = new Map<HTMLElement, { value: string; priority: string }>();
    const name = (element: HTMLElement | null, value: string) => {
      if (!element) return;
      if (!saved.has(element)) saved.set(element, { value: element.style.viewTransitionName, priority: element.style.getPropertyPriority("view-transition-name") });
      element.style.setProperty("view-transition-name", value, "important");
    };
    const hadClass = root.classList.contains("overviewFocusTransition");
    const previousDirection = root.dataset.overviewDirection;
    root.classList.add("overviewFocusTransition");
    root.dataset.overviewDirection = direction;
    name(source, direction === "overview" ? "overview-conversation" : "overview-panel");
    let removeInputListeners = () => {};
    let incoming: Animation | undefined;
    let interrupted = false;
    const cleanup = () => {
      interrupted = true;
      removeInputListeners();
      incoming?.cancel();
      for (const [element, { value, priority }] of saved) element.style.setProperty("view-transition-name", value, priority);
      root.style.setProperty(originProperty, previousOrigin, previousOriginPriority);
      if (!hadClass) root.classList.remove("overviewFocusTransition");
      if (previousDirection === undefined) delete root.dataset.overviewDirection;
      else root.dataset.overviewDirection = previousDirection;
    };
    release = cleanup;
    let applied = false;
    const apply = () => {
      if (applied || token !== generation) return;
      if (navigationOwner() !== owner) { pending = undefined; active?.skipTransition(); return; }
      applied = true;
      pending = undefined;
      name(source, "none");
      update(); // Intentionally void: start selection, never await its response.
      // Only the outgoing snapshot zooms. Keep live incoming geometry stable:
      // canceling a live scale at pointerdown moves controls before pointerup and
      // loses clicks, especially with an off-center anchor. Dissolve it instead.
      const destination = direction === "overview" ? document.querySelector<HTMLElement>(".sessionLaneDrawerBackdrop") : messages;
      // The mounted overview has already applied its canonical selected-card
      // scroll. Its actual visible anchor is available before native ready, so
      // the outgoing pseudo animation can use it despite its earlier capture.
      const anchor = direction === "overview" ? getAnchor?.() : closingAnchor;
      root.style.setProperty(originProperty, overviewTransformOrigin(anchor, outgoingBounds), "important");
      incoming = destination?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 230, easing: "cubic-bezier(.2,.75,.25,1)", fill: "both" });
      if (incoming) {
        incoming.id = "overview-focus-incoming";
        incoming.pause();
        void incoming.finished.catch(() => {}); // Owned cancellation is normal.
      }
    };
    pending = apply;
    try {
      const transition = document.startViewTransition(apply);
      active = transition;
      // Subsequent input must observe the canonical mutation before e.g. a
      // shortcut checks for a modal. Do not consume or replay the input: skipping
      // also restores native hit testing for the rest of a new touch sequence.
      const interrupt = () => {
        if (token !== generation) return;
        try { flush(); }
        finally {
          removeInputListeners();
          interrupted = true;
          if (token === generation) { incoming?.cancel(); transition.skipTransition(); }
        }
      };
      const inputEvents = ["pointerdown", "touchstart", "keydown"] as const;
      removeInputListeners = () => { for (const event of inputEvents) document.removeEventListener(event, interrupt, true); };
      for (const event of inputEvents) document.addEventListener(event, interrupt, true);
      // Skips (including another native transition) reject ready normally.
      void transition.ready.then(() => {
        if (token === generation && !interrupted) incoming?.play();
      }, () => {
        if (token === generation) { interrupted = true; incoming?.cancel(); }
      });
      void transition.updateCallbackDone.catch((error: unknown) => {
        if (token === generation) cleanup();
        reportError(error);
      });
      void transition.finished.catch(() => {}).then(() => {
        if (token !== generation) return;
        try { flush(); }
        finally { cleanup(); active = undefined; release = undefined; }
      }).catch((error: unknown) => { reportError(error); });
    } catch (error) {
      cleanup();
      release = undefined;
      if (applied) throw error;
      try { apply(); }
      finally { cleanup(); }
    }
  }
  return { run, flush };
}
